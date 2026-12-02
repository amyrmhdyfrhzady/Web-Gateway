import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildCompatibilityScript } from "../src/v2/compat.js";

test("compatibility bootstrap is valid JavaScript and scoped to its session", () => {
  const script = buildCompatibilityScript("https://origin.example", "123e4567-e89b-12d3-a456-426614174000");
  assert.doesNotThrow(() => new vm.Script(script));
  assert.match(script, /https:\\/\\/origin\\.example/);
  assert.match(script, /\\/s\\/123e4567-e89b-12d3-a456-426614174000/);
});

test("compatibility bootstrap patches fetch, XHR, history and window.open", () => {
  const script = buildCompatibilityScript("https://origin.example", "123e4567-e89b-12d3-a456-426614174000");
  for (const token of ["window.fetch =", "XMLHttpRequest.prototype.open =", "history[method] =", "window.open ="]) {
    assert.ok(script.includes(token), token);
  }
});
