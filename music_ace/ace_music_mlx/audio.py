import math


def chunk_slices(length, chunk, overlap):
    """Return (input start, input end, first owned frame, end of owned frames)."""
    if length < 1 or not 0 <= overlap < chunk:
        raise ValueError("Invalid decoder chunk grid")
    last = max(length - chunk, 0)
    starts = list(range(0, last + 1, chunk - overlap))
    if starts[-1] != last:
        starts.append(last)
    written = 0
    for i, start in enumerate(starts):
        end = min(length, start + chunk)
        stop = end if i == len(starts) - 1 else end - overlap // 2
        yield start, end, written - start, stop - start
        written = stop


def inverse_stft(spectrum, fft_size, hop, samples, xp):
    """Centered periodic Hann synthesis, with one accumulator per hop-sized band."""
    waveform = xp.fft.irfft(spectrum, n=fft_size, axis=-1).astype(xp.float32)
    window = .5 - .5 * xp.cos(xp.arange(fft_size, dtype=xp.float32) * (2 * math.pi / fft_size))
    if hasattr(xp, "gpu") and xp.default_device() == xp.gpu:
        from .kernels import overlap
        return overlap(waveform, window, hop, samples)
    bands = math.ceil(fft_size / hop)
    extra = bands * hop - fft_size
    window = xp.pad(window, (0, extra)).reshape(bands, hop)
    blocks = xp.pad(waveform, [(0, 0), (0, 0), (0, extra)]).reshape(*waveform.shape[:2], bands, hop)
    signal, norm = 0, 0
    for i in range(bands):
        margins = [(0, 0), (i, bands - 1 - i), (0, 0)]
        signal = signal + xp.pad(blocks[:, :, i] * window[i], margins)
        envelope = xp.broadcast_to(window[i] ** 2, (1, waveform.shape[1], hop))
        norm = norm + xp.pad(envelope, margins)
    crop = slice(fft_size // 2, fft_size // 2 + samples)
    return signal.reshape(waveform.shape[0], -1)[:, crop] / norm.reshape(1, -1)[:, crop]
