// Runs before the page is drawn (a plain script in <head>, no module): a member who left the Studio in Agent mode comes back
// to it, so Manual stays out of sight until agent_door.js decides. Nothing else belongs here.
(function () {
  const r = document.documentElement, q = /[?&]mode=(agent|manual)\b/.exec(location.search);
  let last = null;
  try { last = localStorage.getItem('phos.studioMode'); } catch (_) { /* a private window: Manual it is */ }
  if (!r.dataset.pro || /\bagent\b/.test(r.dataset.proHeld || '') || (q ? q[1] : last) !== 'agent') return;
  r.setAttribute('data-am-boot', '');
  setTimeout(() => r.removeAttribute('data-am-boot'), 15000);
})();
