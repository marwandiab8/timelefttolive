const assert = require("node:assert/strict");
const test = require("node:test");
const { Timestamp } = require("firebase-admin/firestore");
const {
  addDays, dayRuns, daysOfEvent, handleActivityCalendarCall, markActivityCalendarDays, runBudget, syncActivityCalendars
} = require("./activityCalendar");
const { createGoogleCalendarClient, GoogleCalendarError } = require("./googleCalendarClient");

// A small Firestore stand-in: documents by path, queries, batches and transactions.
function fakeDb(seed = {}) {
  const store = new Map(Object.entries(seed));
  const value = (item) => (item && typeof item.toMillis === "function" ? item.toMillis() : item);
  const matches = (data, { field, op, value: wanted }) => {
    const have = value(data[field]);
    const want = value(wanted);
    if (have === undefined) return false;
    return { "==": have === want, "<": have < want, "<=": have <= want, ">": have > want, ">=": have >= want, "array-contains": Array.isArray(have) && have.includes(want) }[op];
  };
  const docRef = (path) => ({
    id: path.split("/").pop(),
    path,
    collection: (name) => collectionRef(`${path}/${name}`),
    get: async () => snapshot(path),
    set: async (data, options) => store.set(path, options?.merge ? { ...(store.get(path) || {}), ...data } : data),
    delete: async () => store.delete(path)
  });
  const snapshot = (path) => ({ id: path.split("/").pop(), ref: docRef(path), exists: store.has(path), data: () => store.get(path) });
  const collectionRef = (path, filters = [], order = null, max = Infinity) => ({
    doc: (id) => docRef(`${path}/${id}`),
    where: (field, op, wanted) => collectionRef(path, [...filters, { field, op, value: wanted }], order, max),
    orderBy: (field, direction = "asc") => collectionRef(path, filters, { field, direction }, max),
    limit: (count) => collectionRef(path, filters, order, count),
    get: async () => {
      const prefix = `${path}/`;
      const found = [...store.keys()]
        .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/") && filters.every((filter) => matches(store.get(key), filter)))
        .sort();
      if (order) {
        const sign = order.direction === "desc" ? -1 : 1;
        found.sort((a, b) => sign * (value(store.get(a)[order.field]) < value(store.get(b)[order.field]) ? -1 : 1));
      }
      return { docs: found.slice(0, max).map(snapshot) };
    }
  });
  return {
    store,
    collection: (name) => collectionRef(name),
    batch: () => {
      const writes = [];
      return {
        set: (ref, data) => writes.push(() => ref.set(data)),
        delete: (ref) => writes.push(() => ref.delete()),
        commit: async () => { for (const write of writes) await write(); }
      };
    },
    runTransaction: async (work) => {
      const writes = [];
      const result = await work({ get: (ref) => ref.get(), delete: (ref) => writes.push(() => ref.delete()) });
      for (const write of writes) await write();
      return result;
    }
  };
}

// Google Calendar as far as the sync can tell: events by id, deleted ones still taking their id.
function fakeGoogle() {
  const calendars = new Map();
  const log = [];
  const events = (id) => {
    const calendar = calendars.get(id);
    if (!calendar) throw new GoogleCalendarError("not-found", 404, "Not Found");
    return calendar.events;
  };
  return {
    calendars,
    log,
    live: (id) => [...calendars.get(id).events.values()].filter((event) => event.status !== "cancelled"),
    createCalendar: async (body) => {
      const id = `cal-${calendars.size + 1}@group.calendar.google.com`;
      calendars.set(id, { ...body, shared: [], events: new Map() });
      return { id };
    },
    getCalendar: async (id) => { events(id); return { id }; },
    shareCalendar: async (id, email) => { events(id); calendars.get(id).shared.push(email); },
    insertEvent: async (id, eventId, event) => {
      assert.match(eventId, /^[a-v0-9]{5,1024}$/);
      if (events(id).has(eventId)) throw new GoogleCalendarError("conflict", 409, "Already exists");
      log.push(["insert", event.summary]);
      events(id).set(eventId, { ...event, status: "confirmed" });
    },
    updateEvent: async (id, eventId, event) => {
      if (!events(id).has(eventId)) throw new GoogleCalendarError("not-found", 404, "Not Found");
      log.push(["update", event.summary]);
      events(id).set(eventId, { ...event, status: "confirmed" });
    },
    deleteEvent: async (id, eventId) => {
      if (!events(id).has(eventId)) throw new GoogleCalendarError("not-found", 404, "Not Found");
      log.push(["delete", events(id).get(eventId).summary]);
      events(id).set(eventId, { ...events(id).get(eventId), status: "cancelled" });
    }
  };
}

const ts = (iso) => Timestamp.fromDate(new Date(iso));
const now = new Date("2027-01-01T23:00:00Z"); // 6 pm on Jan 1 in Toronto
const LIFE = "lifeCalendars/c1/lifeEvents";
const SETTINGS = "lifeCalendars/c1/activityCalendar/settings";
const auth = { getUser: async () => ({ email: "owner@example.test", emailVerified: true }) };

const lifeEvent = (eventType, at, extra = {}) => ({
  sourceApp: "gridlineai", sourceRecordId: `${eventType}-${at}`, eventType, eventClass: "activity_boundary", activityFamily: eventType.split("_")[1],
  occurredAt: ts(at), startAt: null, endAt: null, durationSeconds: null, timezone: "America/Toronto", ...extra
});
const seed = () => ({
  "lifeCalendars/c1": { ownerUid: "u1" },
  [`${LIFE}/d1`]: lifeEvent("start_drive", "2027-01-01T15:12:00Z", { title: "Started driving" }),
  [`${LIFE}/d2`]: lifeEvent("finish_drive", "2027-01-01T15:25:00Z", { title: "Finished driving" }),
  [`${LIFE}/a1`]: lifeEvent("arrive_location", "2027-01-01T15:27:00Z", { location: { label: "Anytime Fitness" } })
});

const call = (db, client, action, extra = {}) => handleActivityCalendarCall({ db, auth, client, uid: "u1", data: { calendarId: "c1", action }, now, ...extra });
const sync = (db, client, extra = {}) => syncActivityCalendars({ db, client, loadJournals: async () => [], now, ...extra });
async function syncAll(db, client, extra) {
  for (let run = 0; run < 20; run += 1) if (!(await sync(db, client, extra)).days) return;
  assert.fail("the marked days never ran out");
}
/** A write as the trigger sees it. */
async function write(db, id, after) {
  const path = `${LIFE}/${id}`;
  const before = db.store.get(path) || null;
  if (after) db.store.set(path, after);
  else db.store.delete(path);
  return markActivityCalendarDays(db, { calendarId: "c1", eventId: id, before, after });
}
async function started(seedData = seed()) {
  const db = fakeDb(seedData);
  const google = fakeGoogle();
  await call(db, google, "turnOn");
  await syncAll(db, google);
  google.log.length = 0;
  const calendarId = db.store.get(SETTINGS).googleCalendarId;
  return { db, google, calendarId, titles: () => google.live(calendarId).map((event) => event.summary).sort() };
}

test("turning it on makes one calendar, shares it with the owner only and fills in what is there", async () => {
  const { db, google, calendarId, titles } = await started();
  assert.equal(google.calendars.size, 1);
  assert.equal(google.calendars.get(calendarId).summary, "Time Left To Live Activities");
  assert.deepEqual(google.calendars.get(calendarId).shared, ["owner@example.test"]);
  assert.deepEqual(titles(), ["Arrived at Anytime Fitness", "Drive to Anytime Fitness"]);
  const status = await call(db, google, "status");
  assert.equal(status.enabled, true);
  assert.equal(status.waitingDays, 0);
  assert.equal(Buffer.from(new URL(status.link).searchParams.get("cid"), "base64url").toString(), calendarId);

  await call(db, google, "turnOff");
  await call(db, google, "turnOn");
  await syncAll(db, google);
  assert.equal(google.calendars.size, 1);
  assert.deepEqual(google.calendars.get(calendarId).shared, ["owner@example.test"]);
  assert.deepEqual(google.log, []);
});

test("only the owner, with a verified address, can turn it on", async () => {
  const google = fakeGoogle();
  await assert.rejects(call(fakeDb(seed()), google, "turnOn", { uid: "u2" }), { code: "permission-denied" });
  await assert.rejects(call(fakeDb(seed()), google, "turnOn", { auth: { getUser: async () => ({ email: "x@example.test", emailVerified: false }) } }), { code: "failed-precondition" });
  await assert.rejects(call(fakeDb(seed()), google, "delete"), { code: "invalid-argument" });
  assert.equal(google.calendars.size, 0);
});

test("says so when the Calendar API is off, and a failed share doesn't leave a second calendar", async () => {
  const db = fakeDb(seed());
  const google = fakeGoogle();
  await assert.rejects(call(db, { ...google, createCalendar: async () => { throw new GoogleCalendarError("not-enabled", 403, "The Google Calendar API isn't turned on for this project yet."); } }, "turnOn"), /isn't turned on/);
  await assert.rejects(call(db, { ...google, shareCalendar: async () => { throw new GoogleCalendarError("failed", 403, "No"); } }, "turnOn"), { code: "failed-precondition" });
  assert.equal(db.store.get(SETTINGS).enabled, undefined);
  await call(db, google, "turnOn");
  assert.equal(google.calendars.size, 1);
});

test("nothing is marked or written while it is off", async () => {
  const db = fakeDb(seed());
  assert.deepEqual(await write(db, "d9", lifeEvent("start_drive", "2027-01-01T20:00:00Z")), []);
  assert.deepEqual(await sync(db, fakeGoogle()), { calendars: 0, days: 0, created: 0, updated: 0, deleted: 0, refused: 0, failed: 0, history: 0 });
});

test("a drive appears when it starts and the same event gets its end", async () => {
  const { db, google, calendarId, titles } = await started();
  await write(db, "d3", lifeEvent("start_drive", "2027-01-01T22:40:00Z", { title: "Started driving" }));
  await syncAll(db, google);
  assert.ok(titles().includes("Drive (in progress)"));
  await write(db, "d4", lifeEvent("finish_drive", "2027-01-01T22:55:00Z", { title: "Finished driving" }));
  await syncAll(db, google);
  assert.deepEqual(google.log, [["insert", "Drive (in progress)"], ["update", "Drive"]]);
  const drive = google.live(calendarId).find((event) => event.summary === "Drive");
  assert.equal(drive.end.dateTime, "2027-01-01T22:55:00.000Z");
});

test("a departure days later ends the stay it belongs to", async () => {
  // Without the gym arrival, which by itself proves the stay ended.
  const { [`${LIFE}/a1`]: _gym, ...quiet } = seed();
  const { db, google, calendarId, titles } = await started({
    ...quiet, [`${LIFE}/h1`]: lifeEvent("arrive_home", "2026-12-28T23:00:00Z", { title: "Arrived home" })
  });
  assert.ok(titles().includes("Home (in progress)"));
  await write(db, "h2", lifeEvent("leave_home", "2027-01-01T14:00:00Z", { title: "Left home" }));
  await syncAll(db, google);
  assert.equal(google.live(calendarId).find((event) => event.summary === "Home").end.dateTime, "2027-01-01T14:00:00.000Z");

  // And taking the departure away again reopens it, although the stay began days before.
  await write(db, "h2", null);
  await syncAll(db, google);
  assert.ok(titles().includes("Home (in progress)"));
});

test("an edit moves the event and a delete removes it; a restore brings it back", async () => {
  const { db, google, calendarId, titles } = await started();
  const drive = db.store.get(`${LIFE}/d1`);
  const finish = db.store.get(`${LIFE}/d2`);
  await write(db, "d1", { ...drive, occurredAt: ts("2027-01-01T15:05:00Z") });
  await syncAll(db, google);
  assert.equal(google.live(calendarId).find((event) => /^Drive/.test(event.summary)).start.dateTime, "2027-01-01T15:05:00.000Z");

  await write(db, "d1", null);
  await write(db, "d2", null);
  await syncAll(db, google);
  assert.deepEqual(titles(), ["Arrived at Anytime Fitness"]);

  await write(db, "d1", drive);
  await write(db, "d2", finish);
  await syncAll(db, google);
  assert.deepEqual(titles(), ["Arrived at Anytime Fitness", "Drive to Anytime Fitness"]);
});

test("an event the owner deleted in Google Calendar stays deleted until the activity changes", async () => {
  const { db, google, calendarId, titles } = await started();
  for (const [id, event] of google.calendars.get(calendarId).events) if (/^Arrived/.test(event.summary)) await google.deleteEvent(calendarId, id);
  google.log.length = 0;
  await write(db, "x1", lifeEvent("arrive_gym", "2027-01-01T20:00:00Z", { title: "Arrived at gym" }));
  await syncAll(db, google);
  assert.ok(!titles().includes("Arrived at Anytime Fitness"));
});

test("running out of room or being told to slow down leaves the rest for the next run", async () => {
  const db = fakeDb(seed());
  const google = fakeGoogle();
  await call(db, google, "turnOn");
  const first = await sync(db, google, { budget: runBudget(1) });
  assert.equal(first.created, 1);
  assert.equal(first.days, 0);
  const busy = { ...google, insertEvent: async () => { throw new GoogleCalendarError("busy", 403, "Rate Limit Exceeded"); } };
  assert.equal((await sync(db, busy)).failed, 0);
  assert.equal(db.store.get(SETTINGS).lastError, "");
  await syncAll(db, google);
  assert.equal(google.live(db.store.get(SETTINGS).googleCalendarId).length, 2);
});

test("a day changed while it was being written keeps its mark", async () => {
  const { db, google } = await started();
  await write(db, "m1", lifeEvent("arrive_gym", "2027-01-01T20:00:00Z", { title: "Arrived at gym" }));
  let changed = false;
  const racing = { ...google, insertEvent: async (...args) => {
    await google.insertEvent(...args);
    if (!changed) { changed = true; await write(db, "m2", lifeEvent("leave_gym", "2027-01-01T21:00:00Z", { title: "Left gym" })); }
  } };
  await sync(db, racing);
  assert.ok(db.store.has("lifeCalendars/c1/activityCalendarDays/2027-01-01"));
  await syncAll(db, google);
  assert.ok(google.live(db.store.get(SETTINGS).googleCalendarId).some((event) => event.summary === "Gym visit" && event.end.dateTime === "2027-01-01T21:00:00.000Z"));
});

test("one event Google refuses doesn't hold up the others", async () => {
  const db = fakeDb(seed());
  const google = fakeGoogle();
  await call(db, google, "turnOn");
  const picky = { ...google, insertEvent: async (id, eventId, event) => {
    if (/^Arrived/.test(event.summary)) throw new GoogleCalendarError("failed", 400, "Invalid");
    return google.insertEvent(id, eventId, event);
  } };
  await syncAll(db, picky);
  assert.deepEqual(google.live(db.store.get(SETTINGS).googleCalendarId).map((event) => event.summary), ["Drive to Anytime Fitness"]);
});

test("deleting the calendar in Google Calendar turns this off, and turning it on again starts a new one", async () => {
  const { db, google, calendarId } = await started();
  google.calendars.delete(calendarId);
  await write(db, "x1", lifeEvent("arrive_gym", "2027-01-01T20:00:00Z", { title: "Arrived at gym" }));
  await sync(db, google);
  const settings = db.store.get(SETTINGS);
  assert.equal(settings.enabled, false);
  assert.match(settings.lastError, /was deleted/);
  await call(db, google, "turnOn");
  await syncAll(db, google);
  assert.equal(google.live(db.store.get(SETTINGS).googleCalendarId).length, 3);
});

test("journal entries: the Shortcuts' own copies are left out, and an unreadable GridlineAI changes nothing", async () => {
  const journal = (at) => lifeEvent("journal_entry", at, { eventClass: "journal", activityFamily: "journal", title: "Private words" });
  const db = fakeDb({ ...seed(), [`${LIFE}/j1`]: journal("2027-01-01T18:00:00Z"), [`${LIFE}/j2`]: journal("2027-01-01T18:30:00Z") });
  const google = fakeGoogle();
  const loadJournals = async (calendarId, events) => events.map((event) => ({ lifeEventId: event.id, kind: "journal", shortcutShadow: event.id === "j2", note: "Private words", title: "Private words" }));
  await call(db, google, "turnOn");
  await syncAll(db, google, { loadJournals });
  const live = () => google.live(db.store.get(SETTINGS).googleCalendarId);
  assert.equal(live().filter((event) => event.summary === "Journal entry").length, 1);
  assert.doesNotMatch(JSON.stringify(live()), /Private/);

  await write(db, "x1", lifeEvent("arrive_gym", "2027-01-01T20:00:00Z", { title: "Arrived at gym" }));
  await syncAll(db, google, { loadJournals: async () => { throw new Error("unavailable"); } });
  assert.equal(live().filter((event) => event.summary === "Journal entry").length, 1);
});

const calendarDay = (dateId) => lifeEvent("calendar_event", `${dateId}T05:00:00Z`, { sourceApp: "timelefttolive", activityFamily: "calendar", title: `Trip ${dateId}`, metadata: { dateOnly: true, dateId } });
const settingsOf = (db) => db.store.get(SETTINGS);
/** Later scheduled runs, half an hour apart, until the history is in. */
async function historyIn(db, client, extra = {}) {
  for (let run = 1; run < 60; run += 1) {
    if (settingsOf(db).historyDone) return run;
    await sync(db, client, { now: new Date(now.getTime() + (run * 30 * 60 * 1000)), ...extra, ...(extra.historyWrites ? { historyBudget: runBudget(extra.historyWrites) } : {}) });
  }
  return assert.fail("the history never finished");
}

test("later main-calendar days are written at once, older ones with the history, across empty decades", async () => {
  const old = Object.fromEntries(["2026-08-01", "2026-07-20", "2018-01-14", "1975-02-24"].map((day) => [`${LIFE}/old-${day}`, calendarDay(day)]));
  const { db, google, titles } = await started({ ...seed(), ...old, [`${LIFE}/next`]: calendarDay("2027-02-10") });
  assert.ok(titles().includes("Trip 2027-02-10"));
  const runs = await historyIn(db, google);
  assert.ok(runs < 6, `took ${runs} runs`);
  assert.deepEqual(titles().filter((title) => /^Trip/.test(title)), ["Trip 1975-02-24", "Trip 2018-01-14", "Trip 2026-07-20", "Trip 2026-08-01", "Trip 2027-02-10"]);

  // Once it is in, a change to any day counts.
  await write(db, "old-1975-02-24", { ...calendarDay("1975-02-24"), title: "Born" });
  await syncAll(db, google);
  assert.ok(titles().includes("Born"));
});

test("the history leaves no day out, in small steps, newest first", async () => {
  const days = Array.from({ length: 60 }, (_, index) => addDays("2026-10-02", -index));
  const db = fakeDb({ ...seed(), ...Object.fromEntries(days.map((day) => [`${LIFE}/o-${day}`, calendarDay(day)])) });
  const google = fakeGoogle();
  await call(db, google, "turnOn");
  await syncAll(db, google);
  google.log.length = 0;
  await historyIn(db, google, { historyWrites: 10 });
  assert.deepEqual(google.log.map(([action, title]) => `${action} ${title}`), days.map((day) => `insert Trip ${day}`).filter((line) => google.log.some(([, title]) => line.endsWith(title))));
  const live = google.live(settingsOf(db).googleCalendarId).map((event) => event.summary);
  for (const day of days) assert.ok(live.includes(`Trip ${day}`), day);
});

test("the history waits its turn: every half hour, after anything recent, and hours when Google says slow down", async () => {
  const db = fakeDb({ ...seed(), [`${LIFE}/o1`]: calendarDay("2026-09-01"), [`${LIFE}/o2`]: calendarDay("2026-08-20") });
  const google = fakeGoogle();
  await call(db, google, "turnOn");
  assert.equal((await sync(db, google)).history, 0); // recent days are still waiting
  const at = (minutes) => new Date(now.getTime() + (minutes * 60 * 1000));
  for (let run = 0; run < 20 && !settingsOf(db).historyNextMs; run += 1) await sync(db, google, { historyBudget: runBudget(1) });
  const reached = settingsOf(db).firstDay;
  assert.equal((await sync(db, google, { now: at(10) })).history, 0);
  const busy = { ...google, insertEvent: async () => { throw new GoogleCalendarError("busy", 403, "Calendar usage limits exceeded."); } };
  assert.equal((await sync(db, busy, { now: at(31) })).failed, 0);
  assert.equal((await sync(db, google, { now: at(120) })).history, 0);
  assert.ok(settingsOf(db).firstDay <= reached);
  assert.equal((await sync(db, google, { now: at(31 + 361) })).history, 1);
  assert.ok(google.live(settingsOf(db).googleCalendarId).some((event) => event.summary === "Trip 2026-08-20"));
});

test("a change to a day the history hasn't reached waits for it", async () => {
  const { db } = await started({ ...seed(), [`${LIFE}/o1`]: calendarDay("2026-03-01") });
  db.store.set(SETTINGS, { ...settingsOf(db), firstDay: "2026-10-03", historyDone: false });
  assert.deepEqual(await write(db, "o1", calendarDay("2026-03-01")), []);
  assert.deepEqual(await write(db, "o2", calendarDay("2026-09-30")), ["2026-09-29", "2026-09-30"]);
});

test("days: a night marks the evening before, and neighbours run together", () => {
  assert.deepEqual(daysOfEvent({ occurredAt: ts("2027-01-01T03:30:00Z"), endAt: ts("2027-01-01T11:00:00Z") }), ["2026-12-30", "2026-12-31", "2027-01-01"]);
  assert.deepEqual(dayRuns(["2026-12-28", "2027-01-01", "2026-12-31", "2027-01-01"]), [
    { firstDay: "2026-12-31", lastDay: "2027-01-01" }, { firstDay: "2026-12-28", lastDay: "2026-12-28" }
  ]);
});

test("the client sends what Google expects and reads its errors", async () => {
  const requests = [];
  const answer = (status, body) => async (url, options) => { requests.push({ url, ...options }); return { ok: status < 400, status, text: async () => (body ? JSON.stringify(body) : "") }; };
  const client = (status, body) => createGoogleCalendarClient({ fetchImpl: answer(status, body), getAccessToken: async () => "token" });
  await client(200, { id: "new" }).insertEvent("a@group.calendar.google.com", "tl1", { summary: "Drive" });
  assert.equal(requests[0].url, "https://www.googleapis.com/calendar/v3/calendars/a%40group.calendar.google.com/events?sendUpdates=none");
  assert.deepEqual(JSON.parse(requests[0].body), { summary: "Drive", id: "tl1" });
  assert.equal(requests[0].headers.Authorization, "Bearer token");
  await client(204).deleteEvent("a", "tl1");
  const kind = async (status, reason, message = "No") => client(status, { error: { message, errors: [{ reason }] } }).getCalendar("a").then(() => "ok", (error) => error.kind);
  assert.equal(await kind(403, "rateLimitExceeded"), "busy");
  assert.equal(await kind(503, "backendError"), "busy");
  assert.equal(await kind(403, "accessNotConfigured"), "not-enabled");
  assert.equal(await kind(403, "forbidden"), "failed");
  assert.equal(await kind(404, "notFound"), "not-found");
  assert.equal(await kind(410, "deleted"), "not-found");
  assert.equal(await kind(409, "duplicate"), "conflict");
});
