// Makes the app open with no signal. Always tries for the newest version first, so a
// changed plan reaches the phone the next time it opens with signal, and falls back to
// the saved copy after 1.5 s so a bad gym signal can't hang it. Proven on Yapp.
// Only the page's own files and fonts pass through here. The client's logs never do, and neither
// does anything to or from the Groups server: that's another address, and goes straight out.
const CACHE = "coach-v18";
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

// Whatever arrives, something is shown: an iPhone takes the permission away from a silent push.
self.addEventListener("push", (e) => {
  let d = null;
  try { d = e.data.json(); } catch { /* nothing, or not JSON */ }
  const tag = textOf(d?.tag);
  e.waitUntil(self.registration.showNotification(textOf(d?.title) || "Pathletics", {
    body: textOf(d?.body) || "Something new for you",
    ...(tag ? { tag, renotify: true } : {}),
    icon: "./icon-180.png",
    badge: "./icon-180.png",
    data: { path: pathOf(d?.path) },
  }));
});

async function openAt(path) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Only a Pathletics window: other apps live on the same origin.
  const ours = windows.find((w) => w.url.startsWith(self.registration.scope));
  if (!ours) return self.clients.openWindow(`./#${path}`);
  try { await ours.focus(); } catch { /* not allowed to: it still goes to the tab */ }
  ours.postMessage({ type: "open", path });
}

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(openAt(pathOf(e.notification.data?.path)));
});
