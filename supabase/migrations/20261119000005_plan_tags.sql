-- Pathletics plan tags: a shared plan carries a type and some goals, so the marketplace can filter and search.
-- Paste the whole file into the Supabase SQL editor and press Run, after 20261119000004_group_admins.sql.
-- It is one transaction: if anything fails, nothing is changed.
--
--   * kind: what sort of training the plan is, one of a fixed list. Plans shared before this become 'other'.
--   * goals: up to 8 short tags (lowercase letters, digits, spaces and hyphens; 1 to 30 characters each).
--   * Authors set both when they share or change a plan. Nothing here is visible without signing in.

begin;

-- Is this a plain list of at most 8 short tags? A check rule can't look inside a list by itself,
-- so it asks this small helper. It reads nothing from the database.
create function private.goals_ok(g text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(array_length(g, 1), 0) <= 8
     and coalesce(array_ndims(g), 1) = 1
     and not exists (select 1 from unnest(g) as t(e) where e is null or e !~ '^[a-z0-9 -]{1,30}$')
$$;

revoke all on function private.goals_ok(text[]) from public, anon;
grant execute on function private.goals_ok(text[]) to authenticated;

alter table public.plans add column kind text not null default 'other'
  check (kind in ('calisthenics', 'weightlifting', 'powerlifting', 'bodybuilding', 'crossfit', 'running', 'mobility', 'other'));
alter table public.plans add column goals text[] not null default '{}'
  check (private.goals_ok(goals));

-- Authors can set them, like the other things they write on their own plan.
grant insert (kind, goals) on public.plans to authenticated;
grant update (kind, goals) on public.plans to authenticated;

-- For the marketplace: filter the listed plans by type, and search them by goal.
create index plans_listed_kind on public.plans (kind, created_at desc) where listed;
create index plans_goals on public.plans using gin (goals);

commit;
