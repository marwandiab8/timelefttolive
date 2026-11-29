import { describe, expect, it } from 'vitest';
import {
  APP_TIMEZONE,
  applyActivityEventPrecedence,
  buildCategoryAnalysis,
  buildActivitySessions,
  buildActivityEntries,
  buildActivityTallies,
  buildChronologicalActivityTimeline,
  buildComparison,
  buildDayActivityChart,
  buildJournalEntries,
  buildJournalMetrics,
  buildPeriodAnalysis,
  buildPointCategoryAnalysis,
  buildWorkAttendance,
  buildWorkoutRecords,
  deriveJournalTitle,
  enrichLifeEventsWithJournalDetails,
  filterLifeEventsByRange,
  formatDuration,
  getActivityTallyRange,
  getActivityDisplayTime,
  getDateIdInTimezone,
  getLocationLabel,
  getIncompleteSessionMessage,
  getMeaningfulEventDetails,
  getPeriodBounds,
  getCategoryDefinition,
  getTallyActivityLabel,
  groupMoments,
  groupPhotosByDate,
  isPointEvent,
  shiftPeriodDate,
  selectActivityPreviewEntries,
  toJsDate,
  toggleActivitySelection
} from './lifeEventUtils.js';

describe('activity analysis utilities', () => {
  it('normalizes Firestore timestamps safely', () => {
    expect(toJsDate({ seconds: 1_700_000_000, nanoseconds: 0 }).toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(toJsDate({ toDate: () => new Date('2026-08-11T10:00:00Z') }).toISOString()).toBe('2026-08-11T10:00:00.000Z');
    expect(toJsDate('not-a-date')).toBeNull();
  });

  it('uses Toronto period boundaries across winter, summer, and DST', () => {
    expect(getPeriodBounds('day', '2026-01-15').start.toISOString()).toBe('2026-01-15T05:00:00.000Z');
    expect(getPeriodBounds('day', '2026-08-11').start.toISOString()).toBe('2026-08-11T04:00:00.000Z');
    expect(getPeriodBounds('day', '2026-03-08').start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(getPeriodBounds('day', '2026-03-08').end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(getPeriodBounds('day', '2026-11-01').start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(getPeriodBounds('day', '2026-11-01').end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    expect(getDateIdInTimezone(new Date('2026-08-12T03:59:59Z'))).toBe('2026-08-11');
  });

  it('creates Day, Monday Week, Month, and Year periods and navigates each', () => {
    expect(getPeriodBounds('day', '2026-08-12')).toMatchObject({ startDateId: '2026-08-12', endDateId: '2026-08-12' });
    expect(getPeriodBounds('week', '2026-08-12')).toMatchObject({ startDateId: '2026-08-10', endDateId: '2026-08-16' });
    expect(getPeriodBounds('month', '2026-08-12')).toMatchObject({ startDateId: '2026-08-01', endDateId: '2026-08-31' });
    expect(getPeriodBounds('year', '2026-08-12')).toMatchObject({ startDateId: '2026-01-01', endDateId: '2026-12-31' });
    expect(shiftPeriodDate('2026-08-12', 'day', -1)).toBe('2026-08-11');
    expect(shiftPeriodDate('2026-08-12', 'week', -1)).toBe('2026-08-03');
    expect(shiftPeriodDate('2026-08-12', 'month', 1)).toBe('2026-09-01');
    expect(shiftPeriodDate('2026-08-12', 'year', -1)).toBe('2025-01-01');
    expect(APP_TIMEZONE).toBe('America/Toronto');
  });

  it('keeps a drive open when a stray finish arrives in the same second as its start', () => {
    // 2026-09-29: the Shortcut sent start_drive and finish_drive together at 16:40:14; the real finish came at 17:44:58.
    // Same-second ties sort by id, and the real ids put the start first (18de... < 1d44...), as here.
    const bounds = getPeriodBounds('day', '2026-09-29');
    const base = { sourceApp: 'gridlineai', timeLeftUserId: 'u1', eventClass: 'activity_boundary', location: null };
    const analysis = buildPeriodAnalysis([
      { ...base, id: '18de471d-start', sourceRecordId: '18de471d-start', eventType: 'start_drive', occurredAt: '2026-09-29T20:40:14Z' },
      { ...base, id: '1d44cd19-finish', sourceRecordId: '1d44cd19-finish', eventType: 'finish_drive', occurredAt: '2026-09-29T20:40:14Z' },
      { ...base, id: 'finish-1', sourceRecordId: 'finish-1', eventType: 'finish_drive', occurredAt: '2026-09-29T21:44:58Z' },
      { ...base, id: 'start-2', sourceRecordId: 'start-2', eventType: 'start_drive', occurredAt: '2026-09-29T21:49:16Z' },
      { ...base, id: 'finish-2', sourceRecordId: 'finish-2', eventType: 'finish_drive', occurredAt: '2026-09-29T21:51:27Z' },
    ], bounds);
    const transport = analysis.categories.find((category) => category.label === 'Transportation');
    expect(transport).toBeTruthy();
    // 16:40:14 -> 17:44:58 (3884 s) plus 17:49:16 -> 17:51:27 (131 s)
    expect(transport.seconds).toBe(3884 + 131);
  });

  describe('drive boundaries from the CarPlay Shortcut', () => {
    // 2026-10-03, 6 PM Toronto. Ids decide the order of same-second events, so each stray pair is
    // checked in both orders.
    const base = { sourceApp: 'gridlineai', timeLeftUserId: 'u1', eventClass: 'activity_boundary', location: null };
    const drive = (id, eventType, occurredAt) => ({ ...base, id, sourceRecordId: id, eventType, occurredAt });
    const bounds = getPeriodBounds('day', '2026-10-03');
    const now = new Date('2026-10-03T22:00:00Z');
    const transport = (events) => {
      const analysis = buildPeriodAnalysis(events, bounds, { includeActive: true, now });
      return {
        minutes: Math.round((analysis.categories.find((category) => category.label === 'Transportation')?.seconds || 0) / 60),
        sessions: analysis.sessions.filter((session) => session.category === 'Transportation')
      };
    };

    it('does not keep a start whose finish was lost running until now once a later drive starts', () => {
      const { minutes, sessions } = transport([
        drive('s1', 'start_drive', '2026-10-03T13:00:00Z'),
        drive('s2', 'start_drive', '2026-10-03T17:00:00Z'),
        drive('f2', 'finish_drive', '2026-10-03T17:30:00Z')
      ]);
      expect(minutes).toBe(30);
      expect(sessions.some((session) => session.active)).toBe(false);
      const orphan = sessions.find((session) => session.kind === 'incomplete');
      expect(orphan.incompleteReason).toBe('superseded_by_boundary');
      expect(getIncompleteSessionMessage(orphan)).toBe('The end was not recorded. A later start of the same activity confirms this one ended.');
    });

    it('still shows a drive with no later boundary as in progress', () => {
      const { minutes, sessions } = transport([drive('s1', 'start_drive', '2026-10-03T21:30:00Z')]);
      expect(minutes).toBe(30);
      expect(sessions[0].active).toBe(true);
    });

    it.each([['finish a second later', 'start_drive', 'finish_drive'], ['start a second later', 'finish_drive', 'start_drive']])(
      'still shows a drive started by a start+finish pair as in progress (%s)',
      (_, firstType, secondType) => {
        const { minutes, sessions } = transport([
          drive('a', firstType, '2026-10-03T21:30:00Z'),
          drive('b', secondType, '2026-10-03T21:30:01Z')
        ]);
        expect(minutes).toBe(30);
        expect(sessions.map((session) => session.kind)).toEqual(['active']);
      }
    );

    it.each([['start first', 'a', 'b'], ['finish first', 'b', 'a']])(
      'ends the drive at a start+finish pair that arrives at its end (%s)',
      (_, startId, finishId) => {
        const { minutes, sessions } = transport([
          drive('s0', 'start_drive', '2026-10-03T13:00:00Z'),
          drive(startId, 'start_drive', '2026-10-03T14:00:00Z'),
          drive(finishId, 'finish_drive', '2026-10-03T14:00:00Z')
        ]);
        expect(minutes).toBe(60);
        expect(sessions.map((session) => session.kind)).toEqual(['paired']);
      }
    );

    it.each([['start first', 'a', 'b'], ['finish first', 'b', 'a']])(
      'keeps a drive whole across a mid-drive CarPlay blip (%s)',
      (_, startId, finishId) => {
        const { minutes, sessions } = transport([
          drive('s0', 'start_drive', '2026-10-03T13:00:00Z'),
          drive(finishId, 'finish_drive', '2026-10-03T13:20:00Z'),
          drive(startId, 'start_drive', '2026-10-03T13:20:01Z'),
          drive('f0', 'finish_drive', '2026-10-03T14:00:00Z')
        ]);
        expect(minutes).toBe(60);
        expect(sessions.every((session) => session.kind === 'paired')).toBe(true);
      }
    );

    it.each([['start first', 'a', 'b'], ['finish first', 'b', 'a']])(
      'starts the drive at a start+finish pair that arrives at its start, without a stray entry (%s)',
      (_, startId, finishId) => {
        const { minutes, sessions } = transport([
          drive(startId, 'start_drive', '2026-10-03T13:00:00Z'),
          drive(finishId, 'finish_drive', '2026-10-03T13:00:00Z'),
          drive('f0', 'finish_drive', '2026-10-03T14:00:00Z')
        ]);
        expect(minutes).toBe(60);
        expect(sessions.map((session) => session.kind)).toEqual(['paired']);
      }
    );
  });

  it('does not leave a drive with no end for a stray finish in the same second as a start', () => {
    // 2026-10-01: the Shortcut again sent finish_drive with start_drive at 04:24:25, and this time the finish sorted first (8bb6... < d7f0...).
    const base = { sourceApp: 'gridlineai', timeLeftUserId: 'u1', eventClass: 'activity_boundary', location: null };
    const stray = { ...base, id: '8bb6130e-finish', sourceRecordId: '8bb6130e-finish', eventType: 'finish_drive', occurredAt: '2026-10-01T08:24:25Z' };
    const start = { ...base, id: 'd7f0fafa-start', sourceRecordId: 'd7f0fafa-start', eventType: 'start_drive', occurredAt: '2026-10-01T08:24:25Z' };
    const finish = { ...base, id: '6bcbe8c3-finish', sourceRecordId: '6bcbe8c3-finish', eventType: 'finish_drive', occurredAt: '2026-10-01T09:04:02Z' };
    [[stray, start, finish], [start, stray, finish]].forEach((events) => {
      const drives = buildActivitySessions(events, null, { now: new Date('2026-10-02T00:00:00Z') })
        .filter((session) => session.category === 'Transportation');
      expect(drives).toHaveLength(1);
      expect(drives[0]).toMatchObject({ kind: 'paired' });
      expect(drives[0].endAt.toISOString()).toBe('2026-10-01T09:04:02.000Z');
    });
  });

  it('puts a timed darts game on the wheel as its own Darts slice', () => {
    const bounds = getPeriodBounds('day', '2026-09-27');
    const analysis = buildPeriodAnalysis([
      {
        id: 'game', sourceRecordId: 'botGames/g1', sourceApp: 'DartstRacker2026', eventType: 'darts_practice', activityFamily: 'darts',
        categoryId: 'dartsRecord', eventClass: 'completed_activity', title: 'Bot practice: 501 vs Club (won)',
        startAt: '2026-09-27T20:46:00Z', endAt: '2026-09-27T20:58:34Z', durationSeconds: 754, occurredAt: '2026-09-27T04:00:00Z'
      }
    ], bounds);
    const darts = analysis.categories.find((category) => category.label === 'Darts');
    expect(darts).toBeTruthy();
    expect(darts.seconds).toBe(754);
    expect(darts.icon).toBe('🎯');
  });

  it('counts a place visit as what you do there: its own slice, or Work/Home when that is the activity', () => {
    const bounds = getPeriodBounds('day', '2026-10-11');
    const visit = (id, label, activity, startAt, endAt) => {
      const base = { sourceApp: 'gridlineai', eventClass: 'location', activityFamily: 'location', categoryId: 'other_location', title: `${activity} at ${label}`, location: { label, latitude: 43.5, longitude: -80.2 }, metadata: { placeActivity: activity } };
      return [
        { ...base, id: `${id}-in`, sourceRecordId: `${id}-in`, eventType: 'arrive_location', occurredAt: startAt },
        { ...base, id: `${id}-out`, sourceRecordId: `${id}-out`, eventType: 'leave_location', occurredAt: endAt, startAt, endAt }
      ];
    };
    const analysis = buildPeriodAnalysis([
      ...visit('layal', "Layal's house", 'Visit', '2026-10-11T19:00:00Z', '2026-10-11T23:30:00Z'),
      ...visit('costco', 'Costco Guelph', 'Grocery shopping', '2026-10-11T15:00:00Z', '2026-10-11T15:45:00Z'),
      ...visit('site', '6 Docksteader', 'work', '2026-10-11T12:00:00Z', '2026-10-11T14:00:00Z'),
      ...visit('bakery', 'Corner bakery', 'picking up bread', '2026-10-11T16:00:00Z', '2026-10-11T16:10:00Z')
    ], bounds, { now: new Date('2026-10-12T03:00:00Z') });
    const slices = Object.fromEntries(analysis.categories.map((category) => [category.label, category.seconds / 60]));
    expect(slices).toEqual({ Visit: 270, Work: 120, 'Grocery shopping': 45, 'Picking up bread': 10 });
    expect(analysis.categories.find((category) => category.label === 'Visit')).toMatchObject({ color: '#b06ee6', icon: '☺' });
    expect(analysis.categories.find((category) => category.label === 'Picking up bread').color).toMatch(/^#[0-9a-f]{6}$/);
    // Arrivals stay Places moments; "Visit at Layal's house" is how the stay reads.
    expect(analysis.pointCategories.find((category) => category.label === 'Places')).toMatchObject({ count: 4 });
    expect(getTallyActivityLabel({ eventType: 'leave_location', metadata: { placeActivity: 'Home' } })).toBe('Home');
  });

  it('counts a timed place_stay as its place activity, whatever its title says', () => {
    expect(getTallyActivityLabel({ eventType: 'place_stay', title: 'Pow pow Carlos Funeral', metadata: { placeActivity: 'Social' } })).toBe('Social');
    expect(getTallyActivityLabel({ eventType: 'place_stay', title: 'Kingston home', metadata: { placeActivity: 'Home' } })).toBe('Home');
    expect(getTallyActivityLabel({ eventType: 'place_stay', title: 'Sleep', metadata: { placeActivity: 'Sleep' } })).toBe('Sleep');
    expect(getCategoryDefinition('Trailer')).toMatchObject({ color: '#2e9e8f', icon: '⛺' });
  });

  it("keeps a place visit without an activity as before: a name like \"Layal's house\" is never Home", () => {
    expect(getTallyActivityLabel({ eventType: 'arrive_location', title: 'Arrived at location', location: { label: "Layal's house" } })).toBe('Places');
  });

  it('counts one night of sleep once when it arrived twice with the same bedtime', () => {
    const bounds = getPeriodBounds('day', '2026-10-11');
    const night = (id, endAt, hours) => ({
      id, sourceRecordId: id, sourceApp: 'gridlineai', eventType: 'sleep_session', eventClass: 'activity_boundary', activityFamily: 'sleep', categoryId: 'sleep',
      title: 'Slept', occurredAt: '2026-10-11T03:26:42Z', startAt: '2026-10-11T03:26:42Z', endAt, metrics: { totalSleepHours: hours }
    });
    const analysis = buildPeriodAnalysis([night('early', '2026-10-11T07:59:57Z', 4.16), night('full', '2026-10-11T11:58:49Z', 8.03)], bounds, { now: new Date('2026-10-12T03:00:00Z') });
    const sleep = analysis.categories.find((category) => category.label === 'Sleep');
    expect(sleep.sessions).toHaveLength(1);
    expect(Math.round(sleep.seconds / 360) / 10).toBe(8.0);
    expect(applyActivityEventPrecedence([night('early', '2026-10-11T07:59:57Z', 4.16), night('full', '2026-10-11T11:58:49Z', 8.03)]).events.map((event) => event.id)).toEqual(['full']);
  });

  it('counts one night once when it arrived as many overlapping reports with different bedtimes', () => {
    // Nov 24, 2026 as it arrived: eleven reports of the same night, nearly all ending at 2:56 AM.
    const report = (id, startAt, endAt, hours) => ({
      id, sourceRecordId: id, sourceApp: 'gridlineai', eventType: 'sleep_session', eventClass: 'activity_boundary', activityFamily: 'sleep', categoryId: 'sleep',
      title: 'Slept', occurredAt: startAt, startAt, endAt, metrics: { totalSleepHours: hours }
    });
    const reports = [
      report('a', '2026-11-24T04:53:00Z', '2026-11-24T07:56:00Z', 2.12),
      report('b', '2026-11-24T04:02:00Z', '2026-11-24T07:56:00Z', 2.97),
      report('c', '2026-11-24T04:21:00Z', '2026-11-24T07:56:00Z', 2.65),
      report('d', '2026-11-24T02:24:00Z', '2026-11-24T07:56:00Z', 4.42),
      report('e', '2026-11-24T02:04:00Z', '2026-11-24T07:45:00Z', 0),
      report('f', '2026-11-24T03:40:00Z', '2026-11-24T07:56:00Z', 3.27),
      report('g', '2026-11-24T02:10:00Z', '2026-11-24T07:25:00Z', 5.17),
      report('h', '2026-11-24T05:29:00Z', '2026-11-24T07:56:00Z', 2.12),
      report('i', '2026-11-24T05:53:00Z', '2026-11-24T07:56:00Z', 1.72),
      report('j', '2026-11-24T06:10:00Z', '2026-11-24T07:56:00Z', 1.45),
      report('k', '2026-11-24T06:34:00Z', '2026-11-24T07:56:00Z', 1.3)
    ];
    const precedence = applyActivityEventPrecedence(reports);
    // The 9:04 PM report has 5h 41m in bed but no measured sleep, so the 9:10 PM report with 5.17 h counts.
    expect(precedence.events.map((event) => event.id)).toEqual(['g']);
    const analysis = buildPeriodAnalysis(reports, getPeriodBounds('day', '2026-11-24'), { now: new Date('2026-11-25T12:00:00Z') });
    const sleep = analysis.categories.find((category) => category.label === 'Sleep');
    expect(sleep.sessions).toHaveLength(1);
    expect(Math.round(sleep.seconds / 60)).toBe(310);
  });

  it('keeps the measured report of a night with the same wake time and later bedtimes (Nov 26, 2026)', () => {
    const report = (id, startAt, endAt, hours) => ({
      id, sourceRecordId: id, sourceApp: 'gridlineai', eventType: 'sleep_session', eventClass: 'activity_boundary', activityFamily: 'sleep', categoryId: 'sleep',
      title: 'Slept', occurredAt: startAt, startAt, endAt, metrics: { totalSleepHours: hours }
    });
    const precedence = applyActivityEventPrecedence([
      report('early', '2026-11-26T03:32:00Z', '2026-11-26T09:00:00Z', 4.9),
      report('full', '2026-11-26T03:36:00Z', '2026-11-26T10:51:00Z', 6.44),
      report('late1', '2026-11-26T05:07:00Z', '2026-11-26T10:51:00Z', 4.1),
      report('late2', '2026-11-26T05:58:00Z', '2026-11-26T10:51:00Z', 3.6),
      report('late3', '2026-11-26T06:27:00Z', '2026-11-26T10:51:00Z', 3.2)
    ]);
    expect(precedence.events.map((event) => event.id)).toEqual(['full']);
  });

  it('only merges overlapping sleep reports from the same app', () => {
    const report = (id, sourceApp, startAt, endAt) => ({
      id, sourceRecordId: id, sourceApp, eventType: 'sleep_session', eventClass: 'activity_boundary', activityFamily: 'sleep', categoryId: 'sleep',
      title: 'Slept', occurredAt: startAt, startAt, endAt, metrics: { totalSleepHours: 6 }
    });
    const precedence = applyActivityEventPrecedence([
      report('health', 'gridlineai', '2026-11-24T03:00:00Z', '2026-11-24T10:00:00Z'),
      report('other', 'otherapp', '2026-11-24T04:00:00Z', '2026-11-24T10:00:00Z')
    ]);
    expect(precedence.events.map((event) => event.id).sort()).toEqual(['health', 'other']);
  });

  it('keeps a nap and the night apart when they do not overlap', () => {
    const report = (id, startAt, endAt) => ({
      id, sourceRecordId: id, sourceApp: 'gridlineai', eventType: 'sleep_session', eventClass: 'activity_boundary', activityFamily: 'sleep', categoryId: 'sleep',
      title: 'Slept', occurredAt: startAt, startAt, endAt
    });
    const precedence = applyActivityEventPrecedence([
      report('night', '2026-11-24T03:00:00Z', '2026-11-24T11:00:00Z'),
      report('nap', '2026-11-24T19:00:00Z', '2026-11-24T20:00:00Z')
    ]);
    expect(precedence.events.map((event) => event.id)).toEqual(['night', 'nap']);
  });

  it('keeps an untimed darts practice off the wheel instead of treating it as still running', () => {
    const bounds = getPeriodBounds('day', '2026-09-27');
    const analysis = buildPeriodAnalysis([
      {
        id: 'practice', sourceRecordId: 'sessions/s1', sourceApp: 'DartstRacker2026', eventType: 'darts_practice', activityFamily: 'darts',
        categoryId: 'dartsRecord', eventClass: 'completed_activity', title: 'Darts practice summary',
        startAt: '2026-09-27T13:05:00Z', endAt: null, durationSeconds: null, occurredAt: '2026-09-27T04:00:00Z'
      }
    ], bounds, { now: new Date('2026-09-27T22:00:00Z') });
    const darts = analysis.categories.find((category) => category.label === 'Darts');
    expect(darts?.seconds || 0).toBe(0);
    expect(analysis.timedSeconds || 0).toBe(0);
  });

  it('orders the activity story from morning to night with canonical identity as the stable tie-breaker', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'evening', sourceRecordId: 'evening', eventType: 'journal', occurredAt: '2026-08-17T23:00:00Z', metadata: { note: 'Evening note' } },
      { id: 'same-b', sourceRecordId: 'same-b', eventType: 'start_spotify', occurredAt: '2026-08-17T12:00:00Z' },
      { id: 'morning', sourceRecordId: 'morning', eventType: 'start_spotify', occurredAt: '2026-08-17T09:00:00Z' },
      { id: 'same-a', sourceRecordId: 'same-a', eventType: 'start_spotify', occurredAt: '2026-08-17T12:00:00Z' }
    ], bounds);
    const timeline = buildChronologicalActivityTimeline(analysis, APP_TIMEZONE);
    expect(timeline.entries.map((entry) => entry.event.id)).toEqual(['morning', 'same-a', 'same-b', 'evening']);
    expect(buildActivityEntries(analysis.events).map((entry) => entry.event.id)).toEqual(['morning', 'same-a', 'same-b', 'evening']);
  });

  it('places date-only records in a time-not-recorded group after timed activities', () => {
    const bounds = getPeriodBounds('day', '2026-08-18');
    const [dateOnly] = enrichLifeEventsWithJournalDetails([{
      id: 'date-only-story', sourceRecordId: 'journal/date-only-story', eventType: 'journal', title: 'Journal Entry',
      occurredAt: '2026-08-18T04:00:00Z'
    }], [{
      lifeEventId: 'date-only-story', kind: 'journal', note: 'A note with no recorded time',
      occurredAt: null, sourceSentAt: null, dateId: '2026-08-18', mediaIds: []
    }]);
    const analysis = buildPeriodAnalysis([
      dateOnly,
      { id: 'timed-story', sourceRecordId: 'spotify/timed-story', eventType: 'start_spotify', occurredAt: '2026-08-18T11:00:00Z' }
    ], bounds);
    const timeline = buildChronologicalActivityTimeline(analysis, APP_TIMEZONE);
    expect(getActivityDisplayTime(dateOnly)).toBeNull();
    expect(timeline.entries.map((entry) => [entry.event.id, entry.timeRecorded])).toEqual([
      ['timed-story', true],
      ['date-only-story', false]
    ]);
    expect(timeline.groups[0]).toMatchObject({ dateId: '2026-08-18' });
  });

  it('does not show a canonical report-date sentinel as midnight and uses a same-day sent time when available', () => {
    const dateOnlyReport = {
      id: 'report-date-only', eventType: 'project_report', activityFamily: 'project_report',
      occurredAt: '2026-08-18T04:00:00Z', metadata: { reportDateKey: '2026-08-18' }
    };
    expect(getActivityDisplayTime(dateOnlyReport)).toBeNull();
    expect(getActivityDisplayTime({
      ...dateOnlyReport,
      id: 'report-with-sent-time',
      metadata: { reportDateKey: '2026-08-18', sentAtIso: '2026-08-18T12:42:03Z' }
    }).toISOString()).toBe('2026-08-18T12:42:03.000Z');
  });

  it('positions reliable sessions and moments on the Toronto day chart without adding point duration', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'work-session', activityFamily: 'work', startAt: '2026-08-17T10:00:00Z', endAt: '2026-08-17T14:00:00Z' },
      { id: 'spotify-noon', eventType: 'start_spotify', occurredAt: '2026-08-17T16:00:00Z' }
    ], bounds);
    const chart = buildDayActivityChart(analysis, bounds, new Date('2026-08-17T17:00:00Z'));
    expect(chart).toMatchObject({ trackedSeconds: 14400, currentOffset: 54.166666666666664 });
    expect(chart.rows[0]).toMatchObject({ hasReliableInterval: true, offset: 25 });
    expect(chart.rows[0].width).toBeCloseTo(16.6667, 3);
    expect(chart.moments[0]).toMatchObject({ offset: 50, durationSeconds: null });
  });

  it('extends only an active session to now and leaves historical incomplete sessions as markers', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const active = buildPeriodAnalysis([
      { id: 'active-work-chart', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T11:00:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-17T15:00:00Z') });
    const activeChart = buildDayActivityChart(active, bounds, new Date('2026-08-17T15:00:00Z'));
    expect(activeChart.rows[0]).toMatchObject({ active: true, hasReliableInterval: true });
    expect(activeChart.rows[0].width).toBeCloseTo(16.6667, 3);

    const incomplete = buildPeriodAnalysis([
      { id: 'incomplete-work-chart', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T11:00:00Z' }
    ], bounds, { includeActive: false, now: new Date('2026-08-18T15:00:00Z') });
    const incompleteChart = buildDayActivityChart(incomplete, bounds, new Date('2026-08-18T15:00:00Z'));
    expect(incompleteChart.rows[0]).toMatchObject({ incomplete: true, hasReliableInterval: false, width: 0 });
    expect(incompleteChart.trackedSeconds).toBe(0);
  });

  it('shows a nested workout beneath its Gym visit while retaining non-overlapping tracked time', () => {
    const bounds = getPeriodBounds('day', '2026-08-11');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-chart', activityFamily: 'gym', startAt: '2026-08-11T12:00:00Z', endAt: '2026-08-11T14:00:00Z' },
      { id: 'workout-chart', activityFamily: 'workout', title: 'Chest workout', startAt: '2026-08-11T12:30:00Z', endAt: '2026-08-11T13:30:00Z' }
    ], bounds);
    const chart = buildDayActivityChart(analysis, bounds, new Date('2026-08-11T16:00:00Z'));
    expect(chart.rows).toHaveLength(2);
    expect(chart.rows.find((row) => row.title === 'Chest workout')).toMatchObject({ nested: true, parentTitle: 'Gym visit' });
    expect(chart.trackedSeconds).toBe(7200);
  });

  it.each(['week', 'month', 'year'])('groups %s activity dates and entries from earliest to latest', (period) => {
    const bounds = getPeriodBounds(period, '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: `${period}-late`, eventType: 'start_spotify', occurredAt: '2026-08-18T20:00:00Z' },
      { id: `${period}-early`, eventType: 'start_spotify', occurredAt: '2026-08-17T10:00:00Z' }
    ], bounds);
    const timeline = buildChronologicalActivityTimeline(analysis, APP_TIMEZONE);
    expect(timeline.groups.map((group) => group.dateId)).toEqual(['2026-08-17', '2026-08-18']);
    expect(timeline.entries.map((entry) => entry.event.id)).toEqual([`${period}-early`, `${period}-late`]);
  });

  it('pairs boundaries by activity and location and preserves unrelated starts', () => {
    const bounds = getPeriodBounds('day', '2026-08-11');
    const sessions = buildActivitySessions([
      { id: 'arrive', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-11T13:00:00Z', location: { label: 'Gym A' } },
      { id: 'unrelated', eventType: 'leave_gym', activityFamily: 'gym', occurredAt: '2026-08-11T13:30:00Z', location: { label: 'Gym B' } },
      { id: 'leave', eventType: 'leave_gym', activityFamily: 'gym', occurredAt: '2026-08-11T14:30:00Z', location: { label: 'Gym A' } }
    ], bounds);
    expect(sessions.some((session) => session.kind === 'paired' && session.durationSeconds === 5400)).toBe(true);
  });

  it.each([
    ['Work', 'start_work', 'work'],
    ['Gym/Fitness', 'arrive_gym', 'gym'],
    ['Home', 'arrive_home', 'home']
  ])('includes an active %s session through the current Toronto time', (category, eventType, activityFamily) => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: `active-${activityFamily}`, eventType, activityFamily, occurredAt: '2026-08-17T10:57:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-17T16:00:00Z') });
    expect(analysis.activeCount).toBe(1);
    expect(analysis.moments).toHaveLength(0);
    expect(analysis.categories[0]).toMatchObject({ label: category, seconds: 18180 });
    expect(analysis.timedSeconds).toBe(18180);
    expect(analysis.sessions[0]).toMatchObject({ kind: 'active', active: true, durationSeconds: 18180 });
  });

  it('keeps a historical unmatched start incomplete without inventing duration', () => {
    const bounds = getPeriodBounds('day', '2026-08-11');
    const analysis = buildPeriodAnalysis([
      { id: 'old-start', eventType: 'start_work', activityFamily: 'work', occurredAt: '2026-08-11T10:57:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-17T16:00:00Z') });
    expect(analysis.timedSeconds).toBe(0);
    expect(analysis.activeCount).toBe(0);
    expect(analysis.incompleteCount).toBe(1);
    expect(analysis.sessions[0]).toMatchObject({ kind: 'incomplete', endAt: null, durationSeconds: null });
  });

  it('keeps an open Home stay running through a quiet weekend and shows it on each day it covers', () => {
    const events = [{ id: 'home-fri', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-11-14T03:17:49Z' }];
    const now = new Date('2026-11-15T20:30:00Z'); // Sunday afternoon, 41 hours after arriving home on Friday night

    const friday = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-11-13'), { includeActive: true, now });
    expect(friday.sessions[0]).toMatchObject({ kind: 'open', active: false, category: 'Home', durationSeconds: 6131 });
    expect(friday.sessions[0].endAt.toISOString()).toBe('2026-11-14T05:00:00.000Z');

    const saturday = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-11-14'), { includeActive: true, now });
    expect(saturday.activeCount).toBe(0);
    expect(saturday.incompleteCount).toBe(0);
    expect(saturday.sessions[0]).toMatchObject({ kind: 'open', active: false, durationSeconds: 86400 });
    expect(saturday.categories[0]).toMatchObject({ label: 'Home', seconds: 86400 });

    const sunday = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-11-15'), { includeActive: true, now });
    expect(sunday.activeCount).toBe(1);
    expect(sunday.sessions[0]).toMatchObject({ kind: 'active', active: true, durationSeconds: 55800 });
  });

  it('still gives up on an open Work arrival after 36 hours, and on an open Home stay after a week', () => {
    const now = new Date('2026-11-15T20:30:00Z');
    const work = buildPeriodAnalysis([
      { id: 'work-fri', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-11-14T03:17:49Z' }
    ], getPeriodBounds('day', '2026-11-13'), { includeActive: true, now });
    expect(work.activeCount).toBe(0);
    expect(work.timedSeconds).toBe(0);
    expect(work.sessions[0]).toMatchObject({ kind: 'incomplete', durationSeconds: null });

    const stale = buildPeriodAnalysis([
      { id: 'home-old', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-11-07T03:17:49Z' }
    ], getPeriodBounds('day', '2026-11-15'), { includeActive: true, now });
    expect(stale.activeCount).toBe(0);
    expect(stale.timedSeconds).toBe(0);
  });

  it('ends an open Home stay when a later arrival somewhere else shows it was over', () => {
    const now = new Date('2026-11-15T20:30:00Z');
    const events = [
      { id: 'home-fri', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-11-14T03:17:49Z' },
      { id: 'work-sat', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-11-14T13:00:00Z' }
    ];
    const saturday = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-11-14'), { includeActive: true, now });
    expect(saturday.sessions.find((session) => session.category === 'Home')).toBeUndefined();
    expect(saturday.sessions.find((session) => session.category === 'Work')).toMatchObject({ kind: 'open', active: false, durationSeconds: 57600 });
    const friday = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-11-13'), { includeActive: true, now });
    expect(friday.sessions.find((session) => session.category === 'Home')).toMatchObject({ kind: 'incomplete', incompleteReason: 'superseded_by_arrival' });
  });

  it('keeps only the latest valid unmatched boundary active and treats Spotify starts as moments', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'work-old', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T09:00:00Z' },
      { id: 'work-current', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T10:57:00Z' },
      { id: 'track-1', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T11:00:00Z' },
      { id: 'track-2', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T11:04:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-17T16:00:00Z') });
    expect(analysis.activeCount).toBe(1);
    expect(analysis.incompleteCount).toBe(1);
    expect(analysis.categories).toHaveLength(1);
    expect(analysis.categories[0]).toMatchObject({ label: 'Work', seconds: 18180 });
    expect(analysis.moments).toHaveLength(2);
    expect(analysis.momentGroups).toHaveLength(2);
    expect(analysis.momentGroups.every((group) => group.category === 'Music' && group.count === 1)).toBe(true);
    expect(analysis.pointCategories[0]).toMatchObject({ label: 'Spotify', count: 2, seconds: 0 });
  });

  it('treats a generic CarPlay destination as a point moment that supersedes an unmatched Gym start', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-in', eventType: 'arrive_gym', eventClass: 'activity_boundary', activityFamily: 'gym', occurredAt: '2026-08-19T09:00:00Z' },
      { id: 'coffee', eventType: 'arrive_location', eventClass: 'location', activityFamily: 'location', occurredAt: '2026-08-19T10:00:00Z', location: { label: 'Coffee shop' } }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T12:00:00Z') });

    const gym = analysis.sessions.find((session) => session.category === 'Gym/Fitness');
    expect(analysis.activeCount).toBe(0);
    expect(analysis.timedSeconds).toBe(0);
    expect(gym).toMatchObject({
      kind: 'incomplete', active: false, endAt: null, durationSeconds: null,
      incompleteReason: 'superseded_by_arrival', supersededByLocation: 'Coffee shop'
    });
    expect(getIncompleteSessionMessage(gym)).toBe('Departure was not recorded. A later arrival at Coffee shop confirms this visit ended.');
    expect(analysis.pointCategories.find((category) => category.label === 'Places')).toMatchObject({ count: 1, seconds: 0 });
    expect(analysis.activityEntries.some((entry) => entry.title === 'Arrived at Coffee shop')).toBe(true);
  });

  it('associates a near matching CarPlay Gym arrival with the authoritative specific boundary', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-specific', eventType: 'arrive_gym', eventClass: 'activity_boundary', activityFamily: 'gym', occurredAt: '2026-08-19T09:00:00Z' },
      { id: 'gym-carplay', eventType: 'arrive_location', eventClass: 'location', activityFamily: 'location', occurredAt: '2026-08-19T09:04:00Z', location: { label: 'GoodLife Fitness' } }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T11:00:00Z') });

    expect(analysis.suppressedEvents).toHaveLength(1);
    expect(analysis.suppressedEvents[0].reason).toBe('associated_with_specific_arrival');
    expect(analysis.sessions).toHaveLength(1);
    expect(analysis.sessions[0]).toMatchObject({ category: 'Gym/Fitness', active: true, location: 'GoodLife Fitness' });
    expect(analysis.activityEntries).toHaveLength(1);
    expect(analysis.activityEntries[0].title).toBe('Arrived at GoodLife Fitness');
    expect(analysis.pointCategories.some((category) => category.label === 'Places')).toBe(false);
  });

  it('deduplicates a specific Home arrival and a near generic Home destination', () => {
    const resolution = applyActivityEventPrecedence([
      { id: 'home-specific', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-08-19T21:00:00Z' },
      { id: 'home-carplay', eventType: 'arrive_location', activityFamily: 'location', occurredAt: '2026-08-19T21:02:00Z', location: { label: ' Home ' } }
    ]);
    expect(resolution.events).toHaveLength(1);
    expect(resolution.events[0]).toMatchObject({
      id: 'home-specific',
      eventType: 'arrive_home',
      _activityPrecedence: { associatedLocation: 'Home' }
    });
    expect(resolution.suppressed[0].reason).toBe('associated_with_specific_arrival');
  });

  it('keeps a named home as a distinct Place instead of enriching the owner Home boundary', () => {
    const bounds = getPeriodBounds('day', '2026-08-21');
    const analysis = buildPeriodAnalysis([
      { id: 'ethans-home', eventType: 'arrive_location', activityFamily: 'location', occurredAt: '2026-08-21T09:20:00Z', location: { label: 'Ethan’s Home' } },
      { id: 'home-specific', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-08-21T09:27:00Z' },
      { id: 'home-out', eventType: 'leave_home', activityFamily: 'home', occurredAt: '2026-08-21T10:30:00Z' }
    ], bounds);

    expect(analysis.suppressedEvents).toHaveLength(0);
    expect(analysis.activityEntries.some((entry) => entry.title === 'Arrived at Ethan’s Home')).toBe(true);
    expect(analysis.pointCategories.find((category) => category.label === 'Places')).toMatchObject({ count: 1, seconds: 0 });
    expect(analysis.sessions.find((session) => session.category === 'Home')).toMatchObject({
      title: 'Home', location: '', durationSeconds: 3780
    });
  });

  it('keeps the true Home arrival boundary when a cross-midnight session is clipped to the selected day', () => {
    const bounds = getPeriodBounds('day', '2026-08-21');
    const analysis = buildPeriodAnalysis([
      { id: 'home-specific', eventType: 'arrive_home', activityFamily: 'home', occurredAt: '2026-08-20T21:27:51.793Z' },
      { id: 'home-out', eventType: 'leave_home', activityFamily: 'home', occurredAt: '2026-08-21T08:29:35.766Z' }
    ], bounds);
    const [entry] = buildChronologicalActivityTimeline(analysis, APP_TIMEZONE).entries;

    expect(entry).toMatchObject({
      title: 'Home',
      at: new Date('2026-08-21T04:00:00.000Z'),
      boundaryStartAt: new Date('2026-08-20T21:27:51.793Z'),
      boundaryEndAt: new Date('2026-08-21T08:29:35.766Z'),
      startedBeforeVisibleRange: true,
      durationSeconds: 16175.766
    });
    expect(entry.startEvent.id).toBe('home-specific');
    expect(entry.endEvent.id).toBe('home-out');
  });

  it('keeps a valid specific Gym departure paired after associating a duplicate CarPlay arrival', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-specific', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-19T09:00:00Z' },
      { id: 'gym-carplay', eventType: 'arrive_location', activityFamily: 'location', occurredAt: '2026-08-19T09:04:00Z', location: { label: 'GoodLife Fitness' } },
      { id: 'gym-out', eventType: 'leave_gym', activityFamily: 'gym', occurredAt: '2026-08-19T10:00:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T12:00:00Z') });

    expect(analysis.suppressedEvents).toHaveLength(1);
    expect(analysis.sessions).toHaveLength(1);
    expect(analysis.sessions[0]).toMatchObject({
      kind: 'paired', active: false, durationSeconds: 3600, location: 'GoodLife Fitness'
    });
    expect(analysis.activityEntries.filter((entry) => entry.title.startsWith('Arrived'))).toHaveLength(1);
    expect(analysis.pointCategories.some((category) => category.label === 'Places')).toBe(false);
  });

  it('marks Gym incomplete when a later specific Work arrival proves the visit ended', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-in', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-19T09:00:00Z' },
      { id: 'work-in', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-19T11:00:00Z', location: { label: 'Docksteader' } }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T13:00:00Z') });
    const gym = analysis.sessions.find((session) => session.category === 'Gym/Fitness');
    const work = analysis.sessions.find((session) => session.category === 'Work');
    expect(gym).toMatchObject({ active: false, durationSeconds: null, supersededByLocation: 'Docksteader' });
    expect(work).toMatchObject({ active: true, durationSeconds: 7200 });
    expect(analysis.timedSeconds).toBe(7200);
  });

  it('keeps an explicit Left Gym boundary authoritative even when a generic arrival occurs first', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'gym-in', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-19T09:00:00Z' },
      { id: 'coffee', eventType: 'arrive_location', activityFamily: 'location', occurredAt: '2026-08-19T09:30:00Z', location: { label: 'Coffee shop' } },
      { id: 'gym-out', eventType: 'leave_gym', activityFamily: 'gym', occurredAt: '2026-08-19T10:00:00Z' }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T12:00:00Z') });
    expect(analysis.sessions.find((session) => session.category === 'Gym/Fitness')).toMatchObject({
      kind: 'paired', active: false, durationSeconds: 3600
    });
    expect(analysis.timedSeconds).toBe(3600);
    expect(analysis.activityEntries.some((entry) => entry.title === 'Arrived at Coffee shop')).toBe(true);
  });

  it('keeps unknown CarPlay destinations visible without adding duration', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'unknown-place', eventType: 'arrive_location', eventClass: 'location', activityFamily: 'location', occurredAt: '2026-08-19T14:30:00Z', location: { label: 'Community garden' } }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T15:00:00Z') });
    expect(analysis.sessions).toHaveLength(0);
    expect(analysis.timedSeconds).toBe(0);
    expect(analysis.activityEntries[0]).toMatchObject({ pointCategory: 'Places', title: 'Arrived at Community garden' });
  });

  it('suppresses historical empty generic destinations and never promotes them to sessions', () => {
    const analysis = buildPeriodAnalysis([
      { id: 'empty-place', eventType: 'arrive_location', eventClass: 'location', occurredAt: '2026-08-19T14:30:00Z', location: { label: '   ' } }
    ], getPeriodBounds('day', '2026-08-19'), { includeActive: true, now: new Date('2026-08-19T15:00:00Z') });
    expect(analysis.events).toHaveLength(0);
    expect(analysis.sessions).toHaveLength(0);
    expect(analysis.activityEntries).toHaveLength(0);
    expect(analysis.suppressedEvents[0].reason).toBe('empty_generic_location');
  });

  it('clips sessions crossing midnight to the selected period', () => {
    const sessions = buildActivitySessions([
      { id: 'reading', activityFamily: 'reading', startAt: '2026-08-11T03:00:00Z', endAt: '2026-08-11T07:00:00Z' }
    ], getPeriodBounds('day', '2026-08-11'));
    expect(sessions[0].durationSeconds).toBe(10800);
  });

  describe('sleep across midnight', () => {
    // Real night: 10:42 PM Sep 22 -> 3:56 AM Sep 23 (Toronto), 5.11 h asleep.
    const night = {
      id: 'night',
      eventType: 'sleep_session',
      title: 'Slept',
      startAt: '2026-09-23T02:42:07Z',
      endAt: '2026-09-23T07:56:46Z',
      metrics: { totalSleepHours: 5.11 }
    };
    const sleepSeconds = (analysis) => analysis.categories.find((category) => category.label === 'Sleep')?.seconds || 0;

    it('counts the whole night on the wake-up day using the recorded total sleep', () => {
      const analysis = buildPeriodAnalysis([night], getPeriodBounds('day', '2026-09-23'));
      expect(sleepSeconds(analysis)).toBe(18396);
      expect(analysis.sessions[0].durationSeconds).toBe(18396);
    });

    it('keeps the bedtime on the wake-up day session, for showing the night\'s times', () => {
      const bounds = getPeriodBounds('day', '2026-09-23');
      const [session] = buildPeriodAnalysis([night], bounds).sessions;
      expect(session.startAt.toISOString()).toBe(bounds.start.toISOString());
      expect(session.nightStartAt.toISOString()).toBe('2026-09-23T02:42:07.000Z');
      expect(session.endAt.toISOString()).toBe('2026-09-23T07:56:46.000Z');
    });

    it('does not count any of that night on the day it started', () => {
      const analysis = buildPeriodAnalysis([night], getPeriodBounds('day', '2026-09-22'));
      expect(sleepSeconds(analysis)).toBe(0);
    });

    it('draws the whole night from bedtime on the wake-up day chart, which starts at 6 PM the evening before', () => {
      const bounds = getPeriodBounds('day', '2026-09-23');
      const analysis = buildPeriodAnalysis([night], bounds);
      expect(analysis.sessions[0].startAt.toISOString()).toBe(bounds.start.toISOString());
      const chart = buildDayActivityChart(analysis, bounds);
      // 6 PM Sep 22 to midnight Sep 24: 30 hours, a label every 6.
      expect(chart.ticks.map((tick) => tick.label)).toEqual(['6 PM', '12 AM', '6 AM', 'Noon', '6 PM', '12 AM']);
      expect(chart.ticks.map((tick) => tick.offset)).toEqual([0, 20, 40, 60, 80, 100]);
      expect(chart.ticks.filter((tick) => tick.dayStart).map((tick) => tick.label)).toEqual(['12 AM']);
      expect(chart.dayStartOffset).toBe(20);
      const row = chart.rows[0];
      expect(row).toMatchObject({ wholeNight: true, hasReliableInterval: true, durationSeconds: 18396 });
      expect(row.displayStartAt.toISOString()).toBe('2026-09-23T02:42:07.000Z');
      expect(row.offset).toBeCloseTo((4 * 3600 + 42 * 60 + 7) / (30 * 3600) * 100, 6);
      expect(row.offset + row.width).toBeCloseTo((6 * 3600 + 3 * 3600 + 56 * 60 + 46) / (30 * 3600) * 100, 6);
    });

    it('keeps the day chart at 24 hours when no night started the evening before', () => {
      const bounds = getPeriodBounds('day', '2026-09-23');
      const afterMidnight = { ...night, id: 'after-midnight', startAt: '2026-09-23T04:30:00Z' };
      const chart = buildDayActivityChart(buildPeriodAnalysis([afterMidnight], bounds), bounds);
      expect(chart.ticks.map((tick) => tick.label)).toEqual(['12 AM', '6 AM', 'Noon', '6 PM', '12 AM']);
      expect(chart.ticks.map((tick) => tick.offset)).toEqual([0, 25, 50, 75, 100]);
      expect(chart.dayStartOffset).toBe(0);
      expect(chart.rows[0].offset).toBeCloseTo(0.5 / 24 * 100, 6);
    });

    it('starts the chart no earlier than noon the day before', () => {
      const bounds = getPeriodBounds('day', '2026-09-23');
      const earlyNight = { ...night, id: 'early', startAt: '2026-09-22T14:00:00Z' };
      const chart = buildDayActivityChart(buildPeriodAnalysis([earlyNight], bounds), bounds);
      expect(chart.ticks[0]).toMatchObject({ label: 'Noon', offset: 0 });
      expect(chart.rows[0].offset).toBe(0);
    });

    it('places the hours by the clock on the day the clocks go back', () => {
      // Nov 1 2026 has 25 hours; 6 PM Oct 31 (EDT) to midnight Nov 2 (EST) is 31.
      const bounds = getPeriodBounds('day', '2026-11-01');
      const dstNight = { ...night, id: 'dst', startAt: '2026-11-01T02:30:00Z', endAt: '2026-11-01T11:30:00Z' };
      const chart = buildDayActivityChart(buildPeriodAnalysis([dstNight], bounds), bounds);
      const offsets = Object.fromEntries(chart.ticks.slice(1, 3).map((tick) => [tick.label, tick.offset]));
      expect(offsets['12 AM']).toBeCloseTo(6 / 31 * 100, 6);
      expect(offsets['6 AM']).toBeCloseTo(13 / 31 * 100, 6);
    });

    it('still starts anything else carried over from the day before at midnight', () => {
      const bounds = getPeriodBounds('day', '2026-09-23');
      const now = new Date('2026-09-23T16:00:00Z');
      const openWork = { id: 'open-work', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-09-22T10:49:00Z' };
      const chart = buildDayActivityChart(buildPeriodAnalysis([night, openWork], bounds, { includeActive: true, now }), bounds, now);
      const work = chart.rows.find((row) => row.category === 'Work');
      expect(work).toMatchObject({ active: true, wholeNight: false, offset: chart.dayStartOffset });
      expect(chart.dayStartOffset).toBe(20);
    });

    it('falls back to the in-bed span when no total sleep is recorded', () => {
      const { metrics, ...withoutMetrics } = night;
      const analysis = buildPeriodAnalysis([withoutMetrics], getPeriodBounds('day', '2026-09-23'));
      expect(sleepSeconds(analysis)).toBe(18879);
    });

    it('counts each night once across a week', () => {
      const nextNight = { ...night, id: 'next', startAt: '2026-09-24T02:17:44Z', endAt: '2026-09-24T05:58:08Z', metrics: { totalSleepHours: 3.52 } };
      const analysis = buildPeriodAnalysis([night, nextNight], getPeriodBounds('week', '2026-09-23'));
      expect(sleepSeconds(analysis)).toBe(18396 + 12672);
    });
  });

  it('excludes point events and prevents nested gym/workout double counting', () => {
    const events = [
      { id: 'gym', activityFamily: 'gym', startAt: '2026-08-11T12:00:00Z', endAt: '2026-08-11T14:00:00Z' },
      { id: 'workout', activityFamily: 'workout', startAt: '2026-08-11T12:30:00Z', endAt: '2026-08-11T13:30:00Z', title: 'Chest workout' },
      { id: 'journal', eventType: 'journal', occurredAt: '2026-08-11T15:00:00Z' }
    ];
    expect(isPointEvent(events[2])).toBe(true);
    const analysis = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-08-11'));
    expect(analysis.moments).toHaveLength(1);
    expect(analysis.timedSeconds).toBe(7200);
    expect(analysis.categories[0].label).toBe('Gym/Fitness');
    expect(analysis.categories[0].nestedSessions).toHaveLength(1);
  });

  it('deduplicates repeated canonical identities', () => {
    const event = { id: 'same', activityFamily: 'work', startAt: '2026-08-11T13:00:00Z', endAt: '2026-08-11T14:00:00Z' };
    expect(buildActivitySessions([event, event], getPeriodBounds('day', '2026-08-11'))).toHaveLength(1);
  });

  it.each([
    ['Projectreport', 'Work Reports'],
    ['Progressrecord', 'Work Reports'],
    ['Darterrecord', 'Work Reports'],
    ['Constructionreport', 'Work Reports'],
    ['Image', 'Attachments'],
    ['File', 'Attachments'],
    ['DartsRecord', 'Achievements'],
    ['journal_entry', 'Notes'],
    ['43.7412,-79.7624', 'Places']
  ])('normalizes raw %s records to %s', (raw, expected) => {
    expect(getTallyActivityLabel({ activityFamily: raw })).toBe(expected);
  });

  it('files darts games under Darts whatever the title says', () => {
    expect(getTallyActivityLabel({ eventType: 'completed_darts_match', activityFamily: 'darts', title: 'Won 3–2 vs Carlos on DartConnect (501, avg 51.27)' })).toBe('Darts');
    expect(getTallyActivityLabel({ eventType: 'darts_practice', activityFamily: 'darts', title: 'Darts practice summary' })).toBe('Darts');
    expect(getTallyActivityLabel({ eventType: 'dartsRecord', activityFamily: 'darts' })).toBe('Achievements');
  });

  it('normalizes aliases and case variants while retaining future meaningful categories', () => {
    expect(getTallyActivityLabel({ eventType: 'COMPLETED_WORKOUT' })).toBe('Gym/Fitness');
    expect(getTallyActivityLabel({ eventType: 'arrive_work' })).toBe('Work');
    expect(getTallyActivityLabel({ activityFamily: 'SPOTIFY' })).toBe('Music');
    expect(getTallyActivityLabel({ activityFamily: 'gym_visit', location: { label: 'GoodLife Fitness Orangeville' } })).toBe('Gym/Fitness');
    expect(getTallyActivityLabel({ activityFamily: 'reading' })).toBe('Reading');
    expect(getLocationLabel({ location: { label: '43.7412,-79.7624' } })).toBe('');
    expect(getLocationLabel({ location: { label: 'work' } })).toBe('');
  });

  it('keeps coordinates and attachments out of totals while counting reports as zero-duration entries', () => {
    const tallies = buildActivityTallies([
      { id: 'work', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'coordinate', activityFamily: '43.7412,-79.7624', occurredAt: '2026-08-10T14:00:00Z' },
      { id: 'report', activityFamily: 'Projectreport', occurredAt: '2026-08-10T15:00:00Z' },
      { id: 'image', activityFamily: 'Image', occurredAt: '2026-08-10T16:00:00Z' }
    ]);
    expect(tallies.map((tally) => tally.label)).toEqual(['Work', 'Work Reports']);
    expect(tallies[0]).toMatchObject({ totalSeconds: 28800, dayCount: 1, sessionCount: 1 });
    expect(tallies[1]).toMatchObject({ totalSeconds: 0, dayCount: 1, entryCount: 1, timed: false });
  });

  it('builds normalized all-time tallies from overlap-safe sessionization', () => {
    const tallies = buildActivityTallies([
      { id: 'work', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'gym', activityFamily: 'gym', startAt: '2026-08-11T12:00:00Z', endAt: '2026-08-11T14:00:00Z' },
      { id: 'workout', activityFamily: 'workout', startAt: '2026-08-11T12:30:00Z', endAt: '2026-08-11T13:30:00Z' },
      { id: 'journal', eventType: 'journal', occurredAt: '2026-08-11T15:00:00Z' }
    ]);
    expect(tallies.find((tally) => tally.label === 'Work')).toMatchObject({ totalSeconds: 28800, dayCount: 1, sessionCount: 1 });
    expect(tallies.find((tally) => tally.label === 'Gym/Fitness')).toMatchObject({ totalSeconds: 7200, dayCount: 1, sessionCount: 1 });
    expect(tallies.some((tally) => tally.label === 'Notes')).toBe(false);
  });

  it('totals Work and Gym/Fitness duration across distinct Toronto days', () => {
    const tallies = buildActivityTallies([
      { id: 'work-1', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'work-2', activityFamily: 'work', startAt: '2026-08-11T13:00:00Z', endAt: '2026-08-11T21:30:00Z' },
      { id: 'gym-1', activityFamily: 'gym', startAt: '2026-08-10T22:00:00Z', endAt: '2026-08-10T23:30:00Z' },
      { id: 'gym-2', activityFamily: 'fitness', startAt: '2026-08-12T12:00:00Z', endAt: '2026-08-12T14:00:00Z' }
    ]);
    expect(tallies.find((tally) => tally.label === 'Work')).toMatchObject({
      totalSeconds: 59400, dayCount: 2, sessionCount: 2
    });
    expect(tallies.find((tally) => tally.label === 'Gym/Fitness')).toMatchObject({
      totalSeconds: 12600, dayCount: 2, sessionCount: 2
    });
  });

  it('builds a dynamic tally for another timed canonical category', () => {
    const [reading] = buildActivityTallies([
      { id: 'read-1', activityFamily: 'reading', startAt: '2026-08-10T23:00:00Z', endAt: '2026-08-11T00:15:00Z' },
      { id: 'read-2', categoryId: 'Reading', startAt: '2026-08-12T01:00:00Z', endAt: '2026-08-12T01:45:00Z' }
    ]);
    expect(reading).toMatchObject({ label: 'Reading', totalSeconds: 7200, dayCount: 2, sessionCount: 2, timed: true });
  });

  it('counts zero-duration Moments by entry and Toronto day without fabricating time', () => {
    const tallies = buildActivityTallies([
      { id: 'play-1', sourceEventId: 'play-1', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-10T13:00:00Z' },
      { id: 'play-2', sourceEventId: 'play-2', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-10T15:00:00Z' },
      { id: 'play-3', sourceEventId: 'play-3', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-11T15:00:00Z' }
    ]);
    expect(tallies).toHaveLength(1);
    expect(tallies[0]).toMatchObject({
      label: 'Spotify', totalSeconds: 0, dayCount: 2, entryCount: 3, sessionCount: 0, timed: false
    });
  });

  it('counts multiple sessions on one Toronto day as one active day', () => {
    const [work] = buildActivityTallies([
      { id: 'morning', activityFamily: 'work', startAt: '2026-08-10T12:00:00Z', endAt: '2026-08-10T16:00:00Z' },
      { id: 'evening', activityFamily: 'work', startAt: '2026-08-10T17:00:00Z', endAt: '2026-08-10T21:00:00Z' }
    ]);
    expect(work).toMatchObject({ totalSeconds: 28800, dayCount: 1, sessionCount: 2 });
  });

  it('counts both Toronto days all time and clips a cross-midnight boundary session in a bounded range', () => {
    const events = [
      { id: 'work-in', sourceEventId: 'work-in', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-11T02:00:00Z' },
      { id: 'work-out', sourceEventId: 'work-out', eventType: 'leave_work', activityFamily: 'work', occurredAt: '2026-08-11T10:00:00Z' }
    ];
    expect(buildActivityTallies(events)[0]).toMatchObject({ totalSeconds: 28800, dayCount: 2, sessionCount: 1 });
    expect(buildActivityTallies(events, { range: getPeriodBounds('day', '2026-08-11') })[0]).toMatchObject({
      totalSeconds: 21600, dayCount: 1, sessionCount: 1, firstDateId: '2026-08-11', latestDateId: '2026-08-11'
    });
  });

  it('deduplicates canonical source identity and excludes explicit Shortcut shadows and invalid records', () => {
    const tallies = buildActivityTallies([
      { id: 'work-a', integrationId: 'ios', sourceEventId: 'same-work', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'work-b', integrationId: 'ios', sourceEventId: 'same-work', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'shadow', sourceEventId: 'shadow', eventType: 'journal', occurredAt: '2026-08-10T22:00:00Z', metadata: { activityVisibility: 'shortcut_shadow' } },
      { id: 'real-note', sourceEventId: 'real-note', eventType: 'journal', occurredAt: '2026-08-10T23:00:00Z' },
      { id: 'paused', sourceEventId: 'paused', activityFamily: 'reading', status: 'paused', startAt: '2026-08-10T14:00:00Z', endAt: '2026-08-10T15:00:00Z' },
      { id: 'invalid', sourceEventId: 'invalid', activityFamily: 'sleep', ingestionStatus: 'invalid', startAt: '2026-08-10T04:00:00Z', endAt: '2026-08-10T12:00:00Z' }
    ]);
    expect(tallies.find((tally) => tally.label === 'Work')).toMatchObject({ totalSeconds: 28800, sessionCount: 1 });
    expect(tallies.find((tally) => tally.label === 'Journal')).toMatchObject({ entryCount: 1, dayCount: 1 });
    expect(tallies.some((tally) => ['Reading', 'Sleep'].includes(tally.label))).toBe(false);
  });

  it('normalizes category aliases into one tally row', () => {
    const tallies = buildActivityTallies([
      { id: 'office', activityFamily: 'office', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T17:00:00Z' },
      { id: 'workplace', categoryId: 'workplace', startAt: '2026-08-11T13:00:00Z', endAt: '2026-08-11T17:00:00Z' }
    ]);
    expect(tallies).toHaveLength(1);
    expect(tallies[0]).toMatchObject({ label: 'Work', totalSeconds: 28800, dayCount: 2, sessionCount: 2 });
  });

  it('counts a safe active session and lists an incomplete session without uncertain duration', () => {
    const now = new Date('2026-08-11T17:00:00Z');
    const tallies = buildActivityTallies([
      { id: 'active-work', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-11T13:00:00Z' },
      { id: 'incomplete-gym', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-09T13:00:00Z' }
    ], { includeActive: true, now });
    expect(tallies.find((tally) => tally.label === 'Work')).toMatchObject({
      totalSeconds: 14400, dayCount: 1, sessionCount: 1, activeCount: 1, incompleteCount: 0
    });
    expect(tallies.find((tally) => tally.label === 'Gym/Fitness')).toMatchObject({
      totalSeconds: 0, dayCount: 1, sessionCount: 0, incompleteCount: 1
    });
  });

  it('does not count a correlated interval twice when canonical records use different source identities', () => {
    const [work] = buildActivityTallies([
      { id: 'shortcut-work', integrationId: 'shortcuts', sourceEventId: 'work-session-1', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' },
      { id: 'calendar-work', integrationId: 'calendar', sourceEventId: 'work-session-copy', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T21:00:00Z' }
    ]);
    expect(work).toMatchObject({ totalSeconds: 28800, dayCount: 1, sessionCount: 1 });
  });

  it('returns an empty tally safely', () => {
    expect(buildActivityTallies([])).toEqual([]);
  });

  it('defensively excludes events from another owner or calendar reporting scope', () => {
    const [work] = buildActivityTallies([
      { id: 'mine', calendarId: 'calendar-a', timeLeftUserId: 'owner-a', privacyLevel: 'ownerOnly', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T14:00:00Z' },
      { id: 'other-owner', calendarId: 'calendar-a', timeLeftUserId: 'owner-b', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T18:00:00Z' },
      { id: 'other-calendar', calendarId: 'calendar-b', timeLeftUserId: 'owner-a', activityFamily: 'work', startAt: '2026-08-10T13:00:00Z', endAt: '2026-08-10T19:00:00Z' }
    ], { calendarId: 'calendar-a', ownerUid: 'owner-a' });
    expect(work).toMatchObject({ totalSeconds: 3600, dayCount: 1, sessionCount: 1 });
  });

  it('prefers one richer canonical workout over an overlapping generic boundary session', () => {
    const bounds = getPeriodBounds('day', '2026-08-11');
    const analysis = buildPeriodAnalysis([
      { id: 'gym', activityFamily: 'gym', startAt: '2026-08-11T09:04:00Z', endAt: '2026-08-11T10:29:00Z' },
      { id: 'start-workout', eventType: 'start_workout', activityFamily: 'workout', occurredAt: '2026-08-11T09:08:00Z', location: { label: 'Orangeville' } },
      { id: 'finish-workout', eventType: 'finish_workout', activityFamily: 'workout', occurredAt: '2026-08-11T10:10:00Z', location: { label: 'Orangeville' } },
      { id: 'chest', activityFamily: 'workout', title: 'Chest', startAt: '2026-08-11T09:10:00Z', endAt: '2026-08-11T10:09:00Z', metadata: { exerciseSummaries: [{ name: 'redacted' }] } }
    ], bounds);
    const category = analysis.categories.find((item) => item.label === 'Gym/Fitness');
    const categoryAnalysis = buildCategoryAnalysis(category, analysis, buildPeriodAnalysis([], bounds), bounds);
    expect(categoryAnalysis.workoutCount).toBe(1);
    expect(categoryAnalysis.workouts[0].title).toBe('Chest Workout');
    expect(categoryAnalysis.sessions.map((session) => session.title)).toEqual(['Gym visit at Orangeville']);
    expect(categoryAnalysis.locations).toEqual([{ label: 'Orangeville', seconds: 5100, visits: 1 }]);
  });

  it('compares a category with the previous period and a recent active-period normal', () => {
    const currentBounds = getPeriodBounds('week', '2026-08-17');
    const previousBounds = getPeriodBounds('week', '2026-08-10');
    const olderBounds = getPeriodBounds('week', '2026-08-03');
    const event = (id, startAt, hours) => ({ id, activityFamily: 'work', startAt, endAt: new Date(new Date(startAt).getTime() + (hours * 3600 * 1000)).toISOString() });
    const current = buildPeriodAnalysis([event('current', '2026-08-17T13:00:00Z', 8)], currentBounds);
    const previous = buildPeriodAnalysis([event('previous', '2026-08-10T13:00:00Z', 7)], previousBounds);
    const older = buildPeriodAnalysis([event('older', '2026-08-03T13:00:00Z', 9)], olderBounds);
    const category = current.categories.find((item) => item.label === 'Work');
    expect(buildCategoryAnalysis(category, current, previous, currentBounds, [previous, older])).toMatchObject({
      totalSeconds: 28800,
      previousSeconds: 25200,
      deltaSeconds: 3600,
      recentAverageSeconds: 28800,
      recentPeriodCount: 2
    });
  });

  it('groups only genuine duplicate journals and keeps distinct occurrences separate', () => {
    const groups = groupMoments([
      { id: 'journal-copy-a', sourceApp: 'gridlineai', sourceRecordId: 'same-journal', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-11T13:00:00Z' },
      { id: 'journal-copy-b', sourceApp: 'gridlineai', sourceRecordId: 'same-journal', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-11T13:00:00Z' },
      { id: 'journal-distinct', sourceApp: 'gridlineai', sourceRecordId: 'another-journal', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-11T13:10:00Z' }
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ category: 'Notes', pointCategory: 'Journal', title: 'Journal entry', count: 2 });
    expect(groups[1]).toMatchObject({ count: 1 });
  });

  it('enriches journal notes with multiline text and the actual source timestamp', () => {
    const events = enrichLifeEventsWithJournalDetails([{
      id: 'journal-life-event', sourceApp: 'gridlineai', sourceRecordId: 'logEntries/note-1',
      eventType: 'other', activityFamily: 'other', title: 'Journal Entry',
      occurredAt: '2026-08-18T04:00:00Z', startAt: '2026-08-18T16:00:00Z', receivedAt: '2026-08-18T14:00:02Z'
    }], [{
      lifeEventId: 'journal-life-event', kind: 'journal', title: '',
      note: 'Morning site notes\nLevel 3 reinforcing continued.',
      occurredAt: '2026-08-18T12:42:00Z', sourceSentAt: '2026-08-18T12:42:03Z',
      dateId: '2026-08-18', projectId: 'home', mediaIds: ['photo-1']
    }]);
    const entries = buildJournalEntries(events, [{ id: 'photo-1', createdAt: '2026-08-18T12:43:00Z' }]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      title: 'Morning site notes',
      note: 'Morning site notes\nLevel 3 reinforcing continued.',
      timeRecorded: true,
      projectId: 'home',
      mediaIds: ['photo-1']
    });
    expect(entries[0].occurredAt.toISOString()).toBe('2026-08-18T12:42:00.000Z');
    expect(entries[0].sourceSentAt.toISOString()).toBe('2026-08-18T12:42:03.000Z');
    expect(getMeaningfulEventDetails(events[0]).note).toContain('Level 3 reinforcing');
  });

  it('does not display a date-only journal sentinel as noon', () => {
    const [event] = enrichLifeEventsWithJournalDetails([{
      id: 'date-only', sourceRecordId: 'logEntries/date-only', eventType: 'journal', title: 'Journal Entry',
      occurredAt: '2026-08-18T04:00:00Z', startAt: '2026-08-18T16:00:00Z'
    }], [{
      lifeEventId: 'date-only', kind: 'journal', note: 'Date-only note', occurredAt: null,
      sourceSentAt: null, dateId: '2026-08-18', mediaIds: []
    }]);
    const [entry] = buildJournalEntries([event]);
    expect(entry.occurredAt).toBeNull();
    expect(entry.timeRecorded).toBe(false);
    expect(entry.dateId).toBe('2026-08-18');
  });

  it('uses a meaningful journal title fallback while preserving distinct notes', () => {
    expect(deriveJournalTitle('First useful line\nSecond line', 'Journal Entry')).toBe('First useful line');
    const source = [
      { id: 'fragment-a', sourceRecordId: 'logEntries/shared', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-18T12:00:00Z' },
      { id: 'fragment-b', sourceRecordId: 'logEntries/shared', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-18T12:00:01Z' },
      { id: 'distinct', sourceRecordId: 'logEntries/distinct', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-18T13:00:00Z' }
    ];
    const details = [
      { lifeEventId: 'fragment-a', kind: 'journal', note: 'Combined note', occurredAt: '2026-08-18T12:00:00Z', mediaIds: ['p1'] },
      { lifeEventId: 'fragment-b', kind: 'journal', note: '', occurredAt: '2026-08-18T12:00:01Z', mediaIds: ['p2'] },
      { lifeEventId: 'distinct', kind: 'journal', note: 'Different note', occurredAt: '2026-08-18T13:00:00Z', mediaIds: [] }
    ];
    const entries = buildJournalEntries(enrichLifeEventsWithJournalDetails(source, details), [{ id: 'p1' }, { id: 'p2' }]);
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.id === 'logEntries/shared').mediaIds).toEqual(['p1', 'p2']);
    expect(entries.map((entry) => entry.note)).toEqual(expect.arrayContaining(['Combined note', 'Different note']));
  });

  it('excludes exact Shortcut shadow journals while keeping genuine notes', () => {
    const events = enrichLifeEventsWithJournalDetails([
      { id: 'shadow', sourceRecordId: 'logEntries/shadow', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-18T12:00:00Z' },
      { id: 'real', sourceRecordId: 'logEntries/real', eventType: 'journal', title: 'Journal Entry', occurredAt: '2026-08-18T13:00:00Z' }
    ], [
      { lifeEventId: 'shadow', kind: 'journal', shortcutShadow: true, note: 'Generated boundary log', occurredAt: '2026-08-18T12:00:00Z' },
      { lifeEventId: 'real', kind: 'journal', shortcutShadow: false, note: 'A real note', occurredAt: '2026-08-18T13:00:00Z' }
    ]);
    const analysis = buildPeriodAnalysis(events, getPeriodBounds('day', '2026-08-18'));
    expect(analysis.activityEntries).toHaveLength(1);
    expect(buildJournalEntries(events).map((entry) => entry.note)).toEqual(['A real note']);
  });

  it('counts journal photos and groups standalone daily images without duplicating them', () => {
    const entries = [{
      id: 'note', occurredAt: new Date('2026-08-18T12:00:00Z'), dateId: '2026-08-18', mediaIds: ['p1', 'p2']
    }];
    expect(buildJournalMetrics(entries)).toMatchObject({ entryCount: 1, entriesWithPhotos: 1, photoCount: 2, activeDays: 1 });
    const groups = groupPhotosByDate([
      { id: 'p1', createdAt: '2026-08-18T12:01:00Z' },
      { id: 'p1', createdAt: '2026-08-18T12:01:00Z' },
      { id: 'standalone', createdAt: '2026-08-19T13:00:00Z' }
    ]);
    expect(groups).toEqual([
      { dateId: '2026-08-19', photos: [{ id: 'standalone', createdAt: '2026-08-19T13:00:00Z' }] },
      { dateId: '2026-08-18', photos: [{ id: 'p1', createdAt: '2026-08-18T12:01:00Z' }] }
    ]);
  });

  it('keeps Spotify visible and selectable without inventing listening time', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'spotify-1', sourceRecordId: 'play-1', eventType: 'start_spotify', activityFamily: 'spotify', title: 'Started listening to Spotify', occurredAt: '2026-08-17T08:04:00Z' },
      { id: 'spotify-2', sourceRecordId: 'play-2', eventType: 'start_spotify', activityFamily: 'spotify', title: 'Started listening to Spotify', occurredAt: '2026-08-17T08:22:00Z' },
      { id: 'spotify-3', sourceRecordId: 'play-3', eventType: 'start_spotify', activityFamily: 'spotify', title: 'Started listening to Spotify', occurredAt: '2026-08-17T10:33:00Z' }
    ], bounds);
    const spotify = analysis.pointCategories.find((category) => category.label === 'Spotify');
    const focused = buildPointCategoryAnalysis(spotify);
    expect(analysis.categories).toHaveLength(0);
    expect(analysis.timedSeconds).toBe(0);
    expect(analysis.activityEntries).toHaveLength(3);
    expect(focused).toMatchObject({ count: 3, totalSeconds: 0, reliableDuration: false });
    expect(focused.entries.map((entry) => entry.firstAt.toISOString())).toEqual([
      '2026-08-17T08:04:00.000Z',
      '2026-08-17T08:22:00.000Z',
      '2026-08-17T10:33:00.000Z'
    ]);
  });

  it('turns a matched start_spotify/finish_spotify pair into a real timed session, not a moment', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'spotify-start', sourceRecordId: 'play-1', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T08:04:00Z' },
      { id: 'spotify-finish', sourceRecordId: 'play-1-end', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T08:19:00Z' }
    ], bounds);
    const musicCategory = analysis.categories.find((category) => category.label === 'Music');
    expect(musicCategory).toBeTruthy();
    expect(musicCategory.seconds).toBe(900);
    expect(analysis.timedSeconds).toBe(900);
    const musicSession = analysis.sessions.find((session) => session.category === 'Music' && session.kind === 'paired');
    expect(musicSession).toBeTruthy();
    expect(musicSession.startAt.toISOString()).toBe('2026-08-17T08:04:00.000Z');
    expect(musicSession.endAt.toISOString()).toBe('2026-08-17T08:19:00.000Z');
    // The two boundary events are represented by the session now, not as separate Moments.
    expect(analysis.pointCategories.find((category) => category.label === 'Spotify')).toBeUndefined();
    expect(analysis.moments).toHaveLength(0);
  });

  it('pairs a matched Spotify start/finish into a session while a separate lone start still stays a moment', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'paired-start', sourceRecordId: 'play-1', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T08:04:00Z' },
      { id: 'paired-finish', sourceRecordId: 'play-1-end', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T08:19:00Z' },
      { id: 'lone-start', sourceRecordId: 'play-2', eventType: 'start_spotify', activityFamily: 'spotify', title: 'Started listening to Spotify', occurredAt: '2026-08-17T14:00:00Z' }
    ], bounds);
    expect(analysis.sessions.filter((session) => session.category === 'Music' && session.kind === 'paired')).toHaveLength(1);
    const spotifyMoments = analysis.pointCategories.find((category) => category.label === 'Spotify');
    expect(spotifyMoments).toBeTruthy();
    expect(spotifyMoments.count).toBe(1);
    expect(analysis.moments).toHaveLength(1);
    expect(analysis.moments[0].id).toBe('lone-start');
  });

  it('does not pair a finish_spotify that arrives before any start (leaves it out of sessions)', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'stray-finish', sourceRecordId: 'play-1-end', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T08:19:00Z' }
    ], bounds);
    expect(analysis.sessions.filter((session) => session.category === 'Music')).toHaveLength(0);
    expect(analysis.timedSeconds).toBe(0);
  });

  it('runs a Spotify stretch from its first start to its last finish, wherever the finish was sent from', () => {
    // Oct 26 2026: opened at 6:14 near Orangeville, closed 80 s later, music stopped at 7:10 on arrival in Brampton.
    const bounds = getPeriodBounds('day', '2026-10-26');
    const analysis = buildPeriodAnalysis([
      { id: 'open', eventType: 'start_spotify', activityFamily: 'spotify', location: { label: 'Orangeville' }, occurredAt: '2026-10-26T10:14:44Z' },
      { id: 'closed', eventType: 'finish_spotify', activityFamily: 'spotify', location: { label: 'Orangeville' }, occurredAt: '2026-10-26T10:16:07Z' },
      { id: 'stopped', eventType: 'finish_spotify', activityFamily: 'spotify', location: { label: 'Brampton' }, occurredAt: '2026-10-26T11:10:23Z' }
    ], bounds);
    const music = analysis.sessions.filter((session) => session.category === 'Music');
    expect(music).toHaveLength(1);
    expect(music[0].startAt.toISOString()).toBe('2026-10-26T10:14:44.000Z');
    expect(music[0].endAt.toISOString()).toBe('2026-10-26T11:10:23.000Z');
    expect(analysis.categories.find((category) => category.label === 'Music').seconds).toBe(3339);
    expect(analysis.moments).toHaveLength(0);
  });

  it('keeps a stretch going when Spotify is reopened before any finish', () => {
    const bounds = getPeriodBounds('day', '2026-10-27');
    const analysis = buildPeriodAnalysis([
      { id: 'first', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-27T09:16:17Z' },
      { id: 'reopened', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-27T10:12:48Z' },
      { id: 'closed', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-27T10:12:56Z' }
    ], bounds);
    const music = analysis.sessions.filter((session) => session.category === 'Music');
    expect(music).toHaveLength(1);
    expect(music[0].durationSeconds).toBe(3399);
    expect(analysis.moments).toHaveLength(0);
  });

  it('never matches a Spotify start with a finish hours later, so a day cannot fill with music', () => {
    // A start whose own finish never arrived used to pair with the next morning's extra finish: 18.7 hours on Oct 27.
    const bounds = getPeriodBounds('day', '2026-10-27');
    const analysis = buildPeriodAnalysis([
      { id: 'lone', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-27T09:16:17Z' },
      { id: 'next-start', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-28T09:15:05Z' },
      { id: 'next-closed', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-28T09:15:20Z' },
      { id: 'next-stopped', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-28T09:17:26Z' }
    ], bounds);
    expect(analysis.categories.find((category) => category.label === 'Music')).toBeUndefined();
    expect(analysis.moments.map((event) => event.id)).toEqual(['lone']);
    const all = buildPeriodAnalysis(analysis.sourceEvents, null);
    expect(all.sessions.filter((session) => session.category === 'Music').map((session) => session.durationSeconds)).toEqual([141]);
  });

  it('starts a new Spotify stretch at a start after a finish, without counting the gap', () => {
    const analysis = buildPeriodAnalysis([
      { id: 'a', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-24T17:51:18Z' },
      { id: 'b', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-24T17:54:21Z' },
      { id: 'c', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-24T18:00:50Z' },
      { id: 'd', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-10-24T19:40:16Z' },
      { id: 'e', eventType: 'finish_spotify', activityFamily: 'spotify', occurredAt: '2026-10-24T20:09:01Z' }
    ], getPeriodBounds('day', '2026-10-24'));
    expect(analysis.sessions.filter((session) => session.category === 'Music').map((session) => session.durationSeconds)).toEqual([572, 1725]);
  });

  it('gives a Spotify session its own ring time even while it happens entirely inside a Work session', () => {
    const bounds = getPeriodBounds('day', '2026-09-22');
    const analysis = buildPeriodAnalysis([
      { id: 'arrive-work', eventType: 'arrive_work', occurredAt: '2026-09-22T11:05:00Z' },
      { id: 'leave-work', eventType: 'leave_work', occurredAt: '2026-09-22T22:55:00Z' },
      { id: 'spotify-start', eventType: 'start_spotify', occurredAt: '2026-09-22T22:15:08Z' },
      { id: 'spotify-finish', eventType: 'finish_spotify', occurredAt: '2026-09-22T22:16:13Z' }
    ], bounds, { includeActive: true, now: new Date('2026-09-22T23:44:00Z') });
    const work = analysis.categories.find((category) => category.label === 'Work');
    const music = analysis.categories.find((category) => category.label === 'Music');
    expect(work.seconds).toBe(42600);
    // Music does not steal from, or get reduced by, the overlapping Work time.
    expect(music.seconds).toBe(65);
    expect(analysis.timedSeconds).toBe(work.seconds + music.seconds);
  });

  it('keeps every meaningful category represented in the concise activity preview', () => {
    const entries = [
      ...Array.from({ length: 9 }, (_, index) => ({ id: `journal-${index}`, pointCategory: 'Journal' })),
      { id: 'spotify', pointCategory: 'Spotify' },
      { id: 'spotify-2', pointCategory: 'Spotify' },
      { id: 'work', pointCategory: 'Work' }
    ];
    const preview = selectActivityPreviewEntries(entries, 8);
    expect(preview).toHaveLength(4);
    expect(preview.map((entry) => entry.pointCategory)).toEqual(expect.arrayContaining(['Journal', 'Spotify', 'Work']));
    expect(preview.filter((entry) => entry.pointCategory === 'Journal')).toHaveLength(1);
    expect(preview.filter((entry) => entry.pointCategory === 'Spotify')).toHaveLength(2);
  });

  it('exposes real Spotify track, artist, album, playlist, and source-sent details when supplied', () => {
    const event = {
      id: 'spotify-rich',
      sourceApp: 'music-source',
      eventType: 'start_spotify',
      activityFamily: 'spotify',
      occurredAt: '2026-08-17T08:04:00Z',
      metadata: {
        trackName: 'A real track',
        artistName: 'A real artist',
        albumName: 'A real album',
        playlistName: 'Morning mix',
        sentAtIso: '2026-08-17T08:04:02Z'
      }
    };
    expect(getMeaningfulEventDetails(event)).toMatchObject({
      track: 'A real track', artist: 'A real artist', album: 'A real album', playlist: 'Morning mix'
    });
    const [entry] = buildActivityEntries([event]);
    expect(entry.sentAt.toISOString()).toBe('2026-08-17T08:04:02.000Z');
  });

  it('correlates a rich Gym-K2 workout by workout ID and renders one detailed workout record', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const events = [
      { id: 'gym-in', eventType: 'arrive_gym', activityFamily: 'gym', occurredAt: '2026-08-17T09:10:00Z', location: { label: 'GoodLife Fitness Orangeville' } },
      { id: 'workout-in', eventType: 'start_workout', activityFamily: 'workout', occurredAt: '2026-08-17T09:19:00Z', location: { label: 'GoodLife Fitness Orangeville' }, metadata: { workoutId: 'workout-123' } },
      { id: 'legs', sourceApp: 'GYM-K2', eventType: 'workout', eventClass: 'completed_activity', activityFamily: 'workout', title: 'legs', startAt: '2026-08-17T09:20:00Z', occurredAt: '2026-08-17T04:00:00Z', metadata: {
        workoutId: 'workout-123', routineName: 'legs', exerciseCount: 1, allSetCount: 2,
        exerciseSummaries: [{ exerciseId: 'squat', name: 'Hack Squats', sets: [{ weight: '180', reps: '10', rpe: '8' }, { weight: '200', reps: '8', rpe: '9' }] }]
      } },
      { id: 'workout-out', eventType: 'finish_workout', activityFamily: 'workout', occurredAt: '2026-08-17T10:28:00Z', location: { label: 'GoodLife Fitness Orangeville' }, metadata: { workoutId: 'workout-123' } },
      { id: 'gym-out', eventType: 'leave_gym', activityFamily: 'gym', occurredAt: '2026-08-17T10:31:00Z', location: { label: 'GoodLife Fitness Orangeville' } }
    ];
    const analysis = buildPeriodAnalysis(events, bounds);
    const workouts = buildWorkoutRecords(analysis.events, analysis.sessions, APP_TIMEZONE);
    expect(workouts).toHaveLength(1);
    expect(workouts[0]).toMatchObject({
      identity: 'workout-123', title: 'Legs Workout', durationSeconds: 4140,
      exerciseCount: 1, setCount: 2, location: 'GoodLife Fitness Orangeville'
    });
    expect(workouts[0].exercises[0]).toMatchObject({
      name: 'Hack Squats',
      sets: [
        { number: 1, weight: '180', reps: '10', rpe: '8' },
        { number: 2, weight: '200', reps: '8', rpe: '9' }
      ]
    });
    const category = analysis.categories.find((item) => item.label === 'Gym/Fitness');
    const focused = buildCategoryAnalysis(category, analysis, buildPeriodAnalysis([], bounds), bounds);
    expect(focused).toMatchObject({ sessionCount: 1, workoutCount: 1, totalSeconds: 4860, totalWorkoutSeconds: 4140 });
  });

  it('builds explicit completed and active Work attendance from canonical boundaries', () => {
    const completedBounds = getPeriodBounds('day', '2026-08-16');
    const completed = buildPeriodAnalysis([
      { id: 'arrive', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-16T11:02:00Z', location: { label: 'Docksteader' }, metadata: { sentAtIso: '2026-08-16T11:02:03Z' }, receivedAt: '2026-08-16T11:02:04Z' },
      { id: 'leave', eventType: 'leave_work', activityFamily: 'work', occurredAt: '2026-08-16T20:18:00Z', location: { label: 'Docksteader' }, metadata: { sentAtIso: '2026-08-16T20:18:03Z' }, receivedAt: '2026-08-16T20:18:04Z' }
    ], completedBounds);
    const completedRows = buildWorkAttendance(completed.sessions);
    expect(completedRows[0]).toMatchObject({ status: 'Completed', totalSeconds: 33360, location: 'Docksteader' });
    expect(completedRows[0].arrivedAt.toISOString()).toBe('2026-08-16T11:02:00.000Z');
    expect(completedRows[0].leftAt.toISOString()).toBe('2026-08-16T20:18:00.000Z');
    expect(completedRows[0].arrivalSentAt.toISOString()).toBe('2026-08-16T11:02:03.000Z');

    const activeBounds = getPeriodBounds('day', '2026-08-17');
    const active = buildPeriodAnalysis([
      { id: 'arrive-active', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T10:57:00Z' }
    ], activeBounds, { includeActive: true, now: new Date('2026-08-17T18:28:00Z') });
    expect(buildWorkAttendance(active.sessions)[0]).toMatchObject({ status: 'In progress', leftAt: null, totalSeconds: 27060 });
  });

  it('labels missing Work arrivals and departures without fabricating a boundary', () => {
    const bounds = getPeriodBounds('day', '2026-08-11');
    const missingDeparture = buildPeriodAnalysis([
      { id: 'arrive-only', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-11T11:00:00Z' }
    ], bounds, { includeActive: false });
    expect(buildWorkAttendance(missingDeparture.sessions)[0]).toMatchObject({ status: 'Incomplete', missingBoundary: 'end', leftAt: null, totalSeconds: null });
    const missingArrival = buildPeriodAnalysis([
      { id: 'leave-only', eventType: 'leave_work', activityFamily: 'work', occurredAt: '2026-08-11T20:00:00Z' }
    ], bounds, { includeActive: false });
    expect(buildWorkAttendance(missingArrival.sessions)[0]).toMatchObject({ status: 'Incomplete', missingBoundary: 'start', arrivedAt: null, totalSeconds: null });
    expect(buildWorkAttendance(missingArrival.sessions)[0].leftAt.toISOString()).toBe('2026-08-11T20:00:00.000Z');
  });

  it('shows Work as ended elsewhere without inventing a departure or duration', () => {
    const bounds = getPeriodBounds('day', '2026-08-19');
    const analysis = buildPeriodAnalysis([
      { id: 'work-in', eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-19T11:00:00Z', location: { label: 'Docksteader' } },
      { id: 'elsewhere', eventType: 'arrive_location', eventClass: 'location', activityFamily: 'location', occurredAt: '2026-08-19T19:00:00Z', location: { label: 'Coffee shop' } }
    ], bounds, { includeActive: true, now: new Date('2026-08-19T20:00:00Z') });
    const attendance = buildWorkAttendance(analysis.sessions);
    expect(attendance[0]).toMatchObject({
      status: 'Ended elsewhere', leftAt: null, totalSeconds: null,
      supersededByLocation: 'Coffee shop',
      statusDetail: 'Departure was not recorded. A later arrival at Coffee shop confirms this visit ended.'
    });
  });

  it.each(['week', 'month', 'year'])('keeps Work attendance history available in %s analysis', (period) => {
    const bounds = getPeriodBounds(period, '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: `${period}-arrive-1`, eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-17T11:00:00Z' },
      { id: `${period}-leave-1`, eventType: 'leave_work', activityFamily: 'work', occurredAt: '2026-08-17T19:00:00Z' },
      { id: `${period}-arrive-2`, eventType: 'arrive_work', activityFamily: 'work', occurredAt: '2026-08-18T11:15:00Z' },
      { id: `${period}-leave-2`, eventType: 'leave_work', activityFamily: 'work', occurredAt: '2026-08-18T20:00:00Z' }
    ], bounds);
    const category = analysis.sessionCategories.find((item) => item.label === 'Work');
    expect(buildCategoryAnalysis(category, analysis, buildPeriodAnalysis([], bounds), bounds).attendance).toHaveLength(2);
  });

  it('exposes timed and point categories together without putting moments into duration totals', () => {
    const bounds = getPeriodBounds('day', '2026-08-17');
    const analysis = buildPeriodAnalysis([
      { id: 'work', activityFamily: 'work', startAt: '2026-08-17T11:00:00Z', endAt: '2026-08-17T19:00:00Z' },
      { id: 'spotify', eventType: 'start_spotify', activityFamily: 'spotify', occurredAt: '2026-08-17T20:00:00Z' },
      { id: 'journal', eventType: 'journal_entry', activityFamily: 'journal', occurredAt: '2026-08-17T21:00:00Z', metadata: { note: 'A useful reflection' } }
    ], bounds);
    expect(analysis.sessionCategories.map((category) => category.label)).toContain('Work');
    expect(analysis.pointCategories.map((category) => category.label)).toEqual(expect.arrayContaining(['Spotify', 'Journal']));
    expect(analysis.activityEntries.map((entry) => entry.pointCategory)).toEqual(expect.arrayContaining(['Spotify', 'Journal']));
    expect(analysis.timedSeconds).toBe(28800);
  });

  it('filters seven-day, yearly, and all-time tally ranges', () => {
    const now = new Date('2026-08-17T16:00:00Z');
    const events = [
      { id: 'old', occurredAt: '2025-01-01T12:00:00Z' },
      { id: 'recent', occurredAt: '2026-08-11T12:00:00Z' },
      { id: 'today', occurredAt: '2026-08-17T12:00:00Z' }
    ];
    expect(filterLifeEventsByRange(events, getActivityTallyRange('7d', now)).map((event) => event.id)).toEqual(['recent', 'today']);
    expect(filterLifeEventsByRange(events, getActivityTallyRange('year', now)).map((event) => event.id)).toEqual(['recent', 'today']);
    expect(filterLifeEventsByRange(events, getActivityTallyRange('all', now))).toHaveLength(3);
  });

  it('builds comparisons and safe empty/partial states', () => {
    expect(formatDuration(2713)).toBe('45m');
    expect(buildComparison(
      { timedSeconds: 3600, events: [{}] },
      { timedSeconds: 1800, events: [{}] }
    )).toMatchObject({ deltaSeconds: 1800, hasPrevious: true });
    expect(buildPeriodAnalysis([], getPeriodBounds('day', '2026-08-11'))).toMatchObject({ timedSeconds: 0, activeCount: 0, incompleteCount: 0 });
  });

  it('toggles and clears donut selection deterministically', () => {
    expect(toggleActivitySelection(null, 'Work')).toBe('Work');
    expect(toggleActivitySelection('Work', 'Gym/Fitness')).toBe('Gym/Fitness');
    expect(toggleActivitySelection('Gym/Fitness', 'Gym/Fitness')).toBeNull();
  });
});

describe('main-calendar days', () => {
  const calendarDay = (overrides = {}) => ({
    id: 'cal-day', sourceApp: 'timelefttolive', sourceRecordId: 'calendar:ev1:2026-08-18', eventType: 'calendar_event', eventClass: 'project',
    activityFamily: 'calendar', categoryId: 'calendar', title: 'Work trip — day 2 of 3', occurredAt: '2026-08-18T04:00:00Z',
    receivedAt: '2026-08-18T15:30:00Z', metadata: { dateOnly: true, dateId: '2026-08-18', calendarEventId: 'ev1', note: 'Client visit' },
    ...overrides
  });

  it('are their own Calendar category whatever the title says, and never show a clock time', () => {
    expect(getTallyActivityLabel(calendarDay())).toBe('Calendar');
    expect(getTallyActivityLabel(calendarDay({ title: 'Home renovation' }))).toBe('Calendar');
    expect(getActivityDisplayTime(calendarDay())).toBeNull();
    expect(getMeaningfulEventDetails(calendarDay()).note).toBe('Client visit');
  });

  it('show on their day as an all-day Calendar moment, beside the timed activities', () => {
    const bounds = getPeriodBounds('day', '2026-08-18');
    const analysis = buildPeriodAnalysis([
      calendarDay(),
      { id: 'timed', sourceRecordId: 'spotify/timed', eventType: 'start_spotify', occurredAt: '2026-08-18T11:00:00Z' }
    ], bounds);
    const timeline = buildChronologicalActivityTimeline(analysis, APP_TIMEZONE);
    const entry = timeline.entries.find((candidate) => candidate.event.id === 'cal-day');
    expect(entry).toMatchObject({ type: 'moment', pointCategory: 'Calendar', allDay: true, at: null, dateId: '2026-08-18', title: 'Work trip — day 2 of 3', icon: '📅' });
    expect(timeline.groups.map((group) => group.dateId)).toEqual(['2026-08-18']);
    expect(timeline.entries.find((candidate) => candidate.event.id === 'timed').allDay).toBe(false);
  });
});
