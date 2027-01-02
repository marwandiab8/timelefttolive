import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/activityCalendar.js', () => ({ activityCalendar: () => new Promise(() => {}) }));
const { ActivityCalendarPanel, default: ActivityCalendarManager } = await import('./ActivityCalendarManager.jsx');

const on = { enabled: true, sharedWith: 'owner@example.test', link: 'https://calendar.google.com/calendar/r?cid=abc', waitingDays: 76, lastSyncAt: null, lastError: '' };

describe('the activity calendar switch', () => {
  it('waits for the status before it can be turned on', () => {
    expect(renderToStaticMarkup(<ActivityCalendarManager calendarId="c1" onClose={() => {}} />)).toMatch(/<button class="primary" type="button" disabled="">Turn on/);
  });

  it('offers to turn on when off', () => {
    const html = renderToStaticMarkup(<ActivityCalendarPanel status={{ enabled: false, link: '' }} />);
    expect(html).toMatch(/<button class="primary" type="button">Turn on/);
    expect(html).not.toContain('Add it to my Google Calendar');
  });

  it('shows who it is shared with, the link and what is still filling in when on', () => {
    const html = renderToStaticMarkup(<ActivityCalendarPanel status={on} />);
    expect(html).toContain('On, shared with owner@example.test. 76 days are still being filled in.');
    expect(html).toContain('href="https://calendar.google.com/calendar/r?cid=abc"');
    expect(html).toContain('Turn off');
  });

  it('says how far back it goes until the history is in', () => {
    const filled = { ...on, waitingDays: 0, firstDay: '2024-03-10', historyDone: false };
    expect(renderToStaticMarkup(<ActivityCalendarPanel status={filled} />)).toContain('it goes back to Mar 10, 2024 so far.');
    expect(renderToStaticMarkup(<ActivityCalendarPanel status={{ ...filled, historyDone: true }} />)).not.toContain('so far');
  });

  it('shows what went wrong', () => {
    expect(renderToStaticMarkup(<ActivityCalendarPanel status={{ ...on, lastError: 'The API is off.' }} />)).toContain('The API is off.');
  });
});
