"""Captions on clips and Editor cuts. Heavy work never holds the HTTP thread."""
from __future__ import annotations
import copy
import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qs
from panel.routes import get, post
import captions
import captions_runtime

P = None
_JOBS = {}
_LOCK = threading.Lock()


def _smart():
    try:
        import importlib.util
        import sys
        import _ps
        if _ps.captions('status').get('ok') is not True:
            return False
        for mod in ('pro_captions', 'pro_captions_engine'):
            if mod not in sys.modules and importlib.util.find_spec(mod) is None:
                return False
        return True
    except Exception:
        return False


def _tools():
    """The ffmpeg/ffprobe pair captions use. Burning needs libass, which the
    Studio's general ffmpeg choice does not check: a Mac whose PATH puts a
    Homebrew ffmpeg built without libass ahead of Pinokio's (or the Mac app's)
    would fail every burned-in export. Prefer the Studio's own ffmpeg, then
    the first other candidate that can draw subtitles."""
    cands = [Path(str(P.FFMPEG))]
    try:
        cands += [c for c in P._ffmpeg_candidates() if c not in cands]
    except Exception:
        pass
    for ff in cands:
        if captions.ffmpeg_has_libass(str(ff)):
            probe = ff.with_name('ffprobe')
            return str(ff), str(probe if probe.exists() else P.FFPROBE)
    return P.FFMPEG, P.FFPROBE


def _media(raw):
    path = Path(str(raw or '')).resolve()
    if path.suffix.lower() not in ('.mp4', '.mov', '.m4v', '.webm', '.wav', '.mp3', '.m4a', '.flac', '.aac', '.ogg') or not P._sbe_pool_path_ok(str(path)):
        raise ValueError('Choose a finished clip or film from this project.')
    return path


def _meta(path, follow_audio=True):
    for sidecar in (Path(str(path) + '.json'), path.with_suffix('.json')):
        try:
            meta = json.loads(sidecar.read_text())
            if isinstance(meta, dict):
                values = dict(meta.get('params') or {}, **meta)
                result = {k: values.get(k) for k in ('prompt', 'lyrics', 'translations')}
                if follow_audio and not result.get('lyrics'):
                    raw = values.get('audio_path') or values.get('audio') or values.get('song')
                    if isinstance(raw, str) and raw and P and P._sbe_pool_path_ok(raw):
                        song = _meta(Path(raw).resolve(), follow_audio=False)
                        result['lyrics'] = song.get('lyrics')
                        result['translations'] = result.get('translations') or song.get('translations')
                return result
        except (OSError, ValueError, TypeError):
            pass
    return {}


def _sources(edit, board):
    """Project words with windows in the final mix; silent picture clips add no words."""
    result = []
    se = P._sbe_import()
    shots = {str(s.get('id')): s for s in board.get('shots', [])}
    for c in edit.get('clips', []):
        if not c.get('path') or se.clip_muted(c) or (edit.get('audio') or {}).get('mode') == 'replace':
            continue
        meta = _meta(_media(c['path']))
        shot = shots.get(str(c.get('shot_id')), {})
        meta['prompt'] = meta.get('prompt') or c.get('prompt') or shot.get('prompt') or ''
        result.append({**meta, 'start': c.get('film_start', 0), 'end': c.get('film_end', 0)})
    audio = edit.get('audio') or {}
    if audio.get('path') and not audio.get('removed'):
        meta = _meta(_media(audio['path']))
        meta['lyrics'] = meta.get('lyrics') or (board.get('music_video') or {}).get('lyrics') or ''
        win = se.music_window(audio)
        result.append({**meta, 'start': win['delay'], 'end': win['delay'] + win['end'] - win['start'] if win['end'] is not None else se.edit_duration(edit)})
    for strip in se.track_render_strips(edit):
        meta = _meta(_media(strip['path']))
        result.append({**meta, 'start': strip['at'], 'end': strip['at'] + strip['len']})
    return result


def _check_edit(edit):
    if not isinstance(edit, dict):
        raise ValueError('Open a cut in the Editor first.')
    errors = P._sbe_import().blocking_errors(P._sbe_import().validate_edit(edit))
    if errors:
        raise ValueError(errors[0]['message'])
    # Validate media separately, just as the Editor import route does.
    def check(node):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == 'path' and v and not P._sbe_pool_path_ok(str(v)):
                    raise ValueError('A file in this cut is no longer available.')
                if k != 'captions':
                    check(v)
        elif isinstance(node, list):
            for v in node:
                check(v)
    check(edit)


def _directory(job):
    return Path(P.STATE_DIR) / 'captions' / job


def _status(job, **fields):
    with _LOCK:
        _JOBS[job].update(fields)


def _work(job, request, board=None, edit=None):
    directory = _directory(job)
    try:
        directory.mkdir(parents=True, exist_ok=False)
        P.gpu_gate_mark('captions')
        if request.get('smart') and not _smart():
            raise PermissionError('Smart captions need an active Pro membership and the current Pro pack.')
        if edit is not None:
            _status(job, message='Preparing this cut with its current sound...')
            film = P._sbe_render_edit(board, edit, out_name=str(directory / 'source.mp4'))
            if not film.get('ok'):
                raise RuntimeError(film.get('error') or 'The cut could not be prepared.')
            request['clip'] = film['path']
            request['sources'] = _sources(edit, board)
        if request['op'] == 'make':
            P.HELPER.kill()
            # Every caption set owns an immutable copy. A later film render cannot change its sound.
            source = _media(request['clip'])
            dest = directory / ('source' + source.suffix)
            if source != dest.resolve():
                shutil.copy2(source, dest)
            request['clip'] = str(dest)
        request['out'] = str(directory / 'captions')
        response = captions_runtime.run(request, directory, P.STATE_DIR, *_tools(),
                                        lambda text: _status(job, message=text))
        if request['op'] == 'make':
            captions.validate_document(response)
            response.update(job=job, clip=request['clip'], edit_key=captions.edit_key(edit) if edit else None)
            (directory / 'document.json').write_text(json.dumps(response, ensure_ascii=False), encoding='utf-8')
            _status(job, state='done', document=response, message=response.get('notice') or 'Captions are ready.')
        else:
            _status(job, state='done', files={ext: '/captions/download?job=' + job + '&type=' + ext
                                             for ext in ('srt', 'vtt', 'mp4') if (directory / ('captions.' + ext)).is_file()},
                    message='Captioned copies are ready.')
    except Exception as exc:
        message = str(exc)
        if isinstance(exc, __import__('subprocess').CalledProcessError):
            message = 'Captions could not finish. Please try again.'
        _status(job, state='failed', message=message)
    finally:
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()


def _start(h, request, board=None, edit=None):
    if not P._GPU_LOCK.acquire(blocking=False):
        h._json({'ok': False, 'error': 'A render is running. Try captions when it finishes.'}, 409)
        return
    job = uuid.uuid4().hex
    with _LOCK:
        _JOBS[job] = {'ok': True, 'job': job, 'state': 'running', 'message': 'Preparing captions...'}
    try:
        threading.Thread(target=_work, args=(job, request, board, edit), daemon=True).start()
    except Exception:
        P._GPU_LOCK.release()
        raise
    h._json({'ok': True, 'job': job})


@get('/captions/status')
def get_captions_status(h, parsed):
    job = (parse_qs(parsed.query).get('job') or [''])[0]
    if not job:
        h._json({'ok': True, 'smart': _smart()})
        return
    with _LOCK:
        result = copy.deepcopy(_JOBS.get(job))
    h._json(result or {'ok': False, 'error': 'This caption job ended when Studio restarted. Make captions again.'}, 200 if result else 404)


@post('/captions/make')
def post_captions_make(h, path, qs, ctype):
    rb = h._read_form_body()
    if rb is None:
        return
    body, _ = rb
    try:
        form = json.loads(body or '{}')
        if not isinstance(form, dict):
            raise ValueError('Send a caption request as an object.')
        smart = form.get('mode') == 'smart'
        cut = form.get('cut') is True
        if (smart or cut) and not _smart():
            h._json({'ok': False, 'error': 'Smart captions need Pro and the current Pro pack.'}, 402)
            return
        request = {'op': 'make', 'smart': smart or cut}
        board, edit = None, None
        if cut:
            board = P.storyboard.load_storyboard(P.STATE_DIR, str(form.get('id', '')))
            edit = copy.deepcopy(form.get('edit'))
            _check_edit(edit)
        else:
            source = _media(form.get('clip'))
            request.update(clip=str(source), sources=[_meta(source)])
        _start(h, request, board, edit)
    except (ValueError, OSError, TypeError) as exc:
        h._json({'ok': False, 'error': str(exc)}, 400)


@post('/captions/export')
def post_captions_export(h, path, qs, ctype):
    rb = h._read_form_body()
    if rb is None:
        return
    body, _ = rb
    try:
        form = json.loads(body or '{}')
        if not isinstance(form, dict):
            raise ValueError('Send a caption request as an object.')
        job = str(form.get('job', ''))
        if not re.fullmatch('[0-9a-f]{32}', job):
            raise ValueError('Choose a caption set first.')
        original = json.loads((_directory(job) / 'document.json').read_text())
        smart = original['mode'] == 'smart'
        if smart and not _smart():
            h._json({'ok': False, 'error': 'Smart captions need an active Pro membership.'}, 402)
            return
        doc = copy.deepcopy(original)
        if smart:
            doc['cues'] = form.get('cues', doc['cues'])
            doc['style'] = form.get('style', doc['style'])
        captions.validate_document(doc)
        # The new export's name is generated by _start, never supplied by a client.
        request = {'op': 'export', 'smart': smart, 'clip': str(_media(original['clip'])),
                   'document': doc, 'burn': form.get('burn') is True}
        _start_export(h, request)
    except (ValueError, OSError, TypeError, KeyError) as exc:
        h._json({'ok': False, 'error': str(exc)}, 400)


def _start_export(h, request):
    # _work chooses the unique output folder after the job id is assigned.
    _start(h, request)


@get('/captions/download')
def get_captions_download(h, parsed):
    qs = parse_qs(parsed.query)
    job, ext = (qs.get('job') or [''])[0], (qs.get('type') or [''])[0]
    if not re.fullmatch('[0-9a-f]{32}', job) or ext not in ('srt', 'vtt', 'mp4'):
        h.send_error(404)
        return
    path = _directory(job) / ('captions.' + ext)
    if not path.is_file():
        h.send_error(404)
        return
    # The video is streamed by the regular file handler; small text files are bounded here.
    if ext == 'mp4':
        h._serve_video_with_range(path, ctype='video/mp4')
        return
    data = path.read_bytes()
    h.send_response(200)
    h.send_header('Content-Type', 'text/plain; charset=utf-8')
    h.send_header('Content-Disposition', 'attachment; filename="captions.' + ext + '"')
    h.send_header('Content-Length', str(len(data)))
    h.end_headers()
    h.wfile.write(data)


@get('/captions/media')
def get_captions_media(h, parsed):
    job = (parse_qs(parsed.query).get('job') or [''])[0]
    if not re.fullmatch('[0-9a-f]{32}', job):
        h.send_error(404)
        return
    try:
        directory = _directory(job).resolve()
        doc = json.loads((directory / 'document.json').read_text())
        source = Path(doc['clip']).resolve()
        if source.parent != directory or not source.is_file():
            raise ValueError('Missing caption source')
    except (OSError, ValueError, KeyError):
        h.send_error(404)
        return
    h._serve_video_with_range(source, ctype='video/mp4')


def cut_problem(edit):
    doc = edit.get('captions')
    if not doc:
        return None
    if not _smart():
        return 'Exporting this cut with Smart captions needs Pro and the current Pro pack.'
    if doc.get('edit_key') != captions.edit_key(edit):
        return 'The cut changed after its captions were made. Make captions again, or remove them before rendering.'
    return None


def finish_cut(film, edit):
    """The regular Editor Render includes the same captions the stage previews."""
    problem = cut_problem(edit)
    if problem:
        return {'ok': False, 'error': problem, 'status': 409}
    directory = _directory(uuid.uuid4().hex)
    directory.mkdir(parents=True, exist_ok=False)
    source = Path(film['path'])
    base = source.with_name(source.stem + '_captioned_' + directory.name[:8])
    request = {'op': 'export', 'smart': True, 'clip': str(source), 'document': edit['captions'],
               'out': str(base), 'burn': True}
    try:
        captions_runtime.run(request, directory, P.STATE_DIR, *_tools(), P.push)
    except Exception:
        return {'ok': False, 'error': 'The film rendered, but its captions could not be exported. Please try again.', 'status': 500}
    result = dict(film, path=str(base) + '.mp4', captions_srt=str(base) + '.srt')
    from urllib.parse import quote
    result['url'] = '/file?path=' + quote(result['path'])
    return result
