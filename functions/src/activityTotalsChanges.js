// My totals keeps each closed year's tallies (src/utils/activityTotals.js in the app). This marks the years a
// life-event write can change, in lifeCalendars/{calendarId}/activityTotalsChanges/{year}, so the app rebuilds a kept
// year whose mark has moved since it was built. It runs on every write to lifeEvents, whoever makes it: ingestion,
// edits, deletes and restores in the app, and scripts.

// The app reads 8 days either side of a year with it (TOTALS_MARGIN_MS); one more day leaves room for time zones.
const MARGIN_MS = 9 * 24 * 3600 * 1000;
// A mark is written at most once a minute per year, so a bulk import doesn't write the same document thousands of
// times. The app only keeps a rebuilt year once its mark is 30 minutes old, so a change inside that minute is never
// missing from a kept year.
const THROTTLE_MS = 60 * 1000;
const TIME_ZONE = "America/Toronto";
const MAX_YEARS = 200;

const yearFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric" });

function toMillis(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** The time a life event covers, from the fields the app reads its start and end from. */
function eventSpanMs(data) {
  if (!data) return null;
  const starts = [data.occurredAt, data.startAt, data.displayAt].map(toMillis).filter(Number.isFinite);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const duration = Number(data.durationSeconds);
  const ends = [
    ...starts,
    toMillis(data.endAt),
    Number.isFinite(duration) && duration > 0 ? start + (duration * 1000) : null
  ].filter(Number.isFinite);
  return [start, Math.max(...ends)];
}

function yearOf(ms) {
  return Number(yearFormatter.format(new Date(ms)));
}

/** The Toronto years whose totals a write can change: every year within the margin of the event, before or after. */
function touchedTotalsYears(before, after) {
  const years = new Set();
  [before, after].map(eventSpanMs).filter(Boolean).forEach(([start, end]) => {
    const first = yearOf(start - MARGIN_MS);
    const last = Math.min(yearOf(end + MARGIN_MS), first + MAX_YEARS);
    for (let year = first; year <= last; year += 1) years.add(year);
  });
  return [...years].sort((left, right) => left - right);
}

async function markActivityTotalsChanged(db, calendarId, before, after, nowMs = Date.now()) {
  const years = touchedTotalsYears(before, after);
  const marks = db.collection("lifeCalendars").doc(calendarId).collection("activityTotalsChanges");
  const marked = [];
  for (const year of years) {
    const ref = marks.doc(String(year));
    const current = await ref.get();
    const last = current.exists ? Number(current.get("changedAtMs")) : NaN;
    if (Number.isFinite(last) && nowMs >= last && nowMs - last < THROTTLE_MS) continue;
    await ref.set({ year, changedAtMs: nowMs }, { merge: true });
    marked.push(year);
  }
  return { years, marked };
}

module.exports = {
  MARGIN_MS,
  THROTTLE_MS,
  eventSpanMs,
  markActivityTotalsChanged,
  touchedTotalsYears
};
