// Phone notifications: turning them on and off on this phone, and keeping the server's note of it
// right. The server sends them (supabase/); sw.js shows them. The pure parts are in push-logic.js.
import { me, rpc, errText } from "./social.js";
import { keyBytes, bytesText, sameKey, isIos, phoneState, needsSave } from "./push-logic.js";

let ctx = null; // from app.js: esc, myTier, redraw
export function initPush(c) { ctx = c; }
const esc = (s) => ctx.esc(s);
const draw = () => ctx?.redraw?.();

const KEY = "pathletics.push"; // { user, endpoint, key, at } while they're on
const ASKED_KEY = "pathletics.pushAsked"; // "1" once the card on Home has been answered
const SESSION_KEY = "pathletics.session"; // social.js's, only read here
const READY_MS = 10000;
const NOT_READY = "Notifications aren't ready yet. Try again later.";
const FAILED = "Notifications couldn't be turned on. Try again.";
const BLOCKED = "Notifications are blocked for Pathletics. Turn them on in your phone's settings, then come back.";
const NOTES = {
  signedout: "Sign in under Groups first.",
  install: "On an iPhone, add Pathletics to your Home Screen first: tap Share, then Add to Home Screen. Open it from there and come back here.",
  unsupported: "This browser can't show notifications.",
  blocked: BLOCKED,
};

let saved = readSaved(); // kept in memory too, for a phone that won't store
let asked = false;
let busy = false;
let checking = false;
let error = "";
let card = ""; // whose tap on the card is running or failed: it stays up to say so
let epoch = 0; // turning off or signing out moves it on, and what was running then saves nothing
let leaving = Promise.resolve(); // an unsubscribe on its way, which a new one must not overtake

function readSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s && typeof s.user === "string" && typeof s.endpoint === "string") return s;
  } catch { /* unreadable: off */ }
  return null;
}

function remember(s) {
  saved = s;
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch { /* known for this visit */ }
}

const wasAsked = () => { try { return asked || localStorage.getItem(ASKED_KEY) === "1"; } catch { return asked; } };
function markAsked() {
  asked = true;
  try { localStorage.setItem(ASKED_KEY, "1"); } catch { /* not asked again this visit */ }
}

export function pushState() {
  const nav = globalThis.navigator;
  const user = me();
  return phoneState({
    signedIn: Boolean(user),
    hasSW: Boolean(nav?.serviceWorker),
    hasPush: "PushManager" in globalThis,
    hasNotification: "Notification" in globalThis,
    permission: globalThis.Notification?.permission,
    ios: isIos(nav ?? {}),
    standalone: nav?.standalone === true || Boolean(globalThis.matchMedia?.("(display-mode: standalone)").matches),
    on: Boolean(user && saved?.user === user.id),
  });
}

/* ---------- the subscription ---------- */

// The service worker, once it's running; never a wait without an end.
function ready() {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error("not ready")), READY_MS); });
  return Promise.race([navigator.serviceWorker.ready, late]).finally(() => clearTimeout(timer));
}

async function drop() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    await (await reg?.pushManager?.getSubscription())?.unsubscribe();
  } catch { /* nothing to drop; the server forgets a dead phone by itself */ }
}
const leave = () => (leaving = leaving.then(drop));

const subscribe = (reg, bytes) => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
const save = (sub) => rpc("save_push_device", {
  p_endpoint: sub.endpoint, p_p256dh: bytesText(sub.getKey("p256dh")), p_auth: bytesText(sub.getKey("auth")),
});
// Not waited for: with no signal the unsubscribe is enough.
const tell = (endpoint) => { rpc("remove_push_device", { p_endpoint: endpoint }).catch(() => {}); };

/* ---------- on, off, and staying right ---------- */

// Called straight from the tap: an iPhone only asks then, so asking is the first thing awaited.
export async function turnOn(fromCard = false) {
  const user = me();
  if (busy || !user || pushState() !== "off") return;
  busy = true;
  error = "";
  card = fromCard ? user.id : "";
  markAsked();
  const mine = epoch;
  const stale = () => mine !== epoch || me()?.id !== user.id;
  let sub = null;
  try {
    const answer = Notification.requestPermission();
    draw();
    const permission = await answer;
    if (permission !== "granted") {
      // The settings page says it's blocked by itself; the card has to be told.
      if (fromCard && permission === "denied") error = BLOCKED;
      return;
    }
    const key = await rpc("push_key");
    const bytes = keyBytes(key);
    if (!bytes) { error = NOT_READY; return; }
    await leaving;
    const reg = await ready();
    sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options?.applicationServerKey, bytes)) { await sub.unsubscribe(); sub = null; }
    if (stale()) return;
    sub ??= await subscribe(reg, bytes);
    if (!stale()) await save(sub);
    if (stale()) { await sub.unsubscribe(); return; } // signed out while it ran
    remember({ user: user.id, endpoint: sub.endpoint, key, at: Date.now() });
    card = "";
  } catch (e) {
    await sub?.unsubscribe().catch(() => {});
    if (!stale()) error = e?.kind ? errText(e) : FAILED;
  } finally {
    busy = false;
    draw();
  }
}

export async function turnOff() {
  if (busy) return;
  const was = saved;
  busy = true;
  error = "";
  epoch++;
  markAsked();
  if (was && was.user === me()?.id) tell(was.endpoint);
  remember(null);
  draw();
  await leave();
  busy = false;
  draw();
}

// When the app opens or comes back: is this phone still on, and does the server still know it?
export async function pushOnOpen() {
  if (checking || busy || !saved) return;
  checking = true;
  const was = saved;
  const mine = epoch;
  const stale = () => mine !== epoch || saved !== was || me()?.id !== was.user;
  const off = async () => { remember(null); draw(); await leave(); };
  try {
    if (me()?.id !== was.user) { await off(); return; } // signed out, or someone else now
    if (!navigator.serviceWorker || !("PushManager" in globalThis) || !("Notification" in globalThis)) return;
    const reg = await ready();
    let sub = await reg.pushManager.getSubscription();
    if (stale()) return;
    if (Notification.permission !== "granted" || !sub) { tell(was.endpoint); await off(); return; }
    const key = await rpc("push_key");
    const bytes = keyBytes(key);
    if (!bytes || stale()) return;
    if (!sameKey(sub.options?.applicationServerKey, bytes)) {
      await sub.unsubscribe();
      try { sub = await subscribe(reg, bytes); } catch { if (!stale()) { tell(was.endpoint); await off(); } return; }
    }
    if (!needsSave(was, { user: was.user, endpoint: sub.endpoint, key }, Date.now())) return;
    if (!stale()) await save(sub);
    if (stale()) { await sub.unsubscribe(); return; }
    remember({ user: was.user, endpoint: sub.endpoint, key, at: Date.now() });
  } catch { /* no signal: checked again next time */ } finally {
    checking = false;
  }
}

// An expired sign-in would be renewed by the call, and could sign them back in after signing out.
function stillSignedIn() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY)).expires_at * 1000 - 60000 > Date.now();
  } catch {
    return false;
  }
}

// Sign out, account deletion, a sign-in that ran out. Called before the session is cleared, so the
// server can still be told; nothing here is waited for.
export function pushSignedOut() {
  const was = saved;
  epoch++;
  error = "";
  card = "";
  if (was && was.user === me()?.id && stillSignedIn()) tell(was.endpoint);
  remember(null);
  leave();
}

/* ---------- drawing and taps ---------- */

const isCoach = () => (ctx.myTier?.() ?? "free") === "coach";
const errLine = () => (error ? `<p class="formerr" role="alert">${esc(error)}</p>` : "");

export const pushValue = () => (pushState() === "on" ? "On" : "Off");

// Profile → Notifications.
export function pushSettingsHtml() {
  const s = pushState();
  if (NOTES[s]) return `<div class="card info"><p>${esc(NOTES[s])}</p></div>${s === "blocked" ? "" : errLine()}`;
  const on = s === "on";
  return `
    <ul class="card rows">
      <li><button type="button" class="row pushrow" role="switch" aria-checked="${on}" data-act="w-switch"${busy ? " disabled" : ""}>
        <span class="rtext"><b>On this phone</b><small>${isCoach() ? "When a student writes to you" : "When your coach comments or changes your plan"}</small></span>
        <span class="pswitch${on ? " on" : ""}" aria-hidden="true"><i></i></span>
      </button></li>
    </ul>
    <p class="foot">They show who and which workout, never the text.</p>
    ${errLine()}`;
}

// The card on Home, until it has been answered. `sharing`: they share progress with a coach.
export function pushCardHtml(sharing) {
  const user = me();
  if (!user) return "";
  const s = pushState();
  const tapped = card === user.id && (busy || Boolean(error));
  if (!tapped && (s !== "off" || Notification.permission !== "default" || wasAsked() || !(sharing || isCoach()))) return "";
  const off = busy ? " disabled" : "";
  return `
    <div class="card info consent">
      <p><b>${isCoach() ? "Get a notification when a student writes?" : "Get a notification when your coach writes?"}</b></p>
      <p>It shows who and which workout, never the text.</p>
      <div class="consentbtns">
        <button type="button" class="ghostbtn plain" data-act="w-no"${off}>Not now</button>
        ${s === "blocked" ? "" : `<button type="button" class="ghostbtn" data-act="w-yes"${off}>Turn on</button>`}
      </div>
      ${errLine()}
    </div>`;
}

export function pushClick(act) {
  if (act === "w-switch") { if (pushState() === "on") turnOff(); else turnOn(); }
  if (act === "w-yes") turnOn(true);
  if (act === "w-no" && !busy) {
    markAsked();
    card = "";
    error = "";
    draw();
  }
}
