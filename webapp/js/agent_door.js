// webapp/js/agent_door.js: the door to Phosphene Agent (Agent mode, part of Phosphene Pro).
//
// Agent mode itself ships only in the signed Pro pack. This file is all of it the public Studio carries: the
// Manual · Agent switch in the top bar and the loader. What Agent mode is, a Free person reads in the window all Pro
// studios share (pro_door.js).
// When the Studio answers /agent-mode/state with `available` (the Pro pack's Agent mode is installed and Pro is
// on), the loader adds the pack's style sheets and imports its screens from /agent-mode/ui/, then hands the
// switch to them (globalThis.amSetMode). Without the pack there is nothing to load: every Agent mode route
// answers "part of Phosphene Pro". Every string goes through T() / TA() (i18n.js).

const AMD = {loaded: false, loading: null, want: 0};      // want: the number of the newest press

const amdQ = (s, r = document) => r.querySelector(s);
const amdEsc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
function amdEl(tag, attrs = {}, html = '') {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) e.setAttribute(k === 'class' ? 'class' : k, String(v));
  if (html) e.innerHTML = html;
  return e;
}
function amdBtn(label, opts = {}) {
  const b = amdEl('button', {type: 'button', class: opts.primary ? 'primary am-btn-primary' : 'ghost-btn'}, `<span>${amdEsc(label)}</span>`);
  if (opts.on) b.addEventListener('click', (e) => { e.stopPropagation(); opts.on(e); });
  return b;
}
// "Pro" for Free, "Pro ✓" for a member: the page's own Pro mark (settings.js sets data-pro). Words only.
function amdProTag() {
  if (AMD.loaded) return;                 // the screens keep their own tag once they are here
  const t = amdQ('#modeSwitchPro');
  if (!t) return;
  const member = !!document.documentElement.dataset.pro;
  t.classList.toggle('pro-on', member);
  t.textContent = member ? 'Pro ✓' : 'Pro';
}
// save = false: Agent was asked for and is not here right now (the pass ran out offline, the pack still loads). The page
// shows Manual, and the remembered choice stays, so the next start opens Agent mode again (28 Dec 2026).
function amdManual(save = true) {
  document.body.dataset.mode = 'manual';
  amdOpening(false);
  if (save) { try { localStorage.setItem('phos.studioMode', 'manual'); } catch (_) {} }
  document.querySelectorAll('#modeSwitch [data-mode]').forEach(b => {
    const on = b.dataset.mode === 'manual';
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const root = amdQ('#agentMode');
  if (root) root.hidden = true;
  amdProTag();
}
// The page is opening into Agent mode: agent-door.css keeps Manual out of sight, so it does not flash up first. The pack
// sets and clears the same mark. Never for long: 15 seconds without an answer shows Manual.
function amdOpening(on) {
  document.documentElement.toggleAttribute('data-am-boot', on);
  clearTimeout(AMD.bootTimer);
  if (on) AMD.bootTimer = setTimeout(() => amdOpening(false), 15000);
}
// The Agent button while it opens. The pack's own opening shows the same two marks once its screens are here.
function amdWaiting(on) {
  const b = amdQ('#modeSwitch [data-mode="agent"]');
  if (!b) return;
  if (on) { b.setAttribute('aria-busy', 'true'); b.setAttribute('data-wait', on === 'updating' ? T('proDoor.updating', 'Updating Pro pack…') : T('agentMode.open_now', 'Opening…')); }
  else { b.removeAttribute('aria-busy'); b.removeAttribute('data-wait'); }
}
function amdSay(text) { if (typeof globalThis.phosToast === 'function') globalThis.phosToast(text, {kind: 'danger', duration: 8000}); }

// ------------------------------------------------------------------------------------------- the loader
// The pack answers this page only: the page opens a session once (a cookie no script can read, and a code that goes with every
// request) and again when the Studio has restarted. Other addresses of the Studio never get the code.
async function amdFetch(url, opts = {}) {
  if (!String(url).startsWith('/agent-mode/')) return fetch(url, opts);
  const go = () => fetch(url, {...opts, headers: {...opts.headers, 'X-Phosphene-Page': AMD.page || ''}});
  const had = AMD.page, r = await go();
  if (r.status !== 401) return r;
  if (AMD.page === had) {                 // refused before anything was done, so asking again is safe
    AMD.opening = AMD.opening || fetch('/agent-mode/session', {method: 'POST', cache: 'no-store'})
      .then(a => (a.ok ? a.json() : {})).then(d => { AMD.page = d.page || ''; }).finally(() => { AMD.opening = null; });
    await AMD.opening;
  }
  return AMD.page ? go() : r;
}
globalThis.amdFetch = amdFetch;

async function amdState() {
  const r = await amdFetch('/agent-mode/state', {cache: 'no-store'});
  const st = await r.json();
  return r.status === 507 && st ? {say: String(st.error || '')} : st;      // the disk is full: that sentence is for the person
}
function amdStyle(href) {
  return new Promise((ok) => {
    const l = amdEl('link', {rel: 'stylesheet', href});
    l.onload = () => ok(true);
    l.onerror = () => { l.remove(); ok(false); };
    document.head.appendChild(l);
  });
}
async function amdLoad(st) {
  if (AMD.loaded) return true;
  const ui = st && st.ui;
  if (!ui || !Array.isArray(ui.js) || !Array.isArray(ui.css)) return false;
  const own = (u) => typeof u === 'string' && u.startsWith('/agent-mode/ui/');
  if (![...ui.js, ...ui.css].every(own)) return false;      // only the Studio's own address, never another page
  if (!AMD.loading) {
    AMD.loading = (async () => {
      if (!(await Promise.all(ui.css.map(amdStyle))).every(Boolean)) throw new Error('agent-door:css');
      for (const src of ui.js) await import(src);
      if (typeof globalThis.amSetMode !== 'function') throw new Error('agent-door:js');
      AMD.loaded = true;
      return true;
    })().catch((e) => { console.error('Agent mode could not load', e); AMD.loading = null; return false; });
  }
  return AMD.loading;
}
// Every press and the start come through here, and only the newest counts: Manual pressed while Agent mode still opens
// stays Manual. A press always ends in something seen: Agent mode, the feature window or a sentence (28 Dec 2026).
async function amdSetMode(mode, opts = {}) {
  if (mode === 'agent' && !proDoorShown('agent')) mode = 'manual', opts = {...opts, held: true};      // not out yet: there is only Manual
  const press = ++AMD.want, newest = () => AMD.want === press;
  let later = false;
  if (mode !== 'agent') {
    amdWaiting(false);
    if (AMD.loaded) return globalThis.amSetMode('manual', opts);
    amdManual(!opts.held);
    return;
  }
  if (!opts.quiet || proDoorMember()) amdWaiting(true);
  try {
    let st = null;
    try { st = await amdState(); } catch (_) {}
    if (!newest()) return;
    if (!st || typeof st.available !== 'boolean') {         // no answer is not "not Pro": stay where we are
      if (opts.quiet && proDoorMember()) { later = amdLater(opts, null); return; }
      if (!opts.quiet) amdSay((st && st.say) || T('agentMode.door.no_answer', 'Phosphene did not answer. Try again in a moment. If it stays like this, quit and reopen Phosphene.'));
      return;
    }
    if (st.available) {
      const here = await amdLoad(st);
      if (here) proDoorArrived('agent');
      if (!newest()) { amdOpening(false); return; }         // the pack's file marks the page by itself when it loads
      if (here) return await globalThis.amSetMode('agent', opts);
      if (!opts.quiet) amdSay(T('agentMode.door.not_loaded', 'Agent mode could not open. Quit and reopen Phosphene, then try again.'));
      return;
    }
    if (AMD.loaded) globalThis.amSetMode('manual', {quiet: true, keep: true});
    else amdManual(false);
    if (!opts.quiet) proDoorOpen('agent', {then: () => amdSetMode('agent')});
    else if (st.member || proDoorMember()) later = amdLater(opts, st.wait);
  } finally {
    if (newest()) { if (!later) amdWaiting(false); amdOpening(false); }
  }
}

// A member's start whose Agent mode is not here yet: Manual shows, the Agent button says what it waits for, and Agent mode
// opens by itself as long as the person has not begun to work in Manual.
function amdLater(opts, wait) {
  const press = AMD.want, state = (wait && wait.state) || 'opening';
  if (!['opening', 'getting_ready'].includes(state)) return false;        // a restart or the key: the button says it when it is pressed
  amdWaiting(state === 'getting_ready' ? 'updating' : true);
  setTimeout(() => {
    if (AMD.want !== press) return;
    if (AMD.touched) amdWaiting(false); else amdSetMode('agent', opts);
  }, 5000);
  return true;
}
// The pack's own screens open this window from "What can it do?" ({pro: true}): then its button opens Agent mode.
function amdFeatureWindow(opts = {}) {
  proDoorOpen('agent', opts.pro === true && AMD.loaded ? {open: () => amdSetMode('agent'), label: T('agentMode.sc.open', 'Open Phosphene Agent')} : {then: () => amdSetMode('agent')});
}

// ------------------------------------------------------------------------------------------- start
function amdInit() {
  const sw = amdQ('#modeSwitch');
  if (sw) sw.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => amdSetMode(b.dataset.mode)));
  amdProTag();
  new MutationObserver(amdProTag).observe(document.documentElement, {attributes: true, attributeFilter: ['data-pro']});
  let saved = 'manual';
  try { saved = localStorage.getItem('phos.studioMode') || 'manual'; } catch (_) {}
  const q = new URLSearchParams(location.search).get('mode');
  if (q === 'agent' || q === 'manual') saved = q;
  if (saved === 'agent' && proDoorShown('agent')) amdOpening(true);
  for (const n of ['pointerdown', 'keydown']) document.querySelector('main.layout')?.addEventListener(n, () => { AMD.touched = true; }, {once: true, capture: true});
  amdSetMode(saved, {quiet: true});
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', amdInit);
else amdInit();

Object.assign(globalThis, {amdSetMode, amdFeatureWindow});
