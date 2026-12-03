// Search and follow: the pure parts, tested in tests/follow-logic.test.mjs.
// Everything the server sends goes through a clean…() here before it's drawn.

import { NAME_MAX } from "./share-logic.js";

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 40;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const line = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const count = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1e7, Math.floor(v))) : 0);

export const validId = (id) => typeof id === "string" && UUID.test(id);

// What he typed in the search box: trimmed, 2 to 40 characters, else "".
export function searchText(s) {
  const t = String(s ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  return t.length >= SEARCH_MIN && t.length <= SEARCH_MAX ? t : "";
}

// A row of search_people: { id, name, following }.
export function cleanPerson(raw) {
  if (!isObj(raw) || !validId(raw.id)) return null;
  return { id: raw.id, name: line(raw.name, NAME_MAX) || "Member", following: raw.following === true };
}

// A row of search_groups: { id, name, kind, members, joined }.
export function cleanFindGroup(raw) {
  if (!isObj(raw) || !validId(raw.id)) return null;
  return {
    id: raw.id,
    name: line(raw.name, NAME_MAX) || "Group",
    kind: raw.kind === "coaching" ? "coaching" : "friends",
    members: count(raw.members),
    joined: raw.joined === true,
  };
}

export const cleanPeople = (rows) => (Array.isArray(rows) ? rows : []).map(cleanPerson).filter(Boolean);
export const cleanFindGroups = (rows) => (Array.isArray(rows) ? rows : []).map(cleanFindGroup).filter(Boolean);

// person() answers [{ id, name, avatar, followers, following, i_follow }] or [] (not available).
export function cleanProfile(rows) {
  const r = Array.isArray(rows) ? rows[0] : rows;
  if (!isObj(r) || !validId(r.id)) return null;
  return { id: r.id, name: line(r.name, NAME_MAX) || "Member", followers: count(r.followers), following: count(r.following), iFollow: r.i_follow === true };
}

// Rows of follows { follower }: the valid ids, once each, in the order sent.
export function cleanFollowerIds(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = r?.follower;
    if (validId(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export const countText = (n, one, many) => `${n} ${n === 1 ? one : many}`;
