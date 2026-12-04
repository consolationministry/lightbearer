#!/usr/bin/env python3
"""Deterministic synthetic check for the live audio stream encoding choice.

Builds a 12 s voice + instrument stereo signal (voice and piano on the left,
string pad, cymbals and a second voice on the right), encodes it the way the
broadcast used to be sent (64 kbps mono Opus) and the way it is sent now
(128 kbps stereo Opus), decodes both and reports:

  * how much of the 8-16 kHz band (cymbals, string brightness, sibilance)
    survives each encoding;
  * stereo separation, i.e. the correlation between left and right;
  * waveform error against the source after gain alignment.

No browser or network is involved, so the numbers are reproducible: the same
signal always gives the same result. Run with the repo's ffmpeg available:
  python3 tools/audio-quality-check.py
"""
import json
import math
import os
import subprocess
import tempfile
import wave

import numpy as np

RATE = 48000
SECONDS = 12
rng = np.random.default_rng(20261203)
t = np.arange(int(RATE * SECONDS)) / RATE


def adsr(n, attack=0.01, release=0.4):
    env = np.ones(n)
    a = int(RATE * attack)
    r = int(RATE * release)
    env[:a] = np.linspace(0, 1, a)
    env[-r:] = np.linspace(1, 0, r)
    return env


def voice(f0, n_harmonics=18, vibrato=5.2):
    f = f0 * (1 + 0.006 * np.sin(2 * math.pi * vibrato * t))
    phase = 2 * math.pi * np.cumsum(f) / RATE
    out = np.zeros_like(t)
    for k in range(1, n_harmonics + 1):
        # formant-ish weighting: strong around 700 Hz and 2.5 kHz
        hz = f0 * k
        amp = 1.0 / k
        amp *= 1.0 + 1.8 * math.exp(-((hz - 700) / 300) ** 2)
        amp *= 1.0 + 1.2 * math.exp(-((hz - 2500) / 700) ** 2)
        out += amp * np.sin(k * phase)
    # syllable-rate amplitude movement plus breaths
    out *= 0.65 + 0.35 * np.abs(np.sin(2 * math.pi * 2.4 * t))
    out *= adsr(out.size)
    return out / np.max(np.abs(out))


def piano_note(hz, start, length):
    n = int(RATE * length)
    tt = np.arange(n) / RATE
    out = np.zeros(n)
    for k in range(1, 12):
        out += (1.0 / k ** 1.15) * np.sin(2 * math.pi * hz * k * tt + 0.02 * k)
    out *= np.exp(-3.2 * tt)
    out *= adsr(n, 0.005, 0.15)
    buf = np.zeros_like(t)
    i = int(RATE * start)
    buf[i:i + n] += out[: max(0, min(n, buf.size - i))]
    return buf / max(1e-9, np.max(np.abs(buf)))


def string_pad(hz):
    out = np.zeros_like(t)
    for detune in (-0.6, 0.0, 0.7):
        for k in range(1, 7):
            out += (1.0 / k) * np.sin(2 * math.pi * (hz + detune) * k * t + k)
    out *= 0.8 + 0.2 * np.sin(2 * math.pi * 0.35 * t)
    out *= adsr(out.size, 0.5, 0.8)
    return out / np.max(np.abs(out))


def cymbals():
    noise = rng.standard_normal(t.size)
    # crude high-pass: difference of successive samples emphasises the top end
    bright = np.diff(noise, prepend=0.0)
    bright = np.diff(bright, prepend=0.0)
    hits = np.zeros_like(t)
    for start in np.arange(0.0, SECONDS, 0.5):
        i = int(RATE * start)
        n = int(RATE * 0.18)
        env = np.exp(-np.arange(n) / (RATE * 0.05))
        hits[i:i + n] += (bright[i:i + n] * env)[: max(0, min(n, hits.size - i))]
    # sustained shimmer too, so the gate/DTX behaviour has something to chew on
    shimmer = bright * (0.12 + 0.05 * np.sin(2 * math.pi * 6 * t))
    return (hits + shimmer) / np.max(np.abs(hits + shimmer))


# A room recording, not two unrelated songs: voice and piano sit in the middle,
# the string section leans left and cymbals plus a second voice lean right. The
# channels are correlated the way a real stereo pair is, so a mono downmix does
# not cancel anything: what it removes is the width and the panned detail.
centre = 0.62 * voice(178.0) + 0.5 * piano_note(261.63, 0.4, 2.6) + 0.4 * piano_note(392.0, 3.4, 2.8) + 0.35 * piano_note(523.25, 6.6, 3.2)
side_left = 0.3 * string_pad(440.0) + 0.18 * voice(233.0, 14, 4.1)
side_right = 0.3 * cymbals() + 0.18 * voice(233.0, 14, 4.1)
left = centre + side_left
right = centre + side_right
peak = max(np.max(np.abs(left)), np.max(np.abs(right)))
left = 0.82 * left / peak
right = 0.82 * right / peak
stereo = np.stack([left, right], axis=1)


def write_wav(path, data):
    pcm = np.clip(data, -1.0, 1.0)
    pcm = (pcm * 32767.0).astype("<i2")
    with wave.open(path, "wb") as fh:
        fh.setnchannels(2 if pcm.ndim == 2 else 1)
        fh.setsampwidth(2)
        fh.setframerate(RATE)
        fh.writeframes(pcm.tobytes())


def read_wav(path):
    with wave.open(path, "rb") as fh:
        channels = fh.getnchannels()
        raw = fh.readframes(fh.getnframes())
    data = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    if channels == 1:
        return data
    return data.reshape(-1, channels)


def band_ratio(signal):
    mono = signal if signal.ndim == 1 else signal.mean(axis=1)
    spectrum = np.abs(np.fft.rfft(mono * np.hanning(mono.size))) ** 2
    freqs = np.fft.rfftfreq(mono.size, 1 / RATE)
    top = spectrum[(freqs >= 8000) & (freqs < 16000)].sum()
    mid = spectrum[(freqs >= 100) & (freqs < 8000)].sum()
    return float(top / max(1e-12, mid))


def side_to_mid(signal):
    """Energy in the difference channel relative to the sum channel.

    This is stereo width: the panned detail a mono stream cannot carry at all.
    """
    left = signal[:, 0]
    right = signal[:, 1]
    mid = (left + right) / 2.0
    side = (left - right) / 2.0
    return float(np.sum(side ** 2) / max(1e-12, np.sum(mid ** 2)))


def snr_db(reference, estimate):
    ref = reference - reference.mean()
    est = estimate - estimate.mean()
    gain = float(np.dot(ref, est) / max(1e-12, np.dot(ref, ref)))
    error = est - gain * ref
    return float(10 * math.log10(np.dot(gain * ref, gain * ref) / max(1e-12, np.dot(error, error))))


def encode(source, args, out):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", source] + args + [out], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", out, "-ar", str(RATE), "-ac", "2", out + ".wav"], check=True)
    return read_wav(out + ".wav")


def main():
    tmp = tempfile.mkdtemp(prefix="lb-audio-")
    src = os.path.join(tmp, "source.wav")
    write_wav(src, stereo)
    results = {"source": {
        "high_band_ratio": band_ratio(stereo),
        "stereo_correlation": float(np.corrcoef(stereo[:, 0], stereo[:, 1])[0, 1]),
        "side_to_mid": side_to_mid(stereo),
    }}
    legacy = encode(src, ["-c:a", "libopus", "-b:a", "64k", "-ac", "1", "-application", "audio", "-f", "ogg"], os.path.join(tmp, "legacy.ogg"))
    current = encode(src, ["-c:a", "libopus", "-b:a", "128k", "-ac", "2", "-application", "audio", "-f", "ogg"], os.path.join(tmp, "current.ogg"))
    for name, decoded in (("64k_mono", legacy), ("128k_stereo", current)):
        results[name] = {
            "high_band_ratio": band_ratio(decoded),
            "stereo_correlation": float(np.corrcoef(decoded[:, 0], decoded[:, 1])[0, 1]),
            "side_to_mid": side_to_mid(decoded),
            "snr_left_db": snr_db(stereo[:, 0], decoded[:, 0]),
            "snr_right_db": snr_db(stereo[:, 1], decoded[:, 1]),
        }
    results["high_band_retained_vs_64k"] = results["128k_stereo"]["high_band_ratio"] / results["64k_mono"]["high_band_ratio"]
    results["side_retained_vs_source"] = results["128k_stereo"]["side_to_mid"] / results["source"]["side_to_mid"]
    results["high_band_retained_vs_source"] = results["128k_stereo"]["high_band_ratio"] / results["source"]["high_band_ratio"]
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
