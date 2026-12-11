"""Plain captions and safe caption documents. Script matching ships in the Pro pack."""
from __future__ import annotations
from dataclasses import dataclass, field, asdict
from pathlib import Path
import json
import math
import os
import re
import shutil
import subprocess
import time
import html
MODEL = "mlx-community/whisper-large-v3-turbo"
SR = 16000
MAX_CHARS = 42
MIN_CUE = 1.0
HOLD = 0.35
LEAD = 0.08
STYLE = {"font": "Helvetica Neue", "size": 0.047, "margin": 0.075, "say": "&H00FFFFFF", "song": "&H00C8E8F6", "tr": "&H10D8E4EA", "outline": 0.0022, "shadow": 0.0028}
class Ear:
    """Whisper on MLX: transcribe with word times, and force-align known text."""

    def __init__(self, model: str | None = None):
        model = model or speech_model()
        import mlx.core as mx
        import mlx_whisper
        from mlx_whisper import audio as wa
        from mlx_whisper.load_models import load_model
        from mlx_whisper.tokenizer import get_tokenizer
        self.mx, self.mw, self.wa = mx, mlx_whisper, wa
        self.repo = model
        t = time.time()
        self.model = load_model(model, dtype=mx.float16)
        self.load_s = time.time() - t
        self._tok = {}
        self._get_tokenizer = get_tokenizer

    def tokenizer(self, lang: str | None):
        key = lang or "en"
        if key not in self._tok:
            self._tok[key] = self._get_tokenizer(self.model.is_multilingual, num_languages=self.model.num_languages,
                                                 language=key, task="transcribe")
        return self._tok[key]

    def hear(self, audio, language: str | None = None) -> tuple[list[dict], str]:
        """Words with times. No initial_prompt: feeding the script as a prompt
        made it loop ("66.32 66.32 ...") on SUNDAY MASS; the silence threshold
        stops it inventing words in the gaps."""
        from mlx_whisper.transcribe import ModelHolder
        ModelHolder.model, ModelHolder.model_path = self.model, self.repo     # reuse, no reload
        r = self.mw.transcribe(audio, path_or_hf_repo=self.repo, word_timestamps=True, language=language,
                               condition_on_previous_text=False, hallucination_silence_threshold=2.0,
                               temperature=(0.0, 0.2, 0.4), fp16=True)
        words = [{"w": w["word"].strip(), "s": float(w["start"]), "e": float(w["end"]), "p": float(w.get("probability", 0))}
                 for seg in r.get("segments", []) for w in seg.get("words", []) if w["word"].strip()]
        return words, r.get("language") or language or "en"



def load_audio(path: str):
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR),
                          "-f", "s16le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0

@dataclass
class Cue:
    start: float
    end: float
    text: str
    kind: str = "say"
    translation: str | None = None
    source: str = "script"            # script | heard
    sure: bool = True                 # False: placed in a gap, not confirmed by the ear
    words: list = field(default_factory=list)

def cues_from_heard(heard: list[dict], kind: str = "say") -> list[Cue]:
    """No script: group Whisper's words into readable cues (sentence end,
    a pause over 0.6 s, or ~2 rows of text)."""
    cues, cur = [], []
    for i, w in enumerate(heard):
        cur.append(w)
        text = " ".join(x["w"] for x in cur)
        nxt = heard[i + 1] if i + 1 < len(heard) else None
        brk = (nxt is None or nxt["s"] - w["e"] > 0.6 or re.search(r"[.!?…]$", w["w"]) or len(text) > 2 * MAX_CHARS - 10
               or (w["e"] - cur[0]["s"]) > 5.5)
        if brk:
            cues.append(Cue(cur[0]["s"], cur[-1]["e"], text, kind, None, "heard", True,
                            [dict(x) for x in cur]))
            cur = []
    return cues

def finish(cues: list[Cue], dur: float) -> list[Cue]:
    """Lead-in, read-out hold, minimum length, no overlaps."""
    cues = sorted(cues, key=lambda c: c.start)
    for i, c in enumerate(cues):
        nxt = cues[i + 1].start if i + 1 < len(cues) else dur
        prv = cues[i - 1].end if i else 0.0
        c.start = max(prv, c.start - LEAD, 0.0)
        c.end = min(max(c.end + HOLD, c.start + MIN_CUE), max(c.end, nxt - 0.04), dur)
        c.start, c.end = round(c.start, 3), round(c.end, 3)
    return cues

def wrap(text: str, width: int = MAX_CHARS) -> list[str]:
    """One row if it fits, else two balanced rows (bottom-heavy)."""
    if len(text) <= width:
        return [text]
    words = text.split()
    best, cut = None, 1
    for k in range(1, len(words)):
        a, b = " ".join(words[:k]), " ".join(words[k:])
        score = abs(len(a) - len(b)) + (0 if len(a) <= len(b) else 3) + (0 if re.search(r"[,.;:!?]$", words[k - 1]) else 4)
        if best is None or score < best:
            best, cut = score, k
    return [" ".join(words[:cut]), " ".join(words[cut:])]

def _ts(t: float, sep: str) -> str:
    ms = int(round(t * 1000))
    return "%02d:%02d:%02d%s%03d" % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, sep, ms % 1000)

def to_srt(cues: list[Cue], notes: bool = True) -> str:
    out = []
    for i, c in enumerate(cues, 1):
        body = "\n".join(wrap(c.text.replace("\n", " ")))
        if c.kind == "song" and notes:
            body = "♪ " + body + " ♪"
        if c.translation:
            body += "\n(" + c.translation + ")"
        out.append("%d\n%s --> %s\n%s\n" % (i, _ts(c.start, ","), _ts(c.end, ","), body))
    return "\n".join(out)

def to_vtt(cues: list[Cue]) -> str:
    out = ["WEBVTT", ""]
    for c in cues:
        body = "\n".join(wrap(html.escape(c.text.replace("\n", " "))))
        if c.kind == "song":
            body = "<i>♪ " + body + " ♪</i>"
        if c.translation:
            body += "\n<i>" + html.escape(c.translation) + "</i>"
        out += ["%s --> %s line:88%%" % (_ts(c.start, "."), _ts(c.end, ".")), body, ""]
    return "\n".join(out)

def ass_text(text):
    return str(text).replace('\\', '＼').replace('{', '｛').replace('}', '｝').replace('\n', ' ')


def to_ass(cues: list[Cue], w: int, h: int, style: dict | None = None) -> str:
    st = dict(STYLE, **(style or {}))
    fs, mv = round(h * st["size"]), round(h * st["margin"])
    ol, sh = max(1, round(h * st["outline"] * 1.6)), max(1, round(h * st["shadow"] * 1.6))
    head = ("[Script Info]\nScriptType: v4.00+\nPlayResX: %d\nPlayResY: %d\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n"
            "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
            "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
            "MarginL, MarginR, MarginV, Encoding\n") % (w, h)
    row = "Style: %s,%s,%d,%s,&H000000FF,&HA0000000,&H96000000,0,%d,0,0,100,100,0,0,1,%d,%d,2,%d,%d,%d,1\n"
    head += row % ("Say", st["font"], fs, st["say"], 0, ol, sh, mv, mv, mv)
    head += row % ("Song", st["font"], fs, st["song"], 1, ol, sh, mv, mv, mv)
    head += row % ("Tr", st["font"], round(fs * 0.74), st["tr"], 1, ol, sh, mv, mv, mv)
    head += "\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"

    def t(x):
        cs = int(round(x * 100))
        return "%d:%02d:%02d.%02d" % (cs // 360000, cs // 6000 % 60, cs // 100 % 60, cs % 100)

    ev = []
    for c in cues:
        body = r"\N".join(wrap(ass_text(c.text)))
        if c.kind == "song":
            body = "♪  " + body + "  ♪"
        lift = mv
        if c.translation:
            ev.append("Dialogue: 0,%s,%s,Tr,,0,0,%d,,%s" % (t(c.start), t(c.end), mv, ass_text(c.translation)))
            lift = mv + round(fs * 0.74 * 1.25)
        ev.append("Dialogue: 0,%s,%s,%s,,0,0,%d,,%s" % (t(c.start), t(c.end), "Song" if c.kind == "song" else "Say",
                                                      lift, body))
    return head + "\n".join(ev) + "\n"

def ffmpeg_has_libass(ff: str) -> bool:
    try:
        out = subprocess.run([ff, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=10).stdout
    except Exception:  # noqa: BLE001
        return False
    return bool(re.search(r"^\s*\S+\s+subtitles\s", out, re.M))

def burn(src: str, cues: list[Cue], dst: str, ff: str | None = None, style: dict | None = None) -> str:
    """Burn the cues in with libass (the Mac app's and Pinokio's ffmpeg both
    have it; panel/routes_captions._tools picks one that does). Without it the
    export is refused with a plain message."""
    ff = ff or os.environ.get("LTX_FFMPEG") or shutil.which("ffmpeg")
    src, dst = str(Path(src).resolve()), str(Path(dst).resolve())
    w, h = map(int, subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                    "stream=width,height", "-of", "csv=p=0", src], capture_output=True, text=True,
                                   check=True).stdout.strip().split(",")[:2])
    work = Path(dst).with_suffix(".subs")
    work.mkdir(exist_ok=True)
    enc = ["-c:v", "libx264", "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "copy",
           "-movflags", "+faststart"]
    if ffmpeg_has_libass(ff):
        ass = work / "subs.ass"
        ass.write_text(to_ass(cues, w, h, style), encoding="utf-8")
        subprocess.run([ff, "-nostdin", "-v", "error", "-y", "-i", src,
                        "-vf", "subtitles=subs.ass:fontsdir=/System/Library/Fonts", *enc, dst],
                       cwd=str(work), check=True)
        return "libass"
    raise RuntimeError("This ffmpeg cannot draw captions. Update Phosphene and try again.")

STYLES = {"plain": {}, "cinema": {"size": .041, "margin": .09},
          "large": {"size": .060, "outline": .0035}}


def validate_cues(rows, duration):
    """Reject corrupt edits before they replace a saved document or reach ffmpeg."""
    if not isinstance(rows, list) or len(rows) > 5000:
        raise ValueError("Captions must be a list of at most 5000 lines.")
    out = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Each caption needs text and start and end times.")
        a, b = float(row.get("start", -1)), float(row.get("end", -1))
        if not all(math.isfinite(x) for x in (a, b, duration)) or not 0 <= a < b <= duration + .05:
            raise ValueError("Caption times must be inside the film.")
        text = row.get("text")
        tr = row.get("translation")
        if not isinstance(text, str) or not text.strip() or len(text) > 1000:
            raise ValueError("Each caption needs between 1 and 1000 characters.")
        if tr is not None and (not isinstance(tr, str) or len(tr) > 1000):
            raise ValueError("A translation must be at most 1000 characters.")
        if any(ord(c) < 32 and c not in '\n\t' for c in text + (tr or '')):
            raise ValueError("Caption text contains an unsupported character.")
        if row.get("kind", "say") not in ("say", "song") or not isinstance(row.get("sure", True), bool):
            raise ValueError("Invalid caption kind or confirmation.")
        out.append(Cue(a, b, text.strip(), row.get("kind", "say"), tr,
                       row.get("source", "heard"), row.get("sure", True)))
    out.sort(key=lambda c: c.start)
    if any(a.end > b.start + .001 for a, b in zip(out, out[1:])):
        raise ValueError("Caption lines cannot overlap.")
    return out


def validate_document(doc):
    if doc is None:
        return
    if not isinstance(doc, dict) or doc.get("version") != 1:
        raise ValueError("This caption document is not supported.")
    if doc.get("style", "plain") not in STYLES:
        raise ValueError("Choose a caption style from the list.")
    validate_cues(doc.get("cues"), float(doc.get("duration", 0)))


def plain(clip):
    ear = Ear()
    audio = load_audio(clip)
    heard, language = ear.hear(audio)
    duration = len(audio) / SR
    cues = [c for c in finish(cues_from_heard(heard), duration) if c.end > c.start]
    return {"version": 1, "duration": duration, "language": language,
            "style": "plain", "cues": [asdict(c) for c in cues], "mode": "plain",
            "notice": "No speech was found in this clip." if not cues else ""}


def edit_key(edit):
    """Captions become stale when the picture or mix changes, not when text changes."""
    import hashlib
    import copy
    import storyboard_editor as se
    clean = copy.deepcopy(edit)
    clean.pop('captions', None)
    clean = se.normalise_edit(clean)
    se.heal_subframe_lengths(clean)
    fields = {k: clean.get(k) for k in ("clips", "audio", "audio_tracks", "overlays", "transitions", "settings")}
    return hashlib.sha256(json.dumps(fields, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def write_exports(doc, base):
    validate_document(doc)
    cues = [c for c in validate_cues(doc['cues'], doc['duration']) if c.sure]
    base = Path(base)
    base.with_suffix('.srt').write_text(to_srt(cues), encoding='utf-8')
    base.with_suffix('.vtt').write_text(to_vtt(cues), encoding='utf-8')
    return cues

MODEL_REVISION = 'a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb'
MODEL_FILES = {
    'config.json': 'b34fc29e4e11e0a25e812775dd67f4dd16fc2c8eb43d28ae25ff7d660ecb6379',
    'weights.safetensors': '951ed3fc1203e6a62467abb2144a96ce7eafca8fa77e3704fdb8635ff3e7f8a6',
}


def _cached_snapshot_path(hf_home: str) -> 'Path | None':
    """Check the HF cache directly for the pinned whisper model — no network call.

    Issue #153: snapshot_download(local_files_only=True) still contacts
    huggingface.co/api to verify the revision commit, and that call hangs
    for users whose network blocks huggingface.co.  We bypass it by checking
    the cache directory structure directly.  Returns the snapshot dir when
    both model files are present, None otherwise.
    """
    slug = 'models--' + MODEL.replace('/', '--')
    snap = Path(hf_home) / 'hub' / slug / 'snapshots' / MODEL_REVISION
    try:
        if snap.is_dir() and all((snap / name).is_file() for name in MODEL_FILES):
            return snap
    except OSError:
        pass
    return None


def speech_model():
    """Pinned speech model; never makes a network call when the model is cached."""
    import hashlib
    hf_home = os.environ.get('HF_HOME', str(Path.home() / '.cache/huggingface'))
    marker = Path(hf_home) / ('captions-verified-' + MODEL_REVISION + '.json')

    # Fast path: files are in the HF cache and the stamps marker confirms they
    # have not changed since the last SHA-256 pass.  Return at once — no network.
    path = _cached_snapshot_path(hf_home)
    if path is not None:
        try:
            stamps_now = {name: [str((path / name).resolve()),
                                 (path / name).stat().st_size,
                                 (path / name).stat().st_mtime_ns]
                          for name in MODEL_FILES}
            if json.loads(marker.read_text()) == stamps_now:
                return str(path)
        except (OSError, ValueError):
            pass  # fall through to verify (and rewrite the marker)

    # Slow path: download when the cache is absent.
    if path is None:
        from huggingface_hub import snapshot_download
        from huggingface_hub.errors import LocalEntryNotFoundError
        try:
            path = Path(snapshot_download(MODEL, revision=MODEL_REVISION,
                                          allow_patterns=list(MODEL_FILES),
                                          local_files_only=True))
        except LocalEntryNotFoundError:
            path = Path(snapshot_download(MODEL, revision=MODEL_REVISION,
                                          allow_patterns=list(MODEL_FILES)))

    # Verify files and write (or refresh) the stamps marker.
    stamps = {name: [str((path / name).resolve()),
                     (path / name).stat().st_size,
                     (path / name).stat().st_mtime_ns]
              for name in MODEL_FILES}
    for name, wanted in MODEL_FILES.items():
        digest = hashlib.sha256()
        with (path / name).open('rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                digest.update(chunk)
        if digest.hexdigest() != wanted:
            raise RuntimeError('The speech model failed its file check. Download it again before making captions.')
    marker.parent.mkdir(parents=True, exist_ok=True)
    part = marker.with_suffix('.tmp')
    part.write_text(json.dumps(stamps))
    part.replace(marker)
    return str(path)
