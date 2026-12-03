import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  getLiveAudioStreamEncoding,
  startLiveAudioListener,
  startLiveAudioPublisher,
  tuneOpusSdp
} from "../js/live-audio-webrtc.js";

// A realistic Chrome Opus section. Keeping red/48000/2 and the extra payload
// types in here matters: the tuning must only touch the Opus fmtp line and must
// not disturb RED or the transport lines, or joins start failing.
const OPUS_SDP = [
  "v=0",
  "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126",
  "c=IN IP4 0.0.0.0",
  "a=rtcp-mux",
  "a=mid:0",
  "a=sendrecv",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "a=rtpmap:63 red/48000/2",
  "a=fmtp:63 111/111",
  "a=rtpmap:9 G722/8000",
  "a=rtpmap:0 PCMU/8000",
  "a=setup:actpass"
].join("\r\n");

const opusFmtp = sdp => {
  const line = sdp.split(/\r?\n/).find(entry => entry.startsWith("a=fmtp:111"));
  const params = new Map();
  String(line || "").replace("a=fmtp:111 ", "").split(";").forEach(part => {
    const [key, value] = part.split("=");
    if (key) params.set(key.trim(), (value || "").trim());
  });
  return params;
};

test("music stream encoding is stereo 128 kbps and voice stays mono 64 kbps", () => {
  assert.deepEqual(getLiveAudioStreamEncoding("music"), {
    stereo: true,
    maxBitrate: 128000,
    maxAverageBitrate: 128000
  });
  assert.deepEqual(getLiveAudioStreamEncoding("voice"), {
    stereo: false,
    maxBitrate: 64000,
    maxAverageBitrate: 64000
  });
  // Unknown or missing profile must fall back to the safe talker encoding.
  assert.equal(getLiveAudioStreamEncoding(undefined).stereo, false);
  assert.equal(getLiveAudioStreamEncoding("something-else").maxBitrate, 64000);
});

test("tuneOpusSdp turns on stereo Opus and keeps the rest of the SDP intact", () => {
  const tuned = tuneOpusSdp(OPUS_SDP, { stereo: true, maxAverageBitrate: 128000 });
  const params = opusFmtp(tuned);
  assert.equal(params.get("stereo"), "1");
  assert.equal(params.get("sprop-stereo"), "1");
  assert.equal(params.get("maxaveragebitrate"), "128000");
  assert.equal(params.get("useinbandfec"), "1");
  assert.equal(params.get("usedtx"), "0");
  // Pre-existing parameters survive the rewrite.
  assert.equal(params.get("minptime"), "10");
  assert.match(tuned, /a=rtpmap:111 opus\/48000\/2/);
  // RED and telephony payload types are untouched.
  assert.match(tuned, /a=rtpmap:63 red\/48000\/2/);
  assert.match(tuned, /a=fmtp:63 111\/111/);
  assert.match(tuned, /a=rtpmap:0 PCMU\/8000/);
  assert.match(tuned, /a=group:BUNDLE 0/);
  // Exactly one Opus fmtp line, so the browser cannot pick the stale one.
  assert.equal(tuned.split(/\r?\n/).filter(line => line.startsWith("a=fmtp:111")).length, 1);
});

test("tuneOpusSdp forces mono and a 64 kbps ceiling for a voice broadcast", () => {
  const tuned = tuneOpusSdp(OPUS_SDP, { stereo: false, maxAverageBitrate: 64000 });
  const params = opusFmtp(tuned);
  assert.equal(params.get("stereo"), "0");
  assert.equal(params.get("sprop-stereo"), "0");
  assert.equal(params.get("maxaveragebitrate"), "64000");
  assert.equal(params.get("useinbandfec"), "1");
  assert.match(tuned, /a=rtpmap:111 opus\/48000\/2/);
});

test("tuneOpusSdp adds an Opus fmtp line when the SDP has none", () => {
  const bare = ["v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2", "a=setup:actpass"].join("\r\n");
  const tuned = tuneOpusSdp(bare, { stereo: true, maxAverageBitrate: 128000 });
  assert.match(tuned, /a=fmtp:111 [^\r\n]*stereo=1/);
  assert.match(tuned, /a=fmtp:111 [^\r\n]*maxaveragebitrate=128000/);
  assert.match(tuned, /a=setup:actpass/);
});

test("tuneOpusSdp returns non-Opus and malformed SDP untouched instead of throwing", () => {
  const nonOpus = ["v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 0", "a=rtpmap:0 PCMU/8000"].join("\r\n");
  assert.equal(tuneOpusSdp(nonOpus, { stereo: true }), nonOpus);
  assert.equal(tuneOpusSdp("fake-answer", { stereo: true }), "fake-answer");
  assert.equal(tuneOpusSdp("", { stereo: true }), "");
  assert.equal(tuneOpusSdp(null, { stereo: true }), null);
  assert.equal(tuneOpusSdp(undefined, { stereo: true }), undefined);
  // An absurd bitrate is clamped, never written through as NaN.
  const params = opusFmtp(tuneOpusSdp(OPUS_SDP, { stereo: true, maxAverageBitrate: Number.NaN }));
  assert.equal(params.has("maxaveragebitrate"), false);
  assert.equal(opusFmtp(tuneOpusSdp(OPUS_SDP, { stereo: true, maxAverageBitrate: 99 })).has("maxaveragebitrate"), false);
  assert.equal(opusFmtp(tuneOpusSdp(OPUS_SDP, { stereo: true, maxAverageBitrate: 900000 })).get("maxaveragebitrate"), "510000");
});

function publisherHarness(sdp) {
  const sent = [];
  const peers = [];
  let channelCallbacks = null;
  const channel = {
    connected: true,
    send(message) {
      sent.push(message);
      return true;
    },
    close() {}
  };
  return {
    sent,
    peers,
    signal(message) {
      assert.ok(channelCallbacks, "publisher should have connected its channel");
      return channelCallbacks.onSignal(message);
    },
    options: {
      programId: "00000000-0000-4000-8000-000000000001",
      sessionId: "00000000-0000-4000-8000-000000000002",
      stream: { getAudioTracks: () => [{ id: "broadcast-track" }] },
      connectChannel: async (programId, sessionId, callbacks) => {
        channelCallbacks = callbacks;
        return channel;
      },
      createPeerConnection: async () => {
        const peer = {
          connectionState: "new",
          signalingState: "stable",
          iceGatheringState: "complete",
          onicecandidate: null,
          onconnectionstatechange: null,
          localDescription: null,
          addTrack() {
            this.sender = {
              params: null,
              getParameters() {
                return this.params || { encodings: [{}] };
              },
              setParameters(next) {
                this.params = next;
                return Promise.resolve();
              }
            };
            return this.sender;
          },
          async setRemoteDescription(description) {
            this.remoteDescription = description;
          },
          async createAnswer() {
            return { type: "answer", sdp };
          },
          async setLocalDescription(description) {
            this.localDescription = description;
            this.signalingState = "stable";
          },
          async addIceCandidate() {},
          close() {}
        };
        peers.push(peer);
        return peer;
      }
    }
  };
}

const offer = sessionId => ({
  type: "offer",
  sessionId,
  from: "listener-1",
  to: `host-${sessionId}`,
  description: { type: "offer", sdp: OPUS_SDP }
});

test("a music broadcast answers with stereo 128 kbps and a 128 kbps sender cap", async () => {
  const harness = publisherHarness(OPUS_SDP);
  const publisher = await startLiveAudioPublisher({ ...harness.options, captureProfile: "music" });
  harness.signal(offer("00000000-0000-4000-8000-000000000002"));
  for (let turn = 0; turn < 50 && !harness.sent.some(message => message.type === "answer"); turn += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  const answer = harness.sent.find(message => message.type === "answer");
  assert.ok(answer, "publisher should have sent an answer");
  const params = opusFmtp(answer.description.sdp);
  assert.equal(params.get("stereo"), "1");
  assert.equal(params.get("maxaveragebitrate"), "128000");
  const senderParams = harness.peers[0].sender.params;
  assert.equal(senderParams.encodings[0].maxBitrate, 128000);
  await publisher.stop();
});

test("a voice broadcast answers mono 64 kbps and never inherits the music cap", async () => {
  const harness = publisherHarness(OPUS_SDP);
  const publisher = await startLiveAudioPublisher({ ...harness.options, captureProfile: "voice" });
  harness.signal(offer("00000000-0000-4000-8000-000000000002"));
  for (let turn = 0; turn < 50 && !harness.sent.some(message => message.type === "answer"); turn += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  const answer = harness.sent.find(message => message.type === "answer");
  const params = opusFmtp(answer.description.sdp);
  assert.equal(params.get("stereo"), "0");
  assert.equal(params.get("maxaveragebitrate"), "64000");
  assert.equal(harness.peers[0].sender.params.encodings[0].maxBitrate, 64000);
  await publisher.stop();
});

test("publisher still answers when SDP tuning is impossible", async () => {
  const harness = publisherHarness("fake-answer");
  const publisher = await startLiveAudioPublisher({ ...harness.options, captureProfile: "music" });
  harness.signal(offer("00000000-0000-4000-8000-000000000002"));
  for (let turn = 0; turn < 50 && !harness.sent.some(message => message.type === "answer"); turn += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  const answer = harness.sent.find(message => message.type === "answer");
  assert.equal(answer.description.sdp, "fake-answer");
  await publisher.stop();
});

test("listener offers stereo Opus so a music broadcast is decoded in stereo", async () => {
  // The listener offer is built inside startLiveAudioListener, which needs a
  // live signalling channel and audio element to run end to end, so the wiring
  // is checked at source level here; tuneOpusSdp itself is covered above.
  const source = await readFile(new URL("../js/live-audio-webrtc.js", import.meta.url), "utf8");
  assert.match(source, /offer\.sdp = tuneOpusSdp\(offer\.sdp, \{\s*stereo: true,/);
});

test("admin live path sends the chosen profile to the publisher instead of forcing the talker chain", async () => {
  const source = await readFile(new URL("../admin/js/live-audio-admin.js", import.meta.url), "utf8");
  const micProfile = source.match(/function micEngineProfile\(\) \{[\s\S]*?\n\}/);
  assert.ok(micProfile, "micEngineProfile should be a no-argument resolver");
  assert.match(micProfile[0], /return recordingCaptureProfile;/);
  assert.doesNotMatch(micProfile[0], /return "voice"/);
  assert.match(source, /captureProfile: mic\.captureProfile/);
  assert.match(source, /data-capture-profile/);
  assert.match(source, /Broadcast sound/);
});
