-- QA hardening:
-- 1. Prevent clients (anon / authenticated) from reading raw profiles.embedding vectors
--    while keeping UPDATE (embedding) on own row for the embed-profile Edge Function.
-- 2. Move twin_scores / _match_twins / _match_anti_twin to private SECURITY DEFINER helpers
--    so they can still read embeddings after column-level SELECT revocation, and restrict
--    public match_twins / match_anti_twin RPCs to me = auth.uid() while allowing
--    set_handshake_bonus() (invoked by record_handshake) to score both new.a and new.b.

do $$
declare
  cols text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum)
    into cols
  from pg_attribute
  where attrelid = 'public.profiles'::regclass
    and attnum > 0
    and not attisdropped
    and attname <> 'embedding';

  execute 'revoke select on table public.profiles from public, anon, authenticated';
  if cols is not null then
    execute format('grant select (%s) on table public.profiles to authenticated', cols);
  end if;
end $$;

-- Ensure column-level SELECT on embedding is never granted, while UPDATE (embedding) remains intact.
revoke select (embedding) on public.profiles from public, anon, authenticated;
grant update (embedding) on public.profiles to authenticated;

-- Private scoring function: SECURITY DEFINER so it can read profiles.embedding internally,
-- and revoked from all client roles.
create or replace function public.twin_scores(me uuid)
returns table (id uuid, similarity float)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id,
         0.8 * case
           when p.embedding is not null and m.embedding is not null
             then 1 - (p.embedding operator(extensions.<=>) m.embedding)
           else coalesce(
             cardinality(array(select unnest(p.skills) intersect select unnest(m.skills)))::float
             / nullif(cardinality(array(select unnest(p.skills) union select unnest(m.skills))), 0), 0)
         end
         + case when public.intents_match(p.looking_for, m.looking_for) then 0.2 else 0 end
  from public.profiles p, public.profiles m
  where m.id = me and p.id <> me;
$$;
revoke execute on function public.twin_scores(uuid) from public, anon, authenticated;

-- Private internal matching helpers for server-side triggers (set_handshake_bonus)
-- and the auth.uid()-checked client RPCs below.
create or replace function public._match_twins(me uuid, k int default 3)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.table_no, p.building, p.skills, s.similarity
  from public.twin_scores(me) s join public.profiles p on p.id = s.id
  order by s.similarity desc, p.created_at
  limit greatest(0, least(coalesce(k, 3), 50));
$$;
revoke execute on function public._match_twins(uuid, int) from public, anon, authenticated;

create or replace function public._match_anti_twin(me uuid)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.table_no, p.building, p.skills, s.similarity
  from public.twin_scores(me) s join public.profiles p on p.id = s.id
  where (select count(*) from public.twin_scores(me)) <= 3
     or s.id not in (select t.id from public._match_twins(me, 3) t)
  order by s.similarity asc, p.created_at
  limit 1;
$$;
revoke execute on function public._match_anti_twin(uuid) from public, anon, authenticated;

-- Client-facing RPCs: restricted to the signed-in caller's own profile (me = auth.uid()).
create or replace function public.match_twins(me uuid, k int default 3)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or me is distinct from auth.uid() then
    raise exception 'not allowed';
  end if;
  return query select * from public._match_twins(me, k);
end $$;
revoke execute on function public.match_twins(uuid, int) from public, anon;
grant execute on function public.match_twins(uuid, int) to authenticated;

create or replace function public.match_anti_twin(me uuid)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or me is distinct from auth.uid() then
    raise exception 'not allowed';
  end if;
  return query select * from public._match_anti_twin(me);
end $$;
revoke execute on function public.match_anti_twin(uuid) from public, anon;
grant execute on function public.match_anti_twin(uuid) to authenticated;

-- Handshake bonus trigger: evaluates both directions (new.a and new.b) via private helpers
-- so record_handshake() works even though auth.uid() is only one of the two participants.
create or replace function public.set_handshake_bonus()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.bonus := case
    when new.b in (select id from public._match_anti_twin(new.a))
      or new.a in (select id from public._match_anti_twin(new.b)) then 5
    when new.b in (select id from public._match_twins(new.a, 3))
      or new.a in (select id from public._match_twins(new.b, 3)) then 3
    else 1
  end;
  return new;
end $$;
revoke execute on function public.set_handshake_bonus() from public, anon, authenticated;
