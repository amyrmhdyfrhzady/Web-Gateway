import test from "node:test";
import assert from "node:assert/strict";
import { createSession, getSession, hashClientAddress, consumeRateLimits, enforceAnonymousLimits } from "../src/v2/storage.js";

function createMockDb() {
  const rows = new Map();
  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async run() {
          rows.set(values[0], { id: values[0], origin: values[1], created_at: values[2], expires_at: values[3] });
          return { success: true };
        },
        async first() {
          const row = rows.get(values[0]);
          return row && row.expires_at > values[1] ? row : null;
        },
        async all() {
          const [bucket, now, expires, windowA, windowB] = values;
          const previous = rows.get(bucket) || { window_start: now - windowA, request_count: 0 };
          const reset = previous.window_start <= now - windowB;
          const next = { window_start: reset ? now : previous.window_start, request_count: reset ? 1 : previous.request_count + 1 };
          rows.set(bucket, next);
          return { results: [{ request_count: next.request_count }] };
        }
      };
    },
    async batch(statements) {
      return Promise.all(statements.map(statement => statement.all()));
    },
    rows
  };
}

test("sessions are stored and expire using D1", async () => {
  const db = createMockDb();
  const id = await createSession(db, "https://example.org", 60, 1000);
  assert.match(id, /^[0-9a-f-]{36}$/i);
  assert.equal((await getSession(db, id, 1059)).origin, "https://example.org");
  assert.equal(await getSession(db, id, 1060), null);
});

test("client addresses are irreversibly hashed", async () => {
  const first = await hashClientAddress("203.0.113.10");
  const second = await hashClientAddress("203.0.113.10");
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, "203.0.113.10");
});

test("rate limit buckets enforce separate limits", async () => {
  const db = createMockDb();
  const buckets = [{ key: "ip:test", limit: 2 }, { key: "global", limit: 3 }];
  assert.equal(await consumeRateLimits(db, buckets, { now: 1000 }), true);
  assert.equal(await consumeRateLimits(db, buckets, { now: 1001 }), true);
  assert.equal(await consumeRateLimits(db, buckets, { now: 1002 }), false);
});

test("anonymous limits hash the client address and enforce global ceiling", async () => {
  const db = createMockDb();
  assert.equal(await enforceAnonymousLimits(db, "203.0.113.10", {
    perIpLimit: 10, globalLimit: 1, now: 1000
  }), true);
  assert.equal(await enforceAnonymousLimits(db, "203.0.113.11", {
    perIpLimit: 10, globalLimit: 1, now: 1001
  }), false);
});

test("rejects unsafe session origins and invalid lifetimes", async () => {
  const db = createMockDb();
  await assert.rejects(createSession(db, "http://127.0.0.1"));
  await assert.rejects(createSession(db, "https://user:pass@example.org"));
  await assert.rejects(createSession(db, "https://example.org/path"));
  await assert.rejects(createSession(db, "https://example.org", 10));
});

test("rejects malformed rate buckets before touching D1", async () => {
  const db = createMockDb();
  await assert.rejects(consumeRateLimits(db, []));
  await assert.rejects(consumeRateLimits(db, [{ key: "x", limit: 0 }]));
  await assert.rejects(consumeRateLimits(db, [{ key: "x", limit: 1 }, { key: "x", limit: 2 }]));
});
