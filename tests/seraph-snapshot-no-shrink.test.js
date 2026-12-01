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

// 1. A partial snapshot must never overwrite a longer one.
{
  assert.match(lib, /previousLength/, "snapshot save must compare with the existing length");
  assert.match(lib, /view\.tracks\.length < previousLength && !complete/, "snapshot save must refuse to shrink the catalog");
  assert.match(lib, /complete: complete/, "snapshot must record whether it is the whole catalog");
}

// 2. A snapshot prefix must keep the real API total, not its own length.
{
  const block = lib.slice(lib.indexOf("function loadSnapshotIfAny"));
  assert.match(block, /Number\(snapshot\.total\) \|\| snapshot\.tracks\.length/, "snapshot must reuse the stored API total");
  assert.doesNotMatch(
    block.slice(0, 600),
    /view\.total = snapshot\.tracks\.length;/,
    "snapshot length must not be reported as the total"
  );
}

// 3. The snapshot path must stream the remaining pages with visible progress
// and record page failures so the Retry button appears.
{
  const branch = lib.slice(lib.indexOf("A snapshot may be a stale prefix"));
  const window = branch.slice(0, 3200);
  assert.match(window, /onPage: \(pageTracks\)/, "snapshot path must render each streamed page");
  assert.match(window, /onPageError: \(failure\)/, "snapshot path must surface page errors");
  assert.match(window, /view\.failedPages = view\.failedPages\.concat/, "page failures must reach the view");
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
