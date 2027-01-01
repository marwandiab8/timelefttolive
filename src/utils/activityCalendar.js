// The Activity page's "What happened" as Google Calendar events (docs/activity-google-calendar.md). Pure: it takes life
// events and says which calendar events a run of days should have; functions/src/activityCalendar.js keeps the owner's
// separate "Time Left To Live Activities" calendar in line with that. It builds on the same sessions and moments as the
// page, so a drive's start and finish are one event here too.
import {
  APP_TIMEZONE,
  buildChronologicalActivityTimeline,
  buildPeriodAnalysis,
  formatDuration,
  getEventDisplayTitle,
  getEventTime,
  getMeaningfulEventDetails,
  getPeriodBounds
} from './lifeEventUtils.js';

const DAY_MS = 24 * 3600 * 1000;
// An open Home stay runs up to 7 days, so a day needs the events a week either side of it to pair its boundaries.
const PAIRING_MARGIN_MS = 8 * DAY_MS;
// Google Calendar draws nothing shorter than this, and an event there needs an end.
const MOMENT_MS = 60 * 1000;
const ARRIVAL_BEFORE_MS = 10 * 60 * 1000;
const ARRIVAL_AFTER_MS = 20 * 60 * 1000;

// Google's event colours (1 to 11), close to the page's own.
const COLOR_IDS = {
  Work: '9',
  'Gym/Fitness': '11',
  Transportation: '6',
  Home: '10',
  Sleep: '1',
  Meals: '5',
  Reading: '3',
  Music: '2',
  Darts: '4',
  Calendar: '8'
};

const addDays = (dateId, days) => new Date(Date.parse(`${dateId}T12:00:00Z`) + (days * DAY_MS)).toISOString().slice(0, 10);

/** The life events needed to work out firstDay..lastDay: { start, end } for an occurredAt query. */
export function activityCalendarWindow(firstDay, lastDay, timeZone = APP_TIMEZONE) {
  return {
    start: new Date(getPeriodBounds('day', firstDay, timeZone).start.getTime() - PAIRING_MARGIN_MS),
    end: new Date(getPeriodBounds('day', lastDay, timeZone).end.getTime() + PAIRING_MARGIN_MS)
  };
}

const typeOf = (event) => String(event?.eventType || '').trim().toLowerCase();

/** Where a drive ended: the place arrived at around its finish, by name, or ''. */
export function driveDestination(session, events) {
  const named = String(session?.event?.metadata?.destinationName || session?.event?.metadata?.destination || '').trim();
  if (named) return named;
  if (!session?.endAt) return '';
  const from = session.endAt.getTime() - ARRIVAL_BEFORE_MS;
  const nextStart = events
    .filter((event) => typeOf(event) === 'start_drive' && getEventTime(event) > session.endAt)
    .reduce((earliest, event) => Math.min(earliest, getEventTime(event).getTime()), Infinity);
  const until = Math.min(session.endAt.getTime() + ARRIVAL_AFTER_MS, nextStart);
  const arrivals = events.filter((event) => {
    const at = getEventTime(event)?.getTime();
    return /^arrive_/.test(typeOf(event)) && at >= from && at <= until && at > session.startAt.getTime();
  });
  if (arrivals.some((event) => typeOf(event) === 'arrive_home')) return 'home';
  const place = arrivals.map((event) => getMeaningfulEventDetails(event).location).find(Boolean);
  if (place) return /^(?:home|house)$/i.test(place) ? 'home' : place;
  if (arrivals.some((event) => typeOf(event) === 'arrive_work')) return 'work';
  if (arrivals.some((event) => typeOf(event) === 'arrive_gym')) return 'the gym';
  const label = String(session.endEvent?.metadata?.driveLocationLabel || '').trim();
  if (/^(?:home|house)$/i.test(label)) return 'home';
  // The Shortcut can send bare coordinates as the label.
  return /[a-z]/i.test(label) ? label : '';
}

function sessionTitle(entry, events) {
  if (entry.incomplete) return getEventDisplayTitle(entry.startEvent || entry.endEvent);
  let title = entry.title;
  if (entry.category === 'Transportation') {
    const destination = driveDestination(entry.session, events);
    if (destination) title = destination === 'home' ? 'Drive home' : `Drive to ${destination}`;
    else if (/^(?:started driving|travel)$/i.test(title)) title = 'Drive';
  }
  return entry.active ? `${title} (in progress)` : title;
}

function description(entry) {
  const lines = [entry.type === 'session' ? entry.category : entry.pointCategory];
  if (entry.active) lines.push('In progress: the end is added when it is recorded.');
  else if (entry.incomplete) lines.push(entry.statusDetail || 'Incomplete');
  else if (entry.type === 'session' && Number.isFinite(entry.durationSeconds)) {
    lines.push(`${entry.category === 'Sleep' ? 'Time asleep' : 'Duration'}: ${formatDuration(entry.durationSeconds)}`);
  } else if (!entry.allDay) {
    lines.push('A moment: no duration was recorded.');
  }
  // The journal's words stay in the app; this calendar only says there was an entry.
  if (entry.type === 'moment' && entry.pointCategory !== 'Journal') {
    const { track, artist, album, playlist } = entry.details || {};
    const music = [track, artist, album, playlist].filter(Boolean).join(' · ');
    if (music) lines.push(music);
  }
  return lines.filter(Boolean).join('\n');
}

const sourceIds = (entry) => {
  const session = entry.session;
  const events = entry.type === 'session' ? [session?.startEvent, session?.endEvent, ...(session?.musicEvents || [])] : entry.events || [];
  return [...new Set(events.map((event) => event?.id).filter(Boolean))].sort();
};

/**
 * The calendar events that should start on firstDay..lastDay (Toronto dates), given the life events in
 * activityCalendarWindow. Each has a stable `key` (the same activity keeps it when its finish arrives or its times are
 * edited), the `day` it starts on, `open` while it is in progress, the life events it came from, and the Google
 * Calendar `event` body.
 */
export function planActivityCalendar(events, { firstDay, lastDay, now = new Date(), timeZone = APP_TIMEZONE } = {}) {
  const source = Array.isArray(events) ? events : [];
  const analysis = buildPeriodAnalysis(source, null, { includeActive: true, now });
  const seen = new Map();
  const planned = [];
  buildChronologicalActivityTimeline(analysis, timeZone).entries.forEach((entry) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.dateId) || entry.dateId < firstDay || entry.dateId > lastDay) return;
    // Files and photos stay in the app, whatever their name makes them look like ("note.jpg").
    if (entry.type === 'moment' && (entry.pointCategory === 'Attachments' || entry.event?._journal?.kind === 'media')) return;
    const ids = sourceIds(entry);
    const base = `${entry.type}|${entry.stableIdentity || ids[0] || entry.id}`;
    const repeat = seen.get(base) || 0;
    seen.set(base, repeat + 1);
    const journal = entry.type === 'moment' && entry.pointCategory === 'Journal';
    const title = journal ? 'Journal entry' : entry.type === 'session' ? sessionTitle(entry, source) : entry.title;
    const category = entry.type === 'session' ? entry.category : entry.pointCategory;
    const location = entry.type === 'session' ? entry.location : journal ? '' : entry.details?.location || '';
    const times = entry.at
      ? {
        start: { dateTime: entry.at.toISOString(), timeZone },
        end: {
          dateTime: new Date(entry.endAt && !entry.active
            ? Math.max(entry.endAt.getTime(), entry.at.getTime() + MOMENT_MS)
            : entry.at.getTime() + MOMENT_MS).toISOString(),
          timeZone
        }
      }
      : { start: { date: entry.dateId }, end: { date: addDays(entry.dateId, 1) } };
    planned.push({
      key: repeat ? `${base}#${repeat}` : base,
      day: entry.dateId,
      open: Boolean(entry.active),
      journal,
      sourceIds: ids,
      event: {
        summary: String(title || category || 'Activity').slice(0, 300),
        description: description(entry),
        location: String(location || ''),
        ...times,
        ...(COLOR_IDS[category] ? { colorId: COLOR_IDS[category] } : {}),
        // Never busy time and never a reminder: it is a record of the day, not an appointment.
        transparency: 'transparent',
        reminders: { useDefault: false, overrides: [] }
      }
    });
  });
  return planned;
}
