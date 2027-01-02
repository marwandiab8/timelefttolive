import { useEffect, useState } from 'react';
import { activityCalendar } from '../services/activityCalendar.js';

const timeLabel = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const dayLabel = (dateId) => new Date(`${dateId}T12:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** How it stands, in a sentence or two. */
export function describeActivityCalendar(status) {
  if (!status?.enabled) return status?.link ? 'Off. The calendar stays as it was.' : 'Off.';
  const parts = [`On, shared with ${status.sharedWith}.`];
  if (status.waitingDays) parts.push(`${status.waitingDays} ${status.waitingDays === 1 ? 'day is' : 'days are'} still being filled in.`);
  else if (status.firstDay && !status.historyDone) parts.push(`Older activities are being added a little at a time; it goes back to ${dayLabel(status.firstDay)} so far.`);
  if (status.lastSyncAt) parts.push(`Last updated ${timeLabel(status.lastSyncAt)}.`);
  return parts.join(' ');
}

export function ActivityCalendarPanel({ status, busy, error, onTurnOn, onTurnOff }) {
  return (
    <div className="stack">
      <p>Everything on your Activity page, in a Google Calendar of its own, so your normal calendar stays as it is. New activities show there within a few minutes.</p>
      {status && <p className="muted" aria-live="polite">{describeActivityCalendar(status)}</p>}
      {status?.lastError && <p className="error">{status.lastError}</p>}
      {error && <p className="error">{error}</p>}
      <div className="digest-actions">
        {status?.enabled
          ? <button className="secondary" type="button" onClick={onTurnOff} disabled={Boolean(busy)}>{busy ? 'Turning off…' : 'Turn off'}</button>
          : <button className="primary" type="button" onClick={onTurnOn} disabled={!status || Boolean(busy)}>{busy ? 'Setting up…' : 'Turn on'}</button>}
        {status?.enabled && status.link && <a href={status.link} target="_blank" rel="noreferrer">Add it to my Google Calendar</a>}
      </div>
      <p className="muted">It starts with the last 90 days, then works back through everything older over about a week. Journal entries show only that there was one, and photos stay in the app. Nothing in it marks you as busy or sends a reminder.</p>
    </div>
  );
}

/** The on switch for the separate Google Calendar of activities. Owner only. */
export default function ActivityCalendarManager({ calendarId, onClose }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    activityCalendar(calendarId)
      .then((result) => { if (!cancelled) setStatus(result); })
      .catch((err) => { if (!cancelled) setError(err?.message || 'Could not check the activity calendar.'); });
    return () => { cancelled = true; };
  }, [calendarId]);

  async function run(action) {
    setBusy(action);
    setError('');
    try {
      setStatus(await activityCalendar(calendarId, action));
    } catch (err) {
      setError(err?.message || 'That did not work. Try again.');
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="modal-backdrop">
      <section className="panel modal" role="dialog" aria-modal="true" aria-labelledby="activity-calendar-title">
        <header className="panel-header">
          <div>
            <p className="eyebrow">Google Calendar</p>
            <h2 id="activity-calendar-title">Time Left To Live Activities</h2>
          </div>
          <button className="ghost" type="button" onClick={onClose}>Close</button>
        </header>
        <ActivityCalendarPanel status={status} busy={busy} error={error} onTurnOn={() => run('turnOn')} onTurnOff={() => run('turnOff')} />
      </section>
    </div>
  );
}
