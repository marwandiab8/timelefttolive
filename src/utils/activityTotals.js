// My totals without reading every life event each time. Each closed year's tallies are built once, kept in
// lifeCalendars/{id}/activityTotals/{version}_{year}, and merged with the open years, which are read live.
// A Cloud Function (functions/src/activityTotalsChanges.js) marks the years a life-event write can change in
// lifeCalendars/{id}/activityTotalsChanges/{year}; a kept year is rebuilt when its mark has moved since it was built,
// or when the tally code has changed (the version). See docs/activity-dashboard.md, "My totals".
import {
  APP_TIMEZONE,
  buildActivityTallies,
  compareActivityTallies,
  getDateIdInTimezone,
  getLocalDateId,
  getPeriodBounds,
  shiftPeriodDate,
  toJsDate
} from './lifeEventUtils.js';

// Events this far either side of a year are read with it, so a stay that began before the year, or ends after it,
// pairs exactly as it does when everything is loaded. It covers the longest open stretch (Home, 7 days) plus a day.
export const TOTALS_MARGIN_MS = 8 * 24 * 3600 * 1000;
// A rebuilt year is only kept when its change mark is at least this old. The trigger writes a mark at most once a
// minute, so a change made in the minute after a mark may not move it; waiting this long (which also allows for a
// device clock being off) means no such change can be missing from what was read.
export const TOTALS_SETTLE_MS = 30 * 60 * 1000;
// Timestamp's minimum: an occurredAt >= this query leaves out events with no date, which sort before every date.
export const EARLIEST_OCCURRED_AT_MS = -62135596800000;

function yearOf(date, timeZone) {
  return Number(getDateIdInTimezone(date, timeZone).slice(0, 4));
}

export function getTotalsYearBounds(year, timeZone = APP_TIMEZONE) {
  return getPeriodBounds('year', `${String(year).padStart(4, '0')}-01-01`, timeZone);
}

function isClosedYear(year, now, timeZone) {
  const bounds = getTotalsYearBounds(year, timeZone);
  return Boolean(bounds) && bounds.end.getTime() + TOTALS_MARGIN_MS <= now.getTime();
}

/** The years whose totals can be kept: the first event's year up to the last year nothing current can change. */
export function getClosedTotalsYears(firstEventAt, now = new Date(), timeZone = APP_TIMEZONE) {
  const first = toJsDate(firstEventAt);
  if (!first) return [];
  const years = [];
  for (let year = yearOf(first, timeZone); isClosedYear(year, now, timeZone); year += 1) years.push(year);
  return years;
}

/** The part of All time that is read live: from the first year that isn't closed to the end of today. */
export function getOpenTotalsBounds(now = new Date(), timeZone = APP_TIMEZONE) {
  let year = yearOf(now, timeZone);
  if (!isClosedYear(year - 1, now, timeZone)) year -= 1;
  const tomorrow = shiftPeriodDate(getLocalDateId(now, timeZone), 'day', 1, timeZone);
  return {
    start: getTotalsYearBounds(year, timeZone).start,
    end: getPeriodBounds('day', tomorrow, timeZone).start,
    timezone: timeZone
  };
}

export function isTotalsMarkSettled(changeMark, now = new Date()) {
  return changeMark === null || now.getTime() - changeMark >= TOTALS_SETTLE_MS;
}

const millis = (value) => toJsDate(value)?.getTime() ?? null;

/**
 * Tallies for one stretch of time in a form that can be stored and merged: plain numbers and strings, plus the ids
 * of the sessions cut by either edge, so a stay that runs across New Year is counted once when years are merged.
 * `events` must include everything within TOTALS_MARGIN_MS of the bounds.
 */
export function buildTotalsSegment(events, bounds, options = {}) {
  const start = bounds.start.getTime();
  const end = bounds.end.getTime();
  const tallies = buildActivityTallies(events, { ...options, range: bounds }).map((tally) => ({
    label: tally.label,
    detailLabel: tally.detailLabel || tally.label,
    color: tally.color ?? null,
    icon: tally.icon ?? null,
    totalSeconds: tally.totalSeconds,
    sessionCount: tally.sessionCount,
    entryCount: tally.entryCount,
    dayCount: tally.dayCount,
    incompleteCount: tally.incompleteCount,
    activeCount: tally.activeCount,
    firstAtMs: millis(tally.firstAt),
    lastAtMs: millis(tally.lastAt),
    firstDateId: tally.firstDateId,
    latestDateId: tally.latestDateId,
    timed: tally.timed,
    point: tally.point,
    // Counted sessions (they have an end) that touch an edge: the only ones another segment can also hold.
    edgeSessionIds: tally.sessions
      .filter((session) => session.endAt && (session.startAt.getTime() <= start || session.endAt.getTime() >= end))
      .map((session) => String(session.id))
  }));
  return { startMs: start, endMs: end, tallies };
}

/** A closed year's kept totals: the document stored in activityTotals. */
export function buildTotalsYearSummary(events, year, { version, changeMark = null, timeZone = APP_TIMEZONE, ...options } = {}) {
  const bounds = getTotalsYearBounds(year, timeZone);
  return {
    year,
    version,
    changeMark,
    eventCount: events.length,
    ...buildTotalsSegment(events, bounds, { ...options, timeZone })
  };
}

/** Segments (in any order) merged into the tallies My totals shows, as buildActivityTallies would return them. */
export function mergeTotalsSegments(segments) {
  const merged = new Map();
  const edgeIds = new Map();
  [...segments].sort((left, right) => left.startMs - right.startMs).forEach((segment) => {
    (segment.tallies || []).forEach((tally) => {
      const seen = edgeIds.get(tally.label) || new Set();
      const ids = tally.edgeSessionIds || [];
      const repeated = ids.filter((id) => seen.has(id)).length;
      ids.forEach((id) => seen.add(id));
      edgeIds.set(tally.label, seen);
      const current = merged.get(tally.label);
      if (!current) {
        merged.set(tally.label, { ...tally, sessionCount: tally.sessionCount - repeated });
        return;
      }
      current.totalSeconds += tally.totalSeconds;
      current.sessionCount += tally.sessionCount - repeated;
      current.entryCount += tally.entryCount;
      current.dayCount += tally.dayCount;
      current.incompleteCount += tally.incompleteCount;
      current.activeCount += tally.activeCount;
      // Every value a segment holds lies inside its bounds, so the later segment's last time is the latest.
      if (current.firstAtMs === null) current.firstAtMs = tally.firstAtMs;
      if (tally.lastAtMs !== null) current.lastAtMs = tally.lastAtMs;
      if (!current.firstDateId) current.firstDateId = tally.firstDateId;
      if (tally.latestDateId) current.latestDateId = tally.latestDateId;
      current.timed = current.timed || tally.timed;
      current.point = current.point || tally.point;
    });
  });
  return [...merged.values()].map(({ edgeSessionIds, firstAtMs, lastAtMs, ...tally }) => ({
    ...tally,
    reliableSessionCount: tally.sessionCount,
    averageSeconds: tally.sessionCount ? tally.totalSeconds / tally.sessionCount : 0,
    firstAt: firstAtMs === null ? null : new Date(firstAtMs),
    lastAt: lastAtMs === null ? null : new Date(lastAtMs),
    sessions: []
  })).sort(compareActivityTallies);
}

/**
 * The closed years' totals, rebuilding (and keeping, when allowed) any year that is missing, built by other tally
 * code, or changed since. `store` reads and writes Firestore for the app (src/hooks/useCalendar.js) or a script
 * (scripts/rebuildActivityTotals.js):
 *   firstEventAt() -> Date | null          readSummaries(version) -> Map(year -> summary)
 *   readMarks() -> Map(year -> changedAtMs) readEvents(start, end) -> events with occurredAt in [start, end)
 *   saveSummary(summary)
 */
export async function loadClosedTotals(store, { version, now = new Date(), timeZone = APP_TIMEZONE, save = true, ...options }) {
  const years = getClosedTotalsYears(await store.firstEventAt(), now, timeZone);
  const result = { years, segments: [], rebuilt: [], saved: [], unsettled: [], saveErrors: [] };
  if (!years.length) return result;
  // The marks are read before any events, so a change made while a year is being read moves its mark past the one
  // the rebuilt year is kept with.
  const [summaries, marks] = await Promise.all([store.readSummaries(version), store.readMarks()]);
  for (const year of years) {
    const changeMark = marks.get(year) ?? null;
    const kept = summaries.get(year);
    if (kept && (kept.changeMark ?? null) === changeMark) {
      result.segments.push(kept);
      continue;
    }
    const bounds = getTotalsYearBounds(year, timeZone);
    const events = await store.readEvents(
      new Date(bounds.start.getTime() - TOTALS_MARGIN_MS),
      new Date(bounds.end.getTime() + TOTALS_MARGIN_MS)
    );
    const summary = buildTotalsYearSummary(events, year, { ...options, version, changeMark, timeZone, now });
    result.segments.push(summary);
    result.rebuilt.push(year);
    if (!save) continue;
    if (!isTotalsMarkSettled(changeMark, now)) {
      result.unsettled.push(year);
      continue;
    }
    try {
      await store.saveSummary(summary);
      result.saved.push(year);
    } catch (error) {
      result.saveErrors.push({ year, message: error?.message || String(error) });
    }
  }
  return result;
}
