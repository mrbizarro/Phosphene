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
  saveTail: Promise.resolve(),
  saveRevision: 0,
  saveError: '',
  libraryError: '',
  documentId: 0,
  switching: false,
  autoSaveTimer: 0,
  activeNodeId: null,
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
  splitMeta: null,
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

function _is2Toast(text, { busy = false, autoHideMs = 0 } = {}) {
  const el = _is2$('is2StatusToast');
  const txt = _is2$('is2StatusText');
  const sp = _is2$('is2StatusSpin');
  if (!el || !txt) return;
  if (!text) { el.hidden = true; return; }
  txt.textContent = text;
  if (sp) sp.hidden = !busy;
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
  if (asp && IS2_ASPECTS.includes(asp.value)) IS2.aspect = asp.value;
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

function _is2AspectRatio() {
  const p = String(IS2.aspect || '16:9').split(':');
  const w = parseFloat(p[0]), h = parseFloat(p[1]);
  return (w > 0 && h > 0) ? (w / h) : (16 / 9);
}

function is2FitStage() {
  const vp = _is2$('is2Viewport');
  const ab = _is2$('is2Artboard');
  if (!vp || !ab) return;
  const isExpandTool = IS2.tool === 'expand' && IS2.layers.length > 0;
  vp.classList.toggle('is2-expand-pad', isExpandTool);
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
    let minX = cw, minY = ch, maxX = -1, maxY = -1, hasTrans = false;
    for (let y = 0; y < ch; y++) {
      const rowOff = y * cw * 4;
      for (let x = 0; x < cw; x++) {
        const a = data[rowOff + x * 4 + 3];
        if (a < 245) hasTrans = true;
        if (a > 16) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    const cbox = (maxX >= minX && maxY >= minY && hasTrans)
      ? {
          rx: minX / cw,
          ry: minY / ch,
          rw: Math.max(0.02, (maxX - minX + 1) / cw),
          rh: Math.max(0.02, (maxY - minY + 1) / ch),
        }
      : { rx: 0, ry: 0, rw: 1, rh: 1 };
    l._alphaCache = { src: l.img.src, w: cw, h: ch, data, hasTrans, cbox };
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

function _is2SetSelectedLayers(ids) {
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

function _is2CloneLayerState() {
  return {
    layers: IS2.layers.map(l => ({ ...l, adj: l.adj ? { ...l.adj } : undefined })),
    selLayerId: IS2.selLayerId,
    selLayerIds: [...(IS2.selLayerIds || [])],
  };
}

function _is2PushLayerUndo() {
  IS2.layerUndo.push(_is2CloneLayerState());
  if (IS2.layerUndo.length > 40) IS2.layerUndo.shift();
  IS2.layerRedo = [];
}

function is2UndoLayer() {
  if (!IS2.layerUndo.length) return false;
  IS2.layerRedo.push(_is2CloneLayerState());
  const prev = IS2.layerUndo.pop();
  IS2.layers = prev.layers;
  IS2.selLayerId = prev.selLayerId;
  IS2.selLayerIds = prev.selLayerIds;
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  _is2Toast(T('is2.status.undone', 'Undone'), { autoHideMs: 1400 });
  return true;
}

function is2RedoLayer() {
  if (!IS2.layerRedo.length) return false;
  IS2.layerUndo.push(_is2CloneLayerState());
  const next = IS2.layerRedo.pop();
  IS2.layers = next.layers;
  IS2.selLayerId = next.selLayerId;
  IS2.selLayerIds = next.selLayerIds;
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  _is2Toast(T('is2.status.redone', 'Redone'), { autoHideMs: 1400 });
  return true;
}

function _is2DrawLayers(ctx, W, H, layers, exporting = false) {
  if (!exporting) ctx.clearRect(0, 0, W, H);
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
        const filterStr = hasFilter ? `brightness(${adj.exp}%) contrast(${adj.con}%) saturate(${adj.sat}%)` : 'none';
        const dw = Math.max(1, l.w * W);
        const dh = Math.max(1, l.h * H);
        const cx = (l.x + l.w / 2) * W;
        const cy = (l.y + l.h / 2) * H;
        const rotRad = (Number(l.rot || 0) * Math.PI) / 180;
        let srcDrawable = l.img;
        if (hasWarm) {
          if (!IS2._warmScratch) IS2._warmScratch = document.createElement('canvas');
          const sc = IS2._warmScratch;
          const sw = Math.max(2, Math.min(exporting ? W : 2048, Math.round(dw)));
          const sh = Math.max(2, Math.min(exporting ? H : 2048, Math.round(dh)));
          if (sc.width !== sw || sc.height !== sh) { sc.width = sw; sc.height = sh; }
          const sctx = sc.getContext('2d');
          sctx.clearRect(0, 0, sw, sh);
          sctx.save();
          if (hasFilter) sctx.filter = filterStr;
          sctx.drawImage(l.img, 0, 0, sw, sh);
          sctx.filter = 'none';
          sctx.globalCompositeOperation = 'source-atop';
          const amt = Math.min(0.32, Math.abs(adj.warm) / 160);
          sctx.fillStyle = adj.warm > 0 ? `rgba(255, 166, 86, ${amt.toFixed(3)})` : `rgba(88, 174, 255, ${amt.toFixed(3)})`;
          sctx.fillRect(0, 0, sw, sh);
          sctx.restore();
          srcDrawable = sc;
        } else if (hasFilter) {
          ctx.filter = filterStr;
        }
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
      lines.forEach((ln, i) => ctx.fillText(ln, l.x * W, (l.y * H) + i * px * 1.18));
    }
    ctx.restore();
  });
}

function is2RenderStage() {
  const sc = _is2$('is2StageCanvas');
  if (!sc) return;
  const ctx = sc.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  _is2DrawLayers(ctx, IS2.stageW, IS2.stageH, IS2.layers);
  is2RenderSelection();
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
      box.querySelectorAll('[data-is2-handle]').forEach(h => { h.hidden = !showHandles; });
      if (tag) {
        if (movableSel.length > 1) {
          tag.textContent = T('is2.sel.multi_tag', '{n} layers selected', { n: movableSel.length });
        } else {
          const one = movableSel[0];
          const nm = one.type === 'text' ? (one.text || T('is2.layers.text_layer', 'Text')) : one.name;
          tag.textContent = (one.locked ? `[${T('is2.layers.locked_prefix', 'Locked')}] ` : '') + nm;
        }
      }
    }
  }

  // Floating Contextual Layer Quick-Bar (shown automatically on Left-Click of any movable layer)
  if (qbar) {
    if (!union || IS2.draggingLayer || IS2.busy) {
      qbar.hidden = true;
    } else {
      qbar.hidden = false;
      const cxPct = Math.max(18, Math.min(82, (union.x + union.w / 2) * 100));
      const putAbove = (union.y + union.h) > 0.84 && union.y > 0.14;
      qbar.style.left = cxPct + '%';
      if (putAbove) {
        qbar.style.top = `calc(${(union.y * 100).toFixed(2)}% - 38px)`;
      } else {
        qbar.style.top = `calc(${(Math.min(0.96, union.y + union.h) * 100).toFixed(2)}% + 10px)`;
      }
      if (tag) tag.classList.toggle('is-inside', putAbove);
      const cutBtn = _is2$('is2QbCutoutBtn');
      const flipBtn = _is2$('is2QbFlipBtn');
      const one = movableSel.length === 1 ? movableSel[0] : null;
      const oneHasTrans = !!(one && one.type === 'img' && _is2EnsureAlphaCache(one)?.hasTrans);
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
      if (hdRow) hdRow.hidden = !(IS2.splitMeta && IS2.splitMeta.fgMaskPath);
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
    for (let i = 0; i < data.length; i += 4 * 11) {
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
  if (resetTree) _is2ResetDocument();
  IS2.natW = natW || im.naturalWidth || 1344;
  IS2.natH = natH || im.naturalHeight || 768;
  IS2.splitMeta = null;
  _is2ExtractPalette(im);

  const nonBase = resetTree ? [] : IS2.layers.filter(l => !l.isBase);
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

async function is2AddPhotoLayer(path, name) {
  if (!path) return null;
  if (!IS2.layers.length) return is2LoadBaseImage(path, name, { recordTree: true, op: 'open', label: T('is2.tree.original', 'Original') });
  const im = await _is2LoadImage(_is2ImgUrl(path));
  const ar = (im.naturalWidth || 1) / Math.max(1, im.naturalHeight || 1);
  const fr = IS2.stageW / Math.max(1, IS2.stageH);
  const w = Math.min(0.45, 0.45 * ar / fr);
  const h = w * fr / ar;
  const layer = {
    id: 'l_img_' + (IS2.layerSeq++),
    type: 'img',
    isBase: false,
    name: name || String(path).split('/').pop().replace(/^\d{8,}_/, ''),
    path,
    img: im,
    x: Math.max(0.04, 0.5 - w / 2),
    y: Math.max(0.04, 0.5 - h / 2),
    w, h, ar,
    visible: true,
    rgba: /\.png$/i.test(String(path || '')),
    flipX: false,
    locked: false,
  };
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
  const layer = {
    id: 'l_txt_' + (IS2.layerSeq++),
    type: 'text',
    name: T('is2.layers.new_text', 'YOUR TITLE'),
    text: T('is2.layers.new_text', 'YOUR TITLE'),
    x: 0.08, y: 0.76, w: 0.62, h: 0.12,
    size: 0.085, color: '#F4F4F5', visible: true,
  };
  IS2.layers.push(layer);
  _is2SetSelectedLayers([layer.id]);
  IS2.tool = 'move';
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  setTimeout(() => { const inp = _is2$('is2TextLayerInput'); if (inp) { inp.focus(); inp.select(); } }, 20);
}

// ---- Human-Grade Layer Actions & Context Menu ------------------------------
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
  const delSet = new Set(sel.map(l => l.id));
  IS2.layers = IS2.layers.filter(l => !delSet.has(l.id));
  const nextTop = IS2.layers.slice().reverse().find(l => !l.isBase) || IS2.layers[0] || null;
  _is2SetSelectedLayers(nextTop && !nextTop.isBase ? [nextTop.id] : []);
  is2SyncUI();
  is2RenderStage();
  _is2ScheduleAutoSave();
  _is2Toast(
    sel.length > 1
      ? T('is2.status.deleted_multi', 'Deleted {n} layers · ⌘Z to undo', { n: sel.length })
      : T('is2.status.deleted_one', 'Deleted "{name}" · ⌘Z to undo', { name: sel[0].name || T('is2.js.layer_fallback', 'Layer') }),
    { autoHideMs: 2600 }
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
      id: 'L' + (IS2.layerSeq++),
      isBase: false,
      locked: false,
      name: `${s.name || T('is2.js.layer_fallback', 'Layer')} ${T('is2.js.layer_copy', 'copy')}`,
      x: Math.min(0.84, (s.x || 0) + 0.03),
      y: Math.min(0.84, (s.y || 0) + 0.03),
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
    l.x = Math.max(-0.5, Math.min(0.98, l.x + dx));
    l.y = Math.max(-0.5, Math.min(0.98, l.y + dy));
  });
  is2RenderStage();
  _is2ScheduleAutoSave();
  return true;
}

async function is2CutOutSelectedLayerSubject(layer) {
  const target = layer || IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img');
  if (!target || target.type !== 'img' || !target.path) {
    return is2SplitLayers();
  }
  if (IS2.busy) return;
  IS2.busy = true;
  _is2Toast(T('is2.status.cutting_layer', 'Removing background on "{name}"…', { name: target.name }), { busy: true });
  try {
    const r = await fetch('/image/segment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: target.path, mode: 'subject', feather: 1.5, decontaminate: true }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok || !j.cutout_path) throw new Error(j.error || ('HTTP ' + r.status));
    const im = await _is2LoadImage(_is2ImgUrl(j.cutout_path));
    _is2PushLayerUndo();
    target.path = j.cutout_path;
    target.img = im;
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

function is2OpenContextMenu(clientX, clientY, { fx = null, fy = null, targetLayer = null } = {}) {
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
  items.push({ label: T('is2.ctx.dup', 'Duplicate Layer'), kbd: '⌘D', disabled: !sel, onClick: is2DuplicateSelectedLayers });
  items.push({ label: T('is2.ctx.front', 'Bring to Front'), kbd: '⇧⌘]', disabled: !canUp, onClick: () => is2MoveSelectedLayerOrder('front') });
  items.push({ label: T('is2.ctx.up', 'Bring Forward'), kbd: '⌘]', disabled: !canUp, onClick: () => is2MoveSelectedLayerOrder('up') });
  items.push({ label: T('is2.ctx.down', 'Send Backward'), kbd: '⌘[', disabled: !canDown, onClick: () => is2MoveSelectedLayerOrder('down') });
  items.push({ label: T('is2.ctx.back', 'Send to Back'), kbd: '⇧⌘[', disabled: !canDown, onClick: () => is2MoveSelectedLayerOrder('back') });

  if (movable && sel.type === 'img') {
    items.push({ sep: true });
    items.push({ label: T('is2.ctx.flip', 'Flip Horizontal'), onClick: is2FlipSelectedLayer });
    items.push({ label: T('is2.ctx.fit', 'Center & Fit Layer'), onClick: is2FitSelectedLayer });
  }
  items.push({ sep: true });
  items.push({
    label: sel && !sel.visible ? T('is2.ctx.show', 'Show Layer') : T('is2.ctx.hide', 'Hide Layer'),
    kbd: 'H',
    disabled: !sel,
    onClick: is2ToggleSelectedLayerVis,
  });
  items.push({
    label: sel && sel.locked ? T('is2.ctx.unlock', 'Unlock Layer') : T('is2.ctx.lock', 'Lock Layer'),
    kbd: 'L',
    disabled: !movable,
    onClick: is2ToggleSelectedLayerLock,
  });
  items.push({ sep: true });
  items.push({
    label: T('is2.ctx.delete', 'Delete Layer'),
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

  menu.querySelectorAll('[data-ctx-idx]').forEach(btn => {
    const it = items[Number(btn.dataset.ctxIdx)];
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      is2CloseContextMenu();
      if (it && it.onClick) it.onClick();
    });
  });

  menu.hidden = false;
  const mw = menu.offsetWidth || 240;
  const mh = menu.offsetHeight || 320;
  const x = Math.max(8, Math.min(window.innerWidth - mw - 8, clientX));
  const y = Math.max(8, Math.min(window.innerHeight - mh - 8, clientY));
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

async function _is2ExportMaskPath() {
  const mc = _is2$('is2MaskCanvas');
  if (!mc || !IS2.hasMask) return null;
  const out = document.createElement('canvas');
  out.width = IS2.natW || mc.width;
  out.height = IS2.natH || mc.height;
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
  ctx.drawImage(tmp, 0, 0, out.width, out.height);
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  return _is2UploadBlob(blob, 'is2_mask.png');
}

async function _is2DrawOriginals(out, layers) {
  const ctx = out.getContext('2d');
  // Decode one source at a time. Never use the preview as the export fallback.
  for (const layer of layers) {
    if (!layer.visible) continue;
    const l = { ...layer };
    if (l.type === 'img') {
      if (!l.path) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
      l.img = await _is2LoadImage(_is2OriginalUrl(l.path));
    }
    _is2DrawLayers(ctx, out.width, out.height, [l], true);
  }
}

async function _is2ExportCompositePath({ includeText = true, layers = _is2CloneLayerState().layers,
  width = IS2.natW, height = IS2.natH } = {}) {
  const active = layers.filter(l => l.visible && (includeText || l.type !== 'text'));
  if (!active.length) return null;
  const base = active[0];
  if (active.length === 1 && base.isBase && base.path && !base.rot && !base.flipX && !base.flipY
      && !base.adj && (base.opacity == null || base.opacity === 1) && !base.x && !base.y
      && base.w === 1 && base.h === 1) return base.path;
  const out = document.createElement('canvas');
  out.width = width || 1344;
  out.height = height || 768;
  await _is2DrawOriginals(out, active);
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  if (!blob) throw new Error('encode_failed');
  return _is2UploadBlob(blob, 'is2_composite.png');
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
}

function is2ApplyExpandPreset(preset) {
  const w = IS2.natW || 1024, h = IS2.natH || 1024;
  if (preset === 'reset') {
    IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  } else if (preset === '16:9') {
    const targetW = Math.max(w, Math.round((h * 16) / 9));
    const pad = Math.max(0, Math.round((targetW - w) / 2)) || Math.round(w * 0.16);
    IS2.outpaint = { left: pad, top: 0, right: pad, bottom: 0 };
  } else if (preset === '9:16') {
    const targetH = Math.max(h, Math.round((w * 16) / 9));
    const pad = Math.max(0, Math.round((targetH - h) / 2)) || Math.round(h * 0.2);
    IS2.outpaint = { left: 0, top: pad, right: 0, bottom: pad };
  } else if (preset === 'all25') {
    const px = Math.round(w * 0.125), py = Math.round(h * 0.125);
    IS2.outpaint = { left: px, top: py, right: px, bottom: py };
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
      const sig = visImgs.map(l => `${l.id}:${l.path}:${l.x.toFixed(3)},${l.y.toFixed(3)},${l.w.toFixed(3)},${l.h.toFixed(3)}:${l.flipX ? 1 : 0}:${l.opacity}`).join('|');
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
      label: applyAsCutout ? T('is2.tree.cutout_rgba', 'Cutout RGBA') : '',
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
      if (j.node) IS2.activeNodeId = j.node.id;
      is2ClearMask();
      IS2.pins = [];
      IS2.segPoints = [];
      IS2.tool = 'move';
      await is2LoadBaseImage(j.cutout_path, T('is2.layers.cutout_rgba', 'Cutout · RGBA'), {
        rgba: true, natW: j.width || 0, natH: j.height || 0,
      });
      _is2Toast(T('is2.status.bg_removed', 'Background removed — true transparent RGBA PNG ({s}s)', { s: j.elapsed_seconds }), { autoHideMs: 2800 });
    } else {
      await _is2PaintMaskFromUrl(j.mask_url, { mergeOp });
      const pct = IS2.maskCoveragePct;
      if (j.hint === 'install_sam2') {
        _is2Toast(T('is2.js.seg_sam2_hint', 'Selected {p}% · Install SAM 2.1 (Apache-2.0) in Advanced for click-anything masks', { p: pct }), { autoHideMs: 4200 });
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

async function is2SplitLayers() {
  _is2Count('split_layers');
  // If user has an opaque overlay photo selected (a picture placed inside another picture),
  // remove ONLY that selected layer's background in place instead of wiping the collage!
  const sel = IS2.layers.find(l => l.id === IS2.selLayerId && l.type === 'img' && l.visible);
  if (sel && !sel.isBase && !(_is2EnsureAlphaCache(sel)?.hasTrans)) {
    return is2CutOutSelectedLayerSubject(sel);
  }
  const baseLayer = IS2.layers.find(l => l.isBase && l.path) || IS2.layers.find(l => l.type === 'img' && l.path);
  const path = (baseLayer && baseLayer.path) || _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  IS2.busy = true;
  const splitPhase = T('is2.js.splitting_layers', 'Splitting photo into editable RGBA layers locally…');
  _is2StartLiveHud(splitPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'Apple Silicon ANE + LaMa MPS') });
  try {
    const r = await fetch('/image/split_layers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, decontaminate: true }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok || !Array.isArray(j.layers) || !j.layers.length) {
      throw new Error(j.error || ('HTTP ' + r.status));
    }
    const newLayers = [];
    for (const item of j.layers) {
      const im = await _is2LoadImage(_is2ImgUrl(item.path));
      const isBg = item.kind === 'background';
      if (isBg) {
        IS2.natW = item.width || im.naturalWidth || IS2.natW;
        IS2.natH = item.height || im.naturalHeight || IS2.natH;
      }
      newLayers.push({
        id: 'l_sp_' + (IS2.layerSeq++),
        type: 'img',
        isBase: isBg,
        name: item.name || T('is2.js.layer_fallback', 'Layer'),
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
    const keptOverlays = IS2.layers.filter(l => !l.isBase);
    IS2.layers = [...newLayers, ...keptOverlays];
    IS2.splitMeta = (j.source_path && j.fg_mask_path) ? { sourcePath: j.source_path, fgMaskPath: j.fg_mask_path } : null;
    const topSubj = newLayers.slice().reverse().find(l => !l.isBase) || newLayers[0];
    _is2SetSelectedLayers(topSubj ? [topSubj.id] : []);
    IS2.tool = 'move';
    is2SyncUI();
    is2FitStage();
    _is2SaveLayeredSnapshot(
      T('is2.js.split_node_lbl', 'Split Layers · {n} layers', { n: newLayers.length }),
      { op: 'split_layers' }
    );
    _is2Toast(T('is2.js.split_done', 'Split into {n} editable layers in {s}s — drag any subject freely (or click HD Clean BG for zero-smear backdrop)', { n: newLayers.length, s: j.elapsed_seconds }), { autoHideMs: 4200 });
  } catch (e) {
    _is2Toast(T('is2.js.split_err', 'Layer split failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2UpgradeCleanBackground(downloadOk = false) {
  if (IS2.busy || !IS2.splitMeta || !IS2.splitMeta.sourcePath || !IS2.splitMeta.fgMaskPath) return;
  const bgLayer = IS2.layers.find(l => l.isBase) || IS2.layers[0];
  if (!bgLayer) return;
  IS2.busy = true;
  const tier = _is2ActiveTier();
  IS2.renderId = crypto.randomUUID();
  IS2.stopRequested = false;
  _is2StartLiveHud(T('is2.js.hd_bg_hud', 'Rebuilding zero-smear clean background…'), {
    rawTitle: true,
    showStop: true,
    pollProgress: true,
    sub: T('is2.js.hd_bg_sub', 'Neural inpaint + Snapback · keeping lifted subjects intact'),
  });
  try {
    const r = await fetch('/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        render_id: IS2.renderId, download_ok: downloadOk === true,
        prompt: T('is2.js.hd_bg_prompt', 'Completely empty clean background scene, no people, no foreground subject, seamlessly continue the background architecture, furniture, lighting, and natural grain.'),
        engine_override: tier.engine || 'ideogram46_inline',
        aspect: 'match',
        n: 1,
        refs: [IS2.splitMeta.sourcePath],
        mask_path: IS2.splitMeta.fgMaskPath,
        snapback: true,
        color_calibrate: true,
        mask_feather: 18,
        draft: true,
        pin_to_layer: false,
      }),
    });
    const j = await r.json();
    const cand = Array.isArray(j.candidates) ? j.candidates[0] : null;
    if (!r.ok || !j.ok || !cand || !cand.png_path) {
      if (_is2OfferSetup(j, j.error, () => is2UpgradeCleanBackground(true))) return;
      throw new Error(j.error || ('HTTP ' + r.status));
    }
    const im = await _is2LoadImage(_is2ImgUrl(cand.png_path));
    bgLayer.path = cand.png_path;
    bgLayer.img = im;
    IS2.splitMeta = null;
    is2SyncUI();
    is2RenderStage();
    _is2SaveLayeredSnapshot(T('is2.js.hd_bg_node_lbl', 'HD Clean Background'), { op: 'hd_bg', updateActive: true });
    _is2Toast(T('is2.js.hd_bg_done', 'Clean HD background rebuilt in {s}s — zero smear', { s: j.elapsed_seconds }), { autoHideMs: 3600 });
    _is2WarnIgnoredRefs(j);
  } catch (e) {
    _is2Toast(T('is2.js.hd_bg_err', 'HD Clean BG failed: {msg}', { msg: e.message }), { autoHideMs: 4200 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2ExtractSelectedLayer() {
  _is2Count('extract');
  const visImgs = IS2.layers.filter(l => l.visible && l.type === 'img');
  const baseLayer = IS2.layers.find(l => l.isBase && l.path) || IS2.layers.find(l => l.type === 'img' && l.path);
  let path = (baseLayer && baseLayer.path) || _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  const maskPath = await _is2ExportMaskPath();
  if (!maskPath) {
    _is2Toast(T('is2.js.extract_need_mask', 'Click any object (lamp, prop, person) or paint a mask first.'), { autoHideMs: 3000 });
    return;
  }
  IS2.busy = true;
  const exPhase = T('is2.js.extracting_layer', 'Extracting object to RGBA layer + rendering clean background…');
  _is2StartLiveHud(exPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'Apple Silicon ANE + LaMa MPS') });
  try {
    if (visImgs.length > 1) {
      const compPath = await _is2ExportCompositePath({ includeText: false });
      if (compPath) path = compPath;
    }
    const existingObjCount = IS2.layers.filter(l => !l.isBase && l.type === 'img').length;
    const objName = T('is2.js.extracted_obj_n', 'Object {n}', { n: existingObjCount + 1 });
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

    const bgImg = await _is2LoadImage(_is2ImgUrl(j.background.path));
    const objImg = await _is2LoadImage(_is2ImgUrl(j.object.path));
    if (baseLayer) {
      baseLayer.path = j.background.path;
      baseLayer.img = bgImg;
      baseLayer.name = j.background.name || baseLayer.name;
    }
    const newObj = {
      id: 'l_ex_' + (IS2.layerSeq++),
      type: 'img',
      isBase: false,
      name: j.object.name || objName,
      path: j.object.path,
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
    _is2PushLayerUndo();
    const firstTextIdx = IS2.layers.findIndex(l => l.type === 'text');
    if (firstTextIdx >= 0) IS2.layers.splice(firstTextIdx, 0, newObj);
    else IS2.layers.push(newObj);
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
    _is2Toast(T('is2.js.extracted_done', 'Extracted to editable RGBA layer in {s}s — drag freely', { s: j.elapsed_seconds }), { autoHideMs: 3200 });
  } catch (e) {
    _is2Toast(T('is2.js.extract_err', 'Extract layer failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2EraseMaskedObject() {
  const imgLayers = IS2.layers.filter(l => l.visible && l.type === 'img');
  let path = _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  _is2Count('erase');
  const maskPath = await _is2ExportMaskPath();
  if (!maskPath) {
    _is2Toast(T('is2.js.erase_need_mask', 'Paint or Auto-Select the object to erase first.'), { autoHideMs: 2800 });
    return;
  }
  IS2.busy = true;
  const erPhase = T('is2.js.erasing_obj', 'Erasing selected object with LaMa neural fill…');
  _is2StartLiveHud(erPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'Apple Silicon ANE + LaMa MPS') });
  try {
    if (imgLayers.length > 1) {
      const compPath = await _is2ExportCompositePath({ includeText: false });
      if (compPath) path = compPath;
    }
    const r = await fetch('/image/inpaint_fast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        mask_path: maskPath,
        record_tree: true,
        tree_id: IS2.tree ? IS2.tree.id : '',
        parent_id: IS2.activeNodeId || '',
        label: T('is2.js.erase_node_lbl', 'Erase Object'),
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      const msg = j.error || j.reason || j.message || (j.offer && j.offer.summary) || ('HTTP ' + r.status);
      throw new Error(msg);
    }
    if (j.tree) IS2.tree = j.tree;
    if (j.node) IS2.activeNodeId = j.node.id;
    _is2PushLayerUndo();
    is2ClearMask();
    IS2.maskHistory = [];
    IS2.maskRedo = [];
    IS2.segPoints = [];
    IS2.segFromPreset = false;
    // Keep floating text overlays intact while replacing the erased image stack cleanly
    const textOnly = IS2.layers.filter(l => l.type === 'text');
    IS2.layers = textOnly;
    await is2LoadBaseImage(j.png_path, T('is2.js.erase_node_lbl', 'Erase Object'), {
      natW: j.width || 0, natH: j.height || 0,
    });
    _is2ScheduleAutoSave();
    _is2Toast(T('is2.js.erased_done', 'Erased cleanly in {s}s · ⌘Z to undo', { s: j.elapsed_seconds }), { autoHideMs: 2800 });
  } catch (e) {
    _is2Toast(T('is2.js.erase_err', 'Erase failed: {msg}', { msg: e.message }), { autoHideMs: 4000 });
  } finally {
    _is2StopLiveHud();
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2DownloadTool(tool) {
  if (IS2.busy) return;
  IS2.busy = true;
  const lbl = tool === 'sam2'
    ? T('is2.js.tool_sam2_name', 'SAM 2.1 (Apache-2.0)')
    : tool === 'lama'
      ? T('is2.js.tool_lama_name', 'LaMa Background Fill (Apache-2.0)')
      : T('is2.js.tool_esrgan_name', 'Real-ESRGAN 2× (BSD-3-Clause)');
  _is2Toast(T('is2.js.tool_downloading', 'Downloading {name} from upstream…', { name: lbl }), { busy: true });
  try {
    const r = await fetch('/image/tools/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool }),
    });
    const j = await r.json();
    const st = j && j.status ? j.status : {};
    const readyNow = tool === 'sam2'
      ? !!st.sam2_ready
      : tool === 'lama'
        ? !!st.ready
        : !!st.ready_neural;
    if (!r.ok || !j.ok || !readyNow) {
      const msg = j.error || j.reason || j.message || st.sam2_error
        || (j.offer && j.offer.summary)
        || (tool === 'sam2'
            ? T('is2.js.tool_sam2_not_ready', 'SAM 2.1 weights downloaded, but SAM 2.1 is not ready in this Python environment. Try Repair engine or Update.')
            : ('HTTP ' + r.status));
      await _is2RefreshToolsStatus();
      throw new Error(msg);
    }
    await _is2RefreshToolsStatus();
    _is2Toast(T('is2.js.tool_installed', '{name} installed and ready on Apple Silicon MPS', { name: lbl }), { autoHideMs: 3200 });
    await is2RefreshLibrary();
  } catch (e) {
    _is2Toast(T('is2.js.tool_err', 'Download failed: {msg}', { msg: e.message }), { autoHideMs: 4500 });
  } finally {
    IS2.busy = false;
    is2SyncUI();
  }
}

async function is2RunUpscale(scale, mode = 'fast') {
  const path = _is2ActiveImagePath();
  if (!path || IS2.busy) return;
  _is2Count('upscale');
  IS2.busy = true;
  const upPhase = T('is2.status.upscaling', 'Upscaling {s}× locally…', { s: scale });
  _is2StartLiveHud(upPhase, { rawTitle: true, showStop: false, pollProgress: false, sub: T('is2.live.local_ops_sub', 'Apple Silicon ANE + LaMa MPS') });
  try {
    const r = await fetch('/image/upscale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        scale,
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
    if (j.node) IS2.activeNodeId = j.node.id;
    await is2LoadBaseImage(j.png_path, T('is2.layers.upscaled', 'Upscaled {s}×', { s: j.scale }), {
      natW: j.width || 0, natH: j.height || 0,
    });
    const upNote = String(j.method || '').startsWith('realesrgan')
      ? T('is2.js.upscaled_neural', 'Real-ESRGAN MPS upscaled to {w} × {h} in {t}s', { w: j.width, h: j.height, t: j.elapsed_seconds })
      : T('is2.js.upscaled_fast', 'Fast upscaled to {w} × {h} in {t}s · Install Real-ESRGAN in Advanced for neural detail', { w: j.width, h: j.height, t: j.elapsed_seconds });
    _is2Toast(upNote, { autoHideMs: 3800 });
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

async function is2DownloadComposite() {
  if (!IS2.layers.length) return;
  _is2Count('save');
  try {
    const out = document.createElement('canvas');
    out.width = IS2.natW || 1344;
    out.height = IS2.natH || 768;
    const ctx = out.getContext('2d');
    const baseIsRgba = IS2.layers.some(l => l.isBase && l.visible && l.rgba);
    const anyOpaqueBase = IS2.layers.some(l => l.isBase && l.visible && !l.rgba);
    if (!baseIsRgba && anyOpaqueBase) {
      ctx.fillStyle = '#121214';
      ctx.fillRect(0, 0, out.width, out.height);
    }
    await _is2DrawOriginals(out, _is2CloneLayerState().layers);
    const blob = await new Promise(res => out.toBlob(res, 'image/png'));
    if (!blob) throw new Error('encode_failed');
    const rawName = (IS2.tree && IS2.tree.name) || IS2.draftProjectName || 'phosphene-image';
    const safeName = String(rawName).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'phosphene-image';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    const visCount = IS2.layers.filter(l => l.visible).length;
    _is2Toast(T('is2.fin.saved_toast', 'Saved {w}×{h} PNG ({n} layers)', { w: out.width, h: out.height, n: visCount }), { autoHideMs: 2600 });
  } catch (e) {
    _is2Toast(T('is2.fin.save_err', 'Save failed: {msg}', { msg: e.message }), { autoHideMs: 3200 });
  }
}

async function _is2StopRender() {
  const id = IS2.renderId;
  if (!id) return;
  IS2.stopRequested = true;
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
}

// The older picker owns the model-specific one-time install and licence screens.
function _is2SetupPill(engine) {
  const pill = _is2$('imgStudioEnginePill');
  const key = {ming: 'ming', h3image: 'h3i', ph3image: 'ph3', h3restyle: 'h3r', ideogram46: 'ideo46'}[engine.split('_')[0]];
  if (!key || _is2$('imgStudioEngine')?.value !== engine) return null;
  const action = pill?.dataset[key];
  return action && !action.endsWith('downloading') ? pill : null;
}

function _is2OfferSetup(j, msg, retry) {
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
  if (IS2.autoSaveTimer) _is2SaveLayeredSnapshot(null, { updateActive: true });
  await IS2.saveTail;
  if (IS2.busy || IS2.saveError || IS2.switching) return;
  const promptEl = _is2$('is2PromptInput');
  const prompt = (promptEl ? promptEl.value : '').trim();
  const activePins = IS2.pins.filter(p => String(p.text || '').trim() || String(p.refPath || '').trim());
  if (!retryBody && !prompt && !activePins.length) {
    _is2Toast(T('is2.err.prompt_empty', 'Describe an image or drop a pin note first.'), { autoHideMs: 2800 });
    if (promptEl) promptEl.focus();
    return;
  }

  _is2Count(retryBody ? 'retry' : (IS2.tool === 'expand' && (IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom)) ? 'expand' : (activePins.length ? 'add' : 'generate'));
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
    // Exclude floating vector text overlays (e.g. NORMAL TUESDAY) when exporting the
    // photo reference for AI edits so diffusion models never treat headline text as a wall!
    const compositePath = await _is2ExportCompositePath({ includeText: false });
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

    const maskPath = await _is2ExportMaskPath();
    const hasOutpaint = IS2.tool === 'expand' && (IS2.outpaint.left || IS2.outpaint.top || IS2.outpaint.right || IS2.outpaint.bottom);
    const pinFallbackPrompt = activePins.length
      ? activePins.map(p => String(p.text || '').trim()).filter(Boolean).join('; ')
      : T('is2.prompt.pin_default', 'Apply localized edits cleanly.');
    const body = {
      prompt: prompt || pinFallbackPrompt,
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
    if (maskPath) body.mask_path = maskPath;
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
    if (hasOutpaint) body.outpaint = { ...IS2.outpaint };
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
      headers: { 'Content-Type': 'application/json' },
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
    }));
    IS2.activeTakeIdx = 0;
    if (j.tree) IS2.tree = j.tree;
    if (j.node) {
      if (!IS2.beforeNodeId && IS2.tree && IS2.tree.nodes && IS2.tree.nodes.length) {
        IS2.beforeNodeId = IS2.tree.nodes[0].id;
      }
      IS2.activeNodeId = j.node.id;
    }
    const pinLayers = Array.isArray(j.pin_layers) ? j.pin_layers : [];
    if (pinLayers.length && IS2.layers.length > 0 && IS2.pinToLayer !== false) {
      // Pin-to-Layer magic: keep the untouched original background intact and
      // stack each lifted Pin Edit right on top as a movable, resizable RGBA layer!
      is2ClearMask();
      IS2.pins = [];
      IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
      let lastLayer = null;
      for (const pl of pinLayers) {
        const im = await _is2LoadImage(_is2ImgUrl(pl.path));
        const nl = {
          id: 'l_pin_' + (IS2.layerSeq++),
          type: 'img',
          isBase: false,
          name: pl.name || T('is2.js.pin_layer_fallback', 'Pin Layer'),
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
      _is2Toast(T(
        j.pin_turbo ? 'is2.js.pin_layer_added_turbo' : 'is2.js.pin_layer_added',
        j.pin_turbo
          ? 'Added "{name}" as a movable RGBA layer ({s}s · Pin Turbo) — drag or resize freely'
          : 'Added "{name}" as a movable RGBA layer ({s}s) — drag or resize freely',
        {
          name: (lastLayer && lastLayer.name) || T('is2.js.pin_layer_fallback', 'Pin Layer'),
          s: j.elapsed_seconds,
        }
      ), { autoHideMs: 4200 });
    } else if (cands[0] && cands[0].png_path) {
      is2ClearMask();
      IS2.maskHistory = [];
      IS2.maskRedo = [];
      IS2.segPoints = [];
      IS2.segFromPreset = false;
      IS2.pins = [];
      IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
      if (IS2.tool === 'expand' || IS2.tool === 'pin' || IS2.tool === 'brush' || IS2.tool === 'select') IS2.tool = 'move';
      await is2LoadBaseImage(cands[0].png_path, job.name, { rgba: !!body.ming_transparent });
      _is2Toast(T('is2.status.done', 'Finished in {s}s', { s: j.elapsed_seconds }), { autoHideMs: 3200 });
    } else {
      _is2Toast(T('is2.status.done', 'Finished in {s}s', { s: j.elapsed_seconds }), { autoHideMs: 3200 });
    }
    _is2WarnIgnoredRefs(j);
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

function _is2StartLiveHud(modelName, { rawTitle = false, showStop = true, pollProgress = true, sub: subOverride = '', elapsedOffset = 0, initPct = 3 } = {}) {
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
    ? ` · ~${Math.round(eta)}s ${T('is2.js.eta_left', 'left')}`
    : '';
  const applyBar = (pct, secStr, etaSec = IS2._hudEtaSec) => {
    // Strictly monotonic 0..97% — NEVER jumps backwards or hits 99% prematurely
    IS2._hudPct = Math.max(IS2._hudPct, Math.min(97, pct));
    const pInt = Math.round(IS2._hudPct);
    const w = `${IS2._hudPct.toFixed(1)}%`;
    if (fill) { fill.classList.remove('is-indet'); fill.style.width = w; }
    if (dockFill) { dockFill.classList.remove('is-indet'); dockFill.style.width = w; }
    if (el) el.textContent = `${pInt}% · ${secStr}s${fmtEta(etaSec)}`;
  };
  if (ph) ph.textContent = IS2._hudPhaseText;
  if (dockProg) dockProg.hidden = false;
  if (stopBtn) stopBtn.hidden = !showStop;
  if (sub) sub.textContent = subOverride || T('is2.live.local_sub', 'Apple Silicon local MLX · Stop anytime');
  applyBar(IS2._hudPct, elapsedOffset > 0 ? elapsedOffset.toFixed(1) : '0.0', null);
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
      const secStr = sec.toFixed(1);
      if (pr.phase) {
        IS2._hudPhaseText = pr.phase;
        if (ph) ph.textContent = pr.phase;
      }
      if (typeof pr.eta_sec === 'number' && pr.eta_sec > 0) {
        IS2._hudEtaSec = pr.eta_sec;
      }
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
    const secStr = sec.toFixed(1);
    if (!pollProgress) {
      // Smooth monotonic fill up to 92% for local neural ops (Split / Extract / Erase / Upscale)
      applyBar(5 + 87 * (1 - Math.exp(-sec / 4.2)), secStr, Math.max(1, Math.round(6 - sec)));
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
      _is2StartLiveHud(pr.phase || T('is2.js.live_rendering', 'Rendering…'), {
        rawTitle: true,
        showStop: true,
        pollProgress: true,
        elapsedOffset: Number(pr.elapsed_sec || 0),
        initPct: Number(pr.pct || 5),
      });
    }
  } catch (_) {}
}

async function is2HandleDroppedFiles(files, { target = 'canvas' } = {}) {
  const list = Array.from(files || []).filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name || ''));
  for (const f of list) {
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
        if (txt) {
          const seedPart = meta.seed != null ? ` · ${meta.seed}` : '';
          txt.textContent = T('is2.recall.detected', 'Phosphene PNG detected ({eng}{seed})', {
            eng: meta.engine || 'Phosphene',
            seed: seedPart,
          });
        }
        const toast = _is2$('is2RecallToast');
        if (toast) toast.hidden = false;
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
        await is2AddPhotoLayer(path, f.name);
      }
    } catch (e) {
      _is2Toast(T('is2.err.upload', 'Upload failed: {msg}', { msg: e.message }), { autoHideMs: 3500 });
    }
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
  const toolsPromise = _is2RefreshToolsStatus();
  try {
    const [libRes, engRes, treeRes, charRes, loraRes] = await Promise.allSettled([
      fetch('/library/images').then(r => r.ok ? r.json() : null),
      fetch('/image/engine_status').then(r => r.ok ? r.json() : null),
      _is2ProjectPages(),
      fetch('/characters').then(r => r.ok ? r.json() : null),
      fetch('/loras?exclude_characters=1').then(r => r.ok ? r.json() : null),
    ]);
    await toolsPromise;
    if (loraRes.status === 'fulfilled' && loraRes.value && Array.isArray(loraRes.value.user)) {
      IS2.availableLoras = loraRes.value.user.filter(l => l && l.path).slice(0, 24);
    }
    if (libRes.status === 'fulfilled' && libRes.value) {
      const imgs = Array.isArray(libRes.value.images) ? libRes.value.images : [];
      const _isScratchAsset = (p) => /(?:^|\/)(?:segment_mask|cutout_rgba|outpaint_mask|outpaint_base|pin_roi_ref|pin_ref_clean_\d+|pin_layer_\d+|inpaint_preclear|is2_mask|layer_\d+_(?:bg|obj)|erased_object)[^/]*\.png$/i.test(String(p || ''));
      IS2.recentItems = imgs
        .filter(im => !_isScratchAsset(im.png_path || im.path))
        .slice(0, 16)
        .map(im => ({
          path: im.png_path || im.path,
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
    }
    if (treeRes.status === 'fulfilled' && treeRes.value && Array.isArray(treeRes.value.trees)) {
      IS2.projects = treeRes.value.trees;
      if (IS2.projects.length && !IS2.tree && !IS2.layers.length && !IS2._freshBlankProject) {
        await is2OpenProject(IS2.projects[0]);
      }
    }
    is2SyncUI();
  } catch (_) {}
}

function _is2UpsertProjectList(tree) {
  if (!tree || !tree.id) return;
  const rest = (IS2.projects || []).filter(t => t.id !== tree.id);
  IS2.projects = [tree, ...rest];
}

function is2SyncProjectBar() {
  const cnt = _is2$('is2ProjectsCount');
  if (cnt) cnt.textContent = String((IS2.projects || []).length);
  const nameInp = _is2$('is2ProjectName');
  const activeName = IS2.draftProjectName || IS2.tree?.name || '';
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
      st.textContent = T('is2.proj.blank_status', 'New blank project');
    }
  }
  const hasArt = (IS2.layers || []).length > 0;
  const fk = _is2$('is2ForkMenuBtn');
  const sv = _is2$('is2SaveSnapBtn');
  if (fk) fk.disabled = !hasArt;
  if (sv) sv.disabled = !hasArt;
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
  IS2.autoSaveTimer = setTimeout(() => {
    IS2.autoSaveTimer = 0;
    _is2SaveLayeredSnapshot(null, { op: 'layers', updateActive: true });
  }, 850);
}

async function _is2CanLeave() {
  if (IS2.busy || IS2.switching) return false;
  const doc = IS2.documentId;
  let pending;
  do {
    if (IS2.autoSaveTimer) _is2SaveLayeredSnapshot(null, { updateActive: true });
    pending = IS2.saveTail;
    await pending;
  } while (IS2.autoSaveTimer || pending !== IS2.saveTail);
  if (doc !== IS2.documentId || IS2.switching || IS2.busy) return false;
  if (!IS2.saveError) return true;
  const discard = document.querySelector('[data-i18n="sbeRecover.discard"]').textContent;
  return window.confirm(T('editor.not_saved_2', 'NOT SAVED') + ' · ' + IS2.saveError + '\n'
    + discard + ' ' + T('editor.unsaved_changes', 'unsaved changes') + '?');
}

function _is2ResetDocument() {
  IS2.documentId++;
  IS2.savingProject = false;
  IS2.saveError = '';
  IS2.natW = 1344;
  IS2.natH = 768;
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
  IS2.segPoints = [];
  IS2.splitMeta = null;
  IS2.compare = false;
  IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  is2ClearMask();
  IS2.maskHistory = [];
  IS2.maskRedo = [];
  IS2.tool = 'move';
}

async function is2NewProject() {
  if (!(await _is2CanLeave())) return;
  _is2ResetDocument();
  IS2._freshBlankProject = true;
  const pm = _is2$('is2ProjectsModal');
  if (pm) pm.hidden = true;
  const fp = _is2$('is2ForkPopover');
  if (fp) fp.hidden = true;
  is2SyncUI();
  _is2Toast(T('is2.proj.blank_status', 'New blank project'), { autoHideMs: 3200 });
}

async function is2OpenProject(tree, versionId = '') {
  if (!tree?.nodes?.length || !(await _is2CanLeave())) return false;
  if (IS2.switching) return false;
  IS2.switching = true;
  try {
    // A save may have returned a fresher copy while the gallery was open.
    if (tree.id === IS2.tree?.id) tree = IS2.tree;
    const node = tree.nodes.find(n => n.id === versionId) || tree.nodes[tree.nodes.length - 1];
    _is2ResetDocument();
    IS2._freshBlankProject = false;
    IS2.tree = tree;
    IS2.draftProjectName = tree.name || '';
    IS2.beforeNodeId = tree.nodes[0].id;
    IS2.activeNodeId = node.id;
    const pm = _is2$('is2ProjectsModal');
    if (pm) pm.hidden = true;
    await is2RestoreLayeredDocument(node);
    // Imported and older versions may lack a prompt. Keep the current draft in that case.
    const input = _is2$('is2PromptInput');
    if (input && typeof node.prompt === 'string' && node.prompt.trim()) input.value = node.prompt;
    is2SyncUI();
    return true;
  } catch (e) {
    _is2Toast(e.message, { autoHideMs: 5000 });
    is2SyncUI();
    return false;
  } finally {
    IS2.switching = false;
  }
}

async function is2RenameActiveProject(newName) {
  const clean = String(newName || '').trim().slice(0, 60);
  if (!clean) return;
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
    if (IS2.autoSaveTimer) _is2SaveLayeredSnapshot(null, { updateActive: true });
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
  try {
    const r = await fetch('/image/project/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tree_id: treeId }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    IS2.projects = Array.isArray(j.trees) ? j.trees : IS2.projects.filter(t => t.id !== treeId);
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
  const activeBadge = _is2Esc(T('is2.proj.active_badge', 'Open'));
  const openBtnLbl = _is2Esc(T('is2.proj.open_btn', 'Open'));
  const forkBtnLbl = _is2Esc(T('is2.proj.fork_short', 'Fork'));
  const delTitle = _is2Esc(T('is2.proj.del_title', 'Remove project from list (keeps PNG files on disk)'));
  const starTitle = _is2Esc(T('is2.proj.star_title', 'Star / pin project to top'));

  const q = (IS2.projQuery || '').trim().toLowerCase();
  let filtered = (IS2.projects || []).filter(t => {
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
  const gallery = await _is2ProjectPages();
  if (!gallery) return;
  IS2.projects = gallery.trees;
  is2RenderProjectsModal();
  m.hidden = false;
  setTimeout(() => { _is2$('is2ProjSearch')?.focus(); }, 30);
}

function _is2SerializeLayers() {
  return (IS2.layers || []).map(l => ({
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
    ...(l.adj ? { adj: _is2LayerAdj(l) } : {}),
    opacity: typeof l.opacity === 'number' ? Number(l.opacity.toFixed(3)) : 1,
    blend: l.blend || 'source-over',
    ...(l.type === 'text' ? {
      text: l.text || '',
      font: l.font || 'display',
      size: typeof l.size === 'number' ? l.size : 0.11,
      color: l.color || '#F4F4F5',
    } : {}),
  }));
}

function _is2SaveLayeredSnapshot(label, { op = 'layers', updateActive = false, parentIdOverride = '' } = {}) {
  clearTimeout(IS2.autoSaveTimer);
  IS2.autoSaveTimer = 0;
  if (!IS2.layers.length) return Promise.resolve(false);
  const doc = IS2.documentId;
  const rev = ++IS2.saveRevision;
  const nodeId = IS2.activeNodeId;
  const body = {
    label: label || T('is2.js.layered_comp', 'Layered Composition'), op,
    tree_id: IS2.tree?.id || '', parent_id: parentIdOverride || nodeId || '',
    project_name: IS2.draftProjectName || IS2.tree?.name || '',
    width: IS2.natW, height: IS2.natH, aspect: IS2.aspect,
    rgba: IS2.layers.some(l => l.isBase && l.rgba),
    layers: _is2SerializeLayers(),
  };
  if (updateActive && body.tree_id && nodeId) body.update_node_id = nodeId;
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
      body.path = await _is2ExportCompositePath(body);
      if (!body.path) body.path = body.layers.find(l => l.path)?.path;
      if (!body.path) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
      const r = await fetch('/image/tree', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok || !j.tree || !j.node) throw new Error(j.error || ('HTTP ' + r.status));
      _is2UpsertProjectList(j.tree);
      if (doc !== IS2.documentId || (body.tree_id && IS2.tree?.id !== body.tree_id)) return true;
      IS2._freshBlankProject = false;
      IS2.tree = j.tree;
      if (!IS2.beforeNodeId) IS2.beforeNodeId = j.tree.nodes[0]?.id;
      if (nodeId === IS2.activeNodeId || !nodeId) IS2.activeNodeId = j.node.id;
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

async function is2RestoreLayeredDocument(node) {
  if (!node) return;
  const spec = Array.isArray(node.layers) ? node.layers : [];
  if (!spec.length) {
    await is2LoadBaseImage(node.path, node.label, { rgba: !!node.rgba, natW: node.width || 0, natH: node.height || 0 });
    return;
  }
  const restored = [];
  for (const s of spec) {
    if (s.type === 'text') {
      restored.push({
        id: 'l_tx_' + (IS2.layerSeq++),
        type: 'text',
        isBase: false,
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
    if (!s.path) throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
    try {
      const im = await _is2LoadImage(node.width && node.height ? _is2ImgUrl(s.path) : _is2OriginalUrl(s.path));
      if (s.isBase || !restored.length) {
        IS2.natW = node.width || im.naturalWidth || IS2.natW || 1344;
        IS2.natH = node.height || im.naturalHeight || IS2.natH || 768;
      }
      restored.push({
        id: 'l_doc_' + (IS2.layerSeq++),
        type: 'img',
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
        ...(s.adj ? { adj: _is2LayerAdj(s) } : {}),
        opacity: typeof s.opacity === 'number' ? s.opacity : 1,
        blend: s.blend || 'source-over',
      });
    } catch (_) {
      throw new Error(T('queue.a_file_this_render_needs', 'A file this render needs is missing.'));
    }
  }
  if (!restored.length) {
    await is2LoadBaseImage(node.path, node.label, { rgba: !!node.rgba, natW: node.width || 0, natH: node.height || 0 });
    return;
  }
  is2ClearMask();
  IS2.compare = false;
  IS2.segPoints = [];
  IS2.pins = [];
  IS2.outpaint = { left: 0, top: 0, right: 0, bottom: 0 };
  IS2.layers = restored;
  IS2.layerUndo = [];
  IS2.layerRedo = [];
  const topLayer = restored.slice().reverse().find(l => !l.isBase) || restored[0];
  _is2SetSelectedLayers(topLayer ? [topLayer.id] : []);
  IS2.tool = 'move';
  const baseIm = restored.find(l => l.img)?.img;
  if (baseIm) _is2ExtractPalette(baseIm);
  is2SyncUI();
  is2FitStage();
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
      name: T('is2.layers.mask_name', 'Inpaint Mask'),
      sub: T('is2.layers.mask_sub', 'Feathered {f}px · {p}% area', { f: IS2.brushFeather, p: IS2.maskCoveragePct }),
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
        : (l.rgba ? T('is2.layers.rgba_sub', 'Transparent RGBA') : `${IS2.natW} × ${IS2.natH}`),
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
  const svgLocked = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const svgUnlocked = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity=".5"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/></svg>';
  list.innerHTML = rows.map(r => `
    <div class="is2-layer-row ${r.selected ? 'selected' : ''} ${r.multiSel ? 'multi-sel' : ''} ${!r.visible ? 'dimmed' : ''} ${r.locked ? 'locked' : ''}" data-is2-lid="${_is2Esc(r.id)}">
      <div class="is2-layer-thumb ${r.type === 'mask' ? 'is-mask' : ''}">
        ${r.type === 'img' && r.imgUrl ? `<img src="${_is2Esc(r.imgUrl)}" alt="">` : r.type === 'text' ? 'T' : '●'}
      </div>
      <div class="is2-layer-info">
        <div class="is2-layer-name">${_is2Esc(r.name)}</div>
        <div class="is2-layer-sub">${_is2Esc(r.sub)}${r.locked ? ' · ' + _is2Esc(T('is2.layers.locked_tag', 'Locked')) : ''}</div>
      </div>
      ${r.id !== '__mask__' ? `<div class="is2-layer-acts">
        ${!r.isBase ? `<button type="button" class="is2-icon-btn ${r.locked ? 'is-locked' : ''}" data-is2-lock="${_is2Esc(r.id)}" title="${lockTitle}">${r.locked ? svgLocked : svgUnlocked}</button>` : ''}
        <button type="button" class="is2-icon-btn" data-is2-eye="${_is2Esc(r.id)}" title="${visTitle}">${r.visible ? '◉' : '○'}</button>
      </div>` : ''}
    </div>
  `).join('');

  list.querySelectorAll('.is2-layer-row').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-is2-eye]') || e.target.closest('[data-is2-lock]')) return;
      const lid = el.dataset.is2Lid;
      if (lid === '__mask__') { is2SetTool('brush'); return; }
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
  grid.innerHTML = castNewBtn + items.map((it, idx) => {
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
          <div class="is2-asset-name">${_is2Esc(it.name)}</div>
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
      const act = actBtn ? actBtn.dataset.is2Act : (item.isCharacter ? 'ref' : (IS2.layers.length ? 'layer' : 'open'));
      if (act === 'open') {
        is2LoadBaseImage(item.path, item.name, { recordTree: true, op: 'open', label: T('is2.tree.original', 'Original'), resetTree: true });
      } else if (act === 'layer') {
        is2AddPhotoLayer(item.path, item.name);
      } else {
        const ex = IS2.refs.findIndex(r => (item.charId && r.charId === item.charId) || r.path === item.path);
        if (ex >= 0) IS2.refs.splice(ex, 1);
        else IS2.refs.push({
          path: item.path,
          paths: Array.isArray(item.pictures) && item.pictures.length ? item.pictures.slice(0, 3) : [item.path],
          name: item.name,
          url: item.url,
          isCharacter: !!item.isCharacter,
          charId: item.charId || '',
        });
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
      treeEl.innerHTML = `<div class="is2-empty-note">${_is2Esc(T('is2.tree.empty', 'Your non-destructive edit tree and branches appear here once you generate or open a photo.'))}</div>`;
    } else {
      const snapSub = T('is2.tree.snapback_sub', 'Snapback · Lab calibrated');
      const cmpTitle = _is2Esc(T('is2.js.tree_cmp_title', 'Set as Before anchor for A/B Compare'));
      const forkNodeTitle = _is2Esc(T('is2.js.tree_fork_title', 'Fork a new branch starting from this version'));
      treeEl.innerHTML = nodes.map(n => {
        const lcnt = Array.isArray(n.layers) ? n.layers.length : 0;
        const subTxt = lcnt > 1
          ? T('is2.tree.layers_sub', '{n} editable layers', { n: lcnt }) + (n.width && n.height ? ` · ${n.width}×${n.height}` : '')
          : (n.snapback ? snapSub : (n.width && n.height ? `${n.width}×${n.height}` : n.op));
        return `
        <div class="is2-tree-node ${n.branch ? 'branch' : ''} ${n.id === IS2.activeNodeId ? 'active' : ''}" data-is2-nid="${_is2Esc(n.id)}">
          <div class="is2-tree-thumb ${n.rgba ? 'rgba-bg' : ''}"><img src="${_is2Esc(_is2ThumbUrl(n.path))}" alt=""></div>
          <div class="is2-tree-meta">
            <div class="is2-tree-name">${n.branch ? '<span class="is2-tree-branch-glyph">↳</span>' : ''}<span class="is2-tree-ver">${_is2Esc(n.ver)}</span>${_is2Esc(n.label)}</div>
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
          IS2.activeTakeIdx = Number(card.dataset.is2Tidx);
          const tk = IS2.takes[IS2.activeTakeIdx];
          if (tk && tk.png_path) is2LoadBaseImage(tk.png_path, T('is2.takes.label_n', 'Take #{n}', { n: IS2.activeTakeIdx + 1 }));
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
    const flipY = p.y > 54 ? 'flip-y' : '';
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
            <button type="button" class="is2-pin-layer-toggle ${IS2.pinToLayer !== false ? 'on' : ''}" data-is2-pinlayertog="${p.id}" title="${_is2Esc(T('is2.js.pin_layer_tog_title', 'Lift the Pin Edit into its own movable RGBA layer above your untouched background'))}">${IS2.pinToLayer !== false ? '● ' + _is2Esc(T('is2.js.pin_as_layer', 'As Layer')) : _is2Esc(T('is2.js.pin_flatten', 'Flatten'))}</button>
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
        title: `${n.ver} ${n.label}`,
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
        if (it.takeIdx != null) IS2.activeTakeIdx = it.takeIdx;
        modal.hidden = true;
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
    const out = document.createElement('canvas');
    out.width = IS2.natW || 1344;
    out.height = IS2.natH || 768;
    const ctx = out.getContext('2d');
    const hasRgba = IS2.layers.some(l => l.visible && l.rgba);
    if (!hasRgba) {
      ctx.fillStyle = '#121214';
      ctx.fillRect(0, 0, out.width, out.height);
    }
    await _is2DrawOriginals(out, _is2CloneLayerState().layers);
    const blob = await new Promise(res => out.toBlob(res, 'image/png'));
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
            <span class="is2-ram-badge ${fits ? '' : 'tight'}">${_is2Esc(ramLbl)}</span>
          </div>
        </button>
      `;
    }).join('');
    mList.querySelectorAll('[data-is2-jid]').forEach(btn => {
      btn.addEventListener('click', () => {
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
        IS2.aspect = btn.dataset.is2Asp;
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
  if (IS2.hasMask) chips.push(`<span class="is2-ctx-chip mask">● ${_is2Esc(T('is2.chip.mask', 'Mask · {p}%', { p: IS2.maskCoveragePct }))}</span>`);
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
          ? T('is2.gen.inpaint', 'Inpaint Mask')
          : IS2.pins.length
            ? T('is2.gen.pin', 'Apply Pin Edit')
            : T('is2.js.gen_generate', 'Generate');
  }
}

function is2SyncUI() {
  is2SyncProjectBar();
  const hasArt = IS2.layers.length > 0;
  const empty = _is2$('is2EmptyState');
  const xform = _is2$('is2Transform');
  const finBar = _is2$('is2FinishBar');
  const toolPill = _is2$('is2ToolPill');
  if (empty) empty.hidden = hasArt;
  if (xform) xform.hidden = !hasArt;
  if (finBar) finBar.hidden = !hasArt;
  if (toolPill) toolPill.hidden = !hasArt;

  const frameTag = _is2$('is2EmptyFrameTag');
  if (frameTag) frameTag.textContent = `${IS2.aspect} · ${IS2.natW} × ${IS2.natH}`;

  const ab = _is2$('is2Artboard');
  if (ab) {
    ab.classList.toggle('is2-mode-brush', IS2.tool === 'brush');
    ab.classList.toggle('is2-mode-select', IS2.tool === 'select');
    ab.classList.toggle('is2-mode-pin', IS2.tool === 'pin');
  }

  const bSub = _is2$('is2BrushSub');
  const sSub = _is2$('is2SelectSub');
  const eSub = _is2$('is2ExpandSub');
  const cSub = _is2$('is2CompareSub');
  if (bSub) bSub.hidden = !hasArt || IS2.tool !== 'brush';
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
      if (lLbl && beforeNode) lLbl.textContent = T('is2.js.cmp_before', 'BEFORE · {v} {l}', { v: beforeNode.ver, l: beforeNode.label });
      if (rLbl && activeNode) rLbl.textContent = T('is2.js.cmp_after', 'AFTER · {v} {l}', { v: activeNode.ver, l: activeNode.label });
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
    is2ApplyExpandPreset('16:9');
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
  _is2$('is2EraseObjBtn')?.addEventListener('click', is2EraseMaskedObject);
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
  _is2$('is2SelEraseBtn')?.addEventListener('click', is2EraseMaskedObject);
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
  _is2$('is2FinSaveBtn')?.addEventListener('click', is2DownloadComposite);
  _is2$('is2FinAnimateBtn')?.addEventListener('click', async () => {
    const hasOverlays = IS2.layers.some(l => l.visible && !l.isBase);
    const path = hasOverlays
      ? ((await _is2ExportCompositePath({ includeText: true })) || _is2ActiveImagePath())
      : _is2ActiveImagePath();
    if (!path) return;
    _is2Count('animate');
    const prompt = (_is2$('is2PromptInput') || {}).value || '';
    if (typeof animateFromPhoto === 'function') animateFromPhoto({ path, prompt });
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
    sel.opacity = pct / 100;
    const ov = _is2$('is2LayerOpacityVal'); if (ov) ov.textContent = `${pct}%`;
    is2RenderStage();
  });
  _is2$('is2LayerBlend')?.addEventListener('change', (e) => {
    const sel = IS2.layers.find(l => l.id === IS2.selLayerId);
    if (!sel) return;
    sel.blend = e.target.value || 'source-over';
    is2RenderStage();
  });
  _is2$('is2LayerUpBtn')?.addEventListener('click', () => is2MoveSelectedLayerOrder('up'));
  _is2$('is2LayerDownBtn')?.addEventListener('click', () => is2MoveSelectedLayerOrder('down'));
  _is2$('is2LayerDupBtn')?.addEventListener('click', is2DuplicateSelectedLayers);
  _is2$('is2DelLayerBtn')?.addEventListener('click', is2DeleteSelectedLayers);
  _is2$('is2LayerRemBgBtn')?.addEventListener('click', is2SmartRemoveBg);
  _is2$('is2HdCleanBgBtn')?.addEventListener('click', is2UpgradeCleanBackground);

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
    if (rec && rec.path) is2AddPhotoLayer(rec.path, rec.name);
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
    if (!e.target.closest('#is2CtxMenu') && !e.target.closest('#is2QbMoreBtn')) is2CloseContextMenu();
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
  _is2$('is2BranchBtn')?.addEventListener('click', async () => {
    if (!IS2.layers.length) return;
    if (!(await _is2SaveLayeredSnapshot(
      T('is2.tree.snapshot', 'Version snapshot'),
      { op: 'snapshot', updateActive: false }
    ))) return;
    _is2Toast(T('is2.status.branched', 'Saved version with all layers in History & Forks'), { autoHideMs: 2400 });
  });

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
  _is2$('is2SaveSnapBtn')?.addEventListener('click', async () => {
    if (!IS2.layers.length) return;
    if (!(await _is2SaveLayeredSnapshot(
      T('is2.tree.snapshot', 'Version snapshot'),
      { op: 'snapshot', updateActive: false }
    ))) return;
    _is2Toast(T('is2.status.branched', 'Saved version with all layers in History & Forks'), { autoHideMs: 2400 });
  });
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
    cz.addEventListener('dragover', (e) => { e.preventDefault(); cz.classList.add('dragover'); });
    cz.addEventListener('dragleave', () => cz.classList.remove('dragover'));
    cz.addEventListener('drop', (e) => {
      e.preventDefault(); cz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        is2HandleDroppedFiles(e.dataTransfer.files, { target: 'canvas' });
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
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    IS2.zoom = Math.max(0.35, Math.min(3.0, +(IS2.zoom + step).toFixed(2)));
    _is2ApplyZoom();
  }, { passive: false });
  _is2$('is2ZoomBtn')?.addEventListener('click', () => {
    IS2.zoom = IS2.zoom === 1 ? 1.5 : 1;
    IS2.panX = 0; IS2.panY = 0;
    _is2ApplyZoom();
  });
  vp?.addEventListener('pointerdown', (e) => {
    if (!IS2.spaceDown) return;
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
    if (IS2.tool !== 'brush' || IS2.spaceDown) { bCur.hidden = true; return; }
    const r = mc.getBoundingClientRect();
    const z = Math.max(0.1, IS2.zoom || 1);
    const x = (e.clientX - r.left) / z;
    const y = (e.clientY - r.top) / z;
    const d = Math.max(8, IS2.brushSize);
    bCur.hidden = false;
    bCur.classList.toggle('is-eraser', IS2.brushMode === 'eraser');
    bCur.style.left = x + 'px';
    bCur.style.top = y + 'px';
    bCur.style.width = d + 'px';
    bCur.style.height = d + 'px';
    bCur.style.boxShadow = IS2.brushFeather > 0
      ? `0 0 ${Math.round(IS2.brushFeather * 0.45)}px ${IS2.brushMode === 'eraser' ? 'rgba(94,234,255,.55)' : 'rgba(255,46,159,.55)'}`
      : 'none';
  });
  mc?.addEventListener('pointerleave', () => { if (bCur) bCur.hidden = true; });
  mc?.addEventListener('pointerdown', (e) => {
    if (IS2.tool !== 'brush' || IS2.spaceDown) return;
    brushing = true;
    _is2PushMaskUndo();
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

  sc?.addEventListener('contextmenu', (e) => {
    if (IS2.compare || !IS2.layers.length) return;
    e.preventDefault();
    const r = sc.getBoundingClientRect();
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
    is2OpenContextMenu(e.clientX, e.clientY, { fx, fy, targetLayer: hits[0] || null });
  });
  sc?.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return; // handled by contextmenu
    is2CloseContextMenu();
    if (IS2.spaceDown || IS2.compare) return;
    const r = sc.getBoundingClientRect();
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
          moved: false,
        };
      }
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
      const r = sc.getBoundingClientRect();
      const vr = _is2LayerVisualRect(sel);
      layerDrag = {
        mode: hEl.dataset.is2Handle,
        layer: sel,
        vr,
        sx: (e.clientX - r.left) / r.width,
        sy: (e.clientY - r.top) / r.height,
        ox: sel.x, oy: sel.y, ow: sel.w, oh: sel.h,
        moved: false,
      };
    });
  });
  window.addEventListener('pointermove', (e) => {
    if (!layerDrag || !sc) return;
    const r = sc.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    const dx = fx - layerDrag.sx, dy = fy - layerDrag.sy;
    if (!layerDrag.moved && (Math.abs(dx) > 0.002 || Math.abs(dy) > 0.002)) {
      _is2PushLayerUndo();
      layerDrag.moved = true;
      IS2.draggingLayer = true;
    }
    if (!layerDrag.moved) return;
    if (layerDrag.mode === 'move') {
      (layerDrag.targets || [{ layer: layerDrag.layer, ox: layerDrag.ox, oy: layerDrag.oy }]).forEach(t => {
        t.layer.x = Math.max(-0.5, Math.min(0.95, t.ox + dx));
        t.layer.y = Math.max(-0.5, Math.min(0.95, t.oy + dy));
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
      layerDrag = null;
      IS2.draggingLayer = false;
      is2RenderSelection();
      if (didMove) _is2ScheduleAutoSave();
    }
  });

  sc?.addEventListener('dblclick', (e) => {
    if (IS2.tool !== 'move' || IS2.compare) return;
    const r = sc.getBoundingClientRect();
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

  window.addEventListener('keydown', (e) => {
    if (!IS2.active) return;
    const inText = e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || e.target.isContentEditable);
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      is2Generate();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      if (!inText) {
        if (IS2.tool === 'select' && !e.shiftKey && IS2.segPoints.length) {
          e.preventDefault();
          IS2.segPoints.pop();
          if (IS2.segPoints.length && !IS2.segFromPreset) {
            is2RunSegment('point', { applyAsCutout: false, points: IS2.segPoints });
          } else if (IS2.maskHistory.length) {
            is2UndoMask();
            is2RenderSegPts();
          } else {
            is2ClearMask();
            is2SyncUI();
          }
          return;
        }
        const ok = ((IS2.tool === 'brush' || IS2.tool === 'select') && (e.shiftKey ? IS2.maskRedo.length : IS2.maskHistory.length))
          ? (e.shiftKey ? is2RedoMask() : is2UndoMask())
          : (e.shiftKey ? is2RedoLayer() : is2UndoLayer());
        if (ok) e.preventDefault();
      }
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
      is2CloseContextMenu();
      _is2ClosePopovers();
      const pm = _is2$('is2ProjectsModal'); if (pm) pm.hidden = true;
      const cm = _is2$('is2ContactModal'); if (cm) cm.hidden = true;
      is2ToggleShortcuts(false);
      if (IS2.pins.some(p => p.open)) { IS2.pins.forEach(p => { p.open = false; }); is2RenderPins(); }
      else if (IS2.hasMask || IS2.segPoints.length) { IS2.segPoints = []; is2ClearMask(); is2SyncUI(); }
      else if (IS2.selLayerIds.length || IS2.selLayerId) { _is2SetSelectedLayers([]); is2RenderLayersPanel(); is2RenderSelection(); }
      return;
    }
    if (inText) return;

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
    else if (e.code === 'Space') { IS2.spaceDown = true; _is2$('is2Viewport')?.classList.add('is2-panning'); e.preventDefault(); }
  });
  window.addEventListener('paste', (e) => {
    if (!IS2.active) return;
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

  window.addEventListener('resize', () => {
    if (!IS2.active) return;
    _is2CheckResponsiveRails();
    is2FitStage();
  });
}

function imageStudio2Enter() {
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

// Belt-and-suspenders: if the page restored the Images tab before this module
// finished evaluating (e.g. reload on #imageStudio2), enter immediately so
// every button, listener, library grid, and active-render HUD wires up.
(() => {
  const ws = _is2$('imageStudio2');
  if (ws && !ws.hidden && !IS2.active) {
    try { imageStudio2Enter(); } catch (e) { console.warn('imageStudio2Enter auto-boot failed', e); }
  }
})();
