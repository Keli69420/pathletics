-- Pathletics notifications: a phone hears about a new workout note, a new plan or a changed plan.
-- Paste the whole file into the Supabase SQL editor and press Run, after 20261227000001_workout_notes.sql.
-- It is one transaction: if anything fails, nothing is changed.
--
--   * A phone that switches notifications on saves its push address here (save_push_device). Only the
--     real push services of Apple, Google, Mozilla and Microsoft are taken, because the server posts to it.
--   * A trigger puts a short line in a queue and calls the `push` function (supabase/functions/push),
--     which takes the queue and sends it. A note's text is never part of it: lock screens show it.
--   * A notification that fails never stops the note or plan from being saved.
--   * The app can't read any of these tables. The three functions the `push` function uses need the
--     server key and a second secret (the hook) that only the database knows.
--   * The key pair notifications are signed with is made by the function the first time it runs
--     (owner snippet 16) and stays in the database.
--   * Deleting an account takes its phones and anything still queued for it.

begin;

create extension if not exists pg_net;

-- ── Tables ──────────────────────────────────────────────────────────────────────────────────────

-- One row: where the function lives, the hook secret and the signing keys.
create table private.push_config (
  id boolean primary key default true check (id),
  url text default 'https://wdmfmigipckgzfjamdje.supabase.co/functions/v1/push',
  hook text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  vapid_public text,
  vapid_private jsonb
);
insert into private.push_config default values;

create table private.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The host must be followed by "/" at once, so no user name, port or look-alike host gets through.
  constraint push_devices_endpoint check (char_length(endpoint) <= 1000 and endpoint ~
    '^https://(([a-z0-9-]+\.)*push\.apple\.com|fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[!-~]*$')
);
create index push_devices_user on private.push_devices (user_id);

create table private.push_queue (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) <= 100),
  body text not null check (char_length(body) <= 200),
  tag text not null,
  path text not null,
  created_at timestamptz not null default now()
);
create index push_queue_user on private.push_queue (user_id, tag);

alter table private.push_config enable row level security;
alter table private.push_devices enable row level security;
alter table private.push_queue enable row level security;

revoke all on private.push_config, private.push_devices, private.push_queue from public, anon, authenticated;

-- ── For the app ─────────────────────────────────────────────────────────────────────────────────

-- The public half of the signing key, which a phone needs to subscribe. Null until it has been made.
create function public.push_key() returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  return (select vapid_public from private.push_config);
end $$;

-- Save this phone. A phone belongs to whoever saved it last, so after signing in as someone else it
-- stops getting the first person's notifications. At most 10 phones each; the oldest go.
create function public.save_push_device(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  -- One save at a time per person, so parallel calls can't get past the 10.
  perform pg_advisory_xact_lock(hashtextextended('push_device ' || me::text, 0));
  -- The table's own checks decide what a good address and key look like.
  begin
    insert into private.push_devices (user_id, endpoint, p256dh, auth, updated_at)
    values (me, p_endpoint, p_p256dh, p_auth, clock_timestamp())
    on conflict (endpoint) do update
      set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at;
  exception when check_violation or not_null_violation then
    raise exception 'bad device';
  end;
  delete from private.push_devices where user_id = me and id not in (
    select d.id from private.push_devices d where d.user_id = me order by d.updated_at desc, d.id limit 10);
end $$;

-- Notifications switched off on this phone.
create function public.remove_push_device(p_endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  delete from private.push_devices where endpoint = p_endpoint and user_id = auth.uid();
end $$;

-- ── For the push function ───────────────────────────────────────────────────────────────────────

-- The server key alone isn't enough: the caller must also know the hook.
create function private.push_check(p_hook text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_hook is null or not exists (select 1 from private.push_config where hook = p_hook) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end $$;

-- Take what is waiting, with the keys and each person's phones. A row is handed out once; two calls at
-- the same time get different rows. Anything older than a day is no longer news.
create function public.push_claim(p_hook text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  list jsonb;
  cfg private.push_config%rowtype;
begin
  perform private.push_check(p_hook);
  delete from private.push_queue where id in (
    select q.id from private.push_queue q where q.created_at < now() - interval '1 day' for update skip locked);
  with picked as (
    select q.id from private.push_queue q order by q.id limit 200 for update skip locked
  ), taken as (
    delete from private.push_queue q using picked p where q.id = p.id returning q.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('title', t.title, 'body', t.body, 'tag', t.tag, 'path', t.path,
      'devices', (select coalesce(jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth)), '[]'::jsonb)
                  from private.push_devices d where d.user_id = t.user_id)) order by t.id), '[]'::jsonb)
  into list from taken t;
  select * into cfg from private.push_config;
  return jsonb_build_object('public', cfg.vapid_public, 'private', cfg.vapid_private, 'items', list);
end $$;

-- Keep the first key pair ever made. Phones are subscribed to it, so it is never replaced here.
create function public.push_keys(p_hook text, p_public text, p_private jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.push_check(p_hook);
  if p_public is null or p_private is null then return; end if;
  update private.push_config set vapid_public = p_public, vapid_private = p_private where vapid_public is null;
end $$;

-- Phones the push service says are gone.
create function public.push_gone(p_hook text, p_endpoints text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.push_check(p_hook);
  delete from private.push_devices where endpoint = any (p_endpoints);
end $$;

-- ── Queuing ─────────────────────────────────────────────────────────────────────────────────────

-- Wake the function. pg_net sends only after the transaction commits, so it finds the queued rows.
create function private.push_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare cfg private.push_config%rowtype;
begin
  select * into cfg from private.push_config;
  perform net.http_post(url := cfg.url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-hook', cfg.hook),
    timeout_milliseconds := 5000);
end $$;

-- Queue one line for one person. Nothing to do without a phone. A newer line with the same tag
-- replaces one still waiting.
create function private.push_add(p_user uuid, p_title text, p_body text, p_tag text, p_path text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.push_devices where user_id = p_user) then return false; end if;
  delete from private.push_queue where user_id = p_user and tag = p_tag;
  insert into private.push_queue (user_id, title, body, tag, path)
  values (p_user, left(p_title, 100), left(p_body, 200), p_tag, p_path);
  return true;
end $$;

-- ── Triggers ────────────────────────────────────────────────────────────────────────────────────

-- Each runs once per statement, so one statement wakes the function at most once. All the work sits in
-- its own block that swallows errors: a notification must never stop a note or plan from saving.

create function private.push_on_note() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  x record;
  queued boolean := false;
begin
  begin
    for x in
      select w.student, w.coach, w.author, w.day, p.name
      from new_rows w join public.profiles p on p.id = w.author
    loop
      -- The day's name only, never the note's text.
      if x.author = x.coach then
        if private.push_add(x.student, left(x.name, 60) || ' commented', x.day, 'note', 'home') then queued := true; end if;
      else
        if private.push_add(x.coach, left(x.name, 60) || ' wrote to you', x.day, 'note-' || x.student::text, 'groups') then
          queued := true;
        end if;
      end if;
    end loop;
    if queued then perform private.push_kick(); end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger push_note after insert on public.workout_notes
  referencing new table as new_rows for each statement execute function private.push_on_note();

create function private.push_on_assign() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  x record;
  queued boolean := false;
begin
  begin
    for x in
      select a.student, p.name, pl.title
      from new_rows a
      join public.profiles p on p.id = a.coach
      join public.plans pl on pl.id = a.plan_id
    loop
      if private.push_add(x.student, left(x.name, 60) || ' gave you a plan', x.title, 'plan', 'plan') then queued := true; end if;
    end loop;
    if queued then perform private.push_kick(); end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger push_assign after insert on public.assignments
  referencing new table as new_rows for each statement execute function private.push_on_assign();

-- A different plan in the same place. One with the same title reads as an update (a coach's version
-- for one student, say).
create function private.push_on_reassign() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  x record;
  words text;
  queued boolean := false;
begin
  begin
    for x in
      select a.student, p.name, pl.title, was.title as old_title
      from new_rows a
      join old_rows o on o.id = a.id and o.plan_id is distinct from a.plan_id
      join public.profiles p on p.id = a.coach
      join public.plans pl on pl.id = a.plan_id
      left join public.plans was on was.id = o.plan_id
    loop
      words := ' gave you a plan';
      if x.old_title = x.title then words := ' updated your plan'; end if;
      if private.push_add(x.student, left(x.name, 60) || words, x.title, 'plan', 'plan') then queued := true; end if;
    end loop;
    if queued then perform private.push_kick(); end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger push_reassign after update on public.assignments
  referencing old table as old_rows new table as new_rows for each statement execute function private.push_on_reassign();

-- The author changes a plan someone is following.
create function private.push_on_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  x record;
  queued boolean := false;
begin
  begin
    for x in
      select distinct a.student, p.name, n.title
      from new_rows n
      join old_rows o on o.id = n.id and (o.title is distinct from n.title or o.body is distinct from n.body)
      join public.assignments a on a.plan_id = n.id
      join public.profiles p on p.id = n.author
    loop
      if private.push_add(x.student, left(x.name, 60) || ' updated your plan', x.title, 'plan', 'plan') then queued := true; end if;
    end loop;
    if queued then perform private.push_kick(); end if;
  exception when others then null;
  end;
  return null;
end $$;
create trigger push_plan after update on public.plans
  referencing old table as old_rows new table as new_rows for each statement execute function private.push_on_plan();

-- ── Grants ──────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.push_key(), public.save_push_device(text, text, text), public.remove_push_device(text),
  public.push_claim(text), public.push_keys(text, text, jsonb), public.push_gone(text, text[]),
  private.push_check(text), private.push_kick(), private.push_add(uuid, text, text, text, text),
  private.push_on_note(), private.push_on_assign(), private.push_on_reassign(), private.push_on_plan()
  from public, anon, authenticated;
grant execute on function public.push_key(), public.save_push_device(text, text, text), public.remove_push_device(text)
  to authenticated;
grant execute on function public.push_claim(text), public.push_keys(text, text, jsonb), public.push_gone(text, text[])
  to service_role;

commit;
