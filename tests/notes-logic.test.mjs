import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanNotes, cleanBody, threadKey, byThread, unread, addSeen, newestNote } from "../notes-logic.js";
import { progressSnapshot, cleanProgress } from "../coach-logic.js";
import { refusal } from "../share-logic.js";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S = id(1);
const C = id(2);
const row = (n, more = {}) => ({ id: id(n), student: S, coach: C, author: C, date: "2026-12-20", day: "Pull", body: "Good", created_at: "2026-12-21T10:00:00Z", by: { id: C, name: "Sam" }, ...more });

test("cleanNotes keeps valid rows and drops junk", () => {
  const [n] = cleanNotes([row(3, { body: " a\r\nb\u0007 ", day: "  Pull \n day " })]);
  assert.equal(n.body, "a\nb");
  assert.equal(n.day, "Pull day");
  assert.equal(n.name, "Sam");
  const bad = [null, 4, row(3, { id: "x" }), row(3, { author: id(9) }), row(3, { body: "  " }), row(3, { body: 5 }),
    row(3, { date: "today" }), row(3, { day: null }), row(3, { created_at: "no" })];
  assert.deepEqual(cleanNotes(bad), []);
  assert.deepEqual(cleanNotes({ message: "error" }), []);
  assert.equal(cleanNotes([row(3, { by: null })])[0].name, "Coach");
  assert.equal(cleanBody("x".repeat(600)).length, 500);
  assert.equal(cleanBody("a\tb"), "a b"); // the server refuses a tab
});

test("threadKey matches the shared progress on both phones", () => {
  for (const day of ["Pull", " Pull\t day ", "", "a".repeat(39) + " tail", undefined]) {
    const snap = progressSnapshot(
      [{ key: "k", day, items: [{ key: "i", name: "Pull-up", unit: "reps", sets: [{}] }] }],
      { k: { date: "2026-12-20", done: true, vals: { i: [5] } } }, "2026-12-27");
    const coachDay = cleanProgress(snap).workouts[0].day;
    assert.equal(threadKey("2026-12-20", coachDay), threadKey("2026-12-20", day));
  }
  assert.equal(threadKey("2026-12-20", ""), "2026-12-20|Workout");
});

test("byThread groups by date and day, oldest first", () => {
  const notes = cleanNotes([row(5, { created_at: "2026-12-22T10:00:00Z" }), row(3), row(4, { day: "Push" })]);
  const t = byThread(notes);
  assert.deepEqual(t.get("2026-12-20|Pull").map((n) => n.id), [id(3), id(5)]);
  assert.deepEqual(t.get("2026-12-20|Push").map((n) => n.id), [id(4)]);
});

test("unread: the other person's, under 30 days, not seen, newest first", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");
  const notes = cleanNotes([row(3), row(4, { author: S }), row(5, { created_at: "2026-11-01T10:00:00Z" }),
    row(6), row(7, { created_at: "2026-12-26T10:00:00Z" })]);
  assert.deepEqual(unread(notes, S, [id(6)], now).map((n) => n.id), [id(7), id(3)]);
  assert.deepEqual(unread(notes, C, [], now).map((n) => n.id), [id(4)]);
});

test("addSeen dedupes and keeps the newest 500", () => {
  const full = Array.from({ length: 500 }, (_, i) => `n${i}`);
  const next = addSeen(full, ["new", "new", "n3"]);
  assert.equal(next.length, 500);
  assert.equal(next.at(-1), "new");
  assert.equal(next[0], "n1");
  assert.equal(addSeen(full, ["n3"]), full);
});

test("the server's refusals for notes, in words", () => {
  for (const m of ["cannot write here", "bad note", "too many notes today", "no such note"]) assert.ok(refusal({ message: m }));
});

test("newestNote: the one a notification is about", () => {
  const n = (id, student, author, day, at) => ({ id, student, coach: "co", author, date: "2026-12-27", day, at });
  const list = [n("a", "s1", "s1", "Pull", 1), n("b", "s1", "s1", "Pull", 3), n("c", "s1", "co", "Pull", 4), n("d", "s1", "s1", "Legs", 5), n("e", "s2", "s2", "Pull", 6)];
  assert.equal(newestNote(list, "s1", "s1", "Pull").id, "b"); // the student's own, for the coach
  assert.equal(newestNote(list, "s1", "", "Pull").id, "c"); // the coach's, for the student
  assert.equal(newestNote(list, "s1", "s1", "Push"), null);
  assert.equal(newestNote([], "s1", "", "Pull"), null);
});
