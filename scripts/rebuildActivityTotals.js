#!/usr/bin/env node
// Builds My totals' kept yearly summaries (lifeCalendars/{id}/activityTotals, src/utils/activityTotals.js) here
// instead of in the app, so the first time My totals opens after a large import, or after a deploy that changes the
// tally code, it doesn't read every past year itself. The app does the same on its own if this isn't run.
//
//   node scripts/rebuildActivityTotals.js --project <firebase-project>            # dry run: what would be rebuilt
//   node scripts/rebuildActivityTotals.js --project <firebase-project> --apply    # rebuild and keep them
//
// Run it from the commit that is deployed: the version it writes is a hash of that checkout's tally code, and the
// app only uses summaries with its own version. A year changed in the last 30 minutes is rebuilt but not kept
// (see TOTALS_SETTLE_MS); run it again later for that year.
import { fileURLToPath } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { parseArgs, resolveCalendar } from './backfillCanonicalLifeEvents.js';
import { activityTotalsVersion } from './activityTotalsVersion.mjs';
import { EARLIEST_OCCURRED_AT_MS, loadClosedTotals } from '../src/utils/activityTotals.js';

function adminTotalsStore(calendarRef) {
  const lifeEvents = calendarRef.collection('lifeEvents');
  return {
    async firstEventAt() {
      const snapshot = await lifeEvents
        .where('occurredAt', '>=', Timestamp.fromMillis(EARLIEST_OCCURRED_AT_MS))
        .orderBy('occurredAt', 'asc')
        .limit(1)
        .get();
      return snapshot.docs[0]?.get('occurredAt')?.toDate() || null;
    },
    async readSummaries(version) {
      const snapshot = await calendarRef.collection('activityTotals').where('version', '==', version).get();
      return new Map(snapshot.docs.map((summary) => [summary.get('year'), summary.data()]));
    },
    async readMarks() {
      const snapshot = await calendarRef.collection('activityTotalsChanges').get();
      return new Map(snapshot.docs.map((mark) => [mark.get('year'), mark.get('changedAtMs')]));
    },
    async readEvents(start, end) {
      const snapshot = await lifeEvents
        .where('occurredAt', '>=', Timestamp.fromDate(start))
        .where('occurredAt', '<', Timestamp.fromDate(end))
        .orderBy('occurredAt', 'asc')
        .get();
      return snapshot.docs.map((eventDoc) => ({ id: eventDoc.id, ...eventDoc.data() }));
    },
    async saveSummary(summary) {
      await calendarRef.collection('activityTotals').doc(`${summary.version}_${summary.year}`)
        .set({ ...summary, savedAt: FieldValue.serverTimestamp() });
    }
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectId = typeof args.project === 'string' ? args.project.trim() : '';
  if (!projectId) throw new Error('Missing required --project argument.');
  const apply = args.apply === true;
  const version = activityTotalsVersion();

  const db = getFirestore(initializeApp({ projectId }, `activity-totals-${Date.now()}`));
  const calendarSnapshot = await resolveCalendar(db, args['calendar-id'] || args.calendarId);
  const calendar = calendarSnapshot.data() || {};
  const result = await loadClosedTotals(adminTotalsStore(calendarSnapshot.ref), {
    version,
    save: apply,
    calendarId: calendarSnapshot.id,
    ownerUid: calendar.ownerUid,
    includeActive: true
  });
  const kept = result.years.filter((year) => !result.rebuilt.includes(year));
  console.log(JSON.stringify({
    status: 'complete',
    mode: apply ? 'apply' : 'dry-run',
    projectId,
    calendarId: calendarSnapshot.id,
    version,
    closedYears: result.years.length ? `${result.years[0]}-${result.years.at(-1)}` : null,
    alreadyKept: kept.length,
    rebuilt: result.rebuilt,
    saved: result.saved,
    notKeptChangedInLast30Minutes: result.unsettled,
    saveErrors: result.saveErrors,
    eventsRead: result.segments.filter((segment) => result.rebuilt.includes(segment.year))
      .reduce((sum, segment) => sum + segment.eventCount, 0)
  }, null, 2));
  if (result.saveErrors.length) process.exitCode = 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ status: 'error', message: error.message }));
    process.exit(1);
  });
}
