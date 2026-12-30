// The app owns all its update paths; Pinokio stores its choice with Studio settings.
function renderAutomaticUpdates(cur) {
  const box = document.getElementById('settingsAutomaticUpdates');
  if (!box) return;
  const app = window.phosAppUpdate;
  const native = !!(app && Array.isArray(app.caps) && app.caps.includes('automaticUpdates'));
  const mac = !!(BOOT && BOOT.distribution === 'mac-app');
  box.checked = native ? app.automatic !== false : (cur || {}).update_automatically !== false;
  box.disabled = mac && !native;
  const help = document.getElementById('settingsUpdatesHelp');
  if (help) help.textContent = mac && !native
    ? T('settings.update_app_for_control', 'Update the Mac app to use this switch.')
    : native
      ? T('settings.update_all_help', 'Applies to Studio, Pro and the Mac app. When off, choose when to update.')
      : T('settings.update_automatically_help', 'When off, choose when to update. Downloads you start yourself can still finish.');
  const state = window._settingsVersionState || null;
  const target = (app && app.behind) ? app.target
    : state && state.behind_by > 0 ? state.remote_version : '';
  const label = document.getElementById('settingsUpdateAvailable');
  if (label) {
    label.hidden = !target;
    label.textContent = target ? T('settings.update_available', 'Update available ({version})', {version: target}) : '';
  }
}

async function settingsAutomaticUpdatesChange(box) {
  const wanted = box.checked;
  box.disabled = true;
  if (window.phosAppUpdate && (window.phosAppUpdate.caps || []).includes('automaticUpdates')) {
    try {
      window.webkit.messageHandlers.phosphene.postMessage({type: 'setAutomaticUpdates', enabled: wanted});
      // The native acknowledgement renders the actual persisted value.
    } catch (e) { box.checked = !wanted; box.disabled = false; }
    return;
  }
  try {
    const body = new URLSearchParams({update_automatically: String(wanted)});
    const response = await fetch('/settings', {method: 'POST', body});
    if (!response.ok) throw new Error('save');
    if (_settingsCache && _settingsCache.settings) _settingsCache.settings.update_automatically = wanted;
  } catch (e) {
    box.checked = !wanted;
    const statusEl = document.getElementById('settingsStatus');
    if (statusEl) statusEl.textContent = T('settings.update_choice_not_saved', 'Could not save this choice. Try again.');
  } finally { box.disabled = false; }
}

function settingsUpdateNow() {
  if (window.phosAppUpdate && (window.phosAppUpdate.caps || []).includes('updateAll')) {
    try { window.webkit.messageHandlers.phosphene.postMessage({type: 'updateAll'}); } catch (e) {}
  } else {
    // Both requests are explicit: the off switch never prevents a person's Update click.
    fetch('/remote/parts_retry', {method: 'POST'}).catch(() => {});
    versionDoPull({skipConfirm: true});
  }
}

// ====== Earlier versions (Settings > Updates) ======
// version_rollback.py builds the list (releases of the last 10 days, from the What's new file the
// running Studio carries) and checks what blocks a switch; this draws it. Pinokio switches here (the
// server moves the checkout and restarts); the Mac app gets the tag through the bridge (native cap
// 'versionSwitch') and pauses automatic updates while rolled back. Back to latest = the normal Update.
let _versionsView = null;
const _VERSION_REFUSALS = {
  render_running: () => T('settings.versions_render_running', 'A render is running. Switching now would stop it.'),
  queue_waiting: () => T('settings.versions_queue_waiting', 'Jobs are waiting in the queue. Switching now would stop them.'),
  download_running: () => T('settings.versions_download_running', 'A model download is running. Switch when it is done.'),
  update_running: () => T('settings.versions_update_running', 'An update is being finished. Switch when it is done.'),
  local_edits: () => T('settings.versions_local_edits', 'This Studio folder has local code changes. Keep or undo them first; nothing is thrown away.'),
  not_main: () => T('settings.versions_not_main', 'This Studio copy is not on the main line, so it cannot switch versions.'),
  not_checkout: () => T('settings.versions_not_checkout', 'This Studio copy cannot switch versions.'),
  data_newer: () => T('settings.versions_data_newer', 'This version cannot read some of your newer saved work, so it is not offered.'),
  not_found: () => T('settings.versions_not_found', 'That version could not be downloaded. Check the internet connection and try again.'),
  not_released: () => T('settings.versions_not_found', 'That version could not be downloaded. Check the internet connection and try again.'),
  not_offered: () => T('settings.versions_not_offered', 'That version is no longer offered.'),
  switching: () => T('settings.versions_switching', 'Switching versions… the Studio restarts by itself.'),
  needs_app: () => T('settings.versions_needs_app', 'Update the Phosphene app first to switch Studio versions.'),
  pro_mac_app: () => T('settings.versions_pro_mac_app', 'Going back to an earlier version is not available for Pro in the Mac app yet. Your Pro version stays.'),
};
function _versionRefusalText(r) {
  const f = r && _VERSION_REFUSALS[r.code];
  return f ? f() : T('settings.versions_failed', 'The switch did not happen. Nothing was changed. Try again.');
}
function _versionDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso + 'T12:00:00').toLocaleDateString(i18nLang() || undefined, {day: 'numeric', month: 'short'});
  } catch (e) { return iso; }
}
function _appVersionSwitch() {
  const a = window.phosAppUpdate;
  return !!(a && Array.isArray(a.caps) && a.caps.includes('versionSwitch'));
}
function _postVersionSwitch(tag) {
  try { window.webkit.messageHandlers.phosphene.postMessage({type: 'versionSwitch', tag}); return true; }
  catch (e) { return false; }
}
function renderRolledBackLine(v) {
  const box = document.getElementById('settingsRolledBack');
  if (!box) return;
  const app = window.phosAppUpdate;
  const rb = (v && v.rolled_back) || (app && app.rolledBack) || null;
  box.hidden = !rb;
  box.textContent = '';
  if (!rb) return;
  const to = String(rb.to || '').replace(/^v/, '');
  const span = document.createElement('span');
  span.textContent = T('settings.versions_rolled_back', "You're on {version} (rolled back)", {version: to});
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ghost-btn';
  b.textContent = T('settings.versions_update_to_latest', 'Update to latest');
  b.addEventListener('click', settingsBackToLatest);
  box.append(span, document.createTextNode(' · '), b);
}
async function settingsBackToLatest() {
  try { await fetch('/version/rollback/latest', {method: 'POST'}); } catch (e) {}
  if (isMacApp()) {
    if (!(_appVersionSwitch() && _postVersionSwitch('latest'))) settingsUpdateNow();
    return;
  }
  versionDoPull({skipConfirm: true});
}
// The top bar's Earlier versions button (topbar.js, 30 Nov 2026): Settings opens with Earlier versions open and in view.
function openEarlierVersions() {
  if (typeof openSettingsModal === 'function') openSettingsModal();
  const box = document.getElementById('settingsVersions');
  if (!box) return;
  if (!box.open) box.open = true; else renderEarlierVersions();   // opening runs its ontoggle, which draws the list
  requestAnimationFrame(() => {
    box.scrollIntoView({behavior: 'auto', block: 'start'});
    const sum = box.querySelector('summary'); if (sum) sum.focus({preventScroll: true});
  });
}
async function renderEarlierVersions() {
  const list = document.getElementById('settingsVersionsList');
  const note = document.getElementById('settingsVersionsNote');
  if (!list) return;
  let v;
  try {
    v = await (await fetch('/version/rollback?lang=' + encodeURIComponent(i18nLang() || ''))).json();
  } catch (e) { return; }
  _versionsView = v;
  renderRolledBackLine(v);
  const refusal = v.refusal;
  const needsApp = v.install === 'mac-app' && !_appVersionSwitch();
  note.textContent = '';
  note.hidden = true;
  if (v.pending) {
    note.hidden = false;
    note.append(T('settings.versions_waiting', 'Switching to {version} after the queue finishes.', {version: String(v.pending.tag).replace(/^v/, '')}), ' ');
    const c = document.createElement('button');
    c.type = 'button'; c.className = 'ghost-btn';
    c.textContent = T('settings.versions_cancel', 'Cancel');
    c.addEventListener('click', async () => {
      await fetch('/version/rollback', {method: 'POST', body: new URLSearchParams({when: 'cancel'})});
      renderEarlierVersions();
    });
    note.appendChild(c);
    if (v.pending.ready && v.install === 'mac-app') settingsUseVersion(v.pending.tag);
    else setTimeout(() => { if (document.getElementById('settingsVersions')?.open) renderEarlierVersions(); }, 4000);
  } else if (needsApp || (refusal && !refusal.can_wait)) {
    note.hidden = false;
    note.textContent = needsApp ? _VERSION_REFUSALS.needs_app() : _versionRefusalText(refusal);
  } else if (v.busy) {
    note.hidden = false;
    note.textContent = _VERSION_REFUSALS.switching();
  }
  list.textContent = '';
  for (const r of v.releases || []) {
    const li = document.createElement('li');
    li.className = 'versions-row' + (r.current ? ' is-current' : '');
    const meta = document.createElement('div');
    meta.className = 'versions-meta';
    const head = document.createElement('div');
    head.className = 'versions-head';
    head.textContent = r.version + (r.date ? ' · ' + _versionDate(r.date) : '');
    const line = document.createElement('div');
    line.className = 'versions-line';
    line.textContent = r.silent ? T('settings.versions_fixes', 'Fixes and reliability') : r.line;
    meta.append(head, line);
    li.appendChild(meta);
    if (r.current) {
      const tag = document.createElement('span');
      tag.className = 'versions-current';
      tag.textContent = T('settings.versions_this_version', 'This version');
      li.appendChild(tag);
    } else if (r.blocked) {
      const why = document.createElement('span');
      why.className = 'versions-blocked';
      why.textContent = _VERSION_REFUSALS.data_newer();
      li.appendChild(why);
    } else {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ghost-btn';
      b.textContent = T('settings.versions_use', 'Use {version}', {version: r.version});
      b.disabled = needsApp || v.busy || !!v.pending || !!(refusal && !refusal.can_wait);
      b.addEventListener('click', () => settingsUseVersion(r.tag, b));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
}
async function settingsUseVersion(tag, button) {
  const note = document.getElementById('settingsVersionsNote');
  if (button) button.disabled = true;
  let res, d = {};
  try {
    res = await fetch('/version/rollback', {method: 'POST', body: new URLSearchParams({tag, when: 'now'})});
    d = await res.json();
  } catch (e) { d = {code: 'failed'}; }
  note.hidden = false;
  note.textContent = '';
  if (d.ok && d.handoff === 'app') {
    note.textContent = _postVersionSwitch(tag) ? _VERSION_REFUSALS.switching() : _VERSION_REFUSALS.needs_app();
    return;
  }
  if (d.ok) { note.textContent = _VERSION_REFUSALS.switching(); return; }
  note.append(_versionRefusalText(d), ' ');
  if (d.can_wait) {
    const w = document.createElement('button');
    w.type = 'button'; w.className = 'ghost-btn';
    w.textContent = T('settings.versions_after_queue', 'After the queue finishes');
    w.addEventListener('click', async () => {
      await fetch('/version/rollback', {method: 'POST', body: new URLSearchParams({tag, when: 'after_queue'})});
      renderEarlierVersions();
    });
    note.appendChild(w);
  }
  if (button) button.disabled = false;
}

function settingsUpdatesWhatsNew() {
  const app = window.phosAppUpdate;
  const state = window._settingsVersionState || null;
  const behind = !!((app && app.behind) || (state && state.behind_by > 0));
  if (!behind && typeof openWhatsNew === 'function') {
    openWhatsNew(true);
    return;
  }
  // An update is waiting: the release page includes the available version, even before it is installed.
  window.open(siteLink('/changelog/', 'changelog', 'settings'), '_blank', 'noopener');
}

// webapp/js/settings.js — extracted verbatim from the panel page's inline
// script block (slice 3 of docs/ARCHITECTURE.md). ES module: top-level
// declarations are module-private; the publish block at the bottom is
// the module's public surface.
// ====== Inline models card (top of form) ======
// Displays what the current install needs RIGHT WHERE the user is about
// to act. Beats burying the download CTA in a header modal. State picked
// from /status: base missing → first-download offer, current-mode-needs-Q8 →
// amber prompt, downloading → animated progress, all-good → hidden.
function updateModelsCard(s) {
  const card     = document.getElementById('modelsInline');
  const icon     = document.getElementById('modelsInlineIcon');
  const title    = document.getElementById('modelsInlineTitle');
  const sub      = document.getElementById('modelsInlineSub');
  const progress = document.getElementById('modelsInlineProgress');
  const fill     = document.getElementById('modelsInlineFill');
  const last     = document.getElementById('modelsInlineLast');
  const actions  = document.getElementById('modelsInlineActions');
  if (!card) return;
  // Mac app: its own card hides this one while it owns the model download
  // (a <style> it injects, syncStudioModelCard). When that download FAILED its
  // card is a dead end (app 5.0.10: "Set up the studio first.", and Resume
  // fails the same way), so this card comes back and the Studio downloads the
  // video model itself (app_models_rescue_step, server side).
  const appFailed = !!(s.app_models && s.app_models.state === 'failed' && !s.app_models.active);
  const appHide = document.getElementById('phosphene-native-model-card');
  if (appFailed && appHide && appHide.textContent) appHide.textContent = '';
  const setActions = html => {
    if (actions._html === html) return;
    const focused = actions.contains(document.activeElement);
    actions._html = html;
    actions.innerHTML = html;
    if (focused) actions.querySelector('button')?.focus();
  };

  const baseOk = !!s.base_available;
  const q8Ok   = !!s.q8_available;
  const dl     = s.download && s.download.active ? s.download : null;
  const tier   = s.tier || {};
  const dismissed = !!(s.settings && s.settings.models_card_dismissed);

  // Reset state classes — we set the right one below.
  card.classList.remove('state-missing', 'state-warn', 'state-downloading', 'dismissible', 'is-ready');
  progress.style.display = 'none';

  if (s.model_path_error) {
    card.style.display = '';
    card.classList.add('state-warn');
    icon.textContent = '!';
    title.textContent = T('settings.model_folder_needs_attention', 'Model folder needs attention');
    sub.textContent = s.model_path_error;
    setActions('<button class="ghost" onclick="openModelsModal()">Check models</button>');
    return;
  }

  // ----- A Pinokio-side H3 build/install is running RIGHT NOW --------------
  // H3-19: install/build only ever runs as a Pinokio script — there is no
  // real in-panel trigger for the ~75 GB clone+venv+download (unlike the
  // small Fast/Turbo adapter installs, which DO run in-process). But the
  // worker already reads scripts/pinokio/h3_build_q8.sh's lock file to HOLD
  // the render queue while that script runs (_external_build_hold,
  // mlx_ltx_panel.py) — it just never told the UI why. Surface it as its
  // own precedence-topping state: not an in-panel installer, but an
  // in-panel PROGRESS SIGNAL, so a user who started the build from the
  // Pinokio sidebar doesn't have to keep that tab open to know it's working.
  const extBuild = s.h3 && s.h3.external_build;
  if (extBuild && extBuild.active) {
    card.style.display = '';
    card.classList.add('state-downloading');
    icon.textContent = '↓';
    // The Mac app runs this itself: no Pinokio, no sidebar, and (for its own
    // H3 runner update, hold scope "h3") other clips keep rendering meanwhile.
    const hold = s.hold || {};
    const what = extBuild.what || 'an H3 engine';
    title.textContent = distText(`Building ${what} in Pinokio`,
      hold.scope === 'h3' ? T('settings.updating_the_hailuo_h3_engine', 'Updating the Hailuo H3 engine') : `Building ${what}`);
    sub.textContent = distText(
      T('settings.running_in_the_pinokio_sidebar', 'Running in the Pinokio sidebar — Generate resumes here automatically when it finishes. No need to keep that tab open.'),
      hold.scope === 'h3'
        ? (hold.text || 'H3 clips wait; other clips keep going.')
        : T('settings.phosphene_is_doing_this_by', 'Phosphene is doing this by itself. Generate resumes here automatically when it finishes.'));
    setActions('');
    return;
  }

  // Requested video packs share one queue and one progress display.
  // Stop keeps partial files and clears every remaining pack in that request.
  const bgq = s.deferred_downloads || {};
  if (dl && dl.background) {
    card.style.display = '';
    card.classList.add('state-downloading');
    icon.textContent = '↓';
    const rest = Math.max(0, (bgq.pending || []).length - 1);
    title.textContent = T('settings.downloading_your_video_model', 'Downloading your video model');
    sub.textContent = `Downloading ${dl.name || dl.key}${dl.size_gb ? ` (~${dl.size_gb} GB)` : ''}`
      + (rest ? ` · ${rest} more after this (${bgq.left_gb} GB left in all)` : '')
      + T('settings.resumes_if_interrupted', ' · resumes if interrupted');
    progress.style.display = '';
    const m = (dl.last_line || '').match(/\b(\d{1,3})%/);
    fill.style.width = dl.bytes_total ? `${Math.min(99, 100 * dl.bytes_done / dl.bytes_total)}%` : m ? `${Math.min(99, parseInt(m[1]))}%` : '0%';
    last.textContent = dl.bytes_total ? `${(dl.bytes_done / 1e9).toFixed(2)} of about ${(dl.bytes_total / 1e9).toFixed(2)} GB · ${dl.last_line || 'Connecting'} ` : dl.last_line || 'Connecting';
    setActions(`<button class="ghost" onclick="cancelDownload()">${T('settings.stop_download', 'Stop download')}</button>`);
    return;
  }
  if (!dl && bgq.active && bgq.message) {
    card.style.display = '';
    card.classList.add('state-warn');
    icon.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>';
    const failed = bgq.state === 'retry_wait' || bgq.state === 'failed';
    title.textContent = bgq.state === 'waiting_disk' ? T('settings.download_paused_more_disk_space', 'Download paused: more disk space needed') : failed ? T('settings.download_needs_another_try', 'Download needs another try') : T('settings.download_waiting', 'Download waiting');
    sub.textContent = bgq.message;
    setActions((failed ? `<button onclick="downloadFirstVideo()">${T('settings.try_again', 'Try again')}</button>` : '')
      + `<button class="ghost" onclick="cancelDownload()">${T('settings.stop_download', 'Stop download')}</button><button class="ghost" onclick="openModelsModal()">${T('settings.models', 'Models')}</button>`);
    return;
  }

  // ----- Active download takes precedence over everything ------------------
  if (dl) {
    card.style.display = '';
    card.classList.add('state-downloading');
    icon.textContent = '↓';
    const labelByKey = { q4: T('settings.q4_base_model', 'Q4 base model'), gemma: T('settings.gemma_text_encoder', 'Gemma text encoder'), q8: T('settings.q8_high_quality_model', 'Q8 high-quality model') };
    title.textContent = `Downloading ${labelByKey[dl.key] || dl.repo_id}`;
    const elapsed = Math.max(0, Math.round((Date.now()/1000) - (dl.started_ts || 0)));
    sub.textContent = `${elapsed}s elapsed · resumable if interrupted`;
    progress.style.display = '';
    // Try to extract a percent from the last hf line (tqdm format).
    const m = (dl.last_line || '').match(/\b(\d{1,3})%/);
    fill.style.width = dl.bytes_total ? `${Math.min(99, 100 * dl.bytes_done / dl.bytes_total)}%` : m ? `${Math.min(99, parseInt(m[1]))}%` : '0%';
    last.textContent = dl.bytes_total ? `${(dl.bytes_done / 1e9).toFixed(2)} of about ${(dl.bytes_total / 1e9).toFixed(2)} GB · ${dl.last_line || 'Connecting'} ` : dl.last_line || 'Connecting';
    setActions(`<button class="danger" onclick="cancelDownload()">${T('settings.cancel', 'Cancel')}</button>`);
    return;
  }

  // Image and song readiness belong to their own forms. Falling through to
  // the video card's quiet state would falsely say all weights are installed.
  if (currentMode === 'image' || document.body.dataset.workflow === 'audio' || _h3InstallHidesLtxOffer(s, baseOk)) {
    card.style.display = 'none';
    setActions('');
    return;
  }

  // ----- Offer the active video model on a first run ----------------------
  if (!baseOk && currentMode !== 'image' && document.body.dataset.engine !== 'h3' && document.body.dataset.workflow !== 'audio') {
    card.style.display = '';
    // An offer, not a warning: not having the video model is a choice the
    // first-run chooser allows. Only a refused download below turns it amber.
    icon.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>';
    title.textContent = T('settings.get_the_video_model', 'Get the video model');
    // Mac app: the app is fetching the base set itself (app_models.json).
    // Say so and offer no second Download - two fetchers on one pack is not
    // safe, and the server refuses it anyway. Absent under Pinokio.
    const appDl = s.app_models;
    if (appDl && appDl.active) {
      const gb = (b) => (Number(b || 0) / 1e9).toFixed(1);
      const amount = appDl.total_bytes ? `${gb(appDl.done_bytes)} of ${gb(appDl.total_bytes)} GB` : '';
      sub.textContent = appDl.state === 'paused'
        ? T('settings.download_paused', 'Download paused')
        : T('settings.base_models_are_downloading_you', 'Base models are downloading{v}. You can render when they’re ready.', {v: amount ? ` (${amount})` : ''});
      if (appDl.total_bytes) {
        progress.style.display = '';
        fill.style.width = `${Math.min(100, Math.round(100 * appDl.done_bytes / appDl.total_bytes))}%`;
        last.textContent = '';
      }
      setActions('');
      return;
    }
    // The Studio tried to take over the app's stopped download and could not
    // (disk space, a missing drive): say why, keep the button.
    const rescue = s.app_models_rescue;
    if (rescue && rescue.state === 'refused' && rescue.error) {
      card.classList.add('state-warn');
      sub.textContent = rescue.error;
      setActions(`<button onclick="downloadFirstVideo()">${T('settings.try_again', 'Try again')}</button>`
        + `<button class="ghost" onclick="openModelsModal()">${T('settings.all_models', 'All models')}</button>`);
      return;
    }
    const missingList = s.base_missing || [];
    // REGISTRY-DRIVEN, for the ACTIVE generation. `base_missing` is already
    // version-scoped, so offering `q4` here downloaded 2.3's base to fix a
    // broken 2.5 install: 20 GB spent, still broken.
    const P = ((BOOT.ltx || {}).packs) || {};
    const pBase = P.base, pEnc = P.encoder;
    // SYS-11: this used to say "X AND Y are required" unconditionally,
    // even when only one pack (say, just the base transformer) was
    // actually missing a file and the other (Gemma) was fully present —
    // a half-installed 16 GB install saw "LTX-2.5 base and Gemma 4 are
    // required" with Gemma 4 sitting right there on disk. Name only the
    // pack(s) whose local_dir actually shows up in base_missing.
    // Matched on the pack's own folder name: base_missing is shown in the
    // person's folder (`models/<pack>/...` in the Mac app), the registry's
    // local_dir is always `mlx_models/<pack>`.
    const packNeeded = (p) => !p || !p.local_dir
      || missingList.some(f => String(f).includes('/' + String(p.local_dir).split('/').pop() + '/')
                               || String(f).includes(p.local_dir));
    const needBase = packNeeded(pBase), needEnc = packNeeded(pEnc);
    const parts = [];
    if (needBase) parts.push(`${pBase ? pBase.name : T('settings.the_base_model', 'The base model')} (~${pBase ? pBase.size : '?'})`);
    if (needEnc) parts.push(`${pEnc ? pEnc.name : T('settings.its_text_encoder', 'its text encoder')} (~${pEnc ? pEnc.size : '?'})`);
    const needGb = [needBase && pBase, needEnc && pEnc].filter(Boolean).reduce((sum, p) => sum + (Number(p.size_gb) || 0), 0);
    // Nothing of it here (a new install that chose something else): plain words, no
    // engineering pack names. A half-finished install keeps naming what is missing.
    sub.textContent = s.base_absent
      ? T('settings.video_first_plain', 'Video with sound is not on this Mac yet. Download it once, then make videos on your Mac. Pictures and songs have their own models.')
      : T('settings.recommended_for_your_first_video', 'Recommended for your first video. ') + parts.join(' and ')
        + T('settings.download_once_then_make_videos', '. Download once, then make videos locally. Images and songs have their own models.');
    const downloadLabel = needGb
      ? T('settings.download_video_size', 'Download ({size} GB)', {size: needGb.toLocaleString(document.documentElement.lang || 'en', {maximumFractionDigits: 1})})
      : T('settings.download_video_models', 'Download video models');
    setActions(`<button onclick="downloadFirstVideo()">${downloadLabel}</button>`
      + `<button class="ghost" onclick="setMode('image')">${T('settings.try_images', 'Try images')}</button>`
      + `<button class="ghost" onclick="openModelsModal()">${T('settings.all_models', 'All models')}</button>`);
    return;
  }

  // ----- User picked a mode that needs Q8, but Q8 isn't there --------------
  // FFLF + Extend + High quality all need Q8. Surface the CTA *only* when
  // the user is about to do one of those — no point nagging a T2V user
  // about Q8 if they'll never use it.
  // Dismissible: a user who deliberately doesn't want Q8 (storage budget,
  // they only do T2V Quick/Standard) can × this away and we'll respect it
  // until either model state changes or they re-summon the modal.
  // Y1.036 — Extend joins FFLF and High in needing Q8. The Extend pipeline
  // loads `transformer-dev.safetensors` for CFG-guided denoise; Q4 doesn't
  // ship it after the Y1.024 download trim, so surface the same CTA here.
  const _onH3 = document.body.dataset.engine === 'h3';
  const _needsKfExt = !_onH3 && (currentMode === 'keyframe' || currentMode === 'extend');
  const _needsHq = !_onH3 && _qualityUsesHq(document.getElementById('quality').value);
  const needsQ8 = _needsKfExt || _needsHq;
  const allowsHigh = (tier.allows_high !== undefined) ? !!tier.allows_high : (tier.allows_q8 !== false);
  const tierAllowsQ8Need = (_needsHq && allowsHigh) || (_needsKfExt && tier.allows_q8 !== false);
  if (needsQ8 && !q8Ok && tierAllowsQ8Need) {
    if (dismissed) { card.style.display = 'none'; return; }
    card.style.display = '';
    card.classList.add('state-warn', 'dismissible');
    icon.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>';
    // The title has to name the SAME download the body and the button do.
    // "High quality needs the Q8 model" over a button reading "Download
    // LTX-2.5 High add-on" is one card telling two stories.
    const P0 = ((BOOT.ltx || {}).packs) || {};
    const q8PackOk0 = (s.q8_pack_available !== undefined) ? s.q8_pack_available : q8Ok;
    const wantName = ((q8PackOk0 && P0.hq_addon) ? P0.hq_addon : P0.q8 || {}).name || 'the Q8 model';
    const feature = currentMode === 'keyframe' ? T('settings.keyframes', 'Keyframes')
                  : currentMode === 'extend'   ? T('settings.extend', 'Extend')
                                               : T('settings.high_quality', 'High quality');
    title.textContent = `${feature} needs ${wantName}`;
    // REGISTRY-DRIVEN. This card offered `startDownload('q8')` — 2.3's pack —
    // and advertised 37 GB, on a build where High needs 2.5's 30.02 GB Q8 pack
    // PLUS a separate 29.50 GB add-on. The button worked, which made it worse
    // than a broken one.
    const P = ((BOOT.ltx || {}).packs) || {};
    const pQ8 = P.q8, pHq = P.hq_addon;
    // High/Extend/Keyframe need the add-on too, when this generation has one.
    // Offer the pack that is actually missing rather than the one whose name
    // used to be hardcoded here.
    const q8PackOk = (s.q8_pack_available !== undefined) ? s.q8_pack_available : q8Ok;
    const want = (q8PackOk && pHq) ? pHq : pQ8;
    if (!want) { card.style.display = 'none'; return; }
    const missing = ((q8PackOk ? s.hq_addon_missing : s.q8_pack_missing) || []).length;
    sub.innerHTML = escapeHtml(
        `${want.name} (~${want.size}) is a separate one-time download. Resumable.`)
      + (pHq && !q8PackOk
          ? ` <span style="color:var(--muted)">${T('settings.the_high_tier_additionally_needs', 'The High tier additionally needs the {v} (~{v2}).', {v: escapeHtml(pHq.name), v2: escapeHtml(pHq.size)})}</span>` : '')
      + (missing && missing < 8
          ? ` <span style="color:var(--muted)">(${missing} files left — partial install detected)</span>` : '');
    const wantNeedsHf = (want.needs_hf !== false);
    setActions(((s.hf_available ?? true) || !wantNeedsHf)
      ? `<button onclick="startDownload('${escapeHtml(want.key)}')">Download ${escapeHtml(want.name)} (${escapeHtml(want.size)})</button>`
      : `<button disabled>${T('settings.hf_missing', 'hf missing')}</button>`);
    return;
  }

  // ----- Hailuo H3 installed but broken → one-click repair -----------------
  // `repairable` means the ~75 GB of H3 weights ARE on disk and only the
  // clone/venv needs rebuilding. The overwhelmingly common cause: H3's venv
  // interpreter is a symlink chain into Pinokio's SHARED uv-managed Python,
  // and installing any other pack can move that target out from under it —
  // the v3.4.0 "installed other packs and H3 vanished" report. Before this
  // branch the panel just silently demoted the engine pill to "not
  // installed", which reads as data loss and sent users to Reset (which does
  // not touch H3 at all, so it never helped).
  //
  // Gated on `repairable`, so a user who never installed H3 is never nagged.
  const h3s = s.h3 || {};
  // ----- Mac app: Hailuo H3 is never a repair job for the person -------------
  // The app sets H3 up by itself when its weights are on this Mac (bootstrap.sh
  // h3), so a Mac with weights and no runtime yet (`preparing`), or one that is
  // a build away on a smaller Mac, shows no card at all. Nothing to click.
  if (isMacApp() && (h3s.preparing || h3s.needs_q8_dit)) {
    card.style.display = 'none';
    setActions('');
    return;
  }
  // ----- 46-60 GB Mac whose reduced-RAM engine was never built -------------
  // Its own branch because the repair copy below is wrong here: nothing is
  // missing or broken, the machine simply needs the Q8 engine that
  // scripts/pinokio/h3_build_q8.sh produces. Before the `needs_q8_dit` band
  // existed this Mac was `capable: false` and got no card, no switcher
  // segment, and — if it ever reached a render — a refusal claiming it needed
  // 64 GB. The server owns the sentence; this only places it.
  //
  // Two different Macs share this band. `missing_q8_dit` holds all ~75 GB and
  // lacks only the local build: a warning, it installed H3 and cannot use it.
  // Anything else never installed H3 at all — an offer, not a fault, and "its
  // low-RAM engine isn't built yet" misread as "your Mac is not enough" beside
  // a size note that said 64 GB (X, 2026-09-24).
  if (h3s.needs_q8_dit) {
    // H3-20: this branch never added 'dismissible' (the × only renders on
    // that class — panel.css `.models-inline.dismissible .models-inline-
    // dismiss`), so the banner was permanent on every 36-59 GB Mac. It also
    // never checked `dismissed`, so a user who did dismiss it (nothing else
    // sets the flag differently) would have kept seeing it anyway. And the
    // body repeated the title almost verbatim: the title said "Hailuo H3
    // runs on this Mac..." and h3s.ram_note (the FULL server sentence, built
    // for the install-card modal) starts with "Hailuo H3 runs on this Mac —
    // on its reduced-RAM lane..." — two sentences that opened the same way,
    // wrapping to ~270px at 1440x900 and pushing Generate under the Now
    // card. One short line here; the full explanation lives one click away
    // in the install card, which already reads h3s.ram_note itself.
    if (dismissed) { card.style.display = 'none'; return; }
    const built = (h3s.reason === 'missing_q8_dit');
    card.style.display = '';
    card.classList.add('dismissible');
    if (built) card.classList.add('state-warn');
    icon.innerHTML = built
      ? '<svg class="ph" aria-hidden="true"><use href="#ph-warning-fill"/></svg>'
      : '<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>';
    title.textContent = T('settings.hailuo_h3_can_run_on', 'Hailuo H3 can run on this Mac');
    sub.textContent = built
      ? T('settings.one_last_setup_step', 'One last setup step: about 5 minutes, nothing to download.')
      : T('settings.needs_its_compact_q8_engine', 'Needs its compact (Q8) engine, built during install.');
    setActions(`<button onclick="openH3InstallCard()">${T('settings.set_up_h3', 'Set up H3 →')}</button>`);
    return;
  }
  if (h3s.capable && !h3s.available && h3s.repairable) {
    card.style.display = '';
    card.classList.add('state-warn');
    icon.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-warning-fill"/></svg>';
    title.textContent = T('settings.hailuo_h3_needs_repair_your', 'Hailuo H3 needs repair — your weights are still on disk');
    // Same missing-list-first logic as the repair modal (issue #68): the
    // two-way venv_broken guess blamed the checkout whenever the venv was
    // simply never built.
    const _miss = (h3s.missing || []).map(String);
    sub.innerHTML = (h3s.venv_broken || _miss.some(m => m.includes('venv')))
      ? T('settings.h3_quick_repair_two_minutes', 'A quick repair: about 2 minutes, nothing to download.')
      : _miss.some(m => m.includes('runner') || m.includes('scripts/'))
      ? T('settings.h3_quick_repair_one_minute', 'A quick repair: about a minute, nothing to download.')
      : T('settings.h3_quick_repair', 'A quick repair. Nothing is downloaded again.');
    setActions(`<button onclick="openH3InstallCard()">${T('settings.how_to_repair_h3', 'How to repair H3')}</button>`);
    return;
  }

  // ----- All good — hide the card completely -------------------------------
  // Per user feedback: the "Models ready · 3/3" status was visual noise once
  // everything was downloaded. Hide the card on full readiness; the header
  // models pill still gives a way to reopen the modal if the user wants to
  // manage repos. If state regresses (a file gets deleted, partial download
  // appears), one of the branches above re-shows it automatically.
  const allReady = baseOk && q8Ok;
  if (allReady) {
    card.style.display = 'none';
    setActions('');
    return;
  }
  // ----- Partial-OK quiet state ---------------------------------------------
  // Base OK but Q8 missing on a tier that supports it AND the user hasn't
  // picked a Q8-needing mode — gentle nudge in neutral colours, dismissible.
  if (dismissed) { card.style.display = 'none'; return; }
  card.style.display = '';
  // `is-ready`: nothing is wrong here, so it is ONE quiet line under the Model
  // picker, never a card that competes with it (owner, 5 Nov 2026: on rc.2 this
  // card sat above "Model" and pushed it down). The × stays and the dismissal
  // persists (settings.models_card_dismissed), so once closed it stays closed.
  card.classList.add('dismissible', 'is-ready');
  icon.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-check-bold"/></svg>';
  // SYS-17: "Models ready · 3/12" read as "25% ready" -- the denominator
  // counts every optional add-on, most of which nobody needs. Also
  // dropped the inline "Manage models ->" link here: the card's own
  // static "Manage all models ->" footer link (index.html) said the
  // identical thing right below, so both showed together every time
  // this state rendered.
  const ready = s.repos_ready ?? 0;
  const total = s.repos_total ?? 0;
  const addons = Math.max(0, total - ready);
  title.textContent = addons > 0
    ? TP('settings.ready_to_render_add_on', addons, {one: 'Ready to render ✓ · {count} add-on available', other: 'Ready to render ✓ · {count} add-ons available'})
    : T('settings.ready_to_render', 'Ready to render ✓');
  sub.textContent = T('settings.all_the_weights_this_mac', 'All the weights this Mac renders with are installed.');
  setActions('');
}

// Persist the "user dismissed the models card" flag. POSTs to /settings
// and re-runs updateModelsCard with the latest status so the card hides
// immediately (not after the next /status poll cycle, ~5s away).
async function dismissModelsCard() {
  try {
    const fd = new URLSearchParams();
    fd.set('models_card_dismissed', 'true');
    await fetch('/settings', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: fd,
    });
  } catch (e) { /* best effort — UI still hides locally on next poll */ }
  // Optimistically hide right now without waiting for the poll round-trip.
  const card = document.getElementById('modelsInline');
  if (card) card.style.display = 'none';
  // Patch LAST_STATUS so subsequent updateModelsCard calls before the next
  // /status fetch agree with the on-disk state.
  if (LAST_STATUS && LAST_STATUS.settings) {
    LAST_STATUS.settings.models_card_dismissed = true;
  }
}

// ====== Tier gating ======
// Disables the FFLF / Extend mode pills and the High quality pill when
// the detected hardware tier doesn't support them. Visual state +
// tooltip + intercepted clicks. Run from the poll handler so an env
// override flips state on restart.
function applyTierGates(tier) {
  // Mode pills
  document.querySelectorAll('#modeGroup .pill-btn').forEach(b => {
    const m = b.dataset.mode;
    // Hailuo H3 serves Keyframes and Extend on its own engine and lane.
    const _h3 = document.body.dataset.engine === 'h3';
    const allowed = (m === 'keyframe') ? (_h3 || tier.allows_keyframe)
                  : (m === 'extend')   ? (_h3 || tier.allows_extend)
                  : true;
    b.classList.toggle('disabled', !allowed);
    if (!allowed) {
      const need = m === 'keyframe'
        ? T('settings.first_last_frame_interpolation_needs', 'first/last-frame interpolation needs more memory than this Mac has — try Image → Video instead')
        : T('settings.extending_an_existing_clip_needs', 'extending an existing clip needs more memory than this Mac has — try Image → Video instead');
      b.title = T('settings.off_on_the_tier', 'Off on the {label} tier · {need}', {label: tier.label, need});
    } else {
      b.title = '';
    }
  });
  // Quality: High requires Q8. We already disable based on q8_available
  // for the no-download case; this layer enforces the RAM tier on top.
  // Both layers can disable — we OR them together via a class.
  const highBtn = document.getElementById('qualityHigh');
  if (highBtn) {
    const allowsHigh = (tier.allows_high !== undefined) ? !!tier.allows_high : !!tier.allows_q8;
    if (!allowsHigh) {
      highBtn.classList.add('disabled');
      highBtn.title = T('settings.off_on_the_tier_the', 'Off on the {label} tier · the high-quality model needs more memory than this Mac has', {label: tier.label});
    } else {
      // Don't unconditionally clear .disabled — the Q8-not-installed code
      // path also sets it. Only clear if the tier is the only reason.
      // The poll() code that checks q8_available re-applies that state
      // every cycle, so this branch is safe to unset.
      highBtn.title = '';
    }
  }
}
// Intercept clicks on disabled mode pills so users get a helpful message
// instead of a broken-feeling no-op.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('#modeGroup .pill-btn.disabled');
  if (btn) {
    e.stopPropagation();
    e.preventDefault();
    alert(btn.title || 'This mode is not supported on this hardware tier.');
  }
}, true);

// ====== Tier modal ======
function openTierModal() {
  // SYS-19: the health popover's Tier row opened this modal UNDERNEATH the
  // still-open popover. Close it first.
  if (typeof closeHealthPop === 'function') closeHealthPop();
  const modal = document.getElementById('tierModal');
  modal.style.display = 'flex';
  // Defensive: show "loading" state immediately so the modal never appears
  // with the body completely blank (which is what happens if the panel
  // process is dead and fetch fails — looked like a "buggy bug" to a user
  // who was just kicked off a stale browser view).
  document.getElementById('tierModalTitle').textContent = T('settings.hardware_tier', 'Hardware tier');
  document.getElementById('tierModalBlurb').innerHTML = '<em>Loading…</em>';
  document.getElementById('tierCapsList').innerHTML = '';
  // Tier doesn't change at runtime — RAM is fixed at boot — so a single
  // fetch on open is plenty. No need for live polling here.
  fetch('/status').then(r => r.json()).then(s => {
    const t = s.tier || {};
    const tt = t.times || {};
    // Helper: a row is "available" if it's allowed; "max" is the friendly
    // size limit (or "Any size" / "—" when there is no limit / disabled).
    const sizeLine = (on, maxDim, fallback) => {
      if (!on) return fallback || 'Not available on this Mac';
      if (!maxDim) return T('settings.any_size', 'Any size');
      return `Up to ${maxDim} pixels on the longer side`;
    };
    document.getElementById('tierModalTitle').textContent = T('settings.what_this_mac_can_do', 'What this Mac can do · {v}', {v: t.label || 'unknown'});
    document.getElementById('tierModalBlurb').innerHTML = `
      <div style="margin-bottom: 6px"><strong>${escapeHtml(t.label || '')}</strong> · ${escapeHtml(t.ram_label || '')} of memory</div>
      <div>${escapeHtml(t.blurb || '')}</div>`;
    // One row per mode/option, with three pieces of info each:
    //   - is it available? (✓ / ✗)
    //   - what's the size limit? (plain English)
    //   - how long does a typical 5-second render take? (rough estimate)
    const items = [
      {
        title: T('settings.text_video', 'Text → video'),
        desc: T('settings.type_a_prompt_get_a', 'Type a prompt, get a clip. The default mode.'),
        on: true,
        size: sizeLine(true, t.t2v_max_dim),
        time: tt.t2v_standard,
      },
      {
        title: T('settings.image_video', 'Image → video'),
        desc: T('settings.drop_in_a_still_get', 'Drop in a still, get it animated. Same speed as text → video.'),
        on: true,
        size: sizeLine(true, t.i2v_max_dim),
        time: tt.i2v_standard,
      },
      {
        title: T('settings.quick_640_448', 'Quick (640×448)'),
        desc: T('settings.smaller_preview_to_scout_prompts', 'Smaller preview to scout prompts and seeds before a full-size render.'),
        on: true,
        size: T('settings.always_smaller_than_standard', 'Always smaller than Standard'),
        time: tt.t2v_draft,
      },
      {
        title: T('settings.high_quality', 'High quality'),
        desc: T('settings.bigger_model_two_stage_denoising', 'Bigger model, two-stage denoising, sharper faces. Needs the optional Q8 download.'),
        on: (t.allows_high !== undefined) ? !!t.allows_high : !!t.allows_q8,
        size: sizeLine((t.allows_high !== undefined) ? !!t.allows_high : !!t.allows_q8, 0, T('settings.needs_more_memory_than_this', 'Needs more memory than this Mac has')),
        time: tt.high,
      },
      {
        title: T('settings.first_last_frame_fflf', 'First / last frame (FFLF)'),
        desc: T('settings.pick_a_start_image_and', 'Pick a start image and an end image, the model fills the motion between.'),
        on: !!t.allows_keyframe,
        size: sizeLine(!!t.allows_keyframe, t.keyframe_max_dim, T('settings.needs_more_memory_than_this', 'Needs more memory than this Mac has')),
        time: tt.keyframe,
      },
      {
        title: T('settings.extend_an_existing_clip', 'Extend an existing clip'),
        desc: T('settings.pick_a_video_you_already', 'Pick a video you already rendered, the model adds more time onto either end.'),
        on: !!t.allows_extend,
        size: sizeLine(!!t.allows_extend, t.extend_max_dim, T('settings.needs_more_memory_than_this', 'Needs more memory than this Mac has')),
        time: tt.extend,
      },
    ];
    document.getElementById('tierCapsList').innerHTML = items.map(it => `
      <li class="${it.on ? 'ready' : 'missing'}">
        <span class="icon"><svg class="ph" aria-hidden="true"><use href="${it.on ? '#ph-check-bold' : '#ph-x-circle-fill'}"/></svg></span>
        <div class="meta">
          <span class="ttl">${escapeHtml(it.title)}</span>
          <span class="sub">${escapeHtml(it.desc)}</span>
          <span class="sub" style="margin-top:2px">
            <span style="color:var(--fg,#d8e0ee)">${escapeHtml(it.size)}</span>${
              it.time ? ` · <span style="color:var(--accent-bright,#7e98ff)">~ ${escapeHtml(it.time)} for a 5-second clip</span>` : ''
            }
          </span>
        </div>
        <span></span>
      </li>`).join('');
  }).catch(err => {
    // Panel might be dead, status endpoint unreachable, or response not JSON.
    // Replace the loading state with a visible error so the modal doesn't
    // look "broken" with empty content.
    document.getElementById('tierModalBlurb').innerHTML =
      '<div style="color: var(--danger, #f85149)">' + distText(
        T('settings.could_not_check_this_mac_pinokio', 'Could not check what this Mac can run. Restart Phosphene in Pinokio, then open this again.'),
        T('settings.could_not_check_this_mac_app', 'Could not check what this Mac can run. Use Studio \u2192 Restart Engine, then open this again.')) + '</div>';
    document.getElementById('tierCapsList').innerHTML = '';
    console.error('tier modal fetch failed:', err);
  });
}
function closeTierModal() { document.getElementById('tierModal').style.display = 'none'; }

// ====== Bug report modal ======
// Fetches env + log tail from /panel/bug-context on open, lets the user
// type into pre-marked sections, then on submit POSTs the title+body to
// /panel/bug-report (which builds the GitHub URL + optional crash zip)
// and opens the URL in a new tab. Stays purely in the panel — no auth,
// no API hit, the user reviews the issue body in GitHub before posting.
let _bugCtxCache = null;
// 4.19.3 (#106): the report must say what went wrong. Issue #106 arrived
// with "What happened" and "Expected" empty and one unrelated log line —
// nothing to act on. The required box above the details is checked here,
// with inline copy (never alert()), and the server checks it again.
const BUG_WHAT_MIN = 10;
const BUG_WHAT_HINT = T('settings.own_words_hint', 'A sentence or two in your own words. Diagnostics say what your Mac did, but not what you saw.');
const BUG_WHAT_SHORT = T('settings.please_tell_us_what_went', 'Please tell us what went wrong in a sentence or two ')
  + T('settings.at_least', '(at least ') + BUG_WHAT_MIN + T('settings.characters_e_g_the_render', ' characters), e.g. "The render stopped at ')
  + T('settings.40_and_the_card_says', '40% and the card says helper failed." Without it we can\'t tell what to fix.');
// The person's own text, line breaks kept; any line that starts with "#"
// is escaped so it can't become a heading that ends the section early
// (Codex, 4.19.3).
function bugWhatText() {
  const el = document.getElementById('bugWhat');
  const raw = el ? String(el.value || '').replace(/\r\n?/g, '\n').trim() : '';
  return raw.replace(/^([ \t]*)#/gm, '$1\\#');
}
// Counted with whitespace collapsed, the same way the server counts.
function bugWhatOk() {
  const el = document.getElementById('bugWhat');
  return (el ? String(el.value || '') : '').replace(/\s+/g, ' ').trim().length >= BUG_WHAT_MIN;
}
function bugWhatShow(invalid) {
  const el = document.getElementById('bugWhat');
  const hint = document.getElementById('bugWhatHint');
  const wrap = el && el.closest('.bug-what');
  if (wrap) wrap.classList.toggle('is-invalid', !!invalid);
  if (el) el.setAttribute('aria-invalid', invalid ? 'true' : 'false');
  if (hint) hint.textContent = invalid ? BUG_WHAT_SHORT : BUG_WHAT_HINT;
}
// Clears the warning as soon as the text is long enough; never shows it
// while someone is still typing their first words.
function bugWhatInput() {
  const wrap = document.getElementById('bugWhat')?.closest('.bug-what');
  if (wrap && wrap.classList.contains('is-invalid') && bugWhatOk()) bugWhatShow(false);
}
// Put the box's text under "## What happened" in the issue body: into an
// existing heading if the person kept one, else before "## Expected" /
// "## Logs", else at the end.
function bugComposeBody(body, what) {
  if (!what) return body;
  const head = /^##[ \t]*What happened[ \t]*$/mi;
  const m = head.exec(body);
  if (m) {
    const at = m.index + m[0].length;
    return body.slice(0, at) + '\n\n' + what + '\n' + body.slice(at);
  }
  const sec = '## What happened\n\n' + what + '\n\n';
  for (const re of [/^##[ \t]*Expected/mi, /^##[ \t]*Logs/mi]) {
    const k = body.search(re);
    if (k >= 0) return body.slice(0, k) + sec + body.slice(k);
  }
  return body.replace(/\s*$/, '\n\n') + sec;
}
// "[bug] " alone is no title: use the first line of what happened.
function bugComposeTitle(title, what) {
  const t = (title || '').trim();
  if (t && !/^\[bug\]$/i.test(t)) return t;
  const line = String(what || '').split('\n').map(x => x.replace(/^[\s\\#]+/, '').trim())
    .find(Boolean) || '';
  if (!line) return T('settings.bug_untitled', '[bug] (untitled)');
  const first = line.length > 72 ? line.slice(0, 71).replace(/\s+\S*$/, '') + '…' : line;
  return '[bug] ' + first;
}
// 5.0.40: where a report goes follows ONE server switch (report_links.py,
// BOOT.report_target): 'github', 'gitlab' or 'mail'. GitHub has been
// unreachable since 16 Nov 2026, so the bug button must not open a 404.
function bugTarget() { return (BOOT && BOOT.report_target) || 'github'; }
function bugSubmitLabel() {
  const t = bugTarget();
  if (t === 'mail') return T('settings.email_the_report', 'Email the report');
  if (t === 'gitlab') return T('settings.open_the_report_page', 'Open the report page');
  return T('settings.open_github_issue', 'Open GitHub issue');
}
function bugTargetCopy() {
  const hint = document.getElementById('bugModalHint');
  const x = document.getElementById('bugNoGithubLink');
  const mailBtn = document.getElementById('bugMailBtn');
  const mail = bugTarget() === 'mail';
  if (hint && mail) {
    hint.textContent = T('settings.opens_an_email_diag', 'Opens an email to the Phosphene team with your message. Diagnostics go with it while “Include diagnostics” is ticked.');
  }
  if (x) x.hidden = mail;
  if (mailBtn) mailBtn.hidden = mail;
}
// 29 Nov 2026 (support diagnostics): which part of the Studio the form was opened from, so Support
// knows where the person was. Closed words only (support_diagnostics.SCREENS).
function supportScreen() {
  const settings = document.getElementById('settingsModal');
  if (settings && settings.style.display && settings.style.display !== 'none') return 'settings';
  const wf = (document.body && document.body.dataset && document.body.dataset.workflow) || '';
  const map = {audio: 'audio', editor: 'editor', storyboard: 'storyboard', characters: 'characters',
               train: 'train', image: 'image', music: 'music', video: 'video', oneshot: 'video'};
  return map[wf] || (wf ? 'unknown' : 'video');
}
// The box above Send: "Include diagnostics so we can help faster (recommended)". Ticked every time
// the form opens; unticked, the message goes alone. "See what's sent" shows the exact JSON the
// Studio froze for this form (the same bytes it uploads).
let _bugDiag = null;            // {id, diagnostics} from /panel/support-diagnostics
let _bugKind = 'bug';
let _bugScreen = 'unknown';
function bugDiagOn() {
  const el = document.getElementById('bugDiagCheck');
  return !!(el && el.checked);
}
async function bugDiagLoad() {
  if (_bugDiag) return _bugDiag;
  const r = await fetch('/panel/support-diagnostics?screen=' + encodeURIComponent(_bugScreen));
  if (!r.ok) throw new Error('support-diagnostics: ' + r.status);
  _bugDiag = await r.json();
  return _bugDiag;
}
async function toggleBugDiagView(ev) {
  if (ev && ev.preventDefault) ev.preventDefault();
  const view = document.getElementById('bugDiagView');
  if (!view) return;
  if (!view.hidden) { view.hidden = true; return; }
  view.hidden = false;
  view.textContent = T('settings.loading', 'Loading…');
  try {
    const d = await bugDiagLoad();
    view.textContent = JSON.stringify(d.diagnostics, null, 2);
  } catch (err) {
    view.textContent = T('settings.diag_unavailable', 'Diagnostics could not be read on this Mac. Your message can still be sent.');
  }
}
function bugDiagCheckChanged() {
  const row = document.getElementById('bugDiagRow');
  if (row) row.classList.toggle('is-off', !bugDiagOn());
}
// Short facts for an email reader, from the payload itself (never more than it holds).
function bugDiagEnvLines(d) {
  const x = (d && d.diagnostics) || {};
  const mac = [x.chip, x.ram_gb ? x.ram_gb + ' GB' : ''].filter(Boolean).join(' · ');
  return ['## Environment',
    '- Phosphene: ' + (x.panel_version || x.app_version || 'unknown') + (x.distribution ? ' (' + x.distribution + ')' : ''),
    '- ' + (x.os || 'macOS') + (mac ? ' · ' + mac : '')].join('\n');
}
// Called on every send path with the composed body. Box unticked (or absent): the body unchanged,
// nothing fetched, nothing uploaded. Ticked: the Studio uploads the frozen payload and the email
// carries the code the server answers; a code from Support (S-...) attaches it to that request.
// Offline: the short environment lines only, and the message still goes.
async function bugDiagApply(body) {
  const code = String(document.getElementById('bugCode')?.value || '').trim().toUpperCase();
  if (!bugDiagOn()) return body;
  let d = null;
  try { d = await bugDiagLoad(); } catch (_) { d = null; }
  let line = '';
  try {
    const r = await fetch('/panel/support-diagnostics/send', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({id: d && d.id, screen: _bugScreen, code: /^S-[A-Z2-9]{8}$/.test(code) ? code : ''}),
    });
    const res = await r.json();
    if (res && res.ok && res.code) {
      line = T('settings.diag_code_line', 'Diagnostics code: {code}', {code: res.code});
    }
  } catch (_) { /* offline: the email still goes, with the short lines below */ }
  const env = d ? bugDiagEnvLines(d) : '';
  return [body.replace(/\s*$/, ''), env, line].filter(Boolean).join('\n\n') + '\n';
}
// kind: 'bug' (Report a bug) or 'question' (Contact support). Inside the Mac app both open the
// app's own Support centre on that door, where the same box sits above Send.
async function openBugModal(kind, screen) {
  _bugKind = kind === 'question' ? 'question' : 'bug';
  _bugScreen = screen || supportScreen();
  _bugDiag = null;
  if (window.__phosTopbarCorner) {
    try {
      window.webkit.messageHandlers.phosphene.postMessage(
        {type: 'openSupport', kind: _bugKind, source: _bugKind === 'bug' ? 'bug_button' : 'support', screen: _bugScreen});
      return;
    } catch (_) { /* not the Mac app after all: the Studio form below */ }
  }
  const modal = document.getElementById('bugModal');
  modal.style.display = 'flex';
  modal.dataset.kind = _bugKind;
  const titleEl = document.getElementById('bugTitle');
  const bodyEl = document.getElementById('bugBody');
  const crashRow = document.getElementById('bugCrashRow');
  const crashLabel = document.getElementById('bugCrashLabel');
  const statusEl = document.getElementById('bugStatus');
  const submitBtn = document.getElementById('bugSubmitBtn');
  const head = document.getElementById('bugModalTitle');
  const label = document.getElementById('bugWhatLabel');
  if (label) {
    if (!label.dataset.bugHtml) label.dataset.bugHtml = label.innerHTML;
    if (_bugKind === 'bug') label.innerHTML = label.dataset.bugHtml;
    else {
      label.textContent = T('settings.your_message', 'Your message') + ' ';
      const req = document.createElement('span');
      req.className = 'bug-what-req';
      req.textContent = T('settings.required', 'required');
      label.appendChild(req);
    }
  }
  if (head) head.textContent = _bugKind === 'bug' ? T('settings.report_a_bug', 'Report a bug') : T('settings.contact_support', 'Contact support');
  // Clear stale state in case the user opens twice in a row.
  titleEl.value = _bugKind === 'bug' ? '[bug] ' : '';
  const whatEl = document.getElementById('bugWhat');
  if (whatEl) whatEl.value = '';
  bugWhatShow(false);
  const diagEl = document.getElementById('bugDiagCheck');
  if (diagEl) diagEl.checked = true;                 // on by default, every time
  bugDiagCheckChanged();
  const view = document.getElementById('bugDiagView');
  if (view) { view.hidden = true; view.textContent = ''; }
  const codeEl = document.getElementById('bugCode');
  if (codeEl) codeEl.value = '';
  // The environment and the log no longer sit in this box: they travel as the diagnostics above
  // Send (ticked by default), so unticking really sends the message alone.
  bodyEl.value = _bugKind === 'bug' ? '## What I was doing\n\n\n## Expected\n\n' : '';
  statusEl.textContent = '';
  submitBtn.disabled = false;
  submitBtn.textContent = bugSubmitLabel();
  bugTargetCopy();
  // A finished report rewires this button to "Done — close"; without this
  // the NEXT report's "Open GitHub issue" just closed the dialog.
  submitBtn.onclick = submitBugReport;
  setTimeout(() => document.getElementById('bugWhat')?.focus(), 50);
  try {
    const r = await fetch('/panel/bug-context');
    if (!r.ok) throw new Error('bug-context: ' + r.status);
    _bugCtxCache = await r.json();
  } catch (err) {
    crashRow.style.display = 'none';
    return;
  }
  const c = _bugCtxCache;
  // Crash-report checkbox only when there's something to bundle.
  // SYS-12: default OFF, per report (was pre-ticked). Zipping a crash log
  // into a public GitHub issue should be something the reporter chooses
  // each time, not a box that was already checked when they opened this.
  if ((c.crashCount || 0) > 0) {
    crashRow.style.display = 'flex';
    crashLabel.textContent =
      T('settings.include_latest_crash_reports_zips', 'Include latest crash reports (zips up to 5 of {crashCount} .ips files)', {crashCount: c.crashCount});
    document.getElementById('bugCrashCheck').checked = false;
  } else {
    crashRow.style.display = 'none';
  }
}
function closeBugModal() {
  document.getElementById('bugModal').style.display = 'none';
}
// SYS-40: for anyone without a GitHub account (or more comfortable
// reporting somewhere else in their own language) — copies the exact
// title + description GitHub would have received, already scrubbed
// server-side the same way (see get_panel_bug_context).
async function copyBugDiagnostics() {
  const statusEl = document.getElementById('bugStatus');
  const what = bugWhatText();
  const title = bugComposeTitle(document.getElementById('bugTitle').value, what);
  const body = bugComposeBody(document.getElementById('bugBody').value, what);
  try {
    await navigator.clipboard.writeText(title + '\n\n' + body);
    if (statusEl) statusEl.textContent = T('settings.copied_paste_it_anywhere_a', 'Copied — paste it anywhere (a forum post, a DM, a translated message).');
  } catch (e) {
    if (statusEl) statusEl.textContent = T('settings.could_not_copy_select_the', 'Could not copy — select the text above manually.');
  }
}
// Keep the entire encoded URL below the conservative mail-app limit. Count
// Unicode code points so Chinese and emoji never leave a broken surrogate.
function bugEmailLink(title, body, notice) {
  const prefix = 'mailto:support@phosphene.video?subject=' +
    encodeURIComponent(Array.from(title).slice(0, 80).join('')) + '&body=';
  const full = prefix + encodeURIComponent(body);
  if (full.length <= 1800) return {url: full, cut: false};
  const chars = Array.from(body);
  const suffix = '\n\n' + notice;
  let lo = 0, hi = Math.min(chars.length, 1800);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((prefix + encodeURIComponent(chars.slice(0, mid).join('') + suffix)).length <= 1800) lo = mid;
    else hi = mid - 1;
  }
  return {url: prefix + encodeURIComponent(chars.slice(0, lo).join('') + suffix), cut: true};
}
async function emailBugDiagnostics() {
  const statusEl = document.getElementById('bugStatus');
  if (!bugWhatOk()) {
    bugWhatShow(true);
    document.getElementById('bugWhat')?.focus();
    return;
  }
  const what = bugWhatText();
  const title = bugComposeTitle(document.getElementById('bugTitle').value, what);
  const body = bugComposeBody(document.getElementById('bugBody').value, what);
  try {
    await navigator.clipboard.writeText(title + '\n\n' + body);
  } catch (e) {
    statusEl.textContent = T('settings.could_not_copy_select_the', 'Could not copy — select the text above manually.');
    return;
  }
  const notice = T('settings.email_full_diagnostics_copied', 'The full diagnostics are copied. Paste them into the email.');
  // The diagnostics code goes into the email itself (after the copy, which needs the click's gesture).
  const mail = bugEmailLink(title, typeof bugDiagApply === 'function' ? await bugDiagApply(body) : body, notice);
  statusEl.textContent = mail.cut ? notice :
    T('settings.email_diagnostics_copied', 'Diagnostics copied. Your mail app will open with the report.');
  window.location.href = mail.url;
}
async function submitBugReport() {
  const submitBtn = document.getElementById('bugSubmitBtn');
  const statusEl = document.getElementById('bugStatus');
  if (!bugWhatOk()) {
    // Inline, next to the box, and focus it: no pop-up dialog, nothing sent.
    bugWhatShow(true);
    statusEl.textContent = '';
    document.getElementById('bugWhat')?.focus();
    return;
  }
  const what = bugWhatText();
  const title = bugComposeTitle(document.getElementById('bugTitle').value, what);
  let body = bugComposeBody(document.getElementById('bugBody').value, what);
  const includeCrashEl = document.getElementById('bugCrashCheck');
  const includeCrash = includeCrashEl && document.getElementById('bugCrashRow').style.display !== 'none'
    ? !!includeCrashEl.checked : false;
  submitBtn.disabled = true;
  submitBtn.textContent = T('settings.working', 'Working…');
  statusEl.textContent = T('settings.building_issue', 'Building issue…');
  body = await bugDiagApply(body);
  try {
    const r = await fetch('/panel/bug-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, body, whatHappened: what, includeCrashReports: includeCrash }),
    });
    const data = await r.json();
    if (data && data.field === 'what_happened') {
      // Server backstop agreed the description is missing: same inline copy.
      bugWhatShow(true);
      statusEl.textContent = '';
      submitBtn.disabled = false;
      submitBtn.textContent = bugSubmitLabel();
      document.getElementById('bugWhat')?.focus();
      return;
    }
    if (!r.ok || !data.issueUrl) throw new Error(data.error || ('HTTP ' + r.status));
    // Open the issue in a new tab. noopener for safety.
    window.open(data.issueUrl, '_blank', 'noopener');
    if (data.zipPath) {
      // Try to copy the path to clipboard so the user can paste-find it
      // in Finder, OR drag the file from /tmp directly onto the GitHub
      // issue. Best-effort — clipboard write requires a user gesture
      // context, which a click handler counts as.
      try { await navigator.clipboard.writeText(data.zipPath); } catch (e) { /* ignore */ }
      statusEl.innerHTML =
        (bugTarget() === 'mail'
          ? T('settings.crash_report_bundled_attach', 'Crash report bundled. Attach this file to the email:')
          : 'Crash report bundled. Drag this file into the GitHub issue:') + '<br>' +
        '<code style="font-size:11px">' + data.zipPath + '</code><br>' +
        '<span style="color:var(--success,#3fb950)">(path copied to clipboard)</span>';
      submitBtn.textContent = T('settings.done_close', 'Done — close');
      submitBtn.disabled = false;
      submitBtn.onclick = closeBugModal;
    } else {
      statusEl.textContent = bugTarget() === 'mail'
        ? T('settings.your_report_opened_in_your', 'Your report opened in your mail app.')
        : T('settings.github_issue_opened_in_a', 'GitHub issue opened in a new tab.');
      submitBtn.textContent = T('settings.done_close', 'Done — close');
      submitBtn.disabled = false;
      submitBtn.onclick = closeBugModal;
      // Auto-close after a short delay if the user doesn't click Close.
      setTimeout(() => {
        const m = document.getElementById('bugModal');
        if (m && m.style.display !== 'none') closeBugModal();
      }, 4000);
    }
  } catch (err) {
    statusEl.innerHTML = '<span style="color:var(--danger,#f85149)">Failed: ' + err + '</span>';
    submitBtn.disabled = false;
    submitBtn.textContent = T('settings.try_again', 'Try again');
  }
}

// ====== Settings modal ======
// Single-shot fetch on open (settings change rarely). The modal hydrates
// preset cards from the /settings response so the labels and blurbs
// match the server-side OUTPUT_PRESETS table — no preset content
// duplicated in JS.
globalThis._settingsCache = null;

// Storage. Refreshed on modal OPEN, never on a timer — it walks real
// directories, and the only moment anyone looks at it is when the dialog opens.
async function refreshStorageSection() {
  const sec = document.getElementById('settingsStorageSection');
  const list = document.getElementById('storageList');
  const foot = document.getElementById('storageFoot');
  if (!sec || !list || !foot) return;
  let d;
  try { d = await api('/storage'); } catch (e) { sec.style.display = ''; foot.textContent = T('settings.could_not_read_storage_close', 'Could not read storage. Close Settings and try again.'); return; }
  const rows = d.rows || [];
  sec.style.display = '';
  list.innerHTML = rows.map(r => `
    <li class="kept"><div class="meta">
      <span class="ttl">${escapeHtml(r.name)} (${escapeHtml(r.size)})</span>
      <span class="sub">${escapeHtml((r.paths || []).join(' + '))}</span>
      <span class="sub">${escapeHtml(r.note)}</span>
    </div></li>`).join('');
  if (!rows.length) list.textContent = d.message || 'No model folders found.';
  foot.textContent = d.message || `${d.reclaimable_label} superseded · ${d.free_label} free on this disk`;
  const button = document.getElementById('storageCleanup');
  button.textContent = `Free up ${d.reclaimable_label}`;
  button.disabled = !d.reclaimable;
  // Nothing superseded: no "Free up 0 GB" button (owner, 29 Nov 2026).
  button.hidden = !d.reclaimable;

}

async function cleanupSupersededModels() {
  const button = document.getElementById('storageCleanup');
  const returnFocus = document.activeElement === button;
  button.disabled = true;
  try {
    const d = await api('/storage');
    if (!d.reclaimable) return;
    const folders = d.rows.filter(r => r.superseded_bytes).map(r => r.name).join('\n');
    if (!confirm(T('settings.free_up_remove_superseded_model', 'Free up {reclaimable_label}?\n\nRemove superseded model files in:\n{folders}\n\nThis cannot be undone. Current models, outputs and LoRAs stay on disk.', {reclaimable_label: d.reclaimable_label, folders}))) return;
    const res = await api('/storage/cleanup', 'POST', new URLSearchParams({
      confirmed: 'yes', confirmation: d.confirmation
    }));
    phosToast(`Freed ${res.freed_label}.`, { kind: 'success' });
  } catch (e) {
    phosToast(String((e && e.message) || e), { kind: 'danger', duration: 6000 });
  } finally {
    await refreshStorageSection();
    if (returnFocus && document.activeElement === document.body) {
      (button.disabled ? document.querySelector('#settingsModal button') : button)?.focus();
    }
  }
}

// "Move to another drive…" (Mac app). The move belongs to the app: its Settings window
// (Phosphene > Settings…, Models) copies the models, checks every file and switches over.
// People look for it HERE, in the Studio's Settings and Models screens (13 Nov 2026: a user
// on app 5.0.20 found model folders here and no move option), so both screens carry this row.
//   app 5.0.22+ announces window.__phosNativeCaps = ['modelStorage']: one click opens it.
//   app 5.0.20/5.0.21 (BOOT.app_build >= 50320) has it but no way to open it from here: say where.
//   older apps have no move at all: update the app first (the bridge's checkUpdate, 5.0.4+).
//   Pinokio: nothing (Pinokio keeps models in its own folder).
const MODELS_DRIVE_APP_BUILD = 50320;
function modelsDriveView() {
  if (!isMacApp()) return null;
  const caps = Array.isArray(window.__phosNativeCaps) ? window.__phosNativeCaps : [];
  if (caps.includes('modelStorage')) {
    return { text: T('settings.models_take_the_most_space', 'Models take the most space. You can keep them on an external drive instead of this Mac.'),
             button: T('settings.move_to_another_drive', 'Move to another drive\u2026'), send: 'modelStorage' };
  }
  if ((Number(BOOT.app_build) || 0) >= MODELS_DRIVE_APP_BUILD) {
    return { text: T('settings.to_keep_models_on_an', 'To keep models on an external drive: in the menu bar, choose Phosphene > Settings\u2026 (\u2318,). ')
                 + T('settings.under_models_choose_move_to', 'Under Models, choose Move to another drive\u2026'), button: '', send: '' };
  }
  return { text: T('settings.to_keep_models_on_an_2', 'To keep models on an external drive, update the Phosphene app first. ')
               + T('settings.then_choose_phosphene_settings_in', 'Then choose Phosphene > Settings\u2026 in the menu bar, and Move to another drive\u2026 under Models.'),
           button: T('settings.check_for_updates', 'Check for updates'), send: 'checkUpdate' };
}
function renderModelsDriveRows() {
  const v = modelsDriveView();
  document.querySelectorAll('.models-drive-row').forEach(row => {
    row.hidden = !v;
    row.textContent = '';
    if (!v) return;
    const p = document.createElement('div');
    p.className = 'hint';
    p.textContent = v.text;
    row.appendChild(p);
    if (v.button) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ghost';
      b.textContent = v.button;
      b.addEventListener('click', () => {
        try { window.webkit.messageHandlers.phosphene.postMessage({ type: v.send }); }
        catch (e) { phosToast('Choose Phosphene > Settings\u2026 in the menu bar, then Models.', 'info'); }
      });
      row.appendChild(b);
    }
  });
}

async function openSettingsModal() {
  const modal = document.getElementById('settingsModal');
  modal.style.display = 'flex';
  _settingsCloseArmed = false;
  renderModelsDriveRows();
  refreshOutputsFolder();
  renderSettingsPro();
  renderMacStatsRow();
  document.getElementById('settingsStatus').textContent = '';
  document.getElementById('settingsStatus').className = 'settings-status';
  refreshStorageSection();
  try {
    const r = await fetch('/settings');
    _settingsCache = await r.json();
  } catch (e) {
    document.getElementById('settingsStatus').textContent = T('settings.could_not_load_settings', 'Could not load settings.');
    document.getElementById('settingsStatus').className = 'settings-status err';
    return;
  }
  const cur = _settingsCache.settings;
  const source = document.getElementById('downloadSource');
  source.value = cur.download_source || 'auto';
  source.onchange = async () => {
    source.disabled = true;
    try {
      const body = new URLSearchParams({download_source: source.value});
      const response = await fetch('/settings', {method: 'POST', body});
      if (!response.ok) throw new Error();
      cur.download_source = source.value;
    } catch {
      source.value = cur.download_source || 'auto';
      document.getElementById('settingsStatus').textContent = T('settings.update_choice_not_saved', 'Could not save this choice. Try again.');
    } finally {
      source.disabled = false;
    }
  };
  const presets = _settingsCache.presets;
  try { window._settingsVersionState = await (await fetch('/version')).json(); } catch (e) {}
  renderAutomaticUpdates(cur);
  if (document.getElementById('settingsVersions')?.open) renderEarlierVersions();
  else fetch('/version/rollback').then(r => r.json()).then(renderRolledBackLine).catch(() => {});
  renderNotifyState(cur || {});
  applyAppearance();
  // Render preset cards (Standard, Video production, Web, Custom).
  // Display order matches the typical user journey: most users want
  // Standard, video pros pick Video production, web preview folks pick Web.
  const order = ['standard', 'archival', 'web'];
  const grid = document.getElementById('settingsPresets');
  grid.innerHTML = '';
  for (const key of order) {
    const p = presets[key];
    const active = cur.output_preset === key ? 'active' : '';
    const card = document.createElement('label');
    card.className = `preset-card ${active}`;
    card.dataset.preset = key;
    card.innerHTML = `
      <input type="radio" name="settingsPreset" value="${key}" ${cur.output_preset === key ? 'checked' : ''}>
      <div class="preset-text">
        <div class="preset-label">${escapeHtml(p.label)}</div>
        <div class="preset-blurb">${escapeHtml(p.blurb)}</div>
        <div class="preset-spec">${escapeHtml(settingsFormatWords(p.pix_fmt, p.crf))}</div>
      </div>`;
    card.addEventListener('click', () => selectPreset(key));
    grid.appendChild(card);
  }
  // Custom row.
  const customActive = cur.output_preset === 'custom' ? 'active' : '';
  const custom = document.createElement('label');
  custom.className = `preset-card ${customActive}`;
  custom.dataset.preset = 'custom';
  custom.innerHTML = `
    <input type="radio" name="settingsPreset" value="custom" ${cur.output_preset === 'custom' ? 'checked' : ''}>
    <div class="preset-text">
      <div class="preset-label">${T('settings.custom', 'Custom')}</div>
      <div class="preset-blurb">${T('settings.choose_colour_detail_and_quality', 'Choose colour detail and quality yourself: 10-bit for HDR, a specific delivery format, or a different quality number.')}</div>
      <div class="preset-spec">${escapeHtml(settingsFormatWords(cur.output_pix_fmt, cur.output_crf))}</div>
    </div>`;
  custom.addEventListener('click', () => selectPreset('custom'));
  grid.appendChild(custom);
  // Pre-fill custom inputs with current values
  document.getElementById('settingsPixFmt').value = cur.output_pix_fmt;
  document.getElementById('settingsCrfRange').value = cur.output_crf;
  document.getElementById('settingsCrfNum').value = cur.output_crf;
  document.getElementById('settingsCustomSection').style.display =
    cur.output_preset === 'custom' ? 'block' : 'none';

  const lpSelect = document.getElementById('settingsLivePreview');
  if (lpSelect) {
    lpSelect.value = (cur.live_preview === 'off') ? 'off' : 'on';
  }
  // SYS-28: the select can read "On" while the 22 MB decoder isn't on disk —
  // BOOT.ltx.preview_state names that case (`reason === 'missing_decoder'`)
  // the same way the Now card's preview area already does (preview.js).
  const lpNote = document.getElementById('settingsLivePreviewNote');
  if (lpNote) {
    const ps = ((BOOT.ltx || {}).preview_state) || {};
    if (ps.reason === 'missing_decoder') {
      lpNote.hidden = false;
      lpNote.innerHTML = T('settings.live_preview_needs_a_22', 'Live preview: needs a 22 MB add-on — ') +
        '<a href="#" onclick="closeSettingsModal();openModelsModal();return false;">Get it</a>';
    } else {
      lpNote.hidden = true;
      lpNote.textContent = '';
    }
  }
  // H3 model. Hidden entirely when H3 is not installed — an install that
  // cannot render H3 has no use for a control that only changes how it does.
  const ditRow = document.getElementById('settingsH3DitRow');
  const ditHint = document.getElementById('settingsH3DitHint');
  const ditSelect = document.getElementById('settingsH3Dit');
  if (ditRow && ditSelect) {
    const haveH3 = !!(LAST_STATUS && LAST_STATUS.h3 && LAST_STATUS.h3.available);
    ditRow.hidden = !haveH3;
    if (ditHint) ditHint.hidden = !haveH3;
    const v = String(cur.h3_dit || 'auto').toLowerCase();
    ditSelect.value = ['auto', 'bf16', 'q8'].includes(v) ? v : 'auto';
    // Below the full engine's memory floor "Full" is not a real choice: the
    // master alone loads ~39 GiB and the render dies of Metal memory. The
    // server renders Compact there anyway; the menu says why instead of
    // offering it.
    const fullOpt = ditSelect.querySelector('option[value="bf16"]');
    if (fullOpt) {
      const h3s = (LAST_STATUS && LAST_STATUS.h3) || {};
      const fits = h3s.bf16_fits !== false;
      fullOpt.disabled = !fits;
      fullOpt.textContent = fits
        ? T('settings.full_quality_needs_about_42', 'Full quality: needs about 42 GB of memory')
        : T('settings.full_quality_needs', 'Full quality: needs ') + Math.round(h3s.min_ram_gb || 60) + T('settings.gb_of_memory_more_than', ' GB of memory, more than this Mac has');
      if (h3s.bf16_fits === false && ditSelect.value === 'bf16') ditSelect.value = 'auto';
    }
  }
  renderH3SourceRow();

  renderGroupBaseline();
  renderTokenRows(cur);

  // Spicy mode — render current state. _spicyArmed is the mid-confirm
  // state (clicked once, waiting for the second click). It lives only
  // on the JS side; only ON/OFF gets persisted.
  _spicyArmed = false;
  renderSpicyState(!!cur.spicy_mode);

  // Anonymous usage analytics — badge, hint (shows the actual install id
  // so "you are a random ID" is verifiable, not a claim), and the two
  // maintainer key rows. Same has_X-boolean treatment as the other
  // secrets: the keys never come back from the server.
  renderAnalyticsState(cur);
}

// Token rows. We never receive the actual key from the server (the
// /settings GET returns has_X booleans only), so we display either
// "set" with an empty placeholder input, or "—" with the placeholder.
// Inputs start empty; user pastes when they want to change.
function renderTokenRows(cur) {
  setTokenStatus('civitaiKey', cur.has_civitai_key);
  setTokenStatus('hfToken', cur.has_hf_token);
  // Placeholders reflect the saved state so an empty input doesn't read
  // as "no token here" when there is one. The asterisks make it clear
  // something's persisted; the hint reminds users they paste to replace.
  const civInput = document.getElementById('civitaiKeyInput');
  const hfInput = document.getElementById('hfTokenInput');
  civInput.value = '';
  hfInput.value = '';
  civInput.placeholder = cur.has_civitai_key
    ? T('settings.saved_paste_new_to_replace', '•••••••••• saved — paste new to replace')
    : T('settings.32_char_api_key', '32-char API key');
  hfInput.placeholder = cur.has_hf_token
    ? T('settings.saved_paste_new_to_replace', '•••••••••• saved — paste new to replace')
    : 'hf_…';
  document.getElementById('civitaiKeyClear').style.display = cur.has_civitai_key ? '' : 'none';
  document.getElementById('hfTokenClear').style.display = cur.has_hf_token ? '' : 'none';
}

// ---- "While rendering": the one group that waits for Save -------------------
// Everything else in Settings saves on change. These three controls (live
// preview, H3 model, output format) are deferred because an output-format save
// restarts the render helper. Save/Undo light up only when something differs
// from what is saved; Done/Close/Esc with unsaved changes asks once.
const PIX_FMT_WORDS = {
  yuv420p: T('settings.standard_colour', 'Standard colour'), yuv422p: T('settings.more_colour', 'More colour'), yuv444p: T('settings.full_colour', 'Full colour'),
  yuv420p10le: T('settings.10_bit_colour', '10-bit colour'), yuv422p10le: T('settings.10_bit_more_colour', '10-bit, more colour'), yuv444p10le: T('settings.10_bit_full_colour', '10-bit, full colour'),
};
function settingsFormatWords(pixFmt, crf) {
  const c = Number(crf);
  const q = c === 0 ? 'lossless' : ('quality ' + c);
  return (PIX_FMT_WORDS[pixFmt] || pixFmt) + ' \u00b7 ' + q;
}
let _settingsCloseArmed = false;
function renderGroupValues() {
  const checked = document.querySelector('#settingsPresets input[type="radio"]:checked');
  const preset = checked ? checked.value : 'standard';
  const v = {
    preset,
    live: document.getElementById('settingsLivePreview')?.value || 'on',
    dit: document.getElementById('settingsH3Dit')?.value || 'auto',
  };
  if (preset === 'custom') {
    v.pix = document.getElementById('settingsPixFmt').value;
    v.crf = String(document.getElementById('settingsCrfNum').value);
  }
  return JSON.stringify(v);
}
let _settingsGroupBaseline = '';
function renderGroupBaseline() {
  _settingsGroupBaseline = renderGroupValues();
  const grp = document.getElementById('settingsRenderGroup');
  if (grp && !grp.dataset.wired) {
    grp.dataset.wired = '1';
    grp.addEventListener('change', renderGroupDirty);
  }
  renderGroupDirty();
}
function renderGroupIsDirty() {
  return !!_settingsGroupBaseline && renderGroupValues() !== _settingsGroupBaseline;
}
function renderGroupDirty() {
  const dirty = renderGroupIsDirty();
  const save = document.getElementById('settingsApplyBtn');
  const undo = document.getElementById('settingsUndoBtn');
  if (save) save.disabled = !dirty;
  if (undo) undo.disabled = !dirty;
  const st = document.getElementById('settingsRenderStatus');
  const notSaved = T('settings.not_saved_yet', 'Not saved yet.');
  if (st && dirty) { st.textContent = notSaved; st.className = 'settings-status'; }
  else if (st && st.textContent === notSaved) { st.textContent = ''; }
  if (!dirty) _settingsCloseArmed = false;
}
// Put the group back to what is saved (the old footer Cancel only closed the
// dialog and left these edits in place for the next open).
function undoRenderSettings() {
  const cur = (_settingsCache && _settingsCache.settings) || {};
  selectPreset(cur.output_preset || 'standard');
  document.getElementById('settingsPixFmt').value = cur.output_pix_fmt;
  document.getElementById('settingsCrfRange').value = cur.output_crf;
  document.getElementById('settingsCrfNum').value = cur.output_crf;
  const lp = document.getElementById('settingsLivePreview');
  if (lp) lp.value = (cur.live_preview === 'off') ? 'off' : 'on';
  const dit = document.getElementById('settingsH3Dit');
  if (dit) { const v = String(cur.h3_dit || 'auto').toLowerCase(); dit.value = ['auto', 'bf16', 'q8'].includes(v) ? v : 'auto'; }
  renderGroupDirty();
  const st = document.getElementById('settingsRenderStatus');
  if (st) { st.textContent = T('settings.back_to_your_saved_choices', 'Back to your saved choices.'); st.className = 'settings-status'; }
}

// ---- Pro, inside Settings -----------------------------------------------------
// Pinokio: the Studio's own Pro dialog takes the licence key (openProModal).
// Mac app: the licence lives in the app; the button opens the app's Pro sheet
// (native cap "pro", app 5.0.23+), else says where it is in the menu bar.
async function renderSettingsPro() {
  const badge = document.getElementById('settingsProBadge');
  const text = document.getElementById('settingsProText');
  const btn = document.getElementById('settingsProBtn');
  if (!badge || !text || !btn) return;
  let st = null;
  try { const r = await fetch('/pro/status', { cache: 'no-store' }); if (r.ok) st = await r.json(); } catch (_) { st = null; }
  if (!st && badge.textContent) return;      // no answer: what is there stays
  const on = !!(st && st.active), wait = !!(st && st.renewing);       // wait: a member whose pass ran out offline
  badge.textContent = on || wait ? 'ON' : 'FREE';
  badge.className = 'spicy-state' + (on ? ' on' : '');
  const caps = Array.isArray(window.__phosNativeCaps) ? window.__phosNativeCaps : [];
  if (isMacApp()) {
    text.textContent = on ? T('settings.pro_is_on_for_this', 'Pro is on for this Mac.') : T('settings.free_pro_adds_faster_renders', 'Free. Pro adds faster renders and more.');
    btn.textContent = on ? T('settings.manage_licence', 'Manage licence\u2026') : T('settings.get_pro_or_enter_a', 'Get Pro or enter a licence key\u2026');
    btn.hidden = !caps.includes('pro');
    if (!caps.includes('pro')) text.textContent += ' Licence: Phosphene > Phosphene Pro\u2026 in the menu bar.';
  } else {
    text.textContent = on ? T('settings.pro_is_on_for_this', 'Pro is on for this Mac.') : T('settings.free_paste_the_licence_key', 'Free. Paste the licence key from your purchase email to turn Pro on.');
    btn.textContent = on ? T('settings.manage_licence_2', 'Manage licence') : T('settings.enter_licence_key', 'Enter licence key');
    btn.hidden = false;
  }
  if (wait) {
    text.textContent = proRenewSay();
    btn.textContent = isMacApp() ? T('settings.manage_licence', 'Manage licence\u2026') : T('settings.manage_licence_2', 'Manage licence');
  }
}
const proRenewSay = () => T('proDoor.expired', 'Connect to the internet for a moment so Phosphene can renew your Pro pass. Your work is safe.');
function settingsProOpen(btn) {
  if (isMacApp()) {
    try {
      window.webkit.messageHandlers.phosphene.postMessage({ type: 'openPro', source: 'settings', door: 'settings' });
      proUiEvent({ where: 'settings', action: 'open' });
      return;
    }
    catch (_) { phosToast('Choose Phosphene > Phosphene Pro\u2026 in the menu bar.', 'info'); return; }
  }
  openProModal(btn, 'settings', null, 'settings');
}

// ---- Mac app: one analytics switch ---------------------------------------------
// The app's own switch (Phosphene > Settings…, Privacy) governs the app and this
// Studio, so the Studio's section is hidden there (data-hide-mac-app) and this
// row points to it. "modelStorage" is the 5.0.22 message that opens the app's
// Settings window; the row only shows when the app can do that.
function renderMacStatsRow() {
  const row = document.getElementById('settingsMacStatsSection');
  if (!row) return;
  row.hidden = !isMacApp();
  const caps = Array.isArray(window.__phosNativeCaps) ? window.__phosNativeCaps : [];
  const btn = document.getElementById('settingsMacStatsBtn');
  if (btn) btn.hidden = !caps.includes('modelStorage');
}
function openMacAppSettings() {
  try { window.webkit.messageHandlers.phosphene.postMessage({ type: 'modelStorage' }); }
  catch (_) { phosToast('Choose Phosphene > Settings\u2026 in the menu bar.', 'info'); }
}

// ---- Appearance ------------------------------------------------------------
// A browser preference, not a panel setting: two people can look at the same
// panel in two rooms. `system` re-applies live when the Mac switches.
const _APPEARANCE_LIGHT_MQ = '(prefers-color-scheme: light)';
function _appearanceIsDark(mode) {
  return mode === 'dark' || (mode === 'system' && !(window.matchMedia && window.matchMedia(_APPEARANCE_LIGHT_MQ).matches));
}
function appearanceGet() {
  try { const v = localStorage.getItem('phos_appearance'); return (v === 'light' || v === 'system') ? v : 'dark'; }
  catch (e) { return 'dark'; }
}
function applyAppearance(mode) {
  const m = mode || appearanceGet();
  let dark = _appearanceIsDark(m);
  // Fixed-tone built-in themes (e.g. Paper) and custom themes own their light/dark
  // polarity on boot/settings-open so reloading never clashes with data-theme.
  if (!mode && typeof themeTone === 'function') {
    const tone = themeTone();
    if (tone === 'light') dark = false;
    else if (tone === 'dark') dark = true;
  }
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  // The server stamps this on <html> for the NEXT load so a light palette is
  // painted first, not switched to after the modules run (cookie, one year).
  try { document.cookie = 'phos_theme=' + (dark ? 'dark' : 'light') + ';path=/;max-age=31536000;samesite=lax'; } catch (e) {}
  document.querySelectorAll('#appearanceGroup .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.appearance === m));
  if (typeof applyTheme === 'function') applyTheme(null, { syncAppearance: false });
}
function setAppearance(mode) {
  try { localStorage.setItem('phos_appearance', mode); } catch (e) {}
  if (typeof themeCoordinateAppearance === 'function') {
    themeCoordinateAppearance(mode, _appearanceIsDark(mode));
  }
  applyAppearance(mode);
}
try {
  if (window.matchMedia) {
    const mq = window.matchMedia(_APPEARANCE_LIGHT_MQ);
    mq.addEventListener('change', () => {
      if (appearanceGet() === 'system') {
        if (typeof themeCoordinateAppearance === 'function') {
          themeCoordinateAppearance('system', !mq.matches);
        }
        applyAppearance('system');
      }
    });
  }
} catch (e) {}

// ---- Completion alerts -----------------------------------------------------
// One switch, and one ask. The chime needs nothing; the browser notification
// needs the person to allow it once, and the button says which state that is
// in rather than asking on every render.
function renderNotifyState(cur) {
  const on = cur.notify_done !== false;
  const badge = document.getElementById('notifyStateBadge');
  const btn = document.getElementById('notifyToggleBtn');
  const ask = document.getElementById('notifyAllowBtn');
  const hint = document.getElementById('notifyHint');
  if (badge) { badge.textContent = on ? 'ON' : 'OFF'; badge.className = 'spicy-state' + (on ? ' on' : ''); }
  if (btn) btn.textContent = on ? T('settings.turn_off', 'Turn off') : T('settings.turn_on', 'Turn on');
  const perm = (typeof window.Notification !== 'undefined') ? window.Notification.permission : 'unsupported';
  if (ask) {
    ask.hidden = !on || perm !== 'default';
  }
  if (hint) {
    hint.textContent = !on ? T('settings.no_chime_no_browser_alert', 'No chime, no browser alert.')
      : perm === 'granted' ? T('settings.a_chime_in_this_tab', 'A chime in this tab, and a browser alert when the tab is in the background')
          + (cur.push_available ? T('settings.and_once_you_turn_it', ' — and, once you turn it on below, even with the tab closed.') : T('settings.closed_tab_alerts_need_an', '. Closed-tab alerts need an Update on this install.'))
      : perm === 'denied' ? T('settings.a_chime_in_this_tab_2', 'A chime in this tab. Browser alerts are blocked for this site in the browser\'s own settings.')
      : perm === 'unsupported' ? T('settings.a_chime_in_this_tab_3', 'A chime in this tab.')
      : T('settings.a_chime_in_this_tab_4', 'A chime in this tab. Allow browser alerts to be told when the tab is in the background')
          + (cur.push_available ? T('settings.or_even_when_it_is', ', or even when it is closed.') : '.');
    hint.textContent = T('settings.saves_right_away', 'Saves right away. ') + hint.textContent;
  }
  // PUSH, for a closed tab. Offered when the install can sign pushes and the
  // browser can hold a subscription; the button says which state it is in.
  const pb = document.getElementById('notifyPushBtn');
  const pt = document.getElementById('notifyPushTestBtn');
  const canPush = on && cur.push_available && ('serviceWorker' in navigator) && ('PushManager' in window) && perm !== 'denied';
  if (pb) {
    pb.hidden = !canPush;
    if (canPush) {
      pushSubscription().then(s => {
        pb.textContent = s ? T('settings.stop_closed_tab_alerts_in', 'Stop closed-tab alerts in this browser') : T('settings.alert_me_here_even_when', 'Alert me here even when the tab is closed');
        if (pt) pt.hidden = !s;
      }).catch(() => {});
    } else if (pt) pt.hidden = true;
  }
}
async function toggleNotify() {
  const cur = (_settingsCache && _settingsCache.settings) || {};
  const target = !(cur.notify_done !== false);
  const fd = new URLSearchParams();
  fd.set('notify_done', target ? '1' : '0');
  try {
    const r = await fetch('/settings', { method: 'POST', body: fd });
    const j = await r.json();
    if (j.settings) _settingsCache.settings = j.settings;
    else if (_settingsCache && _settingsCache.settings) _settingsCache.settings.notify_done = target;
  } catch (e) {}
  if (target && typeof playDoneChime === 'function') playDoneChime(false);
  renderNotifyState((_settingsCache && _settingsCache.settings) || {});
  if (typeof phosToast === 'function') phosToast(target ? T('settings.render_finished_alerts_on_saved', 'Render-finished alerts on. Saved.') : T('settings.render_finished_alerts_off_saved', 'Render-finished alerts off. Saved.'), { duration: 2500 });
}
// ---- Push: the alert that reaches a closed tab ---------------------------
// The browser keeps a subscription for this origin; the panel signs pushes
// with its own key. `pushToggle` subscribes or unsubscribes THIS browser.
function _pushKeyBytes(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = window.atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function pushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}
async function pushToggle() {
  try {
    const have = await pushSubscription();
    if (have) {
      const fd = new URLSearchParams(); fd.set('endpoint', have.endpoint);
      await fetch('/push/unsubscribe', { method: 'POST', body: fd });
      await have.unsubscribe();
      if (typeof phosToast === 'function') phosToast(T('settings.this_browser_will_no_longer', 'This browser will no longer be alerted when closed.'), { duration: 3000 });
    } else {
      const k = await (await fetch('/push/key')).json();
      if (!k.ok) { if (typeof phosToast === 'function') phosToast(T('settings.closed_tab_alerts_are_not', 'Closed-tab alerts are not available on this install yet — run Update.'), { kind: 'danger' }); return; }
      if (typeof window.Notification !== 'undefined' && window.Notification.permission !== 'granted') {
        const p = await window.Notification.requestPermission();
        if (p !== 'granted') { if (typeof phosToast === 'function') phosToast(T('settings.the_browser_did_not_allow', 'The browser did not allow notifications.'), {}); return; }
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true,
                                                    applicationServerKey: _pushKeyBytes(k.public_key) });
      const fd = new URLSearchParams(); fd.set('subscription', JSON.stringify(sub));
      const r = await (await fetch('/push/subscribe', { method: 'POST', body: fd })).json();
      if (typeof phosToast === 'function') phosToast(r.ok ? T('settings.done_this_browser_will_be', 'Done — this browser will be alerted even when the tab is closed.') : (r.error || 'Could not turn it on.'), { duration: 4000 });
    }
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('settings.closed_tab_alerts_could_not', 'Closed-tab alerts could not be set up in this browser: ') + (e && e.message ? e.message : e), { kind: 'danger', duration: 6000 });
  }
  renderNotifyState((_settingsCache && _settingsCache.settings) || {});
}
async function pushTest() {
  try {
    const r = await (await fetch('/push/test', { method: 'POST' })).json();
    if (typeof phosToast === 'function') phosToast(r.ok ? (T('settings.sent_to', 'Sent to ') + r.sent + (r.sent === 1 ? ' browser.' : ' browsers.')) : (r.error || 'Nothing sent.'), { duration: 4000 });
  } catch (e) {}
}

async function askNotifyPermission() {
  try {
    if (typeof window.Notification !== 'undefined') await window.Notification.requestPermission();
  } catch (e) {}
  renderNotifyState((_settingsCache && _settingsCache.settings) || {});
}

// ---- Anonymous usage analytics ---------------------------------------------
// Single-click both ways: turning it OFF must be at least as easy as
// leaving it ON, which is the whole justification for defaulting to ON.
// No confirm dance here (unlike Spicy mode) — nothing irreversible happens.
function renderAnalyticsState(cur) {
  const on = cur.analytics_enabled !== false;
  const badge = document.getElementById('analyticsStateBadge');
  const btn = document.getElementById('analyticsToggleBtn');
  const hint = document.getElementById('analyticsHint');
  if (badge) {
    badge.textContent = on ? 'ON' : 'OFF';
    badge.className = 'spicy-state' + (on ? ' on' : '');
  }
  if (btn) btn.textContent = on ? T('settings.turn_off', 'Turn off') : T('settings.turn_on', 'Turn on');
  if (hint) {
    if (!on) {
      hint.textContent = T('settings.off_nothing_is_sent_and', 'Off — nothing is sent, and nothing is written to ')
        + T('settings.the_local_usage_log_either', 'the local usage log either.');
    } else if (!cur.has_analytics_key) {
      hint.innerHTML = T('settings.on_but_no_project_key_2', 'On, but no project key is configured — Phosphene is ')
        + 'sending <b>nothing</b> over the network. Events are only written to '
        + T('settings.the_local_log', 'the local log.');
    } else {
      hint.textContent = T('settings.your_anonymous_id', 'Your anonymous ID: ') + (cur.analytics_install_id || '(not yet generated)');
    }
  }
  setTokenStatus('analyticsKey', !!cur.has_analytics_key);
  setTokenStatus('analyticsQueryKey', !!cur.has_analytics_query_key);
  const k1 = document.getElementById('analyticsKeyInput');
  const k2 = document.getElementById('analyticsQueryKeyInput');
  if (k1) { k1.value = ''; k1.placeholder = cur.has_analytics_key ? T('settings.saved_paste_new_to_replace', '•••••••••• saved — paste new to replace') : 'phc_…'; }
  if (k2) { k2.value = ''; k2.placeholder = cur.has_analytics_query_key ? T('settings.saved_paste_new_to_replace', '•••••••••• saved — paste new to replace') : 'phx_…'; }
  const c1 = document.getElementById('analyticsKeyClear');
  const c2 = document.getElementById('analyticsQueryKeyClear');
  if (c1) c1.style.display = cur.has_analytics_key ? '' : 'none';
  if (c2) c2.style.display = cur.has_analytics_query_key ? '' : 'none';
}

async function toggleAnalytics() {
  const cur = (_settingsCache && _settingsCache.settings) || {};
  const target = !(cur.analytics_enabled !== false);
  const status = document.getElementById('settingsStatus');
  try {
    const fd = new URLSearchParams();
    fd.set('analytics_enabled', target ? 'true' : 'false');
    const r = await fetch('/settings', { method: 'POST', body: fd });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    if (j.settings) _settingsCache.settings = j.settings;
    else if (_settingsCache && _settingsCache.settings) {
      _settingsCache.settings.analytics_enabled = target;
    }
    renderAnalyticsState(_settingsCache.settings || {});
    if (status) {
      status.textContent = target
        ? T('settings.usage_stats_on_saved', 'Usage stats on. Saved.')
        : T('settings.usage_stats_off_saved_nothing', 'Usage stats off. Saved: nothing will be sent or logged.');
      status.className = 'settings-status ok';
    }
  } catch (e) {
    if (status) {
      status.textContent = T('settings.could_not_change_analytics', 'Could not change analytics: ') + (e.message || e);
      status.className = 'settings-status err';
    }
  }
}

async function _persistAnalyticsKey(field, value) {
  const status = document.getElementById('settingsStatus');
  try {
    const fd = new URLSearchParams();
    fd.set(field, value);
    const r = await fetch('/settings', { method: 'POST', body: fd });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    if (j.settings) _settingsCache.settings = j.settings;
    renderAnalyticsState(_settingsCache.settings || {});
    if (status) {
      status.textContent = value ? T('settings.key_saved', 'Key saved.') : T('settings.key_cleared', 'Key cleared.');
      status.className = 'settings-status ok';
    }
  } catch (e) {
    if (status) {
      status.textContent = T('settings.could_not_save_key', 'Could not save key: ') + (e.message || e);
      status.className = 'settings-status err';
    }
  }
}

function saveAnalyticsKey(field) {
  const id = field === 'analytics_query_key' ? 'analyticsQueryKeyInput' : 'analyticsKeyInput';
  const el = document.getElementById(id);
  const val = (el && el.value || '').trim();
  if (!val) return;
  _persistAnalyticsKey(field, val);
}

function clearAnalyticsKey(field) {
  _persistAnalyticsKey(field, '');
}



let _spicyArmed = false;

function renderSpicyState(isOn) {
  const badge = document.getElementById('spicyStateBadge');
  const btn = document.getElementById('spicyToggleBtn');
  const hint = document.getElementById('spicyHint');
  if (!badge || !btn || !hint) return;      // not served in the Mac app
  badge.classList.remove('on', 'armed');
  if (_spicyArmed) {
    badge.textContent = 'ARMED';
    badge.classList.add('armed');
    btn.textContent = T('settings.click_again_to_confirm', 'Click again to confirm');
    btn.classList.remove('ghost-btn');
    btn.classList.add('primary-btn');
    hint.style.display = '';
    hint.textContent = T('settings.confirms_turning_spicy_mode_on', 'Confirms turning Spicy mode ON. NSFW LoRAs will be available in the CivitAI browser. Cancel by closing the modal.');
  } else if (isOn) {
    badge.textContent = 'ON';
    badge.classList.add('on');
    btn.textContent = T('settings.disable', 'Disable');
    btn.classList.remove('primary-btn');
    btn.classList.add('ghost-btn');
    hint.style.display = '';
    hint.textContent = T('settings.spicy_mode_is_on_nsfw', 'Spicy mode is ON. NSFW LoRAs are visible in the CivitAI browser when you tick "Show NSFW".');
  } else {
    badge.textContent = 'OFF';
    btn.textContent = T('settings.enable_spicy_mode', 'Enable Spicy mode');
    btn.classList.remove('primary-btn');
    btn.classList.add('ghost-btn');
    hint.style.display = 'none';
    hint.textContent = '';
  }
}

async function toggleSpicyMode() {
  // Two-click confirm to turn ON, single-click to turn OFF.
  // Easy to disable, deliberate to enable — matches the user spec
  // ("don't want people to turn it on by mistake, or kids").
  const cur = (_settingsCache && _settingsCache.settings) || {};
  const isOn = !!cur.spicy_mode;
  if (isOn) {
    // Single-click off, no confirm.
    await _persistSpicyMode(false);
    return;
  }
  if (!_spicyArmed) {
    _spicyArmed = true;
    renderSpicyState(false);
    // Auto-disarm after 6 s if the user doesn't confirm — prevents
    // the "click again" state lingering across an unrelated tab return.
    setTimeout(() => {
      if (_spicyArmed) {
        _spicyArmed = false;
        renderSpicyState(!!(_settingsCache?.settings?.spicy_mode));
      }
    }, 6000);
    return;
  }
  // Second click — actually persist.
  _spicyArmed = false;
  await _persistSpicyMode(true);
}

async function _persistSpicyMode(target) {
  const status = document.getElementById('settingsStatus');
  try {
    const fd = new URLSearchParams();
    fd.set('spicy_mode', target ? 'true' : 'false');
    const r = await fetch('/settings', { method: 'POST', body: fd });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    // Use the value acknowledged by the server as the shared UI source of
    // truth. This prevents the Settings panel and render form from briefly
    // disagreeing if validation/coercion changes server-side.
    if (!_settingsCache) _settingsCache = {};
    _settingsCache.settings = (j && j.settings) || Object.assign(
      {}, _settingsCache.settings || {}, { spicy_mode: !!target }
    );
    renderSpicyState(spicyModeEnabled());
    if (status) {
      status.textContent = target ? T('settings.spicy_mode_on_nsfw_loras', 'Spicy mode ON · NSFW LoRAs unlocked') : T('settings.spicy_mode_off_nsfw_loras', 'Spicy mode OFF · NSFW LoRAs hidden');
      status.className = 'settings-status ok';
    }
    // Refresh the CivitAI panel so the "Show NSFW" toggle appears /
    // disappears immediately without a full page reload.
    if (typeof renderSpicyAccess === 'function') renderSpicyAccess();
  } catch (e) {
    if (status) {
      status.textContent = T('settings.could_not_change_spicy_mode', 'Could not change Spicy mode: ') + (e.message || e);
      status.className = 'settings-status err';
    }
  }
}

function setTokenStatus(prefix, isSet, dirty) {
  const el = document.getElementById(prefix + 'Status');
  if (!el) return;
  el.classList.remove('set', 'dirty');
  if (dirty) {
    el.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-pencil-simple"/></svg>unsaved';
    el.classList.add('dirty');
  } else if (isSet) {
    el.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-check-bold"/></svg>saved';
    el.classList.add('set');
  } else {
    el.textContent = T('settings.not_set', 'not set');
  }
}

function onTokenInput(which) {
  const prefix = which === 'civitai' ? 'civitaiKey' : 'hfToken';
  const inp = document.getElementById(prefix + 'Input');
  setTokenStatus(prefix, false, !!inp.value);
}

function toggleTokenVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.textContent = T('settings.hide', 'Hide');
  } else {
    inp.type = 'password';
    btn.textContent = T('settings.show', 'Show');
  }
}

// Save-then-test in one click. The /civitai/test and /hf/test endpoints
// use the saved key, not the current input field. Pre-Y1.023 the user
// had to: paste → click Apply → click Test. That left a footgun: users
// pasted, clicked Test, saw it fail (because nothing was saved yet),
// closed the modal thinking the panel was broken. The token never
// landed in panel_settings.json, gated downloads kept failing.
//
// Now Test does Save first when the input has a value, so a single
// click works. If the save fails (validator rejects malformed token),
// we surface the error inline next to the field instead of just at
// the bottom of the modal.
async function testToken(which) {
  const path = which === 'civitai' ? '/civitai/test' : '/hf/test';
  const resultId = which === 'civitai' ? 'civitaiTestResult' : 'hfTestResult';
  const inputId = which === 'civitai' ? 'civitaiKeyInput' : 'hfTokenInput';
  const fieldName = which === 'civitai' ? 'civitai_api_key' : 'hf_token';
  const statusPrefix = which === 'civitai' ? 'civitaiKey' : 'hfToken';
  const clearBtnId = which === 'civitai' ? 'civitaiKeyClear' : 'hfTokenClear';
  const result = document.getElementById(resultId);
  if (!result) return;
  result.textContent = T('settings.testing', 'Testing…');
  result.style.color = 'var(--muted)';

  // If the input has content, save it first. Empty input means "test
  // the already-saved token" — the legitimate use after the panel is
  // configured.
  const inputEl = document.getElementById(inputId);
  const inputValue = inputEl ? inputEl.value.trim() : '';
  if (inputValue) {
    try {
      const fd = new URLSearchParams();
      fd.set(fieldName, inputValue);
      const saveResp = await fetch('/settings', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: fd,
      });
      const saveData = await saveResp.json();
      if (!saveResp.ok || saveData.error) {
        result.innerHTML = `<svg class="ph" aria-hidden="true" style="color:var(--danger,#f85149);margin-right:4px;vertical-align:-2px"><use href="#ph-x-circle-fill"/></svg>${escapeHtml(saveData.error || `HTTP ${saveResp.status}`)}`;
        return;
      }
      // Save succeeded — reflect the persisted state in the UI.
      inputEl.value = '';
      _settingsCache = { ...(_settingsCache || {}), settings: saveData.settings };
      setTokenStatus(statusPrefix, true);
      const clearBtn = document.getElementById(clearBtnId);
      if (clearBtn) clearBtn.style.display = '';
    } catch (e) {
      result.innerHTML = `<svg class="ph" aria-hidden="true" style="color:var(--danger,#f85149);margin-right:4px;vertical-align:-2px"><use href="#ph-x-circle-fill"/></svg>Save failed: ${escapeHtml(e.message || String(e))}`;
      return;
    }
  }

  // Now hit the test endpoint, which reads the freshly-saved token.
  try {
    const r = await fetch(path);
    const data = await r.json();
    if (data.ok) {
      result.innerHTML = `<svg class="ph" aria-hidden="true" style="color:var(--success,#3fb950);margin-right:4px;vertical-align:-2px"><use href="#ph-check-bold"/></svg>${escapeHtml(data.message)}`;
    } else {
      result.innerHTML = `<svg class="ph" aria-hidden="true" style="color:var(--danger,#f85149);margin-right:4px;vertical-align:-2px"><use href="#ph-x-circle-fill"/></svg>${escapeHtml(data.error)}`;
    }
  } catch (e) {
    result.innerHTML = `<svg class="ph" aria-hidden="true" style="color:var(--danger,#f85149);margin-right:4px;vertical-align:-2px"><use href="#ph-x-circle-fill"/></svg>Network error: ${escapeHtml(e.message || String(e))}`;
  }
}

async function clearToken(which) {
  const fd = new FormData();
  if (which === 'civitai') fd.set('civitai_api_key', '');
  if (which === 'hf')      fd.set('hf_token', '');
  try {
    // urlencoded body — see applySettings for why.
    const r = await fetch('/settings', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams(fd),
    });
    const data = await r.json();
    const hint = document.getElementById(which === 'civitai' ? 'civitaiTestResult' : 'hfTestResult');
    if (!r.ok || data.error) {
      if (hint) hint.textContent = T('settings.could_not_remove_the_key', 'Could not remove the key: ') + (data.error || `HTTP ${r.status}`);
      return;
    }
    // Flip only the token rows back to "not set": reopening the whole dialog
    // would also throw away unsaved "While rendering" changes.
    if (data.settings) {
      _settingsCache = { ...(_settingsCache || {}), settings: data.settings };
      renderTokenRows(data.settings);
    } else {
      openSettingsModal();
    }
  } catch (e) {
    const hint = document.getElementById(which === 'civitai' ? 'civitaiTestResult' : 'hfTestResult');
    if (hint) hint.textContent = T('settings.could_not_reach_phosphene', 'Could not reach Phosphene: ') + (e.message || e);
  }
}

// Done, Close, a click outside and Esc all land here. Unsaved "While
// rendering" changes are never dropped silently: the first try says so and
// the second closes without them (the next open reads the saved values).
function closeSettingsModal() {
  if (renderGroupIsDirty() && !_settingsCloseArmed) {
    _settingsCloseArmed = true;
    const st = document.getElementById('settingsStatus');
    if (st) {
      st.textContent = T('settings.your_rendering_changes_are_not', 'Your rendering changes are not saved. Click Save, or Done again to close without them.');
      st.className = 'settings-status err';
    }
    document.getElementById('settingsRenderGroup')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  _settingsCloseArmed = false;
  document.getElementById('settingsModal').style.display = 'none';
}

function selectPreset(key) {
  document.querySelectorAll('#settingsPresets .preset-card').forEach(c => {
    c.classList.toggle('active', c.dataset.preset === key);
    const r = c.querySelector('input[type="radio"]');
    if (r) r.checked = (c.dataset.preset === key);
  });
  document.getElementById('settingsCustomSection').style.display =
    key === 'custom' ? 'block' : 'none';
  renderGroupDirty();
}

async function applySettings() {
  const status = document.getElementById('settingsRenderStatus');
  const btn = document.getElementById('settingsApplyBtn');
  status.textContent = T('settings.saving', 'Saving…');
  status.className = 'settings-status';
  btn.disabled = true;
  // Read which preset is selected. Custom path also sends pix_fmt + crf.
  const checked = document.querySelector('#settingsPresets input[type="radio"]:checked');
  const preset = checked ? checked.value : 'standard';
  const fd = new FormData();
  fd.set('output_preset', preset);
  if (preset === 'custom') {
    fd.set('output_pix_fmt', document.getElementById('settingsPixFmt').value);
    fd.set('output_crf', document.getElementById('settingsCrfNum').value);
  }
  fd.set('live_preview', document.getElementById('settingsLivePreview')?.value || 'on');
  const _dit = document.getElementById('settingsH3Dit')?.value;
  if (_dit) fd.set('h3_dit', _dit);
  // Keys are not part of this Save: each key row saves with its own
  // "Save & test" button (the hint says so).
  try {
    // Convert FormData → URLSearchParams so the body is sent as
    // x-www-form-urlencoded — the panel's parse_qs only understands
    // that wire format, NOT the multipart/form-data fetch sends by
    // default with FormData. This bug silently turned every settings
    // save into a no-op (server saw empty payload) until caught.
    const r = await fetch('/settings', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams(fd),
    });
    const data = await r.json();
    if (!r.ok || data.error) {
      status.textContent = data.error || `HTTP ${r.status}`;
      status.className = 'settings-status err';
      btn.disabled = false;
      return;
    }
    // Refresh cache so a re-open shows the new values without a stale flash.
    _settingsCache = { ...(_settingsCache || {}), settings: data.settings };
    renderGroupBaseline();
    status.textContent = data.helper_restarted
      ? T('settings.saved_next_render_uses_it', 'Saved. Your next render uses it.')
      : T('settings.saved', 'Saved.');
    status.className = 'settings-status ok';
    const top = document.getElementById('settingsStatus');
    if (top && top.className.includes('err')) { top.textContent = ''; top.className = 'settings-status'; }
  } catch (e) {
    status.textContent = T('settings.network_error', 'Network error: ') + (e.message || e);
    status.className = 'settings-status err';
    btn.disabled = false;
  }
}

// ====== HDR toggle pill (header pill behavior, same as No-music) ======
(function () {
  const pill = document.getElementById('hdrPill');
  const cb = document.getElementById('hdr');
  if (!pill || !cb) return;
  const sync = () => pill.classList.toggle('on', cb.checked);
  cb.addEventListener('change', sync);
  pill.addEventListener('click', () => setTimeout(sync, 0));
  sync();
})();

// ====== No-voice toggle pill (mirrors HDR / No-music sync pattern) ======
// 2026-05-21 — Mr Bizarro: "No voice button is not clickable for some
// reason." Root cause: the pill never had a sync IIFE like hdrPill /
// noMusicPill / civitaiNsfwPill. Clicking the <label> toggled the inner
// checkbox (standard HTML label-input pairing), but nothing flipped the
// .on class so the pill never lit up. From the user's perspective it
// read as "click doesn't do anything." This IIFE makes it visually
// reactive — same shape as the HDR pill wiring above.
(function () {
  const pill = document.getElementById('noVoicePill');
  const cb = document.getElementById('noVoice');
  if (!pill || !cb) return;
  const sync = () => pill.classList.toggle('on', cb.checked);
  cb.addEventListener('change', sync);
  pill.addEventListener('click', () => setTimeout(sync, 0));
  sync();
})();

// HDR pill tooltip annotator (2026-05-21).
// Earlier version (1ea5f1d) hard-disabled this pill in Character mode
// because the docs say HDR-IC requires the distilled checkpoint. Mr
// Bizarro pushed back — he should be allowed to try the combo and
// judge the quality himself. Lifted the hard block; this helper now
// just annotates the tooltip so the user knows when they're entering
// experimental territory.
function _applyHdrPillAvailability() {
  const pill = document.getElementById('hdrPill');
  const cb = document.getElementById('hdr');
  if (!pill || !cb) return;
  const charInp = document.getElementById('characterIdInput');
  const charId = charInp ? (charInp.value || '').trim() : '';
  const inChar = (typeof currentMode !== 'undefined' && currentMode === 'character') || !!charId;
  // Always clickable now.
  pill.classList.remove('disabled');
  pill.style.opacity = '';
  pill.style.pointerEvents = '';
  if (inChar) {
    pill.title = T('settings.hdr_character_is_experimental_the', 'HDR + character is experimental. The HDR IC-LoRA runs on ')
               + 'the distilled Q4 base; your character LoRA was trained against '
               + T('settings.q8_dev_mechanically_both_stack', 'Q8 dev. Mechanically both stack on the pipeline, but character ')
               + T('settings.fidelity_may_be_weaker_than', 'fidelity may be weaker than a non-HDR render. Try it and judge ')
               + T('settings.the_output_that_s_the', 'the output — that\'s the only way to know.');
  } else {
    pill.title = T('settings.hdr_via_the_official_lightricks', 'HDR via the official Lightricks LTX-2.3-22b IC-LoRA-HDR. ')
               + T('settings.auto_routes_to_the_distilled', 'Auto-routes to the distilled Q4 path (required by the IC-LoRA pipeline). ')
               + T('settings.first_hdr_job_downloads_the', 'First HDR job downloads the LoRA weights from Hugging Face (~330 MB, ')
               + T('settings.gated_needs_an_hf_token', 'gated — needs an HF token in Settings). Output is standard MP4 plus ')
               + T('settings.a_companion_hdr_npz_tensor', 'a companion .hdr.npz tensor (float32 scene-linear) for any pro tool ')
               + T('settings.that_wants_the_raw_hdr', 'that wants the raw HDR.');
  }
}
// Expose globally so setMode + character chip selection can call it.
window._applyHdrPillAvailability = _applyHdrPillAvailability;
// Run once at boot so the initial state (character_id might be set
// from localStorage / load-params) gets reflected immediately.
document.addEventListener('DOMContentLoaded', _applyHdrPillAvailability);
_applyHdrPillAvailability();

// ====== CivitAI NSFW toggle pill (mirrors HDR toggle UX) ======
(function () {
  const pill = document.getElementById('civitaiNsfwPill');
  const cb = document.getElementById('civitaiNsfw');
  if (!pill || !cb) return;
  const sync = () => pill.classList.toggle('on', cb.checked);
  cb.addEventListener('change', sync);
  pill.addEventListener('click', () => setTimeout(sync, 0));
  sync();
})();


// ---- published to the page --------------------------------------------------
// Inline handlers in the markup and the other files resolve these through
// the global scope; everything NOT listed here is private to this module.
// Every hidden -> visible visit starts the CSS entrance once. Status polls and
// repeated open calls leave it alone. The modal scaffold owns Escape and Tab.
let proReturnFocus = null;
// `where` names the door it was opened from, a closed slug (PRO_HINT_WHERE in mlx_ltx_panel.py, docs/ANALYTICS.md):
// topbar, remote_hint, your_pro, feature_gate (a locked Pro feature; the default for any caller that names none).
// models_tag / models_row (30 Nov 2026): a Pro add-on's "Pro" tag and its "See what Pro adds" on the Models page.
const PRO_OPEN_WHERE = ['topbar', 'remote_hint', 'your_pro', 'feature_gate', 'ming_speed', 'settings', 'star_card', 'models_tag', 'models_row'];
// The door (30 Nov 2026): which button opened this window, as the Pro door scheme names it (`topbar`, `star_card`,
// `chip.<perk>` for a locked Pro control, `refusal.<perk>` when the Studio refused a Free Mac). The plan buttons send
// it with the checkout (POST /pro/checkout `door`), so a sale names the button that led to it. A locked feature's
// door also names it in the window's head: "References is part of Pro".
const PRO_DOOR_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+){0,7}$/;
let proDoor = 'topbar';
function _proCatalogText(key) {
  const s = typeof BOOT !== 'undefined' && BOOT && BOOT.i18n && BOOT.i18n.strings;
  if (s && typeof s[key] === 'string' && s[key]) return s[key];
  const el = typeof document !== 'undefined' && document.querySelector && document.querySelector(`[data-i18n="${key}"]`);
  return (el && el.textContent && el.textContent.trim()) || '';
}
function _proKickerNamed(name) {
  const part = T('models.off_pro_short', 'Part of Pro');
  return name ? `${name} · ${part}` : part;
}
// perk id (pro_perks.json, the PRO chips' data-pro-feature) -> the kicker; only perks that really lock a control.
const PRO_KICKERS = {
  'h3-references': () => T('proModal.kicker_references', 'References is part of Pro'),
  'revoice': () => T('proModal.kicker_revoice', 'Re-voice is part of Pro'),
  'agent-mode': () => _proKickerNamed(T('agentMode.name', 'Phosphene Agent')),
  'grade': () => _proKickerNamed(T('settings.grade', 'Grade')),
  'cinema-stage': () => T('cinema.name', '3D Cinema Stage') + ' · ' + T('cinema.label', 'Pro Beta'),
  'ltx-crisper-detail': () => T('proModal.kicker_crisper', 'Crisper detail is part of Pro'),
  'vertical-ai-fill': () => T('proModal.kicker_ai_fill', 'Make it vertical (AI fill) is part of Pro'),
  'h3-small-faces': () => T('proModal.kicker_h3_face', 'Fix small faces is part of Pro'),
  'h3-image-ultra': () => T('proModal.kicker_h3_image_ultra', 'Ultra pictures (24 MP) is part of Pro'),
  'smart-captions': () => {
    const label = _proCatalogText('pro.showcase.captions_title') || _proCatalogText('captions.smart');
    return label ? _proKickerNamed(label) : '';
  },
  'ming-design-faster': () => _proKickerNamed(T('settings.faster_ming_image', 'Faster Ming-Image 0.2 Design')),
  'addon': () => _proKickerNamed(T('settings.pro_this_option', 'This Pro option')),
};
function proKickerApply(door, featureLabel = '') {
  const k = document.getElementById('proKicker'), eb = document.getElementById('proEyebrow');
  if (!k) return;
  const m = /^(?:chip|refusal)\.([a-z0-9-]+)$/.exec(door || '');
  const perk = m && m[1];
  const f = perk && PRO_KICKERS[perk];
  let text = '';
  if (perk === 'addon' && featureLabel) text = _proKickerNamed(featureLabel);
  else if (f) text = f() || (featureLabel ? _proKickerNamed(featureLabel) : '');
  else if (perk && featureLabel) text = _proKickerNamed(featureLabel);
  k.textContent = text;
  k.hidden = !text;
  if (eb) eb.hidden = !!text;
}
// Doors that are about a licence someone already has: the window opens on the licence row, not the sales top.
const PRO_LICENCE_DOORS = ['remote_hint', 'your_pro', 'settings'];
function proUiEvent(props) {
  // The Studio top bar retains its selected-layout click tag (bar=v1).
  if (props && props.where === 'topbar' && globalThis.topbarTag) props = {...props, bar: globalThis.topbarTag};
  if (typeof _uiEvent === 'function') _uiEvent('pro_click', props);
}
// The window's clips (the race, the Pro-only examples, the iPhone film) load only when scrolled into view and
// play muted on a loop only while visible; with reduced motion they show their still and a play control.
let proMediaObserver = null;
function proMediaWatch() {
  const modal = document.getElementById('proModal');
  if (!modal) return;
  const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const show = vid => {
    const isNew = !!vid.closest('.pro-new-media');
    if (isNew && still) {
      if (vid.dataset.poster && !vid.getAttribute('poster')) vid.poster = vid.dataset.poster;
      return;
    }
    if (vid.dataset.src && !vid.getAttribute('src')) vid.src = vid.dataset.src;
    if (still) vid.controls = true; else vid.play().catch(() => {});
  };
  if (proMediaObserver) proMediaObserver.disconnect();
  proNewMediaCheck(!!still);
  if (typeof IntersectionObserver !== 'function') { modal.querySelectorAll('video').forEach(show); return; }
  proMediaObserver = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) show(en.target); else en.target.pause();
  }), { root: modal.querySelector('.dlg-body'), rootMargin: '120px 0px' });
  modal.querySelectorAll('video').forEach(v => proMediaObserver.observe(v));
}
function openProModal(opener = null, where = null, plan = null, door = null, featureLabel = '') {
  const modal = document.getElementById('proModal');
  if (modal.style.display !== 'none') return;
  proReturnFocus = opener || document.activeElement;
  const oid = opener && opener.id;
  if (!PRO_OPEN_WHERE.includes(where)) where = oid === 'proBtn' ? 'topbar' : oid === 'rmWaitSettings' ? 'remote_hint' : oid === 'settingsProBtn' ? 'settings' : 'feature_gate';
  if (document.documentElement?.dataset.proWait) {        // a member whose pass waits for the internet: their licence, never the plans
    if (where === 'topbar') where = 'your_pro';
    if (!PRO_LICENCE_DOORS.includes(where)) { phosToast(proRenewSay(), {}); return; }
  }
  proDoor = typeof door === 'string' && door.length <= 64 && PRO_DOOR_RE.test(door) ? door
    : where === 'feature_gate' ? 'unknown' : where;
  proUiEvent({where, action: 'open'});
  proKickerApply(proDoor, featureLabel);
  modal.style.display = 'flex';
  proFoldReset();
  proLicenceFrom = 'row';
  const openerPlan = opener && opener.dataset ? opener.dataset.proPlan : '';
  proFoundingRing(plan === 'founding' || plan === 'founding_cny' || openerPlan === 'founding');
  proBillingSelect(plan === 'monthly' || openerPlan === 'monthly' ? 'monthly' : 'yearly');
  if (typeof proPricesApply === 'function') proPricesApply();
  proCheckoutHrefs();
  proCnyApply();
  proWindowLoad();
  proFeatureListRender();
  proNewDecorate();
  // A licence door (Settings > Pro, Your Pro's "Your licence", Remote's "Open Pro settings") and a saved key that
  // stopped working (the offline pass ran out, the paid period ended) land on the licence row, field focused.
  const toLicence = PRO_LICENCE_DOORS.includes(where);
  proLicenceLoad().then(l => { if (!toLicence && l && l.licensed && !l.pro) proGoLicence('entry'); });
  proMediaWatch();
  if (toLicence) proGoLicence('entry');
  else (modal.querySelector('.dlg') || modal.querySelector('button')).focus({preventScroll: true});
}
// ---- The short window (fix, owner 29 Nov 2026): plans + licence row first, the value behind one opener ----------
let proLicenceFrom = 'row';                 // which way someone reached the field: row, topbar, entry, paste
function proFoldReset() {
  const more = document.getElementById('proMore'), btn = document.getElementById('proMoreBtn');
  if (more) more.hidden = true;
  if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.closest('.pro-more-open').hidden = false; }
  const body = document.querySelector('#proModal .dlg-body'); if (body) body.scrollTop = 0;
}
function proExpand() {
  const more = document.getElementById('proMore'), btn = document.getElementById('proMoreBtn');
  if (!more || !more.hidden) return;
  more.hidden = false;
  if (btn) { btn.setAttribute('aria-expanded', 'true'); btn.closest('.pro-more-open').hidden = true; }
  proUiEvent({where: 'pro_modal', action: 'expand'});
  // behavior 'auto' follows the CSS: the window's body scrolls smoothly, and not at all with reduced motion.
  more.scrollIntoView({behavior: 'auto', block: 'start'});
}
// Keep #proPlans in view at the top: name the feature in #proKicker instead of scrolling past the plans.
function proShowPerk(perk, featureLabel = '') {
  const modal = document.getElementById('proModal');
  if (!modal || modal.style.display === 'none' || !perk) return;
  proKickerApply('chip.' + perk, featureLabel);
  const body = modal.querySelector('.dlg-body');
  if (body) body.scrollTop = 0;
}
// Two-card layout (site A7, Order 43): Yearly is selected by default on the left card; the segmented switch flips
// between Yearly and Monthly in place. Regional/plan availability is respected: a plan absent from /pro/window.plans
// gets no switch position.
let proBillingChoice = 'yearly';
function proBillingAvailable() {
  const plans = (typeof proWindowDoc !== 'undefined' && proWindowDoc && Array.isArray(proWindowDoc.plans))
    ? proWindowDoc.plans : null;
  if (!plans) return { yearly: true, monthly: true };
  return { yearly: plans.includes('yearly'), monthly: plans.includes('monthly') };
}
function proBillingApply(want) {
  const card = document.getElementById('proPlanSub');
  if (!card) return;
  const avail = proBillingAvailable();
  const seg = document.getElementById('proBillingSeg');
  const hasBoth = avail.yearly && avail.monthly;
  const hasAny = avail.yearly || avail.monthly;
  card.hidden = !hasAny;
  if (!hasAny) return;
  if (want === 'monthly' || want === 'yearly') proBillingChoice = want;
  let active = proBillingChoice;
  if (active === 'monthly' && !avail.monthly) active = 'yearly';
  else if (active === 'yearly' && !avail.yearly) active = 'monthly';
  if (seg) {
    seg.hidden = !hasBoth;
    seg.querySelectorAll('[data-pro-bill]').forEach(btn => {
      const opt = btn.dataset.proBill;
      btn.hidden = opt === 'monthly' ? !avail.monthly : !avail.yearly;
      btn.setAttribute('aria-pressed', String(opt === active));
    });
  }
  card.querySelectorAll('[data-pro-pane]').forEach(pane => {
    pane.hidden = pane.dataset.proPane !== active;
  });
  // The monthly pane ships hidden in the markup: set it by name too, so it can always be shown.
  const monthlyPane = document.getElementById('proPlanMonthly');
  if (monthlyPane) monthlyPane.hidden = active !== 'monthly';
  card.dataset.bill = active;
}
function proBillingSelect(plan) {
  proBillingApply(plan === 'monthly' ? 'monthly' : 'yearly');
}
// ---- New in Pro strip + "See what Pro adds" cards (5.0.102 showcase, PREVIEW until the owner's yes) -------------------
// One obvious switch for Pose Transfer (deferred from 5.0.102 to 5.0.103): flip to true to restore its tile, card photo
// and Free bullet without rewriting any markup.
const PRO_SHOWCASE_POSE = false;
// Edition marks reuse the approved words ("Pro", "Free", "New in Pro"). A clip or picture whose file is not there yet
// shows a labelled placeholder frame instead of a black box, so real files drop into assets/pro/window/new/ with no
// code change (names = the showcase's final/MANIFEST.json).
function proNewDecorate() {
  const modal = document.getElementById('proModal');
  if (!modal) return;
  modal.querySelectorAll('[data-pose-showcase]').forEach(el => { el.hidden = !PRO_SHOWCASE_POSE; });
  const freeFigs = modal.querySelector('.pro-new-freecard .pro-new-figs');
  if (freeFigs) freeFigs.classList.toggle('pro-new-figs-one', !PRO_SHOWCASE_POSE);
  modal.querySelectorAll('.pro-new-ed').forEach(el => {
    el.textContent = el.dataset.ed === 'free' ? T('pro.free', 'Free') : T('topbar.pro', 'Pro');
  });
  const k = document.getElementById('proNewKicker');
  if (k) k.textContent = T('whatsnew.new_in_pro', 'New in Pro');
  proNewStripRender((typeof proWindowDoc !== 'undefined' && proWindowDoc && proWindowDoc.newest_perks) || null);
}
function proNewStripRender(perks) {
  const strip = document.getElementById('proNew');
  if (!strip) return;
  const list = Array.isArray(perks) ? perks.filter(p => p && p.id && p.name).slice(0, 3) : [];
  if (!list.length) {
    strip.hidden = true;
    return;
  }
  const proWord = T('topbar.pro', 'Pro');
  strip.innerHTML = list.map(p => (
    `<button type="button" class="pro-new-tile pro-new-perk-tile" data-new="${escapeHtml(p.id)}" data-perk="${escapeHtml(p.id)}"`
    + ` title="${escapeHtml(p.now || p.name)}" onclick="proShowNew('${escapeHtml(p.id)}')">`
    + `<span class="pro-new-txt"><span class="pro-new-name">${escapeHtml(p.name)}</span>`
    + `<span class="pro-new-ed" data-ed="pro">${escapeHtml(proWord)}</span></span></button>`
  )).join('');
  strip.hidden = false;
}
function proNewMediaCheck(still = false) {
  document.querySelectorAll('#proModal .pro-new-media').forEach(fig => {
    if (fig.closest('[data-pose-showcase][hidden]')) return;      // the switched-off Pose tile/figure: never probe its media
    if (fig.dataset.checked) return;
    fig.dataset.checked = '1';
    const pending = () => fig.classList.add('pro-media-pending');
    const img = fig.querySelector('img');
    if (img) {
      if (img.dataset.src && !img.getAttribute('src')) img.src = img.dataset.src;
      if (img.complete && !img.naturalWidth && img.getAttribute('src')) pending();
      img.addEventListener('error', pending);
      return;
    }
    const vid = fig.querySelector('video');
    if (!vid) return;
    const posterUrl = vid.dataset.poster || vid.getAttribute('poster') || '';
    if (posterUrl && !vid.getAttribute('poster')) vid.poster = posterUrl;
    vid.addEventListener('error', pending, true);
    const probeUrl = still ? posterUrl : (vid.dataset.src || '');
    if (!probeUrl) { pending(); return; }
    fetch(probeUrl, { method: 'HEAD' }).then(r => { if (!r.ok) pending(); }).catch(pending);
  });
}
// A tile opens the long part at its own card (not counted as `expand`: that one answers "does anyone press
// See everything Pro does").
function proShowNew(key) {
  const more = document.getElementById('proMore'), btn = document.getElementById('proMoreBtn');
  if (more && more.hidden) {
    more.hidden = false;
    if (btn) { btn.setAttribute('aria-expanded', 'true'); btn.closest('.pro-more-open').hidden = true; }
  }
  const sel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key;
  const perkEl = document.querySelector(`#proMore [data-perk="${sel}"]`);
  const card = document.querySelector(`#proNewMore .pro-new-card[data-new="${sel}"]`);
  const target = perkEl || card || document.getElementById('proValue') || document.getElementById('proNewMore');
  if (!target) return;
  requestAnimationFrame(() => {
    target.scrollIntoView({behavior: 'auto', block: 'start'});
    target.classList.add('pro-perk-here');
    setTimeout(() => target.classList.remove('pro-perk-here'), 2400);
  });
}
function proBackToPlans() {
  const plans = document.getElementById('proPlans');
  if (plans) plans.scrollIntoView({behavior: 'auto', block: 'start'});
}
// The top bar's "I have a licence", the licence doors and a saved key that stopped: scroll to the row, focus the field.
function proGoLicence(from = 'topbar') {
  proLicenceFrom = from;
  if (from === 'topbar') proUiEvent({where: 'pro_modal', action: 'licence'});
  const sec = document.getElementById('proLicence'), inp = document.getElementById('proLicenceKey');
  // Focus first: the one-Mac / 3-day line opens under the row on focus, so the scroll then shows all of it.
  if (inp && !inp.closest('[hidden]')) inp.focus({preventScroll: true});
  if (sec) sec.scrollIntoView({block: 'nearest'});
}
// A licence key pasted anywhere in the window (focus on the page, Cmd+V) goes into the field. Only a single
// token that looks like a key (8 to 128 letters, digits, dashes, dots or underscores; not a link) is taken.
const PRO_KEY_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.-]{6,126}[A-Za-z0-9]$/;
document.addEventListener('paste', e => {
  const modal = document.getElementById('proModal');
  if (!modal || modal.style.display === 'none') return;
  const inp = document.getElementById('proLicenceKey');
  if (!inp || inp.closest('[hidden]') || e.target === inp) return;
  if (e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]')) return;
  const text = ((e.clipboardData && e.clipboardData.getData('text')) || '').trim();
  if (!PRO_KEY_SHAPE.test(text) || !/\d/.test(text)) return;
  e.preventDefault();
  inp.value = text;
  proGoLicence('paste');
});
// The PRO mark: one GET /pro/status at boot. Free is the default state of the page; nothing nags.
async function proStatusRefresh() {
  let st = null;
  try { const r = await fetch('/pro/status', { cache: 'no-store' }); if (r.ok) st = await r.json(); } catch (_) { st = null; }
  if (!st) {      // no answer (the Studio restarts) is not "Free": the page stays as it is and asks again
    clearTimeout(globalThis._proStatusAgain);
    globalThis._proStatusAgain = setTimeout(proStatusRefresh, 5000);
    return null;
  }
  const mark = document.getElementById('proMark');
  const active = !!st.active;
  document.documentElement.dataset.pro = active ? (st.plan || 'pro') : '';
  if (st.renewing) document.documentElement.dataset.proWait = 'expired'; else delete document.documentElement.dataset.proWait;
  if (typeof proHintSyncNow === 'function') proHintSyncNow();
  // The header "Pro" door is for Free in Pinokio only: a Pro member sees the PRO mark by the logo
  // instead, and the Mac app has its own Pro chip in the top bar.
  const btn = document.getElementById('proBtn');
  // A member sees the door only to manage the licence this Studio holds (the modal hides the selling then).
  // Pinokio: always reachable. A Pro Mac that only borrows the Mac app's pass must still be able to paste its own key
  // (Remote's components and renewal while the app is closed need it).
  if (btn) { btn.hidden = isMacApp(); btn.textContent = active ? T('settings.licence', 'Licence') : 'Pro'; }
  if (mark) { mark.hidden = !active; mark.textContent = active && st.label ? st.label : 'Pro'; }
  globalThis.proRenewalNotice = (st && st.renewal_notice) || null;
  globalThis.proAddonState = (st && st.addon) || null;
  const nextSpeed = (st && st.ltx_speedup) || null;
  const prevSpeed = globalThis.proSpeedStatus;
  let mergedSpeed = nextSpeed;
  if (mergedSpeed && prevSpeed) {
    if (mergedSpeed.standard_720 && mergedSpeed.standard_720.selection_bound === false
        && prevSpeed.standard_720 && prevSpeed.standard_720.selection_bound === true) {
      mergedSpeed = { ...mergedSpeed, standard_720: prevSpeed.standard_720 };
    }
    if (mergedSpeed.native_1080 && mergedSpeed.native_1080.selection_bound === false
        && prevSpeed.native_1080 && prevSpeed.native_1080.selection_bound === true) {
      mergedSpeed = { ...mergedSpeed, native_1080: prevSpeed.native_1080 };
    }
  }
  globalThis.proSpeedStatus = mergedSpeed;
  if (st && Array.isArray(st.ltx_tiers) && typeof BOOT === 'object' && BOOT && BOOT.ltx) {
    BOOT.ltx.tiers = st.ltx_tiers;
  }
  globalThis.proCrisperStatus = (st && st.crisper_detail) || null;
  globalThis.proMingSpeedStatus = (st && st.ming_speed) || null;
  proRenewalNoticeRender(globalThis.proRenewalNotice);
  proMarksApply();
  proSpeedRender();
  crisperRender(document.getElementById('queueEditBanner')?.hidden === false);   // while a waiting job is edited the switch is that job's
  proDraftRender();
  mingSpeedRender();
  if (globalThis.proSpeedStatus && (
      (globalThis.proSpeedStatus.standard_720 && !globalThis.proSpeedStatus.standard_720.selection_bound)
      || (globalThis.proSpeedStatus.native_1080 && !globalThis.proSpeedStatus.native_1080.selection_bound))) {
    proSpeedRefreshSelection();
  }
  if (typeof renderH3Axes === 'function') { try { renderH3Axes(); } catch (_) {} } if (typeof renderTierAxes === 'function') { try { renderTierAxes('ltx'); if (typeof updateDerived === 'function') updateDerived(); if (typeof updateShotSetupSummary === 'function') updateShotSetupSummary(); if (typeof updateBatchSummary === 'function') updateBatchSummary(); } catch (_) {} }
  return st;
}

function _safeRenewUrl(url) {
  const pricing = () => (typeof sitePricingUrl === 'function'
    ? sitePricingUrl({ kind: 'buy', plan: 'year_cny_wechat', lang: 'zh', campaign: 'upgrade', content: 'china-renew', door: 'renew.china' })
    : (typeof siteLink === 'function'
      ? siteLink('/zh/pricing/?plan=year_cny_wechat#plans', 'upgrade', 'china-renew', null, 'renew.china')
      : '/zh/pricing/?plan=year_cny_wechat#plans'));
  const s = String(url || '').trim();
  if (!s || s.startsWith('https://whop.com/checkout/')) return pricing();
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && u.hostname === 'phosphene.video') {
      if (/\/pricing(?:[/?#]|$)/.test(u.pathname)) return pricing();
      return typeof siteLink === 'function' ? siteLink(u.pathname + u.search + u.hash, 'upgrade', 'china-renew', null, 'renew.china') : s;
    }
  } catch (_) {}
  return pricing();
}

function proRenewalNoticeRender(notice) {
  const rn = notice && notice.plan === 'year_cny_wechat' && notice.expires_date ? notice : null;
  const banner = document.getElementById('proRenewBanner');
  const licBox = document.getElementById('proLicenceRenew');
  const yourBox = document.getElementById('yourProRenew');
  if (!rn) {
    if (banner) banner.hidden = true;
    if (licBox) licBox.hidden = true;
    if (yourBox) yourBox.hidden = true;
    return;
  }
  const url = _safeRenewUrl(rn.renew_url);
  const dateStr = String(rn.expires_date || '');
  const cta = T('settings.renew_with_wechat', 'Renew with WeChat');
  const lead = rn.state === 'expired'
    ? T('settings.your_year_of_pro_ended_on', 'Your year of Pro ended on {date}', {date: dateStr})
    : T('settings.your_year_of_pro_ends_on', 'Your year of Pro ends on {date}', {date: dateStr});
  if (banner) {
    banner.href = url;
    banner.textContent = `${lead} · ${cta}`;
    banner.hidden = false;
  }
  const html = `${escapeHtml(lead)} · <a href="${escapeHtml(url)}" data-plan="year_cny_wechat" data-pro-lang="zh" data-utm-campaign="upgrade" data-utm-content="china-renew" data-pro-door="renew.china" target="_blank" rel="noopener">${escapeHtml(cta)}</a>`;
  if (licBox) { licBox.innerHTML = html; licBox.hidden = false; }
  if (yourBox) { yourBox.innerHTML = html; yourBox.hidden = false; }
}

// ---- Crisper detail, in the composer tools (Pro ledger row ltx-crisper-detail) -------------------------------
// Free: the pill with a "Pro" tag; a click opens the Pro door and the box stays off. Pro: a real switch, off by
// default and remembered; ticking it starts the one-time download when the adapter is not here yet. Whether a
// render takes it is decided by the Studio and the Pro add-on (the lanes it was measured on), never here.
const CRISPER_KEY = 'phos_crisper_detail';
function crisperRender(restore = false) {
  const pill = document.getElementById('crisperPill');
  const box = document.getElementById('crisperToggle');
  if (!pill || !box) return;
  const syncPill = () => {
    pill.classList.toggle('on', box.checked);
    pill.classList.toggle('is-on', box.checked);
  };
  const st = globalThis.proCrisperStatus || {};
  if (!proIsOn()) {                             // Free: what Pro adds, and the door
    pill.hidden = false; box.checked = false; syncPill();
    pill.title = proSpotText('ltx-crisper-detail', false);
    return;
  }
  if (!st.offered) { pill.hidden = true; box.checked = false; syncPill(); return; }   // Pro without the add-on: nothing to switch
  pill.hidden = false;
  let choice = 'off';
  try { choice = localStorage.getItem(CRISPER_KEY) || 'off'; } catch (e) { /* keep off */ }
  // Restoring a queued job must not replace its selection with the saved default.
  if (!restore) box.checked = choice === 'on';
  syncPill();
  const q = (document.getElementById('quality') || {}).value || '';
  // A failed or refused download is said plainly (the install reply or the download state), never hidden
  // behind "first use downloads": switching the pill off and on asks again.
  const err = st.error || globalThis._crisperInstallError || '';
  pill.title = !box.checked ? T('settings.crisper_off_title', 'Crisper detail: off. Switch it on for noticeably finer detail on LTX-2.5 clips (Quick, Balanced and Standard) in about the same render time; the take changes.')
    : q === 'high' ? T('settings.crisper_high_title', 'Crisper detail is on for Quick, Balanced and Standard; High renders as usual.')
    : (err && !st.downloaded && !st.downloading) ? T('settings.crisper_failed_title', 'Crisper detail: the download did not finish ({error}). Switch it off and on to try again; until then this clip renders as usual.', {error: err})
    : st.downloading ? (st.total_mb ? T('settings.crisper_downloading_title', 'Crisper detail: getting ready (one-time download, {mb} of {total} MB).', {mb: st.mb, total: st.total_mb})
      : T('settings.crisper_downloading_short', 'Crisper detail: getting ready (one-time download).'))
    : !st.downloaded ? T('settings.crisper_first_use_title', 'Crisper detail: on. The first use downloads {gb} GB once.', {gb: st.gb || 1.2})
    : T('settings.crisper_on_title', 'Crisper detail: on. This clip renders in about the usual time with finer detail.');
  if (box.checked && !st.downloaded && !st.downloading && !err && !globalThis._crisperAsked) {
    globalThis._crisperAsked = true;
    crisperPrepare();
  }
  // Until the one-time download is done, look again every 20 s so the tooltip moves on by itself.
  if (box.checked && !st.downloaded && !err && !globalThis._crisperTimer) {
    globalThis._crisperTimer = setTimeout(() => { globalThis._crisperTimer = null; proStatusRefresh(); }, 20000);
  }
}
function crisperChanged() {
  const box = document.getElementById('crisperToggle');
  if (!box) return;
  if (!proIsOn()) { box.checked = false; openProModal(document.getElementById('crisperPill'), 'feature_gate', null, 'chip.ltx-crisper-detail'); return; }
  try { localStorage.setItem(CRISPER_KEY, box.checked ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  globalThis._crisperAsked = false;
  globalThis._crisperInstallError = '';
  crisperRender();
}

const MING_SPEED_KEY = 'phos_ming_pro_speed';
function mingSpeedRender() {
  const pill = document.getElementById('mingSpeedPill');
  const box = document.getElementById('imgStudioMingProSpeed');
  const link = document.getElementById('mingSpeedPricingLink');
  if (!pill || !box) return;
  const on = proIsOn();
  const st = globalThis.proMingSpeedStatus || {};
  if (!on) {
    pill.hidden = false;
    box.checked = false;
    pill.title = proSpotText('ming-design-faster', false);
    if (link) link.hidden = false;
    return;
  }
  if (link) link.hidden = true;
  if (st.offered === false) {
    pill.hidden = true;
    box.checked = false;
    return;
  }
  pill.hidden = false;
  let choice = 'on';
  try { choice = localStorage.getItem(MING_SPEED_KEY) || 'on'; } catch (e) { /* keep on */ }
  box.checked = choice !== 'off';
  pill.title = st.reason === 'mac_too_small'
    ? T('settings.ming_speed_mac_small', 'Faster Ming-Image needs a 24 GB Mac or more; this render uses normal speed.')
    : T('settings.ming_speed_on_title', 'Faster Ming-Image: on for Standard (1 MP) and High (4 MP) text-to-image.'); if (typeof imgStudioUpdateEstimate === 'function') { try { imgStudioUpdateEstimate(); } catch (_) {} }
}
function mingSpeedChanged() {
  const box = document.getElementById('imgStudioMingProSpeed');
  if (!box) return;
  if (!proIsOn()) {
    box.checked = false;
    if (typeof openProModal === 'function' && document.getElementById('proModal')) {
      openProModal(document.getElementById('mingSpeedPill'), 'ming_speed', null, 'chip.ming-design-faster');
      return;
    }
    proUiEvent({where: 'ming_speed', action: 'get'});
    const url = typeof sitePricingUrl === 'function'
      ? sitePricingUrl({ kind: 'buy', campaign: 'get-pro', content: 'ming-speed', door: 'chip.ming-design-faster' })
      : siteLink('/pricing/#plans', 'get-pro', 'ming-speed', null, 'chip.ming-design-faster');
    window.open(url, '_blank', 'noopener');
    return;
  }
  try { localStorage.setItem(MING_SPEED_KEY, box.checked ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  mingSpeedRender();
}
async function crisperPrepare() {
  // Read the reply: a refusal (low disk, Pro required) arrives here and nowhere else.
  try {
    const r = await fetch('/pro/crisper-detail/install', { method: 'POST', cache: 'no-store' });
    let body = {};
    try { body = await r.json(); } catch (_) { body = {}; }
    if (!r.ok && !body.already_running) globalThis._crisperInstallError = String(body.error || ('HTTP ' + r.status));
  } catch (_) { globalThis._crisperInstallError = T('settings.crisper_no_reply', 'no reply from the Studio'); }
  setTimeout(proStatusRefresh, 1500);
}

function _proHasAddedStyles() {
  return typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras) && _activeLoras.length > 0;
}

// ---- Pro speed-up, beside Quality (Pro ledger row ltx-faster) -----------------------------------------------
// Free: one quiet "Pro adds" line. Pro: a switch, on by default, that turns it off for a render; it only says
// "on" where the render can use it (LTX-2.5 Balanced). Whether a render is sped up is decided by the Studio
// and the Pro add-on, never here; this only writes the user's choice into #pro_speedup_choice.
const PRO_SPEED_KEY = 'phos_pro_speedup_choice';
function proSpeedCurrentSelection() {
  const q = ((document.getElementById('quality') || {}).value || '').toLowerCase();
  const w = parseInt((document.getElementById('width') || {}).value || '0', 10) || 0;
  const h = parseInt((document.getElementById('height') || {}).value || '0', 10) || 0;
  const f = parseInt((document.getElementById('frames') || {}).value || '0', 10) || 0;
  const temporal = ((document.getElementById('temporal_mode') || {}).value || 'native').toLowerCase();
  const fpsEl = document.getElementById('fps');
  const rawFps = (fpsEl && fpsEl.value !== '' && fpsEl.value != null)
    ? Number(fpsEl.value) : (typeof FPS === 'number' ? FPS : 24);
  const fps = temporal === 'fps12_interp24' ? 12 : (Number.isFinite(rawFps) && rawFps > 0 ? rawFps : 24);
  const mode = ((document.getElementById('mode') || {}).value || 't2v').toLowerCase();
  const character = !!(((document.getElementById('character') || {}).value || '').trim());
  const hdrEl = document.getElementById('hdr');
  const hdr = !!(hdrEl && (hdrEl.checked || String(hdrEl.value || '').toLowerCase() === '1'));
  const inspire = mode === 'i2v' && (
    (typeof i2vInspireActive === 'function' && i2vInspireActive())
    || (((document.getElementById('i2v_reference_mode') || {}).value || '').toLowerCase() === 'inspire')
  );
  const styles = typeof _proHasAddedStyles === 'function' && _proHasAddedStyles();
  const longMode = ((document.getElementById('long_mode') || {}).value || 'native').toLowerCase();
  const windows = !!(longMode && longMode !== 'native');
  const schedule_preset = ((document.getElementById('schedule_preset') || {}).value || '').trim().toLowerCase();
  const draft = !!(schedule_preset === 'fast' && (typeof schedPresetActive !== 'function' || schedPresetActive()));
  const clampedEl = document.getElementById('clamped');
  const clamped = !!(
    (clampedEl && (clampedEl.checked || String(clampedEl.value || '').toLowerCase() === '1'))
    || mode === 'keyframe' || mode === 'extend'
  );
  return {
    quality: q, width: w, height: h, frames: f, fps, mode,
    styles, character, hdr, inspire, windows, schedule_preset, draft, clamped,
  };
}
function proSpeedSelectionMatches(returnedSel, currentSel) {
  if (!returnedSel || typeof returnedSel !== 'object' || !currentSel) return false;
  const rFps = Number(returnedSel.fps != null ? returnedSel.fps : 24);
  return String(returnedSel.quality || '').toLowerCase() === currentSel.quality
    && Number(returnedSel.width) === currentSel.width
    && Number(returnedSel.height) === currentSel.height
    && Number(returnedSel.frames) === currentSel.frames
    && rFps === Number(currentSel.fps)
    && String(returnedSel.mode || '').toLowerCase() === currentSel.mode
    && Boolean(returnedSel.styles) === Boolean(currentSel.styles)
    && Boolean(returnedSel.character) === Boolean(currentSel.character)
    && Boolean(returnedSel.hdr) === Boolean(currentSel.hdr)
    && Boolean(returnedSel.inspire) === Boolean(currentSel.inspire)
    && Boolean(returnedSel.windows) === Boolean(currentSel.windows)
    && String(returnedSel.schedule_preset || '').trim().toLowerCase() === String(currentSel.schedule_preset || '').trim().toLowerCase()
    && Boolean(returnedSel.draft) === Boolean(currentSel.draft)
    && Boolean(returnedSel.clamped) === Boolean(currentSel.clamped);
}
function proSpeedStd720Matched(st) {
  const sel = proSpeedCurrentSelection();
  const overBal = sel.width > 0 && sel.height > 0 && ((sel.width * sel.height > 1024 * 576) || Math.max(sel.width, sel.height) > 1024);
  if (sel.quality !== 'standard' && !(sel.quality === 'balanced' && overBal)) return false;
  const s720 = st && st.standard_720;
  if (!s720 || !s720.offered || s720.admitted !== true || s720.selection_bound === false) return false;
  return proSpeedSelectionMatches(s720.selection, sel);
}
function proSpeed1080Matched(st) {
  const n1080 = st && st.native_1080;
  if (!n1080 || !n1080.offered || n1080.admitted !== true || n1080.selection_bound !== true) return false;
  return proSpeedSelectionMatches(n1080.selection, proSpeedCurrentSelection());
}
function proSpeed1080FrameStatus(st, frames) {
  const n1080 = st && st.native_1080;
  if (!n1080 || !n1080.by_frames || typeof n1080.by_frames !== 'object') return null;
  const f = Number(frames);
  if (!Number.isFinite(f) || f <= 0) return null;
  if (n1080.selection_bound === true && n1080.selection) {
    const cur = proSpeedCurrentSelection();
    if (!proSpeedSelectionMatches(n1080.selection, Object.assign({}, cur, { frames: Number(n1080.selection.frames) }))) {
      return null;
    }
  }
  return n1080.by_frames[String(f)] || null;
}
function proSpeed1080LengthChangePending(st) {
  const n1080 = st && st.native_1080;
  if (!n1080 || !n1080.offered || n1080.admitted !== true || n1080.selection_bound !== true || !n1080.selection) return false;
  const cur = proSpeedCurrentSelection();
  if (!(cur.frames > 0 && cur.frames <= 241)) return false;
  const fs = proSpeed1080FrameStatus(st, cur.frames);
  if (fs && fs.admitted === false) return false;
  return proSpeedSelectionMatches(n1080.selection, Object.assign({}, cur, { frames: Number(n1080.selection.frames) }));
}
function proSpeed1080UnavailableReason(st) {
  const n1080 = st && st.native_1080;
  if (!n1080 || n1080.admitted === true || n1080.selection_bound !== true || !n1080.unavailable_reason) return '';
  return proSpeedSelectionMatches(n1080.selection, proSpeedCurrentSelection())
    ? String(n1080.unavailable_reason) : '';
}
function proSpeedSelectionFits(st) {
  const sel = proSpeedCurrentSelection();
  if (sel.quality === 'quick') return true;
  if (sel.quality === '1080p') return proSpeed1080Matched(st);
  if (sel.quality === 'balanced' || sel.quality === 'standard') {
    if (sel.width <= 0 || sel.height <= 0) return sel.quality === 'balanced';
    if ((sel.width * sel.height <= 1024 * 576) && Math.max(sel.width, sel.height) <= 1024) {
      return true;
    }
    return proSpeedStd720Matched(st);
  }
  return false;
}
function _proSpeedInvalidateStd720() {
  const cur = globalThis.proSpeedStatus;
  if (!cur || (!cur.standard_720 && !cur.native_1080)) return;
  const next = { ...cur };
  if (cur.standard_720) {
    next.standard_720 = {
      ...cur.standard_720,
      offered: false,
      admitted: false,
      selection_bound: false,
      selection: null,
      estimate_for_this_mac: null,
    };
  }
  if (cur.native_1080) {
    next.native_1080 = {
      ...cur.native_1080,
      offered: false,
      admitted: false,
      unavailable_reason: '',
      selection_bound: false,
      selection: null,
      estimate_for_this_mac: null,
    };
  }
  globalThis.proSpeedStatus = next;
  proSpeedRender();
  proDraftRender();
  if (typeof renderTierAxes === 'function') { try { renderTierAxes('ltx'); } catch (_) {} }
  if (typeof _applySchedPresetRowVisibility === 'function') { try { _applySchedPresetRowVisibility(); } catch (_) {} }
}
function proSpeedRefreshSelection() {
  if (globalThis._proSpeedUpdatingUi) return;
  const cur = globalThis.proSpeedStatus;
  if (!cur || (!cur.standard_720 && !cur.native_1080)) return;          // switch off: no extra renders or requests
  proSpeedRender();
  proDraftRender();
  if (!proIsOn() || typeof fetch !== 'function') return;
  const sel = proSpeedCurrentSelection();
  const qs = 'quality=' + encodeURIComponent(sel.quality)
    + '&width=' + encodeURIComponent(String(sel.width))
    + '&height=' + encodeURIComponent(String(sel.height))
    + '&frames=' + encodeURIComponent(String(sel.frames))
    + '&fps=' + encodeURIComponent(String(sel.fps))
    + '&mode=' + encodeURIComponent(sel.mode)
    + '&styles=' + (sel.styles ? '1' : '0')
    + '&character=' + (sel.character ? '1' : '0')
    + '&hdr=' + (sel.hdr ? '1' : '0')
    + '&inspire=' + (sel.inspire ? '1' : '0')
    + '&windows=' + (sel.windows ? '1' : '0')
    + '&schedule_preset=' + encodeURIComponent(sel.schedule_preset)
    + '&draft=' + (sel.draft ? '1' : '0')
    + '&clamped=' + (sel.clamped ? '1' : '0');
  if (globalThis._proSpeedSelInFlight === qs) return;
  globalThis._proSpeedSelInFlight = qs;
  const seq = (globalThis._proSpeedSelSeq = (globalThis._proSpeedSelSeq || 0) + 1);
  fetch('/pro/status?' + qs, { cache: 'no-store' })
    .then(r => (r && r.ok ? r.json() : null))
    .then(st => {
      if (globalThis._proSpeedSelInFlight === qs) globalThis._proSpeedSelInFlight = '';
      if (seq !== globalThis._proSpeedSelSeq) return;
      if (!st || !st.ltx_speedup) {
        _proSpeedInvalidateStd720();
        return;
      }
      globalThis.proSpeedStatus = st.ltx_speedup;
      // Clear any stale 1080p warning once 1080p is admitted again; if the user stayed on
      // 1080p across a length change and the server refuses the new length, switch now.
      const _qEl = document.getElementById('quality');
      const _curQ = (_qEl && _qEl.value) || '';
      const _noteEl = document.getElementById('engineRowNote');
      if (proSpeed1080Matched(st.ltx_speedup)) {
        if (_noteEl && _noteEl.dataset && _noteEl.dataset.ltx1080Note === '1') {
          _noteEl.textContent = '';
          _noteEl.hidden = true;
          delete _noteEl.dataset.ltx1080Note;
        }
      } else if (_curQ === '1080p' && typeof setQuality === 'function') {
        setQuality('1080p');
        return;
      }
      proSpeedRender();
      proDraftRender();
      if (typeof renderTierAxes === 'function') { try { renderTierAxes('ltx'); } catch (_) {} }
      if (typeof _applySchedPresetRowVisibility === 'function') { try { _applySchedPresetRowVisibility(); } catch (_) {} }
      globalThis._proSpeedUpdatingUi = true;
      try {
        if (typeof updateCustomizeSummary === 'function') { try { updateCustomizeSummary(); } catch (_) {} }
        if (typeof updateDerived === 'function') { try { updateDerived(); } catch (_) {} }
      } finally {
        globalThis._proSpeedUpdatingUi = false;
      }
    })
    .catch(() => {
      if (globalThis._proSpeedSelInFlight === qs) globalThis._proSpeedSelInFlight = '';
      if (seq === globalThis._proSpeedSelSeq) _proSpeedInvalidateStd720();
    });
}
function proSpeedRender() {
  const row = document.getElementById('proSpeedRow');
  if (!row) return;
  const pro = proIsOn();
  const st = globalThis.proSpeedStatus || {};
  const sw = document.getElementById('proSpeedSwitch');
  const note = document.getElementById('proSpeedNote');
  const field = document.getElementById('pro_speedup_choice');
  if (!pro) {                                   // Free: the line only
    sw.hidden = true; note.hidden = false; row.hidden = false;
    note.innerHTML = proNoteHtml(proSpotText('ltx-faster', false));
    note.title = (note.textContent || '').trim();   // feedback 4: one tiny line, the rest on hover
    if (field) field.value = 'on';
    return;
  }
  note.hidden = true;
  if (!st.offered) { row.hidden = true; return; }   // not on this Mac or this install: nothing to switch
  let choice = 'on';
  try { choice = localStorage.getItem(PRO_SPEED_KEY) || 'on'; } catch (e) { /* keep on */ }
  const box = document.getElementById('proSpeedToggle');
  box.checked = choice !== 'off';
  if (field) field.value = box.checked ? 'on' : 'off';
  const fits = proSpeedSelectionFits(st);
  const state = document.getElementById('proSpeedState');
  const contractNotOk = (st.contract_ok === false || st.contract_ok === null
    || (st.contract_state && st.contract_state !== 'ok'));
  state.textContent = !box.checked ? 'off'
    : contractNotOk ? T('engines.getting_ready', 'getting ready')
    : !fits ? T('settings.on_for_supported_sizes', 'on for Quick, Balanced and Standard')
    : st.downloading ? T('settings.getting_ready_one_time_download', 'getting ready (one-time download)')
    : !st.ready ? T('settings.on_first_use_downloads', 'on · first use downloads ') + (st.gb || 1.2) + T('settings.gb_once', ' GB once')
    : 'on';
  sw.title = T('settings.about_a_quarter_less_waiting', 'About a quarter less waiting on a 5-second LTX-2.5 clip, about a fifth on a 10-second one. Switch it off to render this clip the usual way.');
  sw.hidden = false; row.hidden = false;
  // Until the one-time download and positive compatibility check are done, look again every 20 s.
  if ((!st.ready || contractNotOk) && !globalThis._proSpeedTimer) {
    globalThis._proSpeedTimer = setTimeout(() => { globalThis._proSpeedTimer = null; proStatusRefresh(); }, 20000);
  }
}
// ---- Pro Fast draft, on the Speed row's Fast draft pill ---------------------------------------------
// Free: the pill runs the engine's fast schedule, and a quiet line says what Pro adds, with the measured
// times (server facts: ltx_speedup.fast_draft). Pro: the same pill asks for the Pro draft
// (#pro_fast_draft=on); the server decides whether this render can use it and falls back to the fast
// schedule when not. Words only here; no number is computed in the page.
function proDraftFmt(sec, unitOf) {
  // one unit per pair (pro_speedup.fmt_secs): seconds unless the larger time is 10 minutes or more
  const n = Number(sec) || 0, big = Math.max(n, Number(unitOf) || 0);
  return big < 600 ? Math.round(n) + ' s' : Math.max(1, Math.round(n / 60)) + ' min';
}
const PRO_DRAFT_CLASS_LABEL = {resident: T('settings.on_a_64_gb_mac', 'on a 64 GB Mac')};
function proDraftMeasuredText(fd) {
  const rows = (fd && fd.measured) || {};
  const parts = ['resident'].filter(k => rows[k]).map(k =>
    T('settings.free_to_draft_where', '{free} to {draft} {where}', {free: proDraftFmt(rows[k].free_s), draft: proDraftFmt(rows[k].draft_s, rows[k].free_s), where: PRO_DRAFT_CLASS_LABEL[k] || ''}).trim());
  return parts.length ? T('settings.measured_on_a_5_second_clip', ' Measured on a 5-second clip: {parts}.', {parts: parts.join('; ')}) : '';
}
function proDraftRender() {
  const note = document.getElementById('proDraftNote');
  const field = document.getElementById('pro_fast_draft');
  const st = globalThis.proSpeedStatus || {};
  const fd = st.fast_draft || {};
  const armed = typeof schedPresetActive === 'function' && schedPresetActive();
  const pro = proIsOn();
  const fits = proSpeedSelectionFits(st);
  if (field) field.value = (pro && armed && st.offered) ? 'on' : 'off';
  if (!note) return;
  if (!armed || fd.fits_this_mac === false) { note.hidden = true; return; }
  let text;
  if (!pro) {
    text = T('settings.pro_adds_fast_draft_in_about_half', 'Pro adds: Fast draft in about half the time, a different take of the same scene.')
      + proDraftMeasuredText(fd);
  } else if (!st.offered) {
    note.hidden = true; return;                    // not in this install: the pill is the Free fast schedule
  } else if (!fits) {
    text = T('settings.on_with_your_pro_fast_draft_runs_on', 'On with your Pro: Fast draft runs on Quick, Balanced and Standard. At this quality the pill uses the usual fast schedule.');
  } else {
    text = T('settings.on_with_your_pro_fast_draft_about_half', 'On with your Pro: Fast draft, about half the time of a usual clip, a different take of the same scene.')
      + (st.ready ? '' : T('settings.first_use_downloads_gb_once', ' First use downloads {gb} GB once.', {gb: st.gb || 1.2}));
  }
  note.innerHTML = proNoteHtml(text);
  note.title = (note.textContent || '').trim();
  note.hidden = false;
}
function proSpeedChanged() {
  const box = document.getElementById('proSpeedToggle');
  try { localStorage.setItem(PRO_SPEED_KEY, box.checked ? 'on' : 'off'); } catch (e) { /* this render only */ }
  proSpeedRender(); if (typeof renderTierAxes === 'function') { try { renderTierAxes('ltx'); if (typeof updateDerived === 'function') updateDerived(); if (typeof updateShotSetupSummary === 'function') updateShotSetupSummary(); if (typeof updateBatchSummary === 'function') updateBatchSummary(); } catch (_) {} }
}

// ---- What Pro turns on, shown where it applies ---------------------------------------------------
// One list, in the Pro ledger's own words (pro/ledger.json, features[].description), of the Pro rows that are
// live in this Studio build. Not listed: rows the ledger calls "not available yet", test switches, prototypes,
// anything going Free. AI fill has no ledger row yet; its words are the 5.0.16 release notes.
// Display text only. Whether a feature runs is decided where it runs, from the signed licence.
// The Pro window's last GET /pro/window answer (proWindowLoad); null until it opened once.
let proWindowDoc = null;
const PRO_FEATURES = [
  { id: 'agent-mode', name: T('agentMode.name', 'Phosphene Agent'),
    line: T('settings.agent_mode_line', 'A chat that works Phosphene for you. Say what you want, and your agent makes the pictures, clips, voices and music and puts the film together. Use Claude, Codex, your own API key or a model on this Mac.'),
    short: T('settings.agent_mode_short', 'say what you want in a chat, and your agent makes the pictures, clips and sound for you.'),
    where: T('settings.agent_mode_where', 'The Agent switch at the top') },
  { id: 'ltx-crisper-detail', name: T('settings.crisper_detail', 'Crisper detail'),
    line: T('settings.crisper_detail_line', 'Noticeably finer detail on LTX-2.5 clips: skin, hair, fabric and backgrounds, in about the same render time (Quick, Balanced and Standard). Off by default; the take changes when it is on.'),
    short: T('settings.crisper_detail_short', 'noticeably finer detail on LTX-2.5 clips in about the same render time.'),
    where: T('settings.crisper_detail_where', 'The Crisper detail pill under the prompt, on LTX-2.5') },
  { id: 'ltx-faster', name: T('settings.faster_ltx_clips', 'Faster LTX clips'),
    // Its conditions come from pro_perks.json applies_when when the window has read it (proFeatureListHtml);
    // this fallback states the code's own rule (pro_speedup.wanted, and _ltx_speedup_ask: Mac app only).
    line: T('settings.ltx_faster_line_conditions', 'LTX-2.5 clips render with less waiting. On by default in the Mac app, for Balanced clips up to 10 seconds at 1024x576 or smaller, without characters, added styles, HDR, Inspire or a speed preset. Switch it off for any render.'),
    short: T('settings.ltx_faster_short_conditions', 'less waiting on LTX-2.5 Balanced clips in the Mac app, up to 10 seconds at 1024x576, without characters or styles.'),
    where: T('settings.beside_quality_on_ltx_2', 'Beside Quality, on LTX-2.5 Balanced') },
  { id: 'ltx-fast-draft', name: T('settings.fast_draft_in_half_the_time', 'Fast draft in half the time'),
    line: T('settings.pick_fast_draft_on_the_speed_row', 'Pick Fast draft on the Speed row and an LTX-2.5 Balanced clip comes back in about half the time of a usual clip: a different take of the same scene, for trying ideas. Lab measurement on an M4 Max 64 GB for a 5-second clip: 76 s instead of 150 s. Works on Macs with 16 GB or more.'),
    short: T('settings.fast_draft_in_about_half_the_time', 'Fast draft in about half the time of a usual LTX clip, on Macs with 16 GB or more.'),
    where: T('settings.speed_row_fast_draft_on_ltx', 'Speed row, Fast draft, on LTX-2.5 Balanced') },
  { id: 'ph3-image-fast-pro', name: T('settings.faster_fast_mode_in_images', 'Faster Fast mode in Images'),
    line: T('settings.a_quicker_fast_mode_for', 'A quicker Fast mode for P-H3-Image: about 22 s for the next picture on a 64 GB M4 Max, at a smaller size. Free keeps its own 56 s default.'),
    short: T('settings.fast_makes_the_next_picture', 'Fast makes the next picture in about 22 s on a 64 GB M4 Max, at a smaller size. Free keeps its own 56 s default.'),
    where: T('settings.images_p_h3_image_version', 'Images, P-H3-Image, Version Fast') },
  { id: 'h3-image-ultra', name: T('settings.ultra_pictures_24_mp', 'Ultra pictures (24 MP)'),
    line: T('settings.ultra_pictures_24_mp_line', 'MiniMax-H3-Image Ultra: 24 MP pictures on Macs with 24 GB or more, in about 15 minutes (M4 Max 64 GB). Free keeps Draft, Standard and High.'),
    short: T('settings.ultra_pictures_24_mp_short', 'Ultra makes 24 MP pictures with MiniMax-H3-Image on Macs with 24 GB or more.'),
    where: T('settings.images_minimax_h3_image_ultra', 'Images, MiniMax-H3-Image, Version Ultra') },
  { id: 'ming-design-faster', name: T('settings.faster_ming_image', 'Faster Ming-Image 0.2 Design'),
    line: T('settings.faster_ming_image_line', 'Ming-Image 0.2 Design renders faster on Pro with the same text accuracy: over twice as fast at Standard (1 MP), about 43 s instead of 96 s, and about 1.3x faster at High (4 MP), about 4 min 30 s instead of 5 min 45 s, on dense layouts on an M4 Max 64 GB. Macs with 24 GB or more.'),
    short: T('settings.faster_ming_image_short', 'over twice as fast at Standard (1 MP) and about 1.3x faster at High (4 MP), with the same text accuracy, on Macs with 24 GB or more.'),
    where: T('settings.faster_ming_image_where', 'Images, Ming-Image 0.2 Design, Standard (1 MP) or High (4 MP)') },
  { id: 'h3-references', name: T('settings.references_on_hailuo_h3', 'References on Hailuo H3'),
    line: T('settings.references_line', 'Build a new Hailuo H3 shot around up to 3 pictures of people, things or places: they keep their look in the scene your prompt describes. 5-second clips; a one-time download of about 43 GB. Macs with 32 GB or more.'),
    short: T('settings.references_short', 'the people, things and places in your pictures keep their look in the shot your prompt describes.'),
    where: ['Hailuo H3', T('engines.text', 'Text'), T('pictures.slot_who', "Who's in it"), T('engines.references', 'References')].join(' › ') },
  { id: 'vertical-ai-fill', name: T('settings.make_it_vertical_ai_fill', 'Make it vertical (AI fill)'),
    line: T('settings.ai_paints_real_picture_above', 'AI paints real picture above and below, as if the clip was shot tall. For Macs with 48 GB or more.'),
    short: T('settings.ai_paints_real_picture_above_2', 'AI paints real picture above and below. For Macs with 48 GB or more.'),
    where: T('settings.more_on_any_finished_clip', 'More, on any finished clip') },
  { id: 'grade', name: T('settings.grade', 'Grade'),
    line: T('settings.grade_line', 'Color grading for any finished clip, film or file from this Mac. One press takes the AI look off and grades every shot; wheels, curves, looks, places, film grain and LUTs take it further. Exports 10-bit MP4 or ProRes at full size; the original is never changed.'),
    short: T('settings.grade_short', 'take the AI look off a clip and grade it, shot by shot, with film grain and 10-bit export.'),
    where: T('settings.grade_where', 'Grade, in the left bar; or More, on any finished clip') },
  { id: 'cinema-stage', name: T('cinema.name', '3D Cinema Stage') + ' · ' + T('cinema.label', 'Pro Beta'),
    line: T('proDoor.cinema.lead', 'Put your characters in a room, walk the camera around them and keep the shots you like.'),
    short: T('proDoor.cinema.lead', 'Put your characters in a room, walk the camera around them and keep the shots you like.'),
    where: T('docs.images', 'Images') + ' › ' + T('proDoor.cinema.button', '3D Stage') },
  { id: 'h3-small-faces', name: T('queue.h3_face', 'Fix small faces'),
    line: T('settings.h3_face_line', 'When a face comes out small or far away, Hailuo H3 redraws it up close and puts it back before the clip is saved, also when the camera flies in. On by default for every Hailuo H3 render except drafts, and one press on any finished clip.'),
    short: T('settings.h3_face_short', 'faces that come out small or far away are redrawn up close by Hailuo H3, by itself, before the clip is saved.'),
    where: ['Hailuo H3', T('settings.h3_face_where', 'every quality except the drafts; or More, on any finished clip')].join(' › ') },
  { id: 'revoice', name: T('settings.revoice', 'Re-voice'),
    line: T('settings.revoice_line', 'Give any line in a finished video or audio file one of your saved voices. The picture and the rest of the sound stay exactly as they are; a new copy is saved in Outputs.'),
    short: T('settings.revoice_short', 'give any line in a finished clip one of your saved voices.'),
    where: T('settings.revoice_where', 'Video, the Re-voice mode; or More, on any finished clip') },
  { id: 'remote', name: T('settings.remote_control', 'Remote Control'),
    line: T('settings.start_and_watch_renders_from', 'Start and watch renders from your iPhone while your Mac does the work. Remote is part of Pro: get the Phosphene Remote app on the App Store and connect it to this Mac.'),
    short: T('settings.start_and_watch_renders_from_2', 'start and watch renders from your iPhone with the Phosphene Remote app.'),
    where: T('settings.remote_control_in_the_left', 'Remote Control, in the left bar') },
].filter(f => {      // a Pro studio that is not out yet (pro_doors.json) is in no list
  const studio = { 'grade': 'grade', 'cinema-stage': 'cinema', 'agent-mode': 'agent' }[f.id];
  return !studio || typeof proDoorShown !== 'function' || proDoorShown(studio);
});
// Not a feature with a spot of its own, so only the two lists carry it.
const PRO_SUPPORT = { name: T('settings.priority_support', 'Priority support'), line: T('settings.pro_questions_and_feature_requests', 'Pro questions and feature requests go to the front of the queue.') };
const proFeature = id => PRO_FEATURES.find(f => f.id === id) || null;
const proIsOn = () => !!document.documentElement.dataset.pro;

// ---- A member's Pro option that waits for the Pro add-on ---------------------------------------------------
// "Is Pro on" has ONE answer (the licence: /pro/status active, data-pro). Whether the Pro add-on is here to run an
// option is a second, separate one (/pro/status addon.state, or the option's own `addon`). A member whose add-on
// is not here yet is told what happens next and the Studio fetches it; the buy window is for Free only.
// Before 5.0.72 Pinokio never fetched the add-on, Faster Flex Turbo read its own "Pro" from it, and a paying
// member's every click opened the buy window while Settings > Pro said Pro was on.
function proAddonText(state, feature, reason) {
  const f = feature || T('settings.pro_this_option', 'This Pro option');
  if (state === 'needs_key') return T('settings.pro_addon_needs_key', '{feature} needs your Pro key in this Studio once: paste it in Settings > Pro. It does not use another seat.', {feature: f});
  if (state === 'restart') return T('settings.pro_addon_restart', '{feature}: quit and reopen Phosphene to finish switching Pro on.', {feature: f});
  if (state === 'waiting') {
    if (reason === 'unreachable') {
      return T('settings.pro_addon_waiting_offline', '{feature}: could not reach the download server. The Studio tries again by itself in about 15 minutes.', {feature: f});
    }
    return T('settings.pro_addon_waiting', '{feature}: getting Pro ready on this Studio. The download server asked to wait, so the Studio tries again by itself in about 15 minutes.', {feature: f});
  }
  if (state === 'update') return T('settings.pro_addon_update', '{feature}: update Phosphene to get the latest Pro pack.', {feature: f});
  if (state === 'retry') return T('settings.pro_addon_retry', '{feature}: getting Pro ready did not finish. Click again to try again.', {feature: f});
  return T('settings.pro_addon_getting_ready', '{feature}: getting Pro ready on this Studio (a one-time download). It switches on by itself in a minute or two.', {feature: f});
}
async function proAddonGetReady(feature, opener = null, need = null, perk = null) {
  let st = null;
  try {
    const url = need ? '/pro/addon/get-ready?need=' + encodeURIComponent(need) : '/pro/addon/get-ready';
    const r = await fetch(url, { method: 'POST', cache: 'no-store' });
    if (r.status === 402) {
      const resolvedPerk = perk || (need === 'h3_ultra' ? 'h3-image-ultra' : 'addon');
      openProModal(opener, 'feature_gate', null, 'refusal.' + resolvedPerk, feature || '');
      return null;
    }   // really Free: show what Pro is
    st = await r.json().catch(() => null);
  } catch (_) { st = null; }
  const state = (st && st.state) || 'getting_ready';
  const reason = (st && st.reason) || null;
  if (state === 'ready') return st;
  if (typeof phosToast === 'function') phosToast(proAddonText(state, feature, reason), { kind: state === 'retry' ? 'danger' : 'info' });
  // Look again until it is here; each look redraws the options that wait for it.
  if (state === 'getting_ready' && !globalThis._proAddonTimer) {
    globalThis._proAddonTimer = setTimeout(async () => {
      globalThis._proAddonTimer = null;
      const s2 = await proStatusRefresh();
      if (s2 && s2.addon && s2.addon.state === 'getting_ready') proAddonGetReady.poll = (proAddonGetReady.poll || 0) + 1;
      if (s2 && s2.addon && s2.addon.state === 'getting_ready' && proAddonGetReady.poll < 30) {
        globalThis._proAddonTimer = setTimeout(() => { globalThis._proAddonTimer = null; proStatusRefresh(); }, 10000);
      }
    }, 10000);
  }
  return st;
}
// The words a spot shows, for who is looking: a Pro member is told it is on, a Free user what Pro adds.
const proLeadText = on => on ? T('settings.on_with_your_pro', 'On with your Pro:') : T('settings.pro_adds', 'Pro adds:');
function proSpotText(id, on = proIsOn()) {
  const f = proFeature(id);
  if (!f) return '';
  return proLeadText(on) + ' ' + f.short;
}
// The same sentence as markup: the lead in Pro violet (.pro-lead), the rest in the line's own colour.
function proNoteHtml(text) {
  const m = /^(Pro adds:|On with your Pro:)\s*/.exec(String(text || ''));
  if (!m) return escapeHtml(String(text || ''));
  return `<span class="pro-lead">${m[1]}</span> ` + escapeHtml(text.slice(m[0].length));
}
// Every [data-pro-feature] spot: a chip reads "Pro" for Free and "Pro ✓" for a member, with the line as its
// tooltip; a hint line (.pro-spot) shows the sentence, and data-pro-when="selectId=value" shows it only then.
function proMarksApply(root = document) {
  const on = proIsOn();
  root.querySelectorAll('[data-pro-feature]').forEach(el => {
    const f = proFeature(el.dataset.proFeature);
    if (!f) return;
    const text = proSpotText(f.id, on);
    if (el.classList.contains('pro-spot')) {
      const doorBtn = (!on && PRO_KICKERS[f.id])
        ? ` <button type="button" class="ghost-btn pro-spot-btn" style="margin-left:8px" data-pro-door="chip.${escapeHtml(f.id)}" onclick="openProModal(this, 'feature_gate', null, 'chip.${escapeHtml(f.id)}')">${escapeHtml(T('topbar.get_pro', 'Get Pro'))}</button>`
        : '';
      el.innerHTML = proNoteHtml(text) + doorBtn;
      const w = (el.dataset.proWhen || '').split('=');
      const sel = w[0] ? document.getElementById(w[0]) : null;
      const vals = (w[1] || '').split(',').filter(Boolean);
      let hide = !!(sel && vals.length && !vals.includes(sel.value));
      if (!hide && f.id === 'h3-image-ultra' && typeof imgStudioEngineStatus === 'function') {
        const u = (imgStudioEngineStatus() || {}).h3image_ultra_inline;
        if (u && (u.fits_mac === false || (u.pro_locked && u.pro_reason === 'not_in_this_install'))) hide = true;
      }
      el.hidden = hide;
    } else {
      const rn = !on && globalThis.proRenewalNotice && globalThis.proRenewalNotice.state === 'expired' ? globalThis.proRenewalNotice : null;
      if (rn) {
        const url = _safeRenewUrl(rn.renew_url);
        const cta = T('settings.renew_with_wechat', 'Renew with WeChat');
        if (el.closest('button, label')) {
          el.innerHTML = `<span class="pro-renew-inline" role="link" tabindex="0">${escapeHtml(cta)}</span>`;
          const sp = el.querySelector('.pro-renew-inline');
          if (sp) {
            const openRenew = ev => {
              ev.preventDefault(); ev.stopPropagation();
              proUiEvent({ where: 'china_renew', action: 'get' });
              window.open(url, '_blank', 'noopener,noreferrer');
            };
            sp.addEventListener('click', openRenew);
            sp.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') openRenew(ev); });
          }
        } else {
          el.innerHTML = `<a class="pro-renew-inline" href="${escapeHtml(url)}" data-plan="year_cny_wechat" data-pro-lang="zh" data-utm-campaign="upgrade" data-utm-content="china-renew" data-pro-door="renew.china" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(cta)}</a>`;
        }
        el.classList.remove('pro-on');
        el.classList.add('pro-renew-tag');
        el.title = T('settings.your_year_of_pro_ended_on', 'Your year of Pro ended on {date}', {date: rn.expires_date || ''}) + ' · ' + cta;
      } else {
        el.textContent = on ? 'Pro ✓' : 'Pro';
        el.classList.toggle('pro-on', on);
        el.classList.remove('pro-renew-tag');
        el.title = text;
      }
    }
  });
}
document.addEventListener('change', e => {
  if (e.target && e.target.id && document.querySelector(`[data-pro-when^="${e.target.id}="]`)) proMarksApply();
});
function proFeatureListHtml() {
  const on = proIsOn();
  const rn = !on && globalThis.proRenewalNotice && globalThis.proRenewalNotice.state === 'expired' ? globalThis.proRenewalNotice : null;
  const tagHtml = () => {
    if (rn) {
      const url = _safeRenewUrl(rn.renew_url);
      const cta = T('settings.renew_with_wechat', 'Renew with WeChat');
      return `<span class="pro-tag pro-renew-tag"><a class="pro-renew-inline" href="${escapeHtml(url)}" data-plan="year_cny_wechat" data-pro-lang="zh" data-utm-campaign="upgrade" data-utm-content="china-renew" data-pro-door="renew.china" target="_blank" rel="noopener">${escapeHtml(cta)}</a></span>`;
    }
    return `<span class="pro-tag${on ? ' pro-on' : ''}">${on ? 'Pro ✓' : 'Pro'}</span>`;
  };
  // The LTX speed-up's line states exactly when it runs, from pro_perks.json (GET /pro/window ltx_applies_when).
  const when = globalThis.proLtxAppliesWhen || '';
  const lineOf = f => (f.id === 'ltx-faster' && when)
    ? T('settings.ltx_faster_line_when', 'LTX-2.5 clips render with less waiting. On by default: {when} Switch it off for any render.', {when: when})
    : f.line;
  const item = f => `<li><p class="pro-feature-name">${escapeHtml(f.name)}${f.id ? tagHtml() : ''}</p>`
    + `<p class="pro-feature-line">${escapeHtml(lineOf(f))}</p>`
    + (f.where ? `<p class="pro-feature-where">${T('settings.where', 'Where:')} <b>${escapeHtml(f.where)}</b></p>` : '') + '</li>';
  // Released perks from pro_perks.json (GET /pro/window) that this list does not carry yet, with their conditions.
  const known = new Set(PRO_FEATURES.map(f => f.id).concat(['ai-fill', 'ming-design-faster-high']));  // High is in Faster Ming-Image's own line
  const extra = ((proWindowDoc && proWindowDoc.perks) || []).filter(p => p && p.id && !known.has(p.id)).map(p => {
    const cond = [p.mac_app_only ? T('settings.pro_perk_mac_app_only', 'Mac app only.') : '',
                  p.min_ram_gb ? T('settings.pro_perk_min_ram', 'Macs with {gb} GB or more.', {gb: p.min_ram_gb}) : '',
                  p.small_mac_below_gb ? T('settings.pro_perk_under_gb', 'On Macs under {gb} GB: 5 s picture to video in landscape.', {gb: p.small_mac_below_gb}) : '',
                  p.applies_when || ''].filter(Boolean).join(' ');
    return { id: p.id, name: p.name, line: (p.now || p.name) + (cond ? ' ' + cond : ''), where: p.where };
  });
  return '<ul class="pro-feature-list">' + PRO_FEATURES.concat(extra).map(item).join('') + item(PRO_SUPPORT) + '</ul>';
}
let proVersion = '';
function proFeatureListRender() {
  if (!proVersion) {   // asked once, the first time a list opens (the version pill reads the same route)
    proVersion = ' ';
    fetch('/version', { cache: 'no-store' }).then(r => r.json())
      .then(v => { proVersion = (v && v.local_version) || ' '; proFeatureListRender(); }).catch(() => {});
  }
  const ver = proVersion.trim();
  const on = proIsOn();
  const title = document.getElementById('yourProTitle');
  if (title) title.textContent = on ? T('settings.your_pro', 'Your Pro') : T('settings.what_pro_turns_on', 'What Pro turns on');
  const lead = document.getElementById('yourProLead');
  if (lead) lead.textContent = on
    ? T('settings.your_licence_turns_these_on', 'Your licence turns these on') + (ver ? T('settings.in_phosphene', ' in Phosphene ') + ver : '') + '.'
    : T('settings.a_pro_licence_turns_these', 'A Pro licence turns these on') + (ver ? T('settings.in_phosphene', ' in Phosphene ') + ver : '') + T('settings.everything_else_stays_free', '. Everything else stays free.');
  const buy = document.getElementById('yourProBuy');
  if (buy) buy.hidden = on;
  const yp = document.getElementById('yourProList'); if (yp) yp.innerHTML = proFeatureListHtml();
  const pw = document.getElementById('proFeatureList'); if (pw) pw.innerHTML = proOnlyListHtml();
  const pm = document.getElementById('proModal'); if (pw && pm && pm.style.display !== 'none') proMediaWatch();
}
// The Pro window's "Only in Pro" gallery (v3, Mr Bizarro 28 Nov 2026: "images illustrating the different things
// free does not have"). What Free does not have at all, each with a clip or picture of our own output: References
// (the talk show made from three pictures), voices in References, Re-voice, AI fill for Make it vertical, Crisper
// detail (the same shot off and on). The speed-ups have their own cards above, picture-model perks stay on the
// website's list and the iPhone app has its own card, so none of them repeats here. A released perk from
// pro_perks.json that no list carries yet is still added (as text) with its conditions.
// 5.0.96: Faster Ming-Image (both sizes) is a speed-up of a model Free has, so it stays out of 'What only Pro can do' (v5 as approved).
const PRO_WINDOW_SKIP = new Set(['ltx-faster', 'ltx-fast-draft', 'h3-faster', 'ph3-image-fast-pro', 'ai-fill', 'remote', 'ming-design-faster', 'ming-design-faster-high']);
const PRO_WINDOW_FIRST = { name: T('settings.new_features_first', 'New features first'), line: T('settings.new_features_first_line', 'New Pro features arrive in your updates as they are finished, at no extra cost.') };
// Our own renders only (assets/pro/window and the What's new clips already in the Studio): small, lazy, muted.
const PRO_WINDOW_MEDIA = {
  'h3-references': { video: '/assets/pro/window/references.mp4', poster: '/assets/pro/window/references.webp', shape: 'square', sound: true,
    cap: T('pro.media_references', 'Three pictures in, one Hailuo H3 scene out.') },
  'h3-reference-voices': { video: '/assets/pro/window/voices.mp4', poster: '/assets/pro/window/voices.webp', sound: true,
    cap: T('pro.media_voices', 'Two characters, each speaking in a saved voice.') },
  'grade': { video: '/assets/pro/window/grade.mp4', poster: '/assets/pro/window/grade.webp',
    cap: T('pro.media_grade', 'The same clip: as it came out, then after one press.') },
  'cinema-stage': { video: '/assets/pro/window/cinema.mp4', poster: '/assets/pro/window/cinema.webp',
    cap: T('proDoor.cinema.film', 'Flat photos become a room you can walk around in') },
  'agent-mode': { video: '/assets/pro/window/agent.mp4', poster: '/assets/pro/window/agent.webp',
    cap: T('agentMode.sc.video', 'Phosphene driven from a chat') },
  'revoice': { video: '/assets/pro/window/revoice.mp4', poster: '/assets/pro/window/revoice.webp', sound: true,
    cap: T('pro.media_revoice', 'A finished clip, its line in another voice.') },
  'vertical-ai-fill': { video: '/assets/whats_new/vertical_ai.mp4', poster: '/assets/whats_new/vertical_ai.jpg', shape: 'tall',
    cap: T('pro.media_vertical', 'A wide clip, painted to full height.') },
  'ltx-crisper-detail': { img: '/assets/pro/window/crisper.webp', shape: 'wide',
    cap: T('pro.media_crisper', 'The same LTX-2.5 shot: Free, then Pro with Crisper detail.') },
};
const PRO_WINDOW_ORDER = ['h3-references', 'grade', 'cinema-stage', 'agent-mode', 'vertical-ai-fill', 'h3-reference-voices', 'revoice', 'ltx-crisper-detail'];
function proOnlyListHtml() {
  const isPicture = id => /image/.test(id || '') || /^ph3-/.test(id || '');
  const known = new Set(PRO_FEATURES.map(f => f.id));
  const list = PRO_FEATURES.filter(f => !PRO_WINDOW_SKIP.has(f.id) && !isPicture(f.id)).map(f => ({ id: f.id, name: f.name, line: f.line }));
  const extra = ((proWindowDoc && proWindowDoc.perks) || [])
    .filter(p => p && p.id && !known.has(p.id) && !PRO_WINDOW_SKIP.has(p.id) && !isPicture(p.id) && p.kind !== 'speed-up')
    .map(p => {
      const cond = [p.mac_app_only ? T('settings.pro_perk_mac_app_only', 'Mac app only.') : '',
                    p.min_ram_gb ? T('settings.pro_perk_min_ram', 'Macs with {gb} GB or more.', {gb: p.min_ram_gb}) : '',
                    p.applies_when || ''].filter(Boolean).join(' ');
      return { id: p.id, name: p.name, line: (p.now || p.name) + (cond ? ' ' + cond : '') };
    });
  const all = list.concat(extra);
  const rank = f => { const i = PRO_WINDOW_ORDER.indexOf(f.id); return i < 0 ? 99 : i; };
  const withMedia = all.filter(f => PRO_WINDOW_MEDIA[f.id]).sort((x, y) => rank(x) - rank(y));
  const textOnly = all.filter(f => !PRO_WINDOW_MEDIA[f.id]).concat([PRO_WINDOW_FIRST, PRO_SUPPORT]);
  const media = m => m.img
    ? `<img src="${escapeHtml(m.img)}" alt="" loading="lazy" decoding="async">`
    : `<video data-src="${escapeHtml(m.video)}" poster="${escapeHtml(m.poster)}" muted loop playsinline preload="none" aria-hidden="true"></video>`;
  const tile = (f, i) => {
    const m = PRO_WINDOW_MEDIA[f.id];
    return `<li class="pro-tile${i === 0 ? ' pro-tile-lead' : ''}" data-perk="${escapeHtml(f.id)}" data-shape="${escapeHtml(m.shape || '')}">`
      + `<figure class="pro-tile-media">${media(m)}`
      + (m.sound ? `<button type="button" class="pro-tile-sound" aria-pressed="false">${escapeHtml(T('pro.media_sound_on', 'Sound on'))}</button>` : '')
      + `<figcaption>${escapeHtml(m.cap)}</figcaption></figure>`
      + `<div class="pro-tile-text"><p class="pro-feature-name">${escapeHtml(f.name)}</p><p class="pro-feature-line">${escapeHtml(f.line)}</p></div></li>`;
  };
  const item = f => `<li${f.id ? ` data-perk="${escapeHtml(f.id)}"` : ''}><p class="pro-feature-name">${escapeHtml(f.name)}</p><p class="pro-feature-line">${escapeHtml(f.line)}</p></li>`;
  return '<ul class="pro-gallery">' + withMedia.map(tile).join('') + '</ul>'
    + '<ul class="pro-feature-list pro-only-list">' + textOnly.map(item).join('') + '</ul>';
}
// A talking example's "Sound on": that clip plays with sound from the start; every other clip in the window stays muted.
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('#proModal .pro-tile-sound') : null;
  if (!b) return;
  const vid = b.parentElement && b.parentElement.querySelector('video');
  if (!vid) return;
  const on = vid.muted;
  document.querySelectorAll('#proModal .pro-tile-sound').forEach(o => {
    const v = o.parentElement && o.parentElement.querySelector('video');
    if (v && v !== vid) v.muted = true;
    o.setAttribute('aria-pressed', 'false'); o.textContent = T('pro.media_sound_on', 'Sound on');
  });
  if (vid.dataset.src && !vid.getAttribute('src')) vid.src = vid.dataset.src;
  vid.muted = !on;
  if (on) { try { vid.currentTime = 0; } catch (_) {} vid.play().catch(() => {}); }
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.textContent = on ? T('pro.media_sound_off', 'Sound off') : T('pro.media_sound_on', 'Sound on');
});
function openYourPro(ev) {
  if (ev) { ev.preventDefault(); ev.stopPropagation(); }
  const modal = document.getElementById('yourProModal');
  if (!modal || modal.style.display !== 'none') return;
  proFeatureListRender();
  modal.style.display = 'flex';
  modal.querySelector('.dlg').focus({preventScroll: true});
}
function closeYourPro() {
  const modal = document.getElementById('yourProModal');
  if (modal) modal.style.display = 'none';
}
// Settings > Pro on Pinokio: the Studio takes the licence key itself (pro_licence.py).
function proLicenceShow(doc) {
  const st = document.getElementById('proLicenceState'); if (!st) return;
  const lic = (doc && doc.licence) || doc || {};
  const pro = !!(doc && (doc.pro_status ? doc.pro_status.active : doc.active)) || !!lic.pro;
  const via = lic.via;
  let msg = (doc && doc.message) || lic.note || '';
  if (!msg) msg = pro ? (via === 'app' ? T('settings.pro_is_on_through_the', 'Pro is on through the Phosphene Mac app on this Mac.') : T('settings.pro_is_on_for_this', 'Pro is on for this Mac.')) : T('settings.free_paste_the_licence_key', 'Free. Paste the licence key from your purchase email to turn Pro on.');
  st.textContent = msg;
  st.dataset.on = pro ? '1' : '';
  // The short window's licence row asks "Already have a licence?" itself; the plain Free line is not repeated
  // above it. An answer (a refused key, a stopped pass, Pro on) is always shown.
  st.hidden = !pro && !lic.licensed && !(doc && doc.message) && !lic.note;
  if (doc && (Object.prototype.hasOwnProperty.call(doc, 'renewal_notice') || Object.prototype.hasOwnProperty.call(lic, 'renewal_notice'))) {
    globalThis.proRenewalNotice = doc.renewal_notice || lic.renewal_notice || null;
    proRenewalNoticeRender(globalThis.proRenewalNotice);
  }
  const own = !!lic.licensed;
  // The key box is hidden only when this Studio already holds its own working licence; borrowed Pro (the Mac app's pass) keeps it.
  document.getElementById('proLicenceForm').hidden = pro && own;
  const restore = document.getElementById('proLicenceRestore'); if (restore) restore.hidden = pro && own;
  document.getElementById('proLicenceActions').hidden = !own;
}
async function proLicenceLoad() {
  try { const r = await fetch('/pro/licence', { cache: 'no-store' }); if (r.ok) { const l = await r.json(); proLicenceShow({ licence: l }); return l; } } catch (_) {}
  return null;
}
async function proLicencePost(path, body) {
  const go = document.getElementById('proLicenceGo'); if (go) go.disabled = true;
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body || '' });
    const d = await r.json(); proLicenceShow(d);
    if (d.ok || d.licence_changed !== false) await proStatusRefresh();
    return d;
  } catch (_) { proLicenceShow({ message: T('settings.could_not_reach_the_studio', 'Could not reach the Studio.') }); } finally { if (go) go.disabled = false; }
}
// In the Mac app the app itself keeps the licence: the Studio's /pro/activate answers 404 there, so a key pasted
// in this window used to do nothing visible (support ticket DFA97GWC, 30 Nov 2026: "I pasted it ... clicked turn
// on pro. But... nothing happens"). Hand the key to the app's own Pro screen instead: copy it, open that screen,
// and say so next to the box.
async function proLicenceMacAppHandoff(inp, key) {
  if (key) { try { await navigator.clipboard.writeText(key); } catch (_) {} }
  inp.value = '';
  let opened = false;
  try { window.webkit.messageHandlers.phosphene.postMessage({ type: 'openPro' }); opened = true; } catch (_) { opened = false; }
  proLicenceShow({ message: opened
    ? T('settings.mac_app_licence_opened', 'The Phosphene Pro window just opened. Your key is copied; paste it there and click Turn on Pro.')
    : T('settings.mac_app_licence_menu', 'Your key is copied. In the Mac app menu bar, choose Phosphene > Phosphene Pro… and paste it there.') });
  const st = document.getElementById('proLicenceState'); if (st) { st.hidden = false; st.scrollIntoView({ block: 'nearest' }); }
}
// Mac app 5.0.99+: the app takes the key itself (NativeBridge "activatePro") and answers with phosProActivated({ok,
// message}), so one click turns Pro on (owner, 30 Nov 2026: pasting the key here opened the app's Pro window and asked
// for it again). An older app has no such message: it keeps the copy-and-open hand-off above.
function proLicenceAppActivates() {
  return Array.isArray(globalThis.__phosNativeCaps) && globalThis.__phosNativeCaps.includes('activatePro');
}
let proLicenceAppWait = null;
function proLicenceAppActivate(inp, key) {
  const go = document.getElementById('proLicenceGo'); if (go) go.disabled = true;
  clearTimeout(proLicenceAppWait);
  proLicenceAppWait = setTimeout(() => { if (go) go.disabled = false; }, 90000);
  try { window.webkit.messageHandlers.phosphene.postMessage({ type: 'activatePro', key: key }); }
  catch (_) { clearTimeout(proLicenceAppWait); if (go) go.disabled = false; return proLicenceMacAppHandoff(inp, key); }
}
globalThis.phosProActivated = async function (r) {
  clearTimeout(proLicenceAppWait);
  const go = document.getElementById('proLicenceGo'); if (go) go.disabled = false;
  const inp = document.getElementById('proLicenceKey');
  if (r && r.ok) {
    if (inp) inp.value = '';
    proUiEvent({where: 'pro_modal', action: 'activated', from: proLicenceFrom});
    proLicenceShow({ active: true, licence: { pro: true, via: 'app' } });
    try { await proStatusRefresh(); } catch (_) {}
  } else {
    proLicenceShow({ message: (r && r.message) || T('settings.free_paste_the_licence_key', 'Free. Paste the licence key from your purchase email to turn Pro on.') });
  }
  const st = document.getElementById('proLicenceState'); if (st) { st.hidden = false; st.scrollIntoView({ block: 'nearest' }); }
};
async function proLicenceActivate(ev) {
  ev.preventDefault();
  const inp = document.getElementById('proLicenceKey'); const key = inp.value.trim();
  if (!key) return;
  if (typeof isMacApp === 'function' && isMacApp()) {
    proUiEvent({where: 'pro_modal', action: 'key'});
    return proLicenceAppActivates() ? proLicenceAppActivate(inp, key) : proLicenceMacAppHandoff(inp, key);
  }
  proUiEvent({where: 'pro_modal', action: 'key'});
  const d = await proLicencePost('/pro/activate', 'key=' + encodeURIComponent(key));
  const st = document.getElementById('proLicenceState'); if (st && !st.hidden) st.scrollIntoView({ block: 'nearest' });
  if (d && d.ok) {
    inp.value = '';
    // Which way the key came in (fixed words only, never the key): row, topbar, entry or paste.
    proUiEvent({where: 'pro_modal', action: 'activated', from: proLicenceFrom});
  }
}
const proLicenceRefresh = () => proLicencePost('/pro/refresh');
const proLicenceDeactivate = () => proLicencePost('/pro/deactivate');
// ---- Single price source (14 Dec 2026): server BOOT.pro_prices + GET /pro/window.prices ---------------
// Fallback switches at 29 Dec 2026 00:00 UTC (the site and the licence server use the same clock) so an offline/cached page never shows
// pre-change prices after 28 Dec 23:59 UTC.
const PRO_PRICE_SWITCH_MS = Date.parse('2026-12-29T00:00:00Z');
function proFallbackPrices(nowMs = Date.now()) {
  if (nowMs >= PRO_PRICE_SWITCH_MS) {
    return {
      phase: 'after', currency: 'USD',
      monthly: 19, yearly: 149, yearly_per_month: 12, yearly_save: 79,
      three_year: 299, three_year_years: 3, three_year_per_month: 8, three_year_kind: 'founding',
      founding_cny: null, year_cny_wechat: null, cny_confirmed: false, source: 'fallback',
    };
  }
  return {
    phase: 'before', currency: 'USD',
    monthly: 15, yearly: 120, yearly_per_month: 10, yearly_save: 60,
    three_year: 199, three_year_years: 3, three_year_per_month: 6, three_year_kind: 'founding',
    founding_cny: 1330, year_cny_wechat: 668, cny_confirmed: true, source: 'fallback',
  };
}
function proValidPrices(p) {
  // A page left open over the price change must not keep showing the old prices.
  if (p && p.phase === 'before' && Date.now() >= PRO_PRICE_SWITCH_MS) return false;
  return !!(p && typeof p === 'object'
    && Number(p.monthly) > 0 && Number(p.yearly) > 0 && Number(p.three_year) > 0);
}
function proCurrentPrices(override) {
  if (proValidPrices(override)) return override;
  if (typeof proWindowDoc !== 'undefined' && proWindowDoc && proValidPrices(proWindowDoc.prices)) return proWindowDoc.prices;
  if (typeof BOOT !== 'undefined' && BOOT && proValidPrices(BOOT.pro_prices)) return BOOT.pro_prices;
  return proFallbackPrices();
}
function proUsd(n) { return '$' + Math.round(Number(n)); }
function proCnyFmt(n) { return '¥' + Math.round(Number(n)).toLocaleString('en-US'); }
function proPricesApply(override) {
  const p = proCurrentPrices(override);
  const monthly = proUsd(p.monthly);
  const yearly = proUsd(p.yearly);
  const yearlyPerMo = proUsd(p.yearly_per_month != null ? p.yearly_per_month : Math.round(p.yearly / 12));
  const yearlySave = proUsd(p.yearly_save != null ? p.yearly_save : Math.max(0, p.monthly * 12 - p.yearly));
  const threeYear = proUsd(p.three_year);
  const threeYears = Number(p.three_year_years) || 3;
  const threeYearPerMo = proUsd(p.three_year_per_month != null ? p.three_year_per_month : Math.round(p.three_year / (12 * threeYears)));
  const hasCny = !!(p.cny_confirmed && Number(p.founding_cny) > 0 && Number(p.year_cny_wechat) > 0);
  const cnyThreeYear = hasCny ? proCnyFmt(p.founding_cny) : '';
  const cnyYear = hasCny ? proCnyFmt(p.year_cny_wechat) : '';

  const setPrice = (key, val) => {
    document.querySelectorAll(`#proModal [data-pro-price="${key}"]`).forEach(el => { el.textContent = val; });
  };
  setPrice('monthly', monthly);
  setPrice('yearly', yearly);
  setPrice('three_year', threeYear);
  setPrice('founding_cny', cnyThreeYear);
  setPrice('year_cny_wechat', cnyYear);

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('proSegYearly', T('proModal.seg_yearly', 'Yearly · {price}/yr', { price: yearly }));
  setText('proSegMonthly', T('proModal.seg_monthly', 'Monthly · {price}/mo', { price: monthly }));
  setText('proPlanYearlyLine', T('proModal.v2_yearly_line',
    'About {per_month} a month, {save} less than paying monthly. Renews yearly, cancel anytime.',
    { per_month: yearlyPerMo, save: yearlySave }));
  setText('proCtaYearly', T('proModal.v2_cta_yearly', 'Get Pro yearly · {price}', { price: yearly }));
  setText('proCtaMonthly', T('proModal.v2_cta_monthly', 'Get Pro monthly · {price}', { price: monthly }));

  const titleEl = document.getElementById('proPlanFoundingTitle');
  if (titleEl) {
    const planName = T('proModal.founding_name', 'Founding');
    const planSub = T('proModal.three_years_of_pro', '3 years of Pro');
    titleEl.innerHTML = `${escapeHtml(planName)} <span>${escapeHtml(planSub)}</span>`;
  }
  setText('proPlanFoundingLineUsd', T('proModal.v2_founding_line',
    'About {per_month} a month. No renewal, nothing to cancel.',
    { per_month: threeYearPerMo }));
  setText('proCtaFounding', T('proModal.become_a_founder_price', 'Become a Founder · {price}', { price: threeYear }));
  if (hasCny) {
    setText('proCtaFoundingCny', T('proModal.become_a_founder_price', 'Become a Founder · {price}', { price: cnyThreeYear }));
  }
  setText('proSafeNoSurprises', T('proModal.cancel_monthly_or_yearly', 'Cancel monthly or yearly anytime. Founding is one payment and never renews.'));
  return p;
}
// ---- The Pro window's selling half (28 Nov 2026), filled from GET /pro/window -----------------------------
// Every number comes from a file the server read (pro_speed.py: phosphene.video/data/pro-speed.json for the
// times, /stats.json for renders, the star card's count); the page only formats it. A number that cannot be
// read stays hidden; nothing falls back to a typed figure.
const proCny = () => {
  if (((typeof BOOT !== 'undefined' && BOOT.i18n && BOOT.i18n.lang) || '') !== 'zh-Hans') return false;
  if (!(proWindowDoc && (proWindowDoc.plans || []).includes('founding_cny'))) return false;
  const p = proCurrentPrices();
  return !!(p && p.cny_confirmed && Number(p.founding_cny) > 0 && Number(p.year_cny_wechat) > 0);
};
function proFmtNum(n) { return Math.floor(Number(n)).toLocaleString('en-US'); }
function proFmtTime(sec) {
  const s = Math.round(Number(sec) || 0);
  const m = Math.floor(s / 60), r = s % 60;
  if (m <= 0) return T('pro.time_s', '{s} s', {s: r});
  return r ? T('pro.time_m_s', '{m} min {s} s', {m: m, s: r}) : T('pro.time_m', '{m} min', {m: m});
}
function proProofRender(proof) {
  const box = document.getElementById('proProof');
  if (!box) return;
  const set = (key, text) => {
    const row = box.querySelector(`[data-proof="${key}"]`);
    if (!row) return;
    row.hidden = !text;
    if (text) row.querySelector('dd').textContent = text;
  };
  const p = proof || {};
  set('renders', p.renders > 0 ? proFmtNum(p.renders) : '');
  // Rounded down to the hundred with a "+", like the pricing page; under 100 it is not shown.
  const macs = Math.floor((Number(p.macs) || 0) / 100) * 100;
  set('macs', macs > 0 ? proFmtNum(macs) + '+' : '');
  set('stars', p.stars > 0 ? proFmtNum(p.stars) : '');
}
// ---- The value half (v2, 28 Nov 2026): LTX faster, Hailuo H3 faster, coming next, only in Pro, the iPhone app.
// Times are pro_perks.json's measured pairs (GET /pro/window value). "On your Mac" lines come only from
// pro-speed.json rows the server kept for this chip, memory and install (pro_speed.rows_for_mac), with the asterisk.
function proBarsHtml(free_s, pro_s, star = false) {
  const pct = Math.max(4, Math.min(100, Math.round(100 * pro_s / free_s)));
  return `<div class="pro-ym-bars">`
    + `<span class="pro-ym-label">${T('pro.free', 'Free')}</span><span class="pro-race-bar"><i style="width:100%"></i></span><span class="pro-ym-time">${escapeHtml(proFmtTime(free_s))}</span>`
    + `<span class="pro-ym-label pro-ym-pro">Pro${star ? '*' : ''}</span><span class="pro-race-bar pro-ym-probar"><i style="width:${pct}%"></i></span><span class="pro-ym-time pro-ym-pro">${escapeHtml(proFmtTime(pro_s))}</span>`
    + `</div>`;
}
function proMacLineHtml(row, mac) {
  if (!row || !(row.free_s > row.pro_s && row.pro_s > 0)) return '';
  const kind = row.kind === 'measured' ? T('pro.kind_measured', 'measured') : T('pro.kind_estimate', 'estimate');
  return `<p class="pro-vmac" data-kind="${escapeHtml(row.kind || '')}"><b>${escapeHtml(T('pro.v2_on_your_mac', 'On your Mac ({chip}, {gb} GB):', {chip: mac.chip, gb: mac.ram_gb}))}</b> `
    + escapeHtml(T('pro.v2_mac_pair', 'Free {free}, Pro* {pro}', {free: proFmtTime(row.free_s), pro: proFmtTime(row.pro_s)}))
    + ` <span class="pro-ym-kind">${escapeHtml(kind)}</span>`
    + (typeof proWindowDoc !== 'undefined' && proWindowDoc && proWindowDoc.sample ? ' <span class="pro-ym-kind pro-sample" translate="no">SAMPLE</span>' : '') + `</p>`;
}
function proPairHtml(it, macRow, mac, tag) {
  return `<div class="pro-vpair" data-perk="${escapeHtml(it.id)}">`
    + '<p class="pro-ym-name">' + escapeHtml(it.name) + (tag ? '<span class="pro-ym-kind pro-vtag">' + escapeHtml(tag) + '</span>' : '') + '</p>'
    + proBarsHtml(it.free_s, it.pro_s) + proMacLineHtml(macRow, mac) + `</div>`;
}
function proCondText(items) {
  const app = items.length && items.every(i => i.mac_app_only);
  const gb = Math.max(0, ...items.map(i => Number(i.min_ram_gb) || 0));
  if (app && gb) return T('pro.v2_cond_app_gb', 'In the Mac app, on Macs with {gb} GB or more.', {gb: gb});
  if (app) return T('pro.v2_cond_app', 'In the Mac app.');
  if (gb) return T('pro.v2_cond_gb', 'On Macs with {gb} GB or more.', {gb: gb});
  return '';
}
function proValueRender(doc) {
  const d = doc || {};
  const v = d.value || {};
  const mac = d.mac || {};
  const macRows = {};
  if (mac.chip && mac.ram_gb) (d.rows || []).forEach(r => { if (r && r.perk) macRows[r.perk] = r; });
  const pinokioNote = items => (mac.install === 'pinokio' && items.some(i => i.mac_app_only))
    ? ' ' + T('pro.v2_pinokio_hint', 'You are using Phosphene in Pinokio: this speed-up runs in the Phosphene Mac app.') : '';
  let shownMac = false;
  const group = (box, items, tagOf) => {
    const ok = (items || []).filter(i => i && i.free_s > i.pro_s && i.pro_s > 0);
    const el = document.getElementById(box);
    if (!el) return ok;
    el.hidden = !ok.length;
    const pairs = el.querySelector('.pro-vpairs');
    if (pairs) pairs.innerHTML = ok.map(i => { if (macRows[i.id]) shownMac = true; return proPairHtml(i, macRows[i.id], mac, tagOf(i)); }).join('');
    return ok;
  };
  // (a) LTX: Faster LTX clips (on by default) and Fast draft.
  const ltx = group('proValueLtx', v.ltx, i => i.id === 'ltx-faster' ? T('pro.v2_on_by_default', 'on by default') : '');
  const ltxNote = document.getElementById('proValueLtxNote');
  if (ltxNote && ltx.length) {
    const machine = ltx[0].machine || '';
    const when = globalThis.proLtxAppliesWhen || (ltx.find(i => i.applies_when) || {}).applies_when
      || T('pro.v2_ltx_when', 'Faster LTX clips run on Balanced clips up to 10 seconds at 1024x576 or smaller, without characters, added styles, HDR, Inspire or a speed preset. Fast draft makes a different take of the same scene, for trying ideas.');
    ltxNote.textContent = T('pro.v2_measured_same', 'Measured on {machine}, same clip and seed.', {machine: machine})
      + ' ' + proCondText(ltx) + ' ' + when + pinokioNote(ltx);
  }
  // (b) Hailuo H3: the measured race.
  const h3 = group('proValueH3', v.h3, i => {
    const pct = Math.round(100 * (1 - i.pro_s / i.free_s));
    return T('pro.race_less_short', '{pct}% less waiting', {pct: pct});
  });
  const h3Note = document.getElementById('proValueH3Note');
  if (h3Note && h3.length) {
    h3Note.textContent = T('pro.v2_measured_prompt', 'Measured on {machine}, same prompt and seed.', {machine: h3[0].machine || ''})
      + ' ' + T('pro.v2_h3_clip', '5-second picture-to-video clips.') + ' ' + proCondText(h3)
      + ' ' + T('pro.v2_h3_longer', 'Longer Hailuo H3 clips run at Free speed for now.') + pinokioNote(h3);
  }
  // (b2) Hailuo H3's two Pro drafts (owner, 28 Nov 2026: "you should have both options"), side by side, each with
  // its own status from pro_perks.json: "in Pro now" only when released in this Studio, otherwise "coming".
  const drafts = (v.h3_drafts || []).filter(i => i && i.name);
  const dBox = document.getElementById('proH3Drafts');
  if (dBox) {
    dBox.hidden = !drafts.length;
    if (!drafts.length && h3.length === 0) document.getElementById('proValueH3').hidden = true;
    if (drafts.length) document.getElementById('proValueH3').hidden = false;
    document.getElementById('proH3DraftList').innerHTML = drafts.map(i => {
      const time = i.pro_s > 0 ? proFmtTime(i.pro_s) : '';
      const vs = i.free_s > i.pro_s && i.pro_s > 0 ? T('pro.v3_draft_instead', 'instead of {free} for today\'s draft', {free: proFmtTime(i.free_s)}) : '';
      const tag = i.released ? T('pro.v3_in_pro_now', 'in Pro now') : T('pro.v2_coming', 'coming');
      return `<li class="pro-draft" data-perk="${escapeHtml(i.id)}" data-released="${i.released ? '1' : ''}">`
        + `<p class="pro-ym-name">${escapeHtml(i.name)}<span class="pro-ym-kind ${i.released ? 'pro-vtag' : 'pro-vtag-next'}">${escapeHtml(tag)}</span></p>`
        + (time ? `<p class="pro-draft-time"><b>${escapeHtml(time)}</b> <span>${escapeHtml(T('pro.v3_draft_per_clip', 'for a 5-second draft'))}</span></p>` : '')
        + (vs ? `<p class="pro-vline">${escapeHtml(vs)}</p>` : '')
        + (proCondText([i]) ? `<p class="pro-vline">${escapeHtml(proCondText([i]))}</p>` : '')
        + `</li>`;
    }).join('');
    const dNote = document.getElementById('proH3DraftNote');
    const machine = (drafts.find(i => i.machine) || {}).machine || '';
    const anyComing = drafts.some(i => !i.released);
    if (dNote) {
      dNote.hidden = !drafts.length;
      dNote.textContent = (machine ? T('pro.v3_drafts_measured', 'Times from our own tests on {machine}.', {machine: machine}) + ' ' : '')
        + (anyComing ? T('pro.v3_drafts_coming', 'A draft marked coming is not in this version yet; it arrives in an update, included in Pro.') : '');
    }
  }
  const foot = document.getElementById('proYourMacFoot');
  if (foot) {
    const shown = (d.rows || []).filter(r => [...ltx, ...h3].some(i => i.id === r.perk));
    const macs = shown.filter(r => r.kind === 'estimate' && r.macs > 0).map(r => r.macs);
    foot.textContent = macs.length
      ? T('pro.asterisk', '* Based on real renders from {macs} Macs like yours and our measured Pro speed-up. Your times can differ with settings, clip length, other apps and memory pressure.', {macs: proFmtNum(Math.min(...macs))})
      : T('pro.asterisk_measured', '* Measured Pro speed-up on a Mac like yours. Your times can differ with settings, clip length, other apps and memory pressure.');
    foot.hidden = !shownMac;
  }
  // (c) Coming next in Pro: never shown as shipped.
  const next = (v.coming || []).filter(i => i && i.name);
  const nextBox = document.getElementById('proValueNext');
  if (nextBox) {
    nextBox.hidden = !next.length;
    document.getElementById('proValueNextList').innerHTML = next.map(i => {
      const pair = i.free_s > i.pro_s && i.pro_s > 0
        ? T('pro.v2_next_pair', 'about {pro} instead of {free}', {pro: proFmtTime(i.pro_s), free: proFmtTime(i.free_s)}) : '';
      const cond = proCondText([i]);
      return `<li data-perk="${escapeHtml(i.id)}"><p class="pro-ym-name">${escapeHtml(i.name)}<span class="pro-ym-kind pro-vtag-next">${escapeHtml(T('pro.v2_coming', 'coming'))}</span></p>`
        + `<p class="pro-vline">${escapeHtml([pair, cond].filter(Boolean).join('. '))}</p></li>`;
    }).join('');
  }
}
function proCnyApply() {
  const cny = proCny();
  document.querySelectorAll('#proModal .pro-cny-only').forEach(el => { el.hidden = !cny; });
  document.querySelectorAll('#proModal .pro-usd-only').forEach(el => { el.hidden = cny; });
  const plans = document.getElementById('proPlans');
  if (plans) plans.classList.toggle('pro-plans-3', cny);
  proBillingApply();
}
async function proWindowLoad() {
  const lang = (typeof BOOT !== 'undefined' && BOOT.i18n && BOOT.i18n.lang) || '';
  try {
    const r = await fetch('/pro/window?lang=' + encodeURIComponent(lang), { cache: 'no-store' });
    proWindowDoc = r.ok ? await r.json() : null;
  } catch (_) { proWindowDoc = null; }
  const d = proWindowDoc || {};
  proPricesApply(d.prices);
  proProofRender(d.proof);
  if (d.ltx_applies_when) globalThis.proLtxAppliesWhen = d.ltx_applies_when;
  proValueRender(d);
  proCnyApply();
  proFeatureListRender();
  proNewStripRender(d.newest_perks);
}
// Opened from a Founding door (opener data-pro-plan="founding", or the plan named): the Founding card glows.
function proFoundingRing(on) {
  const card = document.getElementById('proPlanFounding');
  if (card) card.classList.toggle('pro-plan-ring', !!on);
}
// Plan buttons in the in-app Pro window route to /pricing/?plan=<plan>#plans with full attribution
// (the pricing page first, never straight to checkout).
// Still checks BOOT.pro_checkout (pro_checkout.json single source of truth) so unknown plans never get a broken link.
function proCheckoutUrl(plan, opts) {
  const urls = (typeof BOOT !== 'undefined' && BOOT.pro_checkout) || {};
  const u = urls[plan];
  if (typeof u !== 'string' || !u.startsWith('https://whop.com/checkout/')) return '';
  const o = opts || {};
  const door = (typeof o.door === 'string' && o.door) ? o.door : (typeof proDoor === 'string' ? proDoor : '');
  if (typeof sitePricingUrl === 'function') {
    return sitePricingUrl({
      kind: 'buy',
      plan,
      campaign: 'get-pro',
      content: o.utmContent || 'pro-modal',
      medium: o.utmMedium || null,
      door: door || null,
    });
  }
  let seg = '';
  if (plan === 'founding_cny' || plan === 'year_cny_wechat') {
    seg = 'zh';
  } else {
    const raw = (typeof BOOT !== 'undefined' && BOOT.i18n && BOOT.i18n.lang) || '';
    const tag = String(raw).trim().replace('_', '-').toLowerCase();
    const parts = tag ? tag.split('-') : [];
    if (parts[0] === 'zh') seg = parts.slice(1).some(p => ['hant', 'tw', 'hk', 'mo'].includes(p)) ? 'zh-hant' : 'zh';
    else if (parts[0]) seg = ({de: 'de', es: 'es', fr: 'fr', it: 'it', ja: 'ja', ko: 'ko', pt: 'pt', ru: 'ru', tr: 'tr', ar: 'ar', he: 'he'})[parts[0]] || '';
  }
  const origin = globalThis.SITE_ORIGIN || ('https://' + 'phosphene.video');
  const out = new URL(origin + (seg ? '/' + seg : '') + '/pricing/');
  out.searchParams.set('plan', plan);
  out.hash = 'plans';
  if (typeof _settingsCache !== 'undefined' && _settingsCache && _settingsCache.settings
      && _settingsCache.settings.analytics_enabled === false) return out.toString();
  const base = (typeof BOOT !== 'undefined' && BOOT.site_utm) || {};
  if (base.source && base.medium) {
    out.searchParams.set('utm_source', base.source);
    out.searchParams.set('utm_medium', o.utmMedium || base.medium);
    out.searchParams.set('utm_campaign', 'get-pro');
    out.searchParams.set('utm_content', o.utmContent || 'pro-modal');
    if (door) out.searchParams.set('pro_door', door);
    const inst = (typeof BOOT !== 'undefined' && BOOT.install) || {};
    if (inst.is && inst.iv && /^[a-z0-9_.~-]{1,40}$/.test(inst.is) && ['site-match', 'pinokio-list', 'no-match', 'before-tracking'].includes(inst.iv)) {
      out.searchParams.set('is', inst.is);
      out.searchParams.set('iv', inst.iv);
    }
  }
  return out.toString();
}
function proCheckoutHrefs() {
  document.querySelectorAll('#proModal a[data-checkout-plan]').forEach(a => {
    const u = proCheckoutUrl(a.dataset.checkoutPlan);
    if (u) a.setAttribute('href', u);
  });
  document.querySelectorAll('#proModal a[data-utm-campaign]').forEach(a => {
    if (!a.dataset || a.dataset.checkoutPlan) return;
    a.dataset.proDoor = proDoor;
    if (typeof siteLinkApply === 'function') siteLinkApply(a);
  });
}
// A plan button: the Studio opens /pricing/?plan=<plan>#plans immediately via POST /pro/checkout (so macOS `open` works
// identically in the Mac app and Pinokio, and pro_click_report counts every click). A hard deadline (<= 1.2 s) ensures
// that even if the Studio route stalls or errors, the button's own /pricing/?plan=... href opens and data-busy clears.
// Middle-click (auxclick button 1) and Cmd/Ctrl/Shift/Alt-click let the browser open the tagged link directly while still
// recording the entrance count once.
const PRO_CHECKOUT_DEADLINE_MS = 1200;
async function onProCheckoutPress(e) {
  if (e.type === 'auxclick' && e.button !== 1) return;
  if (e.type === 'click' && typeof e.button === 'number' && e.button !== 0) return;
  const a = e.target && e.target.closest ? e.target.closest('a[data-checkout-plan]') : null;
  if (!a) return;
  const plan = a.dataset.checkoutPlan;
  const where = a.dataset.proWhere === 'whats_new' ? 'whats_new' : 'pro_modal';
  const utmMedium = a.dataset.utmMedium || '';
  const utmContent = a.dataset.utmContent || '';
  const door = where === 'whats_new' ? 'whats_new' : proDoor;
  const targetUrl = proCheckoutUrl(plan, { utmMedium, utmContent, door });
  if (e.type === 'auxclick' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    if (targetUrl) a.setAttribute('href', targetUrl);
    else if (a.dataset.fallbackHref) a.setAttribute('href', a.dataset.fallbackHref);
    if (typeof proUiEvent === 'function') proUiEvent({where, action: 'get', plan});
    return;
  }
  e.preventDefault();
  if (a.dataset.busy === '1') return;
  a.dataset.busy = '1';
  const lang = (typeof BOOT !== 'undefined' && BOOT.i18n && BOOT.i18n.lang) || '';
  const fallbackHref = targetUrl || a.dataset.fallbackHref || '';
  let done = false;
  let serverCounted = false;
  let timedOut = false;
  let timer = null;
  const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
  try {
    const body = new URLSearchParams({ plan, door, where });
    if (lang) body.set('lang', lang);
    if (utmMedium) body.set('utm_medium', utmMedium);
    if (utmContent) body.set('utm_content', utmContent);
    const req = fetch('/pro/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: ctrl ? ctrl.signal : undefined,
    }).then(r => (r ? r.json().catch(() => null) : null)).catch(() => null);
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true;
        try { if (ctrl) ctrl.abort(); } catch (_) {}
        resolve(null);
      }, PRO_CHECKOUT_DEADLINE_MS);
    });
    const d = await Promise.race([req, deadline]);
    if (timer) { clearTimeout(timer); timer = null; }
    if (d && d.counted) serverCounted = true;
    if (d && d.ok && d.url) {
      if (!d.opened) window.open(d.url, '_blank', 'noopener');
      done = true;
    }
  } catch (_) {
  } finally {
    if (timer) { clearTimeout(timer); timer = null; }
    // On timeout, the local POST /pro/checkout request already reached Studio and runs pro_click_report server-side;
    // only emit the client fallback event when the request failed outright without server counting.
    if (!serverCounted && !timedOut && typeof proUiEvent === 'function') proUiEvent({where, action: 'get', plan});
    if (!done && fallbackHref) {
      try { window.open(fallbackHref, '_blank', 'noopener'); done = true; } catch (_) {}
    }
    if (typeof phosToast === 'function') phosToast(done
      ? T('pro.opening_pricing', 'Opening Phosphene Pro in your browser…')
      : T('pro.checkout_unavailable', 'The page could not open. Check your internet connection, then try again.'), done ? {} : { kind: 'danger' });
    if (timedOut) {
      a.dataset.busy = '';
    } else {
      setTimeout(() => { a.dataset.busy = ''; }, PRO_CHECKOUT_DEADLINE_MS);
    }
  }
}
document.addEventListener('click', onProCheckoutPress, true);
document.addEventListener('auxclick', onProCheckoutPress, true);
// Restore Pro (a mailto) and the key form: only that the button was used is counted, never the key.
document.addEventListener('click', e => {
  const a = e.target && e.target.closest ? e.target.closest('#proModal [data-pro-action="restore"]') : null;
  if (a) proUiEvent({where: 'pro_modal', action: 'restore'});
}, true);
function closeProModal() {
  const modal = document.getElementById('proModal');
  if (modal.style.display === 'none') return;
  proUiEvent({where: 'pro_modal', action: 'close'});
  modal.style.display = 'none';
  modal.querySelectorAll('video').forEach(vid => vid.pause());
  if (proMediaObserver) { proMediaObserver.disconnect(); proMediaObserver = null; }
  if (proReturnFocus && proReturnFocus.isConnected) proReturnFocus.focus();
}

// ---- Saved files folder (Settings > Saved files) -------------------------
// Where finished videos and pictures go. The server keeps the rules
// (output_folder.py): renders are made on this Mac first, then each finished
// file is copied to the chosen folder and checked; an unplugged drive only
// means files wait on this Mac until it is back.
function outputsFolderSentence(d) {
  const iso = p => p ? `\u2066${p}\u2069` : '';
  if (!d || !d.path) {
    return T('settings.outputs_default_folder', 'Saving to the default folder: {path}', {path: iso(d && d.default_path || '')});
  }
  if (!d.reachable) {
    return T('settings.outputs_not_connected', '{folder} is not connected. New videos and pictures stay on this Mac and are copied there when it is back.', {folder: iso(d.path)});
  }
  let line = T('settings.outputs_saving_to', 'Saving new videos and pictures to {folder}', {folder: iso(d.path)});
  if (d.waiting > 0) line += ' ' + TP('settings.outputs_waiting', d.waiting, {one: '({count} file is waiting to be copied.)', other: '({count} files are waiting to be copied.)'});
  return line;
}
async function refreshOutputsFolder() {
  const cur = document.getElementById('outputsFolderCurrent');
  if (!cur) return;
  try {
    const r = await fetch('/outputs/folder');
    const d = await r.json();
    cur.textContent = outputsFolderSentence(d);
    document.getElementById('outputsFolderResetBtn').hidden = !d.path;
    const st = document.getElementById('outputsFolderStatus');
    if (st) st.textContent = d.last_error || '';
  } catch (e) { cur.textContent = ''; }
}
async function setOutputsFolder(path) {
  const st = document.getElementById('outputsFolderStatus');
  path = String(path || '').trim();
  if (!path) { st.textContent = T('settings.outputs_choose_first', 'Choose a folder first.'); return; }
  try {
    const r = await fetch('/outputs/folder/set', {method: 'POST', body: new URLSearchParams({path})});
    const d = await r.json();
    if (!r.ok) { st.textContent = d.error || T('settings.outputs_could_not_use', 'That folder could not be used.'); return; }
    st.textContent = T('settings.outputs_set_done', 'Done. New videos and pictures will be saved in {folder}.', {folder: d.path});
    refreshOutputsFolder().then(() => { st.textContent = T('settings.outputs_set_done', 'Done. New videos and pictures will be saved in {folder}.', {folder: d.path}); });
  } catch (e) { st.textContent = e.message || String(e); }
}
async function pickOutputsFolder() {
  const st = document.getElementById('outputsFolderStatus');
  st.textContent = T('settings.outputs_picker_open', 'A folder window is open. It may be behind this window.');
  try {
    const r = await fetch('/outputs/folder/pick', {method: 'POST', body: new URLSearchParams()});
    const d = await r.json();
    if (d.cancelled) { st.textContent = ''; return; }
    if (d.error || !d.path) {
      st.textContent = d.error || T('settings.outputs_picker_failed', 'The folder window could not open. Paste the folder\'s full path instead.');
      const det = document.getElementById('outputsFolderTyped'); if (det) det.open = true;
      return;
    }
    await setOutputsFolder(d.path);
  } catch (e) { st.textContent = e.message || String(e); }
}
async function resetOutputsFolder() {
  const st = document.getElementById('outputsFolderStatus');
  try {
    await fetch('/outputs/folder/reset', {method: 'POST', body: new URLSearchParams()});
    await refreshOutputsFolder();
    st.textContent = T('settings.outputs_reset_done', 'New files go to the default folder again. Files already copied stay where they are.');
  } catch (e) { st.textContent = e.message || String(e); }
}

// The 41 GB full-precision H3 copy (smaller installs, 17 Nov 2026). One row,
// one button: "Free 41 GB" while the server says it is removable, "Download
// again" once it is gone (only needed for Full (bf16)). The server decides
// every condition (h3_source_retire_status); this only draws it.
function renderH3SourceRow() {
  const row = document.getElementById('settingsH3SourceRow');
  const text = document.getElementById('settingsH3SourceText');
  const btn = document.getElementById('settingsH3SourceBtn');
  if (!row || !text || !btn) return;
  const h3s = (LAST_STATUS && LAST_STATUS.h3) || {};
  const r = h3s.source_retire || null;
  row.hidden = true;
  if (!h3s.available || !r) return;
  const dl = r.download || {};
  if (r.state === 'running' || dl.state === 'running') {
    row.hidden = false;
    btn.hidden = true;
    text.textContent = r.state === 'running'
      ? T('settings.h3_source_freeing', 'Checking the Compact engine, then freeing the space…')
      : T('settings.h3_source_downloading_size', 'Downloading the full-precision copy ({gb} GB)…', {gb: Math.round(Number(r.source_bytes || r.bytes || 0) / 1e9) || '…'});
    return;
  }
  btn.hidden = false;
  if (r.available) {
    const gb = Math.round((r.bytes || 0) / 1e9);
    row.hidden = false;
    text.textContent = T('settings.h3_source_kept', 'The {gb} GB full-precision copy is only used by Full (bf16). Removing it does not change Compact videos.', {gb});
    btn.textContent = T('settings.h3_source_free_btn', 'Free {gb} GB', {gb});
    btn.onclick = () => h3SourceRetire();
  } else if (r.reason === 'retired' || r.reason === 'no_source') {
    const gb = Math.round((r.source_bytes || 0) / 1e9);
    row.hidden = false;
    text.textContent = T('settings.h3_source_gone', 'The full-precision copy is not on this Mac. Full (bf16) needs it: {gb} GB download.', {gb});
    btn.textContent = T('settings.h3_source_download_btn', 'Download it');
    btn.onclick = () => h3SourceDownload();
  }
}

async function h3SourceRetire() {
  try {
    const r = await fetch('/h3/source/retire', { method: 'POST', body: new URLSearchParams({}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'refused');
  } catch (e) {
    const t = document.getElementById('settingsH3SourceText');
    if (t) t.textContent = String(e.message || e);
  }
}

async function h3SourceDownload() {
  if (typeof openLicence === 'function') {
    const ok = await openLicence('h3', { force: false });
    if (!ok) return;
  }
  try {
    const r = await fetch('/h3/source/download', { method: 'POST', body: new URLSearchParams({}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'refused');
  } catch (e) {
    const t = document.getElementById('settingsH3SourceText');
    if (t) t.textContent = String(e.message || e);
  }
}

Object.assign(globalThis, {
  renderH3SourceRow, h3SourceRetire, h3SourceDownload,
  proSpeedRender, proSpeedRefreshSelection, proSpeedStd720Matched, proSpeed1080Matched, proSpeed1080FrameStatus, proSpeed1080LengthChangePending, proSpeed1080UnavailableReason, proSpeedSelectionMatches,
  refreshOutputsFolder, setOutputsFolder, pickOutputsFolder, resetOutputsFolder, outputsFolderSentence, proSpeedChanged, proDraftRender,
  crisperRender, crisperChanged, crisperPrepare, mingSpeedRender, mingSpeedChanged,
  downloadFirstVideo,
  openProModal, closeProModal, proCheckoutUrl, proCurrentPrices, proPricesApply, proStatusRefresh, proAddonText, proAddonGetReady, proIsOn,
  openYourPro, closeYourPro, proMarksApply, proSpotText, proNoteHtml,
  proLicenceActivate, proLicenceRefresh, proLicenceDeactivate, proExpand, proShowPerk, proShowNew, proBackToPlans, proGoLicence, proBillingSelect,
  pushSubscription, pushToggle, pushTest,
  appearanceGet, applyAppearance, setAppearance,
  renderNotifyState, toggleNotify, askNotifyPermission,
  renderAutomaticUpdates, settingsAutomaticUpdatesChange, settingsUpdateNow, settingsUpdatesWhatsNew,
  renderEarlierVersions, openEarlierVersions, renderRolledBackLine, settingsUseVersion, settingsBackToLatest,
  updateModelsCard, dismissModelsCard, applyTierGates, openTierModal,
  closeTierModal, openBugModal, closeBugModal, submitBugReport, toggleBugDiagView, bugDiagCheckChanged, supportScreen, copyBugDiagnostics, emailBugDiagnostics, bugWhatInput,
  openSettingsModal, renderModelsDriveRows, renderGroupDirty, undoRenderSettings, settingsProOpen,
  openMacAppSettings, renderSettingsPro, modelsDriveView, toggleAnalytics, saveAnalyticsKey, clearAnalyticsKey,
  toggleSpicyMode, onTokenInput, toggleTokenVisibility, testToken,
  clearToken, closeSettingsModal, applySettings, _applyHdrPillAvailability,
  // inline-handler targets: generated markup resolves these through the
  // global scope (the v4.9.0 regression, PR #69)
  cleanupSupersededModels,
});

async function downloadFirstVideo() {
  try {
    const response = await fetch('/models/video', {method: 'POST'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Download did not start. Try again.');
    phosToast(T('settings.video_models_queued_progress_appears', 'Video models queued. Progress appears here.'));
    poll();
  } catch (e) { phosToast(e.message || String(e), {kind: 'danger'}); }
}

// The first-run chooser and Manage models live in webapp/js/models.js (the Models page).
function _h3InstallHidesLtxOffer(s, baseOk) {
  if (baseOk || !s || document.body.dataset.engine === 'h3') return false;
  let explicitLtx = false;
  try { explicitLtx = (typeof H3_ENGINE_LS_KEY === 'string' && localStorage.getItem(H3_ENGINE_LS_KEY) === 'ltx'); } catch (_) {}
  return !explicitLtx && !!(s.h3 && (s.h3.installing || (s.h3.app_install && s.h3.app_install.active)));
}
