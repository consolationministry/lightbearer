// Request lifecycle for the Listen page's church audio refresh.
//
// The Listen page used to hang on "Loading programmes" for good. Entering the
// view started a refresh, then started the poller, and starting the poller
// bumped liveAudioRequestToken to cancel whatever was in flight. The refresh
// that had just been fired was therefore "superseded" before it answered: its
// data (and the loading flag) were thrown away, its finally block also cleared
// the 35s stall guard, and nothing else ever cleared the flag. Result: zero
// past recordings and a loading card that never went away.
//
// These helpers keep a count of refreshes that are actually running, so a
// superseded refresh that is the last one in flight still settles the UI.

export function beginLiveAudioRefresh(state) {
  const token = (state.liveAudioRequestToken || 0) + 1;
  state.liveAudioRequestToken = token;
  state.liveAudioRequestsInFlight = (state.liveAudioRequestsInFlight || 0) + 1;
  state.liveAudioLoading = true;
  return token;
}

export function settleLiveAudioRefresh(state, token) {
  state.liveAudioRequestsInFlight = Math.max(0, (state.liveAudioRequestsInFlight || 1) - 1);
  const current = token === state.liveAudioRequestToken;
  const lastInFlight = state.liveAudioRequestsInFlight === 0;
  // A superseded refresh still owns the UI when no newer refresh is running
  // (navigation bumps the token without starting a replacement request).
  const clearLoading = current || lastInFlight;
  if (clearLoading) state.liveAudioLoading = false;
  return { current, lastInFlight, clearLoading };
}

// The stall guard must survive a superseded refresh while a newer one is still
// running; clearing it early is what removed the app's only way out.
export function shouldKeepLiveAudioStallGuard(settled) {
  return !!(settled && !settled.lastInFlight);
}
