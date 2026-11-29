import { describe, expect, it } from 'vitest';
import { buildActivityTallies, getActivityTallyRange, toJsDate } from './lifeEventUtils.js';
import {
  TOTALS_MARGIN_MS,
  TOTALS_SETTLE_MS,
  buildTotalsSegment,
  buildTotalsYearSummary,
  getClosedTotalsYears,
  getOpenTotalsBounds,
  getTotalsYearBounds,
  loadClosedTotals,
  mergeTotalsSegments
} from './activityTotals.js';

const boundary = (id, eventType, activityFamily, occurredAt) => ({
  id, sourceRecordId: id, sourceApp: 'gridlineai', timeLeftUserId: 'u1', eventClass: 'activity_boundary', eventType, activityFamily, occurredAt
});
const stay = (id, placeActivity, startAt, endAt) => ({
  id,
  sourceRecordId: `lc:${id}`,
  sourceApp: 'lc_export',
  timeLeftUserId: 'u1',
  eventType: 'place_stay',
  eventClass: 'completed_activity',
  activityFamily: 'place_stay',
  categoryId: placeActivity,
  title: placeActivity,
  occurredAt: startAt,
  startAt,
  endAt,
  durationSeconds: (Date.parse(endAt) - Date.parse(startAt)) / 1000,
  metadata: { placeActivity }
});
const sleep = (id, startAt, endAt, hours) => ({
  id, sourceRecordId: id, sourceApp: 'gridlineai', timeLeftUserId: 'u1', eventType: 'sleep_session', eventClass: 'activity_boundary',
  activityFamily: 'sleep', categoryId: 'sleep', title: 'Slept', occurredAt: startAt, startAt, endAt, metrics: { totalSleepHours: hours }
});
const moment = (id, occurredAt) => ({ id, sourceEventId: id, eventType: 'start_spotify', activityFamily: 'spotify', occurredAt });

// Three closed years and the open one, with stretches across each New Year (Home 2023-24 by arrival and departure,
// a Vacation stay 2024-25, sleep across midnight, Home 2025-26 into the open year) and a Home stretch still running.
const NOW = new Date('2026-03-01T17:00:00Z');
const EVENTS = [
  boundary('drive-1-start', 'start_drive', 'drive', '2023-02-10T13:00:00Z'),
  boundary('drive-1-finish', 'finish_drive', 'drive', '2023-02-10T13:40:00Z'),
  { id: 'darts', sourceRecordId: 'sessions/1', sourceApp: 'DartstRacker2026', eventType: 'darts_practice', activityFamily: 'darts', categoryId: 'dartsRecord', eventClass: 'completed_activity', title: 'Darts practice', occurredAt: '2023-05-03T23:00:00Z', startAt: '2023-05-03T23:00:00Z', endAt: '2023-05-03T23:40:00Z', durationSeconds: 2400 },
  moment('play-2023', '2023-07-01T15:00:00Z'),
  stay('work-2023', 'Work', '2023-11-14T13:00:00Z', '2023-11-14T21:00:00Z'),
  boundary('home-a', 'arrive_home', 'home', '2023-12-30T23:00:00Z'),
  boundary('home-l', 'leave_home', 'home', '2024-01-02T13:00:00Z'),
  stay('work-2024', 'Work', '2024-03-05T13:00:00Z', '2024-03-05T21:00:00Z'),
  boundary('work-arrive-only', 'arrive_work', 'work', '2024-06-12T12:00:00Z'),
  boundary('home-2024-a', 'arrive_home', 'home', '2024-06-12T22:00:00Z'),
  boundary('home-2024-l', 'leave_home', 'home', '2024-06-13T12:00:00Z'),
  stay('vacation', 'Vacation', '2024-12-28T15:00:00Z', '2025-01-03T20:00:00Z'),
  sleep('sleep-1', '2024-12-31T04:00:00Z', '2024-12-31T12:00:00Z', 7.5),
  sleep('sleep-2', '2025-01-01T04:00:00Z', '2025-01-01T12:00:00Z', 7.8),
  moment('play-2025', '2025-08-01T15:00:00Z'),
  stay('work-2025', 'Work', '2025-09-09T13:00:00Z', '2025-09-09T21:30:00Z'),
  boundary('home-2025-a', 'arrive_home', 'home', '2025-12-30T23:00:00Z'),
  boundary('home-2025-l', 'leave_home', 'home', '2026-01-02T13:00:00Z'),
  stay('work-2026', 'Work', '2026-02-10T14:00:00Z', '2026-02-10T22:00:00Z'),
  boundary('home-now', 'arrive_home', 'home', '2026-02-28T23:00:00Z')
];
const OPTIONS = { calendarId: 'cal-1', ownerUid: 'u1', includeActive: true, now: NOW };

// What a Firestore query on occurredAt over [start - margin, end + margin) returns.
function eventsAround(start, end) {
  return EVENTS.filter((event) => {
    const at = toJsDate(event.occurredAt).getTime();
    return at >= start.getTime() - TOTALS_MARGIN_MS && at < end.getTime() + TOTALS_MARGIN_MS;
  });
}

const comparable = (tally) => ({
  label: tally.label,
  totalSeconds: tally.totalSeconds,
  sessionCount: tally.sessionCount,
  reliableSessionCount: tally.reliableSessionCount,
  entryCount: tally.entryCount,
  dayCount: tally.dayCount,
  averageSeconds: tally.averageSeconds,
  incompleteCount: tally.incompleteCount,
  activeCount: tally.activeCount,
  firstAt: tally.firstAt ? tally.firstAt.getTime() : null,
  lastAt: tally.lastAt ? tally.lastAt.getTime() : null,
  firstDateId: tally.firstDateId,
  latestDateId: tally.latestDateId,
  timed: tally.timed,
  point: tally.point,
  color: tally.color,
  icon: tally.icon
});

function hasUndefined(value) {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasUndefined);
  if (value && typeof value === 'object') return Object.values(value).some(hasUndefined);
  return false;
}

function fakeStore({ summaries = new Map(), marks = new Map(), failSave = false } = {}) {
  const store = {
    reads: [],
    saved: [],
    async firstEventAt() { return toJsDate(EVENTS[0].occurredAt); },
    async readSummaries(version) { return new Map([...summaries].filter(([, summary]) => summary.version === version)); },
    async readMarks() { return new Map(marks); },
    async readEvents(start, end) {
      store.reads.push(start.toISOString());
      return EVENTS.filter((event) => {
        const at = toJsDate(event.occurredAt).getTime();
        return at >= start.getTime() && at < end.getTime();
      });
    },
    async saveSummary(summary) {
      if (failSave) throw new Error('Missing or insufficient permissions.');
      const stored = JSON.parse(JSON.stringify(summary));
      store.saved.push(stored.year);
      summaries.set(stored.year, stored);
    }
  };
  return store;
}

describe('My totals from kept years', () => {
  it('closes a year once its end plus the margin has passed, and reads the rest live', () => {
    const early = new Date('2026-01-05T12:00:00Z');
    expect(getClosedTotalsYears('2023-05-01T12:00:00Z', early)).toEqual([2023, 2024]);
    expect(getOpenTotalsBounds(early).start.toISOString()).toBe('2025-01-01T05:00:00.000Z');
    const later = new Date('2026-01-10T12:00:00Z');
    expect(getClosedTotalsYears('2023-05-01T12:00:00Z', later)).toEqual([2023, 2024, 2025]);
    expect(getOpenTotalsBounds(later)).toMatchObject({ start: new Date('2026-01-01T05:00:00Z'), end: new Date('2026-01-11T05:00:00Z') });
    expect(getClosedTotalsYears(null, later)).toEqual([]);
    expect(getClosedTotalsYears('2026-01-02T12:00:00Z', later)).toEqual([]);
  });

  it('merges kept years and the open year into the totals of reading every event', () => {
    const years = getClosedTotalsYears(EVENTS[0].occurredAt, NOW);
    expect(years).toEqual([2023, 2024, 2025]);
    const kept = years.map((year) => {
      const bounds = getTotalsYearBounds(year);
      return buildTotalsYearSummary(eventsAround(bounds.start, bounds.end), year, { ...OPTIONS, version: 'v1' });
    });
    expect(kept.some(hasUndefined)).toBe(false);
    const open = getOpenTotalsBounds(NOW);
    const segments = [...JSON.parse(JSON.stringify(kept)), buildTotalsSegment(eventsAround(open.start, open.end), open, OPTIONS)];

    const merged = mergeTotalsSegments(segments);
    const everything = buildActivityTallies(EVENTS, { ...OPTIONS, range: getActivityTallyRange('all', NOW) });
    // One known difference: a night's sleep belongs to the period it wakes in, as on the year view, so the hour of
    // sleep-2 before midnight on Dec 31 goes to the Vacation it overlaps in 2024 instead of to that night.
    const beforeMidnight = (Date.parse('2025-01-01T05:00:00Z') - Date.parse('2025-01-01T04:00:00Z')) / 1000;
    const expected = everything.map((tally) => (tally.label === 'Vacation'
      ? { ...tally, totalSeconds: tally.totalSeconds + beforeMidnight, averageSeconds: tally.averageSeconds + beforeMidnight }
      : tally));
    expect(merged.map(comparable)).toEqual(expected.map(comparable));

    // The stretches across New Year are counted once, and the one still running is active.
    const home = merged.find((tally) => tally.label === 'Home');
    expect(home).toMatchObject({ sessionCount: 4, activeCount: 1 });
    expect(merged.find((tally) => tally.label === 'Vacation')).toMatchObject({ sessionCount: 1 });
    expect(merged.find((tally) => tally.label === 'Sleep')).toMatchObject({ sessionCount: 2, totalSeconds: (7.5 + 7.8) * 3600 });
    expect(merged.find((tally) => tally.label === 'Spotify')).toMatchObject({ entryCount: 2, timed: false });
  });

  it('builds missing years once, keeps them, and reuses them until a year is marked changed', async () => {
    const summaries = new Map();
    const marks = new Map();
    const first = fakeStore({ summaries, marks });
    const built = await loadClosedTotals(first, { ...OPTIONS, version: 'v1' });
    expect(built).toMatchObject({ years: [2023, 2024, 2025], rebuilt: [2023, 2024, 2025], saved: [2023, 2024, 2025] });
    expect(first.reads).toHaveLength(3);

    const second = fakeStore({ summaries, marks });
    const reused = await loadClosedTotals(second, { ...OPTIONS, version: 'v1' });
    expect(reused.rebuilt).toEqual([]);
    expect(second.reads).toEqual([]);
    expect(mergeTotalsSegments(reused.segments).map(comparable)).toEqual(mergeTotalsSegments(built.segments).map(comparable));

    marks.set(2024, NOW.getTime() - TOTALS_SETTLE_MS - 1000);
    const third = fakeStore({ summaries, marks });
    const changed = await loadClosedTotals(third, { ...OPTIONS, version: 'v1' });
    expect(changed).toMatchObject({ rebuilt: [2024], saved: [2024] });
    expect(summaries.get(2024).changeMark).toBe(marks.get(2024));
  });

  it('rebuilds but does not keep a year changed in the last half hour, or one built by other tally code', async () => {
    const summaries = new Map();
    const marks = new Map([[2025, NOW.getTime() - 5 * 60 * 1000]]);
    const store = fakeStore({ summaries, marks });
    const result = await loadClosedTotals(store, { ...OPTIONS, version: 'v1' });
    expect(result).toMatchObject({ rebuilt: [2023, 2024, 2025], saved: [2023, 2024], unsettled: [2025] });
    expect(result.segments).toHaveLength(3);

    const upgraded = await loadClosedTotals(fakeStore({ summaries, marks }), { ...OPTIONS, version: 'v2' });
    expect(upgraded.rebuilt).toEqual([2023, 2024, 2025]);
  });

  it('still returns the totals when a rebuilt year cannot be kept', async () => {
    const result = await loadClosedTotals(fakeStore({ failSave: true }), { ...OPTIONS, version: 'v1' });
    expect(result.segments).toHaveLength(3);
    expect(result.saved).toEqual([]);
    expect(result.saveErrors).toEqual([2023, 2024, 2025].map((year) => ({ year, message: 'Missing or insufficient permissions.' })));
  });
});
