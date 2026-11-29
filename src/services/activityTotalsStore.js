// The Firestore side of My totals' kept yearly totals for the app (src/utils/activityTotals.js, loadClosedTotals).
// It takes the Firestore instance, so the same code runs in the browser and, against the emulators, in a check.
import { collection, doc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, Timestamp, where } from 'firebase/firestore';
import { EARLIEST_OCCURRED_AT_MS } from '../utils/activityTotals.js';

export function createActivityTotalsStore(db, calendarId) {
  const calendarRef = doc(db, 'lifeCalendars', calendarId);
  const lifeEvents = collection(calendarRef, 'lifeEvents');
  return {
    async firstEventAt() {
      const snapshot = await getDocs(query(
        lifeEvents,
        where('occurredAt', '>=', Timestamp.fromMillis(EARLIEST_OCCURRED_AT_MS)),
        orderBy('occurredAt', 'asc'),
        limit(1)
      ));
      return snapshot.docs[0]?.get('occurredAt')?.toDate?.() || null;
    },
    async readSummaries(version) {
      const snapshot = await getDocs(query(collection(calendarRef, 'activityTotals'), where('version', '==', version)));
      return new Map(snapshot.docs.map((summary) => [summary.get('year'), summary.data()]));
    },
    async readMarks() {
      const snapshot = await getDocs(collection(calendarRef, 'activityTotalsChanges'));
      return new Map(snapshot.docs.map((mark) => [mark.get('year'), mark.get('changedAtMs')]));
    },
    async readEvents(start, end) {
      const snapshot = await getDocs(query(
        lifeEvents,
        where('occurredAt', '>=', Timestamp.fromDate(start)),
        where('occurredAt', '<', Timestamp.fromDate(end)),
        orderBy('occurredAt', 'asc')
      ));
      return snapshot.docs.map((eventDoc) => ({ id: eventDoc.id, ...eventDoc.data() }));
    },
    saveSummary(summary) {
      return setDoc(doc(calendarRef, 'activityTotals', `${summary.version}_${summary.year}`), { ...summary, savedAt: serverTimestamp() });
    }
  };
}
