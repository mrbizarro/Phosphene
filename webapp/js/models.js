// The Models page (owner, 26 Nov 2026): a place in the rail, not a pop-up.
//
// One page at two depths. The first run opens its guided version: "What do you want to
// make?", one row per thing Phosphene makes, each already set to the model and version that
// runs best on this Mac (the server's `makes`), sizes and times in aligned mono columns, the
// disk truth in one sentence when space is the limit, and ONE Download button. "Every model
// and version" opens the full version in place: storage at a glance, then everything grouped
// by what it makes, each row with its state, size, memory, time on this Mac and its own
// Download / Pause / Resume / Repair / Remove. Official first, then Community (community
// MODELS only; LoRAs have their own browser).
//
// The server owns every verdict (model_choices.py, model_fit.py, model_center.py): hardware
// fit, dependencies, drives, disk checks and the queue. This file computes no fit of its own;
// it only adds up the server's per-download disk sizes to say which ticks still fit together,
// and the server checks again on Download. Nothing downloads before a press.

// Phosphene's own colours, from the Studio's tokens (owner, 26 Nov 2026: "proper PHOSPHENE
// colors for everything"): one logo colour per kind (Video cyan, Image pink, Audio violet),
// so the section, the disk bar and the progress bar agree. The sun stays the warning colour.
const MODELS_KIND_HUE = {video: 'var(--mdl-video)', image: 'var(--mdl-image)', audio: 'var(--mdl-audio)'};
const MODELS_HUE = {ltx: MODELS_KIND_HUE.video, ltx_q8: MODELS_KIND_HUE.video, h3: MODELS_KIND_HUE.video,
  flux2: MODELS_KIND_HUE.image, flux3: MODELS_KIND_HUE.image, ideogram46: MODELS_KIND_HUE.image, z_image: MODELS_KIND_HUE.image, pictures: MODELS_KIND_HUE.image, music: MODELS_KIND_HUE.audio, ace_music: MODELS_KIND_HUE.audio, voice: MODELS_KIND_HUE.audio};
// Each model by its own name, then its version: people choose by model (owner, 26 Nov 2026).
// Model names are not UI copy and are never translated.
// The version is what the fit table's engine name adds after the model's own name
// ("LTX-2.5 4-bit" -> "4-bit", "Hailuo H3 Compact" -> "Compact").
const MODELS_NAME = {ltx: 'LTX-2.5', ltx_q8: 'LTX-2.5', h3: ['Hailuo', 'H3'].join(' '), flux2: ['FLUX.2', '[klein]'].join(' '),
  flux3: ['FLUX.3', '[klein]'].join(' '), ideogram46: 'Ideogram 4.6', z_image: 'Z-Image-Turbo',
  pictures: 'MiniMax-H3-Image', music: 'YuE2', ace_music: T('ace.model', 'ACE Music V1 Flash'), voice: 'Qwen3-TTS'};
const MODELS_MING = ['Ming-Image', '0.2', 'De' + 'sign'].join(' ');
const MODELS_PH3 = ['P-H3-Image'].join('');
const MODELS_FLUX = ['FLUX'].join('');
function modelsNameOf(c) {
  const engine = String(c.fit_row?.engine || '');
  const model = MODELS_NAME[c.id] || engine;
  const version = engine.startsWith(model) ? engine.slice(model.length).replace(/^[\s,]+/, '').replace(/^\((.*)\)$/, '$1') : '';
  return [model, version];
}
// A model as people read it in a sentence or a list: its own name and version ("LTX-2.5 8-bit"),
// never a goal phrase like "Detailed video" (owner, 26 Nov 2026).
function modelsLabel(id, plan = M.plan, nameOnly = false) {
  const c = modelsCard(plan, id) || {id};
  let [model, version] = modelsNameOf(c);
  // Hailuo H3 before it is installed: the download option picked (Small pack, Compact, Full quality).
  if (id === 'h3' && !c.installed && typeof modelsH3Options === 'function' && modelsH3Options(plan).length > 1) version = modelsH3OptionName(modelsH3Chosen(plan).id);
  return (nameOnly ? model : [model, version].filter(Boolean).join(' ')) || id;
}
const MODELS_KIND = {ltx: 'video', ltx_q8: 'video', h3: 'video', flux2: 'image', flux3: 'image', ideogram46: 'image', z_image: 'image', pictures: 'image', music: 'audio', ace_music: 'audio', voice: 'audio'};
// The music and voice samples' loudness, 36 steps (measured from the files).
const MODELS_WAVE = {
  music: [0.34, 0.68, 0.84, 0.64, 1, 0.72, 0.47, 0.75, 0.82, 0.67, 0.62, 0.69, 0.66, 0.67, 0.65, 0.73, 0.64, 0.71, 0.93, 0.37, 0.79, 0.86, 0.69, 0.64, 0.77, 0.88, 0.6, 0.84, 0.83, 0.58, 0.85, 0.83, 0.46, 0.6, 0.36, 0.24],
  voice: [0.39, 0.75, 0.72, 0.85, 0.66, 0.25, 0.05, 0.46, 0.48, 0.08, 0.75, 0.8, 0.18, 0.93, 0.77, 0.2, 0.07, 0.49, 0.8, 0.86, 0.12, 0.52, 0.42, 1, 0.94, 0.63, 0.21, 0.68, 0.48, 0.09, 0.05, 0.7, 0.4, 0.32, 0.13, 0.05]
};
// A model's own name and a link attribute: not UI copy, never translated.
const MODELS_FLUX3 = ['FLUX', '3', '[klein]'].join(' ');
const MODELS_REL = ['noopener', 'noreferrer'].join(' ');

const M = {
  plan: null,
  sel: new Set(),
  depth: 'all',          // 'guided' (the first run's short version) | 'all'
  firstRun: false,
  touched: false,        // the person changed a tick: keep their choice across refreshes
  rev: 0,
  poll: null,
  audio: null,
  audioId: '',
  open: false,
  // Mac app: the drive the models will go to, chosen but not applied yet ("" = this Mac,
  // null = where they are now). The app only moves the folder when Download is pressed.
  target: null, targetManual: false, moving: null, moveNote: '', moveOk: true,
  whereOpen: false,
  flux3: null,           // kept for compatibility; pickedVer holds every family's selected version
  pickedVer: {},         // familyId -> version row id in the control center
  h3opt: null,           // the Hailuo H3 download option picked (null = the best one for this Mac)
  tab: 'all',            // 'all' | 'installed' | 'video' | 'image' | 'audio' | 'addons' | 'community'
  search: '',            // live filter text in the control center
  fitOnly: false,        // hide models and versions this Mac cannot run
  userOpened: false,     // the person opened Models themselves (the first run must not take over)
  nav: 0,                // bumped by every navigation: a late startup reply cannot take over
  defaulted: false,      // the first run's default ticks were applied once this visit
  afterMove: null,       // {ids, append}: the download to start once the app has moved the models
  justSubmitted: false,
  inflight: 0,           // the refresh still waiting for its reply: the poll never starts another
};

// ---------------------------------------------------------------- words

// [unused, what it makes]: every tile and sentence leads with the model's own name
// (modelsLabel); this line says what it makes, under the name (owner, 26 Nov 2026).
function modelsWords() {
  const h3First = !!modelsH3Offer().first;
  return {
    ltx: [null, h3First ? modelsLtxBesideH3() : T('models.ltx_line', 'Short clips with their own sound, from a prompt or a picture.')],
    ltx_q8: [null, modelsLtxQ8Line()],
    flux2: [null, T('models.flux2_line', 'Pictures from a prompt. The smallest download.')],
    flux3: [null, T('models.flux3_line', 'Sharp pictures from a prompt or from your own pictures. A quick download.')],
    ideogram46: [null, T('models.ideogram46_line', 'Sharp pictures and text at 1024 x 1024 (Free, non-commercial).')],
    z_image: [null, T('models.z_image_line', 'Compact pictures from a prompt. A small download.')],
    h3: [null, h3First ? modelsH3Best() : T('models.h3_line', 'Finer motion, and spoken dialogue with matching lips. The biggest download.')],
    pictures: [null, modelsPicturesLine()],
    ace_music: [null, T('models.music_line', 'Songs with vocals from your lyrics, or instrumentals.')],
    music: [null, T('models.music_line', 'Songs with vocals from your lyrics, or instrumentals.')],
    voice: [null, T('models.voice_line', 'Narration and spoken lines from text.')]
  };
}
// MiniMax-H3-Image shares files with Hailuo H3 only beside Full quality (the text encoder) or Smallest (its
// text reader); beside Compact it fetches its own (the server's shares_h3, 30 Nov 2026).
function modelsLtxQ8Line(plan = M.plan) {
  const c = modelsCard(plan, 'ltx_q8');
  if (c && c.high_only_mac) {
    return T('models.ltx_q8_line_high',
      'Needed for High quality. High also needs the 29.5 GB High add-on (about 50 GB in all). Adds to the 4-bit version.');
  }
  return T('models.ltx_q8_line_addon',
    'Needed for High quality, characters, and voices. High also needs the 29.5 GB High add-on (about 50 GB in all). Adds to the 4-bit version.');
}
function modelsPicturesLine(plan = M.plan) {
  const c = modelsCard(plan, 'pictures');
  if (c && c.shares_h3 === false) return T('models.pictures_line_own', 'Large, high-resolution pictures and photo edits.');
  return T('models.pictures_line', 'Large, high-resolution pictures and photo edits. Shares files with {model}.', {model: MODELS_NAME.h3});
}
function modelsGroupName(g) {
  return {video: T('models.kind_video', 'Video models'), image: T('models.kind_image', 'Image models'),
    audio: T('models.kind_audio', 'Audio models'),
    addons: T('choose.group_addons', 'Add-ons'), community: T('choose.group_community', 'Community')}[g] || g;
}
// Add-on rows in plain words: the registry's names ("Colorize IC-LoRA (community)",
// "LTX 2.3 — Q8 (high-quality + FFLF)") are engineering labels. Keyed by repo key /
// feature id; a key not listed keeps the registry's own text.
function modelCenterPlain(key) {
  const W = {
    q4: [T('center.addon_train_name', 'Character training'), T('center.addon_train_line', 'Needed only to train your own character. Nothing renders on it.')],
    gemma: [T('center.addon_gemma_name', 'Prompt helper'), T('center.addon_gemma_line', 'Runs Enhance and the Storyboard planner.')],
    q8: [T('center.addon_old_q8_name', 'Previous video model, sharper version'), T('center.addon_old_q8_line', 'Only for projects made with the previous video model.')],
    ic_colorize: [T('center.addon_colorize_name', 'Colorize'), T('center.addon_colorize_line', 'Adds natural colour to a black-and-white clip.')],
    ic_ingredients: [T('center.addon_ingredients_name', 'Ingredients'), T('center.addon_ingredients_line', 'Combines 2 to 8 reference pictures into one new video.')],
    ic_union_control: [T('center.addon_control_name', 'Control'), T('center.addon_control_line', 'Copies the motion and layout of a video you give it.')],
    ic_upscale_x2: [T('center.addon_upscale_name', 'Upscale & Face Fix'), T('center.addon_upscale_line', 'Remakes a clip at twice the size with sharper faces.')],
    q8_25: [T('center.addon_q8_name', 'Sharper video'), T('center.addon_q8_line', 'Needed for trained characters and voices.')],
    hq_25: [T('center.addon_high_name', 'High quality, Extend and Keyframes'), T('center.addon_high_line', 'Unlocks the High setting, Extend and Keyframes. Needs Sharper video first.')],
    gemma4_25: [T('center.addon_reader_name', 'Prompt reader for video'), T('center.addon_reader_line', 'Reads your prompt for Video with sound.')],
    tae: [T('center.addon_preview_name', 'Live preview'), T('center.addon_preview_line', 'Shows the shot as it forms, so you can stop a wrong take early.')],
    'feature:h3_turbo': [null, T('center.addon_h3_turbo_line', 'A faster {model}.', {model: MODELS_NAME.h3})],
    'feature:h3_tristep': [null, T('center.addon_h3_tristep_line', 'Quick drafts with {model}.', {model: MODELS_NAME.h3})],
    'feature:h3_v13': [null, T('center.addon_h3_v13_line', 'A newer fast mode for {model}.', {model: MODELS_NAME.h3})],
    'feature:h3_flex': [null, T('center.addon_h3_flex_line', 'Fast drafts with {model}.', {model: MODELS_NAME.h3})],
    'feature:h3_flex_turbo': [null, T('center.addon_h3_flex_turbo_line', 'Faster drafts with {model}.', {model: MODELS_NAME.h3})],
    'feature:h3_refs': [null, T('center.addon_h3_refs_line', '{model} video that keeps a face and voice you give it.', {model: MODELS_NAME.h3})],
    'feature:ph3image': [null, T('center.addon_ph3image_line', 'Pictures with exact text in them. Needs {model}.', {model: MODELS_NAME.h3})],
    'feature:restyle': [null, T('center.addon_restyle_line', 'Remakes a picture in a new style. Needs {model}.', {model: MODELS_NAME.h3})],
  };
  // Restyle's feature id is looked up by its plain name: its settings live nowhere
  // in this file (Restyle is Free; test_h3_restyle keeps every Pro switch out of here).
  return W[key] || W[String(key).replace(/^feature:h3(?=restyle$)/, 'feature:')] || [null, null];
}
function modelCenterState(state) {
  const states = {
    installed: T('center.installed', 'Installed'),
    not_installed: T('center.not_installed', 'Not installed'),
    disconnected: T('center.disconnected', 'Drive not connected'),
    paused: T('center.paused', 'Paused'),
    downloading: T('center.downloading', 'Downloading'),
    waiting: T('center.waiting', 'Waiting'),
    failed: T('center.stopped', 'Stopped'),
    damaged: T('center.damaged', 'Damaged')
  };
  return states[state] || state;
}

// ---------------------------------------------------------------- numbers

function modelsLang() { return document.documentElement.lang || 'en'; }
function modelChoiceNum(n, digits = 1) {
  return Number(n).toLocaleString(modelsLang(), {maximumFractionDigits: digits});
}
// "27.5 GB", "1.2 TB", "860 MB": one decimal, ".0" dropped, the reader's own decimal mark.
function modelChoiceBytes(bytes) {
  const b = Math.max(0, Number(bytes || 0));
  if (b >= 999.5e9) return T('choose.tb', '{n} TB', {n: modelChoiceNum(b / 1e12)});
  // Above 100 GB the decimal is noise ("995 GB", not "994.7 GB").
  if (b >= 1e9 || b === 0) return T('choose.gb', '{n} GB', {n: modelChoiceNum(b / 1e9, b >= 99.95e9 ? 0 : 1)});
  return T('choose.mb', '{n} MB', {n: modelChoiceNum(b / 1e6, 0)});
}
// Kept for callers of the earlier build (Settings copy): a bare GB number.
function modelChoiceGB(bytes) { return modelChoiceNum(Number(bytes || 0) / 1e9); }
function modelChoiceEta(seconds) {
  const s = Math.max(0, Math.round(Number(seconds || 0)));
  if (s < 60) return T('choose.eta_soon', 'less than a minute left');
  const m = Math.round(s / 60);
  if (m < 60) return TP('choose.eta_min', m, {one: 'about {count} minute left', other: 'about {count} minutes left'});
  return T('choose.eta_hours', 'about {h} h {m} min left', {h: Math.floor(m / 60), m: m % 60});
}
function modelsList(names) {
  try { return new Intl.ListFormat(modelsLang(), {style: 'long', type: 'conjunction'}).format(names); }
  catch (_) { return names.join(', '); }
}
function modelsEl(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function modelsDriveName(d) { return d && d.name ? d.name : T('choose.this_mac_title', 'This Mac'); }
// "7–10 min" for the time column; the sentence that explains it goes in the tooltip.
function modelsTimeCell(t) {
  if (!t || t.lo == null) return null;
  const span = t.lo === t.hi ? T('models.min_one', '{n} min', {n: modelChoiceNum(t.lo)})
    : T('models.min_range', '{lo}–{hi} min', {lo: modelChoiceNum(t.lo), hi: modelChoiceNum(t.hi)});
  const title = t.exact
    ? T('models.time_exact', 'A 5-second clip on Macs like yours ({chip}, {gb} GB), model loading included.', {chip: t.chip, gb: modelChoiceNum(t.ram, 0)})
    : T('models.time_estimate', 'Your Mac is not measured yet. This is a 5-second clip on an {chip} with {gb} GB, model loading included.', {chip: t.chip, gb: modelChoiceNum(t.ram, 0)});
  const few = t.few ? ' ' + T('models.time_few', 'Only a few Macs like this have made one so far.') : '';
  return {span, title: title + few, exact: !!t.exact, few: !!t.few};
}
// The small word under a time: an estimate, and/or from only a few Macs.
function modelsTimeNote(tc) {
  if (tc.few) return tc.exact ? T('models.from_few', 'from a few Macs like this') : T('models.estimate_few', 'estimate from a few Macs');
  return tc.exact ? '' : T('models.estimate', 'estimate');
}

// ------------------------------------------------ Hailuo H3 first (owner, 29 Nov 2026)
// "Highlight Hailuo for the computers that can run it and tell them which model to download
// exactly and how long it's going to take per clip." The server says it once (plan.h3_offer:
// shown first, recommended, bytes, download time at 100 Mbps, a 5-second clip on this Mac),
// and the first run and the Models page both read that, so they never disagree.
function modelsH3Offer(plan = M.plan) { return (plan && plan.h3_offer) || {}; }
function modelsH3Best() {
  return T('models.h3_best_line', 'Our most capable video model: natural motion, full scenes, and lip-synced speech.');
}
function modelsLtxBesideH3() {
  return T('models.ltx_beside_h3_line', 'Also great, and faster. Best for dialogue and close-ups; less suited to complex motion.');
}
// "about 1 h 41 min at 100 Mbps": what the download takes on a 100 Mbps line (the real speed
// and time left show once it runs).
function modelsDownloadTime(seconds, mbps) {
  const m = Math.max(1, Math.round(Number(seconds || 0) / 60));
  const time = m < 60 ? T('models.dl_min', 'about {n} min', {n: modelChoiceNum(m, 0)})
    : T('models.dl_hours', 'about {h} h {m} min', {h: modelChoiceNum(Math.floor(m / 60), 0), m: modelChoiceNum(m % 60, 0)});
  return T('models.dl_at', '{time} at {mbps} Mbps', {time, mbps: modelChoiceNum(mbps || 100, 0)});
}
function modelsH3SlowLine() {
  return T('models.h3_slow_chip', 'With this chip, Hailuo H3 clips take a while, and work best with other apps closed. LTX-2.5 is quicker here.');
}
// The Hailuo H3 download options (owner, 29 Nov 2026: "First offer the user the option that is
// best for his computer. If he decides to take the other option, he can."). The server lists
// only options that really exist (install_components.json "options", hosted) with this Mac's
// numbers; the best one is pre-selected, one this Mac cannot run is shown disabled with why.
function modelsH3Options(plan = M.plan) { return modelsH3Offer(plan).options || []; }
function modelsH3Chosen(plan = M.plan) {
  const o = modelsH3Offer(plan), opts = o.options || [];
  const want = M.h3opt || o.best || 'compact';
  return opts.find(x => x.id === want && x.runs) || opts.find(x => x.id === o.best) || opts.find(x => x.runs) || opts[0]
    || {id: 'compact', download_bytes: o.bytes, need_free_bytes: o.need_free_bytes, kept_bytes: o.kept_bytes, runs: true};
}
// Option ids (install_components.json): q4 = Compact (ready-made, today's look), small =
// Smallest (ready-made, lighter text reader), compact = Full quality (today's big download),
// full = Full precision (the same download, keeps the full-precision copy).
function modelsH3OptionName(id) {
  return id === 'full' ? T('models.h3_opt_precision', 'Full precision')
    : id === 'compact' ? T('models.h3_opt_full', 'Full quality')
    : id === 'small' ? T('models.h3_opt_smallest', 'Smallest')
    : T('models.h3_opt_q4', 'Compact');
}
function modelsH3OptionWhat(opt) {
  if (opt.id === 'full') return T('models.h3_opt_full_what', 'Keeps the full-precision copy and renders with it. Same download; more stays on disk.');
  if (opt.id === 'small') return modelsH3SmallLine(M.plan);
  if (opt.id === 'q4') return modelsH3Q4Line(M.plan);
  return T('models.h3_opt_fullq_what', 'Full-size download; saves a smaller copy to disk as it downloads. Best with 64 GB of memory or more.');
}
// The numbers of one Hailuo H3 option as the person has ticked things: the small pack shares
// LTX-2.5's text reader, so with LTX-2.5 ticked too it downloads once (opt.shared, from the
// server; never computed here).
// `ids`: the set being sized (default: what is ticked). The shared numbers apply only when that set has both
// LTX-2.5 and Hailuo H3 (6 Dec 2026 review: an unticked Hailuo H3 showed "needs 41 GB" beside a 46 GB disk).
function modelsH3Nums(opt, ids) {
  const has = id => (ids ? ids.includes(id) : M.sel.has(id));
  if (opt && opt.shared && has('ltx') && has('h3') && !(modelsCard(M.plan, 'ltx') || {}).installed) return {...opt, ...opt.shared};
  return opt || {};
}
// Smallest without LTX-2.5 on the Mac (CTO 30 Nov 2026): beside its 29.7 GB, what it is when LTX-2.5 is already
// installed (the shared text reader is not downloaded again). The server's numbers (opt.shared), never typed here.
function modelsH3SmallWithLtx(opt, nums) {
  const r = (opt && opt.text_reader) || {};
  if (!opt || opt.id !== 'small' || !opt.shared || r.here) return '';
  const less = Number(opt.shared.download_bytes || 0);
  if (!less || less >= Number((nums || opt).download_bytes || 0)) return '';
  return T('models.h3_small_with_ltx', '{size} if LTX-2.5 is already installed', {size: modelChoiceBytes(less)});
}
// Hailuo H3's download beside a set of rows (the small pack downloads the shared reader once).
function modelsH3RoomBytes(plan, rows) {
  const opt = modelsH3Chosen(plan);
  const withLtx = rows.some(c => c.id === 'ltx') && opt.shared;
  return Number((withLtx ? opt.shared : opt).download_bytes || 0);
}
// The Hailuo H3 row's version: the pack this Mac renders (/status h3.pack: q4 = Compact, small =
// Smallest, full = Full quality), else the download picked on this page.
function modelsH3VersionLabel(plan = M.plan) {
  const pack = globalThis.H3 && globalThis.H3.pack;
  const id = pack === 'q4' || pack === 'small' ? pack : pack === 'full' ? 'compact' : modelsH3Chosen(plan).id;
  return modelsH3OptionName(id || 'compact');
}
// Smallest, in one plain line with this Mac's numbers (owner: numbers first, no model jargon;
// 30 Nov 2026: "labelled honestly: faces can look plainer").
function modelsH3SmallLine(plan = M.plan) {
  const opts = modelsH3Options(plan);
  const small = opts.find(x => x.id === 'small'), big = opts.find(x => x.id === 'compact');
  if (!small) return '';
  const n = modelsH3Nums(small);
  return big
    ? T('models.h3_smallest_line', 'Smallest download: the same video model with a lighter text reader. Faces can have less detail. About {small} instead of {big}.', {small: modelChoiceBytes(n.download_bytes), big: modelChoiceBytes(big.download_bytes)})
    : T('models.h3_smallest_line_one', 'Smallest download: the same video model with a lighter text reader. Faces can have less detail.');
}
// What Smallest needs later: start pictures, References and 10-15 s clips read the full text
// encoder (the server's size; once).
function modelsH3SmallPicturesLine() {
  const sp = (globalThis.H3 && globalThis.H3.small_pack) || {};
  // 5.0.98: Smallest renders them with its own text reader ("text-only"); only the full-encoder policy needs the line.
  if (sp.pictures && sp.pictures !== 'full-encoder') return '';
  const gb = Number(sp.text_encoder_gb || 0);
  return gb ? T('models.h3_smallest_pictures', 'Start pictures, References and 10 to 15 s clips need one more {size} download, once.', {size: modelChoiceNum(gb, 1) + ' GB'}) : '';
}
// Compact, in one plain line: matches Full quality in a smaller ready-made download.
function modelsH3Q4Line(plan = M.plan) {
  const opts = modelsH3Options(plan);
  const q4 = opts.find(x => x.id === 'q4'), big = opts.find(x => x.id === 'compact');
  if (!q4) return '';
  return big
    ? T('models.h3_q4_line', 'Matches Full quality in a smaller download. Start pictures, References and 10 to 15 s clips included. About {q4} instead of {big}.', {q4: modelChoiceBytes(modelsH3Nums(q4).download_bytes), big: modelChoiceBytes(big.download_bytes)})
    : T('models.h3_q4_line_one', 'Matches Full quality in a smaller download. Start pictures, References and 10 to 15 s clips included.');
}
// What the shared text reader means for this download, in plain words.
function modelsH3ReaderLine(opt) {
  const r = (opt && opt.text_reader) || {};
  if (!r.bytes) return '';
  if (r.here) return T('models.h3_reader_here', 'Uses the text reader LTX-2.5 already has on this Mac, so it is not downloaded again.');
  if (opt.shared && M.sel.has('ltx')) return T('models.h3_reader_both', 'Shares its {size} text reader with LTX-2.5, so it only downloads once.', {size: modelChoiceBytes(r.bytes)});
  if (opt.shared) return T('models.h3_reader_shared', 'Shares a {size} text reader with LTX-2.5: pick both and it only downloads once ({with} here).', {size: modelChoiceBytes(r.bytes), with: modelChoiceBytes(opt.shared.download_bytes)});
  return '';
}
// Segmented choice under the Hailuo H3 name: one button per option, the best one marked.
function modelsH3OptionPicker(plan) {
  const o = modelsH3Offer(plan), opts = modelsH3Options(plan);
  if (opts.length < 2) return null;
  const chosen = modelsH3Chosen(plan);
  const wrap = modelsEl('div', 'mdl-opts');
  wrap.setAttribute('role', 'radiogroup');
  wrap.setAttribute('aria-label', T('models.h3_opts_label', 'Which Hailuo H3 download'));
  for (const opt of opts) {
    const b = modelsEl('button', 'mdl-opt' + (opt.id === chosen.id ? ' is-on' : ''));
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(opt.id === chosen.id));
    b.append(modelsEl('span', 'mdl-opt-name', modelsH3OptionName(opt.id)));
    const free = modelsFree(plan), nums = modelsH3Nums(opt);
    const bestDl = modelsH3Nums(opts.find(x => x.id === o.best) || {}).download_bytes;
    const room = free == null || !nums.need_free_bytes || nums.need_free_bytes <= free || o.installed;
    // Quick-first Mac with LTX-2.5 ticked too (6 Dec 2026): a ready-made pack that fits alone but not beside it says so,
    // instead of the page only turning Download off after the click.
    // Sized the way modelsNeed sizes it (each option's disk_bytes already holds its text reader or encoder).
    const nb = modelsH3Nums(opt, ['ltx', 'h3']);
    const besideLtx = room && opt.runs && free != null && modelsFastFirst(plan) && M.sel.has('ltx') && !o.installed
      && nb.disk_bytes != null && modelsNeed(plan, ['ltx']) + Number(nb.disk_bytes || 0) > free;
    const sub = !opt.runs
      ? T('models.h3_opt_needs', 'Needs {n} GB of memory', {n: modelChoiceNum(opt.min_ram_gb || 0, 0)})
      : !room ? T('models.h3_opt_needs_free', 'Needs {size} free', {size: modelChoiceBytes(nums.need_free_bytes)})
      : besideLtx ? T('models.h3_opt_no_room_ltx', 'No room beside LTX-2.5')
      : opt.id === o.best ? T('models.best_for_mac', 'Best for this Mac')
      : nums.download_bytes && nums.download_bytes !== bestDl ? T('models.h3_opt_download', '{size} download', {size: modelChoiceBytes(nums.download_bytes)})
      : nums.kept_bytes ? T('models.h3_opt_keeps', '{size} stays on disk', {size: modelChoiceBytes(nums.kept_bytes)}) : '';
    if (sub) b.append(modelsEl('span', 'mdl-opt-sub', sub));
    b.title = besideLtx ? T('models.h3_opt_no_room_ltx_title', 'Untick LTX-2.5 to pick this one, or pick a smaller Hailuo H3 download.') : modelsH3OptionWhat(opt);
    b.disabled = !opt.runs || !room || besideLtx;
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      M.h3opt = opt.id;
      // On the first run's pack row, picking a pack also ticks Hailuo H3 (that is what the choice is for).
      if (wrap.classList.contains('is-seg') && !plan.running) { M.touched = true; M.sel.add('h3'); }
      // The server re-sizes the Hailuo H3 card for the option (fit, space bar, totals).
      if (M.plan) modelsRender(M.plan);
      modelsRefresh();
    });
    wrap.append(b);
  }
  return wrap;
}
// The Models page's Hailuo H3 pack choice: one dropdown like every other family's versions, then one line with the
// pick's numbers (free space it needs, what stays, download time). Same options and pick as the first run.
function modelsH3OptionSelect(plan) {
  const o = modelsH3Offer(plan), opts = modelsH3Options(plan), chosen = modelsH3Chosen(plan), free = modelsFree(plan);
  const sel = document.createElement('select');
  sel.className = 'mdl-ver-select';
  sel.setAttribute('aria-label', T('models.h3_opts_label', 'Which Hailuo H3 download'));
  for (const opt of opts) {
    const nums = modelsH3Nums(opt);
    const room = free == null || !nums.need_free_bytes || nums.need_free_bytes <= free || o.installed;
    const el = document.createElement('option');
    el.value = opt.id;
    const tail = !opt.runs ? T('models.h3_opt_needs', 'Needs {n} GB of memory', {n: modelChoiceNum(opt.min_ram_gb || 0, 0)})
      : !room ? T('models.h3_opt_needs_free', 'Needs {size} free', {size: modelChoiceBytes(nums.need_free_bytes)})
      : nums.download_bytes ? modelChoiceBytes(nums.download_bytes) : '';
    el.textContent = [modelsH3OptionName(opt.id), tail].filter(Boolean).join(' · ');
    el.disabled = !opt.runs || !room;
    el.selected = opt.id === chosen.id;
    sel.append(el);
  }
  sel.title = modelsH3OptionWhat(chosen);
  sel.addEventListener('change', () => { M.h3opt = sel.value; if (M.plan) modelsRender(M.plan); modelsRefresh(); });
  // One line under it, like the other families' "1 of 4 run on this Mac": the free space it needs and what stays;
  // the download time is one hover away.
  const meta = modelsEl('div', 'mdl-ver-meta');
  const n = modelsH3Nums(chosen);
  if (n.need_free_bytes && n.kept_bytes) {
    const line = modelsEl('span', 'mdl-ver-fit', T('models.need_kept', 'needs {need} free, keeps {kept}', {need: modelChoiceBytes(n.need_free_bytes), kept: modelChoiceBytes(n.kept_bytes)}));
    const dlS = n.download_s != null ? n.download_s : o.download_s;
    if (dlS) line.title = modelsDownloadTime(dlS, o.mbps);
    meta.append(line);
  }
  return [sel, meta];
}
// A quick first clip on a smaller Mac (owner, 29 Nov 2026: "Some people with smaller machines
// want to do a quick test and see how the program works"). Today that is LTX-2.5: the smallest
// video download and the quicker clip. A hosted Hailuo H3 Quick test, once it exists, is an
// option on the Hailuo H3 card instead (install_components.json "options").
function modelsQuickTest(plan, pick) {
  const o = modelsH3Offer(plan);
  if (!o.first || o.installed || Number(plan.ram_gb || 0) > (plan.first_clip_gb || 24) + 0.5) return null;
  // Quick-first Macs get both models in order instead of a swap (modelsFastFirstLine).
  if (modelsFastFirst(plan)) return null;
  const ltx = modelsCard(plan, 'ltx');
  if (!ltx || ltx.installed || ['no', 'off', 'disk'].includes(modelsRowStatus(ltx))) return null;
  const tc = modelsTimeCell((ltx.fit_row || {}).time);
  const p = modelsEl('p', 'mdl-quick');
  const words = tc
    ? T('models.quick_line_time', 'Just want to try Phosphene first? LTX-2.5 is a {size} download and makes a 5-second clip in about {time}.', {size: modelChoiceBytes(ltx.bytes), time: tc.span})
    : T('models.quick_line', 'Just want to try Phosphene first? LTX-2.5 is a {size} download and quicker per clip.', {size: modelChoiceBytes(ltx.bytes)});
  p.append(document.createTextNode(words + ' '));
  if (pick) {
    const b = modelsEl('button', 'mdl-link', M.sel.has('ltx') && !M.sel.has('h3') ? T('models.quick_on', 'Quick test picked') : T('models.quick_btn', 'Quick test with LTX-2.5'));
    b.type = 'button';
    b.addEventListener('click', ev => { ev.stopPropagation(); M.touched = true; M.sel.delete('h3'); M.sel.add('ltx'); modelsRefresh(); });
    p.append(b);
  }
  return p;
}

// ------------------------------------------------ quick first, Hailuo H3 next (owner, 6 Dec 2026)
// "We really want to push people to use more H3 and know that they can use H3 on different computers.
// Maybe for the low-RAM users the layout can be a little different and push both LTX and H3." Under 48 GB
// (plan.fast_first, from the fit table) both video models are pre-ticked when both fit, and the server
// downloads LTX-2.5 first, so the first video can start while Hailuo H3 keeps downloading. The pack row
// says that order with the server's sizes and times; nothing here is computed or typed.
function modelsFastFirst(plan = M.plan) {
  const rule = plan && plan.fast_first;
  if (!rule || !modelsH3Offer(plan).first) return null;
  const a = modelsCard(plan, rule.first), b = modelsCard(plan, rule.then);
  if (!a || !b || a.installed || b.installed) return null;
  if (['no', 'off'].includes(modelsRowStatus(a)) || ['no', 'off'].includes(modelsRowStatus(b))) return null;
  return rule;
}
function modelsFirstDownloadId(plan = M.plan, ids = [...M.sel]) {
  if (!ids || ids.length < 2) return '';
  const rule = plan && plan.fast_first;
  const order = (rule && Array.isArray(rule.order) && rule.order.length) ? rule.order : ['ideogram46', 'flux3', 'ltx', 'h3'];
  const ranked = ids.filter(id => order.includes(id));
  if (ranked.length < 2) return '';
  ranked.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return ranked[0] || '';
}
function modelsHasPicBeforeVideo(plan = M.plan, ids = [...M.sel]) {
  const first = modelsFirstDownloadId(plan, ids);
  return ['ideogram46', 'z_image', 'flux3', 'flux2'].includes(first) && ids.some(id => id === 'ltx' || id === 'h3');
}
let _mdlPicReadyShown = false;
let _mdlAddH3Shown = false;
function _modelsFunnelEvent(card, action, extra = {}) {
  try {
    if (typeof _uiEvent === 'function') _uiEvent('first_start_card', {card, action, ...extra});
  } catch (_) {}
}
// Room for LTX-2.5 and Hailuo H3 together? While the person has not picked a Hailuo H3 download by hand, the server
// re-picks the pack that fits beside LTX-2.5 once LTX-2.5 is ticked (catalog selected=), so any runnable pack that
// fits counts; a hand-picked pack counts alone. Without this, unticking LTX-2.5 (Hailuo H3 back to Compact) left
// LTX-2.5 greyed "No room" on a disk that has room beside Smallest (6 Dec 2026 click-through).
function modelsBothNeed(plan) {
  const base = modelsNeed(plan, ['ltx']);
  const opts = M.h3opt ? [modelsH3Chosen(plan)] : modelsH3Options(plan).filter(o => o.runs);
  const needs = opts.map(o => modelsH3Nums(o, ['ltx', 'h3'])).filter(n => n.disk_bytes != null).map(n => base + Number(n.disk_bytes || 0));
  return needs.length ? Math.min(...needs) : modelsNeed(plan, ['ltx', 'h3']);
}
function modelsRoomForBoth(plan, free = modelsFree(plan)) {
  return free == null || modelsBothNeed(plan) <= free;
}
// Both ticked: the two downloads in their real order, each with its size and time at 100 Mbps.
function modelsFastFirstSteps(plan) {
  const ltx = modelsCard(plan, 'ltx'), o = modelsH3Offer(plan);
  const opt = modelsH3Chosen(plan), n = modelsH3Nums(opt);
  const list = modelsEl('ol', 'mdl-plan');
  const step = (name, size, secs, sub) => {
    const li = modelsEl('li', 'mdl-plan-step');
    const head = modelsEl('span', 'mdl-plan-head');
    head.append(modelsEl('strong', '', name));
    const bits = [size, secs ? modelsDownloadTime(secs, o.mbps) : ''].filter(Boolean).join(' · ');
    if (bits) head.append(modelsEl('span', 'mdl-plan-nums', bits));
    li.append(head);
    if (sub) li.append(modelsEl('span', 'mdl-plan-sub', sub));
    list.append(li);
  };
  const ltc = modelsTimeCell((ltx.fit_row || {}).time);
  step(T('models.ff_first', 'First: LTX-2.5'), modelChoiceBytes(ltx.bytes), ltx.download_s,
    ltc ? T('models.ff_first_sub_time', 'Your first video can start as soon as it is ready. A 5-second clip takes about {time} here{note}.', {time: ltc.span, note: modelsTimeNote(ltc) ? ' (' + modelsTimeNote(ltc) + ')' : ''})
      : T('models.ff_first_sub', 'Your first video can start as soon as it is ready.'));
  const htc = opt.same_speed === false ? null : modelsTimeCell(o.time);
  const dl = n.download_s != null ? n.download_s : o.download_s;
  step(T('models.ff_then', 'Then: Hailuo H3 {pack}', {pack: modelsH3OptionName(opt.id)}), n.download_bytes ? modelChoiceBytes(n.download_bytes) : '', dl,
    htc ? T('models.ff_then_sub_time', 'Keeps downloading while you make. It runs on this Mac: a 5-second clip takes about {time}{note}.', {time: htc.span, note: modelsTimeNote(htc) ? ' (' + modelsTimeNote(htc) + ')' : ''})
      : T('models.ff_then_sub', 'Keeps downloading while you make. It runs on this Mac.'));
  return list;
}
// One line for the other states of a quick-first Mac: Hailuo H3 left out, Hailuo H3 too big for the disk,
// or LTX-2.5 left out. Each says what fits in plain words and offers the one click that puts both back.
function modelsFastFirstLine(plan) {
  if (!modelsFastFirst(plan) || plan.running) return null;
  const ltx = modelsCard(plan, 'ltx'), h3 = modelsCard(plan, 'h3');
  const hasL = M.sel.has('ltx'), hasH = M.sel.has('h3');
  if (hasL && hasH) return null;
  const free = modelsFree(plan);
  const p = modelsEl('p', 'mdl-ff-line');
  const add = (label, id) => {
    const b = modelsEl('button', 'mdl-link', label);
    b.type = 'button';
    b.addEventListener('click', ev => { ev.stopPropagation(); M.touched = true; M.sel.add(id); modelsRefresh(); });
    p.append(b);
  };
  const h3St = modelsRowStatus(h3);
  const bothNeed = modelsBothNeed(plan);   // the smallest pair: the pack the server would pick beside LTX-2.5
  const roomBoth = free == null || bothNeed <= free;
  if (hasL && !hasH) {
    if (h3St === 'disk' || !roomBoth) {
      // Alone: the server's own "Free space needed" for the pack picked (the number its card shows).
      const need = h3St === 'disk' ? (modelsH3Nums(modelsH3Chosen(plan), ['h3']).need_free_bytes || modelsNeed(plan, ['h3'])) : bothNeed;
      p.textContent = free == null ? '' : (h3St === 'disk'
        ? T('models.ff_h3_disk', 'Hailuo H3 runs on this Mac too, but it needs {need} free and this disk has {free}. Start with LTX-2.5 now; add Hailuo H3 from Models when there is room.', {need: modelChoiceBytes(need), free: modelChoiceBytes(free)})
        : T('models.ff_both_disk', 'Hailuo H3 runs on this Mac too, but both together need {need} free and this disk has {free}. Start with LTX-2.5 now; add Hailuo H3 from Models when there is room.', {need: modelChoiceBytes(need), free: modelChoiceBytes(free)}));
      return p.textContent ? p : null;
    }
    if (!modelsTickable(h3)) return null;
    if (!_mdlAddH3Shown) { _mdlAddH3Shown = true; _modelsFunnelEvent('chooser_add_h3', 'shown'); }
    p.append(document.createTextNode(T('models.ff_add_h3', 'Hailuo H3 runs on this Mac too. Tick it and it downloads after LTX-2.5, while you make your first video.') + ' '));
    const addH3Btn = modelsEl('button', 'mdl-link', T('models.ff_add_h3_btn', 'Add Hailuo H3'));
    addH3Btn.type = 'button';
    addH3Btn.addEventListener('click', ev => {
      ev.stopPropagation();
      _modelsFunnelEvent('chooser_add_h3', 'pressed');
      M.touched = true; M.sel.add('h3'); modelsRefresh();
    });
    p.append(addH3Btn);
    return p;
  }
  if (hasH && !hasL) {
    if (!modelsTickable(ltx) || !roomBoth) return null;
    p.append(document.createTextNode(T('models.ff_add_ltx', 'Want your first video sooner? LTX-2.5 ({size}) downloads first, then Hailuo H3 carries on.', {size: modelChoiceBytes(ltx.bytes)}) + ' '));
    add(T('models.ff_add_ltx_btn', 'Add LTX-2.5'), 'ltx');
    return p;
  }
  return null;
}

// Hailuo H3's pack row on the first run (owner, 30 Nov 2026: "The Hailuo part is huge, and the others are not so
// big ... harmonize the thing and make sure it looks professional"). The card stays the size of the others; the pack
// choice (Compact / Smallest / Full quality / Full precision) and its numbers sit here, one segmented control and at
// most three short lines. Every number is the server's (plan.h3_offer options).
function modelsH3PackRow(plan) {
  const o = modelsH3Offer(plan), card = modelsCard(plan, 'h3');
  if (!o.first || o.installed || !card || card.installed || modelsH3Options(plan).length < 2) return null;
  if (['no', 'off', 'installed'].includes(modelsRowStatus(card))) return null;
  const opt = modelsH3Chosen(plan), n = modelsH3Nums(opt);
  const row = modelsEl('section', 'mdl-h3pack');
  row.classList.toggle('is-on', M.sel.has('h3'));
  const head = modelsEl('div', 'mdl-h3pack-head');
  const h = modelsEl('h3', 'mdl-h3pack-title', T('models.h3_opts_label', 'Which Hailuo H3 download'));
  h.id = 'mdlH3PackTitle';
  head.append(h);
  const picker = modelsH3OptionPicker(plan);
  if (picker) { picker.classList.add('is-seg'); head.append(picker); }   // its aria-label is the same words as the title
  const info = modelsEl('div', 'mdl-h3pack-info');
  const what = modelsH3OptionWhat(opt);
  if (what) info.append(modelsEl('p', 'mdl-h3pack-what', what));
  // Quick-first Mac with both ticked: the order and each download's numbers replace the number grid.
  if (modelsFastFirst(plan) && M.sel.has('ltx') && M.sel.has('h3')) {
    row.classList.add('is-plan');
    info.append(modelsFastFirstSteps(plan));
    row.append(head, info);
    return row;
  }
  // One line of numbers: download, free space it needs, what stays, download time.
  const nums = modelsEl('dl', 'mdl-h3pack-nums');
  const num = (label, value, sub) => {
    if (!value) return;
    const d = modelsEl('div', '');
    d.append(modelsEl('dt', '', label));
    const dd = modelsEl('dd', '', value);
    if (sub) dd.append(modelsEl('small', '', sub));
    d.append(dd); nums.append(d);
  };
  num(T('models.col_size', 'Download'), n.download_bytes ? modelChoiceBytes(n.download_bytes) : '', modelsH3SmallWithLtx(opt, n));
  num(T('models.col_need_free', 'Free space needed'), n.need_free_bytes ? modelChoiceBytes(n.need_free_bytes) : '');
  num(T('models.col_kept', 'Stays on disk'), n.kept_bytes ? modelChoiceBytes(n.kept_bytes) : '');
  const dlS = n.download_s != null ? n.download_s : o.download_s;
  num(T('models.col_dl_time', 'Download time'), dlS ? modelsDownloadTime(dlS, o.mbps) : '');
  info.append(nums);
  // One more line only when it matters (at most three lines): what Smallest needs later under the full-encoder
  // policy. What it shares with LTX-2.5 is already in the Download number ("23 GB if LTX-2.5 is already installed").
  const extra = opt.id === 'small' ? modelsH3SmallPicturesLine() : '';
  if (extra) info.append(modelsEl('p', 'mdl-h3pack-sub', extra));
  const q = modelsQuickTest(plan, true);
  if (q) { q.classList.add('mdl-h3pack-sub'); info.append(q); }
  const ff = modelsFastFirstLine(plan);
  if (ff) { ff.classList.add('mdl-h3pack-sub'); info.append(ff); }
  row.append(head, info);
  return row;
}

// ---------------------------------------------------------------- open, leave, poll

function modelsActive(plan) {
  return ['queued', 'downloading', 'paused', 'failed'].includes(plan?.progress?.state) && (plan.items || []).length > 0;
}
// First run (BOOT.model_choice_due) opens the guided version; every other door
// (the rail, the top bar, Settings, "Open Models" links) the full page.
async function openModelChoices(firstRun = false) {
  if (firstRun) {
    const nav = M.nav;
    let plan;
    try {
      const r = await fetch('/models/choices');
      if (!r.ok) return;
      plan = await r.json();
    } catch (_) { return; }
    if (!plan.due && !modelsActive(plan)) return;
    // The person already opened Models (or went anywhere) while this was loading: keep the
    // page they chose; only remember that this is a first run.
    if (M.userOpened || nav !== M.nav) { M.firstRun = !!plan.due; return; }
    M.firstRun = !!plan.due;
    M.depth = 'guided';
    M.sel = new Set(); M.touched = false; M.defaulted = false;
    M.plan = plan;
  }
  if (typeof workflowSwitch === 'function') workflowSwitch('models');
  else modelsPageEnter();
}
function openModelsModal() {
  if (typeof closeHealthPop === 'function') closeHealthPop();
  // Settings > Manage models: Settings closes first, through its own unsaved-changes check;
  // when that check holds Settings open, stay there.
  const settings = document.getElementById('settingsModal');
  if (settings && settings.style.display && settings.style.display !== 'none' && typeof closeSettingsModal === 'function') {
    closeSettingsModal();
    if (settings.style.display !== 'none') return;
  }
  // Every door other than the first run opens the full page (during a first run it keeps
  // "Back to the short list").
  M.depth = 'all';
  M.userOpened = true;
  M.nav++;
  return openModelChoices();
}
function modelsPageEnter() {
  const page = document.getElementById('modelsPage');
  if (!page) return;
  page.hidden = false;
  M.open = true;
  const rail = document.getElementById('modelsRailBtn');
  if (rail) { rail.classList.add('active'); rail.setAttribute('aria-pressed', 'true'); }
  const chip = document.getElementById('modelChoiceChip');
  if (chip) chip.hidden = true;
  if (!M.touched) M.sel = new Set();
  modelsRefresh();
  clearInterval(M.poll);
  // Re-quote only while something changes by itself (a download, a drive switch, the storage
  // walk): a re-render rebuilds the rows, so polling an idle page would pull keyboard focus.
  // Never over a reply still on its way: each refresh retires the one before it, so a poll
  // faster than a slow reply (the full page measures storage) would retire every reply and the
  // page would never draw.
  M.poll = setInterval(() => { if (M.open && !document.hidden && !M.inflight && (M.plan?.checking_source || modelsMoving(M.plan))) modelsRefresh(); }, 1500);
  setTimeout(() => document.getElementById('mdlTitle')?.focus?.({preventScroll: true}), 0);
}
function modelsPageLeave() {
  const page = document.getElementById('modelsPage');
  if (page) page.hidden = true;
  M.open = false;
  const rail = document.getElementById('modelsRailBtn');
  if (rail) { rail.classList.remove('active'); rail.setAttribute('aria-pressed', 'false'); }
  clearInterval(M.poll);
  if (M.audio) M.audio.pause();
  refreshModelChoiceChip(M.plan);
}
function modelsGoMaking() {
  if (typeof workflowSwitch === 'function') workflowSwitch('manual'); else modelsPageLeave();
  _modelsSwitchToReadyH3();
}

// The default ticks of the guided version: the server's recommended set, read as rows.
function modelsMoving(plan) {
  if (!plan || M.moving !== null) return true;
  if (plan.running || modelsActive(plan)) return true;
  if (M.depth === 'all' && !plan.storage) return true;
  const busy = r => ['downloading', 'waiting', 'installing'].includes(r?.state);
  return [...(plan.cards || []), ...(plan.features || []), ...(plan.library || []), ...(plan.community || []), ...(plan.pro_speedups || [])].some(busy);
}
function modelsDefaultSel(plan) {
  // Short of space (16 Dec 2026): nothing pre-ticked, not even the part of the set that fits;
  // the space panel says what to free and offers what fits as its own click. (The server sizes
  // against the drive the models are on now; another drive picked in the Mac app decides itself.)
  const short = plan.recommendation?.kind === 'no_space';
  if (short && !modelsElsewhere()) return new Set();
  const ids = Array.isArray(plan.recommended_ids) ? plan.recommended_ids : [];
  const rows = new Set((plan.makes || []).map(m => m.id));
  const pick = ids.filter(i => rows.has(i) && modelsTickable(modelsCard(plan, i)));
  // Another drive picked: the whole set must fit there, or nothing is pre-ticked.
  if (short) { const free = modelsFree(plan); if (!pick.length || free == null || modelsNeed(plan, pick) > free) return new Set(); }
  return new Set(pick);
}
// Can be ticked for download now: offered, runs here, not installed, room for it alone.
function modelsTickable(c) {
  return !!c && !['no', 'off', 'disk', 'installed'].includes(modelsRowStatus(c));
}
function modelsCard(plan, id) { return (plan?.cards || []).find(c => c.id === id); }

async function modelsRefresh() {
  const revision = ++M.rev;
  M.inflight = revision;
  try {
    const sel = M.depth === 'guided' ? [...M.sel] : [];
    const r = await fetch('/models/choices?selected=' + encodeURIComponent(sel.join(',')) + (M.depth === 'all' ? '&center=1' : '')
      + (M.h3opt ? '&h3_option=' + encodeURIComponent(M.h3opt) : ''));
    if (!r.ok) throw new Error('load');
    const plan = await r.json();
    if (revision !== M.rev) return;
    // The first quote of a guided page: tick the recommended set, then quote that.
    // Applied once per visit, and only ticks that can download: a recommendation that does not
    // fit the disk (the server still names it, as the closest set) leaves the tiles unticked
    // instead of ticking, pruning and re-ticking forever.
    if (M.depth === 'guided' && !M.defaulted && !M.touched && !M.sel.size && !modelsActive(plan) && !plan.running) {
      M.defaulted = true;
      M.plan = plan; modelsResolveTarget(plan, false);
      const def = modelsDefaultSel(plan);
      if (def.size) { M.sel = def; return modelsRefresh(); }
    }
    // A tick that can no longer be downloaded (installed meanwhile, cannot run, no disk for it
    // alone) leaves the selection, so Download never carries it.
    M.plan = plan;
    modelsResolveTarget(plan, false);
    if (M.depth === 'guided' && M.sel.size) {
      const keep = [...M.sel].filter(id => modelsTickable(modelsCard(plan, id)));
      if (keep.length !== M.sel.size) { M.sel = new Set(keep); M.touched = true; return modelsRefresh(); }
    }
    modelsRender(plan);
  } catch (_) {
    if (revision === M.rev) modelsSay(T('choose.load_error', 'Could not load the model list. Try again.'), true);
  } finally {
    if (M.inflight === revision) M.inflight = 0;
  }
}
// Kept name: preview.js and older callers refresh "the models window".
function refreshModelChoices() { return modelsRefresh(); }

function modelsSay(text, warn = false) {
  const st = document.getElementById('mdlStatus');
  if (st) { st.textContent = text || ''; st.classList.toggle('is-warn', !!warn); }
}

// ---------------------------------------------------------------- render

function modelsRender(plan) {
  const page = document.getElementById('modelsPage');
  if (!page) return;
  const focus = modelsFocusKey();
  modelsRenderInner(page, plan);
  modelsRestoreFocus(focus);
}
// A re-render replaces the rows; put keyboard focus back on the same control of the same row.
function modelsFocusKey() {
  const el = document.activeElement;
  if (!el) return null;
  if (el.id === 'mdlSearch') return {id: 'mdlSearch', start: el.selectionStart, end: el.selectionEnd};
  if (el.dataset?.tab) return {tab: el.dataset.tab};
  if (el.classList?.contains?.('mdl-fit-toggle')) return {fitToggle: true};
  const row = typeof el.closest === 'function' ? el.closest('[data-id]') : null;
  if (!row || !document.getElementById('mdlBody')?.contains?.(row)) return null;
  return {id: row.dataset.id, tag: el.tagName, cls: String(el.className || '').split(/\s+/)[0], text: el.textContent};
}
function modelsRestoreFocus(key) {
  if (!key) return;
  if (key.id === 'mdlSearch') {
    const s = document.getElementById('mdlSearch');
    if (s && typeof s.focus === 'function') {
      s.focus({preventScroll: true});
      if (key.start != null && typeof s.setSelectionRange === 'function') try { s.setSelectionRange(key.start, key.end); } catch (_) {}
    }
    return;
  }
  const body = document.getElementById('mdlBody');
  if (key.tab) {
    const t = [...(body?.querySelectorAll?.('.mdl-tab') || [])].find(b => b.dataset.tab === key.tab);
    if (t && typeof t.focus === 'function') t.focus({preventScroll: true});
    return;
  }
  if (key.fitToggle) {
    const f = body?.querySelector?.('.mdl-fit-toggle');
    if (f && typeof f.focus === 'function') f.focus({preventScroll: true});
    return;
  }
  const row = [...(body?.querySelectorAll?.('[data-id]') || [])].find(r => r.dataset.id === key.id);
  if (!row) return;
  const all = [...row.querySelectorAll('input, select, button, a')];
  const el = all.find(e => String(e.className || '').split(/\s+/)[0] === key.cls && (e.tagName === 'SELECT' || e.textContent === key.text))
    || all.find(e => String(e.className || '').split(/\s+/)[0] === key.cls);
  if (el && typeof el.focus === 'function') el.focus({preventScroll: true});
}
function modelsRenderInner(page, plan) {
  // The page's fixed parts (index.html). Without them there is nothing safe to draw into.
  if (!['mdlBody', 'mdlTitle', 'mdlMac', 'mdlLead', 'mdlBar', 'mdlStorage', 'mdlNotice', 'mdlGo', 'mdlLater', 'mdlPause', 'mdlTotal', 'mdlDiskLine', 'mdlDiskBar'].every(id => document.getElementById(id))) return;
  const below = !!plan.machine?.below_floor;
  const progressView = M.depth === 'guided' && (modelsActive(plan) || (M.justSubmitted && plan.progress?.state === 'done'));
  page.dataset.depth = M.depth;
  page.dataset.view = progressView ? 'progress' : M.depth;
  document.getElementById('mdlMac').textContent = modelsMacLine(plan);
  document.getElementById('mdlBackSlot')?.replaceChildren();
  if (progressView) modelsRenderProgress(plan);
  else if (M.depth === 'guided') modelsRenderGuided(plan, below);
  else modelsRenderAll(plan);
  renderModelsDriveRowsSafe(M.depth === 'all');
}
function renderModelsDriveRowsSafe(show) {
  const row = document.querySelector('#modelsPage .models-drive-row');
  if (!row) return;
  if (show && typeof renderModelsDriveRows === 'function') renderModelsDriveRows();
  else row.hidden = true;
}
function modelsMacLine(plan) {
  const m = plan.machine || {};
  const bits = [];
  if (m.chip) bits.push(m.chip);
  bits.push(T('choose.mac_memory', '{gb} GB memory', {gb: modelChoiceNum(m.ram_gb || plan.ram_gb || 0, 0)}));
  if (m.free != null) bits.push(T('choose.mac_free', '{size} free on {drive}', {size: modelChoiceBytes(m.free), drive: m.drive || T('choose.this_mac_title', 'This Mac')}));
  return bits.join(' · ');
}

// What a set of rows takes on the disk, the server's way: each download once, plus the
// app's runtime packages when anything downloads, plus the reserve kept for your work.
function modelsNeed(plan, ids) {
  const partDisk = plan.part_disk || {};
  const seen = new Set();
  let total = 0, any = false;
  for (const id of ids) {
    const c = modelsCard(plan, id);
    if (!c || c.installed) continue;
    // Hailuo H3's disk follows the option picked (small pack, Compact, Full quality).
    const h3o = id === 'h3' && modelsH3Options(plan).length ? modelsH3Nums(modelsH3Chosen(plan), ids) : null;
    if (h3o && h3o.disk_bytes != null) {
      total += Number(h3o.disk_bytes || 0);
      any = any || Number(h3o.download_bytes || 0) > 0;
      for (const part of c.parts || []) seen.add(part);
      // Full quality / Full precision include the 28.2 GB H3 text encoder; the ready-made packs
      // (Compact, Smallest) do not, so H3 pictures ticked too still counts it.
      if (!['small', 'q4'].includes(h3o.id)) seen.add('h3_text');
      continue;
    }
    for (const part of c.parts || [id]) {
      if (seen.has(part)) continue;
      seen.add(part);
      total += Number(partDisk[part] || 0);
    }
    any = any || Number(c.bytes || 0) > 0;
  }
  // Runtime packages live on the app's drive: they count here only when that is also the
  // models' drive (plan.runtime_shared), and only when something downloads, like quote().
  const shared = plan.runtime_shared !== false;
  return total + (any && shared ? Number(partDisk.runtime || 0) : 0) + Number(plan.reserve || 15e9);
}
function modelsFree(plan) {
  const chosen = modelsChosenDrive(plan);
  if (chosen && chosen.free != null) return chosen.free;
  return plan.machine?.free ?? null;
}
// One status per row, from the server's fit_row: ok | tight | no (memory) | disk | installed.
function modelsRowStatus(row) {
  const f = row.fit_row || {};
  if (row.installed || row.state === 'installed') return 'installed';
  if (f.status === 'no' || row.fits === false) return 'no';
  // The server sizes 'disk' against the drive the models are on now; when the Mac app has
  // another drive picked for them, that drive's room decides (the server checks again).
  if (f.status === 'disk' && !modelsElsewhere()) return 'disk';
  if (row.enabled === false) return 'off';
  if (f.status === 'tight') return 'tight';
  return 'ok';
}
function modelsStatusText(row, st) {
  const f = row.fit_row || {};
  if (st === 'no') {
    const need = f.need_ram || row.min_ram_gb;
    if (f.ram_measured || (row.ram_measured && need === row.min_ram_gb)) {
      return T('models.ram_measured', 'Needs a {gb} GB Mac, measured', {gb: modelChoiceNum(need, 0)});
    }
    return need ? T('models.needs_memory', 'Needs {gb} GB of memory', {gb: modelChoiceNum(need, 0)}) : T('choose.st_cannot_plain', 'Cannot run on this Mac');
  }
  if (st === 'disk') return T('models.needs_space_free_up', 'Free up {size} to download', {size: modelChoiceBytes(f.short_bytes)});
  if (st === 'off') {
    // An add-on for Hailuo H3 waits for Hailuo H3 itself; say that, not "unavailable".
    if (row.base === 'h3' && !modelsCard(M.plan, 'h3')?.installed) return T('models.needs_h3', 'Download {model} first', {model: MODELS_NAME.h3});
    // The installer's own reason, in words (29 Nov 2026: "Installer unavailable in this
    // setup" was shown to a Pro member whose Pro was not switched on in the app).
    const reason = modelsOffReason(row);
    if (reason) return reason;
    return T('choose.unavailable', 'Installer unavailable in this setup');
  }
  if (st === 'tight') return T('models.tight', 'Works best with other apps closed');
  return '';
}
// ---- Pro on a row (owner, 30 Nov 2026: "they should be clickable and maybe also spin a little bit. A subtle way.")
// The "Pro" tag is a door to the short Pro window, opened at that feature, wearing a slow, faint copy of the
// Get Pro button's travelling ring (still under reduced motion). Counted as pro_click with fixed words:
// where models_tag (the tag) or models_row (the row's "See what Pro adds"), action open.
const MODELS_PRO_PERK = {'feature:h3_refs': 'h3-references'};
function modelsProPerk(row) { return MODELS_PRO_PERK[row && row.id] || String((row && row.id) || '').replace(/^feature:/, '').replace(/_/g, '-'); }
function modelsOpenPro(opener, row, where) {
  if (document.documentElement.dataset.pro && typeof openYourPro === 'function') {
    openYourPro({currentTarget: opener, target: opener, preventDefault() {}, stopPropagation() {}});
    return;
  }
  if (typeof openProModal !== 'function') return;
  const perk = modelsProPerk(row);
  const door = perk ? 'chip.' + perk : where;
  const label = (row && (row.displayName || row.name)) || '';
  openProModal(opener, where, null, door, label);
}
function modelsProTag(row) {
  const b = modelsEl('button', 'mdl-pro is-door');
  b.type = 'button';
  b.setAttribute('aria-haspopup', 'dialog');
  b.innerHTML = '<span class="mdl-pro-spin" aria-hidden="true"></span><span class="mdl-pro-fill" aria-hidden="true"></span>';
  b.append(modelsEl('span', 'mdl-pro-word', 'Pro'));
  b.title = T('models.pro_tag_title', 'Part of Pro. See what Pro adds');
  b.setAttribute('aria-label', T('models.pro_tag_aria', '{name} is part of Pro. See what Pro adds', {name: row.displayName || row.name}));
  b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); modelsOpenPro(b, row, 'models_tag'); });
  return b;
}
// The row's quiet action where it used to say "Pro is not switched on in this app" (a dead end).
function modelsProAction(row) {
  const b = modelsEl('button', 'mdl-link mdl-pro-act', T('models.see_pro', 'See what Pro adds'));
  b.type = 'button';
  b.setAttribute('aria-haspopup', 'dialog');
  b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); modelsOpenPro(b, row, 'models_row'); });
  return b;
}
// Why an add-on cannot download here, from its installer's own status reason.
function modelsOffReason(row) {
  switch (row.reason) {
    case 'pro_required': return T('models.off_pro_short', 'Part of Pro');
    case 'pro_setup': return T('models.off_pro_setup', 'Pro is still setting up. Quit and reopen Phosphene if this stays.');
    case 'decoder_missing': return T('models.needs_first', 'Download {model} first', {model: MODELS_PH3});
    case 'h3_full_needed': {
      const up = row.h3_full_upgrade || {};
      const dl = Math.round(up.download_gb || 70), disk = Math.round(up.disk_need_gb || 54);
      const version = modelsH3OptionName(row.h3_pack === 'small' ? 'small' : 'q4');
      return T('models.needs_h3_full', 'Needs the full {model} ({dl} GB more download, {disk} GB free disk). Your {version} install cannot run it.', {model: MODELS_NAME.h3, dl, disk, version});
    }
    case 'h3_missing': return T('models.needs_h3', 'Download {model} first', {model: MODELS_NAME.h3});
    case 'runner': case 'runner_too_old': case 'engine_too_old':
      return T('models.off_update', 'Needs a newer {model}. Update Phosphene.', {model: MODELS_NAME.h3});
    case 'not_in_this_install': return T('models.off_not_here', 'Not part of this version of Phosphene.');
    default: return '';
  }
}
// The disk line under "Free up …": why the number is more than size minus free space.
function modelsDiskWhy(row) {
  const f = row.fit_row || {};
  const size = Number(row.size || row.bytes || 0);
  const reserve = Number(M.plan?.reserve || 15e9);
  if (!size || !f.short_bytes) return '';
  return T('models.needs_space_why', '{size} download, plus {reserve} kept free for your videos.', {size: modelChoiceBytes(size), reserve: modelChoiceBytes(reserve)});
}

// ------------------------------------------------ the guided version (first run)

function modelsRenderGuided(plan, below) {
  const body = document.getElementById('mdlBody');
  document.getElementById('mdlTitle').textContent = T('choose.pick_title', 'What do you want to make?');
  const lead = document.getElementById('mdlLead');
  lead.hidden = false;
  lead.textContent = below
    ? T('models.below_lead', 'This Mac has {gb} GB of memory. Phosphene’s models need {floor} GB or more, so there is nothing this Mac can download.', {gb: modelChoiceNum(plan.machine?.ram_gb || 0, 0), floor: modelChoiceNum(plan.recommendation?.floor_gb || 16, 0)})
    : modelsHasPicBeforeVideo(plan)
      ? T('models.pic_first_lead', 'Your picture model downloads first so you can make your first picture while video keeps downloading.')
    : modelsFastFirst(plan) && M.sel.has('ltx') && M.sel.has('h3')
      ? T('models.ff_lead', 'Both video models run on this Mac. LTX-2.5 downloads first, so your first video can start while Hailuo H3 keeps downloading.')
    : T('models.guided_lead', 'Tick what you want. Each one is already set to the version that runs best on this Mac.');
  document.getElementById('mdlStorage').hidden = true;
  document.getElementById('mdlNotice').hidden = true;

  const rows = (plan.makes || []).map(m => modelsCard(plan, m.id)).filter(Boolean);

  const free = modelsFree(plan);
  const needSel = modelsNeed(plan, [...M.sel]);
  // Tiles, grouped as Video, Image and Audio models, side by side: the whole choice fits on
  // one screen (owner, 26 Nov 2026: "square thingies so you can fit more").
  const list = modelsEl('div', 'mdl-sections mdl-first');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-labelledby', 'mdlTitle');
  for (const kind of ['video', 'image', 'audio']) {
    const mine = rows.filter(c => (MODELS_KIND[c.id] || 'video') === kind);
    if (!mine.length) continue;
    const sec = modelsEl('section', 'mdl-section');
    sec.dataset.kind = kind;
    sec.style.setProperty('--n', mine.length);
    sec.style.setProperty('--span', Math.min(mine.length, 3));
    const h = modelsEl('h2', 'mdl-section-title', modelsGroupName(kind)); h.id = 'mdlKind-' + kind;
    sec.setAttribute('aria-labelledby', h.id);
    const grid = modelsEl('div', 'mdl-tiles');
    // Every card is the same size (30 Nov 2026); Hailuo H3 leads by being first, its badge and its edge.
    for (const c of mine) {
      const st = modelsRowStatus(c);
      const on = M.sel.has(c.id);
      // A model that alone fits, but not beside what is ticked: say so instead of letting a
      // tick turn Download off.
      let noRoom = !on && st !== 'no' && st !== 'disk' && st !== 'installed' && free != null
        && modelsNeed(plan, [...M.sel, c.id]) > free && needSel <= free;
      // Quick first: LTX-2.5 beside a ticked Hailuo H3 whose pack the server can still shrink to fit.
      if (noRoom && c.id === 'ltx' && M.sel.has('h3') && M.sel.size === 1 && modelsFastFirst(plan) && modelsRoomForBoth(plan, free)) noRoom = false;
      grid.append(modelsTile(c, plan, {pick: true, st, on, noRoom}));
    }
    sec.append(h, grid);
    list.append(sec);
    if (kind === 'video') { const pack = modelsH3PackRow(plan); if (pack) list.append(pack); }
  }
  // Equal heights: when any card carries a note line, every card keeps room for one.
  if ([...list.querySelectorAll('.mdl-tile .mdl-note')].some(n => n.textContent.trim())) list.classList.add('has-notes');
  // When space is the limit, that is the first thing to read: the sentence sits above the rows.
  const parts = [];
  const space = modelsSpacePanel(plan, free);
  const fact = space ? '' : modelsDiskFact(plan, rows, free);
  if (space) parts.push(space);
  else if (fact) parts.push(modelsEl('p', 'mdl-fact', fact));
  parts.push(list);
  if (!fact && !below) {
    // A Mac with room for everything it can run: say so, and take them all in one click.
    const open = rows.filter(c => !['no', 'off', 'disk', 'installed'].includes(modelsRowStatus(c)) && (!modelsQuiet(c) || M.sel.has(c.id)));
    if (open.length > 1 && open.some(c => !M.sel.has(c.id)) && free != null && modelsNeed(plan, open.map(c => c.id)) <= free && !plan.running) {
      const room = modelsEl('p', 'mdl-room');
      const hasH3 = open.some(x => x.id === 'h3') || !!modelsCard(plan, 'h3')?.installed;
      const bytes = open.reduce((n, c) => n + Number(
        c.id === 'h3' && modelsH3Options(plan).length ? modelsH3RoomBytes(plan, open)
        : c.id === 'pictures' && hasH3 && c.shares_h3 && c.extra_bytes != null ? c.extra_bytes
        : c.bytes || 0), 0);
      // With a Qwen model left out of "all", name the ones meant instead of a count that does not match the cards.
      const allOfThem = open.length === rows.filter(c => !['no', 'off', 'disk', 'installed'].includes(modelsRowStatus(c))).length;
      room.append(document.createTextNode((allOfThem
        ? T('models.room_all', 'There is room for all {n} of them ({size}).', {n: open.length, size: modelChoiceBytes(bytes)})
        : T('models.room_these', 'There is room for {names} ({size}).', {names: modelsList(open.map(c => modelsLabel(c.id, plan, true))), size: modelChoiceBytes(bytes)})) + ' '));
      const all = modelsEl('button', 'mdl-link', T('models.tick_all', 'Tick all {n}', {n: open.length}));
      all.type = 'button';
      all.addEventListener('click', () => { M.touched = true; open.forEach(c => M.sel.add(c.id)); modelsRefresh(); });
      room.append(all);
      parts.push(room);
    }
  }
  const more = modelsEl('p', 'mdl-more');
  const all = modelsEl('button', 'mdl-link mdl-more-btn', T('models.every', 'Every model and version'));
  all.type = 'button';
  all.addEventListener('click', () => { M.depth = 'all'; modelsRefresh(); document.getElementById('mdlWrap').scrollTop = 0; });
  more.append(all, modelsEl('span', '', T('models.every_line', 'Other versions, add-ons and community models.')));
  parts.push(more);
  if (!below) parts.push(modelsWhere(plan));
  body.replaceChildren(...parts);
  modelsRenderBarGuided(plan, below);
}

// One model as a tile: its sample, its own name and version, what it makes, the numbers
// that decide (download, memory on the full page, a 5-second clip), and one line only when
// something is not plain (tight memory, cannot run, no room). The first run ticks tiles; the
// full page gives each tile its own buttons.
function modelsTile(c, plan, opts = {}) {
  const words = modelsWords();
  const w = words[c.id] || [c.id, ''];
  const [model, version] = modelsNameOf(c);
  const st = opts.st || modelsRowStatus(c);
  const on = !!opts.on, noRoom = !!opts.noRoom;
  const f = c.fit_row || {};
  const state = c.state || (c.installed ? 'installed' : 'not_installed');
  const tile = modelsEl('div', 'mdl-tile');
  tile.dataset.id = c.id;
  const h3 = c.id === 'h3' ? modelsH3Offer(plan) : {};
  // No badge or edge on a card without room (16 Dec 2026), on this drive or the one picked instead.
  const h3Room = st !== 'disk' && !(c.id === 'h3' && opts.pick && modelsElsewhere() && modelsFree(plan) != null
    && !c.installed && modelsNeed(plan, ['h3']) > modelsFree(plan));
  if (h3.first && h3Room) tile.classList.add('is-best');
  tile.dataset.st = noRoom ? 'noroom' : st;
  tile.dataset.state = state;
  tile.style.setProperty('--hue', MODELS_HUE[c.id] || 'var(--site-violet)');
  if (c.path && !opts.pick) tile.title = c.path;
  const nameId = 'mdlName-' + c.id;
  const media = modelsThumb(c.id, model);
  media.classList.add('mdl-tile-media');
  tile.append(media);
  if (opts.pick) {
    const pick = modelsEl('span', 'mdl-pick');
    if (st === 'installed') pick.append(modelsEl('span', 'mdl-done-mark'));
    else {
      const canTick = !plan.running && !noRoom && !['no', 'disk', 'off', 'installed'].includes(st);
      const input = document.createElement('input');
      input.type = 'checkbox'; input.className = 'mdl-check'; input.value = c.id;
      input.checked = on;
      input.disabled = !canTick && !on;
      input.setAttribute('aria-labelledby', nameId);
      input.setAttribute('aria-describedby', 'mdlNote-' + c.id);
      input.addEventListener('change', () => {
        M.touched = true;
        if (input.checked) M.sel.add(c.id); else M.sel.delete(c.id);
        modelsRefresh();
      });
      pick.append(input, modelsEl('span', 'mdl-box'));
    }
    tile.append(pick);
    tile.classList.toggle('is-on', on);
    // The whole tile is the tick's target (the sample's play button keeps its own click).
    tile.addEventListener('click', ev => {
      const input = tile.querySelector('.mdl-check');
      if (!input || input.disabled || ev.target === input || ev.target.closest('button, a')) return;
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
    });
  }
  const body = modelsEl('div', 'mdl-tile-body');
  const title = modelsEl('div', 'mdl-tile-title');
  const name = modelsEl('strong', 'mdl-tile-name', model); name.id = nameId;
  title.append(name);
  const h3opt = h3.first ? modelsH3Chosen(plan) : null;
  const h3many = h3opt && modelsH3Options(plan).length > 1 && !(c.installed || state === 'installed');
  // First run (owner, 30 Nov 2026: "harmonize the thing"): every card is the same size; Hailuo H3's pack choice and
  // its numbers sit in one row under the grid (modelsH3PackRow), and the card names the pack picked.
  const packRow = !!(opts.pick && h3many);
  if (packRow) title.append(modelsEl('span', 'mdl-ver', modelsH3OptionName(h3opt.id)));
  else if (version && !h3many) title.append(modelsEl('span', 'mdl-ver', version));
  // Quick-first Macs keep Hailuo H3's badge even when only LTX-2.5 fits the disk today (it is still the hero).
  if (h3.first && h3Room && (h3.recommended || (opts.pick && modelsFastFirst(plan)))) title.append(modelsEl('span', 'mdl-badge is-best', T('models.best_for_mac', 'Best for this Mac')));
  // Picture-first / quick-first badge: whichever selected model downloads first carries the badge.
  const firstDl = opts.pick ? modelsFirstDownloadId(plan) : '';
  if (opts.pick && on && firstDl && c.id === firstDl) title.append(modelsEl('span', 'mdl-badge is-first', T('models.ff_badge', 'Downloads first')));
  else if (opts.pick && c.id === 'ltx' && on && M.sel.has('h3') && modelsFastFirst(plan) && !firstDl) title.append(modelsEl('span', 'mdl-badge is-first', T('models.ff_badge', 'Downloads first')));
  body.append(title, modelsEl('p', 'mdl-what', w[1]));
  if (h3many && !packRow) { const picker = modelsH3OptionPicker(plan); if (picker) body.append(picker); }
  if (packRow) { /* the pack lines live in the row under the grid */ }
  else if (h3opt && h3opt.id === 'small' && !(c.installed || state === 'installed')) {
    body.append(modelsEl('p', 'mdl-opt-line', modelsH3SmallLine(plan)));
    const rl = modelsH3ReaderLine(h3opt);
    if (rl) body.append(modelsEl('p', 'mdl-opt-line is-sub', rl));
    const pl = modelsH3SmallPicturesLine();
    if (pl) body.append(modelsEl('p', 'mdl-opt-line is-sub', pl));
  }
  if (!packRow && h3opt && h3opt.id === 'q4' && !(c.installed || state === 'installed')) {
    body.append(modelsEl('p', 'mdl-opt-line', modelsH3Q4Line(plan)));
  }
  const h3n = h3opt ? modelsH3Nums(h3opt) : null;
  const facts = modelsEl('dl', 'mdl-facts');
  const fact = (label, value, cls = '') => {
    const d = modelsEl('div', cls);
    d.append(modelsEl('dt', '', label));
    const dd = modelsEl('dd', '', value);
    d.append(dd); facts.append(d); return dd;
  };
  const installed = c.installed || state === 'installed';
  const own = (f.needs || []).length ? (c.own_bytes ?? c.bytes) : c.bytes;
  // H3 Image beside the Hailuo H3 download ticked (or here): only what it adds (owner, 30 Nov 2026: "shares
  // files with Hailuo H3" with the real extra GB). Shared files are counted once, by the server (extra_bytes).
  const h3c = c.id === 'pictures' && c.extra_bytes != null ? modelsCard(plan, 'h3') : null;
  const besideH3 = !!(h3c && (M.sel.has('h3') || h3c.installed));
  if (installed && c.disk_bytes) fact(T('models.on_disk', 'On disk'), modelChoiceBytes(c.disk_bytes));
  else if (!installed && besideH3) {
    const dd = fact(T('models.col_size', 'Download'), modelChoiceBytes(c.extra_bytes));
    if (c.shares_h3) dd.append(modelsEl('small', 'mdl-est', T('models.beside_h3', 'beside {model}', {model: MODELS_NAME.h3})));
    if (c.edit_text_bytes) dd.title = T('models.pictures_edit_once', 'Editing your own pictures requires a one-time {size} download.', {size: modelChoiceBytes(c.edit_text_bytes)});
  } else if (!installed) {
    const dd = fact(T('models.col_size', 'Download'), h3n ? modelChoiceBytes(h3n.download_bytes || own) : (f.needs || []).length ? T('choose.size_more', '{size} more', {size: modelChoiceBytes(own)}) : modelChoiceBytes(own));
    const alt = h3n && !packRow ? modelsH3SmallWithLtx(h3opt, h3n) : '';
    if (alt) dd.append(modelsEl('small', 'mdl-est', alt));
  }
  const dlS = h3n && h3n.download_s != null ? h3n.download_s : h3.download_s;
  if (h3.first && !installed && dlS && !packRow) fact(T('models.col_dl_time', 'Download time'), modelsDownloadTime(dlS, h3.mbps));
  // The two numbers people decide on (owner, 29 Nov 2026): the free space setup needs, and
  // what stays once it is done. Both from the server (plan.h3_offer options), never typed here.
  if (h3n && !installed && h3n.need_free_bytes && !packRow) fact(T('models.col_need_free', 'Free space needed'), modelChoiceBytes(h3n.need_free_bytes));
  // Any download that shrinks once set up (Hailuo H3 clears its build copy, the picture pack is
  // converted shard by shard) says what stays: the card's kept_bytes, from install_components.json.
  // On the first run's equal cards only the download and the clip time show; the rest is in the pack row.
  const keptNow = h3n ? h3n.kept_bytes : c.kept_bytes;
  if (!installed && keptNow && !opts.pick && (h3n || keptNow !== (c.bytes || 0))) fact(T('models.col_kept', 'Stays on disk'), modelChoiceBytes(keptNow));
  // The picture pack is converted shard by shard: on its first-page card what stays matters as much as the download.
  else if (!installed && opts.pick && c.id === 'pictures' && c.kept_bytes) {
    // Beside Hailuo H3 with shared files, only the picture pack stays on top (the shared files are Hailuo's).
    fact(T('models.col_kept', 'Stays on disk'), modelChoiceBytes(besideH3 && c.shares_h3 && c.kept_extra_bytes ? c.kept_extra_bytes : c.kept_bytes));
  }
  if (!opts.pick) {
    const need = f.need_ram || c.min_ram_gb;
    if (need) fact(T('models.col_memory', 'Memory'), T('choose.gb', '{n} GB', {n: modelChoiceNum(need, 0)}), st === 'no' ? 'is-short' : '');
  }
  // The measured times are the Compact engine's; the small pack renders at the same speed
  // (same_speed, from the server); Full quality has none of its own yet.
  const tc = h3opt && !h3opt.same_speed ? null : modelsTimeCell(f.time);
  // Every video model's time is a normal 5-second clip (30 Nov 2026: "draft" read as Pro's Fast draft).
  const timeLabel = T('models.col_time', '5-second clip');
  if (tc) {
    const dd = fact(timeLabel, tc.span, 'is-time');
    dd.title = tc.title;
    const est = modelsTimeNote(tc);
    if (est) dd.append(modelsEl('small', 'mdl-est', est));
  } else if (MODELS_KIND[c.id] === 'video' && !['no', 'disk', 'off', 'installed'].includes(st)) {
    fact(timeLabel, T('models.not_measured', 'not measured yet'), 'is-none is-time');
  }
  body.append(facts);
  const note = modelsEl('p', 'mdl-note');
  note.id = 'mdlNote-' + c.id;
  if (opts.pick) {
    if (st === 'installed') note.textContent = T('center.installed', 'Installed');
    else if (noRoom) note.textContent = T('models.no_room', 'No room beside what you ticked');
    else note.textContent = modelsStatusText(c, st);
    const _isEightGbLtx = c.id === 'ltx'
      && Number(plan.machine?.ram_gb || plan.ram_gb || 0) > 0
      && Number(plan.machine?.ram_gb || plan.ram_gb || 0) <= 10
      && Number(plan.recommendation?.floor_gb || 16) <= 8
      && !['no', 'disk', 'installed'].includes(st);
    if (_isEightGbLtx) {
      note.textContent = T('models.eight_gb_video_note', 'Short clips (640x384, up to 3 s). Quit other apps before making video on 8 GB.');
    }
    if (h3.slow_chip && !noRoom && !['no', 'disk', 'installed'].includes(st)) { note.textContent = modelsH3SlowLine(); note.classList.add('is-plain'); }
    body.append(note);
    if (c.id === 'h3' && !packRow) { const q = modelsQuickTest(plan, true); if (q) body.append(q); }
  } else {
    body.append(modelsStateLine(c, st, state), modelsRowActions({...c, kind: 'queue', name: model}, plan, st));
  }
  if (c.setup_disk) body.append(modelsEl('span', 'mdl-note', T('ace.space', 'Allow {size} free.', {size: modelChoiceBytes(c.setup_disk)})));
  tile.append(body);
  return tile;
}

// The sample: a still made by the model, or (songs, voices) a still made with our own picture model with the sound
// sample's play button over it (owner, 30 Nov 2026: the audio cards looked empty with only a waveform).
// MODELS_WAVE stays for the narrow rows that have no room for a picture.
const MODELS_SOUND_PIC = {music: '/webapp/media/choose/music.webp', voice: '/webapp/media/choose/voice.webp'};
function modelsThumb(id, engine) {
  if (id === 'ace_music') return modelsThumbIcon('music');
  if (id === 'ideogram46' || id === 'z_image') return modelsThumbIcon('images');
  const thumb = modelsEl('span', 'mdl-thumb');
  if (MODELS_SOUND_PIC[id]) {
    thumb.classList.add('is-sound-pic');
    const img = document.createElement('img');
    img.src = MODELS_SOUND_PIC[id]; img.alt = ''; img.decoding = 'async'; img.loading = 'lazy';
    const play = modelsEl('button', 'mdl-play'); play.type = 'button';
    play.setAttribute('aria-label', T('choose.play_sample', 'Play a sample made with {model}', {model: engine || id}));
    play.title = T('models.sample_by', 'Sample made with {model}', {model: engine || id});
    play.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); modelsPlay(id, play); });
    thumb.append(img, play);
  } else if (MODELS_WAVE[id]) {
    thumb.classList.add('is-sound');
    const wave = modelsEl('span', 'mdl-wave');
    for (const v of MODELS_WAVE[id].filter((_, i) => i % 2 === 0)) { const bar = document.createElement('i'); bar.style.setProperty('--v', v); wave.append(bar); }
    const play = modelsEl('button', 'mdl-play'); play.type = 'button';
    play.setAttribute('aria-label', T('choose.play_sample', 'Play a sample made with {model}', {model: engine || id}));
    play.title = T('models.sample_by', 'Sample made with {model}', {model: engine || id});
    play.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); modelsPlay(id, play); });
    thumb.append(wave, play);
  } else {
    const img = document.createElement('img');
    img.src = '/webapp/media/choose/' + (id === 'ltx_q8' ? 'ltx' : id) + '.webp';
    img.alt = ''; img.decoding = 'async'; img.loading = 'lazy';
    thumb.title = T('models.sample_by', 'Sample made with {model}', {model: engine || id});
    thumb.append(img);
  }
  return thumb;
}
function modelsPlay(id, button) {
  const src = '/webapp/media/choose/' + id + '.m4a';
  if (M.audio && M.audioId === id && !M.audio.paused) { M.audio.pause(); return; }
  if (M.audio) M.audio.pause();
  document.querySelectorAll('.mdl-play.is-playing').forEach(b => b.classList.remove('is-playing'));
  M.audio = new Audio(src);
  M.audioId = id;
  button.classList.add('is-playing');
  M.audio.addEventListener('ended', () => button.classList.remove('is-playing'));
  M.audio.addEventListener('pause', () => button.classList.remove('is-playing'));
  M.audio.play().catch(() => button.classList.remove('is-playing'));
}

// The disk truth in one sentence, only when space is the limit (owner: "your Mac can run all
// of these; your disk has room for these two"), never a silent smaller recommendation.
// Qwen models are offered, never promoted (owner, 30 Nov 2026: "we don't want to push too much for Qwen"): never
// pre-ticked (data/model_fit.json sets), never named in the "has room for" line, not in "Tick all".
function modelsQuiet(c) {
  const [model] = modelsNameOf(c || {});
  return /qwen/i.test(model + ' ' + String((c && c.fit_row && c.fit_row.engine) || ''));
}
// Low disk (owner, 16 Dec 2026): the model the chooser recommends does not fit the free space.
// It stays the recommendation, said plainly with how much to free and three ways out (macOS
// Storage settings, check again, another drive), instead of a picture model pre-ticked in its
// place. The set that fits today is offered as one click ("meanwhile"), never pre-ticked.
const MODELS_STORAGE_URL = 'x-apple.systempreferences:com.apple.settings.Storage';
function modelsSpacePanel(plan, free) {
  const rec = plan.recommendation || {};
  if (rec.kind !== 'no_space' || plan.machine?.below_floor || plan.running || free == null) return null;
  // Video only: an 8 GB Mac short of room for its picture model keeps the plain sentence.
  const open = (rec.ids || []).filter(id => modelsCard(plan, id) && !modelsCard(plan, id).installed);
  const ids = open.filter(id => MODELS_KIND[id] === 'video' || modelsCard(plan, id).fit_row?.group === 'video');
  if (!ids.length) return null;
  // Sized against the drive the models go to (the Mac app may have picked another one), for
  // the video models it names (a picture model in the same set is the separate one-click offer).
  const need = modelsNeed(plan, ids);
  const short = need - free;
  if (short <= 0) return null;
  const box = modelsEl('div', 'mdl-space');
  box.id = 'mdlSpace';
  box.setAttribute('role', 'status');
  const names = modelsList(ids.map(id => modelsLabel(id, plan, true)));
  box.append(modelsEl('p', 'mdl-space-title', T('models.space_title', 'Free up {size} to download {name}', {size: modelChoiceBytes(short), name: names})));
  box.append(modelsEl('p', 'mdl-space-line', T('models.space_line', 'Your Mac can run it. {drive} has {free} free; {name} needs {need} free while it downloads and sets up, including room for what you make.', {drive: modelsDriveName(modelsChosenDrive(plan)), free: modelChoiceBytes(free), name: names, need: modelChoiceBytes(need)})));
  const acts = modelsEl('div', 'mdl-space-acts');
  const btn = (text, cls, fn) => { const b = modelsEl('button', 'ghost-btn mdl-btn ' + cls, text); b.type = 'button'; b.addEventListener('click', fn); acts.append(b); return b; };
  btn(T('models.space_storage', 'Open Storage settings'), 'is-download', () => modelsOpenStorage());
  btn(T('models.space_check', 'Check again'), 'is-check', () => { M.defaulted = false; modelsRefresh(); });
  const drives = plan.drives || [];
  if (drives.length > 1 && modelsCanPickDrives(plan)) {
    btn(T('models.space_drive', 'Use another drive'), 'is-drive', () => {
      M.whereOpen = true; modelsRender(M.plan);
      document.querySelector('#modelsPage .mdl-where')?.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    });
  }
  box.append(acts);
  const mw = rec.meanwhile;
  const mwIds = (mw && Array.isArray(mw.ids) ? mw.ids : []).filter(id => modelsTickable(modelsCard(plan, id)));
  if (mwIds.length && !mwIds.every(id => M.sel.has(id)) && modelsNeed(plan, [...new Set([...M.sel, ...mwIds])]) <= free) {
    const line = modelsEl('p', 'mdl-space-meanwhile');
    line.append(document.createTextNode(T('models.space_meanwhile', 'Or start with what fits today:') + ' '));
    const mwNames = modelsList(mwIds.map(id => modelsLabel(id, plan, true)));
    const mwBytes = Number(mw.total_bytes || 0);
    // Already in the download cache (nothing left to fetch): the name alone, never "(0 GB)".
    const pick = modelsEl('button', 'mdl-link', mwBytes > 0 ? T('models.space_meanwhile_pick', '{names} ({size})', {names: mwNames, size: modelChoiceBytes(mwBytes)}) : mwNames);
    pick.type = 'button';
    pick.addEventListener('click', () => { M.touched = true; mwIds.forEach(id => M.sel.add(id)); modelsRefresh(); });
    line.append(pick);
    box.append(line);
  }
  return box;
}
async function modelsOpenStorage() {
  try {
    const r = await fetch('/external/open', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'url=' + encodeURIComponent(MODELS_STORAGE_URL)});
    if (r.ok) return;
  } catch (_) {}
  phosToast(T('models.space_storage_manual', 'Open System Settings, then General > Storage.'));
}

function modelsDiskFact(plan, rows, free) {
  if (free == null || plan.machine?.below_floor) return '';
  const open = rows.filter(c => !c.installed);
  const runs = open.filter(c => !['no', 'off'].includes(modelsRowStatus(c)));
  if (!runs.length) return '';
  if (modelsNeed(plan, runs.map(c => c.id)) <= free) return '';
  // What fits together: what is ticked (when it fits), then the rest in row order.
  const room = [];
  const loud = runs.filter(c => !modelsQuiet(c) || M.sel.has(c.id));
  for (const c of [...loud.filter(c => M.sel.has(c.id)), ...loud.filter(c => !M.sel.has(c.id))]) {
    if (modelsNeed(plan, [...room, c.id]) <= free) room.push(c.id);
  }
  const canRun = runs.length === rows.length
    ? T('models.runs_all', 'Your Mac can run all {n} of these.', {n: runs.length})
    : T('models.runs_some', 'Your Mac can run {n} of these {total}.', {n: runs.length, total: rows.length});
  if (!room.length) {
    const smallest = runs.slice().sort((a, b) => modelsNeed(plan, [a.id]) - modelsNeed(plan, [b.id]))[0];
    return canRun + ' ' + T('models.room_none', 'The disk is too full for any of them: {name} needs {size} more free space.', {name: modelsLabel(smallest.id, plan, true), size: modelChoiceBytes(modelsNeed(plan, [smallest.id]) - free)});
  }
  return canRun + ' ' + T('models.room_some', 'The disk has room for {names}.', {names: modelsList(room.map(id => modelsLabel(id, plan, true)))});
}

// Where the downloads go: one line; the Mac app can change it (its drive tiles fold out).
function modelsWhere(plan) {
  const box = modelsEl('div', 'mdl-where');
  const chosen = modelsChosenDrive(plan);
  const line = modelsEl('p', 'mdl-where-line');
  if (plan.host !== 'mac') {
    line.textContent = T('models.where_pinokio', 'Models are saved inside Pinokio’s folder on {drive}.', {drive: modelsDriveName(chosen)});
    box.append(line);
    return box;
  }
  line.append(document.createTextNode(T('models.where_mac', 'Saving to {drive}', {drive: modelsDriveName(chosen)}) + (chosen && chosen.free != null ? ' · ' + T('choose.free_only', '{free} free', {free: modelChoiceBytes(chosen.free)}) : '')));
  const drives = plan.drives || [];
  const rec = plan.recommend || {};
  const open = M.whereOpen || rec.kind === 'move' || rec.kind === 'missing' || !!M.moveNote;
  if (drives.length > 1 && modelsCanPickDrives(plan)) {
    const ch = modelsEl('button', 'mdl-link', open ? T('models.where_done', 'Done') : T('models.where_change', 'Change'));
    ch.type = 'button';
    ch.setAttribute('aria-expanded', open ? 'true' : 'false');
    ch.addEventListener('click', () => { M.whereOpen = !open; modelsRender(M.plan); });
    line.append(document.createTextNode(' · '), ch);
  }
  box.append(line);
  if (open) {
    box.append(modelsEl('p', 'mdl-where-advice', modelsAdvice(plan)));
    const tiles = modelsEl('div', 'mdl-drives');
    tiles.setAttribute('role', 'radiogroup');
    tiles.setAttribute('aria-label', T('models.where_label', 'Where models are saved'));
    tiles.append(...drives.map(d => modelsDriveTile(d, plan)));
    box.append(tiles);
  }
  const note = M.moveNote
    || (plan.host === 'mac' && !modelsCanMove() && drives.length > 1 ? T('settings.to_keep_models_on_an', 'To keep models on an external drive: in the menu bar, choose Phosphene > Settings… (⌘,). ') : '');
  if (note) { const n = modelsEl('p', 'mdl-where-note' + (M.moveNote && !M.moveOk ? ' is-warn' : ''), note); n.id = 'mdlDriveNote'; box.append(n); }
  return box;
}

// What the ticked models leave on the disk once set up (Hailuo H3 clears its build copy, so
// that is less than the download; Full quality keeps it). The old line subtracted the download
// and said "175 GB stays free" where 194 GB does (owner, 29 Nov 2026: accurate numbers).
function modelsKeptTotal(plan, ids) {
  const hasH3 = ids.includes('h3') || !!modelsCard(plan, 'h3')?.installed;
  return ids.reduce((n, id) => {
    const c = modelsCard(plan, id) || {};
    if (id === 'h3' && modelsH3Offer(plan).first) return n + Number(modelsH3Nums(modelsH3Chosen(plan)).kept_bytes || c.bytes || 0);
    if (id === 'pictures' && hasH3 && c.shares_h3 && c.kept_extra_bytes) return n + Number(c.kept_extra_bytes);
    return n + Number(c.kept_bytes || c.bytes || 0);
  }, 0);
}
function modelsRenderBarGuided(plan, below) {
  const bar = document.getElementById('mdlBar');
  bar.hidden = false;
  const go = document.getElementById('mdlGo');
  const later = document.getElementById('mdlLater');
  const pause = document.getElementById('mdlPause');
  pause.hidden = true;
  const disk = document.querySelector('#mdlBar .mdl-disk');
  disk.hidden = below;
  later.hidden = false;
  later.textContent = below || plan.progress?.decided ? T('models.close', 'Close') : T('models.later', 'Not now');
  if (below) {
    go.hidden = true;
    modelsSay('');
    return;
  }
  const picked = [...M.sel].filter(id => modelsCard(plan, id) && !modelsCard(plan, id).installed);
  const free = modelsFree(plan);
  const enough = modelsEnough(plan);
  const total = Number(plan.total_bytes || 0);
  document.getElementById('mdlTotal').textContent = picked.length
    ? T('choose.total_short', '{size} to download', {size: modelChoiceBytes(total)})
    : T('models.total_none', 'Nothing ticked');
  const line = document.getElementById('mdlDiskLine');
  if (free == null) line.textContent = '';
  else if (!enough) line.textContent = T('models.short_line', '{short} more than {drive} has free', {short: modelChoiceBytes(Math.max(0, plan.models_need - free)), drive: modelsDriveName(modelsChosenDrive(plan))});
  else line.textContent = T('models.left_after_line', '{left} stays free on {drive} once set up', {left: modelChoiceBytes(Math.max(0, free - modelsKeptTotal(plan, picked))), drive: modelsDriveName(modelsChosenDrive(plan))});
  modelsDiskBar(plan, free, enough);
  // What the button downloads, by name, marked in the brand gradient (owner: say which model).
  const names = document.getElementById('mdlPicked');
  if (names) {
    names.replaceChildren(...picked.map(id => {
      const n = modelsEl('span', 'mdl-picked-name', modelsLabel(id, plan));
      n.style.setProperty('--hue', MODELS_HUE[id] || 'var(--site-violet)');
      return n;
    }));
  }
  go.hidden = false;
  go.disabled = !picked.length || !enough || plan.running || M.moving !== null;
  go.textContent = picked.length > 1
    ? T('models.download_n', 'Download {n} models · {size}', {n: picked.length, size: modelChoiceBytes(total)})
    : picked.length ? T('models.download_one', 'Download · {size}', {size: modelChoiceBytes(total)})
    : T('models.download', 'Download');
  modelsSay(picked.length && !enough ? T('choose.space2', 'Not enough free space. Choose fewer models or another drive.') : '', true);
}

// The disk itself: what you ticked in the brand gradient, the reserve kept for your work,
// and the rest that stays free. Re-divides as you tick.
function modelsDiskBar(plan, free, enough) {
  const bar = document.getElementById('mdlDiskBar');
  bar.replaceChildren();
  bar.classList.toggle('is-over', !enough);
  if (free == null) return;
  const scale = Math.max(free, plan.models_need || 0, 1);
  for (const [id, bytes] of Object.entries(plan.bar_bytes || {})) {
    if (!bytes) continue;
    const seg = modelsEl('i', 'mdl-seg');
    seg.style.setProperty('--w', bytes / scale);
    seg.style.setProperty('--hue', MODELS_HUE[id] || 'var(--site-violet)');
    seg.title = modelsLabel(id, plan) + ' · ' + modelChoiceBytes(bytes);
    bar.append(seg);
  }
  const keep = modelsEl('i', 'mdl-seg is-keep');
  keep.style.setProperty('--w', Math.min(Number(plan.reserve || 15e9), Math.max(0, free - (plan.total_bytes || 0))) / scale);
  keep.title = T('choose.kept_free', 'Kept free for your work');
  bar.append(keep);
}

// ------------------------------------------------ downloads in progress (guided)

function modelsRenderProgress(plan) {
  const items = plan.items || [];
  const st = plan.progress?.state;
  const allDone = st === 'done' || (items.length && items.every(i => i.state === 'done'));
  document.getElementById('mdlTitle').textContent = allDone ? T('choose.ready_title', 'Your models are ready') : T('choose.dl_title', 'Downloading your models');
  const first = items.find(i => i.state !== 'done');
  const firstName = first ? modelsLabel(first.id, plan) : '';
  // Quick first: picture model ready while video keeps downloading, or LTX-2.5 ready while H3 carries on.
  const readyPicItem = !allDone ? items.find(i => ['flux3', 'ideogram46', 'z_image', 'flux2'].includes(i.id) && i.state === 'done') : null;
  const videoPending = !allDone && items.some(i => ['ltx', 'h3'].includes(i.id) && i.state !== 'done');
  const picReady = !!(readyPicItem && videoPending);
  const quickReady = !allDone && plan.fast_first && items.some(i => i.id === 'ltx' && i.state === 'done')
    && items.some(i => i.id === 'h3' && i.state !== 'done');
  const lead = document.getElementById('mdlLead');
  lead.hidden = false;
  lead.textContent = allDone ? T('choose.ready_lead', 'Everything you chose is downloaded. Start making.')
    : st === 'paused' ? T('choose.paused_lead', 'Paused. Finished files are kept; Resume carries on from them.')
    : st === 'failed' ? T('choose.failed_lead', 'A download stopped. Your files are kept. Try again to carry on.')
    : picReady ? T('models.pic_ready_lead', 'Your picture model is ready: make your first picture now while video keeps downloading.')
    : quickReady ? T('models.ff_ready_lead', 'LTX-2.5 is ready: make your first video now. Hailuo H3 keeps downloading, and the Video tab tells you when it is ready.')
    : firstName ? T('models.first_lead', 'You can start making as soon as {what} is ready. Look around meanwhile; the downloads carry on.', {what: firstName}) : '';
  document.getElementById('mdlStorage').hidden = true;
  document.getElementById('mdlNotice').hidden = true;
  const list = modelsEl('ol', 'mdl-items');
  for (const item of items) {
    const li = modelsEl('li', 'mdl-item');
    li.dataset.state = item.state;
    li.style.setProperty('--hue', MODELS_HUE[item.id] || 'var(--site-violet)');
    const card = modelsCard(plan, item.id) || {};
    const name = modelsEl('span', 'mdl-name');
    // The version is Hailuo H3's real pack (Compact / Smallest / Full quality), not the table's name; a space keeps
    // "LTX-2.5 4-bit" two words for screen readers and copy (6 Dec 2026 review read "LTX-2.54-bit").
    const ver = item.id === 'h3' && modelsH3Options(plan).length ? modelsH3VersionLabel(plan) : modelsNameOf(card.id ? card : {id: item.id})[1];
    name.append(modelsEl('strong', '', modelsNameOf(card.id ? card : {id: item.id})[0]), ' ', modelsEl('span', 'mdl-model', ver));
    const pct = item.total ? Math.min(1, item.done / item.total) : (item.state === 'done' ? 1 : 0);
    const bar = modelsEl('span', 'mdl-prog');
    bar.style.setProperty('--p', pct);
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
    bar.setAttribute('aria-label', modelsLabel(item.id, plan));
    const lineEl = modelsEl('span', 'mdl-item-line', modelsItemLine(item));
    const body = modelsEl('span', 'mdl-item-body');
    body.append(name, bar, lineEl);
    li.append(modelsThumb(item.id, card.fit_row?.engine), body, modelsItemActions(item));
    list.append(li);
  }
  const bodyChildren = [];
  if (picReady) {
    const picCard = modelsBuildPicReadyCard(plan, readyPicItem.id);
    if (picCard) bodyChildren.push(picCard);
  }
  bodyChildren.push(list);
  document.getElementById('mdlBody').replaceChildren(...bodyChildren);
  // The footer: everything at once.
  const total = items.reduce((a, i) => a + (i.total || 0), 0);
  const done = items.reduce((a, i) => a + (i.state === 'done' ? i.total : i.done || 0), 0);
  const running = items.find(i => i.state === 'downloading');
  const left = running && running.speed ? (total - done) / running.speed : null;
  document.getElementById('mdlBar').hidden = false;
  document.querySelector('#mdlBar .mdl-disk').hidden = false;
  document.getElementById('mdlTotal').textContent = allDone ? modelChoiceBytes(total)
    : T('choose.overall', '{pct}% of {total}', {pct: modelChoiceNum(total ? Math.floor(done / total * 100) : 0, 0), total: modelChoiceBytes(total)});
  document.getElementById('mdlDiskLine').textContent = allDone ? '' : left != null ? modelChoiceEta(left) : '';
  document.getElementById('mdlPicked')?.replaceChildren();
  const db = document.getElementById('mdlDiskBar');
  db.replaceChildren(); db.classList.remove('is-over');
  const fill = modelsEl('i', 'mdl-fill'); fill.style.setProperty('--p', total ? done / total : (allDone ? 1 : 0)); db.append(fill);
  modelsSay('');
  const pause = document.getElementById('mdlPause');
  // Resume all only while every waiting download can still fetch on this Mac.
  const stuck = items.some(i => i.state !== 'done' && modelsCard(plan, i.id) && !modelsCanFetch(modelsCard(plan, i.id)));
  pause.hidden = allDone || (['paused', 'failed'].includes(st) && stuck);
  pause.textContent = st === 'failed' ? T('choose.try_again', 'Try again') : st === 'paused' ? T('choose.resume', 'Resume') : T('choose.pause', 'Pause');
  pause.disabled = false;
  document.getElementById('mdlLater').hidden = true;
  const go = document.getElementById('mdlGo');
  go.hidden = false; go.disabled = false;
  go.textContent = allDone || picReady || quickReady ? T('choose.start_making', 'Start making') : T('choose.keep_working', 'Keep working');
  if (allDone) refreshModelChoiceChip(plan);
}
function modelsReadyPictureEngine(plan, picId) {
  if (picId === 'ideogram46') return 'ideogram46_inline';
  if (picId === 'z_image') return 'z_image_turbo_inline';
  if (picId === 'flux2') return 'auto';
  const card = modelsCard(plan, 'flux3');
  const variant = String((card && card.variant) || 'distilled-q4').replace('-', '_');
  return 'flux3_' + variant;
}
function modelsBuildPicReadyCard(plan, picId) {
  if (!_mdlPicReadyShown) {
    _mdlPicReadyShown = true;
    _modelsFunnelEvent('dl_first_picture', 'shown', {model: picId});
  }
  const wrap = modelsEl('div', 'mdl-pic-ready');
  wrap.id = 'mdlPicReadyCard';
  wrap.dataset.model = picId;
  wrap.append(
    modelsEl('div', 'mdl-pic-ready-ttl', T('models.pic_ready_title', 'Make your first picture now while video keeps downloading')),
    modelsEl('div', 'mdl-pic-ready-sub', T('models.pic_ready_sub', 'Edit the prompt or press the button to start.'))
  );
  const existing = document.getElementById('mdlPicPrompt');
  const defaultPrompt = T('models.pic_ready_prompt', 'A warm sunlit pottery studio overlooking a quiet misty bay at morning, handcrafted ceramic bowls on a weathered oak table, soft natural window light');
  const promptEl = document.createElement('input');
  promptEl.type = 'text';
  promptEl.id = 'mdlPicPrompt';
  promptEl.className = 'mdl-pic-prompt';
  promptEl.value = (existing && existing.value) ? existing.value : defaultPrompt;
  promptEl.setAttribute('aria-label', T('models.pic_ready_prompt_label', 'Starter picture prompt'));
  const btn = modelsEl('button', 'mdl-pic-go', T('models.pic_ready_btn', 'Make this picture'));
  btn.type = 'button';
  btn.id = 'mdlPicGo';
  btn.addEventListener('click', () => {
    const prompt = String(promptEl.value || defaultPrompt).trim() || defaultPrompt;
    _modelsFunnelEvent('dl_first_picture', 'pressed', {model: picId});
    M.justSubmitted = false;
    const engine = modelsReadyPictureEngine(plan, picId);
    if (typeof startFirstPictureFromCard === 'function') {
      startFirstPictureFromCard(prompt, engine, 'dl_first_picture');
    } else {
      modelsGoMaking();
    }
  });
  const row = modelsEl('div', 'mdl-pic-ready-row');
  row.append(promptEl, btn);
  wrap.append(row);
  return wrap;
}
function modelsItemLine(item) {
  const where = item.drive ? item.drive : T('choose.this_mac_title', 'This Mac');
  if (item.state === 'done') return T('choose.item_done', 'Ready · on {drive}', {drive: where});
  if (item.state === 'downloading') {
    const parts = [T('choose.of', '{done} of {total}', {done: modelChoiceBytes(item.done), total: modelChoiceBytes(item.total)})];
    if (item.speed) parts.push(T('choose.speed', '{n} MB/s', {n: modelChoiceNum(item.speed / 1e6, 0)}));
    parts.push(item.eta != null ? modelChoiceEta(item.eta) : T('choose.measuring', 'working out the time'));
    return parts.join(' · ');
  }
  if (item.state === 'paused') return T('choose.item_paused', 'Paused at {done} of {total}', {done: modelChoiceBytes(item.done), total: modelChoiceBytes(item.total)});
  if (item.state === 'failed') return item.error || T('choose.item_failed', 'Stopped at {done} of {total}. Files kept.', {done: modelChoiceBytes(item.done), total: modelChoiceBytes(item.total)});
  return T('choose.item_waiting', 'Waiting its turn · {total}', {total: modelChoiceBytes(item.total)});
}
function modelsItemActions(item) {
  const box = modelsEl('span', 'mdl-acts');
  const card = modelsCard(M.plan, item.id);
  const canFetch = !card || modelsCanFetch(card);
  const add = (text, action, cls = '') => {
    const b = modelsEl('button', 'ghost-btn mdl-btn ' + cls, text); b.type = 'button';
    b.addEventListener('click', () => modelChoiceItemAction(action, item.id, b));
    box.append(b);
    return b;
  };
  if (item.state === 'downloading' || item.state === 'waiting') add(T('choose.pause', 'Pause'), 'pause');
  else if (!canFetch) return box;
  else if (item.state === 'paused') add(T('choose.resume', 'Resume'), 'resume');
  else if (item.state === 'failed') {
    add(T('choose.retry', 'Retry'), 'resume');
    add(T('choose.repair', 'Repair'), 'repair', 'is-repair').title = T('choose.repair_hint', 'Checks saved files, removes damaged parts, and downloads again.');
  }
  return box;
}

// ------------------------------------------------ the full page (Control Center)

function modelsRows(plan) {
  const words = modelsWords();
  const rows = [];
  for (const c of plan.cards || []) {
    // The first page's FLUX.3 [klein] and Ideogram 4.6 cards map to hub:* / feature:ideogram46 below.
    if (c.id === 'flux3' || c.id === 'ideogram46') continue;
    const w = words[c.id] || [c.id, ''];
    const needs = c.fit_row?.needs || [];
    rows.push({...c, kind: 'queue', name: modelsLabel(c.id, plan), line: w[1], engine: c.fit_row?.engine || '',
      group: c.fit_row?.group || 'video', order: c.fit_row?.order ?? 0, parent: needs[0] || null,
      size: needs.length ? (c.own_bytes ?? c.bytes) : c.bytes});
  }
  for (const f of plan.features || []) {
    const [variant, q] = String(f.id).replace(/^hub:/, '').split('-');
    const isMing = f.id === 'feature:ming';
    const isPh3 = f.id === 'feature:ph3image';
    rows.push({...f, kind: f.hub ? 'hub' : 'feature', group: (f.hub || isMing || isPh3) ? 'pictures' : 'addons',
      order: f.fit_row?.order ?? 900,
      parent: f.hub ? 'flux3' : null,
      name: f.hub ? MODELS_FLUX3 + ' · ' + (variant === 'base' ? T('models.flux3_base', 'Base quality') : T('models.flux3_standard', 'Standard')) + ', ' + T('choose.bits', '{n}-bit', {n: String(q || '').replace(/^q/, '')}) : f.name,
      shortName: f.hub ? (variant === 'base' ? T('models.flux3_base', 'Base quality') : T('models.flux3_standard', 'Standard')) + ' · ' + T('choose.bits', '{n}-bit', {n: String(q || '').replace(/^q/, '')}) : f.name,
      engine: '', line: f.hub ? '' : isMing ? T('models.ming_line', 'Posters, layouts, sharp text, transparent PNG cutouts, and single-picture editing.') : modelCenterPlain(f.id)[1],
      size: f.bytes, base: (f.hub || isMing) ? null : 'h3'});
  }
  for (const r of plan.library || []) {
    const [n, l] = modelCenterPlain(r.key);
    rows.push({...r, id: 'repo:' + r.key, repoKey: r.key, kind: 'library', group: 'addons', order: r.fit_row?.order ?? 950,
      name: n || r.name, line: l || r.blurb, engine: '', size: Number(r.size_gb || 0) * 1e9, installed: !!r.complete, base: 'ltx'});
  }
  for (const c of plan.community || []) {
    rows.push({...c, kind: 'community', group: 'community', order: 1000});
  }
  return rows;
}

// Group every model into scalable families with version dropdowns (owner, 27 Nov 2026:
// LTX, FLUX and other families each have one row with a version dropdown showing what this
// Mac can run; MiniMax-H3-Image and newer models like Ming-Image 0.2 Design lead Image models;
// FLUX 3 is preferred with FLUX.2 as a dropdown option).
function modelsCatalog(plan) {
  const rows = modelsRows(plan);
  const byId = new Map(rows.map(r => [r.id, r]));
  const claimed = new Set();
  const take = (id, verLabel, verNote = '') => {
    const r = byId.get(id);
    if (!r) return null;
    claimed.add(id);
    return {...r, verLabel, verNote};
  };
  const families = [];
  const pushFam = (fam) => {
    const versions = fam.versions.filter(Boolean);
    if (!versions.length) return;
    const installedVersions = versions.filter(v => v.installed || v.state === 'installed');
    const busyVersions = versions.filter(v => ['downloading', 'waiting'].includes(v.state));
    // 'off' (waits for Hailuo H3) still runs on this Mac once H3 is in; only 'no' does not.
    const runnableVersions = versions.filter(v => modelsRowStatus(v) !== 'no');
    families.push({...fam, versions, installedVersions, busyVersions, runnableVersions});
  };

  // ---- Video models (Hailuo H3 first on a Mac that runs it: plan.h3_offer, owner 29 Nov 2026)
  const h3Offer = modelsH3Offer(plan);
  const h3Fam = () => pushFam({
    id: 'h3', kind: 'video', name: MODELS_NAME.h3, thumbId: 'h3', best: !!h3Offer.first,
    badge: h3Offer.first && h3Offer.recommended ? T('models.best_for_mac', 'Best for this Mac') : '',
    line: h3Offer.first ? modelsH3Best() : T('models.h3_ctrl_line', 'Finer motion, and spoken dialogue with matching lips.'),
    versions: [
      take('h3', modelsH3VersionLabel(plan))
    ]
  });
  if (h3Offer.first) h3Fam();
  const ltxQ8Card = modelsCard(plan, 'ltx_q8');
  pushFam({
    id: 'ltx', kind: 'video', name: MODELS_NAME.ltx, thumbId: 'ltx',
    line: h3Offer.first ? modelsLtxBesideH3() : T('models.ltx_line', 'Short clips with their own sound, from a prompt or a picture.'),
    versions: [
      take('ltx', T('models.ver_ltx_4bit', '4-bit · Standard')),
      take(
        'ltx_q8',
        (ltxQ8Card && ltxQ8Card.high_only_mac)
          ? T('models.ver_ltx_8bit_high', '8-bit · High quality')
          : T('models.ver_ltx_8bit', '8-bit · Characters & voices'),
        T('models.note_adds_4bit_high_addon', 'Adds to 4-bit · High also needs the 29.5 GB High add-on (about 50 GB in all)')
      ),
      take('repo:hq_25', T('models.ver_ltx_hq', 'High quality · Extend & Keyframes'), T('models.note_adds_8bit', 'Needs 8-bit first')),
      take('repo:q8', T('models.ver_ltx23_q8', 'LTX-2.3 · 8-bit (legacy)'), T('models.note_legacy', 'For older LTX-2.3 projects'))
    ]
  });
  if (!h3Offer.first) h3Fam();

  // ---- Image models (MiniMax-H3-Image first, then Ming-Image 0.2 Design, then FLUX 3 + FLUX.2, then P-H3-Image)
  pushFam({
    id: 'minimax_image', kind: 'image', name: MODELS_NAME.pictures, badge: T('models.badge_preview', 'Preview'), thumbId: 'pictures',
    line: T('models.pictures_line', 'Large, high-resolution pictures and photo edits. Shares files with {model}.', {model: MODELS_NAME.h3}),
    versions: [
      take('pictures', T('models.ver_minimax_preview', '4–16 MP · Text & Edit'))
    ]
  });
  pushFam({
    id: 'ming', kind: 'image', name: MODELS_MING, badge: T('models.badge_preview', 'Preview'), thumbIcon: 'images',
    line: T('models.ming_line', 'Posters, layouts, sharp text, transparent PNG cutouts, and single-picture editing.'),
    versions: [
      // High (4 MP) needs 24 GB (model_fit.json): do not promise it on smaller Macs.
      take('feature:ming', (plan.machine?.ram_gb || plan.ram_gb || 0) >= 24
        ? T('models.ver_ming_design', '1 MP & 4 MP · MIT')
        : T('models.ver_ming_design_1mp', '1 MP · MIT'))
    ]
  });
  pushFam({
    id: 'ideogram46', kind: 'image', name: T('models.ideogram46_name', 'Ideogram 4.6 Dev'), thumbIcon: 'images',
    line: T('models.ideogram46_line2', 'Edits a photo step by step and keeps the rest exact. Sharp text in pictures, up to 4K.'),
    versions: [
      take('feature:ideogram46', T('models.ver_ideogram46', 'Text & Multi-Turn Edit · Free (<$1M licence)'))
    ]
  });
  // FLUX family: FLUX 3 [klein] variants first (best quality first), FLUX.2 [klein] as a dropdown option.
  const hubOrder = ['hub:distilled-q8', 'hub:distilled-q6', 'hub:distilled-q4', 'hub:base-q8', 'hub:base-q6', 'hub:base-q4'];
  const fluxVers = [];
  for (const hid of hubOrder) {
    const r = byId.get(hid);
    if (!r) continue;
    const isBase = hid.includes('base');
    fluxVers.push(take(hid, MODELS_FLUX3 + ' · ' + r.shortName, isBase ? T('models.flux3_base_note', '50 steps for fine detail') : T('models.flux3_std_note', '16 steps, fast')));
  }
  if (byId.has('flux2')) {
    fluxVers.push(take('flux2', MODELS_NAME.flux2 + ' · ' + T('models.ver_flux2_small', '4B, 4-bit (smallest)'), T('models.flux2_note', 'Runs on 16 GB Macs')));
  }
  pushFam({
    id: 'flux', kind: 'image', name: MODELS_FLUX, thumbId: 'flux2',
    line: T('models.flux_family_line', 'Fast pictures from text or references. Pick {flux3} on 24 GB+ Macs, or {flux2} for the smallest download.', {flux3: MODELS_FLUX3, flux2: MODELS_NAME.flux2}),
    versions: fluxVers
  });
  const _hostRamGb = Number(plan?.machine?.ram_gb || plan?.ram_gb || 0);
  if (byId.has('z_image') && !(_hostRamGb > 0 && _hostRamGb < 12)) {
    pushFam({
      id: 'z_image', kind: 'image', name: MODELS_NAME.z_image, thumbIcon: 'images',
      line: T('models.z_image_line', 'Compact pictures from a prompt. A small download.'),
      versions: [take('z_image', T('models.ver_z_image', '4-bit · Compact'))]
    });
  }
  pushFam({
    id: 'ph3image', kind: 'image', name: MODELS_PH3, badge: T('models.badge_preview', 'Preview'), thumbIcon: 'images',
    line: T('center.addon_ph3image_line', 'Pictures with exact text in them. Needs {model}.', {model: MODELS_NAME.h3}),
    versions: [
      take('feature:ph3image', T('models.ver_ph3_fast', '8-step · Fast posters'))
    ]
  });

  // ---- Audio models
  pushFam({
    id: 'music', kind: 'audio', name: MODELS_NAME.music, thumbId: 'music',
    line: T('models.music_line', 'Songs with vocals from your lyrics, or instrumentals.'),
    versions: [
      take('music', T('models.ver_yue2', 'Songs & vocals'))
    ]
  });
  pushFam({
    id: 'ace_music', kind: 'audio', name: MODELS_NAME.ace_music, thumbIcon: 'music',
    line: T('models.music_line', 'Songs with vocals from your lyrics, or instrumentals.'),
    versions: [take('ace_music', T('models.ver_yue2', 'Songs & vocals'))]
  });
  pushFam({
    id: 'voice', kind: 'audio', name: MODELS_NAME.voice, thumbId: 'voice',
    line: T('models.voice_line', 'Narration and spoken lines from text.'),
    versions: [
      take('voice', T('models.ver_qwen_tts', 'Preset & cloned voices'))
    ]
  });

  const addons = rows.filter(r => !claimed.has(r.id) && (r.kind === 'library' || r.kind === 'feature'));
  const community = rows.filter(r => r.kind === 'community');

  // Every individually installed model version, add-on and community model (for the Installed tab).
  const installed = [];
  for (const fam of families) {
    for (const v of fam.versions) {
      if (v.installed || v.state === 'installed') {
        const displayName = fam.versions.length > 1
          ? (v.verLabel && v.verLabel.startsWith(fam.name) ? v.verLabel : fam.name + ' · ' + v.verLabel)
          : fam.name;
        installed.push({...v, familyId: fam.id, familyName: fam.name, familyKind: fam.kind, displayName});
      }
    }
  }
  for (const r of addons) {
    if (r.installed || r.state === 'installed') {
      installed.push({...r, familyKind: 'addons', displayName: r.name});
    }
  }
  for (const r of community) {
    if (r.installed || r.state === 'installed') {
      installed.push({...r, familyKind: 'community', displayName: r.name});
    }
  }
  installed.sort((a, b) => Number(b.disk_bytes || b.size || 0) - Number(a.disk_bytes || a.size || 0));

  return {families, addons, community, installed};
}

// Pick which version of a family to show in its dropdown: the person's own pick if still
// visible, else an active download, else an installed version, else the best version that
// runs on this Mac, else the first version.
function modelsPickVersion(fam, visibleVersions) {
  const list = visibleVersions.length ? visibleVersions : fam.versions;
  const saved = M.pickedVer[fam.id];
  if (saved && list.some(v => v.id === saved)) return list.find(v => v.id === saved);
  const busy = list.find(v => ['downloading', 'waiting', 'paused', 'failed', 'damaged'].includes(v.state));
  if (busy) return busy;
  const inst = list.find(v => v.installed || v.state === 'installed');
  if (inst) return inst;
  const runs = list.find(v => !['no', 'off'].includes(modelsRowStatus(v)));
  return runs || list[0];
}

function modelsMatchesSearch(textParts, query) {
  if (!query) return true;
  const hay = textParts.filter(Boolean).join(' ').toLowerCase();
  return query.split(/\s+/).filter(Boolean).every(tok => hay.includes(tok));
}

function modelsRenderAll(plan) {
  document.getElementById('mdlTitle').textContent = T('models.title', 'Models');
  const lead = document.getElementById('mdlLead');
  lead.hidden = false;
  lead.textContent = T('models.ctrl_lead', 'Manage every model, version and add-on on this Mac. Download, switch versions or remove models anytime — your videos, pictures and settings are never touched.');
  modelsRenderStorage(plan);
  modelsRenderNotice(plan);
  if (M.firstRun && plan.due) {
    const back = modelsEl('button', 'mdl-link mdl-back', T('models.back_short', 'Back to the short list'));
    back.type = 'button';
    back.addEventListener('click', () => { M.depth = 'guided'; modelsRefresh(); });
    document.getElementById('mdlBackSlot')?.replaceChildren(back);
  }

  const catalog = modelsCatalog(plan);
  const body = document.getElementById('mdlBody');
  let ctrlBar = body.querySelector('.mdl-ctrl-bar');
  let catWrap = body.querySelector('.mdl-catalog');
  if (!ctrlBar || !catWrap) {
    ctrlBar = modelsBuildControlBar(catalog);
    catWrap = modelsEl('div', 'mdl-catalog');
    body.replaceChildren(ctrlBar, catWrap);
  } else {
    modelsUpdateControlBar(ctrlBar, catalog);
  }
  modelsRenderCatalog(catWrap, catalog, plan);
  // The full page acts row by row; the first-run bar stays hidden.
  document.getElementById('mdlBar').hidden = true;
}

function modelsTabSpecs(catalog) {
  const byKind = k => catalog.families.filter(f => f.kind === k).length;
  return [
    {id: 'all', label: T('models.tab_all', 'All'), count: catalog.families.length + catalog.addons.length + catalog.community.length},
    {id: 'installed', label: T('models.tab_installed', 'Installed'), count: catalog.installed.length, kind: 'installed'},
    {id: 'video', label: T('models.tab_video', 'Video'), count: byKind('video'), kind: 'video'},
    {id: 'image', label: T('models.tab_image', 'Image'), count: byKind('image'), kind: 'image'},
    {id: 'audio', label: T('models.tab_audio', 'Audio'), count: byKind('audio'), kind: 'audio'},
    {id: 'addons', label: T('models.tab_addons', 'Add-ons'), count: catalog.addons.length},
    {id: 'community', label: T('models.tab_community', 'Community'), count: catalog.community.length}
  ];
}

// "All 22" added models, add-ons and community into one number; "Community 0" read as broken.
function modelsTabCount(spec) {
  if (spec.id === 'all' || !spec.count) return '';
  return String(spec.count);
}
function modelsBuildControlBar(catalog) {
  const bar = modelsEl('div', 'mdl-ctrl-bar');
  const tabs = modelsEl('div', 'mdl-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', T('models.filter_category', 'Filter by category'));
  for (const spec of modelsTabSpecs(catalog)) {
    const btn = modelsEl('button', 'mdl-tab');
    btn.type = 'button';
    btn.dataset.tab = spec.id;
    if (spec.kind) btn.dataset.kind = spec.kind;
    btn.setAttribute('role', 'tab');
    btn.append(modelsEl('span', 'mdl-tab-label', spec.label), modelsEl('span', 'mdl-tab-count', modelsTabCount(spec)));
    btn.addEventListener('click', () => {
      M.tab = spec.id;
      if (M.plan) modelsRender(M.plan);
    });
    tabs.append(btn);
  }
  const tools = modelsEl('div', 'mdl-ctrl-tools');
  const searchWrap = modelsEl('div', 'mdl-search-wrap');
  const search = document.createElement('input');
  search.type = 'search';
  search.id = 'mdlSearch';
  search.className = 'mdl-search';
  search.placeholder = T('models.search_placeholder', 'Search models…');
  search.setAttribute('aria-label', T('models.search_label', 'Search models'));
  search.value = M.search;
  search.addEventListener('input', () => {
    M.search = search.value;
    if (M.plan) {
      const catWrap = document.querySelector('#mdlBody .mdl-catalog');
      const ctrlBar = document.querySelector('#mdlBody .mdl-ctrl-bar');
      const cat = modelsCatalog(M.plan);
      if (ctrlBar) modelsUpdateControlBar(ctrlBar, cat);
      if (catWrap) modelsRenderCatalog(catWrap, cat, M.plan);
    }
  });
  searchWrap.append(search);
  const fitBtn = modelsEl('button', 'mdl-fit-toggle', T('models.fits_this_mac', 'Fits this Mac'));
  fitBtn.type = 'button';
  fitBtn.addEventListener('click', () => {
    M.fitOnly = !M.fitOnly;
    if (M.plan) modelsRender(M.plan);
  });
  tools.append(searchWrap, fitBtn);
  bar.append(tabs, tools);
  modelsUpdateControlBar(bar, catalog);
  return bar;
}

function modelsUpdateControlBar(bar, catalog) {
  const specs = new Map(modelsTabSpecs(catalog).map(s => [s.id, s]));
  for (const btn of bar.querySelectorAll('.mdl-tab')) {
    const id = btn.dataset.tab;
    const spec = specs.get(id);
    const active = M.tab === id;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    if (spec) {
      const cnt = btn.querySelector('.mdl-tab-count');
      if (cnt) cnt.textContent = modelsTabCount(spec);
      btn.classList.toggle('has-items', spec.count > 0);
    }
  }
  const fitBtn = bar.querySelector('.mdl-fit-toggle');
  if (fitBtn) {
    fitBtn.classList.toggle('is-active', M.fitOnly);
    fitBtn.setAttribute('aria-pressed', M.fitOnly ? 'true' : 'false');
  }
  const search = bar.querySelector('#mdlSearch');
  if (search && search.value !== M.search) search.value = M.search;
}

function modelsRenderCatalog(container, catalog, plan) {
  const q = M.search.trim().toLowerCase();
  const parts = [];

  if (M.tab === 'installed') {
    parts.push(modelsRenderInstalledTab(catalog, plan, q));
    container.replaceChildren(...parts);
    return;
  }

  const showKind = kind => M.tab === 'all' || M.tab === kind;
  for (const kind of ['video', 'image', 'audio']) {
    if (!showKind(kind)) continue;
    const fams = catalog.families.filter(f => {
      if (f.kind !== kind) return false;
      if (M.fitOnly && !f.runnableVersions.length) return false;
      return modelsMatchesSearch([f.name, f.line, f.badge, ...f.versions.map(v => v.verLabel + ' ' + v.name + ' ' + v.engine)], q);
    });
    if (!fams.length) continue;
    parts.push(modelsFamilySection(kind, fams, plan));
  }

  if (M.tab === 'all' || M.tab === 'addons') {
    const proSp = (plan.pro_speedups || []).filter(r => modelsMatchesSearch([r.name, r.status_text, r.engine], q));
    if (proSp.length) {
      parts.push(modelsProSpeedups(proSp, plan));
    }
    const addons = catalog.addons.filter(r => {
      if (M.fitOnly && modelsRowStatus(r) === 'no') return false;
      return modelsMatchesSearch([r.name, r.line, r.base === 'h3' ? MODELS_NAME.h3 : MODELS_NAME.ltx], q);
    });
    if (addons.length || (M.tab === 'addons' && !q && !M.fitOnly)) {
      parts.push(modelsAddons(addons, plan));
    }
  }

  if (M.tab === 'all' || M.tab === 'community') {
    const comm = catalog.community.filter(r => {
      if (M.fitOnly && ['no', 'off'].includes(modelsRowStatus(r))) return false;
      return modelsMatchesSearch([r.name, r.line, r.author, r.licence, r.engine], q);
    });
    if (comm.length || (!q && !M.fitOnly && M.tab === 'community')) {
      parts.push(modelsCommunity(comm, plan));
    }
  }

  if (!parts.length) {
    const empty = modelsEl('div', 'mdl-empty-box');
    empty.append(modelsEl('p', 'mdl-empty-msg', q
      ? T('models.no_matches', 'No models match “{query}”.', {query: M.search.trim()})
      : T('models.no_fits', 'No models in this view can run on this Mac.')));
    const clear = modelsEl('button', 'ghost-btn mdl-btn', T('models.clear_filters', 'Show everything'));
    clear.type = 'button';
    clear.addEventListener('click', () => { M.search = ''; M.fitOnly = false; M.tab = 'all'; if (M.plan) modelsRender(M.plan); });
    empty.append(clear);
    parts.push(empty);
  }

  container.replaceChildren(...parts);
}

function modelsRenderInstalledTab(catalog, plan, q) {
  const sec = modelsEl('section', 'mdl-group mdl-ctrl-sec');
  sec.dataset.group = 'installed';
  const list = catalog.installed.filter(r => modelsMatchesSearch([r.displayName, r.name, r.line, r.verLabel], q));
  const totalBytes = list.reduce((a, r) => a + Number(r.disk_bytes || 0), 0);
  const head = modelsEl('div', 'mdl-group-head');
  const h = modelsEl('h2', 'mdl-group-title', T('models.installed_title', 'Installed on this Mac'));
  h.id = 'mdlGroup-installed';
  sec.setAttribute('aria-labelledby', h.id);
  const meta = list.length
    ? TP('models.installed_summary', list.length, {one: '{count} item · {size} on disk', other: '{count} items · {size} on disk'}, {size: modelChoiceBytes(totalBytes)})
    : '';
  head.append(h, modelsEl('span', 'mdl-group-count', meta));
  sec.append(head);

  if (!list.length) {
    const empty = modelsEl('div', 'mdl-empty-box');
    empty.append(modelsEl('p', 'mdl-empty-msg', q
      ? T('models.no_matches', 'No models match “{query}”.', {query: M.search.trim()})
      : T('models.installed_empty', 'No models installed yet. Browse Video, Image or Audio models to download your first one.')));
    const browse = modelsEl('button', 'ghost-btn mdl-btn', T('models.browse_all', 'Browse all models'));
    browse.type = 'button';
    browse.addEventListener('click', () => { M.tab = 'all'; M.search = ''; if (M.plan) modelsRender(M.plan); });
    empty.append(browse);
    sec.append(empty);
    return sec;
  }

  const table = modelsEl('div', 'mdl-ctrl-list');
  table.append(modelsCtrlColumns(false));
  for (const r of list) table.append(modelsInstalledRow(r, plan));
  sec.append(table);
  return sec;
}

function modelsCtrlColumns(withVersion = true) {
  const cols = modelsEl('div', 'mdl-ctrl-cols' + (withVersion ? '' : ' is-flat'));
  cols.setAttribute('aria-hidden', 'true');
  cols.append(modelsEl('span', '', T('models.col_model', 'Model')));
  if (withVersion) cols.append(modelsEl('span', '', T('models.col_version', 'Version')));
  cols.append(
    modelsEl('span', 'is-num', T('models.col_size_hdr', 'Size')),
    modelsEl('span', 'is-num', T('models.col_memory', 'Memory')),
    modelsEl('span', 'is-end', T('models.col_status', 'Status & actions'))
  );
  return cols;
}

function modelsFamilySection(kind, families, plan) {
  const sec = modelsEl('section', 'mdl-group mdl-ctrl-sec');
  sec.dataset.group = kind;
  const id = 'mdlGroup-' + kind;
  const h = modelsEl('h2', 'mdl-group-title', modelsGroupName(kind));
  h.id = id;
  sec.setAttribute('aria-labelledby', id);
  const head = modelsEl('div', 'mdl-group-head');
  // Families with something installed: "2 models · 4 installed" read as more models than shown.
  const installedCount = families.filter(f => f.installedVersions.length).length;
  const countBits = [TP('models.n_models', families.length, {one: '{count} model', other: '{count} models'})];
  if (installedCount) countBits.push(TP('models.n_installed', installedCount, {one: '{count} installed', other: '{count} installed'}));
  head.append(h, modelsEl('span', 'mdl-group-count', countBits.join(' · ')));
  const list = modelsEl('div', 'mdl-ctrl-list');
  list.append(modelsCtrlColumns(true));
  for (const fam of families) list.append(modelsFamilyRow(fam, plan));
  sec.append(head, list);
  return sec;
}

// One model family row in the Control Center: identity + sample, version dropdown (showing
// what this Mac can run + installed pills), size, memory, and status/actions.
function modelsSourceHint(copy, row) {
  if (!row.hf_required) return;
  const badge = modelsEl('span', 'mdl-badge', T('models.hf_required', 'Hugging Face required'));
  badge.title = row.hf_required;
  copy.append(badge);
}

function modelsFamilyRow(fam, plan) {
  const visibleVersions = M.fitOnly ? fam.versions.filter(v => !['no', 'off'].includes(modelsRowStatus(v))) : fam.versions;
  const active = modelsPickVersion(fam, visibleVersions);
  const st = modelsRowStatus(active);
  const state = active.state || (active.installed ? 'installed' : 'not_installed');
  const f = active.fit_row || {};
  const rowEl = modelsEl('div', 'mdl-ctrl-row');
  rowEl.dataset.id = fam.id;
  rowEl.dataset.versionId = active.id;
  rowEl.dataset.st = st;
  rowEl.dataset.state = state;
  if (fam.best) rowEl.classList.add('is-best');
  rowEl.style.setProperty('--hue', MODELS_KIND_HUE[fam.kind] || 'var(--site-violet)');
  if (active.path) rowEl.title = active.path;

  // ---- Col 1: Identity
  const ident = modelsEl('div', 'mdl-ctrl-ident');
  const media = fam.thumbId ? modelsThumb(fam.thumbId, fam.name) : modelsThumbIcon(fam.thumbIcon || fam.kind);
  media.classList.add('mdl-ctrl-thumb');
  const copy = modelsEl('div', 'mdl-ctrl-copy');
  const titleLine = modelsEl('div', 'mdl-ctrl-title');
  titleLine.append(modelsEl('strong', 'mdl-ctrl-name', fam.name));
  if (fam.badge) titleLine.append(modelsEl('span', 'mdl-badge' + (fam.best ? ' is-best' : ''), fam.badge));
  if (fam.installedVersions.length) {
    const instBadge = fam.versions.length > 1
      ? TP('models.n_installed', fam.installedVersions.length, {one: '{count} installed', other: '{count} installed'})
      : T('center.installed', 'Installed');
    titleLine.append(modelsEl('span', 'mdl-badge is-installed', instBadge));
  }
  const desc = modelsEl('p', 'mdl-ctrl-desc', fam.line);
  if (active.setup_disk) desc.append(' ', T('ace.space', 'Allow {size} free.', {size: modelChoiceBytes(active.setup_disk)}));
  copy.append(titleLine, desc);
  modelsSourceHint(copy, active);
  if (fam.id === 'h3' && fam.best && modelsH3Offer(plan).slow_chip) copy.append(modelsEl('p', 'mdl-ctrl-desc is-note', modelsH3SlowLine()));
  ident.append(media, copy);

  // ---- Col 2: Version selector (dropdown for multi-version families, clean label for single-version)
  const verCol = modelsEl('div', 'mdl-ctrl-ver');
  if (fam.versions.length > 1) {
    const sel = document.createElement('select');
    sel.className = 'mdl-ver-select';
    sel.setAttribute('aria-label', T('models.version_of', 'Version of {model}', {model: fam.name}));
    const optsList = visibleVersions.length ? visibleVersions : fam.versions;
    for (const v of optsList) {
      const o = document.createElement('option');
      o.value = v.id;
      const vst = modelsRowStatus(v);
      const vState = v.state || (v.installed ? 'installed' : 'not_installed');
      const vInstalled = v.installed || vState === 'installed';
      const vNeeds = (v.fit_row?.needs || []).length > 0;
      const vOwn = vNeeds ? (v.own_bytes ?? v.size) : (v.disk_bytes && vInstalled ? v.disk_bytes : v.size);
      const sizeStr = vOwn ? (vNeeds && !vInstalled ? T('choose.size_more', '{size} more', {size: modelChoiceBytes(vOwn)}) : modelChoiceBytes(vOwn)) : '';
      const bits = [v.verLabel];
      if (sizeStr) bits.push(sizeStr);
      if (vInstalled) bits.push(T('center.installed', 'Installed'));
      else if (vState === 'downloading') bits.push(T('center.downloading', 'Downloading'));
      else if (vst === 'no') bits.push(T('models.needs_gb', 'needs {n} GB', {n: modelChoiceNum(v.fit_row?.need_ram || v.min_ram_gb || 0, 0)}));
      o.textContent = bits.join(' · ');
      o.selected = v.id === active.id;
      sel.append(o);
    }
    sel.addEventListener('change', () => {
      M.pickedVer[fam.id] = sel.value;
      if (fam.id === 'flux') M.flux3 = sel.value;
      if (M.plan) modelsRender(M.plan);
    });
    verCol.append(sel);
    // Quick summary of how many versions run on this Mac + clickable installed version chips.
    const meta = modelsEl('div', 'mdl-ver-meta');
    const runN = fam.runnableVersions.length;
    const totN = fam.versions.length;
    const fitLine = runN === totN
      ? T('models.all_versions_run', 'All {n} run on this Mac', {n: totN})
      : runN === 0
      ? T('models.none_versions_run', 'None of {n} run on this Mac', {n: totN})
      : T('models.some_versions_run', '{run} of {total} run on this Mac', {run: runN, total: totN});
    meta.append(modelsEl('span', 'mdl-ver-fit' + (runN === 0 ? ' is-none' : ''), fitLine));
    if (active.verNote) meta.append(modelsEl('span', 'mdl-ver-note', active.verNote));
    verCol.append(meta);
    if (fam.installedVersions.length) {
      const pills = modelsEl('div', 'mdl-ver-pills');
      for (const iv of fam.installedVersions) {
        const pill = modelsEl('button', 'mdl-ver-pill' + (iv.id === active.id ? ' is-current' : ''),
          iv.verLabel + (iv.disk_bytes ? ' · ' + modelChoiceBytes(iv.disk_bytes) : ''));
        pill.type = 'button';
        pill.title = T('models.select_installed_version', 'Show {name}', {name: iv.verLabel});
        pill.addEventListener('click', () => {
          M.pickedVer[fam.id] = iv.id;
          if (M.plan) modelsRender(M.plan);
        });
        pills.append(pill);
      }
      verCol.append(pills);
    }
  } else if (fam.id === 'h3' && fam.best && modelsH3Options(plan).length > 1 && !(active.installed || state === 'installed')) {
    // The same Hailuo H3 options as the first run, the same pick (M.h3opt), the same numbers, in the same
    // dropdown the other families use (owner, 30 Nov 2026: no row may dwarf the others).
    verCol.append(...modelsH3OptionSelect(plan));
  } else {
    verCol.append(modelsEl('span', 'mdl-ver-static', active.verLabel || ''));
    if (active.verNote) verCol.append(modelsEl('span', 'mdl-ver-note', active.verNote));
  }

  // ---- Col 3: Size (+ 5-second clip time when measured)
  const sizeCol = modelsEl('div', 'mdl-ctrl-num');
  const installed = active.installed || state === 'installed';
  const hasNeeds = (f.needs || []).length > 0;
  const ownBytes = hasNeeds ? (active.own_bytes ?? active.size) : active.size;
  // Several versions installed: the Size column says what the family takes on disk in
  // all (29 Nov 2026: it showed one version's 27.5 GB with three on disk).
  const onDisk = fam.installedVersions.reduce((a, v) => a + Number(v.disk_bytes || 0), 0);
  if (fam.installedVersions.length > 1 && onDisk) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(onDisk)),
      modelsEl('span', 'mdl-num-sub', TP('models.on_disk_versions', fam.installedVersions.length, {one: 'On disk', other: 'On disk · {count} versions'})));
  } else if (active.disk_bytes && (installed || !ownBytes)) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(active.disk_bytes)),
      modelsEl('span', 'mdl-num-sub', T('models.on_disk', 'On disk')));
  } else if (ownBytes) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', hasNeeds ? T('choose.size_more', '{size} more', {size: modelChoiceBytes(ownBytes)}) : modelChoiceBytes(ownBytes)),
      modelsEl('span', 'mdl-num-sub', T('models.col_size', 'Download')));
  }
  const offer = active.id === 'h3' ? modelsH3Offer(plan) : {};
  const opt0 = offer.first ? modelsH3Chosen(plan) : null;
  const opt = opt0 ? modelsH3Nums(opt0) : null;
  const dlS = opt && opt.download_s != null ? opt.download_s : offer.download_s;
  const alt = opt && !installed ? modelsH3SmallWithLtx(opt0, opt) : '';
  if (alt) sizeCol.append(modelsEl('span', 'mdl-num-sub', alt));
  // The download time and the free space it needs sit under the pack dropdown (modelsH3OptionSelect) when it shows.
  const packSelect = !!(opt && fam.best && modelsH3Options(plan).length > 1);
  if (offer.first && !installed && dlS && !packSelect) sizeCol.append(modelsEl('span', 'mdl-num-sub', modelsDownloadTime(dlS, offer.mbps)));
  if (opt && !installed && opt.need_free_bytes && opt.kept_bytes && !packSelect) {
    sizeCol.append(modelsEl('span', 'mdl-num-sub', T('models.need_kept', 'needs {need} free, keeps {kept}', {need: modelChoiceBytes(opt.need_free_bytes), kept: modelChoiceBytes(opt.kept_bytes)})));
  }
  const tc = opt && !opt.same_speed ? null : modelsTimeCell(f.time);
  if (tc) {
    // Every row's time reads the same way (the column says what it is): "7-10 min".
    const tEl = modelsEl('span', 'mdl-num-time', tc.span);
    // How the time was measured stays one hover away, like the other rows.
    const est = active.id === 'h3' ? modelsTimeNote(tc) : '';
    tEl.title = [tc.title, est].filter(Boolean).join(' · ');
    sizeCol.append(tEl);
  }

  // ---- Col 4: Memory
  const memCol = modelsEl('div', 'mdl-ctrl-num' + (st === 'no' ? ' is-short' : ''));
  const need = modelsMinRam(active, fam.id);
  if (need) {
    memCol.append(modelsEl('span', 'mdl-num-main', T('choose.gb', '{n} GB', {n: modelChoiceNum(need, 0)})));
    if (st === 'no') memCol.append(modelsEl('span', 'mdl-num-sub is-warn', T('models.too_small', 'Too small')));
  } else {
    memCol.append(modelsEl('span', 'mdl-num-sub', '—'));
  }

  // ---- Col 5: Status & Actions
  const actCol = modelsEl('div', 'mdl-ctrl-act');
  const actionName = fam.versions.length > 1
    ? (active.verLabel && active.verLabel.startsWith(fam.name) ? active.verLabel : fam.name + ' · ' + active.verLabel)
    : fam.name;
  const actionRow = {...active, name: actionName};
  actCol.append(modelsStateLine(actionRow, st, state), modelsRowActions(actionRow, plan, st));

  rowEl.append(ident, verCol, sizeCol, memCol, actCol);
  return rowEl;
}

function modelsMinRam(row, famId = '') {
  const f = row?.fit_row || {};
  if (f.need_ram) return f.need_ram;
  if (row?.min_ram_gb) return row.min_ram_gb;
  const id = String(row?.id || '');
  if (id === 'feature:ming' || famId === 'ming') return 16;
  if (id === 'feature:ph3image' || famId === 'ph3image' || id === 'feature:h3restyle' || famId === 'h3restyle') return 32;
  if (id === 'hub:distilled-q4' || id === 'hub:base-q4') return 24;
  if (id.startsWith('hub:')) return 32;
  if (id === 'repo:hq_25' || id === 'repo:q8') return 48;
  if (id === 'repo:q4') return 24;
  return 0;
}

function modelsInstalledRow(row, plan) {
  const st = modelsRowStatus(row);
  const state = row.state || 'installed';
  const el = modelsEl('div', 'mdl-ctrl-row is-flat');
  el.dataset.id = row.id;
  el.dataset.st = st;
  el.dataset.state = state;
  if (row.path) el.title = row.path;
  const kind = row.familyKind || 'addons';
  const ident = modelsEl('div', 'mdl-ctrl-ident is-compact');
  const dot = modelsEl('span', 'mdl-kind-dot');
  dot.dataset.kind = kind;
  const copy = modelsEl('div', 'mdl-ctrl-copy');
  const title = modelsEl('div', 'mdl-ctrl-title');
  title.append(dot, modelsEl('strong', 'mdl-ctrl-name', row.displayName || row.name));
  if (row.pro) title.append(modelsProTag(row));
  copy.append(title);
  modelsSourceHint(copy, row);
  if (row.line) copy.append(modelsEl('p', 'mdl-ctrl-desc', row.line));
  ident.append(copy);

  const sizeCol = modelsEl('div', 'mdl-ctrl-num');
  if (row.disk_bytes) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(row.disk_bytes)),
      modelsEl('span', 'mdl-num-sub', T('models.on_disk', 'On disk')));
  }
  const memCol = modelsEl('div', 'mdl-ctrl-num');
  const need = modelsMinRam(row, row.familyId || '');
  memCol.append(modelsEl('span', 'mdl-num-main', need ? T('choose.gb', '{n} GB', {n: modelChoiceNum(need, 0)}) : '—'));

  const actCol = modelsEl('div', 'mdl-ctrl-act');
  actCol.append(modelsStateLine(row, st, state), modelsRowActions(row, plan, st));
  el.append(ident, sizeCol, memCol, actCol);
  return el;
}

function modelsThumbIcon(group) {
  const thumb = modelsEl('span', 'mdl-thumb is-icon');
  const names = {video: 'video', pictures: 'images', image: 'images', images: 'images', music: 'audio', voice: 'voices', addons: 'settings'};
  const icon = document.createElement('img'); icon.alt = '';
  icon.src = '/webapp/icons/left/' + (document.documentElement.dataset.theme === 'light' ? 'light/' : '') + (names[group] || 'settings') + '.svg';
  thumb.append(icon);
  return thumb;
}

function modelsAddons(rows, plan) {
  const sec = modelsEl('section', 'mdl-group mdl-ctrl-sec is-addons');
  sec.dataset.group = 'addons';
  const h = modelsEl('h2', 'mdl-group-title', modelsGroupName('addons')); h.id = 'mdlGroup-addons';
  sec.setAttribute('aria-labelledby', h.id);
  const head = modelsEl('div', 'mdl-group-head');
  const installedN = rows.filter(r => r.installed || r.state === 'installed').length;
  const metaBits = [TP('models.n_addons', rows.length, {one: '{count} add-on', other: '{count} add-ons'})];
  if (installedN) metaBits.push(TP('models.n_installed', installedN, {one: '{count} installed', other: '{count} installed'}));
  head.append(h, modelsEl('span', 'mdl-group-count', metaBits.join(' · ')));
  sec.append(head, modelsEl('p', 'mdl-group-note', T('center.more_note', 'Small extras for single features. Each feature offers its own download when you use it.')));
  for (const [base, label] of [['ltx', T('models.for_ltx_model', 'For LTX-2.5')], ['h3', T('models.for_h3_model', 'For Hailuo H3')]]) {
    const mine = rows.filter(r => r.base === base).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name)));
    if (!mine.length) continue;
    const sub = modelsEl('h3', 'mdl-sub-title', label);
    const waits = base === 'h3' && !modelsCard(plan, 'h3')?.installed;
    if (waits) sub.append(modelsEl('span', 'mdl-sub-note', T('models.needs_h3', 'Download {model} first', {model: MODELS_NAME.h3})));
    const list = modelsEl('div', 'mdl-ctrl-list');
    list.append(modelsCtrlColumns(false));
    for (const r of mine) list.append(modelsAddonRow(r, plan, {waits}));
    sec.append(sub, list);
  }
  return sec;
}

function modelsAddonRow(row, plan, opts = {}) {
  const el = modelsEl('div', 'mdl-ctrl-row is-flat is-addon');
  el.dataset.id = row.id;
  const st = modelsRowStatus(row);
  const state = row.state || (row.installed ? 'installed' : 'not_installed');
  el.dataset.st = opts.waits && st !== 'no' ? 'waits' : st;
  el.dataset.state = state;
  if (row.path) el.title = row.path;
  const f = row.fit_row || {};

  const ident = modelsEl('div', 'mdl-ctrl-ident is-compact');
  const copy = modelsEl('div', 'mdl-ctrl-copy');
  const title = modelsEl('div', 'mdl-ctrl-title');
  title.append(modelsEl('strong', 'mdl-ctrl-name', row.name));
  if (row.pro) title.append(modelsProTag(row));
  copy.append(title);
  modelsSourceHint(copy, row);
  if (row.line) copy.append(modelsEl('p', 'mdl-ctrl-desc', row.line));
  if (row.kind === 'community') {
    const credit = modelsEl('p', 'mdl-model', T('models.community_credit', 'by {author} · {licence}', {author: row.author, licence: row.licence}) + ' · ');
    const src = modelsEl('a', 'mdl-src', T('community.source', 'Source'));
    src.href = row.source; src.target = '_blank'; src.rel = MODELS_REL;
    credit.append(src);
    copy.append(credit);
  }
  ident.append(copy);

  const installed = row.installed || state === 'installed';
  const sizeCol = modelsEl('div', 'mdl-ctrl-num');
  // Files on disk show their size even when the add-on cannot be used right now
  // (a Pro add-on with Pro switched off): the row offers Remove for them.
  if (row.disk_bytes && (installed || !row.size)) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(row.disk_bytes)),
      modelsEl('span', 'mdl-num-sub', T('models.on_disk', 'On disk')));
  } else if (row.size) {
    sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(row.size)));
  }

  const memCol = modelsEl('div', 'mdl-ctrl-num' + (st === 'no' ? ' is-short' : ''));
  if (f.need_ram) memCol.append(modelsEl('span', 'mdl-num-main', T('choose.gb', '{n} GB', {n: modelChoiceNum(f.need_ram, 0)})));
  else memCol.append(modelsEl('span', 'mdl-num-sub', '—'));

  const actCol = modelsEl('div', 'mdl-ctrl-act');
  const quiet = opts.waits && !installed && !['downloading', 'waiting', 'paused', 'failed', 'damaged'].includes(state);
  if (quiet) {
    actCol.append(modelsEl('span', 'mdl-st is-off', T('models.needs_h3', 'Download {model} first', {model: MODELS_NAME.h3})));
  } else {
    actCol.append(modelsStateLine(row, st, state), modelsRowActions(row, plan, st));
  }
  el.append(ident, sizeCol, memCol, actCol);
  return el;
}

function modelsCommunity(rows, plan) {
  const sec = modelsEl('section', 'mdl-group mdl-ctrl-sec is-community');
  sec.dataset.group = 'community';
  const h = modelsEl('h2', 'mdl-group-title', modelsGroupName('community')); h.id = 'mdlGroup-community';
  sec.setAttribute('aria-labelledby', h.id);
  const head = modelsEl('div', 'mdl-group-head');
  head.append(h);
  sec.append(head);
  sec.append(modelsEl('p', 'mdl-group-note', T('models.community_about', 'Other people’s ports and versions of models, for engines Phosphene already runs. Weights only, never their code; each shows its author, source and licence, and passes our check that it runs on this Mac.')));
  sec.append(modelsEl('p', 'mdl-warn', T('community.line', 'Not ported or tested by us. If it does not work, we cannot help with it.')));
  if (!rows.length) {
    sec.append(modelsEl('p', 'mdl-empty', T('models.community_empty', 'No community models yet. LoRAs, which change the style of a model you have, are in the LoRA browser of each tool.')));
    return sec;
  }
  const list = modelsEl('div', 'mdl-ctrl-list');
  list.append(modelsCtrlColumns(false));
  for (const r of rows) list.append(modelsAddonRow(r, plan));
  sec.append(list);
  return sec;
}

// Storage at a glance: free space, then what Phosphene takes, split four ways.
function modelsRenderStorage(plan) {
  const box = document.getElementById('mdlStorage');
  box.hidden = false;
  const st = plan.storage;
  const drive = (plan.drives || []).find(d => d.current);
  // One free-space number on the page: the same as the "Your Mac" line above (the
  // footprint is measured less often and showed a second, different figure).
  const free = drive && drive.free != null ? drive.free : st && st.models_free != null ? st.models_free : null;
  const where = st && st.models_drive && st.models_drive !== '/' ? st.models_drive : T('choose.this_mac_title', 'This Mac');
  const lead = modelsEl('div', 'mdl-st-lead');
  const big = modelsEl('p', 'mdl-st-free');
  big.id = 'mdlStorageTitle';
  if (free != null) {
    big.append(modelsEl('strong', '', modelChoiceBytes(free)), modelsEl('span', '', T('models.free_on', 'free on {drive}', {drive: where})));
  } else big.append(modelsEl('strong', '', T('center.disconnected', 'Drive not connected')));
  lead.append(big);
  if (st && st.mac_free != null) lead.append(modelsEl('p', 'mdl-st-sub', T('center.mac_free', '{size} free on this Mac\'s own disk', {size: modelChoiceBytes(st.mac_free)})));
  const parts = [lead];
  if (!st) {
    parts.push(modelsEl('p', 'mdl-st-sub', T('center.measuring', 'Measuring what Phosphene uses…')));
    box.replaceChildren(...parts);
    return;
  }
  const total = Math.max(drive?.total || 0, (free || 0) + st.total, 1);
  const bar = modelsEl('div', 'mdl-st-bar');
  bar.setAttribute('role', 'img');
  const kinds = [
    ['models', T('center.part_models', 'Models'), st.models],
    ['outputs', T('center.part_outputs', 'Your videos and pictures'), st.outputs],
    ['cache', T('center.part_cache', 'Downloads cache'), st.cache],
    ['app', T('center.part_app', 'The app and its tools'), st.app]
  ];
  const other = Math.max(0, total - (free || 0) - st.total);
  const segOther = modelsEl('i', 'is-other'); segOther.style.setProperty('--w', other / total); bar.append(segOther);
  for (const [key, , bytes] of kinds) {
    const seg = modelsEl('i', 'is-' + key); seg.style.setProperty('--w', Math.max(Number(bytes) || 0, 0) / total); bar.append(seg);
  }
  bar.setAttribute('aria-label', T('center.uses', 'Phosphene uses {size}', {size: modelChoiceBytes(st.total)}));
  const legend = modelsEl('dl', 'mdl-st-legend');
  const uses = modelsEl('div', 'is-total');
  uses.append(modelsEl('dt', '', T('models.uses', 'Phosphene uses')), modelsEl('dd', '', modelChoiceBytes(st.total)));
  legend.append(uses);
  for (const [key, label, bytes] of kinds) {
    const d = modelsEl('div', 'is-' + key);
    d.append(modelsEl('dt', '', label), modelsEl('dd', '', modelChoiceBytes(bytes)));
    legend.append(d);
  }
  parts.push(bar, legend);
  if (st.shared > 1e9) {
    // The most copies any one model has, named once for the whole page.
    const codes = modelsRows(plan).map(r => Array.isArray(r.shared_with) ? r.shared_with : [])
      .reduce((best, c) => c.length > best.length ? c : best, []);
    const names = modelsCopyNames(codes);
    parts.push(modelsEl('p', 'mdl-st-sub', names.length
      ? T('center.shared_note_named', '{size} of these models is the same files as in {others}, stored once. That space comes back only when both copies are removed.', {size: modelChoiceBytes(st.shared), others: modelsList(names)})
      : T('center.shared_note_plain', '{size} of these models is the same files as another copy on this Mac, stored once. That space comes back only when both copies are removed.', {size: modelChoiceBytes(st.shared)})));
  }
  box.replaceChildren(...parts);
}

// A queue running from the first run (or an earlier Download) shows above the groups.
function modelsRenderNotice(plan) {
  const box = document.getElementById('mdlNotice');
  const items = plan.items || [];
  if (!modelsActive(plan)) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  const total = items.reduce((a, i) => a + (i.total || 0), 0);
  const done = items.reduce((a, i) => a + (i.state === 'done' ? i.total : i.done || 0), 0);
  const st = plan.progress.state;
  const pct = total ? done / total : 0;
  const running = items.find(i => i.state === 'downloading');
  const left = running && running.speed ? (total - done) / running.speed : null;
  const text = st === 'paused' ? T('choose.chip_paused', 'Downloads paused')
    : st === 'failed' ? T('choose.chip_failed', 'A download stopped')
    : T('choose.chip', 'Downloading models · {pct}%', {pct: modelChoiceNum(Math.floor(pct * 100), 0)}) + (left != null ? ' · ' + modelChoiceEta(left) : '');
  const bar = modelsEl('span', 'mdl-prog'); bar.style.setProperty('--p', pct);
  const btn = modelsEl('button', 'ghost-btn mdl-btn', st === 'failed' ? T('choose.try_again', 'Try again') : st === 'paused' ? T('choose.resume', 'Resume') : T('choose.pause', 'Pause'));
  btn.type = 'button';
  btn.addEventListener('click', () => modelsTogglePause());
  const stuck = items.some(i => i.state !== 'done' && modelsCard(plan, i.id) && !modelsCanFetch(modelsCard(plan, i.id)));
  box.replaceChildren(modelsEl('strong', '', text), bar);
  if (!(['paused', 'failed'].includes(st) && stuck)) box.append(btn);
}

// The row's state without reading: a mark and two or three words; a bar while it downloads.
function modelsStateLine(row, st, state) {
  const box = modelsEl('span', 'mdl-st');
  const item = row.progress;
  if (state === 'installed' || row.installed) { box.classList.add('is-installed'); box.textContent = T('center.installed', 'Installed'); return box; }
  if (state === 'downloading' && item) {
    box.classList.add('is-busy');
    const pct = Math.min(1, (item.done || 0) / Math.max(1, item.total || 0));
    const bar = modelsEl('span', 'mdl-prog'); bar.style.setProperty('--p', pct);
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
    bar.setAttribute('aria-label', row.name);
    const words = [Math.floor(pct * 100) + '%'];
    if (item.eta != null) words.push(modelChoiceEta(item.eta));
    box.append(bar, modelsEl('span', '', words.join(' · ')));
    return box;
  }
  if (['downloading', 'waiting', 'paused', 'failed', 'damaged', 'disconnected'].includes(state)) {
    box.classList.add('is-' + state);
    box.textContent = state === 'paused' && item && item.total
      ? T('choose.item_paused', 'Paused at {done} of {total}', {done: modelChoiceBytes(item.done), total: modelChoiceBytes(item.total)})
      : state === 'failed' && item?.error ? item.error : modelCenterState(state);
    return box;
  }
  // Cannot run here: the Memory column already shows what it needs, in the warning colour;
  // the state says it in three words instead of repeating the number on every version.
  const text = st === 'no' ? T('models.not_here', 'Not on this Mac') : modelsStatusText(row, st);
  if (text) { box.classList.add('is-' + st); box.textContent = text; }
  if (st === 'off' && row.reason === 'pro_required' && !(row.base === 'h3' && !modelsCard(M.plan, 'h3')?.installed)) {
    box.classList.add('is-pro');
    box.append(' · ', modelsProAction(row));
  }
  if (st === 'no') box.title = modelsStatusText(row, st);
  const why = st === 'disk' ? modelsDiskWhy(row) : '';
  if (why) box.append(modelsEl('span', 'mdl-st-why', why));
  return box;
}

// Each row's own buttons: the existing per-model routes, unchanged (queue rows: Download,
// Pause, Resume, Retry, Repair, Remove; add-ons and versions: their own installers;
// community: weights only, one acknowledgement the first time).
// Can fetch bytes on this Mac at all (hardware and installer), whatever its state: Resume,
// Retry, Repair and Download all download, so all of them need it; Pause and Remove do not.
function modelsCanFetch(row) {
  const f = row?.fit_row || {};
  return !!row && f.status !== 'no' && row.fits !== false && row.enabled !== false;
}
function modelsRowActions(row, plan, st) {
  const actions = modelsEl('span', 'mdl-acts');
  const blocked = ['no', 'disk', 'off'].includes(st) || !modelsCanFetch(row);
  const add = (text, fn, cls = '') => {
    const b = modelsEl('button', 'ghost-btn mdl-btn ' + cls, text); b.type = 'button';
    b.addEventListener('click', async event => { event.preventDefault(); b.disabled = true; try { await fn(b); } finally { b.disabled = false; } });
    actions.append(b); return b;
  };
  const removable = () => {
    if (row.disk_bytes && row.shared_elsewhere) actions.append(modelsEl('span', 'mdl-shared', modelCenterStoredAt(row)));
    else if (row.disk_bytes) {
      add(modelCenterRemoveLabel(row), b => modelCenterRemove(row.kind === 'library' ? 'repo:' + row.repoKey : row.id, row.name, row, b), 'is-remove');
      const note = modelCenterSharedNote(row);
      if (note) actions.append(modelsEl('span', 'mdl-shared', note));
    }
  };
  // Repair is for a model that is damaged or stopped, not a button on every healthy row.
  const needsRepair = ['damaged', 'failed'].includes(row.state);
  if (row.state === 'disconnected') return actions;
  if (row.kind === 'queue') {
    if (['waiting', 'downloading'].includes(row.state)) add(T('choose.pause', 'Pause'), b => modelChoiceItemAction('pause', row.id, b));
    else if (row.state === 'paused' && !blocked) add(T('choose.resume', 'Resume'), b => modelChoiceItemAction('resume', row.id, b));
    else if (['failed', 'damaged'].includes(row.state) && !blocked) {
      if (row.state === 'failed') add(T('choose.retry', 'Retry'), b => modelChoiceItemAction('resume', row.id, b));
      add(T('choose.repair', 'Repair'), b => modelChoiceItemAction('repair', row.id, b), 'is-repair');
    } else if (!row.installed && !blocked && !['paused', 'failed', 'damaged'].includes(row.state)) add(T('models.download', 'Download'), b => modelsDownloadOne(row, b), 'is-download');
    if (row.id === 'h3' && row.installed) {
      if (Number(plan?.ram_gb || 0) >= (plan?.h3_upgrade_gb || 24)) {
        const fullBtn = modelsH3FullButton(row.h3_full_upgrade);
        if (fullBtn) actions.append(fullBtn);
      }
      const sw = modelsH3SwitchButton(plan);
      if (sw) actions.append(sw);
    }
    if (!['waiting', 'downloading'].includes(row.state)) removable();
    return actions;
  }
  if (row.kind === 'community') {
    if (row.state === 'downloading') add(T('choose.pause', 'Pause'), () => modelsCommunityAction(row, 'pause'));
    else if (row.state !== 'installed' && !blocked) add(row.state === 'paused' ? T('choose.resume', 'Resume') : T('models.download', 'Download'), () => modelsCommunityAction(row, 'download'), row.state === 'paused' ? '' : 'is-download');
    if (row.installed && needsRepair && !blocked) add(T('choose.repair', 'Repair'), () => modelsCommunityAction(row, 'repair'));
    if (row.state !== 'downloading') removable();
    return actions;
  }
  if (row.kind === 'hub') {
    const hub = async action => {
      const result = await api(row.endpoint, 'POST', new URLSearchParams({model: row.id, action}).toString());
      if (result.error || result.error_code) phosToast(result.error || (result.error_code === 'disk' ? T('choose.space2', 'Not enough free space. Choose fewer models or another drive.') : result.error_code === 'drive' ? T('center.disconnected', 'Drive not connected') : T('choose.error', 'Could not finish the download. Your files are kept. Try again.')), {kind: 'danger', duration: 0});
      await modelsRefresh();
    };
    if (row.state === 'downloading') add(T('choose.pause', 'Pause'), () => hub('pause'));
    else {
      if (row.state !== 'installed' && !blocked) add(row.state === 'paused' ? T('choose.resume', 'Resume') : row.state === 'failed' ? T('choose.retry', 'Retry') : T('models.download', 'Download'), () => hub('resume'), row.state === 'not_installed' || !row.state ? 'is-download' : '');
      if (row.disk_bytes && !row.shared_elsewhere && needsRepair && !blocked) add(T('choose.repair', 'Repair'), () => hub('repair'));
      removable();
    }
    return actions;
  }
  if (row.kind === 'library') {
    if (!row.complete && !blocked) add(T('models.download', 'Download'), async () => { await startDownload(row.repoKey); await modelsRefresh(); }, 'is-download');
    if (row.complete) removable();
    if (row.state === 'damaged' && !blocked) add(T('choose.repair', 'Repair'), async () => {
      const result = await api('/models/repair', 'POST', 'repo_key=' + encodeURIComponent(row.repoKey));
      if (result.error) phosToast(result.error, {kind: 'danger', duration: 0});
      await modelsRefresh();
    });
    return actions;
  }
  if (row.state !== 'downloading') {
    if (st === 'off' && row.reason === 'h3_full_needed' && row.fits !== false && row.h3_full_upgrade?.can_download) {
      const fullBtn = modelsH3FullButton(row.h3_full_upgrade);
      if (fullBtn) actions.append(fullBtn);
    }
    if (row.enabled && row.state !== 'installed' && !blocked) add(row.state === 'failed' ? T('choose.retry', 'Retry') : T('models.download', 'Download'), async () => {
      const result = await api(row.endpoint, 'POST', '');
      if (result.error) phosToast(result.error, {kind: 'danger', duration: 0});
      await modelsRefresh();
    }, row.state === 'failed' ? '' : 'is-download');
    removable();
  }
  return actions;
}

// One queue model from the full page: the same consent route as the first run's Download,
// added to whatever is already queued (center=1), with the licence gate in front of it.
async function modelsDownloadOne(row, btn) {
  const needs = (row.fit_row?.needs || []).filter(n => !modelsCard(M.plan, n)?.installed);
  const ids = [...needs, row.id];
  // Another drive is picked for the models: the app moves them first, like the first run's
  // Download; phosModelsDriveDone carries on with this row.
  const chosen = M.plan ? modelsChosenDrive(M.plan) : null;
  if (chosen && !chosen.current) {
    M.afterMove = {ids, append: true};
    await modelsPickDrive(chosen);
    return;
  }
  return modelsPostIds(ids, true);
}
// The chosen Hailuo H3 option travels with a download that includes Hailuo H3.
function modelsH3OptionField(ids) {
  if (!ids.includes('h3') || modelsH3Options().length < 2) return {};
  return {h3_option: modelsH3Chosen().id};
}
async function modelsPostIds(ids, append) {
  try {
    const r = await fetch('/models/choices', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({selected: ids.join(','), skip: '0', ...(append ? {center: '1'} : {}), ...modelsH3OptionField(ids)})});
    const result = await r.json().catch(() => ({}));
    if (!r.ok) phosToast(modelsSubmitError(r.status, result), {kind: 'danger', duration: 0});
    else M.firstRun = false;
  } catch (_) { phosToast(T('choose.error', 'Could not finish the download. Your files are kept. Try again.'), {kind: 'danger', duration: 0}); }
  await modelsRefresh();
}
function modelsSubmitError(status, result) {
  // 451: the licence gate (licences.js) already showed the first licence this choice
  // needs; a declined one, or a second one (music after Hailuo), lands here.
  return result.error_code === 'disk' ? T('choose.space2', 'Not enough free space. Choose fewer models or another drive.')
    : status === 451 ? T('models.licence', 'One of your choices needs its licence accepted first. Press Download again to read it, or untick that model.')
    : status === 409 ? T('choose.busy', 'Your earlier choices are still downloading. Wait for them to finish.')
    : T('choose.error', 'Could not finish the download. Your files are kept. Try again.');
}

// Community rows: weights only, from a curated list; one acknowledgement the first time.
async function modelsCommunityAction(row, action) {
  if (action === 'download' && !M.plan?.community_ack) {
    const ok = await modelCenterConfirm(T('community.ack', '{name} was made by {author}, not by us. It runs on an engine Phosphene already has, but we have not ported or tested it. If it does not work, we cannot help with it. Licence: {licence}. Download it anyway?', {name: row.name, author: row.author, licence: row.licence}), T('community.ack_button', 'Download anyway'));
    if (!ok) return;
  }
  const result = await api('/models/community', 'POST', new URLSearchParams({model: row.id, action, ack: '1'}).toString());
  if (result.error || result.error_code) phosToast(result.error || (result.error_code === 'disk' ? T('choose.space2', 'Not enough free space. Choose fewer models or another drive.') : result.error_code === 'fit' ? T('choose.st_cannot_plain', 'Cannot run on this Mac') : result.error_code === 'busy' ? T('community.busy', 'Another community download is running. Try again when it finishes.') : T('choose.error', 'Could not finish the download. Your files are kept. Try again.')), {kind: 'danger'});
  await modelsRefresh();
}

function modelCenterFrees(row) {
  return Math.max(0, Number(row.frees_bytes != null ? row.frees_bytes : row.disk_bytes) || 0);
}
// What a Remove really gives back (owner, 29 Nov 2026: never "frees about 0 GB").
// A model whose files are APFS clones of another Phosphene copy frees almost nothing
// here; the button says Remove and the line under it names the other copy.
const MODELS_FREES_NOTHING = 100e6;
function modelCenterShare(row) {
  const disk = Number(row.disk_bytes) || 0;
  const frees = Math.min(disk, modelCenterFrees(row));
  if (!disk) return {kind: 'none', disk, frees};
  // Almost nothing comes back: under 100 MB of a big model, or under a tenth of a small one.
  if (disk >= MODELS_FREES_NOTHING ? frees < MODELS_FREES_NOTHING : frees < disk * 0.1) return {kind: 'shared', disk, frees};
  if (disk - frees > Math.max(MODELS_FREES_NOTHING, disk * 0.1)) return {kind: 'partly', disk, frees};
  return {kind: 'own', disk, frees};
}
// The server names the other copies by code, one per copy: 'pinokio', 'mac_app'.
function modelsCopyNames(codes) {
  const list = Array.isArray(codes) ? codes.filter(Boolean) : [];
  const pinokio = list.filter(c => c === 'pinokio').length;
  const names = [];
  if (pinokio) names.push(TP('center.copies_pinokio', pinokio, {one: 'Phosphene in Pinokio', other: '{count} copies of Phosphene in Pinokio'}));
  if (list.includes('mac_app')) names.push(T('center.copy_mac_app', 'the Phosphene Mac app'));
  return names;
}
function modelCenterOthers(row) {
  const names = modelsCopyNames(row.shared_with);
  return names.length ? modelsList(names) : '';
}
function modelCenterRemoveLabel(row) {
  const s = modelCenterShare(row);
  if (s.kind === 'shared' || s.kind === 'none') return T('center.remove', 'Remove');
  if (s.kind === 'partly') return T('center.remove_frees_of', 'Remove · frees {size} of {disk}', {size: modelChoiceBytes(s.frees), disk: modelChoiceBytes(s.disk)});
  return T('center.remove_frees_size', 'Remove · frees {size}', {size: modelChoiceBytes(s.frees)});
}
function modelCenterSharedNote(row) {
  const s = modelCenterShare(row);
  if (s.kind !== 'shared' && s.kind !== 'partly') return '';
  const others = modelCenterOthers(row);
  if (s.kind === 'shared') {
    return others
      ? T('center.shared_named', 'Same files as {others}: remove it there too to get the space back.', {others})
      : T('center.shared_unnamed', 'Same files as another copy on this Mac: frees space only once that copy is gone too.');
  }
  return others ? T('center.partly_named', 'Part of it is also used by {others}.', {others}) : '';
}
// A model kept outside Phosphene's own folders: say which drive and folder.
function modelCenterStoredAt(row) {
  const at = row.stored_at || {};
  const size = modelChoiceBytes(row.disk_bytes);
  if (at.drive && at.folder) return T('center.stored_on_drive', 'Kept on {drive} in the folder {folder}. Delete it there to free {size}.', {drive: at.drive, folder: at.folder, size});
  if (at.folder) return T('center.stored_in_folder', 'Kept in {folder}, outside Phosphene. Delete it there to free {size}.', {folder: at.folder, size});
  return T('center.shared_elsewhere', 'Stored in a folder another app uses. Remove it there.');
}
async function modelCenterRemove(id, name, row, button) {
  const s = modelCenterShare(row);
  const others = modelCenterOthers(row);
  let message = T('center.confirm_remove', 'Remove {name}? Anything that needs it will offer the download again. Your videos and pictures stay.', {name});
  message += ' ' + (s.kind === 'shared'
    ? (others
      ? T('center.confirm_shared_named', '{others} uses the same files, so this frees almost no space until you remove it there too.', {others})
      : T('center.confirm_shared_unnamed', 'Another copy on this Mac uses the same files, so this frees almost no space until that copy is gone too.'))
    : s.kind === 'partly'
    ? (others
      ? T('center.confirm_partly_named', 'It takes {disk} here, but {others} uses part of the same files, so this frees about {size}.', {disk: modelChoiceBytes(s.disk), others, size: modelChoiceBytes(s.frees)})
      : T('center.confirm_partly_unnamed', 'It takes {disk} here, but another copy on this Mac uses part of the same files, so this frees about {size}.', {disk: modelChoiceBytes(s.disk), size: modelChoiceBytes(s.frees)}))
    : T('center.confirm_frees', 'Frees about {size}.', {size: modelChoiceBytes(s.frees)}));
  if (!await modelCenterConfirm(message)) return;
  button.disabled = true;
  try {
    const r = await api('/models/choices/remove', 'POST', 'model=' + encodeURIComponent(id));
    if (r.error) phosToast(r.error, {kind: 'danger'});
    // Whatever the row said before, a Remove that gave back almost nothing never reports "About 0 GB freed".
    else if (Number(r.freed) < MODELS_FREES_NOTHING && (s.kind === 'shared' || Number(r.freed) < s.disk * 0.1)) phosToast(T('center.removed_shared', 'Removed {name}. Its space comes back once no other copy uses the same files.', {name}), {kind: 'success'});
    else phosToast(T('center.removed', 'Removed {name}. About {size} freed.', {name, size: modelChoiceBytes(r.freed)}), {kind: 'success'});
    await modelsRefresh();
  } finally { button.disabled = false; }
}
// A Hailuo H3 install moves to a ready-made pack (Compact or Smallest) in two steps, each
// confirmed (the server's GET /h3/small-switch?target= answer, plan.h3_switch.targets; live
// progress from /status.h3.switches): 1) download the pack, which is checked before anything
// goes; 2) once it is ready, remove the files only the old install used, each with the space it
// really gives back, and the reason when one has to stay. Every size comes from the server.
function modelsH3SwitchTargets(plan) {
  const sw = (plan && plan.h3_switch) || null;
  if (!sw || !sw.targets) return [];
  const live = (globalThis.H3 && globalThis.H3.switches) || {};
  return ['q4', 'small'].filter(t => sw.targets[t]).map(t => {
    const base = sw.targets[t], l = live[t];
    return l && l.offered ? {...base, ...l, target: t, frees_after_bytes: base.frees_after_bytes, net_frees_bytes: base.net_frees_bytes} : {...base, target: t};
  });
}
function modelsH3FullButton(up) {
  if (!up || !up.can_download) return null;
  if (up.downloading) {
    return modelsEl('span', 'mdl-shared', T('models.h3_full_downloading', 'Downloading Full quality…'));
  }
  const dl = Math.round(up.download_gb || 70), disk = Math.round(up.disk_need_gb || 54);
  const b = modelsEl('button', 'ghost-btn mdl-btn is-download',
    T('models.download_h3_full', 'Download Full quality (~{dl} GB)', {dl}));
  b.type = 'button';
  if (up.enough_space === false) {
    b.disabled = true;
    b.title = T('models.h3_full_needs_disk', 'Needs {disk} GB free disk to download Full quality Hailuo H3.', {disk});
  } else {
    b.title = T('models.h3_full_tip', 'Downloads {dl} GB more ({disk} GB free disk needed). Your existing videos stay untouched.', {dl, disk});
  }
  b.addEventListener('click', async ev => {
    ev.preventDefault(); ev.stopPropagation();
    const msg = T('models.h3_full_confirm', 'Download Full quality Hailuo H3? This downloads about {dl} GB more (needs {disk} GB free disk). Your existing videos stay untouched.', {dl, disk});
    if (!await modelCenterConfirm(msg, T('models.h3_switch_ok', 'Download'))) return;
    b.disabled = true;
    try {
      const r = await fetch('/h3/app-install', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({kind: 'install', option: 'compact'}),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 451) phosToast(T('models.h3_full_licence', 'Accept the Hailuo H3 licence to download Full quality.'), {kind: 'danger'});
      else if (!r.ok && !j.install) phosToast(j.error || T('models.h3_switch_failed', 'Could not start the download. Nothing was removed.'), {kind: 'danger'});
      else phosToast(T('models.h3_full_started', 'Downloading Full quality Hailuo H3. Hailuo H3 keeps working until it is ready.'), {kind: 'success'});
      await modelsRefresh();
    } finally { b.disabled = false; }
  });
  return b;
}

function modelsH3SwitchButton(plan) {
  const sws = modelsH3SwitchTargets(plan).filter(sw => sw.offered);
  if (!sws.length) return null;
  const wrap = modelsEl('span', 'mdl-switches');
  for (const sw of sws) { const b = modelsH3SwitchOne(sw); if (b) wrap.append(b); }
  return wrap.childNodes.length ? wrap : null;
}
function modelsH3SwitchOne(sw) {
  const name = modelsH3OptionName(sw.target);
  if (sw.installing) {
    return modelsEl('span', 'mdl-shared', sw.percent != null
      ? T('models.h3_switch_to_progress', 'Downloading {name} · {n}%', {name, n: modelChoiceNum(sw.percent, 0)})
      : T('models.h3_switch_to_progress_plain', 'Downloading {name}', {name}));
  }
  const removable = (sw.items || []).filter(i => i.can_remove);
  if (sw.small_ready) {
    if (!removable.length || !sw.frees_bytes) return null;
    const b = modelsEl('button', 'ghost-btn mdl-btn is-switch',
      T('models.h3_switch_to_remove', 'Finish moving to {name} · frees {size}', {name, size: modelChoiceBytes(sw.frees_bytes)}));
    b.type = 'button';
    b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); modelsH3SwitchRemove(sw, b); });
    return b;
  }
  const after = Number(sw.frees_after_bytes || 0);
  const net = Number(sw.net_frees_bytes || 0);
  const dl = sw.download || {};
  // Moving to a smaller pack is offered when the disk really ends up freer; moving up to Compact
  // (from Smallest) is offered with its download, because it brings today's look back.
  if (sw.target !== 'q4' && (!after || net <= 0)) return null;
  const label = net > 0
    ? T('models.h3_switch_to', 'Switch to {name} · about {size} more free space', {name, size: modelChoiceBytes(net)})
    : T('models.h3_switch_to_dl', 'Switch to {name} · {size} download', {name, size: modelChoiceBytes(dl.remaining_bytes || 0)});
  const b = modelsEl('button', 'ghost-btn mdl-btn is-switch', label);
  b.type = 'button';
  if (dl.enough_space === false) {
    b.disabled = true;
    b.title = T('models.h3_switch_to_disk', 'Needs {size} free to download {name} first.', {name, size: modelChoiceBytes(dl.need_bytes)});
  } else {
    b.title = (sw.target === 'q4'
      ? T('models.h3_q4_line_one', 'Matches Full quality in a smaller download. Start pictures, References and 10 to 15 s clips included.')
      : T('models.h3_smallest_line_one', 'Smallest download: the same video model with a lighter text reader. Faces can have less detail.'))
      + ' ' + T('models.h3_switch_to_what', 'Downloads {dl} first. Old files stay until the new pack is verified and you confirm removing them.', {dl: modelChoiceBytes(dl.remaining_bytes || 0)});
  }
  b.addEventListener('click', async ev => {
    ev.preventDefault(); ev.stopPropagation();
    const msg = T('models.h3_switch_to_confirm', 'Switch Hailuo H3 to {name}? This downloads {dl} and verifies it while Hailuo H3 keeps working. Once ready, you choose which old files to remove (freeing about {size}).', {name, dl: modelChoiceBytes(dl.remaining_bytes || 0), size: modelChoiceBytes(after)});
    if (!await modelCenterConfirm(msg, T('models.h3_switch_ok', 'Download'))) return;
    b.disabled = true;
    try {
      // The H3 licence screen comes first when it is not accepted yet (the licence gate around
      // fetch answers the 451 and sends this again).
      const r = await fetch('/h3/small-switch', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({target: sw.target})});
      const j = await r.json().catch(() => ({}));
      if (r.status === 451) phosToast(T('models.h3_switch_to_licence', 'Accept the Hailuo H3 licence to download {name}.', {name}), {kind: 'danger'});
      else if (!r.ok) phosToast(j.error || T('models.h3_switch_failed', 'Could not start the download. Nothing was removed.'), {kind: 'danger'});
      else phosToast(T('models.h3_switch_to_started', 'Downloading {name}. Hailuo H3 keeps working until it is ready.', {name}), {kind: 'success'});
      await modelsRefresh();
    } finally { b.disabled = false; }
  });
  return b;
}
// The second step: which old files go, each with what it frees, and what stays and why.
async function modelsH3SwitchRemove(sw, button) {
  const items = sw.items || [];
  const pack = modelsH3OptionName(sw.target);
  const name = id => id === 'text_encoder' ? T('models.h3_item_text', 'The big text reader')
    : id === 'compact_engine' ? T('models.h3_item_compact', 'The big video model copy')
    : id === 'source' ? T('models.h3_item_source', 'The full-precision copy')
    : id === 'adapter' ? T('models.h3_item_adapter', "Smallest's text adapter")
    : id === 'encoder_q4' ? T('models.h3_item_q4', "Compact's text reader") : id;
  const go = items.filter(i => i.can_remove).map(i => T('models.h3_item_frees', '{name}: frees {size}', {name: name(i.id), size: i.frees_label || modelChoiceBytes(i.frees_bytes)}));
  const stay = items.filter(i => !i.can_remove && i.keep_reason).map(i => T('models.h3_item_stays', '{name} stays: {why}', {name: name(i.id), why: i.keep_reason}));
  const msg = [T('models.h3_switch_to_remove_confirm', '{name} is ready. Remove the old Hailuo H3 files to free about {size}? Your videos stay untouched.', {name: pack, size: sw.frees_label || modelChoiceBytes(sw.frees_bytes)}), ...go, ...stay].join('\n');
  if (!await modelCenterConfirm(msg, T('center.confirm_ok', 'Remove'))) return;
  button.disabled = true;
  try {
    const body = new URLSearchParams({target: sw.target, items: items.filter(i => i.can_remove).map(i => i.id).join(','), confirmed: 'yes'});
    const r = await fetch('/h3/small-switch/remove', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) phosToast(j.error || T('models.h3_switch_remove_failed', 'Could not remove the big files. Refresh to see what remains.'), {kind: 'danger'});
    else phosToast(T('models.h3_switch_to_removed', 'Hailuo H3 now uses {name}. About {size} freed.', {name: pack, size: j.freed_label || ''}), {kind: 'success'});
    await modelsRefresh();
  } finally { button.disabled = false; }
}
function modelCenterConfirm(message, okLabel) {
  const dialog = document.getElementById('modelCenterConfirm');
  dialog.querySelector('p').textContent = message;
  const ok = dialog.querySelector('button[value="remove"]');
  if (ok) ok.textContent = okLabel || T('center.confirm_ok', 'Remove');
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'remove'), {once: true});
    dialog.returnValue = '';
    dialog.showModal();
  });
}

// ---------------------------------------------------------------- actions

async function modelChoiceItemAction(action, modelId, btn) {
  if (btn) btn.disabled = true;
  const url = action === 'pause' ? '/models/choices/pause' : action === 'repair' ? '/models/choices/repair' : '/models/choices/resume';
  try {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({model: modelId})});
    if (r.status === 507) modelsSay(T('choose.space2', 'Not enough free space. Choose fewer models or another drive.'), true);
  } catch (_) { /* the next poll shows the real state */ }
  setTimeout(modelsRefresh, 300);
}
async function modelsTogglePause() {
  const st = M.plan?.progress?.state;
  const pause = document.getElementById('mdlPause'); pause.disabled = true;
  const url = ['paused', 'failed'].includes(st) ? '/models/choices/resume' : '/models/choices/pause';
  try {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: ''});
    if (r.status === 507) modelsSay(T('choose.space2', 'Not enough free space. Choose fewer models or another drive.'), true);
  } catch (_) { /* the next poll shows the real state */ }
  setTimeout(modelsRefresh, 400);
}
// The one button: Download on the guided page; once downloading, Keep working / Start making.
async function modelsGo() {
  const page = document.getElementById('modelsPage');
  if (page?.dataset.view === 'progress') { M.justSubmitted = false; modelsGoMaking(); return; }
  return submitModelChoices();
}
async function submitModelChoices(skip = false) {
  const go = document.getElementById('mdlGo');
  if (go) go.disabled = true;
  // A drive other than the models' own is picked: the app moves the folder first (its own
  // checks), and phosModelsDriveDone carries on with Download.
  const chosen = M.plan && !skip && M.sel.size ? modelsChosenDrive(M.plan) : null;
  if (chosen && !chosen.current) {
    M.afterMove = {ids: null, append: false};
    await modelsPickDrive(chosen);
    return;
  }
  try {
    const r = await fetch('/models/choices', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({selected: skip ? '' : modelsOrdered().join(','), skip: skip ? '1' : '0', ...(skip ? {} : modelsH3OptionField(modelsOrdered()))})});
    const result = await r.json().catch(() => ({}));
    if (!r.ok) { modelsSay(modelsSubmitError(r.status, result), true); if (go) go.disabled = false; return; }
    if (skip || !M.sel.size) { M.firstRun = false; modelsGoMaking(); return; }
    M.justSubmitted = true;
    M.firstRun = false;
    await modelsRefresh();
  } catch (_) {
    if (go) go.disabled = false;
    modelsSay(T('choose.error', 'Could not finish the download. Your files are kept. Try again.'), true);
  }
}
// The ticks in the page's own order (video first), so downloads start with what the
// person can make soonest, whatever order they ticked in.
function modelsOrdered() {
  const order = (M.plan?.makes || []).map(m => m.id);
  const rank = id => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  const ids = [...M.sel].sort((a, b) => rank(a) - rank(b));
  const rule = M.plan?.fast_first;
  if (rule && Array.isArray(rule.order) && rule.order.length) {
    const pri = new Map(rule.order.map((k, i) => [k, i]));
    const ranked = ids.filter(id => pri.has(id));
    if (ranked.length > 1) {
      ranked.sort((a, b) => pri.get(a) - pri.get(b));
      let idx = 0;
      return ids.map(id => pri.has(id) ? ranked[idx++] : id);
    }
    return ids;
  }
  if (rule && ids.includes(rule.first) && ids.includes(rule.then) && ids.indexOf(rule.first) > ids.indexOf(rule.then)) {
    ids.splice(ids.indexOf(rule.first), 1);
    ids.splice(ids.indexOf(rule.then), 0, rule.first);
  }
  return ids;
}
// "Not now" on a first run records the decision (nothing downloads); afterwards it closes.
function modelsLater() {
  if (M.firstRun && !M.plan?.progress?.decided) return submitModelChoices(true);
  modelsGoMaking();
}
function skipModelChoices() { return modelsLater(); }
function modelChoiceKey(event) {
  if (event.key === 'Escape' && M.depth === 'all' && M.firstRun) { event.preventDefault(); M.depth = 'guided'; modelsRefresh(); }
}

// ---------------------------------------------------------------- drives (Mac app)

function modelsCanMove() {
  const caps = Array.isArray(window.__phosNativeCaps) ? window.__phosNativeCaps : [];
  return typeof isMacApp === 'function' && isMacApp() && caps.includes('modelsDrive');
}
function modelsCanPickDrives(plan) { return plan.host === 'mac' && modelsCanMove() && !plan.running; }
// The drive the models go to: kept by the person's pick while it still fits; when this Mac
// is short and another drive has room (recommend.kind "move"), that drive is picked for them.
function modelsResolveTarget(plan, selectionChanged = false) {
  if (!modelsCanPickDrives(plan) || M.moving !== null) return;
  const drives = plan.drives || [];
  const cur = drives.find(d => d.current);
  const rec = plan.recommend || {};
  const auto = rec.kind === 'move' && drives.some(d => d.id === rec.id) ? rec.id : cur && cur.problem !== 'missing' ? cur.id : null;
  const picked = drives.find(d => d.id === M.target && !d.problem);
  if (!M.targetManual || !picked) { M.target = auto; M.targetManual = false; return; }
  if (selectionChanged && !picked.fits && auto !== null && auto !== picked.id && drives.find(d => d.id === auto)?.fits) {
    M.target = auto; M.targetManual = false;
  }
}
function modelsElsewhere() {
  const chosen = M.plan ? modelsChosenDrive(M.plan) : null;
  return !!(chosen && !chosen.current);
}
function modelsChosenDrive(plan) {
  const drives = plan.drives || [];
  const cur = drives.find(d => d.current);
  if (!modelsCanPickDrives(plan) || M.target === null) return cur;
  return drives.find(d => d.id === M.target) || cur;
}
// Room for the choice on the chosen drive: where the models are now, the server's own sum;
// on a picked drive, its fit (the server checks again after the move, before any download).
function modelsEnough(plan) {
  const chosen = modelsChosenDrive(plan);
  if (!chosen || chosen.current) return !!plan.enough;
  return !plan.total_bytes || (!!chosen.fits && !chosen.problem);
}
function modelsAdvice(plan) {
  const drives = plan.drives || [];
  const rec = plan.recommend || {};
  const cur = drives.find(d => d.current);
  const target = drives.find(d => d.id === rec.id);
  if (rec.kind === 'missing') return T('choose.advice_missing', '{drive} isn’t connected. Plug it in, or pick another place below.', {drive: cur?.name || T('choose.your_drive', 'Your models drive')});
  if (rec.kind === 'move' && target) {
    const mac = drives.find(d => d.internal);
    if (cur && cur.internal) return T('choose.advice_move', 'This Mac has {free} free. Put the models on {drive} ({dfree} free).', {free: modelChoiceBytes(mac?.free), drive: target.name, dfree: modelChoiceBytes(target.free)});
    return T('choose.advice_move_from', '{from} is getting full. Put the models on {drive} ({dfree} free).', {from: modelsDriveName(cur), drive: target.name, dfree: modelChoiceBytes(target.free)});
  }
  if (rec.kind === 'roomy') return T('choose.advice_roomy', '{drive} has room for these and plenty more.', {drive: modelsDriveName(cur)});
  if (rec.kind === 'tight') return T('choose.advice_tight', 'They fit on {drive}, with little room left for what you make.', {drive: modelsDriveName(cur)});
  return T('choose.advice_none', 'No drive has room for all of these. Choose fewer models, or free some space.');
}
function modelsDriveTile(d, plan) {
  const tile = modelsEl('button', 'mdl-drive');
  tile.type = 'button';
  tile.setAttribute('role', 'radio');
  const chosen = modelsChosenDrive(plan);
  const isChosen = !!chosen && chosen.id === d.id;
  tile.setAttribute('aria-checked', isChosen ? 'true' : 'false');
  const canPick = modelsCanPickDrives(plan) && !d.problem && M.moving === null;
  tile.disabled = !canPick && !isChosen;
  tile.classList.toggle('is-chosen', isChosen);
  const recommended = (plan.recommend || {}).id === d.id && (plan.recommend || {}).kind === 'move';
  tile.classList.toggle('is-recommended', recommended);
  tile.append(modelsEl('strong', '', d.problem === 'missing' ? (d.name || T('choose.your_drive', 'Your models drive')) : modelsDriveName(d)));
  if (d.free != null) tile.append(modelsEl('span', 'mdl-drive-free', d.total
    ? T('choose.free_total', '{free} free · {total}', {free: modelChoiceBytes(d.free), total: modelChoiceBytes(d.total)})
    : T('choose.free_only', '{free} free', {free: modelChoiceBytes(d.free)})));
  const notes = {
    missing: T('choose.drive_missing', 'Not connected'),
    readonly: T('choose.drive_readonly', 'macOS can only read this drive'),
    fat32: T('choose.drive_fat32', 'Can’t hold files over 4 GB. Reformat it as APFS to use it.'),
    network: T('choose.drive_network', 'Network drives are too slow for models')
  };
  let tag = '';
  if (M.moving !== null && M.moving === d.id) tag = T('choose.drive_switching', 'Switching…');
  else if (isChosen) tag = T('choose.drive_here', 'Models go here');
  else if (recommended) tag = T('choose.drive_recommended', 'Recommended');
  if (tag) tile.append(modelsEl('span', 'mdl-drive-tag', tag));
  if (d.problem) tile.append(modelsEl('span', 'mdl-drive-note is-warn', notes[d.problem] || ''));
  else if (!d.fits && d.free != null) tile.append(modelsEl('span', 'mdl-drive-note is-warn', T('choose.drive_full', 'Not enough room for this choice')));
  if (d.note === 'exfat') tile.append(modelsEl('span', 'mdl-drive-note', T('choose.drive_exfat', 'Formatted for Windows (exFAT). It works; APFS is faster and safer.')));
  if (d.speed) tile.append(modelsEl('span', 'mdl-drive-note' + (d.speed.grade === 'slow' ? ' is-warn' : ''), d.speed.grade === 'slow'
    ? T('choose.speed_slow', 'Reads {n} MB/s. Renders take longer to start from this drive.', {n: modelChoiceNum(d.speed.read, 0)})
    : T('choose.speed_ok', 'Reads {n} MB/s. Fast enough for models.', {n: modelChoiceNum(d.speed.read, 0)})));
  if (canPick) tile.addEventListener('click', () => {
    M.target = d.id; M.targetManual = true; M.moveNote = '';
    // Short of space and nothing chosen yet: the set the chooser recommends is ticked if it fits there.
    if (M.plan && M.plan.recommendation?.kind === 'no_space' && !M.touched && !M.sel.size) {
      const def = modelsDefaultSel(M.plan);
      if (def.size) { M.sel = def; modelsRefresh(); return; }
    }
    if (M.plan) modelsRender(M.plan);
  });
  return tile;
}
// Mac app: time the drive, then ask the app to switch the models folder to it
// (ModelStore.swift: the same checks and link as Settings > Move to another drive).
async function modelsPickDrive(d) {
  M.moving = d.id; M.moveNote = '';
  if (M.plan) modelsRender(M.plan);
  if (!d.internal) {
    try {
      const r = await fetch('/models/choices/speed', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({drive: d.path})});
      if (r.ok) d.speed = await r.json();
      else if ((await r.json().catch(() => ({}))).error_code === 'stuck') {
        // The drive took no data for 25 s: never switch the models to it.
        M.moving = null; M.moveOk = false;
        modelsKeepCurrent();
        M.moveNote = T('choose.drive_stuck', '{drive} isn’t answering. Unplug it, plug it back in, and try again.', {drive: d.name});
        modelsRefresh();
        return;
      }
    } catch (_) { /* the move still checks the drive */ }
  }
  try {
    window.webkit.messageHandlers.phosphene.postMessage({type: 'modelsDrive', path: d.internal ? '' : d.path});
  } catch (_) {
    M.moving = null; M.moveOk = false;
    modelsKeepCurrent();
    M.moveNote = T('settings.to_keep_models_on_an', 'To keep models on an external drive: in the menu bar, choose Phosphene > Settings… (⌘,). ');
    modelsRefresh();
  }
}
// The app's answer: {ok, message}. message is the app's own (translated) text.
function phosModelsDriveDone(result) {
  M.moving = null;
  M.moveNote = String(result?.message || '');
  M.moveOk = !!result?.ok;
  const then = M.moveOk ? M.afterMove : null;
  if (M.moveOk) { M.target = null; M.targetManual = false; }
  else modelsKeepCurrent();
  M.afterMove = null;
  // Moved: the drive is now where the models are, so the Download that asked for the move
  // carries on (the first run's ticks, or one row of the full page). A failed move starts nothing.
  return modelsRefresh().then(() => {
    if (!then) return;
    return then.ids ? modelsPostIds(then.ids, then.append) : submitModelChoices();
  });
}
function modelsKeepCurrent() {
  M.afterMove = null;
  const cur = (M.plan?.drives || []).find(d => d.current);
  M.target = cur ? cur.id : null;
  M.targetManual = !!cur;
}

// ---------------------------------------------------------------- the chip

// Away from the page while downloading: a small chip keeps the downloads in sight and
// opens the page again. After a restart main.js shows it from BOOT.
let modelChoiceChipPoll = null;
function refreshModelChoiceChip(plan) {
  const chip = document.getElementById('modelChoiceChip');
  if (!chip) return;
  const active = plan && modelsActive(plan);
  chip.hidden = M.open || !active;
  clearInterval(modelChoiceChipPoll);
  if (chip.hidden) return;
  const items = plan.items || [];
  const total = items.reduce((a, i) => a + (i.total || 0), 0);
  const done = items.reduce((a, i) => a + (i.state === 'done' ? i.total : i.done || 0), 0);
  const st = plan.progress.state;
  chip.querySelector('span').textContent = st === 'paused' ? T('choose.chip_paused', 'Downloads paused')
    : st === 'failed' ? T('choose.chip_failed', 'A download stopped')
    : T('choose.chip', 'Downloading models · {pct}%', {pct: modelChoiceNum(total ? Math.floor(done / total * 100) : 0, 0)});
  chip.style.setProperty('--p', total ? done / total : 0);
  modelChoiceChipPoll = setInterval(modelsChipFetch, 4000);
}
// The chip's own poll, away from the page. Its reply is dropped when the page refreshed (or
// opened) meanwhile, so an old idle reply can never hide the chip of a running download.
async function modelsChipFetch() {
  if (M.open) return;
  const rev = M.rev;
  try {
    const r = await fetch('/models/choices');
    if (!r.ok) return;
    const plan = await r.json();
    if (M.open || rev !== M.rev) return;
    M.plan = plan;
    refreshModelChoiceChip(plan);
  } catch (_) {}
}
async function initModelChoiceChip() { return modelsChipFetch(); }

Object.assign(globalThis, {openModelChoices, openModelsModal, refreshModelChoices, submitModelChoices, skipModelChoices, modelChoiceKey,
  modelsPageEnter, modelsPageLeave, modelsLater, modelsGo, modelsTogglePause, modelChoiceItemAction, phosModelsDriveDone,
  initModelChoiceChip, refreshModelChoiceChip, modelChoiceGB, modelChoiceBytes, modelCenterPlain});

function _modelsSwitchToReadyH3() {
  try {
    const saved = typeof H3_ENGINE_LS_KEY === 'string' ? localStorage.getItem(H3_ENGINE_LS_KEY) : null;
    const ltxInstalled = !!modelsCard(M.plan, 'ltx')?.installed;
    const h3Installed = !!modelsCard(M.plan, 'h3')?.installed || !!(globalThis.H3 && globalThis.H3.available);
    if (!saved && !ltxInstalled && h3Installed && typeof setEngine === 'function'
        && typeof currentEngine === 'function' && currentEngine() === 'ltx') {
      if (globalThis.H3 && globalThis.H3.available) setEngine('h3', { persist: false });
      else if (typeof poll === 'function') poll();
    }
  } catch (_) {}
}

function modelsProSpeedups(rows, plan) {
  const sec = modelsEl('section', 'mdl-group mdl-ctrl-sec is-pro-speedups');
  sec.dataset.group = 'pro_speedups';
  const h = modelsEl('h2', 'mdl-group-title', T('models.pro_speedups', 'Pro speed-ups'));
  h.id = 'mdlGroup-pro-speedups';
  sec.setAttribute('aria-labelledby', h.id);
  const head = modelsEl('div', 'mdl-group-head');
  const installedN = rows.filter(r => r.state === 'installed').length;
  head.append(h, modelsEl('span', 'mdl-group-count', installedN + ' / ' + rows.length));
  sec.append(head, modelsEl('p', 'mdl-group-note', T('models.pro_speedups_note', 'Installed in the background while no render is running.')));
  const list = modelsEl('div', 'mdl-ctrl-list');
  list.append(modelsCtrlColumns(false));
  for (const r of rows) {
    const el = modelsEl('div', 'mdl-ctrl-row is-flat is-addon is-pro-speedup');
    el.dataset.id = r.id || ('pro_speedup:' + r.lane);
    el.dataset.state = r.state || 'not_installed';
    const ident = modelsEl('div', 'mdl-ctrl-ident is-compact');
    const copy = modelsEl('div', 'mdl-ctrl-copy');
    const title = modelsEl('div', 'mdl-ctrl-title');
    title.append(modelsEl('strong', 'mdl-ctrl-name', r.name || r.lane || r.id));
    copy.append(title);
    ident.append(copy);
    const sizeCol = modelsEl('div', 'mdl-ctrl-num');
    const bytes = Number(r.state === 'installed' ? (r.disk_bytes || r.bytes || 0) : (r.bytes || 0));
    if (bytes > 0) sizeCol.append(modelsEl('span', 'mdl-num-main', modelChoiceBytes(bytes)));
    const memCol = modelsEl('div', 'mdl-ctrl-num');
    if (r.min_ram_gb) memCol.append(modelsEl('span', 'mdl-num-main', Math.round(Number(r.min_ram_gb)) + ' GB'));
    const actCol = modelsEl('div', 'mdl-ctrl-act');
    const cls = r.state === 'installed' ? 'mdl-st is-ok'
      : r.state === 'installing' ? 'mdl-st is-busy'
      : r.state === 'waiting_disk' ? 'mdl-st is-warn'
      : 'mdl-st is-off';
    actCol.append(modelsEl('span', cls, r.status_text || ''));
    el.append(ident, sizeCol, memCol, actCol);
    list.append(el);
  }
  sec.append(list);
  return sec;
}
