-- Transport: independent tables, auth membership and RPCs. Existing Llegenda objects are untouched.
begin;
create schema if not exists transport_private;
revoke all on schema transport_private from public, anon, authenticated;
grant usage on schema transport_private to authenticated, service_role;
create table if not exists transport_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('local','driver','team'))
);
create table if not exists transport_private.state (
  singleton boolean primary key default true check(singleton),
  trip jsonb not null,
  places jsonb not null default '[]',
  route jsonb,
  notice text not null default '',
  claim uuid,
  attempted_at bigint,
  anchor jsonb
);
create table if not exists transport_private.history (
  id uuid primary key,
  trip jsonb not null,
  closed_at bigint not null
);
alter table transport_private.members enable row level security;
alter table transport_private.state enable row level security;
alter table transport_private.history enable row level security;
revoke all on all tables in schema transport_private from public, anon, authenticated;
create or replace function transport_private.ms() returns bigint
language sql stable set search_path = '' as $$ select (extract(epoch from statement_timestamp())*1000)::bigint $$;
create or replace function transport_private.new_trip() returns jsonb
language sql volatile set search_path = '' as $$
select jsonb_build_object('id',gen_random_uuid(),'created',transport_private.ms(),'meters',0,'stops','[]'::jsonb)
$$;
insert into transport_private.state(trip) values (transport_private.new_trip()) on conflict do nothing;

create or replace function transport_private.member_role() returns text
language sql security definer stable set search_path = '' as $$
select role from transport_private.members where user_id=auth.uid()
$$;
create or replace function transport_private.require_role() returns text
language plpgsql security definer stable set search_path = '' as $$
declare r text:=transport_private.member_role();
begin
 if r is null then raise exception 'Sin acceso a Transport' using errcode='42501'; end if;
 return r;
end $$;
create or replace function transport_private.pending(t jsonb) returns jsonb
language sql immutable set search_path = '' as $$
select coalesce(jsonb_agg(s),'[]'::jsonb) from jsonb_array_elements(t->'stops') s where not(s?'done')
$$;
create or replace function transport_private.record(v jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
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
end $$;
create or replace function transport_private.read_state() returns jsonb
language plpgsql security definer stable set search_path = '' as $$
declare r text:=transport_private.require_role(); rowdata transport_private.state%rowtype;
begin
 select * into rowdata from transport_private.state where singleton=true;
 return jsonb_build_object('role',r,'trip',rowdata.trip,
   'places',case when r in ('local','team') then rowdata.places else '[]'::jsonb end,
   'route',case when not(rowdata.trip?'start') or rowdata.attempted_at>transport_private.ms()-300000 then rowdata.route else null end,
   'notice',rowdata.notice,
   'routeDue',not(rowdata.trip?'end') and (jsonb_array_length(transport_private.pending(rowdata.trip))>0 or rowdata.trip?'start')
    and (rowdata.attempted_at is null or ((rowdata.trip?'start') and rowdata.attempted_at<transport_private.ms()-120000)));
end $$;
create or replace function transport_private.read_history() returns jsonb
language plpgsql security definer stable set search_path = '' as $$
begin
 if transport_private.require_role() not in ('local','team') then raise exception 'Sin permiso' using errcode='42501'; end if;
 return (select coalesce(jsonb_agg(x.trip order by x.closed_at desc),'[]'::jsonb) from
 (select trip,closed_at from transport_private.history order by closed_at desc limit 50)x);
end $$;
create or replace function transport_private.action(v jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
end $$;

-- Route claims prevent duplicate Google requests from two simultaneously connected devices.
create or replace function transport_private.claim_route() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text:=transport_private.require_role(); d transport_private.state%rowtype; token uuid; nowms bigint:=transport_private.ms(); pending jsonb;
begin
 select * into d from transport_private.state where singleton=true for update;
 pending:=transport_private.pending(d.trip);
 if d.trip?'end' or (jsonb_array_length(pending)=0 and not(d.trip?'start')) or (d.attempted_at is not null and (not(d.trip?'start') or d.attempted_at>nowms-120000)) then return null; end if;
 token:=gen_random_uuid();
 update transport_private.state set claim=token,attempted_at=nowms,notice='Calculando con tráfico…' where singleton=true;
 return jsonb_build_object('claim',token,'trip',d.trip,'stops',pending);
end $$;
create or replace function transport_private.route_result(token uuid, result jsonb, message text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
 update transport_private.state set route=result,notice=left(coalesce(message,''),250),claim=null where singleton=true and claim=token;
 return found;
end $$;
grant select,update on transport_private.state to service_role;

-- Exposed invoker wrappers; all privileged logic remains inside the non-exposed schema.
create or replace function public.transport_state() returns jsonb language sql security invoker stable set search_path='' as $$select transport_private.read_state()$$;
create or replace function public.transport_history() returns jsonb language sql security invoker stable set search_path='' as $$select transport_private.read_history()$$;
create or replace function public.transport_action(v jsonb) returns jsonb language sql security invoker set search_path='' as $$select transport_private.action(v)$$;
create or replace function public.transport_claim_route() returns jsonb language sql security invoker set search_path='' as $$select transport_private.claim_route()$$;
create or replace function public.transport_route_result(token uuid,result jsonb,message text) returns boolean language sql security invoker set search_path='' as $$select transport_private.route_result(token,result,message)$$;

create or replace function transport_private.camera_allowed(topic text, writing boolean) returns boolean
language sql stable security definer set search_path='' as $$
select coalesce((
 select (case role when 'team' then topic in ('transport-camera:'||(s.trip->>'id')||':frames','transport-camera:'||(s.trip->>'id')||':requests')
                   when 'driver' then topic='transport-camera:'||(s.trip->>'id')||case when writing then ':frames' else ':requests' end
                   when 'local' then topic='transport-camera:'||(s.trip->>'id')||case when writing then ':requests' else ':frames' end end)
 from transport_private.members m cross join transport_private.state s
 where m.user_id=auth.uid() and s.trip?'start' and not(s.trip?'end')
),false)
$$;
revoke execute on all functions in schema transport_private from public,anon,authenticated;
grant execute on function transport_private.read_state(),transport_private.read_history(),transport_private.action(jsonb),transport_private.claim_route(),transport_private.camera_allowed(text,boolean) to authenticated;
grant execute on function transport_private.route_result(uuid,jsonb,text) to service_role;
revoke execute on function public.transport_state(),public.transport_history(),public.transport_action(jsonb),public.transport_claim_route(),public.transport_route_result(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.transport_state(),public.transport_history(),public.transport_action(jsonb),public.transport_claim_route() to authenticated;
grant execute on function public.transport_route_result(uuid,jsonb,text) to service_role;
drop policy if exists transport_camera_receive on realtime.messages;
create policy transport_camera_receive on realtime.messages for select to authenticated using (extension='broadcast' and (select transport_private.camera_allowed(realtime.topic(),false)));
drop policy if exists transport_camera_send on realtime.messages;
create policy transport_camera_send on realtime.messages for insert to authenticated with check (extension='broadcast' and (select transport_private.camera_allowed(realtime.topic(),true)));
-- Restrictive guards ensure other apps' permissive policies cannot grant Transport camera access.
drop policy if exists transport_camera_receive_guard on realtime.messages;
create policy transport_camera_receive_guard on realtime.messages as restrictive for select to authenticated using (coalesce(realtime.topic(),'') not like 'transport-camera:%' or (extension='broadcast' and (select transport_private.camera_allowed(realtime.topic(),false))));
drop policy if exists transport_camera_send_guard on realtime.messages;
create policy transport_camera_send_guard on realtime.messages as restrictive for insert to authenticated with check (coalesce(realtime.topic(),'') not like 'transport-camera:%' or (extension='broadcast' and (select transport_private.camera_allowed(realtime.topic(),true))));
-- Paginated read-only statistics for the existing Transport team.
create index if not exists transport_history_closed_at_id_idx on transport_private.history (closed_at desc, id desc);

create or replace function transport_private.stats_page(p_before_closed bigint default null,p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
 if transport_private.require_role() not in ('local','team') then raise exception 'Sin permiso' using errcode='42501'; end if;
 if (p_before_closed is null) <> (p_before_id is null) then raise exception 'Cursor no vàlid' using errcode='22023'; end if;
 return (
   select coalesce(jsonb_agg(
     jsonb_build_object(
       'id',h.id,'closedAt',h.closed_at,
       'created',h.trip->'created','start',h.trip->'start','end',h.trip->'end',
       'meters',h.trip->'meters','returnedAt',h.trip->'returnedAt',
       'stops',coalesce((
         select jsonb_agg(jsonb_build_object(
           'id',p->'id','name',p->'name','address',p->'address','task',p->'task',
           'arrived',p->'arrived','done',p->'done'
         ) order by ord)
         from jsonb_array_elements(coalesce(h.trip->'stops','[]'::jsonb)) with ordinality as x(p,ord)
         where p?'done'
       ),'[]'::jsonb)
     ) order by h.closed_at desc,h.id desc),'[]'::jsonb)
   from (
     select id,trip,closed_at from transport_private.history
     where p_before_closed is null or (closed_at,id)<(p_before_closed,p_before_id)
     order by closed_at desc,id desc limit 100
   ) h
 );
end $$;

create or replace function public.transport_stats_page(p_before_closed bigint default null,p_before_id uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
select transport_private.stats_page(p_before_closed,p_before_id)
$$;

revoke all on function transport_private.stats_page(bigint,uuid),public.transport_stats_page(bigint,uuid) from public,anon,authenticated;
grant execute on function transport_private.stats_page(bigint,uuid),public.transport_stats_page(bigint,uuid) to authenticated;

commit;
