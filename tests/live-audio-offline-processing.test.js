import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { AUDIO_CONTROL_SPECS, DEFAULT_AUDIO_SETTINGS, nextAutoVoiceTrim, nextNoiseGateState, voiceBandRmsDb } from "../js/live-audio-webrtc.js";

test("voice rms reads real float amplitude (0.1 sine is about -23 dBFS)", () => {
  const s = new Float32Array(2048);
  for (let i = 0; i < s.length; i += 1) s[i] = Math.sin(i * 0.3) * 0.1;
  const db = voiceBandRmsDb(s);
  assert.ok(db > -26 && db < -20, "got " + db);
});

test("auto level lifts quiet real speech and tames loud speech", () => {
  const s = new Float32Array(2048);
  for (let i = 0; i < s.length; i += 1) s[i] = Math.sin(i * 0.3) * 0.1;
  const db = voiceBandRmsDb(s);
  let trim = 0;
  for (let i = 0; i < 40; i += 1) trim = nextAutoVoiceTrim({ voiceRmsDb: db, trimDb: trim, enabled: true });
  assert.ok(trim > 0, "trim " + trim);
  const loud = new Float32Array(2048);
  for (let i = 0; i < loud.length; i += 1) loud[i] = Math.sin(i * 0.3) * 0.7;
  assert.ok(nextAutoVoiceTrim({ voiceRmsDb: voiceBandRmsDb(loud), trimDb: 0, enabled: true }) < 0);
});

test("noise gate closes on steady low noise and opens on speech", () => {
  let st = { floorDb: -45, open: true };
  for (let i = 0; i < 30; i += 1) st = nextNoiseGateState({ levelDb: -55, floorDb: st.floorDb, open: st.open, enabled: true });
  assert.equal(st.open, false);
  st = nextNoiseGateState({ levelDb: -25, floorDb: st.floorDb, open: st.open, enabled: true });
  assert.equal(st.open, true);
  assert.equal(nextNoiseGateState({ levelDb: -80, floorDb: -50, open: false, enabled: false }).open, true);
});

test("noise gate control exists and defaults off for live", () => {
  assert.ok(AUDIO_CONTROL_SPECS.some(s => s.key === "noiseGate"));
  assert.equal(DEFAULT_AUDIO_SETTINGS.noiseGate, 0);
});

test("offline path records the shared mic engine stream and UI is compact and honest", async () => {
  const admin = await readFile(new URL("../admin/js/live-audio-admin.js", import.meta.url), "utf8");
  assert.match(admin, /startLiveAudioRecording\(engine\.stream/);
  assert.match(admin, /autoVoiceLevel: 1, noiseGate: 1/);
  assert.match(admin, /cannot remove all noise/);
  assert.match(admin, /audio-offline-setup-button/);
  const css = await readFile(new URL("../admin/css/live-audio-admin.css", import.meta.url), "utf8");
  assert.match(css, /\.audio-offline-actions \.button \{ width: auto; min-height: 38px/);
});

test("recording quality: music capture, 192 kbps and final limiter also cover live broadcast recordings", async () => {
  const admin = await readFile(new URL("../admin/js/live-audio-admin.js", import.meta.url), "utf8");
  assert.match(admin, /startLiveAudioRecording\(engine\.stream, undefined, \{ audioBitsPerSecond: 192000 \}\)/);
  assert.match(admin, /captureProfile: wantedProfile/);
  assert.match(admin, /highQualityCapture: wantedProfile === "music"/);
  assert.doesNotMatch(admin, /forceEchoCancellation/);
  // live publisher recording: the recording profile is chosen before the mic
  // engine is built, not after, so the saved take is not left on the voice chain
  assert.match(admin, /await ensureMicEngine\(\{ record: Boolean\(recordBroadcast\) \}\)/);
  assert.match(admin, /startLiveAudioRecording\(mic\.stream, undefined, \{\n\s+audioBitsPerSecond: 192000,\n\s+onSegment/);
  assert.match(admin, /data-capture-profile/);
  assert.doesNotMatch(admin, /createLiveAudioMicEngine\(\{[^}]*highQualityCapture: true/);
  const web = await readFile(new URL("../js/live-audio-webrtc.js", import.meta.url), "utf8");
  assert.match(web, /opts\.highQualityCapture === true/);
  assert.match(web, /if \(finalLimiter\)/);
});

test("music capture keeps instruments: no browser echo cancellation or speech suppression, stereo full band", async () => {
  const { getMicAudioConstraints } = await import("../js/live-audio-webrtc.js");
  const music = getMicAudioConstraints("music");
  assert.equal(music.echoCancellation, false);
  assert.equal(music.noiseSuppression, false);
  assert.equal(music.autoGainControl, false);
  assert.deepEqual(music.channelCount, { ideal: 2 });
  assert.deepEqual(music.sampleRate, { ideal: 48000 });
  const voice = getMicAudioConstraints("voice");
  assert.equal(voice.echoCancellation, true);
  assert.equal(voice.noiseSuppression, true);
  assert.equal(voice.channelCount, 1);
});

test("music capture dynamics are gentler than the voice mixer but an explicit mixer change still wins", async () => {
  const { resolveCaptureSettings, DEFAULT_AUDIO_SETTINGS, MUSIC_CAPTURE_SETTINGS } = await import("../js/live-audio-webrtc.js");
  const resolved = resolveCaptureSettings("music", DEFAULT_AUDIO_SETTINGS);
  assert.equal(resolved.threshold, MUSIC_CAPTURE_SETTINGS.threshold);
  assert.equal(resolved.ratio, 2);
  assert.equal(resolved.attack, 20);
  assert.ok(resolved.ratio < DEFAULT_AUDIO_SETTINGS.ratio);
  assert.ok(resolved.attack > DEFAULT_AUDIO_SETTINGS.attack);
  // speech tools that pump and chop instruments never run in music capture
  assert.equal(resolved.autoVoiceLevel, 0);
  assert.equal(resolved.noiseGate, 0);
  // explicit operator settings are preserved
  const custom = resolveCaptureSettings("music", Object.assign({}, DEFAULT_AUDIO_SETTINGS, { threshold: -24, autoVoiceLevel: 1, noiseGate: 1 }));
  assert.equal(custom.threshold, -24);
  assert.equal(custom.autoVoiceLevel, 0);
  assert.equal(custom.noiseGate, 0);
  // the live talker chain is untouched
  assert.deepEqual(resolveCaptureSettings("voice", DEFAULT_AUDIO_SETTINGS), Object.assign({}, DEFAULT_AUDIO_SETTINGS));
});

test("recorder bitrate defaults to 192 kbps and honours explicit values", async () => {
  const { startLiveAudioRecording } = await import("../js/live-audio-recording.js");
  const seen = [];
  class R { constructor(s, o) { seen.push(o.audioBitsPerSecond); this.state = "inactive"; } addEventListener() {} start() {} static isTypeSupported() { return true; } }
  const stream = { getAudioTracks: () => [{}] };
  startLiveAudioRecording(stream, R, {});
  startLiveAudioRecording(stream, R, { audioBitsPerSecond: 128000 });
  startLiveAudioRecording(stream, R, { audioBitsPerSecond: 99999999 });
  startLiveAudioRecording(stream, R, { audioBitsPerSecond: 40000 });
  assert.deepEqual(seen, [192000, 128000, 192000, 192000]);
});
