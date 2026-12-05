"""Caption environment and subprocess lifecycle, shared by Free and Pro."""
from pathlib import Path
import json
import os
import subprocess
import sys
import signal
import threading

_INSTALL = threading.Lock()
REQUIREMENTS = ('mlx-whisper==0.4.3',)


def environment(state_dir, progress):
    root = Path(state_dir) / 'captions-env'
    python = root / 'bin' / 'python'
    marker = root / 'ready.json'
    with _INSTALL:
        if not marker.is_file() or not python.is_file():
            progress('Installing captions. The first use also downloads about 1.5 GB of speech models.')
            root.parent.mkdir(parents=True, exist_ok=True)
            if not python.is_file():
                subprocess.run([sys.executable, '-m', 'venv', str(root)], check=True, timeout=120,
                               capture_output=True)
            subprocess.run([str(python), '-m', 'pip', 'install', '--disable-pip-version-check', *REQUIREMENTS],
                           check=True, timeout=1200, capture_output=True)
            subprocess.run([str(python), '-c', 'import mlx_whisper'], check=True, timeout=120,
                           capture_output=True)
            marker.write_text(json.dumps({'requirements': REQUIREMENTS}))
    return str(python)


def _pythonpath(studio: Path) -> str:
    """Put verified Pinokio Pro parts ahead of the Studio root so Smart captions
    inside the isolated captions venv can import `_ps`, `pro_captions`, and
    `pro_captions_engine`. Mac app installs already live inside the Pro pack."""
    entries = []
    try:
        import distribution as _dist
        if not _dist.is_mac_app():
            import pro_parts
            parts = pro_parts.installed()
            if parts:
                entries.append(parts)
    except Exception:
        pass
    entries.append(str(studio))
    return os.pathsep.join(entries)


def run(request, directory, state_dir, ffmpeg, ffprobe, progress):
    python = environment(state_dir, progress)
    directory = Path(directory)
    source = directory / 'request.json'
    result = directory / 'result.json'
    source.write_text(json.dumps(request, ensure_ascii=False), encoding='utf-8')
    env = dict(os.environ)
    studio = Path(__file__).resolve().parent
    env['PYTHONPATH'] = _pythonpath(studio)
    env['PATH'] = os.pathsep.join([str(Path(ffmpeg).parent), str(Path(ffprobe).parent), env.get('PATH', '')])
    env['LTX_FFMPEG'] = str(ffmpeg)
    # Model caches belong to Phosphene's data folder, including on an external drive.
    env['HF_HOME'] = str(Path(state_dir) / 'captions-models')
    progress('Listening and timing captions...' if request['op'] == 'make' else 'Exporting captions...')
    with (directory / 'worker.log').open('w') as log:
        with subprocess.Popen([python, str(studio / 'captions_worker.py'), str(source), str(result)],
                              env=env, stdout=log, stderr=log, start_new_session=True) as proc:
            try:
                code = proc.wait(timeout=1800)
            except BaseException:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                raise
            if code:
                raise subprocess.CalledProcessError(code, 'caption worker')
    return json.loads(result.read_text())
