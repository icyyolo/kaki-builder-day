-- Room constellation: deterministic 2D projection of builder embeddings.
-- Security definer RPC returns only (id, name, x, y) normalized to [0.08, 0.92]
-- so raw embedding vectors are never exposed to the client.

create or replace function public.room_constellation()
returns table (id uuid, name text, x float, y float)
language sql
stable
security definer
set search_path = ''
as $$
  with raw as (
    select
      p.id,
      coalesce(nullif(btrim(p.name), ''), 'Builder') as name,
      coalesce(
        emb.rx,
        case
          when coalesce(cardinality(p.skills), 0) > 0 then (
            0.65::float8 * (
              select avg(cos((pg_catalog.hashtext(s)::float8 / 2147483648.0::float8) * 3.141592653589793::float8))
              from unnest(p.skills) as s
            )
            + 0.25::float8 * (pg_catalog.hashtext(p.id::text || ':x')::float8 / 2147483648.0::float8)
          )
          else 0.85::float8 * (pg_catalog.hashtext(p.id::text || ':x')::float8 / 2147483648.0::float8)
        end
      ) + 0.015::float8 * (pg_catalog.hashtext(p.id::text || ':jx')::float8 / 2147483648.0::float8) as rx,
      coalesce(
        emb.ry,
        case
          when coalesce(cardinality(p.skills), 0) > 0 then (
            0.65::float8 * (
              select avg(sin((pg_catalog.hashtext(s)::float8 / 2147483648.0::float8) * 3.141592653589793::float8))
              from unnest(p.skills) as s
            )
            + 0.25::float8 * (pg_catalog.hashtext(p.id::text || ':y')::float8 / 2147483648.0::float8)
          )
          else 0.85::float8 * (pg_catalog.hashtext(p.id::text || ':y')::float8 / 2147483648.0::float8)
        end
      ) + 0.015::float8 * (pg_catalog.hashtext(p.id::text || ':jy')::float8 / 2147483648.0::float8) as ry
    from public.profiles p
    left join lateral (
      select
        sum(t.val::float8 * cos(t.i::float8 * 2.399963229728653::float8)) as rx,
        sum(t.val::float8 * sin(t.i::float8 * 2.399963229728653::float8)) as ry
      from unnest(p.embedding::real[]) with ordinality as t(val, i)
      where p.embedding is not null
    ) emb on p.embedding is not null
  ),
  bounds as (
    select
      min(rx) as min_x,
      max(rx) as max_x,
      min(ry) as min_y,
      max(ry) as max_y
    from raw
  )
  select
    r.id,
    r.name,
    (0.08::float8 + 0.84::float8 * coalesce((r.rx - b.min_x) / nullif(b.max_x - b.min_x, 0::float8), 0.5::float8))::float8 as x,
    (0.08::float8 + 0.84::float8 * coalesce((r.ry - b.min_y) / nullif(b.max_y - b.min_y, 0::float8), 0.5::float8))::float8 as y
  from raw r
  cross join bounds b
  order by r.id;
$$;

revoke execute on function public.room_constellation() from public, anon;
grant execute on function public.room_constellation() to authenticated;
