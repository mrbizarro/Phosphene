// webapp/js/topbar.js — the Studio top bar, owner-selected One line layout.
// Reuses live health, report and update controls; click tags retain bar=v1.

const BAR = "1";
const BAR_TAG = "v1";
const mac = () => (typeof isMacApp === 'function' ? isMacApp() : (typeof BOOT !== 'undefined' && BOOT.distribution === 'mac-app'));

// ---------------------------------------------------------------- icons (24px, stroke = currentColor)
const SVG = (body, extra = '') => `<svg class="tb-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`;
const IC = {
  models: SVG('<path d="M6 4.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0M14 4.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0M22 4.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0M4 9c0 3 8 1 8 5M20 9c0 3-8 1-8 5M8 14h8a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z"/><path d="M12 8.5v3.5" class="tb-ic-accent"/>'),
  support: SVG('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" stroke-width="2.4"/>'),
  theme: SVG('<path d="M12 3.2c-5 0-9 3.8-9 8.7 0 4.8 3.9 8.9 8.7 8.9 1.5 0 2.2-.9 2.2-2 0-1.5-1.3-1.8-1.3-3.1 0-1 .8-1.7 2-1.7h2.2c2.4 0 4.2-1.6 4.2-4.1 0-4-4-6.7-9-6.7Z"/><g stroke="none"><circle cx="7.4" cy="12.2" r="1.55" fill="var(--tb-c3, #ff2e9f)"/><circle cx="10.3" cy="7.9" r="1.55" fill="var(--tb-c2, #b14aff)"/><circle cx="15.4" cy="8.2" r="1.55" fill="var(--tb-c1, #5eeaff)"/></g>'),
  update: SVG('<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>'),
  restart: SVG('<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>'),
  github: '<svg class="tb-ic tb-ic-fill" viewBox="0 0 16 16" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>',
  x: '<svg class="ph tb-ic" aria-hidden="true"><use href="#ph-x-brand"/></svg>',
  // Earlier versions (owner, 30 Nov 2026: "an arrow with the circle ... a unique icon"): a ring that runs back
  // around a clock face, the ring in the brand's pink to cyan. Our own drawing; the same one heads the page.
  earlier: earlierIcon('tbEarlierGrad'),
};
function earlierIcon(gid, cls = 'tb-ic tb-ic-earlier') {
  return `<svg class="${cls}" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + `<defs><linearGradient id="${gid}" x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="var(--tb-c3, #ff2e9f)"/><stop offset=".55" stop-color="var(--tb-c2, #b14aff)"/><stop offset="1" stop-color="var(--tb-c1, #5eeaff)"/></linearGradient></defs>`
    + `<path d="M4.6 9.2A8 8 0 1 1 4 12.9" stroke="url(#${gid})"/><path d="M3.6 4.9v4.6h4.6" stroke="url(#${gid})"/>`
    + `<path d="M12 7.9v4.3l2.9 1.7" stroke="currentColor"/></svg>`;
}

const cls = (...names) => names.join(' ');   // class lists (kept out of the copy check, they are not words)
function h(tag, attrs = {}, html = '') {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  if (html) e.innerHTML = html;
  return e;
}
const esc = (t) => String(t).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

// ---------------------------------------------------------------- source tags
function nativePost(msg) {
  try { window.webkit.messageHandlers.phosphene.postMessage(msg); return true; } catch (_) { return false; }
}
// Delivered is not handled: an older Mac app ignores unknown messages without an error. Only an
// app that sets window.__phosTopbarCorner opens its own Pro and Support windows; any other keeps
// the Studio's Pro window and the Support link, exactly like Pinokio.
const nativeCorner = () => mac() && !!window.__phosTopbarCorner;
function proClickEvent(where, action = 'open') {
  try {
    const fd = new URLSearchParams({event: 'pro_click', where, action, bar: BAR_TAG});
    fetch('/analytics/ui', {method: 'POST', body: fd, keepalive: true}).catch(() => {});
  } catch (_) {}
}
function isPro() { const d = document.documentElement.dataset; return !!(d.pro || d.proWait); }      // proWait: a member whose offline pass is being renewed

function openPro(btn, source) {
  if (isPro()) {
    proClickEvent('topbar_member');
    if (nativeCorner() && nativePost({type: 'openPro', source: 'topbar_member', door: 'topbar', bar: BAR_TAG})) return;
    if (typeof openYourPro === 'function') return openYourPro({currentTarget: btn, target: btn, preventDefault() {}, stopPropagation() {}});
    return;
  }
  // 5.0.96 (Pro window v5, owner approved 29 Nov 2026): a Free person gets the Studio's Pro window in the Mac app
  // too (its Mac app look: plans that open Whop, this Mac's times), the same window the Studio's other Pro doors
  // already open there. Members still go to the app's own window above (the licence lives in the app).
  if (typeof openProModal === 'function') return openProModal(btn, source, null, 'topbar');
  if (nativeCorner() && nativePost({type: 'openPro', source, door: 'topbar', bar: BAR_TAG})) proClickEvent(source);
}

function supportHref(source) {
  const content = source.replace(/_/g, '-') + '-' + BAR_TAG;          // topbar-support-v1
  return siteLink('/contact/', 'support', content);   // boot.js, loaded before this module
}
function openSupport(ev, source) {
  try {
    const fd = new URLSearchParams({event: 'support_click', where: source, bar: BAR_TAG});
    fetch('/analytics/ui', {method: 'POST', body: fd, keepalive: true}).catch(() => {});
  } catch (_) {}
  const screen = typeof supportScreen === 'function' ? supportScreen() : 'unknown';
  if (nativeCorner() && nativePost({type: 'openSupport', source, kind: 'question', screen, bar: BAR_TAG})) { if (ev) ev.preventDefault(); return; }
  // Pinokio (29 Nov 2026): the Studio's own message form, with "Include diagnostics" ticked above
  // Send, instead of the website's contact page (which can carry no diagnostics). Without the form
  // (an old page), the link itself still opens the contact page (href carries the tag).
  if (typeof openBugModal === 'function') { if (ev) ev.preventDefault(); openBugModal('question', screen); }
}

// ---------------------------------------------------------------- update state, read from the live pills
function verOf(t) { return (String(t || '').match(/\d+\.\d+\.\d+(?:\.\d+)?/) || [])[0] || ''; }
let _lastCur = '';
function currentVersion() {
  const vp = document.getElementById('versionPill');
  const fromPill = vp && !vp.classList.contains('pill-update') && !vp.classList.contains('pill-restart')
    ? verOf((vp.querySelector('.vp-ver') || vp).textContent) : '';
  if (fromPill) _lastCur = fromPill;
  if (!_lastCur) {
    const m = document.querySelector('meta[name="phosphene-build"]');
    _lastCur = verOf(m && m.content);
  }
  return _lastCur;
}

function updState() {
  const vp = document.getElementById('versionPill');
  const up = document.getElementById('appUpdatePill');
  const cur = currentVersion();
  const base = {cur, target: '', pct: '', title: vp ? vp.title : '', click: () => vp && vp.click()};
  if (up && up.isConnected) {
    const st = up.dataset.state || 'available';
    const label = up.textContent || '';
    const nums = label.match(/\d+\.\d+\.\d+/g) || [];
    const kind = st === 'available' ? 'update'
      : st === 'waiting' ? 'restart'
      : (st === 'failed' || st === 'needs_app') ? 'problem'
      : st === 'done' ? 'done' : 'busy';
    return {...base, kind, state: st, target: nums[0] || '', label, title: up.title || label,
            pct: up.style.getPropertyValue('--pct') || '', click: () => up.click()};
  }
  if (!vp) return {...base, kind: 'none'};
  // Busy wins: a pull in progress keeps pill-update on the pill while it adds pill-busy. The shipped
  // pill also uses pill-busy for a dependency repair that FAILED ("Retry update"): that is a retry.
  if (vp.classList.contains('pill-busy')) {
    const failed = vp.textContent.trim() === T('health.retry_update', 'Retry update');
    return {...base, kind: failed ? 'problem' : 'busy', state: failed ? 'repair_failed' : 'busy', label: vp.textContent};
  }
  if (vp.classList.contains('pill-update')) return {...base, kind: 'update', state: 'available', target: verOf(vp.textContent), label: vp.textContent};
  if (vp.classList.contains('pill-restart')) return {...base, kind: 'restart', state: 'restart', label: vp.textContent};
  return {...base, kind: 'none', state: 'none', label: vp.textContent};
}

function updWords(u, short = false) {
  switch (u.kind) {
    case 'update': return short ? T('topbar.update', 'Update') : T('topbar.update_to', 'Update to {v}', {v: u.target || '…'});
    case 'restart':
      if (mac()) return T('topbar.ready', 'Ready');
      return T('topbar.restart', 'Restart');
    case 'busy': return T('topbar.updating', 'Updating') + (u.pct ? ' ' + u.pct : '…');
    case 'problem': return u.state === 'needs_app' ? T('topbar.update_app', 'Update app') : T('topbar.update_failed', 'Update failed');
    case 'done': return T('topbar.updated', 'Updated');
    default: return '';
  }
}
// The full sentence for the tooltip / screen readers: the shipped pill's own title.
function updTitle(u) {
  if (u.kind === 'none') return u.title || ('Phosphene ' + (u.cur ? 'v' + u.cur : ''));
  return u.title || u.label || '';
}

// ---------------------------------------------------------------- controls
function ctlModels(style = 'word') {
  const b = h('button', {type: 'button', class: cls('tb-btn', 'tb-models', 'tb-' + style), onclick: () => { if (typeof openModelsModal === 'function') openModelsModal(); },
    title: T('topbar.models_title', 'Models: what is on this Mac, and what you can add'), 'aria-label': T('topbar.models', 'Models')},
    IC.models + `<span class="tb-word">${esc(T('topbar.models', 'Models'))}</span>`);
  return b;
}
function ctlHealth() { return document.getElementById('healthCluster'); }
function ctlBug(style = 'icon') {
  const b = document.getElementById('bugBtn');
  if (b) b.classList.add('tb-btn', 'tb-' + style);
  return b;
}
function ctlSupport(style, source = 'topbar_support') {
  const a = h('a', {class: cls('tb-btn', 'tb-support', 'tb-' + style), href: supportHref(source), target: '_blank', rel: 'noopener',
    'data-support-source': source, title: T('topbar.support_title', 'Ask a question or report a problem'),
    'aria-label': T('topbar.support', 'Support'), onclick: (ev) => openSupport(ev, source)},
    IC.support + `<span class="tb-word">${esc(T('topbar.support', 'Support'))}</span>`);
  return a;
}
function ctlPro(shape, source = 'topbar') {
  const b = h('button', {type: 'button', class: cls('tb-pro', 'tb-pro-' + shape), 'data-pro-source': source, 'data-pro-door': 'topbar', 'aria-haspopup': 'dialog'});
  b.addEventListener('click', () => openPro(b, source));
  b.innerHTML = `<span class="tb-pro-spin" aria-hidden="true"></span><span class="tb-pro-fill" aria-hidden="true"></span><span class="tb-pro-body"></span>`;
  return b;
}
function renderPro(b) {
  const member = isPro();
  b.classList.toggle('is-member', member);
  const body = b.querySelector('.tb-pro-body');
  const label = member ? T('topbar.pro', 'Pro') : T('topbar.get_pro', 'Get Pro');
  const html = `<span class="tb-word">${esc(label)}</span>` + (member ? '<span class="tb-pro-tick" aria-hidden="true"></span>' : '');
  if (body.innerHTML !== html) body.innerHTML = html;
  b.title = member ? T('topbar.pro_member_title', 'You have Pro. Your licence and what it turns on')
                   : T('topbar.get_pro_title', 'Phosphene Pro: what it adds, and the plans');
  b.setAttribute('aria-label', member ? T('topbar.pro_member_aria', 'Pro: your licence') : T('topbar.get_pro_aria', 'Get Phosphene Pro'));
}
// The theme picker (Mr Bizarro, 28 Dec 2026): the same themes Settings > Appearance has, one click away on every
// screen, and every one is applied the moment it is pressed. The bar clips what hangs out of it, so the pop-over
// lives on the page and is placed under the button.
function ctlTheme() {
  const label = T('topbar.theme', 'Theme');
  const b = h('button', {type: 'button', class: cls('tb-btn', 'tb-icon', 'tb-theme'), title: label, 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': 'false'}, IC.theme);
  b.addEventListener('click', () => (document.getElementById('tbThemePop') ? closeTheme() : openTheme(b)));
  return b;
}
const TB_TONES = [['dark', () => T('topbar.dark', 'Dark')], ['light', () => T('topbar.light', 'Light')], ['system', () => T('topbar.system', 'System')]];
function openTheme(btn) {
  const cards = document.querySelectorAll('#themePickerGroup .phos-theme-card');
  const pop = h('div', {id: 'tbThemePop', class: 'tb-theme-pop', role: 'dialog', 'aria-label': T('topbar.theme', 'Theme')});
  const tones = h('div', {class: 'tb-tones', role: 'group'});
  for (const [id, word] of TB_TONES) tones.appendChild(h('button', {type: 'button', 'data-appearance': id, onclick: () => { setAppearance(id); syncTheme(); }}, esc(word())));
  const grid = h('div', {class: 'tb-themes', role: 'radiogroup', 'aria-label': T('topbar.color_theme', 'Color theme')});
  cards.forEach(c => {              // the cards of Settings, copied with their words in the person's language
    const k = c.cloneNode(true);
    k.addEventListener('click', () => { setTheme(k.dataset.themeId); syncTheme(); });
    grid.appendChild(k);
  });
  // the sixth card: the person's own colors, drawn in them. Settings has the pickers.
  const c = customThemeGet();
  const own = h('button', {type: 'button', class: cls('phos-theme-card', 'tb-theme-own'), 'data-theme-id': 'custom', role: 'radio', onclick: () => { closeTheme(); openThemeSettings(); }},
    `<span class="phos-theme-swatch tb-own-swatch" aria-hidden="true"></span><span class="phos-theme-name">${esc(T('topbar.own_colors', 'Your own colors'))}</span><span class="phos-theme-tag">${esc(T('topbar.own_colors_tag', 'Pick them in Settings'))}</span>`);
  const sw = own.querySelector('.tb-own-swatch');
  for (const k of ['bg', 'panel', 'accent']) sw.style.setProperty('--own-' + k, c[k]);
  grid.appendChild(own);
  pop.append(tones, grid);
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect(), w = pop.offsetWidth, x = Math.round(r.left + r.width / 2 - w / 2);
  pop.style.top = Math.round(r.bottom + 9) + 'px';
  pop.style.left = Math.max(12, Math.min(window.innerWidth - w - 12, x)) + 'px';
  btn.setAttribute('aria-expanded', 'true');
  syncTheme();
  (pop.querySelector('.phos-theme-card.active') || own).focus({preventScroll: true});
  document.addEventListener('pointerdown', themeAway, true);
  document.addEventListener('keydown', themeKey, true);
  window.addEventListener('blur', themeBlur);
  window.addEventListener('resize', closeTheme);
}
function syncTheme() {
  const pop = document.getElementById('tbThemePop');
  if (!pop) return;
  const on = themeGet();
  pop.querySelectorAll('.phos-theme-card').forEach(c => { const me = c.dataset.themeId === on; c.classList.toggle('active', me); c.setAttribute('aria-checked', me ? 'true' : 'false'); });
  const tone = typeof appearanceGet === 'function' ? appearanceGet() : 'dark';
  pop.querySelectorAll('.tb-tones button').forEach(b => { const me = b.dataset.appearance === tone; b.classList.toggle('active', me); b.setAttribute('aria-pressed', me ? 'true' : 'false'); });
}
function closeTheme() {
  const pop = document.getElementById('tbThemePop');
  if (!pop) return;
  pop.remove();
  document.querySelector('.tb-theme')?.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', themeAway, true);
  document.removeEventListener('keydown', themeKey, true);
  window.removeEventListener('blur', themeBlur);
  window.removeEventListener('resize', closeTheme);
}
const themeAway = (e) => { if (!e.target.closest?.('#tbThemePop, .tb-theme')) closeTheme(); };
// a click inside a page's frame (Grade) never reaches this document: the window losing its focus to it does
const themeBlur = () => { if (document.activeElement?.tagName === 'IFRAME') closeTheme(); };
function themeKey(e) {
  const pop = document.getElementById('tbThemePop');
  if (!pop) return;
  if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeTheme(); document.querySelector('.tb-theme')?.focus(); return; }
  if (!/^Arrow/.test(e.key) || !document.activeElement?.matches('#tbThemePop .phos-theme-card')) return;
  const list = [...pop.querySelectorAll('.phos-theme-card:not(.tb-theme-own)')], i = list.indexOf(document.activeElement);
  const next = list[(i + (/Right|Down/.test(e.key) ? 1 : -1) + list.length) % list.length];
  e.preventDefault(); e.stopPropagation(); next.focus(); next.click();
}
async function openThemeSettings() {
  if (typeof openSettingsModal !== 'function') return;
  await openSettingsModal();
  const d = document.getElementById('customThemeDetails');
  if (d) { d.open = true; d.scrollIntoView({block: 'center'}); }
}
function ctlGitHub() {
  return h('a', {class: 'tb-btn tb-icon tb-gh', href: 'https://github.com/mrbizarro/phosphene', target: '_blank', rel: 'noopener',
    title: T('topbar.github', 'Phosphene on GitHub'), 'aria-label': T('topbar.github', 'Phosphene on GitHub')}, IC.github);
}
function ctlX() {
  return h('a', {class: 'tb-btn tb-icon tb-x', href: 'https://x.com/PhospheneAI', target: '_blank', rel: 'noopener',
    title: T('topbar.x', 'Phosphene on X'), 'aria-label': T('topbar.x', 'Phosphene on X')}, IC.x);
}
function ctlAvatar() {
  return h('a', {class: 'tb-avatar', href: 'https://x.com/AIBizarrothe', target: '_blank', rel: 'noopener',
    title: T('topbar.bizarro', 'Mr Bizarro on X (he makes Phosphene)'), 'aria-label': T('topbar.bizarro', 'Mr Bizarro on X (he makes Phosphene)')},
    '<img src="/assets/bizarro-avatar.jpg" alt="">');
}

// Earlier versions, right beside the version (owner, 30 Nov 2026: "it should be right by the version"): opens the
// page that lists the releases of the last 10 days (Settings > Updates > Earlier versions, settings.js).
function ctlEarlier() {
  const label = T('topbar.earlier_versions', 'Earlier versions');
  return h('button', {type: 'button', class: cls('tb-btn', 'tb-icon', 'tb-earlier'), title: label, 'aria-label': label,
    onclick: () => { if (typeof openEarlierVersions === 'function') openEarlierVersions(); }}, IC.earlier);
}

// The version + update control. Up to date it is the quiet version label ("v5.0.87"); while an
// update waits it becomes one pink chip: arrow, the word Update, the new number ("Update 5.0.88").
// The owner picked design 1 with design 5's update chip (26 Nov). Restart, busy and problem states
// use the same chip with their own words and colours.
function ctlVersion() {
  const b = h('button', {type: 'button', class: cls('tb-ver', 'tb-ver-chip')});
  b.addEventListener('click', () => {
    const u = updState();
    // Up to date: the shipped pill's own click (What's new / copy build details).
    u.click();
  });
  return b;
}
function renderVersion(b, u) {
  const v = u.cur ? 'v' + u.cur : '';
  const html = u.kind === 'none' ? `<span class="tb-ver-num">${esc(v)}</span>`
    : `${u.kind === 'restart' ? IC.restart : u.kind === 'update' ? IC.update : ''}<span class="tb-word">${esc(updWords(u, true))}</span>${(u.kind === 'update' || u.kind === 'restart') && u.target ? `<span class="tb-ver-to">${esc(u.target)}</span>` : ''}`;
  if (b.innerHTML !== html) b.innerHTML = html;
  b.dataset.kind = u.kind;
  b.title = updTitle(u);
  b.setAttribute('aria-label', u.kind === 'none' ? (v ? 'Phosphene ' + v : 'Phosphene') : updTitle(u));
  if (u.pct) b.style.setProperty('--pct', u.pct); else b.style.removeProperty('--pct');
}

// ---------------------------------------------------------------- mount + keep in sync
let _els = {ver: [], pro: []};
function mount() {
  const header = document.querySelector('body > header');
  if (!header || header.dataset.tbMounted) return;
  header.dataset.tbMounted = BAR;
  document.documentElement.dataset.topbar = BAR;
  const d = {
    left: [ctlModels('word')],
    // A Mac app older than 5.0.95 (no __phosTopbarCorner) still draws Support and Get Pro in its own
    // window strip and wants licence keys in the app: the bar leaves those two to it (5.0.95 review).
    corner: (mac() && !nativeCorner())
      ? [ctlHealth(), ctlVersion(), ctlEarlier(), ctlBug('icon'), ctlTheme(), '|', ctlGitHub(), ctlX(), ctlAvatar()]
      : [ctlHealth(), ctlVersion(), ctlEarlier(), ctlBug('icon'), ctlTheme(), '|', ctlSupport('word'), ctlPro('pill'), '|', ctlGitHub(), ctlX(), ctlAvatar()],
  };
  const pick = header.querySelector('.engine-pick');
  const box = (cls, list) => {
    const g = h('div', {class: cls});
    for (const n of list || []) {
      if (!n) continue;
      if (n === '|') { g.appendChild(h('span', {class: 'tb-div', 'aria-hidden': 'true'})); continue; }
      g.appendChild(n);
    }
    return g;
  };
  const left = box('tb-left', d.left);
  const corner = box('tb-corner', d.corner);
  corner.setAttribute('role', 'group');
  corner.setAttribute('aria-label', T('topbar.corner', 'Account and links'));
  if (pick) pick.after(left); else header.appendChild(left);
  header.appendChild(corner);
  _els.ver = [...header.querySelectorAll('.tb-ver')];
  _els.pro = [...header.querySelectorAll('.tb-pro')];
  if (nativeCorner()) nativePost({type: 'topbarCorner', owns: true, bar: BAR_TAG});
  sync();
  watch();
}

let _sig = '';
let _raf = 0;
function sync() {
  _raf = 0;
  const u = updState();
  const sig = [u.kind, u.state, u.cur, u.target, u.pct, u.title, isPro(), document.documentElement.lang].join('|');
  if (sig === _sig) return;
  _sig = sig;
  _els.ver.forEach(b => renderVersion(b, u));
  _els.pro.forEach(renderPro);
  document.documentElement.dataset.tbUpdate = u.kind;
  fit();
  placePop();
}
// The shipped failed / needs-app pop-over anchors to #appUpdatePill, which a design hides (a zero
// rectangle, so it falls back to a fixed corner). Put it under the control the design shows.
function placePop() {
  const pop = document.getElementById('appUpdatePop');
  if (!pop) return;
  const anchor = [...document.querySelectorAll('body > header .tb-ver')]
    .find(el => el.getBoundingClientRect().width > 0);
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  pop.style.top = Math.max(44, Math.round(r.bottom + 8)) + 'px';
  pop.style.right = Math.max(12, Math.round(window.innerWidth - r.right)) + 'px';
}
// Narrow windows and long languages: step the bar tighter until nothing is cut off. Each step
// drops words that have an icon beside them (Models, Support), then the wordmark (the sun mark
// stays), then the word "Model" and the new number in the update chip, and last (windows far
// narrower than the Mac app allows) a second row. Pro is never dropped.
function fit() {
  const header = document.querySelector('body > header');
  const root = document.documentElement;
  if (!header) return;
  const clipped = (el) => el && el.scrollWidth > el.clientWidth + 1;
  const over = () => clipped(header);
  for (let level = 0; level <= 4; level++) {
    if (level) root.dataset.tbTight = String(level); else delete root.dataset.tbTight;
    if (!over()) return;
  }
}
// A hidden page (window behind others, minimised, another Space) gets no animation frames, so an
// update pushed then would wait until the window shows. Hidden: sync on a plain timer instead.
const schedule = () => { if (!_raf) _raf = document.hidden ? setTimeout(sync, 0) : requestAnimationFrame(sync); };
function watch() {
  const header = document.querySelector('body > header');
  const opts = {attributes: true, childList: true, subtree: true, characterData: true};
  const vp = document.getElementById('versionPill');
  if (vp) new MutationObserver(schedule).observe(vp, opts);
  let upObs = null;
  const hookUp = () => {
    const up = document.getElementById('appUpdatePill');
    if (upObs) { upObs.disconnect(); upObs = null; }
    if (up) { upObs = new MutationObserver(schedule); upObs.observe(up, opts); }
    schedule();
  };
  // #appUpdatePill is inserted right after #versionPill (a direct child of the header) and removed again.
  new MutationObserver((recs) => {
    if (recs.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n.id === 'appUpdatePill'))) hookUp();
  }).observe(header, {childList: true});
  hookUp();
  new MutationObserver(schedule).observe(document.documentElement, {attributes: true, attributeFilter: ['data-pro', 'lang', 'dir']});
  new MutationObserver((recs) => {
    if (recs.some(r => [...r.addedNodes].some(n => n.id === 'appUpdatePop'))) requestAnimationFrame(placePop);
  }).observe(document.body, {childList: true});
  let fitRaf = 0;
  const fitSoon = () => { if (!fitRaf) fitRaf = requestAnimationFrame(() => { fitRaf = 0; fit(); }); };
  window.addEventListener('resize', fitSoon);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(fitSoon);
    header.querySelectorAll('.brand, .engine-pick, .tb-left, .tb-corner, #healthChip').forEach(n => ro.observe(n));
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitSoon);
}

// Run once from main.js (startup calls live there, docs/ARCHITECTURE.md).
function topbarInit() { mount(); }
Object.assign(globalThis, { topbarInit, topbarTag: BAR_TAG, earlierIcon });
