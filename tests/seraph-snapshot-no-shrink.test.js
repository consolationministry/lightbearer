// Guards the exact failure Wale hit: the Listen page quoted the full total but
// only showed 150 tracks, because a partially loaded run saved a 150-track
// snapshot and a later load just redisplayed that prefix with no progress and
// no visible error.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderEmbeddedTracks, catalogStatus } from "../js/audio-library.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = readFileSync(path.join(here, "..", "js", "audio-library.js"), "utf8");
const worker = readFileSync(path.join(here, "..", "service-worker.js"), "utf8");

function makeTracks(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    slug: "track-" + (i + 1),
    title: "Track " + (i + 1),
    artist: "Seraph Media",
    embed_url: "https://www.seraphmedia.com.ng/embed/" + (i + 1)
  }));
}

// 1. Only a complete catalog is ever written to the snapshot, and only a
// complete run may mark the store complete.
{
  assert.match(lib, /catalogStore\.complete = complete/, "store must record whether the run was the whole catalog");
  const saveBlock = lib.slice(lib.indexOf("function saveStoreSnapshot"));
  assert.match(saveBlock.slice(0, 500), /complete: true/, "snapshot must state it is the whole catalog");
  const ensureBlock = lib.slice(lib.indexOf("export function ensureSharedCatalog"), lib.indexOf("export function renderEmbeddedTracks"));
  assert.match(ensureBlock, /if \(complete\) \{[\s\S]{0,80}saveStoreSnapshot\(\);/, "a partial run must never overwrite a good snapshot");
  assert.match(ensureBlock, /if \(complete \|\| !catalogStore\.tracks\.length\)/, "a short refresh must not shrink a full in-memory catalog");
}

// 2. A hydrated snapshot must keep the real API total, not its own length.
{
  const block = lib.slice(lib.indexOf("function hydrateStoreFromSnapshot"), lib.indexOf("function saveStoreSnapshot"));
  assert.match(block, /Number\(parsed\.total\) \|\| parsed\.tracks\.length/, "snapshot must reuse the stored API total");
  assert.match(block, /parsed\.complete/, "snapshot must carry its complete flag");
}

// 3. Streaming pages must tick a counter, never rebuild the list, and one mount
// must never start a second full sweep.
{
  const ensureBlock = lib.slice(lib.indexOf("export function ensureSharedCatalog"), lib.indexOf("export function renderEmbeddedTracks"));
  const onPage = ensureBlock.slice(ensureBlock.indexOf("onPage:"), ensureBlock.indexOf("onPageError:"));
  assert.doesNotMatch(onPage, /innerHTML|render\(/, "streamed pages must not rebuild the list");
  assert.match(ensureBlock, /if \(catalogStore\.promise\) return catalogStore\.promise/, "concurrent mounts must share one sweep");
  assert.match(ensureBlock, /failedPages\.concat/, "page failures must reach the view");
  const init = lib.slice(lib.indexOf("export async function initEmbeddedSeraphTracks"));
  assert.match(init, /hydrateStoreFromSnapshot\(\);[\s\S]{0,120}render\(\);/, "a mount must paint the catalog it already has before fetching");
  assert.match(init, /data-seraph-progress|progressEl/, "the progress counter must be updated in place");
}

// 4. Rendering 3,876 tracks must actually emit 3,876 rows, and the tab count
// must follow the rendered dataset.
{
  const target = 3876;
  const html = renderEmbeddedTracks({ tracks: makeTracks(target), loaded: target, total: target, loading: false });
  const rows = (html.match(/data-audio-play=/g) || []).length;
  assert.equal(rows, target, "All view must render one row per loaded track");
  assert.match(html, new RegExp("All \\(" + target + "\\)"), "All tab must show the rendered count");
  assert.doesNotMatch(html, /Loading the full Seraph catalog/, "a complete catalog must not claim it is still loading");
}

// 5. A short load must say so instead of looking complete.
{
  const status = catalogStatus({ loaded: 150, total: 3876, loading: true, failedPages: [], error: "" });
  assert.equal(status.complete, false);
  assert.match(status.message, /150 of 3876/);
  const html = renderEmbeddedTracks({ tracks: makeTracks(150), loaded: 150, total: 3876, loading: true });
  assert.match(html, /150 of 3876/, "page must state how many of the total are loaded");
}

// 6. Service worker must not serve stale app code cache-first.
{
  assert.match(worker, /isCode/, "service worker must special-case js and css");
  const codeBlock = worker.slice(worker.indexOf("const isCode"));
  assert.match(codeBlock.slice(0, 900), /fetch\(request\)\.then/, "js and css must be network-first");
}

console.log("snapshot regression guards: 6 sections ok");
