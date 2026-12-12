"""Bounded-memory stereo mastering for 48 kHz decoder output."""
import numpy as np
import soundfile as sf

HOP = 4800
CHUNK = HOP * 24


def loudness_gain(pcm):
    # BS.1770 shelf and high-pass transfer functions at 48 kHz. Use overlap-save
    # with 8192 history samples (over 40 time constants of the slowest pole).
    n = 131072
    history = 8192
    delay = np.exp(-2j * np.pi * np.fft.rfftfreq(n))
    shelf = (1.53512485958697 - delay * (2.69169618940638 - 1.19839281085285 * delay))
    shelf /= 1 - delay * (1.69065929318241 - .73248077421585 * delay)
    response = shelf * (1 - delay)**2 / (1 - delay * (1.99004745483398 - .99007225036621 * delay))
    energies = []
    for i in range(0, len(pcm), CHUNK):
        left = max(0, i - history)
        block = pcm[left:i + CHUNK]
        if not np.isfinite(block).all():
            raise ValueError("Invalid decoder audio")
        spectrum = np.fft.rfft(block.T.astype(np.float64), n)
        filtered = np.fft.irfft(spectrum * response)[:, i-left:len(block)]
        length = filtered.shape[1] // HOP * HOP
        if len(pcm) < 4 * HOP:
            length = 4 * HOP
            filtered = np.pad(filtered, ((0, 0), (0, length - len(pcm))))
        if length:
            power = np.sum(filtered[:, :length]**2, axis=0)
            energies.extend(power.reshape(-1, HOP).mean(axis=1))
    if not energies:
        return 1.
    groups = np.lib.stride_tricks.sliding_window_view(np.array(energies), 4).mean(axis=1)
    audible = groups[groups > 10**(-6.9309)]
    if len(audible) == 0:
        return 1.
    average = audible[audible >= .1 * audible.mean()].mean()
    return float(np.sqrt(10**((-16 + .691) / 10) / average))


def limited(block):
    """Process the four oversampling phases separately, then sum at base rate."""
    radius = 135
    t = np.arange(-radius, radius + 1) * .2375
    taps = (.2375 * np.sinc(t) * np.cos(t * np.pi / 64)**2).astype('f')
    knee, ceiling = 10**(-.1), 10**(-.0005)
    span = ceiling - knee
    out = np.zeros_like(block, dtype='f')
    for phase in range(4):
        start, offset = divmod(radius + phase, 4)
        filt = taps[offset::4]
        back = len(filt) - 1 - start
        for ch in range(2):
            y = np.convolve(block[:, ch], filt * 4)[start:start + len(block)]
            hot = np.abs(y) > knee
            excess = np.abs(y[hot]) - knee
            y[hot] = np.copysign(knee - span * np.expm1(-excess / span), y[hot])
            out[:, ch] += np.convolve(y, filt[::-1])[back:back + len(block)]
    return np.clip(out, -1., 1.)


def export(pcm, path):
    gain = loudness_gain(pcm)
    with sf.SoundFile(path, 'w', 48000, 2, subtype='PCM_24') as dest:
        for start in range(0, len(pcm), CHUNK):
            # Both filters together reach fewer than 68 original samples away.
            end = min(len(pcm), start + CHUNK)
            left = max(start - 68, 0)
            audio = limited(pcm[left:end + 68] * np.float32(gain))
            frames = audio[start-left:end-left]
            quantized = np.rint(frames * 2**23).clip(-2**23, 2**23 - 1)
            dest.write(quantized.astype(np.int32) << 8)
    return gain
