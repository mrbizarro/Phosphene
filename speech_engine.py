"""Speech — text to speech in preset voices or a character's own voice.

The panel-side half of Audio → Speech. Pure logic only (no panel globals), so
it is importable and testable on its own; mlx_ltx_panel.py owns the queue
glue (run_speech_job_inner, the install task) and calls in here.

Engine: Qwen3-TTS 12 Hz 1.7B (Apache-2.0, the Qwen team) through mlx-audio
(MIT), 8-bit MLX conversions by mlx-community, in its own Python 3.12 venv
(`speech-mlx/.venv`; scripts/speech/speech_constraints.txt is the known-good
set). Two checkpoints of the same model:

  customvoice  nine preset speakers + a free-text delivery instruction
  base         a voice cloned from a short clip of someone speaking

Why this model: see docs/SPEECH.md ("Choosing the model"). In one line: the
only candidate that is Apache/MIT end to end, runs natively on MLX, clones
from a few seconds, AND takes emotion as words — at ~4 GB peak, so it runs on
a 16 GB Mac next to the panel.

SAFETY: cloning a voice requires the caller to confirm, per request, that the
voice is their own or that they have the speaker's permission (Phosphene's
acceptable-use policy forbids impersonation). make_job refuses a clone job
without `speech_voice_consent`; the confirmation is written into the output's
sidecar. There are no celebrity presets — the presets are the model's own
fictional speakers.
"""
from __future__ import annotations

from ram_limits import ram_limit
import math
import os
import re
import unicodedata
from pathlib import Path

SPEECH_MIN_RAM_GB = ram_limit("speech.start")
SPEECH_SAMPLE_RATE = 24000
SPEECH_MAX_CHARS = 2000
# Words per second of natural English read speech at Speed 1.0 — the
# dialogue-fit hint ("about 6 s") and the length estimate both use it.
WORDS_PER_SECOND = 2.8
# Measured on an M4 Max (GPU, 8-bit, 2026-10-22; docs/SPEECH.md → Memory and
# speed): a job is ~3 s of process start + model load, then 3.5–5x realtime.
EST_LOAD_SEC = 3.0
EST_SEC_PER_AUDIO_SEC = 0.25
# A lip-sync clip is one LTX window (~10 s at 24 fps, 257 frames max).
LIPSYNC_MAX_SEC = 10.0

ENV_STRIP = ("PYTORCH_ENABLE_MPS_FALLBACK", "PYTORCH_MPS_FAST_MATH")

# The model's own speakers (model card: Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice).
# Fictional voices — no real person is imitated. English speakers first.
PRESETS: tuple[dict, ...] = (
    {"id": "ryan", "label": "Ryan", "sub": "dynamic male voice, strong rhythm", "native": "English"},
    {"id": "aiden", "label": "Aiden", "sub": "sunny American male, clear midrange", "native": "English"},
    {"id": "serena", "label": "Serena", "sub": "warm, gentle young female", "native": "Chinese"},
    {"id": "vivian", "label": "Vivian", "sub": "bright, slightly edgy young female", "native": "Chinese"},
    {"id": "uncle_fu", "label": "Uncle Fu", "sub": "seasoned male, low and mellow", "native": "Chinese"},
    {"id": "dylan", "label": "Dylan", "sub": "youthful male, clear and natural", "native": "Chinese (Beijing)"},
    {"id": "eric", "label": "Eric", "sub": "lively male, slightly husky", "native": "Chinese (Sichuan)"},
    {"id": "ono_anna", "label": "Ono Anna", "sub": "playful female, light and nimble", "native": "Japanese"},
    {"id": "sohee", "label": "Sohee", "sub": "warm female, rich emotion", "native": "Korean"},
)
PRESET_IDS = frozenset(p["id"] for p in PRESETS)

# One-click delivery styles. Each is the instruction text the model reads;
# the box under them takes any other wording ("whispering, like a secret").
STYLES: tuple[dict, ...] = (
    {"id": "natural", "label": "Natural", "instruct": ""},
    {"id": "warm", "label": "Warm", "instruct": "Warm and friendly, smiling while speaking."},
    {"id": "excited", "label": "Excited", "instruct": "Very excited and energetic, fast and bright."},
    {"id": "deadpan", "label": "Deadpan", "instruct": "Dry and deadpan, flat delivery, completely serious."},
    {"id": "dramatic", "label": "Dramatic", "instruct": "Grand and theatrical, like a ringmaster announcing the show."},
    {"id": "whisper", "label": "Whisper", "instruct": "Whispering softly, close to the microphone, secretive."},
    {"id": "sad", "label": "Sad", "instruct": "Sad and quiet, slow, on the edge of tears."},
    {"id": "angry", "label": "Angry", "instruct": "Angry and sharp, forceful, clipped words."},
)
STYLE_BY_ID = {s["id"]: s for s in STYLES}

QWEN_LANGUAGES = ("auto", "english", "chinese", "japanese", "korean", "german",
                  "french", "russian", "portuguese", "spanish", "italian")

CHATTERBOX_LANG_CODES: dict[str, str] = {
    "arabic": "ar",
    "hindi": "hi",
    "urdu": "hi",
    "turkish": "tr",
    "hebrew": "he",
    "dutch": "nl",
    "polish": "pl",
    "swedish": "sv",
    "danish": "da",
    "norwegian": "no",
    "finnish": "fi",
    "greek": "el",
    "malay": "ms",
    "swahili": "sw",
}

LANGUAGES = QWEN_LANGUAGES + tuple(CHATTERBOX_LANG_CODES)

# Map Phosphene delivery styles onto Chatterbox's (exaggeration, cfg_weight).
CHATTERBOX_STYLE_PARAMS: dict[str, tuple[float, float]] = {
    "natural":  (0.50, 0.50),
    "warm":     (0.45, 0.50),
    "excited":  (0.75, 0.35),
    "deadpan":  (0.15, 0.60),
    "dramatic": (0.80, 0.35),
    "whisper":  (0.25, 0.35),
    "sad":      (0.35, 0.40),
    "angry":    (0.75, 0.40),
}
_STYLE_INSTRUCT_TO_ID = {s["instruct"].lower(): s["id"] for s in STYLES if s["instruct"]}


def uses_chatterbox(language: str | None) -> bool:
    return (language or "").strip().lower() in CHATTERBOX_LANG_CODES


def chatterbox_style_params(style: str = "", style_id: str = "") -> tuple[float, float]:
    """Resolve a style chip ID or worded delivery hint into Chatterbox's
    (exaggeration, cfg_weight) pair."""
    sid = (style_id or "").strip().lower()
    raw = (style or "").strip().lower()
    if raw in CHATTERBOX_STYLE_PARAMS:
        return CHATTERBOX_STYLE_PARAMS[raw]
    if raw in _STYLE_INSTRUCT_TO_ID:
        return CHATTERBOX_STYLE_PARAMS[_STYLE_INSTRUCT_TO_ID[raw]]
    if raw:
        for kw, mapped in (
            ("whisper", "whisper"), ("quiet", "whisper"), ("soft", "whisper"),
            ("deadpan", "deadpan"), ("flat", "deadpan"), ("dry", "deadpan"), ("monotone", "deadpan"),
            ("dramatic", "dramatic"), ("theatrical", "dramatic"), ("grand", "dramatic"),
            ("excit", "excited"), ("energetic", "excited"), ("bright", "excited"),
            ("angry", "angry"), ("furious", "angry"), ("sharp", "angry"),
            ("sad", "sad"), ("tear", "sad"), ("tired", "sad"),
            ("warm", "warm"), ("friendly", "warm"), ("smil", "warm"),
        ):
            if kw in raw:
                return CHATTERBOX_STYLE_PARAMS[mapped]
    if sid in CHATTERBOX_STYLE_PARAMS:
        return CHATTERBOX_STYLE_PARAMS[sid]
    return CHATTERBOX_STYLE_PARAMS["natural"]


# ---- Urdu -> Devanagari phonetic bridge (MIT, zero extra dependencies) -------
# Conversational Urdu and Hindi share Hindustani phonology while Chatterbox
# tokenizes Hindustani in Devanagari (`[hi]`). Contextual vowel/digraph rules
# plus a compact high-frequency Hindustani lexicon turn Nastaliq Urdu into
# natural Devanagari while leaving Latin/Devanagari tokens untouched.

_URDU_CHAR_NORM = str.maketrans({
    "\u0643": "\u06a9",  # Arabic kaf -> Urdu keheh ک
    "\u064a": "\u06cc",  # Arabic yeh -> Farsi/Urdu yeh ی
    "\u0649": "\u06cc",  # Alef maksura -> ی
    "\u0647": "\u06c1",  # Arabic heh -> Urdu gol heh ہ
    "\u0629": "\u06c1",  # Teh marbuta -> ہ
    "\u0623": "\u0627",  # Alef with hamza above -> ا
    "\u0625": "\u0627",  # Alef with hamza below -> ا
    "\u0624": "\u0648",  # Waw with hamza -> و
    "\u06c0": "\u06c1",  # Heh with yeh above -> ہ
    "\u06c2": "\u06c1",  # Heh goal with hamza -> ہ
    "\u06c3": "\u06c1",  # Teh marbuta goal -> ہ
    "\u06d4": "।",       # Urdu full stop ۔ -> Devanagari danda
    "\u060c": ",",       # Arabic/Urdu comma ،
    "\u061f": "?",       # Arabic/Urdu question mark ؟
    "\u061b": ";",       # Arabic/Urdu semicolon ؛
    "\u066a": "%",
    "\u06f0": "0", "\u06f1": "1", "\u06f2": "2", "\u06f3": "3", "\u06f4": "4",
    "\u06f5": "5", "\u06f6": "6", "\u06f7": "7", "\u06f8": "8", "\u06f9": "9",
    "\u0660": "0", "\u0661": "1", "\u0662": "2", "\u0663": "3", "\u0664": "4",
    "\u0665": "5", "\u0666": "6", "\u0667": "7", "\u0668": "8", "\u0669": "9",
})

_URDU_DIACRITICS = frozenset("\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\u0653\u0654\u0655\u0670")

_URDU_ASPIRATES: dict[str, str] = {
    "ب": "भ", "پ": "फ", "ت": "थ", "ٹ": "ठ",
    "ج": "झ", "چ": "छ", "د": "ध", "ڈ": "ढ",
    "ڑ": "ढ़", "ک": "ख", "گ": "घ",
}

_URDU_CONSONANTS: dict[str, str] = {
    "ب": "ब", "پ": "प", "ت": "त", "ٹ": "ट", "ث": "स",
    "ج": "ज", "چ": "च", "ح": "ह", "خ": "ख़",
    "د": "द", "ڈ": "ड", "ذ": "ज़", "ر": "र", "ڑ": "ड़",
    "ز": "ज़", "ژ": "झ़", "س": "स", "ش": "श",
    "ص": "स", "ض": "ज़", "ط": "त", "ظ": "ज़",
    "غ": "ग़", "ف": "फ़", "ق": "क़", "ک": "क", "گ": "ग",
    "ل": "ल", "م": "म", "ن": "न", "ھ": "ह",
}

# High-frequency Urdu words whose unwritten short vowels (u/i/ai/au) or Arabic
# sun-letter assimilations benefit from exact Hindustani spelling.
_URDU_LEXICON: dict[str, str] = {
    "السلام": "अस्सलाम", "علیکم": "अलैकुम", "وعلیکم": "वअलैकुम", "سلام": "सलाम",
    "شکریہ": "शुक्रिया", "خوش": "ख़ुश", "آمدید": "आमदीद", "اردو": "उर्दू", "ہندی": "हिंदी",
    "ہے": "है", "ہیں": "हैं", "ہوں": "हूँ", "ہو": "हो", "ہوتا": "होता", "ہوتی": "होती", "ہوتے": "होते",
    "تھا": "था", "تھی": "थी", "تھے": "थे", "تھیں": "थीं",
    "میں": "मैं", "ہم": "हम", "تم": "तुम", "آپ": "आप", "یہ": "यह", "وہ": "वह",
    "اس": "इस", "ان": "उन", "کس": "किस", "کن": "किन", "جن": "जिन", "جس": "जिस",
    "کا": "का", "کی": "की", "کے": "के", "کو": "को", "سے": "से", "پر": "पर", "تک": "तक",
    "اور": "और", "یا": "या", "بھی": "भी", "تو": "तो", "ہی": "ही",
    "کیا": "क्या", "کیوں": "क्यों", "کیسے": "कैसे", "کہاں": "कहाँ", "کب": "कब", "کون": "कौन",
    "یہاں": "यहाँ", "وہاں": "वहाँ", "جہاں": "जहाँ",
    "نہیں": "नहीं", "نہ": "न", "مت": "मत",
    "بہت": "बहुत", "کچھ": "कुछ", "سب": "सब", "ہر": "हर", "صرف": "सिर्फ़",
    "اب": "अब", "جب": "जब", "تب": "तब", "ابھی": "अभी", "کبھی": "कभी", "سبھی": "सभी",
    "اگر": "अगर", "مگر": "मगर", "لیکن": "लेकिन", "کیونکہ": "क्योंकि", "تاکہ": "ताकि", "بلکہ": "बल्कि",
    "لیے": "लिए", "لئے": "लिए", "ساتھ": "साथ", "بعد": "बाद", "پہلے": "पहले",
    "مکمل": "मुकम्मल", "طور": "तौर", "طرح": "तरह", "بالکل": "बिलकुल", "فوراً": "फ़ौरन",
    "آف": "ऑफ़", "لائن": "लाइन", "آن": "ऑन", "میک": "मैक",
    "ویڈیو": "वीडियो", "آڈیو": "ऑडियो", "سٹوڈیو": "स्टूडियो", "اسٹوڈیو": "स्टूडियो",
    "فاسفین": "फ़ॉस्फ़ीन", "فوسفین": "फ़ॉस्फ़ीन",
    "آواز": "आवाज़", "زبان": "ज़बान", "دنیا": "दुनिया", "ملک": "मुल्क", "وقت": "वक़्त",
    "دل": "दिल", "دن": "दिन", "پھر": "फिर", "خدا": "ख़ुदा", "محبت": "मोहब्बत",
    "دوست": "दोस्त", "شہر": "शहर", "پاکستان": "पाकिस्तान", "ہندوستان": "हिंदुस्तान",
    "پھول": "फूल", "دھوپ": "धूप",
    "جیسے": "जैसे", "ویسے": "वैसे", "ایسا": "ऐसा", "ایسے": "ऐसे", "ایسی": "ऐसी",
}

_URDU_WORD_RE = re.compile(r"[\u0610-\u061a\u0620-\u065f\u0670-\u06d3\u06d5-\u06ef]+")
_URDU_VOWEL_LETTERS = frozenset("اآویےئ")
_URDU_STOPS = frozenset({
    "ب", "بھ", "پ", "پھ", "ت", "تھ", "ٹ", "ٹھ",
    "ج", "جھ", "چ", "چھ", "د", "دھ", "ڈ", "ڈھ",
    "ک", "کھ", "گ", "گھ",
})
_ABOVE_MATRAS = frozenset("िीेैोौंईएऐओऔ")


def _urdu_word_to_devanagari(word: str) -> str:
    if word in _URDU_LEXICON:
        return _URDU_LEXICON[word]
    bare = "".join(ch for ch in word if ch not in _URDU_DIACRITICS)
    if bare in _URDU_LEXICON and "\u064b" not in word:
        return _URDU_LEXICON[bare]

    # Group base letters (merging Do-Chashmi Heh aspiration digraphs) with trailing diacritics.
    units: list[tuple[str, str]] = []
    i, n = 0, len(word)
    while i < n:
        ch = word[i]
        if ch in _URDU_DIACRITICS:
            if units:
                units[-1] = (units[-1][0], units[-1][1] + ch)
            i += 1
            continue
        diac = ""
        j = i + 1
        while j < n and word[j] in _URDU_DIACRITICS:
            diac += word[j]
            j += 1
        if ch in _URDU_ASPIRATES and j < n and word[j] == "ھ":
            j += 1
            while j < n and word[j] in _URDU_DIACRITICS:
                diac += word[j]
                j += 1
            units.append((ch + "ھ", diac))
        else:
            units.append((ch, diac))
        i = j

    if not units:
        return ""

    out: list[str] = []
    prev_bare_consonant = False
    u_len = len(units)
    idx = 0
    while idx < u_len:
        ch, diac = units[idx]
        nxt = units[idx + 1][0] if idx + 1 < u_len else ""

        # 1. Word-initial vowel carriers (ا, آ, ع, ے)
        if idx == 0 and ch in ("ا", "آ", "ع", "ے"):
            if ch == "آ":
                out.append("आ")
            elif ch == "ے":
                out.append("ए")
            elif nxt == "ے":
                out.append("ऐ" if "\u064e" in diac else "ए")
                idx += 2
                prev_bare_consonant = False
                continue
            elif nxt == "ی" and (idx + 2 >= u_len or units[idx + 2][0] not in ("ا", "آ", "و", "ے")):
                out.append("ऐ" if "\u064e" in diac else "इ" if "\u0650" in diac else "ई")
                idx += 2
                prev_bare_consonant = False
                continue
            elif nxt == "و" and (idx + 2 >= u_len or units[idx + 2][0] not in ("ا", "آ", "ی", "ے")):
                out.append("औ" if "\u064e" in diac else "ऊ" if "\u064f" in diac else "ओ")
                idx += 2
                prev_bare_consonant = False
                continue
            elif ch == "ع" and nxt == "ا":
                out.append("आ")
                idx += 2
                prev_bare_consonant = False
                continue
            elif "\u064f" in diac:
                out.append("उ")
            elif "\u0650" in diac:
                out.append("इ")
            else:
                out.append("अ")
            prev_bare_consonant = False
            idx += 1
            continue

        # 2. Aspirated consonant digraphs (بھ, پھ, کھ, ...)
        if len(ch) == 2 and ch.endswith("ھ") and ch[0] in _URDU_ASPIRATES:
            dev = _URDU_ASPIRATES[ch[0]]
            if "\u0651" in diac:
                out.append(dev + "्" + dev)
            else:
                out.append(dev)
            prev_bare_consonant = True
        # 3. Alif / Alif Madda (medial/final)
        elif ch in ("ا", "آ"):
            if "\u064b" in diac:
                out.append("न")
                prev_bare_consonant = False
            elif prev_bare_consonant:
                out.append("ा")
                prev_bare_consonant = False
            else:
                out.append("आ")
                prev_bare_consonant = False
        # 4. Hamza on Yeh (ئ)
        elif ch == "ئ":
            if nxt == "ی":
                out.append("ी" if prev_bare_consonant else "ई")
                prev_bare_consonant = False
                idx += 2
                continue
            if nxt == "ے":
                out.append("े" if prev_bare_consonant else "ए")
                prev_bare_consonant = False
                idx += 2
                continue
            out.append("ि" if prev_bare_consonant else "इ")
            prev_bare_consonant = False
        # 5. Standalone Hamza (ء) or medial/final Ain (ع)
        elif ch == "ء":
            prev_bare_consonant = False
        elif ch == "ع":
            if prev_bare_consonant and nxt not in _URDU_VOWEL_LETTERS:
                out.append("ा")
                prev_bare_consonant = False
            elif not prev_bare_consonant:
                out.append("अ")
                prev_bare_consonant = False
        # 6. Waw (و): consonant 'व' initially / adjacent to vowels, else vowel 'ो'/'ू'/'ौ'
        elif ch == "و":
            if idx == 0 or not prev_bare_consonant or nxt in ("ا", "آ", "ی", "ے"):
                out.append("व")
                prev_bare_consonant = True
            else:
                prev_diac = units[idx - 1][1]
                out.append("ौ" if "\u064e" in prev_diac else "ू" if "\u064f" in prev_diac else "ो")
                prev_bare_consonant = False
        # 7. Choti Ye (ی): consonant 'य' initially / after vowel, 'िय' before vowel, else 'ी'
        elif ch == "ی":
            if idx == 0 or not prev_bare_consonant:
                out.append("य")
                prev_bare_consonant = True
            elif nxt in ("ا", "آ", "و"):
                out.append("िय")
                prev_bare_consonant = True
            else:
                prev_diac = units[idx - 1][1]
                out.append("ै" if "\u064e" in prev_diac else "ी")
                prev_bare_consonant = False
        # 8. Bari Ye (ے)
        elif ch == "ے":
            if prev_bare_consonant:
                prev_diac = units[idx - 1][1]
                out.append("ै" if "\u064e" in prev_diac else "े")
            else:
                out.append("ए")
            prev_bare_consonant = False
        # 9. Gol Heh (ہ): word-final after bare consonant in multi-letter words is '-a' (ा)
        elif ch == "ہ":
            if idx == u_len - 1 and u_len >= 3 and prev_bare_consonant:
                out.append("ा")
                prev_bare_consonant = False
            else:
                out.append("ह")
                prev_bare_consonant = True
        # 10. Noon Ghunna (ں) or homorganic nasal Noon (ن) before a stop/affricate
        elif ch == "ں":
            last_ch = out[-1][-1] if out and out[-1] else ""
            out.append("ं" if (prev_bare_consonant or last_ch in _ABOVE_MATRAS) else "ँ")
            prev_bare_consonant = False
        elif (ch == "ن" and not diac and nxt in _URDU_STOPS
              and (prev_bare_consonant or (idx == 1 and out and out[0] in ("अ", "इ", "उ")))):
            out.append("ं")
            prev_bare_consonant = False
        # 11. Standard Urdu consonants
        elif ch in _URDU_CONSONANTS:
            dev = _URDU_CONSONANTS[ch]
            if "\u0651" in diac:
                out.append(dev + "्" + dev)
            else:
                out.append(dev)
            prev_bare_consonant = True
        else:
            out.append(ch)
            prev_bare_consonant = False

        # Apply explicit short-vowel / virama diacritics on consonants when not consumed by matras
        if prev_bare_consonant and diac:
            if "\u0652" in diac:
                out.append("्")
                prev_bare_consonant = False
            elif "\u0670" in diac:
                out.append("ा")
                prev_bare_consonant = False
            elif "\u0650" in diac and nxt not in ("ی", "ے"):
                out.append("ि")
                prev_bare_consonant = False
            elif "\u064f" in diac and nxt != "و":
                out.append("ु")
                prev_bare_consonant = False

        idx += 1

    return "".join(out)


def urdu_to_devanagari(text: str) -> str:
    """Deterministic Perso-Arabic/Nastaliq Urdu -> Devanagari phonetic mapper.
    Leaves Latin, Devanagari, digits, and non-Urdu scripts untouched."""
    if not text:
        return ""
    norm = text.replace("\u0640", "").translate(_URDU_CHAR_NORM)
    return _URDU_WORD_RE.sub(lambda m: _urdu_word_to_devanagari(m.group(0)), norm)


class SpeechRequestError(ValueError):
    """A speech request that cannot be queued as asked (400, plain words)."""


def _v(form: dict, key: str, default: str = "") -> str:
    v = form.get(key, default)
    if isinstance(v, list):
        v = v[0] if v else default
    return str(v if v is not None else default).strip()


def _truthy(s: str) -> bool:
    return s.lower() in ("1", "true", "yes", "on")


def speech_params(form: dict, normalize_path=lambda p: p) -> dict:
    """The explicit allowlist (queue construction, dispatch, replays).
    Every field a job can carry is named here; anything else is dropped."""
    text = _v(form, "speech_text").replace("\r\n", "\n")
    kind = _v(form, "speech_voice_kind", "preset")
    kind = kind if kind in ("preset", "character", "clip") else "preset"
    style_id = _v(form, "speech_style", "natural")
    style_id = style_id if style_id in STYLE_BY_ID else "natural"
    instruct = _v(form, "speech_instruct")[:300]
    try:
        speed = float(_v(form, "speech_speed", "1.0") or 1.0)
    except ValueError:
        speed = 1.0
    try:
        seed = int(_v(form, "speech_seed", "-1") or -1)
    except ValueError:
        seed = -1
    lang = _v(form, "speech_language", "english").lower()
    return {
        "mode": "speech", "engine": "speech",
        "speech_text": text[:SPEECH_MAX_CHARS + 1],
        "speech_voice_kind": kind,
        "speech_voice": _v(form, "speech_voice").lower()[:64],
        # A character id (trigger) or an uploaded clip path. Resolved and
        # checked by validate_speech(); the job stores the resolved path.
        "speech_character": _v(form, "speech_character")[:64],
        "speech_ref_audio": normalize_path(_v(form, "speech_ref_audio")),
        "speech_ref_text": _v(form, "speech_ref_text")[:600],
        "speech_style": style_id,
        "speech_instruct": instruct,
        "speech_speed": max(0.5, min(2.0, speed)),
        "speech_language": lang if lang in LANGUAGES else "english",
        "speech_seed": max(-1, min(2**31 - 1, seed)),
        "speech_title": _v(form, "speech_title")[:120],
        "speech_voice_consent": _truthy(_v(form, "speech_voice_consent")),
    }


def instruction_for(p: dict) -> str:
    """The delivery instruction the preset model reads: the typed one wins,
    else the picked style's. Clones take none (the Base model has no
    instruction input — delivery follows the clip and the punctuation)."""
    if p.get("speech_voice_kind") != "preset":
        return ""
    return (p.get("speech_instruct") or STYLE_BY_ID.get(p.get("speech_style") or "", {}).get("instruct") or "").strip()


_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")


def words(text: str) -> int:
    """Word count for duration estimation across Latin, Arabic/Urdu/Hebrew,
    Devanagari/Indic (where matras/virama are Mn/Mc marks outside Python's \\w),
    and unspaced CJK scripts."""
    if not text:
        return 0
    cjk = len(_CJK_RE.findall(text))
    non_cjk = _CJK_RE.sub(" ", text)
    # Strip combining marks (Devanagari matras/virama, Arabic tashkeel, Hebrew
    # niqqud, ZWNJ/ZWJ) so a single Indic/Arabic word isn't split into syllables.
    base = "".join(ch for ch in non_cjk if unicodedata.category(ch) not in ("Mn", "Mc", "Cf"))
    spaced = len(re.findall(r"[\w']+", base))
    return spaced + (math.ceil(cjk / 2.0) if cjk else 0)


def estimate(text: str, speed: float = 1.0, speed_factor: float = 1.0) -> dict:
    """Audio length from the word count, wall time from the measured rate.
    Always labelled an estimate."""
    spoken = words(text) / WORDS_PER_SECOND if text else 0.0
    # The model always speaks at its own pace; Speed is an ffmpeg tempo pass
    # afterwards, so it changes the file's length, not the time to make it.
    audio = spoken / max(0.5, speed)
    wall = (EST_LOAD_SEC + spoken * EST_SEC_PER_AUDIO_SEC) * speed_factor
    return {"audio_sec": round(audio, 1), "eta_sec": round(wall), "lipsync_fits": audio <= LIPSYNC_MAX_SEC}


def validate_speech(p: dict, characters: list[dict]) -> dict:
    """Refuse what would render something else, before it is queued.
    Returns the params with the reference clip resolved for clone kinds."""
    text = p.get("speech_text") or ""
    if not text.strip():
        raise SpeechRequestError("Write the line to speak.")
    if len(text) > SPEECH_MAX_CHARS:
        raise SpeechRequestError(f"The script is longer than {SPEECH_MAX_CHARS} characters. Split it into shorter takes.")
    kind = p["speech_voice_kind"]
    if kind == "preset":
        allowed = PRESET_IDS | ({"default", "chatterbox"} if uses_chatterbox(p.get("speech_language")) else set())
        if p["speech_voice"] not in allowed:
            raise SpeechRequestError("Pick one of the voices in the list.")
        return {**p, "speech_ref_audio": "", "speech_ref_text": ""}
    # A cloned voice. The confirmation is not optional and is asked per job.
    if not p.get("speech_voice_consent"):
        raise SpeechRequestError(
            "Cloning a voice needs your confirmation that it is your own voice or that you "
            "have the speaker's permission. Tick the box under the voice, then Generate again.")
    if kind == "character":
        cid = p.get("speech_character") or ""
        ch = next((c for c in characters if c.get("id") == cid), None)
        if ch is None:
            raise SpeechRequestError(f"There is no character called {cid or '(none)'} on this Mac.")
        ref = ch.get("voice_sample") or ""
        if not ref or not Path(ref).is_file():
            raise SpeechRequestError(
                f"{ch.get('name') or cid} has no voice sample. Add one in Train, or pick a preset voice.")
        return {**p, "speech_ref_audio": ref, "speech_voice": "", "speech_character_name": ch.get("name") or cid}
    ref = p.get("speech_ref_audio") or ""
    if not ref:
        raise SpeechRequestError("Add a short clip of the voice (5 to 20 seconds of clear speech).")
    if not Path(ref).is_file():
        raise SpeechRequestError(f"There is no audio file at {ref}.")
    if Path(ref).suffix.lower() not in (".wav", ".mp3", ".m4a", ".flac", ".aac", ".ogg", ".mp4", ".mov"):
        raise SpeechRequestError("The voice clip must be an audio file (WAV, MP3, M4A or FLAC).")
    return {**p, "speech_voice": "", "speech_character": ""}


def child_env(base: dict | None = None, path: str | None = None) -> dict:
    """The runner's env, decided rather than inherited (phosphene-release §0)."""
    env = {k: v for k, v in (base if base is not None else os.environ).items()
           if k not in ENV_STRIP and k not in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV")}
    env["PYTHONUNBUFFERED"] = "1"
    env["HF_HUB_OFFLINE"] = "1"          # weights are local; never fetch at render time
    env["TOKENIZERS_PARALLELISM"] = "false"
    if path is not None:
        env["PATH"] = path
    return env


def argv(python: Path, runner: Path, models: Path, p: dict, text_file: Path, ref_audio: Path | None,
         out: Path) -> list[str]:
    kind = "preset" if p["speech_voice_kind"] == "preset" else "clone"
    cmd = [str(python), str(runner), "--pack", str(models), "--kind", kind,
           "--language", p["speech_language"], "--speed", f"{p['speech_speed']:.2f}",
           "--seed", str(p["speech_seed"]), "--text-file", str(text_file), "--out", str(out)]
    if kind == "preset":
        cmd += ["--voice", p["speech_voice"]]
        style = instruction_for(p)
        if style:
            cmd += ["--style", style]
    else:
        cmd += ["--ref-audio", str(ref_audio)]
        if p.get("speech_ref_text"):
            cmd += ["--ref-text", p["speech_ref_text"]]
    return cmd


_LINE_RE = re.compile(r"^\[speech\] (stage|line|done|error)\s*(.*)$")


def progress(line: str) -> dict | None:
    """Decode the runner's protocol for the Now card."""
    m = _LINE_RE.match(line.strip())
    if not m:
        return None
    kind, rest = m.group(1), m.group(2).strip()
    if kind == "stage":
        return {"phase": rest, "phase_label": {"load": "Loading the voice model",
                                               "write": "Writing the WAV"}.get(rest, rest), "pct": 5 if rest == "load" else 95}
    if kind == "line":
        try:
            i, n = (int(x) for x in rest.split("/"))
        except ValueError:
            return None
        return {"phase": "speak", "phase_label": f"Speaking line {i} of {n}" if n > 1 else "Speaking",
                "pct": int(10 + 80 * (i - 1) / max(1, n))}
    if kind == "done":
        return {"phase": "done", "phase_label": "Done", "pct": 100}
    return {"phase": "error", "phase_label": rest[:200], "pct": 0}


def output_stem(p: dict, stamp: str, slug: str) -> str:
    return f"speech_{stamp}_{slug}" if slug else f"speech_{stamp}"


def voice_label(p: dict) -> str:
    kind = p.get("speech_voice_kind")
    if kind == "preset":
        if uses_chatterbox(p.get("speech_language")):
            return "Chatterbox"
        return next((x["label"] for x in PRESETS if x["id"] == p.get("speech_voice")), p.get("speech_voice") or "")
    if kind == "character":
        return p.get("speech_character_name") or p.get("speech_character") or "character"
    return "your clip"


def voices_payload(characters: list[dict]) -> dict:
    """What the voice picker offers. Characters appear only when they carry a
    voice sample (the clip is what the model clones from)."""
    return {
        "presets": list(PRESETS),
        "styles": [{"id": s["id"], "label": s["label"], "instruct": s["instruct"]} for s in STYLES],
        "characters": [{"id": c["id"], "name": c.get("name") or c["id"],
                        "has_sample": bool(c.get("voice_sample"))}
                       for c in characters if c.get("voice_sample")],
        "languages": list(LANGUAGES),
        "multilingual_languages": list(CHATTERBOX_LANG_CODES),
    }
