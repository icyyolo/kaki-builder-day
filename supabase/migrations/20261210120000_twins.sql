-- Kaki networking mode: project twins (pgvector), QR handshakes, mashup pitches.
create extension if not exists vector with schema extensions;

alter table public.profiles add column if not exists embedding extensions.vector(1536);

-- Top-k most similar builders to `me` by cosine similarity of profile embeddings.
create or replace function public.match_twins(me uuid, k int default 3)
returns table (id uuid, name text, table_no text, building text, skills text[], similarity float)
language sql stable
security invoker
set search_path = public, extensions
as $$
  select p.id, p.name, p.table_no, p.building, p.skills,
         1 - (p.embedding <=> m.embedding) as similarity
  from profiles p, profiles m
  where m.id = me and p.id <> me
    and p.embedding is not null and m.embedding is not null
  order by p.embedding <=> m.embedding
  limit k;
$$;
revoke execute on function public.match_twins(uuid, int) from public, anon;
grant execute on function public.match_twins(uuid, int) to authenticated;

-- One row per pair, stored with a < b so (least, greatest) is the key.
create table if not exists public.handshakes (
  a uuid not null references public.profiles(id) on delete cascade,
  b uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);
alter table public.handshakes enable row level security;
create policy "handshakes read" on public.handshakes for select to authenticated using (true);
create policy "handshakes insert own" on public.handshakes for insert to authenticated
  with check ((select auth.uid()) in (a, b));

-- Mashup pitches, written by the twin-pitch Edge Function (service role).
create table if not exists public.pitches (
  id bigint generated always as identity primary key,
  a uuid references public.profiles(id) on delete cascade,
  b uuid references public.profiles(id) on delete cascade,
  a_name text,
  b_name text,
  name text not null,
  pitch text not null,
  created_at timestamptz not null default now(),
  unique (a, b)
);
alter table public.pitches enable row level security;
create policy "pitches read" on public.pitches for select to authenticated using (true);

-- Most connected builders (handshakes per person).
create or replace view public.connections with (security_invoker = true) as
  select p.name, count(*)::int as met
  from public.handshakes h
  join public.profiles p on p.id in (h.a, h.b)
  group by p.id, p.name
  order by met desc;

alter publication supabase_realtime add table public.handshakes, public.pitches;
