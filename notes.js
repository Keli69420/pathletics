// Private feedback about one workout, between a coach and a student who shares progress with them.
// Drawn into pages other files own: the saved workout, Home, and the coach's page of a student.
// The pure parts are in notes-logic.js; who may read and write is decided by the server.
import { me, rest, rpc, errText } from "./social.js";
import { refusal, timeAgo } from "./share-logic.js";
import { cleanDay } from "./coach-logic.js";
import { cleanNotes, cleanBody, threadKey, byThread, unread, addSeen, newestNote, BODY_MAX } from "./notes-logic.js";

let ctx = null; // from app.js: esc, armed, render
export function initNotes(c) { ctx = c; }
const esc = (s) => ctx.esc(s);

const SEEN_KEY = "pathletics.notesSeen";
const GAP_MS = 60000;
let seen = [];
try { const l = JSON.parse(localStorage.getItem(SEEN_KEY)); if (Array.isArray(l)) seen = l; } catch { /* nothing read yet */ }

function markSeen(ids) {
  const next = addSeen(seen, ids);
  if (next === seen) return;
  seen = next;
  for (const n of notes) {
    if (ids.includes(n.id)) ctx.read?.(n.author === n.coach ? { path: "home", from: "coach", day: n.day } : { path: "groups", from: n.student, day: n.day });
  }
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* read until reload */ }
}

/* ---------- what's held in memory, for one account ---------- */

let owner = "";
let epoch = 0; // an answer asked for by an earlier account is dropped
let tick = 0; // counts notes sent from here, so an older answer doesn't drop one
let pick = ""; // the group the student writes in, when he shares with several
let notes = [];
const drafts = new Map(); // student|date|day → unsent text
const errors = new Map();
const sending = new Set();
const gone = new Set(); // deleted here
const reported = new Set();
const openThreads = new Set(); // the coach's open workouts
const asked = new Map();

export function clearNotes() {
  owner = ""; epoch++; pick = ""; notes = [];
  for (const x of [drafts, errors, sending, gone, reported, openThreads, asked]) x.clear();
}

// Who is signed in now; someone else (or nobody) starts from nothing.
function sync() {
  const id = me()?.id ?? "";
  if (id !== owner) { clearNotes(); owner = id; }
  return id;
}

/* ---------- loading ---------- */

const same = (list) => JSON.stringify(list.map((n) => [n.id, n.body, n.name]).sort());

// `inScope` says which held notes this answer replaces. Silent on failure; true when it's up to date.
async function load(filter, inScope, { gap = 0, still = () => true } = {}) {
  if (!sync() || Date.now() - (asked.get(filter) ?? 0) < gap) return;
  asked.set(filter, Date.now());
  const e = epoch;
  const from = tick;
  try {
    const rows = await rest(`workout_notes?select=id,student,coach,author,date,day,body,created_at,by:profiles!workout_notes_coach_fkey(id,name)&${filter}&order=created_at.desc&limit=200`);
    if (e !== epoch) return;
    const all = new Map(notes.filter((n) => !inScope(n) || n.local > from).map((n) => [n.id, n]));
    for (const n of cleanNotes(rows)) if (inScope(n) && !gone.has(n.id)) all.set(n.id, n);
    const next = [...all.values()];
    const changed = same(next) !== same(notes);
    notes = next;
    if (changed && still()) ctx.render();
    return true;
  } catch { /* shown next time */ }
}

// The student's own notes, at most once a minute.
function refreshMine() {
  const id = sync();
  return id ? load(`student=eq.${id}`, (n) => n.student === id, { gap: GAP_MS }) : null;
}
// Past the minute, for a tap on a notification (`force`); or when the app comes back.
export function freshNotes(force = false) {
  const id = sync();
  if (force) asked.delete(`student=eq.${id}`);
  return refreshMine();
}
// Everything he wrote or got as a coach: one request for a whole group's "New note" lines.
export function loadCoachNotes(still) {
  const id = sync();
  return load(`coach=eq.${id}`, (n) => n.coach === id, { still });
}
export function loadStudentNotes(student) {
  const id = sync();
  return load(`student=eq.${encodeURIComponent(student)}&coach=eq.${id}`, (n) => n.coach === id && n.student === student);
}

/* ---------- a tapped notification ---------- */

// The note it's about, from what's been loaded: the coach's to him, or `student`'s to him as the coach.
export function tappedNote(day, student = "") {
  const id = sync();
  return id ? newestNote(notes, student || id, student, day) : null;
}
// Its thread, open on the coach's page of that student from the next redraw.
export const openThread = (n) => { openThreads.add(threadId(n.student, n.date, n.day)); };
// Scroll to it and light it up for a moment, also when the page is redrawn meanwhile.
const LIT_MS = 2400; // as long as .hit in styles.css
let lit = { id: "", until: 0 };
export function showNote(n) {
  lit = { id: n.id, until: Date.now() + LIT_MS };
  const li = document.querySelector(`.nlist li[data-note="${n.id}"]`);
  li?.scrollIntoView({ block: "center" });
  li?.classList.add("hit");
}

/* ---------- drawing ---------- */

const threadId = (student, date, day) => `${student}|${threadKey(date, day)}`;
const threadNotes = (student, date, day) => {
  const mine = student === owner;
  return byThread(notes.filter((n) => n.student === student && (mine || n.coach === owner))).get(threadKey(date, day)) ?? [];
};

// `name` is the student's, for the coach's side. `shown`: it's on screen, so it counts as read.
function listHtml(list, name, shown) {
  if (shown) markSeen(list.filter((n) => n.author !== owner).map((n) => n.id));
  const action = (n) => (n.author === owner
    ? `<button type="button" class="gact" data-act="n-del" data-id="${n.id}">Delete</button>`
    : reported.has(n.id) ? `<button type="button" class="gact" disabled>Reported</button>`
    : `<button type="button" class="gact" data-act="n-report" data-id="${n.id}">Report</button>`);
  return list.map((n) => `
    <li data-note="${n.id}"${n.id === lit.id && Date.now() < lit.until ? ` class="hit"` : ""}>
      <span class="nhead"><b>${esc(n.author === owner ? "You" : n.author === n.coach ? n.name : name || "Student")}</b><small>${esc(timeAgo(n.at, Date.now()))}</small>${action(n)}</span>
      <p class="nbody">${esc(n.body)}</p>
    </li>`).join("");
}

// One thread and its box. No box without a group to write in.
function boxHtml({ student, date, day, name = "", groups, label, shown }) {
  const id = threadId(student, date, day);
  const busy = sending.has(id);
  const choose = groups.length > 1
    ? `<select class="ngroup" aria-label="Group">${groups.map((g) => `<option value="${esc(g.id)}"${g.id === pick ? " selected" : ""}>${esc(g.name)}</option>`).join("")}</select>` : "";
  // The newline after <textarea> is eaten by the parser, so a draft's own first one stays.
  const form = groups.length ? `
      <form class="nform" novalidate>
        ${choose}
        <textarea class="ntext" rows="2" maxlength="${BODY_MAX}" placeholder="${label}" aria-label="${label}">
${esc(drafts.get(id) ?? "")}</textarea>
        <button type="submit" class="ghostbtn"${busy ? " disabled" : ""}>${busy ? "Sending…" : "Send"}</button>
      </form>` : "";
  return `
    <div class="notesbox" data-thread="${esc(id)}" data-student="${esc(student)}" data-date="${esc(date)}" data-day="${esc(cleanDay(day))}" data-name="${esc(name)}" data-group="${esc(groups[0]?.id ?? "")}">
      <ul class="nlist">${listHtml(threadNotes(student, date, day), name, shown)}</ul>
      ${form}
      <p class="formerr" role="alert">${esc(errors.get(id) ?? "")}</p>
    </div>`;
}

// Under the student's saved workout. `groups`: the coaching groups he shares with.
export function workoutNotesHtml(date, day, groups) {
  const student = sync();
  if (!student || !date) return "";
  refreshMine();
  if (!groups.length && !threadNotes(student, date, day).length) return "";
  return `<h2 class="sect">Coach</h2><div class="card">${boxHtml({ student, date, day, groups, label: "Write to your coach", shown: true })}</div>`;
}

// "From your coach" on Home: up to three unread notes.
export function fromCoachHtml() {
  const id = sync();
  if (!id) return "";
  refreshMine();
  const list = unread(notes.filter((n) => n.student === id && n.author === n.coach), id, seen, Date.now()).slice(0, 3);
  if (!list.length) return "";
  return `<h2 class="sect">From your coach</h2><ul class="card rows">${list.map((n) => `
    <li><button type="button" class="row" data-act="h-note" data-id="${n.id}">
      <span class="rtext"><b>${esc(n.name)}</b><small>${esc(n.day)} · ${esc(timeAgo(n.at, Date.now()))}</small><span class="nbody">${esc(n.body)}</span></span>
    </button></li>`).join("")}</ul>`;
}

// A tap on one of those: it's read, and app.js opens its workout if this phone has it.
export function takeNote(id) {
  const n = notes.find((x) => x.id === id);
  if (n) markSeen([n.id]);
  return n ?? null;
}

/* ---------- the coach's page of one student ---------- */

const withStudent = (student) => notes.filter((n) => n.coach === sync() && n.student === student);
export const hasNotes = (student) => withStudent(student).length > 0;
export const hasUnread = (student) => unread(withStudent(student), owner, seen, Date.now()).length > 0;

// For coach.js: the parts of each workout's <details>.
export function coachThread(student, name, group, date, day) {
  sync();
  const id = threadId(student, date, day);
  const open = openThreads.has(id);
  const box = boxHtml({ student, date, day, name, groups: [{ id: group }], label: "Comment", shown: open });
  const fresh = !open && unread(threadNotes(student, date, day), owner, seen, Date.now()).length > 0;
  return { id, open, box, fresh };
}

// Threads with a student that none of `keys` (threadKey) covers: [{ date, day }], newest first.
export function otherThreads(student, keys) {
  return [...byThread(withStudent(student))].filter(([k]) => !keys.has(k))
    .map(([, list]) => ({ date: list[0].date, day: list[0].day }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

// A workout was opened or closed: remembered for the next redraw, and what's now on screen is read.
export function notesToggle(el) {
  const box = el.matches?.("details.wkout") && el.querySelector(".notesbox");
  if (!box) return;
  const { thread, student, date, day } = box.dataset;
  if (!el.open) { openThreads.delete(thread); return; }
  openThreads.add(thread);
  markSeen(threadNotes(student, date, day).filter((n) => n.author !== owner).map((n) => n.id));
  el.querySelector("summary .newnote")?.remove();
}

/* ---------- typing: never redraw under the keyboard ---------- */

const FIELD = ".notesbox textarea, .notesbox select";
let postponed = false;

// Asked before a redraw. True while he's in a notes field; the redraw happens after.
export function heldForTyping() {
  postponed = Boolean(document.activeElement?.matches?.(FIELD));
  return postponed;
}
// Not at once: a tap on Send or Delete blurs first, and must still find its button.
export function notesBlur(el) {
  if (el.matches?.(FIELD)) setTimeout(() => { if (postponed) ctx.render(); }, 350);
}
// A tap anywhere else leaves the field, so that tap's own redraw isn't held.
export function notesTapAway(target) {
  const el = document.activeElement;
  if (el?.matches?.(FIELD) && !target.closest?.(".notesbox")) el.blur();
}

// True when the typing was in a notes box.
export function notesInput(el) {
  const box = el.closest?.(".notesbox");
  if (!box) return false;
  if (el.matches("select")) pick = el.value;
  else drafts.set(box.dataset.thread, el.value);
  return true;
}

/* ---------- sending, deleting, reporting ---------- */

// Only the parts around the field are redrawn, so the keyboard stays. Found by thread, so a late
// answer can't land in another one.
function paint(id) {
  for (const box of document.querySelectorAll(".notesbox")) {
    if (box.dataset.thread !== id) continue;
    const { student, date, day, name } = box.dataset;
    box.querySelector(".nlist").innerHTML = listHtml(threadNotes(student, date, day), name, !box.closest("details:not([open])"));
    box.querySelector(".formerr").textContent = errors.get(id) ?? "";
    const btn = box.querySelector('button[type="submit"]');
    if (btn) { btn.disabled = sending.has(id); btn.textContent = sending.has(id) ? "Sending…" : "Send"; }
  }
}

const words = (e) => (e?.kind === "bad" && refusal(e.body)) || errText(e);

export async function notesSubmit(form) {
  const my = sync();
  const box = form.closest(".notesbox");
  if (!my || !box) return;
  const { thread: id, student, date, day } = box.dataset;
  if (sending.has(id)) return;
  const typed = form.querySelector("textarea").value;
  const body = cleanBody(typed);
  const group = form.querySelector("select")?.value || box.dataset.group;
  drafts.set(id, typed);
  errors.delete(id);
  if (!body) { errors.set(id, "Write something, up to 500 characters."); paint(id); return; }
  sending.add(id);
  paint(id);
  const e = epoch;
  try {
    const answer = await rpc("send_workout_note", { p_group: group, p_student: student, p_date: date, p_day: day, p_body: body });
    if (e !== epoch) return;
    const r = Array.isArray(answer) ? answer[0] : answer;
    if (r?.id) {
      notes.push({ id: r.id, student, coach: student === my ? "" : my, author: my, date, day, body, at: Date.parse(r.created_at) || Date.now(), name: "Coach", local: ++tick });
    }
    // What he typed meanwhile stays.
    if (drafts.get(id) === typed) {
      drafts.delete(id);
      for (const b of document.querySelectorAll(".notesbox")) if (b.dataset.thread === id && b.querySelector("textarea")) b.querySelector("textarea").value = "";
    }
  } catch (err) {
    if (e !== epoch) return;
    errors.set(id, words(err));
  }
  sending.delete(id);
  paint(id);
}

export async function notesClick(act, btn) {
  sync();
  const n = notes.find((x) => x.id === btn.dataset.id);
  const box = btn.closest(".notesbox");
  if (!n || !box) return;
  const del = act === "n-del";
  if (!ctx.armed(btn, del ? "Tap again to delete" : "Tap again to report")) return;
  const id = box.dataset.thread;
  const e = epoch;
  btn.disabled = true;
  errors.delete(id);
  try {
    if (del) await rest(`workout_notes?id=eq.${n.id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    else await rpc("report_workout_note", { p_id: n.id });
    if (e !== epoch) return;
    if (del) { gone.add(n.id); notes = notes.filter((x) => x.id !== n.id); }
    else reported.add(n.id);
  } catch (err) {
    if (e !== epoch) return;
    errors.set(id, words(err));
  }
  paint(id);
}
