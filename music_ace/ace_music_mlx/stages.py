import math
import re
from time import perf_counter

from .conditions import change_duration, chat, condition_from_plan, fields


def music_budget(prompt_length, capacity, requested, report):
    available = max(0, capacity - prompt_length)
    frames = min(available, requested)
    if frames < requested:
        report(f"warning context limits music to {frames / 25:.2f}s of {requested / 25:.2f}s")
    if not frames:
        raise ValueError("Prompt leaves no room for music")
    return dict(prompt_tokens=prompt_length, context_tokens=capacity, reachable_seconds=frames / 25,
                stop_reason="context" if frames < requested else "duration")


def prefill_blocks(ids):
    for start in range(0, len(ids), 2048):
        yield ids[start:start + 2048]


def duration_prefix(plan, value):
    line = re.search(r"(?m)^duration:[ \t]*([^\n]*)", plan)
    if line and line[1].strip() == value:
        return None
    boundary = line or re.search(r"(?m)^(keyscale|language|timesignature):|</think>", plan)
    return plan[:boundary.start()] + f"duration: {value}\n"


def recover_bars(score):
    header = re.search(r"(?m)^K:[^\n]*\n", score)
    if not header:
        return ""
    music = score[header.end():]
    visible = re.sub(r'(?m)^\s*(?:%|[a-zA-Z]:)[^\n]*|"[^"\n]*"|%[^\n]*',
                     lambda match: " " * len(match[0]), music)
    bars = list(re.finditer(r"\|(?:\||\]|:)?|:\|", visible))
    if not bars or not re.search(r"[A-Ga-gzZ]", visible[:bars[-1].end()]):
        return ""
    return score[:header.end() + bars[-1].end()]


class Composer:
    def __init__(self, model, directory):
        from transformers import AutoTokenizer
        self.model = model
        self.tok = AutoTokenizer.from_pretrained(directory, local_files_only=True)
        lookup = self.tok.convert_tokens_to_ids
        self.first = lookup("<|00000|>")
        self.last = lookup("<|32767|>")
        if self.last - self.first != 32767 or any(
            lookup(f"<|{i:05d}|>") != self.first + i for i in range(32768)
        ):
            raise ValueError("Unexpected music tokenizer layout")
        self.end_text = lookup("<|endoftext|>")
        self.stops = {lookup("<|im_end|>"), self.tok.eos_token_id} - {None}
        self.prompts = {}

    def encode(self, text):
        return self.tok.encode(text, add_special_tokens=False)

    def sample(self, stage, prompt, seed, limit, prefix="", progress=lambda i, n: None, *, trace=None, report=lambda message: None):
        import mlx.core as mx
        from .sampling import RECIPES, StageHead, distribution

        head = StageHead(self.model.tower.embed_tokens, stage, self.first, self.last, self.end_text, self.stops)
        mx.random.seed(seed)
        initial = self.encode(prefix) if prefix else []
        root = self.encode(prompt) if isinstance(prompt, str) else prompt
        context = root + initial
        self.prompts[stage] = context
        ceiling = min(limit, self.model.context - len(root))
        if stage == "music":
            self.generation = music_budget(len(context), self.model.context, limit, report)
        cache = self.model.new_cache()
        for block in prefill_blocks(context):
            hidden = self.model.hidden(mx.array([block]), cache)
            if cache[self.model.attention].offset < len(context):
                mx.eval([slot.state for slot in cache])
                del hidden
                mx.clear_cache()
        history = list(initial)
        ids = list(initial)
        marker = {"plan": "</think>", "abc": "</abc>"}.get(stage)
        for step in range(len(initial), ceiling):
            scores = head.scores(hidden[:, -1])[0]
            first_music = stage == "music" and step == 0
            if first_music:
                wide = mx.full((self.model.tower.embed_tokens.weight.shape[0],), -mx.inf, dtype=scores.dtype)
                wide[mx.array(head.ids)] = scores
                scores = wide
            p = distribution(scores, history, RECIPES[stage])
            choice = int(mx.random.categorical(mx.log(p[None] + 1e-20)).item())
            if stage == "music":
                token = choice if first_music else head.ids[choice]
                if trace is not None:
                    trace(scores, p, token, head.ids)
                if token in self.stops:
                    self.generation["stop_reason"] = "end_token"
                    break
                if not self.first <= token <= self.last:
                    raise ValueError("Sample outside music vocabulary")
                history.append(head.ids.index(token) if first_music else choice)
                ids.append(token)
            else:
                if choice in self.stops:
                    break
                ids.append(choice)
                history.append(choice)
                text = self.tok.decode(ids, skip_special_tokens=False, clean_up_tokenization_spaces=False)
                if marker in text:
                    return text.partition(marker)[0] + marker
                token = choice
            progress(step + 1, ceiling)
            if step + 1 < ceiling:
                hidden = self.model.hidden(mx.array([[token]]), cache, decoding=True)
        if stage == "music":
            if not ids:
                raise ValueError("Music stage ended before the first frame")
            return [token - self.first for token in ids]
        return self.tok.decode(ids, skip_special_tokens=False, clean_up_tokenization_spaces=False)

    def compose(self, caption, lyrics, duration, abc, seed, report, *, measure=lambda name: None):
        prompt = chat(caption, lyrics, abc)
        times = {}
        start = perf_counter()
        report("stage plan")
        for attempt in range(5):
            trial_seed = seed + 1000003 * attempt
            plan = self.sample("plan", prompt, trial_seed, 1024)
            try:
                if not plan.endswith("</think>"):
                    raise ValueError("Incomplete plan")
                if duration is not None:
                    forced = duration_prefix(plan, format(duration, ".15g"))
                    if forced:
                        plan = self.sample("plan", prompt, trial_seed, 1024, forced)
                if not plan.endswith("</think>"):
                    raise ValueError("Incomplete revised plan")
                estimate = float(fields(plan)["duration"])
                seconds = duration if duration is not None else min(600, max(30, estimate))
                if seconds != estimate:
                    plan = change_duration(plan, seconds)
                condition = condition_from_plan(plan, caption, lyrics, seconds)
                break
            except ValueError:
                if attempt == 4:
                    raise
        times["plan"] = perf_counter() - start
        measure("plan")
        prefix = prompt + plan
        score = ""
        if abc:
            report("stage abc")
            start = perf_counter()
            preamble = prefix + "\n<abc>\n"
            score = self.sample("abc", preamble, seed, 8192)
            if score.endswith("</abc>"):
                score = score[:-6]
            else:
                bars = recover_bars(score)
                score = bars + "\n" if bars else ""
            prefix = preamble + score + "</abc>" if score else chat(caption, lyrics, False) + plan
            times["abc"] = perf_counter() - start
            measure("abc")
        report("stage music")
        start = perf_counter()
        limit = math.floor(25 * (duration or 600))
        def progress(i, n):
            if i == 1 or i % 25 == 0 or i == n:
                report(f"song {i}/{n}")
        codes = self.sample("music", prefix + "\n\n", seed + 1, limit, progress=progress, report=report)
        times["music"] = perf_counter() - start
        measure("music")
        return plan, score, codes, condition, times
