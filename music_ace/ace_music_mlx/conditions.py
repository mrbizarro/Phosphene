import math
import re

import yaml

from .language import identify

INSTRUCTION = "Generate audio semantic tokens based on the given conditions:"


def chat(caption, lyrics, abc):
    lines = "\n".join(s.strip() for s in lyrics.splitlines())
    if not re.sub(r"\[[^\]]*\]", "", lines).strip():
        lines = "[Instrumental]"
    user = f"# Caption\n{caption.strip()}\n\n# Lyric\n{lines}\n"[:4096]
    user += f"\n\n# Reference\nnone\nuse_abc: {str(abc).lower()}"
    def message(role, body):
        return f"<|im_start|>{role}\n{body}<|im_end|>\n"
    return message("system", "# Instruction\n" + INSTRUCTION) + message("user", user) + "<|im_start|>assistant\n"


def read_plan(plan):
    """Only construct scalars from a safe YAML mapping. Keep value spans for edits."""
    start = len("<think>") if plan.startswith("<think>") else 0
    loader = yaml.SafeLoader(plan[start:].removesuffix("</think>"))
    values, spans = {}, {}
    try:
        mapping = loader.get_single_node()
        if not isinstance(mapping, yaml.MappingNode) or mapping.tag != "tag:yaml.org,2002:map":
            raise ValueError("Expected plan fields")
        for key, field in mapping.value:
            if not isinstance(key, yaml.ScalarNode) or not isinstance(field, yaml.ScalarNode):
                raise ValueError("Expected scalar plan fields")
            name = key.value
            if name in spans:
                raise ValueError(f"Repeated plan field {name}")
            spans[name] = (start + field.start_mark.index, start + field.end_mark.index)
            value = loader.construct_object(field)
            if name == "caption" and not isinstance(value, str):
                continue
            text = str(value).strip()
            if text.lower() not in ("", "none", "n/a", "null"):
                values[name] = text
    except (yaml.YAMLError, RecursionError, OverflowError, TypeError, IndexError) as error:
        raise ValueError("Invalid plan YAML") from error
    finally:
        loader.dispose()
    if not math.isfinite(float(values.get("duration", "nan"))):
        raise ValueError("The plan needs a finite duration")
    return values, spans


def fields(plan):
    return read_plan(plan)[0]


def change_duration(plan, seconds):
    _, spans = read_plan(plan)
    left, right = spans["duration"]
    return plan[:left] + format(seconds, ".15g") + plan[right:]


def condition_from_plan(plan, caption, lyrics, duration):
    meta = fields(plan)
    return dict(caption=meta.get("caption", caption), lyrics=lyrics, duration_seconds=duration,
                bpm=meta.get("bpm"), timesignature=meta.get("timesignature"), keyscale=meta.get("keyscale"),
                vocal_language=meta.get("language"))


def text_inputs(condition):
    def meta(key):
        value = condition.get(key)
        return "N/A" if value in (None, "", "-1", -1) else str(value)
    language = str(condition.get("vocal_language") or "").split(",")[0].strip()
    lyrics = condition["lyrics"]
    words = re.sub(r"\[[^\]]*\]", " ", lyrics).strip()
    if not words:
        language = "zxx"
    elif language.lower() in ("", "unknown", "und", "zxx", "none", "null", "n/a"):
        language = identify(words)
    meter = meta("timesignature").replace("time signature", "").strip() or "N/A"
    metadata = "\n".join([f"- bpm: {meta('bpm')}", f"- timesignature: {meter}",
                          f"- keyscale: {meta('keyscale')}", f"- duration: {math.ceil(condition['duration_seconds'])} seconds"])
    end = "<|endoftext|>\n"
    return (f"# Instruction\n{INSTRUCTION}\n\n# Caption\n{condition['caption']}\n\n# Metas\n{metadata}\n" + end,
            f"# Languages\n{language}\n\n# Lyric\n{lyrics}" + end)
