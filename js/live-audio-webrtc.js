import { connectLiveAudioChannel, createLiveAudioId, makeAudioPeerConnection } from "./live-audio-realtime.js";

export const AUDIO_EQ_BANDS = Object.freeze([40, 60, 90, 125, 180, 250, 355, 500, 710, 1000, 1400, 2000, 2800, 4000, 5600, 8000]);

// Every adjustable audio control. Each one drives a real Web Audio node in the
// microphone chain (see createLiveAudioMicEngine). Keep keys in sync with the engine.
export const AUDIO_CONTROL_SPECS = Object.freeze([
  ...AUDIO_EQ_BANDS.map(freq => Object.freeze({
    key: "eq" + freq,
    label: freq >= 1000 ? (freq / 1000) + "kHz" : freq + "Hz",
    group: "eq", min: -12, max: 12, step: 1, unit: " dB", default: 0
  })),
  { key: "bass", label: "Bass shelf", group: "tone", min: -12, max: 12, step: 1, unit: " dB", default: 0 },
  { key: "mid", label: "Mid boost", group: "tone", min: -12, max: 12, step: 1, unit: " dB", default: 0 },
  { key: "midFreq", label: "Mid frequency", group: "tone", min: 200, max: 5000, step: 50, unit: " Hz", default: 1100 },
  { key: "midQ", label: "Mid width (Q)", group: "tone", min: 0.3, max: 4, step: 0.05, unit: "", default: 0.85 },
  { key: "treble", label: "Treble shelf", group: "tone", min: -12, max: 12, step: 1, unit: " dB", default: 0 },
  { key: "highpass", label: "Low cut", group: "tone", min: 20, max: 300, step: 5, unit: " Hz", default: 75 },
  { key: "balance", label: "Balance (L/R)", group: "output", min: -1, max: 1, step: 0.05, unit: "", default: 0 },
  { key: "pitch", label: "Pitch", group: "output", min: -4, max: 4, step: 1, unit: " st", default: 0 },
  { key: "gain", label: "Mic level", group: "output", min: -12, max: 6, step: 1, unit: " dB", default: 0 },
  { key: "volume", label: "Output volume", group: "output", min: 0, max: 100, step: 1, unit: "%", default: 100 },
  { key: "threshold", label: "Compressor threshold", group: "dynamics", min: -60, max: 0, step: 1, unit: " dB", default: -18 },
  { key: "autoVoiceLevel", label: "Auto voice level", group: "dynamics", min: 0, max: 1, step: 1, unit: "", default: 0 },
  { key: "noiseGate", label: "Background noise reduction", group: "dynamics", min: 0, max: 1, step: 1, unit: "", default: 0 },
  { key: "limiterThreshold", label: "Limiter ceiling", group: "dynamics", min: -24, max: 0, step: 1, unit: " dB", default: -2 },
  { key: "limiterRelease", label: "Limiter release", group: "dynamics", min: 10, max: 500, step: 5, unit: " ms", default: 100 },
  { key: "ratio", label: "Compressor ratio", group: "dynamics", min: 1, max: 20, step: 1, unit: ":1", default: 3 },
  { key: "knee", label: "Compressor knee", group: "dynamics", min: 0, max: 40, step: 1, unit: " dB", default: 12 },
  { key: "attack", label: "Attack", group: "dynamics", min: 0, max: 100, step: 1, unit: " ms", default: 4 },
  { key: "release", label: "Release", group: "dynamics", min: 20, max: 1000, step: 10, unit: " ms", default: 160 }
]);

// Voice-aware automatic level adjustment. Measures voice-band energy around
// 400-3400 Hz (the range that carries speech intelligibility) and nudges the
// automatic trim toward a consistent target so quiet speech stays audible and
// sudden loud speech does not clip. Returns the next trim in dB, unchanged
// when not enough speech is present or the target is already reached.
export const AUTO_VOICE_LEVEL_TARGET_DB = -18;
export const AUTO_VOICE_LEVEL_MAX_TRIM_DB = 12;
export function nextAutoVoiceTrim({ voiceRmsDb, trimDb, enabled }) {
  const trim = Number.isFinite(Number(trimDb)) ? Number(trimDb) : 0;
  if (!enabled || voiceRmsDb == null || !Number.isFinite(Number(voiceRmsDb))) return trim;
  const error = AUTO_VOICE_LEVEL_TARGET_DB - Number(voiceRmsDb);
  if (Math.abs(error) < 1) return trim;
  const step = Math.max(-1, Math.min(1, error * 0.25));
  return Math.max(-AUTO_VOICE_LEVEL_MAX_TRIM_DB, Math.min(AUTO_VOICE_LEVEL_MAX_TRIM_DB, trim + step));
}

// RMS in dBFS of a Float32 time-domain buffer (-1..1). In the mic engine this is
// fed from a 300-3400 Hz band-pass tap so only the speech band is measured.
// (Earlier versions divided by 128 as if samples were bytes, which read ~40 dB
// too quiet and pinned the trim at its maximum, so auto level never worked.)
export function voiceBandRmsDb(samples) {
  if (!samples || !samples.length) return null;
  let energy = 0;
  for (let index = 0; index < samples.length; index += 1) energy += samples[index] * samples[index];
  const rms = Math.sqrt(energy / samples.length);
  if (!(rms > 0)) return null;
  return 20 * Math.log10(rms);
}

// Peak metering for recordings. The studio bar is an RMS percentage read from an
// 8-bit analyser, so it cannot show how close the input sits to digital
// clipping: a take that is already clipping still shows roughly 70% on the bar,
// because a squared-off wave has a high average level but no headroom left.
// Clipping happens at the microphone input and again at the last gain stage, and
// nothing after capture can undo a squared-off voice or instrument, so recording
// paths read true peak in dBFS and warn while it is happening.
export const RECORDING_CLIP_DB = -1;
export const RECORDING_PEAK_TARGET_DB = -12;
export const RECORDING_LEVEL_TOLERANCE_DB = 3;
export const RECORDING_LEVEL_FLOOR_DB = -120;
export const RECORDING_SILENT_DB = -100;
export function samplePeakDb(samples) {
  if (!samples || !samples.length) return null;
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] < 0 ? -samples[index] : samples[index];
    if (value > peak) peak = value;
  }
  if (!(peak > 0)) return RECORDING_LEVEL_FLOOR_DB;
  return Math.max(RECORDING_LEVEL_FLOOR_DB, 20 * Math.log10(peak));
}
export function isRecordingPeakHot(peakDb) {
  if (peakDb === null || peakDb === undefined || peakDb === "") return false;
  const peak = Number(peakDb);
  if (!Number.isFinite(peak)) return false;
  return peak >= RECORDING_CLIP_DB;
}
// One-time static level fit, used instead of a running auto gain. Measured in
// the v1.17.44 A/B pass: a single trim reached the target level with 0.0 dB of
// gain movement, where a running auto gain hit the same level but moved gain by
// 3.4 dB standard deviation, which is audible pumping on sustained music. The
// suggestion is clamped to the same Mic level range the mixer exposes, so the
// operator still owns the number and can undo it.
export function suggestRecordingGain({ peakDb, gainDb, min = -12, max = 6 }) {
  const current = Number.isFinite(Number(gainDb)) ? Math.round(Number(gainDb)) : 0;
  if (peakDb === null || peakDb === undefined || peakDb === "") {
    return { gainDb: current, changed: false, reason: "unknown" };
  }
  const peak = Number(peakDb);
  if (!Number.isFinite(peak) || peak <= RECORDING_SILENT_DB) {
    return { gainDb: current, changed: false, reason: "silent" };
  }
  const delta = RECORDING_PEAK_TARGET_DB - peak;
  if (Math.abs(delta) <= RECORDING_LEVEL_TOLERANCE_DB) {
    return { gainDb: current, changed: false, reason: "ok" };
  }
  const next = Math.max(min, Math.min(max, Math.round(current + delta)));
  if (next === current) return { gainDb: current, changed: false, reason: "capped" };
  return { gainDb: next, changed: true, reason: delta < 0 ? "reduce" : "raise" };
}

// Noise gate (soft expander). Tracks a slow noise floor and only opens when the
// voice band rises clearly above it. Closed state attenuates, never mutes, so
// it reduces steady background noise between words but cannot remove noise
// that is happening while someone speaks.
export const NOISE_GATE_ATTENUATION_DB = -14;
export const NOISE_GATE_OPEN_MARGIN_DB = 9;
export const NOISE_GATE_MIN_FLOOR_DB = -62;
export const NOISE_GATE_MAX_FLOOR_DB = -42;
export function nextNoiseGateState({ levelDb, floorDb, open, enabled }) {
  const floor0 = Number.isFinite(Number(floorDb)) ? Number(floorDb) : NOISE_GATE_MAX_FLOOR_DB;
  if (!enabled) return { floorDb: floor0, open: true };
  const level = levelDb == null || !Number.isFinite(Number(levelDb)) ? -120 : Number(levelDb);
  let floor = floor0;
  // Floor falls quickly to quieter levels and creeps up slowly, so speech does
  // not drag it upward.
  floor = level < floor ? floor + (level - floor) * 0.3 : floor + (level - floor) * 0.01;
  floor = Math.max(NOISE_GATE_MIN_FLOOR_DB, Math.min(NOISE_GATE_MAX_FLOOR_DB, floor));
  const openAt = floor + NOISE_GATE_OPEN_MARGIN_DB;
  const closeAt = floor + NOISE_GATE_OPEN_MARGIN_DB - 4;
  const nextOpen = open ? level > closeAt : level > openAt;
  return { floorDb: floor, open: nextOpen };
}

export const DEFAULT_AUDIO_SETTINGS = Object.freeze(
  Object.fromEntries(AUDIO_CONTROL_SPECS.map(spec => [spec.key, spec.default]))
);

// Capture profiles decide what the browser does to the raw microphone signal
// before the mixer. "voice" is the live broadcast default: browser echo
// cancellation and noise suppression, mono, tuned for one talker. "music" is
// for recordings where a speaker, choir or instruments share the room:
// echo cancellation subtracts sustained tones the browser treats as echo and
// speech noise suppression pumps and splatters instruments, which is what makes
// a voice + instrument mix sound joined and muffled, so both are off and the
// full band is kept, in stereo when the device offers it.
export const CAPTURE_PROFILES = Object.freeze(["voice", "music"]);
export function getMicAudioConstraints(profile) {
  if (profile === "music") {
    return {
      autoGainControl: false,
      echoCancellation: false,
      noiseSuppression: false,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 }
    };
  }
  return {
    autoGainControl: false,
    echoCancellation: true,
    noiseSuppression: true,
    channelCount: 1
  };
}

// Music capture runs gentler dynamics by default so the compressor stops
// ironing every voice and instrument to the same loudness. These values only
// replace controls the operator has not touched; an explicit mixer change still
// wins. Auto voice level and the noise gate stay off in music mode whatever the
// voice mixer says, because they pump and chop sustained instrument sound.
export const MUSIC_CAPTURE_SETTINGS = Object.freeze({
  highpass: 45,
  threshold: -12,
  ratio: 2,
  knee: 6,
  attack: 20,
  release: 300,
  limiterThreshold: -2,
  limiterRelease: 120
});
export function resolveCaptureSettings(profile, settings) {
  const requested = Object.assign({}, DEFAULT_AUDIO_SETTINGS, settings || {});
  if (profile !== "music") return requested;
  const resolved = Object.assign({}, requested);
  Object.keys(MUSIC_CAPTURE_SETTINGS).forEach(key => {
    if (Number(requested[key]) === Number(DEFAULT_AUDIO_SETTINGS[key])) resolved[key] = MUSIC_CAPTURE_SETTINGS[key];
  });
  resolved.autoVoiceLevel = 0;
  resolved.noiseGate = 0;
  return resolved;
}

// Live listener stream encoding. The mesh used to cap every listener at
// 64 kbps mono no matter what was captured, which is fine for one talker but
// thins cymbals, strings and overlapping voices: a choir or a band arriving as
// 64 kbps mono is exactly the "joined and muffled" sound operators reported
// even when the saved recording was clean. Music broadcasts now carry stereo
// Opus at 128 kbps and voice broadcasts stay mono at 64 kbps, and both are
// written into the SDP so the browser actually sends it (without the fmtp
// parameters Chrome negotiates mono and ignores the raised bitrate).
export const LIVE_AUDIO_STREAM_ENCODING = Object.freeze({
  music: Object.freeze({ stereo: true, maxBitrate: 128000, maxAverageBitrate: 128000 }),
  voice: Object.freeze({ stereo: false, maxBitrate: 64000, maxAverageBitrate: 64000 })
});

export function getLiveAudioStreamEncoding(profile) {
  return profile === "music" ? LIVE_AUDIO_STREAM_ENCODING.music : LIVE_AUDIO_STREAM_ENCODING.voice;
}

// Rewrites the Opus fmtp line of an SDP so stereo, FEC and the bitrate ceiling
// are explicit. Stereo audio over Opus needs both rtpmap channel count 2 and
// stereo=1/sprop-stereo=1; in-band FEC keeps brief packet loss from becoming a
// click, and disabling DTX stops short instrument tails being dropped to zero
// between notes. Anything that is not an Opus SDP (or a test double) is
// returned untouched, so a munging failure can never break a join.
export function tuneOpusSdp(sdp, options) {
  if (typeof sdp !== "string" || !sdp) return sdp;
  const opts = options || {};
  const stereo = opts.stereo === true;
  const maxAverageBitrate = Number(opts.maxAverageBitrate);
  const opus = sdp.match(/a=rtpmap:(\d+) opus\/48000\/\d/i);
  if (!opus) return sdp;
  const payload = opus[1];
  // Stereo needs the rtpmap channel count raised to 2; a mono profile keeps
  // whatever the browser already wrote, because rewriting it changes nothing
  // and some browsers reject an unfamiliar /1 spelling.
  let next = stereo
    ? sdp.replace(
      new RegExp("a=rtpmap:" + payload + " opus/48000/\\d", "i"),
      "a=rtpmap:" + payload + " opus/48000/2"
    )
    : sdp;
  const fmtpRegex = new RegExp("a=fmtp:" + payload + " ([^\\r\\n]*)");
  const existing = next.match(fmtpRegex);
  const params = new Map();
  if (existing) {
    String(existing[1] || "").split(";").forEach(part => {
      const equals = part.indexOf("=");
      const key = (equals === -1 ? part : part.slice(0, equals)).trim();
      if (!key) return;
      params.set(key, equals === -1 ? "" : part.slice(equals + 1).trim());
    });
  }
  params.set("stereo", stereo ? "1" : "0");
  params.set("sprop-stereo", stereo ? "1" : "0");
  params.set("useinbandfec", "1");
  params.set("usedtx", "0");
  if (Number.isFinite(maxAverageBitrate) && maxAverageBitrate >= 6000) {
    params.set("maxaveragebitrate", String(Math.round(Math.min(510000, maxAverageBitrate))));
  }
  const line = "a=fmtp:" + payload + " " + Array.from(params, ([key, value]) => (value ? key + "=" + value : key)).join(";");
  if (existing) return next.replace(fmtpRegex, line);
  return next.replace(/(a=rtpmap:\d+ opus\/48000\/\d[^\r\n]*\r?\n)/i, "$1" + line + "\r\n");
}

export const AUDIO_PRESETS = Object.freeze({
  flat: { label: "Flat (default)", values: {} },
  voice: { label: "Clear voice", values: { highpass: 90, eq250: -3, eq500: -2, eq2000: 3, eq4000: 4, mid: 2, midFreq: 2800 } },
  choir: { label: "Warm choir", values: { bass: 3, eq125: 2, eq250: 1, eq4000: -2, eq8000: -3, treble: -1 } },
  bass: { label: "Bass boost", values: { bass: 8, eq60: 5, eq90: 4, eq125: 2, highpass: 40 } },
  bright: { label: "Bright", values: { treble: 5, eq4000: 3, eq5600: 2, eq8000: 4 } }
});

// The mesh can technically create up to 50 outbound peer connections; this is the
// production default, but real-device CPU, bandwidth, and network limits vary.
export const LIVE_AUDIO_MESH_LISTENER_LIMIT = 50;
export const DEFAULT_LIVE_AUDIO_MESH_LISTENER_LIMIT = 50;

export function getLiveAudioMeshListenerLimit(requestedLimit) {
  const requested = Number(requestedLimit);
  if (!requested || !Number.isFinite(requested)) return DEFAULT_LIVE_AUDIO_MESH_LISTENER_LIMIT;
  return Math.max(1, Math.min(LIVE_AUDIO_MESH_LISTENER_LIMIT, Math.floor(requested)));
}

export function getLiveAudioReconnectDelay(attempt) {
  const count = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(3000, 250 * Math.pow(2, count));
}

export function getLiveAudioPublisherAggregateStatus(peerStates, signalingStatus) {
  if (signalingStatus && signalingStatus !== "connected") {
    return signalingStatus === "disconnected" ? "disconnected" : "reconnecting";
  }
  if (peerStates.some(state => state === "connected")) return "connected";
  if (peerStates.some(state => state === "disconnected" || state === "failed")) return "reconnecting";
  return "connecting";
}

export function getLiveAudioListenerStatus(connectionState, playbackStatus) {
  if (playbackStatus === "blocked") return "tap-to-play";
  if (connectionState !== "connected") return "connecting";
  return playbackStatus === "playing" ? "live" : "connected";
}
export function createLiveAudioIceCandidateQueue(peer) {
  let remoteDescriptionReady = Boolean(peer && peer.remoteDescription);
  const pendingCandidates = [];

  const flushPendingCandidates = async () => {
    if (!remoteDescriptionReady) return;
    const candidates = pendingCandidates.splice(0);
    for (const candidate of candidates) {
      try {
        await peer.addIceCandidate(candidate);
      } catch (error) {
        // An obsolete or incompatible candidate should not block the remaining route candidates.
      }
    }
  };

  return {
    async setRemoteDescription(description) {
      await peer.setRemoteDescription(description);
      remoteDescriptionReady = true;
      await flushPendingCandidates();
    },
    beginRemoteDescription() {
      remoteDescriptionReady = false;
    },
    async restoreRemoteDescription() {
      remoteDescriptionReady = Boolean(peer && peer.remoteDescription);
      await flushPendingCandidates();
    },
    async addRemoteCandidate(candidate) {
      if (!candidate) return;
      if (!remoteDescriptionReady) {
        pendingCandidates.push(candidate);
        return;
      }
      await peer.addIceCandidate(candidate);
    }
  };
}

function serializeIceCandidate(candidate) {
  return candidate && typeof candidate.toJSON === "function"
    ? candidate.toJSON()
    : candidate;
}

function clamp(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : 0;
}

const NETWORK_QUALITY_LABELS = Object.freeze({
  1: "Very poor",
  2: "Poor",
  3: "Good",
  4: "Better",
  5: "Excellent"
});

export function classifyLiveAudioNetworkQuality(metrics) {
  const values = metrics || {};
  const metric = key => values[key] === null || values[key] === undefined
    ? NaN
    : Number(values[key]);
  const loss = metric("lossPercent");
  const jitter = metric("jitterMs");
  const rtt = metric("rttMs");
  const bitrate = metric("availableOutgoingBitrate");
  const known = [
    Number.isFinite(loss),
    Number.isFinite(jitter),
    Number.isFinite(rtt),
    Number.isFinite(bitrate)
  ].some(Boolean);
  if (!known) return { level: 0, label: "Checking" };

  let level = 5;
  if ((Number.isFinite(loss) && loss > 10) ||
      (Number.isFinite(jitter) && jitter > 180) ||
      (Number.isFinite(rtt) && rtt > 700) ||
      (Number.isFinite(bitrate) && bitrate > 0 && bitrate < 48000)) {
    level = 1;
  } else if ((Number.isFinite(loss) && loss > 5) ||
      (Number.isFinite(jitter) && jitter > 100) ||
      (Number.isFinite(rtt) && rtt > 450) ||
      (Number.isFinite(bitrate) && bitrate > 0 && bitrate < 64000)) {
    level = 2;
  } else if ((Number.isFinite(loss) && loss > 2) ||
      (Number.isFinite(jitter) && jitter > 50) ||
      (Number.isFinite(rtt) && rtt > 280) ||
      (Number.isFinite(bitrate) && bitrate > 0 && bitrate < 96000)) {
    level = 3;
  } else if ((Number.isFinite(loss) && loss > 1) ||
      (Number.isFinite(jitter) && jitter > 25) ||
      (Number.isFinite(rtt) && rtt > 160) ||
      (Number.isFinite(bitrate) && bitrate > 0 && bitrate < 160000)) {
    level = 4;
  }
  return { level, label: NETWORK_QUALITY_LABELS[level] };
}

export function readLiveAudioPeerStats(report) {
  const stats = report && typeof report.values === "function"
    ? Array.from(report.values())
    : Array.isArray(report) ? report : [];
  const transport = stats.find(item => item && item.type === "transport" && item.selectedCandidatePairId);
  const selectedPair = transport
    ? stats.find(item => item && item.id === transport.selectedCandidatePairId)
    : stats.find(item => item && item.type === "candidate-pair" &&
      (item.selected === true || (item.nominated === true && item.state === "succeeded")));
  const remoteAudio = stats.find(item => item && item.type === "remote-inbound-rtp" &&
    (item.kind === "audio" || item.mediaType === "audio"));
  const localCandidate = selectedPair && stats.find(item => item && item.id === selectedPair.localCandidateId);
  const remoteCandidate = selectedPair && stats.find(item => item && item.id === selectedPair.remoteCandidateId);
  const fractionLost = remoteAudio ? Number(remoteAudio.fractionLost) : NaN;
  const packetLoss = Number.isFinite(fractionLost)
    ? Math.max(0, fractionLost * 100)
    : NaN;
  const jitter = remoteAudio ? Number(remoteAudio.jitter) : NaN;
  const remoteRtt = remoteAudio ? Number(remoteAudio.roundTripTime) : NaN;
  const pairRtt = selectedPair ? Number(selectedPair.currentRoundTripTime) : NaN;
  const outgoingBitrate = selectedPair ? Number(selectedPair.availableOutgoingBitrate) : NaN;
  const quality = classifyLiveAudioNetworkQuality({
    lossPercent: packetLoss,
    jitterMs: Number.isFinite(jitter) ? jitter * 1000 : NaN,
    rttMs: Number.isFinite(remoteRtt) ? remoteRtt * 1000 : Number.isFinite(pairRtt) ? pairRtt * 1000 : NaN,
    availableOutgoingBitrate: outgoingBitrate
  });
  const candidateTypes = [localCandidate && localCandidate.candidateType, remoteCandidate && remoteCandidate.candidateType];
  const route = candidateTypes.includes("relay") ? "Relay" : selectedPair ? "Direct" : "—";
  return {
    ...quality,
    lossPercent: Number.isFinite(packetLoss) ? packetLoss : null,
    jitterMs: Number.isFinite(jitter) ? jitter * 1000 : null,
    rttMs: Number.isFinite(remoteRtt) ? remoteRtt * 1000 : Number.isFinite(pairRtt) ? pairRtt * 1000 : null,
    route
  };
}

export async function createLiveAudioMicEngine(options) {
  const opts = options || {};
  const captureProfile = opts.captureProfile === "music" ? "music" : "voice";
  // Music capture is the full-quality path used by both the live stream and
  // recordings: steady clock, 48 kHz, full band, and a final peak limiter after
  // the auto level. Voice capture keeps the lower-latency interactive defaults.
  const highQualityCapture = opts.highQualityCapture === true || captureProfile === "music";
  if (!globalThis.navigator || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("This browser does not support microphone access.");
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw new Error("Microphone broadcasting requires the secure HTTPS website.");
  }

  let rawStream;
  try {
    const audioConstraints = getMicAudioConstraints(captureProfile);
    if (opts.deviceId) audioConstraints.deviceId = { exact: opts.deviceId };
    rawStream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints
    });
  } catch (error) {
    const overconstrained = error && (error.name === "OverconstrainedError" || error.name === "ConstraintNotSatisfiedError");
    if (overconstrained) {
      // Retry without the optional stereo / 48 kHz asks, then without the
      // device, keeping the part that matters: the browser's speech DSP stays
      // off in music mode so instruments are not eaten.
      const relaxed = getMicAudioConstraints(captureProfile);
      delete relaxed.channelCount;
      delete relaxed.sampleRate;
      if (opts.deviceId) relaxed.deviceId = { exact: opts.deviceId };
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: relaxed });
      } catch (secondError) {
        if (captureProfile !== "music") throw secondError;
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } else {
      throw new Error(error && error.name === "NotAllowedError"
        ? "Microphone permission was denied. Allow microphone access in your browser settings."
        : (error && error.message) || "The microphone could not be started.");
    }
  }

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    rawStream.getTracks().forEach(track => track.stop());
    throw new Error("This browser does not support live audio processing.");
  }

  // Report honestly what the browser/phone actually applied.
  const noiseInfo = (() => {
    try {
      const track = rawStream.getAudioTracks()[0];
      const applied = track && track.getSettings ? track.getSettings() : {};
      const supported = navigator.mediaDevices.getSupportedConstraints ? navigator.mediaDevices.getSupportedConstraints() : {};
      return {
        browserSuppression: applied.noiseSuppression === true,
        browserSuppressionKnown: typeof applied.noiseSuppression === "boolean",
        browserSuppressionSupported: supported.noiseSuppression === true,
        echoCancellation: applied.echoCancellation === true
      };
    } catch (error) {
      return { browserSuppression: false, browserSuppressionKnown: false, browserSuppressionSupported: false, echoCancellation: false };
    }
  })();

  let context;
  if (highQualityCapture) {
    try { context = new AudioContextClass({ latencyHint: "playback", sampleRate: 48000 }); } catch (error) { context = null; }
  }
  if (!context) context = new AudioContextClass({ latencyHint: "interactive" });
  try {
    if (context.state === "suspended") await context.resume();
    const source = context.createMediaStreamSource(rawStream);
    const highPass = context.createBiquadFilter();
    highPass.type = "highpass";
    highPass.Q.value = 0.7;
    const bass = context.createBiquadFilter();
    bass.type = "lowshelf";
    bass.frequency.value = 160;
    const eqBands = AUDIO_EQ_BANDS.map(freq => {
      const band = context.createBiquadFilter();
      band.type = "peaking";
      band.frequency.value = freq;
      band.Q.value = 1.1;
      band.gain.value = 0;
      return band;
    });
    const mid = context.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1100;
    mid.Q.value = 0.85;
    const treble = context.createBiquadFilter();
    treble.type = "highshelf";
    treble.frequency.value = 5200;
    const balance = typeof context.createStereoPanner === "function" ? context.createStereoPanner() : null;
    const compressor = context.createDynamicsCompressor();
    // Safety limiter: a high-ratio compressor with a fast attack that caps
    // peaks at the ceiling so a sudden loud voice or shout never clips.
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.1;
    // Automatic trim applied after the limiter so the voice-aware level
    // control can lift quiet speech without defeating the ceiling.
    const autoTrim = context.createGain();
    // Offline-only final limiter: the auto trim can lift up to +12 dB after
    // the first limiter, so catch those peaks before the recorder to avoid clipping.
    let finalLimiter = null;
    if (highQualityCapture) {
      finalLimiter = context.createDynamicsCompressor();
      finalLimiter.threshold.value = -3;
      finalLimiter.knee.value = 0;
      finalLimiter.ratio.value = 20;
      finalLimiter.attack.value = 0.002;
      finalLimiter.release.value = 0.12;
    }
    let pitchNode = null;
    let pitchAvailable = false;

    // The pitch shifter is mono-only and resamples the stream, so it is only in
    // the talker chain. Recordings keep the stereo/full-band path intact.
    if (captureProfile === "voice" && context.audioWorklet && typeof AudioWorkletNode === "function") {
      try {
        await context.audioWorklet.addModule(new URL("./worklets/live-audio-pitch.js", import.meta.url));
        pitchNode = new AudioWorkletNode(context, "live-audio-pitch", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          processorOptions: { numberOfChannels: 1 }
        });
        pitchAvailable = true;
      } catch (error) {
        pitchNode = null;
      }
    }

    const gain = context.createGain();
    const volume = context.createGain();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    const destination = context.createMediaStreamDestination();
    // Speech-band tap (300-3400 Hz) used to measure voice level for auto level.
    const voiceHigh = context.createBiquadFilter();
    voiceHigh.type = "highpass"; voiceHigh.frequency.value = 300; voiceHigh.Q.value = 0.7;
    const voiceLow = context.createBiquadFilter();
    voiceLow.type = "lowpass"; voiceLow.frequency.value = 3400; voiceLow.Q.value = 0.7;
    const voiceAnalyser = context.createAnalyser();
    voiceAnalyser.fftSize = 1024;
    voiceAnalyser.smoothingTimeConstant = 0;
    // Noise gate gain sits right after the low cut; a parallel tap measures it.
    const gate = context.createGain();
    // Recording peak tap: float samples of the exact signal that reaches the
    // recorder (after mic level and output volume), held for a couple of seconds
    // so the operator can read a transient they missed. Display and warning only.
    const peakAnalyser = context.createAnalyser();
    peakAnalyser.fftSize = 2048;
    peakAnalyser.smoothingTimeConstant = 0;
    const peakSamples = new Float32Array(peakAnalyser.fftSize);
    let peakHoldDb = RECORDING_LEVEL_FLOOR_DB;
    let peakHoldAt = 0;

    // Serial chain: source -> low cut -> bass -> 16 EQ bands -> mid -> treble -> balance -> compressor -> limiter -> auto trim -> pitch -> mic level -> volume -> analyser -> broadcast.
    const serial = [source, highPass, gate, bass, ...eqBands, mid, treble, balance, compressor, limiter, autoTrim];
    for (let index = 0; index < serial.length - 1; index += 1) {
      if (serial[index] && serial[index + 1]) serial[index].connect(serial[index + 1]);
    }
    if (finalLimiter) { autoTrim.connect(finalLimiter); serial.push(finalLimiter); }
    const last = serial[serial.length - 1];
    if (pitchNode) {
      last.connect(pitchNode);
      pitchNode.connect(gain);
    } else {
      last.connect(gain);
    }
    gain.connect(volume);
    volume.connect(analyser);
    analyser.connect(destination);
    // Recording peak tap: reads the signal after mic level and output volume,
    // which is what the recorder captures. It is a measurement tap only.
    volume.connect(peakAnalyser);
    // Measurement taps (not in the audio path): voice band after the chain, and
    // the pre-gate signal for the noise gate.
    autoTrim.connect(voiceHigh); voiceHigh.connect(voiceLow); voiceLow.connect(voiceAnalyser);
    const gateTap = context.createBiquadFilter();
    gateTap.type = "highpass"; gateTap.frequency.value = 300;
    const gateAnalyser = context.createAnalyser();
    gateAnalyser.fftSize = 1024; gateAnalyser.smoothingTimeConstant = 0;
    source.connect(gateTap); gateTap.connect(gateAnalyser);

    const nodes = { gate, highPass, bass, eqBands, mid, treble, balance, compressor, limiter, autoTrim, gain, volume, pitchNode };
    let autoTrimDb = 0;
    let autoVoiceEnabled = false;
    const autoSamples = new Float32Array(voiceAnalyser.fftSize);
    const gateSamples = new Float32Array(gateAnalyser.fftSize);
    let gateEnabled = false;
    let gateState = { floorDb: NOISE_GATE_MAX_FLOOR_DB, open: true };
    let gateTimer = null;
    const runNoiseGate = () => {
      if (!gateEnabled || context.state === "closed") return;
      try {
        gateAnalyser.getFloatTimeDomainData(gateSamples);
        const wasOpen = gateState.open;
        gateState = nextNoiseGateState({ levelDb: voiceBandRmsDb(gateSamples), floorDb: gateState.floorDb, open: gateState.open, enabled: true });
        if (gateState.open !== wasOpen) {
          const target = gateState.open ? 1 : Math.pow(10, NOISE_GATE_ATTENUATION_DB / 20);
          nodes.gate.gain.setTargetAtTime(target, context.currentTime, gateState.open ? 0.02 : 0.2);
        }
      } catch (error) { /* the gate never breaks the mic chain */ }
    };
    const syncNoiseGate = () => {
      const shouldRun = gateEnabled && context.state !== "closed";
      if (shouldRun && !gateTimer) gateTimer = setInterval(runNoiseGate, 60);
      if (!shouldRun && gateTimer) { clearInterval(gateTimer); gateTimer = null; }
      if (!shouldRun) { gateState = { floorDb: NOISE_GATE_MAX_FLOOR_DB, open: true }; nodes.gate.gain.setTargetAtTime(1, context.currentTime, 0.05); }
    };
    let autoTimer = null;
    const runAutoVoiceLevel = () => {
      if (!autoVoiceEnabled || context.state === "closed") return;
      try {
        voiceAnalyser.getFloatTimeDomainData(autoSamples);
        let silent = true;
        for (let index = 0; index < autoSamples.length; index += 1) {
          if (Math.abs(autoSamples[index]) > 0.002) { silent = false; break; }
        }
        // Only adapt while someone is actually speaking; silence must not
        // pump the gain up and down.
        if (silent) return;
        const db = voiceBandRmsDb(autoSamples);
        const next = nextAutoVoiceTrim({ voiceRmsDb: db, trimDb: autoTrimDb, enabled: true });
        if (next !== autoTrimDb) {
          autoTrimDb = next;
          nodes.autoTrim.gain.setTargetAtTime(Math.pow(10, autoTrimDb / 20), context.currentTime, 0.2);
        }
      } catch (error) { /* automatic level never breaks the mic chain */ }
    };
    const syncAutoVoice = () => {
      const shouldRun = autoVoiceEnabled && context.state !== "closed";
      if (shouldRun && !autoTimer) autoTimer = setInterval(runAutoVoiceLevel, 300);
      if (!shouldRun && autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    };
    let lastSettings = resolveCaptureSettings(captureProfile, opts.settings);
    const setSettings = values => {
      const settings = resolveCaptureSettings(captureProfile, values);
      lastSettings = settings;
      const now = context.currentTime;
      const ramp = (param, value) => param.setTargetAtTime(value, now, 0.025);
      ramp(nodes.highPass.frequency, clamp(settings.highpass, 20, 300));
      ramp(nodes.bass.gain, clamp(settings.bass, -12, 12));
      ramp(nodes.mid.gain, clamp(settings.mid, -12, 12));
      ramp(nodes.mid.frequency, clamp(settings.midFreq, 200, 5000));
      ramp(nodes.mid.Q, clamp(settings.midQ, 0.3, 4));
      ramp(nodes.treble.gain, clamp(settings.treble, -12, 12));
      nodes.eqBands.forEach((band, index) => {
        ramp(band.gain, clamp(settings["eq" + AUDIO_EQ_BANDS[index]], -12, 12));
      });
      if (nodes.balance) ramp(nodes.balance.pan, clamp(settings.balance, -1, 1));
      ramp(nodes.compressor.threshold, clamp(settings.threshold, -60, 0));
      ramp(nodes.compressor.knee, clamp(settings.knee, 0, 40));
      ramp(nodes.compressor.ratio, clamp(settings.ratio, 1, 20));
      ramp(nodes.compressor.attack, clamp(settings.attack, 0, 100) / 1000);
      ramp(nodes.compressor.release, clamp(settings.release, 20, 1000) / 1000);
      ramp(nodes.limiter.threshold, clamp(settings.limiterThreshold, -24, 0));
      ramp(nodes.limiter.release, clamp(settings.limiterRelease, 10, 500) / 1000);
      const wantGate = clamp(settings.noiseGate, 0, 1) >= 1;
      if (wantGate !== gateEnabled) { gateEnabled = wantGate; syncNoiseGate(); }
      const wantAuto = clamp(settings.autoVoiceLevel, 0, 1) >= 1;
      if (wantAuto !== autoVoiceEnabled) { autoVoiceEnabled = wantAuto; syncAutoVoice(); }
      if (!autoVoiceEnabled && autoTrimDb !== 0) {
        autoTrimDb = 0;
        nodes.autoTrim.gain.setTargetAtTime(1, now, 0.05);
      }
      ramp(nodes.gain.gain, Math.pow(10, clamp(settings.gain, -12, 6) / 20));
      ramp(nodes.volume.gain, clamp(settings.volume, 0, 100) / 100);
      if (nodes.pitchNode) nodes.pitchNode.port.postMessage({ semitones: clamp(settings.pitch, -4, 4) });
    };
    setSettings(opts.settings || DEFAULT_AUDIO_SETTINGS);

    return {
      stream: destination.stream,
      rawStream,
      analyser,
      context,
      captureProfile,
      pitchAvailable,
      noiseInfo,
      setSettings,
      getSettings() { return Object.assign({}, lastSettings); },
      waveform(buffer) {
        const samples = buffer || new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(samples);
        return samples;
      },
      level() {
        const samples = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (let index = 0; index < samples.length; index += 1) {
          const centered = (samples[index] - 128) / 128;
          energy += centered * centered;
        }
        return Math.min(100, Math.round(Math.sqrt(energy / samples.length) * 260));
      },
      // True peak of the recorded signal in dBFS, with a short peak hold. The
      // percentage bar above is an average and cannot show clipping, so the
      // recording screens read this instead.
      recordingLevel() {
        try {
          peakAnalyser.getFloatTimeDomainData(peakSamples);
        } catch (error) {
          return { peakDb: null, holdDb: null, clipped: false };
        }
        const peakDb = samplePeakDb(peakSamples);
        const now = Date.now();
        if (peakDb == null) return { peakDb: null, holdDb: null, clipped: false };
        if (peakDb > peakHoldDb || now - peakHoldAt > 2500) {
          peakHoldDb = peakDb;
          peakHoldAt = now;
        }
        return { peakDb, holdDb: peakHoldDb, clipped: isRecordingPeakHot(peakDb) };
      },
      async stop() {
        if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
        if (gateTimer) { clearInterval(gateTimer); gateTimer = null; }
        rawStream.getTracks().forEach(track => track.stop());
        destination.stream.getTracks().forEach(track => track.stop());
        if (context.state !== "closed") await context.close().catch(() => {});
      }
    };
  } catch (error) {
    rawStream.getTracks().forEach(track => track.stop());
    if (context.state !== "closed") await context.close().catch(() => {});
    throw error;
  }
}

function descriptionToJson(description) {
  return description && typeof description.toJSON === "function"
    ? description.toJSON()
    : { type: description.type, sdp: description.sdp };
}

export async function startLiveAudioPublisher(options) {
  const opts = options || {};
  if (!opts.programId || !opts.sessionId || !opts.stream) throw new Error("The broadcast is missing its programme or microphone.");
  const localClientId = "host-" + opts.sessionId;
  const peers = new Map();
  const peerIceQueues = new Map();
  const pendingPeerConnections = new Map();
  const pendingRemoteCandidates = new Map();
  const peerDisconnectTimers = new Map();
  const peerRecoveryTimers = new Map();
  const peerRecoveryAttempts = new Map();
  let channel = null;
  let closed = false;
  let statsTimer = null;
  let statsPolling = false;
  let handleSignal = null;
  let signalingStatus = "connected";
  let lastPublisherStatus = "connecting";
  const createPeerConnection = opts.createPeerConnection || makeAudioPeerConnection;
  const streamEncoding = getLiveAudioStreamEncoding(opts.captureProfile);
  const streamBitrate = streamEncoding.maxBitrate;
  const reportPublisherStatus = () => {
    const status = getLiveAudioPublisherAggregateStatus(
      Array.from(peers.values(), peer => peer.connectionState), signalingStatus);
    if (status !== lastPublisherStatus) {
      lastPublisherStatus = status;
      if (opts.onStatus) opts.onStatus(status);
    }
  };
  channel = await (opts.connectChannel || connectLiveAudioChannel)(opts.programId, opts.sessionId, {
    onStatus: status => {
      signalingStatus = status;
      reportPublisherStatus();
    },
    onSignal: message => { if (handleSignal) void handleSignal(message); }
  });

  const clearPeerTimer = (timers, clientId) => {
    const timer = timers.get(clientId);
    if (timer !== undefined) globalThis.clearTimeout(timer);
    timers.delete(clientId);
  };

  const closePeer = clientId => {
    const pending = pendingPeerConnections.get(clientId);
    if (pending) {
      pending.cancelled = true;
      pendingPeerConnections.delete(clientId);
    }
    pendingRemoteCandidates.delete(clientId);
    const peer = peers.get(clientId);
    if (!peer) return;
    clearPeerTimer(peerDisconnectTimers, clientId);
    clearPeerTimer(peerRecoveryTimers, clientId);
    peerRecoveryAttempts.delete(clientId);
    peers.delete(clientId);
    peerIceQueues.delete(clientId);
    peer.onconnectionstatechange = null;
    peer.onicecandidate = null;
    peer.close();
    if (opts.onListenerCount) opts.onListenerCount(peers.size);
    reportPublisherStatus();
  };

  const schedulePeerRecovery = (clientId, peer, delayMs) => {
    if (closed || peers.get(clientId) !== peer || peerRecoveryTimers.has(clientId)) return;
    const timer = globalThis.setTimeout(async () => {
      peerRecoveryTimers.delete(clientId);
      if (closed || peers.get(clientId) !== peer || peer.connectionState === "connected") return;
      if (!channel.connected) {
        schedulePeerRecovery(clientId, peer, 1000);
        return;
      }
      const attempts = peerRecoveryAttempts.get(clientId) || 0;
      if (peer.signalingState !== "stable") {
        if (peer.signalingState === "have-local-offer") {
          try { await peer.setLocalDescription({ type: "rollback" }); } catch (error) {}
        } else {
          schedulePeerRecovery(clientId, peer, Math.min(5000, 500 * Math.pow(2, attempts)));
          return;
        }
      }

      const iceQueue = peerIceQueues.get(clientId);
      if (!iceQueue) return;
      peerRecoveryAttempts.set(clientId, attempts + 1);
      // Per-peer recovery stays silent on the global status so one
      // slow-joining listener cannot flip the whole broadcast to
      // "reconnecting" while other listeners are still connected.
      iceQueue.beginRemoteDescription();
      if (!channel.send({ type: "restart-start", sessionId: opts.sessionId, from: localClientId, to: clientId })) {
        await iceQueue.restoreRemoteDescription();
        schedulePeerRecovery(clientId, peer, 1500);
        return;
      }
      try {
        const offer = await peer.createOffer({ iceRestart: true });
        await peer.setLocalDescription(offer);
        if (!channel.send({
          type: "restart-offer",
          sessionId: opts.sessionId,
          from: localClientId,
          to: clientId,
          description: descriptionToJson(peer.localDescription)
        })) {
          throw new Error("The live audio signaling channel is reconnecting.");
        }
        schedulePeerRecovery(clientId, peer, Math.min(5000, 500 * Math.pow(2, attempts + 1)));
      } catch (error) {
        await iceQueue.restoreRemoteDescription();
        channel.send({ type: "restart-cancel", sessionId: opts.sessionId, from: localClientId, to: clientId });
        if (peer.signalingState === "have-local-offer") {
          try { await peer.setLocalDescription({ type: "rollback" }); } catch (rollbackError) {}
        }
        schedulePeerRecovery(clientId, peer, Math.min(5000, 500 * Math.pow(2, attempts + 1)));
      }
    }, Math.max(0, Number(delayMs) || 0));
    peerRecoveryTimers.set(clientId, timer);
  };

  const reportNetworkStats = async () => {
    if (closed || statsPolling || !opts.onNetworkStatus) return;
    statsPolling = true;
    try {
      const samples = await Promise.all(Array.from(peers.entries()).map(async ([clientId, peer]) => {
        if (peer.connectionState !== "connected" || typeof peer.getStats !== "function") return null;
        try {
          return { clientId, ...readLiveAudioPeerStats(await peer.getStats()) };
        } catch (error) {
          return null;
        }
      }));
      if (closed) return;
      const connected = samples.filter(Boolean);
      const measured = connected.filter(sample => sample.level > 0);
      if (!measured.length) {
        opts.onNetworkStatus({
          level: 0,
          label: connected.length ? "Checking" : peers.size ? "Reconnecting" : "Waiting for listeners",
          connectedListeners: connected.length,
          listenerCount: peers.size,
          weakListeners: 0,
          route: "—"
        });
        return;
      }
      const level = Math.round(measured.reduce((sum, sample) => sum + sample.level, 0) / measured.length);
      const routes = new Set(measured.map(sample => sample.route).filter(route => route !== "—"));
      opts.onNetworkStatus({
        level,
        label: NETWORK_QUALITY_LABELS[level],
        connectedListeners: connected.length,
        listenerCount: peers.size,
        weakListeners: measured.filter(sample => sample.level <= 2).length,
        route: routes.size > 1 ? "Mixed" : routes.values().next().value || "—"
      });
    } finally {
      statsPolling = false;
    }
  };

  handleSignal = async message => {
    if (!message || message.sessionId !== opts.sessionId) return;
    if (message.type === "leave" && message.to === localClientId) {
      closePeer(message.from);
      return;
    }
    if (message.type === "candidate" && message.to === localClientId) {
      const iceQueue = peerIceQueues.get(message.from);
      if (iceQueue && message.candidate) {
        void iceQueue.addRemoteCandidate(message.candidate).catch(() => {});
      } else if (pendingPeerConnections.has(message.from) && message.candidate) {
        const candidates = pendingRemoteCandidates.get(message.from) || [];
        candidates.push(message.candidate);
        pendingRemoteCandidates.set(message.from, candidates);
      }
      return;
    }
    if (message.type === "restart-answer" && message.to === localClientId) {
      const peer = peers.get(message.from);
      const iceQueue = peerIceQueues.get(message.from);
      if (peer && iceQueue && peer.signalingState === "have-local-offer") {
        try {
          await iceQueue.setRemoteDescription(message.description);
        } catch (error) {
          schedulePeerRecovery(message.from, peer, 0);
        }
      }
      return;
    }
    if (message.type !== "offer" || message.to !== localClientId ||
        peers.has(message.from) || pendingPeerConnections.has(message.from)) return;
    const limit = getLiveAudioMeshListenerLimit(opts.maxListeners);
    if (peers.size + pendingPeerConnections.size >= limit) {
      channel.send({ type: "full", sessionId: opts.sessionId, from: localClientId, to: message.from });
      return;
    }
    const pending = { cancelled: false };
    pendingPeerConnections.set(message.from, pending);
    try {
      const peer = await createPeerConnection({
        programId: opts.programId,
        sessionId: opts.sessionId
      });
      if (closed || pending.cancelled) {
        peer.close();
        return;
      }
      pendingPeerConnections.delete(message.from);
      const iceQueue = createLiveAudioIceCandidateQueue(peer);
      peers.set(message.from, peer);
      peerIceQueues.set(message.from, iceQueue);
      const queuedCandidates = pendingRemoteCandidates.get(message.from) || [];
      pendingRemoteCandidates.delete(message.from);
      queuedCandidates.forEach(candidate => {
        void iceQueue.addRemoteCandidate(candidate).catch(() => {});
      });
      opts.stream.getAudioTracks().forEach(track => {
        const sender = peer.addTrack(track, opts.stream);
        if (sender && typeof sender.setParameters === "function") {
          try {
            const parameters = sender.getParameters ? sender.getParameters() : {};
            const next = parameters || {};
            next.encodings = Array.isArray(next.encodings) && next.encodings.length
              ? next.encodings.map(encoding => ({ ...encoding, maxBitrate: streamBitrate }))
              : [{ maxBitrate: streamBitrate }];
            const result = sender.setParameters(next);
            if (result && typeof result.catch === "function") result.catch(() => {});
          } catch (error) {}
        }
      });
      peer.onicecandidate = event => {
        if (!event.candidate) return;
        channel.send({
          type: "candidate",
          sessionId: opts.sessionId,
          from: localClientId,
          to: message.from,
          candidate: serializeIceCandidate(event.candidate)
        });
      };
      peer.onconnectionstatechange = () => {
        if (peers.get(message.from) !== peer) return;
        if (peer.connectionState === "connected") {
          clearPeerTimer(peerDisconnectTimers, message.from);
          clearPeerTimer(peerRecoveryTimers, message.from);
          peerRecoveryAttempts.delete(message.from);
          void reportNetworkStats();
        } else if (peer.connectionState === "disconnected" || peer.connectionState === "failed") {
          clearPeerTimer(peerDisconnectTimers, message.from);
          schedulePeerRecovery(message.from, peer, Math.min(500, 500 * Math.pow(2, peerRecoveryAttempts.get(message.from) || 0)));
        } else if (peer.connectionState === "closed") {
          closePeer(message.from);
        }
        reportPublisherStatus();
        if (opts.onListenerCount) opts.onListenerCount(peers.size);
      };
      await iceQueue.setRemoteDescription(message.description);
      const answer = await peer.createAnswer();
      try {
        if (answer && typeof answer.sdp === "string") {
          answer.sdp = tuneOpusSdp(answer.sdp, {
            stereo: streamEncoding.stereo,
            maxAverageBitrate: streamEncoding.maxAverageBitrate
          });
        }
      } catch (error) {}
      await peer.setLocalDescription(answer);
      channel.send({
        type: "answer",
        sessionId: opts.sessionId,
        from: localClientId,
        to: message.from,
        description: descriptionToJson(peer.localDescription)
      });
      if (opts.onListenerCount) opts.onListenerCount(peers.size);
      void reportNetworkStats();
    } catch (error) {
      pendingPeerConnections.delete(message.from);
      pendingRemoteCandidates.delete(message.from);
      closePeer(message.from);
      if (!closed && !pending.cancelled) {
        channel.send({ type: "failed", sessionId: opts.sessionId, from: localClientId, to: message.from });
      }
    }
  };

  statsTimer = globalThis.setInterval(() => { void reportNetworkStats(); }, 5000);
  void reportNetworkStats();

  return {
    get listenerCount() { return peers.size; },
    async stop() {
      if (closed) return;
      closed = true;
      if (statsTimer !== null) globalThis.clearInterval(statsTimer);
      statsTimer = null;
      channel.send({ type: "ended", sessionId: opts.sessionId, from: localClientId });
      pendingPeerConnections.forEach(pending => { pending.cancelled = true; });
      pendingPeerConnections.clear();
      Array.from(peers.keys()).forEach(closePeer);
      channel.close();
      if (opts.onStatus) opts.onStatus("disconnected");
    }
  };
}

export async function startLiveAudioListener(options) {
  const opts = options || {};
  if (!opts.programId || !opts.sessionId || !opts.audioElement) throw new Error("This broadcast is missing its live player.");
  const connectChannel = opts.connectChannel || connectLiveAudioChannel;
  const createPeerConnection = opts.createPeerConnection || makeAudioPeerConnection;
  let clientId = createLiveAudioId();
  let peer = null;
  let channel = null;
  let iceQueue = null;
  let remoteAudioTrack = null;
  let remoteTrackUnmuteHandler = null;
  let remoteTrackMuteHandler = null;
  let playRemoteAudioTrack = null;
  let earlyRemoteCandidates = [];
  let closed = false;
  let peerGeneration = 0;
  let startingPeer = false;
  let reconnectTimer = null;
  let handshakeTimer = null;
  let startupTimer = null;
  let reconnectAttempts = 0;
  let hasConnected = false;
  let audioPlaybackStatus = "connecting";
  let resolveConnected;
  let rejectConnected;
  const connected = new Promise((resolve, reject) => {
    resolveConnected = resolve;
    rejectConnected = reject;
  });

  const clearTimer = key => {
    if (key === "reconnect" && reconnectTimer !== null) globalThis.clearTimeout(reconnectTimer);
    if (key === "handshake" && handshakeTimer !== null) globalThis.clearTimeout(handshakeTimer);
    if (key === "startup" && startupTimer !== null) globalThis.clearTimeout(startupTimer);
    if (key === "reconnect") reconnectTimer = null;
    if (key === "handshake") handshakeTimer = null;
    if (key === "startup") startupTimer = null;
  };

  const clearRemoteTrackHandlers = () => {
    if (remoteAudioTrack && remoteTrackUnmuteHandler) {
      if (typeof remoteAudioTrack.removeEventListener === "function") {
        remoteAudioTrack.removeEventListener("unmute", remoteTrackUnmuteHandler);
      }
    }
    if (remoteAudioTrack && remoteTrackMuteHandler) {
      if (typeof remoteAudioTrack.removeEventListener === "function") {
        remoteAudioTrack.removeEventListener("mute", remoteTrackMuteHandler);
      }
    }
    remoteAudioTrack = null;
    remoteTrackUnmuteHandler = null;
    remoteTrackMuteHandler = null;
    playRemoteAudioTrack = null;
  };

  const finishConnected = () => {
    if (hasConnected) return;
    hasConnected = true;
    clearTimer("startup");
    resolveConnected(true);
  };

  const failInitialConnection = error => {
    if (hasConnected) return;
    hasConnected = true;
    clearTimer("startup");
    rejectConnected(error);
  };

  const scheduleReconnect = delayMs => {
    if (closed || reconnectTimer !== null) return;
    if (opts.onStatus) opts.onStatus("reconnecting");
    const delay = Number.isFinite(Number(delayMs))
      ? Math.max(0, Number(delayMs))
      : getLiveAudioReconnectDelay(reconnectAttempts);
    reconnectAttempts = Math.min(reconnectAttempts + 1, 8);
    reconnectTimer = globalThis.setTimeout(() => {
      reconnectTimer = null;
      void startPeer(true);
    }, delay);
  };

  let handleSignal = null;
  channel = await connectChannel(opts.programId, opts.sessionId, {
    onStatus: status => {
      if (opts.onStatus) opts.onStatus(status);
      if (status === "connected" && peer &&
          (peer.connectionState === "failed" || peer.connectionState === "disconnected")) {
        scheduleReconnect(0);
      }
    },
    onSignal: message => { if (handleSignal) void handleSignal(message); }
  });

  const startPeer = async retry => {
    if (closed || startingPeer) return;
    startingPeer = true;
    audioPlaybackStatus = "connecting";
    clearTimer("handshake");
    const previousClientId = clientId;
    if (retry) {
      if (peer) {
        clearRemoteTrackHandlers();
        channel.send({ type: "leave", sessionId: opts.sessionId, from: previousClientId, to: "host-" + opts.sessionId });
        peer.onconnectionstatechange = null;
        peer.onicecandidate = null;
        peer.ontrack = null;
        peer.close();
      }
      peer = null;
      iceQueue = null;
      earlyRemoteCandidates = [];
      clientId = createLiveAudioId();
    }
    const attemptClientId = clientId;
    const generation = ++peerGeneration;
    try {
      if (!channel.connected) throw new Error("The live audio signaling channel is reconnecting.");
      const nextPeer = await createPeerConnection({
        programId: opts.programId,
        sessionId: opts.sessionId
      });
      if (closed || generation !== peerGeneration) {
        nextPeer.close();
        return;
      }
      peer = nextPeer;
      iceQueue = createLiveAudioIceCandidateQueue(nextPeer);
      earlyRemoteCandidates.splice(0).forEach(candidate => {
        void iceQueue.addRemoteCandidate(candidate).catch(() => {});
      });
      const earlyLocalCandidates = [];
      let offerSent = false;
      const sendCandidate = candidate => channel.send({
        type: "candidate",
        sessionId: opts.sessionId,
        from: attemptClientId,
        to: "host-" + opts.sessionId,
        candidate: serializeIceCandidate(candidate)
      });
      nextPeer.onicecandidate = event => {
        if (!event.candidate) return;
        if (offerSent) sendCandidate(event.candidate);
        else earlyLocalCandidates.push(event.candidate);
      };
      nextPeer.ontrack = event => {
        clearRemoteTrackHandlers();
        const stream = event.streams && event.streams[0]
          ? event.streams[0]
          : new MediaStream([event.track]);
        remoteAudioTrack = event.track || null;
        const attachStream = () => {
          if (typeof opts.onStream === "function") return opts.onStream(stream) !== false;
          opts.audioElement.srcObject = stream;
          return true;
        };
        playRemoteAudioTrack = () => {
          if (closed || peer !== nextPeer || !attachStream()) return;
          try {
            Promise.resolve(opts.audioElement.play()).then(() => {
              if (closed || peer !== nextPeer) return;
              audioPlaybackStatus = remoteAudioTrack && remoteAudioTrack.muted
                ? "connecting"
                : "playing";
              if (opts.onStatus) opts.onStatus(getLiveAudioListenerStatus(nextPeer.connectionState, audioPlaybackStatus));
            }, () => {
              if (closed || peer !== nextPeer) return;
              audioPlaybackStatus = "blocked";
              if (opts.onStatus) opts.onStatus(getLiveAudioListenerStatus(nextPeer.connectionState, audioPlaybackStatus));
            });
          } catch (error) {
            audioPlaybackStatus = "blocked";
            if (opts.onStatus) opts.onStatus(getLiveAudioListenerStatus(nextPeer.connectionState, audioPlaybackStatus));
          }
        };
        if (remoteAudioTrack && typeof remoteAudioTrack.addEventListener === "function") {
          remoteTrackUnmuteHandler = () => {
            if (playRemoteAudioTrack) playRemoteAudioTrack();
          };
          remoteTrackMuteHandler = () => {
            if (closed || peer !== nextPeer || opts.audioElement.srcObject !== stream) return;
            audioPlaybackStatus = "connecting";
            if (opts.onStatus) opts.onStatus(getLiveAudioListenerStatus(nextPeer.connectionState, audioPlaybackStatus));
          };
          remoteAudioTrack.addEventListener("unmute", remoteTrackUnmuteHandler);
          remoteAudioTrack.addEventListener("mute", remoteTrackMuteHandler);
        }
        playRemoteAudioTrack();
      };
      nextPeer.onconnectionstatechange = () => {
        if (peer !== nextPeer) return;
        if (nextPeer.connectionState === "connected") {
          clearTimer("reconnect");
          clearTimer("handshake");
          reconnectAttempts = 0;
          finishConnected();
          if (opts.onStatus) opts.onStatus(getLiveAudioListenerStatus(nextPeer.connectionState, audioPlaybackStatus));
          if (playRemoteAudioTrack) playRemoteAudioTrack();
        } else if (nextPeer.connectionState === "disconnected") {
          scheduleReconnect();
        } else if (nextPeer.connectionState === "failed") {
          scheduleReconnect();
        }
      };
      nextPeer.addTransceiver("audio", { direction: "recvonly" });
      const offer = await nextPeer.createOffer();
      try {
        if (offer && typeof offer.sdp === "string") {
          // Receive side: advertise stereo Opus and in-band FEC so a music
          // broadcast is decoded as the stereo 128 kbps it is sent as instead
          // of being folded down to mono, and short losses are concealed.
          offer.sdp = tuneOpusSdp(offer.sdp, {
            stereo: true,
            maxAverageBitrate: LIVE_AUDIO_STREAM_ENCODING.music.maxAverageBitrate
          });
        }
      } catch (error) {}
      await nextPeer.setLocalDescription(offer);
      if (!channel.send({
        type: "offer",
        sessionId: opts.sessionId,
        from: attemptClientId,
        to: "host-" + opts.sessionId,
        description: descriptionToJson(nextPeer.localDescription)
      })) {
        throw new Error("The live audio signaling channel is reconnecting.");
      }
      offerSent = true;
      earlyLocalCandidates.splice(0).forEach(sendCandidate);
      handshakeTimer = globalThis.setTimeout(() => {
        if (peer === nextPeer && nextPeer.connectionState !== "connected") scheduleReconnect(0);
      }, 16000);
    } catch (error) {
      if (peer && clientId === attemptClientId) {
        clearRemoteTrackHandlers();
        peer.onconnectionstatechange = null;
        peer.onicecandidate = null;
        peer.ontrack = null;
        peer.close();
        peer = null;
        iceQueue = null;
      }
      scheduleReconnect();
    } finally {
      startingPeer = false;
    }
  };

  handleSignal = async message => {
    if (!message || message.sessionId !== opts.sessionId) return;
    if (message.type === "ended") {
      if (opts.onStatus) opts.onStatus("ended");
      return;
    }
    if (message.to !== clientId) return;
    if (message.type === "candidate") {
      if (message.candidate) {
        if (iceQueue) void iceQueue.addRemoteCandidate(message.candidate).catch(() => {});
        else earlyRemoteCandidates.push(message.candidate);
      }
      return;
    }
    if (message.type === "full") {
      failInitialConnection(new Error("The broadcast has reached its listener limit. Please try again later."));
      return;
    }
    if (message.type === "failed") {
      scheduleReconnect();
      return;
    }
    if (message.type === "restart-start" && peer && iceQueue &&
        message.from === "host-" + opts.sessionId) {
      iceQueue.beginRemoteDescription();
      return;
    }
    if (message.type === "restart-cancel" && peer && iceQueue &&
        message.from === "host-" + opts.sessionId) {
      await iceQueue.restoreRemoteDescription();
      return;
    }
    if (message.type === "restart-offer" && peer && iceQueue &&
        message.from === "host-" + opts.sessionId) {
      try {
        if (peer.signalingState !== "stable") return;
        await iceQueue.setRemoteDescription(message.description);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        channel.send({
          type: "restart-answer",
          sessionId: opts.sessionId,
          from: clientId,
          to: "host-" + opts.sessionId,
          description: descriptionToJson(peer.localDescription)
        });
      } catch (error) {
        scheduleReconnect();
      }
      return;
    }
    if (message.type === "answer" && peer && iceQueue && peer.signalingState === "have-local-offer") {
      try {
        await iceQueue.setRemoteDescription(message.description);
        clearTimer("handshake");
        reconnectAttempts = 0;
        finishConnected();
      } catch (error) {
        scheduleReconnect();
      }
    }
  };

  try {
    startupTimer = globalThis.setTimeout(() => {
      failInitialConnection(new Error("Live audio could not reconnect. Check your internet connection and try again."));
    }, 60000);
    await startPeer(false);
    await connected;
  } catch (error) {
    closed = true;
    clearTimer("reconnect");
    clearTimer("handshake");
    clearTimer("startup");
    clearRemoteTrackHandlers();
    if (peer) {
      peer.onconnectionstatechange = null;
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.close();
    }
    channel.close();
    throw error;
  }

  return {
    get clientId() { return clientId; },
    async stop() {
      if (closed) return;
      closed = true;
      clearTimer("reconnect");
      clearTimer("handshake");
      clearTimer("startup");
      clearRemoteTrackHandlers();
      channel.send({ type: "leave", sessionId: opts.sessionId, from: clientId, to: "host-" + opts.sessionId });
      if (peer) {
        peer.onconnectionstatechange = null;
        peer.onicecandidate = null;
        peer.ontrack = null;
        peer.close();
      }
      channel.close();
      opts.audioElement.pause();
      opts.audioElement.srcObject = null;
      if (opts.onStatus) opts.onStatus("disconnected");
    }
  };
}
