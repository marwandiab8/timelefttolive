#!/usr/bin/env node
// Backfills the activity wheel from a location-history CSV export (LC_export.csv): one place_stay
// life event per row, with its own start and end. See scripts/lcExportMapping.mjs for the format
// and for how each label becomes a slice.
//
//   node scripts/importLcExport.js --project <firebase-project> --file /path/to/LC_export.csv
//   node scripts/importLcExport.js --project <firebase-project> --file /path/to/LC_export.csv --apply
//
// Without --apply nothing is written: it prints the slices, hours and the cutoff it would use.
//
// Overlap: stays that end after the calendar's first place arrival or departure from another source
// (GridlineAI's arrive_home, leave_work, arrive_location...) are skipped, so the import never doubles up
// on tracked days. Pass --before YYYY-MM-DD to pick the cutoff yourself, or --include-overlap to import
// every row.
//
// Re-running is safe: each stay's id comes from its start, end and label, so a second run finds the
// events it wrote (status "duplicate"), and a stay you deleted in the app stays deleted (tombstone).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { EARLIEST_OCCURRED_AT_MS } from '../src/utils/activityTotals.js';
import { parseArgs, resolveCalendar } from './backfillCanonicalLifeEvents.js';
import {
  INTEGRATION_ID,
  buildStayPayload,
  parseLcExport,
  summarizeRows
} from './lcExportMapping.mjs';

const require = createRequire(import.meta.url);
const { normalizeLifeEventRecord, upsertLifeEventRecord } = require('../functions/src/ingestion/lifeEventFoundation.js');
const { dateIdToZonedDate, isValidDateId } = require('../functions/src/ingestion/dateId.js');

const DEFAULT_CONCURRENCY = 20;

function fail(message) {
  throw new Error(message);
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const PLACE_BOUNDARY = /^(arrive|leave)_/;
const SCAN_PAGE = 500;

/**
 * When the calendar's own place tracking starts: its first arrival or departure (home, work, gym or a place) from
 * another source. The export is place stays, so that is where it hands over. Other life events say nothing about it:
 * calendar entries go back decades, and darts and reports aren't places. Events with no date sort before every date,
 * so the scan starts at the earliest date instead.
 */
async function findPlaceTrackingStart(calendarRef) {
  let page = calendarRef.collection('lifeEvents')
    .where('occurredAt', '>=', Timestamp.fromMillis(EARLIEST_OCCURRED_AT_MS))
    .orderBy('occurredAt')
    .select('occurredAt', 'eventType', 'integrationId')
    .limit(SCAN_PAGE);
  for (;;) {
    const snapshot = await page.get();
    const first = snapshot.docs.find((doc) => (
      doc.get('integrationId') !== INTEGRATION_ID && PLACE_BOUNDARY.test(String(doc.get('eventType') || ''))
    ));
    if (first) return toDate(first.get('occurredAt'));
    if (snapshot.size < SCAN_PAGE) return null;
    page = page.startAfter(snapshot.docs.at(-1));
  }
}

async function runPool(items, concurrency, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectId = typeof args.project === 'string' ? args.project.trim() : '';
  if (!projectId) fail('Missing required --project argument.');
  const file = typeof args.file === 'string' ? args.file : '';
  if (!file) fail('Missing required --file argument (the LC_export.csv path).');
  const apply = args.apply === true;
  const includeOverlap = args['include-overlap'] === true;
  const before = typeof args.before === 'string' ? args.before : '';
  if (before && !isValidDateId(before)) fail('--before must be a valid YYYY-MM-DD date.');
  const concurrency = Number(args.concurrency || DEFAULT_CONCURRENCY);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) fail('--concurrency must be 1-100.');

  const rows = parseLcExport(readFileSync(file, 'utf8'));

  const app = initializeApp({ projectId }, `lc-export-import-${Date.now()}`);
  const db = getFirestore(app);
  const calendarSnapshot = await resolveCalendar(db, args['calendar-id'] || args.calendarId);
  const calendar = { id: calendarSnapshot.id, ...calendarSnapshot.data() };
  if (!calendar.ownerUid) fail('Resolved calendar has no ownerUid.');

  let cutoff = null;
  let cutoffReason = 'none (--include-overlap)';
  if (before) {
    cutoff = dateIdToZonedDate(before, 'America/Toronto');
    cutoffReason = `--before ${before}`;
  } else if (!includeOverlap) {
    cutoff = await findPlaceTrackingStart(calendarSnapshot.ref);
    cutoffReason = cutoff ? 'first place arrival or departure already in the calendar' : 'none (the calendar has no place tracking yet)';
  }

  const valid = rows.filter((row) => !row.error);
  const kept = cutoff ? valid.filter((row) => row.endAt <= cutoff) : valid;
  const summary = summarizeRows(kept);
  const context = {
    integrationId: INTEGRATION_ID,
    calendarId: calendar.id,
    connectionId: INTEGRATION_ID,
    timeLeftUserId: calendar.ownerUid,
    connection: null
  };

  console.log(JSON.stringify({
    status: 'plan',
    mode: apply ? 'apply' : 'dry-run',
    projectId,
    calendarId: calendar.id,
    rowsInFile: rows.length,
    invalidRows: summary.errors,
    cutoff: cutoff ? cutoff.toISOString() : null,
    cutoffReason,
    skippedForOverlap: valid.length - kept.length,
    toImport: kept.length,
    firstStay: kept[0]?.startAt.toISOString() || null,
    lastStay: kept.at(-1)?.endAt.toISOString() || null,
    slices: summary.slices,
    placedByKeywordOrFallback: summary.unmapped
  }, null, 2));

  const payloads = kept.map((row) => ({ row, payload: normalizeLifeEventRecord(buildStayPayload(row), context) }));
  if (!apply) {
    console.log(JSON.stringify({ status: 'dry-run complete', validated: payloads.length, note: 'Re-run with --apply to write.' }));
    return;
  }

  const counts = {};
  const failures = [];
  let done = 0;
  await runPool(payloads, concurrency, async ({ row, payload }) => {
    try {
      const result = await upsertLifeEventRecord(db, payload);
      counts[result.status] = (counts[result.status] || 0) + 1;
    } catch (error) {
      counts.error = (counts.error || 0) + 1;
      if (failures.length < 20) failures.push({ line: row.line, code: error.code || null, message: error.message });
    }
    done += 1;
    if (done % 1000 === 0) console.log(JSON.stringify({ status: 'progress', done, of: payloads.length, counts }));
  });

  console.log(JSON.stringify({ status: 'complete', written: payloads.length, counts, failures }, null, 2));
  if (counts.error) process.exitCode = 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ status: 'error', message: error.message }));
    process.exit(1);
  });
}
