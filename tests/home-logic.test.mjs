import { test } from "node:test";
import assert from "node:assert/strict";
import { weekStreak, totalWorkouts, thisWeek } from "../home-logic.js";

const TODAY = "2026-11-18"; // a Wednesday; this week starts Mon 16 Nov
const log = (date, extra = {}) => ({ date, done: true, vals: { a: [5, 5] }, ...extra });

test("empty logs: no streak, no workouts", () => {
  assert.equal(weekStreak({}, TODAY), 0);
  assert.equal(totalWorkouts({}), 0);
  assert.deepEqual(thisWeek({}, TODAY), { workouts: 0, sets: 0 });
});

test("current week only counts as 1", () => {
  assert.equal(weekStreak({ x: log("2026-11-17") }, TODAY), 1);
});

test("a gap breaks the streak", () => {
  const logs = { a: log("2026-11-17"), b: log("2026-11-03") }; // last week and the one before are empty
  assert.equal(weekStreak(logs, TODAY), 1);
});

test("empty current week keeps last week's streak", () => {
  const logs = { a: log("2026-11-10"), b: log("2026-11-03") };
  assert.equal(weekStreak(logs, TODAY), 2);
});

test("a whole empty week since the last one breaks it", () => {
  assert.equal(weekStreak({ a: log("2026-11-03") }, TODAY), 0);
});

test("empty or undated logs don't count", () => {
  const logs = { a: log("", { done: false }), b: { date: "2026-11-17", done: true, vals: { a: [null] } } };
  assert.equal(weekStreak(logs, TODAY), 0);
  assert.equal(totalWorkouts(logs), 0);
  assert.deepEqual(thisWeek(logs, TODAY), { workouts: 0, sets: 0 });
});

test("this week counts workouts and sets", () => {
  const logs = { a: log("2026-11-16"), b: log("2026-11-17", { vals: { a: [1, null, 3] } }), c: log("2026-11-09") };
  assert.deepEqual(thisWeek(logs, TODAY), { workouts: 2, sets: 4 });
  assert.equal(totalWorkouts(logs), 3);
});
