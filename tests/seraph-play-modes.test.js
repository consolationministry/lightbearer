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

test("player page shows Next, the three mode buttons, like and share, and no fake play toggle", () => {
  const html = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "play-all" });
  assert.match(html, /data-action="seraph-next"/);
  assert.match(html, /data-action="seraph-mode" data-mode="play-once"/);
  assert.match(html, /data-action="seraph-mode" data-mode="play-all"/);
  assert.match(html, /data-action="seraph-mode" data-mode="repeat-one"/);
  assert.match(html, /data-action="seraph-like"/);
  assert.match(html, /data-action="seraph-share"/);
  // The old top play/pause button posted a message the embed never listened for.
  assert.doesNotMatch(html, /seraph-play-toggle/);
  assert.doesNotMatch(html, /data-playing/);
  // One player only: no second set of Lightbearer transport controls.
  assert.doesNotMatch(html, /audio-seraph-controls/);
  // One player only: the single frame is mounted into the slot after render.
  assert.equal((html.match(/<iframe/g) || []).length, 0);
  assert.equal((html.match(/data-seraph-frame-slot/g) || []).length, 1);
});

test("player page renders the official embed full-bleed with no card wrapper", () => {
  const html = renderSeraphPlayerPage({ track, trackSlug: "x" });
  assert.match(html, /audio-seraph-stage-frame/);
  assert.match(html, /class="audio-seraph-frame-slot"[^>]*data-seraph-embed="https:\/\/www\.seraphmedia\.com\.ng\/embed\/x"/);
  // The mounted frame keeps the official embed permissions.
  assert.match(readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8"), /setAttribute\("allow", "autoplay; encrypted-media; fullscreen"\)/);
  // The embed is not nested in the old dark card any more.
  assert.doesNotMatch(html, /class="audio-seraph-embed"/);
  assert.doesNotMatch(html, /audio-seraph-player\b/);
});

test("Seraph credit stays on the page and is linked", () => {
  const html = renderSeraphPlayerPage({ track, trackSlug: "x" });
  assert.match(html, /Audio courtesy of <a href="https:\/\/www\.seraphmedia\.com\.ng\/"[^>]*>Seraph Media<\/a>/);
  assert.match(html, /Used with permission/);
  assert.match(html, /href="https:\/\/www\.seraphmedia\.com\.ng\/tracks\/x"/);
});

test("selected mode is the one marked active, and its hint is shown", () => {
  const repeat = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "repeat-one" });
  assert.match(repeat, /data-seraph-play-mode="repeat-one"/);
  assert.match(repeat, /class="audio-seraph-mode is-on" data-action="seraph-mode" data-mode="repeat-one"/);
  assert.match(repeat, /aria-pressed="true"[^>]*>Repeat one</);
  const once = renderSeraphPlayerPage({ track, trackSlug: "x", playMode: "play-once" });
  assert.match(once, /data-seraph-play-mode="play-once"/);
  assert.match(once, /class="audio-seraph-mode is-on" data-action="seraph-mode" data-mode="play-once"/);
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
