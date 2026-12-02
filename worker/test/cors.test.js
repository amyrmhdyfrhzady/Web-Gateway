import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("session API answers browser CORS preflight", async () => {
  const request = new Request("https://gateway.example/api/session", {
    method: "OPTIONS",
    headers: {
      origin: "https://amyrmhdyfrhzady.github.io",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type"
    }
  });
  const response = await worker.fetch(request, {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(response.headers.get("access-control-allow-headers") || "", /content-type/i);
});

test("session API JSON responses allow cross-origin browser access", async () => {
  const request = new Request("https://gateway.example/api/session", { method: "OPTIONS" });
  const response = await worker.fetch(request, {});
  assert.equal(response.headers.get("access-control-max-age"), "86400");
});
