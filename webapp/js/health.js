// webapp/js/health.js — extracted verbatim from the panel page's inline
// script block (slice 3 of docs/ARCHITECTURE.md). ES module: top-level
// declarations are module-private; the publish block at the bottom is
// the module's public surface.
// ====== Version pill (the "magic button") ======
//
// One always-visible pill in the header that changes content + colour
// based on /version state. Clicking it does the right thing for the
// current state — no modal, no nested click flows.
//
// Backend: a daemon thread polls GitHub every 30 minutes (commits API
// for the SHA + raw VERSION file for the human-friendly Y1.NNN label)
// and exposes the result at /version. The JS polls /version every 5
// minutes (cheap; pre-computed dict read). When the user clicks while
// behind, /version/pull does the actual `git pull` server-side; the
// user still has to Stop+Start phosphene in Pinokio to apply.
//
// Rationale: users keep telling us "I clicked Update but I don't see
// the new features" — by the time the feedback reaches us we've usually
// pushed three more commits. The pill turns the loop from
// "hope-they-noticed" into a literal one-click action.

let _versionState = null;
let _versionRestartPending = false;   // set after a successful /version/pull;
                                      // pill turns into a "restart" reminder.

async function refreshVersionPill() {
  try {
    const r = await fetch('/version');
    _versionState = await r.json();
  } catch (e) {
    return;             // network blip; don't blow away last good state
  }
  // Reconcile the client-only restart flag against the server's authoritative
  // state. _versionRestartPending is set after a pull that moved the tree
  // (~line 791) and lives purely in this page's memory: nothing ever cleared
  // it, and Pinokio reuses the same webview across an app Stop -> Start, so
  // the flag — and the "Restart Phosphene" pill — outlived the restart that
  // was supposed to satisfy it. Users could only escape it by quitting
  // Pinokio entirely (the page finally torn down and reloaded), reported on
  // the back of issue #114. Once a pull has moved the tree the running
  // process reports stale_process=true until it restarts, so the flag can
  // only coexist with a healthy, current process AFTER the restart actually
  // happened — either this same page now polling the new process, or a fresh
  // server that no longer remembers the pull. Clear it then. We only touch
  // the client PULL flag; the server's own stale_process pill (a promote
  // landing under a long-lived panel) is untouched and still shows.
  if (_versionRestartPending && _versionState
      && !_versionState.stale_process
      && !(_versionState.post_update && _versionState.post_update.outcome === 'pending')
      && !(((_versionState.behind_by) | 0) > 0)) {
    _versionRestartPending = false;
  }
  renderVersionPill();
  try { _ubRender(_versionState); } catch (e) {}
  try { _maybeShowUpdateModal(_versionState); } catch (e) {}
  try { _maybeShowBroadcastModal(_versionState); } catch (e) {}
}

function _phEsc(t) {
  return String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
}

function _versionDisplayLabel(s) {
  // Prefer the human Y1.NNN VERSION file label. Fall back to the short
  // SHA for older checkouts that predate the VERSION file. Last-resort
  // ellipsis when nothing's known yet.
  return s.local_version || s.local_short || '…';
}

function _versionRemoteLabel(s) {
  return s.remote_version || s.remote_short || 'latest';
}

function _versionBuildLabel(version, short) {
  // A build is named unambiguously only by BOTH halves: the VERSION label is
  // what a user recognises, the SHA is what actually separates two builds
  // carrying the same label.
  if (version && short) return `${version} (${short})`;
  return version || short || 'an unknown build';
}

function renderVersionPill() {
  const updateLabel = document.getElementById('settingsUpdateAvailable');
  if (updateLabel && _versionState && !window.phosAppUpdate) {
    const v = _versionState.behind_by > 0 ? _versionState.remote_version : '';
    updateLabel.hidden = !v;
    updateLabel.textContent = v ? T('settings.update_available', 'Update available ({version})', {version: v}) : '';
  }
  const pill = document.getElementById('versionPill');
  if (!pill) return;
  const s = _versionState || {};
  const local = _versionDisplayLabel(s);
  const remote = _versionRemoteLabel(s);
  // Reset every state class; exactly one is added below.
  pill.classList.remove('pill-update','pill-current','pill-dev','pill-checking','pill-restart','pill-busy','pill-app');
  pill.style.display = '';

  // The Mac app updates the studio itself (Phosphene -> Check for Updates...)
  // and installs it from a release tarball: no git, nothing to pull, no
  // GitHub poll. The pill names the build - version and the commit the
  // tarball shipped - and a click copies it for a bug report.
  if (isMacApp() || s.app_updates) {
    pill.classList.add('pill-app');
    const sha = s.local_short || '';
    // The version is the first thing in the header (owner, 8 Nov): "v5.0.7", clear and not grey.
    const vlabel = /^\d/.test(local) ? 'v' + local : local;
    pill.innerHTML = `<b class="vp-ver">${_phEsc(vlabel)}</b>` + (sha ? `<span class="vp-detail"> · ${_phEsc(sha)}</span>` : '');
    _renderAppUpdatePill(s);
    pill.title = `Phosphene ${_versionBuildLabel(s.local_version, s.local_short)}. `
      + T('health.to_update_use_phosphene_check', 'To update, use Phosphene \u2192 Check for Updates\u2026')
      + T('health.click_to_copy_your_build', '\nClick to copy your build details for a bug report.');
    return;
  }

  const repair = s.post_update || {};
  if (repair.outcome === 'pending' && repair.state !== 'done') {
    pill.classList.add('pill-busy');
    pill.textContent = repair.state === 'failed' ? T('health.retry_update', 'Retry update') : T('health.preparing_update', 'Preparing update');
    pill.title = repair.error || 'Waiting for dependency repair to finish.';
    return;
  }

  // Pill text leads with the MEANING of the state, not the version code.
  // Earlier build showed bare "Y1.005" which read as a label rather than
  // a status — users didn't realize they could click it. Now every state
  // uses plain English so a user glancing at the header understands at
  // a glance whether they're current, behind, or need to restart.

  // Highest-priority state: a pull just happened and the panel needs a
  // restart to load the new code.
  if (_versionRestartPending) {
    pill.classList.add('pill-restart');
    pill.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-arrow-clockwise-bold"/></svg>Restart Phosphene';
    const v = s.pull_pulled_to_version || s.pull_pulled_to_short || 'the new code';
    // SYS-29: the non-full-update case now self-restarts on click
    // (panelRestart(), same as the stale-process case below) instead of
    // asking for a manual Stop -> Start.
    pill.title = s.pull_requires_full_update
      ? T('health.v_is_downloaded_finish_in_pinokio', '{v} is downloaded. To finish, stop Phosphene in Pinokio and press Update there (Stop and Start is not enough this time).', {v})
      : T('health.v_is_downloaded_click_to', '{v} is downloaded. Click to restart and use it.', {v});
    return;
  }
  // Same restart affordance for a checkout that advanced UNDER this
  // process (a promote landing while a long-lived panel serves) — the
  // server compares HEAD-on-disk with HEAD-at-boot on every /version.
  // Without this the 2026-08-14 incident repeats: newer code on disk,
  // stale code in memory, and nothing anywhere saying so.
  if (s.stale_process) {
    if (!window._staleReported) { window._staleReported = true; _uiEvent('update_prompt', {action: 'restart_needed'}); }
    pill.classList.add('pill-restart');
    pill.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-arrow-clockwise-bold"/></svg>Restart to finish update';
    // Name BOTH builds, each with its SHA. Most fixes land without a VERSION
    // bump, so on dev the two labels read the same number and a tooltip built
    // from labels alone said "Phosphene 4.6.0 is on disk, but this panel
    // process loaded 4.6.0" — an alarm that names nothing.
    pill.title = `Running ${_versionBuildLabel(s.local_version, s.local_short)}`
      + ` — but ${_versionBuildLabel(s.disk_version, s.disk_short)} is on disk.`
      + T('health.click_stop_start_in_pinokio', ' Click Stop → Start in Pinokio (or restart the panel) to load it.');
    return;
  }
  // Suppressed (dev branch / dirty tree / no git).
  // 2026-05-21 — Mr Bizarro report: Reddit users on dev were confused
  // because the pill showed an old VERSION string (e.g. "2.0.5") while
  // they had pulled fresh code. Now we append the short SHA + commit
  // date so every dev build is uniquely identifiable. Lets us tell a
  // user "you're on 3.0.0 · dev · <your-sha> (2026-05-21) — please
  // pull again, latest is <newer-sha>" instead of just shrugging.
  //
  // The placeholders are deliberate. This comment used to carry two REAL
  // SHAs, formatted exactly like the stamp it describes, and it ships inside
  // the served page — so grepping the page for the running build answered
  // with a 2026-05-21 commit, in the stamp's own format, with total
  // confidence. build_stamp_text() puts the true answer in the page now, as
  // <meta name="phosphene-build">.
  if (s.suppress_reason) {
    pill.classList.add('pill-dev');
    const sha = s.local_short || '';
    const date = s.local_commit_date || '';
    const trail = sha ? ` · ${sha}${date ? ` (${date})` : ''}` : '';
    const branchLabel = (s.local_branch && s.local_branch !== 'main')
      ? s.local_branch : 'dev';
    // The SHA/date tail is what pushes a 1300px (Pinokio-sized) header over
    // budget and clips the health chip; below 1400px CSS hides .vp-detail.
    const _esc = (t) => String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    pill.innerHTML = `${_esc(local)} · ${_esc(branchLabel)}<span class="vp-detail">${_esc(trail)}</span>`;
    pill.title = T('health.update_check_paused', 'Update check paused: {suppress_reason}.', {suppress_reason: s.suppress_reason})
      + (sha ? `\nFull SHA: ${s.local_sha || sha}` : '')
      + T('health.click_to_copy_a_paste', '\nClick to copy a paste-ready debug string.');
    return;
  }
  // Behind origin/main — eye-catching action prompt.
  if (!s.error && s.checked_ts && (s.behind_by | 0) > 0) {
    pill.classList.add('pill-update');
    pill.innerHTML = `<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-arrow-up"/></svg>Update to ${remote}`;
    pill.title = T('health.you_have_local_remote_is', 'You have {local}; {remote} is out. Click to update.', {local, remote});
    return;
  }
  // Last check errored (offline).
  if (s.error) {
    pill.classList.add('pill-dev');
    pill.textContent = `${local} · offline`;
    pill.title = T('health.couldn_t_reach_github_com', 'Couldn\'t reach github.com ({error}). Click to retry.', {error: s.error});
    return;
  }
  // Current with origin/main.
  if (s.checked_ts && (s.behind_by | 0) === 0) {
    pill.classList.add('pill-current');
    // The words sit in their own span so a narrow title bar can drop them and
    // keep the tick and the number (the tick already says "up to date").
    pill.innerHTML = `<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-check-bold"/></svg><span class="vp-state">${T('health.up_to_date', 'Up to date ·')} </span>${local}`;
    pill.title = T('health.you_re_on_the_latest', 'You\'re on {local}, the latest version. Click to re-check now.', {local});
    return;
  }
  // First poll hasn't landed yet.
  pill.classList.add('pill-checking');
  pill.textContent = `Checking · ${local}`;
  pill.title = T('health.checking_for_updates', 'Checking for updates…');
}


// ---- The pop-up: updates announce themselves, broadcasts reach everyone ----
//
// Announce a new release at startup, and remember Later for that release.
// The header remains available for a manual update. Developer notices use a
// separate once-per-id dismissal and the same 30-minute server poll.
// The one Phosphene loading mark, small: the header's own markup (footer mark), cloned.
// CSS .ph-mark-mini sets the size; Reduce Motion stops it like every other mark.
window.phosMiniMark = function phosMiniMark() {
  const src = document.querySelector('header .ph-mark');
  return '<span class="ph-mark ph-mark-mini" aria-hidden="true">' + (src ? src.innerHTML : '') + '</span>';
};
window._phModalOpen = false;
window._updModalShownThisLoad = false;
window._bcHandled = Object.create(null);

function _phModalShow(opts) {
  const wrap = document.getElementById('phModalWrap');
  if (!wrap || window._phModalOpen) return false;
  // `tone` generalizes the old broadcast-only styling: 'broadcast' (cyan,
  // maintainer notes) or 'danger' (red, a destructive confirm — Stop
  // mid-render and friends). opts.broadcast still works for callers that
  // predate this.
  const tone = opts.tone || (opts.broadcast ? 'broadcast' : '');
  const toneClass = tone ? 'is-' + tone : '';
  document.getElementById('phModalKicker').textContent = opts.kicker || '';
  document.getElementById('phModalKicker').className = toneClass;
  document.getElementById('phModalTitle').textContent = opts.title || '';
  document.getElementById('phModalBody').textContent = opts.body || '';
  const prim = document.getElementById('phModalPrimary');
  const sec = document.getElementById('phModalSecondary');
  prim.textContent = opts.primaryLabel || 'OK';
  prim.className = toneClass;
  prim.onclick = () => { _phModalClose(); if (opts.onPrimary) opts.onPrimary(); };
  if (opts.secondaryLabel) {
    sec.hidden = false;
    sec.textContent = opts.secondaryLabel;
    sec.onclick = () => { _phModalClose(); if (opts.onSecondary) opts.onSecondary(); };
  } else {
    sec.hidden = true;
  }
  // A confirm the user dismisses with Escape or a click outside must count
  // as "no" (onCancel), never silently vanish leaving the caller thinking
  // its onPrimary/onSecondary will still fire.
  wrap.onclick = (ev) => {
    if (ev.target === wrap) { _phModalClose(); if (opts.onCancel) opts.onCancel(); }
  };
  wrap._cancelModal = () => { _phModalClose(); if (opts.onCancel) opts.onCancel(); };
  wrap.hidden = false;
  window._phModalOpen = true;
  // The scaffold focuses the first button unless focus is already inside.
  if (opts.focusPrimary) prim.focus();
  return true;
}

// Smaller installs (17 Nov 2026): once the compact H3 engine is built and
// validated, the 41 GB full-precision copy it was built from is used only by
// the explicit Full (bf16) choice. Ask ONCE: the server remembers any answer
// but yes (h3_source_retire_dismiss), never asks during a render, and checks
// the compact engine again before it removes anything. Settings keeps the
// same action for later.
window._h3RetireAsked = false;
function noteH3SourceRetire(h3) {
  const r = h3 && h3.source_retire;
  if (!r || !r.offer || window._h3RetireAsked || window._phModalOpen) return;
  if (typeof LAST_STATUS !== 'undefined' && LAST_STATUS && LAST_STATUS.current) return;
  window._h3RetireAsked = true;
  const gb = Math.round((r.bytes || 0) / 1e9);
  const keep = () => { fetch('/h3/source/retire/dismiss', { method: 'POST', body: new URLSearchParams({}) }).catch(() => {}); };
  _phModalShow({
    kicker: T('health.h3_free_kicker', 'Hailuo H3'),
    title: T('health.h3_free_title', 'Free {gb} GB on this Mac?', {gb}),
    body: T('health.h3_free_body', 'Hailuo H3 renders with its Compact engine. The {gb} GB full-precision copy it was built from is no longer used, and removing it does not change your videos. If you ever choose Full (bf16), Settings can download it again.', {gb}),
    primaryLabel: T('health.h3_free_yes', 'Free {gb} GB', {gb}),
    secondaryLabel: T('health.h3_free_keep', 'Keep it'),
    onPrimary: () => { fetch('/h3/source/retire', { method: 'POST', body: new URLSearchParams({}) }).catch(() => {}); },
    onSecondary: keep,
    onCancel: keep,
  });
}

function _phModalClose() {
  const wrap = document.getElementById('phModalWrap');
  if (wrap) wrap.hidden = true;
  window._phModalOpen = false;
}

// The page's one analytics channel (v4.9.7): a closed set of (event, props)
// the server allowlists — how the update pop-up was answered, a broadcast
// seen, the Editor opened/exported. Fire-and-forget; never throws.
function _uiEvent(event, props) {
  try {
    const fd = new URLSearchParams(Object.assign({event}, props || {}));
    fetch('/analytics/ui', {method: 'POST', body: fd, keepalive: true}).catch(() => {});
  } catch (_) {}
}

// install_step `first_use` (growth pass, 2026-10-19): the first click or key
// press anyone makes on this page, once per install, ever. Pinokio auto-runs
// Start when the ~37 GB install finishes, so a panel can boot with nobody in
// front of it; this is what tells "nobody ever looked" from "looked and left".
// A hover or a scroll is not a person deciding to use the app, so only
// pointerdown/keydown count. At most one localhost POST per page load; the
// SERVER owns once-per-install (_analytics_install_step), deliberately not
// localStorage: every install on a Mac is served from the same origin, so a
// browser-side flag would silence a reinstall's new install id for good.
function armFirstUseReport() {
  const opts = {capture: true, passive: true};
  const fire = () => {
    document.removeEventListener('pointerdown', fire, opts);
    document.removeEventListener('keydown', fire, opts);
    _uiEvent('install_step', {step: 'first_use'});
  };
  document.addEventListener('pointerdown', fire, opts);
  document.addEventListener('keydown', fire, opts);
}

function _maybeShowUpdateModal(st) {
  if (window._updModalShownThisLoad || window._phModalOpen) return;
  if (!st || st.error || st.suppress_reason || !st.checked_ts) return;
  if (isMacApp() || st.app_updates) return;     // the app owns updates
  if ((st.behind_by | 0) <= 0 || _versionRestartPending) return;
  const remote = st.remote_version || st.remote_short || 'a new version';
  const local = st.local_version || st.local_short || 'your build';
  // Wait for saved preferences, then respect Later for this release across reloads.
  if (!window._ubStarSettings) return;
  if (String(window._ubStarSettings.update_banner_dismissed || '') === String(remote)) return;
  window._updModalShownThisLoad = true;
  _uiEvent('update_prompt', {action: 'shown'});
  _phModalShow({
    kicker: T('health.update_available', 'Update available'),
    title: T('health.release_available', 'Phosphene {remote} is available. You are on {local}.', {remote, local}),
    // Owner, 16 Nov 2026: this pop-up only says a new version is out and
    // how to update. No invitation to move to the Mac app here.
    body: T('health.update_how', 'To update, press Update now, then Restart now when it is ready (about a minute). Your queue, settings and models stay. You can also use Update in Pinokio, then Start.'),
    primaryLabel: T('health.update_now', 'Update now'),
    secondaryLabel: T('health.later', 'Later'),
    onPrimary: () => {
      _uiEvent('update_prompt', {action: 'update_now'});
      const go = document.getElementById('ubUpdate');
      if (go) { go.disabled = true; go.textContent = T('health.updating', 'Updating…'); }
      versionDoPull({skipConfirm: true});
    },
    onSecondary: () => {
      _uiEvent('update_prompt', {action: 'later'});
      window._ubStarSettings.update_banner_dismissed = String(remote);
      _ubSaveSetting({update_banner_dismissed: String(remote)});
      _ubRender(st);
    },
  });
}

function _maybeShowBroadcastModal(st) {
  if (window._phModalOpen || !window._ubStarSettings) return;
  const b = st && st.broadcast;
  if (!b || !b.id || window._bcHandled[b.id]) return;
  const seen = ((window._ubStarSettings || {}).broadcast_seen_ids) || [];
  if (seen.indexOf(b.id) !== -1) { window._bcHandled[b.id] = true; return; }
  window._bcHandled[b.id] = true;
  _phModalShow({
    broadcast: true,
    kicker: T('health.from_the_developer', 'From the developer'),
    title: b.title || 'A note from Phosphene',
    body: b.body || '',
    primaryLabel: T('health.got_it', 'Got it'),
    onPrimary: () => {
      _uiEvent('broadcast_seen', {});
      const ids = seen.concat([b.id]).slice(-50);
      window._ubStarSettings = Object.assign(window._ubStarSettings || {},
                                             {broadcast_seen_ids: ids});
      _ubSaveSetting({broadcast_seen_ids: ids.join(',')});
    },
  });
}

// ---- Update banner -------------------------------------------------------
//
// The pill has always known we were behind; it just said so quietly, in the
// header, and required a click to even check. This says it once, loudly, and
// then gets out of the way permanently for that version.
//
// The star ask rides HERE and nowhere else on purpose: it is the one moment
// the user is already waiting on us, and it appears at most once per install.
// Clicking through or saying "already did" writes a local flag — there is no
// way to ask GitHub whether a given person starred the repo without making
// them log into GitHub inside a local video panel, and that trade is not worth
// a prompt. The analytics side is a COUNT of clicks and carries no identity,
// which is the same contract as every other event we send.
window._ubStarSettings = null;

function _ubRender(s) {
  const el = document.getElementById('updateBanner');
  if (!el) return;
  const repair = (s && s.post_update) || {};
  if (!isMacApp() && !(s && s.app_updates) && repair.outcome === 'pending') {
    el.hidden = false;
    _ubRestartState(s.disk_version || s.pull_pulled_to_version || 'the candidate', false);
    return;
  }
  // Never under the Mac app: its own updater (Sparkle) owns updates.
  const behind = !isMacApp() && !(s && s.app_updates)
    && (s && !s.error && s.checked_ts && (s.behind_by | 0) > 0);
  const remote = (s && (s.remote_version || s.remote_short)) || '';
  // A pull already happened this session — the banner's job is done, the
  // restart pill takes over from here.
  if (!behind || _versionRestartPending) { el.hidden = true; return; }
  const cfg = window._ubStarSettings || {};
  if (String(cfg.update_banner_dismissed || '') === String(remote) && remote) {
    el.hidden = true; return;
  }
  const local = (s.local_version || s.local_short || 'your build');
  document.getElementById('ubTitle').textContent =
    `Phosphene ${remote} is available`;
  document.getElementById('ubSub').textContent =
    T('health.you_are_on', 'You are on {local}.', {local}) + (s.behind_more_than ? T('health.30_commits_behind', ' 30+ commits behind.') : '');
  const star = document.getElementById('ubStar');
  if (star) star.hidden = !!cfg.star_prompt_done;
  el.hidden = false;
}

// After a successful pull the banner stops being an offer and becomes the
// instruction. Returns true when it handled the message, so the caller can skip
// its alert fallback (a panel with the banner hidden still gets the modal).
function _ubRestartState(newVersion, requiresFullUpdate) {
  const el = document.getElementById('updateBanner');
  if (!el || el.hidden) return false;
  const star = document.getElementById('ubStar');
  if (star) star.hidden = true;
  const title = document.getElementById('ubTitle');
  const sub = document.getElementById('ubSub');
  const go = document.getElementById('ubUpdate');
  const later = document.getElementById('ubLater');
  if (title) title.textContent = `Version ${newVersion} is ready to start`;
  // SYS-29: this used to hide `go` and tell the user to go click Stop
  // then Start in Pinokio themselves -- a second, manual mechanism
  // sitting right next to panelRestart() (the one-click, 409-guarded
  // self-restart this same file already uses for the stale-process
  // case). No reason the banner's Update needed a human to finish what
  // it started: when the pull didn't touch dependencies, the SAME
  // button now finishes the job by calling panelRestart() directly.
  // When it DID touch dependencies, a self-restart genuinely can't
  // reinstall them (that needs Pinokio's own Update, which reinstalls
  // the venv) -- that's the one case still asking for a manual step,
  // and it says exactly why.
  // Beta, after 4.17.4: the pull is followed by post_update.sh, run by the
  // panel itself (the step Pinokio's Update runs). Until it is done the
  // banner says so and Restart waits; a failure names why.
  const pu = ((_versionState || {}).post_update) || {};
  if (pu.pending || pu.active || pu.state === 'failed') {
    if (title) title.textContent = pu.state === 'failed'
      ? T('health.the_update_did_not_finish', 'The update did not finish')
      : `Preparing version ${newVersion}...`;
    if (sub) {
      // Plain words (17 Nov 2026): the raw reason stays one click away under
      // Details, never the main line.
      const esc = (t) => String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
      if (pu.state === 'failed') {
        sub.innerHTML = esc(T('health.press_try_again_if_it', 'Press Try again. If it fails again, stop Phosphene in Pinokio and press Update there.'))
          + (pu.error ? '<details class="h3-diag"><summary>' + esc(T('health.details_for_troubleshooting', 'Details for troubleshooting'))
            + '</summary><p>' + esc(pu.error) + '</p></details>' : '');
      } else {
        sub.textContent = T('health.finishing_the_update_restart_now', 'Finishing the update. Restart now appears when it is done, in about a minute.');
      }
    }
    if (go) {
      go.hidden = pu.state !== 'failed';
      go.disabled = false;
      go.textContent = T('health.try_again', 'Try again');
      go.onclick = async () => {
        go.disabled = true;
        try { await fetch('/version/finish', { method: 'POST' }); } catch (e) {}
        _ubFollowPostUpdate(newVersion);
      };
    }
    if (pu.state !== 'failed') _ubFollowPostUpdate(newVersion);
  } else if (requiresFullUpdate && !pu.state) {
    if (sub) sub.textContent = T('health.to_finish_this_update_stop', 'To finish this update, stop Phosphene in Pinokio and press Update there. Stop and Start is not enough this time.');
    if (go) go.hidden = true;
  } else {
    if (sub) sub.textContent = T('health.your_queue_and_settings_are', 'Your queue and settings are preserved across the restart.');
    if (go) {
      go.hidden = false;
      go.disabled = false;
      go.textContent = T('health.restart_now', 'Restart now');
      go.onclick = async () => {
        _uiEvent('update_prompt', {action: 'banner_restart'});
        go.disabled = true;
        go.textContent = T('health.restarting', 'Restarting\u2026');
        // Codex UI-10: a refused restart (409 while a render runs) or a
        // failed one used to leave this button disabled on "Restarting…"
        // for good. panelRestart() says whether a restart is under way;
        // when it isn't, the same button is usable again.
        const started = await panelRestart();
        if (!started) {
          go.disabled = false;
          go.textContent = T('health.restart_now', 'Restart now');
        }
      };
    }
  }
  if (later) { later.textContent = T('health.dismiss', 'Dismiss'); }
  el.classList.add('ub-done');
  return true;
}

// Poll /version while post_update.sh runs; repaint the banner as it moves,
// and hand over to the Restart now state when it is done.
let _ubPostUpdateTimer = null;
function _ubFollowPostUpdate(newVersion) {
  clearTimeout(_ubPostUpdateTimer);
  _ubPostUpdateTimer = setTimeout(async () => {
    try {
      const r = await fetch('/version', { cache: 'no-store' });
      if (r.ok) _versionState = await r.json();
    } catch (e) { /* keep polling */ }
    const pu = ((_versionState || {}).post_update) || {};
    _ubRestartState(newVersion, !!((_versionState || {}).pull_requires_full_update) && !pu.state);
  }, 2000);
}

async function _ubSaveSetting(patch) {
  Object.assign(window._ubStarSettings || (window._ubStarSettings = {}), patch);
  try {
    // /settings is form-encoded — a JSON body parses to nothing and returns
    // a cheerful ok:true while saving absolutely nothing.
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(patch)) form.set(k, String(v));
    await fetch('/settings', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: form.toString(),
    });
  } catch (e) { /* a failed write just means we ask again next boot */ }
}

function _ubWire() {
  const go = document.getElementById('ubUpdate');
  if (go) go.onclick = () => {
    _uiEvent('update_prompt', {action: 'banner_update'});
    go.disabled = true;
    go.textContent = T('health.updating', 'Updating…');
    // Straight to the pull, with no confirm: this button already said what it
    // does. Reuses the pill's implementation, not a second copy of it.
    versionDoPull({skipConfirm: true});
  };
  const later = document.getElementById('ubLater');
  if (later) later.onclick = () => {
    _uiEvent('update_prompt', {action: 'banner_later'});
    const s = _versionState || {};
    if (window._ubStarSettings) window._ubStarSettings.update_banner_dismissed = String(s.remote_version || s.remote_short || '');
    _ubSaveSetting({update_banner_dismissed: String(s.remote_version || s.remote_short || '')});
    const el = document.getElementById('updateBanner');
    if (el) el.hidden = true;
  };
  const link = document.getElementById('ubStarLink');
  if (link) link.onclick = () => {
    _ubSaveSetting({star_prompt_done: true});
    const el = document.getElementById('ubStar');
    if (el) el.hidden = true;
    // Anonymous count, no identity — same contract as every other event.
    try { fetch('/star-click', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({via: 'link'})}); } catch (e) {}
  };
  const done = document.getElementById('ubStarDone');
  if (done) done.onclick = () => {
    _ubSaveSetting({star_prompt_done: true});
    const el = document.getElementById('ubStar');
    if (el) el.hidden = true;
    try { fetch('/star-click', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({via: 'already'})}); } catch (e) {}
  };
}
document.addEventListener('DOMContentLoaded', () => {
  _ubWire();
  // Same anonymous count as the banner's link, so the two places agree.
  const sl = document.getElementById('starLink');
  // The header star opens a short thank-you first; the GitHub link lives inside it.
  if (sl) sl.addEventListener('click', (e) => {
    e.preventDefault();
    const ask = document.getElementById('starAsk');
    if (!ask) { window.open(sl.href, '_blank', 'noopener'); return; }
    ask.classList.add('show');
    document.getElementById('starAskGo')?.focus();
  });
  const go = document.getElementById('starAskGo');
  if (go) go.addEventListener('click', () => {
    _ubSaveSetting({star_prompt_done: true});   // retire the banner ask and the twinkle
    sl?.classList.remove('is-calling');
    try { fetch('/star-click', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({via: 'link'})}); } catch (e) {}
    setTimeout(starAskClose, 300);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.getElementById('starAsk')?.classList.contains('show')) starAskClose(); });
  // The banner needs two settings before it can decide anything, and the
  // Settings modal may never be opened — so read them here rather than
  // relying on _settingsCache, which is only populated when that opens.
  fetch('/settings')
    .then(r => r.json())
    .then(d => {
      const st = (d && (d.settings || d)) || {};
      window._ubStarSettings = {
        update_banner_dismissed: st.update_banner_dismissed || '',
        star_prompt_done: !!st.star_prompt_done,
        broadcast_seen_ids: st.broadcast_seen_ids || [],
      };
      // Until they have starred, the header star twinkles now and then (CSS, reduced-motion aware).
      if (!st.star_prompt_done) document.getElementById('starLink')?.classList.add('is-calling');
      if (_versionState) {
        try { _ubRender(_versionState); _maybeShowUpdateModal(_versionState); _maybeShowBroadcastModal(_versionState); } catch (e) {}
      }
    })
    .catch(() => {});
});

// ---- Health chip -----------------------------------------------------------
// Keep status alerts on the chip. Only memory belongs in the popover.
window._hcOpen = false;

function _hcSeverity(el) {
  if (!el) return 0;
  if (el.classList.contains('pill-danger')) return 2;
  if (el.classList.contains('pill-warn')) return 1;
  return 0;
}

function _hcRelocate() {
  const pop = document.getElementById('healthPop');
  if (!pop) return;
  if (pop.parentElement !== document.body) document.body.appendChild(pop);
}

function closeHealthPop() {
  const pop = document.getElementById('healthPop');
  if (pop) pop.hidden = true;
  const chip = document.getElementById('healthChip');
  if (chip) chip.setAttribute('aria-expanded', 'false');
  window._hcOpen = false;
  clearMemoryView();
}

function toggleHealthPop() {
  const pop = document.getElementById('healthPop');
  const chip = document.getElementById('healthChip');
  if (!pop || !chip) return;
  if (window._hcOpen) { closeHealthPop(); return; }
  updateHealthChip();
  const r = chip.getBoundingClientRect();
  pop.hidden = false;                     // measure before placing
  const w = pop.getBoundingClientRect().width;
  pop.style.top = (r.bottom + 6) + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
  chip.setAttribute('aria-expanded', 'true');
  window._hcOpen = true;
  refreshMemoryView();
}

function updateHealthChip() {
  const chip = document.getElementById('healthChip');
  const face = document.getElementById('hcFace');
  if (!chip || !face) return;
  syncMemoryWait();
  const mem = document.getElementById('memPill');
  if (memoryDemo) {
    face.textContent = mem.textContent = memoryReading(memoryDemo);
    face.dataset.short = Math.round(100 * (1 - memoryDemo.free / memoryDemo.total)) + '%';
    chip.classList.toggle('is-danger', memoryDemo.tight);
    return;
  }
  const models = document.getElementById('modelsPill');
  const helper = document.getElementById('helperPill');
  const worst = [mem, models, helper].reduce((a, el) => Math.max(a, _hcSeverity(el)), 0);
  chip.classList.toggle('is-warn', worst === 1);
  chip.classList.toggle('is-danger', worst === 2);
  const clean = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  if (worst > 0) {
    // Name the thing that is wrong. "Attention" tells the user to go looking.
    const bad = [models, helper, mem].find(el => _hcSeverity(el) === worst);
    face.textContent = clean(bad) || 'needs attention';
    // VC-32: keep the affected row visible even on a narrow screen.
    const badLabel = bad === models ? 'models' : bad === helper ? 'helper'
                    : bad === mem ? 'memory' : 'attention';
    face.dataset.short = badLabel;
  } else {
    face.textContent = clean(mem) || 'all good';
    // The narrow-header face (review 2026-09-02): below 1400px the chip
    // shows just the percentage — the full readout was being CLIPPED to
    // "15/64" at Pinokio's window width. CSS swaps to data-short.
    face.dataset.short = ((face.textContent.match(/(\d+)%/) || [])[1] || '') ? (face.textContent.match(/(\d+)%/)[1] + '%') : (face.textContent.split(/[\s·]+/)[0] || '');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  _hcRelocate();
  startMemoryView();
  const chip = document.getElementById('healthChip');
  if (chip) chip.onclick = (ev) => { ev.stopPropagation(); toggleHealthPop(); };
  updateHealthChip();
});
document.addEventListener('click', (ev) => {
  if (!window._hcOpen) return;
  if (ev.target.closest('#healthPop') || ev.target.closest('#healthChip')) return;
  closeHealthPop();
}, true);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && window._hcOpen) closeHealthPop();
});
window.addEventListener('resize', closeHealthPop);

// One click — does the right thing for the current state. Magic button.
// Returns false when no restart happened (refused, failed, or the panel did
// not come back) so a caller's own button can be re-armed (UI-10); on success
// the page reloads.
async function panelRestart() {
  const pill = document.getElementById('versionPill');
  const say = (t) => { if (pill) pill.textContent = t; };
  const expectedCandidate = ((_versionState || {}).post_update || {}).candidate;
  try {
    const r = await fetch('/restart', {method: 'POST'});
    const d = await r.json().catch(() => ({}));
    if (r.status === 409) {
      phosToast(d.error || 'A render is running — stop it first.', 'warn');
      return false;
    }
    if (!d.ok) { phosToast(d.error || 'Restart failed.', 'error'); return false; }
  } catch (e) {
    // The process may have exec'd before the response reached us. That is a
    // SUCCESSFUL restart, not a failure — fall through to polling.
  }
  say('restarting…');
  // Poll until the new image answers, then reload so the browser gets the
  // new HTML too (the whole point: the old page is the stale code).
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 700));
    try {
      const r = await fetch('/version', {cache: 'no-store'});
      if (r.ok) {
        const state = await r.json();
        const result = state.post_update || {};
        if (!expectedCandidate || (result.candidate === expectedCandidate && result.outcome === 'ok')) {
          location.reload(); return true;
        }
      }
    } catch (e) { /* still down */ }
  }
  phosToast(distText(T('health.panel_did_not_come_back', 'Panel did not come back within 60s — start it from Pinokio.'),
                     T('health.the_studio_did_not_come', 'The studio did not come back within 60s — use Studio \u2192 Restart Engine.')), 'error');
  return false;
}

// ---- Mac app: the update pill -----------------------------------------------------------------
// ONE JUDGE (app review 10 Nov, section 2). The app knows what is behind, what was refused and
// what failed, and pushes it: window.phosAppUpdate + the 'phos-app-update' event. The contract
// is docs/APP_UPDATE_STATES.md. For an app that sends caps: ['updateAll'] the pill comes ONLY
// from that push. The studio's own /app-latest (a public, unsigned hint that knows nothing of
// min_app, a quarantined manifest or a failed install) is asked only by apps older than the push,
// and is dropped for good the moment a push with that cap arrives. It used to be a fallback for
// everyone, and kept "Update to vX" up forever on an app the update had refused (U2).
let _appLatest = null;
let _appUpdateShownKey = '';
let _appUpdateClickPending = false;
let _appUpdateClickTimer = null;
let _appUpdateDoneTimer = null;
let _appUpdateDismissedPopKey = '';
let _appUpdateDismissedDoneKey = '';

function _appPushesUpdates(a) {
  return !!(a && Array.isArray(a.caps) && a.caps.includes('updateAll'));
}

// What is behind, as [{kind: 'studio'|'app', version}]. A new app sends `parts`; the 5.0.5-5.0.10
// push carries only the sentence ("Pro 5.0.13 and the app 5.0.11"), which is read here. The Pro
// pack IS the Studio a Pro user runs, so it is named Studio: the number matches the label beside it.
function appUpdateParts(a) {
  const out = [];
  const add = (kind, version) => {
    const k = /^(app|the app)$/i.test(String(kind || '')) ? 'app' : 'studio';
    const v = String(version || '').replace(/^v/i, '').split('-')[0];
    if (v && !out.some(p => p.kind === k)) out.push({ kind: k, version: v });
  };
  if (a && Array.isArray(a.parts)) a.parts.forEach(p => p && add(p.kind, p.version));
  if (!out.length && a && a.what) {
    const rx = /(Studio|Pro|the app)\s+v?(\d[\w.\-]*)/gi;
    let m;
    while ((m = rx.exec(String(a.what)))) add(m[1], m[2]);
  }
  if (!out.length && a && a.target) add('studio', a.target);
  return out.sort((x, y) => (x.kind === 'studio' ? 0 : 1) - (y.kind === 'studio' ? 0 : 1));
}

// "Studio to v5.0.14", "app to v5.0.11", or both. Never one bare number for two things (U10).
function appUpdateName(parts, joiner) {
  return (parts || []).map(p => (p.kind === 'app' ? T('health.the_app_word', 'app') : 'Studio') + (joiner || ' to ') + 'v' + p.version)
    .join(T('health.and_joiner', ' and '));
}

const APP_UPDATE_WAITS = {
  render: T('health.the_clip_that_is_rendering', 'the clip that is rendering finishes'),
  queue: T('health.the_queue_is_empty', 'the queue is empty'),
  model_download: T('health.the_model_download_finishes', 'the model download finishes'),
  engine_install: T('health.the_engine_install_finishes', 'the engine install finishes'),
  app_quit: T('health.you_quit_phosphene_and_open', 'you quit Phosphene and open it again'),
};

// One calm surface in the Studio top bar: the update pill (#appUpdatePill) renders every state
// in place, plus one anchored inline popover (#appUpdatePop) for failed / needs_app details and
// Retry. Zero native popups and zero bottom toasts for state-reporting apps. Pure: (push) -> view.
//   show      is there a top-bar pill    label/title   its words
//   action    what a click sends: 'updateAll' | 'checkUpdate' | null
//   progress  0..1 while downloading (for the inline progress fill), else null
//   detail    one plain sentence shown in the anchored popover for failed / needs_app, else ''
//   cta       button label inside the popover, else ''
//   toast     always null for the single-surface contract (legacy click path uses a single slot)
function appUpdateView(a) {
  a = a || {};
  const parts = appUpdateParts(a);
  const name = appUpdateName(parts);                  // "Studio to v5.0.14"
  const thing = appUpdateName(parts, ' ');            // "Studio v5.0.14"
  let state = String(a.state || '').toLowerCase();
  if (!['available', 'starting', 'downloading', 'waiting', 'switching', 'needs_app', 'failed', 'done'].includes(state)) {
    state = (a.behind && parts.length) ? 'available' : 'idle';     // older pushes without state
  }
  const key = state + '|' + thing + '|' + (a.reason || '') + '|' + (a.message || '');
  const said = String(a.message || '').trim();
  const v = {
    state, parts, key, show: false, label: '', title: '', action: null,
    toast: null, busy: false, done: false, progress: null, detail: '', cta: '',
  };
  if (state === 'idle') return v;
  v.show = true;
  if (state === 'done') {
    v.done = true;
    v.label = said || (thing ? T('health.updated_to', 'Updated to {thing}', {thing}) : T('health.phosphene_is_up_to_date', 'Phosphene is up to date.'));
    v.title = v.label;
    return v;
  }
  if (state === 'available') {
    // One whole sentence per case, so a translation never gets "Actualizar app to v5.0.27".
    const st = parts.find(p => p.kind === 'studio'), ap = parts.find(p => p.kind === 'app');
    v.label = (st && ap) ? T('health.update_studio_and_app_to', 'Update Studio to v{studio} and app to v{app}', {studio: st.version, app: ap.version})
      : ap ? T('health.update_app_to', 'Update app to v{version}', {version: ap.version})
      : st ? T('health.update_studio_to', 'Update Studio to v{version}', {version: st.version})
      : T('health.update_available', 'Update available');
    v.title = T('health.a_newer_version_is_out', 'A newer version is out. Click to install it.');
    v.action = 'updateAll';
  } else if (state === 'starting') {
    v.label = thing
      ? T('health.starting_update_thing', 'Starting {thing}\u2026', {thing})
      : T('health.checking_for_updates', 'Checking for updates\u2026');
    v.title = said || T('health.starting_the_update', 'Starting the update\u2026');
    v.busy = true;
  } else if (state === 'downloading') {
    const pctNum = Number.isFinite(a.progress) ? Math.max(0, Math.min(1, a.progress)) : null;
    const pct = pctNum !== null ? ` ${Math.round(pctNum * 100)}%` : '\u2026';
    v.progress = pctNum;
    v.label = thing
      ? T('health.downloading_thing_pct', 'Downloading {thing}{pct}', {thing, pct})
      : T('health.downloading_update_pct', 'Downloading update{pct}', {pct});
    v.title = said || T('health.the_update_is_downloading_nothing', 'The update is downloading. Nothing to do.');
    v.busy = true;
  } else if (state === 'waiting') {
    const why = APP_UPDATE_WAITS[a.reason] || T('health.phosphene_is_idle', 'Phosphene is idle');
    const shortWaits = {
      render: T('health.waiting_for_render', 'waiting for render'),
      queue: T('health.waiting_for_queue', 'waiting for queue'),
      model_download: T('health.waiting_for_download', 'waiting for download'),
      engine_install: T('health.waiting_for_install', 'waiting for install'),
      app_quit: T('health.ready_on_relaunch', 'ready on next launch'),
    };
    const shortWhy = shortWaits[a.reason] || '';
    v.label = shortWhy
      ? T('health.thing_ready_short_why', '{thing} ready \u00b7 {why}', {thing: thing || T('health.update_noun', 'Update'), why: shortWhy})
      : T('health.thing_is_ready', '{thing} is ready', {thing: thing || T('health.update_noun', 'Update')});
    v.title = said || T('health.thing_downloaded_switches_when', '{thing} is downloaded. It switches over when {why}.', {thing: thing || T('health.the_update', 'The update'), why});
    v.busy = true;
  } else if (state === 'switching') {
    v.label = thing
      ? T('health.switching_to_thing', 'Switching to {thing}\u2026', {thing})
      : T('health.switching_over', 'Switching over\u2026');
    v.title = said || T('health.switching_to_the_new_version', 'Switching to the new version\u2026');
    v.busy = true;
  } else if (state === 'needs_app') {
    const need = a.need_app ? ` (v${String(a.need_app).replace(/^v/i, '')} or newer)` : '';
    v.label = T('health.update_the_phosphene_app_first', 'Update the Phosphene app first');
    v.detail = said || T('health.needs_newer_app_detail', '{thing} needs a newer Phosphene app{need}.', {thing: thing || T('health.this_update', 'This update'), need});
    v.cta = T('health.update_app', 'Update app');
    v.title = v.detail;
    v.action = 'checkUpdate';
  } else if (state === 'failed') {
    v.label = T('health.update_failed_try_again', 'Update failed. Try again');
    v.detail = said || T('health.update_could_not_be_installed', '{thing} could not be installed. Try again.', {thing: thing || T('health.the_update', 'The update')});
    v.cta = T('health.try_again', 'Try again');
    v.title = v.detail;
    v.action = 'updateAll';
  }
  return v;
}

// The pill's source. A pushing app is the only judge; /app-latest answers only for older apps.
function _appUpdateCurrent() {
  const a = window.phosAppUpdate;
  if (_appPushesUpdates(a)) { _appLatest = null; return appUpdateView(a); }
  if (a && a.behind && a.target) return appUpdateView(a);
  if (_appLatest && _appLatest.behind && _appLatest.latest) {
    return appUpdateView({ behind: true, target: _appLatest.latest });
  }
  return appUpdateView(null);
}

function _removeAppUpdatePop() {
  const pop = document.getElementById('appUpdatePop');
  if (pop) pop.remove();
}

function _renderAppUpdatePop(up, v) {
  if (!up || (v.state !== 'failed' && v.state !== 'needs_app') || _appUpdateDismissedPopKey === v.key) {
    _removeAppUpdatePop();
    return;
  }
  let pop = document.getElementById('appUpdatePop');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'appUpdatePop';
    pop.className = 'app-update-pop';
    pop.setAttribute('role', 'status');
    pop.setAttribute('aria-live', 'polite');
    pop.innerHTML =
      '<span class="app-update-pop-msg"></span>' +
      '<div class="app-update-pop-actions">' +
        '<button type="button" class="app-update-pop-retry"></button>' +
        '<button type="button" class="app-update-pop-close">&times;</button>' +
      '</div>';
    const retry = pop.querySelector('.app-update-pop-retry');
    if (retry) retry.addEventListener('click', (e) => { e.stopPropagation(); _appUpdatePillClick(); });
    const close = pop.querySelector('.app-update-pop-close');
    if (close) {
      close.setAttribute('aria-label', T('health.dismiss', 'Dismiss'));
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        _appUpdateDismissedPopKey = pop.dataset.key || _appUpdateCurrent().key;
        _removeAppUpdatePop();
      });
    }
    (document.body || up.parentElement || document.documentElement).appendChild(pop);
  }
  const msgEl = pop.querySelector('.app-update-pop-msg');
  if (msgEl) msgEl.textContent = v.detail || v.title;
  const retryEl = pop.querySelector('.app-update-pop-retry');
  if (retryEl) retryEl.textContent = v.cta || T('health.try_again', 'Try again');
  pop.dataset.state = v.state;
  pop.dataset.key = v.key;
  if (typeof up.getBoundingClientRect === 'function' && pop.style) {
    const r = up.getBoundingClientRect();
    if (r && (r.bottom || r.right)) {
      const top = Math.max(44, Math.round(r.bottom + 8));
      const right = Math.max(12, Math.round((window.innerWidth || 1280) - r.right));
      pop.style.top = top + 'px';
      pop.style.right = right + 'px';
    }
  }
}

function _renderAppUpdatePill(s) {
  const pill = document.getElementById('versionPill');
  if (!pill) return;
  let up = document.getElementById('appUpdatePill');
  const v = (isMacApp() || (s || {}).app_updates) ? _appUpdateCurrent() : appUpdateView(null);
  if (v.state === 'starting') {
    _appUpdateDismissedDoneKey = '';
    try { sessionStorage.removeItem('phosAppUpdateDoneKey'); } catch (e) { /* private window */ }
  }
  let seenDone = _appUpdateDismissedDoneKey;
  try { seenDone = sessionStorage.getItem('phosAppUpdateDoneKey') || seenDone; } catch (e) { /* private window */ }
  if (!v.show || (v.done && seenDone === v.key)) {
    if (up) up.remove();
    _removeAppUpdatePop();
    return;
  }
  if (!up) {
    up = document.createElement('span');
    up.id = 'appUpdatePill';
    up.className = 'pill pill-appupdate';
    up.setAttribute('role', 'button');
    up.tabIndex = 0;
    up.addEventListener('click', _appUpdatePillClick);
    up.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); _appUpdatePillClick(); } });
    pill.insertAdjacentElement('afterend', up);
  }
  up.textContent = v.label;
  up.title = v.title;
  up.dataset.state = v.state;
  up.classList.toggle('is-busy', !!v.busy);
  up.classList.toggle('is-downloading', v.state === 'downloading');
  up.classList.toggle('is-done', !!v.done);
  up.classList.toggle('is-problem', v.state === 'failed' || v.state === 'needs_app');
  if (up.style && typeof up.style.setProperty === 'function') {
    if (v.progress !== null) up.style.setProperty('--pct', Math.round(v.progress * 100) + '%');
    else if (typeof up.style.removeProperty === 'function') up.style.removeProperty('--pct');
  }
  up.setAttribute('aria-disabled', v.action && !_appUpdateClickPending ? 'false' : 'true');
  _renderAppUpdatePop(up, v);
  if (v.done) {
    if (_appUpdateDoneTimer) clearTimeout(_appUpdateDoneTimer);
    const doneKey = v.key;
    _appUpdateDoneTimer = setTimeout(() => {
      _appUpdateDismissedDoneKey = doneKey;
      try { sessionStorage.setItem('phosAppUpdateDoneKey', doneKey); } catch (e) {}
      const cur = document.getElementById('appUpdatePill');
      if (cur && cur.dataset.state === 'done') cur.remove();
    }, 5000);
  } else if (_appUpdateDoneTimer) {
    clearTimeout(_appUpdateDoneTimer);
    _appUpdateDoneTimer = null;
  }
}

// Kept as a named hook for compatibility and state bookkeeping. All update feedback now lives
// on the single top-bar surface (#appUpdatePill + #appUpdatePop) with zero bottom toasts.
function _appUpdateAnnounce() {
  const a = window.phosAppUpdate;
  if (!_appPushesUpdates(a) || !a.state) return;
  const v = appUpdateView(a);
  let last = _appUpdateShownKey;
  try { last = sessionStorage.getItem('phosAppUpdateKey') || last; } catch (e) { /* private window */ }
  if (v.key === last) return;
  _appUpdateShownKey = v.key;
  try { sessionStorage.setItem('phosAppUpdateKey', v.key); } catch (e) { /* private window */ }
}

async function _refreshAppLatest() {
  if (!isMacApp() && !(_versionState || {}).app_updates) return;
  if (_appPushesUpdates(window.phosAppUpdate)) { _appLatest = null; return; }   // the app is the judge
  try {
    const r = await fetch('/app-latest', {cache: 'no-store'});
    if (r.ok) _appLatest = await r.json();
  } catch (e) { return; }
  renderVersionPill();
}

function _appUpdatePillClick() {
  const a = window.phosAppUpdate;
  const v = _appUpdateCurrent();
  const canAll = _appPushesUpdates(a);
  // Busy, done, or already clicked: clicking Update twice must not re-fire or stack anything.
  if (_appUpdateClickPending) return;
  if (canAll && !v.action) return;
  _appUpdateDismissedPopKey = '';
  _appUpdateDismissedDoneKey = '';
  try { sessionStorage.removeItem('phosAppUpdateDoneKey'); } catch (e) { /* private window */ }
  _removeAppUpdatePop();
  _appUpdateClickPending = true;
  if (_appUpdateClickTimer) clearTimeout(_appUpdateClickTimer);
  _appUpdateClickTimer = setTimeout(() => {
    _appUpdateClickPending = false;
    try { _renderAppUpdatePill(_versionState || {}); } catch (e) {}
  }, 15000);
  const up = document.getElementById('appUpdatePill');
  if (up && canAll && a.state) {
    up.classList.add('is-busy');
    up.classList.remove('is-problem', 'is-done');
    up.dataset.state = 'starting';
    up.setAttribute('aria-disabled', 'true');
    const thing = appUpdateName(v.parts, ' ');
    up.textContent = thing
      ? T('health.starting_update_thing', 'Starting {thing}\u2026', {thing})
      : T('health.checking_for_updates', 'Checking for updates\u2026');
  }
  try {
    window.webkit.messageHandlers.phosphene.postMessage({type: canAll ? (v.action || 'updateAll') : 'checkUpdate'});
  } catch (e) { /* not inside the app */ }
  // State-reporting apps render every outcome in place on #appUpdatePill / #appUpdatePop —
  // zero bottom toasts. Legacy apps (no `state`) get one single-slot toast that never stacks.
  if (canAll && a.state) {
    _appUpdateShownKey = '';
    try { sessionStorage.setItem('phosAppUpdateKey', ''); } catch (e) { /* private window */ }
    return;
  }
  const name = appUpdateName(v.parts) || 'the newest version';
  phosToast(canAll
    ? T('health.asked_phosphene_to_update_this', 'Asked Phosphene to update {name}. This button goes away when it is installed.', {name})
    : T('health.asked_phosphene_to_update_if', 'Asked Phosphene to update {name}. If this stays, quit Phosphene (⌘Q) and open it again — it updates when it opens.', {name}),
    { kind: 'info', slot: 'app-update' });
}
window.addEventListener('phos-app-update', () => {
  _appUpdateClickPending = false;
  if (_appUpdateClickTimer) { clearTimeout(_appUpdateClickTimer); _appUpdateClickTimer = null; }
  if (typeof renderAutomaticUpdates === 'function') renderAutomaticUpdates();
  try { renderVersionPill(); } catch (e) {}
  try { _appUpdateAnnounce(); } catch (e) {}
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    const pop = document.getElementById('appUpdatePop');
    if (pop) {
      _appUpdateDismissedPopKey = _appUpdateCurrent().key;
      pop.remove();
    }
  }
});
setTimeout(_refreshAppLatest, 3000);
setInterval(_refreshAppLatest, 10 * 60 * 1000);

// The pill's click inside the Mac app: never a git pull. It starts the app's real updater (the
// native bridge, "checkUpdate" -> Updater.checkForUpdates) and still copies the build name for a bug report.
function _macCheckForUpdates() {
  try { window.webkit.messageHandlers.phosphene.postMessage({ type: 'checkUpdate' }); return true; }
  catch (e) { return false; }
}
async function _appVersionPillClick() {
  if (typeof openWhatsNew === 'function') openWhatsNew(true);
  const s = _versionState || {};
  const debug = `Phosphene ${s.local_version || '?'} \u00b7 mac-app`
    + (phEdition() ? ` \u00b7 ${phEdition()}` : '')
    + ` \u00b7 ${s.local_short || 'sha?'}`;
  try { await navigator.clipboard.writeText(debug); } catch (e) {}
  const a = window.phosAppUpdate;
  if (_appPushesUpdates(a) && a.state) {
    // State-reporting app: do not start a duplicate check if an update is already visible or busy,
    // and never emit a second toast when the top-bar pill is the single update surface.
    const v = appUpdateView(a);
    if (!v.busy && (v.state === 'idle' || v.state === 'done')) _macCheckForUpdates();
    return;
  }
  if (_macCheckForUpdates()) phosToast(T('health.checking_for_updates', 'Checking for updates\u2026'), { kind: 'info', slot: 'app-update' });
  else phosToast(`${debug}. To update, use Phosphene \u2192 Check for Updates\u2026`, { kind: 'info', slot: 'app-update' });
}

async function versionPillClick() {
  if (isMacApp() || (_versionState || {}).app_updates) return _appVersionPillClick();
  { // Up to date, nothing pending: the pill opens this version's "What's new" card.
    const s0 = _versionState || {};
    if (typeof openWhatsNew === 'function' && !_versionRestartPending && !s0.stale_process
        && (s0.behind_by | 0) <= 0 && !(s0.post_update && s0.post_update.outcome === 'pending')) {
      return openWhatsNew(true);
    }
  }
  const recovery = (_versionState || {}).post_update || {};
  if (recovery.outcome === 'pending' && recovery.state === 'failed') {
    const r = await fetch('/version/finish', {method: 'POST'});
    const d = await r.json();
    if (!r.ok || !d.ok) phosToast(d.error || 'Update could not resume.', 'warn');
    await refreshVersionPill();
    return;
  }
  if (_versionRestartPending) {
    const s = _versionState || {};
    const _pu = s.post_update || {};
    if (_pu.pending || _pu.active || _pu.state === 'failed') {
      phosToast(_pu.state === 'failed'
        ? T('health.the_update_did_not_finish_press', 'The update did not finish. Press Try again on the update bar. If it fails again, stop Phosphene in Pinokio and press Update there.')
        : T('health.finishing_the_update_first_restart', 'Finishing the update first \u2014 restart becomes available when it is done.'), 'warn');
      return;
    }
    if (s.pull_requires_full_update && !_pu.state) {
      // Genuinely can't self-restart into this one -- dependencies /
      // patches changed, and only Pinokio's own Update reinstalls those.
      alert(T('health.the_update_is_downloaded_to', 'The update is downloaded. To finish it, stop Phosphene in Pinokio, press Update there (Stop and Start is not enough this time), then press Start.'));
      return;
    }
    // SYS-29: same fix as the update banner's button -- finish the update
    // the pill already started instead of telling the user to go click
    // Stop then Start themselves.
    await panelRestart();
    return;
  }
  if ((_versionState || {}).stale_process) {
    // Actually restart, rather than telling the user to go and do it. The
    // panel re-execs itself: same pid, same port, code from disk. We poll
    // until it answers again and then reload, so the click finishes the job
    // the button's own label promised.
    await panelRestart();
    return;
  }
  if (false) {
    const s = _versionState || {};
    alert(`Phosphene ${s.disk_version || s.disk_short || '(newer)'} is on `
      + T('health.disk_but_this_running_panel', 'disk, but this running panel loaded ')
      + `${s.local_version || s.local_short || 'an older build'} before the `
      + T('health.update_landed_click_stop_then', 'update landed.\n\nClick Stop, then Start in Pinokio (or restart ')
      + T('health.the_panel_process_to_load', 'the panel process) to load it. Your queue and settings are ')
      + `preserved.`);
    return;
  }
  const s = _versionState || {};
  if (s.suppress_reason) {
    // 2026-05-21 — dev-pill click now copies a paste-ready debug string
    // to clipboard. Mr Bizarro report: Reddit dev users couldn't say
    // exactly which commit they were on, leading to "I'm on 2.0.5"
    // confusion when they had pulled fresh code. One click gives them
    // a string they can paste into a bug report.
    const debug = `Phosphene ${s.local_version || '?'} `
      + `· ${s.local_branch || 'branch?'} `
      + `· ${s.local_short || 'sha?'}`
      + (s.local_commit_date ? ` (${s.local_commit_date})` : '')
      + (s.local_dirty ? T('health.dirty_tree', ' · dirty tree') : '')
      // The whole point of this string is "which build produced the bug".
      // If the tree has moved on, the panel is running neither what the
      // header first suggested nor what a maintainer would check out.
      + (s.stale_process ? ` · NOT RESTARTED, disk is at ${s.disk_short || '?'}` : '');
    try {
      await navigator.clipboard.writeText(debug);
      alert(T('health.update_check_is_paused', 'Update check is paused: {suppress_reason}.\n\n', {suppress_reason: s.suppress_reason})
        + T('health.copied_this_debug_string_to', 'Copied this debug string to your clipboard so you can paste ')
        + `it into a bug report:\n\n${debug}`);
    } catch (e) {
      alert(T('health.update_check_is_paused', 'Update check is paused: {suppress_reason}.\n\n', {suppress_reason: s.suppress_reason})
        + `Your build:\n${debug}\n\n`
        + T('health.phosphene_only_checks_github_when', 'Phosphene only checks GitHub when you\'re on a clean main ')
        + T('health.branch_commit_your_local_changes', 'branch. Commit your local changes (or switch back to main) ')
        + T('health.to_re_enable_updates', 'to re-enable updates.'));
    }
    return;
  }
  // Behind: pull the update.
  if (!s.error && s.checked_ts && (s.behind_by | 0) > 0) {
    await versionDoPull();
    return;
  }
  // Current OR error OR pre-first-poll: re-check now.
  await versionDoRefresh();
}

async function versionDoRefresh() {
  const pill = document.getElementById('versionPill');
  pill.classList.add('pill-busy');
  pill.innerHTML = phosMiniMark() + 'checking…';
  try {
    const r = await fetch('/version/check', { method: 'POST' });
    const data = await r.json();
    if (data && data.state) _versionState = data.state;
  } catch (e) {
    // Leave _versionState as-is so the pill returns to the prior render
    // instead of flashing to "unknown".
  }
  pill.classList.remove('pill-busy');
  renderVersionPill();
}

// Update refused because tracked files have uncommitted edits (/version/pull
// answers code "local_edits" only while no update is in flight). The person
// chooses: set them aside recoverably with git stash, or cancel. Update never
// offers to discard edits. Pure: payload -> what the shared dialog shows.
// File names stay plain strings; _phModalShow sets textContent.
// step: 'ask' (the refusal) or 'done' (the success response's set_aside).
function _updEditsDialog(step, d) {
  d = d || {};
  const files = (Array.isArray(d.files) ? d.files : []).map(String);
  const total = Math.max(Number(d.files_total) || 0, files.length);
  const more = total - files.length;
  const list = files.map(f => '• ' + f).join('\n')
    + (more > 0 ? '\n' + TP('health.update_edits_more', more,
      {one: '…and {count} more file', other: '…and {count} more files'}) : '');
  if (step === 'done') {
    return {
      kicker: T('health.update_edits_done_kicker', 'Changes set aside'),
      title: TP('health.update_edits_done_title', total,
        {one: 'Your change to {count} file is set aside', other: 'Your changes to {count} files are set aside'}),
      body: list + '\n\n' + T('health.update_edits_done_body',
        'They are in the Git stash as "{message}". After the new version starts, bring them back with: git stash pop\n\nUpdate does not do this for you: your changes could clash with the new version’s own changes to the same files.',
        {message: String(d.message || '')}),
      primaryLabel: T('health.got_it', 'Got it'),
    };
  }
  return {
    kicker: T('health.update_edits_kicker', 'Local changes'),
    title: TP('health.update_edits_title', total,
      {one: 'You changed {count} file in this copy', other: 'You changed {count} files in this copy'}),
    body: list + '\n\n' + T('health.update_edits_body',
      'Update can set them aside and continue. Nothing is deleted; bring them back later with: git stash pop'),
    primaryLabel: T('health.update_edits_stash', 'Set aside and update'),
    secondaryLabel: T('health.update_edits_cancel', 'Cancel'),
    focusPrimary: true,
  };
}

function _updEditsAsk(d) {
  if (typeof _phModalShow !== 'function') return false;
  return _phModalShow(Object.assign(_updEditsDialog('ask', d), {
    onPrimary: () => versionDoPull({skipConfirm: true, edits: 'stash'}),
  }));
}

async function versionDoPull(opts) {
  opts = opts || {};
  if (isMacApp()) {               // the server refuses it too (409 app_updates)
    const a = window.phosAppUpdate;
    if (_appPushesUpdates(a) && a.state) {
      _macCheckForUpdates();
      return;
    }
    if (_macCheckForUpdates()) phosToast(T('health.checking_for_updates', 'Checking for updates\u2026'), { kind: 'info', slot: 'app-update' });
    else phosToast(T('health.to_update_phosphene_use_phosphene', 'To update Phosphene, use Phosphene \u2192 Check for Updates\u2026'), { kind: 'info', slot: 'app-update' });
    return;
  }
  const s = _versionState || {};
  const target = _versionRemoteLabel(s);
  const local = _versionDisplayLabel(s);
  // A button that says "Update now" does not need to ask whether you meant it.
  // The confirm stays for the version PILL, which is a small ambiguous target
  // that also does four other things depending on state.
  if (!opts.skipConfirm) {
    const ok = confirm(
      T('health.update_from_local_to', 'Update from {local} to {target}?\n\n', {local, target}) +
      T('health.this_downloads_the_new_version', 'This downloads the new version. When it is done, click Restart Phosphene to use it. ') +
      T('health.your_queue_and_settings_are_2', 'Your queue and settings are preserved across restarts.')
    );
    if (!ok) return;
  }
  const pill = document.getElementById('versionPill');
  pill.classList.add('pill-busy');
  pill.innerHTML = phosMiniMark() + 'pulling…';
  // Tell poll() not to flash the offline banner during this call —
  // /version/pull is single-threaded server-side and blocks /status for
  // ~30s while git fetch + git pull + remote-check run. Without this
  // suppression the user sees an "offline → reconnected" flash at the
  // tail of every successful Update click.
  window._suppressOfflineBanner = true;
  try {
    // `edits` is sent only as the person's own consent to the local-edits question.
    const r = await fetch('/version/pull', opts.edits
      ? { method: 'POST', body: new URLSearchParams({edits: opts.edits}) }
      : { method: 'POST' });
    const data = await r.json();
    if (data && data.state) _versionState = data.state;
    if (!r.ok || !data.ok) {
      pill.classList.remove('pill-busy');
      renderVersionPill();
      if (data && data.code === 'local_edits') {
        // Cancel must leave the banner's button usable again.
        const go = document.getElementById('ubUpdate');
        if (go) { go.disabled = false; go.textContent = T('health.update_now', 'Update now'); }
        if (_updEditsAsk(data)) return;
      }
      alert(`Pull failed:\n\n${(data && data.error) || 'unknown error'}\n\n` +
            T('health.keep_your_local_edits_save', 'Keep your local edits. Save or commit them before retrying Update.'));
      return;
    }
    // Said once, before anything else: where the edits went.
    if (data.set_aside && typeof _phModalShow === 'function') _phModalShow(_updEditsDialog('done', data.set_aside));
    // 4.17.5: a pull that moved nothing is not an update - no restart, no
    // "Updated to" banner (the restart came back on the same build and was
    // counted as a failed update). A stale process still gets its own pill.
    if (data.moved === false && !(data.state && data.state.post_update
        && data.state.post_update.outcome === 'pending') && !(data.state && data.state.stale_process)) {
      pill.classList.remove('pill-busy');
      renderVersionPill();
      const go = document.getElementById('ubUpdate');
      if (go) { go.disabled = false; go.textContent = T('health.update_now', 'Update now'); }
      try { _ubRender(_versionState); } catch (e) {}
      if (typeof phosToast === 'function') {
        phosToast(T('health.already_up_to_date_nothing', 'Already up to date - nothing to restart.'), { kind: 'success' });
      }
      return;
    }
    _versionRestartPending = true;
    pill.classList.remove('pill-busy');
    renderVersionPill();
    const newVersion = (data.state && (data.state.pull_pulled_to_version || data.state.pull_pulled_to_short)) || 'new version';
    const _puNow = (data.state && data.state.post_update) || {};
    const fullUpdateNote = (_puNow.pending || _puNow.active)
      ? T('health.phosphene_is_now_finishing_the', '\n\nPhosphene is now finishing the update in the background (the same ') +
        T('health.step_pinokio_s_update_runs', 'step Pinokio\'s Update runs). Restart once the banner says it is done.')
      : data.state && data.state.pull_requires_full_update
      ? T('health.this_update_touched_python_dependencies_2', '\n\n⚠ This update touched Python dependencies / patches. Use ') +
        T('health.pinokio_s_update_button_not', 'Pinokio\'s Update button (not just Stop+Start) so deps reinstall.')
      : '';
    // Inline, not a modal: the banner is already on screen and is where the
    // user is looking. An alert here was the second click in "I had to click
    // twice" — the first pulled, the second only told you what to do next.
    if (typeof _ubRestartState === 'function'
        && _ubRestartState(newVersion, !!(data.state && data.state.pull_requires_full_update))) {
      // handled inline
    } else {
      alert(T('health.pulled_to_click_stop_then', 'Pulled to {newVersion}.\n\nClick Stop, then Start in Pinokio to apply.{fullUpdateNote}', {newVersion, fullUpdateNote}));
    }
  } catch (e) {
    pill.classList.remove('pill-busy');
    renderVersionPill();
    alert(`Pull failed: ${e.message || e}`);
  } finally {
    // Reset the suppression flag so future genuine outages still surface
    // the banner. Also clear the failure counter so we don't fire on the
    // very next legit poll because of stale state from the pull window.
    window._suppressOfflineBanner = false;
    _POLL_FAILS = 0;
    // Force one immediate clean poll — also clears any latent banner
    // that snuck through (e.g. if the page was on a slow tab and missed
    // a couple seconds of state).
    _setOfflineBanner(false);
    if (typeof poll === 'function') poll();
  }
}

// Boot: first /version read happens 2 seconds after DOM ready (gives the
// panel's startup-delay thread time to complete its first remote check),
// then every 5 minutes thereafter.
setTimeout(refreshVersionPill, 2000);
setInterval(refreshVersionPill, 5 * 60 * 1000);

// ====== Modal reliability scaffold ======
// One global scaffold for all 8 modals on the panel (.models-modal,
// .model-browser-modal, .expand-lightbox). Covers three things the
// individual open/close functions didn't:
//   1. Esc closes the topmost-visible modal.
//   2. Tab/Shift-Tab cycles focus inside the modal (no escape into
//      the form behind it).
//   3. body.modal-open is toggled whenever any modal is visible so
//      CSS can lock background scroll.
// No need to patch each open/close fn — a MutationObserver watches
// inline style changes on the modals themselves; whoever toggles
// display gets the side-effects for free.
(function _phosModalScaffold() {
  // .modal-bg.show covers the batch modal (and any future modal that
  // uses the same .modal-bg + .show idiom). Including it here so Esc /
  // Tab focus-trap / body.modal-open scroll-lock all work for it too.
  //
  // EVERY .modal-bg, not only the ones showing at startup (Codex UI-08). The
  // selector said `.modal-bg.show`, so the observers below were registered
  // only on dialogs already open when the page loaded — none — and isVisible()
  // did not know the `show` class at all: Storyboard's re-plan dialog and the
  // Editor's Generate-shot dialog open with classList.add('show'), so Escape,
  // the Tab trap and the scroll lock all ignored them.
  const MODAL_SEL = '.models-modal, .model-browser-modal, .expand-lightbox, .modal-bg, #phModalWrap';
  const isVisible = el => {
    if (el.id === 'phModalWrap') return !el.hidden;
    if (el.hidden) return false;
    const d = el.style.display;
    // Some modals open by adding an .open class (.model-browser-modal), the
    // .modal-bg family by adding .show; What's new mounts directly as .wn-wrap;
    // others toggle the inline style.
    if (el.classList.contains('open') || el.classList.contains('show') || el.classList.contains('wn-wrap')) return true;
    return d === 'flex' || d === 'block';
  };
  const visibleModals = () =>
    Array.from(document.querySelectorAll(MODAL_SEL)).filter(isVisible);
  const stack = [];
  let opener = null;
  let inertNodes = [];
  document.addEventListener('click', e => {
    opener = e.target.closest('button, a, input, [tabindex]') || document.activeElement;
  }, true);
  const topVisible = () => stack.length ? stack[stack.length - 1].el : null;
  window.phosTopModal = topVisible;
  const FOCUSABLE = 'summary, button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = el => Array.from(el.querySelectorAll(FOCUSABLE))
    .filter(n => !n.closest('[inert]') && n.getClientRects().length);
  const focusFirst = el => {
    const target = focusables(el)[0] || el;
    if (target === el) el.tabIndex = -1;
    target.focus();
  };
  const refreshScrollLock = () => {
    const visible = visibleModals();
    let returnTo = null;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!visible.includes(stack[i].el)) {
        const closed = stack.splice(i, 1)[0];
        closed.el.style.zIndex = closed.zIndex;
        returnTo = closed.opener;
      }
    }
    for (const el of visible) {
      if (!stack.some(item => item.el === el)) {
        stack.push({el, opener: opener || document.activeElement, zIndex: el.style.zIndex});
        el.style.zIndex = String(10000 + stack.length);
      }
    }
    // Inert siblings along the whole ancestor path, including lower dialogs.
    for (const [node, value] of inertNodes) node.inert = value;
    inertNodes = [];
    const top = topVisible();
    if (top) {
      for (let node = top; node && node !== document.body; node = node.parentElement) {
        for (const sibling of node.parentElement.children) {
          if (sibling !== node) { inertNodes.push([sibling, sibling.inert]); sibling.inert = true; }
        }
      }
    }
    opener = null;
    document.body.classList.toggle('modal-open', !!top);
    // Polling may have replaced the opener while its child dialog was up.
    if (returnTo && !returnTo.isConnected && top) {
      const action = returnTo.getAttribute('onclick');
      returnTo = focusables(top).find(el =>
        (returnTo.id && el.id === returnTo.id) ||
        (action && el.getAttribute('onclick') === action)) || null;
    }
    if (returnTo && returnTo.isConnected && (!top || top.contains(returnTo))) returnTo.focus();
    if (top && !top.contains(document.activeElement)) focusFirst(top);
  };
  // Wire a single MutationObserver per modal element. Cheaper than a
  // global subtree observer and avoids the cost of body-wide attribute
  // tracking. Lazy — modals added later (none today, but defensive)
  // need to re-register.
  const watched = new WeakSet();
  const watch = el => {
    if (watched.has(el)) return;
    watched.add(el);
    new MutationObserver(refreshScrollLock).observe(el, {
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
    });
  };
  document.querySelectorAll(MODAL_SEL).forEach(watch);
  // A modal appended to <body> later (the batch modal) registers itself.
  // Direct children only — not the body-wide subtree observer ruled out above.
  new MutationObserver(recs => {
    let changed = false;
    for (const r of recs) {
      for (const n of (r.addedNodes || [])) {
        if (n.nodeType === 1 && n.matches && n.matches(MODAL_SEL)) { watch(n); changed = true; }
      }
      for (const n of (r.removedNodes || [])) {
        if (n.nodeType === 1 && n.matches && n.matches(MODAL_SEL)) { changed = true; }
      }
    }
    if (changed) refreshScrollLock();
  }).observe(document.body, { childList: true });
  refreshScrollLock();

  // Esc closes the topmost modal. We find the close button inside it
  // and click it (preserves any per-modal cleanup logic — settings
  // save, civitai abort, etc.). Fall back to hiding the element if no
  // close button is found.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const top = topVisible();
    if (!top) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (top._cancelModal) { top._cancelModal(); return; }
    // Case-insensitive: sbCloseReplan() / sbeGenClose() are the class-based
    // dialogs' own close functions and never matched a lower-case "close".
    const closeBtn =
      top.querySelector('button[onclick*="close"]') ||
      Array.from(top.querySelectorAll('button[onclick]'))
        .find(b => /close/i.test(b.getAttribute('onclick') || '')) ||
      top.querySelector('.close-btn') ||
      top.querySelector('.expand-close');
    if (closeBtn) closeBtn.click();
    else if (top.classList.contains('show') || top.classList.contains('open')) {
      // Class-opened: drop the class. An inline display:none here would
      // outrank `.modal-bg.show` and the dialog could never open again.
      top.classList.remove('show', 'open');
    } else { top.style.display = 'none'; }
  }, true);

  // Focus trap — when a modal is visible, Tab cycles inside it.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const top = topVisible();
    if (!top) return;
    const controls = focusables(top);
    if (!controls.length) { e.preventDefault(); focusFirst(top); return; }
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !top.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !top.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  });
})();


// ---- published to the page --------------------------------------------------
// Inline handlers in the markup and the other files resolve these through
// the global scope; everything NOT listed here is private to this module.
Object.assign(globalThis, {
  noteH3SourceRetire,
  renderVersionPill, updateHealthChip, versionPillClick, versionDoPull, _uiEvent, armFirstUseReport,
  // SYS-19: closeHealthPop wasn't published -- openTierModal (settings.js)
  // and openModelsModal (preview.js) need it so clicking a health-popover
  // row closes the popover before its modal opens on top of it.
  closeHealthPop, starAskClose,
  // The update/broadcast pop-up is the panel's only real dialog component
  // (kicker/title/body/two buttons, one at a time via _phModalOpen) — VC-35's
  // fix is "one in-app confirm/undo component", not a second modal shape, so
  // Stop's confirm-with-cost (queue.js) reuses this rather than inventing one.
  _phModalShow, _phModalClose,
});

function starAskClose() { document.getElementById('starAsk')?.classList.remove('show'); }

// ---- The one-time "star us on GitHub" card (owner, 2 Nov 2026; v2 4 Nov) --
// After the third finished render the server sets `star_prompt_due` on
// /status (see _star_prompt_after_job), with `star_prompt_variant`: on a Mac
// that paired Phosphene Remote ("remote") the same card is one quiet line
// asking for an App Store review instead (review nudge, 12 Nov 2026; no
// GitHub check, no star button). Either answer ends both for good. v2, learned from how T3 Code asks
// (our own code):
//   1. Ask the server first (/star-prompt/github): if this Mac's GitHub CLI
//      says the account already starred us, the card is retired unseen.
//   2. Wait until the person has been idle 30 s with the page visible and
//      focused. Any pointer, key, wheel or typing restarts the wait, so it
//      never lands mid-typing or mid-drag.
//   3. One button, "Star on GitHub | <live count>" (no number when unknown).
//      Where gh is signed in it stars in place and the card says thank you
//      with a short burst, then closes; otherwise it opens GitHub.
// The quiet close X and Escape record `not_now`. The card says `shown` when
// it really goes up, so it is never put up again on this Mac.
const STAR_CARD_URL = 'https://github.com/mrbizarro/Phosphene';
// The App Store app, straight on Phosphene Remote's write-a-review sheet; the
// server falls back to the same sheet on the web when nothing opens it.
const STAR_CARD_REVIEW_URL = 'itms-apps://apps.apple.com/app/id6827562294?action=write-review';
const STAR_CARD_REVIEW_WEB_URL = 'https://apps.apple.com/app/id6827562294?action=write-review';
const STAR_CARD_IDLE_MS = 30000;
const STAR_CARD_THANKS_MS = 5000;
const STAR_CARD_ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel',
                            'touchstart', 'input', 'compositionstart', 'focus'];
let _starCardUp = false;       // on screen
let _starCardArmed = false;    // due seen this session: checking or waiting
let _starCardDone = false;     // answered; the card only closes now
let _starCardInfo = null;      // {gh, starred, stars} from the server
let _starCardVariant = 'github'; // 'remote': the App Store review line
function _starCardPost(action) {
  try {
    return fetch('/star-prompt', {method: 'POST', body: new URLSearchParams({action}),
                                  keepalive: true}).catch(() => {});
  } catch (_) { return Promise.resolve(); }
}
function _starCardCheck() {
  try {
    return fetch('/star-prompt/github', {cache: 'no-store'})
      .then((r) => (r && r.ok ? r.json() : null)).catch(() => null);
  } catch (_) { return Promise.resolve(null); }
}
function _starCardCount(n) {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
  if (n < 1000) return String(Math.round(n));
  const k = n / 1000;
  return (k < 10 ? k.toFixed(1).replace(/\.0$/, '') : String(Math.round(k))) + 'k';
}
function _starCardSetCount(n) {
  const c = document.getElementById('starCardCount');
  if (!c) return;
  const t = _starCardCount(n);
  c.textContent = t;
  c.hidden = !t;
}
// Resolves once the page has been idle STAR_CARD_IDLE_MS while visible and
// focused. A timer that ends while the page is hidden or unfocused waits for
// the next focus / visibility change and starts over.
function _starCardWaitIdle() {
  return new Promise((resolve) => {
    let timer = null;
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())) return;
        for (const t of STAR_CARD_ACTIVITY) window.removeEventListener(t, restart, true);
        document.removeEventListener('visibilitychange', restart, true);
        resolve();
      }, STAR_CARD_IDLE_MS);
    };
    for (const t of STAR_CARD_ACTIVITY) window.addEventListener(t, restart, {capture: true, passive: true});
    document.addEventListener('visibilitychange', restart, true);
    restart();
  });
}
function _starCardShow() {
  const el = document.getElementById('starCard');
  if (!el || _starCardUp || _starCardDone) return;
  if (_starCardVariant === 'remote') {
    el.classList.add('is-review');
    const line = document.getElementById('starCardReview');
    if (line) line.hidden = false;
    if (typeof el.setAttribute === 'function') {
      el.setAttribute('aria-labelledby', 'starCardReview');
      el.removeAttribute('aria-describedby');
    }
  } else {
    _starCardSetCount(_starCardInfo && _starCardInfo.stars);
    const quiet = el.querySelector && el.querySelector('.star-card-quiet');
    if (quiet) quiet.hidden = !!(document.documentElement && document.documentElement.dataset && document.documentElement.dataset.pro);
  }
  _starCardUp = true;
  el.hidden = false;
  _starCardPost('shown');
}
function starCardPoll(s) {
  if (_starCardArmed || _starCardUp || !s || !s.star_prompt_due) return;
  if (!document.getElementById('starCard')) return;
  _starCardArmed = true;
  _starCardVariant = s.star_prompt_variant === 'remote' ? 'remote' : 'github';
  if (_starCardVariant === 'remote') return _starCardWaitIdle().then(_starCardShow);
  return _starCardCheck().then((info) => {
    _starCardInfo = info || null;
    if (info && info.starred === true) {           // they already starred
      _starCardDone = true;
      return _starCardPost('already');
    }
    return _starCardWaitIdle().then(_starCardShow);
  });
}
function _starCardClose() {
  const el = document.getElementById('starCard');
  if (el) { el.hidden = true; el.classList.remove('is-thanks'); }
  _starCardUp = false;
}
async function _starCardOpenReview() {
  try {
    const r = await fetch('/external/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'url=' + encodeURIComponent(STAR_CARD_REVIEW_URL),
    });
    if (r.ok) { try { phosToast && phosToast(T('health.opening_the_app_store', 'Opening the App Store…')); } catch (_) {} return; }
  } catch (_) {}
  try { window.open(STAR_CARD_REVIEW_WEB_URL, '_blank', 'noopener'); } catch (_) {}
}
function starCardAnswer(action) {
  if (!_starCardUp) { _starCardClose(); return; }
  if (_starCardDone) { _starCardClose(); return; }  // the thank-you, closed early
  _starCardDone = true;
  _starCardClose();
  if (action === 'star') {
    document.getElementById('starLink')?.classList.remove('is-calling');
    if (typeof openExternal === 'function') openExternal(STAR_CARD_URL);
    else window.open(STAR_CARD_URL, '_blank', 'noopener');
  } else if (action === 'review' && _starCardVariant === 'remote') {
    _starCardOpenReview();
  } else if (action === 'waitlist') {
    if (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.pro) {
      action = 'not_now';
      _starCardPost(action);
      return;
    }
    // "Support Phosphene with Pro" (30 Nov 2026; it used to read "Or join the Pro waitlist" and open the pricing
    // page): the Studio's own short Pro window, door star_card. The pricing page only when the window cannot open.
    // The action keeps its old name so the counts (card_waitlist, docs/ANALYTICS.md) stay one series.
    let opened = false;
    try {
      if (typeof openProModal === 'function') {
        openProModal(null, 'star_card', null, 'star_card');
        const m = document.getElementById('proModal');
        opened = !!m && m.style.display !== 'none';
      }
    } catch (_) { opened = false; }
    if (!opened) {
      if (typeof _uiEvent === 'function') _uiEvent('pro_click', { where: 'star_card', action: 'get' });
      const url = typeof sitePricingUrl === 'function'
        ? sitePricingUrl({ kind: 'buy', campaign: 'get-pro', content: 'star-card', door: 'star_card' })
        : siteLink('/pricing/#plans', 'get-pro', 'star-card', null, 'star_card');
      if (typeof openExternal === 'function') openExternal(url);
      else window.open(url, '_blank', 'noopener');
    }
  } else {
    action = 'not_now';
  }
  _starCardPost(action);
}
// The one button. In place where gh is signed in, GitHub otherwise (and on
// any failure). Only ever on the person's click.
async function starCardStar() {
  if (!_starCardUp || _starCardDone || _starCardVariant === 'remote') return;
  const btn = document.getElementById('starCardStar');
  if (_starCardInfo && _starCardInfo.gh) {
    const label = btn && btn.querySelector('.star-card-label');
    if (btn) btn.disabled = true;
    if (label) label.textContent = T('health.starring', 'Starring…');
    let r = null;
    try {
      r = await fetch('/star-prompt/star', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: '{}'})
        .then((x) => x.json()).catch(() => null);
    } catch (_) { r = null; }
    if (btn) btn.disabled = false;
    if (label) label.textContent = T('health.star_on_github', 'Star on GitHub');
    if (r && r.ok) { _starCardThank(r.stars); return; }
  }
  starCardAnswer('star');
}
function _starCardThank(stars) {
  _starCardDone = true;                           // the server recorded star_inapp
  const el = document.getElementById('starCard');
  if (!el) return;
  _starCardSetCount(stars);
  el.classList.add('is-thanks');
  const ask = el.querySelector('.star-card-ask');
  if (ask) ask.hidden = true;
  const ty = document.getElementById('starCardThanks');
  if (ty) ty.hidden = false;
  _starCardBurst(el);
  setTimeout(_starCardClose, STAR_CARD_THANKS_MS);
}
// A short burst of little stars and sparks out of the lamp's bulb (the lamp
// lights up as the card says thank you), drawn on the card's own canvas, no
// library. Skipped under prefers-reduced-motion.
function _starCardBurst(card) {
  const reduce = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cv = document.getElementById('starCardBurst');
  if (reduce || !cv || !cv.getContext) return false;
  const rect = card.getBoundingClientRect();
  const bulb = card.querySelector && card.querySelector('.lamp-bulb');
  const bb = bulb && bulb.getBoundingClientRect ? bulb.getBoundingClientRect() : null;
  const b = bb && bb.width ? bb : {left: rect.left + rect.width / 2 - 1, top: rect.top + rect.height / 2 - 1, width: 2, height: 2};
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(rect.width * dpr); cv.height = Math.round(rect.height * dpr);
  const ctx = cv.getContext('2d');
  if (!ctx) return false;
  ctx.scale(dpr, dpr);
  const ox = b.left - rect.left + b.width / 2, oy = b.top - rect.top + b.height / 2;
  const colors = ['#ff2e9f', '#e2369a', '#5eeaff', '#b14aff', '#f4f4f5'];
  const parts = [];
  for (let i = 0; i < 44; i++) {
    const a = (Math.PI * 2 * i) / 44 + Math.random() * 0.3;
    const v = 1.8 + Math.random() * 3.6;
    parts.push({x: ox, y: oy, vx: Math.cos(a) * v * 1.25, vy: Math.sin(a) * v - 1.6,
                r: 1.2 + Math.random() * 2, c: colors[i % colors.length],
                star: i % 3 === 0, spin: Math.random() * 6});
  }
  const t0 = performance.now(), life = 1400;
  const star = (x, y, r, rot) => {
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const rr = k % 2 ? r * 0.45 : r, an = rot + (Math.PI * k) / 5;
      ctx.lineTo(x + Math.cos(an) * rr, y + Math.sin(an) * rr);
    }
    ctx.closePath(); ctx.fill();
  };
  const frame = (now) => {
    const t = (now - t0) / life;
    ctx.clearRect(0, 0, rect.width, rect.height);
    if (t >= 1) return;
    ctx.globalAlpha = 1 - t * t;
    for (const p of parts) {
      p.vy += 0.16; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy;
      ctx.fillStyle = p.c;
      if (p.star) star(p.x, p.y, p.r * 1.9, p.spin + t * 6);
      else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return true;
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !_starCardUp) return;
  const el = document.getElementById('starCard');
  if (el && el.contains(document.activeElement)) starCardAnswer('not_now');
});
Object.assign(globalThis, { starCardPoll, starCardAnswer, starCardStar });


// ---- "Notify everyone": one signed notice from the maintainer (Pinokio only; the Mac app shows its own) ----
// The server (app_notice.py) only serves a notice whose Ed25519 signature checks, inside its version window.
// Each notice id shows once; Dismiss (or the action) remembers it in this browser.
async function noticeRefresh() {
  if (isMacApp()) return;
  let n = null;
  try { const r = await fetch('/notice', { cache: 'no-store' }); n = (await r.json()).notice; } catch (e) { return; }
  const old = document.getElementById('phosNotice');
  if (!n || !n.id) { if (old) old.remove(); return; }
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem('phos_notice_seen') || '[]'); } catch (e) {}
  if (seen.indexOf(n.id) >= 0 || old) return;
  const remember = () => { try { seen.push(n.id); localStorage.setItem('phos_notice_seen', JSON.stringify(seen.slice(-50))); } catch (e) {} };
  const bar = document.createElement('div');
  bar.id = 'phosNotice'; bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:9999;max-width:640px;display:flex;gap:12px;align-items:center;'
    + 'padding:10px 14px;border-radius:10px;background:#1b1f2e;color:#e8ebf5;border:1px solid #394060;box-shadow:0 8px 28px rgba(0,0,0,.45);font:13px/1.4 system-ui,sans-serif';
  const t = document.createElement('span'); t.textContent = n.text; t.style.flex = '1';
  bar.appendChild(t);
  if (n.action === 'update' || (n.action === 'link' && n.link)) {
    const b = document.createElement('button');
    b.textContent = n.action === 'update' ? T('health.update_now', 'Update now') : T('health.read_more', 'Read more');
    b.style.cssText = 'padding:5px 10px;border-radius:7px;border:0;background:#8b5cf6;color:#fff;cursor:pointer';
    b.onclick = () => { remember(); bar.remove();
      if (n.action === 'link') window.open(n.link, '_blank', 'noopener'); else versionPillClick(); };
    bar.appendChild(b);
  }
  const x = document.createElement('button');
  x.textContent = '\u2715'; x.title = T('health.dismiss', 'Dismiss'); x.setAttribute('aria-label', T('health.dismiss', 'Dismiss'));
  x.style.cssText = 'border:0;background:transparent;color:#9aa3b8;cursor:pointer;font-size:14px';
  x.onclick = () => { remember(); bar.remove(); };
  bar.appendChild(x);
  document.body.appendChild(bar);
}
setTimeout(noticeRefresh, 12000);
setInterval(noticeRefresh, 600000);

// Private to this module. Neither samples nor advice enter LAST_STATUS,
// a job, the draft, a toast, a click label, or a report.
const memoryGB = 2 ** 30;
const memoryId = id => document.getElementById(id);
const memoryDemo = memoryFixture(new URLSearchParams(location.search).get('memdemo'));
function memoryFixture(key) {
  if (!['24gb-chrome', '16gb-tight'].includes(key)) return null;
  const tight = key === '16gb-tight';
  const sizes = tight ? [3.5, 2.1, 1.3] : [5, 2.6, 1.8];
  const names = [T('memory.chrome', 'Google Chrome'), T('memory.photos', 'Photos'), T('memory.mail', 'Mail')];
  const apps = names.map((name, i) => ({name, size: sizes[i] * memoryGB, symbol: ['◉', '✿', '✉'][i]}));
  return {tight, apps, candidates: apps.map(a => [a.name, a.size]), need: 9 * memoryGB,
    total: (tight ? 16 : 24) * memoryGB, free: (tight ? 3.5 : 6) * memoryGB,
    studio: (tight ? 1.1 : 1.6) * memoryGB, other: (tight ? 1 : 2.2) * memoryGB,
    system: (tight ? 3.5 : 4.8) * memoryGB};
}

function memoryReading({total, free}) {
  return T('memory.total', '{used} of {total} GB', {
    used: Math.round((total - free) / memoryGB), total: Math.round(total / memoryGB)
  });
}

async function memoryRead(params) {
  if (memoryDemo) return memoryDemo;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return null;
  try {
    const reply = await fetch('/local/memory?' + new URLSearchParams(params), {
      headers: {'X-Studio-Memory': '1'}, mode: 'same-origin', cache: 'no-store', redirect: 'error'
    });
    return reply.ok ? await reply.json() : null;
  } catch (_) { return null; }
}

function memoryAmount(bytes, digits = 1) {
  return (bytes / memoryGB).toLocaleString(BOOT.i18n?.lang || 'en', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  }) + ' GB';
}

function memoryAdvice(need, free, candidates) {
  if (!(need > free && free >= 0)) return '';
  // If rounding would hide a shortfall, round the two bounds outwards.
  const close = memoryAmount(need) === memoryAmount(free);
  const required = close ? Math.ceil(10 * need / memoryGB) * memoryGB / 10 : need;
  const available = close ? Math.floor(10 * free / memoryGB) * memoryGB / 10 : free;
  const note = T('memory.need', 'This needs about {need}. {free} is available.',
    {need: memoryAmount(required, required % memoryGB ? 1 : 0), free: memoryAmount(available)});
  let room = free;
  const names = [];
  for (const [name, bytes] of candidates) {
    room += bytes;
    names.push(name + ' (' + memoryAmount(bytes) + ')');
    if (room >= need) {
      const apps = typeof Intl.ListFormat === 'function'
        ? new Intl.ListFormat(BOOT.i18n?.lang || 'en').format(names) : names.join(', ');
      return note + ' ' + T('memory.close', 'Closing {apps} could make room.', {apps});
    }
  }
  return note + ' ' + T('memory.short', 'Try a smaller size or wait for more memory.');
}

function clearMemoryView() {
  const view = memoryId('memoryView');
  view.hidden = true;
  view.querySelector('.mv-rows').replaceChildren();
  view.querySelector('.mv-bar').replaceChildren();
  view.querySelector('p').textContent = '';
}

function memoryRow(item, index, share) {
  const view = memoryId('memoryView');
  const bar = view.querySelector('.mv-bar');
  const rows = view.querySelector('.mv-rows');
  let row = rows.children[index];
  if (!row) {
    row = document.createElement('div');
    for (const tag of ['i', 'span', 'bdi', 'strong']) row.append(document.createElement(tag));
    rows.append(row);
    bar.append(document.createElement('i'));
  }
  const [dot, tile, label, value] = row.children;
  row.classList.toggle('mv-split', !!item.split);
  dot.style.background = bar.children[index].style.background = item.color;
  bar.children[index].style.width = (100 * share) + '%';
  if (label.textContent !== item.name || tile.dataset.icon !== String(!!item.icon)) {
    label.textContent = item.name;
    tile.dataset.icon = String(!!item.icon);
    tile.textContent = item.symbol || Array.from(item.name)[0];
    tile.style.color = item.color;
    if (item.icon?.startsWith('data:image/png;base64,')) {
      const image = document.createElement('img');
      image.alt = '';
      image.src = item.icon;
      tile.replaceChildren(image);
    }
    tile.setAttribute('aria-hidden', 'true');
  }
  value.textContent = memoryAmount(item.size);
}

async function refreshMemoryView() {
  if (!window._hcOpen || document.hidden) return;
  const sample = await memoryRead({view: 1});
  if (!window._hcOpen || document.hidden) return;
  if (!sample?.total) { clearMemoryView(); return; }
  const view = memoryId('memoryView');
  const total = memoryId('memoryTotal');
  // Free, like the Available row: a second "in use" figure next to the chip's never matched it.
  total.textContent = T('memory.header', '{free} of {total} GB free', {
    free: Math.round(sample.free / memoryGB), total: Math.round(sample.total / memoryGB)});
  total.classList.toggle('is-tight', sample.tight);
  const palette = ['#7ca4e9', '#bb95de', '#5db6be', '#db8da6', '#8793c4'];
  const items = [
    {name: 'Phosphene', color: '#9375ee', size: sample.studio, symbol: '✦'},
    ...sample.apps.map((a, i) => ({...a, color: palette[i]})),
    {name: T('memory.other', 'Other apps'), color: '#949cad', size: sample.other, symbol: '•••', split: true},
    // macOS is what the apps do not explain; while the Mac swaps that can be nothing.
    ...(sample.system >= 0.05 * memoryGB ? [{name: 'macOS', color: '#727888', size: sample.system, symbol: '⌘', fixed: true}] : []),
    {name: T('memory.available', 'Available'), color: '#61b69a', size: sample.free, symbol: '○', fixed: true}
  ];
  // Compressed footprint can overlap reclaimable pages. Preserve the
  // system and free segments, scale app widths only, keep labels measured.
  const apps = items.filter(a => !a.fixed).reduce((sum, a) => sum + a.size, 0);
  const scale = Math.max(0, sample.total - sample.free - sample.system) / (apps || 1);
  items.forEach((a, i) => memoryRow(a, i, a.size * (a.fixed ? 1 : scale) / sample.total));
  for (const el of view.querySelectorAll('.mv-bar, .mv-rows')) {
    while (el.children.length > items.length) el.lastElementChild.remove();
  }
  // App sizes can count pages macOS moved to disk, so while the Mac swaps the rows can add up
  // to more than the memory in use. Say so; how much of the swap is whose is not known.
  const held = sample.studio + sample.apps.reduce((sum, a) => sum + a.size, 0) + sample.other;
  const swapped = sample.swap >= memoryGB && held > sample.total - sample.free + 0.5 * memoryGB;
  view.querySelector('p').textContent = T('memory.summary', 'About {free} of {total} is available for a render.',
    {free: memoryAmount(sample.free), total: memoryAmount(sample.total, 0)}) +
    (swapped ? ' ' + T('memory.swap', 'App sizes can include memory moved to disk: your Mac is using {swap} of swap.', {swap: memoryAmount(sample.swap)}) : '');
  view.hidden = false;
}

function memoryRequest() {
  const val = id => memoryId(id)?.value || '';
  const visible = id => memoryId(id)?.getClientRects().length;
  if (memoryDemo) return {engine: 'ltx'};
  if (visible('imgStudioGenBtn') && val('imgStudioPrompt').trim()) {
    const entry = imgStudioEngineStatus()[val('imgStudioEngine')];
    return entry?.ram_need_gb && entry.fits_mac !== false ? {engine: 'image', estimate: entry.ram_need_gb} : null;
  }
  if (visible('musicGenBtn') && (val('musicSimpleDescription') || val('musicLyrics') || val('musicStyle'))) {
    return {engine: 'music'};
  }
  if (!visible('genBtn') || (!val('prompt').trim() && !val('image') && !val('video_path') && !val('start_image'))) return null;
  const refs = ['h3_reference', 'h3_reference2', 'h3_reference3'].filter(id => val(id)).length;
  return {engine: val('engine'), mode: val('mode'), quality: val('quality'), tier: val('h3_tier'),
    width: val('width'), height: val('height'), frames: val('frames'),
    refs: memoryId('h3_refs')?.checked ? Math.max(2, refs) : Math.min(1, refs),
    sound: ['1', 'on', 'true'].includes(val('h3_clean_sound')) ? 1 : 0};
}

function memoryTip(total) {
  const tip = memoryId('memoryTip');
  if (memoryDemo || !tip.hidden || total < 16 * memoryGB || total > 24 * memoryGB ||
      !memoryId('genBtn').getClientRects().length) return;
  try {
    if (localStorage.getItem('memoryTipShown')) return;
    tip.querySelector('span').textContent = T('memory.tip', 'Closing large apps can help renders finish faster and avoid interruptions.');
    const dismiss = tip.querySelector('button');
    dismiss.setAttribute('aria-label', T('memory.dismiss', 'Dismiss tip'));
    dismiss.onclick = () => { tip.hidden = true; };
    tip.hidden = false;
    localStorage.setItem('memoryTipShown', '1');
  } catch (_) {}
}

let memoryRevision = 0;
let memoryActiveUntil = 0;
let memoryLastWait = null;
function syncMemoryWait() {
  const current = globalThis.LAST_STATUS?.current?.memory_wait?.join(',') || '';
  if (current !== memoryLastWait && memoryId('memoryNow')) refreshMemoryAdvice();
}

function setMemoryNote(node, text) {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

async function refreshMemoryAdvice() {
  const revision = ++memoryRevision;
  const form = memoryId('memoryForm');
  const now = memoryId('memoryNow');
  const request = document.hidden || (!memoryDemo && Date.now() > memoryActiveUntil) ? null : memoryRequest();
  const wait = !document.hidden && globalThis.LAST_STATUS?.current?.memory_wait;
  memoryLastWait = wait?.join?.(',') || '';
  if (!wait) setMemoryNote(now, '');
  if (!request) setMemoryNote(form, '');
  const target = request?.engine === 'music' ? 'musicGenBtn' : request?.engine === 'image' ? 'imgStudioGenBtn' : 'genBtn';
  const footer = memoryId(target)?.closest('.form-action-footer');
  if (footer && form.parentElement !== footer) footer.prepend(form);
  if (!request && !wait) return;
  const data = request && await memoryRead(request);
  if (revision !== memoryRevision) return;
  if (data) memoryTip(data.total);
  const short = data?.need > data?.free;
  const waiting = wait && wait[0] > wait[1] && wait[1] != null;
  const sample = (short || waiting) && await memoryRead({short: 1});
  if (revision !== memoryRevision || document.hidden) return;
  const candidates = sample?.candidates;
  setMemoryNote(form, short && candidates ? memoryAdvice(data.need, data.free, candidates) : '');
  setMemoryNote(now, waiting && candidates ? memoryAdvice(wait[0] * memoryGB, wait[1] * memoryGB, candidates) : '');
}

function startMemoryView() {
  let timer;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refreshMemoryAdvice, 150);
  }
  // A filled draft left in an idle tab is not a reason to read app names.
  const active = event => {
    if (!event.target.closest?.('#genForm, #studioSection, #musicComposePane, #engineSwitch')) return;
    memoryActiveUntil = Date.now() + 30000;
    schedule();
  };
  for (const event of ['input', 'change', 'click', 'focusin']) document.addEventListener(event, active);
  for (const id of ['genBtn', 'musicGenBtn', 'imgStudioGenBtn']) {
    memoryId(id)?.addEventListener('pointerenter', active);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearMemoryView();
      setMemoryNote(memoryId('memoryForm'), '');
      setMemoryNote(memoryId('memoryNow'), '');
    }
    else refreshMemoryView();
    schedule();
  });
  setInterval(() => {
    if (document.hidden) return;
    refreshMemoryView();
    if (memoryDemo || Date.now() <= memoryActiveUntil || !memoryId('memoryForm').hidden ||
        memoryLastWait || globalThis.LAST_STATUS?.current?.memory_wait) refreshMemoryAdvice();
  }, 3100);
  if (memoryDemo) {
    setTimeout(() => {
      if (document.body.dataset.workflow !== 'manual' && typeof workflowSwitch === 'function') workflowSwitch('manual');
      if (!window._hcOpen) toggleHealthPop();
      refreshMemoryAdvice();
    }, 1200);
  }
}
