-- Intent weighting: 80% project similarity + 20% if what one is looking_for matches the other
-- (hiring<->job, beta-users<->feedback, cofounder/teammate/friends with the same).
create or replace function public.intents_match(x text[], y text[])
returns boolean
language sql immutable
set search_path = ''
as $$
  select exists (
    select 1 from unnest(x) i, unnest(y) j
    where (i, j) in (('hiring','job'), ('job','hiring'), ('beta-users','feedback'), ('feedback','beta-users'),
                     ('cofounder','cofounder'), ('teammate','teammate'), ('friends','friends'))
  );
$$;

create or replace function public.twin_scores(me uuid)
returns table (id uuid, similarity float)
language sql stable
security invoker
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
