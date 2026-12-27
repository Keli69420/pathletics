// A coach gives a student a plan (Keli, 19 Nov). Two sides, both drawn into pages other files own:
//  - the coach's: in a coaching group, "Assign a plan" on each member, and "Plan: <title>" once done;
//    one plan for several students at once; and a version of a plan that only one student gets;
//  - the student's: assigned plans waiting at the top of "Your plans", and "Update plan" when the
//    coach has changed the one he's on.
// The pure parts are in coach-logic.js (tested). The server rules are in supabase/migrations.

import { me, rest, rpc, errText } from "./social.js";
import { cleanAssignment, assignedPlan, mergePlan, needsUpdate, matchAssignments, cleanProgress,
  studentSummary, sortStudents, lastWorkoutText, localDay, shiftWeeks } from "./coach-logic.js";
import { fmtSet } from "./weight.js";
import { timeAgo } from "./share-logic.js";
import { checkPlan, cleanPlan, LIMITS } from "./plans.js";
import { sendUp } from "./market.js";
import { loadCoachNotes, loadStudentNotes, hasUnread, coachThread, otherThreads } from "./notes.js";
import { threadKey } from "./notes-logic.js";

// Both groups.js and planpages.js pass what they have; the drawing helpers are the same in each.
let ctx = {};
export function initCoach(c) { ctx = { ...ctx, ...c }; }
const esc = (s) => ctx.esc(s);

let plans = null; // from planpages.js: all(), get(id), add(plan), patch(id, fields), replace(id, plan), room(), openEdit(id)
export function registerCoachPlans(p) { plans = p; }

const redraw = () => ctx.render?.();

/* ---------- the coach's side: members of a coaching group ---------- */

// Which plan each member has: student id → { plan: server id, title }. picking: the member whose picker is open.
// sev: the "assign to several" panel while it's open. done: what it did, shown once.
// seen: sharing student id → their progress row (null: nothing uploaded); null until it has loaded.
const C = { group: "", by: new Map(), seen: null, picking: "", busy: "", error: "", sev: null, done: "", seq: 0 };

// A coaching group seen by its owner with the coach account.
export const coachView = (group) => Boolean(group?.owner && group.kind === "coaching" && (ctx.myTier?.() ?? "free") === "coach");

// Asked when a coaching group he owns opens. The parts fail on their own: without one the rows
// show no plan, "Sharing progress" only, or no "New note".
export async function coachGroupLoad(groupId, shareIds = []) {
  if (!me()) return;
  const n = ++C.seq;
  if (C.group !== groupId) { C.group = groupId; C.by = new Map(); C.seen = null; C.picking = ""; C.error = ""; C.sev = null; C.done = ""; }
  await Promise.all([loadAssigned(groupId, n), loadOverview([...shareIds].filter(Boolean), n), loadCoachNotes(() => n === C.seq)]);
}

async function loadAssigned(groupId, n) {
  try {
    const rows = await rest(`assignments?select=student,plan:plans(id,title)&group_id=eq.${groupId}`);
    if (n !== C.seq) return;
    C.by = new Map((Array.isArray(rows) ? rows : []).filter((r) => r?.student && r.plan?.title).map((r) => [r.student, { plan: r.plan.id, title: String(r.plan.title) }]));
    redraw();
  } catch { /* the rows just show no plan */ }
}

// Only the weekly counts and the newest workout's date, not the whole of what each student shares.
async function loadOverview(ids, n) {
  try {
    const rows = ids.length
      ? await rest(`progress?select=user_id,updated_at,weeks:body->weeks,last:body->workouts->0->date&user_id=in.(${ids.map(encodeURIComponent).join(",")})`)
      : [];
    if (n !== C.seq) return;
    const got = new Map((Array.isArray(rows) ? rows : []).map((r) => [r?.user_id, r]));
    C.seen = new Map(ids.map((id) => [id, got.get(id) ?? null]));
  } catch {
    if (n !== C.seq) return;
    C.seen = null;
  }
  redraw();
}

// For the Students section in groups.js: the count line ("" until loaded) and the rows in order,
// each { m, shares, lines } with lines the small lines about their training.
export function studentsOverview(groupId, students, shares) {
  const seen = C.group === groupId ? C.seen : null;
  const today = localDay(Date.now());
  const none = { updated_at: new Date().toISOString(), weeks: [] }; // shares, but nothing sent yet
  const list = sortStudents(students.map((m) => {
    const sharing = Boolean(shares?.has(m.id));
    const summary = sharing && seen?.has(m.id) ? studentSummary(seen.get(m.id) ?? none, today) : null;
    return { m, name: m.name, shares: sharing, summary };
  }));
  const trained = list.filter((x) => x.summary?.week > 0).length;
  const off = list.filter((x) => !x.shares).length;
  const line = seen ? `${trained} of ${list.length} trained this week${off ? ` · ${off} not sharing` : ""}` : "";
  const lines = (x) => (hasUnread(x.m.id) ? [...training(x), `<span class="newnote">New note</span>`] : training(x));
  const training = ({ shares: sharing, summary: s }) => {
    if (!sharing) return ["Not sharing"];
    if (!s) return ["Sharing progress"];
    const week = s.week ? `${plural(s.week, "workout")} this week` : "";
    if (!s.last && s.week) return [week];
    const last = lastWorkoutText(s.daysSince);
    return [s.quiet ? `<span class="quiet">${last}</span>` : last, week];
  };
  return { line, list: list.map((x) => ({ m: x.m, shares: x.shares, lines: lines(x) })) };
}

// His own built plans that have something in them: not saved ones, not ones a coach gave him,
// and not a version that belongs to one student.
const assignable = () => (plans?.all() ?? []).filter((p) => !p.by && !p.src && !p.asg && !p.for && !checkPlan(p));

const NO_PLANS = `<p class="empty">You have no plan of your own to assign yet. Build one on the Plan tab.</p>`;
const titleOf = (plan) => plan.title.trim() || "My plan";
const why = (e) => (e?.said ? e.message : errText(e));

// The plan's id on the server, sending it up if it never was. Edits not shared yet (stale) are not
// published by assigning. Two assigns at once share one upload, so there's never a second copy.
const goingUp = new Map();
function onServer(plan) {
  if (plan.pub) return Promise.resolve(plan.pub);
  if (!goingUp.has(plan.id)) goingUp.set(plan.id, sendUp(plan).finally(() => goingUp.delete(plan.id)));
  return goingUp.get(plan.id);
}

// True when the plan a student has is a version made for them.
const adjusted = (student) => {
  const has = C.by.get(student);
  return Boolean(has && plans?.all().some((p) => p.for?.id === student && p.pub === has.plan));
};

// His version of this assigned plan for this student, if it's on this phone: the one they have, or one
// made from theirs that hasn't reached them yet (never sent, or the assigning failed).
function versionFor(student, group, assigned) {
  const own = plans.all().filter((p) => p.for?.id === student && p.for.group === group);
  return own.find((p) => p.pub === assigned) ?? own.find((p) => (!p.pub || p.stale) && p.for.base === assigned) ?? null;
}

// For one member's row in groups.js: the line under the name, the button, and the picker below.
export function coachMember(m, group) {
  const on = coachView(group) && m.id !== me()?.id && plans;
  if (!on) return null;
  const has = C.by.get(m.id);
  const open = C.picking === m.id;
  const list = assignable();
  const off = C.busy ? " disabled" : "";
  const pickRow = (p) => `
    <li class="mrow"><button type="button" class="row" data-act="g-asgpick" data-group="${esc(group.id)}" data-student="${esc(m.id)}" data-plan="${esc(p.id)}"${off}>
      <span class="rtext"><b>${esc(p.title)}</b>${has ? `<small>${p.pub === has.plan ? "They have this now" : "Switch them to this plan"}</small>` : ""}</span>
    </button></li>`;
  const mine = has && adjusted(m.id);
  const adjustRow = has ? `
    <li class="mrow"><button type="button" class="row" data-act="g-adjust" data-group="${esc(group.id)}" data-student="${esc(m.id)}" data-name="${esc(m.name)}"${off}>
      <span class="rtext"><b>${mine ? "Edit" : "Adjust"} ${esc(has.title)} for ${esc(m.name)}</b><small>${mine ? "Only they have this version" : "A version only they get"}</small></span>
    </button></li>` : "";
  const rows = adjustRow + list.map(pickRow).join("");
  return {
    sub: has ? `Plan: ${esc(has.title)}${mine ? " · adjusted" : ""}` : "",
    button: `<button type="button" class="gact" data-act="g-asg" data-student="${esc(m.id)}">${open ? "Cancel" : has ? "Change plan" : "Assign a plan"}</button>`,
    below: !open ? "" : `
      <li class="gpick">
        ${rows ? `<ul class="card rows">${rows}</ul>` : ""}
        ${list.length ? "" : NO_PLANS}
        ${C.busy ? `<p class="foot">${C.busy === "adjust" ? "Opening…" : "Sending…"}</p>` : ""}
        ${C.error ? `<p class="formerr" role="alert">${esc(C.error)}</p>` : ""}
      </li>`,
  };
}

/* ---------- one plan for several students ---------- */

const AT_ONCE = 5;
const studentCount = (n) => `${n} ${n === 1 ? "student" : "students"}`;

// For the Students section in groups.js: the line about what was just assigned, the button, and the
// panel that takes the rows' place while it's open ("" when it isn't).
export function studentsSeveral(group, students) {
  const out = { note: "", button: "", panel: "" };
  if (!coachView(group) || !plans) return out;
  const here = C.group === group.id;
  if (here && C.done) { out.note = `<p class="gnote" role="status">${esc(C.done)}</p>`; C.done = ""; }
  if (students.length >= 2) out.button = `<button type="button" class="ghostbtn gsevopen" data-act="g-sev" data-group="${esc(group.id)}">Assign one plan to several</button>`;
  const s = here ? C.sev : null;
  if (!s) return out;
  const list = assignable();
  s.ids = students.map((m) => m.id);
  s.who = new Set(s.ids.filter((id) => s.who.has(id))); // someone may have left since
  if (!list.some((p) => p.id === s.plan)) s.plan = "";
  const off = s.busy ? " disabled" : "";
  const row = (role, on, attrs, name, small = "") => `
    <li><button type="button" class="row" role="${role}" aria-checked="${on}" ${attrs}${off}>
      <span class="st ${on ? "done" : "later"}" aria-hidden="true">${on ? ctx.TICK : ""}</span>
      <span class="rtext"><b>${esc(name)}</b>${small ? `<small>${esc(small)}</small>` : ""}</span>
    </button></li>`;
  const planLine = (id) => {
    const has = C.by.get(id);
    return has ? `Plan: ${has.title}${adjusted(id) ? " · adjusted" : ""}` : "No plan yet";
  };
  const ready = s.plan && s.who.size;
  out.panel = `
    <div class="gsev">
      <h3 class="pdayname">Plan</h3>
      ${list.length ? `<ul class="card rows" role="radiogroup" aria-label="Plan">${list.map((p) => row("radio", p.id === s.plan, `data-act="g-sevplan" data-plan="${esc(p.id)}"`, titleOf(p))).join("")}</ul>` : NO_PLANS}
      <h3 class="pdayname">Students</h3>
      <ul class="card rows" role="group" aria-label="Students">
        ${row("checkbox", s.who.size > 0 && s.who.size === s.ids.length, `data-act="g-sevwho"`, "Everyone")}
        ${students.map((m) => row("checkbox", s.who.has(m.id), `data-act="g-sevwho" data-student="${esc(m.id)}"`, m.name, planLine(m.id))).join("")}
      </ul>
      <p class="foot">This replaces the plan they have now. Their logs stay.</p>
      <button type="button" class="cta" data-act="g-sevsend"${ready && !s.busy ? "" : " disabled"}>${ready ? `Assign to ${studentCount(s.who.size)}` : "Pick a plan and students"}</button>
      ${s.busy ? `<p class="foot">Sending…</p>` : ""}
      ${s.error ? `<p class="formerr" role="alert">${esc(s.error)}</p>` : ""}
      <button type="button" class="quiet" data-act="g-sevcancel"${off}>Cancel</button>
    </div>`;
  return out;
}

async function sendSeveral() {
  const s = C.sev;
  if (!s || s.busy) return;
  const plan = assignable().find((p) => p.id === s.plan);
  const who = s.ids.filter((id) => s.who.has(id));
  if (!plan || !who.length) return;
  const group = C.group;
  const title = titleOf(plan);
  const failed = new Set();
  let first = null;
  s.busy = true;
  s.error = "";
  redraw();
  try {
    const planId = await onServer(plan);
    for (let i = 0; i < who.length; i += AT_ONCE) {
      await Promise.all(who.slice(i, i + AT_ONCE).map(async (student) => {
        try {
          await rpc("assign_plan", { p_group: group, p_student: student, p_plan: planId });
          if (C.group === group) C.by.set(student, { plan: planId, title });
        } catch (e) {
          failed.add(student);
          first ??= e;
        }
      }));
    }
  } catch (e) { // the plan never got up: nobody has it
    who.forEach((id) => failed.add(id));
    first = e;
  }
  s.busy = false;
  if (C.sev !== s) return; // another group was opened meanwhile: nothing to say there
  if (failed.size) {
    s.who = failed; // only those are left ticked, so Assign tries them again
    // errText() often ends in "Try again." itself; the line says how, so that part is dropped.
    s.error = `${failed.size} of ${who.length} didn't get it: ${why(first).replace(/\.*( Try again)?\.*$/, "")}. Tap Assign to try again.`;
  } else {
    C.sev = null;
    C.done = `${title} assigned to ${studentCount(who.length)}.`;
  }
  redraw();
}

/* ---------- a version of a plan for one student ---------- */

// Opens their version in the builder, making it from the assigned plan the first time.
async function adjust({ group, student, name }) {
  const has = C.by.get(student);
  if (C.busy || !has || C.group !== group) return;
  const open = (id) => {
    C.picking = "";
    ctx.goPlan();
    plans.openEdit(id);
  };
  C.error = "";
  const found = versionFor(student, group, has.plan);
  if (found) { open(found.id); return; }
  C.error = plans.room();
  if (C.error) { redraw(); return; }
  C.busy = "adjust";
  redraw();
  const seq = C.seq;
  try {
    const rows = await rest(`plans?id=eq.${encodeURIComponent(has.plan)}&select=id,title,body`);
    const row = Array.isArray(rows) ? rows[0] : null;
    // Not a fresh copy: the weeks and workouts keep the server's ids, which is how the student's
    // phone knows this is the plan they have, changed. Only the plan's own id is new.
    const plan = row && cleanPlan({ title: row.title, weeks: row.body?.weeks, for: { id: student, name, group, base: has.plan } });
    C.busy = "";
    // Moved on while it loaded: don't pull them over to the Plan tab.
    if (seq !== C.seq || C.picking !== student || (ctx.page && ctx.page() !== "groups")) { redraw(); return; }
    if (!plan || checkPlan(plan)) C.error = "Couldn't open this plan.";
    else if (!plans.add(plan)) C.error = plans.room();
    else { open(plan.id); return; }
  } catch (e) {
    C.busy = "";
    if (seq === C.seq) C.error = why(e);
  }
  redraw();
}

// On the version's own page: send it, or say that it's sent. busy and errFor are plan ids.
const F = { busy: "", error: "", errFor: "" };

export function forBlockHtml(plan) {
  const name = esc(plan.for.name);
  if (plan.pub && !plan.stale) return `<p class="foot">Sent to ${name}. Only they have this version, so changes to your other plans don't reach it.</p>`;
  const missing = checkPlan(plan);
  const busy = F.busy === plan.id;
  return `
    <div class="forblock">
      <button type="button" class="cta" data-act="p-for-send" data-plan="${esc(plan.id)}"${missing || F.busy ? " disabled" : ""}>${busy ? "Sending…" : `Send to ${name}`}</button>
      <p class="foot">${missing ? esc(missing) : "Only they get this version. Their logs stay."}</p>
      ${F.errFor === plan.id && F.error ? `<p class="formerr" role="alert">${esc(F.error)}</p>` : ""}
    </div>`;
}

async function sendFor(id) {
  const plan = plans?.get(id);
  if (!plan?.for || F.busy || checkPlan(plan)) return;
  const { group, id: student } = plan.for;
  const content = (p) => JSON.stringify([p.title, p.weeks]);
  const sent = content(plan);
  F.busy = id;
  F.error = "";
  redraw();
  let planId = "";
  try {
    planId = await sendUp(plan);
    await rpc("assign_plan", { p_group: group, p_student: student, p_plan: planId });
    if (C.group === group) C.by.set(student, { plan: planId, title: titleOf(plan) });
    // Changed while it was on its way: the button comes back.
    const now = plans.get(id);
    if (now && content(now) !== sent) plans.patch(id, { stale: true });
  } catch (e) {
    if (planId) plans.patch(id, { stale: true }); // it's up but not theirs yet: keep the button
    F.error = why(e);
    F.errFor = id;
  }
  F.busy = "";
  redraw();
}

// True when the tap was one of ours. Errors are shown under the picker, not thrown.
export async function coachGroupClick(act, btn) {
  if (act === "g-asg") {
    const id = btn.dataset.student;
    C.picking = C.picking === id ? "" : id;
    C.error = "";
    redraw();
  } else if (act === "g-asgpick") {
    if (C.busy) return;
    const plan = plans?.get(btn.dataset.plan);
    if (!plan) return;
    const { group, student } = btn.dataset;
    C.busy = plan.id;
    C.error = "";
    redraw();
    try {
      // His copy on the server is what the student reads.
      const planId = await onServer(plan);
      await rpc("assign_plan", { p_group: group, p_student: student, p_plan: planId });
      if (C.group === group) {
        C.by.set(student, { plan: planId, title: titleOf(plan) });
        C.picking = "";
      }
    } catch (e) {
      if (C.group === group) C.error = why(e);
    }
    C.busy = "";
    redraw();
  } else if (act === "g-adjust") {
    await adjust(btn.dataset);
  } else if (act === "g-sev") {
    if (C.group !== btn.dataset.group) return;
    C.sev = { plan: "", who: new Set(), ids: [], busy: false, error: "" };
    C.picking = "";
    C.done = "";
    redraw();
  } else if (act === "g-sevsend") {
    await sendSeveral();
  } else if (C.sev && !C.sev.busy) {
    const s = C.sev;
    const id = btn.dataset.student;
    if (act === "g-sevcancel") C.sev = null;
    else if (act === "g-sevplan") s.plan = btn.dataset.plan;
    else if (act !== "g-sevwho") return;
    else if (!id) s.who = new Set(s.who.size === s.ids.length ? [] : s.ids); // "Everyone"
    else if (s.who.has(id)) s.who.delete(id);
    else s.who.add(id);
    s.error = "";
    redraw();
  }
}

/* ---------- the student's side: Plan tab ---------- */

// null until asked. rows: his assignments as cleanAssignment() reads them.
const S = { rows: null, asked: 0, warn: "" };
const THROTTLE_MS = 30000;
const RETRY_MS = 30000; // after a failed fetch
let askedFor = ""; // whose assignments these are

// Asked when the Plan tab draws, at most every 30 s. Draws again only if something changed.
export function refreshAssignments(force = false) {
  const u = me();
  if (!u) { S.rows = null; askedFor = ""; return; }
  if (askedFor !== u.id) { S.rows = null; S.asked = 0; askedFor = u.id; }
  if (!force && Date.now() - S.asked < THROTTLE_MS) return;
  S.asked = Date.now();
  const q = `assignments?select=id,group_id,updated_at,coach:profiles!assignments_coach_fkey(id,name),plan:plans(id,title,summary,body,updated_at)&student=eq.${u.id}`;
  rest(q).then((rows) => {
    const next = (Array.isArray(rows) ? rows : []).map(cleanAssignment).filter(Boolean);
    const changed = JSON.stringify(next) !== JSON.stringify(S.rows);
    S.rows = next;
    if (changed) redraw();
    relink();
  }).catch(() => { S.asked = Date.now() - THROTTLE_MS + RETRY_MS; /* no signal: try again in 30 s, not on every draw */ });
}

// Which plan on their phone each assignment is about (coach-logic.js).
const matches = () => matchAssignments(plans?.all(), S.rows);

// The coach assigned the same plan again under a new assignment row: point their copy at it.
function relink() {
  for (const a of S.rows ?? []) {
    const m = matches().get(a.id);
    const p = m?.kind === "same" ? plans.get(m.plan) : null;
    if (p && p.asg.id !== a.id) plans.patch(p.id, { asg: { ...p.asg, id: a.id } });
  }
}

// The assignment a saved plan follows, and whether it's another version of it: { row, kind } or null.
function rowFor(planId) {
  const plan = plans?.get(planId);
  if (!plan?.asg) return null;
  const match = matches();
  const rows = (S.rows ?? []).filter((a) => match.get(a.id)?.plan === planId);
  const row = rows.find((a) => a.id === plan.asg.id) ?? rows[0];
  return row ? { row, kind: match.get(row.id).kind } : null;
}

// The line under a plan in the list, or "" if the coach hasn't changed it.
export const updateReady = (plan) => {
  const f = plan?.asg ? rowFor(plan.id) : null;
  return Boolean(f && (f.kind === "version" || needsUpdate(plan, f.row)));
};

// <li> rows for the top of "Your plans": assignments not on his phone yet.
export function incomingHtml() {
  if (!me() || !plans) return "";
  const warn = S.warn;
  S.warn = "";
  const match = matches();
  const rows = (S.rows ?? []).filter((a) => !match.has(a.id)).map((a) => `
    <li class="mrow">
      <span class="rtext"><b>${esc(a.plan.title)}</b><small>From your coach · ${esc(a.coach.name)}</small></span>
      <button type="button" class="gact" data-act="p-asg-dismiss" data-id="${esc(a.id)}">Dismiss</button>
      <button type="button" class="ghostbtn" data-act="p-asg-use" data-id="${esc(a.id)}">Use this plan</button>
    </li>`).join("");
  return (warn ? `<li><p class="formerr" role="alert">${esc(warn)}</p></li>` : "") + rows;
}

// On a plan's page: the coach's name, and the update button when he has changed it.
export function assignedBlockHtml(plan) {
  if (!plan?.asg) return "";
  const up = updateReady(plan);
  return up ? `
    <p class="foot">${esc(plan.asg.coach)} changed this plan. Your logs stay.</p>
    <button type="button" class="cta" data-act="p-asg-update" data-plan="${esc(plan.id)}">Update plan</button>`
    : `<p class="foot">From your coach, ${esc(plan.asg.coach)}. To share a version of your own, duplicate it first.</p>`;
}

// For planpages.js: the room to add (the hard cap is its own), and what happened is shown in the list.
export async function coachClick(act, btn) {
  if (act === "p-for-send") { await sendFor(btn.dataset.plan); return; }
  const a = (S.rows ?? []).find((r) => r.id === btn.dataset.id);
  if (act === "p-asg-use") {
    if (!a || !plans) return;
    const plan = assignedPlan(a);
    if (!plan) { S.warn = "This plan has no workouts in it yet."; redraw(); return; }
    if (!plans.add(plan)) { S.warn = "You have 100 plans, the most the app keeps. Delete one first."; redraw(); return; }
    if (!ctx.usePlan?.(plan.id)) S.warn = "This plan can't be used yet.";
    redraw();
    ctx.toTop?.();
  } else if (act === "p-asg-dismiss") {
    if (!a || !ctx.armed?.(btn, "Tap again to dismiss")) return;
    btn.disabled = true;
    try {
      await rest(`assignments?id=eq.${a.id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      S.rows = S.rows.filter((r) => r.id !== a.id);
    } catch (e) {
      btn.disabled = false;
      S.warn = errText(e);
    }
    redraw();
  } else if (act === "p-asg-update") {
    const local = plans?.get(btn.dataset.plan);
    const row = local && rowFor(local.id)?.row;
    const incoming = row && assignedPlan(row);
    if (!incoming) return;
    const merged = mergePlan(local, incoming);
    merged.asg.id = row.id; // a version can come under another assignment row
    plans.replace(local.id, merged); // same plan id, so it stays current if it was
    redraw();
  }
}

/* ---------- the student's progress, shared with his coach ---------- */

// Whether he shares with any coach is kept on this phone, so the app can send on open before Groups loads.
const SHARE_KEY = "pathletics.sharing";
const SENT_KEY = "pathletics.progressSent";
const OPEN_GAP_MS = 10 * 60 * 1000;
const SEND_DELAY_MS = 5000;
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not remembered */ } };

let sharingOn = read(SHARE_KEY) === "1";
let sendTimer = null;
let lastJson = ""; // what the server has, so a change that isn't one sends nothing
let sending = false;
let dirty = false; // a send was asked for while one was running

export const isSharing = () => sharingOn;
export function setSharing(on) {
  sharingOn = Boolean(on);
  write(SHARE_KEY, sharingOn ? "1" : null);
  if (!sharingOn) { clearTimeout(sendTimer); sendTimer = null; lastJson = ""; dirty = false; }
}

// Sends his progress now. Failures are silent: the next change or app open tries again.
export async function sendProgress(force = false) {
  const u = me();
  if (!u || !sharingOn) return;
  if (sending) { dirty = true; return; }
  const snap = ctx.snapshot?.();
  if (!snap) return;
  const json = JSON.stringify(snap);
  if (!force && json === lastJson) return;
  sending = true;
  try {
    await rpc("save_progress", { p_body: snap }); // the server saves it only while he still shares
    lastJson = json;
    write(SENT_KEY, String(Date.now()));
  } catch { /* try again next time */ }
  sending = false;
  if (dirty) { dirty = false; if (sharingOn && me()) await sendProgress(); }
}

// After a workout is saved, finished or deleted: sent once he has stopped for 5 s.
export function progressChanged() {
  if (!sharingOn || !me()) return;
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => sendProgress(), SEND_DELAY_MS);
}

// When the app opens: at most once every 10 minutes.
export function progressOnOpen() {
  if (!sharingOn || !me()) return;
  if (Date.now() - (Number(read(SENT_KEY)) || 0) < OPEN_GAP_MS) return;
  sendProgress();
}

/* ---------- the coach's side: one student's page ---------- */

// snap: null while asked, false when nothing is shared, else what cleanProgress() gave.
const St = { id: "", snap: null, at: 0, error: "", seq: 0 };

export async function studentLoad(id) {
  const n = ++St.seq;
  Object.assign(St, { id, snap: null, at: 0, error: "" });
  const notes = loadStudentNotes(id); // on its own: draws again when they arrive
  try {
    const rows = await rest(`progress?select=body,updated_at&user_id=eq.${encodeURIComponent(id)}`);
    if (n !== St.seq) return;
    const snap = Array.isArray(rows) && rows[0] ? cleanProgress(rows[0].body) : null;
    St.snap = snap || false;
    St.at = Date.parse(rows?.[0]?.updated_at) || 0;
  } catch (e) {
    if (n !== St.seq) return;
    St.snap = false;
    St.error = e?.said ? e.message : errText(e);
  }
  redraw();
  return notes; // true once both are here
}

const dayText = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
const agoText = (ago) => (ago === 0 ? "This week" : `${ago}w ago`);

// The body of the student's page (groups.js draws the back button and the heading).
// "1 set", "3 sets".
const plural = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;

// `name` is the student's and `group` where the coach writes to them.
export function studentHtml(name, group) {
  if (St.snap == null) return `<p class="empty">Loading…</p>`;
  const sets = (w) => w.items.reduce((n, it) => n + it.sets.length, 0);
  // One workout with its feedback. Without `items` it's a thread whose workout isn't shared (any more).
  const drawn = new Set();
  const workout = (w) => {
    const key = threadKey(w.date, w.day);
    const t = drawn.has(key) ? null : coachThread(St.id, name, group, w.date, w.day); // two alike share one thread
    drawn.add(key);
    return `
    <li><details class="wkout"${t?.open ? " open" : ""}>
      <summary><span class="rtext"><b>${esc(w.day)}</b><small>${esc(dayText(w.date))}${w.items ? ` · ${plural(sets(w), "set")}` : ""}</small>${t?.fresh ? `<small class="newnote">New note</small>` : ""}</span></summary>
      ${w.items ? `<ul class="wkitems">${w.items.map((it) => `<li><b>${esc(it.name)}</b><small>${it.sets.map((x) => esc(fmtSet(x, it.unit))).join(" · ")}</small></li>`).join("")}</ul>` : ""}
      ${t?.box ?? ""}
    </details></li>`;
  };
  const others = (shown) => otherThreads(St.id, new Set(shown.map((w) => threadKey(w.date, w.day))));
  if (!St.snap) {
    const loose = others([]);
    return `<p class="empty">${esc(St.error || "Nothing shared yet.")}</p>
    ${loose.length ? `<h2 class="sect">Workouts</h2><ul class="card rows">${loose.map(workout).join("")}</ul>` : ""}`;
  }
  const { workouts, records } = St.snap;
  const all = [...workouts, ...others(workouts)];
  // The weeks were counted on the day their phone sent them: move them to count from today.
  const sent = St.at ? localDay(St.at) : "";
  const weeks = shiftWeeks(St.snap.weeks, sent, localDay(Date.now()));
  const stale = weeks.some((w, i) => w.ago !== St.snap.weeks[i].ago);
  const list = [...weeks].sort((a, b) => b.ago - a.ago);
  const top = Math.max(1, ...list.map((w) => w.sets));
  const week = (w) => `
    <li class="mrow wkrow">
      <span class="wklab">${agoText(w.ago)}</span>
      <span class="wktrack" aria-hidden="true"><i style="width:${Math.round((w.sets / top) * 100)}%"></i></span>
      <span class="wknum">${plural(w.workouts, "workout")} · ${plural(w.sets, "set")}</span>
    </li>`;
  const rec = (r) => `<li class="mrow"><span class="rtext"><b>${esc(r.name)}</b></span><span class="val">${esc(fmtSet({ v: r.best, kg: r.kg }, r.unit))}</span></li>`;
  return `
    ${St.at ? `<p class="foot">Updated ${esc(timeAgo(St.at, Date.now()))}</p>` : ""}
    <h2 class="sect">${stale ? "Weekly totals" : `Last ${list.length} weeks`}</h2>
    ${list.length ? `<ul class="card rows">${list.map(week).join("")}</ul>` : `<p class="empty">No weeks yet.</p>`}
    <h2 class="sect">Workouts</h2>
    ${all.length ? `<ul class="card rows">${all.map(workout).join("")}</ul>` : `<p class="empty">No saved workouts yet.</p>`}
    <h2 class="sect">Records</h2>
    ${records.length ? `<ul class="card rows">${records.map(rec).join("")}</ul>` : `<p class="empty">No records yet.</p>`}`;
}
