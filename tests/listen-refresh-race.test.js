import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  beginLiveAudioRefresh,
  settleLiveAudioRefresh,
  shouldKeepLiveAudioStallGuard
} from "../js/live-audio-refresh.js";

// Regression for the permanent "Loading programmes / Past recordings 0" card on
// the Listen page: navigation bumped the request token right after starting a
// refresh, so the answering refresh was discarded and never cleared loading.

test("superseded refresh that is the last one in flight clears loading", () => {
  const state = { liveAudioRequestToken: 0, liveAudioRequestsInFlight: 0, liveAudioLoading: false };
  const token = beginLiveAudioRefresh(state);
  assert.equal(state.liveAudioLoading, true);
  // navigate() then started the poller, which bumps the token to cancel.
  state.liveAudioRequestToken += 1;
  const settled = settleLiveAudioRefresh(state, token);
  assert.equal(settled.current, false);
  assert.equal(settled.lastInFlight, true);
  assert.equal(settled.clearLoading, true);
  assert.equal(state.liveAudioLoading, false, "loading must not stay true forever");
});

test("a superseded refresh keeps loading and the stall guard while a newer one runs", () => {
  const state = { liveAudioRequestToken: 0, liveAudioRequestsInFlight: 0, liveAudioLoading: false };
  const first = beginLiveAudioRefresh(state);
  const second = beginLiveAudioRefresh(state);
  const settled = settleLiveAudioRefresh(state, first);
  assert.equal(settled.current, false);
  assert.equal(settled.lastInFlight, false);
  assert.equal(settled.clearLoading, false);
  assert.equal(state.liveAudioLoading, true, "newer refresh still owns the loading state");
  assert.equal(shouldKeepLiveAudioStallGuard(settled), true);

  const finalSettle = settleLiveAudioRefresh(state, second);
  assert.equal(finalSettle.current, true);
  assert.equal(state.liveAudioLoading, false);
  assert.equal(state.liveAudioRequestsInFlight, 0);
  assert.equal(shouldKeepLiveAudioStallGuard(finalSettle), false);
});

test("in-flight count never goes negative after an unbalanced settle", () => {
  const state = { liveAudioRequestToken: 5, liveAudioRequestsInFlight: 0, liveAudioLoading: true };
  settleLiveAudioRefresh(state, 4);
  assert.equal(state.liveAudioRequestsInFlight, 0);
  assert.equal(state.liveAudioLoading, false);
});

test("entering Listen starts the poller before refreshing church audio", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf('if (view === "listen") {');
  const block = app.slice(start, app.indexOf("function stopLiveAudioTimer", start));
  const poller = block.indexOf("startLiveAudioRefresh();");
  const refresh = block.indexOf("refreshLiveAudioData()");
  assert.ok(poller > -1 && refresh > -1, "listen navigation must refresh and start the poller");
  assert.ok(poller < refresh, "poller must start before the refresh so it cannot cancel it");
});

test("refresh settles through the shared helper instead of clearing the stall guard blindly", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /beginLiveAudioRefresh\(state\)/);
  assert.match(app, /settleLiveAudioRefresh\(state, requestToken\)/);
  assert.match(app, /shouldKeepLiveAudioStallGuard\(settled\)/);
});
