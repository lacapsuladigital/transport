-- Keep the depot as a virtual final destination. Only invalidate the derived route cache.
CREATE OR REPLACE FUNCTION transport_private.read_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r text:=transport_private.require_role(); rowdata transport_private.state%rowtype;
begin
 select * into rowdata from transport_private.state where singleton=true;
 return jsonb_build_object('role',r,'trip',rowdata.trip,
   'places',case when r in ('local','team') then rowdata.places else '[]'::jsonb end,
   'route',case when not(rowdata.trip?'start') or rowdata.attempted_at>transport_private.ms()-300000 then rowdata.route else null end,
   'notice',rowdata.notice,
   'routeDue',not(rowdata.trip?'end') and (jsonb_array_length(transport_private.pending(rowdata.trip))>0 or rowdata.trip?'start')
    and (rowdata.attempted_at is null or ((rowdata.trip?'start') and rowdata.attempted_at<transport_private.ms()-120000)));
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
 if a in ('place','removePlace','place_pin') then
  select (ord-1)::int into i from jsonb_array_elements(d.places) with ordinality as x(item,ord) where item->>'id'=v->>'id';
  if a='place_pin' then
   if i is null then raise exception 'Lugar inexistente'; end if;
   if v->>'address' is distinct from d.places->i->>'address' then raise exception 'L’adreça ha canviat. Torna a situar el lloc.'; end if;
   lat:=(v->>'lat')::double precision; lng:=(v->>'lng')::double precision;
   if lat is null or lng is null or not(lat between -90 and 90 and lng between -180 and 180) then raise exception 'Ubicació no vàlida'; end if;
   d.places:=jsonb_set(d.places,array[i::text,'pin'],jsonb_build_object('lat',lat,'lng',lng,'address',v->>'address'));
  elsif a='removePlace' then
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
  if jsonb_array_length(transport_private.pending(d.trip)) >=25 then raise exception 'Màxim de 25 parades pendents més la tornada al local'; end if;
  if jsonb_array_length(arr)>=200 then raise exception 'Máximo de 200 paradas por ruta'; end if;
  d.trip:=jsonb_set(d.trip,'{stops}',arr||jsonb_build_array(transport_private.record(v)||jsonb_build_object('id',gen_random_uuid(),'created',nowms)));
 when 'edit' then
  if i is null or s?'done' then raise exception 'Parada no editable'; end if;
  d.trip:=jsonb_set(d.trip,idx,s||transport_private.record(v));
 when 'remove' then
  if i is null or s?'done' or s?'arrived' then raise exception 'Parada no eliminable'; end if;
  d.trip:=jsonb_set(d.trip,'{stops}',arr-i);
 when 'plan_start' then
  if d.trip?'start' then raise exception 'La ruta ja està en curs'; end if;
  if coalesce(v->>'plannedStart','')='' then
   d.trip:=d.trip-'plannedStart';
  else
   if v->>'plannedStart' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Indica una sortida prevista vàlida' using errcode='22023'; end if;
   begin
    if to_char((v->>'plannedStart')::timestamp,'YYYY-MM-DD"T"HH24:MI')<>v->>'plannedStart' then raise exception 'Indica una sortida prevista vàlida' using errcode='22023'; end if;
   exception when datetime_field_overflow or invalid_datetime_format then raise exception 'Indica una sortida prevista vàlida' using errcode='22023';
   end;
   d.trip:=d.trip||jsonb_build_object('plannedStart',v->>'plannedStart');
  end if;
  -- Recalculating the preview is allowed but rate-limited to avoid excessive calls.
  if d.trip->>'plannedStart' is not distinct from (select trip->>'plannedStart' from transport_private.state where singleton=true) and d.attempted_at is not null and nowms-d.attempted_at<45000 then reset_route:=false; end if;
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
  d.trip:=(d.trip-'position')||jsonb_build_object('end',nowms,'returnedAt',nowms);
  d.anchor:=null;
  insert into transport_private.history values ((d.trip->>'id')::uuid,d.trip,nowms) on conflict do nothing;
 when 'reroute' then
  -- Only the device sharing fresh GPS may request a new calculation.
  if r not in ('driver','team') or not(d.trip?'start') then raise exception 'GPS no autorizado' using errcode='42501'; end if;
  p:=d.trip->'position';
  if p is null or p->>'source' is distinct from source or nowms-(p->>'at')::bigint>30000 then return '{}'::jsonb; end if;
  -- Keep the atomic claim; avoid excessive Google calls after noisy GPS fixes.
  if d.attempted_at is null or nowms-d.attempted_at<45000 then return '{}'::jsonb; end if;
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

CREATE OR REPLACE FUNCTION transport_private.claim_route()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r text:=transport_private.require_role(); d transport_private.state%rowtype; token uuid; nowms bigint:=transport_private.ms(); pending jsonb;
begin
 select * into d from transport_private.state where singleton=true for update;
 pending:=transport_private.pending(d.trip);
 if d.trip?'end' or (jsonb_array_length(pending)=0 and not(d.trip?'start')) or (d.attempted_at is not null and (not(d.trip?'start') or d.attempted_at>nowms-120000)) then return null; end if;
 token:=gen_random_uuid();
 update transport_private.state set claim=token,attempted_at=nowms,notice='Calculando con tráfico…' where singleton=true;
 return jsonb_build_object('claim',token,'trip',d.trip,'stops',pending);
end $function$;
update transport_private.state set route=null,claim=null,attempted_at=null,notice='' where singleton=true and not(trip?'end') and (route is not null or claim is not null);
