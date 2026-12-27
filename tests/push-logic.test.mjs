import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { keyBytes, bytesText, sameKey, isIos, phoneState, cleanPath, cleanTarget, targetFromHash, needsSave, goneNotes, sameTarget } from "../push-logic.js";

const STUDENT = "7e570000-0000-4000-8000-00000000000a";

/* ---------- the pure parts ---------- */

test("keys: base64url both ways, junk is null", () => {
  const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i * 7 + 251) % 256);
  const text = bytesText(bytes.buffer);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(keyBytes(text), bytes);
  assert.deepEqual(keyBytes("-_8"), Uint8Array.from([251, 255]));
  assert.deepEqual(keyBytes("-_8="), Uint8Array.from([251, 255]));
  for (const bad of [null, undefined, 4, "", "a b", "a+/b", "a", {}]) assert.equal(keyBytes(bad), null, String(bad));
  assert.equal(sameKey(bytes.buffer, bytes), true);
  assert.equal(sameKey(null, bytes), true);
  assert.equal(sameKey(Uint8Array.from([1]).buffer, bytes), false);
});

test("iOS, the iPad that says it's a Mac included", () => {
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }), true);
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 5 }), true);
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 0 }), false);
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (Linux; Android 15)", platform: "Linux", maxTouchPoints: 5 }), false);
  assert.equal(isIos(), false);
});

test("which state the phone is in", () => {
  const ok = { signedIn: true, hasSW: true, hasPush: true, hasNotification: true, permission: "default", ios: false, standalone: false, on: false };
  const is = (more) => phoneState({ ...ok, ...more });
  assert.equal(is({}), "off");
  assert.equal(is({ signedIn: false }), "signedout");
  assert.equal(is({ ios: true, hasPush: false, hasNotification: false }), "install");
  assert.equal(is({ ios: true, standalone: true, hasPush: false }), "unsupported");
  assert.equal(is({ hasPush: false }), "unsupported");
  assert.equal(is({ hasSW: false }), "unsupported");
  assert.equal(is({ permission: "denied", on: true }), "blocked");
  assert.equal(is({ permission: "granted", on: true }), "on");
  assert.equal(is({ permission: "default", on: true }), "off");
  assert.equal(is({ permission: "granted" }), "off");
});

test("paths", () => {
  for (const p of ["home", "plan", "groups"]) assert.equal(cleanPath(p), p);
  for (const p of ["", "today", "#home", null, undefined, "../x"]) assert.equal(cleanPath(p), "");
});

test("when to save again", () => {
  const day = 86400000;
  const saved = { user: "u", endpoint: "e", key: "k", at: 100 * day };
  const next = { user: "u", endpoint: "e", key: "k" };
  assert.equal(needsSave(saved, next, 107 * day), false);
  assert.equal(needsSave(saved, next, 107 * day + 1), true);
  for (const f of ["user", "endpoint", "key"]) assert.equal(needsSave(saved, { ...next, [f]: "other" }, 100 * day), true);
  assert.equal(needsSave(null, next, 0), true);
  assert.equal(needsSave({ ...saved, at: undefined }, next, 100 * day), true);
});

/* ---------- sw.js, with a small fake self ---------- */

const SCOPE = "https://example.test/app/";
function worker(windows = []) {
  const on = {};
  const shown = [];
  const opened = [];
  const self = {
    addEventListener: (type, fn) => { on[type] = fn; },
    registration: { scope: SCOPE, showNotification: async (title, options) => { shown.push({ title, ...options }); } },
    clients: { matchAll: async () => windows, openWindow: async (url) => { opened.push(url); } },
  };
  let kept = null; // where the tap was left for the app
  const noted = {}; // what was put on screen
  const caches = { open: async (name) => { assert.equal(name, "pathletics-open"); return { put: async (key, res) => { if (key === "./open") kept = JSON.parse(res.body); else noted[key] = JSON.parse(res.body); } }; } };
  vm.runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), { self, caches, encodeURIComponent, Response: class { constructor(body) { this.body = body; } } });
  const fire = async (type, event) => {
    let wait;
    on[type]({ ...event, waitUntil: (p) => { wait = p; } });
    assert.ok(wait, `${type} didn't call waitUntil`);
    await wait;
  };
  return { fire, shown, noted, opened, left: () => kept };
}
const data = (value) => ({ json: () => (typeof value === "string" ? JSON.parse(value) : value) });
const plain = (v) => JSON.parse(JSON.stringify(v)); // out of the vm's realm

test("push shows what arrived", async () => {
  const w = worker();
  await w.fire("push", { data: data({ title: "Sam", body: "Pull", tag: "t1", path: "plan" }) });
  assert.deepEqual(plain(w.shown[0]), { title: "Sam", body: "Pull", tag: "t1", renotify: true, icon: "./icon-180.png", badge: "./icon-180.png", data: { path: "plan" } });
});

test("a comment's notification remembers who wrote and about which workout", async () => {
  const w = worker();
  await w.fire("push", { data: data({ title: "Sam wrote to you", body: "Pull / A", tag: `note-${STUDENT}`, path: "groups" }) });
  await w.fire("push", { data: data({ title: "Coach commented", body: "Pull", tag: "note", path: "home" }) });
  assert.deepEqual(w.shown.map((n) => plain(n.data)), [{ path: "groups", from: STUDENT, day: "Pull / A" }, { path: "home", from: "coach", day: "Pull" }]);
  for (const n of w.shown) await w.fire("notificationclick", { notification: { data: n.data, close() {} } });
  assert.deepEqual(w.opened, [`./#groups/${STUDENT}/Pull%20%2F%20A`, "./#home/coach/Pull"]);
  assert.deepEqual(w.opened.map((u) => targetFromHash(u.slice(2))), w.shown.map((n) => plain(n.data)));
  assert.deepEqual({ ...w.left(), id: 0 }, { path: "home", from: "coach", day: "Pull", id: 0 });
});

test("where a tap goes: only what fits", () => {
  const tab = (path) => ({ path, from: "", day: "" });
  assert.deepEqual(cleanTarget({ path: "groups", from: STUDENT, day: " Pull " }), { path: "groups", from: STUDENT, day: "Pull" });
  for (const from of [undefined, "", "coach", 7, "x&user_id=eq.1", `${STUDENT})`]) assert.deepEqual(cleanTarget({ path: "groups", from, day: "Pull" }), tab("groups"));
  assert.deepEqual(cleanTarget({ path: "home", from: STUDENT, day: "Pull" }), tab("home"));
  assert.deepEqual(cleanTarget({ path: "plan", from: "coach", day: "Pull" }), tab("plan"));
  assert.deepEqual(cleanTarget({ path: "home", from: "coach" }), tab("home"));
  for (const t of [null, undefined, {}, "home", { path: "elsewhere" }]) assert.equal(cleanTarget(t), null);
  assert.deepEqual(targetFromHash("#home"), tab("home"));
  assert.deepEqual(targetFromHash("#home/coach/%E0%A4%A"), tab("home"));
  for (const h of ["", "#", "#other", undefined]) assert.equal(targetFromHash(h), null);
});

test("what's on screen is noted for the app, which is told when it's open", async () => {
  const told = [];
  const w = worker([{ url: `${SCOPE}?x`, postMessage: (m) => told.push(plain(m)) }, { url: "https://example.test/other/", postMessage: () => assert.fail("another app") }]);
  await w.fire("push", { data: data({ title: "Sam", body: "Pull", tag: `note-${STUDENT}`, path: "groups" }) });
  await w.fire("push", { data: data({ title: "no tag", path: "groups" }) });
  assert.deepEqual(Object.keys(w.noted), [`./shown/note-${STUDENT}`]);
  const n = w.noted[`./shown/note-${STUDENT}`];
  assert.ok(Date.now() - n.id < 5000);
  assert.deepEqual({ ...n, id: 0 }, { path: "groups", from: STUDENT, day: "Pull", tag: `note-${STUDENT}`, id: 0 });
  assert.deepEqual(told, [{ type: "shown" }]);
});

test("the notification that's gone from the list was tapped", () => {
  const now = 1e12, h = 3600000;
  const note = (tag, ago) => ({ path: "home", tag, id: now - ago });
  const a = note("a", h), b = note("b", 2 * h), old = note("c", 13 * h), fresh = note("d", 1000);
  assert.deepEqual(goneNotes([a, b], ["a", "b"], now), { gone: [], open: null });
  assert.deepEqual(goneNotes([a, b], ["a"], now), { gone: [b], open: b });
  assert.deepEqual(goneNotes([b, a, old], [], now), { gone: [b, a, old], open: a });
  assert.deepEqual(goneNotes([old], [], now), { gone: [old], open: null });
  assert.deepEqual(goneNotes([fresh], [], now), { gone: [], open: null });
  assert.deepEqual(goneNotes([], [], now), { gone: [], open: null });
  assert.equal(sameTarget({ path: "plan" }, { path: "plan", from: "", day: "" }), true);
  assert.equal(sameTarget({ path: "home", from: "coach", day: "A" }, { path: "home", from: "coach", day: "B" }), false);
  assert.equal(sameTarget({ path: "home" }, null), false);
});

test("push always shows something", async () => {
  const w = worker();
  for (const d of [null, data("not json"), data("null"), data(7), data({ title: 3, body: "  ", path: "https://elsewhere.test" })]) {
    await w.fire("push", { data: d });
  }
  assert.equal(w.shown.length, 5);
  for (const n of w.shown) {
    assert.equal(n.title, "Pathletics");
    assert.equal(n.body, "Something new for you");
    assert.equal(n.data.path, "home");
    assert.equal("tag" in n, false);
    assert.equal("renotify" in n, false);
  }
});

const win = (url, log, focusFails = false) => ({
  url,
  focus: async () => { if (focusFails) throw new Error("no"); log.push(["focus", url]); },
  postMessage: (m) => { const { id, ...rest } = plain(m); assert.ok(id > 0); log.push(["post", url, rest]); },
});
const click = (path) => ({ notification: { data: { path }, close() { this.closed = true; } } });

test("a tap focuses our window, not another app's on the same origin", async () => {
  const log = [];
  const w = worker([win("https://example.test/yapp/", log), win(`${SCOPE}index.html`, log)]);
  const e = click("groups");
  await w.fire("notificationclick", e);
  assert.equal(e.notification.closed, true);
  assert.deepEqual(log, [["focus", `${SCOPE}index.html`], ["post", `${SCOPE}index.html`, { type: "open", path: "groups" }]]);
  assert.deepEqual(w.opened, []);
});

test("a tap with only another app open opens ours; unknown paths go home", async () => {
  const log = [];
  const w = worker([win("https://example.test/yapp/", log)]);
  await w.fire("notificationclick", click("plan"));
  await w.fire("notificationclick", click("nope"));
  await w.fire("notificationclick", { notification: { close() {} } });
  assert.deepEqual(w.opened, ["./#plan", "./#home", "./#home"]);
  assert.deepEqual(log, []);
});

test("a window that can't be focused is still told", async () => {
  const log = [];
  const w = worker([win(SCOPE, log, true)]);
  await w.fire("notificationclick", click("home"));
  assert.equal(log[0][0], "post");
});

/* ---------- push.js, with fakes for the phone and the server ---------- */

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const SERVER_KEY = bytesText(Uint8Array.from({ length: 65 }, (_, i) => i).buffer);
let log = [];
let server;
let phone;
globalThis.fetch = async (url, opts) => {
  const path = new URL(url).pathname;
  const body = opts.body ? JSON.parse(opts.body) : {};
  const reply = (data, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(data) });
  if (path === "/auth/v1/token") {
    const who = body.email ?? body.refresh_token; // a renewal keeps the same person
    return reply({ access_token: "a", refresh_token: who, expires_in: 3600, user: { id: who, email: who } });
  }
  if (path === "/auth/v1/logout") return reply(null);
  const name = path.split("/").pop();
  log.push(name);
  if (server.offline) throw new Error("offline");
  if (server.fail === name) return reply({ message: "no" }, 500);
  server.sent[name] = body;
  await server.hold?.[name];
  return reply(name === "push_key" ? server.key : null);
};

function subscription(key) {
  const sub = {
    endpoint: `https://push.test/${++phone.count}`,
    options: { applicationServerKey: key.buffer },
    getKey: (n) => Uint8Array.from(n === "auth" ? [251, 255] : [1, 2, 3]).buffer,
    unsubscribe: async () => { log.push("unsubscribe"); if (phone.sub === sub) phone.sub = null; return true; },
  };
  return sub;
}
const pushManager = {
  getSubscription: async () => phone.sub,
  subscribe: async ({ applicationServerKey }) => { log.push("subscribe"); return (phone.sub = subscription(applicationServerKey)); },
};
const registration = { pushManager };
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "test", serviceWorker: { ready: Promise.resolve(registration), getRegistration: async () => registration } },
});
globalThis.PushManager = class {};
globalThis.Notification = {
  permission: "default",
  requestPermission() {
    log.push("permission");
    this.permission = phone.answer;
    return Promise.resolve(phone.answer);
  },
};

const { signIn, signOut, me } = await import("../social.js");
const push = await import("../push.js");
push.initPush({ esc: String, myTier: () => "free", redraw() {} });
const settle = () => new Promise((r) => setTimeout(r, 10));
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const kept = () => JSON.parse(store.get("pathletics.push") || "null");

// A phone signed in as "one", never asked.
async function start() {
  server = { key: SERVER_KEY, sent: {}, offline: false, fail: "" };
  phone = { answer: "granted", sub: null, count: 0 };
  push.pushSignedOut();
  await settle();
  store.clear();
  Notification.permission = "default";
  await signIn("one", "x");
  log = [];
}

test("turnOn: permission first, then the key, the subscription and the server", async () => {
  await start();
  await push.turnOn();
  assert.deepEqual(log, ["permission", "push_key", "subscribe", "save_push_device"]);
  assert.deepEqual(server.sent.save_push_device, { p_endpoint: phone.sub.endpoint, p_p256dh: "AQID", p_auth: "-_8" });
  assert.equal(kept().user, "one");
  assert.equal(push.pushState(), "on");
  assert.equal(store.get("pathletics.pushAsked"), "1");
});

test("a double tap asks once", async () => {
  await start();
  await Promise.all([push.turnOn(), push.turnOn()]);
  assert.equal(log.filter((x) => x === "permission").length, 1);
  assert.equal(log.filter((x) => x === "save_push_device").length, 1);
});

test("denied, key null and a failed save leave it off", async () => {
  await start();
  phone.answer = "denied";
  await push.turnOn();
  assert.equal(push.pushState(), "blocked");
  assert.deepEqual(log, ["permission"]);

  await start();
  server.key = null;
  await push.turnOn();
  assert.match(push.pushSettingsHtml(), /aren&#39;t ready|aren't ready/);
  assert.equal(phone.sub, null);
  assert.equal(kept(), null);

  await start();
  server.fail = "save_push_device";
  await push.turnOn();
  assert.equal(phone.sub, null);
  assert.equal(kept(), null);
  assert.match(push.pushSettingsHtml(), /role="alert"/);
});

test("signing out while it runs saves nothing", async () => {
  await start();
  const g = gate();
  server.hold = { push_key: g.p };
  const running = push.turnOn();
  await settle();
  push.pushSignedOut();
  signOut();
  g.open();
  await running;
  assert.equal(log.includes("save_push_device"), false);
  assert.equal(kept(), null);
  assert.equal(phone.sub, null);
});

test("turnOff, with and without signal", async () => {
  for (const offline of [false, true]) {
    await start();
    await push.turnOn();
    server.offline = offline;
    log = [];
    await push.turnOff();
    assert.deepEqual(log, ["remove_push_device", "unsubscribe"]);
    assert.equal(kept(), null);
    assert.equal(push.pushState(), "off");
  }
});

test("pushOnOpen: nothing to do, a week later, a new key, permission or subscription gone", async () => {
  await start();
  await push.turnOn();
  log = [];
  await push.pushOnOpen();
  assert.deepEqual(log, ["push_key"]);

  const realNow = Date.now;
  const later = realNow() + 8 * 86400000;
  log = [];
  Date.now = () => later;
  try { await push.pushOnOpen(); } finally { Date.now = realNow; }
  assert.equal(log.includes("save_push_device"), true);

  server.key = bytesText(Uint8Array.from({ length: 65 }, () => 9).buffer);
  log = [];
  await push.pushOnOpen();
  assert.deepEqual(log, ["push_key", "unsubscribe", "subscribe", "save_push_device"]);
  assert.equal(kept().key, server.key);

  Notification.permission = "denied";
  log = [];
  await push.pushOnOpen();
  await settle();
  assert.equal(kept(), null);
  assert.equal(log.includes("remove_push_device"), true);
  assert.equal(phone.sub, null);

  await start();
  await push.turnOn();
  phone.sub = null;
  await push.pushOnOpen();
  assert.equal(kept(), null);
});

test("pushOnOpen: someone else signed in", async () => {
  await start();
  await push.turnOn();
  await signIn("two", "x");
  assert.equal(push.pushState(), "off");
  log = [];
  await push.pushOnOpen();
  assert.deepEqual(log, ["unsubscribe"]);
  assert.equal(kept(), null);
});

test("pushSignedOut tells the server before the session goes, and never signs back in", async () => {
  await start();
  await push.turnOn();
  log = [];
  push.pushSignedOut();
  signOut();
  await settle();
  assert.deepEqual(log, ["remove_push_device", "unsubscribe"]);
  assert.equal(kept(), null);
  assert.equal(me(), null);

  await start();
  await push.turnOn();
  const s = JSON.parse(store.get("pathletics.session"));
  store.set("pathletics.session", JSON.stringify({ ...s, expires_at: 0 }));
  log = [];
  push.pushSignedOut();
  await settle();
  assert.deepEqual(log, ["unsubscribe"]);
});

test("the card: shown once to someone with a coach, gone after either answer", async () => {
  await start();
  // "Already asked" is also held in memory, so this needs a fresh copy of the module.
  const fresh = await import("../push.js?card");
  fresh.initPush({ esc: String, myTier: () => "free", redraw() {} });
  assert.equal(fresh.pushCardHtml(false), "");
  assert.match(fresh.pushCardHtml(true), /data-act="w-yes"/);
  fresh.pushClick("w-no");
  assert.equal(fresh.pushCardHtml(true), "");
  assert.equal(store.get("pathletics.pushAsked"), "1");
});

test("nothing breaks on a phone without any of it", async () => {
  await start();
  await push.turnOn();
  const { PushManager, Notification: N } = globalThis;
  const nav = globalThis.navigator;
  delete globalThis.PushManager;
  delete globalThis.Notification;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "old" } });
  try {
    assert.equal(push.pushState(), "unsupported");
    await push.turnOn();
    await push.pushOnOpen();
    assert.equal(push.pushCardHtml(true), "");
    assert.match(push.pushSettingsHtml(), /can't show/);
    push.pushSignedOut();
    await settle();
  } finally {
    globalThis.PushManager = PushManager;
    globalThis.Notification = N;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: nav });
  }
});
