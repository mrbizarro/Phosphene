"""Studio integration for the independent H3 Remake runner."""
from pathlib import Path
import hashlib
import os
import signal
import subprocess
import threading
import time
import uuid
import h3_remake as policy
from scripts.h3_remake_run import check_pin, ENGINE_PIN, UPDATE_MESSAGE
from scripts.fetch_h3_remake import SOURCES, SIDE_FILES, SOURCE_REPO, SOURCE_REVISION

P = None
_download_lock = threading.Lock()
_download = {'status': 'idle', 'error': None}
_verified = {}


def _verified_file(path, digest):
    try:
        st = path.stat(); key = (str(path), st.st_size, st.st_mtime_ns, digest)
        if key not in _verified:
            with path.open('rb') as f:
                h = hashlib.sha256()
                for data in iter(lambda: f.read(1024 * 1024), b''): h.update(data)
            _verified[key] = h.hexdigest() == digest
        return _verified[key]
    except OSError:
        return False


def pro_spec():
    return policy.FREE_SPEC


def spec():
    return policy.FREE_SPEC


def paths():
    directory = P._h3_flex_dir().parent / 'remake'
    source = SOURCES[('swap', 128)]
    lora = directory / source['asset_name']
    ok = _verified_file(lora, source['asset_sha256']) and all(
        _verified_file(directory / ('viggle_remake_' + n), sha) for n, sha in SIDE_FILES.items())
    return {'dir': directory, 'lora': lora, 'files_ok': ok}


def _engine_gap():
    """Why this Mac's Hailuo H3 install cannot run Remake, or ''. Remake runs on the full 8-bit video model
    (command() refuses anything else), so a Compact or Smallest pack, or no Hailuo H3 at all, is said up
    front instead of after the 1.34 GB adapter download (5.0.102 review S1)."""
    try:
        if not P.h3_available():
            return 'h3_missing'
        if P.h3_edits_pack() is not None:
            return ''
        kind, compact = P.h3_dit_choice()
        return '' if (kind == 'q8' and compact is not None) else 'needs_full'
    except Exception:  # noqa: BLE001 - an unreadable install is treated as missing
        return 'h3_missing'


def _option_needs_companion(answer, opt):
    if not answer or opt not in answer.get('options', {}):
        return False
    return any(item.get('extra') == 'h3_flex_turbo' for item in answer['options'][opt].get('loras', []))


def status(option=None):
    memory, _ = P.h3_memory_budget()
    answer = spec()
    state = policy.status(False, answer, P.SYSTEM_RAM_GB,
                          memory, check_pin(P.H3_ROOT) and P.h3_available(), paths()['files_ok'], option)
    gap = _engine_gap()
    if gap and state['reason'] in ('ok', 'adapter_missing', 'engine_update'):
        state['reason'] = gap
        state['available'] = False
    turbo_ok = bool(P.h3_flex_turbo_paths()['files_ok'])
    companion_gb = float(getattr(P, 'H3_FLEX_TURBO_DOWNLOAD_GB', 0.31))
    chosen = option or state.get('default')
    needs_companion = _option_needs_companion(answer, chosen)
    state['companion_missing'] = bool(needs_companion and not turbo_ok)
    state['companion_download_gb'] = companion_gb
    if state['reason'] == 'ok' and state['companion_missing']:
        state['reason'] = 'companion_missing'
        state['available'] = False
    for name, row in state['options'].items():
        opt_missing = bool(_option_needs_companion(answer, name) and not turbo_ok)
        row['companion_missing'] = opt_missing
        if opt_missing:
            row['companion_download_gb'] = companion_gb
        if row.get('seconds') is not None:
            row['seconds'] = round(row['seconds'] * P._hw_speed_factor('h3'))
            row['on'] = 'this_mac_estimate'
    return state


def message(state):
    reason = state['reason']
    gb = float(state.get('companion_download_gb') or getattr(P, 'H3_FLEX_TURBO_DOWNLOAD_GB', 0.31))
    return {'mac_too_small': f"H3 Remake needs a Mac with {state.get('min_gb', 0):g} GB of memory or more.",
            'engine_update': UPDATE_MESSAGE,
            'adapter_missing': 'Download Remake before starting.',
            'companion_missing': f"Fast Remake needs the H3 Flex Turbo add-on ({gb:g} GB download). Download it first.",
            'h3_missing': 'Hailuo H3 Remake needs Hailuo H3. Get it in Models.',
            'needs_full': 'Hailuo H3 Remake needs Hailuo H3 Full quality. Choose it in Models.', 'ok': ''}[reason]


def canvas(source):
    w, h = P.remake_display_dims(source)
    answer = spec()
    if not w or not h or not answer: return 0, 0, 0, 0.
    choices = answer['canvases']
    cw, ch = min(choices, key=lambda c: abs(c[0] / c[1] - w / h))
    return cw, ch, answer['frames'], float(P.probe_media_duration(source) or 0.)


def estimate(*_):
    state = status()
    return {**state['options'], 'default': state['default'], 'total_gb': P.SYSTEM_RAM_GB,
            'free_gb': P._image_free_gb(P.get_memory()), 'status': state}


def refusal_detail(params):
    option = params.get('remake_quality')
    st = status(option)
    if st['reason'] != 'ok':
        if st['reason'] == 'mac_too_small' and st['offer']:
            opt = st['options'].get(option, {})
            if opt and opt.get('min_gb') is not None:
                return ('mac_too_small', f"This option needs a Mac with {opt['min_gb']:g} GB of memory or more.")
            return ('mac_too_small', 'Choose a quality offered on this Mac.')
        return (st['reason'], message(st))
    consent = P.remake_consent_refusal(params)
    if consent: return ('remake_consent', consent)
    src = str(params.get('control_video_path') or '')
    pic = str(params.get('control_start_image') or '')
    if not Path(src).is_file(): return ('input_missing', 'Pick the video to remake first.')
    error = P.unreadable_video_refusal(src, 'video')
    if error: return ('input_missing', error)
    if not Path(pic).is_file(): return ('input_missing', 'Add your start picture first.')
    img_err = P.h3_reference_image_error(Path(pic))
    return ('input_missing', img_err) if img_err else None


def refusal(params):
    detail = refusal_detail(params)
    return detail[1] if detail else None


def make_job(form):
    def f(key, default=''):
        value = form.get(key, default)
        return str((value[0] if value else default) if isinstance(value, list) else value or default).strip()
    # Use the ordinary queue envelope, with no borrowed control-lane policy.
    st = status(f('remake_quality') or None)
    option = f('remake_quality') or st['default'] or ''
    params = {'engine': 'h3', 'mode': 'remake', 'remake': '1', 'remake_quality': option,
              'remake_consent': '1' if P._remake_on(f('remake_consent')) else '', 'label': 'Remake', 'prompt': f('prompt'),
              'seed': f('seed', '0'), 'loras': [], 'remake_sound': 'source'}
    for name in ('control_video_path', 'control_start_image', 'remake_person'):
        value = P.normalize_pasted_path(f(name))
        params[name] = P.copy_attached_reference(value) if value else ''
    for name in ('remake_way', 'remake_request', 'remake_describe'):
        params[name] = f(name)[:600]
    params['remake_keep_worn'] = '1' if P._remake_on(f('remake_keep_worn')) else ''
    answer = spec()
    if answer and Path(params['control_video_path']).is_file():
        w, h, frames, _ = canvas(params['control_video_path'])
        params.update(width=w, height=h, frames=frames, frame_rate=answer['fps'],
                      steps=answer['options'].get(option, {}).get('forwards', 0) + 1)
    return {'id': P._new_job_id(), 'queued_at': P.iso_now(), 'status': 'queued',
            'started_ts': None, 'elapsed_sec': None,
            'params': params, 'output_path': None, 'error': None, 'started_at': None, 'finished_at': None}


def install(option=None):
    st = status(option)
    if st['reason'] == 'companion_missing':
        res = P._h3_install_flex_turbo(P.push)
        return {**res, 'download': dict(P._h3_flex_turbo_dl_state)}
    if st['reason'] not in ('adapter_missing', 'ok'): return {'ok': False, 'error': message(st)}
    if not _download_lock.acquire(False): return {'ok': True, 'download': dict(_download)}
    _download.update(status='downloading', error=None)
    def work():
        try:
            result = subprocess.run([str(P.h3_paths()['python']), str(P.ROOT / 'scripts/fetch_h3_remake.py'),
                '--dir', str(paths()['dir']), '--mode', 'swap', '--rank', '128',
                '--licence-state', str(P.STATE_DIR)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if result.returncode or not paths()['files_ok']: raise RuntimeError('Remake could not finish downloading. Try again.')
            _download.update(status='done')
        except Exception:
            _download.update(status='error', error='Remake could not finish downloading. Try again.')
        finally: _download_lock.release()
    threading.Thread(target=work, daemon=True).start()
    return {'ok': True, 'download': dict(_download)}


def extra_paths(answer, option, job):
    result = {}
    for item in answer['options'][option]['loras']:
        if item['extra'] != 'h3_flex_turbo': raise RuntimeError('Update Phosphene before using this option.')
        found = P.h3_flex_turbo_paths()
        if not found['files_ok']:
            with P._h3_flex_turbo_dl_lock:
                busy = P._h3_flex_turbo_dl_state.get('status') == 'downloading'
            if busy:
                raise RuntimeError('A download is running. Try Remake when it finishes.')
            gb = float(getattr(P, 'H3_FLEX_TURBO_DOWNLOAD_GB', 0.31))
            raise RuntimeError(f'Fast Remake needs the H3 Flex Turbo add-on ({gb:g} GB download). Download it first.')
        source_spec = P.h3_flex_turbo_spec()
        if not _verified_file(Path(found['lora']), source_spec['sha256']):
            raise RuntimeError('Remake could not verify its download. Download it again.')
        dst = Path(found['dir']) / 'h3_remake_companion.safetensors'
        if not _verified_file(dst, item['sha256']):
            dst.unlink(missing_ok=True)
            P._raise_if_cancelled(job, 'Remake setup')
            result_code = subprocess.run([str(P.h3_paths()['python']), str(P.ROOT / 'scripts/h3_remake_layout.py'),
                str(found['lora']), str(dst), str(P.H3_ROOT), item['sha256']],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
            if result_code or not _verified_file(dst, item['sha256']):
                dst.unlink(missing_ok=True)
                raise RuntimeError('Remake could not finish setup. Try again.')
        result[item['extra']] = dst
    return result


def command(job, answer, extras, picture, prompt_file, output, metrics):
    p = job['params']; paths0 = P.h3_paths()
    pack = P.h3_edits_pack()
    if pack is not None:
        kind, compact = 'q6', Path(pack['dit'])
    else:
        kind, compact = P.h3_dit_choice()
    if kind not in ('q8', 'q6') or compact is None:
        raise RuntimeError('Finish setting up Hailuo H3 before starting Remake.')
    memory, wired = P.h3_memory_budget()
    cache_dir = P.STATE_DIR / 'cache' / 'h3_remake'; cache_dir.mkdir(parents=True, exist_ok=True)
    key = policy.cache_key(p['control_video_path'], picture, (p['width'], p['height']),
                           answer['frames'], answer['options'][p['remake_quality']]['encode'], ENGINE_PIN)
    cache = cache_dir / (key + '.npz'); policy.prune_cache(cache_dir, reserve=cache)
    # On a ready-made pack the small-pack launcher runs Remake with that pack's text reader; the
    # overlay is installed first so the swap lands on the modules Remake really imports.
    launcher = (P.h3_edits_launcher_args(pack, P.ROOT / 'scripts' / 'h3_remake_overlay')
                if pack is not None else [])
    return [*P.hostinfo.keep_awake_prefix(), str(paths0['python']), *launcher, str(P.ROOT / 'scripts/h3_remake_run.py'),
            str(P.H3_ROOT), '--prompt-file', str(prompt_file), '--dit', str(compact),
            '--compact-root', str(paths0['compact_root']), '--text-config', str(paths0['text_config']),
            '-o', str(output), '--metrics', str(metrics), '--seed', str(p['seed'])] + policy.argv(
                answer, p['remake_quality'], source=p['control_video_path'], picture=picture,
                canvas=(p['width'], p['height']), swap=paths()['lora'], extras=extras, cache=cache,
                memory=memory, wired=wired)


def run(job):
    p = job['params']
    why = refusal(p)
    if why: raise P.RenderRefused('h3_remake', why)
    if P.licence_refusal_for('h3'):
        raise P.RenderRefused('h3_remake', 'Accept the MiniMax H3 licence before starting Remake.')
    answer = spec()
    if not answer or p.get('remake_quality') not in answer.get('options', {}):
        raise P.RenderRefused('h3_remake', 'Choose a quality offered on this Mac.')
    w, h, frames, _ = canvas(p['control_video_path'])
    p.update(width=w, height=h, frames=frames, frame_rate=answer['fps'])
    try: p['seed'] = int(p.get('seed') or 0)
    except ValueError: p['seed'] = 0
    if p['seed'] < 0: p['seed'] = int.from_bytes(os.urandom(4), 'big')
    extras = extra_paths(answer, p['remake_quality'], job)
    picture = P.remake_fit_start_image(p['control_start_image'], w, h)
    p['control_start_image'] = picture
    work = P.STATE_DIR / 'h3_remake' / job['id']; work.mkdir(parents=True, exist_ok=True)
    prompt_file = work / 'prompt.txt'
    p['prompt'] = policy.prompt(p.get('remake_describe'), p.get('remake_request'), frames, answer['fps'])
    prompt_file.write_text(p['prompt'], encoding='utf-8')
    output = P.OUTPUT / ('remake_' + job['id'] + '.mp4'); output.parent.mkdir(parents=True, exist_ok=True)
    cmd = command(job, answer, extras, picture, prompt_file, output, work / 'metrics.json')
    P.HELPER.kill()
    env = os.environ.copy(); env['PATH'] = str(Path(P.FFMPEG).parent) + os.pathsep + env.get('PATH', '')
    P._raise_if_cancelled(job, 'Remake')
    # Repeat admission after setup: a licence can expire while a download runs.
    why = refusal(p)
    if why: raise P.RenderRefused('h3_remake', why)
    P.h3_memory_hold(job, cmd, env, str(P.H3_ROOT))
    P._stamp_render_start_memory(job)
    started = time.time(); proc = None
    last_output = started
    try:
        proc = subprocess.Popen(cmd, cwd=str(P.H3_ROOT), env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, start_new_session=True)
        P._register_job_pgid('h3_pgid', proc.pid, job)
        with P.LOCK: P.STATE['pid'] = proc.pid
        P._proc_guard_write('h3', proc.pid, os.getpgid(proc.pid), note='Remake ' + job['id'])
        # Consume output without showing mechanisms, tensor names or recipe values.
        import selectors
        selector = selectors.DefaultSelector(); selector.register(proc.stdout, selectors.EVENT_READ)
        try:
            while True:
                if not selector.select(timeout=30):
                    P._raise_if_cancelled(job, 'Remake')
                    if proc.poll() is not None: break
                    if time.time() - last_output > 1800:
                        raise RuntimeError('Remake stopped responding. Try again, or use Report a bug.')
                    continue
                chunk = os.read(proc.stdout.fileno(), 65536)
                if not chunk: break
                last_output = time.time()
                elapsed = last_output - started
                with P.LOCK:
                    job['progress'] = {'phase': 'render', 'phase_label': 'Remaking…', 'elapsed_sec': elapsed}
        finally: selector.close()
        rc = proc.wait()
        P._raise_if_cancelled(job, 'Remake')
        if rc == 4: raise P.RenderRefused('h3_remake', UPDATE_MESSAGE)
        if rc: raise RuntimeError('Remake did not finish. Try again, or use Report a bug.')
    finally:
        if proc is not None:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try: proc.wait(timeout=5)
                except subprocess.TimeoutExpired: os.killpg(proc.pid, signal.SIGKILL); proc.wait()
            with P.LOCK: P.STATE['pid'] = None; P.STATE['h3_pgid'] = None
            P._proc_guard_clear('h3')
        policy.prune_cache(P.STATE_DIR / 'cache' / 'h3_remake')
    if not output.is_file(): raise RuntimeError('Remake finished without a video. Try again.')
    if P._h3_clip_is_blank(output): raise RuntimeError('Remake could not make this video. Try a different start picture.')
    job['pro_speedup_ran'] = False
    job['pro_fast_draft_ran'] = False
    p['pro_speedup'] = False
    p['pro_fast_draft_ran'] = False
    p.pop('pro_profile', None)
    p['elapsed_seconds'] = round(time.time() - started, 2)
    source = SOURCES[('swap', 128)]
    P.write_sidecar(output.with_suffix('.mp4.json'), {'params': {**p, 'seed_used': p['seed']}, 'engine': 'h3', 'command': 'hailuo_h3',
        'output': str(output), 'raw_output': str(output), 'native_output': str(output),
        'started': job.get('started_at'), 'elapsed_seconds': p['elapsed_seconds'],
        'elapsed_sec': p['elapsed_seconds'], 'queue_id': job['id'], 'fps': answer['fps'], 'ai_generated': True,
        'remake_source': p['control_video_path'], 'video_duration_sec': frames / answer['fps'],
        'h3': {'remake': {'source_video': p['control_video_path'], 'start_picture': picture,
            'consent_confirmed': True, 'quality': p['remake_quality'], 'credit': answer['credit'],
            'license': 'MiniMax H3 Community License', 'repo': SOURCE_REPO, 'revision': SOURCE_REVISION,
            'source_sha256': source['source_sha256'], 'sha256': source['asset_sha256'],
            'engine_pin': ENGINE_PIN, 'record': answer['record'],
            'companion_credit': P.h3_flex_turbo_credit() if extras else None}}})
    job['output_path'] = str(output)
    P.push('Remake is in Outputs.')
