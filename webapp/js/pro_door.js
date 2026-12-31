// webapp/js/pro_door.js: the one window that says what a Pro studio is (Grade, the 3D Director, Phosphene Agent).
//
// Each studio ships only in the signed Pro pack and has its own small door file here (grade.js, cinema_door.js,
// agent_door.js). When a Free person presses one of those doors, all three open THIS window: the same size, a film that
// plays by itself without sound, three lines and one button. It never opens by itself.
//
// proDoorShown(slug)   false while a studio is not out yet (pro_doors.json): then there is no button, no page, no words.
// proDoorMember()      a member, also while an offline pass waits to be renewed. Nobody sells them anything.
// proDoorOpen(slug)    the window; for a member whose Pro parts are on their way, where those are instead.
// proDoorWait(...)     the same few words inside a page of the studio (Grade's).

const pdQ = (s, r = document) => r.querySelector(s);
const pdEsc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pdStill = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };
const pdIcon = (n) => `<svg class="ph" aria-hidden="true"><use href="#ph-${n}"/></svg>`;
const pdBoot = () => (typeof BOOT !== 'undefined' && BOOT && BOOT.pro_doors) || {};

// The words and the film of each door. `need` is the name its Pro part goes by on the Studio's side.
const PRO_DOORS = {
  grade: {
    need: 'grade', film: '/assets/pro/grade/before_after.mp4', still: '/assets/pro/grade/before_after.webp',
    words: () => ({
      name: T('settings.grade', 'Grade'),
      title: T('gradeDoor.title', 'Take the AI look off your clips'),
      lead: T('proDoor.grade.lead', 'One press calms the color, keeps skin natural and adds film grain. Then take it as far as you like.'),
      rows: [
        T('gradeDoor.auto', 'Grades each shot on its own, then matches the shots to each other'),
        T('gradeDoor.tools', 'Wheels, curves, looks, places, film grain and your own LUTs'),
        T('gradeDoor.out', 'Exports 10-bit MP4 or ProRes at full size. The original is never changed'),
      ],
      note: '',
      film: T('proDoor.grade.film', 'A clip before and after Grade'),
    }),
  },
  cinema: {
    need: 'cinema', film: '/assets/pro/cinema/stage.mp4', still: '/assets/pro/cinema/stage.jpg', sound: true, beta: true,
    words: () => ({
      name: T('cinema.name', '3D Director'),
      title: T('proDoor.cinema.title', 'Turn your photos into a film set'),
      lead: T('proDoor.cinema.lead', 'Put your characters in a room, walk the camera around them and keep the shots you like.'),
      rows: [
        T('cinema.f1', 'Your photos become people in 3D'),
        T('proDoor.cinema.room', 'One photo becomes a room, also behind the camera'),
        T('proDoor.cinema.shots', 'Over the shoulder, close-up, reverse: then turn a shot into a clip'),
      ],
      note: T('cinema.beta', 'Beta: new and complex, and it runs on your Mac. If something looks wrong, a button on the stage sends us a report.')
        + ' ' + T('proDoor.cinema.ram', 'Made for Macs with 24 GB of memory or more.')
        + ' ' + T('proDoor.cinema.ltx', 'Turning people into 3D needs the LTX video model.'),
      film: T('proDoor.cinema.film', 'Flat photos become a room you can walk around in'),
    }),
  },
  agent: {
    need: 'agent_mode', film: '/webapp/media/agent-mode/flow.mp4', still: '/webapp/media/agent-mode/flow.jpg',
    words: () => ({
      name: T('agentMode.name', 'Phosphene Agent'),
      title: T('agentMode.sc.h', 'Drive Phosphene with your agent.').replace(/[.\u3002\u06d4]\s*$/, ''),
      lead: T('agentMode.sc.lead', 'Connect your agent and tell it what you want to make. It works the controls while you steer.'),
      rows: [
        T('proDoor.agent.makes', 'Makes pictures, clips, voices and songs from one chat'),
        T('proDoor.agent.with', 'Works with Claude, Codex or a model on this Mac'),
        T('proDoor.agent.charge', 'You stay in charge: stop it or take over at any time'),
      ],
      note: T('proDoor.agent.note', 'Claude, Codex and online services use your own account, and your chat goes to them. A model on this Mac keeps it here.'),
      film: T('agentMode.sc.video', 'Phosphene driven from a chat'),
    }),
  },
};

// ---- who sees what
const proDoorHere = (slug) => !!(pdBoot()[slug] || {}).here;
const proDoorShown = (slug) => !!(pdBoot()[slug] || {}).shown;
// The pack brought the studio after this page was drawn: its buttons come into sight.
function proDoorArrived(slug) {
  const d = pdBoot()[slug], root = document.documentElement, left = (root.dataset.proHeld || '').split(' ').filter(n => n && n !== slug);
  if (d) d.here = d.shown = true;
  if (left.length) root.dataset.proHeld = left.join(' '); else delete root.dataset.proHeld;
}
const proDoorMember = () => { const h = document.documentElement.dataset; return !!(h.pro || h.proWait); };

// ---- the window
function pdDialog(slug, cls, html) {
  const id = 'proDoor', from = document.activeElement;
  pdQ('#' + id)?.pdClose?.();
  const back = document.createElement('div');
  back.className = 'models-modal pd-wrap'; back.id = id; back.dataset.door = slug;
  Object.entries({ role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'proDoorH' }).forEach(([k, v]) => back.setAttribute(k, v));
  back.innerHTML = `<div class="models-card dlg pd-card ${cls}" tabindex="-1">${html}
    <button type="button" class="dlg-x pd-x" aria-label="${TA('cinema.close', 'Close')}">${pdIcon('x')}</button></div>`;
  const close = back.pdClose = () => {
    if (!back.isConnected) return;
    back.remove(); document.removeEventListener('keydown', key, true); window._phModalOpen = false;
    from?.focus?.({ preventScroll: true });
  };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const all = [...back.querySelectorAll('video[controls], button, a[href]')].filter(x => !x.hidden && !x.disabled), at = all.indexOf(document.activeElement);
    e.preventDefault(); all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
  };
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('.pd-x')) close(); });
  document.addEventListener('keydown', key, true);
  document.body.appendChild(back); window._phModalOpen = true;
  pdQ('.pd-card', back).focus({ preventScroll: true });
  return back;
}
function pdHead(d, w) {
  return `<div class="pd-kick"><span>${pdEsc(w.name)}</span><span class="pro-tag">${pdEsc(d.beta ? T('cinema.label', 'Pro Beta') : T('topbar.pro', 'Pro'))}</span></div>`;
}
// A silent film plays by itself, over and over. With "reduce motion" it stands on its picture; the button plays and stops it.
// A film with music stands on its picture with a play button in its middle: one press plays it, with the music.
function pdFilm(back) {
  const v = pdQ('video', back), b = pdQ('.pd-play', back);
  if (PRO_DOORS[back.dataset.door].sound) {
    const box = pdQ('.pd-film', back), at = (on) => { box.classList.toggle('is-on', on); v.controls = on; b.hidden = on; };
    v.addEventListener('loadedmetadata', () => { const n = Math.round(v.duration), el = pdQ('.film-len', back); if (el && n > 0 && isFinite(n)) el.textContent = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); });
    b.setAttribute('aria-label', T('agentMode.sc.play', 'Play the film'));
    b.addEventListener('click', () => { at(true); v.focus({ preventScroll: true }); v.currentTime = 0; v.play().catch(() => at(false)); });
    v.addEventListener('ended', () => { const here = document.activeElement === v; at(false); v.load(); if (here) b.focus({ preventScroll: true }); });
    v.preload = 'metadata'; v.src = v.dataset.src;       // its length, for the label; the picture is the poster, never the film's own frame
    return;
  }
  v.muted = v.loop = true;
  const mark = () => { const on = !v.paused; b.innerHTML = pdIcon(on ? 'pause-fill' : 'play-fill'); b.setAttribute('aria-label', on ? T('proDoor.pause', 'Pause the film') : T('agentMode.sc.play', 'Play the film')); b.classList.toggle('on', on); };
  const start = () => { if (!v.src) v.src = v.dataset.src; v.play().catch(() => {}); };
  b.addEventListener('click', () => { if (v.paused) start(); else v.pause(); });
  ['play', 'pause'].forEach(n => v.addEventListener(n, mark)); mark();
  if (!pdStill()) start();
}
// opts.open: the studio is here (its own "What can it do?"): the button opens it instead of selling it.
function proDoorOpen(slug, opts = {}) {
  const d = PRO_DOORS[slug];
  if (!d) return;
  if (!opts.open && proDoorMember()) return pdWaitWindow(slug, opts.then);
  if (!opts.open && !proDoorShown(slug)) return;
  const w = d.words();
  // Beside Get Pro only, never for somebody who has the studio, and no price here: the pricing page shows those.
  const incl = opts.open ? '' : T('proDoor.included', 'Included in Phosphene Pro, along with faster renders and iPhone Remote. 14-day refund.');
  const back = pdDialog(slug, 'pd-sell', `
    <div class="pd-film"><video data-src="${d.film}" poster="${d.still}" playsinline preload="none" aria-label="${pdEsc(w.film)}"></video>${d.sound
      ? '<button type="button" class="pd-play is-film"><span class="film-play" aria-hidden="true"><svg class="ph"><use href="#ph-play-fill"/></svg></span></button><span class="film-len" aria-hidden="true"></span>' : '<button type="button" class="pd-play"></button>'}</div>
    <div class="pd-body"><div class="pd-say">${pdHead(d, w)}<h2 class="dlg-title" id="proDoorH">${pdEsc(w.title)}</h2><p class="pd-lead">${pdEsc(w.lead)}</p></div>
      <ul class="pd-rows">${w.rows.map(r => `<li>${pdEsc(r)}</li>`).join('')}</ul></div>
    <footer class="dlg-foot pd-foot"><div class="pd-notes">${[w.note, incl].filter(Boolean).map(n => `<p class="pd-note">${pdEsc(n)}</p>`).join('')}</div><div class="dlg-foot-r">${opts.open
      ? `<button type="button" class="primary pd-go">${pdEsc(opts.label || T('proDoor.open', 'Open'))}</button>`
      : `<a class="primary pd-go" href="${pdEsc(proDoorUrl(slug))}" target="_blank" rel="noopener">${pdEsc(T('topbar.get_pro', 'Get Pro'))}</a>`}</div></footer>`);
  pdFilm(back);
  const go = pdQ('.pd-go', back);
  if (opts.open) { go.addEventListener('click', () => { back.pdClose(); opts.open(); }); return; }
  pdCount('pro_door_open', slug);
  const fresh = () => { go.href = proDoorUrl(slug); pdCount('pro_door_cta', slug); };   // the tags as they are at the press
  go.addEventListener('click', (e) => {
    fresh();
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || typeof openExternal !== 'function') return;
    e.preventDefault(); openExternal(go.href);                                             // the person's own browser, in Pinokio's window too
  });
  go.addEventListener('auxclick', (e) => { if (e.button === 1) fresh(); });
}
// phosphene.video/<language>/pricing/ opens on this studio's own card (`from`), with the plans under it. With statistics
// off the link carries nothing at all, so it does not say which door it was either.
function proDoorUrl(slug) {
  const door = 'door-' + slug, u = new URL(sitePricingUrl({ kind: 'buy', campaign: door, content: door, door }));
  if (u.searchParams.has('utm_campaign')) u.searchParams.set('from', door);
  return u.toString();
}
// Which door, and nothing about the person. The Studio adds the Mac's memory class (docs/ANALYTICS.md).
function pdCount(event, slug) {
  try {
    _uiEvent(event, { feature: slug });
    if (event === 'pro_door_cta') _uiEvent('pro_click', { where: 'door_' + slug, action: 'get' });      // every Get Pro press is in this one count too
  } catch (_) { /* counting never gets in the way */ }
}

// ---- a member whose Pro parts are still on their way: where they are, and never a word about buying
// `wait` = {state, reason} from the studio's own door (pro_doors.py) or null while the Studio has not answered.
function pdWaitWords(slug, wait) {
  const name = PRO_DOORS[slug].words().name, state = (wait && wait.state) || 'opening';
  if (state === 'opening' || state === 'ready') return [T('agentMode.open_now', 'Opening…'), ''];
  if (state === 'getting_ready') return [T('proDoor.updating', 'Updating Pro pack…'), T('proDoor.updating_p', '{name} opens when the download is finished. You can keep working.', { name })];
  if (state === 'expired') return [name, T('proDoor.expired', 'Connect to the internet for a moment so Phosphene can renew your Pro pass. Your work is safe.')];
  return [name, typeof proAddonText === 'function' ? proAddonText(state, name, wait.reason) : ''];
}
// Fills `box` (a heading, a sentence, a button for a download that failed). The first look also starts a download that is due.
function proDoorWait(slug, box, wait) {
  const [title, text] = pdWaitWords(slug, wait), state = (wait && wait.state) || '', now = title + '|' + text;
  if (box.dataset.said !== now) {
    box.dataset.said = now;
    box.innerHTML = `<h2 class="dlg-title"${box.id ? '' : ' id="proDoorH"'}>${pdEsc(title)}</h2><p class="pd-lead" role="status">${pdEsc(text)}</p>
      <button type="button" class="ghost-btn pd-again" hidden>${pdEsc(T('settings.try_again', 'Try again'))}</button>`;
    pdQ('.pd-again', box).addEventListener('click', () => { pdQ('.pd-again', box).hidden = true; pdFetchParts(slug); });
  }
  pdQ('.pd-again', box).hidden = state !== 'retry';       // on every look: a second failed download offers it again
  if (state === 'getting_ready' && !box.dataset.asked) { box.dataset.asked = '1'; pdFetchParts(slug); }
}
const pdFetchParts = (slug) => fetch('/pro/addon/get-ready?need=' + PRO_DOORS[slug].need, { method: 'POST', cache: 'no-store' }).catch(() => {});
// The door's own answer, or null: {available, member, wait}
async function proDoorAsk(slug) {
  const get = slug === 'agent' && globalThis.amdFetch ? amdFetch : fetch;      // the Agent answers only a page that opened its session
  try { const r = await get(slug === 'agent' ? '/agent-mode/state' : `/${slug}/state`, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch (_) { return null; }
}
// then(): what opens the studio once it is here. Until then the window looks again every few seconds.
function pdWaitWindow(slug, then) {
  const d = PRO_DOORS[slug], back = pdDialog(slug, 'pd-wait', `<div class="pd-body">${pdHead(d, d.words())}<div class="pd-say"></div></div>`), box = pdQ('.pd-say', back);
  proDoorWait(slug, box, null);
  const look = async () => {
    const st = await proDoorAsk(slug);
    if (!back.isConnected) return;
    if (st && st.available) { back.pdClose(); then?.(); return; }
    if (st && st.member === false && typeof proStatusRefresh === 'function') {       // Pro ended meanwhile: the page learns it, then the door is an ordinary one
      await proStatusRefresh();
      if (!back.isConnected) return;
      if (!proDoorMember()) { back.pdClose(); proDoorOpen(slug); return; }
    }
    if (st) proDoorWait(slug, box, st.wait);
    setTimeout(look, 4000);
  };
  look();
}

Object.assign(globalThis, { proDoorOpen, proDoorShown, proDoorHere, proDoorArrived, proDoorMember, proDoorWait, proDoorAsk, proDoorUrl });
