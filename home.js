// The Home tab: your streak, this week, what's next, and the Following feed. app.js hands over
// the helpers and his data in initHome().
import { weekStreak, totalWorkouts, thisWeek } from "./home-logic.js";
import { groupsOn, accountValue } from "./groups.js";
import { followingHtml } from "./follow.js";
import { fromCoachHtml, takeNote } from "./notes.js";
import { pushCardHtml } from "./push.js";
import { isSharing } from "./coach.js";
import { SOCIAL } from "./config.js";

let ctx = null;
export function initHome(c) { ctx = c; }

const FLAME = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 2.5c.5 3-1.5 4.6-3 6.3C7.5 10.5 6.5 12 6.5 14.3a5.5 5.5 0 0 0 11 0c0-2-.9-3.4-2-4.6-.3 1.2-1 2-1.9 2.3.5-3.2-.4-6.6-1.6-9.5z" fill="currentColor"/></svg>`;

const streakCard = () => {
  const { logs, today } = ctx.data();
  const n = weekStreak(logs, today);
  return `
    <div class="card metric pink">
      <h3 class="ctitle">Your streak</h3>
      <p class="big">${n ? FLAME : ""}<b class="num">${n}</b><small class="unit">${n === 1 ? "week" : "weeks"}</small></p>
      <p class="clabel">Total workouts <b class="num">${totalWorkouts(logs)}</b></p>
    </div>`;
};

const weekCards = () => {
  const { logs, today } = ctx.data();
  const w = thisWeek(logs, today);
  const card = (title, hue, v) => `
    <div class="card metric ${hue}">
      <h3 class="ctitle">${title}</h3>
      <p class="clabel">This week</p>
      <p class="big"><b class="num">${v}</b></p>
    </div>`;
  return `<div class="grid2">${card("Workouts", "sky", w.workouts)}${card("Sets", "lime", w.sets)}</div>`;
};

// The next workout of his plan, or a way to pick a plan.
const upNextHtml = () => {
  const s = ctx.next();
  const row = s?.done
    ? `<button type="button" class="row" data-act="h-go" data-to="plan"><span class="rtext"><b>Plan finished</b><small>Pick what to train next</small></span>${ctx.RIGHT}</button>`
    : s
    ? `<button type="button" class="row" data-act="h-go" data-to="today"><span class="rtext"><b>${ctx.esc(s.day)}</b><small>${ctx.esc(s.week)}</small></span>${ctx.RIGHT}</button>`
    : `<button type="button" class="row" data-act="h-go" data-to="plan"><span class="rtext"><b>Pick a plan</b><small>Choose what to train</small></span>${ctx.RIGHT}</button>`;
  return `<h2 class="sect">Up next</h2><ul class="card rows"><li>${row}</li></ul>`;
};

// The feed: posts shared with everyone by the people he follows (follow.js). Nothing when signed out
// or while the social part is off.
export function feedHtml() {
  if (!SOCIAL || !groupsOn || accountValue() !== "Signed in") return "";
  return followingHtml();
}

export function homeHtml() {
  return `
    <section class="home">
      <header class="head">
        <p class="eyebrow">${ctx.esc(ctx.longDate())}</p>
        <h2 class="title">Home</h2>
      </header>
      ${groupsOn ? pushCardHtml(isSharing()) : ""}
      ${streakCard()}
      ${weekCards()}
      ${groupsOn ? fromCoachHtml() : ""}
      ${upNextHtml()}
      ${feedHtml()}
    </section>`;
}

// Taps on Home rows: go to a tab, or to the workout a coach wrote about.
export function homeClick(act, btn) {
  if (act === "h-go") ctx.goTo(btn.dataset.to);
  if (act === "h-note") {
    const n = takeNote(btn.dataset.id);
    if (!n || !ctx.openWorkout(n.date, n.day)) ctx.render(); // not on this phone: just read
  }
}
