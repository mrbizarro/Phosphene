from collections import Counter
from dataclasses import dataclass

import mlx.core as mx


@dataclass(frozen=True)
class Recipe:
    temperature: float
    k: int
    p: float
    penalty: float = 1
    window: int = 0


RECIPES = {"plan": Recipe(1, 30, .9), "abc": Recipe(.7, 30, .9, 1.005, 100),
           "music": Recipe(1, 100, .95, 1.2, 50)}


def distribution(scores, history, rule):
    values = scores.astype(mx.float32)
    if rule.window and history:
        counts = Counter(history[-rule.window:])
        rows = mx.array(list(counts))
        factors = mx.power(mx.array(rule.penalty), mx.array(list(counts.values())))
        old = values[rows]
        values = mx.put_along_axis(values, rows, mx.where(old < 0, old * factors, old / factors), axis=0)
    mass = mx.softmax(values * (1 / rule.temperature))
    # Stable sorting preserves the lower vocabulary index at equal probability.
    rank = mx.argsort(-mass)[:rule.k]
    top = mass[rank]
    if rule.p < 1:
        prefix = mx.cumsum(top) - top
        top = mx.where(prefix < rule.p * top.sum(), top, 0)
    return mx.put_along_axis(mx.zeros_like(values), rank, top / top.sum(), axis=0)


class StageHead:
    def __init__(self, table, stage, first, last, text_end, stops):
        self.table = table
        self.music = stage == "music"
        self.limit = text_end if stage == "abc" else first
        self.last = last
        if self.music:
            self.ids = sorted(set(range(first, last + 1)).union(stops))
            index = mx.array(self.ids)
            self.weight = table.weight[index]
            self.quantized = hasattr(table, "scales")
            if self.quantized:
                self.scales, self.bias = table.scales[index], table.biases[index]
                mx.eval(self.scales, self.bias)
            mx.eval(self.weight)

    def scores(self, hidden):
        if self.music:
            if self.quantized:
                return mx.quantized_matmul(hidden, self.weight, self.scales, self.bias, transpose=True,
                                           bits=self.table.bits, group_size=self.table.group_size,
                                           mode=self.table.mode)
            return hidden @ self.weight.T
        logits = self.table.as_linear(hidden)
        logits[..., self.limit:self.last + 1] = -mx.inf
        return logits
