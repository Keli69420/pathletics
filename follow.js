// Search and follow (Keli, Dec): Find people and groups, a person's page, the Following feed on
// Home, and the Private account switch in Settings. Server calls are in social.js, the pure parts
// in follow-logic.js (tested). Who can see what is decided by the server's rules; this file asks.

import { configured, me, rest, rpc, errText } from "./social.js";
import { cleanPost } from "./share-logic.js";
import { postHtml, avatarOf, fetchAvatars, words, openFoundGroup, POSTS, GROUP_ICON } from "./groups.js";
import {
  searchText, cleanPeople, cleanFindGroups, cleanProfile, cleanFollowerIds, validId, countText, SEARCH_MIN, SEARCH_MAX,
} from "./follow-logic.js";

export const followOn = configured;

const FEED_MAX = 30;
const FEED_EVERY_MS = 30000;
const SEARCH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>`;

let ctx = null;
export function initFollow(c) { ctx = c; }
const esc = (s) => ctx.esc(s);

// view: null (closed) | "find" | "person". back: where a person's page returns to ("find" or null).
// people is null until he has searched; groups is null while loading.
const F = { view: null, from: "", q: "", people: null, groups: null, error: "", note: "", seq: 0, back: null, person: null };
// Home's Following feed, kept for the person who is signed in.
const feed = { uid: "", list: null, ids: [], at: 0, busy: false, error: "" };
// The Private account switch: value is null until the server has said.
const priv = { uid: "", value: null, busy: false, saving: false, asked: 0, note: "" };

export const followOpen = () => F.view != null;
export function closeFollow() {
  F.view = null; F.people = null; F.groups = null; F.person = null; F.error = ""; F.note = ""; F.q = ""; F.back = null; F.from = ""; F.seq += 1;
}

const FROM = { home: "Home", groups: "Groups", profile: "Profile" };

/* ---------- drawing ---------- */

export function followHtml() {
  return `<section class="planpage market follow" id="fview">${viewHtml()}</section>`;
}

function viewHtml() {
  return F.view === "person" ? personHtml() : F.view === "followers" ? followersHtml() : findHtml();
}

const back = (act, label) => `<button type="button" class="back" data-act="${act}">${ctx.LEFT}<span>${esc(label)}</span></button>`;
const warn = () => (F.error ? `<p class="gwarn" role="alert">${esc(F.error)}</p>` : "");

function findHtml() {
  return `
    ${back("f-close", FROM[F.from] || "Back")}
    <header class="head"><h2 class="title">Find people and groups</h2></header>
    <form class="pform" data-form="f-search" role="search">
      <input class="pin psearch" name="q" type="search" maxlength="${SEARCH_MAX}" autocomplete="off" enterkeyhint="search" placeholder="Search by name" aria-label="Search people and groups" value="${esc(F.q)}">
    </form>
    <div id="fres">${resultsHtml()}</div>`;
}

function followBtn(p) {
  if (p.id === me()?.id) return "";
  return p.following
    ? `<button type="button" class="ghostbtn plain" data-act="f-follow" data-id="${p.id}" data-on="0" data-name="${esc(p.name)}">Following</button>`
    : `<button type="button" class="ghostbtn" data-act="f-follow" data-id="${p.id}" data-on="1" data-name="${esc(p.name)}">Follow</button>`;
}

function personRow(p) {
  return `
    <li class="mrow">
      <span class="avatar sm">${avatarOf(p)}</span>
      <button type="button" class="rtext gname" data-act="f-person" data-id="${p.id}" data-name="${esc(p.name)}"><b>${esc(p.name)}${p.id === me()?.id ? " (you)" : ""}</b></button>
      ${followBtn(p)}
    </li>`;
}

function groupRow(g) {
  const kind = g.kind === "coaching" ? "Coaching group" : "Friends group";
  return `
    <li class="mrow">
      <span class="gicon">${GROUP_ICON}</span>
      <span class="rtext"><b>${esc(g.name)}</b><small>${kind} · ${countText(g.members, "member", "members")}</small></span>
      ${g.joined
        ? `<button type="button" class="ghostbtn plain" data-act="f-opengroup" data-id="${g.id}">Open</button>`
        : `<button type="button" class="ghostbtn" data-act="f-join" data-id="${g.id}">Join</button>`}
    </li>`;
}

function resultsHtml() {
  const searched = Boolean(searchText(F.q));
  let people;
  if (F.people == null) people = `<p class="foot">Type at least ${SEARCH_MIN} letters of a name to find people.</p>`;
  else if (!F.people.length) people = `<p class="empty">No one found for "${esc(F.q)}".</p>`;
  else people = `<ul class="card rows">${F.people.map(personRow).join("")}</ul>`;
  let groups;
  if (F.groups == null) groups = F.error ? "" : `<p class="empty">Loading…</p>`;
  else if (!F.groups.length) groups = `<p class="empty">${searched ? `No public groups found for "${esc(F.q)}".` : "No public groups yet."}</p>`;
  else groups = `<ul class="card rows">${F.groups.map(groupRow).join("")}</ul>`;
  return `
    ${warn()}
    ${F.note ? `<p class="gnote" role="status">${esc(F.note)}</p>` : ""}
    <h2 class="sect">People</h2>
    ${people}
    <h2 class="sect">${searched ? "Groups" : "Top public groups"}</h2>
    ${groups}`;
}

function personHtml() {
  const p = F.person;
  if (!p) return "";
  const who = { id: p.id, name: p.name };
  const c = p.counts;
  let top;
  if (p.loaded && !c) {
    top = `<p class="empty">This account isn't available.</p>`;
  } else {
    top = `
      <div class="card info fperson">
        <span class="avatar">${avatarOf(who)}</span>
        <span class="rtext"><b>${esc(p.name)}</b><small>${c ? `${countText(c.followers, "follower", "followers")} · ${c.following} following` : "…"}</small></span>
      </div>
      ${p.id === me()?.id || !c ? "" : followBtnWide(p, c)}`;
  }
  let posts = "";
  if (c || !p.loaded) {
    posts = `<h2 class="sect">Shared with everyone</h2>${p.posts == null ? `<p class="empty">${F.error ? "" : "Loading…"}</p>`
      : p.posts.length ? `<ul class="acts">${p.posts.map((x) => postHtml(x, false, true)).join("")}</ul>`
      : `<p class="empty">Nothing shared with everyone yet.</p>`}`;
  }
  return `
    ${back("f-back", F.back === "find" ? "Find" : FROM[F.from] || "Back")}
    ${warn()}
    ${top}
    ${posts}`;
}

function followBtnWide(p, c) {
  return c.iFollow
    ? `<button type="button" class="ghostbtn plain fwide" data-act="f-follow" data-id="${p.id}" data-on="0" data-name="${esc(p.name)}" data-arm="Tap again to unfollow">Following</button>`
    : `<button type="button" class="cta fwide" data-act="f-follow" data-id="${p.id}" data-on="1" data-name="${esc(p.name)}">Follow</button>`;
}

function redraw() {
  if (!followOpen()) return;
  const res = F.view === "find" && document.getElementById("fres");
  if (res) { res.innerHTML = resultsHtml(); return; }
  const el = document.getElementById("fview");
  if (el) el.innerHTML = viewHtml();
}

/* ---------- his followers, on his profile ---------- */

const FL = { uid: "", list: null, at: 0, busy: false, error: "", removing: new Set() };

// The "Followers" row on his profile. Loads the list (at most every 30 s) so the count can show.
export function followersRowHtml() {
  const u = me();
  if (!followOn || !u) return "";
  if (FL.uid !== u.id) Object.assign(FL, { uid: u.id, list: null, at: 0, busy: false, error: "" });
  if (!FL.busy && Date.now() - FL.at > FEED_EVERY_MS) setTimeout(loadFollowers, 0);
  return `<ul class="card rows"><li><button type="button" class="row set" data-act="f-followers">
    <span class="rtext"><b>Followers</b></span><span class="val" id="fcount">${FL.list ? FL.list.length : ""}</span>${ctx.RIGHT}
  </button></li></ul>`;
}

async function loadFollowers() {
  const uid = me()?.id;
  if (!uid || FL.busy) return;
  FL.busy = true;
  FL.at = Date.now();
  try {
    const ids = cleanFollowerIds(await rest(`follows?select=follower,created_at&followee=eq.${uid}&order=created_at.desc&limit=200`));
    const names = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const rows = await rest(`profiles?select=id,name&id=in.(${ids.slice(i, i + 100).join(",")})`);
      for (const p of cleanPeople(rows)) names.set(p.id, p.name);
    }
    if (FL.uid !== uid) return;
    FL.list = ids.map((id) => ({ id, name: names.get(id) || "Member" }));
    FL.error = "";
    fetchAvatars(ids, redraw);
  } catch (e) {
    if (FL.uid === uid) FL.error = words(e);
  } finally {
    FL.busy = false;
    const el = document.getElementById("fcount");
    if (el && FL.list) el.textContent = FL.list.length;
    redraw();
  }
}

function followersHtml() {
  const rows = (FL.list || []).map((p) => `
    <li class="mrow">
      <span class="avatar sm">${avatarOf(p)}</span>
      <span class="rtext"><b>${esc(p.name)}</b></span>
      <button type="button" class="ghostbtn plain" data-act="f-removefollower" data-id="${p.id}"${FL.removing.has(p.id) ? " disabled" : ""}>Remove</button>
    </li>`).join("");
  return `
    ${back("f-close", FROM[F.from] || "Back")}
    <header class="head"><h2 class="title">Followers</h2></header>
    ${warn()}${FL.error ? `<p class="gwarn" role="alert">${esc(FL.error)}</p>` : ""}
    ${FL.list == null ? (FL.error ? "" : `<p class="empty">Loading…</p>`)
      : FL.list.length ? `<ul class="card rows">${rows}</ul><p class="foot">Removing someone also stops them following you again.</p>`
      : `<p class="empty">No followers yet.</p>`}`;
}

async function removeFollower(btn) {
  const id = btn.dataset.id;
  if (!validId(id) || FL.removing.has(id) || !FL.list) return;
  if (!ctx.armed(btn, "Tap again to remove")) return;
  FL.removing.add(id);
  const was = FL.list;
  FL.list = was.filter((p) => p.id !== id);
  F.error = "";
  redraw();
  try {
    await rpc("remove_follower", { p_user: id });
  } catch (e) {
    FL.list = was;
    F.error = words(e);
  } finally {
    FL.removing.delete(id);
    redraw();
  }
}

/* ---------- Find people and groups ---------- */

function openFind() {
  F.view = "find";
  F.from = ctx.page();
  F.q = "";
  F.people = null;
  F.groups = null;
  F.error = "";
  F.note = "";
  F.back = null;
  ctx.render();
  ctx.toTop();
  search();
}

async function search() {
  const n = ++F.seq;
  const q = searchText(F.q);
  F.error = "";
  try {
    const [people, groups] = await Promise.all([
      q ? rpc("search_people", { p_q: q }) : Promise.resolve(null),
      rpc("search_groups", { p_q: q }),
    ]);
    if (n !== F.seq || F.view !== "find") return;
    F.people = people == null ? null : cleanPeople(people);
    F.groups = cleanFindGroups(groups);
    redraw();
    fetchAvatars((F.people || []).map((p) => p.id), redraw);
  } catch (e) {
    if (n !== F.seq || F.view !== "find") return;
    F.error = words(e);
    F.groups ??= [];
    redraw();
  }
}

export function followSubmit(form) {
  if (form.dataset.form !== "f-search") return;
  const raw = String(new FormData(form).get("q") || "").trim();
  F.q = raw;
  // Too short to search: say so, and show the top groups again rather than an empty list.
  F.note = raw && !searchText(raw) ? `Type at least ${SEARCH_MIN} letters.` : "";
  F.groups = null;
  if (!searchText(raw)) F.people = null;
  redraw();
  search();
}

/* ---------- a person's page ---------- */

function openPerson(id, name, from) {
  if (!validId(id)) return;
  F.back = from === "find" ? "find" : null;
  F.view = "person";
  if (!F.from) F.from = ctx.page();
  F.error = "";
  F.person = { id, name: String(name || "Member").slice(0, 40), counts: null, posts: null, loaded: false };
  ctx.render();
  ctx.toTop();
  loadPerson(id);
}

async function loadPerson(id) {
  const n = ++F.seq;
  try {
    const [counts, posts] = await Promise.all([
      rpc("person", { p_user: id }),
      rest(`posts?select=${POSTS}&audience=eq.everyone&author=eq.${id}&order=created_at.desc&limit=${FEED_MAX}`),
    ]);
    if (n !== F.seq || F.person?.id !== id) return;
    F.person.counts = cleanProfile(counts);
    if (F.person.counts) F.person.name = F.person.counts.name;
    F.person.posts = (posts || []).map(cleanPost).filter(Boolean);
    F.person.loaded = true;
    redraw();
    fetchAvatars([id, ...F.person.posts.map((p) => p.author?.id)], redraw);
  } catch (e) {
    if (n !== F.seq || F.person?.id !== id) return;
    F.error = words(e);
    F.person.loaded = false;
    F.person.posts ??= [];
    redraw();
  }
}

/* ---------- following and unfollowing ---------- */

// Shown at once on every list that has this person; put back if the server says no.
function mark(id, on) {
  for (const p of F.people || []) if (p.id === id) p.following = on;
  const c = F.person?.id === id ? F.person.counts : null;
  if (c && c.iFollow !== on) { c.iFollow = on; c.followers = Math.max(0, c.followers + (on ? 1 : -1)); }
  if (on) { if (!feed.ids.includes(id)) feed.ids.push(id); } else feed.ids = feed.ids.filter((x) => x !== id);
  feed.at = 0; // Home reloads its feed the next time it draws
}

const following = new Set(); // people whose follow or unfollow is on its way
async function setFollow(btn) {
  const id = btn.dataset.id;
  const on = btn.dataset.on === "1";
  if (!validId(id) || btn.disabled || following.has(id)) return;
  if (!on && !ctx.armed(btn, btn.dataset.arm || "Tap again")) return;
  following.add(id);
  mark(id, on);
  F.error = "";
  redraw();
  const off = (b) => { for (const x of document.querySelectorAll('[data-act="f-follow"]')) if (x.dataset.id === id) x.disabled = b; };
  off(true);
  try {
    await rpc(on ? "follow" : "unfollow", { p_user: id });
  } catch (e) {
    mark(id, !on);
    F.error = words(e);
  } finally {
    following.delete(id);
    redraw();
    off(false);
  }
}

/* ---------- Home: the Following feed ---------- */

// The section on Home. Loads when it is drawn, and at most every 30 seconds.
export function followingHtml() {
  const u = me();
  if (!u) return "";
  if (feed.uid !== u.id) Object.assign(feed, { uid: u.id, list: null, ids: [], at: 0, busy: false, error: "" });
  if (!feed.busy && Date.now() - feed.at > FEED_EVERY_MS) setTimeout(loadFeed, 0);
  return `<h2 class="sect">Following</h2><div id="hfeed">${feedBody()}</div>`;
}

function feedBody() {
  if (feed.list == null) return `<p class="empty">${feed.error ? esc(feed.error) : "Loading…"}</p>`;
  const err = feed.error ? `<p class="foot">${esc(feed.error)}</p>` : "";
  if (!feed.list.length) {
    return `${err}<p class="empty">${feed.ids.length ? "Nothing shared yet by the people you follow." : "Follow people to see their workouts here."}</p>
      <ul class="card rows"><li><button type="button" class="row add" data-act="f-find"><span class="gicon plus" aria-hidden="true">${SEARCH_ICON}</span><span class="rtext"><b>Find people</b></span></button></li></ul>`;
  }
  return `${err}<ul class="acts">${feed.list.map((p) => postHtml(p, false, true)).join("")}</ul>`;
}

function redrawFeed() {
  const el = document.getElementById("hfeed");
  if (el) el.innerHTML = feedBody();
}

async function loadFeed() {
  const uid = me()?.id;
  if (!uid || feed.busy) return;
  feed.busy = true;
  feed.at = Date.now();
  try {
    const posts = await rest(`rpc/following_feed?select=${POSTS}`, { method: "POST", body: {} });
    const list = (posts || []).map(cleanPost).filter(Boolean);
    const ids = [...new Set(list.map((p) => p.author?.id).filter(Boolean))];
    if (feed.uid !== uid) return;
    feed.ids = ids;
    feed.list = list;
    feed.error = "";
    redrawFeed();
    fetchAvatars(list.map((p) => p.author?.id), redrawFeed);
  } catch (e) {
    if (feed.uid !== uid) return;
    feed.error = errText(e);
    redrawFeed();
  } finally {
    feed.busy = false;
  }
}

/* ---------- Settings → Data & privacy: Private account ---------- */

export function privacyHtml() {
  const u = me();
  if (!followOn || !u) return "";
  if (priv.uid !== u.id) Object.assign(priv, { uid: u.id, value: null, busy: false, saving: false, asked: 0, note: "" });
  if (priv.value == null && !priv.busy && Date.now() - priv.asked > 10000) setTimeout(loadPrivate, 0);
  const on = priv.value === true;
  return `
    <h2 class="sect">Account</h2>
    <ul class="card rows">
      <li><button type="button" class="row" role="switch" aria-checked="${on}" data-act="f-private"${priv.value == null || priv.saving ? " disabled" : ""}>
        <span class="rtext"><b>Private account</b></span>
        <span class="pswitch${on ? " on" : ""}" aria-hidden="true"><i></i></span>
      </button></li>
    </ul>
    <p class="foot">Private: you don't show up in search and nobody new can follow you. People who already follow you still do, and posts you share with everyone stay visible.</p>
    ${priv.note ? `<p class="formerr" role="alert">${esc(priv.note)}</p>` : ""}`;
}

async function loadPrivate() {
  const uid = me()?.id;
  if (!uid) return;
  priv.asked = Date.now();
  priv.busy = true;
  try {
    const rows = await rest(`profiles?select=private&id=eq.${uid}`);
    if (priv.uid !== uid) return;
    priv.value = rows?.[0]?.private === true;
  } catch { /* asked again the next time the page draws */ } finally { priv.busy = false; }
  if (priv.uid === uid && priv.value != null) ctx.render();
}

async function togglePrivate() {
  const uid = me()?.id;
  if (!uid || priv.value == null || priv.saving) return;
  priv.saving = true;
  const on = !priv.value;
  priv.value = on;
  priv.note = "";
  ctx.render(); // the switch is disabled while it saves
  try {
    const rows = await rest(`profiles?id=eq.${uid}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: { private: on } });
    if (!Array.isArray(rows) || !rows.length) throw new Error("not saved");
  } catch (e) {
    priv.value = !on;
    priv.note = e?.kind ? words(e) : "Couldn't save that. Try again.";
  }
  priv.saving = false;
  if (priv.uid === uid) ctx.render();
}

/* ---------- tapping ---------- */

export async function followClick(act, btn) {
  if (act === "f-find") return openFind();
  if (act === "f-followers") {
    F.view = "followers"; F.from = ctx.page(); F.error = ""; F.back = null;
    FL.at = 0; // look again when he opens it
    ctx.render(); ctx.toTop(); loadFollowers();
    return;
  }
  if (act === "f-removefollower") return removeFollower(btn);
  if (act === "f-close") { closeFollow(); ctx.render(); ctx.toTop(); return; }
  if (act === "f-person") return openPerson(btn.dataset.id, btn.dataset.name, F.view === "find" ? "find" : "");
  if (act === "f-back") {
    if (F.back === "find") { F.view = "find"; F.person = null; F.error = ""; ctx.render(); ctx.toTop(); return; }
    closeFollow(); ctx.render(); ctx.toTop();
    return;
  }
  if (act === "f-follow") return setFollow(btn);
  if (act === "f-private") return togglePrivate();
  if (act === "f-opengroup") {
    const g = F.groups?.find((x) => x.id === btn.dataset.id);
    closeFollow();
    if (g) openFoundGroup(g);
    return;
  }
  if (act === "f-join") {
    const g = F.groups?.find((x) => x.id === btn.dataset.id);
    if (!g || btn.disabled) return;
    btn.disabled = true;
    F.error = "";
    try {
      await rpc("join_public_group", { p_group: g.id });
      g.joined = true;
      g.members += 1;
      F.note = `You joined ${g.name}.`;
    } catch (e) {
      F.note = "";
      F.error = words(e);
    }
    redraw();
  }
}
