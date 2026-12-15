"""Inventory for the existing chooser. No downloader and no client paths."""
from pathlib import Path
import ctypes
import fcntl
import os
import struct
import threading
import time
import model_choices
from ram_limits import ram_limit


# These rows delegate to the feature's existing installer and licence checks.
FEATURES = {
    'h3_turbo': ('H3 Turbo', '/h3/turbo/install'),
    'h3_tristep': ('H3 Tri-step', '/h3/tristep/install'),
    'h3_v13': ('H3 Turbo 1.3', '/h3/v13/install'),
    'h3_flex': ('H3 Flex', '/h3/flex/install'),
    'h3_flex_turbo': ('H3 Flex Turbo', '/h3/flex-turbo/install'),
    'h3_refs': ('H3 References', '/h3/references/install'),
    'ph3image': ('P-H3-Image', '/image/ph3image/install'),
    'h3restyle': ('H3 Restyle', '/image/h3restyle/install'),
    'ming': ('Ming-Image 0.2 Design', '/image/ming/install'),
    'ideogram46': ('Ideogram 4.6 Dev', '/image/ideogram46/install'),
}


def feature_paths(p, key):
    paths = getattr(p, key + '_paths')()
    if key == 'h3_refs':
        components = p.json.loads((p.ROOT / 'install_components.json').read_text())['components']
        return [Path(p._h3_refs_models_root() or p.H3_MODELS) / f for k in ('h3_refs_source', 'h3_refs_q8', 'h3_refs_adapter')
                for f in components[k]['files']]
    if key in ('ph3image', 'h3restyle', 'ming', 'ideogram46'):
        return [Path(paths['dir'])]
    if key == 'h3_turbo':
        return [Path(paths['dir']) / row[0] for row in p.H3_TURBO_LORA_CANDIDATES]
    if paths.get('lora'):
        return [Path(paths['lora'])]
    # Do not treat an adapter's shared parent as the model itself.
    constants = {'h3_v13': 'H3_V13_FILE', 'h3_flex': 'H3_FLEX_FILE',
                 'h3_tristep': 'H3_TRISTEP_FILE'}
    if key in constants:
        return [Path(paths['dir']) / getattr(p, constants[key])]
    spec = p.h3_flex_turbo_spec()
    return [Path(paths['dir']) / spec['file']] if spec else []


def hub_catalog(p):
    return p.json.loads((p.ROOT / 'data/flux3_models.json').read_text())


def hub_writer_locks(p, repo):
    """Take the same per-blob locks as Hugging Face and the existing fetcher."""
    from scripts import hf_source
    entry = hf_source.catalog_repo(repo)
    if not entry:
        return []
    folder = model_choices._flux2_hub_root(p) / '.locks' / ('models--' + repo.replace('/', '--'))
    held = []
    try:
        folder.mkdir(parents=True, exist_ok=True)
        for item in entry['files']:
            blob = str(item.get('blob') or item['sha256'])
            fd = os.open(str(folder / (blob + '.lock')), os.O_CREAT | os.O_RDWR, 0o600)
            held.append(fd)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return held
    except OSError:
        for fd in held:
            os.close(fd)
        return None


def hub_action(p, key, action):
    """Delegate managed cache rows to the chooser's verified/resumable Hub worker."""
    from scripts import hf_source
    model = hub_catalog(p).get(key.removeprefix('hub:'))
    if not key.startswith('hub:') or model is None or action not in ('pause', 'resume', 'repair'):
        return {'error_code': 'selection'}, 400
    repo = model['repo']
    root = model_choices._flux2_hub_root(p)
    destination = targets(p, key)[0]
    if disconnected(destination):
        return {'error_code': 'drive'}, 409
    with p.LOCK, model_choices.LOCK:
        state = model_choices.read(p)
        states = state.setdefault('center_hub', {})
        current = model_choices._flux2_status()
        if action == 'pause':
            if current.get('active') and current.get('repo') != repo:
                return {'error_code': 'busy'}, 409
            if current.get('repo') == repo:
                model_choices._flux2_stop()
            states[key] = 'paused'
            model_choices.save(p, state)
            return {'ok': True}, 202
        if model_choices.RUNNING.locked() or current.get('active'):
            return {'error_code': 'busy'}, 409
        refusal = p.licence_refusal_for('flux3')
        if refusal:
            return refusal, 451
        if action == 'repair':
            # Repair removes corrupt cache files; apply the same live-job exclusion.
            gpu = getattr(p, '_GPU_LOCK', None)
            if gpu is not None and not gpu.acquire(blocking=False):
                return {'error_code': 'busy'}, 409
            try:
                with p.LOCK:
                    if p.STATE.get('current') or p.STATE.get('queue'):
                        return {'error_code': 'busy'}, 409
                    held = hub_writer_locks(p, repo)
                    if held is None:
                        return {'error_code': 'busy'}, 409
                    try:
                        hf_source.hub_repair_clean(repo, root)
                    finally:
                        for fd in held:
                            os.close(fd)
            finally:
                if gpu is not None:
                    gpu.release()
        if model_choices.volume(destination)[2] < hf_source.hub_remaining_bytes(repo, root) + model_choices.RESERVE:
            return {'error_code': 'disk'}, 507
        code, payload = model_choices.hub_start(p, repo, pinned=True)
        if code < 400:
            states[key] = 'downloading'
            model_choices.save(p, state)
        return payload, code


def repo_targets(p, repo):
    base = Path(p.repo_dir(repo))
    # Inventory and removal must use the same effective copy as the renderer.
    # A cache-backed row may be complete while the canonical folder is empty.
    rows = getattr(p, 'repo_status_list', lambda: [])()
    row = next((r for r in rows if r['key'] == repo['key']), {})
    if row.get('where') == 'hf_cache':
        base = Path(row['location'])
    return [base / f for f in repo.get('files', [])]


def targets(p, key):
    if key.startswith('hub:'):
        model = hub_catalog(p).get(key[4:])
        if model is None:
            raise ValueError('unknown model')
        return [model_choices._flux2_hub_root(p) / ('models--' + model['repo'].replace('/', '--'))]
    if key.startswith('feature:') and key[8:] in FEATURES:
        return feature_paths(p, key[8:])
    if key.startswith('community:'):
        import model_community
        return model_community.targets(p, key[10:])
    if key.startswith('repo:'):
        repo = next((r for r in p._repos() if r['key'] == key[5:]), None)
        if repo is None:
            raise ValueError('unknown model')
        return repo_targets(p, repo)
    if key == 'ltx':
        return [path for r in p.video_set_repos() for path in repo_targets(p, r)]
    if key == 'ltx_q8':
        repo = model_choices._q8_repo(p)
        return repo_targets(p, repo) if repo else []
    if key == 'flux2':
        return [model_choices._flux2_hub_root(p) / ('models--' + model_choices._flux2_repo_id(p).replace('/', '--'))]
    if key == 'flux3':
        # The first page's FLUX.3 [klein] card: the version this Mac gets (or already has).
        return [model_choices._flux2_hub_root(p) / ('models--' + model_choices._flux3_repo(p).replace('/', '--'))]
    if key == 'ideogram46':
        return [Path(p.ideogram46_paths()['dir'])]
    if key == 'z_image':
        return [model_choices._flux2_hub_root(p) / ('models--' + model_choices._z_image_repo_id(p).replace('/', '--'))]
    if key == 'h3':
        components = p.json.loads((p.ROOT / 'install_components.json').read_text())['components']
        return [Path(p.h3_paths().get('models_root') or p.H3_MODELS) / f for k in ('h3_video_source', 'h3_video_q8', 'h3_small_q6', 'h3_small_text', 'h3_video_vae', 'h3_audio_vae') if k in components for f in components[k]['files']]
    if key == 'pictures':
        return [Path(p.h3image_paths()['dir'])]
    if key == 'ace_music':
        # A connected folder is never owned or removed by Studio.
        return [Path(p.MODELS_DIR) / 'ace_music']
    if key == 'music':
        return [Path(p.MUSIC_MODELS)]
    if key == 'voice':
        return [Path(p.SPEECH_MODELS)]
    raise ValueError('unknown model')


def disconnected(path):
    path = Path(path)
    resolved = path.resolve()
    return str(resolved).startswith('/Volumes/') and not Path('/Volumes', resolved.parts[2]).is_mount()


def size(paths, device=None):
    seen = set()
    total = 0
    pending = list(map(Path, paths))
    while pending:
        path = pending.pop()
        try:
            if disconnected(path):
                continue
            st = path.stat()
            if device is not None and st.st_dev != device:
                continue
            identity = (st.st_dev, st.st_ino)
            if identity in seen:
                continue
            seen.add(identity)
            if path.is_dir():
                pending.extend(path.iterdir())
            elif path.is_file():
                total += st.st_size
        except OSError:
            pass
    return total


# ---- what a removal really frees -------------------------------------------
# On APFS a model file is often a clone shared with another Phosphene copy
# (the Mac app, a Pinokio install, an import). Its listed size is not what
# deleting it gives back: on 25 Nov 2026 a 31.7 GB folder was removed and
# freed 0 GB. getattrlist's ATTR_CMNEXT_PRIVATESIZE is the kernel's own answer
# to "how many bytes come back if this file is deleted".
class _AttrList(ctypes.Structure):
    _fields_ = [("bitmapcount", ctypes.c_ushort), ("reserved", ctypes.c_ushort),
                ("commonattr", ctypes.c_uint32), ("volattr", ctypes.c_uint32),
                ("dirattr", ctypes.c_uint32), ("fileattr", ctypes.c_uint32),
                ("forkattr", ctypes.c_uint32)]


try:
    _LIBC = ctypes.CDLL(None, use_errno=True)
    _GETATTRLIST = _LIBC.getattrlist
except (OSError, AttributeError):                                  # not macOS
    _GETATTRLIST = None


def private_bytes(path):
    """Bytes the disk gets back if this one file is deleted, or None when the
    file system cannot say (then the caller uses the file's allocated size)."""
    if _GETATTRLIST is None:
        return None
    try:
        request = _AttrList(5, 0, 0x80000000, 0, 0, 0, 0x00000008)
        buf = ctypes.create_string_buffer(64)
        if _GETATTRLIST(os.fsencode(str(path)), ctypes.byref(request), buf, 64, ctypes.c_ulong(0x21)) != 0:
            return None
        if not struct.unpack_from("5I", buf, 4)[4] & 0x8:
            return None
        return max(0, struct.unpack_from("q", buf, 24)[0])
    except Exception:                                              # noqa: BLE001
        return None


def measure(paths, seen=None):
    """(bytes on disk, bytes a removal frees) for files/folders, each file once.
    A hard link whose other names stay, or a clone another copy still uses,
    frees nothing. `seen` lets several calls share one de-duplication set."""
    seen = set() if seen is None else seen
    files = {}                       # identity -> [allocated, nlink, names seen, a path]
    pending = list(map(Path, paths))
    while pending:
        path = pending.pop()
        try:
            if disconnected(path):
                continue
            st = path.stat()
            identity = (st.st_dev, st.st_ino)
            if path.is_dir():
                if identity not in seen:
                    seen.add(identity)
                    pending.extend(path.iterdir())
            elif path.is_file():
                if identity in files:
                    files[identity][2] += 1
                elif identity not in seen:
                    seen.add(identity)
                    allocated = min(st.st_size, st.st_blocks * 512) if st.st_blocks else st.st_size
                    files[identity] = [allocated, st.st_nlink, 1, path]
        except OSError:
            pass
    on_disk = frees = 0
    for allocated, nlink, names, path in files.values():
        on_disk += allocated
        if names < nlink:
            continue                 # another name of this file stays
        private = private_bytes(path.resolve())
        frees += allocated if private is None else min(allocated, private)
    return on_disk, frees


def own_roots(p):
    """The folders this install owns. The user-wide Hugging Face cache other apps
    share (~/.cache/huggingface) is not one: Pinokio and the Mac app each give the
    Studio its own cache, so only a bare or dev setup reads models from there."""
    shared = (Path.home() / '.cache' / 'huggingface').resolve()
    roots = []
    for name in ('MODELS_DIR', 'H3_MODELS', 'MUSIC_MODELS', 'SPEECH_MODELS'):
        if getattr(p, name, None):
            roots.append(Path(getattr(p, name)))
    if getattr(p, 'ROOT', None):
        roots.append(Path(p.ROOT) / 'mlx_models')
    for fn in (lambda: model_choices._flux2_hub_root(p), getattr(p, '_hf_cache_root', None)):
        try:
            if fn:
                roots.append(Path(fn()))
        except Exception:                                          # noqa: BLE001
            pass
    out = []
    for root in roots:
        try:
            r = root.resolve()
        except OSError:
            continue
        if r == shared or shared in r.parents:
            continue
        out.append(r)
    return out


def shared_elsewhere(p, paths):
    """True when a removal would delete files outside the folders this install
    owns: a model folder or file linked into another copy of Phosphene, another
    app, or the user-wide Hugging Face cache. Those are never deleted from here."""
    roots = own_roots(p)
    for path in map(Path, paths):
        try:
            if not (path.exists() or path.is_symlink()):
                continue
            r = path.resolve()
        except OSError:
            return True
        if not any(r == root or root in r.parents for root in roots):
            return True
    return False


def owned_measure(p, paths):
    """measure() plus the ownership rule: a model stored outside this install's
    folders frees nothing here (Remove refuses it)."""
    on_disk, frees = measure(paths)
    elsewhere = shared_elsewhere(p, paths)
    return on_disk, (0 if elsewhere else frees), elsewhere


# ---- who else holds the same bytes ------------------------------------------
# "Frees about 0 GB" was true but useless (owner, 29 Nov 2026): the Mac app's
# first run clones a Pinokio install's models (pinokio_reuse), so both copies
# point at the same blocks and removing one gives nothing back. The page has to
# name the other copy, so the person knows where to remove it too.
def clone_id(path):
    """APFS clone family of one file (ATTR_CMNEXT_CLONEID), or None."""
    if _GETATTRLIST is None:
        return None
    try:
        request = _AttrList(5, 0, 0x80000000, 0, 0, 0, 0x00000100)
        buf = ctypes.create_string_buffer(64)
        if _GETATTRLIST(os.fsencode(str(path)), ctypes.byref(request), buf, 64, ctypes.c_ulong(0x21)) != 0:
            return None
        if not struct.unpack_from("5I", buf, 4)[4] & 0x100:
            return None
        return struct.unpack_from("Q", buf, 24)[0] or None
    except Exception:                                              # noqa: BLE001
        return None


def _own_home(p):
    try:
        if model_choices._is_mac_app(p):
            return Path(p._app_home()).resolve()
    except Exception:                                              # noqa: BLE001
        pass
    return Path(p.ROOT).resolve() if getattr(p, 'ROOT', None) else None


def _pinokio_homes_here(env, me, own):
    """pinokio_reuse.pinokio_homes without its sweep of every drive under /Volumes: only
    the configured homes, ~/pinokio, and a /Volumes home on the drive this copy is on."""
    import json as _json
    env = os.environ if env is None else env
    found = []
    if env.get('PHOSPHENE_PINOKIO_HOME'):
        found.append(Path(env['PHOSPHENE_PINOKIO_HOME']))
    for cfg in (me / '.pinokio/config.json', me / 'Library/Application Support/pinokio/config.json'):
        try:
            h = _json.loads(cfg.read_text()).get('home')
            if h:
                found.append(Path(h))
        except (OSError, ValueError, AttributeError):
            pass
    found.append(me / 'pinokio')
    own_drive = own.parts[2] if own and own.parts[:2] == ('/', 'Volumes') and len(own.parts) > 2 else None
    out = []
    for h in found:
        parts = Path(h).parts
        if parts[:2] == ('/', 'Volumes') and (len(parts) < 3 or parts[2] != own_drive):
            continue
        try:
            r = Path(h).resolve()
        except OSError:
            continue
        if r not in out and r.is_dir():
            out.append(r)
    return out


def sibling_copies(p, env=None, home=None):
    """[(code, [folders])] for every OTHER Phosphene copy on this Mac: each
    Pinokio install (phosphene*.git) as 'pinokio:<folder>' and the Mac app's home
    as 'mac_app'."""
    me = Path(home) if home else Path.home()
    own = _own_home(p)
    # A clone lives on the same volume as its source: other drives are never walked
    # (and an external drive that stopped answering cannot hold up the page).
    try:
        device = own.stat().st_dev if own else None
    except OSError:
        device = None

    def same_volume(path):
        try:
            return device is None or path.stat().st_dev == device
        except OSError:
            return False
    out = []
    pinokio = []
    for h in _pinokio_homes_here(env, me, own):
        try:
            pinokio.extend(sorted((h / 'api').glob('phosphene*.git')))
        except OSError:
            pass
    for app in pinokio:
        try:
            r = app.resolve()
        except OSError:
            continue
        if r == own or not (r / 'mlx_models').is_dir() or not same_volume(r):
            continue
        # One code per copy; the page words it in the reader's language.
        out.append(('pinokio:' + r.name, [r / 'mlx_models', r / 'cache']))
    mac = me / 'Library' / 'Application Support' / 'Phosphene'
    try:
        if mac.is_dir() and mac.resolve() != own and same_volume(mac):
            out.append(('mac_app', [mac / 'models', mac / 'cache']))
    except OSError:
        pass
    return out


_SIBLINGS = {"at": -1e9, "key": None, "index": None}
_SIBLINGS_LOCK = threading.Lock()
SIBLINGS_MAX_AGE = 300.0


def _sibling_index(p):
    """(file name, size) -> [(label, path)] across the other copies, rebuilt
    every few minutes. Symlinks are not followed (a drive link is not a copy)."""
    with _SIBLINGS_LOCK:
        own = str(_own_home(p))
        if _SIBLINGS["index"] is not None and _SIBLINGS["key"] == own \
                and time.monotonic() - _SIBLINGS["at"] < SIBLINGS_MAX_AGE:
            return _SIBLINGS["index"]
    index = {}
    for label, folders in sibling_copies(p):
        for folder in folders:
            for dirpath, _dirs, names in os.walk(folder):
                for name in names:
                    path = Path(dirpath) / name
                    try:
                        st = path.lstat()
                    except OSError:
                        continue
                    if st.st_size < 1_000_000 or not os.path.isfile(path) or path.is_symlink():
                        continue
                    index.setdefault((name, st.st_size), []).append((label, path))
    with _SIBLINGS_LOCK:
        _SIBLINGS.update(at=time.monotonic(), key=own, index=index)
    return index


def siblings_changed():
    with _SIBLINGS_LOCK:
        _SIBLINGS["at"] = -1e9


def shared_with(p, paths, limit=4):
    """The other Phosphene copies that hold the same blocks as the biggest shared
    files of this model, as codes (plain_copies); [] when nothing is shared or the
    other holder is not a Phosphene copy we know."""
    files = []
    pending = list(map(Path, paths))
    while pending and len(files) < 5000:
        path = pending.pop()
        try:
            if disconnected(path):
                continue
            if path.is_dir():
                pending.extend(path.iterdir())
            elif path.is_file():
                files.append((path.stat().st_size, path))
        except OSError:
            pass
    files.sort(key=lambda item: -item[0])
    index = None
    labels = []
    for size_b, path in files[:limit]:
        real = path.resolve()
        private = private_bytes(real)
        if private is None or private >= size_b * 0.5:
            continue
        cid = clone_id(real)
        if cid is None:
            continue
        if index is None:
            index = _sibling_index(p)
        for label, other in index.get((path.name, size_b), []):
            if label not in labels and other.resolve() != real and clone_id(other) == cid:
                labels.append(label)
    return plain_copies(labels)


def plain_copies(labels):
    """Codes for the page, one per copy: 'pinokio' for each Pinokio install (the page
    says "2 copies of Phosphene in Pinokio"), 'mac_app' for the Mac app."""
    return ['pinokio' if x.startswith('pinokio:') else x for x in labels]


def where_stored(paths):
    """Where a model kept outside this install really lives: the drive's name
    and the folder, for the line that tells the person where to remove it."""
    for path in map(Path, paths):
        try:
            if not (path.exists() or path.is_symlink()):
                continue
            r = path.resolve()
        except OSError:
            continue
        drive = r.parts[2] if r.parts[:2] == ('/', 'Volumes') and len(r.parts) > 2 else ''
        folder = r if r.is_dir() else r.parent
        home = Path.home()
        if drive:
            shown = str(Path(*folder.parts[3:])) if len(folder.parts) > 3 else drive
        else:
            shown = '~/' + str(folder.relative_to(home)) if home in folder.parents else str(folder)
        return {'drive': drive, 'folder': shown}
    return None


def share_facts(p, paths, disk, frees, elsewhere):
    """The extra facts a row's Remove button needs to tell the truth."""
    out = {'shared_with': [], 'stored_at': None}
    if elsewhere:
        out['stored_at'] = where_stored(paths)
    elif disk and (disk - frees > 100_000_000 or frees < disk * 0.1):
        try:
            out['shared_with'] = shared_with(p, paths)
        except Exception:                                          # noqa: BLE001
            out['shared_with'] = []
    return out


_STORAGE = {"at": 0.0, "value": None, "busy": False}
_STORAGE_LOCK = threading.Lock()
STORAGE_MAX_AGE = 45.0


def _storage_now(p):
    """Phosphene's footprint in four plain parts, every file counted once in
    this order: models, what you made, downloads cache, the app itself."""
    seen = set()
    model_roots = [Path(p.MODELS_DIR), model_choices._flux2_hub_root(p), Path(p.MUSIC_MODELS),
                   Path(p.SPEECH_MODELS), Path(p.H3_MODELS)]
    for extra in ("MUSIC_COVER_MODELS", "MUSIC_LORAS"):
        if getattr(p, extra, None):
            model_roots.append(Path(getattr(p, extra)))
    models, models_free = measure(model_roots, seen)
    outputs, _ = measure([Path(p.OUTPUT), Path(p.UPLOADS)], seen)
    home = Path(p._app_home()) if model_choices._is_mac_app(p) else Path(p.ROOT)
    caches = [home / "cache", Path(p.ROOT) / "cache"]
    hf_home = os.environ.get("HF_HOME")
    if hf_home:
        caches.append(Path(hf_home))
    cache, _ = measure(caches, seen)
    rest, _ = measure([home, Path(p.ROOT), Path(p.STATE_DIR)], seen)

    def free_of(path):
        try:
            device, name, free = model_choices.volume(path)
            return dict(device=device, name=name, free=free)
        except OSError:
            return None
    models_disk = free_of(p.MODELS_DIR)
    mac_disk = free_of(home)
    out = dict(models=models, outputs=outputs, cache=cache, app=rest,
               total=models + outputs + cache + rest,
               shared=max(0, models - models_free),
               models_free=models_disk["free"] if models_disk else None,
               models_drive=models_disk["name"] if models_disk else "")
    if models_disk and mac_disk and models_disk["device"] != mac_disk["device"]:
        out.update(mac_free=mac_disk["free"])
    return out


def storage(p, wait=0.0):
    """The last measured footprint (None the first time), refreshed in the
    background: walking the app folder takes seconds and must not hold a page."""
    def work():
        try:
            value = _storage_now(p)
        except Exception:                                          # noqa: BLE001
            value = None
        with _STORAGE_LOCK:
            _STORAGE.update(at=time.monotonic(), busy=False)
            if value is not None:
                _STORAGE["value"] = value
    thread = None
    with _STORAGE_LOCK:
        stale = time.monotonic() - _STORAGE["at"] > STORAGE_MAX_AGE
        if stale and not _STORAGE["busy"]:
            _STORAGE["busy"] = True
            thread = threading.Thread(target=work, daemon=True)
            thread.start()
    if thread is not None and wait:
        thread.join(wait)
    with _STORAGE_LOCK:
        return _STORAGE["value"]


def storage_changed():
    with _STORAGE_LOCK:
        _STORAGE["at"] = 0.0


def inventory(p, plan):
    items = {i['id']: i for i in plan['items']}
    bad = {b['repo'] for b in p._model_integrity().get('bad', [])}
    video_keys = {r['key'] for r in p.video_set_repos()}

    for card in plan['cards']:
        paths = targets(p, card['id'])
        offline = any(disconnected(x) for x in paths)
        card['disk_bytes'], card['frees_bytes'], card['shared_elsewhere'] = owned_measure(p, paths)
        card.update(share_facts(p, paths, card['disk_bytes'], card['frees_bytes'], card['shared_elsewhere']))
        card['path'] = str(paths[0].resolve().parent) if paths else ''
        try:
            card['drive'] = model_choices.volume(paths[0])[1]
        except OSError:
            card['drive'] = card['path']

        card['state'] = 'disconnected' if offline else items.get(card['id'], {}).get('state', 'installed' if card['installed'] else 'not_installed')
        if card['state'] == 'done':
            card['state'] = 'installed' if card['installed'] else 'not_installed'
        if card['id'] == 'ltx' and bad & video_keys and not offline:
            card['state'] = 'damaged'
        # The 8-bit version's own integrity result (it left the registry rows below).
        if card['id'] == 'ltx_q8' and model_choices.Q8_KEY in bad and not offline:
            card['state'] = 'damaged'
        card['progress'] = items.get(card['id'])
        if offline:
            card['enabled'] = False
        if card['id'] == 'h3' and card['installed'] and not offline:
            try:
                _hp = p.h3_paths()
                if not _hp.get('missing') and _hp.get('pack') in ('small', 'q4'):
                    card['h3_pack'] = _hp['pack']
                    # Only offer upgrading from Compact/Smallest to Full quality on Macs that meet
                    # the lowest full-model feature floor (24 GB for H3 Remake; 32 GB for P-H3-Image/Restyle).
                    if float(getattr(p, 'SYSTEM_RAM_GB', 0) or 0) >= ram_limit("h3.remake_high"):
                        card['h3_full_upgrade'] = p.h3_full_upgrade_plan()
            except Exception:                                      # noqa: BLE001
                pass
    rows = p.repo_status_list()
    # The 8-bit video pack is a row of its own (a version of Video with sound).
    covered = {r['key'] for r in p.video_set_repos()} | {model_choices.Q8_KEY}
    plan['library'] = []
    for row in rows:
        if row['key'] in covered:
            continue
        repo = next(r for r in p._repos() if r['key'] == row['key'])
        path = Path(row['location']) if row.get('where') == 'hf_cache' else Path(p.repo_dir(repo))
        if not path.is_absolute():
            path = p.ROOT / path
        files = [path / f for f in repo.get('files', [])]
        row['disk_bytes'], row['frees_bytes'], row['shared_elsewhere'] = owned_measure(p, files)
        row.update(share_facts(p, files, row['disk_bytes'], row['frees_bytes'], row['shared_elsewhere']))
        row['drive'] = str(path.resolve())
        row['state'] = 'disconnected' if disconnected(path) else ('installed' if row['complete'] else 'not_installed')
        if row['key'] in bad and row['state'] != 'disconnected':
            row['state'] = 'damaged'
        plan['library'].append(row)
    plan['library'].sort(key=lambda row: (not row.get('active'), not row.get('complete')))
    plan['features'] = []
    for key, (name, endpoint) in FEATURES.items():
        if not hasattr(p, key + '_status') or not hasattr(p, key + '_paths'):
            continue
        status = getattr(p, key + '_status')()
        paths = feature_paths(p, key)
        offline = any(disconnected(x) for x in paths)
        installed = bool(getattr(p, key + '_paths')().get('files_ok'))
        disk_b, frees_b, shared_e = owned_measure(p, paths)
        total_b = int((status.get('download_gb') or 0) * 1e9)
        err = status.get('error') or (status.get('download') or {}).get('error')
        installing = bool(status.get('installing'))
        feat_row = dict(id='feature:' + key, name=name, endpoint=endpoint,
            pro=bool(status.get('pro') and not status.get('pro_active')),
            enabled=bool(status.get('install_available', status.get('offered'))),
            state='disconnected' if offline else 'downloading' if installing else
                  'installed' if installed else 'failed' if err else 'not_installed',
            disk_bytes=disk_b, frees_bytes=frees_b, shared_elsewhere=shared_e, bytes=total_b,
            reason=status.get('reason') or '', **share_facts(p, paths, disk_b, frees_b, shared_e),
            drive=model_choices.volume(paths[0])[1] if paths and not offline else '',
            path=str(paths[0].resolve()) if paths else '',
            progress=dict(done=min(disk_b, total_b), total=total_b, speed=None, eta=None) if installing and total_b else None)
        if status.get('h3_pack') in ('small', 'q4'):
            feat_row['h3_pack'] = status['h3_pack']
        if status.get('h3_full_upgrade'):
            feat_row['h3_full_upgrade'] = status['h3_full_upgrade']
        if status.get('mac_gb_needed'):
            feat_row['min_ram_gb'] = int(status['mac_gb_needed'])
        if status.get('fits_mac') is False:
            feat_row['fits'] = False
        plan['features'].append(feat_row)
    from scripts import hf_source
    hub = model_choices._flux2_hub_root(p)
    live = model_choices._flux2_status()
    saved = model_choices.read(p).get('center_hub', {})
    for variant, model in hub_catalog(p).items():
        key = 'hub:' + variant
        repo = model['repo']
        paths = targets(p, key)
        offline = disconnected(paths[0])
        left = hf_source.hub_remaining_bytes(repo, hub) if not offline else model['bytes']
        total = int(model['bytes'])
        done = max(0, total - left)
        complete = not offline and hf_source.hub_complete(repo, hub)
        state = 'disconnected' if offline else 'installed' if complete else saved.get(key, 'not_installed')
        if live.get('repo') == repo:
            state = 'downloading' if live.get('active') else ('installed' if complete else
                     live['state'] if live.get('state') in ('paused', 'failed') else 'not_installed')
        elif state == 'downloading':
            state = 'paused'  # restart preserves bytes; no implicit new consent
        speed = model_choices._speed(key, done) if state == 'downloading' else None
        disk_b, frees_b, shared_e = owned_measure(p, paths)
        plan['features'].append(dict(id=key, name='FLUX 3 [klein] ' + variant,
            endpoint='/models/choices/hub', hub=True, pro=False, enabled=True,
            state=state, disk_bytes=disk_b, frees_bytes=frees_b, shared_elsewhere=shared_e, bytes=total,
            **share_facts(p, paths, disk_b, frees_b, shared_e),
            drive=model_choices.volume(paths[0])[1] if not offline else '', path=str(paths[0].resolve()),
            progress=dict(done=done, total=total, speed=speed,
                          eta=int(left / speed) if speed else None)))
    roots = [Path(p.MODELS_DIR), targets(p, 'flux2')[0], Path(p.MUSIC_MODELS), Path(p.SPEECH_MODELS), Path(p.H3_MODELS)]
    roots.extend(path for key in FEATURES if hasattr(p, key + '_paths') for path in feature_paths(p, key))
    roots.extend(targets(p, 'hub:' + variant)[0] for variant in hub_catalog(p))
    roots.extend(path for repo in p._repos() for path in repo_targets(p, repo))
    # The fit table's verdict on every extra row too (versions, add-ons): the
    # full list shows one status per row, the same words as the main models.
    import model_fit
    table = model_fit.table(getattr(p, 'STATE_DIR', None))
    free = (plan.get('machine') or {}).get('free')
    for row, rid in [(r, r['id']) for r in plan['features']] + [(r, 'repo:' + r['key']) for r in plan['library']]:
        size_b = int(row.get('bytes') or float(row.get('size_gb') or 0) * 1e9)
        row['fit_row'] = model_choices.row_fit(p, table, rid, installed=row.get('state') == 'installed',
                                               need_disk=size_b + model_choices.RESERVE, free=free)
        # The LTX-2.5 High add-on serves High, which streams below 48 GB from the
        # "ltx.high_streamed" floor; without this the Models page fell back to 48.
        if rid == 'repo:hq_25' and not row.get('min_ram_gb'):
            from ram_limits import ram_limit
            row['min_ram_gb'] = int(ram_limit('ltx.high_streamed'))
    plan['community'] = community_rows(p, table, free, plan.get('cards'))
    _pro_rows_fn = getattr(p, 'pro_install_models_rows', None)
    try:
        plan['pro_speedups'] = list(_pro_rows_fn()) if callable(_pro_rows_fn) else []
    except Exception:                                              # noqa: BLE001
        plan['pro_speedups'] = []
    import model_community
    plan['community_ack'] = model_community.acknowledged(p)
    plan['storage'] = storage(p)
    plan['used_bytes'] = size(roots)
    try:
        plan['drive_used_bytes'] = size(roots, Path(p.MODELS_DIR).stat().st_dev)
    except OSError:
        plan['drive_used_bytes'] = 0
    return plan


def community_rows(p, table, free, cards=None):
    """The community shelf: author, licence and source before any download; the same fit check
    as the engine it runs on (memory class, free space); one plain line on every row."""
    import model_community
    rows = []
    cards = {c['id']: c for c in cards or []}
    for e in model_community.entries():
        # Community MODELS only (owner, 26 Nov 2026): other people's ports or versions of a
        # model on an engine we ship. Adapters (LoRAs) have their own browser in the app.
        if e.get('kind') != 'model':
            continue
        cid = 'community:' + e['id']
        try:
            paths = model_community.targets(p, e['id'])
        except Exception:                                          # noqa: BLE001
            continue
        on = model_community.installed(p, e)
        job = model_community.status(e['id'])
        state = 'installed' if on else job.get('state') or ('paused' if any(str(x).endswith('.phosphene-part') for x in paths) else 'not_installed')
        total = sum(f['size'] for f in e['files'])
        base = cards.get(e['base']) or {}
        disk, frees, elsewhere = owned_measure(p, paths)
        fit = model_choices.row_fit(p, table, e['base'], code_fits=bool(base.get('fits', True)), installed=on,
                                    need_disk=total + model_choices.RESERVE, free=free)
        fit.update(group='community', time=None, needs=[e['base']])
        rows.append(dict(id=cid, name=e['name'], line=e['what'], author=e['author'], licence=e['licence'],
                         source=e['source'], engine=e['repo'], bytes=total, size=total, state=state, installed=on,
                         disk_bytes=disk, frees_bytes=frees, shared_elsewhere=elsewhere, trigger=e.get('trigger'),
                         **share_facts(p, paths, disk, frees, elsewhere),
                         base=e['base'], base_installed=bool(base.get('installed')), fit_row=fit,
                         progress=dict(done=job.get('done', 0), total=total, speed=None, eta=None) if job else None))
    return rows


def community_action(p, key, action, ack):
    import model_community
    cid = str(key or '')[10:] if str(key or '').startswith('community:') else ''
    e = model_community.entry(cid)
    if e is None:
        return {'error_code': 'selection'}, 400
    if action == 'pause':
        code, payload = model_community.pause(cid)
        return payload, code
    if action not in ('download', 'repair'):
        return {'error_code': 'selection'}, 400
    if not model_community.acknowledged(p):
        if not ack:
            return {'error_code': 'ack'}, 409
        model_community.acknowledge(p)
    # Our fit check still runs: the engine it rides on must run on this Mac.
    import model_fit
    table = model_fit.table(getattr(p, 'STATE_DIR', None))
    if (model_fit.cell(table, e['base'], model_choices._ram_gb(p)) or {}).get('v') == 'no':
        return {'error_code': 'fit'}, 400
    try:
        free = model_choices.volume(model_community.targets(p, cid)[0])[2]
    except OSError:
        return {'error_code': 'drive'}, 409
    model_choices.asked_again(p, key)
    code, payload = model_community.start(p, cid, free, model_choices.RESERVE, repair=action == 'repair')
    storage_changed()
    return payload, code


def remove(p, key):
    # Inline picture generation holds the GPU gate without occupying STATE.current.
    # Take it non-blocking so a model cannot disappear beneath that job either.
    if key == 'ace_music' and Path(p.ace_status()['folder']) != Path(p.MODELS_DIR) / 'ace_music':
        return {'error': 'This folder belongs to you. Studio will leave it in place.'}, 409
    gpu = getattr(p, '_GPU_LOCK', None)
    if gpu is not None and not gpu.acquire(blocking=False):
        return {'error': 'Stop running jobs first.'}, 409
    try:
        return _remove_idle(p, key)
    finally:
        if gpu is not None:
            gpu.release()


def _remove_idle(p, key):
    """Conservatively refuse all queued/running work. Hold the job lock through deletion."""
    with p.LOCK, model_choices.LOCK:
        if p.STATE.get('current') or p.STATE.get('queue') or model_choices.RUNNING.locked():
            return {'error': 'Stop queued or running jobs and downloads first.'}, 409
        if getattr(p, 'restart_busy_status', lambda *a: {})(None, [], False).get('busy'):
            return {'error': 'A model download or setup is running.'}, 409
        app = getattr(p, 'app_models_state', lambda: None)()
        if app and app.get('active'):
            return {'error': 'The Mac app is downloading models.'}, 409
        if any(model_choices._download_active(p, x) for x in model_choices.IDS):
            return {'error': 'A download is using the models. Pause it first.'}, 409
        if any(getattr(p, name + '_status', lambda: {})().get('installing') for name in FEATURES):
            return {'error': 'A download is using the models. Pause it first.'}, 409
        import model_community
        if model_community.busy(p) or (key.startswith('community:') and model_community.writer_busy(p, key[10:])):
            return {'error': 'A download is using the models. Pause it first.'}, 409
        try:
            paths = targets(p, key)
        except ValueError as exc:
            return {'error': str(exc)}, 400
        if any(disconnected(x) for x in paths):
            return {'error': 'Drive not connected.'}, 409
        if shared_elsewhere(p, paths):
            return {'error': 'This model is stored in a folder another copy of Phosphene or another app '
                             'uses, so it is not removed here.', 'shared_elsewhere': True}, 409
        locks = []
        try:
            cache_repo = (hub_catalog(p)[key[4:]]['repo'] if key.startswith('hub:') else
                          model_choices._flux2_repo_id(p) if key == 'flux2' else
                          model_choices._z_image_repo_id(p) if key == 'z_image' else
                          model_choices._flux3_repo(p) if key == 'flux3' else None)
            if cache_repo:
                held = hub_writer_locks(p, cache_repo)
                if held is None:
                    return {'error': 'A download is using this model.'}, 409
                locks.extend(held)
            for folder in dict.fromkeys(x if x.is_dir() else x.parent for x in paths if x.exists()):
                fd = p.pack_folder_lock(folder)
                if fd is None:
                    return {'error': 'A download is using this model.'}, 409
                locks.append(fd)
            disk_before, freed = measure(paths)
            try:
                others = shared_with(p, paths) if disk_before - freed > 100_000_000 else []
            except Exception:                                      # noqa: BLE001
                others = []
            for path in paths:
                # Resolve directory links explicitly: keep the link and its working destination.
                if path.is_dir():
                    resolved = path.resolve()
                    for child in resolved.iterdir():
                        if child.is_dir() and not child.is_symlink():
                            p.shutil.rmtree(child)
                        else:
                            child.unlink()
                elif path.is_file():
                    # A linked weight must free its bytes while retaining the drive link.
                    path.resolve().unlink()
            state = model_choices.read(p)
            if key in state.get('selected', []):
                state['selected'].remove(key)
            if key in state.get('actions', []):
                state['actions'].remove(key)
                state.get('item_states', {}).pop(key, None)
            if cache_repo:
                model_choices.hub_forget(cache_repo)
            if key.startswith('community:'):
                model_community.forget(key[10:])
            state.get('center_hub', {}).pop(key, None)
            # The person removed this model on purpose: nothing may fetch it
            # again by itself (an update, a rescue, a background queue).
            # The 8-bit video version is the registry's q8_25 pack: either name keeps it removed.
            also = {'repo:' + model_choices.Q8_KEY} if key == 'ltx_q8' else set()
            state['removed'] = sorted(set(state.get('removed') or []) | {key} | also)
            state.setdefault('decided', True)
            model_choices.save(p, state)
            storage_changed()
            siblings_changed()
            getattr(p, 'h3_status_invalidate', lambda: None)()
            return {'ok': True, 'freed': freed, **({'shared_with': others} if others else {})}, 200
        finally:
            p.pack_folder_unlock(locks)
