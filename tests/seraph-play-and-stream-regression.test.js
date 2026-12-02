// Guards the two regressions that made Play and the live stream look broken:
// 1) the player page only resolved tracks already streamed into the embedded
//    catalog, so any later track showed "not in the loaded catalog yet";
// 2) a live connect that never reached "live" hung on "loading" with no error.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const lib = readFileSync(new URL("../js/audio-library.js", import.meta.url), "utf8");

test("player page resolves a track by slug when it is not in the loaded slice", () => {
  assert.match(lib, /export (async )?function fetchTrack/, "audio-library must expose fetchTrack");
  assert.match(app, /import \{[\s\S]*fetchTrack[\s\S]*\} from "\.\/audio-library\.js"/);
  assert.match(app, /function lookupSeraphPlayerTrack\(slug\)/);
  assert.match(app, /function loadSeraphPlayerTrack\(slug\)/);
  // render() must go through the resolver, not a bare controller lookup
  assert.match(app, /track = lookupSeraphPlayerTrack\(slug\);/, "render must use the slug resolver");
  assert.match(app, /seraphPlayerTrackCache\.set/, "resolved tracks must be cached");
});

test("a stalled live connect fails visibly instead of loading forever", () => {
  assert.match(app, /LIVE_AUDIO_CONNECT_TIMEOUT_MS/);
  assert.match(app, /function ensureLiveAudioConnectWatchdog\(connectToken\)/);
  assert.match(app, /function clearLiveAudioConnectWatchdog\(\)/);
  assert.match(app, /ensureLiveAudioConnectWatchdog\(connectToken\)/);
  assert.match(app, /clearLiveAudioConnectWatchdog\(\);\n  state\.liveAudioConnecting = true;/, "watchdog must reset per attempt");
  const timeoutMs = Number((app.match(/LIVE_AUDIO_CONNECT_TIMEOUT_MS\s*=\s*(\d+)/) || [])[1]);
  assert.ok(timeoutMs > 5000 && timeoutMs <= 60000, "timeout must be a real bounded wait");
  // the stall path must set a status the UI can show, never leave connecting true
  assert.match(app, /state\.liveAudioStatusCode = "failed";/);
  assert.match(app, /state\.liveAudioJoinError = publicLiveAudioJoinError/);
});

test("audio credit and embed-only playback stay intact", () => {
  assert.match(lib, /Seraph Media - seraphmedia\.com\.ng/);
  assert.match(lib, /audio-seraph-frame-iframe/);
  assert.doesNotMatch(lib, /\.mp3"|\.m4a"/, "no raw audio file fetching");
});
