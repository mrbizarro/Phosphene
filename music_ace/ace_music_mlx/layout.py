import numpy as np


def frame_layout(length, patch, prefix):
    if length < 1 or patch < 1:
        raise ValueError("Expected at least one frame and a positive patch width")
    padded = length + length % 2
    if padded % patch:
        raise ValueError("Frame count is incompatible with the patch projection")
    positions = np.arange(padded, dtype=np.int32)
    n = prefix + 1 + padded // patch
    return (positions < length, np.where(positions % 5 == 0, positions // 5 + 1, 0),
            np.zeros((1, 1, 1, n), np.float32), np.arange(n - 1, -1, -1, dtype=np.int32))
