// webapp/js/characters.js — extracted verbatim from the panel page's inline
// script block (slice 3 of docs/ARCHITECTURE.md). ES module: top-level
// declarations are module-private; the publish block at the bottom is
// the module's public surface.
// ====== Audio → Video pane ===================================================
// State for the Audio workflow tab. Routes to make_job with mode='a2v'.
// One drop-zone for audio (required) is owned here. The optional
// reference image was migrated to the shared .picker component
// (key='a2v_image') 2026-05-20 — its state lives in the hidden input
// #a2v_image, wired automatically via PICKERS.forEach(pickerWire) at
// boot, so this struct no longer carries an imagePath field.
const AUDIO_STUDIO = {
  busy: false,
  audioPath: null,      // server-side path returned by /upload
  audioName: null,      // display name for the drop-zone tag
  audioDuration: null,  // probed duration (seconds) if ffprobe returns it
  wired: false,         // init() runs once
};

// Compose shares Audio's existing queue and poll; the server supplies every ETA.
let audioModeChoice = null;
let musicBusy = false;

function musicComposeActive() {
  // Compose is ALWAYS a real surface now — installed or not. Not installed, it
  // is the place the install lives ("it kicks in when you try to use it").
  return document.body.dataset.workflow === 'audio' && audioModeChoice === 'compose';
}
function musicInit() {
  try { audioModeChoice = localStorage.getItem('phos_audio_mode'); } catch (_) {}
  if (!['compose', 'drive', 'speech'].includes(audioModeChoice)) audioModeChoice = null;
  updateMusicAvailability({ ace_music: BOOT.ace_music, music: BOOT.music, music_install: BOOT.music_install });
}
// The install task's last snapshot (/status.music_install), and whether this
// tab watched it run — "done" only earns a toast when we saw it happen.
let musicInstall = { state: 'idle', active: false };
let musicInstallSeenActive = false;
function updateMusicAvailability(s) {
  if (s && s.music) window._ENGINE_PROBES.music = s.music;
  if (s && s.music_install) {
    const was = musicInstallSeenActive;
    musicInstall = s.music_install;
    if (musicInstall.active) musicInstallSeenActive = true;
    else if (was) {
      musicInstallSeenActive = false;
      if (musicInstall.state === 'done' && typeof phosToast === 'function') {
        phosToast(T('characters.music_engine_installed_compose_is', 'Music engine installed — Compose is ready.'), { kind: 'success' });
      }
    }
  }
  const music = window._ENGINE_PROBES.music;
  const ready = !!music.available;
  if (audioModeChoice == null) audioModeChoice = ready ? 'compose' : 'drive';
  const compose = audioModeChoice === 'compose';
  // Speech (speech.js) is the third Audio surface: its own pane, its own
  // install card; this function only decides which pane is showing.
  const speech = audioModeChoice === 'speech';
  document.getElementById('audioModeGroup').hidden = false;
  document.getElementById('musicComposePane').hidden = !compose;
  document.getElementById('audioDrivePane').hidden = compose || speech;
  const speechPane = document.getElementById('speechPane');
  if (speechPane) speechPane.hidden = !speech;
  if (speech && typeof speechShow === 'function') speechShow();
  document.querySelectorAll('#audioModeGroup [data-audio-mode]').forEach(b => {
    const active = b.dataset.audioMode === audioModeChoice;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  // Not installed: the form stays visible (so you can see what you are
  // installing) but greyed, and the install panel sits on top of it.
  const pane = document.getElementById('musicComposePane');
  if (typeof aceRefresh === 'function') aceRefresh(s?.ace_music);
  if (pane) pane.classList.toggle('music-locked', !ready && !window.aceChosen?.());
  const panel = document.getElementById('musicInstallPanel');
  if (panel) {
    panel.hidden = ready && !musicInstall.active;
    if (!panel.hidden) musicInstallRender(panel, 'inline');
  }
  const modal = document.getElementById('musicInstallModal');
  if (modal && !modal.hidden) musicInstallRender(document.getElementById('musicInstallBody'), 'modal');
  musicFormChanged();
  if (document.body.dataset.workflow === 'audio') renderEngineSwitch();
}
function audioModeSet(mode) {
  audioModeChoice = ['compose', 'speech'].includes(mode) ? mode : 'drive';
  try { localStorage.setItem('phos_audio_mode', audioModeChoice); } catch (_) {}
  updateMusicAvailability();
  // Compose and Speech show the Audio chip; Video modes switch back to Videos.
  if (audioModeChoice === 'compose' || audioModeChoice === 'speech') setMainOutputsFilter('audio');
}
function musicPick(id, button) {
  document.getElementById(id).value = button.dataset.value;
  button.parentElement.querySelectorAll('.pill-btn').forEach(b => {
    b.classList.toggle('active', b === button);
    b.setAttribute('aria-pressed', String(b === button));
  });
  musicFormChanged();
}
function musicFormChanged() {
  const instrumental = document.getElementById('musicInstrumental').checked;
  document.getElementById('musicLyrics').disabled = instrumental;
  // The lyrics editor (music.js) reads that same flag and goes quiet — the
  // words stay in the boxes, they are just not used while this is on.
  if (typeof musicLyricsLock === 'function') musicLyricsLock(instrumental);
  document.getElementById('musicInstrumentalPill').classList.toggle('on', instrumental);
  const seconds = Number(document.getElementById('musicMaxSeconds').value);
  document.getElementById('musicMaxSecondsVal').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const quality = document.getElementById('musicQuality').value;
  const cfgEl = document.getElementById('musicCfg');
  if (cfgEl) {
    document.getElementById('musicCfgVal').textContent = Number(cfgEl.value).toFixed(1);
    const prec = (document.getElementById('musicPrecision') || {}).value || '8bit';
    const parts = [];
    if (Math.abs(Number(cfgEl.value) - 1) >= 0.001) parts.push(`guidance ${Number(cfgEl.value).toFixed(1)}`);
    if (prec !== '8bit') parts.push(prec);
    const sum = document.getElementById('musicAdvancedSummary');
    if (sum) sum.textContent = parts.length ? parts.join(' · ') : 'defaults';
  }
  const music = window._ENGINE_PROBES.music;
  const estimate = ((music.estimates || {})[quality] || {})[String(seconds)];
  document.getElementById('musicEstimate').textContent = estimate
    ? `≈ ${estimate.eta} at full length · estimate` : '';
  musicCoverSummary();
  musicCoverInstallCard(music);
  musicLoraRender(music);
  musicLoraInstallCard(music);
  musicLoraSummaryText();
  const btn = document.getElementById('musicGenBtn');
  btn.disabled = musicBusy || !music.capable;
  btn.title = music.available ? '' : (music.capable
    ? T('characters.the_music_engine_is_not', 'The music engine is not installed yet — click to install it')
    : `YuE2 needs ${music.min_ram_gb} GB of unified memory`);
}
function musicFormParams() {
  const instrumental = document.getElementById('musicInstrumental').checked;
  return new URLSearchParams({
    mode: 'music', engine: 'music',
    // WHICH TASK WAS CHOSEN, in words the server can check (M6-07): a cover
    // was represented only by a non-empty recording path, so Cover with the
    // path left empty was indistinguishable from Write and composed a new
    // song instead of refusing.
    music_task: (document.getElementById('musicTask') || {}).value || 'write',
    music_lyrics: instrumental ? '' : document.getElementById('musicLyrics').value,
    music_style: document.getElementById('musicStyle').value,
    music_mode: document.getElementById('musicMode').value,
    music_instrumental: instrumental ? 'on' : 'off',
    music_max_seconds: document.getElementById('musicMaxSeconds').value,
    music_seed: document.getElementById('musicSeed').value,
    music_quality: document.getElementById('musicQuality').value,
    // Cover: a path here changes the job's shape. Sent even when empty so a
    // replay of a cover job and a replay of a prompt job differ in the field
    // rather than in which fields exist.
    // Only when Cover is the task. Switching back to Write closes the cover
    // section but leaves the path in its box — and a path in the form is a
    // cover, whatever the chips say (Codex review, 2026-09-20).
    music_source_audio: (((document.getElementById('musicTask') || {}).value || 'write') === 'cover')
      ? ((document.getElementById('musicSourceAudio') || {}).value || '') : '',
    music_cover_task: (document.getElementById('musicCoverTask') || {}).value || 'melody-full',
    music_title: (document.getElementById('musicTitle') || {}).value || '',
    music_cfg_scale: musicCfgValue(),
    music_precision: (document.getElementById('musicPrecision') || {}).value || '8bit',
    // Adapters, as `id:strength` pairs. Instrumental pauses them: its own AR
    // adapter is the recipe and a second AR delta would fight it. The picks
    // stay checked in the form so turning Instrumental off brings them back.
    music_loras: instrumental ? '' : musicLoraPicks(),
  });
}

// ---- Voice & style LoRA -----------------------------------------------------
// The picker is a directory listing, not a registry: whatever is in the LoRA
// folder (and in its user/ subfolder) is pickable. State lives in the DOM —
// the checkbox and the slider ARE the selection — so a re-render has to carry
// it across rather than reset it.
// AS JSON, `[{id, strength}]` (M6-05). The picks went out as `id:strength`
// joined with commas, and an id is a FILENAME: `Voice, warm.safetensors` was
// split into two ids nobody has, both were dropped, and the song came back
// without the voice the row showed ticked. The server's parser has always
// read this JSON form, and the variation route already sends it.
function musicLoraPicks() {
  const list = document.getElementById('musicLoraList');
  if (!list) return '';
  const picks = Array.from(list.querySelectorAll('.music-lora-item'))
    .filter(row => row.querySelector('input[type="checkbox"]').checked)
    .map(row => ({ id: row.dataset.id,
                   strength: Number(Number(row.querySelector('input[type="range"]').value).toFixed(2)) }));
  return picks.length ? JSON.stringify(picks) : '';
}

function musicLoraRender(music) {
  const list = document.getElementById('musicLoraList');
  if (!list) return;
  const adapters = ((music || {}).loras || {}).adapters || [];
  // Carry the current selection across a re-render (/status polls every few
  // seconds; a slider that snapped back every poll would be unusable).
  const kept = {};
  list.querySelectorAll('.music-lora-item').forEach(row => {
    kept[row.dataset.id] = {
      on: row.querySelector('input[type="checkbox"]').checked,
      strength: row.querySelector('input[type="range"]').value,
    };
  });
  const signature = adapters.map(a => a.id).join('|');
  if (list.dataset.signature === signature && Object.keys(kept).length) {
    musicLoraSummaryText();
    return;
  }
  list.dataset.signature = signature;
  if (!adapters.length) {
    list.innerHTML = `<div class="music-lora-empty">${T('characters.no_adapters_yet', 'No adapters yet.')} ` +
      `<button type="button" class="ghost-btn" onclick="musicLoraInstall()">${T('characters.download_the_lora_pack', 'Download the LoRA pack')}</button></div>`;
    musicLoraSummaryText();
    return;
  }
  list.innerHTML = adapters.map(a => {
    const state = kept[a.id] || {};
    const strength = state.strength != null ? state.strength : '1.00';
    const branch = a.branch === 'nar' ? 'sound' : 'writing';
    return `<div class="music-lora-item${state.on ? ' active' : ''}" data-id="${charactersEscapeAttr(a.id)}">
      <label class="music-lora-head">
        <input type="checkbox" ${state.on && !a.problem ? 'checked' : ''} ${a.problem ? 'disabled' : ''} onchange="musicLoraToggled(this)">
        <span class="music-lora-name">${charactersEscapeHtml(a.name)}</span>
        <span class="music-lora-branch">${branch}</span>
      </label>
      <div class="range-strip">
        <input type="range" min="0" max="1.5" step="0.05" value="${charactersEscapeAttr(String(strength))}"
               oninput="musicLoraToggled(this)" title="${TA('characters.adapter_strength', 'Adapter strength')}">
        <span class="range-val">${Number(strength).toFixed(2)}</span>
      </div>
      ${a.note ? `<div class="hint">${charactersEscapeHtml(a.note)}</div>` : ''}
    </div>`;
  }).join('');
  musicLoraSummaryText();
}

function musicLoraToggled(el) {
  const row = el.closest('.music-lora-item');
  if (row) {
    const on = row.querySelector('input[type="checkbox"]').checked;
    row.classList.toggle('active', on);
    const value = Number(row.querySelector('input[type="range"]').value);
    row.querySelector('.range-val').textContent = value.toFixed(2);
  }
  musicFormChanged();
}

function musicLoraSummaryText() {
  const el = document.getElementById('musicLoraSummary');
  if (!el) return;
  if (document.getElementById('musicInstrumental').checked) {
    el.textContent = T('characters.paused_by_instrumental', 'paused by Instrumental');
    return;
  }
  const picks = musicLoraPicks();
  if (!picks) { el.textContent = 'off'; return; }
  const names = Array.from(document.querySelectorAll('.music-lora-item.active .music-lora-name'))
    .map(n => n.textContent);
  el.textContent = `${names.join(' · ')} @ ${JSON.parse(picks).map(p => p.strength.toFixed(2)).join(' / ')}`;
}

// Instrumental with no adapter still works — it falls back to the section-tag
// prompt that shipped in v4.16 — so this offers the upgrade, never blocks.
// A BACKGROUND DOWNLOAD SAYS WHAT IT IS DOING (M6-09). The two install cards
// used to read only the 202 that started the fetch; the next /status tick
// repainted the Download offer over it, and a fetch that then failed (a
// dropped connection, a full disk) never said so. /status now carries each
// fetch's `{running, line, error}` and this is the one painter both read.
function musicFetchCard(fetch, what, retry) {
  const f = fetch || {};
  if (f.running) {
    return `<b>Downloading ${what}…</b> <span class="hint">${charactersEscapeHtml(f.line || 'starting')}</span>`;
  }
  if (f.error) {
    return `<b>The ${what} download failed:</b> ${charactersEscapeHtml(f.error)} ` +
      `<button type="button" class="ghost-btn" onclick="${retry}()">${T('characters.try_again', 'Try again')}</button>`;
  }
  return '';
}

function musicLoraInstallCard(music) {
  const box = document.getElementById('musicLoraInstall');
  if (!box) return;
  const loras = (music || {}).loras || {};
  const wanted = document.getElementById('musicInstrumental').checked;
  if (loras.instrumental_ready || !wanted) { box.hidden = true; box.innerHTML = ''; return; }
  const mb = Math.round((loras.bytes || 0) / 1e6);
  box.hidden = false;
  box.innerHTML = musicFetchCard(loras.fetch, T('characters.music_loras', 'music LoRAs'), 'musicLoraInstall') ||
    `<b>Instrumental gets better with the music LoRA pack (~${mb} MB, once).</b> ` +
    T('characters.without_it_the_model_is', 'Without it the model is only asked in words for a track with no vocal line. ') +
    `<button type="button" class="ghost-btn" onclick="musicLoraInstall()">${T('characters.download_it', 'Download it')}</button>`;
}

async function musicLoraInstall() {
  const box = document.getElementById('musicLoraInstall');
  if (box) { box.hidden = false; box.innerHTML = T('characters.downloading_the_music_loras', 'Downloading the music LoRAs…'); }
  try {
    const r = await fetch('/music/lora/fetch', { method: 'POST' });
    const result = await r.json();
    if (!r.ok || result.error) throw new Error(result.error || 'Could not start the download');
    if (box) box.innerHTML = T('characters.downloading_the_music_loras_this', 'Downloading the music LoRAs… this runs in the background.');
  } catch (e) {
    if (box) box.innerHTML = T('characters.could_not_start_the_download', 'Could not start the download: {v}', {v: e.message || e});
  }
}

// 1.0 is the engine's own default; sending nothing for it keeps the sidecar
// honest ("cfg_scale": null = the default was used, not "1.0 was chosen").
function musicCfgValue() {
  const el = document.getElementById('musicCfg');
  if (!el) return '';
  const v = Number(el.value);
  return Math.abs(v - 1) < 0.001 ? '' : String(v);
}

// The cover section says what it is doing without being opened, the way every
// other closed section on this page does.
function musicCoverSummary() {
  const src = (document.getElementById('musicSourceAudio') || {}).value || '';
  const el = document.getElementById('musicCoverSummary');
  if (!el) return;
  if (!src.trim()) { el.textContent = 'off'; return; }
  const name = src.trim().split('/').pop();
  const task = (document.getElementById('musicCoverTask') || {}).value || 'melody-full';
  const words = {'melody-full': T('characters.melody_chords', 'melody + chords'), 'melody-vocal': T('characters.the_sung_line', 'the sung line'),
                 'full': 'everything'};
  el.textContent = `${name} · ${words[task] || task}`;
}

// The two transcription models are an opt-in download, so the section says so
// in place rather than letting a cover fail ten minutes in.
function musicCoverInstallCard(music) {
  const box = document.getElementById('musicCoverInstall');
  if (!box) return;
  const cover = (music || {}).cover || {};
  const src = (document.getElementById('musicSourceAudio') || {}).value || '';
  if (cover.ready || !src.trim()) { box.hidden = true; box.innerHTML = ''; return; }
  const gb = ((cover.bytes || 0) / 1e9).toFixed(1);
  box.hidden = false;
  box.innerHTML = musicFetchCard(cover.fetch, T('characters.cover_models', 'cover models'), 'musicCoverInstall') ||
    `<b>Covering needs two more models (~${gb} GB).</b> They read the tune off ` +
    `your recording; writing a song from a prompt never uses them. ` +
    `<button type="button" class="ghost-btn" onclick="musicCoverInstall()">${T('characters.download_them', 'Download them')}</button>`;
}

async function musicCoverInstall() {
  const box = document.getElementById('musicCoverInstall');
  if (box) box.innerHTML = T('characters.downloading_the_cover_models', 'Downloading the cover models…');
  try {
    const r = await fetch('/music/cover/install', { method: 'POST' });
    const result = await r.json();
    if (!r.ok || result.error) throw new Error(result.error || 'Could not start the download');
    if (box) box.innerHTML = T('characters.downloading_the_cover_models_this', 'Downloading the cover models… this runs in the background.');
  } catch (e) {
    if (box) box.innerHTML = T('characters.could_not_start_the_download', 'Could not start the download: {v}', {v: e.message || e});
  }
}
async function musicGenerate() {
  if (musicBusy) return;
  // Pressing Compose before the engine exists IS the request to install it.
  if (!window._ENGINE_PROBES.music.available || (typeof musicInstall === 'object' && musicInstall && musicInstall.active)) { openMusicInstallCard(); return; }
  // Simple mode does not render: it asks Gemma for the style and the words
  // and shows them in the Custom fields, because a song is minutes of this
  // Mac's GPU and nobody should spend that on a brief they have not read.
  if (typeof musicSimpleActive === 'function' && musicSimpleActive()) {
    if (typeof musicSimpleCompose === 'function') await musicSimpleCompose();
    return;
  }
  // Get the score is transcription only — a different route, no song.
  const task = (document.getElementById('musicTask') || {}).value || 'write';
  if (task === 'score') { if (typeof musicTranscribe === 'function') musicTranscribe(); return; }
  const fd = musicFormParams();
  const status = document.getElementById('musicStatus');
  if (task === 'cover' && !fd.get('music_source_audio').trim()) {
    const det = document.getElementById('musicCoverDetails');
    if (det) det.open = true;
    status.textContent = T('characters.cover_needs_a_recording_pick', 'Cover needs a recording — pick or paste the one to cover.');
    return;
  }
  if (!fd.get('music_style').trim() && !fd.get('music_lyrics').trim() && fd.get('music_instrumental') !== 'on') {
    status.textContent = T('characters.give_it_something_to_work', 'Give it something to work with — lyrics, a style description, or both.');
    return;
  }
  // A cover with no transcription models is a ten-minute job that cannot
  // succeed. Say it here, where the fix is one click away.
  if (fd.get('music_source_audio').trim() &&
      !(((window._ENGINE_PROBES.music || {}).cover || {}).ready)) {
    document.getElementById('musicCoverDetails').open = true;
    status.textContent = T('characters.covering_needs_the_two_transcription', 'Covering needs the two transcription models first.');
    return;
  }
  musicBusy = true;
  musicFormChanged();
  status.textContent = T('characters.queueing', 'Queueing…');
  try {
    // Takes: N songs from one form, each with its own seed. A fixed seed
    // applies to the first only — identical seeds would be identical songs.
    const takes = Math.max(1, Math.min(8, Number((document.getElementById('musicTakes') || {}).value) || 1));
    for (let i = 0; i < takes; i++) {
      if (i > 0) fd.set('music_seed', '-1');
      const r = await fetch('/queue/add', { method: 'POST', body: fd });
      const result = await r.json();
      if (!r.ok || result.error) throw new Error(result.error || 'Could not queue music');
    }
    status.textContent = takes > 1 ? `${takes} takes queued.` : T('characters.song_queued', 'Song queued.');
    setMainOutputsFilter('audio');
    await poll();
  } catch (e) {
    status.textContent = e.message || String(e);
  } finally {
    musicBusy = false;
    musicFormChanged();
  }
}
function useTrackInA2V(path) {
  const output = findOutputByPath(path);
  AUDIO_STUDIO.audioPath = path;
  AUDIO_STUDIO.audioName = path.split('/').pop();
  AUDIO_STUDIO.audioDuration = output ? output.clip_sec : null;
  audioModeSet('drive');
  workflowSwitch('audio');
  audioStudioRenderSlots();
  // The pane this lands on is Music video now, so the track has to land in
  // ITS song slot as well as in the One-shot form underneath — a button that
  // opens a screen and fills nothing on it reads as broken. Both, because the
  // user may well have wanted the one clip.
  if (typeof mvInit === 'function') mvInit();
  if (typeof mvPickFromLibrary === 'function') mvPickFromLibrary(path);
  phosToast(T('characters.song_loaded_drop_your_pictures', 'Song loaded — drop your pictures, then Plan the video.'));
}
// One renderer, two places: the panel on top of Compose and the modal card
// (opened by Compose, the header engine picker and Settings → Models).
function musicInstallRender(el, where) {
  if (!el) return;
  const music = window._ENGINE_PROBES.music || {};
  const inst = musicInstall || {};
  const size = T('characters.yue2_11_gb', 'YuE2, ~11 GB');
  let html;
  if (!music.capable) {
    html = `<p class="mi-lead">${T('characters.yue2_needs_about_gb_of', 'YuE2 needs about {v} GB of unified memory, so it can\'t run on this Mac. The rest of Phosphene is unaffected.', {v: escapeHtml(String(music.min_ram_gb || 16))})}</p>`;
  } else if (inst.active) {
    const pct = inst.percent || 1;
    const step = `Step ${(inst.step_index || 0) + 1} of ${inst.steps || 6} · ${escapeHtml(inst.step_label || '')}`;
    const bytes = inst.bytes_total
      ? ` · ${(inst.bytes_done / 1e9).toFixed(1)} of ${(inst.bytes_total / 1e9).toFixed(1)} GB` : '';
    html = `<p class="mi-lead"><b>${inst.state === 'stopping' ? T('characters.stopping', 'Stopping…') : T('characters.installing_the_music_engine', 'Installing the music engine…')}</b> ${pct}%</p>
      <div class="progress-bar"><div class="fill" style="width:${pct}%"></div></div>
      <p class="mi-sub">${step}${bytes}</p>
      <p class="mi-line">${escapeHtml(inst.last_line || '')}</p>
      <div class="mi-actions"><button type="button" class="danger" onclick="musicInstallStop()" ${inst.state === 'stopping' ? 'disabled' : ''}>${T('characters.stop', 'Stop')}</button>
      <span class="mi-note">${T('characters.you_can_keep_using_phosphene', 'You can keep using Phosphene. Compose unlocks by itself when it finishes.')}</span></div>`;
  } else if (music.available) {
    html = `<p class="mi-lead"><b>${T('characters.the_music_engine_is_installed', 'The music engine is installed.')}</b> ${T('characters.write_lyrics_and_a_style', 'Write lyrics and a style, then press Compose.')}</p>
      ${where === 'modal' ? '<div class="mi-actions"><button type="button" class="primary" onclick="closeMusicInstallCard();audioModeSet(\'compose\');workflowSwitch(\'audio\')">Start composing</button></div>' : ''}`;
  } else {
    const repair = !!music.repairable;
    const failed = inst.state === 'failed' && inst.error;
    const stopped = inst.state === 'stopped';
    const label = repair ? distText(T('characters.repair_music_engine_weights_kept', 'Repair music engine (weights kept)'), T('characters.set_up_the_music_engine', 'Set up the music engine')) : T('characters.install_music_engine', 'Install music engine ({size})', {size});
    const lead = repair
      ? distText(T('characters.the_yue2_weights_are_on', 'The YuE2 weights are on disk but the engine needs repair. This takes a couple of minutes and re-downloads nothing.'),
                 T('characters.the_music_engine_needs_a', 'The music engine needs a quick setup. It takes a couple of minutes and downloads nothing.'))
      : T('characters.compose_writes_a_whole_song', 'Compose writes a whole song — vocals and arrangement — from your lyrics and a style. It needs the YuE2 music engine: a one-time ~11 GB download that resumes if interrupted.');
    html = `<p class="mi-lead">${lead}</p>
      ${failed ? `<p class="mi-error">${escapeHtml(inst.error)}</p>` : ''}
      ${stopped ? '<p class="mi-sub">Install stopped. Click again to resume where it left off.</p>' : ''}
      <div class="mi-actions"><button type="button" class="primary" onclick="musicInstallStart(${repair ? "'repair'" : ''})">${escapeHtml(failed || stopped ? (repair ? T('characters.try_the_repair_again', 'Try the repair again') : T('characters.resume_install_yue2_11_gb', 'Resume install (YuE2, ~11 GB)')) : label)}</button></div>
      <p class="mi-note">Needs ${escapeHtml(String(music.min_ram_gb || 16))} GB unified memory and 14 GB free disk.${distText(T('characters.also_available_from_the_phosphene', ' Also available from the Phosphene sidebar in Pinokio.'), '')}</p>`;
  }
  el.innerHTML = html;
}
async function musicInstallStart(kind) {
  const fd = new URLSearchParams({ kind: kind === 'repair' ? 'repair' : 'install' });
  try {
    const r = await fetch('/music/install', { method: 'POST', body: fd });
    const result = await r.json().catch(() => ({}));
    if (!r.ok && !result.install) throw new Error(result.error || 'Could not start the install');
    if (result.started || result.install) musicInstall = { ...musicInstall, active: true, state: 'running', percent: 1, step_index: 0 };
  } catch (e) {
    musicInstall = { state: 'failed', active: false, error: e.message || String(e) };
  }
  updateMusicAvailability();
  if (typeof poll === 'function') poll();
}
async function musicInstallStop() {
  try { await fetch('/music/install/stop', { method: 'POST' }); } catch (_) {}
  if (typeof poll === 'function') poll();
}
function openMusicInstallCard() {
  musicInstallRender(document.getElementById('musicInstallBody'), 'modal');
  document.getElementById('musicInstallModal').hidden = false;
}
function closeMusicInstallCard() {
  document.getElementById('musicInstallModal').hidden = true;
}

// VA-01: the Video mode bar's entry point into lip-sync. The chip lives in
// #modeGroup for discoverability (it was three levels deep: Audio tab →
// Music video → a folded "One shot (audio → video)" row sharing a name with
// the unrelated One Shot tab) but the form it opens is still the Audio tab's
// one-shot composer — that form has its own submit path
// (audioStudioGenerate → mode=a2v), so this jumps rather than switching
// #genForm's mode.
function openLipSyncEntry() {
  audioModeSet('drive');
  if (typeof workflowSwitch === 'function') workflowSwitch('audio');
  const det = document.getElementById('mvOneShotDetails');
  if (det) det.open = true;
  requestAnimationFrame(() => {
    if (det) det.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
}

// ---- 4.19: Lip-sync on Hailuo H3 -------------------------------------------
// The engine row appears once the installed H3 runner can hold a soundtrack.
// LTX stays the default; the choice is remembered per browser. On H3 the
// canvas comes from H3's own quality cells (Draft / Standard / High) instead
// of free Width × Height, and the LTX-only conditioning knob folds away.
const A2V_ENGINE_KEY = 'phos_a2v_engine';
const A2V_H3_QUALITY_KEY = 'phos_a2v_h3_quality';
const A2V_H3_ORIENTATION_KEY = 'phos_a2v_h3_orientation';
globalThis.A2V_ENGINE = (() => {
  try { return localStorage.getItem(A2V_ENGINE_KEY) === 'h3' ? 'h3' : 'ltx'; } catch (e) { return 'ltx'; }
})();
globalThis.A2V_H3_QUALITY = (() => {
  try { return localStorage.getItem(A2V_H3_QUALITY_KEY) || 'high'; } catch (e) { return 'high'; }
})();
globalThis.A2V_H3_ORIENTATION = (() => {
  try { return localStorage.getItem(A2V_H3_ORIENTATION_KEY) === 'portrait' ? 'portrait' : 'landscape'; } catch (e) { return 'landscape'; }
})();

function setA2vH3Orientation(orient) {
  A2V_H3_ORIENTATION = (orient === 'portrait') ? 'portrait' : 'landscape';
  try { localStorage.setItem(A2V_H3_ORIENTATION_KEY, A2V_H3_ORIENTATION); } catch (e) {}
  renderA2vEngineRow();
  if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
}

function a2vH3Offered() {
  return typeof h3CanServe === 'function' && h3CanServe('a2v');
}

function a2vEngineActive() {
  return (A2V_ENGINE === 'h3' && a2vH3Offered()) ? 'h3' : 'ltx';
}

function setA2vEngine(id) {
  A2V_ENGINE = (id === 'h3') ? 'h3' : 'ltx';
  try { localStorage.setItem(A2V_ENGINE_KEY, A2V_ENGINE); } catch (e) {}
  renderA2vEngineRow();
  if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
}

function setA2vH3Quality(key) {
  A2V_H3_QUALITY = key;
  try { localStorage.setItem(A2V_H3_QUALITY_KEY, key); } catch (e) {}
  renderA2vEngineRow();
  if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
}

// The H3 canvases a lip-sync can use: every offered quality (not the lab
// Preview canvas).
function _a2vH3Qualities() {
  const qs = ((window._ENGINE_PROBES || {}).h3 || {}).qualities || [];
  // Not Fast HD: its Face Fix redraws the mouth the soundtrack just drove.
  // Not High · 720p: its Pro two-pass recipe takes no soundtrack (the engine refuses --audio-drive
  // there), so a lip-sync asked at 720p rendered at High 1024x576 instead (fleet report, 21 Dec 2026).
  // Native (1344x768) is the bigger lip-sync canvas.
  return qs.filter(q => q && q.offered !== false && q.key !== 'preview' && !q.fast_hd
    && !q.high_720p && q.key !== 'high_720p');
}

// A draft canvas whose add-on is not on this Mac yet: shown, but not pickable here (the add-on is
// fetched from Video's Quality row). Lip-sync on it failed with "need their add-on first".
function _a2vH3NeedsAddon(q) {
  if (!q || !q.pro_draft || typeof h3CellFor !== 'function') return false;
  const cell = h3CellFor(q.key, '5s');
  return !!(cell && (cell.needs_install || cell.available === false));
}

function renderA2vEngineRow() {
  const row = document.getElementById('a2vEngineRow');
  const det = document.getElementById('mvOneShotDetails');
  const offered = a2vH3Offered();
  if (row) row.hidden = !offered;
  const active = a2vEngineActive();
  const sceneSoundPanel = document.getElementById('audioStudioSceneSoundPanel');
  if (sceneSoundPanel) sceneSoundPanel.hidden = active !== 'ltx' || !BOOT.a2v_scene_sound_supported;
  if (det) det.dataset.a2vEngine = active;
  document.querySelectorAll('#a2vEngineGroup [data-a2v-engine]').forEach(b => {
    const on = b.dataset.a2vEngine === active;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const qg = document.getElementById('a2vH3QualityGroup');
  if (qg && offered) {
    const qs = _a2vH3Qualities();
    const usable = qs.filter(q => !_a2vH3NeedsAddon(q));
    if (usable.length && !usable.some(q => q.key === A2V_H3_QUALITY)) {
      const high = usable.find(q => q.key === 'high');
      A2V_H3_QUALITY = (high || usable[Math.min(2, usable.length - 1)]).key;
    }
    const orient = (typeof A2V_H3_ORIENTATION !== 'undefined' && A2V_H3_ORIENTATION === 'portrait') ? 'portrait' : 'landscape';
    document.querySelectorAll('#a2vH3OrientationGroup [data-a2v-h3-orientation]').forEach(b => {
      const on = b.dataset.a2vH3Orientation === orient;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const _swapCanvas = (c) => {
      const s = String(c || '');
      if (orient !== 'portrait') return s;
      const m = s.match(/^(\d+)([×x])(\d+)$/);
      return m ? `${m[3]}${m[2]}${m[1]}` : s;
    };
    const addonTip = T('a2v.h3_draft_addon_needed', 'Get this draft add-on first: Video, Hailuo H3, Quality.');
    qg.innerHTML = qs.map(q => {
      const off = _a2vH3NeedsAddon(q);
      const on = !off && q.key === A2V_H3_QUALITY;
      return `<button type="button" class="pill-btn${on ? ' active' : ''}" role="radio" aria-checked="${on}"`
        + (off ? ` disabled aria-disabled="true" title="${escapeHtml(addonTip)}"`
               : ` onclick="setA2vH3Quality('${escapeHtml(q.key)}')"`)
        + `>${escapeHtml(q.label)}<span class="sub">${escapeHtml(_swapCanvas(q.canvas))}</span></button>`;
    }).join('');
  }
}

// Minutes for an H3 lip-sync of `sec` seconds at the chosen canvas: the 5 s
// cell's own price (Fast when installed) times the windows the length needs.
function a2vH3EstimateMin(sec) {
  if (typeof h3CellFor !== 'function' || typeof h3CellEtaMin !== 'function') return null;
  const cell = h3CellFor(A2V_H3_QUALITY, '5s');
  if (!cell) return null;
  const per = h3CellEtaMin(cell);
  if (!(per > 0)) return null;
  const frames = Math.round(sec * 24);
  const windows = frames <= 124 ? 1 : 1 + Math.ceil((frames - 124) / 123);
  return per * windows;
}

function audioStudioInit() {
  renderA2vEngineRow();
  if (musicComposeActive()) setMainOutputsFilter('audio');
  // The Drive-video pane is the Music video pane now (music.js owns it; the
  // single-clip form this function wires is the "One shot" disclosure at the
  // bottom of it). `mvInit` is idempotent and re-reads the song library every
  // time, so it belongs BEFORE the wired guard — a song composed since the
  // last visit has to appear in the select.
  if (typeof mvInit === 'function') mvInit();
  // Re-read every visit, not once: the tier is known by the time the pane is
  // opened and the hint names a lane-specific number. A thumb the user has
  // already dragged is left exactly where they put it.
  const _acsEl = document.getElementById('audioConditioningScale');
  if (!_acsEl || _acsEl.dataset.auto) audioConditioningScaleReset();
  audioStudioRenderLoraNote();
  audioStudioRefreshSeparator();
  audioStudioApplyTierClamp();
  // VA-06: seed the price on every visit (not just after a slider drag) so
  // the estimate is on screen before Generate is ever pressed.
  if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
  if (AUDIO_STUDIO.wired) return;
  AUDIO_STUDIO.wired = true;
  const audioSlot = document.getElementById('audioStudioAudioSlot');
  const audioInput = document.getElementById('audioStudioAudioInput');

  // Audio drop-zone wiring — click to pick, drag-and-drop, paste.
  // (Image drop-zone wiring lives in pickerWire('a2v_image'), called
  // once at module boot from PICKERS.forEach(pickerWire).)
  if (audioSlot && audioInput) {
    audioSlot.addEventListener('click', () => audioInput.click());
    audioSlot.addEventListener('dragover', (e) => {
      e.preventDefault();
      audioSlot.classList.add('drop-active');
    });
    audioSlot.addEventListener('dragleave', () => audioSlot.classList.remove('drop-active'));
    audioSlot.addEventListener('drop', (e) => {
      e.preventDefault();
      audioSlot.classList.remove('drop-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        audioStudioUploadAudio(e.dataTransfer.files[0]);
      }
    });
    audioInput.addEventListener('change', () => {
      if (audioInput.files && audioInput.files[0]) {
        audioStudioUploadAudio(audioInput.files[0]);
      }
    });
  }
  audioStudioRenderSlots();
}

// VA-04: LoRAs the Video tab's picker has active ride into every a2v render
// (audioStudioGenerate forwards _activeLoras below) with nothing on screen
// to say so. A face LoRA left over from an earlier character render quietly
// changes identity on a lip-sync shot with no way to see, remove, or
// deliberately reproduce it. This is the visibility line — the picker
// itself stays on the Video tab; "change" jumps there and opens it.
function audioStudioRenderLoraNote() {
  const el = document.getElementById('audioStudioLorasNote');
  if (!el) return;
  const active = (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras)) ? _activeLoras : [];
  if (!active.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const names = active.map(l => escapeHtml(l.name || String(l.path || '').split('/').pop())).join(', ');
  el.style.display = '';
  el.innerHTML = (active.length === 1 ? '1 LoRA' : active.length + ' LoRAs')
    + ' from the Video tab will be applied here too: <b>' + names + '</b> — '
    + '<a href="#" onclick="event.preventDefault();workflowSwitch(\'manual\');'
    + 'var d=document.getElementById(\'lorasDetails\');if(d)d.open=true;'
    + 'd&&d.scrollIntoView({block:\'start\'});">change</a>'
    + '<br>' + a2vLoraStageLine(window.PHOSPHENE_CAP_TIER === 'q4');
}
// Keep the face, free the mouth (lip-sync quality, 4.17.x): a face LoRA at
// full strength mutes the singer, so on the Q8 lane Lip-sync leaves the LoRA
// out while the performance is shaped and uses it for the face detail. The Q4
// lane has no such seam — say that plainly instead.
function a2vLoraStageLine(isQ4) {
  return isQ4
    ? T('characters.on_this_mac_a_lora', 'On this Mac a LoRA shapes the whole lip-sync render, which can make the mouth move less \u2014 lower its strength if the mouth barely moves.')
    : T('characters.lip_sync_uses_loras_for', 'Lip-sync uses LoRAs for the face detail only, so they keep the likeness without stiffening the mouth.');
}

// VOCAL SEPARATION — "Listen to the voice only" needs it, and until 4.17 a
// missing separator quietly rendered the FULL MIX (one line in the job log).
// Install and Update put it in place now; this line says so when it is not,
// and offers the same install from right here. PURE text builder so it is
// tested by executing it.
const A2V_SEPARATOR = { ready: null, timer: null };
function audioStudioSeparatorNote(s, wantsStem) {
  if (!s) return '';
  const inst = s.install || {};
  if (inst.active) {
    const last = (inst.log || []).slice(-1)[0] || 'starting';
    return '<b>Installing vocal separation\u2026</b> <span class="hint">' + escapeHtml(last) + '</span>';
  }
  // 4.17.3 review: the package can install while the 80 MB voice model fails
  // to download (a network drop) - status then says ready:true, weights:false,
  // install failed. The ready branch below used to swallow that failure and
  // its Try again; say it, since the first render would stop to fetch it.
  if (s.ready && s.weights === false && inst.state === 'failed' && wantsStem) {
    return '<b>The voice model did not download:</b> ' + escapeHtml(inst.error || 'unknown error')
      + ' <button type="button" class="ghost-btn" onclick="audioStudioInstallSeparator()">Try again</button>'
      + ' <span class="hint">or leave it: the first voice-only render downloads it (about 80 MB).</span>';
  }
  if (s.ready) {
    return inst.state === 'done' ? '<b>Vocal separation is installed.</b> The model will listen to the voice only.' : '';
  }
  if (!wantsStem) return '';
  if (inst.state === 'failed') {
    return '<b>Vocal separation did not install:</b> ' + escapeHtml(inst.error || 'unknown error')
      + ' <button type="button" class="ghost-btn" onclick="audioStudioInstallSeparator()">Try again</button>'
      + ' <span class="hint">or untick \u201cListen to the voice only\u201d to use the full mix.</span>';
  }
  return '<b>Vocal separation is not installed on this Mac yet</b>, so \u201cListen to the voice only\u201d cannot run. '
    + '<button type="button" class="ghost-btn" onclick="audioStudioInstallSeparator()">Install it (about 90 MB, once)</button>'
    + ' <span class="hint">or untick the box to render against the full mix.</span>';
}
function audioStudioRenderSeparator(s) {
  if (s) A2V_SEPARATOR.last = s;
  s = A2V_SEPARATOR.last;
  const el = document.getElementById('audioStudioStemStatus');
  if (!el) return;
  const box = document.getElementById('audioStudioStemAuto');
  const html = audioStudioSeparatorNote(s, !!(box && box.checked));
  el.innerHTML = html;
  el.style.display = html ? '' : 'none';
}
async function audioStudioRefreshSeparator() {
  try {
    const r = await fetch('/a2v/separator');
    const s = await r.json();
    A2V_SEPARATOR.ready = !!s.ready;
    audioStudioRenderSeparator(s);
    clearTimeout(A2V_SEPARATOR.timer);
    if (s.install && s.install.active) {
      A2V_SEPARATOR.timer = setTimeout(audioStudioRefreshSeparator, 1500);
    }
  } catch (e) { /* the form still works; the server refuses with the same words */ }
}
async function audioStudioInstallSeparator() {
  try {
    const r = await fetch('/a2v/separator/install', { method: 'POST', body: new URLSearchParams({}) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok && !res.install) throw new Error(res.error || ('HTTP ' + r.status));
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('characters.could_not_start_the_install', 'Could not start the install: ') + (e.message || e), { kind: 'danger' });
  }
  audioStudioRefreshSeparator();
}
// The words the server answers a refused a2v submit with, or the raw text.
function audioStudioSubmitError(status, txt) {
  try {
    const j = JSON.parse(txt);
    if (j && j.error) return j.error;
  } catch (e) { /* not JSON */ }
  return 'HTTP ' + status + ' ' + txt;
}

async function audioStudioUploadAudio(file) {
  const status = document.getElementById('audioStudioStatus');
  if (status) status.textContent = T('characters.uploading_audio', 'Uploading audio…');
  try {
    const fd = new FormData();
    // /upload accepts both `image` and `audio` field names.
    fd.append('audio', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (data.error) throw new Error(data.error);
    AUDIO_STUDIO.audioPath = data.path || null;
    AUDIO_STUDIO.audioName = file.name;
    AUDIO_STUDIO.audioDuration = (data.duration_sec != null) ? Number(data.duration_sec) : null;
    const sceneEl = document.getElementById('audioStudioSceneSound');
    if (sceneEl) sceneEl.checked = false;
    audioStudioRenderSlots();
    audioStudioDurationFromFile();
    audioStudioSay('');
  } catch (e) {
    audioStudioSay(T('characters.audio_upload_failed', 'Audio upload failed: ') + (e.message || 'unknown'), 'danger');
  }
}

// Default the window to the file, not a fixed 7 s (VA-03): a fresh audio
// file should default Duration to the whole clip (capped at the slider's own
// 30 s ceiling) so the common case — one short line — needs no manual
// trimming to avoid rendering silence. Shared by an upload and by a file sent
// here from the gallery (audioStudioUseAudio).
function audioStudioDurationFromFile() {
  if (AUDIO_STUDIO.audioDuration != null) {
    const slider = document.getElementById('audioStudioDuration');
    if (slider) {
      // ceil(len - 0.05): never cut off the last word of a spoken clip
      // (floor(len + 0.25) used to chop up to 0.749 s off — e.g. 4.7 s -> 4 s).
      // H3 clamps delivery to the real audio length server-side (0 s tail);
      // 0.05 s cushion avoids bumping an exact whole-second container (4.04 s -> 4 s).
      const target = Math.max(1, Math.min(30, Math.ceil(Math.max(0, AUDIO_STUDIO.audioDuration - 0.05))));
      slider.value = String(target);
    }
  }
  if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
}

// 4.18.0 — "Use this audio for… → Lip-sync" from the gallery: the file lands
// in the Lip-sync audio slot exactly as if it had been dropped there (same
// slot, same Duration default), and the Lip-sync form opens. A song or a
// voice line already in Outputs never has to be found in Finder again.
// The length comes from the output's sidecar when it has one, else from the
// browser reading the file's own header.
function audioStudioUseAudio(path, durationSec, url) {
  if (!path) return;
  const sceneEl = document.getElementById('audioStudioSceneSound');
  const output = typeof findOutputByPath === 'function' ? findOutputByPath(path) : null;
  if (sceneEl) sceneEl.checked = !!(output && (output.mode === 'speech' || output.engine === 'speech')) || /^speech_/.test(String(path).split('/').pop());
  const stemEl = document.getElementById('audioStudioStemAuto');
  if (stemEl && sceneEl && sceneEl.checked) stemEl.checked = false;
  const soundPrompt = document.getElementById('audioStudioScenePrompt');
  if (soundPrompt) soundPrompt.value = '';
  AUDIO_STUDIO.audioPath = path;
  AUDIO_STUDIO.audioName = String(path).split('/').pop();
  const d = Number(durationSec);
  AUDIO_STUDIO.audioDuration = (durationSec != null && isFinite(d) && d > 0) ? d : null;
  openLipSyncEntry();
  audioStudioRenderSlots();
  audioStudioDurationFromFile();
  if (AUDIO_STUDIO.audioDuration == null && url) {
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.addEventListener('loadedmetadata', () => {
      if (AUDIO_STUDIO.audioPath !== path || !isFinite(probe.duration)) return;
      AUDIO_STUDIO.audioDuration = probe.duration;
      audioStudioRenderSlots();
      audioStudioDurationFromFile();
    }, { once: true });
    probe.src = url;
  }
}

// audioStudioUploadImage / audioStudioClearImage were retired
// 2026-05-20 when the image slot was migrated to the shared .picker
// component (key='a2v_image'). pickerUploadFile + pickerSetImage now
// handle upload and clear, and the hidden input #a2v_image carries the
// path that audioStudioGenerate() reads.

// Open-mouth anchor check (build item 3 of the "Keyframe + lip-sync"
// section, report_video-advanced.txt). The 2026-09-22 anchor lesson: a
// strength-1.0 frame-0 anchor cut from an open-mouth still freezes the
// performance open-mouthed for the whole clip — "mouth open, doesn't move,
// doesn't sing" was the owner's exact report. Called from queue.js's
// pickerSetImage() whenever the a2v_image picker gets a new (or cleared)
// path; a crop preview belongs on the SAME picker tile (VA-02, the
// size-faces package) — this only owns the openness verdict line under it.
function audioStudioMouthCheck(path) {
  const warn = document.getElementById('audioStudioMouthWarn');
  if (!warn) return;
  if (!path) { warn.style.display = 'none'; warn.innerHTML = ''; return; }
  warn.style.display = '';
  warn.style.color = '';
  warn.textContent = T('characters.checking_the_mouth_in_this', 'Checking the mouth in this picture…');
  fetch('/a2v/mouth_check', { method: 'POST', body: new URLSearchParams({ image: path }) })
    .then(r => r.json())
    .then(res => {
      // A picker change while the request was in flight — don't overwrite
      // a newer check's result with a stale one.
      const current = (document.getElementById('a2v_image') || {}).value;
      if (current !== path) return;
      if (!res.ok || !res.measured) { warn.style.display = 'none'; warn.innerHTML = ''; return; }
      if (res.open) {
        warn.style.color = 'var(--warning)';
        warn.innerHTML = T('characters.this_picture_s_mouth_looks', 'This picture’s mouth looks open — lip-sync tends to ')
          + T('characters.freeze_on_an_open_mouth', 'freeze on an open-mouth start frame. A closed-mouth, face-forward ')
          + T('characters.picture_works_better', 'picture works better.');
      } else {
        warn.style.display = 'none';
        warn.innerHTML = '';
      }
    })
    .catch(() => { warn.style.display = 'none'; warn.innerHTML = ''; });
}

function audioStudioClearAudio() {
  AUDIO_STUDIO.audioPath = null;
  AUDIO_STUDIO.audioName = null;
  AUDIO_STUDIO.audioDuration = null;
  audioStudioRenderSlots();
}

function audioStudioRenderSlots() {
  // Only the audio slot is rendered here. The image slot is now a
  // shared .picker (key='a2v_image') wired by pickerWire — it manages
  // its own preview, clear button, and recent-uploads strip.
  const audioSlot = document.getElementById('audioStudioAudioSlot');
  if (!audioSlot) return;
  if (AUDIO_STUDIO.audioPath) {
    const dur = (AUDIO_STUDIO.audioDuration != null)
      ? ' · ' + AUDIO_STUDIO.audioDuration.toFixed(1) + ' s'
      : '';
    // escapeHtml — user-supplied filename can contain &, <, >, ", '
    // that would otherwise break out of innerHTML into attribute/tag
    // context. Same defense the rest of the panel uses for any user
    // string that ends up in innerHTML.
    const safeName = escapeHtml(AUDIO_STUDIO.audioName || 'audio');
    audioSlot.innerHTML =
      '<span class="ref-tag">Audio</span>' +
      '<div style="padding:18px 12px;text-align:center;font-size:12px;color:var(--text);overflow:hidden;text-overflow:ellipsis;">' +
      '<svg class="ph" aria-hidden="true" style="width:18px;height:18px;vertical-align:-3px;margin-right:6px;"><use href="#ph-music-notes"/></svg>' +
      safeName + dur +
      '<div class="hint" style="margin-top:8px;">' +
        '<a href="#" onclick="event.stopPropagation();audioStudioClearAudio();return false;">Remove</a>' +
      '</div>' +
      '</div>';
  } else {
    audioSlot.innerHTML =
      '<span class="ref-tag">Audio</span>' +
      '<div class="hint" style="padding:24px 12px;text-align:center;color:var(--muted);font-size:12px;">' +
      T('characters.drop_a_wav_mp3_m4a', 'Drop a WAV / MP3 / M4A / FLAC here, or click to pick a file.') +
      '</div>';
  }
}

// Duration slider readout + length warning.
//
// The frame arithmetic here is the same one the submit path uses (24 fps,
// rounded up to the 8k+1 grid), so the number shown is the number the model
// is actually asked for — not a rounded-down approximation of it.
//
// This warns rather than blocks on purpose, and as of 3.8.3 it warns on the
// right quantity.
//
// It used to fire on FRAME COUNT alone, past ~257. @blackest then answered the
// two questions that were open in #46, and both answers moved the target:
//
//   1. The AUDIO survives. "I am certain it continues right to the end of the
//      20 seconds" — so this is the picture running out of coherence, not the
//      joint sequence failing.
//   2. It is not a frame cap. Same 20 s request, same machine (M2 Max 96 GB):
//        640x480   481 frames   fine, all 20 s
//        1024x576  481 asked    picture dies at frame ~454
//        1280x720  481 asked    white out by 481
//      "I think its not so much a frame cap but a limit on how many frames at
//      x size can be generated."
//
// So the budget is frames x AREA, and the old warning was simply wrong in the
// case that matters most: it shouted at a 640x480 20 s render that works.
//
// AND THEN THE REPORTER'S OWN FOUR DATAPOINTS REFUTED THAT. No frames x area
// constant can separate them: 832x480 x 721 = 287.9 Mpx holds together, while
// 1024x576 x 481 = 283.7 Mpx falls apart — a SMALLER product failing. A budget
// that calls the working one worse than the failing one is not a budget, it is
// a coin toss with a number on it.
//
// They separate cleanly on PER-FRAME AREA. Clean: 0.307 and 0.399 Mpx/frame,
// at 721 and 481 frames. Failing: 0.590 and 0.922 Mpx/frame, both giving out
// around frame 450. So the lever is the CANVAS, and length is nearly free
// below the knee — which is the opposite of what the old warning told people,
// and it told them so at exactly the 640x480 20 s render that works.
//
// The knee sits at ~0.45 Mpx a frame, between the highest clean reading and
// the lowest failing one. Below it, nothing is warned about within the
// slider's range; above it, the warning names the canvas as the lever and
// ~450 frames as where the picture gives out. Still field reports from other
// people's machines, not a limit measured here, and the copy still says so.
const A2V_AREA_KNEE = 0.45e6;      // pixels per frame
const A2V_KNEE_FRAMES = 450;       // where the reports say the picture goes
function _a2vFramesForSeconds(sec) {
  const target = Math.max(1, Math.round(sec * 24));
  return ((target - 1 + 7) >> 3 << 3) + 1;   // round up to 8k+1
}
// VA-06: A2V showed no time estimate before a 10-25 minute render — the
// #audioStudioEstimate span existed in the markup and nothing wrote to it.
// Priced server-side (GET /a2v/estimate -> ltx_a2v_estimate_minutes), from
// the lane that actually runs (Q8 two-stage vs Q4 distilled) and the real
// clamped canvas, the same way the Video tab and One Shot already price a
// render before Generate. Debounced + sequence-guarded (osEstimate's
// pattern in oneshot.js) since duration is a drag slider that fires on
// every tick.
let _a2vEstimateSeq = 0;
let _a2vEstimateTimer = null;
function a2vUpdateEstimate(frames, w, h) {
  const el = document.getElementById('audioStudioEstimate');
  if (!el) return;
  el.textContent = 'pricing…';
  clearTimeout(_a2vEstimateTimer);
  const seq = ++_a2vEstimateSeq;
  _a2vEstimateTimer = setTimeout(async () => {
    try {
      const r = await fetch(`/a2v/estimate?frames=${frames}&width=${w}&height=${h}`);
      const d = await r.json();
      if (seq !== _a2vEstimateSeq) return;
      if (!d.ok) { el.textContent = ''; return; }
      const pack = d.pack === 'q8' ? 'Q8' : 'Q4';
      const soundExtra = (document.getElementById('audioStudioSceneSound') || {}).checked ? T('characters.a_scene_sound_pass', ' + a scene sound pass') : '';
      el.textContent = `${d.width}×${d.height} · ${pack} · about ${String(d.eta).replace(/^~\s*/, '')} on this Mac${soundExtra}`;
    } catch (e) {
      if (seq === _a2vEstimateSeq) el.textContent = '';
    }
  }, 150);
}
// VA-35: on Compact tier (t2v_max_dim, e.g. 768) the A2V form used to show
// and price the size the user typed (e.g. 1024×576) while the server
// silently clamped to the tier cap at render time — the canvas warning
// below was then computed on the wrong number too. Runs once per Audio-tab
// visit: sets the Width/Height inputs' max attribute and pulls down any
// value that already exceeds it (same proportional-fit shape as the
// server's ltx_fit_canvas), so what's on screen is what will render.
function audioStudioApplyTierClamp() {
  const cap = ((BOOT || {}).tier || {}).t2v_max_dim || 0;
  if (!cap) return;
  const wEl = document.getElementById('audioStudioWidth');
  const hEl = document.getElementById('audioStudioHeight');
  if (!wEl || !hEl) return;
  wEl.max = String(cap);
  hEl.max = String(cap);
  const w = parseInt(wEl.value || '1024', 10);
  const h = parseInt(hEl.value || '576', 10);
  if (Math.max(w, h) > cap) {
    const scale = cap / Math.max(w, h);
    wEl.value = String(Math.max(32, Math.round((w * scale) / 32) * 32));
    hEl.value = String(Math.max(32, Math.round((h * scale) / 32) * 32));
    if (typeof phosToast === 'function') {
      phosToast(T('characters.this_mac_renders_audio_video', 'This Mac renders Audio → Video up to {cap} px on the longer side — size adjusted to fit.', {cap}),
                { kind: 'info' });
    }
  }
}

function audioStudioDurationChanged(val) {
  const slider = document.getElementById('audioStudioDuration');
  // Called with no argument from the Width/Height inputs, so the canvas and
  // the length always warn against each other rather than in isolation.
  const sec = parseInt((val !== undefined && val !== null ? val
                        : (slider ? slider.value : '7')) || '7', 10);
  const out = document.getElementById('audioStudioDurationVal');
  if (out) out.textContent = sec + ' s';
  const frames = _a2vFramesForSeconds(sec);
  const w = parseInt((document.getElementById('audioStudioWidth') || {}).value || '1024', 10);
  const h = parseInt((document.getElementById('audioStudioHeight') || {}).value || '576', 10);
  if (typeof a2vEngineActive === 'function' && a2vEngineActive() === 'h3') {
    const el = document.getElementById('audioStudioEstimate');
    const m = a2vH3EstimateMin(sec);
    const cell = (typeof h3CellFor === 'function') ? h3CellFor(A2V_H3_QUALITY, '5s') : null;
    const port = (typeof A2V_H3_ORIENTATION !== 'undefined' && A2V_H3_ORIENTATION === 'portrait');
    const cw = cell ? (port ? cell.height : cell.width) : 0;
    const ch = cell ? (port ? cell.width : cell.height) : 0;
    if (el) el.textContent = cell
      ? `Hailuo H3 · ${cw}×${ch}` + (m ? ` · about ${typeof h3FmtEtaMin === 'function' ? h3FmtEtaMin(m) : Math.round(m) + ' min'} on this Mac` : '')
      : 'Hailuo H3';
  } else if (typeof a2vUpdateEstimate === 'function') a2vUpdateEstimate(frames, w, h);
  const warn = document.getElementById('audioStudioDurationWarn');
  if (!warn) return;
  const area = (w > 0 && h > 0) ? w * h : 1024 * 576;
  // THE WINDOW VS THE FILE (VA-03). Duration and Audio start used to be
  // free-floating numbers with no idea how long the uploaded file actually
  // is — a 4 s vocal silently rendered 7 s, 43% of it silence, which is
  // exactly where a lip-sync mouth freezes. Now that /upload returns
  // duration_sec, warn (start+duration past the end) or refuse outright
  // (start already past the end — nothing would play at all).
  const startEl = document.getElementById('audioStudioStart');
  const startSec = Math.max(0, parseFloat((startEl && startEl.value) || '0') || 0);
  if (AUDIO_STUDIO.audioDuration != null) {
    const fileLen = AUDIO_STUDIO.audioDuration;
    if (startSec >= fileLen) {
      warn.style.display = '';
      warn.innerHTML = '<b>Start at</b> (' + startSec.toFixed(1) + T('characters.s_is_past', ' s) is past ')
        + T('characters.the_end_of_this_file', 'the end of this file (') + fileLen.toFixed(1) + T('characters.s_long_this_would', ' s long) — this would ')
        + T('characters.render_a_fully_silent_clip', 'render a fully silent clip. Pick a start under ') + fileLen.toFixed(1) + ' s.';
      return;
    }
    if (typeof a2vEngineActive === 'function' && a2vEngineActive() === 'h3') {
      const avail = fileLen - startSec;
      if (avail > 30.25 && sec >= 30) {
        warn.style.display = '';
        warn.textContent = T('characters.h3_a2v_trim_warn',
          'Hailuo H3 Lip-sync renders up to 30 s per clip ({avail} s left from {start} s). Move Start at later, switch to LTX for longer audio, or confirm trimming to 30 s when you press Generate.',
          { avail: avail.toFixed(1), start: startSec.toFixed(1) });
        return;
      }
    }
  }
  // A MEMORY LIMIT COMES FIRST. On a Compact-tier Mac the panel refuses an
  // a2v render past BOOT.a2v_max_frames (see a2v_max_frames() server-side):
  // a 30 s clip on an 8 GB Mac died in the GPU watchdog instead. Say so here,
  // before Generate, with the same number the worker refuses on.
  // 4.17.0 render check: this used to sit AFTER the silent-tail note, so a
  // 12.9 s song defaulted to 13 s on a 32 GB Mac showed "the last 0.1 s
  // renders against silence" and never the cap or its Split link — the one
  // action that renders the song on that Mac. A refusal outranks a nuance.
  const a2vCap = (BOOT && BOOT.a2v_max_frames) || 0;
  if (a2vCap && frames > a2vCap) {
    const capSec = Math.round((a2vCap - 1) / 24);
    warn.style.display = '';
    // VA-30: was a manual-chore instruction only ("set Start at to 0, N,
    // 2N... and join them in the Editor"). "Split into clips" queues the
    // whole song as a sequence, each part after the first anchored on the
    // previous part's own most-closed-mouth frame (the "Continue the song"
    // primitive, build item 2) — no jump cuts at the joins, no hand math.
    warn.innerHTML = 'This Mac renders Audio → Video up to <b>' + capSec
      + ' s</b> per clip — longer ones outgrow its memory and are refused. '
      + '<a href="#" onclick="event.preventDefault();audioStudioSplitIntoClips(' + capSec + ');">'
      + T('characters.split_into', 'Split into ') + capSec + ' s clips</a> — queues the whole song as a '
      + T('characters.sequence_each_part_starting_where', 'sequence, each part starting where the last one’s mouth closed, ')
      + T('characters.no_jump_cuts_at_the', 'no jump cuts at the joins. One at a time; this Mac’s own a2v speed ')
      + T('characters.applies_per_part_so_a', 'applies per part, so a long song is a long wait, not a fast one.');
    return;
  }
  if (AUDIO_STUDIO.audioDuration != null) {
    const fileLen = AUDIO_STUDIO.audioDuration;
    const isH3 = typeof a2vEngineActive === 'function' && a2vEngineActive() === 'h3';
    // H3 clamps delivery to the file's real length server-side, so a rounded-up
    // whole-second slider never renders silence. LTX defaults up to
    // ceil(len - 0.05) so speech is never cut off (up to ~0.95 s tail), so
    // only warn once the slider goes past that whole-second rounding cushion.
    if (!isH3 && startSec + sec > fileLen + 1.0) {
      const silentTail = (startSec + sec - fileLen).toFixed(1);
      warn.style.display = '';
      warn.innerHTML = 'The last <b>' + silentTail + ' s</b> of this clip render '
        + T('characters.against_silence_the_file_ends', 'against silence (the file ends at ') + fileLen.toFixed(1) + T('characters.s_the', ' s) — the ')
        + T('characters.mouth_will_stop_there_shorten', 'mouth will stop there. Shorten Duration or move Start at earlier.');
      return;
    }
  }
  // THE CANVAS IS THE LEVER, NOT THE LENGTH. Below the knee the reports run
  // clean to 721 frames, so there is nothing to say; above it they give out
  // around frame 450 whatever the length asked for.
  if (area > A2V_AREA_KNEE && frames > A2V_KNEE_FRAMES) {
    const kneeSec = Math.max(1, Math.floor((A2V_KNEE_FRAMES - 1) / 24));
    warn.style.display = '';
    warn.innerHTML = '<b>' + w + '\u00d7' + h + '</b> is past the canvas where '
      + T('characters.long_audio_video_renders_have', 'long Audio \u2192 Video renders have been reported holding together. ')
      + T('characters.what_gives_out_is_the', 'What gives out is the picture, not the sound: the audio plays to the ')
      + T('characters.end_while_anatomy_drifts_and', 'end while anatomy drifts and the frame washes out, and the reports put ')
      + 'that around <b>frame ' + A2V_KNEE_FRAMES + '</b> (~' + kneeSec + ' s) '
      + 'whatever length was asked for. It is the <b>canvas</b>, not the length: '
      + T('characters.832_480_has_been_reported', '832\u00d7480 has been reported clean at 721 frames, while 1024\u00d7576 ')
      + T('characters.died_around_frame_454_on', 'died around frame 454 on the same machine ')
      + '(#46 '
      + T('characters.field_reports_not_a_limit', '\u2014 field reports, not a limit measured here). ')
      + T('characters.drop_to_about_832_480', 'Drop to about 832\u00d7480 or smaller and the length comes back. Longer still renders.');
  } else {
    warn.style.display = 'none';
    warn.textContent = '';
  }
}

// VA-05 (client half): "this freezes the mouth — Fix" for the lip-sync
// prompt box. Debounced (400ms) so it doesn't fire a request per keystroke.
// The server-side pass (storyboard.a2v_prompt in run_job_inner) is the real
// safety net and runs unconditionally on every a2v render; this is purely a
// before-you-render heads-up.
let _a2vPromptCheckTimer = null;
function audioStudioPromptCheck() {
  clearTimeout(_a2vPromptCheckTimer);
  _a2vPromptCheckTimer = setTimeout(_audioStudioPromptCheckNow, 400);
}
async function _audioStudioPromptCheckNow() {
  const ta = document.getElementById('audioStudioPrompt');
  const warn = document.getElementById('audioStudioPromptWarn');
  if (!ta || !warn) return;
  const text = ta.value;
  if (!text.trim()) { warn.style.display = 'none'; warn.innerHTML = ''; return; }
  try {
    const r = await fetch('/a2v/prompt_check', { method: 'POST', body: new URLSearchParams({ prompt: text }) });
    const res = await r.json();
    if (!res.ok || !res.problems || !res.problems.length) {
      warn.style.display = 'none';
      warn.innerHTML = '';
      return;
    }
    const phrases = res.problems.map(p => '"' + escapeHtml(p) + '"').join(', ');
    warn.style.display = '';
    warn.innerHTML = T('characters.this_freezes_the_mouth', 'This freezes the mouth: ') + phrases
      + T('characters.audio_driven_clips_read_stillness', ' — audio-driven clips read stillness language as "nothing moves, ')
      + 'including the lips." <a href="#" onclick="event.preventDefault();audioStudioPromptApplyFix(' + JSON.stringify(res.cleaned) + ');">Fix</a>';
  } catch (e) { /* best-effort — the server-side pass is the real gate */ }
}
function audioStudioPromptApplyFix(cleaned) {
  const ta = document.getElementById('audioStudioPrompt');
  if (!ta) return;
  ta.value = cleaned;
  const warn = document.getElementById('audioStudioPromptWarn');
  if (warn) { warn.style.display = 'none'; warn.innerHTML = ''; }
}

async function audioStudioEnhancePrompt() {
  const ta = document.getElementById('audioStudioPrompt');
  const original = ta.value.trim();
  if (!original) { phosToast(T('characters.type_a_prompt_before_enhancing', 'Type a prompt before enhancing it.'), { kind: 'warning' }); return; }
  const btn = document.getElementById('audioStudioEnhanceBtn');
  const originalLabel = btn.innerHTML;
  btn.disabled = true;
  // VC-23: same plain-English swap as queue.js's enhancePrompt().
  btn.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:6px;vertical-align:-2px"><use href="#ph-sparkle-fill"/></svg>Loading the prompt helper\u2026 (~15s)';
  try {
    // VA-24: was mode 't2v' — that Gemma system prompt asks for "describe
    // the scene AND the sound", which competes with the actual conditioning
    // audio, and readily writes stillness phrasing ("a static shot") that
    // freezes the mouth. mode 'a2v' (routes_queue.py) borrows the i2v system
    // prompt instead and runs the result through the same stillness-cleanup
    // + word-cap every other a2v prompt goes through.
    const fd = new URLSearchParams({ prompt: original, mode: 'a2v' });
    // 4.18.0: Lip-sync renders with the Video tab's LoRAs (audioStudioGenerate
    // forwards them), so Enhance describes the same ones and keeps their
    // trigger words — it used to send neither, and a face LoRA's trigger
    // could be rewritten away.
    const loraPaths = (typeof enhanceLoraPaths === 'function') ? enhanceLoraPaths() : [];
    if (loraPaths.length) {
      fd.set('loras', JSON.stringify(loraPaths));
      const triggers = [];
      for (const l of (globalThis._activeLoras || [])) {
        if (!loraPaths.includes(l.path)) continue;
        for (const t of (l.trigger_words || [])) { const v = String(t || '').trim(); if (v) triggers.push(v); }
      }
      if (triggers.length) fd.set('preserve_tokens', JSON.stringify(triggers));
    }
    const r = await fetch('/prompt/enhance', { method: 'POST', body: fd });
    const res = await r.json();
    if ((typeof packNeededToast === 'function' && packNeededToast(res))) return;   // 4.20: Gemma 3 still downloading / not yet fetched
    if (res.error) { phosToast(T('characters.enhance_failed', 'Enhance failed: ') + res.error, { kind: 'danger', duration: 8000 }); return; }
    // No native confirm (it blocked the page and could not be undone): apply
    // the result, say what the LoRAs changed, and offer Undo in the toast.
    // Codex 4.18.0: Enhance takes seconds and the box stays editable — if the
    // prompt changed meanwhile, the new words are the person's and win; the
    // result is offered instead of written over them. Undo, likewise, only
    // puts the old prompt back while the box still holds the enhanced one.
    const note = (typeof enhanceLoraNote === 'function') ? enhanceLoraNote(res) : '';
    const setPrompt = (v) => { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); };
    const action = (el, label, fn) => {
      if (!el) return;
      const a = document.createElement('a');
      a.href = '#'; a.className = 'phos-toast-action'; a.textContent = label;
      a.onclick = (ev) => { ev.preventDefault(); el.remove(); fn(); };
      el.appendChild(a);
    };
    if (ta.value.trim() !== original) {
      const el = phosToast(T('characters.your_prompt_changed_while_enhance', 'Your prompt changed while Enhance was working, so it was kept.')
        + (note ? ' ' + note : ''), { kind: 'warning', duration: 12000 });
      action(el, T('characters.use_the_enhanced_one', 'Use the enhanced one'), () => setPrompt(res.enhanced));
      return;
    }
    setPrompt(res.enhanced);
    const el = phosToast(T('characters.prompt_enhanced', 'Prompt enhanced.') + (note ? ' ' + note : ''), { kind: 'success', duration: 9000 });
    action(el, T('characters.undo', 'Undo'), () => {
      if (ta.value === res.enhanced) setPrompt(original);
      else phosToast(T('characters.the_prompt_was_edited_since', 'The prompt was edited since — Undo left it as it is.'), { kind: 'warning' });
    });
  } catch (e) { phosToast(T('characters.enhance_request_failed', 'Enhance request failed: ') + (e.message || e), { kind: 'danger', duration: 8000 }); }
  finally { btn.disabled = false; btn.innerHTML = originalLabel; }
}

// --- Audio conditioning strength: AUTO until the user says otherwise -------
// The Q8 two-stage lane and the Q4 distilled lane read this number with
// OPPOSITE meanings at 1.0 — on Q8 it lands on the guider's modality_scale,
// whose term is (value - 1) * …, so 1.0 switches audio guidance off, while on
// Q4 it multiplies the audio tokens and 1.0 is the identity. The panel picks
// the lane at queue time (and can fall back from Q8 to Q4 when the Q8 files
// are missing), so the browser must not guess: while the control is on Auto
// the field is simply not sent and the panel fills in the lane's own default.
function a2vLaneAudioScale() {
  return (window.PHOSPHENE_CAP_TIER === 'q4') ? 1.0 : 3.0;
}

function audioConditioningScaleChanged(el) {
  if (!el) return;
  el.dataset.auto = '';
  const out = document.getElementById('audioConditioningScaleVal');
  if (out) out.textContent = el.value;
}

function audioConditioningScaleReset() {
  const el = document.getElementById('audioConditioningScale');
  if (!el) return;
  el.dataset.auto = '1';
  const isQ4 = window.PHOSPHENE_CAP_TIER === 'q4';
  // VA-19: on Q8, 1.0 is exactly "audio guidance off" and below 1.0 inverts
  // the term — a user dragging the thumb "down a bit" from Auto's 3.0 could
  // land in that dead zone with no warning. Q8's floor moves up to 1.5 so
  // the slider itself cannot reach the off point; Q4 has no such trap.
  el.min = isQ4 ? '0.5' : '1.5';
  el.value = String(a2vLaneAudioScale());
  const out = document.getElementById('audioConditioningScaleVal');
  if (out) out.textContent = T('characters.auto', 'Auto');
  const hint = document.getElementById('audioConditioningScaleHint');
  if (hint) {
    hint.textContent = T('characters.how_hard_the_mouth_follows', 'How hard the mouth follows the audio. Auto is best ')
      + T('characters.for_most_clips_it_picks', 'for most clips — it picks the right value for this Mac\'s render ')
      + T('characters.lane', 'lane (') + (isQ4 ? 'Q4' : 'Q8') + T('characters.drag_right_for_tighter_sync', '). Drag right for tighter sync, ')
      + T('characters.left_for_more_visual_freedom', 'left for more visual freedom.');
  }
}

// LOAD PARAMS ON AN AUDIO → VIDEO CLIP (LTX-04). The generic loader has no
// a2v branch: it fell through to Text mode, copied the track into the Manual
// form's #audio (which a2v never reads) and left the Audio tab untouched, so
// Generate queued a different kind of video with no audio conditioning. This
// puts the request back where it came from — the Audio tab's one-shot form,
// read by audioStudioGenerate(): the track, the reference image, the canvas,
// the length, the seed, the offset into the song and the conditioning
// strength, with Auto kept as Auto (a blank in the sidecar) rather than
// frozen at whichever lane default the clip happened to render on.
function a2vLoadParams(p) {
  p = p || {};
  const audio = String(p.audio || '');
  AUDIO_STUDIO.audioPath = audio || null;
  AUDIO_STUDIO.audioName = audio ? audio.split('/').pop() : null;
  AUDIO_STUDIO.audioDuration = null;
  audioModeSet('drive');
  if (typeof workflowSwitch === 'function') workflowSwitch('audio');
  const det = document.getElementById('mvOneShotDetails');
  if (det) {
    det.open = true;
    // VA-10: opening the details left the restored form below the fold —
    // the data landed correctly, the user just never scrolled down far
    // enough to see it. Scroll it into view and give it the same brief
    // pulse the Params flash uses elsewhere (.flash / phos-tab-flash).
    // setTimeout(…, 0), not requestAnimationFrame: the JS test harness
    // (scripts/extract_panel_js.py) runs this in plain node, which has no
    // rAF. Either defers past the details' own reflow from `open = true`
    // just above, which is all this needs.
    setTimeout(() => {
      try { det.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { try { det.scrollIntoView(); } catch (e2) {} }
      det.classList.add('flash');
      setTimeout(() => det.classList.remove('flash'), 1200);
    }, 0);
  }
  audioStudioRenderSlots();
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el && v !== undefined && v !== null && v !== '') el.value = String(v);
  };
  setVal('audioStudioPrompt', p.prompt);
  setVal('audioStudioWidth', p.width);
  setVal('audioStudioHeight', p.height);
  const seed = (p.seed_used != null && p.seed_used !== '') ? p.seed_used : p.seed;
  setVal('audioStudioSeed', seed);
  const startEl = document.getElementById('audioStudioStart');
  if (startEl) startEl.value = String(Math.max(0, parseFloat(p.audio_start_time) || 0));
  const frames = parseInt(p.frames, 10);
  if (Number.isFinite(frames) && frames > 1) {
    const slider = document.getElementById('audioStudioDuration');
    const sec = Math.max(1, Math.round((frames - 1) / 24));
    if (slider) slider.value = String(sec);
    audioStudioDurationChanged(String(sec));
  }
  if (typeof pickerSetImage === 'function') {
    pickerSetImage('a2v_image', p.image ? String(p.image) : '', { snapAspect: false });
    // The lip-sync picture's saved crop framing (VA-02), not the last one's.
    if (typeof _setCropFocus === 'function' && typeof _cropFocusFromParams === 'function') {
      _setCropFocus('a2v_image', _cropFocusFromParams(p));
    }
  }
  const acs = p.audio_conditioning_scale;
  const acsEl = document.getElementById('audioConditioningScale');
  // A NUMBER 1 is the pre-4.15.2 default, not a choice: the old make_job
  // stored a float 1.0 on every a2v job, and on Q8 1.0 switches audio
  // guidance off. The server reads that float as Auto (a2v_requested_scale);
  // restoring it here as an explicit "1" would undo that. Today's sidecars
  // carry strings ("" = Auto, "2.5" = dragged), which are kept as they are.
  const legacyDefault = (typeof acs === 'number' && acs === 1);
  if (acsEl && !legacyDefault && acs !== undefined && acs !== null && String(acs).trim() !== ''
      && Number.isFinite(parseFloat(acs))) {
    acsEl.value = String(parseFloat(acs));
    audioConditioningScaleChanged(acsEl);
  } else {
    audioConditioningScaleReset();
  }
  // LIPSYNC-10: "Listen to the voice only" as the clip was made — Generate
  // and Continue the song submit this checkbox. Same accepted values as the
  // server's a2v_conditioning_audio(); an explicit vocal stem (a music-video
  // shot) also means the model listened to the voice alone. A sidecar
  // without the field predates the control and rendered the full mix.
  const stemEl = document.getElementById('audioStudioStemAuto');
  const sceneEl = document.getElementById('audioStudioSceneSound');
  if (sceneEl) sceneEl.checked = ['1', 'true', 'on', 'yes'].includes(String(p.a2v_scene_sound || '').toLowerCase()) || ((p.a2v_scene_sound || 'auto') === 'auto' && /^speech_/.test(String(p.audio || '').split('/').pop()));
  const scenePromptEl = document.getElementById('audioStudioScenePrompt');
  if (scenePromptEl) scenePromptEl.value = p.a2v_scene_prompt || '';
  if (stemEl) {
    const autoOn = ['1', 'true', 'on', 'yes'].includes(String(p.audio_stem_auto ?? '').trim().toLowerCase());
    stemEl.checked = autoOn || !!String(p.audio_stem || '').trim();
  }
  // 4.19: an H3 lip-sync reopens on H3, at its canvas and its own length
  // (24 fps frames, not LTX's 8k+1 grid).
  if (String(p.engine || '') === 'h3') {
    if (p.h3_quality) {
      A2V_H3_QUALITY = String(p.h3_quality);
      try { localStorage.setItem(A2V_H3_QUALITY_KEY, A2V_H3_QUALITY); } catch (e) {}
    }
    if (p.h3_orientation && typeof setA2vH3Orientation === 'function') {
      setA2vH3Orientation(p.h3_orientation === 'portrait' ? 'portrait' : 'landscape');
    }
    if (typeof setA2vEngine === 'function') setA2vEngine('h3');
    const f24 = parseInt(p.h3_a2v_frames || p.frames, 10);
    const slider = document.getElementById('audioStudioDuration');
    if (Number.isFinite(f24) && f24 > 0 && slider) {
      slider.value = String(Math.max(1, Math.round(f24 / 24)));
      audioStudioDurationChanged(slider.value);
    }
  } else if (p.mode === 'a2v' && typeof setA2vEngine === 'function') {
    setA2vEngine('ltx');
  }
  audioStudioRenderLoraNote();
}

// VA-07: Draft · Final. Draft renders the first ~3s of the CHOSEN window at
// full settings — same seed, same image, same audio start, same prompt —
// so "does this picture and prompt move the mouth?" costs about 3 min
// instead of the full 10-25. Final is the same recipe at the full duration
// the Duration slider still shows (Draft does not touch it). The pairing
// is seed-locked: Draft resolves a random seed (-1) to a concrete number
// and writes it back into the Seed field, so Final — pressed after —
// reproduces the same take, just longer, rather than drawing a new one.
// VA-30: "Split into N clips" — queues the WHOLE song as a sequence of a2v
// jobs on a Compact-tier Mac (a2v_max_frames cap), one at a time, each part
// after the first anchored on the previous part's own most-closed-mouth
// frame (the "Continue the song" primitive above — /a2v/continue_song) so
// the joins don't show a mid-syllable jump. This is a real client-side
// orchestration loop, not a server job: it takes as long as N a2v renders
// take (each 10-25 min on this Mac's own a2v speed), and the tab has to
// stay open for it. NEEDS RENDER CHECK (see ledger_lipsync.txt): the
// single-clip a2v path and /a2v/continue_song are both already exercised
// elsewhere; the multi-part CHAIN — does part 2's anchor really read back
// cleanly after part 1 is on disk, N times in a row — has not been proven
// against a real render.
let _a2vSplitCancel = false;
// LIPSYNC-7: one split chain at a time. AUDIO_STUDIO.busy only covers a single
// submit; a second Split (or a double-activated link) used to start a second
// chain that queued duplicate parts and reset the first one's cancel flag.
let _a2vSplitRunning = false;
function audioStudioSplitCancel() { _a2vSplitCancel = true; }
// PZWH2VYA (1 Dec 2026): this used to give up after a fixed 40 minutes and
// report the part as "did not finish (timed out)" while the render carried
// on — on a 24 GB Mac one clip can take longer than that, so a healthy split
// stopped after part 1. The wait now follows the job's REAL state on the
// server: it keeps waiting for as long as the job is queued or running (it
// sits in /status current/queue), returns its outcome once it reaches
// history, and gives up only when the job is gone from /status altogether,
// or when a RUNNING job (or an unreachable panel) has shown no new progress
// or log line for hours. The server has its own idle watchdogs that fail a
// truly stuck render long before that.
async function _waitForJob(jobId, onProgress) {
  const _A2V_WAIT_POLL_MS = 4000;
  const _A2V_WAIT_GONE_MS = 3 * 60 * 1000;          // missing from /status this long = gone
  const _A2V_WAIT_STALL_MS = 3 * 60 * 60 * 1000;    // running, nothing new this long = stalled
  let lastSeen = Date.now();
  let lastChange = Date.now();
  let lastSign = null;
  for (;;) {
    if (_a2vSplitCancel) return { status: 'cancelled' };
    if (Date.now() - lastChange > _A2V_WAIT_STALL_MS) {
      return { status: 'stalled',
               error: T('characters.no_progress_for_3_hours', 'no progress for 3 hours') };
    }
    try {
      const r = await fetch('/status');
      const s = await r.json();
      const now = Date.now();
      const cur = (s.current && s.current.id === jobId) ? s.current : null;
      const queued = cur ? null : (s.queue || []).find(j => j && j.id === jobId);
      const past = (cur || queued) ? null : (s.history || []).find(j => j && j.id === jobId);
      if (past) {
        if (past.status === 'done') return { status: 'done', output_path: past.output_path };
        if (past.status === 'stopped' || past.status === 'cancelled') return { status: past.status };
        return { status: past.status || 'failed', error: past.error };
      }
      if (cur || queued) {
        lastSeen = now;
        const job = cur || queued;
        if (cur && cur.status !== 'queued') {
          // Running: progress or a new log line counts as alive.
          const log = s.log || [];
          const sign = JSON.stringify([job.progress || null, log.length ? log[log.length - 1] : '']);
          if (sign !== lastSign) { lastSign = sign; lastChange = now; }
        } else {
          lastChange = now;   // waiting in the queue is not a stall
        }
        if (onProgress) onProgress(cur && cur.status !== 'queued' ? 'rendering…' : 'queued…');
      } else if (now - lastSeen > _A2V_WAIT_GONE_MS) {
        return { status: 'vanished',
                 error: T('characters.the_job_is_no_longer_in', 'the job is no longer in the queue') };
      }
    } catch (e) { /* panel unreachable for a moment — keep polling */ }
    await new Promise(res => setTimeout(res, _A2V_WAIT_POLL_MS));
  }
}
async function audioStudioSplitIntoClips(capSec) {
  if (_a2vSplitRunning) {
    if (typeof phosToast === 'function') {
      phosToast(T('characters.a_split_is_already_running', 'A split is already running — Stop it first, or wait for it to finish.'), { kind: 'warning' });
    }
    return;
  }
  if (AUDIO_STUDIO.busy) { alert(T('characters.wait_for_the_current_render', 'Wait for the current render to finish first.')); return; }
  const totalDur = AUDIO_STUDIO.audioDuration;
  if (!totalDur) {
    alert(T('characters.this_file_s_length_is', 'This file’s length is not known yet — wait for the upload to finish, or re-drop it.'));
    return;
  }
  const startEl = document.getElementById('audioStudioStart');
  const fromSec = Math.max(0, parseFloat((startEl && startEl.value) || '0') || 0);
  const remaining = totalDur - fromSec;
  if (remaining <= 0) { alert(T('characters.start_at_is_already_past', 'Start at is already past the end of this file.')); return; }
  const n = Math.max(1, Math.ceil(remaining / capSec));
  if (!confirm(T('characters.queue', 'Queue ') + n + T('characters.clips_of_up_to', ' clips of up to ') + capSec + T('characters.s_each_one_at_a', 's each, one at a time — ')
    + T('characters.this_mac_s_own_a2v', 'this Mac’s own a2v speed applies per part, so this can take a while. Continue?'))) return;
  // Taken BEFORE the first await and released in finally — a second call
  // returns above without touching this chain's cancel flag.
  _a2vSplitRunning = true;
  _a2vSplitCancel = false;
  try {
    await _a2vSplitChain(capSec, totalDur, fromSec, n);
  } finally {
    _a2vSplitRunning = false;
  }
}
async function _a2vSplitChain(capSec, totalDur, fromSec, n) {
  const status = document.getElementById('audioStudioStatus');
  const w = Math.max(32, Math.round(parseInt(document.getElementById('audioStudioWidth').value || '1024', 10) / 32) * 32);
  const h = Math.max(32, Math.round(parseInt(document.getElementById('audioStudioHeight').value || '576', 10) / 32) * 32);
  const prompt = (document.getElementById('audioStudioPrompt').value || '').trim() || 'A performer sings to camera.';
  const a2vImageEl = document.getElementById('a2v_image');
  let imagePath = (a2vImageEl && a2vImageEl.value) || '';
  // LIPSYNC-6: the same request settings Generate sends. The picked
  // picture's crop position applies to the FIRST part only — later parts
  // anchor on a frame of the previous clip, already at the output size.
  const focusEl = document.getElementById('a2v_image_crop_focus');
  let cropFocus = imagePath ? ((focusEl && focusEl.value) || '0.5') : '';
  const lorasJson = (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras) && _activeLoras.length)
    ? JSON.stringify(_activeLoras.map(l => ({ path: l.path, strength: l.strength })))
    : '';
  const acsEl = document.getElementById('audioConditioningScale');
  const audioConditioningScale = (acsEl && !acsEl.dataset.auto) ? parseFloat(acsEl.value) : null;
  const stemAutoEl = document.getElementById('audioStudioStemAuto');
  const stemAuto = !!(stemAutoEl && stemAutoEl.checked);
  // LIPSYNC-4: loop until the rendered audio reaches the end of the file; `n`
  // is re-estimated as it goes (a clip the server delivered shorter than
  // planned needs one more part). Parts never overlap since PZWH2VYA: each
  // starts at the previous part's measured end. A non-advancing answer falls
  // back to the plain cut, and a hard ceiling stops any runaway.
  const EPS = 0.05;
  const maxParts = 2 * n + 2;
  let nextStart = fromSec;
  let done = 0;
  while (nextStart < totalDur - EPS) {
    const i = done;
    n = Math.max(n, i + Math.ceil((totalDur - nextStart - EPS) / capSec));
    if (_a2vSplitCancel) { if (status) status.textContent = T('characters.split_stopped_after_part', 'Split stopped after part ') + i + ' of ' + n + '.'; return; }
    if (i >= maxParts) break;
    const partDur = Math.min(capSec, totalDur - nextStart);
    const frames = _a2vFramesForSeconds(partDur);
    if (status) status.textContent = T('characters.queueing_part', 'Queueing part ') + (i + 1) + ' of ' + n + ' ('
      + nextStart.toFixed(1) + 's–' + (nextStart + partDur).toFixed(1) + 's)…';
    const fd = new URLSearchParams();
    fd.set('mode', 'a2v');
    fd.set('prompt', prompt);
    fd.set('audio', AUDIO_STUDIO.audioPath);
    if (imagePath) {
      fd.set('image', imagePath);
      if (cropFocus) fd.set('image_crop_focus', cropFocus);
    }
    fd.set('width', String(w));
    fd.set('height', String(h));
    fd.set('frames', String(frames));
    fd.set('seed', '-1');
    if (audioConditioningScale !== null && !Number.isNaN(audioConditioningScale)) {
      fd.set('audio_conditioning_scale', String(audioConditioningScale));
    }
    fd.set('audio_start_time', String(nextStart));
    fd.set('a2v_scene_sound', (document.getElementById('audioStudioSceneSound') || {}).checked ? 'on' : 'off');
    fd.set('a2v_scene_prompt', (document.getElementById('audioStudioScenePrompt') || {}).value || '');
    if (stemAuto) fd.set('audio_stem_auto', 'on');
    fd.set('quality', 'high');
    fd.set('accel', 'off');
    fd.set('enhance', 'off');
    if (lorasJson) fd.set('loras', lorasJson);
    fd.set('preset_label', T('characters.split', 'Split ') + (i + 1) + '/' + n);
    let jobId;
    try {
      const r = await fetch('/queue/add', { method: 'POST', body: fd });
      const res = await r.json().catch(() => ({}));
      if (!r.ok || res.error) throw new Error(res.error || ('HTTP ' + r.status));
      jobId = res.id;
    } catch (e) {
      const msg = T('characters.part', 'Part ') + (i + 1) + T('characters.failed_to_queue', ' failed to queue: ') + (e.message || e)
        + ' — ' + i + ' clip(s) already rendered are safe in Outputs.';
      if (status) status.textContent = msg;
      if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 8000 });
      return;
    }
    const result = await _waitForJob(jobId, (msg) => {
      if (status) status.textContent = T('characters.part', 'Part ') + (i + 1) + ' of ' + n + ': ' + msg;
    });
    if (!result || result.status !== 'done' || !result.output_path) {
      const msg = T('characters.part', 'Part ') + (i + 1) + T('characters.did_not_finish', ' did not finish (') + ((result && result.error) || result?.status || 'timed out')
        + ') — ' + i + ' clip(s) already rendered are safe in Outputs.';
      if (status) status.textContent = msg;
      if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 8000 });
      return;
    }
    done = i + 1;
    // PZWH2VYA: the part PLAYS frames / 24 s of the song (every one of its
    // 8k+1 frames is in the file, and the sound runs that long), which is a
    // little MORE than partDur once frames are rounded up. Ending the part at
    // nextStart + partDur made the next part start inside this one, so the
    // joined film repeated up to 0.33 s at every seam.
    const partEnd = nextStart + frames / 24;
    if (partEnd < totalDur - EPS) {
      // Open the NEXT part on THIS part's own closed-mouth frame — the same
      // primitive "Continue the song" uses — so the picture at the join
      // starts on a closed mouth. The SONG continues exactly where this part
      // ends (the server measures the delivered clip): the anchor only
      // picks the picture and never rewinds the audio (PZWH2VYA). Falls back
      // to the plain cut (still correct, just un-anchored) if the probe fails
      // or its answer is not this part's end.
      let anchored = false;
      try {
        const cr = await fetch('/a2v/continue_song', { method: 'POST', body: new URLSearchParams({ clip: result.output_path }) });
        const cres = await cr.json();
        const at = Number(cres && cres.audio_start_time);
        if (cres && cres.ok && cres.anchor_image && Number.isFinite(at)
            && at > nextStart + EPS && at <= partEnd + EPS) {
          imagePath = cres.anchor_image;
          cropFocus = '';
          nextStart = at;          // the delivered clip's measured end
          anchored = true;
        }
      } catch (e) { /* fall through to the plain cut */ }
      if (!anchored) nextStart = partEnd;
    } else {
      nextStart = partEnd;
    }
    if (typeof poll === 'function') poll();
  }
  if (nextStart < totalDur - EPS) {
    const msg = T('characters.split_stopped_after', 'Split stopped after ') + done + T('characters.clips_at', ' clips at ') + nextStart.toFixed(1)
      + T('characters.s_the_rest_of_the', 's — the rest of the song was not queued. The clips made are safe in Outputs.');
    if (status) status.textContent = msg;
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 8000 });
    return;
  }
  if (status) status.textContent = T('characters.split_into', 'Split into ') + done + T('characters.clips_done_join_them_in', ' clips done — join them in the Editor.');
  if (typeof phosToast === 'function') {
    phosToast(T('characters.split_into', 'Split into ') + done + T('characters.clips_finished_join_them_in', ' clips finished — join them in the Editor.'), { kind: 'success' });
  }
}

// ZB8XPWA6 (29 Nov 2026): "press Generate, it flashes, back to the Generate
// button, no task starts". Every early return used to write ONE grey line in
// #audioStudioStatus, which sits ~430 px above the button: on a laptop it is
// off-screen while the button is on it, so a refused submit looked like a
// click that did nothing. Now every refusal says so in three places: the
// status line, a line right beside the Generate button, and a toast.
function audioStudioSay(msg, kind) {
  const status = document.getElementById('audioStudioStatus');
  if (status) status.textContent = msg || '';
  const near = document.getElementById('audioStudioFooterMsg');
  if (near) {
    near.textContent = msg || '';
    near.hidden = !msg;
    near.classList.toggle('is-error', kind === 'danger');
  }
  if (msg && kind && typeof phosToast === 'function') {
    phosToast(msg, { kind, duration: kind === 'danger' ? 7000 : 4000 });
  }
}
// An EMPTY prompt box is not refused any more: the box's grey placeholder
// reads like a written prompt (in every language), so an empty box is the
// common case, not a mistake. The server gives an empty Lip-sync prompt a
// standard singing performance (A2V_DEFAULT_PROMPT in mlx_ltx_panel.py - a
// model prompt, so it stays English there) and the status line says so.

async function audioStudioGenerate(opts) {
  opts = opts || {};
  const draft = !!opts.draft;
  if (AUDIO_STUDIO.busy) {
    audioStudioSay(T('characters.a2v_still_sending', 'Still sending the last one — wait a moment, then check Now.'), 'info');
    return;
  }
  const status = document.getElementById('audioStudioStatus');
  const btn = document.getElementById(draft ? 'audioStudioDraftBtn' : 'audioStudioGenBtn');
  const promptEl = document.getElementById('audioStudioPrompt');
  let prompt = (promptEl.value || '').trim();
  if (!AUDIO_STUDIO.audioPath) {
    audioStudioSay(T('characters.a2v_needs_audio', 'Add the audio first: drop a WAV, MP3, M4A or FLAC (or a video with sound) into the Audio box above.'), 'danger');
    return;
  }
  const usedDefaultPrompt = !prompt;
  audioStudioSay('');
  // Width / height from free-form inputs; snap to 32 px multiple
  // (LTX latent grid requirement).
  const w = Math.max(32, Math.round(parseInt(document.getElementById('audioStudioWidth').value || '1024', 10) / 32) * 32);
  const h = Math.max(32, Math.round(parseInt(document.getElementById('audioStudioHeight').value || '576', 10) / 32) * 32);
  // Duration from slider → frames at 8k+1 cadence the model expects. Draft
  // clamps the SUBMITTED frame count only — the slider itself is left
  // alone, so it still shows the length Final will use.
  const dur = parseInt(document.getElementById('audioStudioDuration').value || '7', 10);
  const frames = _a2vFramesForSeconds(draft ? Math.min(3, dur) : dur);
  const seedEl = document.getElementById('audioStudioSeed');
  let seed = parseInt((seedEl && seedEl.value) || '-1', 10);
  if (draft && (!Number.isFinite(seed) || seed < 0)) {
    // Resolve -1 to a concrete seed NOW, client-side, and write it back —
    // Final needs to see the same number Draft is about to render with,
    // and the server would otherwise draw its own random seed per job.
    seed = Math.floor(Math.random() * 2147483647);
    if (seedEl) seedEl.value = String(seed);
  }
  // Auto = do not send the field at all; see audioConditioningScaleChanged.
  const acsEl = document.getElementById('audioConditioningScale');
  const audioConditioningScale = (acsEl && !acsEl.dataset.auto)
    ? parseFloat(acsEl.value || String(a2vLaneAudioScale()))
    : null;
  // Offset into the source file. Clamped at 0 here as well as server-side —
  // a negative start would be silently swallowed by load_audio.
  const audioStartEl = document.getElementById('audioStudioStart');
  const audioStart = Math.max(0, parseFloat((audioStartEl && audioStartEl.value) || '0') || 0);
  // VA-03: a start past the end of the known file renders pure silence —
  // refuse it the same way the missing-audio / missing-prompt checks do,
  // rather than spend 10-25 minutes finding out.
  if (AUDIO_STUDIO.audioDuration != null && audioStart >= AUDIO_STUDIO.audioDuration) {
    audioStudioSay(T('characters.start_at', 'Start at (') + audioStart.toFixed(1)
      + T('characters.s_is_past_the_end', ' s) is past the end of this file (') + AUDIO_STUDIO.audioDuration.toFixed(1) + ' s).', 'danger');
    return;
  }
  const _onH3Pre = typeof a2vEngineActive === 'function' && a2vEngineActive() === 'h3';
  let _h3TrimConfirmed = false;
  if (_onH3Pre && !draft && AUDIO_STUDIO.audioDuration != null) {
    const _avail = AUDIO_STUDIO.audioDuration - audioStart;
    if ((dur > 30 && _avail > 30.0) || (dur >= 30 && _avail > 30.25)) {
      const ok = window.confirm(
        T('characters.h3_a2v_trim_confirm',
          'Hailuo H3 Lip-sync renders up to 30 s per clip. This audio has {avail} s left from {start} s and would be trimmed to 30 s.\n\nTrim to 30 s and generate? Press Cancel to keep your selection, move Start at, or switch to LTX.',
          { avail: _avail.toFixed(1), start: audioStart.toFixed(1) })
      );
      if (!ok) {
        audioStudioSay(T('characters.h3_a2v_trim_cancelled', 'Not queued — your audio selection is unchanged.'), 'info');
        return;
      }
      _h3TrimConfirmed = true;
    }
  }

  // "Listen to the voice only" on a Mac without the separator. 4.17.4: while
  // an install runs - or when the panel can start one - the job queues and
  // waits for it (the server decides and answers 400 when it cannot). Only a
  // FAILED install stops the submit here, with its Try again just above.
  const _stemBox = document.getElementById('audioStudioStemAuto');
  const _sepWaits = !!(_stemBox && _stemBox.checked && A2V_SEPARATOR.ready === false);
  const _sepInst = (_sepWaits && ((A2V_SEPARATOR.last || {}).install)) || {};
  if (_sepWaits && !_sepInst.active && _sepInst.state === 'failed') {
    audioStudioRenderSeparator();
    audioStudioSay(T('characters.vocal_separation_did_not_install', 'Vocal separation did not install - press Try again just above, or untick \u201cListen to the voice only\u201d.'), 'danger');
    return;
  }

  AUDIO_STUDIO.busy = true;
  if (btn) btn.disabled = true;
  if (status) status.textContent = T('characters.queueing', 'Queueing…');
  try {
    // Image path lives in the shared .picker hidden input (#a2v_image),
    // not AUDIO_STUDIO.imagePath anymore. Empty string when the user
    // didn't pick one — pure A2V flow.
    const a2vImageEl = document.getElementById('a2v_image');
    const a2vImagePath = (a2vImageEl && a2vImageEl.value) || '';
    const fd = new URLSearchParams();
    fd.set('mode', 'a2v');
    fd.set('prompt', prompt);
    fd.set('audio', AUDIO_STUDIO.audioPath);
    const _onH3 = typeof a2vEngineActive === 'function' && a2vEngineActive() === 'h3';
    if (_onH3) {
      // Hailuo H3 lip-sync: the canvas is the H3 cell's; the length is the
      // seconds asked for (24 fps, H3's own clock — not LTX's 8k+1 grid).
      fd.set('engine', 'h3');
      fd.set('h3_quality', A2V_H3_QUALITY);
      fd.set('h3_orientation', (typeof A2V_H3_ORIENTATION !== 'undefined' && A2V_H3_ORIENTATION === 'portrait') ? 'portrait' : 'landscape');
      fd.set('h3_length', '5s');
      if (_h3TrimConfirmed) fd.set('h3_audio_trim_confirmed', '1');
    }
    if (a2vImagePath) {
      fd.set('image', a2vImagePath);
      // VA-02: the crop-preview overlay's drag position for this picker.
      const focusEl = document.getElementById('a2v_image_crop_focus');
      fd.set('image_crop_focus', (focusEl && focusEl.value) || '0.5');
    }
    fd.set('width', String(w));
    fd.set('height', String(h));
    fd.set('frames', String(_onH3 ? Math.max(24, Math.round((draft ? Math.min(3, dur) : dur) * 24)) : frames));
    fd.set('seed', String(seed));
    if (!_onH3 && audioConditioningScale !== null && !Number.isNaN(audioConditioningScale)) {
      fd.set('audio_conditioning_scale', String(audioConditioningScale));
    }
    fd.set('audio_start_time', String(audioStart));
    if (!_onH3) {
      const sceneEl = document.getElementById('audioStudioSceneSound');
      fd.set('a2v_scene_sound', sceneEl && sceneEl.checked ? 'on' : 'off');
      fd.set('a2v_scene_prompt', (document.getElementById('audioStudioScenePrompt') || {}).value || '');
    }
    // VA-21: vocal-stem seam, exposed on the manual form for the first time.
    const stemAutoEl = document.getElementById('audioStudioStemAuto');
    if (stemAutoEl && stemAutoEl.checked) fd.set('audio_stem_auto', 'on');
    fd.set('quality', 'high');  // A2V is always pipeline-class (Q8 dev or Q4 distilled)
    // No accel, no enhance — A2V uses A2VidPipelineTwoStage's own walks.
    fd.set('accel', 'off');
    fd.set('enhance', 'off');
    // Forward picked LoRAs if any are active in the unified picker.
    if (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras) && _activeLoras.length) {
      const slim = _activeLoras.map(l => ({ path: l.path, strength: l.strength }));
      fd.set('loras', JSON.stringify(slim));
    }
    fd.set('preset_label', (draft ? 'Draft' : (prompt.slice(0, 40) || 'Lip-sync')));
    let r = await fetch('/queue/add', { method: 'POST', body: fd });
    if (!r.ok) {
      let txt = await r.text();
      if (r.status === 400 && _onH3 && txt.indexOf('h3_audio_trim_required') >= 0) {
        const errMsg = audioStudioSubmitError(r.status, txt);
        if (window.confirm(errMsg + '\n\n' + T('characters.h3_a2v_trim_confirm_retry', 'Trim to 30 s and generate anyway?'))) {
          fd.set('h3_audio_trim_confirmed', '1');
          r = await fetch('/queue/add', { method: 'POST', body: fd });
          if (!r.ok) txt = await r.text();
        } else {
          audioStudioSay(T('characters.h3_a2v_trim_cancelled', 'Not queued — your audio selection is unchanged.'), 'info');
          return;
        }
      }
      if (!r.ok) {
        if (r.status === 400 && txt.indexOf('vocal_separator_missing') >= 0) {
          A2V_SEPARATOR.ready = false;
          audioStudioRefreshSeparator();
        }
        throw new Error(audioStudioSubmitError(r.status, txt));
      }
    }
    if (status) {
      audioStudioSay('');
      status.textContent = (draft
        ? T('characters.draft_queued_3s_same_seed', 'Draft queued (~3s, same seed) — check the mouth, then Generate the full clip.')
        : T('characters.submitted_watch_now_recent', 'Submitted. Watch Now / Recent.'))
        + (_sepWaits ? T('characters.it_starts_when_vocal_separation', ' It starts when vocal separation finishes installing.') : '')
        + (usedDefaultPrompt ? ' ' + T('characters.a2v_used_default_prompt', 'The prompt box was empty, so a standard singing performance was used \u2014 edit it and Generate again to direct it.') : '');
    }
    if (_sepWaits) audioStudioRefreshSeparator();
    if (typeof phosToast === 'function') {
      phosToast(draft
        ? T('characters.draft_queued_3s_at_this', 'Draft queued · ~3s at this seed — watch Now, then Generate for the full clip')
        : T('characters.queued_audio_video_clip_watch', 'Queued Audio → Video clip · watch Now'), { kind: 'success' });
    }
    const nowTab = document.querySelector('.tabs button[data-tab="now"]');
    if (nowTab) {
      nowTab.classList.add('flash');
      setTimeout(() => nowTab.classList.remove('flash'), 1200);
    }
  } catch (e) {
    audioStudioSay(T('characters.a2v_not_started', 'Not started: ') + (e.message || 'unknown'), 'danger');
  } finally {
    AUDIO_STUDIO.busy = false;
    if (btn) btn.disabled = false;
  }
}

// ====== Train Character pane ================================================
// In-progress dataset state. The job_id is minted by the server on the FIRST
// upload of a session and echoed back on every subsequent /train/upload so
// the whole batch lands in one folder under state/train_character/<id>/.
globalThis.TRAIN = {
  jobId: null,
  // Mirror of the server-side image list. Each: {filename, path, src}.
  images: [],
  // Mirrors the server's TRAIN_DEFAULT_PRESET. Character defaults to HIGH:
  // it is the only recipe ever graded on a face, and for two months the panel
  // pre-selected + badged Quick instead, which is how a first-time user spent
  // his GPU hours on a 1.98e-04 adapter (#62). Style defaults to Quick — a
  // look is what rank 8/16 is genuinely good at.
  defaultPresets: BOOT.train_default_preset || { character: 'high', style: 'quick' },
  preset: (BOOT.train_default_preset && BOOT.train_default_preset.character) || 'high',
  // True once the user has clicked a preset pill themselves. Until then the
  // train-type toggle is free to snap the preset to that type's default; once
  // it is true, the panel never overrides a deliberate choice.
  presetTouched: false,
  // Train type — 'character' (face + optional voice) or 'style' (no voice,
  // aesthetic LoRA). Drives the preset table lookup + UI visibility (Voice
  // card hides for style; guidance + labels swap). Mirrors the server-side
  // TRAIN_TYPES tuple in mlx_ltx_panel.py.
  trainType: 'character',
  // Local mirror of the server preset table. BOOT carries the authoritative,
  // hardware-adjusted version so 48 GB Macs see the compact training profile
  // instead of the old 64 GB-class defaults. Static fallbacks below are only
  // for damaged/old boot payloads.
  //
  // Schema change 2026-05-19: presets describe EPOCHS, not steps. Actual
  // step count is computed from `epochs × image_count` at the consumer
  // (trainComputeSteps below) so the same preset auto-scales with
  // dataset size. Advanced trainSteps override still wins.
  presets: BOOT.train_presets || {
    quick:  { epochs:  30, rank: 8,  resolution: 512, seconds_per_step: 1.5, ram_peak_gb: 12,
              label: T('characters.quick', 'Quick'),  subtitle: '~30 epochs · rank 8 · 512px', max_steps: 3000 },
    medium: { epochs:  60, rank: 16, resolution: 576, seconds_per_step: 2.2, ram_peak_gb: 18,
              label: T('characters.medium', 'Medium'), subtitle: '~60 epochs · rank 16 · 576px', max_steps: 5000 },
    high:   { epochs: 100, rank: 32, resolution: 512, seconds_per_step: 2.0, ram_peak_gb: 28,
              label: T('characters.high', 'High'),   subtitle: '~100 epochs · rank 32 · 512px (v2 recipe)', max_steps: 7000 },
  },
  // Mirror of the server-side TRAIN_STYLE_PRESETS. Style table differs from
  // character: quick uses rank 16 (not rank 8), and "high" adds epochs not
  // rank (rank 32 is the validated capacity ceiling for our LTX-2.3 stack).
  stylePresets: BOOT.train_style_presets || {
    quick:  { epochs:  30, rank: 16, resolution: 512, seconds_per_step: 1.5, ram_peak_gb: 12,
              label: T('characters.quick', 'Quick'),  subtitle: '~30 epochs · rank 16 · 512px', max_steps: 3000 },
    medium: { epochs:  60, rank: 32, resolution: 512, seconds_per_step: 2.0, ram_peak_gb: 18,
              label: T('characters.medium', 'Medium'), subtitle: '~60 epochs · rank 32 · 512px', max_steps: 5000 },
    high:   { epochs: 100, rank: 32, resolution: 512, seconds_per_step: 2.0, ram_peak_gb: 28,
              label: T('characters.high', 'High'),   subtitle: '~100 epochs · rank 32 · 512px', max_steps: 7000 },
  },
  trainProfile: BOOT.train_profile || {},
  // Voice (optional) state. `voiceFile` is the server-saved record once
  // an upload completes; `voiceEnabled` mirrors the toggle.
  //
  // Default voiceEnabled = TRUE so the checkbox reads "audio LoRA: on"
  // even before the user uploads a clip. The checkbox is still HTML-
  // disabled until upload, so the user can't actually submit
  // train_audio=true without a voice file — trainStart() gates on
  // `voiceEnabled && voiceFile` (line ~19334), so this default is a
  // visual signal ("we'll train audio if you give us a clip") rather
  // than a behavioral trap. After upload the disabled flag flips off
  // and the user can uncheck if they want face-only.
  voiceFile: null,           // {filename, path, size, audioUrl}
  voiceEnabled: true,         // default ON visually; behaviorally gated on voiceFile
  voicePreset: 'standard',    // 'smoke' | 'standard' | 'long'
  voicePresets: {
    smoke:    { steps: 100, label: T('characters.smoke', 'Smoke'),    sub: T('characters.7_min_wall', '~7 min wall') },
    standard: { steps: 250, label: T('characters.standard', 'Standard'), sub: T('characters.17_min_wall', '~17 min wall') },
    long:     { steps: 500, label: T('characters.long', 'Long'),     sub: T('characters.33_min_wall', '~33 min wall') },
  },
  // ~30 s/step on M4 Max. Mirrors TRAIN_AUDIO_SECONDS_PER_STEP py-side;
  // these labels are guidance not contract.
  voiceSecondsPerStep: 30,
  initialised: false,
};

// Helper — returns the right preset table for the current train type.
// Centralizes the lookup so trainUpdateEstimate / trainUpdateButtonState
// don't each have to know about both tables.
function trainActivePresets() {
  return TRAIN.trainType === 'style' ? TRAIN.stylePresets : TRAIN.presets;
}

// The preset this panel recommends for the active train type. Served by the
// backend (TRAIN_DEFAULT_PRESET) so the badge, the pre-selection and make_job's
// fallback are one decision in one place.
function trainRecommendedPreset() {
  const map = TRAIN.defaultPresets || {};
  const key = map[TRAIN.trainType];
  const table = trainActivePresets();
  if (key && table && table[key]) return key;
  return (table && table.high) ? 'high' : 'quick';
}

function trainActivePreset() {
  const table = trainActivePresets();
  return table[TRAIN.preset] || table[trainRecommendedPreset()] || {};
}

function trainUpdatePresetButtons() {
  const table = trainActivePresets();
  const recommended = trainRecommendedPreset();
  document.querySelectorAll('#trainPresetGroup .pill-btn').forEach((b) => {
    const key = b.dataset.trainPreset;
    b.classList.toggle('active', key === TRAIN.preset);
    // The badge follows the recommendation instead of being nailed to one
    // pill in the HTML. A badge on a preset that cannot do the job the tab
    // is for is the interface lying, and that is the whole of #62.
    const badge = b.querySelector('[data-rec-slot]');
    if (badge) badge.hidden = (key !== recommended);
  });
  const subIds = {
    quick: 'trainPresetQuickSub',
    medium: 'trainPresetMediumSub',
    high: 'trainPresetHighSub',
  };
  Object.keys(subIds).forEach((key) => {
    const el = document.getElementById(subIds[key]);
    const p = table[key];
    const text = trainSubtitleText(p);
    if (el && text) el.textContent = text;
  });
  trainUpdatePresetNote();
}

// Plain words on the pills (owner rule, 1 Dec 2026: what people get, never
// rank / epochs / projections). The server names the sentence by `sub_key`;
// its English `subtitle` is only a fallback for a key this page lacks.
function trainSubtitleText(p) {
  if (!p) return '';
  const subs = {
    quick: T('characters.train_sub_quick', 'Fastest · good for a look or a style, not for a face'),
    medium: T('characters.train_sub_medium', 'Slower · more detail, still not reliable for a face'),
    high: T('characters.train_sub_high', 'Slowest · the one that holds a face'),
    quick_small: T('characters.train_sub_quick_small', 'A short test run · a rough look, not a face'),
    medium_small: T('characters.train_sub_medium_small', 'A longer test run · a look, not a face'),
    high_small: T('characters.train_sub_high_small', 'The longest run here · still a look, not a face'),
    style_quick: T('characters.train_sub_style_quick', 'Fastest · a first try at the look'),
    style_medium: T('characters.train_sub_style_medium', 'More room for a complex look'),
    style_high: T('characters.train_sub_style_high', 'The most room · slowest'),
    style_small: T('characters.train_sub_style_small', 'A short run · a light touch of the look'),
    style_small_more: T('characters.train_sub_style_small_more', 'A longer run · a little more of the look'),
  };
  return (p.sub_key && subs[p.sub_key]) || p.subtitle || '';
}

// The sentence under the pills: what each choice does on THIS Mac, how long
// it takes and how well it holds a face. Three kinds of Mac:
//   64 GB and up   - High is the face recipe at full speed.
//   48 to 63 GB    - High is the same face recipe; Quick/Medium stay short (profile.slow).
//   under 48 GB    - no choice holds a face (profile.compact).
function trainUpdatePresetNote() {
  const el = document.getElementById('trainPresetNote');
  if (!el) return;
  const profile = TRAIN.trainProfile || {};
  const compact = !!profile.compact;
  const slow = !!profile.slow;
  // Since 5.0.82 every help note opens only from its "?" (tips.js helpPin); the
  // pill words carry the must-know part ("a look, not a face") on their own.
  const ram = profile.ram_gb ? `${profile.ram_gb} GB` : '';
  const floor = Number(profile.face_min_ram_gb || 48);
  if (TRAIN.trainType === 'style') {
    el.textContent = compact
      ? T('characters.train_note_style_small', 'This Mac makes a lighter version of a style: expect a gentle touch rather than a strong look.')
      : T('characters.train_note_style', 'A style teaches a look, not a person, so Quick is a good place to start. Medium and High give a more complex look more room, and take longer.');
    return;
  }
  if (compact) {
    el.innerHTML =
      '<strong>' + escapeHtml(T('characters.train_note_small_head', 'This Mac has {ram}, which is not enough memory to learn a face reliably.', { ram })) + '</strong> ' +
      escapeHtml(T('characters.train_note_small_body', 'Every choice here makes a lighter version: good for a look, a style or a rough likeness, not a true likeness of a person. That is the Mac, not your photos. Learning a face properly needs {floor} GB of memory or more.', { floor }));
    return;
  }
  if (slow) {
    el.innerHTML =
      '<strong>' + escapeHtml(T('characters.train_note_slow_head', 'On this Mac, High learns a face the same way as on bigger Macs.')) + '</strong> ' +
      escapeHtml(T('characters.train_note_slow_body', 'With 20 to 30 photos expect several hours (the time is shown below), so it is a good one to leave running overnight. Quick and Medium are short test runs: they catch a look, not a face.'));
    return;
  }
  // SYS-15: outcome language up front; the measurement stays available for
  // anyone who wants it (or is filing a bug report) behind a disclosure.
  el.innerHTML =
    '<strong>' + escapeHtml(T('characters.train_note_full_head', 'High is the one that holds a face.')) + '</strong> ' +
    escapeHtml(T('characters.train_note_full_body', 'It is also the slowest. Quick and Medium are faster and good for a look or a style, but neither has held a person\'s face in our tests.')) +
    '<details class="h3-diag"><summary>Measured numbers</summary>' +
    '<p>Measured with <code>lora_compat.py</code>: rank-32 (High) adapters ' +
    'that carry an identity sit at 5.4e-04 to 1.6e-03 delta_rms. Quick\'s ' +
    T('characters.rank_8_has_measured_1', 'rank 8 has measured 1.54e-04 and 1.98e-04 on real datasets — at or ') +
    'under the 2.0e-04 floor no working adapter has been below.</p></details>';
}

function trainDisableSelectAbove(selectId, maxValue) {
  const sel = document.getElementById(selectId);
  const max = Number(maxValue || 0);
  if (!sel || !max) return;
  Array.from(sel.options).forEach((opt) => {
    if (!opt.value) {
      opt.disabled = false;
      return;
    }
    const n = Number(opt.value);
    opt.disabled = Number.isFinite(n) && n > max;
  });
  const selected = Number(sel.value || 0);
  if (selected && selected > max) sel.value = '';
}

function trainApplyAdvancedLimits() {
  const preset = trainActivePreset();
  const maxRank = Number(preset.max_rank || TRAIN.trainProfile.max_rank || 0);
  const maxResolution = Number(preset.max_resolution || TRAIN.trainProfile.max_resolution || 0);
  const maxSteps = Number(preset.max_steps || TRAIN.trainProfile.max_steps || 0);
  if (maxRank) trainDisableSelectAbove('trainRank', maxRank);
  if (maxResolution) trainDisableSelectAbove('trainResolution', maxResolution);
  const stepsInput = document.getElementById('trainSteps');
  if (stepsInput && maxSteps) {
    stepsInput.max = String(maxSteps);
    const current = Number(stepsInput.value || 0);
    if (current && current > maxSteps) stepsInput.value = '';
  }
}

function trainUpdateAdvancedFields() {
  trainApplyAdvancedLimits();
}

// ============================================================================
// CHARACTERS TAB — discover paired LoRAs, pick one, type the scene, ship.
// ============================================================================
//
// Server endpoints:
//   GET  /characters                  — discover bundles, returns list
//   GET  /characters/<id>/preview     — serve the sample training image
//   POST /characters/<id>/generate    — assemble prompt + queue render job
//
// Recipe defaults (TC=1.8, stage1=10/stage2=3, cfg=3.0, seed=-1,
// enhance=false, video_skip=1+audio_skip=1) are applied server-side per
// docs/API.md. The UI collects prompt (trigger pre-filled) + duration +
// quality. Draft/Pro use the generation's graded default; LTX-2.5 also offers
// the two-stage High canvases. All four tokens come from BOOT.ltx.character.

window.CHARACTERS = {
  list: [],            // [{id, name, trigger, pronoun, subject_noun, sample_image_url, ...}]
  selected: null,      // currently-composing character (object from list)
  duration: '7s',      // 5s | 7s | 10s | 15s
  quality: 'pro',      // token: draft | pro | high | high720 (last two: 2.5)
  // ONE CHARACTER, ONE PAIR OF STRENGTHS, WHICHEVER SURFACE LAUNCHED IT.
  // These were 0.8 and "applied to both face_lora and audio_lora" — a 2.3-era
  // correction for over-baked quirks at 5000 steps, and a comment that stopped
  // being true when the server split the two files. The server has defaulted
  // face 1.0 / voice 1.0 since; this surface kept sending 0.8 and never sent a
  // voice value at all, so the same character rendered face 0.8 / voice 1.0
  // here and face 1.0 / voice 1.0 from the Manual tab. Same numbers on both
  // lanes or the surfaces disagree again.
  charStrength: 1.0,
  voiceStrength: 1.0,
  // Reference audio for i2v_clean_audio mode (character lip-syncs to
  // this clip). Image-to-video deliberately omitted on the Characters
  // surface per Mr Bizarro 2026-05-16.
  audioPath: null,     // server-side path returned by /upload
  audioName: null,     // original filename for display
  // Extra LoRAs are NOT tracked here — the Characters tab portals the
  // Manual tab's existing #lorasDetails picker into its compose card
  // and reads window._activeLoras directly on submit. One source of
  // truth, no duplicated picker UI.
  loading: false,
  initialised: false,
};

// Triples: [value, short chip label, full descriptive text used in
// the assembled prompt + as a tooltip on the chip].
const CHARACTERS_FRAMING = [
  ['ECU', 'ECU', 'extreme close-up'],
  ['CU',  'CU',  'close-up'],
  ['MCU', 'MCU', 'medium close-up'],
  ['MS',  'MS',  T('characters.medium_shot', 'medium shot')],
  ['LS',  'LS',  T('characters.long_shot', 'long shot')],
];
// DERIVED from the engine's own length table, not typed. This was the fourth
// independent duration vocabulary in the panel (after the storyboard card's
// [3,5,7,10], the Manual strip and H3's table), and four tables for one concept
// is how the 7-second lie happened. The blurb is the table's own.
const CHARACTERS_DURATION = (((BOOT.ltx || {}).lengths) || [])
  .filter(l => l.offered !== false)
  .map(l => [l.key, l.label, `${l.seconds} seconds — ${l.blurb}`]);
// DERIVED from BOOT.ltx.character — the same server-resolved table the
// composer's character strip renders, so the two surfaces cannot disagree
// about what a character render is.
//
// It used to be a hardcoded pair, `draft` / `high`, carrying 2.3-era wall times
// and "Turbo". Two problems at once: there was no way for the tab to ASK for
// the graded 2.5 path (q8 + distilled), and `high` on 2.5 meant the two-stage
// HQ pipeline plus the 29.5 GB add-on — so the tab was offering the only two
// choices that were wrong.
//
// Each tuple's fourth item is the server row. That makes install routing use
// the same pack/pipeline fields as the main High chips.
const CHARACTERS_QUALITY = (() => {
  const c = ((BOOT.ltx || {}).character) || {};
  const rows = Array.isArray(c.tokens) && c.tokens.length
    ? c.tokens
    : [c.draft, c.pro].filter(Boolean);
  if (!rows.length) {
    return [['pro', 'Q8 Pro', T('characters.q8_pro_the_graded_default', 'Q8 Pro — the graded default character recipe'), null]];
  }
  return rows.map(row => [
    row.key,
    row.label,
    `${row.label} — ${row.width}×${row.height}, ${row.tier}`,
    row,
  ]);
})();
// Look-up by value → full descriptive text (the third tuple slot).
const CHARACTERS_FRAMING_TEXT = Object.fromEntries(
  CHARACTERS_FRAMING.map(([v, , full]) => [v, full])
);

async function downloadSampleCharacter() {
  // Class-based (not id) so the button can live in more than one empty state
  // (the Character-mode strip AND the standalone Characters grid) and both
  // update together.
  const btns = Array.from(document.querySelectorAll('.js-get-sample-char'));
  const statuses = Array.from(document.querySelectorAll('.js-get-sample-char-status'));
  if (!btns.length) return;
  const setStatus = (msg) => statuses.forEach(s => { s.hidden = false; s.textContent = msg; });
  const setDisabled = (v) => btns.forEach(b => { b.disabled = v; });
  setDisabled(true);
  setStatus(T('characters.starting_817_mb_one_time', 'Starting… (~817 MB, one-time)'));
  const finishOk = async (msg) => {
    setStatus(msg);
    // Re-init the picker(s) so the new character appears + the empty state hides.
    try { if (typeof charactersInit === 'function') await charactersInit(); } catch (_) {}
    try { if (typeof refreshManualCharacters === 'function') await refreshManualCharacters(); } catch (_) {}
    setDisabled(false);
  };
  try {
    const r = await fetch('/characters/download-sample', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (j && j.already) { await finishOk(T('characters.already_installed_bizarro_is_in', 'Already installed — "Bizarro" is in your characters.')); return; }
    if (!r.ok && r.status !== 202) { throw new Error((j && j.error) || ('HTTP ' + r.status)); }
    const poll = setInterval(async () => {
      let s;
      try { s = await (await fetch('/characters/download-sample/status')).json(); }
      catch (_) { return; }
      if (s.status === 'downloading') {
        setStatus(T('characters.downloading', 'Downloading… ') + (s.mb || 0) + ' / ' + (s.total_mb || '?') + ' MB');
      } else if (s.status === 'done' || s.present) {
        clearInterval(poll);
        await finishOk(T('characters.installed_bizarro_is_in_your', 'Installed! "Bizarro" is in your characters now — pick it to start.'));
      } else if (s.status === 'error') {
        clearInterval(poll);
        setStatus(T('characters.download_failed', 'Download failed: ') + (s.error || 'unknown') + T('characters.try_again_2', ' — try again.'));
        setDisabled(false);
      }
    }, 2500);
  } catch (e) {
    setStatus(T('characters.could_not_start', 'Could not start: ') + (e.message || e));
    setDisabled(false);
  }
}

async function charactersInit() {
  // Idempotent. The grid is the default view; compose state only
  // appears after the user picks a card.
  if (!window.CHARACTERS.initialised) {
    window.CHARACTERS.initialised = true;
    charactersRenderChips();
    charactersSyncStrengthControls();   // the slider shows what we will submit
    charactersBackToGrid();   // ensure grid state visible
  }
  await charactersLoadList();
}

async function charactersLoadList() {
  if (window.CHARACTERS.loading) return;
  window.CHARACTERS.loading = true;
  const grid = document.getElementById('charactersGrid');
  const empty = document.getElementById('charactersEmpty');
  if (grid) grid.innerHTML = '<div class="characters-loading">Scanning <code>' + escapeHtml(ltxLorasDirText()) + '</code>…</div>';
  if (empty) empty.hidden = true;
  try {
    const r = await fetch('/characters', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    window.CHARACTERS.list = Array.isArray(j.characters) ? j.characters : [];
    charactersRenderGrid();
  } catch (e) {
    if (grid) grid.innerHTML = `<div class="characters-loading">Couldn't load characters: ${charactersEscapeHtml(String(e.message || e))}</div>`;
  } finally {
    window.CHARACTERS.loading = false;
  }
}

function charactersRenderGrid() {
  const grid = document.getElementById('charactersGrid');
  const empty = document.getElementById('charactersEmpty');
  if (!grid) return;
  const list = window.CHARACTERS.list || [];
  if (list.length === 0) {
    grid.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  const cards = list.map(c => {
    const img = c.sample_image_url
      ? `<img class="characters-card-img" src="${charactersEscapeAttr(c.sample_image_url)}" alt="${charactersEscapeAttr(c.name || c.trigger)}" loading="lazy">`
      : `<div class="characters-card-placeholder">${charactersEscapeHtml((c.name || c.trigger || '?').slice(0, 1).toUpperCase())}</div>`;
    // Silent characters: muted-speaker overlay on the avatar + a small
    // "Silent" pill in the chip row. has_voice is set server-side by
    // list_characters() based on whether <trigger>.audio.safetensors
    // exists alongside the face LoRA.
    const silentOverlay = c.has_voice
      ? ''
      : `<span class="characters-card-silent-overlay" title="${TA('characters.no_voice_lora_character_is', 'No voice LoRA — character is silent')}">
           <svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>
         </span>`;
    const silentBadge = c.has_voice
      ? ''
      : `<span class="characters-silent-badge" title="${TA('characters.no_voice_lora_on_disk', 'No voice LoRA on disk — train one via the Train tab')}">
           <svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>${T('characters.silent', 'Silent')}
         </span>`;
    return `
      <div class="characters-card" role="button" tabindex="0"
           data-character-id="${charactersEscapeAttr(c.id)}"
           onclick="charactersOpenCompose(${escapeHtml(JSON.stringify(String(c.id)))})"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();charactersOpenCompose(${escapeHtml(JSON.stringify(String(c.id)))})}">
        ${img}
        ${silentOverlay}
        <div class="characters-card-meta">
          <div class="characters-card-name">${charactersEscapeHtml(c.name || c.trigger)}</div>
          <div class="characters-card-chips">
            <code class="characters-trigger-chip">${charactersEscapeHtml(c.trigger)}</code>
            <span class="characters-pronoun-chip">${charactersEscapeHtml((c.pronoun || 'they') + ' · ' + (c.subject_noun || 'person'))}</span>
            ${silentBadge}
          </div>
        </div>
      </div>`;
  }).join('');
  grid.innerHTML = cards;
}

function charactersRenderChips() {
  // Each option is [value, shortLabel, fullText, serverRow]. The chip face shows
  // the short label (so 5 framing options fit on one row at ~420px);
  // the full text lives on `title` for accessibility / hover discovery.
  const renderGroup = (containerId, options, current, fieldName) => {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = options.map(([val, label, full, row]) => {
      const needsInstall = fieldName === 'quality' && row
        && typeof ltxCellNeedsInstall === 'function' && ltxCellNeedsInstall(row);
      const title = needsInstall && typeof ltxCellInstallLabel === 'function'
        ? ltxCellInstallLabel(row) : (full || label);
      return (
      `<button type="button" class="characters-chip${val === current ? ' active' : ''}${needsInstall ? ' needs-install' : ''}"
               data-val="${charactersEscapeAttr(val)}"
               data-pipeline="${charactersEscapeAttr((row && row.pipeline) || '')}"
               title="${charactersEscapeAttr(title)}"
               onclick="charactersPickChip(${escapeHtml(JSON.stringify(String(fieldName)))}, ${escapeHtml(JSON.stringify(String(val)))})">${charactersEscapeHtml(label)}</button>`
      );
    }).join('');
  };
  renderGroup('charactersDurationChips', CHARACTERS_DURATION, window.CHARACTERS.duration, 'duration');
  renderGroup('charactersQualityChips',  CHARACTERS_QUALITY,  window.CHARACTERS.quality,  'quality');
}

function charactersPickChip(field, val) {
  if (field !== 'duration' && field !== 'quality') return;
  if (field === 'quality') {
    const option = CHARACTERS_QUALITY.find(([key]) => key === val);
    const row = option && option[3];
    if (row && typeof ltxCellNeedsInstall === 'function'
        && ltxCellNeedsInstall(row)) {
      if (typeof openModelsModal === 'function') openModelsModal();
      return;
    }
  }
  window.CHARACTERS[field] = val;
  charactersRenderChips();
}

function charactersOpenCompose(id) {
  const c = (window.CHARACTERS.list || []).find(x => x.id === id);
  if (!c) return;
  window.CHARACTERS.selected = c;
  // Every entry to the compose view repaints the strength control from state,
  // so a value restored by Load Params is on screen before the user can submit.
  charactersSyncStrengthControls();

  // Toggle states.
  const grid = document.getElementById('charactersGridState');
  const compose = document.getElementById('charactersComposeState');
  if (grid) grid.hidden = true;
  if (compose) compose.hidden = false;

  // Populate the avatar.
  const av = document.getElementById('charactersComposeAvatar');
  const placeholder = document.getElementById('charactersComposeAvatarPlaceholder');
  if (av) {
    if (c.sample_image_url) {
      av.innerHTML = `<img src="${charactersEscapeAttr(c.sample_image_url)}" alt="${charactersEscapeAttr(c.name || c.trigger)}">`;
    } else {
      av.innerHTML = `<div class="characters-avatar-placeholder">${charactersEscapeHtml((c.name || c.trigger || '?').slice(0, 1).toUpperCase())}</div>`;
    }
  }

  // Populate the titles + chips.
  const nameEl = document.getElementById('charactersComposeName');
  if (nameEl) nameEl.textContent = c.name || c.trigger;
  const trigEl = document.getElementById('charactersComposeTrigger');
  if (trigEl) trigEl.textContent = c.trigger;
  const pronounEl = document.getElementById('charactersComposePronoun');
  if (pronounEl) pronounEl.textContent = `${c.pronoun || 'they'} · ${c.subject_noun || 'person'}`;

  // Silent indicator in the compose head. Reuses the same badge style as
  // the grid card so the state is obvious wherever the character is shown.
  let silentEl = document.getElementById('charactersComposeSilent');
  const chipRow = pronounEl ? pronounEl.parentElement : null;
  if (!c.has_voice) {
    if (!silentEl && chipRow) {
      silentEl = document.createElement('span');
      silentEl.id = 'charactersComposeSilent';
      silentEl.className = 'characters-silent-badge';
      silentEl.title = T('characters.no_voice_lora_train_one', 'No voice LoRA — train one via the Train tab');
      silentEl.innerHTML =
        '<svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>Silent';
      chipRow.appendChild(silentEl);
    } else if (silentEl) {
      silentEl.hidden = false;
    }
  } else if (silentEl) {
    silentEl.hidden = true;
  }

  // Silent characters can't benefit from audio_skip_step (no audio LoRA
  // to skip-guidance). Force Turbo off and disable the checkbox so users
  // aren't confused by a no-op. The label gets a tooltip explaining why.
  const turboCb = document.getElementById('charactersTurbo');
  if (turboCb) {
    turboCb.disabled = !c.has_voice;
    if (!c.has_voice) {
      turboCb.checked = false;
      turboCb.title =
        T('characters.this_character_has_no_voice', 'This character has no voice LoRA — Turbo (audio skip-guidance) ') +
        T('characters.is_unavailable_train_a_voice', 'is unavailable. Train a voice via the Train tab to enable.');
    } else {
      turboCb.title = '';
    }
  }

  // Pre-fill the prompt textarea with the trigger word as a starting
  // point so the user keeps it in their prompt. They can edit anything
  // around it but the trigger is what binds identity. Cursor lands at
  // the end so they can immediately type the rest of their scene.
  const ta = document.getElementById('charactersPrompt');
  if (ta) {
    ta.value = `${c.trigger} `;
    setTimeout(() => {
      ta.focus();
      const len = ta.value.length;
      ta.setSelectionRange(len, len);
    }, 60);
  }
  const toast = document.getElementById('charactersToast');
  if (toast) { toast.hidden = true; toast.textContent = ''; toast.classList.remove('error'); }
  // Reset audio state when switching characters.
  charactersClearAudio();
  // Portal the unified LoRA picker into this compose card. Same picker
  // the Manual tab uses (#lorasDetails) — moved here while the user is
  // composing a character clip, so stack-on-top-of-character LoRAs
  // (cinematronx style, etc.) use the same UI everywhere.
  if (typeof _portalLoraPicker === 'function') {
    _portalLoraPicker('characters');
  }
}

function charactersBackToGrid() {
  window.CHARACTERS.selected = null;
  const grid = document.getElementById('charactersGridState');
  const compose = document.getElementById('charactersComposeState');
  if (grid) grid.hidden = false;
  if (compose) compose.hidden = true;
  // Move the LoRA picker back to its declared home (Manual tab #genForm)
  // so that tab's FormData submit still picks up #lorasJson.
  if (typeof _portalLoraPicker === 'function') {
    _portalLoraPicker('video');
  }
}

// Preview removed — the user's prompt IS what the model sees, verbatim.
// Stub kept so legacy oninput hooks calling it don't error.
function charactersUpdatePreview() { /* no-op (preview block removed) */ }

// ---- Reference audio upload (Characters compose card) -----------------

async function charactersHandleAudioUpload(ev) {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const fnameEl = document.getElementById('charactersAudioFname');
  const clearEl = document.getElementById('charactersAudioClear');
  if (fnameEl) fnameEl.textContent = 'uploading…';
  try {
    const fd = new FormData();
    fd.append('audio', file);  // /upload accepts both `image` and `audio` field names
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    window.CHARACTERS.audioPath = j.path;
    window.CHARACTERS.audioName = file.name;
    if (fnameEl) fnameEl.textContent = file.name;
    if (clearEl) clearEl.hidden = false;
  } catch (e) {
    if (fnameEl) fnameEl.textContent = T('characters.upload_failed', 'upload failed: ') + (e.message || e);
  }
  ev.target.value = '';
}

function charactersClearAudio() {
  window.CHARACTERS.audioPath = null;
  window.CHARACTERS.audioName = null;
  const fnameEl = document.getElementById('charactersAudioFname');
  const clearEl = document.getElementById('charactersAudioClear');
  if (fnameEl) fnameEl.textContent = 'none';
  if (clearEl) clearEl.hidden = true;
}

function charactersUpdateStrengthDisplay(val) {
  const v = parseFloat(val);
  if (!isFinite(v)) return;
  window.CHARACTERS.charStrength = v;
  const out = document.getElementById('charactersStrengthValue');
  if (out) out.textContent = v.toFixed(2);
}

// THE CONTROL IS RENDERED FROM THE STATE, NEVER THE OTHER WAY AROUND.
// The slider's `value` was hardcoded in the markup, so when the state default
// moved to 1.0 the two silently disagreed: an untouched form DISPLAYED 0.80 and
// SUBMITTED 1.0. The user reads one number and gets another, and no amount of
// care in the submit path can fix a control that was never told what it holds.
// Called on every entry to the compose view and after Load Params.
function charactersSyncStrengthControls() {
  const v = Number(window.CHARACTERS.charStrength ?? 1.0);
  const slider = document.getElementById('charactersStrength');
  if (slider) {
    // The markup's min/max must not silently clamp the state either.
    const lo = parseFloat(slider.min), hi = parseFloat(slider.max);
    if (isFinite(lo) && v < lo) slider.min = String(v);
    if (isFinite(hi) && v > hi) slider.max = String(v);
    slider.value = String(v);
  }
  const out = document.getElementById('charactersStrengthValue');
  if (out) out.textContent = v.toFixed(2);
}

async function charactersGenerate() {
  const c = window.CHARACTERS.selected;
  if (!c) return;
  const qualityRow = (CHARACTERS_QUALITY.find(
    ([key]) => key === window.CHARACTERS.quality) || [])[3];
  if (qualityRow && typeof ltxCellNeedsInstall === 'function'
      && ltxCellNeedsInstall(qualityRow)) {
    if (typeof openModelsModal === 'function') openModelsModal();
    return;
  }
  const btn = document.getElementById('charactersGenerateBtn');
  const labelSpan = btn ? btn.querySelector('.characters-generate-label') : null;
  const busySpan  = btn ? btn.querySelector('.characters-generate-busy')  : null;
  const promptEl = document.getElementById('charactersPrompt');
  const toast = document.getElementById('charactersToast');
  const prompt_body = (promptEl?.value || '').trim();
  if (btn) btn.disabled = true;
  if (labelSpan) labelSpan.hidden = true;
  if (busySpan)  busySpan.hidden  = false;
  if (toast) { toast.hidden = true; toast.textContent = ''; toast.classList.remove('error'); }

  const fd = new URLSearchParams();
  // The textarea content IS the prompt — passed verbatim. The backend
  // no longer composes anything around it (no framing prefix, no
  // 'Photorealistic, cinematic, atmospheric.' suffix). The trigger
  // word was pre-filled in the textarea so it's already in here.
  fd.set('prompt_body', prompt_body);
  fd.set('duration', window.CHARACTERS.duration);
  fd.set('quality',  window.CHARACTERS.quality);
  // Character LoRA strength — passed through so the backend can apply
  // it to both face_lora and audio_lora at job-build time.
  // BOTH strengths, always. Sending only the face left the voice to the
  // server's default, which meant this surface could not express the pair it
  // was showing and a sidecar could never round-trip it.
  fd.set('character_strength', String(window.CHARACTERS.charStrength ?? 1.0));
  fd.set('character_voice_strength', String(window.CHARACTERS.voiceStrength ?? 1.0));
  // Reference audio (i2v_clean_audio mode) — optional.
  if (window.CHARACTERS.audioPath) fd.set('audio', window.CHARACTERS.audioPath);
  // Extra LoRAs come from the portaled #lorasDetails picker — read
  // _activeLoras directly so we share state with the Manual tab. The
  // character's OWN face + audio LoRAs are auto-stacked on the
  // backend, so only the picker-selected ones go in extra_loras.
  if (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras) && _activeLoras.length) {
    const extras = _activeLoras
      .filter(l => l && l.path)
      .map(l => ({ path: l.path, strength: (typeof l.strength === 'number' ? l.strength : 1.0) }));
    if (extras.length) fd.set('extra_loras', JSON.stringify(extras));
  }

  try {
    const r = await fetch(`/characters/${encodeURIComponent(c.id)}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      credentials: 'same-origin',
      body: fd.toString(),
    });
    const j = await r.json();
    if ((!r.ok || !j.ok) && j && j.code === 'pack_missing' && j.what === 'base_models'
        && typeof _videoModelOfferDownloadModal === 'function'
        && _videoModelOfferDownloadModal(j.error, { downloading: !!j.downloading })) {
      return;
    }
    if (!r.ok || !j.ok) throw new Error(h3RefsResponseError(j) || ('HTTP ' + r.status));
    if (toast) {
      toast.hidden = false;
      toast.textContent = `Queued ${c.name || c.trigger} · ${window.CHARACTERS.duration} · ${window.CHARACTERS.quality} → job ${j.job_id}`;
    }
    // Refresh the queue/recent display so the user sees the new job
    // land. The panel's status loop polls every couple of seconds; nudge
    // it for an immediate refresh so the new card pops without delay.
    if (typeof poll === 'function') {
      try { poll(); } catch (e) {}
    }
  } catch (e) {
    if (toast) {
      toast.hidden = false;
      toast.classList.add('error');
      toast.textContent = `Couldn't queue: ${String(e.message || e)}`;
    }
  } finally {
    if (btn) btn.disabled = false;
    if (labelSpan) labelSpan.hidden = false;
    if (busySpan)  busySpan.hidden  = true;
  }
}

function charactersEscapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}
function charactersEscapeAttr(s) { return charactersEscapeHtml(s); }

// Restore the Characters compose state from a sidecar `params` dict that
// was written by /characters/<id>/generate (source === 'characters').
// Called from loadParams() when the clip's sidecar carries that flag.
//
// Sequence:
//   1. Switch workflow tab to Characters (this calls charactersInit which
//      lazy-loads the list if needed).
//   2. Wait for the character list to be ready (charactersLoadList is
//      idempotent — we just await it).
//   3. Call charactersOpenCompose(character_id) — same code path the
//      grid card uses, so all the avatar / chip / preview wiring is
//      reused.
//   4. Restore framing / duration / quality / turbo chip state from the
//      sidecar values. Re-render chips to update .active classes.
//   5. Repopulate the prompt textarea with prompt_body verbatim and
//      refresh the preview.
// ONE RESTORER, BOTH LOAD PATHS. Load Params has two: the Manual path, and
// this Characters branch, which returns early and therefore never reached the
// Manual path's strength restoration at all — so a character clip reloaded
// with BOTH strengths silently back at their defaults. The external review
// found the Manual half fixed and this half untouched, which is exactly what a
// second copy of a rule buys you. There is one copy now.
function _restoreCharacterStrengths(p) {
  const put = (value, inputId) => {
    if (typeof value === 'undefined' || value === null) return;
    const num = parseFloat(value);
    if (Number.isNaN(num)) return;
    const inp = document.getElementById(inputId);
    if (inp) inp.value = num;
  };
  put(p.character_strength, 'characterStrength');
  put(p.character_voice_strength, 'characterVoiceStrength');
  if (typeof _renderCharsAppliedNote === 'function') _renderCharsAppliedNote();
  // The Characters-tab state and its visible slider follow the same numbers,
  // so a clip reopened there shows what it will re-submit.
  if (window.CHARACTERS) {
    const f = parseFloat(p.character_strength);
    const v = parseFloat(p.character_voice_strength);
    if (!Number.isNaN(f)) window.CHARACTERS.charStrength = f;
    if (!Number.isNaN(v)) window.CHARACTERS.voiceStrength = v;
    if (typeof charactersSyncStrengthControls === 'function') {
      charactersSyncStrengthControls();
    }
  }
}

async function charactersLoadParams(p) {
  // 2026-05-17 — Characters is no longer its own workflow tab. Load Params
  // on a Characters-origin sidecar restores EVERYTHING into the Manual
  // tab's NEW Character mode (Codex C+ pass 3: Character is a first-
  // class mode pill, not a chip strip inside T2V). selectManualCharacter
  // sets up the rest: chip strip, Q8 quality strip swap, auto-stacked
  // face+audio LoRAs at submit.
  // Mr Bizarro's intent: "When you click load params, you get everything
  // exactly the same, so you can replicate clips. Else, what for?"
  workflowSwitch('manual');
  if (typeof setMode === 'function') setMode('character');

  // Wait for the Manual chip strip to be populated so selectManualCharacter
  // can find the character. refreshManualCharacters is idempotent + safe
  // to call multiple times.
  if (typeof refreshManualCharacters === 'function') {
    try { await refreshManualCharacters(); } catch (_) {}
  }
  const charList = (typeof _manualCharacters !== 'undefined' && Array.isArray(_manualCharacters))
    ? _manualCharacters : [];
  const found = charList.find(c => c.id === p.character_id);
  if (!found) {
    throw new Error(`character ${p.character_id} not in list`);
  }

  // (Skip-step restore removed in v4.0.5 — the control was dead at the
  // engine boundary, so an old sidecar's value has nothing to restore into.)

  // Pre-select character. selectManualCharacter() writes the id to the
  // hidden #characterIdInput, appends the trigger to the prompt
  // (idempotent), and (via _applyCharacterQualityStripVisibility) swaps
  // the quality strip to Q8 Draft / Q8 Pro.
  if (typeof selectManualCharacter === 'function') {
    selectManualCharacter(p.character_id);
  }

  // Restore the UI TOKEN, not merely the canvas. Pro and High are both
  // 1024×576, so dimensions alone cannot reproduce the selected pipeline.
  // New sidecars carry quality_choice; older ones fall back to their real
  // quality and finally to geometry. There is no schema/version marker on the
  // old dc0051c sidecars that mapped `high` to Pro, so on LTX-2.5 an old bare
  // `quality=high` now reopens as the newly first-class High token.
  const sidecarW = parseInt(p.width || '0', 10);
  const sidecarH = parseInt(p.height || '0', 10);
  const charCfg = ((BOOT.ltx || {}).character) || {};
  const charRows = Array.isArray(charCfg.tokens) ? charCfg.tokens : [];
  const charKeys = charRows.map(row => row.key);
  const aliases = {
    high_720p: 'high720', balanced: 'pro', standard: 'pro', quick: 'draft'
  };
  let charChoice = String(p.quality_choice || '').toLowerCase();
  charChoice = aliases[charChoice] || charChoice;
  if (!charKeys.includes(charChoice)) {
    const pipelineQuality = String(p.quality || '').toLowerCase();
    charChoice = aliases[pipelineQuality] || pipelineQuality;
  }
  const _draftPairs = [[704, 384], [736, 416]];   // current, then legacy
  const isDraft = _draftPairs.some(([w, h]) =>
    (sidecarW === w && sidecarH === h) || (sidecarW === h && sidecarH === w));
  if (!charKeys.includes(charChoice)) charChoice = isDraft ? 'draft' : 'pro';
  const charQualityGroup = document.getElementById('qualityGroupCharacter');
  if (charQualityGroup) {
    const sel = `[data-char-quality="${charChoice}"]`;
    const btn = charQualityGroup.querySelector(sel);
    if (btn && typeof _setCharacterQuality === 'function') {
      _setCharacterQuality(btn, { allowMissing: true });
    }
  }
  if (window.CHARACTERS) window.CHARACTERS.quality = charChoice;

  // Restore aspect (landscape vs vertical). If the sidecar's recorded
  // h > w, it was a vertical render. setAspect already exists and
  // re-derives width/height via QUALITY_PRESETS — but for character mode
  // we want to keep the exact 736×416 / 1024×576 from the sidecar, so
  // we set the hidden aspect input + active chip ourselves and then
  // restore w/h verbatim.
  const aspectInp = document.getElementById('aspect');
  if (aspectInp) {
    const wantVertical = sidecarH > sidecarW;
    aspectInp.value = wantVertical ? 'vertical' : 'landscape';
    document.querySelectorAll('#aspectGroup .pill-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.aspect === aspectInp.value));
  }
  // Now restore the verbatim dims so any later setQuality / setAspect
  // callbacks don't overwrite them.
  const wInp = document.getElementById('width');
  const hInp = document.getElementById('height');
  if (wInp && sidecarW > 0) wInp.value = sidecarW;
  if (hInp && sidecarH > 0) hInp.value = sidecarH;

  // Both strengths — this branch returns before the Manual path's restoration.
  _restoreCharacterStrengths(p);

  // Restore frames + duration. Frames is the source of truth for the
  // render; the duration field is metadata that drives the UI estimate.
  const sidecarFrames = parseInt(p.frames || '0', 10);
  if (sidecarFrames > 0) {
    const framesInp = document.getElementById('frames');
    if (framesInp) framesInp.value = sidecarFrames;
    // Compute duration from frames (8k+1 → seconds at 24fps).
    const durSec = Math.round(((sidecarFrames - 1) / 24) * 10) / 10;
    const durInp = document.getElementById('duration');
    if (durInp) durInp.value = durSec;
  }

  // Restore seed — prefer seed_used (the integer the helper actually
  // picked at generation time) over seed (often '-1' when the user let
  // the panel randomize). Without this preference, Load Params on a
  // -1 submission restored -1 and the next render got a fresh random
  // seed instead of reproducing the source clip. Mirrors the Manual
  // loadParams fix (commit b024bb5, 2026-05-18); the Character branch
  // was missed in that pass and reported by Mr Bizarro on the panel.
  const _seedRaw = (p.seed_used != null && String(p.seed_used) !== '' && String(p.seed_used) !== '-1')
                    ? p.seed_used
                    : p.seed;
  if (typeof _seedRaw !== 'undefined' && _seedRaw !== null && String(_seedRaw) !== '-1') {
    const seedInp = document.getElementById('seed');
    if (seedInp) seedInp.value = String(_seedRaw);
  }

  // Prompt textarea — verbatim. Use prompt_body if present (legacy
  // sidecars), else the full prompt.
  const ta = document.getElementById('prompt');
  if (ta) {
    ta.value = (typeof p.prompt_body === 'string' && p.prompt_body)
      ? p.prompt_body
      : (p.prompt || '');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Restore extra LoRAs (style stacks on top of character). The sidecar
  // stores `loras` as the FULL stack (face + audio + extras). Filter out
  // the character's own face/audio paths to recover only the extras.
  if (Array.isArray(p.loras) && p.loras.length > 0) {
    const facePath  = (found.face_lora_path  || '');
    const audioPath = (found.audio_lora_path || '');
    const extras = p.loras.filter(l => {
      const lp = l && l.path;
      return lp && lp !== facePath && lp !== audioPath;
    });
    if (extras.length && typeof _activeLoras !== 'undefined') {
      _activeLoras.length = 0;
      for (const l of extras) {
        _activeLoras.push({ path: l.path, strength: l.strength });
      }
      if (typeof renderLorasList === 'function') renderLorasList();
    }
  }

  // Scroll to top so the user sees the restored state.
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;
  // Done — early-exit before the old dead-UI code that followed.
  // The Manual tab IS the character surface now, and the restoration above is
  // the whole of it. What used to follow this point was 37 lines targeting the
  // retired Characters-tab UI, unreachable behind a `return;` and labelled
  // "DEAD CODE BELOW (kept temporarily to avoid bigger diff)". It outlived the
  // follow-up that was meant to prune it and became actively dangerous: it held
  // NEWER-looking quality-mapping logic than the live path above, so the next
  // reader had two plausible implementations and only one that runs. Deleted.
}


// ============================================================================
// TRAIN CHARACTER tab
// ============================================================================
const TRAIN_MIN = Number(BOOT.train_min_images || 15);
const TRAIN_MAX = Number(BOOT.train_max_images || 50);

// SYS-03: on a Mac under TRAIN_MIN_RAM_GB, /train/start has always
// refused (409) -- but only AFTER a user drops a whole dataset, captions
// it, and downloads 41 GB of LTX-2.3 weights the preflight card offers
// unconditionally. Gate the whole tab at the entry instead: every direct
// child of #trainSection except the gate card itself is hidden, and
// Generate never reaches the 41 GB offer or the dataset dropzone.
// Returns true when gated (caller should skip the rest of trainInit).
function trainApplyRamGate() {
  const card = document.getElementById('trainGateCard');
  const section = document.getElementById('trainSection');
  if (!card || !section) return false;
  const tier = (LAST_STATUS && LAST_STATUS.tier) || {};
  const ram = typeof tier.ram_gb === 'number' ? tier.ram_gb : null;
  const minRam = typeof tier.train_min_ram_gb === 'number' ? tier.train_min_ram_gb : 24;
  const gated = ram !== null && ram > 0 && ram < minRam;
  card.hidden = !gated;
  // Codex UI-7: this used to set every other child's `hidden` to `gated`
  // — on every /status poll — which overwrote
  // visibility the children own themselves: Style training hides the Voice
  // card, and the next poll un-hid it. The gate is a class on the section
  // now (panel.css hides every child but the gate card); no child's own
  // `hidden` is touched.
  section.classList.toggle('train-ram-gated', gated);
  if (gated) {
    document.getElementById('trainGateTitle').textContent =
      T('characters.training_a_character_needs_a', 'Training a character needs a Mac with {minRam} GB or more', {minRam});
    document.getElementById('trainGateBody').textContent =
      T('characters.this_one_has_gb_the', 'This one has {ram} GB — the trainer runs out of memory before it ', {ram})
      + T('characters.finishes_on_this_mac_every', 'finishes on this Mac, every time. You can still use characters: ')
      + T('characters.try_the_sample_character_below', 'try the sample character below, or a community-trained one.');
  }
  return gated;
}

function trainInit() {
  // SYS-03: check the RAM gate before anything else runs — a gated Mac
  // never wires the drop zone, never renders presets, never shows the
  // 41 GB download offer.
  if (trainApplyRamGate()) return;
  // Idempotent — safe to call on every setMode('train') without re-binding
  // the drop zone. Triggers a list refresh too so the user sees the LoRAs
  // they trained in earlier sessions.
  if (!TRAIN.initialised) {
    TRAIN.initialised = true;
    trainWireDropZone();
    trainWireBundleDropZone();
    // Note: train-type pill clicks are now handled by `setTrainType()`
    // wired directly via the buttons' onclick=, not via this init
    // path. See setTrainType definition below for context.
    trainWirePresetButtons();
    trainWireAdvancedFields();
    trainWireVoice();
    // Initial trigger value — JS-side generator (instant); /train/suggest-trigger
    // exists for non-JS callers.
    const t = document.getElementById('trainTrigger');
    if (t && !t.value) t.value = trainGenerateTriggerJS();
    document.getElementById('trainTriggerExample').textContent =
      (document.getElementById('trainTrigger').value || 'mrztrn');
    trainTriggerDigitWarn();
    document.getElementById('trainTrigger').addEventListener('input', () => {
      document.getElementById('trainTriggerExample').textContent =
        (document.getElementById('trainTrigger').value || 'mrztrn');
      trainTriggerDigitWarn();
      trainUpdateButtonState();
      trainUpdateEstimate();
    });
  }
  trainUpdatePresetButtons();
  trainUpdateAdvancedFields();
  trainRefreshLoraList();
  trainUpdateEstimate();
  trainUpdateButtonState();
  trainUpdateStartLabel();
  trainCheckPreflight();
  trainGuidanceRestore();
}

// Train-type pill click handler. Top-level (not behind trainInit's
// initialised-once gate) so it always works regardless of how the user
// got to the Train tab — including page reloads where the JS engine
// kept a previous TRAIN.initialised=true in memory. Same pattern as
// setMode / setQuality / setAccel (direct onclick from the HTML).
//
// First attempt (d1a8f9e, addEventListener inside trainInit) was
// reported as still-not-clickable on 2026-05-20; suspect the gate
// kept it from firing on subsequent train-tab opens. Direct onclick
// at the button is bulletproof.
window.setTrainType = function(t) {
  if (t !== 'character' && t !== 'style') return;
  // 1. Toggle .active across the pill group
  const group = document.getElementById('trainTypeGroup');
  if (group) {
    group.querySelectorAll('.pill-btn[data-train-type]').forEach((p) => {
      p.classList.toggle('active', p.dataset.trainType === t);
    });
  }
  // 2. State
  if (typeof TRAIN === 'object' && TRAIN) {
    TRAIN.trainType = t;
    // Snap to the new type's recommended preset — but only while the user
    // has not picked one themselves. Character wants High (the graded
    // identity recipe), style wants Quick (a look, cheaply); silently
    // carrying a 3-hour High over to a style run, or a rank-8 Quick over to
    // a face, is the same class of mistake #62 is about.
    const table = (t === 'style') ? TRAIN.stylePresets : TRAIN.presets;
    const want = (TRAIN.defaultPresets || {})[t];
    if (!TRAIN.presetTouched && want && table && table[want]) {
      TRAIN.preset = want;
    } else if (table && !table[TRAIN.preset]) {
      TRAIN.preset = (want && table[want]) ? want : 'quick';
    }
  }
  // 3. Swap guidance bodies (both shipped in HTML; one starts hidden)
  const gc = document.getElementById('trainGuidanceBodyCharacter');
  const gs = document.getElementById('trainGuidanceBodyStyle');
  if (gc) gc.hidden = (t === 'style');
  if (gs) gs.hidden = (t !== 'style');
  // 4. Hide voice card for style (styles don't have voices)
  const vc = document.getElementById('trainVoiceCard');
  if (vc) vc.hidden = (t === 'style');
  // 5. Re-render downstream UI bits if they exist
  if (typeof trainUpdatePresetButtons === 'function') trainUpdatePresetButtons();
  if (typeof trainUpdateAdvancedFields === 'function') trainUpdateAdvancedFields();
  if (typeof trainUpdateEstimate === 'function') trainUpdateEstimate();
  if (typeof trainUpdateButtonState === 'function') trainUpdateButtonState();
  if (typeof trainUpdateStartLabel === 'function') trainUpdateStartLabel();
};

// "How to train well" guidance — open by default, dismissible. The dismissed
// state persists in localStorage so power users don't see the panel every
// session. New users always see it on first visit.
function trainGuidanceRestore() {
  const el = document.getElementById('trainGuidance');
  if (!el) return;
  try {
    if (localStorage.getItem('phos_train_guidance_dismissed') === '1') {
      el.removeAttribute('open');
    }
  } catch (_) { /* private browsing — leave open */ }
}

function trainGuidanceDismiss() {
  const el = document.getElementById('trainGuidance');
  if (el) el.removeAttribute('open');
  try { localStorage.setItem('phos_train_guidance_dismissed', '1'); } catch (_) {}
}

// Hits /train/preflight and surfaces a banner inside the Train form when a
// required model is missing. Today the only on-demand download is the LTX-2.3
// full-precision dev transformer (~21 GB, Q8 repo) — Phosphene's default
// install ships the distilled transformer only, and the Q4 repo's smaller
// transformer-dev is quantized (trainer refuses it, #35). Banner offers a
// one-click Download button that triggers /train/install + redirects to
// /status for progress.
async function trainCheckPreflight() {
  const box = document.getElementById('trainPreflight');
  if (!box) return;
  try {
    const r = await fetch('/train/preflight');
    const data = await r.json();
    if (!data || !data.ok) { box.style.display = 'none'; return; }
    const missing = (data.required || []).filter(m => !m.ready);
    if (missing.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    // SYS-04: this used to disclose the cost piecemeal, one Download
    // button per row, with the actual total (41 GB across these two
    // downloads, on a build that already has everything else) never
    // stated anywhere. One combined total + one "Download all" that
    // runs them in sequence (the download lane is a singleton — only
    // one hf pull runs at a time, so this awaits each before starting
    // the next rather than firing them together).
    const totalGb = missing.reduce((sum, m) => sum + (Number(m.size_gb) || 0), 0);
    const q8ExtraNote = (LAST_STATUS && LAST_STATUS.q8_available)
      ? ''
      : T('characters.using_a_trained_character_afterward', ' Using a trained character afterward needs the separate 30 GB ')
      + T('characters.q8_pack_too_that_one', 'Q8 pack too — that one\'s offered from Character mode when you get there.');
    box.innerHTML = `
      <div class="train-preflight-card">
        <div class="train-preflight-title">
          <svg class="ph" aria-hidden="true" style="margin-right:6px;vertical-align:-2px"><use href="#ph-warning-fill"/></svg>${T('characters.get_ready_to_train_gb', 'Get ready to train: ~{v} GB (LTX-2.3 training weights)', {v: totalGb.toFixed(1)})}
        </div>
        <div class="train-preflight-list">
          ${missing.map(m => `
            <div class="train-preflight-row">
              <div class="train-preflight-label">${m.label}
                <span class="train-preflight-size">~${m.size_gb} GB</span></div>
              <div class="train-preflight-blurb">${m.blurb}</div>
              <button type="button" class="btn btn-primary"
                      onclick="trainInstall('${m.key}')">Download</button>
            </div>
          `).join('')}
        </div>
        <div class="train-preflight-actions">
          <button type="button" class="btn btn-primary" id="trainInstallAllBtn">Download all (~${totalGb.toFixed(1)} GB)</button>
        </div>
        <div class="train-preflight-foot">
          ${T('characters.phosphene_installs_only_what_it', 'Phosphene installs only what it renders with. Training runs against\n          LTX-2.3 and needs its own weights, so they are downloaded on demand\n          rather than shipped to everyone. Each download is resumable, and\n          nothing above is needed to render.{q8ExtraNote}', {q8ExtraNote})}
        </div>
      </div>
    `;
    // Codex UI-4: the handler was an inline onclick="trainInstallAll([...])"
    // whose JSON's double quotes closed the double-quoted attribute, leaving
    // `trainInstallAll([` — a syntax error, so "Download all" did nothing.
    // Bound here instead, with the key list as a real array.
    const allKeys = missing.map(m => m.key);
    const allBtn = box.querySelector('#trainInstallAllBtn');
    if (allBtn) allBtn.onclick = () => trainInstallAll(allKeys);
  } catch (e) {
    box.style.display = 'none';
  }
}

// SYS-04: "Download all" — runs the missing items through the SAME
// singleton download lane trainInstall() already uses, one at a time
// (only one hf pull can be active, so firing them concurrently would
// just 409 on the second). Each step awaits the preflight actually
// reporting that key ready before starting the next.
async function trainInstallAll(keys) {
  const btn = document.getElementById('trainInstallAllBtn');
  for (const key of keys) {
    if (btn) { btn.disabled = true; btn.textContent = T('characters.downloading_2', 'Downloading…'); }
    // A download that stopped keeps its reason on the card: do not start the
    // next one over it or redraw the card.
    if (await trainInstallAndWait(key) === false) return;
  }
  trainCheckPreflight();
}

function trainInstallAndWait(key) {
  return new Promise((resolve) => {
    trainInstall(key, resolve);
  });
}

async function trainInstall(key, onDone) {
  // The panel parses POST bodies with parse_qs (urlencoded ONLY); a FormData
  // body serializes as multipart and reads back empty, so /train/install saw
  // key='' and returned "unknown install key" (reported by @cocktailpeanut,
  // 2026-06-04). Send urlencoded like every other POST in this panel.
  //
  // `onDone` (SYS-04, added for trainInstallAll's sequential "Download
  // all"): called once this KEY is ready, or once, on failure, so a
  // multi-item sequence never hangs waiting for a download that never
  // started. Optional — the plain single-button Download path ignores it.
  const finish = (ok) => { if (typeof onDone === 'function') onDone(ok); };
  try {
    const r = await fetch('/train/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'key=' + encodeURIComponent(key),
    });
    const data = await r.json();
    if (!data.ok) {
      alert(T('characters.download_failed', 'Download failed: ') + (data.error || r.status));
      finish();
      return;
    }
    // Progress streams to STATUS log. Re-poll preflight every 5s; banner
    // self-hides when the file lands. Watches THIS key specifically (not
    // "everything missing is now ready") so a sequential multi-download
    // resolves after each step instead of only after the last one.
    // Also watch the download itself (ticket ZV43XMXP): when it stops without
    // the file, say why on the card with a way to try again, instead of
    // waiting forever with nothing on screen.
    trainInstallNote(key, T('characters.train_download_started', 'Downloading… it continues if you leave this page.'), false);
    let seenActive = false;
    const watch = setInterval(async () => {
      try {
        const r2 = await fetch('/train/preflight');
        const d2 = await r2.json();
        const row = (d2.required || []).find(m => m.key === key);
        if (!row || row.ready) {
          clearInterval(watch);
          trainCheckPreflight();
          finish();
          return;
        }
        const s2 = await (await fetch('/status')).json();
        const dl = (s2 && s2.download) || {};
        if (dl.active) {
          seenActive = true;
          const pct = Number.isFinite(Number(dl.pct)) ? ` ${Math.round(Number(dl.pct))}%` : '';
          trainInstallNote(key, T('characters.train_downloading_pct', 'Downloading…{pct} It continues if you leave this page.', {pct}), false);
        } else if (dl.error || seenActive) {
          clearInterval(watch);
          trainInstallNote(key, (dl.error || T('characters.train_download_stopped', 'The download stopped before it finished.'))
            + ' ' + T('characters.train_download_retry', 'Press the button to try again.'), true);
          finish(false);
        }
      } catch (e) { /* ignore */ }
    }, 3000);
  } catch (e) {
    alert(T('characters.download_request_failed', 'Download request failed: ') + e.message);
    finish();
  }
}

// One plain line under the Train downloads: progress, or why one stopped.
function trainInstallNote(key, text, failed) {
  const box = document.getElementById('trainPreflight');
  if (!box) return;
  let note = box.querySelector('.train-preflight-note');
  if (!note) {
    note = document.createElement('div');
    note.className = 'train-preflight-note hint';
    note.setAttribute('role', 'status');
    const actions = box.querySelector('.train-preflight-actions');
    if (actions) actions.after(note); else box.append(note);
  }
  note.textContent = text;
  note.style.color = failed ? 'var(--danger)' : '';
  if (failed) {
    const all = document.getElementById('trainInstallAllBtn');
    if (all) { all.disabled = false; all.textContent = T('characters.train_try_again', 'Try the download again'); }
  }
}

// Trigger generator — `<3 consonants><2 digits>` for rare/uncommon tokens.
// Skip vowels + ambiguous letters (l, i, o → 1, 0). Mirrors the Python
// _suggest_trigger_token; not a security boundary so the algorithms can
// drift slightly — server has its own generator for non-JS callers.
// Letters-only, `<3 consonants>trn` — the shape of the earliest triggers
// that carried a face here (e.g. bizarrotrn). The old `mrz07` shape
// tokenizes to m / rz / 0 / 7: two single-digit tokens with a huge prior of
// their own. Mirrors _suggest_trigger_token() server-side (#62).
function trainGenerateTriggerJS() {
  const cons = 'bcdfghjkmnpqrstvwxyz';
  let letters = '';
  for (let i = 0; i < 3; i++) letters += cons[Math.floor(Math.random() * cons.length)];
  return letters + 'trn';
}

// Warn (never block) when a typed trigger carries digits — see above.
function trainTriggerDigitWarn() {
  const t = document.getElementById('trainTrigger');
  const hint = document.getElementById('trainTriggerHint');
  if (!t || !hint) return;
  const bad = /\d/.test((t.value || '').trim());
  hint.textContent = bad
    ? T('characters.digits_split_into_their_own', 'digits split into their own very common tokens — every trigger that has carried a face here was letters-only (e.g. mrztrn)')
    : T('characters.a_rare_letters_only_token', 'a rare, letters-only token the model will associate with this character');
  hint.classList.toggle('warn', bad);
}

function trainSuggestTrigger() {
  const t = document.getElementById('trainTrigger');
  t.value = trainGenerateTriggerJS();
  document.getElementById('trainTriggerExample').textContent = t.value;
  trainTriggerDigitWarn();
}

function trainWireDropZone() {
  const drop = document.getElementById('trainDrop');
  const input = document.getElementById('trainFileInput');
  if (!drop || !input) return;
  drop.addEventListener('click', (e) => {
    // Avoid re-firing the picker when the user clicks an existing thumb's
    // controls (× / num pill).
    if (e.target.closest('.train-thumb')) return;
    input.click();
  });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('dragover');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) trainUploadFiles(files);
  });
  input.addEventListener('change', () => {
    if (input.files && input.files.length) trainUploadFiles(input.files);
    input.value = '';
  });
}

function trainWireBundleDropZone() {
  const drop = document.getElementById('trainBundleDrop');
  const input = document.getElementById('trainBundleInput');
  if (!drop || !input) return;
  drop.addEventListener('click', () => { if (!drop.classList.contains('busy')) input.click(); });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('dragover');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) trainUploadBundle(f);
  });
  input.addEventListener('change', () => {
    if (input.files && input.files.length) trainUploadBundle(input.files[0]);
    input.value = '';
  });
}

async function trainUploadBundle(file) {
  const drop = document.getElementById('trainBundleDrop');
  const status = document.getElementById('trainStatus');
  if (!file) return;
  if (!/\.zip$/i.test(file.name)) {
    if (status) status.textContent = T('characters.bundle_must_be_a_zip', 'Bundle must be a .zip file.');
    return;
  }
  if (drop) drop.classList.add('busy');
  if (status) status.textContent = `Unpacking ${file.name}…`;
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    if (TRAIN.jobId) fd.append('job_id', TRAIN.jobId);
    const r = await fetch('/train/upload-bundle', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      if (status) status.textContent = T('characters.bundle_error', 'Bundle error: ') + (j.error || r.status);
      return;
    }
    TRAIN.jobId = j.job_id;
    await trainRefreshDataset();
    const bits = [
      `${j.image_count} image(s) staged`,
      `${j.caption_count} caption(s)`,
      `${j.paired_count} paired`,
    ];
    if (Array.isArray(j.unpaired_warnings) && j.unpaired_warnings.length) {
      bits.push(`warnings: ${j.unpaired_warnings.slice(0, 2).join(' · ')}${j.unpaired_warnings.length > 2 ? '…' : ''}`);
    }
    if (status) status.textContent = bits.join(' · ');
  } catch (e) {
    if (status) status.textContent = T('characters.bundle_upload_failed', 'Bundle upload failed: ') + (e.message || 'unknown');
  } finally {
    if (drop) drop.classList.remove('busy');
  }
}

function trainWirePresetButtons() {
  document.querySelectorAll('#trainPresetGroup .pill-btn').forEach(b => {
    b.addEventListener('click', () => {
      TRAIN.preset = b.dataset.trainPreset;
      TRAIN.presetTouched = true;
      document.querySelectorAll('#trainPresetGroup .pill-btn').forEach(x =>
        x.classList.toggle('active', x === b));
      trainUpdateAdvancedFields();
      trainUpdateEstimate();
    });
  });
  // Crop strategy pills — same click pattern. Updates the hidden
  // #trainCropStrategy input which rides the form on submit. No estimate
  // change because letterbox uses the same square canvas as center crop;
  // wall time + memory are unaffected.
  document.querySelectorAll('#trainCropStrategyGroup .pill-btn').forEach(b => {
    b.addEventListener('click', () => {
      const v = b.dataset.trainCrop;
      const inp = document.getElementById('trainCropStrategy');
      if (inp) inp.value = v;
      document.querySelectorAll('#trainCropStrategyGroup .pill-btn').forEach(x =>
        x.classList.toggle('active', x === b));
    });
  });
}

function trainWireAdvancedFields() {
  ['trainRank', 'trainSteps', 'trainLR', 'trainResolution', 'trainCaptionStrategy']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => {
        trainApplyAdvancedLimits();
        trainUpdateEstimate();
      });
      if (el) el.addEventListener('input', () => {
        trainApplyAdvancedLimits();
        trainUpdateEstimate();
      });
    });
  trainApplyAdvancedLimits();
}

async function trainUploadFiles(fileList) {
  const status = document.getElementById('trainStatus');
  // Partition incoming files into images and captions. The user may drop
  // either type into the same zone — image_001.png + image_001.txt is the
  // intended workflow.
  const all = Array.from(fileList);
  // SYS-02: HEIC/HEIF/AVIF (macOS Photos/AirDrop's default hand-off) used
  // to fail BOTH tests here and get silently dropped from the selection —
  // no toast, no row in the grid, nothing. The server now converts them to
  // JPEG on upload (normalize_ingested_image_bytes); this filter just has
  // to stop throwing them away before they get there.
  const imgs = all.filter(f =>
    /^image\/(png|jpe?g|webp|heic|heif|avif)$/.test(f.type) ||
    /\.(png|jpe?g|webp|heic|heif|avif)$/i.test(f.name));
  const caps = all.filter(f =>
    /\.txt$/i.test(f.name) || /^text\/plain$/.test(f.type));
  // SYS-10b: files that are neither an accepted image type nor a caption
  // used to just vanish from the drop with zero message. They're now named
  // in the persistent end-of-batch summary below instead of silently
  // dropped. (HEIC is accepted above since SYS-02 — the server converts it.)
  const rejected = all.filter(f => !imgs.includes(f) && !caps.includes(f))
    .map(f => `${f.name} (unsupported format)`);
  if (!imgs.length && !caps.length) {
    if (status) {
      status.textContent = rejected.length
        ? T('characters.no_supported_files_in_that', 'No supported files in that selection. Skipped: {v}', {v: rejected.join(', ')})
        : T('characters.no_supported_files_in_that_2', 'No supported files in that selection (need PNG / JPG / WEBP / HEIC / TXT).');
    }
    return;
  }
  const total = imgs.length + caps.length;
  if (status) status.textContent = `Uploading 0 / ${total}…`;

  let done = 0;
  let capThinWarnings = [];
  // Per-file failures (413 too-large, server error, network) used to only
  // ever live in status.textContent for the instant before the NEXT file's
  // "Uploaded N / total…" overwrote it — so a failure on file 2 of 6 was
  // invisible by the time file 3 finished. Collected here and folded into
  // the persistent end-of-batch summary instead.
  let failed = [];

  // ----- IMAGES (optimistic placeholders so the grid lights up immediately) -----
  for (let i = 0; i < imgs.length; i++) {
    const f = imgs[i];
    if (TRAIN.images.length >= TRAIN_MAX) {
      if (status) status.textContent = `At max ${TRAIN_MAX} images. Stopping upload.`;
      break;
    }
    const localUrl = await trainFileToDataURL(f).catch(() => null);
    const placeholderIdx = TRAIN.images.length;
    TRAIN.images.push({
      filename: '__uploading__' + placeholderIdx,
      path: '',
      src: localUrl || '',
      uploading: true,
      captioned: false,
    });
    trainRenderThumbs();

    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      if (TRAIN.jobId) fd.append('job_id', TRAIN.jobId);
      const r = await fetch('/train/upload', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        TRAIN.images.splice(placeholderIdx, 1);
        const reason = j.error || `HTTP ${r.status}`;
        failed.push(`${f.name} (${reason})`);
        if (status) status.textContent = T('characters.upload_error', 'Upload error: ') + reason;
        trainRenderThumbs();
        continue;
      }
      TRAIN.jobId = j.job_id;
      TRAIN.images[placeholderIdx] = {
        filename: j.filename,
        path: j.path,
        src: '/train/file?job_id=' + encodeURIComponent(j.job_id) +
             '&filename=' + encodeURIComponent(j.filename) +
             '&v=' + Date.now(),
        uploading: false,
        captioned: !!j.captioned,
        original_stem: j.original_stem || null,
      };
      done += 1;
      trainRenderThumbs();
      if (status) status.textContent = `Uploaded ${done} / ${total}…`;
    } catch (e) {
      TRAIN.images.splice(placeholderIdx, 1);
      const reason = e.message || 'unknown';
      failed.push(`${f.name} (${reason})`);
      if (status) status.textContent = T('characters.upload_failed_2', 'Upload failed: ') + reason;
      trainRenderThumbs();
    }
  }

  // ----- CAPTIONS (server pairs by stem against caption_map.json) -----
  for (let i = 0; i < caps.length; i++) {
    const f = caps[i];
    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      if (TRAIN.jobId) fd.append('job_id', TRAIN.jobId);
      const r = await fetch('/train/upload', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        const reason = j.error || `HTTP ${r.status}`;
        failed.push(`${f.name} (${reason})`);
        if (status) status.textContent = T('characters.caption_upload_error', 'Caption upload error: ') + reason;
        continue;
      }
      TRAIN.jobId = j.job_id;
      if (typeof j.word_count === 'number' && j.word_count < 10) {
        capThinWarnings.push(`${f.name} (${j.word_count} words)`);
      }
      done += 1;
      if (status) status.textContent = `Uploaded ${done} / ${total}…`;
    } catch (e) {
      const reason = e.message || 'unknown';
      failed.push(`${f.name} (${reason})`);
      if (status) status.textContent = T('characters.caption_upload_failed', 'Caption upload failed: ') + reason;
    }
  }
  if (caps.length) {
    // Pull canonical state so the captioned badges on existing thumbs
    // refresh (a caption may have just paired with an already-uploaded image).
    await trainRefreshDataset();
  }

  if (status) {
    const n = TRAIN.images.length;
    const captioned = TRAIN.images.filter(x => x.captioned).length;
    const bits = [];
    if (n < TRAIN_MIN) bits.push(`${n} image${n === 1 ? '' : 's'} — need ${TRAIN_MIN - n} more to train`);
    else bits.push(`${n} images ready`);
    if (caps.length) bits.push(`${captioned} captioned`);
    if (capThinWarnings.length) {
      bits.push(`thin captions: ${capThinWarnings.slice(0, 3).join(', ')}${capThinWarnings.length > 3 ? '…' : ''}`);
    }
    const skipped = rejected.concat(failed);
    if (skipped.length) {
      bits.push(`${skipped.length} file${skipped.length === 1 ? '' : 's'} skipped: `
        + `${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''}`);
    }
    status.textContent = bits.join(' · ');
    status.classList.toggle('train-status-warn', skipped.length > 0);
  }
  trainUpdateEstimate();
  trainUpdateButtonState();
}

function trainFileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function trainRenderThumbs() {
  const wrap = document.getElementById('trainThumbs');
  const empty = document.getElementById('trainDropEmpty');
  const drop = document.getElementById('trainDrop');
  const clearAllBtn = document.getElementById('trainClearAllBtn');
  if (!wrap) return;
  if (TRAIN.images.length === 0) {
    wrap.hidden = true;
    if (empty) empty.style.display = '';
    if (drop) drop.classList.remove('has-images');
    if (clearAllBtn) clearAllBtn.hidden = true;
    trainUpdateCounter();
    return;
  }
  wrap.hidden = false;
  if (empty) empty.style.display = 'none';
  if (drop) drop.classList.add('has-images');
  if (clearAllBtn) clearAllBtn.hidden = false;
  wrap.innerHTML = TRAIN.images.map((img, idx) => {
    const cls = 'train-thumb' + (img.uploading ? ' uploading' : '');
    const removeAttr = img.uploading
      ? ''
      : `onclick="trainRemoveImage(${escapeHtml(JSON.stringify(img.filename))})"`;
    const capCls = img.uploading ? '' :
      (img.captioned ? 'captioned' : 'uncaptioned');
    const capLabel = img.uploading ? '' :
      (img.captioned ? T('characters.cap', '✓ cap') : T('characters.no_cap', 'no cap'));
    const capTitle = img.uploading ? '' :
      (img.captioned ? T('characters.caption_paired', 'caption paired') : 'no caption — will fall back to trigger_simple');
    return `<div class="${cls}" data-idx="${idx}">
      <img src="${img.src || ''}" alt="char ${idx + 1}" loading="lazy">
      <span class="train-thumb-num">${String(idx + 1).padStart(3, '0')}</span>
      ${capLabel ? `<span class="train-thumb-cap ${capCls}" title="${capTitle}">${capLabel}</span>` : ''}
      <button type="button" class="train-thumb-x" ${removeAttr} title="${TA('characters.remove', 'Remove')}"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
    </div>`;
  }).join('');
  trainUpdateCounter();
}

function trainUpdateCounter() {
  const counter = document.getElementById('trainCounter');
  const hint = document.getElementById('trainCounterHint');
  const capChip = document.getElementById('trainCaptionCounter');
  if (!counter) return;
  const n = TRAIN.images.length;
  const captioned = TRAIN.images.filter(x => x.captioned).length;
  // SYS-36: this used to be "N / 500 images" -- TRAIN_MAX (500) is a
  // technical ceiling (mlx_ltx_panel.py's own comment calls the earlier
  // 50 "a friendly-default-misread-as-hard-rule"), not a target, so it
  // reads as a goal nobody should aim for. The sweet spot (20-50) is
  // what's worth stating; the hard ceiling only matters once someone is
  // actually near it.
  counter.textContent = `${n} image${n === 1 ? '' : 's'}`;
  counter.classList.toggle('ok', n >= TRAIN_MIN);
  counter.classList.toggle('short', n > 0 && n < TRAIN_MIN);
  if (hint) {
    if (n === 0) hint.textContent = `${TRAIN_MIN} minimum · 20–50 is the sweet spot`;
    else if (n < TRAIN_MIN) hint.textContent = `need ${TRAIN_MIN - n} more`;
    else if (n < TRAIN_MAX) hint.textContent = T('characters.ready_20_50_is_the', 'ready · 20–50 is the sweet spot, more helps variety');
    else hint.textContent = `at the ${TRAIN_MAX}-image limit`;
  }
  if (capChip) {
    if (captioned === 0) {
      capChip.hidden = true;
    } else {
      capChip.hidden = false;
      capChip.textContent = (captioned === n)
        ? `${captioned} captioned · all paired`
        : `${captioned} / ${n} captioned`;
      capChip.classList.toggle('ok', captioned === n && n > 0);
      capChip.classList.toggle('partial', captioned > 0 && captioned < n);
    }
  }
}

async function trainRemoveImage(filename) {
  if (!TRAIN.jobId || !filename) return;
  try {
    const fd = new URLSearchParams();
    fd.set('train_job_id', TRAIN.jobId);
    fd.set('filename', filename);
    const r = await fetch('/train/remove-image', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      console.warn('remove-image failed', j);
      return;
    }
    // Server renumbers char_001…NN; re-pull the canonical list so our
    // src URLs match the new filenames on disk.
    await trainRefreshDataset();
  } catch (e) {
    console.warn('remove-image error', e);
  }
}

async function trainClearAll() {
  if (!TRAIN.images.length) return;
  if (!confirm(`Remove all ${TRAIN.images.length} uploaded images?`)) return;
  const toRemove = TRAIN.images.filter(x => !x.uploading).map(x => x.filename);
  for (const f of toRemove) {
    await trainRemoveImage(f);
  }
  TRAIN.images = [];
  trainRenderThumbs();
  trainUpdateEstimate();
  trainUpdateButtonState();
}

async function trainRefreshDataset() {
  if (!TRAIN.jobId) {
    TRAIN.images = [];
    trainRenderThumbs();
    return;
  }
  try {
    const r = await fetch('/train/dataset?job_id=' + encodeURIComponent(TRAIN.jobId));
    const j = await r.json();
    if (!j.ok) return;
    TRAIN.images = (j.images || []).map(im => ({
      filename: im.filename,
      path: im.path,
      src: '/train/file?job_id=' + encodeURIComponent(TRAIN.jobId) +
           '&filename=' + encodeURIComponent(im.filename) + '&v=' + Date.now(),
      uploading: false,
      captioned: !!im.captioned,
      caption_words: im.caption_words || null,
      original_stem: im.original_stem || null,
    }));
    if (Array.isArray(j.parked_captions) && j.parked_captions.length) {
      const status = document.getElementById('trainStatus');
      if (status) {
        const msg = `${j.parked_captions.length} caption(s) parked without matching images: ${j.parked_captions.slice(0, 3).join(', ')}${j.parked_captions.length > 3 ? '…' : ''}`;
        status.textContent = msg;
      }
    }
    trainRenderThumbs();
    trainUpdateEstimate();
    trainUpdateButtonState();
  } catch (e) { console.warn('train dataset refresh failed', e); }
}

// ====== Auto-caption (Gemma 3) ======
//
// One-click captioning of every image in the current dataset. POSTs to
// /train/auto-caption which spawns caption_with_gemma.py as a subprocess;
// progress streams to STATE.log and is mirrored on /train/auto-caption/status
// (i / n / current file). We poll that status endpoint every 1 sec while a
// run is active, update the inline progress bar, and refresh the dataset
// view on completion so the user sees the new captioned count + per-image
// caption_words update without a manual reload.
//
// Memory note: Gemma 3 12B (~6 GB at 4-bit) loads in the subprocess and
// frees on exit, so it doesn't accumulate on top of the dev transformer
// the trainer needs next. The backend refuses to start a second run while
// one is in flight + refuses if a training job is currently running.
let _trainCaptionPoll = null;

async function trainAutoCaption() {
  const btn = document.getElementById('trainAutoCaptionBtn');
  const label = document.getElementById('trainAutoCaptionLabel');
  const prog = document.getElementById('trainAutoCaptionProgress');
  const status = document.getElementById('trainAutoCaptionStatus');
  const fill = document.getElementById('trainAutoCaptionBarFill');
  if (!btn || btn.disabled) return;
  if (!TRAIN.jobId) {
    if (status) status.textContent = T('characters.no_dataset_yet_drop_some', 'No dataset yet — drop some images first.');
    return;
  }
  const trig = (document.getElementById('trainTrigger').value || '').trim();
  if (!trig) {
    if (status) status.textContent = T('characters.set_a_trigger_word_first', 'Set a trigger word first.');
    return;
  }
  const n = TRAIN.images.filter(x => !x.uploading).length;
  // Confirmation if there are already captions — auto-caption OVERWRITES.
  // We treat any caption count > 0 as "user has invested in captions" and
  // ask before clobbering. Cheap safety net.
  const existingCaps = TRAIN.images.filter(x => x.captioned).length;
  if (existingCaps > 0) {
    if (!confirm(
      `Auto-caption will OVERWRITE ${existingCaps} existing caption(s) ` +
      `for "${trig}". Continue?`
    )) return;
  }
  btn.disabled = true;
  if (label) label.textContent = T('characters.captioning', 'Captioning…');
  if (prog) prog.hidden = false;
  if (fill) fill.style.width = '0%';
  if (status) status.textContent = T('characters.loading_the_prompt_helper_3s', 'Loading the prompt helper (~3s)…');
  const fd = new FormData();
  fd.set('train_job_id', TRAIN.jobId);
  fd.set('trigger', trig);
  let r;
  try {
    r = await fetch('/train/auto-caption', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fd),
    });
  } catch (e) {
    if (status) status.textContent = T('characters.network_error', 'Network error: ') + (e.message || e);
    trainAutoCaptionFinish();
    return;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    if (status) status.textContent = T('characters.failed', 'Failed: ') + (j.error || `HTTP ${r.status}`);
    (typeof packNeededToast === 'function' && packNeededToast(j));   // 4.20: the captioning model may still be downloading
    trainAutoCaptionFinish();
    return;
  }
  // Backend accepted — start polling for progress.
  _trainCaptionPoll = setInterval(trainAutoCaptionPollOnce, 1000);
}

async function trainAutoCaptionPollOnce() {
  let s;
  try {
    const r = await fetch('/train/auto-caption/status');
    s = await r.json();
  } catch (e) { return; }
  const status = document.getElementById('trainAutoCaptionStatus');
  const fill = document.getElementById('trainAutoCaptionBarFill');
  const i = s.i || 0, n = s.n || 0;
  if (fill) fill.style.width = (n > 0 ? (i / n) * 100 : 0).toFixed(1) + '%';
  if (status) {
    if (s.error) {
      status.textContent = `Error: ${s.error}`;
    } else if (s.running) {
      const f = s.current_file ? ` · ${s.current_file}` : '';
      status.textContent = `${i} / ${n}${f} · ${s.elapsed_sec}s elapsed`;
    } else {
      status.textContent = `Done · ${i} captions in ${s.elapsed_sec}s. Refreshing…`;
    }
  }
  if (!s.running) {
    if (_trainCaptionPoll) { clearInterval(_trainCaptionPoll); _trainCaptionPoll = null; }
    // Refresh the dataset so the captioned-count + per-image word_count
    // updates in the thumb grid, then re-enable the button.
    await trainRefreshDataset();
    setTimeout(trainAutoCaptionFinish, 600);
  }
}

function trainAutoCaptionFinish() {
  const btn = document.getElementById('trainAutoCaptionBtn');
  const label = document.getElementById('trainAutoCaptionLabel');
  if (btn) btn.disabled = false;
  if (label) label.textContent = T('characters.auto_caption_with_gemma_3', 'Auto-caption with Gemma 3');
  // Leave the progress strip visible at 100% so the user has a record
  // of the run; it'll reset to 0% next time the button is clicked.
  trainUpdateButtonState();
}

// Reflect upload/trigger state into the auto-caption button. Called from
// the existing trainUpdateButtonState() so we don't add another mutation
// observer.
function trainUpdateAutoCaptionState() {
  const btn = document.getElementById('trainAutoCaptionBtn');
  if (!btn) return;
  const n = TRAIN.images.filter(x => !x.uploading).length;
  const trig = (document.getElementById('trainTrigger').value || '').trim();
  // Don't toggle while a run is in flight — the runner manages the button.
  if (_trainCaptionPoll) return;
  const ok = n >= 1 && trig.length >= 3 && trig.length <= 32;
  btn.disabled = !ok;
  if (!ok) {
    if (n < 1) btn.title = T('characters.drop_at_least_one_image', 'Drop at least one image first.');
    else if (trig.length < 3) btn.title = T('characters.trigger_word_must_be_3', 'Trigger word must be 3+ characters.');
    else btn.title = T('characters.trigger_word_is_too_long', 'Trigger word is too long (max 32).');
  } else {
    btn.title = `Run Gemma 3 on all ${n} image(s) — ~${(2.5 * n).toFixed(0)}s`;
  }
}

function trainEffectiveSteps() {
  const v = (document.getElementById('trainSteps').value || '').trim();
  if (!v) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Mirrors py-side _preset_steps_for(): steps = epochs × image_count, capped
// by preset.max_steps when the active hardware profile supplies one.
// Used by trainUpdateEstimate to keep the ETA chip honest as the user
// drops more photos in. Floor of 1 image so n=0 doesn't yield zero
// steps (matches server behavior).
function trainComputeSteps(preset, imageCount) {
  const epochs = parseInt(preset.epochs, 10) || 0;
  let steps = Math.max(1, epochs * Math.max(1, imageCount | 0));
  const maxSteps = Number(preset.max_steps || 0);
  if (maxSteps > 0) steps = Math.min(steps, maxSteps);
  return steps;
}

function trainUpdateEstimate() {
  trainApplyAdvancedLimits();
  const preset = trainActivePreset();
  const stepOverride = trainEffectiveSteps();
  const n = TRAIN.images.length;
  let steps = stepOverride || trainComputeSteps(preset, n);
  const maxSteps = Number(preset.max_steps || TRAIN.trainProfile.max_steps || 0);
  if (maxSteps > 0) steps = Math.min(steps, maxSteps);
  const sec = Math.round(3 * Math.max(0, n) + steps * preset.seconds_per_step + 30);
  // Estimate row is hidden until the user has dropped at least one
  // image. Before that, the row reads as missing data — not a useful
  // signal. Once there's data, reveal the row + populate it.
  const row = document.getElementById('trainEstimate');
  if (row) row.style.display = n === 0 ? 'none' : '';
  const ramRow = document.getElementById('trainEstimateRam');
  const timeRow = document.getElementById('trainEstimateTime');
  const outRow = document.getElementById('trainEstimateOut');
  if (timeRow && n > 0) {
    const profile = TRAIN.trainProfile && TRAIN.trainProfile.label
      ? ` · ${TRAIN.trainProfile.label}`
      : '';
    timeRow.textContent = trainFmtDuration(sec) + ` · ${steps} steps${profile}`;
  }
  if (ramRow) ramRow.textContent = `~${preset.ram_peak_gb} GB peak`;
  if (outRow) {
    const trig = (document.getElementById('trainTrigger').value || 'mrz07');
    outRow.textContent = `${ltxLorasDirText().replace(/\/?$/, '/')}${(TRAIN.jobId || 'trn-<new>')}.safetensors · trigger "${trig}"`;
  }
}

function trainFmtDuration(sec) {
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h} h ${rem} min` : `${h} h`;
}

function trainUpdateButtonState() {
  const btn = document.getElementById('trainStartBtn');
  if (!btn) return;
  const n = TRAIN.images.filter(x => !x.uploading).length;
  const trig = (document.getElementById('trainTrigger').value || '').trim();
  const ok = n >= TRAIN_MIN && trig.length >= 3 && trig.length <= 32;
  btn.disabled = !ok;
  if (!ok) {
    if (n < TRAIN_MIN) btn.title = T('characters.need_at_least_images_have', 'Need at least {TRAIN_MIN} images (have {n}).', {TRAIN_MIN, n});
    else if (trig.length < 3) btn.title = T('characters.trigger_word_must_be_3', 'Trigger word must be 3+ characters.');
    else btn.title = T('characters.trigger_word_is_too_long', 'Trigger word is too long (max 32).');
  } else {
    btn.title = T('characters.queue_this_training_job', 'Queue this training job.');
  }
  // The auto-caption button has a LOWER bar (1 image + 3-char trigger,
  // versus 15 images for training) so it's tracked separately. Folded
  // into this same controller so we don't add another mutation observer
  // — every place that calls trainUpdateButtonState() now also reflects
  // the auto-caption state.
  trainUpdateAutoCaptionState();
}

async function trainStart() {
  const btn = document.getElementById('trainStartBtn');
  const status = document.getElementById('trainStatus');
  if (!TRAIN.jobId || TRAIN.images.length < TRAIN_MIN) {
    if (status) status.textContent = T('characters.need_at_least_images', 'Need at least {TRAIN_MIN} images.', {TRAIN_MIN});
    return;
  }
  const trig = (document.getElementById('trainTrigger').value || '').trim();
  if (!trig) {
    if (status) status.textContent = T('characters.trigger_word_required', 'Trigger word required.');
    return;
  }
  // Caption warnings: thin captions (< 10 words) or user_provided strategy
  // with no .txt files at all. Surface as a one-time confirm so power users
  // can override (e.g. they want bare trigger_simple anyway).
  const captionStrategy = document.getElementById('trainCaptionStrategy').value || 'user_provided';
  const captionedCount = TRAIN.images.filter(x => x.captioned).length;
  const thinCaps = TRAIN.images.filter(x =>
    x.captioned && typeof x.caption_words === 'number' && x.caption_words < 10);
  if (captionStrategy === 'user_provided' && captionedCount === 0) {
    if (!confirm(T('characters.caption_strategy_is_user_provided', 'Caption strategy is "user_provided" but no .txt captions were uploaded. ') +
                 T('characters.continue_with_the_trigger_simple', 'Continue with the trigger_simple fallback for every image?'))) return;
  } else if (thinCaps.length) {
    if (!confirm(`${thinCaps.length} caption(s) are very short (< 10 words). ` +
                 T('characters.short_captions_usually_train_weaker', 'Short captions usually train weaker LoRAs. Continue anyway?'))) return;
  }
  const fd = new URLSearchParams();
  fd.set('train_job_id', TRAIN.jobId);
  // train_type drives whether the /train/start server treats this as
  // a character (face + optional voice) or a style (look + color +
  // lighting) training. The pill at the top of the Train tab sets
  // TRAIN.trainType; without sending it here, the server would default
  // to 'character' for every submission and clicking Style would
  // silently train a character LoRA against style frames.
  fd.set('train_type', TRAIN.trainType || 'character');
  fd.set('trigger', trig);
  fd.set('preset', TRAIN.preset);
  fd.set('image_count', String(TRAIN.images.length));
  fd.set('caption_strategy', captionStrategy);
  // Crop strategy chip — center (default) or letterbox.
  const cropInp = document.getElementById('trainCropStrategy');
  if (cropInp && cropInp.value) fd.set('crop_strategy', cropInp.value);
  const rank = document.getElementById('trainRank').value;
  if (rank) fd.set('rank', rank);
  const stepsVal = document.getElementById('trainSteps').value;
  if (stepsVal) fd.set('steps', stepsVal);
  const lrVal = document.getElementById('trainLR').value;
  if (lrVal) fd.set('lr', lrVal);
  const resVal = document.getElementById('trainResolution').value;
  if (resVal) fd.set('resolution', resVal);

  // Voice phase — only sent when the toggle is on AND a clip is uploaded.
  // /train/start re-validates voice presence server-side and 400s if the
  // clip is missing.
  if (TRAIN.voiceEnabled && TRAIN.voiceFile) {
    fd.set('train_audio', 'true');
    const vp = TRAIN.voicePresets[TRAIN.voicePreset]
            || TRAIN.voicePresets.standard;
    fd.set('audio_steps', String(vp.steps));
  }

  const restoreLabel = () => { if (btn) btn.textContent = trainStartLabelText(); };
  if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }
  try {
    const r = await fetch('/train/start', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      // Fleet 2 Nov 2026: the training weights are not downloaded. The
      // server's sentence already says what to do; bring the Download all
      // banner back up so the fix is one click away, not another Start.
      if (j && j.code === 'train_models') {
        if (status) status.textContent = j.error;
        trainCheckPreflight();
      } else if (status) {
        status.textContent = T('characters.failed_to_enqueue', 'Failed to enqueue: ') + (j.error || r.status);
      }
      if (btn) { btn.disabled = false; restoreLabel(); }
      return;
    }
    if (status) status.textContent = T('characters.queued_job_watch_the_now', 'Queued · job {queued_id}. Watch the Now / Queue pane for progress.', {queued_id: j.queued_id});
    // Reset the form so the user can stage another dataset. The current
    // job's files stay on disk — only our local mirror is cleared.
    TRAIN.jobId = null;
    TRAIN.images = [];
    TRAIN.voiceFile = null;
    TRAIN.voiceEnabled = false;
    trainRenderThumbs();
    trainRenderVoice();
    trainUpdateEstimate();
    restoreLabel();
    // Refresh queue poll immediately so the new job card appears without
    // waiting for the next 1.5s tick.
    if (typeof poll === 'function') poll();
  } catch (e) {
    if (status) status.textContent = T('characters.enqueue_failed', 'Enqueue failed: ') + (e.message || 'unknown');
    if (btn) { btn.disabled = false; restoreLabel(); }
  }
}

// ============================================================
// Voice (optional) — drop zone + toggle + audio-step presets
// ============================================================

function trainStartLabelText() {
  if (TRAIN.trainType === 'style') return T('characters.train_style', 'Train Style');
  return (TRAIN.voiceEnabled && TRAIN.voiceFile)
    ? T('characters.train_character_voice', 'Train Character + Voice')
    : T('characters.train_character', 'Train Character');
}

function trainUpdateStartLabel() {
  const btn = document.getElementById('trainStartBtn');
  if (!btn) return;
  // Don't override 'Submitting…' mid-request.
  if (btn.textContent === 'Submitting…') return;
  btn.textContent = trainStartLabelText();
}

function trainWireVoice() {
  const drop = document.getElementById('trainVoiceDrop');
  const input = document.getElementById('trainVoiceFileInput');
  if (drop && input) {
    drop.addEventListener('click', (e) => {
      // Don't re-open the picker if the user clicks the remove button or
      // interacts with the <audio> element.
      if (e.target.closest('.train-voice-remove')) return;
      if (e.target.closest('audio')) return;
      input.click();
    });
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () =>
      drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) trainVoiceUpload(files[0]);
    });
    input.addEventListener('change', () => {
      if (input.files && input.files.length) trainVoiceUpload(input.files[0]);
      input.value = '';
    });
  }
  // Voice preset chips.
  document.querySelectorAll('#trainVoicePresetGroup .pill-btn').forEach(b => {
    b.addEventListener('click', () => {
      TRAIN.voicePreset = b.dataset.voicePreset || 'standard';
      document.querySelectorAll('#trainVoicePresetGroup .pill-btn').forEach(x =>
        x.classList.toggle('active', x === b));
    });
  });
  trainRenderVoice();
}

function _trainVoiceInlineError(msg) {
  const el = document.getElementById('trainVoiceInlineError');
  if (!el) return;
  if (msg) { el.textContent = msg; el.hidden = false; }
  else { el.hidden = true; el.textContent = ''; }
}

async function trainVoiceUpload(file) {
  if (!file) return;
  const status = document.getElementById('trainStatus');
  _trainVoiceInlineError(null);
  // The voice endpoint requires a dataset (job_id) — the user must drop
  // at least one image first. Guard with a friendly message, shown BOTH
  // on the card itself (SYS-10c) and on the shared status line.
  if (!TRAIN.jobId) {
    const msg = T('characters.upload_at_least_one_training', 'Upload at least one training image first — the voice clip attaches to that dataset.');
    if (status) status.textContent = msg;
    _trainVoiceInlineError(msg);
    return;
  }
  // Quick client-side extension + size check (server re-validates).
  const ext = (file.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (!['.wav', '.mp3', '.m4a', '.flac'].includes(ext)) {
    const msg = T('characters.unsupported_audio_type_use_wav', 'Unsupported audio type {ext} — use WAV / MP3 / M4A / FLAC.', {ext});
    if (status) status.textContent = msg;
    _trainVoiceInlineError(msg);
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    const msg = T('characters.voice_clip_too_large_mb', 'Voice clip too large ({v} MB) — max 50 MB.', {v: (file.size / 1024 / 1024).toFixed(1)});
    if (status) status.textContent = msg;
    _trainVoiceInlineError(msg);
    return;
  }
  try {
    const fd = new FormData();
    fd.append('job_id', TRAIN.jobId);
    fd.append('file', file, file.name);
    const r = await fetch('/train/upload-voice', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = T('characters.voice_upload_failed', 'Voice upload failed: ') + (j.error || r.status);
      if (status) status.textContent = msg;
      _trainVoiceInlineError(msg);
      return;
    }
    // Build a local object URL for the audio preview so we can play
    // immediately without round-tripping through /train/voice-file (which
    // doesn't exist yet — preview is local-only).
    const audioUrl = URL.createObjectURL(file);
    TRAIN.voiceFile = {
      filename: j.filename,
      path: j.path,
      size: j.size,
      // Server-side ffprobe duration — authoritative since it uses the
      // same ffmpeg the trainer uses to decode. The client-side
      // <audio>.duration reading is still a fallback for browsers that
      // can't decode the format inline (rare but possible for FLAC).
      durationSeconds: typeof j.duration_seconds === 'number' ? j.duration_seconds : null,
      audioUrl,
      originalName: file.name,
    };
    TRAIN.voiceEnabled = true;     // auto-on after a successful upload
    trainRenderVoice();
    trainUpdateStartLabel();
    if (status) {
      const sizeMB = (j.size / 1024 / 1024).toFixed(2);
      const dur = TRAIN.voiceFile.durationSeconds;
      // Soft warning band: anything outside the 10–25 s sweet spot but
      // still inside [min, max] passes the upload but gets a friendly
      // nudge. Under min already 400'd at the server.
      let durMsg = '';
      if (typeof dur === 'number') {
        durMsg = ` · ${dur.toFixed(1)} s`;
        if (dur > 30) durMsg += T('characters.long_consider_trimming_to_10', ' (long — consider trimming to 10–25 s)');
        else if (dur < 5) durMsg += T('characters.short_recommend_5_s', ' (short — recommend ≥5 s)');
      }
      status.textContent =
        T('characters.voice_clip_ready_mb', 'Voice clip ready ({sizeMB} MB{durMsg}). ', {sizeMB, durMsg}) +
        T('characters.press_play_above_to_preview', 'Press play above to preview, then start training.');
    }
  } catch (e) {
    if (status) status.textContent =
      T('characters.voice_upload_failed', 'Voice upload failed: ') + (e.message || 'unknown');
  }
}

async function trainVoiceRemove(ev) {
  if (ev) { ev.preventDefault(); ev.stopPropagation(); }
  const f = TRAIN.voiceFile;
  // Free the local object URL before dropping the reference.
  if (f && f.audioUrl) {
    try { URL.revokeObjectURL(f.audioUrl); } catch (_) {}
  }
  if (TRAIN.jobId) {
    try {
      const fd = new URLSearchParams();
      fd.set('train_job_id', TRAIN.jobId);
      await fetch('/train/remove-voice', { method: 'POST', body: fd });
    } catch (e) {
      console.warn('remove-voice error', e);
    }
  }
  TRAIN.voiceFile = null;
  TRAIN.voiceEnabled = false;
  trainRenderVoice();
  trainUpdateStartLabel();
}

function trainVoiceToggleChanged() {
  const cb = document.getElementById('trainVoiceToggle');
  TRAIN.voiceEnabled = !!(cb && cb.checked);
  trainRenderVoice();
  trainUpdateStartLabel();
}

function trainRenderVoice() {
  const drop = document.getElementById('trainVoiceDrop');
  const empty = document.getElementById('trainVoiceEmpty');
  const loaded = document.getElementById('trainVoiceLoaded');
  const audio = document.getElementById('trainVoiceAudio');
  const nameEl = document.getElementById('trainVoiceFilename');
  const metaEl = document.getElementById('trainVoiceMeta');
  const toggle = document.getElementById('trainVoiceToggle');
  const toggleHint = document.getElementById('trainVoiceToggleHint');
  const stepsRow = document.getElementById('trainVoiceStepsRow');
  const f = TRAIN.voiceFile;
  if (f) {
    if (drop) drop.classList.add('has-file');
    if (empty) empty.hidden = true;
    if (loaded) loaded.hidden = false;
    if (audio) {
      if (audio.src !== f.audioUrl) audio.src = f.audioUrl;
    }
    if (nameEl) nameEl.textContent = f.originalName || f.filename;
    if (metaEl) {
      const sizeKB = (f.size / 1024).toFixed(0);
      const sizeStr = f.size > 1024 * 1024
        ? `${(f.size / 1024 / 1024).toFixed(2)} MB`
        : `${sizeKB} KB`;
      // Once the <audio> metadata loads we can append duration.
      metaEl.textContent = sizeStr;
      if (audio) {
        audio.addEventListener('loadedmetadata', () => {
          if (Number.isFinite(audio.duration)) {
            metaEl.textContent = `${audio.duration.toFixed(1)} s · ${sizeStr}`;
          }
        }, { once: true });
      }
    }
    if (toggle) {
      toggle.disabled = false;
      toggle.checked = !!TRAIN.voiceEnabled;
    }
    if (toggleHint) {
      toggleHint.textContent = TRAIN.voiceEnabled
        ? T('characters.adds_25_125_min_depending', '(adds ~25–125 min depending on preset)')
        : T('characters.uploaded_but_training_skipped', '(uploaded but training skipped)');
    }
    if (stepsRow) stepsRow.hidden = !TRAIN.voiceEnabled;
  } else {
    if (drop) drop.classList.remove('has-file');
    if (empty) empty.hidden = false;
    if (loaded) loaded.hidden = true;
    if (audio) audio.removeAttribute('src');
    if (toggle) {
      toggle.disabled = true;
      toggle.checked = false;
    }
    if (toggleHint) toggleHint.textContent = T('characters.upload_a_clip_to_enable', 'upload a clip to enable');
    if (stepsRow) stepsRow.hidden = true;
  }
}

async function trainRefreshLoraList() {
  const list = document.getElementById('trainLoraList');
  if (!list) return;
  // Keep the global picker in sync. /loras scans the same directory but
  // also rebuilds _knownUserLoras + drops stale entries from _activeLoras.
  // Cheap (one fs scan) and harmless if it races with a render. Letting
  // it run unconditionally so a freshly-trained LoRA appears in T2V's
  // picker the moment the trained list updates — no manual refresh.
  try { if (typeof refreshLoras === 'function') refreshLoras(); } catch (e) {}
  try {
    const r = await fetch('/train/list');
    const j = await r.json();
    const items = (j.loras || []);
    trainRenderVerdictBanner(items);
    if (!items.length) {
      list.innerHTML = '<div class="hint" style="padding:12px 0">No trained LoRAs yet. Start your first run above.</div>';
      return;
    }
    // Compact name-only chips (rewritten 2026-05-18 per Mr Bizarro). Each
    // chip is a link that switches to the Video tab + drops the LoRA
    // into the picker. The previous per-row "Use in T2V / I2V / Copy
    // trigger / delete" chrome moved off this card; deletion lives in
    // the LoRA picker's row controls and the trigger is one click away
    // on the Video tab.
    list.innerHTML = items.map(it => {
      const safeTrig = (it.trigger || '').replace(/[<>&"']/g, c =>
        ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'})[c]);
      const displayName = it.name || it.filename;
      // The verdict rides on the chip so a dead LoRA is visible in the list,
      // not only in the log of the run that made it (#62). `unknown` — every
      // LoRA older than the measurement — is deliberately undecorated:
      // silence is not weakness.
      const verdict = String(it.adapter_verdict || 'unknown').toLowerCase();
      const flagged = (verdict === 'weak' || verdict === 'inert');
      const advice = it.adapter_advice || '';
      const title = flagged
        ? `"${safeTrig}" — ${verdict.toUpperCase()}: ${advice}`
        : `"${safeTrig}" — ${it.size_mb} MB · ${trainFmtAge(Date.now() - (Number(it.created_at) || 0) * 1000)}`;
      const badge = flagged
        ? `<span class="train-lora-verdict">${verdict === 'inert' ? 'DEAD' : 'WEAK'}</span>`
        : '';
      return `<a href="#" class="train-lora-chip${flagged ? ' is-weak' : ''}" title="${escapeHtml(title)}"
        onclick="trainUseInVideo(${escapeHtml(JSON.stringify(it.path || ''))},${escapeHtml(JSON.stringify(it.trigger || ''))},'t2v'); return false;">${escapeHtml(displayName)}${badge}</a>`;
    }).join('');
  } catch (e) {
    list.innerHTML = '<div class="hint">Load failed: ' + (e.message || 'unknown') + '</div>';
  }
}

// The banner above the chips. Speaks only when the most recent training is
// weak or inert — the moment a user is standing in this tab wondering why the
// character they just spent hours on does nothing.
function trainRenderVerdictBanner(items) {
  const el = document.getElementById('trainVerdictBanner');
  if (!el) return;
  const rows = Array.isArray(items) ? items.slice() : [];
  rows.sort((a, b) => (Number(b.created_at) || 0) - (Number(a.created_at) || 0));
  const newest = rows[0];
  const verdict = newest ? String(newest.adapter_verdict || 'unknown').toLowerCase() : 'unknown';
  if (!newest || (verdict !== 'weak' && verdict !== 'inert')) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const name = escapeHtml(newest.name || newest.filename || 'this adapter');
  const advice = escapeHtml(newest.adapter_advice ||
    'Its learned deltas are too small to visibly change a render.');
  const head = verdict === 'inert'
    ? `<strong>${name} carries nothing.</strong>`
    : `<strong>${name} came out weak.</strong>`;
  el.innerHTML =
    `<div class="train-verdict-head">${head}</div>` +
    `<div class="train-verdict-body">${advice}</div>` +
    `<div class="train-verdict-body train-verdict-how">${T('characters.measured_by_phosphene_when_the', 'Measured by Phosphene when the run finished.')} ` +
    `${T('characters.you_can_re_check_any', 'You can re-check any adapter yourself:')} <code>./ltx-2-mlx/env/bin/python3.11 lora_compat.py &lt;file&gt;.safetensors</code></div>`;
  el.hidden = false;
}

function trainFmtAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return T('characters.just_now', 'just now');
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

// SYS-35: called from queue.js's notifyJobsDone the moment a mode='train'
// job finishes. /train/list is the same source trainRefreshLoraList()
// already renders from, so the newest entry by created_at IS the character
// that just finished — reused rather than trusting anything off the job
// dict itself, whose output shape for training differs from a render job's.
async function _trainAnnounceReady(job) {
  try {
    const r = await fetch('/train/list');
    const j = await r.json();
    const items = (j.loras || []);
    if (!items.length) return;
    const newest = items.reduce((a, b) =>
      (Number(b.created_at) || 0) > (Number(a.created_at) || 0) ? b : a);
    if (!newest || !newest.path || !newest.trigger) return;
    const el = phosToast(`Your character "${newest.trigger}" is ready.`,
      { kind: 'success', duration: 0 });
    if (!el) return;
    const a = document.createElement('a');
    a.href = '#';
    a.className = 'phos-toast-action';
    a.textContent = T('characters.make_a_clip_with_it', 'Make a clip with it');
    a.onclick = (ev) => {
      ev.preventDefault();
      el.remove();
      trainUseInVideo(newest.path, newest.trigger, 't2v');
    };
    el.appendChild(a);
  } catch (e) { /* best-effort */ }
}

function trainUseInVideo(loraPath, trigger, targetMode) {
  // Switch the panel into the requested video mode + pre-fill the LoRA
  // picker by emitting an "add" against the unified picker's state. The
  // picker's _activeLoras list is what the form serialises into the
  // hidden #lorasJson input on submit. Falls back to copying the path
  // to clipboard if the picker hooks aren't present.
  try { setMode(targetMode); } catch (e) {}
  // Pre-fill the prompt textarea with the trigger word as a starter so
  // the user sees how it's used.
  const prompt = document.getElementById('prompt');
  if (prompt && !prompt.value) {
    prompt.value = `${trigger} man, cinematic medium shot, soft natural light`;
  }
  // Use the existing picker plumbing if available. _activeLoras and
  // renderLorasList come from the unified LoRA picker module.
  if (typeof window._activeLoras !== 'undefined' && Array.isArray(window._activeLoras)) {
    // Go through the picker's own add path: it renders the chip AND
    // serialises #lorasJson, which is what the form actually posts. The
    // previous hand-rolled push rendered the chip but called a serialiser
    // that never existed (_syncLorasJsonField), so a freshly trained
    // character LOOKED applied and rendered without it (review 2026-09-02).
    addLoraToActive({ path: loraPath, strength: 1.0, name: loraPath.split('/').pop() });
  } else {
    // Fall back: copy the path so the user can paste it into the LoRA
    // picker manually.
    if (typeof imgStudioCopyPath === 'function') imgStudioCopyPath(loraPath);
  }
}

function trainCopyTriggerCmd(trigger) {
  if (!trigger) return;
  const text = `${trigger} man, cinematic medium shot, soft natural light`;
  if (typeof imgStudioCopyPath === 'function') imgStudioCopyPath(text);
}

async function trainDeleteLora(loraPath) {
  if (!loraPath) return;
  if (!confirm(T('characters.delete_this_lora', 'Delete this LoRA?\n\n') + loraPath)) return;
  try {
    const fd = new URLSearchParams();
    fd.set('path', loraPath);
    const r = await fetch('/train/delete', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      alert(T('characters.delete_failed', 'Delete failed: ') + (j.error || r.status));
      return;
    }
    trainRefreshLoraList();
  } catch (e) {
    alert(T('characters.delete_error', 'Delete error: ') + (e.message || 'unknown'));
  }
}

// Quality presets (Y1.013) — each one bundles the backend quality value
// (which selects the model + sampler) with the canonical dimensions.
// Backend routes on the cell's `pipeline`, not the key name, so
  // 'quick', 'balanced', and 'standard' all run Q4 distilled — they differ in
// pixel count. The richer label is preserved in the sidecar so the
// info modal can show "Quick" / "Standard" / "High" verbatim.
globalThis.QUALITY_PRESETS = {
  quick:    { w: 640,  h: 448, upscale: 'off' },        // 10:7, fastest sanity check. 448 not 480: the two-stage lane snaps to multiples of 64, so 480 was never delivered.
  balanced: { w: 1024, h: 576, upscale: 'fit_720p' },   // exact 16:9 → 1280×720
  standard: { w: 1280, h: 704, upscale: 'off' },        // LTX-wide canonical render
  // High = Q8 quality at 1024×576. Lab finding 2026-05-09: at 1024×576
  // Q8 produces "outstanding" output at ~7:48 wall vs ~11:51 at
  // 1280×704 — Q8's quality differentiator is per-token detail
  // capacity, not raw pixels. User can still pick 1280×704 explicitly
  // via the resolution chip; this preset just sets the saner default.
  high:     { w: 1024, h: 576, upscale: 'off' },
  // High · 720p (v4.0.2): the same two-stage HQ lane at the native 720p canvas.
  // Without this row setQuality() treated the key as unknown and fell back to
  // 'standard', so clicking the High · 720p chip queued a Standard render
  // (quality=standard, 1280×704, 8 steps). test_high720_quality_preset.py
  // holds every LTX registry key to a row here.
  high_720p: { w: 1280, h: 704, upscale: 'off' },
  '1080p':   { w: 1920, h: 1088, upscale: 'off' },
};

function _ltxQualityOffered(q, opts) {
  if (q !== '1080p') return true;
  const cells = (typeof BOOT !== 'undefined' && BOOT && BOOT.ltx && BOOT.ltx.qualities) || null;
  if (!cells) return false;
  const inBoot = Array.isArray(cells)
    ? cells.some(c => c && c.key === '1080p' && c.offered !== false)
    : !!(cells['1080p'] && cells['1080p'].offered !== false);
  if (!inBoot) return false;
  const st = globalThis.proSpeedStatus || null;
  if (typeof globalThis.proSpeed1080Matched === 'function') {
    if (globalThis.proSpeed1080Matched(st)) return true;
    if (opts && opts.allowLengthChange
        && typeof globalThis.proSpeed1080LengthChangePending === 'function'
        && globalThis.proSpeed1080LengthChangePending(st)) {
      return true;
    }
    return false;
  }
  const n1080 = st && st.native_1080;
  return !!(n1080 && n1080.offered && n1080.admitted === true && n1080.selection_bound === true);
}

function setQuality(q, opts) {
  // Tolerate legacy values from old sidecars: 'draft' → 'standard'.
  // Validate 1080p against the sizes the server currently offers so a stored
  // or restored 1080p becomes Standard visibly when no longer offered.
  const _withdrawn1080 = (q === '1080p' && !_ltxQualityOffered('1080p', {
    allowLengthChange: !!(opts && opts.keep1080LengthPending),
  }));
  if (q === 'draft' || !QUALITY_PRESETS[q] || _withdrawn1080) q = 'standard';
  document.getElementById('quality').value = q;
  document.querySelectorAll('#qualityGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.quality === q));
  if (typeof globalThis.proSpeedRender === 'function') globalThis.proSpeedRender();
  // Set canonical dimensions for the preset, respecting the current
  // aspect choice. Quick is 4:3 only; 1080p supports landscape and vertical.
  const preset = QUALITY_PRESETS[q];
  const aspectEl = document.getElementById('aspect');
  if (q === '1080p') {
    const curA = (aspectEl && aspectEl.value) || 'landscape';
    const nextA = (curA === 'vertical') ? 'vertical' : 'landscape';
    if (aspectEl) aspectEl.value = nextA;
    document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.aspect === nextA));
  }
  const aspect = (aspectEl && aspectEl.value) || 'landscape';
  if (q === 'quick') {
    document.getElementById('width').value  = preset.w;
    document.getElementById('height').value = preset.h;
  } else {
    // VC-39: square (1:1) and 4:5 are fixed cells, shared with applyAspect
    // via _aspectDims so the two never disagree about what a pick renders.
    const dims = (typeof _aspectDims === 'function')
      ? _aspectDims(aspect, q)
      : { w: (aspect === 'vertical' ? preset.h : preset.w),
          h: (aspect === 'vertical' ? preset.w : preset.h) };
    document.getElementById('width').value  = dims.w;
    document.getElementById('height').value = dims.h;
  }
  if (typeof rememberLtxPickerSize === 'function') rememberLtxPickerSize();
  if (_withdrawn1080) {
    const note = document.getElementById('engineRowNote');
    if (note && (!note.dataset || note.dataset.packNote !== '1')) {
      note.textContent = T('characters.1080p_switched_standard', '1080p is not available right now. Switched to Standard (720p).');
      if (note.dataset) note.dataset.ltx1080Note = '1';
      note.hidden = false;
    }
  } else {
    const note = document.getElementById('engineRowNote');
    if (note && note.dataset && note.dataset.ltx1080Note === '1') {
      note.textContent = '';
      note.hidden = true;
      delete note.dataset.ltx1080Note;
    }
  }
  if (globalThis.proSpeedStatus
      && (globalThis.proSpeedStatus.standard_720 || globalThis.proSpeedStatus.native_1080)
      && typeof globalThis.proSpeedRefreshSelection === 'function') {
    globalThis.proSpeedRefreshSelection();
  }
  const _is8gb = !!(typeof BOOT !== 'undefined' && BOOT && BOOT.ltx && BOOT.ltx.eight_gb_cap);
  setUpscale(_is8gb ? 'off' : (preset.upscale || 'off'));
  // Hide the Aspect row when Quick is active (only 4:3 supported); show
  // it for Balanced/Standard/High/1080p where 16:9 vs 9:16 is a real choice.
  const aspectRow = document.getElementById('aspectRow');
  if (aspectRow) aspectRow.style.display = (q === 'quick') ? 'none' : '';
  applyQuality();
  updateAccelAvailability();
  updateTemporalAvailability();
  updateCustomizeSummary();
  if (typeof _applyStgRowVisibility === 'function') {
    try { _applyStgRowVisibility(); } catch (_) {}
  }
  if (LAST_STATUS) updateModelsCard(LAST_STATUS);
  // H3 owns the render shape while it's the active engine, and setQuality()
  // has several callers (boot, aspect changes, Load Params, the workflow-tab
  // restore) that would otherwise stomp the tier geometry with LTX preset dims
  // and re-arm the LTX upscale. Re-applying here makes every path
  // self-correcting instead of leaving the quick-settings advertising
  // "1024×576 → 1280×720 fit" for a render that ships 768×448.
  if (document.body.dataset.engine === 'h3' && typeof setH3Tier === 'function') {
    try { setH3Tier((document.getElementById('h3_tier') || {}).value); } catch (_) {}
    if (typeof setUpscale === 'function') { try { setUpscale('off'); } catch (_) {} }
  }
  // Repaint the LTX strips LAST, after every field this function owns is
  // settled, so the chips print the shape that is now actually in the form.
  // Both axes are repainted because moving the canvas re-prices every length.
  if (typeof renderTierAxes === 'function') {
    try { renderTierAxes('ltx'); } catch (_) {}
  }
}
// Does the selected quality run the two-stage HQ lane? Reads the SAME registry
// cell the server does (BOOT.ltx.qualities[].pipeline) instead of comparing to
// the literal 'high' — which is what made these gates blind to a second HQ tier
// and would have offered accel/interpolation on High · 720p, where the backend
// refuses them.
function _qualityUsesHq(q) {
  const cells = ((BOOT.ltx || {}).qualities) || [];
  const cell = Array.isArray(cells)
    ? cells.find(c => c && c.key === String(q || ''))
    : cells[String(q || '')];
  return !!(cell && cell.pipeline === 'hq');
}
function setAccel(a) {
  const allowed = !_qualityUsesHq(document.getElementById('quality').value) && currentMode !== 'extend' && currentMode !== 'keyframe';
  const v = allowed ? a : 'off';
  document.getElementById('accel').value = v;
  document.querySelectorAll('#accelGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.accel === v));
  updateCustomizeSummary();
  updateDerived();
}
function temporalModeAllowed() {
  const q = document.getElementById('quality').value;
  const mode = document.getElementById('mode').value;
  return !_qualityUsesHq(q) && currentMode !== 'extend' && currentMode !== 'keyframe' && (mode === 't2v' || mode === 'i2v');
}
// ---- ONE SHOT: its own tab and module since 2026-09-08 — webapp/js/oneshot.js ---

function setTemporalMode(t) {
  const allowed = temporalModeAllowed();
  const v = (allowed && (t === 'fps12_interp24' || t === 'windows')) ? t : 'native';
  document.getElementById('temporal_mode').value = v;
  document.querySelectorAll('#temporalGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.temporal === v));
  // The per-window prompts belong to ONE of the three answers.
  const row = document.getElementById('windowsRow');
  if (row) row.hidden = (v !== 'windows');
  if (v === 'windows') windowPromptsInput();
  updateCustomizeSummary();
  updateDerived();
}

// VA-18: one LABELLED, TIMED box per LATER window, a JSON array on the wire
// (same shape the H3 chain posts) whose index 0 is ALWAYS blank — window 1
// is always the main prompt above (ltx_windows.window_prompts' own
// contract), and there is now no UI control that can override it. This
// replaces a free-text textarea whose placeholder read "(first window uses
// the prompt above)⏎he turns to the window…" — the first REAL line typed
// there became index 0 and silently replaced the main prompt.
//
// Real per-window time ranges come from /ltx/windows_plan
// (ltx_windows.plan_windows, a pure function — same numbers the engine's
// own chain will use), not a client-side re-derivation that could drift
// from the server's rounding.
let _windowsPlanCache = { frames: null, plan: null };
let _windowsPlanFetching = null;
function windowPromptsInput() {
  const out = document.getElementById('window_prompts');
  const wrap = document.getElementById('windowsDynamicSlots');
  if (!out || !wrap) return;
  // Only fetch/render while Windows mode is actually selected — this runs
  // on every updateDerived() call (every frames/duration/width/height
  // edit, in every mode), so a mode guard keeps it from hitting the
  // endpoint on unrelated keystrokes.
  const tmode = (document.getElementById('temporal_mode') || {}).value;
  if (tmode !== 'windows') return;
  const f = parseInt(document.getElementById('frames')?.value || '121', 10) || 121;
  if (_windowsPlanCache.frames === f && _windowsPlanCache.plan) {
    _renderWindowsSlotsFromPlan(_windowsPlanCache.plan);
    return;
  }
  if (_windowsPlanFetching === f) return;   // already in flight for this length
  _windowsPlanFetching = f;
  fetch('/ltx/windows_plan?frames=' + f).then(r => r.json()).then(plan => {
    if (_windowsPlanFetching === f) _windowsPlanFetching = null;
    if (!plan || !plan.ok) return;
    // LIPSYNC-9: a plan for a length the form no longer shows is stale — two
    // quick length changes can answer out of order, and the older, shorter
    // plan used to redraw the boxes (dropping later windows' typed text) and
    // take the cache slot from the current one.
    const nowFrames = parseInt(document.getElementById('frames')?.value || '121', 10) || 121;
    const nowMode = (document.getElementById('temporal_mode') || {}).value;
    if (nowFrames !== f || nowMode !== 'windows') return;
    _windowsPlanCache = { frames: f, plan };
    _renderWindowsSlotsFromPlan(plan);
  }).catch(() => { if (_windowsPlanFetching === f) _windowsPlanFetching = null; });
}
function _fmtMinSec(sec) {
  sec = Math.max(0, Number(sec) || 0);
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}
function _renderWindowsSlotsFromPlan(plan) {
  const wrap = document.getElementById('windowsDynamicSlots');
  const out = document.getElementById('window_prompts');
  const hint = document.getElementById('windowsHint');
  if (!wrap || !out) return;
  const n = plan.count || 1;
  if (hint) {
    hint.textContent = n <= 1
      ? T('characters.this_length_fits_one_window', 'this length fits one window — pick a longer clip')
      : n + T('characters.windows_window_1_is_the', ' windows · window 1 is the prompt above · blank holds the last moment');
  }
  if (n <= 1) {
    wrap.innerHTML = '<div class="hint">This length renders in one pass — no per-window prompts needed.</div>';
    out.value = '';
    return;
  }
  // Preserve already-typed text for a window index that survives a
  // duration change (20s -> 15s keeps windows 2-3's lines) — UNLESS a Load
  // Params restore is pending, which wins (it is a deliberate reopen of a
  // specific clip's exact recipe, not an in-progress edit).
  const previous = {};
  wrap.querySelectorAll('textarea[data-window-index]').forEach(t => {
    previous[t.dataset.windowIndex] = t.value;
  });
  const restore = (typeof window !== 'undefined') ? window._pendingWindowPromptsRestore : null;
  if (typeof window !== 'undefined') window._pendingWindowPromptsRestore = null;   // consume once
  const rows = (plan.windows || []).slice(1);   // window 0 has no box — it's the main prompt
  wrap.innerHTML = rows.map(w => {
    const label = T('characters.window', 'Window ') + (w.index + 1) + ' · ' + _fmtMinSec(w.start_sec) + '–' + _fmtMinSec(w.end_sec);
    return '<div class="mf-cell" style="margin-top:6px">'
      + '<span class="mf-label">' + escapeHtml(label) + '</span>'
      + '<textarea class="sb-textarea" rows="2" data-window-index="' + w.index + '" '
      + 'oninput="_windowsSlotChanged()" placeholder="the next beat, led by the movement — blank holds the previous moment"></textarea>'
      + '</div>';
  }).join('');
  rows.forEach(w => {
    const el = wrap.querySelector('textarea[data-window-index="' + w.index + '"]');
    if (!el) return;
    const fromRestore = Array.isArray(restore) ? restore[w.index] : undefined;
    el.value = (fromRestore !== undefined && fromRestore !== null)
      ? fromRestore : (previous[String(w.index)] || '');
  });
  _windowsSlotChanged();
}
function _windowsSlotChanged() {
  const wrap = document.getElementById('windowsDynamicSlots');
  const out = document.getElementById('window_prompts');
  if (!wrap || !out) return;
  const boxes = Array.from(wrap.querySelectorAll('textarea[data-window-index]'))
    .sort((a, b) => Number(a.dataset.windowIndex) - Number(b.dataset.windowIndex));
  // Index 0 is ALWAYS blank — window 1 is the main prompt, by construction.
  const lines = [''].concat(boxes.map(b => b.value.trim()));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  out.value = lines.length ? JSON.stringify(lines) : '';
}
function setUpscale(u) {
  const clean = !!globalThis.SHARP_CLEAN_ENABLED;
  const v = (clean ? ['off', 'fit_720p', 'fit_1080p', 'x2'] : ['off', 'fit_720p', 'x2']).includes(u) ? u : 'off';
  document.getElementById('upscale').value = v;
  document.querySelectorAll('#upscaleGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.upscale === v));
  // Show / hide the Method pill row — only relevant when an upscale is
  // actually being applied. When toggled to "off", revert method to Fast
  // so a later toggle back to fit_720p starts from the safe default.
  const methodRow = document.getElementById('upscaleMethodRow');
  if (methodRow) methodRow.style.display = (v === 'off' || !PIPERSR_UPSCALE_ENABLED) ? 'none' : '';
  if (v === 'off' || !PIPERSR_UPSCALE_ENABLED) setUpscaleMethod('lanczos');
  else if (clean && v === 'fit_1080p') setUpscaleMethod('pipersr');
  updateCustomizeSummary();
  updateDerived();
}
function setUpscaleMethod(m) {
  if (m === 'model') m = 'pipersr'; // legacy sidecars from the retired LTX Sharp path
  const v = (PIPERSR_UPSCALE_ENABLED && m === 'pipersr') ? 'pipersr' : 'lanczos';
  document.getElementById('upscale_method').value = v;
  document.querySelectorAll('#upscaleMethodGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.method === v));
  updateCustomizeSummary();
  updateDerived();
}
function updateAccelAvailability() {
  const allowed = !_qualityUsesHq(document.getElementById('quality').value) && currentMode !== 'extend' && currentMode !== 'keyframe';
  document.querySelectorAll('#accelGroup .pill-btn').forEach(b => {
    const disabled = !allowed && b.dataset.accel !== 'off';
    b.classList.toggle('disabled', disabled);
  });
  if (!allowed && document.getElementById('accel').value !== 'off') setAccel('off');
}
function updateTemporalAvailability() {
  const allowed = temporalModeAllowed();
  document.querySelectorAll('#temporalGroup .pill-btn').forEach(b => {
    const disabled = !allowed && b.dataset.temporal !== 'native';
    b.classList.toggle('disabled', disabled);
    if (b.dataset.temporal === 'fps12_interp24') {
      b.title = allowed
        ? T('characters.generate_at_12fps_then_interpolate', 'Generate at 12fps, then interpolate to a normal 24fps export.')
        : T('characters.available_for_q4_text_image', 'Available for Q4 Text/Image renders. Off for High, FFLF, Extend, and external-audio I2V.');
    }
  });
  if (!allowed && document.getElementById('temporal_mode').value !== 'native') setTemporalMode('native');
}
function setAspect(a) {
  if (!ASPECTS[a]) return;
  const q = (document.getElementById('quality') || {}).value;
  if (q === '1080p' && a !== 'vertical') a = 'landscape';
  document.getElementById('aspect').value = a;
  document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.aspect === a));
  applyAspect(a);
  // Same guard as setQuality: the H3 tier pins the canvas, so an orientation
  // change (the row is hidden under H3, but boot and Load Params still call
  // this) must not leave the quick-settings advertising dims the render won't
  // use.
  if (document.body.dataset.engine === 'h3' && typeof setH3Tier === 'function') {
    try { setH3Tier((document.getElementById('h3_tier') || {}).value); } catch (_) {}
  }
}

// ============ THE THREE DISCLOSURE SUMMARIES ============
// The render form is three collapsed sections now (Shot setup · After the
// render · Advanced), and a section you cannot see into still owes you its
// state — that is the whole price of folding it away. So each summary prints
// what ITS section is hiding, and nothing that belongs to another one:
//   Shot setup       → the shape: quality, length, orientation, speed, steps,
//                      a locked seed, and the live estimate for all of it.
//   After the render → what happens to the file afterwards.
//   Advanced         → only the overrides that are OFF their default; a
//                      default deserves no words, so it prints "defaults".
// updateCustomizeSummary() keeps its name and stays the entry point (23 call
// sites across five modules call it after every state change) and fans out.
function updateCustomizeSummary() {
  updateShotSetupSummary();
  updateFinishSummary();
  updateAdvancedSummary();
  if (typeof updateBatchSummary === 'function') updateBatchSummary();
}
function updateShotSetupSummary() {
  const el = document.getElementById('shotSetupSummary');
  if (!el) return;
  const parts = [];
  if (document.body.dataset.engine === 'h3') {
    let cell = null;
    try { cell = h3CurrentCell(); } catch (_) {}
    if (cell) {
      parts.push(cell.quality_label || 'Hailuo H3');
      if (cell.length_label) parts.push(cell.length_label);
    } else {
      parts.push('Hailuo H3');
    }
    if (((document.getElementById('h3_orientation') || {}).value) === 'portrait') {
      parts.push('9:16');
    }
    let fast = false;
    try { fast = h3TriStepOn(cell) || !!(cell && cell.quality === 'high_720p'); } catch (_) {}
    let flex = false;
    try { flex = !fast && typeof h3FlexOn === 'function' && h3FlexOn(cell); } catch (_) {}
    let flexTurbo = false;
    try { flexTurbo = !fast && !flex && typeof h3FlexTurboOn === 'function' && h3FlexTurboOn(cell); } catch (_) {}
    parts.push(
      fast ? T('characters.fast', 'Fast')
      : flex ? T('characters.pika_h3_flex', 'Pika H3 Flex')
      : flexTurbo ? T('characters.flex_turbo', 'Flex Turbo')
      : T('characters.best', 'Best')
    );
    const st = (document.getElementById('h3_steps') || {}).value || 'auto';
    if (st !== 'auto') parts.push(st + ' steps');
    // Priced by the engine module's own helper, so the line can never
    // disagree with the chips inside the section.
    let eta = '';
    try { eta = h3CellEta(cell); } catch (_) {}
    if (eta) parts.push(eta);
    // H3-08: the closed section named quality/length/speed/eta but never
    // said whether any LoRA was going to influence the render at all —
    // the LoRA panel is its own disclosure, further down, easy to miss.
    // Lane lookup mirrors _serializeLoras()'s _laneOf (loras.js): the
    // active entry itself carries no reliable lane, _knownUserLoras does.
    try {
      const laneOf = (p) => {
        const u = Array.isArray(_knownUserLoras)
          ? _knownUserLoras.find(x => x.path === p) : null;
        return (u && u.lane) || 'ltx';
      };
      const n = (Array.isArray(_activeLoras) ? _activeLoras : [])
        .filter(a => a && laneOf(a.path) === 'h3').length;
      if (n > 0) parts.push(n + (n === 1 ? ' LoRA' : ' LoRAs'));
    } catch (_) {}
  } else if (currentMode === 'keyframe' || currentMode === 'extend') {
    // VA-11 / VA-12: these two modes run a pipeline the Quality strip's
    // selected cell does NOT describe (keyframe is always Q8 two-stage at
    // this Mac's clamp; extend runs its own step count) — read the real,
    // server-computed price instead of ltxCellFor's cell.
    const tier = (typeof BOOT !== 'undefined' && BOOT.tier) || {};
    let card = null, pending = false;
    if (currentMode === 'keyframe') {
      // EST-7: priced for the duration and canvas the form holds, not 5 s.
      const kp = (typeof keyframePriceFor === 'function')
        ? keyframePriceFor() : { card: tier.keyframe_price, pending: false };
      card = kp.card; pending = kp.pending;
      parts.push(T('characters.q8_two_stage', 'Q8 two-stage'));
    } else {
      const proOn = (document.getElementById('extend_steps') || {}).value === '30';
      card = proOn ? tier.extend_price_pro : tier.extend_price_draft;
      parts.push(proOn ? 'Q8 Pro' : T('characters.q8_draft', 'Q8 Draft'));
    }
    if (card && pending) {
      parts.push('pricing…');
    } else if (card) {
      parts.push(`${card.width}×${card.height}`);
      parts.push(card.eta);
    } else {
      parts.push(T('characters.needs_more_memory_than_this', 'needs more memory than this Mac has'));
    }
  } else {
    let cell = null;
    try { cell = ltxCellFor(ltxCurrentQuality(), ltxCurrentLength()); } catch (_) {}
    const q = (document.getElementById('quality') || {}).value || 'standard';
    parts.push((cell && cell.quality_label) || q);
    // A custom duration lights no chip, so the summary says the frames rather
    // than a length that isn't on the axis.
    if (cell && cell.length_label) parts.push(cell.length_label);
    else parts.push(((document.getElementById('frames') || {}).value || '?') + 'f');
    if (q === 'quick') parts.push('10:7');
    else parts.push(((document.getElementById('aspect') || {}).value === 'vertical') ? '9:16' : '16:9');
    // ltxCellEta() already says "· fast draft" when that schedule is armed —
    // which is exactly why the eta comes from it and not from cell.eta: a
    // summary must not advertise the tuned wall clock for a draft render.
    let eta = '';
    try { eta = ltxCellEta(cell); } catch (_) {}
    if (!eta && typeof schedPresetActive === 'function' && schedPresetActive()) eta = T('characters.fast_draft', 'fast draft');
    if (eta) parts.push(eta);
  }
  const seed = String((document.getElementById('seed') || {}).value || '-1').trim();
  if (seed && seed !== '-1') parts.push('seed ' + seed);
  el.textContent = parts.filter(Boolean).join(' · ');
}
function updateFinishSummary() {
  const el = document.getElementById('finishSummary');
  if (!el) return;
  const parts = [];
  if (document.body.dataset.engine === 'h3') {
    const up = (document.getElementById('h3_upscale') || {}).value || 'off';
    // H3-38: bare "720p export" on a Draft cell (640×384, a 1.875× lanczos
    // stretch) reads as "this shipped at 720p detail" — it didn't, the
    // source canvas decided the detail and this pass only fills the frame.
    // Say the upscale explicitly whenever the source is below the 720p
    // long side; a cell that's already there (High · 720p) keeps the plain
    // label because nothing is being stretched.
    let cell = null;
    try { cell = (typeof h3CurrentCell === 'function') ? h3CurrentCell() : null; } catch (_) {}
    const upscaling720 = cell && Math.max(cell.width, cell.height) < 1280;
    const upscaling1080 = cell && Math.max(cell.width, cell.height) < 1920;
    if (up === 'fit_720p') {
      parts.push(upscaling720
        ? `720p export (upscaled from ${cell.width}×${cell.height}, not added detail)`
        : T('characters.720p_export', '720p export'));
    }
    else if (up === 'fit_1080p') {
      parts.push(upscaling1080
        ? `1080p export (upscaled from ${cell.width}×${cell.height}, not added detail)`
        : T('characters.1080p_export', '1080p export'));
    }
    else if (up === 'ltx_x2') parts.push(T('characters.native_upscale_face_fix_after', 'native + Upscale & Face Fix after'));
    else parts.push(T('characters.native_export', 'native export'));
  } else {
    const up = (document.getElementById('upscale') || {}).value || 'off';
    const method = (document.getElementById('upscale_method') || {}).value || 'lanczos';
    const tag = (method === 'pipersr' || method === 'model') ? ' sharp' : '';
    if (up === 'fit_720p') parts.push(T('characters.720p_export', '720p export') + tag);
    else if (globalThis.SHARP_CLEAN_ENABLED && up === 'fit_1080p') parts.push(T('characters.1080p_export', '1080p export') + tag);
    else if (up === 'x2') parts.push(T('characters.2_export', '2× export') + tag);
    else parts.push(T('characters.native_export', 'native export'));
  }
  if ((document.getElementById('open_when_done') || {}).checked) parts.push(T('characters.opens_when_done', 'opens when done'));
  el.textContent = parts.join(' · ');
}
function updateAdvancedSummary() {
  const el = document.getElementById('customizeSummary');
  if (!el) return;
  // H3 renders on the tier's own geometry and ignores every LTX override in
  // this section (make_job neutralises them server-side), so summarising them
  // would describe a render that isn't happening.
  const adv = document.getElementById('customizeDetails');
  if (document.body.dataset.engine === 'h3') {
    // Every row in here is an LTX override that H3 ignores (make_job
    // neutralises them server-side), so on H3 the section opened onto
    // NOTHING — a row that says "Advanced · LTX only" and rewards a click
    // with an empty box is exactly the clutter this redesign is removing.
    // Hidden, not removed: the inputs stay in the form, so the posted
    // FormData is byte-identical on both engines.
    el.textContent = T('characters.ltx_only', 'LTX only');
    if (adv) { adv.open = false; adv.hidden = true; }
    return;
  }
  if (adv) adv.hidden = false;
  const parts = [];
  const q = (document.getElementById('quality') || {}).value || 'standard';
  const w = parseInt((document.getElementById('width') || {}).value || 0, 10);
  const h = parseInt((document.getElementById('height') || {}).value || 0, 10);
  const preset = QUALITY_PRESETS[q] || QUALITY_PRESETS['standard'];
  const vertical = (((document.getElementById('aspect') || {}).value) === 'vertical' && q !== 'quick');
  const isPickerSize = document.getElementById('width')?.dataset?.ltxPickerSize === w + 'x' + h;
  if (!isPickerSize && q !== 'quick' && (w !== (vertical ? preset.h : preset.w) || h !== (vertical ? preset.w : preset.h))) {
    parts.push(w + '×' + h + ' custom');
  }
  const accel = (document.getElementById('accel') || {}).value || 'off';
  if (accel === 'boost' || accel === 'turbo') parts.push(accel);
  const stg = parseFloat((document.getElementById('stgScale') || {}).value || '0');
  if (stg > 0) parts.push('STG ' + stg.toFixed(1));
  const temporal = (document.getElementById('temporal_mode') || {}).value || 'native';
  if (temporal === 'fps12_interp24') parts.push(T('characters.12_24fps_long_clip', '12→24fps long clip'));
  else if (temporal === 'windows') parts.push(T('characters.chained_windows', 'chained windows'));
  if (currentMode === 'i2v'
      && ((document.getElementById('i2vMode') || {}).value === 'i2v_clean_audio')) {
    parts.push(T('characters.external_audio', 'external audio'));
  }
  // Inspire changes what the reference DOES; it lives in the composer, but the
  // sentence is worth carrying where the rest of the deviations are listed.
  if (typeof i2vInspireActive === 'function' && i2vInspireActive() && currentMode === 'i2v') {
    parts.push(T('characters.inspire_new_shot_from_the', 'inspire · new shot from the image'));
  }
  el.textContent = parts.length ? parts.join(' · ') : 'defaults';
}
function setExtendMode(m) {
  // Fast = no-CFG path, fits in 64 GB at 1280×704. Quality = upstream
  // defaults, requires headroom. Both are exposed on the form via hidden
  // inputs; this just flips the values + active pill.
  //
  // VA-12: Draft used to send 12 steps here — 50% slower than the
  // validated default (owner ruling 2026-05-21, mlx_ltx_panel.py's extend
  // branch: "steps cut from 12 -> 8"). The server has defaulted to 8 for a
  // while; this client value was silently overriding it back up to 12 on
  // every Draft render.
  const steps = m === 'quality' ? 30 : 8;
  const cfg   = m === 'quality' ? 3.0 : 1.0;
  document.getElementById('extend_steps').value = String(steps);
  document.getElementById('extend_cfg').value   = String(cfg);
  document.querySelectorAll('#extendModeGroup .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.extendMode === m));
  if (typeof updateDerivedForClampedMode === 'function') updateDerivedForClampedMode('extend');
  if (typeof updateShotSetupSummary === 'function') { try { updateShotSetupSummary(); } catch (e) {} }
}

// VA-12: rewrite the Extend pill subtitles from the server's real,
// clamped-canvas price instead of the hardcoded "12 steps · ~16 min" /
// "30 steps · ~38 min" HTML — and hide Q8 Pro below the tier where it
// pushes the render into swap (the pill's own hint already warned about
// this; now the pill itself doesn't offer it there).
function applyExtendPillPrices() {
  const tier = (typeof BOOT !== 'undefined' && BOOT.tier) || {};
  const group = document.getElementById('extendModeGroup');
  if (!group) return;
  const draftBtn = group.querySelector('[data-extend-mode="fast"]');
  const proBtn = group.querySelector('[data-extend-mode="quality"]');
  const fill = (btn, card, stepsLabel) => {
    if (!btn || !card) return;
    const spec = btn.querySelector('.ql-spec');
    const tierEl = btn.querySelector('.ql-tier');
    if (spec) spec.textContent = `${stepsLabel} · ${card.width}×${card.height} safe`;
    if (tierEl) tierEl.textContent = `${card.pipeline_note} · ${card.eta}`;
  };
  fill(draftBtn, tier.extend_price_draft, T('characters.8_steps', '8 steps'));
  fill(proBtn, tier.extend_price_pro, T('characters.30_steps', '30 steps'));
  // Pro pushes the render past what Comfortable/Compact tiers can hold
  // resident (the hint text already said so) — hide it below "high" rather
  // than let it look like an equally-safe option.
  if (proBtn) {
    const proSafe = tier.key === 'high' || tier.key === 'pro';
    proBtn.hidden = !proSafe;
    if (!proSafe && proBtn.classList.contains('active')) setExtendMode('fast');
  }
}

function updatePromptPlaceholder() {
  const prompt = document.getElementById('prompt');
  if (!prompt) return;
  // Feedback 4 (owner, 22 Nov 2026): a short placeholder; the full advice for this mode sits behind
  // the Prompt "?" (#promptHelp), always ending with how spoken lines go in.
  const h3 = document.body.dataset.engine === 'h3';
  const lines = T('characters.prompt_lines_help', 'Spoken lines go on their own line, with who says it first, like Bizarro: Did you hear that?');
  let short = T('characters.ph_shot', 'Describe the shot: action, camera, sound');
  let help = h3
    ? T('characters.help_shot_h3', 'Write the scene, the camera and the sound. The sound is made with the video.')
    : T('characters.help_shot_ltx', 'Write the scene, the action and the camera, plus any sound. The sound is made with the video.');
  if (currentMode === 'keyframe' && window._kfMode >= 3) {
    short = T('characters.ph_keyframes', 'One action, beat by beat, in order');
    help = T('characters.one_prompt_controls_the_whole', 'One prompt controls the whole {_kfMode}-keyframe shot; the Beat at(s) controls define segment timing. Write one continuous action with the beats described in order, plus audio cues.', {_kfMode: window._kfMode});
  } else if (currentMode === 'keyframe') {
    short = T('characters.ph_start_end', 'What happens from the first picture to the last');
    help = T('characters.describe_the_full_first_to', 'Describe the full first-to-last transition in one prompt. Include motion, camera, mood, and audio cues; the start/end images anchor the visual endpoints.');
  } else if (currentMode === 'i2v') {
    short = T('characters.ph_image', 'How the picture moves, plus sound');
    help = T('characters.describe_how_the_reference_image', 'Describe how the reference image should move. Include dialogue and sound cues — they are generated with the video.');
  } else if (currentMode === 'ingredients') {
    short = T('characters.ph_ingredients', "What's in the sheet: who, what, where");
    help = T('characters.describe_what_s_in_the', "Describe WHAT'S in the reference sheet — each character, prop, and the location. e.g. a friendly cartoon hedgehog with rounded chestnut fur; a green coiled garden hose; the bright interior of a 'Greenfield' garden store. (The Action field above describes the shot itself.)");
  } else if (currentMode === 'v2a') {
    short = T('characters.ph_sound', 'The sound this clip should have');
    help = T('characters.describe_the_sound_this_clip', 'Describe the sound this clip should have — e.g. a busy kitchen, a pan sizzling, a knife on a board, two people murmuring off-screen. The picture stays exactly as it is.');
  } else if (currentMode === 'extend' && h3) {
    short = T('characters.ph_next', 'What happens next');
    help = T('characters.what_happens_next_the_action', 'What happens next — the action, the camera, and the sound. Hailuo H3 carries on from the last 17 frames and their sound.');
  } else if (currentMode === 'control') {
    short = T('characters.ph_control', 'The new subject to paint onto the motion');
    help = T('characters.describe_the_new_subject_scene', "Describe the NEW subject/scene to paint onto the control clip's motion and structure — plus sound cues. e.g. a red origami crane unfolding on a black table · soft paper rustle. The control video drives the composition; this prompt swaps what's in it.");
  }
  prompt.placeholder = short;
  const pop = document.getElementById('promptHelp');
  if (pop) pop.textContent = currentMode === 'v2a' ? help : help + ' ' + lines;
}

// Mode chip click — keyframe has two visible chips backed by one backend
// mode. The click handler chooses the 2- or 3-frame UI after setMode()
// restores the shared keyframe screen.
document.querySelectorAll('#modeGroup .pill-btn').forEach(b => b.onclick = () => {
  // Lip-sync (VA-01) isn't a #genForm mode — it's a jump to the Audio tab's
  // audio-driven form, which submits through its own path
  // (audioStudioGenerate). Keep it out of setMode()'s dispatch entirely.
  if (b.dataset.lipsync) { openLipSyncEntry(); return; }
  // Re-voice is Pro: Free sees what Pro adds, the same as every Pro spot.
  if (b.dataset.mode === 'revoice') { revoiceOpen(); return; }
  setMode(b.dataset.mode);
  if (b.dataset.mode === 'keyframe') {
    const def = b.dataset.kfDefault || '2';
    const fallback = parseInt(document.getElementById('keyframe_count')?.value || '3', 10);
    setKeyframeMode(def === 'multi' ? fallback : parseInt(def, 10));
  }
});
// Remix sub-tool clicks set the REAL backend mode (ingredients/control/restore);
// setMode keeps the parent Remix pill lit + this sub-pill active + the section
// shown. Wired here alongside the #modeGroup handler so both rows behave alike.
document.querySelectorAll('#remixSubGroup .pill-btn').forEach(b => b.onclick = () => {
  // Ingredients needs the 2.3 generation: its IC-LoRA is 2.3-trained and no
  // 2.5 one exists, so on 2.5 the references are silently ignored and the
  // clip costs full two-stage time (owner-reproduced 2026-08-15). Say that
  // instead of letting someone spend 11 GPU-minutes finding out. The server
  // refuses too — this is the polite half.
  if (b.dataset.remix === 'ingredients'
      && (BOOT.ltx || {}).ingredients_available === false) {
    // 2.3 is installed alongside: the chip is the switch. One click pins LTX-2.3
    // (the panel restarts); switching back is the LTX generation row in the
    // engine menu. Default stays 2.5 - nothing changes until this is clicked.
    const g23 = _ltx23Switchable();
    // No typeof guard: engines.js publishes switchLtxGeneration, and an
    // unguarded reference is what lets lint_webapp's no-undef catch it the
    // day it stops being published (the guard hid exactly that).
    if (g23) {
      switchLtxGeneration(g23.id);
      return;
    }
    if (typeof phosToast === 'function') {
      phosToast(T('characters.ingredients_needs_the_ltx_2', 'Ingredients needs the LTX-2.3 generation — its reference ')
        + T('characters.adapter_has_no_2_5', 'adapter has no 2.5 release yet, so on 2.5 your references would ')
        + T('characters.be_ignored_for_reference_guided', 'be ignored. For reference-guided work here, use Image mode with ')
        + T('characters.inspire', 'Inspire.'), { kind: 'danger' });
    }
    return;
  }
  setMode(b.dataset.remix);
});
// The installed, non-active LTX-2.3 generation the server offers, or null. The
// server only lists a generation whose base pack is complete on disk, so a
// non-null answer means a click can actually land on something that renders.
function _ltx23Switchable() {
  // BOOT.engines, NOT globalThis.ENGINES: this runs while characters.js loads
  // and engines.js (which assigns ENGINES from BOOT.engines) loads AFTER it, so
  // ENGINES is still undefined here and the chip would never see 2.3.
  const ltx = (BOOT.engines || []).find(e => e.id === 'ltx');
  const gens = (ltx && ltx.generations) || [];
  return gens.find(g => g.id === 'ltx23' && !g.active) || null;
}
// Paint the Ingredients chip as unavailable on a generation that cannot
// serve it, so the state is visible before the click.
(function _markIngredientsAvailability() {
  const apply = () => {
    if ((BOOT.ltx || {}).ingredients_available !== false) return;
    const chip = document.querySelector('#remixSubGroup [data-remix="ingredients"]');
    if (!chip) return;
    // `.disabled` carries pointer-events:none, which also swallows the click
    // and the tooltip. A chip that can switch to 2.3 must stay clickable, so it
    // gets its own muted-but-live class instead.
    chip.classList.add(_ltx23Switchable() ? 'needs-switch' : 'disabled');
    chip.title = T('characters.needs_ltx_2_3_the', 'Needs LTX-2.3 — the 2.5 reference adapter is not published ')
               + T('characters.yet_use_image_mode_with', 'yet. Use Image mode with Inspire for reference-guided work ')
               + T('characters.on_2_5_or_install', 'on 2.5, or install the 2.3 pack from the Train tab. ')
               + T('characters.the_same_two_routes_the', '(The same two routes the server names if you get here.)');
    if (!_ltx23Switchable()) chip.setAttribute('aria-disabled', 'true');
    const sub = chip.querySelector('.mc-sub');
    if (sub) sub.textContent = T('characters.needs_ltx_2_3', 'needs LTX-2.3');
    if (_ltx23Switchable()) {
      // Switchable: say what the click does, and keep it off the greyed look.
      chip.title = T('characters.ingredients_needs_ltx_2_3', 'Ingredients needs LTX-2.3. Click to switch to LTX-2.3 - the ')
                 + T('characters.panel_restarts_and_you_can', 'panel restarts, and you can switch back to 2.5 from the ')
                 + T('characters.ltx_generation_row_in_the', 'LTX generation row in the engine menu.');
      if (sub) sub.textContent = T('characters.click_to_switch_to_ltx', 'click to switch to LTX-2.3');
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else { apply(); }
})();
document.querySelectorAll('#qualityGroup .pill-btn').forEach(b => b.onclick = () => {
  // Disabled-but-actionable: the High pill becomes a "click to install Q8"
  // CTA when Q8 is missing. Routes to the Models modal so the user lands
  // on the download button with full context (size, current state, etc.).
  if (b.classList.contains('disabled')) {
    if (b.classList.contains('needs-install') && typeof openModelsModal === 'function') {
      openModelsModal();
    }
    return;
  }
  setQuality(b.dataset.quality);
});
document.querySelectorAll('#accelGroup .pill-btn').forEach(b => b.onclick = () => { if (!b.classList.contains('disabled')) setAccel(b.dataset.accel); });
document.querySelectorAll('#temporalGroup .pill-btn').forEach(b => b.onclick = () => { if (!b.classList.contains('disabled')) setTemporalMode(b.dataset.temporal); });
document.querySelectorAll('#upscaleGroup .pill-btn').forEach(b => b.onclick = () => { if (!b.classList.contains('disabled')) setUpscale(b.dataset.upscale); });
document.querySelectorAll('#upscaleMethodGroup .pill-btn').forEach(b => b.onclick = () => { if (!b.classList.contains('disabled')) setUpscaleMethod(b.dataset.method); });
if (globalThis.SHARP_CLEAN_ENABLED) {
  const ug = document.getElementById('upscaleGroup');
  if (ug && !ug.querySelector('[data-upscale="fit_1080p"]')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pill-btn';
    btn.dataset.upscale = 'fit_1080p';
    btn.innerHTML = `<span>${T('characters.1080p_fit', '1080p fit')}</span><span class="sub">${T('characters.scale_to_fill', 'scale to fill')}</span>`;
    btn.onclick = () => { if (!btn.classList.contains('disabled')) setUpscale('fit_1080p'); };
    const x2 = ug.querySelector('[data-upscale="x2"]');
    ug.insertBefore(btn, x2 || null);
    ug.classList.remove('cols-3');
    ug.classList.add('cols-4');
  }
  const sharpSub = document.querySelector('#upscaleMethodGroup [data-method="pipersr"] .sub');
  if (sharpSub) sharpSub.textContent = T('upscaleMethodGroup.lanczos_sharpening_few_seconds', 'Lanczos + sharpening, a few seconds');
  const sharpMore = document.querySelector('#playerMorePop [onclick*="sharpExportActive"]');
  if (sharpMore) sharpMore.title = T('playerMorePop.title.sharpen_this_clip_clean', 'Sharpen and upscale this clip with ffmpeg — a new, crisper file lands next to it');
}
document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.onclick = () => setAspect(b.dataset.aspect));
document.querySelectorAll('#extendModeGroup .pill-btn').forEach(b => b.onclick = () => setExtendMode(b.dataset.extendMode));


// ---- published to the page --------------------------------------------------
// Inline handlers in the markup and the other files resolve these through
// the global scope; everything NOT listed here is private to this module.
Object.assign(globalThis, {
  musicComposeActive, musicInit, updateMusicAvailability, audioModeSet, musicPick, musicFormChanged,
  setA2vEngine, setA2vH3Quality, renderA2vEngineRow, a2vEngineActive,
  musicFormParams, musicGenerate, useTrackInA2V, audioStudioUseAudio, openMusicInstallCard, closeMusicInstallCard,
  musicInstallRender, musicInstallStart, musicInstallStop,
  // Music Studio (cover): the install card's button is generated markup.
  musicCoverInstall, musicCoverSummary, musicCoverInstallCard, musicCfgValue,
  // Music Studio (LoRA): the picker's rows and the install card are generated markup.
  musicLoraPicks, musicLoraRender, musicLoraToggled, musicLoraSummaryText,
  musicLoraInstallCard, musicLoraInstall, musicFetchCard,
  windowPromptsInput,
  // VA-18: _windowsSlotChanged is an inline onclick/oninput target on the
  // generated per-window textareas.
  _windowsSlotChanged,
  audioStudioInit, audioStudioDurationChanged, audioStudioEnhancePrompt, audioStudioGenerate,
  audioConditioningScaleChanged, audioConditioningScaleReset, a2vLoadParams,
  trainRecommendedPreset, trainUpdatePresetButtons, trainUpdatePresetNote, downloadSampleCharacter,
  charactersInit, charactersRenderChips, charactersOpenCompose, charactersBackToGrid,
  charactersHandleAudioUpload, charactersClearAudio, charactersUpdateStrengthDisplay, charactersSyncStrengthControls,
  charactersGenerate, charactersEscapeHtml, charactersEscapeAttr, _restoreCharacterStrengths,
  charactersLoadParams, trainInit, trainApplyRamGate, trainGuidanceDismiss, trainCheckPreflight,
  trainSuggestTrigger, trainClearAll, trainAutoCaption, trainStart,
  trainVoiceRemove, trainVoiceToggleChanged, trainRefreshLoraList, trainRenderVerdictBanner,
  _trainAnnounceReady,
  setQuality, _ltxQualityOffered, _qualityUsesHq, setAccel, setTemporalMode,
  setUpscale, setUpscaleMethod, updateAccelAvailability, updateTemporalAvailability,
  setAspect, updateCustomizeSummary, updatePromptPlaceholder,
  updateShotSetupSummary, updateFinishSummary, updateAdvancedSummary,
  setExtendMode, applyExtendPillPrices,
  // inline-handler targets: generated markup resolves these through the
  // global scope (the v4.9.0 regression, PR #69)
  audioStudioClearAudio, charactersPickChip, trainInstall, trainInstallAll, trainRemoveImage,
  trainUseInVideo,
  // VA-01 / VA-04 / VA-20: openLipSyncEntry is an inline onclick target from
  // both the mode-bar chip's delegate (same file, would work unpublished)
  // and the mux-warning link in index.html (a different module's markup —
  // needs the global). audioStudioRenderLoraNote's own onclick lives in the
  // string it builds, so it needs the global too.
  openLipSyncEntry, audioStudioRenderLoraNote,
  audioStudioPromptCheck, audioStudioPromptApplyFix, audioStudioMouthCheck,
  audioStudioSplitIntoClips, audioStudioSplitCancel,
  // Vocal separation: the checkbox's onchange and the generated Install /
  // Try again buttons resolve through the global scope.
  audioStudioRenderSeparator, audioStudioInstallSeparator, audioStudioRefreshSeparator,
});

// Voices belongs with Characters: one saved sample can follow several actors.
let voicesData = { voices: [], assignments: {} };
let voicesRecorder = null;
let voicesRecorded = null;
let voicesRecordTimer = null;
let voicesRecordingURL = '';
let voicesInvoker = null;
let voicesPoll = null;
let voicesListSignature = '';

// The label a voice wears in every picker: its name once, plus the characters that use it when their
// names differ ("rogan · Joe"). One voice = one entry (the server folds a character's voice into the
// library voice it uses).
function voicesLabel(v) {
  const others = (v.characters || []).filter(n => String(n).trim().toLowerCase() !== String(v.name).trim().toLowerCase());
  return others.length ? `${v.name} · ${others.join(', ')}` : v.name;
}
// Every voice a picker can offer, deduplicated: library voices first, then characters' own trained
// voices. ready=false for a library voice still being cleaned or trained.
function voicesPickList() {
  const library = (voicesData.voices || []).map(v => ({id: v.id, ready: v.training === 'ready',
    label: v.training === 'ready' ? voicesLabel(v) : `${voicesLabel(v)} · ${T('voices.still_training', 'still training')}`}));
  const characters = (voicesData.character_voices || []).map(v => ({id: v.id, ready: true, label: voicesLabel(v), noClip: !v.has_sample}));
  return [...library, ...characters];
}
function voicesOptions(selected = 'inherit', inherit = true, includeCharacterVoices = false) {
  const options = inherit ? `<option value="inherit">${T('voices.dynamic_from_character', 'From the character')}</option>` : '';
  // A new character takes a copy of the voice's clip: a trained voice whose clip is gone cannot be lent (saving refuses it).
  const list = inherit ? voicesPickList() : includeCharacterVoices ? voicesPickList().filter(v => !v.noClip) : (voicesData.voices || []).map(v => ({id: v.id, label: voicesLabel(v), ready: true}));
  return options + `<option value="${inherit ? 'default' : ''}"${selected === '' || selected === 'default' ? ' selected' : ''}>${inherit ? T('voices.model_voice', 'The model’s own voice') : T('voices.none', 'No saved voice')}</option>` + list.map(v =>
    `<option value="${charactersEscapeAttr(v.id)}"${v.id === selected ? ' selected' : ''}>${charactersEscapeHtml(v.label)}</option>`).join('');
}

// Where a saved voice is right now, in creator words, plus its progress and its way out of a failure.
function voicesState(v) {
  const p = v.progress || {};
  if (v.busy && v.waiting) return {cls: 'wait', text: T('voices.state_waiting', 'Waiting its turn in the queue')};
  if (v.busy === 'voice_train' || (v.busy && v.training === 'training')) {
    const total = Number(p.total) || 0, step = Number(p.step) || 0;
    const left = Number(p.eta_s) > 0 ? ' · ' + T('voices.min_left', 'about {n} min left', {n: Math.max(1, Math.round(p.eta_s / 60))}) : '';
    return {cls: 'busy', text: total ? T('voices.state_training_steps', 'Training · step {step} of {total}', {step, total}) + left
      : T('voices.state_training', 'Training…'), step, total};
  }
  if (v.busy) return {cls: 'busy', text: T('voices.state_cleaning', 'Cleaning the clip…')};
  if (v.training === 'ready') return {cls: 'ready', text: T('voices.trained', 'Ready')};
  if (v.error || v.training === 'failed' || v.cleaning === 'failed') return {cls: 'failed', text: T('voices.state_failed', 'Did not finish'), retry: true};
  return {cls: 'idle', text: T('voices.state_untrained', 'Not trained yet'), retry: true};
}

async function voicesRefresh() {
  const response = await fetch('/voices');
  if (!response.ok) throw new Error(T('voices.load_failed', 'Could not load voices'));
  voicesData = await response.json();
  for (const id of ['renderVoice', 'osVoice']) {
    const picker = document.getElementById(id);
    if (picker) { const selected = picker.value; picker.innerHTML = voicesOptions(selected); picker.value = selected || 'inherit'; }
  }
  if (typeof voicesSyncRenderField === 'function') voicesSyncRenderField();
  const list = document.getElementById('voicesList');
  const signature = JSON.stringify([voicesData.voices, voicesData.character_voices, voicesData.assignments]);
  if (!list || signature === voicesListSignature) return;
  voicesListSignature = signature;
  // A newly available or inherited voice changes the job without editing the form.
  if (typeof refreshLtxPickerSizes === 'function') refreshLtxPickerSizes({force: true});
  list.innerHTML = voicesData.voices.length ? voicesData.voices.map(v => {
    const st = voicesState(v);
    const id = charactersEscapeAttr(v.id);
    const used = (v.characters || []).length
      ? ' · ' + T('voices.used_by', 'Used by {names}', {names: v.characters.map(charactersEscapeHtml).join(', ')}) : '';
    return `<div class="voice-card voice-${st.cls}">
    <div class="voice-card-head"><strong>${charactersEscapeHtml(v.name)}</strong>
      <span class="voice-state voice-state-${st.cls}">${charactersEscapeHtml(st.text)}</span></div>
    <div class="voice-card-meta">${T('voices.sample_seconds', '{n} s sample', {n: Math.round(v.seconds)})}${used}</div>
    ${voicesSpeakerRow(v)}
    ${st.total ? `<progress value="${st.step}" max="${st.total}"></progress>` : st.cls === 'busy' ? '<progress></progress>' : ''}
    ${st.cls === 'failed' && v.error ? `<p class="voice-error">${charactersEscapeHtml(v.error)}</p>` : ''}
    <div class="voice-card-actions">
      <audio controls preload="none" src="/voices/${encodeURIComponent(v.id)}/sample"></audio>
      ${st.retry ? `<button type="button" class="ghost-btn small" onclick="voicesTrain('${id}')">${st.cls === 'failed' ? T('voices.try_again', 'Try again') : T('voices.train', 'Train this voice')}</button>` : ''}
      ${v.busy ? '' : `<button type="button" class="ghost-btn small voice-remove" onclick="voicesRemove('${id}', this)">${T('voices.remove', 'Remove')}</button>`}
    </div>
  </div>`;
  }).join('') : `<p class="voices-empty">${T('voices.empty_library_dl', 'No saved voices yet. Add one below: 10 to 60 seconds of someone talking is enough. Phosphene cleans it and learns the voice on its own. The first voice also downloads about 29 GB of model files.')}</p>`;
  const fromChars = document.getElementById('voicesFromCharacters');
  if (fromChars) {
    const names = (voicesData.character_voices || []).map(v => v.name);
    fromChars.hidden = !names.length;
    fromChars.textContent = names.length ? T('voices.from_characters', 'Also ready, from your trained characters: {names}.', {names: names.join(', ')}) : '';
  }
}

function voicesInit() {
  voicesRefresh().catch(() => {});
  const modal = document.getElementById('voicesModal');
  modal?.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); voicesClose(); }
    if (e.key !== 'Tab') return;
    const items = Array.from(modal.querySelectorAll('button:not(:disabled), input, audio[controls]')).filter(el => el.getClientRects().length);
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  });
  modal?.addEventListener('play', e => {
    for (const audio of modal.querySelectorAll('audio')) if (audio !== e.target) audio.pause();
  }, true);
  // Both drop areas light up while a file is dragged over them.
  for (const id of ['voiceDrop', 'revoiceDrop']) {
    const zone = document.getElementById(id);
    zone?.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('is-over'); });
    zone?.addEventListener('dragleave', () => zone.classList.remove('is-over'));
    zone?.addEventListener('drop', () => zone.classList.remove('is-over'));
  }
  document.getElementById('revoiceDrop')?.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) revoiceUpload(file);
  });
  const drop = document.getElementById('voiceDrop');
  drop?.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    voicesRecorded = file;
    voicesShowFile(file.name);
  });
  document.getElementById('voiceFile')?.addEventListener('change', e => {
    voicesRecorded = null;
    voicesShowFile(e.target.files[0]?.name || '');
  });
}
// The drop area names the file it holds, so it is clear something was picked.
function voicesShowFile(name) {
  const main = document.getElementById('voiceDropMain');
  const drop = document.getElementById('voiceDrop');
  if (!main || !drop) return;
  drop.classList.toggle('has-file', !!name);
  main.textContent = name ? T('voices.file_chosen', 'Chosen: {name}', {name}) : T('voices.dynamic_drop_main', 'Drop an audio or video file here, or click to choose one');
  const nameInput = document.getElementById('voiceName');
  if (name && nameInput && !nameInput.value.trim()) nameInput.value = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 100);
}

async function voicesOpen() {
  voicesInvoker = document.activeElement;
  document.getElementById('voicesModal').hidden = false;
  clearInterval(voicesPoll);
  voicesPoll = setInterval(() => voicesRefresh().catch(() => {}), 5000);
  voicesListSignature = '';
  try { await voicesRefresh(); } catch (e) { document.getElementById('voiceMessage').textContent = e.message; }
  document.getElementById('voiceName').focus();
}

function voicesClose() {
  clearInterval(voicesPoll);
  if (voicesRecorder?.state === 'recording') voicesRecorder.stop();
  document.querySelectorAll('#voicesModal audio').forEach(audio => audio.pause());
  document.getElementById('voicesModal').hidden = true;
  voicesInvoker?.focus();
}

function _voicesPickRecordingMime() {
  if (typeof window.MediaRecorder !== 'function') return '';
  if (typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    try { if (window.MediaRecorder.isTypeSupported(mime)) return mime; } catch (_) {}
  }
  return '';
}

function _voicesRecordingFilename(mimeType) {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'recording.m4a';
  if (m.includes('ogg')) return 'recording.ogg';
  if (m.includes('wav')) return 'recording.wav';
  return 'recording.webm';
}

async function voicesRecord() {
  if (voicesRecorder?.state === 'recording') { voicesRecorder.stop(); return; }
  const message = document.getElementById('voiceMessage');
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    message.textContent = distText(
      T('voices.mic_unavailable_pinokio', 'Microphone recording is not available in this browser window. Choose an audio file instead.'),
      T('voices.mic_unavailable_app', 'Microphone recording requires an updated Phosphene Mac app. Check for Updates or choose an audio file instead.')
    );
    return;
  }
  if (typeof window.MediaRecorder !== 'function') {
    message.textContent = T('voices.recorder_unavailable', 'In-app audio recording is not supported here. Choose an audio file instead.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio: true});
    if (document.getElementById('voicesModal').hidden) { stream.getTracks().forEach(track => track.stop()); return; }
    const preferredMime = _voicesPickRecordingMime();
    const recorder = preferredMime
      ? new window.MediaRecorder(stream, {mimeType: preferredMime})
      : new window.MediaRecorder(stream);
    voicesRecorder = recorder;
    const chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      clearTimeout(voicesRecordTimer);
      stream.getTracks().forEach(track => track.stop());
      const actualMime = recorder.mimeType || preferredMime || (chunks[0] && chunks[0].type) || 'audio/mp4';
      const filename = _voicesRecordingFilename(actualMime);
      voicesRecorded = new File(chunks, filename, {type: actualMime});
      if (voicesRecordingURL) URL.revokeObjectURL(voicesRecordingURL);
      voicesRecordingURL = URL.createObjectURL(voicesRecorded);
      const preview = document.getElementById('voiceRecording');
      preview.src = voicesRecordingURL; preview.hidden = false;
      document.getElementById('voiceRecord').textContent = T('voices.dynamic_record_mic', 'Record with the microphone');
      voicesShowFile('');
      message.textContent = T('voices.recorded', 'Recording ready. Play it, then save your voice.');
    };
    recorder.start();
    voicesRecordTimer = setTimeout(() => recorder.state === 'recording' && recorder.stop(), 60000);
    document.getElementById('voiceRecord').textContent = T('voices.stop', 'Stop recording');
    message.textContent = T('voices.recording', 'Recording… Speak for 10–60 seconds.');
  } catch (e) {
    stream?.getTracks().forEach(track => track.stop());
    const name = e && e.name ? String(e.name) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      message.textContent = T('voices.mic_denied', 'Microphone access was denied. Allow Phosphene in System Settings → Privacy & Security → Microphone, or choose an audio file.');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      message.textContent = T('voices.mic_not_found', 'No microphone was found. Connect a microphone or choose an audio file.');
    } else {
      message.textContent = (e && e.message) ? e.message : String(e || T('voices.mic_denied', 'Microphone access was denied. Allow Phosphene in System Settings → Privacy & Security → Microphone, or choose an audio file.'));
    }
  }
}

async function voicesUpload() {
  const message = document.getElementById('voiceMessage');
  const form = document.getElementById('voiceAddForm');
  const file = voicesRecorded || document.getElementById('voiceFile').files[0];
  if (!file) { message.textContent = T('voices.choose', 'Choose or record a clip first.'); return; }
  if (!document.getElementById('voiceName').value.trim()) { message.textContent = T('voices.name_first', 'Give the voice a name first.'); document.getElementById('voiceName').focus(); return; }
  const data = new FormData(); data.append('name', document.getElementById('voiceName').value); data.append('file', file);
  const button = form.querySelector('[type=submit]'); button.disabled = true;
  message.textContent = T('voices.saving', 'Saving voice…');
  try {
    const response = await fetch('/voices/upload', {method: 'POST', body: data});
    const result = await response.json(); if (!response.ok) throw new Error(result.error);
    voicesRecorded = null; form.reset(); voicesShowFile(''); document.getElementById('voiceRecording').hidden = true;
    await voicesRefresh(); message.textContent = T('voices.saved_learning_any', 'Saved. Phosphene is learning this voice now, in the queue. It takes several minutes; you can close this window.');
  } catch (e) { message.textContent = e.message; }
  finally { button.disabled = false; }
}

// The saved voice this character speaks with, or '' when none is assigned.
function voicesAssigned(characterId) { return (voicesData.assignments || {})[characterId] || ''; }

function voicesCharacterField(characterId) {
  const selected = voicesData.assignments[characterId] || '';
  return `<label class="cm-voice-field">${T('voices.dynamic_voice', 'Voice')}<select data-voice-character="${charactersEscapeAttr(characterId)}" onchange="voicesAssign(this)">${voicesOptions(selected, false)}</select></label>`;
}

async function voicesAssign(select) {
  select.disabled = true;
  try {
    const response = await fetch('/voices/assign', {method: 'POST', body: new URLSearchParams({character_id: select.dataset.voiceCharacter, voice_id: select.value})});
    const data = await response.json(); if (!response.ok) throw new Error(data.error);
    voicesData.assignments[select.dataset.voiceCharacter] = select.value;
    if (typeof refreshLtxPickerSizes === 'function') refreshLtxPickerSizes({force: true});
  } catch (e) { select.value = voicesData.assignments[select.dataset.voiceCharacter] || ''; alert(e.message); }
  finally { select.disabled = false; }
}

async function voicesRemove(id, button) {
  const v = (voicesData.voices || []).find(x => x.id === id);
  if (!v || !confirm(T('voices.remove_confirm', 'Remove the voice “{name}”? Characters using it go back to no saved voice.', {name: v.name}))) return;
  button.disabled = true;
  const message = document.getElementById('voiceMessage');
  try {
    const response = await fetch('/voices/delete', {method: 'POST', body: new URLSearchParams({voice_id: id})});
    const data = await response.json(); if (!response.ok) throw new Error(data.error);
    message.textContent = T('voices.removed', 'Removed “{name}”.', {name: v.name});
    await voicesRefresh();
  } catch (e) { message.textContent = e.message; button.disabled = false; }
}

Object.assign(globalThis, {voicesInit, voicesOpen, voicesClose, voicesRecord, voicesUpload, voicesRefresh, voicesCharacterField, voicesAssign, voicesAssigned, voicesPickList, voicesRemove});

async function voicesTrain(id) {
  const message = document.getElementById('voiceMessage');
  try {
    const response = await fetch('/voices/train', {method: 'POST', body: new URLSearchParams({voice_id: id})});
    const data = await response.json();
    message.textContent = response.ok ? T('voices.queued', 'Training added to the queue.') : data.error;
    if (response.ok) await voicesRefresh();
  } catch (e) { message.textContent = e.message; }
}
Object.assign(globalThis, {voicesTrain});

// Who is speaking. Re-voice shows this person in every take of the voice: LTX makes the
// voice from the person it draws, so a voice described as a man stays a man's voice.
function voicesSpeakerRow(v) {
  if (!v.speaker && !v.speaker_auto) return '';
  const id = charactersEscapeAttr(v.id);
  return `<div class="voice-speaker" data-voice-speaker="${id}">
      <span class="voice-speaker-label">${T('voices.speaker_label', 'Who is speaking')}</span>
      <span class="voice-speaker-text">${charactersEscapeHtml(v.speaker || v.speaker_auto)}</span>
      <button type="button" class="ghost-btn small" onclick="voicesEditSpeaker('${id}')">${T('voices.speaker_edit', 'Change')}</button>
    </div>`;
}

function voicesEditSpeaker(id) {
  const v = (voicesData.voices || []).find(item => item.id === id);
  const row = document.querySelector(`[data-voice-speaker="${CSS.escape(id)}"]`);
  if (!v || !row) return;
  row.classList.add('is-editing');
  row.innerHTML = `<label class="voice-speaker-label" for="voiceSpeakerInput">${T('voices.speaker_label', 'Who is speaking')}</label>
    <input id="voiceSpeakerInput" type="text" maxlength="120" value="${charactersEscapeAttr(v.speaker || v.speaker_auto || '')}"
      placeholder="${charactersEscapeAttr(T('voices.speaker_example', 'a man in his fifties with a deep, slightly raspy voice'))}">
    <p class="voice-speaker-hint">${T('voices.speaker_hint', 'Re-voice shows this person in every take, so the voice stays the one you describe.')}</p>
    <div class="voice-card-actions">
      <button type="button" class="ghost-btn small" onclick="voicesSaveSpeaker('${charactersEscapeAttr(id)}', false)">${T('voices.speaker_save', 'Save')}</button>
      ${v.speaker ? `<button type="button" class="ghost-btn small" onclick="voicesSaveSpeaker('${charactersEscapeAttr(id)}', true)">${T('voices.speaker_auto', 'Use the description made from the sample')}</button>` : ''}
    </div>`;
  const input = row.querySelector('input');
  input.focus(); input.select();
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); voicesSaveSpeaker(id, false); } });
}

async function voicesSaveSpeaker(id, automatic) {
  const message = document.getElementById('voiceMessage');
  const input = document.getElementById('voiceSpeakerInput');
  try {
    const response = await fetch('/voices/speaker', {method: 'POST',
      body: new URLSearchParams({voice_id: id, speaker: automatic ? '' : (input?.value || '')})});
    const data = await response.json();
    if (!response.ok) { message.textContent = data.error; return; }
    message.textContent = T('voices.speaker_saved', 'Saved. New Re-voice takes show this person.');
    voicesListSignature = '';
    await voicesRefresh();
  } catch (e) { message.textContent = e.message; }
}
Object.assign(globalThis, {voicesEditSpeaker, voicesSaveSpeaker});

function voicesJobLabel(mode) {
  if (mode === 'voice_prepare') return T('voices.cleaning_job', 'Cleaning voice');
  if (mode === 'voice_train') return T('voices.training_job', 'Training voice');
  if (mode === 'revoice_detect') return T('voices.revoice_find_job', 'Re-voice · finding the lines');
  if (mode === 'revoice') return T('voices.revoice_job', 'Re-voice');
  if (mode === 'grade_export') return T('grade.job', 'Grade export');
  return '';
}
Object.assign(globalThis, {voicesJobLabel});

function voicesLookup(choice, charId) {
  const c = String(choice || 'inherit').trim();
  if (!c || c === 'default') return null;
  let targetId = c;
  if (c === 'inherit') {
    const cid = String(charId || '').trim();
    if (!cid) return null;
    const assigned = (voicesData.assignments || {})[cid];
    if (assigned) targetId = assigned;
    else targetId = 'character:' + cid;
  }
  const lib = (voicesData.voices || []).find(v => v.id === targetId);
  if (lib) {
    return {
      id: lib.id,
      name: lib.name || lib.id,
      ready: lib.training === 'ready',
      hasSample: Number(lib.seconds || 0) > 0 && lib.cleaning !== 'failed',
      isCharacterAdapter: false,
    };
  }
  const cv = (voicesData.character_voices || []).find(v => v.id === targetId);
  if (cv) {
    return {
      id: cv.id,
      name: cv.name || cv.id,
      ready: true,
      hasSample: !!cv.has_sample,
      isCharacterAdapter: true,
    };
  }
  return null;
}

// The Voice picker of a new render (and One Shot) shows once there is something to pick, or when a
// replayed render carries a voice choice.
function voicesSyncRenderField() {
  const any = voicesPickList().length > 0;
  const pxChars = (typeof globalThis.picturesPickedChars === 'function') ? globalThis.picturesPickedChars() : [];
  const manualIds = (typeof globalThis.selectedManualCharacterIds === 'function')
    ? globalThis.selectedManualCharacterIds()
    : (document.getElementById('characterIdInput')?.value ? [document.getElementById('characterIdInput').value] : []);
  const allChars = Array.isArray(globalThis._manualCharacters) ? globalThis._manualCharacters : [];
  const activeChars = pxChars.length
    ? pxChars
    : manualIds.map(id => allChars.find(c => c && c.id === id)).filter(Boolean);
  const voicedChars = activeChars.filter(c => c && c.has_voice);
  const flexOn = typeof globalThis.h3FlexPickedAny === 'function' && globalThis.h3FlexPickedAny();
  const character = activeChars.length > 0
    || (typeof currentMode !== 'undefined' && currentMode === 'character');
  for (const [field, picker] of [['renderVoiceField', 'renderVoice'], ['osVoiceField', 'osVoice']]) {
    const el = document.getElementById(field);
    const select = document.getElementById(picker);
    const value = select?.value || 'inherit';
    if (el) el.hidden = !any && !(picker === 'renderVoice' && voicedChars.length) && value === 'inherit';
    if (!select) continue;
    const osChar = picker === 'osVoice' && typeof globalThis.osCharacterId === 'function' ? globalThis.osCharacterId() : '';
    // Feedback 4: "From the character" only reads true once a character is actually picked.
    const withCharacter = picker === 'osVoice' ? !!osChar : activeChars.length > 0;
    // One Shot (feedback 4): with a character picked, its voice simply comes along; the row only
    // shows when this shot uses another voice (set from the character's mark).
    if (picker === 'osVoice' && el) el.hidden = !any || (!!osChar && value === 'inherit');
    const inherit = select.querySelector('option[value="inherit"]');
    const model = select.querySelector('option[value="default"]');
    if (inherit) {
      if (picker === 'renderVoice' && voicedChars.length === 1) {
        inherit.textContent = T('voices.char_one_voice', '{name} (from character)', {name: voicedChars[0].name || voicedChars[0].id});
      } else if (picker === 'renderVoice' && voicedChars.length > 1) {
        inherit.textContent = T('voices.char_many_voices', '{names} (from characters)', {names: voicedChars.map(c => c.name || c.id).join(' & ')});
      } else {
        inherit.textContent = withCharacter ? T('voices.dynamic_from_character', 'From the character') : T('voices.model_voice_short', "The model's voice");
      }
    }
    if (model) model.hidden = !withCharacter && value !== 'default';
    if (picker === 'renderVoice') {
      const voiceActive = value !== 'default' && (value !== 'inherit' || voicedChars.length > 0);
      const methodRow = document.getElementById('renderVoiceMethodRow');
      const hintEl = document.getElementById('renderVoiceHint');
      if (methodRow) methodRow.hidden = !voiceActive || voicedChars.length > 1 || flexOn;
      // Feedback 3: the how-to is a "?" next to the row, never a paragraph under it.
      const hintDot = document.getElementById('renderVoiceHintDot');
      const hintOff = !voiceActive || (document.body.classList.contains('px-on') && voicedChars.length > 0);
      if (hintDot) hintDot.hidden = hintOff;
      if (hintEl && hintOff) hintEl.hidden = true;
      // Voices belong to characters (owner, 22 Nov 2026, feedback 4): with a character picked there is
      // no voice picker here. Each chip carries its voice (voiceMarkHtml); the field only shows a
      // one-line "this shot speaks in X" when a chip's menu (or a replayed job) set another voice.
      if (el) {
        const withChars = activeChars.length > 0;
        el.classList.toggle('is-auto', withChars);
        const line = document.getElementById('renderVoiceShotLine');
        const shotVoice = withChars && value !== 'inherit';
        if (line) {
          line.hidden = !shotVoice;
          const txt = document.getElementById('renderVoiceShotText');
          if (txt && shotVoice) {
            txt.textContent = value === 'default'
              ? T('voices.shot_model_voice', "This shot: the model's own voice")
              : (activeChars.length > 1
                ? T('voices.shot_voice_rest', 'Lines without their own voice speak in {name}', {name: (voicesLookup(value) || {}).name || value})
                : T('voices.shot_voice', 'This shot speaks in {name}', {name: (voicesLookup(value) || {}).name || value}));
          }
        }
        if (withChars && !shotVoice) el.hidden = true;
      }
      if (voicedChars.length > 1 || flexOn) {
        const mp = document.getElementById('renderVoiceMethod');
        if (mp && mp.value === 'h3_reference') mp.value = 'voice_pass';
      }
    }
  }
}
function voicesShotReset() {
  const select = document.getElementById('renderVoice');
  if (select) select.value = 'inherit';
  voicesSyncRenderField();
  if (typeof refreshLtxPickerSizes === 'function') refreshLtxPickerSizes();
}

// ---- A character's voice, on its own chip (feedback 4) ----------------------------------------
// The mark every character chip carries once picked: a mic when the character has a voice, a small
// "no voice yet" mark when it does not. Both open one small menu (charVoiceMenuOpen).
function voiceAssignedName(c) {
  const id = (voicesData.assignments || {})[c.id];
  const v = id ? voicesLookup(id) : null;
  if (v) return v.name;
  const own = (voicesData.character_voices || []).find(x => x.id === 'character:' + c.id);
  return own ? (own.name || c.name || c.id) : '';
}
function voiceMarkHtml(c, active, target) {
  if (!c) return '';
  const tgt = target ? ` data-cv-target="${charactersEscapeAttr(target)}"` : '';
  const name = c.name || c.id;
  const id = charactersEscapeAttr(c.id);
  if (c.has_voice) {
    const vn = voiceAssignedName(c);
    const tip = vn ? T('voices.mark_speaks_in', '{name} speaks in {voice} · click for this shot\'s voice', {name, voice: vn})
      : T('voices.mark_own_voice', '{name} speaks in their own voice · click for this shot\'s voice', {name});
    return active
      ? `<span class="cv-mark is-voiced" data-cv-char="${id}"${tgt} role="button" tabindex="0" title="${charactersEscapeAttr(tip)}" aria-label="${charactersEscapeAttr(tip)}"><span class="pi" data-icon="voice" aria-hidden="true"></span></span>`
      : `<span class="cv-mark is-voiced is-quiet" title="${charactersEscapeAttr(tip)}"><span class="pi" data-icon="voice" aria-hidden="true"></span></span>`;
  }
  if (!active) return '';
  const tip = T('voices.mark_no_voice', 'No voice yet: the model voices {name}. Click to add a voice.', {name});
  return `<span class="cv-mark is-none" data-cv-char="${id}"${tgt} role="button" tabindex="0" title="${charactersEscapeAttr(tip)}" aria-label="${charactersEscapeAttr(tip)}"><span class="pi" data-icon="novoice" aria-hidden="true"></span></span>`;
}
function _cvChar(id) {
  return (Array.isArray(globalThis._manualCharacters) ? globalThis._manualCharacters : []).find(c => c && c.id === id) || null;
}
function charVoiceMenuClose() {
  const menu = document.getElementById('charVoiceMenu');
  if (menu) { menu.hidden = true; menu.innerHTML = ''; delete menu.dataset.char; }
}
function charVoiceMenuOpen(id, anchor) {
  const menu = document.getElementById('charVoiceMenu');
  const c = _cvChar(id) || (anchor && anchor.dataset.cvTarget === 'osVoice' ? { id, name: (anchor.closest('[data-os-character]')?.textContent || id).trim(), has_voice: anchor.classList.contains('is-voiced') } : null);
  const target = (anchor && anchor.dataset.cvTarget) || 'renderVoice';
  if (!menu || !c) return;
  if (!menu.hidden && menu.dataset.char === id) { charVoiceMenuClose(); return; }
  const name = c.name || c.id;
  const esc = charactersEscapeHtml, attr = charactersEscapeAttr;
  const item = (act, val, label, on) => `<button type="button" class="cvm-item${on ? ' is-on' : ''}" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}" data-cvm="${act}" data-cvm-val="${attr(val)}">${esc(label)}</button>`;
  const rows = [];
  // This shot's voice, for every character (Codex r4-1 #2/#3): their own (or the model's, when they
  // have none), any saved voice, or the model's own. A Load Params that carried a voice for a
  // character without one stays visible and changeable here.
  const shot = document.getElementById(target)?.value || 'inherit';
  const own = c.has_voice ? voiceAssignedName(c) : '';
  rows.push(`<div class="cvm-head">${esc(c.has_voice ? T('voices.menu_shot_head', "This shot's voice") : T('voices.menu_add_head', '{name} has no voice yet', {name}))}</div>`);
  rows.push(item('shot', 'inherit', c.has_voice
    ? (own ? T('voices.menu_own_named', 'Their own ({voice})', {voice: own}) : T('voices.menu_own', 'Their own voice'))
    : T('voices.menu_model', 'Let the model voice them'), shot === 'inherit'));
  for (const v of voicesPickList()) {
    // Still-training voices stay offered, as in the old picker: H3 References needs only the sample.
    if (own && v.label === own) continue;
    rows.push(item('shot', v.id, c.has_voice ? v.label : T('voices.menu_this_shot', '{voice}, this shot', {voice: v.label}), shot === v.id));
  }
  if (c.has_voice || shot === 'default') rows.push(item('shot', 'default', T('voices.model_voice', 'The model’s own voice'), shot === 'default'));
  const method = document.getElementById('renderVoiceMethod');
  const methodRow = document.getElementById('renderVoiceMethodRow');
  if (target === 'renderVoice' && method && methodRow && !methodRow.hidden && currentEngine() === 'h3') {
    rows.push(`<div class="cvm-head">${esc(T('voices.menu_how_head', 'How the voice goes in'))}</div>`);
    for (const o of method.options) rows.push(item('method', o.value, o.textContent, method.value === o.value));
  }
  if (!c.has_voice) {
    const lib = (voicesData.voices || []).filter(v => v.training === 'ready');
    if (lib.length) rows.push(`<div class="cvm-head">${esc(T('voices.menu_keep_head', 'Give them a voice for good'))}</div>`);
    for (const v of lib) rows.push(item('assign', v.id, T('voices.menu_use', 'Give them {voice}', {voice: voicesLabel(v)}), false));
  }
  rows.push(`<div class="cvm-sep"></div>`);
  rows.push(`<button type="button" class="cvm-item cvm-lib" data-cvm="library" data-cvm-val="">${esc(c.has_voice ? T('voices.menu_library', 'Your voices…') : T('voices.menu_new', 'Add a new voice…'))}</button>`);
  menu.innerHTML = rows.join('');
  menu.dataset.char = id;
  menu.dataset.target = target;
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
  const below = r.bottom + 6;
  let top = below + h > window.innerHeight - 8 ? r.top - h - 6 : below;
  top = Math.max(8, Math.min(top, window.innerHeight - h - 8));   // a long library scrolls inside (CSS max-height)
  menu.style.top = top + 'px';
  menu.querySelector('.cvm-item')?.focus();
}
async function _cvmPick(btn) {
  const menu = document.getElementById('charVoiceMenu');
  const id = menu?.dataset.char;
  const act = btn.dataset.cvm, val = btn.dataset.cvmVal;
  if (act === 'shot') {
    const sel = document.getElementById(menu?.dataset.target || 'renderVoice');
    if (sel) { if (![...sel.options].some(o => o.value === val)) sel.innerHTML = voicesOptions(val); sel.value = val; }
    voicesSyncRenderField();
    if (typeof refreshLtxPickerSizes === 'function') refreshLtxPickerSizes();
  } else if (act === 'method') {
    const m = document.getElementById('renderVoiceMethod');
    if (m) { m.value = val; m.dispatchEvent(new Event('change', {bubbles: true})); }
    voicesSyncRenderField();
  } else if (act === 'assign' && id) {
    try {
      const response = await fetch('/voices/assign', {method: 'POST', body: new URLSearchParams({character_id: id, voice_id: val})});
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      voicesData.assignments[id] = val;
      if (typeof refreshManualCharacters === 'function') await refreshManualCharacters();
      await voicesRefresh();
    } catch (e) { if (typeof phosToast === 'function') phosToast(e.message, { kind: 'danger' }); else alert(e.message); }
  } else if (act === 'library') {
    charVoiceMenuClose();
    voicesOpen();
    return;
  }
  charVoiceMenuClose();
}
// Capture phase: the mark sits inside the chip's own button, so it must answer before the chip's
// click (which would pick or unpick the character).
document.addEventListener('click', e => {
  const mark = e.target.closest && e.target.closest('[data-cv-char]');
  if (mark) { e.preventDefault(); e.stopPropagation(); charVoiceMenuOpen(mark.dataset.cvChar, mark); return; }
  const pick = e.target.closest && e.target.closest('#charVoiceMenu [data-cvm]');
  if (pick) { e.preventDefault(); _cvmPick(pick); return; }
  if (!(e.target.closest && e.target.closest('#charVoiceMenu'))) charVoiceMenuClose();
}, true);
document.addEventListener('keydown', e => {
  const mark = e.target.closest && e.target.closest('[data-cv-char]');
  if (mark && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); charVoiceMenuOpen(mark.dataset.cvChar, mark); return; }
  if (e.key === 'Escape' && !document.getElementById('charVoiceMenu')?.hidden) { e.stopPropagation(); charVoiceMenuClose(); }
}, true);
Object.assign(globalThis, {voicesSyncRenderField, voicesLookup, voicesShotReset, voiceMarkHtml, charVoiceMenuOpen, charVoiceMenuClose});

let newCharacterInvoker = null;
async function newCharacterOpen() {
  newCharacterInvoker = document.activeElement;
  closeCharactersManageModal();
  const modal = document.getElementById('newCharacterModal');
  modal.hidden = false;
  document.getElementById('newCharacterMessage').textContent = '';
  try {
    await voicesRefresh();
    document.getElementById('newCharacterVoice').innerHTML = voicesOptions('', false, true);
  } catch (e) { document.getElementById('newCharacterMessage').textContent = e.message; }
  document.getElementById('newCharacterName').focus();
}
function newCharacterClose() {
  document.getElementById('newCharacterModal').hidden = true;
  newCharacterInvoker?.focus();
}
async function newCharacterSave() {
  const form = document.getElementById('newCharacterForm');
  const message = document.getElementById('newCharacterMessage');
  const files = Array.from(document.getElementById('newCharacterPictures').files);
  if (files.length > 3) { message.textContent = T('characters.new_max', 'Choose up to three pictures.'); return; }
  const name = document.getElementById('newCharacterName').value.trim();
  const clip = document.getElementById('newCharacterClip').files[0];
  let voice = document.getElementById('newCharacterVoice').value;
  const buttons = form.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  message.textContent = T('characters.new_saving', 'Saving character…');
  try {
    if (clip) {
      const upload = new FormData(); upload.append('name', name); upload.append('file', clip);
      const response = await fetch('/voices/upload', {method: 'POST', body: upload});
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      voice = data.voice.id;
      // If saving pictures fails, retry uses this saved voice without
      // importing the same clip and scheduling training a second time.
      await voicesRefresh();
      document.getElementById('newCharacterVoice').innerHTML = voicesOptions(voice, false, true);
      document.getElementById('newCharacterClip').value = '';
    }
    const body = new FormData(); body.append('name', name); body.append('voice_id', voice);
    body.append('picture_count', String(files.length));
    files.forEach((file, i) => body.append('picture' + i, file));
    const response = await fetch('/characters/create', {method: 'POST', body});
    const data = await response.json(); if (!response.ok) throw new Error(data.error);
    await refreshManualCharacters();
    if (globalThis.IS2 && globalThis.IS2.active) {
      if (typeof is2RefreshLibrary === 'function') await is2RefreshLibrary();
    } else {
      setMode('character'); applyCharacterSelection(data.character.id);
    }
    const train = document.getElementById('newCharacterTrain').checked;
    form.reset(); newCharacterClose();
    if (train) {
      workflowSwitch('train');
      document.getElementById('trainTrigger').value = data.character.id;
      document.getElementById('trainTriggerExample').textContent = data.character.id;
      if (files.length) await trainUploadFiles(files);
    }
  } catch (e) { message.textContent = e.message; }
  finally { buttons.forEach(b => { b.disabled = false; }); }
}
Object.assign(globalThis, {newCharacterOpen, newCharacterClose, newCharacterSave});

let characterReferenceSnapshot = null;
function characterSyncReferences() {
  _renderCharsAppliedNote();
  // On Hailuo H3 the Pictures area owns the picture fields (characters join Who's in it there).
  if (typeof picturesActive === 'function' && picturesActive()) {
    if (typeof voicesSyncRenderField === "function") voicesSyncRenderField();
    return;
  }
  const keys = ['h3_reference', 'h3_reference2', 'h3_reference3'];
  const sw = document.getElementById('h3_refs');
  if (!sw) return;
  const c = _manualCharacters.find(x => x.id === _selectedCharacterId);
  const pictures = (c && c.pictures) || [];
  const active = currentEngine() === 'h3' && currentMode === 'character' && pictures.length > 0;
  if (active) {
    if (!characterReferenceSnapshot) characterReferenceSnapshot = {
      checked: sw.checked, pictures: keys.map(k => document.getElementById(k)?.value || '')
    };
    sw.checked = true;
    keys.forEach((k, i) => {
      if (document.getElementById(k)?.value !== (pictures[i] || ''))
        pickerSetImage(k, pictures[i] || '', {snapAspect: false});
    });
  } else if (characterReferenceSnapshot) {
    const saved = characterReferenceSnapshot; characterReferenceSnapshot = null;
    sw.checked = saved.checked;
    keys.forEach((k, i) => pickerSetImage(k, saved.pictures[i], {snapAspect: false}));
  }
  sw.disabled = !!active;
  _h3RefsUpdate();
  if (typeof voicesSyncRenderField === "function") voicesSyncRenderField();
}
Object.assign(globalThis, {characterSyncReferences, setA2vH3Orientation});
