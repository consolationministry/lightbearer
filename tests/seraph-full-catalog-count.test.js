// Verifies the All view can actually render the full API catalog (3,874
// records today), not just the first page or a deduplicated subset.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fetchAllPages,
  catalogStatus,
  countRenderableTracks,
  renderEmbeddedTracks,
  renderAudioLibrary,
  cleanTracks
} from "../js/audio-library.js";

const EMBED = "https://www.seraphmedia.com.ng/embed/";

function track(n, overrides = {}) {
  return {
    slug: "track-" + n,
    title: "Track " + n,
    artist: "Seraph Choir",
    type: n % 2 ? "message" : "music",
    embed_url: EMBED + "track-" + n,
    url: "https://www.seraphmedia.com.ng/tracks/track-" + n,
    ...overrides
  };
}

function envelope(records, total, page) {
  return { data: records, page, limit: 50, total, next: page * 50 < total ? "/api/v1/tracks?page=" + (page + 1) : null };
}

test("All view renders one card per API record: full dataset reaches the API total", async () => {
  const TOTAL = 3874;
  const PAGES = Math.ceil(TOTAL / 50);
  // Simulate the API exactly as it serves today: 78 pages of 50 (last page 24)
  let seen = 0;
  const fetchPage = async ({ page }) => {
    const start = seen;
    seen += 50;
    const rows = [];
    for (let i = start; i < Math.min(start + 50, TOTAL); i += 1) rows.push(track(i + 1));
    return envelope(rows, TOTAL, page);
  };
  const result = await fetchAllPages({ fetchPage, total: TOTAL, concurrency: 3, tickMs: 0 });
  assert.equal(result.fatal, null);
  assert.deepEqual(result.failedPages, []);
  assert.equal(result.tracks.length, TOTAL, "driver must accumulate every page");
  assert.equal(countRenderableTracks(result.tracks), TOTAL, "renderable count must equal the API total");

  const html = renderEmbeddedTracks({ tracks: result.tracks, query: "", filter: "", loading: false, total: TOTAL, loaded: result.tracks.length });
  const cards = html.match(/data-testid="audio-seraph-/g) || [];
  assert.equal(cards.length, TOTAL, "All view must render a card for every API record");
  assert.match(html, /All \(3874\)/);

  const lib = renderAudioLibrary({ tracks: result.tracks, loading: false, total: TOTAL, loaded: result.tracks.length, catalogReady: true });
  assert.equal((lib.match(/audio-track-card/g) || []).length, TOTAL, "standalone library renders the full dataset too");
  assert.equal(Math.ceil(TOTAL / 50), PAGES);
});

test("partial load is visible via catalogStatus with a retry, never silent", () => {
  const partial = catalogStatus({ loaded: 50, total: 3874, failedPages: [{ page: 3 }], loading: false });
  assert.equal(partial.complete, false);
  assert.match(partial.message, /could not be loaded/);

  const loading = catalogStatus({ loaded: 150, total: 3874, failedPages: [], loading: true });
  assert.equal(loading.complete, false);
  assert.match(loading.message, /150 of 3874/);

  const complete = catalogStatus({ loaded: 3874, total: 3874, failedPages: [], loading: false });
  assert.equal(complete.complete, true);
  assert.equal(complete.message, "");

  const html = renderEmbeddedTracks({
    tracks: Array.from({ length: 50 }, (_, i) => track(i + 1)),
    loading: false,
    total: 3874,
    loaded: 50,
    failedPages: [{ page: 3 }]
  });
  assert.match(html, /data-audio-retry/);
  assert.match(html, /could not be loaded/);
});

test("a dead middle page does not block later pages (failure is retried and recorded)", async () => {
  const TOTAL = 200;
  let flakyHits = 0;
  const fetchPage = async ({ page }) => {
    if (page === 2) {
      flakyHits += 1;
      if (flakyHits <= 2) throw new Error("boom");
      return envelope(Array.from({ length: 50 }, (_, i) => track(50 + i + 1)), TOTAL, 2);
    }
    if (page === 4) throw new Error("always down");
    const start = (page - 1) * 50;
    return envelope(Array.from({ length: 50 }, (_, i) => track(start + i + 1)), TOTAL, page);
  };
  const result = await fetchAllPages({ fetchPage, total: TOTAL, concurrency: 1, tickMs: 0 });
  assert.equal(result.fatal, null);
  assert.equal(result.failedPages.length, 1);
  assert.equal(result.failedPages[0].page, 4);
  assert.equal(result.tracks.length, 150, "the other three pages still land");
  assert.equal(countRenderableTracks(result.tracks), 150);
});

test("cleanTracks does not dedupe: duplicate API slugs still render as separate cards", () => {
  const rows = [track(1), track(1), track(2)];
  assert.equal(cleanTracks(rows).length, 3);
  assert.equal(countRenderableTracks(rows), 3);
});
