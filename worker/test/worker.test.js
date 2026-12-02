import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function createD1Mock() {
  const sessions = new Map();
  const buckets = new Map();
  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async run() {
          if (sql.startsWith("INSERT INTO sessions")) {
            sessions.set(values[0], {
              id: values[0], origin: values[1], created_at: values[2], expires_at: values[3]
            });
          }
          return { success: true };
        },
        async first() {
          if (sql.startsWith("SELECT id, origin")) {
            const row = sessions.get(values[0]);
            return row && row.expires_at > values[1] ? row : null;
          }
          return null;
        },
        async all() {
          if (sql.includes("INSERT INTO rate_limits")) {
            const [bucket, now, expiresAt, windowA, windowB] = values;
            const old = buckets.get(bucket) || { window_start: now - windowA, request_count: 0 };
            const reset = old.window_start <= now - windowB;
            const current = {
              window_start: reset ? now : old.window_start,
              request_count: reset ? 1 : old.request_count + 1,
              expires_at: expiresAt
            };
            buckets.set(bucket, current);
            return { results: [{ request_count: current.request_count }] };
          }
          return { results: [] };
        }
      };
    },
    async batch(statements) {
      return Promise.all(statements.map(statement => statement.all()));
    }
  };
}

test("Worker creates a D1 session and proxies a streamed upstream response", async () => {
  const originalFetch = globalThis.fetch;
  const env = { DB: createD1Mock() };
  globalThis.fetch = async request => {
    assert.equal(request.url, "https://public.example.org/hello?x=1");
    return new Response("upstream-ok", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  };

  try {
    const createResponse = await worker.fetch(new Request("https://gateway.test/api/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.20"
      },
      body: JSON.stringify({ url: "https://public.example.org/hello?x=1" })
    }), env);

    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    assert.match(created.url, /^\/s\/[0-9a-f-]{36}\/hello\?x=1$/i);

    const proxyResponse = await worker.fetch(new Request("https://gateway.test" + created.url, {
      headers: { "cf-connecting-ip": "198.51.100.20" }
    }), env);

    assert.equal(proxyResponse.status, 200);
    assert.equal(await proxyResponse.text(), "upstream-ok");
    assert.equal(proxyResponse.headers.get("x-content-type-options"), "nosniff");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
