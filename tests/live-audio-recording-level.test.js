import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  RECORDING_CLIP_DB,
  RECORDING_PEAK_TARGET_DB,
  isRecordingPeakHot,
  samplePeakDb,
  suggestRecordingGain
} from "../js/live-audio-webrtc.js";

function rms(values) {
  let energy = 0;
  for (const value of values) energy += value * value;
  return Math.sqrt(energy / values.length);
}

test("sample peak reports the true peak, not the RMS, so a pinning mix is visible", () => {
  // A quiet RMS signal that still peaks at full scale is exactly the case the
  // old RMS bar meter could not show.
  const clipped = new Float32Array(2048);
  clipped[100] = 1;
  clipped[900] = -1;
  const peak = samplePeakDb(clipped);
  assert.ok(peak !== null && peak > -0.01, "expected ~0 dBFS, got " + peak);
  const rmsDb = 20 * Math.log10(rms(clipped) || 1e-9);
  assert.ok(rmsDb < -30, "the RMS of this signal is quiet, got " + rmsDb);
  assert.ok(isRecordingPeakHot(peak));
});

test("sample peak is floored instead of returning negative infinity for silence", () => {
  const silent = new Float32Array(2048);
  const peak = samplePeakDb(silent);
  assert.equal(peak, -120);
  assert.equal(isRecordingPeakHot(peak), false);
});

test("sample peak halves for a 6 dB quieter buffer", () => {
  const loud = new Float32Array(2048).fill(0.5);
  const quiet = new Float32Array(2048).fill(0.25);
  assert.ok(Math.abs(samplePeakDb(loud) - (-6.02)) < 0.2);
  assert.ok(Math.abs(samplePeakDb(quiet) - (-12.04)) < 0.2);
});

test("hot detection trips at the clip ceiling and not before", () => {
  assert.equal(RECORDING_CLIP_DB, -1);
  assert.equal(isRecordingPeakHot(-1), true);
  assert.equal(isRecordingPeakHot(-1.01), false);
  assert.equal(isRecordingPeakHot(null), false);
  assert.equal(isRecordingPeakHot(undefined), false);
});

test("gain suggestion trims a hot input down toward the target peak", () => {
  const result = suggestRecordingGain({ peakDb: -3, gainDb: 0 });
  assert.equal(result.changed, true);
  assert.equal(result.reason, "reduce");
  assert.equal(result.gainDb, -9);
  assert.equal(RECORDING_PEAK_TARGET_DB, -12);
});

test("gain suggestion raises a quiet input toward the target peak", () => {
  const result = suggestRecordingGain({ peakDb: -22, gainDb: -6 });
  assert.equal(result.changed, true);
  assert.equal(result.reason, "raise");
  assert.equal(result.gainDb, 4);
});

test("gain suggestion keeps the current value inside the tolerance band", () => {
  assert.deepEqual(suggestRecordingGain({ peakDb: -12, gainDb: 0 }), { gainDb: 0, changed: false, reason: "ok" });
  assert.deepEqual(suggestRecordingGain({ peakDb: -9.5, gainDb: 0 }), { gainDb: 0, changed: false, reason: "ok" });
  assert.deepEqual(suggestRecordingGain({ peakDb: -14.5, gainDb: -3 }), { gainDb: -3, changed: false, reason: "ok" });
});

test("gain suggestion clamps to the mixer mic level range and says so", () => {
  const hot = suggestRecordingGain({ peakDb: 0, gainDb: -12 });
  assert.equal(hot.gainDb, -12);
  assert.equal(hot.changed, false);
  assert.equal(hot.reason, "capped");
  const quiet = suggestRecordingGain({ peakDb: -80, gainDb: 6 });
  assert.equal(quiet.gainDb, 6);
  assert.equal(quiet.changed, false);
  assert.equal(quiet.reason, "capped");
});

test("gain suggestion never trims on silence or junk input", () => {
  assert.equal(suggestRecordingGain({ peakDb: -120, gainDb: 2 }).reason, "silent");
  assert.equal(suggestRecordingGain({ peakDb: null, gainDb: 2 }).changed, false);
  assert.equal(suggestRecordingGain({ peakDb: Number.NaN, gainDb: 2 }).reason, "silent");
  assert.deepEqual(suggestRecordingGain({ peakDb: null, gainDb: 2 }), { gainDb: 2, changed: false, reason: "unknown" });
});

test("the recorder's peak tap is a measurement only and does not alter the chain", async () => {
  const source = await readFile(new URL("../js/live-audio-webrtc.js", import.meta.url), "utf8");
  // The tap must sit after mic level and output volume, which is what the
  // recorder captures, and must not be routed into the destination chain.
  assert.match(source, /volume\.connect\(analyser\);\s*\n\s*analyser\.connect\(destination\);/);
  assert.match(source, /volume\.connect\(peakAnalyser\);/);
  assert.equal((source.match(/peakAnalyser\.connect\(/g) || []).length, 0);
  assert.match(source, /recordingLevel\(\)/);
});

test("the admin recorder exposes the peak readout, clip warning and level fit", async () => {
  const admin = await readFile(new URL("../admin/js/live-audio-admin.js", import.meta.url), "utf8");
  assert.match(admin, /data-audio-peak/);
  assert.match(admin, /data-audio-clip-warning/);
  assert.match(admin, /audio-fit-level/);
  assert.match(admin, /suggestRecordingGain/);
  // The offline take still asks for the music capture profile and 192 kbps.
  assert.match(admin, /captureProfile: wantedProfile/);
  assert.match(admin, /audioBitsPerSecond: 192000/);
});
