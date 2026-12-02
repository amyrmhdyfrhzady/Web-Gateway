import test from "node:test";
import assert from "node:assert/strict";
import { parsePublicHttpUrl, assertSameOrigin } from "../src/v2/url-policy.js";

test("accepts public HTTP and HTTPS URLs", () => {
  assert.equal(parsePublicHttpUrl("https://example.org/a").pathname, "/a");
  assert.equal(parsePublicHttpUrl("http://www.example.net").protocol, "http:");
});

test("rejects unsupported schemes, credentials, IP literals, and unusual ports", () => {
  for (const value of [
    "file:///etc/passwd", "ftp://example.org",
    "https://user:pass@example.org", "http://127.0.0.1",
    "http://2130706433", "http://0x7f000001", "http://0177.0.0.1",
    "http://[::1]", "http://[::ffff:127.0.0.1]", "https://example.org:8443"
  ]) assert.throws(() => parsePublicHttpUrl(value), TypeError, value);
});

test("rejects local and reserved host suffixes", () => {
  for (const value of [
    "http://localhost", "http://printer.local",
    "http://metadata.google.internal", "http://service.internal",
    "http://foo.onion", "http://host.example"
  ]) assert.throws(() => parsePublicHttpUrl(value), TypeError, value);
});

test("resolves relative URLs against a base and strips fragments", () => {
  const result = parsePublicHttpUrl("/next?q=1#fragment", "https://public.example.org/start");
  assert.equal(result.href, "https://public.example.org/next?q=1");
});

test("enforces origin binding", () => {
  const same = parsePublicHttpUrl("https://public.example.org/path");
  assert.equal(assertSameOrigin(same, "https://public.example.org"), same);
  assert.throws(() => assertSameOrigin(same, "https://other.example.org"), TypeError);
});
