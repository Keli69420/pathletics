import { test } from "node:test";
import assert from "node:assert/strict";
import { planUpload, uploadError, cleanShared, sharedPlan, searchTerm, BODY_MAX, KINDS, GOALS, cleanKind, cleanGoals, goalsFromText, searchFilter, bestGoal } from "../market-logic.js";
import { newPlan, addItem, addDay, setItemField, cleanPlan, cleanPlans, copyPlan, toProgramPlan, sessionsOfAny, LIMITS } from "../plans.js";
import { cleanPost, refusal } from "../share-logic.js";

const ID = "5396e118-b43e-405d-a9b1-40a9dc01360a";
const ID2 = "177696e8-8be0-47ef-8a5c-8fa3e0192aa7";

function sample() {
  const p = newPlan();
  p.title = "  Gym basics ";
  const d = p.weeks[0].days[0];
  addItem(p, d.id); setItemField(p, d.id, 0, "name", "Squat"); setItemField(p, d.id, 0, "note", "deep");
  addItem(p, d.id); // left without a name
  addDay(p, p.weeks[0].id); // left empty
  return p;
}

test("a plan goes up with what's needed to use it, and nothing from this phone", () => {
  const p = sample();
  p.by = "Ann"; p.src = ID; p.pub = ID2;
  const { row } = planUpload(p);
  assert.deepEqual(row, {
    title: "Gym basics",
    summary: "1 week · 1 workout",
    kind: "other",
    goals: [],
    body: { weeks: [{ id: p.weeks[0].id, title: "Week 1", days: [{ id: p.weeks[0].days[0].id, title: "Workout 1", items: [{ name: "Squat", sets: 3, amount: 8, unit: "reps", note: "deep" }] }] }] },
  });
  const text = JSON.stringify(row);
  for (const secret of [p.id, ID, ID2, "Ann"]) assert.ok(!text.includes(secret), `${secret} went up`);
});

test("planUpload includes each week's and workout's local id", () => {
  const p = sample();
  const { row } = planUpload(p);
  assert.equal(row.body.weeks[0].id, p.weeks[0].id);
  assert.equal(row.body.weeks[0].days[0].id, p.weeks[0].days[0].id);
});

test("sharedPlan records each part's source id as from, with new ids", () => {
  const p = sample();
  const { row } = planUpload(p);
  const mine = sharedPlan({ id: ID, ...row, author: { id: ID2, name: "Ann" } });
  assert.equal(mine.weeks[0].from, p.weeks[0].id);
  assert.equal(mine.weeks[0].days[0].from, p.weeks[0].days[0].id);
  assert.notEqual(mine.weeks[0].id, p.weeks[0].id);
  const bad = sharedPlan({ id: ID, title: "x", body: { weeks: [{ id: "NOT valid!", days: [{ id: "x", items: [{ name: "Dip" }] }] }] } });
  assert.equal(bad.weeks[0].from, undefined);
  assert.equal(bad.weeks[0].days[0].from, undefined);
});

test("an empty plan or a huge one doesn't go up, and says why", () => {
  assert.deepEqual(planUpload(newPlan()), { error: "empty" });
  assert.deepEqual(planUpload(null), { error: "empty" });
  const big = newPlan();
  big.weeks = Array.from({ length: LIMITS.weeks }, (_, w) => ({ id: `w${w}aaaaa`, title: `Week ${w}`, days: Array.from({ length: LIMITS.days }, (_, d) => ({
    id: `d${w}x${d}aaa`, title: "Workout", items: Array.from({ length: LIMITS.items }, (_, i) => ({ name: `Exercise ${i} ${"x".repeat(28)}`, sets: 3, amount: 8, unit: "reps", note: "n".repeat(80) })),
  })) }));
  assert.deepEqual(planUpload(big), { error: "big" });
  assert.match(uploadError("big"), /too big/);
  assert.match(uploadError("empty"), /at least one exercise/);
  assert.ok(BODY_MAX < 60000, "under what the server takes");
});

test("a marketplace row is read field by field", () => {
  const r = cleanShared({ id: ID, title: "  Push\u0007Pull  ", summary: 5, listed: true, created_at: "2026-11-18T10:00:00Z", updated_at: "nope",
    author: { id: ID2, name: " Ann " }, body: { weeks: [] }, sneaky: "<script>" });
  assert.deepEqual(r, { id: ID, title: "Push Pull", summary: "", listed: true, kind: "other", goals: [], at: Date.parse("2026-11-18T10:00:00Z"), updatedAt: 0, author: { id: ID2, name: "Ann" } });
  assert.equal(cleanShared({ id: "x" }), null);
  assert.equal(cleanShared(null), null);
  assert.equal(cleanShared({ id: ID, author: null }).author, null);
  assert.equal(cleanShared({ id: ID, listed: "yes" }).listed, false);
});

test("someone's plan becomes one of his own, with their name and new ids", () => {
  const { row } = planUpload(sample());
  const mine = sharedPlan({ id: ID, ...row, author: { id: ID2, name: "Ann" }, created_at: "2026-11-18T10:00:00Z" });
  assert.equal(mine.title, "Gym basics");
  assert.equal(mine.by, "Ann");
  assert.equal(mine.src, ID);
  assert.equal(mine.pub, undefined, "a saved copy isn't shared by him");
  assert.match(mine.id, /^u[a-z0-9]{8}$/);
  assert.deepEqual(sessionsOfAny(toProgramPlan(mine)).map((s) => s.day), ["Workout 1"]);
  assert.equal(sharedPlan({ id: ID, title: "x", body: { weeks: [] } }), null, "nothing to do in it");
  assert.equal(sharedPlan({ id: ID, title: "x", body: "weeks" }), null);
  const odd = sharedPlan({ id: ID, title: "<b>x</b>", body: { weeks: [{ title: 7, days: [{ items: [{ name: "Dips", sets: 500, amount: "9", unit: "kg" }, { name: "" }] }] }] } });
  assert.deepEqual(odd.weeks[0].days[0].items, [{ name: "Dips", sets: 3, amount: null, unit: "reps", note: "" }]);
});

test("his own plan remembers its shared copy; a copy of it starts unshared", () => {
  const p = sample();
  Object.assign(p, { pub: ID, listed: true, stale: true });
  const back = cleanPlans(JSON.parse(JSON.stringify({ plans: [p] }))).plans[0];
  assert.equal(back.pub, ID);
  assert.equal(back.listed, true);
  assert.equal(back.stale, true);
  const copy = copyPlan(p, { title: "copy" });
  assert.equal(copy.pub, undefined);
  assert.equal(copy.listed, undefined);
  assert.equal(cleanPlan({ ...p, pub: "nope", listed: true }).listed, undefined, "no shared copy, no flags");
});

test("a search is cut down to words", () => {
  assert.equal(searchTerm("  push   pull "), "push pull");
  assert.equal(searchTerm("a*b,c(d).e%f"), "a b c d e f");
  assert.equal(searchTerm("Kraft-Übung's"), "Kraft-Übung's");
  assert.equal(searchTerm("x".repeat(99)).length, 40);
  assert.equal(searchTerm(null), "");
});

test("a plan in a post: needs its plan, and reads like the other posts", () => {
  const raw = { id: ID, kind: "plan", audience: "group", group_id: ID2, plan_id: ID2, caption: "try this", created_at: "2026-11-18T10:00:00Z",
    snapshot: { title: "Gym basics", summary: "1 week · 1 workout", extra: 1 }, author: { id: ID2, name: "Ann" } };
  const p = cleanPost(raw);
  assert.equal(p.kind, "plan");
  assert.equal(p.planId, ID2);
  assert.deepEqual(p.snap, { title: "Gym basics", summary: "1 week · 1 workout" });
  assert.equal(cleanPost({ ...raw, plan_id: null }), null);
  assert.equal(cleanPost({ ...raw, kind: "activity" }).planId, null);
  assert.match(refusal({ message: "too many plans" }), /as many plans as your account allows/);
  assert.match(refusal({ message: "too many plans today" }), /tomorrow/);
});

test("kinds and goals: the lists are well formed", () => {
  assert.equal(KINDS.length, 8);
  assert.equal(KINDS.at(-1).key, "other");
  for (const g of GOALS) assert.match(g.key, /^[a-z0-9 -]{1,30}$/, g.key);
  assert.equal(new Set(GOALS.map((g) => g.key)).size, GOALS.length);
});

test("cleanKind falls back to other; cleanGoals tidies, dedupes and caps", () => {
  assert.equal(cleanKind("running"), "running");
  for (const bad of ["Running", "", null, 5, "yoga"]) assert.equal(cleanKind(bad), "other");
  assert.deepEqual(cleanGoals([" Muscle-Up ", "muscle-up", "Run 5K!", "", 4, null, "a".repeat(40)]), ["muscle-up", "run 5k", "a".repeat(30)]);
  assert.equal(cleanGoals(Array.from({ length: 12 }, (_, i) => `goal ${i}`)).length, 8);
  assert.deepEqual(cleanGoals("nope"), []);
});

test("goalsFromText finds goals by name or alias and keeps the other words", () => {
  assert.deepEqual(goalsFromText("I want to do a muscle up"), { goals: ["muscle-up"], words: [] });
  assert.deepEqual(goalsFromText("MuscleUp").goals, ["muscle-up"]);
  assert.deepEqual(goalsFromText("weight loss with kettlebell"), { goals: ["lose fat"], words: ["kettlebell"] });
  assert.ok(goalsFromText("bench press").goals.includes("bigger bench"));
  assert.ok(goalsFromText("hypertrophy").goals.includes("build muscle"));
  assert.ok(goalsFromText("5 k for beginners").goals.includes("run 5k"));
  assert.ok(goalsFromText("5 k for beginners").goals.includes("beginner"));
  assert.ok(goalsFromText("Pull ups").goals.includes("more pull-ups"));
  assert.ok(goalsFromText("chin-up").goals.includes("first pull-up"));
  assert.ok(goalsFromText("marathon").goals.includes("marathon"));
  assert.ok(!goalsFromText("marathon").goals.includes("run 5k"));
  assert.deepEqual(goalsFromText("I want to get the"), { goals: [], words: [] });
  assert.deepEqual(goalsFromText("  "), { goals: [], words: [] });
});

test("searchFilter builds an encoded or= for goals and words, or nothing", () => {
  assert.equal(searchFilter(""), "");
  assert.equal(searchFilter("a to the"), "");
  const f = searchFilter("muscle-up kettlebell");
  assert.ok(f.startsWith("or=("));
  assert.equal(decodeURIComponent(f.slice(3)), '(goals.ov.{"muscle-up","kettlebell"},title.ilike.*kettlebell*,summary.ilike.*kettlebell*)');
  assert.ok(!/[ ",{}]/.test(f));
});

test("review fixes: longest wording wins, dotted aliases, other alphabets, running", () => {
  assert.deepEqual(goalsFromText("half marathon").goals, ["half marathon"]);
  assert.deepEqual(goalsFromText("13.1 plan").goals, ["half marathon"]);
  assert.ok(searchFilter("26.2").includes(encodeURIComponent('"marathon"')));
  assert.ok(goalsFromText("pull up").goals.includes("first pull-up") && goalsFromText("pull up").goals.includes("more pull-ups"));
  assert.equal(bestGoal("half marathon"), "half marathon");
  assert.equal(bestGoal("kettlebell"), null);
  assert.equal(decodeURIComponent(searchFilter("Жим").slice(3)), '(title.ilike."*Жим*")');
  assert.ok(searchFilter("running").includes("running"));
  assert.equal(searchFilter("a to the"), "");
});

test("planUpload sends the type and goals: given, else the plan's own, else other", () => {
  const p = sample();
  assert.deepEqual([planUpload(p).row.kind, planUpload(p).row.goals], ["other", []]);
  p.tags = { kind: "running", goals: ["marathon"] };
  assert.deepEqual([planUpload(p).row.kind, planUpload(p).row.goals], ["running", ["marathon"]]);
  const r = planUpload(p, { kind: "bogus", goals: ["Muscle-Up", "x!"] }).row;
  assert.deepEqual([r.kind, r.goals], ["other", ["muscle-up", "x"]]);
});

test("cleanShared returns a clean type and goals", () => {
  const raw = { id: ID, title: "T", created_at: "2026-11-01T00:00:00Z", kind: "crossfit", goals: ["marathon", "BAD!", 3] };
  const r = cleanShared(raw);
  assert.equal(r.kind, "crossfit");
  assert.deepEqual(r.goals, ["marathon", "bad"]);
  const old = cleanShared({ id: ID, title: "T" });
  assert.deepEqual([old.kind, old.goals], ["other", []]);
});

test("a plan keeps its tags on his phone, but a copy starts without them", () => {
  const p = sample();
  p.tags = { kind: "Nope", goals: ["Planche", "planche"] };
  assert.deepEqual(cleanPlan(p).tags, { kind: "other", goals: ["planche"] });
  assert.equal(cleanPlan(p, { fresh: true }).tags, undefined);
  assert.equal(cleanPlan(sample()).tags, undefined);
});
