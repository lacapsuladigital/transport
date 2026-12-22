-- Apply to existing Transport installations. No inventory or trip data changes.
begin;
alter table transport_private.members drop constraint if exists members_role_check;
alter table transport_private.members add constraint members_role_check check(role in ('local','driver','team'));
create or replace function transport_private.read_state() returns jsonb
language plpgsql security definer stable set search_path = '' as $$
declare r text:=transport_private.require_role(); rowdata transport_private.state%rowtype;
begin
 select * into rowdata from transport_private.state where singleton=true;
 return jsonb_build_object('role',r,'trip',rowdata.trip,
   'places',case when r in ('local','team') then rowdata.places else '[]'::jsonb end,
   'route',case when rowdata.attempted_at>transport_private.ms()-300000 then rowdata.route else null end,
   'notice',rowdata.notice,
   'routeDue',not(rowdata.trip?'end') and jsonb_array_length(transport_private.pending(rowdata.trip))>0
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
 if a is null or (r not in ('local','team') and a not in ('start','arrive','done','gps','pause','finish')) then raise exception 'Sin permiso' using errcode='42501'; end if;
 select * into d from transport_private.state where singleton=true for update;
 if a in ('place','removePlace') then
  select (ord-1)::int into i from jsonb_array_elements(d.places) with ordinality as x(item,ord) where item->>'id'=v->>'id';
  if a='removePlace' then
   if i is null then raise exception 'Lugar inexistente'; end if;
   d.places:=d.places-i;
  elsif coalesce(v->>'id','')<>'' then
   if i is null then raise exception 'Lugar inexistente'; end if;
   d.places:=jsonb_set(d.places,array[i::text],transport_private.record(v)||jsonb_build_object('id',v->>'id'));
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
commit;
