let faceFixPlanRequest = 0;
let faceFixPlanPath = null;
let faceFixPlanTimer = null;
let _h3MemChoicesShownJob = '';
let _imgRamChoicesShownJob = '';
// webapp/js/queue.js — extracted verbatim from the panel page's inline
// script block (slice 3 of docs/ARCHITECTURE.md). ES module: top-level
// declarations are module-private; the publish block at the bottom is
// the module's public surface.
// ============================================================================
// Draft → Finish — re-render this clip at a HIGHER QUALITY, same length
// ============================================================================
// Under fixed tiers "Finish" meant "pick another tier", and a tier bundled the
// canvas WITH the duration — so finishing a 3 s draft at "HQ 5s" silently made
// the clip two seconds longer, and finishing a 10 s draft was not expressible
// at all. With the two axes it means exactly one thing:
//
//     SAME LENGTH. HIGHER QUALITY.
//
// The length is the shot the user judged; changing it would not be a finish, it
// would be a different clip. The canvas is the thing they deferred paying for.
// So the picker lists the CANVASES above the clip's own, at the clip's own
// length, and the button is offered on any clip that has a rung above it — a
// Standard 10 s clip can now be committed to High 10 s, which the old
// draft-only gate had no way to express.
//
// Everything else about the mechanism is unchanged, and has to be: the finish
// render inherits the draft's ACTUAL seed (sidecar `seed_used`, never the `-1`
// the user submitted) along with the prompt, the first frame, the export canvas,
// Turbo and any pinned step count. Change any of those and the user gets a
// different shot, which would make the button a lie.
//
// Mechanically this is still the Load Params pattern: read the clip's sidecar,
// restore it into #genForm, and let the ONE submit path run (it owns the
// double-submit guard, the LoRA-orphan check and the prompt modifiers). The only
// divergences are that the quality is swapped on the way in, and that the form
// is submitted for the user instead of being left for them to press Generate —
// "iterate cheap, then commit" is a single decision, and the restored form is
// still sitting there afterwards to tweak and re-run.

// A cell by EXACT key, legacy keys resolved. h3TierByKey() falls back to the
// first cell when the key is unknown, which is right for a picker but wrong
// here: a clip rendered at a shape this install no longer offers
// (LTX_H3_DENSE_10S turned back off, an older pack) must read as "nothing to
// offer", not as Draft 3s.
function h3TierByKeyExact(key) {
  if (!key) return null;
  const k = h3ResolveTierKey(key);
  return (H3.tiers || []).find(t => t.key === k) || null;
}

// The cells a clip can be finished at: the SAME length, at every canvas above
// the one it was rendered on, that this install can actually render. Server-side
// H3_TIERS stays the single source of truth — this filters, it never invents a
// shape or an eta.
function h3FinishTargets(srcCell) {
  if (!srcCell) return [];
  const order = (H3.qualities || []).map(q => q.key);
  const from = order.indexOf(srcCell.quality);
  if (from < 0) return [];
  return order.slice(from + 1)
    .map(q => h3CellFor(q, srcCell.length))
    .filter(c => c && c.available !== false);
}

// The user's chosen finish CANVAS, sanity-checked against what this install can
// actually render at this clip's length. Order of preference: their persisted
// choice, the server's pin if it has one, then one rung up — which is the same
// instinct the old `hq_5s` default encoded (the cheap next step, never a
// surprise commitment to the most expensive thing on the table).
function h3FinishTierKey(srcCell) {
  const targets = h3FinishTargets(srcCell);
  if (!targets.length) return null;
  let saved = null;
  try { saved = localStorage.getItem('phos_h3_finish_quality'); } catch (e) {}
  for (const q of [saved, H3.finish_quality_default]) {
    if (!q) continue;
    const hit = targets.find(t => t.quality === q);
    if (hit) return hit.key;
  }
  // One rung up — never Fast HD by default: it is a speed recipe on the Draft
  // canvas, offered in the list but not the "finish it properly" instinct.
  return (targets.find(t => !t.fast_hd) || targets[0]).key;
}

function h3FinishSetTier(key) {
  const cell = h3TierByKeyExact(key);
  if (!cell) return;
  try { localStorage.setItem('phos_h3_finish_quality', cell.quality); } catch (e) {}
  // Re-label in place. The clip stays selected — picking a quality is choosing
  // what the button will do, not doing it.
  _syncH3FinishAffordance(findOutputByPath(activePath));
}

// PURE. Given a completed H3 render's sidecar `params` and the tier to finish
// at, return the exact #genForm field→value map that reproduces that clip at
// the new tier — or null when the sidecar isn't a finishable H3 draft.
//
// No DOM, no globals: this is the piece that has to be RIGHT (it is where the
// seed carry-over lives), so it is kept callable in isolation and unit-tested
// against real sidecar shapes.
//
// Every key it emits is in the make_job allowlist — engine, h3_tier,
// h3_quality, h3_length, h3_upscale, h3_steps, mode, prompt, negative_prompt,
// seed, image. A field that isn't in that dict silently no-ops on /queue/add,
// which is the known trap in this codebase; adding a key here means adding it
// there too.
function _h3FinishSteps(v) {
  const n = parseInt(String(v == null ? '' : v), 10);
  return (Number.isFinite(n) && n >= 4 && n <= 30) ? String(n) : 'auto';
}
function h3FinishFieldsFromSidecar(p, tierKey) {
  if (!p || typeof p !== 'object') return null;
  if (p.engine !== 'h3') return null;
  if (!tierKey) return null;
  // The target may be given as a legacy key by an old caller; resolve it, and
  // emit the two axes alongside it so make_job takes the axis path (which wins)
  // rather than re-deriving them from the string.
  const target = h3TierByKeyExact(tierKey);
  if (!target) return null;
  // seed_used is the integer the H3 path resolved and recorded at render time.
  // `seed` is what the user SUBMITTED and is '-1' whenever they left it random,
  // so preferring it would hand the finish render a fresh roll — the exact bug
  // the Manual loadParams fix (b024bb5) had to correct. Same contract here.
  const seedRaw = (p.seed_used != null && String(p.seed_used) !== ''
                   && String(p.seed_used) !== '-1')
    ? p.seed_used
    : p.seed;
  const seed = (seedRaw == null || String(seedRaw) === '') ? '-1' : String(seedRaw);
  // H3 serves t2v and i2v only; anything else in the sidecar is a corrupt or
  // hand-edited file, and t2v is the safe read (a bogus mode would be snapped
  // back server-side anyway, but then the first frame would be silently lost).
  const mode = (p.mode === 'i2v') ? 'i2v' : 't2v';
  const srcQ = p.h3_quality
    || ((typeof h3TierByKeyExact === 'function' && p.h3_tier && h3TierByKeyExact(p.h3_tier)) || {}).quality
    || '';
  const fields = {
    mode: mode,
    engine: 'h3',
    h3_tier: target.key,
    h3_quality: target.quality,
    h3_length: target.length,
    prompt: String(p.prompt || ''),
    negative_prompt: String(p.negative_prompt || ''),
    seed: seed,
    // Export canvas: '' lets the target quality pick its own default (e.g.
    // finishing a Draft whose default was 'off' at Standard/High, or sidecars
    // written before h3_upscale existed).
    h3_upscale: (typeof p.h3_upscale === 'string' && p.h3_upscale
                 && !(p.h3_upscale === 'off' && srcQ && typeof _h3DefaultUpscaleForQuality === 'function'
                      && _h3DefaultUpscaleForQuality(srcQ) === 'off')
                 && !(p.h3_upscale === 'fit_720p' && target.quality === 'native'))
      ? p.h3_upscale : '',
    // The sidecar stores the resolved override as an int, 0 = "the cell's own
    // count" (Auto, which follows the TARGET canvas). Any other count the
    // server accepts (4-30) is a deliberate pin and carries over as-is, even
    // when no pill shows it. High 720p is Fast-only, so it never carries a Best pin.
    h3_steps: (target.quality === 'high_720p') ? 'auto' : _h3FinishSteps(p.h3_steps),
    // The adapters and the framing are part of the recipe being finished.
    // Absent `loras` means the source ran without any: the Finish must clear
    // whatever the picker holds now, not inherit it.
    loras: Array.isArray(p.loras)
      ? p.loras.filter(l => l && l.path)
          .map(l => ({ path: String(l.path),
                       strength: (typeof l.strength === 'number') ? l.strength : 1.0 }))
      : [],
    // Which meaning of "strength" the loras above were written in (H3-03).
    h3_lora_scale_v: Number(p.h3_lora_scale_v) || 0,
    h3_orientation: (p.h3_orientation === 'portrait') ? 'portrait' : 'landscape',
    h3_lora_slot: (p.h3_lora_slot === 'user') ? 'user' : 'turbo',
    // Turbo carries over: a draft judged with the 4-step sampler should be
    // finished with it too, or the Finish render is a different recipe as well
    // as a different canvas. setH3Turbo re-checks availability, so a sidecar
    // from an install that has since lost the files lands on Standard, not on a
    // mode that would fail at queue time.
    // The Speed switch value the clip was made with (Fast = 3-step, or the
    // retired Turbo; Best = the shape's full sampler). setH3Speed re-checks
    // availability: a Fast clip on an install without the adapter lands on Best.
    h3_speed: ((p.h3_profile === 'hp1' || p.h3_profile === 'hp2' || p.h3_profile === 'hp3') || p.h3_fast_hd === true || p.h3_tristep || p.h3_turbo) ? 'fast' : (p.h3_flex ? 'flex' : (p.h3_flex_turbo ? 'flex_turbo' : 'best')),
    // Clean up sound rides with Fast: a clip made with it is remade with it.
    // Absent on sidecars before 4.20 (= leave the current preference alone).
    h3_clean_sound: (p.h3_clean_sound === true || p.h3_clean_sound === false) ? p.h3_clean_sound : null,
    // Face to keep carries over (same person in the finish).
    h3_reference: (typeof p.h3_reference === 'string') ? p.h3_reference : '',
    // References (Pro) carry over too: the same pictures on the same model.
    h3_refs: p.h3_refs === true,
    h3_reference2: (typeof p.h3_reference2 === 'string') ? p.h3_reference2 : '',
    h3_reference3: (typeof p.h3_reference3 === 'string') ? p.h3_reference3 : '',
    // The shot list carries over, and it is safe to: Finish means SAME LENGTH,
    // higher quality, so the window count is identical by construction and
    // entry i still means window i. Dropping it would silently finish a
    // two-beat draft as the same beat twice — the exact bug this control fixes.
    h3_chain_prompts: Array.isArray(p.h3_chain_prompts)
      ? p.h3_chain_prompts.map(x => String(x == null ? '' : x)) : [],
    // First frame. i2v without one is not renderable, so it is carried
    // verbatim; on t2v it is deliberately empty — H3 ignores it and leaving a
    // stale path in the picker would misrepresent what was queued.
    image: (mode === 'i2v' && typeof p.image === 'string') ? p.image : '',
    // The crop framing is part of the recipe (VC-29/H3-01): a face kept by a
    // Top or dragged crop in the draft must be kept in the finish too. Older
    // sidecars predate it — they rendered centred.
    // (Inline, not _cropFocusFromParams: this function stays pure/self-contained.)
    image_crop_focus: ((v) => (isFinite(v) && v >= 0 && v <= 1) ? v : 0.5)(parseFloat(p.image_crop_focus)),
  };
  if (target.quality === 'high_720p') {
    fields.h3_speed = 'fast';
    fields.h3_steps = 'auto';
  }
  if (mode === 'i2v' && !fields.image) return null;
  return fields;
}

function _h3FinishTargetEta(cell, source) {
  if (!cell) return '';
  if (typeof h3CellEta === 'function') {
    const opts = _h3FinishRecipeOpts(cell, source);
    const e = h3CellEta(cell, opts);
    if (e) return e;
  }
  return cell.pro_eta_i2v || cell.pro_eta || cell.eta || '';
}

function _h3FinishRecipeOpts(cell, source) {
  if (!cell) return undefined;
  const r = (source && typeof source.finish_recipe === 'object' && source.finish_recipe) ? source.finish_recipe : source;
  const mode = (r && r.mode != null) ? (r.mode === 'i2v' ? 'i2v' : 't2v') : undefined;
  const hasSpeed = !!(r && (
    r.h3_speed != null || r.h3_tristep != null || r.h3_profile != null
    || r.h3_fast_hd != null || r.h3_turbo != null || r.h3_flex != null || r.h3_flex_turbo != null
  ));
  if (cell.quality === 'high_720p') {
    const opts = { fast: true, flex: false, flexTurbo: false, steps: 'auto', clean: false };
    if (mode != null) opts.mode = mode;
    if (r && (r.h3_reference != null || hasSpeed)) opts.hasReference = Boolean(r.h3_reference);
    if (r && (r.h3_refs != null || hasSpeed)) {
      opts.h3Refs = r.h3_refs === true;
      opts.h3RefsCount = Number(r.h3_refs_count) || (opts.h3Refs ? (1 + (r.h3_reference2 ? 1 : 0) + (r.h3_reference3 ? 1 : 0)) : 0);
    }
    return opts;
  }
  if (!hasSpeed) return mode != null ? { mode } : undefined;
  const spd = (r.h3_speed != null) ? String(r.h3_speed)
    : ((r.h3_profile === 'hp1' || r.h3_profile === 'hp2' || r.h3_profile === 'hp3'
        || r.h3_fast_hd === true || r.h3_tristep || r.h3_turbo)
      ? 'fast' : (r.h3_flex ? 'flex' : (r.h3_flex_turbo ? 'flex_turbo' : 'best')));
  const m = mode || 't2v';
  const triAvail = (typeof h3TriStepState === 'function') ? !!h3TriStepState().available : true;
  const flexAvail = (typeof h3FlexState === 'function') ? !!h3FlexState().available : false;
  const ftAvail = (typeof h3FlexTurboState === 'function') ? !!h3FlexTurboState().available : false;
  const fast = cell.fast_hd
    ? !!(cell.tristep_min != null && triAvail)
    : (spd === 'fast' && cell.tristep_min != null && triAvail);
  const flex = !fast && spd === 'flex' && cell.flex_min != null && flexAvail && (m === 't2v' || m === 'i2v');
  const flexTurbo = !fast && !flex && spd === 'flex_turbo' && cell.flex_turbo_min != null && ftAvail && (m === 't2v' || m === 'i2v');
  const rawSteps = r.h3_steps;
  const steps = (typeof _h3FinishSteps === 'function')
    ? _h3FinishSteps(rawSteps)
    : ((rawSteps != null && String(rawSteps) !== '' && String(rawSteps) !== '0' && /^\d+$/.test(String(rawSteps))) ? String(rawSteps) : 'auto');
  const cleanPref = (typeof r.h3_clean_sound === 'boolean')
    ? r.h3_clean_sound
    : (typeof h3CleanSoundPref === 'function' ? !!h3CleanSoundPref() : false);
  const clean = !!(fast && cleanPref
    && (typeof h3RevoiceState === 'function' ? h3RevoiceState().supported : false)
    && cell.revoice_min != null && cell.revoice_fits !== false);
  const h3Refs = r.h3_refs === true;
  const h3RefsCount = Number(r.h3_refs_count) || (h3Refs ? (1 + (r.h3_reference2 ? 1 : 0) + (r.h3_reference3 ? 1 : 0)) : 0);
  return {
    fast,
    flex,
    flexTurbo,
    mode: m,
    steps,
    clean,
    hasReference: Boolean(r.h3_reference),
    h3Refs,
    h3RefsCount,
  };
}

function _ltxFinishTargetEta(cell, source) {
  if (!cell) return '';
  if (typeof ltxCellEta === 'function') {
    const opts = _ltxFinishRecipeOpts(cell, source);
    const e = ltxCellEta(cell, opts);
    if (e) return e;
  }
  return cell.pro_eta || cell.pro_speed_eta || cell.eta || '';
}

function _ltxFinishRecipeOpts(cell, source) {
  if (!cell || !source) return undefined;
  const r = (typeof source.finish_recipe === 'object' && source.finish_recipe) ? source.finish_recipe : source;
  const opts = {};
  if (r.mode != null) opts.mode = (r.mode === 'i2v') ? 'i2v' : 't2v';
  if (r.has_loras != null) {
    opts.hasLoras = Boolean(r.has_loras);
  } else if (Array.isArray(r.loras)) {
    opts.hasLoras = r.loras.some(l => l && l.path);
  }
  if (r.aspect) opts.aspect = String(r.aspect);
  if (r.schedule_preset != null) opts.schedulePreset = String(r.schedule_preset);
  if (r.pro_speedup_choice != null) opts.proSpeedupChoice = r.pro_speedup_choice;
  if (r.has_character != null) opts.hasCharacter = r.has_character;
  if (r.hdr != null) opts.hasHdr = r.hdr;
  return Object.keys(opts).length ? opts : undefined;
}

// Show/hide + re-label the Finish control for the selected output. Called from
// selectOutput on every selection. Reads o.engine / o.h3_tier, which
// list_outputs() lifts out of the sidecar read it already performs — no fetch
// on the selection path.
function _syncH3FinishAffordance(o) {
  const wrap = document.getElementById('h3FinishWrap');
  if (!wrap) return;
  const label = document.getElementById('h3FinishLabel');
  const btn = document.getElementById('h3FinishBtn');
  const sel = document.getElementById('h3FinishTier');
  const srcTier = (o && o.engine === 'h3') ? h3TierByKeyExact(o.h3_tier) : null;
  const targetKey = srcTier ? h3FinishTierKey(srcTier) : null;
  const target = targetKey ? h3TierByKeyExact(targetKey) : null;
  // Two ways to be uninteresting: not an H3 clip, or an H3 clip already on the
  // top canvas (nothing above it to finish AT). Note the gate is no longer
  // `draft` — Finish means "same length, higher quality", and a Standard 10 s
  // clip has a higher quality to go to just as much as a Draft 3 s one does.
  if (!srcTier || !target) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = '';
  // The eta is the cell's own string from the server — never a number computed
  // here, so the measured wall times stay in one place. The cell's label has
  // its own "·" ("High · 10s"), which is flattened to "High 10s" so the one dot
  // left separates the shape from its cost.
  const name = String(target.label).replace(/\s*·\s*/g, ' ').trim();
  // H3-21: this offered "Finish at Standard 5s · ~6 min" on a Mac without H3
  // at all — the tier/target math above is pure client-side registry lookup,
  // no install check anywhere in it. Clicking only raised a toast AFTER the
  // fact ("Finish needs the Hailuo H3 engine"). Say it up front and route
  // the click at the install card instead of a doomed render attempt.
  const h3NotHere = !(H3 && H3.available);
  const _finEta = (c) => (typeof _h3FinishTargetEta === 'function')
    ? _h3FinishTargetEta(c, o)
    : ((typeof h3CellEta === 'function' && h3CellEta(c)) || (c && (c.pro_eta_i2v || c.pro_eta || c.eta)) || '');
  const targetEta = _finEta(target);
  if (h3NotHere) {
    if (label) label.textContent = T('queue.finish_needs_hailuo_h3', 'Finish · needs Hailuo H3');
    if (btn) {
      btn.title = T('queue.finishing_this_clip_needs_the', 'Finishing this clip needs the Hailuo H3 engine, which ')
                + T('queue.isn_t_installed_on_this', 'isn\'t installed on this Mac. Click for how to set it up.');
      btn.onclick = (ev) => { ev.preventDefault(); openH3InstallCard(); };
    }
  } else {
    if (label) label.textContent = `Finish at ${name} · ${targetEta}`;
    if (btn) {
      btn.title = `Re-render this ${srcTier.quality_label} clip at `
                + `${target.label} (${target.spec}, ${targetEta}) — same `
                + `${target.length_label} length, same prompt, same seed, same `
                + T('queue.first_frame', 'first frame');
      // Restore the normal handler — a prior sync on a different clip (or
      // before H3 finished installing) may have pointed this at the install
      // card instead.
      btn.onclick = () => h3FinishActive();
    }
  }
  if (sel) {
    const opts = h3FinishTargets(srcTier)
      .map(t => `<option value="${escapeHtml(t.key)}"${t.key === target.key ? ' selected' : ''}>`
              + `${escapeHtml(t.label)} · ${escapeHtml(_finEta(t))}</option>`)
      .join('');
    // Only rebuild when the option set actually changed — this runs on every
    // gallery click and blowing away the <select> each time would fight the
    // native dropdown if it happened to be open.
    if (sel.dataset.built !== opts) {
      sel.innerHTML = opts;
      sel.dataset.built = opts;
    }
    sel.value = target.key;
  }
}

// Commit the selected clip at a higher quality. Restores the sidecar into the
// form (Load Params pattern) with ONLY the quality swapped, then submits through
// #genForm's own handler.
async function h3FinishActive() {
  if (!activePath) return;
  const o = findOutputByPath(activePath);
  const srcTier = (o && o.engine === 'h3') ? h3TierByKeyExact(o.h3_tier) : null;
  if (!srcTier) return;                     // button shouldn't be visible
  const targetKey = h3FinishTierKey(srcTier);
  const target = targetKey ? h3TierByKeyExact(targetKey) : null;
  if (!target) return;

  let p = null;
  try {
    const r = await fetch('/sidecar?path=' + encodeURIComponent(activePath));
    if (!r.ok) throw new Error('no sidecar (older output?)');
    const data = await r.json();
    p = data && data.params;
  } catch (e) {
    if (typeof phosToast === 'function') {
      phosToast(T('queue.finish', 'Finish: ') + (e.message || 'failed to read sidecar'), { kind: 'danger' });
    }
    return;
  }
  const fields = h3FinishFieldsFromSidecar(p, target.key);
  if (!fields) {
    if (typeof phosToast === 'function') {
      phosToast('Finish: this clip\'s sidecar is missing what the re-render needs.',
                { kind: 'danger' });
    }
    return;
  }

  // ---- restore into the form -------------------------------------------
  // Leave Image Studio / Train first, or setMode alone looks like a no-op
  // (body[data-workflow] keeps #genForm hidden) — same reason animateFromPhoto
  // calls this.
  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  setMode(fields.mode);
  if (fields.mode === 'i2v') {
    // setMode('i2v') copies the #i2vMode SELECT into the hidden #mode, and
    // that select may still be sitting on 'i2v_clean_audio' from an earlier
    // LTX render. H3 doesn't serve that mode — make_job would silently demote
    // the job to LTX and render the wrong engine at H3 geometry. Pin both,
    // same as loadParams does when restoring an i2v sidecar.
    const i2vSel = document.getElementById('i2vMode');
    if (i2vSel) i2vSel.value = 'i2v';
    document.getElementById('mode').value = 'i2v';
  }
  // setMode() runs _syncEngineForMode(), which re-applies the PERSISTED
  // engine — so the engine has to be forced AFTER it, not before. setEngine
  // re-runs every gate (RAM, install, mode) and returns what it actually
  // landed on; if that isn't h3 the job would silently queue on LTX at H3
  // geometry, so bail loudly instead.
  const engine = (typeof setEngine === 'function') ? setEngine('h3') : 'ltx';
  if (engine !== 'h3') {
    const note = (document.getElementById('engineRowNote') || {}).textContent || '';
    if (typeof phosToast === 'function') {
      phosToast(T('queue.finish_needs_the_hailuo_h3', 'Finish needs the Hailuo H3 engine. ') + note, { kind: 'danger' });
    }
    return;
  }
  document.getElementById('prompt').value = fields.prompt;
  document.getElementById('negative_prompt').value = fields.negative_prompt;
  if (typeof syncAvoidRowFromValue === 'function') {
    try { syncAvoidRowFromValue(); } catch (e) {}
  }
  if (fields.image) {
    // pickerSetImage keeps the preview tile + recent-strip selection in sync
    // with the hidden input. snapAspect:false because the H3 cell owns the
    // geometry (setH3Tier below stamps width/height/frames).
    if (typeof pickerSetImage === 'function') {
      pickerSetImage('image', fields.image, { snapAspect: false });
    } else {
      document.getElementById('image').value = fields.image;
    }
    if (typeof _setCropFocus === 'function') _setCropFocus('image', fields.image_crop_focus);
  }
  if (fields.h3_upscale) {
    if (typeof _h3ApplyUpscaleUi === 'function') _h3ApplyUpscaleUi(fields.h3_upscale);
    else if (typeof setH3Upscale === 'function') setH3Upscale(fields.h3_upscale, { save: false });
  }
  // The source's adapters, not whatever the picker holds now (an empty list
  // clears it), and its framing BEFORE the shape stamps geometry.
  _restoreLoraPicker(fields.loras, fields.h3_lora_scale_v);
  if (typeof setH3Orientation === 'function') setH3Orientation(fields.h3_orientation);
  if (typeof setH3Steps === 'function') setH3Steps(fields.h3_steps);
  // Turbo before the shape: setH3Turbo forces the Steps pills back to 'auto',
  // and setH3Tier below re-reads them when it stamps the resolved count.
  if (typeof setH3Speed === 'function' && fields.h3_speed) setH3Speed(fields.h3_speed);
  if (typeof setH3CleanSound === 'function' && fields.h3_clean_sound != null) setH3CleanSound(fields.h3_clean_sound);
  if (typeof pickerSetImage === 'function' && document.getElementById('h3_reference')) {
    try { pickerSetImage('h3_reference', fields.h3_reference || '', { snapAspect: false }); } catch (e) {}
  }
  if (typeof _h3RefsRestore === "function") _h3RefsRestore(fields.h3_refs, fields.h3_reference2, fields.h3_reference3);
  // Shape LAST of the H3 controls: setH3Tier stamps width/height/frames/steps
  // from the cell table, so anything geometry-related set after it would be
  // fighting the source of truth. The LENGTH inside `fields.h3_tier` is the
  // clip's own — only the quality moved.
  setH3Tier(fields.h3_tier);
  if (fields.h3_upscale) {
    if (typeof _h3ApplyUpscaleUi === 'function') _h3ApplyUpscaleUi(fields.h3_upscale);
    else if (typeof setH3Upscale === 'function') setH3Upscale(fields.h3_upscale, { save: false });
  }
  // And the shot list after the shape, for the same reason it comes after in
  // loadParams: the box count is a property of the length.
  if (typeof setH3ChainPrompts === 'function') {
    try { setH3ChainPrompts(fields.h3_chain_prompts); } catch (e) {}
  }
  // After Turbo and the picker: the slot row re-renders from both and resets
  // itself when there is no conflict.
  if (typeof setH3LoraSlot === 'function') { try { setH3LoraSlot(fields.h3_lora_slot); } catch (e) {} }
  // Seed after the shape for the same reason it comes last in loadParams:
  // nothing downstream may quietly re-randomise it.
  document.getElementById('seed').value = fields.seed;
  if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
  if (typeof updateCustomizeSummary === 'function') { try { updateCustomizeSummary(); } catch (e) {} }
  if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;

  // ---- queue it ---------------------------------------------------------
  // requestSubmit(), not submit(): the latter bypasses the submit listener
  // that owns the double-click guard and the prompt modifiers.
  const form = document.getElementById('genForm');
  if (!form || typeof form.requestSubmit !== 'function') {
    if (typeof phosToast === 'function') {
      phosToast('Finish: form not ready — press Generate.', { kind: 'danger' });
    }
    return;
  }
  if (typeof phosToast === 'function') {
    const _h3FinEta = (typeof _h3FinishTargetEta === 'function') ? _h3FinishTargetEta(target, fields) : ((typeof h3CellEta === 'function' && h3CellEta(target)) || target.pro_eta_i2v || target.pro_eta || target.eta);
    phosToast(`Finishing at ${target.label} · ${_h3FinEta} · seed ${fields.seed}`,
              { kind: 'success' });
  }
  form.requestSubmit();
}

// ============================================================================
// LTX Draft → Finish (VC-18/37) — the mirror of H3's Finish above, built on
// LTX's own two-axis table (BOOT.ltx.qualities/lengths/tiers, VC-28) instead
// of H3's tier keys. Same instinct, same "SAME LENGTH, HIGHER QUALITY"
// contract, same Load-Params-then-submit mechanism — deliberately NOT a
// generic engine-agnostic abstraction over both: H3's shape carries concepts
// (chain_prompts, orientation, a separate lora_scale_v convention, tristep)
// that don't exist on LTX, and forcing a shared function would either drop
// fields silently or grow a pile of H3-only branches inside what looks like
// one LTX-neutral function. Two short, honest functions beat one long,
// engine-guessing one — same trade the tier-chip factory already made
// differently (there, the per-cell SHAPE really is uniform enough to share).
//
// Scope: t2v/i2v only, matching H3's own Finish restriction (line ~126
// above) — Extend and Keyframe don't carry a "same length, higher quality"
// concept the way a fixed-duration T2V/I2V render does.

function ltxTierByKeyExact(key, recipe) {
  if (!key) return null;
  const cell = ((BOOT.ltx || {}).tiers || []).find(t => t.key === key) || null;
  const size = recipe?.sizes?.[key];
  return cell && size ? { ...cell, ...size, picker_size: true } : cell;
}

// The length KEY for a raw frame count — the mirror of ltxCurrentLength()'s
// own lookup, applied to a clip's OWN sidecar frame count instead of the
// live form. null for an off-axis (custom) duration: Finish has nothing to
// offer there, same as it has nothing to offer a length H3's table doesn't
// carry.
function _ltxLengthKeyForFrames(frames) {
  const f = parseInt(String(frames == null ? '' : frames), 10);
  if (!Number.isFinite(f)) return null;
  const hit = ((BOOT.ltx || {}).lengths || []).find(l => Number(l.frames) === f);
  return hit ? hit.key : null;
}

// The cells a clip can be finished at: same length, every quality above the
// one it was rendered at, offered and available on this install.
function ltxFinishTargets(srcCell, recipe) {
  if (!srcCell) return [];
  const order = ((BOOT.ltx || {}).qualities || []).map(q => q.key);
  const from = order.indexOf(srcCell.quality);
  if (from < 0) return [];
  return order.slice(from + 1)
    .map(q => recipe?.sizes?.[q + '_' + srcCell.length]
      ? ltxTierByKeyExact(q + '_' + srcCell.length, recipe) : ltxCellFor(q, srcCell.length))
    .filter(c => c && c.available !== false);
}

function ltxFinishTierKey(srcCell, recipe) {
  const targets = ltxFinishTargets(srcCell, recipe);
  if (!targets.length) return null;
  let saved = null;
  try { saved = localStorage.getItem('phos_ltx_finish_quality'); } catch (e) {}
  const hit = saved && targets.find(t => t.quality === saved);
  return (hit || targets[0]).key;
}

function ltxFinishSetTier(key) {
  const cell = ltxTierByKeyExact(key);
  if (!cell) return;
  try { localStorage.setItem('phos_ltx_finish_quality', cell.quality); } catch (e) {}
  _syncFinishAffordance(findOutputByPath(activePath));
}

// PURE — same contract as h3FinishFieldsFromSidecar: given a completed LTX
// render's sidecar params and the tier to finish at, the exact #genForm
// field→value map that reproduces the clip at the new quality, or null when
// the sidecar isn't a finishable LTX t2v/i2v draft.
function ltxFinishFieldsFromSidecar(p, tierKey, recipe) {
  if (!p || typeof p !== 'object') return null;
  if (p.engine && p.engine !== 'ltx') return null;
  if (!tierKey) return null;
  const target = ltxTierByKeyExact(tierKey, recipe);
  if (!target) return null;
  // Codex UI-2: only a plain t2v/i2v draft has a "same shot, more detail"
  // re-render. Every other mode (keyframe, extend, a2v, i2v_clean_audio,
  // remix...) used to fall through to 't2v' here, so Finish on a Keyframe
  // clip queued a text-to-video that threw its keyframe images away.
  // No recorded mode = an old t2v sidecar.
  if (p.mode && p.mode !== 't2v' && p.mode !== 'i2v') return null;
  const mode = (p.mode === 'i2v') ? 'i2v' : 't2v';
  // Codex UI-3: the source's orientation is part of the recipe. Finish used
  // whatever the FORM's aspect was (a landscape clip finished as portrait when
  // the form was left on Portrait). Read it off the clip's own canvas.
  const sw = Number(p.width) || 0, sh = Number(p.height) || 0;
  const aspect = !(sw > 0 && sh > 0) ? (target.picker_size ? 'landscape' : '')
    : (sw === sh) ? 'square'
    : (sh > sw) ? ((Math.abs(sw / sh - 0.8) < 0.02) ? 'portrait_4_5' : 'vertical')
    : 'landscape';
  // Same seed contract as H3's Finish and Manual's own loadParams: the
  // RESOLVED seed_used, never '-1' (which would hand the finish render a
  // fresh roll of the dice instead of the same shot at more detail).
  const seedRaw = (p.seed_used != null && String(p.seed_used) !== ''
                   && String(p.seed_used) !== '-1')
    ? p.seed_used
    : p.seed;
  const seed = (seedRaw == null || String(seedRaw) === '') ? '-1' : String(seedRaw);
  const fields = {
    mode, engine: 'ltx',
    quality: target.quality,
    length: target.length,
    width: target.width, height: target.height, frames: target.frames,
    prompt: String(p.prompt || ''),
    negative_prompt: String(p.negative_prompt || ''),
    seed,
    // The export pass and the speed dial are part of the recipe: a draft
    // judged with turbo, or with a 720p fit export, should be finished with
    // the same choices — a Finish that silently dropped them would be a
    // different recipe as well as a different canvas.
    upscale: (typeof p.upscale === 'string' && p.upscale) ? p.upscale : '',
    upscale_method: (typeof p.upscale_method === 'string' && p.upscale_method) ? p.upscale_method : '',
    aspect,
    accel: (typeof p.accel === 'string' && p.accel) ? p.accel : 'off',
    image: (mode === 'i2v' && typeof p.image === 'string') ? p.image : '',
    // The crop framing is part of the recipe (VC-29/H3-01): a face kept by a
    // Top or dragged crop in the draft must be kept in the finish too. Older
    // sidecars predate it — they rendered centred.
    // (Inline, not _cropFocusFromParams: this function stays pure/self-contained.)
    image_crop_focus: ((v) => (isFinite(v) && v >= 0 && v <= 1) ? v : 0.5)(parseFloat(p.image_crop_focus)),
    loras: Array.isArray(p.loras)
      ? p.loras.filter(l => l && l.path)
          .map(l => ({ path: String(l.path),
                       strength: (typeof l.strength === 'number') ? l.strength : 1.0 }))
      : [],
  };
  if (target.quality === 'high_720p') {
    fields.h3_speed = 'fast';
    fields.h3_steps = 'auto';
  }
  if (mode === 'i2v' && !fields.image) return null;
  return fields;
}

// Show/hide + re-label the shared Finish control for an LTX clip. Mirrors
// _syncH3FinishAffordance exactly — same wrap/label/button/select ids, one
// toolbar slot shared by both engines (dispatched by _syncFinishAffordance
// below), because "commit this draft at higher quality" is one user concept
// regardless of which engine rendered the draft.
function _syncLtxFinishAffordance(o) {
  const wrap = document.getElementById('h3FinishWrap');
  if (!wrap) return false;
  const label = document.getElementById('h3FinishLabel');
  const btn = document.getElementById('h3FinishBtn');
  const sel = document.getElementById('h3FinishTier');
  const lengthKey = o ? _ltxLengthKeyForFrames(o.frames) : null;
  const srcTier = (o && o.engine === 'ltx' && lengthKey && _ltxFinishableMode(o.mode))
    ? ltxCellFor(o.quality, lengthKey) : null;
  const targetKey = srcTier ? ltxFinishTierKey(srcTier, o.finish_recipe) : null;
  const target = targetKey ? ltxTierByKeyExact(targetKey, o.finish_recipe) : null;
  if (!srcTier || !target) return false;
  wrap.style.display = '';
  const name = String(target.label).replace(/\s*·\s*/g, ' ').trim();
  const _ltxEta = (c) => (typeof _ltxFinishTargetEta === 'function')
    ? _ltxFinishTargetEta(c, o)
    : ((typeof ltxCellEta === 'function' && ltxCellEta(c)) || (c && (c.pro_eta || c.pro_speed_eta || c.eta)) || '');
  const ltxTargetEta = _ltxEta(target);
  if (label) label.textContent = `Finish at ${name} · ${ltxTargetEta}`;
  if (btn) {
    btn.title = `Re-render this ${srcTier.quality_label} clip at `
              + `${target.label} (${target.delivered_spec || target.spec}, ${ltxTargetEta}) — same `
              + `${target.length_label} length, same prompt, same seed`;
    btn.onclick = ltxFinishActive;
  }
  if (sel) {
    const opts = ltxFinishTargets(srcTier, o.finish_recipe)
      .map(t => `<option value="${escapeHtml(t.key)}"${t.key === target.key ? ' selected' : ''}>`
              + `${escapeHtml(t.label)} · ${escapeHtml(_ltxEta(t))}</option>`)
      .join('');
    if (sel.dataset.built !== opts) {
      sel.innerHTML = opts;
      sel.dataset.built = opts;
    }
    sel.value = target.key;
    sel.onchange = () => ltxFinishSetTier(sel.value);
  }
  return true;
}

// UI-2: the modes LTX Finish can re-render (see ltxFinishFieldsFromSidecar).
// An output with no recorded mode is an old t2v clip.
function _ltxFinishableMode(mode) {
  return !mode || mode === 't2v' || mode === 'i2v';
}

// One toolbar slot, two engines. Tries H3 first (unchanged), then LTX; a
// clip that is neither hides the control. `btn.onclick`/`sel.onchange` are
// re-pointed by whichever branch matches so the SAME button always commits
// whatever is currently labelled on it — never a stale handler left over
// from the previously selected clip's engine.
function _syncFinishAffordance(o) {
  if (o && o.engine === 'h3') {
    const btn = document.getElementById('h3FinishBtn');
    const sel = document.getElementById('h3FinishTier');
    if (btn) btn.onclick = h3FinishActive;
    if (sel) sel.onchange = () => h3FinishSetTier(sel.value);
    _syncH3FinishAffordance(o);
    return;
  }
  if (_syncLtxFinishAffordance(o)) return;
  const wrap = document.getElementById('h3FinishWrap');
  if (wrap) wrap.style.display = 'none';
}

// Commit the selected LTX clip at a higher quality — the mirror of
// h3FinishActive, restoring through the same Load-Params-then-submit path.
async function ltxFinishActive() {
  if (!activePath) return;
  const o = findOutputByPath(activePath);
  const lengthKey = o ? _ltxLengthKeyForFrames(o.frames) : null;
  const srcTier = (o && o.engine === 'ltx' && lengthKey && _ltxFinishableMode(o.mode))
    ? ltxCellFor(o.quality, lengthKey) : null;
  if (!srcTier) return;                     // button shouldn't be visible
  const targetKey = ltxFinishTierKey(srcTier, o.finish_recipe);
  const target = targetKey ? ltxTierByKeyExact(targetKey, o.finish_recipe) : null;
  if (!target) return;

  let p = null;
  try {
    const r = await fetch('/sidecar?path=' + encodeURIComponent(activePath));
    if (!r.ok) throw new Error('no sidecar (older output?)');
    const data = await r.json();
    p = data && data.params;
  } catch (e) {
    if (typeof phosToast === 'function') {
      phosToast(T('queue.finish', 'Finish: ') + (e.message || 'failed to read sidecar'), { kind: 'danger' });
    }
    return;
  }
  if (o.path && activePath !== o.path) return;
  const fields = ltxFinishFieldsFromSidecar(p, target.key, o.finish_recipe);
  if (!fields) {
    if (typeof phosToast === 'function') {
      phosToast('Finish: this clip\'s sidecar is missing what the re-render needs.',
                { kind: 'danger' });
    }
    return;
  }

  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  setMode(fields.mode);
  if (fields.mode === 'i2v') {
    const i2vSel = document.getElementById('i2vMode');
    if (i2vSel) i2vSel.value = 'i2v';
    document.getElementById('mode').value = 'i2v';
  }
  // setMode() re-applies the persisted engine via _syncEngineForMode(), so
  // LTX has to be forced AFTER it — same ordering reason h3FinishActive
  // forces 'h3' after setMode() above.
  const engine = (typeof setEngine === 'function') ? setEngine('ltx') : 'ltx';
  if (engine !== 'ltx') {
    const note = (document.getElementById('engineRowNote') || {}).textContent || '';
    if (typeof phosToast === 'function') {
      phosToast(T('queue.finish_needs_the_ltx_engine', 'Finish needs the LTX engine. ') + note, { kind: 'danger' });
    }
    return;
  }
  document.getElementById('prompt').value = fields.prompt;
  document.getElementById('negative_prompt').value = fields.negative_prompt;
  if (typeof syncAvoidRowFromValue === 'function') { try { syncAvoidRowFromValue(); } catch (e) {} }
  if (fields.image) {
    if (typeof pickerSetImage === 'function') {
      pickerSetImage('image', fields.image, { snapAspect: false });
    } else {
      document.getElementById('image').value = fields.image;
    }
    if (typeof _setCropFocus === 'function') _setCropFocus('image', fields.image_crop_focus);
  }
  // Adapters before the shape, same ordering h3FinishActive uses.
  if (target.picker_size) {
    // A previous selection in Manual must not leak into Finish. Restore the
    // source's cast and voice before rebuilding its quality preset.
    const cast = p.character_ids || (p.character_id ? [p.character_id] : []);
    if (typeof applyCharacterSelections === 'function') applyCharacterSelections(cast);
    const voice = document.getElementById('renderVoice');
    if (voice) voice.value = p.voice_id || (p.voice_phrases?.length ? 'inherit' : 'default');
    const method = document.getElementById('renderVoiceMethod');
    if (method) method.value = p.voice_method || 'voice_pass';
    const noVoice = document.getElementById('noVoice');
    if (noVoice) noVoice.checked = !!p.no_voice;
    if (p.voice_id && p.voice_adapter) fields.loras = fields.loras.filter(l => l.path !== p.voice_adapter);
  }
  _restoreLoraPicker(fields.loras);
  const accelEl = document.getElementById('accel');
  if (accelEl) accelEl.value = fields.accel;
  // UI-3: the source's orientation BEFORE the shape — setQuality() (called by
  // _ltxApplyShape) derives width/height from the form's #aspect.
  if (fields.aspect && typeof setAspect === 'function') setAspect(fields.aspect);
  // Shape LAST of the LTX controls — _ltxApplyShape is the one place the
  // form's LTX shape is written, so anything geometry-related set after it
  // would be fighting the source of truth. Quality AND length together,
  // not setLtxQuality() alone: that reads the form's CURRENT length, which
  // may not be this clip's.
  if (typeof _ltxApplyShape === 'function') _ltxApplyShape(target.quality, target.length);
  // UI-3: the export row AFTER the shape — setQuality() re-arms the target
  // preset's own upscale default, which silently dropped the clip's export
  // (a 720p-exported draft finished with export off). Method rides along.
  if (fields.upscale && typeof setUpscale === 'function') setUpscale(fields.upscale);
  if (fields.upscale_method && typeof setUpscaleMethod === 'function') setUpscaleMethod(fields.upscale_method);
  if (target.picker_size) {
    setSchedPreset(p.schedule_preset || '');
    setI2vRefMode(p.i2v_reference_mode || 'anchor');
    setTemporalMode(p.long_mode === 'windows' ? 'windows' : p.temporal_mode || 'native');
    document.getElementById('hdr').value = p.hdr ? 'on' : 'off';
    document.getElementById('crisperToggle').checked = !!p.crisper_detail;
    globalThis.crisperRender?.(true);
    document.getElementById('pro_speedup_choice').value = p.pro_speedup_choice || 'on';
    document.getElementById('pro_fast_draft').value = p.pro_fast_draft || 'off';
    refreshLtxPickerSizes({force: true, finishTarget: target});
  }
  document.getElementById('seed').value = fields.seed;
  if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
  if (typeof updateCustomizeSummary === 'function') { try { updateCustomizeSummary(); } catch (e) {} }
  if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;

  const form = document.getElementById('genForm');
  if (!form || typeof form.requestSubmit !== 'function') {
    if (typeof phosToast === 'function') {
      phosToast('Finish: form not ready — press Generate.', { kind: 'danger' });
    }
    return;
  }
  if (typeof phosToast === 'function') {
    const _ltxFinEta = (typeof _ltxFinishTargetEta === 'function')
      ? _ltxFinishTargetEta(target, target.picker_size ? o : fields)
      : ((typeof ltxCellEta === 'function' && ltxCellEta(target)) || target.pro_eta || target.eta);
    phosToast(`Finishing at ${target.label} · ${_ltxFinEta} · seed ${fields.seed}`,
              { kind: 'success' });
  }
  form.requestSubmit();
}

// Modes H3 can serve. Thin wrapper over the registry so the H3-specific code
// below (and anything else that grew to call this) keeps working unchanged.
function _h3ServesMode(mode) {
  return engineServesMode(engineById('h3'), mode);
}

function setEngine(engine, opts) {
  if (engine === 'music') { audioModeSet('compose'); workflowSwitch('audio'); return; }
  // Re-grey after this switch lands, clicked or not (loading a clip's
  // settings switches engine with no click; capabilities.js).
  if (typeof capSyncSoon === 'function') capSyncSoon();
  opts = opts || {};
  const fallback = defaultEngine();
  const note = document.getElementById('engineRowNote');
  let e = engineById(engine);
  let target = e ? e.id : fallback.id;
  let reason = '';

  // ---- gates ---------------------------------------------------------------
  // Every one of these is re-run server-side in make_job. This copy exists so
  // the UI can say WHY, not so it can decide.
  if (e && !e.builtin) {
    const st = engineStatus(e);
    if (st.announced) {
      target = fallback.id;
      reason = e.label + T('queue.isn_t_released_yet', " isn't released yet.");
    } else if (!st.capable) {
      target = fallback.id;
      // The lowest lane's floor, not the bf16 one and not a literal 64.
      reason = e.label + ' needs '
             + (st.ram_floor_gb || st.min_ram_gb || 36) + T('queue.gb_unified_memory', ' GB unified memory.');
    } else if (!st.available && st.preparing) {
      target = fallback.id;
      reason = e.label + T('queue.is_getting_ready_on_this', ' is getting ready on this Mac. Rendering on ') + fallback.label + ' meanwhile.';
    } else if (!st.available) {
      target = fallback.id;
      // Distinguish "you never installed this" from "you DID install this and
      // something broke it". Telling a user with 75 GB of H3 weights on disk
      // that H3 "isn't installed" is the v3.4.0 regression report, verbatim.
      // A third case joined them: the Mac whose only gap is the local Q8
      // engine build. The server writes that sentence; do not paraphrase it.
      reason = st.needs_q8_dit
        ? (st.ram_note || (e.label + T('queue.needs_a_one_time_setup', ' needs a one-time setup step to fit this Mac\u2019s memory.')))
        : st.repairable
        ? e.label + T('queue.needs_repair_your_weights_are', ' needs repair — your weights are still on disk. Click the chip.')
        : e.label + T('queue.isn_t_installed_yet', " isn't installed yet.");
    } else if (!engineServesMode(e, currentMode)) {
      target = fallback.id;
      reason = e.label + ' renders ' + (e.serves_label || 'other modes')
             + T('queue.only_back_on', ' only — back on ') + fallback.label + T('queue.for_this_mode', ' for this mode.');
    } else if (currentMode === 'i2v' && st.first_frame === false) {
      target = fallback.id;
      reason = e.label + T('queue.cannot_start_from_your_picture', ' cannot start from your picture in this version. Update Phosphene to use Image mode.');
    } else if (H3_MODE_CAP[currentMode] && st[H3_MODE_CAP[currentMode]] === false) {
      // 4.19 modes ride on runner flags an older H3 pack does not have.
      target = fallback.id;
      reason = (H3_MODE_LABEL[currentMode] || currentMode) + T('queue.needs_a_hailuo_h3_update', ' needs a Hailuo H3 update. ')
             + distText(T('queue.press_update_in_pinokio_using', 'Press Update in Pinokio (your downloads stay). Using '),
                        T('queue.phosphene_installs_it_using', 'Phosphene installs it by itself; if this stays, quit and reopen Phosphene. Using '))
             + fallback.label + T('queue.for_now', ' for now.');
    }
  }
  if (target !== (e || {}).id) e = engineById(target) || fallback;

  const inp = document.getElementById('engine');
  if (inp) inp.value = target;
  // The fold rules (`body:not([data-engine="ltx"]) [data-ltx-only]`) and the
  // --eng-* accent variables both key off this one attribute, and both are
  // emitted from the same ENGINES table that produced `target`.
  document.body.dataset.engine = target;
  if (note) { note.textContent = reason; note.hidden = !reason; }
  // The keyframe hint and the Extend/Add-sound panels speak per engine.
  if (currentMode === 'keyframe' && typeof setKeyframeMode === 'function') {
    try { setKeyframeMode(window._kfMode); } catch (e) {}
  }
  if (typeof syncH3MediaModeUi === 'function') { try { syncH3MediaModeUi(); } catch (e) {} }
  renderEngineSwitch();
  try { syncModeStripToEngine(); } catch (e) {}

  // ---- surface swap --------------------------------------------------------
  // Each engine's registry row NAMES the elements it owns, so this is generic:
  // hide every engine's strip and standing hint, then reveal the active one's.
  // An engine with no `strip` (LTX) is left alone — its strip visibility
  // belongs to _applyCharacterQualityStripVisibility, which has to choose
  // between the default and character strips.
  ENGINES.forEach(x => {
    if (x.strip) {
      const s = document.getElementById(x.strip);
      if (s) s.hidden = (x.id !== target);
    }
    if (x.hint) {
      const h = document.getElementById(x.hint);
      if (h) h.hidden = (x.id !== target);
    }
  });
  const qLabel = document.getElementById('qualityLabelName');
  if (qLabel) qLabel.textContent = e.strip_label || 'Quality';
  if (target === 'h3') {
    renderH3Axes();
    setH3Tier((document.getElementById('h3_tier') || {}).value || H3.default_tier, { syncUpscale: true });
    if (typeof _h3ApplyUpscaleUi === 'function') {
      _h3ApplyUpscaleUi((document.getElementById('h3_upscale') || {}).value
                        || H3.default_upscale || 'fit_720p');
    } else {
      setH3Upscale((document.getElementById('h3_upscale') || {}).value
                   || H3.default_upscale || 'fit_720p', { save: false });
    }
    setH3Steps((document.getElementById('h3_steps') || {}).value || 'auto');
    // Paints the Speed switch and writes #h3_tristep / #h3_turbo from it.
    renderH3Turbo();
    // After the shape, because the number of window boxes IS the shape.
    renderH3WindowPrompts();
    // LTX post-processing doesn't run on an H3 render (make_job neutralises
    // all three server-side). Mirror that in the UI or the derived line lies:
    // it was reading "768×448 → 1280×720 fit" for a render that ships 768×448.
    if (typeof setUpscale === 'function') { try { setUpscale('off'); } catch (e) {} }
    if (typeof setAccel === 'function') { try { setAccel('off'); } catch (e) {} }
    if (typeof setTemporalMode === 'function') { try { setTemporalMode('native'); } catch (e) {} }
  } else {
    // Coming back from H3: its frame counts live on the 17n+5 grid (124, 243),
    // which LTX rejects — it needs 8k+1. Snap on the way out so the field the
    // user is now looking at is a value LTX will actually accept, and the
    // bound Duration stays truthful.
    //
    // ...unless One Shot is open. Its Length strip is FOLDED, so the user
    // cannot see that H3's tier just wrote 73 into #frames, and cannot fix
    // it: an LTX → H3 → LTX round trip left the folded length on "3s". A
    // shot IS the length there, so the LTX length the user had goes back
    // exactly as it was (the hidden #ltx_length is H3's one field it never
    // touches) instead of being snapped from H3's number.
    if (typeof snapFramesTo8kPlus1 === 'function') {
      try { snapFramesTo8kPlus1(); } catch (e) {}
    }
    // Coming from H3 (e.g. H3 15s -> 361f): snap off-axis frame counts to the
    // nearest offered LTX length chip so the LTX Quality chips don't all turn
    // into `custom` and 1080p stays visible.
    {
      const _fEl = document.getElementById('frames');
      const _dEl = document.getElementById('duration');
      const _lEl = document.getElementById('ltx_length');
      const _curF = parseInt((_fEl || {}).value, 10);
      const _bootLtx = (typeof BOOT !== 'undefined' && BOOT && BOOT.ltx) || {};
      const _curQ = (document.getElementById('quality') || {}).value || _bootLtx.default_quality || 'balanced';
      const _allLens = (_bootLtx.lengths || []).filter(l => l && l.offered !== false);
      const _eligibleLens = _allLens.filter(l => !Array.isArray(l.qualities) || !l.qualities.length || l.qualities.includes(_curQ));
      const _pool = _eligibleLens.length ? _eligibleLens : _allLens;
      if (_pool.length && Number.isFinite(_curF) && !_pool.some(l => Number(l.frames) === _curF)) {
        // Prefer nearest offered length; on a tie, prefer the shorter length so 1080p stays within its 10s limit.
        let best = _pool[0];
        let bestDiff = Math.abs(Number(best.frames) - _curF);
        for (const cand of _pool.slice(1)) {
          const d = Math.abs(Number(cand.frames) - _curF);
          if (d < bestDiff || (d === bestDiff && Number(cand.frames) < Number(best.frames))) {
            best = cand;
            bestDiff = d;
          }
        }
        if (_fEl) _fEl.value = String(best.frames);
        if (_dEl) _dEl.value = String(best.seconds);
        if (_lEl) _lEl.value = String(best.key);
      }
    }
    // Re-sync LTX's canvas dimensions from the active quality + orientation:
    // H3 stamped its own canvas (e.g. 1024×576) into the shared #width/#height
    // inputs, and applyQuality() below only resets #steps.
    {
      const _qNow = (document.getElementById('quality') || {}).value
        || ((typeof BOOT !== 'undefined' && BOOT && BOOT.ltx && BOOT.ltx.default_quality) || 'balanced');
      const _preset = (typeof QUALITY_PRESETS === 'object' && QUALITY_PRESETS) ? QUALITY_PRESETS[_qNow] : null;
      const _wEl = document.getElementById('width');
      const _hEl = document.getElementById('height');
      const _aEl = document.getElementById('aspect');
      if (_preset && _wEl && _hEl) {
        if (_qNow === 'quick') {
          _wEl.value = String(_preset.w);
          _hEl.value = String(_preset.h);
        } else {
          let _asp = (_aEl && _aEl.value) || 'landscape';
          if (_qNow === '1080p' && _asp !== 'vertical') {
            _asp = 'landscape';
            if (_aEl) _aEl.value = _asp;
          }
          const _dims = (typeof _aspectDims === 'function')
            ? _aspectDims(_asp, _qNow)
            : { w: (_asp === 'vertical' ? _preset.h : _preset.w),
                h: (_asp === 'vertical' ? _preset.w : _preset.h) };
          _wEl.value = String(_dims.w);
          _hEl.value = String(_dims.h);
          if (typeof rememberLtxPickerSize === 'function') rememberLtxPickerSize();
        }
      }
    }
    // ...and give LTX its own step count back. H3 writes its tuned count (9)
    // or a pinned Steps pill (12/16/20) into the SHARED #steps field, and
    // Load Params of an H3 or High clip restores one too; LTX's distilled
    // lane runs exactly 8 and the server used to refuse anything else (fleet
    // 4.17.4: "steps=9 is above the 8-step distilled schedule", 113 failed
    // renders). make_job clamps it now as well — this keeps the form honest.
    if (typeof applyQuality === 'function') {
      try { applyQuality(); } catch (e) {}
    }
    // Give the active quality preset its upscale back (H3 forced it off).
    if (typeof setUpscale === 'function' && typeof QUALITY_PRESETS === 'object') {
      const _qp = QUALITY_PRESETS[(document.getElementById('quality') || {}).value];
      if (_qp) { try { setUpscale(_qp.upscale || 'off'); } catch (e) {} }
    }
    // LTX's own two strips, the mirror of the renderH3Axes() call above.
    if (typeof renderTierAxes === 'function') {
      try { renderTierAxes('ltx'); } catch (e) {}
    }
    if (typeof proSpeedRefreshSelection === 'function') {
      try { proSpeedRefreshSelection(); } catch (e) {}
    }
    if (typeof _applyCharacterQualityStripVisibility === 'function') {
      // Restore whichever LTX strip the current selection calls for.
      try { _applyCharacterQualityStripVisibility(); } catch (e) {}
    }
  }
  if (opts.persist !== false) {
    try { localStorage.setItem(H3_ENGINE_LS_KEY, target); } catch (e) {}
  }
  if (typeof updatePromptPlaceholder === 'function') {
    try { updatePromptPlaceholder(); } catch (e) {}
  }
  try { _syncEnginePromptTools(); } catch (e) {}
  // The LoRA picker is SHARED by the video engines and each has its own
  // library, so an engine switch re-points it, re-filters it and re-serializes
  // the hidden field (the lane guard). Last, after the surface swap, so it
  // reads the engine this call actually settled on rather than the one that
  // was requested — a gate may have bounced it back to the built-in.
  try { _syncLoraPickerForEngine(); } catch (e) {}
  if (typeof characterSyncReferences === 'function') characterSyncReferences();
  return target;
}

// The LTX length the user had before an engine round trip, put back from the
// hidden #ltx_length — the one length field H3's shape writer never touches.
// Only called while One Shot has the Length strip folded (see setEngine); on
// the open strip the snap-to-8k+1 path stays, because there the user can see
// the number and choose.
function restoreFoldedLtxLength() {
  const key = (document.getElementById('ltx_length') || {}).value
           || (BOOT.ltx || {}).default_length || '5s';
  const hit = ((BOOT.ltx || {}).lengths || []).find(l => l.key === key);
  if (!hit || !Number.isFinite(Number(hit.frames))) return false;
  const frames = document.getElementById('frames');
  const duration = document.getElementById('duration');
  if (frames) frames.value = hit.frames;
  if (duration) duration.value = framesToDuration(Number(hit.frames));
  return true;
}

// The composer tools that SURVIVE an engine switch but change meaning across
// it. Everything else in that strip is folded by a data-<engine>-only rule and
// needs no JS at all — this exists only for the one control whose mechanism
// differs per engine rather than existing on one engine.
//
// "No music": both engines volunteer a score and neither lets you strip one
// afterwards, so the control is right on both. What it DOES differs — LTX gets
// a prose audio directive, H3 gets `non_diegetic_music: N/A`, its trained field
// value (H3_PROMPTING_GUIDE §2.5). The tooltip has to follow the mechanism or
// it describes a render that isn't happening; both strings live on the element
// as data-title-* so the copy stays in the markup with the control.
function _syncEnginePromptTools() {
  const eng = (document.body.dataset.engine || ENGINE_DEFAULT);
  const pill = document.getElementById('noMusicPill');
  if (pill) {
    const t = pill.getAttribute('data-title-' + eng)
           || pill.getAttribute('data-title-ltx');
    if (t) pill.title = t;
  }
  // H3-07: #h3PromptHelper isn't registered as any engine's `strip`/`hint`
  // (the generic ENGINES.forEach toggle in setEngine), so it needs its own
  // switch here — the one place both engines' prompt-tool state already
  // gets reconciled on every engine change.
  const helper = document.getElementById('h3PromptHelper');
  if (helper) helper.hidden = (eng !== 'h3');
  const promptEl = document.getElementById('prompt');
  if (promptEl) {
    // Plain dialogue on H3: server-side plain_dialogue() formats Name: line automatically. The short
    // placeholder and the Prompt "?" text are one function's (characters.js updatePromptPlaceholder).
    if (typeof updatePromptPlaceholder === 'function') { try { updatePromptPlaceholder(); } catch (e) {} }
  }
  if (eng === 'h3' && typeof h3SyncPromptHelper === 'function') {
    try { h3SyncPromptHelper(); } catch (e) {}
  }
}

function currentEngine() {
  return (document.getElementById('engine') || {}).value || ENGINE_DEFAULT;
}

// Called from setMode(). Re-applies the user's PERSISTED engine choice rather
// than whatever is currently selected, so the snap-back is temporary: flipping
// Text → FFLF drops to the built-in engine with a note, and flipping back to
// Text restores the user's choice instead of silently leaving them on the
// other engine. setEngine() re-runs every gate, so an unsupported mode still
// lands on the built-in. An engine that has since left the registry (an old
// localStorage value, a preview flag turned back off) falls through to the
// default rather than resolving to nothing.
function _syncEngineForMode() {
  const want = _savedVideoEngine();
  setEngine(engineById(want) ? want : _preferredAvailableEngine(), { persist: false });
}

// /status carries a fresh h3 block every tick, so an install finishing in the
// Pinokio sidebar unlocks the engine without a panel restart (same contract
// the Q8 download already has with the High pill).
function updateH3Availability(s) {
  const next = s && s.h3;
  if (!next) return;
  const changed = (next.available !== H3.available)
               || (next.capable !== H3.capable)
               || (next.first_frame !== H3.first_frame)
               // `chain` gates the 10 s / 15 s tiers, so the strip has to be
               // re-rendered when an H3 pack update brings --chain-windows in.
               || (next.chain !== H3.chain)
               // `chain_prompts` gates the Per-window prompts control AND the
               // sentence on the chained cells, so a pack update that brings
               // --chain-prompts in has to re-render both without a reload.
               || (next.chain_prompts !== H3.chain_prompts)
               // 4.19: an H3 runner update brings Keyframes / Extend /
               // Lip-sync / Add sound in without a reload.
               || (next.keyframes !== H3.keyframes)
               || (next.extend !== H3.extend)
               || (next.audio_drive !== H3.audio_drive)
               || (next.video_to_audio !== H3.video_to_audio)
               // Install→repair→install flips the pill's copy and the models
               // card even when `available` itself hasn't moved yet.
               || (next.repairable !== H3.repairable)
               || (next.preparing !== H3.preparing)
               || (next.reason !== H3.reason)
               // Turbo's release adapter may arrive from inside the panel, so
               // this turns the dashed pill live as soon as it lands.
               || (((next.turbo || {}).available) !== ((H3.turbo || {}).available))
               || (((next.turbo || {}).supported) !== ((H3.turbo || {}).supported))
               // Same for the Draft's fast 3-step adapter.
               || (((next.tristep || {}).available) !== ((H3.tristep || {}).available))
               || (((next.tristep || {}).supported) !== ((H3.tristep || {}).supported))
               // And for lightx2v v1.3 (Best on High): built from inside the panel.
               || (((next.v13 || {}).available) !== ((H3.v13 || {}).available))
               || (((next.v13 || {}).supported) !== ((H3.v13 || {}).supported))
               || (((next.v13 || {}).download || {}).status !== ((H3.v13 || {}).download || {}).status)
               // And for Pika H3 Flex (the third Speed choice).
               || (((next.flex || {}).available) !== ((H3.flex || {}).available))
               || (((next.flex || {}).supported) !== ((H3.flex || {}).supported))
               || (((next.flex || {}).download || {}).status !== ((H3.flex || {}).download || {}).status)
               // And H3 Flex Turbo: a finished download must flip the form's
               // h3_flex_turbo to 1 without another click.
               || (((next.flex_turbo || {}).available) !== ((H3.flex_turbo || {}).available))
               || (((next.flex_turbo || {}).supported) !== ((H3.flex_turbo || {}).supported))
               || (((next.flex_turbo || {}).download || {}).status !== ((H3.flex_turbo || {}).download || {}).status)
               // And the two Pro drafts: add-on setup/restart transitions and adapter download.
               || (((next.drafts || {}).available) !== ((H3.drafts || {}).available))
               || (((next.drafts || {}).addon) !== ((H3.drafts || {}).addon))
               || (((next.drafts || {}).downloaded) !== ((H3.drafts || {}).downloaded))
               || (((next.drafts || {}).upgrade_available) !== ((H3.drafts || {}).upgrade_available))
               || (((next.drafts || {}).installing) !== ((H3.drafts || {}).installing))
               || ((((next.drafts || {}).pro_setup || {}).state) !== (((H3.drafts || {}).pro_setup || {}).state))
               || ((((next.drafts || {}).pro_setup || {}).reason) !== (((H3.drafts || {}).pro_setup || {}).reason))
               || ((next.tiers || []).length !== (H3.tiers || []).length)
               || ((next.tiers || []).map(t => [t.key, t.pro_eta_min, t.pro_flex_turbo_min, t.pro_flex_turbo_fastest_min, t.pro_best_min_i2v].join(':')).join('|')
                   !== (H3.tiers || []).map(t => [t.key, t.pro_eta_min, t.pro_flex_turbo_min, t.pro_flex_turbo_fastest_min, t.pro_best_min_i2v].join(':')).join('|'))
               || (JSON.stringify((next.pro_profile || {}).streamed_shapes || null)
                   !== JSON.stringify((H3.pro_profile || {}).streamed_shapes || null));
  // BOTH bindings, and they must stay the same object: the H3-specific code
  // reads `H3` on nearly every line, the registry reads the probe map. A
  // divergence here is a switcher showing "not installed" over a working
  // engine (or worse, the reverse).
  const _triDl = !!((next.tristep || {}).installing || (H3.tristep || {}).installing
                    || (next.v13 || {}).installing || (H3.v13 || {}).installing
                    || (next.flex || {}).installing || (H3.flex || {}).installing
                    || (next.flex_turbo || {}).installing || (H3.flex_turbo || {}).installing);
  const _draftDl = !!((next.drafts || {}).installing || (H3.drafts || {}).installing);
  H3 = next;
  window._ENGINE_PROBES.h3 = next;
  // References follows every tick: the download's progress, its end, a Pro licence turning on.
  if (typeof _h3RefsUpdate === 'function') { try { _h3RefsUpdate(); } catch (e) {} }
  // The download card follows every status tick while it is open (5.0.9).
  if (document.getElementById('h3AppInstallBox')) {
    if (_h3AppInstallLocal && !(_h3AppInstallLocal.until > Date.now())) _h3AppInstallLocal = null;
    try { h3AppInstallRender(); } catch (e) {}
  }
  // A running 3-step download prints its progress on the pill.
  if (_triDl && !changed && typeof renderH3Turbo === 'function'
      && typeof currentEngine === 'function' && currentEngine() === 'h3') {
    try { renderH3Turbo(); } catch (e) {}
  }
  if (_draftDl && !changed && typeof renderH3Axes === 'function'
      && typeof currentEngine === 'function' && currentEngine() === 'h3') {
    try { renderH3Axes(); } catch (e) {}
  }
  const _autoH3 = _maybeAutoSelectH3(s, next);
  if (changed) {
    if (!_autoH3) setEngine(currentEngine(), { persist: false });
    // The Lip-sync form's engine row follows the runner's capabilities too.
    if (typeof renderA2vEngineRow === 'function') { try { renderA2vEngineRow(); } catch (e) {} }
    // The Finish button's label and its picker are both derived from the
    // engine's own tier table, so a pack install/repair that changes the
    // offered tiers has to re-label the currently-selected clip's
    // affordance too — otherwise it keeps advertising a tier this install
    // just stopped (or started) offering. Dispatches to whichever engine
    // rendered the selected clip (VC-18/37).
    if (typeof _syncFinishAffordance === 'function') {
      try { _syncFinishAffordance(findOutputByPath(activePath)); } catch (e) {}
    }
  }
}

// Install card — H3 is a Pinokio-script install (clone + venv + ~75 GB of
// weights), not an in-panel `hf download`, so the panel explains the one
// sidebar click rather than pretending it can do it itself. Same shape the
// Sharp/Qwen packs use.
//
// SHOWN ONCE, THEN GET OUT OF THE WAY. Session-scoped: the first click on the
// H3 segment earns the full explainer; every click after that gets the nudge
// below instead. A modal that re-pops identically on every click stops being
// an explanation and becomes a wall — and the one thing a user who just read
// it wants to do is click the engine again.
//
// `source` is 'chip' from the engine switcher and undefined from the explicit
// "How to install" / "How to repair" buttons in the Models list, which must
// ALWAYS open the card: the user asked for it by name there.
// H3 carried context for the next submit: 'on' unless Load Params restored a
// recipe that ran with it off (h3_continuity=false on the sidecar).
let _h3ContinuityRecipe = 'on';
let _h3CardSeen = false;
function openH3InstallCard(source) {
  // 5.0.9: inside the Mac app the card IS the download, so it always opens (a nudge
  // that points at a card with a button on it would only add a click).
  if (_h3AppInstallOffered()) { _openH3AppInstallCard(); return; }
  if (source === 'chip' && _h3CardSeen) { _h3NudgeEngineOffer(); return; }
  const m = document.getElementById('h3InstallModal');
  const body = document.getElementById('h3InstallBody');
  if (body) {
    const missing = (H3.missing || []);
    // REPAIR is a different story from INSTALL and has to read like one. A
    // user whose 75 GB of weights are still on disk must not be shown a "~75
    // GB download" card — that is what made the v3.4.0 report read as "H3
    // vanished and Reset didn't bring it back".
    // WHAT actually broke, from the probe's own missing-list — NOT from the
    // two-way venv_broken guess. venv_broken means "a venv was BUILT and its
    // interpreter dangles"; a venv that was never built at all is reason
    // missing_venv with venv_broken false, and the old two-way branch rendered
    // that as "the code checkout is missing" — issue #68, where a user with a
    // complete external-SSD install chased a phantom checkout problem while
    // the real gap (venv never built) sat folded away in a <details>.
    const _missing = (H3.missing || []).map(String);
    const _missVenv = _missing.some(m => m.includes('venv'));
    const _missRunner = _missing.some(m => m.includes('runner') || m.includes('scripts/'));
    // The 36-59 GB Mac holding every weight but not the local Q8 build: its
    // missing-list is EMPTY, so every branch below printed "What broke: a
    // component the probe lists below" above a list that listed nothing. The
    // server's sentence names the build and the sidebar entry that runs it.
    const diagnosis = (H3.reason === 'missing_q8_dit' && H3.ram_note)
        ? escapeHtml(H3.ram_note)
        : (H3.venv_broken || _missVenv)
        ? T('queue.h3_quick_repair_two_minutes', 'Hailuo H3 needs a quick repair: about 2 minutes, nothing to download.')
        : _missRunner
        ? T('queue.h3_quick_repair_one_minute', 'Hailuo H3 needs a quick repair: about a minute, nothing to download.')
        : T('queue.h3_quick_repair', 'Hailuo H3 needs a quick repair. Nothing is downloaded again.');
    // H3-05: "repairable" covers two different real situations and they
    // need two different CTAs. missing_q8_dit means every weight is present
    // and only the local compact build is missing — pinokio.js shows ONLY a
    // Build entry for that state, no Repair entry at all, so telling the
    // user to click "Repair Hailuo H3" sent them looking for a button that
    // doesn't exist (the exact 48 GB rescue scenario recent releases tried
    // to fix). venv/runner actually broken is the real repair case.
    const needsBuildOnly = H3.reason === 'missing_q8_dit';
    const fixMenuText = needsBuildOnly
      ? T('queue.build_hailuo_h3_compact_engine', 'Build Hailuo H3 compact engine (weights kept — no re-download)')
      : T('queue.repair_hailuo_h3_weights_kept', 'Repair Hailuo H3 (weights kept — no re-download)');
    const fixBlurb = needsBuildOnly
      ? `<b>${T('queue.hailuo_h3_needs_one_last', 'Hailuo H3 needs one last setup step: about 5 minutes, nothing to download.')}</b>
         ${T('queue.everything_it_needs_here', 'Everything it needs is already on this Mac.')}`
      : `<b>${T('queue.hailuo_h3_is_installed_it_2', 'Hailuo H3 is installed — it just needs repairing.')}</b> ${T('queue.your_weights_are_still', 'Your weights are still on disk and are')} <em>not</em> re-downloaded.`;
    const intro = (isMacApp() && (H3.repairable || H3.preparing)) ? `
      <p style="margin:0 0 10px">
        <b>${T('queue.hailuo_h3_is_getting_ready', 'Hailuo H3 is getting ready on this Mac.')}</b> ${T('queue.phosphene_sets_it_up_by', 'Phosphene sets it up by\n        itself, so there is nothing for you to do. LTX keeps working meanwhile.')}
      </p>` : H3.repairable ? `
      <p style="margin:0 0 10px">
        ${fixBlurb}
      </p>
      <p style="margin:0 0 10px;color:var(--muted)">
        ${diagnosis}
      </p>
      <p style="margin:0 0 10px">
        ${distText(`${T('queue.fix_it_from_pinokio_open', 'Fix it from Pinokio: open the')} <b>Phosphene</b> ${T('queue.entry_in_the_pinokio_sidebar', 'entry in the Pinokio\n        sidebar and click')} <b>“${escapeHtml(fixMenuText)}”</b> ${T('queue.it_appears_in_place_of', '(it appears in\n        place of the install entry). The step is idempotent — it skips every\n        weight already on disk. The panel picks the engine back up within a\n        couple of seconds, no restart.')}`,
        T('queue.hailuo_h3_is_getting_ready_2', 'Hailuo H3 is getting ready on this Mac. LTX keeps working.'))}
      </p>` : `
      <p style="margin:0 0 10px">
        <b>${T('queue.hailuo_h3_is_phosphene_s', 'Hailuo H3 is Phosphene\'s second video engine')}</b>${T('queue.a_peer_of_ltx_rather', ', a peer of LTX\n        rather than an add-on to it: one prompt in, video')} <em>and</em> ${T('queue.synced_dialogue', 'synced\n        dialogue')} <em>and</em> ${T('queue.sound_out_in_a_single', 'sound out, in a single pass. It runs fully\n        locally and sits beside LTX in the engine switcher — installing it\n        changes nothing about your existing renders. H3 covers Text and\n        Image; LTX still covers every other mode.')}
      </p>
      <p style="margin:0 0 10px;color:var(--muted)">
        ${escapeHtml(H3.size_note || '')}
      </p>
      ${H3.ram_lane === 'q8' && !isMacApp() ? `<p style="margin:0 0 10px">
        <b>${T('queue.this_mac_runs_it', 'This Mac runs it.')}</b> With ${escapeHtml(String(Math.round(H3.ram_gb || 0)))} GB
        of memory, H3 uses its compact Q8 engine, which the install builds by
        itself at the end (about 5 more minutes, nothing extra to download).
      </p>` : ''}
      ${isMacApp() ? `<p style="margin:0 0 10px">
        <b>${T('queue.not_in_the_mac_app', 'Not in the Mac app yet.')}</b> Installing Hailuo H3 isn\u2019t available
        in the Mac app yet. Everything else in Phosphene works without it.
      </p>` : `<p style="margin:0 0 10px" class="h3-licence-step">
        <b>${T('queue.1_accept_the_minimax_h3', '1. Accept the MiniMax H3 licence.')}</b> ${T('queue.h3_s_licence_does_not', 'H3\'s licence does not cover the\n        European Union, the United Kingdom, South Korea or the United States,\n        and it comes with use restrictions.')}
        <button type="button" class="ghost-btn" onclick="openLicence('h3', {force: false}).then(licenceStatusRefresh)">${T('queue.read_the_licence', 'Read the licence')}</button>
        <span data-licence-status="h3"></span>
      </p>
      <p style="margin:0 0 10px">
        <b>${T('queue.2_install_it_from_pinokio', '2. Install it from Pinokio')}</b>${T('queue.not_from_here_open_the', ', not from here: open the')} <b>Phosphene</b> ${T('queue.entry_in_the_pinokio_sidebar_2', 'entry\n        in the Pinokio sidebar and click')}
        <b>${T('queue.install_hailuo_h3_second_video', '“Install Hailuo H3 (second video engine, ~75 GB)”')}</b>${T('queue.it_is_there_while_the', '. It is there\n        while the panel is running, too. The installer stops until step 1 is\n        done. The panel picks H3 up within a couple of seconds — no restart.')}
      </p>`}`;
    // THE DIAGNOSTIC DUMP GOES BEHIND A DISCLOSURE. `missing` is a list of raw
    // absolute paths — indispensable when an install half-lands, and pure
    // noise the other 99% of the time. Printing it under a two-sentence pitch
    // made the offer read like an error report. Kept verbatim, folded shut.
    body.innerHTML = intro + `
      ${missing.length && !isMacApp() ? `<details class="h3-diag">
        <summary>${T('queue.details_for_troubleshooting', 'Details for troubleshooting')}</summary>
        <p>Currently missing: ${escapeHtml(missing.join('; '))}</p>
      </details>` : ''}`;
    // H3-39: the title was a static "Hailuo H3 · 75 GB" in the markup,
    // unconditionally — including the build-only and repair cases, where
    // nothing downloads. Say what this click actually costs.
    const title = document.getElementById('h3InstallTitle');
    if (title) {
      title.textContent = (isMacApp() && (H3.repairable || H3.preparing)) ? 'Hailuo H3'
        : needsBuildOnly ? T('queue.finish_setting_up_hailuo_h3_title', 'Finish setting up Hailuo H3 · about 5 min, no download')
        : H3.repairable ? T('queue.repair_hailuo_h3_no_download', 'Repair Hailuo H3 · no download')
        : T('queue.h3_title_size', 'Hailuo H3 · {gb} GB download', {gb: _h3SizeGb('download_gb')});
    }
  }
  if (m) m.style.display = 'flex';
  _h3CardSeen = true;
  if (typeof licencesLoad === 'function') licencesLoad(true).then(licenceStatusRefresh);
}
// ---- 5.0.9: Download Hailuo H3 inside the Mac app ----------------------------------
// Modelled on the music engine's install card (characters.js musicInstallRender): one
// button, a progress bar while it runs, Stop, and Resume read from what is on disk
// (status h3.app_install.resumable), so a quit in the middle never strands anyone.
// The server runs the runner build, the checksummed weights and the compact engine
// (mlx_ltx_panel.py h3_app_install_*); the H3 licence screen comes first.
function _h3AppInstallOffered() {
  const ai = (H3 && H3.app_install) || null;
  return !!(isMacApp() && ai && ai.supported && !H3.available);
}
function _openH3AppInstallCard() {
  const body = document.getElementById('h3InstallBody');
  if (body) body.innerHTML = '<div id="h3AppInstallBox" class="music-install-panel"></div>';
  const title = document.getElementById('h3InstallTitle');
  if (title) title.textContent = 'Hailuo H3';
  const m = document.getElementById('h3InstallModal');
  if (m) m.style.display = 'flex';
  _h3CardSeen = true;
  h3AppInstallRender();
  if (typeof licencesLoad === 'function') licencesLoad(true).then(licenceStatusRefresh);
}
// Hailuo H3's sizes come from the server's size manifest (BOOT.h3.sizes, h3_size_facts), never
// typed into a sentence: a smaller pack changes them in one place (owner, 29 Nov 2026).
function _h3SizeGb(key) {
  const v = Number((((typeof H3 !== 'undefined' && H3) || {}).sizes || ((BOOT.h3 || {}).sizes) || {})[key] || 0);
  return v ? String(Math.round(v)) : '…';
}
function _h3Gb(n) {
  const v = Number(n || 0) / 1e9;
  return v >= 10 ? String(Math.round(v)) : v.toFixed(1);
}
let _h3AppInstallLocal = null;     // the click's own error, until the next status says more
function h3AppInstallRender() {
  const el = document.getElementById('h3AppInstallBox');
  if (!el) return;
  const ai = Object.assign({}, (H3 && H3.app_install) || {}, _h3AppInstallLocal || {});
  const total = ai.total_bytes || 75.4e9;
  let html;
  const fullUpgradePending = !!(H3 && (H3.pack === 'q4' || H3.pack === 'small')
    && ai.option && ai.option !== 'small' && ai.option !== 'q4'
    && (ai.active || ai.state === 'failed' || ai.state === 'stopped' || ai.resumable));
  if (H3.available && !ai.active && !fullUpgradePending) {
    html = `<p class="mi-lead"><b>${T('queue.hailuo_h3_is_ready', 'Hailuo H3 is ready.')}</b> ${T('queue.pick_it_in_the_engine', 'Pick it in the engine switcher: one prompt in, video with dialogue and sound out.')}</p>
      <div class="mi-actions"><button type="button" class="primary" onclick="closeH3InstallCard();if(typeof setEngine==='function')setEngine('h3')">${T('queue.use_hailuo_h3', 'Use Hailuo H3')}</button></div>`;
  } else if (!ai.ram_ok) {
    html = `<p class="mi-lead">${T('queue.hailuo_h3_needs_at_least', 'Hailuo H3 needs at least {v} GB of unified memory, so it can’t run on this Mac. Everything else in Phosphene works without it.', {v: escapeHtml(String(ai.min_ram_gb || 16))})}</p>`;
  } else if (ai.active) {
    const pct = ai.percent || 1;
    const step = `Step ${(ai.step_index || 0) + 1} of ${ai.steps || 4} · ${escapeHtml(ai.step_label || '')}`;
    const bytes = ai.bytes_total ? ` · ${_h3Gb(ai.bytes_done)} of ${_h3Gb(ai.bytes_total)} GB` : '';
    html = `<p class="mi-lead"><b>${ai.state === 'stopping' ? T('queue.stopping', 'Stopping…') : T('queue.downloading_hailuo_h3', 'Downloading Hailuo H3…')}</b> ${pct}%</p>
      <div class="progress-bar"><div class="fill" style="width:${pct}%"></div></div>
      <p class="mi-sub">${step}${bytes}</p>
      <p class="mi-line">${escapeHtml(ai.last_line || '')}</p>
      <div class="mi-actions"><button type="button" class="danger" onclick="h3AppInstallStop()" ${ai.state === 'stopping' ? 'disabled' : ''}>${T('queue.stop', 'Stop')}</button>
      <span class="mi-note">${T('queue.keep_using_phosphene_meanwhile_if', 'Keep using Phosphene meanwhile. If you quit, the download carries on from where it stopped the next time Phosphene opens.')}</span></div>`;
  } else {
    const failed = ai.state === 'failed' && ai.error;
    const stopped = ai.state === 'stopped';
    const left = ai.remaining_bytes != null ? ai.remaining_bytes : total;
    const label = ai.weights_complete ? T('queue.finish_setting_up_hailuo_h3', 'Finish setting up Hailuo H3 (no download)')
      : ai.resumable ? `Resume download (${_h3Gb(ai.done_bytes)} of ${_h3Gb(total)} GB done)`
      : `Download Hailuo H3 (${_h3Gb(total)} GB)`;
    const enough = ai.enough_space !== false;
    const disk = ai.need_bytes
      ? `Needs ${_h3Gb(ai.need_bytes)} GB free (the ${ai.resumable ? T('queue.rest_of_the', 'rest of the ') : ''}download plus about 25 GB for the compact engine it builds). This Mac has ${_h3Gb(ai.free_bytes)} GB free.`
      : '';
    html = `<p class="mi-lead"><b>${T('queue.hailuo_h3_is_phosphene_s_2', 'Hailuo H3 is Phosphene’s second video engine:')}</b> ${T('queue.one_prompt_in_video', 'one prompt in, video')} <em>and</em> dialogue <em>and</em> ${T('queue.sound_out_in_one_pass', 'sound out, in one pass, fully on this Mac. It sits beside LTX in the engine switcher.')}</p>
      <p class="mi-sub">${T('queue.runs_on_this_mac_gb', '{v}\n        Runs on this Mac ({v2} GB).', {v: ai.weights_complete ? T('queue.its_files_are_already_on', 'Its files are already on this Mac; this only sets up the engine.')
        : T('queue.a_one_time_gb_download', 'A one-time {v} GB download{v2}. It resumes where it stopped, even after you quit Phosphene.', {v: _h3Gb(left), v2: ai.resumable ? ' left' : ''}), v2: escapeHtml(String(Math.round(H3.ram_gb || 0)))})}</p>
      ${disk ? `<p class="mi-sub${enough ? '' : ' mi-error'}">${escapeHtml(disk)}${enough ? '' : T('queue.free_some_space_first', ' Free some space first.')}</p>` : ''}
      <p class="mi-sub h3-licence-step">${escapeHtml(ai.licence_note || 'MiniMax H3 Community License: territory restrictions apply.')}
        <button type="button" class="ghost-btn" onclick="openLicence('h3', {force: false}).then(licenceStatusRefresh)">${T('queue.read_the_licence', 'Read the licence')}</button>
        <span data-licence-status="h3"></span></p>
      ${failed ? `<p class="mi-error">${escapeHtml(ai.error)}</p>` : ''}
      ${stopped ? '<p class="mi-sub">Download stopped. Everything downloaded so far is kept.</p>' : ''}
      <div class="mi-actions"><button type="button" class="primary" onclick="h3AppInstallStart()" ${enough ? '' : 'disabled'}>${escapeHtml(label)}</button></div>`;
  }
  el.innerHTML = html;
  if (typeof licenceStatusRefresh === 'function') { try { licenceStatusRefresh(); } catch (e) {} }
}
async function h3AppInstallStart() {
  _h3AppInstallLocal = null;
  // The licence first: the server refuses with 451 until it is accepted on this Mac.
  if (typeof openLicence === 'function') {
    const ok = await openLicence('h3', { force: false });
    if (!ok) { h3AppInstallRender(); return; }
  }
  try {
    const r = await fetch('/h3/app-install', { method: 'POST', body: new URLSearchParams({ kind: 'install' }) });
    const result = await r.json().catch(() => ({}));
    if (!r.ok && !result.install) throw new Error(result.error || 'Could not start the download');
    if (result.started || result.install) {
      H3.app_install = Object.assign({}, H3.app_install || {}, { active: true, state: 'running', percent: 1, step_index: 0 });
    }
  } catch (e) {
    _h3AppInstallLocal = { state: 'failed', active: false, error: e.message || String(e), until: Date.now() + 10000 };
  }
  h3AppInstallRender();
  if (typeof poll === 'function') poll();
}
async function h3AppInstallStop() {
  try { await fetch('/h3/app-install/stop', { method: 'POST' }); } catch (_) {}
  if (typeof poll === 'function') poll();
}
function closeH3InstallCard() {
  const m = document.getElementById('h3InstallModal');
  if (m) m.style.display = 'none';
}

// The lighter affordance, for every click after the first. Two jobs:
//
//   1. POINT AT THE OFFER. Pulse the H3 segment itself, not only its badge —
//      the badge is `display:none` under 1500 px (the header runs out of room
//      on a laptop long before the desktop does), so a badge-only highlight
//      would be an invisible answer to a click on exactly the machines most
//      likely to be running this.
//   2. LEAVE A DOOR OPEN. The nudge carries its own link back to the full
//      explainer, so dismissing the modal once never costs the user the
//      explanation permanently.
//
// Rides the panel's own phosToast rather than a second notification surface —
// the storyboard's engine picker already answers this exact situation with one
// (sbSetEngineMode), and two toasts that look different for the same event is
// how a UI starts feeling assembled rather than designed. The reopen link is
// appended to the element phosToast hands back.
function _h3NudgeEngineOffer() {
  const seg = document.querySelector('.eng-seg[data-engine="h3"]');
  if (seg) {
    seg.classList.remove('offer-nudge');
    void seg.offsetWidth;            // restart the animation on a repeat click
    seg.classList.add('offer-nudge');
    setTimeout(() => seg.classList.remove('offer-nudge'), 1200);
  }
  // ONE LINE, and it has to FIT one: .phos-toast-msg is nowrap + ellipsis
  // inside a 480px cap, so a sentence that runs long is not a long toast, it
  // is a truncated one — "…install it from the Phosphene entry i…" was the
  // first draft, and it clipped exactly where the instruction lived.
  // H3-39: same "· 75 GB" default the modal title had, wrong whenever this is
  // a build-only or repair nudge — nothing downloads in either case.
  const nudgeMsg = isMacApp() ? (H3.preparing ? T('queue.hailuo_h3_getting_ready_on', 'Hailuo H3 · getting ready on this Mac.') : T('queue.hailuo_h3_download_it_from', 'Hailuo H3 · download it from its card.'))
    : (H3.reason === 'missing_q8_dit')
    ? T('queue.hailuo_h3_build_the_compact', 'Hailuo H3 · build the compact engine, no download — from the Pinokio sidebar.')
    : H3.repairable
      ? T('queue.hailuo_h3_repair_no_download', 'Hailuo H3 · repair, no download — from the Pinokio sidebar.')
      : T('queue.h3_size_install', 'Hailuo H3 · {gb} GB — install from the Pinokio sidebar.', {gb: _h3SizeGb('download_gb')});
  const el = phosToast(nudgeMsg, { icon: 'ph-info', duration: 5000 });
  if (!el) return;
  const a = document.createElement('a');
  a.href = '#';
  a.className = 'phos-toast-action';
  a.textContent = T('queue.what_it_is', 'What it is');
  a.onclick = (ev) => { ev.preventDefault(); el.remove(); openH3InstallCard(); };
  el.appendChild(a);
}

// Prompt enhancement via Gemma — wraps the upstream CLI's `enhance`
// subcommand. Cold start ~12-15s (Gemma load), warm ~5s. Blocks the UI
// during the request (just the button — rest of the form stays usable).
async function enhancePrompt() {
  const ta = document.getElementById('prompt');
  const original = ta.value.trim();
  if (!original) { alert(T('queue.type_a_prompt_before_enhancing', 'Type a prompt before enhancing it.')); return; }
  const mode = (currentMode === 'i2v' || currentMode === 'keyframe' || currentMode === 'extend') ? 'i2v' : 't2v';
  const btn = document.getElementById('enhanceBtn');
  // Snapshot the FULL inner markup, not just text — the button carries
  // an inline ph-sparkle-fill SVG that textContent would strip.
  const originalLabel = btn.innerHTML;
  btn.disabled = true;
  // VC-23: "Gemma" is the internal model name and means nothing to most
  // users — "the prompt helper" says what it DOES instead.
  btn.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:6px;vertical-align:-2px"><use href="#ph-sparkle-fill"/></svg>Loading the prompt helper… (~15s on cold start)';
  let res;
  try {
    // Collect trigger tokens to preserve case-exact through enhance.
    // Source: every active LoRA's trigger_words + the active character
    // trigger (if Character mode). Server unions these with any
    // matching character ids found in the raw prompt as a defense in
    // depth — see /prompt/enhance handler for the merge.
    const preserveTokens = [];
    if (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras)) {
      for (const l of _activeLoras) {
        for (const t of (l.trigger_words || [])) {
          const s = String(t || '').trim();
          if (s) preserveTokens.push(s);
        }
      }
    }
    // The hidden field's element id is "characterIdInput" (its NAME is
    // "character_id"); getElementById('character_id') always returned null,
    // so the active character trigger was never preserved through Enhance.
    const charIdEl = document.getElementById('characterIdInput');
    if (charIdEl && charIdEl.value) preserveTokens.push(charIdEl.value);
    const fd = new URLSearchParams({ prompt: original, mode });
    if (preserveTokens.length) fd.set('preserve_tokens', JSON.stringify(preserveTokens));
    // 4.18.0: the selected LoRAs, so Enhance can read their notes and put a
    // forgotten trigger word back (the panel looks the paths up itself).
    const loraPaths = (typeof enhanceLoraPaths === 'function') ? enhanceLoraPaths() : [];
    if (loraPaths.length) fd.set('loras', JSON.stringify(loraPaths));
    // VC-13: the language-hint toggle, when it's showing (a non-Latin
    // prompt). Absent/checked = translate (unchanged default behaviour).
    const translateEl = document.getElementById('translateToEnglish');
    fd.set('translate', (!translateEl || translateEl.checked) ? '1' : '0');
    const r = await fetch('/prompt/enhance', { method: 'POST', body: fd });
    res = await r.json();
  } catch (e) {
    alert(T('queue.enhance_request_failed', 'Enhance request failed: ') + (e.message || e));
    btn.disabled = false; btn.innerHTML = originalLabel;
    return;
  }
  btn.disabled = false; btn.innerHTML = originalLabel;
  // 4.20: Enhance's model (Gemma 3) may still be downloading after a fresh
  // install - say so and offer the download, not a red "failed".
  if ((typeof packNeededToast === 'function' && packNeededToast(res))) return;
  if (res.error) {
    // VC-16: a GPU-busy refusal (409) names what's rendering instead of a
    // flat "a render is using the GPU" — show it inline, not a blocking
    // alert(), so it reads the same register as everything else in this
    // panel and doesn't demand a click to dismiss.
    phosToast(res.error, { kind: 'danger', duration: 8000 });
    return;
  }
  showEnhancePanel(res.original, res.enhanced, !!res.translated, enhanceLoraNote(res));
}

// 5.0.78, R&D L48: H3 "Write it for me". A local 9B prompt writer turns a
// short idea into the long three-field prompt H3 was trained on; the result
// lands in the Enhance review panel (Accept / Keep mine / Undo), so nothing
// is ever rewritten behind the user's back. The model is set up on the first
// click (download + convert on this Mac, progress on the button) and then
// runs in ~10-15 s per prompt. Free for everyone.
function h3WriteSeconds() {
  // The main prompt is window 1's on a chained 10/15 s clip (later windows
  // have their own boxes), so the writer plans one window's length.
  const cell = (typeof h3CurrentCell === 'function') ? h3CurrentCell() : null;
  const windows = Math.max(1, (cell && cell.chain_windows) || 1);
  const secs = (cell && cell.seconds) ? (cell.seconds / windows) : 5;
  return Math.max(3, Math.round(secs));
}
function _h3WriteBtnLabel(text) {
  const btn = document.getElementById('h3WriteBtn');
  if (!btn) return;
  btn.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:6px;vertical-align:-2px"><use href="#ph-sparkle-fill"/></svg>' + text;
}
let _h3WritePoll = null;
function _h3WriteWatchSetup() {
  if (_h3WritePoll) return;
  const btn = document.getElementById('h3WriteBtn');
  if (btn) btn.disabled = true;
  _h3WritePoll = setInterval(async () => {
    let st;
    try { st = await (await fetch('/h3/rewriter')).json(); } catch (e) { return; }
    const f = st.fetch || {};
    if (st.ready || (!f.running && f.error)) {
      clearInterval(_h3WritePoll); _h3WritePoll = null;
      if (btn) btn.disabled = false;
      _h3WriteBtnLabel(T('queue.write_it_for_me', 'Write it for me'));
      if (st.ready) {
        phosToast(T('queue.write_it_for_me_is', 'Write it for me is ready.'), { icon: 'ph-info', duration: 4000 });
        if ((document.getElementById('prompt') || {}).value) h3WritePrompt();
      } else {
        phosToast(T('queue.write_it_for_me_could', 'Write it for me could not be set up: {v}', {v: f.error}), { kind: 'danger', duration: 10000 });
      }
      return;
    }
    _h3WriteBtnLabel(T('queue.setting_up_the_prompt_writer', 'Setting up the prompt writer… {v}', {v: f.pct != null ? f.pct + '%' : ''}));
  }, 3000);
}
async function h3WriteSetup(st) {
  let r, res;
  try {
    r = await fetch('/h3/rewriter/install', { method: 'POST', body: new URLSearchParams() });
    res = await r.json();
  } catch (e) {
    phosToast(T('queue.could_not_start_the_setup', 'Could not start the setup: {v}', {v: e.message || e}), { kind: 'danger', duration: 8000 });
    return;
  }
  if (res.error) { phosToast(res.error, { kind: 'danger', duration: 10000 }); return; }
  _h3WriteWatchSetup();
}
function h3RefsPromptMissing(text) {
  const head = String(text || '').split(/^\s*(?:overall_soundscape|non_diegetic_music)\s*:/im)[0];
  const description = head.trim().replace(/\.$/, '').toLowerCase();
  return !description || description === 'a cinematic atmospheric scene';
}
function h3RefsPromptReason() {
  return T('refs.prompt_required', 'Describe what the pictures do together before generating.');
}
function h3RefsPictureNumbers() {
  return ['h3_reference', 'h3_reference2', 'h3_reference3']
    .flatMap((key, i) => ((document.getElementById(key) || {}).value || '').trim() ? [i + 1] : []);
}
function h3RefsStarterLine(numbers) {
  // Picture N is the reference model's literal identifier in every language.
  const p = numbers.map(n => T('refs.picture_token', 'Picture {n}', {n}));
  if (p.length === 3) return T('refs.starter_three', '{a} walks through {c}, holding {b}, then looks at the camera.', {a:p[0], b:p[1], c:p[2]});
  if (p.length === 2) return T('refs.starter_two', '{a} moves beside {b} in one continuous shot.', {a:p[0], b:p[1]});
  if (p.length === 1) return T('refs.starter_one', 'The camera slowly moves around {a}, revealing its details.', {a:p[0]});
  return '';
}
function h3RefsUseStarter() {
  const ta = document.getElementById('prompt');
  if (!ta || !h3RefsPromptMissing(ta.value)) return;
  ta.value = h3RefsStarterLine(h3RefsPictureNumbers());
  ta.dispatchEvent(new Event('input', {bubbles:true}));
  ta.focus();
}
function h3RefsPromptUpdate() {
  const ta = document.getElementById('prompt');
  const held = _h3RefsOn() && h3RefsPromptMissing(ta && ta.value);
  const btn = document.getElementById('genBtn');
  if (btn) {
    btn.classList.toggle('refs-prompt-held', held);
    if (held) { btn.setAttribute('aria-disabled', 'true'); btn.title = h3RefsPromptReason(); }
    else if (btn.getAttribute('aria-disabled') === 'true') { btn.removeAttribute('aria-disabled'); btn.removeAttribute('title'); }
  }
  const starter = document.getElementById('h3RefsStarter');
  if (starter) {
    starter.hidden = !(held && h3RefsPictureNumbers().length);
    starter.title = h3RefsStarterLine(h3RefsPictureNumbers()) + ' ' + T('refs.starter_tip', 'Edit this starter to fit your pictures, or use Write it for me.');
  }
}
async function h3WritePrompt() {
  const ta = document.getElementById('prompt');
  const refs = _h3RefsOn() ? h3RefsPictureNumbers() : [];
  const idea = refs.length && h3RefsPromptMissing(ta && ta.value) ? h3RefsStarterLine(refs) : (ta && ta.value || '').trim();
  if (currentMode !== 't2v') {
    phosToast(T('queue.write_it_for_me_works', 'Write it for me works on text-to-video clips for now.'), { icon: 'ph-info', duration: 5000 });
    return;
  }
  if (!idea) { phosToast(T('queue.type_a_short_idea_first', 'Type a short idea first, then press Write it for me.'), { icon: 'ph-info', duration: 5000 }); return; }
  let st;
  try { st = await (await fetch('/h3/rewriter')).json(); } catch (e) { st = null; }
  if (st && !st.ready) {
    if (st.fetch && st.fetch.running) { _h3WriteWatchSetup(); return; }
    // One sentence with the numbers inside, so every language can order it naturally.
    const el = phosToast(T('queue.write_it_for_me_needs', 'Write it for me needs a one-time setup: it downloads {dl} GB and keeps a {keep} GB prompt writer on this Mac. It needs about {need} GB free while it sets up.',
      {dl: st.download_gb, keep: st.kept_gb, need: Math.round(st.needed_free_gb || 0)}),
      { icon: 'ph-info', duration: 15000 });
    // A second click while this toast is still up gets the same toast back
    // (phosToast counts repeats); it already has its Set it up link.
    if (!el || el.querySelector('.phos-toast-action')) return;
    const a = document.createElement('a');
    a.href = '#';
    a.className = 'phos-toast-action';
    a.textContent = T('queue.set_it_up', 'Set it up');
    a.onclick = (ev) => { ev.preventDefault(); el.remove(); h3WriteSetup(st); };
    el.appendChild(a);
    return;
  }
  const btn = document.getElementById('h3WriteBtn');
  if (btn) btn.disabled = true;
  _h3WriteBtnLabel(T('queue.writing_your_prompt_15_s', 'Writing your prompt… (~15 s)'));
  let res;
  try {
    const one = document.getElementById('h3WriteOneShot');
    const fd = new URLSearchParams({ prompt: idea, seconds: String(h3WriteSeconds()),
                                     one_shot: (one && one.checked) ? '1' : '0', references: JSON.stringify(refs) });
    res = await (await fetch('/h3/rewrite', { method: 'POST', body: fd })).json();
  } catch (e) {
    res = { error: T('queue.write_it_for_me_failed', 'Write it for me failed: {v}', {v: e.message || e}) };
  }
  if (btn) btn.disabled = false;
  _h3WriteBtnLabel(T('queue.write_it_for_me', 'Write it for me'));
  if (res.needs_install) { h3WritePrompt(); return; }
  if (res.error) { phosToast(res.error, { kind: 'danger', duration: 8000 }); return; }
  const note = res.format_ok ? ''
    : T('queue.this_one_did_not_come', 'This one did not come back in H3\u2019s usual three-part form; read it before you render.');
  showEnhancePanel(res.original, res.rewrite, false, note, T('queue.written_for_h3', 'Written for H3'));
}

// 4.18.0: one line under the Enhance result saying what the LoRAs changed —
// whose notes the prompt helper read and which trigger words it put back.
// Empty when no LoRA was involved. Pure, so it is tested by running it.
function enhanceLoraNote(res) {
  if (!res) return '';
  const used = Array.isArray(res.lora_notes_used) ? res.lora_notes_used.filter(Boolean) : [];
  const added = Array.isArray(res.lora_triggers_added) ? res.lora_triggers_added.filter(Boolean) : [];
  const parts = [];
  if (used.length === 1) parts.push(T('queue.used_the_notes_of_the', 'Used the notes of the LoRA ') + used[0] + '.');
  else if (used.length > 1) parts.push(T('queue.used_the_notes_of', 'Used the notes of ') + used.length + ' LoRAs (' + used.join(', ') + ').');
  if (added.length) {
    parts.push((added.length === 1 ? T('queue.added_its_trigger_word', 'Added its trigger word: ') : T('queue.added_the_trigger_words', 'Added the trigger words: '))
      + added.map(t => '\u201c' + t + '\u201d').join(', ') + '.');
  }
  return parts.join(' ');
}

// VC-13: a light, reliable "not Latin script" signal — mirrors
// prompt_looks_non_latin() server-side exactly (same ranges), so the hint
// and the toggle it feeds never disagree with what Enhance itself checks.
function promptLooksNonLatin(text) {
  return /[぀-ヿ㐀-䶿一-鿿가-힯Ѐ-ӿ؀-ۿ֐-׿฀-๿ऀ-ൿ]/.test(text || '');
}
function updateLangHint() {
  const ta = document.getElementById('prompt');
  const hint = document.getElementById('langHint');
  if (!ta || !hint) return;
  hint.hidden = !promptLooksNonLatin(ta.value);
}

// VC-16: the inline Enhance result — Accept / Undo / Keep mine, replacing
// the old native confirm() (no edit, no diff, no undo, and it broke ⌘Z by
// overwriting the textarea programmatically). Two states in one panel:
// "review" shows the fresh result; "applied" (after Accept) offers Undo.
function showEnhancePanel(original, enhanced, translated, loraNote, label) {
  const panel = document.getElementById('enhancePanel');
  if (!panel) return;
  // The same review panel serves Enhance (LTX) and Write it for me (H3).
  const labelEl = document.getElementById('enhanceEnhancedLabel');
  if (labelEl) {
    labelEl.textContent = label || T('queue.enhanced_review_label', 'Enhanced');
    // A language refresh must not rename an H3 result to the LTX label.
    if (label) labelEl.removeAttribute('data-i18n');
    else labelEl.setAttribute('data-i18n', 'enhancePanelReview.enhanced');
  }
  panel.dataset.original = original;
  panel.dataset.enhanced = enhanced;
  panel.dataset.loraNote = loraNote || '';
  // VC-13: "Enhance states that it translated" — set once, up front, not
  // buried behind Accept, so it's visible while still reviewing.
  panel.dataset.translated = translated ? '1' : '';
  document.getElementById('enhanceOriginalText').textContent = original;
  document.getElementById('enhanceEnhancedText').textContent = enhanced;
  document.getElementById('enhanceAcceptBtn').hidden = false;
  document.getElementById('enhanceKeepBtn').hidden = false;
  document.getElementById('enhanceUndoBtn').hidden = true;
  document.getElementById('enhancePanelNote').textContent =
    [translated ? T('queue.translated_to_english', 'Translated to English.') : '', loraNote || ''].filter(Boolean).join(' ');
  panel.hidden = false;
}
function _setPromptValue(text) {
  const ta = document.getElementById('prompt');
  if (!ta) return;
  ta.value = text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
function acceptEnhance() {
  const panel = document.getElementById('enhancePanel');
  if (!panel || panel.hidden) return;
  _setPromptValue(panel.dataset.enhanced || '');
  document.getElementById('enhanceAcceptBtn').hidden = true;
  document.getElementById('enhanceKeepBtn').hidden = true;
  document.getElementById('enhanceUndoBtn').hidden = false;
  document.getElementById('enhancePanelNote').textContent =
    (panel.dataset.translated ? T('queue.translated_to_english_2', 'Translated to English. ') : '')
    + (panel.dataset.loraNote ? panel.dataset.loraNote + ' ' : '') + T('queue.applied', 'Applied.');
}
function undoEnhance() {
  const panel = document.getElementById('enhancePanel');
  if (!panel || panel.hidden) return;
  _setPromptValue(panel.dataset.original || '');
  panel.hidden = true;
}
function keepMineEnhance() {
  const panel = document.getElementById('enhancePanel');
  if (panel) panel.hidden = true;
}

// Extend duration: user types seconds, we convert to latent frames behind
// the scenes. Each latent = 8 video frames; at 24 fps that's 0.333 s.
// Round-up so the user gets at least the seconds they asked for.
//   seconds → latents: ceil(seconds * 24 / 8)
//   latents → actual seconds: latents * 8 / 24
// Hint line shows both numbers so the conversion isn't a black box.
function syncExtendDuration() {
  const secInput = document.getElementById('extend_seconds');
  const hidden = document.getElementById('extend_frames');
  const hint = document.getElementById('extendDurationHint');
  if (!secInput || !hidden || !hint) return;
  const seconds = parseFloat(secInput.value) || 0;
  const latents = Math.max(1, Math.ceil(seconds * 24 / 8));
  const actualSec = (latents * 8 / 24);
  hidden.value = String(latents);
  // VC-23: "6 latent frames × 8 video frames at 24 fps" is the panel's own
  // math, not something a user needs to read to understand "this adds
  // about 2 seconds" — kept as a tooltip for anyone who does want it.
  hint.textContent = `Adds ${actualSec.toFixed(2)} s`;
  hint.title = `${latents} latent frames × 8 video frames at 24 fps`;
  // H3 counts in seconds and 5 s windows, not latents.
  if (typeof syncH3MediaModeUi === 'function') { try { syncH3MediaModeUi(); } catch (e) {} }
  // VC-25: the sticky footer's derived line has its own Extend-aware branch
  // (updateDerived()) that reads this same #extend_seconds/#extend_direction
  // pair — refresh it here too, or it keeps showing whatever it last said
  // (the wrong job's T2V geometry, or a stale Extend seconds value) until
  // something ELSE happens to call updateDerived().
  if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
}
async function refreshFaceFixPlan(force = false) {
  const hint = document.getElementById('faceFixPlan');
  const path = (document.getElementById('upscale_source_path') || {}).value || '';
  const active = (document.getElementById('mode') || {}).value === 'upscale';
  if (!hint) return;
  if (!active) { faceFixPlanPath = null; ++faceFixPlanRequest; hint.textContent = ''; return; }
  if (!force && faceFixPlanPath === path) return;
  faceFixPlanPath = path;
  const request = ++faceFixPlanRequest;
  clearTimeout(faceFixPlanTimer);
  hint.textContent = path ? T('queue.face_fix_checking', 'Checking this clip…') : T('queue.face_fix_pick', 'Pick the clip to fix first.');
  if (!path) return;
  faceFixPlanTimer = setTimeout(async () => {
    try {
      const response = await fetch('/queue/facefix/plan', {
        method: 'POST', body: new URLSearchParams({source_path: path})
      });
      if (!response.ok) throw new Error();
      const plan = await response.json();
      if (request !== faceFixPlanRequest) return;
      hint.textContent = plan.ok ? plan.message : plan.error;
    } catch (_) {
      if (request === faceFixPlanRequest) hint.textContent = T('queue.face_fix_check_failed', 'Could not check this clip. Choose it again to retry.');
    }
  }, 200);
}

function useAsUpscaleSourcePath(path) {
  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  setMode('upscale');
  const inp = document.getElementById('upscale_source_path');
  if (inp) inp.value = path;
  const sel = document.getElementById('upscaleSrcSelect');
  if (sel) sel.value = path;
  updateDerived();
  const pane = document.querySelector('aside.form-pane');
  if (pane) pane.scrollTop = 0;
}
function useAsUpscaleSource() { if (!activePath) return alert(T('queue.pick_an_output_first', 'Pick an output first.')); useAsUpscaleSourcePath(activePath); }

document.getElementById('extend_seconds').addEventListener('input', syncExtendDuration);
document.getElementById('extend_direction').addEventListener('change', syncExtendDuration);
syncExtendDuration();   // initialize on load
document.getElementById('i2vMode').addEventListener('change', () => {
  document.getElementById('audioSection').classList.toggle('show', document.getElementById('i2vMode').value === 'i2v_clean_audio');
  if (currentMode === 'i2v') document.getElementById('mode').value = document.getElementById('i2vMode').value;
  updateTemporalAvailability();
  updateCustomizeSummary();
  updateDerived();
});

// VC-39: 1:1 and 4:5 are their own measured cells (ASPECTS.square /
// ASPECTS.portrait_4_5), fixed regardless of the quality tier — unlike
// landscape/vertical, which are a rotation of whatever canvas the CURRENT
// quality preset already renders at (Balanced 1024×576, Standard 1280×704,
// ...). Shared by applyAspect (here) and setQuality (characters.js) so the
// two can't drift into disagreeing about what a given (aspect, quality)
// pair renders at — published below.
function _aspectDims(aspectKey, qualityKey) {
  if (qualityKey === '1080p') {
    const p1080 = QUALITY_PRESETS['1080p'] || QUALITY_PRESETS['standard'];
    return aspectKey === 'vertical' ? { w: p1080.h, h: p1080.w } : { w: p1080.w, h: p1080.h };
  }
  if (typeof BOOT !== 'undefined' && BOOT.ltx?.picker_sizes && typeof ltxCurrentLength === 'function'
      && ['t2v', 'i2v', 'i2v_clean_audio'].includes(document.getElementById('mode')?.value)) {
    const size = BOOT.ltx.picker_sizes[`${qualityKey}_${ltxCurrentLength()}`]?.[aspectKey]
      || BOOT.ltx.picker_safe?.[`${qualityKey}_5s`]?.[aspectKey];
    if (size) return { w: size.width, h: size.height };
  }
  const fixed = ASPECTS[aspectKey];
  if (fixed && (aspectKey === 'square' || aspectKey === 'portrait_4_5')) {
    return { w: fixed.w, h: fixed.h };
  }
  const preset = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS['standard'];
  if (typeof BOOT !== 'undefined' && BOOT && BOOT.ltx && BOOT.ltx.eight_gb_cap && qualityKey !== 'quick') {
    if (aspectKey === 'vertical') return { w: 384, h: 640 };
    if (aspectKey === 'square') return { w: 512, h: 512 };
    if (aspectKey === 'portrait_4_5') return { w: 512, h: 640 };
    return { w: 640, h: 384 };
  }
  const vertical = (aspectKey === 'vertical' && qualityKey !== 'quick');
  return vertical ? { w: preset.h, h: preset.w } : { w: preset.w, h: preset.h };
}
// VA-20: the I2V "external audio" (mux) slot — was a raw path text box, the
// only non-picker file input on the video form. This is deliberately a
// smaller drop/click zone than the full .picker component (no recent-uploads
// strip, no image preview machinery — none of that applies to audio), but
// the same interaction shape as the Lip-sync tab's audio slot.
function i2vAudioRenderSlot(path) {
  const hint = document.getElementById('i2vAudioSlotHint');
  if (!hint) return;
  if (path) {
    const name = String(path).split('/').pop();
    hint.innerHTML = '<svg class="ph" aria-hidden="true" style="width:16px;height:16px;vertical-align:-3px;margin-right:6px;"><use href="#ph-music-notes"/></svg>'
      + escapeHtml(name)
      + '<div class="hint" style="margin-top:4px"><a href="#" onclick="event.stopPropagation();event.preventDefault();i2vAudioSet(\'\');">Remove</a></div>';
  } else {
    hint.textContent = T('queue.drop_a_wav_mp3_m4a', 'Drop a WAV / MP3 / M4A / FLAC here, or click to pick a file.');
  }
}
function i2vAudioSet(path) {
  const el = document.getElementById('audio');
  if (el) el.value = path || '';
  i2vAudioRenderSlot(path);
  updateDerived();
}
async function i2vAudioUpload(file) {
  if (!file) return;
  const hint = document.getElementById('i2vAudioSlotHint');
  if (hint) hint.textContent = `Uploading ${file.name}…`;
  try {
    const fd = new FormData();
    fd.append('audio', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || 'upload failed');
    i2vAudioSet(data.path);
  } catch (e) {
    i2vAudioRenderSlot(document.getElementById('audio')?.value || '');
    if (typeof phosToast === 'function') {
      phosToast(T('queue.audio_upload_failed', 'Audio upload failed: ') + (e.message || e), { kind: 'danger' });
    } else {
      alert(T('queue.audio_upload_failed', 'Audio upload failed: ') + (e.message || e));
    }
  }
}
(function wireI2vAudioSlot() {
  const slot = document.getElementById('i2vAudioSlot');
  const input = document.getElementById('i2vAudioFileInput');
  if (!slot || !input) return;
  slot.addEventListener('click', () => input.click());
  slot.addEventListener('dragover', (e) => { e.preventDefault(); slot.classList.add('drop-active'); });
  slot.addEventListener('dragleave', () => slot.classList.remove('drop-active'));
  slot.addEventListener('drop', (e) => {
    e.preventDefault();
    slot.classList.remove('drop-active');
    if (e.dataTransfer?.files?.[0]) i2vAudioUpload(e.dataTransfer.files[0]);
  });
  input.addEventListener('change', () => {
    if (input.files?.[0]) i2vAudioUpload(input.files[0]);
  });
  // boot.js runs before this module and already set #audio.value to
  // BOOT.default_audio — pick that up so the slot doesn't show an empty
  // state for a field that already has a value.
  i2vAudioRenderSlot(document.getElementById('audio')?.value || '');
})();

function applyAspect(key) {
  if (!ASPECTS[key]) return;
  const q = document.getElementById('quality').value;
  if (q === '1080p') {
    const useKey = (key === 'vertical') ? 'vertical' : 'landscape';
    document.getElementById('aspect').value = useKey;
    const dims = _aspectDims(useKey, q);
    document.getElementById('width').value  = dims.w;
    document.getElementById('height').value = dims.h;
    if (typeof globalThis.proSpeedRefreshSelection === 'function') globalThis.proSpeedRefreshSelection();
    updateCustomizeSummary();
    updateDerived();
    return;
  }
  document.getElementById('aspect').value = key;
  // Aspect controls dimensions only when the active preset has a choice
  // (Standard / High at 1280×704 vs 704×1280, or the fixed 1:1 / 4:5
  // cells). Quick is fixed 4:3 and ignores the aspect picker (the row is
  // hidden in that state, so this path normally won't fire — defensive in
  // case of programmatic calls).
  if (q === 'quick') return;
  const dims = _aspectDims(key, q);
  document.getElementById('width').value  = dims.w;
  document.getElementById('height').value = dims.h;
  if (typeof rememberLtxPickerSize === 'function' && rememberLtxPickerSize()) renderTierAxes('ltx');
  updateCustomizeSummary();
  updateDerived();
}

// applyQuality is kept as a tiny shim — old call sites (mode switching,
// etc.) call it expecting "set steps for the active quality." The
// dimensions are now owned by setQuality / applyAspect.
function applyQuality() {
  const q = document.getElementById('quality').value;
  if (_qualityUsesHq(q)) {
    document.getElementById('steps').value = 18;
  } else {
    document.getElementById('steps').value = 8;       // every distilled canvas
  }
  updateCustomizeSummary();
  updateDerived();
}

function durationToFrames(s) {
  const k = Math.max(0, Math.round(s * FPS / 8));
  return k * 8 + 1;
}
function framesToDuration(f) { return ((f - 1) / FPS).toFixed(2); }

// LTX 2.3 requires frame counts in the form 1 + 8k (one keyframe + N
// VAE-temporal blocks of 8 frames each). Typing "100" or "240" wastes
// compute on partially-filled trailing latents — the pipeline rounds
// up internally but charges for the empty slots. Snap on blur to the
// nearest valid value below + 1 (so we never silently render *more*
// than the user asked for, only less or equal).
function snapFramesTo8kPlus1() {
  const el = document.getElementById('frames');
  if (!el) return;
  const v = parseInt(el.value) || 0;
  if (v < 1) { el.value = 9; return; }
  // FLOOR to the 8k+1 grid — never up. Math.round could snap 100 → 105,
  // which broke the "never render more than you asked for" promise the
  // hint makes; the server (make_job) floors the same way, so what the box
  // settles on is what the job records and what the engine delivers.
  const k = Math.max(1, Math.floor((v - 1) / 8));
  const snapped = k * 8 + 1;
  if (snapped !== v) {
    el.value = snapped;
    // Reflect the change in duration too, since they're bound.
    document.getElementById('duration').value = framesToDuration(snapped);
  }
}

// VC-15: the Avoid box takes input on every quality, but the distilled Q4
// lane (Quick/Balanced/Standard T2V+I2V) has no unconditional branch to run
// it against — the box's own hint said so in 10px grey text, but nothing on
// the box ITSELF, or on its collapsed toggle, showed it. Reads the same
// registry facts as everything else that draws this line (_qualityUsesHq),
// so "does Avoid work right now" can never disagree with the quality chips.
function avoidIsIgnored() {
  const mode = (document.getElementById('mode') || {}).value || 't2v';
  if (currentMode === 'extend' || currentMode === 'keyframe' || mode === 'a2v') return false;
  if (mode !== 't2v' && mode !== 'i2v' && mode !== 'i2v_clean_audio') return false;
  const quality = (document.getElementById('quality') || {}).value || 'balanced';
  return typeof _qualityUsesHq === 'function' ? !_qualityUsesHq(quality) : false;
}
function updateAvoidIgnoredState() {
  const note = document.getElementById('avoidIgnoredNote');
  const ta = document.getElementById('negative_prompt');
  const qLabel = document.getElementById('avoidIgnoredQuality');
  const lbl = document.getElementById('avoidToggleLabel');
  const row = document.getElementById('avoidRow');
  if (!note || !ta) return;
  const ignored = avoidIsIgnored();
  note.hidden = !ignored;
  ta.classList.toggle('is-ignored', ignored);
  if (qLabel) {
    let cell = (typeof ltxCurrentCell === 'function') ? ltxCurrentCell() : null;
    qLabel.textContent = (cell && cell.quality_label) || 'this quality';
  }
  if (lbl && row) {
    const open = row.classList.contains('show');
    lbl.textContent = open ? T('queue.avoid', 'Avoid −')
      : (ignored ? `Avoid + (off at ${(qLabel && qLabel.textContent) || 'this quality'})` : T('queue.avoid_2', 'Avoid +'));
  }
}

let _h3DerivedMode = null;
// VA-11 / VA-12: keyframe and extend each run a DIFFERENT pipeline than
// whatever the Quality strip's w/h/steps form fields say — keyframe always
// renders Q8 two-stage at this Mac's clamped canvas, extend runs its own
// step count at its own clamp. Pricing those off the raw form fields (what
// updateDerived did for every other mode) is exactly the bug: the summary
// showed the Quality pill's number for a render that was never going to be
// that size, that quality, or that fast. Both prices are computed
// server-side (ltx_mode_price_card, BOOT.tier / /status tier) and read here
// verbatim — the browser prices nothing of its own (Structure Law §6).
// 4.17 Codex EST-7: BOOT's keyframe card is priced at 5 s on the default
// canvas. The shape the form actually holds (duration, aspect) is priced by
// GET /keyframe/estimate — debounced, sequence-guarded, cached per shape —
// and both readers (this footer and the Shot setup summary) repaint when
// it lands. Returns {card, pending}: card is null only when keyframe isn't
// available on this Mac; pending means the eta is still being priced.
const _kfPriceCache = {};
let _kfPriceSeq = 0;
let _kfPriceTimer = null;
function keyframePriceFor() {
  const tier = (typeof BOOT !== 'undefined' && BOOT.tier) || {};
  const base = tier.keyframe_price || null;
  if (!base) return { card: null, pending: false };
  const num = (id) => parseInt((document.getElementById(id) || {}).value || 0, 10) || 0;
  const frames = num('frames'), w = num('width'), h = num('height');
  const key = `${frames}|${w}|${h}`;
  if (_kfPriceCache[key]) return { card: _kfPriceCache[key], pending: false };
  clearTimeout(_kfPriceTimer);
  const seq = ++_kfPriceSeq;
  _kfPriceTimer = setTimeout(async () => {
    try {
      const r = await fetch(`/keyframe/estimate?frames=${frames}&width=${w}&height=${h}`);
      const d = await r.json();
      if (!d || !d.ok) return;
      _kfPriceCache[key] = d;
      if (seq !== _kfPriceSeq) return;
      const modeEl = document.getElementById('mode');
      if (modeEl && modeEl.value === 'keyframe') updateDerivedForClampedMode('keyframe');
      if (typeof updateShotSetupSummary === 'function') { try { updateShotSetupSummary(); } catch (e) {} }
    } catch (e) { /* the pending line stays; the next change retries */ }
  }, 150);
  return { card: base, pending: true };
}
function updateDerivedForClampedMode(mode) {
  const tier = (typeof BOOT !== 'undefined' && BOOT.tier) || {};
  const derivedFooter = document.getElementById('derivedFooter');
  let card = null, line = '';
  if (mode === 'keyframe') {
    const kp = keyframePriceFor();
    card = kp.card;
    line = card
      ? (kp.pending
        ? `${escapeHtml(card.pipeline_note)} · pricing…`
        : `${escapeHtml(card.pipeline_note)} · <strong>${card.width}×${card.height}</strong> · ${escapeHtml(card.eta)}`)
      : T('queue.needs_more_memory_than_this', 'Needs more memory than this Mac has for keyframe (FFLF) rendering.');
    if (kp.pending) card = null;   // the canvas below is not known yet either
  } else if (mode === 'extend') {
    const proOn = (document.getElementById('extend_steps') || {}).value === '30';
    card = proOn ? tier.extend_price_pro : tier.extend_price_draft;
    // VC-25: the seconds actually being added (rounded up to the
    // 8-video-frame latent grid, same arithmetic as syncExtendDuration())
    // and the direction — never the T2V width/height/frames fields, which
    // describe a shot Extend isn't building. VA-12: the canvas is this
    // Mac's Extend clamp and the ETA is priced server-side per latent count.
    const secEl = document.getElementById('extend_seconds');
    const dirEl = document.getElementById('extend_direction');
    const sec = secEl ? (parseFloat(secEl.value) || 0) : 0;
    const latents = Math.max(1, Math.ceil(sec * 24 / 8));
    const actualSec = (latents * 8 / 24).toFixed(1);
    const dir = (dirEl && dirEl.value === 'before') ? 'before' : 'after';
    const eta = card ? ((card.eta_by_latents || {})[String(latents)] || card.eta) : '';
    line = card
      ? `<strong>+${actualSec}s ${dir} · Q8</strong> · ≤${Math.max(card.width, card.height)} px · ${escapeHtml(eta)}`
      : T('queue.needs_more_memory_than_this_2', 'Needs more memory than this Mac has for Extend.');
  }
  if (derivedFooter) derivedFooter.innerHTML = line;
  const qualityMeta = document.getElementById('qualityMeta');
  if (qualityMeta && card) qualityMeta.textContent = `${card.width}×${card.height}`;
}
// Old drafts and clips have no preset marker. Only recognise the two full
// source canvases, never a smaller saved size that happens to match a clamp.
function rememberLtxPickerSize(restored) {
  if (typeof BOOT === 'undefined' || !BOOT.ltx?.picker_sizes) return;
  const w = document.getElementById('width'), h = document.getElementById('height');
  delete w.dataset.ltxPickerSize;
  const qualities = ['balanced', 'standard'];
  if (!qualities.includes(ltxCurrentQuality())) return;
  if (restored && !restored.pickerPreset) {
    const vertical = document.getElementById('aspect').value === 'vertical';
    const full = BOOT.ltx.qualities.some(q => qualities.includes(q.key)
      && q.native_width === Number(vertical ? h.value : w.value)
      && q.native_height === Number(vertical ? w.value : h.value));
    if (!full || restored.engine === 'h3') return;
  }
  w.dataset.ltxPickerSize = w.value + 'x' + h.value;
  return true;
}

let ltxPickerQuery;
let ltxPickerTimer;
function refreshLtxPickerSizes(opts) {
  opts = opts || {};
  if (typeof BOOT === 'undefined' || !BOOT.ltx?.picker_sizes) return;
  if (currentEngine() !== 'ltx' || !['t2v', 'i2v', 'i2v_clean_audio'].includes(document.getElementById('mode')?.value)) {
    clearTimeout(ltxPickerTimer);
    ltxPickerQuery = undefined;
    return;
  }
  const form = new FormData(document.getElementById('genForm'));
  const query = new URLSearchParams();
  for (const key of ['mode', 'quality', 'frames', 'prompt', 'prompt_plain', 'dialogue_lang',
    'character_id', 'character_ids', 'voice_character_id', 'voice_id', 'voice_method',
    'speaker_voices', 'no_voice', 'hdr', 'crisper_detail', 'pro_speedup_choice', 'pro_fast_draft',
    'schedule_preset', 'temporal_mode', 'accel', 'i2v_reference_mode', 'upscale', 'upscale_method']) {
    if (form.get(key)) query.set(key, form.get(key));
  }
  if (!document.getElementById('width').dataset.ltxPickerSize) {
    query.set('width', form.get('width'));
    query.set('height', form.get('height'));
  }
  query.set('styles', (form.get('loras') && form.get('loras') !== '[]') ? '1' : '0');
  // A Pro installation may become offered while the same form is open.
  const signature = JSON.stringify([query.toString(), form.get('loras'), !!globalThis.proSpeedStatus?.offered]);
  if (!opts.force && ltxPickerQuery?.signature === signature) return;
  // Compare request identities too: on -> off -> on may return out of order.
  const request = { signature };
  ltxPickerQuery = request;
  clearTimeout(ltxPickerTimer);
  // Never display a previous recipe while the server resolves the new one.
  // Both tables come from the worker's sizing rule. Preserve custom inputs.
  const repaint = sizes => {
    BOOT.ltx.picker_sizes = sizes;
    const w = document.getElementById('width'), h = document.getElementById('height');
    if (w.dataset.ltxPickerSize === w.value + 'x' + h.value) {
      const dims = _aspectDims(document.getElementById('aspect').value, ltxCurrentQuality());
      w.value = dims.w;
      h.value = dims.h;
      rememberLtxPickerSize();
    }
    renderTierAxes('ltx');
    updateCustomizeSummary();
    if (!opts.deriving || sizes !== BOOT.ltx.picker_safe) updateDerived();
  };
  const safe = BOOT.ltx.picker_safe;
  // Finish has already been priced by the server. Mirror only that one
  // resolved cell while fetching the remaining choices for the loaded form.
  const target = opts.finishTarget;
  const aspect = document.getElementById('aspect').value;
  repaint(target ? { ...safe, [target.key]: { ...safe[target.key], [aspect]: target } } : safe);
  if (ltxPickerQuery !== request) return;
  ltxPickerTimer = setTimeout(async () => {
    try {
      const response = await fetch('/ltx/picker-sizes', {method: 'POST', body: query});
      if (!response.ok) throw new Error();
      const sizes = await response.json();
      if (ltxPickerQuery !== request || currentEngine() !== 'ltx'
          || document.getElementById('mode').value !== query.get('mode')) return;
      if (!sizes?.standard_5s || !sizes?.balanced_5s) throw new Error();
      repaint(sizes);
    } catch (_) {
      // Leave the compact table in place. Allow the next edit to retry.
      if (ltxPickerQuery === request) {
        if (target) repaint(safe);
        ltxPickerQuery = undefined;
      }
    }
  }, 100);
}

function updateDerived() {
  if (typeof refreshLtxPickerSizes === 'function') refreshLtxPickerSizes({deriving: true});
  // S7HT9P7G: guarded like windowPromptsInput below; the fake-browser
  // harnesses extract updateDerived without the Face Fix plan helper.
  if (typeof refreshFaceFixPlan === 'function') refreshFaceFixPlan();
  // The per-window hint counts windows for the CURRENT length, so it has to
  // move when the length does, not only when the pill is clicked.
  if (typeof windowPromptsInput === 'function') { try { windowPromptsInput(); } catch (e) {} }
  // VA-13: the Extend clamp note has to repaint on every mode switch (BOOT
  // data doesn't change, but the note is only relevant — and only in the
  // DOM's visible path — while Extend is the active mode).
  if (typeof refreshExtendClampNote === 'function') { try { refreshExtendClampNote(); } catch (e) {} }
  // VC-29/H3-01/VA-02: the crop-preview overlay tracks whatever the render
  // canvas currently is (#width/#height for 'image' — LTX or H3, since both
  // engines mirror their resolved canvas into those same fields — and A2V's
  // own width/height for 'a2v_image'), so it has to repaint on every change
  // that could move that canvas: quality/length/orientation pills, custom
  // W×H edits, and a fresh image pick. Routing through here (updateDerived
  // is already the one function all of those call) is the single point
  // that covers every trigger without threading a new hook to each one.
  if (typeof refreshPickerCropOverlays === 'function') { try { refreshPickerCropOverlays(); } catch (e) {} }
  if (globalThis.proSpeedStatus
      && (globalThis.proSpeedStatus.standard_720 || globalThis.proSpeedStatus.native_1080)
      && typeof proSpeedRefreshSelection === 'function') {
    try { proSpeedRefreshSelection(); } catch (e) {}
  }
  const mode = document.getElementById('mode').value;
  // VA-11/12: keyframe and extend price a pipeline the Quality strip does
  // not describe, so their summary comes from the server's price card
  // (updateDerivedForClampedMode) — but that must not RETURN from here:
  // everything below the footer (which form sections show for this mode,
  // the keyframe slots, the frames gate) still has to run, or switching to
  // Extend / Keyframe would leave the previous mode's sections on screen.
  // On H3 both are priced by the H3 footer line (the H3 cell), not LTX's card.
  const clampedMode = (mode === 'keyframe' || currentMode === 'extend')
    && document.body.dataset.engine !== 'h3';
  const w = parseInt(document.getElementById('width').value || 0);
  const h = parseInt(document.getElementById('height').value || 0);
  const f = parseInt(document.getElementById('frames').value || 0);
  const dur = framesToDuration(f);

  const upscale = document.getElementById('upscale')?.value || 'off';
  let finalRes = `<strong>${w}×${h}</strong>`;
  if (upscale === 'fit_720p') {
    const tw = w >= h ? 1280 : 720;
    const th = w >= h ? 720 : 1280;
    finalRes = `${w}×${h} → <strong>${tw}×${th}</strong> fit`;
  } else if (upscale === 'x2') {
    finalRes = `${w}×${h} → <strong>${w * 2}×${h * 2}</strong>`;
  } else {
    let pw = w, ph = h;
    if (w === 704 && h % 16 === 0) pw = 720;
    if (h === 704 && w % 16 === 0) ph = 720;
    const padded = (pw !== w || ph !== h) && mode === 'i2v_clean_audio';
    finalRes = padded ? `${w}×${h} → <strong>${pw}×${ph}</strong>` : `<strong>${w}×${h}</strong>`;
  }
  const accel = document.getElementById('accel')?.value || 'off';
  const accelText = accel === 'off' ? '' : ` · ${accel === 'turbo' ? T('queue.turbo', 'Turbo') : T('queue.boost', 'Boost')}`;
  const temporal = document.getElementById('temporal_mode')?.value || 'native';
  let temporalText = '';
  if (temporal === 'fps12_interp24') {
    const intervalSec = Math.max(0, (f - 1) / FPS);
    const sourceFrames = Math.max(1, Math.round(intervalSec * 12 / 8)) * 8 + 1;
    temporalText = ` · LTX ${sourceFrames}f @ 12fps → ${FPS}fps`;
  }

  // VC-27: this used to ALSO write the identical numbers into a standalone
  // "Duration ... · ... · Steps ..." box (#derived) that sat unconditionally
  // between the Advanced disclosure and the sticky footer — a plain
  // Balanced 5s render showed the same duration/resolution three times at
  // once (the collapsed Shot-setup summary, this box, and the footer line
  // below). #derived carried no information the footer's own line didn't
  // already have, and unlike the two `<summary>` texts it was never a
  // disclosure's collapsed-state indicator (nothing lived inside a
  // `<details>` to reveal), so there was nothing to preserve by keeping it.
  // Dropped outright; see the enhanced footer line below, which is now the
  // one place this information lives.

  // Compact derived line in the sticky action footer — same info, tighter
  // typography. Lets the user see what they're about to render WITHOUT
  // scrolling back to the customize disclosure. Mirrors the Customize
  // summary style (just dimensions + duration; full details stay in the
  // expanded Customize body).
  const derivedFooter = document.getElementById('derivedFooter');
  if (clampedMode) {
    updateDerivedForClampedMode(currentMode === 'extend' ? 'extend' : 'keyframe');
  } else if (derivedFooter) {
    const onH3 = typeof currentEngine === 'function' && currentEngine() === 'h3'
      && typeof h3EstimateLine === 'function';
    // H3: the speed, the shape, the optional Face Fix, and what it all costs.
    const h3Line = onH3 ? h3EstimateLine() : '';
    // VC-27: "one live summary line directly above Generate, including the
    // ETA" — the footer line is that one line now. T2V/I2V read the same
    // quality cell the chip strip renders from (ltxCurrentCell / ltxCellEta,
    // engines.js), so the label and the ETA can never disagree with what
    // the chips themselves show. Scoped to t2v/i2v on purpose: every other
    // mode (Restore, Control, Ingredients, Upscale...) doesn't sit on the
    // quality ladder the same way, and keeps the plain dimensions+duration
    // line it always had.
    const ltxLine = (!onH3
                     && (currentMode === 't2v' || currentMode === 'i2v')
                     && typeof ltxCurrentCell === 'function')
      ? (() => {
          const cell = ltxCurrentCell();
          if (!cell || !cell.quality_label) return null;
          let deliveredRes = `${w}×${h}`;
          if (cell.picker_size && BOOT.ltx.picker_sizes !== BOOT.ltx.picker_safe) {
            deliveredRes = cell.delivered_spec;
          } else if (upscale === 'fit_720p') {
            deliveredRes = (w >= h) ? '1280×720' : '720×1280';
          } else if (upscale === 'x2') {
            deliveredRes = `${w * 2}×${h * 2}`;
          }
          const eta = (typeof ltxCellEta === 'function') ? ltxCellEta(cell) : '';
          return `${cell.quality_label} · ${dur}s · ${deliveredRes}`
               + (eta ? ` · ${eta}` : '');
        })()
      : null;
    derivedFooter.innerHTML = h3Line
      ? `<strong>${escapeHtml(h3Line)}</strong> · ${dur}s`
      : ltxLine
      ? `<strong>${escapeHtml(ltxLine)}</strong>`
      : `<strong>${dur}s</strong> · ${finalRes}${temporalText}${accelText}`;
    // The Fast estimate depends on the mode (Image mode encodes a keyframe),
    // so a mode switch re-prices the H3 cards.
    if (onH3 && _h3DerivedMode !== mode) {
      _h3DerivedMode = mode;
      if (typeof renderH3Axes === 'function') { try { renderH3Axes(); } catch (e) {} }
      if (typeof renderH3Turbo === 'function') { try { renderH3Turbo(); } catch (e) {} }
    }
  }
  // Also update the Quality strip's right-side meta line (e.g. "5s · 1024×576")
  // so the Quality picker block reads as a self-contained summary.
  const qualityMeta = document.getElementById('qualityMeta');
  if (qualityMeta && !clampedMode) {
    const qBare = `${w}×${h}`;
    qualityMeta.textContent = `${dur}s · ${qBare}`;
  }

  const warns = [];
  // Hailuo H3 counts frames on a 17n+5 grid, not LTX's 8k+1, and its tiers
  // are fixed — so the 8k+1 nudge is not just irrelevant there, it's wrong
  // (it told the user 124 was a mistake when 124 is the HQ·5s tier). H3's
  // canvas rule is /32 (its runner's own grid, stamped from the tier cell
  // anyway); every LTX lane is TWO-STAGE and floors the canvas to /64 —
  // warning about /32 there let a 1000-wide request pass while the engine
  // rendered 960 with a sidecar claiming 1000 (the CUSTOMIZE audit's
  // "Width × Height LIES" row). Each warning states what WILL render;
  // make_job normalizes the job to the same numbers.
  const _h3Active = document.body.dataset.engine === 'h3';
  const _grid = _h3Active ? 32 : 64;
  if (w % _grid !== 0) {
    const eff = Math.max(_grid, Math.floor(w / _grid) * _grid);
    warns.push(_h3Active
      ? `Width ${w} isn't a multiple of 32 (closest ${Math.round(w / 32) * 32})`
      : `Width ${w} renders at ${eff} — the two-stage engine needs multiples of 64`);
  }
  if (h % _grid !== 0) {
    const eff = Math.max(_grid, Math.floor(h / _grid) * _grid);
    warns.push(_h3Active
      ? `Height ${h} isn't a multiple of 32 (closest ${Math.round(h / 32) * 32})`
      : `Height ${h} renders at ${eff} — the two-stage engine needs multiples of 64`);
  }
  if (!_h3Active && f > 1 && (f - 1) % 8 !== 0) {
    const eff = Math.max(1, Math.floor((f - 1) / 8) * 8 + 1);
    warns.push(T('queue.frames_snap_down_to_the', 'Frames snap down to {eff} (the 8k+1 grid)', {eff}));
  }
  if (temporal === 'fps12_interp24') {
    warns.push('12→24fps is experimental; check dialogue lip-sync and fast motion');
  }
  const banner = document.getElementById('warnBanner');
  if (warns.length) { banner.innerHTML = '<svg class="ph" aria-hidden="true" style="margin-right:6px;vertical-align:-2px"><use href="#ph-warning-fill"/></svg>' + warns.join(' · '); banner.classList.add('show'); }
  else banner.classList.remove('show');

  // Mode-aware visibility
  const inI2V = mode === 'i2v' || mode === 'i2v_clean_audio';
  const inImageFlow = inI2V || currentMode === 'keyframe';
  // One Shot ships i2v when its anchor is set, but the anchor has its own
  // surface inside the One Shot panel — Image mode's picker stays folded.
  document.getElementById('imageSection').classList.toggle('show', inI2V && currentMode !== 'keyframe');
  // The reference-use row lives inside that section and follows the same
  // mode question, plus the server's 2.5-only availability flag.
  if (typeof _applyI2vRefModeVisibility === 'function') {
    try { _applyI2vRefModeVisibility(); } catch (_) {}
  }
  // Add sound (H3) shares Extend's source-clip picker; the extend-only
  // controls fold under body[data-vmode="v2a"] in panel.css.
  document.getElementById('extendSection').classList.toggle('show',
    currentMode === 'extend' || currentMode === 'v2a');
  // Colorize (restore) shows its own source-video picker. Unlike Extend it
  // KEEPS the sizing + quick-metrics rows below (the source's own dims/length
  // drive the output, but the prompt + seed still apply).
  // Face to keep (H3, Text/Image, a runner with --reference).
  const _h3Ref = document.getElementById('h3RefSection');
  if (_h3Ref) {
    const _ref = (globalThis.H3 && globalThis.H3.reference) || {};
    _h3Ref.classList.toggle('show', document.body.dataset.engine === 'h3' && !!_ref.supported
      && (currentMode === 't2v' || currentMode === 'i2v' || currentMode === 'character'));
  }
  if (typeof _h3RefsUpdate === 'function') _h3RefsUpdate();
  // Pictures (H3, Text / Character / Image) replaces Face to keep, References and the Image picker
  // on screen; their fields stay in the form underneath and the area writes them.
  if (typeof picturesSync === 'function') picturesSync();
  if (typeof picturesActive === 'function' && picturesActive()) {
    if (_h3Ref) _h3Ref.classList.remove('show');
    document.getElementById('imageSection').classList.remove('show');
  }
  if (typeof voicesSyncRenderField === 'function') voicesSyncRenderField();
  const _restoreSection = document.getElementById('restoreSection');
  if (_restoreSection) _restoreSection.classList.toggle('show', currentMode === 'restore');
  // Upscale ×2 — its own source picker + "keep the shot" slider. The source
  // drives dims (×2, capped) and length, so the sizing/quick-metrics rows
  // are hidden below, like Extend.
  const _upscaleSection = document.getElementById('upscaleSection');
  if (_upscaleSection) _upscaleSection.classList.toggle('show', currentMode === 'upscale');
  // Ingredients (multi-reference) — its own multi-image picker + action field.
  // Like Colorize it KEEPS the sizing/quick-metrics rows (frames apply; the
  // sheet drives the rest).
  const _ingredientsSection = document.getElementById('ingredientsSection');
  if (_ingredientsSection) _ingredientsSection.classList.toggle('show', currentMode === 'ingredients');
  // Control (Union) — its own control-video picker. Like Colorize it KEEPS the
  // sizing/quick-metrics rows (the control clip drives dims/length; prompt +
  // seed still apply).
  const _controlSection = document.getElementById('controlSection');
  const _remakeOn = currentMode === 'control' && document.body.dataset.remake === '1';
  if (_controlSection) _controlSection.classList.toggle('show', currentMode === 'control' && !_remakeOn);
  // Remake shares Motion Control's mode and takes its place in the form.
  const _remakeSection = document.getElementById('remakeSection');
  if (_remakeSection) _remakeSection.classList.toggle('show', _remakeOn);
  if (typeof remakeModeChanged === 'function') remakeModeChanged(_remakeOn);
  document.getElementById('keyframeSection').classList.toggle('show', currentMode === 'keyframe');
  // Keyframe toggle row — visible only in keyframe mode
  const kfToggleRow = document.getElementById('kfToggleRow');
  // Feedback 6: the mode tiles (Start & end / Keyframes) choose; the old toggle is never shown.
  if (kfToggleRow) kfToggleRow.style.display = 'none';
  if (currentMode === 'keyframe' && typeof keyframeGridLayout === 'function') keyframeGridLayout();
  if (typeof clipPickMarkAll === 'function') clipPickMarkAll();
  renderKeyframeDynamicSlots();
  if (currentMode === 'keyframe') {
    maybeScaleTouchedKeyframeTiming(window._kfTimingLastFrames, f);
  }
  syncKeyframeTiming();
  document.getElementById('sizingSection').classList.toggle('show', currentMode !== 'extend' && currentMode !== 'upscale');
  // quickMetricsRow (Duration / Frames / Seed) doesn't apply to Extend
  // (extend_seconds drives the new content; the source video provides
  // the rest) nor to Upscale ×2 (source dims ×2 + source length). Hide it
  // there, show otherwise.
  const qmr = document.getElementById('quickMetricsRow');
  if (qmr) qmr.classList.toggle('show', currentMode !== 'extend' && currentMode !== 'upscale');
  document.getElementById('audioSection').classList.toggle('show', mode === 'i2v_clean_audio');
  // I2V audio source picker (Advanced) — only relevant in I2V flow.
  // In T2V/Extend/FFLF the model generates audio jointly; there's nothing
  // to swap out, so the dropdown is just noise.
  const i2vAudioSec = document.getElementById('i2vAudioModeSection');
  if (i2vAudioSec) i2vAudioSec.classList.toggle('show', inI2V);
  // Width/height stays visible in image flows too. (Restored 2026-06-03: the
  // 2026-05-17 simplification hid it for I2V/FFLF, which cost users the custom
  // I2V sizing they relied on.) The image still drives the DEFAULT —
  // snapAspectToImage() auto-snaps aspect+dims on upload so the common case
  // can't cover-crop a 16:9 photo into 9:16 — but the inputs are now editable
  // so power users can set an exact custom size. Safe on low-RAM Macs: the
  // server-side per-tier clamp (tier_max_dim → make_job, ~line 6806) caps base
  // (<48 GB) I2V at 768 regardless of what's typed, so this can't push to swap.
  const dimsRow = document.getElementById('dimsRow');
  if (dimsRow) dimsRow.style.display = '';

  if (typeof updateAvoidIgnoredState === 'function') { try { updateAvoidIgnoredState(); } catch (e) {} }

  // Image previews are now part of the picker component itself — the
  // preview <img> + clear button live inside .picker-drop and are toggled
  // by pickerSetImage(). No per-mode preview management here anymore;
  // the old imagePreview / startImagePreview / endImagePreview elements
  // are gone.
  _updateKeyframeFramesGate();
  if (typeof _syncShotFormStepHeaders === 'function') { try { _syncShotFormStepHeaders(); } catch (e) {} }
}

function _syncShotFormStepHeaders(hoveredChip) {
  const modeSub = document.getElementById('sfModeSub');
  if (modeSub) {
    const remixWrap = document.getElementById('remixSubGroup');
    const remixOpen = !!(remixWrap && remixWrap.style.display !== 'none' && !remixWrap.hidden);
    const chip = hoveredChip
      || (remixOpen ? document.querySelector('#remixSubGroup .mode-chip.active') : null)
      || document.querySelector('#modeGroup .mode-chip.active');
    const sub = chip ? chip.querySelector('.mc-sub') : null;
    let txt = sub ? (sub.textContent || '').trim() : '';
    if (sub && sub.dataset.uses) txt = (txt ? txt + ' · ' : '') + 'uses ' + sub.dataset.uses;
    modeSub.textContent = txt ? '· ' + txt : '';
  }
  const refsBox = document.querySelector('#genForm .composer-card > .composer-refs');
  const inHead = document.getElementById('sfStepInputs');
  const inSub = document.getElementById('sfInputsSub');
  if (refsBox && inHead) {
    const hasVisibleInput = Array.from(refsBox.children).some(ch => {
      if (ch === inHead || ch.hidden) return false;
      if (ch.style && ch.style.display === 'none') return false;
      if (ch.classList.contains('mode-only') && !ch.classList.contains('show')) return false;
      if (ch.id === 'manualCharactersPickerSlot' && document.body.classList.contains('px-on')) return false;
      return true;
    });
    refsBox.classList.toggle('is-empty', !hasVisibleInput);
    inHead.hidden = !hasVisibleInput;
    if (inSub && hasVisibleInput) {
      const m = (typeof currentMode !== 'undefined' && currentMode) || 't2v';
      const subMap = {
        t2v: T('shotForm.sub_optional_cast_voice', 'optional · characters & voice'),
        character: T('shotForm.sub_pick_chars', 'pick characters & voices'),
        i2v: T('shotForm.sub_first_frame', 'first frame · required'),
        keyframe: T('shotForm.sub_keyframes', 'keyframe pictures · required'),
        extend: T('shotForm.sub_source_clip', 'clip to continue · required'),
        v2a: T('shotForm.sub_v2a_clip', 'clip to score · required'),
        ingredients: T('shotForm.sub_ingredients', '2–8 reference images · required'),
        control: T('shotForm.sub_control_clip', 'motion clip · required'),
        restore: T('shotForm.sub_restore_clip', 'clip to colorize · required'),
        upscale: T('shotForm.sub_upscale_clip', 'clip to fix · required'),
      };
      inSub.textContent = subMap[m] || T('shotForm.sub_optional', 'optional');
    }
  }
}
document.addEventListener('DOMContentLoaded', () => {
  const mg = document.getElementById('modeGroup');
  if (mg) {
    mg.addEventListener('mouseover', (e) => {
      const c = e.target.closest('.mode-chip');
      if (c) _syncShotFormStepHeaders(c);
    });
    mg.addEventListener('mouseleave', () => _syncShotFormStepHeaders(null));
  }
  _syncShotFormStepHeaders(null);
});

// VA-25: FFLF/Keyframes needs both a start and an end frame, and used to say
// so only in a native alert() AFTER Generate was clicked (Generate stayed
// enabled the whole time). Same inline-reason pattern as stage.js's
// invalidReason and the Q8/pack-blocked gates just above updateDerived() —
// disable the button and explain why in its title, rather than let the user
// find out after the click. Runs on every updateDerived() (which already
// fires on every picker change via pickerSetImage → updateDerived()).
const _KF_FRAMES_REASON = T('queue.pick_both_a_start_frame', 'Pick both a start frame and an end frame before generating.');
function _updateKeyframeFramesGate() {
  const genBtn = document.getElementById('genBtn');
  if (!genBtn) return;
  if (currentMode !== 'keyframe') {
    if (genBtn.disabled && genBtn.title === _KF_FRAMES_REASON) {
      genBtn.disabled = false;
      genBtn.title = '';
    }
    return;
  }
  const startImg = (document.getElementById('start_image')?.value || '').trim();
  const endImg = (document.getElementById('end_image')?.value || '').trim();
  if (!startImg || !endImg) {
    genBtn.disabled = true;
    genBtn.title = _KF_FRAMES_REASON;
  } else if (genBtn.disabled && genBtn.title === _KF_FRAMES_REASON) {
    genBtn.disabled = false;
    genBtn.title = '';
  }
}

['width','height','frames','duration'].forEach(id => {
  const el = document.getElementById(id);
  // THE OTHER DIRECTION OF THE 7-SECOND LIE. The chips write these fields
  // correctly; these fields never repainted the chips. Type 14 into Duration
  // and the Length strip kept showing `5s` / `121f` / `~2 min` over a form
  // that would render 337 frames — the exact defect ltxCurrentLength()'s own
  // comment predicts, arriving from the side nobody wired.
  const repaintTiers = () => {
    if (typeof renderTierAxes === 'function') {
      try { renderTierAxes('ltx'); } catch (e) {}
    }
  };
  if (id === 'duration') {
    el.addEventListener('input', e => { document.getElementById('frames').value = durationToFrames(parseFloat(e.target.value) || 0); updateDerived(); repaintTiers(); });
  } else if (id === 'frames') {
    el.addEventListener('input', e => { document.getElementById('duration').value = framesToDuration(parseInt(e.target.value) || 0); updateDerived(); repaintTiers(); });
    el.addEventListener('blur', () => { snapFramesTo8kPlus1(); updateDerived(); repaintTiers(); });
  } else {
    // width / height: also refresh the Customize summary so "custom" flags
    // appear/disappear as the user types away from the preset values.
    el.addEventListener('input', () => { updateCustomizeSummary(); updateDerived(); repaintTiers(); });
  }
});
// A locked seed is part of the shape the closed Shot setup summary prints, and
// the field has never had a listener of its own (nothing else read it live).
document.getElementById('seed')?.addEventListener('input', () => {
  if (typeof updateCustomizeSummary === 'function') updateCustomizeSummary();
});
document.getElementById('keyframe_mid_seconds')?.addEventListener('input', () => {
  window._kfMidTouched = true;
  window._kfTimingTouched.mid = true;
  syncKeyframeTiming();
});
['02', '04', '05'].forEach(key => {
  document.getElementById(`keyframe_${key}_seconds`)?.addEventListener('input', () => {
    window._kfTimingTouched[key] = true;
    syncKeyframeTiming();
  });
});
// Picker hidden inputs no longer take user input — their value changes
// via pickerSetImage(), which already calls updateDerived(). No per-input
// listeners needed.

// VA-13: say Extend's hardware clamp BEFORE Generate, not only in the log
// once the 6-16 min render has already finished softer than the source. The
// number is BOOT.tier.extend_max_dim — the same one run_job_inner enforces
// (tier_max_dim("extend")) — so the two can never disagree.
function refreshExtendClampNote() {
  const el = document.getElementById('extendClampNote');
  if (!el) return;
  if (currentMode !== 'extend') { el.hidden = true; return; }
  const tier = (BOOT && BOOT.tier) || {};
  const cap = Number(tier.extend_max_dim || 0);
  if (!cap) {
    // 0 = unclamped on this Mac's tier (Roomy carries its own 1024 cap —
    // still worth a line; Studio is the only truly uncapped one).
    el.hidden = true;
    return;
  }
  el.hidden = false;
  // Feedback 4: a short line; the why is its tooltip.
  el.textContent = T('queue.extend_cap_short', 'Up to {cap}px on this Mac', { cap });
  el.title = `On this Mac (${tier.label || 'this tier'}), Extend renders `
    + `at up to ${cap}px on the longer side — a bigger source clip is `
    + T('queue.downscaled_to_fit_before_the', 'downscaled to fit before the new frames are added.');
}

// Auto-snap the aspect picker based on an image's actual dimensions.
// Avoids the 16:9-source-cropped-to-9:16-strip footgun.
//
// H3-01: H3's Image mode shares this SAME picker (key='image') and used to
// carry no orientation signal from the picture at all — a 900x1600 portrait
// upload left H3's own Orientation row on whatever it was last (often
// "Landscape", the default), so the server centre-cropped a portrait photo
// onto a landscape canvas and kept the torso, not the face. Both engines'
// orientation state are driven from the same probed aspect now, so a picked
// image always sets the right one for whichever engine is active.
function snapAspectToImage(path) {
  const probe = new Image();
  probe.onload = () => {
    const r = probe.naturalWidth / probe.naturalHeight;
    const target = r >= 1 ? 'landscape' : 'vertical';
    if (document.getElementById('aspect').value !== target) setAspect(target);
    if (currentEngine() === 'h3' && typeof setH3Orientation === 'function') {
      setH3Orientation(r >= 1 ? 'landscape' : 'portrait');
    }
  };
  probe.src = '/image?path=' + encodeURIComponent(path);
}

// VA-02: A2V kept its own free-form Width/Height fields fixed at whatever
// the user last typed (default 1024x576) no matter what picture was
// dropped in — so a 9:16 phone selfie, the single most common A2V input,
// rendered at 1024x576 and the vendored encoder's hardcoded centre crop
// kept the forehead and lost the mouth and chin (the report's own overlay:
// 24b-a2v-portrait-vs-frame0.png). Snaps toward the picture's aspect while
// keeping roughly the SAME render cost (area held constant, so this isn't
// also silently making the job bigger or slower) — the same spirit as
// snapAspectToImage's flip, just over free-form fields instead of a preset
// pair. Snapped to 32px (the field's own step) like audioStudioGenerate()
// already does at submit time.
function snapA2VSizeToImage(path) {
  const wEl = document.getElementById('audioStudioWidth');
  const hEl = document.getElementById('audioStudioHeight');
  if (!wEl || !hEl) return;
  const probe = new Image();
  probe.onload = () => {
    const r = probe.naturalWidth / probe.naturalHeight;
    if (!(r > 0) || !isFinite(r)) return;
    const area = Math.max(1, parseInt(wEl.value || '1024', 10))
               * Math.max(1, parseInt(hEl.value || '576', 10));
    let newH = Math.sqrt(area / r);
    let newW = area / newH;
    const snap32 = (v) => Math.max(256, Math.min(1920, Math.round(v / 32) * 32));
    wEl.value = String(snap32(newW));
    hEl.value = String(snap32(newH));
    if (typeof setA2vH3Orientation === 'function') {
      try { setA2vH3Orientation(probe.naturalHeight > probe.naturalWidth ? 'portrait' : 'landscape'); } catch (e) {}
    }
    if (typeof audioStudioDurationChanged === 'function') {
      try { audioStudioDurationChanged(); } catch (e) {}
    }
    if (typeof refreshPickerCropOverlays === 'function') {
      try { refreshPickerCropOverlays(); } catch (e) {}
    }
  };
  probe.src = '/image?path=' + encodeURIComponent(path);
}

// uploadImage() / uploadKeyframe() were replaced by the unified picker
// component (pickerUploadFile + refreshUploadsStrip). The /upload endpoint
// still drives the actual transfer; the only change is which JS calls it.

// ====== Image picker component ======
// One implementation, five call sites: I2V image, keyframe start/mid/end,
// and A2V a2v_image. Each picker carries a `key` (the hidden
// field's name); every DOM element it owns is suffixed with `_<key>` so
// we can wire listeners by lookup instead of a per-instance closure.
// `a2v_image` was added 2026-05-20 to replace the old bespoke
// studio-ref-slot in the Audio-to-Video tab with the same drop +
// preview + clear + recent-uploads-strip surface every other mode uses.
// ---- References (Pro ledger row h3-references): MiniMax H3's reference model, three pictures ----
// /status h3.references says, for this Mac: `locked` (Free: the same switch greyed, one line, the Pro
// door only when clicked), `offered` (Pro with the recipe: the switch is live), `available` (files
// built), `installing` with step/mb/total_mb, `error`, and `plan` (download, what stays, the free disk
// the build needs, memory floor). Shown only on H3 Text. On, the Face to keep photo is Picture 1 and
// two more slots open; before the first use the Get panel explains the download. The server
// re-checks everything (make_job keeps the fields only for H3 Text; the worker re-checks Pro, memory
// and files). Called from updateDerived() and on every /status tick.
function _h3RefsInfo() { return (globalThis.H3 && globalThis.H3.references) || {}; }
let _h3RefsRate = null;   // {t, mb, mbps}: the download speed, measured from the status ticks
function _h3RefsGb(x) { return (Math.round(Number(x || 0) * 10) / 10).toLocaleString(); }
function _h3RefsPlanText(pl) {
  return T('queue.h3_refs_plan', 'Before the first clip, References gets its own model: a one-time download of MiniMax’s reference model (about {dl} GB), then a build on this Mac that keeps about {keep} GB. While it builds it needs about {need} GB free. About 1 hour on a 100 Mbit connection (less on a faster one), plus about 10 minutes to build. You can keep working meanwhile, and a stopped download carries on where it stopped.',
    { dl: Math.round(pl.download_gb || 42.8), keep: _h3RefsGb(pl.keep_gb || 22.5), need: Math.round(pl.disk_need_gb || 66) });
}
function _h3RefsStepText(info) {
  const step = info.step || '';
  if (step === 'wait_render') return T('queue.h3_refs_step_wait_render', 'Downloaded. It builds when your Hailuo H3 clip has finished');
  if (step === 'wait_build') return T('queue.h3_refs_step_wait_build', 'Waiting for an earlier setup on this Mac to finish');
  if (step === 'build') return T('queue.h3_refs_step_build', 'Building it on this Mac (about 10 minutes)');
  if (step === 'check') return T('queue.h3_refs_step_check', 'Checking the download');
  if (step === 'adapter') return T('queue.h3_refs_step_adapter', 'Getting the last small file');
  if (step === 'download') return T('queue.h3_refs_step_download', 'Downloading');
  return T('queue.h3_refs_step_start', 'Starting');
}
function _h3RefsUpdate() {
  const block = document.getElementById('h3RefsBlock');
  if (!block) return;
  const info = _h3RefsInfo();
  const locked = !!info.locked;
  const show = document.body.dataset.engine === 'h3' && ['t2v', 'character'].includes(currentMode) && (!!info.offered || locked);
  block.style.display = show ? '' : 'none';
  block.classList.toggle('is-locked', locked);
  const sw = document.getElementById('h3_refs');
  if (sw && (!show || locked)) sw.checked = false;
  const on = show && !locked && !!(sw && sw.checked);
  const free = document.getElementById('h3RefsFreeLine');
  if (free) {
    free.hidden = !(show && locked);
    if (show && locked && typeof proSpotText === 'function') {
      const txt = proSpotText('h3-references', false);
      if (free.dataset.txt !== txt) { free.dataset.txt = txt; free.innerHTML = proNoteHtml(txt); }
    }
  }
  const hint = document.getElementById('h3RefsHint');
  if (hint) {
    hint.style.display = (on && info.available) ? '' : 'none';
    if (on && info.available && typeof h3SpeedPref === 'function') {
      if (hint.dataset && !hint.dataset.baseText) hint.dataset.baseText = hint.textContent || '';
      const skipped = [];
      const sp = h3SpeedPref();
      if (sp === 'fast') skipped.push(T('queue.h3_refs_item_fast', 'Fast'));
      if (typeof h3CleanSoundPref === 'function' && h3CleanSoundPref()) skipped.push(T('queue.h3_refs_item_clean_sound', 'Clean up sound'));
      const base = (hint.dataset && hint.dataset.baseText) || '';
      if (sp === 'flex' || sp === 'flex_turbo') {
        hint.textContent = base + ' ' + T('queue.h3_refs_flex_conflict', 'References runs on its own sampler and cannot use H3 Flex — switch to Hailuo H3, or turn References off.');
      } else {
        hint.textContent = skipped.length
          ? (base + T('queue.h3_refs_sampler_note', ' Uses its own sampler — {items} stay off while References is on (your choices return when you switch it off).', { items: skipped.join(', ') }))
          : base;
      }
    }
  }
  const p1 = document.getElementById('h3RefsP1');
  if (p1) p1.hidden = !(on && info.available);
  // While References renders, the Speed row does not apply (its own sampler), and Picture 1 is any
  // picture, not only a face: panel.css reads these two classes.
  document.body.classList.toggle('h3-refs-on', !!(on && info.available));
  const sec = document.getElementById('h3RefSection');
  if (sec) sec.classList.toggle('refs-on', !!(on && info.available));
  const more = document.getElementById('h3RefsMore');
  if (more) more.style.display = (on && info.available) ? '' : 'none';
  const get = document.getElementById('h3RefsGet');
  const gap = on && document.getElementById('h3_reference3')?.value && !document.getElementById('h3_reference2')?.value;
  const selection = gap ? {reason: 'gap'} : null;
  if (get) get.style.display = (on && (!info.available || selection)) ? '' : 'none';
  if (on && (!info.available || selection)) _h3RefsGetRender(info, selection);
  if (!on) {
    for (const k of ['h3_reference2', 'h3_reference3']) {
      const el = document.getElementById(k);
      if (el && el.value && typeof pickerSetImage === 'function') { try { pickerSetImage(k, '', { snapAspect: false }); } catch (e) {} }
    }
  }
}
// The Get panel: what the download takes (always visible before it starts), whether this Mac has the
// memory and the disk for it (said BEFORE anything is fetched), then live progress, then a plain
// reason and "Resume" when it stopped.
function _h3RefsGetRender(info, selection) {
  const pl = info.plan || {};
  const plan = document.getElementById('h3RefsPlan');
  if (plan) plan.textContent = _h3RefsPlanText(pl);
  const check = document.getElementById('h3RefsCheck');
  const btn = document.getElementById('h3RefsGetBtn');
  const note = document.getElementById('h3RefsGetNote');
  const prog = document.getElementById('h3RefsProgress');
  let blocker = '';
  // The installed Hailuo H3 is too old for References (its runner has no reference pass): the
  // download would not help, so the one line says to update Hailuo H3 instead of the Get panel.
  const oldRunner = info.reason === 'runner';
  if (selection) blocker = h3RefsRefusalText(selection);
  else if (info.reason === 'base') blocker = info.blocker?.error;
  else if (info.reason === 'reader') blocker = h3RefsRefusalText(info);
  else if (oldRunner) {
    blocker = T('queue.h3_refs_update_h3', 'References needs a newer Hailuo H3. ')
      + distText(T('queue.h3_refs_update_h3_pinokio', 'Press Update in Pinokio (your downloads stay), then come back.'),
                 T('queue.h3_refs_update_h3_mac', 'Phosphene updates it by itself; if this stays, quit and reopen Phosphene.'));
  } else if (pl.ram_ok === false) {
    blocker = T('queue.h3_refs_too_small', 'References needs a Mac with {min} GB of memory or more; this Mac has {ram} GB. Face to keep above works on this Mac.', { min: pl.min_ram_gb, ram: pl.ram_gb });
  } else if (pl.disk_ok === false && !info.installing) {
    blocker = T('queue.h3_refs_no_space', 'The models disk has {free} GB free; References needs about {need} GB free while it builds. Free some space on it, then come back.', { free: pl.free_gb, need: Math.round(pl.disk_need_gb || 66) });
  }
  if (check) {
    check.hidden = !blocker;
    check.textContent = blocker;
  }
  // When a download cannot resolve the refusal, show just the remedy.
  const hideDownload = !!selection || pl.ram_ok === false || oldRunner || ['reader', 'base'].includes(info.reason);
  if (plan) plan.hidden = hideDownload;
  const row = document.querySelector('#h3RefsGet .h3-refs-get-row');
  if (row) row.hidden = hideDownload;
  if (btn) {
    btn.disabled = !!info.installing || !!blocker;
    const resume = !!info.error || Number(pl.have_gb || 0) > 0.5;
    btn.textContent = info.installing ? T('queue.h3_refs_getting', 'Getting References')
      : resume ? T('queue.h3_refs_resume', 'Resume') : T('queue.h3_refs_get', 'Get References');
  }
  if (prog) prog.hidden = !info.installing;
  if (info.installing) {
    const fill = document.getElementById('h3RefsBarFill');
    const text = document.getElementById('h3RefsProgressText');
    const mb = Number(info.mb || 0), total = Number(info.total_mb || 0);
    const pct = (info.step === 'download' && total) ? Math.min(100, Math.round(100 * mb / total)) : null;
    if (fill) { fill.style.width = (pct == null ? 100 : pct) + '%'; fill.classList.toggle('is-busy', pct == null); }
    // Speed from the last ticks, for a rough time left (only while bytes are arriving).
    const now = Date.now();
    if (info.step === 'download' && total) {
      if (_h3RefsRate && mb > _h3RefsRate.mb && now > _h3RefsRate.t) {
        const inst = (mb - _h3RefsRate.mb) / ((now - _h3RefsRate.t) / 1000);
        _h3RefsRate = { t: now, mb, mbps: _h3RefsRate.mbps ? 0.8 * _h3RefsRate.mbps + 0.2 * inst : inst };
      } else if (!_h3RefsRate || mb < _h3RefsRate.mb) {
        _h3RefsRate = { t: now, mb, mbps: 0 };
      }
    } else { _h3RefsRate = null; }
    let line = _h3RefsStepText(info);
    if (pct != null) {
      line += ' · ' + T('queue.h3_refs_of_gb', '{have} of {total} GB', { have: _h3RefsGb(mb * 1048576 / 1e9), total: _h3RefsGb(total * 1048576 / 1e9) });   // MB from the server are MiB; GB as the plan says them (1e9)
      const mbps = _h3RefsRate && _h3RefsRate.mbps;
      if (mbps > 0.5) {
        const min = Math.max(1, Math.round((total - mb) / mbps / 60));
        line += ' · ' + T('queue.h3_refs_minutes_left', 'about {n} min left', { n: min });
      }
    }
    if (text) text.textContent = line;
  }
  if (note) {
    note.textContent = info.installing ? T('queue.h3_refs_keep_working', 'You can keep working; this panel shows when it is ready.')
      : info.error ? T('queue.h3_refs_stopped', 'Stopped: {why}', { why: info.error })
      : (!blocker && Number(pl.have_gb || 0) > 0.5)
        ? T('queue.h3_refs_have_part', '{have} GB already downloaded; Resume carries on from there.', { have: _h3RefsGb(pl.have_gb) })
      : '';
  }
}
// Minutes for one References clip on this shape, or 0 when References is not what renders. The
// reference model takes `forwards` passes (4) plus the shape's fixed cost, and each picture adds a
// little to every pass; the constants are the 17 Nov fit (343 / 361 / 384-396 s on Standard 5 s).
function _h3RefsOn() {
  const info = _h3RefsInfo();
  const sw = document.getElementById('h3_refs');
  return !!(sw && sw.checked && info.offered && !info.locked && info.available
    && document.body.dataset.engine === 'h3' && ['t2v', 'character'].includes(currentMode));
}
function _h3RefsEtaMin(cell, opts) {
  if (!cell || !cell.per_forward_sec) return 0;
  const refsOn = (opts && opts.h3Refs != null) ? Boolean(opts.h3Refs) : _h3RefsOn();
  if (!refsOn) return 0;
  const n = (opts && Number(opts.h3RefsCount) > 0)
    ? Number(opts.h3RefsCount)
    : (['h3_reference', 'h3_reference2', 'h3_reference3']
        .filter(k => ((document.getElementById(k) || {}).value || '').trim()).length || 1);
  const fwd = Number(_h3RefsInfo().forwards || 4);
  return (Number(cell.fixed_sec || 0) + fwd * Number(cell.per_forward_sec) + 25 + 15 * n) / 60;
}
function h3RefsChanged() {
  const sw = document.getElementById('h3_refs');
  if (!sw) return;
  if (_h3RefsInfo().locked) {        // Free: the switch is the door to what Pro adds, nothing else
    sw.checked = false;
    if (typeof openProModal === 'function') openProModal(document.getElementById('h3RefsSwitch'), 'feature_gate', null, 'chip.h3-references');
    return;
  }
  // updateDerived redraws the form (it calls _h3RefsUpdate) and the time estimate with it.
  if (typeof updateDerived === 'function') updateDerived(); else _h3RefsUpdate();
}
function _h3RefsRestore(on, ref2, ref3) {
  const sw = document.getElementById('h3_refs');
  if (!sw) return;
  const info = _h3RefsInfo();
  sw.checked = !!on && !!info.offered && !info.locked;
  if (typeof PX !== 'undefined') PX.singleRefsPath = sw.checked && !ref2 && !ref3 ? _pxVal('h3_reference') : '';
  if (typeof pickerSetImage === 'function') {
    try { pickerSetImage('h3_reference2', sw.checked ? (ref2 || '') : '', { snapAspect: false }); } catch (e) {}
    try { pickerSetImage('h3_reference3', sw.checked ? (ref3 || '') : '', { snapAspect: false }); } catch (e) {}
  }
  _h3RefsUpdate();
}
async function h3RefsGet() {
  const toast = (m, kind) => { if (typeof phosToast === 'function') phosToast(m, { kind }); };
  const btn = document.getElementById('h3RefsGetBtn');
  if (btn) btn.disabled = true;
  try {
    // A 451 (the H3 licence not accepted yet) is answered by the licence gate around fetch.
    const r = await fetch('/h3/references/install', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 402) { if (typeof openProModal === 'function') openProModal(document.getElementById('h3RefsSwitch'), 'feature_gate', null, 'refusal.h3-references'); return; }
    if (r.status === 451) return;
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    toast(j.already_installed ? T('queue.h3_refs_ready', 'References is ready.')
      : T('queue.h3_refs_downloading', 'Getting References: a one-time download, then a short build on this Mac. You can keep working.'), 'ok');
    if (globalThis.H3 && globalThis.H3.references && !j.already_installed) {
      globalThis.H3.references.installing = true;
      globalThis.H3.references.error = null;
      globalThis.H3.references.step = 'starting';
    }
  } catch (e) {
    const msg = e.message || '';
    toast(T('queue.h3_refs_failed', 'References: {why}', { why: msg }), 'danger');
    if (globalThis.H3 && globalThis.H3.references) globalThis.H3.references.error = msg;
  } finally {
    if (btn) btn.disabled = false;
    _h3RefsUpdate();
  }
}
function _h3RefsFocusGet() {
  const b = document.getElementById('h3RefsBlock');
  if (b && typeof b.scrollIntoView === 'function') b.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function _h3RefsOfferDownloadModal(bodyText, opts) {
  if (typeof _phModalShow !== 'function') return false;
  const resume = !!(opts && opts.resume);
  return _phModalShow({
    kicker: T('queue.needs_a_download', 'Needs a download'),
    title: T('queue.h3_refs_not_downloaded_title', 'References is not downloaded yet'),
    body: bodyText,
    primaryLabel: resume ? T('queue.h3_refs_resume', 'Resume') : T('queue.h3_refs_get', 'Get References'),
    onPrimary: () => { _h3RefsFocusGet(); h3RefsGet(); },
    secondaryLabel: T('queue.not_now', 'Not now'),
  });
}
function h3RefsSubmitBlock(fd) {
  const eng = fd ? String(fd.get('engine') || 'ltx') : String(document.body.dataset.engine || 'ltx');
  const mode = fd ? String(fd.get('mode') || '') : String(currentMode || '');
  if (eng !== 'h3' || !['t2v', 'character'].includes(mode)) return false;
  const sw = document.getElementById('h3_refs');
  const wants = !!(sw && sw.checked) || !!(fd && fd.get('h3_refs'));
  if (!wants) return false;
  const info = _h3RefsInfo();
  if (!info.offered || info.locked) return false;
  const pl = info.plan || {};
  const warn = h3RefsWarn;
  if (pl.ram_ok === false) {
    warn(h3RefsRefusalText({reason: 'ram', min_ram_gb: pl.min_ram_gb, ram_gb: pl.ram_gb}));
    return true;
  }
  const picture = key => String((fd ? fd.get(key) : document.getElementById(key)?.value) || '').trim();
  if (picture('h3_reference3') && !picture('h3_reference2')) {
    warn(h3RefsRefusalText({reason: 'gap'}));
    return true;
  }
  if (info.available) return false;
  if (info.installing) {
    _h3RefsFocusGet();
    warn(T('queue.h3_refs_submit_installing', 'References is still downloading and setting up on this Mac. Generate again when it finishes, or switch References off.'));
    return true;
  }
  if (info.reason === 'base' || info.reason === 'reader' || info.reason === 'runner' || pl.disk_ok === false) {
    _h3RefsUpdate();
    _h3RefsFocusGet();
    const chk = document.getElementById('h3RefsCheck');
    const msg = (chk && chk.textContent) || T('queue.h3_refs_not_ready', 'References cannot run on this Mac right now.');
    warn(msg);
    return true;
  }
  const resume = !!info.error || Number(pl.have_gb || 0) > 0.5;
  const msg = _h3RefsPlanText(pl);
  if (!_h3RefsOfferDownloadModal(msg, { resume })) {
    _h3RefsFocusGet();
    warn(msg);
  }
  return true;
}

globalThis.PICKERS = [
  'image',
  'start_image',
  'keyframe_02_image',
  'mid_image',
  'keyframe_04_image',
  'keyframe_05_image',
  'end_image',
  'a2v_image',
  'h3_reference',
  'h3_reference2',
  'h3_reference3',
];

function pickerEls(key) {
  return {
    drop:    document.getElementById(`picker_drop_${key}`),
    file:    document.getElementById(`picker_file_${key}`),
    hidden:  document.getElementById(key),
    preview: document.getElementById(`picker_preview_${key}`),
    clear:   document.getElementById(`picker_clear_${key}`),
    empty:   document.querySelector(`#picker_drop_${key} .picker-empty`),
    recentWrap:  document.getElementById(`picker_recent_${key}_wrap`),
    recentStrip: document.getElementById(`picker_recent_${key}`),
  };
}

function pickerSetImage(key, path, opts = {}) {
  const els = pickerEls(key);
  if (!els.hidden) return;
  els.hidden.value = path;
  if (path) {
    // A DEAD PATH USED TO LOOK EXACTLY LIKE A LIVE ONE. The tile got
    // `.has-image`, the × appeared, and the broken <img> read as "an image is
    // selected" — so a Load Params replay, an Animate on a photo since
    // deleted, or an H3 first-frame scratch file that was tidied away all
    // submitted happily and failed 30 s into the render. The picker is the
    // place that knows; validating here is the same shape as the refusal
    // gates. Confirmed with a second request so a transient hiccup cannot
    // throw away a good pick: only a 404 (the server saying the file is not
    // there) clears it.
    els.preview.onerror = () => {
      const dead = els.hidden.value;
      if (!dead || dead !== path) return;
      fetch(`/image?path=${encodeURIComponent(path)}&w=16`)
        .then(r => {
          if (r.status !== 404) return;
          if (els.hidden.value !== path) return;
          pickerSetImage(key, '');
          const name = path.split('/').pop();
          if (typeof phosToast === 'function') {
            phosToast(`${name} is no longer on disk — pick another image`,
                      { kind: 'warning' });
          }
        })
        .catch(() => {});
    };
    els.preview.src = `/image?path=${encodeURIComponent(path)}&w=480`;
    els.preview.style.display = 'block';
    els.empty.style.display = 'none';
    els.clear.style.display = 'flex';
    els.drop.classList.add('has-image');
    // Highlight the matching thumbnail in the recent strip if visible.
    if (els.recentStrip) {
      els.recentStrip.querySelectorAll('img').forEach(img => {
        img.classList.toggle('selected', img.dataset.path === path);
      });
    }
    // FFLF anchors framing on the start frame; I2V anchors on its single
    // image. End frame doesn't drive aspect (would override the start
    // frame). a2v_image lives in the Audio→Video tab, which has its own
    // free-form width/height fields rather than the global #aspect
    // selector (VA-02: snapA2VSizeToImage sets THOSE instead, so this
    // still can't reach an unrelated mode's state).
    if ((key === 'image' || key === 'start_image') && opts.snapAspect !== false) {
      snapAspectToImage(path);
    } else if (key === 'a2v_image' && opts.snapAspect !== false) {
      snapA2VSizeToImage(path);
    }
    // Open-mouth anchor check (build item 3, "Keyframe + lip-sync"): only
    // the lip-sync picture matters here — FFLF/Keyframe anchors are a
    // different contract (VA-02/size-faces owns the crop preview on this
    // same tile; this only adds the openness verdict line under it).
    if (key === 'a2v_image' && typeof audioStudioMouthCheck === 'function') {
      audioStudioMouthCheck(path);
    }
  } else {
    // Drop the handler with the pick, or a later `removeAttribute('src')`
    // fires it against a path that is no longer selected.
    els.preview.onerror = null;
    els.preview.removeAttribute('src');
    els.preview.style.display = 'none';
    els.empty.style.display = '';
    els.clear.style.display = 'none';
    els.drop.classList.remove('has-image');
    if (els.recentStrip) {
      els.recentStrip.querySelectorAll('img').forEach(img => img.classList.remove('selected'));
    }
    if (key === 'a2v_image' && typeof audioStudioMouthCheck === 'function') {
      audioStudioMouthCheck('');
    }
  }
  if ((key === 'start_image' || key === 'end_image' || /^keyframe_\d\d_image$/.test(key)) && typeof keyframeRecentRender === 'function') {
    try { keyframeRecentRender(); } catch (_) {}
  }
  updateDerived();
}

async function pickerUploadFile(key, file) {
  const els = pickerEls(key);
  if (!file || !els.drop) return;
  // Inline progress overlay on the drop tile while the upload runs.
  let busy = els.drop.querySelector('.picker-uploading');
  if (!busy) {
    busy = document.createElement('div');
    busy.className = 'picker-uploading';
    busy.textContent = `Uploading ${file.name}…`;
    els.drop.appendChild(busy);
  }
  try {
    const fd = new FormData(); fd.append('image', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || 'upload failed');
    pickerSetImage(key, data.path);
    // Refresh the "Recent uploads" strip so the just-uploaded file shows
    // up immediately for the other slots too.
    refreshUploadsStrip();
  } catch (e) {
    alert(`Upload failed: ${e.message || e}`);
  } finally {
    busy.remove();
  }
}

function pickerWire(key) {
  const els = pickerEls(key);
  if (!els.drop) return;
  // Click → file dialog. Skip when the click came from the clear button —
  // or from the crop preview (4.17 Codex EST-8): the overlay lives INSIDE
  // this tile, so the click that ends a crop drag bubbled here and opened
  // the file chooser on top of the framing the user had just set.
  els.drop.addEventListener('click', (e) => {
    if (e.target.closest('.picker-clear, .crop-overlay, .crop-overlay-controls')) return;
    els.file.click();
  });
  els.file.addEventListener('change', () => {
    if (els.file.files[0]) pickerUploadFile(key, els.file.files[0]);
    els.file.value = '';   // allow re-uploading the same file
  });
  els.clear.addEventListener('click', (e) => { e.stopPropagation(); pickerSetImage(key, ''); });
  // Drag-drop. preventDefault on dragover is what enables drop.
  els.drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.drop.classList.add('dragover');
  });
  els.drop.addEventListener('dragleave', () => els.drop.classList.remove('dragover'));
  els.drop.addEventListener('drop', (e) => {
    e.preventDefault();
    els.drop.classList.remove('dragover');
    // Feedback 6: a picture dragged from another frame swaps the two; one dragged from a Recent strip fills this one.
    let fromKey = '', fromPath = '';
    try { fromKey = e.dataTransfer.getData('application/x-phos-kf') || ''; fromPath = e.dataTransfer.getData('application/x-phos-path') || ''; } catch (_) {}
    if (fromKey) {
      if (fromKey !== key && typeof keyframeSwapImages === 'function') keyframeSwapImages(fromKey, key);
      return;
    }
    if (fromPath) { pickerSetImage(key, fromPath); return; }
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) pickerUploadFile(key, f);
  });
  // Codex r6 sweep #4: the keyframe slots work from the keyboard. Tab to a frame, Enter or Space
  // browses, Alt+Left / Alt+Right swaps its picture with the frame beside it, Delete clears it.
  if (typeof els.drop.closest === 'function' && els.drop.closest('.kf-slot')) {
    els.drop.tabIndex = 0;
    els.drop.setAttribute('role', 'button');
    const tag = els.drop.querySelector('.kf-tag');
    if (tag) els.drop.setAttribute('aria-label', `${(tag.textContent || '').trim()}. ${T('queue.kf_keys', 'Enter to choose a picture, Alt+Left or Alt+Right to move it, Delete to clear it')}`);
    els.drop.addEventListener('keydown', (e) => {
      if (e.target !== els.drop) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.file.click(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && els.hidden.value) { e.preventDefault(); pickerSetImage(key, ''); return; }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && typeof keyframeGridKeys === 'function') {
        const keys = keyframeGridKeys(), i = keys.indexOf(key), j = i + (e.key === 'ArrowLeft' ? -1 : 1);
        if (i < 0 || j < 0 || j >= keys.length) return;
        e.preventDefault();
        keyframeSwapImages(key, keys[j]);
        const next = document.getElementById(`picker_drop_${keys[j]}`);
        if (next) next.focus();
      }
    });
  }
  if (els.preview && typeof els.preview.getAttribute === 'function' && els.preview.getAttribute('draggable') === 'true') {
    els.preview.addEventListener('dragstart', (e) => {
      if (!els.hidden.value) { e.preventDefault(); return; }
      try { e.dataTransfer.setData('application/x-phos-kf', key); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
    });
  }
  // VC-29/H3-01/VA-02: naturalWidth/Height (needed for the crop-preview
  // overlay's math) aren't available until the <img> actually decodes —
  // updateDerived() alone can fire before that, so also refresh on load.
  if (_pickerCropSupported(key)) {
    els.preview.addEventListener('load', () => _renderCropOverlay(key));
  }
}

// ====== Crop-preview overlay (VC-29 / H3-01 / VA-02) ========================
// "Faces survive every crop": the server cover-crops a reference image onto
// whatever canvas the render will use, and until this landed it always
// centred that crop with no way to see it coming — a portrait photo lost its
// mouth or its head with no warning, discovered only after a 3-25 minute
// render. This draws the crop the SERVER will actually apply (same math as
// _cover_crop_image in mlx_ltx_panel.py — kept in sync deliberately, see the
// comment on that function) directly on the reference thumbnail, warns when
// more than a quarter of the picture is going to be cut, and lets the user
// drag the kept window to a centre / top / bottom (or left / right)
// position before ever pressing Generate. The chosen position is sent as
// `image_crop_focus` (0..1) and consumed server-side by
// _job_crop_focus()/_cover_crop_image().
//
// Two pickers support it today — 'image' (T2V/I2V AND H3's Image mode
// share this one picker) and 'a2v_image' (Audio → Video's reference slot).
// Both keep the ONE crop bug class fixed the same way rather than each
// growing its own bespoke overlay.
const CROP_OVERLAY_KEYS = ['image', 'a2v_image'];
function _pickerCropSupported(key) { return CROP_OVERLAY_KEYS.indexOf(key) !== -1; }

// The canvas THIS render will actually use, for whichever engine/mode reads
// this picker. 'image' is shared by LTX (T2V/I2V) and H3 — both mirror
// their resolved canvas into the same #width/#height fields (H3 via
// _h3ApplyShape), so one read covers both. 'a2v_image' reads A2V's own
// free-form fields. Returns null when the canvas isn't known yet (or is
// zero — an empty/loading form), meaning "don't draw an overlay".
function _pickerCropTargetCanvas(key) {
  let w, h;
  if (key === 'a2v_image') {
    w = parseInt((document.getElementById('audioStudioWidth') || {}).value || '0', 10);
    h = parseInt((document.getElementById('audioStudioHeight') || {}).value || '0', 10);
  } else {
    w = parseInt((document.getElementById('width') || {}).value || '0', 10);
    h = parseInt((document.getElementById('height') || {}).value || '0', 10);
  }
  if (!(w > 0) || !(h > 0)) return null;
  return { w, h };
}

function _pickerCropFocusEl(key) {
  return document.getElementById(key === 'a2v_image' ? 'a2v_image_crop_focus' : 'image_crop_focus');
}

// Re-render every supported picker's overlay. Called from updateDerived()
// (the one function every relevant state change already routes through:
// quality/length/orientation pills, custom W×H edits, a fresh image pick)
// so no caller has to remember to refresh this on its own.
function refreshPickerCropOverlays() {
  CROP_OVERLAY_KEYS.forEach(k => { try { _renderCropOverlay(k); } catch (e) {} });
}

// Geometry: a line-for-line mirror of _cover_crop_image's max-scale cover
// crop. Returns null when there's effectively no crop (aspect already
// matches, or dims aren't known yet).
function _cropGeometry(key) {
  const els = pickerEls(key);
  if (!els.hidden || !els.hidden.value || !els.preview) return null;
  const nw = els.preview.naturalWidth, nh = els.preview.naturalHeight;
  if (!(nw > 0) || !(nh > 0)) return null;
  const target = _pickerCropTargetCanvas(key);
  if (!target) return null;
  const scale = Math.max(target.w / nw, target.h / nh);
  const scaledW = nw * scale, scaledH = nh * scale;
  // The window, as a FRACTION of the natural (rendered) image — this is
  // what "percent of the picture the crop keeps" means, and it's the same
  // fraction whether measured in natural or scaled-cover pixels.
  const fracW = Math.min(1, target.w / scaledW);
  const fracH = Math.min(1, target.h / scaledH);
  const axis = fracW < fracH ? 'x' : (fracH < fracW ? 'y' : null);
  const cutFraction = axis === 'x' ? (1 - fracW) : axis === 'y' ? (1 - fracH) : 0;
  return { axis, fracW, fracH, cutFraction };
}

function _cropQuickButtonsHtml(axis) {
  const labels = axis === 'x'
    ? [['0', T('queue.left', 'Left')], ['0.5', T('queue.center', 'Center')], ['1', T('queue.right', 'Right')]]
    : [['0', T('queue.top', 'Top')], ['0.5', T('queue.center', 'Center')], ['1', T('queue.bottom', 'Bottom')]];
  return labels.map(([v, l]) =>
    `<button type="button" class="crop-quick-btn" data-crop-focus="${v}">${l}</button>`).join('');
}

function _renderCropOverlay(key) {
  const els = pickerEls(key);
  const overlay = document.getElementById(`picker_crop_${key}`);
  const controls = document.getElementById(`picker_crop_controls_${key}`);
  if (!overlay) return;
  const geo = _cropGeometry(key);
  if (!geo || !geo.axis || geo.cutFraction < 0.01) {
    // No meaningful crop (aspect already matches, or nothing picked/known
    // yet) — nothing to warn about and nothing to drag.
    overlay.hidden = true;
    overlay.innerHTML = '';
    if (controls) { controls.hidden = true; controls.innerHTML = ''; }
    return;
  }
  // `.picker-preview` is `max-width:100%;max-height:240px`, so at most
  // aspect ratios it does NOT fill `.picker-drop` (which stretches to the
  // full composer width) — it's letterboxed and centred. The overlay is a
  // SIBLING of the <img>, not its child, so it has to be placed over the
  // image's own rendered box in pixels rather than assuming inset:0 covers
  // it; percentages inside the overlay then map correctly onto the actual
  // photo regardless of how much empty space surrounds it.
  if (els.drop && els.preview) {
    const dropRect = els.drop.getBoundingClientRect();
    const imgRect = els.preview.getBoundingClientRect();
    overlay.style.left = Math.round(imgRect.left - dropRect.left) + 'px';
    overlay.style.top = Math.round(imgRect.top - dropRect.top) + 'px';
    overlay.style.width = Math.round(imgRect.width) + 'px';
    overlay.style.height = Math.round(imgRect.height) + 'px';
  }
  const focusEl = _pickerCropFocusEl(key);
  const focus = Math.min(1, Math.max(0, parseFloat((focusEl && focusEl.value) || '0.5')));
  const axis = geo.axis;
  const frac = axis === 'x' ? geo.fracW : geo.fracH;
  const startPct = (focus * (1 - frac) * 100).toFixed(2);
  const sizePct = (frac * 100).toFixed(2);
  const warn = geo.cutFraction > 0.25;
  const maskStyle = axis === 'x'
    ? `left:0;top:0;width:${startPct}%;height:100%`
    : `left:0;top:0;width:100%;height:${startPct}%`;
  const maskStyle2 = axis === 'x'
    ? `right:0;top:0;width:${(100 - parseFloat(startPct) - parseFloat(sizePct)).toFixed(2)}%;height:100%`
    : `right:0;bottom:0;width:100%;height:${(100 - parseFloat(startPct) - parseFloat(sizePct)).toFixed(2)}%`;
  const winStyle = axis === 'x'
    ? `left:${startPct}%;top:0;width:${sizePct}%;height:100%`
    : `left:0;top:${startPct}%;width:100%;height:${sizePct}%`;
  overlay.hidden = false;
  overlay.className = 'crop-overlay crop-axis-' + axis + (warn ? ' crop-overlay-warn' : '');
  overlay.innerHTML = `
    <div class="crop-mask" style="${maskStyle}"></div>
    <div class="crop-mask" style="${maskStyle2}"></div>
    <div class="crop-window" style="${winStyle}"></div>
    ${warn ? `<div class="crop-warn">Crops out ${Math.round(geo.cutFraction * 100)}% of the photo</div>` : ''}
  `;
  _wireCropDrag(overlay, key, axis);
  if (controls) {
    controls.hidden = false;
    controls.innerHTML = _cropQuickButtonsHtml(axis);
    controls.querySelectorAll('.crop-quick-btn').forEach(b => {
      b.classList.toggle('active', Math.abs(parseFloat(b.dataset.cropFocus) - focus) < 0.01);
      b.onclick = (e) => { e.stopPropagation(); _setCropFocus(key, parseFloat(b.dataset.cropFocus)); };
    });
  }
}

// A sidecar's crop framing (0 = top/left … 1 = bottom/right), 0.5 for any
// render made before the crop preview existed — they were all centred.
function _cropFocusFromParams(p) {
  const v = parseFloat(p && p.image_crop_focus);
  return (isFinite(v) && v >= 0 && v <= 1) ? v : 0.5;
}

function _setCropFocus(key, focus) {
  const focusEl = _pickerCropFocusEl(key);
  if (focusEl) focusEl.value = String(Math.min(1, Math.max(0, focus)));
  _renderCropOverlay(key);
}

// Drag the crop window along whichever axis is actually being cropped.
// Pointer Events cover mouse + touch + pen in one listener set; capture
// keeps the drag tracking even if the pointer leaves the overlay's bounds
// mid-gesture (a fast drag near the edge of a small thumbnail otherwise
// drops the gesture).
function _wireCropDrag(overlay, key, axis) {
  const onMove = (e) => {
    const rect = overlay.getBoundingClientRect();
    const dim = axis === 'x' ? rect.width : rect.height;
    if (!(dim > 0)) return;
    const pos = axis === 'x' ? (e.clientX - rect.left) : (e.clientY - rect.top);
    // The window's CENTRE follows the pointer; invert to the focus fraction
    // the server uses (0 = window at the leading edge, 1 = trailing edge).
    const geo = _cropGeometry(key);
    if (!geo) return;
    const frac = axis === 'x' ? geo.fracW : geo.fracH;
    const centerFrac = Math.min(1, Math.max(0, pos / dim));
    const denom = Math.max(0.0001, 1 - frac);
    const focus = (centerFrac - frac / 2) / denom;
    _setCropFocus(key, focus);
  };
  overlay.onpointerdown = (e) => {
    e.preventDefault();
    try { overlay.setPointerCapture(e.pointerId); } catch (err) {}
    onMove(e);
    overlay.onpointermove = onMove;
  };
  overlay.onpointerup = overlay.onpointercancel = () => { overlay.onpointermove = null; };
}

// The overlay is positioned in PIXELS against the image's rendered box
// (see _renderCropOverlay), so a window resize — or the composer column
// reflowing at a narrower pane width — leaves it pointing at the wrong
// rectangle until something else happens to call updateDerived(). Debounced
// so a drag-resize doesn't thrash layout reads every frame.
let _cropOverlayResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(_cropOverlayResizeTimer);
  _cropOverlayResizeTimer = setTimeout(refreshPickerCropOverlays, 120);
});

globalThis._uploadsCache = [];   // last fetched list, kept module-level so all
                          //   three pickers render the same source data.
async function refreshUploadsStrip() {
  let data;
  try { data = await api('/uploads?limit=24'); }
  catch (e) { return; }
  _uploadsCache = Array.isArray(data && data.uploads) ? data.uploads : [];
  PICKERS.forEach(key => {
    const els = pickerEls(key);
    if (!els.recentStrip) return;
    if (!_uploadsCache.length) {
      els.recentWrap.style.display = 'none';
      els.recentStrip.innerHTML = '';   // no stale thumbs behind a hidden strip
      return;
    }
    els.recentWrap.style.display = '';
    const currentPath = els.hidden.value;
    // Each thumbnail carries its own "×" (a Pinokio ask): the strip had no
    // way to remove an imported image, and files removed by hand in Finder
    // kept their thumbnails. Listeners, not inline onclick — generated
    // markup resolves inline handlers through the global scope, which is
    // the v4.9.0 regression class (see scripts/lint_webapp.mjs).
    els.recentStrip.innerHTML = _uploadsCache.map(u => `
      <span class="picker-recent-wrap">
        <img class="picker-recent-thumb${u.path === currentPath ? ' selected' : ''}"
             src="${escapeHtml(_thumbUrl(u.url, 128))}"
             data-path="${escapeHtml(u.path)}"
             title="${escapeHtml(u.name)} · ${u.size_kb} KB · ${escapeHtml(u.mtime)}"
             alt="">
        <button type="button" class="picker-recent-x" data-path="${escapeHtml(u.path)}"
                title="Delete this imported image"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
      </span>
    `).join('');
    els.recentStrip.querySelectorAll('img').forEach(img => {
      img.addEventListener('click', () => pickerSetImage(key, img.dataset.path));
    });
    els.recentStrip.querySelectorAll('.picker-recent-x').forEach(btn => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); deleteUpload(btn.dataset.path); });
    });
  });
  // The Pictures area (H3) shows the same uploads once, as its one library.
  if (typeof picturesSync === 'function') { try { picturesSync(); } catch (e) {} }
  // Feedback 6: the keyframe grid shows them once too, under all its frames.
  if (typeof keyframeRecentRender === 'function') { try { keyframeRecentRender(); } catch (e) {} }
}

// Delete an imported reference image from disk (plus its thumbnails), then
// repaint every strip. A picker currently pointing at the deleted file is
// cleared so a queued job cannot reference a path that no longer exists.
async function deleteUpload(path) {
  if (!path) return;
  const name = String(path).split('/').pop();
  if (!confirm(T('queue.delete_from_your_imported_images', 'Delete "{name}" from your imported images? This removes the file.', {name}))) return;
  let r;
  try {
    r = await api('/upload/delete', 'POST', new URLSearchParams({path}));
  } catch (e) {
    phosToast(T('queue.could_not_delete', 'Could not delete: ') + (e && e.message ? e.message : e), {});
    return;
  }
  if (!r || r.ok === false) {
    phosToast(T('queue.could_not_delete', 'Could not delete: ') + ((r && r.error) || 'unknown error'), {});
    return;
  }
  PICKERS.forEach(key => {
    const els = pickerEls(key);
    if (els && els.hidden && els.hidden.value === path) pickerSetImage(key, '');
  });
  await refreshUploadsStrip();
  if (typeof IMG_STUDIO !== 'undefined' && Array.isArray(IMG_STUDIO.refs)) { IMG_STUDIO.refs.forEach((ref, idx) => { if (ref && ref.path === path && typeof imgStudioClearRef === 'function') imgStudioClearRef(idx); }); } if (typeof imgStudioRefreshRecent === 'function') { try { imgStudioRefreshRecent(); } catch (e) {} } if (typeof refreshIngredientRecent === 'function') { try { refreshIngredientRecent(); } catch (e) {} }
}

// ====== Pictures (Hailuo H3): one place to give the shot its pictures =========
// Owner, 21 Nov 2026: five differently named ways to give H3 a picture (Reference image = the first
// frame, Face to keep, References nested inside it, character pictures, the Image mode) became ONE
// area with three questions: Start from (the first frame), Who's in it (saved characters or a face)
// and Where (a place). It is only the way pictures are GIVEN; underneath it writes the same fields
// as before, so make_job, the Free/Pro gates and the engine paths are untouched:
//   Start from   -> #image (+ #image_crop_focus), and the mode Text <-> Image follows it
//   Who + Where  -> #h3_reference, #h3_reference2, #h3_reference3, packed in order (people first,
//                   the place last, so the prompt's Picture 1/2/3 always line up), and #h3_refs is
//                   ticked exactly when more than one picture, or a place, is given: one face is
//                   today's Face to keep, more is today's References (Pro, Text only).
//   a character's voice -> #voice_character_id (resolve_render_voice) when one character is in it;
//                   with two or more, each line names its speaker ("Aria: <d>Hi.</d>"), as before.
// #characterIdInput is disabled while this area is in use, because a posted character_id makes
// make_job overwrite the three picture fields with that one character's pictures.
const PX = {
  singleRefsPath: '',
  list: [],        // [{path, kind: 'face'|'char'|'where', id, name, pics}] people first, the place last
  target: null,    // {slot: 'start'|'who'|'where', n}
  start: '',       // the ORIGINAL start picture (#image may hold a framed copy of it)
  framed: '',      // path of the framed copy #image holds, '' when it holds the original
  box: null,       // {x, y, w, h} as fractions of the start picture
  boxAspect: 0,    // the canvas aspect the box was made for
  nat: null,       // {w, h} of the start picture
  written: null,   // the three picture fields as this area last wrote them
  lastMode: '',
  importedSel: '',
  rewriteQueued: false,
  framing: false,
  expanded: false,
};
const PX_KEYS = ['h3_reference', 'h3_reference2', 'h3_reference3'];

function picturesActive() {
  const sec = document.getElementById('picturesSection');
  return !!sec && document.body.dataset.engine === 'h3'
    && ['t2v', 'i2v', 'character'].includes(currentMode);
}
function _pxVal(id) { return ((document.getElementById(id) || {}).value || '').trim(); }
function _pxFlexOn() { return typeof globalThis.h3FlexPickedAny === 'function' && globalThis.h3FlexPickedAny(); }
function _pxFaceOk() { return !!((globalThis.H3 && globalThis.H3.reference) || {}).supported; }
function _pxStartOk() { return !globalThis.H3 || globalThis.H3.first_frame !== false; }
function _pxRefsShown() { const i = _h3RefsInfo(); return !!(i.offered || i.locked); }
function _pxLocked() { return !!_h3RefsInfo().locked; }
function _pxMax() { return Math.max(1, Number(_h3RefsInfo().max_pictures || 3)); }
function _pxHasStart() { return currentMode === 'i2v' && !!_pxVal('image'); }
// Image mode renders from a first frame, and References renders Text only, so Image keeps one face.
function _pxStartCtx() { return currentMode === 'i2v'; }
// How many pictures this shot can use right now: zero on H3 Flex (Flex takes first_frame + voice_pass only),
// one face with a start picture (References renders Text only) or on Free; up to three with References.
function _pxCap() {
  if (!_pxFaceOk() || _pxFlexOn()) return 0;
  if (_pxStartCtx() || !_pxRefsShown() || _pxLocked()) return 1;
  // A voice sample sent with References takes one of the three (make_job refuses three pictures + it).
  return Math.max(1, _pxMax() - _pxVoiceReserve());
}
function _pxPeople() { return PX.list.filter(x => x.kind !== 'where'); }
function _pxPlace() { return PX.list.find(x => x.kind === 'where') || null; }
// The pictures that are used, in Picture 1/2/3 order. The rest are kept ("parked") and come back
// when the start picture is removed.
function _pxUsed() {
  const cap = _pxCap();
  const people = _pxPeople(), place = _pxPlace();
  if (cap <= 1) return people.slice(0, cap);
  return [...people.slice(0, cap - (place ? 1 : 0)), ...(place ? [place] : [])];
}
function _pxNeedRefs(used) { return used.length > 1 || used.some(x => x.kind === 'where'); }
// THREE PICTURES PER SHOT (owner, 22 Nov 2026, feedback 3): H3 References takes 3 pictures in total.
// Every character and the place get ONE first (their slot above); the pictures still free go, one at a
// time and in order, to the characters that carry more pictures of their own. So one character alone
// in Character mode uses up to 3 of its pictures (what the shipped Character mode sent), and two
// characters + a place use one picture each. A character's pictures start at its lead picture (it.n):
// one click on a small picture under it makes that one the lead, i.e. a one-click swap.
// A voice sample sent "with References" takes one of the three (make_job refuses 3 pictures + it).
function _pxVoiceReserve() {
  const row = document.getElementById('renderVoiceMethodRow');
  const m = document.getElementById('renderVoiceMethod');
  return (row && !row.hidden && m && m.value === 'h3_reference') ? 1 : 0;
}
function _pxPicsOf(it, take) {
  if (it.kind !== 'char' || !it.pics || !it.pics.length) return [it.path];
  const m = it.pics.length, n = Math.min(m - 1, Math.max(0, it.n || 0));
  return Array.from({ length: Math.max(1, Math.min(take, m)) }, (_, i) => it.pics[(n + i) % m]);
}
function _pxSlots() {
  const used = _pxUsed();
  const cap = _pxCap();
  // A restored recipe (Load Params, queue edit) keeps its exact pictures in their saved order (so
  // "Picture 2" in its prompt still means the same one) until the user changes the pictures.
  const rs = PX.restored;
  if (rs && rs.length && rs.length <= Math.max(cap, 1) && rs.every(r => used.includes(r.item))
      && used.every(it => rs.some(r => r.item === it))) {
    return rs.map((r, k) => ({ item: r.item, kind: r.item.kind, path: r.path, k }));
  }
  const take = new Map(used.map(it => [it, 1]));
  // Room for more of a character's pictures: a shot that is already a References shot (two or more
  // pictures, or a place), or Character mode (a character's pictures are what that mode is for).
  const roomy = cap > 1 && (_pxNeedRefs(used) || currentMode === 'character');
  // A restored recipe (Load Params, queue edit) keeps exactly the pictures it was saved with.
  used.forEach(it => { if (it.kept && it.kept.length > 1) take.set(it, it.kept.length); });
  if ([...take.values()].reduce((a, b) => a + b, 0) > Math.max(cap, 1)) used.forEach(it => { take.set(it, 1); delete it.kept; });
  if (roomy) {
    let spare = cap - [...take.values()].reduce((a, b) => a + b, 0);
    const chars = used.filter(it => it.kind === 'char' && it.pics && it.pics.length > 1);
    while (spare > 0) {
      let gave = false;
      for (const it of chars) {
        if (it.kept) continue;
        if (spare > 0 && take.get(it) < it.pics.length) { take.set(it, take.get(it) + 1); spare -= 1; gave = true; }
      }
      if (!gave) break;
    }
  }
  const out = [];
  used.forEach(it => (it.kept && it.kept.length > 1 ? it.kept.slice(0, take.get(it)) : _pxPicsOf(it, take.get(it)))
    .forEach((path, k) => out.push({ item: it, kind: it.kind, path, k })));
  return out.slice(0, Math.max(cap, 1));
}
function _pxSingleRefsAllowed(slots) {
  return currentMode === 't2v' && _pxRefsShown() && !_pxLocked()
    && slots.length === 1 && slots[0].kind !== 'where';
}
function _pxWantsRefs(slots) {
  return _pxNeedRefs(slots) || (_pxSingleRefsAllowed(slots) && PX.singleRefsPath === slots[0].path);
}
function picturesSingleRefsChanged(input) {
  PX.singleRefsPath = input.checked ? _pxVal('h3_reference') : '';
  _pxWrite();
}
function _pxExpected() {
  // A redraw of an old recipe must not silently move Picture 3 into slot 2.
  // A deliberate picture edit clears PX.restored and rebuilds the slots.
  if (PX.restored && PX.written?.[2] && !PX.written[1] && _pxCap() > 1) return PX.written.slice();
  const used = _pxSlots();
  const paths = used.map(x => x.path);
  if (!_pxNeedRefs(used)) return [paths[0] || '', '', ''];
  return [paths[0] || '', paths[1] || '', paths[2] || ''];
}
function _pxFields() { return PX_KEYS.map(_pxVal); }
function _pxSame(a, b) { return !!a && !!b && a.join('\n') === b.join('\n'); }

// Write the used pictures into today's fields (the switch first: _h3RefsUpdate clears pictures 2-3
// whenever References is off).
function _pxWrite() {
  const used = _pxSlots();
  const want = _pxExpected();
  const sw = document.getElementById('h3_refs');
  if (!used.some(slot => slot.path === PX.singleRefsPath)) PX.singleRefsPath = '';
  if (sw) sw.checked = _pxWantsRefs(used) && _pxRefsShown() && !_pxLocked();
  PX.written = want.slice();
  // One write: the per-field updates below each run updateDerived(); none of them may read a
  // half-written set as someone else's change (that turned a place into a face).
  PX.writing = true;
  try {
    PX_KEYS.forEach((k, i) => {
      if (_pxVal(k) !== want[i] && typeof pickerSetImage === 'function') {
        try { pickerSetImage(k, want[i], { snapAspect: false }); } catch (e) {}
      }
    });
  } finally { PX.writing = false; }
  PX.written = _pxFields();
  if (typeof updateDerived === 'function') updateDerived();
}
// Someone else changed the fields (Load Params, a deleted upload): take them as they are.
function _pxUnkeep() { PX.list.forEach(x => { delete x.kept; }); PX.restored = null; }
function _pxAdopt(fields) {
  _pxUnkeep();
  const byPath = {};
  PX.list.forEach(x => { byPath[x.path] = x; });
  const place = _pxPlace();
  const seen = new Set();
  const out = [];
  fields.filter(Boolean).forEach(p => {
    // A second or third picture of a character already in the list is that character's, not a new face.
    const own = PX.list.find(x => x.kind === 'char' && x.pics && x.pics.includes(p) && seen.has(x));
    if (own) { (own.kept = own.kept || [own.path]).push(p); return; }
    const it = byPath[p] || PX.list.find(x => x.kind === 'char' && x.pics && x.pics.includes(p) && !seen.has(x))
      || { path: p, kind: (place && place.path === p) ? 'where' : 'face' };
    if (seen.has(it)) return;
    if (it.kind === 'char') { it.path = p; it.n = Math.max(0, it.pics.indexOf(p)); delete it.kept; }
    seen.add(it); out.push(it);
  });
  PX.list = out;
  PX.list.sort((a, b) => (a.kind === 'where') - (b.kind === 'where'));
  // Remember the exact saved order: every path with the item it belongs to.
  PX.restored = fields.filter(Boolean).map(p => ({ path: p,
    item: PX.list.find(x => x.path === p) || PX.list.find(x => x.kind === 'char' && x.pics && x.pics.includes(p)) }))
    .filter(r => r.item);
  PX.written = fields.slice();
}

function _pxCharList() {
  return (Array.isArray(globalThis._manualCharacters) ? _manualCharacters : [])
    .map(c => ({ c, pics: (c.pictures && c.pictures.length) ? c.pictures.slice()
                       : (c.sample_image_path ? [c.sample_image_path] : []) }))
    .filter(x => x.pics.length);
}
function _pxCharThumb(id, n) {
  return `/characters/${encodeURIComponent(id)}/preview` + (n ? `?n=${n}` : '');
}
function _pxThumbFor(item) {
  if (item.kind === 'char') return _pxCharThumb(item.id, item.n || 0);
  return `/image?path=${encodeURIComponent(item.path)}&w=320`;
}
function _pxSlotLabel(t) {
  if (!t) return '';
  if (t.slot === 'start') return T('pictures.slot_start', 'Start from');
  if (t.slot === 'where') return T('pictures.slot_where', 'Where');
  return T('pictures.slot_who', "Who's in it");
}

// The slot a library click fills: the one the user picked, else the first open one.
function _pxDefaultTarget() {
  const people = _pxPeople();
  if (currentMode === 'i2v' && !_pxHasStart() && _pxStartOk()) return { slot: 'start', n: 0 };
  if (_pxFaceOk() && people.length < _pxCap() && _pxUsed().length < _pxMax()) return { slot: 'who', n: people.length };
  if (_pxStartOk() && !_pxHasStart()) return { slot: 'start', n: 0 };
  return null;
}
function _pxSlotState(slot, n) {
  if (slot === 'start') return _pxStartOk() ? 'ok' : 'off';
  if (!_pxFaceOk()) return 'off';
  const extra = slot === 'where' || n >= 1;
  if (extra && _pxLocked()) return 'locked';
  if (extra && !_pxRefsShown()) return 'off';
  if (extra && _pxStartCtx()) return 'off';
  const hasItem = slot === 'where' ? !!_pxPlace() : n < _pxPeople().length;
  if (!hasItem && _pxUsed().length >= _pxMax()) return 'full';
  return 'ok';
}

function _pxSetStart(path) {
  PX.start = path; PX.framed = ''; PX.box = null; PX.nat = null;
  const focus = document.getElementById('image_crop_focus');
  if (focus) focus.value = '0.5';
  if (path && currentMode !== 'i2v') setMode('i2v');
  if (typeof pickerSetImage === 'function') pickerSetImage('image', path);
}
function _pxFill(target, path) {
  if (!target || !path) return;
  _pxUnkeep();
  const st = _pxSlotState(target.slot, target.n);
  if (st === 'locked') { if (typeof openProModal === 'function') openProModal(document.querySelector('[data-px-slot="where"]'), 'feature_gate', null, 'chip.h3-references'); return; }
  if (st === 'off') { _pxToastOff(); return; }
  if (target.slot === 'start') { _pxSetStart(path); PX.target = null; picturesSync(); return; }
  if (target.slot === 'where') {
    if (_pxPeople().length >= _pxMax()) { _pxToastFull(); return; }
    PX.list = [..._pxPeople(), { path, kind: 'where' }];
  } else {
    const people = _pxPeople();
    const item = { path, kind: 'face' };
    if (target.n < people.length) people[target.n] = item;
    else {
      if (people.length + (_pxPlace() ? 1 : 0) >= _pxMax()) { _pxToastFull(); return; }
      people.push(item);
    }
    PX.list = [...people, ...(_pxPlace() ? [_pxPlace()] : [])];
  }
  PX.target = null;
  _pxWrite();
}
function _pxToastFull() {
  if (typeof phosToast === 'function') phosToast(T('pictures.full', 'Three pictures at most. Remove one first.'), { kind: 'info' });
}
function _pxToastOff() {
  if (typeof phosToast === 'function') phosToast(_pxStartCtx()
    ? T('pictures.one_with_start', 'With a start picture, one face is kept. Remove the start picture to add more people or a place.')
    : T('pictures.not_here', 'This Hailuo H3 cannot take more pictures. Update it to add more.'), { kind: 'info' });
}
function _pxRemove(slot, n) {
  _pxUnkeep();
  if (slot === 'start') { _pxSetStart(''); picturesSync(); return; }
  if (slot === 'where') PX.list = _pxPeople();
  else { const people = _pxPeople(); people.splice(n, 1); PX.list = [...people, ...(_pxPlace() ? [_pxPlace()] : [])]; }
  _pxWrite();
}
function _pxToggleChar(id) {
  _pxUnkeep();
  const hit = PX.list.findIndex(x => x.kind === 'char' && x.id === id);
  if (hit !== -1) { PX.list.splice(hit, 1); _pxWrite(); return; }
  const rec = _pxCharList().find(x => x.c.id === id);
  if (!rec) return;
  const people = _pxPeople();
  if (!_pxFlexOn()) {
    if (people.length >= 1 && _pxLocked()) { if (typeof openProModal === 'function') openProModal(document.getElementById('pxChars'), 'feature_gate', null, 'chip.h3-references'); return; }
    if (people.length >= 1 && _pxStartCtx()) { _pxToastOff(); return; }
    if (people.length >= 1 && !_pxRefsShown()) { _pxToastOff(); return; }
    if (people.length + (_pxPlace() ? 1 : 0) >= _pxMax()) { _pxToastFull(); return; }
  }
  people.push({ path: rec.pics[0], kind: 'char', id, name: rec.c.name || id, n: 0, pics: rec.pics });
  PX.list = [...people, ...(_pxPlace() ? [_pxPlace()] : [])];
  _pxWrite();
}
// A character with several pictures fills one slot; the user picks which picture.
function _pxPickCharPicture(n, k) {
  const people = _pxPeople();
  const it = people[n];
  if (!it || it.kind !== 'char' || !it.pics || !it.pics[k]) return;
  it.n = k; it.path = it.pics[k]; delete it.kept; PX.restored = null;
  _pxWrite();
}
// Any caller that selects a character (New character, Load Params) lands here while this area is in
// use, so the character joins Who's in it instead of replacing the pictures.
function picturesTakeCharacter(id) {
  if (!picturesActive() || !id) return false;
  if (!PX.list.some(x => x.kind === 'char' && x.id === id)) _pxToggleChar(id);
  return true;
}
function picturesPickedChars() {
  if (!picturesActive()) return [];
  const all = Array.isArray(globalThis._manualCharacters) ? _manualCharacters : [];
  const src = _pxFlexOn() ? PX.list.filter(x => x.kind === 'char') : _pxUsed().filter(x => x.kind === 'char');
  return src.map(x => all.find(c => c.id === x.id) || { id: x.id, name: x.name, has_voice: false });
}
function _pxInsertLine(name) {
  const ta = document.getElementById('prompt');
  if (!ta) return;
  const v = ta.value;
  const pre = v.trim() ? (/\n$/.test(v) ? '' : '\n') : '';
  const line = `${name}: `;
  ta.value = v + pre + line;
  const at = ta.value.length;
  ta.focus(); ta.setSelectionRange(at, at);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

// ---- the crop frame (Start from) --------------------------------------------
// The frame keeps the video's shape and can be dragged and resized over the whole picture. A frame
// that spans the cut side is exactly today's cover crop and only moves #image_crop_focus; a smaller
// (zoomed) frame is saved as a framed copy of the picture, which then fills the canvas as it is.
// The canvas this render uses. Hailuo H3 keeps the cell's landscape size in #width/#height and
// renders it rotated when the orientation is vertical (make_job), so read the orientation too (the
// old crop preview did not, and drew a wide frame on a tall video).
function _pxCanvasAspect() {
  const w = parseInt(_pxVal('width') || '0', 10), h = parseInt(_pxVal('height') || '0', 10);
  if (!(w > 0 && h > 0)) return 0;
  const portrait = _pxVal('h3_orientation') === 'portrait';
  return portrait ? Math.min(w, h) / Math.max(w, h) : Math.max(w, h) / Math.min(w, h);
}
function _pxMaxBox() {
  const ca = _pxCanvasAspect();
  if (!PX.nat || !ca) return null;
  const r = ca / (PX.nat.w / PX.nat.h);
  return r <= 1 ? { w: r, h: 1 } : { w: 1, h: 1 / r };
}
function _pxResetBox() {
  const m = _pxMaxBox();
  if (!m) { PX.box = null; return; }
  const focus = Math.min(1, Math.max(0, parseFloat(_pxVal('image_crop_focus') || '0.5')));
  PX.box = { x: (1 - m.w) * (m.w < 1 ? focus : 0.5), y: (1 - m.h) * (m.h < 1 ? focus : 0.5), w: m.w, h: m.h };
  PX.boxAspect = _pxCanvasAspect();
}
function _pxDrawBox() {
  const box = document.getElementById('pxCropBox');
  if (!box || !PX.box) return;
  const b = PX.box;
  box.style.left = (b.x * 100) + '%'; box.style.top = (b.y * 100) + '%';
  box.style.width = (b.w * 100) + '%'; box.style.height = (b.h * 100) + '%';
}
function _pxRenderCrop(show) {
  const wrap = document.getElementById('pxCrop');
  const img = document.getElementById('pxCropImg');
  if (!wrap || !img) return;
  if (!show) { wrap.hidden = true; return; }
  const src = `/image?path=${encodeURIComponent(PX.start)}&w=720`;
  if (img.dataset.src !== src) {
    img.dataset.src = src; PX.nat = null;
    img.onload = () => {
      const probe = new Image();
      probe.onload = () => { PX.nat = { w: probe.naturalWidth, h: probe.naturalHeight }; _pxResetBox(); _pxDrawBox(); _pxRenderShape(); };
      probe.src = `/image?path=${encodeURIComponent(PX.start)}`;
    };
    img.src = src;
  }
  wrap.hidden = false;
  if (PX.nat && Math.abs(_pxCanvasAspect() - PX.boxAspect) > 0.01) {
    // The video's shape changed (orientation, quality): a new frame, back to today's cover crop.
    _pxResetBox(); _pxCommitCrop();
  }
  _pxDrawBox();
}
function _pxRenderShape() {
  const line = document.getElementById('pxShape');
  const text = document.getElementById('pxShapeText');
  const btn = document.getElementById('pxShapeBtn');
  if (!line || !text || !btn) return;
  if (!_pxHasStart() || !PX.nat) { line.hidden = true; return; }
  const tall = PX.nat.h > PX.nat.w;
  const portrait = _pxVal('h3_orientation') === 'portrait';
  line.hidden = false;
  if (tall && portrait) {
    text.textContent = T('pictures.shape_tall_plain', 'Your picture is tall, so the video is tall (portrait).');
    btn.textContent = T('pictures.make_wide_plain', 'Make it wide (landscape)'); btn.dataset.to = 'landscape';
  } else if (tall) {
    text.textContent = T('pictures.shape_cut_tall', 'The video is wide, so part of your tall picture is cut: the frame shows what stays.');
    btn.textContent = T('pictures.make_tall', 'Make the video tall like the picture'); btn.dataset.to = 'portrait';
  } else if (portrait) {
    text.textContent = T('pictures.shape_cut_wide', 'The video is tall, so part of your wide picture is cut: the frame shows what stays.');
    btn.textContent = T('pictures.make_wide_like', 'Make the video wide like the picture'); btn.dataset.to = 'landscape';
  } else {
    text.textContent = T('pictures.shape_wide', 'Your picture is wide, so the video is wide.');
    btn.textContent = T('pictures.make_tall_plain', 'Make it tall (portrait)'); btn.dataset.to = 'portrait';
  }
}
async function _pxCommitCrop() {
  const m = _pxMaxBox(), b = PX.box;
  const focusEl = document.getElementById('image_crop_focus');
  if (!m || !b || !PX.start) return;
  if (Math.abs(b.w - m.w) < 0.004 && Math.abs(b.h - m.h) < 0.004) {
    const f = m.w < 0.999 ? b.x / Math.max(1e-6, 1 - b.w) : m.h < 0.999 ? b.y / Math.max(1e-6, 1 - b.h) : 0.5;
    if (focusEl) focusEl.value = String(Math.round(Math.min(1, Math.max(0, f)) * 1000) / 1000);
    if (PX.framed || _pxVal('image') !== PX.start) { PX.framed = ''; pickerSetImage('image', PX.start, { snapAspect: false }); }
    return;
  }
  const help = document.getElementById('pxCropHelp');
  const job = JSON.stringify(b);
  PX.framing = job;
  if (help) help.textContent = T('pictures.framing', 'Saving the frame…');
  try {
    const full = new Image();
    await new Promise((ok, bad) => { full.onload = ok; full.onerror = bad; full.src = `/image?path=${encodeURIComponent(PX.start)}`; });
    const sx = b.x * full.naturalWidth, sy = b.y * full.naturalHeight;
    const sw = b.w * full.naturalWidth, sh = b.h * full.naturalHeight;
    const k = Math.min(1, 2048 / Math.max(sw, sh));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(sw * k)); cv.height = Math.max(1, Math.round(sh * k));
    cv.getContext('2d').drawImage(full, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    const blob = await new Promise(ok => cv.toBlob(ok, 'image/png'));
    if (PX.framing !== job) return;   // a newer frame is on its way
    const stem = PX.start.split('/').pop().replace(/^\d+_/, '').replace(/\.[^.]+$/, '');
    const fd = new FormData(); fd.append('image', blob, `${stem}-framed.png`);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || T('pictures.upload_failed_short', 'upload failed'));
    if (PX.framing !== job) return;
    PX.framed = data.path;
    if (focusEl) focusEl.value = '0.5';
    pickerSetImage('image', data.path, { snapAspect: false });
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('pictures.frame_failed', 'Could not save the frame: {why}', { why: e.message || e }), { kind: 'danger' });
  } finally {
    if (PX.framing === job) {
      PX.framing = false;
      if (help) help.textContent = T('pictures.crop_help_again_short', 'Drag to frame · corner to zoom');
    }
  }
}
function _pxWireCrop() {
  const stage = document.getElementById('pxCropStage');
  const box = document.getElementById('pxCropBox');
  if (!stage || !box || stage.dataset.wired) return;
  stage.dataset.wired = '1';
  let drag = null;
  box.addEventListener('pointerdown', (e) => {
    if (!PX.box) return;
    e.preventDefault(); e.stopPropagation();
    const r = stage.querySelector('img').getBoundingClientRect();
    drag = { handle: e.target.dataset.pxHandle || '', x0: e.clientX, y0: e.clientY, b0: { ...PX.box }, rw: r.width, rh: r.height };
    box.setPointerCapture(e.pointerId);
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x0) / drag.rw, dy = (e.clientY - drag.y0) / drag.rh;
    const b0 = drag.b0, m = _pxMaxBox();
    if (!m) return;
    if (!drag.handle) {
      PX.box = { ...b0, x: Math.min(1 - b0.w, Math.max(0, b0.x + dx)), y: Math.min(1 - b0.h, Math.max(0, b0.y + dy)) };
    } else {
      // Resize from a corner, the opposite corner stays put, the shape stays the video's.
      const left = drag.handle.includes('w'), top = drag.handle.includes('n');
      const ax = left ? b0.x + b0.w : b0.x, ay = top ? b0.y + b0.h : b0.y;
      let w = b0.w + (left ? -dx : dx);
      w = Math.max(m.w * 0.2, Math.min(m.w, w));
      let h = w * (m.h / m.w);
      const maxW = left ? ax : 1 - ax, maxH = top ? ay : 1 - ay;
      if (w > maxW) { w = maxW; h = w * (m.h / m.w); }
      if (h > maxH) { h = maxH; w = h * (m.w / m.h); }
      PX.box = { x: left ? ax - w : ax, y: top ? ay - h : ay, w, h };
    }
    _pxDrawBox();
  });
  const end = () => { if (!drag) return; drag = null; _pxCommitCrop(); };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

// ---- drawing -----------------------------------------------------------------
function _pxRenderSlot(el, item, state, label, usedPaths) {
  const img = el.querySelector('.px-slot-img');
  const tag = el.querySelector('.px-slot-tag');
  el.classList.toggle('has-image', !!item);
  el.classList.toggle('is-locked', state === 'locked');
  el.classList.toggle('is-off', state === 'off' && !item);
  el.classList.toggle('is-full', state === 'full' && !item);
  el.classList.toggle('is-parked', !!item && state === 'off');
  if (img) {
    const src = item ? _pxThumbFor(item) : '';
    if (img.dataset.src !== src) { img.dataset.src = src; if (src) img.src = src; else img.removeAttribute('src'); }
  }
  if (tag) { tag.textContent = label || ''; tag.hidden = !label; }
  let pics = el.querySelector('.px-slot-pics');
  if (item && item.kind === 'char' && item.pics && item.pics.length > 1) {
    if (!pics) { pics = document.createElement('div'); pics.className = 'px-slot-pics'; el.appendChild(pics); }
    const inUse = usedPaths || [item.path];
    const html = item.pics.map((p, k) => `<button type="button" class="px-pic${inUse.includes(p) ? ' is-on' : ''}${k === (item.n || 0) ? ' is-lead' : ''}" data-px-pic="${k}" aria-pressed="${inUse.includes(p)}" title="${escapeHtml(inUse.includes(p) ? T('pictures.pic_in_use', 'Picture {n} of {name} · in this shot', { n: k + 1, name: item.name }) : T('pictures.use_picture_n', 'Use picture {n} of {name}', { n: k + 1, name: item.name }))}"><img src="${escapeHtml(_pxCharThumb(item.id, k))}" alt=""></button>`).join('');
    if (pics.dataset.html !== html) { pics.dataset.html = html; pics.innerHTML = html; }
  } else if (pics) pics.remove();
}
function _pxRenderChars() {
  const row = document.getElementById('pxChars');
  if (!row) return;
  const list = _pxCharList();
  const on = new Set(PX.list.filter(x => x.kind === 'char').map(x => x.id));
  const chips = list.map(({ c }) => `<button type="button" class="px-char${on.has(c.id) ? ' is-on' : ''}" data-px-char="${escapeHtml(c.id)}" aria-pressed="${on.has(c.id)}"
      title="${escapeHtml(c.has_voice ? T('pictures.char_with_voice', '{name}: picture and voice', { name: c.name || c.id }) : T('pictures.char_picture', '{name}: picture', { name: c.name || c.id }))}">
      <img src="${escapeHtml(c.sample_image_url || _pxCharThumb(c.id, 0))}" alt=""><span>${escapeHtml(c.name || c.id)}</span>${typeof voiceMarkHtml === 'function' ? voiceMarkHtml(c, on.has(c.id)) : (c.has_voice ? '<svg class="ph px-char-voice" aria-hidden="true"><use href="#ph-microphone"/></svg>' : '')}</button>`).join('');
  const showExpand = currentMode === 't2v' && !_pxFlexOn() && !_pxHasStart() && PX.list.length === 0;
  const expandBtn = showExpand
    ? `<button type="button" class="px-char px-char-slots${PX.expanded ? ' is-on' : ''}" data-px-expand="1">${escapeHtml(PX.expanded ? T('pictures.hide_pic_boxes', 'Hide photo boxes') : T('pictures.add_pic_or_place', '+ Face or place photo'))}</button>`
    : '';
  const html = chips + `<button type="button" class="px-char px-char-new" data-px-newchar="1">${escapeHtml(T('pictures.new_character', 'New character'))}</button>` + expandBtn;
  if (row.dataset.html !== html) { row.dataset.html = html; row.innerHTML = html; }
}
function _pxRenderLibrary() {
  const wrap = document.getElementById('pxLibraryWrap');
  const strip = document.getElementById('pxLibrary');
  const label = document.getElementById('pxLibraryLabel');
  if (!wrap || !strip) return;
  const ups = (Array.isArray(globalThis._uploadsCache) ? _uploadsCache : []).filter(u => !/[-_]framed\.png$/i.test(u.name || ''));
  wrap.hidden = !ups.length;
  const t = PX.target || _pxDefaultTarget();
  if (label) label.innerHTML = T('pictures.library_label', 'Your pictures · click one to put it in <b>{slot}</b>, or drag it onto a box', { slot: escapeHtml(_pxSlotLabel(t)) });
  const used = new Set([PX.start, ...PX.list.map(x => x.path)]);
  const html = ups.map(u => `
      <span class="picker-recent-wrap">
        <img class="picker-recent-thumb${used.has(u.path) ? ' selected' : ''}" draggable="true"
             src="${escapeHtml(_thumbUrl(u.url, 128))}" data-path="${escapeHtml(u.path)}"
             title="${escapeHtml(u.name)}" alt="">
        <button type="button" class="picker-recent-x" data-path="${escapeHtml(u.path)}"
                title="${escapeHtml(T('pictures.delete_upload_recent', 'Delete from recent uploads'))}"><svg class="ph" aria-hidden="true"><use href="#ph-trash-simple"/></svg></button>
      </span>`).join('');
  if (strip.dataset.html !== html) { strip.dataset.html = html; strip.innerHTML = html; }
}

// Called from updateDerived() on every form change. Draws; writes only when the context changed
// (a start picture removed, Pro turning on) and never from inside itself.
function picturesSync() {
  const sec = document.getElementById('picturesSection');
  if (!sec) return;
  const active = picturesActive();
  sec.classList.toggle('show', active);
  document.body.classList.toggle('px-on', active);
  const vc = document.getElementById('voice_character_id');
  if (vc) vc.disabled = !active;
  const cid = document.getElementById('characterIdInput');
  if (cid) cid.disabled = active;
  const cidMulti = document.getElementById('characterIdsInput');
  if (cidMulti) {
    const selIds = (typeof globalThis.selectedManualCharacterIds === 'function') ? globalThis.selectedManualCharacterIds() : [];
    cidMulti.disabled = active || selIds.length <= 1;
  }
  if (!active) {
    PX.lastMode = '';
    if (typeof voicesSyncRenderField === 'function') voicesSyncRenderField();
    return;
  }
  _pxWireOnce();
  // A character picked elsewhere (on LTX, before switching to Hailuo H3) joins Who's in it once.
  const sel = (typeof _selectedCharacterId !== 'undefined') ? _selectedCharacterId : '';
  if (sel && PX.importedSel !== sel) {
    PX.importedSel = sel;
    if (!PX.list.some(x => x.kind === 'char' && x.id === sel)) { setTimeout(() => _pxToggleChar(sel), 0); }
  }
  // Fields vs. what this area last wrote.
  const fields = _pxFields(), want = _pxExpected();
  if (PX.writing) { /* mid-write: draw only */ }
  else if (!_pxSame(fields, want)) {
    if (_pxSame(fields, PX.written) || PX.written === null && !fields.some(Boolean)) {
      if (!PX.rewriteQueued) { PX.rewriteQueued = true; setTimeout(() => { PX.rewriteQueued = false; if (picturesActive()) _pxWrite(); }, 0); }
    } else {
      _pxAdopt(fields);
    }
  } else {
    PX.written = fields;
  }
  // Start from: #image is the truth; a value that is neither our original nor our framed copy came
  // from somewhere else (Load Params, the old picker) and becomes the new original.
  const img = _pxVal('image');
  if (img && img !== PX.start && img !== PX.framed) { PX.start = img; PX.framed = ''; PX.box = null; }
  const hasStart = _pxHasStart();
  // The mode chip says what the user came for.
  if (PX.lastMode !== currentMode) {
    if (currentMode !== 't2v') PX.expanded = false;
    if (currentMode === 'i2v' && !hasStart) PX.target = { slot: 'start', n: 0 };
    if (currentMode === 'character') {
      PX.target = null;
      const row = document.getElementById('pxChars');
      if (row && PX.lastMode) {
        row.classList.remove('px-pulse'); void row.offsetWidth; row.classList.add('px-pulse');
        setTimeout(() => { try { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }, 50);
      }
    }
    PX.lastMode = currentMode;
  }
  const t = PX.target || _pxDefaultTarget();
  const flexOn = _pxFlexOn();
  const compactTextEmpty = currentMode === 't2v' && !hasStart && PX.list.length === 0 && !PX.expanded && !flexOn;
  // The one character whose voice comes along (with two or more, each line names its speaker).
  const usedChars = (flexOn ? PX.list : _pxUsed()).filter(x => x.kind === 'char');
  if (vc) vc.value = usedChars.length === 1 ? usedChars[0].id : '';
  // Start from (shown in Image mode, when a start picture is set, or when photo boxes are expanded)
  const startGroup = document.getElementById('pxStartGroup');
  if (startGroup) startGroup.hidden = !_pxStartOk() || (currentMode !== 'i2v' && !hasStart && !PX.expanded);
  const startSlot = sec.querySelector('[data-px-slot="start"]');
  if (startSlot) {
    startSlot.hidden = hasStart;
    _pxRenderSlot(startSlot, null, 'ok', '');
    startSlot.classList.toggle('is-target', !!t && t.slot === 'start');
  }
  _pxRenderCrop(hasStart);
  _pxRenderShape();
  const sn = document.getElementById('pxStartNote');
  if (sn) {
    const parked = !flexOn && _pxStartCtx() && PX.list.length > 1;
    sn.hidden = true;   // feedback 5: the reason is the tooltip of the parked pictures (pxSlotsRow), not a line
    PX.parkedWhy = parked ? T('pictures.start_parks', 'With a start picture, Hailuo H3 keeps one face (Picture 1). Remove the start picture to use the other pictures again.') : '';
    if (parked) sn.textContent = T('pictures.start_parks', 'With a start picture, Hailuo H3 keeps one face (Picture 1). Remove the start picture to use the other pictures again.');
  }
  // Who's in it (or Who speaks on H3 Flex, where face/place pictures are off but saved voices work)
  const whoGroup = document.getElementById('pxWhoGroup');
  if (whoGroup) {
    whoGroup.hidden = !_pxFaceOk() && !flexOn;
    const whoQ = whoGroup.querySelector('.px-q strong');
    const whoH = whoGroup.querySelector('.px-q-hint');
    if (whoQ) whoQ.textContent = flexOn ? T('characters.who_speaks', 'Who speaks') : T('pictures.dynamic_who_q', "Who's in it");
    if (whoH) whoH.textContent = flexOn ? T('characters.pick_speakers_for_lines', 'pick characters for their voices') : T('pictures.dynamic_who_hint', 'pick a saved character, or drop a clear photo of a face');
    if (whoQ && whoH) whoQ.title = whoH.textContent;   // feedback 3: the hint is a tooltip, not a line
    const whoSlots = whoGroup.querySelector('.px-slots');
    if (whoSlots) whoSlots.hidden = flexOn || compactTextEmpty;
  }
  const people = _pxPeople(), used = _pxUsed(), slots = _pxSlots(), refs = _pxWantsRefs(slots);
  _pxSyncSingleRefs(slots, refs);
  const usedSet = new Set(used);
  const gap = PX.restored && fields[2] && !fields[1];
  const numberOf = i => gap && i === 1 ? 3 : i + 1;
  const nosOf = (it) => slots.map((s, i) => s.item === it ? numberOf(i) : 0).filter(Boolean);
  const picNo = (it) => { const ns = nosOf(it); return ns.length > 1 && ns[ns.length - 1] - ns[0] === ns.length - 1 ? ns[0] + '–' + ns[ns.length - 1] : ns.join(', '); };
  const pathsOf = (it) => slots.filter(s => s.item === it).map(s => s.path);
  sec.querySelectorAll('[data-px-slot="who"]').forEach(el => {
    const n = parseInt(el.dataset.pxN, 10);
    const it = people[n] || null;
    let state = _pxSlotState('who', n);
    if (it && !usedSet.has(it)) state = 'off';
    el.hidden = flexOn || compactTextEmpty || (n >= 1 && !_pxRefsShown());
    const name = it && it.kind === 'char' ? it.name : '';
    const label = it ? (refs && usedSet.has(it) ? T('pictures.pic_n_short', 'Pic {n}', { n: picNo(it) }) + (name ? ' · ' + name : '') : name) : '';
    _pxRenderSlot(el, it, state, label, it ? pathsOf(it) : []);
    el.classList.toggle('is-target', !!t && t.slot === 'who' && t.n === n && state === 'ok');
    const pro = el.querySelector('.pro-tag');
    if (pro) pro.hidden = !(n >= 1);
  });
  // Where
  // Feedback 5: the place is the 4th slot in the Who's-in-it row; it shows exactly when the old Where group did.
  const whereSlot = sec.querySelector('[data-px-slot="where"]');
  if (whereSlot) {
    whereSlot.hidden = !_pxFaceOk() || !_pxRefsShown() || flexOn || compactTextEmpty;
    const pl = _pxPlace();
    let state = _pxSlotState('where', 0);
    if (pl && !usedSet.has(pl)) state = 'off';
    _pxRenderSlot(whereSlot, pl, state, pl && usedSet.has(pl) ? T('pictures.pic_n_short', 'Pic {n}', { n: picNo(pl) }) : '');
    whereSlot.classList.toggle('is-target', !!t && t.slot === 'where' && state === 'ok');
  }
  // One plain line under Who's in it.
  const wn = document.getElementById('pxWhoNote');
  if (wn) {
    let msg = '';
    if (flexOn) msg = T('pictures.flex_voice_only', "H3 Flex doesn't use face or place pictures — picked characters speak their lines with their saved voices.");
    else if (_pxLocked()) msg = T('pictures.free_line_short', 'Free: one face. Pro: up to 3 pictures.');
    else if (_pxVoiceReserve() && _pxRefsShown()) msg = T('pictures.voice_takes_one', 'The voice sample uses one of the 3 pictures.');
    else if (_pxStartCtx() && _pxRefsShown()) msg = T('pictures.start_one_face_short', 'With a start picture: one face.');
    // Feedback 5: no helper line under the pictures; the same words are the tooltip of the question and the slots.
    wn.hidden = true; wn.textContent = msg;
    const whoQ2 = document.querySelector('#pxWhoGroup .px-q strong');
    const whoH2 = document.querySelector('#pxWhoGroup .px-q-hint');
    const tip = [whoH2 ? whoH2.textContent : '', msg].filter(Boolean).join('\n');
    if (whoQ2) whoQ2.title = tip;
    const row = document.getElementById('pxSlotsRow');
    const rowTip = PX.parkedWhy || msg;
    if (row) { if (rowTip) row.title = rowTip; else row.removeAttribute('title'); }
  }
  // Their voices, and where the lines go (plain words, zero tag syntax).
  const voiced = usedChars.map(x => ({ x, c: (_manualCharacters || []).find(c => c.id === x.id) }))
    .filter(v => v.c && v.c.has_voice);
  const lines = document.getElementById('pxLines');
  if (lines) {
    lines.hidden = !voiced.length;
    if (voiced.length) {
      const names = voiced.map(v => v.x.name);
      // Feedback 3: the voice simply comes along; the how-to sits behind the "?".
      document.getElementById('pxLinesText').textContent = T('pictures.lines_short', 'Lines');
      const lh = document.getElementById('pxLinesHelp');
      if (lh) lh.textContent = voiced.length === 1
        ? T('pictures.voice_one_plain', "{name}'s voice comes along. Write each line in your prompt like this: {name}: Hello.", { name: names[0] })
        : T('pictures.voice_many_plain', 'Their voices come along. Start each line in your prompt with who says it, like {name}: Hello.', { name: names[0] });
      const btns = names.map(n => `<button type="button" class="ghost-btn small" data-px-line="${escapeHtml(n)}">${escapeHtml(T('pictures.add_line', "+ {name}'s line", { name: n }))}</button>`).join('');
      const bw = document.getElementById('pxLinesBtns');
      if (bw.dataset.html !== btns) { bw.dataset.html = btns; bw.innerHTML = btns; }
    }
  }
  // How the prompt names them.
  // The three pictures of the shot, always visible while References can take more than one: a small
  // meter of three cells (which picture goes where), its sentence behind a "?".
  const lab = document.getElementById('pxLabels');
  const meter = document.getElementById('pxMeter');
  const cap = _pxCap();
  if (meter) {
    const show = !flexOn && cap > 1 && PX.list.length > 0;
    meter.hidden = !show;
    if (show) {
      const cells = Array.from({ length: cap }, (_, i) => {
        const s = slots.find((_, k) => numberOf(k) === i + 1);
        if (!s) return `<span class="px-meter-cell is-free" title="${escapeHtml(T('pictures.meter_free', 'Free'))}"></span>`;
        const who = s.kind === 'char' ? s.item.name : s.kind === 'where' ? T('pictures.the_place', 'the place') : T('pictures.a_person', 'a person');
        const src = s.kind === 'char' ? _pxCharThumb(s.item.id, s.item.pics.indexOf(s.path)) : _pxThumbFor(s.item);
        return `<span class="px-meter-cell" title="${escapeHtml(T('pictures.picture_n', 'Picture {n}', { n: i + 1 }) + ' · ' + who)}"><img src="${escapeHtml(src)}" alt=""></span>`;
      }).join('');
      const html = `<span class="px-meter-label">${escapeHtml(T('pictures.meter_label', 'Pictures'))}</span>${cells}<span class="px-meter-count">${slots.length}/${cap}</span>`;
      const box = document.getElementById('pxMeterCells');
      if (box && box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
    }
  }
  if (lab) {
    const parts = slots.map((s, i) => T('pictures.picture_n', 'Picture {n}', { n: numberOf(i) }) + ' = '
      + (s.kind === 'char' ? s.item.name : s.kind === 'where' ? T('pictures.the_place', 'the place') : T('pictures.a_person', 'a person')));
    lab.textContent = T('pictures.three_total', 'A shot takes {cap} pictures in total. Each character and the place get one; free ones go to characters with more pictures of their own. Click a small picture under a character to swap which one it uses.', { cap })
      + (refs ? ' ' + T('pictures.labels', 'Your prompt can name them: {list}. These pictures are not the first frame; clips of 3 or 5 seconds.', { list: parts.join(', ') }) : '');
  }
  // References renders 5 s clips: keep Length synced so chips & footer never contradict "clips of 5 seconds".
  if (typeof _h3RefsOn === 'function' && _h3RefsOn() && typeof h3CurrentCell === 'function') {
    const curCell = h3CurrentCell();
    if (curCell && Number(curCell.seconds || 0) > 5 && typeof globalThis.setH3Length === 'function') {
      setTimeout(() => { if (_h3RefsOn()) globalThis.setH3Length('5s'); }, 0);
    } else if (typeof renderH3Axes === 'function') {
      renderH3Axes();
    }
  }
  h3RefsPromptUpdate();
  _pxRenderChars();
  _pxRenderLibrary();
  const libWrap = document.getElementById('pxLibraryWrap');
  if (libWrap && (compactTextEmpty || flexOn)) libWrap.hidden = true;
  if (typeof voicesSyncRenderField === 'function') voicesSyncRenderField();
}

function _pxTargetOf(el) {
  const s = el.closest('[data-px-slot]');
  if (!s) return null;
  return { slot: s.dataset.pxSlot, n: parseInt(s.dataset.pxN || '0', 10) };
}
async function _pxUpload(target, file) {
  if (!file) return;
  try {
    const fd = new FormData(); fd.append('image', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || T('pictures.upload_failed_short', 'upload failed'));
    if (typeof refreshUploadsStrip === 'function') refreshUploadsStrip();
    _pxFill(target, data.path);
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('pictures.upload_failed', 'Upload failed: {why}', { why: e.message || e }), { kind: 'danger' });
  }
}
function _pxWireOnce() {
  const sec = document.getElementById('picturesSection');
  if (!sec || sec.dataset.wired) return;
  sec.dataset.wired = '1';
  _pxWireCrop();
  const file = document.getElementById('pxFile');
  let fileTarget = null;
  sec.addEventListener('click', (e) => {
    const x = e.target.closest('[data-px-clear]');
    if (x) { e.stopPropagation(); const t = _pxTargetOf(x) || { slot: 'start', n: 0 }; _pxRemove(t.slot, t.n); return; }
    const pic = e.target.closest('[data-px-pic]');
    if (pic) { e.stopPropagation(); const t = _pxTargetOf(pic); if (t) _pxPickCharPicture(t.n, parseInt(pic.dataset.pxPic, 10)); return; }
    const ch = e.target.closest('[data-px-char]');
    if (ch) { _pxToggleChar(ch.dataset.pxChar); return; }
    if (e.target.closest('[data-px-newchar]')) { if (typeof newCharacterOpen === 'function') newCharacterOpen(); return; }
    if (e.target.closest('[data-px-expand]')) { PX.expanded = !PX.expanded; picturesSync(); return; }
    const line = e.target.closest('[data-px-line]');
    if (line) { _pxInsertLine(line.dataset.pxLine); return; }
    if (e.target.closest('#pxShapeBtn')) { const to = e.target.closest('#pxShapeBtn').dataset.to; if (typeof setH3Orientation === 'function') setH3Orientation(to); return; }
    const del = e.target.closest('#pxLibrary .picker-recent-x');
    if (del) { e.stopPropagation(); deleteUpload(del.dataset.path); return; }
    const th = e.target.closest('#pxLibrary .picker-recent-thumb');
    if (th) { _pxFill(PX.target || _pxDefaultTarget(), th.dataset.path); return; }
    const t = _pxTargetOf(e.target);
    if (!t || e.target.closest('#pxCrop')) return;
    const st = _pxSlotState(t.slot, t.n);
    if (st === 'locked') { if (typeof openProModal === 'function') openProModal(e.target.closest('[data-px-slot]'), 'feature_gate', null, 'chip.h3-references'); return; }
    if (st === 'off') { _pxToastOff(); return; }
    if (st === 'full') { _pxToastFull(); return; }
    PX.target = t;
    if (e.target.closest('[data-px-browse]')) { fileTarget = t; if (file) file.click(); }
    picturesSync();
  });
  sec.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-px-slot]')) { e.preventDefault(); e.target.click(); }
  });
  if (file) file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    if (f) _pxUpload(fileTarget || PX.target || _pxDefaultTarget(), f);
    file.value = '';
  });
  sec.addEventListener('dragstart', (e) => {
    const th = e.target.closest && e.target.closest('#pxLibrary .picker-recent-thumb');
    if (th) { e.dataTransfer.setData('text/x-phos-path', th.dataset.path); e.dataTransfer.effectAllowed = 'copy'; }
  });
  sec.addEventListener('dragover', (e) => {
    const s = e.target.closest('[data-px-slot]');
    if (!s) return;
    e.preventDefault();
    sec.querySelectorAll('.px-slot.dragover').forEach(x => { if (x !== s) x.classList.remove('dragover'); });
    s.classList.add('dragover');
  });
  sec.addEventListener('dragleave', (e) => {
    const s = e.target.closest('[data-px-slot]');
    if (s && !s.contains(e.relatedTarget)) s.classList.remove('dragover');
  });
  sec.addEventListener('drop', (e) => {
    const s = e.target.closest('[data-px-slot]');
    if (!s) return;
    e.preventDefault(); s.classList.remove('dragover');
    const t = _pxTargetOf(s);
    const p = e.dataTransfer.getData('text/x-phos-path');
    if (p) { _pxFill(t, p); return; }
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) _pxUpload(t, f);
  });
}

// ====== Ingredients (multi-reference) picker ======
// Unlike the single-image pickers above, Ingredients holds an ORDERED LIST of
// 2-8 server-side paths. The list is mirrored into the hidden
// #ingredient_images_json input that make_job reads (and that's in the
// allowlist — see the make_job params dict). Uploads go through the same
// /upload endpoint; selecting from "Recent uploads" appends a path.
let _ingredientPaths = [];   // array of server-side panel_uploads/* paths

function _ingredientSync() {
  const hidden = document.getElementById('ingredient_images_json');
  if (hidden) hidden.value = JSON.stringify(_ingredientPaths);
  _ingredientRenderThumbs();
  // Keep the recent strip's "added" highlight in sync.
  if (typeof refreshIngredientRecent === 'function') refreshIngredientRecent();
}

function _ingredientRenderThumbs() {
  const wrap = document.getElementById('ingredients_thumbs');
  if (!wrap) return;
  if (!_ingredientPaths.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = _ingredientPaths.map((p, i) => `
    <div class="ingredient-thumb" data-idx="${i}">
      <img src="${escapeHtml(_thumbUrl('/image?path=' + encodeURIComponent(p), 160))}" alt="">
      <button type="button" class="ingredient-thumb-x" data-idx="${i}" title="Remove"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
      <span class="ingredient-thumb-n">${i + 1}</span>
    </div>
  `).join('');
  wrap.querySelectorAll('.ingredient-thumb-x').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx, 10);
      _ingredientPaths.splice(idx, 1);
      _ingredientSync();
    });
  });
}

function ingredientAddPath(path) {
  if (!path) return;
  if (_ingredientPaths.includes(path)) return;   // no dupes
  if (_ingredientPaths.length >= 8) { alert(T('queue.ingredients_takes_at_most_8', 'Ingredients takes at most 8 images.')); return; }
  _ingredientPaths.push(path);
  _ingredientSync();
}

async function ingredientUploadFile(file) {
  const drop = document.getElementById('ingredients_drop');
  if (!file || !drop) return;
  let busy = drop.querySelector('.picker-uploading');
  if (!busy) {
    busy = document.createElement('div');
    busy.className = 'picker-uploading';
    drop.appendChild(busy);
  }
  busy.textContent = `Uploading ${file.name}…`;
  try {
    const fd = new FormData(); fd.append('image', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || 'upload failed');
    ingredientAddPath(data.path);
    if (typeof refreshUploadsStrip === 'function') refreshUploadsStrip();
  } catch (e) {
    alert(`Upload failed: ${e.message || e}`);
  } finally {
    busy.remove();
  }
}

async function refreshIngredientRecent() {
  const wrap = document.getElementById('ingredients_recent_wrap');
  const strip = document.getElementById('ingredients_recent');
  if (!wrap || !strip) return;
  // Reuse the module-level uploads cache the single pickers already fill.
  let list = _uploadsCache;
  if (!list || !list.length) {
    try { const d = await api('/uploads?limit=24'); list = (d && d.uploads) || []; _uploadsCache = list; }
    catch (e) { list = []; }
  }
  if (!list.length) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  strip.innerHTML = list.map(u => `
    <img class="picker-recent-thumb${_ingredientPaths.includes(u.path) ? ' selected' : ''}"
         src="${escapeHtml(_thumbUrl(u.url, 128))}"
         data-path="${escapeHtml(u.path)}"
         title="${escapeHtml(u.name)} · ${u.size_kb} KB"
         alt="">
  `).join('');
  strip.querySelectorAll('img').forEach(img => {
    img.addEventListener('click', () => ingredientAddPath(img.dataset.path));
  });
}

function ingredientPickerWire() {
  const drop = document.getElementById('ingredients_drop');
  const file = document.getElementById('ingredients_file');
  if (!drop || !file || drop.__wired) return;
  drop.__wired = true;
  drop.addEventListener('click', (e) => {
    if (e.target.closest('.ingredient-thumb-x')) return;
    file.click();
  });
  file.addEventListener('change', () => {
    Array.from(file.files || []).forEach(f => ingredientUploadFile(f));
    file.value = '';   // allow re-uploading the same file
  });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    Array.from((e.dataTransfer && e.dataTransfer.files) || []).forEach(f => ingredientUploadFile(f));
  });
  _ingredientSync();
}

// ====== Format helpers ======
// Memory badge formatting. 2026-05-20 — switched from "· swap N.N" to
// "· N% pressure". macOS swap accounting is sticky: once swap pages are
// allocated they stay flagged-used even after the in-RAM copies are
// paged back, so the swap number only ever decreases on reboot. Users
// would see "swap 8.5" hours after the system stopped thrashing and
// assume Phosphene was leaking. Memory pressure (active + wired +
// compressed pages over total) is what actually drives system stress,
// it tracks real-time, and it's what macOS's own Activity Monitor
// surfaces in the Memory Pressure indicator. The swap value is still
// included in /status payloads for any external tooling that wants it.
function fmtMem(m) {
  // Compact on purpose. "21.0 / 64 GB · 33% pressure" is five pieces of
  // information for a glance that only ever asks one question — am I near the
  // ceiling. The decimal on used never changed a decision, and the word
  // "pressure" is carried by the tooltip and the pill's own colour. The full
  // sentence still lives in the title attribute for anyone who wants it.
  const p = (m.pressure_pct != null) ? `${m.pressure_pct}%` : `swap ${(m.swap_gb || 0).toFixed(1)}`;
  return `${Math.round(m.used_gb)}/${m.total_gb.toFixed(0)} GB · ${p}`;
}
function fmtMemTitle(m) {
  const used = (m.used_gb != null) ? m.used_gb.toFixed(1) : '?';
  const tot = (m.total_gb != null) ? m.total_gb.toFixed(0) : '?';
  const pr = (m.pressure_pct != null) ? `${m.pressure_pct}% memory pressure` : null;
  const sw = (m.swap_gb != null) ? `swap ${m.swap_gb.toFixed(1)} GB` : null;
  return [`${used} of ${tot} GB in use`, pr, sw].filter(Boolean).join(' · ');
}
function fmtMin(s) { if (!s || s < 0) return '—'; const m = Math.floor(s/60); const sec = Math.round(s%60); return m > 0 ? `${m}m ${sec}s` : `${sec}s`; }
// VC-26: compact "~N min" for a queue row/badge — same "~" convention the
// server's own _fmt_eta uses for the tier chips, so a queue row and the
// chip it was submitted from never read as two different formatting
// styles for the same kind of number.
function fmtEtaCompact(sec) {
  if (!sec || sec <= 0) return '';
  const m = Math.round(sec / 60);
  return m < 1 ? T('queue.1_min', '~1 min') : `~${m} min`;
}
function snippet(s, n = 70) { if (!s) return ''; s = s.replace(/\s+/g,' ').trim(); return s.length > n ? s.slice(0, n-1)+'…' : s; }
function escapeHtml(s) { if (!s) return ''; return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// Append `w=<px>` to an /image URL so the server returns a resized
// JPEG thumbnail instead of the full PNG. HiDream Quality renders are
// 2560x1440 (14 MB decoded each) — painting them at 200px carousel
// thumbs filled Chrome with >1 GB of decoded bitmaps. Thumbs cut that
// ~25-30x. Pass-through for non-`/image?` URLs (videos served via
// /file, civitai previews on a remote CDN, etc).
function _thumbUrl(url, w) {
  if (!url || typeof url !== 'string') return url;
  if (!url.startsWith('/image?')) return url;
  // Preserve existing query string (path, mtime cache-bust v=N, etc).
  const sep = url.includes('w=') ? '' : (url.includes('?') ? '&' : '?');
  return sep ? `${url}&w=${w | 0}` : url;
}

// A plain-words note from /queue/add (e.g. a character who says nothing: rendered without the voice).
function _queueAddNote(res) {
  if (res && res.note && typeof phosToast === 'function') phosToast(res.note, { icon: 'ph-info', duration: 9000 });
}

async function api(path, method = 'GET', body = null) {
  // Support both a method string and the conventional fetch options object.
  // Passing an object straight through as the method broke Stop early and
  // Remove before either request reached the server.
  if (method && typeof method === 'object') {
    body = (method.body != null) ? method.body : body;
    method = method.method || 'GET';
  }
  const opts = { method };
  if (body) {
    opts.body = body instanceof FormData ? new URLSearchParams(body) : body;
    opts.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  }
  const r = await fetch(path, opts);
  if (!r.ok && r.status !== 409) {
    // Prefer the SERVER'S sentence. /models/remove's three refusals are
    // carefully written ("That's the model this build renders with.") and
    // throwing a bare status turned every one of them into "…: 400".
    let msg = '', code = '', body = null;
    try { const b = (await r.json()) || {}; body = b; msg = h3RefsResponseError(b) || ''; code = b.code || ''; } catch (e) {}
    const err = new Error(msg || `${path}: ${r.status}`);
    // A refusal the SERVER wrote (EST-10) — callers tell it apart from an
    // unreachable panel by these, and act on `code` (pack_missing -> Models).
    err.status = r.status;
    err.code = code;
    err.body = body;
    throw err;
  }
  // The download endpoint explains how to resolve a conflict. Other callers
  // rely on the literal 'busy' sentinel to decide when to retry.
  if (r.status === 409 && path === '/models/download') {
    const conflict = await r.json().catch(() => null);
    if (typeof conflict?.error === 'string' && conflict.error.trim()) return conflict;
    return {
      error: T('choose.busy', 'Your earlier choices are still downloading. Wait for them to finish.')
    };
  }
  return r.status === 409 ? { error: 'busy' } : r.json().catch(() => ({}));
}

// ====== Poll ======
// Cache of the latest /status response so non-poll callers (setMode,
// setQuality) can refresh tier-gated UI without waiting for the next tick.
globalThis.LAST_STATUS = null;

// Tracks consecutive /status failures so we can surface a panel-offline
// banner instead of silently freezing the UI. Two-strike threshold so a
// single transient hiccup (network blip, panel reload) doesn't flash.
globalThis._POLL_FAILS = 0;

// Last 8 banner messages stay accessible from devtools at
// `window._panelBannerLog` so a user who saw a flash but couldn't
// read it can recover the message after the fact. Cheap insurance.
window._panelBannerLog = window._panelBannerLog || [];

// SYS-10a: clicking Generate while the panel is offline used to do nothing
// visible — an uncaught `Failed to fetch` in the console, no toast, and the
// Now card kept reading "Idle" forever. Mirrors applyPackIncompleteGate's
// shape (disable genBtn, one-line reason in #engineRowNote, own dataset flag
// so it can't collide with the pack-incomplete gate's own note/clear).
function _applyOfflineGate(offline) {
  const genBtn = document.getElementById('genBtn');
  const note = document.getElementById('engineRowNote');
  if (!genBtn) return;
  if (offline) {
    genBtn.disabled = true;
    genBtn.title = distText(T('queue.phosphene_can_t_reach_its', "Phosphene can't reach its own server right now — restart it from Pinokio."),
                            T('queue.phosphene_can_t_reach_its_2', "Phosphene can't reach its own server right now — use Studio \u2192 Restart Engine."));
    genBtn.dataset.offlineBlocked = '1';
    if (note) {
      note.innerHTML = escapeHtml(
        distText(T('queue.phosphene_is_offline_restart_it', "Phosphene is offline — restart it from Pinokio before rendering."),
                 T('queue.phosphene_is_offline_use_studio', "Phosphene is offline — use Studio \u2192 Restart Engine before rendering.")));
      note.hidden = false;
      note.dataset.offlineNote = '1';
    }
  } else if (genBtn.dataset.offlineBlocked === '1') {
    genBtn.disabled = false;
    genBtn.removeAttribute('title');
    delete genBtn.dataset.offlineBlocked;
    if (note && note.dataset.offlineNote === '1') {
      note.hidden = true; note.innerHTML = '';
      delete note.dataset.offlineNote;
    }
  }
}

function _setOfflineBanner(visible, msg) {
  _applyOfflineGate(visible);
  let bar = document.getElementById('panelOfflineBanner');
  if (visible) {
    const text = msg || "uploads, chat & renders are paused";
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'panelOfflineBanner';
      bar.className = 'panel-offline-banner';
      // SYS-10a: this used to be an <img src="/assets/favicon-64.png">, but
      // the whole POINT of this banner is that the server can't be reached
      // -- so the image request failed too and users saw a broken-image
      // glyph instead of an icon. The `ph-warning-fill` symbol is already
      // inlined in the page's own SVG sprite (index.html <head>), so it
      // renders with no network round trip.
      bar.innerHTML =
        '<span class="icon"><svg class="ph" aria-hidden="true"><use href="#ph-warning-fill"/></svg></span>' +
        '<span class="label">Phosphene offline</span>' +
        '<span class="text"></span>' +
        '<span class="hint"></span>';
      document.body.appendChild(bar);
    }
    bar.classList.remove('reconnected');
    bar.querySelector('.label').textContent = T('queue.phosphene_offline', 'Phosphene offline');
    bar.querySelector('.text').textContent = text;
    bar.querySelector('.hint').textContent = distText(T('queue.restart_from_pinokio', 'restart from Pinokio'), T('queue.studio_restart_engine', 'Studio \u2192 Restart Engine'));
    const entry = `${new Date().toLocaleTimeString()} offline · ${text}`;
    window._panelBannerLog.push(entry);
    if (window._panelBannerLog.length > 8) window._panelBannerLog.shift();
    console.warn('[phosphene] offline banner:', text);
  } else if (bar && !bar.classList.contains('reconnected')) {
    // Linger for 3s in a "back online" state instead of removing
    // instantly. Mr Bizarro flagged that he saw a banner flash during a
    // restart but couldn't read it before it disappeared — this gives
    // the eye time to register and gives the user a chance to scroll
    // back in window._panelBannerLog if they want details.
    bar.classList.add('reconnected');
    bar.querySelector('.label').textContent = T('queue.phosphene_reconnected', 'Phosphene reconnected');
    bar.querySelector('.text').textContent = T('queue.queue_renders_resumed', 'queue + renders resumed');
    bar.querySelector('.hint').textContent = '';
    const entry = `${new Date().toLocaleTimeString()} online · reconnected`;
    window._panelBannerLog.push(entry);
    if (window._panelBannerLog.length > 8) window._panelBannerLog.shift();
    console.info('[phosphene] panel reconnected');
    setTimeout(() => {
      const b = document.getElementById('panelOfflineBanner');
      if (b && b.classList.contains('reconnected')) b.remove();
    }, 3000);
  }
}

// Combine the cheap boot header+size scan (model_integrity) with the on-demand
// deep checksum scan (deep_verify.result) into one {ok, bad[]} for the banner,
// so a checksum mismatch lights the same red Repair banner.
function mergeIntegrity(integ, deep) {
  const bad = []; const seen = new Set();
  const add = (arr) => (arr || []).forEach(b => {
    const k = b.repo + '/' + b.file;
    if (!seen.has(k)) { seen.add(k); bad.push(b); }
  });
  if (integ && !integ.ok) add(integ.bad);
  const dv = deep && deep.result;
  if (dv && !dv.ok) add(dv.bad);
  // Render-level codec audit (the v3.8.1 class) rides model_integrity as its
  // own sub-block. Flagged `codec:true` so the banner never offers Repair for
  // it — re-downloading weights cannot fix an unapplied codec patch. See
  // _output_codec_report() in the backend.
  const oc = integ && integ.output_codec;
  if (oc && oc.ok === false) {
    bad.push({ repo: 'output-codec', file: oc.file || '', codec: true,
               reason: (oc.problems || []).join('; ') });
  }
  return { ok: bad.length === 0, bad };
}

// Deep (checksum) verify — Settings → Model files. Hashes every weight vs the
// published upstream SHA-256; catches right-size/wrong-content "mosaic" weights.
async function startDeepVerify() {
  const btn = document.getElementById('deepVerifyBtn');
  const st = document.getElementById('deepVerifyStatus');
  if (btn) btn.disabled = true;
  if (st) st.textContent = 'starting…';
  try {
    await fetch('/models/verify-deep', { method: 'POST' });
    if (st) st.textContent = T('queue.verifying_this_can_take_1', 'verifying… (this can take 1–2 min)');
  } catch (e) {
    if (st) st.textContent = T('queue.failed_to_start', 'failed to start: ') + e;
    if (btn) btn.disabled = false;
  }
}

function renderDeepVerifyStatus(deep) {
  const btn = document.getElementById('deepVerifyBtn');
  const st = document.getElementById('deepVerifyStatus');
  if (!st || !btn) return;
  if (deep && deep.active) {
    btn.disabled = true;
    st.textContent = 'verifying ' + (deep.progress || '') + T('queue.1_2_min', '… (1–2 min)');
    return;
  }
  btn.disabled = false;
  const r = deep && deep.result;
  if (!r) return;
  if (r.error) { st.textContent = T('queue.verify_error', 'verify error: ') + r.error; return; }
  if (!r.ok) {
    const nMisplaced = (r.bad || []).filter(b => b.placement).length;
    const n = (r.bad || []).length - nMisplaced;
    st.innerHTML = '<span style="color:#e06666">✗ '
      + [n ? n + ' file(s) corrupt/stale' : '',
         nMisplaced ? nMisplaced + ' file(s) in the wrong place' : ''].filter(Boolean).join(', ')
      + ' — see the red banner up top.</span>';
  } else {
    const uv = (r.unverified || []).length;
    // §3.5: "unverifiable" is not a failure, and the user deserves to know WHY
    // some files cannot be checked rather than being left to assume the worst.
    // An absent or malformed manifest reports unverified and stays ok,
    // precisely so it never triggers a spurious multi-GB re-download.
    st.innerHTML = '<span style="color:#5bbf7b">✓ all ' + r.checked + ' file(s) match upstream'
      + (uv ? ' (' + uv + T('queue.unverifiable_the_ltx_2_5', ' unverifiable — the LTX-2.5 packs carry their own ')
            + 'checksum list; an older copy may not have one)' : '') + '.</span>';
  }
}

const INTEGRITY_DISMISSED_LS_KEY = 'phos_integrity_dismissed_v1';

function _integritySignature(bad) {
  return (bad || [])
    .map(b => [b.repo || '', b.file || '', b.reason || '', b.codec ? '1' : '0', b.placement ? '1' : '0'].join('|'))
    .sort()
    .join('\n');
}

function dismissIntegrityBanner(sig) {
  const el = document.getElementById('integrityBanner');
  const key = sig || (el && el.dataset && el.dataset.sig) || '';
  if (key) {
    try { localStorage.setItem(INTEGRITY_DISMISSED_LS_KEY, key); } catch (_) {}
  }
  if (el) el.remove();
}

// 2026-06-04: model-integrity banner. The backend flags corrupt/partial weight
// files (a garbage-decode "mosaic" cause) in /status.model_integrity; surface a
// one-click Repair so users self-heal instead of staring at broken renders.
function renderIntegrityBanner(integ) {
  const bad = (integ && !integ.ok) ? (integ.bad || []) : [];
  let el = document.getElementById('integrityBanner');
  if (!bad.length) {
    if (el) el.remove();
    try { localStorage.removeItem(INTEGRITY_DISMISSED_LS_KEY); } catch (_) {}
    return;
  }
  const sig = _integritySignature(bad);
  let dismissedSig = '';
  try { dismissedSig = localStorage.getItem(INTEGRITY_DISMISSED_LS_KEY) || ''; } catch (_) {}
  if (dismissedSig && dismissedSig === sig) {
    if (el) el.remove();
    return;
  }
  // #2767: Skip DOM rewrite when the same issue set is already rendered so
  // status polling does not collapse an open <details class="h3-diag">.
  if (el && el.dataset && el.dataset.sig === sig) return;
  if (!el) {
    el = document.createElement('div');
    el.id = 'integrityBanner';
    el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#7a1f1f;'
      + 'color:#fff;padding:10px 16px;font-size:13px;line-height:1.4;display:flex;'
      + 'align-items:center;gap:12px;flex-wrap:wrap;box-shadow:0 2px 10px rgba(0,0,0,.45)';
    document.body.appendChild(el);
  }
  el.dataset.sig = sig;
  // Repair (re-download) only makes sense for weight files — codec-audit rows
  // are excluded from the button list; their cure is Update / reinstall.
  const repos = [...new Set(bad.filter(b => !b.codec).map(b => b.repo))];
  // Placement errors (right content, wrong path) are a different failure from a
  // corrupt download, and the cure is usually a move rather than a re-fetch — so
  // they get their own headline and their reason printed in full (it names both
  // the found-at and expected-at paths). See _placement_errors() in the backend.
  const misplaced = bad.filter(b => b.placement);
  const codecBad = bad.filter(b => b.codec);
  const corrupt = bad.filter(b => !b.placement && !b.codec);
  el.innerHTML =
    '<span style="font-weight:700">'
    + (corrupt.length ? T('queue.model_files_look_incomplete_corrupt', 'Model files look incomplete / corrupt')
       : misplaced.length ? T('queue.model_files_are_in_the', 'Model files are in the wrong place')
       : T('queue.clips_are_saving_at_lower', 'Clips are saving at lower quality than they should')) + '</span>'
    + (corrupt.length
        ? '<span style="opacity:.92">' + escapeHtml(corrupt.map(b => b.file).join(', '))
          + T('queue.this_produces_garbled_mosaic_output', ' — this produces garbled / "mosaic" output (usually an interrupted ')
          + 'download).</span>'
        : '')
    + (misplaced.length
        ? '<span style="opacity:.92;flex-basis:100%">'
          + misplaced.map(b => escapeHtml(b.reason)).join('<br>')
          + '</span>'
        : '')
    + (codecBad.length
        ? '<span style="opacity:.92;flex-basis:100%">'
          + distText(T('queue.faces_look_over_compressed_pinokio', 'Faces look over-compressed. Press Update in Pinokio; if it stays, reinstall Phosphene.'),
          T('queue.faces_look_over_compressed_app', 'Faces look over-compressed. Use Phosphene \u2192 Check for Updates\u2026; if it stays, use Help \u2192 Report a Bug\u2026')) + '</span>'
          + '<details class="h3-diag" style="flex-basis:100%"><summary>' + T('queue.details_for_troubleshooting', 'Details for troubleshooting')
          + '</summary><p>' + codecBad.map(b => escapeHtml(b.file + ': ' + b.reason)).join('<br>') + '</p></details>'
        : '')
    + '<span style="margin-left:auto;display:flex;gap:8px">'
    + repos.map(k => '<button class="btn btn-primary" onclick="repairModel(\'' + escapeHtml(k)
        + '\')">Repair ' + escapeHtml(k.toUpperCase()) + ' (re-download)</button>').join('')
    + '<button class="btn" onclick="dismissIntegrityBanner()">Dismiss</button>'
    + '</span>';
}

async function repairModel(key) {
  if (!confirm(T('queue.re_download_the_corrupt', 'Re-download the corrupt ') + key.toUpperCase() + ' model file(s)?\n\n'
      + T('queue.this_deletes_the_bad_files', 'This deletes the bad files and fetches fresh copies (resumable).'))) return;
  try {
    const r = await fetch('/models/repair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'repo_key=' + encodeURIComponent(key),
    });
    const data = await r.json();
    if (data.ok) {
      alert(T('queue.repair_started_re_downloading', 'Repair started — re-downloading ') + ((data.files || data.deleted || []).length) + ' file(s). '
        + T('queue.watch_the_download_progress_logs', 'Watch the download progress / Logs; the banner clears once the files verify clean.'));
    } else {
      alert(T('queue.repair_failed', 'Repair failed: ') + (data.error || r.status));
    }
  } catch (e) { alert(T('queue.repair_failed', 'Repair failed: ') + e); }
}

// 4.17.4 (fleet: `venv_broken` on fresh installs, nearly all at first boot):
// the render engine's Python packages are not in its venv, so no render can
// start. /status.engine_env says so; this bar says what is happening and puts
// the one-click repair (POST /engine/repair - re-installs only the engine's
// packages, no downloads, no Stop) where the user is already looking. While
// Pinokio's own Install is still writing the venv it says "installing" and
// offers nothing: a second installer into the same venv would race it.
let _engineEnvWasBroken = false;
let _engineDoneTimer = 0;
// The visible words never name Python, packages or environments: the owner
// asked (16 Nov) for a calm "finish setting up" card. The raw error stays
// behind a Details disclosure and is never inline.
function engineEnvBannerModel(st) {
  // /status.engine_env.cause (4.17.5) in the user's words. Server vocabulary:
  // ENGINE_ENV_CAUSES in mlx_ltx_panel.py; "unknown" and "installing" say nothing.
  const CAUSE_TEXT = {
    network: T('queue.setup_cause_network', 'Check your internet connection, then try again.'),
    timeout: T('queue.setup_cause_timeout', 'The connection was too slow. Check it, then try again.'),
    disk: T('queue.setup_cause_disk', 'There was not enough free disk space. Free some up, then try again.'),
    python_missing: distText(T('queue.setup_cause_rebuild_pinokio', 'Run Install from Pinokio to rebuild it. Your models stay.'),
                             T('queue.setup_cause_rebuild_app', 'Quit Phosphene and open it again so setup can finish. Your models stay.')),
  };
  if (!st || st.ok) return null;
  const rep = st.repair || {};
  if (st.installing || rep.active) {
    return { state: 'busy', title: T('queue.setup_running', 'Finishing setup… (about 3 min)'),
             sub: T('queue.setup_running_sub', 'You can keep this window open. Your models stay.') };
  }
  // The Mac app has no sidebar: the in-studio button is the only one.
  const pinokio = isMacApp() ? '' : T('queue.setup_pinokio_fallback', 'Or from Pinokio: Stop Phosphene, then click “Repair Phosphene engine (models kept)”.');
  if (rep.state === 'failed') {
    return { state: 'failed', title: T('queue.setup_failed', 'Setup didn’t finish.'),
             sub: CAUSE_TEXT[st.cause] || '', button: T('queue.setup_try_again', 'Try again'),
             details: _redactLocalPaths(rep.error || '') || T('queue.setup_unknown_error', 'unknown error'), pinokio };
  }
  const causeSub = CAUSE_TEXT[st.cause] || '';
  const neededSub = st.cause === 'python_missing'
    ? causeSub
    : (causeSub ? causeSub + ' ' : '') + T('queue.setup_needed_sub', 'A few minutes. Your models stay.');
  return { state: 'needed', title: T('queue.setup_needed', 'Phosphene needs to finish setting up before it can make videos.'),
           sub: neededSub,
           button: T('queue.setup_finish', 'Finish setup'), pinokio };
}
function engineEnvBannerHtml(m) {
  const glyph = m.state === 'done' ? 'ph-check-bold' : 'ph-gear-six';
  return '<svg class="ph setup-card-icon" aria-hidden="true"><use href="#' + glyph + '"/></svg>'
    + '<div class="setup-card-text"><div class="setup-card-title">' + escapeHtml(m.title) + '</div>'
    + (m.sub ? '<div class="setup-card-sub">' + escapeHtml(m.sub) + '</div>' : '')
    + (m.pinokio ? '<div class="setup-card-sub">' + escapeHtml(m.pinokio) + '</div>' : '')
    + (m.details ? '<details class="setup-card-details"><summary>' + escapeHtml(T('queue.setup_details', 'Details'))
        + '</summary><pre>' + escapeHtml(m.details) + '</pre></details>' : '')
    + '</div>'
    + (m.button ? '<button class="btn btn-primary setup-card-btn" data-action="repair-engine">' + escapeHtml(m.button) + '</button>' : '');
}
function renderEngineEnvBanner(st) {
  const m = engineEnvBannerModel(st);
  let el = document.getElementById('engineEnvBanner');
  if (!m) {
    if (_engineEnvWasBroken && st && st.ok) {
      // "All set." for a few seconds, then the card goes away.
      _engineEnvWasBroken = false;
      const done = { state: 'done', title: T('queue.setup_done', 'All set.'),
                     sub: T('queue.setup_done_sub', 'Press Retry on a failed video to make it again.') };
      if (el) {
        el.className = 'setup-card is-done';
        el.innerHTML = engineEnvBannerHtml(done);
        el.dataset.html = '';
        clearTimeout(_engineDoneTimer);
        _engineDoneTimer = setTimeout(() => { const e = document.getElementById('engineEnvBanner'); if (e) e.remove(); }, 5000);
      }
      return;
    }
    if (el && !(el.classList.contains('is-done'))) el.remove();
    return;
  }
  _engineEnvWasBroken = true;
  clearTimeout(_engineDoneTimer);
  if (!el) {
    el = document.createElement('div');
    el.id = 'engineEnvBanner';
    // Below the header, never over it: the header and its update button stay visible.
    const main = document.querySelector('main.layout');
    if (main) main.before(el); else document.body.appendChild(el);
  }
  el.className = ['setup-card', 'is-' + m.state].join(' ');
  el.setAttribute('role', 'status');
  const html = engineEnvBannerHtml(m);
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
}

async function engineRepairStart() {
  try {
    const r = await fetch('/engine/repair', { method: 'POST', body: new URLSearchParams({}) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok && typeof phosToast === 'function') {
      phosToast(res.error || (T('queue.setup_could_not_start_http', 'Setup could not start: HTTP ') + r.status),
                { kind: res.installing ? 'info' : 'danger', duration: 8000 });
    }
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('queue.setup_could_not_start', 'Setup could not start: ') + (e.message || e), { kind: 'danger' });
  }
  if (typeof poll === 'function') poll();
}

// 4.19.5: POST /h3/repair (scripts/pinokio/h3_deps.sh - H3's packages at the
// known-good set, no weights). Progress rides /status.h3_env; the toast below
// says when it ends, because the card that offered it may be gone by then.
async function h3RepairStart() {
  try {
    const r = await fetch('/h3/repair', { method: 'POST', body: new URLSearchParams({}) });
    const res = await r.json().catch(() => ({}));
    if (typeof phosToast === 'function') {
      phosToast(r.ok ? T('queue.setup_h3_running', 'Finishing Hailuo H3 setup\u2026 (about a minute)')
                     : (res.error || (T('queue.setup_could_not_start_http', 'Setup could not start: HTTP ') + r.status)),
                { kind: r.ok ? 'info' : 'danger', duration: 8000 });
    }
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('queue.setup_could_not_start', 'Setup could not start: ') + (e.message || e), { kind: 'danger' });
  }
  if (typeof poll === 'function') poll();
}
// H65: one-click Repair from an incomplete-model Now card — POST /models/repair
// for that pack, re-downloading only the missing/wrong-size files verified by size.
async function modelRepairStart(repoKey) {
  if (!repoKey) { if (typeof openModelsModal === 'function') openModelsModal(); return; }
  try {
    const r = await fetch('/models/repair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'repo_key=' + encodeURIComponent(repoKey),
    });
    if (r.status === 451) return;
    const res = await r.json().catch(() => ({}));
    if (typeof phosToast === 'function') {
      if (r.ok && res.nothing_to_repair) {
        phosToast(T('queue.repair_model_already_ok', 'All files for this model are already verified. Press Retry or Generate.'),
                  { kind: 'success', duration: 8000 });
      } else if (r.ok) {
        const n = (res.files || res.deleted || []).length;
        phosToast(T('queue.repair_model_started', 'Repair started — re-downloading only the missing files and checking their sizes.') + (n ? ` (${n})` : ''),
                  { kind: 'info', duration: 8000 });
      } else {
        phosToast(res.error || (T('queue.repair_failed', 'Repair failed: ') + r.status),
                  { kind: 'danger', duration: 8000 });
      }
    }
  } catch (e) {
    if (typeof phosToast === 'function') phosToast(T('queue.repair_failed', 'Repair failed: ') + (e.message || e), { kind: 'danger' });
  }
  if (typeof poll === 'function') poll();
}
let _h3RepairWas = '';
let _h3EnvLast = null;
function noteH3EnvRepair(st) {
  _h3EnvLast = st || null;
  const rep = (st && st.repair) || {};
  const now = rep.state || '';
  if (_h3RepairWas === 'running' && (now === 'done' || now === 'failed') && typeof phosToast === 'function') {
    phosToast(now === 'done'
      ? T('queue.setup_h3_done', 'All set. Hailuo H3 can make videos again. Press Retry on the failed one.')
      : T('queue.setup_h3_failed', 'Hailuo H3 setup didn\u2019t finish. Try again.'),
      { kind: now === 'done' ? 'success' : 'danger', duration: 10000 });
  }
  _h3RepairWas = now;
}

// Translate a cryptic engine error into actionable user guidance. Extracted
// from the Now card 2026-08-11 so a storyboard shot's failure reads EXACTLY
// like a manual one — one if/else, two callers, no way for the two to drift.
// "helper died mid-job (no event)" is the SIGKILL-by-jetsam signature on
// memory-pressured Macs: the helper subprocess gets killed by the OS for using
// too much RAM and we never get an event back. Tell the user how to recover
// instead of leaving them with the engine wording.
// H3-22: strip an absolute local path out of a user-facing hint. The backend
// deliberately carries "metrics at /Users/.../state/....json" in the RAW
// error — that string is what the log and a bug report quote — but a path
// under the user's home directory (often their real name, on macOS) has no
// business in a toast/card the user reads on screen. Keep it in the log
// (`raw` is unredacted there); only the display copy gets this.
function _redactLocalPaths(text) {
  return String(text || '').replace(/\((?:see the log above; )?metrics at [^)]+\)/gi, '')
    .replace(/\/Users\/[^\s)]+/g, T('queue.see_logs', '(see Logs)'))
    .replace(/\s{2,}/g, ' ').trim();
}
// 4.17.3: reopen a failed job's own recipe in its form (the Now card's
// "Open in Lip-sync to split"). By job id from the last /status, so it is the
// refused job's song and picture, not whatever the form holds by now.
function openFailedJobInForm(jobId) {
  const hist = (globalThis.LAST_STATUS && globalThis.LAST_STATUS.history) || [];
  const job = hist.find(j => j && String(j.id) === String(jobId));
  if (!job || !job.params) return false;
  loadParams({ params: job.params });
  return true;
}
// 4.17.3 (fleet): the failed Now card's action row, as a pure function so a
// test can run it. A REFUSAL is the panel saying no on purpose, and for the
// hardware tier it says no to the same job every time — but the card offered
// "Retry", which re-queued the identical job: one 16 GB Mac pressed it ten
// times in ten minutes on a Lip-sync clip past its length cap, refused each
// time. Retry is now withheld for hardware-tier refusals (the hint says what
// to change), and the Lip-sync length refusal offers the one action that
// renders the song on that Mac: Split into clips.
// Why nothing is rendering while clips wait, or what the clips behind the
// running one are waiting for: one title and one sentence, from /status alone
// (`hold`, `engine_restart`, `paused_reason`). The Now card is never blank
// while the queue has work (app review 10 Nov: a 2-30 minute engine update
// showed "Idle" and one line in Logs). Returns null when there is nothing to say.
function nowWaitNote(s) {
  s = s || {};
  const queued = (s.queue || []).length;
  const hold = s.hold || null;
  const restart = s.engine_restart || {};
  const running = !!(s.running && s.current);
  if (s.paused && !running) {
    return { kind: 'paused', title: T('queue.paused', 'Paused'),
             text: s.paused_reason
               || 'Queue paused. Nothing renders until you press Resume.' };
  }
  if (hold && hold.text && (hold.waiting || 0) > 0) {
    const mins = hold.since_ts && s.server_now
      ? Math.floor(Math.max(0, s.server_now - hold.since_ts) / 60) : 0;
    return { kind: 'hold',
             title: hold.scope === 'h3' ? T('queue.updating_hailuo_h3', 'Updating Hailuo H3') : T('queue.waiting', 'Waiting'),
             text: hold.text + (mins >= 1 ? ` ${mins} min so far.` : '') };
  }
  if (restart.restarting) {
    return { kind: 'engine_restart', title: T('queue.restarting', 'Restarting'),
             text: restart.text || T('queue.restarting_next_clip_minute', 'Phosphene is restarting. The next clip takes about a minute longer to start.') };
  }
  if (queued && !running) {
    return { kind: 'next', title: T('queue.starting_the_next_clip', 'Starting the next clip'),
             text: TP('queue.clip_waiting_the_next_one', queued, {one: '{count} clip waiting. The next one starts in a moment.', other: '{count} clips waiting. The next one starts in a moment.'}) };
  }
  return null;
}

function nowCardFailureActions(last, info) {
  const action = info && info.action;
  const smaller = info && info.smaller;
  const splitSec = info && info.splitSec;
  const refusedTier = !!(last && last.refused_reason === 'hardware_tier');
  const dismiss = `<button type="button" class="now-card-dismiss" data-action="dismiss" ` +
    `title="Dismiss this failure" aria-label="Dismiss this failure">` +
    `<svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>`;
  if (action === 'split' && splitSec) {
    return `<button type="button" class="now-card-retry" data-action="split" data-sec="${Number(splitSec)}" ` +
      `title="Reopen this clip in Lip-sync, where Split into ${Number(splitSec)} s clips renders the whole song">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
      `<span>${T('queue.open_in_lip_sync_to', 'Open in Lip-sync to split')}</span></button>` + dismiss;
  }
  // A file the job needs is gone (moved, renamed, deleted, never picked):
  // the same job fails the same way, so reopen it in its form to re-pick.
  if (action === 'reopen') {
    return `<button type="button" class="now-card-retry" data-action="reopen" ` +
      `title="Reopen this job in its form to pick the missing file again">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
      `<span>${T('queue.open_in_the_form', 'Open in the form')}</span></button>` + dismiss;
  }
  // 4.19.5: the Hailuo H3 venv is off the package set this release was
  // tested with (or its MLX is too old, or transformers refuses its own
  // dependencies). Same shape: the card offers H3's one-click repair.
  // Once /status.h3_env says the venv is fine again (the repair ran), the
  // same card offers the ordinary Retry its toast promises (Codex 4.19.5).
  const h3Fixed = typeof _h3EnvLast !== 'undefined' && _h3EnvLast && _h3EnvLast.ok
    && !((_h3EnvLast.repair || {}).active);
  if (action === 'repair_h3' && !h3Fixed) {
    return `<button type="button" class="now-card-retry" data-action="repair-h3" ` +
      `title="${escapeHtml(T('queue.setup_h3_title', 'Finish setting up Hailuo H3 (about a minute, your models stay)'))}">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
      `<span>${T('queue.setup_finish', 'Finish setup')}</span></button>` + dismiss;
  }
  // 4.17.4: the engine's packages are not installed - every render fails the
  // same way until they are, so the card offers the repair, never a Retry.
  if (action === 'repair_engine') {
    return `<button type="button" class="now-card-retry" data-action="repair-engine" ` +
      `title="${escapeHtml(T('queue.setup_finish_title', 'Finish setting up (a few minutes, your models stay)'))}">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
      `<span>${T('queue.setup_finish', 'Finish setup')}</span></button>` + dismiss;
  }
  // 29 Nov 2026 + 14 Dec 2026: Hailuo H3 refused for low memory. Turn refusal
  // into one-click choices: "Make it with LTX-2.5 now" (when LTX-2.5 is ready),
  // "Try a 3 s H3 draft" (when not already draft_3s), plus Make it smaller / Try anyway / Retry.
  if (last && last.refused_reason === 'memory_low' && (last.params || {}).engine === 'h3') {
    const sm = last.h3_smaller && last.h3_smaller.h3_tier ? last.h3_smaller : null;
    const mode = String((last.params || {}).mode || 't2v');
    const canSwitchMode = (mode === 't2v' || mode === 'i2v') && !(last.params || {}).h3_refs;
    const ltxReady = !!(typeof LAST_STATUS !== 'undefined' && LAST_STATUS && LAST_STATUS.base_available);
    const showLtx = canSwitchMode && ltxReady;
    const curTier = String((last.params || {}).h3_tier || '');
    const showDraft3s = canSwitchMode && curTier !== 'draft_3s';
    const jobKey = String(last.id || '');
    if (jobKey && _h3MemChoicesShownJob !== jobKey) {
      _h3MemChoicesShownJob = jobKey;
      try {
        if (showLtx && typeof _uiEvent === 'function') _uiEvent('refusal_choice', {kind: 'h3_memory_low_ltx', action: 'shown', model: 'ltx'});
        if (showDraft3s && typeof _uiEvent === 'function') _uiEvent('refusal_choice', {kind: 'h3_memory_low_draft3s', action: 'shown', model: 'h3'});
      } catch (_) {}
    }
    const ltxBtn = showLtx
      ? `<button type="button" class="now-card-retry" data-action="retry-with-ltx" ` +
        `title="${escapeHtml(T('queue.h3_ltx_now_title', 'Render this same prompt on LTX-2.5 right now (fits smaller memory)'))}">` +
        `<svg class="ph" aria-hidden="true"><use href="#ph-play-fill"/></svg>` +
        `<span>${T('queue.h3_make_with_ltx', 'Make it with LTX-2.5 now')}</span></button>`
      : '';
    const draft3Btn = showDraft3s
      ? `<button type="button" class="now-card-retry" data-action="retry-h3-draft3s" data-tier="draft_3s" ` +
        `title="${escapeHtml(T('queue.h3_draft3s_title', 'Try a shorter 3-second Hailuo H3 draft that needs less memory'))}">` +
        `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
        `<span>${T('queue.h3_try_draft3s', 'Try a 3 s H3 draft')}</span></button>`
      : '';
    const smallerBtn = (sm && sm.h3_tier !== 'draft_3s')
      ? `<button type="button" class="now-card-retry" data-action="retry-h3-smaller" data-tier="${escapeHtml(sm.h3_tier)}" ` +
        `title="${escapeHtml(T('queue.h3_smaller_title', 'Make it again at a smaller size that fits the memory free now') + ': ' + (sm.label || ''))}">` +
        `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
        `<span>${T('queue.h3_make_smaller', 'Make it smaller')}</span></button>`
      : '';
    return ltxBtn + draft3Btn + smallerBtn +
      (last.h3_requires_fit ? '' : `<button type="button" class="now-card-retry" data-action="retry-anyway" ` +
      `title="${escapeHtml(T('queue.h3_try_anyway_title', 'Start it now. macOS may make room by compressing memory; it can be slower, and stops if the Mac runs out.'))}">` +
      ((ltxBtn || draft3Btn || smallerBtn) ? '' : `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>`) +
      `<span>${T('queue.h3_try_anyway', 'Try anyway')}</span></button>`) +
      `<button type="button" class="now-card-retry" data-action="retry" ` +
      `title="${escapeHtml(T('queue.retry_after_quitting', 'Retry after quitting some apps'))}">` +
      `<span>${T('queue.retry', 'Retry')}</span></button>` + dismiss;
  }
  if (last && last.refused_reason === 'image_ram') {
    const pick = (typeof _imgStudioBestFitOption === 'function') ? _imgStudioBestFitOption() : null;
    const fitVal = (pick && pick.value) ? pick.value : 'auto';
    const fitLabel = (pick && pick.label) ? pick.label : T('queue.engine_auto', 'Auto');
    const fitSlug = fitVal.startsWith('z_image') ? 'z_image' : fitVal.startsWith('flux3') ? 'flux3' : 'flux2';
    const jobKey = String(last.id || '');
    if (jobKey && _imgRamChoicesShownJob !== jobKey) {
      _imgRamChoicesShownJob = jobKey;
      try { if (typeof _uiEvent === 'function') _uiEvent('refusal_choice', {kind: 'image_ram_switch', action: 'shown', model: fitSlug}); } catch (_) {}
    }
    return `<button type="button" class="now-card-retry" data-action="retry-image-fit" data-engine="${escapeHtml(fitVal)}" data-model="${escapeHtml(fitSlug)}" ` +
      `title="${escapeHtml(T('queue.image_fit_retry_title', 'Render this same picture on an engine that fits this Mac'))}">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-play-fill"/></svg>` +
      `<span>${escapeHtml(T('queue.image_make_with_fit', 'Make it with {name} now', {name: fitLabel}))}</span></button>` +
      `<button type="button" class="now-card-retry" data-action="retry" ` +
      `title="${escapeHtml(T('queue.retry_after_quitting', 'Retry after quitting some apps'))}">` +
      `<span>${T('queue.retry', 'Retry')}</span></button>` + dismiss;
  }
  // 4.17.5: a size refused because macOS's GPU watchdog stopped it (even in
  // short GPU steps) has one way forward - smaller. Retry as is would only be
  // refused again.
  if (refusedTier && smaller && action !== 'models') {
    return `<button type="button" class="now-card-retry" data-action="retry-smaller" ` +
      `title="Try again smaller — one quality rung down, a smaller canvas and about half the length">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
      `<span>${T('queue.retry_smaller', 'Retry smaller')}</span></button>` + dismiss;
  }
  if (refusedTier && action !== 'models') return dismiss;
  const repairRepo = info && info.repairRepo;
  if (action === 'models' && repairRepo) {
    const dl = (typeof LAST_STATUS !== 'undefined' && LAST_STATUS && LAST_STATUS.download) || {};
    const repairing = !!(dl.active && dl.key === repairRepo);
    return `<button type="button" class="now-card-retry" data-action="repair-model" data-repo="${escapeHtml(repairRepo)}" ` +
      (repairing ? 'disabled ' : '') +
      `title="${escapeHtml(T('queue.repair_model_title', 'Re-download only the missing model files, verified by size'))}">` +
      `<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>` +
      `<span>${repairing ? T('queue.repairing_model', 'Repairing…') : T('queue.repair_model', 'Repair model')}</span></button>` + dismiss;
  }
  return (action === 'models'
            ? `<button type="button" class="now-card-retry" onclick="openModelsModal()" ` +
              `title="A retry can't fix a missing file — finish the download instead">` +
              `<svg class="ph" aria-hidden="true"><use href="#ph-download-simple"/></svg>` +
              `<span>${T('queue.open_models', 'Open Models')}</span></button>`
          : smaller
            ? `<button type="button" class="now-card-retry" data-action="retry-smaller" ` +
              `title="Try again smaller — one quality rung down, a smaller canvas and about half the length">` +
              `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
              `<span>${T('queue.retry_smaller', 'Retry smaller')}</span></button>` +
              `<button type="button" class="now-card-retry" data-action="retry" ` +
              `title="Re-submit this job with the same params, unchanged">` +
              `<span>${T('queue.retry_as_is', 'Retry as is')}</span></button>`
            : `<button type="button" class="now-card-retry" data-action="retry" ` +
              `title="Re-submit this job with the same params">` +
              `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
              `<span>${T('queue.retry', 'Retry')}</span></button>`) + dismiss;
}
function friendlyJobError(raw, engine, refsRefusal) {
  if (refsRefusal) {
    const remedy = h3RefsRefusalText(refsRefusal);
    if (remedy) return {friendly: remedy, hint: '', smaller: false};
  }
  raw = raw || 'unknown error';
  if (/Picture stalled;|mflux.*stalled: no output for/i.test(raw)) {
    return { friendly: T('queue.picture_stall_help', 'The picture engine stopped responding for 30 minutes, so Phosphene stopped it. Press Generate again; if a download was running it continues where the finished files left off. If it happens again, restart Phosphene.'), hint: '', smaller: false, details: raw };
  }
  // 4.17.5: a size macOS's GPU watchdog stopped twice on this Mac (once in
  // short GPU steps) is refused up front instead of failing again - smaller
  // is the way forward, and the card offers exactly that.
  if (/GPU watchdog stopped this exact render/i.test(raw)) {
    return {
      friendly: T('queue.this_size_is_paused_on', 'This size is paused on this Mac.'),
      hint: 'macOS stopped it twice, the second time in short GPU steps. Retry smaller '
          + T('queue.renders_one_quality_rung_down', 'renders one quality rung down at about half the length.'),
      smaller: true,
      details: raw,
      docsAnchor: 'gpu-watchdog',
    };
  }
  // 4.17.4 (fleet: venv_broken, 18 installs in 30 days): the engine venv has
  // no engine packages - "Retry" fails the same way in one second, every time.
  // One gave up after three. Point at the one-click repair instead.
  if (/engine venv is not usable|venv has a Python but no packages|never finished installing into it/i.test(raw)) {
    return {
      friendly: T('queue.setup_needed', 'Phosphene needs to finish setting up before it can make videos.'),
      hint: T('queue.setup_card_hint', 'Press Finish setup. It takes a few minutes and your models stay.'),
      details: _redactLocalPaths(raw) || raw,
      action: 'repair_engine',
    };
  }
  // 4.19.5: an H3 render refused at its start because the H3 venv cannot run
  // this release's runner as tested (h3_env_fault in mlx_ltx_panel.py). Retry
  // fails the same way; the repair re-installs only H3's packages.
  if (/Hailuo H3 venv/i.test(raw)) {
    return {
      friendly: T('queue.setup_h3_needed', 'Hailuo H3 needs to finish setting up before it can make videos.'),
      hint: T('queue.setup_h3_hint', 'Press Finish setup. It takes about a minute and your models stay. Other video types are not affected.'),
      details: _redactLocalPaths(raw) || raw,
      action: 'repair_h3',
    };
  }
  if (/music engine isn't installed|YuE2 needs about|YuE2 weights.*repair/i.test(raw)) {
    return { friendly: T('queue.stopped_before_generating_the_music', 'Stopped before generating — the music engine is not ready.'),
      hint: distText(T('queue.install_or_repair_it_from', 'Install or repair it from the Phosphene sidebar in Pinokio. Everything else in the panel is unaffected.'),
                     T('queue.use_install_music_engine_or', 'Use Install music engine or Repair music engine in Audio \u2192 Compose. Everything else in the studio is unaffected.')) };
  }
  // Fleet 18 Nov 2026: Metal ran out of memory during a Hailuo H3 render
  // (16 GB Macs on 10-15 s clips). The server says it in English
  // (h3_metal_oom_message); older Studios sent the raw Metal line.
  if (/Hailuo H3 ran out of memory/i.test(raw)
      || (engine === 'h3' && /insufficient memory|commandbuffercallbackerroroutofmemory/i.test(raw))) {
    return {
      friendly: T('queue.your_mac_ran_out_of', 'Your Mac ran out of memory.'),
      hint: T('queue.h3_oom_hint', 'Make a shorter clip (5 s) or pick a lower setting such as Draft, and quit other apps before you retry.'),
      details: _redactLocalPaths(raw) || raw,
      docsAnchor: 'memory',
    };
  }
  // H79: Hailuo H3 GPU-watchdog and Metal graphics-driver stops exit with code 1
  // (not SIGABRT), so the SIGABRT watchdog branch below never saw them and they
  // fell through to generic "Hailuo H3 stopped." Split them clearly from OOM.
  if (/Hailuo H3 stopped by macOS's GPU watchdog/i.test(raw)
      || (engine === 'h3' && /impacting interactivity|commandbuffercallbackerrorimpactinginteractivity|caused gpu timeout error|commandbuffercallbackerrortimeout/i.test(raw))) {
    return {
      friendly: T('queue.macos_stopped_the_render_this', 'macOS stopped the render — this Mac ran out of GPU time.'),
      hint: T('queue.try_fast_or_a_shorter', 'Try: Fast or a shorter length')
          + T('queue.close_other_apps_using_the', ' · close other apps using the GPU ')
          + T('queue.browser_video_games_another_ai', '(browser video, games, another AI app) · restart the Mac if it ')
          + T('queue.keeps_happening', 'keeps happening.'),
      details: _redactLocalPaths(raw) || raw,
      docsAnchor: 'gpu-watchdog',
    };
  }
  if (/Hailuo H3 graphics driver stopped the render/i.test(raw)) {
    return {
      friendly: T('queue.hailuo_h3_stopped', 'Hailuo H3 stopped.'),
      hint: T('queue.try_shorter_quit_graphics_apps', 'Try a shorter clip or a smaller size · quit other apps that use graphics ')
          + T('queue.graphics_apps_update_macos', '(browser video, games, other AI apps) · update macOS.'),
      details: _redactLocalPaths(raw) || raw,
    };
  }
  // Fleet 21 Nov 2026: h3_busy_refusal_message naming the top memory apps is
  // >280 chars, which tripped looksPlain's length cap and hid the whole
  // memory + apps message inside Details behind "Press Retry / Report a bug".
  if (/Not enough free memory to start this Hailuo H3 clip|This Mac can make this clip, but other apps are using the memory right now|This Mac cannot make this clip with the memory it has free right now/i.test(raw)) {
    return {
      friendly: T('queue.not_enough_free_memory', 'Not enough free memory right now.'),
      hint: _redactLocalPaths(raw) || raw,
      docsAnchor: 'memory',
    };
  }
  const rawLower = String(raw).toLowerCase();
  // SYS-07: these two are the #1 and #3 fleet failures (54 + 23 installs in
  // 30 days) and the message used to ask for a crashlog/bug report instead
  // of saying what to change. Rewritten action-first, per the fix: a
  // headline naming what happened, a "Try:" line with the levers that
  // actually work, and the crashlog ask demoted to Details (SYS-07 asks
  // for the offer of a smaller retry too — `smaller: true` flags the Now
  // card to add a "Retry smaller" action next to plain Retry).
  // H3-22: the advice must fit the engine — H3 has no Quick tier, and
  // "Retry smaller" steps an LTX quality/canvas/frame count an H3 job does
  // not use, so it is offered on LTX only.
  const onH3 = engine === 'h3';
  if (rawLower.includes('sigkill')) {
    // VC-08/VC-23: say it in plain terms (no "Helper", no "jetsam" up
    // front — that lives in Details); the card's own "Retry smaller" button
    // is the actionable step on LTX (SYS-07, H3-22 above).
    return {
      friendly: T('queue.your_mac_ran_out_of', 'Your Mac ran out of memory.'),
      hint: onH3
        ? T('queue.close_other_apps_chrome_slack', 'Close other apps (Chrome, Slack, iOS Simulator) and retry, or ')
          + T('queue.try_fast_a_shorter_length', 'try Fast, a shorter length, or Draft (all use less memory).')
        : T('queue.retry_smaller_usually_fits_or', 'Retry smaller usually fits — or close memory-heavy apps (Chrome, ')
          + 'Slack, iOS Simulator) and retry as is, or switch Quality to Quick '
          + T('queue.about_half_the_ram', '(about half the RAM).'),
      ...(onH3 ? {} : { smaller: true }),
      details: 'jetsam (the macOS memory killer) ended the render; returncode -9. '
              + T('queue.if_this_keeps_happening_on', 'If this keeps happening on the lightest setting, this Mac may be ')
              + T('queue.too_tight_on_ram_for', 'too tight on RAM for this mode.'),
      docsAnchor: 'memory',
    };
  }
  if (rawLower.includes('sigsegv') || rawLower.includes('sigbus')) {
    return { friendly: T('queue.the_render_crashed', 'The render crashed.'),
             hint: T('queue.press_retry_if_it_keeps_crashing', 'Press Retry. If it keeps crashing, press Report a bug at the top of the window: it sends us what we need.'),
             details: _redactLocalPaths(raw) || raw };
  }
  if (rawLower.includes('sigabrt')) {
    // The watchdog signature (kIOGPUCommandBufferCallbackErrorTimeout) is
    // the specific, common case on M1/M2-class GPUs; anything else that
    // aborts at the C level gets the plain driver advice (H20).
    const isWatchdog = rawLower.includes('gpu watchdog') || rawLower.includes('gpu timeout')
      || rawLower.includes('commandbuffercallbackerrortimeout')
      || rawLower.includes('impacting interactivity')
      || rawLower.includes('commandbuffercallbackerrorimpactinginteractivity');
    if (isWatchdog) {
      return {
        friendly: T('queue.macos_stopped_the_render_this', 'macOS stopped the render — this Mac ran out of GPU time.'),
        hint: (onH3 ? T('queue.try_fast_or_a_shorter', 'Try: Fast or a shorter length') : T('queue.try_quick_or_a_3', 'Try: Quick or a 3 s clip'))
            + T('queue.close_other_apps_using_the', ' · close other apps using the GPU ')
            + T('queue.browser_video_games_another_ai', '(browser video, games, another AI app) · restart the Mac if it ')
            + T('queue.keeps_happening', 'keeps happening.'),
        ...(onH3 ? {} : { smaller: true }),
        details: T('queue.the_macos_gpu_watchdog_killed', 'The macOS GPU watchdog killed a Metal command buffer that ran ')
                + 'too long (kIOGPUCommandBufferCallbackErrorTimeout), seen on '
                + T('queue.m1_m2_class_gpus_retried', 'M1/M2-class GPUs. Phosphene already retried it; if it keeps happening, ')
                + T('queue.update_macos_period', 'update macOS.'),
        docsAnchor: 'gpu-watchdog',
      };
    }
    // H20: no issue-tracker ask (a driver abort is not fixed by a report).
    return { friendly: T('queue.graphics_driver_stopped_render', 'The Mac\'s graphics driver stopped the render. Phosphene already retried it.'),
             hint: T('queue.try_shorter_quit_graphics_apps', 'Try a shorter clip or a smaller size · quit other apps that use graphics ')
                 + T('queue.graphics_apps_update_macos', '(browser video, games, other AI apps) · update macOS.') };
  }
  if (rawLower.includes('helper exited from') || rawLower.includes('helper pipe closed') ||
      rawLower.includes('helper died') || rawLower.includes('helper exited')) {
    return { friendly: T('queue.the_render_stopped_unexpectedly', 'The render stopped unexpectedly.'),
             hint: T('queue.close_other_apps_to_free', 'Close other apps to free memory, then press Retry.'),
             details: _redactLocalPaths(raw) || raw };
  }
  // SYS-31: the generic "training exited with code N" case (no known
  // signature to name a more specific cause for — the watchdog/OOM/canvas
  // cases above it already have their own specific RuntimeError text
  // server-side). Points at the Logs tab and the new troubleshooting
  // section rather than leaving "see Logs for stack trace" to stand alone.
  if (/training (exited|aborted)/i.test(raw)) {
    return {
      friendly: T('queue.training_stopped_before_finishing', 'Training stopped before finishing.'),
      hint: raw.replace(/^training /i, '').replace(/^\w/, c => c.toUpperCase())
          + T('queue.check_the_logs_tab_bottom', ' Check the Logs tab (bottom pane) for the trainer\'s own error.'),
      docsAnchor: 'training-failed',
    };
  }
  // Layer 2. Layer 1 (applyPackIncompleteGate) should have stopped this before
  // the render started; this fires when it could not — a file removed while the
  // job sat in the queue, or a surface that reaches make_job without the form.
  // The RuntimeError text itself is deliberately unchanged upstream: it is what
  // the log carries and what a bug report quotes. This translates it, it does
  // not replace it.
  // 4.17.3 (fleet): a damaged SMALL file beside intact weights — an empty or
  // cut-off config / tokenizer / index — surfaced as engine text that named
  // nothing ("Expecting value: line 1 column 1 (char 0)", "Received 1
  // parameters not in model", "Invalid json header length", "No usable
  // tokenizer beside the text encoder"). One fresh install failed five renders
  // in a row on these before a re-download fixed it. Retry repeats the same
  // failure; Repair re-downloads only the broken files, so that is the action.
  if (/invalid json header length|expecting value: line 1 column 1 \(char 0\)|parameters not in model|no usable tokenizer beside the text encoder|couldn't instantiate the backend tokenizer/i.test(raw)) {
    return {
      friendly: T('queue.a_model_file_on_this', 'A model file on this Mac is damaged.'),
      hint: T('queue.usually_an_interrupted_download_press', 'Usually an interrupted download. Press Repair in the red bar at the ')
          + T('queue.top_of_the_panel_it', 'top of the panel: it re-downloads only the broken files. Retrying as ')
          + T('queue.is_fails_the_same_way', 'is fails the same way.'),
      details: _redactLocalPaths(raw) || raw,
      action: 'models',
    };
  }
  // H12 (fleet, 11 renders on 7 Macs, 4.19.5-5.0.28): the engine could not
  // open a model weight file ("[load_safetensors] Failed to open file
  // <path>") - it was removed, or its folder (often an external drive) was
  // gone. It fell to the bare "Job failed." whose Retry fails the same way.
  if (/failed to open file/i.test(raw) && /load_safetensors|\.safetensors/i.test(raw)) {
    return {
      friendly: T('queue.a_model_file_could_not', 'A model file could not be opened.'),
      hint: T('queue.if_your_models_are_on', 'If your models are on an external drive, reconnect it. Otherwise press ')
          + T('queue.repair_in_models_it_re', 'Repair in Models: it re-downloads only the missing files. Retrying as ')
          + T('queue.is_fails_the_same_way', 'is fails the same way.'),
      details: _redactLocalPaths(raw) || raw,
      action: 'models',
    };
  }
  // Next-release fix (fleet 4.17.x: 11 input_missing failures on 3 installs,
  // each re-tried as is): a picture, audio, video or LoRA file the job points
  // at is gone, or an image mode was sent without one. Retry re-queues the
  // same path and fails the same way, so the card reopens the job instead.
  // Model weights are NOT this branch (they say "model is incomplete" and
  // go to Open Models above).
  if (/no longer on disk|no longer exists|needs a reference image|needs at least 1 reference|\b(lora|audio|image|video|reference|picture)( file)? not found|\b(audio|image|video|reference|picture)( file)? does not exist/i.test(raw)
      && !/model is\s+incomplete|\.safetensors\b.*mlx_models|mlx_models\/(?!loras)/i.test(raw)) {
    return {
      friendly: T('queue.a_file_this_render_needs', 'A file this render needs is missing.'),
      hint: (_redactLocalPaths(raw) || raw) + T('queue.pick_it_again_in_the', ' Pick it again in the form and press Generate ')
          + T('queue.retrying_as_is_fails_the_2', '\u2014 retrying as is fails the same way.'),
      action: 'reopen',
    };
  }
  if (/model is\s+incomplete\. Missing/i.test(raw)) {
    const m = /Missing \d+ file\(s\) in [^:]+:\s*(.+?)\.(?:\s+[A-Z]|$)/.exec(raw);
    const is23 = /\bLTX-?2\.3\b/i.test(raw);
    const is25 = /\bLTX-?2\.5\b/i.test(raw);
    const qm = /\b(Q4|Q8)\s+model is\s+incomplete/i.exec(raw);
    const repairRepo = /text encoder model is\s+incomplete/i.test(raw)
      ? (is23 ? 'gemma' : (is25 ? 'gemma4_25' : ''))
      : (qm ? (is23 ? qm[1].toLowerCase() : (is25 ? qm[1].toLowerCase() + '_25' : '')) : '');
    return {
      friendly: T('queue.stopped_before_rendering_the_model', 'Stopped before rendering — the model weights are incomplete.'),
      hint: (m ? T('queue.missing', 'Missing: ') + m[1].trim() + '. ' : '')
          + (repairRepo
            ? T('queue.repair_model_hint', 'Press Repair model to re-download only those files and verify them by size before your next render.')
            : T('queue.rendering_with_a_file_missing', 'Rendering with a file missing produces garbled "mosaic" video rather ')
              + T('queue.than_an_error_so_phosphene', 'than an error, so Phosphene stops instead.')),
      // SYS-11 / H65: a plain Retry fails the same way — offer one-click
      // Repair for the incomplete pack (re-downloads only missing files).
      action: 'models',
      ...(repairRepo ? { repairRepo } : {}),
    };
  }
  // VC-24: this used to check the lowercased text for the two bare
  // substrings "q8" and "keyframe" — a traceback or file path for ANY
  // error on the High/Extend/Keyframe lanes routinely contains one of
  // them (`ltx-2.5-mlx-q8/…` in a path, `keyframe_pipeline.py` in a
  // stack frame), so an unrelated OOM or shape error on those lanes was
  // reported as "This mode needs the Q8 model" — sending a user who
  // already has Q8 installed to re-download it. Every REAL "needs Q8"
  // refusal (make_job's RenderRefused for Extend / Keyframe / High) says
  // one of two things verbatim, so match those instead of a bare
  // substring: "(the Q8 model)" when the pack isn't downloaded, or
  // "… hardware tier —" when the Mac can't run it at all.
  // 4.17.3: the Lip-sync length cap on a Compact Mac (a2v_length_refusal
  // server-side). It fell through to the generic "Job failed." with a Retry
  // that is refused again, every time. Name it and offer Split instead.
  const a2vCap = /Audio → Video is limited to (\d+) s per clip/i.exec(raw);
  if (a2vCap) {
    const sec = parseInt(a2vCap[1], 10);
    return {
      friendly: T('queue.too_long_for_one_lip', 'Too long for one Lip-sync clip on this Mac.'),
      hint: T('queue.this_mac_renders_lip_sync', 'This Mac renders Lip-sync up to ') + sec + T('queue.s_per_clip_open_it', ' s per clip. Open it in ')
          + T('queue.lip_sync_and_use_split', 'Lip-sync and use Split into ') + sec + T('queue.s_clips_it_renders_the', ' s clips: it renders the whole ')
          + T('queue.song_as_a_sequence_each', 'song as a sequence, each part starting where the last one’s mouth ')
          + T('queue.closed_or_shorten_duration', 'closed. Or shorten Duration.'),
      action: 'split',
      splitSec: sec,
    };
  }
  if (/\(the q8 model\)|hardware tier\s*—/i.test(raw)) {
    return { friendly: T('queue.this_mode_needs_the_q8', 'This mode needs the Q8 model.'), hint: raw };
  }
  // A failed integrity check proves the take is invalid, not why it failed.
  if (/h3 render failed:.*latents became nan\/inf/i.test(raw)) {
    return {
      friendly: T('queue.h3_invalid_take', 'This take broke down partway through.'),
      hint: T('queue.h3_invalid_take_guidance', 'The cause is unknown. Keep the failed take details for Report a bug. Try a new seed. If you added your own styles, try without them; if you changed the steps, try the defaults. Change one setting at a time.'),
      details: _redactLocalPaths(raw) || raw,
      action: 'reopen',
    };
  }
  // H3-22: neither "H3 render timed out — no output for 20 minutes" nor
  // "H3 render exited with code N" matches any branch above (no signal, no
  // "helper exited from"), so both fell to the generic fallback below — the
  // exit-code one WITH its raw metrics_path (an absolute local path, often
  // containing the user's real name on macOS) shown verbatim on screen.
  if (/h3 render (timed out|exited with code)/i.test(raw)) {
    const timedOut = rawLower.includes('timed out');
    const tm = timedOut ? /no output for (\d+) minutes(?: during ([^,]+))?/i.exec(raw) : null;
    const mins = tm ? tm[1] : '20';
    const where = tm && tm[2] ? ` (${tm[2].trim()})` : '';
    return {
      // The card shows two short lines of headline: keep it short, the rest goes in the hint.
      friendly: timedOut
        ? T('queue.hailuo_h3_stalled', 'Hailuo H3 stalled.')
        : T('queue.hailuo_h3_stopped', 'Hailuo H3 stopped.'),
      hint: timedOut
        ? T('queue.h3_stall_unknown_cause', 'No output for {minutes} minutes{where}, so the render was stopped. The cause is unknown. Try again. If it happens again, try a shorter clip or smaller size and use Report a bug.', { minutes: mins, where })
        : T('queue.press_retry_if_it_stops_h3', 'Press Retry. If it stops again, try Fast or a shorter length, or press Report a bug at the top of the window.'),
      details: _redactLocalPaths(raw) || raw,
    };
  }
  // Plain words (17 Nov 2026): the catch-all. A server message that is already
  // a plain sentence (a refusal written for people) stays the main line; raw
  // engine text (exit codes, exceptions, paths, code words) goes under Details.
  const shown = _redactLocalPaths(raw) || raw;
  // A message is plain when a creator could read it: a short sentence with no
  // code words, file paths, exit codes or exception names.
  const looksPlain = (t) => {
    const x = String(t || '').trim();
    if (!x || x.length > 280 || !/[.!?]$/.test(x) || !/\s/.test(x)) return false;
    return !/[_{}<>\[\]\\|`]|\/\w|\w\.(py|js|json|sh|so|dylib|safetensors)\b|traceback|exception|error:|errno|exit(ed)?( with)? code|returncode|status \d|0x[0-9a-f]|\bhelper\b|\bvenv\b|\bpython\b|\bmlx\b|\bmetal\b|\bcuda\b|\bpid\b|\bsig[a-z]+\b/i.test(x);
  };
  if (looksPlain(shown)) {
    return { friendly: T('queue.the_render_stopped', 'The render stopped.'), hint: shown };
  }
  return { friendly: T('queue.the_render_stopped', 'The render stopped.'),
           hint: T('queue.press_retry_if_it_stops', 'Press Retry. If it stops again, press Report a bug at the top of the window so we can see why.'),
           details: shown };
}

// ---- Completion alerts ------------------------------------------------------
// A render is minutes long. When one finishes — or fails — the tab says so
// with a short chime, and the browser says so when the tab is in the
// background and notifications were allowed. Keyed on the history: a job id
// that was not done on the previous poll and is now. The first poll of a
// page load only records what is already done, so opening the panel is never
// a burst of alerts for last night.
let _doneSeen = null;
function notifyJobsDone(s) {
  const hist = Array.isArray(s && s.history) ? s.history : [];
  const now = new Set();
  for (const j of hist) if (j && j.id && (j.status === 'done' || j.status === 'failed')) now.add(j.id);
  if (_doneSeen === null) { _doneSeen = now; return; }
  const cur = (s && s.settings) || (globalThis._settingsCache && _settingsCache.settings) || {};
  const on = cur.notify_done !== false;
  for (const j of hist) {
    if (!j || !j.id || !now.has(j.id) || _doneSeen.has(j.id)) continue;
    // Remember completion across filtered, empty and out-of-order histories.
    _doneSeen.add(j.id);
    if (on) notifyOneJob(j);
    // SYS-35: a finished training run had no bridge back to Video — the
    // only pointer was a link at the bottom of the Train tab (which a
    // user watching the Now card for their training to finish would
    // never be looking at). Announce it right where the completion
    // itself is already detected.
    if (j.status === 'done' && j.params && j.params.mode === 'train'
        && typeof _trainAnnounceReady === 'function') {
      _trainAnnounceReady(j);
    }
  }
}
function notifyOneJob(j) {
  const failed = j.status === 'failed';
  const what = (j.params && j.params.preset_label && !j.params.label ? j.params.preset_label : '') ||
               rowTitle(j, j.params && j.params.prompt, j.params && j.params.label) ||
               (j.params && j.params.mode) || 'a render';
  // The Mac app owns background notifications; do not ring twice.
  if (window.__phosNative) return;
  if (document.hidden) playDoneChime(failed);
  try {
    if (document.hidden && typeof window.Notification !== 'undefined' && window.Notification.permission === 'granted') {
      const n = new window.Notification(failed ? T('queue.phosphene_a_render_failed', 'Phosphene — a render failed') : T('queue.phosphene_render_done', 'Phosphene — render done'),
                                 { body: what, tag: 'phos-' + j.id, silent: true });
      n.onclick = () => { try { window.focus(); n.close(); } catch (e) {} };
    }
  } catch (e) {}
}
// Two short tones from the Web Audio API — no asset, no download, and a
// falling pair for a failure so the ear knows without looking.
let _chimeCtx = null;
function playDoneChime(failed) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!_chimeCtx) _chimeCtx = new AC();
    const ctx = _chimeCtx;
    if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); }
    const t0 = ctx.currentTime + 0.01;
    const notes = failed ? [[440, 0], [330, 0.16]] : [[660, 0], [880, 0.14]];
    for (const [f, dt] of notes) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.12, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.22);
      o.connect(g); g.connect(ctx.destination);
      o.start(t0 + dt); o.stop(t0 + dt + 0.25);
    }
  } catch (e) {}
}

let _pollRequestSerial = 0;
let _pollAppliedSerial = 0;
// L144: /status?delta=1 leaves out every key whose tag we already hold. The
// tags and the answer they describe are kept together (_STATUS_BASE /
// _STATUS_TAGS) and a poll merges against the pair it was ASKED with, so two
// polls in flight at once cannot mix up which copy an omitted key refers to.
let _STATUS_BASE = null;
let _STATUS_TAGS = null;
function statusHaveParam(tags) {
  return Object.keys(tags).map(k => k + ':' + tags[k]).join(',');
}
// An ordinary full answer (older server, or no `_delta`) comes back as is.
// Returns null when a key was left out that we do not hold: ask again in full.
function mergeStatusDelta(base, resp) {
  const d = resp && resp._delta;
  if (!d || !d.h) return resp;
  const out = {};
  for (const k of Object.keys(d.h)) {
    if (k in resp) out[k] = resp[k];
    else if (base && k in base) out[k] = base[k];
    else return null;
  }
  return out;
}
async function poll() {
  const requestSerial = ++_pollRequestSerial;
  // Reflect HDR-vs-character mutual exclusion every poll cycle. character_id
  // gets set from multiple code paths (manual chip click, load-params,
  // localStorage rehydrate, charactersGenerate sub-form, retry); keeping
  // the HDR pill in sync via a single per-poll re-eval is cheaper than
  // tracking down every assignment site.
  if (typeof _applyHdrPillAvailability === 'function') {
    try { _applyHdrPillAvailability(); } catch (_) {}
  }
  let s;
  const reqBase = _STATUS_BASE, reqTags = _STATUS_TAGS;
  const url = '/status?delta=1' + (filterMode === 'hidden' ? '&include_hidden=1' : '')
    + (reqBase && reqTags ? '&have=' + statusHaveParam(reqTags) : '');
  try {
    s = await (await fetch(url)).json();
    // A slow older poll must not restore a completed job or its old preview.
    if (requestSerial < _pollAppliedSerial) return;
    const tags = s && s._delta && s._delta.h;
    s = mergeStatusDelta(reqBase, s);
    if (s === null) { _STATUS_BASE = null; _STATUS_TAGS = null; return; }
    _STATUS_BASE = tags ? s : null;
    _STATUS_TAGS = tags || null;
    _pollAppliedSerial = requestSerial;
    notifyJobsDone(s);
    // Pro came or went since the page was drawn (a late licence answer, a renewed pass): ask once, then the page follows.
    // A member who waits for a new pass is looked at once a minute: the wait can end either way.
    const proAskAfter = typeof s.pro_active !== 'boolean' ? 0 : s.pro_active !== !!document.documentElement.dataset.pro ? 10000 : document.documentElement.dataset.proWait ? 60000 : 0;
    if (proAskAfter && Date.now() - (globalThis._proAskedAt || 0) > proAskAfter && typeof proStatusRefresh === 'function') { globalThis._proAskedAt = Date.now(); proStatusRefresh(); }
    if (typeof starCardPoll === 'function') { try { starCardPoll(s); } catch (_) {} }
    _POLL_FAILS = 0;
    _setOfflineBanner(false);
  } catch (e) {
    if (requestSerial < _pollAppliedSerial) return;
    _POLL_FAILS += 1;
    // Suppress the offline banner while a known long-running endpoint is
    // in flight (e.g. /version/pull which blocks the server for ~30s on
    // git fetch + git pull). Without this suppression the banner flashes
    // "Phosphene offline → reconnected" at the tail of every successful
    // Update click — looks like an error to the user when nothing is
    // actually wrong.
    if (_POLL_FAILS >= 2 && !window._suppressOfflineBanner) _setOfflineBanner(true);
    return;
  }
  LAST_STATUS = s;
  // Install source resolved after first paint: Get Pro links pick it up (boot.js siteLink).
  if (s && s.install && typeof BOOT !== 'undefined') BOOT.install = s.install;
  // PUBLISHED HERE, AT THE TOP, and that position is the fix for R2-B1.
  // It used to be assigned ~230 lines further down — AFTER the block that
  // repaints the tier strips. So the one repaint that fires (the first poll,
  // when the pack signature changes from undefined) read `{}` and re-rendered
  // the chips from a status that had not arrived yet; every later poll saw an
  // unchanged signature and never repainted again. The High chip was born an
  // install offer on a fully-equipped machine and stayed one until the user
  // happened to click another quality chip.
  //
  // Anything derived from /status has to be able to see /status.
  window.__phosLastStatus = s;

  // Corrupt/partial-weight banner (mosaic self-heal).
  try { renderIntegrityBanner(mergeIntegrity(s.model_integrity, s.deep_verify)); } catch (_) {}
  try { renderEngineEnvBanner(s.engine_env); } catch (_) {}
  try { noteH3EnvRepair(s.h3_env); } catch (_) {}
  try { noteH3SourceRetire(s.h3); renderH3SourceRow(); } catch (_) {}
  try { renderDeepVerifyStatus(s.deep_verify); } catch (_) {}

  // Memory
  const m = s.memory;
  const memPill = document.getElementById('memPill');
  memPill.innerHTML = `<span class="dot"></span>${fmtMem(m)}`;
  memPill.title = fmtMemTitle(m);
  // SYS-19: this used to color by pressure_pct (active+wired+compressed /
  // total) — a USED ratio. macOS routinely sits at 75-90% "used" by that
  // measure while completely idle (it fills RAM with reclaimable cache on
  // purpose), so on an 8-16 GB Mac the chip read amber/red almost all day,
  // including during every healthy render. Colors by pressure_level now
  // (kern.memorystatus_vm_pressure_level — the same signal macOS itself
  // uses to decide whether to reclaim/compress/jetsam-kill: 1 normal, 2
  // warning, 3 critical), and a render in progress downgrades a mere
  // "warning" to the good color — elevated pressure while actively
  // rendering is the expected state, not a problem; level 3 (critical,
  // real jetsam risk) still shows regardless, render or not.
  const rendering = !!(s.running && s.current);
  const lvl = Number(m.pressure_level || 1);
  let memCls = 'pill-good';
  if (lvl >= 3) memCls = 'pill-danger';
  else if (lvl === 2 && !rendering) memCls = 'pill-warn';
  memPill.className = 'pill ' + memCls;
  // The chip DERIVES from the pills, so it must refresh after the colour
  // classes land — calling it before memCls kept the chip one poll stale.
  try { updateHealthChip(); } catch (e) {}

  // Comfy (hidden when not running). Drives three things in lockstep —
  // the status pill, the global Stop Comfy button, and the per-render
  // "Stop ComfyUI before render" checkbox in the form. The checkbox row
  // stays hidden when Comfy isn't running so users who don't have Comfy
  // installed never see a cryptic toggle.
  const cp = document.getElementById('comfyPill');
  const stopBtn = document.getElementById('stopComfyBtn');
  const comfyRow = document.getElementById('comfyKillRow');
  const comfyToggle = document.getElementById('stop_comfy');
  if (s.comfy_pids.length) {
    cp.innerHTML = `<span class="dot"></span>Comfy ${s.comfy_pids.join(', ')}`;
    cp.className = 'pill pill-warn'; cp.style.display = '';
    stopBtn.style.display = '';
    if (comfyRow) comfyRow.style.display = '';
  } else {
    cp.style.display = 'none';
    stopBtn.style.display = 'none';
    if (comfyRow) comfyRow.style.display = 'none';
    // When Comfy isn't running, also force the form value off so the
    // submission doesn't carry a meaningless `stop_comfy=on` server-side.
    if (comfyToggle) comfyToggle.checked = false;
  }

  // Engine (the "helper" subprocess — mlx_warm_helper.py — from a
  // creator's chair this row just answers "can I render right now").
  // SYS-19: was "helper warm"/"helper idle" -- internal-process language,
  // and "idle" reads as a problem when it's actually the normal
  // after-timeout state.
  const hp = document.getElementById('helperPill');
  if (s.helper && s.helper.alive) {
    hp.innerHTML = `<span class="dot"></span>${T('queue.ready_pill', 'ready')}`;
    hp.className = 'pill pill-good';
    hp.title = T('queue.ready_to_render', 'Ready to render.');
  } else {
    // Helper auto-respawns on the next job (see WarmHelper._ensure). "Cold"
    // is normal after the idle timeout, not an error — first job after a
    // cold start eats a ~30s pipeline-load cost.
    hp.innerHTML = `<span class="dot"></span>${T('queue.resting_pill', 'resting')}`;
    hp.className = 'pill';
    hp.title = T('queue.phosphene_freed_up_memory_idle', 'Phosphene freed up memory while it sat idle. Your next render takes about 30 seconds longer to start.');
  }

  // Tier pill — what this Mac's RAM tier allows. Click to open the
  // explanation modal. Color is informational, not warning: the tier is
  // what it is, not "wrong".
  const tp = document.getElementById('tierPill');
  if (s.tier) {
    const t = s.tier;
    const cls = t.key === 'base' ? 'pill-warn'
              : (t.key === 'pro' ? 'pill-good' : '');
    // Show the friendly label ("Compact" / "Comfortable" / "Roomy" /
    // "Studio") not the internal key. Click opens the explanation modal.
    tp.innerHTML = `<span class="dot"></span>${escapeHtml(t.label || t.key)}`;
    tp.className = 'pill ' + cls;
    tp.title = `${t.label} (${t.ram_label}) · ${t.tagline} · click for details`;
    // Apply tier-driven enabled/disabled state to mode + quality pills.
    // Done here in poll() so a tier override (env var) flips state on
    // panel restart without needing to also change a separate setMode call.
    applyTierGates(t);
  }

  // Models pill — roll-up status: base ready / Q8 ready, plus active download.
  // Renders as one of:
  //   "models ↓ Q4 12%"        while a download streams (live progress, last hf line)
  //   "models ✓"               everything relevant is on disk
  //   "models ✓ (1 optional not installed)"   base + Q8 core ready, an extra isn't
  //   "models 0/3"             base incomplete → bad color, still a raw count
  const mp = document.getElementById('modelsPill');
  const dl = s.download && s.download.active ? s.download : null;
  if (dl) {
    const elapsed = Math.max(0, Math.round(s.server_now - (dl.started_ts || s.server_now)));
    mp.innerHTML = dl.background
      ? `<span class="dot"></span>↓ models · ${escapeHtml(String(dl.key))}`
      : `<span class="dot"></span>↓ ${dl.key} · ${elapsed}s`;
    mp.className = 'pill pill-running';
    mp.title = (dl.background ? T('queue.requested_model_download', 'Requested model download: {v}', {v: dl.name || dl.repo_id})
                              : `Downloading ${dl.repo_id}`) + ` · ${dl.last_line || 'starting…'}`;
  } else {
    // Per-repo ready/total counts, scoped server-side (VC-32) to repos that
    // are actually relevant to THIS generation — never another generation's
    // base pack, so a complete 2.5 install can't read "models 4/12" just
    // because 2.3's own trio and four IC-LoRA extras sit in the same
    // manifest. base_available is a roll-up bool that honors the HF-id
    // env-var short-circuit; we use it for the color hint, not the count.
    const baseOk = s.base_available;
    const q8Ok = s.q8_available;
    const ready = s.repos_ready ?? 0;
    const total = s.repos_total ?? 0;
    // SYS-19 / VC-32: "models 3/12" read as "25% ready" even on a
    // perfectly healthy install — the denominator counts every OPTIONAL
    // add-on too. Plain outcome instead; the fraction survives in the
    // tooltip for anyone who wants it.
    // (VC-32's phrasing: the raw fraction survives only in the one case it
    // is the right shape — the base itself is incomplete.)
    const missingOptional = Math.max(0, total - ready);
    mp.innerHTML = (baseOk && missingOptional === 0)
      ? `<span class="dot"></span>${T('queue.models', 'models ✓')}`
      : baseOk
      ? `<span class="dot"></span>models ✓ (${missingOptional} optional not installed)`
      : s.base_absent
      ? `<span class="dot"></span>${T('queue.models_manage', 'Models')}`
      : `<span class="dot"></span>models ${ready}/${total}`;
    // No video model at all is a choice (the first-run chooser, a removal),
    // not a fault: the pill stays calm and opens Manage models. A partly
    // downloaded one keeps the warning and the raw count.
    mp.className = 'pill ' + (!baseOk ? (s.base_absent ? '' : 'pill-warn') : (q8Ok ? 'pill-good' : ''));
    mp.title = !baseOk
      ? s.base_absent
        ? T('queue.video_model_not_downloaded', 'The video model is not downloaded. Click to manage models.')
        : T('queue.base_models_incomplete_on_disk', 'Base models incomplete ({ready}/{total} on disk) — click to download', {ready, total})
      : (q8Ok ? T('queue.all_models_on_disk', 'All models on disk') : T('queue.q8_not_installed_optional_needed', 'Q8 not installed (optional — needed for High quality + FFLF)'));
  }
  // The Models page polls its own rows while it is open (webapp/js/models.js).
  // Inline models card — top-of-form, big, can't miss it. State logic
  // lives in updateModelsCard so we don't bloat poll() further.
  updateModelsCard(s);
  // Hailuo H3 install state — refreshes the engine pill in place when the
  // pack lands (or disappears), same live-unlock contract Q8 already has.
  if (typeof updateH3Availability === 'function') updateH3Availability(s);
  updateMusicAvailability(s);
  if (typeof speechStatusUpdate === 'function') speechStatusUpdate(s);
  // The pack-incomplete gate, BEFORE the render rather than 30 s into it.
  if (typeof applyPackIncompleteGate === 'function') {
    try { applyPackIncompleteGate(s); } catch (e) {}
  }
  // SYS-03: also re-checked every poll (not just on tab-open) so a Train
  // tab opened before the first /status response resolves still gates
  // itself the moment RAM data arrives, and so the gate applies even if
  // trainInit() hasn't run yet in this session.
  if (typeof trainApplyRamGate === 'function') {
    try { trainApplyRamGate(); } catch (e) {}
  }
  if (typeof applyFirstRunCard === 'function') {
    try { applyFirstRunCard(s); } catch (e) {}
  }

  // Queue pill + tab badge. Animate the bottom-pane Queue badge with
  // a brief scale-up "pop" when the count goes up — draws the eye to
  // the badge so the user notices that a new job got queued without
  // having to watch the strip. CSS .badge.bump handles the keyframes;
  // we just toggle the class for ~280 ms.
  const qp = document.getElementById('queuePill');
  qp.innerHTML = `<span class="dot"></span>queue ${s.queue.length}${s.paused ? T('queue.paused_2', ' · paused') : ''}`;
  qp.className = 'pill ' + (s.paused ? 'pill-warn' : (s.queue.length ? 'pill-running' : ''));
  const qb = document.getElementById('queueBadge');
  const prevQueueLen = window._lastQueueLen ?? 0;
  if (s.queue.length) {
    // VC-26: "a queue total in the tab badge ('10 · 27 min')". s.eta_sec is
    // the server's own sum of each row's priced/averaged ETA — never
    // recomputed client-side, so this can't drift from the per-row numbers.
    const etaTxt = fmtEtaCompact(s.eta_sec);
    qb.textContent = etaTxt ? `${s.queue.length} · ${etaTxt.replace('~', '')}` : String(s.queue.length);
    qb.title = etaTxt ? `${s.queue.length} queued, about ${etaTxt} total` : `${s.queue.length} queued`;
    qb.style.display = '';
    if (s.queue.length > prevQueueLen) {
      qb.classList.remove('bump');
      // Re-trigger the CSS animation by toggling the class after a
      // reflow. Without the rAF the second add doesn't re-fire.
      requestAnimationFrame(() => {
        qb.classList.add('bump');
        setTimeout(() => qb.classList.remove('bump'), 320);
      });
    }
  } else {
    qb.style.display = 'none';
  }
  window._lastQueueLen = s.queue.length;

  // SYS-10d / SYS-37: Stop was red and clickable at all times, including
  // while nothing was running or queued — clicking it then was a silent
  // no-op (`/stop` with nothing to stop). Disable every Stop button (six
  // copies, one per tab) whenever there is nothing for it to do.
  // Integration note: VC-05 (safety) disables Stop on the same poll via
  // [data-role="stop-btn"]; both classes sit on the same six buttons, so the
  // rule lives here once. requestStop() needs a CURRENT job — a queue that is
  // only waiting (paused, or between jobs) has nothing for Stop to stop;
  // Clear queue is its control.
  const stopActive = !!(s.running && s.current);
  document.querySelectorAll('.js-stop-btn').forEach(btn => {
    btn.disabled = !stopActive;
    btn.title = stopActive
      ? (s.queue.length ? T('queue.stop_the_current_render_more', 'Stop the current render ({queue} more queued)', {queue: s.queue.length}) : T('queue.stop_the_current_render', 'Stop the current render'))
      : T('queue.nothing_is_rendering', 'Nothing is rendering');
  });

  // Job pill
  const jp = document.getElementById('jobPill');
  if (s.running && s.current) {
    const elapsed = Math.max(0, Math.round(s.server_now - s.current.started_ts));
    const _cp = s.current.params || {};
    const _cpName = _cp.label || ((_cp.take && _cp.take.seconds) ? `One Shot · ${_cp.take.seconds} s` : _cp.mode);
    jp.innerHTML = `<span class="dot"></span>${_cpName} · ${elapsed}s`;
    jp.className = 'pill pill-running';
  } else {
    jp.innerHTML = `<span class="dot"></span>idle`;
    jp.className = 'pill';
  }

  document.getElementById('pauseBtn').textContent = s.paused ? T('queue.resume_queue', 'Resume queue') : T('queue.pause_queue', 'Pause queue');
  _syncDestructiveQueueButtons(s);
  _syncHiddenFilterToggle(s);

  // SYS-32: show the breaker's reason (if any) right above Generate. A
  // manual Pause has no "cause" (paused_reason is null then) and gets no
  // notice — only the breaker's automatic pause does.
  const breakerNotice = document.getElementById('breakerNotice');
  if (breakerNotice) {
    if (s.paused && s.paused_reason) {
      // The server's sentence is whole and plain (plain_pause_reason): it
      // names the way out and never carries the engine's raw error.
      document.getElementById('breakerNoticeText').textContent = String(s.paused_reason);
      breakerNotice.hidden = false;
    } else {
      breakerNotice.hidden = true;
    }
  }

  // Saved files folder: its drive unplugged. Renders carry on and stay on
  // this Mac; say so once as a toast and keep a quiet line above Generate.
  const ofNotice = document.getElementById('outputsFolderNotice');
  const of = s.outputs_folder;
  if (ofNotice && of !== undefined) {
    const offline = !!(of && of.path && of.reachable === false);
    if (offline) {
      const line = T('queue.outputs_folder_offline', 'Your saved files folder ({folder}) is not connected. New videos and pictures stay on this Mac and are copied there when it is back.', {folder: of.label || of.path});
      document.getElementById('outputsFolderNoticeText').textContent = line;
      if (ofNotice.hidden) phosToast(line, {kind: 'warning', duration: 8000});
    }
    ofNotice.hidden = !offline;
  }

  // Q8 / High enable.
  //
  // This block used to WRITE the chip's subtitle as well — "Q8 Pro · 7 min",
  // "Install Q8 (37 GB)" — one of two hand-rolled updaters printing numbers
  // that no measurement on 2.5 supports (the 2.5 Q8 pack is 30.02 GB and the
  // High add-on is a separate 29.50 GB). The tier table fills every chip's
  // third slot now, the way H3's already did, so what is left here is the
  // STATE: is the pack on disk, and is the chip therefore an install CTA.
  // PACK PRESENCE, as distinct from cap-tier. `data-cap-tier` answers "what can
  // this Mac's RAM serve"; this answers "are the weights on disk". On 2.5 those
  // two diverge for the first time — a 64 GB Mac holding only q4_25 resolves
  // cap_tier=q8 — so every surface that used to key off cap-tier to mean "no
  // Q8" has to read this instead. Both must be able to be true.
  // Reads q8_PACK_available, NOT q8_available: characters render on q8 +
  // distilled and do not touch the HQ add-on, so a user with the full 30 GB
  // pack and no add-on must not be told to install the pack they already have.
  const q8PackOk = (s.q8_pack_available !== undefined) ? s.q8_pack_available : s.q8_available;
  document.body.dataset.q8Pack = q8PackOk ? 'ready' : 'missing';
  // The High chip's install state is rendered by renderTierAxes now
  // (ltxCellNeedsInstall / ltxCellInstallLabel), so the chip's third slot
  // names the download instead of an ETA the user cannot have yet, and a click
  // opens the Models modal instead of selecting a tier that cannot render.
  //
  // THE SILENT BOUNCE IS GONE. This block used to `setQuality('standard')`
  // whenever Q8 was absent and High was selected — so clicking High moved the
  // form, by itself, to a BIGGER and SLOWER canvas the user never asked for,
  // one and a half seconds after showing them the explanation. The pre-render
  // gate (applyPackIncompleteGate) already disables Generate and names the
  // missing file; the user keeps the tier they chose and is told why it cannot
  // run, which is the honest version of the same information.
  //
  // Repaint so the chips follow pack state as a download lands or a file goes
  // missing, without a reload.
  const packSig = `${s.q8_available}|${q8PackOk}|${(s.q8_missing || []).length}|${(s.hq_addon_missing || []).length}`;
  if (window._lastPackSig !== packSig) {
    window._lastPackSig = packSig;
    if (typeof renderTierAxes === 'function' && document.body.dataset.engine !== 'h3') {
      try { renderTierAxes('ltx'); } catch (e) {}
    }
    try { renderCharacterStrip(); } catch (e) {}
    try { charactersRenderChips(); } catch (e) {}
  }

  // Balanced subtitle: on the "standard" (48–79 GB) tier with Q8 installed,
  // the Balanced chip auto-routes to Q8 Fast (safe_a config) — but ONLY for
  // mode ∈ {t2v, a2v} and frames ≤ 121, which is what the 64 GB memory
  // budget actually fits. Other combos fall back to Q4 Balanced. The
  // subtitle reflects the user's current selection so they see what they
  // will actually get when they hit Generate. Re-evaluated on every poll
  // and on mode/frames change (see the listener wired at DOMContentLoaded
  // below this function).
  // Keyframe (FFLF) and Extend both require Q8 — server enforces it (see
  // run_job_inner). The UI was previously silently downgrading the user to
  // Standard when they picked keyframe with Q8 missing, then the server
  // would 500 on submit. Disable Generate + show a clear reason while in
  // that state. Y1.036 added Extend to the same gate after the Y1.024
  // download trim exposed that Extend is structurally Q8-class.
  const genBtn = document.getElementById('genBtn');
  // H3 renders Keyframes and Extend on its own engine — no LTX Q8 needed.
  const q8GatedMode = (currentMode === 'keyframe' || currentMode === 'extend')
    && document.body.dataset.engine !== 'h3';
  if (currentMode === 'ingredients' && !ingredientsServed()) {
    // Belt to setMode's braces. setMode should make this unreachable, but
    // this is the state the button is in if anything ever gets there again
    // — and "Generate is lit, click it, get an error" is exactly the
    // experience being removed.
    genBtn.disabled = true;
    genBtn.title = T('queue.ingredients_needs_the_ltx_2', 'Ingredients needs the LTX-2.3 generation — its reference ')
                 + T('queue.adapter_has_no_2_5', 'adapter has no 2.5 release. Use Image mode with Inspire, ')
                 + T('queue.or_install_the_2_3', 'or install the 2.3 pack from the Train tab.');
    genBtn.textContent = T('queue.generate_needs_ltx_2_3', 'Generate · needs LTX-2.3');
  } else if (genBtn.disabled
             && genBtn.textContent.startsWith('Generate · needs LTX-2.3')) {
    genBtn.disabled = false;
    genBtn.title = '';
    genBtn.textContent = T('queue.generate', 'Generate');
  } else if (q8GatedMode && !s.q8_available) {
    genBtn.disabled = true;
    const modeName = currentMode === 'keyframe' ? T('queue.keyframe_fflf', 'Keyframe (FFLF)') : T('queue.extend', 'Extend');
    const left = (s.q8_missing || []).length;
    genBtn.title = left > 0 && left < 6
      ? `${modeName} needs Q8 — ${left} file(s) still downloading.`
      : (() => {
          // Registry-driven: the pack this generation actually needs, at the
          // size the registry actually records. "37 GB" was 2.3's number.
          const P = ((BOOT.ltx || {}).packs) || {};
          const w = P.q8;
          return w ? `${modeName} needs ${w.name} (~${w.size}) — install it from Settings → Models.`
                   : `${modeName} needs the Q8 weights — install them from Settings → Models.`;
        })();
    genBtn.textContent = T('queue.generate_q8_required', 'Generate · Q8 required');
  } else if (genBtn.disabled && genBtn.textContent.startsWith('Generate · Q8')) {
    // Restore — only do so if WE were the ones who disabled it, otherwise
    // some future code path that disables Generate for a different reason
    // would get clobbered here.
    genBtn.disabled = false;
    genBtn.title = '';
    genBtn.textContent = T('queue.generate', 'Generate');
  }

  h3RefsPromptUpdate();

  // Now card
  // Y1.039 — bar + meta line driven by server-computed progress (phase-aware,
  // config-bucketed ETA, denoise per-step extrapolation). Falls back to the
  // old elapsed/global-avg behavior if the server didn't ship a progress
  // block (e.g. mid-deploy where the server is older than the JS).
  const nowCard = document.getElementById('nowCard');
  const fill = document.getElementById('progressFill');
  // Normalize once per /status response. The compact Now card and the main
  // stage are two views over this object, not two readers inventing their own
  // schema/rules (and emphatically not two polling loops).
  let livePreviewData = null;
  // The Now-card Stop button is gone — both the video form's Stop and
  // the Image Studio's Stop now live in the form-pane and stay
  // visible across mode switches, so a Now-card duplicate is no
  // longer needed.
  if (s.running && s.current) {
    nowCard.classList.remove('idle', 'failed', 'waiting');
    const prog = s.current.progress || null;
    const elapsedFallback = Math.max(0, s.server_now - s.current.started_ts);
    let pct, elapsed, phaseLabel, timing;
    if (prog) {
      pct = Math.min(99, Math.max(0, prog.pct ?? 0));
      elapsed = prog.elapsed_sec ?? elapsedFallback;
      phaseLabel = s.current.memory_wait && !document.getElementById('memoryNow')?.hidden ? '' : prog.phase_label || 'Working';
      if (prog.remaining_sec != null && prog.remaining_sec > 0) {
        timing = `<strong>${fmtMin(elapsed)}</strong> in · ~${fmtMin(prog.remaining_sec)} left`;
      } else if (prog.eta_sec) {
        timing = `<strong>${fmtMin(elapsed)}</strong> / ~${fmtMin(prog.eta_sec)}`;
      } else {
        timing = `<strong>${fmtMin(elapsed)}</strong> elapsed`;
      }
    } else {
      // Legacy fallback path
      const avg = s.avg_elapsed_sec || 420;
      pct = Math.min(99, Math.round(elapsedFallback / avg * 100));
      elapsed = elapsedFallback;
      phaseLabel = '';
      timing = `<strong>${fmtMin(elapsed)}</strong> elapsed${avg ? ' / ~'+fmtMin(avg)+' avg' : ''}`;
    }
    fill.style.width = pct + '%';
    nowCard.querySelector('.ttl').textContent = rowTitle(s.current, s.current.params.prompt, s.current.params.label);
    // Image jobs don't have width/height/frames; show n × aspect instead.
    // Falls through to the video shape when those fields ARE present.
    //
    // TRAINING has no frames either, and printed the literal string
    // "undefinedf" for the whole run — reported in #61 as
    // `train · 512×512 · undefinedf · 5m 39s`. A training job's shape is its
    // canvas; the step count is already carried by phaseLabel underneath.
    // Anything else missing frames drops the token rather than inventing one.
    const cur = s.current.params;
    const shape = [cur.width && cur.height ? `${cur.width}×${cur.height}` : null,
                   (cur.frames != null && cur.frames !== '') ? `${cur.frames}f` : null]
                  .filter(Boolean).join(' · ');
    // H3-04: Fast/Best used to be invisible the moment Generate was
    // pressed — the Now card showed mode/shape/time only. prog.h3_speed is
    // the server's own record of what this render is ACTUALLY running
    // (set from the render loop itself, not guessed from a form field that
    // could be stale); h3JobShapeLabel/h3JobSpeedLabel fall back to the
    // submitted params when prog hasn't reported yet (the load phase's
    // very first tick).
    const isH3 = cur.engine === 'h3';
    const h3Speed = isH3
      ? ((prog && prog.h3_speed) ? (prog.h3_speed === 'fast' ? T('queue.fast', 'Fast')
                                    : prog.h3_speed === 'flex' ? T('queue.pika_h3_flex', 'Pika H3 Flex') : T('queue.best', 'Best'))
                                  : (typeof h3JobSpeedLabel === 'function' ? h3JobSpeedLabel(cur) : ''))
      : '';
    const h3Shape = isH3 && typeof h3JobShapeLabel === 'function' ? h3JobShapeLabel(cur) : '';
    const baseMeta = (cur.mode === 'image')
      ? `image · ${cur.aspect || '?'} · n=${cur.n || '?'} · ${cur.engine_override || 'auto'} · ${timing}`
      : isH3
        ? [h3Shape, h3Speed, timing].filter(Boolean).join(' · ')
        : [voicesJobLabel(cur.mode) || cur.mode, shape, timing].filter(Boolean).join(' · ');
    // The pace warning (server-computed: measured per-step vs. this
    // shape's own model, H3-04) rides under phaseLabel the same way a
    // phase note already does, so it never competes with the timing line
    // for space and never needs its own layout slot.
    const paceNote = (prog && prog.h3_pace_warning) || '';
    // VC-02(c): a clamp is a fact about the render that just started, not a
    // detail that only shows up in the log. generation_clamp_notes carries
    // it on the job's own params — surface it here so a smaller-than-picked
    // canvas is said WHILE it's rendering, not discovered after the wait.
    const clampNotes = Array.isArray(cur.generation_clamp_notes) ? cur.generation_clamp_notes : [];
    // What the clips behind this one wait for (an H3 engine update), or that
    // this clip is paying for an engine restart: said here, not only in Logs.
    const waitNote = nowWaitNote(s);
    const underline = [
      phaseLabel ? `<span style="color:var(--muted)">${escapeHtml(phaseLabel)}</span>` : '',
      waitNote ? `<span class="now-wait-note">${escapeHtml(waitNote.text)}</span>` : '',
      paceNote ? `<span style="color:var(--danger, #f85149)">${escapeHtml(paceNote)}</span>` : '',
      clampNotes.length
        ? `<span class="now-clamp-note" title="${escapeHtml(clampNotes.join('; '))}">⚠ ${escapeHtml(clampNotes[0])}</span>`
        : '',
    ].filter(Boolean).join('<br>');
    const proNow = (cur.pro_speedup !== false && cur.pro_profile && !String(cur.pro_profile).includes('_') && String(cur.pro_profile).toLowerCase() !== 'revoice' && String(cur.pro_profile).toLowerCase() !== 'none') ? `<span class="pro-chip" title="This render runs the ${escapeHtml(String(cur.pro_profile))} Pro speed profile">Pro speed · ${escapeHtml(String(cur.pro_profile))}</span>` : '';
    nowCard.querySelector('.meta').innerHTML = (underline
      ? `${baseMeta}<br>${underline}`
      : baseMeta) + (proNow ? ` ${proNow}` : '');
    livePreviewData = normalizeLivePreview(s, prog);
    renderNowPreview(s, prog, livePreviewData);
  } else {
    renderNowPreview(s, null, null);
    // Idle state. If the LAST history entry was a failure (helper crash,
    // OOM, etc.) surface it loud-and-clear here — otherwise users like
    // cocktailpeanut just see "Idle" and assume "the panel did nothing."
    // We hold the failure visible until the user starts a new job.
    fill.style.width = '0%';
    const last = (s.history || [])[0];
    // Mr Bizarro flagged that a stuck "Job failed" card with no close button
    // is disruptive — once a render fails, the surface holds the message
    // visible until the next job runs, with no way to acknowledge it.
    // _dismissedFailureId remembers which job id the user chose to
    // dismiss so we don't keep nagging. Clears on next job (id changes).
    const showFailure = last && last.status === 'failed' && !s.queue.length
                        && last.id !== window._dismissedFailureId;
    const actionsEl = document.getElementById('nowCardActions');
    if (showFailure) {
      nowCard.classList.remove('idle');
      nowCard.classList.add('failed');
      nowCard.classList.remove('waiting');
      // Translate cryptic engine errors into actionable user guidance.
      // "helper died mid-job (no event)" is the SIGKILL-by-jetsam
      // signature on memory-pressured Macs — the helper subprocess gets
      // killed by the OS for using too much RAM and we never get an
      // event back. Tell the user how to recover instead of leaving them
      // with the engine wording.
      const { friendly, hint, smaller, details, action, docsAnchor, splitSec } = friendlyJobError(last.error || 'unknown error',
        last.params && last.params.engine, last.h3_refs_refusal);
      nowCard.querySelector('.ttl').innerHTML =
        `<span style="color: var(--danger, #f85149)"><svg class="ph" aria-hidden="true" style="margin-right:4px;vertical-align:-2px"><use href="#ph-warning-fill"/></svg>${escapeHtml(friendly)}</span>`;
      // SYS-07: `details` (crashlog / bug-report ask) goes behind a <details>
      // disclosure instead of inline, so the actionable "Try:" hint isn't
      // buried under a paragraph most people can't act on. Same pattern as
      // the H3 install card's own "Details for troubleshooting" (queue.js
      // _h3InstallCardContent). `details` is a fixed string we compose
      // ourselves (never user/engine-supplied), so it's safe unescaped.
      nowCard.querySelector('.meta').innerHTML =
        `<span style="color: var(--muted)">${escapeHtml(rowTitle(last, last.params.prompt, last.params.label))}</span>` +
        ` <span style="color: var(--muted)">· ${escapeHtml(voicesJobLabel(last.params.mode) || last.params.mode)}${last.params.width && last.params.height ? ` · ${last.params.width}×${last.params.height}` : ''}</span>` +
        `<br><span style="color: var(--text)">${escapeHtml(hint)}</span>` +
        // SYS-33: errors rarely linked to Docs even where a section already
        // existed. docsAnchor names one of troubleshooting.md's own anchors.
        (details ? `<details class="h3-diag"><summary>${T('queue.details_for_troubleshooting', 'Details for troubleshooting')}</summary><p>${escapeHtml(details)}` +
          (docsAnchor ? ` <a href="#" onclick="openDocs('troubleshooting','${docsAnchor}');return false;">${T('queue.learn_more', 'Learn more →')}</a>` : '') +
          `</p></details>` : '');
      // Action row: Retry (re-submit same params via /queue/retry), plus
      // Retry smaller for failure classes a same-size retry can't fix
      // (SYS-07: GPU watchdog timeout, OOM jetsam) + Dismiss. All three
      // live in a stable sibling element of .ttl so the click handlers
      // survive every poll-driven rewrite. A single delegated listener on
      // document (installed once at boot) catches the clicks via
      // data-action so we never lose them to an inline-handler race.
      if (actionsEl) {
        actionsEl.dataset.jobId = String(last.id);
        // SYS-07 x VC-08: the one-click action on an OOM / GPU-watchdog card
        // used to be "Retry" of the exact same size and length — the one
        // guaranteed to fail again after another 10+ minutes. friendlyJobError
        // flags `smaller` for those classes (LTX only — H3-22); the card then
        // offers BOTH: "Retry smaller" first (server-side: one quality rung
        // down, a grid-snapped 0.75x canvas and about half the length — the
        // canvas is what actually frees memory, a quality step alone keeps
        // the stored width/height) and "Retry as is" for the user who wants
        // to try unchanged (a closed Chrome tab, a swap install).
        actionsEl.innerHTML = nowCardFailureActions(last, { action, smaller, splitSec });
      }
    } else if (last && last.status === 'stopped' && !s.queue.length
               && last.id !== window._dismissedFailureId) {
      // STOPPED EARLY — a sibling of the failed card, muted rather than red.
      // The user looked at the preview, saw the wrong shot and stopped it;
      // calling that an error would be the panel second-guessing a decision it
      // exists to enable.
      nowCard.classList.remove('idle', 'failed');
      nowCard.classList.add('stopped');
      nowCard.classList.remove('waiting');
      nowCard.querySelector('.ttl').textContent = T('queue.stopped_early', 'Stopped early');
      nowCard.querySelector('.meta').innerHTML =
        `<span style="color: var(--muted)">${escapeHtml(rowTitle(last, last.params.prompt, last.params.label))}</span>` +
        `<br><span style="color: var(--text)">${T('queue.nothing_was_saved', 'Nothing was saved.')}</span>`;
      if (actionsEl) {
        actionsEl.dataset.jobId = String(last.id);
        actionsEl.innerHTML =
          `<button type="button" class="now-card-retry" data-action="retry" ` +
          `title="Run this again with the same params">` +
          `<svg class="ph" aria-hidden="true"><use href="#ph-arrow-clockwise"/></svg>` +
          `<span>${T('queue.try_again', 'Try again')}</span></button>` +
          `<button type="button" class="now-card-dismiss" data-action="dismiss" ` +
          `title="Dismiss" aria-label="Dismiss"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>`;
      }
    } else {
      nowCard.classList.add('idle');
      nowCard.classList.remove('failed', 'stopped');
      const waitNote = nowWaitNote(s);
      nowCard.classList.toggle('waiting', !!waitNote && waitNote.kind !== 'paused');
      nowCard.querySelector('.ttl').textContent = waitNote ? waitNote.title : T('queue.idle', 'Idle');
      nowCard.querySelector('.meta').textContent = waitNote
        ? waitNote.text : (last && last.image_partial
          ? T('queue.pictures_partial_help', 'Some pictures finished. They are saved in the gallery. Try again with one picture at a time.')
          : T('queue.no_jobs_queued_generate_something', 'No jobs queued. Generate something on the left.'));
      // #80: a paused worker used to say "waits for resume" and offer no way
      // to resume from where the user was looking; the only control was the
      // Pause/Resume chip above the queue list, and a restart persisted the
      // pause. The card now carries the button itself.
      if (actionsEl) {
        actionsEl.dataset.jobId = '';
        actionsEl.innerHTML = s.paused
          ? `<button type="button" class="now-card-retry" data-action="resume" title="${TA('queue.resume_the_queue', 'Resume the queue')}">` +
            `<svg class="ph" aria-hidden="true"><use href="#ph-play-fill"/></svg><span>${T('queue.resume_queue', 'Resume queue')}</span></button>`
          : '';
      }
    }
  }

  if (typeof studioProgress === 'function') studioProgress(s);

  // Y2.001 — bottom-pane live dot mirrors worker state. Tooltip sets
  // a one-line status for accessibility / hover. The dot animates
  // when running, switches red on the failed state.
  const liveDot = document.getElementById('bpLiveDot');
  if (liveDot) {
    liveDot.classList.remove('live', 'failed');
    if (s.running && s.current) {
      liveDot.classList.add('live');
      liveDot.title = T('queue.rendering', 'Rendering');
    } else {
      const last = (s.history || [])[0];
      const showFailure = last && last.status === 'failed' && !s.queue.length;
      if (showFailure) { liveDot.classList.add('failed'); liveDot.title = T('queue.last_job_failed', 'Last job failed'); }
      else if (s.paused) liveDot.title = T('queue.paused', 'Paused');
      else if (s.queue.length) liveDot.title = `${s.queue.length} queued`;
      else liveDot.title = T('queue.idle', 'Idle');
    }
  }

  // (The in-player progress overlay used to be wired here; it was
  // removed 2026-05-12 because it duplicated the bottom Now strip and
  // covered the playing video. Bottom strip is the single source.)

  bpDockSync(s);

  // Logs
  const log = document.getElementById('log');
  const wasNearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const _logText = s.log.length ? s.log.join('\n') : T('queue.no_log_yet', 'No log yet.');
  // Only touch the DOM when the text changed: an unconditional write replaced
  // the text node 40x/min, which destroyed the user's selection — the exact
  // gesture of copying a traceback into a bug report.
  if (log.textContent !== _logText) log.textContent = _logText;
  if (wasNearBottom) log.scrollTop = log.scrollHeight;

  // Queue list — memoized on a signature of the IDs + ordinals so
  // identical queue data doesn't trigger a full innerHTML replacement
  // every 1.5 s. Pre-fix every poll() rebuilt all <li> nodes which
  // caused a perceptible flicker on the Queue tab during long batches.
  const ql = document.getElementById('queueList');
  const qSig = !s.queue.length ? '__empty__'
             : s.queue.map(j => j.id).join('|');
  if (qSig !== window._lastQueueSig) {
    if (!s.queue.length) ql.innerHTML = '<li class="empty-state"><span></span><span>Queue empty</span><span></span><span></span></li>';
    else ql.innerHTML = s.queue.map((j, i) => {
      // Image jobs don't have width/height/frames; show n × aspect instead.
      // A One Shot is named as one: the t2v/i2v underneath is how it is
      // rendered, not what was asked for.
      const _take = j.params.take && j.params.take.seconds;
      // H3-04: a queued H3 job used to show only "t2v · 768x448 · 73f" —
      // no shape name, no Fast/Best. Fast prices at a fraction of Best on
      // the identical cell, so it's the single biggest lever on how long
      // this row will actually take.
      const h3Tag = (j.params.engine === 'h3' && typeof h3JobSpeedLabel === 'function')
        ? h3JobSpeedLabel(j.params) : '';
      const params = voicesJobLabel(j.params.mode) || (j.params.engine === 'music'
        ? j.params.music_engine === 'ace_music'
          ? `ACE Music · ${j.params.music_quality === 'best' ? T('ace.best', 'Best') : T('ace.standard', 'Standard')} · ${j.params.music_max_seconds}s`
          : `YuE2 · ${j.params.music_quality} · max ${j.params.music_max_seconds}s`
        : (j.params.mode === 'image')
        ? `image · ${j.params.aspect || '?'} · n=${j.params.n || '?'}`
        : (j.params.mode === 'upscale')
        ? `${FACE_FIX_NAME} · 2×`
        : _take
        ? `One Shot · ${_take} s · ${j.params.width}×${j.params.height}`
        : h3Tag
        ? `${(typeof h3JobShapeLabel === 'function' && h3JobShapeLabel(j.params)) || 'Hailuo H3'} · ${h3Tag}`
        : `${j.params.mode} · ${j.params.width}×${j.params.height} · ${j.params.frames}f`);
      // VC-02(c): "1024×512" in the row above with no explanation is exactly
      // the report — the number that governs memory safety was never shown
      // anywhere a user would see it before the render finished. A clamped
      // job's own params carry WHY, so print it right next to the size.
      const clampNotes = Array.isArray(j.params.generation_clamp_notes) ? j.params.generation_clamp_notes : [];
      const clampBadge = clampNotes.length
        ? ` <span class="clamp-note" title="${escapeHtml(clampNotes.join('; '))}">${T('queue.clamped', '⚠ clamped')}</span>` : '';
      // Which film this job is a shot of. A pure function of immutable params,
      // so the qSig memoisation above needs no change.
      const sb = /^sb:([^#]+)#(\d+)$/.exec(j.params.session_tag || '');
      const sbTotal = sb ? ((SB.boards.find(b => b.id === sb[1]) || {}).shots || '?') : '';
      // A queued shot wears the film badge AND its engine: a film's jobs are
      // not all on one engine, and the queue is where you find out what is
      // about to run. Same chip, same registry row, as the card and the header.
      const sbBadge = sb
        ? `<span class="sb-rowtags"><span class="badge sb-badge" title="${escapeHtml(j.params.label || '')}">S${sb[2].padStart(2,'0')}/${sbTotal}</span>`
          + sbEngineChip(j.params.engine || 'ltx') + `</span>`
        : '';
      // VC-26: an ETA per row, from the same priced number the badge total
      // sums (routes_queue.py stamps job.eta_sec on every queue item).
      const etaTxt = fmtEtaCompact(j.eta_sec);
      const etaChip = etaTxt ? `<span class="q-eta">${etaTxt}</span>` : '';
      // Reorder: plain up/down, hidden at the list's own boundaries so a
      // click can never be a silent no-op. `stopPropagation` keeps a
      // reorder click from also firing the row's edit-on-click below.
      // ph-arrow-up is the only up/down glyph in the sprite; the down
      // button reuses it rotated 180deg (.q-reorder-down in panel.css)
      // rather than adding a near-duplicate symbol.
      const upBtn = i > 0
        ? `<button title="${TA('queue.move_up', 'Move up')}" onclick="event.stopPropagation();reorderQueuedJob('${j.id}','up')"><svg class="ph" aria-hidden="true"><use href="#ph-arrow-up"/></svg></button>`
        : '';
      const downBtn = i < s.queue.length - 1
        ? `<button title="${TA('queue.move_down', 'Move down')}" class="q-reorder-down" onclick="event.stopPropagation();reorderQueuedJob('${j.id}','down')"><svg class="ph" aria-hidden="true"><use href="#ph-arrow-up"/></svg></button>`
        : '';
      // Edit is scoped to the plain video modes editQueuedJob() actually
      // knows how to restore into #genForm (see its own comment) — a
      // batch/One-Shot/image/music/upscale row stays view-only rather than
      // silently mis-restoring into the wrong tab.
      const editable = !j.params.take && j.params.engine !== 'music'
        && !['image', 'train', 'upscale', 'sharp_export', 'vertical_export', 'h3_face', 'grade_export'].includes(j.params.mode);
      return `
      <li data-job-id="${escapeHtml(j.id)}"${editable ? ` class="q-row-editable" onclick="editQueuedJob('${j.id}')" title="Click to edit this queued job"` : ''}>
        <span class="pos">#${i+1}</span>
        <span class="ttl" title="${escapeHtml(j.params.prompt)}">${escapeHtml(rowTitle(j, j.params.prompt, j.params.label))}</span>
        ${sbBadge}
        <span class="params">${params}${clampBadge}${etaChip}</span>
        <span class="q-reorder">${upBtn}${downBtn}</span>
        <button title="${TA('queue.remove', 'Remove')}" onclick="event.stopPropagation();removeJob('${j.id}')"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
      </li>`;
    }).join('');
    window._lastQueueSig = qSig;
  }

  // History — failed jobs show the error inline in the title slot, so
  // users can see WHY without having to scroll the log to find it.
  // mode='image' jobs render with a thumbnail of the first candidate
  // and an Animate button that pre-fills the i2v form (does NOT
  // auto-submit — user keeps the chance to tweak prompt/seed).
  const hl = document.getElementById('historyList');
  // Apply the All / Videos / Photos filter (set by setRecentFilter).
  const filterPhotos = (window.recentFilter || 'all');
  const _showingHidden = (typeof filterMode !== 'undefined' && filterMode === 'hidden');
  const filtered = s.history.filter(j => {
    if (j && j.status === 'done' && j.output_missing) return false;
    if (j && j.status === 'done' && j.output_hidden && !_showingHidden) return false;
    if (filterPhotos === 'all') return true;
    const isPhoto = (j.params && j.params.mode === 'image');
    const isSong = !!(j.params && j.params.engine === 'music');
    if (filterPhotos === 'audio') return isSong;
    return filterPhotos === 'photos' ? isPhoto : !isPhoto && !isSong;
  });
  // Memoized on the same principle as the queue list above: identical data
  // must not trigger an innerHTML replacement every 1.5 s. Unmemoized, the 20
  // <li> (with photo thumbs re-decoded each time) flickered, dropped :hover
  // state, and could swap a Retry button out from under an in-flight click.
  // NOTE: this block is INLINE IN poll(), not a function — an early return
  // here would abort the whole poll (outputs, version, banners). Guard, never
  // return, exactly like the queue memo above.
  const hSig = filterPhotos + '|' + (_showingHidden ? '1' : '0') + '|' + filtered.slice(0, 20)
    .map(j => j.id + '|' + j.status + '|' + (j.output_path || '') + '|' + (j.output_hidden ? 'h' : '') + (j.output_missing ? 'm' : '') + '|' + (j.warning || '') + '|' + (j.pro_hint ? (j.pro_hint.lane || '1') : '')).join(';');
  if (window._lastHistorySig !== hSig) {
  window._lastHistorySig = hSig;
  if (!filtered.length) {
    const empty = filterPhotos === 'photos' ? T('queue.no_photo_renders_yet', 'No photo renders yet')
                : filterPhotos === 'audio' ? T('queue.no_songs_yet', 'No songs yet')
                : filterPhotos === 'videos' ? T('queue.no_video_renders_yet', 'No video renders yet')
                : T('queue.no_history_yet', 'No history yet');
    hl.innerHTML = `<li class="empty-state"><span></span><span>${empty}</span><span></span><span></span></li>`;
  }
  else hl.innerHTML = filtered.slice(0, 20).map(j => {
    const titleText = escapeHtml(rowTitle(j, _displayPromptFor(j.params.prompt), j.params.label));
    const titleAttr = escapeHtml(_displayPromptFor(j.params.prompt));
    let titleHtml;
    if (j.status === 'failed' && j.error) {
      titleHtml = `${titleText} ` +
        `<span class="err-inline" title="${escapeHtml(j.error)}">— ${escapeHtml(snippet(j.error, 70))}</span>`;
    } else if (j.status === 'done' && j.warning) {
      // A training run that finished WEAK is "done" to the queue and a
      // failure to the person. The row said "done" and nothing else, so the
      // one number that explained it lived only in a log line (#62).
      const warning = revoiceKeptText(j) || j.warning;
      titleHtml = `${titleText} ` +
        `<span class="warn-inline" title="${escapeHtml(warning)}">— ${escapeHtml(snippet(warning, 70))}</span>`;
    } else {
      titleHtml = titleText;
    }
    // Image rows get a thumbnail + Animate button; video rows keep
    // the existing 4-column shape so the layout doesn't shift.
    const isPhoto = (j.params && j.params.mode === 'image');
    if (isPhoto && j.status === 'done' && j.output_path) {
      const cands = (j.params.candidate_paths && j.params.candidate_paths.length)
        ? j.params.candidate_paths.length : 1;
      const engineLabel = escapeHtml(_imgEngineLabel(j.params.engine));
      const skinMeta = j.params.h3_image_natural_skin ? ` · ${escapeHtml(T('queue.natural_skin', 'Natural skin'))}` : '';
      // Reuse the server-built mtime-versioned URL when available
      // (currentOutputs has each entry's `&v=<mtime>` cache-bust),
      // falling back to a plain URL otherwise. Each job's output_path
      // is immutable post-completion, so no Date.now() bust is needed
      // — and it WAS the source of the carousel hot-loop: this list
      // re-renders every ~1s poll tick, so a `&t=${Date.now()}` on
      // every photo row caused ~16 thumbnail re-fetches per tick
      // (~50-60 req/s steady-state idle) that defeated the cache.
      const matchedOutput = (currentOutputs || []).find(x => x.path === j.output_path);
      const thumbSrc = _thumbUrl(matchedOutput
        ? matchedOutput.url
        : `/image?path=${encodeURIComponent(j.output_path)}`, 200);
      // escapeHtml (not a bare " -> &quot; replace) so apostrophes/&/< in an
      // Ideogram caption can't terminate the single-quoted onclick attribute,
      // and pre-fill the readable description rather than the raw caption JSON.
      const animateArgs = escapeHtml(JSON.stringify({
        path: j.output_path, prompt: _displayPromptFor(j.params.prompt)
      }));
      return `
      <li class="${j.status}" data-photo="1" data-job-id="${escapeHtml(j.id)}">
        <span class="badge">photo</span>
        <span class="ttl photo-ttl" title="${titleAttr}">
          <img class="photo-thumb" src="${thumbSrc}" alt=""
               style="width:36px;height:36px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:6px">
          ${titleHtml}
          <span class="photo-meta hint" style="margin-left:6px;font-size:11px;opacity:0.7">${cands}× · ${engineLabel}${skinMeta}</span>
        </span>
        <span class="params">${fmtMin(j.elapsed_sec)} · ${j.finished_at ? j.finished_at.slice(11) : ''}</span>
        <span><button class="animate-btn" type="button"
              onclick='animateFromPhoto(${animateArgs})' title="${TA('queue.pre_fill_i2v_with_this', 'Pre-fill i2v with this image (does not auto-submit)')}">${T('queue.animate', 'Animate')}</button></span>
      </li>`;
    }
    // Failed jobs get a Retry button in the action column. Clicking it
    // re-submits the same params via /queue/add so the user doesn't have
    // to rebuild the form. Cancelled jobs get the same treatment — a
    // cancellation often means "wrong intent, try again with edits" but
    // sometimes "ran out of RAM, want to retry as-is."
    const isRetryable = j.status === 'failed' || j.status === 'cancelled';
    const _p = j.params || {};
    const actionHtml = isRetryable
      ? `<button class="retry-btn" type="button"
                 title="${TA('queue.re_submit_this_job_with', 'Re-submit this job with the same params')}"
                 onclick='retryJob(${JSON.stringify(j.id)})'>${T('queue.retry', 'Retry')}</button>`
      : '';
    // Same film badge the queue rows carry, so a shot is identifiable
    // wherever the bottom pane shows it.
    const hsb = /^sb:([^#]+)#(\d+)$/.exec((j.params || {}).session_tag || '');
    const hsbTotal = hsb ? ((SB.boards.find(b => b.id === hsb[1]) || {}).shots || '?') : '';
    const hsbBadge = hsb
      ? `<span class="sb-rowtags"><span class="badge sb-badge" title="${escapeHtml(j.params.label || '')}">S${hsb[2].padStart(2,'0')}/${hsbTotal}</span>`
        + sbEngineChip((j.params || {}).engine || 'ltx') + `</span>`
      : '';
    return `
    <li class="${j.status}" data-job-id="${escapeHtml(j.id)}">
      <span class="badge">${j.status}</span>
      <span class="ttl" title="${titleAttr}">${titleHtml}</span>
      ${hsbBadge}
      <span class="params">${fmtMin(j.elapsed_sec)} · ${j.finished_at ? j.finished_at.slice(11) : ''}</span>
      <span>${actionHtml}</span>
    </li>`;
  }).join('');
  }

  // Outputs / carousel
  const _donePhotos = (s.history || []).filter(j => j && j.status === 'done' && j.output_path && j.params && j.params.mode === 'image');
  const _newestDonePhoto = _donePhotos.length ? _donePhotos[0] : null;
  if (typeof window._lastSeenDonePhotoJobId === 'undefined') {
    window._lastSeenDonePhotoJobId = _newestDonePhoto ? _newestDonePhoto.id : null;
  }
  const _newPhotoJustFinished = !!(_newestDonePhoto && _newestDonePhoto.id !== window._lastSeenDonePhotoJobId);
  if (_newPhotoJustFinished) {
    window._lastSeenDonePhotoJobId = _newestDonePhoto.id;
  }

  if (JSON.stringify(currentOutputs) !== JSON.stringify(s.outputs)) {
    currentOutputs = s.outputs;
    if (typeof updateModelCredit === 'function') { try { updateModelCredit(); } catch (e) {} }
    renderCarousel();
    // W6: a clip's silence is learned in the background, so the selected
    // clip's "No sound · Add sound" can arrive a poll after it was opened.
    if (activePath && typeof findOutputByPath === 'function') {
      try { syncPlayerSoundOffer(findOutputByPath(activePath)); } catch (e) {}
      // If activePath was selected before its entry arrived in currentOutputs, refresh
      // the player header metadata cleanly once the entry lands.
      const _curO = findOutputByPath(activePath);
      const _ovMeta = document.getElementById('playerOverlayMeta');
      if (_curO && _ovMeta && !_ovMeta.querySelector('.po-dot')) {
        selectOutput(activePath, { autoplay: false });
      }
    }
    // Pick the first FILTERED entry as the default selection so the
    // viewer agrees with what the gallery is showing — without this,
    // landing on Photos with no active selection would auto-pick a
    // video and fight the filter.
    // A first-ever render can finish while activePath is still null because
    // the live stage, not an output, owns the player. Let renderLiveStage()
    // below perform its preview-backed handoff; auto-selecting here would
    // destroy the last estimate one line before the seamless swap can use it.
    if (activePath && typeof findOutputByPath === 'function' && !findOutputByPath(activePath) && !window._liveStageOwnsPlayer) {
      const visible = filteredMainOutputs();
      if (visible.length) selectOutput(visible[0].path, { autoplay: false });
      else if (typeof clearPlayerToEmpty === 'function') clearPlayerToEmpty();
    } else if (stageMayAutoSelectOutput()) {
      const visible = filteredMainOutputs();
      if (visible.length) selectOutput(visible[0].path, { autoplay: false });
      else if (typeof clearPlayerToEmpty === 'function') clearPlayerToEmpty();
    }
    // If the saved filter (from localStorage) selects a kind that's not
    // in /status's top-60, the carousel is empty on boot and the user
    // never clicks the chip (it's already active). Kick the auto-fetch
    // here so a hard-refresh with a saved Photos filter still populates.
    // _maybeAutoLoadAllForEmptyFilter is idempotent and re-entrant safe
    // via outputsLoadAll's _outputsLoadAllInFlight guard.
    if (typeof _maybeAutoLoadAllForEmptyFilter === 'function') {
      _maybeAutoLoadAllForEmptyFilter(mainOutputsFilter);
    }
    // The Extend source dropdown is video-only — Extend mode operates on
    // mp4 input. Filter to videos so the user can't accidentally pick a
    // .png as an Extend source (which would 400 server-side).
    const sel = document.getElementById('extendSrcSelect');
    const videoOutputs = currentOutputs.filter(o => outputKind(o) === 'video');
    const _videoOpts = '<option value="">— pick an output below or paste a path —</option>' +
      videoOutputs.slice(0, 40).map(o => `<option value="${escapeHtml(o.path)}">${escapeHtml(o.name)}</option>`).join('');
    sel.innerHTML = _videoOpts;
    // Colorize (restore) source dropdown — same video-only list as Extend.
    const restoreSel = document.getElementById('restoreSrcSelect');
    if (restoreSel) restoreSel.innerHTML = _videoOpts;
    // Upscale ×2 source dropdown — same video-only list.
    const upscaleSel = document.getElementById('upscaleSrcSelect');
    if (upscaleSel) upscaleSel.innerHTML = _videoOpts;
    // Control (Union) control-video dropdown — same video-only list.
    const controlSel = document.getElementById('controlSrcSelect');
    if (controlSel) controlSel.innerHTML = _videoOpts;
    // Feedback 6: the recent-clips strips show the same videos as small poster frames.
    if (typeof clipPickRenderAll === 'function') clipPickRenderAll();
  }
  // When a freshly-finished picture job lands while the user is in Images, show the
  // new result in the big viewer immediately instead of leaving the previous picture
  // or a black video frame on screen.
  if (_newPhotoJustFinished && _newestDonePhoto && document.body.dataset.workflow === 'studio'
      && !window._liveStageOwnsPlayer) {
    selectOutput(_newestDonePhoto.output_path, { autoplay: false });
  }
  // OUTSIDE #queueList's qSig memoisation, and after currentOutputs refreshes:
  // a completed job can therefore hand off from its last preview frame to the
  // newly-listed mp4 in this same poll without rebuilding the queue DOM.
  renderLiveStage(s, livePreviewData);
  proHintSyncNow(s);
  // (The old "Hidden (N)" pill that lived here was retired with the
  // Visible/Hidden segmented control — the carousel-head comment above
  // documents the removal. Setting textContent on the missing element
  // was firing a TypeError every poll cycle.)
  // Title: count is post-filter so the badge agrees with the rendered
  // cells. "Outputs · 23 photos" when Photos is active, plain "Outputs · N"
  // when All. Hidden override stays unchanged.
  const _visible = filteredMainOutputs();
  document.getElementById('carouselTitle').textContent =
    filterMode === 'hidden' ? T('queue.hidden_outputs', 'Hidden outputs') : outputsTitleText();

  // "Show all (N)" button — reveal whenever the server reports more
  // outputs total than the polling fast path returned, and the user
  // hasn't already loaded the full list. Hides itself again once
  // outputsLoadAll() has merged the older entries into _olderOutputs.
  const _showAllBtn = document.getElementById('outputsShowAllBtn');
  if (_showAllBtn) {
    const _total = typeof s.outputs_total === 'number' ? s.outputs_total : (s.outputs ? s.outputs.length : 0);
    const _polledShown = currentOutputs.length;
    const _hasOlder = _total > _polledShown;
    if (window._showingAllOutputs || !_hasOlder) {
      _showAllBtn.style.display = 'none';
    } else {
      _showAllBtn.textContent = `Show all (${_total})`;
      _showAllBtn.style.display = '';
    }
  }

  // Train Character integration: detect newly-completed train jobs and
  // refresh both the trained-LoRA list AND the global LoRA picker so a
  // freshly-trained character appears in T2V/I2V's picker without a manual
  // reload. We watch history for entries with mode === 'train' that
  // weren't there last poll; cheap and survives the user being on any
  // tab/mode at the time training finishes.
  if (Array.isArray(s.history)) {
    const trainDoneCount = s.history.filter(h =>
      h && h.params && h.params.mode === 'train' && h.status === 'done'
    ).length;
    if (typeof window._lastTrainDoneCount === 'undefined') {
      window._lastTrainDoneCount = trainDoneCount;
    } else if (trainDoneCount > window._lastTrainDoneCount) {
      window._lastTrainDoneCount = trainDoneCount;
      // New train job(s) completed since last poll — re-sync everything.
      if (typeof refreshLoras === 'function') {
        try { refreshLoras(); } catch (e) {}
      }
      if (typeof trainRefreshLoraList === 'function') {
        try { trainRefreshLoraList(); } catch (e) {}
      }
      // Also refresh the Manual-tab Characters picker — a newly-finished
      // character training drops a bundle.json into mlx_models/characters/,
      // and the picker should pick it up without a manual page reload.
      if (typeof refreshManualCharacters === 'function') {
        try { refreshManualCharacters(); } catch (e) {}
      }
    }
  }

  // Storyboard — ONE call, no new timer. It sets the tab count during an
  // overnight run, gates Plan film on the worker being idle, and decides
  // whether `To film` exists at all. All three are inert with no boards.
  if (typeof sbPollHook === 'function') { try { sbPollHook(s); } catch (e) {} }
}

// ---- Layer 1 of the pack-incomplete story, and the one that matters ---------
//
// `ltx_pack_preflight()` already refuses a render whose weights are incomplete
// and names the file. It is the right refusal in the wrong PLACE: it raises
// mid-render, after Gemma has loaded and the user has watched a progress bar
// for half a minute. (Worse, on dev it had been dead code since 2.5 became the
// default — see DEFECT-1 — so the actual behaviour was the June-2026 rainbow
// mosaic with no error at all.)
//
// /status already carries q8_missing, hq_addon_missing and base_missing. So the
// same question the server asks at job time is asked here every poll, against
// the tier the form is actually pointing at, and the answer disables Generate
// with the filenames in the note instead of spending the user's minute first.
//
// Scoped to the SELECTED tier on purpose. A T2V user on Balanced is not nagged
// about weights High would need — the existing #engineRowNote contract is "the
// one-line reason a gate fired", not a standing inventory.
// SYS-16: "Make your first clip" -- shown when BOOT.first_run (server-
// computed: has this install ever finished a render), hidden the moment
// a render actually finishes in this session (not just at next page load)
// or on manual dismiss. Re-checked every poll, same pattern as
// applyPackIncompleteGate/trainApplyRamGate above.
function applyFirstRunCard(s) {
  _maybeH3ReadyNudge(s);
  const card = document.getElementById('firstRunCard');
  if (!card || !BOOT.first_run) { if (card) card.style.display = 'none'; return; }
  // The first video finished in this session: the "it's ready" moment.
  if (_firstClipReady(s)) { card.style.display = ''; _renderH3Next(card, s); return; }
  // The Mac app dismisses this card while its own card shows the model download
  // (hideStudioFirstRunCard). When that download FAILED and the Studio took it
  // over (app_models_rescue), the app's card is a dead end, so its dismissal is
  // not the person's: only the X in this session hides the card then.
  const rescued = !!(s.app_models_rescue && s.app_models_rescue.state === 'started');
  const dismissed = rescued ? _firstRunHiddenByUser
    : !!(s.settings && s.settings.first_run_card_dismissed);
  const everFinished = (s.history || []).some(j => j && j.status === 'done');
  // BOOT.first_run reads analytics_first_render_reported, which is only
  // ever set with analytics ON — an install with analytics off that has
  // rendered hundreds of clips would still be greeted as brand new. A
  // gallery with anything in it is not a first run.
  const hasOutputs = (s.outputs || []).length > 0;
  // The starter renders on the video model already on disk (s.base_available)
  // and never starts a download: until that model is there, the models card
  // owns this moment and this card stays out of the way.
  // A clip already queued or rendering (Generate pressed on the prefilled
  // idea, or anything else) is the first clip on its way: no second offer.
  const busy = !!s.current || (s.queue || []).length > 0;
  const hasLtx = !!s.base_available;
  const hasH3 = !!(s.h3 && s.h3.available && s.h3.capable !== false);
  const pic = (s.first_picture && s.first_picture.ready) ? s.first_picture : null;
  const anyReady = hasLtx || hasH3 || !!pic;
  const show = anyReady && !(dismissed || everFinished || hasOutputs || busy);
  card.style.display = show ? '' : 'none';
  if (!show) return;
  const picOnly = !!pic && !hasLtx && !hasH3;
  const kind = picOnly ? 'picture' : (hasLtx ? 'ltx' : 'h3');
  _applyFirstRunCardMode(card, s, kind, pic);
  if (kind !== 'picture') {
    const etaEl = document.getElementById('firstRunEta');
    if (etaEl && !etaEl.textContent) {
      const eta = _firstRunEta();
      if (eta) etaEl.textContent = T('queue.first_clip_eta', ', in about {v}', {v: String(eta).replace(/^~\s*/, '')});
    }
    _firstRunPrefillPrompt();
  }
  // `shown` once the card has really been on screen for two polls' worth of
  // time (the Mac app hides it within a moment when its own card covers the
  // first clip; that flash is not a showing). Once per install, server-side.
  const now = Date.now();
  if (!_firstRunSeenAt) _firstRunSeenAt = now;
  else if (!_firstRunShownSent && now - _firstRunSeenAt >= 2000) {
    _firstRunShownSent = true;
    _firstClipEvent('shown');
    try { _uiEvent('first_start_card', {card: kind === 'picture' ? 'first_picture' : 'first_clip', action: 'shown', model: kind === 'picture' ? (pic.model || 'flux3') : kind}); } catch (e) {}
  }
}
function _applyFirstRunCardMode(card, s, kind, pic) {
  if (!card || card.classList.contains('is-ready')) return;
  if (!card.dataset) card.dataset = {};
  const prev = card.dataset.kind || 'ltx';
  const dlVideo = !!((s.download && s.download.active) || (s.h3 && s.h3.installing));
  const stateKey = kind + ':' + (dlVideo ? 'dl' : 'idle') + ':' + ((pic && pic.engine) || '');
  if (card.dataset.modeKey === stateKey) return;
  card.dataset.kind = kind;
  card.dataset.modeKey = stateKey;
  const ttl = card.querySelector('.ttl');
  const sub = card.querySelector('.sub');
  const idea = document.getElementById('firstRunIdea');
  const go = document.getElementById('firstRunGo');
  if (kind === 'picture') {
    const picPrompt = T('queue.first_picture_prompt', 'A warm sunlit pottery studio overlooking a quiet misty bay at morning, handcrafted ceramic bowls on a weathered oak table, soft natural window light');
    if (ttl) {
      if (!ttl.dataset.videoTitle) ttl.dataset.videoTitle = ttl.textContent || '';
      ttl.textContent = dlVideo
        ? T('queue.first_picture_dl_title', 'Make your first picture now while video keeps downloading')
        : T('queue.make_first_picture', 'Make your first picture');
    }
    if (sub) {
      if (!sub.dataset.videoHtml) sub.dataset.videoHtml = sub.innerHTML || '';
      sub.textContent = dlVideo
        ? T('queue.first_picture_video_dl', 'Make your first picture right here on this Mac while video keeps downloading in the background.')
        : T('queue.first_picture_sub', 'One click and it is made right here on this Mac.');
    }
    if (idea) {
      if (!idea.dataset.videoPrompt) idea.dataset.videoPrompt = idea.dataset.firstRunPrompt || '';
      if (!idea.dataset.videoLabel) idea.dataset.videoLabel = idea.textContent || '';
      idea.dataset.firstRunPrompt = picPrompt;
      idea.textContent = T('queue.first_picture_idea', 'A sunlit pottery studio overlooking a misty bay at morning');
    }
    if (go) {
      if (!go.dataset.videoText) go.dataset.videoText = go.textContent || '';
      go.textContent = T('queue.first_picture_btn', 'Make this picture');
      go.dataset.picEngine = (pic && pic.engine) || 'auto';
      go.dataset.picModel = (pic && pic.model) || 'flux3';
    }
  } else if (prev === 'picture' || kind === 'h3' || (BOOT.first_clip && BOOT.first_clip.duration === 3)) {
    const fc = BOOT.first_clip || {};
    if (ttl && ttl.dataset.videoTitle) ttl.textContent = ttl.dataset.videoTitle;
    if (sub) {
      if (!sub.dataset.videoHtml) sub.dataset.videoHtml = sub.innerHTML || '';
      if (kind === 'ltx' && fc.duration === 3) {
        sub.textContent = T('queue.first_clip_3s_sub', 'One click for a 3-second Quick clip right on this Mac, with sound.');
      } else if (sub.dataset.videoHtml) {
        sub.innerHTML = sub.dataset.videoHtml;
      }
    }
    if (idea && idea.dataset.videoPrompt) {
      idea.dataset.firstRunPrompt = idea.dataset.videoPrompt;
      if (idea.dataset.videoLabel) idea.textContent = idea.dataset.videoLabel;
    }
    if (go) {
      if (go.dataset.videoText) go.textContent = go.dataset.videoText;
      delete go.dataset.picEngine;
      delete go.dataset.picModel;
    }
  }
}
async function startFirstPictureFromCard(prompt, engine, source = 'first_picture') {
  try {
    if (typeof workflowSwitch === 'function') workflowSwitch('studio');
    const eng = document.getElementById('imgStudioEngine');
    if (eng && engine) {
      const opt = Array.from(eng.options).find(o => o.value === engine && !o.disabled);
      if (opt) eng.value = opt.value;
    }
    const pEl = document.getElementById('imgStudioPrompt');
    if (pEl && prompt) {
      pEl.value = prompt;
      try { pEl.dispatchEvent(new Event('input', {bubbles: true})); } catch (e) {}
    }
    const nEl = document.getElementById('imgStudioN');
    if (nEl) nEl.value = '1';
    if (typeof imgStudioUpdateValidity === 'function') imgStudioUpdateValidity();
    if (typeof imgStudioGenerate === 'function') {
      await imgStudioGenerate({source});
    }
  } catch (_) {}
}

// 18 Nov 2026 (first clip): while the starter card shows, the prompt box holds
// the same idea, so Generate is ready too and nobody faces an empty box. Only
// an EMPTY box is filled, once per page; the person's own words are never
// replaced. Taken back out if the card goes away unused (_firstRunUnfill).
let _firstRunPrefill = '';
let _firstRunPressed = false;
let _firstRunSeenAt = 0;
let _firstRunShownSent = false;
function _firstRunIdeaText() {
  const idea = document.getElementById('firstRunIdea');
  return ((idea && idea.dataset && idea.dataset.firstRunPrompt) || '').trim();
}
function _firstRunPrefillPrompt() {
  if (_firstRunPrefill || _firstRunPressed) return;
  const p = document.getElementById('prompt');
  const text = _firstRunIdeaText();
  if (!p || !text || String(p.value || '').trim()) return;
  p.value = text;
  _firstRunPrefill = text;
  try { p.dispatchEvent(new Event('input', {bubbles: true})); } catch (e) {}
}
function _firstRunUnfill() {
  if (!_firstRunPrefill || _firstRunPressed) return;
  const p = document.getElementById('prompt');
  if (p && String(p.value || '').trim() === _firstRunPrefill) {
    p.value = '';
    try { p.dispatchEvent(new Event('input', {bubbles: true})); } catch (e) {}
  }
  _firstRunPrefill = '';
}
// The starter's three counts ride the existing feature_used event
// (feature: first_clip, detail: shown | pressed | dismissed); the server keeps
// each to once per install. The finished video is counted server-side
// (render_completed source first_clip, plus feature_used detail done).
function _firstClipEvent(detail) {
  try { _uiEvent('feature_used', {feature: 'first_clip', detail}); } catch (e) {}
}

// The starter clip this session queued (useFirstRunPrompt) finished: the card
// turns into "Your first video is ready" until the person moves on. Drawn once.
let _firstClipJobId = '';
let _firstRunHiddenByUser = false;
let _doneAtFirstPoll = null;
function _firstClipReady(s) {
  const card = document.getElementById('firstRunCard');
  const videoReady = !!(s.base_available || (s.h3 && s.h3.available && s.h3.capable !== false));
  const drawPicReady = (outPath, vReady) => {
    card.dataset.readyKind = 'picture';
    card.dataset.readyPath = outPath || '';
    card.dataset.videoReady = vReady ? '1' : '0';
    const animBtn = vReady && outPath
      ? `<button type="button" class="first-run-go" onclick="animateFirstPictureReady('${escapeHtml(outPath)}')">${T('queue.animate_this_picture', 'Animate this picture')}</button>`
      : '';
    const waitLine = !vReady
      ? `<div class="sub">${T('queue.first_picture_video_waiting', 'Video keeps downloading. Once ready, you can animate this picture in one click.')}</div>`
      : '';
    card.innerHTML = `<button type="button" class="first-run-dismiss" title="${TA('queue.hide_this_card', 'Hide this card')}" aria-label="${TA('queue.hide_this_card', 'Hide this card')}"
        onclick="closeFirstClipReady()"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
      <div class="ttl">${T('queue.your_first_picture_is_ready', 'Your first picture is ready')}</div>
      <div class="sub">${T('queue.first_picture_ready_sub', 'Made right here on this Mac and saved in your gallery.')}</div>
      ${waitLine}
      <div class="first-run-ready-actions">
        ${animBtn}
        <button type="button" onclick="closeFirstClipReady(true)">${T('queue.write_my_own', 'Write my own')}</button>
      </div>`;
  };
  if (card && card.classList.contains('is-ready')) {
    if (card.dataset.readyKind === 'picture') {
      const want = videoReady ? '1' : '0';
      if (card.dataset.videoReady !== want) {
        drawPicReady(card.dataset.readyPath || '', videoReady);
      }
    }
    return true;
  }
  if (!card) return false;
  const done = (s.history || []).filter(j => j && j.status === 'done');
  // Renders already done when this page first polled are not this session's
  // first video (BOOT.first_run can lag a render made with analytics off).
  if (_doneAtFirstPoll === null) { _doneAtFirstPoll = new Set(done.map(j => j.id)); return false; }
  const job = _firstClipJobId ? done.find(j => j.id === _firstClipJobId)
    : done.find(j => !_doneAtFirstPoll.has(j.id));
  if (!job) return false;
  card.classList.add('is-ready');
  const isImage = !!(job.params && job.params.mode === 'image');
  if (isImage) {
    drawPicReady(job.output_path || '', videoReady);
    return true;
  }
  card.dataset.readyKind = 'video';
  card.innerHTML = `<button type="button" class="first-run-dismiss" title="${TA('queue.hide_this_card', 'Hide this card')}" aria-label="${TA('queue.hide_this_card', 'Hide this card')}"
      onclick="closeFirstClipReady()"><svg class="ph" aria-hidden="true"><use href="#ph-x-bold"/></svg></button>
    <div class="ttl">${T('queue.your_first_video_is_ready', 'Your first video is ready')}</div>
    <div class="sub">${T('queue.made_on_this_mac_start', 'Made on this Mac, start to finish. It is playing on the right and saved in your gallery.\n      Write your own idea in the prompt and press Generate for the next one.')}</div>
    <div class="first-run-ready-actions">
      <button type="button" onclick="closeFirstClipReady(true)">${T('queue.write_my_own', 'Write my own')}</button>
    </div>`;
  return true;
}
function animateFirstPictureReady(path) {
  closeFirstClipReady(false);
  if (path && typeof animateFromPhoto === 'function') {
    animateFromPhoto({path, prompt: ''});
    return;
  }
  if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  if (typeof setMode === 'function') setMode('i2v');
}
// Hailuo H3 next (owner, 6 Dec 2026: "push people to use more H3"). A Mac under 48 GB downloads LTX-2.5 first
// and Hailuo H3 after it (model_fit.json fast_first), so the first video is usually an LTX-2.5 clip. The ready
// card then points at Hailuo H3: one button when it is ready, one line while it is still downloading. Redrawn
// each poll (only this part), so "still downloading" turns into the button the moment it lands.
function _renderH3Next(card, s) {
  if (!card || !card.classList.contains('is-ready') || card.dataset.readyKind === 'picture') return;
  const h3 = (s && s.h3) || (typeof H3 !== 'undefined' ? H3 : {}) || {};
  let box = card.querySelector('.first-run-h3next');
  const onLtx = typeof currentEngine === 'function' && currentEngine() === 'ltx';
  const ready = !!h3.available && h3.capable !== false && onLtx;
  const coming = !h3.available && !!h3.installing;
  const key = ready ? 'ready' : coming ? 'coming' : '';
  if (!key) { if (box) box.remove(); return; }
  if (box && box.dataset.state === key) return;
  if (!box) {
    box = document.createElement('div');
    box.className = 'first-run-h3next';
    const actions = card.querySelector('.first-run-ready-actions');
    card.insertBefore(box, actions || null);
  }
  box.dataset.state = key;
  box.replaceChildren();
  const line = document.createElement('div');
  line.className = 'sub';
  line.textContent = ready
    ? T('queue.h3_next_ready', 'Next, try Hailuo H3: it is ready on this Mac. Speech, sound and full scenes in one pass.')
    : T('queue.h3_next_coming', 'Hailuo H3 is still downloading. When it is ready, this card and the Video tab let you switch to it.');
  box.append(line);
  if (ready) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'first-run-go first-run-h3go';
    b.textContent = T('queue.try_hailuo_h3', 'Try Hailuo H3');
    b.addEventListener('click', _tryH3Next);
    box.append(b);
  }
}
function _tryH3Next() {
  try { _uiEvent('feature_used', {feature: 'first_clip', detail: 'h3_next'}); } catch (e) {}
  try { setEngine('h3', {persist: true}); } catch (e) {}
  closeFirstClipReady(true);
}
// Once per install: Hailuo H3 finishes downloading during this session while the Studio is on LTX-2.5 (the
// quick-first order, or any Mac that has both). A one-line toast with the switch; never on page load.
let _h3SeenUnavailable = false;
function _maybeH3ReadyNudge(s) {
  const h3 = s && s.h3;
  if (!h3) return;
  if (!h3.available) { if (h3.installing) _h3SeenUnavailable = true; return; }
  if (!_h3SeenUnavailable) return;
  _h3SeenUnavailable = false;
  if (h3.capable === false || !s.base_available) return;
  if (typeof currentEngine !== 'function' || currentEngine() !== 'ltx') return;
  try { if (localStorage.getItem('phos.h3ReadyNudged')) return; localStorage.setItem('phos.h3ReadyNudged', '1'); } catch (e) { return; }
  // The ready card is on screen: its own button says it; no second voice.
  const card = document.getElementById('firstRunCard');
  if (card && card.classList.contains('is-ready') && card.style.display !== 'none') return;
  const el = phosToast(T('queue.h3_ready_toast', 'Hailuo H3 is ready on this Mac.'), {icon: 'ph-info', duration: 12000});
  if (!el) return;
  const a = document.createElement('a');
  a.href = '#';
  a.className = 'phos-toast-action';
  a.textContent = T('queue.try_it', 'Try it');
  a.onclick = (ev) => {
    ev.preventDefault(); el.remove();
    try { _uiEvent('feature_used', {feature: 'first_clip', detail: 'h3_toast'}); } catch (e) {}
    try { setEngine('h3', {persist: true}); } catch (e) {}
  };
  el.appendChild(a);
}

function closeFirstClipReady(focusPrompt) {
  _firstClipJobId = '';
  const card = document.getElementById('firstRunCard');
  if (card) {
    card.classList.remove('is-ready');
    card.style.display = 'none';
    delete card.dataset.readyKind;
    delete card.dataset.readyPath;
    delete card.dataset.videoReady;
  }
  BOOT.first_run = false;
  if (focusPrompt) {
    const p = document.getElementById('prompt');
    if (p) { p.value = ''; p.focus(); }
  }
}

async function dismissFirstRunCard() {
  try {
    const fd = new URLSearchParams();
    fd.set('first_run_card_dismissed', 'true');
    await fetch('/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: fd,
    });
  } catch (e) { /* best effort — UI still hides locally */ }
  const card = document.getElementById('firstRunCard');
  if (card && !card.classList.contains('is-ready')) card.style.display = 'none';
  if (LAST_STATUS && LAST_STATUS.settings) {
    LAST_STATUS.settings.first_run_card_dismissed = true;
  }
  // The Mac app calls this when its own card takes the first clip over: the
  // idea this card put in the prompt box leaves with it (the app writes its
  // own prompt before it calls, so that one is never touched).
  _firstRunUnfill();
}
// The card's own X (the app calls dismissFirstRunCard too, see applyFirstRunCard).
function hideFirstRunCardByUser() {
  _firstRunHiddenByUser = true;
  _firstClipEvent('dismissed');
  dismissFirstRunCard();
}

// The card's one button: queues the starter idea directly, on the LTX video
// model (the fastest one Phosphene has, and the one every install downloads
// first), at the size the server picked for this Mac (BOOT.first_clip: Quick
// with the fast schedule at 24 GB or less, where a first clip must fit for
// sure and land in about two minutes; Balanced above), 5 seconds long. The
// job carries source=first_clip so the finished video is counted as the
// starter's. The job id is kept so the card can say when it is ready.
async function useFirstRunPrompt() {
  const text = _firstRunIdeaText();
  if (!text || _firstRunPressed) return;
  _firstRunPressed = true;
  const card = document.getElementById('firstRunCard');
  const go = document.getElementById('firstRunGo');
  if (go) go.disabled = true;
  if (card && card.dataset.kind === 'picture') {
    const picEngine = (go && go.dataset.picEngine) || 'auto';
    const picModel = (go && go.dataset.picModel) || 'flux3';
    try { _uiEvent('first_start_card', {card: 'first_picture', action: 'pressed', model: picModel}); } catch (e) {}
    _firstRunHiddenByUser = true;
    dismissFirstRunCard();
    await startFirstPictureFromCard(text, picEngine, 'first_picture');
    return;
  }
  _firstClipEvent('pressed');
  const wantH3 = !!(card && card.dataset.kind === 'h3');
  try { _uiEvent('first_start_card', {card: 'first_clip', action: 'pressed', model: wantH3 ? 'h3' : 'ltx'}); } catch (e) {}
  const fc = BOOT.first_clip || {quality: 'balanced', fast: false, duration: 5};
  try { setMode('t2v'); } catch (e) {}
  if (wantH3) {
    try { if (currentEngine() !== 'h3') setEngine('h3', {persist: false}); } catch (e) {}
  } else {
    // setMode re-applies the person's saved engine; the starter is an LTX clip
    // whatever the header was left on (persist:false keeps their choice).
    try { if (currentEngine() !== 'ltx') setEngine('ltx', {persist: false}); } catch (e) {}
    try { setQuality(fc.quality); } catch (e) {}
    const wantDur = String(fc.duration || 5);
    const dur = document.getElementById('duration');
    if (dur && String(dur.value) !== wantDur) {
      dur.value = wantDur;
      try { dur.dispatchEvent(new Event('input', {bubbles: true})); } catch (e) {}
    }
    if (fc.fast) {
      const fast = document.querySelector('[data-sched-preset="fast"]');
      if (fast && !fast.classList.contains('active')) fast.click();
    }
  }
  const p = document.getElementById('prompt');
  if (p) p.value = text;
  _firstRunHiddenByUser = true;
  dismissFirstRunCard();
  let known = new Set();
  try {
    const d = await (await fetch('/status', {cache: 'no-store'})).json();
    known = new Set([].concat(d.current ? [d.current] : [], d.queue || [], d.history || []).map(j => j && j.id));
  } catch (e) {}
  const form = document.getElementById('genForm');
  // FormData is read synchronously when the submit event fires, so the tag
  // rides this one submit only and is cleared straight after.
  const src = document.getElementById('formSource');
  if (src) src.value = 'first_clip';
  try {
    if (form && typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else if (form) {
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  } finally {
    if (src) src.value = '';
  }
  for (let i = 0; i < 20 && !_firstClipJobId; i++) {
    await new Promise(r => setTimeout(r, 500));
    try {
      const d = await (await fetch('/status', {cache: 'no-store'})).json();
      const mine = [].concat(d.current ? [d.current] : [], d.queue || [])
        .find(j => j && !known.has(j.id) && ((j.params && j.params.prompt) || '').trim() === text.trim());
      if (mine) _firstClipJobId = mine.id;
    } catch (e) {}
  }
}

// Generate pressed while the box still holds the starter idea (prefilled by
// the card, untouched): that job is the starter too, so it carries the same
// source tag. A capture listener on the form runs before the submit handler
// reads its FormData; the tag is cleared on the next tick. Armed from main.js.
function armFirstRunPrefillTag() {
  const form = document.getElementById('genForm');
  if (!form) return;
  form.addEventListener('submit', () => {
    const src = document.getElementById('formSource');
    const p = document.getElementById('prompt');
    if (!src || src.value || !_firstRunPrefill || !p) return;
    if (String(p.value || '').trim() !== _firstRunPrefill) return;
    src.value = 'first_clip';
    setTimeout(() => { src.value = ''; }, 0);
  }, true);
}

// SYS-22: jumps the form-pane to Quality/Length -- at 1280-1440px (worse
// below) that section renders underneath the sticky footer, reachable
// only by scrolling past it first, which most people never discover.
// Called from the footer's own derived-summary button (index.html).
function scrollToShotSetup() {
  const onH3 = typeof currentEngine === 'function' && currentEngine() === 'h3';
  const target = document.getElementById(onH3 ? 'h3QualityGroup' : 'qualityGroup');
  const pane = document.querySelector('.form-pane');
  if (!target || !pane) return;
  // Quality/Length lives inside a <details class="shot-setup"> disclosure
  // that starts CLOSED -- scrollIntoView on content inside a closed
  // <details> is a silent no-op (nothing is actually laid out to scroll
  // to), which is what made this jump button do nothing on first try.
  const details = target.closest('details');
  const wasClosed = details && !details.open;
  if (wasClosed) details.open = true;
  // Opening <details> changes layout asynchronously from the browser's
  // point of view -- scrollIntoView called in the same tick used the
  // PRE-open geometry and landed short. One rAF is enough for the reflow
  // to settle (confirmed live: 0 rAF = old position, 1 rAF = correct).
  const doScroll = () => {
    // 'auto' (instant), not 'smooth': verified live that 'smooth' can
    // silently fail to complete right after a <details> open changes
    // layout in the same gesture -- 'auto' reliably lands, and the
    // highlight below still gives the eye something to follow.
    target.scrollIntoView({ behavior: 'auto', block: 'center' });
    target.classList.add('shot-setup-jump-highlight');
    setTimeout(() => target.classList.remove('shot-setup-jump-highlight'), 1200);
  };
  if (wasClosed) requestAnimationFrame(() => requestAnimationFrame(doScroll));
  else doScroll();
}

function applyPackIncompleteGate(s) {
  const note = document.getElementById('engineRowNote');
  const genBtn = document.getElementById('genBtn');
  if (!note || !genBtn) return;
  // H3 has its own install card and its own gates; this is the LTX lane.
  const engine = document.body.dataset.engine || 'ltx';
  const clear = () => {
    if (genBtn.dataset.packBlocked === '1') {
      genBtn.disabled = false;
      genBtn.removeAttribute('title');
      delete genBtn.dataset.packBlocked;
    }
    if (note.dataset.packNote === '1') {
      note.hidden = true; note.innerHTML = '';
      delete note.dataset.packNote;
    }
  };
  if (engine !== 'ltx') { clear(); return; }
  // VC-10: the base pack (the Q4 distilled transformer + its text encoder)
  // is what EVERY LTX render needs, no matter which quality/pack the form
  // is pointed at — this used to be considered "already a hard block in
  // the models card above" (updateModelsCard's red "Base models needed"
  // card), but that card only ever offered a Download button; it never
  // touched #genBtn. Clicking Generate still queued the job, which then
  // burned 15-25 minutes producing "mosaic" garbage (the server-side
  // refusal — ltx_pack_preflight("q4", ...) in run_job_inner — only fires
  // mid-render, after Gemma has already loaded). Check this FIRST, ahead
  // of the q8-specific logic below, since a missing base pack blocks
  // every quality, not one tier.
  if (!s.base_available && s.base_absent) {
    // Nothing of the video model here is a choice (a new install that picked
    // something else, or a removal), not a half-finished download: no file names.
    note.innerHTML = escapeHtml(T('queue.video_model_not_here_yet', 'Video with sound is not on this Mac yet.'))
      + ` <a href="#" onclick="openModelsModal();return false;">${T('queue.open_models_2', 'Open Models →')}</a>`;
    note.hidden = false;
    note.dataset.packNote = '1';
    genBtn.disabled = true;
    genBtn.title = T('queue.video_model_not_here_yet', 'Video with sound is not on this Mac yet.');
    genBtn.dataset.packBlocked = '1';
    return;
  }
  if (!s.base_available) {
    const missing = s.base_missing || [];
    const names = missing.map(f => String(f).split('/').pop());
    const shown = names.slice(0, 2).join(', ') + (names.length > 2 ? ' …' : '');
    const n = missing.length || 1;
    note.innerHTML = escapeHtml(
        TP('queue.finish_the_model_download_first', n, {one: 'Finish the model download first ({count} file', other: 'Finish the model download first ({count} files'})
        + (shown ? ` — ${shown}` : '') + ').')
      + ` <a href="#" onclick="openModelsModal();return false;">${T('queue.open_models_2', 'Open Models →')}</a>`;
    note.hidden = false;
    note.dataset.packNote = '1';
    genBtn.disabled = true;
    genBtn.title = T('queue.the_base_model_weights_aren', "The base model weights aren't all downloaded yet — ")
                 + T('queue.open_settings_models_to_finish', 'open Settings → Models to finish.');
    genBtn.dataset.packBlocked = '1';
    return;
  }
  let cell = (typeof ltxCurrentCell === 'function') ? ltxCurrentCell() : null;
  const charId = (document.getElementById('characterIdInput') || {}).value || '';
  const charChip = charId
    ? document.querySelector('#qualityGroupCharacter .char-quality.active') : null;
  if (charChip) {
    cell = {
      pack: charChip.dataset.pack || 'q8',
      pipeline: charChip.dataset.pipeline || '',
      quality_label: charChip.querySelector('.ql-name')?.textContent || 'This tier',
    };
  }
  // The cell knows its pack. Falling back to the raw quality field keeps this
  // correct before the table has rendered, and on any surface that sets
  // #quality directly.
  const pack = (cell && cell.pack)
    || (_qualityUsesHq((document.getElementById('quality') || {}).value) ? 'q8' : 'q4');
  // Base incompleteness is handled above, unconditionally (VC-10) — from
  // here on this function only has the q8-specific case left to check.
  if (pack !== 'q8') { clear(); return; }
  const missing = [].concat(
    s.q8_missing || [],
    cell && cell.pipeline === 'hq' ? (s.hq_addon_missing || []) : [],
  );
  if (!missing.length) { clear(); return; }
  // A pack with NOTHING installed is an install offer, not an incomplete
  // download — the High chip's .needs-install state and the Models modal
  // already say so, and "finish the download" would be the wrong verb.
  if (!s.q8_available && missing.length > 6) { clear(); return; }
  const label = (cell && cell.quality_label) || 'This tier';
  // Relative, as §3.6's verbatim has it: an absolute path is this machine's
  // detail, and the note has to fit on one line beside the Generate button.
  const dir = String(s.q8_path || 'the Q8 pack').replace(/^.*?(?=mlx_models\/)/, '');
  const shown = missing.slice(0, 3).join(', ') + (missing.length > 3 ? ' …' : '');
  note.innerHTML = escapeHtml(
      `${label} needs ${missing.length} more file(s) in ${dir} — ${shown}. `
      + T('queue.finish_the_download_first', 'Finish the download first.'))
    + ` <a href="#" onclick="openModelsModal();return false;">${T('queue.finish_the_download', 'Finish the download →')}</a>`;
  note.hidden = false;
  note.dataset.packNote = '1';
  genBtn.disabled = true;
  genBtn.title = T('queue.the_weights_this_tier_needs', "The weights this tier needs aren't all there yet.");
  genBtn.dataset.packBlocked = '1';
}

// DELETED in v4.0: window.refreshBalancedSubtitle.
//
// It wrote the Balanced chip's third slot ("Q4 · 5 min" / "Q8 Fast · 6 min" /
// "Q4 fallback") from a rule it re-derived in JS, and it wired itself to
// #frames input and wrapped setMode() to stay current. Every number in it was
// a 2.3 figure that no measurement on 2.5 supports, and the wrapper made
// setMode a function two files had opinions about.
//
// The tier table fills that slot now, for all four chips, from a cost model
// anchored on measured renders — the same mechanism H3's chips have always
// used. One writer, one source of truth, and re-pricing is a Python edit.

// Recent-tab type filter (All / Videos / Photos). Stored on window so
// the value survives across renders without polluting the existing
// `filterMode` global (which is for the hidden/visible carousel filter,
// a different concept). Defaults to 'all'.
window.recentFilter = window.recentFilter || 'all';
function setRecentFilter(mode) {
  window.recentFilter = mode;
  document.getElementById('recentFilterAll').classList.toggle('active', mode === 'all');
  document.getElementById('recentFilterVideos').classList.toggle('active', mode === 'videos');
  document.getElementById('recentFilterPhotos').classList.toggle('active', mode === 'photos');
  const au = document.getElementById('recentFilterAudio');
  if (au) au.classList.toggle('active', mode === 'audio');
  // Re-poll so the filter's effect is visible immediately. /status is
  // a localhost no-op, so the user perceives no latency.
  poll();
}

// Right-pane gallery filter — All / Videos / Photos, persisted via
// localStorage so picking "Photos" once sticks across reloads. Photo
// discrimination uses params.mode === 'image' first, then falls back
// to filename suffix for older sidecar-less entries.
try {
  const stored = localStorage.getItem('phos_outputs_filter');
  if (stored === 'all' || stored === 'videos' || stored === 'photos') {
    window.outputsFilter = stored;
  }
} catch (e) {}
window.outputsFilter = window.outputsFilter || 'all';
function setOutputsFilter(mode) {
  if (mode !== 'all' && mode !== 'videos' && mode !== 'photos') mode = 'all';
  window.outputsFilter = mode;
  try { localStorage.setItem('phos_outputs_filter', mode); } catch (e) {}
  const a = document.getElementById('outputsFilterAll');
  const v = document.getElementById('outputsFilterVideos');
  const p = document.getElementById('outputsFilterPhotos');
  if (a) a.classList.toggle('active', mode === 'all');
  if (v) v.classList.toggle('active', mode === 'videos');
  if (p) p.classList.toggle('active', mode === 'photos');
}
// Apply the persisted filter on first paint so the chip styling
// matches the live `window.outputsFilter` before the user clicks.
document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('outputsFilterAll')) {
    setOutputsFilter(window.outputsFilter || 'all');
  }
  // Same first-paint sync for the main right-pane chip strip — the
  // localStorage value was loaded into `mainOutputsFilter` at script
  // top, but the chip DOM hadn't been built yet, so the .active class
  // is still on All. Re-apply now that the strip exists.
  if (document.getElementById('mainOutputsFilterAll')) {
    _updateMainFilterChips();
  }
});

// Animate button — pre-fills the i2v form with the given still as the
// reference image and the same prompt. Does NOT auto-submit; the user
// keeps the chance to tweak prompt/seed/quality before clicking
// Generate. Reversible (changing the image picker resets it).
async function retryJob(jobId, opts) {
  // Re-submit a failed/cancelled job by its id. Server side endpoint
  // /queue/retry takes the original job's id, copies its params into a
  // fresh queue entry, and returns the new id. Toast on success (the
  // Now/Queue pane will pick the new entry up on the next poll).
  // opts.smaller (SYS-07) asks the server to step quality down one rung
  // and shrink the canvas + roughly halve the length instead of copying
  // the failed job's size verbatim; opts.overrides (VC-08) applies a small
  // allowlisted set of params (quality, frames) — API callers only now.
  if (!jobId) return;
  try {
    const fd = new URLSearchParams();
    fd.set('id', jobId);
    if (opts && opts.smaller) fd.set('smaller', '1');
    if (opts && opts.overrides && Object.keys(opts.overrides).length) {
      fd.set('overrides', JSON.stringify(opts.overrides));
    }
    const r = await fetch('/queue/retry', { method: 'POST', body: fd });
    let data = {};
    try { data = await r.json(); } catch (e) { /* keep empty */ }
    if (!r.ok || !data.ok) {
      // Fleet 2 Nov 2026: a training run whose weights are not downloaded
      // cannot work however often it is retried. Say why and take the user
      // to the Train tab, where Download all is.
      if (data.code === 'train_models') {
        alert(data.error);
        if (typeof workflowSwitch === 'function') workflowSwitch('train');
        return;
      }
      if (data.code === 'pack_missing' && data.what === 'base_models'
          && _videoModelOfferDownloadModal(data.error, { downloading: !!data.downloading })) {
        return;
      }
      alert(T('queue.retry_failed', 'Retry failed: ') + (h3RefsResponseError(data) || ('HTTP ' + r.status)));
      return;
    }
    // Force one immediate poll so the queue badge updates without the
    // 1.5s wait. poll() is idempotent.
    if (typeof poll === 'function') poll();
  } catch (e) {
    alert(T('queue.retry_error', 'Retry error: ') + (e.message || 'unknown'));
  }
}

// Re-run a previously-generated still through HiDream Quality (the
// 12-step + light FBCache recipe). Reads the source's sidecar to pull
// the original prompt + seed + refs, then drives the Image Studio form
// (engine swapped to hidream_quality_inline, n=1) and submits to the
// queue. Used from the photo card hover button.
//
// Why no manual confirmation step: Mr Bizarro's intent is "pick best of 4
// Fast/Medium previews → bake one at Quality" — adding a dialog would
// burn a click for no information. The Image Studio form is left
// pre-filled so the user can tweak + resubmit if they want.
// Which engine the ✦ Quality chip re-runs through. HiDream Quality is the
// recipe the chip was built for, but that engine has been hidden since the
// lab-repo dependency (issue #15) and no install has it: in the week to
// 2026-09-09 the fleet logged 81 "HiDream venv python not found" errors from
// 12 installs — every one of them this chip. So: HiDream when this Mac
// reports it installed AND cached, otherwise Reference Edit — Quality, the
// shipped 40-step engine. Pure, so the test can run it in node.
function remakeQualityEngine(statusMap) {
  const st = (statusMap && typeof statusMap === 'object') ? statusMap : {};
  const hd = st.hidream_quality_inline;
  if (hd && hd.family_installed !== false && hd.cached === true) return 'hidream_quality_inline';
  return 'qwen_edit_high_inline';
}

async function remakeInQuality(payload) {
  if (!payload || !payload.path) {
    if (typeof phosToast === 'function') {
      phosToast('Remake: missing path', { kind: 'danger' });
    }
    return;
  }
  // Pull the source's generation params from its sidecar JSON.
  let sidecar;
  try {
    const r = await fetch('/sidecar?path=' + encodeURIComponent(payload.path));
    if (!r.ok) throw new Error('no sidecar (older output?)');
    sidecar = await r.json();
  } catch (e) {
    if (typeof phosToast === 'function') {
      phosToast(T('queue.remake', 'Remake: ') + (e.message || 'failed to read sidecar'),
                { kind: 'danger' });
    }
    return;
  }
  // Switch to Image Studio mode so the form is visible.
  if (typeof setMode === 'function') setMode('image');

  // Pre-fill the form. Prompt + seed + aspect carry over verbatim.
  // Refs go into the studio's 3-slot model.
  const promptEl = document.getElementById('imgStudioPrompt');
  if (promptEl) promptEl.value = sidecar.prompt || '';
  const seedEl = document.getElementById('imgStudioSeed');
  if (seedEl && sidecar.seed != null) seedEl.value = String(sidecar.seed);
  const nEl = document.getElementById('imgStudioN');
  if (nEl) nEl.value = '1';   // remake just the picked one
  const engineEl = document.getElementById('imgStudioEngine');
  const remakeEngine = remakeQualityEngine(
    (typeof imgStudioEngineStatus === 'function') ? imgStudioEngineStatus() : {});
  if (engineEl) engineEl.value = remakeEngine;
  const aspectEl = document.getElementById('imgStudioAspect');
  if (aspectEl && sidecar.aspect) aspectEl.value = sidecar.aspect;

  // Refs — clear the 3 slots, then re-populate from sidecar.refs.
  if (typeof IMG_STUDIO !== 'undefined' && IMG_STUDIO.refs) {
    for (let i = 0; i < IMG_STUDIO.refs.length; i++) {
      IMG_STUDIO.refs[i] = null;
      if (typeof imgStudioRenderSlot === 'function') imgStudioRenderSlot(i);
    }
    let refs = Array.isArray(sidecar.refs) ? sidecar.refs : [];
    // Reference Edit is image-to-image: a photo made without references
    // (Ideogram, a text-only Qwen) is remade FROM ITSELF, which is what
    // "the same composition at Quality fidelity" means for it.
    if (!refs.length && remakeEngine.startsWith('qwen_edit')) refs = [payload.path];
    // Up to 6 for a MiniMax-H3-Image edit: the slots grow to fit (imgStudioSyncSlots).
    refs = refs.slice(0, Math.max(IMG_STUDIO.refs.length, 6));
    refs.forEach((path, i) => {
      IMG_STUDIO.refs[i] = { path, name: String(path).split('/').pop() };
    });
    refs.forEach((_, i) => {
      if (typeof imgStudioRenderSlot === 'function') imgStudioRenderSlot(i);
    });
  }

  // Refresh validity + estimate UI so the Generate button enables.
  if (typeof imgStudioUpdateValidity === 'function') imgStudioUpdateValidity();
  if (typeof imgStudioUpdateEstimate === 'function') imgStudioUpdateEstimate();
  if (typeof imgStudioRefreshEngineStatus === 'function') imgStudioRefreshEngineStatus();

  // Auto-submit. imgStudioGenerate reads the now-prefilled fields.
  if (typeof imgStudioGenerate === 'function') {
    if (typeof phosToast === 'function') {
      phosToast((remakeEngine === 'hidream_quality_inline'
                   ? T('queue.remaking_in_hidream_quality_12', 'Remaking in HiDream Quality (12-step)')
                   : T('queue.remaking_in_reference_edit_quality', 'Remaking in Reference Edit — Quality (40-step)'))
                + T('queue.watch_recent_photos', ' · watch Recent → Photos'), { kind: 'success' });
    }
    imgStudioGenerate();
  }
}

// Ideogram 4 stores params.prompt as a structured caption JSON string (root
// keys high_level_description / style_description / compositional_deconstruction)
// because mflux reads it from a --prompt-file verbatim. Every UI surface that
// shows a prompt or pre-fills it into a PLAIN box (Animate→i2v, titles) wants a
// readable string, never the raw JSON. Parse it and prefer high_level_description;
// any other engine's plain-text prompt just round-trips unchanged.
function _parseIdeoCaption(s) {
  if (typeof s !== 'string') return null;
  const t = s.trim();
  if (t.charAt(0) !== '{') return null;
  try {
    const o = JSON.parse(t);
    if (o && typeof o === 'object' && typeof o.high_level_description === 'string') return o;
  } catch (_) {}
  return null;
}
function _displayPromptFor(prompt) {
  const cap = _parseIdeoCaption(prompt);
  return cap ? cap.high_level_description : (prompt || '');
}
// Display-only title for a clip/job. SAME RULE as clip_title.display_title()
// (Python, which the server uses to send `title`): a user label wins; else strip
// the H3 scaffolding (field labels, [Shot N], At MM:SS, <d>..</d>, (S1), <Picture N>,
// alignment line), skip a bare style/trigger lead-in, take the first sentence, trim
// to ~60 chars at a word boundary. Never used for stored prompts or file names.
function displayTitle(prompt, label, limit) {
  limit = limit || 60;
  const squash = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  const trim = (t) => {
    if (t.length <= limit) return t;
    let cut = t.slice(0, limit + 1); const sp = cut.lastIndexOf(' ');
    cut = sp >= limit * 0.5 ? cut.slice(0, sp) : t.slice(0, limit);
    return cut.replace(/[ ,;:\-.]+$/, '') + '\u2026';
  };
  const lab = squash(label);
  if (lab) return trim(lab);
  const orig = String(prompt == null ? '' : prompt);
  const clean = (t) => t
    .replace(/^\s*For the target video, at 0(?:\.0+)? seconds[^\n]*\n?/i, ' ')
    .replace(/\b(?:integrated_multimodal_description|overall_soundscape|non_diegetic_music|summary|high_level_description)\s*:/gi, ' ')
    .replace(/\[\s*Shot\s*\d+\s*\]/gi, ' ')
    .replace(/\bAt\s+\d{1,2}:\d{2}(?:\.\d+)?\s*,/gi, ' ')
    .replace(/\(\s*S\d+\s*\)/g, ' ')
    .replace(/<\s*(?:Picture|Image|Audio|Video)\s*\d+\s*>(?:\s*\(from[^)]*\))?/gi, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^[ :;-]+|[ :;-]+$/g, '');
  // A <d> line that ends its sentence, with a capital letter after it, leaves a
  // sentence break (clip_title._drop_dialogue); any other line leaves a space.
  let t = clean(orig.replace(/([\s:,;]*)<d>([\s\S]*?)<\/d>/gi, (m, lead, line, off, s) => {
    const before = clean(s.slice(0, off).replace(/<d>[\s\S]*?<\/d>/gi, ' '));
    const next = s.slice(off + m.length).trimStart().charAt(0);
    const upper = next && next === next.toUpperCase() && next !== next.toLowerCase();
    return (before && /[.!?。！？]["‘’“”'」』]*\s*$/.test(line) && upper) ? '. ' : lead + ' ';
  }));
  if (!t) {
    const inner = [...orig.matchAll(/<d>([\s\S]*?)<\/d>/gi)].map(m => m[1]).join(' ')
      .replace(/^\s*\[[A-Za-z ]+\]\s*/, '');
    t = clean(inner);
  }
  if (!t) return '';
  // 。！？ end a Chinese/Japanese sentence with no space after; a CJK character
  // or Hangul syllable counts twice toward the short-sentence skip
  // (clip_title._SENT_SPLIT, _width).
  const sents = t.split(/(?<=[.!?])\s+|(?<=[。！？])(?![。！？」』”’"'）)])\s*/).map(x => x.trim()).filter(Boolean);
  const width = (x) => x.length + (x.match(/[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]/g) || []).length;
  const styleLead = /^(?:live-action(?:-style [a-z]+)?|cinematic|animated|photorealistic|vintage film|warm film look|film look)\s*,\s*/i;
  const styleOnly = /(?:shot on [A-Za-z0-9 ]{2,20}|film look|film grain|vhs look|tape damage|tape recording)$/i;
  const trigger = /^[A-Za-z]*\d[A-Za-z0-9_]*\s*,|^[a-z0-9_]*trn\s*,/i;
  let first = '';
  for (let i = 0; i < sents.length; i++) {
    let c = sents[i].replace(/[.!?。！？]+$/, '');
    while (styleLead.test(c)) c = c.replace(styleLead, '');
    c = c.replace(trigger, '').trim();
    if (i < sents.length - 1 && (styleOnly.test(c) || width(c) < 12)) continue;
    first = c; break;
  }
  first = first || sents[0].replace(/[.!?。！？]+$/, '');
  if (first && first[0] === first[0].toLowerCase() && first[0] !== first[0].toUpperCase()) first = first[0].toUpperCase() + first.slice(1);
  return trim(first);
}
// Title for a job/output row: the server's `title` when it sent one, else derived here.
function rowTitle(r, prompt, label) {
  return (r && r.title) || displayTitle(prompt, label);
}
// Friendly engine label from the internal token stamped on image jobs
// (params.engine = "mflux/ideogram" etc.). Falls back to the raw token.
function _imgEngineLabel(token) {
  const map = {
    'flux3': T('queue.flux_3_klein_by_black', 'FLUX 3 Klein by Black Forest Labs'),
    'h3image': 'MiniMax-H3-Image', 'h3-image': 'MiniMax-H3-Image',
    'mflux/ideogram': 'Ideogram 4', 'ideogram46': T('queue.ideogram_46_dev', 'Ideogram 4.6 Dev'), 'mflux/hidream': 'HiDream',
    'mflux/qwen_edit': 'Qwen-Edit', 'mflux/flux2': 'FLUX.2', 'mflux': 'mflux'
  };
  return map[token] || (token || 'image');
}

function animateFromPhoto(payload) {
  if (!payload || !payload.path) return;
  // Leave the Studio/Ideogram workflow first — otherwise body[data-workflow]
  // stays "studio" and its CSS keeps the video form (#genForm) hidden, so
  // setMode('i2v') alone would look like nothing happened. Back to Video.
  if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  // Switch to i2v mode (pill + form fields). setMode('i2v') hides the
  // Studio pane, shows the video form, and applies the i2v-specific
  // dropdown selection.
  setMode('i2v');
  // Use the existing image picker helper so the preview tile updates
  // alongside the hidden form field. Pass snapAspect:false to keep
  // whatever aspect the user already had selected (matches loadParams).
  // A framed shot from Image Studio brings its own shape: nothing is cropped.
  if (typeof pickerSetImage === 'function') {
    pickerSetImage('image', payload.path, { snapAspect: payload.framed === true });
  } else {
    document.getElementById('image').value = payload.path;
  }
  // `ownWords`: the words belong to this picture, even when there are none. The last shot's line stayed under the next one.
  if (payload.prompt || payload.ownWords) {
    document.getElementById('prompt').value = payload.prompt || '';
  }
  // Automatically carry over placed Image Studio 2.0 character(s) & connected voice
  // so characters like Bizarro immediately speak in their own voice (no manual Re-Voice!).
  const castIds = Array.isArray(payload.character_ids) && payload.character_ids.length
    ? payload.character_ids
    : (payload.character_id ? [payload.character_id] : []);
  if (castIds.length) {
    if (typeof applyCharacterSelections === 'function') {
      applyCharacterSelections(castIds);
    } else if (typeof selectManualCharacter === 'function' && payload.character_id) {
      selectManualCharacter(payload.character_id);
    }
  }
  if (payload.voice_id || castIds.length) {
    const noVoice = document.getElementById('noVoice');
    if (noVoice) noVoice.checked = false;
    const renderVoice = document.getElementById('renderVoice');
    if (renderVoice) {
      const targetVoice = payload.voice_id || 'inherit';
      if (Array.from(renderVoice.options || []).some(o => o.value === targetVoice)) {
        renderVoice.value = targetVoice;
      } else {
        renderVoice.value = 'inherit';
      }
    }
    if (typeof voicesSyncRenderField === 'function') voicesSyncRenderField();
  }
  // Scroll the form pane to the top so the image picker + prompt are
  // immediately visible.
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;
  if (typeof updateDerived === 'function') updateDerived();
  if (typeof updateCustomizeSummary === 'function') updateCustomizeSummary();
}

// Format render duration for the gallery card sub-line. Falls back to
// the time-of-day when the sidecar is missing (older outputs that
// pre-date the elapsed_sec field, or outputs whose sidecar got
// deleted) so the slot is never empty.
function _outputDurationLabel(o) {
  if (outputKind(o) === 'audio' && o.clip_sec != null) return _humanDuration(o.clip_sec);
  // Lead with what the file IS (its length), then how long it took, labeled.
  // "1 h 20 m" alone on a 10-second clip read as a broken duration
  // (Mr Bizarro 2026-08-10: "preview is not accurate") — same confusion as
  // the 2026-05-21 mtime incident, opposite direction. Numbers get names.
  const clip = (o && typeof o.clip_sec === 'number' && o.clip_sec > 0)
    ? (o.clip_sec >= 60 ? `${Math.floor(o.clip_sec / 60)}m ${Math.round(o.clip_sec % 60)}s clip`
                        : `${Math.round(o.clip_sec)}s clip`)
    : null;
  const s = (o && typeof o.elapsed_sec === 'number') ? o.elapsed_sec : null;
  if (clip && s != null) return `${clip} · ${_fmtRenderTime(s)}`;
  if (clip) return clip;
  if (s == null) {
    // No render-elapsed in sidecar — show a relative timestamp instead
    // of HH:MM, which looked like a render duration and was confusing
    // (Mr Bizarro 2026-05-21: pointed at a "21:19" label that looked
    // like a 21-minute render but was actually the file's wall-clock
    // mtime). Empty card is better than misleading.
    return (o && o.mtime && typeof _relTimeFromMtime === 'function')
      ? _relTimeFromMtime(o.mtime) : '—';
  }
  return _fmtRenderTime(s);
}

function _fmtRenderTime(s) {
  if (s < 60)    return `rendered ${Math.round(s)} s`;
  if (s < 3600)  return `rendered ${Math.floor(s / 60)} m ${Math.round(s % 60)} s`;
  return `rendered ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} m`;
}

// A song's card reads like a song, not a file: the title it was given (or the
// name minus the timestamp), and a chip for what it is — a new take, a
// re-recording, a restyle, a cover. Everything else keeps its filename.
function _songCardName(o) {
  const m = o && o.music;
  if (!m) return escapeHtml(o.name);
  const title = m.title || o.name.replace(/\.wav$/i, '').replace(/^music_(?:ace_)?\d{8}_\d{6}_/, '').replace(/_/g, ' ');
  const chip = m.variation ? ({take: 'take', sound: 're-roll', restyle: 'restyle'}[m.variation] || m.variation)
             : m.cover ? 'cover' : '';
  return `${escapeHtml(title)}${chip ? ` <span class="song-badge">${chip}</span>` : ''}`;
}

// VC-36: the card's primary line — a filename ("integrated_multimodal_d…")
// tells nobody anything; a prompt does. Songs keep their own naming
// (_songCardName reads the title Music Studio gave it); everything else
// prefers the server's prompt snippet (list_outputs' `prompt` field, VC-36),
// falling back to the filename only when there isn't one (an older render,
// or a file with no sidecar).
function _cardTitleText(o) {
  if (o && o.music) return _songCardName(o);
  const p = rowTitle(o, (o && o.prompt || '').trim(), '');
  if (!p) return escapeHtml(o.name);
  return escapeHtml(p);
}

// VC-36: the "Balanced · 1280×720" / "t2v · 1280×720" chip row — quality
// and delivered size for an LTX clip, tier label and spec for an H3 one.
// Reads only fields already in the /status payload (o.quality/o.frames,
// VC-18/37's lift; o.h3_tier, already lifted) plus BOOT/H3's own tables —
// no extra request per card.
// Codex UI-9: /poster answers `immutable, max-age=7d` (right for a given
// source), but its URL carried only the path — so a clip replaced at the same
// path kept its OLD thumbnail in the browser for up to a week while playback
// showed the new one. The URL now carries the source's version: the same
// mtime stamp the server puts on o.url (`&v=`) plus the byte size, i.e. the
// same (mtime, size) the server's own poster cache is keyed on.
function _posterVersionQuery(o) {
  const m = String((o && o.url) || '').match(/[?&]v=([^&]+)/);
  const mb = o ? Number(o.size_mb) : NaN;
  const parts = [];
  if (m) parts.push(m[1]);
  if (isFinite(mb) && mb > 0) parts.push(String(Math.round(mb * 1048576)));
  return parts.length ? '&v=' + encodeURIComponent(parts.join('-')) : '';
}

// Codex UI-8 / EST-12: the size is the FILE's (list_outputs reads it from the
// mp4 header), never the quality preset's or H3 tier's default canvas — those
// labelled a square, portrait, native-export or Sharp-exported clip with the
// preset's landscape delivery size. Unknown dimensions print no size at all.
// "Pro speed · saved ~N min": only from the sidecar's receipt (write_sidecar stamps it when a Pro speed profile ran).
// A Free render has no receipt and no chip; nothing here estimates or nags.
function _proSpeedChip(o) {
  const p = o && o.pro;
  if (!p || !(Number(p.saved_sec) > 0)) return '';
  const m = Math.round(Number(p.saved_sec) / 60);
  const txt = m >= 1 ? `Pro speed · saved ~${m} min` : `Pro speed · saved ~${Math.round(Number(p.saved_sec))} s`;
  return `<span class="pro-chip" title="Ran the ${escapeHtml(String(p.profile || 'Pro'))} profile: ${escapeHtml(String(Math.round(p.elapsed_sec)))} s instead of ~${escapeHtml(String(Math.round(p.free_equivalent_sec)))} s on the Free path (${escapeHtml(String(p.speedup))}×, measured on ${escapeHtml(String(p.measured_on || 'the reference Mac'))})">${txt}</span>`;
}
function _cardModeSizeChip(o) {
  const bits = [];
  // Voice jobs carry an internal mode word; show the feature's name instead.
  if (o && o.mode) bits.push((typeof voicesJobLabel === 'function' && voicesJobLabel(o.mode)) || o.mode);
  const w = o ? Number(o.width) : 0, h = o ? Number(o.height) : 0;
  if (w > 0 && h > 0) bits.push(`${w}×${h}`);
  return bits.join(' · ');
}
// The default tier's own priced cell (VC-28 stamps exactly one "is_default"
// entry) — the ETA SYS-16's "Make your first clip" card quotes, reused rather
// than re-derived so the card can never disagree with the Quality chips.
// (4.17: VC-41's separate empty-gallery card was folded into SYS-16's — one
// first-run card, in the form, with this Mac's price on it.)
function _firstRunEta() {
  try {
    const tiers = ((BOOT.ltx || {}).tiers) || [];
    const q = (BOOT.first_clip || {}).quality || 'balanced';
    const cell = tiers.find(t => t.key === `${q}_5s`) || tiers.find(t => t.is_default) || tiers.find(t => t.key === 'balanced_5s');
    if (!cell) return '';
    const fr = cell.fleet_range;
    return (fr && fr.eta_range) || cell.eta_range || cell.eta || '';
  } catch (e) { return ''; }
}

function renderCarousel() {
  const el = document.getElementById('carousel');
  const visible = filteredMainOutputs();
  // Music Studio: songs are listed like songs — a list with cover art, a
  // play button and a ⋯ menu — not a grid of thumbnails there is nothing to
  // thumbnail. Any other filter gets the grid it always had.
  el.classList.toggle('song-list', mainOutputsFilter === 'audio');
  if (mainOutputsFilter === 'audio' && visible.length && typeof renderSongList === 'function') {
    renderSongList(el, visible);
    fitStagePlayer();
    return;
  }
  if (!visible.length) {
    const q = (typeof outputsQueryText === 'function') ? outputsQueryText() : '';
    const msg = q ? (T('queue.no_matches_for', 'No matches for \u201c') + escapeHtml(q) + '\u201d.')
              : mainOutputsFilter === 'photos' ? T('queue.no_photo_outputs_yet', 'No photo outputs yet.')
              : mainOutputsFilter === 'audio' ? T('queue.no_audio_outputs_yet_write', 'No audio outputs yet — write a song in Audio → Compose.')
              : mainOutputsFilter === 'videos' ? T('queue.no_video_outputs_yet', 'No video outputs yet.')
              : T('queue.no_outputs_in_this_view', 'No outputs in this view yet.');
    // VC-40: this used to be a plain glowing blue dot (.empty-msg::before)
    // - no motion, but blue + glow + alone above the text reads as a
    // stuck spinner, especially on a first boot with nothing else on
    // screen to contradict it. A real icon, picked for the view the user
    // is actually looking at, reads as "empty" instead of "loading".
    const icon = q ? 'ph-magnifying-glass'
               : mainOutputsFilter === 'photos' ? 'ph-image'
               : mainOutputsFilter === 'audio' ? 'ph-music-notes'
               : 'ph-film-strip';
    el.innerHTML = `<div class="empty-msg">`
      + `<svg class="ph empty-msg-icon" aria-hidden="true"><use href="#${icon}"/></svg>`
      + `<div>${msg}</div></div>`;
    fitStagePlayer();
    return;
  }
  // PERF: cap rendered DOM cards. The auto-fetch (d29de9c) started
  // landing the full /outputs list (~600+ entries) into the carousel
  // on first poll, which made Chrome hold the entire DOM tree resident
  // — Mr Bizarro saw ~10 GB Chrome RSS + 62 GB swap during renders
  // (2026-05-20). 108d41b deferred video metadata fetches via
  // IntersectionObserver but didn't shrink the DOM itself.
  //
  // Cap at CAROUSEL_RENDER_CAP visible cards (240 — generous for normal
  // scroll, ~94% smaller than the 658-card worst case). When more
  // exist, append a "Show N more" button at the end. Click bumps the
  // cap by another batch and re-renders. The cap is per-render — it
  // resets to default when the filter changes or new outputs land.
  const CAROUSEL_RENDER_CAP = 240;
  const _renderLimit = window._carouselRenderLimit || CAROUSEL_RENDER_CAP;
  const _visibleSlice = visible.slice(0, _renderLimit);
  const _hiddenCount = visible.length - _visibleSlice.length;
  el.innerHTML = _visibleSlice.map(o => {
    const pathAttr = escapeHtml(JSON.stringify(o.path));
    const isPhoto = outputKind(o) === 'image';
    const isAudio = outputKind(o) === 'audio';
    // Thumbnail markup branches on kind. Photos use <img> directly with
    // the same /image?path=… cache-bust URL the server stamped.
    //
    // VC-31/36: video cards used to BE a live <video preload="metadata">
    // seeked to 2.5s — with a large library the first paint was black
    // cards while each clip's moov atom downloaded (hundreds of KB per
    // card, 586 of them saturating the browser's 6-connection limit; a
    // click-to-play then queued behind ~580 thumbnail fetches and looked
    // "stuck"). Now a plain <img> pointed at /poster?path=… — one cached
    // ffmpeg-extracted JPEG frame per clip (_ensure_video_poster,
    // generated once on first request, served from disk after that).
    // loading="lazy" alone now does the deferred-fetch job the old
    // data-src + IntersectionObserver dance existed for — no observer to
    // wire up or clean up.
    const thumbHtml = isAudio
      ? `<span class="music-card-note" aria-hidden="true">♪</span><audio class="train-voice-audio music-card-player" controls preload="metadata" src="${escapeHtml(o.url)}" onclick="event.stopPropagation()"></audio>`
      : isPhoto
      ? `<img class="car-thumb" src="${_thumbUrl(o.url, 480)}" alt="${escapeHtml(o.name)}" loading="lazy">`
      : `<img class="car-thumb" src="/poster?path=${encodeURIComponent(o.path)}${_posterVersionQuery(o)}" alt="${escapeHtml(o.name)}" loading="lazy">`;
    // Per-card actions (revealed on hover) — kept deliberately minimal:
    //   * Photos get a small "Animate" chip (turns the still into i2v).
    //   * Everything gets a delete (×) chip.
    // The previous Hide + Extend buttons were dropped per Mr Bizarro:
    //   - Hide was useless (clutter, never used in practice).
    //   - Extend wasn't practical on Mac.
    // Folder-reveal moved to a global button in the carousel header.
    const animateArgs = escapeHtml(JSON.stringify({path: o.path, prompt: ''}));
    const animateChip = isPhoto
      ? `<button class="card-action card-action-photo" type="button"
                 title="${TA('queue.pre_fill_i2v_with_this', 'Pre-fill i2v with this image (does not auto-submit)')}"
                 onclick="event.stopPropagation(); animateFromPhoto(${animateArgs})">${T('queue.animate', 'Animate')}</button>`
      : '';
    // Remake-in-Quality chip — only on photos that have a sidecar (we need the
    // original prompt + seed + refs to re-run). Pre-fills the Image Studio
    // form with the source's exact params, swaps the engine to
    // hidream_quality_inline, sets n=1, and auto-submits. Useful flow:
    // generate 4 candidates in Fast/Medium, pick the best, hit ✦ to bake the
    // same composition at Quality fidelity.
    const remakeArgs = escapeHtml(JSON.stringify({path: o.path}));
    const remakeChip = (isPhoto && o.has_sidecar)
      ? `<button class="card-action card-action-photo" type="button"
                 title="${TA('queue.re_run_this_prompt_seed', 'Re-run this prompt + seed + refs at Quality (auto-submits)')}"
                 onclick="event.stopPropagation(); remakeInQuality(${remakeArgs})">${T('queue.quality', '✦ Quality')}</button>`
      : '';
    // Upscale & Face Fix lives on the big player only (owner 2026-09-17: on the
    // thumbnails it was clutter).
    // Codex UI-5: the card's Enter/Space handler answers only for the CARD
    // itself (target === currentTarget). Keydown bubbles, so without that
    // guard Enter on a focused Info/Trash/Animate button — or Space on the
    // audio card's own controls — selected the card and preventDefault()
    // cancelled the button's own activation.
    return `
    <div class="car-card${o.path === activePath ? ' active' : ''}"
         data-path="${escapeHtml(o.path)}" onclick="selectOutput(${pathAttr})"
         role="button" tabindex="0" aria-label="${escapeHtml(o.name)} — select"
         onkeydown="if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();selectOutput(${pathAttr});}">
      <div class="car-thumb-wrap">
        ${thumbHtml}
        ${addSoundOffer(o) === 'run'
          ? `<button class="car-add-sound" type="button"
                     title="${TA('queue.this_clip_has_no_sound', 'This clip has no sound. Hailuo H3 can make sound for it — the picture stays exactly as it is.')}"
                     onclick="event.stopPropagation(); addSoundFromCard(${pathAttr})"><svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>${T('queue.no_sound_add_sound', 'No sound · Add sound')}</button>`
          : ''}
        ${o.has_sidecar
          ? `<button class="car-info-btn" type="button" title="${TA('queue.show_generation_info', 'Show generation info')}"
                     onclick="event.stopPropagation(); openOutputInfoModal(${pathAttr})"><svg class="ph" aria-hidden="true"><use href="#ph-info"/></svg></button>`
          : ''}
        <div class="card-chrome">
          ${remakeChip}
          ${animateChip}
          ${isAudio ? `<button class="card-action card-action-photo" type="button" aria-haspopup="menu" title="${TA('queue.use_this_audio_for_lip', 'Use this audio for Lip-sync, a Music video, a video soundtrack or a cover (nothing renders until you press Generate)')}" onclick="event.stopPropagation();openAudioUseMenu(event, ${pathAttr})">${T('queue.use', 'Use…')}</button>` : ''}
          <button class="card-action card-action-danger" type="button" title="${TA('queue.move_this_file_to_the', 'Move this file to the Trash — asks first')}"
                  onclick="event.stopPropagation(); deleteOutput(${pathAttr})"><svg class="ph" aria-hidden="true"><use href="#ph-trash-simple"/></svg></button>
        </div>
      </div>
      <div class="info">
        <div class="name" dir="auto" title="${escapeHtml(o.prompt || o.name)}">${_cardTitleText(o)}</div>
        <div class="sub" title="${TA('queue.render_time_file_size', 'Render time · file size')}">
          ${o.sb ? `<span class="badge sb-badge" title="Shot ${o.sb.n} of a storyboard — click to open it"
                 onclick="event.stopPropagation(); sbOpenFromClip('${escapeHtml(o.sb.id)}')">S${String(o.sb.n).padStart(2,'0')}</span> · ` : ''}${_outputDurationLabel(o)} · ${o.size_mb.toFixed(1)} MB
        </div>
        ${(() => { const chip = _cardModeSizeChip(o), pro = _proSpeedChip(o); return chip || pro ? `<div class="card-chip-row">${escapeHtml(chip)}${pro}</div>` : ''; })()}
      </div>
    </div>`;
  }).join('');
  // Append the "Show more" trailer when the render was capped. Each
  // click bumps the cap by another full batch (240 cards), so users
  // with thousands of outputs still pay only ~240 cards' worth of DOM
  // per page-load by default. The trailer's onclick is inline so we
  // don't need a separate listener wiring step.
  if (_hiddenCount > 0) {
    el.insertAdjacentHTML('beforeend',
      `<div class="carousel-more-trailer" style="grid-column:1/-1;display:flex;justify-content:center;padding:14px 8px 6px;">
         <button type="button" class="ghost-btn" onclick="window._carouselRenderLimit=(window._carouselRenderLimit||${CAROUSEL_RENDER_CAP})+${CAROUSEL_RENDER_CAP};renderCarousel();">
           Show ${Math.min(_hiddenCount, CAROUSEL_RENDER_CAP)} more · ${_hiddenCount} hidden
         </button>
       </div>`);
  }
  // VC-31: video thumbnails are plain <img loading="lazy"> now (see
  // thumbHtml above) — the IntersectionObserver + data-src promotion this
  // block used to do for live <video> elements has nothing left to do.
  fitStagePlayer();
}

// Relative-time helper for the player overlay meta line. Takes the
// server's "YYYY-MM-DD HH:MM:SS" mtime string and returns a humanlike
// "2 min ago" / "3 h ago" / "yesterday" so the meta strip carries
// recency info without forcing the user to do date math.
function _relTimeFromMtime(mtime) {
  if (!mtime) return '';
  // Treat the server timestamp as local time (it's the panel host's
  // wall clock). Date parses "YYYY-MM-DD HH:MM:SS" inconsistently
  // across browsers, so re-format to ISO-with-T which all engines
  // accept as local.
  const iso = String(mtime).replace(' ', 'T');
  const t = new Date(iso).getTime();
  if (!isFinite(t)) return mtime;
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 45)    return T('queue.just_now', 'just now');
  if (i18nLang() !== 'en') return i18nAgo(sec);
  if (sec < 90)    return T('queue.1_min_ago', '1 min ago');
  if (sec < 3600)  return Math.round(sec / 60) + T('queue.min_ago', ' min ago');
  if (sec < 5400)  return T('queue.1_h_ago', '1 h ago');
  if (sec < 86400) return Math.round(sec / 3600) + T('queue.h_ago', ' h ago');
  if (sec < 172800) return 'yesterday';
  return Math.round(sec / 86400) + T('queue.d_ago', ' d ago');
}

// Helper — look up an output entry by path across BOTH the polled
// top-60 (currentOutputs) and the older pool loaded via /outputs (when
// Show all or the auto-fetch has fired). Three callers needed this
// after d29de9c started surfacing older photos automatically — without
// it they hit the currentOutputs-only path, which returns undefined
// for any older entry and falls through to broken codepaths:
// - selectOutput: falls back to /file?path=, wraps a PNG in <video>,
//   browser stalls trying to play a still image as video (the "super
//   slow preview" report immediately after d29de9c shipped).
// - openExpandLightbox: bails out, lightbox never opens.
// - animateActive: animates with no sidecar prompt for older photos.
function findOutputByPath(path) {
  let o = currentOutputs.find(x => x.path === path);
  if (!o && window._olderOutputs && window._olderOutputs.length) {
    o = window._olderOutputs.find(x => x.path === path);
  }
  return o || null;
}
// Persistent stage mute (fuschichou, Pinokio, 2026-09-01). Every finished
// render lands in a FRESH <video> element, so muting via the native control
// only ever silenced that one clip — the next overnight completion started
// audible again. The native mute button is the toggle; this makes it stick:
// each new stage/lightbox video starts in the last chosen state, and any
// mute/unmute the user makes is written back.
const STAGE_MUTE_KEY = 'ph_stage_muted';
function _stageMutePreferred() {
  try { return localStorage.getItem(STAGE_MUTE_KEY) === '1'; } catch (e) { return false; }
}
const STAGE_VOLUME_KEY = 'ph_stage_volume';
function _stageVolumePreferred() {
  try {
    const v = parseFloat(localStorage.getItem(STAGE_VOLUME_KEY));
    return isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  } catch (e) { return 1; }
}
function _wireStageMutePersistence(video) {
  if (!video) return;
  video.muted = _stageMutePreferred();
  try { video.volume = _stageVolumePreferred(); } catch (e) {}
  video.addEventListener('volumechange', () => {
    try {
      localStorage.setItem(STAGE_MUTE_KEY, video.muted ? '1' : '0');
      localStorage.setItem(STAGE_VOLUME_KEY, String(video.volume));
    } catch (e) {}
  });
}

// ---- THE VIEWER'S OWN PLAY BAR ------------------------------------------------
// Owner, 6 Nov (testing 5.0.1): the full-screen viewer's volume slider floated in
// the video's top-right corner - "the most annoying place possible... it should
// be in the bar". That slider was the browser's own control, which we cannot
// move. The viewer (the stage player and the full-screen lightbox) now draws its
// own bar under the picture: play, seek, time, and a speaker with a slider that
// opens on hover or click. M mutes (shortcuts.js, `player.mute`).
function _vbFmt(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
const _VB_ICON_PLAY = '<svg class="ph" aria-hidden="true"><use href="#ph-play-fill"/></svg>';
const _VB_ICON_PAUSE = '<svg class="ph" aria-hidden="true"><use href="#ph-pause-fill"/></svg>';
const _VB_ICON_SPEAKER = '<svg class="ph" viewBox="0 0 256 256" aria-hidden="true"><path d="M144 48v160l-56-44H40V92h48z" fill="currentColor"/><path d="M176 96a40 40 0 0 1 0 64M200 72a72 72 0 0 1 0 112" fill="none" stroke="currentColor" stroke-width="14" stroke-linecap="round"/></svg>';
const _VB_ICON_MUTED = '<svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>';

function viewerBarMute(video, force) {
  if (!video) return false;
  const want = (typeof force === 'boolean') ? force : !(video.muted || video.volume === 0);
  video.muted = want;
  if (!want && video.volume === 0) { try { video.volume = 0.6; } catch (e) {} }
  return want;
}

// Returns the bar element; the caller puts it in the DOM next to the video.
function buildViewerBar(video) {
  const bar = document.createElement('div');
  bar.className = 'vbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', T('queue.video_controls', 'Video controls'));
  bar.innerHTML =
    '<button type="button" class="vb-btn vb-play" aria-label="Play" title="Play / pause (Space)"></button>'
    + '<input type="range" class="vb-seek" min="0" max="1000" step="1" value="0" aria-label="Seek">'
    + '<span class="vb-time" aria-live="off">0:00 / 0:00</span>'
    + '<span class="vb-vol">'
    +   '<button type="button" class="vb-btn vb-mute" aria-label="Mute" title="Mute / unmute (M)"></button>'
    +   '<input type="range" class="vb-volume" min="0" max="100" step="1" value="100" aria-label="Volume">'
    + '</span>';
  const play = bar.querySelector('.vb-play');
  const seek = bar.querySelector('.vb-seek');
  const time = bar.querySelector('.vb-time');
  const vol = bar.querySelector('.vb-vol');
  const mute = bar.querySelector('.vb-mute');
  const slider = bar.querySelector('.vb-volume');
  let seeking = false, openTimer = null;
  const paintPlay = () => {
    play.innerHTML = video.paused ? _VB_ICON_PLAY : _VB_ICON_PAUSE;
    play.setAttribute('aria-label', video.paused ? T('queue.play', 'Play') : T('queue.pause', 'Pause'));
    bar.classList.toggle('is-paused', video.paused);
  };
  const paintTime = () => {
    const d = video.duration;
    if (!seeking && isFinite(d) && d > 0) seek.value = String(Math.round(video.currentTime / d * 1000));
    time.textContent = _vbFmt(video.currentTime) + ' / ' + _vbFmt(d);
  };
  const paintVol = () => {
    const silent = video.muted || video.volume === 0;
    mute.innerHTML = silent ? _VB_ICON_MUTED : _VB_ICON_SPEAKER;
    mute.setAttribute('aria-label', silent ? T('queue.unmute', 'Unmute') : T('queue.mute', 'Mute'));
    vol.classList.toggle('is-muted', silent);
    slider.value = String(silent ? 0 : Math.round(video.volume * 100));
  };
  play.addEventListener('click', () => {
    window._stagePlaybackIntentAt = Date.now();
    if (video.paused) { const p = video.play(); if (p && p.catch) p.catch(() => {}); } else video.pause();
  });
  seek.addEventListener('input', () => {
    seeking = true;
    const d = video.duration;
    if (isFinite(d) && d > 0) video.currentTime = d * (parseFloat(seek.value) / 1000);
  });
  const endSeek = () => { seeking = false; };
  seek.addEventListener('change', endSeek);
  seek.addEventListener('pointerup', endSeek);
  seek.addEventListener('pointercancel', endSeek);
  seek.addEventListener('blur', endSeek);
  bar.addEventListener('click', (e) => e.stopPropagation());
  mute.addEventListener('click', () => {
    viewerBarMute(video);
    vol.classList.add('open');
    clearTimeout(openTimer);
    openTimer = setTimeout(() => vol.classList.remove('open'), 2500);
  });
  slider.addEventListener('input', () => {
    const v = parseFloat(slider.value) / 100;
    video.volume = v;
    video.muted = v === 0;
  });
  video.addEventListener('play', paintPlay);
  video.addEventListener('pause', paintPlay);
  video.addEventListener('timeupdate', paintTime);
  video.addEventListener('loadedmetadata', paintTime);
  video.addEventListener('durationchange', paintTime);
  video.addEventListener('volumechange', paintVol);
  video.addEventListener('click', () => play.click());
  paintPlay(); paintTime(); paintVol();
  return bar;
}

// The stage player: the bar lies over the bottom of the picture (it fades in on
// hover and stays while paused).
function attachStageViewerBar(video) {
  if (!video || !video.parentNode) return null;
  video.removeAttribute('controls');
  const bar = buildViewerBar(video);
  bar.classList.add('vbar-stage');
  video.insertAdjacentElement('afterend', bar);
  let ro = null;
  const syncCompact = () => {
    if (!bar.isConnected) {
      if (ro) ro.disconnect();
      return;
    }
    const w = bar.clientWidth;
    if (w > 0) bar.classList.toggle('is-compact', w < 340);
  };
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(syncCompact);
    ro.observe(bar);
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncCompact);
  else syncCompact();
  return bar;
}
// The full-screen viewer: the picture and the bar are one column.
function attachLightboxViewerBar(video) {
  if (!video || !video.parentNode) return null;
  video.removeAttribute('controls');
  const box = document.createElement('div');
  box.className = 'vbox-lb';
  video.parentNode.insertBefore(box, video);
  box.appendChild(video);
  const bar = buildViewerBar(video);
  bar.classList.add('vbar-lb');
  box.appendChild(bar);
  return bar;
}
function viewerVideo() {
  const lb = document.getElementById('expandLightbox');
  if (lb && lb.style.display === 'flex') return lb.querySelector('video');
  return document.querySelector('#playerWrap video');
}

function stageMayAutoSelectOutput() {
  return !activePath && !window._liveStageOwnsPlayer;
}

// ---- THE PLAYER NEVER PUSHES THE OUTPUTS OFF SCREEN -------------------------
// Reported from a 1080p monitor (Pinokio, 2026-09-25): "video generations that
// are square or more widescreen push down the outputs pane so far that it goes
// out of view" - the thumbnails and their delete buttons were unreachable
// until Pinokio's window was made narrower. The player was sized from the
// column's WIDTH (`width:100%` + `aspect-ratio`), so a square clip in a
// ~1000 px column asked for a ~1000 px-tall player on a ~940 px page, and the
// stage pane (overflow:hidden) cut the gallery off below it.
//
// The rule now: the Outputs pane always keeps its header (filters, search) and
// one whole row of cards; the player takes what is left and SCALES DOWN inside
// it, keeping the clip's own shape. `fitStagePlayer` measures that height off
// the laid-out page (stage pane minus every other visible row minus the pane's
// own chrome and first card row) and hands it to CSS as `--player-max-h`; the
// CSS turns it into a width through `--media-ar`, so nothing is stretched.
// Where there was already room - a 16:9 clip on a big screen - the cap is
// larger than the clip and nothing changes. Stacked (one-column, <=900 px)
// layouts scroll, so the variable is removed there and the CSS fallback holds.
// `test_outputs_layout_geometry.py` measures all of this in a real browser.
const PLAYER_MIN_H = 180;          // below this the player is a postage stamp
const STAGE_PLAYER_H_SCALE = 0.92; // ~8% off stage player max height for lower overlay
// A song shows a hero, not a picture: a 180 px cover in 32 px of padding with
// the title and a Play button beside it. It has no shape of its own, so its
// surface keeps the column's width and gets a HEIGHT: never under what the
// hero needs, never over the 16:9 it had before (Codex review, 4.16.2).
const SONG_HERO_MIN_H = 260;
const PLAYER_SIDE_ACTIONS_MIN = 200;  // px of free column beside the player

function setStageAspect(surface, w, h) {
  if (!surface) return;
  if (!(w > 0) || !(h > 0)) { clearStageAspect(surface); return; }
  surface.style.setProperty('--media-aspect', `${w} / ${h}`);
  surface.style.setProperty('--media-ar', String(Math.round((w / h) * 10000) / 10000));
  surface.removeAttribute('data-song');      // media with a shape is not a song hero
  if (h > w) surface.setAttribute('data-orient', 'vertical');
  else surface.removeAttribute('data-orient');
  fitStagePlayer();
}
function clearStageAspect(surface) {
  if (!surface) return;
  surface.removeAttribute('data-orient');
  surface.style.removeProperty('--media-aspect');
  surface.style.removeProperty('--media-ar');
  fitStagePlayer();
}

let _stageFitRaf = 0;
function fitStagePlayer() {
  if (_stageFitRaf) return;
  _stageFitRaf = requestAnimationFrame(() => { _stageFitRaf = 0; _fitStagePlayerNow(); });
}
function _fitStagePlayerNow() {
  const surface = document.querySelector('.stage-pane > .player-surface');
  if (!surface) return;
  const stage = surface.parentElement;
  const wrap = stage.querySelector(':scope > .carousel-wrap');
  const car = document.getElementById('carousel');
  const setVar = (v) => {
    const cur = surface.style.getPropertyValue('--player-max-h');
    if (v == null) { if (cur) surface.style.removeProperty('--player-max-h'); }
    else if (cur !== v) surface.style.setProperty('--player-max-h', v);
  };
  const layout = stage.parentElement;
  const stacked = !layout || getComputedStyle(layout).gridTemplateColumns
    .trim().split(/\s+/).length < 2;
  // Nothing to protect (storyboard, the Ideogram canvas, the Editor) or a
  // layout that scrolls: hand the player back to the CSS fallback.
  if (stacked || !wrap || !car || wrap.getClientRects().length === 0
      || surface.getClientRects().length === 0) {
    setVar(null);
    stage.style.removeProperty('--outputs-min-h');
    surface.removeAttribute('data-fit');
    return;
  }
  const cs = getComputedStyle(stage);
  const gap = parseFloat(cs.rowGap) || 0;
  let avail = stage.clientHeight - (parseFloat(cs.paddingTop) || 0)
            - (parseFloat(cs.paddingBottom) || 0);
  let rows = 0;
  for (const el of stage.children) {
    if (!el.getClientRects().length) continue;             // display:none / hidden
    const s = getComputedStyle(el);
    if (s.position === 'absolute' || s.position === 'fixed') continue;
    rows += 1;
    if (el === surface || el === wrap) continue;
    // Priced at its CONTENT height: the song card is the one row that can
    // scroll inside itself, so if this leaves too little it is the card that
    // shrinks (CSS), never the gallery and never the hero below its minimum.
    avail -= Math.max(el.offsetHeight, el.scrollHeight) + (parseFloat(s.marginTop) || 0)
           + (parseFloat(s.marginBottom) || 0);
  }
  avail -= gap * Math.max(0, rows - 1);
  // The Outputs pane's own chrome (padding, border, the header row, the song
  // bar when it is up) is everything in it that is not the scrolling grid, so
  // it is measured the same way whether the pane is squeezed or not.
  const chrome = wrap.offsetHeight - car.offsetHeight;
  const first = car.firstElementChild;
  // +4: the active ring and the hover lift draw outside the card's box.
  const row = first ? first.offsetHeight + 4 : 150;
  // The same number is the pane's own floor, so a row that can shrink (the
  // song card, which scrolls) gives way before the gallery does.
  const reserve = Math.ceil(chrome + row);
  if (stage.style.getPropertyValue('--outputs-min-h') !== reserve + 'px') {
    stage.style.setProperty('--outputs-min-h', reserve + 'px');
  }
  const rawCap = Math.floor(avail - chrome - row);
  let cap = Math.max(PLAYER_MIN_H, Math.floor(rawCap * STAGE_PLAYER_H_SCALE));
  if (surface.hasAttribute('data-song')) {
    const natural = Math.floor(surface.parentElement.clientWidth * 9 / 16);
    cap = Math.min(natural, Math.max(SONG_HERO_MIN_H, rawCap));
  }
  setVar(cap + 'px');
  // A player scaled well inside its column has room beside it: the action
  // cluster moves there (as it always has for portrait clips) instead of
  // crowding the picture.
  requestAnimationFrame(() => {
    const free = stage.clientWidth - surface.offsetWidth;
    if (free >= PLAYER_SIDE_ACTIONS_MIN * 2 && surface.offsetHeight >= 310) {
      surface.setAttribute('data-fit', 'narrow');
    } else {
      surface.removeAttribute('data-fit');
    }
    fitPlayerActions();
  });
}
let _stageFitWired = false;
function initStagePlayerFit() {
  if (_stageFitWired) return;
  _stageFitWired = true;
  const surface = document.querySelector('.stage-pane > .player-surface');
  const stage = surface && surface.parentElement;
  if (!stage) return;
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => fitStagePlayer());
    ro.observe(stage);
    const wrap = stage.querySelector(':scope > .carousel-wrap');
    if (wrap) ro.observe(wrap);
    const head = wrap && wrap.querySelector('.carousel-head');
    if (head) ro.observe(head);
    const bar = document.getElementById('musicBar');
    if (bar) ro.observe(bar);
  }
  window.addEventListener('resize', fitStagePlayer);
  fitStagePlayer();
}
function selectOutput(path, options) {
  options = options || {};
  activePath = path;
  // Re-voice keeps its clip; a different clip in the player is offered one click away.
  if (currentMode === 'revoice') revoiceUsePlayerOffer();
  const _uev = (typeof window !== 'undefined') ? window.event : null;
  const userSelected = !!(_uev && _uev.isTrusted);
  // AUTOPLAY IS FOR A CLICK, NOT FOR BOOT. The stage selects outputs on its
  // own in many places — the newest clip on load, a storyboard putting its
  // film's newest shot up on every poll, the clip coming back after a live
  // preview, a finished take handed over. Each of those used to build the
  // player with `autoplay`, so the panel kept opening with a clip playing,
  // sound and all. The rule is decided HERE, once, not at each caller: only a
  // real click or key press plays; every other selection shows the clip
  // paused on its first frame. `autoplay: true` forces it, `false` forbids it.
  const autoplay = options.autoplay === true
    || (options.autoplay !== false && userSelected);
  if (userSelected) window._stagePlaybackIntentAt = Date.now();
  // The credit names the weights that made THIS clip.
  if (typeof updateModelCredit === 'function') { try { updateModelCredit(path); } catch (e) {} }
  // If the Ideogram editor canvas is holding the stage, a USER click on an
  // output means they want to see the render — flip the stage to Result.
  // Gate on isTrusted so the boot-time auto-select of the newest output (and
  // any other programmatic selection) can't yank someone out of mid-edit;
  // the Generate flow flips explicitly in imgStudioGenerate.
  if (userSelected &&
      typeof ideoInLayout === 'function' && ideoInLayout() &&
      typeof stageSetMode === 'function') {
    stageSetMode('result');
  }
  document.querySelectorAll('.car-card').forEach(el => el.classList.toggle('active', el.dataset.path === path));
  const wrap = document.getElementById('playerWrap');
  // A user can pick an output while the forming take owns the stage. Preserve
  // the render in status/Now, but immediately yield the hero to the explicit
  // click; the next poll offers the small LIVE return chip instead of stealing
  // the clip back.
  const liveBackdrop = options.liveHandoff
    ? ((wrap.querySelector('.live-stage-image') || {}).src || '') : '';
  window._liveStageOwnsPlayer = false;
  const liveOverlay = document.getElementById('liveStageOverlay');
  const liveChip = document.getElementById('liveReturnChip');
  if (liveOverlay) liveOverlay.hidden = true;
  if (liveChip) liveChip.hidden = true;
  wrap.classList.remove('live-stage', 'is-warming', 'is-aborting');
  delete wrap.dataset.liveJobId;
  delete wrap.dataset.liveState;
  wrap.classList.remove('empty');
  // Y1.039 — use the server-provided URL (which includes the mtime
  // cache-bust v=N param) instead of reconstructing from path. Otherwise
  // the player ends up on the cached stale-bytes URL and re-shows black
  // until the browser cache expires.
  const o = findOutputByPath(path);
  verticalHintUpdate(o);
  speedupQuietUpdate(o);
  if (typeof proHintSyncNow === 'function') proHintSyncNow();
  const _pathStr = String(path || '');
  const isPhoto = o ? (outputKind(o) === 'image') : /\.(png|jpe?g|webp)$/i.test(_pathStr);
  const isAudio = o ? (outputKind(o) === 'audio') : /\.(wav|mp3|m4a|flac|ogg)$/i.test(_pathStr);
  // Photo entries don't go through /file (which is OUTPUT-bound and
  // serves video with Range headers). Use /image which supports both
  // OUTPUT and UPLOADS roots, with the right MIME headers. Server-side
  // list_outputs() already builds the right URL per kind, so o.url
  // is correct for both — the fallback path below only runs when an
  // unknown path is requested (e.g. clicked from a stale modal link).
  let playerSrc;
  if (o) {
    playerSrc = o.url;
  } else if (isPhoto) {
    playerSrc = `/image?path=${encodeURIComponent(path)}`;
  } else {
    playerSrc = `/file?path=${encodeURIComponent(path)}`;
  }
  // Photo viewer is a static <img> — no controls, no autoplay (would
  // be a no-op on an image element anyway). Video viewer keeps the
  // existing controls + autoplay behaviour.
  // Music Studio: the Song card under the player fills for a song and
  // clears for anything else. Runs for every selection so a click from a
  // song to a clip never leaves the previous song's score on screen.
  if (typeof songCardRender === 'function') songCardRender(o);
  // VC-20: the full Music-Studio player (cover art, score, New take / Cover
  // it / ...) is that tab's own surface. Reaching a song by filtering the
  // VIDEO tab's own gallery to Audio is browsing, not switching studios —
  // it used to transplant the whole Music player into the LTX tab's pane.
  // Same content, one extra affordance to actually get to the real thing.
  const onAudioTab = document.body.dataset.workflow === 'audio';
  if (isAudio && o && o.engine === 'music' && onAudioTab && typeof songHero === 'function') {
    // A song is not a black rectangle with a stock control in it: the
    // surface shows the cover, the title and the style; playback is the
    // bar's, which stays put while you browse.
    // NO AUTOPLAY FOR SONGS, ever. Selecting a song is looking at it — the
    // score, the words, the family. Sound starts on a play button and
    // nowhere else, and it keeps going while you browse other songs.
    wrap.innerHTML = songHero(o);
    const _sf = wrap.closest('.player-surface');
    if (_sf) _sf.setAttribute('data-song', '');
  } else if (isAudio) {
    const pathAttr = escapeHtml(JSON.stringify(path));
    const openLink = (o && o.engine === 'music')
      ? `<button type="button" class="ghost-btn player-audio-open" onclick="openSongInAudioTab(${pathAttr})">${T('queue.open_in_audio_tab', 'Open in Audio tab')}</button>`
      : '';
    // 4.18.0: the same "Use this audio for…" menu as the card's Use… chip.
    const useBtn = `<button type="button" class="ghost-btn player-audio-use" aria-haspopup="menu" onclick="openAudioUseMenu(event, ${pathAttr})">${T('queue.use_this_audio_for', 'Use this audio for…')}</button>`;
    wrap.innerHTML = `<div class="player-audio-inline">`
      + `<audio class="train-voice-audio" controls preload="metadata"${autoplay ? ' autoplay' : ''} src="${escapeHtml(playerSrc)}"></audio>`
      + `<div class="player-audio-btns">` + useBtn + openLink + `</div></div>`;
  } else if (isPhoto) {
    const _photoAlt = o ? o.name : (_pathStr.split('/').pop() || '');
    wrap.innerHTML = `<img src="${escapeHtml(playerSrc)}" alt="${escapeHtml(_photoAlt)}">`;
  } else if (liveBackdrop) {
    wrap.innerHTML =
      `<img class="player-handoff-backdrop" src="${escapeHtml(liveBackdrop)}" alt="">` +
      `<video class="player-handoff-media"${autoplay ? ' autoplay' : ''} src="${escapeHtml(playerSrc)}"></video>`;
    const handoffVideo = wrap.querySelector('.player-handoff-media');
    _wireStageMutePersistence(handoffVideo);
    attachStageViewerBar(handoffVideo);
    const revealFinished = () => {
      if (!handoffVideo || !handoffVideo.isConnected) return;
      handoffVideo.classList.add('is-ready');
      setTimeout(() => {
        const back = wrap.querySelector('.player-handoff-backdrop');
        if (back) back.remove();
        handoffVideo.classList.remove('player-handoff-media', 'is-ready');
      }, 240);
    };
    if (handoffVideo.readyState >= 2) requestAnimationFrame(revealFinished);
    else handoffVideo.addEventListener('loadeddata', revealFinished, { once: true });
    // A valid local mp4 normally fires loadeddata immediately. This ceiling is
    // the escape hatch for a browser that withholds it while autoplay policy
    // settles; controls must never stay transparent forever.
    setTimeout(revealFinished, 4000);
  } else {
    wrap.innerHTML = `<video${autoplay ? ' autoplay' : ''} src="${escapeHtml(playerSrc)}"></video>`;
    _wireStageMutePersistence(wrap.querySelector('video'));
    attachStageViewerBar(wrap.querySelector('video'));
  }
  // Surface aspect adapts to actual media dimensions so vertical clips
  // render vertically (previous hardcoded 16:9 surface + object-fit:cover
  // cropped head/feet off any 9:16 clip, and also showed horizontal
  // clips wrong if the surface had been switched). Read intrinsic w/h
  // on metadata load and set --media-aspect (which the CSS rule reads).
  // For vertical clips we also flip data-orient so the surface switches
  // to height-driven sizing rather than overflowing the stage.
  const surface = wrap.closest('.player-surface');
  if (surface) {
    if (!wrap.querySelector('.song-hero')) surface.removeAttribute('data-song');
    clearStageAspect(surface);
    const media = wrap.querySelector(isPhoto ? 'img' : 'video');
    if (media) {
      const apply = () => {
        // A still/clip that finished loading AFTER another output was picked
        // is detached by then; its late load event used to stamp ITS shape
        // on the surface now showing something else (a square photo framed
        // 16:9 after a quick click from a wide one).
        if (!media.isConnected) return;
        const w = isPhoto ? media.naturalWidth  : media.videoWidth;
        const h = isPhoto ? media.naturalHeight : media.videoHeight;
        if (!w || !h) return;
        setStageAspect(surface, w, h);
      };
      if (isPhoto) {
        if (media.complete && media.naturalWidth) apply();
        else media.addEventListener('load', apply, { once: true });
      } else {
        if (media.readyState >= 1 && media.videoWidth) apply();
        else media.addEventListener('loadedmetadata', apply, { once: true });
      }
    }
  }

  // Y2.001 — populate the new overlays. The legacy #playerName / #playerMeta
  // are kept hidden but the writes still happen so any test/external code
  // reading them gets the same data.
  document.getElementById('playerMeta').style.display = '';
  const legacyMetaText = o
    ? `${o.name} · ${o.mtime} · ${o.size_mb.toFixed(1)} MB`
    : '';
  document.getElementById('playerName').textContent = legacyMetaText;
  // Visible top overlay — title + meta line with relative time.
  const overlayTop = document.getElementById('playerOverlayTop');
  const overlayActions = document.getElementById('playerOverlayActions');
  if (overlayTop) {
    overlayTop.style.display = '';
    const _fallbackName = (_pathStr.split('/').pop() || '').replace(/^\d{13}_/, '');       // an upload carries the moment it came in; people know it by its name
    document.getElementById('playerOverlayName').textContent = o ? o.name : _fallbackName;
    const rel = o ? _relTimeFromMtime(o.mtime) : '';
    const sizeLbl = o ? `${o.size_mb.toFixed(1)} MB` : '';
    const kindLbl = isPhoto ? T('queue.photo', 'Photo') : isAudio ? T('queue.audio', 'Audio') : T('queue.video', 'Video');
    // VA-14: the lip-sync verdict chip, a2v clips only, only when scored.
    // Same thresholds + wording as One Shot's per-part verdict (oneshot.js
    // osVerdict) so the two surfaces read as one feature. "rough check" is
    // load-bearing copy — this is a hint, never a gate, and never a reason
    // to auto-delete anything.
    let lipsyncChip = '';
    if (o && o.mode === 'a2v' && o.lipsync_score !== null && o.lipsync_score !== undefined) {
      const n = Number(o.lipsync_score);
      const sign = n >= 0 ? '+' : '';
      const verdict = n >= 0.25 ? { cls: 'po-ls-ok', text: `mouth follows the voice (${sign}${n.toFixed(2)})` }
        : n >= 0.2 ? { cls: 'po-ls-mid', text: `borderline (${sign}${n.toFixed(2)})` }
        : { cls: 'po-ls-bad', text: `weak — try another seed (${sign}${n.toFixed(2)})` };
      lipsyncChip = `<span class="po-dot"></span><span class="${verdict.cls}" title="${TA('queue.lip_sync_verdict_a_rough', 'Lip-sync verdict — a rough check (mouth aperture vs. the audio), not a gate.')}">${escapeHtml(verdict.text)}</span>`;
    }
    document.getElementById('playerOverlayMeta').innerHTML = o
      ? `<span>${kindLbl}</span><span class="po-dot"></span>` +
        `<span>${escapeHtml(rel)}</span><span class="po-dot"></span>` +
        `<span>${sizeLbl}</span>${lipsyncChip}`
      : (isPhoto ? `<span>${kindLbl}</span>` : '');
  }
  if (overlayActions) overlayActions.style.display = '';

  // Load params is video-only — image sidecars use the library@1 schema
  // which doesn't carry the i2v/t2v form fields the loader expects.
  document.getElementById('loadParamsBtn').disabled = !(o && o.has_sidecar) || isPhoto || isAudio;
  // New Take (VC-03) replays a sidecar too, so the same video-with-sidecar
  // gate applies. Works on a One Shot clip too — the endpoint re-runs the
  // whole take with a fresh seed (routes_queue.py post_queue_newtake).
  const newTakeBtnEl = document.getElementById('newTakeBtn');
  if (newTakeBtnEl) newTakeBtnEl.disabled = !(o && o.has_sidecar) || isPhoto || isAudio;
  // VA-17 / H3-11: the recovery bar for a One Shot that stopped or failed
  // mid-chain. `o.one_shot_unfinished` is stamped server-side (list_outputs)
  // from the manifest run_take_job_inner's except clause writes on the last
  // kept part — see mlx_ltx_panel.py.
  const recBar = document.getElementById('oneShotRecoveryBar');
  if (recBar) {
    const show = !!(o && o.one_shot_unfinished);
    recBar.hidden = !show;
    if (show) {
      recBar.dataset.path = o.path;
      const txt = document.getElementById('oneShotRecoveryText');
      if (txt) txt.textContent = T('queue.this_one_shot_stopped_early', 'This One Shot stopped early — the parts already rendered are kept.');
    }
  }
  // Action button row: swap "Use as Extend" for "Animate" on photo
  // entries (Extend is video-only, but the still can be the seed for
  // an i2v render).
  const useExtBtn = document.getElementById('useAsExtendBtn');
  const animBtn = document.getElementById('animateBtn');
  // Extend is hidden on TWO kinds of output, for two different reasons:
  //   * a photo — Extend is a video pipeline (Animate takes its slot instead)
  //   * an H3 clip — Extend is an LTX pipeline. It runs the LTX Q8 extend
  //     sampler over a source clip, which would take an H3 render and continue
  //     it with a different model: different weights, different geometry grid
  //     (17n+5 vs 8k+1), and no audio branch at all, so the joint soundtrack
  //     that is the whole point of H3 would simply stop. H3's own answer to
  //     "make it longer" is window chaining, and chaining is the LENGTH AXIS —
  //     a choice made before the render, not an action on the result. There is
  //     nothing coherent to offer here, so the button goes; #h3Hint on the form
  //     says where length comes from, next to the Length strip that sets it.
  //   Scoped off the SELECTED OUTPUT's engine (sidecar-derived, already in the
  //   /status payload as o.engine) — not the form's current engine, which is
  //   about the next render and says nothing about this clip.
  const outIsH3 = !!(o && o.engine === 'h3');
  // VA-36: on an a2v (lip-sync) clip, Extend continues with LTX's OWN
  // regenerated audio, not the song this clip was conditioned on — a
  // singing shot would "continue" with invented gibberish. Swap Extend for
  // "Continue the song" there instead (see /a2v/continue_song).
  const outIsA2v = !!(o && o.mode === 'a2v');
  // 4.19: an H3 clip CAN be extended now — on H3, which carries its last 17
  // frames and their sound into the new window. Only an H3 runner that
  // predates --extend-from still hides the button.
  const _h3Ext = (typeof h3CanServe === 'function') && h3CanServe('extend');
  if (useExtBtn) useExtBtn.style.display = (isPhoto || isAudio || (outIsH3 && !_h3Ext) || outIsA2v) ? 'none' : '';
  const addSoundBtn = document.getElementById('addSoundBtn');
  if (addSoundBtn) addSoundBtn.style.display = (!isPhoto && !isAudio
    && typeof h3CanServe === 'function' && h3CanServe('v2a')) ? '' : 'none';
  syncPlayerSoundOffer(o);
  const continueSongBtn = document.getElementById('continueSongBtn');
  if (continueSongBtn) continueSongBtn.style.display = (outIsA2v && !isPhoto && !isAudio) ? '' : 'none';
  // VA-26: Retake is video-only, engine-agnostic (any finished clip, H3
  // included in principle — the pipeline call is LTX-only today, same
  // constraint Extend already has, so scope it the same way Extend is
  // scoped: not on H3 clips, not on photos/audio).
  const retakeBtn = document.getElementById('retakeBtn');
  if (retakeBtn) retakeBtn.style.display = (isPhoto || isAudio || outIsH3) ? 'none' : '';
  // VA-38: shown only on a published Windows-partial (windows_partial set
  // by _publish_windows_partial on a chain failure).
  const windowsContinueBtn = document.getElementById('windowsContinueBtn');
  if (windowsContinueBtn) {
    const wp = o && o.windows_partial;
    windowsContinueBtn.style.display = wp ? '' : 'none';
    const lbl = document.getElementById('windowsContinueLabel');
    if (lbl && wp) lbl.textContent = T('queue.continue', 'Continue (') + wp.completed + ' of ' + wp.total + ' done)';
  }
  // Upscale & Face Fix is video-only but engine-agnostic: an H3 draft is
  // exactly the clip it was built for.
  const useUpBtn = document.getElementById('faceFixWrap');
  // …and never on a clip that is already an upscale (owner 2026-09-17).
  if (useUpBtn) useUpBtn.style.display = (isPhoto || isAudio || isUpscaledPath(o && o.path)) ? 'none' : '';
  if (animBtn) animBtn.style.display = isPhoto ? '' : 'none';
  const editPhotoBtn = document.getElementById('editPhotoBtn');
  if (editPhotoBtn) editPhotoBtn.style.display = isPhoto ? '' : 'none';
  const addCanvasBtn = document.getElementById('addCanvasBtn');
  if (addCanvasBtn) addCanvasBtn.style.display = isPhoto ? '' : 'none';
  // "Finish at …" — for a completed H3 or LTX render that has a higher
  // canvas to be committed at (VC-18/37). Decided from o.engine plus either
  // o.h3_tier or o.quality/o.frames — all sidecar-derived, already in the
  // /status payload — so no extra request rides the selection path.
  if (typeof _syncFinishAffordance === 'function') {
    try { _syncFinishAffordance(isPhoto ? null : o); } catch (e) {}
  }
  fitPlayerActions();
}

// THE CLIP TOOLBAR FITS THE PLAYER (4.17.0 render check). 4.17 grew the
// landscape toolbar to ten actions (Finish at, New take, Retake a moment, To
// film …) and the only compact rule was a 1100 px VIEWPORT query, so at a
// 1440 px window every label wrapped over two or three lines and the Finish
// button sat on top of the clip's name. Labels never wrap now; the cluster is
// measured against the player it sits on and, when it would take more than
// ~70% of the width, sheds labels in two steps — the secondary actions first,
// then everything but the priced Finish button (icons keep their tooltips).
// The clip name/meta line stops where the cluster starts (--po-actions-w).
// Beside-the-picture layouts (portrait, data-fit="narrow") are a column of
// full labels and are left alone.
function fitPlayerActions() {
  const surface = document.querySelector('.stage-pane > .player-surface');
  if (!surface) return;
  const bar = surface.querySelector('.player-overlay-actions');
  surface.removeAttribute('data-po-compact');
  const beside = surface.hasAttribute('data-fit')
    || surface.getAttribute('data-orient') === 'vertical';
  if (!bar || beside || !surface.clientWidth || !bar.getClientRects().length) {
    surface.style.removeProperty('--po-actions-w');
    return;
  }
  const room = surface.clientWidth * 0.7;
  for (const level of ['1', '2']) {
    if (bar.getBoundingClientRect().width <= room) break;
    surface.setAttribute('data-po-compact', level);
  }
  surface.style.setProperty('--po-actions-w', Math.ceil(bar.getBoundingClientRect().width) + 'px');
}

// ---- "Use this audio for…" (4.18.0) -------------------------------------
// Any audio in Outputs — a song, a voice line, a sound you uploaded — can go
// straight to the place that takes audio, instead of being found again in
// Finder and dropped by hand. Each target fills its slot exactly the way a
// drop would and opens that form; nothing renders until Generate is pressed.
// The list is a pure function of the output and the engine probes, so what
// the menu offers (and why something is greyed out) is tested by running it.
function audioUseTargets(o, probes) {
  const music = (probes && probes.music) || {};
  const cover = { id: 'cover', label: T('queue.cover_it', 'Cover it'), sub: T('queue.music_studio_reads_the_tune', 'Music Studio reads the tune and sings it fresh') };
  if (music.capable === false) {
    cover.disabled = true;
    cover.why = T('queue.the_music_engine_needs_more', 'The music engine needs more memory than this Mac has.');
  } else if (!music.available) {
    cover.sub = T('queue.needs_the_music_engine_opens', 'needs the music engine — opens its install card');
  }
  const h3 = (probes && probes.h3) || {};
  const h3Lip = !!(h3.available && h3.audio_drive)
    ? [{ id: 'lipsync_h3', label: T('queue.lip_sync_with_hailuo_h3', 'Lip-sync with Hailuo H3'), sub: T('queue.h3_performs_it_face_body', 'H3 performs it — face, body and room, your track kept exactly') }]
    : [];
  return [
    { id: 'lipsync', label: 'Lip-sync', sub: T('queue.a_face_in_your_picture', 'a face in your picture talks or sings to it') },
    ...h3Lip,
    { id: 'musicvideo', label: T('queue.music_video', 'Music video'), sub: T('queue.your_pictures_planned_and_cut', 'your pictures, planned and cut to it') },
    { id: 'soundtrack', label: T('queue.soundtrack_for_a_video', 'Soundtrack for a video'), sub: T('queue.image_to_video_with_this', 'image-to-video, with this as its sound') },
    cover,
  ];
}

function audioUseApply(path, target) {
  closeAudioUseMenu();
  const o = findOutputByPath(path);
  if (target === 'lipsync' || target === 'lipsync_h3') {
    if (typeof audioStudioUseAudio !== 'function') return;
    // The Lip-sync form's engine row decides which engine performs it.
    if (typeof setA2vEngine === 'function') setA2vEngine(target === 'lipsync_h3' ? 'h3' : 'ltx');
    audioStudioUseAudio(path, o ? o.clip_sec : null, o ? o.url : '');
    phosToast(T('queue.audio_loaded_into_lip_sync', 'Audio loaded into Lip-sync — add a picture of the face, then Generate.'), { kind: 'success' });
  } else if (target === 'musicvideo') {
    if (typeof useTrackInA2V === 'function') useTrackInA2V(path);
  } else if (target === 'soundtrack') {
    useAudioAsSoundtrack(path);
  } else if (target === 'cover') {
    const music = (window._ENGINE_PROBES && window._ENGINE_PROBES.music) || {};
    if (music.capable === false) return;
    if (!music.available) {
      if (typeof openMusicInstallCard === 'function') openMusicInstallCard();
      return;
    }
    if (typeof workflowSwitch === 'function') workflowSwitch('audio');
    if (typeof musicCoverFromSong === 'function') musicCoverFromSong({ path });
    const det = document.getElementById('musicCoverDetails');
    if (det) det.open = true;
    phosToast(T('queue.loaded_as_the_source_song', 'Loaded as the source song in Cover a song — write a style, then Compose.'), { kind: 'success' });
  }
}

// The Video tab's image-to-video form with "Use external audio file" picked
// and this file in its Audio slot. LTX only (Hailuo H3 makes its own sound),
// so an H3 form switches to LTX first and says so.
function useAudioAsSoundtrack(path) {
  if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  let switched = false;
  if (typeof currentEngine === 'function' && currentEngine() !== 'ltx' && typeof setEngine === 'function') {
    setEngine('ltx');
    switched = true;
  }
  if (typeof setMode === 'function') setMode('i2v');
  const sel = document.getElementById('i2vMode');
  if (sel) {
    sel.value = 'i2v_clean_audio';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  i2vAudioSet(path);
  const det = document.getElementById('customizeDetails');
  if (det) det.open = true;
  const sec = document.getElementById('i2vAudioModeSection');
  if (sec) requestAnimationFrame(() => sec.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  phosToast((switched ? T('queue.switched_to_ltx_hailuo_h3', 'Switched to LTX (Hailuo H3 makes its own sound). ') : '')
    + T('queue.soundtrack_loaded_pick_the_picture', 'Soundtrack loaded — pick the picture to animate, then Generate.'), { kind: 'success', duration: 6000 });
}

function openAudioUseMenu(ev, path) {
  const menu = document.getElementById('audioUseMenu');
  if (!menu || !path) return;
  const o = findOutputByPath(path);
  const attr = escapeHtml(JSON.stringify(path));
  const items = audioUseTargets(o, window._ENGINE_PROBES || {});
  menu.innerHTML = '<div class="song-menu-head">Use this audio for…</div>' + items.map(t =>
    `<button type="button" role="menuitem" class="song-menu-item" data-target="${t.id}"`
    + (t.disabled ? ` disabled title="${escapeHtml(t.why || '')}"` : ` onclick="audioUseApply(${attr}, '${t.id}')"`)
    + `>${escapeHtml(t.label)}<span class="sub">${escapeHtml(t.disabled ? (t.why || t.sub) : t.sub)}</span></button>`
  ).join('')
    // Re-voice makes a new copy of this audio rather than using it elsewhere; it sits last.
    + `<button type="button" role="menuitem" class="song-menu-item" onclick="closeAudioUseMenu();revoiceOpen(${attr})">`
    + `${T('queue.revoice_action', 'Re-voice')} <span class="pro-tag${!!document.documentElement.dataset.pro ? ' pro-on' : ''}">${!!document.documentElement.dataset.pro ? 'Pro ✓' : 'Pro'}</span>`
    + `<span class="sub">${T('queue.revoice_audio_sub', 'Give any line a different saved voice, in a new copy')}</span></button>`;
  menu.hidden = false;
  const anchor = (ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect)
    ? ev.currentTarget.getBoundingClientRect() : { left: 8, right: 268, top: 8, bottom: 8 };
  const w = menu.offsetWidth || 260;
  const h = menu.offsetHeight || 220;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, anchor.left))}px`;
  const below = anchor.bottom + 6;
  menu.style.top = `${(below + h > window.innerHeight - 8) ? Math.max(8, anchor.top - h - 6) : below}px`;
  const first = menu.querySelector('.song-menu-item:not([disabled])');
  if (first) first.focus({ preventScroll: true });
  setTimeout(() => document.addEventListener('click', _audioUseMenuOutside, true), 0);
}
function _audioUseMenuOutside(e) {
  const menu = document.getElementById('audioUseMenu');
  if (menu && menu.contains(e.target)) return;
  closeAudioUseMenu();
}
function closeAudioUseMenu() {
  const menu = document.getElementById('audioUseMenu');
  if (menu) menu.hidden = true;
  document.removeEventListener('click', _audioUseMenuOutside, true);
}
document.addEventListener('keydown', (e) => {
  const menu = document.getElementById('audioUseMenu');
  if (!menu || menu.hidden) return;
  if (e.key === 'Escape') { closeAudioUseMenu(); e.preventDefault(); e.stopPropagation(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const btns = [...menu.querySelectorAll('.song-menu-item:not([disabled])')];
    if (!btns.length) return;
    const i = btns.indexOf(document.activeElement);
    const n = e.key === 'ArrowDown' ? (i + 1) % btns.length : (i <= 0 ? btns.length - 1 : i - 1);
    btns[n].focus();
    e.preventDefault(); e.stopPropagation();
  }
}, true);

// Expand lightbox — full-viewport viewer for the active output. Reuses
// the active entry's URL / kind detection so a single button works for
// both image and video. Closed by Esc, backdrop click, or the × button.
//
// 4.18.0 — PLAY ALL. The lightbox is also a viewer that plays the gallery by
// itself: every clip plays once and hands over to the next, a photo stays for
// the chosen 1–10 s, a song plays to its end. The bar at the bottom has
// previous / play all / next, "n of N", the photo time and full screen; while
// it plays and the mouse rests, the bar, the name and the close button fade
// out, and come back on any move, tap or key. Swipe left/right steps on a
// touch screen, swipe up goes to the next one. The order is the gallery's own
// (filteredMainOutputs: the filter chips and the search apply) and it wraps
// at the end, the same as ← / →.
const LB = { playing: false, timer: null, idleTimer: null, imageSec: 3, touch: null };
const LB_IDLE_MS = 2500;
const LB_IMAGE_SEC_KEY = 'phos.lightbox.imageSec';
try {
  const _v = Number(localStorage.getItem(LB_IMAGE_SEC_KEY));
  if (_v >= 1 && _v <= 10) LB.imageSec = Math.round(_v);
} catch (e) {}

function lbIsOpen() {
  const lb = document.getElementById('expandLightbox');
  return !!(lb && lb.style.display === 'flex');
}

// Where the viewer is in the gallery, and where a step lands. Pure: the list,
// the current path and a direction in, an index out, wrapping both ways.
function lbStepIndex(list, path, dir) {
  const n = Array.isArray(list) ? list.length : 0;
  if (!n) return -1;
  const i = list.findIndex(o => o && o.path === path);
  if (i < 0) return dir < 0 ? n - 1 : 0;
  return ((i + (dir < 0 ? -1 : 1)) % n + n) % n;
}

function lbCountLabel(list, path) {
  const n = Array.isArray(list) ? list.length : 0;
  const i = n ? list.findIndex(o => o && o.path === path) : -1;
  return (n && i >= 0) ? `${i + 1} of ${n}` : '';
}

function _lbList() {
  return (typeof filteredMainOutputs === 'function') ? filteredMainOutputs() : [];
}

function lbStep(dir) {
  const list = _lbList();
  const idx = lbStepIndex(list, activePath, dir);
  if (idx < 0) return;
  const next = list[idx];
  // autoplay:false — the stage behind the lightbox must not start playing
  // the same clip a second time (two soundtracks at once).
  if (next && typeof selectOutput === 'function') selectOutput(next.path, { autoplay: false });
  if (lbIsOpen()) openExpandLightbox();
}

function _lbClearTimer() {
  if (LB.timer) { clearTimeout(LB.timer); LB.timer = null; }
  const bar = document.getElementById('expandProgress');
  if (bar) { bar.classList.remove('is-running'); bar.hidden = true; }
}

// One thing on screen, playing: a photo gets a timer (with a thin progress
// line so the wait is visible), a clip or a song hands over on `ended`.
function _lbArm(media, isPhoto) {
  _lbClearTimer();
  if (!LB.playing) return;
  if (isPhoto || !media) {
    const bar = document.getElementById('expandProgress');
    if (bar) {
      bar.hidden = false;
      bar.style.setProperty('--lb-dur', LB.imageSec + 's');
      bar.classList.remove('is-running');
      void bar.offsetWidth;            // restart the CSS animation
      bar.classList.add('is-running');
    }
    LB.timer = setTimeout(() => { if (LB.playing && lbIsOpen()) lbStep(1); }, LB.imageSec * 1000);
    return;
  }
  const p = media.play();
  if (p && p.catch) {
    p.catch(() => {
      // A browser that refuses sound without a fresh click still plays muted.
      media.muted = true;
      const q = media.play();
      if (q && q.catch) q.catch(() => {});
    });
  }
}

function lbSyncBar() {
  const btn = document.getElementById('expandPlayBtn');
  if (btn) {
    btn.setAttribute('aria-pressed', LB.playing ? 'true' : 'false');
    btn.classList.toggle('is-on', LB.playing);
    const use = btn.querySelector('use');
    if (use) use.setAttribute('href', LB.playing ? '#ph-pause-fill' : '#ph-play-fill');
    const lbl = document.getElementById('expandPlayLabel');
    if (lbl) lbl.textContent = LB.playing ? T('queue.pause', 'Pause') : T('queue.play_all', 'Play all');
    btn.title = (LB.playing ? T('queue.pause_stay_on_this_one', 'Pause — stay on this one') : T('queue.play_all_each_clip_plays', 'Play all — each clip plays once, then the next'))
      + ' (P)';
  }
  const cnt = document.getElementById('expandCount');
  if (cnt) cnt.textContent = lbCountLabel(_lbList(), activePath);
  const sel = document.getElementById('expandImageSec');
  if (sel && String(sel.value) !== String(LB.imageSec)) sel.value = String(LB.imageSec);
  const fs = document.getElementById('expandFsBtn');
  if (fs) {
    const on = !!document.fullscreenElement;
    fs.setAttribute('aria-pressed', on ? 'true' : 'false');
    fs.title = on ? T('queue.leave_full_screen', 'Leave full screen') : T('queue.full_screen', 'Full screen');
  }
}

function lbSetPlaying(on) {
  LB.playing = !!on;
  const lb = document.getElementById('expandLightbox');
  if (lb) lb.classList.toggle('is-playing', LB.playing);
  if (!LB.playing) {
    _lbClearTimer();
    _lbWake();
  } else {
    const o = findOutputByPath(activePath);
    const media = document.querySelector('#expandStage video, #expandStage audio');
    // A clip that already finished starts the run by moving on.
    if (media && media.ended) { lbStep(1); }
    else _lbArm(media, outputKind(o) === 'image');
    _lbWake();
  }
  lbSyncBar();
}

function lbTogglePlayAll() { lbSetPlaying(!LB.playing); }

function lbSetImageSec(v) {
  const x = Number(v);
  const n = Number.isFinite(x) ? Math.max(1, Math.min(10, Math.round(x))) : 3;
  LB.imageSec = n;
  try { localStorage.setItem(LB_IMAGE_SEC_KEY, String(n)); } catch (e) {}
  const o = findOutputByPath(activePath);
  if (LB.playing && outputKind(o) === 'image') _lbArm(null, true);
  lbSyncBar();
}

// The Outputs header's "Play all": the gallery, from the selected output (or
// the first one), in the lightbox, playing.
function lbPlayAll() {
  const list = _lbList();
  if (!list.length) { phosToast(T('queue.nothing_in_outputs_to_play', 'Nothing in Outputs to play yet.'), { kind: 'warning' }); return; }
  if (!activePath || !list.some(o => o.path === activePath)) {
    if (typeof selectOutput === 'function') selectOutput(list[0].path, { autoplay: false });
  }
  LB.playing = true;
  openExpandLightbox();
}

function lbToggleFullscreen() {
  const lb = document.getElementById('expandLightbox');
  if (!lb) return;
  try {
    if (document.fullscreenElement) {
      const p = document.exitFullscreen();
      if (p && p.catch) p.catch(() => {});
    } else if (lb.requestFullscreen) {
      const p = lb.requestFullscreen();
      if (p && p.catch) p.catch(() => {
        phosToast(T('queue.this_window_does_not_allow', 'This window does not allow full screen — the viewer already fills it.'), { kind: 'warning' });
      });
    }
  } catch (e) {}
}
document.addEventListener('fullscreenchange', () => { if (lbIsOpen()) lbSyncBar(); });

// Controls fade while the gallery plays and nothing moves (CSS: .is-idle).
function _lbWake() {
  const lb = document.getElementById('expandLightbox');
  if (!lb) return;
  lb.classList.remove('is-idle');
  if (LB.idleTimer) clearTimeout(LB.idleTimer);
  LB.idleTimer = null;
  if (!LB.playing) return;
  LB.idleTimer = setTimeout(() => {
    // Never hide the bar from someone using it.
    const bar = document.getElementById('expandBar');
    if (LB.playing && lbIsOpen() && !(bar && bar.matches(':hover, :focus-within'))) lb.classList.add('is-idle');
  }, LB_IDLE_MS);
}

// Swipe on a touch screen: a horizontal swipe steps, an upward one goes next.
// Pure classifier so it is tested by running it.
function lbSwipeDir(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < 50 && ay < 60) return 0;
  if (ax >= ay) return dx < 0 ? 1 : -1;
  return dy < 0 ? 1 : 0;
}

(function _wireLightboxPointer() {
  const lb = document.getElementById('expandLightbox');
  if (!lb) return;
  ['mousemove', 'pointerdown', 'wheel'].forEach(t => lb.addEventListener(t, _lbWake, { passive: true }));
  lb.addEventListener('touchstart', (e) => {
    _lbWake();
    const t = e.changedTouches && e.changedTouches[0];
    LB.touch = t ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  lb.addEventListener('touchend', (e) => {
    const t = e.changedTouches && e.changedTouches[0];
    if (!LB.touch || !t) return;
    const dir = lbSwipeDir(t.clientX - LB.touch.x, t.clientY - LB.touch.y);
    LB.touch = null;
    if (dir) lbStep(dir);
  }, { passive: true });
})();

function aceCreditLink() {
  return `<a class="ace-credit" href="https://acemusic.ai" target="_blank" rel="noopener">${escapeHtml(T('ace.name', 'ACE Music'))}</a>`;
}

function openExpandLightbox() {
  if (!activePath) return;
  const o = findOutputByPath(activePath);
  if (!o) return;
  const lb = document.getElementById('expandLightbox');
  const stage = document.getElementById('expandStage');
  const meta = document.getElementById('expandMeta');
  if (!lb || !stage) return;
  const isPhoto = outputKind(o) === 'image';
  const isAudio = outputKind(o) === 'audio';
  // Everything behind — the stage player, the Music Studio bar, a card's own
  // little audio player — is paused, so the viewer is the only thing making
  // sound (Codex 4.18.0: the music bar used to keep playing under Play all).
  document.querySelectorAll('video, audio').forEach(m => {
    if (stage.contains(m)) return;
    try { m.pause(); } catch (e) {}
  });
  _lbClearTimer();
  // Build the media element fresh each time so the previous selection's
  // <video> stops decoding immediately.
  stage.innerHTML = isAudio
    ? `<div class="expand-audio"><span class="expand-audio-note" aria-hidden="true">♪</span>
         ${o.music?.music_engine === 'ace_music' ? aceCreditLink() : ''}
         <audio class="train-voice-audio" src="${escapeHtml(o.url)}" controls autoplay></audio></div>`
    : isPhoto
    ? `<img src="${o.url}" alt="${escapeHtml(o.name)}">`
    : `<video src="${o.url}" autoplay playsinline></video>`;
  const media = stage.querySelector('video, audio');
  _wireStageMutePersistence(stage.querySelector('video'));
  if (!isAudio && !isPhoto) attachLightboxViewerBar(stage.querySelector('video'));
  if (media) {
    media.addEventListener('ended', () => { if (LB.playing && lbIsOpen() && media.isConnected) lbStep(1); });
    media.addEventListener('error', () => {
      if (LB.playing && lbIsOpen() && media.isConnected) LB.timer = setTimeout(() => lbStep(1), 1000);
    });
  }
  if (meta) {
    const sizeLbl = `${o.size_mb.toFixed(1)} MB`;
    meta.textContent = `${o.name} · ${sizeLbl}`;
  }
  // VC-18/37: same clip actions as the toolbar's More menu, video-only —
  // a still or a song has no Sharp export / last frame / etc to offer.
  const actions = document.getElementById('expandActions');
  if (actions) {
    actions.innerHTML = (!isPhoto && !isAudio) ? `
      <button type="button" class="ghost-btn" onclick="revoiceOpen(${escapeHtml(JSON.stringify(o.path))})">${T('queue.revoice_action', 'Re-voice')} <span class="pro-tag${!!document.documentElement.dataset.pro ? ' pro-on' : ''}">${!!document.documentElement.dataset.pro ? 'Pro ✓' : 'Pro'}</span></button>
      <button type="button" class="ghost-btn" data-pro-studio="grade" onclick="gradeOpen(${escapeHtml(JSON.stringify(o.path))})">${T('grade.action', 'Grade')} <span class="pro-tag" data-pro-feature="grade">Pro</span></button>
      <button type="button" class="ghost-btn" onclick="h3FaceActive()" title="${TA('queue.h3_face_hint', 'Hailuo H3 redraws each small face up close and puts it back. The rest of the picture and the sound stay as they are. Each face takes a little over 4 minutes for a 5-second clip on an M4 Max.')}">${T('queue.h3_face', 'Fix small faces')} <span class="pro-tag" data-pro-feature="h3-small-faces">Pro</span></button>
      <button type="button" class="ghost-btn" onclick="sharpExportActive()">${T('queue.sharp_export', 'Sharp export')}</button>
      <button type="button" class="ghost-btn" onclick="verticalExportActive('9:16')" title="${TA('queue.a_9_16_copy_with', 'A 9:16 copy with a blurred fill above and below')}">${T('queue.make_it_vertical', 'Make it vertical')}</button>
      <button type="button" class="ghost-btn" onclick="verticalExportActive('4:5')" title="${TA('queue.a_4_5_copy_with', 'A 4:5 copy with a blurred fill above and below')}">4:5</button>
      <button type="button" class="ghost-btn" onclick="verticalExportActive('1:1')" title="${TA('queue.a_square_copy_with_a', 'A square copy with a blurred fill above and below')}">1:1</button>
      <button type="button" class="ghost-btn" onclick="verticalExportActive('9:16','ai')" title="${TA('queue.a_9_16_copy_where', 'A 9:16 copy where AI paints real picture above and below (Phosphene Pro)')}">${T('queue.make_it_vertical_ai_fill', 'Make it vertical (AI fill)')} <span class="pro-tag" data-pro-feature="vertical-ai-fill">Pro</span></button>
      <button type="button" class="ghost-btn" onclick="useLastFrameActive()">${T('queue.use_last_frame', 'Use last frame')}</button>
      <button type="button" class="ghost-btn" onclick="openActiveInEditor()">${T('queue.open_in_editor', 'Open in Editor')}</button>
      <button type="button" class="ghost-btn" onclick="revealActive()">${T('queue.reveal_in_finder', 'Reveal in Finder')}</button>
      <button type="button" class="ghost-btn" onclick="shareActive()">${T('queue.share', 'Share')}</button>
    ` : '';
    if (typeof proMarksApply === 'function') proMarksApply(actions);
  }
  lb.style.display = 'flex';
  lb.classList.toggle('is-playing', LB.playing);
  if (LB.playing) _lbArm(media, isPhoto);
  _lbWake();
  lbSyncBar();
}

function closeExpandLightbox() {
  const lb = document.getElementById('expandLightbox');
  const stage = document.getElementById('expandStage');
  if (!lb) return;
  LB.playing = false;
  _lbClearTimer();
  if (LB.idleTimer) { clearTimeout(LB.idleTimer); LB.idleTimer = null; }
  lb.classList.remove('is-playing', 'is-idle');
  if (stage) stage.innerHTML = '';  // stops video playback
  lb.style.display = 'none';
  if (document.fullscreenElement === lb) {
    try { const p = document.exitFullscreen(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }
}

// Esc + F shortcuts for the expand lightbox. Bound once at module init.
(function _wireExpandLightboxKeys() {
  document.addEventListener('keydown', (e) => {
    const lb = document.getElementById('expandLightbox');
    if (!lb) return;
    const isOpen = lb.style.display === 'flex';
    // Don't steal keystrokes from inputs/textareas.
    const tag = (e.target && e.target.tagName) || '';
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
    if (isOpen) _lbWake();
    // F and the arrows are the GALLERY's only while the gallery is the thing
    // on screen: in the Editor they are the playhead's (and F opened a hidden
    // output over the timeline), and with ⌘ / ⌃ / ⌥ held they are somebody
    // else's chord — ⌘F is Find.
    if (e.key !== 'Escape' && (e.metaKey || e.ctrlKey || e.altKey
        || document.body.dataset.workflow === 'editor' || (document.body.dataset.workflow === 'studio' && !isOpen))) return;
    if (e.key === 'Escape' && isOpen) {
      closeExpandLightbox();
      e.preventDefault();
    } else if ((e.key === 'f' || e.key === 'F') && !isOpen && !inField && activePath) {
      openExpandLightbox();
      e.preventDefault();
    } else if ((e.key === 'p' || e.key === 'P') && isOpen && !inField) {
      // 4.18.0: P plays the gallery from here / pauses it (the bar's button).
      lbTogglePlayAll();
      e.preventDefault();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !inField && activePath
               && typeof filteredMainOutputs === 'function') {
      // Carousel keyboard nav. Wraps at the edges so power users can
      // scrub through the whole gallery without lifting hands off the
      // keyboard. Works whether the lightbox is open or not — if it
      // IS open, the lightbox content updates with the new selection.
      if (isOpen) {
        lbStep(e.key === 'ArrowLeft' ? -1 : 1);
      } else {
        const list = filteredMainOutputs();
        const idx = lbStepIndex(list, activePath, e.key === 'ArrowLeft' ? -1 : 1);
        const next = idx >= 0 ? list[idx] : null;
        if (next && typeof selectOutput === 'function') selectOutput(next.path);
      }
      e.preventDefault();
    }
  });
})();

// Toast helper — non-blocking confirmation pattern, stacks at the
// bottom-center of the viewport. Use for delete confirmation, "moved
// to Trash" feedback, save success, etc. Auto-dismisses after
// `duration` ms (default 4 s; pass `duration: 0` to keep it up until the
// person closes it — every toast gets a close control, see below). Pass
// `kind: "success" | "warning" | "danger"` to tint the border + icon.
//
// SYS-09: this used to accept only an options OBJECT, but three call
// sites in health.js called `phosToast(message, 'warn')` /
// `phosToast(message, 'error')` — a bare string. `opts.kind` on a string
// is silently `undefined` (no throw), so those three failures rendered
// as neutral "info" toasts and vanished in 3 s with no color, no icon,
// no way to tell they were errors. Accepting the string shorthand here,
// and normalizing the two aliases those call sites actually used ('warn'
// -> 'warning', 'error' -> 'danger'), fixes them without having to catch
// every future caller that reaches for the shorter form.
function phosToast(message, opts) {
  if (typeof opts === 'string') opts = { kind: opts };
  opts = opts || {};
  const kindAliases = { warn: 'warning', err: 'danger', error: 'danger' };
  const kind = kindAliases[opts.kind] || opts.kind;
  const c = document.getElementById('phosToast');
  if (!c) return null;
  const msg = String(message);
  const duration = (opts.duration === 0) ? 0 : (opts.duration || 4000);
  const arm = (el) => {
    if (el._toastTimer) clearTimeout(el._toastTimer);
    if (duration <= 0) return;
    el._toastTimer = setTimeout(() => {
      if (!el.isConnected) return;
      el.classList.add('is-leaving');
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }, duration);
  };
  const slot = opts.slot ? String(opts.slot) : '';
  const icon = opts.icon
            || (kind === 'success' ? 'ph-check-bold'
            :  kind === 'danger'  ? 'ph-x-circle'
            :  kind === 'warning' ? 'ph-warning-fill'
                                       : 'ph-info');
  // Single-slot replacement: an update channel (e.g. slot: 'app-update') replaces
  // its own toast in place instead of stacking a second one at the bottom.
  if (slot) {
    const slotted = Array.prototype.find.call(c.children, (el) =>
      el.classList && el.classList.contains('phos-toast')
      && !el.classList.contains('is-leaving') && el.dataset.slot === slot);
    if (slotted) {
      slotted.dataset.msg = msg;
      slotted.dataset.count = '1';
      slotted.classList.remove('phos-toast-success', 'phos-toast-warning', 'phos-toast-danger');
      if (kind === 'success' || kind === 'warning' || kind === 'danger') {
        slotted.classList.add('phos-toast-' + kind);
      }
      const useEl = slotted.querySelector('svg.ph use');
      if (useEl) useEl.setAttribute('href', '#' + icon);
      const msgEl = slotted.querySelector('.phos-toast-msg');
      if (msgEl) msgEl.textContent = msg;
      const cnt = slotted.querySelector('.phos-toast-count');
      if (cnt) cnt.remove();
      arm(slotted);
      return slotted;
    }
  }
  // FILM-03: A REFUSAL REPEATED IS NOT A NEW MESSAGE. Holding ⌥→ against a
  // clip already hard against its neighbour fired the same "nothing to
  // give" toast once per keypress and covered the timeline in identical
  // copies (shots_film/13_after_nudge.png). The same text still on screen
  // gets a ×N counter and a fresh dismiss timer instead of a new stack —
  // only while it is still THIS message; a different one still stacks.
  const dupe = Array.prototype.find.call(c.children, (el) =>
    el.classList && el.classList.contains('phos-toast')
    && !el.classList.contains('is-leaving') && el.dataset.msg === msg);
  if (dupe) {
    const n = (parseInt(dupe.dataset.count || '1', 10) || 1) + 1;
    dupe.dataset.count = String(n);
    let cnt = dupe.querySelector('.phos-toast-count');
    if (!cnt) {
      cnt = document.createElement('span');
      cnt.className = 'phos-toast-count';
      dupe.appendChild(cnt);
    }
    cnt.textContent = '×' + n;
    arm(dupe);
    return dupe;
  }
  const el = document.createElement('div');
  el.className = 'phos-toast';
  el.dataset.msg = msg;
  el.dataset.count = '1';
  if (slot) el.dataset.slot = slot;
  if (kind === 'success' || kind === 'warning' || kind === 'danger') {
    el.classList.add('phos-toast-' + kind);
  }
  el.innerHTML =
    `<svg class="ph" aria-hidden="true"><use href="#${icon}"/></svg>` +
    `<span class="phos-toast-msg"></span>` +
    `<button type="button" class="phos-toast-close" aria-label="${TA('queue.dismiss', 'Dismiss')}">&times;</button>`;
  el.querySelector('.phos-toast-msg').textContent = msg;
  // SYS-09: every toast can be closed by hand; FILM-03's arm() owns the
  // auto-dismiss timer so a de-duplicated repeat can re-arm it.
  el.querySelector('.phos-toast-close').onclick = () => {
    if (el._toastTimer) clearTimeout(el._toastTimer);
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    el.addEventListener('animationend', () => el.remove(), { once: true });
  };
  c.appendChild(el);
  arm(el);
  return el;
}

// Animate the active output (photo only). Mirrors animateFromPhoto's
// shape — pre-fills the i2v form from the active entry's path and the
// sidecar's prompt if there is one. Sidecar fetch is best-effort; if it
// fails (or there isn't one), we still animate with an empty prompt so
// the user can type their own.
async function animateActive() {
  if (!activePath) return;
  const o = findOutputByPath(activePath);
  let prompt = '';
  if (o && o.has_sidecar) {
    try {
      const r = await fetch('/sidecar?path=' + encodeURIComponent(activePath));
      if (r.ok) {
        const data = await r.json();
        // Image sidecars use schema "phosphene/library/image@1" with
        // a top-level `prompt`; video sidecars nest it under `params`.
        // Cover both shapes so the UI works regardless of source.
        prompt = _displayPromptFor((data && (data.prompt || (data.params && data.params.prompt))) || '');
      }
    } catch (e) {}
  }
  if (typeof animateFromPhoto === 'function') {
    animateFromPhoto({path: activePath, prompt: prompt});
  }
}

// "Edit this" on a photo: Images opens with it as Picture 1 (imgStudioEditPicture, stage.js).
function editPhotoActive() {
  if (!activePath) return;
  const o = (typeof findOutputByPath === 'function') ? findOutputByPath(activePath) : null;
  const hint = (o && (o.prompt || o.title)) ? String(o.prompt || o.title).slice(0, 80) : '';
  if (typeof imgStudioEditPicture === 'function') imgStudioEditPicture(activePath, hint);
}

// VC-04: Hide used to be a silent one-way door — no toast, no undo, no way
// back short of a raw /output/show curl. It stays reversible on disk either
// way (the file never moves), but the UI now says so and gives Undo right
// where the click happened, plus a "Hidden" toggle in the Outputs filters
// (see setHiddenFilter) for anyone who dismissed the toast.
function clearPlayerToEmpty() {
  activePath = null;
  const wrap = document.getElementById('playerWrap');
  if (wrap) {
    wrap.classList.add('empty');
    wrap.innerHTML =
      '<div class="ps-empty">' +
        '<div class="ps-empty-icon" aria-hidden="true">' +
          '<svg width="56" height="56" viewBox="0 0 56 56" fill="none">' +
            '<circle cx="28" cy="28" r="22" stroke="currentColor" stroke-width="1.5" stroke-opacity="0.35"/>' +
            '<path d="M23 19 L37 28 L23 37 Z" fill="currentColor" fill-opacity="0.45"/>' +
          '</svg>' +
        '</div>' +
        '<div class="ps-empty-title">' + escapeHtml(T('queue.empty_no_outputs', 'No outputs yet')) + '</div>' +
        '<div class="ps-empty-sub">' + escapeHtml(T('queue.empty_generate_sub', 'Generate something on the left and the result lands here.')) + '</div>' +
      '</div>';
  }
  const ovTop = document.getElementById('playerOverlayTop');
  if (ovTop) ovTop.style.display = 'none';
  const ovAct = document.getElementById('playerOverlayActions');
  if (ovAct) ovAct.style.display = 'none';
  if (typeof updateModelCredit === 'function') { try { updateModelCredit(''); } catch (e) {} }
}

async function hide(path) {
  await fetch('/output/hide?path='+encodeURIComponent(path),{method:'POST'});
  if (typeof activePath !== 'undefined' && activePath === path && !(typeof filterMode !== 'undefined' && filterMode === 'hidden') && typeof clearPlayerToEmpty === 'function') {
    clearPlayerToEmpty();
  }
  outputsCacheMutated([path]); currentOutputs = []; poll();
  const name = String(path).split('/').pop();
  const el = phosToast(T('queue.hidden', 'Hidden · ') + name, { kind: 'success', duration: 7000 });
  if (el) {
    const a = document.createElement('a');
    a.href = '#'; a.className = 'phos-toast-action'; a.textContent = T('queue.undo', 'Undo');
    a.onclick = (ev) => { ev.preventDefault(); el.remove(); unhide(path); };
    el.appendChild(a);
  }
}
async function unhide(path) {
  await fetch('/output/show?path='+encodeURIComponent(path),{method:'POST'});
  outputsCacheMutated([]); currentOutputs = []; poll();
}

async function deleteOutput(path) {
  // Per-card × button. Moves the media (and any sibling sidecar JSON)
  // to the macOS Trash via /output/delete — files are recoverable
  // from Finder Trash via Cmd-Z right after, or by dragging them out
  // of the Trash bin later. Toast confirms the move; if the user was
  // viewing this clip in the expand lightbox, that closes too.
  if (!path) return;
  const base = path.split('/').pop();
  const _isPic = /\.(png|jpe?g|webp)$/i.test(base);
  if (!confirm((_isPic ? T('queue.delete_this_picture', 'Delete this picture?') : T('queue.delete_this_video', 'Delete this video?')) + '\n\n' + base +
               T('queue.it_goes_to_the_trash', '\n\nIt goes to the Trash, so you can still get it back.'))) return;
  try {
    const fd = new URLSearchParams();
    fd.set('path', path);
    const r = await fetch('/output/delete', { method: 'POST', body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      phosToast(T('queue.delete_failed', 'Delete failed: ') + (data.error || ('HTTP ' + r.status)),
                { kind: 'danger', duration: 5000 });
      return;
    }
    // If the deleted clip was open in the expand lightbox, close it —
    // otherwise the lightbox sits there pointing at a 404 URL.
    if (activePath === path) {
      activePath = null;
      const lb = document.getElementById('expandLightbox');
      if (lb && lb.style.display === 'flex' && typeof closeExpandLightbox === 'function') {
        closeExpandLightbox();
      }
      if (typeof clearPlayerToEmpty === 'function') clearPlayerToEmpty();
    }
    // The Show-all cache too, or filteredMainOutputs() resurrects it (UI-06).
    outputsCacheMutated([path]);
    if (typeof IMG_STUDIO !== 'undefined' && Array.isArray(IMG_STUDIO.refs)) { IMG_STUDIO.refs.forEach((ref, idx) => { if (ref && ref.path === path && typeof imgStudioClearRef === 'function') imgStudioClearRef(idx); }); } currentOutputs = [];
    poll();
    // Undo puts back exactly what this delete moved (/output/restore takes
    // the server's one-time token, never a path from here).
    const el = phosToast(T('queue.moved_to_trash', 'Moved to Trash · ') + base, { kind: 'success', duration: 8000 });
    if (el && data.undo) {
      const a = document.createElement('a');
      a.href = '#'; a.className = 'phos-toast-action'; a.textContent = T('queue.undo', 'Undo');
      a.onclick = (ev) => { ev.preventDefault(); el.remove(); restoreDeleted(data.undo, path); };
      el.appendChild(a);
    }
  } catch (e) {
    phosToast(T('queue.delete_error', 'Delete error: ') + (e.message || 'unknown'),
              { kind: 'danger', duration: 5000 });
  }
}

async function openOutputsFolder() {
  // One-click Reveal in Finder. Global, lives in the Outputs header so
  // it isn't duplicated per-card. macOS `open <dir>` — Phosphene is
  // Apple Silicon-only, no cross-platform branch.
  try {
    const r = await fetch('/output/open_folder', { method: 'POST' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      alert(T('queue.open_folder_failed', 'Open folder failed: ') + (data.error || ('HTTP ' + r.status)));
    }
  } catch (e) {
    alert(T('queue.open_folder_error', 'Open folder error: ') + (e.message || 'unknown'));
  }
}
function hideActive() { if (activePath) hide(activePath); }

function useAsExtendSourcePath(path) {
  // VA-09: Extend switched the mode but not the tab, so pressing it from
  // Audio/One Shot/Images set mode=extend behind a hidden #genForm (0 px
  // tall) — same root cause as VA-08's Load Params, same fix.
  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  // 4.19: an H3 clip continues on H3 (its own motion and voice carry on);
  // any other clip keeps the engine the user has chosen.
  const _o = (typeof findOutputByPath === 'function') ? findOutputByPath(path) : null;
  // Codex r6 sweep: go through Text (valid on both engines), then H3, then Extend. Switching the
  // engine from an LTX-only mode is refused, and Extend on LTX is refused on Q4-tier Macs: there any
  // clip continues on Hailuo H3 when it can, otherwise the form is left as it was, with the reason.
  const _h3Ext = typeof h3CanServe === 'function' && h3CanServe('extend') && typeof setEngine === 'function';
  // Under 48 GB LTX cannot extend at all, so the only engine that can is H3 with Extend (Codex r6-4 #2:
  // H3 selected but too old to extend fell back to LTX Extend).
  const _ltxNoExtend = globalThis.PHOSPHENE_CAP_TIER === 'q4';
  if (_ltxNoExtend && !_h3Ext) {
    if (typeof phosToast === 'function') phosToast(T('queue.extend_needs_more_memory', 'Extend with LTX needs a Mac with 48 GB or more. On this Mac, clips continue with Hailuo H3 once it is installed.'), { kind: 'warn', duration: 7000 });
    return;
  }
  if (_h3Ext && ((_o && h3ClipIsH3(_o)) || _ltxNoExtend)) {
    setMode('t2v');
    setEngine('h3');
  }
  setMode('extend');
  document.getElementById('video_path').value = path;
  document.getElementById('extendSrcSelect').value = path;
  updateDerived();
  document.querySelector('aside.form-pane').scrollTop = 0;
}
function useAsExtendSource() { if (!activePath) return alert(T('queue.pick_an_output_first', 'Pick an output first.')); useAsExtendSourcePath(activePath); }

// 4.19: Add sound — the clip on screen goes to Hailuo H3's Add sound form
// (the Extend panel's source picker), engine switched to H3. Nothing renders
// until Generate; the prompt is left for the user to describe the sound.
function useAsAddSoundSource(path) {
  path = path || activePath;
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), { kind: 'warn' }); return; }
  if (typeof h3CanServe !== 'function' || !h3CanServe('v2a')) {
    phosToast(distText(T('queue.add_sound_needs_hailuo_h3', 'Add sound needs Hailuo H3 with an up-to-date runner — press Update in Pinokio.'),
                       T('queue.add_sound_needs_a_hailuo', 'Add sound needs a Hailuo H3 update. Phosphene installs it by itself. If this message stays, quit and reopen Phosphene.')), { kind: 'warn', duration: 6000 });
    return;
  }
  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  // Through Text (valid on both engines), then H3, then Add sound: from an LTX-only mode (Upscale,
  // Colorize…) H3 would refuse the switch and leave LTX's controls on an Add sound that runs on H3.
  setMode('t2v');
  if (typeof setEngine === 'function') setEngine('h3');
  setMode('v2a');
  document.getElementById('video_path').value = path;
  const sel = document.getElementById('extendSrcSelect');
  if (sel) sel.value = path;
  updateDerived();
  document.querySelector('aside.form-pane').scrollTop = 0;
  phosToast(T('queue.clip_loaded_into_add_sound', 'Clip loaded into Add sound — describe the sound you want, then Generate.'), { kind: 'success' });
}

// ====== Recent clips picker (feedback 6 #3, 22 Nov 2026) ======
// One compact picker for every mode that starts from a clip: Extend and Add sound (#video_path),
// Colorize, Upscale & Face Fix, Motion Control and Re-voice. A strip of the latest videos (the same
// poster frames as Outputs, small; click to choose), "Browse…" for any file on this Mac, and the
// path box kept for pasting. The old dropdowns stay in the page (hidden) for code that sets them.
const CLIP_PICK_MAX = 12;
const CLIP_PICK_MAX_UPLOAD = 64 * 1024 * 1024;   // the /upload cap (routes_files.py)
function clipPickVideos() {
  return (globalThis.currentOutputs || []).filter(o => outputKind(o) === 'video').slice(0, CLIP_PICK_MAX);
}
function _clipPickCurrent(box) {
  if (box.dataset.pick === 'revoice') return (typeof REVOICE !== 'undefined' && REVOICE && REVOICE.path) || '';
  const inp = document.getElementById(box.dataset.input || '');
  return inp ? String(inp.value || '').trim() : '';
}
function clipPickMark(box) {
  const cur = _clipPickCurrent(box);
  box.querySelectorAll('.clip-pick-thumb').forEach(b => {
    const on = !!cur && b.dataset.path === cur;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}
function clipPickMarkAll() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('.clip-pick').forEach(clipPickMark);
}
function clipPickRenderAll() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const vids = clipPickVideos();
  const sig = vids.map(o => `${o.path}|${o.mtime || ''}|${o.name || ''}`).join(';');
  document.querySelectorAll('.clip-pick').forEach(box => {
    const strip = box.querySelector('.clip-pick-strip');
    if (!strip) return;
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      const vq = (typeof _posterVersionQuery === 'function') ? _posterVersionQuery : () => '';
      strip.innerHTML = vids.map(o => `<button type="button" class="clip-pick-thumb" role="option" aria-selected="false" data-path="${escapeHtml(o.path)}" title="${escapeHtml(o.name || String(o.path).split('/').pop())}"><img src="/poster?path=${encodeURIComponent(o.path)}${vq(o)}" alt="" loading="lazy" draggable="false"></button>`).join('');
      strip.hidden = !vids.length;
    }
    clipPickMark(box);
  });
}
function clipPickChoose(box, path, name) {
  if (!box || !path) return;
  if (box.dataset.pick === 'revoice') {
    if (typeof revoiceUseSource === 'function') revoiceUseSource(path, name);
    clipPickMark(box);
    return;
  }
  const inp = document.getElementById(box.dataset.input || '');
  if (!inp) return;
  inp.value = path;
  const sel = box.dataset.select ? document.getElementById(box.dataset.select) : null;
  if (sel) sel.value = path;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  inp.title = path;
  try { inp.scrollLeft = inp.scrollWidth; } catch (_) {}   // the file name end, not the folder start
  clipPickMark(box);
  if (typeof updateDerived === 'function') updateDerived();
}
async function clipPickUpload(box, file) {
  if (!box || !file) return;
  if (box.dataset.pick === 'revoice') { if (typeof revoiceUpload === 'function') revoiceUpload(file); return; }
  const say = (msg, kind) => { if (typeof phosToast === 'function') phosToast(msg, { kind: kind || 'warn', duration: 6000 }); };
  if (!/^video\//.test(file.type || '') && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name || '')) {
    say(T('queue.clip_pick_not_video', 'Choose a video file (MP4, MOV, M4V, WEBM or MKV).')); return;
  }
  if (file.size > CLIP_PICK_MAX_UPLOAD) {
    say(T('queue.clip_pick_too_big', 'This file is bigger than 64 MB. Paste its path in the box below instead.')); return;
  }
  const btn = box.querySelector('.clip-pick-browse');
  const label = btn ? btn.textContent : '';
  box.classList.add('is-busy');
  if (btn) { btn.disabled = true; btn.textContent = T('queue.clip_pick_adding', 'Adding…'); }
  try {
    const fd = new FormData(); fd.append('audio', file);
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || T('queue.clip_pick_upload_failed', 'Could not add this file.'));
    clipPickChoose(box, data.path, file.name);
  } catch (e) {
    say(T('queue.clip_pick_upload_failed', 'Could not add this file.') + ' ' + (e.message || e), 'danger');
  } finally {
    box.classList.remove('is-busy');
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}
(function wireClipPicks() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('.clip-pick').forEach(box => {
    box.addEventListener('click', (e) => {
      const thumb = e.target.closest('.clip-pick-thumb');
      if (thumb) { clipPickChoose(box, thumb.dataset.path, thumb.title); return; }
      if (e.target.closest('.clip-pick-browse')) {
        const f = box.dataset.pick === 'revoice' ? document.getElementById('revoiceFile') : box.querySelector('.clip-pick-file');
        if (f) f.click();
      }
    });
    const f = box.querySelector('.clip-pick-file');
    if (f) f.addEventListener('change', () => { const file = f.files && f.files[0]; f.value = ''; clipPickUpload(box, file); });
    const inp = box.dataset.input ? document.getElementById(box.dataset.input) : null;
    if (inp) inp.addEventListener('input', () => clipPickMark(box));
    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    box.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); box.classList.add('dragover'); } });
    box.addEventListener('dragleave', () => box.classList.remove('dragover'));
    box.addEventListener('drop', (e) => {
      box.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) { e.preventDefault(); e.stopPropagation(); clipPickUpload(box, file); }
    });
  });
})();

// W6 (2026-10-19): Add sound was nearly undiscovered (3 renders in 14 days
// against 115 Lip-sync), so every SILENT clip offers it where the user is
// already looking — on its gallery card and in the player. Silence is decided
// server-side (list_outputs `silent`: no sound track, or a track of digital
// silence; null while not known yet). What a clip is offered:
//   'run'    — H3 can make sound for it now;
//   'update' — H3 is installed but its runner predates Add sound;
//   'needs'  — this Mac can run H3 but it is not installed;
//   ''       — nothing (it has sound, not known yet, or H3 can't run here).
function addSoundOffer(o) {
  if (!o || o.silent !== true || outputKind(o) !== 'video') return '';
  if (typeof h3CanServe === 'function' && h3CanServe('v2a')) return 'run';
  const h3 = (window._ENGINE_PROBES && window._ENGINE_PROBES.h3) || {};
  if (h3.available) return 'update';
  return h3.capable ? 'needs' : '';
}
// The player's half: one line in the meta strip ("No sound · Add sound", a
// button when H3 can run it, a plain sentence when it needs installing or
// updating) and the Add sound action highlighted. Its own element, so a later
// /status poll that learns the clip is silent can update it without reloading
// the video (the level check runs server-side in the background).
function syncPlayerSoundOffer(o) {
  const meta = document.getElementById('playerOverlayMeta');
  const btn = document.getElementById('addSoundBtn');
  const offer = addSoundOffer(o);
  if (btn) btn.classList.toggle('po-act-suggest', offer === 'run');
  if (!meta) return;
  let el = document.getElementById('poSoundOffer');
  if (!offer) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('span');
    el.id = 'poSoundOffer';
    el.className = 'po-sound-offer';
    meta.appendChild(el);
  }
  if (el.dataset.offer === offer) return;
  el.dataset.offer = offer;
  el.innerHTML = '<span class="po-dot"></span>' + (offer === 'run'
    ? '<button type="button" class="po-silent po-silent-add" onclick="useAsAddSoundSource()"'
      + ' title="Hailuo H3 makes sound for this clip — the picture stays exactly as it is.">'
      + '<svg class="ph" aria-hidden="true"><use href="#ph-speaker-slash"/></svg>No sound · Add sound</button>'
    : '<span class="po-silent">No sound · Add sound needs '
      + (offer === 'update' ? T('queue.a_hailuo_h3_update', 'a Hailuo H3 update') : 'Hailuo H3') + '</span>');
}
async function restoreDeleted(token, path) {
  try {
    const fd = new URLSearchParams();
    fd.set('undo', token);
    const r = await fetch('/output/restore', { method: 'POST', body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      phosToast(data.error || T('queue.could_not_put_it_back', 'Could not put it back. It is still in the Trash.'),
                { kind: 'danger', duration: 6000 });
      return;
    }
    outputsCacheMutated([]);
    currentOutputs = [];
    await poll();
    if (path && typeof selectOutput === 'function') { try { selectOutput(path); } catch (e) {} }
    phosToast(T('queue.put_back', 'Put back · ') + String(path || '').split('/').pop(), { kind: 'success' });
  } catch (e) {
    phosToast(T('queue.could_not_put_it_back_err', 'Could not put it back: ') + (e.message || 'unknown'), { kind: 'danger', duration: 5000 });
  }
}
function deleteActive() { if (activePath) deleteOutput(activePath); }

// The card's "Add sound": show the clip in the player AND land in Add sound
// with it picked — the same door the player's own Add sound button opens.
function addSoundFromCard(path) {
  if (typeof selectOutput === 'function') selectOutput(path);
  useAsAddSoundSource(path);
}

// VA-38: hands a published Windows-partial to Extend as its source. Not a
// byte-exact resume of the original chain's plan (that would need the
// failure-path exception handler to thread window index / tail state back
// out through the job dict, which this session did not build) — a
// pragmatic equivalent built on Extend's own already-proven path: the
// partial clip IS the finished prefix, Extend continues it.
function windowsContinueFromPartial(path) {
  if (!path) { alert(T('queue.pick_an_output_first', 'Pick an output first.')); return; }
  useAsExtendSourcePath(path);
  if (typeof phosToast === 'function') {
    phosToast(T('queue.this_clip_is_what_finished', 'This clip is what finished before the Windows chain stopped — ')
      + T('queue.extend_continues_it_the_prompt', 'Extend continues it. The prompt below is the ORIGINAL clip’s; edit it ')
      + T('queue.for_what_should_happen_next', 'for what should happen next.'), { duration: 7000 });
  }
}

// "Continue the song" (VA-36 / build item 2, report_video-advanced.txt).
// Opens the NEXT lip-sync clip anchored on THIS one's most-closed-mouth
// frame near its end (never the literal last frame — a2v's own last frame
// is usually mid-syllable), with Start at moved forward to where that frame
// sits in the song. This is a new render, not a video-level "continue" —
// Extend's job (regenerate joint LTX audio over new frames) is exactly
// wrong here, which is why it's swapped out for a2v clips.
async function continueSongFromClip(path) {
  if (!path) { alert(T('queue.pick_an_output_first', 'Pick an output first.')); return; }
  try {
    // Restore the source clip's own recipe first (audio file, prompt,
    // canvas, strength, LoRAs) — loadParams() reads the CURRENTLY SELECTED
    // output's sidecar, so this only applies when the clip being continued
    // is the one on screen (true from the player button; a defensive no-op
    // otherwise rather than restoring the wrong clip's params).
    // A refused reload (e.g. Hailuo H3 not ready) stops here: never continue with the previous song (Codex r6-8 #1).
    if (activePath === path && (await loadParams()) === false) return;
    const r = await fetch('/a2v/continue_song', { method: 'POST', body: new URLSearchParams({ clip: path }) });
    const res = await r.json();
    if (!res.ok) {
      const msg = res.error || 'Could not continue the song';
      if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 6000 });
      else alert(msg);
      return;
    }
    audioModeSet('drive');
    if (typeof workflowSwitch === 'function') workflowSwitch('audio');
    const det = document.getElementById('mvOneShotDetails');
    if (det) det.open = true;
    // Override with the CONTINUATION: anchor on the closed-mouth frame,
    // Start at moved to where it sits in the song.
    pickerSetImage('a2v_image', res.anchor_image, { snapAspect: false });
    const startEl = document.getElementById('audioStudioStart');
    if (startEl) {
      startEl.value = String(res.audio_start_time);
      if (typeof audioStudioDurationChanged === 'function') audioStudioDurationChanged();
    }
    requestAnimationFrame(() => {
      if (det) det.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    if (typeof phosToast === 'function') {
      phosToast(T('queue.continuing_from', 'Continuing from ') + res.audio_start_time.toFixed(1)
        + T('queue.s_anchored_on_the_last', 's, anchored on the last closed-mouth frame.'), { kind: 'success' });
    }
  } catch (e) {
    const msg = T('queue.continue_the_song_failed', 'Continue the song failed: ') + (e.message || e);
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger' });
    else alert(msg);
  }
}

// "Retake a moment" (VA-26). Regenerates one interior stretch of a finished
// clip via the engine's RetakePipeline (Extend's own backend), while the
// rest of the clip is preserved. A player action, not a full Extend-style
// mode switch — the form lives in its own small modal (retakeModal) rather
// than taking over #genForm, since this is a one-shot fix on an existing
// clip, not a new render recipe to keep tweaking.
let _retakeSourcePath = null;
// 4.17.0 render check: Retake shares Extend's size cap (tier_max_dim
// ("extend")), so on a capped Mac a 720x1280 clip came back 416x768 while the
// modal promised everything outside the stretch "kept exactly as it was".
// Say the cap before the render, the way refreshExtendClampNote does for
// Extend. PURE (tier in, text out) so it is tested by executing it.
function retakeClampNoteText(tier) {
  const t = tier || {};
  const cap = Number(t.extend_max_dim || 0);
  if (!cap) return '';
  return T('queue.on_this_mac_retake_works', 'On this Mac ({v}), Retake works at up to {cap}px ', {v: t.label || 'this tier', cap})
    + T('queue.on_the_longer_side_a', 'on the longer side: a bigger clip is downscaled first, so the new clip ')
    + T('queue.can_come_out_smaller_than', 'can come out smaller than this one. The original stays as it is.');
}
function openRetakeModal(path) {
  if (!path) { alert(T('queue.pick_a_clip_first', 'Pick a clip first.')); return; }
  _retakeSourcePath = path;
  const modal = document.getElementById('retakeModal');
  const status = document.getElementById('retakeStatus');
  const promptEl = document.getElementById('retakePrompt');
  const startEl = document.getElementById('retakeStart');
  const endEl = document.getElementById('retakeEnd');
  if (status) status.textContent = '';
  const clampEl = document.getElementById('retakeClampNote');
  if (clampEl) {
    const note = retakeClampNoteText((typeof BOOT !== 'undefined' && BOOT && BOOT.tier) || {});
    clampEl.textContent = note;
    clampEl.hidden = !note;
  }
  if (promptEl) promptEl.value = '';
  if (startEl) startEl.value = '0';
  if (endEl) endEl.value = '1';
  // Best-effort prefill of the clip's own prompt (so "leave blank to reuse
  // this clip's own prompt" has something visible to confirm) and its
  // duration (so From/To default inside the real clip length rather than
  // an arbitrary 0-1s guess).
  fetch('/sidecar?path=' + encodeURIComponent(path)).then(r => r.ok ? r.json() : null).then(data => {
    if (!data || _retakeSourcePath !== path) return;
    const p = data.params || {};
    if (promptEl && !promptEl.value) promptEl.placeholder = String(p.prompt || data.prompt || '').slice(0, 200);
    const o = (typeof findOutputByPath === 'function') ? findOutputByPath(path) : null;
    if (o && o.clip_sec && endEl) endEl.value = String(Math.min(o.clip_sec, 2).toFixed(1));
    if (o && o.clip_sec) { startEl.max = String(o.clip_sec); endEl.max = String(o.clip_sec); }
  }).catch(() => {});
  if (modal) modal.style.display = 'flex';
}
function closeRetakeModal() {
  const modal = document.getElementById('retakeModal');
  if (modal) modal.style.display = 'none';
  _retakeSourcePath = null;
}
async function submitRetake() {
  if (!_retakeSourcePath) { closeRetakeModal(); return; }
  const status = document.getElementById('retakeStatus');
  const btn = document.getElementById('retakeSubmitBtn');
  const start = parseFloat((document.getElementById('retakeStart') || {}).value || '0') || 0;
  const end = parseFloat((document.getElementById('retakeEnd') || {}).value || '0') || 0;
  if (end <= start) {
    if (status) status.textContent = T('queue.end_must_be_after_start', 'End must be after start.');
    return;
  }
  const promptEl = document.getElementById('retakePrompt');
  let prompt = (promptEl && promptEl.value.trim()) || '';
  if (!prompt) {
    // Fall back to the source clip's own prompt — the server also defaults
    // p["prompt"] from the form, but make_job's own fallback is the generic
    // "A cinematic atmospheric scene", which is wrong here; read the
    // source's real prompt from its sidecar placeholder we filled in above.
    prompt = (promptEl && promptEl.placeholder) || '';
  }
  const keepSoundEl = document.getElementById('retakeKeepSound');
  const keepSound = !keepSoundEl || keepSoundEl.checked;
  if (btn) btn.disabled = true;
  if (status) status.textContent = T('queue.queueing', 'Queueing…');
  try {
    const fd = new URLSearchParams();
    fd.set('mode', 'retake');
    fd.set('video_path', _retakeSourcePath);
    fd.set('prompt', prompt);
    fd.set('retake_start_sec', String(start));
    fd.set('retake_end_sec', String(end));
    if (!keepSound) fd.set('retake_audio_action', 'regenerate');
    fd.set('preset_label', T('queue.retake', 'Retake ') + start.toFixed(1) + 's-' + end.toFixed(1) + 's');
    const r = await fetch('/queue/add', { method: 'POST', body: fd });
    const res = await r.json().catch(() => ({}));
    if (!r.ok || res.error) throw new Error(res.error || ('HTTP ' + r.status));
    if (typeof phosToast === 'function') {
      phosToast(T('queue.retake_queued', 'Retake queued (') + start.toFixed(1) + 's–' + end.toFixed(1)
        + T('queue.s_lands_next_to_the', 's) — lands next to the original, watch Now'), { kind: 'success' });
    }
    closeRetakeModal();
    if (typeof poll === 'function') poll();
  } catch (e) {
    const msg = T('queue.retake_failed', 'Retake failed: ') + (e.message || e);
    if (status) status.textContent = msg;
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 6000 });
  } finally {
    if (btn) btn.disabled = false;
  }
}

// UPSCALE & FACE FIX — the one-click clip action. The server builds the job
// (the face-safe recipe, the clip's own prompt and seed) so the player, the
// Outputs cards, the history rows and the Editor queue exactly the same thing.
// The fixed clip lands NEXT TO the original as a new file; nothing is
// overwritten. `opts.board` + `opts.clip` = ordered from an Editor clip, which
// makes the Editor offer the swap when it lands.
const FACE_FIX_NAME = T('queue.upscale_face_fix', 'Upscale & Face Fix');
// A clip that already went through Upscale & Face Fix (or an older ×2 pass):
// the lane names its outputs <stem>_x2_<stamp>.mp4; hand-made finals carry
// _x2f / x2_faithful / _bizvoice (built from an ×2) in the path.
function isUpscaledPath(p) {
  return /(_x2(_|f|\.)|x2_faithful|x2_levelled|_bizvoice)/i.test(String(p || ''));
}
async function faceFixClip(path, opts) {
  opts = opts || {};
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return null; }
  const fd = new URLSearchParams();
  fd.set('path', path);
  if (opts.board) fd.set('board', opts.board);
  if (opts.clip) fd.set('clip', opts.clip);
  let r;
  try { r = await (await fetch('/queue/facefix', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  const name = String(path).split('/').pop();
  if (r && !r.ok && r.pinokio && typeof pinokioReuseToast === 'function') {
    // Pinokio already has the adapter: offer to use it from there first, download second.
    pinokioReuseToast(r, () => faceFixClip(path, opts));
    return r;
  }
  if (!r || !r.ok) {
    phosToast((r && r.error) || (FACE_FIX_NAME + T('queue.could_not_be_queued', ' could not be queued.')),
              { kind: 'danger', duration: 9000 });
    return r;
  }
  if (opts.btnId) { try { _flashActionDone(opts.btnId, T('queue.queued', 'Queued')); } catch (e) {} }
  // VA-22: was untruncated prose that clipped at 1440px and never said the
  // size — the real number the server just computed (no eta shown: one
  // measurement at 1024×576 exists, not a lane table, so a guessed time
  // would be exactly the kind of promise this review is about).
  const sizeNote = (r.target_w && r.target_h) ? (' · ' + r.target_w + '×' + r.target_h) : '';
  phosToast(r.duplicate
    ? (FACE_FIX_NAME + (r.running ? T('queue.is_already_rendering_for', ' is already rendering for ') : T('queue.is_already_queued_for', ' is already queued for '))
       + name + '.')
    : (opts.doneHint || (FACE_FIX_NAME + ' queued' + sizeNote
       + T('queue.lands_next_to_the_original', ' — lands next to the original.'))),
    { kind: 'success', duration: 6000 });
  try { poll(); } catch (e) {}
  return r;
}
function faceFixActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return faceFixClip(activePath, { btnId: 'faceFixBtn' });
}

// Fix small faces (Pro): Hailuo H3 redraws each small face of the clip up close and puts it back. A new file; the rest of
// the picture and the sound stay as they are.
async function h3FaceClip(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return null; }
  if (!document.documentElement.dataset.pro) { openProModal(null, 'feature_gate', null, 'chip.h3-small-faces'); return null; }
  let r;
  try { r = await (await fetch('/queue/h3_face', { method: 'POST', body: new URLSearchParams({ path }) })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (r && r.pro_required) { openProModal(null, 'feature_gate', null, 'chip.h3-small-faces'); return r; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || T('queue.h3_face_failed', 'Fix small faces could not be queued.'), { kind: 'danger', duration: 9000 });
    return r;
  }
  phosToast(r.duplicate ? T('queue.h3_face_twice', 'Fix small faces is already queued for this clip.')
    : T('queue.h3_face_queued', 'Fix small faces is queued. A new clip lands next to this one. Each face takes a little over 4 minutes for a 5-second clip on an M4 Max.'), { kind: 'success', duration: 6000 });
  try { poll(); } catch (e) {}
  return r;
}
function h3FaceActive() { return h3FaceClip(activePath); }

// ---- VC-18/37: the clip toolbar's "More" menu ------------------------------
// Sharp export, Use last frame, Open in Editor, Reveal in Finder — four
// actions that don't earn a permanent icon slot next to Params/Extend/
// Upscale, so they live in one small popover instead (kebabToggle below).
// Each function works from an explicit path so the SAME code drives the
// toolbar button (activePath) and the lightbox's row (openExpandLightbox
// wires them with the path of whatever is currently expanded).

async function queueSharpExport(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return null; }
  const fd = new URLSearchParams();
  fd.set('path', path);
  let r;
  try { r = await (await fetch('/queue/sharp_export', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  const name = String(path).split('/').pop();
  if (!r || !r.ok) {
    const msg = (r && r.code === 'sharp_filter_missing')
      ? T('sharp.filter_missing', 'Sharp export needs the ffmpeg cas sharpening filter, which this ffmpeg build does not include.')
      : ((r && r.error) || 'Sharp export could not be queued.');
    phosToast(msg, { kind: 'danger', duration: 9000 });
    return r;
  }
  phosToast(r.duplicate
    ? (T('queue.sharp_export_is_already_queued', 'Sharp export is already queued for ') + name + '.')
    : (T('queue.sharp_export_queued_for', 'Sharp export queued for ') + name + T('queue.a_sharper_file_lands_next', ' — a sharper file lands next to it in Outputs.')),
    { kind: 'success', duration: 6000 });
  try { poll(); } catch (e) {}
  return r;
}
function sharpExportActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return queueSharpExport(activePath);
}

async function queueVerticalExport(path, ratio, fill) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return null; }
  const ai = fill === 'ai';
  // Free Macs see what Pro is instead of a refusal toast (the server refuses too).
  if (ai && !document.documentElement.dataset.pro) { openProModal(null, 'feature_gate', null, 'chip.vertical-ai-fill'); return null; }
  const fd = new URLSearchParams();
  fd.set('path', path);
  fd.set('ratio', ratio || '9:16');
  fd.set('fill', ai ? 'ai' : 'blur');
  let r;
  try { r = await (await fetch('/queue/vertical_export', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  const name = String(path).split('/').pop();
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'Make it vertical could not be queued.',
              { kind: 'danger', duration: 9000 });
    return r;
  }
  phosToast(r.duplicate
    ? (T('queue.make_it_vertical_is_already', 'Make it vertical is already queued for ') + name + '.')
    : ai
      ? (T('queue.make_it_vertical_ai_fill_2', 'Make it vertical (AI fill) queued for ') + name + T('queue.ai_paints_above_and_below', ' — AI paints above and below. It takes about 15 minutes for a 5-second clip.'))
      : (ratio && ratio !== '9:16' ? T('queue.a_ratio_copy_is_queued_for', 'A {ratio} copy is queued for {name} — it lands next to the clip in Outputs, with a blurred fill.', {ratio, name}) : T('queue.make_it_vertical_is_queued_for', 'Make it vertical is queued for {name} — it lands next to the clip in Outputs, with a blurred fill.', {name})),
    { kind: 'success', duration: 6000 });
  try { poll(); } catch (e) {}
  return r;
}
// ---- One quiet line under a Make it vertical copy, once ------------------------------------------------------
// Free, blurred copy: what Pro adds. Pro, AI copy: that AI fill is on with their Pro. Pro, blurred copy: that AI fill
// is in the same menu. Shown on the first such copy only; it stays on that copy until the x, then never again.
// Remembered in this browser (localStorage); if storage is unavailable the line simply shows for that clip.
const VH_KEY = 'phos_hint_make_vertical';
function _vhState() { try { return JSON.parse(localStorage.getItem(VH_KEY) || 'null'); } catch (e) { return null; } }
function _vhSave(v) { try { localStorage.setItem(VH_KEY, JSON.stringify(v)); } catch (e) {} }
function verticalHintUpdate(o) {
  const box = document.getElementById('verticalHint');
  if (!box) return;
  const fill = o && o.vertical;
  const st = _vhState();
  if (!fill || (st && (st.dismissed || st.path !== o.path))) { box.hidden = true; return; }
  if (!st) _vhSave({ path: o.path });
  const pro = !!document.documentElement.dataset.pro;
  // The same lead words and colour as every Pro note (proNoteHtml, settings.js).
  const text = !pro
    ? T('queue.your_tall_copy_is_ready', 'Your tall copy is ready. Pro adds: Make it vertical (AI fill), real picture above and below instead of a blur.')
    : fill === 'ai'
      ? T('queue.on_with_your_pro_make', 'On with your Pro: Make it vertical (AI fill). The top and bottom of this copy are real picture.')
      : T('queue.on_with_your_pro_make_2', 'On with your Pro: Make it vertical (AI fill), in the same menu, paints real picture instead of a blur.');
  const m = /^(.*?)(Pro adds:|On with your Pro:)\s*(.*)$/.exec(text);
  document.getElementById('verticalHintText').innerHTML = m
    ? escapeHtml(m[1]) + `<span class="pro-lead">${m[2]}</span> ` + escapeHtml(m[3]) : escapeHtml(text);
  document.getElementById('verticalHintPro').hidden = pro;
  box.hidden = false;
}
// ---- Pro speed-up: a sped-up clip whose sound came out near silent ------------------------------------------------
// Never hidden: the note stays under that clip, with one click to render the same clip again the usual way
// (same prompt, seed and settings; /queue/retry with the speed-up switched off for that render only).
function speedupQuietUpdate(o) {
  const box = document.getElementById('speedupQuiet');
  if (!box) return;
  const id = o && o.speedup_quiet;
  box.hidden = !id;
  if (!id) return;
  box.dataset.jobId = id;
  document.getElementById('speedupQuietText').textContent =
    T('queue.this_clip_s_sound_came', 'This clip\u2019s sound came out almost silent, and the prompt asked for sound. That can happen with the Pro speed-up.');
}
async function speedupQuietRetry() {
  const box = document.getElementById('speedupQuiet');
  const id = box && box.dataset.jobId;
  if (!id) return;
  await retryJob(id, { overrides: { pro_speedup_choice: 'off', pro_fast_draft: 'off' } });
  phosToast(T('queue.queued_again_without_the_speed', 'Queued again without the speed-up: same prompt, seed and settings.'), { kind: 'success', duration: 5000 });
}
function verticalHintDismiss() {
  const st = _vhState() || {};
  _vhSave(Object.assign(st, { dismissed: true }));
  const box = document.getElementById('verticalHint');
  if (box) box.hidden = true;
}

function verticalExportActive(ratio, fill) {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return queueVerticalExport(activePath, ratio, fill);
}

async function useLastFramePath(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return; }
  phosToast(T('queue.grabbing_the_last_frame', 'Grabbing the last frame…'), { duration: 2500 });
  const fd = new URLSearchParams();
  fd.set('path', path);
  let r;
  try { r = await (await fetch('/output/last_frame', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'Could not grab the last frame.', { kind: 'danger', duration: 9000 });
    return;
  }
  // Same seam Animate-from-photo uses: leave Studio workflows, switch to
  // i2v, drop the frame into the image picker so its preview updates too.
  if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  setMode('i2v');
  if (typeof pickerSetImage === 'function') {
    pickerSetImage('image', r.path, { snapAspect: false });
  } else {
    document.getElementById('image').value = r.path;
  }
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;
  if (typeof updateDerived === 'function') updateDerived();
  phosToast(T('queue.last_frame_loaded_as_the', 'Last frame loaded as the i2v reference — ready for a fresh take.'), { kind: 'success' });
}
function useLastFrameActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return useLastFramePath(activePath);
}

async function revealClipInFinder(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return; }
  const fd = new URLSearchParams();
  fd.set('path', path);
  let r;
  try { r = await (await fetch('/output/reveal', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) phosToast((r && r.error) || 'Could not open Finder.', { kind: 'danger' });
}
function revealActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return revealClipInFinder(activePath);
}

// ---- Share (growth pass, 2026-10-19) ----------------------------------------
// Nothing in the panel helped a clip leave the Mac with its origin attached:
// the top 5% of installs make 58% of all renders and every one of them went
// out unattributed. Share does the two things a post needs and nothing else:
// a one-line caption with the link on the clipboard, and the file selected in
// Finder, ready to drag into X / Reddit / Discord. No upload, no watermark,
// no account; the fleet only learns that the button was used.
const SHARE_CAPTION = T('queue.made_on_my_mac_with', 'Made on my Mac with Phosphene, free open-source AI video that runs locally: https://github.com/mrbizarro/phosphene');

function _copyText(text) {
  const legacy = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  };
  if (!navigator.clipboard || !navigator.clipboard.writeText) return Promise.resolve(legacy());
  return navigator.clipboard.writeText(text).then(() => true).catch(() => legacy());
}

async function shareClip(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return; }
  const copied = await _copyText(SHARE_CAPTION);
  const fd = new URLSearchParams();
  fd.set('path', path);
  let r;
  try { r = await (await fetch('/output/reveal', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false }; }
  const shown = !!(r && r.ok);
  try { _uiEvent('feature_used', {feature: 'share'}); } catch (_) {}
  const msg = copied && shown ? T('queue.caption_copied_and_the_clip', 'Caption copied, and the clip is selected in Finder. Drag it into your post and paste.')
            : copied ? T('queue.caption_copied_use_reveal_in', 'Caption copied. Use Reveal in Finder to grab the file.')
            : shown ? T('queue.the_clip_is_selected_in', 'The clip is selected in Finder. Caption: ') + SHARE_CAPTION
            : T('queue.could_not_copy_or_open', 'Could not copy or open Finder. Caption: ') + SHARE_CAPTION;
  phosToast(msg, { kind: copied || shown ? 'success' : 'danger', duration: 8000 });
}
function shareActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return shareClip(activePath);
}

async function openClipInEditor(path) {
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return; }
  // The film that is open in the Editor takes it, else the newest one. With no film yet the clip starts one, the same empty
  // one the Editor itself opens with.
  const open = typeof SBE !== 'undefined' && SBE.open ? SBE.id : '';
  if (open && (SBE.pool || []).some(row => row.path === path)) { edOpenBoard(open); return; }      // it is in that film already
  let id = open || (typeof SB !== 'undefined' && SB.boards && SB.boards.length ? (SB.boards[0] || {}).id : '');
  if (!id) {
    try { id = (await (await fetch('/storyboard/new-sequence', { method: 'POST', body: new URLSearchParams() })).json()).id; } catch (_) { id = ''; }
    if (!id) { phosToast(T('agentMode.door.no_answer', 'Phosphene did not answer. Try again in a moment. If it stays like this, quit and reopen Phosphene.'), { kind: 'danger' }); return; }
  }
  const fd = new URLSearchParams();
  fd.set('id', id); fd.set('path', path);
  let r;
  try { r = await (await fetch('/storyboard/add-shot', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) { phosToast((r && r.error) || 'Could not add the clip.', { kind: 'danger' }); return; }
  phosToast(T('queue.added_to', 'Added to "') + (r.title || 'the film') + T('queue.opening_the_editor', '" — opening the Editor.'), { kind: 'success' });
  if (typeof edOpenBoard === 'function') edOpenBoard(id);
}
function openActiveInEditor() { return openClipInEditor(activePath); }

// Generic kebab/popover controller — shared by the player's More menu and
// the LoRA row's ⋯ menu (VC-42). id === the .kebab-pop element's id.
// Closing on an outside click and on Escape is wired once, module-load time.
function kebabToggle(id, forceOpen) {
  const pop = document.getElementById(id);
  if (!pop) return;
  const willOpen = typeof forceOpen === 'boolean' ? forceOpen : !pop.classList.contains('open');
  document.querySelectorAll('.kebab-pop.open').forEach(p => { if (p !== pop) p.classList.remove('open'); });
  pop.classList.toggle('open', willOpen);
}
(function _wireKebabOutsideClick() {
  document.addEventListener('click', (ev) => {
    if (ev.target.closest && ev.target.closest('.kebab-wrap')) return;
    document.querySelectorAll('.kebab-pop.open').forEach(p => p.classList.remove('open'));
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') document.querySelectorAll('.kebab-pop.open').forEach(p => p.classList.remove('open'));
  });
})();

// NEW TAKE (VC-03) — "I like this, give me another": same recipe, a fresh
// seed, queued at once. Sourced from the clip's own sidecar server-side
// (/queue/newtake), so it works on anything still in the gallery, not only
// a recent job. Published on globalThis so the board's own New Take
// (FILM-22) can call this instead of re-deriving "same recipe, new seed" a
// second time — one seed helper, shared.
async function newTakeFromPath(path, opts) {
  opts = opts || {};
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return null; }
  const fd = new URLSearchParams();
  fd.set('path', path);
  let r;
  try { r = await (await fetch('/queue/newtake', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  const name = String(path).split('/').pop();
  if (!r || !r.ok) {
    if (r && r.code === 'pack_missing' && r.what === 'base_models'
        && _videoModelOfferDownloadModal(r.error, { downloading: !!r.downloading })) {
      return r;
    }
    phosToast((r && r.error) || 'New take could not be queued.',
              { kind: 'danger', duration: 7000 });
    return r;
  }
  if (opts.btnId) { try { _flashActionDone(opts.btnId, T('queue.queued', 'Queued')); } catch (e) {} }
  const etaMin = (typeof r.eta_sec === 'number' && r.eta_sec > 0)
    ? Math.max(1, Math.round(r.eta_sec / 60)) : null;
  phosToast(T('queue.new_take_queued_for', 'New take queued for ') + name
    + (etaMin ? (T('queue.about', ' · about ') + etaMin + T('queue.min_same_as_last_time', ' min, same as last time')) : ''),
    { kind: 'success', duration: 6000 });
  try { poll(); } catch (e) {}
  return r;
}
function newTakeActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return newTakeFromPath(activePath, { btnId: 'newTakeBtn' });
}

// ---- destructive queue controls (VC-05, VC-06, VC-35, H3-11) --------------
//
// Stop and Clear used to be armed at all times, right next to Generate, with
// no cost shown and no way back — the exact shape VC-35 calls out ("Trash
// asks, Hide/Stop/Clear don't"). This is the one place both are wired: idle
// disables Stop, real elapsed time gates whether it asks first, and a
// chained One Shot gets the option to keep what already finished instead of
// an all-or-nothing kill. Runs every poll() cycle — cheap DOM writes, no
// network of its own.
// VC-04: the reopened way back for anything hidden from the player. Flips
// filterMode (boot.js) between 'visible' and 'hidden' and re-polls so
// /status fetches with include_hidden=1 — the same plumbing the old
// Visible/Hidden segmented control drove, left in place when that control
// was removed.
function toggleHiddenFilter() {
  filterMode = (filterMode === 'hidden') ? 'visible' : 'hidden';
  try { renderCarousel(); } catch (e) {}
  poll();
}
function _syncHiddenFilterToggle(s) {
  const btn = document.getElementById('hiddenFilterToggle');
  if (!btn) return;
  const n = (s && s.hidden_count) || 0;
  btn.style.display = (n > 0 || filterMode === 'hidden') ? '' : 'none';
  btn.classList.toggle('active', filterMode === 'hidden');
  btn.textContent = filterMode === 'hidden' ? T('queue.showing_hidden_back_to_outputs', 'Showing hidden — back to Outputs') : `Hidden (${n})`;
  btn.title = filterMode === 'hidden'
    ? T('queue.show_the_regular_gallery_again', 'Show the regular gallery again')
    : `${n} output${n === 1 ? '' : 's'} hidden from the gallery — click to see and restore them`;
}

// VC-03: the seed-locked chip. Shows whenever #seed holds a real (locked)
// value instead of -1/random, wherever it came from (Load Params, typing
// one in by hand, a saved draft restored on reload — VC-38). ✕ is the one
// click back to a fresh roll on the next Generate.
function _syncSeedLockChip() {
  const chip = document.getElementById('seedLockChip');
  const valEl = document.getElementById('seedLockValue');
  const seedEl = document.getElementById('seed');
  if (!chip || !valEl || !seedEl) return;
  const raw = String(seedEl.value || '').trim();
  const locked = raw !== '' && raw !== '-1';
  chip.hidden = !locked;
  if (locked) valEl.textContent = 'seed ' + raw;
}
function clearSeedLock() {
  const seedEl = document.getElementById('seed');
  if (!seedEl) return;
  seedEl.value = '-1';
  _syncSeedLockChip();
  if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
}

function _syncDestructiveQueueButtons(s) {
  // Stop's enabled state + title are set once, in poll() (SYS-10d/VC-05 —
  // the `.js-stop-btn` block), on the same buttons this used to reach via
  // [data-role="stop-btn"]; two writers on one poll made the title flicker.
  const queued = (s && s.queue) || [];
  document.querySelectorAll('[data-role="clear-queue-btn"]').forEach(btn => {
    btn.disabled = queued.length === 0;
    const label = btn.querySelector('.clear-queue-label');
    const text = queued.length ? T('queue.clear_queue_n', 'Clear queue ({count})', {count: queued.length}) : T('queue.clear_queue', 'Clear queue');
    if (label) label.textContent = text; else btn.title = text;
    btn.title = queued.length
      ? TP('queue.remove_waiting_render_the_running', queued.length, {one: 'Remove {count} waiting render — the running one continues. Undo brings them right back.', other: 'Remove {count} waiting renders — the running one continues. Undo brings them right back.'})
      : T('queue.nothing_waiting_in_the_queue', 'Nothing waiting in the queue');
  });
}

// See _syncDestructiveQueueButtons for why Stop is disabled when idle. Once
// something is rendering: a chained One Shot always offers the safer
// "finish this part, then stop" choice alongside a hard stop; an ordinary
// render under 2 minutes old stops at once (too little is at stake to make
// the user click twice), past that it asks and says what is lost.
function requestStop(opts) {
  // opts.onStop: a caller-side loop to break when the user actually stops
  // (confirmed, not cancelled) — the Lip-sync "Split into clips" chain (VA-30)
  // queues its next part client-side and must not outlive a Stop.
  const onStop = (opts && typeof opts.onStop === 'function') ? opts.onStop : null;
  const cur = LAST_STATUS && LAST_STATUS.current;
  if (!cur) { if (onStop) onStop(); return; }
  const cp = cur.params || {};
  const isTake = !!cp.take;
  const progress = cur.progress || {};
  // H3-11's other half: a plain chained H3 render (10/15 s+, no One Shot
  // wrapper) is still ONE job with several windows — window/window_total are
  // already live in cur.progress (the Now-card ETA reads the same fields).
  // (4.17: offered only when the H3 runner can keep finished windows on a
  // stop — BOOT.tier.h3_stop_after_window; today's runner writes its one
  // output after the last window, so a mid-chain stop keeps nothing.)
  const isH3Chain = !isTake && String(cp.engine || '').toLowerCase() === 'h3'
    && Number(progress.window_total || 1) > 1
    && !!(typeof BOOT !== 'undefined' && (BOOT.tier || {}).h3_stop_after_window);
  const startedTs = Number(cur.started_ts) || 0;
  const now = Number((LAST_STATUS && LAST_STATUS.server_now) || (Date.now() / 1000));
  const elapsedMin = startedTs ? Math.max(0, (now - startedTs) / 60) : 0;
  const promptSnippet = (typeof snippet === 'function') ? snippet(cp.prompt || '', 60) : (cp.prompt || '').slice(0, 60);
  const hasDialog = typeof _phModalShow === 'function';

  // 4.17 Codex SAFETY-3: both stops name the job this dialog describes. A
  // confirmation left open while that job finished used to stop whatever
  // started next; the server now refuses a stale id (409) and nothing stops.
  const jobQ = cur.id ? ('?id=' + encodeURIComponent(cur.id)) : '';
  const doHardStop = () => {
    if (onStop) onStop();
    api('/stop' + jobQ, 'POST').then(d => {
      if (d && d.error) phosToast(T('queue.that_render_already_finished_nothing', 'That render already finished — nothing was stopped.'), { kind: 'info' });
      poll();
    }).catch(e => { phosToast((e && e.message) || 'Could not stop.', { kind: 'danger' }); poll(); });
  };
  const doStopAfterPart = (label) => {
    if (onStop) onStop();
    fetch('/stop/after_part' + jobQ, { method: 'POST' }).then(r => r.json()).then(d => {
      phosToast(d && d.ok
        ? T('queue.stopping_after_this_keeping_everything', 'Stopping after this {label} — keeping everything already rendered.', {label})
        : ((d && d.error) || `Could not stop after this ${label}.`),
        { kind: d && d.ok ? 'success' : 'danger', duration: 6000 });
      poll();
    }).catch(() => phosToast(T('queue.could_not_stop_after_this', 'Could not stop after this {label}.', {label}), { kind: 'danger' }));
  };

  if ((isTake || isH3Chain) && hasDialog) {
    const tp = isTake ? (cur.take_progress || {}) : progress;
    const done = isTake ? (tp.part || 0) : Math.max(0, Number(progress.window || 1) - 1);
    const total = isTake ? (tp.parts || (cp.take.parts && cp.take.parts.length) || 0)
                          : Number(progress.window_total || 0);
    const unit = isTake ? 'part' : 'window';
    // The unit word shown to people (the code keeps 'part'/'window' as values).
    const unitWord = isTake ? T('queue.unit_part', 'part') : T('queue.unit_window', 'window');
    _phModalShow({
      tone: 'danger', kicker: isTake ? T('queue.stop_this_one_shot', 'Stop this One Shot?') : T('queue.stop_this_chained_render', 'Stop this chained render?'),
      title: promptSnippet ? `Stop "${promptSnippet}"?` : T('queue.stop_this_render', 'Stop this render?'),
      body: (done > 0 ? `${unit === 'part' ? T('queue.part', 'Part') : T('queue.window', 'Window')} ${done} of ${total || '?'} is finishing. `
                       : `The first ${unit} is still rendering. `)
          + T('queue.stop_after_this_keeps_everything', 'Stop after this {unit} keeps everything already rendered', {unit: unitWord})
          + (isTake ? T('queue.and_joins_it_into_a', ' and joins it into a shorter clip. ') : T('queue.as_a_shorter_clip', ' as a shorter clip. '))
          + T('queue.stop_now_throws_away_the', 'Stop now throws away the {unit} in progress too', {unit: unitWord})
          + (isH3Chain ? T('queue.and_this_engine_may_not', ' — and this engine may not be able to save anything at all mid-window.') : '.'),
      primaryLabel: T('queue.stop_after_this', 'Stop after this {unit}', {unit: unitWord}), onPrimary: () => doStopAfterPart(unit),
      secondaryLabel: T('queue.stop_now_loses_this', 'Stop now (loses this {unit})', {unit: unitWord}), onSecondary: doHardStop,
    });
    return;
  }
  if (elapsedMin < 2) { doHardStop(); return; }
  if (hasDialog) {
    const mins = Math.max(1, Math.round(elapsedMin));
    _phModalShow({
      tone: 'danger', kicker: T('queue.stop_this_render', 'Stop this render?'),
      title: promptSnippet ? `Stop "${promptSnippet}"?` : T('queue.stop_this_render', 'Stop this render?'),
      body: `About ${mins} min of work will be lost, and the next render reloads the model from scratch.`,
      primaryLabel: T('queue.stop', 'Stop'), onPrimary: doHardStop,
      secondaryLabel: T('queue.keep_rendering', 'Keep rendering'),
    });
    return;
  }
  doHardStop();   // no dialog available — fail open rather than do nothing
}

// VC-06: Clear still empties the queue in one click (the label now says how
// many, and it's disabled at zero), with Undo instead of asking first.
// 4.17 Codex SAFETY-8/9/10: Undo restores what the SERVER removed — the
// token /queue/clear returns — not this page's last poll. The poll could be
// a second stale (a job the worker already started came back as a duplicate;
// one another tab added was lost), and the old replay minted new ids, which
// cut storyboard shots off from their restored jobs.
function requestClearQueue() {
  const queued = (LAST_STATUS && LAST_STATUS.queue) || [];
  if (!queued.length) return;
  api('/queue/clear', 'POST').then((d) => {
    poll();
    const n = Number((d && d.cleared) || 0);
    const token = d && d.undo_token;
    if (!n) return;
    let el = phosToast(`Cleared ${n} queued render${n === 1 ? '' : 's'} (the running one continues)`,
      { kind: 'success', duration: 8000 });
    if (!el || !token) return;
    const a = document.createElement('a');
    a.href = '#'; a.className = 'phos-toast-action'; a.textContent = T('queue.undo', 'Undo');
    a.onclick = async (ev) => {
      ev.preventDefault(); el.remove();
      try {
        const r = await fetch('/queue/restore', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const d = await r.json().catch(() => ({}));
        const pending = d.refused || [];
        if ((!r.ok || !d.ok) && !pending.length) throw new Error(h3RefsResponseError(d) || ('HTTP ' + r.status));
        const restored = (typeof d.restored === 'number') ? d.restored : (d.ok ? n : 0);
        if (restored) phosToast(`Restored ${restored} render${restored === 1 ? '' : 's'}`, { kind: 'success' });
        if (pending.length) {
          const message = [...new Set(pending.map(h3RefsResponseError))].join(' ');
          el = phosToast(message, { kind: 'warning', duration: d.retry_ms || 7000 });
          if (el && d.retry_ms > 0) {
            a.textContent = T('queue.retry', 'Retry');
            el.appendChild(a);
          }
        }
      } catch (e) {
        phosToast(T('queue.could_not_restore_the_queue', 'Could not restore the queue: ') + (e.message || e), { kind: 'danger', duration: 7000 });
      }
      poll();
    };
    el.appendChild(a);
  });
}

// VA-17 / H3-11: the two ways back for a One Shot that stopped or failed
// mid-chain, driven from the recovery bar's `data-path` (main.js's
// delegated click handler reads it and calls these). "Resume" picks the
// take back up from the next part; "Join what's done" publishes exactly
// what finished as a shorter clip — never a false "the whole thing failed"
// with no clip to show for it.
async function takeResumeFromPath(path) {
  if (!path) return;
  const fd = new URLSearchParams(); fd.set('path', path);
  let r;
  try { r = await (await fetch('/take/resume', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    if (r && r.code === 'pack_missing' && r.what === 'base_models'
        && _videoModelOfferDownloadModal(r.error, { downloading: !!r.downloading })) {
      return;
    }
    phosToast((r && r.error) || 'Could not resume this One Shot.', { kind: 'danger', duration: 7000 });
    return;
  }
  phosToast(T('queue.resuming_from_part_of', 'Resuming from part {v} of {v2}', {v: (r.resumed_from_part || 0) + 1, v2: r.total_parts || '?'}),
    { kind: 'success', duration: 6000 });
  poll();
}
async function takeJoinPartialFromPath(path) {
  if (!path) return;
  const fd = new URLSearchParams(); fd.set('path', path);
  let r;
  try { r = await (await fetch('/take/join_partial', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'Could not join what finished.', { kind: 'danger', duration: 7000 });
    return;
  }
  phosToast(`Joined ${r.parts_joined} part${r.parts_joined === 1 ? '' : 's'} into one clip.`,
    { kind: 'success', duration: 6000 });
  currentOutputs = []; outputsCacheMutated([]); poll();
}

// Upscale & Face Fix presets — hidden numbers the server maps to how the
// render starts; the pills are the only thing the user touches. `keep_shot`
// is the preset; the Face Fix pill also pins the start and the step count
// (the other pills clear them so the server's own mapping applies).
function setUpscalePreset(btn) {
  const v = (btn && btn.dataset && btn.dataset.keep) || '1.0';
  const inp = document.getElementById('keep_shot');
  if (inp) inp.value = v;
  const st = document.getElementById('upscale_start');
  if (st) st.value = (btn && btn.dataset && btn.dataset.start) || '';
  const sp = document.getElementById('upscale_steps');
  if (sp) sp.value = (btn && btn.dataset && btn.dataset.steps) || '';
  document.querySelectorAll('#upscalePresetGroup .pill-btn').forEach(b =>
    b.classList.toggle('active', b === btn));
}

// Put a saved {path, strength} list into the LoRA picker (Load Params and
// Finish share this). Re-decorated with name + trigger words from
// _knownUserLoras so the chips render nicely.
//
// `scaleV` is the SOURCE recipe's h3_lora_scale_v (absent on sidecars written
// before the stamp existed = 0). Each restored strength keeps it, so the
// server can migrate an old automatic strength instead of reading it as a
// deliberate modern pick (Codex H3-03); setLoraStrength drops it on an edit.
function _restoreLoraPicker(list, scaleV) {
  if (!Array.isArray(list)) return;
  const sv = (scaleV === undefined || scaleV === null) ? null
    : (Number.isFinite(Number(scaleV)) ? Number(scaleV) : 0);
  _activeLoras = list.map(l => {
    const path = l && l.path;
    const strength = (l && typeof l.strength === 'number') ? l.strength : 1.0;
    const meta = (Array.isArray(_knownUserLoras)
                  ? _knownUserLoras.find(u => u.path === path)
                  : null) || {};
    return {
      path,
      strength,
      ...(sv === null ? {} : { scale_v: sv }),
      name: meta.name || (path ? path.split('/').pop() : 'LoRA'),
      trigger_words: meta.trigger_words || [],
      compatible_modes: meta.compatible_modes || ['unknown'],
    };
  }).filter(x => x.path);
  if (typeof renderLorasList === 'function') {
    try { renderLorasList(); } catch (_) {}
  }
  if (typeof _serializeLoras === 'function') {
    try { _serializeLoras(); } catch (_) {}
  }
}

// VC-03: what Load Params most recently restored into the Video form, for
// the Generate-time duplicate check below. null until the first Load Params
// of the session; stays set until the next one (a second Generate press on
// an untouched form should still warn).
let _loadedRecipeSnapshot = null;

function _plainAuthoringPrompt(p) {
  p = p || {};
  let lang = String(p.dialogue_lang || '').trim();
  const rawEnginePrompt = String(p.prompt || '');
  if (!lang) {
    const mLang = rawEnginePrompt.match(/<d>\s*\[([^\]]+)\]/i);
    if (mLang) lang = String(mLang[1] || '').trim();
  }
  if (typeof p.prompt_plain === 'string' && p.prompt_plain.trim()) {
    return { text: p.prompt_plain, lang };
  }
  let s = rawEnginePrompt;
  const ltxCue = '\nAudio: clear natural spoken dialogue in a quiet room, no music.';
  if (s.endsWith(ltxCue)) s = s.slice(0, -ltxCue.length);
  s = s.replace(/(^|\n)([ \t]*[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .'-]{0,60}?)\s*:\s*<d>\s*(?:\[([^\]]+)\])?\s*([\s\S]*?)<\/d>/giu,
    (_m, lead, who, lg, body) => {
      if (lg && !lang) lang = String(lg).trim();
      const txt = String(body || '').replace(/\s+/g, ' ').trim();
      return `${lead}${who.trim()}: ${txt}`;
    });
  s = s.replace(/<d>\s*(?:\[([^\]]+)\])?\s*([\s\S]*?)<\/d>/gi, (_m, lg, body) => {
    if (lg && !lang) lang = String(lg).trim();
    const txt = String(body || '').replace(/\s+/g, ' ').trim();
    return `"${txt}"`;
  });
  s = s.split('\n').map(line => {
    const ms = line.match(/^(\s*)([\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .'-]{0,60}?)\s+says(?:\s+clearly)?\s*:\s*["\u201c](.+?)["\u201d]\s*$/iu);
    return ms ? `${ms[1]}${ms[2].trim()}: ${ms[3].trim()}` : line;
  }).join('\n');
  return { text: s, lang };
}

async function loadParams(recipe) {
  // 4.17 Codex SAFETY-4: `recipe` ({params}) applies a QUEUED job's recipe
  // with no sidecar fetch — editQueuedJob() restores through this one
  // complete path (engine, H3 tier/speed/window prompts, LTX windows,
  // steps, export method, keyframes, character, LoRAs) instead of its own
  // short field list, which left the rest of the form as it was and let
  // "Update job" turn an H3 job into an LTX one.
  const _queueEdit = !!(recipe && recipe.params);
  let data;
  if (_queueEdit) {
    data = recipe;
  } else {
    if (!activePath) return;
    const r = await fetch('/sidecar?path='+encodeURIComponent(activePath));
    if (!r.ok) return;
    data = await r.json();
  }
  const p = data.params;
  // Codex r6-5 #2: under 48 GB, LTX cannot run Keyframes or Extend; an H3 recipe of either needs a ready
  // H3. Without it, say so and leave the form (and any queued job being edited) exactly as it was,
  // instead of rewriting it as an LTX Text job.
  const _say = (msg) => { if (typeof phosToast === 'function') phosToast(msg, { kind: 'warn', duration: 7000 }); };
  // Codex r6-7 #4: an H3 recipe (any surface: Video form, Lip-sync, One Shot, Add sound) needs an H3
  // that can run its mode; otherwise it is refused, never rewritten as an LTX job.
  // Codex r6-8 #4: a sidecar without a recipe (a plain picture's) has nothing to load; refuse it before the
  // voice pickers below are touched. Old One Shot takes (top-level take) and Ideogram captions have paths.
  const _legacyTake = !!(data && data.take && data.take.seconds);
  if (!p && !_legacyTake) {
    const _ideoNoP = (typeof _parseIdeoCaption === 'function') ? _parseIdeoCaption((data && data.prompt) || '') : null;
    if (!_ideoNoP) {
      _say(T('queue.recipe_not_restorable', 'This kind of job cannot be reopened in the form.'));
      return false;
    }
  }
  // Codex r6-8 #3: old One Shot takes keep their engine at the top level.
  const _recipeEngine = String((p && p.engine) || (_legacyTake && data.engine) || '').toLowerCase();
  if ((p || _legacyTake) && _recipeEngine === 'h3' && typeof h3CanServe === 'function'
      && h3CanServe(String((p && p.mode) || 't2v')) === false) {
    _say(T('queue.recipe_needs_h3', 'This job was made with Hailuo H3, which is not ready on this Mac. Once Hailuo H3 is installed, load it again.'));
    return false;
  }
  if (p && globalThis.PHOSPHENE_CAP_TIER === 'q4' && (p.mode === 'keyframe' || p.mode === 'extend')) {
    if (String(p.engine || '').toLowerCase() !== 'h3') {
      // Codex r6-6 #1: an LTX Keyframes / Extend job cannot run under 48 GB; never rewrite it as Text.
      _say(T('queue.recipe_ltx_needs_48', 'This job was made with LTX Start & end, Keyframes or Extend, which need a Mac with 48 GB or more. It was not loaded.'));
      return false;
    }
  }
  // Codex r6-7 #1/#2: only recipes the form can hold come in; anything else (Re-voice, speech, training,
  // exports, music, plain picture jobs) or a tool this Mac does not offer is refused before any change.
  const _RESTORABLE = ['t2v', 'i2v', 'i2v_clean_audio', 'keyframe', 'extend', 'v2a', 'a2v', 'control', 'restore', 'upscale', 'ingredients', 'retake'];
  const _ideoEarly = (typeof _parseIdeoCaption === 'function') ? _parseIdeoCaption((data && (data.prompt || (p && p.prompt))) || '') : null;
  if (p && p.mode && !_RESTORABLE.includes(String(p.mode)) && !(p.mode === 'image' && _ideoEarly)) {
    _say(T('queue.recipe_not_restorable', 'This kind of job cannot be reopened in the form.'));
    return false;
  }
  if (p && p.mode === 'ingredients' && typeof ingredientsServed === 'function' && ingredientsServed() === false) {
    _say(T('queue.recipe_no_ingredients', 'This job used Ingredients, which is not available on this Mac. It was not loaded.'));
    return false;
  }
  if (p && p.mode === 'retake') {
    // Codex r6-6 #2: the form has no Retake settings (Retake opens from the player, on its clip);
    // loading one used to turn it into a plain Text job without its segment.
    _say(T('queue.recipe_retake', 'Retake jobs open from the player: select the clip, then use its Retake button.'));
    return false;
  }
  // Every refusal is above: only now does this load own the complete-window flag (Codex r6-8 #2).
  globalThis._h3ChainCompleteList = '';
  await voicesRefresh();
  const methodPicker = document.getElementById('renderVoiceMethod');
  if (methodPicker) methodPicker.value = p?.voice_method || 'voice_pass';
  const voicePicker = document.getElementById('renderVoice');
  if (voicePicker) {
    const hasPerSpeakerVoices = !!(p && (p.voice_route === 'voice_pass' || (Array.isArray(p.voice_phrases) && p.voice_phrases.length > 0)));
    voicePicker.value = p && Object.prototype.hasOwnProperty.call(p, 'voice_id')
      ? (p.voice_id || (hasPerSpeakerVoices ? 'inherit' : 'default'))
      : 'inherit';
  }
  // Image-Studio sidecars (Ideogram 4 etc.) carry a TOP-LEVEL prompt that is a
  // structured caption JSON, not the video params shape below — the p.mode
  // dispatch would dump JSON into the i2v prompt box (or throw when p is
  // undefined). Detect an Ideogram caption and restore it into Image Studio +
  // its visual canvas instead of the video form.
  const _ideoSrc = _parseIdeoCaption((data && (data.prompt || (p && p.prompt))) || '');
  if (_ideoSrc) {
    const wf = document.querySelector('[data-workflow="studio"]');
    if (wf) wf.click();                                          // switch to Images
    const eng = document.getElementById('imgStudioEngine');
    if (eng) {
      eng.value = 'ideogram4_inline';
      if (typeof ideoSyncVisibility === 'function') ideoSyncVisibility();   // reveal the canvas
      if (typeof renderEngineSwitch === 'function') renderEngineSwitch();   // top picker: Ideogram 4
    }
    const pe = document.getElementById('imgStudioPrompt');
    if (pe) pe.value = _ideoSrc.high_level_description || '';
    const ta = document.getElementById('ideoRawJson');
    if (ta) {
      ta.value = JSON.stringify(_ideoSrc, null, 2);
      if (typeof ideoApplyRaw === 'function') { try { ideoApplyRaw(); } catch (_) {} }  // rehydrate boxes
    }
    return;
  }
  // A One Shot reopens as One Shot, before any other branch reads `p` (a
  // character One Shot must not land in the Characters tab as one clip).
  // Takes rendered before 4.16 wrote the LAST PART's sidecar with the take
  // block laid on top: `params` there is a short i2v of the final beats on a
  // handoff frame, and a speech-handoff take had no `params` at all. The
  // top-level take block and prompt are the take's own, so they win there.
  if (data && data.take && data.take.seconds && !(p && p.take && p.take.seconds)
      && typeof oneshotOpenFromParams === 'function') {
    oneshotOpenFromParams(Object.assign({}, p || {}, {
      take: data.take, engine: data.engine || (p && p.engine),
      prompt: data.prompt || '', image: data.image || '',
    }));
    return;
  }
  if (p && p.take && p.take.seconds && typeof oneshotOpenFromParams === 'function') {
    oneshotOpenFromParams(p);
    return;
  }
  if (!p) return;
  // An Audio → Video clip reopens in the Audio tab with its track (LTX-04);
  // the video form below has no field that a2v reads.
  if (p.mode === 'a2v' && typeof a2vLoadParams === 'function') {
    a2vLoadParams(p);
    if (Array.isArray(p.loras)) _restoreLoraPicker(p.loras);
    return;
  }
  // If this clip came from the Characters tab, restore the Characters
  // compose state instead of dumping the user into Manual. The sidecar
  // carries the source flag + the original compose chips verbatim
  // (character_id, framing, duration, prompt_body, quality_choice).
  // Codex r6-7 #3: the old Characters-tab loader lost Image / Image+audio modes and the recipe's engine,
  // kept stale pictures, and toggled the character off on a second load. Characters live in the Video
  // form now, so these recipes take the same full path as every other one (queue edit already did).
  // Character renders are stored with mode='t2v' server-side (the
  // helper actually runs t2v under the hood; 'character' is a UI-only
  // intent that dispatches on character_id presence). Without this
  // check Load Params on a character clip drops the user into plain
  // Text mode and the picker stays hidden — confusing because the
  // strength/quality/loras restore happens but the mode pill says
  // Text. Fixed 2026-05-18: snap to Character mode when the sidecar
  // carries a character_id so the form's UI state matches the saved
  // intent, not the under-the-hood implementation.
  // A One Shot reopens as One Shot — the sidecar's `take` block is the intent;
  // the t2v/i2v underneath is the implementation (the same shape as
  // character_id above). Checked FIRST because a One Shot with an anchor is
  // stored as mode=i2v and would otherwise land in Image mode with its
  // length gone.
  // A One Shot reloads into its own tab, rebuilt from the take block; the
  // video form is left as it was (oneshot.js owns the rest of the restore).
  if (p.take && p.take.seconds && typeof oneshotOpenFromParams === 'function') {
    oneshotOpenFromParams(p);
    return;
  }
  // VA-08: everything below here fills #genForm on the Video tab — upscale,
  // extend, keyframe, i2v, character, t2v. Every branch ABOVE this point
  // already switches to its own tab (Images, One Shot, Audio, Characters);
  // nothing BELOW it did, so pressing Params from Audio/One Shot/Images left
  // the form filled in behind a tab the user was still looking at, at 0
  // height. Switch first, then scroll the pane to the top so the restored
  // recipe is what's on screen, not whatever scroll position was left over.
  if (typeof workflowSwitch === 'function') { try { workflowSwitch('manual'); } catch (e) {} }
  const _lpPane = document.querySelector('aside.form-pane');
  if (_lpPane) _lpPane.scrollTop = 0;
  // An H3 recipe switches the ENGINE before the mode is restored: setMode()'s
  // Q4-tier guard and the LTX Extend clamp both read the engine, so restoring
  // the mode first under LTX snapped H3 Keyframes/Extend to Text and clipped a
  // 15 s H3 Extend to LTX's 10 s (Codex 4.19 #2/#3). The full engine restore
  // further down runs again and lands on the same engine.
  if (String((p && p.engine) || '').toLowerCase() === 'h3'
      && typeof setEngine === 'function' && typeof engineById === 'function' && engineById('h3')) {
    // From an LTX-only mode (Upscale, Colorize…) H3 refuses the switch: step through Text first
    // (Codex r6-4 #1), the recipe's own mode is restored below.
    try { if (typeof engineServesMode === 'function' && !engineServesMode(engineById('h3'), currentMode)) setMode('t2v'); } catch (e) {}
    try { setEngine('h3', { persist: false }); } catch (e) {}
  }
  // Carried context is on unless the recipe says it ran without it; the form
  // has no control for it, so it rides on this and goes back out on submit.
  _h3ContinuityRecipe = (p && (p.h3_continuity === false || p.h3_continuity === 'off')) ? 'off' : 'on';
  if (p.mode === 'upscale') {
    // Upscale & Face Fix reopens in its own lane on the same source clip with
    // the EXACT recipe that ran. A pill lights only when it names that recipe;
    // old sidecars (keep_shot only) match the pill with that strength.
    useAsUpscaleSourcePath(p.upscale_source_path || '');
    const keepN = Number(p.keep_shot != null && p.keep_shot !== '' ? p.keep_shot : 1);
    const keep = String(keepN);                // exact: 0.49 is not 0.5
    const start = String(p.upscale_start || '');
    const steps = String(p.upscale_steps || '');
    const pills = Array.from(document.querySelectorAll('#upscalePresetGroup .pill-btn'));
    const pick = pills.find(b => Number(b.dataset.keep) === keepN
      && (b.dataset.start || '') === start && (b.dataset.steps || '') === steps);
    if (pick) setUpscalePreset(pick);
    else {
      pills.forEach(b => b.classList.remove('active'));
      const set = (idn, v) => { const el = document.getElementById(idn); if (el) el.value = v; };
      set('keep_shot', keep); set('upscale_start', start); set('upscale_steps', steps);
    }
    document.getElementById('prompt').value = p.prompt || '';
    // The source's length, asked on the 1+8k grid ABOVE it: the server floors
    // an off-grid count, and the lane cuts the render back to the source.
    const fr = Number(p.source_frames || p.frames || 0);
    if (fr > 0 && document.getElementById('frames')) {
      const grid = Math.max(9, 1 + 8 * Math.ceil((fr - 1) / 8));
      // frames only: the (hidden) duration box has a 1–20 s range, and a
      // 30 s source written into it would block Generate.
      document.getElementById('frames').value = grid;
    }
    const sd = (p.seed_used != null) ? p.seed_used : p.seed;
    if (sd != null && sd !== '') document.getElementById('seed').value = sd;

    if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
    _flashActionDone('loadParamsBtn', T('queue.loaded', 'Loaded'));
    return;
  }
  // ov-review E-02: the Remix tools used to fall through to the final
  // setMode('t2v') - Load Params of a Control or Colorize clip dropped its
  // source video and the next Generate rendered plain text-to-video. They
  // reopen in their own tool, with their own inputs.
  // A Remake reopens as a Remake (it is stored as mode=control with remake=1).
  else if ((p.mode === 'control' || p.mode === 'remake') && String(p.remake || '') === '1' && typeof rmkOpenFromParams === 'function') {
    setMode('remake');
    rmkOpenFromParams(p);
    _flashActionDone('loadParamsBtn', T('queue.loaded', 'Loaded'));
    return;
  }
  else if (p.mode === 'control' || p.mode === 'restore') {
    setMode(p.mode);
    const srcId = p.mode === 'control' ? 'control_video_path' : 'restore_video_path';
    const srcEl = document.getElementById(srcId);
    if (srcEl) srcEl.value = p[srcId] || '';
  }
  else if (p.mode === 'ingredients') {
    setMode('ingredients');
    let imgs = [];
    try { imgs = JSON.parse(p.ingredient_images_json || '[]'); } catch (e) { imgs = []; }
    _ingredientPaths = (Array.isArray(imgs) ? imgs : [])
      .filter(x => typeof x === 'string' && x).slice(0, 8);
    try { _ingredientSync(); } catch (e) {}
    const _set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    _set('ingredient_action', p.ingredient_action || '');
    if (typeof populateIngredientCharLoras === 'function') {
      try { populateIngredientCharLoras(); } catch (e) {}
    }
    _set('ingredient_char_lora', p.ingredient_char_lora || '');
    _set('ingredient_char_strength', p.ingredient_char_strength || '1.3');
    _set('ingredient_char_trigger', p.ingredient_char_trigger || '');
  }
  else if (p.mode === 'extend') setMode('extend');
  else if (p.mode === 'v2a') setMode('v2a');
  else if (p.mode === 'keyframe') setMode('keyframe');
  else if (p.mode === 'i2v_clean_audio' || p.mode === 'i2v') { setMode('i2v'); document.getElementById('i2vMode').value = p.mode; document.getElementById('mode').value = p.mode; }
  else if (p.character_id) setMode('character');
  else setMode('t2v');
  // Codex r6-5 #1: setMode() re-applies the SAVED engine choice; an H3 recipe goes back to H3 here,
  // before the engine-dependent fields (H3 Extend's 15 s, its canvas) are restored below.
  if (String((p && p.engine) || '').toLowerCase() === 'h3'
      && typeof setEngine === 'function' && typeof engineById === 'function' && engineById('h3')) {
    try { setEngine('h3', { persist: false }); } catch (e) {}
  }
  // Apply quality + aspect FIRST (these stomp on width/height), then
  // override with explicit sidecar values so any custom dims survive.
  const _withdrawn1080 = (p.quality === '1080p'
    && (typeof _ltxQualityOffered !== 'function' || !_ltxQualityOffered('1080p')));
  if (p.quality) setQuality(p.quality);
  if (!_withdrawn1080) {
    if (p.quality === '1080p' && p.width && p.height) {
      setAspect(Number(p.height) > Number(p.width) ? 'vertical' : 'landscape');
    } else if (p.quality !== 'quick' && p.width && p.height) {
      if (typeof BOOT !== 'undefined' && BOOT.ltx?.picker_sizes && p.engine !== 'h3'
          && ['balanced', 'standard'].includes(p.quality)) {
        setAspect(ltxSavedAspect(p));
      } else {
        for (const [k, a] of Object.entries(ASPECTS)) {
          if ((a.w === p.width && a.h === p.height) ||
              (a.h === p.width && a.w === p.height)) { setAspect(k); break; }
        }
      }
    }
    // Now load explicit dims — overrides whatever the preset/aspect set,
    // except 1080p which stays pinned to landscape 1920x1088 or portrait 1088x1920.
    if (p.quality !== '1080p') {
      if (p.width) document.getElementById('width').value = p.width;
      if (p.height) document.getElementById('height').value = p.height;
      if (p.width && typeof rememberLtxPickerSize === 'function') rememberLtxPickerSize(p);
    }
  }
  if (p.accel) setAccel(p.accel);
  // Schedule preset round-trips from day one (the journey audit's rule: a
  // new field ships WITH its restore path or it joins the 20 orphans).
  // Always applied — a clip rendered on Tuned must clear a leftover Fast.
  if (typeof setSchedPreset === 'function') {
    try { setSchedPreset(p.schedule_preset || ''); } catch (e) {}
  }
  // Reference use round-trips from day one; always applied, so a clip
  // rendered on Anchor clears a leftover Inspire.
  if (typeof setI2vRefMode === 'function') {
    try { setI2vRefMode(p.i2v_reference_mode || 'anchor'); } catch (e) {}
    // Crisper detail too: "Update job" posts the whole form, and a clip queued with it came out without it.
    try {
      const crisper = document.getElementById('crisperToggle');
      if (_queueEdit && _recipeEngine !== 'h3' && crisper) { crisper.checked = !!p.crisper_detail; globalThis.crisperRender?.(true); }
    } catch (e) {}
  }
  // SLIDING WINDOWS ARE STORED AS long_mode (LTX-05). make_job turns the
  // form's temporal_mode=windows into long_mode=windows + temporal_mode=native,
  // so restoring temporal_mode alone reopened a windowed clip as Native and
  // dropped its per-window prompts and invariants — the next Generate asked
  // for the whole length in one pass. The window text is always written, so
  // a native clip clears whatever an earlier windowed one left in the box.
  // VA-18: the per-window text now lives in dynamically rendered boxes
  // (windowsDynamicSlots), built from an async /ltx/windows_plan fetch —
  // there is no synchronous textarea to write into any more. Stash the
  // restored array; _renderWindowsSlotsFromPlan consumes it (once) the
  // next time it builds the boxes, which setTemporalMode('windows') below
  // triggers once temporal_mode is actually 'windows' (windowPromptsInput
  // itself is a no-op until then — see its own mode guard).
  const _winInv = document.getElementById('window_invariants');
  const _windowed = p.long_mode === 'windows';
  if (typeof window !== 'undefined') {
    window._pendingWindowPromptsRestore = (_windowed && Array.isArray(p.window_prompts))
      ? p.window_prompts.map(x => String(x || '')) : null;
  }
  if (_winInv) _winInv.value = _windowed ? String(p.window_invariants || '') : '';
  if (_windowed) setTemporalMode('windows');
  else if (p.temporal_mode) setTemporalMode(p.temporal_mode);
  if (p.upscale) setUpscale(p.upscale);
  if (p.upscale_method) setUpscaleMethod(p.upscale_method);
  const _restoredPrompt = (typeof globalThis.plainAuthoringPrompt === 'function' ? globalThis.plainAuthoringPrompt(p) : null) || (() => {
    let lang = String((p && p.dialogue_lang) || '').trim();
    const rawEnginePrompt = String((p && p.prompt) || '');
    if (!lang) {
      const mLang = rawEnginePrompt.match(/<d>\s*\[([^\]]+)\]/i);
      if (mLang) lang = String(mLang[1] || '').trim();
    }
    if (p && typeof p.prompt_plain === 'string' && p.prompt_plain.trim()) return { text: p.prompt_plain, lang };
    let s = rawEnginePrompt;
    const ltxCue = '\nAudio: clear natural spoken dialogue in a quiet room, no music.';
    if (s.endsWith(ltxCue)) s = s.slice(0, -ltxCue.length);
    s = s.replace(/(^|\n)([ \t]*[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .'-]{0,60}?)\s*:\s*<d>\s*(?:\[([^\]]+)\])?\s*([\s\S]*?)<\/d>/giu,
      (_m, lead, who, lg, body) => { if (lg && !lang) lang = String(lg).trim(); return `${lead}${who.trim()}: ${String(body || '').replace(/\s+/g, ' ').trim()}`; });
    s = s.replace(/<d>\s*(?:\[([^\]]+)\])?\s*([\s\S]*?)<\/d>/gi,
      (_m, lg, body) => { if (lg && !lang) lang = String(lg).trim(); return `"${String(body || '').replace(/\s+/g, ' ').trim()}"`; });
    s = s.split('\n').map(line => {
      const ms = line.match(/^(\s*)([\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .'-]{0,60}?)\s+says(?:\s+clearly)?\s*:\s*["\u201c](.+?)["\u201d]\s*$/iu);
      return ms ? `${ms[1]}${ms[2].trim()}: ${ms[3].trim()}` : line;
    }).join('\n');
    return { text: s, lang };
  })();
  document.getElementById('prompt').value = _restoredPrompt.text;
  {
    const dlgSel = document.getElementById('h3DialogueLang');
    if (dlgSel) {
      if (_restoredPrompt.lang) dlgSel.value = _restoredPrompt.lang;
      else dlgSel.selectedIndex = 0;
    }
  }
  if (typeof refreshNoVoiceAuto === 'function') { try { refreshNoVoiceAuto(); } catch (_) {} }
  if (typeof h3SyncPromptHelper === 'function') { try { h3SyncPromptHelper(); } catch (_) {} }
  document.getElementById('negative_prompt').value = p.negative_prompt || '';
  // If the loaded sidecar carried an Avoid value, surface the row so the
  // user can see it without having to click the toggle.
  syncAvoidRowFromValue();
  if (p.frames) { document.getElementById('frames').value = p.frames; document.getElementById('duration').value = framesToDuration(p.frames); }
  if (p.steps) document.getElementById('steps').value = p.steps;
  // Prefer seed_used (the actual integer the helper picked at gen time)
  // over seed (what the user submitted — often `-1` for random). Without
  // this, Load Params on a -1 submission restores -1 and the next render
  // gets a fresh random seed instead of reproducing the original clip.
  // The user can still flip it back to -1 manually if they want a fresh
  // random; the goal is reproducibility by default. Fixed 2026-05-18.
  const seedToRestore = (p.seed_used != null && p.seed_used !== '')
    ? p.seed_used
    : p.seed;
  if (seedToRestore != null) {
    document.getElementById('seed').value = seedToRestore;
    if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
  }
  // Image / keyframes go through pickerSetImage so the preview tile
  // and recent-strip selection state update along with the hidden input.
  let restoredStartImage = p.start_image || '';
  let restoredEndImage = p.end_image || '';
  if (p.mode === 'keyframe') {
    // A recipe brings its own beats: nothing from an earlier, unsent keyframe draft rides along.
    globalThis._kfDraft = null;
    const _kfWrap = document.getElementById('keyframeDynamicSlots');
    if (_kfWrap) { _kfWrap.innerHTML = ''; globalThis._kfRenderedMode = null; }
    let restoredKeyframes = null;
    try {
      const kfs = p.keyframes_json ? JSON.parse(p.keyframes_json) : null;
      if (Array.isArray(kfs) && kfs.length >= 3) {
        restoredKeyframes = kfs;
        restoredStartImage = restoredStartImage || (kfs[0] && kfs[0].image_path) || '';
        restoredEndImage = restoredEndImage || (kfs[kfs.length - 1] && kfs[kfs.length - 1].image_path) || '';
        setKeyframeMode(kfs.length);
      } else {
        setKeyframeMode(p.mid_image ? 3 : 2);
      }
    } catch (_) {
      setKeyframeMode(p.mid_image ? 3 : 2);
    }
    if (Array.isArray(restoredKeyframes) && restoredKeyframes.length >= 3) {
      renderKeyframeDynamicSlots();
      const slots = keyframeTimingSlots(restoredKeyframes.length);
      slots.forEach((slot, i) => {
        const kf = restoredKeyframes[i + 1];
        if (kf && kf.image_path) pickerSetImage(slot.imageKey, kf.image_path, { snapAspect: false });
        const secInp = document.getElementById(slot.secId);
        const frameIndex = kf ? parseInt(kf.frame_index, 10) : NaN;
        if (secInp && Number.isFinite(frameIndex)) {
          window._kfTimingTouched[slot.key] = true;
          secInp.value = (frameIndex / FPS).toFixed(2);
        }
      });
      syncKeyframeTiming();
    } else if (p.mid_image) {
      renderKeyframeDynamicSlots();
      const slot = keyframeTimingSlots(3)[0];
      if (slot) {
        pickerSetImage(slot.imageKey, p.mid_image, { snapAspect: false });
        const secInp = document.getElementById(slot.secId);
        const sec = parseFloat(p.keyframe_mid_seconds || '');
        if (secInp && Number.isFinite(sec)) {
          window._kfTimingTouched[slot.key] = true;
          secInp.value = sec.toFixed(2);
          syncKeyframeTiming();
        }
      }
    }
  }
  if (p.image) {
    pickerSetImage('image', p.image, { snapAspect: false });
    // The saved crop framing, not whatever the form last had (Codex H3-3).
    _setCropFocus('image', _cropFocusFromParams(p));
  }
  // A keyframe recipe owns both ends: a picture it did not have is cleared, so an H3 end-only
  // Start & end never inherits the start picture the form had before (Codex r6 sweep #2).
  const _kfRecipe = p.mode === 'keyframe';
  if (restoredStartImage || _kfRecipe) pickerSetImage('start_image', restoredStartImage, { snapAspect: false });
  if (restoredEndImage || _kfRecipe)   pickerSetImage('end_image', restoredEndImage, { snapAspect: false });
  if (p.audio) i2vAudioSet(p.audio);
  // Extend-specific: restore the WHOLE request, not just the source path.
  // Duration, direction, sampler depth and CFG were all saved to the sidecar
  // and never read back — a Load Params + Generate on an Extend silently
  // re-rendered with the defaults (journey audit, High).
  if (p.video_path) document.getElementById('video_path').value = p.video_path;
  // Codex r6-7 #5: the follow-up Upscale & Face Fix is part of an Extend recipe, on or off.
  if (p.mode === 'extend') {
    const _ffa = document.getElementById('extendFaceFixAfter');
    if (_ffa) _ffa.checked = p.extend_face_fix_after === true || ['1', 'true', 'on'].includes(String(p.extend_face_fix_after || '').toLowerCase());
  }
  if (p.mode === 'extend' && String(p.engine || '') === 'h3' && Number(p.h3_extend_seconds) > 0) {
    // H3 Extend records seconds, not LTX latents.
    const sEl = document.getElementById('extend_seconds');
    if (sEl) { sEl.value = String(Number(p.h3_extend_seconds)); sEl.dispatchEvent(new Event('input')); }
  } else if (p.mode === 'extend') {
    const extFrames = parseInt(p.extend_frames, 10);
    if (Number.isFinite(extFrames) && extFrames > 0) {
      const fEl = document.getElementById('extend_frames');
      const sEl = document.getElementById('extend_seconds');
      if (fEl) fEl.value = String(extFrames);
      // extend_frames counts LATENT frames (8 video frames each at 24 fps);
      // the visible seconds field derives from it, then the sync refreshes
      // the hint line with the same arithmetic the input handler uses.
      if (sEl) sEl.value = String((extFrames * 8) / 24);
      if (typeof syncExtendDuration === 'function') {
        try { syncExtendDuration(); } catch (_) {}
      }
    }
    if (p.extend_direction) {
      const dEl = document.getElementById('extend_direction');
      if (dEl) dEl.value = p.extend_direction;
    }
    const extSteps = parseInt(p.extend_steps, 10);
    const extCfg = parseFloat(p.extend_cfg);
    if (Number.isFinite(extSteps)) {
      const el = document.getElementById('extend_steps');
      if (el) el.value = String(extSteps);
    }
    if (Number.isFinite(extCfg)) {
      const el = document.getElementById('extend_cfg');
      if (el) el.value = String(extCfg);
    }
    // Reflect the Fast/Quality pills: light the preset that matches the
    // restored values; a hand-set API pair lights neither (it IS custom).
    const extMode = (extSteps === 30 && extCfg === 3.0) ? 'quality'
                  : (extSteps === 12 && extCfg === 1.0) ? 'fast' : '';
    document.querySelectorAll('#extendModeGroup .pill-btn').forEach(b =>
      b.classList.toggle('active', !!extMode && b.dataset.extendMode === extMode));
  }
  if (p.label) document.getElementById('preset_label').value = p.label;

  // Manual-tab Characters picker — restore the selection if the sidecar
  // recorded a character_id (set by make_job when the form carried one).
  // We do this BEFORE the LoRA-list restore so the face/audio LoRAs that
  // make_job re-expands on the next submit aren't accidentally surfaced
  // as plain LoRA chips in the picker too. Strip them out of the loras
  // list (they'll be re-added by the backend expansion) so the picker
  // shows only the user-stacked style LoRAs — same shape as the original
  // submission.
  let lorasForPicker = Array.isArray(p.loras) ? p.loras : null;
  const savedCharIds = (Array.isArray(p.character_ids) && p.character_ids.length)
    ? p.character_ids.filter(Boolean)
    : (p.character_id ? [p.character_id] : []);
  if (savedCharIds.length && typeof refreshManualCharacters === 'function') {
    try { await refreshManualCharacters(); } catch (_) {}
    const present = savedCharIds.filter(id => (_manualCharacters || []).some(c => c.id === id));
    if (present.length) {
      try {
        if (present.length > 1 && typeof globalThis.applyCharacterSelections === 'function') {
          globalThis.applyCharacterSelections(present);
        } else {
          applyCharacterSelection(present[0]);
        }
      } catch (_) {}
      // The cascade snaps the character-quality strip to its default chip,
      // which stomps quality + dims — re-assert the CLIP's own record.
      // Chip first (by the UI token the sidecar carries), then dims.
      try {
        const chipKey = String(p.quality_choice || '').toLowerCase();
        const strip = document.getElementById('qualityGroupCharacter');
        const chip = chipKey && strip
          ? strip.querySelector(`[data-char-quality="${chipKey}"]`) : null;
        if (chip && typeof _setCharacterQuality === 'function') {
          _setCharacterQuality(chip, { allowMissing: true });
        }
      } catch (_) {}
      if (p.quality) document.getElementById('quality').value = p.quality;
      if (p.width) document.getElementById('width').value = p.width;
      if (p.height) document.getElementById('height').value = p.height;
      if (p.frames) document.getElementById('frames').value = p.frames;
      // Explicit No-voice restore (provenance: the sidecar's own value).
      // Marking it touched stops the prompt auto-default from overriding
      // a value the user explicitly rendered with.
      const nv = document.getElementById('noVoice');
      if (nv && p.no_voice != null && p.no_voice !== '') {
        nv.checked = (p.no_voice === 'on' || p.no_voice === true
                      || p.no_voice === 'true');
        if (typeof markNoVoiceTouched === 'function') markNoVoiceTouched();
      }
    } else {
      // FAIL VISIBLY. The saved cast is gone from disk; restoring the rest
      // of the form silently is how the owner's clip reopened castless with
      // a green "Loaded" flash on top.
      if (typeof phosToast === 'function') {
        phosToast(`This clip's character "${p.character_id}" is no longer in `
                  + T('queue.the_library_everything_else_was', 'the library — everything else was restored, but the ')
                  + T('queue.cast_could_not_be_re', 'cast could not be. Re-train or re-download it to ')
                  + T('queue.re_render_this_clip_faithfully', 're-render this clip faithfully.'), { kind: 'danger' });
      }
    }
    // BOTH strengths, because the character has two and the sidecar records
    // two. Only the face was restored here, so a clip rendered with a
    // deliberately hotter or colder voice reopened with the voice silently
    // back at its default — Load Params quietly changing the render it claims
    // to reload. The hidden inputs are the source the strip re-renders from,
    // so setting them and re-rendering restores both sliders and the value the
    // next submit will send. AFTER the selection cascade, which resets both.
    _restoreCharacterStrengths(p);
    // Strip the character's face/audio LoRA paths out of the loras list
    // so the picker doesn't show duplicate state. The backend will
    // re-expand on the next submit. We can't read list_characters() from
    // the client cheaply mid-loadParams, so we use a name heuristic
    // identical to the server's `_is_character_lora` rule: filename
    // matches `<trigger>_v2.safetensors` or `<trigger>.audio.safetensors`.
    if (lorasForPicker) {
      const trigs = new Set(savedCharIds.map(id => String(id).toLowerCase()));
      for (const id of savedCharIds) {
        const rec = (_manualCharacters || []).find(c => c.id === id);
        if (rec && rec.trigger) trigs.add(String(rec.trigger).toLowerCase());
      }
      lorasForPicker = lorasForPicker.filter(l => {
        const fname = String(l.path || '').split('/').pop().toLowerCase();
        for (const trig of trigs) {
          if (fname === `${trig}_v2.safetensors` || fname === `${trig}.audio.safetensors`) return false;
        }
        return true;
      });
    }
  }

  // Restore the LoRA picker state. Without this, Load Params would silently
  // drop every LoRA the prior render used — prompt + seed + dims all match
  // but `loras=0` would go on the wire and the model would re-render
  // without fusion (no face/style transfer). Wire shape on the sidecar is
  // a list of {path, strength}; we re-decorate with `name` + `trigger_words`
  // from _knownUserLoras when available so the chip renders nicely.
  // An H3 recipe carries its strength meaning (H3-03); an LTX one has none.
  if (lorasForPicker) _restoreLoraPicker(lorasForPicker,
    (p.engine === 'h3') ? (Number(p.h3_lora_scale_v) || 0) : undefined);

  // ---- Engine + engine-specific settings ----------------------------------
  // Params restored geometry and prompt but NOT the engine, so loading an LTX
  // clip while the H3 surface was active left LTX dimensions sitting under an
  // H3 tier strip — the state the owner hit and rightly called confusing. The
  // sidecar has carried `engine` (and the H3 fields) since the engine landed;
  // this just reads them. Order matters: engine first (it swaps the surface),
  // tier LAST (setH3Tier stamps width/height/frames), and the seed re-applied
  // after the tier so the tier can't clobber the seed we just loaded.
  const _seedBefore = (document.getElementById('seed') || {}).value;
  const _eng = String((p && p.engine) || (data && data.engine) || 'ltx').toLowerCase();
  // H3-21: setEngine() refuses to hand back an engine the machine can't
  // serve (same gate h3FinishActive() checks) and silently lands on the
  // fallback instead — so loading an H3 clip's params on a Mac without H3
  // used to swap to LTX with no explanation: the image mode, aspect and
  // dims all changed under the user's H3-format prompt, and nothing said
  // why. Read what setEngine() actually landed on and tell the user when
  // it disagrees with what the clip was made with.
  let _engLanded = _eng;
  if (typeof setEngine === 'function' && typeof engineById === 'function' && engineById(_eng)) {
    try { _engLanded = setEngine(_eng, { persist: false }) || _eng; } catch (e) {}
  }
  if (_eng === 'h3' && _engLanded !== 'h3') {
    if (typeof phosToast === 'function') {
      const note = (document.getElementById('engineRowNote') || {}).textContent || '';
      phosToast(T('queue.this_clip_was_made_with', 'This clip was made with Hailuo H3. ') + (note
        || 'H3 isn\'t available on this Mac, so it loaded into LTX instead — the prompt is H3-format and the shape won\'t match.'),
        { kind: 'danger', duration: 8000 });
    }
  }
  if (_engLanded === 'h3') {
    if (p.h3_upscale) {
      if (typeof _h3ApplyUpscaleUi === 'function') {
        try { _h3ApplyUpscaleUi(p.h3_upscale); } catch (e) {}
      } else if (typeof setH3Upscale === 'function') {
        try { setH3Upscale(p.h3_upscale, { save: false }); } catch (e) {}
      }
    }
    if (typeof setH3Orientation === 'function') {
      try { setH3Orientation(p.h3_orientation || 'landscape'); } catch (e) {}
    }
    // The Speed the clip was made with (Fast = 3-step or the retired Turbo).
    // High 720p runs on Fast only (hp1 refuses Best).
    const _isH3720p = (p.h3_quality === 'high_720p' || String(p.h3_tier || '').startsWith('high_720p_'));
    if (typeof setH3Speed === 'function' && typeof h3SpeedOfParams === 'function') {
      try { setH3Speed(h3SpeedOfParams(p)); } catch (e) {}
      if (_isH3720p) { try { setH3Speed('fast'); } catch (e) {} }
    }
    if (typeof setH3FlexTurboFastest === 'function') {
      try { setH3FlexTurboFastest(Boolean(p.h3_flex_turbo_fastest || p.h3_profile === 'hp4')); } catch (e) {}
    }
    // 4.20: Clean up sound and Face to keep come back with the clip; a sidecar
    // without a reference clears a stale pick (never render another person).
    if (typeof setH3CleanSound === 'function'
        && (p.h3_clean_sound === true || p.h3_clean_sound === false)) {
      try { setH3CleanSound(p.h3_clean_sound); } catch (e) {}
    }
    if (typeof pickerSetImage === 'function' && document.getElementById('h3_reference')) {
      try {
        pickerSetImage('h3_reference', typeof p.h3_reference === 'string' ? p.h3_reference : '',
                       { snapAspect: false });
      } catch (e) {}
    }
    if (typeof _h3RefsRestore === "function") _h3RefsRestore(p.h3_refs === true, p.h3_reference2, p.h3_reference3);
    if (typeof setH3Steps === 'function') {
      // A Best clip made on the full sampler, where Best would now run
      // lightx2v v1.3 (High, Text/Image): pin the count it ran, so Load
      // Params reproduces the same sampler instead of quietly switching it.
      // A References clip ran its own short sampler: never pin that count onto Best.
      const _refsClip = p.h3_refs === true;
      const _isHp = (p.h3_profile === 'hp1' || p.h3_profile === 'hp2' || p.h3_profile === 'hp3' || p.h3_profile === 'hp4');
      const _fullBestOnV13Cell = !_refsClip && !p.h3_v13 && !_isHp && p.h3_fast_hd !== true && h3SpeedOfParams(p) === 'best'
        && p.h3_quality === 'high' && (p.mode === 't2v' || p.mode === 'i2v')
        && Number(p.steps || 0) > 0 && typeof h3V13State === 'function' && h3V13State().available;
      const _isH3720pSteps = (p.h3_quality === 'high_720p' || String(p.h3_tier || '').startsWith('high_720p_'));
      const _pin = _refsClip ? 'auto' : (_isH3720pSteps || _isHp || p.h3_fast_hd === true) ? 'auto' : Number(p.h3_steps || 0) > 0 ? String(p.h3_steps)
        : (_fullBestOnV13Cell ? String(p.steps) : 'auto');
      try { setH3Steps(_pin); } catch (e) {}
    }
    // The render shape. Prefer the two axes when the sidecar carries them; fall
    // back to the composite key, which every sidecar has always carried and
    // which h3TierByKey resolves even when it is a pre-two-axis name (hq_5s,
    // wide_5s, long_10s). Either way one call, and the CELL stamps the geometry.
    if (typeof setH3Quality === 'function' && p.h3_quality && p.h3_length
        && h3CellFor(p.h3_quality, p.h3_length)) {
      try { _h3ApplyShape(p.h3_quality, p.h3_length, { fallback: true, keepUpscale: !!p.h3_upscale, syncUpscale: !p.h3_upscale }); } catch (e) {}
    } else if (typeof setH3Tier === 'function' && p.h3_tier) {
      try { setH3Tier(p.h3_tier, { keepUpscale: !!p.h3_upscale, syncUpscale: !p.h3_upscale }); } catch (e) {}
    }
    // Per-window prompts AFTER the shape: the number of boxes is a property of
    // the length, so restoring the list before the cell is applied would drop
    // every entry past the previously-selected window count. The sidecar carries
    // the RAW list the user typed (blanks included), which is what makes a
    // reload land on the same form rather than on a resolved one.
    if (typeof setH3ChainPrompts === 'function') {
      try { setH3ChainPrompts(p.h3_chain_prompts); } catch (e) {}
    }
    // Codex r6-7 #6: Storyboard shots carry whole-window prompts (h3_chain_prompts_complete). Remember
    // the exact list; the flag goes back out while the window prompts are still that list.
    globalThis._h3ChainCompleteList = (p.h3_chain_prompts_complete && Array.isArray(p.h3_chain_prompts))
      ? JSON.stringify(p.h3_chain_prompts.map(x => String(x == null ? '' : x))) : '';
    const _seedEl = document.getElementById('seed');
    if (_seedEl && _seedBefore != null) _seedEl.value = _seedBefore;
  } else {
    // ov-review E-03: setEngine()'s LTX branch hands the quality preset its
    // default export back (H3 forces it off), which overwrote the export
    // size and method this clip was made with - restored above, before the
    // engine. A Load Params (or a queue Edit) of an Export x2 clip came back
    // as Fit 720p. The recipe wins.
    if (p.upscale && typeof setUpscale === 'function') {
      try { setUpscale(p.upscale); } catch (e) {}
    }
    if (p.upscale_method && typeof setUpscaleMethod === 'function') {
      try { setUpscaleMethod(p.upscale_method); } catch (e) {}
    }
  }

  // STG round-trips (journey audit, High): the slider only means anything on
  // an effective HQ pipeline, and a sidecar without the field means the
  // render ran without it — so absence resets to Off instead of leaving a
  // stale slider armed for the next submit.
  const _stgEl = document.getElementById('stgScale');
  if (_stgEl) {
    const stg = parseFloat(p.stg_scale);
    const val = Number.isFinite(stg) ? Math.max(0, Math.min(4, stg)) : 0;
    _stgEl.value = String(val);
    const lbl = document.getElementById('stgScaleValue');
    if (lbl) lbl.textContent = val === 0 ? T('queue.off', 'Off') : val.toFixed(1);
    if (typeof _applyStgRowVisibility === 'function') {
      try { _applyStgRowVisibility(); } catch (_) {}
    }
  }
  // Repaint the LTX strips AFTER frames landed (journey audit, High): the
  // programmatic frame assignment fires no input event, so a loaded
  // 10-second clip used to sit under a Length chip still lit at 5 s.
  if (_eng !== 'h3' && typeof renderTierAxes === 'function') {
    try { renderTierAxes('ltx'); } catch (_) {}
  }

  updateCustomizeSummary();
  updateDerived();
  if (_queueEdit) return;     // a queued job is not a clip: no duplicate guard, no flash
  // VC-03's third half: if Generate is pressed with nothing changed from
  // what Load Params just restored, it would render the identical clip a
  // second time. Snapshot what got loaded so the submit handler can compare
  // against it — see _duplicateOfLoadedRecipe / genForm's submit listener.
  _loadedRecipeSnapshot = {
    path: activePath, name: (activePath || '').split('/').pop(),
    prompt: p.prompt || '', seed: String(seedToRestore != null ? seedToRestore : ''),
    width: String(p.width || ''), height: String(p.height || ''),
    quality: p.quality || '',
    loras: (Array.isArray(p.loras) ? p.loras : [])
      .map(l => (l && l.path) + '@' + (l && l.strength)).sort().join(','),
  };
  // Say it out loud. This whole function ran silently before — the form
  // changed somewhere off-screen and the click read as a dead button.
  _flashActionDone('loadParamsBtn', T('queue.loaded', 'Loaded'));
  // On the Storyboard surface the Video form isn't on screen at all, so the
  // flash happens somewhere the user can't see and the click reads as dead.
  // Take them to the form that just changed.
  if (document.body.dataset.workflow === 'storyboard') {
    phosToast(T('queue.loaded_into_the_video_form', 'Loaded into the Video form.'), { kind: 'success' });
    if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  }
}

// Momentary "it worked" state on an action button. The panel has no toast
// primitive, and an action that succeeds silently is indistinguishable from
// one that failed — which is exactly how Params was being read.
function _flashActionDone(btnId, word) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  const label = btn.querySelector('.po-act-label');
  if (!label) return;
  if (btn.dataset.flashing === '1') return;
  const prev = label.textContent;
  btn.dataset.flashing = '1';
  btn.classList.add('po-act-done');
  label.textContent = word;
  setTimeout(() => {
    label.textContent = prev;
    btn.classList.remove('po-act-done');
    delete btn.dataset.flashing;
  }, 1400);
}

// ====== Output info modal ======
//
// Opened by the ⓘ button on each gallery card. Shows the full sidecar
// (.mp4.json) we wrote at render time: prompt, seed, mode, dimensions,
// frames, steps, LoRAs used (with display names + strengths), elapsed
// time, queue id, model. Plus per-field copy buttons for the things
// users actually want to reuse (prompt + seed).
//
// Why a modal and not inline detail-on-hover: the prompt alone can be
// 1000+ chars; trying to render it inline next to the thumbnail would
// blow up the gallery layout. Modal lets us scroll comfortably.

let _outputInfoLastPath = null;

async function openOutputInfoModal(path) {
  _outputInfoLastPath = path;
  const modal = document.getElementById('outputInfoModal');
  const body = document.getElementById('outputInfoBody');
  const title = document.getElementById('outputInfoTitle');
  modal.style.display = 'flex';
  body.innerHTML = '<div class="hint">Loading…</div>';
  // Display the filename in the modal title for quick orientation.
  const fname = path.split('/').pop();
  if (title) title.textContent = `Generation info · ${fname}`;
  let data;
  try {
    const r = await fetch('/sidecar?path=' + encodeURIComponent(path));
    if (!r.ok) {
      body.innerHTML = `<div class="hint">${T('queue.no_sidecar_metadata_for_this', 'No sidecar metadata for this output (older generation, or sidecar was deleted).')}</div>`;
      return;
    }
    data = await r.json();
  } catch (e) {
    body.innerHTML = `<div class="hint">Couldn't load info: ${escapeHtml(e.message || String(e))}</div>`;
    return;
  }
  body.innerHTML = renderOutputInfoBody(path, data);
}

function closeOutputInfoModal() {
  document.getElementById('outputInfoModal').style.display = 'none';
}

function _copyToClipboard(text, btn) {
  // Best-effort copy with visual feedback. Falls back silently when the
  // clipboard API is blocked (e.g. iframe sandboxes without permissions).
  try {
    navigator.clipboard.writeText(text);
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = T('queue.copied', 'Copied!');
      setTimeout(() => { btn.textContent = orig; }, 1200);
    }
  } catch (e) { /* swallow */ }
}

function _humanSize(b) {
  if (b == null) return '';
  if (b < 1024) return `${b} B`;
  if (b < 1024*1024) return `${(b/1024).toFixed(1)} KB`;
  if (b < 1024*1024*1024) return `${(b/1024/1024).toFixed(1)} MB`;
  return `${(b/1024/1024/1024).toFixed(2)} GB`;
}

function _humanDuration(s) {
  if (s == null) return '';
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60); const r = (s - m*60).toFixed(0);
  return `${m} min ${r} s`;
}

function renderOutputInfoBody(path, data) {
  if (data && data.engine === 'music') {
    const fields = [[T('queue.style', 'Style'), data.style], [T('queue.lyrics', 'Lyrics'), data.lyrics], [T('queue.seed', 'Seed'), data.seed],
      [T('queue.length', 'Length'), _humanDuration(data.audio_seconds)],
      [T('queue.ended_naturally', 'Ended naturally'), data.ended_naturally == null ? T('queue.unknown', 'Unknown') : data.ended_naturally ? T('queue.yes', 'Yes') : T('queue.no_max_length_reached', 'No — max length reached')],
      [T('queue.score_abc', 'Score (ABC)'), data.score_abc || 'No score']];
    if (data.music_engine === 'ace_music') {
      fields.pop();
      if (data.stop_reason === 'context') fields[fields.length - 1][1] = aceWarning();
    }
    return fields.map(([label, value]) => `<div class="oi-section"><h3 class="oi-section-title">${label}</h3><div class="oi-prompt music-info-text">${escapeHtml(String(value == null ? '—' : value))}</div></div>`).join('')
      + (data.music_engine === 'ace_music'
        ? aceCreditLink()
        : '<p class="hint">Generated with YuE2 by Multimodal Art Projection · MLX port by vanch007</p>');
  }
  if (data && data.schema === 'phosphene/library/image@1') {
    const imgW = data.actual_width || data.width;
    const imgH = data.actual_height || data.height;
    const imgFormat = [];
    if (imgW && imgH) imgFormat.push(`${imgW} × ${imgH}`);
    if (data.aspect) imgFormat.push(String(data.aspect));
    const imgRows = [];
    if (data.engine) imgRows.push(`<dt>${T('queue.engine', 'Engine')}</dt><dd>${escapeHtml(_imgEngineLabel(data.engine))}</dd>`);
    if (data.natural_skin) imgRows.push(`<dt>${T('queue.natural_skin', 'Natural skin')}</dt><dd>${T('queue.on', 'On')}</dd>`);
    if (data.seed != null && String(data.seed) !== '') {
      const sVal = String(data.seed);
      const sAttr = escapeHtml(JSON.stringify(sVal));
      imgRows.push(`<dt>${T('queue.seed', 'Seed')}</dt><dd><code>${escapeHtml(sVal)}</code> <button class="oi-copy" type="button" onclick="_copyToClipboard(${sAttr}, this)">${T('queue.copy', 'Copy')}</button></dd>`);
    }
    let imgHtml = '';
    if (imgFormat.length) {
      imgHtml += `<div class="oi-section"><div class="oi-section-title"><span>${T('queue.output', 'Output')}</span></div><dl class="oi-grid"><dt>${T('queue.format', 'Format')}</dt><dd>${escapeHtml(imgFormat.join('  ·  '))}</dd></dl></div>`;
    }
    if (imgRows.length) {
      imgHtml += `<div class="oi-section"><div class="oi-section-title"><span>${T('queue.generation', 'Generation')}</span></div><dl class="oi-grid">${imgRows.join('')}</dl></div>`;
    }
    if (data.prompt) {
      const pAttr = escapeHtml(JSON.stringify(String(data.prompt)));
      imgHtml += `<div class="oi-section"><div class="oi-section-title"><span>${T('queue.prompt', 'Prompt')}</span><button class="oi-copy" type="button" onclick="_copyToClipboard(${pAttr}, this)">${T('queue.copy', 'Copy')}</button></div><div class="oi-prompt">${escapeHtml(String(data.prompt))}</div></div>`;
    }
    const tRows = [];
    if (data.elapsed_sec != null) tRows.push(`<dt>${T('queue.elapsed', 'Elapsed')}</dt><dd>${_humanDuration(data.elapsed_sec)}</dd>`);
    if (data.model) tRows.push(`<dt>${T('queue.model', 'Model')}</dt><dd><code>${escapeHtml(String(data.model).split('/').pop())}</code></dd>`);
    if (tRows.length) {
      imgHtml += `<div class="oi-section"><div class="oi-section-title"><span>${T('queue.timing', 'Timing')}</span></div><dl class="oi-grid">${tRows.join('')}</dl></div>`;
    }
    imgHtml += `<div class="oi-actions"><button class="ghost-btn" type="button" onclick="closeOutputInfoModal()">${T('queue.close', 'Close')}</button></div>`;
    return imgHtml;
  }
  const p = (data && data.params) || {};
  const loras = Array.isArray(p.loras) ? p.loras : [];

  // Look up each LoRA's display name from the installed-LoRAs cache so
  // the modal shows "Claymation Style" instead of the raw safetensors
  // path. Falls back gracefully when a LoRA was deleted or is an HF id.
  const lookupLoraName = (loraPath) => {
    if (!loraPath) return '?';
    const known = (_knownUserLoras || []).find(l => l.path === loraPath);
    if (known) return known.name;
    if (loraPath.includes('/') && !loraPath.endsWith('.safetensors')) return loraPath;
    return loraPath.split('/').pop().replace(/\.safetensors$/, '');
  };

  const promptText = p.prompt || '';
  const promptAttr = escapeHtml(JSON.stringify(promptText));
  const seedVal = String(p.seed_used != null ? p.seed_used : p.seed || '');
  const seedAttr = escapeHtml(JSON.stringify(seedVal));
  const pathAttr = escapeHtml(JSON.stringify(path));
  const accelMetrics = (data && data.accel_metrics) || null;
  const keyframeModeLabel = (() => {
    if (!p.keyframes_json) return T('queue.fflf_first_last_frame', 'FFLF (first + last frame)');
    try {
      const kfs = JSON.parse(p.keyframes_json);
      return Array.isArray(kfs) && kfs.length >= 3
        ? `${kfs.length} Keyframes`
        : 'Multi-keyframe';
    } catch (_) {
      return 'Multi-keyframe';
    }
  })();
  const _baseModeLabel = ({
    t2v: T('queue.text_video', 'Text → Video'),
    i2v: T('queue.image_video', 'Image → Video'),
    i2v_clean_audio: T('queue.image_video_clean_audio', 'Image → Video (clean audio)'),
    keyframe: keyframeModeLabel,
    extend: T('queue.extend', 'Extend'),
    upscale: FACE_FIX_NAME,
    h3_face: T('queue.h3_face', 'Fix small faces'),
    restore: T('queue.colorize', 'Colorize'),
    control: T('queue.motion_control', 'Motion Control'),
    ingredients: T('queue.ingredients', 'Ingredients'),
    remake: T('remake.btn', 'Remake'),
  })[p.mode] || (p.mode || '—');
  // One Shot is the mode the user chose; t2v/i2v is what it ran as.
  const modeLabel = (p.take && p.take.seconds)
    ? `One Shot · ${p.take.seconds} s (${_baseModeLabel})`
    : _baseModeLabel;

  // Compose the dimensions + duration into a single "Format" line — fewer
  // grid rows, easier to scan. We separate technical metadata (Format,
  // Frames) from generation parameters (Mode, Quality, Seed, Steps).
  //
  // VC-19: this used to be p.width x p.height alone — the RENDER canvas,
  // not the file actually delivered to disk. Balanced's default 720p-fit
  // export (or any upscale) changes the two, so a 1024x576 render that
  // fit-exported to 1280x720 reported "Format 1024 x 576" for a file that
  // opens at 1280x720. /sidecar now probes the real file (routes_files.py)
  // and attaches actual_width/actual_height; when those disagree with the
  // render params, say both, delivered first (the number that matters to
  // whoever's about to use the file) with the render size as context.
  const formatBits = [];
  const _sharpClean = !!globalThis.SHARP_CLEAN_ENABLED;
  const _upscaleNote = _sharpClean
    ? { fit_720p: T('queue.720p_fit', '720p fit'), fit_1080p: T('queue.1080p_fit', '1080p fit'), x2: T('queue.2_upscale', '×2 upscale') }[p.upscale]
    : { fit_720p: T('queue.720p_fit', '720p fit'), x2: T('queue.2_upscale', '×2 upscale') }[p.upscale];
  if (data.actual_width && data.actual_height) {
    if (p.width && p.height
        && (data.actual_width !== p.width || data.actual_height !== p.height)) {
      formatBits.push(`Delivered ${data.actual_width} × ${data.actual_height} `
        + `(rendered ${p.width} × ${p.height}${_upscaleNote ? ', ' + _upscaleNote : ''})`);
    } else {
      formatBits.push(`${data.actual_width} × ${data.actual_height}`);
    }
  } else if (p.width && p.height) {
    formatBits.push(`${p.width} × ${p.height}`);
  }
  if (data.video_duration_sec != null) formatBits.push(`${data.video_duration_sec.toFixed(2)} s @ ${data.fps || 24} fps`);

  let html = '';

  // ---- Output (technical) ----
  html += `<div class="oi-section">
    <div class="oi-section-title"><span>${T('queue.output', 'Output')}</span></div>
    <dl class="oi-grid">
      ${formatBits.length ? `<dt>${T('queue.format', 'Format')}</dt><dd>${formatBits.join('  ·  ')}</dd>` : ''}
      ${p.frames != null ? `<dt>${T('queue.frames', 'Frames')}</dt><dd>${p.frames}</dd>` : ''}
    </dl>
  </div>`;

  // ---- Generation parameters ----
  const genRows = [];
  genRows.push(`<dt>${T('queue.mode', 'Mode')}</dt><dd>${escapeHtml(modeLabel)}</dd>`);
  if (p.mode === 'upscale') {
    // Which recipe ran. `face_fix` is written by the worker since the rename;
    // older sidecars only carry keep_shot, and the words follow the server's
    // own mapping (1.0 → 3 steps, 0.8 → 2, below 0.5 → from noise).
    const ff = data.face_fix || {};
    const keep = Number(ff.keep_shot != null ? ff.keep_shot : (p.keep_shot || 1));
    const start = ff.start || p.upscale_start || (keep < 0.5 ? 'noise' : 'source');
    const steps = ff.refine_steps || (start === 'source'
      ? (Number(p.upscale_steps) || (keep >= 0.95 ? 3 : 2)) : null);
    const how = start === 'noise' ? T('queue.re_imagine_full_re_render', 'Re-imagine — full re-render from noise')
      : (steps === 1 ? T('queue.face_fix_1_refine_step', 'Face Fix — 1 refine step from the clip (the face is kept)')
         : `${steps} refine steps from the clip`);
    genRows.push(`<dt>${T('queue.recipe', 'Recipe')}</dt><dd>${escapeHtml(how)}</dd>`);
    if (p.upscale_source_path) {
      genRows.push(`<dt>${T('queue.from', 'From')}</dt><dd>${escapeHtml(String(p.upscale_source_path).split('/').pop())}</dd>`);
    }
  }
  // A Hailuo H3 render has no LTX quality preset. `params.quality` is just
  // whatever the quality strip happened to hold when Generate was pressed —
  // the H3 TIER defined this render's geometry — so printing "Quality:
  // Balanced" on an H3 clip states something that was never true of it.
  // Exact-match the tier rather than reusing h3TierByKey(), which falls back
  // to the first tier and would relabel an unknown key as "Draft · 3s"; on a
  // machine with no H3 pack installed (H3.tiers empty) the raw key is printed,
  // which is honest, where a fallback label would not be.
  if (p.mode === 'remake') {
    genRows.push(`<dt>${T('queue.engine', 'Engine')}</dt><dd>${T('remake.output_credit', 'MiniMax H3 · Viggle AI')}</dd>`);
    const quality = p.remake_quality === 'fast' ? T('remake.info_fast', 'Fast')
      : p.remake_quality === 'exact' ? T('remake.info_exact', 'Fast · exact')
      : T('remake.info_high', 'High quality');
    genRows.push(`<dt>${T('queue.quality_2', 'Quality')}</dt><dd>${escapeHtml(quality)}</dd>`);
  } else if (String(p.engine || 'ltx').toLowerCase() === 'h3') {
    const h3RawKey = p.h3_tier || (data && data.h3 && data.h3.tier) || '';
    // RESOLVE first: a clip rendered before the two-axis refactor carries
    // `hq_5s` / `wide_5s` / `long_10s`, and those still name a real shape. The
    // raw key is what prints when nothing resolves (no H3 pack installed, a
    // hand-edited sidecar) — honest, where a fallback label would not be.
    const h3TierDef = (typeof h3TierByKeyExact === 'function')
      ? h3TierByKeyExact(h3RawKey) : null;
    genRows.push(`<dt>${T('queue.engine', 'Engine')}</dt><dd>Hailuo H3</dd>`);
    // Two axes, two rows. The frozen `h3_tier_label` from render time wins over
    // today's label if the sidecar has one — a clip should keep the name it was
    // rendered under even if the presets are renamed again.
    const qLabel = h3TierDef ? h3TierDef.quality_label : (p.h3_quality || '');
    const lLabel = h3TierDef ? h3TierDef.length_label : (p.h3_length || '');
    if (qLabel || lLabel) {
      genRows.push(`<dt>${T('queue.quality_2', 'Quality')}</dt><dd>${escapeHtml(qLabel || '—')}${
        h3TierDef ? ' · ' + escapeHtml(h3TierDef.width + '×' + h3TierDef.height
                                      + ' · ' + h3TierDef.aspect) : ''}</dd>`);
      genRows.push(`<dt>${T('queue.length', 'Length')}</dt><dd>${escapeHtml(lLabel || '—')}${
        p.frames != null ? ' · ' + escapeHtml(String(p.frames)) + 'f' : ''}</dd>`);
    } else {
      genRows.push(`<dt>${T('queue.h3_tier', 'H3 tier')}</dt><dd>${escapeHtml(p.h3_tier_label || h3RawKey || '—')}</dd>`);
    }
    // Turbo changed the sampler recipe, so it earns a row on every clip that
    // used it — it is the difference between two otherwise identical renders.
    if (p.h3_tristep) {
      // The Draft sampler: which adapter file, and the ladder it ran.
      const ti = (data && data.h3 && data.h3.tristep) || {};
      const acc = (data && data.h3 && data.h3.lora_accounting) || null;
      genRows.push(`<dt>${T('queue.speed', 'Speed')}</dt><dd>Fast · 3-step · ${escapeHtml(String(ti.forwards || 3))} forwards`
        + ` · TaoMate 3-step adapter${ti.adapter_version ? ' (' + escapeHtml(String(ti.adapter_version)) + ')' : ''}`
        + ` · σ ${escapeHtml(String(ti.sigma_subset || '50:0,16,33,49'))}`
        + (acc && acc.applied != null ? ' · ' + escapeHtml(String(acc.applied)) + T('queue.modules_wrapped', ' modules wrapped') : '')
        + '</dd>');
      if (p.h3_clean_sound) {
        // The re-voice pass's own record: one per window (w1_revoice...).
        const rv = (data && data.h3 && data.h3.revoice) || {};
        const first = Object.values(rv)[0] || {};
        const secs = Object.values(rv).reduce((a, r) => a + (Number(r && r.seconds) || 0), 0);
        genRows.push(`<dt>${T('queue.sound', 'Sound')}</dt><dd>${T('queue.cleaned_up_made_again_with', 'Cleaned up · made again with the full model')}`
          + (first.forwards ? ' · ' + escapeHtml(String(first.forwards)) + T('queue.sound_steps', ' sound steps') : '')
          + (secs ? ' · ' + escapeHtml(String(Math.round(secs))) + ' s' : '') + '</dd>');
      }
    } else if (p.h3_turbo) {
      const tinfo = (data && data.h3 && data.h3.turbo) || null;
      const applied = tinfo && tinfo.applied && tinfo.applied.applied;
      genRows.push(`<dt>${T('queue.turbo', 'Turbo')}</dt><dd>on · ${escapeHtml(String(p.steps || 4))}-step `
        + `distill LoRA${applied ? ' · ' + escapeHtml(String(applied)) + T('queue.modules_applied', ' modules applied') : ''}</dd>`);
    } else {
      // H3-04: a Best clip fell through with NO Speed row at all — only
      // Fast (tristep) and the retired Turbo earned one, so "what speed
      // was this rendered at" was answerable for some clips and not
      // others. Best earns the same row every other speed gets.
      genRows.push(`<dt>${T('queue.speed', 'Speed')}</dt><dd>${T('queue.best_this_shape_s_full', 'Best · this shape\'s full sampler')}`
        + (Number(p.h3_steps || 0) > 0
          ? ` · ${escapeHtml(String(p.steps || p.h3_steps))} steps · tier default overridden`
          : '') + '</dd>');
    }
  } else {
    genRows.push(`<dt>${T('queue.quality_2', 'Quality')}</dt><dd>${escapeHtml((p.quality || 'standard').replace(/^./, c => c.toUpperCase()))}</dd>`);
  }
  if (p.accel && p.accel !== 'off') {
    genRows.push(`<dt>${T('queue.speed', 'Speed')}</dt><dd>${escapeHtml(p.accel.replace(/^./, c => c.toUpperCase()))}</dd>`);
  }
  // A non-default schedule changed the take, so the record must name it.
  if (p.schedule_preset && p.schedule_preset !== 'default') {
    genRows.push(`<dt>${T('queue.schedule', 'Schedule')}</dt><dd>${escapeHtml(String(p.schedule_preset))} · draft schedule — a different take than Tuned</dd>`);
  }
  if (p.i2v_reference_mode === 'inspire') {
    genRows.push(`<dt>${T('queue.reference_use', 'Reference use')}</dt><dd>Inspire — the image guided subject and style; the shot was composed fresh (not animated from it)</dd>`);
  }
  if (accelMetrics && p.accel && p.accel !== 'off') {
    const cachedCount = accelMetrics.cached_steps_count || 0;
    const totalSteps = accelMetrics.total_steps || p.steps || 0;
    const savings = accelMetrics.estimated_denoise_call_savings_pct;
    const cachedList = Array.isArray(accelMetrics.cached_steps) && accelMetrics.cached_steps.length
      ? ` · cached steps ${escapeHtml(accelMetrics.cached_steps.join(', '))}`
      : '';
    const savingsText = savings != null ? ` · ~${escapeHtml(String(savings))}% denoise calls saved` : '';
    genRows.push(`<dt>${T('queue.accel_metrics', 'Accel metrics')}</dt><dd>${cachedCount}/${totalSteps} cached${savingsText}${cachedList}</dd>`);
  }
  if (data.memory_policy) {
    const mp = data.memory_policy;
    const req = mp.requested || p.memory_policy || 'auto';
    const eff = mp.effective || req;
    const decode = mp.vae_decode || (mp.helper && mp.helper.vae_decode) || '';
    const fullMax = mp.full_decode_max_frames != null ? ` · full≤${escapeHtml(String(mp.full_decode_max_frames))}f` : '';
    const reason = mp.reason ? ` · ${escapeHtml(mp.reason)}` : '';
    genRows.push(`<dt>${T('queue.memory', 'Memory')}</dt><dd>${escapeHtml(req)}${eff !== req ? ` → ${escapeHtml(eff)}` : ''}${decode ? ` · VAE ${escapeHtml(decode)}` : ''}${fullMax}${reason}</dd>`);
  }
  if (p.temporal_mode === 'fps12_interp24' || data.temporal) {
    const t = data.temporal || {};
    const sourceFrames = t.source_frames || p.model_frames || '—';
    const deliveryFrames = t.delivery_frames || p.frames || '—';
    const sourceFps = t.model_fps || p.model_fps || 12;
    const deliveryFps = t.delivery_fps || p.delivery_fps || 24;
    genRows.push(`<dt>${T('queue.long_clips', 'Long clips')}</dt><dd>12 → 24fps · LTX ${escapeHtml(String(sourceFrames))}f @ ${escapeHtml(String(sourceFps))}fps → ${escapeHtml(String(deliveryFrames))}f @ ${escapeHtml(String(deliveryFps))}fps</dd>`);
  }
  if (p.upscale && p.upscale !== 'off') {
    const up = data.upscale || {};
    const target = up.target_w && up.target_h ? ` → ${up.target_w} × ${up.target_h}` : '';
    const isCleanSharp = _sharpClean && up.method === 'ffmpeg_lanczos_cas';
    const isSharp = isCleanSharp || p.upscale_method === 'pipersr' || p.upscale_method === 'model' || (data.upscale && (data.upscale.method === 'pipersr_coreml' || data.upscale.pre_pass === 'pipersr_x2' || data.upscale.method === 'ltx_latent_x2' || data.upscale.pre_pass === 'ltx_latent_x2'));
    // What the export DID, from the sidecar's plan: since 4.16.1 a near-16:9
    // source fills the canvas with a small trim, so "(no crop)" is only true
    // for a pure scale or a padded one.
    const fitHow = up.fill ? T('queue.filled_edges_trimmed', 'filled, edges trimmed') : (up.pad ? T('queue.bars_added', 'bars added') : T('queue.no_crop', 'no crop'));
    const baseLabel = p.upscale === 'fit_720p' ? `720p fit (${fitHow})` : (_sharpClean && p.upscale === 'fit_1080p' ? `${T('queue.1080p_fit', '1080p fit')} (${fitHow})` : (p.upscale === 'x2' ? '2×' : p.upscale));
    const label = isCleanSharp ? `${baseLabel}${T('queue.sharp_lanczos_cas', ' · Sharp (Lanczos + CAS)')}` : (isSharp ? `${baseLabel} · Sharp (PiperSR)` : `${baseLabel} · Fast (Lanczos)`);
    genRows.push(`<dt>${T('queue.upscale', 'Upscale')}</dt><dd>${escapeHtml(label + target)}</dd>`);
  }
  // H3's own export pass. `p.upscale` is always 'off' on an H3 render (the LTX
  // knobs are neutralised server-side), so it needs its own row rather than
  // silently claiming no post-process happened.
  if (p.h3_upscale && p.h3_upscale !== 'off') {
    const up = data.upscale || {};
    const target = up.target_w && up.target_h ? ` → ${up.target_w} × ${up.target_h}` : '';
    const fitHow = up.fill ? T('queue.filled_edges_trimmed', 'filled, edges trimmed') : (up.pad ? T('queue.bars_added', 'bars added') : T('queue.no_crop', 'no crop'));
    const base = (p.h3_upscale === 'fit_1080p' ? T('queue.1080p_fit', '1080p fit') : T('queue.720p_fit', '720p fit')) + ` (${fitHow})`;
    const how = (_sharpClean && up.method === 'ffmpeg_lanczos_cas')
      ? T('queue.sharp_lanczos_cas', ' · Sharp (Lanczos + CAS)')
      : T('queue.fast_lanczos', ' · Fast (Lanczos)');
    genRows.push(`<dt>${T('queue.export', 'Export')}</dt><dd>${escapeHtml(base + how + target)}</dd>`);
  }
  // Chained windows — the honest shape of a 10 s / 15 s H3 clip.
  if (data.h3 && Number(data.h3.chain_windows || 1) > 1) {
    const c = data.h3;
    genRows.push(`<dt>${T('queue.chained', 'Chained')}</dt><dd>${escapeHtml(String(c.chain_windows))} × ${escapeHtml(String(c.window_frames))}f windows → ${escapeHtml(String(c.delivered_frames || p.frames || '—'))}f · ${escapeHtml(String(c.seams || (c.chain_windows - 1)))} join(s)</dd>`);
    // What each window was ACTUALLY asked for. The resolved list — blanks
    // already filled from the main prompt — so a clip whose second beat didn't
    // land can be read straight off the modal. Absent = one prompt, every
    // window (the default), and the Chained row above already says how many.
    const wp = Array.isArray(c.chain_prompts) ? c.chain_prompts : [];
    if (wp.length) {
      genRows.push(`<dt>${T('queue.window_prompts', 'Window prompts')}</dt><dd>${wp.map((t, i) =>
        `<div><b>${i + 1}</b> · ${escapeHtml(snippet(String(t == null ? '' : t), 110))}</div>`
      ).join('')}</dd>`);
    }
  }
  const codec = data.output_codec || (data.upscale && data.upscale.codec);
  if (codec && codec.pix_fmt && codec.crf != null) {
    const preset = codec.preset ? ` · ${codec.preset}` : '';
    genRows.push(`<dt>${T('queue.output_codec', 'Output codec')}</dt><dd>${escapeHtml(codec.pix_fmt)} · CRF ${escapeHtml(String(codec.crf))}${escapeHtml(preset)}</dd>`);
  }
  if (p.negative_prompt) {
    genRows.push(`<dt>${T('queue.avoid_3', 'Avoid')}</dt><dd>${escapeHtml(snippet(p.negative_prompt, 90))}</dd>`);
  }
  if (seedVal) {
    genRows.push(`<dt>${T('queue.seed', 'Seed')}</dt><dd>
      <code>${escapeHtml(seedVal)}</code>
      <button class="oi-copy" type="button" onclick="_copyToClipboard(${seedAttr}, this)">${T('queue.copy', 'Copy')}</button>
    </dd>`);
  }
  if (p.mode !== 'remake' && p.steps != null) genRows.push(`<dt>${T('queue.steps', 'Steps')}</dt><dd>${p.steps}</dd>`);
  if (p.hdr) genRows.push(`<dt>HDR</dt><dd>On</dd>`);
  if (p.label) genRows.push(`<dt>${T('queue.label', 'Label')}</dt><dd>${escapeHtml(p.label)}</dd>`);

  html += `<div class="oi-section">
    <div class="oi-section-title"><span>${T('queue.generation', 'Generation')}</span></div>
    <dl class="oi-grid">${genRows.join('')}</dl>
  </div>`;

  // ---- Prompt ----
  if (promptText) {
    html += `<div class="oi-section">
      <div class="oi-section-title">
        <span>${T('queue.prompt', 'Prompt')}</span>
        <button class="oi-copy" type="button" onclick="_copyToClipboard(${promptAttr}, this)">${T('queue.copy', 'Copy')}</button>
      </div>
      <div class="oi-prompt">${escapeHtml(promptText)}</div>
    </div>`;
  }

  // ---- LoRAs (flat list, hairline-separated) ----
  if (loras.length) {
    const rows = loras.map(l => {
      const name = lookupLoraName(l.path);
      const strength = (l.strength != null ? l.strength : 1).toFixed(2);
      return `<div class="oi-lora-row">
        <span class="oi-lora-name" title="${escapeHtml(l.path || '')}">${escapeHtml(name)}</span>
        <span class="oi-lora-strength">strength ${strength}</span>
      </div>`;
    }).join('');
    html += `<div class="oi-section">
      <div class="oi-section-title">
        <span>${T('queue.loras_used', 'LoRAs used')}</span>
        <span class="oi-count">${loras.length}</span>
      </div>
      <div class="oi-lora-list">${rows}</div>
    </div>`;
  }

  // ---- Timing + provenance ----
  const timingRows = [];
  if (data.started) timingRows.push(`<dt>${T('queue.started', 'Started')}</dt><dd>${escapeHtml(data.started)}</dd>`);
  if (data.elapsed_sec != null) timingRows.push(`<dt>${T('queue.elapsed', 'Elapsed')}</dt><dd>${_humanDuration(data.elapsed_sec)}</dd>`);
  if (data.queue_id) timingRows.push(`<dt>${T('queue.queue_id', 'Queue ID')}</dt><dd><code>${escapeHtml(data.queue_id)}</code></dd>`);
  if (data.model) timingRows.push(`<dt>${T('queue.model', 'Model')}</dt><dd><code>${escapeHtml(data.model.split('/').pop())}</code></dd>`);
  if (timingRows.length) {
    html += `<div class="oi-section">
      <div class="oi-section-title"><span>${T('queue.timing', 'Timing')}</span></div>
      <dl class="oi-grid">${timingRows.join('')}</dl>
    </div>`;
  }

  // ---- Action row ----
  html += `<div class="oi-actions">
    <button class="ghost-btn" type="button" onclick="closeOutputInfoModal()">${T('queue.close', 'Close')}</button>
    <button class="oi-primary" type="button"
            onclick="closeOutputInfoModal(); selectOutput(${pathAttr}); loadParams()">
      ${T('queue.load_params_into_form', 'Load params into form')}
    </button>
  </div>`;

  return html;
}

async function removeJob(id) { await fetch('/queue/remove?id='+encodeURIComponent(id),{method:'POST'}); poll(); }

// VC-26: reorder — plain up/down (the review's own alternative to drag).
async function reorderQueuedJob(id, direction) {
  const fd = new URLSearchParams();
  fd.set('id', id); fd.set('direction', direction);
  let r;
  try { r = await (await fetch('/queue/reorder', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) { phosToast((r && r.error) || 'Could not reorder the queue.', { kind: 'danger' }); return; }
  try { poll(); } catch (e) {}
}

// VC-26: "Click a row to load it into the form and Update job." Restores
// the plain video modes (t2v/i2v/i2v_clean_audio/extend/keyframe) from the
// job's OWN params, already in memory via LAST_STATUS — there is no
// rendered file yet for a queued job, so they go through loadParams(recipe)
// rather than its sidecar fetch. Anything editQueuedJob's own row-template
// gate (`editable` in the queue render above) didn't already exclude gets
// a graceful refusal here too, belt and braces.
let _editingQueuedJobId = null;
const _EDITABLE_QUEUE_MODES = ['t2v', 'i2v', 'i2v_clean_audio', 'extend', 'keyframe'];
async function editQueuedJob(jobId) {
  const job = ((typeof LAST_STATUS !== 'undefined' && LAST_STATUS && LAST_STATUS.queue) || [])
    .find(j => j.id === jobId);
  if (!job) { phosToast(T('queue.that_job_is_no_longer', 'That job is no longer queued.'), {}); return; }
  const p = job.params || {};
  if (p.take || p.engine === 'music' || !_EDITABLE_QUEUE_MODES.includes(p.mode)) {
    phosToast(T('queue.this_job_type_can_t', 'This job type can’t be edited inline yet — remove it and queue a new one.'), {});
    return;
  }
  // SAFETY-4: the WHOLE recipe, through Load Params' own setters (engine
  // first, then its surface) — see loadParams(recipe). "Update job" posts
  // the full form, so anything not restored here would be replaced by
  // whatever the form happened to hold.
  const _prevEdit = _editingQueuedJobId;
  _editingQueuedJobId = null;
  try {
    const loaded = await loadParams({ params: Object.assign({}, p), engine: p.engine });
    // Refused before the form changed (e.g. an H3 job this Mac cannot run yet): an edit already open
    // stays open on its own job (Codex r6-7 #8).
    if (loaded === false) { _editingQueuedJobId = _prevEdit; return; }
  } catch (e) {
    phosToast(T('queue.could_not_load_that_job', 'Could not load that job into the form: ') + ((e && e.message) || e), { kind: 'danger' });
    return;
  }
  _editingQueuedJobId = jobId;
  const banner = document.getElementById('queueEditBanner');
  if (banner) banner.hidden = false;
  const formPane = document.querySelector('aside.form-pane');
  if (formPane) formPane.scrollTop = 0;
  phosToast(T('queue.editing_queued_job_change_fields', 'Editing queued job — change fields, then Update job.'), { duration: 4000 });
}
function cancelEditingQueuedJob() {
  _editingQueuedJobId = null;
  const banner = document.getElementById('queueEditBanner');
  if (banner) banner.hidden = true;
  globalThis.crisperRender?.();                         // the form goes back to the person's own switch
}
async function updateQueuedJob() {
  if (!_editingQueuedJobId) return;
  const form = document.getElementById('genForm');
  const fd = new FormData(form);
  if (!_prepareAndValidateVideoForm(fd, { update: true })) return;
  fd.set('id', _editingQueuedJobId);
  let r;
  // /queue/update reads a plain form body (parse_qs), like /queue/add through api(): a multipart
  // FormData arrived empty and every Update job answered "no job id given" (found in the 5.0.82 walk).
  try { r = await (await fetch('/queue/update', { method: 'POST', body: new URLSearchParams(fd) })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast(h3RefsResponseError(r) || 'Could not update the job.', { kind: 'danger', duration: 7000 });
    return;
  }
  phosToast(T('queue.queued_job_updated', 'Queued job updated.'), { kind: 'success' });
  cancelEditingQueuedJob();
  try { poll(); } catch (e) {}
}
async function togglePause() {
  const s = await (await fetch('/status')).json();
  await api(s.paused ? '/queue/resume' : '/queue/pause', 'POST');
  poll();
}

// ====== Tabs ======
document.querySelectorAll('.tabs button[data-tab]').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button[data-tab]').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab-content').forEach(t => t.classList.toggle('show', t.id === 'tab-'+b.dataset.tab));
  // A tab clicked on the folded line opens the pane on that tab.
  if (document.body.classList.contains('bp-folded')) bpSetFolded(false, true);
  if (typeof proHintSyncNow === 'function') proHintSyncNow();
});

// ====== The queue dock (owner, 22 Nov 2026, feedback 3) ======
// "The queue is taking too much space again ... Hidden while idle (at most a thin line), opens on
// Generate, can be folded." Idle (nothing running, nothing queued, no failure to read) the pane is
// one thin line; it opens by itself when work starts, and the chevron folds/opens it by hand. A
// hand choice holds until the state changes (idle -> busy or busy -> idle). Folded while busy, the
// line still carries the status and a thin progress bar, so active progress is never hidden (the
// reason the old collapse button was removed on 2026-05-12).
const BP = { busy: null, hand: null, openedAt: 0 };
function bpSetFolded(folded, byHand) {
  document.body.classList.toggle('bp-folded', !!folded);
  const btn = document.getElementById('bpFoldBtn');
  if (btn) btn.setAttribute('aria-expanded', folded ? 'false' : 'true');
  if (byHand) { BP.hand = folded ? 'folded' : 'open'; BP.openedAt = 0; }
  if (typeof proHintSyncNow === 'function') proHintSyncNow();
}
function bpToggleFold() { bpSetFolded(!document.body.classList.contains('bp-folded'), true); }
function bpDockSync(s) {
  if (!s) return;
  const last = (s.history || [])[0];
  const failed = !!(last && last.status === 'failed' && !s.queue.length && !s.running);
  const busy = !!(s.running && s.current) || s.queue.length > 0 || failed;
  if (busy !== BP.busy) { BP.busy = busy; if (!(busy && BP.hand === 'open')) BP.hand = null; if (busy) BP.openedAt = 0; }
  // A Generate that never became a job (refused before it was queued) lets the line fold back.
  if (!busy && BP.hand === 'open' && BP.openedAt && Date.now() - BP.openedAt > 8000) { BP.hand = null; BP.openedAt = 0; }
  if (BP.hand === null) bpSetFolded(!busy, false);
  const sum = document.getElementById('bpFoldSummary');
  const fill = document.getElementById('progressFill');
  const pct = (s.running && s.current && fill) ? Math.round(parseFloat(fill.style.width) || 0) : 0;
  let text;
  if (s.running && s.current) text = T('queue.fold_rendering', 'Rendering · {pct}%', { pct });
  else if (failed) text = T('queue.last_job_failed', 'Last job failed');
  else if (s.paused && s.queue.length) text = T('queue.fold_paused', 'Paused · {n} queued', { n: s.queue.length });
  else if (s.queue.length) text = T('queue.fold_queued', '{n} queued', { n: s.queue.length });
  else text = T('queue.idle', 'Idle');
  if (s.running && s.current && s.queue.length) text += ' · ' + T('queue.fold_queued', '{n} queued', { n: s.queue.length });
  if (sum && sum.textContent !== text) sum.textContent = text;
  const bar = document.getElementById('bpFoldFill');
  if (bar) bar.style.width = (s.running && s.current ? pct : 0) + '%';
}
// Generate opens the dock at once and keeps it open (owner, 22 Nov 2026, feedback 4: "when you press
// Generate, the queue line opens by itself"). The open holds through the polls that land before the
// job reaches the queue (they used to fold it straight back while the state still read idle); the
// chevron still folds it by hand, and it goes back to a thin line once the work is done.
function bpOpenForWork() { BP.hand = 'open'; BP.openedAt = Date.now(); bpSetFolded(false, false); }
document.addEventListener('submit', bpOpenForWork, true);
const BP_START_BUTTONS = '#genBtn, #revoiceRun, #imgStudioGenBtn, #trainStartBtn, #speechGenBtn, #musicGenBtn, #audioStudioGenBtn, #sbRenderBtn, #sbFinishBtn, #sbeRenderBtn, #osGenBtn, #oneshotGenBtn';
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest(BP_START_BUTTONS);
  if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') bpOpenForWork();
}, true);
// bpToggleFold, bpSetFolded, bpDockSync are published in the main Object.assign block below.

// ====== Dock "More" menus (feedback 3) ======
// A <details class="dock-more"> beside a form's main button. One click outside, Escape, or picking
// an item closes it.
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.dock-more[open]').forEach(d => {
    const inMenu = e.target.closest && e.target.closest('.dock-menu');
    if (!d.contains(e.target) || (inMenu && d.contains(inMenu) && e.target.closest('button, a'))) d.open = false;
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('details.dock-more[open]').forEach(d => { d.open = false; const s = d.querySelector('summary'); if (s) s.focus(); });
});

// ====== Batch modal ======
// ====== Batch — a section of the form, not a modal (2026-09-18) ======
//
// It was a pill in the queue strip opening a modal with one textarea and the
// instruction "split prompts with --- on its own line". Two problems, both the
// owner's words: hidden, and taught badly. Now it is a row of the same stack
// as Shot setup and After the render, it counts the jobs before you commit
// them, and it does the thing people were doing by hand — N takes of one
// prompt, each with its own seed.
//
// Nothing about the enqueue contract changed: both modes post the current form
// to /queue/batch with a `prompts` field split on `---`, which is the route
// that has always built one job per chunk (and is all-or-nothing on refusal).
let _batchMode = 'prompts';
let _batchTakes = 3;

function setBatchMode(mode) {
  _batchMode = (mode === 'seeds') ? 'seeds' : 'prompts';
  document.querySelectorAll('#batchModeGroup [data-batch-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.batchMode === _batchMode);
  });
  const pw = document.getElementById('batchPromptsWrap');
  const sw = document.getElementById('batchSeedsWrap');
  if (pw) pw.hidden = _batchMode !== 'prompts';
  if (sw) sw.hidden = _batchMode !== 'seeds';
  updateBatchSummary();
}

function setBatchTakes(n) {
  _batchTakes = Math.max(2, Math.min(8, parseInt(n, 10) || 3));
  document.querySelectorAll('#batchTakesGroup [data-batch-takes]').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.batchTakes, 10) === _batchTakes);
  });
  updateBatchSummary();
}

// The prompts a Queue-all would actually send, in the order it would send
// them. One function, so the count on screen and the jobs in the queue cannot
// disagree — the old modal showed no count at all and a paste that failed to
// split arrived as one enormous job.
//: `/queue/batch` splits its `prompts` field on a line of exactly three
//: dashes. In "many prompts" that IS the contract; in "N takes" it is a hazard,
//: because the user's own prompt may contain such a line — and then three
//: advertised takes arrive as six jobs holding fragments of one prompt.
const BATCH_SEP_RX = /^\s*---\s*$/m;

function batchMainPrompt() {
  return ((document.getElementById('prompt') || {}).value || '').trim();
}

function batchPrompts() {
  if (_batchMode === 'seeds') {
    const main = batchMainPrompt();
    if (!main || BATCH_SEP_RX.test(main)) return [];
    return Array(_batchTakes).fill(main);
  }
  const raw = (document.getElementById('batchPrompts') || {}).value || '';
  return raw.split(/^\s*---\s*$/m).map(c => c.trim()).filter(Boolean);
}

// Minutes for ONE render at the current settings, from the engine module's own
// numbers (the server ships them). Unknown stays unknown — a batch total is
// not a place to invent a cost model.
function batchPerRenderMin() {
  try {
    if (document.body.dataset.engine === 'h3') {
      const cell = h3CurrentCell();
      if (!cell) return 0;
      let m = h3CellEtaMin(cell);
      if (typeof h3FaceFixOn === 'function' && h3FaceFixOn() && cell.facefix_min != null) {
        m += cell.facefix_min;
      }
      return m || 0;
    }
    const cell = ltxCellFor(ltxCurrentQuality(), ltxCurrentLength());
    return (typeof ltxCellEtaMin === 'function') ? ltxCellEtaMin(cell) : ((cell && typeof cell.eta_min === 'number') ? cell.eta_min : 0);
  } catch (_) { return 0; }
}

function _batchFmtTotal(n, per) {
  const jobs = n + (n === 1 ? ' job' : ' jobs');
  if (!per) return jobs;
  const total = n * per;
  const t = total < 60 ? Math.round(total) + ' min'
    : (Math.round(total / 6) / 10) + ' h';
  return jobs + T('queue.about', ' · about ') + t + T('queue.in_all', ' in all');
}

function updateBatchSummary() {
  const list = batchPrompts();
  const per = batchPerRenderMin();
  const meta = document.getElementById('batchSummary');
  const count = document.getElementById('batchCount');
  const total = document.getElementById('batchTotal');
  const btn = document.getElementById('batchQueueBtn');
  const note = document.getElementById('batchTakesNote');
  if (count) {
    // The first line of each prompt, listed back: a paste that split on the
    // wrong lines is then visible HERE instead of in the queue ten minutes
    // later. Five is enough to see the shape of it.
    count.textContent = list.length
      ? list.length + (list.length === 1 ? ' prompt: ' : ' prompts: ')
        + list.slice(0, 5).map(p => {
            const first = p.split('\n').find(l => l.trim()) || '';
            return '"' + first.trim().slice(0, 42) + (first.trim().length > 42 ? '…' : '') + '"';
          }).join(' · ') + (list.length > 5 ? ' · …' : '')
      : T('queue.nothing_pasted_yet_one_line', 'Nothing pasted yet. One line of three dashes between prompts.');
  }
  if (note) note.textContent = per ? (T('queue.each', 'each ~') + (per < 10 ? Math.round(per * 2) / 2 : Math.round(per)) + ' min') : '';
  const seedsHint = document.getElementById('batchSeedsHint');
  if (seedsHint) {
    const main = batchMainPrompt();
    seedsHint.textContent = !main
      ? T('queue.write_a_prompt_above_every', 'Write a prompt above — every take renders that prompt.')
      : (BATCH_SEP_RX.test(main)
          ? T('queue.this_prompt_contains_a_line', 'This prompt contains a line of three dashes, which Batch uses to ')
            + T('queue.separate_prompts_remove_it_or', 'separate prompts. Remove it, or use Many prompts instead.')
          : T('queue.every_take_uses_the_prompt', 'Every take uses the prompt above with a fresh random seed.'));
  }
  if (total) total.textContent = list.length ? _batchFmtTotal(list.length, per) : '';
  if (btn) {
    btn.disabled = list.length < 2;
    btn.textContent = list.length > 1 ? (T('queue.queue', 'Queue ') + list.length + ' jobs') : T('queue.queue_batch', 'Queue batch');
  }
  if (meta) {
    meta.textContent = !list.length ? T('queue.one_render_at_a_time', 'one render at a time')
      : (_batchMode === 'seeds'
          ? _batchTakes + T('queue.takes_of_this_prompt', ' takes of this prompt') + (per ? ' · ' + _batchFmtTotal(list.length, per).split('· ')[1] : '')
          : _batchFmtTotal(list.length, per));
  }
}

// "Same prompt, N takes" reads #prompt, so the section has to hear it change:
// without this the Queue button stayed disabled while the user typed the very
// prompt it was waiting for, and only woke up when some other control moved.
document.addEventListener('DOMContentLoaded', () => {
  const p = document.getElementById('prompt');
  if (p) p.addEventListener('input', () => {
    if (typeof updateBatchSummary === 'function') updateBatchSummary();
  });
});

// The queue-strip pill and any shortcut land on the section now.
function openBatch() {
  const d = document.getElementById('batchDetails');
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const ta = document.getElementById('batchPrompts');
  if (_batchMode === 'prompts' && ta) ta.focus();
  updateBatchSummary();
}
function closeBatch() {
  const d = document.getElementById('batchDetails');
  if (d) d.open = false;
}

async function queueBatch() {
  const list = batchPrompts();
  if (list.length < 2) {
    alert(_batchMode !== 'seeds'
      ? T('queue.paste_at_least_two_prompts', 'Paste at least two prompts, separated by a line of three dashes.')
      : (BATCH_SEP_RX.test(batchMainPrompt())
          ? T('queue.your_prompt_contains_a_line', 'Your prompt contains a line of three dashes. Batch uses that to ')
            + T('queue.separate_prompts_so_it_cannot', 'separate prompts, so it cannot repeat this one — remove the ')
            + T('queue.dashes_or_switch_to_many', 'dashes, or switch to Many prompts.')
          : T('queue.write_a_prompt_above_first', 'Write a prompt above first — a batch of takes renders that prompt.')));
    return;
  }
  const fd = new FormData(document.getElementById('genForm'));
  if (!_prepareAndValidateVideoForm(fd, { batch: true })) return;
  const eng = String(fd.get('engine') || 'ltx');
  const hasCast = !!(fd.get('character_id') || '');
  const augmentedList = list.map(chunk => _augmentPromptConstraints(chunk, eng, hasCast));
  fd.set('prompts', augmentedList.join('\n---\n'));
  // Takes mode is N renders of ONE prompt, so the seed must be random per job
  // or every take comes back identical. -1 is the panel's "random", resolved
  // per job at render time and recorded as seed_used.
  if (_batchMode === 'seeds') fd.set('seed', '-1');
  if (typeof h3RefsSubmitBlock === 'function' && h3RefsSubmitBlock(fd)) return;
  let r;
  try {
    r = await api('/queue/batch', 'POST', fd);
  } catch (e) {
    if (e && e.code === 'h3_refs_missing' && e.body && e.body.can_install
        && _h3RefsOfferDownloadModal(e.message, { resume: Number(e.body.have_gb || 0) > 0.5 })) {
      return;
    }
    if (e && e.code === 'pack_missing' && e.body && e.body.what === 'image_model'
        && _imageModelOfferDownloadModal(e.message, e.body, async () => {
          fd.set('download_ok', '1');
          try { const again = await api('/queue/batch', 'POST', fd); if (again && again.error) alert(T('queue.batch_error', 'Batch error: ') + again.error); }
          catch (e2) { alert(T('queue.batch_error', 'Batch error: ') + ((e2 && e2.message) || e2)); }
        })) {
      return;
    }
    if (e && e.code === 'pack_missing' && e.body && e.body.what === 'base_models'
        && _videoModelOfferDownloadModal(e.message, { downloading: !!e.body.downloading })) {
      return;
    }
    if (e && e.code === 'pack_missing' && e.body && e.body.what === 'h3_text_encoder'
        && _h3TextEncoderOfferModal(e.message, e.body)) {
      return;
    }
    alert(T('queue.batch_error', 'Batch error: ') + ((e && e.message) || e));
    return;
  }
  if (r && r.error) { alert(T('queue.batch_error', 'Batch error: ') + r.error); return; }
  if (r && r.added) {
    if (_batchMode === 'prompts') {
      const ta = document.getElementById('batchPrompts');
      if (ta) ta.value = '';
    }
    updateBatchSummary();
    closeBatch();
    poll();
  }
}

// ====== "No music" toggle pill ======
//
// Custom pill replacing the default checkbox. Click anywhere on the pill
// to flip the hidden checkbox + reflect state in the UI (.on class drives
// the accent fill from the toggle-pill CSS). Backed by a real <input
// type=checkbox> inside the label, so FormData still picks it up the
// normal way and screen readers / keyboard nav still work.
(function () {
  const pill = document.getElementById('noMusicPill');
  const cb = document.getElementById('noMusic');
  if (!pill || !cb) return;
  const sync = () => pill.classList.toggle('on', cb.checked);
  cb.addEventListener('change', sync);
  pill.addEventListener('click', e => {
    // <label> already toggles the checkbox; we just need to refresh the
    // visual state on the next tick AFTER the native toggle has fired.
    setTimeout(sync, 0);
  });
  sync();
})();

// VC-03: "if prompt + seed + size + quality + LoRAs equal an existing
// output's sidecar, ask." Scoped to the clip Load Params most recently
// restored (_loadedRecipeSnapshot) rather than scanning the whole gallery —
// that covers the actual repro (Params, then Generate with nothing
// changed) at the cost of a full-outputs comparison, which would mean a
// server round trip on every keystroke-adjacent Generate click for a
// gallery that can run into the thousands.
function _duplicateOfLoadedRecipe() {
  const snap = _loadedRecipeSnapshot;
  if (!snap) return null;
  const seedEl = document.getElementById('seed');
  const seed = seedEl ? String(seedEl.value || '') : '';
  if (!seed || seed === '-1') return null;    // a random-seed render is never "the same clip"
  const promptEl = document.getElementById('prompt');
  const prompt = promptEl ? (promptEl.value || '') : '';
  const widthEl = document.getElementById('width');
  const heightEl = document.getElementById('height');
  const qualityEl = document.getElementById('quality');
  const loras = (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras) ? _activeLoras : [])
    .map(l => (l && l.path) + '@' + (l && l.strength)).sort().join(',');
  const same = prompt === snap.prompt && seed === snap.seed
    && String((widthEl && widthEl.value) || '') === snap.width
    && String((heightEl && heightEl.value) || '') === snap.height
    && String((qualityEl && qualityEl.value) || '') === snap.quality
    && loras === snap.loras;
  return same ? snap : null;
}

// A submit-button click's default action IS submitting the form — cancel
// that (not the form's 'submit' handler below, which is too late to swap in
// an async dialog cleanly) and let the dialog's own choice decide whether to
// call requestSubmit(), which fires 'submit' directly and does not re-run
// this click listener.
(function () {
  const btn = document.getElementById('genBtn');
  const form = document.getElementById('genForm');
  if (!btn || !form) return;
  btn.addEventListener('click', (ev) => {
    if (_h3RefsOn() && h3RefsPromptMissing((document.getElementById('prompt') || {}).value)) {
      ev.preventDefault();
      h3RefsPromptUpdate();
      phosToast(h3RefsPromptReason(), {kind: 'warn'});
      return;
    }
    const dup = _duplicateOfLoadedRecipe();
    if (!dup || typeof _phModalShow !== 'function') return;
    ev.preventDefault();
    _phModalShow({
      tone: 'danger', kicker: T('queue.same_clip_again', 'Same clip again?'),
      title: T('queue.this_will_render_the_same', 'This will render the same clip as {name}', {name: dup.name}),
      body: T('queue.the_prompt_seed_size_quality', 'The prompt, seed, size, quality and LoRAs all match. Render a new ')
          + T('queue.take_uses_the_same_recipe', 'take uses the same recipe with a fresh seed; Generate anyway repeats ')
          + T('queue.this_exact_clip', 'this exact clip.'),
      primaryLabel: T('queue.render_a_new_take', 'Render a new take'),
      onPrimary: () => newTakeFromPath(dup.path, { btnId: 'genBtn' }),
      secondaryLabel: T('queue.generate_anyway', 'Generate anyway'),
      onSecondary: () => { try { form.requestSubmit(); } catch (e) { form.submit(); } },
    });
  });
})();

// ====== Form submit ======
//
// "No music" toggle: appends a clear audio constraint to the prompt
// before submission so the LTX 2.3 vocoder skips the soundtrack/score it
// otherwise tends to add. Music is hard to remove cleanly from a stem
// after the fact (it shares spectral space with dialogue), so users who
// plan to score the clip themselves want voice + ambient only.
//
// We modify the FormData copy, not the textarea value — so the user's
// original prompt stays untouched in the UI.
// Shared prompt constraint helper ("No music" / "No voice") used by Generate, Update job, and Batch.
function _augmentPromptConstraints(promptStr, engine, hasCast) {
  let out = String(promptStr || '');
  const noMusic = document.getElementById('noMusic');
  if (noMusic && noMusic.checked) {
    const lower = out.toLowerCase();
    if (engine === 'h3') {
      if (!lower.includes('non_diegetic_music')) {
        out = out.trim() + '\n\nnon_diegetic_music: N/A';
      }
    } else if (!lower.includes('no music')) {
      out = out.trim() + ' Audio: voice and ambient sounds only, no music, no soundtrack, no score, no melody.';
    }
  }
  const noVoice = document.getElementById('noVoice');
  if (noVoice && noVoice.checked && hasCast && engine !== 'h3') {
    const lower = out.toLowerCase();
    if (!lower.includes('no speech') && !lower.includes('no dialogue')) {
      out = out.trim() + ' Audio: ambient sounds and environmental noise only, no speech, no dialogue, no narration.';
    }
  }
  return out;
}

// Shared pre-submit validation + FormData preparation for Generate, Update job, and Queue batch.
function _prepareAndValidateVideoForm(fd, opts) {
  opts = opts || {};
  const sayWarn = (msg) => {
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'warn', duration: 6500 });
    else alert(msg);
  };
  const eng = String(fd.get('engine') || 'ltx');
  const modeNow = String(fd.get('mode') || (typeof currentMode !== 'undefined' ? currentMode : '') || 't2v');

  if (eng === 'ltx' && ['t2v', 'i2v', 'i2v_clean_audio'].includes(modeNow)) {
    const preset = document.getElementById('width')?.dataset?.ltxPickerSize;
    if (preset && preset === fd.get('width') + 'x' + fd.get('height')) {
      fd.set('ltx_canvas_preset', fd.get('aspect') || 'landscape');
    }
  }

  if (!opts.skipAvoidWarn
      && (fd.get('negative_prompt') || '').toString().trim()
      && typeof avoidIsIgnored === 'function' && avoidIsIgnored()
      && typeof phosToast === 'function') {
    phosToast(T('queue.avoid_is_ignored_at_this', 'Avoid is ignored at this quality — it will not affect this render.'),
              { kind: 'warn', duration: 6000 });
  }

  if (eng === 'h3') {
    fd.set('negative_prompt', '');
    fd.set('schedule_preset', '');
    fd.set('i2v_reference_mode', 'anchor');
  }

  if (modeNow === 'upscale' && !String(fd.get('upscale_source_path') || '').trim()) {
    sayWarn(T('queue.pick_the_clip_to_fix', 'Pick the clip to fix first — choose it in the list, or press Upscale & Face Fix on a clip in Outputs.'));
    return false;
  }

  if (eng === 'h3' && typeof h3FlexSubmitBlock === 'function') {
    const _flexMsg = h3FlexSubmitBlock();
    if (_flexMsg) { sayWarn(_flexMsg); return false; }
  }
  // H62: References switched on before its model is downloaded — refuse up front
  // and offer the one-click download instead of queueing a job that fails later.
  if (typeof h3RefsSubmitBlock === 'function' && h3RefsSubmitBlock(fd)) return false;

  if (fd.get('mode') === 'ingredients' && !ingredientsServed()) {
    alert(T('queue.ingredients_needs_the_ltx_2_2', 'Ingredients needs the LTX-2.3 generation — its reference adapter ')
        + T('queue.has_no_2_5_release', 'has no 2.5 release yet, so on 2.5 the references are ignored and ')
        + T('queue.the_clip_costs_full_two', 'the clip costs full two-stage time.\n\n')
        + T('queue.for_reference_guided_work_on', 'For reference-guided work on 2.5, use Image mode with Inspire — ')
        + T('queue.or_install_the_2_3', 'or install the 2.3 pack from the Train tab.'));
    return false;
  }
  if (modeNow === 'ingredients') {
    let ingList = [];
    try { ingList = JSON.parse(String(fd.get('ingredient_images_json') || '[]')); } catch (_) { ingList = []; }
    if (!Array.isArray(ingList) || ingList.filter(Boolean).length < 2) {
      sayWarn(T('queue.ingredients_needs_two_images', 'Ingredients needs at least 2 reference images — drop or pick 2–8 pictures above.'));
      return false;
    }
  }

  if ((modeNow === 'i2v' || modeNow === 'i2v_clean_audio') && !String(fd.get('image') || '').trim()) {
    sayWarn(T('queue.image_mode_needs_a_reference', 'Image mode needs a reference image — drop one into the Image slot, ')
        + T('queue.or_switch_to_text_mode', 'or switch to Text mode and render from the prompt alone.'));
    return false;
  }
  if (modeNow === 'i2v_clean_audio' && !String(fd.get('audio') || '').trim()) {
    sayWarn(T('queue.i2v_audio_needs_file', 'Pick an audio file for External audio mode, or switch I2V audio source back to Joint audio.'));
    return false;
  }
  if (modeNow === 'control' && !String(fd.get('control_video_path') || '').trim()) {
    sayWarn(T('queue.control_needs_a_clip_to', 'Control needs a clip to follow — pick one in the Control video picker, ')
        + T('queue.or_switch_to_text_mode_2', 'or switch to Text mode.'));
    return false;
  }
  if (modeNow === 'restore' && !String(fd.get('restore_video_path') || '').trim()) {
    sayWarn(T('queue.restore_needs_a_clip', 'Colorize needs a source clip — pick one in Source video to colorize, or switch to Text mode.'));
    return false;
  }
  if (modeNow === 'extend' && !String(fd.get('video_path') || '').trim()) {
    sayWarn(T('queue.extend_needs_a_clip', 'Extend needs a clip to continue — pick one in Source video, or press Extend on a clip in Outputs.'));
    return false;
  }
  if (modeNow === 'v2a' && !String(fd.get('video_path') || '').trim()) {
    sayWarn(T('queue.v2a_needs_a_clip', 'Add sound needs a clip — pick one in Clip to add sound to, or choose one from Outputs.'));
    return false;
  }

  // H3 References incompatible-settings validation before queueing (H68).
  const _refsActiveNow = eng === 'h3' && (String(fd.get('h3_refs') || '') === 'on' || (typeof _h3RefsOn === 'function' && _h3RefsOn()));
  if (_refsActiveNow) {
    if (h3RefsPromptMissing(fd.get('prompt'))) { sayWarn(h3RefsPromptReason()); return false; }
    let parsedLoras = [];
    try { parsedLoras = JSON.parse(String(fd.get('loras') || '[]')); } catch (_) { parsedLoras = []; }
    if (Array.isArray(parsedLoras) && parsedLoras.length > 0) {
      sayWarn(T('queue.h3_refs_lora_conflict', 'References runs on its own sampler and cannot use LoRAs — un-pick the LoRA(s), or switch References off.'));
      return false;
    }
    const flexPicked = String(fd.get('h3_flex') || '0') === '1' || String(fd.get('h3_flex_turbo') || '0') === '1' || String(fd.get('h3_flex_turbo_fastest') || '0') === '1';
    if (flexPicked) {
      sayWarn(T('queue.h3_refs_flex_conflict', 'References runs on its own sampler and cannot use H3 Flex — switch to Hailuo H3, or turn References off.'));
      return false;
    }
    const h3Len = String(fd.get('h3_length') || '5s');
    if (!['3s', '5s'].includes(h3Len)) {
      sayWarn(T('queue.h3_refs_length_conflict', 'References makes clips of up to 5 seconds for now — pick 5 s, or switch References off.'));
      return false;
    }
    if (document.body && document.body.classList && document.body.classList.contains('h3-refs-on')) {
      fd.set('h3_tristep', '0');
      fd.set('h3_turbo', '0');
      fd.set('h3_clean_sound', '0');
    }
  }

  // H3 LoRA stack & single-slot speed-adapter conflict validation
  if (eng === 'h3' && !_refsActiveNow) {
    const h3LorasCfg = (globalThis.H3 && globalThis.H3.loras) || {};
    const maxStack = Number(h3LorasCfg.max_stack || 1);
    let parsedLoras = [];
    try { parsedLoras = JSON.parse(String(fd.get('loras') || '[]')); } catch (_) { parsedLoras = []; }
    const userCount = Array.isArray(parsedLoras) ? parsedLoras.length : 0;
    if (userCount > maxStack) {
      sayWarn(T('queue.h3_lora_stack_limit', 'Hailuo H3 stacks up to {max} LoRA(s) per render ({n} active). Un-pick extra LoRAs first.', { max: maxStack, n: userCount }));
      return false;
    }
    const userLora = (typeof globalThis._h3ActiveUserLora === 'function' ? globalThis._h3ActiveUserLora() : null)
      || (userCount > 0 ? parsedLoras[0] : null);
    if (userLora && maxStack <= 1) {
      const turboOn = String(fd.get('h3_turbo') || '0') === '1';
      const tristepOn = String(fd.get('h3_tristep') || '0') === '1';
      const flexOn = String(fd.get('h3_flex') || '0') === '1' || String(fd.get('h3_flex_turbo') || '0') === '1' || String(fd.get('h3_flex_turbo_fastest') || '0') === '1';
      if (tristepOn) {
        sayWarn(T('queue.h3_fast_lora_conflict', "Fast (3-step) and your LoRA both need H3's single adapter slot — switch Speed to 'Best' in Shot setup, or un-pick the LoRA."));
        return false;
      }
      if (flexOn) {
        sayWarn(T('queue.h3_flex_lora_conflict', "Pika Flex and your LoRA both need H3's single adapter slot — switch Speed to 'Best' in Shot setup, or un-pick the LoRA."));
        return false;
      }
      if (turboOn && String(fd.get('h3_lora_slot') || 'turbo') !== 'user') {
        sayWarn(T('queue.h3_turbo_lora_conflict', "Turbo and your LoRA share H3's single adapter slot — switch Adapter to 'My LoRA' in Shot setup, or un-pick the LoRA."));
        return false;
      }
    }
  }

  // Voice route readiness: separate h3_reference (sample + Refs + <=2 pics) vs voice_pass / LTX (trained adapter)
  const voiceChoice = String(fd.get('voice_id') || 'inherit').trim();
  const voiceMethod = String(fd.get('voice_method') || 'voice_pass').trim();
  const noVoiceChecked = !!(document.getElementById('noVoice') && document.getElementById('noVoice').checked);
  if (!noVoiceChecked && voiceChoice !== 'default' && typeof globalThis.voicesLookup === 'function') {
    const charForVoice = String(fd.get('voice_character_id') || fd.get('character_id') || '').trim();
    const vRec = globalThis.voicesLookup(voiceChoice, charForVoice);
    if (vRec) {
      if (eng === 'h3' && voiceMethod === 'h3_reference') {
        const refsActive = String(fd.get('h3_refs') || '') === 'on' || (typeof _h3RefsOn === 'function' && _h3RefsOn());
        if (!refsActive) {
          sayWarn(T('queue.voice_ref_needs_refs', "Voice sample guidance needs H3 References in Text mode — add another picture, or switch How to 'After render · closest match'."));
          return false;
        }
        const picCount = ['h3_reference', 'h3_reference2', 'h3_reference3']
          .filter(k => String(fd.get(k) || '').trim()).length;
        if (picCount > 2) {
          sayWarn(T('queue.voice_ref_max_two_pics', "A voice sample and pictures share 3 reference slots — remove one picture, or switch How to 'After render · closest match'."));
          return false;
        }
        if (vRec.hasSample === false) {
          sayWarn(T('queue.voice_ref_no_sample', "This voice has no reference sample on disk — switch How to 'After render · closest match'."));
          return false;
        }
      } else if (!vRec.ready) {
        sayWarn(T('queue.voice_needs_training', 'Train "{name}" in Voices before rendering, or switch Voice to "No saved voice".', { name: vRec.name }));
        return false;
      }
    }
  }

  // Keyframe validation & serialization
  if (modeNow === 'keyframe') {
    const startImg = (fd.get('start_image') || '').toString().trim();
    const endImg = (fd.get('end_image') || '').toString().trim();
    const kfOnH3 = eng === 'h3';
    if (kfOnH3 ? !endImg : (!startImg || !endImg)) {
      sayWarn(kfOnH3
        ? T('queue.pick_the_end_frame_the', 'Pick the end frame — the still the clip should land on. The start frame is optional on Hailuo H3.')
        : T('queue.pick_both_a_start_frame', 'Pick both a start frame and an end frame before generating.'));
      return false;
    }
    const frames = parseInt((fd.get('frames') || '121').toString(), 10) || 121;
    if (window._kfMode >= 3) {
      renderKeyframeDynamicSlots();
      const slots = [
        { image: startImg, frame: 0, label: 'Start' },
        ...keyframeTimingSlots().map(slot => ({
          image: (document.getElementById(slot.imageKey)?.value || '').toString().trim(),
          frameId: slot.frameId,
          label: slot.label,
        })),
        { image: endImg, frame: frames - 1, label: T('queue.end', 'End') },
      ];
      const missing = slots.filter(s => !s.image && !(kfOnH3 && s.label === 'Start'))
        .map(s => s.label || 'Start/End');
      if (missing.length) {
        sayWarn(`Pick all ${window._kfMode} keyframe images before generating: ` + missing.join(', '));
        return false;
      }
      syncKeyframeTiming();
      const kfList = slots.map(slot => {
        const idx = (slot.frame != null)
          ? slot.frame
          : parseInt((document.getElementById(slot.frameId)?.value || '').toString(), 10);
        return { image_path: slot.image, frame_index: idx };
      });
      const idxs = kfList.map(k => k.frame_index);
      if (idxs.some(i => !Number.isFinite(i)) || idxs.some((i, n) => n > 0 && i <= idxs[n - 1])) {
        sayWarn(T('queue.keyframe_times_must_be_strictly', 'Keyframe times must be strictly increasing. Check the Beat at(s) values.'));
        return false;
      }
      fd.set('keyframes_json', JSON.stringify(kfList));
      fd.set('keyframes_total_frames', String(frames));
      fd.set('keyframe_count', String(window._kfMode));
    } else {
      fd.delete('keyframes_json');
      fd.delete('keyframes_total_frames');
      fd.delete('keyframe_count');
    }
  }

  // Prompt constraints ("No music" + "No voice")
  if (!opts.batch) {
    const hasCast = !!(fd.get('character_id') || '');
    fd.set('prompt', _augmentPromptConstraints(fd.get('prompt') || '', eng, hasCast));
  }
  if (eng === 'h3' && globalThis._h3ChainCompleteList) {
    try {
      const now = JSON.parse(String(fd.get('h3_chain_prompts') || '[]'));
      if (Array.isArray(now) && JSON.stringify(now.map(x => String(x == null ? '' : x))) === globalThis._h3ChainCompleteList) {
        fd.set('h3_chain_prompts_complete', '1');
      }
    } catch (_) {}
  }
  const noMusic = document.getElementById('noMusic');
  if (noMusic && noMusic.checked && eng === 'h3') {
    const cpRaw = String(fd.get('h3_chain_prompts') || '');
    if (cpRaw.trim()) {
      try {
        const cps = JSON.parse(cpRaw);
        if (Array.isArray(cps)) {
          fd.set('h3_chain_prompts', JSON.stringify(cps.map(x => {
            const t = String(x == null ? '' : x);
            if (!t.trim() || t.toLowerCase().includes('non_diegetic_music')) return t;
            return t.trim() + '\n\nnon_diegetic_music: N/A';
          })));
        }
      } catch (_) {}
    }
  }

  // STG "detail guidance"
  {
    const q = (fd.get('quality') || '').toString();
    const stgEl = document.getElementById('stgScale');
    if (_qualityUsesHq(q) && stgEl) {
      fd.set('stg_scale', stgEl.value || '0');
    } else {
      fd.delete('stg_scale');
    }
  }

  // Hailuo H3 explicit cell geometry & extend fields
  if (eng === 'h3') {
    const t = (typeof h3CellFor === 'function')
      ? (h3CellFor((fd.get('h3_quality') || '').toString(),
                   (fd.get('h3_length') || '').toString())
         || h3TierByKey((fd.get('h3_tier') || '').toString()))
      : null;
    if (t) {
      fd.set('h3_tier', String(t.key));
      fd.set('h3_quality', String(t.quality));
      fd.set('h3_length', String(t.length));
      fd.set('width', String(t.width));
      fd.set('height', String(t.height));
      fd.set('frames', String(t.frames));
      fd.set('steps', String(t.steps));
      // High 720p runs on Speed Fast only (hp1 refuses Best).
      if (t.quality === 'high_720p') {
        fd.set('h3_tristep', '1');
        fd.set('h3_turbo', '0');
        fd.set('h3_flex', '0');
        fd.set('h3_flex_turbo', '0');
        fd.set('h3_flex_turbo_fastest', '0');
        fd.set('h3_steps', 'auto');
      }
    }
    fd.set('h3_continuity', _h3ContinuityRecipe);
    if (modeNow === 'extend') {
      fd.set('h3_extend_seconds', (document.getElementById('extend_seconds') || {}).value || '5');
      fd.set('extend_direction', 'after');
    }
  }

  return true;
}

// #2773: JS handles all form validation so hidden /32 width/height fields in collapsed <details> never silently block Generate.
{ const _gf = document.getElementById('genForm'); if (_gf) _gf.noValidate = true; }
document.getElementById('genForm').addEventListener('submit', async e => {
  e.preventDefault();
  const fd = new FormData(e.target);
  if (fd.get('mode') === 'upscale' && !(document.getElementById('upscale_source_path')?.value || '').trim()) {
    const msg = T('queue.pick_the_clip_to_fix', 'Pick the clip to fix first — choose it in the list, or press Upscale & Face Fix on a clip in Outputs.');
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'warn', duration: 6500 });
    else alert(msg);
    return;
  }
  if ((fd.get('negative_prompt') || '').toString().trim()
      && typeof avoidIsIgnored === 'function' && avoidIsIgnored()
      && typeof phosToast === 'function') {
    phosToast(T('queue.avoid_is_ignored_at_this', 'Avoid is ignored at this quality — it will not affect this render.'),
              { kind: 'warn', duration: 6000 });
  }
  // engine payload scrub and shared pre-submit validation
  const genBtn = document.getElementById('genBtn');
  const reenable = () => { if (genBtn) genBtn.disabled = false; };

  if (genBtn) genBtn.disabled = false;
  try {
    if (!_prepareAndValidateVideoForm(fd, { skipAvoidWarn: true })) {
      reenable();
      return;
    }
  } catch (valErr) {
    reenable();
    const msg = (valErr && valErr.message) ? valErr.message : String(valErr || T('queue.not_queued', 'Not queued'));
    if (typeof phosToast === 'function') phosToast(msg, { kind: 'danger', duration: 0 });
    else alert(msg);
    return;
  }

  // Safety net: if the prompt mentions a trigger word from a LoRA the user
  // has installed but NOT toggled active for this render, ask before
  // submitting.
  try {
    const promptRaw = (fd.get('prompt') || '').toString();
    const promptLower = promptRaw.toLowerCase();
    if (promptLower.trim() &&
        (fd.get('engine') || 'ltx') !== 'h3' &&
        Array.isArray(_knownUserLoras) &&
        Array.isArray(_activeLoras)) {
      const coveredTriggers = new Set();
      const addTrigger = (w) => {
        const t = String(w || '').toLowerCase().trim();
        if (t) coveredTriggers.add(t);
      };
      for (const l of _activeLoras) {
        for (const w of (l.trigger_words || [])) addTrigger(w);
        const known = (_knownUserLoras || []).find(k => k.path === l.path);
        if (known) for (const w of (known.trigger_words || [])) addTrigger(w);
      }
      const castIds = (typeof globalThis.selectedManualCharacterIds === 'function')
        ? globalThis.selectedManualCharacterIds()
        : ((fd.get('character_id') || '').toString().trim() ? [(fd.get('character_id') || '').toString().trim()] : []);
      const chars = (typeof _manualCharacters !== 'undefined' && Array.isArray(_manualCharacters))
        ? _manualCharacters : [];
      for (const castId of castIds) {
        addTrigger(castId);
        const cast = chars.find(c => c && c.id === castId);
        if (cast) {
          addTrigger(cast.trigger);
          for (const w of (cast.trigger_words || [])) addTrigger(w);
        }
      }
      const orphans = [];
      const seenTrigger = new Set();
      const wordRe = /[a-z0-9]+/g;
      const promptTokens = new Set(promptLower.match(wordRe) || []);
      for (const ul of _knownUserLoras) {
        for (const w of (ul.trigger_words || [])) {
          if (!w) continue;
          const wLower = String(w).toLowerCase().trim();
          if (!wLower || wLower.length < 4) continue;
          if (coveredTriggers.has(wLower)) continue;
          if (seenTrigger.has(wLower)) continue;
          if (promptTokens.has(wLower)) {
            seenTrigger.add(wLower);
            orphans.push({ name: ul.name || ul.filename || ul.path.split('/').pop(), trigger: w });
            break;
          }
        }
      }
      if (orphans.length) {
        const lines = orphans.map(o => `  • "${o.trigger}" → ${o.name}`).join('\n');
        const ok = window.confirm(
          T('queue.your_prompt_mentions_trigger_word', 'Your prompt mentions trigger word(s) from LoRA(s) that are NOT attached:\n\n') +
          lines + '\n\n' +
          T('queue.the_model_will_not_reproduce', 'The model will NOT reproduce these characters/styles. Toggle the LoRA on in the picker, then Generate.\n\n') +
          T('queue.generate_without_the_lora_anyway', 'Generate without the LoRA anyway?')
        );
        if (!ok) { reenable(); return; }
      }
    }
  } catch (_) { /* never block submit on this check */ }

  if (genBtn) genBtn.disabled = true;
  try {
    const _added = await api('/queue/add','POST',fd);
    _queueAddNote(_added);
    window._liveStageReviewPath = null;
    window._stagePlaybackIntentAt = 0;
  } catch (e) {
    // 4.17 Codex EST-10: the server REFUSED this render and said why (an
    // Extend asking for a Face Fix follow-up this Mac can't run). That is
    // not "offline" — show its sentence, and for a missing download offer
    // the place to get it, before anything renders.
    if (e && e.status) {
      if (e.code === 'h3_refs_missing' && e.body && e.body.can_install
          && _h3RefsOfferDownloadModal(e.message, { resume: Number(e.body.have_gb || 0) > 0.5 })) {
        return;
      }
      if (e.code === 'pack_missing' && e.body && e.body.what === 'image_model'
          && _imageModelOfferDownloadModal(e.message, e.body, async () => {
            fd.set('download_ok', '1');
            try { _queueAddNote(await api('/queue/add', 'POST', fd)); }
            catch (e2) { if (typeof phosToast === 'function') phosToast((e2 && e2.message) || String(e2), {kind: 'danger'}); }
          })) {
        return;
      }
      if (e.code === 'pack_missing' && e.body && e.body.what === 'base_models'
          && _videoModelOfferDownloadModal(e.message, { downloading: !!e.body.downloading })) {
        return;
      }
      if (e.code === 'pack_missing' && e.body && e.body.what === 'h3_text_encoder'
          && _h3TextEncoderOfferModal(e.message, e.body)) {
        return;
      }
      const _pk = e.body && e.body.pinokio;
      const shown = (e.code === 'pack_missing' && typeof _phModalShow === 'function'
                     && typeof openModelsModal === 'function')
        && (_pk
          ? _phModalShow({ kicker: T('queue.already_on_this_mac', 'Already on this Mac'), title: T('queue.not_queued', 'Not queued'),
                           body: e.message, primaryLabel: T('queue.use_it_from_your_pinokio', 'Use it from your Pinokio install'),
                           onPrimary: () => reuseFromPinokio(_pk.repo_key),
                           secondaryLabel: T('queue.download_instead', 'Download instead'), onSecondary: () => openModelsModal() })
          : _phModalShow({ kicker: T('queue.needs_a_download', 'Needs a download'), title: T('queue.not_queued', 'Not queued'),
                           body: e.message, primaryLabel: T('queue.open_models', 'Open Models'),
                           onPrimary: () => openModelsModal(), secondaryLabel: T('queue.not_now', 'Not now') }));
      if (!shown) phosToast(e.message, { kind: 'danger', duration: 0 });
      return;
    }
    // SYS-10a: this used to be uncaught. If the panel is offline (server
    // unreachable, Pinokio stopped, a crash) `api()`'s underlying fetch
    // throws "Failed to fetch" here, and with no catch it surfaced as
    // nothing a user could see — Generate just silently did nothing, no
    // toast, Now still said Idle. The prompt is never lost (the form isn't
    // cleared on failure), so this is safe to just say and let them retry.
    phosToast(T('queue.couldn_t_reach_phosphene_it', "Couldn't reach Phosphene — it may be offline or restarting. ")
      + T('queue.your_prompt_is_still_here', 'Your prompt is still here; try again once it reconnects.'),
      { kind: 'danger', duration: 0 });
  } finally {
    // Re-enable on the next event-loop tick so the button visibly
    // bounces rather than feeling "stuck on click". poll() refreshes
    // the queue right after, picking up the new job in the next ~1.5s.
    setTimeout(reenable, 200);
  }
  poll();
});


// ---- Video form draft autosave (VC-38) -------------------------------------
//
// A reload, or the restart every Pinokio Update asks for, used to wipe the
// prompt and every setting — reload.py's own finding: `after reload prompt=
// ''`. Autosaves the Video tab's form to this browser's localStorage (never
// sent anywhere) so either one comes back to what was there before, not a
// blank form. Every access is try/catch'd — a private window, blocked site
// data, or a bad JSON blob degrades to "no draft" rather than a thrown error
// that would take the rest of boot down with it.
const DRAFT_LS_KEY = 'phos_video_draft_v1';

function ltxSavedAspect(p) {
  const w = Number(p.width), h = Number(p.height);
  if (w === h) return 'square';
  if (h > w && Math.abs(w / h - 0.8) < 0.02) return 'portrait_4_5';
  return h > w ? 'vertical' : 'landscape';
}

function _draftSnapshot() {
  const val = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  return {
    v: 1,
    mode: val('mode'),
    quality: val('quality'),
    aspect: val('aspect'),
    pickerPreset: document.getElementById('width')?.dataset?.ltxPickerSize === val('width') + 'x' + val('height'),
    prompt: val('prompt'),
    negative_prompt: val('negative_prompt'),
    seed: val('seed'),
    width: val('width'),
    height: val('height'),
    frames: val('frames'),
    duration: val('duration'),
    // 4.17 Codex SAFETY-13: the mode's own inputs. The draft restored an
    // Image/Keyframe/Extend mode with its source slots empty, so Generate
    // failed until the user rebuilt the inputs the toast said were restored.
    i2v_mode: val('i2vMode'),
    image: val('image'),
    audio: val('audio'),
    video_path: val('video_path'),
    start_image: val('start_image'),
    end_image: val('end_image'),
    loras: (typeof _activeLoras !== 'undefined' && Array.isArray(_activeLoras))
      ? _activeLoras.map(l => ({ path: l.path, strength: l.strength })) : [],
  };
}
// SAFETY-13: a source path from a draft may be gone since; images validate
// in the picker itself (pickerSetImage's /image 404 check), audio and the
// Extend source ask /file/exists and are cleared out loud, never kept dead.
async function _draftDropIfMissing(path, stillSet, clear, what) {
  let d = null;
  try { d = await (await fetch('/file/exists?path=' + encodeURIComponent(path))).json(); }
  catch (e) { return; }
  if (!d || d.exists !== false || !stillSet()) return;
  clear();
  const name = String(path).split('/').pop();
  if (document.body?.dataset?.workflow === 'studio') return;
  phosToast(`${name} from your draft is no longer on disk — pick the ${what} again.`, { kind: 'warning' });
}
function saveDraftNow() {
  try {
    const snap = _draftSnapshot();
    // An empty prompt with nothing else interesting isn't worth a write —
    // avoids overwriting a real saved draft with the blank state the form
    // is in for the first second or two of every fresh boot.
    if (!snap.prompt && !snap.negative_prompt && (!snap.loras || !snap.loras.length)) return;
    localStorage.setItem(DRAFT_LS_KEY, JSON.stringify(snap));
  } catch (e) { /* private window / storage blocked — draft just doesn't persist */ }
}
let _draftSaveTimer = null;
function _draftSaveDebounced() {
  if (_draftSaveTimer) clearTimeout(_draftSaveTimer);
  _draftSaveTimer = setTimeout(saveDraftNow, 500);
}
function restoreDraftOnBoot() {
  // Only on a genuinely fresh form — never stomps a clip already loaded via
  // a deep link, an agent-driven Load Params, or anything else that ran
  // before this (boot order keeps this call early, but "never" is cheaper
  // to guarantee than "usually").
  const promptEl = document.getElementById('prompt');
  if (!promptEl || promptEl.value || (typeof activePath !== 'undefined' && activePath)) return;
  let snap = null;
  try {
    const raw = localStorage.getItem(DRAFT_LS_KEY);
    if (raw) snap = JSON.parse(raw);
  } catch (e) { snap = null; }
  if (!snap || (!snap.prompt && !snap.negative_prompt)) return;
  try {
    const videoModes = ['t2v', 'i2v', 'i2v_clean_audio', 'extend', 'keyframe', 'character'];
    if (snap.mode && videoModes.includes(snap.mode) && typeof setMode === 'function') {
      setMode(snap.mode === 'i2v_clean_audio' ? 'i2v' : snap.mode);
      // The With-your-audio sub-mode rides the same field Load Params sets.
      const sub = snap.mode === 'i2v_clean_audio' ? 'i2v_clean_audio' : snap.i2v_mode;
      if ((snap.mode === 'i2v' || snap.mode === 'i2v_clean_audio')
          && (sub === 'i2v' || sub === 'i2v_clean_audio')) {
        const im = document.getElementById('i2vMode'); if (im) im.value = sub;
        const m = document.getElementById('mode'); if (m) m.value = sub;
      }
    }
    const _withdrawn1080 = (snap.quality === '1080p'
      && (typeof _ltxQualityOffered !== 'function' || !_ltxQualityOffered('1080p')));
    if (snap.quality && typeof setQuality === 'function') setQuality(snap.quality);
    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== '') el.value = v; };
    if (!_withdrawn1080) {
      if (snap.quality === '1080p' && snap.width && snap.height && typeof setAspect === 'function') {
        setAspect(Number(snap.height) > Number(snap.width) ? 'vertical' : 'landscape');
      } else if (snap.quality !== '1080p') {
        if (typeof setAspect === 'function' && (snap.aspect || (snap.width && snap.height))) {
          setAspect(snap.aspect || ltxSavedAspect(snap));
        }
        setVal('width', snap.width); setVal('height', snap.height);
        if (snap.width && typeof rememberLtxPickerSize === 'function') rememberLtxPickerSize(snap);
      }
    }
    setVal('frames', snap.frames); setVal('duration', snap.duration);
    setVal('prompt', snap.prompt); setVal('negative_prompt', snap.negative_prompt);
    setVal('seed', snap.seed);
    // SAFETY-13: the source inputs, AFTER the dims (no aspect snap — the
    // saved width/height already are what the user had).
    if (typeof pickerSetImage === 'function') {
      for (const key of ['image', 'start_image', 'end_image']) {
        if (snap[key]) pickerSetImage(key, snap[key], { snapAspect: false });
      }
    }
    if (snap.audio && typeof i2vAudioSet === 'function') {
      i2vAudioSet(snap.audio);
      _draftDropIfMissing(snap.audio,
        () => (document.getElementById('audio') || {}).value === snap.audio,
        () => i2vAudioSet(''), 'audio');
    }
    if (snap.video_path) {
      setVal('video_path', snap.video_path);
      setVal('extendSrcSelect', snap.video_path);
      _draftDropIfMissing(snap.video_path,
        () => (document.getElementById('video_path') || {}).value === snap.video_path,
        () => { const v = document.getElementById('video_path'); if (v) v.value = '';
                const sel = document.getElementById('extendSrcSelect'); if (sel) sel.value = '';
                if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} } },
        T('queue.clip_to_extend', 'clip to extend'));
    }
    if (Array.isArray(snap.loras) && snap.loras.length && typeof _restoreLoraPicker === 'function') {
      _restoreLoraPicker(snap.loras);
    }
    if (typeof syncAvoidRowFromValue === 'function') { try { syncAvoidRowFromValue(); } catch (e) {} }
    if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
    if (typeof updateCustomizeSummary === 'function') { try { updateCustomizeSummary(); } catch (e) {} }
    if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
    // It is about the Video tab: over the Images tab it lies on the controls of a stage.
    if (document.body.dataset.workflow !== 'studio') phosToast(T('queue.restored_your_draft_prompt_and', 'Restored your draft prompt and settings from last time.'), { kind: 'success', duration: 5000 });
  } catch (e) { /* a half-applied restore is still better than a thrown boot */ }
}
function clearDraftForm() {
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('prompt', ''); setVal('negative_prompt', ''); setVal('seed', '-1');
  if (typeof syncAvoidRowFromValue === 'function') { try { syncAvoidRowFromValue(); } catch (e) {} }
  if (typeof _syncSeedLockChip === 'function') { try { _syncSeedLockChip(); } catch (e) {} }
  if (typeof updateDerived === 'function') { try { updateDerived(); } catch (e) {} }
  try { localStorage.removeItem(DRAFT_LS_KEY); } catch (e) {}
  phosToast(T('queue.form_cleared', 'Form cleared.'), {});
}
function draftAutosaveInstall() {
  const form = document.getElementById('genForm');
  if (!form) return;
  if (typeof BOOT !== 'undefined' && BOOT.ltx?.picker_sizes) {
    const onControl = e => {
      if (e.target.id === 'width' || e.target.id === 'height') {
        delete document.getElementById('width').dataset.ltxPickerSize;
      }
      refreshLtxPickerSizes();
    };
    form.addEventListener('input', onControl);
    form.addEventListener('change', onControl);
    // Several pill controls and adapter buttons update hidden fields on click.
    form.addEventListener('click', () => queueMicrotask(refreshLtxPickerSizes));
  }
  form.addEventListener('input', _draftSaveDebounced);
  form.addEventListener('change', _draftSaveDebounced);
  // Catches mode/quality/LoRA changes made by clicking a pill rather than
  // typing — those don't fire on #genForm's own input/change, and hunting
  // down every pill's click handler to hook individually is exactly the
  // fragile coupling a plain interval avoids.
  setInterval(saveDraftNow, 4000);
  window.addEventListener('beforeunload', saveDraftNow);
}

// ---- published to the page --------------------------------------------------
// Inline handlers in the markup and the other files resolve these through
// the global scope; everything NOT listed here is private to this module.
Object.assign(globalThis, {
  openFailedJobInForm, engineRepairStart, h3RepairStart, modelRepairStart,
  bpToggleFold, bpSetFolded, bpDockSync,
  picturesActive, picturesSync, picturesTakeCharacter,
  refreshFaceFixPlan,
  speedupQuietRetry,
  notifyJobsDone, notifyOneJob, playDoneChime,
  h3FinishSetTier, h3FinishActive, setEngine, _syncEnginePromptTools,
  ltxFinishSetTier, ltxFinishActive, _syncFinishAffordance,
  ltxFinishTargets, ltxFinishTierKey, ltxFinishFieldsFromSidecar, ltxTierByKeyExact,
  currentEngine, _syncEngineForMode, openH3InstallCard, closeH3InstallCard,
  rememberLtxPickerSize, refreshLtxPickerSizes, enhancePrompt, enhanceLoraNote, applyAspect, applyQuality, updateDerived, updateDerivedForClampedMode, keyframePriceFor,
  _aspectDims, refreshPickerCropOverlays, refreshExtendClampNote, _setCropFocus, _cropFocusFromParams,
  pickerSetImage, pickerUploadFile, pickerWire, refreshUploadsStrip,
  refreshIngredientRecent, ingredientPickerWire, fmtMin, snippet,
  escapeHtml, api, _setOfflineBanner, startDeepVerify,
  applyFirstRunCard, dismissFirstRunCard, hideFirstRunCardByUser, closeFirstClipReady, useFirstRunPrompt, armFirstRunPrefillTag, scrollToShotSetup,
  friendlyJobError, poll, applyPackIncompleteGate, setRecentFilter,
  avoidIsIgnored, updateAvoidIgnoredState,
  dismissIntegrityBanner, _integritySignature,
  retryJob, renderCarousel, findOutputByPath, stageMayAutoSelectOutput,
  setStageAspect, clearStageAspect, fitStagePlayer, initStagePlayerFit,
  selectOutput, openExpandLightbox, closeExpandLightbox, phosToast,
  lbStep, lbStepIndex, lbCountLabel, lbSwipeDir, lbTogglePlayAll, lbSetPlaying, lbSetImageSec, lbPlayAll,
  lbToggleFullscreen,
  audioUseTargets, audioUseApply, useAudioAsSoundtrack, openAudioUseMenu, closeAudioUseMenu,
  animateActive, editPhotoActive, hide, unhide, openOutputsFolder, hideActive, deleteActive, restoreDeleted,
  useAsExtendSource, useAsAddSoundSource, addSoundOffer, addSoundFromCard, syncPlayerSoundOffer, useAsUpscaleSource, useAsUpscaleSourcePath, setUpscalePreset,
  faceFixClip, faceFixActive, isUpscaledPath, h3FaceClip, h3FaceActive, loadParams, _flashActionDone, closeOutputInfoModal,
  queueSharpExport, sharpExportActive, queueVerticalExport, verticalExportActive, verticalHintDismiss, useLastFramePath, useLastFrameActive,
  revealClipInFinder, revealActive, shareClip, shareActive, openClipInEditor, openActiveInEditor, kebabToggle,
  reorderQueuedJob, editQueuedJob, cancelEditingQueuedJob, updateQueuedJob, fmtEtaCompact,
  plainAuthoringPrompt: _plainAuthoringPrompt,
  showEnhancePanel, acceptEnhance, undoEnhance, keepMineEnhance,
  h3WritePrompt, h3WriteSetup, h3WriteSeconds,
  h3RefsPromptMissing, h3RefsStarterLine, h3RefsUseStarter, h3RefsPromptUpdate,
  updateLangHint, promptLooksNonLatin,
  newTakeFromPath, newTakeActive, requestStop, requestClearQueue, toggleHiddenFilter,
  _syncSeedLockChip, clearSeedLock,
  clearDraftForm, draftAutosaveInstall, restoreDraftOnBoot, saveDraftNow,
  takeResumeFromPath, takeJoinPartialFromPath,
  togglePause, openBatch, closeBatch, queueBatch,
  setBatchMode, setBatchTakes, updateBatchSummary, batchPrompts, batchMainPrompt,
  // inline-handler targets: generated markup resolves these through the
  // global scope (the v4.9.0 regression, PR #69)
  _copyToClipboard, animateFromPhoto, deleteOutput, openOutputInfoModal,
  remakeInQuality, remakeQualityEngine, removeJob, repairModel,
  // VA-20: the mux audio slot's own "Remove" link.
  i2vAudioSet, i2vAudioRenderSlot,
  // "Continue the song" — the player button's inline onclick target.
  continueSongFromClip,
  // "Retake a moment" (VA-26) — the player button + modal's inline onclick targets.
  openRetakeModal, closeRetakeModal, submitRetake,
  // "Continue from here" (VA-38) — the player button's inline onclick target.
  windowsContinueFromPartial,
  revoiceOpen, revoiceClose, revoiceUpload, revoiceSubmit, revoiceSetAll, revoicePlay,
  revoiceEnter, revoiceLeave, revoiceHideSteps, revoiceUsePlayer, revoiceKeptText,
});

// ===== Studio presentation motion =====
// Presentation only. The existing status poll owns all job state and timing.
// No extra polling, speculative progress, or changes to generation controls.
let studioReducedMotion = null;
const studioAnimations = new Set();
function studioAnimate(el, frames, duration = 240) {
  if (!el || studioReducedMotion.matches || document.hidden) return;
  const a = el.animate(frames, { duration, easing: 'cubic-bezier(.4,0,.2,1)' });
  studioAnimations.add(a);
  a.finished.catch(() => {}).finally(() => studioAnimations.delete(a));
}
let studioJob = null, studioCompletion = null, studioLastPercent = null;
function studioPercent(value, visible) {
  const el = document.getElementById('studioProgressValue');
  if (!el) return;
  el.hidden = !visible;
  if (!visible) { studioLastPercent = null; return; }
  const n = Math.round(value);
  if (n === studioLastPercent) return;
  const digits = el.firstElementChild;
  digits.textContent = `${n}%`;
  // A fixed-width counter slides to each reported value. It never counts
  // beyond server progress, and accessibility gets the exact value at once.
  if (studioLastPercent !== null) studioAnimate(digits, [
    { opacity: .3, transform: 'translateY(35%)' }, { opacity: 1, transform: 'translateY(0)' }
  ], 320);
  studioLastPercent = n;
}
function studioProgress(status) {
  const card = document.getElementById('nowCard');
  const fill = document.getElementById('progressFill');
  if (!card || !fill) return;
  const bar = fill.parentElement;
  // --p rides with the scale so the CSS can pin the brand gradient to the
  // track (the fill uncovers it rather than squashing it into its width).
  const setFill = (x) => { fill.style.transform = `scaleX(${x})`; fill.style.setProperty('--p', String(x)); };
  const current = status.running && status.current;
  if (current) {
    if (studioCompletion) { clearTimeout(studioCompletion); studioCompletion = null; }
    card.classList.remove('is-complete');
    const changed = studioJob !== current.id;
    studioJob = current.id;
    card.classList.add('is-rendering');
    const pct = Math.min(99, Math.max(0, parseFloat(fill.style.width) || 0));
    // Do not animate backwards across two unrelated jobs.
    if (changed) { fill.style.transition = 'none'; studioLastPercent = null; }
    setFill(pct / 100);
    if (changed) requestAnimationFrame(() => { fill.style.transition = ''; });
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    studioPercent(pct, true);
    return;
  }
  card.classList.remove('is-rendering');
  const completed = studioJob && (status.history || []).find(j => j.id === studioJob && j.status === 'done');
  studioJob = null;
  if (completed) {
    card.classList.add('is-complete');
    setFill(1);
    bar.setAttribute('aria-valuenow', '100');
    studioPercent(100, true);
    studioCompletion = setTimeout(() => {
      card.classList.remove('is-complete'); setFill(0);
      bar.setAttribute('aria-valuenow', '0'); studioPercent(0, false); studioCompletion = null;
    }, studioReducedMotion.matches ? 300 : 1100);
  } else if (!studioCompletion) {
    setFill(0); bar.setAttribute('aria-valuenow', '0'); studioPercent(0, false);
  }
}


function studioMotionInit() {
  if (studioReducedMotion) return;
  studioReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  studioReducedMotion.addEventListener('change', () => {
    if (studioReducedMotion.matches) studioAnimations.forEach(a => a.cancel());
  });
  // Workflow changes reveal only the active working surface. The existing
  // workflowSwitch function continues to own visibility, focus and persistence.
  let studioWorkflow = document.body.dataset.workflow;
  new MutationObserver(() => {
    const next = document.body.dataset.workflow;
    if (next === studioWorkflow) return;
    studioWorkflow = next;
    const ids = {manual:'genForm',studio:'studioSection',audio:'audioSectionTab',storyboard:'sbSectionTab',editor:'edSectionTab',oneshot:'oneshotSectionTab',train:'trainSection'};
    studioAnimate(document.getElementById(ids[next]), [
      {opacity:.45,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}
    ]);
  }).observe(document.body,{attributes:true,attributeFilter:['data-workflow']});

  // queue.js replaces rows when its signature changes. Compare stable job ids
  // so a poll never re-animates the entire queue. Reorders get one small settle.
  const studioQueue = document.getElementById('queueList');
  let studioRows = new Map();
  if (studioQueue) new MutationObserver(() => {
    const next = new Map();
    [...studioQueue.children].forEach((row,i) => {
      const id = row.dataset.jobId;
      if (!id) return;
      const state = `${i}:${row.textContent}`;
      if (studioRows.get(id) !== state) studioAnimate(row,[
        {opacity:.45,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}
      ]);
      next.set(id,state);
    });
    studioRows = next;
  }).observe(studioQueue,{childList:true});

  // Native fields keep native keyboard behaviour; feedback never moves the caret.
  document.addEventListener('focusin', event => {
    if (event.target.matches('input:not([type="hidden"]),textarea,select'))
      studioAnimate(event.target, [{opacity:.82},{opacity:1}], 180);
  });

}
Object.assign(globalThis, {studioMotionInit, studioProgress, viewerVideo, viewerBarMute});


// Post-render Pro speed-up line: the server attaches `pro_hint` to a finished Free job only when
// Pro has a measured ratio for that exact lane, shape, and Mac RAM class and Pro could actually
// run it here. Shown in ONE place at a time: under the matching clip on the stage (with the two
// comparison bars) when that clip is on stage, or in the tight Recent row (text only) when Recent
// is open; dropped immediately when another render takes over, the stage is empty, or Pro becomes
// active. `shown` fires only after the tab is visible and IntersectionObserver reports ratio >= 0.5
// continuously for 1 s.
const _proHintShown = new Set();
const _proHintDismissedLocal = new Set();
const _proHintTimers = new Map();
const _proHintRatios = new WeakMap();
let _proHintObserver = null;
let _proHintObservedEl = null;
let _proHintVisHooked = false;

function proHintFmtTime(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const s = Math.max(1, Math.round(n));
  if (s < 60) return s + ' s';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? (m + ' min') : (m + ' min ' + r + ' s');
}

function proHintFmtSaved(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const raw = Math.max(1, n);
  const wholeS = Math.max(1, Math.round(raw));
  let mins = 0;
  let remS = 0;
  if (wholeS < 60) {
    remS = wholeS;
  } else if (wholeS < 600) {
    const snapped = Math.round(raw / 30) * 30;
    mins = Math.floor(snapped / 60);
    remS = snapped % 60;
    if (mins >= 10) remS = 0;
  } else {
    mins = Math.max(10, Math.round(raw / 60));
  }
  if (mins === 0) {
    return TP('queue.pro_hint_saved_sec', remS, { one: '{count} second', other: '{count} seconds' });
  }
  if (remS) {
    return TP('queue.pro_hint_saved_min_half', mins, {
      one: '{count} minute 30 seconds',
      other: '{count} minutes 30 seconds',
    });
  }
  return TP('queue.pro_hint_saved_min', mins, { one: '{count} minute', other: '{count} minutes' });
}

function proHintRow(j, tag) {
  const h = j && j.status === 'done' && j.pro_hint;
  if (!h || !h.text) return '';
  const elTag = tag === 'div' ? 'div' : 'li';
  const isStage = elTag === 'div';
  const cls = isStage ? 'pro-hint-bar' : 'pro-hint-row';
  const id = escapeHtml(JSON.stringify(j.id));
  const lane = String(h.lane || '').trim();
  const utmContent = lane ? ('pro-hint-' + lane.replace(/_/g, '-')) : 'pro-hint';
  const door = lane ? ('pro_hint.' + lane) : 'pro_hint';
  // No plan here (owner, 31 Dec 2026): the pricing page opens on its own Yearly and Founding cards; ?plan=monthly would flip it.
  const href = typeof sitePricingUrl === 'function'
    ? sitePricingUrl({ kind: 'buy', campaign: 'get-pro', content: utmContent, door })
    : (typeof siteLink === 'function'
      ? siteLink('/pricing/#plans', 'get-pro', utmContent, null, door)
      : '/pricing/#plans');
  const laneAttr = lane ? ` data-pro-lane="${escapeHtml(lane)}"` : '';
  const freeSec = Number(h.free_sec != null ? h.free_sec : (j.elapsed_sec || 0));
  const proSec = Number(h.pro_sec || 0);
  const hasTimes = Number.isFinite(freeSec) && Number.isFinite(proSec) && freeSec > proSec && proSec > 0;
  const freeLbl = hasTimes ? proHintFmtTime(freeSec) : '';
  const proLbl = hasTimes ? proHintFmtTime(proSec) : '';
  const pct = hasTimes ? Math.max(6, Math.min(98, Math.round((proSec / freeSec) * 100))) : 0;
  const perkNote = (isStage && h.perk_note)
    ? `<div class="pro-hint-note">${escapeHtml(h.perk_note)}</div>`
    : '';
  let bodyHtml;
  if (isStage) {
    const raceHtml = hasTimes
      ? `<div class="pro-hint-race">`
        + `<span class="pro-hint-who">${escapeHtml(T('queue.pro_hint_free', 'Free'))}</span>`
        + `<span class="pro-hint-track"><span class="pro-hint-fill" style="width:100%"></span></span>`
        + `<span class="pro-hint-time">${escapeHtml(freeLbl)}</span>`
        + `<span class="pro-hint-who">Pro</span>`
        + `<span class="pro-hint-track"><span class="pro-hint-fill is-pro" style="width:${pct}%"></span></span>`
        + `<span class="pro-hint-time is-pro">${escapeHtml(T('queue.pro_hint_about', 'about {pro}', { pro: proLbl }))}</span>`
        + `</div>`
      : '';
    const subRow = (raceHtml || perkNote) ? `<div class="pro-hint-race-row">${raceHtml}${perkNote}</div>` : '';
    bodyHtml = `<div class="pro-hint-body"><div class="pro-hint-head">${escapeHtml(h.text)}</div>${subRow}</div>`;
  } else {
    const subHtml = hasTimes
      ? `<div class="pro-hint-sub">${escapeHtml(T('queue.pro_hint_row_sub', 'About {pro} on this Mac, instead of {free}.', { pro: proLbl, free: freeLbl }))}</div>`
      : '';
    bodyHtml = `<div class="pro-hint-body"><div class="pro-hint-head">${escapeHtml(h.text)}</div>${subHtml}</div>`;
  }
  return `<${elTag} class="${cls}" data-pro-hint="${escapeHtml(j.id)}"${laneAttr}><span class="pro-tag is-lead">Pro</span>${bodyHtml}`
    + `<a class="pro-hint-see" href="${escapeHtml(href)}" data-utm-campaign="get-pro" data-utm-content="${escapeHtml(utmContent)}" data-pro-where="pro_hint" data-pro-door="${escapeHtml(door)}"${laneAttr} target="_blank" rel="noopener" onclick='proHintSee(${id})'>${T('queue.see_pro', 'See Pro')}</a>`
    + `<button type="button" class="pro-hint-x" aria-label="${TA('queue.hide_this', 'Hide this')}" title="${TA('queue.hide_this', 'Hide this')}" onclick='proHintDismiss(${id})'>×</button></${elTag}>`;
}

function _proHintIsPro(s) {
  if (s && (s.pro_active === true || s.edition === 'pro')) return true;
  if (typeof proIsOn === 'function' && proIsOn()) return true;
  if (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset && document.documentElement.dataset.pro) return true;
  if (typeof phEdition === 'function' && phEdition() === 'pro') return true;
  return false;
}

function _proHintStageJobMatch(job) {
  const path = (typeof activePath === 'string') ? activePath : '';
  if (!job || !path) return false;
  const wrap = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('playerWrap') : null;
  if (wrap && wrap.classList) {
    if (wrap.classList.contains('empty') || wrap.classList.contains('live-stage')) return false;
  }
  if (typeof window !== 'undefined' && window._liveStageOwnsPlayer) return false;
  if (job.output_path && job.output_path === path) return true;
  const cands = job.params && Array.isArray(job.params.candidate_paths) ? job.params.candidate_paths : [];
  if (cands.includes(path)) return true;
  if (typeof findOutputByPath === 'function') {
    const o = findOutputByPath(path);
    if (o && o.job_id && o.job_id === job.id) return true;
  }
  return false;
}

function _proHintRecentOpen() {
  if (typeof document === 'undefined' || !document.getElementById) return false;
  if (document.body && document.body.classList && document.body.classList.contains('bp-folded')) return false;
  const tab = document.getElementById('tab-recent');
  return !!(tab && tab.classList && tab.classList.contains('show'));
}

function proHintResolveTarget(s) {
  if (!s || _proHintIsPro(s)) return { place: 'none', job: null };
  const hist = Array.isArray(s.history) ? s.history : [];
  const latest = hist[0];
  const showingFail = !!(latest && (latest.status === 'failed' || latest.status === 'cancelled') && !(s.running && s.current));
  if (showingFail) return { place: 'none', job: null };
  // Only the newest finished job may show a hint: a later render drops any older hint.
  const latestDone = hist.find(j => j && j.status === 'done');
  if (!latestDone || !latestDone.pro_hint || !latestDone.pro_hint.text || _proHintDismissedLocal.has(latestDone.id)) {
    return { place: 'none', job: null };
  }
  if (_proHintRecentOpen()) {
    const hl = document.getElementById('historyList');
    if (hl && hl.querySelector && hl.querySelector(`li[data-job-id="${CSS.escape ? CSS.escape(latestDone.id) : latestDone.id}"]`)) {
      return { place: 'queue', job: latestDone };
    }
  }
  if (_proHintStageJobMatch(latestDone)) {
    return { place: 'stage', job: latestDone };
  }
  return { place: 'none', job: null };
}

function _proHintClearQueueRows() {
  const hl = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('historyList') : null;
  if (hl && hl.querySelectorAll) {
    hl.querySelectorAll('li.pro-hint-row[data-pro-hint]').forEach(el => el.remove());
  }
}

function proHintSyncNow(s) {
  if (s) window._lastProHintStatus = s;
  const st = s || window._lastProHintStatus || null;
  const slot = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('nowProHint') : null;
  const pane = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('bottomPane') : null;
  const target = proHintResolveTarget(st);
  const hit = target.job;
  const sig = hit
    ? (target.place + '|' + hit.id + '|' + (hit.pro_hint.lane || '') + '|' + (hit.pro_hint.pro_sec || '') + '|' + hit.pro_hint.text)
    : 'none';

  // Ensure queue row is never duplicated when stage owns it, and stage is cleared when queue owns it.
  if (sig !== window._lastNowProHintSig || (target.place === 'queue' && hit && document.querySelectorAll && !document.querySelectorAll('#historyList li.pro-hint-row[data-pro-hint]').length)) {
    window._lastNowProHintSig = sig;
    if (target.place === 'stage' && hit && slot) {
      _proHintClearQueueRows();
      slot.innerHTML = proHintRow(hit, 'div');
      slot.hidden = false;
    } else if (target.place === 'queue' && hit) {
      if (slot) { slot.innerHTML = ''; slot.hidden = true; }
      _proHintClearQueueRows();
      const hl = document.getElementById('historyList');
      const anchor = hl && hl.querySelector && hl.querySelector(`li[data-job-id="${CSS.escape ? CSS.escape(hit.id) : hit.id}"]`);
      if (anchor && typeof anchor.insertAdjacentHTML === 'function') {
        anchor.insertAdjacentHTML('afterend', proHintRow(hit, 'li'));
      }
    } else {
      _proHintClearQueueRows();
      if (slot) { slot.innerHTML = ''; slot.hidden = true; }
    }
  }
  if (pane && slot) pane.classList.toggle('has-pro-hint', !slot.hidden);
  proHintCheckVisible();
}

function _proHintIsFullscreen() {
  if (typeof document === 'undefined') return false;
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

function _proHintSyncFullscreen() {
  if (typeof document === 'undefined' || !document.querySelector) return;
  const surface = document.querySelector('.stage-pane > .player-surface');
  if (surface && surface.classList) {
    surface.classList.toggle('is-pro-hint-fs', _proHintIsFullscreen());
  }
}

function _proHintIsTabVisible() {
  if (typeof document === 'undefined') return false;
  if (document.visibilityState !== undefined) return document.visibilityState === 'visible';
  return true;
}

function _proHintElVisible(el) {
  if (!el || el.hidden) return false;
  if (el.isConnected === false) return false;
  if (_proHintIsFullscreen()) return false;
  if (el.closest && el.closest('[hidden]')) return false;
  const tab = el.closest && el.closest('.tab-content');
  if (tab) {
    if (!tab.classList.contains('show')) return false;
    if (document.body && document.body.classList.contains('bp-folded')) return false;
  }
  const slot = el.closest && el.closest('.pro-hint-slot');
  if (slot && typeof getComputedStyle === 'function') {
    const op = parseFloat(getComputedStyle(slot).opacity);
    if (Number.isFinite(op) && op <= 0.01) return false;
  }
  if (typeof el.getClientRects === 'function') {
    const rects = el.getClientRects();
    if (!rects || rects.length === 0) return false;
  }
  return true;
}

function _proHintCancelDwell(jobId) {
  if (jobId) {
    const tid = _proHintTimers.get(jobId);
    if (tid) { clearTimeout(tid); _proHintTimers.delete(jobId); }
    return;
  }
  _proHintTimers.forEach(tid => clearTimeout(tid));
  _proHintTimers.clear();
}

function _proHintStartDwell(el, jobId) {
  if (!el || !jobId || _proHintShown.has(jobId) || _proHintTimers.has(jobId)) return;
  if (!_proHintIsTabVisible() || !_proHintElVisible(el)) return;
  const tid = setTimeout(() => {
    _proHintTimers.delete(jobId);
    if (_proHintShown.has(jobId)) return;
    if (!_proHintIsTabVisible() || !_proHintElVisible(el)) return;
    const ratio = _proHintRatios.has(el) ? _proHintRatios.get(el) : 0;
    if (ratio < 0.5) return;
    _proHintShown.add(jobId);
    proHintPost(jobId, 'shown');
  }, 1000);
  _proHintTimers.set(jobId, tid);
}

function _proHintEnsureVisibilityListener() {
  if (_proHintVisHooked || typeof document === 'undefined' || !document.addEventListener) return;
  _proHintVisHooked = true;
  const recheck = () => {
    _proHintSyncFullscreen();
    if (!_proHintIsTabVisible() || _proHintIsFullscreen()) {
      _proHintCancelDwell();
    } else if (_proHintObservedEl) {
      const jobId = _proHintObservedEl.dataset && _proHintObservedEl.dataset.proHint;
      const ratio = _proHintRatios.has(_proHintObservedEl) ? _proHintRatios.get(_proHintObservedEl) : 0;
      if (jobId && ratio >= 0.5 && _proHintElVisible(_proHintObservedEl)) {
        _proHintStartDwell(_proHintObservedEl, jobId);
      }
    }
  };
  document.addEventListener('visibilitychange', recheck);
  document.addEventListener('fullscreenchange', recheck);
  document.addEventListener('webkitfullscreenchange', recheck);
  const surface = document.querySelector && document.querySelector('.stage-pane > .player-surface');
  if (surface && surface.addEventListener) {
    surface.addEventListener('mouseover', ev => {
      const t = ev && ev.target;
      if (t && (t.tagName === 'VIDEO' || t.tagName === 'IMG') && t.closest && t.closest('#playerWrap')) {
        surface.classList.add('is-pro-hint-hover');
      }
    });
    surface.addEventListener('mouseleave', () => {
      surface.classList.remove('is-pro-hint-hover');
      if (_proHintObservedEl) proHintCheckVisible();
    });
  }
}

function _proHintEnsureObserver() {
  if (_proHintObserver || typeof IntersectionObserver !== 'function') return _proHintObserver;
  _proHintObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      const el = entry.target;
      const jobId = el && el.dataset && el.dataset.proHint;
      const ratio = entry.isIntersecting ? Number(entry.intersectionRatio || 0) : 0;
      _proHintRatios.set(el, ratio);
      if (jobId && ratio >= 0.5 && _proHintIsTabVisible() && _proHintElVisible(el)) {
        _proHintStartDwell(el, jobId);
      } else if (jobId) {
        _proHintCancelDwell(jobId);
      }
    });
  }, { threshold: [0, 0.5, 1] });
  return _proHintObserver;
}

function proHintCheckVisible() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  _proHintEnsureVisibilityListener();
  const els = Array.from(document.querySelectorAll('[data-pro-hint]'));
  const el = els.length ? els[0] : null;
  if (_proHintObservedEl && _proHintObservedEl !== el) {
    const oldId = _proHintObservedEl.dataset && _proHintObservedEl.dataset.proHint;
    if (oldId) _proHintCancelDwell(oldId);
    if (_proHintObserver && typeof _proHintObserver.unobserve === 'function') {
      try { _proHintObserver.unobserve(_proHintObservedEl); } catch (_) {}
    }
    _proHintObservedEl = null;
  }
  if (!el) {
    _proHintCancelDwell();
    return;
  }
  const jobId = el.dataset && el.dataset.proHint;
  if (!jobId || _proHintShown.has(jobId)) return;
  const obs = _proHintEnsureObserver();
  if (obs) {
    if (_proHintObservedEl !== el) {
      _proHintObservedEl = el;
      obs.observe(el);
    }
    const prevRatio = _proHintRatios.has(el) ? _proHintRatios.get(el) : 0;
    if (prevRatio >= 0.5 && _proHintIsTabVisible() && _proHintElVisible(el)) {
      _proHintStartDwell(el, jobId);
    }
    return;
  }
  // Fallback when IntersectionObserver is unavailable (compute viewport overlap ratio).
  if (typeof el.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 0;
    const vw = window.innerWidth || 0;
    const visH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    const visW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
    const area = (r.width || 0) * (r.height || 0);
    const ratio = area > 0 ? ((visH * visW) / area) : 0;
    _proHintRatios.set(el, ratio);
    _proHintObservedEl = el;
    if (ratio >= 0.5 && _proHintIsTabVisible() && _proHintElVisible(el)) {
      _proHintStartDwell(el, jobId);
    } else {
      _proHintCancelDwell(jobId);
    }
  }
}

function proHintPost(job, action) {
  try {
    fetch('/pro-hint', {method: 'POST', body: new URLSearchParams({job, action}), keepalive: true}).catch(() => {});
  } catch (_) {}
}
function proHintSee(job) { proHintPost(job, 'opened'); }
function proHintDismiss(job) {
  _proHintDismissedLocal.add(job);
  _proHintCancelDwell(job);
  proHintPost(job, 'dismissed');
  document.querySelectorAll('[data-pro-hint]').forEach(el => { if (el.dataset.proHint === job) el.remove(); });
  const slot = document.getElementById('nowProHint');
  if (slot && !slot.children.length) {
    slot.hidden = true;
    const pane = document.getElementById('bottomPane');
    if (pane) pane.classList.remove('has-pro-hint');
  }
  _proHintObservedEl = null;
  window._lastNowProHintSig = '';
}

// A picture job on the starter model that is not on this Mac: say so, with
// the size on the button. One click starts it in Manage models' own queue.
function _imageModelOfferDownloadModal(bodyText, body, retry) {
  if (typeof _phModalShow !== 'function') return false;
  // Any other picture model: nothing is fetched until the person says yes with the
  // size in front of them; then the same picture is sent again and the render
  // downloads the model first.
  if (body && body.consent) {
    if (typeof retry !== 'function') return false;
    const name = body.name || T('queue.this_picture_model', 'This picture model');
    return _phModalShow({
      kicker: T('queue.needs_a_download', 'Needs a download'),
      title: T('queue.picture_model_not_here_title', '{name} is not on this Mac yet', {name}),
      body: body.size
        ? T('queue.picture_model_consent_body', '{name} needs a {size} download first. The picture is made as soon as it finishes. Your other models stay as they are.', {name, size: body.size})
        : T('queue.picture_model_consent_body_nosize', '{name} needs a large download first. The picture is made as soon as it finishes. Your other models stay as they are.', {name}),
      primaryLabel: body.size
        ? T('queue.download_size_and_make', 'Download ({size}) and make it', {size: body.size})
        : T('queue.download_and_make', 'Download and make it'),
      onPrimary: () => retry(),
      secondaryLabel: T('queue.not_now', 'Not now'),
    });
  }
  const downloading = !!(body && body.downloading);
  return _phModalShow({
    kicker: T('queue.needs_a_download', 'Needs a download'),
    title: T('queue.picture_model_not_downloaded_title', 'Quick pictures is not downloaded yet'),
    body: bodyText,
    primaryLabel: downloading ? T('queue.open_models', 'Open Models')
      : T('queue.download_size', 'Download ({size})', {size: (body && body.size) || ''}),
    onPrimary: downloading ? () => openModelsModal() : async () => {
      try {
        const r = await fetch('/models/choices', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
                                                   body: 'selected=' + encodeURIComponent((body && body.model) || 'flux2') + '&center=1'});
        const d = await r.json().catch(() => ({}));
        if (!r.ok && typeof licenceHandle === 'function' && r.status === 451) { openModelsModal(); return; }
        if (!r.ok) { openModelsModal(); return; }
        phosToast(T('queue.picture_model_downloading', 'Downloading Quick pictures. Generate again when it finishes.'));
        if (typeof initModelChoiceChip === 'function') initModelChoiceChip();
      } catch (_) { openModelsModal(); }
    },
    secondaryLabel: T('queue.not_now', 'Not now'),
  });
}
// Hailuo H3 small pack: a clip with a picture, or a MiniMax-H3-Image edit (body.kind
// 'picture'), needs the full H3 text encoder (the size is the server's, from the size
// manifest). One click fetches only that file.
function _h3TextEncoderOfferModal(bodyText, body) {
  if (typeof _phModalShow !== 'function') return false;
  const downloading = !!(body && body.downloading);
  const size = (body && body.size) || '';
  return _phModalShow({
    kicker: T('queue.needs_a_download', 'Needs a download'),
    title: (body && body.kind === 'picture')
      ? T('queue.h3_text_encoder_title_picture', 'This edit needs the Hailuo H3 text encoder')
      : T('queue.h3_text_encoder_title', 'This clip needs the Hailuo H3 text encoder'),
    body: bodyText,
    primaryLabel: downloading ? T('queue.not_now', 'Not now')
      : T('queue.h3_text_encoder_download', 'Download it ({size})', {size}),
    onPrimary: downloading ? () => {} : async () => {
      try {
        // A 451 (the H3 licence not accepted yet) is answered by the licence gate around fetch.
        const r = await fetch('/h3/text-encoder', {method: 'POST'});
        const j = await r.json().catch(() => ({}));
        if (r.status === 451) return;
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        phosToast(j.already_installed
          ? T('queue.h3_text_encoder_ready', 'The Hailuo H3 text encoder is ready. Generate again.')
          : T('queue.h3_text_encoder_downloading', 'Downloading the Hailuo H3 text encoder ({size}). Generate again when it finishes.', {size}));
      } catch (err) { phosToast((err && err.message) || String(err), {kind: 'danger'}); }
    },
    secondaryLabel: downloading ? '' : T('queue.not_now', 'Not now'),
  });
}
function _videoModelOfferDownloadModal(bodyText, opts) {
  if (opts && opts.body && opts.body.what === 'image_model') return _imageModelOfferDownloadModal(bodyText, opts.body);
  if (typeof _phModalShow !== 'function') return false;
  const downloading = !!(opts && opts.downloading);
  const canStart = !downloading && typeof downloadFirstVideo === 'function';
  return _phModalShow({
    kicker: T('queue.needs_a_download', 'Needs a download'),
    title: T('queue.video_model_not_downloaded_title', 'Video model is not downloaded yet'),
    body: bodyText,
    primaryLabel: canStart
      ? T('queue.download_video_model', 'Download the video model')
      : T('queue.open_models', 'Open Models'),
    onPrimary: canStart
      ? () => downloadFirstVideo()
      : () => { if (typeof openModelsModal === 'function') openModelsModal(); },
    secondaryLabel: T('queue.not_now', 'Not now'),
  });
}

Object.assign(globalThis, {proHintSee, proHintDismiss, proHintCheckVisible, proHintSyncNow, proHintFmtTime, proHintFmtSaved});
Object.assign(globalThis, {h3AppInstallStart, h3AppInstallStop, h3AppInstallRender, _h3SizeGb});
Object.assign(globalThis, {h3RefsResponseError, _h3RefsUpdate, _h3RefsRestore, h3RefsGet, h3RefsChanged, _h3RefsEtaMin,
  _h3RefsFocusGet, _h3RefsOfferDownloadModal, h3RefsSubmitBlock,
  _videoModelOfferDownloadModal, _imageModelOfferDownloadModal, _h3TextEncoderOfferModal});


// ===== Re-voice (Pro) =====
// A mode in the left column (owner, 20 Nov 2026: no pop-up, and the button says Re-voice, not
// Generate). setMode('revoice') shows #revoiceSection in place of #genForm and calls revoiceEnter().
// The clip in the player comes in by itself; its lines are found in the queue; every line starts
// unchanged; the footer button reads "Re-voice N lines". The job runs in the queue and the copy lands
// in Outputs as "<name> (re-voiced)".
const REVOICE = { session: '', path: '', name: '', epoch: 0, phrases: [], pending: '', stopAt: null, finding: false };
const REVOICE_AUDIO = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aif|aiff)$/i;
const REVOICE_MEDIA = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aif|aiff|mp4|mov|m4v|webm|mkv)$/i;
const REVOICE_MAX_UPLOAD = 64 * 1024 * 1024;   // /upload's own limit
const REVOICE_MIXED = '__mixed';
const revoiceEl = id => document.getElementById(id);
function revoiceDisplayName(path) {
  return String(path || '').split('/').pop().replace(/^\d{13}_/, '').replace(/\.[^.]+$/, '');
}
function revoiceStatus(text, busy = false) {
  const box = revoiceEl('revoiceStatus');
  box.hidden = !text;
  box.classList.toggle('is-busy', !!busy);
  revoiceEl('revoiceMessage').textContent = text || '';
}
function revoiceMedia() {
  return revoiceEl('revoicePreview').hidden ? revoiceEl('revoiceAudio') : revoiceEl('revoicePreview');
}
// The clip in the player, when it is something with sound (a video or an audio file).
function revoicePlayerClip() {
  const path = (typeof activePath === 'string') ? activePath : '';
  return path && REVOICE_MEDIA.test(path) ? path : '';
}
function revoiceIsOn() { return !!document.documentElement.dataset.pro; }
// Every entry point (the player's More menu, a card's Re-voice, an audio card's Use…, Voices) lands
// here: switch to the Re-voice mode with that clip loaded. Free sees what Pro adds instead.
function revoiceOpen(path = '') {
  if (!revoiceIsOn()) { openProModal(null, 'feature_gate', null, 'chip.revoice'); return; }
  if (lbIsOpen()) closeExpandLightbox();
  if (typeof voicesClose === 'function' && !revoiceEl('voicesModal')?.hidden) voicesClose();
  REVOICE.pending = path || '';
  if (document.body.dataset.workflow && document.body.dataset.workflow !== 'manual'
      && typeof workflowSwitch === 'function') workflowSwitch('manual');
  setMode('revoice');
}
// Kept for old callers: there is no dialog to close any more.
function revoiceClose() { revoiceLeave(); }
function revoiceLeave() {
  ['revoicePreview', 'revoiceAudio'].forEach(id => { try { revoiceEl(id)?.pause(); } catch (_) {} });
}
function revoiceHideSteps() {
  try { localStorage.setItem('phos_revoice_steps_hidden', '1'); } catch (_) {}
  revoiceEl('revoiceSteps').hidden = true;
  revoiceEl('revoiceIntro').classList.add('is-short');
}
function revoiceEnter() {
  let hidden = false;
  try { hidden = localStorage.getItem('phos_revoice_steps_hidden') === '1'; } catch (_) {}
  revoiceEl('revoiceSteps').hidden = hidden;
  revoiceEl('revoiceIntro').classList.toggle('is-short', hidden);
  const path = REVOICE.pending || (REVOICE.path ? '' : revoicePlayerClip());
  REVOICE.pending = '';
  if (path && path !== REVOICE.path) {
    document.querySelectorAll('video, audio').forEach(media => { try { media.pause(); } catch (_) {} });
    revoiceUseSource(path);
  } else if (!REVOICE.path) {
    revoiceEl('revoiceDrop').hidden = false;
    revoiceEl('revoiceSource').hidden = true;
  }
  revoiceUsePlayerOffer();
  revoiceSelectionChanged();
}
// After choosing another file, the clip in the player stays one click away.
function revoiceUsePlayerOffer() {
  const button = revoiceEl('revoiceUsePlayer');
  const clip = revoicePlayerClip();
  button.hidden = !clip || clip === REVOICE.path;
  if (!button.hidden) button.textContent = T('revoice.use_player', 'Use the clip in the player: {name}', {name: revoiceDisplayName(clip)});
}
function revoiceUsePlayer() {
  const clip = revoicePlayerClip();
  if (clip) revoiceUseSource(clip);
}
function revoiceReset() {
  REVOICE.session = ''; REVOICE.phrases = [];
  revoiceEl('revoicePhrases').replaceChildren();
  revoiceEl('revoiceLines').hidden = true;
  revoiceEl('revoiceNoVoices').hidden = true;
  revoiceSelectionChanged();
}
function revoiceShowSource(path) {
  const audio = REVOICE_AUDIO.test(path);
  const url = '/file?path=' + encodeURIComponent(path);
  const video = revoiceEl('revoicePreview'), sound = revoiceEl('revoiceAudio');
  video.hidden = audio; sound.hidden = !audio;
  (audio ? video : sound).removeAttribute('src');
  (audio ? sound : video).src = url;
  revoiceEl('revoiceSourceName').textContent = REVOICE.name;
  revoiceEl('revoiceSource').hidden = false;
  revoiceEl('revoiceDrop').hidden = true;
}
async function revoiceUpload(file) {
  if (!file) return;
  if (!/^(audio|video)\//.test(file.type || '') && !REVOICE_AUDIO.test(file.name) && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name)) {
    revoiceStatus(T('revoice.not_media', 'Choose a video or audio file.')); return;
  }
  if (file.size > REVOICE_MAX_UPLOAD) {
    revoiceStatus(T('revoice.too_big', 'This file is bigger than 64 MB. Export a shorter or smaller copy and try again.')); return;
  }
  const epoch = ++REVOICE.epoch;
  revoiceReset();
  revoiceStatus(T('revoice.uploading', 'Adding the file…'), true);
  try {
    const body = new FormData(); body.set('audio', file);
    const response = await fetch('/upload', {method: 'POST', body});
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || T('revoice.upload_failed', 'Could not add this file.'));
    if (epoch === REVOICE.epoch) await revoiceUseSource(data.path, file.name);
  } catch (e) { if (epoch === REVOICE.epoch) revoiceStatus(e.message); }
}
async function revoiceUseSource(path, name) {
  REVOICE.path = path;
  REVOICE.name = revoiceDisplayName(name || path);
  if (typeof clipPickMarkAll === 'function') clipPickMarkAll();
  revoiceShowSource(path);
  revoiceUsePlayerOffer();
  await revoiceFind();
}
// Find who says what. Runs in the queue (it uses the GPU); a clip whose lines were already found
// comes straight back.
async function revoiceFind() {
  const epoch = ++REVOICE.epoch;
  revoiceReset();
  REVOICE.finding = true; revoiceSelectionChanged();
  revoiceStatus(T('revoice.finding', 'Finding who says what…'), true);
  try {
    const response = await fetch('/voices/revoice', {method: 'POST', body: new URLSearchParams({path: REVOICE.path})});
    const data = await response.json();
    if (data.pro_required) { openProModal(null, 'feature_gate', null, 'refusal.revoice'); return; }
    if (!response.ok || data.error) throw new Error(data.error);
    while (epoch === REVOICE.epoch) {
      const statusResponse = await fetch('/voices/revoice/status?id=' + encodeURIComponent(data.queued_id));
      const status = await statusResponse.json();
      if (epoch !== REVOICE.epoch) return;
      if (!statusResponse.ok || status.error || ['failed', 'error', 'cancelled', 'stopped'].includes(status.status)) {
        throw new Error(status.error || T('revoice.find_stopped_mode', 'Finding the lines stopped. Choose the clip again to try once more.'));
      }
      if (status.phrases) {
        REVOICE.session = status.session;
        await revoiceDraw(status.phrases, epoch);
        return;
      }
      if (status.status === 'queued' && status.ahead > 0) {
        revoiceStatus(TP('revoice.waiting_ahead_mode', status.ahead, {
          one: 'Waiting for {count} job in the queue to finish first. Your clip keeps its place.',
          other: 'Waiting for {count} jobs in the queue to finish first. Your clip keeps its place.'}), true);
      } else {
        revoiceStatus(T('revoice.finding', 'Finding who says what…'), true);
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (e) {
    if (epoch === REVOICE.epoch) revoiceStatus(e.message);
  } finally {
    if (epoch === REVOICE.epoch) { REVOICE.finding = false; revoiceSelectionChanged(); }
  }
}
function revoiceClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}
function revoiceVoiceOptions(select, choices, keepLabel) {
  select.add(new window.Option(keepLabel, ''));
  for (const v of choices) {
    const option = new window.Option(v.label, v.id);
    option.disabled = !v.ready;
    select.add(option);
  }
}
// Lines in the order people hear them, grouped by speaker when the line-finder names speakers.
function revoiceGroups(phrases) {
  const speakers = [...new Set(phrases.map(p => String(p.speaker || '').trim()).filter(Boolean))];
  if (speakers.length < 2) return [{speaker: '', rows: phrases.map((p, i) => i)}];
  const groups = speakers.map(speaker => ({speaker, rows: []}));
  const loose = {speaker: '', rows: []};
  phrases.forEach((p, i) => {
    const g = groups.find(x => x.speaker === String(p.speaker || '').trim());
    (g || loose).rows.push(i);
  });
  return loose.rows.length ? [...groups, loose] : groups;
}
async function revoiceDraw(phrases, epoch) {
  await voicesRefresh().catch(() => {});
  if (epoch !== REVOICE.epoch) return;
  const choices = voicesPickList();
  const ready = choices.filter(v => v.ready);
  REVOICE.phrases = phrases;
  const root = revoiceEl('revoicePhrases'); root.replaceChildren();
  const all = revoiceEl('revoiceAll'); all.replaceChildren();
  revoiceVoiceOptions(all, choices, T('revoice.keep_all', 'Keep the original voices'));
  const mixed = new window.Option(T('revoice.mixed', 'Mixed'), REVOICE_MIXED);
  mixed.disabled = true; mixed.hidden = true;
  all.add(mixed);
  for (const group of revoiceGroups(phrases)) {
    if (group.speaker) {
      const head = document.createElement('div'); head.className = 'revoice-speaker';
      head.textContent = group.speaker;
      root.append(head);
    }
    for (const index of group.rows) {
      const phrase = phrases[index];
      const row = document.createElement('div'); row.className = 'revoice-phrase';
      row.dataset.index = String(index);
      const play = document.createElement('button');
      play.type = 'button'; play.className = 'ghost-btn small revoice-play';
      play.title = T('revoice.play_line', 'Play this line');
      play.setAttribute('aria-label', play.title);
      play.innerHTML = '<svg class="ph" aria-hidden="true"><use href="#ph-play-fill"/></svg>';
      play.onclick = () => revoicePlay(index);
      const time = document.createElement('span'); time.className = 'revoice-time';
      time.textContent = revoiceClock(phrase.start);
      const text = document.createElement('span'); text.className = 'revoice-text';
      text.textContent = `“${String(phrase.text || '').trim()}”`;
      const select = document.createElement('select');
      select.dataset.index = String(index);
      select.setAttribute('aria-label', T('revoice.voice_for_line', 'Voice for line {n}', {n: index + 1}));
      revoiceVoiceOptions(select, choices, T('revoice.keep', 'Keep the original voice'));
      select.disabled = !ready.length;
      select.onchange = () => revoiceSelectionChanged();
      row.append(play, time, text, select); root.append(row);
    }
  }
  all.disabled = !ready.length;
  revoiceEl('revoiceLines').hidden = false;
  revoiceEl('revoiceNoVoices').hidden = ready.length > 0;
  const training = choices.some(v => !v.ready);
  revoiceStatus(!ready.length ? '' : training
    ? T('revoice.choose_training', 'Pick a voice for the lines you want to change. Voices still training can be picked once they are ready.')
    : T('revoice.choose', 'Pick a voice for the lines you want to change. Press play to hear who says each line.'));
  revoiceSelectionChanged();
}
function revoicePlay(index) {
  const phrase = REVOICE.phrases[index]; const media = revoiceMedia();
  if (!phrase || !media) return;
  media.currentTime = Math.max(0, phrase.start - 0.1);
  REVOICE.stopAt = phrase.end + 0.15;
  media.ontimeupdate = () => { if (REVOICE.stopAt != null && media.currentTime >= REVOICE.stopAt) { media.pause(); REVOICE.stopAt = null; } };
  media.play().catch(() => {});
}
function revoiceSelects() {
  // In line order, whatever order the rows are drawn in.
  return Array.from(document.querySelectorAll('#revoicePhrases select'))
    .sort((a, b) => Number(a.dataset?.index || 0) - Number(b.dataset?.index || 0));
}
function revoiceSetAll(value) {
  if (value === REVOICE_MIXED) return;
  revoiceSelects().forEach(el => { el.value = value; });
  revoiceSelectionChanged();
}
// A voice already given to a line is offered first on the other lines of the same speaker (of the
// whole clip, when no speakers are named): the usual next pick is one click.
function revoiceOfferUsedFirst(selects) {
  const speakerOf = el => String((REVOICE.phrases[Number(el.dataset?.index || 0)] || {}).speaker || '').trim();
  for (const el of selects) {
    if (typeof el.insertBefore !== 'function' || !el.options || el.options.length < 3) continue;
    const used = selects.filter(o => o !== el && o.value && speakerOf(o) === speakerOf(el)).map(o => o.value);
    const ids = [...new Set(used)];
    // Original order first, then lift the used voices to just below "Keep the original voice".
    const options = Array.from(el.options).slice(1);
    const rank = o => (ids.includes(o.value) ? -1000 + ids.indexOf(o.value) : Number(o.dataset?.order ?? 0));
    options.forEach((o, i) => { if (o.dataset && o.dataset.order == null) o.dataset.order = String(i); });
    const sorted = [...options].sort((a, b) => rank(a) - rank(b));
    if (sorted.every((o, i) => o === options[i])) continue;
    const value = el.value;
    sorted.forEach(o => el.appendChild(o));
    el.value = value;
  }
}
function revoiceSelectionChanged() {
  const selects = revoiceSelects();
  const values = selects.map(el => el.value);
  const picked = values.filter(Boolean).length;
  const all = revoiceEl('revoiceAll');
  if (all && selects.length) {
    const same = values.every(v => v === values[0]);
    const mixed = Array.from(all.options || []).find(o => o.value === REVOICE_MIXED);
    if (mixed) mixed.hidden = same;
    all.value = same ? values[0] : REVOICE_MIXED;
  }
  revoiceOfferUsedFirst(selects);
  const run = revoiceEl('revoiceRun');
  run.disabled = !REVOICE.session || !picked;
  run.textContent = !REVOICE.path
    ? T('revoice.choose_clip_first', 'Choose a clip first')
    : (REVOICE.finding || !REVOICE.session) && !selects.length
      ? T('revoice.finding_short', 'Finding the lines…')
      : picked
        ? TP('revoice.run_lines', picked, {one: 'Re-voice {count} line', other: 'Re-voice {count} lines'})
        : T('revoice.pick_one', 'Pick a voice for at least one line');
}
async function revoiceSubmit() {
  const choices = revoiceSelects().map(el => el.value);
  const run = revoiceEl('revoiceRun'); run.disabled = true;
  try {
    const response = await fetch('/voices/revoice', {method: 'POST',
      body: new URLSearchParams({session: REVOICE.session, choices: JSON.stringify(choices)})});
    const data = await response.json();
    if (data.pro_required) { openProModal(null, 'feature_gate', null, 'refusal.revoice'); revoiceSelectionChanged(); return; }
    if (!response.ok || data.error) throw new Error(data.error);
    const name = REVOICE.name;
    // Sent: every line goes back to unchanged, so a second press never queues the same job twice.
    revoiceSelects().forEach(el => { el.value = ''; });
    revoiceSelectionChanged();
    const sent = T('revoice.queued', 'Re-voicing “{name}”. Follow it in the queue; the new copy appears in Outputs as “{name} (re-voiced)”.', {name});
    revoiceStatus(sent);
    phosToast(sent, {kind: 'success', duration: 8000});
    poll();
  } catch (e) {
    revoiceStatus(e.message);
    revoiceSelectionChanged();
  }
}
// A finished Re-voice whose lines did not all change: say which kept their voice and why, in the
// Studio's language (the server's job.warning is the English fallback).
function revoiceKeptText(j) {
  const record = ((j || {}).params || {}).voice_pass || {};
  const kept = record.kept;
  const weak = revoiceWeakText(record.weak);
  if (!Array.isArray(kept) || !kept.length) return weak;
  const why = r => /sounded like/i.test(r.reason || '')
    ? T('revoice.kept_why_voice', 'none of its takes sounded like the chosen voice, even after more tries')
    : /longer|next speaker/i.test(r.reason || '')
    ? T('revoice.kept_why_long', 'the new voice takes longer to say it than the gap before the next speaker')
    : /match|words|skipped/i.test(r.reason || '')
      ? T('revoice.kept_why_words', 'the new voice did not say the words clearly, even on a second try')
      : T('revoice.kept_why_failed', 'making it in the new voice did not work, even on a second try');
  const lines = kept.map(r => r.line).join(', ');
  const text = TP('revoice.kept_lines', kept.length, {
    one: 'Line {lines} kept its original voice: {why}.',
    other: 'Lines {lines} kept their original voices: {why}.'}, {lines, why: why(kept[0])});
  return weak ? text + ' ' + weak : text;
}
// Lines that changed but whose new words may not fall on the mouth (the sync check).
function revoiceWeakText(weak) {
  if (!Array.isArray(weak) || !weak.length) return '';
  const reason = (weak[0].reasons || [])[0] || '';
  const why = /every word/.test(reason)
    ? T('revoice.weak_why_words', 'the new voice did not say every word')
    : /no voice/.test(reason)
      ? T('revoice.weak_why_silent', 'the mouth moves for a moment with no voice')
      : /one word/.test(reason)
        ? T('revoice.weak_why_one_late', 'one word starts late against the mouth')
        : T('revoice.weak_why_late', 'its words start late against the mouth');
  const lines = weak.map(r => r.line).join(', ');
  return TP('revoice.weak_lines', weak.length, {
    one: 'Line {lines} may look out of sync: {why}.',
    other: 'Lines {lines} may look out of sync: {why}.'}, {lines, why});
}
Object.assign(globalThis, { picturesPickedChars, picturesSingleRefsChanged, _h3RefsOn });
// Feedback 6: the recent-clips picker, and two helpers the keyframe grid (boot.js) uses.
Object.assign(globalThis, { clipPickRenderAll, clipPickMarkAll, clipPickChoose, clipPickUpload, clipPickVideos, _thumbUrl, deleteUpload });

function captionsActive() {
  if (!activePath) return phosToast(T('queue.pick_a_clip_in_outputs', 'Pick a clip in Outputs first.'), {});
  return sbeCaptionsOpen(activePath);
}
Object.assign(globalThis, {captionsActive});

// Prefer Hailuo H3 when a fresh install downloaded Hailuo H3 without LTX-2.5
// (5.0.98+ pre-ticked default) and the user never explicitly saved an engine.
let _lastBaseAvailable = (typeof BOOT !== 'undefined' && typeof BOOT.base_available === 'boolean')
  ? BOOT.base_available : null;
function _savedVideoEngine() {
  try { return localStorage.getItem(H3_ENGINE_LS_KEY); } catch (e) { return null; }
}
function _h3CanServeCurrentMode(h3) {
  const e = engineById('h3');
  if (!e || !h3 || !h3.available || h3.capable === false) return false;
  const mode = (typeof currentMode === 'string') ? currentMode : 't2v';
  if (typeof engineServesMode === 'function' && !engineServesMode(e, mode)) return false;
  if (mode === 'i2v' && h3.first_frame === false) return false;
  if (typeof H3_MODE_CAP === 'object' && H3_MODE_CAP && H3_MODE_CAP[mode] && h3[H3_MODE_CAP[mode]] === false) return false;
  return true;
}
function _preferredAvailableEngine(s) {
  const baseOk = (s && typeof s.base_available === 'boolean') ? s.base_available : _lastBaseAvailable;
  const h3 = (s && s.h3) || (typeof H3 !== 'undefined' ? H3 : null);
  if (baseOk === false && _h3CanServeCurrentMode(h3)) return 'h3';
  return ENGINE_DEFAULT;
}
function _maybeAutoSelectH3(s, next) {
  if (s && typeof s.base_available === 'boolean') _lastBaseAvailable = s.base_available;
  const want = !!(s && s.base_available === false && _h3CanServeCurrentMode(next)
    && !_savedVideoEngine() && currentEngine() === 'ltx');
  if (!want) return false;
  const settled = setEngine('h3', { persist: false });
  if (settled === 'h3' && typeof updateModelsCard === 'function') {
    try { updateModelsCard(s); } catch (e) {}
  }
  return settled === 'h3';
}
Object.assign(globalThis, { _savedVideoEngine, _h3CanServeCurrentMode, _preferredAvailableEngine, _maybeAutoSelectH3, startFirstPictureFromCard, animateFirstPictureReady });

function h3RefsRefusalText(data) {
  if (!data) return '';
  const min = data.min_ram_gb;
  if (data.reason === 'reader') return T('queue.h3_refs_reader', 'For References, choose {compact} or {full} in Models.',
    {compact: T('models.h3_opt_q4', 'Compact'), full: T('models.h3_opt_full', 'Full quality')});
  if (data.reason === 'gap') return T('queue.h3_refs_gap', 'Move Picture 3 to Picture 2 and update the prompt.');
  if (data.reason === 'ram') return T('queue.h3_refs_too_small', 'References needs a Mac with {min} GB of memory or more; this Mac has {ram} GB. Face to keep above works on this Mac.', {min, ram: data.ram_gb});
  return '';
}

function h3RefsResponseError(data) {
  return (data?.code?.startsWith('h3_refs_') && h3RefsRefusalText(data)) || data?.error;
}

function h3RefsWarn(message) {
  if (typeof phosToast === 'function') phosToast(message, { kind: 'warn', duration: 6000 });
  else alert(message);
}

function _pxSyncSingleRefs(slots, refs) {
  const singleRow = document.getElementById('pxSingleRefsRow');
  if (singleRow) {
    document.getElementById('pxSingleRefsLabel').textContent = T('engines.references', 'References');
    singleRow.hidden = !_pxSingleRefsAllowed(slots);
    document.getElementById('pxSingleRefs').checked = !singleRow.hidden && refs;
    // Coming back from Image can leave the same paths in the fields with the switch cleared.
    const sw = document.getElementById('h3_refs');
    if (!PX.writing && !singleRow.hidden && sw.checked !== refs) {
      sw.checked = refs;
      _h3RefsUpdate();
    }
  }
}
