-- Pathletics follow: public profiles you can follow, public groups you can join.
-- Paste the whole file into the Supabase SQL editor and press Run, after 20261119000005_plan_tags.sql.
-- It is one transaction: if anything fails, nothing is changed.
--
--   * Profiles are public by default, but only through search, person() and avatars(): plain reads of
--     the profiles table still show just people you share a group, a post, a plan or a follow with.
--     A private profile is hidden from search and can't be newly followed. Going private keeps the
--     followers you already have.
--   * Follows are written only through follow(), unfollow() and remove_follower(). You can read the
--     rows where you are the follower or the one followed, and no others. Removing a follower sticks:
--     he can't follow you again.
--   * You can follow at most 1000 people, and 200 new ones a day.
--   * Each group is public or private. New groups start private. Only the owner changes it
--     (set_group_public), and it goes back to private when the group changes owner. Anyone signed in
--     with a profile can search public groups and join them, under the same size caps as an invite
--     code (10 in a friends group, 50 in a coaching group). Someone removed from a group by another
--     person can't rejoin it that way; an invite code still works.
--   * Nothing here is visible without signing in.

begin;

-- ── Columns ─────────────────────────────────────────────────────────────────────────────────────

alter table public.profiles add column private boolean not null default false;
alter table public.groups add column public boolean not null default false;

-- You change your own switch (the existing rule for updating a profile limits you to your own row).
-- A group's switch has no grant: it changes only through set_group_public().
grant select (private) on public.profiles to authenticated;
grant update (private) on public.profiles to authenticated;

-- ── Follows ─────────────────────────────────────────────────────────────────────────────────────

create table public.follows (
  follower uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  followee uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower, followee),
  check (follower <> followee)
);
create index follows_followee on public.follows (followee);

alter table public.follows enable row level security;
revoke all on public.follows from public, anon, authenticated;
grant select on public.follows to authenticated;

create policy "see the follows you are part of" on public.follows for select to authenticated
  using (private.has_profile() and (follower = (select auth.uid()) or followee = (select auth.uid())));

-- Someone you removed as a follower can't follow you again. Someone removed from a group can't join it
-- again without a code. Kept out of reach of the app.
create table private.follow_blocks (
  blocker uuid not null references public.profiles (id) on delete cascade,
  blocked uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked)
);
create table private.group_bans (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table private.follow_blocks enable row level security;
alter table private.group_bans enable row level security;
revoke all on private.follow_blocks, private.group_bans from public, anon, authenticated;

-- ── Seeing profiles ─────────────────────────────────────────────────────────────────────────────

-- As before, and also: you can see anyone you follow or who follows you.
create or replace function private.can_see_profile(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select u = auth.uid()
    or exists (select 1 from public.group_members a join public.group_members b on b.group_id = a.group_id
               where a.user_id = auth.uid() and b.user_id = u)
    or exists (select 1 from public.posts p where p.author = u and (p.audience = 'everyone'
               or exists (select 1 from public.group_members m where m.group_id = p.group_id and m.user_id = auth.uid())))
    or exists (select 1 from public.plans pl where pl.author = u and pl.listed)
    or exists (select 1 from public.follows f
               where (f.follower = auth.uid() and f.followee = u) or (f.followee = auth.uid() and f.follower = u))
$$;

revoke all on function private.can_see_profile(uuid) from public, anon, authenticated;
grant execute on function private.can_see_profile(uuid) to authenticated;

-- ── Following ───────────────────────────────────────────────────────────────────────────────────

-- Follow someone with a public profile. Up to 1000 people, and 200 new follows a day. A missing, private,
-- blocked or own profile all get the same refusal, so it tells nothing about who blocked whom.
create function public.follow(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  priv boolean;
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  if p_user is null or p_user = me then raise exception 'cannot follow that person' using errcode = '22023'; end if;
  select private into priv from public.profiles where id = p_user;
  if not found or priv or exists (select 1 from private.follow_blocks where blocker = p_user and blocked = me) then
    raise exception 'cannot follow that person' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = me for no key update; -- two taps at once wait their turn
  if (select count(*) from public.follows where follower = me) >= 1000 then
    raise exception 'following too many people'; -- a plain refusal (400), not a server error
  end if;
  if (select count(*) from public.follows where follower = me and created_at > now() - interval '1 day') >= 200 then
    raise exception 'too many new follows today'; -- a plain refusal (400), not a server error
  end if;
  insert into public.follows (follower, followee) values (me, p_user) on conflict do nothing;
end $$;

create function public.unfollow(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  delete from public.follows where follower = auth.uid() and followee = p_user;
end $$;

-- Make someone stop following you, and stay stopped.
create function public.remove_follower(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  if p_user is null or p_user = me or not exists (select 1 from public.profiles where id = p_user) then return; end if;
  delete from public.follows where followee = me and follower = p_user;
  insert into private.follow_blocks (blocker, blocked) values (me, p_user) on conflict do nothing;
end $$;

-- A person's name, picture and follow counts. A public profile is open to anyone signed in; a private
-- one only to those who could see it anyway (you, a group-mate, a follower, someone you follow).
create function public.person(p_user uuid)
  returns table (id uuid, name text, avatar text, followers int, following int, i_follow boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, p.avatar,
         (select count(*) from public.follows f where f.followee = p.id)::int,
         (select count(*) from public.follows f where f.follower = p.id)::int,
         exists (select 1 from public.follows f where f.follower = auth.uid() and f.followee = p.id)
  from public.profiles p
  where p.id = p_user and private.has_profile() and (not p.private or private.can_see_profile(p.id))
$$;

-- Pictures for up to 100 people at once (for a list of search results or followers).
create function public.avatars(p_ids uuid[]) returns table (id uuid, avatar text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  if p_ids is null then return; end if;
  if cardinality(p_ids) > 100 then raise exception 'too many people'; end if;
  return query
    select p.id, p.avatar from public.profiles p
    where p.id = any (p_ids) and (not p.private or private.can_see_profile(p.id));
end $$;

-- The latest posts to everyone from the people you follow.
create function public.following_feed() returns setof public.posts
language sql stable security definer set search_path = '' as $$
  select po.* from public.posts po
  where private.has_profile() and po.audience = 'everyone'
    and exists (select 1 from public.follows f where f.follower = auth.uid() and f.followee = po.author)
  order by po.created_at desc, po.id
  limit 30
$$;

-- ── Search ──────────────────────────────────────────────────────────────────────────────────────

-- Find people by name. Two letters at least; private profiles and you are left out. 20 at most.
create function public.search_people(p_q text) returns table (id uuid, name text, following boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  q text := left(btrim(coalesce(p_q, '')), 40);
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  if char_length(q) < 2 then return; end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
    select p.id, p.name,
           exists (select 1 from public.follows f where f.follower = me and f.followee = p.id)
    from public.profiles p
    where not p.private and p.id <> me and p.name ilike '%' || q || '%'
    order by p.name, p.id
    limit 20;
end $$;

-- Find public groups by name. With less than two letters: the 20 public groups with the most members.
create function public.search_groups(p_q text) returns table (id uuid, name text, kind text, members int, joined boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  q text := left(btrim(coalesce(p_q, '')), 40);
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  if char_length(q) < 2 then
    return query
      select g.id, g.name, g.kind,
             (select count(*) from public.group_members m where m.group_id = g.id)::int as n,
             exists (select 1 from public.group_members m where m.group_id = g.id and m.user_id = me)
      from public.groups g
      where g.public
      order by n desc, g.name, g.id
      limit 20;
    return;
  end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
    select g.id, g.name, g.kind,
           (select count(*) from public.group_members m where m.group_id = g.id)::int,
           exists (select 1 from public.group_members m where m.group_id = g.id and m.user_id = me)
    from public.groups g
    where g.public and g.name ilike '%' || q || '%'
    order by g.name, g.id
    limit 20;
end $$;

-- ── Public groups ───────────────────────────────────────────────────────────────────────────────

-- The owner makes the group public or private. Members who are in stay in.
create function public.set_group_public(p_group uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  perform 1 from public.groups where id = p_group for no key update;
  if not found then raise exception 'no such group' using errcode = 'P0002'; end if;
  if not private.is_owner(p_group) then raise exception 'not the owner' using errcode = '42501'; end if;
  update public.groups set public = coalesce(p_on, false) where id = p_group;
end $$;

-- Join a public group without a code. A friends group holds 10 people and a coaching group 50, as with a code.
create function public.join_public_group(p_group uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  gk text;
  pub boolean;
  cap int := 10;
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  select kind, public into gk, pub from public.groups where id = p_group for no key update;
  if not found or not pub then raise exception 'no such group' using errcode = 'P0002'; end if;
  if exists (select 1 from public.group_members where group_id = p_group and user_id = me) then
    raise exception 'already a member' using errcode = '22023';
  end if;
  if exists (select 1 from private.group_bans where group_id = p_group and user_id = me) then
    raise exception 'cannot join that group' using errcode = '42501';
  end if;
  if gk = 'coaching' then cap := 50; end if;
  if (select count(*) from public.group_members where group_id = p_group) >= cap then
    raise exception 'group full'; -- a plain refusal (400), not a server error
  end if;
  insert into public.group_members (group_id, user_id, role) values (p_group, me, 'member');
  return p_group;
end $$;

-- ── Removals and hand-overs ─────────────────────────────────────────────────────────────────────

-- Use an invite code. As before, except it locks the group row before counting its members, so it and
-- join_public_group can't both take the last place.
create or replace function public.join_with_code(p_code text, p_name text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  c text := private.clean_code(p_code);
  nm text := btrim(coalesce(p_name, ''));
  inv private.invites%rowtype;
  gk text;
  cap int;
begin
  if me is null then return jsonb_build_object('error', 'signed_out'); end if;
  if (select count(*) from private.invite_attempts where user_id = me and at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'too_many_tries');
  end if;
  select * into inv from private.invites where code = c and expires_at > now() and uses < max_uses for update;
  if not found then
    insert into private.invite_attempts (user_id) values (me);
    return jsonb_build_object('error', 'bad_code');
  end if;
  if inv.group_id is not null then
    if exists (select 1 from public.group_members where group_id = inv.group_id and user_id = me) then
      return jsonb_build_object('group', inv.group_id); -- already in: the code isn't used up
    end if;
    select kind into gk from public.groups where id = inv.group_id for no key update; -- so it and join_public_group take turns
    cap := 10;
    if gk = 'coaching' then cap := 50; end if;
    if (select count(*) from public.group_members where group_id = inv.group_id) >= cap then
      return jsonb_build_object('error', 'group_full');
    end if;
  end if;
  if not exists (select 1 from public.profiles where id = me) then
    if char_length(nm) not between 1 and 40 or nm ~ '[[:cntrl:]]' then return jsonb_build_object('error', 'name'); end if;
    insert into public.profiles (id, name) values (me, nm);
  elsif inv.group_id is null then
    return jsonb_build_object('error', 'already_in');
  end if;
  if inv.group_id is not null then
    insert into public.group_members (group_id, user_id) values (inv.group_id, me);
  end if;
  update private.invites set uses = uses + 1 where code = c;
  return jsonb_build_object('group', inv.group_id);
end $$;

-- Removed from a group by someone else: no joining it again without a code. Leaving, deleting your
-- account and the group closing don't count.
create function private.ban_removed_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and old.user_id is distinct from auth.uid()
     and exists (select 1 from public.groups where id = old.group_id)
     and exists (select 1 from public.profiles where id = old.user_id) then
    insert into private.group_bans (group_id, user_id) values (old.group_id, old.user_id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger member_banned after delete on public.group_members
  for each row execute function private.ban_removed_member();

-- A group that changes owner goes back to private.
create function private.owner_changed_private() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.groups set public = false where id = new.group_id and public;
  return null;
end $$;
create trigger member_became_owner_private after update of role on public.group_members
  for each row when (new.role = 'owner' and old.role is distinct from new.role)
  execute function private.owner_changed_private();

revoke all on function private.ban_removed_member(), private.owner_changed_private() from public, anon, authenticated;

-- ── Grants ──────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.follow(uuid), public.unfollow(uuid), public.remove_follower(uuid),
  public.person(uuid), public.avatars(uuid[]), public.following_feed(), public.search_people(text), public.search_groups(text),
  public.set_group_public(uuid, boolean), public.join_public_group(uuid) from public, anon;
grant execute on function public.follow(uuid), public.unfollow(uuid), public.remove_follower(uuid),
  public.person(uuid), public.avatars(uuid[]), public.following_feed(), public.search_people(text), public.search_groups(text),
  public.set_group_public(uuid, boolean), public.join_public_group(uuid) to authenticated;

commit;
