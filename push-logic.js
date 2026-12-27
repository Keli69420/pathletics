// The pure parts of phone notifications (push.js does the work; tests/push-logic.test.mjs checks these).

const PATHS = ["home", "plan", "groups"];
const RESAVE_MS = 7 * 24 * 60 * 60 * 1000; // told the server again after a week, in case it dropped this phone

// The server's key as base64url text → bytes, or null when it isn't one.
export function keyBytes(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

// Bytes → base64url without padding, which is what the server takes.
export const bytesText = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Is a subscription's key the server's? A browser that doesn't say counts as yes.
export function sameKey(buffer, bytes) {
  if (!buffer) return true;
  const a = new Uint8Array(buffer);
  return a.length === bytes.length && a.every((v, i) => v === bytes[i]);
}

// An iPad says it's a Mac; a Mac has no touch screen.
export const isIos = ({ userAgent = "", platform = "", maxTouchPoints = 0 } = {}) =>
  /iPhone|iPad|iPod/.test(userAgent) || ((platform === "MacIntel" || /Macintosh/.test(userAgent)) && maxTouchPoints > 1);

// "signedout" | "install" | "unsupported" | "blocked" | "off" | "on"
export function phoneState({ signedIn, hasSW, hasPush, hasNotification, permission, ios, standalone, on }) {
  if (!signedIn) return "signedout";
  // An iPhone only offers notifications to an app on the Home Screen.
  if (ios && !standalone && (!hasPush || !hasNotification)) return "install";
  if (!hasSW || !hasPush || !hasNotification) return "unsupported";
  if (permission === "denied") return "blocked";
  return on && permission === "granted" ? "on" : "off";
}

// The tab a notification opens, or "" for anything else.
export const cleanPath = (path) => (PATHS.includes(path) ? path : "");

// Where a tapped notification goes: { path, from, day }, or null. `from` is "coach" (a comment for him,
// on Home) or a student's id (a comment for the coach, in Groups); without it just the tab opens.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function cleanTarget(t) {
  const path = cleanPath(t?.path);
  if (!path) return null;
  const day = typeof t.day === "string" ? t.day.trim().slice(0, 200) : "";
  const fits = path === "home" ? t.from === "coach" : path === "groups" && typeof t.from === "string" && UUID.test(t.from);
  return fits && day ? { path, from: t.from, day } : { path, from: "", day: "" };
}

// The same from the address: "#groups/<student id>/<workout>".
export function targetFromHash(hash) {
  const [path, from, day] = String(hash ?? "").replace(/^#/, "").split("/");
  const text = (v) => { try { return decodeURIComponent(v ?? ""); } catch { return ""; } };
  return cleanTarget({ path, from: text(from), day: text(day) });
}

// Which notification was tapped, when nobody says so? `noted` is what sw.js showed ({ path, from, day, tag,
// id: when }), `tags` what the phone still lists. One that's gone was tapped, or swiped away: then he lands
// on something new once, which is fine. → { gone, open }: the ones to forget, and the newest to open or null.
const TAP_MS = 12 * 60 * 60 * 1000;
export function goneNotes(noted, tags, now) {
  // Just shown: the phone's list may not have it yet.
  const gone = noted.filter((n) => n && !tags.includes(n.tag) && now - n.id > 1500);
  const open = gone.filter((n) => now - n.id < TAP_MS).sort((a, b) => b.id - a.id)[0] ?? null;
  return { gone, open };
}

// Is this what sw.js noted about a comment? (`day` is the workout's name there.)
export const sameTarget = (a, b) => a?.path === b?.path && (a?.from ?? "") === (b?.from ?? "") && (a?.day ?? "") === (b?.day ?? "");

// `saved` is what the server was last told, `next` what's true now.
export const needsSave = (saved, next, now) => !saved
  || saved.user !== next.user || saved.endpoint !== next.endpoint || saved.key !== next.key
  || !(now - saved.at <= RESAVE_MS);
