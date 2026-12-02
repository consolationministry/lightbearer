import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { renderSeraphPlayerPage } from "../js/audio-library.js";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

test("dedicated seraph player page is wired: render shows it, play opens it, back returns", () => {
  const app = read("js/app.js");
  assert.match(app, /renderSeraphPlayerPage/);
  assert.match(app, /selectedSeraphTrackSlug/);
  assert.match(app, /seraph:open-player/);
  const lib = read("js/audio-library.js");
  assert.match(lib, /seraph:open-player/);
  assert.doesNotMatch(lib, /wrap\.hidden = !open/);
  assert.match(renderSeraphPlayerPage({ track: { slug: "x", title: "X", artist: "A", url: "u", embed_url: "https://www.seraphmedia.com.ng/embed/x" }, trackSlug: "x" }), /data-action="back-to-live-audio"/);
});

test("renderSeraphPlayerPage is embed-only with no audio element", () => {
  const track = { slug: "x", title: "X Hymn", artist: "A", url: "https://www.seraphmedia.com.ng/tracks/x", embed_url: "https://www.seraphmedia.com.ng/embed/x" };
  const html = renderSeraphPlayerPage({ track, trackSlug: "x" });
  assert.doesNotMatch(html, /<audio/);
  // The frame is mounted lazily into the slot so the same track keeps
  // playing across re-renders; the slot carries the embed URL.
  assert.match(html, /class="audio-seraph-frame-slot"[^>]*data-seraph-embed="https:\/\/www\.seraphmedia\.com\.ng\/embed\/x"/);
  assert.doesNotMatch(html, /<iframe/);
});
