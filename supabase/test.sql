-- Run only against a fresh or test Transport database; rolled back.
begin;
do $$
declare a jsonb:='{"name":"Estudio","contact":"Recepción","phone":"123","via":"Carrer","street":"de la Pau","number":"12","postalCode":"08850","city":"Gavà","address":"Incorrecta"}';
r jsonb;
begin
 r:=transport_private.record(a);
 if r->>'address'<>'Carrer de la Pau, 12, 08850 Gavà, España' or r->>'postalCode'<>'08850' then raise exception 'Dirección estructurada incorrecta'; end if;
 begin
  perform transport_private.record(a||'{"postalCode":"085"}'::jsonb);
  raise exception 'CP inválido aceptado';
 exception when invalid_parameter_value then null;
 end;
 begin
  perform transport_private.record(a-'city');
  raise exception 'Dirección incompleta aceptada';
 exception when invalid_parameter_value then null;
 end;
end $$;
insert into auth.users(id,email) values
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71001','transport-test-local@example.invalid'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71002','transport-test-driver@example.invalid'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71003','transport-test-team@example.invalid');
insert into transport_private.members values
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71001','local'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71002','driver'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71003','team');
update transport_private.state set trip=transport_private.new_trip(),places='[]',route=null,claim=null,attempted_at=null,anchor=null where singleton=true;
set local role authenticated;
do $$
declare t jsonb; tid text; sid text; claim jsonb; fields jsonb:='{"name":"Estudio","address":"Barcelona","contact":"Recepción","phone":"123","notes":"Dejar material"}';
begin
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71001',true);
 t:=public.transport_state();
 if t->>'role'<>'local' then raise exception 'Rol local incorrecto'; end if;
 tid:=t->'trip'->>'id';
 perform public.transport_action(fields||jsonb_build_object('action','place'));
 perform public.transport_action(jsonb_build_object('action','start','trip',tid));
 perform public.transport_action(fields||jsonb_build_object('action','add','trip',tid));
 claim:=public.transport_claim_route();
 if claim is null or public.transport_claim_route() is not null then raise exception 'Falló exclusión de cálculo'; end if;
 if not transport_private.camera_allowed('transport-camera:'||tid||':requests',true) or transport_private.camera_allowed('transport-camera:'||tid||':frames',true) then raise exception 'Permisos cámara local'; end if;
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71002',true);
 t:=public.transport_state();
 if t->>'role'<>'driver' or t->'places'<>'[]'::jsonb then raise exception 'Privacidad incorrecta'; end if;
 sid:=t->'trip'->'stops'->0->>'id';
 if sid is null then raise exception 'No llegó parada'; end if;
 begin
  perform public.transport_action(fields||jsonb_build_object('action','add','trip',tid));
  raise exception 'Conductor pudo añadir una parada';
 exception when insufficient_privilege then null;
 end;
 if not transport_private.camera_allowed('transport-camera:'||tid||':frames',true) or transport_private.camera_allowed('transport-camera:'||tid||':requests',true) then raise exception 'Permisos cámara conductor'; end if;
 perform public.transport_action(jsonb_build_object('action','gps','trip',tid,'lat',41.3,'lng',2.1,'accuracy',5));
 perform public.transport_action(jsonb_build_object('action','arrive','trip',tid,'id',sid));
 perform public.transport_action(jsonb_build_object('action','done','trip',tid,'id',sid));
 perform public.transport_action(jsonb_build_object('action','finish','trip',tid));
 if transport_private.camera_allowed('transport-camera:'||tid||':frames',true) then raise exception 'Cámara permitida en ruta cerrada'; end if;
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71001',true);
 if not exists(select 1 from jsonb_array_elements(public.transport_history()) x where x->>'id'=tid) then raise exception 'Falta historial'; end if;
 perform public.transport_action(jsonb_build_object('action','new','trip',tid));
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71003',true);
 t:=public.transport_state();
 if t->>'role'<>'team' or jsonb_array_length(t->'places')<1 then raise exception 'Rol equipo incorrecto'; end if;
 tid:=t->'trip'->>'id';
 perform public.transport_action(fields||jsonb_build_object('action','add','trip',tid));
 perform public.transport_action(jsonb_build_object('action','start','trip',tid));
 if not transport_private.camera_allowed('transport-camera:'||tid||':requests',true)
 or not transport_private.camera_allowed('transport-camera:'||tid||':frames',true)
 or not transport_private.camera_allowed('transport-camera:'||tid||':frames',false)
 or not transport_private.camera_allowed('transport-camera:'||tid||':requests',false) then raise exception 'Permisos equipo incorrectos'; end if;
 if transport_private.camera_allowed('transport-camera:una-ruta-distinta:frames',true) then raise exception 'Otro canal autorizado'; end if;
 perform public.transport_action(jsonb_build_object('action','gps','trip',tid,'device','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','lat',41.3,'lng',2.1,'accuracy',5));
 begin
  perform public.transport_action(jsonb_build_object('action','gps','trip',tid,'device','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','lat',41.3,'lng',2.1,'accuracy',5));
  raise exception 'Segundo dispositivo GPS autorizado';
 exception when raise_exception then
  if sqlerrm<>'Otro dispositivo está compartiendo GPS' then raise; end if;
 end;
 begin
  perform public.transport_action(jsonb_build_object('action','pause','trip',tid,'device','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
  raise exception 'Segundo dispositivo pudo detener GPS';
 exception when raise_exception then
  if sqlerrm<>'Otro dispositivo está compartiendo GPS' then raise; end if;
 end;
 perform public.transport_action(jsonb_build_object('action','pause','trip',tid,'device','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'));
 perform public.transport_action(jsonb_build_object('action','gps','trip',tid,'device','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','lat',41.3,'lng',2.1,'accuracy',5));
 sid:=public.transport_state()->'trip'->'stops'->0->>'id';
 perform public.transport_action(jsonb_build_object('action','arrive','trip',tid,'id',sid));
 perform public.transport_action(jsonb_build_object('action','done','trip',tid,'id',sid));
 perform public.transport_action(jsonb_build_object('action','finish','trip',tid));
 if not exists(select 1 from jsonb_array_elements(public.transport_history()) x where x->>'id'=tid) then raise exception 'Equipo no accede al historial'; end if;
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71999',true);
 begin
  perform public.transport_state();
  raise exception 'Cuenta ajena autorizada';
 exception when insufficient_privilege then null;
 end;
end $$;
reset role;
select 'OK: equipo, roles, paradas, GPS por dispositivo, cámara, ruta, historial' as result;
rollback;
