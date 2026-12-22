-- Structured addresses, preserving existing stored records and cached clients.
begin;
create or replace function transport_private.record(v jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare k text; val text; result jsonb:='{}'; address text;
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
 return result||jsonb_build_object('address',address);
end $$;
commit;
