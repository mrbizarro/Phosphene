"""Caption verification and Magic Prompt JSON helpers for Ideogram 4.6 Dev.

Supports both:
  - Text-to-image structured JSON captions (``high_level_description``,
    optional ``style_description``, required ``compositional_deconstruction``)
  - Image-to-image instruction captions (``{"instruction_caption": {...}}``)
  - Plain natural-language prompts (passed through unchecked, natively
    understood by Ideogram 4.6 Dev)
"""
from __future__ import annotations

import json
import math
import re
from typing import Any

_NON_ASCII_ESCAPE_RE = re.compile(
    r"\\u(?:00[89a-fA-F][0-9a-fA-F]|0[1-9a-fA-F][0-9a-fA-F]{2}|[1-9a-fA-F][0-9a-fA-F]{3})"
)
_STRICT_HEX_RE = re.compile(r"^#[0-9A-F]{6}$")

TOP_LEVEL_T2I_KEYS = frozenset({"high_level_description", "style_description", "compositional_deconstruction"})
STYLE_ORDER_PHOTO = ("aesthetics", "lighting", "photo", "medium", "color_palette")
STYLE_ORDER_ART = ("aesthetics", "lighting", "medium", "art_style", "color_palette")
STYLE_KNOWN_KEYS = frozenset({"aesthetics", "lighting", "photo", "art_style", "medium", "color_palette"})
COMP_ORDER = ("background", "elements")
ELEMENT_ORDER_OBJ = ("type", "bbox", "desc", "color_palette")
ELEMENT_ORDER_TEXT = ("type", "bbox", "text", "desc", "color_palette")
ELEMENT_KNOWN_KEYS = frozenset({"type", "bbox", "text", "desc", "color_palette"})
INSTRUCTION_KEY_ORDER = (
    "high_level_instruction",
    "content_change_instructions",
    "content_that_stay_the_same",
    "style_change_instructions",
    "style_that_stay_the_same",
)
INSTRUCTION_ENTRY_ORDER = ("type", "desc")
MAX_ASPECT_QUOTIENT = 6


def is_json_prompt(text: str) -> bool:
    return (text or "").lstrip().startswith("{")


def strip_code_fences(text: str) -> str:
    s = (text or "").strip()
    if not s.startswith("```"):
        return s
    lines = s.splitlines()
    if lines and lines[0].startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].strip() == "```":
        lines = lines[:-1]
    return "\n".join(lines).strip()


def lowest_terms_aspect(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        raise ValueError(f"image size must be positive, got {width}x{height}")
    if width > MAX_ASPECT_QUOTIENT * height:
        return f"{MAX_ASPECT_QUOTIENT}:1"
    if height > MAX_ASPECT_QUOTIENT * width:
        return f"1:{MAX_ASPECT_QUOTIENT}"
    g = math.gcd(width, height) or 1
    return f"{width // g}:{height // g}"


def _check_palette(palette: Any, path: str, max_len: int, out: list[str]) -> None:
    if not isinstance(palette, list):
        out.append(f"{path}: expected a list")
        return
    if len(palette) > max_len:
        out.append(f"{path}: too many colors ({len(palette)} > {max_len})")
        return
    for i, c in enumerate(palette):
        if not (isinstance(c, str) and _STRICT_HEX_RE.match(c)):
            out.append(f"{path}[{i}]: '{c}' is not an uppercase #RRGGBB hex color")


def verify_caption_dict(cap: Any) -> list[str]:
    """Validate either a T2I JSON caption or an I2I ``instruction_caption`` dict."""
    issues: list[str] = []
    if not isinstance(cap, dict):
        return [f"root: expected a JSON object, got {type(cap).__name__}"]

    if "instruction_caption" in cap:
        extra = [k for k in cap if k != "instruction_caption"]
        if extra:
            issues.append(f"root: unknown keys {extra} alongside instruction_caption")
        ic = cap["instruction_caption"]
        if not isinstance(ic, dict):
            issues.append("instruction_caption: expected an object")
            return issues
        missing = [k for k in INSTRUCTION_KEY_ORDER if k not in ic]
        if missing:
            issues.append(f"instruction_caption: missing required keys {missing}")
            return issues
        present = tuple(k for k in ic if k in INSTRUCTION_KEY_ORDER)
        if present != INSTRUCTION_KEY_ORDER:
            issues.append(f"instruction_caption: key order {present}, expected {INSTRUCTION_KEY_ORDER}")
        extra_ic = [k for k in ic if k not in INSTRUCTION_KEY_ORDER]
        if extra_ic:
            issues.append(f"instruction_caption: unknown keys {extra_ic}")
        if not isinstance(ic["high_level_instruction"], str):
            issues.append("instruction_caption.high_level_instruction: must be a string")
        for key in INSTRUCTION_KEY_ORDER[1:]:
            arr = ic[key]
            if not isinstance(arr, list):
                issues.append(f"instruction_caption.{key}: must be a list")
                continue
            for i, entry in enumerate(arr):
                p = f"instruction_caption.{key}[{i}]"
                if not isinstance(entry, dict):
                    issues.append(f"{p}: must be an object")
                    continue
                miss_e = [k for k in INSTRUCTION_ENTRY_ORDER if k not in entry]
                if miss_e:
                    issues.append(f"{p}: missing keys {miss_e}")
                    continue
                pres_e = tuple(k for k in entry if k in INSTRUCTION_ENTRY_ORDER)
                if pres_e != INSTRUCTION_ENTRY_ORDER:
                    issues.append(f"{p}: key order {pres_e}, expected {INSTRUCTION_ENTRY_ORDER}")
                extra_e = [k for k in entry if k not in INSTRUCTION_ENTRY_ORDER]
                if extra_e:
                    issues.append(f"{p}: unknown keys {extra_e}")
                for f in INSTRUCTION_ENTRY_ORDER:
                    if not isinstance(entry[f], str):
                        issues.append(f"{p}.{f}: must be a string")
        return issues

    unknown_root = [k for k in cap if k not in TOP_LEVEL_T2I_KEYS]
    if unknown_root:
        issues.append(f"root: unknown keys {unknown_root}")

    if "high_level_description" in cap and not isinstance(cap["high_level_description"], str):
        issues.append("high_level_description: must be a string")

    if "style_description" in cap:
        sd = cap["style_description"]
        if not isinstance(sd, dict):
            issues.append("style_description: must be an object")
        else:
            unk_sd = [k for k in sd if k not in STYLE_KNOWN_KEYS]
            if unk_sd:
                issues.append(f"style_description: unknown keys {unk_sd}")
            has_p = "photo" in sd
            has_a = "art_style" in sd
            if has_p == has_a:
                issues.append("style_description: must contain exactly one of 'photo' or 'art_style'")
            else:
                order = STYLE_ORDER_PHOTO if has_p else STYLE_ORDER_ART
                want = tuple(k for k in order if k != "color_palette" or "color_palette" in sd)
                pres = tuple(k for k in sd if k in order)
                if pres != want:
                    issues.append(f"style_description: key order {pres}, expected {want}")
                for req in order:
                    if req != "color_palette" and req not in sd:
                        issues.append(f"style_description: missing required key '{req}'")
            if "color_palette" in sd:
                _check_palette(sd["color_palette"], "style_description.color_palette", 16, issues)

    if "compositional_deconstruction" not in cap:
        issues.append("root: 'compositional_deconstruction' must exist")
        return issues
    cd = cap["compositional_deconstruction"]
    if not isinstance(cd, dict):
        issues.append("compositional_deconstruction: must be an object")
        return issues
    if "background" not in cd:
        issues.append("compositional_deconstruction: 'background' must exist")
    elif not isinstance(cd["background"], str):
        issues.append("compositional_deconstruction.background: must be a string")
    if "elements" not in cd:
        issues.append("compositional_deconstruction: 'elements' must exist")
        return issues
    if tuple(k for k in cd if k in COMP_ORDER) != COMP_ORDER:
        issues.append("compositional_deconstruction: 'background' must precede 'elements'")
    extra_cd = [k for k in cd if k not in COMP_ORDER]
    if extra_cd:
        issues.append(f"compositional_deconstruction: unknown keys {extra_cd}")
    if not isinstance(cd["elements"], list):
        issues.append("compositional_deconstruction.elements: must be a list")
        return issues

    for i, el in enumerate(cd["elements"]):
        p = f"elements[{i}]"
        if not isinstance(el, dict):
            issues.append(f"{p}: must be an object")
            continue
        unk_el = [k for k in el if k not in ELEMENT_KNOWN_KEYS]
        if unk_el:
            issues.append(f"{p}: unknown keys {unk_el}")
        etype = el.get("type")
        if etype not in ("obj", "text"):
            issues.append(f"{p}.type: must be 'obj' or 'text'")
            continue
        order = ELEMENT_ORDER_TEXT if etype == "text" else ELEMENT_ORDER_OBJ
        want = tuple(k for k in order if k not in ("bbox", "color_palette") or k in el)
        pres = tuple(k for k in el if k in order)
        if pres != want:
            issues.append(f"{p}: key order {pres}, expected {want}")
        if "desc" not in el or not isinstance(el["desc"], str):
            issues.append(f"{p}.desc: required string")
        if etype == "text" and ("text" not in el or not isinstance(el["text"], str)):
            issues.append(f"{p}.text: required string for text element")
        if "bbox" in el:
            bb = el["bbox"]
            if not (isinstance(bb, list) and len(bb) == 4 and all(type(v) is int for v in bb)):
                issues.append(f"{p}.bbox: expected 4 integers [ymin, xmin, ymax, xmax]")
            else:
                if not all(0 <= v <= 1000 for v in bb):
                    issues.append(f"{p}.bbox: values must be in [0, 1000]")
                if bb[0] > bb[2] or bb[1] > bb[3]:
                    issues.append(f"{p}.bbox: invalid bounds {bb}")
        if "color_palette" in el:
            _check_palette(el["color_palette"], f"{p}.color_palette", 5, issues)
    return issues


def verify_prompt_text(raw_text: str) -> list[str]:
    """Verify a prompt string. Plain natural language returns ``[]``."""
    if not is_json_prompt(raw_text):
        return []
    issues: list[str] = []
    if _NON_ASCII_ESCAPE_RE.search(raw_text) and not any(ord(c) > 0x7F for c in raw_text):
        issues.append("raw text: contains \\uXXXX escapes with no literal UTF-8 (use ensure_ascii=False)")
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        return issues + [f"invalid JSON: {exc}"]
    return issues + verify_caption_dict(parsed)


def normalize_t2i_caption(raw_json: str, *, strip_bboxes: bool = True) -> str:
    """Strip aspect_ratio/bboxes and normalize element key order for T2I captions."""
    cleaned = strip_code_fences(raw_json)
    data = json.loads(cleaned)
    if not isinstance(data, dict):
        raise RuntimeError(f"Magic Prompt did not return a JSON object: {cleaned[:300]}")
    data.pop("aspect_ratio", None)
    comp = data.get("compositional_deconstruction")
    if isinstance(comp, dict) and isinstance(comp.get("elements"), list):
        known = list(ELEMENT_ORDER_TEXT)
        rebuilt = []
        for el in comp["elements"]:
            if not isinstance(el, dict):
                rebuilt.append(el)
                continue
            if strip_bboxes:
                el = {k: v for k, v in el.items() if k != "bbox"}
            ordered = {k: el[k] for k in [*known, *el] if k in el}
            rebuilt.append(ordered)
        comp["elements"] = rebuilt
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def extract_instruction_caption(raw_json: str) -> str:
    """Extract and key-order ``instruction_caption`` from an I2I Magic Prompt reply."""
    cleaned = strip_code_fences(raw_json)
    data = json.loads(cleaned)
    ic = data.get("instruction_caption") if isinstance(data, dict) else None
    if not isinstance(ic, dict):
        raise RuntimeError(f"Magic Prompt returned no instruction_caption: {cleaned[:300]}")
    ordered: dict[str, Any] = {}
    for key in INSTRUCTION_KEY_ORDER:
        if key not in ic:
            continue
        val = ic[key]
        if isinstance(val, list):
            val = [
                {k: entry[k] for k in INSTRUCTION_ENTRY_ORDER if k in entry}
                if isinstance(entry, dict)
                else entry
                for entry in val
            ]
        ordered[key] = val
    return json.dumps({"instruction_caption": ordered}, ensure_ascii=False, separators=(",", ":"))
