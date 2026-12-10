"""Anonymous Remote usage and health counts at the authenticated Pro gateway.

No protocol changes. Never inspect device records, retain operation arguments,
or forward exception text, prompts, filenames or identifiers.
Only successful actions are counted in `remote_action`; render retry responses
marked duplicate are skipped. Health events (`remote_pair`, `remote_issue`) and
render tagging (`via: "remote"`) obey the same Studio analytics switch.

Request-path hooks perform only a nonblocking `put_nowait` handoff into a
bounded queue (dropping when full) with no shared lock against disk, settings,
or heartbeat work. A single background worker drains the queue sequentially and
runs the daily heartbeat, delivering through the existing Studio capture path
without spawning per-event threads.
"""
from __future__ import annotations

import functools
import http.client
import inspect
import json
import os
import queue
import socket
import ssl
import threading
import time
from pathlib import Path

ENGINES = frozenset(('ltx', 'h3', 'qwen', 'flux', 'flux2', 'flux3', 'ideogram',
                     'zimage', 'yue', 'yue2', 'speech', 'oneshot', 'image', 'music'))
ACTIONS = {
    'submit': 'generate',
    'make': 'generate',
    'cancel': 'cancel',
    'stop': 'stop',
    'revoice': 'revoice',
}
OPS = frozenset((
    'hello', 'ticket', 'options', 'status', 'submit', 'forms', 'make', 'photo',
    'cancel', 'stop', 'revoice', 'outputs', 'thumb', 'file', 'preview',
))
ACTION_OPS = frozenset(('submit', 'make', 'cancel', 'stop', 'revoice', 'file'))
RPC_REASONS = frozenset((
    'bad', 'expired', 'removed', 'disk', 'busy', 'slow', 'licence', 'pro',
    'refused', 'gone', 'thumb', 'mac',
))
RELAY_REASONS = frozenset((
    'unavailable', 'licence', 'auth', 'http', 'timeout', 'dns', 'tls', 'network', 'other',
))
PROTOCOL_REASONS = frozenset((
    'version_mismatch', 'unknown_op', 'unexpected_field', 'bad_message',
))
PAIR_OUTCOMES = frozenset(('approved', 'denied', 'expired'))
PAIR_STAGES = frozenset(('confirm', 'qr'))

RELAY_COOLDOWN_S = 300.0
RPC_ISSUE_COOLDOWN_S = 60.0
POLL_ISSUE_COOLDOWN_S = 60.0
FILE_FAIL_DEDUP_S = 300.0
HEARTBEAT_INTERVAL_S = 900.0
QUEUE_CAP = 128

_MAX_TRACKED_JOBS = 1024
_MAX_EXPIRED_PIDS = 256
_MAX_COOLDOWN_KEYS = 256
_MAX_FAILED_FILE_REQS = 256

# Strictly separated locks:
# - _job_ids_lock: pure in-memory _remote_job_ids dict (never held across I/O/settings/heartbeat)
# - _jobs_file_lock: _jobs_file_cache only (used by is_remote_job on render completion, never Remote request path)
# - _heartbeat_lock: serializes heartbeat() settings/device reads & writes (never acquired on Remote request path)
# - _worker_lock: starts/tracks the single background worker thread (never held across I/O or delivery)
_job_ids_lock = threading.Lock()
_jobs_file_lock = threading.Lock()
_heartbeat_lock = threading.Lock()
_worker_lock = threading.Lock()
_tls = threading.local()

_remote_ref: list = [None]
_remote_job_ids: dict[str, float] = {}
_jobs_file_cache: tuple = ('', -1, -1, frozenset())

# Single bounded queue and single background worker thread.
_queue: queue.Queue = queue.Queue(maxsize=QUEUE_CAP)
_worker_thread: threading.Thread | None = None
_heartbeat_target = None
_heartbeat_due: float | None = None
_dropped_events: int = 0

# Worker-owned state (mutated only by the single worker thread or when idle in _reset_state).
_expired_pids: dict[bytes, float] = {}
_issue_cooldowns: dict[tuple, float] = {}
_failed_file_reqs: dict[str, float] = {}


def queue_size() -> int:
    """Current number of queued telemetry items."""
    return _queue.qsize()


def dropped_count() -> int:
    """Number of telemetry items dropped because the bounded queue was full."""
    return _dropped_events


def _ensure_worker() -> None:
    """Start the single daemon worker thread if not already alive."""
    global _worker_thread
    with _worker_lock:
        if _worker_thread is not None and _worker_thread.is_alive():
            return
        t = threading.Thread(target=_worker_loop, name='remote-analytics-worker', daemon=True)
        t.start()
        _worker_thread = t


def _enqueue(item: tuple) -> bool:
    """Nonblocking handoff to the single background worker. Drops when full."""
    global _dropped_events
    try:
        t = _worker_thread
        if t is None or not t.is_alive():
            _ensure_worker()
        _queue.put_nowait(item)
        return True
    except queue.Full:
        _dropped_events += 1
        return False
    except Exception:
        return False


def flush(timeout: float = 5.0) -> bool:
    """Wait until all previously queued items have been processed by the worker."""
    t = _worker_thread
    if t is None or not t.is_alive():
        return True
    done = threading.Event()
    try:
        _queue.put(('_flush', done), timeout=timeout)
    except queue.Full:
        return False
    return done.wait(timeout)


def _reset_state() -> None:
    """Clear in-memory caches/cooldowns and pending queue (for deterministic tests)."""
    global _jobs_file_cache, _heartbeat_target, _heartbeat_due, _dropped_events
    with _worker_lock:
        _heartbeat_target = None
        _heartbeat_due = None
        t = _worker_thread
    while True:
        try:
            _queue.get_nowait()
        except queue.Empty:
            break
    _dropped_events = 0
    with _job_ids_lock:
        _remote_job_ids.clear()
    with _jobs_file_lock:
        _jobs_file_cache = ('', -1, -1, frozenset())
    if t is not None and t.is_alive():
        done = threading.Event()
        try:
            _queue.put(('_reset', done), timeout=2.0)
            done.wait(2.0)
        except queue.Full:
            pass
    else:
        _expired_pids.clear()
        _issue_cooldowns.clear()
        _failed_file_reqs.clear()


def _deliver_event(P, event: str, props: dict) -> None:
    """Deliver one event synchronously on the single worker thread.

    Uses the existing Studio capture/delivery helpers directly so zero
    per-event threads are spawned and at most one Remote delivery is in flight.
    Falls back to `P._analytics_capture` for lightweight test stubs.
    """
    try:
        deliver = getattr(P, '_analytics_deliver', None)
        enabled = getattr(P, '_analytics_enabled', None)
        clean = getattr(P, '_analytics_clean_props', None)
        with_ctx = getattr(P, '_analytics_with_context', None)
        install_id = getattr(P, '_analytics_install_id', None)
        if (callable(deliver) and callable(enabled) and callable(clean)
                and callable(with_ctx) and callable(install_id)):
            if not enabled():
                return
            refusal = getattr(P, '_analytics_refusal_event', None)
            if callable(refusal):
                event, props = refusal(event, props or {})
            iso_now = getattr(P, 'iso_now', None)
            payload = {
                'event': str(event)[:64],
                'props': with_ctx(clean(props or {})),
                'install_id': install_id(),
                'ts': time.time(),
                'at': iso_now() if callable(iso_now) else time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime()),
                'utc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            }
            is_test_rig = getattr(P, '_analytics_is_test_rig', None)
            if callable(is_test_rig) and is_test_rig():
                payload['props']['test_rig'] = True
            deliver(payload)
            return
        capture = getattr(P, '_analytics_capture', None)
        if callable(capture):
            capture(event, props)
    except Exception:
        pass


def _clean_proto(val) -> int | None:
    if isinstance(val, int) and not isinstance(val, bool) and 0 <= val <= 999:
        return val
    return None


def _safe_op(op) -> str:
    return op if isinstance(op, str) and op in OPS else 'other'


def engine_class(args):
    if not isinstance(args, dict):
        return 'other'
    value = args.get('engine') or args.get('form')
    if isinstance(value, str) and value.startswith('image:'):
        return 'image'
    return value if isinstance(value, str) and value in ENGINES else 'other'


def action_props(op, args, result):
    """Closed vocabulary; never forward raw args, device IDs or response fields."""
    if not isinstance(args, dict) or not isinstance(result, tuple) or len(result) != 2:
        return None
    kind, payload = result
    if kind == 'J' and isinstance(payload, dict):
        if payload.get('ok') is not True or payload.get('duplicate') is True:
            return None
        action = ACTIONS.get(op)
        if action:
            return {'action': action, 'engine_class': engine_class(args)}
    # Download attempts, not playback or Save to Photos (old phones do not tell us).
    if op == 'file' and kind == 'B' and args.get('offset') == 0:
        return {'action': 'media_download', 'engine_class': 'other'}
    return None


def classify_relay_exc(exc) -> str:
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return 'timeout'
    if isinstance(exc, socket.gaierror):
        return 'dns'
    if isinstance(exc, ssl.SSLError):
        return 'tls'
    if isinstance(exc, (ConnectionError, http.client.HTTPException, OSError)):
        return 'network'
    return 'other'


def classify_relay_state(state) -> str:
    return {
        'unavailable': 'unavailable',
        'licence-unavailable': 'licence',
        'error': 'auth',
    }.get(str(state or ''), 'other')


def _version_mismatch_props(mac_proto: int | None, phone_proto: int | None) -> dict:
    props: dict = {'kind': 'protocol', 'reason': 'version_mismatch'}
    if mac_proto is not None:
        props['mac_proto'] = mac_proto
    if phone_proto is not None:
        props['phone_proto'] = phone_proto
    return props


def _phone_proto_from(args) -> int | None:
    if not isinstance(args, dict):
        return None
    for key in ('proto', 'client_proto', 'protocol'):
        v = _clean_proto(args.get(key))
        if v is not None:
            return v
    return None


def check_hello_mismatch(args, result) -> dict | None:
    """Detect phone/Mac protocol or forms version mismatch on a successful hello."""
    if not isinstance(args, dict) or not isinstance(result, tuple) or len(result) != 2:
        return None
    kind, payload = result
    if kind != 'J' or not isinstance(payload, dict) or payload.get('ok') is not True:
        return None
    p_proto = _phone_proto_from(args)
    m_proto = _clean_proto(payload.get('proto'))
    p_forms = _clean_proto(args.get('forms'))
    m_forms = _clean_proto(payload.get('forms'))
    if (p_proto is not None and m_proto is not None and p_proto != m_proto) or (
        p_forms is not None and m_forms is not None and p_forms != m_forms
    ):
        return _version_mismatch_props(m_proto if m_proto is not None else 3, p_proto)
    return None


def classify_dispatch_error(op, args, exc, remote=None) -> dict | None:
    """Map an exception raised by Gateway.dispatch to closed-vocabulary remote_issue props."""
    op_err_cls = getattr(remote, 'OpError', None)
    is_op_err = (op_err_cls is not None and isinstance(exc, op_err_cls)) or type(exc).__name__ == 'OpError'
    if not is_op_err:
        return {'kind': 'rpc', 'op': _safe_op(op), 'reason': 'mac'}
    code = getattr(exc, 'code', 'bad')
    if op == 'preview' and code == 'none':
        return None
    msg = str(exc)
    if msg == 'unknown operation':
        return {'kind': 'protocol', 'reason': 'unknown_op', 'op': _safe_op(op)}
    if msg.startswith('unexpected field:'):
        if op == 'hello' and isinstance(args, dict):
            p_proto = _phone_proto_from(args)
            p_forms = _clean_proto(args.get('forms'))
            m_proto = _clean_proto(getattr(remote, 'PROTO_VERSION', 3))
            if m_proto is None:
                m_proto = 3
            m_forms = _clean_proto(getattr(remote, 'FORMS_VERSION', 1))
            if m_forms is None:
                m_forms = 1
            if (p_proto is not None and p_proto != m_proto) or (p_forms is not None and p_forms != m_forms):
                return _version_mismatch_props(m_proto, p_proto)
        return {'kind': 'protocol', 'reason': 'unexpected_field', 'op': _safe_op(op)}
    if msg == 'bad message':
        return {'kind': 'protocol', 'reason': 'bad_message'}
    reason = code if isinstance(code, str) and code in RPC_REASONS else 'other'
    return {'kind': 'rpc', 'op': _safe_op(op), 'reason': reason}


def classify_dispatch_failure_result(op, result) -> dict | None:
    """Map a ('J', {'ok': False, ...}) response from Gateway.dispatch to remote_issue props."""
    if not isinstance(result, tuple) or len(result) != 2:
        return None
    kind, payload = result
    if kind != 'J' or not isinstance(payload, dict) or payload.get('ok') is not False:
        return None
    code = payload.get('code')
    if isinstance(code, str) and code in RPC_REASONS:
        reason = code
    elif op == 'cancel':
        reason = 'gone'
    elif op == 'stop':
        reason = 'refused'
    else:
        reason = 'other'
    return {'kind': 'rpc', 'op': _safe_op(op), 'reason': reason}


def _file_req_id(op, args) -> str | None:
    if op != 'file' or not isinstance(args, dict):
        return None
    fid = args.get('id')
    if isinstance(fid, str) and fid:
        return fid
    return None


def _allow_file_failure(file_req_id: str | None, now_mono: float) -> bool:
    """Allow at most one failure count per file request (chunk 0 or first failure)."""
    if not file_req_id:
        return True
    prev = _failed_file_reqs.get(file_req_id)
    if prev is not None and now_mono - prev < FILE_FAIL_DEDUP_S:
        return False
    if len(_failed_file_reqs) >= _MAX_FAILED_FILE_REQS:
        cutoff = now_mono - FILE_FAIL_DEDUP_S
        for k in [k for k, v in _failed_file_reqs.items() if v < cutoff]:
            _failed_file_reqs.pop(k, None)
        if len(_failed_file_reqs) >= _MAX_FAILED_FILE_REQS:
            oldest = sorted(_failed_file_reqs, key=_failed_file_reqs.get)[:_MAX_FAILED_FILE_REQS // 2]
            for k in oldest:
                _failed_file_reqs.pop(k, None)
    _failed_file_reqs[file_req_id] = now_mono
    return True


def _allow_issue(key: tuple, cooldown: float, now: float | None = None) -> bool:
    if cooldown <= 0:
        return True
    t = time.monotonic() if now is None else float(now)
    prev = _issue_cooldowns.get(key)
    if prev is not None and t - prev < cooldown:
        return False
    if len(_issue_cooldowns) >= _MAX_COOLDOWN_KEYS:
        cutoff = t - max(RELAY_COOLDOWN_S, RPC_ISSUE_COOLDOWN_S, POLL_ISSUE_COOLDOWN_S)
        for k in [k for k, v in _issue_cooldowns.items() if v < cutoff]:
            _issue_cooldowns.pop(k, None)
        if len(_issue_cooldowns) >= _MAX_COOLDOWN_KEYS:
            _issue_cooldowns.clear()
    _issue_cooldowns[key] = t
    return True


def _process_issue(P, props: dict | None, now_mono: float, file_req_id: str | None = None) -> None:
    if not isinstance(props, dict):
        return
    try:
        kind = props.get('kind')
        reason = props.get('reason')
        op = props.get('op', '')
        if op == 'file' and not _allow_file_failure(file_req_id, now_mono):
            return
        if kind == 'relay':
            cooldown = RELAY_COOLDOWN_S
            key = ('relay', reason)
        elif kind == 'protocol':
            cooldown = POLL_ISSUE_COOLDOWN_S
            key = ('protocol', reason, op)
        elif kind == 'rpc':
            cooldown = RPC_ISSUE_COOLDOWN_S
            key = ('rpc', op)
        else:
            cooldown = RPC_ISSUE_COOLDOWN_S
            key = (kind, op, reason)
        if cooldown > 0 and not _allow_issue(key, cooldown, now=now_mono):
            return
        _deliver_event(P, 'remote_issue', props)
    except Exception:
        pass


def emit_issue(P, props: dict | None, *, now: float | None = None, file_req_id: str | None = None) -> None:
    """Nonblocking handoff for a `remote_issue` event."""
    if not isinstance(props, dict):
        return
    t = time.monotonic() if now is None else float(now)
    _enqueue(('issue', P, props, t, file_req_id))


def emit_pair(P, outcome: str, stage: str, *, expired_pid=None) -> None:
    """Nonblocking handoff for a `remote_pair` event."""
    if outcome in PAIR_OUTCOMES and stage in PAIR_STAGES:
        _enqueue(('pair', P, outcome, stage, expired_pid))


def _enqueue_action(P, props: dict) -> None:
    _enqueue(('action', P, props))


def _note_remote_job(job_id: str) -> None:
    if not isinstance(job_id, str) or not job_id:
        return
    now = time.monotonic()
    with _job_ids_lock:
        if len(_remote_job_ids) >= _MAX_TRACKED_JOBS:
            oldest = sorted(_remote_job_ids, key=_remote_job_ids.get)[:_MAX_TRACKED_JOBS // 2]
            for k in oldest:
                _remote_job_ids.pop(k, None)
        _remote_job_ids[job_id] = now


def _jobs_on_disk(state_dir) -> frozenset[str]:
    global _jobs_file_cache
    if not state_dir:
        return frozenset()
    path = Path(state_dir) / 'remote' / 'jobs.json'
    path_s = str(path)
    try:
        st = os.lstat(path)
    except OSError:
        return frozenset()
    if os.path.islink(path_s):
        return frozenset()
    with _jobs_file_lock:
        c_path, c_mt, c_sz, c_ids = _jobs_file_cache
        if c_path == path_s and c_mt == st.st_mtime_ns and c_sz == st.st_size:
            return c_ids
    try:
        fd = os.open(path_s, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
        try:
            raw = os.read(fd, 1 << 20)
        finally:
            os.close(fd)
        doc = json.loads(raw.decode('utf-8'))
        jobs = doc.get('jobs') if isinstance(doc, dict) else None
        ids = frozenset(k for k in (jobs or {}) if isinstance(k, str)) if isinstance(jobs, dict) else frozenset()
    except Exception:
        return frozenset()
    with _jobs_file_lock:
        _jobs_file_cache = (path_s, st.st_mtime_ns, st.st_size, ids)
    return ids


def is_remote_job(P, job) -> bool:
    """True when a Studio render job was queued from Phosphene Remote."""
    try:
        if not isinstance(job, dict):
            return False
        params = job.get('params')
        if isinstance(params, dict) and params.get('session_tag') == 'remote':
            return True
        jid = job.get('id')
        if not isinstance(jid, str) or not jid:
            return False
        with _job_ids_lock:
            if jid in _remote_job_ids:
                return True
        rem = _remote_ref[0]
        gw = getattr(rem, 'GATEWAY', None) if rem is not None else None
        store = getattr(gw, 'store', None)
        jobs = getattr(store, 'jobs', None)
        if isinstance(jobs, dict) and jid in jobs:
            return True
        return jid in _jobs_on_disk(getattr(P, 'STATE_DIR', None))
    except Exception:
        return False


def _mark_expired_pid(pid) -> bool:
    if not isinstance(pid, (bytes, str)) or not pid:
        return False
    key = pid if isinstance(pid, bytes) else pid.encode('utf-8', 'replace')
    if key in _expired_pids:
        return False
    if len(_expired_pids) >= _MAX_EXPIRED_PIDS:
        oldest = sorted(_expired_pids, key=_expired_pids.get)[:_MAX_EXPIRED_PIDS // 2]
        for k in oldest:
            _expired_pids.pop(k, None)
    _expired_pids[key] = time.monotonic()
    return True


def _raw_method(cls, name: str):
    """Return an ordinary instance method on `cls`, skipping static/class/property descriptors."""
    raw = inspect.getattr_static(cls, name, None)
    if raw is None or isinstance(raw, (staticmethod, classmethod, property)):
        return None
    return getattr(cls, name, None)


def _inspect_sig(fn, required: tuple[str, ...] = (), *, need_self: bool = True) -> inspect.Signature | None:
    """Inspect a method signature once at install time.

    Returns the Signature only when it exposes a positional receiver (when
    `need_self` is True) and every parameter name in `required` as a named
    parameter (not `*args`/`**kwargs`); otherwise returns None so telemetry
    skips wrapping that method instead of guessing its call shape.
    """
    if not callable(fn):
        return None
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return None
    params = sig.parameters
    if need_self:
        if not params:
            return None
        first = next(iter(params.values()))
        if first.kind not in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD):
            return None
    for name in required:
        p = params.get(name)
        if p is None or p.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD):
            return None
    return sig


def _bind_args(sig: inspect.Signature, args: tuple, kwargs: dict) -> dict | None:
    """Bind call arguments for read-only telemetry inspection (never mutates call)."""
    try:
        bound = sig.bind(*args, **kwargs)
        bound.apply_defaults()
        return bound.arguments
    except Exception:
        return None


def _install_gateway(P, remote) -> None:
    gateway = getattr(remote, 'Gateway', None)
    if gateway is None:
        return

    original_dispatch = _raw_method(gateway, 'dispatch')
    if original_dispatch is not None and not getattr(original_dispatch, '_usage_wrapped', False):
        sig_dispatch = _inspect_sig(original_dispatch, ('op', 'args'), need_self=True)
        if sig_dispatch is not None:
            @functools.wraps(original_dispatch)
            def dispatch(*args, **kwargs):
                _tls.dispatched = True
                try:
                    result = original_dispatch(*args, **kwargs)
                except Exception as exc:
                    try:
                        bound = _bind_args(sig_dispatch, args, kwargs)
                        if bound is not None:
                            op = bound['op']
                            op_args = bound['args']
                            props = classify_dispatch_error(op, op_args, exc, remote)
                            if props is not None:
                                emit_issue(P, props, file_req_id=_file_req_id(op, op_args))
                    except Exception:
                        pass
                    raise
                try:
                    bound = _bind_args(sig_dispatch, args, kwargs)
                    if bound is not None:
                        op = bound['op']
                        op_args = bound['args']
                        props = action_props(op, op_args, result)
                        if props is not None:
                            _enqueue_action(P, props)
                        if op in ('submit', 'make', 'revoice') and isinstance(result, tuple) and len(result) == 2:
                            kind, payload = result
                            if kind == 'J' and isinstance(payload, dict) and payload.get('ok') is True:
                                _note_remote_job(payload.get('id'))
                        if op == 'hello':
                            mismatch = check_hello_mismatch(op_args, result)
                            if mismatch is not None:
                                emit_issue(P, mismatch)
                        fail_props = classify_dispatch_failure_result(op, result)
                        if fail_props is not None:
                            emit_issue(P, fail_props, file_req_id=_file_req_id(op, op_args))
                except Exception:
                    pass
                return result

            dispatch._usage_wrapped = True
            gateway.dispatch = dispatch

    original_rpc = _raw_method(gateway, '_rpc')
    if original_rpc is not None and not getattr(original_rpc, '_usage_wrapped', False):
        sig_rpc = _inspect_sig(original_rpc, (), need_self=True)
        if sig_rpc is not None:
            @functools.wraps(original_rpc)
            def _rpc(*args, **kwargs):
                _tls.in_rpc = True
                _tls.dispatched = False
                _tls.rpc_op_err = None
                try:
                    res = original_rpc(*args, **kwargs)
                finally:
                    dispatched = getattr(_tls, 'dispatched', False)
                    op_err = getattr(_tls, 'rpc_op_err', None)
                    _tls.in_rpc = False
                    _tls.dispatched = False
                    _tls.rpc_op_err = None
                try:
                    if (not dispatched and isinstance(res, tuple) and len(res) >= 1 and res[0] == 200
                            and op_err is not None):
                        code, msg = op_err
                        if msg == 'bad message':
                            emit_issue(P, {'kind': 'protocol', 'reason': 'bad_message'})
                        elif code == 'expired':
                            emit_issue(P, {'kind': 'rpc', 'op': 'other', 'reason': 'expired'})
                        else:
                            reason = code if isinstance(code, str) and code in RPC_REASONS else 'other'
                            emit_issue(P, {'kind': 'rpc', 'op': 'other', 'reason': reason})
                except Exception:
                    pass
                return res

            _rpc._usage_wrapped = True
            gateway._rpc = _rpc

    op_err_cls = getattr(remote, 'OpError', None)
    original_op_init = _raw_method(op_err_cls, '__init__') if op_err_cls is not None else None
    if original_op_init is not None and not getattr(original_op_init, '_usage_wrapped', False):
        sig_op_init = _inspect_sig(original_op_init, ('message',), need_self=True)
        if sig_op_init is not None:
            op_self_param = next(iter(sig_op_init.parameters))

            @functools.wraps(original_op_init)
            def op_err_init(*args, **kwargs):
                result = original_op_init(*args, **kwargs)
                try:
                    if getattr(_tls, 'in_rpc', False) and not getattr(_tls, 'dispatched', False):
                        bound = _bind_args(sig_op_init, args, kwargs)
                        if bound is not None:
                            self_obj = bound[op_self_param]
                            code = getattr(self_obj, 'code', None)
                            if not isinstance(code, str):
                                code = bound.get('code', 'bad')
                            _tls.rpc_op_err = (code, str(bound['message']))
                except Exception:
                    pass
                return result

            op_err_init._usage_wrapped = True
            op_err_cls.__init__ = op_err_init

    original_confirm = _raw_method(gateway, 'confirm')
    if original_confirm is not None and not getattr(original_confirm, '_usage_wrapped', False):
        sig_confirm = _inspect_sig(original_confirm, ('allow',), need_self=True)
        if sig_confirm is not None:
            @functools.wraps(original_confirm)
            def confirm(*args, **kwargs):
                ok = original_confirm(*args, **kwargs)
                try:
                    if ok is True:
                        bound = _bind_args(sig_confirm, args, kwargs)
                        if bound is not None:
                            emit_pair(P, 'approved' if bound['allow'] else 'denied', 'confirm')
                except Exception:
                    pass
                return ok

            confirm._usage_wrapped = True
            gateway.confirm = confirm

    original_device = _raw_method(gateway, '_device')
    if original_device is not None and not getattr(original_device, '_usage_wrapped', False):
        sig_device = _inspect_sig(original_device, ('dev_id', 'now'), need_self=True)
        if sig_device is not None:
            dev_self_param = next(iter(sig_device.parameters))

            @functools.wraps(original_device)
            def _device(*args, **kwargs):
                was_expired_pending = False
                try:
                    bound = _bind_args(sig_device, args, kwargs)
                    if bound is not None:
                        self_obj = bound[dev_self_param]
                        dev_id = bound['dev_id']
                        now_val = bound['now']
                        store = getattr(self_obj, 'store', None)
                        devs = getattr(store, 'devices', None)
                        if isinstance(devs, dict):
                            dev = devs.get(dev_id)
                            if isinstance(dev, dict) and not dev.get('confirmed') and now_val > dev.get('pending_until', 0):
                                was_expired_pending = True
                except Exception:
                    pass
                res = original_device(*args, **kwargs)
                try:
                    if was_expired_pending and res is None:
                        emit_pair(P, 'expired', 'confirm')
                except Exception:
                    pass
                return res

            _device._usage_wrapped = True
            gateway._device = _device

    original_pair = _raw_method(gateway, '_pair')
    if original_pair is not None and not getattr(original_pair, '_usage_wrapped', False):
        sig_pair = _inspect_sig(original_pair, ('now',), need_self=True)
        if sig_pair is not None:
            pair_self_param = next(iter(sig_pair.parameters))

            @functools.wraps(original_pair)
            def _pair(*args, **kwargs):
                expired_pid = None
                try:
                    bound = _bind_args(sig_pair, args, kwargs)
                    if bound is not None:
                        self_obj = bound[pair_self_param]
                        now_val = bound['now']
                        p = getattr(self_obj, 'pairing', None)
                        if isinstance(p, dict) and not p.get('consumed') and now_val > p.get('expires', 0):
                            expired_pid = p.get('pid')
                except Exception:
                    pass
                res = original_pair(*args, **kwargs)
                try:
                    if expired_pid is not None and isinstance(res, tuple) and res and res[0] == 410:
                        emit_pair(P, 'expired', 'qr', expired_pid=expired_pid)
                except Exception:
                    pass
                return res

            _pair._usage_wrapped = True
            gateway._pair = _pair

    original_pairing_state = _raw_method(gateway, 'pairing_state')
    if original_pairing_state is not None and not getattr(original_pairing_state, '_usage_wrapped', False):
        sig_ps = _inspect_sig(original_pairing_state, (), need_self=True)
        if sig_ps is not None:
            ps_self_param = next(iter(sig_ps.parameters))

            @functools.wraps(original_pairing_state)
            def pairing_state(*args, **kwargs):
                expired_pid = None
                try:
                    bound = _bind_args(sig_ps, args, kwargs)
                    if bound is not None:
                        self_obj = bound[ps_self_param]
                        p = getattr(self_obj, 'pairing', None)
                        now_fn = getattr(self_obj, 'now', time.time)
                        if isinstance(p, dict) and not p.get('consumed') and not p.get('device'):
                            if now_fn() > p.get('expires', 0):
                                expired_pid = p.get('pid')
                except Exception:
                    pass
                res = original_pairing_state(*args, **kwargs)
                try:
                    if expired_pid is not None:
                        emit_pair(P, 'expired', 'qr', expired_pid=expired_pid)
                except Exception:
                    pass
                return res

            pairing_state._usage_wrapped = True
            gateway.pairing_state = pairing_state


def _install_relay(P, remote) -> None:
    relay_cls = getattr(remote, 'RelayClient', None)
    if relay_cls is None:
        return

    original_conn = _raw_method(relay_cls, '_conn')
    if original_conn is not None and not getattr(original_conn, '_usage_wrapped', False):
        sig_conn = _inspect_sig(original_conn, (), need_self=True)
        if sig_conn is not None:
            conn_self_param = next(iter(sig_conn.parameters))

            @functools.wraps(original_conn)
            def _conn(*args, **kwargs):
                try:
                    return original_conn(*args, **kwargs)
                except Exception as exc:
                    try:
                        bound = _bind_args(sig_conn, args, kwargs)
                        if bound is not None:
                            self_obj = bound[conn_self_param]
                            stopping = getattr(self_obj, 'stopping', None)
                            if stopping is None or not stopping.is_set():
                                emit_issue(P, {'kind': 'relay', 'reason': classify_relay_exc(exc)})
                    except Exception:
                        pass
                    raise

            _conn._usage_wrapped = True
            relay_cls._conn = _conn

    original_post = _raw_method(relay_cls, '_post')
    if original_post is not None and not getattr(original_post, '_usage_wrapped', False):
        sig_post = _inspect_sig(original_post, ('path',), need_self=True)
        if sig_post is not None:
            post_self_param = next(iter(sig_post.parameters))

            @functools.wraps(original_post)
            def _post(*args, **kwargs):
                try:
                    res = original_post(*args, **kwargs)
                except Exception as exc:
                    try:
                        bound = _bind_args(sig_post, args, kwargs)
                        if bound is not None:
                            self_obj = bound[post_self_param]
                            stopping = getattr(self_obj, 'stopping', None)
                            if stopping is None or not stopping.is_set():
                                emit_issue(P, {'kind': 'relay', 'reason': classify_relay_exc(exc)})
                    except Exception:
                        pass
                    raise
                try:
                    bound = _bind_args(sig_post, args, kwargs)
                    if bound is not None:
                        path = bound['path']
                        if path in ('/mac/poll', '/mac/reply') and isinstance(res, tuple) and res:
                            st = res[0]
                            if st not in (200, 204, 401):
                                emit_issue(P, {'kind': 'relay', 'reason': 'http'})
                except Exception:
                    pass
                return res

            _post._usage_wrapped = True
            relay_cls._post = _post

    original_renew = _raw_method(relay_cls, '_renew')
    if original_renew is not None and not getattr(original_renew, '_usage_wrapped', False):
        sig_renew = _inspect_sig(original_renew, (), need_self=True)
        if sig_renew is not None:
            renew_self_param = next(iter(sig_renew.parameters))

            @functools.wraps(original_renew)
            def _renew(*args, **kwargs):
                ok = original_renew(*args, **kwargs)
                try:
                    if ok is False:
                        bound = _bind_args(sig_renew, args, kwargs)
                        if bound is not None:
                            self_obj = bound[renew_self_param]
                            emit_issue(P, {'kind': 'relay', 'reason': classify_relay_state(getattr(self_obj, 'state', ''))})
                except Exception:
                    pass
                return ok

            _renew._usage_wrapped = True
            relay_cls._renew = _renew


def install(P, remote):
    """Wrap before boot, so LAN and relay use the same authenticated hooks."""
    if remote is None:
        return
    _remote_ref[0] = remote
    _ensure_worker()
    _install_gateway(P, remote)
    _install_relay(P, remote)


def heartbeat(P, now=None):
    """At most once per UTC day per Studio install, persisted across restarts.

    Uses only `_heartbeat_lock` (never acquired by Remote request-path hooks)
    and delivers sequentially on the calling thread (the single worker in
    production).
    """
    try:
        if not P._analytics_enabled():
            return
        day = time.strftime('%Y-%m-%d', time.gmtime(time.time() if now is None else now))
        with _heartbeat_lock:
            if P.get_settings().get('analytics_remote_day') == day:
                return
            count = len(P._remote_devices())
            bucket = '0' if count == 0 else '1' if count == 1 else '2-3' if count <= 3 else '4+'
            with P._SETTINGS_LOCK:
                P._settings_write_delta({'analytics_remote_day': day})
        _deliver_event(P, 'remote_paired', {'paired': count > 0, 'phones_bucket': bucket})
    except Exception:
        pass


def _worker_loop() -> None:
    """Single background worker draining Remote telemetry and running daily heartbeat."""
    global _heartbeat_due
    while True:
        with _worker_lock:
            target = _heartbeat_target
            due = _heartbeat_due
        if target is not None and due is not None and time.monotonic() >= due:
            with _worker_lock:
                if _heartbeat_target is target:
                    _heartbeat_due = time.monotonic() + HEARTBEAT_INTERVAL_S
            heartbeat(target)
            continue

        timeout: float | None = None
        if target is not None and due is not None:
            timeout = max(0.0, due - time.monotonic())

        try:
            item = _queue.get(timeout=timeout)
        except queue.Empty:
            continue

        try:
            kind = item[0]
            if kind == '_flush':
                item[1].set()
            elif kind == '_reset':
                _expired_pids.clear()
                _issue_cooldowns.clear()
                _failed_file_reqs.clear()
                item[1].set()
            elif kind == '_wake':
                pass
            elif kind == 'action':
                _, P_arg, props = item
                _deliver_event(P_arg, 'remote_action', props)
            elif kind == 'pair':
                _, P_arg, outcome, stage, expired_pid = item
                if expired_pid is not None and not _mark_expired_pid(expired_pid):
                    continue
                if outcome in PAIR_OUTCOMES and stage in PAIR_STAGES:
                    _deliver_event(P_arg, 'remote_pair', {'outcome': outcome, 'stage': stage})
            elif kind == 'issue':
                _, P_arg, props, now_mono, file_req_id = item
                _process_issue(P_arg, props, now_mono, file_req_id)
        except Exception:
            pass


def start(P):
    """Idempotently start the single Remote analytics worker and schedule daily heartbeat."""
    global _heartbeat_target, _heartbeat_due
    try:
        with _worker_lock:
            _heartbeat_target = P
            _heartbeat_due = 0.0
        _ensure_worker()
        try:
            _queue.put_nowait(('_wake',))
        except queue.Full:
            pass
    except Exception:
        pass
