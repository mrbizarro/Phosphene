"""One loudness for every Hailuo H3 clip (5.0.9).

Symptom: clips from one H3 speed setting could sound clearly quieter than Best
on the same picture, prompt and seed. Measured on an M4 Max (same seed per
pair), the difference against Best in integrated loudness ran from +5.5 LU to
-3.1 LU depending on the clip.

Cause: H3 makes the sound and the picture together, and the level of the sound
is whatever the model lands on for that clip and that speed setting. Nothing
after the runner evened it out (the runner muxes the decoded waveform as is),
and the spread differs per clip, so there is no fixed offset to undo.

Fix: after the render, measure the clip (EBU R128 integrated loudness and true
peak) and set its sound to one target for every H3 render, whichever setting
made it, so all of them play at the same level. A plain gain, no compression;
a look-ahead limiter only where the gain would push the peaks over the
ceiling. The picture stream is copied untouched.

Left alone, on purpose:
- a clip that asked for silence and came out near silence (below
  SILENT_BELOW_LUFS): it is quiet because it was asked to be;
- true silence (below ASKED_SOUND_SILENT_BELOW_LUFS): there is nothing to lift;
- clips within TOLERANCE_LU of the target (no re-encode for nothing);
- the caller decides the modes (only sound the model made itself).

Quiet is not "on purpose" unless it was asked for (18 Dec 2026). Measured on
160 Hailuo H3 clips of one Mac, as the model made them: the median clip sits
at -28 to -38 LUFS on EVERY speed setting (Ultra-fast draft -32.5 at 3 s and
-27.6 at 5 s, Standard -31.7, High -36.5), and one clip in five lands under
-40. The same picture, words and seed stay near silence with twice the
steps (-54.3 -> -44.8) and with another sound schedule (-51.9); loud sound
words move it 8 dB and a spoken line 21 dB, and the line is there word for
word (Whisper) at -33 LUFS. The model makes the right sound at a low level.
So a clip whose words ask for sound is set to the target however quiet it
came out, storyboard shots included: `asks_for_silence` is the only thing
that keeps the old floor.
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

TARGET_LUFS = -16.0          # integrated loudness every H3 clip is set to
TRUE_PEAK_CEILING = -1.5     # dBTP, measured on the delivered AAC
SILENT_BELOW_LUFS = -40.0    # quieter than this = an intentionally quiet shot: untouched
# Add sound is asked for by name, so a quiet result is not "quiet on purpose": only
# true silence is left alone. Measured 18 Dec 2026: footsteps and wing flaps made
# for a clip came out at -41.7 LUFS with peaks at -15 dBFS and were kept as made.
ADDED_SOUND_SILENT_BELOW_LUFS = -65.0
# The same floor for every clip whose words ask for sound (see the note above):
# only true silence is kept as made, and the lift goes as far as it has to.
ASKED_SOUND_SILENT_BELOW_LUFS = -65.0
ASKED_SOUND_MAX_BOOST_DB = 50.0
TOLERANCE_LU = 0.5           # already this close to the target: untouched
MAX_BOOST_DB = 18.0
MAX_CUT_DB = 18.0
# A limiter that had much to do (clicks, a 40 dB lift) takes loudness with it:
# up to this many corrections, until the clip is this close to the target.
MAX_CORRECTIONS = 4
LIMITED_TOLERANCE_LU = 1.5

# The most the limiter may push peaks down. Two finger ticks in a silent room were
# made at -34 LUFS with peaks at -11 dBFS; set to -16 they were lifted 30 dB, so
# the ticks were flattened and the silence between them roared (23 Dec 2026). A
# voice or an ambience needs 0 to 6 dB of this, so it still reaches the target.
MAX_LIMITING_DB = 8.0

# Words that ask for a silent or near-silent shot. Only these keep the
# "quiet on purpose" floor; "soft", "quiet" and "faint" describe a sound.
_SILENCE_RX = re.compile(
    r"\b(?:near[- ]silen(?:ce|t)|silen(?:ce|t)|no sound|no audio|without (?:any )?sound|soundless|"
    r"dead quiet|total(?:ly)? quiet|complete(?:ly)? quiet|"
    # "muted" asks for silence unless it describes the word after it: "muted traffic hum", "muted, distant voices" (28 Dec 2026)
    r"(?:sound(?:track)?|audio|track|clip|video|everything) (?:(?:is|are|stays|fully|completely) )*muted?|"
    r"mute (?:it|everything|(?:the |all |this |its |every )?(?:sounds?(?:track|scape)?|audio|tracks?|clips?|videos?))(?! (?:of|from))|"
    r"muted (?:sound(?:track)?|audio|track|clip|video)(?! (?:of|from))|"
    r"muted?(?=\W*\Z|\s*[.;:!?\n)\]\"]|\s*,(?!\s*(?:distant|far|soft|low|faint|gentle|dull|deep|warm|cold|dark|earthy)\b)|"
    r"\s+(?:throughout|for the|and no|and nothing|with no)\b))\b", re.I)
# "The colours are muted" is about the picture.
_MUTED_LOOK_RX = re.compile(r"\b(?:colou?rs?|palette|light(?:ing)?)\s*:?\s+(?:(?:is|are|stays?|soft|and|very) )*muted\b", re.I)
_SOUND_FIELD_RX = re.compile(r"overall_soundscape\s*:\s*(.*?)(?:\n\s*non_diegetic_music\s*:|\Z)", re.I | re.S)


# Silence as the background of a sound that is asked for: "one distinct glass tock. Otherwise
# silence", "a meow against silence" (23 Dec 2026: both were kept as made, the tock at -51 LUFS).
_BACKDROP_RX = re.compile(r"\b(?:against|amid|amidst|around|between|surrounded by)\s+(?:\w+\s+)?silence\b", re.I)
_HEARD_RX = re.compile(r"\b(?:loud|crisp|clear|distinct|sharp|audible|single|one|two|three)\b", re.I)


def asks_for_silence(prompt: str | None) -> bool:
    """Whether the clip's own words ask for silence. Read from the sound part of
    an H3 prompt when it has one (so "she falls silent" in the action does not count)."""
    text = _MUTED_LOOK_RX.sub("", str(prompt or ""))
    m = _SOUND_FIELD_RX.search(text)
    if m:
        text = _BACKDROP_RX.sub("", m.group(1))
        if any(_HEARD_RX.search(part) and not _SILENCE_RX.search(part) for part in re.split(r"[.;!\n]+", text)):
            return False
    return bool(_SILENCE_RX.search(text))


def policy(prompt: str | None) -> dict:
    """The floor and the largest lift for a clip with these words: {"silent_below", "max_boost"}."""
    if asks_for_silence(prompt):
        return {"silent_below": SILENT_BELOW_LUFS, "max_boost": MAX_BOOST_DB}
    return {"silent_below": ASKED_SOUND_SILENT_BELOW_LUFS, "max_boost": ASKED_SOUND_MAX_BOOST_DB}
# alimiter works on sample peaks; the AAC encode after it adds a little, so it
# is asked for a bit under the true-peak ceiling (checked again after encoding).
LIMITER_MARGIN_DB = 1.0
AUDIO_BITRATE = "192k"       # what the runner itself encodes at

ENV_SWITCH = "PHOSPHENE_H3_LEVEL_SOUND"   # "0" turns it off


def enabled() -> bool:
    return os.environ.get(ENV_SWITCH, "1").strip().lower() not in ("0", "off", "false", "no")


_I_RE = re.compile(r"^\s*I:\s*(-?[\d.]+|-inf)\s*LUFS", re.M)
_TP_RE = re.compile(r"^\s*Peak:\s*(-?[\d.]+|-inf)\s*dBFS", re.M)


def parse_ebur128(stderr: str) -> dict | None:
    """The Summary block of ffmpeg's ebur128 filter -> {"lufs", "tp"}; None without one."""
    at = stderr.rfind("Summary:")
    if at < 0:
        return None
    tail = stderr[at:]
    i, tp = _I_RE.search(tail), _TP_RE.search(tail)
    if not i:
        return None

    def num(m):
        return float("-inf") if m is None or m.group(1) == "-inf" else float(m.group(1))

    return {"lufs": num(i), "tp": num(tp)}


def has_audio(ffmpeg: str | Path, path: str | Path) -> bool:
    r = subprocess.run([str(ffmpeg), "-hide_banner", "-i", str(path)],
                       capture_output=True, text=True, timeout=60)
    return bool(re.search(r"Stream #\d+:\d+.*: Audio:", r.stderr))


def measure(ffmpeg: str | Path, path: str | Path) -> dict | None:
    """Integrated loudness and true peak of the first audio stream; None without audio."""
    r = subprocess.run([str(ffmpeg), "-nostats", "-hide_banner", "-i", str(path), "-vn",
                        "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"],
                       capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        return None
    return parse_ebur128(r.stderr)


def plan(measured: dict | None, target: float = TARGET_LUFS,
         ceiling: float = TRUE_PEAK_CEILING, silent_below: float | None = None,
         max_boost: float | None = None) -> dict:
    """What to do with a clip measured at `measured` - pure, so it is unit-tested.

    Returns {"action": "skip"|"gain", "reason", "gain_db", "limit"}; `limit` is
    the limiter ceiling in dBFS when the gained peaks would cross `ceiling`."""
    if not measured or measured.get("lufs") is None:
        return {"action": "skip", "reason": "no sound", "gain_db": 0.0, "limit": None}
    lufs, tp = float(measured["lufs"]), float(measured.get("tp", float("-inf")))
    floor = SILENT_BELOW_LUFS if silent_below is None else float(silent_below)
    if lufs == float("-inf") or lufs < floor:
        return {"action": "skip", "reason": f"near silence ({lufs:.1f} LUFS), kept as made",
                "gain_db": 0.0, "limit": None}
    boost = MAX_BOOST_DB if max_boost is None else float(max_boost)
    gain = max(-MAX_CUT_DB, min(boost, target - lufs, max(0.0, most_gain(measured, ceiling))))
    if abs(gain) < TOLERANCE_LU:
        return {"action": "skip", "reason": f"already at {lufs:.1f} LUFS", "gain_db": 0.0,
                "limit": None}
    limit = None
    if tp != float("-inf") and tp + gain > ceiling:
        limit = ceiling - LIMITER_MARGIN_DB
    return {"action": "gain", "reason": f"{lufs:.1f} -> {target:.1f} LUFS",
            "gain_db": round(gain, 2), "limit": limit}


def most_gain(measured: dict | None, ceiling: float = TRUE_PEAK_CEILING) -> float:
    """The largest lift that keeps sharp sounds sharp: their peaks are pushed down MAX_LIMITING_DB at most."""
    tp = float((measured or {}).get("tp", float("-inf")))
    return float("inf") if tp == float("-inf") else ceiling - tp + MAX_LIMITING_DB


def audio_seconds(ffprobe: str | Path | None, path: str | Path) -> float | None:
    """The first audio stream's own duration (the runner cuts it at frames / fps)."""
    if not ffprobe:
        return None
    try:
        r = subprocess.run([str(ffprobe), "-v", "error", "-select_streams", "a:0",
                            "-show_entries", "stream=duration", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True, timeout=60)
        value = float(r.stdout.strip().splitlines()[0])
        return value if value > 0 else None
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None


def filter_chain(gain_db: float, limit: float | None, seconds: float | None = None) -> str:
    chain = [f"volume={gain_db:.2f}dB"]
    if limit is not None:
        lin = 10 ** (limit / 20.0)
        # attack 5 ms / release 50 ms: transparent on speech; level=disabled so the
        # limiter never adds its own make-up gain on top of ours; latency=1 so its
        # 5 ms look-ahead is compensated (without it the sound lands 5 ms late
        # against the picture and the last 5 ms are cut by the atrim below).
        chain.append(f"alimiter=limit={lin:.6f}:attack=5:release=50:level=disabled:latency=1")
    if seconds:
        # Without a stated length the AAC encoder's last-frame padding makes the sound
        # 10-30 ms longer than the picture; the runner cuts it at frames / fps, so do we.
        chain.append(f"atrim=duration={seconds:.6f}")
    return ",".join(chain)


def _apply(ffmpeg, src: Path, dst: Path, gain_db: float, limit: float | None,
           seconds: float | None = None) -> None:
    cmd = [str(ffmpeg), "-y", "-loglevel", "error", "-i", str(src),
           "-map", "0:v?", "-map", "0:a:0", "-c:v", "copy",
           "-af", filter_chain(gain_db, limit, seconds), "-c:a", "aac", "-b:a", AUDIO_BITRATE,
           "-movflags", "+faststart", str(dst)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    if r.returncode != 0 or not dst.is_file():
        raise RuntimeError((r.stderr or "ffmpeg failed").strip()[-300:])


def level_clip(ffmpeg: str | Path, path: str | Path, target: float = TARGET_LUFS,
               ceiling: float = TRUE_PEAK_CEILING, ffprobe: str | Path | None = None,
               silent_below: float | None = None, max_boost: float | None = None) -> dict:
    """Set `path`'s sound to `target` in place (atomic). Never raises: on any
    failure the clip is left exactly as the runner wrote it and the record says why.

    Returns the record the sidecar keeps: before/after loudness, gain, limiter."""
    path = Path(path)
    rec: dict = {"target_lufs": target, "true_peak_ceiling": ceiling}
    # A hidden name, like the repo's other in-place writes: the gallery never
    # lists a half-written or orphaned temp.
    tmp = path.with_name(f".{path.stem}.part-level{path.suffix}")
    try:
        before = measure(ffmpeg, path)
        rec["before"] = before
        p = plan(before, target, ceiling, silent_below, max_boost)
        most = min((MAX_BOOST_DB if max_boost is None else float(max_boost)) + 12.0, most_gain(before, ceiling))
        rec.update(action=p["action"], reason=p["reason"])
        if p["action"] != "gain":
            return rec
        gain, limit = p["gain_db"], p["limit"]
        secs = audio_seconds(ffprobe, path)
        # Up to 1 + MAX_CORRECTIONS encodes. Two things can be off after the first: an
        # encode can land a peak over the ceiling (sharp clicks after a large lift
        # overshoot the limiter by 2 to 3 dB), and a limiter that had work to do takes
        # a little loudness with it. The best pass whose peaks stay under the ceiling wins.
        best = None                              # (distance from target, gain, limit, measured)
        for attempt in range(1 + MAX_CORRECTIONS):
            _apply(ffmpeg, path, tmp, gain, limit, secs)
            after = measure(ffmpeg, tmp)
            if not after:
                break
            if after["tp"] > ceiling:
                over = after["tp"] - ceiling
                limit = (ceiling - LIMITER_MARGIN_DB if limit is None else limit) - over - 0.3
                continue
            short = target - after["lufs"]
            if best is None or abs(short) < best[0]:
                best = (abs(short), gain, limit, after)
            if limit is None or short <= (TOLERANCE_LU if attempt == 0 else LIMITED_TOLERANCE_LU):
                break
            if gain >= most:
                break
            # a limiter gives back less than it is pushed: ask for half as much again
            gain = min(most, gain + short * 1.5)
        if best is None:
            raise RuntimeError(f"levelled clip measured {after}; kept the original")
        _, gain, limit, after = best
        _apply(ffmpeg, path, tmp, gain, limit, secs)
        after = measure(ffmpeg, tmp)
        if not after or after["tp"] > ceiling + 0.3:
            raise RuntimeError(f"levelled clip measured {after}; kept the original")
        os.replace(tmp, path)
        rec.update(gain_db=round(gain, 2), limiter_dbfs=(None if limit is None else round(limit, 2)), after=after)
        return rec
    except Exception as exc:                                     # noqa: BLE001
        rec.update(action="kept", reason=f"{type(exc).__name__}: {exc}"[:300])
        try:
            tmp.unlink()
        except OSError:
            pass
        return rec


def describe(rec: dict) -> str:
    """One log line for the job log."""
    b, a = rec.get("before") or {}, rec.get("after") or {}
    if rec.get("action") == "gain":
        return (f"sound levelled: {b.get('lufs'):.1f} -> {a.get('lufs'):.1f} LUFS "
                f"(gain {rec.get('gain_db'):+.1f} dB, true peak {a.get('tp'):.1f} dBTP"
                + (", limiter on" if rec.get("limiter_dbfs") is not None else "") + ")")
    return f"sound kept as made: {rec.get('reason')}"
