import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  renderSeraphPlayerPage,
  seraphStepIndex,
  normalizeSeraphPlayMode,
  SERAPH_PLAY_MODES,
  SERAPH_PLAY_MODE_KEY,
  DEFAULT_SERAPH_PLAY_MODE
} from "../js/audio-library.js";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

const track = {
  slug: "x",
  title: "X Hymn",
  artist: "Choir",
  duration: "4:12",
  image_url: "https://cdn.example/x.jpg",
  url: "https://www.seraphmedia.com.ng/tracks/x",
  embed_url: "https://www.seraphmedia.com.ng/embed/x"
};

test("three playback modes exist with the labels the user asked for", () => {
  const labels = SERAPH_PLAY_MODES.map((mode) => mode.label);
  assert.deepEqual(labels, ["Play once", "Play all", "Repeat one"]);
  assert.deepEqual(SERAPH_PLAY_MODES.map((mode) => mode.id), ["play-once", "play-all", "repeat-one"]);
  assert.equal(DEFAULT_SERAPH_PLAY_MODE, "play-all");
  assert.equal(SERAPH_PLAY_MODE_KEY, "lightbearer-seraph-play-mode");
});

test("normalizeSeraphPlayMode falls back to a real mode, never to an unknown value", () => {
  assert.equal(normalizeSeraphPlayMode("play-once"), "play-once");
  assert.equal(normalizeSeraphPlayMode("repeat-one"), "repeat-one");
  assert.equal(normalizeSeraphPlayMode("play-all"), "play-all");
  assert.equal(normalizeSeraphPlayMode("nonsense"), DEFAULT_SERAPH_PLAY_MODE);
  assert.equal(normalizeSeraphPlayMode(null), DEFAULT_SERAPH_PLAY_MODE);
  assert.equal(normalizeSeraphPlayMode(""), DEFAULT_SERAPH_PLAY_MODE);
});

test("seraphStepIndex: Play once advances then stops at the catalog end", () => {
  assert.equal(seraphStepIndex("play-once", 0, 5), 1);
  assert.equal(seraphStepIndex("play-once", 3, 5), 4);
  assert.equal(seraphStepIndex("play-once", 4, 5), -1);
  assert.equal(seraphStepIndex("play-once", 0, 1), -1);
});

test("seraphStepIndex: Play all walks the catalog and wraps", () => {
  assert.equal(seraphStepIndex("play-all", 0, 5), 1);
  assert.equal(seraphStepIndex("play-all", 4, 5), 0);
  assert.equal(seraphStepIndex("play-all", 0, 1), 0);
});

test("seraphStepIndex: Repeat one stays on the current track", () => {
  assert.equal(seraphStepIndex("repeat-one", 2, 5), 2);
  assert.equal(seraphStepIndex("repeat-one", 0, 1), 0);
});

test("seraphStepIndex refuses an index that is not in the catalog", () => {
  assert.equal(seraphStepIndex("play-all", -1, 5), -1);
  assert.equal(seraphStepIndex("play-all", 5, 5), -1);
  assert.equal(seraphStepIndex("play-all", 0, 0), -1);
});

test("player page is the top bar plus the player embed and nothing under it", () => {
  const html = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "play-all" });
  // The app bar stays: back, the Seraph tag and the link out to the track.
  assert.match(html, /data-action="back-to-live-audio"/);
  assert.match(html, /Open on Seraph/);
  assert.match(html, /href="https:\/\/www\.seraphmedia\.com\.ng\/tracks\/x"/);
  // One player only: the single frame is mounted into the slot after render.
  assert.equal((html.match(/<iframe/g) || []).length, 0);
  assert.equal((html.match(/data-seraph-frame-slot/g) || []).length, 1);
  // Nothing repeats Seraph's own card underneath it any more.
  for (const gone of [
    "audio-seraph-deck",
    "audio-seraph-mode",
    "audio-seraph-actions",
    'data-action="seraph-next"',
    'data-action="seraph-like"',
    'data-action="seraph-share"',
    "seraph-play-toggle",
    "data-playing",
  ]) {
    assert.ok(!html.includes(gone), "player page must not render " + gone);
  }
  // The only credit left is the one inside Seraph's embed.
  assert.doesNotMatch(html, /Used with permission/);
  assert.doesNotMatch(html, /Audio courtesy of/);
});

test("player page still records the play mode for next-track logic without a control strip", () => {
  const repeat = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "repeat-one" });
  assert.match(repeat, /data-seraph-play-mode="repeat-one"/);
  assert.match(repeat, /data-seraph-next-slug="/);
  const once = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "play-once" });
  assert.match(once, /data-seraph-play-mode="play-once"/);
  assert.doesNotMatch(once, /class="audio-seraph-mode/);
});

test("the app no longer ships a control that posts messages into the embed", () => {
  const app = read("js/app.js");
  const lib = read("js/audio-library.js");
  assert.doesNotMatch(app, /postMessage\(\{ method: playing \? "pause" : "play" \}/);
  assert.doesNotMatch(lib, /postMessage\(\{ method: playing \? "pause" : "play" \}/);
  assert.match(app, /action === "seraph-mode"/);
  assert.match(lib, /action === "seraph-mode"/);
});

test("the player screen is styled full-width with no card margins or radius", () => {
  for (const file of ["css/live-audio.css", "css/audio-player.css"]) {
    const css = read(file);
    assert.match(css, /body\.audio-seraph-page-mode \.main-content/, file + " pins the player page to the viewport");
    assert.match(css, /\.audio-seraph-frame-iframe \{[^}]*position: relative;[^}]*height: 46vh;/, file + " sizes the iframe in flow (no % against a zero-height box)");
    assert.match(css, /\.audio-seraph-frame-iframe \{[^}]*border-radius: 0 !important;/, file + " removes the iframe card radius");
    assert.match(css, /\.audio-seraph-stage-frame \{[^}]*flex: 1 1 auto;/, file + " gives the stage the free height");
    // Contrast: readable cream on the dark surface, no washed-out placeholder colours.
    assert.match(css, /--seraph-ink: #f8efdc;/, file + " sets readable body text");
    assert.match(css, /\.audio-seraph-deck-title \{[^}]*color: var\(--seraph-ink\) !important;/, file + " keeps the track title at full contrast");
    assert.match(css, /\.audio-seraph-credit a \{[^}]*color: var\(--seraph-gold\) !important;/, file + " keeps the credit legible");
  }
});

test("the player page card is taller and grows Seraph's card to fill it", () => {
  const css = read("css/audio-player.css");
  // Taller than the old 232px card, driven by one variable.
  assert.match(css, /--seraph-card-h:\s*302px/, "the card height is a single 302px token");
  assert.match(css, /height:\s*var\(--seraph-card-h\)\s*!important/, "the frame takes the card height");
  // The embed is zoomed to fill the frame instead of leaving a dark band, and
  // its width is divided by the same zoom so it stays exactly full width.
  assert.match(css, /--seraph-card-zoom:\s*1\.34/, "the embed zoom is a token");
  assert.match(css, /width:\s*calc\(100% \/ var\(--seraph-card-zoom/, "iframe width is divided by the zoom");
  assert.match(css, /transform:\s*scale\(var\(--seraph-card-zoom/, "iframe is scaled to fill the frame");
  assert.match(css, /transform-origin:\s*top left/, "scaling grows from the top left so nothing drifts");
  // Small phones get their own smaller card so the page never scrolls sideways.
  assert.match(css, /@media \(max-width: 380px\)[\s\S]*--seraph-card-h:\s*272px/, "small phones keep a proportioned card");
});
