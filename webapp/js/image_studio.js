// webapp/js/image_studio.js — Phosphene Image Studio 2.0 (Canvas-First 3-Zone Studio)
//
// Universal interactive canvas across all modern image models (Ideogram 4.6 Dev,
// FLUX 3 Klein, Ming-Image 0.2 Design, MiniMax-H3-Image, P-H3-Image, Reference Edit).
// Promotes layers, collage & text universally; adds Brush Mask Inpaint, 1-Click
// Auto-Select Subject/BG & RGBA Cutout, Drag-Edge Outpaint, Click-to-Pin (1) Quick
// Edit, Universal Snapback + Lab Color Calibration, Before/After Wipe Slider,
// Non-Destructive Edit Tree, Fast 2x Upscaler, PNG Metadata Recall, 1-Click
// Animate -> Video, and keyboard shortcuts.

const IS2_ASPECTS = ['16:9', '1:1', '4:5', '9:16', '3:2', '2:3', '4:3', '3:4', '21:9'];
const IS2_COUNTS = [1, 2, 4, 8];
const IS2_TEXT_COLORS = ['#F4F4F5', '#0A0A0B', '#5EEAFF', '#FF2E9F', '#B14AFF', '#D4D4D8'];

// Modern-models-only Job-First catalogue (no legacy SD 1.5 / SDXL cockpit)
function _is2Jobs() {
  const form = _is2$('imgStudioEngine');
  const options = Array.from(form?.options || []);
  const optionLabel = value => options.find(o => o.value === value)?.textContent;
  const starter = T('stage.engine_flux2_4b', 'FLUX.2 [klein] 4B');
  const baseQuality = T('models.flux3_base', 'Base quality');
  const jobs = [
    {
      id: 'flux2', name: starter, shortJob: '',
      desc: optionLabel('auto') || starter,
      tiers: { standard: { engine: 'auto', label: T('is2.tier.standard', 'Standard'), sub: starter } },
    },
    {
      id: 'ideogram46',
      name: T('is2.model.ideogram46', 'Ideogram 4.6 Dev'),
      shortJob: T('is2.job.ideogram46_short', 'All-around & text'),
      desc: T('is2.job.ideogram46_desc', 'All-around flagship, exact typography & precision canvas edits'),
      tiers: {
        draft:    { engine: 'ideogram46_inline', draft: true,  label: T('is2.tier.draft', 'Draft'),    sub: T('is2.tier.ideo_draft', '1 MP · 8 steps · fast') },
        standard: { engine: 'ideogram46_inline', draft: false, label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.ideo_std', '1 MP · crisp default') },
        high:     { engine: 'ideogram46_high_inline', draft: false, label: T('is2.tier.high', 'High'), sub: T('is2.tier.ideo_high', '2 MP · extra detail') },
        '4k':     { engine: 'ideogram46_ultra_inline', draft: false, label: '4K', sub: T('is2.tier.ideo_4k', 'Up to 16 MP · 24 GB+') },
      },
    },
    {
      id: 'flux3',
      name: T('is2.model.flux3', 'FLUX 3 Klein'),
      shortJob: T('is2.job.flux3_short', 'Fast photoreal · 10 refs'),
      desc: T('is2.job.flux3_desc', 'Fast photorealism & multi-reference consistency (up to 10 refs)'),
      tiers: {
        draft:    { engine: 'flux3_distilled_q4', label: T('is2.tier.draft', 'Draft'),    sub: T('is2.tier.flux_draft', 'Q4 · lowest RAM') },
        standard: { engine: 'flux3_distilled_q8', label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.flux_std', 'Q8 · 16 steps · recommended') },
        q6: { engine: 'flux3_distilled_q6', label: 'Q6', sub: optionLabel('flux3_distilled_q6') || 'FLUX 3 Q6' },
        base4: { engine: 'flux3_base_q4', label: baseQuality + ' Q4', sub: optionLabel('flux3_base_q4') || 'FLUX 3 Q4' },
        base6: { engine: 'flux3_base_q6', label: baseQuality + ' Q6', sub: optionLabel('flux3_base_q6') || 'FLUX 3 Q6' },
        high:     { engine: 'flux3_base_q8',      label: T('is2.tier.high', 'High'),     sub: T('is2.tier.flux_high', 'Base Quality · 50 steps') },
      },
    },
    {
      id: 'ming',
      name: T('is2.model.ming', 'Ming-Image 0.2 Design'),
      shortJob: T('is2.job.ming_short', 'Posters, UI & RGBA'),
      desc: T('is2.job.ming_desc', 'Posters, UI mockups & native transparent RGBA graphics'),
      tiers: {
        standard: { engine: 'ming_standard_inline', label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.ming_std', '1 MP · posters & RGBA') },
        high:     { engine: 'ming_high_inline',     label: T('is2.tier.high', 'High'),     sub: T('is2.tier.ming_high', '4 MP · sharp print detail') },
      },
    },
    {
      id: 'h3image',
      name: T('is2.model.h3image', 'MiniMax-H3-Image'),
      shortJob: T('is2.job.h3image_short', '4–24 MP cinematic'),
      desc: T('is2.job.h3image_desc', 'Big 4–24 MP cinematic stills with rich filmic lighting'),
      tiers: {
        draft:    { engine: 'h3image_draft_inline',    label: T('is2.tier.draft', 'Draft'),    sub: T('is2.tier.h3_draft', '4 MP · fast check') },
        standard: { engine: 'h3image_standard_inline', label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.h3_std', '8 MP · cinema still') },
        high:     { engine: 'h3image_high_inline',     label: T('is2.tier.high', 'High'),     sub: T('is2.tier.h3_high', '16 MP · ultra detail') },
        '4k':     { engine: 'h3image_ultra_inline',    label: '4K', sub: T('is2.tier.h3_ultra', '24 MP Ultra') },
      },
    },
    {
      id: 'ph3image',
      name: T('is2.model.ph3image', 'P-H3-Image'),
      shortJob: T('is2.job.ph3image_short', 'Fast 1.5–8 MP stills'),
      desc: T('is2.job.ph3image_desc', 'Fast 1.5–8 MP cinematic stills & clean typography'),
      tiers: {
        quick: { engine: 'ph3image_draft_inline', label: T('is2.tier.draft', 'Draft'), sub: optionLabel('ph3image_draft_inline') || T('is2.model.ph3image', 'P-H3-Image') },
        draft:    { engine: 'ph3image_fast_inline',     label: T('engines.fast', 'Fast'),    sub: T('is2.tier.ph3_fast', '1.5 MP · ~1 min') },
        standard: { engine: 'ph3image_standard_inline', label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.ph3_std', '4 MP · exact text') },
        high:     { engine: 'ph3image_inline',          label: T('is2.tier.high', 'High'),     sub: T('is2.tier.ph3_high', '8 MP · high detail') },
      },
    },
    {
      id: 'z_image_turbo',
      name: T('is2.model.z_image_turbo', 'Z-Image Turbo'),
      shortJob: T('is2.job.zimage_short', 'Apache-2.0 · 4-bit'),
      desc: T('is2.job.zimage_desc', 'Fast Apache-2.0 photorealism (~6.4 GB peak with low-RAM mode, 16 GB+ Macs)'),
      loraMode: 'image:z_image_turbo',
      tiers: {
        standard: { engine: 'z_image_turbo_inline', label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.zimage_std', '4-bit · 9 steps · ~30–55s') },
      },
    },
    {
      id: 'qwen_edit',
      name: T('is2.model.qwen', 'Reference Edit (Qwen)'),
      shortJob: T('is2.job.qwen_short', 'Multi-ref photo retouch'),
      desc: T('is2.job.qwen_desc', 'Precision multi-reference photo retouching & wardrobe swaps'),
      loraMode: 'image:qwen',
      tiers: {
        draft:    { engine: 'qwen_edit_lightning_inline', label: T('is2.tier.draft', 'Draft'),    sub: T('is2.tier.qwen_draft', '4-step Lightning') },
        standard: { engine: 'qwen_edit_inline',           label: T('is2.tier.standard', 'Standard'), sub: T('is2.tier.qwen_std', '8-step Q6') },
        high:     { engine: 'qwen_edit_high_inline',      label: T('is2.tier.high', 'High'),     sub: T('is2.tier.qwen_high', '40-step Q8 · final') },
      },
    },
  ];
  // Keep the form's catalogue as the fallback for older or newly installed engines.
  const known = new Set(jobs.flatMap(j => Object.values(j.tiers).map(t => t.engine)));
  for (const option of options) {
    const engine = option.value;
    if (!engine || known.has(engine)) continue;
    if ((engine === 'mock_inline' || engine.startsWith('hidream')) &&
        engine !== form.value && !IS2.engineStatus[engine]?.cached) continue;
    if (engine === 'mock_inline' && engine !== form.value) continue;
    const name = option.textContent.split(' (')[0].trim();
    jobs.push({ id: engine, name, shortJob: '', desc: option.textContent,
      tiers: { standard: { engine, label: T('is2.tier.standard', 'Standard'), sub: name } } });
  }
  return jobs;
}

function _is2Status(engine) {
  const rows = IS2.engineStatus;
  return rows[engine] || (engine === 'auto' && rows.flux2_klein_inline) || {};
}

function _is2EngineReady(engine) {
  const s = _is2Status(engine);
  return !!(s && s.cached && s.family_installed !== false && !s.pro_locked);
}

function _is2PickReadyModel(preferList = ['ideogram46', 'flux3', 'qwen_edit', 'ming', 'flux2']) {
  const jobs = _is2Jobs();
  for (const pid of preferList) {
    const j = jobs.find(x => x.id === pid);
    if (!j) continue;
    const tk = j.tiers.standard ? 'standard' : Object.keys(j.tiers)[0];
    const t = tk ? j.tiers[tk] : null;
    if (t && _is2EngineReady(t.engine)) return { jobId: j.id, qualityKey: tk };
  }
  return null;
}

function _is2ProTier(tier) {
  const row = _is2Status(tier.engine);
  return !!(row.pro || row.pro_profile);
}

const IS2 = {
  inited: false,
  active: false,
  busy: false,
  tool: 'move',
  brushMode: 'brush',
  brushSize: 44,
  brushFeather: 20,
  compare: false,
  comparePct: 50,
  peekingBefore: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  spaceDown: false,
  jobId: 'ideogram46',
  qualityKey: 'standard',
  aspect: '16:9',
  aspectPick: '16:9',        // their own choice, for an empty stage: a picture brings its own shape
  count: 1,
  snapback: true,
  refTab: 'cast',
  refs: [],
  castItems: [],
  recentItems: [],
  palette: ['#18181c', '#4a2128', '#8c3b46', '#c97b63', '#2d3b4e', '#e3d5ca'],
  layers: [],
  selLayerId: null,
  selLayerIds: [],
  layerSeq: 1,
  layerUndo: [],
  layerRedo: [],
  draggingLayer: false,
  hasMask: false,
  maskCoveragePct: 0,
  maskHistory: [],
  maskRedo: [],
  segClickMode: 'add', // 'add' | 'sub' | 'new'
  segFromPreset: false,
  pins: [],
  pinSeq: 1,
  outpaint: { left: 0, top: 0, right: 0, bottom: 0 },
  projects: [],
  projFilter: 'all', // 'all' | 'starred' | 'layered'
  projSort: 'updated', // 'updated' | 'created' | 'name'
  projView: 'grid', // 'grid' | 'list'
  projQuery: '',
  projPageLimit: 24,
  tree: null,
  draftProjectName: '',
  savingProject: false,
  saveRevision: 0,
  saveTail: Promise.resolve(),
  saveError: '',
  libraryError: '',
  documentId: 0,
  switching: false,
  autoSaveTimer: 0,
  activeNodeId: null,
  _apart: null,
  beforeNodeId: null,
  takes: [],
  activeTakeIdx: 0,
  recallPending: null,
  stageW: 680,
  stageH: 382,
  natW: 1344,
  natH: 768,
  engineStatus: {},
  toolsStatus: null,
  availableLoras: [],
  activeLoras: [], // [{ path, name, scale }]
  segPoints: [],   // [{ x, y, positive }]
  progTimer: 0,
  modelTab: 'official', // 'official' | 'community'
  communityAck: false,
  communityFamily: 'all',
  communityResults: [],
  communityActive: null, // { repo_id, family, license }
};

const _is2$ = (id) => document.getElementById(id);
const _is2Esc = (s) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function _is2OriginalUrl(path) {
  if (path.startsWith('/image?')) {
    const query = new URLSearchParams(path.slice(7));
    query.delete('w');
    return '/image?' + query.toString();
  }
  return '/image?path=' + encodeURIComponent(path);
}

function _is2ImgUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('/image?')) return path;
  return '/image?path=' + encodeURIComponent(path) + '&w=2400';
}

function _is2ThumbUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('/image?')) return path;
  return '/image?path=' + encodeURIComponent(path) + '&w=320';
}

function _is2LoadImage(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('load_failed'));
    im.src = url;
  });
}

// Images Beta usage (5.2.18): one closed tool name per press, through the same feature_used event the
// Editor uses. Never the picture, the prompt, a path or a model name (docs/ANALYTICS.md).
function _is2Count(detail) {
  try { if (typeof _uiEvent === 'function') _uiEvent('feature_used', { feature: 'images_beta', detail }); } catch (_) {}
}

// `go`: {label, run} puts a button beside the words.
function _is2Toast(text, { busy = false, autoHideMs = 0, go = null } = {}) {
  const el = _is2$('is2StatusToast');
  const txt = _is2$('is2StatusText');
  const sp = _is2$('is2StatusSpin');
  if (!el || !txt) return;
  if (!text) { el.hidden = true; return; }
  IS2.said = { text, busy, at: Date.now() };
  txt.textContent = text;
  if (sp) sp.hidden = !busy;
  const btn = _is2$('is2StatusGo');
  if (btn) {
    btn.hidden = !go;
    btn.textContent = go ? go.label : '';
    btn.onclick = go ? () => { el.hidden = true; go.run(); } : null;
  }
  el.hidden = false;
  if (IS2._toastTimer) { clearTimeout(IS2._toastTimer); IS2._toastTimer = 0; }
  if (autoHideMs > 0) {
    IS2._toastTimer = setTimeout(() => { el.hidden = true; }, autoHideMs);
  }
}

function _is2ActiveJob() {
  const jobs = _is2Jobs();
  return jobs.find(j => j.id === IS2.jobId) || jobs[0];
}

function _is2ActiveTier() {
  const job = _is2ActiveJob();
  return job.tiers[IS2.qualityKey] || job.tiers.standard || Object.values(job.tiers)[0];
}

function _is2ActiveImagePath() {
  if (IS2.tree && IS2.activeNodeId) {
    const n = (IS2.tree.nodes || []).find(x => x.id === IS2.activeNodeId);
    if (n && n.path) return n.path;
  }
  const base = IS2.layers.find(l => l.type === 'img' && l.visible && l.path);
  return base ? base.path : '';
}

function is2SyncToForm() {
  const tier = _is2ActiveTier();
  const eng = _is2$('imgStudioEngine');
  if (eng && tier && tier.engine) {
    if (Array.from(eng.options).some(o => o.value === tier.engine) && eng.value !== tier.engine) {
      eng.value = tier.engine;
      try { eng.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
    }
  }
  const draftBox = _is2$('imgStudioIdeo46Draft');
  if (draftBox && IS2.jobId === 'ideogram46') draftBox.checked = !!tier.draft;
  const asp = _is2$('imgStudioAspect');
  if (asp && Array.from(asp.options).some(o => o.value === IS2.aspect)) asp.value = IS2.aspect;
  const nEl = _is2$('imgStudioN');
  if (nEl) nEl.value = String(IS2.count);
  const seedEl = _is2$('imgStudioSeed');
  const advSeed = _is2$('is2AdvSeed');
  if (seedEl && advSeed) seedEl.value = advSeed.value || '-1';
  const prEl = _is2$('imgStudioPrompt');
  const is2Pr = _is2$('is2PromptInput');
  if (prEl && is2Pr) prEl.value = is2Pr.value;
}

function is2SyncFromForm() {
  const eng = _is2$('imgStudioEngine');
  const cur = eng ? String(eng.value || '') : '';
  // Never let legacy form restore overwrite a ready Images Beta model with an unready engine
  if (cur && Object.keys(IS2.engineStatus || {}).length && !_is2EngineReady(cur) && _is2EngineReady(_is2ActiveTier().engine)) {
    is2SyncToForm();
    return;
  }
  for (const job of _is2Jobs()) {
    for (const [tk, tv] of Object.entries(job.tiers)) {
      if (tv.engine === cur && (!tv.draft || _is2$('imgStudioIdeo46Draft')?.checked)) {
        IS2.jobId = job.id;
        IS2.qualityKey = tk;
        break;
      }
    }
  }
  const asp = _is2$('imgStudioAspect');
  if (asp && IS2_ASPECTS.includes(asp.value) && !IS2.layers.some(l => l.isBase && l.path)) IS2.aspect = IS2.aspectPick = asp.value;
  const nEl = _is2$('imgStudioN');
  if (nEl) IS2.count = Math.max(1, Math.min(8, parseInt(nEl.value, 10) || 1));
  const seedEl = _is2$('imgStudioSeed');
  const advSeed = _is2$('is2AdvSeed');
  if (seedEl && advSeed) advSeed.value = seedEl.value || '-1';
  const magic = _is2$('imgStudioIdeo46MagicPrompt');
  const advMagic = _is2$('is2AdvMagic');
  if (magic && advMagic) _is2SetSwitch(advMagic, !!magic.checked);
  const mingT = _is2$('imgStudioMingTransparent');
  const advMingT = _is2$('is2AdvMingRgba');
  if (mingT && advMingT) _is2SetSwitch(advMingT, !!mingT.checked);
  const skin = _is2$('imgStudioH3Skin');
  const advSkin = _is2$('is2AdvH3Skin');
  if (skin && advSkin) _is2SetSwitch(advSkin, !!skin.checked);
}

function _is2SetSwitch(el, on) {
  if (!el) return;
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-pressed', on ? 'true' : 'false');
}

// The shape of ours a picture has, or is nearest to (image_polish.nearest_shape).
function _is2ShapeOf(w, h) {
  const off = (a) => { const [x, y] = a.split(':').map(Number); return Math.abs(Math.log(w / h * y / x)); };
  return w > 0 && h > 0 ? IS2_ASPECTS.reduce((best, a) => (off(a) < off(best) ? a : best)) : IS2.aspect;
}

function _is2FitRows() {
  IS2._fitRows = 0;
  const bar = _is2$('is2FinishBar'), stack = bar && bar.closest('.is2-bottom-stack');
  document.querySelectorAll('#is2ToolPill, #is2FinishBar:not([hidden])').forEach((row) => {
    const room = row.clientWidth;
    if (!room) return;
    const sig = `${room}|${[...row.querySelectorAll('button')].map(b => (b.offsetParent ? b.textContent : '')).join('|')}`;
    if (row._fitSig === sig) return;
    row._fitSig = sig;
    row.classList.remove('fit1', 'fit2', 'fit2b', 'fit3');
    const over = () => row.clientWidth && row.scrollWidth > row.clientWidth + 1;
    for (const step of ['fit1', 'fit2', 'fit2b', 'fit3']) { if (!over()) break; row.classList.add(step); }
  });
  // On a low window the buttons and the prompt share one line: the stage is what needs the height.
  if (stack) {
    const free = stack.clientWidth - bar.offsetWidth - 8, one = window.innerHeight < 800 && free > 236;
    if (one) stack.style.setProperty('--is2-free', `${free}px`);
    if (stack.classList.contains('is2-oneline') !== one) { stack.classList.toggle('is2-oneline', one); if (!IS2._fitOnce) { IS2._fitOnce = 1; requestAnimationFrame(() => { IS2._fitOnce = 0; is2FitStage(); }); } }
  }
}
function _is2FitRowsSoon() { if (!IS2._fitRows) IS2._fitRows = requestAnimationFrame(_is2FitRows); }

function is2FitStage() {
  _is2FitRowsSoon();
  const vp = _is2$('is2Viewport');
  const ab = _is2$('is2Artboard');
  if (!vp || !ab) return;
  const isExpandTool = IS2.tool === 'expand' && IS2.layers.length > 0;
  vp.classList.toggle('is2-expand-pad', isExpandTool);
  // Dynamically clear the floating bottom stack (Finishing Bar + Prompt Capsule) so the entire artboard stays unobstructed.
  const bstack = vp.parentElement && vp.parentElement.querySelector('.is2-bottom-stack');
  if (bstack) {
    let bh = Math.round(bstack.getBoundingClientRect().height || 0);
    const zone = vp.parentElement;
    zone.classList.toggle('is2-tight', zone.clientWidth < 760);
    if (IS2.layers.some(l => l.type === 'img' && !l.isBase)) bh = Math.max(bh, 190);
    if (bh > 40) vp.style.paddingBottom = `${bh + 24}px`;
  }
  const cs = getComputedStyle(vp);
  const availW = Math.max(240, vp.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0));
  const availH = Math.max(160, vp.clientHeight - parseFloat(cs.paddingTop || 0) - parseFloat(cs.paddingBottom || 0));
  const natW = IS2.natW || 1344;
  const natH = IS2.natH || 768;
  const isExpand = isExpandTool && (IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom);
  const totalW = isExpand ? (natW + IS2.outpaint.left + IS2.outpaint.right) : natW;
  const totalH = isExpand ? (natH + IS2.outpaint.top + IS2.outpaint.bottom) : natH;
  const fitAvailW = isExpandTool ? Math.max(180, availW - 44) : availW;
  const fitAvailH = isExpandTool ? Math.max(120, availH - 44) : availH;
  const scale = Math.min(fitAvailW / Math.max(1, totalW), fitAvailH / Math.max(1, totalH));
  const w = Math.floor(natW * scale);
  const h = Math.round(natH * scale);
  IS2.stageW = Math.max(160, w);
  IS2.stageH = Math.max(110, h);
  ab.style.width = IS2.stageW + 'px';
  ab.style.height = IS2.stageH + 'px';

  const sc = _is2$('is2StageCanvas');
  const mc = _is2$('is2MaskCanvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (sc) {
    sc.width = Math.round(IS2.stageW * dpr);
    sc.height = Math.round(IS2.stageH * dpr);
  }
  if (mc && (mc.width !== IS2.stageW || mc.height !== IS2.stageH)) {
    let snap = null;
    if (IS2.hasMask && mc.width > 0 && mc.height > 0) {
      snap = document.createElement('canvas');
      snap.width = mc.width; snap.height = mc.height;
      snap.getContext('2d').drawImage(mc, 0, 0);
    }
    mc.width = IS2.stageW;
    mc.height = IS2.stageH;
    if (snap) mc.getContext('2d').drawImage(snap, 0, 0, IS2.stageW, IS2.stageH);
  }
  const cmpImg = _is2$('is2CompareBeforeImg');
  if (cmpImg) cmpImg.style.width = IS2.stageW + 'px';
  is2RenderStage();
  is2RenderOutpaintBox();
}

function _is2EnsureAlphaCache(l) {
  if (!l || l.type !== 'img' || !l.img || !l.img.complete || !l.img.naturalWidth) return null;
  if (l._alphaCache && l._alphaCache.src === l.img.src) return l._alphaCache;
  try {
    const nw = l.img.naturalWidth;
    const nh = l.img.naturalHeight;
    const scale = Math.min(1, 256 / Math.max(nw, nh));
    const cw = Math.max(2, Math.round(nw * scale));
    const ch = Math.max(2, Math.round(nh * scale));
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(l.img, 0, 0, cw, ch);
    const data = ctx.getImageData(0, 0, cw, ch).data;
    // Two specks nobody can see, far below its feet, made a goose half as tall again.
    // What counts is what the Studio counts as well (alpha_box); a layer that is all haze is as large as its haze.
    const seen = [cw, ch, -1, -1], haze = [cw, ch, -1, -1];
    const grow = (b, x, y) => { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); };
    let hasTrans = false;
    for (let y = 0; y < ch; y++) {
      const rowOff = y * cw * 4;
      for (let x = 0; x < cw; x++) {
        const a = data[rowOff + x * 4 + 3];
        if (a < 245) hasTrans = true;
        if (a > 40) grow(seen, x, y); else if (a > 16) grow(haze, x, y);
      }
    }
    const [minX, minY, maxX, maxY] = seen[2] >= 0 ? seen : haze;
    const cbox = (maxX >= minX && maxY >= minY && hasTrans)
      ? {
          rx: minX / cw,
          ry: minY / ch,
          rw: Math.max(0.02, (maxX - minX + 1) / cw),
          rh: Math.max(0.02, (maxY - minY + 1) / ch),
        }
      : { rx: 0, ry: 0, rw: 1, rh: 1 };
    // Somebody the photo cuts off at the waist or the chest has no feet to stand
    // on. Told from feet by the straight edge: a cut is as wide as the row above it.
    const row = (y) => { let n = 0; for (let x = minX; x <= maxX; x++) if (data[(y * cw + x) * 4 + 3] > 128) n++; return n / (maxX - minX + 1); };
    // Not from the last row alone: older cut-outs fade out over it, and somebody cut off at the hips had an end there.
    const low = hasTrans && maxY >= ch - 2 ? Math.max(row(ch - 1), row(ch - 2)) : 0;
    const cropped = low > 0.62 || (low > 0.25 && low > 0.85 * row(ch - 1 - Math.max(2, Math.round((maxY - minY) * 0.04))));
    // The same cut with an empty margin under it, the way other programs save one: a single wide piece that ends all at once.
    // Somebody in profile may stand like that too, so it takes their head as well.
    const flat = () => {
      const on = x => [0, 1].some(k => maxY > k && data[((maxY - k) * cw + x) * 4 + 3] > 128);
      let run = 0, best = 0;
      for (let x = minX; x <= maxX; x++) { run = on(x) ? run + 1 : 0; best = Math.max(best, run / (maxX - minX + 1)); }
      return best > 0.4 && best > 0.85 * row(maxY - Math.max(2, Math.round((maxY - minY) * 0.04)));
    };
    const side = (x) => { let n = 0; for (let y = minY; y <= maxY; y++) if (data[(y * cw + x) * 4 + 3] > 128) n++; return n > (maxY - minY + 1) * 0.22; };
    const cuts = { b: cropped, l: hasTrans && maxX >= 0 && side(0), r: hasTrans && maxX >= 0 && side(cw - 1) };
    l._alphaCache = { src: l.img.src, w: cw, h: ch, data, hasTrans, cbox, cropped, cuts, flat: hasTrans && maxY < ch - 2 && maxY - minY > 8 && flat() };
    return l._alphaCache;
  } catch (_) {
    return null;
  }
}

function _is2LayerVisualRect(l) {
  if (!l) return { x: 0, y: 0, w: 0, h: 0 };
  if (l.type === 'text') {
    const bw = l._fitW ? Math.min(l.w, l._fitW) : l.w;
    return { x: l.x, y: l.y, w: bw, h: l.h };
  }
  const ac = _is2EnsureAlphaCache(l);
  if (ac && ac.hasTrans && ac.cbox) {
    const cb = ac.cbox;
    const rx = l.flipX ? (1 - cb.rx - cb.rw) : cb.rx;
    return {
      x: l.x + rx * l.w,
      y: l.y + cb.ry * l.h,
      w: cb.rw * l.w,
      h: cb.rh * l.h,
    };
  }
  return { x: l.x, y: l.y, w: l.w, h: l.h };
}

function _is2LayerAdj(l) {
  const a = (l && l.adj) || {};
  return {
    exp: typeof a.exp === 'number' ? a.exp : 100,
    con: typeof a.con === 'number' ? a.con : 100,
    sat: typeof a.sat === 'number' ? a.sat : 100,
    warm: typeof a.warm === 'number' ? a.warm : 0,
  };
}

function _is2HitLayerPixel(l, fx, fy) {
  if (!l || !l.visible) return false;
  let tx = fx;
  let ty = fy;
  const rotDeg = Number(l.rot || 0);
  if (rotDeg && Math.abs(rotDeg) > 0.1 && l.type === 'img') {
    const cx = l.x + l.w / 2;
    const cy = l.y + l.h / 2;
    const sw = Math.max(1, IS2.stageW || 1);
    const sh = Math.max(1, IS2.stageH || 1);
    const dxPx = (fx - cx) * sw;
    const dyPx = (fy - cy) * sh;
    const rad = (-rotDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    tx = cx + (dxPx * c - dyPx * s) / sw;
    ty = cy + (dxPx * s + dyPx * c) / sh;
  }
  if (l.type === 'text') {
    const bw = l._fitW ? Math.min(l.w, l._fitW) : l.w;
    return tx >= l.x - 0.006 && tx <= l.x + bw + 0.006 && ty >= l.y - 0.006 && ty <= l.y + l.h + 0.006;
  }
  if (tx < l.x || tx > l.x + l.w || ty < l.y || ty > l.y + l.h) return false;
  const ac = _is2EnsureAlphaCache(l);
  if (!ac || !ac.hasTrans) return true;
  let ux = (tx - l.x) / Math.max(1e-5, l.w);
  const uy = (ty - l.y) / Math.max(1e-5, l.h);
  if (l.flipX) ux = 1 - ux;
  const px = Math.max(0, Math.min(ac.w - 1, Math.floor(ux * ac.w)));
  const py = Math.max(0, Math.min(ac.h - 1, Math.floor(uy * ac.h)));
  // Check pixel + small 2px halo so thin edges/feathers are easy to grab
  for (let dy = -2; dy <= 2; dy++) {
    const yy = py + dy;
    if (yy < 0 || yy >= ac.h) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const xx = px + dx;
      if (xx < 0 || xx >= ac.w) continue;
      if (ac.data[(yy * ac.w + xx) * 4 + 3] > 16) return true;
    }
  }
  return false;
}

// Which picture the marked spot is on: somebody in front (most of it lies on them), or the room behind everybody.
function _is2MarkedLayer() {
  const mc = _is2$('is2MaskCanvas'), base = IS2.layers.find(l => l.isBase && l.type === 'img' && l.path) || null;
  if (!mc || !IS2.hasMask) return base;
  const h = Math.max(2, Math.round(120 * mc.height / Math.max(1, mc.width))), c = document.createElement('canvas');
  c.width = 120; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(mc, 0, 0, 120, h);
  const d = g.getImageData(0, 0, 120, h).data, spots = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < 120; x++) if (d[(y * 120 + x) * 4 + 3] > 40) spots.push([(x + 0.5) / 120, (y + 0.5) / h]);
  if (!spots.length) return base;
  for (let i = IS2.layers.length - 1; i >= 0; i--) {
    const l = IS2.layers[i];
    if (l.isBase || l.type !== 'img' || !l.visible || !l.path || l.locked) continue;
    if (spots.filter(([x, y]) => _is2HitLayerPixel(l, x, y)).length > 0.6 * spots.length) return l;
  }
  return base;
}

// How much of somebody the mark covers, 0 to 1.
function _is2MarkedShare(l) {
  const mc = _is2$('is2MaskCanvas'), v = l && !l.isBase && IS2.hasMask && _is2LayerVisualRect(l);
  if (!mc || !v) return 0;
  const c = document.createElement('canvas');
  c.width = 48; c.height = 96;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(mc, v.x * mc.width, v.y * mc.height, v.w * mc.width, v.h * mc.height, 0, 0, 48, 96);
  const d = g.getImageData(0, 0, 48, 96).data;
  let all = 0, hit = 0;
  for (let y = 0; y < 96; y++) for (let x = 0; x < 48; x++) {
    if (!_is2HitLayerPixel(l, v.x + (x + 0.5) / 48 * v.w, v.y + (y + 0.5) / 96 * v.h)) continue;
    all += 1;
    if (d[(y * 48 + x) * 4 + 3] > 40) hit += 1;
  }
  return all ? hit / all : 0;
}

// The room behind everybody has changed: `path` is its picture now, `mask` says where.
// Get it ready first, then call the answer to put it on the stage.
async function _is2NewBack(base, path, mask) {
  const img = await _is2LoadImage(_is2ImgUrl(path));
  // The photo around somebody still shows what was there before. It lets the changed spot through.
  const box = await _is2MaskBox(mask), front = base.path, cut = new Map();
  const near = IS2.layers.filter(({ home: h }) => h && !h.left && h.room === front && box && h.x < box.x1 && h.x + h.w > box.x0 && h.y < box.y1 && h.y + h.h > box.y0);
  if (near.length) {
    try {
      const r = await fetch('/image/home/cut', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mask, homes: near.map(({ home: h }) => ({ path: h.path, x: h.x, y: h.y, w: h.w, h: h.h })) }) });
      const j = await r.json();
      for (let i = 0; i < near.length; i++) cut.set(near[i].home.path, { path: j.homes[i], img: await _is2LoadImage(_is2ImgUrl(j.homes[i])) });
    } catch (_) { near.forEach(({ home: h }) => cut.set(h.path, { left: true })); }
  }
  return ({ around = false } = {}) => {
    const was = base.path;
    base.path = path; base.img = img; base._alphaCache = null;
    const now = base.path;
    IS2.layers.forEach((l) => {
      const h = l.home;
      // `around`: only what is behind the people is new, the photo around them is as it was.
      if (h && h.room === was) l.home = { ...h, room: now, ...(around ? {} : cut.get(h.path)) };
    });
  };
}

async function _is2MaskBox(path) {
  try {
    const im = await _is2LoadImage(_is2ImgUrl(path)), h = Math.max(2, Math.round(160 * im.naturalHeight / im.naturalWidth)), c = document.createElement('canvas');
    c.width = 160; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, 160, h);
    const d = g.getImageData(0, 0, 160, h).data, b = { x0: 1, y0: 1, x1: 0, y1: 0 };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < 160; x++) {
        if (d[(y * 160 + x) * 4] < 40) continue;
        b.x0 = Math.min(b.x0, x / 160); b.x1 = Math.max(b.x1, (x + 1) / 160); b.y0 = Math.min(b.y0, y / h); b.y1 = Math.max(b.y1, (y + 1) / h);
      }
    }
    return b.x1 > b.x0 ? b : null;
  } catch (_) { return null; }
}

function _is2HitTestLayersAt(fx, fy, { includeBase = false, includeLocked = false } = {}) {
  const hits = [];
  for (let i = IS2.layers.length - 1; i >= 0; i--) {
    const l = IS2.layers[i];
    if (!l.visible) continue;
    if (!includeBase && l.isBase) continue;
    if (!includeLocked && l.locked) continue;
    if (_is2HitLayerPixel(l, fx, fy)) hits.push(l);
  }
  return hits;
}

function _is2SetSelectedLayers(ids, { keepTurnClosed = false } = {}) {
  const valid = new Set(IS2.layers.map(l => l.id));
  const clean = [];
  (ids || []).forEach(id => {
    if (id && valid.has(id) && !clean.includes(id)) clean.push(id);
  });
  IS2.selLayerIds = clean;
  IS2.selLayerId = clean.length ? clean[clean.length - 1] : null;
}

function _is2GetSelectedLayers() {
  const ids = (IS2.selLayerIds && IS2.selLayerIds.length)
    ? IS2.selLayerIds
    : (IS2.selLayerId ? [IS2.selLayerId] : []);
  const set = new Set(ids);
  return IS2.layers.filter(l => set.has(l.id));
}

function _is2CloneLayer(l) {
  const c = {
    ...l,
    adj: l.adj ? { ...l.adj } : undefined,
  };
  return c;
}

function _is2CloneLayerState() {
  return {
    layers: IS2.layers.map(_is2CloneLayer),
    selLayerId: IS2.selLayerId,
    selLayerIds: [...(IS2.selLayerIds || [])],
    size: [IS2.natW, IS2.natH],
  };
}

// A stage in words, to see whether two of them are the same: a press on a button that changed nothing is no step to take back.
function _is2StageWords(s = null) {
  return JSON.stringify([_is2SerializeLayers(s ? s.layers : null), s ? s.size : [IS2.natW, IS2.natH]]);
}

// Undo makes every layer anew. Whoever held on to one of them finds the same one again.
const _is2Now = l => (l && l.id && IS2.layers.find(q => q.id === l.id)) || l;

// Back to a remembered stage. Which panel is open is not part of the picture:
// it stays the way it is.
function _is2RestoreLayerState(was) {
  IS2.layers = was.layers;
  IS2.selLayerId = was.selLayerId;
  IS2.selLayerIds = was.selLayerIds;
  // An upscaled, expanded or new picture has a size of its own.
  if (was.size && (was.size[0] !== IS2.natW || was.size[1] !== IS2.natH)) { [IS2.natW, IS2.natH] = was.size; is2FitStage(); }
  is2SyncUI();
  is2RenderRefsPanel();
  is2RenderStage();
  _is2ScheduleAutoSave();
}

function _is2PushLayerUndo() {
  IS2.layerUndo.push(_is2CloneLayerState());
  if (IS2.layerUndo.length > 40) IS2.layerUndo.shift();
  IS2.layerRedo = [];
  _is2SyncUndo();
}

// ↶ ↷ in the bar above the stage: grey when there is nothing to take back.
function _is2SyncUndo() {
  const un = _is2$('is2UndoBtn'), re = _is2$('is2RedoBtn');
  if (un) un.disabled = !(IS2.layerUndo.length || (['brush', 'select'].includes(IS2.tool) && IS2.maskHistory.length));
  if (re) re.disabled = !(IS2.layerRedo.length || (['brush', 'select'].includes(IS2.tool) && IS2.maskRedo.length));
}

// One step back, or forward again: a point of the selection first, then the paint of a mask, then the stage.
function is2StepBack(again = false) {
  if (IS2.tool === 'select' && !again && IS2.segPoints.length) {
    IS2.segPoints.pop();
    if (IS2.segPoints.length && !IS2.segFromPreset) is2RunSegment('point', { applyAsCutout: false, points: IS2.segPoints });
    else if (IS2.maskHistory.length) { is2UndoMask(); is2RenderSegPts(); }
    else { is2ClearMask(); is2SyncUI(); }
    return true;
  }
  const done = ((IS2.tool === 'brush' || IS2.tool === 'select') && (again ? IS2.maskRedo.length : IS2.maskHistory.length))
    ? (again ? is2RedoMask() : is2UndoMask())
    : (again ? is2RedoLayer() : is2UndoLayer());
  _is2SyncUndo();
  return done;
}

function is2UndoLayer() {
  const now = _is2StageWords();
  while (IS2.layerUndo.length && _is2StageWords(IS2.layerUndo[IS2.layerUndo.length - 1]) === now) IS2.layerUndo.pop();
  _is2SyncUndo();
  return _is2UndoStep();
}

// Exactly the last step, also one that changed nothing. The agent marks a step before it tries something and takes that one back when it did not work,
// or when a view was only lent for a photograph. Looking further back it would take away what the person did before.
function _is2UndoStep() {
  if (!IS2.layerUndo.length) return false;
  IS2.layerRedo.push(_is2CloneLayerState());
  const prev = IS2.layerUndo.pop();
  _is2RestoreLayerState(prev);
  _is2Toast(T('is2.status.undone', 'Undone'), { autoHideMs: 1400 });
  return true;
}

// The agent's own way back.
const _is2GiveBack = () => _is2UndoStep();

function is2RedoLayer() {
  if (!IS2.layerRedo.length) return false;
  IS2.layerUndo.push(_is2CloneLayerState());
  const next = IS2.layerRedo.pop();
  _is2RestoreLayerState(next);
  _is2Toast(T('is2.status.redone', 'Redone'), { autoHideMs: 1400 });
  return true;
}

// The stage a picture is drawn of: the live one, or the one a save began with.
function _is2Stage() { return { layers: IS2.layers || [] }; }

function _is2Room(layers = IS2.layers) { return layers.find(b => b.isBase && b.type === 'img' && b.visible && b.img && b.img.naturalWidth) || null; }

// Whoever was cut out of this very photo and still stands where they stood in it
// has the photo around them as it was: the last hair, and the cup next to the
// hand. What was painted behind them only shows once they have left.
function _is2AtHome(l, base) {
  const h = l.home;
  return !!(h && base && !h.left && h.room === base.path && h.of === l.path && l.visible && !l.rot && !l.flipX && !l.flipY
    && Math.abs(l.x - h.at[0]) + Math.abs(l.y - h.at[1]) + Math.abs(l.w - h.at[2]) + Math.abs(l.h - h.at[3]) < 4e-4);
}

function _is2BasePicture(base, layers) {
  const at = layers.filter(l => !l.isBase && l.home && _is2AtHome(l, base) && l.home.img);
  if (!at.length || !base.img || !base.img.naturalWidth) return base.img;
  const key = `${base.path}|${at.map(l => l.home.path).join('|')}`;
  if (!base._homes || base._homes.key !== key) {
    const c = document.createElement('canvas'), g = c.getContext('2d');
    c.width = base.img.naturalWidth; c.height = base.img.naturalHeight;
    g.drawImage(base.img, 0, 0);
    at.forEach(({ home: h }) => g.drawImage(h.img, h.x * c.width, h.y * c.height, h.w * c.width, h.h * c.height));
    base._homes = { key, c };
  }
  return base._homes.c;
}

// `home` as the server gives it, with the picture itself.
async function _is2LoadHome(home, of, at, room, left = false) {
  if (!home || !home.path) return {};
  try {
    const img = await _is2LoadImage(_is2ImgUrl(home.path));
    return { home: { path: home.path, x: home.x, y: home.y, w: home.w, h: home.h, of, at, room, left, img } };
  } catch (_) { return {}; }
}

// Exposure, contrast and colour of a layer, as the canvas filter says it, and warmth, which it has no word for.
const _is2ToneFilter = adj => (adj.exp !== 100 || adj.con !== 100 || adj.sat !== 100 ? `brightness(${adj.exp}%) contrast(${adj.con}%) saturate(${adj.sat}%)` : 'none');
function _is2Toned(pic, adj, w, h, sc = document.createElement('canvas')) {
  const sw = Math.max(2, Math.round(w)), sh = Math.max(2, Math.round(h));
  if (sc.width !== sw || sc.height !== sh) { sc.width = sw; sc.height = sh; }
  const sctx = sc.getContext('2d');
  sctx.clearRect(0, 0, sw, sh);
  sctx.save();
  sctx.filter = _is2ToneFilter(adj);
  sctx.drawImage(pic, 0, 0, sw, sh);
  sctx.filter = 'none';
  if (Math.abs(adj.warm) >= 1) {
    sctx.globalCompositeOperation = 'source-atop';
    const amt = Math.min(0.32, Math.abs(adj.warm) / 160);
    sctx.fillStyle = adj.warm > 0 ? `rgba(255, 166, 86, ${amt.toFixed(3)})` : `rgba(88, 174, 255, ${amt.toFixed(3)})`;
    sctx.fillRect(0, 0, sw, sh);
  }
  sctx.restore();
  return sc;
}

function _is2DrawLayers(ctx, W, H, layers, exporting = false, { stage = _is2Stage() } = {}) {
  if (!exporting) ctx.clearRect(0, 0, W, H);
  // A picture is drawn one layer at a time: who is at home in it is asked of the whole stage.
  const all = stage.layers;
  (layers || IS2.layers).forEach(l => {
    if (!l.visible) return;
    ctx.save();
    ctx.globalAlpha = typeof l.opacity === 'number' ? Math.max(0.05, Math.min(1, l.opacity)) : 1;
    ctx.globalCompositeOperation = l.blend || 'source-over';
    if (l.type === 'img' && l.img && l.img.complete && l.img.naturalWidth) {
      try {
        const adj = _is2LayerAdj(l);
        const hasFilter = adj.exp !== 100 || adj.con !== 100 || adj.sat !== 100;
        const hasWarm = Math.abs(adj.warm) >= 1;
        const dw = Math.max(1, l.w * W);
        const dh = Math.max(1, l.h * H);
        const cx = (l.x + l.w / 2) * W;
        const cy = (l.y + l.h / 2) * H;
        const rotRad = (Number(l.rot || 0) * Math.PI) / 180;
        let srcDrawable = l.isBase ? _is2BasePicture(l, all) : l.img;
        if (hasWarm) srcDrawable = _is2Toned(srcDrawable, adj, Math.min(exporting ? W : 2048, dw), Math.min(exporting ? H : 2048, dh), IS2._warmScratch ||= document.createElement('canvas'));
        else if (hasFilter) ctx.filter = _is2ToneFilter(adj);
        ctx.translate(cx, cy);
        if (rotRad) ctx.rotate(rotRad);
        if (l.flipX || l.flipY) ctx.scale(l.flipX ? -1 : 1, l.flipY ? -1 : 1);
        ctx.drawImage(srcDrawable, -dw / 2, -dh / 2, dw, dh);
      } catch (error) { if (exporting) throw error; }
    } else if (l.type === 'text') {
      const px = Math.max(10, (l.size || 0.08) * H);
      const fontMap = {
        sans: `700 ${px}px "Archivo", -apple-system, BlinkMacSystemFont, sans-serif`,
        serif: `700 ${px}px "Iowan Old Style", Georgia, "Times New Roman", serif`,
        mono: `700 ${px}px ui-monospace, "SF Mono", Menlo, monospace`,
        display: `900 ${px}px "Arial Black", "Archivo", Impact, sans-serif`,
      };
      ctx.font = fontMap[l.font || 'sans'] || fontMap.sans;
      ctx.fillStyle = l.color || '#F4F4F5';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = Math.max(4, px * 0.35);
      ctx.shadowOffsetY = 2;
      const words = String(l.text || '').split(/\s+/).filter(Boolean);
      const maxW = Math.max(24, (l.w || 0.5) * W);
      const lines = [];
      let cur = '';
      words.forEach(w => {
        const t = cur ? cur + ' ' + w : w;
        if (cur && ctx.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t;
      });
      if (cur || !lines.length) lines.push(cur);
      let measuredMax = 0;
      lines.forEach(ln => { measuredMax = Math.max(measuredMax, ctx.measureText(ln).width); });
      l._fitW = Math.max(0.08, Math.min(0.96, (measuredMax + px * 0.35) / Math.max(1, W)));
      l.h = Math.max(0.06, (lines.length * px * 1.18) / Math.max(1, H));
      const tRotRad = (Number(l.rot || 0) * Math.PI) / 180;
      if (tRotRad) {
        const tcx = (l.x + l._fitW / 2) * W;
        const tcy = (l.y + l.h / 2) * H;
        ctx.translate(tcx, tcy);
        ctx.rotate(tRotRad);
        lines.forEach((ln, i) => ctx.fillText(ln, -l._fitW * W / 2, -l.h * H / 2 + i * px * 1.18));
      } else {
        lines.forEach((ln, i) => ctx.fillText(ln, l.x * W, (l.y * H) + i * px * 1.18));
      }
    }
    ctx.restore();
  });
}

function is2RenderStage() {
  const sc = _is2$('is2StageCanvas');
  if (!sc) return;
  _is2PaintStage(sc);
  is2RenderSelection();
}

function _is2PaintStage(sc) {
  const ctx = sc.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  _is2DrawLayers(ctx, IS2.stageW, IS2.stageH, IS2.layers);
}

// Is this one in the picture, with more than an edge of a sleeve?
function _is2Shows(l) {
  const r = _is2LayerVisualRect(l), part = (at, len) => Math.min(1, at + len) - Math.max(0, at);
  return part(r.x, r.w) > Math.min(0.12, 0.3 * r.w) && part(r.y, r.h) > 0;
}

// Where the picture lies on the screen.
function _is2StageRect() {
  const r = _is2$('is2StageCanvas').getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

// The page went out of sight in the middle of a move: the frame it waits for would come when somebody is back.
function _is2OutOfSight() {
  if (!document.hidden || !IS2._live) return;
  window.cancelAnimationFrame(IS2._live);
  IS2._live = 0;
}

// `change` sets the new places, and the picture is drawn with them.
function _is2Glide(change) { change(); is2RenderStage(); }

// While directing, the picture comes first: outline and sight line step back once
// the pointer has left the stage, and are there again the moment it returns.
function _is2WakeOutline(ms = 1500) {
  const ab = _is2$('is2Artboard');
  if (!ab) return;
  ab.classList.remove('is2-quiet');
  clearTimeout(IS2._quietTimer);
  if (ab.matches(':hover')) return;
  IS2._quietTimer = setTimeout(() => {
    if (IS2.draggingLayer || ab.matches(':hover')) return;
    ab.classList.add('is2-quiet');
  }, ms);
}

function _is2WireOutline() {
  const ab = _is2$('is2Artboard');
  if (!ab) return;
  ab.addEventListener('pointerenter', () => _is2WakeOutline());
  ab.addEventListener('pointerleave', () => _is2WakeOutline(500));
}

// Picked or moved by hand (or by the arrow keys): show where it is.
function _is2OutlineMoved(id, r) {
  const sig = r ? `${id}|${[r.x, r.y, r.w, r.h].map(n => n.toFixed(4)).join('|')}` : '';
  if (sig === IS2._outlineSig) return;
  IS2._outlineSig = sig;
  if (r) _is2WakeOutline();
}

function is2RenderSelection() {
  const box = _is2$('is2SelBox');
  const tag = _is2$('is2SelTag');
  const qbar = _is2$('is2LayerQuickBar');
  const layerInsp = _is2$('is2LayerInspector');
  const insp = _is2$('is2TextInspector');
  const selList = _is2GetSelectedLayers().filter(l => l.visible);
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.visible) || selList[0] || null;
  const movableSel = selList.filter(l => !l.isBase);

  let union = null;
  if (movableSel.length && IS2.tool === 'move' && !IS2.compare) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    movableSel.forEach(l => {
      const rc = _is2LayerVisualRect(l);
      minX = Math.min(minX, rc.x);
      minY = Math.min(minY, rc.y);
      maxX = Math.max(maxX, rc.x + rc.w);
      maxY = Math.max(maxY, rc.y + rc.h);
    });
    if (isFinite(minX)) {
      union = { x: minX, y: minY, w: Math.max(0.02, maxX - minX), h: Math.max(0.02, maxY - minY) };
    }
  }

  _is2OutlineMoved(sel?.id || '', union);
  if (box) {
    if (!union) {
      box.hidden = true;
    } else {
      box.hidden = false;
      box.style.left = (union.x * 100) + '%';
      box.style.top = (union.y * 100) + '%';
      box.style.width = (union.w * 100) + '%';
      box.style.height = (union.h * 100) + '%';
      const showHandles = movableSel.length === 1 && !movableSel[0].locked;
      const single = movableSel.length === 1 ? movableSel[0] : null;
      const singleRot = single ? (Number(single.rot || 0) || 0) : 0;
      box.style.transform = singleRot ? `rotate(${singleRot}deg)` : '';
      // A figure larger than the frame: its outline ends just outside the stage
      // instead of running on through the controls below.
      const spill = (a) => `${a > 9 ? Math.round(a - 9) : -64}px`;
      const SW = IS2.stageW || 1, SH = IS2.stageH || 1, seen = union;
      box.style.clipPath = singleRot ? '' : `inset(${spill(-seen.y * SH)} ${spill((seen.x + seen.w - 1) * SW)} ${spill((seen.y + seen.h - 1) * SH)} ${spill(-seen.x * SW)})`;
      box.querySelectorAll('[data-is2-handle]').forEach(h => { h.hidden = !showHandles; });
      const rotStem = _is2$('is2RotStem');
      if (rotStem) rotStem.hidden = !showHandles;
      if (tag) {
        let says = T('is2.sel.multi_tag', '{n} layers selected', { n: movableSel.length });
        if (single) {
          // What is written stands there already: its name covered the first letters while they were typed.
          says = `${single.locked ? `[${T('is2.layers.locked_prefix', 'Locked')}] ` : ''}${single.type === 'text' ? '' : single.name}`.trim();
        }
        if (tag.textContent !== says || !IS2._tagWide) {
          tag.textContent = says;
          IS2._tagWide = tag.offsetWidth;
        }
        tag.classList.toggle('is-mid', showHandles && IS2._tagWide > seen.w * SW / 2 - 8);
      }
    }
  }

  // Floating Contextual Layer Quick-Bar (shown automatically on Left-Click of any movable layer)
  if (qbar) {
    if (!union || IS2.draggingLayer || IS2.busy) {
      qbar.hidden = true;
      if (tag) tag.classList.remove('is-inside');                      // the bar above them is gone: their name goes back over their head
    } else {
      qbar.hidden = false;
      const seen = union;
      const cxPct = Math.max(30, Math.min(70, (seen.x + seen.w / 2) * 100));
      const putBelow = (seen.y + seen.h) <= 0.80;
      const putAbove = !putBelow && seen.y >= 0.22;
      qbar.style.left = cxPct + '%';
      if (putBelow) {
        qbar.style.top = `calc(${((seen.y + seen.h) * 100).toFixed(2)}% + 12px)`;
      } else if (putAbove) {
        // Sit cleanly above the on-canvas Spin Handle (-42px..-18px) so nothing overlaps
        qbar.style.top = `calc(${(seen.y * 100).toFixed(2)}% - 78px)`;
      } else {
        // Full-height layer: anchor calmly inside the top of the artboard away from handles & bottom bar
        qbar.style.top = '10px';
      }
      // Whatever its width in this language, the bar stays inside the canvas.
      const zone = (_is2$('is2CanvasZone') || document.body).getBoundingClientRect();
      const bar = qbar.getBoundingClientRect();
      const over = Math.min(0, zone.right - 10 - bar.right) + Math.max(0, zone.left + 10 - bar.left);
      if (Math.abs(over) > 0.5) qbar.style.left = `calc(${cxPct}% + ${over.toFixed(1)}px)`;
      if (tag) tag.classList.toggle('is-inside', putAbove);
      const cutBtn = _is2$('is2QbCutoutBtn');
      const flipBtn = _is2$('is2QbFlipBtn');
      const one = movableSel.length === 1 ? movableSel[0] : null;
      const oneHasTrans = !!(one && one.type === 'img' && _is2EnsureAlphaCache(one)?.hasTrans);
      // Locked: the bar says so, and there is one thing to press.
      qbar.classList.toggle('is-locked', !!(one && one.locked));
      if (cutBtn) {
        if (one && one.type === 'text') {
          cutBtn.textContent = T('is2.qbar.edit_text', 'Edit Text');
          cutBtn.hidden = false;
        } else if (one && one.type === 'img' && !oneHasTrans) {
          cutBtn.textContent = T('is2.qbar.cutout_js', 'Remove BG');
          cutBtn.hidden = false;
        } else {
          cutBtn.hidden = true;
        }
      }
      if (flipBtn) flipBtn.hidden = !(one && one.type === 'img');
    }
  }
  if (layerInsp) {
    layerInsp.hidden = !sel;
    if (sel) {
      const opPct = Math.round((typeof sel.opacity === 'number' ? sel.opacity : 1) * 100);
      const opRng = _is2$('is2LayerOpacity');
      const opVal = _is2$('is2LayerOpacityVal');
      if (opRng) opRng.value = String(opPct);
      if (opVal) opVal.textContent = opPct + '%';
      const blSel = _is2$('is2LayerBlend');
      if (blSel) blSel.value = sel.blend || 'source-over';
      const remBgRow = _is2$('is2LayerRemBgRow');
      if (remBgRow) {
        const isOpaqueImg = !!(sel.type === 'img' && sel.path && !_is2EnsureAlphaCache(sel)?.hasTrans);
        remBgRow.hidden = !isOpaqueImg;
      }
      const adjRow = _is2$('is2LayerAdjToggleRow');
      const adjDrawer = _is2$('is2LayerAdjDrawer');
      const isImgLayer = sel.type === 'img';
      if (adjRow) adjRow.hidden = !isImgLayer;
      if (adjDrawer && !isImgLayer) adjDrawer.hidden = true;
      if (isImgLayer) {
        const rot = Math.round(Number(sel.rot || 0));
        const adj = _is2LayerAdj(sel);
        const setSlider = (id, valId, val, fmt) => {
          const inp = _is2$(id);
          const lbl = _is2$(valId);
          if (inp && document.activeElement !== inp) inp.value = String(val);
          if (lbl) lbl.textContent = fmt(val);
        };
        const fmtSigned = (v) => (v > 0 ? `+${v}` : String(v));
        setSlider('is2AdjRot', 'is2AdjRotVal', rot, v => `${v}°`);
        setSlider('is2AdjExp', 'is2AdjExpVal', adj.exp, v => fmtSigned(v - 100));
        setSlider('is2AdjCon', 'is2AdjConVal', adj.con, v => fmtSigned(v - 100));
        setSlider('is2AdjSat', 'is2AdjSatVal', adj.sat, v => fmtSigned(v - 100));
        setSlider('is2AdjWarm', 'is2AdjWarmVal', adj.warm, v => fmtSigned(v));
        const matchBtn = _is2$('is2AdjMatchBtn');
        if (matchBtn) {
          const hasBg = IS2.layers.some(x => x.isBase && x.type === 'img' && x.img);
          matchBtn.disabled = !!sel.isBase || !hasBg;
        }
      }
      const hdRow = _is2$('is2HdCleanBgRow');
      if (hdRow) {
        const back = _is2BackBase();
        hdRow.hidden = !back || !(sel && sel.isBase);
        const go = _is2$('is2HdCleanBgBtn');
        go.disabled = !!IS2.busy;
        go.textContent = back && back.behind.drawn ? T('is2.back.again2', 'Draw the empty place again') : T('is2.layers.hd_bg_js', 'Draw what is behind');
      }
    }
  }
  if (insp) {
    const isText = !!(sel && sel.type === 'text');
    insp.hidden = !isText;
    if (isText) {
      const inp = _is2$('is2TextLayerInput');
      if (inp && document.activeElement !== inp) inp.value = sel.text || '';
      const rng = _is2$('is2TextSizeRange');
      if (rng) rng.value = String(Math.round((sel.size || 0.08) * 380));
      const fSel = _is2$('is2TextFont');
      if (fSel) fSel.value = sel.font || 'sans';
      const cPick = _is2$('is2TextCustomColor');
      if (cPick && /^#[0-9a-f]{6}$/i.test(sel.color || '')) cPick.value = sel.color;
      const sw = _is2$('is2TextSwatches');
      if (sw) {
        sw.innerHTML = IS2_TEXT_COLORS.map(c =>
          `<button type="button" class="is2-tiny-sw ${c.toUpperCase() === String(sel.color || '').toUpperCase() ? 'on' : ''}" style="background:${c}" data-is2-tcol="${c}"></button>`
        ).join('');
        sw.querySelectorAll('[data-is2-tcol]').forEach(b => {
          b.addEventListener('click', () => { sel.color = b.dataset.is2Tcol; is2RenderStage(); });
        });
      }
    }
  }
}

function _is2ExtractPalette(im) {
  try {
    const c = document.createElement('canvas');
    c.width = 24; c.height = 16;
    const ctx = c.getContext('2d');
    ctx.drawImage(im, 0, 0, 24, 16);
    const data = ctx.getImageData(0, 0, 24, 16).data;
    const samples = [];
    for (let i = 0; i < data.length; i += 44) {
      const hex = '#' + [data[i], data[i + 1], data[i + 2]].map(v => v.toString(16).padStart(2, '0')).join('');
      if (!samples.includes(hex)) samples.push(hex);
      if (samples.length >= 6) break;
    }
    if (samples.length >= 4) IS2.palette = samples;
  } catch (_) {}
}

async function is2LoadBaseImage(path, name, { recordTree = false, op = 'open', label = '', rgba = false, natW = 0, natH = 0, resetTree = false } = {}) {
  if (!path) return null;
  const documentId = IS2.documentId;
  const im = await _is2LoadImage(natW && natH ? _is2ImgUrl(path) : _is2OriginalUrl(path));
  if (documentId !== IS2.documentId || (resetTree && !(await _is2CanLeave()))) return null;
  const named = _is2TypedName();
  if (resetTree) { _is2ResetDocument(); IS2.draftProjectName = named; }
  IS2.natW = natW || im.naturalWidth || 1344;
  IS2.natH = natH || im.naturalHeight || 768;
  IS2.aspect = _is2ShapeOf(IS2.natW, IS2.natH);      // what is drawn next keeps the shape, unless they pick another: an upright photo came back as 16:9
  _is2ExtractPalette(im);

  const nonBase = resetTree ? [] : IS2.layers.filter(l => !l.isBase);
  // A picture of another shape comes behind them: they keep their own, their feet and their height.
  const old = IS2.layers.find(l => l.isBase && l.type === 'img' && l.ar > 0), bend = old ? old.ar / (IS2.natW / Math.max(1, IS2.natH)) : 1;
  if (Math.abs(bend - 1) > 0.004) nonBase.filter(l => l.type === 'img').forEach((l) => { const mid = l.x + l.w / 2; l.w *= bend; l.x = mid - l.w / 2; });
  const baseLayer = {
    id: 'l_base_' + (IS2.layerSeq++),
    type: 'img',
    isBase: true,
    name: name || String(path).split('/').pop().replace(/^\d{8,}_/, ''),
    path,
    img: im,
    x: 0, y: 0, w: 1, h: 1,
    ar: IS2.natW / Math.max(1, IS2.natH),
    visible: true,
    rgba: !!rgba,
  };
  IS2.layers = [baseLayer, ...nonBase];
  _is2SetSelectedLayers([baseLayer.id]);
  IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };

  if (recordTree) {
    await _is2SaveLayeredSnapshot(label || T('is2.tree.original', 'Original'), { op });
  }

  is2SyncUI();
  is2FitStage();
  return baseLayer;
}

// "1798297378141_dlg_03-sheriff.png" reads as "dlg 03 sheriff" on the stage.
function _is2LayerName(raw) {
  const base = String(raw || '').split('/').pop().replace(/^\d{8,}_/, '');
  const m = base.match(/^(.+)\.(png|jpe?g|webp|heic|avif|gif|bmp|tiff?)$/i);
  const words = m ? m[1].replace(/[_-]+/g, ' ').trim().slice(0, 64) : '';
  return words ? words[0].toUpperCase() + words.slice(1) : base;
}

// "Person 1" is on the stage already: whoever comes in now is Person 2, or the next number nobody has.
function _is2OwnName(name, me) {
  const has = new Set(IS2.layers.filter(l => l !== me).map(l => l.name)), m = String(name || '').match(/^(.*?)(?:\s+(\d{1,3}))?$/);
  if (!has.has(name) || !m || !m[1]) return name;
  let n = Number(m[2] || 1);
  do n += 1; while (has.has(`${m[1]} ${n}`));
  return `${m[1]} ${n}`;
}

// The people in this photo without the rest of it: { path, img }.
async function _is2CutOutPhoto(path) {
  const r = await fetch('/image/segment?what=subject', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, mode: 'subject', feather: 1.5, decontaminate: true }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok || !j.cutout_path) throw Object.assign(new Error(j.error || ('HTTP ' + r.status)), { nobody: j.code === 'nobody' });
  return { path: j.cutout_path, img: await _is2LoadImage(_is2ImgUrl(j.cutout_path)) };
}

// What stands under a picture's name in the list: its size, or that one can see through it.
function _is2PictureSize(l) {
  if (l.rgba && (_is2EnsureAlphaCache(l) || { hasTrans: true }).hasTrans) return T('is2.layers.rgba_sub', 'Transparent');
  return l.isBase || !l.img || !l.img.naturalWidth ? `${IS2.natW} × ${IS2.natH}` : `${l.img.naturalWidth} × ${l.img.naturalHeight}`;
}

async function is2AddPhotoLayer(path, name, { characterId = '', alone = !!characterId, spot = null } = {}) {
  if (!path) return null;
  if (!IS2.layers.length) return is2LoadBaseImage(path, name, { recordTree: true, op: 'open', label: T('is2.tree.original', 'Original') });
  let im = await _is2LoadImage(_is2ImgUrl(path));
  // A saved character comes into the picture without the wall of its photo.
  if (alone && !IS2.busy && _is2Room() && !(_is2EnsureAlphaCache({ type: 'img', img: im }) || {}).hasTrans) {
    IS2.busy = true;
    _is2Toast(T('is2.land.coming', 'Bringing in {name}…', { name: _is2LayerName(name || path) }), { busy: true });
    let nobody = false;
    try { ({ path, img: im } = await _is2CutOutPhoto(path)); } catch (e) { nobody = e.nobody; /* else with the photo around them */ }
    _is2Toast('');
    IS2.busy = false;
    if (nobody) { _is2Toast(T('is2.js.split_nobody', 'There is nobody to cut out in this picture.'), { autoHideMs: 5200 }); return null; }
  }
  while (IS2.lent) await new Promise(ok => setTimeout(ok, 200));         // the view is borrowed for a photograph: whoever came in then was gone when it was given back
  const ar = (im.naturalWidth || 1) / Math.max(1, im.naturalHeight || 1);
  const fr = IS2.stageW / Math.max(1, IS2.stageH);
  const w = Math.min(0.45, 0.45 * ar / fr);
  const h = w * fr / ar;
  const layer = {
    id: 'l_img_' + (IS2.layerSeq++),
    type: 'img',
    isBase: false,
    name: _is2LayerName(name || path),
    path,
    img: im,
    x: spot === null ? Math.max(0.04, 0.5 - w / 2) : Math.max(0, Math.min(1 - w, spot - w / 2)),
    y: Math.max(0.04, 0.5 - h / 2),
    w, h, ar,
    visible: true,
    rgba: /\.png$/i.test(String(path || '')),
    flipX: false,
    locked: false,
    ...(characterId ? { characterId } : {}),
  };
  layer.name = _is2OwnName(layer.name, layer);
  _is2PushLayerUndo();
  // Always insert newly dropped photos ABOVE all image/cutout layers (right below top text overlays)
  const firstTextIdx = IS2.layers.findIndex(l => l.type === 'text');
  if (firstTextIdx >= 0) IS2.layers.splice(firstTextIdx, 0, layer);
  else IS2.layers.push(layer);
  _is2SetSelectedLayers([layer.id]);
  IS2.tool = 'move';
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  return layer;
}

function is2AddTextLayer() {
  _is2Count('text');
  _is2PushLayerUndo();
  if (!IS2.layers.length) {
    IS2.layers.push({
      id: 'l_bg_' + (IS2.layerSeq++),
      type: 'text',
      name: T('is2.layers.new_headline', 'HEADLINE'),
      text: T('is2.layers.new_headline', 'HEADLINE'),
      x: 0.12, y: 0.36, w: 0.76, h: 0.14,
      size: 0.11, color: '#F4F4F5', visible: true,
    });
    _is2SetSelectedLayers([IS2.layers[0].id]);
    IS2.tool = 'move';
    is2SyncUI();
    is2FitStage();
    return;
  }
  // Low in the picture.
  IS2.tool = 'move';
  const layer = {
    id: 'l_txt_' + (IS2.layerSeq++),
    type: 'text',
    name: T('is2.layers.new_text', 'YOUR TITLE'),
    text: T('is2.layers.new_text', 'YOUR TITLE'),
    x: 0.08, y: 0.76, w: 0.62, h: 0.12,
    size: 0.085, color: '#F4F4F5', visible: true,
  };
  // The next one stands above the one before, not on top of it.
  while (layer.y > 0.1 && IS2.layers.some(l => l.type === 'text' && l.visible && Math.abs(l.y - layer.y) < 0.1 && l.x < 0.7)) layer.y = Number((layer.y - 0.12).toFixed(2));
  IS2.layers.push(layer);
  _is2SetSelectedLayers([layer.id]);
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  setTimeout(() => { const inp = _is2$('is2TextLayerInput'); if (inp) { inp.focus(); inp.select(); } }, 20);
}

function is2DeleteSelectedLayers() {
  const sel = _is2GetSelectedLayers().filter(l => !l.isBase);
  if (!sel.length) {
    if (IS2.hasMask) {
      IS2.segPoints = [];
      is2ClearMask();
      _is2Toast(T('is2.status.mask_cleared', 'Selection cleared'), { autoHideMs: 1400 });
      is2SyncUI();
      return true;
    }
    if (IS2.pins.length) {
      IS2.pins.pop();
      is2RenderPins();
      is2SyncPromptContext();
      _is2Toast(T('is2.status.pin_removed', 'Pin removed'), { autoHideMs: 1400 });
      return true;
    }
    if (IS2.layers.length === 1) {
      _is2Toast(T('is2.status.base_protected', 'Background layer is locked — use + New Project or replace it'), { autoHideMs: 2400 });
    }
    return false;
  }
  _is2PushLayerUndo();
  const step = IS2.layerUndo[IS2.layerUndo.length - 1], were = sel.map(l => ({ l, z: IS2.layers.indexOf(l) })), doc = IS2.documentId;
  const back = () => {
    if (IS2.documentId !== doc) return;
    if (IS2.layerUndo[IS2.layerUndo.length - 1] === step) { is2UndoLayer(); return; }
    // Something else was done since: that stays, and they stand where they stood.
    _is2PushLayerUndo();
    were.forEach(({ l, z }) => { if (!IS2.layers.some(q => q.id === l.id)) IS2.layers.splice(Math.min(z, IS2.layers.length), 0, l); });
    _is2SetSelectedLayers(were.map(({ l }) => l.id));
    is2SyncUI();
    is2RenderStage();
    _is2ScheduleAutoSave();
  };
  const delSet = new Set(sel.map(l => l.id));
  IS2.layers = IS2.layers.filter(l => !delSet.has(l.id));
  _is2SetSelectedLayers([]);                                              // a second ⌫ deletes nobody else
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  _is2Toast(
    sel.length > 1
      ? T('is2.status.gone_n', '{n} layers deleted', { n: sel.length })
      : T('is2.status.gone', '{name} is deleted', { name: _is2LayerName(sel[0].name) || T('is2.js.layer_fallback', 'Layer') }),
    { autoHideMs: 7000, go: { label: T('is2.cast.undo', 'Undo'), run: back } }
  );
  return true;
}

function is2DuplicateSelectedLayers() {
  const sel = _is2GetSelectedLayers();
  if (!sel.length) return false;
  _is2PushLayerUndo();
  const newIds = [];
  sel.forEach(s => {
    const clone = {
      ...s,
      adj: s.adj ? { ...s.adj } : undefined,
      _spinBusy: false, _wholeBusy: false, _swapping: false, _coming: false,
      turnRingOpen: false,
      id: 'L' + (IS2.layerSeq++),
      isBase: false,
      locked: false,
      name: _is2OwnName(s.name || T('is2.js.layer_fallback', 'Layer')),
      ...({ x: Math.min(0.84, (s.x || 0) + 0.03), y: Math.min(0.84, (s.y || 0) + 0.03) }),
    };
    const idx = IS2.layers.findIndex(x => x.id === s.id);
    IS2.layers.splice(idx >= 0 ? idx + 1 : IS2.layers.length, 0, clone);
    newIds.push(clone.id);
  });
  _is2SetSelectedLayers(newIds);
  IS2.tool = 'move';
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

function is2MoveSelectedLayerOrder(dir) {
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && !l.isBase);
  if (!sel) return false;
  const idx = IS2.layers.indexOf(sel);
  const minIdx = (IS2.layers[0] && IS2.layers[0].isBase) ? 1 : 0;
  const maxIdx = IS2.layers.length - 1;
  let target = idx;
  if (dir === 'up') target = Math.min(maxIdx, idx + 1);
  else if (dir === 'down') target = Math.max(minIdx, idx - 1);
  else if (dir === 'front') target = maxIdx;
  else if (dir === 'back') target = minIdx;
  if (target === idx) return false;
  _is2PushLayerUndo();
  IS2.layers.splice(idx, 1);
  IS2.layers.splice(target, 0, sel);
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

function is2FlipSelectedLayer() {
  const sel = _is2GetSelectedLayers().filter(l => !l.isBase && l.type === 'img');
  if (!sel.length) return false;
  _is2PushLayerUndo();
  sel.forEach(l => { l.flipX = !l.flipX; });
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

function is2ToggleSelectedLayerVis() {
  const sel = _is2GetSelectedLayers();
  if (!sel.length) return false;
  _is2PushLayerUndo();
  const nextVis = !sel[0].visible;
  sel.forEach(l => { l.visible = nextVis; });
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  if (!nextVis) {
    const ids = sel.map(l => l.id);
    _is2Toast(sel.length === 1 ? T('is2.hide.said', '{name} is hidden', { name: _is2LayerName(sel[0].name) }) : T('is2.hide.said_n', '{n} are hidden', { n: sel.length }), { autoHideMs: 7000, go: { label: T('is2.hide.show', 'Show'), run: () => {
      _is2PushLayerUndo();
      IS2.layers.forEach(l => { if (ids.includes(l.id)) l.visible = true; });
      _is2SetSelectedLayers(ids); is2SyncUI(); is2RenderStage(); _is2ScheduleAutoSave();
    } } });
  }
  return true;
}

function is2ToggleSelectedLayerLock() {
  const sel = _is2GetSelectedLayers().filter(l => !l.isBase);
  if (!sel.length) return false;
  _is2PushLayerUndo();
  const nextLock = !sel[0].locked;
  sel.forEach(l => { l.locked = nextLock; });
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

function is2FitSelectedLayer() {
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && !l.isBase && l.type === 'img');
  if (!sel) return false;
  _is2PushLayerUndo();
  const ar = sel.ar || ((sel.img && sel.img.naturalWidth) ? (sel.img.naturalWidth / Math.max(1, sel.img.naturalHeight)) : 1);
  const fr = IS2.stageW / Math.max(1, IS2.stageH);
  let w = 0.85, h = w * fr / ar;
  if (h > 0.85) { h = 0.85; w = h * ar / fr; }
  sel.w = w; sel.h = h;
  sel.x = (1 - w) / 2;
  sel.y = (1 - h) / 2;
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

// Some of it always stays on the stage, however large it is.
function _is2InSight(was, to, size) { return Math.max(Math.min(was, 0.05 - size), Math.min(Math.max(was, 0.95), to)); }

function is2NudgeSelectedLayers(dxPx, dyPx) {
  const sel = _is2GetSelectedLayers().filter(l => !l.isBase && !l.locked);
  if (!sel.length) return false;
  const dx = dxPx / Math.max(1, IS2.stageW);
  const dy = dyPx / Math.max(1, IS2.stageH);
  if (!IS2._nudgeUndoArmed) {
    _is2PushLayerUndo();
    IS2._nudgeUndoArmed = true;
    clearTimeout(IS2._nudgeUndoTimer);
    IS2._nudgeUndoTimer = setTimeout(() => { IS2._nudgeUndoArmed = false; }, 600);
  }
  sel.forEach(l => {
    l.x = _is2InSight(l.x, l.x + dx, l.w);
    l.y = _is2InSight(l.y, l.y + dy, l.h);
  });
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

async function is2CutOutSelectedLayerSubject(layer) {
  let target = layer || IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img');
  if (!target || target.type !== 'img' || !target.path) {
    return is2SplitLayers();
  }
  if (IS2.busy) return;
  // Somebody already cut out has nothing behind them to remove. Doing it again would make another picture of them, and what was made of them belongs to this one.
  const clear = !target.isBase && _is2EnsureAlphaCache(target);
  if (clear && clear.hasTrans && (clear.data[3] < 16 && clear.data[clear.w * 4 - 1] < 16)) {
    _is2Toast(T('is2.status.already_cut', '"{name}" is already cut out.', { name: target.name }), { autoHideMs: 2600 });
    return;
  }
  IS2.busy = true;
  _is2Toast(T('is2.status.cutting_layer', 'Removing background on "{name}"…', { name: target.name }), { busy: true });
  try {
    const cut = await _is2CutOutPhoto(target.path);
    // An undo in the meantime put a copy in its place, or took it away.
    target = IS2.layers.find(l => l.id === target.id);
    if (!target) { _is2Toast(''); return; }
    _is2PushLayerUndo();
    target.path = cut.path;
    target.img = cut.img;
    target.rgba = true;
    target._alphaCache = null;
    is2ClearMask();
    IS2.maskHistory = [];
    IS2.maskRedo = [];
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    IS2.tool = 'move';
    is2SyncUI();
    is2RenderStage();
    _is2ScheduleAutoSave();
    _is2Toast(T('is2.status.layer_cutout_done', 'Background removed on "{name}" — drag freely · ⌘Z to undo', { name: target.name }), { autoHideMs: 2800 });
    return target;
  } catch (e) {
    _is2Toast(T('is2.err.rembg', 'Remove background failed: {msg}', { msg: e.message }), { autoHideMs: 3600 });
  } finally {
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2SmartRemoveBg() {
  // If user has an active Auto-Select / Brush mask, apply cutout from that selection
  if (IS2.hasMask && IS2.segPoints.length && !IS2.segFromPreset) {
    return is2RunSegment('point', { applyAsCutout: true, points: IS2.segPoints });
  }
  // If a non-base image layer is selected (a second photo placed inside another picture!),
  // remove ONLY that selected layer's background and NEVER touch the picture underneath!
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img' && l.visible);
  if (sel && !sel.isBase) {
    return is2CutOutSelectedLayerSubject(sel);
  }
  // Otherwise remove background on the base layer cleanly (preserving any overlay layers above it)
  const base = IS2.layers.find(l => l.isBase && l.type === 'img' && l.path) || sel;
  if (base) {
    return is2CutOutSelectedLayerSubject(base);
  }
  return is2RunSegment('subject', { applyAsCutout: true });
}

function is2CloseContextMenu() {
  const m = _is2$('is2CtxMenu');
  if (m) m.hidden = true;
}

function is2OpenContextMenu(clientX, clientY, { fx = null, fy = null, targetLayer = null, up = false } = {}) {
  const menu = _is2$('is2CtxMenu');
  if (!menu) return;
  const hitList = (fx != null && fy != null)
    ? _is2HitTestLayersAt(fx, fy, { includeBase: true, includeLocked: true })
    : [];
  const sel = targetLayer || IS2.layers.find(l => l.id === IS2.selLayerId) || hitList[0] || null;
  const movable = !!(sel && !sel.isBase);
  const idx = sel ? IS2.layers.indexOf(sel) : -1;
  const minIdx = (IS2.layers[0] && IS2.layers[0].isBase) ? 1 : 0;
  const canUp = movable && idx < IS2.layers.length - 1;
  const canDown = movable && idx > minIdx;

  const items = [];
  if (hitList.length > 1) {
    items.push({ sec: T('is2.ctx.select_here', 'Select layer here') });
    hitList.forEach(l => {
      const nm = l.type === 'text' ? (l.text || T('is2.layers.text_layer', 'Text')) : l.name;
      items.push({
        label: (l.id === IS2.selLayerId ? '✓ ' : '') + nm + (l.locked ? ` (${T('is2.ctx.locked_lbl', 'Locked')})` : ''),
        active: l.id === IS2.selLayerId,
        onClick: () => {
          _is2SetSelectedLayers([l.id]);
          IS2.tool = 'move';
          is2SyncUI();
          is2RenderStage();
        },
      });
    });
    items.push({ sep: true });
  }

  const selHasTrans = !!(sel && sel.type === 'img' && _is2EnsureAlphaCache(sel)?.hasTrans);
  if (sel && sel.type === 'img' && !sel.isBase && !selHasTrans) {
    items.push({
      label: T('is2.ctx.cutout_layer', 'Remove Background (This Layer)'),
      onClick: () => is2CutOutSelectedLayerSubject(sel),
    });
  } else {
    items.push({
      label: T('is2.ctx.cutout_scene', '✂ Cut Out Subject (Lift & Move)'),
      onClick: () => is2SplitLayers(),
    });
  }
  items.push({
    label: T('is2.ctx.auto_select', '✨ Auto-Select Any Object'),
    kbd: 'A',
    onClick: () => is2SetTool('select'),
  });
  items.push({ sep: true });

  if (sel && sel.type === 'text') {
    items.push({
      label: T('is2.ctx.edit_text', 'Edit Text'),
      onClick: () => {
        _is2SetSelectedLayers([sel.id]);
        is2RenderSelection();
        const inp = _is2$('is2TextLayerInput');
        if (inp) { inp.focus(); inp.select(); }
      },
    });
  }
  if (!(sel && sel.isBase && _is2Room())) items.push({ label: T('is2.ctx.dup2', 'Duplicate'), kbd: '⌘D', disabled: !sel, onClick: is2DuplicateSelectedLayers });
  if (!(sel && sel.isBase)) items.push({ label: T('is2.ctx.front', 'Bring to Front'), kbd: '⇧⌘]', disabled: !canUp, onClick: () => is2MoveSelectedLayerOrder('front') });
  if (!(sel && sel.isBase)) items.push({ label: T('is2.ctx.up', 'Bring Forward'), kbd: '⌘]', disabled: !canUp, onClick: () => is2MoveSelectedLayerOrder('up') });
  if (!(sel && sel.isBase)) items.push({ label: T('is2.ctx.down', 'Send Backward'), kbd: '⌘[', disabled: !canDown, onClick: () => is2MoveSelectedLayerOrder('down') });
  if (!(sel && sel.isBase)) items.push({ label: T('is2.ctx.back', 'Send to Back'), kbd: '⇧⌘[', disabled: !canDown, onClick: () => is2MoveSelectedLayerOrder('back') });

  if (movable && sel.type === 'img') {
    items.push({ sep: true });
    items.push({ label: T('is2.ctx.flip2', 'Mirror'), onClick: is2FlipSelectedLayer });
    items.push({ label: T('is2.ctx.flip_v', 'Flip Vertical'), onClick: is2FlipSelectedLayerVertical });
    if (Number(sel.rot || 0)) items.push({ label: T('is2.ctx.reset_rot2', 'Stand straight again'), onClick: () => { _is2PushLayerUndo(); sel.rot = 0; is2RenderStage(); _is2ScheduleAutoSave(); } });
    items.push({ label: T('is2.ctx.fit2', 'Bring to the middle'), onClick: is2FitSelectedLayer });
  }
  items.push({ sep: true });
  items.push({
    label: sel && !sel.visible ? T('is2.hide.show', 'Show') : T('is2.ctx.hide2', 'Hide'),
    kbd: 'H',
    disabled: !sel,
    onClick: is2ToggleSelectedLayerVis,
  });
  items.push({
    label: sel && sel.locked ? T('is2.ctx.unlock2', 'Unlock') : T('is2.ctx.lock2', 'Lock'),
    kbd: 'L',
    disabled: !movable,
    onClick: is2ToggleSelectedLayerLock,
  });
  items.push({ sep: true });
  items.push({
    label: T('is2.ctx.delete2', 'Delete'),
    kbd: '⌫',
    danger: true,
    disabled: !movable,
    onClick: is2DeleteSelectedLayers,
  });

  menu.innerHTML = items.map((it, idx2) => {
    if (it.sep) return '<div class="is2-ctx-sep"></div>';
    if (it.sec) return `<div class="is2-ctx-sec-lbl">${_is2Esc(it.sec)}</div>`;
    const cls = `is2-ctx-item${it.danger ? ' is2-ctx-danger' : ''}${it.active ? ' is-active' : ''}`;
    return `<button type="button" class="${cls}" data-ctx-idx="${idx2}" ${it.disabled ? 'disabled' : ''}><span>${_is2Esc(it.label)}</span>${it.kbd ? `<span class="is2-ctx-kbd">${_is2Esc(it.kbd)}</span>` : ''}</button>`;
  }).join('');

  const opened = performance.now();
  menu.querySelectorAll('[data-ctx-idx]').forEach(btn => {
    const it = items[Number(btn.dataset.ctxIdx)];
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (performance.now() - opened < 350) return;
      is2CloseContextMenu();
      if (it && it.onClick) it.onClick();
    });
  });

  menu.hidden = false;
  const mw = menu.offsetWidth || 240;
  const mh = menu.offsetHeight || 320;
  const x = Math.max(8, Math.min(window.innerWidth - mw - 8, clientX));
  const y = Math.max(8, Math.min(window.innerHeight - mh - 8, up ? clientY - mh : clientY));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
}

function _is2PushMaskUndo() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !mc.width || !mc.height) return;
  try {
    IS2.maskHistory.push(mc.getContext('2d').getImageData(0, 0, mc.width, mc.height));
    if (IS2.maskHistory.length > 20) IS2.maskHistory.shift();
    IS2.maskRedo = [];
  } catch (_) {}
}

function is2UndoMask() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !IS2.maskHistory.length) return false;
  try { IS2.maskRedo.push(mc.getContext('2d').getImageData(0, 0, mc.width, mc.height)); } catch (_) {}
  mc.getContext('2d').putImageData(IS2.maskHistory.pop(), 0, 0);
  _is2RecomputeMaskStats();
  is2SyncUI();
  return true;
}

function is2RedoMask() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !IS2.maskRedo.length) return false;
  try { IS2.maskHistory.push(mc.getContext('2d').getImageData(0, 0, mc.width, mc.height)); } catch (_) {}
  mc.getContext('2d').putImageData(IS2.maskRedo.pop(), 0, 0);
  _is2RecomputeMaskStats();
  is2SyncUI();
  return true;
}

function _is2RecomputeMaskStats() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !mc.width || !mc.height) { IS2.hasMask = false; IS2.maskCoveragePct = 0; return; }
  const data = mc.getContext('2d').getImageData(0, 0, mc.width, mc.height).data;
  let count = 0;
  const total = mc.width * mc.height;
  for (let i = 3; i < data.length; i += 16) if (data[i] > 24) count += 4;
  IS2.maskCoveragePct = Math.min(100, Math.round((count / Math.max(1, total)) * 100));
  IS2.hasMask = count > 20;
}

// What is marked, as a share of the picture. A lamp at the far wall is not nothing.
function _is2MaskShare() { return IS2.maskCoveragePct || (IS2.hasMask ? '<1' : 0); }

function _is2DrawBrushDab(x, y) {
  const mc = _is2$('is2MaskCanvas');
  if (!mc) return;
  const ctx = mc.getContext('2d');
  const isEraser = IS2.brushMode === 'eraser';
  const r = Math.max(4, IS2.brushSize / 2);
  const inner = Math.max(1, r - Math.min(r - 1, IS2.brushFeather * 0.6));
  ctx.save();
  ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
  const g = ctx.createRadialGradient(x, y, inner, x, y, r);
  if (isEraser) {
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
  } else {
    g.addColorStop(0, 'rgba(255,46,159,0.52)');
    g.addColorStop(0.75, 'rgba(255,46,159,0.32)');
    g.addColorStop(1, 'rgba(255,46,159,0)');
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function is2ClearMask() {
  const mc = _is2$('is2MaskCanvas');
  if (mc) {
    if (!IS2.switching) _is2PushMaskUndo();
    mc.getContext('2d').clearRect(0, 0, mc.width, mc.height);
  }
  IS2.hasMask = false;
  IS2.maskCoveragePct = 0;
  is2SyncUI();
}

function is2InvertMask() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !mc.width || !mc.height) return;
  _is2PushMaskUndo();
  const ctx = mc.getContext('2d');
  const imgData = ctx.getImageData(0, 0, mc.width, mc.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const inv = d[i + 3] > 28 ? 0 : 128;
    d[i] = 255; d[i + 1] = 46; d[i + 2] = 159; d[i + 3] = inv;
  }
  ctx.putImageData(imgData, 0, 0);
  _is2RecomputeMaskStats();
  is2SyncUI();
}

async function _is2PaintMaskFromUrl(maskUrl, { mergeOp = 'replace' } = {}) {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !maskUrl) return;
  const im = await _is2LoadImage(maskUrl);
  _is2PushMaskUndo();
  const ctx = mc.getContext('2d', { willReadFrequently: true });
  const prev = (mergeOp === 'add' || mergeOp === 'sub') ? ctx.getImageData(0, 0, mc.width, mc.height) : null;
  const tmp = document.createElement('canvas');
  tmp.width = mc.width; tmp.height = mc.height;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(im, 0, 0, mc.width, mc.height);
  const src = tctx.getImageData(0, 0, mc.width, mc.height);
  const d = src.data;
  const pd = prev ? prev.data : null;
  for (let i = 0; i < d.length; i += 4) {
    const newA = Math.round(d[i] * 0.52);
    let outA = newA;
    if (pd && mergeOp === 'add') outA = Math.max(pd[i + 3], newA);
    else if (pd && mergeOp === 'sub') outA = Math.max(0, pd[i + 3] - newA);
    d[i] = 255; d[i + 1] = 46; d[i + 2] = 159; d[i + 3] = outA;
  }
  ctx.putImageData(src, 0, 0);
  _is2RecomputeMaskStats();
  is2SyncUI();
}

async function _is2UploadBlob(blob, filename) {
  const fd = new FormData();
  fd.append('image', blob, filename);
  const r = await fetch('/upload', { method: 'POST', body: fd });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j.path) throw new Error('no_path');
  return j.path;
}

// What is painted, white on black: over the whole stage, or over one character's own picture.
async function _is2ExportMaskPath(on = null) {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !IS2.hasMask) return null;
  const own = on && !on.isBase && on.img ? on : null;
  const out = document.createElement('canvas');
  out.width = own ? own.img.naturalWidth : IS2.natW || mc.width;
  out.height = own ? own.img.naturalHeight : IS2.natH || mc.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, out.width, out.height);
  const tmp = document.createElement('canvas');
  tmp.width = mc.width; tmp.height = mc.height;
  const tctx = tmp.getContext('2d');
  tctx.drawImage(mc, 0, 0);
  const id = tctx.getImageData(0, 0, mc.width, mc.height);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = Math.min(255, Math.round((d[i + 3] / 132) * 255));
    d[i] = a; d[i + 1] = a; d[i + 2] = a; d[i + 3] = 255;
  }
  tctx.putImageData(id, 0, 0);
  if (own) {
    // The way the character is laid on the stage, backwards.
    const W = IS2.stageW, H = IS2.stageH;
    ctx.translate(out.width / 2, out.height / 2);
    ctx.scale(out.width / (own.w * W) * (own.flipX ? -1 : 1), out.height / (own.h * H) * (own.flipY ? -1 : 1));
    ctx.rotate(-(Number(own.rot || 0) * Math.PI) / 180);
    ctx.translate(-(own.x + own.w / 2) * W, -(own.y + own.h / 2) * H);
    ctx.drawImage(tmp, 0, 0, W, H);
  } else ctx.drawImage(tmp, 0, 0, out.width, out.height);
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  return _is2UploadBlob(blob, 'is2_mask.png');
}

// Where one cut-out lies on the stage, white on black.
async function _is2ExportCutMask(img, at) {
  const out = document.createElement('canvas'), W = out.width = IS2.natW, H = out.height = IS2.natH, g = out.getContext('2d');
  g.drawImage(img, at.x * W, at.y * H, at.w * W, at.h * H);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'destination-over';
  g.fillStyle = '#000000';
  g.fillRect(0, 0, W, H);
  return _is2UploadBlob(await new Promise(res => out.toBlob(res, 'image/png')), 'is2_mask.png');
}

async function _is2DrawOriginals(out, layers, { stage = _is2Stage() } = {}) {
  const ctx = out.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Decode one source at a time. Never use the preview as the export fallback.
  for (const layer of layers) {
    if (!layer.visible) continue;
    const l = { ...layer };
    if (l.type === 'img') {
      if (!l.path && !l.img) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
      if (l.path) {
        try {
          l.img = await _is2LoadImage(_is2OriginalUrl(l.path));
        } catch (err) {
          if (!l.img) throw err;
        }
      }
    }
    _is2DrawLayers(ctx, out.width, out.height, [l], true, { stage });
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

async function _is2RenderCompositeCanvas({ includeText = true, layers = _is2CloneLayerState().layers,
  width = IS2.natW, height = IS2.natH, stage = _is2Stage() } = {}) {
  const active = layers.filter(l => l.visible && (includeText || l.type !== 'text'));
  if (!active.length) return null;
  const outW = width || 1344;
  const outH = height || 768;
  const full = document.createElement('canvas');
  full.width = outW;
  full.height = outH;
  const fctx = full.getContext('2d');
  const baseIsRgba = active.some(l => l.isBase && l.visible && l.rgba);
  const anyOpaqueBase = active.some(l => l.isBase && l.visible && !l.rgba);
  if (!baseIsRgba && anyOpaqueBase) {
    fctx.fillStyle = '#121214';
    fctx.fillRect(0, 0, outW, outH);
  }
  await _is2DrawOriginals(full, active, { stage });
  return full;
}

async function _is2ExportCompositePath({ includeText = true, layers = _is2CloneLayerState().layers,
  width = IS2.natW, height = IS2.natH, stage = _is2Stage(), own = false, name = 'is2_composite' } = {}) {
  const active = layers.filter(l => l.visible && (includeText || l.type !== 'text'));
  if (!active.length) return null;
  const base = active[0];
  if (!own && active.length === 1 && base.isBase && base.path && !base.rot && !base.flipX && !base.flipY
      && !base.adj && (base.opacity == null || base.opacity === 1) && !base.x && !base.y
      && base.w === 1 && base.h === 1) return base.path;
  const out = await _is2RenderCompositeCanvas({ includeText, layers: active, width, height, stage });
  if (!out) return null;
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  if (!blob) throw new Error('encode_failed');
  return _is2UploadBlob(blob, `${name}.png`);
}

function is2RenderOutpaintBox() {
  const frame = _is2$('is2OutpaintFrame');
  const dim = _is2$('is2OutpaintDim');
  if (!frame) return;
  const show = IS2.tool === 'expand' && IS2.layers.length > 0;
  frame.hidden = !show;
  if (!show) return;
  const sx = IS2.stageW / Math.max(1, IS2.natW);
  const sy = IS2.stageH / Math.max(1, IS2.natH);
  frame.style.left = (-Math.round(IS2.outpaint.left * sx)) + 'px';
  frame.style.top = (-Math.round(IS2.outpaint.top * sy)) + 'px';
  frame.style.right = (-Math.round(IS2.outpaint.right * sx)) + 'px';
  frame.style.bottom = (-Math.round(IS2.outpaint.bottom * sy)) + 'px';
  const tw = IS2.natW + IS2.outpaint.left + IS2.outpaint.right;
  const th = IS2.natH + IS2.outpaint.top + IS2.outpaint.bottom;
  if (dim) dim.textContent = T('is2.expand.dim', 'Expand → {w} × {h}', { w: tw, h: th });
  // The button of what the frame is now is lit.
  const { left, top, right, bottom } = IS2.outpaint, all = left > 0 && top > 0 && left === right && top === bottom
    && Math.abs(left / IS2.natW - 0.125) < 0.002 && Math.abs(top / IS2.natH - 0.125) < 0.002;
  document.querySelectorAll('[data-is2-expand]').forEach((b) => {
    const to = IS2_WIDER[b.dataset.is2Expand];
    b.classList.toggle('is2-ctx-accent', to ? !all && left + top + right + bottom > 0 && Math.abs(tw / th / to - 1) < 0.006 : all && b.dataset.is2Expand === 'all25');
  });
}

const IS2_WIDER = { '21:9': 2.3333333333333335, '16:9': 1.7777777777777777, '9:16': 0.5625 };

function is2ApplyExpandPreset(preset) {
  const w = IS2.natW || 1024, h = IS2.natH || 1024, to = IS2_WIDER[preset];
  if (preset === 'reset') {
    IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  } else if (to) {                                              // room at the sides, or above and below: whichever this shape needs
    const x = Math.max(0, Math.round((h * to - w) / 2)), y = Math.max(0, Math.round((w / to - h) / 2));
    IS2.outpaint = Math.max(x / w, y / h) < 0.01 ? { left: 0, top: 0, right: 0, bottom: 0 } : { left: x, top: y, right: x, bottom: y };
    if (!x && !y || Math.max(x / w, y / h) < 0.01) _is2Toast(T('is2.expand.has_it', 'The picture is {shape} already. Pull on an edge, or take +25% All.', { shape: preset }), { autoHideMs: 4200 });
  } else if (preset === 'all25') {
    const px = Math.round(w * 0.125), py = Math.round(h * 0.125);
    IS2.outpaint = { left: px, top: py, right: px, bottom: py };
  } else if (preset && typeof preset === 'object') {            // so many pixels on each side, as the handles give them
    const px = (v) => Math.max(0, Math.min(1024, Math.round(v || 0)));
    IS2.outpaint = { left: px(preset.left), top: px(preset.top), right: px(preset.right), bottom: px(preset.bottom) };
  }
  is2FitStage();
  is2SyncPromptContext();
}

async function is2RunSegment(mode, { applyAsCutout = false, point = null, points = null, mergeOp = 'replace' } = {}) {
  const visImgs = IS2.layers.filter(l => l.visible && l.type === 'img');
  let path = _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  _is2Count(applyAsCutout ? 'cut_out' : 'select');
  IS2.busy = true;
  _is2Toast(applyAsCutout
    ? T('is2.status.removing_bg', 'Removing background cleanly…')
    : T('is2.status.selecting', 'Auto-selecting region locally…'), { busy: true });
  try {
    // When multiple image layers are visible (e.g. a second photo placed inside another picture),
    // segment the VISIBLE COMPOSITE so clicks and Auto-Select ALWAYS match what your eyes see!
    if (visImgs.length > 1) {
      const sig = JSON.stringify(visImgs.map(l => [l.id, l.path, l.x, l.y, l.w, l.h, l.rot || 0, !!l.flipX, !!l.flipY, l.opacity, l.blend, l.adj]));
      if (IS2._segCompSig === sig && IS2._segCompPath) {
        path = IS2._segCompPath;
      } else {
        const compPath = await _is2ExportCompositePath({ includeText: false });
        if (compPath) {
          IS2._segCompSig = sig;
          IS2._segCompPath = compPath;
          path = compPath;
        }
      }
    }
    const body = {
      path,
      mode,
      point,
      feather: 2.0,
      decontaminate: true,
      record_tree: !!applyAsCutout,
      tree_id: IS2.tree ? IS2.tree.id : '',
      parent_id: IS2.activeNodeId || '',
      label: applyAsCutout ? T('is2.tree.cutout_rgba', 'Cut-out') : '',
    };
    if (points && points.length) body.points = points;
    const r = await fetch('/image/segment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      throw new Error(msg);
    }
    if (applyAsCutout) {
      if (j.tree) IS2.tree = j.tree;
      if (j.node) _is2InVersion(j.node);
      is2ClearMask();
      IS2.pins = [];
      IS2.segPoints = [];
      IS2.tool = 'move';
      await is2LoadBaseImage(j.cutout_path, T('is2.layers.cutout_rgba', 'Cut-out'), {
        rgba: true, natW: j.width || 0, natH: j.height || 0,
      });
      _is2Toast(T('is2.status.bg_removed', 'Background removed', { s: j.elapsed_seconds }), { autoHideMs: 2800 });
    } else {
      await _is2PaintMaskFromUrl(j.mask_url, { mergeOp });
      const pct = _is2MaskShare();
      if (j.hint === 'install_sam2') {
        _is2OfferHelper('sam2', T('is2.helper.picked', 'Selected {p}%.', { p: pct }), T('is2.helper.pick_better', 'A small helper picks out exactly what you click.'));
      } else {
        _is2Toast(T('is2.js.selected_stay', 'Selected {p}% — click more parts to add + pins, right-click to − remove, press ⌫ to Erase, or click ✂ Cut & Move', { p: pct }), { autoHideMs: 3600 });
      }
    }
  } catch (e) {
    _is2Toast(T('is2.err.segment', 'Auto-select failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    IS2.busy = false;
    is2SyncUI();
  }
}

// `people`: only the people, and not a word when nobody is there. Returns whether somebody was cut out, null when it could not be done.
async function is2SplitLayers({ people: onlyPeople = false } = {}) {
  _is2Count('split_layers');
  // If user has an opaque overlay photo selected (a picture placed inside another picture),
  // remove ONLY that selected layer's background in place instead of wiping the collage!
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img' && l.visible);
  if (!onlyPeople && sel && !sel.isBase && !(_is2EnsureAlphaCache(sel)?.hasTrans)) {
    return is2CutOutSelectedLayerSubject(sel);
  }
  const baseLayer = IS2.layers.find(l => l.isBase && l.path) || IS2.layers.find(l => l.type === 'img' && l.path);
  if (!baseLayer || IS2.busy) return null;
  IS2.busy = true;
  const path = baseLayer.path;
  const splitPhase = T('is2.js.splitting_layers', 'Taking the photo apart…');
  _is2StartLiveHud(splitPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'On this Mac, nothing is uploaded') });
  try {
    const r = await fetch('/image/split_layers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, decontaminate: true, people: onlyPeople }),
    });
    const j = await r.json();
    if (onlyPeople && j.nobody) return false;
    if (onlyPeople && r.status === 429) return 'busy';
    if (!r.ok || !j.ok || !Array.isArray(j.layers) || !j.layers.length) {
      throw new Error(j.error || ('HTTP ' + r.status));
    }
    const newLayers = [], bg = j.layers.find(q => q.kind === 'background');
    if (!bg || !j.fg_mask_path) throw new Error(T('is2.js.split_nobody', 'There is nobody to cut out in this picture.'));
    IS2.natW = bg.width || IS2.natW;
    IS2.natH = bg.height || IS2.natH;
    const put = await _is2NewBack(baseLayer, bg.path, j.fg_mask_path);
    let people = 0, things = 0;
    for (const item of j.layers) {
      if (item === bg) continue;
      const im = await _is2LoadImage(_is2ImgUrl(item.path));
      newLayers.push({
        id: 'l_sp_' + (IS2.layerSeq++),
        type: 'img',
        isBase: false,
        name: item.person ? T('is2.layers.person_n', 'Person {n}', { n: ++people }) : T('is2.layers.thing_n', 'Object {n}', { n: ++things }),
        ...(item.person ? { kept: { person: true } } : {}),               // also from behind, where no face says so
        ...(await _is2LoadHome(item.home, item.path, [item.x, item.y, item.w, item.h], '')),
        ...(baseLayer.adj ? { adj: { ...baseLayer.adj } } : {}),
        path: item.path,
        img: im,
        x: typeof item.x === 'number' ? item.x : 0,
        y: typeof item.y === 'number' ? item.y : 0,
        w: typeof item.w === 'number' ? item.w : 1,
        h: typeof item.h === 'number' ? item.h : 1,
        ar: (item.width || im.naturalWidth || 1) / Math.max(1, item.height || im.naturalHeight || 1),
        visible: true,
        rgba: !!item.rgba,
        opacity: 1,
        blend: 'source-over',
      });
    }
    _is2PushLayerUndo();
    is2ClearMask();
    IS2.maskHistory = [];
    IS2.maskRedo = [];
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    // Preserve any existing overlay layers (added photos or floating text) above the split base!
    // The photo itself, made anew by ⌘Z while the cut was made, is no overlay: it lay over everybody (29 Dec 2026).
    const keptOverlays = IS2.layers.filter(l => l !== baseLayer && !(l.isBase && l.id === baseLayer.id));
    put();
    // The photo as it was and where the people stood in it: with these the place behind them is drawn, also tomorrow.
    Object.assign(baseLayer, { isBase: true, name: T('is2.layers.background', 'Background'),
      behind: { source: j.source_path || path, mask: j.fg_mask_path, plate: bg.path, angle: 0, n: newLayers.filter(l => l.home).length,
        ...(bg.gloss ? { gloss: bg.gloss } : {}) } });
    newLayers.forEach((l) => { if (l.home) l.home.room = baseLayer.path; });
    IS2.layers = [baseLayer, ...newLayers, ...keptOverlays];
    // Picked is whoever looks at us from the photo, rather than the back of a head in front of them.
    const face = new Map(j.layers.map(q => [q.path, Number(q.face) || 0]));
    const topSubj = newLayers.slice().reverse().sort((a, b) => face.get(b.path) - face.get(a.path))[0];
    _is2SetSelectedLayers(topSubj && !onlyPeople ? [topSubj.id] : []);
    IS2.tool = 'move';
    is2SyncUI();
    is2FitStage();
    _is2SaveLayeredSnapshot(
      T('is2.js.split_node_lbl', 'Split Layers · {n} layers', { n: newLayers.length + 1 }),
      { op: 'split_layers' }
    );
    if (!onlyPeople) {
      _is2Toast(T('is2.js.split_done', '{n} layers. Drag anybody, what was behind them is filled in.', { n: newLayers.length + 1, s: j.elapsed_seconds }), { autoHideMs: 9000 });
    }
    return true;
  } catch (e) {
    _is2Toast(T('is2.js.split_err', 'Nobody could be cut out: {msg}', { msg: e.message }), { autoHideMs: 4000 });
    return null;
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

// ---- what was behind them ----------------------------------------------------
// Right after the cut the place behind people is only filled in softly. One press lets the chosen picture model draw it:
// from the photo as it was, only where they stood. `behind` says which photo and where.
function _is2BackBase() { return IS2.layers.find(l => l.isBase && l.behind && l.behind.plate) || null; }

async function is2UpgradeCleanBackground(downloadOk = false) {
  const base = _is2BackBase(), b = base && base.behind;
  if (IS2.busy || !b || !b.source || !b.mask) return;
  const doc = IS2.documentId;
  IS2.busy = true;
  IS2.renderId = crypto.randomUUID();
  IS2.stopRequested = false;
  is2SyncUI();
  _is2StartLiveHud(T('is2.layers.hd_bg_js', 'Draw what is behind'), { rawTitle: true, showStop: true, pollProgress: true, sub: T('is2.live.local_ops_sub', 'On this Mac, nothing is uploaded') });
  try {
    const r = await fetch('/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        render_id: IS2.renderId, download_ok: downloadOk === true, prompt: T('is2.js.hd_bg_prompt', 'Completely empty clean background scene, no people, no foreground subject, seamlessly continue the background architecture, furniture, lighting, and natural grain.'), engine_override: _is2ActiveTier().engine,
        aspect: 'match', n: 1, refs: [b.source], mask_path: b.mask, snapback: true, color_calibrate: true, mask_feather: 18, draft: true, pin_to_layer: false,
      }),
    });
    const j = await r.json(), cand = Array.isArray(j.candidates) ? j.candidates[0] : null;
    if (!r.ok || !j.ok || !cand || !cand.png_path) {
      if (_is2OfferSetup(j, j.error, () => is2UpgradeCleanBackground(true))) return;
      throw new Error(j.error || ('HTTP ' + r.status));
    }
    if (doc !== IS2.documentId) return;
    const now = _is2Now(base), put = await _is2NewBack(now, cand.png_path, b.mask);
    _is2PushLayerUndo();
    put({ around: true });
    now.behind = { ...b, drawn: cand.png_path };
    is2RenderStage();
    _is2SaveLayeredSnapshot(T('is2.back.done', 'What was behind them is drawn'), { op: 'hd_bg', updateActive: true });
    _is2Toast(T('is2.back.done', 'What was behind them is drawn'), { autoHideMs: 3600 });
    _is2WarnIgnoredRefs(j);
  } catch (e) {
    _is2Toast(T('is2.back.failed', 'What was behind them could not be drawn: {msg}', { msg: e.message }), { autoHideMs: 5200 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2ExtractSelectedLayer() {
  // Something in the room comes out of the room. Something on a character is a copy: they stay whole.
  const on = _is2MarkedLayer(), baseLayer = on && on.isBase ? on : null;
  if (!on || IS2.busy) return;
  _is2Count('extract');
  const maskPath = await _is2ExportMaskPath();
  if (!maskPath) {
    _is2Toast(T('is2.js.extract_need_mask', 'Click any object (lamp, prop, person) or paint a mask first.'), { autoHideMs: 3000 });
    return;
  }
  IS2.busy = true;
  const exPhase = T('is2.js.extracting_layer', 'Lifting it onto its own layer…');
  _is2StartLiveHud(exPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'On this Mac, nothing is uploaded') });
  try {
    const path = baseLayer ? baseLayer.path : await _is2ExportCompositePath({ includeText: false });
    const names = new Set(IS2.layers.map(l => l.name));
    let nth = 1;
    while (names.has(T('is2.js.extracted_obj_n', 'Object {n}', { n: nth }))) nth++;
    const objName = T('is2.js.extracted_obj_n', 'Object {n}', { n: nth });
    // Rough Brush strokes snap pixel-exact onto the object via SAM 2.1; Auto-Select / Whole Subject masks pass through directly.
    const cameFromAutoSelect = IS2.segFromPreset || (Array.isArray(IS2.segPoints) && IS2.segPoints.length > 0);
    const r = await fetch('/image/extract_layer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        mask_path: maskPath,
        name: objName,
        decontaminate: true,
        snap_to_object: !cameFromAutoSelect,
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));

    const objImg = await _is2LoadImage(_is2ImgUrl(j.object.path));
    const put = baseLayer ? await _is2NewBack(baseLayer, j.background.path, await _is2ExportCutMask(objImg, j.object)) : null;
    const { home } = baseLayer ? await _is2LoadHome(j.object.home, j.object.path, [j.object.x, j.object.y, j.object.w, j.object.h], '') : {};
    _is2PushLayerUndo();
    if (put) put();
    if (home) home.room = baseLayer.path;
    const newObj = {
      id: 'l_ex_' + (IS2.layerSeq++),
      type: 'img',
      isBase: false,
      name: j.object.name || objName,
      path: j.object.path,
      ...(home ? { home } : {}),
      ...(baseLayer && baseLayer.adj ? { adj: { ...baseLayer.adj } } : {}),
      img: objImg,
      x: j.object.x,
      y: j.object.y,
      w: j.object.w,
      h: j.object.h,
      ar: (j.object.width || objImg.naturalWidth || 1) / Math.max(1, j.object.height || objImg.naturalHeight || 1),
      visible: true,
      rgba: true,
      opacity: 1,
      blend: 'source-over',
    };
    // Out of the room, it still stands behind everybody. Out of a character, it lies on them.
    IS2.layers.splice(IS2.layers.indexOf(on) + 1, 0, newObj);
    _is2SetSelectedLayers([newObj.id]);
    IS2.tool = 'move';
    is2ClearMask();
    IS2.maskHistory = [];
    IS2.maskRedo = [];
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    IS2.tool = 'move';
    is2SyncUI();
    is2RenderStage();
    _is2SaveLayeredSnapshot(
      T('is2.js.extract_node_lbl', 'Extract Layer · {name}', { name: newObj.name }),
      { op: 'extract_layer' }
    );
    _is2Toast(T('is2.js.extracted_done', 'It is on its own layer now. Drag it anywhere.', { s: j.elapsed_seconds }), { autoHideMs: 3200 });
  } catch (e) {
    _is2Toast(T('is2.js.extract_err', 'Extract layer failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2EraseMaskedObject(how, on = _is2MarkedLayer()) {
  if (!on || IS2.busy) return;
  _is2Count(how === 'magic_erase' ? how : 'erase');
  if (_is2MarkedShare(on) > 0.85) {
    // All of somebody is marked: they leave as a whole. Rubbed out in their own picture, shreds of them stayed, on a layer with nobody in it.
    IS2.segPoints = [];
    is2ClearMask();
    _is2SetSelectedLayers([on.id]);
    is2DeleteSelectedLayers();
    return;
  }
  const maskPath = await _is2ExportMaskPath(on);
  if (!maskPath) {
    _is2Toast(T('is2.js.erase_need_mask', 'Paint or Auto-Select the object to erase first.'), { autoHideMs: 2800 });
    return;
  }
  IS2.busy = true;
  const erPhase = T('is2.js.erasing_obj', 'Erasing it and filling in what was behind…');
  _is2StartLiveHud(erPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'On this Mac, nothing is uploaded') });
  try {
    const r = await fetch('/image/inpaint_fast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: on.isBase ? on.path : undefined, mask_path: maskPath, record_tree: false }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      throw new Error(msg);
    }
    if (on.isBase) {
      const put = await _is2NewBack(on, j.png_path, maskPath);
      _is2PushLayerUndo();
      put();
    } else {
      const img = await _is2LoadImage(_is2ImgUrl(j.png_path));
      _is2PushLayerUndo();
      Object.assign(on, { path: j.png_path, img, _alphaCache: null, ...(on.home ? { home: { ...on.home, of: j.png_path } } : {}) });
    }
    is2ClearMask();
    IS2.maskHistory = [];
    IS2.maskRedo = [];
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    is2SyncUI();
    is2RenderStage();
    _is2SaveLayeredSnapshot(T('is2.js.erase_node_lbl', 'Erase Object'), { op: 'erase_object' });
    if (/^opencv/.test(j.method || '')) _is2OfferHelper('lama', T('is2.helper.erased', 'Erased.'), T('is2.helper.fill_better', 'A small helper fills such spots much better.'));
    else _is2Toast(T('is2.js.erased_in', 'Erased in {t} · ⌘Z brings it back', { t: _is2Took(j.elapsed_seconds) }), { autoHideMs: 2800 });
  } catch (e) {
    if (how === 'magic_erase') is2ClearMask();
    _is2Toast(T('is2.js.erase_err', 'Erase failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

// Small helpers of the stage, each a download of its own (Advanced > Install). Without them a step still works, only worse.
const _IS2_HELPERS = {
  sam2: { mb: 185, has: t => (t.segment || {}).sam2_ready },              // picks out exactly the thing that was clicked
  lama: { mb: 205, has: t => (t.inpaint || {}).ready },                   // fills the spot where something stood
  realesrgan_x2: { mb: 67, has: t => (t.upscale || {}).realesrgan_x2 },   // draws fine detail while enlarging
};
// true, false, or null as long as the server has not said it.
const _is2HasHelper = (tool) => (IS2.toolsStatus ? !!_IS2_HELPERS[tool].has(IS2.toolsStatus) : null);
// What was done, that a helper does it better, and the button that gets it.
function _is2OfferHelper(tool, done, better) {
  _is2Toast(`${done} ${better}`, { autoHideMs: 9000, go: { label: T('is2.helper.get', 'Get it · {mb} MB', { mb: _IS2_HELPERS[tool].mb }), run: () => is2DownloadTool(tool) } });
}

async function is2DownloadTool(tool) {
  if (IS2.busy) return false;
  IS2.busy = true;
  is2SyncUI();
  _is2Toast(T('is2.helper.getting', 'Getting the helper ({mb} MB)…', { mb: _IS2_HELPERS[tool].mb }), { busy: true });
  try {
    const r = await fetch('/image/tools/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool }),
    });
    const j = await r.json();
    const st = j && j.status ? j.status : {};
    await _is2RefreshToolsStatus();
    if (!r.ok || !j.ok || !_is2HasHelper(tool)) {
      throw new Error(j.error || j.reason || j.message || st.sam2_error || (j.offer && j.offer.summary)
        || (tool === 'sam2' ? T('is2.js.tool_sam2_not_ready', 'SAM 2.1 weights downloaded, but SAM 2.1 is not ready in this Python environment. Try Repair engine or Update.')
          : ('HTTP ' + r.status)));
    }
    _is2Toast(T('is2.helper.ready', 'The helper is ready. ⌘Z and do it again to see the difference.'), { autoHideMs: 5200 });
    await is2RefreshLibrary();
    return true;
  } catch (e) {
    _is2Toast(T('is2.js.tool_err', 'Download failed: {msg}', { msg: e.message }), { autoHideMs: 4500 });
    return false;
  } finally {
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2RunUpscale(scale, mode = 'fast') {
  const hasOverlays = IS2.layers.some(l => l.visible && !l.isBase);         // what they see is enlarged
  const path = hasOverlays
    ? ((await _is2ExportCompositePath({ includeText: true })) || _is2ActiveImagePath())
    : _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  _is2Count('upscale');
  IS2.busy = true;
  const upPhase = mode === 'seedvr2_4k'
    ? T('is2.status.upscaling_4k', 'Upscaling to 4K…')
    : T('is2.status.upscaling', 'Upscaling {s}× locally…', { s: scale });
  _is2StartLiveHud(upPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'On this Mac, nothing is uploaded') });
  try {
    if (hasOverlays) {
      await _is2SaveLayeredSnapshot(T('is2.upscale.pre_snap', 'Before Upscale'), { op: 'snapshot', updateActive: false });
    }
    const r = await fetch('/image/upscale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        scale,
        mode,
        record_tree: true,
        tree_id: IS2.tree ? IS2.tree.id : '',
        parent_id: IS2.activeNodeId || '',
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      throw new Error(msg);
    }
    if (j.tree) IS2.tree = j.tree;
    if (j.node) _is2InVersion(j.node);
    _is2PushLayerUndo();
    if (hasOverlays) {
      IS2.layers = IS2.layers.filter(l => l.isBase);
      IS2._lost = [];
    }
    await is2LoadBaseImage(j.png_path, mode === 'seedvr2_4k' ? T('is2.layers.upscaled_4k', 'Upscaled 4K') : T('is2.layers.upscaled', 'Upscaled {s}×', { s: j.scale }), {
      natW: j.width || 0, natH: j.height || 0,
    });
    _is2ScheduleAutoSave();
    const mStr = String(j.method || '');
    const upNote = mStr.startsWith('seedvr2')
      ? T('is2.js.upscaled_4k_in', '4K: {w} × {h} in {t}', { w: j.width, h: j.height, t: _is2Took(j.elapsed_seconds) })
      : mStr.startsWith('realesrgan')
        ? T('is2.js.upscaled_in', 'Upscaled to {w} × {h} in {t}', { w: j.width, h: j.height, t: _is2Took(j.elapsed_seconds) })
        : '';
    if (upNote) _is2Toast(upNote, { autoHideMs: 3800 });
    else _is2OfferHelper('realesrgan_x2', T('is2.helper.enlarged', '{w} × {h} now.', { w: j.width, h: j.height }), T('is2.helper.sharp_better', 'A small helper draws fine detail while enlarging.'));
  } catch (e) {
    _is2Toast(T('is2.err.upscale', 'Upscale failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

function is2MatchLayerToScene() {
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img' && !l.isBase && l.img);
  const bg = IS2.layers.find(l => l.isBase && l.type === 'img' && l.img);
  if (!sel || !bg) return false;
  try {
    const sampleImgStats = (img, sx, sy, sw, sh, checkAlpha) => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 64, 64);
      const d = ctx.getImageData(0, 0, 64, 64).data;
      let rSum = 0, gSum = 0, bSum = 0, cnt = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (checkAlpha && d[i + 3] < 140) continue;
        rSum += d[i];
        gSum += d[i + 1];
        bSum += d[i + 2];
        cnt++;
      }
      if (!cnt) return null;
      const r = rSum / cnt, g = gSum / cnt, b = bSum / cnt;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const warm = (r - b) / 2.2;
      return { lum, warm };
    };
    const fgSt = sampleImgStats(sel.img, 0, 0, sel.img.naturalWidth || 1, sel.img.naturalHeight || 1, true);
    const vr = _is2LayerVisualRect(sel);
    const bw = bg.img.naturalWidth || 1;
    const bh = bg.img.naturalHeight || 1;
    const bx = Math.max(0, Math.min(bw - 4, Math.round(vr.x * bw)));
    const by = Math.max(0, Math.min(bh - 4, Math.round(vr.y * bh)));
    const bsw = Math.max(4, Math.min(bw - bx, Math.round(vr.w * bw)));
    const bsh = Math.max(4, Math.min(bh - by, Math.round(vr.h * bh)));
    const bgSt = sampleImgStats(bg.img, bx, by, bsw, bsh, false);
    if (!fgSt || !bgSt) return false;
    const expRatio = Math.pow(Math.max(18, bgSt.lum) / Math.max(18, fgSt.lum), 0.62);
    const nextExp = Math.max(66, Math.min(138, Math.round(100 * expRatio)));
    const nextWarm = Math.max(-36, Math.min(36, Math.round((bgSt.warm - fgSt.warm) * 0.52)));
    _is2PushLayerUndo();
    sel.adj = { ..._is2LayerAdj(sel), exp: nextExp, warm: nextWarm };
    is2RenderStage();
    _is2ScheduleAutoSave();
    _is2Toast(T('is2.adj.matched_toast', 'Matched exposure & warmth to scene · ⌘Z to undo'), { autoHideMs: 2600 });
    return true;
  } catch (_) {
    return false;
  }
}

async function is2DownloadComposite(opts = {}) {
  if (!IS2.layers.length) return;
  _is2Toast(T('is2.fin.saving', 'Saving the picture…'), { busy: true });
  const fmt = (opts && opts.format === 'jpg') ? 'jpg' : 'png';
  _is2Count('save');
  try {
    const out = await _is2RenderCompositeCanvas({ includeText: true });
    if (!out) throw new Error('encode_failed');
    const mime = fmt === 'jpg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise(res => out.toBlob(res, mime, fmt === 'jpg' ? 0.95 : undefined));
    if (!blob) throw new Error('encode_failed');
    const rawName = (opts && opts.filename) || (IS2.tree && IS2.tree.name) || IS2.draftProjectName || 'phosphene-image';
    const safeName = String(rawName).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Phosphene';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    _is2Toast(T('is2.shots.saved', 'Saved to your Downloads: {file}', { file: a.download }), { autoHideMs: 3600 });
  } catch (e) {
    _is2Toast(T('is2.fin.save_err', 'Save failed: {msg}', { msg: e.message }), { autoHideMs: 3200 });
  }
}

async function _is2StopRender() {
  const id = IS2.renderId;
  if (!id) return;
  IS2.stopRequested = id;
  // Said at once: the model may have to finish the step it is in.
  const ph = _is2$('is2LivePhase');
  if (ph) ph.textContent = T('preview.stopping', 'Stopping…');
  ['is2LiveStopBtn', 'is2StopBtn'].forEach((k) => { const b = _is2$(k); if (b) b.disabled = true; });
  try {
    // The click may race request registration or happen while the canvas uploads.
    for (let i = 0; i < 5 && IS2.renderId === id; i++) {
      const r = await fetch('/image/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ render_id: id }) });
      if (r.ok) return;
      if (r.status !== 409) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  } catch (e) { _is2Toast(e.message, { autoHideMs: 4000 }); }
  if (IS2.renderId !== id) return;
  // Nobody took the stop: the drawing goes on, and it can be stopped again.
  IS2.stopRequested = false;
  ['is2LiveStopBtn', 'is2StopBtn'].forEach((k) => { const b = _is2$(k); if (b) b.disabled = false; });
}

// The older picker owns the model-specific one-time install and licence screens.
function _is2SetupPill(engine) {
  const pill = _is2$('imgStudioEnginePill');
  const key = {ming: 'ming', h3image: 'h3i', ph3image: 'ph3', h3restyle: 'h3r', ideogram46: 'ideo46'}[engine.split('_')[0]];
  if (!key || _is2$('imgStudioEngine')?.value !== engine) return null;
  const action = pill?.dataset[key];
  return action && !action.endsWith('downloading') ? pill : null;
}

// Why a film or a drawing did not come out, in the person's own language. What the Studio has no words for is said the way the app said it.
function _is2Why(job) {
  switch (job.code) {
    case 'broke': return T('is2.js.broke', 'Something went wrong on the way. Every press is a new take.');
    case 'video_engine': return T('is2.js.needs_video_short', 'This needs the video model LTX 2.5.');
    default: return job.error || '';
  }
}

function _is2OfferSetup(j, msg, retry) {
  // An agent asked for it, nobody pressed anything: it is said, and the agent reads it. No window opens over the person's work.
  if (IS2.agent && j.code) { _is2Toast(msg || j.error || '', { autoHideMs: 5000 }); return true; }
  if (j.pro_setup || j.code === 'pro_setup') {
    proAddonGetReady(T('stage.ultra_pictures_name', 'Ultra pictures (24 MP)'), null, 'h3_ultra');
    return true;
  }
  if (j.pro_required || j.code === 'pro_required') {
    openProModal(null, 'feature_gate', null, 'refusal.h3-image-ultra');
    return true;
  }
  if (j.code !== 'pack_missing' && j.code !== 'engine_missing') return false;
  if (j.what === 'h3_text_encoder') return _h3TextEncoderOfferModal(msg, j);
  if (j.what === 'image_model' && j.model !== 'ideogram46') return _imageModelOfferDownloadModal(msg, j, retry);
  return _phModalShow({
    title: T('queue.needs_a_download', 'Needs a download'), body: msg,
    primaryLabel: j.action?.label || T('queue.open_models', 'Open Models'),
    onPrimary: () => {
      if (_is2SetupPill(_is2ActiveTier().engine)) imgStudioOnPillClick();
      else openModelsModal();
    },
    secondaryLabel: T('queue.not_now', 'Not now'),
  });
}

function _is2WarnIgnoredRefs(result) {
  if (result.refs_ignored || result.candidates?.some(c => c.refs_ignored)) {
    _is2Toast(T('is2.refs_ignored', 'The model did not use one or more reference pictures.'), { autoHideMs: 8000 });
  }
}

async function is2Generate(retryBody = null) {
  if (IS2.busy || IS2.switching) return;
  if (IS2.autoSaveTimer) _is2SaveNow();
  await IS2.saveTail;
  if (IS2.busy || IS2.saveError || IS2.switching) return;
  const promptEl = _is2$('is2PromptInput');
  const prompt = (promptEl ? promptEl.value : '').trim();
  const activePins = IS2.pins.filter(p => String(p.text || '').trim() || String(p.refPath || '').trim());
  // Whoever pulls the frame wider has said what they want. Words only say what should come there.
  const hasOutpaint = IS2.tool === 'expand' && !!(IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom);
  if (!retryBody && !prompt && !activePins.length && !hasOutpaint) {
    _is2Toast(T('is2.err.prompt_empty', 'Describe an image or drop a pin note first.'), { autoHideMs: 2800 });
    if (promptEl) promptEl.focus();
    return;
  }
  if (IS2.busy) return;
  // A spot marked in the room: only the picture behind everybody is drawn again there.
  const marked = IS2.hasMask && !activePins.length && !hasOutpaint ? _is2MarkedLayer() : null;
  const room = marked && marked.isBase && (_is2InPicture().length) ? marked : null;

  _is2Count(retryBody ? 'retry' : (IS2.tool === 'expand' && (IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom)) ? 'expand' : (activePins.length ? 'add' : 'generate'));
  if (!IS2.communityActive && !retryBody) {
    const curEng = _is2ActiveTier().engine;
    const curSt = _is2Status(curEng);
    const engineMissing = curSt && curSt.family_installed === false;
    if (engineMissing || (!IS2._userPickedModel && !_is2EngineReady(curEng))) {
      const readyPick = _is2PickReadyModel();
      if (readyPick) {
        IS2.jobId = readyPick.jobId;
        IS2.qualityKey = readyPick.qualityKey;
        is2SyncUI();
      }
    }
  }
  is2SyncToForm();
  const engine = _is2ActiveTier().engine;
  const pill = !IS2.communityActive && !retryBody && _is2SetupPill(engine);
  if (pill && !_is2Status(engine).pro_locked) {
    _is2OfferSetup({ code: 'pack_missing', action: { label: pill.textContent } }, pill.title);
    return;
  }
  IS2.busy = true;
  const genBtn = _is2$('is2GenBtn');
  const stopBtn = _is2$('is2StopBtn');
  if (genBtn) genBtn.disabled = true;
  if (stopBtn) stopBtn.hidden = false;

  const job = _is2ActiveJob();
  const tier = _is2ActiveTier();
  const comm = IS2.communityActive;
  if (comm && !IS2.communityAck) {
    IS2.busy = false;
    if (genBtn) genBtn.disabled = false;
    if (stopBtn) stopBtn.hidden = true;
    _is2Toast(T('is2.js.comm_ack_err', 'Acknowledge the third-party Community Model notice before running an unofficial model.'), { autoHideMs: 4000 });
    return;
  }
  IS2.renderId = crypto.randomUUID();
  IS2.stopRequested = false;
  _is2StartLiveHud(comm ? comm.repo_id : job.name);

  try {
    const refs = [];
    const refGroups = [];
    // Wider: only the place is drawn on. Whoever stands in it is a layer, and stays one.
    const wider = hasOutpaint && _is2Room() ? { ...IS2.outpaint, w: IS2.natW, h: IS2.natH } : null;
    const compositePath = room ? room.path : await _is2ExportCompositePath({ includeText: false,
      ...(wider ? { layers: _is2CloneLayerState().layers.filter(l => l.isBase) } : {}) });
    if (compositePath) refs.push(compositePath);
    for (const rf of IS2.refs) {
      const paths = (Array.isArray(rf.paths) && rf.paths.length ? rf.paths : (rf.path ? [rf.path] : [])).filter(Boolean);
      const grp = [];
      for (const rp of paths) {
        let idx = refs.indexOf(rp);
        if (idx < 0) {
          refs.push(rp);
          idx = refs.length - 1;
        }
        if (!grp.includes(idx + 1)) grp.push(idx + 1);
      }
      if (grp.length) refGroups.push(grp);
    }

    const maskPath = await _is2ExportMaskPath(room);
    const pinFallbackPrompt = activePins.length
      ? activePins.map(p => {
          const t = String(p.text || '').trim();
          if (t) return t;
          if (p.refPath) return T('is2.prompt.pin_ref_default', 'Place the exact person/character from {name} naturally at this spot, matching scene lighting and perspective', { name: p.refName || T('is2.prompt.ref_photo_fallback', 'the reference photo') });
          return '';
        }).filter(Boolean).join('; ') || T('is2.prompt.pin_default', 'Apply localized edits cleanly.')
      : T('is2.prompt.pin_default', 'Apply localized edits cleanly.');
    const body = {
      prompt: prompt || (hasOutpaint && !activePins.length ? '' : pinFallbackPrompt),   // new edges say what is wanted (post_image_generate)
      engine_override: comm ? 'community_mflux' : (tier.engine === 'auto' ? 'flux2_klein_inline' : tier.engine),
      aspect: IS2.aspect,
      quality: IS2.qualityKey,
      n: IS2.count,
      seed: parseInt((_is2$('is2AdvSeed') || {}).value || '-1', 10),
      refs,
      has_canvas: !!compositePath,
      ...(refGroups.length ? { ref_groups: refGroups } : {}),
      snapback: IS2.snapback,
      color_calibrate: IS2.snapback,
      mask_feather: IS2.brushFeather,
      record_tree: true,
      tree_id: IS2.tree ? IS2.tree.id : '',
      parent_id: IS2.activeNodeId || '',
    };
    if (comm) {
      body.community_repo = comm.repo_id;
      body.community_family = comm.family || 'auto';
      body.community_ack = true;
    }
    if (maskPath) Object.assign(body, { mask_path: maskPath, ...(IS2.markMeans ? { mark: IS2.markMeans } : {}) });
    if (activePins.length) {
      body.pins = activePins.map(p => ({
        x: p.x,
        y: p.y,
        text: p.text || '',
        size: p.size || 'm',
        ...(p.refPath ? {
          ref_path: p.refPath,
          ref_name: p.refName || '',
          ...(Array.isArray(p.refPaths) && p.refPaths.length > 1 ? { ref_paths: p.refPaths.slice(0, 3) } : {}),
        } : {}),
      }));
      body.pin_to_layer = IS2.pinToLayer !== false;
    }
    if (hasOutpaint) body.outpaint = { ...IS2.outpaint, of: [IS2.natW, IS2.natH] };
    if (IS2.activeLoras.length) body.loras = IS2.activeLoras.map(l => ({ path: l.path, scale: l.scale }));
    if (IS2.jobId === 'ideogram46') {
      body.draft = !!tier.draft;
      body.magic_prompt = !!(_is2$('is2AdvMagic') && _is2$('is2AdvMagic').classList.contains('on'));
    }
    if (!comm && IS2.jobId === 'ming') {
      if (!refs.length && _is2$('imgStudioMingProSpeed')?.checked && _is2Status(tier.engine).pro_sec_per_image) {
        body.ming_pro_speed = true;
      }
      body.ming_transparent = !!(_is2$('is2AdvMingRgba') && _is2$('is2AdvMingRgba').classList.contains('on'));
    }

    if (IS2.stopRequested) return;
    if (retryBody) Object.assign(body, retryBody, { download_ok: true });
    body.render_id = IS2.renderId;
    const r = await fetch('/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Render-Id': body.render_id || '' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      const doc = IS2.documentId;
      if (_is2OfferSetup(j, msg, () => {
        if (IS2.documentId === doc && IS2.activeNodeId === (body.parent_id || null)) is2Generate(body);
      })) return;
      throw new Error(msg);
    }

    const cands = Array.isArray(j.candidates) ? j.candidates : [];
    IS2.takes = cands.map(c => ({
      png_path: c.png_path,
      url: _is2ImgUrl(c.png_path),
      thumb: _is2ThumbUrl(c.png_path),
      seed: c.seed,
      width: c.width,
      height: c.height,
      ...(room ? { spot: { mask: maskPath } } : wider ? { wider } : {}),
      ...(c.refs_ignored ? { refs_ignored: true } : {}), ...(c.unchanged ? { unchanged: true } : {}),
    }));
    IS2.activeTakeIdx = 0;
    if (j.tree) IS2.tree = j.tree;
    if (j.node) {
      if (!IS2.beforeNodeId && IS2.tree && IS2.tree.nodes && IS2.tree.nodes.length) {
        IS2.beforeNodeId = IS2.tree.nodes[0].id;
      }
      _is2InVersion(j.node);
    }
    const pinLayers = Array.isArray(j.pin_layers) ? j.pin_layers : [];
    let toldBlind = false;                              // that the model did not see the picture
    if (pinLayers.length && IS2.layers.length > 0 && IS2.pinToLayer !== false) {
      // Pin-to-Layer magic: keep the untouched original background intact and
      // stack each lifted Pin Edit right on top as a movable, resizable RGBA layer!
      is2ClearMask();
      IS2.pins = [];
      IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
      let lastLayer = null;
      for (let pi = 0; pi < pinLayers.length; pi++) {
        const pl = pinLayers[pi];
        const srcPin = activePins[pi] || activePins[0] || null;
        const matchedChar = srcPin && srcPin.refName
          ? (IS2.savedCharacters || []).find(c => String(c.name || '').toLowerCase() === String(srcPin.refName || '').toLowerCase())
          : null;
        const im = await _is2LoadImage(_is2ImgUrl(pl.path));
        const nl = {
          id: 'l_pin_' + (IS2.layerSeq++),
          type: 'img',
          isBase: false,
          name: (srcPin && srcPin.refName && !String(srcPin.text || '').trim())
            ? srcPin.refName
            : (pl.name || T('is2.js.pin_layer_fallback', 'Pin Layer')),
          path: pl.path,
          img: im,
          x: typeof pl.x === 'number' ? pl.x : 0.25,
          y: typeof pl.y === 'number' ? pl.y : 0.25,
          w: typeof pl.w === 'number' ? pl.w : 0.4,
          h: typeof pl.h === 'number' ? pl.h : 0.4,
          ar: (pl.width || im.naturalWidth || 1) / Math.max(1, pl.height || im.naturalHeight || 1),
          visible: true,
          rgba: true,
          opacity: 1,
          blend: 'source-over',
          ...(matchedChar && matchedChar.charId ? { characterId: matchedChar.charId } : {}),
        };
        // Insert new photo/pin layers cleanly BELOW floating text overlays so headlines stay on top
        const firstTextIdx = IS2.layers.findIndex(l => l.type === 'text');
        if (firstTextIdx >= 0) IS2.layers.splice(firstTextIdx, 0, nl);
        else IS2.layers.push(nl);
        lastLayer = nl;
      }
      if (lastLayer) _is2SetSelectedLayers([lastLayer.id]);
      IS2.tool = 'move';
      is2SyncUI();
      is2RenderStage();
      // Persist the full Photoshop-style multi-layer stack onto this Edit Tree node so clicking it later restores all layers!
      _is2SaveLayeredSnapshot(
        (lastLayer && lastLayer.name) || T('is2.js.pin_layer_fallback', 'Pin Layer'),
        { op: 'pin_layer', updateActive: !!(j.node && j.node.id) }
      );
      _is2Toast(T('is2.js.thing_added', '"{name}" is a layer of its own. Drag it anywhere, pull a corner to size it.',
        { name: (lastLayer && lastLayer.name) || T('is2.js.pin_layer_fallback', 'Pin Layer') }), { autoHideMs: 4200 });
    } else if (cands[0] && cands[0].png_path) {
      is2ClearMask();
      IS2.maskHistory = [];
      IS2.maskRedo = [];
      IS2.segPoints = [];
      IS2.segFromPreset = false;
      IS2.pins = [];
      IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
      if (IS2.tool === 'expand' || IS2.tool === 'pin' || IS2.tool === 'brush' || IS2.tool === 'select') IS2.tool = 'move';
      const merged = await _is2PutTake(IS2.takes[0], job.name, { rgba: !!body.ming_transparent });
      if (room || IS2.layers.length > 1) _is2SaveNow('inpaint');
      const blind = !!compositePath && cands.every(c => c.refs_ignored);     // a model without an eye for pictures
      const same = !!compositePath && cands.every(c => c.unchanged);
      toldBlind = blind;
      _is2Toast(blind ? T('is2.js.words_only', '{model} draws from words only: it did not see the picture. Pick another model to change it.', { model: job.name })
        : same ? T('is2.js.same_again', 'The picture came back as it was. Say what should be different and where, or start a new project to draw something else.')
        : merged ? T('is2.js.one_picture', 'Everyone is part of the new picture now. ⌘Z brings the stage back.')
          : T('is2.status.done_in', 'Finished in {t}', { t: _is2Took(j.elapsed_seconds) }), { autoHideMs: same ? 7000 : blind || merged ? 5200 : 3200 });
    } else {
      _is2Toast(T('is2.status.done_in', 'Finished in {t}', { t: _is2Took(j.elapsed_seconds) }), { autoHideMs: 3200 });
    }
    if (!toldBlind) _is2WarnIgnoredRefs(j);
    is2RefreshLibrary();
  } catch (e) {
    _is2Toast(e.message || T('is2.err.generate', 'Generation failed.'), { autoHideMs: 5000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    if (genBtn) genBtn.disabled = false;
    if (stopBtn) stopBtn.hidden = true;
    is2SyncUI();
  }
}

// The characters and photos on the stage that a picture of the whole stage has in it.
function _is2InPicture() { return IS2.layers.filter(l => !l.isBase && l.type === 'img' && l.visible); }

// What the model drew goes onto the stage. Drawn from the whole stage, it has everybody in it, so
// they do not stand in front of it a second time (true is the answer then). Drawn for one spot of
// the room, it changes the room there, and everybody stays.
async function _is2PutTake(take, name, opts = {}) {
  // The open prompt box lies over the controls below the stage.
  _is2$('is2PromptInput')?.blur();
  _is2$('is2CanvasZone')?.classList.remove('is2-prompt-open');
  const base = IS2.layers.find(l => l.isBase && l.type === 'img');
  if (take.spot && base) {
    const put = await _is2NewBack(base, take.png_path, take.spot.mask);
    _is2PushLayerUndo();
    put();
    is2SyncUI();
    is2RenderStage();
    return false;
  }
  if (base) _is2PushLayerUndo();
  if (take.wider && base) {
    // The frame grew around them: everybody, and every title, stays where they stood. Another take of it finds them there already.
    const { left, top, right, bottom, w, h } = take.wider, W = w + left + right, H = h + top + bottom, there = IS2.takes.some(t => t.png_path === base.path);
    const at = ({ x, y }) => (there ? { x, y } : { x: (left + x * w) / W, y: (top + y * h) / H });
    // Whoever the old edge had cut off goes along with it: their straight cut would stand in the middle of the picture.
    const along = { moved: [], open: [] };
    const edge = (l) => {
      const c = !there && l.type === 'img' && _is2EnsureAlphaCache(l), v = c && c.cuts ? _is2LayerVisualRect(l) : null, is = (a, b) => Math.abs(a - b) < 0.02;
      if (!v) return at(l);
      const cl = c.cuts[l.flipX ? 'r' : 'l'] && is(v.x, 0), cr = c.cuts[l.flipX ? 'l' : 'r'] && is(v.x + v.w, 1), cb = c.cuts.b && is(v.y + v.h, 1);
      const dx = cl && cr ? 0 : cl ? -left : cr ? right : 0, dy = cb && !is(v.y, 0) ? bottom : 0, p = at(l);      // cut on both sides, they have nowhere to go
      if ((!dx && (cl && left || cr && right)) || (!dy && cb && bottom)) along.open.push(_is2LayerName(l.name)); else if (dx || dy) along.moved.push(_is2LayerName(l.name));
      return { x: p.x + dx / W, y: p.y + dy / H };
    };
    const kept = IS2.layers.filter(l => l !== base).map(l => [l, { ...edge(l), ...(there ? { w: l.w, h: l.h } : { w: l.w * w / W, h: l.h * h / H, ...(l.type === 'text' ? { size: (l.size || 0.08) * h / H } : {}) }) }]);
    await is2LoadBaseImage(take.png_path, name, opts);
    kept.forEach(([l, box]) => Object.assign(l, box));
    IS2.wentAlong = along;
    is2RenderLayersPanel();
    is2RenderStage();
    return false;
  }
  IS2._lost = [];
  const inside = _is2InPicture();
  if (inside.length) {
    IS2.layers = IS2.layers.filter(l => !inside.includes(l));
  }
  await is2LoadBaseImage(take.png_path, name, opts);
  return !!inside.length;
}

// What a drawing is at, in the person's language. The server says it by `stage`.
function _is2ProgressWords(pr) {
  switch (pr.stage) {
    case 'ready': return T('is2.live.ready', 'Getting ready…');
    case 'download': return T('is2.live.download', 'Downloading the model…');
    case 'prompt': return T('is2.live.prompt', 'Working out the details…');
    case 'read': return T('is2.live.read', 'Reading the picture…');
    case 'draw': return pr.steps ? T('is2.live.draw', 'Drawing · step {n} of {of}', { n: pr.step, of: pr.steps }) : T('is2.live.draw_plain', 'Drawing…');
    case 'finish': return T('is2.live.finish', 'Finishing the picture…');
    case 'lift': return T('is2.live.lift', 'Lifting it onto its own layer…');
    case 'set': return T('is2.live.set', 'Putting it into the picture…');
    case 'angle': return T('is2.live.angle', 'Angle {n} of {of}', pr);
    case 'camera': return T('is2.live.camera', 'Camera {n} of {of}', pr);
    default: return pr.phase || '';
  }
}

// So long, as one says it: 27 s, 2 min 27 s.
function _is2Took(sec) {
  const s = Math.max(1, Math.round(Number(sec) || 0));
  return s < 90 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

function _is2StartLiveHud(modelName, { rawTitle = false, showStop = true, pollProgress = true, sub: subOverride = '', elapsedOffset = 0, initPct = 3, takes = 0, ownWords = false } = {}) {
  const hud = _is2$('is2LiveHud');
  const ph = _is2$('is2LivePhase');
  const fill = _is2$('is2LiveFill');
  const el = _is2$('is2LiveElapsed');
  const sub = _is2$('is2LiveSub');
  const stopBtn = _is2$('is2LiveStopBtn');
  const dockProg = _is2$('is2DockProg');
  const dockFill = _is2$('is2DockProgFill');
  const genBtn = _is2$('is2GenBtn');
  const genSpin = _is2$('is2GenSpin');
  const genLbl = _is2$('is2GenLabel');
  IS2._renderStartedAt = Date.now() - Math.max(0, elapsedOffset * 1000);
  IS2._hudPct = Math.max(3, Math.min(96, Number(initPct) || 3));
  IS2._hudServerPct = 0;
  IS2._hudEtaSec = null;
  IS2._hudPhaseText = rawTitle ? modelName : T('is2.status.rendering', 'Rendering with {model}…', { model: modelName });
  const fmtEta = (eta) => (typeof eta === 'number' && eta > 0)
    ? ` · ~${Math.round(eta)} s ${T('is2.js.eta_left', 'left')}`
    : '';
  const applyBar = (pct, secStr, etaSec = IS2._hudEtaSec) => {
    // Strictly monotonic 0..97% — NEVER jumps backwards or hits 99% prematurely
    IS2._hudPct = Math.max(IS2._hudPct, Math.min(97, pct));
    const pInt = Math.round(IS2._hudPct);
    const w = `${IS2._hudPct.toFixed(1)}%`;
    if (fill) { fill.classList.remove('is-indet'); fill.style.width = w; }
    if (dockFill) { dockFill.classList.remove('is-indet'); dockFill.style.width = w; }
    if (el) el.textContent = `${pInt}% · ${secStr} s${fmtEta(etaSec)}`;
  };
  if (ph) ph.textContent = IS2._hudPhaseText;
  if (dockProg) dockProg.hidden = false;
  if (stopBtn) stopBtn.hidden = !showStop;
  if (sub) sub.textContent = subOverride || T('is2.live.local_sub', 'On this Mac · Stop anytime');
  applyBar(IS2._hudPct, String(Math.floor(elapsedOffset)), null);
  if (hud) hud.hidden = false;
  if (genBtn) genBtn.classList.add('is-busy');
  if (genSpin) genSpin.hidden = false;
  if (genLbl && !rawTitle) genLbl.textContent = T('is2.js.gen_rendering', 'Rendering…');
  // Keep top toast hidden while the center fixed-width Live HUD is visible (prevents double-pill jitter)
  _is2Toast('');
  if (IS2.progTimer) clearInterval(IS2.progTimer);
  let tick = 0;
  const pollOnce = async () => {
    try {
      const r = await fetch('/image/progress');
      if (!r.ok) return;
      const j = await r.json();
      const pr = j.progress || {};
      if (!pr.active) {
        if (IS2._attachedRemoteRender) {
          IS2._attachedRemoteRender = false;
          _is2StopLiveHud();
          is2RefreshLibrary();
        }
        return;
      }
      const sec = (Date.now() - (IS2._renderStartedAt || Date.now())) / 1000;
      const secStr = String(Math.floor(sec));
      const words = ownWords ? '' : _is2ProgressWords(pr);
      if (words && !(IS2.stopRequested && IS2.stopRequested === IS2.renderId)) {
        IS2._hudPhaseText = words;
        if (ph) ph.textContent = words;
      }
      if (typeof pr.eta_sec === 'number' && pr.eta_sec > 0) {
        IS2._hudEtaSec = pr.eta_sec;
      }
      else if (takes > sec + 2) IS2._hudEtaSec = takes - sec;                // as long as the last one took
      const srvPct = Number(pr.pct || 0);
      if (srvPct > IS2._hudServerPct) IS2._hudServerPct = srvPct;
      const targetPct = IS2._hudServerPct >= 15
        ? Math.min(97, IS2._hudServerPct)
        : Math.min(14.5, 4 + 10.5 * (1 - Math.exp(-sec / 16)));
      applyBar(targetPct, secStr, IS2._hudEtaSec);
    } catch (_) {}
  };
  if (pollProgress) pollOnce();
  IS2.progTimer = setInterval(() => {
    tick += 1;
    const sec = (Date.now() - (IS2._renderStartedAt || Date.now())) / 1000;
    const secStr = String(Math.floor(sec));
    if (!pollProgress) {
      // Smooth monotonic fill up to 92% for fast local neural ops (Split / Extract / Erase / Upscale)
      // Never lie "~1s left" once elapsed passes the short local estimate!
      const rem = sec < 5 ? Math.round(6 - sec) : null;
      applyBar(5 + 87 * (1 - Math.exp(-sec / 4.2)), secStr, rem);
    } else if (IS2._hudServerPct < 15) {
      // Gently advance 4%..14.5% during weight load / prompt prep without ever shooting to 99%
      applyBar(4 + 10.5 * (1 - Math.exp(-sec / 16)), secStr, IS2._hudEtaSec);
    } else {
      // Count down ETA smoothly between server step updates while holding honest step progress
      if (typeof IS2._hudEtaSec === 'number' && IS2._hudEtaSec > 1 && tick % 4 === 0) {
        IS2._hudEtaSec = Math.max(1, IS2._hudEtaSec - 1);
      }
      applyBar(IS2._hudPct, secStr, IS2._hudEtaSec);
    }
    if (pollProgress && tick % 2 === 0) pollOnce();
  }, 250);
}

function _is2StopLiveHud() {
  IS2.renderId = null;
  ['is2LiveStopBtn', 'is2StopBtn'].forEach((k) => { const b = _is2$(k); if (b) b.disabled = false; });
  if (IS2.progTimer) { clearInterval(IS2.progTimer); IS2.progTimer = 0; }
  IS2._hudPct = 0;
  IS2._hudServerPct = 0;
  const hud = _is2$('is2LiveHud');
  if (hud) hud.hidden = true;
  const dockProg = _is2$('is2DockProg');
  if (dockProg) dockProg.hidden = true;
  const genBtn = _is2$('is2GenBtn');
  if (genBtn) genBtn.classList.remove('is-busy');
  const genSpin = _is2$('is2GenSpin');
  if (genSpin) genSpin.hidden = true;
}

async function _is2CheckActiveRender() {
  if (IS2.busy || IS2.progTimer) return;
  try {
    const r = await fetch('/image/progress');
    if (!r.ok) return;
    const j = await r.json();
    const pr = j.progress || {};
    if (pr.active && !IS2.busy) {
      IS2.renderId = pr.render_id;
      IS2._attachedRemoteRender = true;
      _is2StartLiveHud(_is2ProgressWords(pr) || T('is2.js.live_rendering', 'Rendering…'), {
        rawTitle: true,
        showStop: true,
        pollProgress: true,
        elapsedOffset: Number(pr.elapsed_sec || 0),
        initPct: Number(pr.pct || 5),
      });
    }
  } catch (_) {}
}

async function is2HandleDroppedFiles(files, { target = 'canvas', spot = null } = {}) {
  const list = Array.from(files || []).filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|heic|heif|avif)$/i.test(f.name || ''));
  const none = () => _is2Toast(T('is2.err.no_picture', 'This file is not a picture. Use a JPG, PNG or HEIC file.'), { autoHideMs: 5200 });
  if (files && files.length && !list.length) none();
  for (const f of list) {
    // On its way from the disk it belongs to the project it was chosen for: that is left only when the picture stands in it.
    let coming = target === 'canvas';
    const isIn = () => { if (coming) IS2._arriving -= 1; coming = false; };
    if (coming) IS2._arriving = (IS2._arriving || 0) + 1;
    try {
      const path = await _is2UploadBlob(f, f.name);
      let meta = null;
      try {
        const mr = await fetch('/image/metadata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path }),
        });
        if (mr.ok) {
          const mj = await mr.json();
          if (mj.metadata && mj.metadata.found) meta = mj.metadata;
        }
      } catch (_) {}

      if (meta) {
        IS2.recallPending = { path, name: f.name, meta };
        const txt = _is2$('is2RecallText');
        if (txt) txt.textContent = T('is2.recall.made_here', 'This picture still knows how it was made.');
        // Dropped on the canvas it is there already.
        const add = _is2$('is2RecallCanvasBtn');
        if (add) add.hidden = target === 'canvas';
        const toast = _is2$('is2RecallToast');
        if (toast) toast.hidden = false;
        window.clearTimeout(IS2._recallTimer);
        IS2._recallTimer = window.setTimeout(() => { const el = _is2$('is2RecallToast'); if (el && !el.matches(':hover')) el.hidden = true; }, 7000);
      }

      if (target === 'pin_ref') {
        const pin = IS2.pins.find(p => p.id === IS2._pinRefTargetId);
        if (pin) {
          pin.refPath = path;
          pin.refName = String(f.name || '').replace(/\.[^.]+$/, '').slice(0, 22) || T('is2.pin.ref_lbl', 'Ref');
          pin.refUrl = _is2ThumbUrl(path);
          pin.refPickerOpen = false;
          is2RenderPins();
          is2SyncPromptContext();
        }
        IS2._pinRefTargetId = null;
      } else if (target === 'ref') {
        if (!IS2.refs.some(r => r.path === path)) {
          IS2.refs.push({ path, name: f.name, url: _is2ThumbUrl(path) });
        }
        is2SyncUI();
      } else {
        await _is2PhotoIn(path, f.name, { spot: list.length > 1 ? null : spot });
      }
    } catch (e) {
      if (e.message === 'HTTP 400') none(); else _is2Toast(T('is2.err.upload', 'Upload failed: {msg}', { msg: e.message }), { autoHideMs: 3500 });
    } finally { isIn(); }
  }
}

async function _is2RefreshToolsStatus() {
  try {
    const r = await fetch('/image/tools/status');
    if (!r.ok) return;
    const tv = await r.json();
    IS2.toolsStatus = tv;
    const tb = _is2$('is2ToolsBadge');
    const up = tv.upscale || {};
    const seg = tv.segment || {};
    const inp = tv.inpaint || {};
    if (tb) {
      const warm = tv.warm_workers || {};
      const warmAny = warm.ideogram46 || warm.h3image || warm.ph3image;
      tb.textContent = warmAny
        ? T('is2.tools.warm_ready', 'Warm worker active · MPS')
        : (seg.apple_vision_available ? T('is2.js.tools_vision_mps', 'Apple Vision ANE · MPS') : (up.mps_available ? T('is2.tools.mps_ready', 'Apple Silicon MPS') : T('is2.tools.cpu_ready', 'Local Ready')));
    }
    const setToolBtn = (id, ready) => {
      const el = _is2$(id);
      if (!el) return;
      el.textContent = ready ? T('is2.js.tool_ready', 'Ready ✓') : T('is2.js.tool_install', 'Install');
      el.disabled = !!ready;
      el.classList.toggle('is-ready', !!ready);
    };
    setToolBtn('is2InstallLamaBtn', !!inp.ready);
    setToolBtn('is2InstallSam2Btn', !!seg.sam2_ready);
    setToolBtn('is2InstallEsrganBtn', !!up.realesrgan_x2);
  } catch (_) {}
}

async function _is2ProjectPages() {
  const trees = [];
  try {
    let total;
    do {
      const r = await fetch('/image/tree?limit=100&offset=' + trees.length);
      const page = await r.json();
      if (!r.ok || !Array.isArray(page.trees)) throw new Error(page.error || ('HTTP ' + r.status));
      trees.push(...page.trees);
      total = page.total;
      if (!page.trees.length) break;
    } while (trees.length < total);
    IS2.libraryError = '';
    return { trees };
  } catch (e) {
    IS2.libraryError = e.message;
    _is2Toast(e.message, { autoHideMs: 6000 });
    is2SyncProjectBar();
    return null;
  }
}

async function is2RefreshLibrary() {
  // Its first answer takes seconds, for the server loads its engines to know. Nothing in the library needs it.
  _is2RefreshToolsStatus().then(() => is2SyncUI());
  try {
    const [libRes, engRes, treeRes, charRes, loraRes] = await Promise.allSettled([
      fetch('/library/images').then(r => r.ok ? r.json() : null),
      fetch('/image/engine_status').then(r => r.ok ? r.json() : null),
      _is2ProjectPages(),
      fetch('/characters').then(r => r.ok ? r.json() : null),
      fetch('/loras?exclude_characters=1').then(r => r.ok ? r.json() : null),
    ]);
    if (loraRes.status === 'fulfilled' && loraRes.value && Array.isArray(loraRes.value.user)) {
      IS2.availableLoras = loraRes.value.user.filter(l => l && l.path).slice(0, 24);
    }
    if (libRes.status === 'fulfilled' && libRes.value) {
      const imgs = Array.isArray(libRes.value.images) ? libRes.value.images : [];
      const _isScratchAsset = (p) => /(?:^|\/)(?:segment_mask|cutout_rgba|outpaint_mask|outpaint_base|pin_roi_ref|pin_ref_clean_\d+|pin_layer_\d+|inpaint_preclear|is2_mask|layer_\d+_(?:bg|obj|instance|home|background)|split_fg_mask|erased_object|extracted_(?:home|bg|object_rgba)|home_\d+)[^/]*\.png$/i.test(String(p || ''));
      const many = {};
      IS2.recentItems = imgs
        .filter(im => !_isScratchAsset(im.png_path || im.path))
        .map(im => ({ im }))
        // An evening of capturing one stage leaves a row of almost equal pictures: two of each project are enough here, all of them are in it.
        .filter(({ shot }) => { if (!shot) return true; many[shot.of] = (many[shot.of] || 0) + 1; return many[shot.of] < 3; })
        .slice(0, 16)
        .map(({ im, shot }) => ({
          path: im.png_path || im.path,
          says: shot ? shot.says : '',
          name: (im.prompt || String(im.png_path || '').split('/').pop() || T('is2.item.picture', 'Picture')).slice(0, 26),
          kind: im.width && im.height ? `${im.width}×${im.height}` : T('is2.item.recent', 'Recent'),
          url: _is2ThumbUrl(im.png_path || im.path),
        }))
        .filter(x => x.path);
    }
    const chars = [];
    if (charRes.status === 'fulfilled' && charRes.value) {
      const list = Array.isArray(charRes.value.characters) ? charRes.value.characters : (Array.isArray(charRes.value) ? charRes.value : []);
      for (const ch of list) {
        const picsRaw = Array.isArray(ch.pictures) ? ch.pictures.filter(Boolean) : [];
        const fallback = ch.sample_image_path || ch.sheet_image_path || ch.preview_path || ch.image_path || ch.cover_path || '';
        const pictures = picsRaw.length ? picsRaw.slice(0, 3) : (fallback ? [fallback] : []);
        if (!pictures.length) continue;
        const p = pictures[0];
        const parts = [T('is2.cast.char_tag', 'Character')];
        if (pictures.length > 1) parts.push(T('is2.cast.pics_n', '{n} pics', { n: pictures.length }));
        if (ch.has_voice) parts.push(T('is2.cast.voice_tag', 'Voice'));
        chars.push({
          path: p,
          paths: pictures,
          pictures,
          charId: ch.id || '',
          isCharacter: true,
          hasVoice: !!ch.has_voice,
          name: String(ch.name || ch.id || T('is2.cast.member', 'Cast')).slice(0, 26),
          kind: parts.join(' · '),
          url: ch.sample_image_url || _is2ThumbUrl(p),
        });
      }
    }
    IS2.savedCharacters = chars;
    // Never fake-fill the Characters tab with recent project renders — keep Video Characters and Recent strictly separated!
    IS2.castItems = chars;
    if (engRes.status === 'fulfilled' && engRes.value && typeof engRes.value === 'object') {
      IS2.engineStatus = Object.fromEntries((engRes.value.engines || []).map(row => [row.engine, row]));
      // If the user hasn't manually picked a model and either the current engine isn't fully ready
      // (missing weights OR missing family CLI) or a stronger multi-ref model is ready, auto-select it!
      if (!IS2._userPickedModel && (!_is2EngineReady(_is2ActiveTier().engine) || IS2.jobId === 'flux2')) {
        const readyPick = _is2PickReadyModel();
        if (readyPick) {
          IS2.jobId = readyPick.jobId;
          IS2.qualityKey = readyPick.qualityKey;
          is2SyncToForm();
        }
      }
    }
    if (treeRes.status === 'fulfilled' && treeRes.value && Array.isArray(treeRes.value.trees)) {
      IS2.projects = treeRes.value.trees;
      if (IS2.projects.length && !IS2.tree && !IS2.layers.length && !IS2._freshBlankProject) {
        // Back to where the work stopped: the list itself starts with the starred ones.
        const [treeId, nodeId] = _is2LastPlace();
        const last = IS2.projects.find(t => t.id === treeId);
        // What was changed in the last second went off as a version of its own: that one, not the one it was made from.
        const newer = last && (_is2Counted(last.id) ?? Infinity) < last.nodes.length;
        await is2OpenProject(last || IS2.projects.reduce((a, b) => ((b.updated_at || 0) > (a.updated_at || 0) ? b : a)), last && !newer ? nodeId : '');
      }
    }
    IS2._booted = true;
    is2SyncUI();
  } catch (_) { IS2._booted = true; }
}

// A project nobody named is called after its first picture. A camera's own numbering is no name.
// What cameras, phones and screenshots call their pictures: no name for a project.
const IS2_CAMERA_NAME = /^(?:img|dscn?|dscf|pxl|mvimg|gopr|image|photo|picture|screenshot|screen shot|cleanshot|whatsapp image|scene|untitled|original)(?:[\d\s.,:()]|at|on|am|pm|copy)*$/i;

// The camera's number is no name, and "Original" was the name of every such project: the day and the time tell them apart.
function _is2DatedTitle(when = new Date()) {
  let said = '';
  try { said = when.toLocaleString(document.documentElement.lang || undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { said = when.toLocaleString(); }
  return T('is2.project.dated', 'Project {when}', { when: said });
}

function _is2PictureTitle(name) {
  const clean = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\p{L}{3}/u.test(clean) || IS2_CAMERA_NAME.test(clean)) return '';
  return (clean[0].toUpperCase() + clean.slice(1)).slice(0, 60);
}

// Which project was open here, and at which version: [tree, node].
function _is2LastPlace() {
  try { return (localStorage.getItem('is2_last_project') || '').split(' '); } catch (_) { return []; }
}

function _is2KeepPlace() {
  const here = IS2.tree && IS2.tree.id ? `${IS2.tree.id} ${IS2.activeNodeId || ''}` : '';
  if (!here || here === IS2._lastPlace) return;
  IS2._lastPlace = here;
  try {
    localStorage.setItem('is2_last_project', here);
    const all = JSON.parse(localStorage.getItem('is2_last_versions') || '{}');
    delete all[IS2.tree.id];
    all[IS2.tree.id] = [IS2.activeNodeId || '', (IS2.tree.nodes || []).length];
    Object.keys(all).slice(0, -60).forEach(k => delete all[k]);
    localStorage.setItem('is2_last_versions', JSON.stringify(all));
  } catch (_) {}
}

// How many versions this project had when this Mac last looked at it.
function _is2Counted(id) {
  try { return (JSON.parse(localStorage.getItem('is2_last_versions') || '{}')[id] || [])[1]; } catch (_) { return; }
}

// The version somebody was in when they left this project, unless a newer one was made since.
function _is2LastVersion(tree) {
  try {
    const [id, count] = JSON.parse(localStorage.getItem('is2_last_versions') || '{}')[tree.id] || [];
    return tree.nodes.length <= count ? tree.nodes.find(n => n.id === id) : null;
  } catch (_) { return null; }
}

function _is2UpsertProjectList(tree) {
  if (!tree || !tree.id) return;
  const rest = (IS2.projects || []).filter(t => t.id !== tree.id);
  IS2.projects = [tree, ...rest];
}

function is2SyncProjectBar() {
  _is2KeepPlace();
  const cnt = _is2$('is2ProjectsCount');
  if (cnt) cnt.textContent = String((IS2.projects || []).length);
  const nameInp = _is2$('is2ProjectName');
  const activeName = IS2._nextName ? IS2._nextName.name : IS2.draftProjectName || IS2.tree?.name || '';
  if (nameInp && document.activeElement !== nameInp) {
    nameInp.value = activeName;
  }
  const st = _is2$('is2ProjectStatus');
  if (st) {
    st.title = IS2.saveError || IS2.libraryError || '';
    const nLayers = (IS2.layers || []).length;
    if (IS2.saveError || IS2.libraryError) {
      st.textContent = T('editor.not_saved_2', 'NOT SAVED') + ' · ' + (IS2.saveError || IS2.libraryError);
    } else if (IS2.savingProject) {
      st.textContent = T('is2.proj.saving', 'Saving…');
    } else if (nLayers > 0) {
      const lTxt = nLayers === 1
        ? T('is2.proj.layer_1', '1 layer')
        : T('is2.proj.layers_n', '{n} layers', { n: nLayers });
      st.textContent = IS2.tree
        ? T('is2.proj.saved_status', '{layers} · Saved', { layers: lTxt })
        : lTxt;
    } else {
      st.textContent = IS2.switching || !IS2._booted ? T('is2.proj.opening', 'Opening…') : T('is2.proj.blank_status', 'New blank project');
    }
  }
  const hasArt = (IS2.layers || []).length > 0;
  const fk = _is2$('is2ForkMenuBtn');
  const sv = _is2$('is2SaveSnapBtn');
  if (fk) fk.disabled = !hasArt;
  if (sv) sv.disabled = !hasArt;
}

// The names the app gave are told in the language of today, a name somebody wrote stays as it is.
function _is2VersionName(n) {
  if (n.op === 'open' && !(n.layers || []).length) return T('is2.tree.photo', 'The photo');
  return n.label || '';
}

function _is2ScheduleAutoSave() {
  if (IS2.autoSaveTimer) clearTimeout(IS2.autoSaveTimer);
  IS2.autoSaveTimer = 0;
  if (!IS2.layers?.length) {
    IS2.savingProject = false;
    is2SyncProjectBar();
    return;
  }
  IS2.savingProject = true;
  is2SyncProjectBar();
  const save = () => {
    IS2.autoSaveTimer = 0;
    _is2SaveNow();
  };
  IS2.autoSaveTimer = setTimeout(save, 850);
}

// The stage as it was made stays a version of its own: the first change to it is saved as the next one, whoever asks for the saving.
function _is2SaveNow(op = 'layers') {
  const own = !IS2.lent && IS2._ownVersion === IS2.documentId;
  if (!IS2.lent) IS2._ownVersion = null;                                    // a borrowed view is not saved, and is nobody's change
  return _is2SaveLayeredSnapshot(own ? T('is2.js.my_stage', 'Your changes') : null, { op, updateActive: !own });
}

// A version somebody saved stays as it was then. What is changed from here on is the next one.
async function _is2SaveVersion() {
  if (!IS2.layers.length) return;
  const saved = _is2SaveLayeredSnapshot(T('is2.tree.snapshot', 'Version snapshot'), { op: 'saved', updateActive: false });
  IS2._ownVersion = IS2.documentId;
  if (await saved) _is2Toast(T('is2.status.branched', 'Saved version with all layers in History & Forks'), { autoHideMs: 2400 });
}

// This version is worked in now, in the state it has at this moment.
function _is2InVersion(node) {
  IS2.activeNodeId = node.id;
  if (node.op === 'saved') IS2._ownVersion = IS2.documentId;
  IS2._movedTo?.delete(node.id);                                        // what is changed in it from here on belongs into it, not into the version split off before
  (IS2._seenRev ||= new Map()).set(node.id, node.rev || 0);
}

let _is2OnceAt = -1e4;
function _is2Once(e) {
  const now = performance.now(), b = e.target.closest && e.target.closest('button');
  if (e.detail > 1 && now - _is2OnceAt < 450) { if (e.type === 'click') _is2OnceAt = now; e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (e.type === 'click' && b && b.matches('.is2-proj-act, .is2-proj-gallery-btn, #is2AddTextBtn, #is2BranchBtn, #is2QbMoreBtn, [data-is2-once]')) _is2OnceAt = now;
}
['click', 'dblclick'].forEach(type => document.addEventListener(type, _is2Once, true));

// Two windows on one project are told apart by this.
const IS2_WINDOW = Math.random().toString(36).slice(2, 12);

function _is2SaveLeaving() {
  if (IS2.lent) return true;                                                // that view is only borrowed: the person's own was saved before it
  if (!(IS2.autoSaveTimer || IS2.savingProject) || !IS2.layers.length || !IS2.tree || !IS2.tree.id || !IS2.activeNodeId) return true;
  const own = IS2._ownVersion === IS2.documentId, way = IS2._newVersion && IS2._newVersion.doc === IS2.documentId ? IS2._newVersion : null, base = IS2.layers.find(l => l.isBase && l.path);
  const body = { op: 'layers', tree_id: IS2.tree.id, width: IS2.natW, height: IS2.natH, aspect: IS2.aspect, layers: _is2SerializeLayers() };
  if (own || (way && !way.id)) Object.assign(body, { label: T('is2.js.my_stage', 'Your changes'), parent_id: IS2.activeNodeId, path: base ? base.path : '' });
  else {
    body.update_node_id = (way && way.id) || IS2.activeNodeId;
    Object.assign(body, { window: IS2_WINDOW, seen: IS2._seenRev?.get(body.update_node_id) ?? null, label: T('is2.js.my_stage', 'Your changes') });
  }
  if (own && way) return false;
  return navigator.sendBeacon('/image/tree', new Blob([JSON.stringify(body)], { type: 'application/json' }));
}

async function _is2CanLeave() {
  if (IS2.busy || IS2.switching) return false;
  const doc = IS2.documentId;
  let pending;
  do {
    if (IS2.autoSaveTimer) _is2SaveNow();
    pending = IS2.saveTail;
    await pending;
  } while (IS2.autoSaveTimer || pending !== IS2.saveTail);
  if (doc !== IS2.documentId || IS2.switching || IS2.busy) return false;
  if (!IS2.saveError) return true;
  if (IS2.agent) return false;      // work that is not saved is only put away by a person
  const discard = document.querySelector('[data-i18n="sbeRecover.discard"]').textContent;
  return window.confirm(T('editor.not_saved_2', 'NOT SAVED') + ' · ' + IS2.saveError + '\n'
    + discard + ' ' + T('editor.unsaved_changes', 'unsaved changes') + '?');
}

function _is2ResetDocument() {
  IS2._ownVersion = null;
  _is2Toast('');
  IS2.documentId++;
  IS2.savingProject = false;
  IS2.saveError = '';
  IS2.natW = 1344;
  IS2.natH = 768;
  IS2.aspect = IS2.aspectPick;
  const asp = _is2$('imgStudioAspect');
  if (asp) asp.value = IS2.aspect;
  IS2.activeTakeIdx = 0;
  IS2.recallPending = null;
  IS2.peekingBefore = false;
  IS2.tree = null;
  IS2.draftProjectName = '';
  IS2.activeNodeId = null;
  IS2.beforeNodeId = null;
  IS2.layers = [];
  _is2SetSelectedLayers([]);
  IS2.layerUndo = [];
  IS2.layerRedo = [];
  IS2.takes = [];
  IS2.pins = [];
  IS2.refs = [];
  IS2._lost = [];
  IS2.segPoints = [];
  IS2.compare = false;
  IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  IS2._blur = null;
  is2ClearMask();
  IS2.maskHistory = [];
  IS2.maskRedo = [];
  IS2.tool = 'move';
}

// Pressed while somebody is just brought in: it happens as soon as they are. false: it takes too long, or something else was pressed since,
// and then that is what happens.
async function _is2WhenFree() {
  const mine = IS2._leaving = (IS2._leaving || 0) + 1, busy = () => IS2.busy || IS2._arriving > 0 ;
  if (!busy()) return true;
  _is2Toast(T('is2.proj.moment', 'One moment, this is finished first…'), { busy: true });
  for (let i = 1; i < 100 && busy(); i++) {
    await new Promise(ok => setTimeout(ok, 200));
    if (mine !== IS2._leaving) return false;
    if (i % 8 === 1) _is2Toast(T('is2.proj.moment', 'One moment, this is finished first…'), { busy: true });
  }
  if (!busy()) { _is2Toast(''); return true; }
  _is2Toast(T('is2.proj.still', 'Something is still being drawn. Stop it, or wait until it is there.'), { autoHideMs: 9000 });
  return false;
}

async function is2NewProject({ name = '' } = {}) {
  if (!(await _is2WhenFree())) return;
  // The old project may still be saving. What is typed into the field from here on names the new one: the old one was renamed.
  const next = IS2._nextName = { name };
  is2SyncProjectBar();
  const go = IS2.switching || await _is2CanLeave();
  if (IS2._nextName === next) IS2._nextName = null;
  if (!go) { is2SyncProjectBar(); return; }
  IS2.switching = false;
  _is2ResetDocument();
  IS2.draftProjectName = next.name;
  IS2._freshBlankProject = true;
  const pm = _is2$('is2ProjectsModal');
  if (pm) pm.hidden = true;
  const fp = _is2$('is2ForkPopover');
  if (fp) fp.hidden = true;
  is2SyncUI();
  _is2Toast(T('is2.proj.blank_status', 'New blank project'), { autoHideMs: 3200 });
}

// The list may be from before somebody worked on the project in another window: what is saved now is opened.
async function _is2AsSaved(tree) {
  if (!tree?.id || !tree.updated_at) return tree;
  try {
    const r = await fetch('/image/tree?id=' + encodeURIComponent(tree.id)), j = await r.json();
    return r.ok && j.tree?.nodes?.length ? j.tree : tree;
  } catch (_) { return tree; }
}

// Back at a window whose project was changed in another one meanwhile: it shows what is saved, unless something here is not saved yet.
async function _is2CatchUp() {
  const doc = IS2.documentId, id = IS2.activeNodeId, there = () => !IS2.busy && !IS2.switching && !IS2.lent && !IS2.draggingLayer && !IS2.autoSaveTimer && !IS2.saveError;
  if (!IS2.tree?.id || !id || !IS2.layers.length || !there()) return false;
  await IS2.saveTail;
  const tree = await _is2AsSaved(IS2.tree), node = (tree.nodes || []).find(n => n.id === id);
  if (doc !== IS2.documentId || id !== IS2.activeNodeId || !there() || !node || (Number(node.rev) || 0) <= _is2SeenRev(id)) return false;
  return is2OpenProject(tree, id);
}

async function is2OpenProject(tree, versionId = '') {
  if (!tree?.nodes?.length || !(await _is2WhenFree()) || !(await _is2CanLeave())) return false;
  if (IS2.switching) return false;
  IS2.switching = true;
  let openDoc = 0;
  try {
    // A save may have returned a fresher copy while the gallery was open.
    if (tree.id === IS2.tree?.id) tree = IS2.tree;
    tree = await _is2AsSaved(tree);
    const node = tree.nodes.find(n => n.id === versionId) || _is2LastVersion(tree) || tree.nodes[tree.nodes.length - 1];
    _is2ResetDocument();
    openDoc = IS2.documentId;
    IS2._freshBlankProject = false;
    IS2.tree = tree;
    IS2.draftProjectName = tree.name || '';
    IS2.beforeNodeId = tree.nodes[0].id;
    _is2InVersion(node);
    const pm = _is2$('is2ProjectsModal');
    if (pm) pm.hidden = true;
    await is2RestoreLayeredDocument(node, openDoc);
    if (openDoc !== IS2.documentId) return false;
    // Imported and older versions may lack a prompt. Keep the current draft in that case.
    const input = _is2$('is2PromptInput');
    if (input && typeof node.prompt === 'string' && node.prompt.trim()) input.value = node.prompt;
    is2SyncUI();
    return true;
  } catch (e) {
    if (openDoc === IS2.documentId) {
      _is2Toast(e.message, { autoHideMs: 5000 });
      is2SyncUI();
    }
    return false;
  } finally {
    if (openDoc === IS2.documentId) IS2.switching = false;
  }
}

async function is2RenameActiveProject(newName) {
  const clean = String(newName || '').trim().slice(0, 60);
  if (!clean) return;
  if (IS2._nextName) { IS2._nextName.name = clean; return; }
  IS2.draftProjectName = clean;
  if (!IS2.tree || !IS2.tree.id) {
    is2SyncProjectBar();
    return;
  }
  if (IS2.tree.name === clean) return;
  const treeId = IS2.tree.id;
  await IS2.saveTail;
  if (IS2.tree?.id !== treeId) return;
  try {
    const r = await fetch('/image/project/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tree_id: IS2.tree.id, name: clean }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    if (IS2.tree?.id === treeId) {
      IS2.tree.name = clean;
      _is2UpsertProjectList(IS2.tree);
      is2SyncProjectBar();
      _is2Toast(T('is2.proj.renamed', 'Project renamed to "{name}"', { name: clean }), { autoHideMs: 2200 });
    }
  } catch (e) {
    if (IS2.tree?.id === treeId) IS2.saveError = e.message;
    is2SyncProjectBar();
  }
}

async function is2ForkVersion(fromNodeId = null) {
  const fp = _is2$('is2ForkPopover');
  if (fp) fp.hidden = true;
  if (!IS2.layers.length) return;
  const nodes = (IS2.tree && Array.isArray(IS2.tree.nodes)) ? IS2.tree.nodes : [];
  const parentId = fromNodeId || IS2.activeNodeId || (nodes.length ? nodes[nodes.length - 1].id : '');
  const parentNode = nodes.find(n => n.id === parentId) || null;
  if (fromNodeId && parentNode && fromNodeId !== IS2.activeNodeId) {
    if (!(await is2OpenProject(IS2.tree, parentNode.id))) return;
  }
  const lbl = parentNode
    ? T('is2.proj.fork_ver_lbl', 'Fork from {v}', { v: parentNode.ver })
    : T('is2.proj.fork_ver_default', 'Forked version');
  if (!(await _is2SaveLayeredSnapshot(lbl, { op: 'branch', updateActive: false, parentIdOverride: parentId }))) return;
  if (parentId) IS2.beforeNodeId = parentId;
  is2SyncUI();
  _is2Toast(T('is2.proj.forked_ver_toast', 'Forked new version in History & Forks — press \\ anytime to compare'), { autoHideMs: 3200 });
}

async function is2ForkAsNewProject(sourceTreeId = null, sourceNodeId = null) {
  const fp = _is2$('is2ForkPopover');
  if (fp) fp.hidden = true;
  try {
    if (IS2.autoSaveTimer) _is2SaveNow();
    await IS2.saveTail;
    const doc = IS2.documentId;
    const isCurrent = !sourceTreeId || (IS2.tree && sourceTreeId === IS2.tree.id);
    const body = {
      tree_id: sourceTreeId || (IS2.tree ? IS2.tree.id : ''),
      node_id: sourceNodeId || (isCurrent ? (IS2.activeNodeId || '') : ''),
    };
    if (isCurrent && (!sourceNodeId || sourceNodeId === IS2.activeNodeId) && IS2.layers.length) {
      body.layers = _is2SerializeLayers();
      body.width = IS2.natW || 0;
      body.height = IS2.natH || 0;
      body.path = await _is2ExportCompositePath();
    }
    const r = await fetch('/image/project/fork', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok || !j.ok || !j.tree) throw new Error(j.error || ('HTTP ' + r.status));
    if (Array.isArray(j.trees)) IS2.projects = j.trees;
    else _is2UpsertProjectList(j.tree);
    if (doc !== IS2.documentId || !(await is2OpenProject(j.tree))) return;
    _is2Toast(T('is2.proj.forked_proj_toast', 'Forked into new project "{name}" with all layers intact', { name: j.tree.name }), { autoHideMs: 3400 });
  } catch (e) {
    _is2Toast(T('is2.proj.fork_err', 'Could not fork project: {msg}', { msg: e.message }), { autoHideMs: 3600 });
  }
}

async function is2DeleteProject(treeId) {
  if (!treeId || (IS2.tree?.id === treeId && !(await _is2CanLeave()))) return;
  const gone = (IS2.projects || []).find(t => t.id === treeId);
  try {
    const r = await fetch('/image/project/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tree_id: treeId }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    IS2.projects = Array.isArray(j.trees) ? j.trees : IS2.projects.filter(t => t.id !== treeId);
    // Its place stays, with the way back in it: nothing slides under the pointer, and one press undoes the press.
    if (gone) (IS2.projGone = IS2.projGone || new Map()).set(treeId, gone);
    if (IS2.tree && IS2.tree.id === treeId) {
      _is2ResetDocument();
      if (IS2.projects.length) await is2OpenProject(IS2.projects[0]);
      else await is2NewProject();
    }
    is2RenderProjectsModal();
    is2SyncProjectBar();
  } catch (e) {
    _is2Toast(e.message, { autoHideMs: 5000 });
  }
}

async function _is2BringBackProject(treeId) {
  try {
    const r = await fetch('/image/project/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tree_id: treeId, back: true }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    const was = IS2.projGone.get(treeId);
    IS2.projGone.delete(treeId);
    if (was && !IS2.projects.some(t => t.id === treeId)) IS2.projects.push(was);
    is2RenderProjectsModal();
    is2SyncProjectBar();
  } catch (e) {
    _is2Toast(e.message, { autoHideMs: 5000 });
  }
}

function _is2RelTime(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Math.round(Date.now() / 1000 - Number(ts)));
  if (diff < 60) return T('is2.proj.just_now', 'just now');
  if (diff < 3600) return T('is2.proj.mins_ago', '{m}m ago', { m: Math.round(diff / 60) });
  if (diff < 86400) return T('is2.proj.hrs_ago', '{h}h ago', { h: Math.round(diff / 3600) });
  return T('is2.proj.days_ago', '{d}d ago', { d: Math.round(diff / 86400) });
}

async function is2ToggleStarProject(treeId) {
  const proj = (IS2.projects || []).find(t => t.id === treeId);
  if (!proj) return;
  const next = !proj.starred;
  proj.starred = next;
  is2RenderProjectsModal();
  try {
    const r = await fetch('/image/project/star', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tree_id: treeId, starred: next }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    if (IS2.tree?.id === treeId) IS2.tree.starred = next;
  } catch (e) {
    proj.starred = !next;
    is2RenderProjectsModal();
    _is2Toast(e.message, { autoHideMs: 5000 });
  }
}

function is2RenderProjectsModal() {
  const grid = _is2$('is2ProjectsGrid');
  const foot = _is2$('is2ProjectsFooter');
  const footMeta = _is2$('is2ProjectsFootMeta');
  if (!grid) return;
  grid.classList.toggle('is-list', IS2.projView === 'list');

  const newCardLbl = _is2Esc(T('is2.proj.new_card_title', 'New Project'));
  const newCardSub = _is2Esc(T('is2.proj.new_card_sub', 'Start a fresh blank canvas'));
  const activeBadge = _is2Esc(T('is2.proj.open_now', 'Open now'));
  const openBtnLbl = _is2Esc(T('is2.proj.open_btn', 'Open'));
  const forkBtnLbl = _is2Esc(T('is2.proj.fork_short', 'Fork'));
  const delTitle = _is2Esc(T('is2.proj.del_title', 'Remove project from list (keeps PNG files on disk)'));
  const starTitle = _is2Esc(T('is2.proj.star_title', 'Star / pin project to top'));

  const q = (IS2.projQuery || '').trim().toLowerCase();
  const gone = IS2.projGone || new Map();
  let filtered = [...(IS2.projects || []), ...[...gone.values()].filter(t => !(IS2.projects || []).some(q => q.id === t.id))].filter(t => {
    const nodes = Array.isArray(t.nodes) ? t.nodes : [];
    const last = nodes[nodes.length - 1] || {};
    const lcnt = Array.isArray(last.layers) ? last.layers.length : (last.path ? 1 : 0);
    if (IS2.projFilter === 'starred' && !t.starred) return false;
    if (IS2.projFilter === 'layered' && lcnt < 2) return false;
    if (q) {
      const hay = [
        t.name || '',
        last.label || '',
        ...nodes.map(n => `${n.label || ''} ${n.prompt || ''}`),
        ...(Array.isArray(last.layers) ? last.layers.map(l => `${l.name || ''} ${l.text || ''}`) : []),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Sort (starred projects always float cleanly to top unless sorting A–Z)
  filtered = filtered.slice().sort((a, b) => {
    if (IS2.projSort === 'name') {
      return String(a.name || '').localeCompare(String(b.name || ''));
    }
    const sa = a.starred ? 1 : 0;
    const sb = b.starred ? 1 : 0;
    if (sa !== sb) return sb - sa;
    const key = IS2.projSort === 'created' ? 'created_at' : 'updated_at';
    return Number(b[key] || 0) - Number(a[key] || 0);
  });

  const totalMatches = filtered.length;
  const shown = filtered.slice(0, IS2.projPageLimit || 24);

  const cards = [];
  if (!q && IS2.projFilter === 'all') {
    cards.push(`
      <div class="is2-proj-card is-new-card" data-is2-pnew="1">
        <div class="is2-proj-new-plus">+</div>
        <strong>${newCardLbl}</strong>
        <span style="font-size:11px;">${newCardSub}</span>
      </div>
    `);
  }

  if (!shown.length && (q || IS2.projFilter !== 'all')) {
    cards.push(`<div class="is2-empty-note" style="grid-column:1/-1;padding:28px 16px;">${_is2Esc(T('is2.proj.no_matches', 'No matching projects — try a different search or clear the filter.'))}</div>`);
  }

  for (const t of shown) {
    const nodes = Array.isArray(t.nodes) ? t.nodes : [];
    const last = nodes[nodes.length - 1] || {};
    const lcnt = Array.isArray(last.layers) ? last.layers.length : (last.path ? 1 : 0);
    const isAct = IS2.tree && IS2.tree.id === t.id;
    const isStar = !!t.starred;
    const pname = t.name || last.label || T('is2.proj.untitled_js', 'Untitled Project');
    const lPart = lcnt === 1 ? T('is2.proj.card_1l', '1 layer') : T('is2.proj.card_nl', '{l} layers', { l: lcnt });
    const vPart = nodes.length === 1 ? T('is2.proj.card_1v', '1 version') : T('is2.proj.card_nv', '{v} versions', { v: nodes.length });
    const metaLeft = `${lPart} · ${vPart}`;
    if (gone.has(t.id) && !(IS2.projects || []).some(q => q.id === t.id)) {
      cards.push(`<div class="is2-proj-card is-gone" data-is2-pgone="${_is2Esc(t.id)}"><span>${_is2Esc(T('is2.proj.gone', '"{name}" is deleted', { name: pname }))}</span><button type="button" class="is2-proj-card-btn">${_is2Esc(T('is2.cast.undo', 'Undo'))}</button></div>`);
      continue;
    }
    cards.push(`
      <div class="is2-proj-card ${isAct ? 'active' : ''}" data-is2-pid="${_is2Esc(t.id)}">
        <div class="is2-proj-card-thumb">
          ${last.path ? `<img src="${_is2Esc(_is2ThumbUrl(last.path))}" alt="" loading="lazy" decoding="async">` : ''}
          ${isAct ? `<span class="is2-proj-badge">${activeBadge}</span>` : ''}
          <button type="button" class="is2-proj-star-btn ${isStar ? 'is-on' : ''}" data-is2-pact="star" title="${starTitle}">${isStar ? '★' : '☆'}</button>
        </div>
        <div class="is2-proj-card-body">
          <div class="is2-proj-card-title">${isStar && IS2.projView === 'list' ? '★ ' : ''}${_is2Esc(pname)}</div>
          <div class="is2-proj-card-meta">
            <span>${_is2Esc(metaLeft)}</span>
            <span>${_is2Esc(_is2RelTime(t.updated_at))}</span>
          </div>
          <div class="is2-proj-card-acts">
            ${IS2.projView === 'list' ? `<button type="button" class="is2-proj-card-btn" data-is2-pact="star" title="${starTitle}">${isStar ? '★' : '☆'}</button>` : ''}
            <button type="button" class="is2-proj-card-btn" data-is2-pact="open">${openBtnLbl}</button>
            <button type="button" class="is2-proj-card-btn" data-is2-pact="fork">⑂ ${forkBtnLbl}</button>
            <button type="button" class="is2-proj-card-btn is-del" data-is2-pact="del" title="${delTitle}">✕</button>
          </div>
        </div>
      </div>
    `);
  }
  grid.innerHTML = cards.join('');
  if (foot) {
    const hasMore = shown.length < totalMatches;
    foot.hidden = !hasMore && totalMatches <= 24;
    if (footMeta) {
      footMeta.textContent = T('is2.proj.showing_n', 'Showing {s} of {t} projects', { s: shown.length, t: totalMatches });
    }
    const moreBtn = _is2$('is2ProjectsLoadMore');
    if (moreBtn) moreBtn.hidden = !hasMore;
  }

  grid.querySelector('[data-is2-pnew]')?.addEventListener('click', () => is2NewProject());
  grid.querySelectorAll('[data-is2-pgone] button').forEach(b => b.addEventListener('click', () => _is2BringBackProject(b.parentElement.dataset.is2Pgone)));
  grid.querySelectorAll('[data-is2-pid]').forEach(card => {
    card.addEventListener('click', (e) => {
      const tid = card.dataset.is2Pid;
      const proj = (IS2.projects || []).find(x => x.id === tid);
      if (!proj) return;
      const btn = e.target.closest('[data-is2-pact]');
      const act = btn ? btn.dataset.is2Pact : 'open';
      if (act === 'del') is2DeleteProject(tid);
      else if (act === 'star') is2ToggleStarProject(tid);
      else if (act === 'fork') is2ForkAsNewProject(tid);
      else is2OpenProject(proj);
    });
  });
}

async function is2OpenProjectsGallery() {
  const m = _is2$('is2ProjectsModal');
  if (!m) return;
  IS2.projPageLimit = 24;
  IS2.projGone = new Map();
  const gallery = await _is2ProjectPages();
  if (!gallery) return;
  IS2.projects = gallery.trees;
  is2RenderProjectsModal();
  m.hidden = false;
  setTimeout(() => { _is2$('is2ProjSearch')?.focus(); }, 30);
}

// A layer whose picture could not be opened keeps its place in the project: saved without it, it was gone for good.
function _is2WithLost(list) {
  const all = [...list];
  (IS2._lost || []).forEach(q => all.splice(Math.min(q.at, all.length), 0, q.spec));
  return all;
}

// What a layer brings along that this page has no use for: a project made with an add-on goes back with all of it, also from here.
const IS2_LAYER_KNOWN = new Set(['type', 'name', 'isBase', 'path', 'x', 'y', 'w', 'h', 'visible', 'rgba', 'flipX', 'flipY', 'locked', 'rot', 'behind', 'home', 'characterId', 'adj', 'opacity', 'blend', 'text', 'font', 'size', 'color']);
function _is2KeptOf(s) {
  const kept = Object.fromEntries(Object.entries(s).filter(([k]) => !IS2_LAYER_KNOWN.has(k)));
  return Object.keys(kept).length ? { kept } : {};
}

// Some of that names another layer by its place in the list. Layers come, go and change places here: who is meant is kept, not the number.
const IS2_KEPT_PLACES = [['gaze', 'target'], ['lens', 'focus']];
function _is2KeepWho(l, spec, placed, lost) {
  for (const [k, n] of placed.length === spec.length ? IS2_KEPT_PLACES : []) {
    const at = l.kept && l.kept[k] && l.kept[k][n];
    if (Number.isInteger(at)) l.keptWho = { ...(l.keptWho || {}), [k]: placed[at] ? placed[at].id : lost.find(q => q.at === at) || null };
  }
}
function _is2KeptNow(l, ones) {
  const kept = { ...(l.kept || {}) };
  for (const [k, n] of l.keptWho ? IS2_KEPT_PLACES : []) {
    if (!(k in l.keptWho) || !kept[k]) continue;
    const all = [...ones], who = l.keptWho[k], { [n]: _was, ...rest } = kept[k];
    (IS2._lost || []).forEach(q => all.splice(Math.min(q.at, all.length), 0, q));
    const at = who ? all.findIndex(q => q === who || q.id === who) : -1;
    kept[k] = at < 0 ? rest : { ...rest, [n]: at };
  }
  return kept;
}

function _is2SerializeLayers(of = null) {
  return _is2WithLost((of || IS2.layers || []).map((l, _i, ones) => ({
    ..._is2KeptNow(l, ones),
    type: l.type || 'img',
    name: l.name || '',
    isBase: !!l.isBase,
    path: l.path || '',
    x: typeof l.x === 'number' ? Number(l.x.toFixed(4)) : 0,
    y: typeof l.y === 'number' ? Number(l.y.toFixed(4)) : 0,
    w: typeof l.w === 'number' ? Number(l.w.toFixed(4)) : 1,
    h: typeof l.h === 'number' ? Number(l.h.toFixed(4)) : 1,
    visible: l.visible !== false,
    rgba: !!l.rgba,
    flipX: !!l.flipX,
    flipY: !!l.flipY,
    locked: !!l.locked,
    rot: Number(l.rot || 0) || 0,
    ...(l.isBase && l.behind ? { behind: { ...l.behind, angle: Number(l.behind.angle || 0) } } : {}),
    ...(l.home ? { home: { ...l.home } } : {}),
    ...(l.characterId ? { characterId: l.characterId } : {}),
    ...(l.adj ? { adj: _is2LayerAdj(l) } : {}),
    opacity: typeof l.opacity === 'number' ? Number(l.opacity.toFixed(3)) : 1,
    blend: l.blend || 'source-over',
    ...(l.type === 'text' ? {
      text: l.text || '',
      font: l.font || 'display',
      size: typeof l.size === 'number' ? l.size : 0.11,
      color: l.color || '#F4F4F5',
    } : {}),
  })));
}

// Two windows on one project: each of them saves what it shows. Every save of a version is counted, and says which one it knows. Another
// window has saved since: its work stays, and what is on this stage becomes a version of its own beside it.
const _is2SeenRev = (id) => (IS2._seenRev?.has(id) ? IS2._seenRev.get(id) : Number(((IS2.tree?.nodes || []).find(n => n.id === id) || {}).rev) || 0);
function _is2KnowRev(node) { if (node && node.id) (IS2._seenRev ||= new Map()).set(node.id, Number(node.rev) || 0); }

function _is2SaveLayeredSnapshot(label, { op = 'layers', updateActive = false, parentIdOverride = '' } = {}) {
  clearTimeout(IS2.autoSaveTimer);
  IS2.autoSaveTimer = 0;
  if (!IS2.layers.length) return Promise.resolve(false);
  // The view on the stage is only borrowed for a photograph and goes back right after it. Saved over the person's own, a window
  // that was closed just then opened again with the camera at somebody's nose and the others hidden.
  if (IS2.lent && updateActive) {
    IS2.savingProject = false;
    is2SyncProjectBar();
    return true;
  }
  const doc = IS2.documentId;
  const rev = ++IS2.saveRevision;
  const nodeId = IS2.activeNodeId, seen = IS2._seenRev ||= new Map();
  // A new version is still on its way: what is changed meanwhile belongs to it. Written to the one before, it took the place of the photo.
  const onItsWay = nodeId && IS2._newVersion && IS2._newVersion.from === nodeId && IS2._newVersion.doc === doc ? IS2._newVersion : null;
  const mine = updateActive && nodeId ? null : (IS2._newVersion = { doc, from: nodeId, id: '' });
  if (mine) IS2._ownVersion = null;                                         // this is that next version, whoever asked for it
  const body = {
    label: label || T('is2.js.layered_comp', 'Layered Composition'), op,
    tree_id: IS2.tree?.id || '', parent_id: parentIdOverride || nodeId || '',
    project_name: IS2.draftProjectName || IS2.tree?.name || _is2PictureTitle((IS2.layers.find(l => l.isBase) || {}).name) || _is2DatedTitle(),
    width: IS2.natW, height: IS2.natH, aspect: IS2.aspect,
    rgba: IS2.layers.some(l => l.isBase && l.rgba),
    layers: _is2SerializeLayers(),
  };
  if (updateActive && body.tree_id && nodeId) body.update_node_id = nodeId;
  // The picture is painted later, from the stage as it is now: the person may move on at once.
  const stage = { layers: _is2CloneLayerState().layers };
  IS2.savingProject = true;
  is2SyncProjectBar();
  IS2.saveTail = IS2.saveTail.then(async () => {
    try {
      if (doc !== IS2.documentId) return false;
      // Two edits may arrive before the first save creates the project.
      if (!body.tree_id && IS2.tree) {
        body.tree_id = IS2.tree.id;
        body.parent_id = IS2.activeNodeId;
        if (updateActive) body.update_node_id = IS2.activeNodeId;
      }
      if (onItsWay) {
        if (!parentIdOverride) body.parent_id = onItsWay.id || nodeId;
        if (updateActive) body.update_node_id = onItsWay.id;      // it could not be saved: then this one is that version
      }
      body.path = await _is2ExportCompositePath({ layers: stage.layers, stage, hd: false, width: body.width, height: body.height, wait: false });
      if (!body.path) body.path = body.layers.find(l => l.path)?.path;
      if (!body.path) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
      // What another window saved into this version meanwhile stays there: then this becomes a version of its own.
      if (body.update_node_id) {
        body.update_node_id = (IS2._movedTo ||= new Map()).get(body.update_node_id) || body.update_node_id;
        Object.assign(body, { window: IS2_WINDOW, seen: seen.get(body.update_node_id) ?? null, label: T('is2.js.my_stage', 'Your changes') });
      } else body.window = IS2_WINDOW;
      const r = await fetch('/image/tree', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok || !j.tree || !j.node) throw new Error(j.error || ('HTTP ' + r.status));
      seen.set(j.node.id, j.node.rev || 0);
      if (j.elsewhere) {
        IS2._movedTo.set(body.update_node_id, j.node.id);
        IS2._apart = { doc, from: body.update_node_id, to: j.node.id };
        _is2Toast(T('is2.proj.elsewhere', 'This project is open in another window too. What you do here is kept as a version of its own.'), { autoHideMs: 9000 });
      }
      const made = mine || (onItsWay && !onItsWay.id ? onItsWay : null), next = IS2._newVersion;
      if (made) made.id = j.node.id;
      if (next && next.id) IS2._newVersion = null;
      else if (next && made && next.from === made.from) next.from = made.id;
      _is2UpsertProjectList(j.tree);
      if (doc !== IS2.documentId || (body.tree_id && IS2.tree?.id !== body.tree_id)) return true;
      IS2._freshBlankProject = false;
      IS2.tree = j.tree;
      if (!IS2.beforeNodeId) IS2.beforeNodeId = j.tree.nodes[0]?.id;
      if (!nodeId || [nodeId, onItsWay && onItsWay.id, onItsWay && onItsWay.from].includes(IS2.activeNodeId)) IS2.activeNodeId = j.node.id;
      IS2.saveError = IS2.libraryError = '';
      is2RenderRightRail();
      return true;
    } catch (e) {
      if (doc === IS2.documentId) {
        IS2.saveError = e.message;
        _is2Toast(T('is2.fin.save_err', 'Save failed: {msg}', { msg: e.message }), { autoHideMs: 5000 });
      }
      return false;
    } finally {
      if (rev === IS2.saveRevision) IS2.savingProject = !!IS2.autoSaveTimer;
      is2SyncProjectBar();
    }
  });
  return IS2.saveTail;
}

// A picture that was drawn can be gone: such files are large, and people tidy up. What it was made from is still there: the place
// as it was filled when everybody was cut out, or the photo it is seen in, and somebody as they stood in the photo.
function _is2MadeFrom(s) {
  if (s.isBase) {
    const { plate, drawn, ...behind } = s.behind || {}, photo = ((s.sceneCamera || {}).views || []).find(v => Number(v.angle) === 0);
    const path = [photo && photo.path, plate].find(q => q && q !== s.path);
    return path ? { path, ...(path === plate ? { behind: { ...behind, plate } } : {}) } : null;
  }
  const { of, at } = s.home || {};
  return of && of !== s.path && Array.isArray(at) ? { path: of, x: at[0], y: at[1], w: at[2], h: at[3], rot: 0 } : null;
}

async function is2RestoreLayeredDocument(node, expectedDoc = 0) {
  if (!node) return;
  _is2KnowRev(node);
  const docGuard = expectedDoc || IS2.documentId;
  const spec = Array.isArray(node.layers) ? node.layers : [];
  if (!spec.length) {
    await is2LoadBaseImage(node.path, node.label, { rgba: !!node.rgba, natW: node.width || 0, natH: node.height || 0 });
    return;
  }
  const restored = [], gone = [], lost = [], load = path => _is2LoadImage(node.width && node.height ? _is2ImgUrl(path) : _is2OriginalUrl(path));
  for (let s of spec) {
    if (docGuard !== IS2.documentId) return;
    const was = { ...s }, at = restored.length + lost.length;
    if (s.type === 'text') {
      restored.push({
        id: 'l_tx_' + (IS2.layerSeq++),
        type: 'text',
        isBase: false,
        ..._is2KeptOf(s),
        locked: !!s.locked, flipX: !!s.flipX, flipY: !!s.flipY, rot: Number(s.rot) || 0,
        ...(s.adj ? { adj: _is2LayerAdj(s) } : {}),
        name: s.name || s.text || T('is2.layers.text_default', 'Text'),
        text: s.text || '',
        font: s.font || 'display',
        size: typeof s.size === 'number' ? s.size : 0.11,
        color: s.color || '#F4F4F5',
        x: typeof s.x === 'number' ? s.x : 0.08,
        y: typeof s.y === 'number' ? s.y : 0.72,
        w: typeof s.w === 'number' ? s.w : 0.84,
        h: typeof s.h === 'number' ? s.h : 0.16,
        visible: s.visible !== false,
        opacity: typeof s.opacity === 'number' ? s.opacity : 1,
        blend: s.blend || 'source-over',
      });
      continue;
    }
    try {
      if (!s.path) throw new Error('404');
      const im = await load(s.path).catch((err) => {
        const from = _is2MadeFrom(s);
        if (!from) throw err;
        Object.assign(s, from);
        return load(s.path);
      });
      if (s.isBase || !restored.length) {
        IS2.natW = node.width || im.naturalWidth || IS2.natW || 1344;
        IS2.natH = node.height || im.naturalHeight || IS2.natH || 768;
        IS2.aspect = _is2ShapeOf(IS2.natW, IS2.natH);
      }
      restored.push({
        id: 'l_doc_' + (IS2.layerSeq++),
        type: 'img',
        ..._is2KeptOf(s),
        isBase: !!s.isBase,
        name: s.name || T('is2.js.layer_fallback', 'Layer'),
        path: s.path,
        img: im,
        x: typeof s.x === 'number' ? s.x : 0,
        y: typeof s.y === 'number' ? s.y : 0,
        w: typeof s.w === 'number' ? s.w : 1,
        h: typeof s.h === 'number' ? s.h : 1,
        ar: (im.naturalWidth || 1) / Math.max(1, im.naturalHeight || 1),
        visible: s.visible !== false,
        rgba: !!s.rgba,
        flipX: !!s.flipX,
        flipY: !!s.flipY,
        locked: !!s.locked,
        rot: Number(s.rot || 0) || 0,
        ...(s.behind ? { behind: { ...s.behind, angle: Number(s.behind.angle || 0) } } : {}),
        ...(s.home ? await _is2LoadHome(s.home, s.home.of, s.home.at, s.home.room, !!s.home.left) : {}),
        ...(s.characterId ? { characterId: s.characterId } : {}),
        ...(s.adj ? { adj: _is2LayerAdj(s) } : {}),
        opacity: typeof s.opacity === 'number' ? s.opacity : 1,
        blend: s.blend || 'source-over',
      });
    } catch (_) {
      // Without the place there is no picture. One person less is still a project.
      if (s.isBase) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
      gone.push(s.name || T('is2.js.layer_fallback', 'Layer'));
      lost.push({ at, spec: was });
    }
  }
  if (docGuard !== IS2.documentId) return;
  if (!restored.length) {
    await is2LoadBaseImage(node.path, node.label, { rgba: !!node.rgba, natW: node.width || 0, natH: node.height || 0 });
    return;
  }
  is2ClearMask();
  IS2.compare = false;
  IS2.segPoints = [];
  IS2.pins = [];
  IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  // Who is meant is kept by their place in the whole list, those who are missing included.
  const placed = restored.map(l => l);
  lost.forEach(q => placed.splice(q.at, 0, null));
  restored.forEach(l => _is2KeepWho(l, spec, placed, lost));
  IS2.layers = restored;
  IS2._lost = lost;
  IS2.layerUndo = [];
  IS2.layerRedo = [];
  IS2.tool = 'move';
  // Only somebody who is in the picture is picked.
  const top = restored.slice().reverse().find(l => !l.isBase && (l.type !== 'img' || (_is2Shows(l))));
  _is2SetSelectedLayers([(top || restored[0]).id]);
  const baseIm = restored.find(l => l.img)?.img;
  if (baseIm) _is2ExtractPalette(baseIm);
  is2SyncUI();
  is2FitStage();
  if (gone.length) _is2Toast(T('is2.project.pictures_gone', 'No longer on this Mac: {names}. Everything else is here.', { names: gone.join(', ') }), { autoHideMs: 7000 });
}

function is2RenderLayersPanel() {
  const list = _is2$('is2LayerList');
  const cnt = _is2$('is2LayerCount');
  if (!list) return;
  const rows = [];
  if (IS2.hasMask) {
    rows.push({
      id: '__mask__',
      type: 'mask',
      name: T('is2.layers.mask_name', 'Marked area'),
      sub: T('is2.layers.mask_sub', 'Feathered {f}px · {p}% area', { f: IS2.brushFeather, p: _is2MaskShare() }),
      visible: true,
      selected: IS2.tool === 'brush',
    });
  }
  const selSet = new Set((IS2.selLayerIds && IS2.selLayerIds.length) ? IS2.selLayerIds : (IS2.selLayerId ? [IS2.selLayerId] : []));
  for (let i = IS2.layers.length - 1; i >= 0; i--) {
    const l = IS2.layers[i];
    rows.push({
      id: l.id,
      type: l.type,
      name: l.type === 'text' ? (l.text || T('is2.layers.text_layer', 'Text')) : l.name,
      sub: l.type === 'text'
        ? T('is2.layers.text_sub', 'Text layer')
        : _is2PictureSize(l),
      imgUrl: l.path ? _is2ThumbUrl(l.path) : '',
      visible: l.visible,
      locked: !!l.locked,
      isBase: !!l.isBase,
      selected: l.id === IS2.selLayerId,
      multiSel: selSet.has(l.id) && l.id !== IS2.selLayerId,
    });
  }
  if (cnt) cnt.textContent = String(rows.length);
  if (!rows.length) {
    list.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.layers.empty', 'Generate or drop a photo to build layers across any model.'))}</div>`;
    return;
  }
  const visTitle = _is2Esc(T('is2.layers.toggle_vis', 'Toggle visibility (H)'));
  const lockTitle = _is2Esc(T('is2.layers.toggle_lock', 'Lock / unlock layer (L)'));
  list.innerHTML = rows.map(r => `
    <div class="is2-layer-row ${r.selected ? 'selected' : ''} ${r.multiSel ? 'multi-sel' : ''} ${!r.visible ? 'dimmed' : ''} ${r.locked ? 'locked' : ''}" tabindex="0" data-is2-lid="${_is2Esc(r.id)}">
      <div class="is2-layer-thumb ${r.type === 'mask' ? 'is-mask' : ''}">
        ${r.type === 'img' && r.imgUrl ? `<img src="${_is2Esc(r.imgUrl)}" alt="">` : r.type === 'text' ? 'T' : '●'}
      </div>
      <div class="is2-layer-info">
        <div class="is2-layer-name">${_is2Esc(r.name)}</div>
        <div class="is2-layer-sub">${_is2Esc(r.sub)}${r.locked ? ' · ' + _is2Esc(T('is2.layers.locked_tag', 'Locked')) : ''}</div>
      </div>
      ${r.id !== '__mask__' ? `<div class="is2-layer-acts">
        ${!r.isBase ? `<button type="button" class="is2-icon-btn ${r.locked ? 'is-locked' : ''}" data-is2-lock="${_is2Esc(r.id)}" title="${lockTitle}">${r.locked ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity=".5"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/></svg>'}</button>` : ''}
        <button type="button" class="is2-icon-btn" data-is2-eye="${_is2Esc(r.id)}" title="${visTitle}">${r.visible ? '◉' : '○'}</button>
      </div>` : ''}
    </div>
  `).join('');

  // Whoever was just picked is in sight in the list as well.
  const on = list.querySelector('.is2-layer-row.selected');
  if (on && IS2._rowSeen !== IS2.selLayerId) {
    let box = on.parentElement;
    while (box && box.id !== 'is2LeftRail' && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
    if (box) { const r = on.getBoundingClientRect(), b = box.getBoundingClientRect(); if (r.top < b.top) box.scrollTop -= b.top - r.top + 4; else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 4; }
  }
  IS2._rowSeen = IS2.selLayerId;
  list.querySelectorAll('.is2-layer-row').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-is2-eye]') || e.target.closest('[data-is2-lock]')) return;
      const lid = el.dataset.is2Lid;
      if (lid === '__mask__') { is2SetTool('brush'); return; }
      // Twice on the name: another name. The first click drew the rows anew, so a dblclick would never arrive here.
      const named = e.detail === 2 && e.target.closest('.is2-layer-name'), whose = named && IS2.layers.find(l => l.id === lid && l.type !== 'text');
      if (whose) { _is2EditName(named, whose.name, v => _is2NameActor(whose, v)); return; }
      if (e.target.closest('input')) return;
      if (e.shiftKey) {
        const cur = new Set(IS2.selLayerIds && IS2.selLayerIds.length ? IS2.selLayerIds : (IS2.selLayerId ? [IS2.selLayerId] : []));
        if (cur.has(lid) && cur.size > 1) cur.delete(lid); else cur.add(lid);
        _is2SetSelectedLayers(Array.from(cur));
      } else {
        _is2SetSelectedLayers([lid]);
      }
      IS2.tool = 'move';
      is2SyncUI();
      is2RenderStage();
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const lid = el.dataset.is2Lid;
      if (lid === '__mask__') return;
      const target = IS2.layers.find(x => x.id === lid);
      if (target) {
        _is2SetSelectedLayers([target.id]);
        is2SyncUI();
        is2RenderStage();
        is2OpenContextMenu(e.clientX, e.clientY, { targetLayer: target });
      }
    });
  });
  list.querySelectorAll('[data-is2-lock]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const l = IS2.layers.find(x => x.id === btn.dataset.is2Lock);
      if (l) { _is2PushLayerUndo(); l.locked = !l.locked; is2RenderLayersPanel(); is2RenderSelection(); _is2ScheduleAutoSave(); }
    });
  });
  list.querySelectorAll('[data-is2-eye]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const l = IS2.layers.find(x => x.id === btn.dataset.is2Eye);
      if (l) { _is2PushLayerUndo(); l.visible = !l.visible; is2RenderLayersPanel(); is2RenderStage(); _is2ScheduleAutoSave(); }
    });
  });
}

function _is2AllLibraryRefCandidates() {
  const seen = new Set();
  const out = [];
  for (const src of [...(IS2.savedCharacters || []), ...(IS2.castItems || []), ...(IS2.recentItems || [])]) {
    if (!src || !src.path) continue;
    const key = src.charId ? ('char:' + src.charId) : src.path;
    if (seen.has(key) || seen.has(src.path)) continue;
    seen.add(key);
    seen.add(src.path);
    out.push(src);
    if (out.length >= 18) break;
  }
  return out;
}

function is2RenderDockRefs() {
  const tray = _is2$('is2DockRefs');
  const btn = _is2$('is2DockRefBtn');
  const btnVal = _is2$('is2DockRefVal');
  const hasArt = IS2.layers.length > 0;
  if (btn) btn.classList.toggle('has-refs', IS2.refs.length > 0);
  if (btnVal) {
    btnVal.textContent = IS2.refs.length
      ? T('is2.dock.ref_count', 'Refs ({n})', { n: IS2.refs.length })
      : T('is2.dock.ref_btn_js', '+ Ref');
  }
  if (tray) {
    tray.hidden = IS2.refs.length === 0;
    if (IS2.refs.length) {
      const insertTip = _is2Esc(T('is2.dock.ref_chip_tip', 'Click to insert into prompt'));
      const hintTxt = _is2Esc(hasArt
        ? T('is2.dock.ref_hint_canvas', 'Click chip to insert · canvas is Pic 1')
        : T('is2.dock.ref_hint_empty', 'Click chip to insert · mention "ref 1" in prompt'));
      const rmRefLbl = _is2Esc(T('is2.dock.ref_rm_aria', 'Remove reference'));
      let nextPic = hasArt ? 2 : 1;
      tray.innerHTML = IS2.refs.map((r, i) => {
        const nPics = (Array.isArray(r.paths) && r.paths.length) ? r.paths.length : 1;
        const pStart = nextPic;
        const pEnd = nextPic + nPics - 1;
        nextPic += nPics;
        const badge = nPics > 1
          ? T('is2.dock.ref_badge_multi', 'Ref {n} · {k} pics', { n: i + 1, k: nPics })
          : (hasArt
            ? T('is2.dock.ref_badge_canvas', 'Ref {n} · Pic {p}', { n: i + 1, p: pStart })
            : T('is2.dock.ref_badge_empty', 'Ref {n}', { n: i + 1 }));
        const picHint = nPics > 1 ? ` (Pic ${pStart}–${pEnd})` : '';
        return `
          <div class="is2-dock-ref-chip ${r.isCharacter ? 'is-char' : ''}" data-is2-insref="${i + 1}" title="${insertTip}${_is2Esc(picHint)}">
            <img src="${_is2Esc(r.url || _is2ThumbUrl(r.path))}" alt="">
            <span class="is2-dock-ref-badge">${_is2Esc(badge)}</span>
            <span class="is2-dock-ref-nm">${_is2Esc(r.name || T('is2.item.picture', 'Picture'))}</span>
            <button type="button" class="is2-dock-ref-rm" data-is2-dockrmref="${i}" aria-label="${rmRefLbl}">✕</button>
          </div>
        `;
      }).join('') + `<span class="is2-dock-ref-hint">${hintTxt}</span>`;

      tray.querySelectorAll('[data-is2-dockrmref]').forEach(b => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          IS2.refs.splice(Number(b.dataset.is2Dockrmref), 1);
          is2RenderRefsPanel();
          is2SyncPromptContext();
        });
      });
      tray.querySelectorAll('[data-is2-insref]').forEach(ch => {
        ch.addEventListener('click', (e) => {
          if (e.target.closest('[data-is2-dockrmref]')) return;
          const inp = _is2$('is2PromptInput');
          if (!inp) return;
          const token = `ref ${ch.dataset.is2Insref}`;
          const cur = inp.value || '';
          const sep = cur && !/\s$/.test(cur) ? ' ' : '';
          inp.value = cur + sep + token + ' ';
          inp.focus();
        });
      });
    } else {
      tray.innerHTML = '';
    }
  }

  const popGrid = _is2$('is2RefPopGrid');
  if (popGrid) {
    const rpTab = IS2.refPopTab || 'chars';
    const tabCharsBtn = _is2$('is2RefPopTabChars');
    const tabRecBtn = _is2$('is2RefPopTabRecent');
    const savedChars = IS2.savedCharacters || [];
    if (tabCharsBtn) {
      tabCharsBtn.classList.toggle('active', rpTab === 'chars');
      tabCharsBtn.setAttribute('aria-selected', rpTab === 'chars' ? 'true' : 'false');
      tabCharsBtn.textContent = savedChars.length
        ? T('is2.refpop.tab_chars_n', 'Characters ({n})', { n: savedChars.length })
        : T('is2.refpop.tab_chars_js', 'Characters');
    }
    if (tabRecBtn) {
      tabRecBtn.classList.toggle('active', rpTab === 'recent');
      tabRecBtn.setAttribute('aria-selected', rpTab === 'recent' ? 'true' : 'false');
    }
    const cands = rpTab === 'chars' ? savedChars : (IS2.recentItems || []);
    const newCharBtn = (rpTab === 'chars' && typeof newCharacterOpen === 'function')
      ? `<button type="button" class="is2-refpop-newchar" data-is2-newchar="1">+ ${_is2Esc(T('is2.cast.new_char_btn', 'New Character (up to 3 pics + voice)'))}</button>`
      : '';
    if (!cands.length) {
      const emptyMsg = rpTab === 'chars'
        ? T('is2.refpop.empty_chars', 'No saved characters yet — create one above (shared with Video) or switch to Recent.')
        : T('is2.refpop.empty', 'Upload a photo from your Mac or generate an image to pick it here.');
      popGrid.innerHTML = `${newCharBtn}<div class="is2-empty-note" style="grid-column:1/-1">${_is2Esc(emptyMsg)}</div>`;
    } else {
      popGrid.innerHTML = newCharBtn + cands.map((it, idx) => {
        const refIdx = IS2.refs.findIndex(r => (it.charId && r.charId === it.charId) || r.path === it.path);
        const isAtt = refIdx >= 0;
        const picBadge = it.isCharacter
          ? (it.pictures && it.pictures.length > 1
            ? T('is2.cast.pics_n', '{n} pics', { n: it.pictures.length })
            : T('is2.cast.char_short', 'Char'))
          : '';
        return `
          <button type="button" class="is2-refpop-card ${isAtt ? 'attached' : ''} ${it.isCharacter ? 'is-char' : ''}" data-is2-rpidx="${idx}" title="${_is2Esc(it.name)}">
            <img src="${_is2Esc(it.url)}" alt="">
            ${picBadge ? `<i class="is2-char-pill">${_is2Esc(picBadge)}</i>` : ''}
            ${isAtt ? `<i class="is2-refpop-chk">✓ ${refIdx + 1}</i>` : ''}
            <span>${_is2Esc(it.name)}</span>
          </button>
        `;
      }).join('');
      popGrid.querySelectorAll('[data-is2-rpidx]').forEach(card => {
        card.addEventListener('click', (e) => {
          e.stopPropagation();
          const it = cands[Number(card.dataset.is2Rpidx)];
          if (!it) return;
          const ex = IS2.refs.findIndex(r => (it.charId && r.charId === it.charId) || r.path === it.path);
          if (ex >= 0) IS2.refs.splice(ex, 1);
          else IS2.refs.push({
            path: it.path,
            paths: Array.isArray(it.pictures) && it.pictures.length ? it.pictures.slice(0, 3) : [it.path],
            name: it.name,
            url: it.url,
            isCharacter: !!it.isCharacter,
            charId: it.charId || '',
          });
          is2RenderRefsPanel();
          is2SyncPromptContext();
        });
      });
    }
    popGrid.querySelectorAll('[data-is2-newchar]').forEach(b => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        _is2ClosePopovers();
        if (typeof newCharacterOpen === 'function') newCharacterOpen();
      });
    });
  }
}

function is2RenderRefsPanel() {
  is2RenderDockRefs();
  const att = _is2$('is2AttachedRefs');
  const cnt = _is2$('is2RefCount');
  const clr = _is2$('is2ClearRefsBtn');
  if (cnt) cnt.textContent = String(IS2.refs.length);
  if (clr) clr.hidden = IS2.refs.length === 0;
  if (att) {
    att.innerHTML = IS2.refs.map((r, i) => `
      <div class="is2-ref-chip" title="${_is2Esc(r.name)}">
        <img src="${_is2Esc(r.url)}" alt="">
        <span class="is2-ref-num">${i + 1}</span>
        <button type="button" class="is2-ref-rm" data-is2-rmref="${i}">✕</button>
      </div>
    `).join('');
    att.querySelectorAll('[data-is2-rmref]').forEach(b => {
      b.addEventListener('click', () => {
        IS2.refs.splice(Number(b.dataset.is2Rmref), 1);
        is2RenderRefsPanel();
        is2SyncPromptContext();
      });
    });
  }

  const grid = _is2$('is2AssetGrid');
  const pal = _is2$('is2PaletteWrap');
  if (!grid || !pal) return;
  const isPal = IS2.refTab === 'palette';
  grid.hidden = isPal;
  pal.hidden = !isPal;

  if (isPal) {
    const sc = _is2$('is2SceneSwatches');
    const br = _is2$('is2BrandSwatches');
    if (sc) sc.innerHTML = IS2.palette.map(c => `<button type="button" class="is2-sw" style="background:${c}" data-is2-sw="${c}" title="${c}"></button>`).join('');
    if (br) br.innerHTML = IS2_TEXT_COLORS.map(c => `<button type="button" class="is2-sw" style="background:${c}" data-is2-sw="${c}" title="${c}"></button>`).join('');
    pal.querySelectorAll('[data-is2-sw]').forEach(b => {
      b.addEventListener('click', () => {
        const hex = b.dataset.is2Sw;
        const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'text');
        if (sel) { sel.color = hex; is2RenderStage(); }
        else {
          const inp = _is2$('is2PromptInput');
          if (inp) inp.value = (inp.value ? inp.value + ' ' : '') + hex;
        }
      });
    });
    return;
  }

  const items = IS2.refTab === 'cast' ? IS2.castItems : IS2.recentItems;
  const castNewBtn = (IS2.refTab === 'cast' && typeof newCharacterOpen === 'function')
    ? `<button type="button" class="is2-cast-new-btn" data-is2-castnew="1">+ ${_is2Esc(T('is2.cast.new_char_short', 'New Character (3 pics + voice)'))}</button>`
    : '';
  if (!items.length) {
    const emptyNote = IS2.refTab === 'cast'
      ? T('is2.cast.empty_chars', 'No saved characters yet. Create one above (shared with Video) or switch to Recent.')
      : T('is2.refs.empty', 'Drop photos above or generate to fill your studio library.');
    grid.innerHTML = `${castNewBtn}<div class="is2-empty-note" style="grid-column:1/-1">${_is2Esc(emptyNote)}</div>`;
    grid.querySelectorAll('[data-is2-castnew]').forEach(b => b.addEventListener('click', () => newCharacterOpen()));
    return;
  }
  const addRefLbl = _is2Esc(T('is2.refs.add_ref', '+ Ref'));
  const addedRefLbl = _is2Esc(T('is2.refs.added_ref', '✓ Ref'));
  const openTitle = _is2Esc(T('is2.js.asset_open_title', 'Open as new canvas (replaces current base)'));
  const layerLbl = _is2Esc(T('is2.js.asset_layer', '+ Layer'));
  const castHead = IS2.refTab === 'cast' ? `<p class="is2-cast-lbl">${_is2Esc(T('is2.cast.video_head', 'Characters from Video'))}<small>${_is2Esc(T('is2.cast.video_ref', 'Click one to use their face in a new picture.'))}</small></p>` : '';
  grid.innerHTML = castHead + castNewBtn + items.map((it, idx) => {
    const isAtt = IS2.refs.some(r => (it.charId && r.charId === it.charId) || r.path === it.path);
    const charTag = it.isCharacter
      ? (it.pictures && it.pictures.length > 1
        ? T('is2.cast.pics_n', '{n} pics', { n: it.pictures.length })
        : T('is2.cast.char_short', 'Char'))
      : '';
    return `
      <div class="is2-asset-card ${isAtt ? 'attached' : ''} ${it.isCharacter ? 'is-char' : ''}" data-is2-aidx="${idx}" title="${_is2Esc(it.name)}">
        <div class="is2-asset-thumb">
          <img src="${_is2Esc(it.url)}" alt="${_is2Esc(it.name)}">
          ${charTag ? `<span class="is2-char-pill">${_is2Esc(charTag)}</span>` : ''}
          <button type="button" class="is2-asset-open-ic" data-is2-act="open" title="${openTitle}" aria-label="${openTitle}">↗</button>
          <div class="is2-asset-actions">
            <button type="button" class="is2-asset-pill" data-is2-act="layer">${layerLbl}</button>
            <button type="button" class="is2-asset-pill ${isAtt ? 'is-on' : ''}" data-is2-act="ref">${isAtt ? addedRefLbl : addRefLbl}</button>
          </div>
        </div>
        <div class="is2-asset-meta">
          <div class="is2-asset-name">${_is2Esc(it.says || it.name)}</div>
          <div class="is2-asset-kind">${_is2Esc(it.kind)}</div>
        </div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-is2-castnew]').forEach(b => b.addEventListener('click', () => newCharacterOpen()));
  grid.querySelectorAll('.is2-asset-card').forEach(card => {
    card.addEventListener('click', (e) => {
      const item = items[Number(card.dataset.is2Aidx)];
      if (!item) return;
      const actBtn = e.target.closest('[data-is2-act]');
      // Saved Characters attach as Ref on direct click when a canvas is open; photos add as layer or open fresh
      const act = actBtn ? actBtn.dataset.is2Act : (item.isCharacter ? ('ref') : (IS2.layers.length ? 'layer' : 'open'));
      if (act === 'open') {
        is2LoadBaseImage(item.path, item.name, { recordTree: true, op: 'open', label: T('is2.tree.original', 'Original'), resetTree: true });
      } else if (act === 'layer') {
        _is2PhotoIn(item.path, item.name, { characterId: item.charId || '' });
      } else {
        const ex = IS2.refs.findIndex(r => (item.charId && r.charId === item.charId) || r.path === item.path);
        if (ex >= 0) {
          IS2.refs.splice(ex, 1);
          _is2Toast(T('is2.refs.removed_toast', 'Removed {name} from references', { name: item.name }), { autoHideMs: 1800 });
        } else {
          IS2.refs.push({
            path: item.path,
            paths: Array.isArray(item.pictures) && item.pictures.length ? item.pictures.slice(0, 3) : [item.path],
            name: item.name,
            url: item.url,
            isCharacter: !!item.isCharacter,
            charId: item.charId || '',
          });
          _is2Toast(T('is2.refs.attached_toast', 'Attached {name} as Ref {n} — describe the scene or click + Layer to place directly', { name: item.name, n: IS2.refs.length }), { autoHideMs: 3200 });
        }
        is2RenderRefsPanel();
        is2SyncPromptContext();
      }
    });
  });
}

// Replacing rows can clamp the list scroll. Opening a version also resets
// the document before the final UI sync, so capture again at click time.
function _is2CaptureVersionScroll(list) {
  const rail = _is2$('is2RightRail');
  const top = list.scrollTop;
  const railTop = rail?.scrollTop;
  return () => {
    list.scrollTop = top;
    if (rail) rail.scrollTop = railTop;
  };
}

function is2RenderRightRail() {
  const treeEl = _is2$('is2TreeList');
  const tCnt = _is2$('is2TreeCount');
  const nodes = (IS2.tree && Array.isArray(IS2.tree.nodes)) ? IS2.tree.nodes : [];
  if (tCnt) tCnt.textContent = String(nodes.length);
  const reopenLbl = _is2$('is2ReopenRightLabel');
  if (reopenLbl) reopenLbl.textContent = nodes.length ? T('is2.right.short_n', 'Versions ({n})', { n: nodes.length }) : T('is2.js.right_short', 'Versions');

  if (treeEl) {
    const restoreScroll = _is2CaptureVersionScroll(treeEl);
    if (!nodes.length) {
      treeEl.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.tree.empty', 'Every version of your picture is kept here.'))}</div>`;
    } else {
      const snapSub = T('is2.tree.snapback_sub', 'Rest untouched');
      const cmpTitle = _is2Esc(T('is2.js.tree_cmp_title', 'Set as Before anchor for A/B Compare'));
      const forkNodeTitle = _is2Esc(T('is2.js.tree_fork_title', 'Fork a new branch starting from this version'));
      treeEl.innerHTML = nodes.map(n => {
        const lcnt = Array.isArray(n.layers) ? n.layers.length : 0;
        const subTxt = lcnt > 1
          ? T('is2.tree.layers_n', '{n} layers', { n: lcnt })
          : (n.snapback ? snapSub : (n.width && n.height ? `${n.width}×${n.height}` : n.op));
        return `
        <div class="is2-tree-node ${n.branch ? 'branch' : ''} ${n.id === IS2.activeNodeId ? 'active' : ''}" tabindex="0" data-is2-nid="${_is2Esc(n.id)}">
          <div class="is2-tree-thumb ${n.rgba ? 'rgba-bg' : ''}"><img src="${_is2Esc(_is2ThumbUrl(n.path))}" alt=""></div>
          <div class="is2-tree-meta">
            <div class="is2-tree-name">${n.branch ? '<span class="is2-tree-branch-glyph">↳</span>' : ''}<span class="is2-tree-ver">${_is2Esc(n.ver)}</span><bdi>${_is2Esc(_is2VersionName(n))}</bdi></div>
            <div class="is2-tree-sub">${_is2Esc(subTxt)}</div>
          </div>
          <div class="is2-tree-node-acts">
            <button type="button" class="is2-tree-cmp-btn" data-is2-forknode="${_is2Esc(n.id)}" title="${forkNodeTitle}">↳</button>
            ${n.id !== IS2.activeNodeId ? `<button type="button" class="is2-tree-cmp-btn ${n.id === IS2.beforeNodeId ? 'is-before' : ''}" data-is2-cmpnode="${_is2Esc(n.id)}" title="${cmpTitle}">⇆</button>` : ''}
          </div>
        </div>
      `;
      }).join('');
      treeEl.querySelectorAll('.is2-tree-node').forEach(el => {
        el.addEventListener('click', async (e) => {
          if (e.target.closest('[data-is2-cmpnode], [data-is2-forknode]')) return;
          const n = nodes.find(x => x.id === el.dataset.is2Nid);
          if (!n) return;
          const restoreSelectionScroll = _is2CaptureVersionScroll(treeEl);
          if (await is2OpenProject(IS2.tree, n.id)) restoreSelectionScroll();
        });
      });
      treeEl.querySelectorAll('[data-is2-forknode]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          is2ForkVersion(btn.dataset.is2Forknode);
        });
      });
      treeEl.querySelectorAll('[data-is2-cmpnode]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          IS2.beforeNodeId = btn.dataset.is2Cmpnode;
          IS2.compare = true;
          is2SyncUI();
          is2RenderStage();
        });
      });
    }
    restoreScroll();
  }

  const takesGrid = _is2$('is2TakesGrid');
  const takesCnt = _is2$('is2TakesCount');
  if (takesCnt) takesCnt.textContent = String(IS2.takes.length);
  // Without takes, the room goes to the shots and the versions above.
  takesGrid?.closest('.is2-takes-sec')?.classList.toggle('is-empty', !IS2.takes.length);
  if (takesGrid) {
    if (!IS2.takes.length) {
      takesGrid.innerHTML = '';
    } else {
      takesGrid.innerHTML = IS2.takes.map((t, i) => `
        <div class="is2-take-card ${i === IS2.activeTakeIdx ? 'active' : ''}" data-is2-tidx="${i}">
          <img src="${_is2Esc(t.thumb || t.url)}" alt="">
          <span class="is2-take-idx">#${i + 1}</span>
        </div>
      `).join('');
      takesGrid.querySelectorAll('.is2-take-card').forEach(card => {
        card.addEventListener('click', () => {
          is2ShowTake(Number(card.dataset.is2Tidx));
        });
      });
    }
  }
}

function is2RenderPins() {
  const layer = _is2$('is2PinLayer');
  if (!layer) return;
  if (!IS2.pins.length || IS2.compare) { layer.innerHTML = ''; return; }
  const doneTitle = _is2Esc(T('is2.js.pin_done_title', 'Close note (keep pin)'));
  const rmTitle = _is2Esc(T('is2.pin.remove', 'Remove pin'));
  const szTitle = _is2Esc(T('is2.js.pin_size_title', 'Object size (S: fastest ~448px · M: ~640px · L: wide context)'));
  const addRefLbl = _is2Esc(T('is2.pin.add_ref', '+ Attach Character / Ref'));
  const charsTabLbl = (IS2.savedCharacters && IS2.savedCharacters.length)
    ? _is2Esc(T('is2.pin.tab_chars_n', 'Characters ({n})', { n: IS2.savedCharacters.length }))
    : _is2Esc(T('is2.pin.tab_chars', 'Characters'));
  const recentTabLbl = _is2Esc(T('is2.pin.tab_recent', 'Recent'));
  const upRefLbl = _is2Esc(T('is2.pin.upload_ref', 'Upload…'));
  const newCharLbl = _is2Esc(T('is2.pin.new_char', '+ New'));
  const pinCharList = (IS2.savedCharacters || []).slice(0, 12);
  const pinRecentList = (IS2.recentItems || []).slice(0, 12);
  const ringDia = { s: 120, m: 196, l: 290 };
  layer.innerHTML = IS2.pins.map((p, idx) => {
    const flipX = p.x > 58 ? 'flip-x' : '';
    const flipY = p.refPickerOpen
      ? (p.y > 66 ? 'flip-y' : (p.y > 30 ? 'mid-y' : ''))
      : (p.y > 54 ? 'flip-y' : '');
    const sz = (p.size === 's' || p.size === 'l') ? p.size : 'm';
    const dia = Math.round((ringDia[sz] || 196) * Math.min(1.15, Math.max(0.65, (IS2.stageH || 460) / 520)));
    const phText = p.refPath
      ? T('is2.pin.placeholder_ref', 'Optional note, e.g. sitting casually here, smiling')
      : T('is2.pin.placeholder', 'e.g. make this jacket red leather');
    const pinPicCount = (Array.isArray(p.refPaths) && p.refPaths.length > 1) ? p.refPaths.length : 1;
    const pinChipName = (p.refName || T('is2.pin.ref_lbl', 'Ref')) + (pinPicCount > 1 ? ` (${T('is2.cast.pics_n', '{n} pics', { n: pinPicCount })})` : '');
    const pTab = p.refPickerTab || 'chars';
    const refCands = pTab === 'recent' ? pinRecentList : pinCharList;
    const emptyPinMsg = pTab === 'chars'
      ? T('is2.pin.no_chars', 'No saved Video Characters yet — click + New to create one, or switch to Recent.')
      : T('is2.pin.no_refs', 'Click Upload… to choose a character or object photo.');
    return `
    <div class="is2-pin" style="left:${p.x}%;top:${p.y}%;" data-is2-pid="${p.id}">
      ${p.open ? `<div class="is2-pin-ring" style="width:${dia}px;height:${dia}px;" aria-hidden="true"></div>` : ''}
      <div class="is2-pin-badge" data-is2-pintoggle="${p.id}">${idx + 1}</div>
      ${p.open ? `
        <div class="is2-pin-pop ${flipX} ${flipY}">
          <div class="is2-pin-pop-head">
            <span>${_is2Esc(T('is2.pin.title', 'Pin ({n}) Quick Edit', { n: idx + 1 }))}</span>
            <div class="is2-pin-pop-acts">
              <div class="is2-pin-sizes" title="${szTitle}">
                ${['s', 'm', 'l'].map(k => `<button type="button" class="is2-pin-sz ${sz === k ? 'on' : ''}" data-is2-pinsz="${p.id}:${k}">${k.toUpperCase()}</button>`).join('')}
              </div>
              <button type="button" class="is2-mini-btn" data-is2-pinclose="${p.id}" title="${doneTitle}">✓</button>
              <button type="button" class="is2-icon-btn" data-is2-pindel="${p.id}" title="${rmTitle}">✕</button>
            </div>
          </div>
          <textarea rows="3" data-is2-pintxt="${p.id}" placeholder="${_is2Esc(phText)}">${_is2Esc(p.text)}</textarea>
          <div class="is2-pin-ref-bar">
            ${p.refPath ? `
              <span class="is2-pin-ref-chip">
                <img src="${_is2Esc(p.refUrl || _is2ThumbUrl(p.refPath))}" alt="">
                <span>${_is2Esc(pinChipName)}</span>
                <button type="button" class="is2-dock-ref-rm" data-is2-pinrefrm="${p.id}" title="${rmTitle}">✕</button>
              </span>
            ` : `
              <button type="button" class="is2-pin-ref-btn" data-is2-pinrefpick="${p.id}">${addRefLbl}</button>
            `}
          </div>
          ${p.refPickerOpen ? `
            <div class="is2-pin-ref-picker">
              <div class="is2-pin-ref-picker-head">
                <div class="is2-pin-ref-tabs">
                  <button type="button" class="is2-pin-rtab ${pTab === 'chars' ? 'active' : ''}" data-is2-pinrtab="${p.id}:chars">${charsTabLbl}</button>
                  <button type="button" class="is2-pin-rtab ${pTab === 'recent' ? 'active' : ''}" data-is2-pinrtab="${p.id}:recent">${recentTabLbl}</button>
                </div>
                <div class="is2-pin-ref-head-acts">
                  ${typeof newCharacterOpen === 'function' ? `<button type="button" class="is2-mini-btn" data-is2-pinnewchar="1">${newCharLbl}</button>` : ''}
                  <button type="button" class="is2-mini-btn" data-is2-pinrefup="${p.id}">${upRefLbl}</button>
                </div>
              </div>
              ${refCands.length ? `
                <div class="is2-pin-ref-grid">
                  ${refCands.map((it, cIdx) => {
                    const cb = it.isCharacter
                      ? (it.pictures && it.pictures.length > 1
                        ? T('is2.cast.pics_n', '{n} pics', { n: it.pictures.length })
                        : T('is2.cast.char_short', 'Char'))
                      : '';
                    return `
                    <button type="button" class="is2-pin-ref-opt ${it.isCharacter ? 'is-char' : ''}" data-is2-pinrefset="${p.id}:${pTab}:${cIdx}" title="${_is2Esc(it.name)}">
                      <img src="${_is2Esc(it.url)}" alt="${_is2Esc(it.name)}">
                      ${cb ? `<i class="is2-char-pill">${_is2Esc(cb)}</i>` : ''}
                      <span class="is2-pin-ref-opt-nm">${_is2Esc(it.name)}</span>
                    </button>
                  `;
                  }).join('')}
                </div>
              ` : `<div class="is2-empty-note">${_is2Esc(emptyPinMsg)}</div>`}
            </div>
          ` : ''}
          <div class="is2-pin-pop-foot">
            <button type="button" class="is2-pin-layer-toggle ${IS2.pinToLayer !== false ? 'on' : ''}" data-is2-pinlayertog="${p.id}" title="${_is2Esc(T('is2.js.pin_layer_tog_title', 'Puts the edit on its own layer above your picture'))}">${IS2.pinToLayer !== false ? '● ' + _is2Esc(T('is2.js.pin_as_layer', 'As Layer')) : _is2Esc(T('is2.js.pin_flatten', 'Flatten'))}</button>
            <button type="button" class="is2-pin-apply-btn" data-is2-pinapply="${p.id}">${_is2Esc(T('is2.js.pin_apply', 'Apply ⌘↵'))}</button>
          </div>
        </div>
      ` : ''}
    </div>
  `;
  }).join('');

  layer.querySelectorAll('[data-is2-pinrtab]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const [idStr, tab] = String(b.dataset.is2Pinrtab || '').split(':');
      const target = IS2.pins.find(p => p.id === Number(idStr));
      if (target && (tab === 'chars' || tab === 'recent')) {
        target.refPickerTab = tab;
        is2RenderPins();
      }
    });
  });
  layer.querySelectorAll('[data-is2-pinnewchar]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof newCharacterOpen === 'function') newCharacterOpen();
    });
  });
  layer.querySelectorAll('[data-is2-pinrefpick]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = IS2.pins.find(p => p.id === Number(b.dataset.is2Pinrefpick));
      if (target) {
        target.refPickerOpen = !target.refPickerOpen;
        if (!target.refPickerTab) target.refPickerTab = 'chars';
        is2RenderPins();
      }
    });
  });
  layer.querySelectorAll('[data-is2-pinrefrm]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = IS2.pins.find(p => p.id === Number(b.dataset.is2Pinrefrm));
      if (target) {
        target.refPath = '';
        target.refPaths = [];
        target.refName = '';
        target.refUrl = '';
        target.refPickerOpen = false;
        is2RenderPins();
        is2SyncPromptContext();
      }
    });
  });
  layer.querySelectorAll('[data-is2-pinrefup]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2._pinRefTargetId = Number(b.dataset.is2Pinrefup);
      IS2._fileTarget = 'pin_ref';
      _is2$('is2FileInput')?.click();
    });
  });
  layer.querySelectorAll('[data-is2-pinrefset]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const [idStr, tab, idxStr] = String(b.dataset.is2Pinrefset || '').split(':');
      const target = IS2.pins.find(p => p.id === Number(idStr));
      const srcList = tab === 'recent' ? pinRecentList : pinCharList;
      const it = srcList[Number(idxStr)];
      if (target && it) {
        target.refPath = it.path;
        target.refPaths = Array.isArray(it.pictures) && it.pictures.length ? it.pictures.slice(0, 3) : [it.path];
        target.refName = it.name || T('is2.pin.ref_lbl', 'Ref');
        target.refUrl = it.url || _is2ThumbUrl(it.path);
        target.refPickerOpen = false;
        is2RenderPins();
        is2SyncPromptContext();
      }
    });
  });

  layer.querySelectorAll('[data-is2-pinsz]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const [idStr, sz] = String(b.dataset.is2Pinsz || '').split(':');
      const target = IS2.pins.find(p => p.id === Number(idStr));
      if (target && (sz === 's' || sz === 'm' || sz === 'l')) {
        target.size = sz;
        is2RenderPins();
      }
    });
  });
  layer.querySelectorAll('[data-is2-pintoggle]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = Number(b.dataset.is2Pintoggle);
      const target = IS2.pins.find(p => p.id === pid);
      const wantOpen = target ? !target.open : false;
      IS2.pins.forEach(p => { p.open = (p.id === pid) ? wantOpen : false; });
      is2RenderPins();
    });
  });
  layer.querySelectorAll('[data-is2-pinclose]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2.pins.forEach(p => { p.open = false; });
      is2RenderPins();
    });
  });
  layer.querySelectorAll('[data-is2-pinlayertog]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2.pinToLayer = (IS2.pinToLayer === false);
      is2RenderPins();
    });
  });
  layer.querySelectorAll('[data-is2-pinapply]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2.pins.forEach(p => { p.open = false; });
      is2RenderPins();
      is2Generate();
    });
  });
  layer.querySelectorAll('[data-is2-pindel]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = Number(b.dataset.is2Pindel);
      IS2.pins = IS2.pins.filter(p => p.id !== pid);
      is2RenderPins();
      is2SyncPromptContext();
    });
  });
  layer.querySelectorAll('[data-is2-pintxt]').forEach(ta => {
    ta.addEventListener('input', () => {
      const pid = Number(ta.dataset.is2Pintxt);
      const p = IS2.pins.find(x => x.id === pid);
      if (p) p.text = ta.value;
      is2SyncPromptContext();
    });
  });
}

function is2RenderSegPts() {
  const layer = _is2$('is2SegPtsLayer');
  const clrBtn = _is2$('is2ClearSegPtsBtn');
  if (clrBtn) clrBtn.hidden = !(IS2.hasMask || IS2.segPoints.length);
  if (!layer) return;
  if (!IS2.segPoints.length || IS2.compare || IS2.tool !== 'select') {
    layer.innerHTML = '';
    return;
  }
  const rmTip = _is2Esc(T('is2.js.seg_rm_pt', 'Click to remove pin'));
  layer.innerHTML = IS2.segPoints.map((pt, idx) => `
    <button type="button" class="is2-seg-pt ${pt.positive ? 'pos' : 'neg'}" style="left:${(pt.x * 100).toFixed(2)}%;top:${(pt.y * 100).toFixed(2)}%;" data-is2-segidx="${idx}" title="${rmTip}">${pt.positive ? '+' : '−'}</button>
  `).join('');
  layer.querySelectorAll('[data-is2-segidx]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2.segPoints.splice(Number(btn.dataset.is2Segidx), 1);
      if (IS2.segPoints.length) {
        IS2.segFromPreset = false;
        is2RunSegment('point', { applyAsCutout: false, points: IS2.segPoints });
      } else if (!IS2.segFromPreset) {
        is2ClearMask();
        is2SyncUI();
      } else {
        is2RenderSegPts();
      }
    });
  });
}

function is2RenderLoras() {
  const list = _is2$('is2LoraList');
  const valEl = _is2$('is2LoraBtnVal');
  if (valEl) {
    valEl.textContent = IS2.activeLoras.length ? `LoRAs (${IS2.activeLoras.length})` : 'LoRAs';
  }
  if (!list) return;
  if (!IS2.availableLoras.length) {
    list.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.js.lora_empty', 'No style LoRAs installed yet. Open Browse library to install FLUX, Qwen, or Z-Image style LoRAs.'))}</div>`;
    return;
  }
  list.innerHTML = IS2.availableLoras.map((l, idx) => {
    const active = IS2.activeLoras.find(a => a.path === l.path);
    const scale = active ? active.scale : (typeof l.scale === 'number' ? l.scale : 0.8);
    const name = l.name || String(l.path).split('/').pop().replace(/\.safetensors$/i, '');
    return `
      <div class="is2-lora-row ${active ? 'active' : ''}" data-is2-lidx="${idx}">
        <div class="is2-lora-top">
          <label class="is2-lora-chk">
            <input type="checkbox" data-is2-ltog="${idx}" ${active ? 'checked' : ''}>
            <span class="is2-lora-name">${_is2Esc(name)}</span>
          </label>
          <span class="is2-mono-val" data-is2-lval="${idx}">${Number(scale).toFixed(2)}</span>
        </div>
        ${active ? `<input type="range" class="is2-lora-range" data-is2-lscale="${idx}" min="0.05" max="1.5" step="0.05" value="${scale}">` : ''}
      </div>
    `;
  }).join('');
  list.querySelectorAll('[data-is2-ltog]').forEach(chk => {
    chk.addEventListener('change', () => {
      const item = IS2.availableLoras[Number(chk.dataset.is2Ltog)];
      if (!item) return;
      const ex = IS2.activeLoras.findIndex(a => a.path === item.path);
      if (chk.checked && ex < 0) {
        IS2.activeLoras.push({ path: item.path, name: item.name || item.path, scale: 0.8 });
      } else if (!chk.checked && ex >= 0) {
        IS2.activeLoras.splice(ex, 1);
      }
      is2RenderLoras();
      is2SyncPromptContext();
    });
  });
  list.querySelectorAll('[data-is2-lscale]').forEach(rng => {
    rng.addEventListener('input', () => {
      const idx = Number(rng.dataset.is2Lscale);
      const item = IS2.availableLoras[idx];
      const active = item && IS2.activeLoras.find(a => a.path === item.path);
      if (active) active.scale = Number(rng.value);
      const vEl = list.querySelector(`[data-is2-lval="${idx}"]`);
      if (vEl) vEl.textContent = Number(rng.value).toFixed(2);
    });
  });
}

async function is2ShowTake(i) {
  const take = IS2.takes[i];
  if (!take || !take.png_path || IS2.busy) return;
  IS2.activeTakeIdx = i;
  await _is2PutTake(take, T('is2.takes.label_n', 'Take #{n}', { n: i + 1 }));
  _is2ScheduleAutoSave();
}

function is2OpenContactSheet() {
  const modal = _is2$('is2ContactModal');
  const grid = _is2$('is2ContactGrid');
  const sub = _is2$('is2ContactSub');
  if (!modal || !grid) return;
  const items = IS2.takes.length
    ? IS2.takes.map((t, i) => ({
        path: t.png_path,
        thumb: t.thumb || t.url,
        title: T('is2.takes.label_n', 'Take #{n}', { n: i + 1 }),
        meta: [t.width && t.height ? `${t.width}×${t.height}` : '', t.seed != null ? `seed ${t.seed}` : ''].filter(Boolean).join(' · '),
        active: i === IS2.activeTakeIdx,
        takeIdx: i,
      }))
    : ((IS2.tree && IS2.tree.nodes) || []).map(n => ({
        path: n.path,
        thumb: _is2ThumbUrl(n.path),
        title: `${n.ver} ${_is2VersionName(n)}`,
        meta: n.width && n.height ? `${n.width}×${n.height}` : n.op,
        active: n.id === IS2.activeNodeId,
        nodeId: n.id,
        rgba: !!n.rgba,
      }));
  if (sub) {
    sub.textContent = items.length
      ? T('is2.js.contact_sub_n', '{n} items — click any frame to promote onto the canvas', { n: items.length })
      : T('is2.js.contact_empty', 'Generate or open photos to compare them side by side here.');
  }
  if (!items.length) {
    grid.innerHTML = `<div class="is2-empty-note" style="grid-column:1/-1">${_is2Esc(T('is2.js.contact_empty', 'Generate or open photos to compare them side by side here.'))}</div>`;
  } else {
    grid.innerHTML = items.map((it, idx) => `
      <button type="button" class="is2-contact-tile ${it.active ? 'active' : ''}" data-is2-cidx="${idx}">
        <div class="is2-contact-thumb ${it.rgba ? 'rgba-bg' : ''}"><img src="${_is2Esc(it.thumb)}" alt=""></div>
        <div class="is2-contact-meta">
          <span class="is2-contact-name">${_is2Esc(it.title)}</span>
          <span class="is2-contact-dim mono">${_is2Esc(it.meta)}</span>
        </div>
      </button>
    `).join('');
    grid.querySelectorAll('[data-is2-cidx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = items[Number(btn.dataset.is2Cidx)];
        if (!it || !it.path) return;
        modal.hidden = true;
        if (it.takeIdx != null) { is2ShowTake(it.takeIdx); return; }
        if (it.nodeId) { is2OpenProject(IS2.tree, it.nodeId); return; }
        is2LoadBaseImage(it.path, it.title, { rgba: !!it.rgba });
      });
    });
  }
  modal.hidden = false;
}

function is2ToggleShortcuts(force, tab = '') {
  const modal = _is2$('is2ShortcutsModal');
  if (!modal) return;
  const wantOpen = typeof force === 'boolean' ? force : modal.hidden;
  modal.hidden = !wantOpen;
  if (wantOpen && tab) {
    const guidePane = _is2$('is2GuidePane');
    const keysPane = _is2$('is2KeysPane');
    if (guidePane) guidePane.hidden = tab !== 'guide';
    if (keysPane) keysPane.hidden = tab !== 'keys';
    document.querySelectorAll('[data-is2-gtab]').forEach(b => {
      const on = b.dataset.is2Gtab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
}

async function is2CopyCanvasToClipboard() {
  if (!IS2.layers.length) return;
  try {
    const out = await _is2RenderCompositeCanvas();
    const blob = out && await new Promise(res => out.toBlob(res, 'image/png'));
    const CItem = window.ClipboardItem;
    if (!blob || !navigator.clipboard || typeof CItem !== 'function') {
      throw new Error('clipboard_unavailable');
    }
    await navigator.clipboard.write([new CItem({ 'image/png': blob })]);
    _is2Toast(T('is2.js.copy_ok', 'Copied composed canvas PNG to clipboard'), { autoHideMs: 2200 });
  } catch (_) {
    _is2Toast(T('is2.js.copy_fail', 'Use Save button to export PNG in this browser context'), { autoHideMs: 2600 });
  }
}

async function is2SearchCommunityModels() {
  _is2Count('community');
  const list = _is2$('is2CommList');
  const q = (_is2$('is2CommSearchInput') || {}).value || '';
  if (list) list.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.js.comm_loading', 'Searching public Hugging Face MLX repositories…'))}</div>`;
  try {
    const r = await fetch(`/image/community_models?q=${encodeURIComponent(q)}&family=${encodeURIComponent(IS2.communityFamily)}&limit=18`);
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      throw new Error(msg);
    }
    IS2.communityResults = Array.isArray(j.models) ? j.models : [];
    is2RenderCommunityModels();
  } catch (e) {
    if (list) list.innerHTML = `<div class="is2-empty-note">${_is2Esc(e.message || T('is2.js.comm_err', 'Could not reach Hugging Face Hub.'))}</div>`;
  }
}

function is2RenderCommunityModels() {
  const list = _is2$('is2CommList');
  if (!list) return;
  if (!IS2.communityResults.length) {
    list.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.js.comm_empty', 'No matching community MLX repos found. Try searching "mflux" or pasting an exact owner/repo-name.'))}</div>`;
    return;
  }
  const useLbl = _is2Esc(T('is2.js.comm_use', 'Use'));
  const activeLbl = _is2Esc(T('is2.js.comm_active', 'Active'));
  const licLinkLbl = _is2Esc(T('is2.js.comm_view_lic', 'License ↗'));
  const unoffLbl = _is2Esc(T('is2.js.comm_unofficial', 'Unofficial'));
  list.innerHTML = IS2.communityResults.map((m, idx) => {
    const isSel = !!(IS2.communityActive && IS2.communityActive.repo_id === m.repo_id);
    const perm = /^(mit|apache-2\.0|bsd)/i.test(m.license || '');
    const dl = m.downloads ? `${m.downloads >= 1000 ? (m.downloads / 1000).toFixed(1) + 'k' : m.downloads} ↓` : '';
    return `
      <div class="is2-comm-card ${isSel ? 'selected' : ''}">
        <div class="is2-comm-info">
          <div class="is2-comm-repo" title="${_is2Esc(m.repo_id)}">${_is2Esc(m.repo_id)}</div>
          <div class="is2-comm-meta">
            <span class="is2-unofficial-tag">${unoffLbl}</span>
            <span class="is2-lic-badge ${perm ? 'permissive' : ''}">${_is2Esc(m.license || 'unknown')}</span>
            <span class="mono">${_is2Esc(m.family || 'auto')}</span>
            ${dl ? `<span>${_is2Esc(dl)}</span>` : ''}
          </div>
        </div>
        <div class="is2-comm-acts">
          <a class="is2-comm-link" href="${_is2Esc(m.url)}" target="_blank" rel="noopener noreferrer">${licLinkLbl}</a>
          <button type="button" class="is2-ctx-btn ${isSel ? 'is2-ctx-accent' : ''}" data-is2-pickcomm="${idx}">${isSel ? activeLbl : useLbl}</button>
        </div>
      </div>
    `;
  }).join('');
  list.querySelectorAll('[data-is2-pickcomm]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!IS2.communityAck) {
        _is2Toast(T('is2.js.comm_ack_err', 'Acknowledge the third-party Community Model notice before running an unofficial model.'), { autoHideMs: 3600 });
        _is2$('is2CommAckChk')?.focus();
        return;
      }
      const m = IS2.communityResults[Number(btn.dataset.is2Pickcomm)];
      if (!m) return;
      IS2.communityActive = { repo_id: m.repo_id, family: m.family, license: m.license };
      _is2ClosePopovers();
      is2SyncUI();
    });
  });
}

function is2RenderPopovers() {
  const mList = _is2$('is2ModelList');
  const cPane = _is2$('is2CommunityPane');
  const isCommTab = IS2.modelTab === 'community';
  if (mList) mList.hidden = isCommTab;
  if (cPane) cPane.hidden = !isCommTab;
  _is2$('is2ModelTabOfficial')?.classList.toggle('active', !isCommTab);
  _is2$('is2ModelTabCommunity')?.classList.toggle('active', isCommTab);
  const subEl = _is2$('is2ModelPopSub');
  if (subEl) {
    subEl.textContent = isCommTab
      ? T('is2.js.comm_sub', 'Third-party Hugging Face · User responsibility')
      : T('is2.js.official_sub', 'Modern Apple Silicon models · Local MLX');
  }
  const jobs = _is2Jobs();
  if (mList) {
    mList.innerHTML = jobs.map(j => {
      const tier = (j.id === IS2.jobId && j.tiers[IS2.qualityKey]) || j.tiers.standard || Object.values(j.tiers)[0];
      const st = _is2Status(tier.engine);
      const fits = st.fits_mac === true;
      const ramLbl = st.mac_gb_needed ? `${st.mac_gb_needed} GB+` : '—';
      const isReady = _is2EngineReady(tier.engine);
      const statusBadge = isReady
        ? `<span class="is2-status-badge is-ready">${_is2Esc(T('is2.model.ready', 'Ready'))}</span>`
        : (st.family_installed === false
          ? `<span class="is2-status-badge is-missing">${_is2Esc(T('is2.model.engine_missing', 'Install engine'))}</span>`
          : `<span class="is2-status-badge">${_is2Esc(T('is2.model.not_dl', 'Download'))}</span>`);
      return `
        <button type="button" class="is2-model-opt ${!IS2.communityActive && j.id === IS2.jobId ? 'selected' : ''}" data-is2-jid="${_is2Esc(j.id)}">
          <div>
            <div class="is2-model-opt-name">
              <span>${_is2Esc(j.name)}</span>
              ${_is2ProTier(tier) ? '<span class="is2-pro-tag">Pro</span>' : ''}
            </div>
            <div class="is2-model-opt-desc">${_is2Esc(j.desc)}</div>
          </div>
          <div class="is2-model-opt-meta">
            ${statusBadge}
            <span class="is2-ram-badge ${fits ? '' : 'tight'}">${_is2Esc(ramLbl)}</span>
          </div>
        </button>
      `;
    }).join('');
    mList.querySelectorAll('[data-is2-jid]').forEach(btn => {
      btn.addEventListener('click', () => {
        IS2._userPickedModel = true;
        IS2.communityActive = null;
        IS2.jobId = btn.dataset.is2Jid;
        const job = _is2ActiveJob();
        const saved = typeof savedImageVersion === 'function' && savedImageVersion(job.tiers.standard?.engine);
        const match = Object.entries(job.tiers).find(([, t]) => t.engine === saved && !t.draft);
        IS2.qualityKey = match?.[0] || (job.tiers.standard ? 'standard' : Object.keys(job.tiers)[0]);
        _is2ClosePopovers();
        is2SyncToForm();
        is2SyncUI();
      });
    });
  }
  if (isCommTab) is2RenderCommunityModels();

  const aGrid = _is2$('is2AspectGrid');
  if (aGrid) {
    aGrid.innerHTML = IS2_ASPECTS.map(a =>
      `<button type="button" class="is2-choice-btn ${a === IS2.aspect ? 'active' : ''}" data-is2-asp="${a}">${a}</button>`
    ).join('');
    aGrid.querySelectorAll('[data-is2-asp]').forEach(btn => {
      btn.addEventListener('click', () => {
        IS2.aspect = IS2.aspectPick = btn.dataset.is2Asp;
        _is2ClosePopovers();
        is2SyncToForm();
        is2SyncUI();
        is2FitStage();
      });
    });
  }

  const qList = _is2$('is2QualityList');
  if (qList) {
    const job = _is2ActiveJob();
    qList.innerHTML = Object.entries(job.tiers).map(([k, v]) => `
      <button type="button" class="is2-quality-opt ${k === IS2.qualityKey ? 'active' : ''}" data-is2-qk="${k}" ${_is2Status(v.engine).fits_mac === false ? 'disabled' : ''}>
        <div>
          <div class="is2-adv-lbl">${_is2Esc(v.label)} ${_is2ProTier(v) ? '<span class="is2-pro-tag">Pro</span>' : ''}</div>
          <div class="is2-adv-desc">${_is2Esc(_is2Status(v.engine).fits_mac === false ? imageRamReason(_is2Status(v.engine)) : v.sub)}</div>
        </div>
      </button>
    `).join('');
    qList.querySelectorAll('[data-is2-qk]').forEach(btn => {
      btn.addEventListener('click', () => {
        IS2.qualityKey = btn.dataset.is2Qk;
        _is2ClosePopovers();
        is2SyncToForm();
        is2SyncUI();
      });
    });
  }

  const cGrid = _is2$('is2CountGrid');
  if (cGrid) {
    cGrid.innerHTML = IS2_COUNTS.map(n =>
      `<button type="button" class="is2-choice-btn ${n === IS2.count ? 'active' : ''}" data-is2-cnt="${n}">×${n}</button>`
    ).join('');
    cGrid.querySelectorAll('[data-is2-cnt]').forEach(btn => {
      btn.addEventListener('click', () => {
        IS2.count = Number(btn.dataset.is2Cnt);
        _is2ClosePopovers();
        is2SyncToForm();
        is2SyncUI();
      });
    });
  }
}

function is2SyncPromptContext() {
  const chips = [];
  if (IS2.hasMask) chips.push(`<span class="is2-ctx-chip mask">● ${_is2Esc(T('is2.chip.mask', 'Mask · {p}%', { p: _is2MaskShare() }))}</span>`);
  if (IS2.pins.length) chips.push(`<span class="is2-ctx-chip pin">${_is2Esc(T('is2.chip.pins', 'Pins ({n})', { n: IS2.pins.length }))}</span>`);
  const hasOut = IS2.tool === 'expand' && (IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom);
  if (hasOut) chips.push(`<span class="is2-ctx-chip snap">${_is2Esc(T('is2.chip.outpaint', 'Expand Frame'))}</span>`);
  if (IS2.refs.length) chips.push(`<span class="is2-ctx-chip snap">${_is2Esc(T('is2.chip.refs', '{n} refs', { n: IS2.refs.length }))}</span>`);
  if (IS2.activeLoras.length) chips.push(`<span class="is2-ctx-chip pin">${_is2Esc(T('is2.js.chip_loras', '{n} LoRA', { n: IS2.activeLoras.length }))}</span>`);
  const el = _is2$('is2CtxChips');
  if (el) el.innerHTML = chips.join('');

  const lbl = _is2$('is2GenLabel');
  if (lbl) {
    lbl.textContent = IS2.busy
      ? T('is2.js.gen_rendering', 'Rendering…')
      : hasOut
      ? T('is2.gen.fill', 'Fill Frame')
      : (IS2.hasMask && IS2.pins.length)
        ? T('is2.gen.apply', 'Apply Edit')
        : IS2.hasMask
          ? T('is2.gen.inpaint', 'Change this part')
          : IS2.pins.length
            ? T('is2.gen.pin', 'Apply Pin Edit')
            : T('is2.js.gen_generate', 'Generate');
  }
}

function is2SyncUI() {
  is2SyncProjectBar();
  const hasArt = IS2.layers.length > 0;
  _is2SyncUndo();
  const empty = _is2$('is2EmptyState');
  const xform = _is2$('is2Transform');
  const finBar = _is2$('is2FinishBar');
  const toolPill = _is2$('is2ToolPill');
  if (empty) empty.hidden = hasArt || !!IS2.switching;
  if (xform) xform.hidden = !hasArt;
  if (finBar) finBar.hidden = !hasArt;
  if (toolPill) toolPill.hidden = !hasArt;

  const frameTag = _is2$('is2EmptyFrameTag');
  if (frameTag) frameTag.textContent = `${IS2.aspect} · ${IS2.natW} × ${IS2.natH}`;

  const ab = _is2$('is2Artboard');
  if (ab) {
    ab.classList.toggle('is2-mode-move', IS2.tool === 'move');
    ab.classList.toggle('is2-mode-brush', IS2.tool === 'brush');
    ab.classList.toggle('is2-mode-erase', IS2.tool === 'erase');
    ab.classList.toggle('is2-mode-select', IS2.tool === 'select');
    ab.classList.toggle('is2-mode-pin', IS2.tool === 'pin');
  }

  const bSub = _is2$('is2BrushSub');
  const erSub = _is2$('is2EraseSub');
  const sSub = _is2$('is2SelectSub');
  const eSub = _is2$('is2ExpandSub');
  const cSub = _is2$('is2CompareSub');
  if (bSub) bSub.hidden = !hasArt || IS2.tool !== 'brush';
  if (erSub) erSub.hidden = !hasArt || IS2.tool !== 'erase';
  if (sSub) {
    sSub.hidden = !hasArt || IS2.tool !== 'select';
    const stEmpty = _is2$('is2SelStageEmpty');
    const stAct = _is2$('is2SelStageActive');
    const hasSel = !!(IS2.hasMask || IS2.segPoints.length);
    if (stEmpty) stEmpty.hidden = hasSel;
    if (stAct) stAct.hidden = !hasSel;
    document.querySelectorAll('[data-is2-segmode]').forEach(b => {
      b.classList.toggle('active', b.dataset.is2Segmode === (IS2.segClickMode || 'add'));
    });
  }
  if (eSub) eSub.hidden = !hasArt || IS2.tool !== 'expand';
  if (cSub) cSub.hidden = !hasArt || !IS2.compare;

  document.querySelectorAll('[data-is2-tool]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.is2Tool === IS2.tool && !IS2.compare);
  });
  const cmpBtn = _is2$('is2CompareBtn');
  const finCmp = _is2$('is2FinCompareBtn');
  if (cmpBtn) cmpBtn.classList.toggle('active', IS2.compare);
  if (finCmp) finCmp.classList.toggle('active', IS2.compare);

  const cmpLayer = _is2$('is2CompareLayer');
  const cmpImg = _is2$('is2CompareBeforeImg');
  const cmpClip = _is2$('is2CompareClip');
  const cmpDiv = _is2$('is2CmpDivider');
  if (cmpLayer) {
    const showCmp = hasArt && (IS2.compare || IS2.peekingBefore);
    cmpLayer.hidden = !showCmp;
    if (showCmp && cmpImg) {
      const nodes = (IS2.tree && IS2.tree.nodes) || [];
      const beforeNode = nodes.find(n => n.id === IS2.beforeNodeId) || nodes[0];
      const activeNode = nodes.find(n => n.id === IS2.activeNodeId) || nodes[nodes.length - 1];
      const beforePath = (beforeNode && beforeNode.path) || _is2ActiveImagePath();
      if (beforePath) cmpImg.src = _is2ImgUrl(beforePath);
      cmpImg.style.width = IS2.stageW + 'px';
      const lLbl = _is2$('is2CmpLeftLbl');
      const rLbl = _is2$('is2CmpRightLbl');
      if (lLbl && beforeNode) lLbl.textContent = T('is2.js.cmp_before', 'BEFORE · {v} {l}', { v: beforeNode.ver, l: _is2VersionName(beforeNode) });
      if (rLbl && activeNode) rLbl.textContent = T('is2.js.cmp_after', 'AFTER · {v} {l}', { v: activeNode.ver, l: _is2VersionName(activeNode) });
    }
    if (cmpClip && cmpDiv) {
      if (IS2.peekingBefore) {
        cmpClip.style.width = '100%';
        cmpDiv.style.display = 'none';
      } else {
        cmpDiv.style.display = '';
        cmpClip.style.width = IS2.comparePct + '%';
        cmpDiv.style.left = IS2.comparePct + '%';
      }
    }
  }

  const saveBtn = _is2$('is2FinSaveBtn');
  if (saveBtn) saveBtn.hidden = !hasArt;

  const job = _is2ActiveJob();
  const tier = _is2ActiveTier();
  const mName = _is2$('is2ModelName');
  const mSub = _is2$('is2ModelSub');
  if (IS2.communityActive) {
    if (mName) mName.textContent = IS2.communityActive.repo_id.split('/').pop();
    if (mSub) mSub.textContent = '· ' + T('is2.js.comm_pill_sub', 'Unofficial HF');
  } else {
    if (mName) mName.textContent = job.name;
    if (mSub) mSub.textContent = '· ' + job.shortJob;
  }
  const rMag = _is2$('is2AdvRowMagic');
  const rMng = _is2$('is2AdvRowMing');
  const rH3 = _is2$('is2AdvRowH3');
  if (rMag) rMag.hidden = IS2.communityActive || IS2.jobId !== 'ideogram46';
  const speedRow = _is2$('is2MingSpeedRow');
  if (speedRow) speedRow.hidden = !!IS2.communityActive || IS2.jobId !== 'ming' || !_is2Status(tier.engine).pro_sec_per_image;
  if (speedRow && !speedRow.hidden) _is2SetSwitch(_is2$('is2MingSpeed'), !!_is2$('imgStudioMingProSpeed')?.checked);
  if (rMng) rMng.hidden = IS2.communityActive || IS2.jobId !== 'ming';
  if (rH3) rH3.hidden = IS2.communityActive || (IS2.jobId !== 'h3image' && IS2.jobId !== 'ph3image');
  const aVal = _is2$('is2AspectVal');
  if (aVal) aVal.textContent = IS2.aspect;
  const qVal = _is2$('is2QualityVal');
  if (qVal) qVal.textContent = tier ? tier.label : T('is2.tier.standard', 'Standard');
  const cVal = _is2$('is2CountVal');
  if (cVal) cVal.textContent = '×' + IS2.count;
  const sp = _is2$('is2SnapPill');
  if (sp) sp.classList.toggle('off', !IS2.snapback);

  const bCur = _is2$('is2BrushCursor');
  if (bCur && IS2.tool !== 'brush') bCur.hidden = true;
  _is2$('is2BrushDrawBtn')?.classList.toggle('active', IS2.brushMode !== 'eraser');
  _is2$('is2BrushEraseBtn')?.classList.toggle('active', IS2.brushMode === 'eraser');

  is2RenderLayersPanel();
  is2RenderSelection();
  is2RenderRefsPanel();
  is2RenderRightRail();
  is2RenderPins();
  is2RenderSegPts();
  is2RenderLoras();
  is2RenderPopovers();
  is2RenderOutpaintBox();
  is2SyncPromptContext();
}

function _is2ClosePopovers() {
  ['is2ModelPop', 'is2AspectPop', 'is2QualityPop', 'is2CountPop', 'is2LoraPop', 'is2AdvPop', 'is2RefPickPop', 'is2ForkPopover'].forEach(id => {
    const el = _is2$(id); if (el) el.hidden = true;
  });
  ['is2ModelBtn', 'is2AspectBtn', 'is2QualityBtn', 'is2CountBtn', 'is2LoraBtn', 'is2AdvBtn', 'is2DockRefBtn'].forEach(id => {
    const el = _is2$(id); if (el) el.classList.remove('open');
  });
}

function _is2TogglePopover(popId, btnId) {
  const pop = _is2$(popId);
  const btn = _is2$(btnId);
  if (!pop) return;
  const wantOpen = pop.hidden;
  _is2ClosePopovers();
  if (wantOpen) {
    pop.hidden = false;
    if (btn) btn.classList.add('open');
  }
}

function is2SetTool(t) {
  IS2.tool = t;
  IS2.compare = false;
  if (t !== 'pin') IS2.pins.forEach(p => { p.open = false; });
  if (t === 'expand' && !(IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom)) {
    is2ApplyExpandPreset(Math.abs((IS2.natW || 1) / (IS2.natH || 1) / (16 / 9) - 1) < 0.03 ? '21:9' : '16:9');
  }
  is2SyncUI();
  is2FitStage();
}

function _is2ApplyZoom() {
  const xf = _is2$('is2Transform');
  if (xf) xf.style.transform = `translate(${IS2.panX}px, ${IS2.panY}px) scale(${IS2.zoom})`;
  const zp = _is2$('is2ZoomPct');
  if (zp) zp.textContent = IS2.zoom === 1 ? T('is2.js.zoom_fit', 'Fit · 100%') : `${Math.round(IS2.zoom * 100)}%`;
}

function _is2CheckResponsiveRails() {
  const ws = _is2$('imageStudio2');
  if (!ws || !IS2.active) return;
  if (window.innerWidth < 1120 && !IS2._userToggledRails) {
    ws.classList.add('is2-left-collapsed', 'is2-right-collapsed');
  }
}

// ---- the keys belong to what is on top ----------------------------------------
const IS2_WINDOWS = ['is2CtxMenu', 'is2ShortcutsModal', 'is2ContactModal', 'is2ProjectsModal'];
function _is2OnTop() { return IS2_WINDOWS.map(_is2$).find(w => w && !w.hidden && w.offsetParent !== null || w && !w.hidden && getComputedStyle(w).position === 'fixed') || null; }
function _is2Reach(box) { return [...box.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex="0"]')].filter(q => !q.disabled && q.type !== 'hidden' && q.tabIndex >= 0 && q.offsetParent !== null); }
// Opened: the keys are inside, and Tab stays there. Closed: they are back on what opened it.
function _is2KeepFocus() {
  const from = new Map();
  IS2_WINDOWS.map(_is2$).filter(Boolean).forEach(w => new MutationObserver(() => {
    if (!w.hidden) {
      if (from.has(w)) return;
      from.set(w, document.activeElement);
      setTimeout(() => { if (!w.hidden && !w.contains(document.activeElement)) { if (w.id === 'is2CtxMenu') return void (w.tabIndex = -1, w.focus({ preventScroll: true })); (_is2Reach(w).find(q => q.tagName === 'BUTTON' && !q.matches('[aria-label], .is2-icon-btn')) || _is2Reach(w)[0])?.focus({ preventScroll: true }); } }, 60);
    } else if (from.has(w)) {
      const was = from.get(w), lost = !document.activeElement || document.activeElement === document.body || w.contains(document.activeElement);
      from.delete(w);
      if (lost && was && was.isConnected && was !== document.body) was.focus({ preventScroll: true });
    }
  }).observe(w, { attributes: true, attributeFilter: ['hidden'] }));
  // A row of a list is chosen by Enter or Space, and stays the one the keys are on.
  _is2$('imageStudio2')?.addEventListener('keydown', (e) => {
    const row = e.target;
    if ((e.key !== 'Enter' && e.key !== ' ') || e.metaKey || e.ctrlKey || !row.matches?.('.is2-layer-row, .is2-tree-node, .is2-shot-thumb-wrap')) return;
    e.preventDefault();
    e.stopPropagation();
    row.click();
    const id = row.dataset.is2Lid ? `[data-is2-lid="${row.dataset.is2Lid}"]` : row.dataset.is2Nid ? `[data-is2-nid="${row.dataset.is2Nid}"]` : '';
    if (id) requestAnimationFrame(() => { if (!row.isConnected) document.querySelector(`#imageStudio2 ${id}`)?.focus({ preventScroll: true }); });
  });
  window.addEventListener('keydown', (e) => {
    const w = e.key === 'Tab' && IS2.active ? _is2OnTop() : null;
    if (!w) return;
    const all = _is2Reach(w), at = all.indexOf(document.activeElement), last = all.length - 1;
    if (!all.length || (at > 0 && at < last) || (at === 0 && !e.shiftKey && last) || (at === last && e.shiftKey && last)) return;
    e.preventDefault();
    all[at < 0 ? (e.shiftKey ? last : 0) : at === 0 ? last : 0].focus();
  }, true);
}

function _is2InitOnce() {
  if (IS2.inited) return;
  IS2.inited = true;
  _is2Count('open');
  const ws = _is2$('imageStudio2');
  if (!ws) return;

  _is2$('is2CollapseLeft')?.addEventListener('click', () => { IS2._userToggledRails = true; ws.classList.add('is2-left-collapsed'); setTimeout(is2FitStage, 190); });
  _is2$('is2ReopenLeft')?.addEventListener('click', () => { IS2._userToggledRails = true; ws.classList.remove('is2-left-collapsed'); setTimeout(is2FitStage, 190); });
  _is2$('is2CollapseRight')?.addEventListener('click', () => { IS2._userToggledRails = true; ws.classList.add('is2-right-collapsed'); setTimeout(is2FitStage, 190); });
  _is2$('is2ReopenRight')?.addEventListener('click', () => { IS2._userToggledRails = true; ws.classList.remove('is2-right-collapsed'); setTimeout(is2FitStage, 190); });

  document.querySelectorAll('[data-is2-tool]').forEach(btn => {
    btn.addEventListener('click', () => is2SetTool(btn.dataset.is2Tool));
  });
  const toggleCmp = () => { IS2.compare = !IS2.compare; is2SyncUI(); is2RenderStage(); };
  _is2$('is2CompareBtn')?.addEventListener('click', toggleCmp);
  _is2$('is2FinCompareBtn')?.addEventListener('click', toggleCmp);

  _is2$('is2BrushDrawBtn')?.addEventListener('click', () => {
    IS2.brushMode = 'brush';
    _is2$('is2BrushDrawBtn')?.classList.add('active');
    _is2$('is2BrushEraseBtn')?.classList.remove('active');
  });
  _is2$('is2BrushEraseBtn')?.addEventListener('click', () => {
    IS2.brushMode = 'eraser';
    _is2$('is2BrushEraseBtn')?.classList.add('active');
    _is2$('is2BrushDrawBtn')?.classList.remove('active');
  });
  _is2$('is2BrushSize')?.addEventListener('input', (e) => {
    IS2.brushSize = Number(e.target.value);
    const v = _is2$('is2BrushSizeVal'); if (v) v.textContent = String(IS2.brushSize);
  });
  _is2$('is2BrushFeather')?.addEventListener('input', (e) => {
    IS2.brushFeather = Number(e.target.value);
    const v = _is2$('is2BrushFeatherVal'); if (v) v.textContent = String(IS2.brushFeather);
  });
  _is2$('is2EraseObjBtn')?.addEventListener('click', () => is2EraseMaskedObject());
  _is2$('is2MaskExtractBtn')?.addEventListener('click', is2ExtractSelectedLayer);
  _is2$('is2ClearMaskBtn')?.addEventListener('click', is2ClearMask);
  _is2$('is2InvertMaskBtn')?.addEventListener('click', is2InvertMask);

  const runWholeSubj = () => {
    IS2.segPoints = [];
    IS2.segFromPreset = true;
    IS2.segClickMode = 'add';
    is2RunSegment('subject', { applyAsCutout: false });
  };
  _is2$('is2AutoSubjBtn')?.addEventListener('click', runWholeSubj);
  _is2$('is2AutoSubjBtn2')?.addEventListener('click', runWholeSubj);
  _is2$('is2AutoBgBtn')?.addEventListener('click', () => {
    IS2.segPoints = [];
    IS2.segFromPreset = true;
    IS2.segClickMode = 'add';
    is2RunSegment('background', { applyAsCutout: false });
  });
  _is2$('is2AutoRgbaBtn')?.addEventListener('click', () => {
    if (IS2.segPoints.length && !IS2.segFromPreset) is2RunSegment('point', { applyAsCutout: true, points: IS2.segPoints });
    else is2RunSegment('subject', { applyAsCutout: true });
  });
  document.querySelectorAll('[data-is2-segmode]').forEach(btn => {
    btn.addEventListener('click', () => {
      IS2.segClickMode = btn.dataset.is2Segmode || 'add';
      document.querySelectorAll('[data-is2-segmode]').forEach(b => b.classList.toggle('active', b === btn));
    });
  });
  _is2$('is2SelEraseBtn')?.addEventListener('click', () => is2EraseMaskedObject());
  _is2$('is2SelInvertBtn')?.addEventListener('click', is2InvertMask);
  _is2$('is2SelInpaintBtn')?.addEventListener('click', () => {
    const inp = _is2$('is2PromptInput');
    if (inp) {
      inp.focus();
      _is2Toast(T('is2.select.inpaint_prompt_hint', 'Describe what should replace the selected area, then press Generate (⌘↵)'), { autoHideMs: 3400 });
    }
  });
  _is2$('is2ExtractLayerBtn')?.addEventListener('click', is2ExtractSelectedLayer);
  _is2$('is2SplitLayersBtn')?.addEventListener('click', is2SplitLayers);
  _is2$('is2LayersSplitBtn')?.addEventListener('click', is2SplitLayers);
  _is2$('is2FinCutoutSubjBtn')?.addEventListener('click', is2SplitLayers);
  _is2$('is2ClearSegPtsBtn')?.addEventListener('click', () => {
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    IS2.segClickMode = 'add';
    is2ClearMask();
    _is2Toast('');
    is2SyncUI();
  });
  _is2$('is2FinRemoveBgBtn')?.addEventListener('click', is2SmartRemoveBg);

  // Floating Contextual Layer Quick-Bar (Left-Click Menu)
  _is2$('is2QbCutoutBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId);
    if (sel && sel.type === 'text') {
      const inp = _is2$('is2TextLayerInput');
      if (inp) { inp.focus(); inp.select(); }
    } else {
      is2CutOutSelectedLayerSubject(sel);
    }
  });
  _is2WirePromptDrawer();
  _is2WireOutline();
  _is2$('is2QbDupBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2DuplicateSelectedLayers(); });
  _is2$('is2QbUpBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2MoveSelectedLayerOrder('up'); });
  _is2$('is2QbDownBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2MoveSelectedLayerOrder('down'); });
  _is2$('is2QbFlipBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2FlipSelectedLayer(); });
  _is2$('is2QbDelBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2DeleteSelectedLayers(); });
  _is2$('is2QbMoreBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    is2OpenContextMenu(r.left, r.bottom + 6);
  });

  _is2$('is2FinUpscale2xBtn')?.addEventListener('click', () => is2RunUpscale(2, 'fast'));
  _is2$('is2FinUpscale4kBtn')?.addEventListener('click', () => is2RunUpscale(4, 'seedvr2_4k'));
  _is2$('is2FinSaveBtn')?.addEventListener('click', () => is2DownloadComposite({ format: 'png' }));
  _is2$('is2FinPsdBtn')?.addEventListener('click', is2ExportLayeredPsd);
  _is2$('is2EraseSize')?.addEventListener('input', (e) => {
    IS2.brushSize = Number(e.target.value);
    const v = _is2$('is2EraseSizeVal'); if (v) v.textContent = `${IS2.brushSize}px`;
    const bs = _is2$('is2BrushSize'); if (bs) bs.value = String(IS2.brushSize);
    const bv = _is2$('is2BrushSizeVal'); if (bv) bv.textContent = String(IS2.brushSize);
  });
  _is2$('is2FinAnimateBtn')?.addEventListener('click', async () => {
    const hasOverlays = IS2.layers.some(l => l.visible && !l.isBase);
    _is2Toast(T('is2.fin.to_video', 'Taking the picture over to Video…'), { busy: true });
    const path = hasOverlays
      ? ((await _is2ExportCompositePath({ includeText: true, name: ((IS2.tree && IS2.tree.name) || IS2.draftProjectName || '').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'stage' })) || _is2ActiveImagePath())
      : _is2ActiveImagePath();
    _is2Toast('');
    if (!path) return;
    _is2Count('animate');
    const prompt = (_is2$('is2PromptInput') || {}).value || '';
    if (typeof animateFromPhoto === 'function') animateFromPhoto({ path, prompt, framed: true });
    if (typeof selectOutput === 'function') { try { selectOutput(path, { autoplay: false }); } catch (_) {} }
  });

  document.querySelectorAll('[data-is2-expand]').forEach(btn => {
    btn.addEventListener('click', () => is2ApplyExpandPreset(btn.dataset.is2Expand));
  });

  _is2$('is2AddTextBtn')?.addEventListener('click', is2AddTextLayer);
  _is2$('is2AddImgBtn')?.addEventListener('click', () => { IS2._fileTarget = 'canvas'; _is2$('is2FileInput')?.click(); });
  _is2$('is2EmptyUploadBtn')?.addEventListener('click', () => { IS2._fileTarget = 'canvas'; _is2$('is2FileInput')?.click(); });
  _is2$('is2EmptyRefBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (_is2AllLibraryRefCandidates().length) {
      is2RenderDockRefs();
      _is2TogglePopover('is2RefPickPop', 'is2DockRefBtn');
    } else {
      IS2._fileTarget = 'ref';
      IS2._pinRefTargetId = null;
      _is2$('is2FileInput')?.click();
    }
  });
  _is2$('is2RefDropzone')?.addEventListener('click', () => { IS2._fileTarget = 'ref'; IS2._pinRefTargetId = null; _is2$('is2FileInput')?.click(); });
  _is2$('is2RefPopUploadBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    _is2ClosePopovers();
    IS2._fileTarget = 'ref';
    IS2._pinRefTargetId = null;
    _is2$('is2FileInput')?.click();
  });
  _is2$('is2ClearRefsBtn')?.addEventListener('click', () => { IS2.refs = []; is2RenderRefsPanel(); is2SyncPromptContext(); });
  _is2$('is2FileInput')?.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length) {
      is2HandleDroppedFiles(e.target.files, { target: IS2._fileTarget || 'canvas' });
      e.target.value = '';
    }
  });
  _is2$('is2TextLayerInput')?.addEventListener('input', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'text');
    if (sel) { sel.text = e.target.value; is2RenderStage(); is2RenderLayersPanel(); }
  });
  _is2$('is2TextSizeRange')?.addEventListener('input', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'text');
    if (sel) { sel.size = Number(e.target.value) / 380; is2RenderStage(); }
  });

  // Drag-resizable Left & Right rails (persisted in localStorage)
  const wireRailResizer = (handleId, side, cssVar, minW, maxW, storageKey) => {
    const handle = _is2$(handleId);
    const root = _is2$('imageStudio2');
    if (!handle || !root) return;
    try {
      const saved = parseInt(localStorage.getItem(storageKey) || '0', 10);
      if (saved >= minW && saved <= maxW) root.style.setProperty(cssVar, `${saved}px`);
    } catch (_) {}
    handle.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      handle.setPointerCapture(ev.pointerId);
      handle.classList.add('dragging');
      root.classList.add('is2-resizing');
      const startX = ev.clientX;
      const rail = _is2$(side === 'left' ? 'is2LeftRail' : 'is2RightRail');
      const startW = rail ? rail.getBoundingClientRect().width : minW;
      let curW = startW;
      const onMove = (m) => {
        const dx = side === 'left' ? (m.clientX - startX) : (startX - m.clientX);
        curW = Math.max(minW, Math.min(maxW, Math.round(startW + dx)));
        root.style.setProperty(cssVar, `${curW}px`);
        is2FitStage();
      };
      const onUp = () => {
        handle.classList.remove('dragging');
        root.classList.remove('is2-resizing');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try { localStorage.setItem(storageKey, String(curW)); } catch (_) {}
        is2FitStage();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  };
  wireRailResizer('is2LeftResizer', 'left', '--is2-left-w', 220, 440, 'phosphene_is2_left_w');
  wireRailResizer('is2RightResizer', 'right', '--is2-right-w', 220, 400, 'phosphene_is2_right_w');
  _is2$('is2TextFont')?.addEventListener('change', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'text');
    if (sel) { sel.font = e.target.value || 'sans'; is2RenderStage(); }
  });
  _is2$('is2TextCustomColor')?.addEventListener('input', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'text');
    if (sel) { sel.color = e.target.value; is2RenderStage(); }
  });
  _is2$('is2LayerOpacity')?.addEventListener('input', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId);
    if (!sel) return;
    const pct = Math.max(5, Math.min(100, Number(e.target.value)));
    if (IS2._fading !== sel.id) { _is2PushLayerUndo(); IS2._fading = sel.id; }
    sel.opacity = pct / 100;
    const ov = _is2$('is2LayerOpacityVal'); if (ov) ov.textContent = `${pct}%`;
    is2RenderStage();
  });
  _is2$('is2LayerOpacity')?.addEventListener('change', () => { IS2._fading = ''; _is2ScheduleAutoSave(); });
  _is2$('is2LayerBlend')?.addEventListener('change', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId);
    if (!sel) return;
    _is2PushLayerUndo();
    sel.blend = e.target.value || 'source-over';
    is2RenderStage();
    _is2ScheduleAutoSave();
  });
  _is2$('is2LayerUpBtn')?.addEventListener('click', () => is2MoveSelectedLayerOrder('up'));
  _is2$('is2LayerDownBtn')?.addEventListener('click', () => is2MoveSelectedLayerOrder('down'));
  _is2$('is2LayerDupBtn')?.addEventListener('click', is2DuplicateSelectedLayers);
  _is2$('is2DelLayerBtn')?.addEventListener('click', is2DeleteSelectedLayers);
  _is2$('is2LayerRemBgBtn')?.addEventListener('click', is2SmartRemoveBg);
  _is2$('is2HdCleanBgBtn')?.addEventListener('click', () => is2UpgradeCleanBackground());

  // Layer Adjust & Rotate Drawer (non-destructive Rotate, Exposure, Contrast, Color, Warmth + Match Scene)
  _is2$('is2LayerAdjToggleBtn')?.addEventListener('click', () => {
    const dr = _is2$('is2LayerAdjDrawer');
    const btn = _is2$('is2LayerAdjToggleBtn');
    if (!dr) return;
    const open = dr.hidden;
    dr.hidden = !open;
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.textContent = open
        ? T('is2.layers.adj_toggle_open', 'Adjust & Rotate ▾')
        : T('is2.layers.adj_toggle_closed', 'Adjust & Rotate ▸');
    }
  });
  const wireAdjSlider = (id, key, isRot = false) => {
    const inp = _is2$(id);
    if (!inp) return;
    let undoPushed = false;
    inp.addEventListener('pointerdown', () => { undoPushed = false; });
    inp.addEventListener('input', () => {
      const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img');
      if (!sel) return;
      if (!undoPushed) { _is2PushLayerUndo(); undoPushed = true; }
      const val = Number(inp.value);
      if (isRot) sel.rot = val;
      else sel.adj = { ..._is2LayerAdj(sel), [key]: val };
      is2RenderStage();
    });
    inp.addEventListener('change', () => { _is2ScheduleAutoSave(); });
  };
  wireAdjSlider('is2AdjRot', 'rot', true);
  wireAdjSlider('is2AdjExp', 'exp');
  wireAdjSlider('is2AdjCon', 'con');
  wireAdjSlider('is2AdjSat', 'sat');
  wireAdjSlider('is2AdjWarm', 'warm');
  _is2$('is2AdjMatchBtn')?.addEventListener('click', is2MatchLayerToScene);
  _is2$('is2AdjResetBtn')?.addEventListener('click', () => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img');
    if (!sel) return;
    _is2PushLayerUndo();
    sel.rot = 0;
    sel.adj = { exp: 100, con: 100, sat: 100, warm: 0 };
    is2RenderStage();
    _is2ScheduleAutoSave();
  });

  document.querySelectorAll('[data-is2-reftab]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-is2-reftab]').forEach(b => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
      });
      IS2.refTab = btn.dataset.is2Reftab;
      is2RenderRefsPanel();
    });
  });

  document.querySelectorAll('[data-is2-starter]').forEach(btn => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.is2Starter;
      const inp = _is2$('is2PromptInput');
      if (k === 'cinematic') {
        IS2.jobId = 'ideogram46'; IS2.aspect = '16:9';
        if (inp) inp.value = T('is2.starter.cinematic_prompt', 'Cinematic 35mm still inside a rain-streaked night train dining car, warm tungsten table lamps, deep shadows');
      } else if (k === 'poster') {
        IS2.jobId = 'ideogram46'; IS2.aspect = '3:4';
        if (inp) inp.value = T('is2.starter.poster_prompt', 'Swiss modernist exhibition poster reading "PHOSPHENE" in bold white grotesque lettering over deep obsidian and cobalt');
      } else if (k === 'rgba') {
        IS2.jobId = 'ming'; IS2.aspect = '1:1';
        _is2SetSwitch(_is2$('is2AdvMingRgba'), true);
        if (inp) inp.value = T('is2.starter.rgba_prompt', 'Isolated studio product photo of a brushed titanium espresso cup, clean crisp edges, transparent background');
      }
      is2SyncToForm();
      is2SyncUI();
      if (inp) inp.focus();
    });
  });

  _is2$('is2RecallCloseBtn')?.addEventListener('click', () => { const el = _is2$('is2RecallToast'); if (el) el.hidden = true; });
  _is2$('is2RecallLoadBtn')?.addEventListener('click', () => {
    const rec = IS2.recallPending;
    if (rec && rec.meta) {
      const inp = _is2$('is2PromptInput');
      if (inp && rec.meta.prompt) inp.value = rec.meta.prompt;
      if (rec.meta.seed != null && _is2$('is2AdvSeed')) _is2$('is2AdvSeed').value = String(rec.meta.seed);
      if (rec.meta.aspect && IS2_ASPECTS.includes(rec.meta.aspect)) IS2.aspect = rec.meta.aspect;
      is2SyncToForm();
      is2SyncUI();
    }
    const el = _is2$('is2RecallToast'); if (el) el.hidden = true;
  });
  _is2$('is2RecallCanvasBtn')?.addEventListener('click', () => {
    const rec = IS2.recallPending;
    if (rec && rec.path) _is2PhotoIn(rec.path, rec.name);
    const el = _is2$('is2RecallToast'); if (el) el.hidden = true;
  });

  _is2$('is2DockRefBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2RenderDockRefs(); _is2TogglePopover('is2RefPickPop', 'is2DockRefBtn'); });
  document.querySelectorAll('[data-is2-rptab]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      IS2.refPopTab = btn.dataset.is2Rptab || 'chars';
      is2RenderDockRefs();
    });
  });
  _is2$('is2ModelBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2ModelPop', 'is2ModelBtn'); });
  _is2$('is2AspectBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2AspectPop', 'is2AspectBtn'); });
  _is2$('is2QualityBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2QualityPop', 'is2QualityBtn'); });
  _is2$('is2CountBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2CountPop', 'is2CountBtn'); });
  _is2$('is2LoraBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2LoraPop', 'is2LoraBtn'); });
  _is2$('is2AdvBtn')?.addEventListener('click', (e) => { e.stopPropagation(); _is2TogglePopover('is2AdvPop', 'is2AdvBtn'); _is2RefreshToolsStatus(); });
  _is2$('is2LoraBrowseBtn')?.addEventListener('click', () => {
    _is2ClosePopovers();
    if (typeof openCivitaiModal === 'function') openCivitaiModal();
    else _is2Toast(T('is2.js.lora_browse_note', 'Drop .safetensors LoRAs in your Phosphene loras/ folder and they appear here automatically.'), { autoHideMs: 3600 });
  });
  _is2$('is2GridBtn')?.addEventListener('click', is2OpenContactSheet);
  _is2$('is2ContactClose')?.addEventListener('click', () => { const m = _is2$('is2ContactModal'); if (m) m.hidden = true; });
  _is2$('is2ContactModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.hidden = true; });
  _is2$('is2HelpBtn')?.addEventListener('click', () => is2ToggleShortcuts(true, 'guide'));
  _is2$('is2ShortcutsClose')?.addEventListener('click', () => is2ToggleShortcuts(false));
  _is2$('is2ShortcutsModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) is2ToggleShortcuts(false); });
  document.querySelectorAll('[data-is2-gtab]').forEach(btn => {
    btn.addEventListener('click', () => is2ToggleShortcuts(true, btn.dataset.is2Gtab || 'guide'));
  });
  _is2$('is2OpenFullDocsBtn')?.addEventListener('click', () => {
    is2ToggleShortcuts(false);
    if (typeof docsOpenView === 'function') docsOpenView('images');
    else if (typeof openDocs === 'function') openDocs('images');
  });
  document.querySelectorAll('[data-is2-try]').forEach(btn => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.is2Try;
      is2ToggleShortcuts(false);
      if (act === 'cutout') is2SplitLayers();
      else if (act === 'projects') is2OpenProjectsGallery();
      else if (act) is2SetTool(act);
    });
  });
  _is2$('is2LiveStopBtn')?.addEventListener('click', _is2StopRender);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#is2PromptDock')) _is2ClosePopovers();
    if (!e.target.closest('#is2CtxMenu, #is2QbMoreBtn')) is2CloseContextMenu();
  });

  _is2$('is2AdvSnapback')?.addEventListener('click', (e) => {
    IS2.snapback = !IS2.snapback;
    _is2SetSwitch(e.currentTarget, IS2.snapback);
    is2SyncUI();
  });
  _is2$('is2AdvMagic')?.addEventListener('click', (e) => {
    const on = !e.currentTarget.classList.contains('on');
    _is2SetSwitch(e.currentTarget, on);
    const leg = _is2$('imgStudioIdeo46MagicPrompt');
    if (leg) { leg.checked = on; if (typeof ideogram46MagicToggle === 'function') ideogram46MagicToggle(); }
  });
  _is2$('is2AdvMingRgba')?.addEventListener('click', (e) => {
    const on = !e.currentTarget.classList.contains('on');
    _is2SetSwitch(e.currentTarget, on);
    const leg = _is2$('imgStudioMingTransparent');
    if (leg) leg.checked = on;
  });
  _is2$('is2AdvH3Skin')?.addEventListener('click', (e) => {
    const on = !e.currentTarget.classList.contains('on');
    _is2SetSwitch(e.currentTarget, on);
    const leg = _is2$('imgStudioH3Skin');
    if (leg) { leg.checked = on; if (typeof h3ImageSkinChanged === 'function') h3ImageSkinChanged(); }
  });
  _is2$('is2MingSpeed')?.addEventListener('click', () => {
    const box = _is2$('imgStudioMingProSpeed');
    if (box) { box.click(); is2SyncUI(); }
  });
  _is2$('imgStudioEngine')?.addEventListener('change', () => {
    if (IS2.active && _is2ActiveTier().engine !== _is2$('imgStudioEngine').value) {
      is2SyncFromForm();
      is2SyncUI();
    }
  });
  _is2$('is2InstallLamaBtn')?.addEventListener('click', () => is2DownloadTool('lama'));
  _is2$('is2InstallSam2Btn')?.addEventListener('click', () => is2DownloadTool('sam2'));
  _is2$('is2InstallEsrganBtn')?.addEventListener('click', () => is2DownloadTool('realesrgan_x2'));
  document.querySelectorAll('[data-is2-mtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      IS2.modelTab = btn.dataset.is2Mtab || 'official';
      is2RenderPopovers();
      if (IS2.modelTab === 'community' && !IS2.communityResults.length) is2SearchCommunityModels();
    });
  });
  _is2$('is2CommAckChk')?.addEventListener('change', (e) => { IS2.communityAck = !!e.target.checked; });
  _is2$('is2CommSearchBtn')?.addEventListener('click', is2SearchCommunityModels);
  _is2$('is2CommSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); is2SearchCommunityModels(); }
  });
  document.querySelectorAll('[data-is2-cfam]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-is2-cfam]').forEach(b => b.classList.toggle('active', b === btn));
      IS2.communityFamily = btn.dataset.is2Cfam || 'all';
      is2SearchCommunityModels();
    });
  });

  _is2$('is2GenBtn')?.addEventListener('click', () => is2Generate());
  _is2$('is2PromptInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      is2Generate();
    }
  });
  _is2$('is2StopBtn')?.addEventListener('click', _is2StopRender);
  _is2$('is2BranchBtn')?.addEventListener('click', _is2SaveVersion);

  // Studio Project Bar & Projects Gallery wiring
  _is2$('is2ProjectsBtn')?.addEventListener('click', () => is2OpenProjectsGallery());
  _is2$('is2ProjectsClose')?.addEventListener('click', () => { const m = _is2$('is2ProjectsModal'); if (m) m.hidden = true; });
  _is2$('is2ProjectsModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.hidden = true; });
  _is2$('is2ProjSearch')?.addEventListener('input', (e) => {
    IS2.projQuery = e.target.value || '';
    IS2.projPageLimit = 24;
    is2RenderProjectsModal();
  });
  document.querySelectorAll('[data-is2-pflt]').forEach(btn => {
    btn.addEventListener('click', () => {
      IS2.projFilter = btn.dataset.is2Pflt || 'all';
      IS2.projPageLimit = 24;
      document.querySelectorAll('[data-is2-pflt]').forEach(b => b.classList.toggle('active', b === btn));
      is2RenderProjectsModal();
    });
  });
  _is2$('is2ProjSort')?.addEventListener('change', (e) => {
    IS2.projSort = e.target.value || 'updated';
    is2RenderProjectsModal();
  });
  document.querySelectorAll('[data-is2-pview]').forEach(btn => {
    btn.addEventListener('click', () => {
      IS2.projView = btn.dataset.is2Pview || 'grid';
      document.querySelectorAll('[data-is2-pview]').forEach(b => b.classList.toggle('active', b === btn));
      is2RenderProjectsModal();
    });
  });
  _is2$('is2ProjectsLoadMore')?.addEventListener('click', () => {
    IS2.projPageLimit = (IS2.projPageLimit || 24) + 24;
    is2RenderProjectsModal();
  });
  _is2$('is2NewProjectBtn')?.addEventListener('click', () => is2NewProject());
  _is2$('is2ModalNewProjBtn')?.addEventListener('click', () => is2NewProject());
  _is2$('is2SaveSnapBtn')?.addEventListener('click', _is2SaveVersion);
  _is2$('is2ForkMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const fp = _is2$('is2ForkPopover');
    if (fp) fp.hidden = !fp.hidden;
  });
  _is2$('is2ForkVersionBtn')?.addEventListener('click', () => is2ForkVersion());
  _is2$('is2ForkProjectBtn')?.addEventListener('click', () => is2ForkAsNewProject());
  document.addEventListener('click', (e) => {
    const fp = _is2$('is2ForkPopover');
    if (fp && !fp.hidden && !e.target.closest('.is2-proj-fork-wrap')) fp.hidden = true;
  });
  const projNameInp = _is2$('is2ProjectName');
  projNameInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); projNameInp.blur(); }
    if (e.key === 'Escape') { projNameInp.value = (IS2.tree && IS2.tree.name) || IS2.draftProjectName || ''; projNameInp.blur(); }
  });
  projNameInp?.addEventListener('blur', () => {
    const v = (projNameInp.value || '').trim();
    if (v) is2RenameActiveProject(v);
  });

  const pd = _is2$('is2PromptDock');
  if (pd) {
    pd.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); pd.classList.add('dragover'); });
    pd.addEventListener('dragleave', () => pd.classList.remove('dragover'));
    pd.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); pd.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        is2HandleDroppedFiles(e.dataTransfer.files, { target: 'ref' });
      }
    });
  }
  const cz = _is2$('is2CanvasZone');
  if (cz) {
    cz.addEventListener('dragover', (e) => { e.preventDefault(); if ([...(e.dataTransfer?.types || [])].includes('Files')) cz.classList.add('dragover'); });
    cz.addEventListener('dragleave', () => cz.classList.remove('dragover'));
    cz.addEventListener('drop', (e) => {
      e.preventDefault(); cz.classList.remove('dragover');
      const r = _is2StageRect(), spot = r && e.clientX >= r.left && e.clientX <= r.left + r.width ? (e.clientX - r.left) / Math.max(1, r.width) : null;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        is2HandleDroppedFiles(e.dataTransfer.files, { target: 'canvas', spot });
      }
    });
  }
  const dz = _is2$('is2RefDropzone');
  if (dz) {
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault(); dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        is2HandleDroppedFiles(e.dataTransfer.files, { target: 'ref' });
      }
    });
  }

  const vp = _is2$('is2Viewport');
  let panDrag = null;
  vp?.addEventListener('wheel', (e) => {
    if (!IS2.layers.length) return;
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    const oldZoom = IS2.zoom;
    const rawDelta = Math.max(-140, Math.min(140, e.deltaY));
    const factor = Math.exp(-rawDelta * (e.ctrlKey ? 0.0085 : 0.0022));
    const nextZoom = Math.max(0.35, Math.min(4.0, +(oldZoom * factor).toFixed(3)));
    if (Math.abs(nextZoom - oldZoom) < 1e-4) return;
    // Cursor-anchored zoom so whatever point the user points at stays pinned beneath their mouse!
    const px = e.clientX - (rect.left + rect.width / 2);
    const py = e.clientY - (rect.top + rect.height / 2);
    const ratio = nextZoom / oldZoom;
    IS2.panX = +(px - (px - IS2.panX) * ratio).toFixed(1);
    IS2.panY = +(py - (py - IS2.panY) * ratio).toFixed(1);
    IS2.zoom = nextZoom;
    if (Math.abs(IS2.zoom - 1) < 0.03) { IS2.zoom = 1; IS2.panX = 0; IS2.panY = 0; }
    _is2ApplyZoom();
  }, { passive: false });
  _is2$('is2UndoBtn')?.addEventListener('click', () => is2StepBack(false));
  _is2$('is2RedoBtn')?.addEventListener('click', () => is2StepBack(true));
  _is2$('is2QbUnlockBtn')?.addEventListener('click', (e) => { e.stopPropagation(); is2ToggleSelectedLayerLock(); });
  _is2$('is2ZoomBtn')?.addEventListener('click', () => {
    IS2.zoom = IS2.zoom === 1 ? 1.5 : 1;
    IS2.panX = 0; IS2.panY = 0;
    _is2ApplyZoom();
  });
  vp?.addEventListener('pointerdown', (e) => {
    if (!IS2.spaceDown && e.button !== 1) return;
    panDrag = { sx: e.clientX, sy: e.clientY, ox: IS2.panX, oy: IS2.panY };
    e.preventDefault();
  });
  window.addEventListener('pointermove', (e) => {
    if (!panDrag) return;
    IS2.panX = panDrag.ox + (e.clientX - panDrag.sx);
    IS2.panY = panDrag.oy + (e.clientY - panDrag.sy);
    _is2ApplyZoom();
  });
  window.addEventListener('pointerup', () => { panDrag = null; });

  const mc = _is2$('is2MaskCanvas');
  const bCur = _is2$('is2BrushCursor');
  let brushing = false;
  mc?.addEventListener('pointermove', (e) => {
    if (!bCur) return;
    if (IS2.tool !== 'brush' && IS2.tool !== 'erase' || IS2.spaceDown) { bCur.hidden = true; return; }
    const r = mc.getBoundingClientRect();
    const z = Math.max(0.1, IS2.zoom || 1);
    const x = (e.clientX - r.left) / z;
    const y = (e.clientY - r.top) / z;
    const d = Math.max(8, IS2.brushSize);
    bCur.hidden = false;
    bCur.classList.toggle('is-eraser', IS2.tool === 'brush' && IS2.brushMode === 'eraser');
    bCur.style.left = x + 'px';
    bCur.style.top = y + 'px';
    bCur.style.width = d + 'px';
    bCur.style.height = d + 'px';
    bCur.style.boxShadow = IS2.brushFeather > 0
      ? `0 0 ${Math.round(IS2.brushFeather * 0.45)}px ${(IS2.tool === 'brush' && IS2.brushMode === 'eraser') ? 'rgba(94,234,255,.55)' : 'rgba(255,46,159,.55)'}`
      : 'none';
  });
  mc?.addEventListener('pointerleave', () => { if (bCur) bCur.hidden = true; });
  mc?.addEventListener('pointerdown', (e) => {
    if ((IS2.tool !== 'brush' && IS2.tool !== 'erase') || IS2.spaceDown || IS2.busy) return;
    brushing = true;
    if (IS2.tool === 'erase') {
      IS2.brushMode = 'brush';
      is2ClearMask();
    } else {
      _is2PushMaskUndo();
    }
    const r = mc.getBoundingClientRect();
    _is2DrawBrushDab((e.clientX - r.left) * (mc.width / r.width), (e.clientY - r.top) * (mc.height / r.height));
  });
  window.addEventListener('pointermove', (e) => {
    if (!brushing || !mc) return;
    const r = mc.getBoundingClientRect();
    _is2DrawBrushDab((e.clientX - r.left) * (mc.width / r.width), (e.clientY - r.top) * (mc.height / r.height));
  });
  window.addEventListener('pointerup', () => {
    if (!brushing) return;
    brushing = false;
    _is2RecomputeMaskStats();
    is2SyncUI();
    if (IS2.tool === 'erase' && IS2.hasMask) {
      is2MagicEraseStroke();
    }
  });

  const sc = _is2$('is2StageCanvas');
  let layerDrag = null;
  const _is2HandleSelectClick = (fx, fy, { forceSub = false, forceAdd = false } = {}) => {
    const px = Math.max(0.01, Math.min(0.99, fx));
    const py = Math.max(0.01, Math.min(0.99, fy));
    let mode = IS2.segClickMode || 'add';
    if (forceSub) mode = 'sub';
    else if (forceAdd) mode = 'add';

    // If user started from Whole Subject / Background and clicks to add/remove a missed part,
    // refine the existing mask directly via union/subtract instead of throwing away Whole Subject!
    if (IS2.segFromPreset && IS2.hasMask && mode !== 'new') {
      const mergeOp = mode === 'sub' ? 'sub' : 'add';
      IS2.segPoints.push({ x: px, y: py, positive: mode !== 'sub' });
      is2RenderSegPts();
      is2RunSegment('point', {
        applyAsCutout: false,
        points: [{ x: px, y: py, positive: true }],
        mergeOp,
      });
      return;
    }

    IS2.segFromPreset = false;
    if (mode === 'new' || !IS2.segPoints.length) {
      IS2.segPoints = [{ x: px, y: py, positive: mode !== 'sub' }];
    } else {
      IS2.segPoints.push({ x: px, y: py, positive: mode !== 'sub' });
    }
    is2RenderSegPts();
    is2RunSegment('point', { applyAsCutout: false, points: IS2.segPoints });
  };

  let overAt = 0;
  const overWho = (e) => {
    const ab = _is2$('is2Artboard'), tag = _is2$('is2HoverTag');
    if (!ab || !tag) return;
    let who = null;
    if (e && !e.buttons && IS2.tool === 'move' && !IS2.compare && !IS2.spaceDown && !IS2.busy && !IS2.draggingLayer && !layerDrag && IS2.layers.length) {
      const r = _is2StageRect();
      who = _is2HitTestLayersAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, { includeBase: false, includeLocked: true })[0] || null;
    }
    ab.classList.toggle('is2-over', !!who);
    const show = who && !IS2.selLayerIds.includes(who.id);
    tag.hidden = !show;
    if (!show) return;
    const b = _is2LayerVisualRect(who), s = b, x0 = Math.max(0, s.x), y0 = Math.max(0, s.y), x1 = Math.min(1, s.x + s.w), y1 = Math.min(1, s.y + s.h);
    Object.assign(tag.style, { left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${Math.max(0, x1 - x0) * 100}%`, height: `${Math.max(0, y1 - y0) * 100}%` });
    tag.classList.toggle('is-low', y0 * IS2.stageH < 26);
    const name = `${who.locked ? '🔒 ' : ''}${_is2LayerName(who.type === 'text' ? who.text : who.name)}`;
    if (tag.firstElementChild.textContent !== name) tag.firstElementChild.textContent = name;
  };
  sc?.addEventListener('pointermove', (e) => { const now = performance.now(); if (now - overAt < 40) return; overAt = now; overWho(e); });
  sc?.addEventListener('pointerleave', () => overWho(null));
  sc?.addEventListener('pointerdown', () => overWho(null));

  sc?.addEventListener('contextmenu', (e) => {
    if (IS2.compare || !IS2.layers.length) return;
    e.preventDefault();
    const r = _is2StageRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    // In Auto-Select (A), Right-Click drops a red (−) exclude pin directly!
    if (IS2.tool === 'select') {
      _is2HandleSelectClick(fx, fy, { forceSub: true });
      return;
    }
    const hits = _is2HitTestLayersAt(fx, fy, { includeBase: false, includeLocked: true });
    if (hits.length && !IS2.selLayerIds.includes(hits[0].id)) {
      _is2SetSelectedLayers([hits[0].id]);
      is2RenderLayersPanel();
      is2RenderSelection();
    }
    is2OpenContextMenu(e.clientX, e.clientY, { fx, fy, targetLayer: hits[0] || _is2HitTestLayersAt(fx, fy, { includeBase: true, includeLocked: true })[0] || null });
  });
  sc?.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return; // handled by contextmenu
    is2CloseContextMenu();
    if (IS2.spaceDown || IS2.compare) return;
    const r = _is2StageRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;

    if (IS2.tool === 'select') {
      _is2HandleSelectClick(fx, fy, { forceSub: e.altKey, forceAdd: e.shiftKey });
      return;
    }
    if (IS2.tool !== 'move') return;

    // Alpha-aware pixel hit-testing (transparent pixels pass straight through!)
    const hits = _is2HitTestLayersAt(fx, fy, { includeBase: false, includeLocked: false });
    let hit = hits[0] || null;
    // Alt+Click cycles through overlapping layers beneath the current selection
    if (e.altKey && hits.length > 1) {
      const curIdx = hits.findIndex(l => l.id === IS2.selLayerId);
      hit = hits[(curIdx + 1) % hits.length];
    }

    let behind = null;
    if (hit && !e.altKey && !e.shiftKey && hit.id !== IS2.selLayerId) {
      const held = hits.find(l => l.id === IS2.selLayerId);
      if (held) { behind = hit; hit = held; }
    }
    if (hit) {
      if (e.shiftKey) {
        const cur = new Set(IS2.selLayerIds && IS2.selLayerIds.length ? IS2.selLayerIds : (IS2.selLayerId ? [IS2.selLayerId] : []));
        if (cur.has(hit.id) && cur.size > 1) cur.delete(hit.id);
        else cur.add(hit.id);
        _is2SetSelectedLayers(Array.from(cur));
      } else if (!IS2.selLayerIds.includes(hit.id) || IS2.selLayerIds.length <= 1) {
        _is2SetSelectedLayers([hit.id]);
      }
      const dragTargets = _is2GetSelectedLayers().filter(l => !l.isBase && !l.locked);
      if (dragTargets.length) {
        layerDrag = {
          mode: 'move',
          layer: hit,
          targets: dragTargets.map(t => ({ layer: t, ox: t.x, oy: t.y, ow: t.w, oh: t.h })),
          sx: fx, sy: fy, ox: hit.x, oy: hit.y, ow: hit.w, oh: hit.h,
          front: behind,
          moved: false,
        };
      }
    } else if (_is2HitTestLayersAt(fx, fy, { includeBase: false, includeLocked: true })[0]) {
      const l = _is2HitTestLayersAt(fx, fy, { includeBase: false, includeLocked: true })[0];
      _is2SetSelectedLayers([l.id]);
      _is2Toast(T('is2.lock.said', '{name} is locked', { name: _is2LayerName(l.name) }), { autoHideMs: 5000, go: { label: T('is2.ctx.unlock2', 'Unlock'), run: () => { if (IS2.layers.includes(l) && l.locked) { _is2SetSelectedLayers([l.id]); is2ToggleSelectedLayerLock(); } } } });
    } else {
      _is2SetSelectedLayers([]);
    }
    is2RenderLayersPanel();
    is2RenderSelection();
  });
  _is2$('is2SelBox')?.querySelectorAll('[data-is2-handle]').forEach(hEl => {
    hEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      is2CloseContextMenu();
      const sel = IS2.layers.find(l => l.id === IS2.selLayerId && !l.isBase && !l.locked);
      if (!sel || !sc) return;
      const r = _is2StageRect();
      const vr = _is2LayerVisualRect(sel);
      const cxPx = r.left + (vr.x + vr.w / 2) * r.width;
      const cyPx = r.top + (vr.y + vr.h / 2) * r.height;
      const startPointerAngle = Math.atan2(e.clientY - cyPx, e.clientX - cxPx) * (180 / Math.PI);
      layerDrag = {
        mode: hEl.dataset.is2Handle,
        layer: sel,
        vr,
        cxPx, cyPx,
        startPointerAngle,
        origRot: Number(sel.rot || 0) || 0,
        sx: (e.clientX - r.left) / r.width,
        sy: (e.clientY - r.top) / r.height,
        ox: sel.x, oy: sel.y, ow: sel.w, oh: sel.h,
        moved: false,
      };
    });
  });
  _is2$('is2RotHandle')?.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId && !l.isBase && !l.locked);
    if (!sel) return;
    _is2PushLayerUndo();
    sel.rot = 0;
    is2RenderStage();
    _is2ScheduleAutoSave();
    _is2Toast(T('is2.sel.rot_reset_toast', 'Rotation reset to 0°'), { autoHideMs: 1400 });
  });
  window.addEventListener('pointermove', (e) => {
    if (!layerDrag || !sc) return;
    const r = _is2StageRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    const dx = fx - layerDrag.sx, dy = fy - layerDrag.sy;
    if (!layerDrag.moved && (Math.abs(dx) > 0.002 || Math.abs(dy) > 0.002 || layerDrag.mode === 'rot')) {
      _is2PushLayerUndo();
      layerDrag.moved = true;
      IS2.draggingLayer = true;
    }
    if (!layerDrag.moved) return;
    if (layerDrag.mode === 'rot') {
      const l = layerDrag.layer;
      const curAngle = Math.atan2(e.clientY - layerDrag.cyPx, e.clientX - layerDrag.cxPx) * (180 / Math.PI);
      let nextRot = layerDrag.origRot + (curAngle - layerDrag.startPointerAngle);
      // Normalize to [-180, 180]
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      if (e.shiftKey) {
        nextRot = Math.round(nextRot / 15) * 15;
      } else {
        for (const card of [-180, -90, 0, 90, 180]) {
          if (Math.abs(nextRot - card) <= 2.5) { nextRot = card; break; }
        }
      }
      l.rot = Math.round(nextRot);
      const hud = _is2$('is2RotHud');
      if (hud) {
        hud.hidden = false;
        hud.textContent = e.shiftKey ? `${l.rot}° · ⇧15°` : `${l.rot}°`;
      }
    } else if (layerDrag.mode === 'move') {
      const targets = layerDrag.targets || [{ layer: layerDrag.layer, ox: layerDrag.ox, oy: layerDrag.oy }];
      let sdx = dx, sdy = dy;
      let snapV = null, snapH = null;
      if (!e.altKey && targets.length === 1) {
        const t0 = targets[0];
        const l0 = t0.layer;
        const vr0 = _is2LayerVisualRect({ ...l0, x: t0.ox + dx, y: t0.oy + dy });
        const xCands = [0.5];
        const yCands = [0.5];
        IS2.layers.forEach(sib => {
          if (sib.id === l0.id || !sib.visible || sib.isBase) return;
          const sr = _is2LayerVisualRect(sib);
          xCands.push(sr.x, sr.x + sr.w / 2, sr.x + sr.w);
          yCands.push(sr.y, sr.y + sr.h / 2, sr.y + sr.h);
        });
        // Where the photo cuts somebody off, the frame of the stage pulls that edge in.
        const cuts = (_is2EnsureAlphaCache(l0) || {}).cuts || {};
        const myXs = [vr0.x, vr0.x + vr0.w / 2, vr0.x + vr0.w];
        const myYs = [vr0.y, vr0.y + vr0.h / 2, vr0.y + vr0.h];
        let bestX = 0.012, offX = 0;
        myXs.forEach(mx => xCands.forEach(cx => {
          const d = Math.abs(mx - cx);
          if (d < bestX) { bestX = d; offX = cx - mx; snapV = cx; }
        }));
        let bestY = 0.012, offY = 0;
        myYs.forEach(my => yCands.forEach(cy => {
          const d = Math.abs(my - cy);
          if (d < bestY) { bestY = d; offY = cy - my; snapH = cy; }
        }));
        const low = 1.004 - vr0.y - vr0.h, left = -0.002 - vr0.x, right = 1.002 - vr0.x - vr0.w;
        if (cuts.b && Math.abs(low) < 0.03) { offY = low; snapH = null; }
        if (cuts.l && Math.abs(left) < 0.03) { offX = left; snapV = null; }
        if (cuts.r && Math.abs(right) < 0.03) { offX = right; snapV = null; }
        sdx += offX;
        sdy += offY;
      }
      _is2SetSmartGuides(snapV, snapH);
      targets.forEach(t => {
        t.layer.x = _is2InSight(t.ox, t.ox + sdx, t.layer.w);
        t.layer.y = _is2InSight(t.oy, t.oy + sdy, t.layer.h);
      });
    } else {
      const l = layerDrag.layer;
      const m = layerDrag.mode;
      const vr = layerDrag.vr || { x: layerDrag.ox, y: layerDrag.oy, w: layerDrag.ow, h: layerDrag.oh };
      // Scale around tight visual bounds so alpha cutouts resize intuitively
      let nvw = vr.w;
      if (m.includes('e')) nvw = Math.max(0.05, Math.min(1.8, vr.w + dx));
      if (m.includes('w')) nvw = Math.max(0.05, Math.min(1.8, vr.w - dx));
      const scaleW = nvw / Math.max(1e-4, vr.w);
      let nw = Math.max(0.06, Math.min(2.0, layerDrag.ow * scaleW));
      let nh = layerDrag.oh;
      if (l.type === 'img' && l.ar) {
        nh = nw * (IS2.stageW / Math.max(1, IS2.stageH)) / l.ar;
      } else {
        let nvh = vr.h;
        if (m.includes('s')) nvh = Math.max(0.05, Math.min(1.8, vr.h + dy));
        if (m.includes('n')) nvh = Math.max(0.05, Math.min(1.8, vr.h - dy));
        nh = Math.max(0.06, Math.min(1.8, layerDrag.oh * (nvh / Math.max(1e-4, vr.h))));
      }
      const rxRatio = (vr.x - layerDrag.ox) / Math.max(1e-4, layerDrag.ow);
      const ryRatio = (vr.y - layerDrag.oy) / Math.max(1e-4, layerDrag.oh);
      const anchorX = m.includes('w') ? (vr.x + vr.w) : vr.x;
      const anchorY = m.includes('n') ? (vr.y + vr.h) : vr.y;
      const newVrW = vr.w * (nw / Math.max(1e-4, layerDrag.ow));
      const newVrH = vr.h * (nh / Math.max(1e-4, layerDrag.oh));
      const newVrX = m.includes('w') ? (anchorX - newVrW) : anchorX;
      const newVrY = m.includes('n') ? (anchorY - newVrH) : anchorY;
      l.x = newVrX - rxRatio * nw;
      l.y = newVrY - ryRatio * nh;
      l.w = nw;
      l.h = nh;
    }
    is2RenderStage();
  });
  window.addEventListener('pointerup', () => {
    if (layerDrag) {
      const didMove = layerDrag.moved;
      if (!didMove && layerDrag.front && IS2.layers.includes(layerDrag.front)) { _is2SetSelectedLayers([layerDrag.front.id]); is2RenderLayersPanel(); }
      layerDrag = null;
      IS2.draggingLayer = false;
      _is2SetSmartGuides(null, null);
      const hud = _is2$('is2RotHud'); if (hud) hud.hidden = true;
      is2RenderSelection();
      if (didMove) {
        _is2ScheduleAutoSave();
      }
    }
  });

  sc?.addEventListener('dblclick', (e) => {
    if (IS2.tool !== 'move' || IS2.compare) return;
    const r = _is2StageRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    for (let i = IS2.layers.length - 1; i >= 0; i--) {
      const l = IS2.layers[i];
      if (!l.visible || l.type !== 'text') continue;
      const bw = l._fitW ? Math.min(l.w, l._fitW) : l.w;
      if (fx >= l.x && fx <= l.x + bw && fy >= l.y && fy <= l.y + l.h) {
        _is2SetSelectedLayers([l.id]);
        is2RenderSelection();
        const inp = _is2$('is2TextLayerInput');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
    }
  });
  _is2$('is2PinLayer')?.addEventListener('click', (e) => {
    if (IS2.tool !== 'pin' || e.target.closest('.is2-pin') || IS2.spaceDown) return;
    if (IS2.pins.some(p => p.open)) {
      IS2.pins.forEach(p => { p.open = false; });
      is2RenderPins();
      return;
    }
    const ab = _is2$('is2Artboard');
    if (!ab) return;
    const r = ab.getBoundingClientRect();
    const x = Math.max(2, Math.min(98, ((e.clientX - r.left) / r.width) * 100));
    const y = Math.max(2, Math.min(98, ((e.clientY - r.top) / r.height) * 100));
    IS2.pins.forEach(p => { p.open = false; });
    IS2.pins.push({ id: IS2.pinSeq++, x, y, text: '', size: 'm', open: true });
    is2RenderPins();
    is2SyncPromptContext();
    setTimeout(() => {
      const ta = document.querySelector('#is2PinLayer textarea');
      if (ta) ta.focus();
    }, 20);
  });

  let wipeDrag = false;
  _is2$('is2CmpDivider')?.addEventListener('pointerdown', (e) => { wipeDrag = true; e.preventDefault(); });
  window.addEventListener('pointermove', (e) => {
    if (!wipeDrag) return;
    const ab = _is2$('is2Artboard');
    if (!ab) return;
    const r = ab.getBoundingClientRect();
    IS2.comparePct = Math.max(4, Math.min(96, ((e.clientX - r.left) / r.width) * 100));
    const clip = _is2$('is2CompareClip');
    const div = _is2$('is2CmpDivider');
    if (clip) clip.style.width = IS2.comparePct + '%';
    if (div) div.style.left = IS2.comparePct + '%';
  });
  window.addEventListener('pointerup', () => { wipeDrag = false; });

  let opDrag = null;
  document.querySelectorAll('.is2-op-handle').forEach(hEl => {
    hEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      opDrag = { dir: hEl.dataset.opDir, sx: e.clientX, sy: e.clientY, start: { ...IS2.outpaint } };
    });
  });
  window.addEventListener('pointermove', (e) => {
    if (!opDrag) return;
    const scaleX = IS2.natW / Math.max(1, IS2.stageW);
    const scaleY = IS2.natH / Math.max(1, IS2.stageH);
    const dx = Math.round((e.clientX - opDrag.sx) * scaleX);
    const dy = Math.round((e.clientY - opDrag.sy) * scaleY);
    if (opDrag.dir === 'e') IS2.outpaint.right = Math.max(0, Math.min(1024, opDrag.start.right + dx));
    if (opDrag.dir === 'w') IS2.outpaint.left = Math.max(0, Math.min(1024, opDrag.start.left - dx));
    if (opDrag.dir === 's') IS2.outpaint.bottom = Math.max(0, Math.min(1024, opDrag.start.bottom + dy));
    if (opDrag.dir === 'n') IS2.outpaint.top = Math.max(0, Math.min(1024, opDrag.start.top - dy));
    is2RenderOutpaintBox();
    is2SyncPromptContext();
  });
  window.addEventListener('pointerup', () => { opDrag = null; });

  // `deaf`: the stage stands beside something else that has the keys now (the chat of Agent mode).
  _is2KeepFocus();
  window.addEventListener('keydown', (e) => {
    if (!IS2.active || IS2.deaf) return;
    const inText = e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && !(e.target.type === 'range' && !/^(Arrow|Home|End|Page)/.test(e.key))) || e.target.isContentEditable);
    // Whatever is open over the stage has the keys, these too: nobody is copied, put back or drawn behind it.
    const over = _is2OnTop(), behind = !!over;
    if (behind && (e.metaKey || e.ctrlKey) && (e.key === 'Enter' || /^[zd01[\]]$/i.test(e.key))) { if (!inText) e.preventDefault(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      is2Generate();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      if (!inText && is2StepBack(e.shiftKey)) e.preventDefault();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
      if (!inText && IS2.layers.length) {
        e.preventDefault();
        is2DuplicateSelectedLayers();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === ']' || e.key === '[')) {
      if (!inText && IS2.selLayerId) {
        e.preventDefault();
        if (e.key === ']') is2MoveSelectedLayerOrder(e.shiftKey ? 'front' : 'up');
        else is2MoveSelectedLayerOrder(e.shiftKey ? 'back' : 'down');
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === '0' || e.key === '1')) {
      if (!inText && IS2.layers.length) {
        e.preventDefault();
        IS2.zoom = e.key === '0' ? 1 : 1.5;
        IS2.panX = 0; IS2.panY = 0;
        _is2ApplyZoom();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      if (!inText && !String(window.getSelection?.() || '')) {
        if (IS2.layers.length) { e.preventDefault(); is2CopyCanvasToClipboard(); }
      }
      return;
    }
    if (e.key === 'Escape') {
      const menu = _is2$('is2CtxMenu');
      if (menu && !menu.hidden) { is2CloseContextMenu(); return; }
      const win = ['is2ShortcutsModal', 'is2ContactModal', 'is2ProjectsModal'].find(id => _is2$(id)?.hidden === false);
      if (win) { if (win === 'is2ShortcutsModal') is2ToggleShortcuts(false); else _is2$(win).hidden = true; return; }
      const pops = ['is2ModelPop', 'is2AspectPop', 'is2QualityPop', 'is2CountPop', 'is2LoraPop', 'is2AdvPop', 'is2RefPickPop', 'is2ForkPopover'].filter((id) => { const el = _is2$(id); return el && !el.hidden; });
      if (pops.length) { _is2ClosePopovers(); return; }
      if (IS2.pins.some(p => p.open)) { IS2.pins.forEach(p => { p.open = false; }); is2RenderPins(); }
      else if (IS2.hasMask || IS2.segPoints.length) { IS2.segPoints = []; is2ClearMask(); is2SyncUI(); }
      else if (IS2.compare) _is2$('is2CompareBtn')?.click();
      else if (IS2.selLayerIds.length || IS2.selLayerId) { _is2SetSelectedLayers([]); is2RenderLayersPanel(); is2RenderSelection(); }
      return;
    }
    if (inText) return;
    if (behind) {
      if (over.id === 'is2CtxMenu' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const all = _is2Reach(over), at = all.indexOf(document.activeElement);
        all[(at + (e.key === 'ArrowUp' ? (at < 0 ? 0 : -1) : 1) + all.length) % all.length]?.focus();
      }
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      // Human rule: if a region is selected/masked in Auto-Select or Mask tool, Delete ERASES that selected object!
      if (IS2.hasMask && (IS2.tool === 'select' || IS2.tool === 'brush')) {
        e.preventDefault();
        is2EraseMaskedObject();
        return;
      }
      if (is2DeleteSelectedLayers()) e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const step = e.shiftKey ? 12 : 2;
      const dx = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
      const dy = e.key === 'ArrowUp' ? -step : (e.key === 'ArrowDown' ? step : 0);
      if (is2NudgeSelectedLayers(dx, dy)) e.preventDefault();
      return;
    }
    if (e.key === '?') { e.preventDefault(); is2ToggleShortcuts(true, 'guide'); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const k = e.key.toLowerCase();
    if (k === 'v') is2SetTool('move');
    else if (k === 'b') { IS2.brushMode = 'brush'; is2SetTool('brush'); }
    else if (k === 'x') { IS2.brushMode = 'brush'; is2SetTool('erase'); }
    else if (k === 'e') { IS2.brushMode = 'eraser'; is2SetTool('brush'); }
    else if (k === 'a') is2SetTool('select');
    else if (k === 'p') is2SetTool('pin');
    else if (k === 'c') is2SetTool('expand');
    else if (k === 't') { e.preventDefault(); is2AddTextLayer(); }
    else if (k === 'h') { if (is2ToggleSelectedLayerVis()) e.preventDefault(); }
    else if (k === 'l') { if (is2ToggleSelectedLayerLock()) e.preventDefault(); }
    else if (k === '0' && IS2.layers.length) { IS2.zoom = 1; IS2.panX = 0; IS2.panY = 0; _is2ApplyZoom(); }
    else if (k === '1' && IS2.layers.length) { IS2.zoom = 1.5; IS2.panX = 0; IS2.panY = 0; _is2ApplyZoom(); }
    else if (k === 'g') { e.preventDefault(); is2OpenContactSheet(); }
    else if (k === '[') { IS2._userToggledRails = true; ws.classList.toggle('is2-left-collapsed'); setTimeout(is2FitStage, 190); }
    else if (k === ']') { IS2._userToggledRails = true; ws.classList.toggle('is2-right-collapsed'); setTimeout(is2FitStage, 190); }
    else if (e.key === '\\' && !IS2.peekingBefore && IS2.layers.length) { IS2.peekingBefore = true; is2SyncUI(); }
    else if (e.code === 'Space' && e.target.closest?.('button, a, summary, [role="button"], [tabindex="0"]')?.matches(':focus-visible')) return;      // reached by the keys: Space presses it
    else if (e.code === 'Space') { IS2.spaceDown = true; _is2$('is2Viewport')?.classList.add('is2-panning'); e.preventDefault(); }
  });
  window.addEventListener('paste', (e) => {
    if (!IS2.active || IS2.deaf) return;
    if (e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT')) return;
    const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
    const files = items.filter(it => it.kind === 'file' && /^image\//.test(it.type)).map(it => it.getAsFile()).filter(Boolean);
    if (files.length) {
      e.preventDefault();
      is2HandleDroppedFiles(files, { target: 'canvas' });
    }
  });
  window.addEventListener('keyup', (e) => {
    if (!IS2.active) return;
    if (e.key === '\\' && IS2.peekingBefore) { IS2.peekingBefore = false; is2SyncUI(); }
    else if (e.code === 'Space') { IS2.spaceDown = false; _is2$('is2Viewport')?.classList.remove('is2-panning'); }
  });

  document.addEventListener('visibilitychange', _is2OutOfSight);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && IS2.active) _is2CatchUp(); });
  window.addEventListener('focus', () => { if (IS2.active) _is2CatchUp(); });
  ['is2LayerList', 'is2AssetGrid', 'is2TreeList'].forEach((id) => {
    const el = _is2$(id), look = () => el.classList.toggle('is2-more-below', el.scrollHeight - el.scrollTop - el.clientHeight > 8);
    if (!el) return;
    el.addEventListener('scroll', look, { passive: true });
    new MutationObserver(look).observe(el, { childList: true, subtree: true });
    if (window.ResizeObserver) new ResizeObserver(look).observe(el);
  });
  // Somebody whose photo is still being read or cut out is not on the stage yet, and would be gone: then the browser asks.
  window.addEventListener('beforeunload', (e) => { if (!_is2SaveLeaving()) e.preventDefault(); });
  window.addEventListener('resize', () => {
    if (!IS2.active) return;
    _is2CheckResponsiveRails();
    is2FitStage();
  });
}

function imageStudio2Enter() {
  const door = globalThis.PhosCinema;
  if (door && !door.settled) {                                              // first it has to be known whose Images tab this is
    door.ready().then(() => { if (!_is2$('imageStudio2')?.hidden && !globalThis.IS2?.active) globalThis.imageStudio2Enter(); });
    return;
  }
  _is2InitOnce();
  IS2.active = true;
  is2SyncFromForm();
  _is2CheckResponsiveRails();
  is2SyncUI();
  setTimeout(is2FitStage, 20);
  is2RefreshLibrary();
  _is2CheckActiveRender();
}

function imageStudio2Leave() {
  IS2.active = false;
  _is2ClosePopovers();
}

// -----------------------------------------------------------------------------
// Phase 2 Studio Features: Smart Guides, Magic Eraser (active
// layer non-destructive) and True Layered Photoshop (.psd) Export.
// -----------------------------------------------------------------------------

function _is2SetSmartGuides(xNorm, yNorm) {
  const gv = _is2$('is2GuideV');
  const gh = _is2$('is2GuideH');
  if (gv) {
    if (typeof xNorm === 'number' && isFinite(xNorm)) {
      gv.hidden = false;
      gv.style.left = (xNorm * 100).toFixed(3) + '%';
    } else {
      gv.hidden = true;
    }
  }
  if (gh) {
    if (typeof yNorm === 'number' && isFinite(yNorm)) {
      gh.hidden = false;
      gh.style.top = (yNorm * 100).toFixed(3) + '%';
    } else {
      gh.hidden = true;
    }
  }
}

function is2FlipSelectedLayerVertical() {
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img' && !l.isBase && !l.locked);
  if (!sel) return false;
  _is2PushLayerUndo();
  sel.flipY = !sel.flipY;
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

// One stroke of the eraser: what was painted over goes when the hand lets go.
function is2MagicEraseStroke() { return is2EraseMaskedObject('magic_erase'); }

// One line while directing, the full prompt box as soon as it is used.
function _is2WirePromptDrawer() {
  const box = _is2$('is2PromptDock'), zone = _is2$('is2CanvasZone');
  if (!box || !zone) return;
  const open = on => zone.classList.toggle('is2-prompt-open', on);
  box.addEventListener('pointerdown', () => open(true));
  box.addEventListener('focusin', () => open(true));
  document.addEventListener('pointerdown', e => { if (!box.contains(e.target)) open(false); }, true);
}

// A name of their own instead of "Person 1", here and in the list.
async function _is2NameActor(layer, name) {
  layer = _is2Now(layer);
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clean || clean === layer.name) return;
  if (IS2.layers.includes(layer)) { _is2PushLayerUndo(); layer.name = clean; is2RenderLayersPanel(); is2RenderSelection(); _is2ScheduleAutoSave(); }
}

// The press that ends the typing is on a button of the same list: drawn anew before the finger is up, the list lost that click.
// The answer of the function it gives back is over once the finger is up.
function _is2PressBeside(form) {
  let held = null;
  const press = (e) => { if (!form.contains(e.target)) held = new Promise(ok => document.addEventListener('pointerup', () => setTimeout(ok, 0), { once: true, capture: true })); };
  document.addEventListener('pointerdown', press, true);
  return () => { document.removeEventListener('pointerdown', press, true); return held; };
}

// Write a name where it stands. `done` gets it, or nothing when they thought better of it.
function _is2EditName(el, was, done) {
  if (!el || el.querySelector('input')) return;
  const box = document.createElement('input'), had = [...el.childNodes];
  let over = false;
  box.type = 'text'; box.className = 'is2-name-edit'; box.value = was; box.maxLength = 60;
  box.setAttribute('aria-label', T('is2.name.edit', 'Name'));
  const lifted = _is2PressBeside(box);
  const end = async (keep) => { if (over) return; over = true; const v = box.value, held = lifted(); el.replaceChildren(...had); if (held) await held; if (keep && v.trim() && v.trim() !== was) done(v); };
  ['click', 'pointerdown', 'dblclick'].forEach(k => box.addEventListener(k, e => e.stopPropagation()));
  box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); });
  box.addEventListener('blur', () => end(true));
  el.replaceChildren(box);
  box.focus(); box.select();
}

// The name somebody gave to a project that has nothing in it yet.
function _is2TypedName() { return IS2.tree || IS2.layers.length ? '' : IS2.draftProjectName; }

// A photo that comes in by any door.
async function _is2PhotoIn(path, name, { characterId = '', spot = null } = {}) {
  return is2AddPhotoLayer(path, name, { characterId, spot });
}


// Photoshop gets what the picture shows: a layer whose light or colour was changed goes there that way.
async function _is2PsdLayers() {
  const rows = [];
  const send = async (pic, name) => {
    const c = document.createElement('canvas');
    c.width = pic.width; c.height = pic.height;
    c.getContext('2d').drawImage(pic, 0, 0);
    return _is2UploadBlob(await new Promise(res => c.toBlob(res, 'image/png')), name);
  };
  const specs = _is2SerializeLayers(), layers = [...IS2.layers];
  for (let i = 0; i < specs.length; i++) {
    const l = layers[i], row = specs[i], adj = l && l.adj ? _is2LayerAdj(l) : null;
    if (l && l.type === 'img' && adj && (_is2ToneFilter(adj) !== 'none' || Math.abs(adj.warm) >= 1)) {
      const img = await _is2LoadImage(_is2OriginalUrl(l.path));
      row.path = await send(_is2Toned(img, adj, img.naturalWidth, img.naturalHeight), 'layer.png');
    }
    rows.push(row);
  }
  return rows;
}

async function is2ExportLayeredPsd() {
  if (!IS2.layers.length || IS2.busy) return;
  _is2Count('export_psd');
  _is2Toast(T('is2.psd.exporting', 'Exporting layered Photoshop (.psd)…'), { busy: true });
  try {
    const rawName = (IS2.tree && IS2.tree.name) || IS2.draftProjectName || 'phosphene-layers';
    const r = await fetch('/image/export_psd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: rawName,
        width: IS2.natW || 1344,
        height: IS2.natH || 768,
        layers: await _is2PsdLayers(),
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    const name = j.filename || 'phosphene-layers.psd';
    await _is2TriggerFileDownload(j.url, name);
    _is2Toast(T('is2.shots.saved', 'Saved to your Downloads: {file}', { file: `${name} · ${T('is2.psd.layers', '{n} layers', { n: j.layers })}` }), { autoHideMs: 4200 });
  } catch (e) {
    _is2Toast(T('is2.psd.err', 'PSD export failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  }
}

// Under the name we say: a plain link would be saved under the name the file has on the disk.
async function _is2TriggerFileDownload(url, filename) {
  let own = '';
  try { const r = await fetch(url); if (r.ok) own = URL.createObjectURL(await r.blob()); } catch (_) { /* the plain link then */ }
  const a = document.createElement('a');
  a.href = own || url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (own) setTimeout(() => URL.revokeObjectURL(own), 60000);
}

Object.assign(globalThis, {
  imageStudio2Enter,
  imageStudio2Leave,
  is2LoadBaseImage,
  is2AddPhotoLayer,
  is2AddTextLayer,
  is2SetTool,
  is2Generate,
  is2RunSegment,
  is2SplitLayers,
  is2UpgradeCleanBackground,
  is2ExtractSelectedLayer,
  is2EraseMaskedObject,
  is2MagicEraseStroke,
  is2FlipSelectedLayerVertical,
  is2ExportLayeredPsd,
  is2DownloadTool,
  is2SearchCommunityModels,
  is2RunUpscale,
  is2OpenContactSheet,
  is2ToggleShortcuts,
  is2CopyCanvasToClipboard,
  is2DownloadComposite,
  is2MatchLayerToScene,
  is2RefreshLibrary,
  is2FitStage,
  is2SyncUI,
  IS2,
});

// ---- the same moves by name --------------------------------------------------
// What the buttons, keys and drags of this stage call, in one list, for whoever works it without a pointer: the agent of
// Phosphene Pro, and tests in a browser. Nothing in it does more than a person at the mouse can do.
globalThis.IS2Hands = {
  v: 1, stage: IS2, basic: true,
  // who and what is there
  layerName: _is2LayerName, roomBase: _is2Room, box: _is2LayerVisualRect, cut: _is2EnsureAlphaCache, adjusted: _is2LayerAdj, why: _is2Why, paint: _is2PaintStage, say: _is2Toast,
  // the picture models, and which of them are ready on this Mac
  jobs: _is2Jobs, modelReady: _is2EngineReady, pickReady: _is2PickReadyModel,
  // projects, versions, history
  enter: imageStudio2Enter, leave: imageStudio2Leave, refresh: is2RefreshLibrary, canLeave: _is2CanLeave, newProject: is2NewProject, openProject: is2OpenProject,
  renameProject: is2RenameActiveProject, forkVersion: is2ForkVersion, forkProject: is2ForkAsNewProject, deleteProject: is2DeleteProject,
  starProject: is2ToggleStarProject, saveVersion: _is2SaveLayeredSnapshot, saveSoon: _is2ScheduleAutoSave,
  // resolves when everything on the stage is saved; IS2.saveError says why it could not be
  saveNow: () => (IS2.autoSaveTimer ? _is2SaveNow() : IS2.saveTail), catchUp: _is2CatchUp, rev: _is2SeenRev,
  mark: _is2PushLayerUndo, undo: _is2GiveBack, stepBack: _is2UndoStep, redo: is2RedoLayer,      // undo gives back what was borrowed, stepBack takes a step back
  showTake: is2ShowTake,
  // layers
  loadBase: is2LoadBaseImage, addPhoto: is2AddPhotoLayer, addText: is2AddTextLayer, select: _is2SetSelectedLayers, sync: is2SyncUI, render: is2RenderStage,
  renderLayers: is2RenderLayersPanel, fit: is2FitStage, order: is2MoveSelectedLayerOrder, duplicate: is2DuplicateSelectedLayers, remove: is2DeleteSelectedLayers,
  match: is2MatchLayerToScene, glide: _is2Glide, cutOut: is2CutOutSelectedLayerSubject, takeApart: is2SplitLayers, select1: is2RunSegment, clearMask: is2ClearMask, maskChanged: _is2RecomputeMaskStats, lift: is2ExtractSelectedLayer,
  erase: is2EraseMaskedObject, 
  hasHelper: _is2HasHelper, getHelper: is2DownloadTool, helpersNow: _is2RefreshToolsStatus,
  expandTo: is2ApplyExpandPreset, tool: is2SetTool, draw: is2Generate, stopDrawing: _is2StopRender, upscale: is2RunUpscale, marked: _is2MarkedLayer, markedShare: _is2MarkedShare, upload: _is2UploadBlob, original: _is2OriginalUrl, loadImage: _is2LoadImage,
  liveBar: _is2StartLiveHud, liveBarOff: _is2StopLiveHud,
  exportPicture: _is2ExportCompositePath, psdLayers: _is2PsdLayers,
};

// Belt-and-suspenders: if the page restored the Images tab before this module
// finished evaluating (e.g. reload on #imageStudio2), enter immediately so
// every button, listener, library grid, and active-render HUD wires up.
(() => {
  const ws = _is2$('imageStudio2');
  if (ws && !ws.hidden && !globalThis.IS2?.active) {
    try { globalThis.imageStudio2Enter(); } catch (e) { console.warn('imageStudio2Enter auto-boot failed', e); }
  }
})();
