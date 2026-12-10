-- Anti-twin + stored handshake bonus.
-- One similarity score for every pair: cosine of embeddings when both exist,
-- otherwise Jaccard overlap of skills. Twins = top 3, anti-twin = the least similar.

create or replace function public.twin_scores(me uuid)
returns table (id uuid, similarity float)
language sql stable
security invoker
set search_path = ''
as $$
  select p.id,
         case
           when p.embedding is not null and m.embedding is not null
             then 1 - (p.embedding operator(extensions.<=>) m.embedding)
           else coalesce(
             cardinality(array(select unnest(p.skills) intersect select unnest(m.skills)))::float
             / nullif(cardinality(array(select unnest(p.skills) union select unnest(m.skills))), 0), 0)
         end
  from public.profiles p, public.profiles m
  where m.id = me and p.id <> me;
$$;

create or replace function public.match_twins(me uuid, k int default 3)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language sql stable
security invoker
set search_path = ''
as $$
  select p.id, p.name, p.table_no, p.building, p.skills, s.similarity
  from public.twin_scores(me) s join public.profiles p on p.id = s.id
  order by s.similarity desc, p.created_at
  limit k;
$$;

-- Least similar builder, skipping anyone already in my top 3 when possible.
create or replace function public.match_anti_twin(me uuid)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language sql stable
security invoker
set search_path = ''
as $$
  select p.id, p.name, p.table_no, p.building, p.skills, s.similarity
  from public.twin_scores(me) s join public.profiles p on p.id = s.id
  where (select count(*) from public.twin_scores(me)) <= 3
     or s.id not in (select t.id from public.match_twins(me, 3) t)
  order by s.similarity asc, p.created_at
  limit 1;
$$;

revoke execute on function public.twin_scores(uuid) from public, anon;
revoke execute on function public.match_twins(uuid, int) from public, anon;
revoke execute on function public.match_anti_twin(uuid) from public, anon;
grant execute on function public.twin_scores(uuid) to authenticated;
grant execute on function public.match_twins(uuid, int) to authenticated;
grant execute on function public.match_anti_twin(uuid) to authenticated;

-- Bonus is decided once, when the handshake is inserted, so every screen agrees.
-- 5 = anti-twin (either direction), 3 = top-3 twin (either direction), 1 = anyone else.
alter table public.handshakes add column if not exists bonus int not null default 1;

create or replace function public.set_handshake_bonus()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.bonus := case
    when new.b in (select id from public.match_anti_twin(new.a))
      or new.a in (select id from public.match_anti_twin(new.b)) then 5
    when new.b in (select id from public.match_twins(new.a, 3))
      or new.a in (select id from public.match_twins(new.b, 3)) then 3
    else 1
  end;
  return new;
end $$;
revoke execute on function public.set_handshake_bonus() from public, anon, authenticated;

drop trigger if exists handshakes_bonus on public.handshakes;
create trigger handshakes_bonus before insert on public.handshakes
  for each row execute function public.set_handshake_bonus();

-- Most connected now ranks by points, not just count.
create or replace view public.connections with (security_invoker = true) as
  select p.name, count(*)::int as met, sum(h.bonus)::int as points
  from public.handshakes h
  join public.profiles p on p.id in (h.a, h.b)
  group by p.id, p.name
  order by points desc, met desc;

-- Backfill handshakes made before the trigger existed.
update public.handshakes h set bonus = case
    when h.b in (select id from public.match_anti_twin(h.a)) or h.a in (select id from public.match_anti_twin(h.b)) then 5
    when h.b in (select id from public.match_twins(h.a, 3)) or h.a in (select id from public.match_twins(h.b, 3)) then 3
    else 1 end;
