// Makes the app open with no signal. Always tries for the newest version first, so a
// changed plan reaches the phone the next time it opens with signal, and falls back to
// the saved copy after 1.5 s so a bad gym signal can't hang it. Proven on Yapp.
// Only the page's own files and fonts pass through here. The client's logs never do, and neither
// does anything to or from the Groups server: that's another address, and goes straight out.
const CACHE = "coach-v21";
const SHELL = ["./", "./index.html", "./styles.css", "./logic.js", "./picture.js", "./weight.js", "./plans.js", "./planpages.js", "./market-logic.js", "./market.js", "./share-logic.js", "./coach-logic.js", "./coach.js", "./notes-logic.js", "./notes.js", "./config.js", "./social.js", "./groups.js", "./home-logic.js", "./home.js", "./push-logic.js", "./push.js", "./follow-logic.js", "./follow.js", "./app.js", "./plans/muscle-up.md", "./manifest.webmanifest", "./icon-180.png"];
const TIMEOUT_MS = 1500;
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      // Only our own old copies: every app on keli69420.github.io shares this cache storage.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("coach-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function newestFirst(e) {
  const cache = await caches.open(CACHE);
  const url = new URL(e.request.url);
  url.search = "";
  const network = fetch(url.href, { cache: "no-cache" }).then((res) => {
    if (res.ok) cache.put(url.href, res.clone());
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  const saved = await cache.match(e.request, { ignoreSearch: true });
  if (!saved) return network;
  const fallback = new Promise((resolve) => setTimeout(() => resolve(saved), TIMEOUT_MS));
  return Promise.race([network.catch(() => saved), fallback]);
}

async function fontsFromCache(e) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(e.request);
  if (saved) return saved;
  const res = await fetch(e.request);
  if (res.ok || res.type === "opaque") cache.put(e.request, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin === location.origin) e.respondWith(newestFirst(e));
  else if (FONT_HOSTS.includes(url.hostname)) e.respondWith(fontsFromCache(e));
});

/* ---------- notifications ---------- */

const PATHS = ["home", "plan", "groups"]; // the same as push-logic.js, which a worker can't import
const pathOf = (p) => (PATHS.includes(p) ? p : "home");
const textOf = (v) => (typeof v === "string" ? v.trim() : "");
const OPEN = "pathletics-open"; // where a tap is left for app.js, which reads the same name

// Where a tap goes. A comment also says who wrote it and about which workout: the tag is "note" from
// the coach and "note-<student id>" from a student, and the body is the workout's name.
function targetOf(path, tag, body) {
  const from = tag === "note" ? "coach" : tag.startsWith("note-") ? tag.slice(5) : "";
  return from ? { path, from, day: body } : { path };
}

// An iPhone often opens the app on a tap without telling this file (WebKit bug 268797). So what's on
// screen is noted here, and app.js sees by itself which one is gone from the list: that one was tapped.
async function remember(tag, target) {
  try {
    const c = await caches.open(OPEN);
    await c.put(`./shown/${encodeURIComponent(tag)}`, new Response(JSON.stringify({ ...target, tag, id: Date.now() })));
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) if (w.url.startsWith(self.registration.scope)) w.postMessage({ type: "shown" });
  } catch { /* the tap itself may still get through */ }
}

// Whatever arrives, something is shown: an iPhone takes the permission away from a silent push.
self.addEventListener("push", (e) => {
  let d = null;
  try { d = e.data.json(); } catch { /* nothing, or not JSON */ }
  const tag = textOf(d?.tag);
  const target = targetOf(pathOf(d?.path), tag, textOf(d?.body));
  e.waitUntil(self.registration.showNotification(textOf(d?.title) || "Pathletics", {
    body: textOf(d?.body) || "Something new for you",
    ...(tag ? { tag, renotify: true } : {}),
    icon: "./icon-180.png",
    badge: "./icon-180.png",
    data: target,
  }).then(() => (tag ? remember(tag, target) : null)));
});

async function openAt({ path, from, day }) {
  const target = { path, ...(from ? { from, day } : {}), id: Date.now() };
  // A sleeping app can miss the message, and an iPhone opens a closed one without the part after the #:
  // the app finds this instead. It has to be there before the app opens.
  try { await (await caches.open(OPEN)).put("./open", new Response(JSON.stringify(target))); } catch { /* the message is enough */ }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Only a Pathletics window: other apps live on the same origin.
  const ours = windows.find((w) => w.url.startsWith(self.registration.scope));
  if (!ours) return self.clients.openWindow(`./#${path}${from ? `/${encodeURIComponent(from)}/${encodeURIComponent(day ?? "")}` : ""}`);
  try { await ours.focus(); } catch { /* not allowed to: it still goes to the tab */ }
  ours.postMessage({ type: "open", ...target });
}

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data;
  e.waitUntil(openAt({ ...d, path: pathOf(d?.path) }));
});
