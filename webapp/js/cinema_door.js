// webapp/js/cinema_door.js: the door to the 3D Cinema Stage (part of Phosphene Pro, in beta).
//
// The stage ships only in the signed Pro pack, its page included. This file is all of it the public Studio carries: a button on
// the Images tab, which opens the window of pro_door.js, and the loader. When the Studio answers /cinema/state with
// `available`, the pack's style, words and script are loaded from /cinema/ui/, and the Images tab is theirs from then on.
// Without the pack the Images tab is the Studio's own, whole and free, and a project that has a stage in it is kept as it is.

const CIN = { settled: false, available: false, asked: null, wait: null, ready: false };
const cinQ = (s, r = document) => r.querySelector(s);
const cinEsc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function cinAdd(tag, attrs) {
  return new Promise((ok, no) => {
    const e = Object.assign(document.createElement(tag), attrs);
    e.onload = () => ok(e);
    e.onerror = () => { e.remove(); no(new Error('cinema-door: ' + (attrs.src || attrs.href))); };
    (tag === 'link' && cinQ('link[href*="/themes.css"]') || { before: x => document.head.appendChild(x) }).before(e);   // a theme has the last word
  });
}

// true when the pack's page has taken over the Images tab
async function cinLoad() {
  if (!proDoorShown('cinema')) return false;      // held back (pro_doors.json): nothing is asked and nothing is shown
  const st = (await proDoorAsk('cinema')) || {};
  CIN.wait = st.wait || null;
  const ui = st.available === true && st.ui, plain = n => typeof n === 'string' && /^[\w%.-]+$/.test(n);
  if (!ui || ![ui.style, ui.words, ui.script].every(plain)) return false;
  const lang = (typeof BOOT !== 'undefined' && BOOT && BOOT.i18n) || {}, at = n => '/cinema/ui/' + n;
  if (lang.lang && lang.lang !== 'en' && lang.strings) {
    const w = await fetch(at(ui.words.replace('%s', encodeURIComponent(lang.lang))));
    if (w.ok) Object.assign(lang.strings, await w.json());
  }
  const tab = cinQ('#imageStudio2'), own = tab && [...tab.childNodes], look = await cinAdd('link', { rel: 'stylesheet', href: at(ui.style) });
  await cinAdd('script', { type: 'module', src: at(ui.script) }).catch(e => console.error(e));
  if (globalThis.PhosCinemaPage === true) return true;
  look.remove(); if (own) tab.replaceChildren(...own);                      // it did not start: the Studio's own page is back, whole
  return false;
}

// Resolves once it is known whose Images tab this is. It never fails: without an answer it is the Studio's own.
function cinReady() {
  CIN.asked ||= cinLoad().catch((e) => { console.error('The 3D Cinema Stage could not load', e); return false; })
    .then((on) => {
      CIN.available = on; CIN.settled = true; document.documentElement.dataset.cin = on ? 'stage' : 'own';
      if (on) proDoorArrived('cinema'); else if (proDoorShown('cinema') && proDoorMember()) cinLook(5000);
      cinButton(); return on;
    });
  return CIN.asked;
}

// A member's stage that is not here yet: look again until it is. The page is not changed under the person's hands: the
// button says it is ready, and pressing it opens the tab anew.
async function cinLook(ms) {
  const st = await proDoorAsk('cinema');
  if (st) { CIN.ready = st.available === true; CIN.wait = st.wait || null; }
  cinButton();
  if (!CIN.ready) setTimeout(cinLook, ms, Math.min(ms * 1.3, 60000));      // often at first, once a minute in the end
}

// ---- the button on the Images tab: what the stage is, or where a member's stage has got to
function cinButton() {
  const next = cinQ('#is2NewProjectBtn'), member = proDoorMember();
  let b = cinQ('#is2CinemaBtn');
  if (CIN.available || !next || !proDoorShown('cinema')) { if (b) b.remove(); return; }
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.id = 'is2CinemaBtn'; b.className = 'is2-proj-act cin-btn'; b.dataset.proStudio = 'cinema';
    b.setAttribute('aria-haspopup', 'dialog');
    b.addEventListener('click', () => { if (CIN.ready) location.reload(); else proDoorOpen('cinema', { then: () => location.reload() }); });
    next.before(b);
  }
  const state = CIN.wait && CIN.wait.state, coming = !state || state === 'opening' ? T('agentMode.open_now', 'Opening…') : state === 'getting_ready' ? T('proDoor.updating', 'Updating Pro pack…') : '';
  const said = CIN.ready ? T('proDoor.open', 'Open') : member ? coming : T('cinema.label', 'Pro Beta');
  const html = `<svg class="ph" aria-hidden="true"><use href="#ph-cube"/></svg><span>${cinEsc(T('proDoor.cinema.button', '3D Stage'))}</span>${said ? `<span class="cin-tag">${cinEsc(said)}</span>` : ''}`;
  if (b.innerHTML !== html) b.innerHTML = html;
}

globalThis.PhosCinema = { ready: cinReady, get settled() { return CIN.settled; }, get available() { return CIN.available; } };
cinReady();
