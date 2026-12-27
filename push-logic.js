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

// `saved` is what the server was last told, `next` what's true now.
export const needsSave = (saved, next, now) => !saved
  || saved.user !== next.user || saved.endpoint !== next.endpoint || saved.key !== next.key
  || !(now - saved.at <= RESAVE_MS);
