// ---- REMAKE (25 Nov 2026) ----------------------------------------------------
// A video you bring, with someone or something else in it. Video tab → Remix →
// Remake. It is Motion Control with a start picture, so the form's mode stays
// `control` (boot.js setMode) and this module owns #remakeSection:
//
//   pick a video  → POST /remake/source  → its first frame, the size and length
//                                          of the Remake, time and memory for it
//   choose who    → a person from a photo · a change in words · your own picture
//                   · the frame as it is
//   press Remake  → (POST /remake/frame makes the start picture when it is
//                   Phosphene's job) → POST /queue/add, an ordinary queue job
//   when it lands → your video and the Remake side by side
//
// The server owns every number shown here (time, memory, size, length). Publish
// block at the bottom: what the page and the other modules call.
//
// Two engines (5.0.102). LTX-2.5 (Free, Quick / Better) queues mode=control +
// remake=1 as above. Hailuo H3 (L256: High quality Free on 24 GB+, Fast and
// Fast · exact in Pro) queues its own job, mode=remake + engine=h3, built on the
// server by panel/h3_remake_jobs.py. /remake/source answers both: the LTX numbers
// at the top level and the H3 ones under `h3` (its own canvas, first frame,
// options and status). _rmkView() is the answer for the engine that is picked.

const RMK = {
  info: null,          // the /remake/source answer for the picked video
  way: 'person',       // person | edit | own | keep
  preset: 'quick',     // quick | better (the server's REMAKE_PRESETS)
  engine: 'ltx',       // ltx | h3 (remembered in localStorage phos_remake_engine)
  presetH3: '',        // high | exact | fast (h3_remake.py options; '' = the server's default)
  person: '',          // uploaded photo of the person
  own: '',             // uploaded start picture
  made: '',            // start picture Phosphene made
  madeKey: '',         // what it was made from (so a changed input makes a new one)
  busy: false,
  jobId: null,
  loadToken: 0,
  timer: null,
  pollTimer: null,
  wired: false,
};

const rmkEl = (id) => document.getElementById(id);
const _rmkOn = () => document.body.dataset.remake === '1';
try { if (typeof localStorage !== 'undefined' && localStorage.getItem('phos_remake_engine') === 'h3') RMK.engine = 'h3'; } catch (e) {}

// ---- the engine -------------------------------------------------------------
function _rmkH3() { return ((RMK.info || {}).h3) || {}; }
function _rmkH3Status() { return _rmkH3().status || {}; }
// Hailuo H3 can be picked when this Mac is offered at least one of its options.
function _rmkH3Offered() {
  const h = _rmkH3();
  return !!(h.width && h.height && !h.too_big);
}
function _rmkIsH3() { return RMK.engine === 'h3' && _rmkH3Offered(); }
// The /remake/source answer seen through the picked engine: same keys for both.
function _rmkView() {
  const info = RMK.info;
  if (!info || !_rmkIsH3()) return info;
  const h = _rmkH3();
  return Object.assign({}, info, {
    width: h.width, height: h.height, frames: h.frames, frame: h.frame, frame_url: h.frame_url,
    used_seconds: h.used_seconds, trimmed: h.trimmed, estimate: h.estimate || {}, too_big: h.too_big || '',
  });
}
function rmkSetEngine(engine) {
  RMK.engine = engine === 'h3' ? 'h3' : 'ltx';
  try { localStorage.setItem('phos_remake_engine', RMK.engine); } catch (e) {}
  RMK.made = ''; RMK.madeKey = ''; RMK.resume = null;
  rmkSay('');
  rmkPaint();
}

function _rmkClock(sec) {
  sec = Math.max(0, Math.round(sec));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
function _rmkAbout(sec) {
  if (sec < 50) return T('remake.under_a_minute', 'under a minute');
  const m = Math.max(1, Math.round(sec / 60));
  return T('remake.about_min', 'about {n} min', { n: m });
}

// ---- messages ---------------------------------------------------------------
// API refusals remain plain English for tools; the screen localises their known meanings.
function rmkError(text) {
  text = String(text || '');
  const floor = text.match(/^H3 Remake needs a Mac with ([\d.]+) GB/);
  const option = text.match(/^This option needs a Mac with ([\d.]+) GB/);
  if (floor) return T('remake.memory_floor', 'H3 Remake needs a Mac with {n} GB of memory or more.', {n: floor[1]});
  if (option) return T('remake.needs_memory', 'needs a Mac with {n} GB of memory or more', {n: option[1]});
  if (text === 'Remake needs an engine update. Update Phosphene and try again.' || text === 'Update Phosphene before using this option.')
    return T('remake.engine_update', 'Remake needs an engine update. Update Phosphene and try again.');
  if (text === 'Fast Remake is part of Phosphene Pro. Choose High quality to render for free.')
    return T('remake.fast_pro_only', 'Fast Remake is part of Phosphene Pro. Choose High quality to render for free.');
  if (text === 'Phosphene Pro is still getting ready. Try again shortly.')
    return T('remake.pro_setup', 'Phosphene Pro is still getting ready. Try again shortly.');
  if (text === 'Pick the video to remake first.' || text === 'This video is no longer where it was. Pick it again.' || text === 'The first frame is missing. Pick the video again.')
    return T('remake.need_video', 'Pick the video to remake first.');
  if (text.startsWith('Tick the box that confirms you have the rights')) return T('remake.need_consent', 'Tick the box that confirms you have the rights and the consent of every real person in it.');
  if (text === 'Add your start picture first.') return T('remake.need_picture', 'Add your start picture first.');
  if (text === 'This photo is no longer where it was. Pick it again.') return T('remake.need_photo', 'Add a photo of the person first.');
  if (text === 'Phosphene could not read the size of this video. Try an MP4 or MOV file.' || text === 'Phosphene could not take the first frame from this video.')
    return T('remake.source_failed', 'This video could not be read. Try an MP4 or MOV file.');
  if (text === 'The picture model finished without a picture. Try again.' || text === 'No picture model is ready.')
    return T('remake.frame_failed', 'The picture could not be made. Try again, or bring your own picture.');
  if (text.startsWith('Remake could not finish download') || text.startsWith('Remake could not verify') || text.startsWith('Remake could not finish setup'))
    return T('remake.setup_failed', 'Remake could not finish setup. Try again.');
  if (text === 'Hailuo H3 Remake needs Hailuo H3. Get it in Models.')
    return T('remake.h3_missing', 'Hailuo H3 Remake needs Hailuo H3. Get it in Models.');
  if (text === 'Hailuo H3 Remake needs Hailuo H3 Full quality. Choose it in Models.' || text === 'Finish setting up Hailuo H3 before starting Remake.')
    return T('remake.needs_full', 'Hailuo H3 Remake needs Hailuo H3 Full quality. Choose it in Models.');
  if (text === 'Download Remake before starting.')
    return T('remake.setup_action', 'Get Remake');
  if (text === 'A download is running. Try Remake when it finishes.' || text === 'A render is running. Press Remake again when it has finished.')
    return T('remake.busy_retry', 'Something is running. Try Remake again when it finishes.');
  if (text === 'Remake could not make this video. Try a different start picture.')
    return T('remake.try_picture', 'Remake could not make this video. Try a different start picture.');
  if (text === 'Remake did not finish. Try again, or use Report a bug.' || text === 'Remake finished without a video. Try again.' || text === 'Remake stopped responding. Try again, or use Report a bug.')
    return T('remake.failed', 'The Remake did not finish. Try again.');
  return text;
}

function rmkSay(text, kind) {
  text = rmkError(text);
  const el = rmkEl('rmkMsg');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.className = 'rmk-msg' + (kind ? ' is-' + kind : '');
  // A refusal or a failure must be seen: bring it into view (never the running clock).
  // The form's own way for "something is missing" is a toast; the line stays here too.
  if (text && (kind === 'danger' || kind === 'warn')) {
    if (el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
    if (typeof phosToast === 'function') phosToast(text, { kind, duration: kind === 'danger' ? 9000 : 6000 });
  }
}
function _rmkStopTimer() {
  if (RMK.timer) { clearInterval(RMK.timer); RMK.timer = null; }
}
function _rmkProgress(label, expectSec) {
  _rmkStopTimer();
  const t0 = Date.now();
  const paint = () => {
    const el = (Date.now() - t0) / 1000;
    const line = label + ' ' + _rmkClock(el)
      + (expectSec ? T('remake.of_about', ' of {t}', { t: _rmkAbout(expectSec) }) : '');
    rmkSay(line, 'busy');
    // While the picture is being made, its own tile says so: that is where the eye is.
    const tile = rmkEl('rmkStartEmpty');
    if (tile && RMK.busy === 'frame') tile.textContent = line;
  };
  paint();
  RMK.timer = setInterval(paint, 1000);
}

// ---- the start picture ------------------------------------------------------
function _rmkRequest() { return String((rmkEl('rmkRequest') || {}).value || '').trim(); }
function _rmkKeepWorn() { return !!((rmkEl('rmkKeepWorn') || {}).checked); }
function _rmkMadeKeyNow() {
  const v = _rmkView();
  if (!v) return '';
  // The description shapes the picture too, so a changed one makes a new picture (reviews).
  const d = '|' + _rmkDescribe().replace(/\s+/g, ' ');
  if (RMK.way === 'person') return RMK.person ? 'person|' + v.frame + '|' + RMK.person + (_rmkKeepWorn() ? '|worn' : '') + d : '';
  if (RMK.way === 'edit') return _rmkRequest() ? 'edit|' + v.frame + '|' + _rmkRequest() + d : '';
  return '';
}
// Does pressing Remake first have to make the picture?
function _rmkNeedsMaking() {
  if (RMK.way !== 'person' && RMK.way !== 'edit') return false;
  if (RMK.made && RMK.madeKey === '*') return false;   // the picture of the Remake that is running
  const key = _rmkMadeKeyNow();
  return !(RMK.made && key && RMK.madeKey === key);
}
// The picture the render starts on, or '' while there is none yet.
function rmkStartPicture() {
  if (!RMK.info) return '';
  if (RMK.way === 'keep') return _rmkView().frame;
  if (RMK.way === 'own') return RMK.own;
  return _rmkNeedsMaking() ? '' : RMK.made;
}

function rmkPaint() {
  const info0 = RMK.info;
  const body = rmkEl('rmkBody');
  const intro = rmkEl('rmkIntro');
  if (body) body.hidden = !info0;
  if (intro) intro.hidden = !!info0;
  if (!info0) { _rmkPaintButton(); return; }
  const h3 = _rmkIsH3();
  const info = _rmkView();

  document.querySelectorAll('#rmkWays .pill-btn').forEach(b => {
    const on = b.dataset.way === RMK.way;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  document.querySelectorAll('#remakeSection .rmk-way').forEach(p => { p.hidden = p.dataset.for !== RMK.way; });

  // The first frame on the picked engine's own canvas.
  const first = rmkEl('rmkFirst');
  if (first && info.frame_url && first.getAttribute('src') !== info.frame_url) first.src = info.frame_url;

  // Start tile: the picture when there is one, else one plain line saying what fills it.
  const start = rmkStartPicture();
  const img = rmkEl('rmkStart'), empty = rmkEl('rmkStartEmpty'), again = rmkEl('rmkAgain');
  const auto = info.auto_frame || {};
  if (img) {
    img.hidden = !start;
    if (start) img.src = '/image?path=' + encodeURIComponent(start);
  }
  if (empty) {
    empty.hidden = !!start;
    let line = '';
    if (RMK.way === 'person') {
      line = RMK.person ? T('remake.made_on_press', 'Made for you when you press Remake')
                        : T('remake.add_photo', 'Add a photo of the person');
    } else if (RMK.way === 'edit') {
      line = _rmkRequest() ? T('remake.made_on_press', 'Made for you when you press Remake')
                           : T('remake.say_change', 'Say what should change');
    } else if (RMK.way === 'own') {
      line = T('remake.add_picture', 'Add your picture');
    }
    if (RMK.busy !== 'frame') empty.textContent = line;
  }
  if (again) again.hidden = !(start && (RMK.way === 'person' || RMK.way === 'edit')) || !!RMK.busy || !!RMK.jobId;
  const stop = rmkEl('rmkStop');
  if (stop) stop.hidden = RMK.busy !== 'frame';
  const tile = rmkEl('rmkStartTile');
  if (tile) tile.classList.toggle('is-making', RMK.busy === 'frame');

  // The photo of the person.
  const pv = rmkEl('rmkPersonPreview'), pc = rmkEl('rmkPersonClear'), pd = rmkEl('rmkPersonDrop');
  if (pv) { pv.style.display = RMK.person ? '' : 'none'; if (RMK.person) pv.src = '/image?path=' + encodeURIComponent(RMK.person); }
  if (pc) pc.style.display = RMK.person ? '' : 'none';
  if (pd) pd.classList.toggle('has-image', !!RMK.person);

  // The tiles take the clip's own shape: a vertical video is shown vertical.
  const sec = rmkEl('remakeSection');
  if (sec && info.width && info.height) {
    sec.style.setProperty('--rmk-ar', info.width + ' / ' + info.height);
    sec.classList.toggle('is-tall', info.height > info.width);
  }

  // The engine: LTX-2.5 always; Hailuo H3 where this Mac is offered one of its options.
  const h3info = _rmkH3(), h3st = _rmkH3Status();
  const ltxQuick = ((info0.estimate || {}).quick || {}).seconds || (info0.estimate || {}).seconds || 0;
  document.querySelectorAll('#rmkEngines .pill-btn').forEach(b => {
    const isH3 = b.dataset.engine === 'h3';
    const on = isH3 ? h3 : !h3;
    const off = isH3 && !_rmkH3Offered();
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.setAttribute('aria-disabled', off ? 'true' : 'false');
  });
  const ls = rmkEl('rmkEngineLtxSub'), hs = rmkEl('rmkEngineH3Sub');
  if (ls) ls.textContent = _rmkAbout(ltxQuick);
  if (hs) {
    const hd = ((h3info.estimate || {})[(h3info.estimate || {}).default || 'high'] || {});
    hs.textContent = !_rmkH3Offered()
      ? (h3st.reason === 'mac_too_small' && h3st.min_gb
        ? T('remake.needs_memory', 'needs a Mac with {n} GB of memory or more', { n: h3st.min_gb })
        : T('remake.engine_h3_sub', 'best faces and lips'))
      : (hd.seconds ? _rmkAbout(hd.seconds) : T('remake.engine_h3_sub', 'best faces and lips'));
  }
  const setupBox = rmkEl('rmkH3Setup');
  if (setupBox) setupBox.hidden = !h3;
  const setupBtn = rmkEl('rmkSetup');
  if (setupBtn) setupBtn.hidden = !(h3 && h3st.reason === 'adapter_missing');
  const ltxGroup = rmkEl('rmkPresets'), h3Group = rmkEl('rmkPresetsH3');
  if (ltxGroup) ltxGroup.hidden = h3;
  if (h3Group) h3Group.hidden = !h3;
  const soundRow = rmkEl('rmkSound') && rmkEl('rmkSound').closest ? rmkEl('rmkSound').closest('label') : null;
  if (soundRow) soundRow.hidden = h3;   // Hailuo H3 Remake always keeps the video's own sound
  const ph = rmkEl('rmkPresetHint');

  const est0 = info.estimate || {};
  if (h3) {
    // High quality (Free) or Fast · exact / Fast (Pro), each with this Mac's time.
    if (!RMK.presetH3 || !(est0[RMK.presetH3] || {}).fits_mac) RMK.presetH3 = est0.default || 'high';
    document.querySelectorAll('#rmkPresetsH3 .pill-btn').forEach(b => {
      const preset = b.dataset.preset;
      const isProOpt = preset === 'fast' || preset === 'exact';
      const row = est0[preset] || {};
      const on = preset === RMK.presetH3;
      const isProLocked = isProOpt && !!row.locked && row.reason === 'pro_required';
      const isProSetup = isProOpt && !!row.locked && row.reason === 'pro_setup';
      const memDisabled = !row.fits_mac && !isProLocked && !isProSetup;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.setAttribute('aria-disabled', memDisabled ? 'true' : 'false');
      if (isProOpt) {
        const tag = b.querySelector('.pro-tag');
        if (tag) {
          const proOn = !isProLocked && (!!row.pro || !!((est0.status || {}).pro_active));
          tag.textContent = proOn ? 'Pro ✓' : 'Pro';
          tag.classList.toggle('pro-on', proOn);
        }
      }
      const sub = b.querySelector('.sub');
      if (sub) sub.textContent = isProLocked
        ? (preset === 'exact'
            ? T('remake.exact_pro_sub', 'faster, exact mouth and tongue')
            : T('remake.fast_pro_sub', 'about half the time'))
        : isProSetup
          ? T('remake.pro_getting_ready_sub', 'getting Pro ready…')
          : row.fits_mac
            ? _rmkAbout(row.seconds) + ' ' + (row.on === 'this_mac_estimate' ? T('remake.estimated_here', 'estimated on this Mac') : T('remake.on_m4', 'on an M4 Max'))
            : T('remake.needs_memory', 'needs a Mac with {n} GB of memory or more', { n: row.min_gb });
    });
    if (ph) ph.textContent = RMK.presetH3 === 'high'
      ? T('remake.high_hint', 'the best picture, exact mouth and expressions')
      : RMK.presetH3 === 'exact'
        ? T('remake.exact_hint', 'faster, with exact mouth and tongue motion')
        : T('remake.fast_hint', 'about half the time, best for body movement');
  } else {
    // Quick or Better, each with its own time from the server's measured rows.
    const better = est0.better || {};
    if (RMK.preset === 'better' && better.fits_mac === false) RMK.preset = 'quick';
    document.querySelectorAll('#rmkPresets .pill-btn').forEach(b => {
      const on = b.dataset.preset === RMK.preset;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      const off = b.dataset.preset === 'better' && better.fits_mac === false;
      b.setAttribute('aria-disabled', off ? 'true' : 'false');
    });
    const qs = rmkEl('rmkPresetQuickSub'), bs = rmkEl('rmkPresetBetterSub');
    if (qs) qs.textContent = _rmkAbout(((est0.quick || {}).seconds) || est0.seconds || 0);
    if (bs) bs.textContent = better.fits_mac === false
      ? (better.why === 'adapter' ? T('remake.preset_needs_download', 'needs a download')
        : T('remake.preset_needs_more', 'needs more memory'))
      : _rmkAbout(better.seconds || 0);
    if (ph) {
      ph.textContent = better.fits_mac === false ? _rmkBetterWhy(est0)
        : RMK.preset === 'better'
          ? T('remake.preset_better_hint', 'Twice the size and sharper faces: Upscale & Face Fix runs on the Remake by itself. Both clips land in Outputs.')
          : T('remake.preset_quick_hint', 'The fastest way to see it. You can run Upscale & Face Fix on it later.');
    }
  }

  // Time and memory, before the button.
  const est = rmkEl('rmkEst');
  if (est) {
    const e0 = info.estimate || {};
    const e = Object.assign({}, e0[_rmkPreset()] || e0);
    e.free_gb = e0.free_gb; e.total_gb = e0.total_gb;
    const making = _rmkNeedsMaking() || ((RMK.way === 'person' || RMK.way === 'edit') && !rmkStartPicture());
    const lockedOut = making && (auto.locked || !auto.ready);
    const parts = [];
    parts.push(T('remake.est_video', 'The video takes {t}', { t: _rmkAbout(e.seconds || 0) })
      + (making && auto.ready && !auto.locked
        ? T('remake.est_picture', ', the picture {t} before it', { t: _rmkAbout(auto.seconds || 0) }) : '') + '.');
    parts.push(T('remake.est_size', '{s} s at {w}×{h}', { s: info.used_seconds, w: info.width, h: info.height })
      + (info.trimmed ? T('remake.est_trim', ' (the first {s} s of your video)', { s: info.used_seconds }) : '') + '.');
    const need = Math.max(e.need_gb || 0, (making && auto.ready) ? (auto.need_gb || 0) : 0);
    let kind = '';
    if (info.too_big) {
      parts.length = 0;
      parts.push(_rmkTooBig(info));
      kind = 'danger';
    } else if (lockedOut) {
      parts.length = 0;
      parts.push(auto.locked ? (auto.locked_reason || '') : (auto.reason || ''));
      kind = 'warn';
    } else if (e.fits_mac === false) {
      parts.push(T('remake.mem_mac', 'It needs about {n} GB of memory and this Mac has {t} GB, so it may be very slow or stop.',
        { n: Math.round(need), t: e.total_gb }));
      kind = 'danger';
    } else if (!need) {
      // Hailuo H3 rows carry a memory floor, not a measured need: no memory sentence.
    } else if ((e.free_gb || 0) < need) {
      parts.push(T('remake.mem_now', 'It needs about {n} GB of memory and {f} GB is free now. Close other apps, or wait for what is running, and it goes faster.',
        { n: Math.round(need), f: Math.round(e.free_gb || 0) }));
      kind = 'warn';
    } else {
      parts.push(T('remake.mem_ok', 'Needs about {n} GB of memory; {f} GB is free.', { n: Math.round(need), f: Math.round(e.free_gb || 0) }));
    }
    est.textContent = parts.join(' ');
    est.className = 'rmk-est' + (kind ? ' is-' + kind : '');
  }
  const rights = rmkEl('rmkRights');
  if (rights && _rmkConsent()) rights.classList.remove('is-missing');
  _rmkPaintButton();
}
// The picked quality of the picked engine.
function _rmkPreset() { return _rmkIsH3() ? (RMK.presetH3 || 'high') : RMK.preset; }

// The small-Mac sentences, in the user's language, from the server's numbers.
function _rmkTooBig(info) {
  if (_rmkIsH3()) return rmkError((info || {}).too_big || '');
  const e = (info || {}).estimate || {};
  if (!e.smallest_gb) return info.too_big || '';
  return T('remake.too_big', 'Remake needs about {n} GB for the render, and on a {t} GB Mac a render can use about {b} GB, so it would stop part way. It needs a Mac with {m} GB of memory or more.',
    { n: Math.round(((e.quick || {}).plan_gb) || 0), t: e.total_gb, b: e.budget_gb, m: e.smallest_gb });
}
function _rmkBetterWhy(e) {
  const b = (e || {}).better || {};
  if (b.why === 'adapter') return T('remake.better_adapter', 'Better also runs Upscale & Face Fix, which needs its add-on (0.3 GB). Get it in Settings → Models. Quick works now.');
  if (b.why === 'memory' && e.smallest_better_gb) return T('remake.better_memory', 'Better needs a Mac with {m} GB of memory or more. Quick works here.', { m: e.smallest_better_gb });
  return b.reason || '';
}

function _rmkConsent() { return !!((rmkEl('rmkConsent') || {}).checked); }
function _rmkDescribe() { return String((rmkEl('rmkPrompt') || {}).value || '').trim(); }
// The rights box comes first: nothing of a real person is made without it.
function _rmkAskConsent() {
  if (_rmkConsent()) return true;
  const rights = rmkEl('rmkRights');
  if (rights) rights.classList.add('is-missing');
  rmkSay(T('remake.need_consent', 'Tick the box that confirms you have the rights and the consent of every real person in it.'), 'warn');
  const box = rmkEl('rmkConsent');
  if (box && box.focus) { try { box.focus(); } catch (e) {} }
  return false;
}

// The footer button says what it does here, and waits while Remake works.
function _rmkPaintButton() {
  const btn = rmkEl('genBtn');
  if (!btn) return;
  if (!_rmkOn()) {
    if (btn.dataset.rmk) {
      delete btn.dataset.rmk;
      btn.textContent = T('remake.btn_generate', 'Generate');
      btn.disabled = false;
    }
    return;
  }
  btn.dataset.rmk = '1';
  btn.textContent = RMK.busy === 'frame' ? T('remake.btn_making', 'Making the picture…')
    : RMK.busy === 'queue' ? T('remake.btn_starting', 'Starting…')
    : T('remake.btn', 'Remake');
  btn.disabled = !!RMK.busy;
}

// ---- the video --------------------------------------------------------------
async function rmkLoadSource(path) {
  path = String(path || '').trim();
  const token = ++RMK.loadToken;
  if (!path) { RMK.info = null; rmkSay(''); rmkPaint(); return; }
  if (RMK.info && RMK.info.path === path) return;
  rmkSay(T('remake.reading', 'Taking the first frame…'), 'busy');
  let data = null;
  try {
    const r = await fetch('/remake/source', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
    });
    data = await r.json();
  } catch (e) {
    data = { ok: false, error: T('remake.offline', 'Phosphene did not answer. Check that it is running, then pick the video again.') };
  }
  if (token !== RMK.loadToken) return;
  if (!data || !data.ok) {
    RMK.info = null;
    rmkSay((data && data.error) || T('remake.source_failed', 'This video could not be read. Try an MP4 or MOV file.'), 'danger');
    rmkPaint();
    return;
  }
  RMK.info = data;
  RMK.made = ''; RMK.madeKey = '';
  _rmkAdopt();
  // The Studio keeps its own copy of a pasted file; show that path.
  const inp = rmkEl('remake_video_path');
  if (inp && inp.value.trim() !== data.path) { inp.value = data.path; inp.title = data.path; }
  const first = rmkEl('rmkFirst');
  if (first) first.src = data.frame_url;
  const res = rmkEl('rmkResult');
  if (res) res.hidden = true;
  rmkSay('');
  rmkPaint();
}

async function _rmkUploadImage(file) {
  if (!file) return '';
  if (!/^image\//.test(file.type || '') && !/\.(png|jpe?g|webp|heic|heif|avif|bmp|tiff?)$/i.test(file.name || '')) {
    rmkSay(T('remake.not_image', 'Choose a picture (PNG, JPG, WEBP or HEIC).'), 'danger');
    return '';
  }
  const fd = new FormData(); fd.append('image', file);
  try {
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || '');
    rmkSay('');
    return d.path;
  } catch (e) {
    rmkSay(T('remake.upload_failed', 'This picture could not be added.') + (e && e.message ? ' ' + e.message : ''), 'danger');
    return '';
  }
}

function _rmkWireDrop(dropId, fileId, onPath) {
  const drop = rmkEl(dropId), file = rmkEl(fileId);
  if (!drop || !file) return;
  const take = async (f) => { const p = await _rmkUploadImage(f); if (p) onPath(p); };
  drop.addEventListener('click', (e) => { if (!e.target.closest('.picker-clear')) file.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', () => { const f = file.files && file.files[0]; file.value = ''; take(f); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); drop.classList.remove('dragover');
    take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
  });
}

// ---- making the start picture -----------------------------------------------
async function rmkMakeFrame() {
  const info = RMK.info;
  if (!info) return false;
  const view = _rmkView();
  const engineAtPress = RMK.engine;
  const key = _rmkMadeKeyNow();
  const way = RMK.way;
  const auto = info.auto_frame || {};
  RMK.busy = 'frame';
  rmkPaint();
  _rmkProgress(T('remake.making', 'Making the start picture…'), auto.seconds || 0);
  let d = null;
  try {
    const r = await fetch('/remake/frame', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        frame: view.frame, width: view.width, height: view.height,
        engine: _rmkIsH3() ? 'h3' : 'ltx',
        keep_worn: RMK.way === 'person' ? _rmkKeepWorn() : false,
        person: RMK.way === 'person' ? RMK.person : '',
        request: RMK.way === 'edit' ? _rmkRequest() : '',
        describe: (RMK.way === 'person' || RMK.way === 'edit') ? _rmkDescribe() : '',
        consent: _rmkConsent(),
      }),
    });
    d = await r.json();
  } catch (e) {
    d = { ok: false, error: T('remake.offline_frame', 'Phosphene did not answer while making the picture. Try again.') };
  }
  _rmkStopTimer();
  RMK.busy = false;
  if (!d || !d.ok) {
    rmkSay((d && d.error) || T('remake.frame_failed', 'The picture could not be made. Try again, or bring your own picture.'),
      d && d.code === 'cancelled' ? '' : 'danger');
    if (d && d.code === 'cancelled') rmkSay(T('remake.stopped', 'Stopped. Your choices are still here.'), '');
    rmkPaint();
    return false;
  }
  // The inputs changed while the picture was made (another video, way, photo
  // or words): this picture belongs to the old ones, so it is not used.
  if (RMK.info !== info || RMK.way !== way || RMK.engine !== engineAtPress || _rmkMadeKeyNow() !== key) {
    rmkSay(T('remake.changed_meanwhile', 'Your choices changed while the picture was being made, so it was not used. Press Remake again.'), 'warn');
    rmkPaint();
    return false;
  }
  RMK.made = d.path; RMK.madeKey = key;
  rmkSay('');
  rmkPaint();
  return true;
}

// ---- Remake -----------------------------------------------------------------
async function rmkGo() {
  if (RMK.busy) return;
  if (!RMK.info) { rmkSay(T('remake.need_video', 'Pick the video to remake first.'), 'warn'); return; }
  const h3 = _rmkIsH3();
  if (h3 && !(await rmkAccess(RMK.presetH3 || 'high'))) return;
  const info = _rmkView();
  const auto = info.auto_frame || {};
  if (RMK.way === 'person' && !RMK.person) { rmkSay(T('remake.need_photo', 'Add a photo of the person first.'), 'warn'); return; }
  if (RMK.way === 'edit' && !_rmkRequest()) { rmkSay(T('remake.need_request', 'Say what should change in the first frame.'), 'warn'); return; }
  if (RMK.way === 'own' && !RMK.own) { rmkSay(T('remake.need_picture', 'Add your start picture first.'), 'warn'); return; }
  if (info.too_big) { rmkSay(_rmkTooBig(info), 'danger'); return; }
  if (!_rmkAskConsent()) return;
  const wayAtPress = RMK.way;
  if (_rmkNeedsMaking()) {
    if (auto.locked || !auto.ready) { rmkSay(auto.locked ? auto.locked_reason : auto.reason, 'warn'); return; }
    if (!(await rmkMakeFrame())) return;
    // Nothing queues for inputs other than the ones the picture was made from.
    if (_rmkView().path !== info.path || RMK.way !== wayAtPress || _rmkIsH3() !== h3) return;
    if (!_rmkAskConsent()) return;
  }
  const start = rmkStartPicture();
  if (!start) return;

  const form = rmkEl('genForm');
  // Hailuo H3 Remake owns its inputs: nothing of the video form rides along.
  const fd = h3 ? new FormData() : new FormData(form);
  if (h3) fd.set('seed', ((rmkEl('seed') || {}).value || '0'));
  const words = _rmkDescribe();
  fd.set('mode', 'control');
  fd.set('engine', 'ltx');
  // Hailuo H3 Remake is its own job (panel/h3_remake_jobs.py), not Motion Control.
  if (h3) { fd.set('mode', 'remake'); fd.set('engine', 'h3'); }
  fd.set('remake', '1');
  fd.set('control_video_path', info.path);
  fd.set('control_start_image', start);
  // The server writes the video's words from these (remake_video_prompt): the
  // words that made the start picture go to the video step as well.
  fd.set('prompt', words || info.default_prompt || '');
  fd.set('remake_describe', words);
  fd.set('remake_request', RMK.way === 'edit' ? _rmkRequest() : '');
  fd.set('remake_way', RMK.way);
  fd.set('remake_person', RMK.way === 'person' ? RMK.person : '');
  fd.set('remake_quality', _rmkPreset());
  fd.set('remake_keep_worn', RMK.way === 'person' && _rmkKeepWorn() ? '1' : '');
  fd.set('remake_sound', (!h3 && (rmkEl('rmkSound') || {}).checked === false) ? 'model' : 'source');
  fd.set('remake_consent', _rmkConsent() ? '1' : '');
  fd.set('width', String(info.width));
  fd.set('height', String(info.height));
  fd.set('frames', String(info.frames));
  fd.set('loras', '[]');

  RMK.busy = 'queue';
  rmkPaint();
  let d = null, status = 0;
  try {
    const r = await fetch('/queue/add', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fd),
    });
    status = r.status;
    d = await r.json();
  } catch (e) {
    d = { error: T('remake.offline_queue', 'Phosphene did not answer. Your choices are still here; try again.') };
  }
  RMK.busy = false;
  if (d && d.pro_required) {
    RMK.presetH3 = 'high';
    rmkPaint();
    _rmkOpenPro(null, 'refusal.h3-remake-fast');
    rmkSay(d.error || T('remake.fast_pro_only', 'Fast Remake is part of Phosphene Pro. Choose High quality to render for free.'), 'warn');
    return;
  }
  if (!d || !d.ok) {
    rmkSay((d && d.error) || T('remake.queue_failed', 'The Remake could not start.'), 'danger');
    rmkPaint();
    return;
  }
  RMK.jobId = d.id;
  RMK.jobSource = info.path;
  const res = rmkEl('rmkResult');
  if (res) res.hidden = true;
  _rmkProgress(T('remake.rendering', 'Remaking…'), _rmkVideoSeconds(info));
  rmkPaint();
  if (typeof poll === 'function') { try { poll(); } catch (e) {} }
  _rmkWatch();
}

function _rmkWatch() {
  if (RMK.pollTimer) clearInterval(RMK.pollTimer);
  let waitingSince = 0;
  let missing = 0;
  RMK.pollTimer = setInterval(async () => {
    if (!RMK.jobId) { clearInterval(RMK.pollTimer); RMK.pollTimer = null; return; }
    let s = null;
    try { s = await (await fetch('/status')).json(); } catch (e) { return; }
    const id = RMK.jobId;
    const done = (s.history || []).find(j => j && j.id === id);
    if (done) {
      // Better: the Remake is in, and Upscale & Face Fix of it runs next.
      const next = done.remake_next || ((done.params || {}).remake_next) || '';
      if (done.status === 'done' && next && next !== id) {
        RMK.jobId = next;
        RMK.betterOf = done.output_path || '';
        _rmkProgress(T('remake.sharpening', 'Making it sharper (Upscale & Face Fix)…'), _rmkBetterSeconds(RMK.info));
        return;
      }
      clearInterval(RMK.pollTimer); RMK.pollTimer = null;
      _rmkStopTimer();
      RMK.jobId = null;
      if (done.status !== 'done' && RMK.betterOf) {
        // The sharper copy failed; the Remake itself is finished and kept.
        rmkSay((done.friendly_error || done.error || T('remake.better_failed', 'Upscale & Face Fix did not finish.'))
          + ' ' + T('remake.better_kept', 'The Remake itself is in Outputs.'), 'warn');
        rmkShowResult(RMK.jobSource, RMK.betterOf);
        RMK.betterOf = '';
        rmkPaint();
        return;
      }
      RMK.betterOf = '';
      if (done.status === 'done' && done.output_path) {
        rmkSay(T('remake.done', 'Done. It is in Outputs too.'), 'ok');
        rmkShowResult(RMK.jobSource, done.output_path);
      } else if (done.status === 'stopped' || done.status === 'cancelled') {
        rmkSay(T('remake.stopped', 'Stopped. Your choices are still here.'), '');
      } else {
        rmkSay(done.friendly_error || done.error || T('remake.failed', 'The Remake did not finish. Try again.'), 'danger');
      }
      rmkPaint();
      return;
    }
    // Removed from the queue (it never reaches history): stop the clock and
    // show what is finished (review L3).
    const running = s.current && s.current.id === id;
    const queued = (s.queue || []).some(j => j && j.id === id);
    if (!running && !queued) {
      if (++missing < 2) return;
      clearInterval(RMK.pollTimer); RMK.pollTimer = null;
      _rmkStopTimer();
      RMK.jobId = null;
      rmkSay(T('remake.removed', 'It was taken out of the queue.'), '');
      if (RMK.betterOf) { rmkShowResult(RMK.jobSource, RMK.betterOf); RMK.betterOf = ''; }
      rmkPaint();
      return;
    }
    missing = 0;
    // Still waiting behind another render: say so instead of counting up.
    if (queued && !waitingSince) {
      waitingSince = Date.now();
      _rmkStopTimer();
      rmkSay(T('remake.waiting', 'Waiting for the render before it. It starts by itself.'), 'busy');
    } else if (!queued && waitingSince) {
      waitingSince = 0;
      _rmkProgress(RMK.betterOf ? T('remake.sharpening', 'Making it sharper (Upscale & Face Fix)…')
        : T('remake.rendering', 'Remaking…'), RMK.betterOf ? _rmkBetterSeconds(RMK.info) : _rmkVideoSeconds(_rmkView()));
    }
  }, 2500);
}

// The video step of the picked engine and quality (Better's Face Fix half is timed apart).
function _rmkVideoSeconds(info) {
  if (_rmkIsH3()) return ((((info || {}).estimate || {})[RMK.presetH3 || 'high'] || {}).seconds) || 0;
  return _rmkQuickSeconds(RMK.info);
}
function _rmkQuickSeconds(info) {
  const e = (info || {}).estimate || {};
  return ((e.quick || {}).seconds) || e.seconds || 0;
}
// The Face Fix half of Better alone: Better's total minus Quick's.
function _rmkBetterSeconds(info) {
  const e = (info || {}).estimate || {};
  return Math.max(0, (((e.better || {}).seconds) || 0) - _rmkQuickSeconds(info));
}

function rmkShowResult(source, output) {
  const res = rmkEl('rmkResult'), a = rmkEl('rmkSrcVideo'), b = rmkEl('rmkOutVideo');
  if (!res || !a || !b) return;
  a.src = '/file?path=' + encodeURIComponent(source);
  b.src = '/file?path=' + encodeURIComponent(output);
  res.hidden = false;
  if (res.scrollIntoView) { try { res.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
  rmkPlayBoth();
}
function rmkPlayBoth() {
  const a = rmkEl('rmkSrcVideo'), b = rmkEl('rmkOutVideo');
  if (!a || !b) return;
  try { a.currentTime = 0; b.currentTime = 0; } catch (e) {}
  const pa = a.play(), pb = b.play();
  if (pa && pa.catch) pa.catch(() => {});
  if (pb && pb.catch) pb.catch(() => {});
}

// The start picture of a picked-up Remake belongs to its video: show it there.
function _rmkAdopt() {
  const r = RMK.resume;
  if (!r || !r.start || !RMK.info || RMK.info.path !== r.source) return;
  if (RMK.way === 'person' || RMK.way === 'edit') { RMK.made = r.start; RMK.madeKey = '*'; }
}
function _rmkInputsChanged() {
  if (RMK.madeKey === '*') { RMK.made = ''; RMK.madeKey = ''; RMK.resume = null; }
  rmkPaint();
}

// A Remake that is already rendering or waiting (the page was reloaded, or
// the job came from the API) is picked up again: its clock, then its result.
async function rmkResume() {
  if (RMK.jobId || RMK.busy) return;
  let s = null;
  try { s = await (await fetch('/status')).json(); } catch (e) { return; }
  const isRemake = (j) => j && j.params && String(j.params.remake || '') === '1';
  const isBetter = (j) => j && j.params && String(j.params.remake_better || '') === '1';
  const job = [s.current].concat(s.queue || []).find(j => isRemake(j) || isBetter(j));
  if (!job || RMK.jobId || RMK.busy) return;
  RMK.jobId = job.id;
  if (isBetter(job)) {
    RMK.jobSource = job.params.remake_of || '';
    RMK.betterOf = job.params.upscale_source_path || '';
    _rmkProgress(T('remake.sharpening', 'Making it sharper (Upscale & Face Fix)…'), _rmkBetterSeconds(RMK.info));
    _rmkWatch();
    return;
  }
  RMK.jobSource = job.params.control_video_path || '';
  if (job.params.mode === 'remake') { RMK.engine = 'h3'; RMK.presetH3 = job.params.remake_quality || RMK.presetH3; }
  else RMK.engine = 'ltx';
  RMK.resume = { source: RMK.jobSource, start: job.params.control_start_image || '' };
  _rmkAdopt();
  rmkPaint();
  _rmkProgress(T('remake.rendering', 'Remaking…'), _rmkVideoSeconds(_rmkView()));
  _rmkWatch();
}

// ---- Load settings ----------------------------------------------------------
// A finished Remake reopens as a Remake: the same video, the same start
// picture (never made again), the same words, preset and sound. The rights box
// is left for the user to tick again: it is asked on every Remake.
async function rmkOpenFromParams(p) {
  p = p || {};
  rmkWire();
  const ways = ['person', 'edit', 'own', 'keep'];
  const start = String(p.control_start_image || '');
  RMK.way = ways.indexOf(p.remake_way) !== -1 ? p.remake_way : (start ? 'own' : 'keep');
  if (p.mode === 'remake') {
    RMK.engine = 'h3';
    RMK.presetH3 = ['high', 'exact', 'fast'].indexOf(p.remake_quality) !== -1 ? p.remake_quality : 'high';
  } else {
    RMK.engine = 'ltx';
    RMK.preset = p.remake_quality === 'better' ? 'better' : 'quick';
  }
  RMK.person = RMK.way === 'person' ? String(p.remake_person || '') : '';
  RMK.own = RMK.way === 'own' ? start : '';
  RMK.resume = null;
  const req = rmkEl('rmkRequest');
  if (req) req.value = RMK.way === 'edit' ? String(p.remake_request || '') : '';
  const words = rmkEl('rmkPrompt');
  if (words) words.value = String(p.remake_describe || '');
  const sound = rmkEl('rmkSound');
  if (sound) sound.checked = p.remake_sound !== 'model';
  const keepWorn = rmkEl('rmkKeepWorn');
  if (keepWorn) keepWorn.checked = RMK.way === 'person' && String(p.remake_keep_worn || '') === '1';
  const consent = rmkEl('rmkConsent');
  if (consent) consent.checked = false;
  const inp = rmkEl('remake_video_path');
  const path = String(p.control_video_path || '');
  if (inp) inp.value = path;
  RMK.info = null;
  await rmkLoadSource(path);
  if (RMK.info && start && (RMK.way === 'person' || RMK.way === 'edit')) {
    RMK.made = start;
    RMK.madeKey = _rmkMadeKeyNow() || '*';
  }
  rmkPaint();
}

// ---- wiring -----------------------------------------------------------------
// queue.js calls this from updateDerived() whenever the form's mode moves.
function remakeModeChanged(on) {
  if (on) rmkWire();
  _rmkPaintButton();
  if (on) { rmkPaint(); rmkResume(); }
}

function rmkWire() {
  if (RMK.wired) return;
  RMK.wired = true;
  const setup = rmkEl('rmkSetup');
  if (setup) setup.addEventListener('click', () => rmkAccess());
  document.querySelectorAll('#rmkEngines .pill-btn').forEach(b => b.addEventListener('click', () => {
    if (b.getAttribute('aria-disabled') === 'true') {
      const st = _rmkH3Status();
      rmkSay(st.reason === 'mac_too_small' && st.min_gb
        ? T('remake.memory_floor', 'H3 Remake needs a Mac with {n} GB of memory or more.', { n: st.min_gb })
        : st.reason === 'engine_update'
          ? T('remake.engine_update', 'Remake needs an engine update. Update Phosphene and try again.')
          : (_rmkH3().too_big ? rmkError(_rmkH3().too_big) : T('remake.h3_missing', 'Hailuo H3 Remake needs Hailuo H3. Get it in Models.')), 'warn');
      return;
    }
    // Choosing Hailuo H3 only shows its options and Get Remake; the 1.34 GB adapter downloads when the
    // person presses Get Remake or Remake (5.0.102 review L2), never on this click.
    rmkSetEngine(b.dataset.engine);
  }));
  document.querySelectorAll('#rmkPresetsH3 .pill-btn').forEach(b => b.addEventListener('click', () => {
    const preset = b.dataset.preset;
    const isProOpt = preset === 'fast' || preset === 'exact';
    const row = (((_rmkView() || {}).estimate || {})[preset] || {});
    if (isProOpt && row.locked) {
      if (row.reason === 'pro_setup') {
        if (typeof proAddonGetReady === 'function') proAddonGetReady(T('remake.fast_name', 'Fast Remake'));
        else rmkSay(T('remake.pro_setup', 'Phosphene Pro is still getting ready. Try again shortly.'), 'warn');
        return;
      }
      _rmkOpenPro(b, 'chip.h3-remake-fast');
      return;
    }
    if (b.getAttribute('aria-disabled') === 'true') {
      rmkSay(T('remake.needs_memory', 'needs a Mac with {n} GB of memory or more', { n: row.min_gb }), 'warn');
      return;
    }
    RMK.presetH3 = preset;
    rmkPaint();
  }));
  const keepWorn = rmkEl('rmkKeepWorn');
  if (keepWorn) keepWorn.addEventListener('change', _rmkInputsChanged);
  const inp = rmkEl('remake_video_path');
  if (inp) {
    inp.addEventListener('change', () => rmkLoadSource(inp.value));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rmkLoadSource(inp.value); } });
  }
  document.querySelectorAll('#rmkWays .pill-btn').forEach(b => b.addEventListener('click', () => {
    RMK.way = b.dataset.way;
    rmkSay('');
    rmkPaint();
  }));
  document.querySelectorAll('#rmkPresets .pill-btn').forEach(b => b.addEventListener('click', () => {
    if (b.getAttribute('aria-disabled') === 'true') {
      const why = _rmkBetterWhy((RMK.info || {}).estimate || {});
      if (why) rmkSay(why, 'warn');
      return;
    }
    RMK.preset = b.dataset.preset;
    rmkPaint();
  }));
  const consent = rmkEl('rmkConsent');
  if (consent) consent.addEventListener('change', () => { if (consent.checked) rmkSay(''); rmkPaint(); });
  const describe = rmkEl('rmkPrompt');
  if (describe) describe.addEventListener('input', _rmkInputsChanged);
  _rmkWireDrop('rmkPersonDrop', 'rmkPersonFile', (p) => { RMK.person = p; _rmkInputsChanged(); });
  _rmkWireDrop('rmkOwnDrop', 'rmkOwnFile', (p) => { RMK.own = p; rmkPaint(); });
  const clear = rmkEl('rmkPersonClear');
  if (clear) clear.addEventListener('click', (e) => { e.stopPropagation(); RMK.person = ''; _rmkInputsChanged(); });
  const req = rmkEl('rmkRequest');
  if (req) {
    req.addEventListener('input', _rmkInputsChanged);
    req.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rmkGo(); } });
  }
  const again = rmkEl('rmkAgain');
  if (again) again.addEventListener('click', () => {
    if (!RMK.busy && _rmkAskConsent()) { RMK.made = ''; RMK.madeKey = ''; rmkMakeFrame(); }
  });
  // The picture is made outside the queue, so the footer's Stop does not see it; this one does.
  const stop = rmkEl('rmkStop');
  if (stop) stop.addEventListener('click', () => { fetch('/stop', { method: 'POST' }).catch(() => {}); });
  const save = rmkEl('rmkSaveFirst');
  if (save) save.addEventListener('click', () => { if (RMK.info) window.open(RMK.info.frame_url, '_blank', 'noopener'); });
  const both = rmkEl('rmkPlayBoth');
  if (both) both.addEventListener('click', rmkPlayBoth);
}

// The footer button is the form's submit. In Remake it is Remake's: taken in
// the capture phase so the video form's own submit handler never sees it.
(function rmkTakeSubmit() {
  if (typeof document === 'undefined' || !document.getElementById) return;
  const form = document.getElementById('genForm');
  if (!form || !form.addEventListener) return;
  form.addEventListener('submit', (e) => {
    if (!_rmkOn()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    rmkGo();
  }, true);
})();

// ---- published to the page --------------------------------------------------
Object.assign(globalThis, {
  remakeModeChanged, rmkWire, rmkPaint, rmkGo, rmkLoadSource, rmkMakeFrame, rmkStartPicture,
  rmkShowResult, rmkPlayBoth, rmkSay, rmkResume, rmkOpenFromParams, rmkSetEngine,
});

function _rmkOpenPro(opener, door) {
  const tag = door || 'chip.h3-remake-fast';
  if (typeof openProModal === 'function') {
    openProModal(opener || null, 'feature_gate', tag);
    // Pre-attribution Studios ignore the 3rd arg on openProModal: stamp pro_door onto the
    // modal's pricing links (never a payment host) so the click tag still travels.
    if (typeof proDoorSet !== 'function' && typeof document !== 'undefined' && document.querySelectorAll) {
      document.querySelectorAll('#proModal a[href*="phosphene.video/pricing"]').forEach(a => {
        try {
          const raw = (a.getAttribute && a.getAttribute('href')) || a.href;
          const u = new URL(raw);
          u.searchParams.set('pro_door', tag);
          if (a.setAttribute) a.setAttribute('href', u.toString());
          a.href = u.toString();
        } catch (_) {}
      });
    }
    return;
  }
  // No Pro window on this page: the pricing page, tagged like every site link (siteLink).
  if (typeof siteLink !== 'function') return;
  const u = new URL(siteLink('/pricing/#plans', 'get-pro', 'feature-gate'));
  u.searchParams.set('pro_door', tag);
  if (typeof openExternal === 'function') openExternal(u.toString());
  else if (typeof window !== 'undefined' && window.open) window.open(u.toString(), '_blank', 'noopener');
}

async function rmkAccess(option) {
  const opt = typeof option === 'string' && option ? option : '';
  const url = opt ? '/remake/status?option=' + encodeURIComponent(opt) : '/remake/status';
  let state;
  try { state = await (await fetch(url)).json(); }
  catch (e) { rmkSay(T('remake.offline_queue', 'Phosphene did not answer. Your choices are still here; try again.'), 'warn'); return false; }
  if (state.reason === 'pro_required') {
    RMK.presetH3 = 'high';
    rmkPaint();
    _rmkOpenPro(null, 'refusal.h3-remake-fast');
    rmkSay(T('remake.fast_pro_only', 'Fast Remake is part of Phosphene Pro. Choose High quality to render for free.'), 'warn');
    return false;
  }
  // Keep the page's copy of the H3 status current (the Get Remake button reads it).
  if (RMK.info && RMK.info.h3) { RMK.info.h3.status = Object.assign({}, RMK.info.h3.status || {}, state); }
  const setup = rmkEl('rmkSetup');
  if (setup) setup.hidden = state.reason !== 'adapter_missing';
  if (state.reason === 'adapter_missing') {
    const resp = await fetch('/h3/remake/install', {method: 'POST'});
    const reply = await resp.json().catch(() => ({}));
    if (resp.status === 451 && typeof openLicence === 'function') { openLicence('h3'); return false; }
    rmkSay(reply.error || T('remake.getting_ready', 'Remake is getting ready. Try again when the download finishes.'), 'warn');
    return false;
  }
  if (state.reason !== 'ok') {
    rmkSay(state.reason === 'h3_missing' || state.reason === 'needs_full'
      ? (state.reason === 'h3_missing' ? T('remake.h3_missing', 'Hailuo H3 Remake needs Hailuo H3. Get it in Models.')
        : T('remake.needs_full', 'Hailuo H3 Remake needs Hailuo H3 Full quality. Choose it in Models.'))
      : state.reason === 'mac_too_small'
      ? T('remake.memory_floor', 'H3 Remake needs a Mac with {n} GB of memory or more.', {n: state.min_gb})
      : state.reason === 'engine_update'
        ? T('remake.engine_update', 'Remake needs an engine update. Update Phosphene and try again.')
        : T('remake.pro_setup', 'Phosphene Pro is still getting ready. Try again shortly.'), 'warn');
    return false;
  }
  return true;
}
