import { httpsCallable } from 'firebase/functions';
import { functions } from './functions.js';

/**
 * The separate Google Calendar of activities (docs/activity-google-calendar.md): 'status', 'turnOn' or 'turnOff'.
 * Each answers with how it stands: { enabled, name, sharedWith, link, firstDay, lastSyncAt, lastError, waitingDays }.
 */
export async function activityCalendar(calendarId, action = 'status') {
  if (!functions) throw new Error('The activity calendar is unavailable until Firebase is configured.');
  const result = await httpsCallable(functions, 'activityCalendar')({ calendarId, action });
  return result.data;
}
