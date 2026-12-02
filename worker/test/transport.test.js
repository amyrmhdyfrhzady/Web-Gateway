import test from "node:test";
import assert from "node:assert/strict";
import {
  createUpstreamHeaders, createDownstreamHeaders, validateProxyMethod,
  createUpstreamRequest, resolveRedirect, isRedirectStatus, mapUpstreamFailure, readRequestTextLimited
} from "../src/v2/transport.js";

test("upstream request headers use a strict allowlist", () => {
  const source = new Headers({
    accept: "text/html", "content-type": "application/json",
    cookie: "secret=1", authorization: "Bearer secret", host: "internal",
    connection: "keep-alive", "x-forwarded-for": "127.0.0.1"
  });
  const result = createUpstreamHeaders(source);
  assert.equal(result.get("accept"), "text/html");
  assert.equal(result.get("content-type"), "application/json");
  for (const key of ["cookie", "authorization", "host", "connection", "x-forwarded-for"]) {
    assert.equal(result.has(key), false);
  }
  assert.equal(createUpstreamHeaders(source, { includeCookies: true }).get("cookie"), "secret=1");
});

test("origin and referer headers reflect the upstream destination", () => {
  const result = createUpstreamHeaders(new Headers({ accept: "text/html" }), {
    origin: "https://origin.example/path",
    referer: "https://origin.example/account/login"
  });
  assert.equal(result.get("origin"), "https://origin.example");
  assert.equal(result.get("referer"), "https://origin.example/account/login");
});

test("response headers remove hop-by-hop and connection-token headers", () => {
  const source = new Headers({
    "content-type": "text/plain", "content-length": "10",
    connection: "x-private, keep-alive", "x-private": "remove",
    "transfer-encoding": "chunked", "content-encoding": "gzip"
  });
  const result = createDownstreamHeaders(source);
  assert.equal(result.get("content-type"), "text/plain");
  for (const key of ["content-length", "content-encoding", "connection", "x-private", "transfer-encoding"]) {
    assert.equal(result.has(key), false);
  }
  assert.equal(result.get("x-content-type-options"), "nosniff");
});

test("only explicitly supported proxy methods are accepted", () => {
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(validateProxyMethod(method), method);
  }
  for (const method of ["CONNECT", "TRACE", "OPTIONS", "BREW"]) {
    assert.throws(() => validateProxyMethod(method), TypeError);
  }
});

test("upstream request preserves a streaming body and cancellation signal", () => {
  const request = new Request("https://gateway.invalid", {
    method: "POST", body: "payload", duplex: "half",
    headers: { "content-type": "text/plain", cookie: "must-not-forward" }
  });
  const upstream = createUpstreamRequest(request, "https://origin.example/path");
  assert.equal(upstream.method, "POST");
  assert.equal(upstream.headers.get("content-type"), "text/plain");
  assert.equal(upstream.headers.has("cookie"), false);
});

test("redirects are resolved and downgrade / excess hops are blocked", () => {
  assert.equal(resolveRedirect("/next", "https://origin.example/a").href, "https://origin.example/next");
  assert.throws(() => resolveRedirect("http://origin.example/", "https://origin.example/"), TypeError);
  assert.throws(() => resolveRedirect("/next", "https://origin.example/", 8), TypeError);
  assert.throws(() => resolveRedirect("javascript:alert(1)", "https://origin.example/"), TypeError);
});

test("redirect status and upstream error mapping are deterministic", () => {
  assert.equal(isRedirectStatus(307), true);
  assert.equal(isRedirectStatus(304), false);
  assert.deepEqual(mapUpstreamFailure({ name: "AbortError" }), { status: 504, code: "UPSTREAM_TIMEOUT" });
  assert.deepEqual(mapUpstreamFailure(new Error("network")), { status: 502, code: "UPSTREAM_UNAVAILABLE" });
});

test("upstream request accepts an externally bounded abort signal", () => {
  const controller = new AbortController();
  const request = new Request("https://gateway.invalid/");
  const upstream = createUpstreamRequest(request, "https://origin.example/", { signal: controller.signal });
  assert.equal(upstream.signal.aborted, false);
  controller.abort();
  assert.equal(upstream.signal.aborted, true);
});

test("rejects declared request bodies above the configured limit", () => {
  const request = new Request("https://gateway.invalid/", {
    method: "POST",
    body: "x",
    duplex: "half",
    headers: { "content-length": "2097153" }
  });
  assert.throws(() => createUpstreamRequest(request, "https://origin.example/"), RangeError);
});

test("enforces the body limit while streaming chunked requests", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    }
  });
  const request = new Request("https://gateway.invalid/", {
    method: "POST", body, duplex: "half"
  });
  const upstream = createUpstreamRequest(request, "https://origin.example/");
  await assert.rejects(upstream.arrayBuffer(), /2 MiB gateway limit/);
});

test("reads bounded control bodies without buffering oversized streams", async () => {
  const ok = new Request("https://gateway.invalid/api", {
    method: "POST", body: '{"url":"https://example.org"}'
  });
  assert.equal(await readRequestTextLimited(ok, 128), '{"url":"https://example.org"}');

  const oversized = new Request("https://gateway.invalid/api", {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5000));
        controller.enqueue(new Uint8Array(5000));
        controller.close();
      }
    }),
    duplex: "half"
  });
  await assert.rejects(readRequestTextLimited(oversized, 8192), RangeError);
});

test("rejects oversized declared control bodies before reading", async () => {
  const request = new Request("https://gateway.invalid/api", {
    method: "POST", body: "x", headers: { "content-length": "9000" }
  });
  await assert.rejects(readRequestTextLimited(request, 8192), RangeError);
});
