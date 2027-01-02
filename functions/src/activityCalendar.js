// Keeps the owner's "Time Left To Live Activities" Google Calendar in line with the Activity page
// (docs/activity-google-calendar.md). What a day's events should be comes from src/utils/activityCalendar.js, copied
// into functions/shared; this file decides which days to look at, and writes only what changed.
//
//   activityCalendar/settings     on or off, the Google calendar's id, who it is shared with, how the last run went
//   activityCalendarDays/{day}    days waiting to be brought in line, newest first
//   activityCalendarItems/{id}    one per event in Google Calendar, with a hash of what was last written there
//
// All three are under lifeCalendars/{id} and have no Firestore rule, so only the functions can read or write them.
const { createHash, randomUUID } = require("node:crypto");
const { Timestamp, FieldValue } = require("firebase-admin/firestore");
const { eventSpanMs } = require("./activityTotalsChanges");

const CALENDAR_NAME = "Time Left To Live Activities";
const TIME_ZONE = "America/Toronto";
const DAY_MS = 24 * 3600 * 1000;
// Turning it on fills in the last 90 days at once. Everything older follows, newest first, a little at a time: Google
// slows down or blocks an account that creates very many events in a short while, and doesn't say how many that is, so
// this makes at most about 7,000 a day, and waits hours, not minutes, if it is ever told to slow down.
const RECENT_DAYS = 90;
const HISTORY_RUN_DAYS = 7;
const HISTORY_WRITES = 150;
const HISTORY_RUNS = 12;
const HISTORY_EVERY_MS = 30 * 60 * 1000;
const HISTORY_BUSY_MS = 6 * 3600 * 1000;
const MAX_MARKED_DAYS = 40;
const DAYS_PER_RUN = 14;
// Google allows 600 calls a minute for one account; a run makes them one after another and stops well before its time
// limit. Whatever is left keeps its mark for the next run.
const WRITES_PER_RUN = 300;
const RUN_MS = 200 * 1000;

const loadShared = () => Promise.all([
  import("../shared/activityCalendar.js"),
  import("../shared/lifeEventUtils.js"),
  import("../shared/journalLifeEvents.js")
]).then((modules) => Object.assign({}, ...modules));

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

const addDays = (dateId, days) => new Date(Date.parse(`${dateId}T12:00:00Z`) + (days * DAY_MS)).toISOString().slice(0, 10);
const isDateId = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const dateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const dateIdOf = (ms) => dateFormatter.format(new Date(ms));

function refs(db, calendarId) {
  const calendar = db.collection("lifeCalendars").doc(calendarId);
  return {
    calendar,
    settings: calendar.collection("activityCalendar").doc("settings"),
    days: calendar.collection("activityCalendarDays"),
    items: calendar.collection("activityCalendarItems"),
    lifeEvents: calendar.collection("lifeEvents")
  };
}

const markDay = (paths, dateId) => paths.days.doc(dateId).set({ dateId, mark: randomUUID() });

/** Google's own event ids may only use 0-9 and a-v; a hash keeps the same activity on the same event. */
const googleEventId = (calendarId, key) => `tl${createHash("sha256").update(`${calendarId}|${key}`).digest("hex").slice(0, 40)}`;
const hashOf = (event) => createHash("sha256").update(JSON.stringify(event)).digest("hex");

/** The Toronto days an activity's event can be on, given one life event: the days it covers and the one before (a night starts the evening before). */
function daysOfEvent(data) {
  const days = new Set();
  const span = eventSpanMs(data);
  if (span) {
    const last = dateIdOf(span[1]);
    for (let day = addDays(dateIdOf(span[0]), -1); day <= last && days.size < MAX_MARKED_DAYS; day = addDays(day, 1)) days.add(day);
  }
  for (const day of [data?.metadata?.dateId, data?.metadata?.dateKey, data?.metadata?.reportDateKey, data?.dateId]) {
    if (isDateId(day)) days.add(day);
  }
  return [...days];
}

/**
 * After any write to a life event: mark the days whose calendar events it can change, including the day of an
 * activity it was already part of (a departure today can end a stay that began on Friday).
 */
async function markActivityCalendarDays(db, { calendarId, eventId, before, after }) {
  const paths = refs(db, calendarId);
  const settings = (await paths.settings.get()).data() || {};
  if (!settings.enabled) return [];
  const days = new Set([...daysOfEvent(before), ...daysOfEvent(after)]);
  for (const item of (await paths.items.where("sourceIds", "array-contains", eventId).get()).docs) days.add(item.data().day);
  // Days the history hasn't reached yet wait for it; the week it is on now counts as reached.
  const reached = settings.firstDay && !settings.historyDone ? addDays(settings.firstDay, -HISTORY_RUN_DAYS) : "";
  const marked = [...days].filter((day) => day >= reached).sort();
  await Promise.all(marked.map((day) => markDay(paths, day)));
  return marked;
}

/** Runs of neighbouring days, newest first: [{ firstDay, lastDay }]. */
function dayRuns(days) {
  const runs = [];
  for (const day of [...new Set(days)].sort().reverse()) {
    const run = runs[runs.length - 1];
    if (run && addDays(day, 1) === run.firstDay) run.firstDay = day;
    else runs.push({ firstDay: day, lastDay: day });
  }
  return runs;
}

const withId = (snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

// The calendar itself answers "not found" like a missing event does; a failed insert is how the difference shows.
async function insertOrReplace(client, googleCalendarId, id, event) {
  try {
    await client.insertEvent(googleCalendarId, id, event);
  } catch (error) {
    if (error.kind === "not-found") throw Object.assign(new Error("The activity calendar was deleted in Google Calendar."), { kind: "calendar-gone" });
    if (error.kind !== "conflict") throw error;
    await client.updateEvent(googleCalendarId, id, event);
  }
}

async function replaceOrInsert(client, googleCalendarId, id, event) {
  try {
    await client.updateEvent(googleCalendarId, id, event);
  } catch (error) {
    if (error.kind !== "not-found") throw error;
    await insertOrReplace(client, googleCalendarId, id, event);
  }
}

async function syncDayRun({ paths, calendarId, settings, client, loadJournals, logger, shared, now, run, budget, counts }) {
  const window = shared.activityCalendarWindow(run.firstDay, run.lastDay);
  const [eventsSnap, itemsSnap] = await Promise.all([
    paths.lifeEvents
      .where("occurredAt", ">=", Timestamp.fromDate(window.start))
      .where("occurredAt", "<", Timestamp.fromDate(window.end))
      .orderBy("occurredAt", "asc")
      .get(),
    paths.items.where("day", ">=", run.firstDay).where("day", "<=", run.lastDay).get()
  ]);
  let events = withId(eventsSnap);
  // A journal entry the Shortcuts wrote by themselves repeats the activity it came with. The page hides those, which
  // takes the entry's own record in GridlineAI. If that can't be read now, journal entries are left as they are.
  const isJournal = (event) => shared.isJournalOrMediaLifeEvent(event);
  const inRun = (event) => daysOfEvent(event).some((day) => day >= run.firstDay && day <= run.lastDay);
  const journals = events.filter((event) => isJournal(event) && inRun(event));
  let journalsKnown = true;
  if (journals.length) {
    try {
      events = shared.enrichLifeEventsWithJournalDetails(events, await loadJournals(calendarId, journals));
    } catch (error) {
      journalsKnown = false;
      events = events.filter((event) => !isJournal(event));
      logger?.warn?.("Activity calendar: journal entries could not be checked", { calendarId, message: error.message });
    }
  }

  const existing = new Map(itemsSnap.docs.map((doc) => [doc.id, doc.data()]));
  const planned = shared.planActivityCalendar(events, { ...run, now }).reverse();
  const wanted = new Set();
  const work = [];
  for (const plan of planned) {
    const id = googleEventId(calendarId, plan.key);
    const hash = hashOf(plan.event);
    const item = existing.get(id);
    wanted.add(id);
    if (item && item.hash === hash && item.day === plan.day && Boolean(item.open) === plan.open) continue;
    work.push({ id, plan, hash, isNew: !item });
  }
  for (const [id, item] of existing) {
    if (!wanted.has(id) && (journalsKnown || !item.journal)) work.push({ id, remove: true });
  }

  for (const { id, plan, hash, isNew, remove } of work) {
    if (!budget.take()) return { done: false };
    if (remove) {
      await client.deleteEvent(settings.googleCalendarId, id).catch((error) => {
        if (error.kind !== "not-found") throw error;
      });
      await paths.items.doc(id).delete();
      counts.deleted += 1;
      continue;
    }
    let refused = "";
    try {
      await (isNew ? insertOrReplace : replaceOrInsert)(client, settings.googleCalendarId, id, plan.event);
      counts[isNew ? "created" : "updated"] += 1;
    } catch (error) {
      // One event Google won't take must not hold up the rest; it is tried again when the activity changes.
      if (error.status !== 400) throw error;
      refused = error.message;
      counts.refused += 1;
      logger?.error?.("Activity calendar: Google refused an event", { calendarId, id, message: error.message });
    }
    await paths.items.doc(id).set({
      key: plan.key, day: plan.day, hash, open: plan.open, journal: plan.journal, sourceIds: plan.sourceIds, ...(refused ? { refused } : {})
    });
  }
  return { done: true, empty: !planned.length && !existing.size };
}

/** Brings one calendar's marked days in line. Returns what it did; throws when Google can't be reached or refuses. */
async function syncActivityCalendar({ db, calendarId, settings, client, loadJournals, logger, now, budget }) {
  const paths = refs(db, calendarId);
  const counts = { days: 0, created: 0, updated: 0, deleted: 0, refused: 0 };
  const marks = withId(await paths.days.orderBy("dateId", "desc").limit(DAYS_PER_RUN).get());
  if (!marks.length) return counts;
  const shared = await loadShared();
  // Something in progress can be ended by any later event, so its day is looked at again whenever anything changed.
  const open = (await paths.items.where("open", "==", true).get()).docs.map((doc) => doc.data().day);
  const markOf = new Map(marks.map((item) => [item.dateId, item.mark]));
  for (const run of dayRuns([...markOf.keys(), ...open])) {
    const { done } = await syncDayRun({ paths, calendarId, settings, client, loadJournals, logger, shared, now, run, budget, counts });
    if (!done) break;
    for (const [dateId, mark] of markOf) {
      if (dateId < run.firstDay || dateId > run.lastDay) continue;
      counts.days += 1;
      // Kept if something changed again while this ran.
      await db.runTransaction(async (tx) => {
        const ref = paths.days.doc(dateId);
        const current = await tx.get(ref);
        if (current.exists && current.data().mark === mark) tx.delete(ref);
      });
    }
  }
  return counts;
}

/**
 * Works back from settings.firstDay through everything older, a week at a time, and moves firstDay back as it goes.
 * An empty stretch is jumped over, so a few dates decades ago don't take weeks to reach.
 */
async function fillHistory({ db, calendarId, settings, client, loadJournals, logger, now, budget }) {
  const paths = refs(db, calendarId);
  const counts = { created: 0, updated: 0, deleted: 0, refused: 0 };
  const shared = await loadShared();
  let firstDay = settings.firstDay;
  for (let count = 0; count < HISTORY_RUNS; count += 1) {
    const run = { firstDay: addDays(firstDay, -HISTORY_RUN_DAYS), lastDay: addDays(firstDay, -1) };
    const { done, empty } = await syncDayRun({ paths, calendarId, settings, client, loadJournals, logger, shared, now, run, budget, counts });
    if (!done) break;
    firstDay = run.firstDay;
    let historyDone = false;
    if (empty) {
      const [earlier] = (await paths.lifeEvents
        .where("occurredAt", "<", Timestamp.fromDate(shared.getPeriodBounds("day", firstDay).start))
        .orderBy("occurredAt", "desc")
        .limit(1)
        .get()).docs;
      // Up to the day after it: a date-only event's time can fall on the evening before its day.
      if (earlier) firstDay = [firstDay, addDays(dateIdOf(earlier.data().occurredAt.toMillis()), 2)].sort()[0];
      else historyDone = true;
    }
    await paths.settings.set({ firstDay, historyDone }, { merge: true });
    if (historyDone) break;
  }
  return counts;
}

function runBudget(writes = WRITES_PER_RUN, ms = RUN_MS, clock = Date.now) {
  const until = clock() + ms;
  let left = writes;
  return { take: () => left-- > 0 && clock() < until };
}

/** The scheduled run: every calendar that has it turned on. */
async function syncActivityCalendars({ db, client, loadJournals, logger, now = new Date(), budget = runBudget(), historyBudget = runBudget(HISTORY_WRITES) }) {
  const totals = { calendars: 0, days: 0, created: 0, updated: 0, deleted: 0, refused: 0, failed: 0, history: 0 };
  for (const calendar of (await db.collection("lifeCalendars").get()).docs) {
    const settingsRef = refs(db, calendar.id).settings;
    const settings = (await settingsRef.get()).data() || {};
    if (!settings.enabled || !settings.googleCalendarId) continue;
    totals.calendars += 1;
    try {
      const counts = await syncActivityCalendar({ db, calendarId: calendar.id, settings, client, loadJournals, logger, now, budget });
      for (const key of Object.keys(counts)) totals[key] += counts[key];
      if (Object.values(counts).some(Boolean) || settings.lastError) {
        await settingsRef.set({ lastSyncAt: FieldValue.serverTimestamp(), lastError: "" }, { merge: true });
      }
      // Older days only once nothing recent is waiting.
      if (settings.firstDay && !settings.historyDone && now.getTime() >= (settings.historyNextMs || 0)
        && !(await refs(db, calendar.id).days.limit(1).get()).docs.length) {
        await settingsRef.set({ historyNextMs: now.getTime() + HISTORY_EVERY_MS }, { merge: true });
        try {
          const older = await fillHistory({ db, calendarId: calendar.id, settings, client, loadJournals, logger, now, budget: historyBudget });
          for (const key of Object.keys(older)) totals[key] += older[key];
          totals.history += 1;
        } catch (error) {
          if (error.kind === "busy") await settingsRef.set({ historyNextMs: now.getTime() + HISTORY_BUSY_MS }, { merge: true });
          throw error;
        }
      }
    } catch (error) {
      if (error.kind === "busy") {
        logger?.warn?.("Activity calendar: Google asked to slow down; the rest waits for the next run", { calendarId: calendar.id, message: error.message });
        continue;
      }
      totals.failed += 1;
      logger?.error?.("Activity calendar sync failed", { calendarId: calendar.id, message: error.message });
      await settingsRef.set({
        lastError: error.message || "The calendar could not be updated.",
        // Deleting the calendar in Google Calendar is a way of turning this off.
        ...(error.kind === "calendar-gone" ? { enabled: false, googleCalendarId: "", sharedWith: "" } : {})
      }, { merge: true });
    }
  }
  return totals;
}

const calendarLink = (googleCalendarId) => `https://calendar.google.com/calendar/r?cid=${Buffer.from(googleCalendarId).toString("base64url")}`;

async function statusOf(paths) {
  const settings = (await paths.settings.get()).data() || {};
  const waiting = settings.enabled ? (await paths.days.get()).docs.length : 0;
  return {
    enabled: Boolean(settings.enabled),
    name: CALENDAR_NAME,
    sharedWith: settings.sharedWith || "",
    link: settings.googleCalendarId ? calendarLink(settings.googleCalendarId) : "",
    firstDay: settings.firstDay || "",
    historyDone: Boolean(settings.historyDone),
    lastSyncAt: settings.lastSyncAt?.toDate ? settings.lastSyncAt.toDate().toISOString() : null,
    lastError: settings.lastError || "",
    waitingDays: waiting
  };
}

async function deleteAll(db, snapshot) {
  for (let index = 0; index < snapshot.docs.length; index += 400) {
    const batch = db.batch();
    for (const doc of snapshot.docs.slice(index, index + 400)) batch.delete(doc.ref);
    await batch.commit();
  }
}

async function turnOn({ db, auth, client, paths, uid, now }) {
  const user = await auth.getUser(uid);
  // Only ever shared with the owner's own sign-in address; there is no field for another one.
  if (!user.email || !user.emailVerified) fail("failed-precondition", "Your sign-in email has to be verified first.");
  const settings = (await paths.settings.get()).data() || {};
  let googleCalendarId = settings.googleCalendarId || "";
  let sharedWith = settings.sharedWith || "";
  try {
    if (googleCalendarId) {
      await client.getCalendar(googleCalendarId).catch((error) => {
        if (error.kind !== "not-found") throw error;
        googleCalendarId = "";
      });
    }
    if (!googleCalendarId) {
      // A new calendar starts empty, so nothing counts as already written.
      await deleteAll(db, await paths.items.get());
      const created = await client.createCalendar({
        summary: CALENDAR_NAME,
        description: "Everything on the Activity page of Time Left To Live, written by the app. Change or delete an activity there, not here.",
        timeZone: TIME_ZONE
      });
      googleCalendarId = created.id;
      sharedWith = "";
      // Saved before sharing, so a failed share is tried again on this calendar instead of making a second one.
      await paths.settings.set({ googleCalendarId, sharedWith }, { merge: true });
    }
    if (sharedWith !== user.email) {
      await client.shareCalendar(googleCalendarId, user.email);
      sharedWith = user.email;
    }
  } catch (error) {
    if (error.kind === "not-enabled") fail("failed-precondition", `${error.message} See docs/activity-google-calendar.md.`);
    if (error.kind === "busy") fail("unavailable", "Google Calendar is busy. Try again in a minute.");
    if (error.kind) fail("failed-precondition", `Google Calendar: ${error.message}`);
    throw error;
  }

  const today = dateIdOf(now.getTime());
  const firstDay = addDays(today, -RECENT_DAYS);
  // Starting over from here also picks up what changed while it was off; what is already written is only checked.
  await paths.settings.set({ enabled: true, googleCalendarId, sharedWith, firstDay, historyDone: false, historyNextMs: 0, lastError: "", turnedOnAt: Timestamp.fromDate(now) }, { merge: true });
  // Main-calendar events already planned for later have their life events already, so their days are marked now.
  const later = await paths.lifeEvents.where("occurredAt", ">", Timestamp.fromDate(now)).get();
  const days = new Set(Array.from({ length: RECENT_DAYS + 1 }, (_, index) => addDays(today, -index)));
  for (const doc of later.docs) for (const day of daysOfEvent(doc.data())) if (day >= firstDay) days.add(day);
  const list = [...days];
  for (let index = 0; index < list.length; index += 400) {
    const batch = db.batch();
    for (const day of list.slice(index, index + 400)) batch.set(paths.days.doc(day), { dateId: day, mark: randomUUID() });
    await batch.commit();
  }
}

/** The app's callable. Owner only: `status`, `turnOn` (makes and shares the calendar) and `turnOff` (stops; the calendar stays). */
async function handleActivityCalendarCall({ db, auth, client, uid, data = {}, now = new Date() }) {
  const calendarId = typeof data.calendarId === "string" ? data.calendarId : "";
  if (!calendarId || calendarId.includes("/")) fail("invalid-argument", "Which calendar?");
  const paths = refs(db, calendarId);
  const calendar = await paths.calendar.get();
  if (!calendar.exists || calendar.data().ownerUid !== uid) fail("permission-denied", "Only the calendar owner can use the activity calendar.");
  if (data.action === "turnOn") await turnOn({ db, auth, client, paths, uid, now });
  else if (data.action === "turnOff") await paths.settings.set({ enabled: false }, { merge: true });
  else if (data.action !== "status") fail("invalid-argument", "Unknown action.");
  return statusOf(paths);
}

module.exports = {
  addDays,
  CALENDAR_NAME,
  RECENT_DAYS,
  dayRuns,
  daysOfEvent,
  googleEventId,
  handleActivityCalendarCall,
  markActivityCalendarDays,
  runBudget,
  syncActivityCalendars
};
