import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { renderEmbeddedTracks, renderMoreSentinel, visibleTracks, ROW_BATCH } from "../js/audio-library.js";

// Regression: tapping Audio Library on the released Android build froze the app.
// The mount painted every Seraph card (3,876 of them, ~7.5 MB of innerHTML) in a
// single synchronous innerHTML assignment, so the WebView blocked for 12s+ before
// anything appeared. The list is now painted in scroll-driven windows.

function bigCatalog(size) {
  const tracks = [];
  for (let index = 0; index < size; index += 1) {
    tracks.push({
      slug: "track-" + index,
      title: "Hymn number " + index,
      artist: "Seraph Choir",
      type: index % 3 === 0 ? "music" : index % 3 === 1 ? "hymns" : "message",
      embed_url: "https://www.seraphmedia.com.ng/embed/track-" + index,
      url: "https://www.seraphmedia.com.ng/tracks/track-" + index
    });
  }
  return tracks;
}

test("embedded catalog paints one window of rows, not the whole catalog", () => {
  const tracks = bigCatalog(3876);
  const html = renderEmbeddedTracks({ tracks, loading: false, loaded: 3876, total: 3876, slotOnly: true, rowsLimit: ROW_BATCH });
  const rows = html.match(/class="audio-library-row /g) || [];
  assert.equal(rows.length, ROW_BATCH, "only the first window is in the DOM");
  assert.ok(html.length < 400000, "first paint markup stays small, was 7.5 MB before");
  assert.match(html, /data-seraph-more/);
  assert.match(html, /data-total="3876"/);
  assert.match(html, /Showing 60 of 3,876 tracks/);
  // The filter counts still describe the entire catalog, so nothing about the
  // "full catalog" promise is lost while rows arrive on scroll.
  assert.match(html, /data-audio-filter=""[^>]*>[\s\S]*?3,876/);
});

test("the scroll sentinel disappears once the last window is painted", () => {
  assert.ok(renderMoreSentinel(60, 3876).indexOf("data-seraph-more") >= 0);
  assert.equal(renderMoreSentinel(3876, 3876), "");
  assert.equal(renderMoreSentinel(3, 3), "");
  const all = renderEmbeddedTracks({ tracks: bigCatalog(3), loading: false, loaded: 3, total: 3, slotOnly: true, rowsLimit: ROW_BATCH });
  assert.doesNotMatch(all, /data-seraph-more/, "a short list has no sentinel");
  assert.equal((all.match(/class="audio-library-row /g) || []).length, 3);
});

test("every track stays reachable: windows walk the full filtered catalog", () => {
  const tracks = bigCatalog(3876);
  const list = visibleTracks(tracks, "", "");
  assert.equal(list.length, 3876);
  const seen = new Set();
  for (let start = 0; start < list.length; start += ROW_BATCH) {
    for (const track of list.slice(start, start + ROW_BATCH)) seen.add(track.slug);
  }
  assert.equal(seen.size, 3876, "no track is dropped by the windowing");
  // Filters window the same way, from the same helper the mount uses.
  const music = visibleTracks(tracks, "music", "");
  assert.ok(music.length > 0 && music.length < tracks.length);
  assert.ok(music.every((track) => track.type === "music"));
});

test("the mount never paints the whole catalog in one innerHTML again", () => {
  const source = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");
  assert.match(source, /rowsLimit: ROW_BATCH/, "embedded mount must request a bounded window");
  assert.match(source, /new IntersectionObserver/, "later windows are appended on scroll");
});

test("attach detaches a handler that actually exists in its scope", () => {
  const source = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");
  // The released build referenced an undefined onRootClick inside attach(), so
  // every re-mount threw a ReferenceError and the page never repainted.
  assert.match(source, /const onRootClick = \(event\) => \{/);
  assert.match(source, /root\.addEventListener\("click", onRootClick\)/);
  assert.match(source, /root\.removeEventListener\("click", onRootClick\)/);
  assert.equal((source.match(/root\.addEventListener\("click", \(event\)/g) || []).length, 0);
});
