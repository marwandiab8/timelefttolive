import { describe, expect, it } from 'vitest';
import { activityCalendarWindow, planActivityCalendar } from './activityCalendar.js';

const event = (id, eventType, occurredAt, extra = {}) => ({
  id, sourceApp: 'gridlineai', sourceRecordId: id, eventType, eventClass: 'activity_boundary', occurredAt: new Date(occurredAt), timezone: 'America/Toronto', ...extra
});
const drive = (id, type, at, extra = {}) => event(id, type, at, {
  activityFamily: 'drive', categoryId: 'drive', title: type === 'start_drive' ? 'Started driving' : 'Finished driving', ...extra
});
const now = new Date('2027-01-01T23:00:00Z'); // 6 pm on Jan 1 in Toronto
const day = { firstDay: '2027-01-01', lastDay: '2027-01-01', now };
const plan = (events, options = day) => planActivityCalendar(events, options);

describe('planActivityCalendar', () => {
  it('makes one event of a drive, named after the place arrived at', () => {
    const events = [
      drive('d1', 'start_drive', '2027-01-01T15:12:00Z'),
      drive('d2', 'finish_drive', '2027-01-01T15:25:00Z'),
      event('a1', 'arrive_location', '2027-01-01T15:27:00Z', { eventClass: 'location', activityFamily: 'location', title: 'Arrived at location', location: { label: 'Anytime Fitness' } })
    ];
    const planned = plan(events);
    const trip = planned.find((item) => item.sourceIds.includes('d1'));
    expect(trip.event).toMatchObject({
      summary: 'Drive to Anytime Fitness',
      start: { dateTime: '2027-01-01T15:12:00.000Z', timeZone: 'America/Toronto' },
      end: { dateTime: '2027-01-01T15:25:00.000Z', timeZone: 'America/Toronto' },
      transparency: 'transparent',
      reminders: { useDefault: false, overrides: [] }
    });
    expect(trip.event.description).toBe('Transportation\nDuration: 13m');
    expect(trip.sourceIds).toEqual(['d1', 'd2']);
    expect(planned.map((item) => item.event.summary)).toEqual(['Drive to Anytime Fitness', 'Arrived at Anytime Fitness']);
  });

  it('names a drive home, and does not borrow the arrival of the next drive', () => {
    const events = [
      drive('d1', 'start_drive', '2027-01-01T15:00:00Z'),
      drive('d2', 'finish_drive', '2027-01-01T15:10:00Z'),
      drive('d3', 'start_drive', '2027-01-01T15:14:00Z'),
      drive('d4', 'finish_drive', '2027-01-01T15:22:00Z'),
      event('h1', 'arrive_home', '2027-01-01T15:23:00Z', { activityFamily: 'home', title: 'Arrived home' })
    ];
    const titles = Object.fromEntries(plan(events).map((item) => [item.sourceIds[0], item.event.summary]));
    expect(titles.d1).toBe('Drive');
    expect(titles.d3).toBe('Drive home');
  });

  it('keeps the same key from the start of a drive to its finish', () => {
    const start = drive('d1', 'start_drive', '2027-01-01T22:50:00Z');
    const [open] = plan([start]);
    expect(open).toMatchObject({ open: true, event: { summary: 'Drive (in progress)', end: { dateTime: '2027-01-01T22:51:00.000Z' } } });
    const [done] = plan([start, drive('d2', 'finish_drive', '2027-01-01T22:58:00Z')]);
    expect(done).toMatchObject({ key: open.key, open: false, event: { end: { dateTime: '2027-01-01T22:58:00.000Z' } } });
  });

  it('puts a stay on the day it began, and only there', () => {
    const events = [
      event('h1', 'arrive_home', '2026-12-28T23:00:00Z', { activityFamily: 'home', title: 'Arrived home' }),
      event('h2', 'leave_home', '2027-01-01T14:00:00Z', { activityFamily: 'home', title: 'Left home' })
    ];
    expect(plan(events)).toEqual([]);
    const [stay] = plan(events, { firstDay: '2026-12-28', lastDay: '2026-12-28', now });
    expect(stay).toMatchObject({ day: '2026-12-28', event: { summary: 'Home', end: { dateTime: '2027-01-01T14:00:00.000Z' } } });
  });

  it('shows an arrival whose departure never came as the moment it was', () => {
    const [arrival] = plan([event('w1', 'arrive_work', '2026-12-20T12:00:00Z', { activityFamily: 'work', title: 'Arrived at work' })], { firstDay: '2026-12-20', lastDay: '2026-12-20', now });
    expect(arrival).toMatchObject({ open: false, event: { summary: 'Arrived at Work' } });
    expect(arrival.event.description).toContain('Departure was not recorded');
  });

  it('makes main-calendar days all-day events', () => {
    const [trip] = plan([event('c1', 'calendar_event', '2027-01-01T05:00:00Z', {
      sourceApp: 'timelefttolive', eventClass: 'project', activityFamily: 'calendar', title: 'Trip — day 2 of 5', metadata: { dateOnly: true, dateId: '2027-01-01' }
    })]);
    expect(trip.event).toMatchObject({ summary: 'Trip — day 2 of 5', start: { date: '2027-01-01' }, end: { date: '2027-01-02' } });
  });

  it('keeps journal words and photos in the app, and hides entries the Shortcuts wrote', () => {
    const journal = (id, extra) => event(id, 'journal_entry', '2027-01-01T18:00:00Z', { eventClass: 'journal', activityFamily: 'journal', title: 'A private thought', ...extra });
    const planned = plan([
      journal('j1', { metadata: { note: 'Something private' }, _journal: { title: 'A private thought', note: 'Something private', occurredAt: '2027-01-01T18:00:00Z' } }),
      journal('j2', { excludeFromActivity: true }),
      event('p1', 'image', '2027-01-01T18:01:00Z', { eventClass: 'attachment', activityFamily: 'image', title: 'IMG_1.jpg' }),
      event('p2', 'image', '2027-01-01T18:02:00Z', { eventClass: 'attachment', activityFamily: 'image', title: 'note.jpg', _journal: { kind: 'media' } })
    ]);
    expect(planned.map((item) => item.event.summary)).toEqual(['Journal entry']);
    expect(planned[0].journal).toBe(true);
    expect(JSON.stringify(planned)).not.toMatch(/private/i);
  });

  it('asks for a week of life events either side', () => {
    const window = activityCalendarWindow('2027-01-01', '2027-01-01');
    expect(window.start.toISOString()).toBe('2026-12-24T05:00:00.000Z');
    expect(window.end.toISOString()).toBe('2027-01-10T05:00:00.000Z');
  });
});
