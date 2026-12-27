// Private feedback about one workout: the pure parts, tested in tests/notes-logic.test.mjs.
import { cleanDay } from "./coach-logic.js";

export const BODY_MAX = 500;
export const SEEN_MAX = 500;
const FRESH_MS = 30 * 86400000; // older notes are never "new", say on a new phone
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isUuid = (v) => typeof v === "string" && UUID.test(v);

// The text of a note keeps its line breaks, loses other control characters.
export const cleanBody = (v) => (typeof v === "string"
  ? v.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, BODY_MAX) : "");

// Rows from the server, cut down to the ones that can be drawn. `name` is the coach's.
export function cleanNotes(rows) {
  return (Array.isArray(rows) ? rows : []).flatMap((r) => {
    if (!r || ![r.id, r.student, r.coach, r.author].every(isUuid)) return [];
    if (r.author !== r.student && r.author !== r.coach) return [];
    const body = cleanBody(r.body);
    const at = Date.parse(r.created_at);
    if (!body || !Number.isFinite(at) || typeof r.date !== "string" || !DATE.test(r.date) || typeof r.day !== "string") return [];
    const name = typeof r.by?.name === "string" ? r.by.name.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 40) : "";
    return [{ id: r.id, student: r.student, coach: r.coach, author: r.author, date: r.date, day: cleanDay(r.day), body, at, name: name || "Coach" }];
  });
}

// The same key on both phones: the day name is cleaned as the shared progress cleans it.
export const threadKey = (date, day) => `${date}|${cleanDay(day)}`;

const oldestFirst = (a, b) => a.at - b.at || a.id.localeCompare(b.id);

// threadKey → its notes, oldest first.
export function byThread(notes) {
  const out = new Map();
  for (const n of [...notes].sort(oldestFirst)) {
    const k = threadKey(n.date, n.day);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(n);
  }
  return out;
}

// The newest note `author` wrote to or about `student` on the workout called `day`: the one a notification is about.
export const newestNote = (notes, student, author, day) => notes
  .filter((n) => n.student === student && (author ? n.author === author : n.author === n.coach) && cleanDay(n.day) === cleanDay(day))
  .sort((a, b) => b.at - a.at)[0] ?? null;

// Written by the other person in the last 30 days and not read on this phone. Newest first.
export function unread(notes, myId, seen, now) {
  const read = new Set(seen);
  return notes.filter((n) => n.author !== myId && now - n.at < FRESH_MS && !read.has(n.id)).sort((a, b) => oldestFirst(b, a));
}

// The read ids kept on the phone, the newest 500. The same list back when nothing is new.
export function addSeen(seen, ids) {
  const have = new Set(seen);
  const more = [...new Set(ids)].filter((id) => !have.has(id));
  return more.length ? [...seen, ...more].slice(-SEEN_MAX) : seen;
}
