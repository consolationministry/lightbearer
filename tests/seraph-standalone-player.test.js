import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");

function standaloneBody() {
  const start = source.indexOf("function setupStandaloneSeraphPlayer()");
  assert.ok(start > 0, "standalone player setup should exist");
  const end = source.indexOf("(function bootStandalonePlayer", start);
  assert.ok(end > start, "standalone player setup should end before boot");
  return source.slice(start, end);
}

test("standalone player mounts the Seraph frame into its page slot", () => {
  const body = standaloneBody();
  const open = body.slice(body.indexOf("const open ="), body.indexOf("const close ="));
  // audio.html has no app router, so open() must mount the embed itself or the
  // stage shows an empty dark box with nothing playing.
  assert.match(open, /mountSeraphFrame\(\s*box\.querySelector\("\[data-seraph-frame-slot\]"\)\s*\)/);
  // The slot must exist in the rendered page before it is mounted.
  assert.ok(open.indexOf("renderSeraphPlayerPage") < open.indexOf("mountSeraphFrame"));
});

test("standalone player parks the frame when the player closes", () => {
  const body = standaloneBody();
  const close = body.slice(body.indexOf("const close ="));
  assert.match(close, /parkSeraphFrame\(\)/);
});

const html = readFileSync(new URL("../audio.html", import.meta.url), "utf8");
const playerCss = readFileSync(new URL("../css/audio-player.css", import.meta.url), "utf8");

test("standalone page carries the body state the player styles hang off", () => {
  const body = standaloneBody();
  assert.match(body, /classList\.add\("audio-player-open", "audio-seraph-page-mode"\)/);
  assert.match(body, /classList\.remove\("audio-player-open", "audio-seraph-page-mode"\)/);
});

test("audio.html stylesheet can size the persistent Seraph host", () => {
  // audio.html loads audio-player.css only; live-audio.css (where the host lives
  // in the app) is never loaded there, so the geometry has to exist here too.
  assert.match(html, /href="\.\/css\/audio-player\.css"/);
  assert.doesNotMatch(html, /href="\.\/css\/live-audio\.css"/);
  assert.match(playerCss, /\.seraph-frame-host\s*\{[^}]*position:\s*fixed/);
  assert.match(playerCss, /\.seraph-frame-host\.is-parked\s*\{/);
  assert.match(playerCss, /\.seraph-frame-host iframe\.audio-seraph-frame-iframe\s*\{[^}]*width:\s*100%/);
  assert.match(playerCss, /\.audio-seraph-page \.audio-seraph-frame-slot\s*\{[^}]*height:\s*100%/);
});
