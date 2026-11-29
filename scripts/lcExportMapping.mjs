// Pure helpers for importing a location-history CSV export ("LC_export.csv") into lifeEvents.
// Used by scripts/importLcExport.js; tested by scripts/lcExportMapping.test.mjs.
//
// The export has one row per stay:
//   START DATE(UTC), END DATE(UTC), START TIME(LOCAL), END TIME(LOCAL), DURATION, NAME, LOCATION, NOTE
// Fields are not quoted, so a note containing commas spills into extra columns; everything after
// LOCATION is the note.
//
// Each stay becomes one `place_stay` life event with its own startAt/endAt. Its slice on the
// activity wheel is metadata.placeActivity (see placeActivityCategory in src/utils/lifeEventUtils.js),
// so the label typed in the export ("Visiting Marwa") stays the event's title without deciding its
// category.
import { createHash } from 'node:crypto';

export const SOURCE_APP = 'lc-export';
export const INTEGRATION_ID = 'lc-export-import';
export const EVENT_TYPE = 'place_stay';
export const TIMEZONE = 'America/Toronto';

// Exact labels from the export, lower-cased, by slice. Anything not listed falls through to
// KEYWORD_RULES, then to Other.
const EXACT = {
  Home: ['home', 'kingston home', 'laundry', 'cut ting the grass'],
  Sleep: ['sleep', 'highway nap'],
  Work: [
    'work', 'meeting', 'break', 'getting site supplies', 'first aid course', 'getting office supplies',
    'visiting the plant in texas', 'in lubbock'
  ],
  Transportation: [
    'transport', 'commute to home', 'commute to work', 'commute from work to trailer', 'flight',
    'highway break', 'stuck in traffic', 'carpool', 'going to canada', 'going to dominican republic',
    'going to panama', 'going to dallas', 'at the airport', 'at dominican airport', 'pick up rental car',
    'return rental car'
  ],
  'Gym/Fitness': [
    'workouts', 'walk', 'high intensity interval training', 'traditional strength training',
    'functional strength training', 'cross training', 'core training', 'cycle', 'run', 'swimming',
    'hiking', 'rock climbing', 'table tennis', 'walking the dog', 'mindfulness', 'inbody composition'
  ],
  Meals: [
    'lunch', 'eating', 'dinner', 'family dining', 'eating out alone', 'eating out with sisters',
    'eating mcdonald’s', 'getting coffee', 'getting slushies', 'picking up take out', 'picking up pizza', 'good friday  lunch'
  ],
  Darts: ['playing darts', 'tournament'],
  Trailer: [
    'at the trailer loughborough lake', 'at ashley’s trailer', 'setting up the trailer', 'relaxing near the lake'
  ],
  Vacation: [
    'vacation', 'staying at the hotel', 'airbnb', 'at vh grand ventana', 'at  casa marina',
    'cassie marina resort', 'at the beach', 'playing at the beach', 'venturing in sousa'
  ],
  Visit: [
    '@ashley', 'visiting', 'visiting marwa', 'visiting tyzo', 'at marwa’s house', 'at lee’s condo',
    'rosvisit', 'time with marwa', 'visiting ant mary toccalino', 'at our lady of lebanon'
  ],
  Social: [
    'meeting ash', 'out with friends', 'having a beer with friends', 'work team building', 'out with ashley',
    'ashley and i out', 'birthday party', 'wedding party', 'christmas get together', 'work christmas party',
    'socialize work', 'concert', 'movie  in the theatre', 'buskers in kingston', 'playing mini golf',
    'mike boyd’s birthday party', 'ryan’s birthday', 'new year eve', 'thanksgiving get together',
    'easter dinner', 'celebrating joe bonter’s retirement', 'broke up with ashley', 'theater show',
    'live theater', 'maritime in kingston', 'bowling', 'fishing', 'janet ‘s funeral', 'baby shower',
    'pow pow carlos funeral', 'jamie good bye  patty', 'saying goodbye to carlo and janet',
    'janet’s visitation', 'graduations', 'mandarin', 'natashia’s celebrations of life',
    'allison and i out'
  ],
  Family: [
    'family fun', 'playground fun', 'playing with david and joseph', 'kids activities', 'elora karate',
    'david’s lacrosse activity', 'david’s lacrosse', 'throwing lacrosse ball', 'gymnastics', 'soccer',
    'joseph first communion', 'david first comuniun', 'visiting toronto zoo', 'kids dance party',
    'easter egg hunt', 'halloween', 'tricker treating', 'pumpkin harvest fun', 'valentine school dance',
    'christmas concert school', 'kids  work christmas party', 'christmas parade',
    'with joseph at his road trip', 'school', 'picture with santa', 'first communion',
    'playing pool with david', 'plying vr'
  ],
  'Grocery shopping': ['groceries'],
  Shopping: [
    'shopping', 'getting beer or drink s', 'getting beer or wine', 'buying toys', 'rona',
    'buying lg washing machine', 'bought lacrosse equipment', 'bought bruce'
  ],
  'Fueling up': ['fueled up truck'],
  'Car service': ['truck repair', 'oil change'],
  Appointment: [
    'getting a hair cut', 'doctor visit', 'dentist visit', 'visiting chiropractor', 'gout flare',
    'blood test', 'emergency hospital visit', 'a a meeting'
  ],
  Errand: [
    'picking up david and joseph from school', 'dropping off the kids at layal', '@dump', 'garbage  dump',
    'at the bank', 'atm', 'getting money order rent', 'getting passport', 'update driver and ohip', 'voting',
    'electronic repair', 'moving furniture', 'helping', 'chicken feed', 'picking up the boys',
    'picking up myles from school', 'picking up hayden and kenzie', 'dropping the kids at  marwa’s house',
    'piocking up cigarettes allison', 'picking up pea stone', 'picking up sod', 'getting firewood',
    'pick up rental equipment', 'picking  up stones', 'picking up ping pong table'
  ],
  Other: ['other']
};

const EXACT_LOOKUP = new Map(
  Object.entries(EXACT).flatMap(([slice, labels]) => labels.map((label) => [label, slice]))
);

// For labels the table above has not seen (a new export may have new ones). First match wins.
const KEYWORD_RULES = [
  [/\bsleep|\bnap\b/, 'Sleep'],
  [/\bcommute|\btransport|\bflight|\bairport|\bdriv|\btraffic|\bgoing to\b/, 'Transportation'],
  [/\bworkout|\btraining|\bwalk|\brun\b|\bswim|\bhik|\bcycl|\byoga|\bgym\b/, 'Gym/Fitness'],
  [/\bdarts?\b/, 'Darts'],
  [/\btrailer\b/, 'Trailer'],
  [/\bvacation|\bhotel|\bairbnb|\bresort|\bbeach\b/, 'Vacation'],
  [/\bgrocer/, 'Grocery shopping'],
  [/\bfuel/, 'Fueling up'],
  [/\brepair|\boil change/, 'Car service'],
  [/\bdoctor|\bdentist|\bhospital|\bclinic|\bhair ?cut|\bchiropractor/, 'Appointment'],
  [/\blunch|\bdinner|\bbreakfast|\beating|\bcoffee|\bmeal/, 'Meals'],
  [/\bparty|\bbirthday|\bwedding|\bconcert|\bmovie|\btheat|\bfuneral|\bfriends/, 'Social'],
  [/\bkids?\b|\bplayground|\blacrosse|\bschool\b/, 'Family'],
  [/\bvisit/, 'Visit'],
  [/\bshop|\bbuy|\bbought/, 'Shopping'],
  [/\bpick(?:ing)? up|\bdrop(?:ping)? off|\bbank\b|\bdump\b/, 'Errand'],
  [/\bwork\b|\bmeeting\b/, 'Work'],
  [/\bhome\b/, 'Home']
];

export const SLICES = Object.keys(EXACT);

export function normalizeLabel(value) {
  return String(value == null ? '' : value).replace(/\s+$/u, '').replace(/^\s+/u, '').toLowerCase();
}

/** The wheel slice for one export label, and whether the table knew it ('exact') or a keyword did. */
export function mapLabelToSlice(label) {
  const key = normalizeLabel(label);
  const exact = EXACT_LOOKUP.get(key);
  if (exact) return { slice: exact, rule: 'exact' };
  const keyword = KEYWORD_RULES.find(([pattern]) => pattern.test(key));
  if (keyword) return { slice: keyword[1], rule: 'keyword' };
  return { slice: 'Other', rule: 'fallback' };
}

const UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

function parseUtc(value) {
  const match = UTC_PATTERN.exec(String(value || '').trim());
  if (!match) return null;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Rows of the export: { line, startAt, endAt, durationSeconds, name, location, note } for valid rows,
 * and { line, error } for rows that cannot be imported.
 */
export function parseLcExport(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  const header = (lines[0] || '').split(',').map((cell) => cell.trim().toUpperCase());
  if (header[0] !== 'START DATE(UTC)' || header[5] !== 'NAME' || header[6] !== 'LOCATION') {
    throw new Error('This does not look like the location-history export: unexpected header row.');
  }
  const rows = [];
  for (let index = 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw.trim()) continue;
    const cells = raw.split(',');
    const line = index + 1;
    if (cells.length < 7) {
      rows.push({ line, error: 'too_few_columns' });
      continue;
    }
    const startAt = parseUtc(cells[0]);
    const endAt = parseUtc(cells[1]);
    const name = cells[5].trim();
    if (!startAt || !endAt) {
      rows.push({ line, error: 'invalid_date' });
      continue;
    }
    if (endAt <= startAt) {
      rows.push({ line, error: 'not_positive_duration' });
      continue;
    }
    if (!name) {
      rows.push({ line, error: 'missing_name' });
      continue;
    }
    rows.push({
      line,
      startAt,
      endAt,
      durationSeconds: Math.round((endAt - startAt) / 1000),
      exportDurationSeconds: Number(cells[4].trim()) || null,
      name,
      location: cells[6].trim(),
      note: cells.slice(7).join(',').trim()
    });
  }
  return rows;
}

function shortHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/**
 * The ingestion payload for one stay, in the shape normalizeLifeEventRecord accepts. The source
 * record id depends only on the stay's start, end and label, so re-running the import finds the
 * events it already wrote instead of adding them again.
 */
export function buildStayPayload(row) {
  const { slice } = mapLabelToSlice(row.name);
  const startIso = row.startAt.toISOString();
  const endIso = row.endAt.toISOString();
  const metadata = {
    placeActivity: slice,
    exportLabel: row.name,
    importSource: 'LC_export.csv'
  };
  if (row.note) metadata.note = row.note;
  return {
    schemaVersion: 1,
    sourceApp: SOURCE_APP,
    sourceRecordId: `lc:${startIso}:${shortHash(`${startIso}|${endIso}|${row.name}`)}`,
    eventType: EVENT_TYPE,
    eventClass: 'completed_activity',
    activityFamily: 'place_stay',
    categoryId: slice,
    title: row.name,
    occurredAt: startIso,
    startAt: startIso,
    endAt: endIso,
    durationSeconds: row.durationSeconds,
    timezone: TIMEZONE,
    ...(row.location ? { location: { label: row.location, source: SOURCE_APP } } : {}),
    metadata,
    privacyLevel: 'ownerOnly'
  };
}

/** Counts and hours per slice, and every label that only a keyword or the fallback placed. */
export function summarizeRows(rows) {
  const slices = {};
  const unmapped = {};
  let valid = 0;
  const errors = {};
  for (const row of rows) {
    if (row.error) {
      errors[row.error] = (errors[row.error] || 0) + 1;
      continue;
    }
    valid += 1;
    const { slice, rule } = mapLabelToSlice(row.name);
    const entry = slices[slice] || (slices[slice] = { stays: 0, hours: 0 });
    entry.stays += 1;
    entry.hours += row.durationSeconds / 3600;
    if (rule !== 'exact') {
      const key = `${row.name} -> ${slice}`;
      unmapped[key] = (unmapped[key] || 0) + 1;
    }
  }
  for (const entry of Object.values(slices)) entry.hours = Math.round(entry.hours * 10) / 10;
  return { valid, errors, slices, unmapped };
}
