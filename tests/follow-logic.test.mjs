import { test } from "node:test";
import assert from "node:assert/strict";
import {
  searchText, cleanPerson, cleanPeople, cleanFindGroup, cleanFindGroups, cleanProfile, cleanFollowerIds, validId,
} from "../follow-logic.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("searchText trims and needs 2 to 40 characters", () => {
  assert.equal(searchText("  ab "), "ab");
  assert.equal(searchText("a"), "");
  assert.equal(searchText("   "), "");
  assert.equal(searchText(null), "");
  assert.equal(searchText("x".repeat(40)), "x".repeat(40));
  assert.equal(searchText("x".repeat(41)), "");
  assert.equal(searchText("a\n  b"), "a b");
});

test("cleanPerson checks the id and cleans the name", () => {
  assert.deepEqual(cleanPerson({ id: A, name: "  Kel\u0000vin ", following: true }), { id: A, name: "Kel vin", following: true });
  assert.equal(cleanPerson({ id: "nope", name: "x" }), null);
  assert.equal(cleanPerson(null), null);
  assert.equal(cleanPerson({ id: A, name: 5 }).name, "Member");
  assert.equal(cleanPerson({ id: A, name: "x".repeat(99) }).name.length, 40);
  assert.equal(cleanPerson({ id: A, name: "x", following: "yes" }).following, false);
  assert.deepEqual(cleanPeople("nope"), []);
  assert.equal(cleanPeople([{ id: A, name: "a" }, { id: 1 }, null]).length, 1);
});

test("cleanFindGroup clamps numbers and kinds", () => {
  assert.deepEqual(cleanFindGroup({ id: A, name: "Gym", kind: "coaching", members: 12, joined: true }), { id: A, name: "Gym", kind: "coaching", members: 12, joined: true });
  const g = cleanFindGroup({ id: A, name: "", kind: "weird", members: -4, joined: 1 });
  assert.deepEqual(g, { id: A, name: "Group", kind: "friends", members: 0, joined: false });
  assert.equal(cleanFindGroup({ id: A, members: 1e12 }).members, 1e7);
  assert.equal(cleanFindGroup({ id: "x" }), null);
  assert.equal(cleanFindGroups([{ id: A }, {}]).length, 1);
});

test("cleanProfile reads person()", () => {
  assert.deepEqual(cleanProfile([{ id: A, name: " Kel ", followers: 3, following: 1, i_follow: true }]), { id: A, name: "Kel", followers: 3, following: 1, iFollow: true });
  assert.deepEqual(cleanProfile([{ id: A, followers: "x", following: -1 }]), { id: A, name: "Member", followers: 0, following: 0, iFollow: false });
  assert.equal(cleanProfile([]), null);
  assert.equal(cleanProfile([{ id: "bad" }]), null);
  assert.equal(cleanProfile(null), null);
  assert.equal(validId(A), true);
  assert.equal(validId(`${A})`), false);
});

test("cleanFollowerIds keeps valid, unique follower ids", () => {
  assert.deepEqual(cleanFollowerIds([{ follower: A }, { follower: A }, { follower: "bad" }, { followee: B }, null, { follower: B }]), [A, B]);
  assert.deepEqual(cleanFollowerIds(undefined), []);
});
