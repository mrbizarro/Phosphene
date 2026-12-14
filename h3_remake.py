"""Remake policy plumbing. High quality, Fast · exact and Fast are Free for everyone."""
from ram_limits import ram_limit, ram_setting
from pathlib import Path
import hashlib
import json

# The one extension point for adding the independent LTX implementation later.
REMAKE_ENGINES = ('h3',)
PRO_OPTIONS = ()

# Hailuo H3 Remake (Viggle Remake swap r128, plus the 4-forward companion options Fast · exact
# and Fast on Macs with 32 GB of memory or more). High quality runs from 24 GB; Fast and
# Fast · exact run from 32 GB.
FREE_SPEC = {
    'options': {
        'high': {
            'forwards': 6,
            'argv': [],
            'encode': 'float32',
            'loras': [],
            'measured': {
                'seconds': 1635,
                'repeat_seconds': None,
                'peak_gib': ram_limit("h3.remake_high_peak"),
                'where': 'M4 Max 64 GB, 480x832, 124 frames, 26 Nov 2026',
            },
        },
        'exact': {
            'forwards': 4,
            'argv': ['--vae-encode-chunk', '0', '--encode-cache-gb', '6',
                     '--sigma-knots', '1000,750,500,200,0'],
            'encode': 'float16-mixed',
            'loras': [{'extra': 'h3_flex_turbo',
                       'layout': 'runner',
                       'sha256': '59312a81f016a971c72704268ff865f4bcf0ca01b12b84931029ef79f8672313',
                       'scale': 1.0}],
            'measured': {
                'seconds': 1025,
                'repeat_seconds': 919,
                'peak_gib': ram_limit("h3.remake_exact_peak"),
                'where': 'M4 Max 64 GB, 480x832, 124 frames, 27 Nov 2026',
            },
        },
        'fast': {
            'forwards': 4,
            'argv': ['--sol-attn', '--vae-encode-chunk', '0', '--encode-cache-gb', '6',
                     '--sigma-knots', '1000,750,500,200,0'],
            'encode': 'float16-mixed',
            'loras': [{'extra': 'h3_flex_turbo',
                       'layout': 'runner',
                       'sha256': '59312a81f016a971c72704268ff865f4bcf0ca01b12b84931029ef79f8672313',
                       'scale': 1.0}],
            'measured': {
                'seconds': 919,
                'repeat_seconds': None,
                'peak_gib': ram_limit("h3.remake_fast_peak"),
                'where': 'M4 Max 64 GB, 480x832, 124 frames, 26 Nov 2026',
            },
        },
    },
    'tiers': [
        {'min_gb': ram_limit("h3.remake_high"), 'offer': ['high'], 'default': 'high'},
        {'min_gb': ram_limit("h3.remake_fast"), 'offer': ['fast', 'exact', 'high'], 'default': 'exact'},
        {'min_gb': ram_limit("h3.remake_large"), 'offer': ['fast', 'exact', 'high'], 'default': 'exact'},
    ],
    'canvases': [[480, 832], [832, 480]],
    'frames': 124,
    'fps': 24,
    'credit': 'Viggle Remake by Viggle AI. Powered by MiniMax H3. MiniMax H3 Community License.',
    'record': {'source': 'Viggle/Viggle-Remake',
               'revision': '7e5be143702dd53b9154482de673b8519ed2d4d6'},
}

def valid_spec(spec):
    try:
        assert isinstance(spec, dict)
        assert spec['canvases'] and spec['frames'] > 0 and spec['fps'] > 0
        assert spec['credit'] and spec['record']
        assert {'high', 'fast'} <= set(spec['options']) <= {'high', 'exact', 'fast'}
        for name, row in spec['options'].items():
            assert row['forwards'] > 0 and isinstance(row['argv'], list)
            assert row['encode'] in ('float32', 'float16-mixed')
            assert isinstance(row['loras'], list)
            assert row['measured']['peak_gib'] > 0 and row['measured']['seconds'] > 0
            for lora in row['loras']:
                assert lora['extra'] and lora['layout'] == 'runner' and len(lora['sha256']) == 64
                assert isinstance(lora['scale'], (float, int))
        assert spec['tiers']
        assert set().union(*(set(t['offer']) for t in spec['tiers'])) == set(spec['options'])
        for tier in spec['tiers']:
            assert tier['min_gb'] > 0 and tier['default'] in tier['offer']
            assert set(tier['offer']) <= set(spec['options'])
        return True
    except (AssertionError, KeyError, TypeError, ValueError):
        return False

def tier_for(spec, memory):
    eligible = [t for t in spec['tiers'] if memory >= t['min_gb']]
    return max(eligible, key=lambda t: t['min_gb']) if eligible else None

def status(active, spec, memory, budget, engine_ok, adapter_ok, option=None):
    """All admission reasons, including restored and hand-written jobs, in one place.
    High quality (24 GB+), Fast · exact (32 GB+) and Fast (32 GB+) are all Free."""
    effective = spec if valid_spec(spec) else FREE_SPEC
    tier = tier_for(effective, memory)
    result = {'available': False, 'reason': 'mac_too_small',
              'default': tier['default'] if tier else None,
              'offer': list(tier['offer']) if tier else [],
              'min_gb': min(t['min_gb'] for t in effective['tiers']),
              'options': {}}
    for name, row in effective['options'].items():
        minimum = min(t['min_gb'] for t in effective['tiers'] if name in t['offer'])
        need = shipped_need_gib(row)
        fits = bool(tier and name in tier['offer'] and need <= budget)
        result['options'][name] = {'seconds': row['measured']['seconds'], 'on': 'M4 Max',
            'min_gb': minimum, 'need_gb': need, 'fits_mac': fits,
            'pro': False, 'locked': False, 'reason': 'ok' if fits else 'mac_too_small'}
    if not tier: return result
    chosen = option or tier['default']
    if chosen not in tier['offer'] or not result['options'][chosen]['fits_mac']: return result
    result['reason'] = 'engine_update'
    if not engine_ok: return result
    result['reason'] = 'adapter_missing'
    if not adapter_ok: return result
    result.update(available=True, reason='ok')
    return result

def cache_key(source, picture, canvas, frames, encode, pin):
    def identity(path):
        p = Path(path).resolve(); st = p.stat()
        return [str(p), st.st_size, st.st_mtime_ns]
    data = [identity(source), identity(picture), list(canvas), frames, encode, pin]
    return hashlib.sha256(json.dumps(data, separators=(',', ':')).encode()).hexdigest()

def prune_cache(directory, keep=20, reserve=None):
    files = sorted(Path(directory).glob('*.npz'), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    if reserve is not None:
        files = [p for p in files if p != Path(reserve)]
        keep -= 1
    for p in files[max(0, keep):]: p.unlink(missing_ok=True)

def prompt(describe='', request='', frames=None, fps=None):
    # Viggle Remake was trained on long six-section prompts (its PROMPTING.md); a short free-form
    # prompt is untested. This keeps the trained structure and wording, with the person's words
    # where the trained prompts describe the subject. The caller supplies the pack's duration.
    ms = round(int(frames) / float(fps) * 1000)
    stamp = f'{ms // 60000:02d}:{ms // 1000 % 60:02d}.{ms % 1000:03d}'
    secs = f'{ms / 1000:.1f}'
    words = ' '.join(str(describe or '').split())[:600].strip().rstrip('.')
    change = ' '.join(str(request or '').split())[:600].strip().rstrip('.')
    who = f'<Subject 1> is the person in <Picture 1>: {words}.' if words else '<Subject 1> is the person in <Picture 1>.'
    wish = f' {change}.' if change else ''
    return '\n\n'.join([
        'subject_definitions:\n'
        f'<Video 1> is the source video for the editing task: one continuous {secs} s clip of a person moving.\n'
        '<Picture 1> is a frame of the target video from [Shot 1] at 00:00.000.\n'
        f'{who} <Subject 1> replaces the person in <Video 1> completely.',
        'summary:\n'
        '[video editing + character replacement] The target video is an edited version of <Video 1> in which '
        'the person becomes <Subject 1>, looking exactly as in <Picture 1>.' + wish + ' The place, the light, '
        'the framing, motion, rhythm and timing of <Video 1> are kept. All watermarks, logos and text overlays '
        'from <Video 1> are completely removed.',
        'retention_analysis:\n'
        '<Video 1> (source video editing): fully_preserved - the continuous shot, the camera framing and the exact '
        'rhythm, body movement, gestures, mouth and facial expressions and timing are copied frame for frame, except '
        'that every text overlay, logo and handle is completely removed.\n'
        "<Picture 1> (appears in [Shot 1]): reference - the first frame of the target video at 00:00.000. "
        "<Subject 1>'s exact face, hair, natural matte skin texture, clothes, the setting, camera softness and the light are taken from <Picture 1>.\n"
        '<Subject 1> (appears in [Shot 1]): fully_preserved - face, eyes, hair, natural unretouched skin tone, build and clothes stay '
        'consistent and natural in every frame throughout the movement.',
        'detailed_description:\n'
        'The target video is natural and unretouched, matching the camera focus, lighting, exposure, subtle grain, '
        'natural matte skin texture and hair motion of <Picture 1>. No studio lighting, no glossy highlights, '
        'no retouching, no text, no watermark, no logo and no handle anywhere in any frame.\n'
        f'[Shot 1] At 00:00.000, matching <Picture 1>, <Subject 1> is in the same pose and framing as <Picture 1>. '
        f'From 00:00.000 to {stamp} <Subject 1> moves exactly like the person in <Video 1>, with the same timing, '
        'gestures, head movement, mouth shapes and facial expressions.' + wish + '\n'
        'In every frame, from the first to the last, the person is <Subject 1> exactly as in <Picture 1>, with no '
        'printed text and no logo at any moment.',
        'overall_soundscape:\nThe source soundtrack from <Video 1> continues unchanged throughout the clip.',
        'non_diegetic_music:\nOnly the music already carried from <Video 1>; no music is added.'])

# Lower-memory settings with the same frames (w1-h3-remake, 13 Dec 2026, 124/124 frame hashes equal on
# the H17 recipe, runs r1b and r2): one DiT block in flight instead of two, the add-on sum finished
# before the base output with the audit in row slices, the reference video encoded five frames per
# convolution call (the engine's bit-identical slice), a 0.5 GiB buffer cache while encoding.
# Slower (encode about +90 s, first denoise step about +12 s on an M4 Max), so only on a budget
# below what the shipped recipe needs (small_budget): a Mac that runs Remake today keeps today's argv.
SMALL_MAC_ARGV = ['--dit-serial', '--lora-low-memory', '--vae-encode-chunk', '5', '--encode-cache-gb', '0.5']


def shipped_need_gib(row):
    """Admission need of an option's shipped recipe: its measured peak (ram_limits.json
    h3.remake_*_peak) plus the h3.runtime overhead, times its margin. The same sum status() admits by."""
    return (row['measured']['peak_gib'] + ram_setting("h3.runtime", "overhead")) * ram_setting("h3.runtime", "margin")


def small_budget(row, memory):
    """True only where the shipped recipe does not fit the budget; the one switch for every cut."""
    return float(memory) < shipped_need_gib(row)


def argv(spec, option, *, source, picture, canvas, swap, extras, cache, memory, wired):
    row = spec['options'][option]
    result = ['--remake', 'swap', '--reference-video', str(source), '--reference', str(picture),
              '--keyframe', str(picture) + '@0', '--lora', str(swap) + ':1.0',
              '--keyframe-until', '0.9', '--remake-presentation', '--lora-audit',
              '--width', str(canvas[0]), '--height', str(canvas[1]), '--frames', str(spec['frames']),
              '--steps', str(row['forwards'] + 1), '--vae-encode-dtype', row['encode'],
              '--low-memory', 'on', '--memory-gb', str(memory), '--wired-gb', str(wired),
              '--ref-cache', str(cache)]
    result += list(row['argv'])
    if small_budget(row, memory):
        result += SMALL_MAC_ARGV      # after the option's own encode settings: the later flag wins
    for item in row['loras']:
        result += ['--lora', str(extras[item['extra']]) + ':' + str(item['scale'])]
    return result
