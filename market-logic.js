// Shared plans (Keli, 18 Nov): the pure parts, tested in tests/market-logic.test.mjs.
// What a plan looks like when it goes up to the server, and how whatever comes back down is cut to
// what the app can draw, like share-logic.js does for posts. A file of its own (see picture.js).

import { cleanPlan, cleanItem, planSummary, checkPlan, LIMITS, KINDS, MAX_GOALS, cleanKind, cleanGoals } from "./plans.js";

export { KINDS, MAX_GOALS, cleanKind, cleanGoals };

// The server takes a plan's body up to 60000 bytes; a little room is kept for how it stores it.
export const BODY_MAX = 58000;
export const TITLE_MAX = 60;
export const SUMMARY_MAX = 140;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const line = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

// One of his plans as the row that goes up: { title, summary, body }. Only what's needed to draw
// and use it: week and workout ids (random, so a copy can be matched up on update), no empty workouts, nothing about where it came from.
// Returns { row } or { error: "empty" | "big" }.
export function planUpload(plan, tags) {
  if (!plan || checkPlan(plan)) return { error: "empty" };
  const weeks = plan.weeks.map((w) => ({
    id: w.id,
    title: line(w.title, LIMITS.title) || "Week",
    days: w.days.map((d) => ({
      id: d.id,
      title: line(d.title, LIMITS.title) || "Workout",
      items: d.items.map(cleanItem).filter(Boolean),
    })).filter((d) => d.items.length),
  })).filter((w) => w.days.length);
  const body = { weeks };
  if (bytes(body) > BODY_MAX) return { error: "big" };
  const t = tags ?? plan.tags ?? {};
  return { row: { title: line(plan.title, LIMITS.title) || "My plan", summary: planSummary(plan).slice(0, SUMMARY_MAX), kind: cleanKind(t.kind), goals: cleanGoals(t.goals), body } };
}

export const uploadError = (code) => ({
  empty: "Add a workout with at least one exercise first.",
  big: "This plan is too big to share. Shorten some notes, or split it in two.",
}[code] || "Couldn't share this plan.");

// A row of the marketplace list, or the head of a plan's page:
// { id, title, summary, listed, kind, goals, at, updatedAt, author: { id, name } | null }
export function cleanShared(raw) {
  if (!isObj(raw) || !UUID.test(raw.id)) return null;
  const at = Date.parse(raw.created_at);
  const up = Date.parse(raw.updated_at);
  const a = raw.author;
  return {
    id: raw.id,
    title: line(raw.title, TITLE_MAX) || "Plan",
    summary: line(raw.summary, SUMMARY_MAX),
    listed: raw.listed === true,
    kind: cleanKind(raw.kind),
    goals: cleanGoals(raw.goals),
    at: Number.isFinite(at) ? at : 0,
    updatedAt: Number.isFinite(up) ? up : 0,
    author: isObj(a) && UUID.test(a.id) ? { id: a.id, name: line(a.name, LIMITS.name) || "Member" } : null,
  };
}

// Someone's shared plan as one of his own: new ids, their name on it, and where it came from.
// Null when there's no workout in it he could do.
export function sharedPlan(raw) {
  const head = cleanShared(raw);
  if (!head || !isObj(raw.body)) return null;
  const plan = cleanPlan({ title: head.title, weeks: raw.body.weeks, by: head.author?.name, src: head.id }, { fresh: true, adopt: true });
  if (!plan || checkPlan(plan)) return null;
  return plan;
}

// What he typed in the search box, made safe to put in the address of the request: letters,
// numbers and spaces only (anything else has a meaning there), at most 40 characters.
export const searchTerm = (q) => String(q ?? "").replace(/[^\p{L}\p{N} '-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);

/* ---------- type and goals ---------- */

const g = (key, label, ...words) => ({ key, label, words });
export const GOALS = [
  g("first pull-up", "First pull-up", "first pullup", "first pull up", "first chin up", "first chinup", "pull up", "pullup", "pull ups", "pullups", "chin up", "chinup", "chin ups"),
  g("more pull-ups", "More pull-ups", "pull up", "pullup", "pull ups", "pullups", "chin up", "chinup", "chin ups", "chinups", "more pullups", "weighted pull up"),
  g("muscle-up", "Muscle-up", "muscle up", "muscleup", "muscle ups", "mu", "bar muscle up", "ring muscle up"),
  g("handstand", "Handstand", "handstands", "hspu", "handstand push up", "hs push up", "headstand"),
  g("front lever", "Front lever", "frontlever", "front levers"),
  g("planche", "Planche", "planche lean", "tuck planche", "planches"),
  g("pistol squat", "Pistol squat", "pistol", "pistols", "single leg squat"),
  g("bigger bench", "Bigger bench", "bench", "bench press", "benchpress", "chest press", "heavier bench"),
  g("bigger squat", "Bigger squat", "squat", "squats", "back squat", "heavier squat"),
  g("bigger deadlift", "Bigger deadlift", "deadlift", "deadlifts", "dead lift", "heavier deadlift"),
  g("build muscle", "Build muscle", "muscle gain", "hypertrophy", "bulk", "bulking", "gain muscle", "build muscles"),
  g("lose fat", "Lose fat", "weight loss", "lose weight", "fat loss", "cut", "cutting", "slim down", "lean", "burn fat"),
  g("get stronger", "Get stronger", "strength", "stronger", "strong", "gain strength"),
  g("run 5k", "Run 5k", "5k", "5 k", "5km", "5 km", "5000m", "parkrun", "couch to 5k", "c25k"),
  g("run 10k", "Run 10k", "10k", "10 k", "10km", "10 km", "10000m"),
  g("half marathon", "Half marathon", "half", "half marathons", "21k", "21 k", "21km", "13.1"),
  g("marathon", "Marathon", "marathons", "42k", "42 k", "42km", "26.2"),
  g("mobility", "Mobility", "flexibility", "stretching", "stretch", "splits", "mobility work"),
  g("beginner", "Beginner", "beginners", "newbie", "starter", "starting out", "first time", "new to training", "novice"),
];

export const goalLabel = (key) => GOALS.find((x) => x.key === key)?.label ?? key;
export const kindLabel = (key) => KINDS.find((x) => x.key === key)?.label ?? "Other";

const STOP = new Set("i want to do a an the my me get got is it of for in on at and or with some be can how from this that will would like need into more plan plans workout workouts program programs routine train training".split(" "));
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every wording of every goal, longest first, each with the goals it stands for ("pull up" is two).
const TERMS = (() => {
  const m = new Map();
  for (const goal of GOALS) {
    for (const t of new Set([goal.label, goal.key, ...goal.words].map(norm))) {
      if (!m.has(t)) m.set(t, []);
      m.get(t).push(goal.key);
    }
  }
  return [...m].map(([t, keys]) => ({ t, keys, re: new RegExp(`(?<=\\s)${esc(t)}s?(?=\\s)`, "g") })).sort((a, b) => b.t.length - a.t.length);
})();

// What he typed -> { goals: [keys], words: [leftover meaningful words] }.
// A goal matches when its label, key or an alias appears as whole words (a plural s is fine). Longer
// wordings go first and use up their words, so "half marathon" isn't also "marathon".
export function goalsFromText(text) {
  let rest = ` ${norm(String(text ?? "").slice(0, 80))} `;
  const goals = [];
  for (const { keys, re } of TERMS) {
    re.lastIndex = 0;
    if (!re.test(rest)) continue;
    rest = rest.replace(re, " ");
    for (const k of keys) if (!goals.includes(k)) goals.push(k);
  }
  const words = [...new Set(rest.split(" ").map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 4);
  return { goals, words };
}

// The one goal a typed "Other goal" means (the longest wording that matches), or null.
export const bestGoal = (text) => goalsFromText(text).goals[0] ?? null;

// The `or=` part of the marketplace request for what he typed, or "" when there is nothing to search for.
// Takes the raw text (searchTerm would turn "13.1" into "13 1"). Leftover words are also looked for
// among the goals, for goals an author typed himself. Text that leaves nothing to look for (other
// alphabets, say) is looked for in titles as it is.
export function searchFilter(text) {
  const { goals, words } = goalsFromText(text);
  const parts = [];
  const keys = [...goals, ...words];
  if (keys.length) parts.push(`goals.ov.{${keys.map((k) => `"${k}"`).join(",")}}`);
  for (const w of words) parts.push(`title.ilike.*${w}*`, `summary.ilike.*${w}*`);
  if (!parts.length) {
    const t = searchTerm(text);
    if (t.length >= 2 && !t.split(" ").every((w) => STOP.has(w.toLowerCase()))) parts.push(`title.ilike."*${t}*"`);
  }
  return parts.length ? `or=${encodeURIComponent(`(${parts.join(",")})`)}` : "";
}
