"""Offline A/B measurement of Lightbearer's two recording capture profiles.

Builds a controlled synthetic "service" signal: one male-ish speaking voice plus
a sustained chord with a real bass fundamental, a plucked note and cymbal-like
broadband air. Runs it through a model of the exact stage settings the app
applies for each profile, then reports measurable differences:

  * bass retention (60-110 Hz)          - speech high-pass eats instrument low end
  * voice lift in the 300-3400 Hz band  - how far the talker sits above the band
  * instrumental pumping                - gain riding on a steady chord (AGC)
  * gate chopping                       - level jumps on quiet instrument tails
  * peak / clipping safety              - the final limiter must not clip
  * HF retention                        - thinness after Opus encoding

The chain model is the app's own parameter values, not the browser's internal
DSP, so numbers describe our stage settings, not Chrome's echo canceller.
"""
import json
import math
import subprocess
import sys

import numpy as np

SR = 48000
DUR = 12.0
N = int(SR * DUR)
t = np.arange(N) / SR
rng = np.random.default_rng(7)


# ---------------------------------------------------------------- biquads
def biquad(x, b0, b1, b2, a1, a2):
    y = np.zeros_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        xi = x[i]
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1 = x1, xi
        y2, y1 = y1, yi
        y[i] = yi
    return y


def highpass(x, fc, q=0.707):
    w = 2 * math.pi * fc / SR
    alpha = math.sin(w) / (2 * q)
    cw = math.cos(w)
    b0 = (1 + cw) / 2
    b1 = -(1 + cw)
    b2 = (1 + cw) / 2
    a0 = 1 + alpha
    return biquad(x, b0 / a0, b1 / a0, b2 / a0, (-2 * cw) / a0, (1 - alpha) / a0)


def lowpass(x, fc, q=0.707):
    w = 2 * math.pi * fc / SR
    alpha = math.sin(w) / (2 * q)
    cw = math.cos(w)
    b0 = (1 - cw) / 2
    b1 = 1 - cw
    b2 = (1 - cw) / 2
    a0 = 1 + alpha
    return biquad(x, b0 / a0, b1 / a0, b2 / a0, (-2 * cw) / a0, (1 - alpha) / a0)


# ---------------------------------------------------------------- signals
def db_to_lin(d):
    return 10 ** (d / 20.0)


def lin_to_db(v):
    return 20 * math.log10(max(v, 1e-12))


def make_voice():
    f0 = 118.0
    vib = 1 + 0.012 * np.sin(2 * math.pi * 4.7 * t)
    sig = np.zeros(N)
    # harmonic stack with formant-ish weights around 500/1500/2500 Hz
    for h in range(1, 40):
        f = f0 * h
        if f > 5000:
            break
        near = min(abs(f - 500), abs(f - 1500), abs(f - 2500))
        w = 0.05 + 0.9 * math.exp(-(near / 380.0) ** 2)
        sig += w * np.sin(2 * math.pi * f * np.cumsum(vib) / SR + h * 0.7)
    sig /= np.max(np.abs(sig))
    # syllable envelope: 4.2 syllables/s, gaps between phrases
    syl = 0.5 + 0.5 * np.sin(2 * math.pi * 4.2 * t - math.pi / 2)
    syl = np.clip(syl, 0, 1) ** 1.6
    phrase = np.zeros(N)
    for start, length in [(0.0, 3.4), (4.6, 3.0), (8.4, 3.0)]:
        phrase[(t >= start) & (t < start + length)] = 1.0
    env = syl * phrase
    breath = lowpass(rng.normal(0, 1, N), 2200) * 0.04 * env
    active = env > 0.05
    return sig * env * 0.5 + breath, active


def make_instrument():
    # sustained E2-based chord: 82.4 Hz fundamental is the test for the high-pass
    chord = np.zeros(N)
    for f, amp in [(82.41, 1.0), (164.81, 0.6), (246.94, 0.42), (329.63, 0.3), (493.88, 0.16)]:
        chord += amp * np.sin(2 * math.pi * f * t + 0.3)
    chord /= np.max(np.abs(chord))
    # slow swell so a level-riding stage is visible as a level ride
    swell = 0.55 + 0.45 * np.sin(2 * math.pi * 0.18 * t)
    # plucked notes every 2 s in the mid band
    pluck = np.zeros(N)
    for k in range(6):
        s = int((0.4 + 2.0 * k) * SR)
        ln = min(int(1.2 * SR), N - s)
        tt = np.arange(ln) / SR
        note = sum(a * np.sin(2 * math.pi * 440 * m * tt) for m, a in [(1, 0.5), (2, 0.25), (3, 0.12)])
        pluck[s:s + ln] += note * np.exp(-tt * 4.0)
    # cymbal-ish air: broadband high band
    air = highpass(rng.normal(0, 1, N), 7000) * 0.10
    # quiet tail passages where a gate would chop
    quiet = np.ones(N)
    quiet[(t > 3.6) & (t < 4.5)] = 0.12
    quiet[(t > 7.8) & (t < 8.3)] = 0.12
    return (chord * swell * 0.8 + pluck * 0.5 + air) * quiet, quiet


def normalize_peak(x, dbfs):
    return x / np.max(np.abs(x)) * db_to_lin(dbfs)


# ---------------------------------------------------------------- chain
class Compressor:
    """Feed-forward peak compressor with soft knee, attack/release in ms."""

    def __init__(self, threshold_db, knee_db, ratio, attack_ms, release_ms):
        self.th = threshold_db
        self.knee = knee_db
        self.ratio = ratio
        self.att = math.exp(-1.0 / (attack_ms / 1000.0 * SR))
        self.rel = math.exp(-1.0 / (release_ms / 1000.0 * SR))

    def gain_db(self, level_db):
        over = level_db - self.th
        if over <= -self.knee / 2:
            return 0.0
        if over >= self.knee / 2:
            return -over * (1 - 1 / self.ratio)
        x = over + self.knee / 2
        return -(1 - 1 / self.ratio) * (x * x) / (2 * self.knee)

    def run(self, x):
        env = 0.0
        out = np.zeros_like(x)
        for i, s in enumerate(x):
            level = abs(s) if abs(s) > 1e-9 else 1e-9
            coef = self.att if level > env else self.rel
            env = coef * env + (1 - coef) * level
            g = db_to_lin(self.gain_db(lin_to_db(env)))
            out[i] = s * g
        return out


def agc(x, target_db=-18.0, max_trim_db=12.0, window_ms=300.0, speed=0.35):
    """Auto voice level as the app does it: trimmed in steps toward target."""
    w = int(SR * window_ms / 1000.0)
    gain = np.ones(len(x))
    trim = 0.0
    for start in range(0, len(x) - w, w):
        seg = x[start:start + w]
        rms = float(np.sqrt(np.mean(seg ** 2)))
        err = target_db - lin_to_db(rms)
        trim = trim + np.clip(err - trim, -speed * 6, speed * 6)
        trim = float(np.clip(trim, -max_trim_db, max_trim_db))
        gain[start:start + w] = db_to_lin(trim)
    return x * gain


def gate(x, floor_db=-52.0, open_margin=9.0, atten_db=-14.0, window_ms=20.0):
    w = int(SR * window_ms / 1000.0)
    gain = np.ones(len(x))
    open_state = True
    for start in range(0, len(x) - w, w):
        seg = x[start:start + w]
        lvl = lin_to_db(float(np.sqrt(np.mean(seg ** 2))))
        if open_state and lvl < floor_db:
            open_state = False
        elif not open_state and lvl > floor_db + open_margin:
            open_state = True
        gain[start:start + w] = db_to_lin(0.0 if open_state else atten_db)
    return x * gain


def limiter(x, ceiling_db=-2.0):
    ceiling = db_to_lin(ceiling_db)
    return np.tanh(x / ceiling) * ceiling


def chain(x, profile):
    if profile == "voice":
        y = highpass(x, 110)
        y = gate(y, floor_db=-52.0, atten_db=-14.0)
        y = agc(y, target_db=-18.0, max_trim_db=12.0)
        y = Compressor(-18, 12, 3, 3, 120).run(y)
    else:
        y = highpass(x, 35)
        y = Compressor(-12, 12, 2, 20, 200).run(y)
    return limiter(y)


# ---------------------------------------------------------------- metrics
def band_db(x, lo, hi):
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    freqs = np.fft.rfftfreq(len(x), 1 / SR)
    m = (freqs >= lo) & (freqs < hi)
    return 20 * math.log10(np.sqrt(np.mean(spec[m] ** 2)) + 1e-12)


def frame_env(x, ms=50.0):
    w = int(SR * ms / 1000.0)
    n = len(x) // w
    return np.sqrt(np.mean(x[:n * w].reshape(n, w) ** 2, axis=1))


def pumping_index(x, quiet_mask, ref):
    env = frame_env(x)
    refenv = frame_env(ref)
    w = int(SR * 0.05)
    m = quiet_mask[:len(env) * w:w]
    if m.sum() < 4:
        return 0.0
    ratio = 20 * np.log10((env[m] + 1e-9) / (refenv[m] + 1e-9))
    return float(np.std(ratio))


def metrics(y, voice, inst, active, quiet):
    mix = voice + inst
    res = {}
    res["peak_dbfs"] = round(lin_to_db(np.max(np.abs(y))), 2)
    res["clipped_samples"] = int(np.sum(np.abs(y) >= 0.999))
    # spectral balance relative to the file's own level: how the timbre changed,
    # independent of how much the chain turned the whole thing up
    d_rms = lin_to_db(float(np.sqrt(np.mean(y ** 2)))) - lin_to_db(float(np.sqrt(np.mean(mix ** 2))))
    res["level_change_db"] = round(d_rms, 2)
    res["bass_balance_change_db"] = round(band_db(y, 60, 110) - band_db(mix, 60, 110) - d_rms, 2)
    res["hf_balance_change_db"] = round(band_db(y, 8000, 16000) - band_db(mix, 8000, 16000) - d_rms, 2)
    # voice lift: voice-band level while the talker is on, above the same band
    # while only the instruments play (separation, not just loudness)
    on = active.copy()
    off = (~active) & (quiet > 0.5)
    res["voice_band_on_minus_off_db"] = round(band_db(y[on], 300, 3400) - band_db(y[off], 300, 3400), 2)
    res["instrument_ride_db_std"] = round(pumping_index(y, (quiet < 0.2) | (quiet > 0.5), mix), 2)
    res["rms_dbfs"] = round(lin_to_db(float(np.sqrt(np.mean(y ** 2)))), 2)
    return res


def opus_roundtrip(x, kbps, path):
    wav_in = path + ".in.wav"
    wav_out = path + ".out.wav"
    pcm = np.clip(x, -1, 1)
    import wave
    with wave.open(wav_in, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((pcm * 32767).astype("<i2").tobytes())
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav_in,
                    "-c:a", "libopus", "-b:a", str(kbps) + "k", "-application", "audio", path + ".opus"],
                   check=True)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", path + ".opus", "-ar", str(SR), "-ac", "1", wav_out],
                   check=True)
    with wave.open(wav_out, "rb") as f:
        raw = f.readframes(f.getnframes())
    out = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32767.0
    n = min(len(out), len(pcm))
    a, b = pcm[:n], out[:n]
    err = a - b
    snr = 10 * math.log10(np.mean(a ** 2) / max(np.mean(err ** 2), 1e-14))
    return {
        "kbps": kbps,
        "snr_db": round(snr, 2),
        "hf_band_delta_db": round(band_db(b, 8000, 16000) - band_db(a, 8000, 16000), 2),
        "bass_delta_db": round(band_db(b, 60, 110) - band_db(a, 60, 110), 2),
    }, b


def write_wav(path, x, sr=SR):
    import wave
    pcm = np.clip(x, -1, 1)
    with wave.open(path, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes((pcm * 32767).astype("<i2").tobytes())


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    voice, active = make_voice()
    inst, quiet = make_instrument()
    voice = normalize_peak(voice, -20)
    inst = normalize_peak(inst, -17)
    mix = voice + inst
    mix = mix / max(1.0, np.max(np.abs(mix)) / 0.89)  # keep the source out of clipping

    voice_out = chain(mix, "voice")
    music_out = chain(mix, "music")

    report = {
        "source": {
            "peak_dbfs": round(lin_to_db(np.max(np.abs(mix))), 2),
            "rms_dbfs": round(lin_to_db(float(np.sqrt(np.mean(mix ** 2)))), 2),
            "bass_60_110_share": None,
        },
        "profiles": {
            "voice_old": metrics(voice_out, voice, inst, active, quiet),
            "music_new": metrics(music_out, voice, inst, active, quiet),
        },
        "opus": {},
        "clipping_check": {},
    }

    # A too-hot input: a speaker turned up hard, or a mic preamp cranked. Neither
    # chain may clip; the final limiter is what keeps it safe.
    hot = np.clip(mix * 6.0, -1, 1)
    for profile in ("voice", "music"):
        out = chain(hot, profile)
        report["clipping_check"][profile] = {
            "input_peak_dbfs": round(lin_to_db(np.max(np.abs(hot))), 2),
            "output_peak_dbfs": round(lin_to_db(np.max(np.abs(out))), 2),
            "clipped_samples": int(np.sum(np.abs(out) >= 0.999)),
        }

    for kbps in (128, 192):
        r, decoded = opus_roundtrip(music_out, kbps, f"{out_dir}/opus_{kbps}")
        report["opus"][str(kbps)] = r
        write_wav(f"{out_dir}/chain_music_opus{kbps}.wav", decoded)

    # listening aids: one file per chain, plus a stereo L/R compare
    write_wav(f"{out_dir}/AB_source_mix.wav", mix)
    write_wav(f"{out_dir}/AB_1_voice_chain_old.wav", voice_out)
    write_wav(f"{out_dir}/AB_2_music_chain_new.wav", music_out)
    n = min(len(voice_out), len(music_out))
    stereo = np.stack([voice_out[:n], music_out[:n]], axis=1)
    write_wav_stereo(f"{out_dir}/AB_stereo_L_old_R_new.wav", stereo)
    print(json.dumps(report, indent=2))


def write_wav_stereo(path, x, sr=SR):
    import wave
    with wave.open(path, "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


if __name__ == "__main__":
    main()
