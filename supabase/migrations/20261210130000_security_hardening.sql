-- Security hardening (applied live as migration "security_hardening").
-- A1 + A3: server-derived names, clamped tags, honest resolve flow
create or replace function public.asks_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare known text[] := array['Supabase','RLS','Realtime','React','CSS','Deploy','AI/prompts','Stripe','Python','General'];
begin
  new.author := auth.uid();
  new.author_name := coalesce((select p.name from public.profiles p where p.id = new.author), 'Someone');
  new.tags := coalesce((select array_agg(t) from (select distinct t from unnest(coalesce(new.tags, '{}')) t where t = any(known) limit 3) s), '{}');
  if array_length(new.tags, 1) > 1 then new.tags := array_remove(new.tags, 'General'); end if;
  if coalesce(array_length(new.tags, 1), 0) = 0 then new.tags := array['General']; end if;
  new.status := 'open'; new.helper := null; new.helper_name := null;
  new.created_at := now(); new.updated_at := now();
  return new;
end $$;
create trigger asks_before_insert before insert on public.asks for each row execute function public.asks_before_insert();

create or replace function public.asks_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- content is immutable after insert
  new.author := old.author; new.author_name := old.author_name; new.text := old.text;
  new.tags := old.tags; new.table_no := old.table_no; new.created_at := old.created_at;

  if new.status = 'coming' and old.status = 'open' then
    if new.helper is distinct from auth.uid() or old.author = auth.uid() then raise exception 'not allowed'; end if;
    new.helper_name := coalesce((select p.name from public.profiles p where p.id = new.helper), 'A kaki');
  elsif new.status = 'solved' then
    if old.author is distinct from auth.uid() or old.status <> 'coming' or old.helper is null then
      raise exception 'only the asker can solve, and only after someone is coming';
    end if;
    new.helper := old.helper; new.helper_name := old.helper_name;
  elsif new.status = 'open' then
    if old.author is distinct from auth.uid() then raise exception 'not allowed'; end if;
    new.helper := null; new.helper_name := null;
  elsif new.status = old.status then
    new.helper := old.helper; new.helper_name := old.helper_name;
  else
    raise exception 'not allowed';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.asks_guard() from public, anon, authenticated;
revoke execute on function public.asks_before_insert() from public, anon, authenticated;

-- A2: consented handshakes via secret per-user meet token
create table public.meet_tokens (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz default now()
);
alter table public.meet_tokens enable row level security;
create policy "meet token owner read" on public.meet_tokens for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.my_meet_token() returns uuid
language plpgsql security definer set search_path = '' as $$
declare t uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select token into t from public.meet_tokens where user_id = auth.uid();
  if t is null then
    insert into public.meet_tokens(user_id) values (auth.uid()) on conflict (user_id) do nothing;
    select token into t from public.meet_tokens where user_id = auth.uid();
  end if;
  return t;
end $$;

create or replace function public.record_handshake(token uuid)
returns table (other uuid, other_name text, already boolean)
language plpgsql security definer set search_path = '' as $$
declare o uuid; me uuid := auth.uid(); n int;
begin
  if me is null then raise exception 'not signed in'; end if;
  select m.user_id into o from public.meet_tokens m where m.token = record_handshake.token;
  if o is null then raise exception 'invalid meet code'; end if;
  if o = me then raise exception 'that is your own code'; end if;
  insert into public.handshakes(a, b) values (least(me, o), greatest(me, o)) on conflict do nothing;
  get diagnostics n = row_count;
  return query select o, (select p.name from public.profiles p where p.id = o), n = 0;
end $$;
revoke execute on function public.my_meet_token() from public, anon;
revoke execute on function public.record_handshake(uuid) from public, anon;
grant execute on function public.my_meet_token() to authenticated;
grant execute on function public.record_handshake(uuid) to authenticated;

drop policy if exists "handshakes insert own" on public.handshakes;
revoke insert, update, delete on public.handshakes from anon, authenticated;
