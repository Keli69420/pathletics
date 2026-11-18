// The numbers on the Home tab. Pure, so they can be tested without a browser.
import { weeksAgo, hasValues } from "./logic.js";

// A workout counts once it has a date and a number in it: the same rule as the totals on his profile
// (allTimeTotals in logic.js), so the two never disagree.
const saved = (logs) => Object.values(logs || {}).filter((l) => l && l.date && hasValues(l));

// Weeks in a row with at least one saved workout. This week counts if it has one; if it has
// none yet, the streak still counts up to last week. It only breaks when a whole week has none.
export function weekStreak(logs, today) {
  const weeks = new Set(saved(logs).map((l) => weeksAgo(l.date, today)).filter((n) => n >= 0));
  let n = weeks.has(0) ? 0 : 1;
  let streak = 0;
  while (weeks.has(n)) { streak += 1; n += 1; }
  return streak;
}

export const totalWorkouts = (logs) => saved(logs).length;

// Workouts and sets saved this week.
export function thisWeek(logs, today) {
  let workouts = 0;
  let sets = 0;
  for (const l of saved(logs)) {
    if (weeksAgo(l.date, today) !== 0) continue;
    workouts += 1;
    sets += Object.values(l.vals).reduce((s, arr) => s + arr.filter((v) => v != null).length, 0);
  }
  return { workouts, sets };
}
