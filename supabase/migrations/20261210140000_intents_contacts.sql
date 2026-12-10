-- Intent tags + private contacts that are only revealed after a mutual handshake.

-- 1. What each builder is looking for tonight (public, like skills).
alter table public.profiles
  add column if not exists looking_for text[] not null default '{}'
  constraint profiles_looking_for_known check (
    looking_for <@ array['cofounder','teammate','hiring','job','beta-users','feedback','friends']::text[]
  );

-- 2. Contacts live in their own owner-only table, never on world-readable profiles.
create table if not exists public.profile_contacts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  linkedin text check (char_length(linkedin) <= 200),
  github text check (char_length(github) <= 100),
  telegram text check (char_length(telegram) <= 64),
  share_on_scan boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.profile_contacts enable row level security;

create policy "contacts read own" on public.profile_contacts
  for select to authenticated using (user_id = (select auth.uid()));
create policy "contacts insert own" on public.profile_contacts
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "contacts update own" on public.profile_contacts
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.profile_contacts from anon;
grant select, insert, update on public.profile_contacts to authenticated;

-- 3. Everyone I have met, with their contacts only if they chose to share on scan.
create or replace function public.my_connections()
returns table (
  other uuid,
  name text,
  table_no text,
  building text,
  skills text[],
  looking_for text[],
  linkedin text,
  github text,
  telegram text,
  mashup_name text,
  mashup_pitch text,
  met_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with met as (
    select case when h.a = auth.uid() then h.b else h.a end as other, h.created_at
    from public.handshakes h
    where auth.uid() in (h.a, h.b)
  )
  select
    p.id, p.name, p.table_no, p.building, p.skills, p.looking_for,
    case when c.share_on_scan then c.linkedin end,
    case when c.share_on_scan then c.github end,
    case when c.share_on_scan then c.telegram end,
    pt.name, pt.pitch, met.created_at
  from met
  join public.profiles p on p.id = met.other
  left join public.profile_contacts c on c.user_id = met.other
  left join lateral (
    select x.name, x.pitch from public.pitches x
    where (x.a = auth.uid() and x.b = met.other) or (x.a = met.other and x.b = auth.uid())
    order by x.created_at desc limit 1
  ) pt on true
  order by met.created_at desc;
$$;

revoke execute on function public.my_connections() from public, anon;
grant execute on function public.my_connections() to authenticated;
