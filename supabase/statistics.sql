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
