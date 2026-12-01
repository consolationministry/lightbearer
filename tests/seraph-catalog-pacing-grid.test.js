// Guards the catalog-loading behaviour that made the All view look stuck at 50:
// the API allows ~60 requests/min, so pacing must stay inside that budget and
// any page that still fails must get one more slow attempt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const lib = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../css/audio.css", import.meta.url), "utf8");

test("pagination pacing stays inside the API rate limit", () => {
  const perTick = Number((lib.match(/BACKGROUND_PAGES_PER_TICK\s*=\s*(\d+)/) || [])[1]);
  const tickMs = Number((lib.match(/BACKGROUND_TICK_MS\s*=\s*(\d+)/) || [])[1]);
  assert.ok(perTick >= 1, "needs at least one worker");
  const perMinute = (60000 / tickMs) * perTick;
  assert.ok(perMinute <= 60, "pacing must stay under ~60 req/min, got " + perMinute);
  assert.ok(tickMs >= 900, "requests must be spaced by about a second");
});

test("failed pages get a second pass so the catalog can reach the total", () => {
  assert.match(lib, /Second pass/);
  assert.match(lib, /failedPages\.splice\(0, failedPages\.length\)/);
});

test("card grid is 2 columns phone, 3 tablet, 5 desktop", () => {
  assert.match(css, /\.audio-track-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(min-width: 641px\) \{ \.audio-track-grid \{ grid-template-columns: repeat\(3,/);
  assert.match(css, /@media \(min-width: 1024px\) \{ \.audio-track-grid \{ grid-template-columns: repeat\(5,/);
});
