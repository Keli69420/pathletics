-- Pathletics Groups: checks that the rules hold. Paste into the Supabase SQL editor and press Run.
-- It makes four made-up people (and some fillers for the full-group checks), tries everything they should and shouldn't be able to do, then
-- deletes them again. The last line says PASS. On a failure it stops with "FAIL: <what went wrong>"
-- and nothing it made is kept.

do $$
declare
  a constant uuid := '7e570000-0000-4000-8000-00000000000a'; -- joins, makes a group, posts
  b constant uuid := '7e570000-0000-4000-8000-00000000000b'; -- joins, later joins a's group
  c constant uuid := '7e570000-0000-4000-8000-00000000000c'; -- joins, never in a group
  d constant uuid := '7e570000-0000-4000-8000-00000000000d'; -- has an account but no invite
  g uuid;
  k text;
  pg uuid; -- a's post to the group
  pe uuid; -- a's post to everyone
  pb uuid; -- b's post to the group
  pl uuid; -- a's plan
  pl2 uuid; -- b's plan
  pp uuid; -- a's post of his plan to the group
  g2 uuid; -- a's coaching group
  gf uuid; -- a friends group with 10 people
  gc uuid; -- a coaching group with 10 people
  gk uuid; -- a's coaching group that b takes over
  ga uuid; -- a's coaching group for assigning plans
  pa uuid; -- a's unlisted plan to assign
  pa2 uuid; -- a's second plan
  pbx uuid; -- b's plan
  asg uuid; -- an assignment
  px uuid; -- c's post of a's plan, once it's listed
  r jsonb;
  n int;
  checks int := 0;
begin
  -- Setup, as the database owner.
  insert into auth.users (id, email, aud, role) values
    (a, 'a@test.invalid', 'authenticated', 'authenticated'), (b, 'b@test.invalid', 'authenticated', 'authenticated'),
    (c, 'c@test.invalid', 'authenticated', 'authenticated'), (d, 'd@test.invalid', 'authenticated', 'authenticated');
  insert into private.invites (code, max_uses, expires_at) values
    ('TESTAAAA', 1, now() + interval '1 day'), ('TESTBBBB', 1, now() + interval '1 day'),
    ('TESTCCCC', 1, now() + interval '1 day'), ('TESTEXPD', 5, now() - interval '1 minute');

  -- Signed out: no access to anything.
  perform set_config('role', 'anon', true);
  begin perform 1 from public.posts; assert false, 'signed out could read posts';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform 1 from public.profiles; assert false, 'signed out could read profiles';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.join_with_code('TESTAAAA', 'x'); assert false, 'signed out could use a code';
  exception when insufficient_privilege then checks := checks + 1; end;
  reset role;

  -- The sign-up hook.
  assert public.hook_require_invite('{"user":{"user_metadata":{"invite":"test-aaaa"}}}') = '{}'::jsonb, 'hook refused a good code';
  assert public.hook_require_invite('{"user":{"user_metadata":{"invite":"TESTZZZZ"}}}') ? 'error', 'hook let a wrong code in';
  assert public.hook_require_invite('{"user":{"user_metadata":{"invite":"TESTEXPD"}}}') ? 'error', 'hook let an old code in';
  assert public.hook_require_invite('{"user":{"user_metadata":{}}}') ? 'error', 'hook let a sign-up without a code in';
  checks := checks + 4;

  -- d: an account without an invite sees nothing and can do nothing.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', d, 'role', 'authenticated')::text, true);
  begin perform public.hook_require_invite('{}'); assert false, 'the app could call the sign-up hook';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.create_group('x'); assert false, 'no profile, but made a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot) values ('activity', 'everyone', '{}');
    assert false, 'no profile, but posted';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform 1 from private.invites; assert false, 'read the invite codes';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.profiles (id, name) values (d, 'Sneaky'); assert false, 'made a profile without a code';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- Codes: wrong, old, then right.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  assert public.join_with_code('TESTZZZZ', 'Ann') ->> 'error' = 'bad_code', 'a wrong code worked';
  assert public.join_with_code('TESTEXPD', 'Ann') ->> 'error' = 'bad_code', 'an old code worked';
  assert public.join_with_code('TESTAAAA', '   ') ->> 'error' = 'name', 'joined without a name';
  r := public.join_with_code('test-aaaa', ' Ann ');
  assert r ? 'group' and not r ? 'error', 'a good code failed: ' || r;
  assert (select name from public.profiles where id = a) = 'Ann', 'profile not made';
  checks := checks + 5;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert public.join_with_code('TESTAAAA', 'Ben') ->> 'error' = 'bad_code', 'a used-up code worked twice';
  assert not (public.join_with_code('TESTBBBB', 'Ben') ? 'error'), 'b could not join';
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  assert not (public.join_with_code('TESTCCCC', 'Cat') ? 'error'), 'c could not join';
  checks := checks + 3;

  -- a makes a group and posts to it and to everyone.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  g := public.create_group('Bar crew');
  assert private.is_owner(g), 'a does not own the new group';
  assert (select kind from public.groups where id = g) = 'friends', 'a free member''s group is not a friends group';
  begin perform public.create_group('Second'); assert false, 'a free member made a second group';
  exception when raise_exception then
    assert sqlerrm = 'too many groups', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  assert (select tier from public.profiles where id = a) = 'free', 'a does not start on free';
  begin update public.profiles set tier = 'coach' where id = a; assert false, 'a made himself a coach';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.groups set kind = 'coaching' where id = g; assert false, 'a made his group a coaching group';
  exception when insufficient_privilege then checks := checks + 1; end;
  assert public.request_coach() = 'requested', 'asking to be a coach did not say requested';
  assert public.request_coach() = 'requested', 'asking twice did not say requested';
  begin perform 1 from private.coach_requests; assert false, 'a read the coach requests';
  exception when insufficient_privilege then checks := checks + 1; end;
  checks := checks + 4;
  k := public.group_invite(g);
  assert k ~ '^[A-HJKMNP-Z2-9]{8}$', 'odd invite code ' || coalesce(k, 'none');
  assert public.group_invite(g) = k, 'asking twice made a second code';
  insert into public.posts (kind, audience, group_id, snapshot, caption)
    values ('activity', 'group', g, '{"title":"Pull day"}', 'first') returning id into pg;
  insert into public.posts (kind, audience, snapshot) values ('skill', 'everyone', '{"skill":"Muscle-up"}') returning id into pe;
  checks := checks + 3;
  begin insert into public.posts (kind, audience, snapshot) values ('activity', 'group', '{}');
    assert false, 'a group post without a group';
  exception when check_violation or insufficient_privilege then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot) values ('activity', 'everyone', jsonb_build_object('x', repeat('y', 5000)));
    assert false, 'a huge post';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot, caption) values ('activity', 'everyone', '{}', repeat('y', 281));
    assert false, 'a too-long caption';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.posts (author, kind, audience, snapshot) values (b, 'activity', 'everyone', '{}');
    assert false, 'posted as someone else';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot, created_at) values ('activity', 'everyone', '{}', now() - interval '1 year');
    assert false, 'backdated a post';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- b, not in the group: sees the post to everyone, nothing of the group.
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.posts where author in (a, b, c, d); assert n = 1, 'b sees ' || n || ' posts, should see 1';
  assert exists (select 1 from public.posts where id = pe), 'b cannot see the post to everyone';
  select count(*) into n from public.groups; assert n = 0, 'b sees a group he is not in';
  select count(*) into n from public.group_members; assert n = 0, 'b sees members of a group he is not in';
  assert exists (select 1 from public.profiles where id = a), 'b cannot see the author of a post to everyone';
  assert not exists (select 1 from public.profiles where id = c), 'b sees c, who he shares nothing with';
  checks := checks + 6;
  begin perform public.group_invite(g); assert false, 'b got the code of a group he is not in';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, group_id, snapshot) values ('activity', 'group', g, '{}');
    assert false, 'b posted into a group he is not in';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.group_members (group_id, user_id) values (g, b); assert false, 'b added himself to a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  update public.profiles set name = 'Hacked' where id = a;
  get diagnostics n = row_count; assert n = 0, 'b renamed a';
  delete from public.posts where id = pe;
  get diagnostics n = row_count; assert n = 0, 'b deleted a''s post';
  checks := checks + 2;

  -- b joins with the group's code: now sees the group and its post.
  r := public.join_with_code(lower(k), null);
  assert (r ->> 'group')::uuid = g, 'b could not join the group: ' || r;
  r := public.join_with_code(k, null);
  assert (r ->> 'group')::uuid = g, 'joining twice failed';
  reset role; -- only the owner can read codes
  assert (select uses from private.invites where code = k) = 1, 'joining twice used the code twice';
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.posts where author in (a, b, c, d); assert n = 2, 'b sees ' || n || ' posts after joining, should see 2';
  select count(*) into n from public.group_members where group_id = g; assert n = 2, 'b sees ' || n || ' members';
  assert not private.is_owner(g), 'b became an owner by joining';
  insert into public.posts (kind, audience, group_id, snapshot) values ('activity', 'group', g, '{"title":"Legs"}') returning id into pb;
  update public.profiles set name = 'Benny' where id = b;
  get diagnostics n = row_count; assert n = 1, 'b could not rename himself';
  begin update public.group_members set role = 'owner' where user_id = b; assert false, 'b made himself owner';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.profiles set id = d where id = b; assert false, 'b changed his id';
  exception when insufficient_privilege then checks := checks + 1; end;
  delete from public.group_members where group_id = g and user_id = a;
  get diagnostics n = row_count; assert n = 0, 'b removed the owner';
  perform public.report_post(pe, 'test');
  perform public.report_post(pe, 'again'); -- a second report of the same post is ignored
  checks := checks + 10;

  -- Keli approves a as a coach (as the database owner); the plan checks below need more than one plan.
  reset role;
  update public.profiles set tier = 'coach' where id = a;
  delete from private.coach_requests where user_id = a;
  perform set_config('role', 'authenticated', true);

  -- Plans (20261118000001_plans.sql). a makes one: until it's listed or posted, it's his alone.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  assert public.request_coach() = 'coach', 'a coach asking to be a coach did not say coach';
  checks := checks + 1;
  insert into public.plans (title, summary, body) values ('Test plan', '1 week', '{"weeks":[]}') returning id into pl;
  begin insert into public.plans (author, title, body) values (b, 'x', '{}'); assert false, 'a made a plan as b';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.plans (title, body) values ('x', '[]'); assert false, 'a plan that is not an object';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.plans (title, body) values ('', '{}'); assert false, 'a plan with no name';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot) values ('plan', 'everyone', '{}'); assert false, 'a plan post with no plan';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.posts (kind, audience, snapshot, plan_id) values ('activity', 'everyone', '{}', pl); assert false, 'a workout post carrying a plan';
  exception when check_violation then checks := checks + 1; end;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.plans where id = pl), 'b sees a''s plan before it is shared';
  checks := checks + 1;
  begin insert into public.posts (kind, audience, snapshot, plan_id) values ('plan', 'everyone', '{}', pl); assert false, 'b posted a plan he cannot see';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.report_plan(pl, 'x'); assert false, 'b reported a plan he cannot see';
  exception when no_data_found then checks := checks + 1; end;

  -- a posts it to the group: b sees it, and still can't change it or pass it on. c sees nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.posts (kind, audience, group_id, snapshot, plan_id) values ('plan', 'group', g, '{"title":"Test plan"}', pl) returning id into pp;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert exists (select 1 from public.plans where id = pl), 'b cannot see a plan posted in his group';
  update public.plans set title = 'Hacked' where id = pl;
  get diagnostics n = row_count; assert n = 0, 'b changed a''s plan';
  delete from public.plans where id = pl;
  get diagnostics n = row_count; assert n = 0, 'b deleted a''s plan';
  checks := checks + 3;
  begin insert into public.posts (kind, audience, snapshot, plan_id) values ('plan', 'everyone', '{}', pl); assert false, 'b passed a''s group plan on to everyone';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform public.report_plan(pl, 'test');
  perform public.report_plan(pl, 'again'); -- a second report of the same plan is ignored
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.plans where id = pl), 'c sees a plan posted in a group he is not in';
  checks := checks + 1;

  -- a lists it: every member can find it and post it. b lists one too, and c can see who made it.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  update public.plans set listed = true where id = pl;
  get diagnostics n = row_count; assert n = 1, 'a could not list his plan';
  begin update public.plans set author = b where id = pl; assert false, 'a gave his plan another author';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  insert into public.plans (title, body, listed) values ('b''s plan', '{}', true) returning id into pl2;
  begin insert into public.plans (title, body) values ('b''s second', '{}'); assert false, 'a free member shared a second plan';
  exception when raise_exception then
    assert sqlerrm = 'too many plans', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  assert exists (select 1 from public.plans where id = pl), 'c cannot see a listed plan';
  assert exists (select 1 from public.profiles where id = b), 'c cannot see who made a listed plan';
  insert into public.posts (kind, audience, snapshot, plan_id) values ('plan', 'everyone', '{}', pl) returning id into px;
  delete from public.posts where id = px;
  get diagnostics n = row_count; assert n = 1, 'c could not delete his own post of a plan';
  checks := checks + 4;

  -- Unlisted and deleted again: gone for everyone else, and its post and reports go with it.
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  delete from public.plans where id = pl2;
  get diagnostics n = row_count; assert n = 1, 'b could not delete his plan';
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  update public.plans set listed = false where id = pl;
  assert (select updated_at >= created_at from public.plans where id = pl), 'a change did not move updated_at';
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.plans where id = pl), 'c still sees an unlisted plan';
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  delete from public.plans where id = pl;
  get diagnostics n = row_count; assert n = 1, 'a could not delete his plan';
  assert not exists (select 1 from public.posts where id = pp), 'the deleted plan''s post is still there';
  reset role;
  assert not exists (select 1 from private.plan_reports where plan_id = pl), 'the deleted plan''s reports are still there';
  perform set_config('role', 'authenticated', true);
  checks := checks + 6;
  for i in 1..10 loop insert into public.plans (title, body) values ('p' || i, '{}'); end loop;
  begin insert into public.plans (title, body) values ('one too many', '{}'); assert false, 'no limit on new plans a day';
  exception when raise_exception then checks := checks + 1; end;
  delete from public.plans where author = a;

  -- Plan type and goals (a is still signed in).
  insert into public.plans (title, body, kind, goals) values ('Tagged', '{}', 'running', array['5k', 'sub-20 min']) returning id into pl;
  assert (select kind from public.plans where id = pl) = 'running', 'a valid kind was not kept';
  assert (select goals from public.plans where id = pl) = array['5k', 'sub-20 min'], 'valid goals were not kept';
  update public.plans set kind = 'mobility', goals = array['splits'] where id = pl;
  assert (select kind from public.plans where id = pl) = 'mobility', 'a kind change did not stick';
  assert (select goals from public.plans where id = pl) = array['splits'], 'a goals change did not stick';
  insert into public.plans (title, body) values ('Untagged', '{}') returning id into pl2;
  assert (select kind from public.plans where id = pl2) = 'other' and (select goals from public.plans where id = pl2) = '{}', 'defaults are wrong';
  checks := checks + 5;
  begin insert into public.plans (title, body, kind) values ('x', '{}', 'yoga'); assert false, 'a bad kind was accepted';
  exception when check_violation then checks := checks + 1; end;
  begin update public.plans set kind = 'Running' where id = pl; assert false, 'a bad kind was accepted on update';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.plans (title, body, goals) values ('x', '{}', array['a','b','c','d','e','f','g','h','i']); assert false, '9 goals were accepted';
  exception when check_violation then checks := checks + 1; end;
  insert into public.plans (title, body, goals) values ('eight', '{}', array['a','b','c','d','e','f','g','h']);
  checks := checks + 1;
  begin insert into public.plans (title, body, goals) values ('x', '{}', array['Planche']); assert false, 'an uppercase goal was accepted';
  exception when check_violation then checks := checks + 1; end;
  begin insert into public.plans (title, body, goals) values ('x', '{}', array[repeat('a', 31)]); assert false, 'a 31-char goal was accepted';
  exception when check_violation then checks := checks + 1; end;
  begin update public.plans set goals = array['']  where id = pl; assert false, 'an empty goal was accepted';
  exception when check_violation then checks := checks + 1; end;
  begin update public.plans set goals = array['a_b'] where id = pl; assert false, 'a goal with an underscore was accepted';
  exception when check_violation then checks := checks + 1; end;
  begin update public.plans set goals = array['ok', null] where id = pl; assert false, 'a null goal was accepted';
  exception when check_violation then checks := checks + 1; end;
  insert into public.plans (title, body, goals) values ('thirty', '{}', array[repeat('a', 30)]);
  checks := checks + 1;
  delete from public.plans where author = a;
  -- Signed out: still nothing.
  reset role;
  perform set_config('role', 'anon', true);
  begin perform 1 from public.plans; assert false, 'signed out could read plans';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin insert into public.plans (title, body, kind) values ('x', '{}', 'running'); assert false, 'signed out could add a tagged plan';
  exception when insufficient_privilege then checks := checks + 1; end;
  reset role;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);

  -- c, outside the group: still can't see it or b.
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  select count(*) into n from public.posts where author in (a, b, c, d); assert n = 1, 'c sees ' || n || ' posts, should see 1';
  assert not exists (select 1 from public.profiles where id = b), 'c sees b, who he shares nothing with';
  checks := checks + 2;
  begin perform public.report_post(pb, 'x'); assert false, 'c reported a post he cannot see';
  exception when no_data_found then checks := checks + 1; end;
  for i in 1..10 loop perform public.join_with_code('WRNG' || i, null); end loop;
  assert public.join_with_code('TESTBBBB', null) ->> 'error' = 'too_many_tries', 'no limit on guessing codes';
  checks := checks + 1;
  for i in 1..20 loop insert into public.posts (kind, audience, snapshot) values ('activity', 'everyone', '{}'); end loop;
  begin insert into public.posts (kind, audience, snapshot) values ('activity', 'everyone', '{}');
    assert false, 'no limit on posts an hour';
  exception when raise_exception then checks := checks + 1; end;

  -- Coach tier. a (a coach now) gets coaching groups, up to 10 of any kind; his friends group g stays as it was.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  g2 := public.create_group('Squad');
  assert (select kind from public.groups where id = g2) = 'coaching', 'a coach''s group is not a coaching group';
  assert (select kind from public.groups where id = g) = 'friends', 'the coach''s old group changed kind';
  for i in 1..8 loop perform public.create_group('Squad ' || i); end loop; -- with g and g2 that is 10
  begin perform public.create_group('Eleventh'); assert false, 'a coach made an 11th group';
  exception when raise_exception then
    assert sqlerrm = 'too many groups', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  checks := checks + 2;
  delete from public.groups where name like 'Squad %'; -- room for one more group below

  -- Group size: 10 in a friends group, 50 in a coaching group. d, who has no profile yet, is the 11th.
  reset role;
  for i in 1..10 loop
    insert into auth.users (id, email, aud, role) values
      (('7e570000-0000-4000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, 'f' || i || '@test.invalid', 'authenticated', 'authenticated');
    insert into public.profiles (id, name) values (('7e570000-0000-4000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, 'Filler ' || i);
  end loop;
  insert into public.groups (name) values ('Full friends') returning id into gf; -- kind defaults to friends
  insert into public.groups (name, kind) values ('Full coaching', 'coaching') returning id into gc;
  insert into public.group_members (group_id, user_id, role)
    select x, u.id, case when u.id = '7e570000-0000-4000-8000-000000000101' then 'owner' else 'member' end
    from (values (gf), (gc)) v(x), (select id from public.profiles where id::text like '7e570000-0000-4000-8000-0000000001%') u;
  insert into private.invites (code, group_id, max_uses, expires_at) values
    ('TESTGGGG', gf, 5, now() + interval '1 day'), ('TESTHHHH', gc, 5, now() + interval '1 day');
  assert (select count(*) from public.group_members where group_id = gf) = 10, 'the friends group is not full';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', d, 'role', 'authenticated')::text, true);
  assert public.join_with_code('TESTGGGG', 'Dee') ->> 'error' = 'group_full', 'an 11th person joined a friends group';
  r := public.join_with_code('TESTHHHH', 'Dee');
  assert (r ->> 'group')::uuid = gc, 'a coaching group did not take an 11th person: ' || r;
  assert (select kind from public.groups where id = gc) = 'coaching', 'the coaching group changed kind';
  checks := checks + 3;

  -- When a coach leaves and a free member takes the group over, it becomes a friends group.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  gk := public.create_group('Handover');
  k := public.group_invite(gk);
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert (public.join_with_code(k, null) ->> 'group')::uuid = gk, 'b could not join the coaching group';
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  assert (select kind from public.groups where id = gk) = 'coaching', 'the new group is not a coaching group';
  delete from public.group_members where group_id = gk and user_id = a;
  get diagnostics n = row_count; assert n = 1, 'a could not leave the coaching group';
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert private.is_owner(gk), 'b did not take over the coaching group';
  assert (select kind from public.groups where id = gk) = 'friends', 'a group with a free owner is still a coaching group';
  checks := checks + 4;


  -- Assigning: a (a coach) gives b a plan in a coaching group, with c as a third member.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  ga := public.create_group('Assign crew');
  k := public.group_invite(ga);
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert (public.join_with_code(k, null) ->> 'group')::uuid = ga, 'b could not join the assign group';
  -- c has used up his guesses at codes, so the owner's database adds him instead.
  reset role;
  insert into public.group_members (group_id, user_id) values (ga, c);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.plans (title, body) values ('Assigned plan', '{}') returning id into pa;
  insert into public.plans (title, body) values ('Second plan', '{}') returning id into pa2;
  assert not (select listed from public.plans where id = pa), 'the plan to assign is listed';
  asg := public.assign_plan(ga, b, pa);
  assert asg is not null and (select plan_id from public.assignments where id = asg) = pa, 'assign did not make the assignment';
  assert exists (select 1 from public.assignments where id = asg and coach = a and student = b), 'a cannot see what he assigned';
  checks := checks + 2;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert exists (select 1 from public.assignments where id = asg), 'the student cannot see his assignment';
  assert exists (select 1 from public.plans where id = pa), 'the student cannot read the assigned (unlisted) plan';
  assert not exists (select 1 from public.plans where id = pa2), 'the student sees a plan that was not assigned';
  checks := checks + 3;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.assignments where id = asg), 'a third member sees the assignment';
  assert not exists (select 1 from public.plans where id = pa), 'a third member sees the assigned plan';
  checks := checks + 2;

  -- Assigning again replaces: still one row for b.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  assert public.assign_plan(ga, b, pa2) = asg, 're-assigning made a new row';
  select count(*) into n from public.assignments where group_id = ga and student = b;
  assert n = 1, 're-assigning left ' || n || ' rows';
  assert (select plan_id from public.assignments where id = asg) = pa2, 're-assigning did not replace the plan';
  checks := checks + 3;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.plans where id = pa), 'the student still reads the replaced plan';
  assert exists (select 1 from public.plans where id = pa2), 'the student cannot read the new plan';
  checks := checks + 2;

  -- Refusals.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  begin perform public.assign_plan(g, b, pa); assert false, 'assigned in a friends group';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.assign_plan(ga, b, pl2); assert false, 'assigned a plan that is not his';
  exception when no_data_found then checks := checks + 1; end;
  begin perform public.assign_plan(ga, d, pa); assert false, 'assigned to a non-member';
  exception when no_data_found then checks := checks + 1; end;
  begin perform public.assign_plan(ga, a, pa); assert false, 'assigned to himself';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.assign_plan(gen_random_uuid(), b, pa); assert false, 'assigned in a group that does not exist';
  exception when no_data_found then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  insert into public.plans (title, body) values ('b''s own', '{}') returning id into pbx;
  begin perform public.assign_plan(gk, a, pbx); assert false, 'a free owner assigned a plan';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.assign_plan(ga, c, pbx); assert false, 'a member assigned in a group he does not own';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', d, 'role', 'authenticated')::text, true);
  begin perform public.assign_plan(ga, b, pa); assert false, 'someone without a profile assigned';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('role', 'anon', true);
  begin perform public.assign_plan(ga, b, pa); assert false, 'signed out could assign';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform 1 from public.assignments; assert false, 'signed out could read assignments';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('role', 'authenticated', true);

  -- The app cannot write assignments directly.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  begin insert into public.assignments (group_id, coach, student, plan_id) values (ga, a, c, pa);
    assert false, 'inserted an assignment directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.assignments set plan_id = pa where id = asg; assert false, 'updated an assignment directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  begin update public.assignments set student = c where id = asg; assert false, 'the student updated an assignment';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- The student dismisses it; the plan row is no longer his to read.
  delete from public.assignments where id = asg;
  get diagnostics n = row_count; assert n = 1, 'the student could not dismiss his assignment';
  assert not exists (select 1 from public.plans where id = pa2), 'the student still reads a dismissed plan';
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  delete from public.assignments where group_id = ga;
  get diagnostics n = row_count; assert n = 0, 'a third member deleted an assignment';
  checks := checks + 3;

  -- The student leaving the group removes the assignment.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  asg := public.assign_plan(ga, b, pa);
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = ga and user_id = b;
  get diagnostics n = row_count; assert n = 1, 'b could not leave the assign group';
  reset role;
  assert not exists (select 1 from public.assignments where id = asg), 'the assignment stayed after the student left';
  checks := checks + 2;
  perform set_config('role', 'authenticated', true);

  -- The coach can take one back; deleting the plan removes the assignment.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  asg := public.assign_plan(ga, c, pa);
  delete from public.assignments where id = asg;
  get diagnostics n = row_count; assert n = 1, 'the coach could not take an assignment back';
  asg := public.assign_plan(ga, c, pa);
  delete from public.plans where id = pa;
  reset role;
  assert not exists (select 1 from public.assignments where id = asg), 'the assignment stayed after its plan was deleted';
  checks := checks + 2;
  perform set_config('role', 'authenticated', true);
  delete from public.plans where id in (pa2, pbx);

  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  delete from public.posts where id = pb;
  get diagnostics n = row_count; assert n = 1, 'the owner could not remove a post in the group';
  delete from public.group_members where group_id = g and user_id = a;
  get diagnostics n = row_count; assert n = 1, 'a could not leave';
  select count(*) into n from public.groups where id = g; assert n = 0, 'a still sees the group after leaving';
  assert exists (select 1 from public.posts where id = pg), 'a lost his own post by leaving';
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  assert private.is_owner(g), 'b did not take over when the owner left';
  checks := checks + 5;

  -- b deletes his account: his profile, posts and the group (he was the last member) go too.
  perform public.delete_my_account();
  reset role;
  assert not exists (select 1 from auth.users where id = b), 'b''s account is still there';
  assert not exists (select 1 from public.profiles where id = b), 'b''s profile is still there';
  assert not exists (select 1 from public.groups where id = g), 'the empty group is still there';
  assert exists (select 1 from public.posts where id = pe), 'a''s post to everyone went too';
  assert not exists (select 1 from private.reports where reporter = b), 'b''s reports are still there';
  checks := checks + 5;

  -- Clean up: delete the made-up people and codes.
  delete from auth.users where id in (a, b, c, d) or id::text like '7e570000-0000-4000-8000-0000000001%';
  delete from public.groups where id in (gf, gc, gk, g2, ga);
  delete from private.invites where code like 'TEST%';
  assert not exists (select 1 from public.profiles where id in (a, b, c, d) or id::text like '7e570000-%'), 'test people left behind';

  raise notice 'PASS: % checks', checks;
  perform set_config('pathletics.checks', checks::text, false);
end $$;

-- Progress sharing (20261119000003_progress.sql): a student lets the coach of a coaching group see his progress.
do $$
declare
  co constant uuid := '7e570000-0000-4000-8000-0000000000c1'; -- a coach who owns the coaching group
  c2 constant uuid := '7e570000-0000-4000-8000-0000000000c2'; -- a coach of a different group
  fr constant uuid := '7e570000-0000-4000-8000-0000000000f1'; -- a free account that owns some groups
  s  constant uuid := '7e570000-0000-4000-8000-0000000000e1'; -- the student
  m  constant uuid := '7e570000-0000-4000-8000-0000000000e2'; -- another member of the group
  s3 constant uuid := '7e570000-0000-4000-8000-0000000000e3'; -- a student of the free owner
  gk uuid; -- co's coaching group that c2 (a coach) takes over
  g  uuid; -- co's coaching group (s, m)
  g2 uuid; -- c2's coaching group
  gf uuid; -- fr's friends group (s)
  gp uuid; -- fr's coaching group (s3)
  n int;
  checks int := 0;
begin
  insert into auth.users (id, email, aud, role)
  select u, 'p' || right(u::text, 2) || '@test.invalid', 'authenticated', 'authenticated' from unnest(array[co, c2, fr, s, m, s3]) u;
  insert into public.profiles (id, name, tier) values (co, 'Coach', 'coach'), (c2, 'Coach2', 'coach'),
    (fr, 'Free', 'free'), (s, 'Stu', 'free'), (m, 'Mia', 'free'), (s3, 'Sam', 'free');
  insert into public.groups (name, kind) values ('PG', 'coaching') returning id into g;
  insert into public.groups (name, kind) values ('PG2', 'coaching') returning id into g2;
  insert into public.groups (name, kind) values ('PGF', 'friends') returning id into gf;
  insert into public.groups (name, kind) values ('PGP', 'coaching') returning id into gp;
  insert into public.group_members (group_id, user_id, role) values
    (g, co, 'owner'), (g, s, 'member'), (g, m, 'member'), (g2, c2, 'owner'),
    (gf, fr, 'owner'), (gf, s, 'member'), (gp, fr, 'owner'), (gp, s3, 'member');

  -- Signed out: nothing.
  perform set_config('role', 'anon', true);
  begin perform 1 from public.progress; assert false, 'signed out could read progress';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.set_progress_sharing(g, true); assert false, 'signed out could share';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- Off by default; nobody can set it directly.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  assert (select not share_progress from public.my_progress_sharing() where group_id = g), 'sharing was on by default';
  begin update public.group_members set share_progress = true where group_id = g and user_id = s;
    assert false, 'a member set share_progress directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  checks := checks + 1;

  -- Only into a coaching group he is a member of.
  begin perform public.set_progress_sharing(gf, true); assert false, 'shared with a friends group';
  exception when others then
    assert sqlerrm = 'not a coaching group', 'wrong refusal for a friends group: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c2, 'role', 'authenticated')::text, true);
  begin perform public.set_progress_sharing(g, true); assert false, 'a non-member shared';
  exception when others then
    assert sqlerrm = 'not a member of that group', 'wrong refusal for a non-member: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  begin perform public.set_progress_sharing(g, true); assert false, 'the owner shared';
  exception when others then
    assert sqlerrm = 'not a member of that group', 'wrong refusal for the owner: ' || sqlerrm; checks := checks + 1; end;

  -- Without sharing he can't write progress.
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  begin perform public.save_progress('{"prs":[]}'); assert false, 'saved progress without sharing';
  exception when insufficient_privilege then
    assert sqlerrm = 'not sharing', 'wrong refusal for saving without sharing: ' || sqlerrm; checks := checks + 1; end;

  -- With sharing he can insert and update his own row, not someone else's.
  perform public.set_progress_sharing(g, true);
  assert (select share_progress from public.my_progress_sharing() where group_id = g), 'sharing did not turn on';
  perform public.save_progress('{"prs":[1]}');
  perform public.save_progress('{"prs":[1,2]}');
  assert (select body from public.progress where user_id = s) = '{"prs":[1,2]}'::jsonb, 'could not update own progress';
  begin insert into public.progress (user_id, body) values (m, '{}'); assert false, 'wrote a row for someone else';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.progress set user_id = m where user_id = s; assert false, 'moved a row to someone else';
  exception when insufficient_privilege then checks := checks + 1; end;
  checks := checks + 3;

  -- Bad bodies.
  begin perform public.save_progress('[]'); assert false, 'a body that is not an object';
  exception when check_violation then checks := checks + 1; end;
  begin perform public.save_progress(jsonb_build_object('a', repeat('x', 200001)));
    assert false, 'an oversize body';
  exception when check_violation then checks := checks + 1; end;

  -- m (same group, not sharing) can't write or see; co sees; c2 and the free owner don't.
  perform set_config('request.jwt.claims', json_build_object('sub', m, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'another member saw the progress';
  begin update public.progress set body = '{"x":1}' where user_id = s; assert false, 'another member changed the progress';
  exception when insufficient_privilege then null; end;
  delete from public.progress where user_id = s;
  get diagnostics n = row_count; assert n = 0, 'another member deleted the progress';
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress where user_id = s; assert n = 1, 'the coach did not see the progress';
  begin update public.progress set body = '{"x":1}' where user_id = s; assert false, 'the coach changed the progress';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'another coach saw the progress';
  perform set_config('request.jwt.claims', json_build_object('sub', fr, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'a free owner saw the progress';
  checks := checks + 7;

  -- Classmates can't see who shares: the flag isn't readable from the table, only through the functions.
  perform set_config('request.jwt.claims', json_build_object('sub', m, 'role', 'authenticated')::text, true);
  begin perform share_progress from public.group_members; assert false, 'a member read share_progress';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform share_progress from public.group_members where user_id = m; assert false, 'a member read his own share_progress from the table';
  exception when insufficient_privilege then checks := checks + 1; end;
  select count(*) into n from public.group_members where group_id = g; assert n = 3, 'a member could no longer read the other columns';
  select count(*) into n from public.my_progress_sharing(); assert n = 1, 'my_progress_sharing returned the wrong rows for m';
  assert (select not share_progress from public.my_progress_sharing() where group_id = g), 'm shows as sharing';
  select count(*) into n from public.group_progress_sharing(g); assert n = 0, 'a member learned who shares';
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  select count(*) into n from public.my_progress_sharing(); assert n = 2, 'my_progress_sharing returned the wrong rows for s';
  assert (select share_progress from public.my_progress_sharing() where group_id = g), 'my_progress_sharing lost his flag';
  assert (select not share_progress from public.my_progress_sharing() where group_id = gf), 'a friends group shows as sharing';
  select count(*) into n from public.group_progress_sharing(g); assert n = 0, 'a sharing student learned who shares';
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  select count(*) into n from public.my_progress_sharing(); assert n = 1, 'the owner saw rows other than his own';
  assert (select array_agg(user_id) from public.group_progress_sharing(g)) = array[s], 'the coach did not get exactly the sharer';
  perform set_config('request.jwt.claims', json_build_object('sub', c2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.group_progress_sharing(g); assert n = 0, 'another coach learned who shares';
  checks := checks + 6;
  perform set_config('role', 'anon', true);
  begin perform * from public.group_progress_sharing(g); assert false, 'signed out called group_progress_sharing';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('role', 'authenticated', true);

  -- A free owner of a "coaching" group can't see his student's progress (the tier decides).
  reset role;
  update public.group_members set share_progress = true where group_id = gp and user_id = s3;
  insert into public.progress (user_id, body) values (s3, '{"prs":[]}');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', fr, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'a free owner saw a student''s progress';
  perform set_config('request.jwt.claims', json_build_object('sub', s3, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 1, 'a student did not see his own progress';
  perform set_config('request.jwt.claims', json_build_object('sub', fr, 'role', 'authenticated')::text, true);
  select count(*) into n from public.group_progress_sharing(gp); assert n = 0, 'a free owner learned who shares';
  checks := checks + 3;

  -- The coaching group becomes a friends group: sharing stops and the student's progress goes.
  reset role;
  update public.groups set kind = 'friends' where id = gp;
  assert not exists (select 1 from public.progress where user_id = s3), 'progress stayed after the group stopped coaching';
  assert not exists (select 1 from public.group_members where group_id = gp and share_progress), 'sharing stayed on in a friends group';
  update public.groups set kind = 'coaching' where id = gp;
  assert not exists (select 1 from public.group_members where group_id = gp and share_progress), 'sharing came back by itself';
  checks := checks + 3;

  -- Turning sharing off deletes the row, and the coach sees nothing.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.set_progress_sharing(g, false);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'the coach saw progress after sharing was turned off';
  reset role;
  assert not exists (select 1 from public.progress where user_id = s), 'progress stayed after sharing was turned off';
  checks := checks + 2;

  -- Leaving the group deletes the row.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.set_progress_sharing(g, true);
  perform public.save_progress('{"prs":[]}');
  delete from public.group_members where group_id = g and user_id = s;
  get diagnostics n = row_count; assert n = 1, 'the student could not leave';
  reset role;
  assert not exists (select 1 from public.progress where user_id = s), 'progress stayed after the student left';
  checks := checks + 2;

  -- A new owner: consent resets. The coach owner leaves, another coach takes over, the group stays coaching.
  insert into public.groups (name, kind) values ('PGK', 'coaching') returning id into gk;
  insert into public.group_members (group_id, user_id, role, joined_at) values
    (gk, co, 'owner', now() - interval '3 days'), (gk, c2, 'member', now() - interval '2 days'),
    (gk, s, 'member', now() - interval '1 day'), (gk, m, 'member', now() - interval '1 day');
  update public.group_members set share_progress = true where group_id = gk and user_id in (s, m);
  insert into public.progress (user_id, body) values (s, '{"prs":[]}'), (m, '{"prs":[]}');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 2, 'the old coach did not see the progress before leaving';
  delete from public.group_members where group_id = gk and user_id = co;
  reset role;
  assert (select role from public.group_members where group_id = gk and user_id = c2) = 'owner', 'the coach member did not take over';
  assert (select kind from public.groups where id = gk) = 'coaching', 'the group stopped coaching';
  assert not exists (select 1 from public.group_members where group_id = gk and share_progress), 'consent survived the new owner';
  assert not exists (select 1 from public.progress where user_id in (s, m)), 'progress survived the new owner';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', c2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.progress; assert n = 0, 'the new owner saw progress';
  select count(*) into n from public.group_progress_sharing(gk); assert n = 0, 'the new owner saw who shared';
  reset role;
  checks := checks + 6;

  -- Clean up.
  delete from auth.users where id in (co, c2, fr, s, m, s3);
  delete from public.groups where id in (g, g2, gf, gp, gk);
  assert not exists (select 1 from public.profiles where id in (co, c2, fr, s, m, s3)), 'progress test people left behind';
  assert not exists (select 1 from public.progress where user_id in (co, c2, fr, s, m, s3)), 'progress rows left behind';

  perform set_config('pathletics.checks', (current_setting('pathletics.checks')::int + checks)::text, false);
end $$;

-- Group admins (20261119000004_group_admins.sql): several admins, owner-only roles, disband, hand-over, reports.
do $$
declare
  ow constant uuid := '7e570000-0000-4000-8000-0000000000a1'; -- coach who owns the groups
  ad constant uuid := '7e570000-0000-4000-8000-0000000000a2'; -- an admin
  a2 constant uuid := '7e570000-0000-4000-8000-0000000000a3'; -- another admin
  m1 constant uuid := '7e570000-0000-4000-8000-0000000000a4'; -- a member who joined first
  m2 constant uuid := '7e570000-0000-4000-8000-0000000000a5'; -- another member
  st constant uuid := '7e570000-0000-4000-8000-0000000000a6'; -- outsider who is a student elsewhere too
  g uuid;  -- the main group
  gd uuid; -- a group to disband
  gh uuid; -- a group for the hand-over
  ge uuid; -- another coaching group st is in
  pm uuid; -- m1's post
  pl uuid; -- a plan
  k text;
  n int;
  checks int := 0;
begin
  insert into auth.users (id, email, aud, role)
  select u, 'g' || right(u::text, 2) || '@test.invalid', 'authenticated', 'authenticated' from unnest(array[ow, ad, a2, m1, m2, st]) u;
  insert into public.profiles (id, name, tier) values (ow, 'Owen', 'coach'), (ad, 'Adam', 'coach'), (a2, 'Ada', 'free'),
    (m1, 'Mo', 'free'), (m2, 'Max', 'free'), (st, 'Sid', 'free');
  insert into public.groups (name, kind) values ('GA', 'coaching') returning id into g;
  insert into public.groups (name, kind) values ('GD', 'coaching') returning id into gd;
  insert into public.groups (name, kind) values ('GH', 'friends') returning id into gh;
  insert into public.groups (name, kind) values ('GE', 'coaching') returning id into ge;
  insert into public.group_members (group_id, user_id, role, joined_at) values
    (g, ow, 'owner', now() - interval '10 days'), (g, ad, 'admin', now() - interval '5 days'),
    (g, a2, 'admin', now() - interval '4 days'), (g, m1, 'member', now() - interval '6 days'),
    (g, m2, 'member', now() - interval '3 days'),
    (gd, ow, 'owner', now() - interval '10 days'), (gd, ad, 'admin', now() - interval '5 days'),
    (gd, st, 'member', now() - interval '4 days'),
    (ge, m2, 'owner', now() - interval '10 days'), (ge, st, 'member', now() - interval '4 days'),
    (gh, ow, 'owner', now() - interval '10 days'), (gh, m1, 'member', now() - interval '9 days'),
    (gh, ad, 'admin', now() - interval '2 days'), (gh, a2, 'admin', now() - interval '1 day');
  update public.group_members set share_progress = true where group_id = g and user_id = m1;
  insert into public.posts (author, kind, audience, group_id, snapshot) values (m1, 'activity', 'group', g, '{}') returning id into pm;
  insert into public.plans (author, title, summary, body) values (ow, 'Plan', 's', '{"days":[]}') returning id into pl;

  -- The admin: rename, invite, remove a member, delete a member's post.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role', 'authenticated')::text, true);
  assert private.is_admin(g) and not private.is_owner(g), 'the admin is not an admin';
  update public.groups set name = 'GA2' where id = g;
  get diagnostics n = row_count; assert n = 1, 'the admin could not rename the group';
  k := public.group_invite(g);
  assert k ~ '^[A-HJKMNP-Z2-9]{8}$', 'the admin got no invite code';
  delete from public.posts where id = pm;
  get diagnostics n = row_count; assert n = 1, 'the admin could not delete a member''s post';
  checks := checks + 3;

  -- He can't remove the owner, another admin, or set roles, or disband.
  delete from public.group_members where group_id = g and user_id = ow;
  get diagnostics n = row_count; assert n = 0, 'the admin removed the owner';
  delete from public.group_members where group_id = g and user_id = a2;
  get diagnostics n = row_count; assert n = 0, 'an admin removed another admin';
  begin perform public.set_member_role(g, m1, 'admin'); assert false, 'an admin set a role';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.disband_group(g); assert false, 'an admin disbanded the group';
  exception when insufficient_privilege then checks := checks + 1; end;
  select count(*) into n from public.groups where id = g; assert n = 1, 'the group went after an admin tried to disband it';
  begin update public.group_members set role = 'owner' where group_id = g and user_id = ad;
    assert false, 'an admin made himself owner';
  exception when insufficient_privilege then checks := checks + 1; end;
  -- Coaching stays with the owner (he is a coach, but not the owner).
  begin perform public.assign_plan(g, m1, pl); assert false, 'an admin assigned a plan';
  exception when insufficient_privilege then checks := checks + 1; end;
  select count(*) into n from public.group_progress_sharing(g); assert n = 0, 'an admin saw who shares progress';
  checks := checks + 4;
  -- He removes a member.
  delete from public.group_members where group_id = g and user_id = m2;
  get diagnostics n = row_count; assert n = 1, 'the admin could not remove a member';
  checks := checks + 1;
  -- An admin can leave, and he can share his own progress as a student.
  perform public.set_progress_sharing(g, true);
  assert (select share_progress from public.my_progress_sharing() where group_id = g), 'an admin could not share his progress';
  perform public.set_progress_sharing(g, false);
  checks := checks + 1;
  reset role;
  insert into public.group_members (group_id, user_id, joined_at) values (g, m2, now() - interval '3 days');

  -- A member can't rename, remove, delete another's post, set roles, or get the invite.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', m1, 'role', 'authenticated')::text, true);
  update public.groups set name = 'Hacked' where id = g;
  get diagnostics n = row_count; assert n = 0, 'a member renamed the group';
  delete from public.group_members where group_id = g and user_id = m2;
  get diagnostics n = row_count; assert n = 0, 'a member removed another member';
  begin perform public.group_invite(g); assert false, 'a member got the invite code';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.set_member_role(g, m2, 'admin'); assert false, 'a member set a role';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.disband_group(g); assert false, 'a member disbanded the group';
  exception when insufficient_privilege then checks := checks + 1; end;
  reset role;
  insert into public.posts (author, kind, audience, group_id, snapshot) values (m2, 'activity', 'group', g, '{}') returning id into pm;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', m1, 'role', 'authenticated')::text, true);
  delete from public.posts where id = pm;
  get diagnostics n = row_count; assert n = 0, 'a member deleted another member''s post';
  checks := checks + 5;

  -- The owner: sets an admin and back, can't set on himself or a non-member, removes an admin.
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  perform public.set_member_role(g, m1, 'admin');
  assert (select role from public.group_members where group_id = g and user_id = m1) = 'admin', 'the owner could not make an admin';
  perform public.set_member_role(g, m1, 'member');
  assert (select role from public.group_members where group_id = g and user_id = m1) = 'member', 'the owner could not unmake an admin';
  begin perform public.set_member_role(g, ow, 'admin'); assert false, 'the owner demoted himself';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.set_member_role(g, st, 'admin'); assert false, 'a role was set on a non-member';
  exception when others then
    assert sqlstate = 'P0002', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.set_member_role(g, m1, 'owner'); assert false, 'a role of owner was set';
  exception when invalid_parameter_value then checks := checks + 1; end;
  begin perform public.set_member_role(g, m1, null); assert false, 'a null role was set';
  exception when invalid_parameter_value then checks := checks + 1; end;
  delete from public.group_members where group_id = g and user_id = a2;
  get diagnostics n = row_count; assert n = 1, 'the owner could not remove an admin';
  reset role;
  checks := checks + 4;

  -- Reports: a member can, a non-member can't, twice is fine, anon can't.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', m1, 'role', 'authenticated')::text, true);
  perform public.report_group(g, '  spam  ');
  perform public.report_group(g, 'again');
  reset role;
  select count(*) into n from private.group_reports where group_id = g; assert n = 1, 'a report was not stored once';
  assert (select reason from private.group_reports where group_id = g) = 'spam', 'the first report was not kept';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', st, 'role', 'authenticated')::text, true);
  begin perform public.report_group(g, 'x'); assert false, 'a non-member reported a group';
  exception when others then
    assert sqlstate = 'P0002', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  begin perform 1 from private.group_reports; assert false, 'read the group reports';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('role', 'anon', true);
  begin perform public.report_group(g, 'x'); assert false, 'anon reported a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.set_member_role(g, m1, 'admin'); assert false, 'anon set a role';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.disband_group(g); assert false, 'anon disbanded a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  reset role;
  checks := checks + 2;

  -- A demoted or removed admin loses the invite codes he fetched.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role', 'authenticated')::text, true);
  k := public.group_invite(g);
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  perform public.set_member_role(g, ad, 'member');
  reset role;
  assert not exists (select 1 from private.invites where group_id = g), 'a demoted admin''s code is still open';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', st, 'role', 'authenticated')::text, true);
  assert public.join_with_code(k, null) ->> 'error' = 'bad_code', 'a demoted admin''s code still worked';
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  perform public.set_member_role(g, ad, 'admin');
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role', 'authenticated')::text, true);
  k := public.group_invite(g);
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = g and user_id = ad;
  get diagnostics n = row_count; assert n = 1, 'the owner could not remove the admin';
  reset role;
  assert not exists (select 1 from private.invites where group_id = g), 'a removed admin''s code is still open';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', st, 'role', 'authenticated')::text, true);
  assert public.join_with_code(k, null) ->> 'error' = 'bad_code', 'a removed admin''s code still worked';
  -- The owner gets a fresh code, and an admin leaving on his own does not close it.
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  k := public.group_invite(g);
  reset role;
  insert into public.group_members (group_id, user_id, role) values (g, ad, 'admin');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = g and user_id = ad;
  reset role;
  assert exists (select 1 from private.invites where group_id = g and code = k), 'an admin leaving closed the code';
  checks := checks + 6;

  -- Disband: refused for an admin and a member, works for the owner and takes everything with it.
  insert into public.posts (author, kind, audience, group_id, snapshot) values (st, 'activity', 'group', gd, '{}');
  update public.group_members set share_progress = true where group_id = gd and user_id = st;
  insert into public.progress (user_id, body) values (st, '{"prs":[]}');
  insert into public.assignments (group_id, coach, student, plan_id) values (gd, ow, st, pl);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role', 'authenticated')::text, true);
  begin perform public.disband_group(gd); assert false, 'an admin disbanded a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', st, 'role', 'authenticated')::text, true);
  begin perform public.disband_group(gd); assert false, 'a member disbanded a group';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform public.report_group(gd, 'bye');
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  perform public.disband_group(gd);
  reset role;
  assert not exists (select 1 from public.groups where id = gd), 'the group is still there';
  assert not exists (select 1 from public.group_members where group_id = gd), 'members are still there';
  assert not exists (select 1 from public.posts where group_id = gd), 'posts are still there';
  assert not exists (select 1 from public.assignments where group_id = gd), 'assignments are still there';
  assert not exists (select 1 from public.progress where user_id = st), 'orphaned progress is still there';
  assert exists (select 1 from private.group_reports where group_id is null and group_name = 'GD' and reporter = st),
    'a report did not survive the group being disbanded';
  checks := checks + 6;
  -- Progress shared with another coaching group survives a disband.
  update public.group_members set share_progress = true where group_id = ge and user_id = st;
  insert into public.progress (user_id, body) values (st, '{"prs":[]}');
  insert into public.groups (name, kind) values ('GD2', 'coaching') returning id into gd;
  insert into public.group_members (group_id, user_id, role) values (gd, ow, 'owner'), (gd, st, 'member');
  update public.group_members set share_progress = true where group_id = gd and user_id = st;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  perform public.disband_group(gd);
  reset role;
  assert exists (select 1 from public.progress where user_id = st), 'progress shared elsewhere went with a disband';
  checks := checks + 1;

  -- The owner leaves: the longest-standing ADMIN takes over, even though a member joined earlier.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ow, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = gh and user_id = ow;
  get diagnostics n = row_count; assert n = 1, 'the owner could not leave';
  reset role;
  assert (select role from public.group_members where group_id = gh and user_id = ad) = 'owner', 'the longest-standing admin did not take over';
  assert (select role from public.group_members where group_id = gh and user_id = a2) = 'admin', 'the other admin changed role';
  assert (select role from public.group_members where group_id = gh and user_id = m1) = 'member', 'the member changed role';
  checks := checks + 3;
  -- No admins left: the longest-standing member takes over.
  delete from public.group_members where group_id = gh and user_id in (ad, a2);
  assert (select role from public.group_members where group_id = gh and user_id = m1) = 'owner', 'the member did not take over';
  checks := checks + 1;
  -- A new owner resets consent (coaching group, owner leaves, admin takes over).
  update public.group_members set share_progress = true where group_id = ge and user_id = st;
  insert into public.group_members (group_id, user_id, role, joined_at) values (ge, ad, 'admin', now() - interval '1 day')
    on conflict do nothing;
  delete from public.group_members where group_id = ge and user_id = m2;
  assert (select role from public.group_members where group_id = ge and user_id = ad) = 'owner', 'the admin did not take over ge';
  assert not exists (select 1 from public.group_members where group_id = ge and share_progress), 'consent survived a hand-over to an admin';
  assert (select kind from public.groups where id = ge) = 'coaching', 'a coach admin who took over lost the coaching group';
  checks := checks + 3;

  -- Clean up.
  delete from auth.users where id in (ow, ad, a2, m1, m2, st);
  delete from public.groups where id in (g, gd, gh, ge);
  assert not exists (select 1 from public.profiles where id in (ow, ad, a2, m1, m2, st)), 'admin test people left behind';
  assert not exists (select 1 from private.group_reports where reporter in (ow, ad, a2, m1, m2, st)), 'group reports left behind';

  perform set_config('pathletics.checks', (current_setting('pathletics.checks')::int + checks)::text, false);
end $$;

-- ── Follow: public profiles, follows, search, public groups ────────────────────────────────────

do $$
declare
  f1 constant uuid := '7e570000-0000-4000-8000-000000000f01'; -- the searcher
  f2 constant uuid := '7e570000-0000-4000-8000-000000000f02'; -- public; owns the groups
  f3 constant uuid := '7e570000-0000-4000-8000-000000000f03'; -- private
  f4 constant uuid := '7e570000-0000-4000-8000-000000000f04'; -- a name with a percent sign
  f5 constant uuid := '7e570000-0000-4000-8000-000000000f05'; -- a name with an underscore; an admin
  f6 constant uuid := '7e570000-0000-4000-8000-000000000f06'; -- a plain member, and a stranger
  f7 constant uuid := '7e570000-0000-4000-8000-000000000f07'; -- follows 200 people in a day
  f8 constant uuid := '7e570000-0000-4000-8000-000000000f08'; -- an account with no profile
  gpub uuid; -- public friends group (f2 owner, f5 admin, f6 member)
  gpriv uuid; -- private group of f2
  gfull uuid; -- public friends group with 10 people
  n int;
  k text;
  r record;
  checks int := 0;
begin
  insert into auth.users (id, email, aud, role)
  select u, 'f' || right(u::text, 2) || '@test.invalid', 'authenticated', 'authenticated'
  from unnest(array[f1, f2, f3, f4, f5, f6, f7, f8]) u;
  insert into auth.users (id, email, aud, role)
  select ('7e570000-0000-4000-8000-0000000' || lpad(i::text, 5, '0'))::uuid, 'ff' || i || '@test.invalid', 'authenticated', 'authenticated'
  from generate_series(10000, 10208) i;
  insert into public.profiles (id, name) values (f1, 'Zqf Fay'), (f2, 'Zqg Gus'), (f4, 'Zq%d Pct'),
    (f5, 'Zq_e Und'), (f6, 'Zqxe Xen'), (f7, 'Zqi Ivy');
  insert into public.profiles (id, name, private) values (f3, 'Zqh Hal', true);
  insert into public.profiles (id, name)
  select ('7e570000-0000-4000-8000-0000000' || lpad(i::text, 5, '0'))::uuid, 'Filler ' || i
  from generate_series(10000, 10208) i;
  insert into public.groups (name) values ('Zqgrp pub') returning id into gpub;
  insert into public.groups (name) values ('Zqgrp priv') returning id into gpriv;
  insert into public.groups (name) values ('Zqgrp full') returning id into gfull;
  update public.groups set public = true where id in (gpub, gfull);
  insert into public.group_members (group_id, user_id, role) values
    (gpub, f2, 'owner'), (gpub, f5, 'admin'), (gpub, f6, 'member'), (gpriv, f2, 'owner'), (gfull, f2, 'owner');
  insert into public.group_members (group_id, user_id)
  select gfull, ('7e570000-0000-4000-8000-0000000' || lpad(i::text, 5, '0'))::uuid from generate_series(10000, 10008) i;
  assert (select count(*) from public.group_members where group_id = gfull) = 10, 'the full group is not full';
  assert not (select public from public.groups where id = gpriv), 'a new group did not start private';
  assert not (select private from public.profiles where id = f2), 'a new profile did not start public';
  checks := checks + 3;

  -- Signed out: nothing.
  perform set_config('role', 'anon', true);
  begin perform public.follow(f2); assert false, 'signed out could follow';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.search_people('Zq'); assert false, 'signed out could search people';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.search_groups('Zq'); assert false, 'signed out could search groups';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform 1 from public.follows; assert false, 'signed out could read follows';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- No profile: nothing.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f8, 'role', 'authenticated')::text, true);
  begin perform public.follow(f2); assert false, 'no profile, but followed';
  exception when others then assert sqlerrm = 'no profile', 'wrong refusal without a profile: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.search_people('Zq'); assert false, 'no profile, but searched';
  exception when others then assert sqlerrm = 'no profile', 'wrong refusal without a profile: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.join_public_group(gpub); assert false, 'no profile, but joined';
  exception when others then assert sqlerrm = 'no profile', 'wrong refusal without a profile: ' || sqlerrm; checks := checks + 1; end;

  -- f1: a fresh user can't read a stranger's row from the profiles table, public or private.
  -- The public one comes through person() only.
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert not private.can_see_profile(f2), 'a public stranger was readable';
  assert not private.can_see_profile(f3), 'a private stranger was visible';
  assert not exists (select 1 from public.profiles where id = f2), 'a stranger''s row came through a plain select on profiles';
  assert not exists (select 1 from public.profiles where id = f3), 'a private stranger is in the profiles list';
  assert (select count(*) from public.profiles where id::text like '7e570000-0000-4000-8000-000000000f%') = 1, 'f1 reads more than himself';
  assert private.can_see_profile(f1), 'could not see myself';
  -- person(): a public stranger yes, a private stranger no, a missing one no.
  select * into r from public.person(f2);
  assert r.id = f2 and r.name = 'Zqg Gus' and r.followers = 0 and r.following = 0 and not r.i_follow, 'wrong person row for a public stranger';
  assert not exists (select 1 from public.person(f3)), 'person() showed a private stranger';
  assert not exists (select 1 from public.person('7e570000-0000-4000-8000-000000000fff')), 'person() showed a missing user';
  assert not exists (select 1 from public.person(null)), 'person() showed null';
  select * into r from public.person(f1);
  assert r.id = f1, 'person() did not show me';
  -- avatars(): the same visibility.
  assert (select array_agg(id order by id) from public.avatars(array[f2, f3, f4])) = array[f2, f4], 'avatars showed the wrong people';
  assert (select count(*) from public.avatars(null)) = 0, 'avatars(null) gave rows';
  assert (select count(*) from public.avatars('{}')) = 0, 'avatars({}) gave rows';
  begin perform public.avatars((select array_agg(f2) from generate_series(1, 101))); assert false, 'avatars took 101 ids';
  exception when others then assert sqlerrm = 'too many people', 'wrong refusal for 101 ids: ' || sqlerrm; checks := checks + 1; end;
  assert (select count(*) from public.avatars((select array_agg(f2) from generate_series(1, 100)))) = 1, 'avatars refused 100 ids';
  checks := checks + 14;

  -- Follow.
  perform public.follow(f2);
  perform public.follow(f2); -- twice is fine
  assert (select count(*) from public.follows where follower = f1 and followee = f2) = 1, 'the follow was not made once';
  checks := checks + 1;
  begin perform public.follow(f3); assert false, 'followed a private profile';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal for a private profile: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.follow(f1); assert false, 'followed myself';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal for myself: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.follow('7e570000-0000-4000-8000-000000000fff'); assert false, 'followed a missing user';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal for a missing user: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.follow(null); assert false, 'followed null';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal for null: ' || sqlerrm; checks := checks + 1; end;
  begin insert into public.follows (follower, followee) values (f1, f4); assert false, 'inserted a follow directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin delete from public.follows where follower = f1; assert false, 'deleted a follow directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.follows set followee = f4 where follower = f1; assert false, 'updated a follow directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  -- Counts.
  perform set_config('request.jwt.claims', json_build_object('sub', f4, 'role', 'authenticated')::text, true);
  perform public.follow(f2);
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  select * into r from public.person(f2);
  assert r.followers = 2 and r.following = 0 and r.i_follow, 'wrong counts for f2: ' || r::text;
  select * into r from public.person(f1);
  assert r.followers = 0 and r.following = 1 and not r.i_follow, 'wrong counts for me: ' || r::text;
  assert (select count(*) from public.profiles where id = f2) = 1, 'a followee can not be read from profiles';
  checks := checks + 3;

  -- Who sees which follows rows.
  assert (select count(*) from public.follows) = 1, 'f1 should see only his own follow';
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.follows) = 2, 'f2 should see both follows of him';
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.follows) = 0, 'a third user saw someone else''s follows';
  assert not exists (select 1 from public.follows where followee = f2), 'a third user saw follows of f2';
  checks := checks + 3;
  -- A follow shows a private profile to the one linked (f3 follows nobody, so link it by hand).
  reset role;
  insert into public.follows (follower, followee) values (f3, f1);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert private.can_see_profile(f3), 'a private follower was hidden from the one he follows';
  perform set_config('request.jwt.claims', json_build_object('sub', f3, 'role', 'authenticated')::text, true);
  assert private.can_see_profile(f1), 'a private user could not see the one he follows';
  reset role;
  delete from public.follows where follower = f3;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert not private.can_see_profile(f3), 'a private profile stayed visible after the link went';
  checks := checks + 3;

  -- Unfollow and remove_follower.
  perform public.unfollow(f2);
  assert not exists (select 1 from public.follows where follower = f1), 'unfollow did nothing';
  perform public.unfollow(f2); -- twice is fine
  perform public.follow(f2);
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  perform public.remove_follower(f1);
  assert not exists (select 1 from public.follows where follower = f1 and followee = f2), 'remove_follower did nothing';
  assert exists (select 1 from public.follows where follower = f4 and followee = f2), 'remove_follower removed the wrong one';
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  begin perform public.follow(f2); assert false, 'a removed follower followed again';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal for a blocked follower: ' || sqlerrm; checks := checks + 1; end;
  assert not exists (select 1 from public.follows where follower = f1 and followee = f2), 'a blocked follow got in';
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  begin perform 1 from private.follow_blocks; assert false, 'read the blocks';
  exception when insufficient_privilege then checks := checks + 1; end;
  -- f2 can still follow f1: the block runs one way only.
  perform public.follow(f1);
  perform public.unfollow(f1);
  checks := checks + 3;
  -- You can't remove someone's follow of a third person, or follows in the other direction.
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  perform public.remove_follower(f4);
  perform public.unfollow(f4);
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.follows where follower = f4 and followee = f2) = 1, 'a stranger removed a follow';
  perform public.unfollow(f4); -- f2 does not follow f4, so f4 -> f2 stays
  assert (select count(*) from public.follows where follower = f4 and followee = f2) = 1, 'unfollow removed a follower';
  checks := checks + 2;

  -- Going private: followers stay, nobody new can follow, and search hides you.
  update public.profiles set private = true where id = f2;
  get diagnostics n = row_count; assert n = 1, 'could not go private';
  update public.profiles set private = true where id = f6;
  get diagnostics n = row_count; assert n = 0, 'changed someone else''s private switch';
  begin update public.profiles set tier = 'coach' where id = f2; assert false, 'set own tier';
  exception when insufficient_privilege then checks := checks + 1; end;
  assert (select count(*) from public.follows where followee = f2) = 1, 'followers went when going private';
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  begin perform public.follow(f2); assert false, 'followed someone who went private';
  exception when others then assert sqlerrm = 'cannot follow that person', 'wrong refusal after going private: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert not private.can_see_profile(f2), 'a stranger could see a profile after it went private';
  assert not exists (select 1 from public.person(f2)), 'person() showed a profile that went private';
  assert not exists (select 1 from public.avatars(array[f2])), 'avatars showed a profile that went private';
  perform set_config('request.jwt.claims', json_build_object('sub', f4, 'role', 'authenticated')::text, true);
  assert private.can_see_profile(f2), 'a follower lost sight of a private profile';
  assert (select followers from public.person(f2)) = 1, 'a follower could not read the counts';
  assert exists (select 1 from public.avatars(array[f2])), 'a follower lost the avatar of a private profile';
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  update public.profiles set private = false where id = f2;
  checks := checks + 7;

  -- Searching for people.
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.search_people('Zq')) = 5, 'search found the wrong people: ' || (select string_agg(name, ', ') from public.search_people('Zq'));
  assert not exists (select 1 from public.search_people('Zq') where id = f3), 'search showed a private profile';
  assert not exists (select 1 from public.search_people('Zq') where id = f1), 'search showed me';
  assert (select array_agg(name order by name) from public.search_people('zq')) = (select array_agg(name order by name) from public.search_people('Zq')),
    'search was case sensitive';
  assert (select array_agg(name) from public.search_people('Zq')) = (select array_agg(name order by name) from public.search_people('Zq')),
    'search was not in name order';
  assert (select count(*) from public.search_people(' Zq ')) = 5, 'search did not trim';
  checks := checks + 6;
  assert (select count(*) from public.search_people('Z')) = 0, 'a 1-character search found people';
  assert (select count(*) from public.search_people('')) = 0, 'an empty search found people';
  assert (select count(*) from public.search_people(null)) = 0, 'a null search found people';
  assert (select count(*) from public.search_people('   ')) = 0, 'a blank search found people';
  assert (select count(*) from public.search_people('%%')) = 0, 'a % search matched everything';
  assert (select count(*) from public.search_people('__')) = 0, 'a _ search matched everything';
  assert (select count(*) from public.search_people('\\')) = 0, 'a backslash search matched everything';
  assert (select array_agg(id) from public.search_people('q%d')) = array[f4], 'the % was not literal';
  assert (select array_agg(id) from public.search_people('q_e')) = array[f5], 'the _ was not literal';
  assert (select count(*) from public.search_people(repeat('Z', 100))) = 0, 'a long search found people';
  checks := checks + 10;
  -- Following shows in the results.
  perform public.follow(f6);
  assert (select following from public.search_people('Zqxe')), 'search did not show that I follow f6';
  assert not (select following from public.search_people('Zqg')), 'search showed I follow f2';
  checks := checks + 2;

  -- Searching for groups: only public ones.
  assert (select count(*) from public.search_groups('Zqgrp')) = 2, 'group search found the wrong groups';
  assert not exists (select 1 from public.search_groups('Zqgrp') where id = gpriv), 'group search showed a private group';
  select * into r from public.search_groups('Zqgrp pub');
  assert r.id = gpub and r.members = 3 and r.kind = 'friends' and not r.joined, 'wrong group row: ' || r::text;
  assert not exists (select 1 from public.search_groups('priv')), 'a private group was found by name';
  assert not exists (select 1 from public.search_groups('') where id = gpriv), 'the popular list showed a private group';
  assert not exists (select 1 from public.search_groups('Z') where id = gpriv), 'a 1-letter list showed a private group';
  assert (select count(*) from public.search_groups('')) <= 20, 'the popular list is longer than 20';
  assert (select array_agg(members) from public.search_groups('')) = (select array_agg(members order by members desc) from public.search_groups('')),
    'the popular list is not ordered by members';
  assert (select array_agg(id) from public.search_groups('Zqgrp full')) = array[gfull], 'a name search missed the full group';
  assert (select count(*) from public.search_groups('%%')) = 0, 'a % group search matched everything';
  assert (select count(*) from public.search_groups('__')) = 0, 'a _ group search matched everything';
  checks := checks + 11;

  -- The feed of the people you follow: their posts to everyone, newest first, nothing else.
  reset role;
  insert into public.posts (author, kind, audience, group_id, snapshot, created_at) values
    (f2, 'activity', 'everyone', null, '{"n":1}', now() - interval '2 hours'),
    (f2, 'activity', 'everyone', null, '{"n":2}', now() - interval '1 hour'),
    (f2, 'activity', 'group', gpub, '{"n":3}', now()),
    (f5, 'activity', 'everyone', null, '{"n":4}', now());
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f4, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.following_feed()) = 2, 'the feed has the wrong posts';
  assert (select array_agg(snapshot ->> 'n' order by created_at desc) from public.following_feed()) = array['2', '1'], 'the feed is not newest first';
  assert not exists (select 1 from public.following_feed() where author = f5), 'the feed showed someone he does not follow';
  assert not exists (select 1 from public.following_feed() where audience = 'group'), 'the feed showed a group post';
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.following_feed() where author = f2), 'the feed showed an author f6 does not follow';
  perform set_config('request.jwt.claims', json_build_object('sub', f8, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.following_feed()) = 0, 'a user without a profile got a feed';
  perform set_config('role', 'anon', true);
  begin perform 1 from public.following_feed(); assert false, 'signed out read the feed';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('role', 'authenticated', true);
  checks := checks + 6;

  -- Who may switch a group public.
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  begin perform public.set_group_public(gpub, false); assert false, 'a plain member changed the switch';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.groups set public = false where id = gpub; assert false, 'a member set public directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  begin perform public.set_group_public(gpriv, true); assert false, 'a non-member changed the switch';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.set_group_public('7e570000-0000-4000-8000-000000000fff', true); assert false, 'a missing group changed';
  exception when others then assert sqlerrm = 'no such group', 'wrong refusal for a missing group: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', f5, 'role', 'authenticated')::text, true);
  begin perform public.set_group_public(gpub, false); assert false, 'an admin changed the switch';
  exception when others then assert sqlerrm = 'not the owner', 'wrong refusal for an admin: ' || sqlerrm; checks := checks + 1; end;
  assert (select public from public.groups where id = gpub), 'the admin changed the group';
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  perform public.set_group_public(gpub, false);
  assert not (select public from public.groups where id = gpub), 'the owner could not make the group private';
  perform public.set_group_public(gpub, true);
  perform public.set_group_public(gpriv, true);
  assert (select public from public.groups where id = gpriv), 'the owner could not make the group public';
  assert exists (select 1 from public.search_groups('Zqgrp priv') where id = gpriv), 'a group made public was not found';
  perform public.set_group_public(gpriv, false);
  assert not (select public from public.groups where id = gpriv), 'the owner could not make the group private';
  perform public.set_group_public(gpriv, null);
  assert not (select public from public.groups where id = gpriv), 'null did not mean private';
  checks := checks + 6;

  -- Joining a public group.
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  begin perform public.join_public_group(gpriv); assert false, 'joined a private group';
  exception when others then assert sqlerrm = 'no such group', 'wrong refusal for a private group: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.join_public_group('7e570000-0000-4000-8000-000000000fff'); assert false, 'joined a missing group';
  exception when others then assert sqlerrm = 'no such group', 'wrong refusal for a missing group: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.join_public_group(gfull); assert false, 'joined a full group';
  exception when others then assert sqlerrm = 'group full', 'wrong refusal for a full group: ' || sqlerrm; checks := checks + 1; end;
  assert not exists (select 1 from public.group_members where group_id in (gpriv, gfull) and user_id = f1), 'a refused join left a membership';
  assert public.join_public_group(gpub) = gpub, 'joining did not return the group';
  assert (select role from public.group_members where group_id = gpub and user_id = f1) = 'member', 'joined with the wrong role';
  assert not (select share_progress from public.my_progress_sharing() where group_id = gpub), 'joined sharing progress';
  assert (select joined from public.search_groups('Zqgrp pub')), 'search did not show I joined';
  begin perform public.join_public_group(gpub); assert false, 'joined twice';
  exception when others then assert sqlerrm = 'already a member', 'wrong refusal for joining twice: ' || sqlerrm; checks := checks + 1; end;
  begin insert into public.group_members (group_id, user_id) values (gpriv, f1); assert false, 'inserted a membership directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  checks := checks + 4;
  -- Leaving is not a ban: f1 leaves and joins again.
  delete from public.group_members where group_id = gpub and user_id = f1;
  get diagnostics n = row_count; assert n = 1, 'f1 could not leave';
  assert public.join_public_group(gpub) = gpub, 'could not rejoin after leaving';
  checks := checks + 2;
  -- Removed by the owner: the public door stays shut, an invite code still works.
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = gpub and user_id = f6;
  get diagnostics n = row_count; assert n = 1, 'the owner could not remove f6';
  k := public.group_invite(gpub);
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  begin perform public.join_public_group(gpub); assert false, 'a removed member joined publicly';
  exception when others then assert sqlerrm = 'cannot join that group', 'wrong refusal for a ban: ' || sqlerrm; checks := checks + 1; end;
  assert not exists (select 1 from public.search_groups('Zqgrp pub') where joined), 'a banned member shows as joined';
  assert (public.join_with_code(k) ->> 'group')::uuid = gpub, 'an invite code did not work for a removed member';
  assert exists (select 1 from public.search_groups('Zqgrp pub') where joined), 'the code join did not make him a member';
  begin perform 1 from private.group_bans; assert false, 'read the bans';
  exception when insufficient_privilege then checks := checks + 1; end;
  checks := checks + 4;
  -- The owner leaves: the group changes hands and goes back to private.
  assert (select public from public.groups where id = gpub), 'the group was not public before the hand-over';
  perform set_config('request.jwt.claims', json_build_object('sub', f2, 'role', 'authenticated')::text, true);
  delete from public.group_members where group_id = gpub and user_id = f2;
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert not exists (select 1 from public.search_groups('Zqgrp pub')), 'a group that changed owner stayed public';
  perform set_config('request.jwt.claims', json_build_object('sub', f5, 'role', 'authenticated')::text, true);
  assert (select count(*) from public.group_members where group_id = gpub and role = 'owner' and user_id = f5) = 1, 'the admin did not take over';
  assert not (select public from public.groups where id = gpub), 'the new owner got a public group';
  perform public.set_group_public(gpub, true);
  assert (select public from public.groups where id = gpub), 'the new owner could not make the group public';
  checks := checks + 4;
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);

  -- A coaching group holds 50, not 10.
  reset role;
  update public.groups set kind = 'coaching' where id = gfull;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f1, 'role', 'authenticated')::text, true);
  assert public.join_public_group(gfull) = gfull, 'a coaching group with 10 people refused a member';
  checks := checks + 1;
  reset role;
  insert into public.group_members (group_id, user_id)
  select gfull, ('7e570000-0000-4000-8000-0000000' || lpad(i::text, 5, '0'))::uuid from generate_series(10009, 10047) i;
  assert (select count(*) from public.group_members where group_id = gfull) = 50, 'the coaching group is not full';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f6, 'role', 'authenticated')::text, true);
  begin perform public.join_public_group(gfull); assert false, 'joined a full coaching group';
  exception when others then assert sqlerrm = 'group full', 'wrong refusal for a full coaching group: ' || sqlerrm; checks := checks + 1; end;
  checks := checks + 1;

  -- 200 new follows a day.
  reset role;
  insert into public.follows (follower, followee)
  select f7, ('7e570000-0000-4000-8000-0000000' || lpad(i::text, 5, '0'))::uuid from generate_series(10009, 10208) i;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f7, 'role', 'authenticated')::text, true);
  begin perform public.follow(f2); assert false, 'followed past 200 in a day';
  exception when others then assert sqlerrm = 'too many new follows today', 'wrong refusal at 200 a day: ' || sqlerrm; checks := checks + 1; end;
  reset role;
  update public.follows set created_at = now() - interval '2 days' where follower = f7;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f7, 'role', 'authenticated')::text, true);
  perform public.follow(f2);
  assert exists (select 1 from public.follows where follower = f7 and followee = f2), 'could not follow after the day passed';
  -- 1000 people in all.
  reset role;
  insert into auth.users (id, email, aud, role)
  select ('7e570000-0000-4000-8000-0000001' || lpad(i::text, 5, '0'))::uuid, 'fg' || i || '@test.invalid', 'authenticated', 'authenticated'
  from generate_series(1, 800) i;
  insert into public.profiles (id, name)
  select ('7e570000-0000-4000-8000-0000001' || lpad(i::text, 5, '0'))::uuid, 'Bulk ' || i from generate_series(1, 800) i;
  insert into public.follows (follower, followee, created_at)
  select f7, ('7e570000-0000-4000-8000-0000001' || lpad(i::text, 5, '0'))::uuid, now() - interval '3 days' from generate_series(1, 799) i;
  assert (select count(*) from public.follows where follower = f7) = 1000, 'f7 does not follow 1000';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', f7, 'role', 'authenticated')::text, true);
  begin perform public.follow(f4); assert false, 'followed past 1000';
  exception when others then assert sqlerrm = 'following too many people', 'wrong refusal at 1000: ' || sqlerrm; checks := checks + 1; end;
  checks := checks + 1;

  -- Deleting an account takes its follows with it.
  reset role;
  delete from auth.users where id = f4;
  assert not exists (select 1 from public.follows where follower = f4 or followee = f4), 'follows survived their account';
  checks := checks + 1;

  -- Clean up.
  delete from auth.users where id in (f1, f2, f3, f4, f5, f6, f7, f8)
    or id::text like '7e570000-0000-4000-8000-0000000%' or id::text like '7e570000-0000-4000-8000-0000001%';
  delete from public.groups where id in (gpub, gpriv, gfull);
  assert not exists (select 1 from public.profiles where id::text like '7e570000-0000-4000-8000-0000000f%'), 'follow test people left behind';
  assert not exists (select 1 from public.follows where follower::text like '7e570000-%'), 'follows left behind';

  perform set_config('pathletics.checks', (current_setting('pathletics.checks')::int + checks)::text, false);
end $$;

-- Workout notes (20261227000001_workout_notes.sql): private feedback between a coach and a student.
do $$
declare
  co constant uuid := '7e570000-0000-4000-8000-0000000000b1'; -- the coach who owns the group
  c2 constant uuid := '7e570000-0000-4000-8000-0000000000b2'; -- another coach
  fr constant uuid := '7e570000-0000-4000-8000-0000000000b3'; -- a free account that owns a "coaching" group
  s  constant uuid := '7e570000-0000-4000-8000-0000000000b4'; -- the student
  m  constant uuid := '7e570000-0000-4000-8000-0000000000b5'; -- a classmate who does not share
  ad constant uuid := '7e570000-0000-4000-8000-0000000000b6'; -- an admin of the group
  s3 constant uuid := '7e570000-0000-4000-8000-0000000000b7'; -- a student of the free owner
  g  uuid; -- co's coaching group (s, m, ad)
  g2 uuid; -- c2's coaching group
  gf uuid; -- co's friends group (s)
  gp uuid; -- fr's coaching group (s3)
  nc uuid; -- the coach's note
  ns uuid; -- the student's note
  r jsonb;
  who uuid;
  x record;
  n int;
  checks int := 0;
begin
  insert into auth.users (id, email, aud, role)
  select u, 'w' || right(u::text, 2) || '@test.invalid', 'authenticated', 'authenticated' from unnest(array[co, c2, fr, s, m, ad, s3]) u;
  insert into public.profiles (id, name, tier) values (co, 'Coach', 'coach'), (c2, 'Coach2', 'coach'),
    (fr, 'Free', 'free'), (s, 'Stu', 'free'), (m, 'Mia', 'free'), (ad, 'Adam', 'free'), (s3, 'Sam', 'free');
  insert into public.groups (name, kind) values ('WN', 'coaching') returning id into g;
  insert into public.groups (name, kind) values ('WN2', 'coaching') returning id into g2;
  insert into public.groups (name, kind) values ('WNF', 'friends') returning id into gf;
  insert into public.groups (name, kind) values ('WNP', 'coaching') returning id into gp;
  insert into public.group_members (group_id, user_id, role, joined_at) values
    (g, co, 'owner', now() - interval '5 days'), (g, s, 'member', now() - interval '3 days'),
    (g, m, 'member', now() - interval '2 days'), (g, ad, 'admin', now() - interval '1 day'),
    (g2, c2, 'owner', now()), (gf, co, 'owner', now()), (gf, s, 'member', now()),
    (gp, fr, 'owner', now()), (gp, s3, 'member', now());
  update public.group_members set share_progress = true where user_id in (s, s3);

  -- Signed out: nothing.
  perform set_config('role', 'anon', true);
  begin perform 1 from public.workout_notes; assert false, 'signed out could read notes';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.send_workout_note(g, s, current_date, 'Pull', 'hi'); assert false, 'signed out wrote a note';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.report_workout_note(gen_random_uuid()); assert false, 'signed out reported a note';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- The coach writes, the student reads. The student writes, the coach reads.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  r := public.send_workout_note(g, s, current_date, 'Pull', E'  \nGood work.\nSlower negatives.\n ');
  nc := (r ->> 'id')::uuid;
  assert nc is not null and r ->> 'created_at' is not null, 'send did not return id and created_at';
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  assert (select body = E'Good work.\nSlower negatives.' and coach = co and author = co and student = s
          from public.workout_notes where id = nc), 'the student did not read the coach''s note';
  ns := (public.send_workout_note(g, s, current_date + 1, 'Pull', 'Thanks') ->> 'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  assert (select author = s and coach = co from public.workout_notes where id = ns), 'the coach did not read the student''s note';
  select count(*) into n from public.workout_notes; assert n = 2, 'the coach does not see both notes';
  checks := checks + 4;

  -- No direct writes.
  begin insert into public.workout_notes (student, coach, author, date, day, body) values (s, co, co, current_date, 'Pull', 'x');
    assert false, 'inserted a note directly';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin update public.workout_notes set body = 'x' where id = nc; assert false, 'changed a note';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- A classmate, another coach, an admin and a free owner see nothing and can't write (to s, in any group).
  foreach who in array array[m, c2, ad, fr] loop
    perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    select count(*) into n from public.workout_notes; assert n = 0, 'an outsider sees notes';
    delete from public.workout_notes where id in (nc, ns);
    get diagnostics n = row_count; assert n = 0, 'an outsider deleted a note';
    begin perform public.send_workout_note(g, s, current_date, 'Pull', 'x'); assert false, 'an outsider wrote a note';
    exception when insufficient_privilege then assert sqlerrm = 'cannot write here', 'wrong refusal: ' || sqlerrm; end;
    begin perform public.report_workout_note(nc); assert false, 'an outsider reported a note';
    exception when no_data_found then assert sqlerrm = 'no such note', 'wrong refusal: ' || sqlerrm; end;
    checks := checks + 4;
  end loop;

  -- Everything else that must be refused, all with the same answer: who is calling, the group, the student.
  for x in select * from (values
      (co, g, m, 'a student who does not share'), (m, g, m, 'as a student who does not share'),
      (co, g, ad, 'to an admin'), (ad, g, ad, 'as an admin'), (co, g, co, 'to himself'),
      (c2, g2, s, 'to a student of another group'), (co, g2, s, 'in another coach''s group'),
      (co, gf, s, 'in a friends group'), (s, gf, s, 'as a student in a friends group'),
      (fr, gp, s3, 'as a free owner'), (s3, gp, s3, 'as a student of a free owner'),
      (co, gen_random_uuid(), s, 'in no group')) as t(caller, grp, stu, what)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', x.caller, 'role', 'authenticated')::text, true);
    begin perform public.send_workout_note(x.grp, x.stu, current_date, 'Pull', 'x'); assert false, 'wrote ' || x.what;
    exception when insufficient_privilege then
      assert sqlerrm = 'cannot write here', 'wrong refusal ' || x.what || ': ' || sqlerrm; checks := checks + 1; end;
  end loop;

  -- Bad date, day and body.
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  for x in select * from (values
      (null::date, 'Pull', 'x'), (current_date - 401, 'Pull', 'x'), (current_date + 2, 'Pull', 'x'),
      (current_date, null, 'x'), (current_date, '', 'x'), (current_date, '   ', 'x'),
      (current_date, repeat('d', 41), 'x'), (current_date, E'a\nb', 'x'),
      (current_date, 'Pull', null), (current_date, 'Pull', ''), (current_date, 'Pull', E' \n\n '),
      (current_date, 'Pull', repeat('y', 501)), (current_date, 'Pull', E'a\tb')) as t(d, dy, bd)
  loop
    begin perform public.send_workout_note(g, s, x.d, x.dy, x.bd); assert false, 'a bad note was saved';
    exception when raise_exception then assert sqlerrm = 'bad note', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  end loop;
  perform public.send_workout_note(g, s, current_date - 400, repeat('d', 40), '  ' || repeat('y', 500) || E'\n');
  select count(*) into n from public.workout_notes; assert n = 3, 'the longest and oldest allowed note was not saved';
  checks := checks + 1;

  -- Reports: only the one who received the note; once; it survives the note.
  begin perform public.report_workout_note(nc); assert false, 'reported his own note';
  exception when no_data_found then checks := checks + 1; end;
  perform public.report_workout_note(ns);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  begin perform public.report_workout_note(ns); assert false, 'the student reported his own note';
  exception when no_data_found then checks := checks + 1; end;
  perform public.report_workout_note(nc);
  perform public.report_workout_note(nc);
  begin perform 1 from private.note_reports; assert false, 'the app read the note reports';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- Delete your own only.
  delete from public.workout_notes where id = nc;
  get diagnostics n = row_count; assert n = 0, 'the student deleted the coach''s note';
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  delete from public.workout_notes where id = ns;
  get diagnostics n = row_count; assert n = 0, 'the coach deleted the student''s note';
  delete from public.workout_notes where id = nc;
  get diagnostics n = row_count; assert n = 1, 'the coach could not delete his note';
  reset role;
  assert (select count(*) from private.note_reports where reporter = s and note_id = nc and author = co and coach = co
          and student = s and body = E'Good work.\nSlower negatives.') = 1, 'the report did not survive, or was stored twice';
  assert (select count(*) from private.note_reports where reporter = co and note_id = ns and author = s) = 1, 'the coach''s report is missing';
  checks := checks + 6;

  -- 20 reports a day.
  insert into private.note_reports (note_id, reporter, author, student, coach, body)
  select gen_random_uuid(), co, s, s, co, 'x' from generate_series(1, 19);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  begin perform public.report_workout_note(ns); assert false, 'reported past 20 a day';
  exception when raise_exception then assert sqlerrm = 'too many reports', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;

  -- 100 notes a day per author.
  reset role;
  insert into public.workout_notes (student, coach, author, date, day, body)
  select s, co, co, current_date, 'Pull', 'n' from generate_series(1, 99); -- co already has one left
  perform set_config('role', 'authenticated', true);
  begin perform public.send_workout_note(g, s, current_date, 'Pull', 'x'); assert false, 'wrote past 100 a day';
  exception when raise_exception then assert sqlerrm = 'too many notes today', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.send_workout_note(g, s, current_date, 'Pull', 'the student has his own limit');
  reset role;
  update public.workout_notes set created_at = now() - interval '2 days' where author = co;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  nc := (public.send_workout_note(g, s, current_date, 'Pull', 'next day') ->> 'id')::uuid;
  checks := checks + 2;

  -- Sharing switched off: the coach loses sight and can't write or report; the student still reads.
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.set_progress_sharing(g, false);
  select count(*) into n from public.workout_notes where id in (ns, nc); assert n = 2, 'the student lost his old notes';
  begin perform public.send_workout_note(g, s, current_date, 'Pull', 'x'); assert false, 'the student wrote while not sharing';
  exception when insufficient_privilege then checks := checks + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  select count(*) into n from public.workout_notes; assert n = 0, 'the coach still sees notes after sharing was switched off';
  begin perform public.send_workout_note(g, s, current_date, 'Pull', 'x'); assert false, 'the coach wrote after sharing was switched off';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.report_workout_note(ns); assert false, 'reported a note he cannot see';
  exception when no_data_found then checks := checks + 1; end;
  checks := checks + 2;

  -- A new owner sees none of the old coach's notes, even when the student shares with him.
  reset role;
  update public.group_members set role = 'member' where group_id = g and user_id = ad;
  insert into public.group_members (group_id, user_id, role) values (g, c2, 'admin');
  delete from public.group_members where group_id = g and user_id = co;
  assert (select role from public.group_members where group_id = g and user_id = c2) = 'owner', 'the other coach did not take over';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.set_progress_sharing(g, true);
  select count(*) into n from public.workout_notes where id in (ns, nc); assert n = 2, 'the student lost the old coach''s notes';
  perform set_config('request.jwt.claims', json_build_object('sub', c2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.workout_notes; assert n = 0, 'the new owner sees the old coach''s notes';
  perform public.send_workout_note(g, s, current_date, 'Pull', 'hello from the new coach');
  select count(*) into n from public.workout_notes; assert n = 1, 'the new owner does not see his own note';
  checks := checks + 4;

  -- Deleting an account takes its notes and reports with it.
  reset role;
  delete from auth.users where id = co;
  assert not exists (select 1 from public.workout_notes where coach = co), 'notes survived the coach''s account';
  assert not exists (select 1 from private.note_reports where coach = co), 'reports survived the coach''s account';
  assert exists (select 1 from public.workout_notes where student = s and coach = c2), 'the other coach''s note went too';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.delete_my_account();
  reset role;
  assert not exists (select 1 from public.workout_notes where student = s), 'notes survived the student''s account';
  checks := checks + 3;

  -- Clean up.
  delete from auth.users where id in (co, c2, fr, s, m, ad, s3);
  delete from public.groups where id in (g, g2, gf, gp);
  assert not exists (select 1 from public.profiles where id in (co, c2, fr, s, m, ad, s3)), 'note test people left behind';

  perform set_config('pathletics.checks', (current_setting('pathletics.checks')::int + checks)::text, false);
end $$;

-- Notifications (20261227000002_push.sql): phones, the queue and who is told what.
-- Nothing is really sent: the block points the config at a made-up address, takes its own calls out of
-- pg_net's queue before they can leave, and puts the address back. Real keys are never replaced.
do $$
declare
  co constant uuid := '7e570000-0000-4000-8000-0000000000d1'; -- the coach
  s  constant uuid := '7e570000-0000-4000-8000-0000000000d2'; -- a student with a phone
  s2 constant uuid := '7e570000-0000-4000-8000-0000000000d3'; -- a student without one, at first
  np constant uuid := '7e570000-0000-4000-8000-0000000000d4'; -- an account with no profile
  marker constant text := 'http://127.0.0.1:9/pathletics-rls-test';
  apple constant text := 'https://web.push.apple.com/rls-test-';
  k1 constant text := repeat('A', 87);
  k2 constant text := repeat('a', 22);
  cfg private.push_config%rowtype; -- as it was before
  g uuid; -- co's coaching group (s, s2)
  p1 uuid; p2 uuid; p3 uuid;
  r jsonb;
  t text;
  n int;
  kicks int;
  checks int := 0;
begin
  select * into cfg from private.push_config;
  update private.push_config set url = marker;
  insert into auth.users (id, email, aud, role)
  select u, 'p' || right(u::text, 2) || '@test.invalid', 'authenticated', 'authenticated' from unnest(array[co, s, s2, np]) u;
  insert into public.profiles (id, name, tier) values (co, 'Coach', 'coach'), (s, 'Stu', 'free'), (s2, 'Sia', 'free');
  insert into public.groups (name, kind) values ('PN', 'coaching') returning id into g;
  insert into public.group_members (group_id, user_id, role, share_progress) values
    (g, co, 'owner', false), (g, s, 'member', true), (g, s2, 'member', true);

  -- Signed out: nothing.
  perform set_config('role', 'anon', true);
  foreach t in array array[
    'select public.push_key()', 'select public.save_push_device(''x'', ''x'', ''x'')', 'select public.remove_push_device(''x'')',
    'select public.push_claim(''x'')', 'select public.push_keys(''x'', ''x'', ''{}'')', 'select public.push_gone(''x'', array[''x''])',
    'select 1 from private.push_config', 'select 1 from private.push_devices', 'select 1 from private.push_queue']
  loop
    begin execute t; assert false, 'signed out ran: ' || t;
    exception when insufficient_privilege then checks := checks + 1; end;
  end loop;

  -- A signed-in member: no tables, none of the function's three, no queuing.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  foreach t in array array[
    'select 1 from private.push_config', 'select 1 from private.push_devices', 'select 1 from private.push_queue',
    'select public.push_claim(''x'')', 'select public.push_keys(''x'', ''x'', ''{}'')', 'select public.push_gone(''x'', array[''x''])',
    'select private.push_kick()', 'select private.push_add(auth.uid(), ''x'', ''x'', ''x'', ''x'')']
  loop
    begin execute t; assert false, 'the app ran: ' || t;
    exception when insufficient_privilege then checks := checks + 1; end;
  end loop;
  assert public.push_key() is not distinct from cfg.vapid_public, 'push_key is not the stored key';
  checks := checks + 1;

  -- No profile, no phone.
  perform set_config('request.jwt.claims', json_build_object('sub', np, 'role', 'authenticated')::text, true);
  begin perform public.save_push_device(apple || 'np', k1, k2); assert false, 'saved a phone without a profile';
  exception when insufficient_privilege then checks := checks + 1; end;
  begin perform public.push_key(); assert false, 'read the key without a profile';
  exception when insufficient_privilege then checks := checks + 1; end;

  -- Only the real push services, and only well-formed keys.
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  foreach t in array array[
    'http://fcm.googleapis.com/x', 'https://example.com/x', 'https://evil.com/fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.com/x', 'https://web.push.apple.com.evil.com/x', 'https://evilfcm.googleapis.com/x',
    'https://evilpush.apple.com/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com@evil.com/x',
    'https://fcm.googleapis.com:8443/x', 'https://evil.com\@web.push.apple.com/x', 'https://evil.com#.push.apple.com/x',
    'https://web.push.apple.com', 'https://web.push.apple.com/a b', E'https://web.push.apple.com/a\nb',
    apple || repeat('x', 1000), null]
  loop
    begin perform public.save_push_device(t, k1, k2); assert false, 'took a bad address: ' || coalesce(t, 'null');
    exception when raise_exception then assert sqlerrm = 'bad device', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  end loop;
  begin perform public.save_push_device(apple || 'k', repeat('A', 86), k2); assert false, 'took a short key';
  exception when raise_exception then assert sqlerrm = 'bad device', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.save_push_device(apple || 'k', k1, repeat('+', 22)); assert false, 'took a bad secret';
  exception when raise_exception then assert sqlerrm = 'bad device', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  begin perform public.save_push_device(apple || 'k', null, k2); assert false, 'took no key';
  exception when raise_exception then assert sqlerrm = 'bad device', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;

  -- At most 10 phones, the newest ones.
  for n in 1 .. 12 loop perform public.save_push_device(apple || 'many-' || n, k1, k2); end loop;
  reset role;
  select count(*) into n from private.push_devices where user_id = co;
  assert n = 10, 'more or fewer than 10 phones: ' || n;
  assert not exists (select 1 from private.push_devices where endpoint in (apple || 'many-1', apple || 'many-2')), 'the oldest stayed';
  delete from private.push_devices where user_id = co;
  checks := checks + 2;

  -- A phone moves to whoever saved it last; only your own can be removed.
  perform set_config('role', 'authenticated', true);
  perform public.save_push_device('https://fcm.googleapis.com/rls-test-move', k1, k2);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.save_push_device('https://fcm.googleapis.com/rls-test-move', k1, k2);
  reset role;
  assert (select user_id from private.push_devices where endpoint = 'https://fcm.googleapis.com/rls-test-move') = s,
    'the phone did not move';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  perform public.remove_push_device('https://fcm.googleapis.com/rls-test-move');
  reset role;
  assert exists (select 1 from private.push_devices where endpoint = 'https://fcm.googleapis.com/rls-test-move'),
    'removed someone else''s phone';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.remove_push_device('https://fcm.googleapis.com/rls-test-move');
  reset role;
  assert not exists (select 1 from private.push_devices where user_id = s), 'could not remove your own phone';
  checks := checks + 3;

  -- One phone each for the coach and the student, on the other two services too.
  perform set_config('role', 'authenticated', true);
  perform public.save_push_device(apple || 's', k1, k2);
  perform public.save_push_device('https://updates.push.services.mozilla.com/rls-test-s', k1, k2);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  perform public.save_push_device('https://wns2-par02p.notify.windows.com/w/?token=rls-test', k1, k2);
  reset role;
  select count(*) into n from private.push_devices where user_id in (co, s);
  assert n = 3, 'a real push service was refused';
  assert not exists (select 1 from net.http_request_queue where url = marker), 'called before anything happened';
  checks := checks + 1;

  -- The coach's note: the student is told, without the text.
  perform set_config('role', 'authenticated', true);
  perform public.send_workout_note(g, s, current_date, 'Pull', 'PRIVATE-WORDS');
  reset role;
  assert (select count(*) from private.push_queue where user_id = s and title = 'Coach commented' and body = 'Pull'
          and tag = 'note' and path = 'home') = 1, 'the student was not told of the note';
  assert (select count(*) from private.push_queue where user_id in (co, s, s2)) = 1, 'someone else was told';
  select count(*) into kicks from net.http_request_queue where url = marker;
  assert kicks = 1, 'not one call for one note: ' || kicks;
  checks := checks + 3;

  -- A newer one replaces the one still waiting.
  perform set_config('role', 'authenticated', true);
  perform public.send_workout_note(g, s, current_date, 'Push', 'PRIVATE-WORDS');
  reset role;
  assert (select count(*) from private.push_queue where user_id = s) = 1
    and (select body from private.push_queue where user_id = s) = 'Push', 'the newer note did not replace the older';
  checks := checks + 1;

  -- The student's note: the coach is told.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  perform public.send_workout_note(g, s, current_date, 'Legs', 'PRIVATE-WORDS');
  reset role;
  assert (select count(*) from private.push_queue where user_id = co and title = 'Stu wrote to you' and body = 'Legs'
          and tag = 'note-' || s::text and path = 'groups') = 1, 'the coach was not told of the note';
  assert not exists (select 1 from private.push_queue where user_id in (co, s, s2)
                     and (title || body || tag || path) like '%PRIVATE-WORDS%'), 'a note''s text was queued';
  checks := checks + 2;

  -- No phone: nothing queued, nothing called.
  select count(*) into kicks from net.http_request_queue where url = marker;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  perform public.send_workout_note(g, s2, current_date, 'Pull', 'x');
  insert into public.plans (title, body) values ('Plan one', '{"v":1}') returning id into p1;
  insert into public.plans (title, body) values ('Plan two', '{"v":1}') returning id into p2;
  insert into public.plans (title, body) values ('Plan two', '{"v":2}') returning id into p3;
  perform public.assign_plan(g, s2, p1);
  reset role;
  assert not exists (select 1 from private.push_queue where user_id = s2), 'queued for someone without a phone';
  assert (select count(*) from net.http_request_queue where url = marker) = kicks, 'called for someone without a phone';
  checks := checks + 2;

  -- A plan given, then given again, swapped, and swapped for a version with the same title.
  delete from private.push_queue where user_id in (co, s, s2);
  perform set_config('role', 'authenticated', true);
  perform public.assign_plan(g, s, p1);
  reset role;
  assert (select count(*) from private.push_queue where user_id = s and title = 'Coach gave you a plan' and body = 'Plan one'
          and tag = 'plan' and path = 'plan') = 1, 'the student was not told of the plan';
  delete from private.push_queue where user_id = s;
  perform set_config('role', 'authenticated', true);
  perform public.assign_plan(g, s, p1);
  reset role;
  assert not exists (select 1 from private.push_queue where user_id = s), 'told again of the same plan';
  perform set_config('role', 'authenticated', true);
  perform public.assign_plan(g, s, p2);
  reset role;
  assert (select title || '|' || body from private.push_queue where user_id = s) = 'Coach gave you a plan|Plan two',
    'wrong words for another plan';
  perform set_config('role', 'authenticated', true);
  perform public.assign_plan(g, s, p3);
  reset role;
  assert (select title || '|' || body from private.push_queue where user_id = s) = 'Coach updated your plan|Plan two',
    'wrong words for a new version';
  checks := checks + 4;

  -- The author changes the plan. Only a real change of title or body counts.
  delete from private.push_queue where user_id = s;
  select count(*) into kicks from net.http_request_queue where url = marker;
  perform set_config('role', 'authenticated', true);
  update public.plans set listed = false, summary = 'new', title = title, body = body where id = p3;
  reset role;
  assert not exists (select 1 from private.push_queue where user_id = s)
    and (select count(*) from net.http_request_queue where url = marker) = kicks, 'told of a change that changed nothing';
  perform set_config('role', 'authenticated', true);
  update public.plans set body = '{"v":3}' where id = p3;
  reset role;
  assert (select count(*) from private.push_queue where user_id = s and title = 'Coach updated your plan' and body = 'Plan two'
          and tag = 'plan' and path = 'plan') = 1, 'the student was not told of the change';
  checks := checks + 2;

  -- Two students with the plan: both told, one call.
  perform set_config('role', 'authenticated', true);
  perform public.assign_plan(g, s2, p3);
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
  perform public.save_push_device(apple || 's2', k1, k2);
  reset role;
  delete from private.push_queue where user_id in (s, s2);
  select count(*) into kicks from net.http_request_queue where url = marker;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', co, 'role', 'authenticated')::text, true);
  update public.plans set title = 'Plan three' where id = p3;
  reset role;
  assert (select count(*) from private.push_queue where user_id in (s, s2) and body = 'Plan three') = 2, 'not both were told';
  assert (select count(*) from net.http_request_queue where url = marker) = kicks + 1, 'not one call for one change';
  checks := checks + 2;

  -- Queuing fails (no address to call): the note, the plan and the assignment are still saved.
  delete from private.push_queue where user_id in (co, s, s2);
  update private.push_config set url = null;
  perform set_config('role', 'authenticated', true);
  perform public.send_workout_note(g, s, current_date, 'Broken', 'still saved');
  update public.plans set body = '{"v":4}' where id = p3;
  perform public.assign_plan(g, s, p1);
  reset role;
  assert exists (select 1 from public.workout_notes where student = s and day = 'Broken'), 'the note was lost';
  assert (select body = '{"v":4}'::jsonb from public.plans where id = p3), 'the plan change was lost';
  assert (select plan_id from public.assignments where group_id = g and student = s) = p1, 'the assignment was lost';
  assert not exists (select 1 from private.push_queue where user_id in (co, s, s2)), 'queuing did not fail';
  update private.push_config set url = marker;
  checks := checks + 4;

  -- The function's three: the wrong hook is refused.
  perform set_config('role', 'service_role', true);
  foreach t in array array['select public.push_claim(''wrong'')', 'select public.push_claim(null)',
    'select public.push_keys(''wrong'', ''x'', ''{}'')', 'select public.push_gone(''wrong'', array[''x''])']
  loop
    begin execute t; assert false, 'the wrong hook ran: ' || t;
    exception when insufficient_privilege then assert sqlerrm = 'not allowed', 'wrong refusal: ' || sqlerrm; checks := checks + 1; end;
  end loop;
  reset role;

  -- Claiming takes real people's lines too, so all of this is rolled back.
  begin
    delete from private.push_queue where user_id not in (co, s, s2);
    insert into private.push_queue (user_id, title, body, tag, path, created_at) values
      (s, 'old', 'x', 'old', 'home', now() - interval '2 days'), (s, 'first', 'b', 't1', 'home', now()),
      (co, 'second', 'b', 't2', 'groups', now());
    perform set_config('role', 'service_role', true);
    r := public.push_claim(cfg.hook);
    assert jsonb_array_length(r -> 'items') = 2, 'claim did not hand out the two fresh lines';
    assert r #>> '{items,0,title}' = 'first' and r #>> '{items,1,title}' = 'second', 'not oldest first';
    assert jsonb_array_length(r #> '{items,0,devices}') = 2 and r #>> '{items,0,devices,0,p256dh}' = k1
      and r #>> '{items,0,devices,0,auth}' = k2 and r #>> '{items,0,path}' = 'home' and r #>> '{items,0,tag}' = 't1',
      'claim did not give the phones';
    assert r ->> 'public' is not distinct from cfg.vapid_public, 'claim gave another key';
    assert jsonb_array_length(public.push_claim(cfg.hook) -> 'items') = 0, 'a line was handed out twice';
    reset role;
    assert not exists (select 1 from private.push_queue), 'the queue was not emptied';

    update private.push_config set vapid_public = null, vapid_private = null;
    perform set_config('role', 'service_role', true);
    perform public.push_keys(cfg.hook, 'first-key', '{"d":"1"}');
    perform public.push_keys(cfg.hook, 'second-key', '{"d":"2"}');
    r := public.push_claim(cfg.hook);
    assert r ->> 'public' = 'first-key' and r #>> '{private,d}' = '1', 'the first key pair was not kept';
    raise exception using errcode = 'P9999';
  exception when sqlstate 'P9999' then checks := checks + 7; end;
  reset role;
  assert (select vapid_public is not distinct from cfg.vapid_public and vapid_private is not distinct from cfg.vapid_private
          from private.push_config), 'the keys were changed';
  checks := checks + 1;

  -- Gone phones are forgotten.
  perform set_config('role', 'service_role', true);
  perform public.push_gone(cfg.hook, array[apple || 's', apple || 'nothing']);
  reset role;
  assert not exists (select 1 from private.push_devices where endpoint = apple || 's')
    and (select count(*) from private.push_devices where user_id = s) = 1, 'push_gone removed the wrong phones';
  checks := checks + 1;

  -- Deleting an account takes its phones and what is queued for it.
  insert into private.push_queue (user_id, title, body, tag, path) values (s, 't', 'b', 't', 'home');
  delete from auth.users where id = s;
  assert not exists (select 1 from private.push_devices where user_id = s), 'phones survived their account';
  assert not exists (select 1 from private.push_queue where user_id = s), 'queued lines survived their account';
  checks := checks + 2;

  -- Clean up.
  delete from auth.users where id in (co, s, s2, np);
  delete from public.groups where id = g;
  delete from net.http_request_queue where url = marker;
  update private.push_config set url = cfg.url;
  assert not exists (select 1 from public.profiles where id in (co, s, s2)), 'push test people left behind';
  assert not exists (select 1 from net.http_request_queue where url = marker), 'test calls left behind';

  perform set_config('pathletics.checks', (current_setting('pathletics.checks')::int + checks)::text, false);
end $$;

select 'PASS: ' || current_setting('pathletics.checks') || ' checks' as result;
