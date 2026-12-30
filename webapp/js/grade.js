// webapp/js/grade.js: the door to Grade (color grading, part of Phosphene Pro).
//
// Grade itself ships only in the signed Pro pack: its screen is served by the pack at /grade/app/ and opens in the
// page's frame, under the Studio's own top bar and in its theme. This file is all of it the public Studio carries:
// the page, the "Grade" doors on a clip, a shot and a finished film, and the way a finished grade comes back.
// Without Pro there is no Grade page: every "Grade" button opens the window that says what it does (pro_door.js).

const GD = { ask: null, timer: null, loaded: false };
const gdEl = (id) => document.getElementById(id);
const gdRoom = () => { const w = gdEl('gradeFrame') && gdEl('gradeFrame').contentWindow; return w && w.G && w.G.ready ? w.G : null; };

function gdShow(which) { for (const id of ['gradeFrame', 'gradeWait']) { const e = gdEl(id); if (e) e.hidden = id !== which; } }
function gdWait(wait, sec = 4) {
  if (!GD.loaded) { gdShow('gradeWait'); proDoorWait('grade', gdEl('gradeWait'), wait); }     // a room that is open stays on screen
  GD.timer = setTimeout(gradeTabEnter, sec * 1000);
}
// May the page open? Otherwise the window says what Grade is, and the person stays where they are.
function gradeAllowed(quiet) {
  if (proDoorMember()) return true;
  if (!quiet) proDoorOpen('grade');
  return false;
}

async function gradeTabEnter() {
  clearTimeout(GD.timer);
  if (!GD.loaded) { gdShow('gradeWait'); if (!gdEl('gradeWait').dataset.said) proDoorWait('grade', gdEl('gradeWait'), null); }     // "Opening…" first; what a look said stays until the next answer
  const st = await proDoorAsk('grade');
  if (document.body.dataset.workflow !== 'grade') return;
  if (st && st.available) {
    const frame = gdEl('gradeFrame');
    if (!GD.loaded) {                                                                         // the room lets in only the page that asked for its pass
      let ok = false;
      try { ok = (await fetch('/grade/session', { method: 'POST' })).ok; } catch (_) {}
      if (!ok) return gdWait(null);
      if (GD.loaded || document.body.dataset.workflow !== 'grade') return;
    }
    proDoorArrived('grade');
    gdShow('gradeFrame');
    if (!GD.loaded) { GD.loaded = true; frame.onload = () => frame.contentWindow.focus(); frame.src = '/grade/app/'; return; }   // the room takes GD.ask itself
    frame.contentWindow.focus();                                                              // its keys work at once
    const room = gdRoom(), ask = gradeAsk();
    if (room && ask) room.ask(ask.path, ask.from);
    return;
  }
  if (!st) return gdWait(null);                                                               // no answer is not "not Pro"
  if (st.member || proDoorMember()) return gdWait(st.wait);
  workflowSwitch('manual');                                                                   // Pro ended while the page was open
}
function gradeTabLeave() {
  clearTimeout(GD.timer);
  const frame = gdEl('gradeFrame');
  try { const v = frame && frame.contentDocument && frame.contentDocument.getElementById('v'); if (v) v.pause(); } catch (_) {}
}

// ---- the doors: a clip in the player, a shot on the timeline, a finished film ----
// `from` = {board, clip, path}: the graded file can go back into the film it came from.
function gradeOpen(path, from) {
  if (!gradeAllowed()) return;
  if (!path) { phosToast(T('queue.pick_a_clip_first', 'Pick a clip first.'), {}); return; }
  try { _uiEvent('feature_used', { feature: 'grade_open' }); } catch (_) {}
  GD.ask = { path, from: from || null };
  if (typeof closeExpandLightbox === 'function') { try { closeExpandLightbox(); } catch (_) {} }
  if (typeof workflowSwitch === 'function') workflowSwitch('grade');
}
function gradeAsk() { const a = GD.ask; GD.ask = null; return a; }

// ---- what the room calls when a file is finished ----
function gradeExported() { if (typeof poll === 'function') { try { poll(); } catch (_) {} } }
async function gradeShowClip(path) {
  if (typeof workflowSwitch === 'function') workflowSwitch('manual');
  if (typeof poll === 'function') { try { await poll(); } catch (_) {} }
  if (typeof selectOutput === 'function') selectOutput(path, { autoplay: true });
}
function gradeIntoFilm(from, file) {
  if (from && file && file.path && typeof sbeGradeReturn === 'function') sbeGradeReturn(from, file.path, file.mark);
}

Object.assign(globalThis, { gradeAllowed, gradeTabEnter, gradeTabLeave, gradeOpen, gradeAsk, gradeExported, gradeShowClip, gradeIntoFilm });

// After a reload the Studio goes back to the tab it was on before this file has loaded.
if (document.body.dataset.workflow === 'grade') gradeTabEnter();
