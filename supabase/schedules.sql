-- Add optional task and scheduling fields to the existing protected JSON records.
begin;
CREATE OR REPLACE FUNCTION transport_private.record(v jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare k text; val text; result jsonb:='{}'; address text;
 kind text; task_type text; from1 text; to1 text; from2 text; to2 text; scheduled_date text; service int; a int; b int; c int; e int;
begin
 foreach k in array array['name','contact','phone','notes'] loop
  val:=btrim(coalesce(v->>k,''));
  if length(val)>500 or (k<>'notes' and val='') then raise exception 'Revisa los campos obligatorios' using errcode='22023'; end if;
  result:=result||jsonb_build_object(k,val);
 end loop;
 if v ?| array['via','street','number','postalCode','city'] then
  foreach k in array array['via','street','number','postalCode','city'] loop
   val:=btrim(coalesce(v->>k,''));
   if val='' or length(val)>(case k when 'via' then 40 when 'street' then 140 when 'number' then 30 when 'postalCode' then 5 else 100 end) then
    raise exception 'Completa la vía, nombre, número, código postal y población' using errcode='22023';
   end if;
   if k='postalCode' and val !~ '^[0-9]{5}$' then raise exception 'El código postal debe contener cinco dígitos' using errcode='22023'; end if;
   result:=result||jsonb_build_object(k,val);
  end loop;
  address:=(result->>'via')||' '||(result->>'street')||', '||(result->>'number')||', '||(result->>'postalCode')||' '||(result->>'city')||', España';
 else
  -- Cached older clients remain compatible. Null components avoid stale structured values after edits.
  address:=btrim(coalesce(v->>'address',''));
  if address='' or length(address)>500 then raise exception 'Revisa la dirección' using errcode='22023'; end if;
  result:=result||jsonb_build_object('via',null,'street',null,'number',null,'postalCode',null,'city',null);
 end if;
 -- Schedule data is optional for clients cached before this migration.
 if v ? 'scheduleKind' then
  kind:=v->>'scheduleKind'; task_type:=v->>'task';
  if kind is null or kind not in ('flexible','appointment','opening') or task_type is null or task_type not in ('delivery','pickup','other') then
   raise exception 'Selecciona el tipus de parada i l’horari' using errcode='22023';
  end if;
  val:=coalesce(v->>'serviceMinutes','');
  if val !~ '^[0-9]{1,3}$' then raise exception 'Indica una durada de parada entre 0 i 180 minuts' using errcode='22023'; end if;
  service:=val::int;
  if service>180 then raise exception 'Indica una durada de parada entre 0 i 180 minuts' using errcode='22023'; end if;
  from1:='';to1:='';from2:='';to2:='';scheduled_date:='';
  if kind in ('appointment','opening') then
   from1:=coalesce(v->>'timeFrom','');to1:=coalesce(v->>'timeTo','');
   if from1 !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or to1 !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' then
    raise exception 'Revisa les hores de la franja' using errcode='22023';
   end if;
   a:=substring(from1,1,2)::int*60+substring(from1,4,2)::int;
   b:=substring(to1,1,2)::int*60+substring(to1,4,2)::int;
   if a>=b then raise exception 'L’hora de tancament ha de ser posterior a l’obertura' using errcode='22023'; end if;
   if kind='appointment' then
    if b-a<>30 then raise exception 'Indica una franja concertada vàlida de 30 minuts' using errcode='22023'; end if;
    if service>30 then raise exception 'La durada no pot superar la franja de 30 minuts' using errcode='22023'; end if;
    if v->>'action' is distinct from 'place' then
     scheduled_date:=coalesce(v->>'scheduleDate','');
     if scheduled_date<>'' then
      if scheduled_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Indica un dia de servei vàlid' using errcode='22023'; end if;
      begin
       if scheduled_date::date::text<>scheduled_date then raise exception 'Indica un dia de servei vàlid' using errcode='22023'; end if;
      exception when datetime_field_overflow or invalid_datetime_format then raise exception 'Indica un dia de servei vàlid' using errcode='22023';
      end;
     elsif v->>'action' in ('add','edit') then raise exception 'Indica el dia del lliurament o la recollida' using errcode='22023';
     end if;
    end if;
   else
    from2:=coalesce(v->>'timeFrom2','');to2:=coalesce(v->>'timeTo2','');
    c:=0;e:=0;
    if from2<>'' or to2<>'' then
     if from2 !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or to2 !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' then raise exception 'Revisa la segona franja' using errcode='22023'; end if;
     c:=substring(from2,1,2)::int*60+substring(from2,4,2)::int;
     e:=substring(to2,1,2)::int*60+substring(to2,4,2)::int;
     if c<b or c>=e then raise exception 'Revisa la segona franja: no pot solapar-se amb la primera' using errcode='22023'; end if;
    end if;
    if greatest(b-a,e-c)<service then raise exception 'La durada de la parada no cap dins de l’horari d’obertura' using errcode='22023'; end if;
   end if;
  end if;
  result:=result||jsonb_build_object('task',task_type,'scheduleKind',kind,'serviceMinutes',service,'scheduleDate',scheduled_date,'timeFrom',from1,'timeTo',to1,'timeFrom2',from2,'timeTo2',to2);
 end if;
 return result||jsonb_build_object('address',address);
end $function$;
CREATE OR REPLACE FUNCTION transport_private.action(v jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 r text:=transport_private.require_role(); a text:=v->>'action'; nowms bigint:=transport_private.ms();
 d transport_private.state%rowtype; i int; p jsonb; s jsonb; pt jsonb; arr jsonb; idx text[];
 lat double precision; lng double precision; acc double precision; dist double precision; h double precision; elapsed double precision;
 reset_route boolean:=true; source text:=coalesce(v->>'device',auth.uid()::text);
begin
 if a is null or (r not in ('local','team') and a not in ('start','arrive','done','gps','pause','finish','reroute')) then raise exception 'Sin permiso' using errcode='42501'; end if;
 select * into d from transport_private.state where singleton=true for update;
 if a in ('place','removePlace') then
  select (ord-1)::int into i from jsonb_array_elements(d.places) with ordinality as x(item,ord) where item->>'id'=v->>'id';
  if a='removePlace' then
   if i is null then raise exception 'Lugar inexistente'; end if;
   d.places:=d.places-i;
  elsif coalesce(v->>'id','')<>'' then
   if i is null then raise exception 'Lugar inexistente'; end if;
   d.places:=jsonb_set(d.places,array[i::text],(d.places->i)||transport_private.record(v)||jsonb_build_object('id',v->>'id'));
  else
   if jsonb_array_length(d.places)>=1000 then raise exception 'Límite de 1000 frecuentados'; end if;
   d.places:=d.places||jsonb_build_array(transport_private.record(v)||jsonb_build_object('id',gen_random_uuid()));
  end if;
  update transport_private.state set places=d.places where singleton=true;
  return '{}'::jsonb;
 end if;
 if v->>'trip' is distinct from d.trip->>'id' then raise exception 'La ruta ha cambiado. Actualiza la página.'; end if;
 if a='new' then
  if not(d.trip?'end') then raise exception 'Cierra la ruta actual'; end if;
  update transport_private.state set trip=transport_private.new_trip(),route=null,claim=null,attempted_at=null,anchor=null,notice='' where singleton=true;
  return '{}'::jsonb;
 end if;
 if d.trip?'end' then raise exception 'Ruta cerrada'; end if;
 arr:=d.trip->'stops';
 select (ord-1)::int,item into i,s from jsonb_array_elements(arr) with ordinality as x(item,ord) where item->>'id'=v->>'id';
 idx:=array['stops',i::text];
 case a
 when 'add' then
  if jsonb_array_length(transport_private.pending(d.trip))>=26 then raise exception 'Máximo de 26 paradas pendientes'; end if;
  if jsonb_array_length(arr)>=200 then raise exception 'Máximo de 200 paradas por ruta'; end if;
  d.trip:=jsonb_set(d.trip,'{stops}',arr||jsonb_build_array(transport_private.record(v)||jsonb_build_object('id',gen_random_uuid(),'created',nowms)));
 when 'edit' then
  if i is null or s?'done' then raise exception 'Parada no editable'; end if;
  d.trip:=jsonb_set(d.trip,idx,s||transport_private.record(v));
 when 'remove' then
  if i is null or s?'done' or s?'arrived' then raise exception 'Parada no eliminable'; end if;
  d.trip:=jsonb_set(d.trip,'{stops}',arr-i);
 when 'start' then
  if not(d.trip?'start') then d.trip:=d.trip||jsonb_build_object('start',nowms); else reset_route:=false; end if;
 when 'arrive' then
  if not(d.trip?'start') or i is null or s?'done' then raise exception 'Parada no disponible'; end if;
  if not(s?'arrived') then d.trip:=jsonb_set(d.trip,idx,s||jsonb_build_object('arrived',nowms)); end if;
  reset_route:=false;
 when 'done' then
  if not(d.trip?'start') or i is null or s?'done' then raise exception 'Parada no disponible'; end if;
  d.trip:=jsonb_set(d.trip,idx,s||jsonb_build_object('arrived',coalesce((s->>'arrived')::bigint,nowms),'done',nowms,'meters',d.trip->'meters'));
 when 'undo' then
  if i is null or not(s?'done') then raise exception 'Parada no completada'; end if;
  d.trip:=jsonb_set(d.trip,idx,s-'done'-'arrived'-'meters');
 when 'finish' then
  if not(d.trip?'start') or jsonb_array_length(transport_private.pending(d.trip))>0 then raise exception 'Hay paradas pendientes o la ruta no ha comenzado'; end if;
  d.trip:=(d.trip-'position')||jsonb_build_object('end',nowms);
  d.anchor:=null;
  insert into transport_private.history values ((d.trip->>'id')::uuid,d.trip,nowms) on conflict do nothing;
 when 'reroute' then
  -- Only the device sharing fresh GPS may request a new calculation.
  if r not in ('driver','team') or not(d.trip?'start') then raise exception 'GPS no autorizado' using errcode='42501'; end if;
  p:=d.trip->'position';
  if p is null or p->>'source' is distinct from source or nowms-(p->>'at')::bigint>30000 then return '{}'::jsonb; end if;
  -- Keep the atomic claim; avoid excessive Google calls after noisy GPS fixes.
  if d.attempted_at is null or nowms-d.attempted_at<45000 or jsonb_array_length(transport_private.pending(d.trip))=0 then return '{}'::jsonb; end if;
 when 'pause' then
  if r not in ('driver','team') then raise exception 'Solo el conductor puede compartir GPS' using errcode='42501'; end if;
  p:=d.trip->'position';
  if p is not null and p->>'source' is distinct from source and nowms-(p->>'at')::bigint<30000 then raise exception 'Otro dispositivo está compartiendo GPS'; end if;
  d.trip:=d.trip-'position'; d.anchor:=null;
 when 'gps' then
  if r not in ('driver','team') or not(d.trip?'start') then raise exception 'GPS no autorizado' using errcode='42501'; end if;
  lat:=(v->>'lat')::double precision; lng:=(v->>'lng')::double precision; acc:=(v->>'accuracy')::double precision;
  if lat is null or lng is null or acc is null or not(lat between -90 and 90 and lng between -180 and 180 and acc between 0 and 60) then raise exception 'GPS impreciso'; end if;
  if source is null or source !~ '^[0-9a-fA-F-]{36}$' then raise exception 'Dispositivo GPS inválido'; end if;
  p:=d.trip->'position';
  if p is not null and p->>'source' is distinct from source then
   if nowms-(p->>'at')::bigint<30000 then raise exception 'Otro dispositivo está compartiendo GPS'; end if;
   d.anchor:=null; p:=null;
  end if;
  if p is not null and nowms-(p->>'at')::bigint<2000 then return '{}'::jsonb; end if;
  pt:=jsonb_build_object('lat',lat,'lng',lng,'accuracy',acc,'at',nowms,'source',source);
  reset_route:=p is null or nowms-(p->>'at')::bigint>90000;
  if d.anchor is null or nowms-(d.anchor->>'at')::bigint>90000 then d.anchor:=pt; end if;
  h:=power(sin(radians(lat-(d.anchor->>'lat')::double precision)/2),2)+cos(radians(lat))*cos(radians((d.anchor->>'lat')::double precision))*power(sin(radians(lng-(d.anchor->>'lng')::double precision)/2),2);
  dist:=12742000*asin(sqrt(least(1,greatest(0,h))));
  elapsed:=(nowms-(d.anchor->>'at')::bigint)/1000.0;
  if dist>=greatest(10,acc,(d.anchor->>'accuracy')::double precision) and dist<55*elapsed+15 then
   d.trip:=d.trip||jsonb_build_object('meters',(d.trip->>'meters')::double precision+dist); d.anchor:=pt;
  end if;
  d.trip:=d.trip||jsonb_build_object('position',pt);
 else raise exception 'Acción desconocida';
 end case;
 if reset_route then d.route:=null;d.claim:=null;d.attempted_at:=null;d.notice:=''; end if;
 update transport_private.state set trip=d.trip,route=d.route,claim=d.claim,attempted_at=d.attempted_at,anchor=d.anchor,notice=d.notice where singleton=true;
 return '{}'::jsonb;
end $function$;
-- Recalculate only the derived route cache, without touching stops or history.
update transport_private.state set route=null,claim=null,attempted_at=null,notice='' where singleton=true and route is not null and not (route ? 'departureAt');
commit;

