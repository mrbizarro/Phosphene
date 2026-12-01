"""One human title for a clip/job, derived from its prompt at read time.

Shared rule (Studio server, Remote API, and mirrored in webapp/js/queue.js
displayTitle() and the iPhone app's ClipTitle): prefer a user-set label; else
strip the H3 structured-prompt scaffolding and take the first sentence of the
scene, trimmed to ~60 chars at a word boundary. Display only: never written
back to prompts, sidecars or file names.
"""
from __future__ import annotations

import json
import re

TITLE_MAX = 60

_FIELDS = re.compile(
    r"\b(?:integrated_multimodal_description|overall_soundscape|non_diegetic_music|"
    r"summary|high_level_description)\s*:", re.I)
_SHOT = re.compile(r"\[\s*Shot\s*\d+\s*\]", re.I)
_TIMESTAMP = re.compile(r"\bAt\s+\d{1,2}:\d{2}(?:\.\d+)?\s*,", re.I)
_SPEAKER = re.compile(r"\(\s*S\d+\s*\)")
_REFTAG = re.compile(r"<\s*(?:Picture|Image|Audio|Video)\s*\d+\s*>(?:\s*\(from[^)]*\))?", re.I)
_DIALOGUE = re.compile(r"<d>[\s\S]*?</d>", re.I)
_LINE = re.compile(r"([\s:,;]*)<d>([\s\S]*?)</d>", re.I)
_ALIGN = re.compile(r"^\s*For the target video, at 0(?:\.0+)? seconds[^\n]*\n?", re.I)
# "vh5tape, worn VHS tape recording..." : a LoRA trigger lead-in, not the scene.
_TRIGGER_LEAD = re.compile(r"^[A-Za-z]*\d[A-Za-z0-9_]*\s*,|^[a-z0-9_]*trn\s*,", re.I)


_STYLE_LEAD = re.compile(
    r"^(?:live-action(?:-style [a-z]+)?|cinematic|animated|photorealistic|vintage film|"
    r"warm film look|film look)\s*,\s*", re.I)
# A sentence that only names the look ("..., shot on VHS", "warm film look").
_STYLE_ONLY = re.compile(r"(?:shot on [A-Za-z0-9 ]{2,20}|film look|film grain|vhs look|tape damage|tape recording)$", re.I)


def _clean(t: str) -> str:
    t = _ALIGN.sub(" ", t)
    for rx in (_FIELDS, _SHOT, _TIMESTAMP, _SPEAKER, _REFTAG):
        t = rx.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip(" :;-")


# Chinese and Japanese end a sentence with 。！？ and no space after it. Not
# inside a quote (「また会おう。」と言った), the same as ASCII, where `."` is
# never followed by the space a split needs.
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+|(?<=[。！？])(?![。！？」』”’\"'）)])\s*")
_SENT_END = ".!?。！？"
# The short-sentence skip below ("Soft light.", "Wow!") counts characters. A
# Chinese or Japanese character or a Hangul syllable carries what two or three
# Latin letters do, so it counts twice: 女性が浜辺を歩いている and 여자가 웃는다
# are whole first sentences, not bare lead-ins. Hangul Syllables only: a
# conjoining Jamo (U+1100) is a third of a syllable, and a compatibility Jamo
# (U+3130, ㅋㅋ) a lone letter.
_WIDE = re.compile(
    r"[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]")


def _width(t: str) -> int:
    return len(t) + len(_WIDE.findall(t))


def _sentences(t: str) -> list[str]:
    return [s.strip() for s in _SENT_SPLIT.split(t) if s.strip()]


def _drop_dialogue(t: str) -> str:
    """The prompt without its <d>…</d> lines.

    A line that ends its sentence ("says <d>We have to go.</d> She runs")
    leaves a sentence break behind, or the next sentence is glued onto the
    title ("…says She runs"). Only a capital letter after the line says a new
    sentence starts: "whispers <d>run.</d> and turns away", or Korean and
    Japanese, where the verb follows the line (<d>가자.</d>라고 말한다), keep
    the space they had.
    """
    def repl(m):
        lead, line = m.group(1), m.group(2)
        before = _clean(_DIALOGUE.sub(" ", m.string[:m.start()]))
        after = m.string[m.end():].lstrip()
        if (before and re.search(r"[.!?。！？][\"'”’」』]*\s*$", line)
                and after[:1].isupper()):
            return ". "
        return lead + " "
    return _LINE.sub(repl, t)


def _trim(t: str, limit: int) -> str:
    if len(t) <= limit:
        return t
    cut = t[:limit + 1]
    sp = cut.rfind(" ")
    cut = cut[:sp] if sp >= limit * 0.5 else t[:limit]
    return cut.rstrip(" ,;:-.") + "…"


def _ideogram_description(prompt: str):
    """high_level_description of an Ideogram 4 caption, else None.

    Layout mode sends the structured caption as its prompt, a JSON string
    (ideogram_caption.build_caption). Same test as webapp/js/queue.js
    _parseIdeoCaption, so the title is the readable line, never raw JSON.
    """
    t = prompt.strip()
    if not t.startswith("{"):
        return None
    try:
        cap = json.loads(t)
    except (ValueError, RecursionError):
        return None
    if isinstance(cap, dict) and isinstance(cap.get("high_level_description"), str):
        return cap["high_level_description"]
    return None


def display_title(prompt, label=None, limit: int = TITLE_MAX) -> str:
    lab = re.sub(r"\s+", " ", str(label or "")).strip()
    if lab:
        return _trim(lab, limit)
    orig = str(prompt or "")
    ideo = _ideogram_description(orig)
    if ideo is not None:
        orig = ideo
    t = _clean(_drop_dialogue(orig))
    if not t:
        inner = " ".join(re.findall(r"<d>([\s\S]*?)</d>", orig, re.I))
        t = _clean(re.sub(r"^\s*\[[A-Za-z ]+\]\s*", "", inner))
    if not t:
        return ""
    sents = _sentences(t)
    first = ""
    for i, sent in enumerate(sents):
        cand = sent.rstrip(_SENT_END)
        while _STYLE_LEAD.match(cand):
            cand = _STYLE_LEAD.sub("", cand, 1)
        last = i == len(sents) - 1
        cand = _TRIGGER_LEAD.sub("", cand, 1).strip()
        if not last and (_STYLE_ONLY.search(cand) or _width(cand) < 12):
            continue
        first = cand
        break
    first = first or sents[0].rstrip(_SENT_END)
    if first and first[0].islower():
        first = first[0].upper() + first[1:]
    return _trim(first, limit)
