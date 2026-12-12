import math
import numpy as np


def grid(steps, shift, xp=np):
    if steps < 1 or not math.isfinite(shift) or shift <= 0:
        raise ValueError("Invalid flow grid")
    t = xp.linspace(1, 0, steps + 1, dtype=xp.float32)
    return (t * shift / (1 + (shift - 1) * t)).tolist()


def coefficients(times, end):
    """Average Lagrange basis functions over a step in local coordinates."""
    span = end - times[0]
    nodes = [(t - times[0]) / span for t in times]
    result = []
    for i, node in enumerate(nodes):
        polynomial = np.array([1.0])
        for j, other in enumerate(nodes):
            if j != i:
                polynomial = np.convolve(polynomial, [-other, 1]) / (node - other)
        result.append(float(sum(c / (n + 1) for n, c in enumerate(polynomial))))
    return result


def integrate(state, times, predict, method="ab3", sync=lambda state: None):
    if method not in ("ab3", "euler"):
        raise ValueError(f"Unknown solver {method}")
    recent = []
    for step, (left, right) in enumerate(zip(times, times[1:])):
        h = right - left
        velocity = predict(state, left, step, False)
        if method == "ab3":
            recent.insert(0, (left, velocity))
            recent = recent[:3]
            if step:
                weights = coefficients([point for point, _ in recent], right)
                velocity = sum(weight * entry[1] for weight, entry in zip(weights, recent))
            else:
                velocity = predict(state + (h / 2) * velocity, left + h / 2, step, True)
        state = state + h * velocity
        sync(state)
    return state


def guide(cond, null, memory, valid, scale, momentum, eta, threshold, xp):
    change = (cond - null + momentum * memory) * valid
    direction = cond.astype(xp.float32) * valid
    value = change.astype(xp.float32)
    if threshold > 0:
        length = xp.sqrt((value * value).sum(axis=0)).astype(change.dtype)
        factor = xp.minimum(1, threshold / xp.maximum(length, 1e-12))
        value = (change * factor).astype(xp.float32)
    unit = direction / xp.maximum(xp.sqrt((direction * direction).sum(axis=0)), 1e-12)
    parallel = (value * unit).sum(axis=0) * unit
    correction = (value - parallel).astype(cond.dtype) + eta * parallel.astype(cond.dtype)
    return (cond + (scale - 1) * correction).astype(xp.float32) * valid, change
