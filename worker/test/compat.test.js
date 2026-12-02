import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildCompatibilityScript } from "../src/v2/compat.js";

test("compatibility bootstrap is valid JavaScript and scoped to its session", () => {
  const script = buildCompatibilityScript("https://origin.example", "123e4567-e89b-12d3-a456-426614174000");
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('"origin":"https://origin.example"'));
  assert.ok(script.includes('"/s/123e4567-e89b-12d3-a456-426614174000"'));
});

test("compatibility bootstrap rewrites same-origin browser requests", () => {
  const calls = [];
  class FakeXHR {
    open(...args) { calls.push(["xhr", ...args]); }
  }
  const history = {
    pushState(...args) { calls.push(["pushState", ...args]); },
    replaceState(...args) { calls.push(["replaceState", ...args]); }
  };
  const window = {
    fetch(...args) { calls.push(["fetch", ...args]); return Promise.resolve(); },
    open(...args) { calls.push(["open", ...args]); }
  };
  const script = buildCompatibilityScript("https://origin.example", "session-id");
  vm.runInNewContext(script, { window, XMLHttpRequest: FakeXHR, history, URL, Request });
  window.fetch("/api/data");
  const xhr = new FakeXHR();
  xhr.open("GET", "https://origin.example/api/items?q=1");
  history.pushState({}, "", "/dashboard");
  window.open("https://origin.example/report");
  assert.equal(calls[0][1], "/s/session-id/api/data");
  assert.equal(calls[1][2], "/s/session-id/api/items?q=1");
  assert.equal(calls[2][3], "/s/session-id/dashboard");
  assert.equal(calls[3][1], "/s/session-id/report");
});

test("Request objects using the gateway origin are rewritten exactly once", async () => {
  let captured;
  const gatewayOrigin = "https://gateway.example";
  const window = {
    location: { origin: gatewayOrigin },
    fetch(value) { captured = value; return Promise.resolve(); }
  };
  const history = { pushState() {}, replaceState() {} };
  class FakeXHR { open() {} }
  const script = buildCompatibilityScript("https://origin.example", "session-id");
  vm.runInNewContext(script, { window, XMLHttpRequest: FakeXHR, history, URL, Request });
  const request = new Request(gatewayOrigin + "/api/data", { method: "GET" });
  await window.fetch(request);
  assert.equal(captured.url, gatewayOrigin + "/s/session-id/api/data");
  const alreadyRewritten = new Request(gatewayOrigin + "/s/session-id/items");
  await window.fetch(alreadyRewritten);
  assert.equal(captured.url, gatewayOrigin + "/s/session-id/items");
});

test("external requests are not rewritten by the compatibility bootstrap", () => {
  const calls = [];
  const window = { fetch(value) { calls.push(value); } };
  const history = { pushState() {}, replaceState() {} };
  class FakeXHR { open() {} }
  const script = buildCompatibilityScript("https://origin.example", "session-id");
  vm.runInNewContext(script, { window, XMLHttpRequest: FakeXHR, history, URL, Request });
  window.fetch("https://cdn.example.net/app.js");
  assert.equal(calls[0], "https://cdn.example.net/app.js");
});
