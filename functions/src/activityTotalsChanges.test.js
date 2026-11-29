const test = require("node:test");
const assert = require("node:assert/strict");
const { THROTTLE_MS, markActivityTotalsChanged, touchedTotalsYears } = require("./activityTotalsChanges");

const timestamp = (iso) => ({ toMillis: () => Date.parse(iso) });

function fakeDb(initial = {}) {
  const docs = new Map(Object.entries(initial));
  const writes = [];
  const db = {
    collection: (root) => ({
      doc: (calendarId) => ({
        collection: (name) => ({
          doc: (id) => {
            const path = `${root}/${calendarId}/${name}/${id}`;
            return {
              get: async () => ({ exists: docs.has(path), get: (field) => docs.get(path)?.[field] }),
              set: async (data) => {
                docs.set(path, { ...(docs.get(path) || {}), ...data });
                writes.push(path);
              }
            };
          }
        })
      })
    })
  };
  return { db, docs, writes };
}

test("a write marks the Toronto years within the margin of the event", () => {
  assert.deepEqual(touchedTotalsYears(null, { occurredAt: timestamp("2024-06-12T12:00:00Z") }), [2024]);
  assert.deepEqual(touchedTotalsYears(null, { occurredAt: timestamp("2024-01-03T12:00:00Z") }), [2023, 2024]);
  assert.deepEqual(touchedTotalsYears(null, { occurredAt: "2024-12-28T12:00:00Z" }), [2024, 2025]);
});

test("a stay marks every year it covers, by its end or its duration", () => {
  assert.deepEqual(touchedTotalsYears(null, {
    occurredAt: timestamp("2022-06-01T12:00:00Z"),
    endAt: timestamp("2024-06-01T12:00:00Z")
  }), [2022, 2023, 2024]);
  assert.deepEqual(touchedTotalsYears(null, {
    occurredAt: timestamp("2024-12-20T12:00:00Z"),
    durationSeconds: 3 * 86400
  }), [2024, 2025]);
});

test("an edit marks the years before and after, a delete the years it had, an undated event none", () => {
  assert.deepEqual(touchedTotalsYears(
    { occurredAt: timestamp("2019-06-01T12:00:00Z") },
    { occurredAt: timestamp("2021-06-01T12:00:00Z") }
  ), [2019, 2021]);
  assert.deepEqual(touchedTotalsYears({ occurredAt: timestamp("2019-06-01T12:00:00Z") }, null), [2019]);
  assert.deepEqual(touchedTotalsYears(null, { occurredAt: null, title: "Left work" }), []);
});

test("marks a year at most once a minute", async () => {
  const { db, docs, writes } = fakeDb();
  const event = { occurredAt: timestamp("2024-06-12T12:00:00Z") };
  const start = Date.parse("2026-11-29T12:00:00Z");

  assert.deepEqual(await markActivityTotalsChanged(db, "cal-1", null, event, start), { years: [2024], marked: [2024] });
  assert.deepEqual(docs.get("lifeCalendars/cal-1/activityTotalsChanges/2024"), { year: 2024, changedAtMs: start });
  assert.deepEqual((await markActivityTotalsChanged(db, "cal-1", null, event, start + THROTTLE_MS - 1)).marked, []);
  assert.deepEqual((await markActivityTotalsChanged(db, "cal-1", null, event, start + THROTTLE_MS)).marked, [2024]);
  assert.equal(writes.length, 2);
  assert.equal(docs.get("lifeCalendars/cal-1/activityTotalsChanges/2024").changedAtMs, start + THROTTLE_MS);
});
