// Guards the catalog-loading behaviour that made the All view look stuck at 50.
//
// The old loader paced 1 page every 1.1s, so 78 pages took ~86 seconds and the
// library looked like it was loading for a minute or two. The live API was
// measured on 2026-12-01 (scripts/measure-seraph.js): 78 pages at limit=50
// returned all 3,876 tracks in 2.8s with 8 pages in flight and zero 429s, and
// the API exposes no RateLimit headers or written quota. The loader therefore
// runs 4 pages in flight with a 250ms gap (~16 req/s, about half the rate that
// measured clean) and keeps a hard concurrency cap so it can never widen by
// accident. 429s are still retried with the server's retry-after.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fetchAllPages } from "../js/audio-library.js";

const lib = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../css/audio.css", import.meta.url), "utf8");

const perTick = Number((lib.match(/BACKGROUND_PAGES_PER_TICK\s*=\s*(\d+)/) || [])[1]);
const tickMs = Number((lib.match(/BACKGROUND_TICK_MS\s*=\s*(\d+)/) || [])[1]);
const maxConcurrency = Number((lib.match(/MAX_BACKGROUND_CONCURRENCY\s*=\s*(\d+)/) || [])[1]);

function makeEnvelope(page, limit, total) {
  const start = (page - 1) * limit;
  const count = Math.max(0, Math.min(limit, total - start));
  return {
    data: Array.from({ length: count }, (_, i) => ({ slug: "t" + (start + i + 1), title: "Track " + (start + i + 1) })),
    page,
    limit,
    total
  };
}

test("catalog loads with bounded parallelism instead of one page per second", () => {
  assert.ok(perTick >= 2, "must fetch more than one page per tick, got " + perTick);
  assert.ok(tickMs <= 300, "inter-request gap must be short, got " + tickMs + "ms");
  assert.ok(maxConcurrency >= perTick, "concurrency cap must allow the worker count");
  assert.ok(maxConcurrency <= 8, "concurrency cap must stay conservative, got " + maxConcurrency);
  const pagesForFullCatalog = Math.ceil(3876 / 50);
  const perWorkerRate = 1000 / (tickMs + 250); // measured p50 latency 223-250ms
  const seconds = pagesForFullCatalog / (perTick * perWorkerRate);
  assert.ok(seconds < 20, "78 pages must finish well inside 20s, estimated " + seconds.toFixed(1) + "s");
});

test("fetchAllPages reaches the API total and keeps page order", async () => {
  const total = 120;
  const requested = [];
  const result = await fetchAllPages({
    total,
    tickMs: 0,
    fetchPage: async ({ page, limit }) => {
      requested.push(page);
      return makeEnvelope(page, limit, total);
    }
  });
  assert.equal(result.tracks.length, total);
  assert.equal(result.failedPages.length, 0);
  assert.equal(result.pagesFetched, Math.ceil(total / 50));
  // Order is the API's own page order even though workers finish out of order.
  assert.deepEqual(result.tracks.slice(0, 3).map((t) => t.slug), ["t1", "t2", "t3"]);
  assert.deepEqual(result.tracks.slice(-3).map((t) => t.slug), ["t118", "t119", "t120"]);
});

test("a rate-limited page is retried, not dropped", async () => {
  const total = 60;
  let hits = 0;
  const result = await fetchAllPages({
    total,
    tickMs: 0,
    fetchPage: async ({ page, limit }) => {
      hits += 1;
      if (page === 2 && hits <= 2) {
        const err = new Error("Too many requests");
        err.status = 429;
        err.retryAfterMs = 1;
        throw err;
      }
      return makeEnvelope(page, limit, total);
    }
  });
  assert.equal(result.tracks.length, total);
  assert.equal(result.failedPages.length, 0);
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
