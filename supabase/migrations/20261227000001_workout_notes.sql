-- Pathletics workout notes: private feedback between a coach and one student about one workout.
-- Paste the whole file into the Supabase SQL editor and press Run, after 20261119000006_follow.sql.
-- It is one transaction: if anything fails, nothing is changed.
--
--   * A note belongs to one student and one coach, and is written by one of the two. It can be written
--     only through send_workout_note(), in a coaching group whose owner is a coach, about a plain member
--     who shares his progress there. The app has no right to write or change the table directly.
--   * The student always reads his notes. The coach reads them only while the student shares with a
--     coaching group he owns. Nobody else does, and a new owner of a group sees none of the old ones.
--   * Each person deletes only what he wrote.
--   * The one who received a note can report it; Keli reads the reports with an owner snippet. A report
--     keeps a copy of the text and survives the note being deleted. It goes with either account.
--   * Deleting an account deletes its notes.
--   * Nothing here is visible without signing in.

begin;

-- ── Tables ──────────────────────────────────────────────────────────────────────────────────────

create table public.workout_notes (
  id uuid primary key default gen_random_uuid(),
  student uuid not null references public.profiles (id) on delete cascade,
  coach uuid not null references public.profiles (id) on delete cascade,
  author uuid not null references public.profiles (id) on delete cascade,
  date date not null,
  day text not null check (char_length(day) <= 40 and char_length(btrim(day)) >= 1 and day !~ '[[:cntrl:]]'),
  body text not null check (char_length(body) <= 500 and char_length(btrim(body, E' \n')) >= 1
    and replace(body, E'\n', '') !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  check (author in (student, coach)),
  check (student <> coach)
);
create index workout_notes_student on public.workout_notes (student, created_at desc);
create index workout_notes_coach on public.workout_notes (coach, student);

create table private.note_reports (
  id bigint generated always as identity primary key,
  note_id uuid not null, -- no foreign key: the report stays when the note is deleted
  reporter uuid not null references public.profiles (id) on delete cascade,
  author uuid not null references public.profiles (id) on delete cascade,
  student uuid not null references public.profiles (id) on delete cascade,
  coach uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  unique (note_id, reporter)
);

alter table public.workout_notes enable row level security;
alter table private.note_reports enable row level security;

revoke all on public.workout_notes from public, anon, authenticated;
revoke all on private.note_reports from public, anon, authenticated;
grant select, delete on public.workout_notes to authenticated;

-- ── The rules ───────────────────────────────────────────────────────────────────────────────────

create policy "the student, or the coach while the student shares with him" on public.workout_notes
  for select to authenticated
  using (private.has_profile() and (student = (select auth.uid())
    or (coach = (select auth.uid()) and private.coach_sees(student))));
create policy "delete a note you wrote" on public.workout_notes
  for delete to authenticated
  using (author = (select auth.uid()));

-- ── Writing a note ──────────────────────────────────────────────────────────────────────────────

-- The group's owner writes to a student, or the student writes to the owner. Every reason to refuse
-- gives the same answer, so nobody learns who shares. At most 100 notes a day.
create function public.send_workout_note(p_group uuid, p_student uuid, p_date date, p_day text, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  owner_id uuid;
  txt text := btrim(coalesce(p_body, ''), E' \n');
  new_id uuid;
  made timestamptz;
begin
  if not private.has_profile() then raise exception 'cannot write here' using errcode = '42501'; end if;
  -- One note at a time per author, so parallel calls can't get past the daily limit.
  perform pg_advisory_xact_lock(hashtextextended('workout_note ' || me::text, 0));
  -- Like save_progress: lock the membership rows first, so switching sharing off can't slip in between.
  perform 1 from public.group_members
  where group_id = p_group and (user_id = p_student or role = 'owner') for share;
  select o.user_id into owner_id
  from public.group_members o
  join public.groups g on g.id = o.group_id
  join public.profiles p on p.id = o.user_id
  join public.group_members s on s.group_id = o.group_id
  where o.group_id = p_group and o.role = 'owner' and g.kind = 'coaching' and p.tier = 'coach'
    and s.user_id = p_student and s.role = 'member' and s.share_progress
    and me in (o.user_id, s.user_id);
  if not found then raise exception 'cannot write here' using errcode = '42501'; end if;
  if p_date is null or p_date < current_date - 400 or p_date > current_date + 1
     or p_day is null or char_length(p_day) > 40 or char_length(btrim(p_day)) < 1 or p_day ~ '[[:cntrl:]]'
     or char_length(txt) not between 1 and 500 or replace(txt, E'\n', '') ~ '[[:cntrl:]]' then
    raise exception 'bad note'; -- a plain refusal (400), not a server error
  end if;
  if (select count(*) from public.workout_notes
      where (student = me or coach = me) and author = me and created_at > now() - interval '1 day') >= 100 then
    raise exception 'too many notes today';
  end if;
  insert into public.workout_notes (student, coach, author, date, day, body)
  values (p_student, owner_id, me, p_date, p_day, txt)
  returning id, created_at into new_id, made;
  return jsonb_build_object('id', new_id, 'created_at', made);
end $$;

-- ── Reports ─────────────────────────────────────────────────────────────────────────────────────

-- Report a note you received and can still see. At most 20 reports a day. Reporting twice is fine.
create function public.report_workout_note(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  note public.workout_notes%rowtype;
begin
  if not private.has_profile() then raise exception 'no profile' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('note_report ' || me::text, 0));
  select * into note from public.workout_notes w
  where w.id = p_id and w.author <> me
    and (w.student = me or (w.coach = me and private.coach_sees(w.student)));
  if not found then raise exception 'no such note' using errcode = 'P0002'; end if;
  if (select count(*) from private.note_reports where reporter = me and created_at > now() - interval '1 day') >= 20 then
    raise exception 'too many reports'; -- a plain refusal (400), not a server error
  end if;
  insert into private.note_reports (note_id, reporter, author, student, coach, body)
  values (note.id, me, note.author, note.student, note.coach, note.body)
  on conflict (note_id, reporter) do nothing;
end $$;

-- ── Grants ──────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.send_workout_note(uuid, uuid, date, text, text), public.report_workout_note(uuid)
  from public, anon;
grant execute on function public.send_workout_note(uuid, uuid, date, text, text), public.report_workout_note(uuid)
  to authenticated;

commit;
