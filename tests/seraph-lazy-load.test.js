import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// Wale's rule for the Audio Library: the app loads all of the Seraph catalog,
// but only while that page is open. v1.17.23 prefetched the whole catalog 1.5s
// after boot on every page (home, Listen, hymn reader, Forms), so the phone was
// downloading 78 API pages nobody asked for. These tests lock the new shape:
// nothing fetches Seraph until the Audio Library mounts, and once it mounts the
// sweep still covers every page.

const appSource = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const viewsSource = readFileSync(new URL("../js/live-audio-views.js", import.meta.url), "utf8");

function fakePage(size, total, offset) {
  const data = [];
  for (let index = 0; index < size; index += 1) {
    const n = offset + index;
    data.push({
      slug: "track-" + n,
      title: "Track " + n,
      artist: "Seraph Choir",
      type: "music",
      embed_url: "https://www.seraphmedia.com.ng/embed/track-" + n
    });
  }
  return { data, total, page: Math.floor(offset / 50) + 1 };
}

function stubFetch(total) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const page = Number(new URL(String(url)).searchParams.get("page") || "1");
    const limit = Number(new URL(String(url)).searchParams.get("limit") || "50");
    const offset = (page - 1) * limit;
    const size = Math.max(0, Math.min(limit, total - offset));
    const body = fakePage(size, total, offset);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body
    };
  };
  return calls;
}

test("app.js never prefetches the Seraph catalog at boot", () => {
  assert.doesNotMatch(appSource, /ensureSharedCatalog/, "app.js must not trigger the catalog sweep; only the Audio Library page does");
  assert.doesNotMatch(appSource, /Loading all audio/, "no eager catalog load baked into the app bundle");
});

test("the Seraph slot and its loader only exist on the Audio Library page", () => {
  // Listen is church live + recordings only: its own renderer keeps the Seraph
  // slot switched off, so visiting Listen cannot start the sweep.
  assert.match(viewsSource, /const showSeraphInList = false;/);
  // The library page is the one place that renders #audio-library-root.
  assert.match(viewsSource, /export function renderAudioLibraryPage/);
  const libraryPage = viewsSource.slice(viewsSource.indexOf("export function renderAudioLibraryPage"));
  assert.match(libraryPage.slice(0, 2000), /id="audio-library-root"/);
});

test("importing the audio module with no library open does zero network work", async () => {
  const calls = stubFetch(0);
  globalThis.document = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    contains() { return true; },
    getElementById() { return null; },
    querySelector() { return null; }
  };
  const mod = await import("../js/audio-library.js?lazy-probe-import");
  assert.equal(typeof mod.ensureSharedCatalog, "function");
  assert.deepEqual(calls, [], "no Seraph page may be requested before the library mounts");
  const before = mod.getSharedCatalog() || {};
  assert.equal((before.tracks || []).length, 0, "catalog stays empty off-page");
});

test("opening the library sweeps every page of the catalog", async () => {
  const total = 120; // 3 pages at limit=50
  const calls = stubFetch(total);
  const mod = await import("../js/audio-library.js?lazy-probe-sweep");
  const store = await mod.ensureSharedCatalog({ force: true });
  assert.equal(store.loading, false);
  assert.equal(store.total, total);
  assert.equal(store.tracks.length, total, "every track is in memory, not a first page");
  assert.equal(store.complete, true);
  const pages = new Set(calls.map((url) => new URL(url).searchParams.get("page")));
  assert.deepEqual([...pages].sort(), ["1", "2", "3"], "the sweep walked all pages");
});
