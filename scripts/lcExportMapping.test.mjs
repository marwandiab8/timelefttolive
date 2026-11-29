import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildStayPayload, mapLabelToSlice, parseLcExport, summarizeRows } from './lcExportMapping.mjs';
import { buildPeriodAnalysis, getPeriodBounds, getTallyActivityLabel } from '../src/utils/lifeEventUtils.js';

const require = createRequire(import.meta.url);
const { normalizeLifeEventRecord } = require('../functions/src/ingestion/lifeEventFoundation.js');

const HEADER = 'START DATE(UTC), END DATE(UTC), START TIME(LOCAL), END TIME(LOCAL), DURATION, NAME, LOCATION, NOTE';
const CSV = [
  HEADER,
  '',
  '2018-01-14 02:16:00, 2018-01-14 14:07:21, 2018-01-13 21:16:00 EST, 2018-01-14 09:07:21 EST, 42681, Home, Home, ',
  '2018-01-14 15:07:14, 2018-01-14 15:30:59, 2018-01-14 10:07:14 EST, 2018-01-14 10:30:59 EST, 1425, Groceries, Walmart Superstore, ',
  '2018-01-27 21:10:46, 2018-01-27 21:41:27, 2018-01-27 16:10:46 EST, 2018-01-27 16:41:27 EST, 1841, Dinner, A&W Canada, Had Dinner with David, fries and root beer ',
  '2018-01-28 10:00:00, 2018-01-28 10:00:00, x, x, 0, Transport, , ',
  'garbage'
].join('\n');

const CONTEXT = { integrationId: 'lc-export-import', calendarId: 'cal', connectionId: 'lc-export-import', timeLeftUserId: 'owner', connection: null };

test('parses stays, keeps notes with commas whole, and reports rows it cannot use', () => {
  const rows = parseLcExport(CSV);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].name, 'Home');
  assert.equal(rows[0].durationSeconds, 42681);
  assert.equal(rows[0].startAt.toISOString(), '2018-01-14T02:16:00.000Z');
  assert.equal(rows[1].location, 'Walmart Superstore');
  assert.equal(rows[2].note, 'Had Dinner with David, fries and root beer');
  assert.deepEqual(rows.slice(3).map((row) => row.error), ['not_positive_duration', 'too_few_columns']);
});

test('rejects a file that is not the export', () => {
  assert.throws(() => parseLcExport('name,address\nHome,1 Main St'), /unexpected header/);
});

test('maps export labels onto wheel slices', () => {
  const cases = {
    Home: 'Home',
    'Kingston home': 'Home',
    Sleep: 'Sleep',
    'Commute to work': 'Transportation',
    'Picking up David and Joseph from School': 'Errand',
    'Pow pow Carlos Funeral': 'Social',
    'At the trailer Loughborough lake': 'Trailer',
    'Fueled up truck': 'Fueling up',
    'Playing darts': 'Darts',
    Walk: 'Gym/Fitness',
    Other: 'Other'
  };
  for (const [label, slice] of Object.entries(cases)) assert.equal(mapLabelToSlice(label).slice, slice, label);
  assert.deepEqual(mapLabelToSlice('Lunch with Sam'), { slice: 'Meals', rule: 'keyword' });
  assert.deepEqual(mapLabelToSlice('Zorbing'), { slice: 'Other', rule: 'fallback' });
});

test('a stay becomes a valid timed place_stay whose slice is its mapped activity, not its title', () => {
  const [, , dinner] = parseLcExport(CSV);
  const payload = buildStayPayload(dinner);
  const normalized = normalizeLifeEventRecord(payload, CONTEXT);
  assert.equal(normalized.eventType, 'place_stay');
  assert.equal(normalized.durationSeconds, 1841);
  assert.equal(normalized.location.label, 'A&W Canada');
  assert.equal(normalized.metadata.note, 'Had Dinner with David, fries and root beer');
  assert.equal(getTallyActivityLabel(normalized), 'Meals');

  // "Carlos" contains "car": without placeActivity the title would make this Transportation.
  const funeral = buildStayPayload({ ...dinner, name: 'Pow pow Carlos Funeral' });
  assert.equal(getTallyActivityLabel(funeral), 'Social');
});

test('ids are stable across runs and differ between stays', () => {
  const rows = parseLcExport(CSV).filter((row) => !row.error);
  const first = rows.map((row) => buildStayPayload(row).sourceRecordId);
  const second = parseLcExport(CSV).filter((row) => !row.error).map((row) => buildStayPayload(row).sourceRecordId);
  assert.deepEqual(first, second);
  assert.equal(new Set(first).size, first.length);
});

test('imported stays fill the wheel by slice', () => {
  const rows = parseLcExport(CSV).filter((row) => !row.error);
  const events = rows.map((row, index) => ({ id: `e${index}`, ...normalizeLifeEventRecord(buildStayPayload(row), CONTEXT) }));
  const analysis = buildPeriodAnalysis(events, getPeriodBounds('day', '2018-01-14'), { now: new Date('2018-02-01T00:00:00Z') });
  const labels = analysis.categories.map((category) => category.label);
  assert.ok(labels.includes('Home'));
  assert.ok(labels.includes('Grocery shopping'));
  assert.equal(analysis.categories.find((category) => category.label === 'Grocery shopping').seconds, 1425);
});

test('summarizes slices and lists labels placed by a keyword or the fallback', () => {
  const summary = summarizeRows(parseLcExport(`${HEADER}\n2018-01-14 15:07:14, 2018-01-14 16:07:14, x, x, 3600, Zorbing, Park, `));
  assert.equal(summary.valid, 1);
  assert.deepEqual(summary.slices.Other, { stays: 1, hours: 1 });
  assert.deepEqual(summary.unmapped, { 'Zorbing -> Other': 1 });
});
