-- Run only against a fresh or test Transport database; rolled back.
begin;
insert into auth.users(id,email) values
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71001','transport-test-local@example.invalid'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71002','transport-test-driver@example.invalid');
insert into transport_private.members values
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71001','local'),
 ('d48c1c38-62ba-4e31-906a-7ac1c9e71002','driver');
update transport_private.state set trip=transport_private.new_trip(),places='[]',route=null,claim=null,attempted_at=null,anchor=null;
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
 perform set_config('request.jwt.claim.sub','d48c1c38-62ba-4e31-906a-7ac1c9e71999',true);
 begin
  perform public.transport_state();
  raise exception 'Cuenta ajena autorizada';
 exception when insufficient_privilege then null;
 end;
end $$;
reset role;
select 'OK: permisos, paradas, GPS, cámara, ruta, historial' as result;
rollback;
