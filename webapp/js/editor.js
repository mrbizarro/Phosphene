// webapp/js/editor.js — extracted verbatim from the panel page's inline
// script block (slice 3 of docs/ARCHITECTURE.md). ES module: top-level
// declarations are module-private; the publish block at the bottom is
// the module's public surface.
// ===========================================================================
// THE TIMELINE — the client half of /storyboard/edit
// ===========================================================================
//
// The shot list is INTENT: what the film should contain, one card per thing to
// render. This is ARRANGEMENT: what plays, from which second of which file, at
// which second of the film. Two documents on disk for the reason
// storyboard_editor.py gives — the moment one shot is used twice, or one is
// split in half, they are different shapes forever.
//
// THREE MEASURED FACTS SHAPE EVERY DECISION BELOW.
//
//  1. A source clip is a single GOP: 235 ms median to seek in Chrome, 1266 ms
//     p90. The all-intra proxy seeks in 3.5 ms. So the preview NEVER points at
//     clip.path when clip.proxy exists, and the one place it may (no proxy yet)
//     says so on the badge instead of pretending.
//
//  2. The program monitor has TWO <video> elements, one on screen and one
//     loading the next clip off screen (sbeStageVideo). An older measurement
//     found "no benefit" in a second element, but it timed the seek, not the
//     picture: with one element, every cut handed the visible <video> a new
//     file, and the app's web view (WebKit) paints black until that file has
//     decoded its first frame. Measured 2 Nov 2026 on the 17-clip SUNDAY MASS
//     film, by capturing the monitor in the app's own web view: all 16 cuts
//     went black (88 black frames, 60-260 ms each); with the two elements,
//     0 of 16. The visible element is never given a new file.
//
//  3. Safari's seeking is accurate to 3-6 frames, and a cut the spare had no
//     time to prepare (shots shorter than about a quarter of a second, or a
//     scrub) holds the outgoing frame until the incoming one is ready instead
//     of going black. That is stated once, quietly, under the transport, and
//     never papered over: the render is exact, the preview is an
//     approximation of it.
//
// Two traps this feature already paid for, both load-bearing: `muted` is set
// BEFORE the first play() or Chrome silently refuses autoplay, and elements are
// hidden with opacity, never display:none, or WebKit will not load them.

// ---- HOW TALL THE TIMELINE IS, AND WHERE THE HEIGHT GOES ----------------
// Declared HERE rather than with the other SBE_* constants below, because
// SBE's own initialiser reads the stored preference through them and a `const`
// three hundred lines further down is a temporal dead zone, not a value.
//
// The timeline box is a ruler, four lanes, a scrollbar gutter and two borders.
// Only the lanes grow.
const SBE_TL_CHROME = 32;        // 18 ruler + 12 scrollbar gutter + 2 border
// THE LANES, in the order they are on screen. `base` is the floor each one has
// always had, `cap` is the point past which more height stops buying anything,
// and `share` is what fraction of every dragged pixel it takes.
//
// DISTRIBUTED BY SHARE, NOT PROPORTIONAL TO WHAT IS THERE. Proportional
// scaling would hand the picture track 41% of the drag (78 of the 188px of
// lane) and the sound strip 14% — the exact opposite of the reason the handle
// was asked for. 70% of every pixel goes to the two SOUND lanes instead, so
// 100px of drag turns a 26px strip into ~68px: the level line's usable band
// more than triples and a keyframe becomes a target rather than a rumour. The
// ruler takes none of it — a ruler is not more legible for being taller.
//
// REBALANCED 2026-08-20, after the owner used it: "the squares for the video
// design, like the video in the timeline, are expanded too much; they are too
// big. They don't need to be this big." A picture block is a LABEL WITH A
// THUMBNAIL HINT — a name, a timecode, and enough of the frame behind them to
// tell two shots apart. It is not a poster: the frame it stands for is already
// on the program monitor, full size, two inches above. So the picture lane's
// base drops 78 -> 64 (a 52px block: name row, meta row, and a band of picture)
// and its ceiling 240 -> 120, which is the tallest a block can be and still
// read as a block. Both ends were checked on screen.
//
// The height it gave up went to the sound, and so does the drag: the picture's
// share falls 0.22 -> 0.14 and the two sound lanes rise to 0.78 of every
// dragged pixel. The bases rise too — 26 -> 44 on the clip strip and 54 -> 72
// on the soundtrack — because the level line has to be legible AT REST, not
// only after somebody has discovered the handle and pulled it.
const SBE_LANES = [
  { key: 'ov',    base: 32, cap:  56, share: 0.04 },   // overlay: a card is placed, not performed
  { key: 'cap', base: 32, cap: 48, share: 0.04 },
  { key: 'track', base: 64, cap: 120, share: 0.14 },   // the picture: a labelled block, not a poster
  // THE SOUND LANES CARRY A SECOND HEIGHT — `small`. The owner cuts with clip
  // sound on two lanes and four audio tracks, and every one of them is paid
  // for out of the PICTURE: "the sound expands lower. The picture is so tiny…
  // I cannot see anything in the image, and I can also not push it down."
  // `small` is what a sound lane is worth when nobody is working on sound: a
  // strip tall enough to show WHERE the sound sits and what colour it is, and
  // deliberately too short to edit in — which is the point, because the moment
  // you touch one they come back. `audio: true` is what makes a lane part of
  // that area; A3, A4, … are drawn at `alane`'s height, so they follow it.
  { key: 'alane', base: 44, cap: 190, share: 0.44, audio: true, small: 18 },
  // The soundtrack. Its base rose 72 -> 108 when the bed stopped being a
  // rectangle you can only slide: it now carries a waveform, a level line,
  // draggable points and two corner fade handles, exactly like the strip lane
  // above it — and that lane's base rose 26 -> 44 for the same reason, which
  // is that a control has to be legible AT REST and not only after somebody
  // has discovered it. The HEAD grew with it (the level and the duck now live
  // there), and head and lane read the same variable on purpose.
  { key: 'wave',  base: 108, cap: 240, share: 0.34, audio: true, small: 20 },
];
// Both ends are the SUM of the parts, never a hand-picked round number — the
// floor is every lane at its base (which is what the box needs to draw itself
// without clipping) and the ceiling is every lane at its cap (past which the
// drag would be buying dead band). `test_the_height_floor_is_the_sum_of_its
// _lanes` asserts exactly that, because the 190 this replaced was itemised in
// a comment and the overlay lane was added without moving it: the box has
// been 30px short of its own contents, with `overflow-y: hidden` over the
// difference, since that lane shipped.
// ...and both ends MOVE WITH THE SOUND AREA. A constant floor is exactly what
// stopped the owner compacting his timeline — "I can also not push it down if
// I want to compact it" — because 280 was the sum of the lanes at their FULL
// height and the handle could never ask for less than every lane's base. With
// the sound lanes small the box's own contents are 114px shorter, so that is
// how much further down the handle goes, and sbeFitMonitors hands every one of
// those pixels (plus the second clip lane's and every track's) to the monitors.
function sbeLaneBase(L, small) { return (small && L.audio) ? L.small : L.base; }
function sbeLaneCap(L, small) { return (small && L.audio) ? L.small : L.cap; }
// `small` defaults to WHAT IS ON SCREEN, so every caller that does not pass it
// keeps meaning "the floor of the timeline as it is drawn right now".
function sbeTlFloor(small) {
  const s = (small === undefined) ? sbeAudioSmall() : !!small;
  let n = SBE_TL_CHROME;
  for (const L of SBE_LANES) n += sbeLaneBase(L, s);
  return n;
}
function sbeTlRoof(small) {
  const s = (small === undefined) ? sbeAudioSmall() : !!small;
  let n = SBE_TL_CHROME;
  for (const L of SBE_LANES) n += sbeLaneCap(L, s);
  return n;
}
// The two ends with the sound at full height: the CSS fallback, the timeline's
// remembered preference and the layout gate all stand on these.
globalThis.SBE_TL_MIN_H = sbeTlFloor(false);
globalThis.SBE_TL_MAX_H = sbeTlRoof(false);
// How far one arrow key moves the edge, and one arrow key with Shift.
const SBE_TL_STEP = 12;
const SBE_TL_STEP_BIG = 40;

// ---- THE CORNER HANDLES' FOOTPRINT, as the SVG has to know it -----------
// These MIRROR `--sbe-grip-w`, `--sbe-grip-skirt` and `--sbe-fade-hit` in the
// stylesheet, and they are here because the level line is drawn, not styled:
// its target is a path this file emits, so the only way to keep that path off
// the fade handles' pixels is to know in JS where those pixels are.
//
// A MIRROR IS A THING THAT DRIFTS, so the browser is what catches it, not a
// grep: `scripts/measure_editor_layout.py` measures the three rectangles in a
// laid-out page and fails if any two of them intersect. If somebody changes
// the CSS and forgets these, the gate goes red with both numbers in it.
const SBE_AGRIP_W = 7;      // a strip's grip is thinner than a block's
const SBE_GRIP_SKIRT = 3;   // ...and can be hit this far past what it draws
const SBE_FADE_HIT = 22;    // the fade handle's square target
// The first x on a strip that no corner handle stands on, and the last.
// THE +1 IS THE SVG'S OWN ROUNDING. The strip's <svg> carries an integer
// `width` attribute over a viewBox of the same integer, but the element is
// laid out at the strip's REAL fractional width — so one user unit is
// px/round(px) CSS pixels and the clip lands up to half a pixel off. Measured
// without it: the target's left edge came back at 471.84 against a handle
// ending at 472.00, which is a 0.16px overlap and a red gate. A pixel of
// margin costs nothing and is not a number anybody has to maintain.
const SBE_LVL_CLEAR = SBE_AGRIP_W + SBE_GRIP_SKIRT + SBE_FADE_HIT + 1;
// Below this there is no line left to aim at, so none is offered.
const SBE_LVL_MIN_SPAN = 12;

// ---- THE LEVEL LINE'S GEOMETRY, in ONE place ----------------------------
// "I still don't understand how to add keyframes, to be honest." — said after
// using it, which makes it a discoverability defect and not a user one. The
// gesture was double-click-to-add, drag-to-set, shift-click-to-remove: three
// things knowable only by being told.
//
// Everything that reads or writes a level now goes through this pair, because
// three gestures were each carrying their own copy of the arithmetic and two
// of them had already drifted onto a hard-coded 20px band. `sbeStripY` and
// `sbeStripGain` are exact inverses at every strip height — there is a test
// that round-trips them at five of them.
// HEADROOM, AND IT IS THE WHOLE OF WHY THE LINE IS DRAGGABLE. "You are able to
// drag the sound thingy, but it's not super user-friendly. Maybe you should put
// the orange line a little lower so it feels more draggable." At 1px, unity was
// drawn ON the strip's own top edge: the target is a 14px stroke centred on the
// line, so six of its seven upper pixels fell outside the strip and were
// clipped away by the SVG viewport, leaving a one-sided sliver to aim at that
// also competed with the lane's border.
//
// EIGHT IS DERIVED, NOT PICKED: half of `.sbe-lvl-hit`'s 14px stroke, plus one,
// so the entire target lies inside the strip at every height the share table
// can produce — 37px at the floor included. Unity still means "the top of the
// scale", which was built deliberately and is not what he asked to change; it
// simply no longer means "the top pixel of the box".
globalThis.SBE_LVL_PAD = 8;      // the line never touches the strip's own edge
// How near the pointer has to be for the LINE to answer rather than the strip
// under it. Twelve pixels is the same order as the dot's own target, and it is
// what makes "click the line" a gesture instead of a bullseye.
const SBE_LVL_GRAB = 12;
function sbeStripY(gain, H) {
  const h = Math.max(2 * SBE_LVL_PAD + 1, sbeNum(H));
  return (1 - Math.max(0, Math.min(1, sbeNum(gain)))) * (h - 2 * SBE_LVL_PAD)
         + SBE_LVL_PAD;
}
function sbeStripGain(y, top, H) {
  const h = Math.max(2 * SBE_LVL_PAD + 1, sbeNum(H));
  return Math.max(0, Math.min(1,
    1 - (sbeNum(y) - sbeNum(top) - SBE_LVL_PAD) / (h - 2 * SBE_LVL_PAD)));
}

window.SBE = {
  open: false, id: '', title: '',
  edit: null, clips: [], audio: null, beats: null,
  peaks: null, peaksFor: '', unplaced: [], pool: [], relink: [], offline: [], prepare: {},
  onMissing: null,
  proxyUrl: '', revision: 0, dirty: false, saving: false, conflict: 0,
  // The program monitor's two <video> elements: which one is on screen, and
  // the number of the newest request to change it (see sbeStageVideo).
  vidLive: 'sbeVideo', vidGen: 0,
  // THE SAVE'S OWN BOOKKEEPING. `savePending` is the save that arrived while
  // another was in flight and used to be thrown away; `dirtyAt` is when the
  // oldest unwritten change was made, which is what lets the tick notice that
  // nothing has reached the disk for too long; `saveFailed` is the reason the
  // alarm is up, and it is a string precisely so it can be shown.
  savePending: false, dirtyAt: 0, saveFailed: '',
  // The promise of the save in flight, follow-up included: what a second
  // caller is handed instead of the old `'busy'` (see sbeSave).
  saveFlight: null,
  // The quiet lane's own two facts, and the drafts this film has.
  backingUp: false, backedUpAt: 0,
  drafts: [], activeDraft: '', backup: null,
  // Which row the name field is currently editing, '' when it is making a new
  // draft. One field with two verbs and no mode is a field that picks the
  // wrong one every time Enter is pressed.
  renaming: '',
  sel: '', playhead: 0, playing: false, curId: '', pps: 42,
  // THE REST OF THE SELECTION. `sel` is the primary — the one clip the
  // inspector, the preview and the strip player mean — and `selSet` is every
  // clip the verbs act on, always including `sel`. See sbeSelNormalise.
  selSet: [],
  undo: [], redo: [], errors: {}, sentOrder: [], loadGen: 0, musicFor: '',
  // THE ONE NOTICE SURFACE. `noticeLead` is the chip the user clicked open,
  // `backupHidden` is "Later" on the recovery offer (this session, this
  // offer), `errsOpen` is the validation list unfolded past its first line.
  noticeLead: '', backupHidden: false, errsOpen: false,
  // THE OVERLAY LANE — a second video track, above the picture. Its own list
  // for the same reason the server keeps one: the picture lane may not
  // overlap itself, and an overlay's whole job is to sit ON a picture.
  overlays: [], ovSel: '', ovDrag: null,
  // The last card whose black backdrop was keyed on the way in: which overlay
  // it became, and the untouched file it came from. This is what "Keep
  // original" undoes, and it is null whenever that receipt is not on screen.
  keyed: null,
  // One waveform per SOURCE, not per clip: the same take used twice draws the
  // same picture and each strip slices its own window out of it.
  clipPeaks: null, kfDrag: null,
  // THIS TAB'S IDENTITY, for the life of the tab. Whoever loaded last owns
  // the snapshot lane; a tab that finds another editor is TOLD, and goes on
  // read-only rather than writing its stale state over the live one every
  // debounce. See docs/EDITOR_SAVE_MODEL.md §5.
  session: 'ss' + Math.random().toString(16).slice(2, 10) +
           (Date.now() % 1048576).toString(16),
  // WHO ELSE IS EDITING, and when this tab was last actually protected.
  // There is deliberately no flag here that can stop the writer: the one that
  // used to exist (`superseded`) was set by a passive page load in another
  // browser and switched this tab's safety net off for seven hours.
  otherEditor: '', protectedAt: 0,
  timer: null, saveTimer: null, raf: 0, drag: null, awaitingClip: 0, fixHandled: {}, fixBusy: false,
  // The soundtrack's own drag. Separate from `drag` because the two lanes are
  // separate objects and a pointer is only ever on one of them.
  musicDrag: null, audioDrag: null,
  music: '', musicEl: null, musicOk: true, rendering: false, renderJob: '',
  renderPollTimer: null, muteToasted: false,
  // `dropAt` is where the insertion line is painted while something is being
  // dragged onto the track — null when nothing is. `lastTs` is the wall clock
  // the transport falls back on for the clips that carry no <video> to read a
  // currentTime off (a still, a slug, a hole).
  dropAt: null, lastTs: 0,
  // THE SOURCE MONITOR. `source` is the pool row on the left screen (null
  // when nothing has been clicked yet) and `srcIndex` is where it sat in the
  // painted pool, which is what "Add to timeline" hands back to edPoolAdd so
  // the two doors take exactly the same path. Never both monitors at once:
  // sbeSrcPlay stops the program and sbePlay stops the source.
  source: null, srcIndex: -1, srcPlaying: false,
  // Sound is ON. It survives a reload because a muted editor is indistinguishable
  // from a broken one, and that is the bug this default is paying off.
  muted: (localStorage.getItem('sbeMuted') === '1'),
  // HOW TALL THE TIMELINE IS, and who decides. `tlH` is the user's preference
  // — restored from this browser, never from the document — `tlNow` is what
  // the layout could actually give it once the window had its say, and
  // `tlMax` is what the window has left before the monitors stop being
  // monitors. The handle drags `tlH`; sbeFitMonitors writes the other two.
  // `laneAt` is the height the two SOUND lanes were last DRAWN at, which is
  // not always the height they are currently given — see the end of
  // sbeFitMonitors for the one pass where those two disagree.
  tlH: sbeTlPrefRead(), tlNow: 0, tlMax: 0, tlDrag: null, laneAt: -1,
  // THE GHOST POINT. Where a click on the level line would put one — null
  // whenever the pointer is not near a line it could edit. It is the whole of
  // "hover teaches": the control answers before it is used.
  kfGhost: null,
  // THE AUDIO TRACKS (A3, A4, …). `tracks` is `edit.audio_tracks` as the
  // timeline holds it; `tsSet` the selected strips (the primary is
  // `sel === '@ts:<id>'`); `tsDrag` a gesture on a track lane; `tsDrop` where
  // a pool drag would land on one. `selLane` is the clip whose SOUND strip on
  // A1 was clicked, which is what lets Duplicate copy the sound rather than
  // the shot. `tgSliding` holds the heads still while a level slider moves.
  tracks: [], tsSet: [], tsDrag: null, tsDrop: null, selLane: '',
  tgBefore: null, tgSliding: false, tsGainBefore: null,
  // THE SPLIT AND THE PANELS, this browser's own: `mode` is 'picture' or
  // 'sound' (see sbeSoundModeSet), `inspect` whether the rail is open, `srcOn`
  // whether the Source monitor is on screen (ON unless this browser hid it —
  // round 2: "the preview clip … is actually necessary").
  mode: sbeModeRead(), inspect: sbeInspectRead(), srcOn: sbeSrcRead(),
  aTimer: null, aAnim: null,
};

const SBE_MIN_CLIP = 0.2;        // shorter than this is not a shot, it is a blink
const SBE_UNDO_MAX = 80;
const SBE_SNAP_PX = 9;           // how near the pointer must be to catch a beat
const SBE_GUESS_CONFIDENCE = 0.4; // below this the grid is drawn as a guess
// The same clamp `storyboard_editor.BRIGHTNESS_LIMIT` enforces on the way in.
// Half of ffmpeg's additive range is already past "unusable" in both
// directions, and a slider that can ask for a value the server will refuse is
// a slider that produces a red error box instead of a picture.
const SBE_BRIGHT_MAX = 0.5;
// How long a still holds when it lands. Long enough to read a title card,
// short enough that nobody has to trim it DOWN before the film is watchable —
// and it is the trim handles' job from there.
const SBE_STILL_SECONDS = 3.0;
// ---- the two sliders, and the two monitors ------------------------------
// sbePaint pads the inner by this much past the last frame, so "the whole
// film fits" means (viewport - SBE_TL_PAD) / span, not viewport / span.
const SBE_TL_PAD = 24;
// THE TIMELINE DOES NOT END WHERE THE CLIPS END. "The film's length and the
// audio's placement are independent facts and the UI must treat them that
// way" — so the scroller runs past the last frame by this much, and the music
// can be dragged out there instead of stopping dead against the final cut.
// Proportional with both ends pinned: 3 s is enough room to grab an edge on a
// short cut, 15 s stops a ten-minute film from opening on two minutes of
// nothing.
const SBE_SLACK_MIN = 3;
const SBE_SLACK_MAX = 15;
const SBE_SLACK_RATIO = 0.15;
// An EMPTY timeline is still a timeline: a ruler you can read and a lane the
// music can be dropped into. Without a floor the span is one second, the
// ruler is a single tick, and the first thing the Editor shows a new film is
// a box that looks broken.
const SBE_SPAN_MIN = 10;
// The shortest the soundtrack can be trimmed to. Same reason SBE_MIN_CLIP
// exists: a zero-length window is one ffmpeg refuses and one no pointer can
// grab back.
const SBE_MIN_MUSIC = 0.5;
// HALF A FRAME AT 24 fps, and the same number the server's TOUCH_TOLERANCE
// uses to decide whether two clips touch. Below it a sound is in sync: every
// window on the timeline is rounded to a microsecond, so an exact-zero test
// would flag a strip that is one float away from where it started.
const SBE_SYNC_TOL = 1 / 48;
// The timeline's floor, its ceiling and the lanes between them are declared
// with SBE itself, up where its initialiser can read them.
const SBE_PPS_MAX = 200;         // the old zoom ladder's top step
const SBE_PPS_FLOOR = 0.5;       // below this a cut is thinner than a pixel
const SBE_ZOOM_TICKS = 1000;     // the range input's resolution
// The gap between the monitors, and the smallest picture worth calling one.
const SBE_MON_GAP = 12;
const SBE_MON_MIN_H = 120;
// Source height / program height. 2/3 is the 40/60 split by width that was
// asked for; sbeMonitorFit widens it toward 1 (equal monitors) when the
// window is too short to fill the row at 40/60, because a symmetric black
// gutter either side of the pair is the thing this whole pass is removing.
const SBE_MON_RATIO = 2 / 3;
const SBE_MON_RATIO_MAX = 1;
// The inspector rail beside the monitors. Narrower than this it is a slot,
// wider than this it is a second sidebar — and either way it is the width the
// monitors could not use, not a width of its own choosing.
const SBE_RAIL_MIN = 200;
const SBE_RAIL_MAX = 380;

function sbeEl(id) { return document.getElementById(id); }
function sbeNum(v, d) { const n = Number(v); return (n === n && isFinite(n)) ? n : (d || 0); }
function sbeRound(v) { return Math.round(sbeNum(v) * 1e6) / 1e6; }
function sbeFps() { return (typeof FPS === 'number' && FPS > 0) ? FPS : 24; }

// ---------------------------------------------------------------------------
// THE MODEL. Everything in this section is pure: arrays in, arrays out, no DOM,
// no fetch. That is what makes the drag maths, the snap, the ripple and the
// save payload testable in node rather than by eye — see
// test_storyboard_editor_ui.py, which runs these exact functions.
// ---------------------------------------------------------------------------
// SPEED, ON THE CLIP. The mirror of `clip_speed()`: video only, clamped to
// the same range, 1x when absent. Every length on the film goes through
// `sbeLen`, so the one division below is the whole of what retiming does to
// the layout — a 2x clip owns half the slot its window used to.
const SBE_SPEED_MIN = 0.25;
const SBE_SPEED_MAX = 4.0;
function sbeSpeed(c) {
  if (!c || sbeKind(c) !== 'video') return 1;
  const s = sbeNum(c.speed, 1);
  if (!(s > 0)) return 1;
  return sbeRound(Math.max(SBE_SPEED_MIN, Math.min(SBE_SPEED_MAX, s)));
}
function sbeLen(c) {
  return Math.max(SBE_MIN_CLIP, (sbeNum(c.end) - sbeNum(c.start)) / sbeSpeed(c));
}

// Each clip owns the gap that PRECEDES it. That single choice is what makes
// every operation below a one-liner: a move is "change which gap you own", a
// ripple delete is "take your gap with you", and the film position of every
// clip is a running total that cannot drift from its own source window.
// A LEAD GAP LIVES ON THE FRAME GRID. Under one frame is NO gap.
//
// The owner's report was "a black frame that flashes for a microsecond... I
// tried to drag them close and whatever" — and the second half is the defect.
// The holes were 0.503, 0.380 and 0.096 of a frame: too small to see at any
// zoom, too small for any pixel to address, and the stage paints black
// wherever no clip is playing. Rounding to the NEAREST frame would have turned
// the 0.503 into a whole frame of black, which is the same bug one frame
// louder; anything under a frame is float noise from a drag and a JSON round
// trip, and zero is its only honest reading. See the block above `film_fps` in
// storyboard_editor.py for why the grid is enforced on gaps and not on
// absolute film positions.
function sbeGridGap(gap) {
  const f = 1 / sbeFps();
  const g = Math.max(0, sbeNum(gap));
  // A LARGER GAP IS LEFT EXACTLY AS AUTHORED. Snapping a 43.2-frame slug to
  // 43 frames would rewrite a number the user chose to buy a property nothing
  // reads: the cuts either side of a gap are already exact once the gap is a
  // fixed quantity. See `quantise_gap` in storyboard_editor.py.
  return (g < f - 1e-9) ? 0 : sbeRound(g);
}

function sbeAdoptGaps(clips) {
  let cursor = 0;
  // A HEAL CARRIES THE SOUND; A GESTURE DOES NOT. Closing a sub-frame hole is
  // not the user sliding a picture, so an unlinked strip travels with it by
  // the same delta and the J-cut's offset is exactly what it was. Dragging is
  // the opposite by design — the picture moves and the strip stays, which is
  // how a J-cut is made in the first place — so `sbeLayout` never does this.
  for (const c of clips) {
    const raw = Math.max(0, sbeNum(c.film_start) - cursor);
    const gap = sbeGridGap(raw);
    const shift = raw - gap;
    if (shift > 1e-9 && c.audio && c.audio.film_start !== undefined
        && c.audio.film_start !== null) {
      c.audio = Object.assign({}, c.audio,
                              { film_start: sbeRound(sbeNum(c.audio.film_start) - shift) });
    }
    c._gap = gap;
    if (c.locked) c._pin = sbeNum(c.film_start);
    cursor = sbeNum(c.film_end) || (sbeNum(c.film_start) + sbeLen(c));
  }
  return clips;
}

// Re-derive film_start / film_end from the lead gaps. film_end is NEVER an
// independent number — nothing plays at anything but 1x, and the server refuses
// an edit whose slot and window disagree by more than a millisecond.
function sbeLayout(clips) {
  const locks = [];
  for (const c of clips) {
    if (c.locked) {
      const s = (c._pin === undefined || c._pin === null) ? sbeNum(c.film_start) : sbeNum(c._pin);
      locks.push([s, s + sbeLen(c)]);
    }
  }
  locks.sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  for (const c of clips) {
    const len = sbeLen(c);
    if (c.locked) {
      const s = (c._pin === undefined || c._pin === null) ? sbeNum(c.film_start) : sbeNum(c._pin);
      c._pin = s;
      c.film_start = sbeRound(s);
      c.film_end = sbeRound(s + len);
      cursor = Math.max(cursor, c.film_end);
      continue;
    }
    // ON THE GRID AT THE LAST POSSIBLE MOMENT. Adopting quantises what came
    // off disk; this quantises what a DRAG just produced, so a gesture cannot
    // reopen the hole a load closed. Both call the same function, so there is
    // one definition of "a gap" and not two that agree today.
    let s = cursor + sbeGridGap(c._gap);
    // A locked clip is an anchor, so a free one flows AROUND it rather than
    // through it. Bounded restart: every push moves s strictly forward.
    for (let pass = 0; pass < locks.length + 1; pass++) {
      let moved = false;
      for (const L of locks) {
        if (s < L[1] - 1e-9 && s + len > L[0] + 1e-9) { s = L[1]; moved = true; }
      }
      if (!moved) break;
    }
    c.film_start = sbeRound(s);
    c.film_end = sbeRound(s + len);
    cursor = c.film_end;
  }
  clips.sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
  return clips;
}

// ONE LANGUAGE ON THE TRACK. Adjacent blocks were labelled in two: one said
// what the shot IS, the next was a model filename complete with resolution,
// an extension tag and a timestamp — "bizarrotrn_the_man_in_the_loud_4_
// dn768x416_ext6_20260818_215…" — and at fit zoom both truncate, so the track
// read as a row of half-words. The exact filename stays on the block's title.
// A NAME THAT FITS THE BLOCK. Ellipsis truncation turned every shot on a
// one-minute film into "S…" (SUNDAY MASS, 2 Nov: 17 blocks, not one readable
// at the default zoom), because the useful part of "S05 · 05_s08" is its head
// and the label was cut from the tail. A narrow block shows the head alone:
// the shot code before " · ", or the first word. The full name stays in the
// block's tooltip and the inspector.
function sbeClipShortName(label, w) {
  const nice = sbeNiceName(label);
  if (sbeNum(w, 999) >= 110) return nice;
  const raw = String(label || '').trim();
  const head = raw.indexOf(' · ') > 0 ? raw.split(' · ')[0].trim() : '';
  if (head && head.length <= 8) return head;
  return (nice.split(' ')[0] || nice).slice(0, 10);
}

function sbeNiceName(s) {
  let t = String(s || '').trim();
  if (!t) return '';
  if (t.indexOf('/') >= 0) t = t.split('/').pop();
  t = t.replace(/\.[a-z0-9]{2,5}$/i, '');
  t = t.replace(/_\d{8}_\d{6}$/, '')
       .replace(/_dn\d+x\d+/gi, '')
       .replace(/_ext\d+/gi, '')
       .replace(/_\d+p\b/gi, '')
       .replace(/_seed_\d+$/i, '')
       .replace(/_\d+$/, '');
  t = t.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return String(s || '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function sbeFilmDuration(clips) {
  let m = 0;
  for (const c of clips || []) m = Math.max(m, sbeNum(c.film_end));
  return sbeRound(m);
}

// THE SOUNDTRACK IS AN OBJECT, and this is its geometry. The mirror of
// `music_window()` in storyboard_editor.py — the same three fields turned into
// the same numbers, so what the strip shows and what the render builds cannot
// come apart.
//   offset      the TRACK second that plays at film 0. Negative means the
//               music starts that many seconds INTO the film.
//   trim_start  the in-point inside the track. Absent means 0.
//   trim_end    the out-point inside the track. Absent means "to the end".
// Returns the block's film span and the window it plays from the track.
function sbeMusicWindow(audio, dur) {
  const a = audio || {};
  const off = sbeNum(a.offset);
  const total = Math.max(0, sbeNum(dur, 0) || sbeNum(a.duration, 0));
  const ts = Math.max(0, sbeNum(a.trim_start));
  let te = (a.trim_end === null || a.trim_end === undefined)
    ? null : sbeNum(a.trim_end);
  // A handle dragged back out to the end of the track is not a trim — the
  // same rule the server's `music_window` and `normalise_edit` follow, so the
  // strip stops calling itself trimmed the moment the field stops being saved.
  if (te !== null && total > 0) te = (te >= total - 1e-6) ? null : Math.min(te, total);
  if (te !== null && te <= ts) te = null;
  const head = Math.max(0, ts, off);
  let tail = (te !== null) ? te : (total > 0 ? total : null);
  if (tail !== null && tail <= head) tail = null;
  // Where the block sits on the FILM. A head trim does not slide the rest of
  // the track earlier — music does not ripple — so the seconds it removes come
  // back as silence in front, which is exactly `head - offset`.
  const filmStart = sbeRound(Math.max(0, head - off));
  const filmEnd = (tail !== null) ? sbeRound(tail - off) : null;
  return { offset: off, duration: total, head: sbeRound(head),
           tail: (tail === null ? null : sbeRound(tail)),
           trimmed: (ts > 0) || (te !== null),
           film_start: filmStart,
           film_end: (filmEnd === null ? null : Math.max(filmStart, filmEnd)) };
}

// One gesture on the music, as pure arithmetic. `mode` is 'move' | 'trimL' |
// 'trimR' and `want` the film second the pointer landed on; the return is the
// three fields to write back, never a mutation — the same contract every clip
// edit above follows, and the reason a drag can be tested in node.
function sbeMusicEdit(audio, mode, want, dur) {
  const w = sbeMusicWindow(audio, dur);
  const total = w.duration;
  const ts = Math.max(0, sbeNum((audio || {}).trim_start));
  const te = (w.tail === null) ? (total > 0 ? total : null) : w.tail;
  const out = { offset: w.offset, trim_start: ts,
                trim_end: ((audio || {}).trim_end === null
                           || (audio || {}).trim_end === undefined)
                  ? null : sbeNum((audio || {}).trim_end) };
  if (mode === 'move') {
    // Dragging the block moves the whole object: the window into the track is
    // untouched, only where it lands on the film changes.
    //
    // SOLVED FOR THE OFFSET, NOT ROUTED THROUGH THE HEAD. `w.head` is
    // max(0, trim_start, offset), so on a document whose offset is positive —
    // a documented, supported state; `music_window`'s own docstring calls it a
    // head trim — writing `head - want` fed the PREVIOUS offset back into the
    // answer. A pointermove stream re-reads the already-mutated object every
    // event, so the same six-second drag landed at film 6 when it arrived as
    // six events and did not move the block at all when it arrived as one: a
    // gesture whose result depended on how fast the mouse was going. Worse,
    // `offset` changed even when the block visibly did not, so the drag
    // marked the film dirty, burned an undo step and queued a write.
    // Both branches below give film_start === t under sbeMusicWindow and
    // neither reads the offset, so N events converge on what one event does.
    const t = Math.max(0, sbeNum(want));
    out.offset = sbeRound(ts > 0 ? (ts - t) : -t);
    return out;
  }
  if (mode === 'trimL') {
    // The left edge chooses a new in-point. Bounded by the head of the track
    // one way and by the out-point (less the floor) the other.
    const filmEnd = (w.film_end === null) ? null : w.film_end;
    let t = Math.max(0, sbeNum(want));
    if (filmEnd !== null) t = Math.min(t, filmEnd - SBE_MIN_MUSIC);
    let inPoint = sbeRound(t + w.offset);
    inPoint = Math.max(0, inPoint);
    if (te !== null) inPoint = Math.min(inPoint, sbeRound(te - SBE_MIN_MUSIC));
    out.trim_start = Math.max(0, sbeRound(inPoint));
    return out;
  }
  // trimR — the out-point, bounded by the in-point and by the track's own end.
  let t = Math.max(0, sbeNum(want));
  let outPoint = sbeRound(t + w.offset);
  outPoint = Math.max(sbeRound(Math.max(ts, w.head) + SBE_MIN_MUSIC), outPoint);
  if (total > 0) outPoint = Math.min(outPoint, sbeRound(total));
  out.trim_end = sbeRound(outPoint);
  return out;
}

// The times a music edge is allowed to click onto: the start of the film and
// every cut in it. NOT the beat grid — the grid is derived from this very
// track at this very offset, so snapping the music to it would be snapping a
// ruler to marks the ruler drew.
function sbeMusicSnaps(clips) {
  const out = [0];
  for (const c of clips || []) {
    out.push(sbeRound(sbeNum(c.film_start)));
    out.push(sbeRound(sbeNum(c.film_end)));
  }
  return out;
}

function sbeSnapToList(t, marks, tol, enabled) {
  if (!enabled) return sbeRound(t);
  let best = null, dist = Infinity;
  for (const m of marks || []) {
    const d = Math.abs(m - t);
    if (d > tol || d >= dist - 1e-9) continue;
    dist = d; best = m;
  }
  return best === null ? sbeRound(t) : sbeRound(best);
}

// THE CLIP'S OWN SOUND, and the mirror of `clip_audio()` on the server.
// ABSENT MEANS LINKED — the field appears only once somebody has pulled the
// picture and the sound apart, so every clip on every disk is already valid.
function sbeClipAudio(c) {
  const vs = sbeNum((c || {}).start), ve = sbeNum((c || {}).end);
  const fs = sbeNum((c || {}).film_start);
  const a = (c || {}).audio;
  // THE SOUND RUNS AT THE CLIP'S SPEED, linked or not — the mirror of
  // `clip_audio()`. `len` is the strip's length ON THE FILM.
  const sp = sbeSpeed(c);
  if (!a || typeof a !== 'object' || sbeKind(c) !== 'video') {
    return { start: vs, end: ve, film_start: fs, linked: true,
             coupled: false, split: false, speed: sp,
             len: sbeRound(Math.max(0, ve - vs) / sp) };
  }
  // THE PRESENCE OF THE FIELD IS THE SWITCH, not the values in it. Unlinking
  // writes the window the clip already has, so an equality test read a
  // just-unlinked clip as linked and refused to drag it.
  //
  // ...AND `audio.linked` IS THE THIRD STATE: split, but travelling with its
  // picture at the offset the user chose. `linked` still means "this strip
  // cannot be dragged on its own", which is true of both; `split` means "the
  // sound is described separately", which is what the assembler needs.
  const s2 = sbeNum(a.start, vs), e2 = sbeNum(a.end, ve);
  const f2 = sbeNum(a.film_start, fs);
  const coupled = a.linked === true;
  return { start: sbeRound(s2), end: sbeRound(e2), film_start: sbeRound(f2),
           linked: coupled, coupled: coupled, split: true, speed: sp,
           len: sbeRound(Math.max(0, e2 - s2) / sp) };
}

// Rebuild the stored object from a window, keeping the coupling flag out of
// the document unless it is true — a free strip must be byte-identical to the
// one every edit.json on disk already carries.
function sbeAudioField(w, coupled) {
  const o = { start: sbeRound(w.start), end: sbeRound(w.end),
              film_start: Math.max(0, sbeRound(w.film_start)) };
  if (coupled) o.linked = true;
  return o;
}

// UNLINKING IS NOT AN EDIT TO THE SOUND. It writes the window the clip
// already had, which is what makes the toggle safe to press: nothing moves
// until you move it.
//
// AND NEITHER IS RE-LINKING, ANY MORE. It used to DELETE the field, which
// snapped the sound back under the picture — so the moment the owner had
// built the J-cut he wanted, the one button that said "link" threw it away,
// and he reached for LOCK instead (which makes a clip refuse every drag with
// a forbidden cursor, and looked like the editor had broken). Re-linking now
// FREEZES the relationship: the window stays exactly where he put it and the
// pair travels as one from then on. "You just drag it, and the sound below
// stays, and then you can lock it and move it, and then the sound starts
// before the clip starts."
//
// An IN-SYNC re-link still deletes the field outright, so a split somebody
// tried and undid leaves a document identical to one that never had it.
function sbeSetAudioLink(clips, id, linked) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (sbeKind(c) !== 'video') {
    return { clips: clips, ok: false, why: T('editor.only_a_video_clip_has', 'only a video clip has sound of its own') };
  }
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  const w = sbeClipAudio(c);
  if (linked) {
    if (sbeAudioIsThePicture(c)) delete t.audio;
    else t.audio = sbeAudioField(w, true);
  } else {
    t.audio = sbeAudioField(w, false);
  }
  t.source = 'human';
  return { clips: out, ok: true, coupled: linked && !!t.audio };
}

// One gesture on one clip's sound. `mode` is 'move' | 'trimL' | 'trimR', and
// none of them touches the picture — that is the entire point of the feature.
// A LINKED clip refuses: a strip that moved without being unlinked would be
// the accident the default exists to prevent.
function sbeAudioEdit(clips, id, mode, want) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  const w = sbeClipAudio(c);
  if (w.coupled) {
    return { clips: clips, ok: false,
             why: T('editor.this_sound_travels_with_its', 'this sound travels with its picture at the offset you set — unlink it to move it on its own') };
  }
  if (w.linked) return { clips: clips, ok: false, why: T('editor.unlink_the_sound_first', 'unlink the sound first') };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const src = sbeNum(c.duration, 0);
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  let start = w.start, end = w.end, film = w.film_start;
  const t0 = Math.max(0, sbeNum(want));
  if (mode === 'move') {
    film = sbeRound(t0);
  } else if (mode === 'trimL') {
    // The left edge picks a new IN-POINT and leaves the rest where it is —
    // the same rule the music's head trim follows, and the reason an L-cut
    // does not drag the next line early with it.
    //
    // THE CLAMP IS FOLDED BACK INTO BOTH FIELDS OR IT IS NOT A CLAMP. `start`
    // used to stop at the head of the source while `film` kept sliding, so
    // asking for more head than the take has moved the strip's OUT-point
    // left — the one thing a left-edge trim must never do. That is the L-cut
    // case exactly: you pull his line back under the previous shot and the
    // tail silently loses the same seconds off the end of the line you were
    // keeping.
    // FILM seconds on the lane, SOURCE seconds in the window: a retimed
    // strip moves `speed` seconds of take for every film second dragged.
    const room = Math.min(t0, sbeRound(film + (end - start) / w.speed - SBE_MIN_CLIP));
    let delta = sbeRound(room - film);
    if (start + delta * w.speed < 0) delta = sbeRound(-start / w.speed);
    start = sbeRound(start + delta * w.speed);
    film = sbeRound(film + delta);
  } else {
    let e = sbeRound(start + Math.max(SBE_MIN_CLIP, t0 - film) * w.speed);
    if (src > 0) e = Math.min(e, sbeRound(src));
    end = Math.max(sbeRound(start + SBE_MIN_CLIP), e);
  }
  t.audio = { start: sbeRound(start), end: sbeRound(end),
              film_start: Math.max(0, sbeRound(film)) };
  t.source = 'human';
  return { clips: out, ok: true };
}

// ---- the pair, and how far it has come apart -------------------------------
// THE MIRROR OF `clip_audio_drift()`. Both halves map film time to source time
// with one constant each — the picture's `film_start - start`, the strip's
// `audio.film_start - audio.start` — so the difference between the two is the
// number an NLE prints on its sync flag. POSITIVE means the sound plays LATE
// against the frame it was recorded with. A linked clip cannot drift.
function sbeAudioDrift(c) {
  const w = sbeClipAudio(c);
  if (!w.split) return 0;
  // On the film's clock: a source second is `1/speed` film seconds on both
  // halves, the same arithmetic `clip_audio_drift()` does.
  return sbeRound((w.film_start - w.start / w.speed)
                  - (sbeNum((c || {}).film_start) - sbeNum((c || {}).start) / w.speed));
}

function sbeAudioInSync(c) { return Math.abs(sbeAudioDrift(c)) <= SBE_SYNC_TOL; }

// IN SYNC IS NOT THE SAME AS "NOTHING TO SAY". A head trim moves the picture's
// in-point and its slot together, so the strip is left reaching a second back
// under the shot before it — the J-cut he described, "you start hearing the
// character before you see it" — and its DRIFT is zero, because the same
// source second still plays at the same film second. Only a strip that is
// literally the picture's own window can be dropped; deciding on drift alone
// deleted the field and took that extra second of sound with it.
// THE CLIP'S OWN SOUND, SWITCHED OFF. The mirror of `clip_muted()`.
// "We should have an option to mute the clip sound." An H3 shot arrives with
// baked-in wind and ambience under the line, and on a music cut that is not a
// performance to be balanced — it is noise to be removed so the track can
// carry the moment.
//
// NOT `has_audio === false`, which says the FILE has no audio track and is a
// fact about the source. This is a decision about the edit, and the two are
// painted differently for that reason. It composes with unlinking in both
// directions: `mute` describes the sound wherever its strip happens to be.
function sbeClipMuted(c) {
  return !!(c && c.mute === true) && sbeKind(c) === 'video';
}

// ABSENT IS AUDIBLE, the same rule `adjust` and `audio` follow: an unmuted
// clip is byte-identical to one written before mute existed.
function sbeSetClipMute(clips, id, on) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (sbeKind(c) !== 'video') {
    return { clips: clips, ok: false, why: T('editor.only_a_video_clip_has_2', 'only a video clip has sound to mute') };
  }
  if (c.has_audio === false) {
    return { clips: clips, ok: false,
             why: T('editor.this_clip_has_no_sound', 'this clip has no sound of its own to mute') };
  }
  if (!!c.mute === !!on) return { clips: clips, ok: false, why: T('editor.no_change', 'no change') };
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  if (on) t.mute = true; else delete t.mute;
  t.source = 'human';
  return { clips: out, ok: true };
}

// ---- THE TWO CLIP-SOUND LANES (A/B) ---------------------------------------
// THE MIRROR OF `clip_sound_lane()`. The owner, 2026-09-15: "the sound between
// clips should already be intercalated into two different lanes … if I want to
// blend and dissolve from both sides, cut a little, and bring the clips
// together to make it more realistic, it's easy." Lane A is the absence of the
// field, so every clip on every disk is already on A; only lane B is written.
// Sounds on ONE lane never overlap (the render trims the outgoing tail); sounds
// on the two lanes overlap and mix, which is the crossfade.
function sbeSoundLane(c) {
  return (c && c.sound_lane === 2 && sbeKind(c) === 'video') ? 2 : 1;
}

function sbeLaneName(lane) { return lane === 2 ? 'B' : 'A'; }

// One clip's sound onto one lane. Nothing moves in time.
function sbeSetSoundLane(clips, id, lane) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (sbeKind(c) !== 'video') {
    return { clips: clips, ok: false, why: T('editor.only_a_video_clip_has', 'only a video clip has sound of its own') };
  }
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const want = (sbeNum(lane) === 2) ? 2 : 1;
  if (sbeSoundLane(c) === want) return { clips: clips, ok: false, why: '' };
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  if (want === 2) t.sound_lane = 2; else delete t.sound_lane;
  t.source = 'human';
  return { clips: out, ok: true, lane: want };
}

// "ALTERNATE SOUND LANES": A, B, A, B… in film order, for a timeline that was
// cut before there were two. The mirror of `alternate_sound_lanes()` — only the
// lane changes, so every sound plays at exactly the second it did. Stills and
// black take no turn: alternation is between the sounds that meet.
function sbeAlternateLanes(clips) {
  const out = (clips || []).map(x => Object.assign({}, x));
  const vids = out.filter(x => sbeKind(x) === 'video')
    .sort((a, b) => (sbeNum(a.film_start) - sbeNum(b.film_start))
                    || String(a.id).localeCompare(String(b.id)));
  let changed = 0;
  vids.forEach((c, k) => {
    const want = (k % 2 === 0) ? 1 : 2;
    if (sbeSoundLane(c) !== want) {
      changed++;
      c.source = 'human';
    }
    if (want === 2) c.sound_lane = 2; else delete c.sound_lane;
  });
  if (!changed) {
    return { clips: clips, ok: false, changed: 0,
             why: vids.length ? T('editor.the_clip_sound_already_alternates', 'The clip sound already alternates A, B, A… — nothing to change.')
                              : T('editor.there_is_no_clip_sound_2', 'There is no clip sound on this __SEQ__ to lay out.') };
  }
  return { clips: out, ok: true, changed: changed };
}

// The lane a clip arriving at `filmStart` takes: the one the previous video
// clip is NOT on (with nothing before it, the one the next is not on). The
// mirror of `sound_lane_after()`.
function sbeLaneAfter(clips, filmStart) {
  const fs = sbeNum(filmStart);
  const vids = (clips || []).filter(x => x && sbeKind(x) === 'video')
    .sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
  let prev = null, next = null;
  for (const v of vids) {
    if (sbeNum(v.film_start) < fs - 1e-9) prev = v;
    else if (!next) next = v;
  }
  if (prev) return sbeSoundLane(prev) === 1 ? 2 : 1;
  if (next) return sbeSoundLane(next) === 1 ? 2 : 1;
  return 1;
}

// A NEW CLIP KEEPS THE ALTERNATION. Called by every path that puts a shot on
// the track (insert, fill a hole, Duplicate) once the film is laid out.
function sbeLaneFit(clips, c) {
  if (!c) return clips;
  delete c.sound_lane;
  if (sbeKind(c) !== 'video') return clips;
  if (sbeLaneAfter((clips || []).filter(x => x !== c), sbeNum(c.film_start)) === 2) {
    c.sound_lane = 2;
  }
  return clips;
}

function sbeAudioIsThePicture(c) {
  const w = sbeClipAudio(c);
  if (!w.split) return true;
  return Math.abs(w.start - sbeNum((c || {}).start)) < 1e-9
      && Math.abs(w.end - sbeNum((c || {}).end)) < 1e-9
      && Math.abs(w.film_start - sbeNum((c || {}).film_start)) < 1e-9;
}

function sbeDriftLabel(d) {
  const v = sbeNum(d);
  return (v > 0 ? '+' : '-') + Math.abs(v).toFixed(2) + 's';
}

// ---- carrying the sound through a RIPPLE ----------------------------------
// THE BUG THIS EXISTS FOR. `audio.film_start` is an absolute film anchor, and
// `sbeLayout` re-derives the film position of every clip from the running
// total of the lead gaps — the PICTURE's position and nothing else. So a right
// trim, a move, a ripple delete, an insert or a reorder slid every clip after
// it while every unlinked strip stood still, and a J-cut the user had placed
// three shots earlier silently came apart:
//
//   "instead of allowing me to remove or move what video is visible while
//    leaving the sound intact and then rematching it, it is actually getting
//    the audio out of sync."
//
// A ripple is a RIGID TRANSLATION of everything downstream, so the sound rides
// with it — that is what keeps a pair in sync through an edit made somewhere
// else. The clip the gesture is actually ON is exempt: moving a picture off
// its own sound is the whole point of the feature, and `sbeAudioEdit` is the
// only other thing allowed to write the strip's position.
// WHAT IS RECORDED IS THE ANCHOR, not the film position: `film_start - start`
// is the film second at which this take's source zero would play, and it is
// the only number a sound has to follow. A ripple changes it by the whole
// translation; a head trim moves the slot and the in-point together and does
// not change it at all, which is exactly why a trim must leave the strip
// alone while a ripple must not.
function sbeSyncMark(clips) {
  const m = {};
  for (const c of clips || []) {
    if (!c || c.id === undefined || c.id === null) continue;
    if (sbeClipAudio(c).split) {
      m[c.id] = sbeRound(sbeNum(c.film_start) - sbeNum(c.start));
    }
  }
  return m;
}

function sbeSyncCarry(clips, mark, exempt) {
  const skip = {};
  for (const id of (exempt || [])) skip[String(id)] = true;
  for (const c of clips || []) {
    if (!c) continue;
    const a = c.audio;
    if (!a || typeof a !== 'object') continue;
    // THE EXEMPTION IS FOR A FREE STRIP ONLY. A COUPLED pair travels with its
    // picture by definition — that is what the user froze when he re-linked
    // it — so the gesture that moves the picture moves it too, including the
    // deliberate drag the free strip is exempt from.
    if (a.linked !== true && skip[String(c.id)]) continue;
    const was = mark ? mark[c.id] : undefined;
    if (was === undefined) continue;
    const d = sbeRound((sbeNum(c.film_start) - sbeNum(c.start)) - was);
    if (Math.abs(d) < 1e-9) continue;
    c.audio = sbeAudioField(
      { start: sbeNum(a.start), end: sbeNum(a.end),
        film_start: sbeNum(a.film_start) + d }, a.linked === true);
  }
  return clips;
}

// THE REMATCH the owner asked for by name. One click puts the sound back under
// the frame it came from: the strip keeps its own in-point — re-matching is not
// un-trimming, an L-cut's tail stays as long as it was made — and moves to the
// film second where that source second now plays.
function sbeResyncAudio(clips, id) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  const w = sbeClipAudio(c);
  if (!w.split) {
    return { clips: clips, ok: false,
             why: T('editor.this_clip_s_sound_is', 'this clip\'s sound is already under its own picture') };
  }
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const want = sbeRound(sbeNum(c.film_start) + (w.start - sbeNum(c.start)) / w.speed);
  if (want < 0) {
    return { clips: clips, ok: false,
             why: 'the sound would have to start before the __SEQ__ does — move the picture later first' };
  }
  if (Math.abs(want - w.film_start) < 1e-9) {
    return { clips: clips, ok: false, why: T('editor.that_sound_is_already_in', 'that sound is already in sync') };
  }
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  // A COUPLED pair rematched is a pair with nothing left to say, so the field
  // goes rather than persisting as a coupling at zero offset.
  t.audio = sbeAudioField({ start: w.start, end: w.end, film_start: want },
                          w.coupled);
  // A COUPLED pair rematched onto its own window is exactly a plain linked
  // clip, so the field goes. A FREE strip keeps its field even when the
  // numbers now match the picture: the user unlinked it on purpose and
  // stripping it here would silently re-link a strip he still means to drag —
  // the same rule `normalise_edit` follows on the way to disk.
  if (w.coupled && sbeAudioIsThePicture(t)) delete t.audio;
  t.source = 'human';
  return { clips: out, ok: true };
}

// ---- THE STRIP PLAYER'S MODEL -------------------------------------------
// THE PREVIEW MUST PLAY WHAT THE DOCUMENT SAYS. Until now it could not: the
// transport plays ONE <video> at a time and enters each clip at its picture
// boundary, so a clip's sound always landed with its picture no matter where
// its strip sat. The whole J/L-cut feature was inaudible — correct on disk,
// correct in the render's concat lanes, correct in the NLE export, and
// missing from the one place the user checks his work:
//
//   "I wanted it a little before her showing up, and I cut it that way. But
//    no matter what I do, this is always out."
//
// WHO OWNS A CLIP'S SOUND. Exactly one of the two, never both, or the same
// seconds play twice. The picture element keeps it when the strip IS the
// picture — that is every ordinary clip, and it costs nothing. The moment a
// strip exists in its own right, the player takes it.
// ---- THE EFFECTS MODEL, client side -------------------------------------
// The mirror of `clip_effects()`. ONE ACCESSOR, whatever the storage: `fx` is
// the home for effects, and brightness stays where history put it because a
// label is not worth a data migration. See docs/EDITOR_EFFECTS_MODEL.md.
function sbeClipLen(c) {
  const n = sbeNum((c || {}).film_end) - sbeNum((c || {}).film_start);
  return Math.max(0, n > 0 ? n
    : (sbeNum((c || {}).end) - sbeNum((c || {}).start)) / sbeSpeed(c));
}

// Sets the clip's play rate and RIPPLES: the slot shrinks or grows in place
// and everything after it slides, sound included. The window is untouched —
// speed changes how fast the same seconds of the take play, never which.
function sbeSetSpeed(clips, id, v) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  if (sbeKind(c) !== 'video') {
    return { clips: clips, ok: false, why: T('editor.only_a_video_clip_has_3', 'only a video clip has a clock to run fast or slow') };
  }
  const want = sbeRound(Math.max(SBE_SPEED_MIN, Math.min(SBE_SPEED_MAX, sbeNum(v, 1) || 1)));
  if (Math.abs(want - sbeSpeed(c)) < 1e-9) return { clips: clips, ok: false, why: T('editor.no_change', 'no change') };
  const mark = sbeSyncMark(clips);
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  // NEUTRAL IS ABSENT: 1x is no field, so an untouched clip is byte-identical
  // to one from before speed existed.
  if (Math.abs(want - 1) < 1e-9) delete t.speed; else t.speed = want;
  t.source = 'human';
  sbeLayout(out);
  sbeSyncCarry(out, mark, [id]);
  return { clips: out, ok: true };
}

function sbeFx(c) {
  const fx = ((c || {}).fx && typeof c.fx === 'object') ? c.fx : {};
  const n = sbeClipLen(c);
  let fin = Math.max(0, sbeNum(fx.fade_in));
  let fout = Math.max(0, sbeNum(fx.fade_out));
  if (n > 0) {
    fin = Math.min(fin, n); fout = Math.min(fout, n);
    // THE SAME CLAMP THE SERVER APPLIES, and it is here for the same reason:
    // two fades that crossed would ask for an opacity that is two things at
    // once. Proportional, because "two long fades" means mostly-ramp and
    // zeroing one of them is not that.
    const over = fin + fout - n;
    if (over > 0) {
      const total = fin + fout;
      fin -= over * (fin / total); fout -= over * (fout / total);
    }
  }
  return { fade_in: sbeRound(fin), fade_out: sbeRound(fout),
           brightness: sbeBright(c) };
}

// THE OPACITY AT A FILM SECOND, and the preview's whole honesty about fades:
// a value per frame rather than a CSS transition, so scrubbing shows what is
// true at that second instead of an animation that started when you arrived.
// `edges` is a transition's share of this clip's two ends ({head, tail} in
// seconds, from `sbeTxEdges`). ONE <video> cannot show two pictures, so on
// the stage a dissolve is previewed as a ramp through the stage's black on
// both sides of the cut — the exact picture for a fade through black, an
// honest approximation for a dissolve, and the badge says which.
function sbeFadeOpacityAt(c, t, edges) {
  const e = sbeFx(c);
  const ed = edges || { head: 0, tail: 0 };
  const fin = Math.max(e.fade_in, sbeNum(ed.head)), fout = Math.max(e.fade_out, sbeNum(ed.tail));
  if (fin <= 1e-9 && fout <= 1e-9) return 1;
  const fs = sbeNum((c || {}).film_start), fe = sbeNum((c || {}).film_end);
  const now = sbeNum(t);
  let o = 1;
  if (fin > 1e-9 && now < fs + fin) {
    o = Math.min(o, Math.max(0, (now - fs) / fin));
  }
  if (fout > 1e-9 && now > fe - fout) {
    o = Math.min(o, Math.max(0, (fe - now) / fout));
  }
  return Math.max(0, Math.min(1, sbeRound(o)));
}

// One fade, set in seconds. Clamped by `sbeFx` on the way back out, so the UI
// can hand this a drag distance without doing the arithmetic itself.
function sbeSetFade(clips, id, edge, seconds) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const key = (edge === 'out') ? 'fade_out' : 'fade_in';
  const want = Math.max(0, Math.min(sbeClipLen(c), sbeNum(seconds)));
  const now = sbeFx(c);
  if (Math.abs(now[key] - want) < 1e-6 && !(want === 0 && c.fx && c.fx[key])) {
    return { clips: clips, ok: false, why: T('editor.no_change', 'no change') };
  }
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  const fx = Object.assign({}, t.fx || {});
  if (want > 1e-9) fx[key] = sbeRound(want); else delete fx[key];
  // NEUTRAL IS ABSENT: a clip whose fades are both zero carries no `fx` at
  // all, so it is byte-identical to one from before effects existed.
  if (fx.fade_in > 1e-9 || fx.fade_out > 1e-9) t.fx = fx; else delete t.fx;
  t.source = 'human';
  return { clips: out, ok: true };
}

// ---- PER-SOURCE WAVEFORMS -----------------------------------------------
// THE STRIP'S OWN SOURCE WINDOW, never the picture's. A strip trimmed to
// 1.2–3.4 draws those seconds of the take; a J-cut that slides its sound half
// a second earlier still draws the seconds it PLAYS, because the window is a
// fact about the sound and the film position is not.
function sbeWaveSlice(peaks, from, to, cols) {
  if (!peaks || !peaks.peaks || !peaks.count) return [];
  const bps = sbeNum(peaks.buckets_per_second, 100) || 100;
  const scale = sbeNum(peaks.scale, 127) || 127;
  const n = Math.max(1, Math.floor(sbeNum(cols)));
  const b0 = Math.max(0, Math.floor(sbeNum(from) * bps));
  const b1 = Math.min(sbeNum(peaks.count), Math.ceil(sbeNum(to) * bps));
  const span = Math.max(1, b1 - b0);
  const out = [];
  for (let i = 0; i < n; i++) {
    // One column may cover many buckets when the strip is zoomed out; take
    // the extremes across them, or a quiet frame in the middle of a loud
    // second draws a hole that is not there.
    const s0 = b0 + Math.floor((i / n) * span);
    const s1 = Math.max(s0 + 1, b0 + Math.floor(((i + 1) / n) * span));
    let lo = 0, hi = 0;
    for (let b = s0; b < s1 && b < b1; b++) {
      const mn = peaks.peaks[b * 2], mx = peaks.peaks[b * 2 + 1];
      if (mn < lo) lo = mn;
      if (mx > hi) hi = mx;
    }
    out.push([lo / scale, hi / scale]);
  }
  return out;
}

// Lazily, once per source, and never twice for the same take.
function sbeWaveWant(path) {
  const key = String(path || '');
  if (!key || !SBE.open) return null;
  if (!SBE.clipPeaks) SBE.clipPeaks = {};
  if (Object.prototype.hasOwnProperty.call(SBE.clipPeaks, key)) {
    return SBE.clipPeaks[key];
  }
  SBE.clipPeaks[key] = null;                      // in flight: ask once
  fetch('/storyboard/edit/clip-peaks?id=' + encodeURIComponent(SBE.id)
        + '&path=' + encodeURIComponent(key))
    .then(r => r.json())
    .then(d => {
      // A take with no audio is a FACT, and `false` is how the lane
      // remembers it so it never asks again.
      SBE.clipPeaks[key] = (d && d.peaks) ? d : false;
      sbePaintAudioLane();
    })
    .catch(() => { SBE.clipPeaks[key] = false; });
  return null;
}

// ---- THE SOUND'S OWN ENVELOPE -------------------------------------------
// The mirror of `audio_gain_points()`. ONE CURVE, fades and keyframes folded
// together, read by the preview exactly as the render and the export read the
// server's copy — so the simple case never has to discover keyframes and a
// keyframed envelope never has to be re-expressed. `t` is STRIP-RELATIVE, so
// sliding a J-cut does not drag every point with it.
function sbeAfx(item, len) {
  const a = ((item || {}).afx && typeof item.afx === 'object') ? item.afx : {};
  const n = Math.max(0, sbeNum(len));
  let fin = Math.max(0, sbeNum(a.fade_in));
  let fout = Math.max(0, sbeNum(a.fade_out));
  if (n > 0) {
    fin = Math.min(fin, n); fout = Math.min(fout, n);
    const over = fin + fout - n;
    if (over > 0) {
      const total = fin + fout;
      fin -= over * (fin / total); fout -= over * (fout / total);
    }
  }
  const pts = [];
  for (const row of (a.points || [])) {
    if (!row || row.length !== 2) continue;
    let t = sbeNum(row[0]);
    if (n > 0) t = Math.max(0, Math.min(n, t));
    pts.push([sbeRound(t), sbeRound(Math.max(0, Math.min(1, sbeNum(row[1]))))]);
  }
  pts.sort((x, y) => x[0] - y[0]);
  return { fade_in: sbeRound(fin), fade_out: sbeRound(fout), points: pts };
}

function sbeLerpGain(pts, t) {
  if (!pts || !pts.length) return 1;
  if (t <= pts[0][0]) return pts[0][1];
  if (t >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (t >= a[0] && t <= b[0]) {
      if (b[0] - a[0] <= 1e-9) return b[1];
      return a[1] + (b[1] - a[1]) * ((t - a[0]) / (b[0] - a[0]));
    }
  }
  return pts[pts.length - 1][1];
}

function sbeGainPoints(item, len) {
  const n = Math.max(0, sbeNum(len));
  if (n <= 0) return [];
  const e = sbeAfx(item, n);
  const marks = { 0: true };
  marks[n] = true;
  for (const p of e.points) marks[Math.min(n, Math.max(0, p[0]))] = true;
  if (e.fade_in > 1e-9) marks[e.fade_in] = true;
  if (e.fade_out > 1e-9) marks[Math.max(0, n - e.fade_out)] = true;
  const out = [];
  for (const k of Object.keys(marks).map(Number).sort((a, b) => a - b)) {
    let g = sbeLerpGain(e.points, k);
    if (e.fade_in > 1e-9 && k < e.fade_in) g *= k / e.fade_in;
    if (e.fade_out > 1e-9 && k > n - e.fade_out) {
      g *= Math.max(0, (n - k) / e.fade_out);
    }
    out.push([sbeRound(k), sbeRound(Math.max(0, Math.min(1, g)))]);
  }
  // A FLAT UNITY CURVE IS NO CURVE, the same rule the server follows.
  return out.every(p => Math.abs(p[1] - 1) < 1e-9) ? [] : out;
}

function sbeGainAt(item, len, t) {
  const curve = sbeGainPoints(item, len);
  if (!curve.length) return 1;
  return sbeRound(sbeLerpGain(curve, Math.max(0, sbeNum(t))));
}

// ---- THE MIX: the bed's level, and what happens to it under a line -------
// The browser half of `storyboard_editor.audio_mix` and everything under it.
// Every function here is a mirror of a Python one of the same shape, and that
// is the entire point of the feature: the render used to hold the bed at a
// hard-coded 0.20 and duck it through a compressor keyed on the dialogue,
// while the preview applied neither — so the one surface the user checks his
// work on played a mix the file never had. A gain that only one of the three
// outputs can express is not in the model.
//
// KEEP THESE EQUAL TO THE SERVER'S. A drifted constant here is a preview that
// plays a different film from the render, quietly, which is the exact defect
// this block exists to close. `test_the_client_and_the_server_agree_about_the
// _mix_constants` reads both out and refuses a difference.
const SBE_MIX_BED_GAIN = 1.0;
const SBE_MIX_DUCK = false;
const SBE_MIX_DUCK_GAIN = 0.269;      // the measured 11.4 dB, in linear
const SBE_MIX_DUCK_ATTACK = 0.005;
const SBE_MIX_DUCK_RELEASE = 0.4;

function sbeAudioMix(audio) {
  const a = audio || {};
  const m = (a.mix && typeof a.mix === 'object') ? a.mix : {};
  const g = (m.bed_gain === null || m.bed_gain === undefined)
    ? SBE_MIX_BED_GAIN : Math.max(0, Math.min(1, sbeNum(m.bed_gain)));
  const d = (m.duck === null || m.duck === undefined) ? SBE_MIX_DUCK : !!m.duck;
  return { bed_gain: sbeRound(g), duck: d };
}

// THE BED'S ENVELOPE IS ON THE PLAYED WINDOW, not on the track — zero is the
// first second you hear, exactly as a clip strip's envelope is on the strip
// and not on the source file. That is what makes the corner handles mean the
// corner they were dragged onto after the music has been trimmed or moved.
//
// THE DOCUMENT ONLY, AND THEN THE FILM. `filmLen` is `sbeFilmDuration(clips)`
// and the peaks probe is deliberately NOT in this chain, which is the second
// half of the fix the film-clock fallback belongs to. The renderer cannot see
// peaks.json — it reads edit.json — so a bed length taken from the probe is a
// number only one of the two sides can compute, and a gain only one side can
// compute is exactly the invisible-second-author defect this whole block
// exists to remove. `storyboard_editor.bed_length(audio, film_len)` is this
// function, term for term, and `test_editor_mix` runs the two side by side
// over a TABLE of documents so a divergence turns a suite red instead of
// turning the preview into a liar.
function sbeBedLen(audio, filmLen) {
  const a = audio || {};
  const w = sbeMusicWindow(a, 0);          // 0 => the document's own duration
  if (w.film_end === null) {
    // No stated length. The bed plays under the FILM — what remains of it
    // after the block starts — because that is where the render stops the mix
    // anyway. Returning 0 here is what used to empty the curve, and an empty
    // curve means NO FILTER, which is the bed at full level over the dialogue.
    return Math.max(0, sbeRound(Math.max(0, sbeNum(filmLen)) - w.film_start));
  }
  return Math.max(0, sbeRound(w.film_end - w.film_start));
}

// The film seconds where a clip's OWN sound plays. What the duck is keyed on,
// and the reason it can be a document value at all: a compressor asks "are
// these samples loud", this asks "is there a sound strip here" — a question
// the document answers and the browser can answer identically.
function sbeAudibleStrips(clips) {
  const wins = [];
  for (const c of (clips || [])) {
    if (sbeKind(c) !== 'video') continue;
    if (c.has_audio === false || sbeClipMuted(c)) continue;
    const w = sbeClipAudio(c);
    if (w.len > 1e-9) wins.push([sbeRound(w.film_start), sbeRound(w.film_start + w.len)]);
  }
  wins.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [s, e] of wins) {
    // Merged when they sit closer than one release: a bed that recovered
    // fully in the eighth of a second between two lines would pump, and
    // merging is also what keeps every knot of the curve below on a mark.
    if (out.length && s - out[out.length - 1][1] < SBE_MIX_DUCK_RELEASE - 1e-9) {
      out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
    } else out.push([s, e]);
  }
  return out;
}

function sbeDuckGainAt(wins, t) {
  let g = 1;
  for (const [s, e] of wins) {
    if (t < s - 1e-9) continue;
    let v;
    if (t <= e + 1e-9) {
      const k = SBE_MIX_DUCK_ATTACK <= 0 ? 1
        : Math.min(1, (t - s) / SBE_MIX_DUCK_ATTACK);
      v = 1 - (1 - SBE_MIX_DUCK_GAIN) * Math.max(0, k);
    } else {
      const k = SBE_MIX_DUCK_RELEASE <= 0 ? 1 : (t - e) / SBE_MIX_DUCK_RELEASE;
      if (k >= 1) continue;
      v = SBE_MIX_DUCK_GAIN + (1 - SBE_MIX_DUCK_GAIN) * k;
    }
    g = Math.min(g, v);
  }
  return Math.max(0, Math.min(1, g));
}

function sbeBedDuckPoints(clips, len, delay) {
  const n = Math.max(0, sbeNum(len));
  if (n <= 0) return [];
  const d = sbeNum(delay);
  const wins = sbeAudibleStrips(clips)
    .map(([s, e]) => [s - d, e - d]).filter(([s, e]) => e > 0 && s < n);
  if (!wins.length) return [];
  const marks = new Set([0, sbeRound(n)]);
  for (const [s, e] of wins) {
    for (const m of [s, s + SBE_MIX_DUCK_ATTACK, e, e + SBE_MIX_DUCK_RELEASE]) {
      if (m >= -1e-9 && m <= n + 1e-9) marks.add(sbeRound(Math.max(0, Math.min(n, m))));
    }
  }
  const out = Array.from(marks).sort((a, b) => a - b)
    .map(t => [t, sbeRound(sbeDuckGainAt(wins, t))]);
  return out.every(p => Math.abs(p[1] - 1) < 1e-9) ? [] : out;
}

// THE PRECEDENCE, ASKED ONCE. A person who has drawn the bed's level has said
// what the bed does; an automatic curve that then moved it would be the
// renderer disagreeing with them again — the invisible second author, one
// layer up. So the authored envelope WINS and the duck stands down, and the
// track head says so rather than leaving two controls quietly fighting.
function sbeBedDuckSuppressed(audio, filmLen) {
  if (!sbeAudioMix(audio).duck) return false;
  return sbeGainPoints(audio || {}, sbeBedLen(audio, filmLen)).length > 0;
}

// THE ONE BED CURVE. Preview, render and export read this and nothing else.
// Three terms: the static fader (always), the authored envelope (always, when
// it exists), the auto-duck (only when nothing was authored). Never two
// curves at once.
function sbeBedGainPoints(audio, clips, filmLen) {
  const a = audio || {};
  if (!a.path) return [];
  const n = sbeBedLen(a, filmLen);
  if (n <= 0) return [];
  const mix = sbeAudioMix(a);
  let curve = sbeGainPoints(a, n);
  if (!curve.length && mix.duck) {
    curve = sbeBedDuckPoints(clips, n, sbeMusicWindow(a, 0).film_start);
  }
  const g0 = mix.bed_gain;
  if (!curve.length) {
    if (Math.abs(g0 - 1) < 1e-9) return [];
    return [[0, sbeRound(g0)], [sbeRound(n), sbeRound(g0)]];
  }
  return curve.map(p => [p[0], sbeRound(Math.max(0, Math.min(1, p[1] * g0)))]);
}

function sbeBedGainAt(audio, clips, filmLen, t) {
  const curve = sbeBedGainPoints(audio, clips, filmLen);
  if (!curve.length) return 1;
  return sbeRound(sbeLerpGain(curve, Math.max(0, sbeNum(t))));
}

// ---- writing the mix back ----------------------------------------------
// Same shape as `sbeAfxWrite`: a new object out, neutral fields deleted, so a
// bed nobody has mixed is byte-identical to one from before the mix existed.
function sbeMixWrite(audio, patch) {
  const a = Object.assign({}, audio || {});
  const mix = Object.assign({}, sbeAudioMix(a), patch || {});
  const out = {};
  if (Math.abs(mix.bed_gain - SBE_MIX_BED_GAIN) > 1e-9) out.bed_gain = sbeRound(mix.bed_gain);
  if (!!mix.duck !== SBE_MIX_DUCK) out.duck = !!mix.duck;
  if (Object.keys(out).length) a.mix = out; else delete a.mix;
  return a;
}

function sbeBedAfxWrite(audio, afx) {
  const a = Object.assign({}, audio || {});
  const has = afx && (afx.fade_in > 1e-9 || afx.fade_out > 1e-9
                      || (afx.points && afx.points.length));
  if (has) a.afx = afx; else delete a.afx;
  return a;
}

function sbeSetBedFade(audio, edge, seconds, filmLen) {
  const n = Math.max(0, sbeBedLen(audio, filmLen));
  const key = (edge === 'out') ? 'fade_out' : 'fade_in';
  const afx = Object.assign({}, (audio || {}).afx || {});
  const want = Math.max(0, Math.min(n, sbeNum(seconds)));
  if (want > 1e-9) afx[key] = sbeRound(want); else delete afx[key];
  return sbeBedAfxWrite(audio, afx);
}

function sbeBedPointsWrite(audio, pts, filmLen) {
  const n = Math.max(0, sbeBedLen(audio, filmLen));
  const afx = Object.assign({}, (audio || {}).afx || {});
  const kept = (pts || []).slice().sort((x, y) => x[0] - y[0])
    .map(pr => [sbeRound(Math.max(0, Math.min(n, pr[0]))),
                sbeRound(Math.max(0, Math.min(1, pr[1])))]);
  if (kept.length) afx.points = kept; else delete afx.points;
  return sbeBedAfxWrite(audio, afx);
}

function sbeBedAddKeyframe(audio, t, gain, filmLen) {
  const n = Math.max(0, sbeBedLen(audio, filmLen));
  const at = Math.max(0, Math.min(n, sbeNum(t)));
  const pts = sbeAfx(audio || {}, n).points.slice();
  // A SECOND POINT ON THE SAME SECOND IS NOT A POINT — the same rule the
  // strips follow, and for the same reason: the envelope cannot express a
  // discontinuity and the NLEs would import the keyframes out of order.
  for (const pr of pts) if (Math.abs(pr[0] - at) < 1e-3) return null;
  pts.push([at, Math.max(0, Math.min(1, sbeNum(gain, 1)))]);
  return sbeBedPointsWrite(audio, pts, filmLen);
}

function sbeBedMoveKeyframe(audio, index, t, gain, filmLen) {
  const n = Math.max(0, sbeBedLen(audio, filmLen));
  const pts = sbeAfx(audio || {}, n).points.slice();
  if (!pts.length) return null;
  const i = Math.max(0, Math.min(pts.length - 1, sbeNum(index)));
  pts[i] = [Math.max(0, Math.min(n, sbeNum(t))),
            Math.max(0, Math.min(1, sbeNum(gain)))];
  return sbeBedPointsWrite(audio, pts, filmLen);
}

function sbeBedDeleteKeyframe(audio, index, filmLen) {
  const n = Math.max(0, sbeBedLen(audio, filmLen));
  const pts = sbeAfx(audio || {}, n).points.slice();
  const i = sbeNum(index);
  if (i < 0 || i >= pts.length) return null;
  pts.splice(i, 1);
  return sbeBedPointsWrite(audio, pts, filmLen);
}

// ---- KEYFRAMES: the control case ---------------------------------------
// Points are STRIP-RELATIVE seconds and a linear 0..1 gain, exactly as the
// server stores them. Adding, dragging and deleting are three ops on one
// list, and all three go through `sbeAfx` on the way out so what the UI holds
// is always what the three outputs will read.
function sbeAfxWrite(clips, id, pts) {
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  const afx = Object.assign({}, t.afx || {});
  const kept = (pts || []).slice().sort((a, b) => a[0] - b[0])
    .map(pr => [sbeRound(pr[0]), sbeRound(Math.max(0, Math.min(1, pr[1])))]);
  if (kept.length) afx.points = kept; else delete afx.points;
  const has = afx.fade_in > 1e-9 || afx.fade_out > 1e-9
              || (afx.points && afx.points.length);
  if (has) t.afx = afx; else delete t.afx;
  t.source = 'human';
  return { clips: out, ok: true };
}

function sbeAddKeyframe(clips, id, t, gain) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const w = sbeClipAudio(c);
  const at = Math.max(0, Math.min(w.len, sbeNum(t)));
  const pts = sbeAfx(c, w.len).points.slice();
  // A SECOND POINT ON THE SAME SECOND IS NOT A POINT, it is a discontinuity
  // the envelope cannot express and the NLEs would import out of order.
  for (const pr of pts) {
    if (Math.abs(pr[0] - at) < 1e-3) {
      return { clips: clips, ok: false, why: 'there is already a point here' };
    }
  }
  pts.push([at, Math.max(0, Math.min(1, sbeNum(gain, 1)))]);
  return sbeAfxWrite(clips, id, pts);
}

function sbeMoveKeyframe(clips, id, index, t, gain) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const w = sbeClipAudio(c);
  const pts = sbeAfx(c, w.len).points.slice();
  const i = Math.max(0, Math.min(pts.length - 1, sbeNum(index)));
  if (!pts.length) return { clips: clips, ok: false, why: 'gone' };
  pts[i] = [Math.max(0, Math.min(w.len, sbeNum(t))),
            Math.max(0, Math.min(1, sbeNum(gain)))];
  return sbeAfxWrite(clips, id, pts);
}

function sbeDeleteKeyframe(clips, id, index) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const w = sbeClipAudio(c);
  const pts = sbeAfx(c, w.len).points.slice();
  const i = sbeNum(index);
  if (i < 0 || i >= pts.length) return { clips: clips, ok: false, why: 'gone' };
  pts.splice(i, 1);
  return sbeAfxWrite(clips, id, pts);
}

// AFTER UNLINK, BOTH HALVES ARE FIRST-CLASS. "You can unlock the clips, but
// you cannot unlock the clip and delete the upper part, nor delete the lower
// part of the sound."
//
// DELETING THE STRIP leaves the picture playing SILENT, and that state is
// exactly expressible today: drop the window and mute the clip. Absent
// `audio` alone would mean LINKED, which plays the clip's own sound again —
// the opposite of what was asked for — so the mute is what makes the silence
// real, in the preview, the render and the export alike.
//
// NOT A RIPPLE. Removing a sound must not move the picture it was under, nor
// anything after it: this is one clip's own field, and nothing reflows.
function sbeDeleteStrip(clips, id) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  if (sbeKind(c) !== 'video') {
    return { clips: clips, ok: false, why: T('editor.only_a_video_clip_has_4', 'only a video clip has sound') };
  }
  if (sbeClipMuted(c) && !sbeClipAudio(c).split) {
    return { clips: clips, ok: false, why: T('editor.this_clip_is_already_silent', 'this clip is already silent') };
  }
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  delete t.audio;
  delete t.afx;                 // an envelope with nothing to shape
  t.mute = true;
  t.source = 'human';
  return { clips: out, ok: true };
}

// One audio fade, in seconds, on a clip's strip. Mirrors `sbeSetFade` so the
// muscle memory from the picture's corner handle transfers exactly.
function sbeSetAudioFade(clips, id, edge, seconds) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const w = sbeClipAudio(c);
  const len = Math.max(0, w.len);
  const key = (edge === 'out') ? 'fade_out' : 'fade_in';
  const want = Math.max(0, Math.min(len, sbeNum(seconds)));
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  const afx = Object.assign({}, t.afx || {});
  if (want > 1e-9) afx[key] = sbeRound(want); else delete afx[key];
  const has = afx.fade_in > 1e-9 || afx.fade_out > 1e-9
              || (afx.points && afx.points.length);
  if (has) t.afx = afx; else delete t.afx;
  t.source = 'human';
  return { clips: out, ok: true };
}

// ---------------------------------------------------------------------------
// THE AUDIO TRACKS — A3, A4, … under the music
// ---------------------------------------------------------------------------
// "You actually need to have multiple audio clips, like we have multiple video
// layers... you stack them on top of each other." The client half of
// `storyboard_editor.audio_tracks`: a list of tracks, each a list of strips,
// and every function here is a mirror of the server's model or a pure edit of
// it — tracks in, a NEW list out, never a mutation — so a drag can be tested
// in node and re-derived from its starting state on every pointer event.
//
// ONE RULE PER LANE, the NLE's: strips on the same track never overlap, strips
// on different tracks overlap and mix. Every edit below lands a strip on the
// nearest LEGAL second rather than refusing, because a drag that stops dead at
// a neighbour is how every timeline answers "there is something there".
//
// THE ENVELOPE IS THE SAME OBJECT a clip's sound and the bed carry (`afx`), read
// by the same `sbeAfx` / `sbeGainPoints`, drawn by the same `sbeStripWave`.
const SBE_TRACK_STRIP_MIN = 0.05;   // mirrors TRACK_STRIP_MIN
const SBE_SOUND_EXT = /\.(wav|m4a|mp3|aac|flac|aiff?|ogg|opus)$/i;
// The row under the last track — "+ Add audio track" in the gutter, a drop
// zone in the lanes. Its height rides on top of the timeline's own, see
// sbeApplyTl, so adding a track never squeezes the lanes that were there.
const SBE_TADD_H = 26;

function sbeTrackLabel(i) { return 'A' + (Math.round(sbeNum(i)) + 3); }

// A fader: 1 when absent, clamped 0..1 — the mirror of `_unit_gain`.
function sbeUnitGain(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return 1;
  const g = Number(v);
  if (!(g === g) || !isFinite(g)) return 1;
  return sbeRound(Math.max(0, Math.min(1, g)));
}
function sbeTrackGain(t) { return sbeUnitGain((t || {}).gain); }
function sbeTsGain(s) { return sbeUnitGain((s || {}).gain); }

// `{start, end, film_start, film_end, len}` — the mirror of `strip_window`.
function sbeTsWindow(s) {
  const st = sbeNum((s || {}).start), en = sbeNum((s || {}).end);
  const fs = sbeNum((s || {}).film_start);
  const n = Math.max(0, en - st);
  return { start: sbeRound(st), end: sbeRound(en), film_start: sbeRound(fs),
           film_end: sbeRound(fs + n), len: sbeRound(n) };
}

// THE ONE STRIP CURVE — the mirror of `track_strip_gain_points`: the envelope,
// times the strip's fader, times the track's. Empty is unity.
function sbeTsGainPoints(track, s) {
  const n = sbeTsWindow(s).len;
  if (n <= 0) return [];
  const g0 = sbeRound(sbeTsGain(s) * sbeTrackGain(track));
  const curve = sbeGainPoints(s || {}, n);
  if (!curve.length) {
    if (Math.abs(g0 - 1) < 1e-9) return [];
    return [[0, g0], [sbeRound(n), g0]];
  }
  return curve.map(p => [p[0], sbeRound(Math.max(0, Math.min(1, p[1] * g0)))]);
}

function sbeTsGainAt(track, s, t) {
  const c = sbeTsGainPoints(track, s);
  return c.length ? sbeRound(sbeLerpGain(c, Math.max(0, sbeNum(t)))) : 1;
}

function sbeTsCopy(tracks) { return JSON.parse(JSON.stringify(tracks || [])); }

function sbeTsTrackById(tracks, tid) {
  return (tracks || []).find(t => String(t.id) === String(tid)) || null;
}

function sbeTsFind(tracks, sid) {
  const want = String(sid || '');
  const list = tracks || [];
  for (let ti = 0; ti < list.length; ti++) {
    const ss = (list[ti] && list[ti].strips) || [];
    for (let si = 0; si < ss.length; si++) {
      if (String(ss[si].id) === want) return { track: list[ti], strip: ss[si], ti: ti, si: si };
    }
  }
  return null;
}

function sbeTsSort(track) {
  track.strips = (track.strips || []).slice()
    .sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
}

// Is [fs, fs + len) free on this track? `skip` is a strip id, or a list of
// them — the strips being moved do not collide with where they were. The
// tolerance is the server's TOUCH_TOLERANCE, so a butt join is never an overlap.
function sbeTsFits(track, fs, len, skip) {
  const a0 = sbeNum(fs), a1 = a0 + Math.max(0, sbeNum(len));
  if (a0 < -1e-9) return false;
  const except = Array.isArray(skip) ? skip.map(String)
    : ((skip === undefined || skip === null) ? [] : [String(skip)]);
  for (const s of ((track || {}).strips || [])) {
    if (except.indexOf(String(s.id)) >= 0) continue;
    const w = sbeTsWindow(s);
    if (a0 < w.film_end - SBE_SYNC_TOL && w.film_start < a1 - SBE_SYNC_TOL) return false;
  }
  return true;
}

// The legal second nearest `want`: where it was asked for when that is free,
// else butted against whichever neighbour is closer. The tail of the last
// strip is always free, so there is always an answer.
function sbeTsNearest(track, want, len, skip) {
  const w0 = Math.max(0, sbeNum(want));
  const n = Math.max(0, sbeNum(len));
  const except = Array.isArray(skip) ? skip.map(String)
    : ((skip === undefined || skip === null) ? [] : [String(skip)]);
  const cands = [w0, 0];
  for (const s of ((track || {}).strips || [])) {
    if (except.indexOf(String(s.id)) >= 0) continue;
    const w = sbeTsWindow(s);
    cands.push(w.film_end, w.film_start - n);
  }
  let best = null;
  for (const c of cands) {
    if (c < -1e-9 || !sbeTsFits(track, c, n, skip)) continue;
    if (best === null || Math.abs(c - w0) < Math.abs(best - w0) - 1e-9) best = c;
  }
  return best === null ? null : sbeRound(Math.max(0, best));
}

// The first free second at or after `from` — where a duplicate goes when the
// spot right after its original is taken.
function sbeTsNextFree(track, from, len, skip) {
  const f0 = Math.max(0, sbeNum(from));
  const cands = [f0];
  for (const s of ((track || {}).strips || [])) {
    const e = sbeTsWindow(s).film_end;
    if (e >= f0 - 1e-9) cands.push(e);
  }
  cands.sort((a, b) => a - b);
  for (const c of cands) if (sbeTsFits(track, c, len, skip)) return sbeRound(c);
  return null;
}

function sbeTsNewTrack(tracks, name) {
  const out = sbeTsCopy(tracks);
  const t = { id: 't' + sbeNewId().slice(1), strips: [] };
  if (name) t.name = String(name).slice(0, 60);
  out.push(t);
  return { tracks: out, ok: true, added: t };
}

function sbeTsRemoveTrack(tracks, tid) {
  const t = sbeTsTrackById(tracks, tid);
  if (!t) return { tracks: tracks, ok: false, why: 'gone' };
  if ((t.strips || []).some(s => s.locked === true)) {
    return { tracks: tracks, ok: false,
             why: T('editor.a_sound_on_this_track', 'a sound on this track is locked — unlock it before removing the track') };
  }
  return { tracks: sbeTsCopy(tracks).filter(x => String(x.id) !== String(tid)),
           ok: true, removed: t };
}

// Mute, level and name of one TRACK. Neutral is absent, as on the server.
function sbeTsSetTrack(tracks, tid, patch) {
  const out = sbeTsCopy(tracks);
  const t = sbeTsTrackById(out, tid);
  if (!t) return { tracks: tracks, ok: false, why: 'gone' };
  const p = patch || {};
  if ('muted' in p) { if (p.muted) t.muted = true; else delete t.muted; }
  if ('gain' in p) {
    const g = sbeUnitGain(p.gain);
    if (Math.abs(g - 1) > 1e-9) t.gain = g; else delete t.gain;
  }
  if ('name' in p) {
    const nm = String(p.name || '').trim().slice(0, 60);
    if (nm) t.name = nm; else delete t.name;
  }
  return { tracks: out, ok: true };
}

// A NEW strip onto a track. `tid` '' means the first track with room at
// `want`, 'new' means a track of its own — and when no track has room, one is
// made: a sound from the pool or a copy is never refused for want of a lane.
function sbeTsPlace(tracks, tid, strip, want) {
  let out = sbeTsCopy(tracks);
  const s = JSON.parse(JSON.stringify(strip || {}));
  const len = sbeTsWindow(s).len;
  if (len < SBE_TRACK_STRIP_MIN) {
    return { tracks: tracks, ok: false, why: T('editor.that_sound_is_too_short', 'that sound is too short to place') };
  }
  const at = Math.max(0, sbeNum(want));
  let t = null;
  if (tid && tid !== 'new') {
    t = sbeTsTrackById(out, tid);
    if (!t) return { tracks: tracks, ok: false, why: 'gone' };
    s.film_start = sbeTsNearest(t, at, len);
  } else if (tid !== 'new') {
    t = out.find(x => sbeTsFits(x, at, len)) || null;
    if (t) s.film_start = sbeRound(at);
  }
  if (!t) {
    out = sbeTsNewTrack(out).tracks;
    t = out[out.length - 1];
    s.film_start = sbeRound(at);
  }
  if (!s.id) s.id = sbeNewId();
  t.strips = (t.strips || []).concat([s]);
  sbeTsSort(t);
  return { tracks: out, ok: true, added: s, track: String(t.id) };
}

// Drag: onto `toTid` (or its own track), landing on the legal second nearest
// `want`.
function sbeTsMove(tracks, sid, toTid, want) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  if (f.strip.locked === true) return { tracks: tracks, ok: false, why: 'locked' };
  const out = sbeTsCopy(tracks);
  const g = sbeTsFind(out, sid);
  const len = sbeTsWindow(g.strip).len;
  let dest = g.track;
  if (toTid && String(toTid) !== String(g.track.id)) {
    dest = sbeTsTrackById(out, toTid);
    if (!dest) return { tracks: tracks, ok: false, why: 'gone' };
  }
  const spot = sbeTsNearest(dest, want, len, sid);
  if (spot === null) return { tracks: tracks, ok: false, why: T('editor.there_is_no_room_there', 'there is no room there') };
  g.track.strips.splice(g.si, 1);
  g.strip.film_start = spot;
  dest.strips.push(g.strip);
  sbeTsSort(dest);
  return { tracks: out, ok: true, track: String(dest.id), at: spot };
}

// Several strips by one delta, each on its own track. All or nothing: if any
// would land on a neighbour the whole slide is refused, and the drag keeps the
// last position that was legal.
function sbeTsMoveGroup(tracks, ids, delta) {
  const list = (ids || []).map(String);
  const out = sbeTsCopy(tracks);
  let d = sbeNum(delta);
  const found = [];
  for (const id of list) {
    const g = sbeTsFind(out, id);
    if (!g) return { tracks: tracks, ok: false, why: 'gone' };
    if (g.strip.locked === true) return { tracks: tracks, ok: false, why: 'locked' };
    found.push(g);
    d = Math.max(d, -sbeNum(g.strip.film_start));
  }
  for (const g of found) g.strip.film_start = sbeRound(sbeNum(g.strip.film_start) + d);
  for (const g of found) {
    const w = sbeTsWindow(g.strip);
    if (!sbeTsFits(g.track, w.film_start, w.len, list)) {
      return { tracks: tracks, ok: false, why: T('editor.there_is_no_room_there', 'there is no room there') };
    }
  }
  for (const t of out) sbeTsSort(t);
  return { tracks: out, ok: true, moved: sbeRound(d) };
}

// Trim one edge. `edge` is 'trimL' (a new in-point: the rest stays where it
// is) or 'trimR' (a new out-point). Bounded by the file's own ends and by the
// neighbours on the same track — a trim never reaches under another strip.
function sbeTsTrim(tracks, sid, edge, want) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  if (f.strip.locked === true) return { tracks: tracks, ok: false, why: 'locked' };
  const out = sbeTsCopy(tracks);
  const g = sbeTsFind(out, sid);
  const w = sbeTsWindow(g.strip);
  const others = g.track.strips.filter(x => x !== g.strip).map(sbeTsWindow);
  if (edge === 'trimL') {
    let lo = Math.max(0, w.film_start - w.start);
    for (const o of others) if (o.film_end <= w.film_start + 1e-6) lo = Math.max(lo, o.film_end);
    const hi = w.film_end - SBE_TRACK_STRIP_MIN;
    const fs = Math.max(lo, Math.min(hi, sbeNum(want)));
    g.strip.start = sbeRound(Math.max(0, w.start + (fs - w.film_start)));
    g.strip.film_start = sbeRound(fs);
  } else {
    let hi = Infinity;
    const dur = sbeNum(g.strip.duration, 0);
    if (dur > 0) hi = w.film_start + (dur - w.start);
    for (const o of others) if (o.film_start >= w.film_end - 1e-6) hi = Math.min(hi, o.film_start);
    const lo = w.film_start + SBE_TRACK_STRIP_MIN;
    const fe = Math.max(lo, Math.min(hi, sbeNum(want)));
    g.strip.end = sbeRound(w.start + (fe - w.film_start));
  }
  return { tracks: out, ok: true };
}

// Split at film second `t`. The outer fades stay on the outer ends, and the
// level points are divided at the cut with a point on each side of it, so the
// two halves play exactly the curve the whole strip did.
function sbeTsSplit(tracks, sid, t, newId) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  if (f.strip.locked === true) return { tracks: tracks, ok: false, why: 'locked' };
  const w = sbeTsWindow(f.strip);
  const off = sbeNum(t) - w.film_start;
  if (off < SBE_TRACK_STRIP_MIN || w.len - off < SBE_TRACK_STRIP_MIN) {
    return { tracks: tracks, ok: false,
             why: T('editor.the_playhead_is_not_inside', 'the playhead is not inside that sound, or is right on its edge') };
  }
  const out = sbeTsCopy(tracks);
  const g = sbeTsFind(out, sid);
  const a = g.strip;
  const b = JSON.parse(JSON.stringify(a));
  b.id = newId || sbeNewId();
  const e = sbeAfx(a, w.len);
  const mid = sbeLerpGain(e.points, off);
  const pa = e.points.filter(p => p[0] < off - 1e-6);
  const pb = e.points.filter(p => p[0] > off + 1e-6).map(p => [sbeRound(p[0] - off), p[1]]);
  if (e.points.length) { pa.push([sbeRound(off), sbeRound(mid)]); pb.unshift([0, sbeRound(mid)]); }
  a.end = sbeRound(w.start + off);
  b.start = a.end;
  b.film_start = sbeRound(w.film_start + off);
  const afxA = {}, afxB = {};
  if (e.fade_in > 1e-9) afxA.fade_in = sbeRound(Math.min(e.fade_in, off));
  if (e.fade_out > 1e-9) afxB.fade_out = sbeRound(Math.min(e.fade_out, w.len - off));
  if (pa.length) afxA.points = pa;
  if (pb.length) afxB.points = pb;
  if (Object.keys(afxA).length) a.afx = afxA; else delete a.afx;
  if (Object.keys(afxB).length) b.afx = afxB; else delete b.afx;
  g.track.strips.splice(g.si + 1, 0, b);
  return { tracks: out, ok: true, added: b };
}

function sbeTsCopyTitle(s, fallback) {
  const base = String((s || {}).title || String((s || {}).path || '').split('/').pop()
                      || fallback || 'sound').replace(/ \(copy( \d+)?\)$/, '');
  return base + ' (copy)';
}

// DUPLICATE: the same sound again, right after itself on the same track — or
// at the next free spot on it. Window, level, fades and points included.
function sbeTsDuplicate(tracks, sid) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const out = sbeTsCopy(tracks);
  const g = sbeTsFind(out, sid);
  const w = sbeTsWindow(g.strip);
  const b = JSON.parse(JSON.stringify(g.strip));
  b.id = sbeNewId();
  delete b.locked;
  b.title = sbeTsCopyTitle(g.strip);
  b.film_start = sbeTsNextFree(g.track, w.film_end, w.len);
  g.track.strips.push(b);
  sbeTsSort(g.track);
  return { tracks: out, ok: true, added: b, track: String(g.track.id) };
}

// LIFT takes the strip off and leaves the silence. RIPPLE closes the gap on
// THAT track only: the picture and every other track stay where they are.
function sbeTsDelete(tracks, sid, ripple) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  if (f.strip.locked === true) return { tracks: tracks, ok: false, why: 'locked' };
  const out = sbeTsCopy(tracks);
  const g = sbeTsFind(out, sid);
  const w = sbeTsWindow(g.strip);
  g.track.strips.splice(g.si, 1);
  if (ripple) {
    for (const s of g.track.strips) {
      const sw = sbeTsWindow(s);
      if (sw.film_start < w.film_end - 1e-6) continue;
      if (s.locked === true) {
        return { tracks: tracks, ok: false,
                 why: T('editor.a_locked_sound_after_it', 'a locked sound after it on the same track cannot slide — unlock it, or use Lift') };
      }
      s.film_start = sbeRound(Math.max(0, sw.film_start - w.len));
    }
  }
  return { tracks: out, ok: true, removed: g.strip };
}

// The strip's own switches and fader, and its envelope. Neutral is absent.
function sbeTsSetStrip(tracks, sid, patch) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const p = patch || {};
  if (f.strip.locked === true && !('locked' in p) && !('muted' in p)) {
    return { tracks: tracks, ok: false, why: 'locked' };
  }
  const out = sbeTsCopy(tracks);
  const s = sbeTsFind(out, sid).strip;
  if ('muted' in p) { if (p.muted) s.muted = true; else delete s.muted; }
  if ('locked' in p) { if (p.locked) s.locked = true; else delete s.locked; }
  if ('gain' in p) {
    const g = sbeUnitGain(p.gain);
    if (Math.abs(g - 1) > 1e-9) s.gain = g; else delete s.gain;
  }
  if ('afx' in p) {
    const a = p.afx || {};
    const has = a.fade_in > 1e-9 || a.fade_out > 1e-9 || (a.points && a.points.length);
    if (has) s.afx = a; else delete s.afx;
  }
  return { tracks: out, ok: true };
}

function sbeTsSetFade(tracks, sid, edge, seconds) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const n = sbeTsWindow(f.strip).len;
  const key = (edge === 'out') ? 'fade_out' : 'fade_in';
  const afx = Object.assign({}, f.strip.afx || {});
  const want = Math.max(0, Math.min(n, sbeNum(seconds)));
  if (want > 1e-9) afx[key] = sbeRound(want); else delete afx[key];
  return sbeTsSetStrip(tracks, sid, { afx: afx });
}

function sbeTsPointsWrite(tracks, sid, pts) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const n = sbeTsWindow(f.strip).len;
  const afx = Object.assign({}, f.strip.afx || {});
  const kept = (pts || []).slice().sort((x, y) => x[0] - y[0])
    .map(pr => [sbeRound(Math.max(0, Math.min(n, pr[0]))),
                sbeRound(Math.max(0, Math.min(1, pr[1])))]);
  if (kept.length) afx.points = kept; else delete afx.points;
  return sbeTsSetStrip(tracks, sid, { afx: afx });
}

function sbeTsAddKeyframe(tracks, sid, t, gain) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const n = sbeTsWindow(f.strip).len;
  const at = Math.max(0, Math.min(n, sbeNum(t)));
  const pts = sbeAfx(f.strip, n).points.slice();
  for (const pr of pts) {
    if (Math.abs(pr[0] - at) < 1e-3) {
      return { tracks: tracks, ok: false, why: 'there is already a point here' };
    }
  }
  pts.push([at, Math.max(0, Math.min(1, sbeNum(gain, 1)))]);
  return sbeTsPointsWrite(tracks, sid, pts);
}

function sbeTsMoveKeyframe(tracks, sid, index, t, gain) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const n = sbeTsWindow(f.strip).len;
  const pts = sbeAfx(f.strip, n).points.slice();
  if (!pts.length) return { tracks: tracks, ok: false, why: 'gone' };
  const i = Math.max(0, Math.min(pts.length - 1, sbeNum(index)));
  pts[i] = [Math.max(0, Math.min(n, sbeNum(t))), Math.max(0, Math.min(1, sbeNum(gain)))];
  return sbeTsPointsWrite(tracks, sid, pts);
}

function sbeTsDeleteKeyframe(tracks, sid, index) {
  const f = sbeTsFind(tracks, sid);
  if (!f) return { tracks: tracks, ok: false, why: 'gone' };
  const pts = sbeAfx(f.strip, sbeTsWindow(f.strip).len).points.slice();
  const i = sbeNum(index, -1);
  if (i < 0 || i >= pts.length) return { tracks: tracks, ok: false, why: 'gone' };
  pts.splice(i, 1);
  return sbeTsPointsWrite(tracks, sid, pts);
}

// EVERY TRACK STRIP AUDIBLE AT FILM SECOND `t`, as the strip player wants it:
// the source second, and the volume the render's curve has there. The mirror
// of `sbeStripsAt`, for the lanes a clip does not own.
function sbeTsAt(tracks, t) {
  const now = sbeNum(t);
  const out = [];
  for (const tr of (tracks || [])) {
    if (tr.muted === true) continue;
    for (const s of (tr.strips || [])) {
      if (s.muted === true || !s.path) continue;
      const w = sbeTsWindow(s);
      if (now < w.film_start - 1e-6 || now >= w.film_end) continue;
      out.push({ id: 'ts:' + s.id, path: String(s.path),
                 at: sbeRound(w.start + (now - w.film_start)),
                 from: w.film_start, to: w.film_end, speed: 1,
                 vol: sbeTsGainAt(tr, s, now - w.film_start) });
    }
  }
  return out;
}

// What a track strip's edge clicks onto: the cuts (the same list a clip's
// sound snaps to), every other strip's ends on every track, and every clip
// strip's ends on A1. The beat grid is added by the drag, near the pointer.
function sbeTsSnaps(tracks, clips, skip) {
  const out = sbeMusicSnaps(clips);
  for (const t of (tracks || [])) {
    for (const s of (t.strips || [])) {
      if (skip !== undefined && String(s.id) === String(skip)) continue;
      const w = sbeTsWindow(s);
      out.push(w.film_start, w.film_end);
    }
  }
  for (const c of (clips || [])) {
    if (sbeKind(c) !== 'video') continue;
    const w = sbeClipAudio(c);
    out.push(sbeRound(w.film_start), sbeRound(w.film_start + w.len));
  }
  return out;
}

// A1 → a strip. The clip's own sound, window and envelope, placed right after
// where it plays. Refused, with the reason, for a clip that has none, and for
// a retimed one: a track strip plays at 1x.
function sbeTsFromClip(c) {
  if (!c || sbeKind(c) !== 'video') return { why: T('editor.only_a_video_clip_has_5', 'Only a video clip has sound of its own to copy.') };
  if (c.has_audio === false) return { why: T('editor.this_clip_has_no_sound_2', 'This clip has no sound of its own to copy.') };
  const w = sbeClipAudio(c);
  if (Math.abs(w.speed - 1) > 1e-9) {
    return { why: T('editor.this_clip_plays_at', 'This clip plays at ') + w.speed + T('editor.x_and_a_sound_on', 'x and a sound on an audio track plays at 1x — ')
                  + T('editor.set_the_clip_back_to', 'set the clip back to 1x to copy its sound.') };
  }
  const s = { id: sbeNewId(), path: String(c.path || ''), start: w.start, end: w.end,
              film_start: sbeRound(w.film_start + w.len),
              title: sbeTsCopyTitle({ title: c.title, path: c.path }, T('editor.clip_sound', 'clip sound')) };
  if (sbeNum(c.duration, 0) > 0) s.duration = sbeNum(c.duration);
  const e = sbeAfx(c, w.len);
  const afx = {};
  if (e.fade_in > 1e-9) afx.fade_in = e.fade_in;
  if (e.fade_out > 1e-9) afx.fade_out = e.fade_out;
  if (e.points.length) afx.points = e.points;
  if (Object.keys(afx).length) s.afx = afx;
  if (sbeClipMuted(c)) s.muted = true;
  return { strip: s };
}

// A2 → a strip. The played window of the soundtrack, its envelope and its
// fader (the duck is a relationship with A1, not a property of the sound, so
// it does not travel). A2 holds ONE strip, so the copy is always a track's.
function sbeTsFromBed(audio, peaksDur) {
  const a = audio || {};
  if (!a.path) return { why: T('editor.there_is_no_soundtrack_on', 'There is no soundtrack on A2 to copy.') };
  const w = sbeMusicWindow(a, peaksDur);
  if (w.film_end === null || w.tail === null) {
    return { why: T('editor.the_soundtrack_s_length_is', 'The soundtrack\'s length is not known yet — press Prepare in the A2 head\'s ▾ first.') };
  }
  const len = sbeRound(w.tail - w.head);
  if (len < SBE_TRACK_STRIP_MIN) return { why: T('editor.the_soundtrack_is_trimmed_to', 'The soundtrack is trimmed to nothing.') };
  const s = { id: sbeNewId(), path: String(a.path), start: w.head, end: w.tail,
              film_start: sbeRound(w.film_start + len),
              title: sbeTsCopyTitle({ path: a.path }, 'music') };
  if (w.duration > 0) s.duration = sbeRound(w.duration);
  const e = sbeAfx(a, len);
  const afx = {};
  if (e.fade_in > 1e-9) afx.fade_in = e.fade_in;
  if (e.fade_out > 1e-9) afx.fade_out = e.fade_out;
  if (e.points.length) afx.points = e.points;
  if (Object.keys(afx).length) s.afx = afx;
  const g = sbeAudioMix(a).bed_gain;
  if (Math.abs(g - 1) > 1e-9) s.gain = g;
  return { strip: s };
}

// The tracks as the save payload carries them: client bookkeeping stripped,
// numbers rounded. An empty list is sent as no key at all (see sbeSaveBody).
function sbeTsClean(tracks) {
  return (tracks || []).map(t => {
    const o = {};
    for (const k of Object.keys(t || {})) if (k.charAt(0) !== '_') o[k] = t[k];
    o.strips = ((t || {}).strips || []).map(s => {
      const x = {};
      for (const k of Object.keys(s || {})) if (k.charAt(0) !== '_') x[k] = s[k];
      x.start = sbeRound(x.start); x.end = sbeRound(x.end);
      x.film_start = sbeRound(x.film_start);
      return x;
    });
    return o;
  });
}

// ---- the selection, on the tracks ----------------------------------------
// `SBE.sel` names the PRIMARY the way '@music' already does: '@ts:<strip id>'.
// `SBE.tsSet` is every selected strip and always holds the primary. Anything
// that points `SBE.sel` at a clip — every existing click path — therefore
// ends the strip selection without having to know it exists.
function sbeTsSelIds() {
  const sel = String(SBE.sel || '');
  if (sel.indexOf('@ts:') !== 0) return [];
  const primary = sel.slice(4);
  const live = {};
  for (const t of (SBE.tracks || [])) for (const s of (t.strips || [])) live[String(s.id)] = true;
  if (!live[primary]) return [];
  let set = (SBE.tsSet || []).map(String).filter(id => live[id]);
  if (set.indexOf(primary) < 0) set = [primary];
  SBE.tsSet = set;
  return set.slice();
}

function sbeTsSelectOne(sid) {
  SBE.sel = '@ts:' + String(sid);
  SBE.tsSet = [String(sid)];
  SBE.selSet = []; SBE.ovSel = ''; SBE.txSel = ''; SBE.selLane = '';
}

function sbeTsSelectToggle(sid) {
  const want = String(sid);
  const set = sbeTsSelIds();
  if (!set.length) { sbeTsSelectOne(want); return; }
  const i = set.indexOf(want);
  if (i < 0) { set.push(want); SBE.sel = '@ts:' + want; }
  else if (set.length > 1) {
    set.splice(i, 1);
    if (SBE.sel === '@ts:' + want) SBE.sel = '@ts:' + set[0];
  } else return;
  SBE.tsSet = set;
}

// THE DOOR every track edit goes through, the same shape `sbeMutateEach` has:
// one undo step for one gesture however many strips it touched, a refusal on
// one strip reported and the rest done, and the model's pure answers adopted
// only when something landed. Returns the list of answers, or false.
function sbeTsMutateEach(ids, fn) {
  const list = (ids || []).slice();
  if (!list.length) return false;
  const before = sbeSnapshot();
  let tracks = SBE.tracks || [];
  const why = [];
  const done = [];
  for (const id of list) {
    const r = fn(tracks, id);
    if (!r || r.ok === false) { if (r && r.why) why.push(String(r.why)); continue; }
    tracks = r.tracks;
    done.push(r);
  }
  const say = (w) => (w === 'locked' ? T('editor.that_sound_is_locked', 'That sound is locked.') : w);
  if (!done.length) {
    phosToast(say(why[0] || 'Nothing on this selection could take that.'), {});
    return false;
  }
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.tracks = tracks;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  if (why.length) {
    phosToast(why.length + ' of ' + list.length + T('editor.were_left_as_they_were', ' were left as they were — ')
              + say(why[0]), { duration: 6000 });
  }
  sbePaint();
  sbeQueueSave();
  return done;
}

function sbeTsMutate(fn) {
  const r = sbeTsMutateEach(['*'], (ts) => fn(ts));
  return r ? r[0] : false;
}

// ---- THE OVERLAY LANE'S MODEL -------------------------------------------
// Overlays do NOT ripple. A card is placed where somebody wants it in the
// finished film, so moving one moves one, and trimming one changes only its
// own window — the picture underneath is not consulted and does not shift.
function sbeOvKind(o) {
  const k = String((o || {}).kind || '').toLowerCase();
  if (k === 'still' || k === 'video' || k === 'text') return k;
  return /\.(png|webp|tiff?)$/i.test(String((o || {}).path || ''))
    ? 'still' : 'video';
}

// A TITLE IS AN OVERLAY WHOSE PIXELS ARE DRAWN. The mirror of
// `overlay_text()`: the same defaults, the same clamps, so the card the stage
// paints and the card the render rasterises are the same card. `font_size`
// is px at a 1080-high frame; `x`/`y` are fractions of the frame.
const SBE_TEXT_DEFAULTS = { font_size: 64, color: '#ffffff', align: 'center',
                            x: 0.5, y: 0.5, box: false, box_color: '#000000',
                            box_opacity: 0.5 };
const SBE_TEXT_REF_H = 1080;
const SBE_TEXT_MAX = 400;
function sbeHexColour(v, d) {
  let s = String(v || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + s.slice(1).split('').map(ch => ch + ch).join('');
  return /^#[0-9a-f]{6}$/.test(s) ? s : d;
}
function sbeOvText(o) {
  const it = o || {};
  const raw = (it.style && typeof it.style === 'object') ? it.style : {};
  const d = SBE_TEXT_DEFAULTS;
  const size = Math.max(8, Math.min(400, sbeNum(raw.font_size, d.font_size) || d.font_size));
  let align = String(raw.align || d.align).toLowerCase();
  if (align !== 'left' && align !== 'center' && align !== 'right') align = d.align;
  const clamp01 = (v, dv) => Math.max(0, Math.min(1, sbeNum(v, dv)));
  return {
    text: String(it.text || '').replace(/\r\n?/g, '\n').slice(0, SBE_TEXT_MAX),
    style: {
      font_size: sbeRound(size), color: sbeHexColour(raw.color, d.color),
      align: align, x: sbeRound(clamp01(raw.x, d.x)), y: sbeRound(clamp01(raw.y, d.y)),
      box: raw.box === true, box_color: sbeHexColour(raw.box_color, d.box_color),
      box_opacity: sbeRound(clamp01(raw.box_opacity, d.box_opacity)),
    },
  };
}

// TWO LAYERS ON THE OVERLAY LANE (2 Nov): pictures (stills, videos) and
// titles. A title may sit over a picture overlay — a logo bug that runs the
// whole film is exactly where a title has to go — but two pictures, or two
// titles, still never share a second. Before this, Add title on SUNDAY MASS
// (a spinning mark over all 63 s) landed the title AFTER the film's last
// frame, where nothing shows it, and said nothing.
function sbeOvLayerOf(o) { return sbeOvKind(o) === 'text' ? 'text' : 'media'; }

// `layer` narrows the lookup to 'text' or 'media'; absent is either (the
// first one in film order, the old behaviour).
function sbeOvAt(overlays, t, layer) {
  const now = sbeNum(t);
  for (const o of overlays || []) {
    if (layer && sbeOvLayerOf(o) !== layer) continue;
    if (now >= sbeNum(o.film_start) - 1e-6 && now < sbeNum(o.film_end)) return o;
  }
  return null;
}

function sbeOvById(overlays, id) {
  for (const o of overlays || []) if (o.id === id) return o;
  return null;
}

// ONE LANE PER LAYER, so a move that would land on top of another card is
// refused rather than silently stacked — the same rule the picture lane lives
// by. `layer` ('text' | 'media') limits the check to that layer; a title over
// a picture overlay is not a collision. Absent checks every overlay.
function sbeOvFits(overlays, id, fs, fe, layer) {
  for (const o of overlays || []) {
    if (o.id === id) continue;
    if (layer && sbeOvLayerOf(o) !== layer) continue;
    if (fs < sbeNum(o.film_end) - 1e-6 && fe > sbeNum(o.film_start) + 1e-6) {
      return false;
    }
  }
  return true;
}

function sbeOvMove(overlays, id, filmStart) {
  const o = sbeOvById(overlays, id);
  if (!o) return { overlays: overlays, ok: false, why: 'gone' };
  if (o.locked) return { overlays: overlays, ok: false, why: 'locked' };
  const len = Math.max(SBE_MIN_CLIP, sbeNum(o.film_end) - sbeNum(o.film_start));
  const fs = Math.max(0, sbeNum(filmStart));
  if (!sbeOvFits(overlays, id, fs, fs + len, sbeOvLayerOf(o))) {
    return { overlays: overlays, ok: false,
             why: T('editor.another_overlay_is_already_there', 'another overlay is already there') };
  }
  const out = overlays.map(x => Object.assign({}, x));
  const t = sbeOvById(out, id);
  t.film_start = sbeRound(fs);
  t.film_end = sbeRound(fs + len);
  if (sbeOvKind(t) === 'still') { t.start = 0; t.end = sbeRound(len); }
  t.source = 'human';
  return { overlays: out, ok: true };
}

function sbeOvTrim(overlays, id, edge, filmTime) {
  const o = sbeOvById(overlays, id);
  if (!o) return { overlays: overlays, ok: false, why: 'gone' };
  if (o.locked) return { overlays: overlays, ok: false, why: 'locked' };
  let fs = sbeNum(o.film_start), fe = sbeNum(o.film_end);
  if (edge === 'l') fs = Math.min(fe - SBE_MIN_CLIP, Math.max(0, sbeNum(filmTime)));
  else fe = Math.max(fs + SBE_MIN_CLIP, sbeNum(filmTime));
  if (!sbeOvFits(overlays, id, fs, fe, sbeOvLayerOf(o))) {
    return { overlays: overlays, ok: false, why: T('editor.another_overlay_is_there', 'another overlay is there') };
  }
  const out = overlays.map(x => Object.assign({}, x));
  const t = sbeOvById(out, id);
  t.film_start = sbeRound(fs);
  t.film_end = sbeRound(fe);
  // A STILL IS ITS SLOT, the same synthesis a still clip gets — which is why
  // a card is resized by dragging its edges and nothing else.
  if (sbeOvKind(t) === 'still') { t.start = 0; t.end = sbeRound(fe - fs); }
  t.source = 'human';
  return { overlays: out, ok: true };
}

function sbeOvAdd(overlays, item, filmStart) {
  const dur = Math.max(SBE_MIN_CLIP, sbeNum(item.duration_s, 0) || 3);
  let fs = Math.max(0, sbeNum(filmStart));
  const layer = (item.kind === 'text') ? 'text' : 'media';
  // Land somewhere free rather than refusing: a card dropped onto another
  // card OF ITS OWN LAYER means "after it". A title over a picture overlay
  // stays where it was asked for.
  for (let i = 0; i < (overlays || []).length + 1; i++) {
    if (sbeOvFits(overlays, null, fs, fs + dur, layer)) break;
    let push = fs;
    for (const o of overlays) {
      if (sbeOvLayerOf(o) !== layer) continue;
      if (fs < sbeNum(o.film_end) - 1e-6 && fs + dur > sbeNum(o.film_start) + 1e-6) {
        push = Math.max(push, sbeNum(o.film_end));
      }
    }
    fs = push;
  }
  const kind = (item.kind === 'text') ? 'text'
    : (item.kind === 'still'
       // JPEG/BMP/GIF are stills too. They used to fall through to `video`,
       // so the stage tried to play a JPEG in a <video> element.
       || /\.(png|webp|tiff?|jpe?g|bmp|gif)$/i.test(String(item.path || ''))
       ? 'still' : 'video');
  const o = {
    id: sbeNewId(), kind: kind,
    path: (kind === 'text') ? null : item.path, title: item.title || '',
    start: 0, end: sbeRound(dur),
    film_start: sbeRound(fs), film_end: sbeRound(fs + dur),
    source: 'human', locked: false,
  };
  if (kind === 'text') {
    o.text = String(item.text || 'Title');
    if (item.style && typeof item.style === 'object') o.style = Object.assign({}, item.style);
  }
  return { overlays: (overlays || []).concat([o]), ok: true, added: o };
}

function sbeOvDelete(overlays, id) {
  const o = sbeOvById(overlays, id);
  if (!o) return { overlays: overlays, ok: false, why: 'gone' };
  if (o.locked) return { overlays: overlays, ok: false, why: 'locked' };
  // NOT A RIPPLE. Removing a card must not move the picture under it, nor the
  // next card: the lane is a set of placements, not a queue.
  return { overlays: (overlays || []).filter(x => x.id !== id), ok: true };
}

// ---------------------------------------------------------------------------
// TRANSITIONS — a typed object that OWNS A BOUNDARY, never an overlap
// ---------------------------------------------------------------------------
// The mirror of `resolve_transitions()`. A transition names the OUTGOING clip
// and sits on the cut between it and its successor; the clips' own slots do
// not move, and the render builds the overlap from SOURCE HANDLES — half the
// duration of extra tail past the out-point, half of extra head before the
// in-point. So the one thing the client has to know, and say, is whether
// those handles exist. `sbeTxResolve` answers per boundary, with the same
// sentence the server's validator would refuse the save with.
const SBE_TX_KINDS = ['dissolve', 'fade_black'];
const SBE_TX_MIN = 1 / 24;
const SBE_TX_MAX = 2.0;
const SBE_TX_LABELS = { dissolve: T('editor.dissolve', 'Dissolve'), fade_black: T('editor.fade_through_black', 'Fade through black') };

function sbeTxById(txs, id) {
  for (const t of txs || []) if (t.id === id) return t;
  return null;
}
function sbeTxAfter(txs, clipId) {
  for (const t of txs || []) if (t.after_clip === clipId) return t;
  return null;
}
function sbeTxDuration(row, outLen, inLen, fps) {
  const d0 = sbeNum((row || {}).duration);
  if (d0 <= 0) return 0;
  const d = Math.max(0, Math.min(d0, SBE_TX_MAX, 0.5 * Math.max(0, Math.min(outLen, inLen))));
  const f = Math.max(1, sbeNum(fps, 24) || 24);
  // EVEN FRAMES — half a side each — the same rule `transition_duration`
  // applies, so the number the inspector shows is the number the film gets.
  const frames = 2 * Math.round(d * f / 2);
  return sbeRound(frames / f);
}
function sbeTxSpare(c, side) {
  if (sbeKind(c) !== 'video') return Infinity;
  if (side === 'head') return Math.max(0, sbeNum(c.start));
  const dur = sbeNum(c.duration, 0);
  if (!(dur > 0)) return null;
  return Math.max(0, dur - sbeNum(c.end));
}
function sbeTxResolve(clips, txs, fps) {
  const order = (clips || []).slice().sort((a, b) =>
    (sbeNum(a.film_start) - sbeNum(b.film_start)) || String(a.path).localeCompare(String(b.path)));
  const pos = {};
  order.forEach((c, k) => { pos[c.id] = k; });
  const seen = {};
  const out = [];
  (txs || []).forEach((row, n) => {
    const label = 'transition ' + (n + 1);
    const res = { id: row.id, after_clip: String(row.after_clip || ''), before_clip: '',
                  kind: String(row.kind || '').toLowerCase(), duration: 0, half: 0,
                  at: 0, problem: null };
    const fail = (code, message) => { res.problem = { code: code, message: message }; out.push(res); };
    const k = pos[res.after_clip];
    if (k === undefined) { fail('transition_unknown_clip', label + T('editor.names_no_clip_on_this', ': names no clip on this timeline')); return; }
    const a = order[k];
    if (k + 1 >= order.length) { fail('transition_last_clip', T('editor.this_is_the_last_clip', 'this is the last clip — there is nothing after it to dissolve into')); return; }
    const b = order[k + 1];
    res.before_clip = b.id;
    res.at = sbeRound(sbeNum(a.film_end));
    if (seen[res.after_clip]) { fail('transition_duplicate_boundary', T('editor.this_cut_already_has_a', 'this cut already has a transition — one per boundary')); return; }
    seen[res.after_clip] = true;
    if (SBE_TX_KINDS.indexOf(res.kind) < 0) { fail('transition_kind', label + T('editor.unknown_kind', ': unknown kind ') + res.kind); return; }
    if (!(sbeNum(row.duration) > 0)) { fail('transition_duration', T('editor.the_duration_must_be_above', 'the duration must be above 0 s')); return; }
    const d = sbeTxDuration(row, sbeLen(a), sbeLen(b), fps);
    if (d < SBE_TX_MIN - 1e-9) { fail('transition_duration', T('editor.these_two_clips_are_too', 'these two clips are too short to carry a transition between them')); return; }
    res.duration = d;
    res.half = sbeRound(d / 2);
    const word = res.kind.replace('_', ' ');
    const needOut = res.half * sbeSpeed(a), needIn = res.half * sbeSpeed(b);
    const short = [];
    const tail = sbeTxSpare(a, 'tail');
    if (tail === null) short.push(T('editor.the_source_length_of_the', 'the source length of the outgoing clip is not known — run Prepare so the panel can measure it'));
    else if (tail + 1e-6 < needOut) short.push(T('editor.the_outgoing_clip_has_only', 'the outgoing clip has only ') + tail.toFixed(2) + 's beyond its out-point and the ' + word + ' needs ' + needOut.toFixed(2) + T('editor.s_there_trim_its_tail', 's there — trim its tail in or shorten the transition'));
    const head = sbeTxSpare(b, 'head');
    if (head !== null && head + 1e-6 < needIn) short.push(T('editor.the_incoming_clip_has_only', 'the incoming clip has only ') + head.toFixed(2) + 's before its in-point and the ' + word + ' needs ' + needIn.toFixed(2) + T('editor.s_there_trim_its_head', 's there — trim its head in or shorten the transition'));
    if (short.length) { fail('transition_no_handles', short.join('; ')); return; }
    out.push(res);
  });
  return out;
}
// The half-durations a clip's two ends give to transitions, for the preview.
function sbeTxEdges(clips, txs, clipId, fps) {
  const e = { head: 0, tail: 0 };
  for (const r of sbeTxResolve(clips, txs, fps)) {
    if (r.problem) continue;
    if (r.after_clip === clipId) e.tail = r.half;
    if (r.before_clip === clipId) e.head = r.half;
  }
  return e;
}
function sbeTxSet(txs, afterId, kind, duration) {
  const out = (txs || []).map(t => Object.assign({}, t));
  let t = sbeTxAfter(out, afterId);
  if (!t) { t = { id: sbeNewId(), after_clip: afterId }; out.push(t); }
  t.kind = (SBE_TX_KINDS.indexOf(kind) >= 0) ? kind : 'dissolve';
  t.duration = sbeRound(Math.max(SBE_TX_MIN, Math.min(SBE_TX_MAX, sbeNum(duration, 0.5) || 0.5)));
  return { transitions: out, ok: true, transition: t };
}
function sbeTxDelete(txs, afterId) {
  const t = sbeTxAfter(txs, afterId);
  if (!t) return { transitions: txs, ok: false, why: 'gone' };
  return { transitions: (txs || []).filter(x => x.after_clip !== afterId), ok: true };
}
// Drops what no longer owns a boundary: a clip that left, or one that became
// the last clip.
function sbeTxPrune(txs, clips) {
  const order = (clips || []).slice().sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
  const ok = {};
  order.forEach((c, k) => { if (k + 1 < order.length) ok[c.id] = true; });
  const seen = {};
  return (txs || []).filter(t => {
    if (!ok[t.after_clip] || seen[t.after_clip]) return false;
    seen[t.after_clip] = true;
    return true;
  });
}
function sbeTxRepoint(txs, fromId, toId) {
  return (txs || []).map(t => (t.after_clip === fromId)
    ? Object.assign({}, t, { after_clip: toId }) : Object.assign({}, t));
}
// The lane's own door, the same shape as `sbeOvMutate`.
function sbeTxMutate(fn) {
  const before = sbeSnapshot();
  const res = fn(SBE.transitions || []);
  if (!res || res.ok === false) {
    if (res && res.why) phosToast(res.why, {});
    return false;
  }
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.transitions = res.transitions;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
  return res;
}
function sbeTxCommit(kind, duration) {
  if (!SBE.txSel) return;
  sbeBlurControl();
  const after = SBE.txSel;
  if (!kind || kind === 'none') { sbeTxRemoveSel(); return; }
  sbeTxMutate(ts => sbeTxSet(ts, after, kind, duration));
}
function sbeTxRemoveSel() {
  if (!SBE.txSel) return;
  const after = SBE.txSel;
  if (!sbeTxAfter(SBE.transitions, after)) { sbePaint(); return; }
  sbeTxMutate(ts => sbeTxDelete(ts, after));
}

function sbeStripOwned(c) {
  if (sbeKind(c) !== 'video') return false;
  if (sbeClipMuted(c)) return false;            // muted plays from nowhere
  return !!sbeClipAudio(c).split;
}

function sbePictureCarriesSound(c) {
  return sbeKind(c) === 'video' && !sbeClipMuted(c) && !sbeClipAudio(c).split;
}

// EVERY STRIP AUDIBLE AT FILM SECOND `t`, and the SOURCE second each one is
// at. More than one is the normal case across a split edit — a J-cut is two
// sounds overlapping by construction — so this returns a list and the player
// gives each a voice of its own. The render's concat lane resolves the same
// overlap by trimming the outgoing tail; here they simply sum, which is what
// the person cutting needs to hear.
function sbeStripsAt(clips, t) {
  const now = sbeNum(t);
  const out = [];
  for (const c of clips || []) {
    if (!sbeStripOwned(c)) continue;
    const w = sbeClipAudio(c);
    const from = w.film_start, to = sbeRound(w.film_start + w.len);
    if (now < from - 1e-6 || now >= to) continue;
    out.push({ id: c.id, path: c.path || '',
               at: sbeRound(w.start + (now - from) * w.speed),
               from: from, to: to });
  }
  out.sort((a, b) => (a.from - b.from) || String(a.id).localeCompare(String(b.id)));
  return out;
}

function sbeClipAt(clips, t) {
  for (const c of clips || []) {
    if (t >= sbeNum(c.film_start) && t < sbeNum(c.film_end)) return c;
  }
  return null;
}

// The holes, recomputed locally while dragging. The server reports the same
// list on every read (edit_gaps); this is the live copy so the track does not
// have to round-trip to draw a hole the user just opened.
// HALF A FRAME AT THIS SEQUENCE'S RATE, and it used to be the literal 1/48 —
// which is half a frame at 24 fps and the wrong number at any other. It is
// also why the header said "1 hole · 0.02s" over a film with three holes in
// it: two were under half a frame, so this list did not contain them and
// nothing else was counting. Sub-frame holes cannot exist any more (they are
// closed on load and unreachable by a drag), so what this threshold means now
// is "shorter than half a frame is float noise" — which is the only thing it
// can honestly mean once every hole is a whole number of frames.
function sbeHoles(clips, tolerance) {
  const tol = (tolerance === undefined) ? 0.5 / sbeFps() : tolerance;
  const spans = (clips || []).filter(c => sbeNum(c.film_end) > sbeNum(c.film_start))
    .map(c => [sbeNum(c.film_start), sbeNum(c.film_end)])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  let cursor = 0;
  for (const s of spans) {
    if (s[0] - cursor > tol) {
      out.push({ film_start: sbeRound(cursor), film_end: sbeRound(s[0]),
                 duration: sbeRound(s[0] - cursor) });
    }
    cursor = Math.max(cursor, s[1]);
  }
  return out;
}

// THE BEAT GRID, AND THE PROMISE NOT TO EXTRAPOLATE IT.
//
// beat_map() fits ONE constant tempo across a SPAN, because real tracks drift
// and a grid fitted over eight minutes is wrong at both ends. Beats outside
// that span do not exist — asking for one gets "no beat here" from the server,
// and inventing one here would put a confident wrong line under someone's cut.
function sbeBeatGrid(beats, from, to, offset) {
  if (!beats) return [];
  const off = sbeNum(offset);
  const span = Array.isArray(beats.span) ? beats.span : null;
  const lo = span ? sbeNum(span[0]) : -Infinity;
  const hi = span ? sbeNum(span[1]) : Infinity;
  const downs = {};
  for (const d of (beats.downbeats || [])) downs[sbeRound(d)] = true;
  const out = [];
  for (const b of (beats.beats || [])) {
    const t = sbeNum(b);
    if (t < lo - 1e-6 || t > hi + 1e-6) continue;       // never past the fit
    const film = sbeRound(t - off);
    if (film < from - 1e-6 || film > to + 1e-6) continue;
    out.push({ t: film, down: !!downs[sbeRound(t)] });
  }
  // A downbeat the beat list does not carry is still a downbeat.
  for (const d of (beats.downbeats || [])) {
    const t = sbeNum(d);
    if (t < lo - 1e-6 || t > hi + 1e-6) continue;
    const film = sbeRound(t - off);
    if (film < from - 1e-6 || film > to + 1e-6) continue;
    if (!out.some(x => Math.abs(x.t - film) < 1e-6)) out.push({ t: film, down: true });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

function sbeGridIsAGuess(beats) {
  return !!beats && sbeNum(beats.confidence, 1) < SBE_GUESS_CONFIDENCE;
}

// Nearest beat within `tol` seconds, downbeats winning ties. `enabled` false
// (the checkbox off, or Alt held) returns t untouched — the override has to be
// a straight bypass or it is not an override.
function sbeSnapTime(t, beats, tol, enabled, offset) {
  if (!enabled || !beats) return sbeRound(t);
  const grid = sbeBeatGrid(beats, t - tol, t + tol, offset);
  if (!grid.length) return sbeRound(t);
  let best = null, dist = Infinity;
  for (const g of grid) {
    const d = Math.abs(g.t - t);
    if (d > tol) continue;
    if (d < dist - 1e-9 || (Math.abs(d - dist) < 1e-9 && g.down && (!best || !best.down))) {
      dist = d; best = g;
    }
  }
  return best ? sbeRound(best.t) : sbeRound(t);
}

// ---- the four edits -------------------------------------------------------
// Each takes the clip array and returns {clips, ok, why}. None of them touches
// a locked clip, and every one of them stamps source:'human' — a promise the
// server keeps in the other direction: a later re-plan can leave a human's cut
// alone precisely because it is labelled.
function sbeById(clips, id) {
  for (const c of clips || []) if (c.id === id) return c;
  return null;
}

// HOW A DRAG BEHAVES — the NLE contract, 2026-09-05.
// Premiere, Resolve and After Effects all agree on two defaults, and the owner
// asked for exactly them: dragging a clip's BODY moves that clip and nothing
// else (it slides in the room between its neighbours and stops at them), and
// pulling an EDGE changes that clip's length and leaves everything after it
// where it was — a hole opens or closes, the rest of the film does not move.
// The old behaviour, where every gesture repacked the sequence and slid the
// whole tail, is what those programs call a RIPPLE, and it is still here as a
// modifier: hold ⌘ (or Ctrl) while dragging. Shift still reorders.
function sbeMoveTo(clips, id, filmStart, opts) {
  const ripple = !!(opts && opts.ripple);
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const len = sbeLen(c);
  const want0 = Math.max(0, sbeNum(filmStart));
  if (!ripple) {
    // Between its neighbours, and the neighbours stay put: this clip's own
    // gap sets where it lands, the next clip's gap is corrected by the same
    // amount so its film position does not change.
    const mark = sbeSyncMark(clips);
    const i = clips.indexOf(c);
    const prev = i > 0 ? clips[i - 1] : null;
    const next = (i + 1 < clips.length) ? clips[i + 1] : null;
    const floor = prev ? sbeNum(prev.film_end) : 0;
    const ceil = next ? sbeNum(next.film_start) - len : Infinity;
    if (ceil < floor - 1e-9) return { clips: clips, ok: false, why: 'tight' };
    const want = Math.max(floor, Math.min(ceil, want0));
    const nextStart = next ? sbeNum(next.film_start) : null;
    c._gap = Math.max(0, sbeRound(want - floor));
    if (next && !next.locked) next._gap = Math.max(0, sbeRound(nextStart - (want + len)));
    sbeLayout(clips);
    sbeSyncCarry(clips, mark, [id]);
    c.source = 'human';
    return { clips: clips, ok: true };
  }
  const want = want0;
  const centre = want + len / 2;
  const mark = sbeSyncMark(clips);
  const rest = clips.filter(x => x !== c);
  let idx = 0;
  for (const x of rest) {
    if (sbeNum(x.film_start) + sbeLen(x) / 2 < centre) idx++; else break;
  }
  rest.splice(idx, 0, c);
  c._gap = 0;
  sbeLayout(rest);                       // where would it land packed tight?
  const prev = rest[rest.indexOf(c) - 1];
  const floor = prev ? sbeNum(prev.film_end) : 0;
  // `tight`: a reorder of a film cut end to end lands the shot flush against
  // its new neighbour — a drop a few pixels off must not open a black hole.
  c._gap = (opts && opts.tight) ? 0 : Math.max(0, sbeRound(want - floor));
  sbeLayout(rest);
  // The clip being dragged is exempt: its sound stays exactly where it is,
  // which is the J-cut. Everything the reflow pushed takes its sound along.
  sbeSyncCarry(rest, mark, [id]);
  c.source = 'human';
  return { clips: rest, ok: true };
}

// Both handles follow the pointer, which is the property that makes a timeline
// feel like a timeline. The left one moves the clip's in-point AND its slot, so
// the tail does not move and a hole opens behind it (holes are legal here —
// they are what the generate control fills). The right one changes the length,
// so everything after it ripples.
function sbeTrim(clips, id, edge, filmTime, opts) {
  // `opts.ripple` (⌘ / Ctrl held): the tail slides, as it did before
  // 2026-09-05. Default: the other clips do not move — see sbeMoveTo.
  const ripple = !!(opts && opts.ripple);
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const mark = sbeSyncMark(clips);
  // A DRAG IS FILM SECONDS; THE WINDOW IS SOURCE SECONDS. At 2x a handle
  // pulled one second along the film moves the in- or out-point two seconds
  // of the take, which is what keeps the slot following the pointer.
  const sp = sbeSpeed(c);
  if (edge === 'l') {
    const d = (sbeNum(filmTime) - sbeNum(c.film_start)) * sp;
    let s = sbeNum(c.start) + d;
    s = Math.max(0, Math.min(sbeNum(c.end) - SBE_MIN_CLIP, s));
    // A HEAD TRIM MOVES THE SLOT WITH THE IN-POINT OR IT IS NOT A TRIM. The
    // lead gap used to clamp at zero on its own, so pulling the head of a
    // butt-joined clip further open moved `start` while `film_start` stood
    // still: the picture SLIPPED inside its slot, the clip grew to the right
    // instead of the left (against this function's own contract, "the tail
    // does not move"), and an unlinked sound was left describing a frame that
    // no longer plays under it. Trimming may not change the film→source
    // mapping of the frames it keeps; that invariant is what makes "the sound
    // stays put" correct rather than lucky.
    const room = Math.max(0, sbeNum(c._gap)) * sp;
    if (!ripple && s < sbeNum(c.start) - room) s = sbeRound(sbeNum(c.start) - room);
    const applied = s - sbeNum(c.start);
    if (Math.abs(applied) < 1e-9) return { clips: clips, ok: false, why: 'edge' };
    c.start = sbeRound(s);
    // Ripple on the head: the head stays where the previous clip ends and
    // everything after slides by the length change (the gap is left alone).
    if (!ripple) c._gap = Math.max(0, sbeRound(sbeNum(c._gap) + applied / sp));
  } else {
    const d = (sbeNum(filmTime) - sbeNum(c.film_end)) * sp;
    let e = sbeNum(c.end) + d;
    const srcDur = sbeNum(c.duration, 0);
    if (srcDur > 0) e = Math.min(srcDur, e);
    e = Math.max(sbeNum(c.start) + SBE_MIN_CLIP, e);
    const i = clips.indexOf(c);
    const next = (i + 1 < clips.length) ? clips[i + 1] : null;
    if (!ripple && next) {
      // The clip may grow into the hole after it, never into the next clip.
      const room = Math.max(0, sbeNum(next._gap)) * sp;
      e = Math.min(e, sbeNum(c.end) + room);
    }
    if (Math.abs(e - sbeNum(c.end)) < 1e-9) return { clips: clips, ok: false, why: 'edge' };
    const grew = (e - sbeNum(c.end)) / sp;          // film seconds
    c.end = sbeRound(e);
    // Default: the next clip does not move — its gap takes the difference.
    if (!ripple && next && !next.locked) next._gap = Math.max(0, sbeRound(sbeNum(next._gap) - grew));
  }
  c.source = 'human';
  sbeLayout(clips);
  // The trimmed clip keeps its own mapping by construction (the head moves the
  // slot with the in-point, the tail moves neither), so its sound must NOT be
  // touched. A tail trim ripples everything after it, and those take theirs.
  sbeSyncCarry(clips, mark, [id]);
  return { clips: clips, ok: true };
}

// FILM-03: SLIP. Every cut on a music video is butt-joined, so the only way
// to fix a mouth that is off the words is to change WHICH SECONDS OF THE
// TAKE play in a slot that does not move. A trim changes the slot's length;
// a slip does not touch it at all — `start` and `end` move together by the
// same source-second delta, `film_start`/`film_end` are untouched, and the
// move is clamped so the window never runs off the source. Because the slot
// is unchanged, the neighbours, the gaps and any linked/unlinked sound need
// no carry — nothing about the film's TIMING moved, only what is shown in it.
function sbeSlip(clips, id, deltaSrcSeconds) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const len = sbeNum(c.end) - sbeNum(c.start);
  if (len <= 0) return { clips: clips, ok: false, why: 'edge' };
  const srcDur = sbeNum(c.duration, 0) || Infinity;
  let start = sbeNum(c.start) + sbeNum(deltaSrcSeconds);
  start = Math.max(0, Math.min(srcDur - len, start));
  const applied = sbeRound(start - sbeNum(c.start));
  if (Math.abs(applied) < 1e-9) {
    return { clips: clips, ok: false,
             why: (deltaSrcSeconds < 0 ? T('editor.already_at_the_start_of', 'Already at the start of the take — nothing to give.')
                                       : T('editor.already_at_the_end_of', 'Already at the end of the take — nothing to give.')) };
  }
  c.start = sbeRound(sbeNum(c.start) + applied);
  c.end = sbeRound(sbeNum(c.end) + applied);
  c.source = 'human';
  return { clips: clips, ok: true, applied: applied };
}

// One frame (⇧ for ten) at a time — the keyboard half of slip, the same
// shape as `sbeNudge` one function up. ⌥, and ⌥. so the plain arrows stay
// the playhead's and ⌥←/→ stays the whole-clip nudge.
function sbeSlipNudge(dir, big) {
  const id = SBE.sel;
  if (!id) return;
  const c = sbeById(SBE.clips, id);
  if (!c || sbeKind(c) !== 'video') return;
  const d = ((big ? 10 : 1) * (dir < 0 ? -1 : 1)) / sbeFps() * sbeSpeed(c);
  const ok = sbeMutate(cs => sbeSlip(cs, id, d));
  if (ok) {
    phosToast(T('editor.slipped', 'Slipped ') + (d > 0 ? '+' : '') + Math.round(d * sbeFps() / sbeSpeed(c)) + ' f.',
              { duration: 2000 });
  }
}

// FILM-03: ROLL. The cut between two shots is one point in the film; a roll
// moves that point without moving anything else — the shot before gets
// longer by exactly what the shot after gets shorter, the total length of
// the pair (and the whole film) does not change, and neither picture's OWN
// trim moves at its far end. Only legal on a SHARED cut — `prev.film_end ===
// next.film_start`, i.e. no hole between them — which is the one place a
// plain trim's "grow into the gap" rule has no room to work with (the gap is
// zero), and exactly the case Premiere's roll tool exists for.
function sbeRollEdit(clips, prevId, nextId, deltaFilmSeconds) {
  const prev = sbeById(clips, prevId);
  const next = sbeById(clips, nextId);
  if (!prev || !next) return { clips: clips, ok: false, why: 'gone' };
  if (prev.locked || next.locked) return { clips: clips, ok: false, why: 'locked' };
  if (Math.abs(sbeNum(prev.film_end) - sbeNum(next.film_start)) > 1e-6) {
    return { clips: clips, ok: false, why: T('editor.those_two_shots_do_not', 'Those two shots do not share a cut.') };
  }
  const spPrev = sbeSpeed(prev), spNext = sbeSpeed(next);
  let d = sbeNum(deltaFilmSeconds);
  // Neither side may shrink past the minimum clip length, and neither may
  // grow past what its OWN take has left at that end.
  const prevLen = sbeNum(prev.film_end) - sbeNum(prev.film_start);
  const nextLen = sbeNum(next.film_end) - sbeNum(next.film_start);
  const prevRoom = sbeNum(prev.duration, 0) ? (sbeNum(prev.duration) - sbeNum(prev.end)) / spPrev : Infinity;
  const nextRoom = sbeNum(next.start) / spNext;
  const hi = Math.min(prevRoom, nextLen - SBE_MIN_CLIP);
  const lo = Math.max(-nextRoom, -(prevLen - SBE_MIN_CLIP));
  d = sbeRound(Math.max(lo, Math.min(hi, d)));
  if (Math.abs(d) < 1e-9) {
    return { clips: clips, ok: false,
             why: (deltaFilmSeconds < 0 ? T('editor.the_shot_before_is_already', 'The shot before is already as short as it can be.')
                                        : T('editor.the_shot_after_is_already', 'The shot after is already as short as it can be.')) };
  }
  // Only the SOURCE windows move by hand; `_gap` before each clip is
  // untouched (next's stays 0 — still no hole), so `sbeLayout` derives both
  // new positions from the new lengths and the cut lands exactly at the
  // moved point, same as it was a single boundary all along.
  prev.end = sbeRound(sbeNum(prev.end) + d * spPrev);
  next.start = sbeRound(sbeNum(next.start) + d * spNext);
  prev.source = 'human'; next.source = 'human';
  sbeLayout(clips);
  return { clips: clips, ok: true, applied: d };
}

// DUPLICATE: the same shot again, right after itself, with everything it
// carries — window, speed, fades, grade, mute — and its sound LINKED: a
// copied J-cut strip would sit under the original's seconds, which is the
// one overlap the sound lane refuses. The copy is its own clip from then on.
function sbeDuplicate(clips, id) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  const mark = sbeSyncMark(clips);
  const b = JSON.parse(JSON.stringify(c));
  for (const k of Object.keys(b)) if (k.charAt(0) === '_') delete b[k];
  b.id = sbeNewId();
  delete b.audio;
  b.locked = false;
  b.source = 'human';
  b._gap = 0;
  // NAMED AS A COPY, or two identical blocks side by side cannot be told
  // apart — the review pressed D twice and could not say which was which.
  const base = String(c.title || String(c.path || '').split('/').pop() || 'clip').replace(/ \(copy( \d+)?\)$/, '');
  b.title = base + ' (copy)';
  const out = clips.slice();
  out.splice(out.indexOf(c) + 1, 0, b);
  sbeLayout(out);
  sbeSyncCarry(out, mark, [b.id]);
  // THE COPY IS A NEIGHBOUR, so its sound goes on the other lane — the two
  // can then be trimmed into each other and crossfaded like any pair.
  sbeLaneFit(out, b);
  return { clips: out, ok: true, added: b };
}

function sbeRippleDelete(clips, id) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const mark = sbeSyncMark(clips);
  const out = clips.filter(x => x !== c);   // its lead gap leaves with it
  sbeLayout(out);
  sbeSyncCarry(out, mark, []);              // nothing here is a deliberate slide
  return { clips: out, ok: true, removed: c };
}

// LIFT: take the shot out and LEAVE ITS HOLE. Every clip after it stays
// exactly where it was. This is what an editor means by "delete" most of
// the time — the shot is wrong, the cut around it is right — and it is the
// NLE default (Delete lifts, Shift+Delete ripples). The hole is a slug, a
// real object on the timeline: black, no file, same window. It can be filled
// from the pool, trimmed, or ripple-deleted later when the cut is ready to
// close up. A ripple here would move every downstream cut off its beat.
function sbeLiftDelete(clips, id) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  if (sbeKind(c) === 'slug') return { clips: clips, ok: false, why: T('editor.already_a_hole', 'already a hole') };
  const len = sbeLen(c);
  const out = clips.map(x => (x === c) ? {
    id: c.id, kind: 'slug', path: null, proxy: null, duration: null,
    start: 0, end: sbeRound(len),
    film_start: c.film_start, film_end: c.film_end,
    source: 'human', locked: false, _gap: c._gap,
  } : Object.assign({}, x));
  sbeLayout(out);
  return { clips: out, ok: true, removed: c };
}

function sbeSplitAt(clips, t, newId, transitions) {
  const c = sbeClipAt(clips, t);
  if (!c) return { clips: clips, ok: false, why: T('editor.nothing_there', 'nothing there') };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  // `off` is FILM seconds into the slot; the cut in the take is `off * speed`.
  const off = sbeNum(t) - sbeNum(c.film_start);
  const sp = sbeSpeed(c);
  if (off < SBE_MIN_CLIP || sbeLen(c) - off < SBE_MIN_CLIP) {
    return { clips: clips, ok: false, why: T('editor.too_close_to_an_edge', 'too close to an edge') };
  }
  // THE SOUND IS CUT WHERE THE PICTURE IS, NOT COPIED TWICE. The deep copy
  // below used to carry `audio` into the new half verbatim, so one strip became
  // two claiming the same seconds of the same take — which the server refuses
  // as `clips_audio_overlap`, and which would have played the line twice if it
  // had not. The cut is expressed in the SOURCE clock both halves share, so
  // each half comes out of the split at the drift it went in with.
  const w = sbeClipAudio(c);
  let cutA = null, cutB = null;
  if (w.split) {
    const sp2 = sbeRound(sbeNum(c.start) + off * sp);
    if (sp2 < w.start + SBE_MIN_CLIP || sp2 > w.end - SBE_MIN_CLIP) {
      // The strip has been trimmed to a window this cut falls outside, so one
      // half would end up with no sound at all — a state the document cannot
      // express (an absent `audio` means LINKED, which would invent sound the
      // film does not have). Say so instead of guessing.
      return { clips: clips, ok: false,
               why: T('editor.the_unlinked_sound_does_not', 'the unlinked sound does not reach this cut — move the ')
                    + 'strip back or re-link it first' };
    }
    cutA = sbeAudioField({ start: w.start, end: sp2,
                           film_start: w.film_start }, w.coupled);
    cutB = sbeAudioField({ start: sp2, end: w.end,
                           film_start: w.film_start + (sp2 - w.start) / sp },
                         w.coupled);
  }
  const mark = sbeSyncMark(clips);
  const b = JSON.parse(JSON.stringify(c));
  b.id = newId || sbeNewId();
  b.start = sbeRound(sbeNum(c.start) + off * sp);
  b._gap = 0;
  b.source = 'human';
  c.end = b.start;
  c.source = 'human';
  if (cutA) { c.audio = cutA; b.audio = cutB; } else { delete b.audio; }
  const out = clips.slice();
  out.splice(out.indexOf(c) + 1, 0, b);
  sbeLayout(out);
  // Both halves were just given the position they are meant to have; the
  // reflow only ever moves what is AFTER them.
  sbeSyncCarry(out, mark, [c.id, b.id]);
  const res = { clips: out, ok: true, added: b };
  // A TRANSITION AFTER THE SPLIT CLIP NOW FOLLOWS ITS SECOND HALF — that is
  // the half that owns the boundary the transition was on. Left on the first
  // half it would move to the fresh cut in the middle of the shot.
  if (transitions) res.transitions = sbeTxRepoint(transitions, c.id, b.id);
  return res;
}

function sbeNewId() {
  return 'k' + Math.random().toString(16).slice(2, 10) +
         (Date.now() % 65536).toString(16);
}

// ---------------------------------------------------------------------------
// FILM-58: COPY / PASTE — clips, or attributes onto a selection.
// ---------------------------------------------------------------------------
// What a "paste attributes" carries: everything about HOW a shot is shown,
// nothing about what it IS or where it sits.
const SBE_PASTE_ATTR_FIELDS = ['adjust', 'frame', 'fx', 'speed'];

function sbeClipboardCopy(clips, ids) {
  const items = (ids || []).map(id => sbeById(clips, id)).filter(Boolean)
    .map(c => JSON.parse(JSON.stringify(c)));
  items.sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
  return items;
}

// PASTE ATTRIBUTES, from the one clip copied, onto every clip in `ids` —
// grade, frame, fades and speed; never the path, the window or the slot.
function sbeClipboardPasteAttrs(clips, ids, source) {
  if (!source) return { clips: clips, ok: false, why: T('editor.nothing_copied', 'nothing copied') };
  let out = clips.slice();
  let touched = 0;
  for (const id of ids || []) {
    const i = out.findIndex(c => String(c.id) === String(id));
    if (i < 0) continue;
    const c = out[i];
    if (c.locked || sbeKind(c) === 'slug') continue;
    const b = Object.assign({}, c);
    for (const f of SBE_PASTE_ATTR_FIELDS) {
      // EDITOR-5 (Codex 4.17.0): SPEED IS TIMING, NOT A LOOK. Copied as a
      // field it changed the clock while the window and the slot stayed put
      // — a 5 s window at 2x in a 5 s slot, which Save and the backup
      // refused (clip_length_mismatch). It goes through the one speed
      // operation below, which re-lays the film; a still has no clock.
      if (f === 'speed') continue;
      if (source[f] !== undefined) b[f] = JSON.parse(JSON.stringify(source[f])); else delete b[f];
    }
    out[i] = b;
    if (sbeKind(b) === 'video' && sbeKind(source) === 'video') {
      const r = sbeSetSpeed(out, b.id, sbeSpeed(source));
      if (r.ok) out = r.clips;
    }
    touched++;
  }
  return { clips: out, ok: touched > 0, why: touched ? '' : T('editor.nothing_to_paste_onto', 'nothing to paste onto') };
}

// PASTE CLIPS, inserted at a film time in copied order — each a new clip
// (new id), carrying the source's own look (grade/frame/fx/speed) with it,
// the same "insert, ripple everything after" `sbeInsertAt` already does.
function sbeClipboardPasteClips(clips, items, at) {
  let cs = clips;
  let want = Math.max(0, sbeNum(at));
  const added = [];
  for (const src of items || []) {
    const kind = sbeKind(src);
    const filmLen = Math.max(SBE_MIN_CLIP,
      (sbeNum(src.end, 0) - sbeNum(src.start, 0)) / (sbeSpeed(src) || 1));
    const item = { path: src.path, proxy: src.proxy || null, kind: kind,
                   duration_s: filmLen, title: src.title || '', n: src.n };
    const r = sbeInsertAt(cs, item, want);
    if (!r.ok) continue;
    cs = r.clips;
    const c = sbeById(cs, r.added.id);
    if (c) {
      if (src.adjust) c.adjust = JSON.parse(JSON.stringify(src.adjust));
      if (src.frame) c.frame = JSON.parse(JSON.stringify(src.frame));
      if (src.fx) c.fx = JSON.parse(JSON.stringify(src.fx));
      if (src.speed !== undefined) c.speed = src.speed;
      if (kind === 'video') {
        const sp = sbeSpeed(c);
        c.start = sbeRound(sbeNum(src.start, 0));
        c.end = sbeRound(sbeNum(src.start, 0) + filmLen * sp);
        c.duration = src.duration || null;
      }
    }
    added.push(r.added.id);
    want += filmLen;
  }
  return { clips: cs, ok: added.length > 0, added: added,
           why: added.length ? '' : T('editor.nothing_could_be_pasted', 'nothing could be pasted') };
}

function sbeClipCopy() {
  const ids = sbeSelIds();
  if (!ids.length) { phosToast(T('editor.select_a_clip_first', 'Select a clip first.'), {}); return; }
  SBE.clipboard = sbeClipboardCopy(SBE.clips, ids);
  phosToast((SBE.clipboard.length === 1 ? T('editor.clip_copied', 'Clip copied.') : SBE.clipboard.length + T('editor.clips_copied', ' clips copied.')),
            { duration: 2500 });
}
// ONE COMMAND, TWO MEANINGS — the same split Premiere spreads across Paste
// and Paste Attributes: with something selected, ⌘V pastes the copied
// clip's LOOK onto it (grade, frame, fades, speed); with nothing selected,
// or more than one clip copied, it pastes the clip(s) themselves at the
// playhead. Both are named in the toast, so which one just happened is
// never a guess.
function sbeClipPaste() {
  if (!SBE.open || !SBE.id) return;
  const clip = SBE.clipboard || [];
  if (!clip.length) { phosToast(T('editor.nothing_copied_yet_c_a', 'Nothing copied yet — ⌘C a clip first.'), {}); return; }
  const selIds = sbeSelIds();
  if (clip.length === 1 && selIds.length >= 1) {
    const ok = sbeMutate(cs => sbeClipboardPasteAttrs(cs, selIds, clip[0]));
    if (ok) {
      phosToast(T('editor.grade_frame_fades_and_speed', 'Grade, frame, fades and speed pasted onto ') + selIds.length
                + (selIds.length === 1 ? ' clip.' : ' clips.'), { kind: 'success', duration: 4000 });
    }
    return;
  }
  const ok = sbeMutate(cs => sbeClipboardPasteClips(cs, clip, SBE.playhead));
  if (ok) {
    phosToast((clip.length === 1 ? T('editor.clip', 'Clip') : clip.length + ' clips') + T('editor.pasted_at', ' pasted at ')
              + sbeFmtTime(SBE.playhead) + '.', { kind: 'success', duration: 4000 });
  }
}

// ---------------------------------------------------------------------------
// FILM-58: SEQUENCE ASPECT — 16:9 / 9:16 / 1:1, a whole-film choice the same
// shape Film look is: stored in `edit.settings`, so it reaches the render
// AND stays true for whoever opens the __SEQ__ next.
// ---------------------------------------------------------------------------
const SBE_SEQ_ASPECTS = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 };
function sbeSeqAspect() {
  const key = ((SBE.edit || {}).settings || {}).aspect;
  return (key && SBE_SEQ_ASPECTS[key]) ? key : '16:9';
}
function sbeSetSeqAspect(key) {
  if (!SBE.open || !SBE.id) return;
  if (!SBE_SEQ_ASPECTS[key]) return;
  SBE.edit = SBE.edit || {};
  SBE.edit.settings = Object.assign({}, SBE.edit.settings || {}, { aspect: key });
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaintChrome();
  sbeQueueSave();
}

// ---------------------------------------------------------------------------
// FILM-58: MARKERS — beat and lyric cues, on their own lane on the ruler.
// A marker names a SECOND, not a clip; it survives every re-cut, re-take
// and reorder untouched, which is the point — a beat the Director cut to
// stays where the beat is even after the shot at that second changes three
// times. `kind` is `beat` | `lyric` | `note`, all painted the same way and
// told apart by colour and the tooltip.
// ---------------------------------------------------------------------------
function sbeMarkerAdd(markers, at, kind, label) {
  const m = { id: sbeNewId(), at: Math.max(0, sbeRound(sbeNum(at))),
             kind: (kind || 'note'), label: String(label || '') };
  return (markers || []).concat([m]).sort((a, b) => sbeNum(a.at) - sbeNum(b.at));
}
function sbeMarkerRemove(markers, id) {
  return (markers || []).filter(m => String(m.id) !== String(id));
}
function sbeMarkerSetLabel(markers, id, label) {
  return (markers || []).map(m => String(m.id) === String(id)
    ? Object.assign({}, m, { label: String(label || '') }) : m);
}
function sbeMarkerSetKind(markers, id, kind) {
  const k = (kind === 'beat' || kind === 'lyric') ? kind : 'note';
  return (markers || []).map(m => String(m.id) === String(id)
    ? Object.assign({}, m, { kind: k }) : m);
}

// A clip the board has rendered but the timeline has never seen. `slot` is
// where the person who ordered it wanted it — carried on the board by
// edit/generate — so a shot generated for a hole lands in that hole rather than
// at the end of the film.
function sbePlaceUnplaced(clips, item, filmStart) {
  const dur = Math.max(SBE_MIN_CLIP, sbeNum(item.duration_s, 0)
                       || sbeNum((item.slot || {}).duration, 0) || 5);
  const c = {
    id: sbeNewId(), path: item.path, proxy: item.proxy || null,
    start: 0, end: sbeRound(dur), film_start: 0, film_end: 0,
    source: 'human', locked: false, n: item.n,
    title: item.title || '', duration: sbeNum(item.duration_s, 0) || null,
  };
  const want = Math.max(0, sbeNum(filmStart));
  const mark = sbeSyncMark(clips);
  const out = clips.slice();
  let idx = out.length;
  for (let i = 0; i < out.length; i++) {
    if (sbeNum(out[i].film_start) >= want - 1e-6) { idx = i; break; }
  }
  // Where the clip AFTER the hole is standing, before any of this. Filling a
  // hole must not move the rest of the film: a shot was generated for this
  // slot precisely so the cuts around it would stay on their beats. Every
  // other operation here ripples; this one does not, and that is the whole
  // difference between "fill the hole" and "insert a clip".
  const follower = out[idx] || null;
  const pinned = follower ? sbeNum(follower.film_start) : null;
  out.splice(idx, 0, c);
  c._gap = 0;
  sbeLayout(out);
  const prev = out[out.indexOf(c) - 1];
  c._gap = Math.max(0, sbeRound(want - (prev ? sbeNum(prev.film_end) : 0)));
  sbeLayout(out);
  if (follower && pinned !== null) {
    // If the new clip overruns where the follower stood there is no room to
    // keep the promise, and the tail rides along rather than overlapping.
    follower._gap = Math.max(0, sbeRound(pinned - sbeNum(c.film_end)));
    sbeLayout(out);
  }
  sbeSyncCarry(out, mark, []);
  sbeLaneFit(out, c);
  return { clips: out, ok: true, added: c };
}

// FILM-08: REPLACE. "Place" and pool "+" always APPEND — swapping one shot
// in a 52-shot music video meant pushing every later shot off the beat, or
// doing an overwrite by hand. Replace is the other half: the SLOT does not
// move (film_start/film_end, so nothing else on the film shifts), and
// neither do the things that belong to the slot rather than the take —
// adjustments, frame, fx, transitions, lock. Only the source changes: path,
// proxy and the in/out window, its in-point clamped to whatever the new take
// actually has. A take too short to fill the slot is refused (EDITOR-4).
function sbeReplaceClip(clips, id, item) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const filmLen = Math.max(SBE_MIN_CLIP, sbeNum(c.film_end) - sbeNum(c.film_start));
  const i = clips.indexOf(c);
  // A STILL HAS NO SOURCE WINDOW OF ITS OWN — it holds for its slot, at 1x,
  // the way the server derives it (normalise_edit). The kind follows the
  // new source: a picture swapped in for a video used to stay `kind: video`
  // and play a .png through a <video> element.
  if (item.kind === 'still') {
    const st = Object.assign({}, c, {
      kind: 'still', path: item.path, proxy: item.proxy || null,
      duration: null, start: 0, end: sbeRound(filmLen),
      n: (item.n !== undefined ? item.n : c.n),
      title: item.title || c.title, source: 'human',
    });
    delete st.speed;
    const outS = clips.slice();
    outS[i] = st;
    return { clips: outS, ok: true, replaced: st };
  }
  const sp = sbeSpeed(c);
  const need = filmLen * sp;
  const srcDur = sbeNum(item.duration_s, 0) || need;
  // EDITOR-4 (Codex 4.17.0): A TAKE SHORTER THAN THE SLOT CANNOT FILL IT.
  // This used to clamp `end` to the take and keep the slot, answering ok:
  // a 4 s take in a 5 s slot — a `clip_length_mismatch` document that
  // blocked Save, the crash backup and Render until it was undone. The slot
  // is the promise Replace makes (nothing else on the film moves), so a
  // take that cannot keep it is refused, with the numbers.
  if (srcDur + 0.001 < need) {
    const f = v => (Math.round(v * 10) / 10).toFixed(1) + 's';
    return { clips: clips, ok: false,
             why: T('editor.that_take_is', 'That take is ') + f(srcDur) + T('editor.long_and_this_slot_needs', ' long and this slot needs ') +
                  f(need) + (Math.abs(sp - 1) > 1e-9 ? ' at ' + sp + 'x' : '') +
                  T('editor.trim_the_clip_to', '. Trim the clip to ') + f(srcDur / sp) + T('editor.or_less_first', ' or less first, ') +
                  T('editor.or_pick_a_longer_take', 'or pick a longer take.') };
  }
  // Keep the OLD in-point where it can — a replace that keeps its manual
  // offset is more often right than one that silently resets to zero — and
  // clamp it back if the new take is too short to honour it.
  let start = Math.max(0, sbeNum(c.start, 0));
  if (start + need > srcDur) start = Math.max(0, srcDur - need);
  const end = start + need;
  const b = Object.assign({}, c, {
    kind: 'video',
    path: item.path, proxy: item.proxy || null,
    duration: srcDur || null,
    start: sbeRound(start), end: sbeRound(end),
    n: (item.n !== undefined ? item.n : c.n),
    title: item.title || c.title, source: 'human',
  });
  // What an add-on wrote about the new file goes into its own box; the other boxes stay (clip_extensions, storyboard_editor.py).
  if (item.extensions) b.extensions = Object.assign({}, c.extensions, item.extensions);
  const out = clips.slice();
  out[i] = b;
  return { clips: out, ok: true, replaced: b };
}

// ---------------------------------------------------------------------------
// THE THREE KINDS
// ---------------------------------------------------------------------------
// ABSENT IS VIDEO, on the client for the same reason it is on the server: every
// clip in every edit.json written before today has no `kind`, and every one of
// them is a video. Reading the default rather than stamping it means nothing
// has to be rewritten and a v1 document is correct the moment it loads.
function sbeKind(c) {
  const k = String((c && c.kind) || '').toLowerCase();
  if (k === 'still' || k === 'slug' || k === 'video') return k;
  // ABSENT NO LONGER MEANS VIDEO ON ITS OWN — see clip_kind() in
  // storyboard_editor.py. A pool image can reach the picture lane unstamped,
  // and answering "video" for a .png handed a still to a <video> element:
  // format error, black stage, and the same mistake in the render. The
  // overlay lane has always read the suffix here; both lanes now agree.
  return /\.(png|jpe?g|webp|tiff?)$/i.test(String((c && c.path) || ''))
    ? 'still' : 'video';
}

function sbeBright(c) {
  const a = (c && c.adjust) || {};
  return Math.max(-SBE_BRIGHT_MAX, Math.min(SBE_BRIGHT_MAX, sbeNum(a.brightness, 0)));
}

// THE PREVIEW IS AN APPROXIMATION AND SAYS SO. ffmpeg's `eq=brightness` is an
// ADDITIVE offset; CSS `filter: brightness()` is MULTIPLICATIVE, and CSS has no
// additive form. So the two are matched where a viewer judges exposure — at
// mid-grey, where `0.5 + b` and `0.5 * (1 + 2b)` are the same number. The ends
// drift, the badge says approximate, and the render is the exact one.
function sbeBrightnessCss(b) {
  return Math.max(0, sbeRound(1 + 2 * sbeNum(b)));
}

// FILM-14: the 5-slider grade — exposure, contrast, saturation, temp, tint —
// a sibling of legacy `brightness` under the same `adjust`, mirroring
// `clip_grade()` in storyboard_editor.py exactly (same ranges, same
// neutral defaults) so the Inspector shows what the render will do.
const SBE_GRADE_EXPOSURE_MAX = 0.5;
const SBE_GRADE_CONTRAST_MIN = 0.5, SBE_GRADE_CONTRAST_MAX = 1.8;
const SBE_GRADE_SATURATION_MIN = 0.0, SBE_GRADE_SATURATION_MAX = 2.5;
const SBE_GRADE_TEMP_TINT_MAX = 1.0;
const SBE_GRADE_FIELDS = {
  exposure: [-SBE_GRADE_EXPOSURE_MAX, SBE_GRADE_EXPOSURE_MAX, 0],
  contrast: [SBE_GRADE_CONTRAST_MIN, SBE_GRADE_CONTRAST_MAX, 1],
  saturation: [SBE_GRADE_SATURATION_MIN, SBE_GRADE_SATURATION_MAX, 1],
  temp: [-SBE_GRADE_TEMP_TINT_MAX, SBE_GRADE_TEMP_TINT_MAX, 0],
  tint: [-SBE_GRADE_TEMP_TINT_MAX, SBE_GRADE_TEMP_TINT_MAX, 0],
};
function sbeGrade(c) {
  const a = (c && c.adjust) || {};
  const out = {};
  for (const key of Object.keys(SBE_GRADE_FIELDS)) {
    const [lo, hi, def] = SBE_GRADE_FIELDS[key];
    out[key] = sbeRound(Math.max(lo, Math.min(hi, sbeNum(a[key], def))));
  }
  return out;
}
function sbeGradeIsNeutral(c) {
  const g = sbeGrade(c);
  for (const key of Object.keys(SBE_GRADE_FIELDS)) {
    if (Math.abs(g[key] - SBE_GRADE_FIELDS[key][2]) >= 1e-9) return false;
  }
  return true;
}
// One field, one clip — the mirror of `sbeSetBrightness`, and neutral is
// absent on the way back to the model too: a slider dragged to its default
// must leave no dead key in `adjust`, the same rule the server enforces on
// save (`normalise_edit`).
function sbeSetGrade(clips, id, field, v) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const lim = SBE_GRADE_FIELDS[field];
  if (!lim) return { clips: clips, ok: false, why: T('editor.unknown_field', 'unknown field') };
  const [lo, hi, def] = lim;
  const val = sbeRound(Math.max(lo, Math.min(hi, sbeNum(v))));
  const adj = Object.assign({}, c.adjust || {});
  if (Math.abs(val - def) < 1e-9) delete adj[field]; else adj[field] = val;
  c.adjust = Object.keys(adj).length ? adj : undefined;
  return { clips: clips, ok: true };
}
// COPY GRADE → SELECTION. One clip's five numbers, stamped onto every other
// selected clip, as one undo step — the same shape `sbeAlternateSel` and
// every other "apply this arrangement to the selection" verb here uses.
function sbeCopyGrade(clips, fromId, toIds) {
  const src = sbeById(clips, fromId);
  if (!src) return { clips: clips, ok: false, why: 'gone' };
  const g = sbeGrade(src);
  let touched = 0;
  for (const id of toIds || []) {
    if (String(id) === String(fromId)) continue;
    const c = sbeById(clips, id);
    if (!c || c.locked || sbeKind(c) === 'slug') continue;
    for (const key of Object.keys(SBE_GRADE_FIELDS)) {
      const r = sbeSetGrade(clips, id, key, g[key]);
      if (!r.ok) continue;
    }
    touched++;
  }
  return { clips: clips, ok: touched > 0, why: touched ? '' : T('editor.nothing_to_copy_it_onto', 'nothing to copy it onto') };
}

// FRAMING — the mirror of `clip_frame()`: zoom 1–3 and the anchor as
// fractions, clamped, neutral when absent. A slug has nothing to reframe.
const SBE_FRAME_ZOOM_MAX = 3.0;
function sbeFraming(c) {
  const f = (c && c.frame && typeof c.frame === 'object') ? c.frame : {};
  let z = sbeNum(f.zoom, 1);
  if (!(z > 0)) z = 1;
  z = Math.max(1, Math.min(SBE_FRAME_ZOOM_MAX, z));
  const cl = (v) => Math.max(0, Math.min(1, sbeNum(v, 0.5)));
  return { zoom: sbeRound(z), x: sbeRound(cl(f.x)), y: sbeRound(cl(f.y)) };
}
function sbeFramingIsNeutral(c) { return Math.abs(sbeFraming(c).zoom - 1) < 1e-9; }
function sbeSetFraming(clips, id, field, v) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  if (sbeKind(c) === 'slug') return { clips: clips, ok: false, why: T('editor.black_has_nothing_to_reframe', 'black has nothing to reframe') };
  const cur = sbeFraming(c);
  const next = Object.assign({}, cur);
  next[field] = sbeNum(v, cur[field]);
  const fr = sbeFraming({ frame: next });
  if (Math.abs(fr.zoom - cur.zoom) < 1e-9 && Math.abs(fr.x - cur.x) < 1e-9 && Math.abs(fr.y - cur.y) < 1e-9) {
    return { clips: clips, ok: false, why: '' };
  }
  const out = clips.map(x => Object.assign({}, x));
  const t = sbeById(out, id);
  // NEUTRAL IS ABSENT: zoom 1 is no field, whatever the anchor says.
  if (Math.abs(fr.zoom - 1) < 1e-9) delete t.frame; else t.frame = fr;
  t.source = 'human';
  return { clips: out, ok: true };
}

function sbeSetBrightness(clips, id, v) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  const b = Math.max(-SBE_BRIGHT_MAX, Math.min(SBE_BRIGHT_MAX, sbeNum(v)));
  if (Math.abs(b - sbeBright(c)) < 1e-6) return { clips: clips, ok: false, why: 'unchanged' };
  // NEUTRAL IS ABSENT, exactly as the server normalises it: dragging back to
  // zero must leave a clip identical to one nobody ever touched, or every clip
  // anybody ever selected carries a dead field for the rest of its life.
  if (Math.abs(b) < 1e-6) delete c.adjust;
  else c.adjust = Object.assign({}, c.adjust || {}, { brightness: sbeRound(b) });
  c.source = 'human';
  return { clips: clips, ok: true };
}

// WHERE A DROP LANDS. The midpoint rule every NLE uses: on the left half of a
// clip means before it, on the right half means after it — which is the only
// reading that makes a drop exactly on a boundary unambiguous.
function sbeDropIndex(clips, filmTime) {
  const want = Math.max(0, sbeNum(filmTime));
  for (let i = 0; i < (clips || []).length; i++) {
    if (want < sbeNum(clips[i].film_start) + sbeLen(clips[i]) / 2) return i;
  }
  return (clips || []).length;
}

// INSERT WITH RIPPLE — the opposite of sbePlaceUnplaced, and both are right.
// Filling a hole must NOT move the film: a shot was generated for that slot
// precisely so the cuts around it stayed on their beats. Dropping a NEW clip
// between two others must move it, or the drop silently overwrites whatever it
// landed on.
function sbeInsertAt(clips, item, filmTime) {
  const kind = String(item.kind || 'video');
  const dur = Math.max(SBE_MIN_CLIP,
                       sbeNum(item.duration_s, 0) || sbeNum(item.duration, 0) || 5);
  const c = {
    id: sbeNewId(),
    path: (kind === 'slug') ? null : (item.path || ''),
    proxy: item.proxy || null,
    start: 0, end: sbeRound(dur), film_start: 0, film_end: 0,
    source: 'human', locked: false,
    title: item.title || '',
    // A still and a slug have no source clock, so they have no source
    // duration — and a `duration` left over from a video would clamp the trim
    // that is the only way to change how long they hold.
    duration: (kind === 'video') ? (sbeNum(item.duration_s, 0) || null) : null,
  };
  if (kind !== 'video') c.kind = kind;
  if (item.n !== undefined && item.n !== null) c.n = item.n;
  const mark = sbeSyncMark(clips);
  const out = clips.slice();
  const idx = sbeDropIndex(out, filmTime);
  out.splice(idx, 0, c);
  c._gap = 0;                       // hard against its new neighbour
  sbeLayout(out);                   // everything after it rides along
  sbeSyncCarry(out, mark, []);      // ...sound included
  sbeLaneFit(out, c);               // ...on the lane its neighbour is not on
  return { clips: out, ok: true, added: c, index: idx };
}

// REORDER: a ripple delete and an insert, in one gesture. sbeMoveTo puts a clip
// at a TIME and leaves a hole where it was; this puts it at a POSITION and
// closes the hole behind it, which is what "drag to reorder" means everywhere
// else. Both are on the same drag, told apart by Shift, because both are things
// people want and neither can be inferred from the pointer.
function sbeReorderTo(clips, id, filmTime) {
  const c = sbeById(clips, id);
  if (!c) return { clips: clips, ok: false, why: 'gone' };
  if (c.locked) return { clips: clips, ok: false, why: 'locked' };
  const mark = sbeSyncMark(clips);
  const rest = clips.filter(x => x !== c);
  const idx = sbeDropIndex(rest, filmTime);
  rest.splice(idx, 0, c);
  c._gap = 0;
  sbeLayout(rest);
  sbeSyncCarry(rest, mark, [id]);   // the clip being dragged keeps its J-cut
  c.source = 'human';
  return { clips: rest, ok: true, index: idx };
}

// ---- the save payload -----------------------------------------------------
// Transient client bookkeeping (`_gap`, `_pin`) is stripped: it is derivable
// from what is saved, and a field the server does not know is a field that
// outlives the reason it existed.
function sbeCleanClip(c) {
  const out = {};
  for (const k of Object.keys(c)) {
    if (k.charAt(0) === '_') continue;
    out[k] = c[k];
  }
  out.start = sbeRound(out.start);
  out.end = sbeRound(out.end);
  out.film_start = sbeRound(out.film_start);
  out.film_end = sbeRound(out.film_end);
  out.locked = !!out.locked;
  out.source = (out.source === 'human') ? 'human' : 'auto';
  const kind = sbeKind(c);
  if (kind === 'video') {
    delete out.kind;
  } else {
    out.kind = kind;
    // SYNTHESISED, the same way normalise_edit synthesises them, so the
    // document the client sends and the document the server writes back are
    // the same document. Trimming a still moves its slot; the window follows.
    out.start = 0;
    out.end = sbeRound(Math.max(0, out.film_end - out.film_start));
    out.duration = null;
    if (kind === 'slug') { out.path = null; out.proxy = null; }
  }
  // THE GRADE TRAVELS WITH THE CLIP (4.17.0 render check). This used to
  // rebuild `adjust` as brightness alone, so FILM-14's exposure / contrast /
  // saturation / temp / tint — every per-clip grade and every Match colour —
  // lived on screen and was dropped by the next Save: the render, the backup
  // and the NLE exports never saw it. Neutral stays absent, as the server
  // writes it (validate_edit checks each key's own range).
  const adj = {};
  const b = sbeBright(out);
  if (Math.abs(b) >= 1e-6) adj.brightness = sbeRound(b);
  if (kind !== 'slug') {
    const g = sbeGrade(c);
    for (const key of Object.keys(SBE_GRADE_FIELDS)) {
      if (Math.abs(g[key] - SBE_GRADE_FIELDS[key][2]) >= 1e-9) adj[key] = g[key];
    }
  }
  if (Object.keys(adj).length) out.adjust = adj; else delete out.adjust;
  // 1x is the absence of the field, the same way the server writes it.
  const sp = sbeSpeed(c);
  if (kind !== 'video' || Math.abs(sp - 1) < 1e-9) delete out.speed;
  else out.speed = sp;
  if (kind === 'slug' || sbeFramingIsNeutral(c)) delete out.frame;
  else out.frame = sbeFraming(c);
  // Lane A is the absence of the field, the same way the server writes it.
  if (sbeSoundLane(c) === 2) out.sound_lane = 2; else delete out.sound_lane;
  return out;
}

function sbeSaveBody(state) {
  const edit = Object.assign({}, state.edit || {});
  edit.clips = (state.clips || []).map(sbeCleanClip);
  // The lane travels with the document. Client-only bookkeeping is stripped
  // the same way a clip's is.
  edit.overlays = (state.overlays || []).map(o => {
    const out = {};
    for (const k of Object.keys(o)) if (k.charAt(0) !== '_') out[k] = o[k];
    return out;
  });
  // THE BOUNDARIES TRAVEL TOO. An empty list is the server's absent key.
  edit.transitions = (state.transitions || []).map(t => Object.assign({}, t));
  // THE AUDIO TRACKS, and NO KEY when there are none — the server's absent
  // key, so a timeline with no tracks sends exactly the document it always
  // did and the backup's digest cannot differ from the save's over `[]`.
  const tracks = (typeof sbeTsClean === 'function') ? sbeTsClean(state.tracks || []) : [];
  if (tracks.length) edit.audio_tracks = tracks; else delete edit.audio_tracks;
  // FILM-58: MARKERS, and no key when there are none — the server's absent
  // key, the same rule the audio tracks just above follow.
  const markers = (state.markers || []).map(m => Object.assign({}, m));
  if (markers.length) edit.markers = markers; else delete edit.markers;
  edit.board_id = state.id;
  const body = { id: state.id, edit: edit };
  if (state.expect !== null && state.expect !== undefined) body.expect_revision = state.expect;
  return body;
}

// The server answers a bad save with EVERY error at once and writes nothing, so
// the client can light up every offending clip in one pass instead of playing
// whack-a-mole. `where` is the index in the array we sent.
function sbeErrorsByClip(errors, order) {
  const out = { doc: [], byId: {} };
  for (const e of errors || []) {
    const w = e.where;
    if (w === null || w === undefined || !order || !order.length || !order[w]) {
      out.doc.push(e);
      continue;
    }
    const id = order[w];
    (out.byId[id] = out.byId[id] || []).push(e);
  }
  return out;
}

// Interleaved int16 over `scale`, which is how a five-minute track arrives as
// 326 KB instead of 85 MB of Float32Array. The client draws; it never decodes.
function sbeDecodePeaks(doc) {
  if (!doc || !Array.isArray(doc.peaks)) return null;
  const scale = sbeNum(doc.scale, 127) || 127;
  const n = Math.min(sbeNum(doc.count, 0) || (doc.peaks.length >> 1),
                     doc.peaks.length >> 1);
  const lo = new Array(n), hi = new Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = sbeNum(doc.peaks[i * 2]) / scale;
    hi[i] = sbeNum(doc.peaks[i * 2 + 1]) / scale;
  }
  return { count: n, lo: lo, hi: hi,
           rate: sbeNum(doc.buckets_per_second, 100) || 100,
           duration: sbeNum(doc.duration, 0) };
}

function sbeFmtTime(t) {
  t = Math.max(0, sbeNum(t));
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
}

// FILM-52: HH:MM:SS:FF. Hundredths of a second are the wrong unit for
// lip-sync work — the nudge already counts in frames (sbeNudge ±1/±10) and
// the owner does too — so a frame timecode is what the transport reads back
// in, once somebody asks for it.
function sbeFmtTC(t, fps) {
  const f = Math.max(1, Math.round(sbeNum(fps, 24)) || 24);
  t = Math.max(0, sbeNum(t));
  let frames = Math.round(t * f);
  const ff = frames % f;
  let secs = Math.floor(frames / f);
  const ss = secs % 60;
  secs = Math.floor(secs / 60);
  const mm = secs % 60;
  const hh = Math.floor(secs / 60);
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  return p2(hh) + ':' + p2(mm) + ':' + p2(ss) + ':' + p2(ff);
}

// The toggle, remembered per browser the same way a retake dismissal is
// (sbeRetakeDismissed): read on paint, written on click, nothing round-trips
// through the server because it changes nothing about the document.
function sbeTimeMode() {
  try { return localStorage.getItem('phos_editor_tcmode') === 'frames' ? 'frames' : 'seconds'; }
  catch (e) { return 'seconds'; }
}
function sbeToggleTimeMode() {
  try { localStorage.setItem('phos_editor_tcmode', sbeTimeMode() === 'frames' ? 'seconds' : 'frames'); }
  catch (e) {}
  sbePaintHead();
}

// ---------------------------------------------------------------------------
// PAN AND ZOOM — the two sliders, as arithmetic
// ---------------------------------------------------------------------------
// Everything here is pure: seconds and pixels in, pixels out. The DOM callers
// are sbeZoomTo / sbeZoomSlide / sbePaintHead, and the reason these are
// separate is that "zooming keeps the playhead where it was" is the one part
// of a timeline nobody can check by eye and everybody notices when it is
// wrong — so it is checked in node instead. See test_storyboard_editor_ui.py.

// The scale at which the WHOLE film is inside the window. This is the
// minimum of the zoom slider, which is why a 71.6s film can never again be
// longer than the box it is drawn in.
function sbeZoomFitPps(span, viewport) {
  const w = Math.max(80, sbeNum(viewport) - SBE_TL_PAD);
  const s = Math.max(0.1, sbeNum(span));
  return Math.max(SBE_PPS_FLOOR, w / s);
}

// The slider is logarithmic. Linear px/sec spends four fifths of its travel
// between 100 and 200 px/sec, where nothing changes, and crosses the useful
// range — a whole film to a single cut — in the first inch.
function sbeZoomFromSlider(v, minPps, maxPps) {
  const lo = Math.max(SBE_PPS_FLOOR, sbeNum(minPps, 1));
  const hi = Math.max(lo * 1.0001, sbeNum(maxPps, SBE_PPS_MAX));
  const f = Math.max(0, Math.min(1, sbeNum(v) / SBE_ZOOM_TICKS));
  return lo * Math.pow(hi / lo, f);
}

function sbeZoomToSlider(pps, minPps, maxPps) {
  const lo = Math.max(SBE_PPS_FLOOR, sbeNum(minPps, 1));
  const hi = Math.max(lo * 1.0001, sbeNum(maxPps, SBE_PPS_MAX));
  const p = Math.max(lo, Math.min(hi, sbeNum(pps, lo)));
  return Math.round(Math.log(p / lo) / Math.log(hi / lo) * SBE_ZOOM_TICKS);
}

// WHAT THE VIEW HOLDS STILL WHILE THE SCALE CHANGES. The playhead if it is on
// screen — that is the frame you are looking at and the one an NLE anchors on
// — and the middle of the view if it is not.
function sbeZoomAnchor(playhead, scrollLeft, viewport, pps, at) {
  if (at !== undefined && at !== null) {
    return { t: Math.max(0, sbeNum(at)), px: sbeNum(at) * sbeNum(pps) - sbeNum(scrollLeft) };
  }
  const px = sbeNum(playhead) * sbeNum(pps) - sbeNum(scrollLeft);
  if (px >= 0 && px <= sbeNum(viewport)) return { t: Math.max(0, sbeNum(playhead)), px: px };
  const mid = sbeNum(viewport) / 2;
  return { t: Math.max(0, (sbeNum(scrollLeft) + mid) / Math.max(1e-6, sbeNum(pps))), px: mid };
}

// Where the scroller has to sit for `anchor.t` to land back under
// `anchor.px` at the new scale, clamped to what there is to scroll.
function sbeZoomScroll(anchor, pps, maxScroll) {
  const want = sbeNum(anchor.t) * sbeNum(pps) - sbeNum(anchor.px);
  return Math.max(0, Math.min(Math.max(0, sbeNum(maxScroll)), want));
}

// PAGE, DO NOT CHASE. A view that re-centres on every frame fights the user's
// own panning and makes the track feel like it is sliding out from under the
// pointer; Resolve pages when the head crosses the edge, so this does too —
// one jump, then the head walks across a fresh screenful. Returns the CURRENT
// scroll unchanged while the head is still on screen, which is how the caller
// knows to leave the DOM alone.
function sbeFollowScroll(headPx, scrollLeft, viewport, maxScroll) {
  const sl = Math.max(0, sbeNum(scrollLeft));
  const w = Math.max(1, sbeNum(viewport));
  const x = sbeNum(headPx);
  if (x >= sl && x <= sl + w - 2) return sl;
  const lead = w * 0.12;
  return Math.max(0, Math.min(Math.max(0, sbeNum(maxScroll)), x - lead));
}

// ---------------------------------------------------------------------------
// THE MONITOR ROW — how two 16:9 pictures fill one strip
// ---------------------------------------------------------------------------
// A 16:9 pair at the asked-for 40/60 needs 2.96 px of width for every px of
// height. No window this panel runs in has that much of both: measured at
// 1440x900, the cut column is 1110px wide and has ~307px of height to spare,
// and 307px of height buys a pair 886px wide. The other 224px is the rail —
// the inspector and the unplaced strip, moved out of the vertical stack and
// into the space the monitors cannot reach. That is what makes "fill the
// width" true instead of aspirational.
//
//   * Height first: the monitors get the whole vertical budget, because
//     height is the scarce thing and a bigger picture is what was asked for.
//   * Then the rail gets what the pair leaves, clamped. If the leftover is
//     wider than the clamp, the SOURCE widens toward the program — up to
//     equal monitors and no further, since the program is the one being cut.
//   * If the width runs out first (a tall, narrow window), the pair takes the
//     width-derived height at exactly 40/60 and the leftover HEIGHT goes to
//     the timeline, which is the row that grows.
function sbeMonitorFit(width, budget, opts) {
  const o = opts || {};
  const gap = sbeNum(o.gap, SBE_MON_GAP);
  const minH = sbeNum(o.minH, SBE_MON_MIN_H);
  const pref = sbeNum(o.ratio, SBE_MON_RATIO);
  const maxR = sbeNum(o.maxRatio, SBE_MON_RATIO_MAX);
  const railMin = sbeNum(o.railMin, SBE_RAIL_MIN);
  const railMax = sbeNum(o.railMax, SBE_RAIL_MAX);
  // WHICH NEIGHBOURS ARE ON SCREEN. The Source monitor and the Inspector are
  // both guests now (see sbeSrcMonToggle, sbeInspectSet); with neither, the
  // Program monitor alone is width-limited by the column and nothing else,
  // which is how the picture gets big. Defaults are both on, so every caller
  // that predates the toggles still gets the three-up it was written for.
  const withSrc = o.src !== false;
  const withRail = o.rail !== false;
  const rMin = withRail ? railMin : 0;
  const rMax = withRail ? railMax : 0;
  const gaps = (withSrc ? 1 : 0) + (withRail ? 1 : 0);
  const A = 16 / 9;
  const total = Math.max(minH * A * (withSrc ? 1 + pref : 1) + rMin + gaps * gap, sbeNum(width));
  const cap = Math.max(minH, sbeNum(budget));
  // The most the pair may ever take, and the height at which 40/60 fills it.
  const pairMax = total - rMin - gaps * gap;
  const wide = withSrc ? (pairMax - gap) / (A * (1 + pref)) : pairMax / A;
  let h, r;
  if (wide <= cap) { h = wide; r = withSrc ? pref : 0; }
  else {
    h = cap;
    // Widen the source only as far as the rail's own maximum allows: past
    // that the rail stops being leftover and starts being a panel.
    const room = total - rMax - gaps * gap - (withSrc ? gap : 0);
    r = withSrc ? Math.max(pref, Math.min(maxR, room / (A * h) - 1)) : 0;
  }
  const progW = h * A;
  const srcW = withSrc ? h * r * A : 0;
  const rail = withRail
    ? Math.max(rMin, Math.min(rMax, total - progW - srcW - gaps * gap)) : 0;
  return { progH: h, progW: progW, srcH: withSrc ? h * r : 0, srcW: srcW, ratio: r,
           rail: rail, gap: gap, total: progW + srcW + rail + gaps * gap };
}

// ---------------------------------------------------------------------------
// THE TIMELINE'S HEIGHT — one number, dragged from its top edge
// ---------------------------------------------------------------------------
// "The timeline is too constricted and cannot be expanded vertically. It needs
// to allow you to drag the upper side of the timeline, which will change the
// layout a little bit, enabling expansion in case you have some sound editing
// in there."
//
// Nothing here resizes an element. The drag moves ONE number — how much of the
// cut column the timeline is entitled to — and sbeFitMonitors sizes the
// monitors off whatever is left, which is the arithmetic that was already
// there. So up is "more track, smaller picture", down is its exact inverse,
// and no two boxes can ever overlap or leave a gutter between them.

// What the layout will allow, given what the window has left. Both ends are
// hard: the timeline may never be shorter than its own contents, and it may
// never take so much that the monitors stop being monitors — `max` is
// sbeFitMonitors' measurement of that, and it is clamped again here so a
// caller that has not measured yet cannot ask for a screenful.
function sbeTlClamp(want, max, small) {
  const floor = sbeTlFloor(small), roof = sbeTlRoof(small);
  const hi = Math.max(floor, Math.min(roof, sbeNum(max, roof)));
  return Math.round(Math.max(floor, Math.min(hi, sbeNum(want, floor))));
}

// WHERE A DRAGGED PIXEL LANDS. Every lane starts at the height it has always
// had and takes its share of what the drag added, up to its own cap; whatever
// a capped lane cannot take is offered again to the ones still growing, so the
// height is spent rather than lost. Pure: px in, px out, no DOM — the
// distribution is the whole feature and it is not checkable by eye.
function sbeLaneHeights(tlH, small) {
  const s = (small === undefined) ? sbeAudioSmall() : !!small;
  const floor = sbeTlFloor(s);
  const out = { ruler: 18 };
  for (const L of SBE_LANES) out[L.key] = sbeLaneBase(L, s);
  let left = Math.max(0, Math.round(sbeNum(tlH, floor)) - floor);
  // Four passes is one more than the number of lanes that can cap while
  // another still has room, so this terminates with the height spent or every
  // lane full. A `while` here would be a loop whose bound is an argument.
  for (let pass = 0; pass < SBE_LANES.length && left > 0.5; pass++) {
    let share = 0;
    // A LANE THAT IS SUPPOSED TO BE THIN NEVER TAKES A DRAGGED PIXEL — a
    // compacted lane that grew with the drag would not be compact.
    for (const L of SBE_LANES) {
      if (out[L.key] < sbeLaneCap(L, s)) share += L.share;
    }
    if (share <= 0) break;
    const pool = left;
    for (const L of SBE_LANES) {
      const cap = sbeLaneCap(L, s);
      if (out[L.key] >= cap) continue;
      const take = Math.min(pool * (L.share / share), cap - out[L.key]);
      out[L.key] += take;
      left -= take;
    }
  }
  for (const L of SBE_LANES) out[L.key] = Math.round(out[L.key]);
  return out;
}

// THE PREFERENCE IS THIS BROWSER'S, NOT THE FILM'S. It never goes near
// edit.json: a window height is not sequence data, writing it there would bump
// the document's revision every time somebody dragged an edge, put one
// machine's screen into a file two other surfaces render, and race the
// snapshot lane for a number no renderer will ever read. localStorage is where
// every other view preference in this panel already lives — `sbeMuted`, the
// open document, the workflow tab.
// ONE HEIGHT PER MODE. Picture mode starts at the floor of its (thin) lanes
// and sound mode at the roof of its (full) lanes — "the sound very big and the
// image very little" — and each keeps whatever the handle was last dragged to.
function sbeTlPrefKey() { return sbeSoundMode() ? 'phos_sbe_tl_h_sound' : 'phos_sbe_tl_h'; }
function sbeTlPrefRead() {
  let v = NaN;
  try { v = parseInt(localStorage.getItem(sbeTlPrefKey()) || '', 10); } catch (e) {}
  const small = sbeAudioSmall();
  if (v !== v) return small ? sbeTlFloor(true) : sbeTlRoof(false);
  return sbeTlClamp(v, small ? sbeTlRoof(true) : SBE_TL_MAX_H, small);
}
function sbeTlPrefWrite(px) {
  try {
    localStorage.setItem(sbeTlPrefKey(), String(Math.round(sbeNum(px, sbeTlFloor()))));
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// PICTURE MODE AND SOUND MODE
// ---------------------------------------------------------------------------
// "I don't like that the audio editing mode is automatic and moves the screens
// up. It's really weird… The automatic changing of the size of the timeline if
// you are going around with audio is really bad. I think a button is warranted
// where you can enter sound editing mode, and then you see the sound very big
// and the image very little."
//
// So the split has TWO STATES AND ONE SWITCH, and nothing else ever moves it.
// Picture mode (the default): the sound lanes are thin strips, the timeline sits
// at the height you last gave it, the picture takes the rest. Sound mode: every
// sound lane at full height, the timeline as tall as the column allows, the
// picture at its floor. The switch is the ⌁ button on the tool row, ⇧A, and the
// ▾ on the A1 head — the same control three times. No hover, click, selection,
// playback or timer changes it: the lanes that used to size themselves 2.4s
// after the last touch were exactly the "weirdness" the owner named.
//
// The choice is THIS BROWSER'S, next to the timeline height and for the same
// reason (see sbeTlPrefRead): a window's shape is not the film's data.
function sbeModeRead() {
  let v = '';
  try { v = localStorage.getItem('phos_sbe_mode') || ''; } catch (e) {}
  return v === 'sound' ? 'sound' : 'picture';
}
function sbeModeWrite(v) {
  try { localStorage.setItem('phos_sbe_mode', v === 'sound' ? 'sound' : 'picture'); } catch (e) {}
}

// IS THE EDITOR IN SOUND MODE? Guarded because the height functions ask this
// from inside SBE's own initialiser, before SBE exists — it may not throw.
function sbeSoundMode() {
  try { return !!(SBE && SBE.mode === 'sound'); } catch (e) { return false; }
}
// The lane table's second height is on screen whenever we are NOT in sound
// mode. Every height function reads this, and it has exactly one input.
function sbeAudioSmall() { return !sbeSoundMode(); }

// THE ONE WRITER of the mode. Nothing here resizes an element: it flips the
// class the CSS reads, swaps in the mode's own remembered timeline height, and
// sbeFitMonitors gives the difference to — or takes it from — the picture.
function sbeSoundModeSet(on, opts) {
  const want = !!on;
  const was = sbeSoundMode();
  SBE.mode = want ? 'sound' : 'picture';
  sbeModeWrite(SBE.mode);
  const plan = sbeEl('sbTimeline');
  if (plan && plan.classList) {
    plan.classList.toggle('is-asmall', !want);
    plan.classList.toggle('is-sound', want);
  }
  // A HEIGHT THAT JUMPS READS AS A BUG, so the lanes and their heads carry a
  // transition — but only while this class is on the body, so the drag handle,
  // which moves the same numbers sixty times a second, stays instant. Not on
  // the open of a document: there is nothing on screen yet to animate from.
  const quiet = !!(opts && opts.quiet);
  if (was !== want && !quiet && typeof document === 'object' && document && document.body) {
    document.body.classList.add('sbe-aanim');
    if (SBE.aAnim) clearTimeout(SBE.aAnim);
    SBE.aAnim = setTimeout(() => {
      SBE.aAnim = null;
      if (document.body) document.body.classList.remove('sbe-aanim');
      // THE WAVEFORMS ARE DRAWN, NOT STYLED: the soundtrack's canvas carries a
      // backing store and every strip's waveform is emitted at its own height,
      // so both are re-issued at the height they actually landed on.
      SBE.laneAt = -1;
      sbePaint();
    }, 220);
  }
  // Each mode remembers its own height: the picture mode's handle position is
  // not what you want the moment you go to sound, and vice versa.
  SBE.tlH = sbeTlPrefRead();
  sbeApplyTl(sbeTlClamp(SBE.tlH, SBE.tlMax));
  sbePaintPanels();
  if (!quiet) sbePaint();
}

// FILM-57: A TOAST THAT DESCRIBES THE SCREEN OUTLIVES THE SCREEN. Picture
// mode / Sound mode / side-panels-hidden are not news the user still needs
// once they have switched to Storyboard or another tab — "Picture mode —
// the picture takes the height…" turning up over a shot list describes a
// screen that is not there. phosToast (queue.js) is a shared, global stack
// with no notion of which tab asked for a message, and rightly so — most of
// this file's 100+ toasts (a save failed, a take landed, a render finished)
// are exactly as true after a tab switch as before it. Only the handful that
// describe the CURRENT ON-SCREEN LAYOUT are wrong once you have left, so
// only those go through here: tagged, and swept on the one signal this file
// already has for "the user is leaving" (sbeSuspend, called from
// workflowSwitch whenever the active tab stops being 'editor').
function sbeViewToast(message, opts) {
  if (typeof phosToast !== 'function') return null;
  const el = phosToast(message, opts);
  if (el && el.dataset) el.dataset.sbeViewToast = '1';
  return el;
}
function sbeSweepViewToasts() {
  if (typeof document !== 'object' || !document || !document.querySelectorAll) return;
  document.querySelectorAll('.phos-toast[data-sbe-view-toast="1"]')
    .forEach(el => { try { el.remove(); } catch (e) {} });
}

function sbeSoundModeToggle() {
  const on = !sbeSoundMode();
  sbeSoundModeSet(on);
  sbeViewToast(on
    ? T('editor.sound_mode_every_sound_lane', 'Sound mode — every sound lane at full height, the picture small. ⇧A or the ⌁ button brings the picture back.')
    : T('editor.picture_mode_the_picture_takes', 'Picture mode — the picture takes the height, the sound lanes are thin. Click a sound to select it; ⇧A for sound mode.'),
    { duration: 4000 });
}

// THE VIEW GROUP'S OWN STATE, painted in one place: Source, Inspector, Sound
// and Panels in the header. PRESSED MEANS SHOWING — every one of the four is
// filled while its panel is on screen, and its tooltip says what a click will
// make appear or disappear. Cheap, so sbePaintChrome calls it on every paint.
function sbeViewTip(btn, pressed, name, onText, offText, keyId) {
  if (!btn || !btn.classList) return;
  btn.classList.toggle('is-on', pressed);
  btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  btn.title = name + ' — ' + (pressed ? onText : offText) + sbeKeyHint(keyId);
}
function sbePaintPanels() {
  sbeViewTip(sbeEl('sbeSoundBtn'), sbeSoundMode(), T('editor.sound_mode', 'Sound mode'),
    T('editor.on_the_sound_lanes_are', 'on: the sound lanes are at full height and the picture is small. Click for picture mode — thin lanes, big picture.'),
    T('editor.off_click_to_open_every', 'off. Click to open every sound lane at full height; the picture gets small.'),
    'editor.soundMode');
  sbeViewTip(sbeEl('sbeInspectBtn'), !!SBE.inspect, T('editor.inspector', 'Inspector'),
    T('editor.showing_on_the_right_click', 'showing on the right. Click to hide it; the monitors take the width.'),
    T('editor.hidden_click_to_show_the', 'hidden. Click to show the right-hand panel: speed, fades, brightness, zoom, transitions and titles for what is selected.'),
    'editor.inspector');
  sbeViewTip(sbeEl('sbeSrcBtn'), sbeSrcShown(), T('editor.source_monitor', 'Source monitor'),
    T('editor.showing_on_the_left_click', 'showing on the left. Click to hide it; the Program monitor stays the size it is.'),
    T('editor.hidden_click_to_show_the_2', 'hidden. Click to show the left screen, where a clip from the media pool or the timeline plays before you cut it in.'),
    '');
  sbeViewTip(sbeEl('sbePanelsBtn'),
    !(document.body && document.body.classList.contains('ed-focus')), T('editor.side_panels', 'Side panels'),
    T('editor.showing_the_tabs_the_media', 'showing: the tabs, the media pool and the queue. Click to hide them and give the cut the whole window.'),
    T('editor.hidden_click_to_bring_back', 'hidden. Click to bring back the tabs, the media pool and the queue.'),
    'editor.panels');
}

// ---- THE INSPECTOR IS A PANEL YOU OPEN ------------------------------------
// "I'm not sure how useful it is to have the right-side thingy… It shouldn't be
// open like this all the time, only when it's necessary." ☰ under the picture,
// ⌘I, or a double-click on a clip. Remembered per browser, never in the film.
function sbeInspectRead() {
  let v = '';
  try { v = localStorage.getItem('phos_sbe_inspect') || ''; } catch (e) {}
  return v === 'open';
}
function sbeInspectSet(on) {
  SBE.inspect = !!on;
  try { localStorage.setItem('phos_sbe_inspect', SBE.inspect ? 'open' : 'closed'); } catch (e) {}
  const rail = sbeEl('sbeRail');
  if (rail) rail.hidden = !SBE.inspect;
  sbePaintPanels();
  sbePaint();
}
function sbeInspectToggle() { sbeInspectSet(!SBE.inspect); }

// ---- THE SOURCE MONITOR IS A GUEST ----------------------------------------
// On screen while a pool clip is loaded, or while it was asked for; gone the
// rest of the time, and the Program monitor takes the width back.
function sbeSrcRead() {
  let v = '';
  try { v = localStorage.getItem('phos_sbe_src') || ''; } catch (e) {}
  return v !== 'hidden';
}
function sbeSrcWrite(on) {
  try { localStorage.setItem('phos_sbe_src', on ? 'shown' : 'hidden'); } catch (e) {}
}
function sbeSrcShown() { return !!(SBE.source || SBE.srcOn); }
function sbeSrcMonToggle() {
  if (sbeSrcShown()) { sbeSrcClose(); return; }
  SBE.srcOn = true;
  sbeSrcWrite(true);
  sbePaintSource();
  sbePaintPanels();
  sbePaint();
}
function sbeSrcClose() {
  sbeSrcStop();
  SBE.source = null;
  SBE.srcIndex = -1;
  SBE.srcOn = false;
  sbeSrcWrite(false);
  const v = sbeEl('sbeSrcVideo');
  if (v) { try { v.pause(); } catch (e) {} v.classList.remove('is-on'); }
  const img = sbeEl('sbeSrcStill');
  if (img) img.classList.remove('is-on');
  const list = document.getElementById('edPoolList');
  if (list && list.querySelectorAll) {
    for (const el of list.querySelectorAll('.is-source')) el.classList.remove('is-source');
  }
  sbePaintSource();
  sbePaintPanels();
  sbePaint();
}

// ---- FULL SCREEN ------------------------------------------------------------
// "There should be an option to see the video in full screen on the actual
// screen." The browser's own Fullscreen API on the Program monitor; Esc, or
// the key again, brings it back. Space and the arrows keep working there
// because the keydown handler is on the document, not the stage.
function sbeFullscreen() {
  const stage = sbeEl('sbeStage');
  if (!stage) return;
  try {
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    if (stage.requestFullscreen) stage.requestFullscreen();
    else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen();
  } catch (e) {}
}

// ---- THE APP'S OWN PANELS -----------------------------------------------------
// Photoshop's Tab: hide the left column (workflow tabs, media pool, queue) so
// the cut has the window. ` on the keyboard, the ▯ button in the header.
function sbePanelsRead() {
  let v = '';
  try { v = localStorage.getItem('phos_sbe_panels') || ''; } catch (e) {}
  return v === 'hidden';
}
function sbePanelsApply(hidden) {
  if (typeof document !== 'object' || !document || !document.body) return;
  document.body.classList.toggle('ed-focus', !!hidden);
  try { localStorage.setItem('phos_sbe_panels', hidden ? 'hidden' : 'shown'); } catch (e) {}
  sbePaintPanels();
}
function sbePanelsToggle() {
  const hidden = !(document.body && document.body.classList.contains('ed-focus'));
  sbePanelsApply(hidden);
  sbePaint();
  if (hidden) {
    sbeViewToast(T('editor.side_panels_hidden_the_media', 'Side panels hidden — the media pool and the queue are out of the way. ` (or Panels in the View group) brings them back.'),
                { duration: 4000 });
  }
}

// ONE CLICK ON A THIN LANE SELECTS WHAT WAS CLICKED — and nothing moves. The
// verbs on the tool row (mute, delete sound, unlink, resync, duplicate) all act
// on the selection, so most of what you do to a sound never needs the lanes
// open. A double-click on a thin lane is sound mode.
function sbeAudioOpenFrom(ev) {
  const blk = (ev && ev.target && ev.target.closest)
    ? ev.target.closest('.sbe-tstrip, .sbe-aclip, .sbe-music-clip') : null;
  if (blk && blk.classList.contains('sbe-tstrip')) {
    sbeTsSelectOne(blk.dataset.strip);
  } else if (blk && blk.id === 'sbeMusicClip') {
    SBE.sel = '@music'; SBE.selSet = []; SBE.tsSet = []; SBE.selLane = '';
  } else if (blk && blk.dataset && blk.dataset.id) {
    sbeSelectOne(blk.dataset.id);
    SBE.selLane = blk.dataset.id; SBE.tsSet = [];
  }
  sbePaint();
  if (ev && ev.preventDefault) ev.preventDefault();
}

// ---------------------------------------------------------------------------
// LOADING AND SAVING
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// THE EDITOR TAB — the surface, and which document is in it
// ---------------------------------------------------------------------------
// The document id is NOT the open board's id any more. It is remembered, it
// survives a tab switch and a reload, and it can be nothing at all: an Editor
// that only exists inside an open storyboard is an editor most clips can never
// reach. `edDoc()` and `edRemember()` are the whole of that memory.
function edDoc() {
  try { return localStorage.getItem('phos_ed_doc') || ''; } catch (e) { return ''; }
}
function edRemember(id) {
  try {
    if (id) localStorage.setItem('phos_ed_doc', id);
    else localStorage.removeItem('phos_ed_doc');
  } catch (e) {}
}

// Exactly one of the two states is on screen: a document, or the invitation
// to pick one. `hidden` alone, no classes — #edStage is a plain flex column.
function edShow(which) {
  const doc = document.getElementById('sbTimeline');
  const empty = document.getElementById('edEmpty');
  if (doc) doc.hidden = (which !== 'doc');
  if (empty) empty.hidden = (which !== 'empty');
  const stage = document.getElementById('edStage');
  if (stage) stage.scrollTop = 0;
}

// Entering the tab. Re-entry is not re-opening: if the document is already
// loaded it is resumed, because a tab switch is not a close.
function edInit() {
  if (SBE.open && SBE.id) { sbeResume(); return; }
  const last = edDoc();
  if (last) {
    // A remembered id can point at a film that was deleted while the Editor
    // was closed. Opening it must fail into the picker, not into a red box —
    // the silent-failure restore the review flagged.
    sbeOpen(last, { onMissing: () => { edRemember(''); edShowPicker(); } });
    return;
  }
  edShowPicker();
}

// THE EDITOR NEVER OPENS ON A START SCREEN. With no document it opens an
// empty timeline: a fresh sequence named by date, ready for a drag or a +.
// The server keeps it out of every list until it holds a first clip, and
// reuses it, so opening the Editor again does not pile up empty boards.
// The old pick-a-sequence screen (#edEmpty) is only the fallback when the
// panel does not answer.
async function edShowPicker() {
  if (ED.starting) return ED.starting;
  const opened = ED.opened;
  ED.starting = (async () => {
    let r = null;
    try {
      r = await (await fetch('/storyboard/new-sequence', { method: 'POST', body: new URLSearchParams() })).json();
    } catch (e) { r = null; }
    if (ED.opened !== opened) return;      // a film was opened meanwhile ("Open in Editor" on a clip): the empty one does not cover it
    if (r && r.ok && r.id) {
      // An empty sequence has no clips of its own: the pool opens on the
      // generations, the source that always has something.
      edPoolSrc('gallery');
      edOpenBoard(r.id);
      return;
    }
    edShow('empty');
    const box = document.getElementById('edPick');
    if (box) box.innerHTML = '<span class="sbe-note">The panel did not answer.</span>' +
      '<button type="button" onclick="edShowPicker()">Try again</button>';
  })();
  try { await ED.starting; } finally { ED.starting = null; }
}

// A new sequence is real from its first clip: saved then, not left as
// unsaved changes. From there on it is an ordinary sequence in every list.
function edSaveOnFirstClip(wasEmpty) {
  if (wasEmpty && (SBE.clips || []).length && SBE.open && SBE.id) {
    try { sbeSave(true); } catch (_) {}
  }
}

// A new empty sequence from the sequence menu. An already empty one is not
// duplicated: there is nothing to start over.
async function sbeFilmsNew() {
  sbePopCloseAll('');
  if (SBE.open && !(SBE.clips || []).length) {
    phosToast(T('editor.this_sequence_is_already_empty', 'This sequence is already empty. Drag clips in.'), { duration: 3000 });
    return;
  }
  await edShowPicker();
}

// Rename in place: the name in the header turns into a field.
function sbeRename() {
  sbePopCloseAll('');
  const ttl = sbeEl('sbeTitle');
  if (!ttl || !SBE.id || ttl.querySelector('input')) return;
  const id = SBE.id, current = SBE.title || ttl.textContent;
  const input = document.createElement('input');
  input.type = 'text'; input.value = current; input.className = 'sb-board-rename';
  input.setAttribute('aria-label', T('editor.sequence_name', 'Sequence name'));
  const done = (save) => {
    const next = input.value.trim();
    ttl.textContent = (save && next) || current;
    if (save && next && next !== current) {
      SBE.title = next;
      fetch('/storyboard/save', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, board: { id: id, title: next } }) })
        .then(r => r.json()).then(r => {
          if (!r || !r.ok) { phosToast((r && r.error) || 'Could not rename that sequence.', { kind: 'danger' }); }
        }).catch(() => {});
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape') { input.value = current; input.blur(); }
  });
  input.addEventListener('blur', () => done(true), { once: true });
  ttl.textContent = '';
  ttl.appendChild(input);
  input.focus(); input.select();
}

// The sentence on an empty track. Which one depends on the media pool, so it
// is repainted whenever the pool is (edPoolPaint).
function edTrackHintHtml() {
  const rows = (ED.rows || []).filter(r => r.kind !== 'sound');
  if (!rows.length) {
    return T('editor.nothing_to_add_yet_make', 'Nothing to add yet. Make a clip in Video or One Shot and it shows up in the media pool.');
  }
  return T('editor.drag_clips_here_or_press', 'Drag clips here, or press + on a clip.') +
    '<button type="button" class="ghost-btn sbe-track-all" onclick="edPoolAddAll()">' +
    (rows.length === 1 ? T('editor.add_the_clip', 'Add the clip') : T('editor.add_these', 'Add these ') + rows.length + T('editor.clips_in_order', ' clips in order')) + '</button>';
}
function edTrackHintRefresh() {
  const el = document.querySelector('.sbe-track-empty:not(.sbe-ovlane-empty)');
  if (el) el.innerHTML = edTrackHintHtml();
}
async function edPoolAddAll() {
  const list = document.getElementById('edPoolList');
  const rows = (list || {})._rows || [];
  // Everything but a film's own shots is listed newest first; on the track the oldest comes first.
  const order = rows.map((_, i) => i);
  if (!rows.some(r => r.from)) order.reverse();
  for (const i of order) {
    if (rows[i].kind === 'sound') continue;
    await edPoolAdd(i);
  }
}

// The one door, from anywhere: the rail's step 3, a board row, the picker.
function edOpenBoard(id) {
  try { _uiEvent('feature_used', {feature: 'editor_open'}); } catch (_) {}
  if (!id) return;
  if (typeof workflowSwitch === 'function') workflowSwitch('editor');
  sbeOpen(id);
}

function sbeOpen(id, opts) {
  const want = String(id || SBE.id || edDoc() || '');
  if (!want) { edShowPicker(); return; }
  ED.opened = (ED.opened || 0) + 1;
  // FILM-16: OPENING THE FILM THAT IS ALREADY OPEN IS NOT A LOAD. Falling
  // through below calls `sbeLoad()` NON-QUIET, which always adopts the
  // server's last SAVED document over whatever is on screen — so "Open in
  // Editor" on the film you are already cutting (the rail's step 3, or
  // coming back from Storyboard to check a prompt) silently discarded every
  // edit since the last Save. sbeResume() is exactly the right verb for
  // re-entering a document that is already open: it shows the screen,
  // restarts the clock, and re-reads QUIETLY — which, unlike this path,
  // protects unsaved work (sbeLoad's `quiet` branch, sbeAdoptMeta).
  if (SBE.open && SBE.id === want) { sbeResume(); return; }
  if (SBE.open && SBE.id && SBE.id !== want) sbeCloseDoc({ quiet: true });
  SBE.open = true;
  SBE.id = want;
  SBE.onMissing = (opts && opts.onMissing) || null;
  edRemember(want);
  // The title comes off the edit payload (it always carried one). Reading it
  // off the open board tied the Editor's header to the Storyboard's state.
  SBE.title = (SBE.id === SB.id
    ? ((((SB.payload || {}).board) || {}).title || '') : '') || SBE.title || 'Editor';
  sbeEl('sbeTitle').textContent = SBE.title;
  edShow('doc');
  // The split, the inspector and the app's panels come up the way this
  // browser left them — and stay that way until a toggle is pressed.
  sbeSoundModeSet(sbeModeRead() === 'sound', { quiet: true });
  const rail = sbeEl('sbeRail');
  if (rail) rail.hidden = !SBE.inspect;
  sbePanelsApply(sbePanelsRead());
  sbeSetState('loading…', '');
  sbeLoad();
  if (SBE.timer) clearInterval(SBE.timer);
  SBE.timer = setInterval(sbeTick, 1500);
  window.addEventListener('resize', sbePaint);
  if (typeof edPoolRefresh === 'function') edPoolRefresh();
}

// Leaving the TAB. The document stays open — clips, undo stack, playhead and
// all — and only the things that cost something while nobody is looking stop.
function sbeSuspend() {
  if (!SBE.open) return;
  sbeStop();
  sbeSrcStop();          // both screens, or the left one plays on in a tab nobody is looking at
  // FILM-57: any toast describing THIS screen leaves with it.
  sbeSweepViewToasts();
  // FILM-29: NOT A SAVE. Switching tabs is not the user pressing Save — it is
  // exactly the "autosave to edit.json" the owner refused, wearing the name
  // of a different button (sbeCloseDoc already got this right; this call
  // sat right next to it writing the real document instead). The backup lane
  // is what a leave-without-saving is for; it never touches edit.json or the
  // revision, and the recovery chip on the way back offers it like any other
  // snapshot.
  if (SBE.dirty && !SBE.conflict) sbeBackup(true);
  if (SBE.timer) { clearInterval(SBE.timer); SBE.timer = null; }
  window.removeEventListener('resize', sbePaint);
}

function sbeResume() {
  if (!SBE.open) return;
  edShow('doc');
  if (SBE.timer) clearInterval(SBE.timer);
  SBE.timer = setInterval(sbeTick, 1500);
  window.removeEventListener('resize', sbePaint);
  window.addEventListener('resize', sbePaint);
  sbePaint();
  sbeLoad(true);
  if (typeof edPoolRefresh === 'function') edPoolRefresh();
}

// Closing the DOCUMENT. This is the only thing that drops SBE.open, and it is
// reached from Esc, from the header's Close, and from opening another film.
function sbeCloseDoc(opts) {
  sbeStop();
  sbeVersionsClose();     // a picker for a document that is gone is a lie
  // NOT A SAVE. Leaving the tab is not the user asking for his draft to be
  // rewritten; the backup is what catches the work, and the offer on the way
  // back in is what returns it.
  if (SBE.open && SBE.dirty && !SBE.conflict) {
    // Fire-and-forget, because leaving is not a thing to be refused — but
    // SAID OUT LOUD if it did not land, since after this the only copy of
    // those minutes was the one that was not written.
    const was = SBE.title || 'this draft';
    sbeBackup(true).then(kept => {
      if (!kept) {
        phosToast(T('editor.the_unsaved_changes_in', 'The unsaved changes in "') + was + T('editor.could_not_be_backed', '" could not be backed ') +
                  T('editor.up_before_it_closed_open', 'up before it closed. Open it again and press Save if it ') +
                  T('editor.still_has_them', 'still has them.'), { kind: 'danger', duration: 9000 });
      }
    });
  }
  if (SBE.timer) { clearInterval(SBE.timer); SBE.timer = null; }
  if (SBE.saveTimer) { clearTimeout(SBE.saveTimer); SBE.saveTimer = null; }
  SBE.open = false;
  SBE.id = '';
  SBE.clips = [];
  SBE.markers = [];       // EDITOR-1: a closed film's markers leave with it
  SBE.undo.length = 0; SBE.redo.length = 0;
  // The soundtrack field belongs to the document that just closed (SB5-11).
  SBE.musicFor = '';
  const musicBox = sbeEl('sbeMusic');
  if (musicBox) musicBox.value = '';
  window.removeEventListener('resize', sbePaint);
  if (!(opts && opts.quiet)) { edRemember(''); edShowPicker(); }
}

// Kept under its old name because it is the door Esc and the header use.
function sbeClose() { sbeCloseDoc(); }

// The film this cut belongs to, in the tab that owns films. One direction of
// the door the rail's step 3 opens the other way.
function sbeGoToBoard() {
  if (!SBE.id) return;
  if (typeof workflowSwitch === 'function') workflowSwitch('storyboard');
  if (typeof sbOpenAt === 'function') sbOpenAt(SBE.id, 'shots');
}

// The document is gone and nothing about it is worth keeping.
function sbeTeardown() { sbeCloseDoc({ quiet: true }); }

// SWITCHING FILMS FROM INSIDE THE EDITOR. The document fills the stage, the
// name in the header looked like a control and did nothing, and the only way
// to another film was ⋯ → Close → the picker. The name drops the list now.
// Picking a film goes through the one door (edOpenBoard → sbeOpen), which
// closes this document the way Close does: unsaved work is backed up first.
async function sbeFilmsToggle() {
  const pop = sbeEl('sbeFilmsMenu');
  if (!pop) return;
  const opening = pop.hidden;
  sbePopToggle('sbeFilmsMenu', 'sbeFilmsBtn');
  if (!opening) return;
  const list = sbeEl('sbeFilmsList');
  const note = sbeEl('sbeFilmsNote');
  list.innerHTML = '';
  note.hidden = false;
  note.textContent = 'reading your __SEQS__…';
  let boards;
  try {
    const r = await (await fetch('/storyboard/list')).json();
    // FILM-43: `b.clips` counts board SHOTS with an output file — right
    // for "X of Y rendered", wrong for "does this film have something to
    // edit". A film cut from Video-tab or imported clips has a timeline
    // and no shots of its own, so filtering on `clips > 0` alone dropped
    // it from this list even though "No other __SEQ__ has clips yet" was
    // never true for it. `has_timeline` is edit.json's own existence.
    boards = ((r && r.boards) || [])
      .filter(b => (b.clips || 0) > 0 || b.has_timeline || b.id === SBE.id);
  } catch (e) {
    note.textContent = T('editor.the_panel_did_not_answer', 'The panel did not answer — try again.');
    return;
  }
  if (pop.hidden) return;              // closed while the list was on its way
  note.hidden = boards.length > 1;
  if (boards.length <= 1) note.textContent = 'No other __SEQ__ has clips yet.';
  list.innerHTML = boards.map(b => {
    const cur = b.id === SBE.id;
    const n = b.has_timeline ? (b.edit_clips || 0) : (b.clips || 0);
    const len = (b.has_timeline && b.edit_duration)
      ? ' · ' + sbeFmtTime(b.edit_duration).replace(/\.\d+$/, '') : '';
    return '<button type="button" role="menuitem" class="ghost-btn' +
      (cur ? ' is-current' : '') + '"' + (cur ? ' aria-current="true"' : '') +
      ' onclick="sbeFilmsPick(\'' + escapeHtml(b.id) + '\')"' +
      ' title="' + escapeHtml(b.title || b.id) + '">' +
      '<span class="name" dir="auto">' + escapeHtml(b.title || b.id) + '</span>' +
      '<span class="sub">' + (cur ? T('editor.open', 'open · ') : '') + n + ' clip' + (n === 1 ? '' : 's') +
      len + (b.updated_at ? ' · ' + edAgo(b.updated_at) : '') +
      '</span></button>';
  }).join('');
}

function edAgo(ts) {
  const d = new Date(ts * 1000), now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function sbeFilmsPick(id) {
  sbePopCloseAll('');
  if (!id || id === SBE.id) return;
  edOpenBoard(id);
}

// Every film, as the picker shows them: Close, said from where it is wanted.
function sbeFilmsAll() {
  sbePopCloseAll('');
  sbeClose();
}

async function sbeLoad(quiet) {
  // WHICH LOAD THIS IS, AND FOR WHICH FILM (SB5-03). A response used to be
  // adopted whenever it arrived: open A, switch to B before A answered, and
  // A's clips, revision and soundtrack landed under B's id — a Save then
  // wrote A's arrangement into B. Only the newest load of the film still on
  // screen may be adopted.
  const id = SBE.id;
  const gen = SBE.loadGen = (SBE.loadGen || 0) + 1;
  let r;
  try {
    r = await (await fetch('/storyboard/edit?id=' + encodeURIComponent(id)
              + '&session=' + encodeURIComponent(SBE.session))).json();
  } catch (e) {
    if (!quiet && SBE.id === id) sbeSetState('the panel did not answer', 'dirty');
    return;
  }
  if (!SBE.open || SBE.id !== id || gen !== SBE.loadGen) return;
  if (!r || !r.ok) {
    // THE DOCUMENT IS GONE, not broken. A remembered id whose film was
    // deleted has to land on the picker — the Editor's own empty state — and
    // not on an error box for a film the user never asked to open.
    if (SBE.onMissing && r && !r.corrupt) {
      const fn = SBE.onMissing;
      SBE.onMissing = null;
      SBE.open = false; SBE.id = '';
      if (SBE.timer) { clearInterval(SBE.timer); SBE.timer = null; }
      fn();
      return;
    }
    // A corrupt edit.json is NEVER silently replaced — the server says so and
    // the only honest thing to do is repeat it.
    sbeShowDocError(r && r.corrupt
      ? (r.error || 'edit.json is corrupt') + T('editor.nothing_was_overwritten_fix_or', ' — nothing was overwritten. Fix or delete the file beside the board.')
      : ((r && r.error) || 'could not read this timeline'));
    return;
  }
  // A QUIET RE-READ NEVER REPLACES UNSAVED WORK. Prepare finishing, a tab
  // coming back into view and a clip landing all re-read the SAVED document
  // to pick up proxies and new shots — and adopting it threw away every edit
  // made since the last Save and marked the timeline clean. With work on
  // screen, take the facts around the arrangement and leave the arrangement.
  if (quiet && (SBE.dirty || SBE.saving || SBE.conflict)) { sbeAdoptMeta(r); return; }
  sbeAdopt(r, quiet);
}

// THE FACTS AROUND AN ARRANGEMENT, WITHOUT THE ARRANGEMENT. Everything a
// re-read is FOR — proxies Prepare just built, shots rendered since, relink
// offers, the Prepare state — and nothing the user edits: clips, overlays,
// transitions, tracks, the soundtrack, the revision and the undo history all
// stay exactly as they are on screen.
function sbeAdoptMeta(r) {
  SBE.proxyUrl = r.proxy_url || SBE.proxyUrl;
  SBE.unplaced = r.unplaced || [];
  SBE.pool = r.clips || [];
  SBE.relink = r.relink || [];
  SBE.offline = r.offline || [];
  SBE.sections = r.sections || SBE.sections || [];
  SBE.prepare = r.prepare || {};
  const px = {};
  for (const c of (((r.edit || {}).clips) || []).concat(r.clips || [])) {
    if (c && c.path && c.proxy) px[c.path] = c.proxy;
  }
  for (const c of (SBE.clips || [])) {
    if (c && c.path && px[c.path]) c.proxy = px[c.path];
  }
  sbePaintRelink();
  sbePaintOffline();
  if (ED.src === 'film') edPoolRefresh();
  sbeFetchPeaks();
  sbePaint();
}

function sbeAdopt(r, quiet) {
  SBE.onMissing = null;
  // The payload has always carried the title; the Editor now uses it, so the
  // header names the film it is cutting rather than whatever board is open.
  if (r.title) {
    SBE.title = r.title;
    const t = sbeEl('sbeTitle');
    if (t) t.textContent = SBE.title;
  }
  SBE.edit = r.edit || {};
  // A track without a path (Remove's `{removed: true}`) is no track.
  SBE.audio = (SBE.edit.audio && SBE.edit.audio.path) ? SBE.edit.audio : null;
  SBE.beats = SBE.edit.beats || null;
  SBE.revision = sbeNum(SBE.edit.revision, 0);
  SBE.proxyUrl = r.proxy_url || '';
  SBE.unplaced = r.unplaced || [];
  SBE.pool = r.clips || [];
  SBE.relink = r.relink || [];
  SBE.offline = r.offline || [];
  SBE.sections = r.sections || [];
  SBE.prepare = r.prepare || {};
  if (r.drafts) SBE.drafts = r.drafts;
  if (r.active_draft !== undefined) SBE.activeDraft = r.active_draft || '';
  SBE.backup = r.backup || null;
  SBE.backupHidden = false;          // a NEW offer is not the one dismissed
  SBE.overlays = (SBE.edit.overlays || []).map(o => Object.assign({}, o));
  // The overlay previews are per film: a new load forgets what the last film
  // asked for, so a preview built since is picked up from `o.preview`.
  SBE.ovPreviews = {}; SBE.ovAsked = {}; SBE.ovFailed = {};
  SBE.transitions = (SBE.edit.transitions || []).map(t => Object.assign({}, t));
  SBE.tracks = sbeTsCopy(SBE.edit.audio_tracks || []);
  // EDITOR-1: THE MARKERS ARE THE DOCUMENT'S TOO. They were never read back,
  // so a reopened film showed none and the previous film's stayed on screen.
  SBE.markers = (SBE.edit.markers || []).map(m => Object.assign({}, m));
  SBE.tsSet = []; SBE.tsDrag = null; SBE.tsDrop = null; SBE.selLane = '';
  SBE.ovSel = '';
  SBE.txSel = '';
  SBE.clips = sbeAdoptGaps((SBE.edit.clips || []).map(c => Object.assign({}, c)));
  sbeLayout(SBE.clips);
  // A loaded bed is as the document says; only a length change from here on
  // refits it (sbeRtFollow).
  SBE.rtLen = sbeFilmDuration(SBE.clips);
  SBE.dirty = false;
  SBE.conflict = 0;
  SBE.errors = {};
  sbeEl('sbeConflict').hidden = true;
  // The auto-key receipt is about ONE placement on the timeline that was just
  // replaced. Carrying it across a load would leave an "undo" pointing at an
  // overlay id that is no longer in the document.
  if (typeof sbeKeyedDismiss === 'function') sbeKeyedDismiss();
  sbePaintNotices();
  // THE SOUNDTRACK FIELD FOLLOWS THE DOCUMENT (SB5-11). It used to be filled
  // only when empty and never cleared, so after film A (song A) the field
  // still held song A when film B opened: B previewed its own soundtrack and
  // Render, Prepare and Auto-edit posted A's as an explicit override — and
  // an explicit `music` outranks the document's own on the server. A new
  // document (or draft) resets it to that document's track, or to nothing;
  // a re-read of the same one keeps whatever the user typed.
  const musicBox = sbeEl('sbeMusic');
  const docKey = SBE.id + '\n' + (SBE.activeDraft || '');
  if (SBE.musicFor !== docKey) {
    SBE.musicFor = docKey;
    musicBox.value = (SBE.audio && SBE.audio.path) || '';
  } else if (SBE.audio && SBE.audio.path && !musicBox.value) {
    musicBox.value = SBE.audio.path;
  }
  sbePaintMusicName();
  // The saved mode wins over the control's default, or reopening a film would
  // silently re-arm `replace` on a timeline that was mixed `under`.
  sbeSetMusicMode((SBE.audio && SBE.audio.mode) || 'under');
  sbeSetState((r.generated && (SBE.clips || []).length) ? 'cut by the auto-editor' : sbeSavedText(),
              (r.generated && (SBE.clips || []).length) ? 'saved' : sbeSavedKind());
  sbeSyncMusic();
  sbePaintDraft();
  sbePaintRecovery();
  sbePaintRelink();
  sbePaintOffline();
  sbeDeliverPaint();
  if (typeof sbeRenderChipFor === 'function') sbeRenderChipFor(SBE.id);
  if (ED.src === 'film') edPoolRefresh();
  sbeFetchPeaks();
  // FILM-57: THE PLAYHEAD IS THE FILM'S, NOT THE TAB'S. It used to survive a
  // switch to a different film, so a short film opened after a long one
  // could land PAST ITS OWN END — black, on open, with nothing playing and
  // no obvious reason why. A genuine open (never a quiet re-read, which
  // must not move anything the user is looking at) starts at the top, like
  // opening a file anywhere else does.
  if (!quiet) SBE.playhead = 0;
  // FILM-57: UNDO SURVIVES A RELOAD, when it is safe to trust — see
  // sbeRestoreUndoIfFresh's own comment on the fingerprint check. A genuine
  // open is the one moment the just-adopted content is known and can be
  // compared; a quiet re-read must not touch the stack any more than it
  // touches anything else the user is looking at.
  if (!quiet) sbeRestoreUndoIfFresh();
  // FILM-39: OPEN LONG FILMS AT FIT. The default zoom showed about 10s of a
  // 2:52 film with no sign there was more — the rest was a scroll nobody was
  // told about. Only on a genuine OPEN (never a quiet re-read, which must
  // not touch the view the user already set), and only when the film would
  // not fit at the current zoom — a short film is unaffected, since "fit"
  // would mean zooming IN, which nobody asked for.
  if (!quiet) {
    const fit = sbeZoomMin();
    if (fit < SBE.pps) SBE.pps = fit;
  }
  sbePaint();
  // Land on a picture, not on black. A timeline that opens dark reads as
  // broken for the second and a half before the first click.
  if (!SBE.playing && !SBE.drag) sbeShowFrameAt(SBE.playhead);
  if (!quiet && r.generated && (SBE.clips || []).length) {
    phosToast(T('editor.no_timeline_existed_so_the', 'No timeline existed, so the auto-editor cut one — every shot at its best window, on the beat.'),
              { duration: 7000 });
  } else if (!quiet && (SBE.clips || []).length) {
    // THE GESTURES, SAID ONCE. The drag rules lived only in the Keys popover,
    // so a first-time user found them by accident. Shown the first time a
    // timeline with clips opens on this Mac, then never again.
    let fresh = false;
    try {
      const KEY = 'phos.editor.firstUseHint';
      if (typeof localStorage !== 'undefined' && !localStorage.getItem(KEY)) {
        localStorage.setItem(KEY, '1'); fresh = true;
      }
    } catch (e) { fresh = false; }   // no storage: no nagging on every open
    if (fresh) {
      phosToast(T('editor.drag_a_clip_to_move', 'Drag a clip to move it · drag its edge to trim · right-click a clip ')
                + T('editor.for_more_the_keys_button', 'for more · the ⌨ Keys button lists every gesture.'), { duration: 9000 });
    }
  }
}

async function sbeFetchPeaks() {
  const id = SBE.id;
  try {
    const res = await fetch('/storyboard/edit/peaks?id=' + encodeURIComponent(id));
    // Another film is on screen now: these peaks, and the track path they
    // carry, are not its soundtrack.
    if (SBE.id !== id) return;
    if (!res.ok) { SBE.peaks = null; SBE.peaksFor = ''; sbePaint(); return; }
    const doc = await res.json();
    if (SBE.id !== id) return;
    // Peaks for a DIFFERENT song than the one now on the track (a Prepare
    // that finished after Undo restored the previous song) must not be
    // installed: the bed's length is read from them, and the restored song
    // would play cut to the other song's duration.
    const cur = String((SBE.audio && SBE.audio.path) || '');
    if (cur && doc && doc.path && String(doc.path) !== cur) {
      SBE.peaks = null; SBE.peaksFor = ''; sbePaint(); return;
    }
    SBE.peaks = sbeDecodePeaks(doc);
    SBE.peaksFor = String(doc.path || '');
    // THE WAVEFORM EXISTS BEFORE THE EDIT KNOWS ABOUT IT. `prepare` writes
    // peaks.json beside the board; only an auto-edit writes the soundtrack
    // INTO edit.json. Showing an empty strip over a track that is right there
    // would be the UI lying about the server's own state — so the axis comes
    // off the peaks document, which carries its own path and duration. This
    // does NOT touch SBE.edit, so nothing here can be saved as if the
    // arrangement had a soundtrack it was never cut to.
    // A track just committed by Prepare has no length until its peaks exist;
    // take it from the peaks document so the music block can be drawn.
    if (SBE.audio && doc && doc.path && SBE.audio.path === String(doc.path)
        && !sbeNum(SBE.audio.duration) && sbeNum(doc.duration)) {
      SBE.audio.duration = sbeNum(doc.duration);
    }
    // ...except when the document says, in so many words, "no soundtrack":
    // `audio: {removed: true}` is what Remove saves (null is every new
    // document's default, so it cannot carry that meaning), and the old
    // peaks.json beside the board must not bring the removed song back.
    if (!SBE.audio && doc && doc.path
        && !(SBE.edit && SBE.edit.audio && SBE.edit.audio.removed)) {
      SBE.audio = { path: String(doc.path), offset: 0, peaks: 'peaks.json',
                    duration: sbeNum(doc.duration) };
      if (!sbeEl('sbeMusic').value) {
        sbeEl('sbeMusic').value = String(doc.path);
        sbePaintMusicName();
      }
    }
  } catch (e) { SBE.peaks = null; SBE.peaksFor = ''; }
  sbePaint();
}

// The soundtrack row, as a name. `sbeMusic` is still the input every other
// caller reads and writes — this only decides which of the two is on screen.
function sbeMusicEditPath(on) {
  const row = sbeEl('sbePrepare');
  if (row && row.classList) row.classList.toggle('is-editing', !!on);
  if (on) { const b = sbeEl('sbeMusic'); if (b && b.focus) { try { b.focus(); b.select(); } catch (e) {} } }
  else sbePaintMusicName();
}

function sbePaintMusicName() {
  // `sbeMusicPath`, NOT `sbeMusicName` — the latter is the label painted onto
  // the music BLOCK down on the timeline, and two elements answering to one
  // id is one element and one bug.
  // THE NAME IS THE DOCUMENT'S TRACK, not whatever is typed in the field.
  // Showing the typed path made the head claim a change that Save, export and
  // reload never saw; a typed path becomes the track only on Prepare.
  const el = sbeEl('sbeMusicPath');
  if (!el) return;
  const full = String((SBE.audio && SBE.audio.path) || '');
  const base = full.split('/').pop() || '';
  el.textContent = base || 'no soundtrack';
  el.title = full || 'No soundtrack yet. Open the music menu, type a path and press Prepare.';
  const rm = sbeEl('sbeMusicRemove');
  if (rm) rm.hidden = !full;
}

// "PROTECTED 4s AGO", or the truth when it is not. Painted from the tick, so
// the number is the real age and not the age it had when something last
// happened to call a setter.
function sbePaintProtected() {
  const el = sbeEl('sbeProtected');
  if (!el) return;
  if (!SBE.open || !SBE.id) { el.hidden = true; return; }
  const age = SBE.backedUpAt ? Math.round((Date.now() - SBE.backedUpAt) / 1000) : null;
  // FILM-38: COLD NOW MEANS EXACTLY WHAT THE WATCHDOG (sbeTick) MEANS BY
  // IT — the oldest unwritten change is older than the grace AND nothing has
  // backed it up since. The comment here used to CLAIM the two could never
  // disagree while actually comparing only against `backedUpAt`, which is
  // cold the instant `dirty` becomes true and `backedUpAt` is not yet set —
  // i.e. on every normal first edit, before the (now near-immediate, see
  // FILM-06) snapshot has had even one network round trip to land. A single
  // brightness change put a red "NOT PROTECTED" in the header on the very
  // next paint. The real alarm was never that impatient; the chip should not
  // have been either. `dirtyAt` freezing during the old stale-session outage
  // is what the comment was guarding against — that outage is closed (see
  // docs/EDITOR_SAVE_MODEL.md §5), and the watchdog itself has used `dirtyAt`
  // safely this whole time.
  const cold = SBE.dirty && !!SBE.dirtyAt
            && (Date.now() - SBE.dirtyAt) > SBE_SAVE_GRACE_MS
            && (SBE.backedUpAt || 0) < SBE.dirtyAt;
  let text;
  if (age === null) text = SBE.dirty ? T('editor.backing_up', 'backing up…') : '';
  else if (i18nLang() !== 'en') text = T('editor.protected_ago', 'protected {ago}', {ago: i18nAgo(age < 60 ? age : Math.round(age / 60) * 60)});
  else if (age < 60) text = 'protected ' + age + T('editor.s_ago', 's ago');
  else text = 'protected ' + Math.round(age / 60) + T('editor.m_ago', 'm ago');
  if (cold) text = T('editor.not_protected', 'NOT PROTECTED — ') + (age === null ? T('editor.not_backed_up_yet', 'not backed up yet') : text);
  // A SECOND EDITOR IS INFORMATION, NEVER A REASON TO STOP. It used to be the
  // reason this tab stopped writing entirely.
  if (SBE.otherEditor) text = (text ? text + ' · ' : '') + T('editor.also_open_elsewhere', 'also open elsewhere');
  // FILM-37: the routine case ("protected 4s ago") used to sit in the header
  // as its own always-visible chip, permanently spending width next to the
  // title/draft-chip/state text — the four of them together are what
  // truncated "saved · rev7" down to "saved · r" at 1366-1440px, well above
  // the breakpoint that was supposed to fold the state text first. An
  // ALARM (cold, or another tab open) earns that width, because it is the
  // one thing in the header that is actionable; the routine case does not,
  // so it moves into the status pill's own tooltip instead — still one
  // click of hovering away, never fully gone.
  const alarm = cold || SBE.otherEditor;
  el.textContent = alarm ? text : '';
  el.hidden = !alarm;
  el.classList.toggle('is-cold', !!cold);
  const pill = sbeEl('sbeState');
  if (pill) pill.title = text || '';
}

// What the header says once the document is as saved as it can be. An empty
// sequence the Editor made itself is not saved yet: nothing is written for it
// until its first clip lands (edSaveOnFirstClip), so it must not claim a
// revision.
function sbeSavedKind() {
  return (!(SBE.clips || []).length && SBE.revision <= 1) ? '' : 'saved';
}
function sbeSavedText() {
  if (!(SBE.clips || []).length && SBE.revision <= 1) {
    return 'not saved yet';
  }
  return T('editor.saved_revision', 'saved \u00b7 revision ') + SBE.revision;
}

function sbeSetState(text, kind) {
  const el = sbeEl('sbeState');
  if (!el) return;
  sbeEl('sbeStateText').textContent = text;
  const NOT_SAVED = T('editor.nothing_is_saved_until_the', 'Nothing is saved until the first clip lands on the timeline.');
  if (text === 'not saved yet') el.title = NOT_SAVED;
  else if (el.title === NOT_SAVED) el.title = '';
  el.classList.toggle('is-dirty', kind === 'dirty');
  el.classList.toggle('is-saved', kind === 'saved');
  el.classList.toggle('is-alarm', kind === 'alarm');
  // The dot beside the draft's name agrees with the chip, always — two
  // indicators that can disagree are one indicator and one bug.
  if (typeof sbePaintDraft === 'function') sbePaintDraft();
  if (typeof sbePaintProtected === 'function') sbePaintProtected();
}

function sbeShowDocError(msg) {
  const box = sbeEl('sbeErrors');
  box.hidden = false;
  box.innerHTML = '<b>' + escapeHtml(String(msg)) + '</b>';
  sbeSetState(T('editor.not_saved', 'not saved'), 'dirty');
}

// Every mutation goes through here: one undo snapshot, one layout, one repaint,
// one debounced save. Nothing else is allowed to touch SBE.clips, which is why
// undo can be a straight array of snapshots rather than a command log.
// ONE UNDO STEP, WHATEVER MOVED. The stack used to hold a bare array of
// clips, which was true for exactly as long as the arrangement was only
// clips: the soundtrack is an object on the timeline now, and an object you
// cannot ⌘Z is half an object. A snapshot carries both. The array form is
// still accepted on the way back in, because a clip drag takes its own
// snapshot at pointerdown and there is no reason to make it carry audio it
// cannot change.
// THE SNAPSHOT IS OF THE TIMELINE, NOT OF THE DOCUMENT. It used to read
// `SBE.edit.audio`, and `sbeFetchPeaks` deliberately fills `SBE.audio`
// WITHOUT touching the document — a soundtrack discovered from peaks.json is
// on the timeline before the arrangement was ever cut to it. So on a film
// that was Prepared but never auto-edited, the snapshot carried `audio: null`
// and one ⌘Z of any clip edit deleted the track: the block vanished, the
// preview bed went silent, and redo could not bring it back because the redo
// stack had been handed the same null. Only a reload restored it.
function sbeSnapshot(audio) {
  return JSON.stringify({
    clips: SBE.clips,
    // THE LANE IS PART OF THE ARRANGEMENT, so undo and redo cover it. Without
    // this a card placed and then undone would stay on screen while the
    // pictures walked back without it.
    captions: (SBE.edit || {}).captions || null,
    overlays: SBE.overlays || [],
    transitions: SBE.transitions || [],
    // THE AUDIO TRACKS ARE THE ARRANGEMENT TOO — a strip placed and undone
    // must leave with the undo, not stay behind on its lane.
    tracks: SBE.tracks || [],
    // FILM-58: MARKERS ARE PART OF THE ARRANGEMENT TOO — a beat cue dropped
    // and undone leaves with the undo, the same rule every other lane here
    // already follows.
    markers: SBE.markers || [],
    audio: (audio === undefined)
      ? (SBE.audio || (SBE.edit && SBE.edit.audio) || null) : audio,
    // THE DOCUMENT'S OWN TRACK, kept apart from the one on screen. A track
    // only discovered from peaks.json is shown but not owned; recording what
    // the document held lets undo restore exactly that, so undoing a trim
    // never commits a discovered track and undoing Remove restores a real one.
    // (Absent in snapshots stored by older builds: sbeRestore falls back.)
    // A gesture snapshot passes the track as it was BEFORE the gesture; when
    // the document owns the track, that earlier state is the document's too.
    edit_audio: (!SBE.edit || !('audio' in SBE.edit)) ? undefined
      : ((audio !== undefined && SBE.edit.audio && SBE.edit.audio.path)
         ? audio : SBE.edit.audio),
  });
}

function sbeRestore(json) {
  const s = JSON.parse(json);
  if (Array.isArray(s)) { SBE.clips = s; return; }
  SBE.clips = s.clips || [];
  // An older snapshot (one taken before the lane existed) carries no
  // `overlays`, and restoring `undefined` over a live lane would delete a
  // card nobody asked to remove — absent means "unchanged", not "empty".
  if (SBE.edit) SBE.edit.captions = s.captions || null;
  if (s.overlays !== undefined) SBE.overlays = s.overlays || [];
  if (s.transitions !== undefined) SBE.transitions = s.transitions || [];
  if (s.tracks !== undefined) SBE.tracks = s.tracks || [];
  if (s.markers !== undefined) SBE.markers = s.markers || [];
  SBE.edit = SBE.edit || {};
  // ...and a restore never COMMITS a discovered track into the document. The
  // arrangement owns a soundtrack only once somebody has placed it (see
  // sbeApplyMusic); undoing a trim must not be what saves one.
  // Snapshots now carry the document's own track (`edit_audio`), so a
  // soundtrack change or Remove undoes into the saved document too. Older
  // stored snapshots lack it and keep the old rule.
  SBE.audio = (s.audio && s.audio.path) ? s.audio : null;
  if ('edit_audio' in s) {
    SBE.edit.audio = (s.edit_audio && SBE.audio
      && JSON.stringify(s.edit_audio) === JSON.stringify(SBE.audio))
      ? SBE.audio : s.edit_audio;
  } else if (SBE.edit.audio) {
    SBE.edit.audio = SBE.audio;
  }
  // The A2 head names the document's track; repaint it so undoing Remove
  // (or a change) does not leave "no soundtrack" over a restored song.
  // Peaks belong to one song. Restoring a different track (undoing a
  // soundtrack change) must not keep the replacement's waveform and length,
  // or the restored song plays truncated to the other song's duration.
  if (SBE.peaks && SBE.peaksFor && SBE.peaksFor !== String((SBE.audio || {}).path || '')) {
    SBE.peaks = null; SBE.peaksFor = '';
  }
  if (typeof sbePaintMusicName === 'function') sbePaintMusicName();
  if (typeof sbeSyncMusic === 'function') sbeSyncMusic();
}

// The overlay lane's own door, and it is the same door: one undo step, one
// dirty flag, one queued snapshot. `sbeMutate` works on clips; this works on
// the lane, and both push the SAME snapshot shape so undo walks either.
function sbeOvMutate(fn) {
  const before = sbeSnapshot();
  const res = fn(SBE.overlays || []);
  if (!res || res.ok === false) {
    if (res && res.why) phosToast(res.why, {});
    return false;
  }
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.overlays = res.overlays;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
  // The mutation's own result, so a caller that needs to talk ABOUT what it
  // added — the auto-key notice needs the id to be able to undo it — does not
  // have to guess which row is new.
  return res;
}

// Markers get their own tiny mutate, the same shape `sbeOvMutate` uses for
// the overlay lane — one undo step, one save, no clip in the mix.
function sbeMarkerMutate(fn) {
  const before = sbeSnapshot();
  SBE.markers = fn(SBE.markers || []);
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
  return true;
}
function sbeMarkerAtPlayhead() {
  if (!SBE.open || !SBE.id) return;
  sbeMarkerMutate(ms => sbeMarkerAdd(ms, SBE.playhead, 'note', ''));
  phosToast(T('editor.marker_at', 'Marker at ') + sbeFmtTime(SBE.playhead) + '. Right-click it to remove.',
            { duration: 3000 });
}

function sbeOvAddAt(item, at) {
  const res = sbeOvMutate(os => sbeOvAdd(os, item, at));
  if (!res) return null;
  phosToast(T('editor.overlay_added_it_composites_over', 'Overlay added — it composites over the picture. Drag it along ')
            + T('editor.the_lane_pull_either_end', 'the lane, pull either end for its length, and fade it in from ')
            + T('editor.effects', 'Effects.'), { duration: 7000 });
  return res.added || null;
}

// THE ONE PLACE A KEYED OVERLAY GOES BACK TO THE FILE IT CAME FROM.
// "Keep original" is a normal edit — one undo step, one dirty flag — because
// it is a decision the user made, and every other decision in this editor is
// undoable. The original was never modified, so this is a pointer swap.
function sbeOvSetPath(overlays, id, path) {
  const o = sbeOvById(overlays, id);
  if (!o) return { overlays: overlays, ok: false, why: 'gone' };
  const out = overlays.map(x => Object.assign({}, x));
  sbeOvById(out, id).path = path;
  return { overlays: out, ok: true };
}

function sbeOvDeleteSel() {
  if (!SBE.ovSel) return;
  const id = SBE.ovSel;
  const ok = sbeOvMutate(os => sbeOvDelete(os, id));
  if (ok) { SBE.ovSel = ''; sbePaint(); }
}

// ---------------------------------------------------------------------------
// THE SELECTION — one clip, or several
// ---------------------------------------------------------------------------
// "You should be able to select, hit Shift, and select multiple clips and move
// them together. It's very important."
//
// `SBE.sel` STAYS A SINGLE ID and it stays the PRIMARY: fifty-odd call sites
// read it, and the inspector, the strip player and the preview all mean "the
// one clip whose properties are on screen" by it. `SBE.selSet` is the FULL
// selection, and the invariant is that it always contains `SBE.sel`.
//
// That invariant is enforced in ONE place — `sbeSelNormalise`, at the top of
// `sbePaint` — and not at every assignment. A lift, a duplicate, a resync, a
// retake and a dozen other paths write `SBE.sel = …` directly; a set that has
// to be updated by hand at each of them is a set that is stale by the next
// feature. So anything that points `SBE.sel` at a clip outside the set
// COLLAPSES the selection to that clip, which is the correct behaviour at
// every one of those call sites and costs none of them a line.
function sbeSelNormalise() {
  const live = {};
  for (const c of SBE.clips || []) live[String(c.id)] = true;
  let s = (SBE.selSet || []).filter(id => live[String(id)]);
  if (!SBE.sel || !live[String(SBE.sel)]) s = [];
  else if (s.indexOf(String(SBE.sel)) < 0) s = [String(SBE.sel)];
  SBE.selSet = s;
  return s;
}

// Every selected clip, in TIMELINE order — which is the order every group verb
// needs. A ripple delete running right-to-left would slide the film out from
// under its own next victim, and a group move reads its boundaries in order.
function sbeSelIds() {
  const s = sbeSelNormalise();
  if (s.length < 2) return s.slice();
  const pos = {};
  (SBE.clips || []).forEach((c, i) => { pos[String(c.id)] = i; });
  return s.slice().sort((a, b) => sbeNum(pos[a]) - sbeNum(pos[b]));
}

function sbeSelCount() { return sbeSelNormalise().length; }
function sbeSelMap() {
  const m = {};
  for (const id of sbeSelNormalise()) m[String(id)] = true;
  return m;
}
function sbeSelHas(id) { return !!sbeSelMap()[String(id)]; }

// The selected clips themselves, primary first — what the clip bar reads to
// decide what its buttons say.
function sbeSelClips() {
  return sbeSelIds().map(id => sbeById(SBE.clips, id)).filter(Boolean);
}

function sbeSelectOne(id) {
  SBE.sel = String(id || '');
  SBE.selSet = SBE.sel ? [SBE.sel] : [];
}

// ⌘-click: add one, or take one out. Taking out the PRIMARY hands the role to
// whatever is left, so the inspector never goes blank over a live selection —
// and ⌘-clicking the last one standing is a no-op rather than a way to end up
// with an empty selection you did not ask for.
function sbeSelectToggle(id) {
  const want = String(id || '');
  if (!want) return;
  const set = sbeSelIds();
  const i = set.indexOf(want);
  if (i < 0) { set.push(want); SBE.sel = want; }
  else if (set.length > 1) {
    set.splice(i, 1);
    if (String(SBE.sel) === want) SBE.sel = set[0];
  } else return;
  SBE.selSet = set;
}

// Shift-click: everything from the anchor to here, the range every list in
// every program answers to. THE ANCHOR DOES NOT MOVE — shift-clicking a third
// clip extends from where the first click landed, which is what makes a range
// feel like a range instead of like a pair.
function sbeSelectRange(id) {
  const order = (SBE.clips || []).map(c => String(c.id));
  const a = order.indexOf(String(SBE.sel));
  const b = order.indexOf(String(id));
  if (a < 0 || b < 0) { sbeSelectOne(id); return; }
  SBE.selSet = order.slice(Math.min(a, b), Math.max(a, b) + 1);
  SBE.sel = order[a];
}

function sbeSelectAll() {
  const order = (SBE.clips || []).map(c => String(c.id));
  if (!order.length) return;
  SBE.selSet = order;
  if (order.indexOf(String(SBE.sel)) < 0) SBE.sel = order[0];
  SBE.ovSel = ''; SBE.txSel = '';
  sbePaint();
}

function sbeSelectNone() {
  SBE.sel = ''; SBE.selSet = []; SBE.ovSel = ''; SBE.txSel = '';
  SBE.tsSet = []; SBE.selLane = '';
  sbePaint();
}

// ONE UNDO STEP FOR ONE GESTURE. Pressing Ripple delete with four clips
// selected is ONE thing the user did, so ⌘Z has to take back one thing — four
// `sbeMutate` calls would leave four steps on the stack and a person pressing
// undo once to find three quarters of his shots still gone.
//
// A per-clip refusal does NOT abort the rest, and it is reported. Locking is
// per clip, so a selection holding one locked shot should still mute the other
// three and say which one it could not touch; refusing the whole gesture over
// one member would make a multi-selection unusable the moment anything in it
// was pinned.
function sbeMutateEach(ids, fn) {
  const wasEmpty = !(SBE.clips || []).length;
  const list = (ids || []).slice();
  if (!list.length) return false;
  const before = sbeSnapshot();
  let done = 0;
  const why = [];
  for (const id of list) {
    const res = fn(SBE.clips, id);
    if (!res || res.ok === false) { if (res && res.why) why.push(String(res.why)); continue; }
    SBE.clips = res.clips;
    if (res.transitions) SBE.transitions = res.transitions;
    done++;
  }
  if (!done) {
    // NOTHING LANDED, SO NOTHING IS KEPT. The refusals ran against the live
    // array — most model functions work in place and hand back the array they
    // were given — so the snapshot goes back rather than being trusted to be
    // untouched. A refusal that half-wrote would otherwise ride out on the
    // next paint with no undo step behind it.
    sbeRestore(before);
    phosToast(why[0] || 'Nothing on this selection could take that.', {});
    sbePaint();
    return false;
  }
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.transitions = sbeTxPrune(SBE.transitions || [], SBE.clips);
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  if (why.length) {
    phosToast(why.length + ' of ' + list.length + T('editor.were_left_as_they_were', ' were left as they were — ')
              + why[0], { duration: 6000 });
  }
  sbePaint();
  sbeQueueSave();
  edSaveOnFirstClip(wasEmpty);
  return true;
}

// ---------------------------------------------------------------------------
// MOVING SEVERAL CLIPS AT ONCE
// ---------------------------------------------------------------------------
// The layout model is GAPS, not positions (see `sbeLayout`), and that is what
// makes a group move exact rather than a simulation. Slide a set of clips by
// `d` and leave everything else where it is: the only gaps that change are the
// ones on a BOUNDARY between a clip that is moving and a clip that is not, and
// each of those changes by exactly ±d. So the legal range of d is closed-form
// — the intersection of "no gap goes negative" over every boundary — which is
// the same clamp a single-clip move already applies at its two neighbours,
// written once for any number of clips.
//
// Relative spacing is therefore preserved by construction, including the holes
// inside the selection: nothing is re-packed, so a selection with a deliberate
// two-second hole in it arrives with the hole still two seconds.
function sbeGroupLimits(clips, ids) {
  const sel = {};
  for (const id of ids || []) sel[String(id)] = true;
  const list = clips || [];
  let lo = -Infinity, hi = Infinity;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const prev = i > 0 ? list[i - 1] : null;
    // The film's own head is a boundary that never moves, which is why the
    // i === 0 case needs no special term: its gap is `film_start - 0`, and
    // the rule below already says that gap may not go negative.
    const gap = sbeNum(c.film_start) - (prev ? sbeNum(prev.film_end) : 0);
    const k = (sel[String(c.id)] ? 1 : 0) - ((prev && sel[String(prev.id)]) ? 1 : 0);
    if (k > 0) lo = Math.max(lo, -gap);
    else if (k < 0) hi = Math.min(hi, gap);
  }
  return { lo: lo, hi: hi };
}

function sbeMoveGroup(clips, ids, delta) {
  const list = clips || [];
  const sel = (ids || []).map(String);
  if (!sel.length) return { clips: list, ok: false, why: 'gone' };
  for (const id of sel) {
    const c = sbeById(list, id);
    if (!c) return { clips: list, ok: false, why: 'gone' };
    if (c.locked) return { clips: list, ok: false, why: 'locked' };
  }
  const lim = sbeGroupLimits(list, sel);
  const d = sbeRound(Math.max(lim.lo, Math.min(lim.hi, sbeNum(delta))));
  const mark = sbeSyncMark(list);
  const set = {};
  for (const id of sel) set[id] = true;
  // Every clip's gap is restated from where it actually IS, so the pass is
  // exact whatever `_gap` happens to be carrying, and then the boundary terms
  // are applied on top. One layout pass places the result.
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const prev = i > 0 ? list[i - 1] : null;
    const gap = sbeNum(c.film_start) - (prev ? sbeNum(prev.film_end) : 0);
    const k = (set[String(c.id)] ? 1 : 0) - ((prev && set[String(prev.id)]) ? 1 : 0);
    c._gap = Math.max(0, sbeRound(gap + k * d));
  }
  sbeLayout(list);
  // THE SOUND COMES TOO, and this is the one place the rule differs from a
  // single-clip drag. Dragging one picture deliberately leaves its strip
  // behind — that is how a J-cut is made. Sliding a BLOCK is not that gesture:
  // it is "put these four shots a second later", and a strip left behind would
  // be a sync error nobody asked for. Carrying also preserves any J-cut
  // already inside the selection, because it moves every strip by the same d.
  sbeSyncCarry(list, mark, []);
  for (const id of sel) { const c = sbeById(list, id); if (c) c.source = 'human'; }
  return { clips: list, ok: true, moved: d };
}

// Closing a hole, which is what a right-click on one offers. The clip that
// OPENS after the hole loses the gap in front of it and everything behind it
// slides by exactly that much — the only reading of "close the gap" that
// leaves the rest of the cut intact.
function sbeCloseGapAt(t) {
  const holes = sbeHoles(SBE.clips) || [];
  const at = sbeNum(t);
  const h = holes.find(g => at >= sbeNum(g.film_start) - 1e-6
                         && at <= sbeNum(g.film_end) + 1e-6);
  if (!h) { phosToast(T('editor.no_hole_there', 'No hole there.'), {}); return false; }
  return sbeMutate(cs => {
    const mark = sbeSyncMark(cs);
    let after = null;
    for (const c of cs) {
      if (sbeNum(c.film_start) >= sbeNum(h.film_end) - 1e-3) { after = c; break; }
    }
    if (!after) return { clips: cs, ok: false, why: T('editor.nothing_follows_that_hole', 'nothing follows that hole') };
    if (after.locked) return { clips: cs, ok: false, why: 'locked' };
    for (let i = 0; i < cs.length; i++) {
      const prev = i > 0 ? cs[i - 1] : null;
      cs[i]._gap = Math.max(0, sbeRound(sbeNum(cs[i].film_start)
                                        - (prev ? sbeNum(prev.film_end) : 0)));
    }
    after._gap = 0;
    sbeLayout(cs);
    // A CLOSE IS A HEAL, NOT A DRAG, so the sound travels with the pictures
    // it belongs to — the same reasoning `sbeAdoptGaps` gives for the
    // sub-frame version of exactly this operation.
    sbeSyncCarry(cs, mark, []);
    return { clips: cs, ok: true };
  });
}

// FILM-27's "Close them": every hole, closed. `sbeCloseGapAt` re-reads
// `sbeHoles` itself, so the SOONEST remaining hole is always at its
// currently-correct position — closing one shifts every later hole earlier,
// and re-reading rather than working off a stale list is what keeps this
// from closing the wrong seconds on the second pass. `guard` is a render
// giving up rather than looping forever if a locked clip blocks progress.
function sbeCloseAllGaps() {
  let closed = 0;
  for (let guard = 0; guard < 500; guard++) {
    const holes = sbeHoles(SBE.clips) || [];
    if (!holes.length) break;
    const h = holes[0];
    if (!sbeCloseGapAt((sbeNum(h.film_start) + sbeNum(h.film_end)) / 2)) break;
    closed++;
  }
  if (closed) {
    phosToast(closed + ' hole' + (closed === 1 ? '' : 's') + ' closed.',
              { kind: 'success', duration: 4000 });
  }
}

// The render's hole warning — non-blocking, because a hole stopped being
// something a render could get wrong the moment the assembler started
// padding it with black instead of closing it. "Fill" opens Generate a
// shot on the soonest hole; "Close them" ripples every hole shut instead.
function sbeNoticeHoles(holes) {
  if (!holes || !holes.length) return;
  const total = holes.reduce((a, g) => a + sbeNum(g.duration), 0);
  const t = phosToast(holes.length + ' hole' + (holes.length === 1 ? '' : 's') +
            ' (' + total.toFixed(1) + T('editor.s_will_play_as_black', 's) will play as black.'),
            { duration: 9000 });
  if (!t) return;
  const first = holes[0];
  const fill = document.createElement('a');
  fill.href = '#'; fill.className = 'phos-toast-action'; fill.textContent = T('editor.fill', 'Fill');
  fill.onclick = (ev) => {
    ev.preventDefault();
    if (typeof sbeGenOpen === 'function') {
      sbeGenOpen(sbeNum(first.film_start), sbeNum(first.duration));
    }
  };
  const close = document.createElement('a');
  close.href = '#'; close.className = 'phos-toast-action'; close.textContent = T('editor.close_them', 'Close them');
  close.onclick = (ev) => { ev.preventDefault(); sbeCloseAllGaps(); };
  t.appendChild(fill);
  t.appendChild(close);
}

// One frame at a time, on whatever is selected. Every NLE has this and this
// one did not: the arrow keys moved the PLAYHEAD and there was no gesture at
// all for "a hair later", short of dragging at a zoom high enough to see a
// frame. Alt is the modifier because the bare arrows are the playhead's and
// have to stay the playhead's.
function sbeNudge(dir, big) {
  const ids = sbeSelIds();
  if (!ids.length) return;
  const d = ((big ? 10 : 1) * (dir < 0 ? -1 : 1)) / sbeFps();
  const lim = sbeGroupLimits(SBE.clips, ids);
  if (Math.abs(Math.max(lim.lo, Math.min(lim.hi, d))) < 1e-6) {
    // SAY IT RATHER THAN BURN A REVISION. A clamped move produces no change,
    // and `sbeMutate` would still stamp the document dirty, push an undo step
    // that undoes nothing and queue a save — on every repeat of a held key.
    phosToast(dir < 0
      ? T('editor.already_hard_against_what_comes', 'Already hard against what comes before it — nothing to give.')
      : T('editor.already_hard_against_what_comes_2', 'Already hard against what comes after it — nothing to give.'),
      { duration: 5000 });
    return;
  }
  sbeMutate(cs => sbeMoveGroup(cs, ids, d));
}

// FILM-57: UNDO SURVIVES A RELOAD — FOR EXACTLY THE STATE IT WAS BUILT
// AGAINST. The stack (SBE.undo/SBE.redo) is in-memory only; a reload starts
// both empty, which is correct behaviour it just cannot tell apart from "the
// history is gone." What makes restoring it safe is not the film's id alone
// — a reload always re-adopts the last SAVED document, so if the user had
// unsaved edits sitting only in this tab, the screen coming back is NOT the
// screen the stack was built for, and an undo stack pointing at states the
// current arrangement never passed through is worse than no undo at all
// (`sbeUndo` would restore a clip arrangement with no relationship to what
// is on screen). So the persisted entry carries a FINGERPRINT of the exact
// content it was saved beside, and is only ever adopted when that fingerprint
// matches what just came back from the server — the one case where "the
// stack's current position IS the screen" is actually true. Session-scoped
// (sessionStorage, not localStorage) on purpose: this is "did I just reload
// this tab", not "remember my edits across a browser restart three days
// later" — the crash-backup lane already owns that promise, separately.
const SBE_UNDO_STORE_PREFIX = 'phos_sbe_undo_';
let _sbeUndoLastFingerprint = '';

function sbeUndoStoreKey(id) { return SBE_UNDO_STORE_PREFIX + String(id || ''); }

// Exactly the content an undo/redo entry would need to line up with — the
// same fields sbeSnapshot() carries, so "the fingerprint matches" and "we are
// at the position the stack thinks we are" are the same question.
function sbeUndoFingerprint() {
  return JSON.stringify({ captions: (SBE.edit || {}).captions || null, clips: SBE.clips, overlays: SBE.overlays,
                          tracks: SBE.tracks, transitions: SBE.transitions,
                          markers: SBE.markers });
}

// Called from the tick, not from every push site — cheap (one fingerprint
// compare) when nothing changed since the last write, and it catches every
// mutation path (sbeMutate and the handful of call sites that push the
// stack directly) without touching any of them.
function sbePersistUndo() {
  if (!SBE.open || !SBE.id) return;
  // The dedup key is the CONTENT fingerprint plus the two stack depths, not
  // the fingerprint alone — a Restore or Keep-version can empty the stacks
  // without the current clips changing at all, and that transition is
  // exactly the one this lane must not miss (an emptied stack has to clear
  // its stored entry, or a later reload would resurrect undo history that
  // no longer applies).
  let mark;
  try {
    const fp = sbeUndoFingerprint();
    mark = fp + '\u0000' + SBE.undo.length + '\u0000' + SBE.redo.length;
    if (mark === _sbeUndoLastFingerprint) return;
    const key = sbeUndoStoreKey(SBE.id);
    if (!SBE.undo.length && !SBE.redo.length) {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify({
        fp, undo: SBE.undo.slice(-SBE_UNDO_MAX), redo: SBE.redo.slice(-SBE_UNDO_MAX) }));
    }
    _sbeUndoLastFingerprint = mark;
  } catch (e) {
    // Quota, private browsing, storage disabled — undo simply does not
    // survive a reload this session. Never a reason to break editing.
  }
}

// Called once, right after a genuine (non-quiet) adopt — the one moment a
// freshly-loaded document's content is known and can be compared.
function sbeRestoreUndoIfFresh() {
  if (!SBE.open || !SBE.id) return;
  try {
    const raw = sessionStorage.getItem(sbeUndoStoreKey(SBE.id));
    if (!raw) return;
    const entry = JSON.parse(raw);
    const fp = sbeUndoFingerprint();
    if (!entry || entry.fp !== fp) return;   // the screen moved on since this was written
    if (Array.isArray(entry.undo)) SBE.undo = entry.undo.slice(-SBE_UNDO_MAX);
    if (Array.isArray(entry.redo)) SBE.redo = entry.redo.slice(-SBE_UNDO_MAX);
    // Matches sbePersistUndo's own dedup key — restoring the stack is not a
    // change the very next tick needs to write straight back out.
    _sbeUndoLastFingerprint = fp + '\u0000' + SBE.undo.length + '\u0000' + SBE.redo.length;
  } catch (e) {
    // A corrupt or inaccessible entry starts the film clean — same as today.
  }
}

function sbeMutate(fn) {
  const wasEmpty = !(SBE.clips || []).length;
  const before = sbeSnapshot();
  const res = fn(SBE.clips);
  if (!res || res.ok === false) {
    if (res && res.why === 'locked') phosToast(T('editor.that_shot_is_locked', 'That shot is locked.'), {});
    else if (res && res.why) phosToast(res.why, {});
    return false;
  }
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.clips = res.clips;
  // A CLIP THAT LEFT TAKES ITS BOUNDARY WITH IT. Any mutation may remove or
  // reorder clips; a transition naming a clip that is gone, or one that has
  // become the last clip, is pruned here rather than refused at the save.
  if (res.transitions) SBE.transitions = res.transitions;
  SBE.transitions = sbeTxPrune(SBE.transitions || [], SBE.clips);
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
  edSaveOnFirstClip(wasEmpty);
  return true;
}

function sbeUndo() {
  if (!SBE.undo.length) return;
  SBE.redo.push(sbeSnapshot());
  sbeRestore(SBE.undo.pop());
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

function sbeRedo() {
  if (!SBE.redo.length) return;
  SBE.undo.push(sbeSnapshot());
  sbeRestore(SBE.redo.pop());
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

// NOTHING WRITES THE USER'S DRAFT BUT THE USER. The owner, after losing an
// afternoon to a save he could not see: "it's better that the user has the
// power to manage this feature... he should have control over the saving, and
// only he should have that control. You can keep a backup in case it's
// needed."
//
// So this — the lane every mutation calls — no longer saves. It writes a
// CRASH BACKUP to a file beside the draft, which never lands on edit.json and
// never moves a revision. The Save button is the only thing that writes the
// document he named, and the only thing that can change what he gets back.
function sbeQueueSave() {
  // THE WATCHDOG'S CLOCK IS ARMED FIRST, BEFORE ANY EARLY RETURN CAN SKIP IT.
  // This line used to sit UNDER `if (SBE.superseded) return`, and that one
  // line's position is the whole of a seven-hour outage: once a tab was
  // superseded, `dirtyAt` froze at its last pre-supersede value while
  // `backedUpAt` stayed AHEAD of it, so the 12-second watchdog's
  // `backedUpAt < dirtyAt` test read "this work is backed up" forever and the
  // alarm it exists to raise could never fire. Nothing may be allowed to
  // return from this function without first recording that there is unwritten
  // work and when it appeared.
  const firstEditSinceClean = !SBE.dirtyAt;
  if (!SBE.dirtyAt) SBE.dirtyAt = Date.now();
  if (SBE.saveTimer) clearTimeout(SBE.saveTimer);
  // FILM-06: THE FIRST EDIT OFF A CLEAN STATE IS THE ONE A QUICK RELOAD MOST
  // OFTEN CATCHES — a reload inside the 1.4s debounce window used to leave a
  // single change with no backup at all, silently. Nothing about the debounce
  // helps here: it exists to stop a keystroke storm from writing on every
  // keystroke, and the first keystroke off clean is never part of a storm
  // yet. Write it now; the debounce still coalesces everything after it.
  if (firstEditSinceClean) { sbeBackup(); return; }
  SBE.saveTimer = setTimeout(() => { SBE.saveTimer = null; sbeBackup(); }, 1400);
}

// The backup. Same payload the save sends, a different door, and it answers
// to nobody: no expect_revision (it cannot conflict with anything), no adopt
// (it changes nothing on screen), no toast when it works.
// TRUE MEANS "WHAT IS ON SCREEN IS ALSO SOMEWHERE ELSE" — and it is the
// answer callers act on, so every path that does NOT write says false. Three
// of them used to return `undefined`, which `sbeDraftOp` read as fine and
// then cleared `dirty` on.
async function sbeBackup(quiet) {
  if (!SBE.open || !SBE.id) return false;
  // A POST already in flight carries the state it was built from, not the
  // edit that arrived since — so it is not this call landing.
  if (SBE.backingUp) return false;
  // THE LANE NEVER STOPS. It used to refuse while an offer was unanswered —
  // there was exactly ONE backup file per draft, so writing a new one would
  // have destroyed the work the offer was holding. The cure was worse than
  // the disease: a chip nobody dismissed switched the safety net off for the
  // rest of the session, silently. The lane is versioned now (one file per
  // snapshot, pruned), so a new snapshot cannot eat an old one and there is
  // nothing left to guard. See docs/EDITOR_SAVE_MODEL.md §2.
  if (SBE.saveTimer) { clearTimeout(SBE.saveTimer); SBE.saveTimer = null; }
  const body = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips,
                             overlays: SBE.overlays, tracks: SBE.tracks,
                             transitions: SBE.transitions,
                             markers: SBE.markers,
                             expect: null });
  // WHICH DRAFT THIS WAS COMPOSED FROM. The server files the backup under
  // the draft that is active when the write LANDS, and this one is
  // debounced — so without the name in the body, a backup of the draft you
  // just left is offered back as the unsaved work of the one you opened.
  body.draft = SBE.activeDraft || '';
  body.session = SBE.session;
  // FILM-57: A BACKUP OF NOTHING NEW IS NOT A BACKUP. The watchdog above
  // re-arms sbeQueueSave on every tick the document is dirty, not-saving and
  // not-already-timered — by design ("re-queueing is free"), so nothing
  // unsaved is ever one dropped timer away from unprotected. What it could
  // not know is that the timer it just armed fires against content already
  // sitting in the last snapshot: the server dedups by digest (storyboard_
  // editor.py's `write_backup`, "an identical snapshot is not a snapshot")
  // so no new FILE was ever written by the loop, but the ROUND TRIP — a
  // fetch, `claim_session`, a digest compare — fired every 1.4s regardless,
  // measured at the reported "every 1.5 to 3 s forever" while the document
  // sat dirty and untouched. This is the same fingerprint the server already
  // keys its own dedup on, kept locally so the common case never leaves the
  // tab at all. `quiet` (the suspend/close paths) still checks it — sending
  // an identical body on close would be exactly the same pointless write,
  // just once instead of in a loop.
  // sbeSaveBody already folds clips/overlays/transitions/audio_tracks INTO
  // `body.edit` (there is no separate top-level field for any of them) —
  // so `body.edit`'s own JSON is the complete, deterministic content this
  // backup would carry.
  const sig = SBE.id + '\u0000' + body.draft + '\u0000' + JSON.stringify(body.edit);
  if (SBE.backedUpAt && SBE.lastBackupSig === sig) return true;
  SBE.backingUp = true;
  let r;
  try {
    const res = await fetch('/storyboard/edit/backup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    r = await res.json();
  } catch (e) {
    r = { ok: false, error: String(e) };
  } finally {
    SBE.backingUp = false;
  }
  if (r && r.ok) {
    SBE.lastBackupSig = sig;
    SBE.backedUpAt = Date.now();
    // Somebody else is editing this film too. Worth saying; never worth
    // stopping for.
    const cur = (r.session || {}).token || '';
    SBE.otherEditor = (cur && cur !== SBE.session) ? cur : '';
    sbeSaveAlarmClear();
    sbePaintProtected();
    return true;
  }
  // A REFUSED SNAPSHOT IS THE SAFETY NET OFF, whatever the reason given.
  // `stale_session` used to be handled HERE as a special non-failure: the tab
  // set a flag, cleared the alarm, showed one 9-second toast and never wrote
  // again. The state line it set was overwritten by the very next edit, so a
  // tab that had stopped protecting its user looked completely normal — the
  // same class as the `if (SBE.backup) return false` this file already had to
  // delete. The server no longer refuses on session; if some future build
  // does, it falls through to the alarm below like every other failure, and
  // the alarm does not go away until a write lands.
  // A BACKUP THAT IS NOT BEING WRITTEN IS THE SAFETY NET GONE, and the user
  // cannot tell by looking. It is the same alarm because it is the same
  // sentence: what is on screen is not anywhere else.
  sbeSaveAlarm(T('editor.the_crash_backup_is_not', 'the crash backup is not being written (') +
               ((r && r.error) || 'the panel did not answer') +
               T('editor.press_save', ') — press Save'));
  return false;
}

// THE LAST CHANCE — FILM-06. A reload, a closed tab, ⌘R or Pinokio's own
// panel restart give the 1.4s debounce in sbeQueueSave no time to land, and
// until now nothing ever told the browser to wait for it. `beforeunload`
// cannot await a fetch — the page is torn down before it would resolve — so
// the one thing that still leaves WITH the request is
// `navigator.sendBeacon`, which the browser guarantees to deliver even past
// unload. Same door as the debounced backup (`/storyboard/edit/backup`),
// same body `sbeSaveBody` already builds for it: this is not a new lane,
// only a synchronous trigger on the one that exists.
function sbeBeaconBackup() {
  if (!SBE.open || !SBE.id || !SBE.dirty || SBE.conflict) return;
  if (typeof navigator === 'undefined' || !navigator.sendBeacon) return;
  try {
    const body = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips,
                               overlays: SBE.overlays, tracks: SBE.tracks,
                               transitions: SBE.transitions,
                               markers: SBE.markers, expect: null });
    body.draft = SBE.activeDraft || '';
    body.session = SBE.session;
    const blob = new Blob([JSON.stringify(body)], { type: 'application/json' });
    navigator.sendBeacon('/storyboard/edit/backup', blob);
  } catch (e) { /* best effort — the tab is already on its way out */ }
}
window.addEventListener('beforeunload', sbeBeaconBackup);
// Safari and iOS fire `pagehide`, not `beforeunload`, on a real tab close —
// belt and braces, and `sbeBeaconBackup` is a no-op the second time either
// fires first and nothing is dirty any more.
window.addEventListener('pagehide', sbeBeaconBackup);

// THE OUTER HALF OF SAVING, AND IT EXISTS BECAUSE OF A REAL LOSS. The owner
// cut for twenty minutes and nothing reached the disk: edit.json sat frozen
// while he kept working, and the only thing on screen that knew was a small
// grey chip. Two defects made that possible and both are closed here.
//
// ONE — `if (SBE.saving) return` DROPPED THE SAVE. A debounced save that
// arrived while another was in flight simply vanished: `SBE.dirty` stayed
// true, no timer was left pending, and that edit was never written again
// unless the user happened to touch the film once more. Now it is remembered
// and re-queued the moment the one in flight lands.
//
// TWO — THE FLAG COULD STICK. `SBE.saving = false` sat on the happy path,
// after code that can throw (the payload is built before the fetch). One
// throw and the editor stops saving FOREVER, silently, for the rest of the
// session. `finally` is the whole fix, and it is the difference between an
// error and a lost afternoon.
async function sbeSave(quiet, force) {
  if (!SBE.open) return false;
  // A SAVE ASKED FOR WHILE ANOTHER IS IN FLIGHT IS ANSWERED BY THE WRITE THAT
  // CARRIES IT. This used to return the string 'busy', and every action that
  // depends on the saved file reads its answer as `!(await sbeSave(true))` —
  // 'busy' is truthy, so Render and the NLE export went straight to the
  // server while the save was still on the wire and built the PREVIOUS cut,
  // including when that save then failed or conflicted (SB5-14). The caller
  // now gets the flight's own promise, which settles only once the follow-up
  // write below has landed or failed.
  //
  // AND THE FOLLOW-UP IS ALWAYS A SAVE. A quiet request used to be remembered
  // as a crash backup — a leftover from when the quiet save was the autosave.
  // It is not any more: every `sbeSave(true)` left is an action that needs
  // edit.json to hold what is on screen, and a backup does not do that.
  if (SBE.saving) {
    SBE.savePending = 'save';
    return SBE.saveFlight || false;
  }
  if (SBE.saveTimer) { clearTimeout(SBE.saveTimer); SBE.saveTimer = null; }
  SBE.saving = true;
  const flight = (async () => {
    let ok = false;
    try {
      ok = await sbeSaveInner(quiet, force);
    } catch (e) {
      // A throw here is the case that used to wedge the flag. It is also the
      // one nothing on screen could have told you about.
      sbeSaveAlarm(T('editor.the_editor_could_not_build', 'the editor could not build the save (') +
                   ((e && e.message) || String(e)) + ')');
    } finally {
      SBE.saving = false;
    }
    const again = SBE.savePending;
    SBE.savePending = false;
    // `force` does not carry: it answered one conflict, and the revision it
    // produced is the one the follow-up now expects.
    if (again && SBE.dirty && !SBE.conflict && SBE.open) return sbeSave(quiet, false);
    return ok;
  })();
  SBE.saveFlight = flight;
  return flight;
}

// THE ALARM. A save that is not happening is not a status, it is an
// emergency: everything on screen is about to be lost and only this says so.
// It survives until a save actually lands — no timeout, no fade — because the
// failure it reports survives too.
function sbeSaveAlarm(why) {
  SBE.saveFailed = why || 'the panel did not store your changes';
  const box = sbeEl('sbeAlarm');
  if (box) {
    box.hidden = false;
    sbeEl('sbeAlarmWhy').textContent = SBE.saveFailed;
  }
  sbePaintNotices();
  sbeSetState(T('editor.not_saved_2', 'NOT SAVED'), 'alarm');
}

function sbeSaveAlarmClear() {
  if (!SBE.saveFailed) return;
  SBE.saveFailed = '';
  const box = sbeEl('sbeAlarm');
  if (box) box.hidden = true;
  if (SBE.noticeLead === 'sbeAlarm') SBE.noticeLead = '';
  sbePaintNotices();
}

async function sbeSaveInner(quiet, force) {
  const order = SBE.clips.map(c => c.id);
  SBE.sentOrder = order;
  // EVERY LIVE COLLECTION, BY NAME. `transitions` was missing from both of
  // these calls while `sbeSaveBody` read `state.transitions`, so every Save
  // and every crash backup wrote an empty list: the dissolve previewed, the
  // render cut hard, and reopening lost it (2026-09-24 review, SB5-01).
  const body = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips,
                             overlays: SBE.overlays, tracks: SBE.tracks,
                             transitions: SBE.transitions,
                             markers: SBE.markers,
                             expect: force ? null : SBE.revision });
  // WHAT THIS REQUEST CARRIES, AND FOR WHICH DOCUMENT. The answer comes back
  // later, and by then the user may have trimmed a clip or opened another
  // film: the response is a receipt for THIS arrangement of THIS draft, and
  // it used to be read as a receipt for whatever was on screen when it
  // arrived — `dirty = false` over a trim made while it was in flight, so
  // the trim was never written and closing did not even back it up (SB5-02).
  const sentId = SBE.id;
  const sentDraft = SBE.activeDraft || '';
  const sentDoc = JSON.stringify(body.edit);
  // ...AND THE SERVER CHECKS THE DRAFT TOO. A revision cannot tell drafts
  // apart (a new draft restarts at 1), so without the name a stale tab saved
  // draft A's arrangement into a draft another tab had just switched to, with
  // no conflict (SB5-04). The backup has always said which draft it is from.
  body.draft = sentDraft;
  let r;
  try {
    const res = await fetch('/storyboard/edit/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    r = await res.json();
    r._status = res.status;
  } catch (e) {
    r = { ok: false, error: String(e), _status: 0 };
  }
  // Another document is on screen now. Whatever this answer says is about a
  // film or draft the user has left; nothing here may be touched by it.
  if (SBE.id !== sentId || (SBE.activeDraft || '') !== sentDraft) return false;
  if (r.ok) {
    SBE.errors = {};
    sbeEl('sbeErrors').hidden = true;
    const rev = sbeNum((r.edit || {}).revision, SBE.revision + 1);
    // DID ANYTHING CHANGE WHILE THIS WAS ON THE WIRE? Asked of the same
    // serialisation the request was built from, so there is no list of
    // fields to fall out of date.
    const now = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips,
                              overlays: SBE.overlays, tracks: SBE.tracks,
                              transitions: SBE.transitions,
                              markers: SBE.markers, expect: null });
    const moved = JSON.stringify(now.edit) !== sentDoc;
    // Adopt the server's copy of the document, but NOT its clip array — the
    // user may have moved something in the milliseconds the save was in
    // flight, and throwing that away is the one thing an editor must never do.
    // If the document itself moved, keep ALL of it and take only the number.
    SBE.edit = moved ? Object.assign({}, SBE.edit, { revision: rev })
                     : Object.assign({}, r.edit || {}, { clips: SBE.edit.clips || [] });
    // EDITOR-11 (Codex 4.17.0): ...BUT ITS TIMINGS, WHEN NOTHING MOVED. Save
    // heals sub-frame clip lengths (FILM-51) and cascades the positions after
    // them, so the document on disk can differ from the one sent. Keeping
    // the sent clips marked a cut "saved" that the preview played one way
    // and the render another until a reload.
    if (!moved) sbeAdoptSavedTimings(((r.edit || {}).clips) || []);
    SBE.revision = rev;
    SBE.unplaced = r.unplaced || [];
    SBE.prepare = r.prepare || SBE.prepare;
    SBE.dirty = moved;
    SBE.conflict = 0;
    sbeEl('sbeConflict').hidden = true;
    sbePaintNotices();
    if (!moved) SBE.dirtyAt = 0;
    else if (!SBE.dirtyAt) SBE.dirtyAt = Date.now();
    // A SAVE IS THE USER ANSWERING THE OFFER. The server deletes the backup
    // on a successful save, so this follows it rather than deciding on its
    // own — and clearing it is what brings the crash lane back to life:
    // sbeBackup refuses to write while an offer is unanswered, so a film that
    // opened with one used to lose its safety net for the whole session and
    // then be told, every twelve seconds, that saving was failing.
    SBE.backup = r.backup || null;
  SBE.backupHidden = false;          // a NEW offer is not the one dismissed
    sbePaintRecovery();
    // The drafts rows carry clip counts and "saved N min ago" — the first
    // thing a user checks after saving is the panel that reports on saving.
    if (r.drafts) { SBE.drafts = r.drafts; sbePaintDraft(); }
    sbeSaveAlarmClear();
    if (moved) {
      // The save that just landed deleted the crash backup, and what is on
      // screen is newer than it: put the net back under the newer work.
      sbeSetState(T('editor.unsaved_changes_revision', 'unsaved changes · revision ') + SBE.revision + T('editor.is_saved', ' is saved'), 'dirty');
      sbeQueueSave();
    } else {
      sbeSetState(sbeSavedText(), sbeSavedKind());
    }
    sbePaint();
    return true;
  }
  if (r._status === 409 && r.conflict) {
    // Honest, and it does not choose for you: another tab is ahead, your
    // arrangement is still on this screen, and both ways out are one click.
    SBE.conflict = Math.max(1, sbeNum(r.revision, 0));
    sbeEl('sbeConflict').hidden = false;
    sbePaintNotices();
    sbeEl('sbeConflictText').textContent = r.draft_conflict
      ? (T('editor.another_tab_switched_this_seq_2', 'Another tab switched this __SEQ__ to the draft "') + (r.active_draft || '?') +
         T('editor.this_arrangement_belongs_to', '". This arrangement belongs to "') + (sentDraft || '?') + T('editor.and_was_not', '" and was not ') +
         T('editor.written_over_it_its_crash', 'written over it — its crash backup keeps it. Load theirs to follow the switch.'))
      : (T('editor.another_tab_saved_this_timeline', 'Another tab saved this timeline (it is at revision ') + SBE.conflict +
         T('editor.you_started_from', ', you started from ') + SBE.revision + T('editor.nothing_here_has_been_lost', '). Nothing here has been lost.'));
    sbeSaveAlarm(T('editor.another_tab_is_at_revision', 'another tab is at revision ') + SBE.conflict +
                 T('editor.and_this_one_is_not', ' and this one is not being stored — choose which arrangement wins'));
    return false;
  }
  if (Array.isArray(r.errors) && r.errors.length) {
    SBE.errors = sbeErrorsByClip(r.errors, order);
    SBE.errors.all = r.errors || [];
    sbeRenderErrors(r.errors);
    sbeSaveAlarm(r.errors.length + ' problem' + (r.errors.length === 1 ? '' : 's') +
                 T('editor.in_the_timeline_nothing_was', ' in the timeline — nothing was written'));
    sbePaint();
    return false;
  }
  // LOUD WHETHER OR NOT ANYBODY ASKED. This branch used to be silent for the
  // autosave — `if (!quiet)` — which is precisely the path that runs while
  // somebody is working and precisely the path that lost twenty minutes.
  sbeSaveAlarm(r.error || 'the panel did not answer the save');
  if (!quiet) phosToast(r.error || 'Could not save the timeline.', { kind: 'danger' });
  return false;
}

// EDITOR-11: take the saved document's clip TIMINGS onto the clips on
// screen — start/end, the slot, a split sound's placement — and nothing else
// (selection, proxies and the undo stack stay). Only when the saved clips are
// the same clips; a different set is not a heal and is left alone.
function sbeAdoptSavedTimings(saved) {
  if (!Array.isArray(saved) || !saved.length || saved.length !== (SBE.clips || []).length) {
    return false;
  }
  const byId = {};
  for (const x of saved) if (x && x.id !== undefined) byId[String(x.id)] = x;
  if (SBE.clips.some(c => !byId[String(c.id)])) return false;
  let changed = false;
  const out = SBE.clips.map(c => {
    const x = byId[String(c.id)];
    const next = {};
    for (const k of ['start', 'end', 'film_start', 'film_end']) {
      if (x[k] !== undefined && x[k] !== null && Math.abs(sbeNum(x[k]) - sbeNum(c[k])) > 1e-9) {
        next[k] = sbeNum(x[k]);
      }
    }
    const xa = x.audio, ca = c.audio;
    if (xa && ca && xa.film_start !== undefined && xa.film_start !== null
        && Math.abs(sbeNum(xa.film_start) - sbeNum(ca.film_start)) > 1e-9) {
      next.audio = Object.assign({}, ca, { film_start: sbeNum(xa.film_start) });
    }
    if (!Object.keys(next).length) return c;
    changed = true;
    return Object.assign({}, c, next);
  });
  if (!changed) return false;
  for (const c of out) { delete c._pin; }
  SBE.clips = sbeAdoptGaps(out);
  sbeLayout(SBE.clips);
  return true;
}

function sbeRenderErrors(errors) {
  const box = sbeEl('sbeErrors');
  if (!errors || !errors.length) {
    box.hidden = true; box.innerHTML = '';
    if (SBE.noticeLead === 'sbeErrors') SBE.noticeLead = '';
    sbePaintNotices();
    return;
  }
  box.hidden = false;
  // THE FIRST SENTENCE, THEN THE REST ON REQUEST. Nine clips failing the same
  // rule printed nine lines of the same sentence and pushed the timeline off
  // the screen; the one thing the reader needs is what is wrong and how many
  // are wrong with it.
  const rest = errors.length - 1;
  box.innerHTML = '<b>The timeline was not saved.</b><ul>' +
    errors.map((e, i) => '<li' + (i && !SBE.errsOpen ? ' hidden' : '') + '>' +
      escapeHtml(e.message || e.code || '') + '</li>').join('') +
    '</ul>' +
    (rest > 0
      ? '<button type="button" class="ghost-btn" onclick="sbeErrsToggle()">'
        + (SBE.errsOpen ? T('editor.show_less', 'Show less') : escapeHtml('and ' + rest + ' more'))
        + '</button>'
      : '');
  sbePaintNotices();
}

function sbeErrsToggle() {
  SBE.errsOpen = !SBE.errsOpen;
  sbeRenderErrors(SBE.errors && SBE.errors.all);
}

async function sbeTakeTheirs() {
  SBE.conflict = 0;
  SBE.dirty = false;
  sbeEl('sbeConflict').hidden = true;
  sbePaintNotices();
  await sbeLoad();
  phosToast(T('editor.loaded_the_other_tab_s', 'Loaded the other tab\'s arrangement.'), {});
}

async function sbeForceSave() {
  const ok = await sbeSave(false, true);
  if (ok) phosToast(T('editor.saved_over_the_other_tab', 'Saved over the other tab\'s version.'), { kind: 'success' });
}

// ---------------------------------------------------------------------------
// SAVE, SAID OUT LOUD — and the versions behind it
// ---------------------------------------------------------------------------
// The autosave stays SILENT: it fires a second after every drag, and a toast
// on each one would be a notification storm that teaches you to ignore
// notifications. The button is the opposite — it is pressed by somebody who
// wants to be told it worked, so it says which revision they now have.
async function sbeSaveNow() {
  if (!SBE.open) { phosToast(T('editor.nothing_to_save_yet', 'Nothing to save yet.'), {}); return; }
  // A press while another save is on the wire no longer answers 'busy': it
  // waits for the write that carries it (sbeSave), so the revision named here
  // is the one that holds what was on screen when the button was pressed.
  const ok = await sbeSave(false);
  if (ok) phosToast(T('editor.saved_revision_2', 'Saved — revision ') + SBE.revision, { kind: 'success' });
}

// "4 minutes ago", in the smallest unit that still reads as a duration. Pure,
// and `now` is a parameter so the gate is not a clock race.
function sbeAgo(when, now) {
  const t = sbeNum(when, 0);
  if (!t) return '';
  const d = Math.max(0, sbeNum(now, Date.now() / 1000) - t);
  if (d < 45) return T('editor.just_now', 'just now');
  if (i18nLang() !== 'en' && d >= 60) return i18nAgo(d);
  if (d < 5400) return Math.round(d / 60) + T('editor.min_ago', ' min ago');
  if (d < 172800) return Math.round(d / 3600) + T('editor.h_ago', ' h ago');
  return Math.round(d / 86400) + T('editor.d_ago', ' d ago');
}

// One row of the picker, as the two strings it shows. Pure so the wording is
// a gate rather than something to squint at in a screenshot.
function sbeVersionLine(v, now) {
  const row = v || {};
  // THE FALLBACK FOLLOWS THE LANE. The split exists to separate the user's
  // decisions from the machine's, and then labelled his decisions with the
  // machine's word: the lane headed YOUR SAVES OF THIS DRAFT listed rows
  // called "autosave", which is the one word that means "not yours".
  const name = row.label ? String(row.label)
    : (row.readable === false ? 'unreadable'
       : (row.manual ? T('editor.save', 'Save') : 'autosave'));
  const bits = [];
  if (row.revision !== null && row.revision !== undefined) {
    bits.push('revision ' + sbeNum(row.revision, 0));
  }
  if (row.clips !== null && row.clips !== undefined) {
    bits.push(sbeNum(row.clips, 0) + (sbeNum(row.clips, 0) === 1 ? ' clip' : ' clips'));
  }
  if (sbeNum(row.duration, 0) > 0) bits.push(sbeFmtTime(row.duration));
  const ago = sbeAgo(row.archived_at || row.saved_at, now);
  if (ago) bits.push(ago);
  return { name: name, meta: bits.join(' · '),
           kept: !!row.kept, bad: row.readable === false };
}

function sbeVersionsEl() {
  const el = sbeEl('sbeVersions');
  // PORTAL, on first open. The header and the stage column both carry
  // overflow, so a panel left where it was declared is sliced at their edge.
  if (el && el.parentElement !== document.body) document.body.appendChild(el);
  return el;
}

function sbeVersionsClose() {
  const el = sbeEl('sbeVersions');
  if (el) el.hidden = true;
}

async function sbeVersionsOpen(focusName) {
  if (!SBE.open || !SBE.id) {
    phosToast('Open a __SEQ__ first — versions belong to a timeline.', {});
    return;
  }
  const el = sbeVersionsEl();
  if (!el) return;
  // A SECOND PRESS CLOSES IT. Every other popover in this panel toggles;
  // this one re-positioned itself and fired another /versions fetch.
  const from = focusName ? 'keep' : 'vers';
  if (!el.hidden && el.dataset.from === from) { sbeVersionsClose(); return; }
  el.dataset.from = from;
  const trig = sbeEl(focusName ? 'sbeKeepBtn' : 'sbeVersBtn');
  const r = trig ? trig.getBoundingClientRect() : { bottom: 60, right: 400 };
  el.hidden = false;
  el.style.top = (r.bottom + 6) + 'px';
  el.style.left = Math.max(8, Math.min(window.innerWidth - 408,
                                       r.right - 400)) + 'px';
  if (focusName) {
    const q = sbeEl('sbeVersName');
    if (q && q.focus) { try { q.focus(); q.select(); } catch (e) {} }
  }
  await sbeVersionsLoad();
}

async function sbeVersionsLoad() {
  const list = sbeEl('sbeVersList');
  if (list) list.innerHTML = '<div class="sbe-vers-empty">Reading the history…</div>';
  let r;
  try {
    r = await (await fetch('/storyboard/edit/versions?id=' +
                           encodeURIComponent(SBE.id))).json();
  } catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    if (list) {
      list.innerHTML = '<div class="sbe-vers-empty">' +
        escapeHtml((r && r.error) || 'could not read this __SEQ__\'s history') +
        '</div>';
    }
    return;
  }
  sbeVersionsPaint(r.versions || [], sbeNum(r.keep, 50));
}

function sbeDraftsPaint() {
  const list = sbeEl('sbeDraftList');
  if (!list) return;
  const rows = SBE.drafts || [];
  list.innerHTML = '<div class="sbe-vers-head">This __SEQCAP__\'s drafts</div>' +
    rows.map(d => {
      const meta = [sbeNum(d.clips, 0) + ' clip' + (sbeNum(d.clips, 0) === 1 ? '' : 's')];
      if (sbeNum(d.duration, 0) > 0) meta.push(sbeFmtTime(d.duration));
      if (d.saved_at) meta.push('saved ' + sbeAgo(d.saved_at));
      else meta.push(T('editor.never_saved', 'never saved'));
      return '<div class="sbe-vers-row' + (d.active ? ' is-active' : '') + '">' +
        '<span class="sbe-vr-main">' +
        '<span class="sbe-vr-name">' + escapeHtml(d.name) +
        (d.active ? T('editor.open_2', ' · open') : '') + '</span>' +
        '<div class="sbe-vr-meta">' + escapeHtml(meta.join(' · ')) + '</div>' +
        '</span>' +
        (d.active ? '' : '<button type="button" class="ghost-btn" data-op="open" data-slug="' +
          escapeHtml(d.slug) + '" data-name="' + escapeHtml(d.name) + '">Open</button>') +
        '<button type="button" class="ghost-btn" data-op="dup" data-slug="' +
          escapeHtml(d.slug) + '" data-name="' + escapeHtml(d.name) + '">Copy</button>' +
        '<button type="button" class="ghost-btn" data-op="rename" data-slug="' +
          escapeHtml(d.slug) + '" data-name="' + escapeHtml(d.name) + '">Rename</button>' +
        (rows.length > 1 ? '<button type="button" class="ghost-btn" data-op="del" data-slug="' +
          escapeHtml(d.slug) + '" data-name="' + escapeHtml(d.name) + '">Delete</button>' : '') +
        '</div>';
    }).join('');
  list.querySelectorAll('button[data-op]').forEach(b => {
    b.addEventListener('click', () => {
      const slug = b.dataset.slug, name = b.dataset.name;
      if (b.dataset.op === 'open') sbeDraftOpen(slug, name);
      else if (b.dataset.op === 'dup') sbeDraftDuplicate(slug, name);
      else if (b.dataset.op === 'rename') sbeDraftRename(slug, name);
      else sbeDraftDelete(slug, name, b);
    });
  });
}

function sbeVersionsPaint(rows, keep) {
  const list = sbeEl('sbeVersList');
  const note = sbeEl('sbeVersNote');
  sbeDraftsPaint();
  if (note) {
    note.textContent = T('editor.save_writes_the_draft_nothing', 'Save writes the draft — nothing else does. Below are ') +
      T('editor.this_draft_s_past_saves', 'this draft\'s past saves: every Save keeps the one before it, the last ') +
      keep + T('editor.of_them_and_restore_keeps', ' of them, and Restore keeps what it replaces.');
  }
  if (!list) return;
  if (!rows.length) {
    list.innerHTML = '<div class="sbe-vers-head">Past saves of this draft</div>' +
      '<div class="sbe-vers-empty">None yet — the second Save writes the ' +
      'first one.</div>';
    return;
  }
  const now = Date.now() / 1000;
  // HIS DECISIONS FIRST. "The auto saves should be saved separately from the
  // manual saves, at least, so the user can go back and see the manual
  // saves." The automatic lane is real history and stays reachable — it is
  // just not what somebody walking back through their own work is looking
  // for, and a wall of debounce noise buries the four saves that matter.
  const mine = rows.filter(v => v.manual !== false);
  const auto = rows.filter(v => v.manual === false);
  const draw = (v) => {
    const line = sbeVersionLine(v, now);
    return '<div class="sbe-vers-row' + (line.kept ? ' is-kept' : '') +
      (line.bad ? ' is-bad' : '') + '">' +
      '<span class="sbe-vr-main">' +
      '<span class="sbe-vr-name">' + escapeHtml(line.name) + '</span>' +
      '<div class="sbe-vr-meta">' + escapeHtml(line.meta) + '</div>' +
      '</span>' +
      (line.bad ? '' :
        '<button type="button" class="ghost-btn" data-file="' +
        escapeHtml(v.file) + '">Restore</button>') +
      '</div>';
  };
  list.innerHTML =
    '<div class="sbe-vers-head">Your saves of this draft ' +
    '<span>type a name above and press Keep to mark one</span></div>' +
    (mine.length ? mine.map(draw).join('')
                 : '<div class="sbe-vers-empty">None yet — press Save.</div>') +
    (auto.length
      ? '<details class="sbe-vers-auto"><summary>' + auto.length +
        T('editor.automatic_snapshot', ' automatic snapshot') + (auto.length === 1 ? '' : 's') + '</summary>' +
        auto.map(draw).join('') + '</details>'
      : '');
  list.querySelectorAll('button[data-file]').forEach(b => {
    b.addEventListener('click', () => sbeRestoreVersion(b.dataset.file));
  });
}

// ---- the drafts, as verbs -------------------------------------------------
// Every one of these lands through the SAME door — POST edit/draft — because
// they are five edits to one index, and five routes would be five places for
// the active pointer to end up wrong. Each answers with the whole read
// payload, so the client adopts a document rather than reasoning about one.
async function sbeDraftOp(op, extra, note) {
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('op', op);
  for (const k in (extra || {})) fd.set(k, String(extra[k]));
  // The draft on screen is about to stop being the active one. Its unsaved
  // work goes to its backup first — the server moves the SAVED file, and
  // without this the last few minutes would be left pointing at a draft
  // nobody is looking at any more.
  //
  // AND THE ANSWER IS CHECKED. The invariant this call exists for is the one
  // line above; ignoring its result meant the switch went ahead anyway, then
  // cleared `dirty` and adopted the server's document — while `activate_draft`
  // stashes the last SAVED file, so the work on screen went with no offer, no
  // toast and nothing to click.
  if (SBE.dirty && !SBE.conflict && !(await sbeBackup(true))) {
    phosToast(T('editor.this_draft_has_unsaved_changes', 'This draft has unsaved changes that could not be snapshotted. ') +
              T('editor.press_save_first_switching_now', 'Press Save first — switching now would leave them behind.'),
              { kind: 'danger', duration: 8000 });
    return false;
  }
  let r;
  try { r = await (await fetch('/storyboard/edit/draft', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'That draft action did not work.', { kind: 'danger' });
    return false;
  }
  sbeNameMode('');
  if (op !== 'rename') {
    SBE.undo.length = 0; SBE.redo.length = 0;
    SBE.dirty = false; SBE.dirtyAt = 0;
    sbeAdopt(r, true);
  } else {
    SBE.drafts = r.drafts || SBE.drafts;
    sbePaintDraft();
  }
  await sbeVersionsLoad();
  if (note) phosToast(note(r), { kind: 'success', duration: 5000 });
  return true;
}

// ONE FIELD, AND IT KNOWS WHICH VERB IT IS. Enter used to be hard-wired to
// "new draft", so pressing Rename on a row, typing, and pressing Enter — the
// obvious gesture — created a duplicate draft carrying the half-edited name
// instead of renaming anything.
function sbeNameEnter() {
  if (SBE.renaming) return sbeDraftRename(SBE.renaming, '');
  return sbeDraftNew(true);
}

function sbeNameMode(slug) {
  SBE.renaming = slug || '';
  const btn = sbeEl('sbeVersKeep');
  if (btn) {
    btn.textContent = SBE.renaming ? T('editor.rename', 'Rename') : T('editor.copy', 'Copy');
    btn.title = SBE.renaming
      ? T('editor.rename_the_draft_the_timeline', 'Rename the draft — the timeline is not touched')
      : T('editor.a_new_draft_holding_a', 'A new draft holding a copy of the timeline on screen');
  }
}

function sbeDraftNew(fromCurrent) {
  const box = sbeEl('sbeVersName');
  const name = String((box && box.value) || '').trim();
  if (!name) {
    phosToast(T('editor.give_the_draft_a_name', 'Give the draft a name — that is how you get back to it.'), {});
    if (box && box.focus) { try { box.focus(); } catch (e) {} }
    return;
  }
  sbeNameMode('');
  if (box) box.value = '';
  return sbeDraftOp('new', { name: name, from: fromCurrent ? 'current' : 'empty' },
                    () => 'Working on "' + name + T('editor.now', '" now. ') +
                          (fromCurrent ? T('editor.it_holds_a_copy_of', 'It holds a copy of the cut you were on.')
                                       : T('editor.empty_timeline_same_soundtrack', 'Empty timeline, same soundtrack.')));
}

function sbeDraftDuplicate(slug, name) {
  return sbeDraftOp('duplicate', { slug: slug },
                    r => 'Copied "' + name + T('editor.you_are_on_the_copy', '" — you are on the copy now.'));
}

function sbeDraftOpen(slug, name) {
  return sbeDraftOp('activate', { slug: slug },
                    () => 'Opened "' + name + '".');
}

function sbeDraftRename(slug, was) {
  // The panel's own input, reused: a rename is a name, and names in this app
  // are typed into panel controls, never into a browser dialog.
  const box = sbeEl('sbeVersName');
  const name = String((box && box.value) || '').trim();
  if (!name) {
    // ARMED, NOT JUST ASKED. The field is prefilled and SELECTED, and the
    // panel remembers which row it belongs to — the old order focused first
    // and wrote the value after, so the caret sat behind the old name and
    // typing appended to it.
    phosToast(T('editor.edit_the_name_above_then', 'Edit the name above, then press Rename.'), {});
    sbeNameMode(slug);
    if (box) {
      box.value = was || '';
      try { box.focus(); box.select(); } catch (e) {}
    }
    return;
  }
  sbeNameMode('');
  if (box) box.value = '';
  return sbeDraftOp('rename', { slug: slug, name: name },
                    () => 'Renamed to "' + name + '".');
}

// The verb the drafts rewrite dropped. It names the save ALREADY ON DISK —
// no revision bump, no write to edit.json beyond one already needed to make
// the label true, nothing else about the timeline changes.
async function sbeKeepVersion() {
  const box = sbeEl('sbeVersName');
  const label = String((box && box.value) || '').trim();
  if (!label) {
    phosToast(T('editor.type_a_name_for_this', 'Type a name for this save first — that is what makes it one ') +
              T('editor.you_can_find_again', 'you can find again.'), {});
    if (box && box.focus) { try { box.focus(); } catch (e) {} }
    return;
  }
  // FILM-30: NAME WHAT'S ON SCREEN, NOT WHAT'S ON DISK. `/storyboard/edit/
  // version` archives a copy of edit.json exactly as it stands — it has no
  // idea the editor is showing something newer. Without this, "Keep this
  // version" against a dirty timeline silently named the PREVIOUS save while
  // reading, to the user, as if it had captured what was in front of them.
  // Same rule the render, the export and Relink already follow: an action
  // that reads the file on disk saves first, or says why it could not.
  // EDITOR-10 (Codex 4.17.0): ...AND NEVER DURING A CONFLICT. The save
  // above was skipped whenever another tab was ahead, so Keep went straight
  // to the server and named the arrangement ON DISK — the other tab's —
  // while telling this tab its own had been kept. Until the conflict is
  // settled there is no save of what is on this screen to name.
  if (SBE.conflict) {
    phosToast(T('editor.another_tab_saved_this_timeline_2', 'Another tab saved this timeline after you opened it, so what is ') +
              T('editor.on_disk_is_not_what', 'on disk is not what is on your screen. Choose Load theirs or ') +
              T('editor.keep_mine_first_then_name', 'Keep mine first, then name the version.'),
              { kind: 'danger', duration: 9000 });
    return;
  }
  if (SBE.dirty && !(await sbeSave(true))) {
    phosToast(T('editor.your_current_arrangement_could_not', 'Your current arrangement could not be saved, so it could not ') +
              T('editor.be_named_fix_the_save', 'be named. Fix the save first.'), { kind: 'danger', duration: 8000 });
    return;
  }
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('label', label);
  let r;
  try { r = await (await fetch('/storyboard/edit/version', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'That save could not be named.', { kind: 'danger' });
    return;
  }
  sbeNameMode('');
  if (box) box.value = '';
  if (r.already) {
    phosToast(T('editor.that_save_already_has_a', 'That save already has a name — nothing was changed.'), {});
  } else {
    phosToast(T('editor.kept', 'Kept "') + label + T('editor.revision', '" — revision ') + sbeNum(r.revision, 0) +
              '. The fifty-save prune will never take it.',
              { kind: 'success', duration: 5000 });
  }
  await sbeVersionsLoad();
}

// A DESTRUCTIVE ACTION ASKS IN THE PANEL'S OWN VOICE. This used to be a
// `window.confirm` — a Chrome-chrome modal in the middle of a claude.ai-grade
// surface, and the only piece of UI in this feature that was not the app's
// own. Its sibling `sbeDraftRename` carries the comment saying so, and the
// test enforcing it named only `window.prompt`, which is how the confirm
// walked past. Two clicks, four seconds to change your mind.
function sbeDraftDelete(slug, name, btn) {
  if (btn && btn.dataset && btn.dataset.armed !== '1') {
    btn.dataset.armed = '1';
    btn.dataset.was = btn.textContent;
    btn.textContent = T('editor.delete', 'Delete?');
    btn.title = T('editor.press_again_to_delete', 'Press again to delete "') + name + T('editor.its_past_saves_go_with', '". Its past saves go with ')
              + 'it; the other drafts are untouched.';
    btn.classList.add('is-danger');
    setTimeout(() => {
      if (!btn.dataset || btn.dataset.armed !== '1') return;
      btn.dataset.armed = '';
      btn.textContent = btn.dataset.was || 'Delete';
      btn.classList.remove('is-danger');
    }, 4000);
    return;
  }
  return sbeDraftOp('delete', { slug: slug }, () => 'Deleted "' + name + '".');
}

// The draft's name IS the button, so which document is being cut is on screen
// without asking; the dot is the whole of "not saved yet".
function sbePaintDraft() {
  const row = (SBE.drafts || []).filter(d => d.active)[0];
  const el = sbeEl('sbeDraftName');
  // "Draft 2 of 3", not "Draft 2": the chip is the ONE place this __SEQ__ says
  // how many drafts it has, now that the Drafts button is inside the ⋯ menu.
  // Without the count the chip reads as a label rather than as a door.
  const n = (SBE.drafts || []).length;
  if (el) {
    el.textContent = ((row && row.name) || 'Draft')
      + (n > 1 ? ' of ' + n : '');
  }
  const dot = sbeEl('sbeDraftDot');
  if (dot) dot.hidden = !SBE.dirty;
  const btn = sbeEl('sbeKeepBtn');
  if (btn) {
    btn.title = SBE.dirty
      ? T('editor.unsaved_changes_in', 'Unsaved changes in "') + ((row && row.name) || 'this draft') +
        T('editor.press_save_to_store_them', '" — press Save to store them')
      : T('editor.draft', 'Draft "') + ((row && row.name) || '') + T('editor.saved', '" — saved');
  }
}

// The offer, never the action.
// WHICH ONE IS OPEN. Urgency order, and it is not the DOM order: a conflict
// means two tabs are fighting over the file and every other message is about
// the file you are about to lose; the alarm means nothing is being stored at
// all; the validation list means this particular save did not land; the
// recovery offer is a question about last session and can wait behind all
// three. `SBE.noticeLead` is the user overriding that — clicking a chip opens
// it — and it is cleared the moment that notice goes away.
// `sbeKeyed` sits last on purpose: it reports something that ALREADY WORKED —
// a card was made usable — so it is the one notice on this screen that is never
// a question, and it must not out-rank a save that is failing.
const SBE_NOTICE_ORDER = ['sbeConflict', 'sbeAlarm', 'sbeErrors', 'sbeRecover',
                          'sbeKeyed'];

function sbePaintNotices() {
  const wrap = sbeEl('sbeNotices');
  if (!wrap || !wrap.classList) return;
  const open = SBE_NOTICE_ORDER.filter(id => {
    const el = sbeEl(id);
    return el && el.hidden === false;
  });
  wrap.hidden = !open.length;
  // A QUIET NOTICE IS A CHIP EVEN WHEN IT IS ALONE. The snapshot offer is an
  // invitation to go and look, not a question that must be answered before the
  // film can be worked on — so it never takes the width, and it never becomes
  // the lead unless the user clicks it open.
  const loud = open.filter(id => !((sbeEl(id).dataset || {}).quiet));
  let lead = open.indexOf(SBE.noticeLead) >= 0 ? SBE.noticeLead : loud[0];
  // A QUIET NOTICE ALONE IS A CHIP IN THE HEADER, not a row of its own: the
  // snapshot offer took a whole row under the header for as long as a backup
  // existed, which was most of the time. The row appears when the chip is
  // clicked (sbeNoticeOpen makes it the lead) or when something loud joins it.
  // Only the snapshot has a header chip; any other quiet notice alone (the
  // keyed receipt) keeps the row, folded, as it always did.
  const chip = sbeEl('sbeRecoverChip');
  const chipOnly = !lead && open.length === 1 && open[0] === 'sbeRecover';
  if (chip) chip.hidden = !chipOnly;
  if (chipOnly) wrap.hidden = true;
  for (const id of SBE_NOTICE_ORDER) {
    const el = sbeEl(id);
    if (!el || !el.classList) continue;
    // A LONE NOTICE IS NEVER A CHIP. Folding the only thing on screen would
    // hide the sentence to save room nothing else is asking for — and a
    // notice that is not up at all is not a chip either, or the class outlives
    // the message and the next one to open arrives already folded.
    const fold = open.indexOf(id) >= 0 && id !== lead
              && (open.length > 1 || !!((el.dataset || {}).quiet));
    el.classList.toggle('is-folded', fold);
  }
  return lead;
}

// Clicking a folded chip promotes it. Bound on the CONTAINER, so it survives
// every repaint of the children and needs no rebinding anywhere.
function sbeNoticeOpen(id) {
  SBE.noticeLead = id;
  sbePaintNotices();
}

function sbeNoticeClick(ev) {
  const chip = ev.target.closest ? ev.target.closest('.is-folded') : null;
  if (!chip || !chip.id) return;
  ev.preventDefault();
  sbeNoticeOpen(chip.id);
}

// "Later" — hide the recovery offer for this session without answering it.
// Discard DELETES the backup, so it was never the button for "not now".
function sbeNoticeLater() {
  SBE.backupHidden = true;
  sbePaintRecovery();
}

function sbePaintRecovery() {
  const bar = sbeEl('sbeRecover');
  if (!bar) return;
  const b = SBE.backup;
  bar.hidden = !b || !!SBE.backupHidden;
  if (bar.hidden) { sbePaintNotices(); return; }
  // WHAT IT IS, NOT WHAT TO DO ABOUT IT. The old sentence read out both clip
  // counts and then declared that nothing had changed — a question about a
  // difference it could not name, over a document that had loaded correctly.
  // This says when, and how big, and leaves the decision where versions live.
  // FILM-54: `b.diff` (from `edit_diff_summary`, the server side of
  // `edit_digest`) says WHAT — "1 clip changed: 02 brightness +0.30" — so
  // the two counts matching is no longer the only thing on screen.
  sbeEl('sbeRecoverWhat').textContent =
    'from ' + sbeAgo(b.at) + ' · ' + sbeNum(b.clips, 0) + T('editor.clips', ' clips · ') +
    sbeFmtTime(b.duration) + (b.diff ? ' · ' + b.diff : '') +
    T('editor.your_saved_draft_is_untouched', ' — your saved draft is untouched.');
  sbePaintNotices();
}

async function sbeRecover() {
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  let r;
  try { r = await (await fetch('/storyboard/edit/recover', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'That backup could not be recovered.', { kind: 'danger' });
    return;
  }
  SBE.undo.length = 0; SBE.redo.length = 0;
  SBE.dirty = false; SBE.dirtyAt = 0;
  sbeAdopt(r, true);
  phosToast(T('editor.recovered', 'Recovered — ') + SBE.clips.length + T('editor.clip_s_the_draft_it', ' clip(s). The draft it ') +
            T('editor.replaced_was_kept_in_this', 'replaced was kept in this draft\'s history.'),
            { kind: 'success', duration: 6000 });
}

async function sbeDiscardBackup() {
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  try { await fetch('/storyboard/edit/discard-backup', { method: 'POST', body: fd }); }
  catch (e) {}
  SBE.backup = null;
  sbePaintRecovery();
}

async function sbeRestoreVersion(file) {
  if (!file) return;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('file', file);
  // FILM-23: A CONFLICT IS A REASON TO STOP, NOT A REASON TO SKIP THE SAVE
  // AND CARRY ON. `!SBE.conflict` below used to be only a term inside the
  // save guard — with a conflict set, that term made the whole condition
  // false, so the save was skipped silently AND the restore proceeded,
  // installing the server's copy over an arrangement the user had not been
  // offered any way to keep. Face Fix already refuses outright; this now
  // matches it.
  if (SBE.conflict) {
    phosToast('This film was changed in another tab — resolve that first; ' +
              T('editor.restoring_now_would_replace_the', 'restoring now would replace the arrangement on screen with ') +
              T('editor.no_way_back_to_it', 'no way back to it.'), { kind: 'danger', duration: 8000 });
    return;
  }
  // The arrangement on screen is about to be replaced, so it goes to disk
  // first — the server archives what it overwrites, and an unsaved drag would
  // otherwise be the one thing in this feature that history could not keep.
  // Checked, for the same reason `sbeDraftOp` checks its backup: if the save
  // 409s or errors the server archives the OLD document, restore overwrites,
  // and the work goes with the undo stack that could have brought it back.
  if (SBE.dirty && !(await sbeSave(true))) {
    phosToast(T('editor.your_current_arrangement_could_not_2', 'Your current arrangement could not be saved, so restoring ') +
              T('editor.would_lose_it_fix_the', 'would lose it. Fix the save first.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  let r;
  try { r = await (await fetch('/storyboard/edit/restore', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'That version could not be restored.', { kind: 'danger' });
    return;
  }
  SBE.undo.length = 0; SBE.redo.length = 0;
  sbeAdopt(r, true);
  sbeVersionsPaint(r.versions || [], 50);
  phosToast(T('editor.restored', 'Restored — ') + (SBE.clips.length) + ' clip(s), ' +
            sbeFmtTime(sbeFilmDuration(SBE.clips)) +
            T('editor.the_arrangement_it_replaced_was', '. The arrangement it replaced was kept.'),
            { kind: 'success', duration: 6000 });
}

// ---------------------------------------------------------------------------
// PAINT
// ---------------------------------------------------------------------------
function sbeSpan() {
  // THE SCROLLER RUNS PAST THE LAST FRAME. The ruler is drawn against the
  // longer of the film and the soundtrack — and then past both, by the slack
  // above, because "the film's length and the audio's placement are
  // independent facts". Without the tail the music could not be dragged one
  // second beyond the final cut: there was no timeline out there to drag it
  // onto. The old `film + 120` ceiling is gone with it; it capped the RULER
  // while the waveform kept going, so the far end of a long track was drawn
  // and unreachable at the same time.
  const film = sbeFilmDuration(SBE.clips);
  const w = sbeMusicWindow(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
  const music = (w.film_end === null) ? w.film_start : w.film_end;
  // ...and the audio tracks, whose strips are placed on the film as freely as
  // the music is and must stay reachable past the last cut.
  let tracksEnd = 0;
  for (const t of (SBE.tracks || [])) {
    for (const s of (t.strips || [])) tracksEnd = Math.max(tracksEnd, sbeTsWindow(s).film_end);
  }
  const base = Math.max(film, music, tracksEnd, 0);
  const slack = Math.min(SBE_SLACK_MAX,
                         Math.max(SBE_SLACK_MIN, base * SBE_SLACK_RATIO));
  return Math.max(SBE_SPAN_MIN, base + slack);
}

function sbePx(t) { return sbeNum(t) * SBE.pps; }

function sbePaint() {
  if (!SBE.open) return;
  // THE SELECTION'S INVARIANT, ENFORCED IN ONE PLACE. Everything downstream —
  // the track, the strips, the clip bar, the inspector — reads the set, and
  // this is the only line that repairs it. See sbeSelNormalise.
  sbeSelNormalise();
  const span = sbeSpan();
  // NEVER FURTHER OUT THAN "THE WHOLE FILM". The floor moves with the window
  // and with the film's length, so widening the window re-fits instead of
  // leaving a strip of empty track on the right, and the slider's left end
  // keeps meaning what it says.
  const floor = sbeZoomMin();
  if (SBE.pps < floor) SBE.pps = floor;
  const width = Math.max(320, Math.ceil(span * SBE.pps) + SBE_TL_PAD);
  const inner = sbeEl('sbeInner');
  if (!inner) return;
  inner.style.width = width + 'px';
  sbePaintRuler(span, width);
  sbePaintWave(span, width);
  sbePaintMusic(width);
  sbePaintOverlays();
  // THE STAGE'S CARD FOLLOWS THE LANE. A title removed from the lane (or
  // undone back onto it) must leave or return on the monitor in the same
  // paint, not on the next scrub — the review caught a deleted title still
  // painting over the picture.
  sbeOvPaint();
  // ROOM TONE FOLLOWS THE FILM'S LENGTH, before the lanes are drawn.
  sbeRtFollow();
  sbePaintTrack();
  sbePaintAudioLane();
  sbePaintTracks();
  if (ED.src === 'sound') edRtPaint();
  sbePaintHead();
  sbePaintCbar();
  sbePaintInspector();
  sbePaintHeads();
  sbePaintMix();
  sbePaintKeys();
  sbePaintChrome();
  // AN EDIT MOVES THE GROUND. Every mutation, undo, redo and adopt lands
  // here, so this is the one place that cannot be forgotten. Unforced: the
  // slip tolerance keeps a drag from re-seeking sixty times a second.
  sbeStripSync();
  // EVERY EDIT AND EVERY SELECTION LANDS HERE, so this is where the sound
  // area's idle is restarted — a click that deselected the last strip has to
  // start the clock without every click path knowing that it did.
  // LAST, and after the inspector: the row's budget is what the column has
  // left once everything else has been laid out, and the inspector is the
  // one that changes height when a clip is selected.
  sbeFitMonitors();
}

// Measure, then size. Everything in the cut column except the monitor row and
// the timeline is read off the DOM here; the timeline is counted at the height
// it is ENTITLED to rather than at its live height, because it is the row that
// absorbs whatever is left over — reading it would make this function its own
// input and the two would oscillate. That entitlement used to be the CSS floor
// and is now the user's own number, which is the whole of the resize handle:
// nothing is resized, one term of this subtraction moved.
function sbeFitMonitors() {
  const row = sbeEl('sbeMonitors');
  const col = sbeEl('edStage');
  const plan = sbeEl('sbTimeline');
  if (!row || !col || !plan || plan.hidden) return;
  // Inside the stacking breakpoint the PAGE is the scroller and the column
  // has no fixed height to budget against, so the CSS there is the answer.
  if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
    for (const p of ['--sbe-prog-h', '--sbe-src-h', '--sbe-rail-w', '--sbe-row-h']) {
      row.style.removeProperty(p);
    }
    // The lanes go back to their CSS heights too — a stacked page has no
    // column to take the height from, and the handle is display:none there.
    for (const p of ['--sbe-tl-h', '--sbe-ov-h', '--sbe-track-h',
                     '--sbe-alane-h', '--sbe-wave-h']) {
      plan.style.removeProperty(p);
    }
    return;
  }
  const gap = parseFloat(getComputedStyle(plan).rowGap) || 8;
  let used = 0, shown = 0;
  for (const kid of plan.children) {
    const h = kid.getBoundingClientRect().height;
    if (!h && kid !== row) continue;
    shown++;
    if (kid === row) continue;
    used += (kid.id === 'sbeTlWrap') ? 0 : h;
  }
  // A monitor column is taller than its picture by its own label bar and the
  // gap above it. Read off the PROGRAM column, not the row: the row's height
  // is the thing being solved for, and reading that would be a circle. The
  // bar has a fixed min-height and does not wrap, so this is a constant.
  const prog = sbeEl('sbeStage');
  const col2 = prog ? prog.parentElement : null;
  const chrome = (prog && col2)
    ? Math.max(0, Math.round(col2.getBoundingClientRect().height -
                             prog.getBoundingClientRect().height))
    : 30;
  // WHAT THE TWO OF THEM HAVE TO SHARE, and then the split. The ceiling on
  // the timeline's share is the one clamp that keeps this honest: whatever the
  // handle was dragged to, the monitors keep SBE_MON_MIN_H — a 120px picture
  // is small but it is still a picture, and it is the same floor sbeMonitorFit
  // has always refused to go under.
  const avail = col.clientHeight - used - gap * Math.max(0, shown - 1) - chrome;
  // THE AUDIO TRACKS RIDE ON TOP of the height the handle sets: one strip
  // lane per track plus the add row. The lanes that were there keep what the
  // user gave them, and the monitors pay for the new ones.
  // Both ends read the CURRENT lane set: with the sound lanes small the box
  // can use less height, every track costs a fifth of what it did, and the
  // difference lands in `budget` below — which is the picture.
  const extra = sbeExtraLanesH(sbeLaneHeights(sbeTlClamp(SBE.tlH, sbeTlRoof())));
  SBE.tlMax = Math.max(sbeTlFloor(),
                       Math.min(sbeTlRoof(), Math.round(avail - SBE_MON_MIN_H - extra)));
  // The PREFERENCE is never overwritten by a window that cannot honour it —
  // shrink the browser and the timeline gives the height back; widen it again
  // and the drag the user made is still there.
  const want = sbeTlClamp(SBE.tlH, SBE.tlMax);
  const budget = avail - want - extra;
  const apply = (b) => {
    const fit = sbeMonitorFit(row.clientWidth, b,
                              { src: sbeSrcShown(), rail: !!SBE.inspect });
    row.style.setProperty('--sbe-prog-h', Math.round(fit.progH) + 'px');
    row.style.setProperty('--sbe-src-h', Math.round(fit.srcH) + 'px');
    row.style.setProperty('--sbe-rail-w', Math.round(fit.rail) + 'px');
    row.style.setProperty('--sbe-row-h', Math.round(fit.progH + chrome) + 'px');
    // A 16:9 PAIR IS USUALLY WIDTH-LIMITED, so the monitors routinely decline
    // part of the budget they were offered. That leftover has always gone to
    // the timeline — it is the flex row — but it went entirely onto the
    // picture track, which is capped at 240 and then wastes it. Handing it to
    // the same distribution the drag uses means a tall window arrives with
    // taller sound lanes instead of a dead band under them.
    // THE TERM IS SIGNED, and that is what makes the correction below work at
    // the top of the handle's range: there the monitors are already at their
    // own floor and cannot give anything back, so whatever the column is
    // overflowing by has to come off the TIMELINE or it does not come off
    // anything. Floored, never negative — the box may not shrink into itself.
    // ...AND IT MAY NOT HAND THE TIMELINE MORE THAN ITS LANES CAN USE. With
    // the sound lanes small the picture and the overlay reach their caps in
    // the first 80px, so anything past the roof is dead band inside the box
    // rather than a taller lane — the column keeps it instead.
    sbeApplyTl(Math.max(sbeTlFloor(),
                        Math.min(sbeTlRoof(), want + Math.round(b - fit.progH))));
  };
  apply(budget);
  // ONE CORRECTION, NEVER A LOOP. Rounding, a sticky bar's own padding and a
  // row that came out a pixel taller than the sum of its parts all land here
  // as a few pixels of column scroll — measured at 10px at 1900x1000. Reading
  // the overflow back and taking it off the budget is exact where a guessed
  // safety margin would be a permanent tax on the picture. Guarded so it can
  // only ever shrink, and only once per paint.
  const over = col.scrollHeight - col.clientHeight;
  if (over > 1 && over < 200) apply(budget - over);
  // THE TWO SOUND LANES ARE DRAWN, NOT STYLED, so a variable cannot resize
  // them on its own: the soundtrack's canvas carries a backing store and a
  // clip strip's waveform is emitted at its own height. Both were painted
  // BEFORE this function ran — it is deliberately last, because the
  // inspector's height is one of its inputs — so when this pass moves the
  // height, they are one pass behind and a 54px bitmap is left stretched over
  // a 122px lane. Redrawn here, and only when the number actually moved.
  if (SBE.laneAt !== SBE.tlNow) {
    SBE.laneAt = SBE.tlNow;
    sbePaintAudioLane();
    sbePaintTracks();
    const inner = sbeEl('sbeInner');
    if (inner) sbePaintWave(sbeSpan(), parseFloat(inner.style.width) || 0);
  }
}

// The one writer of the timeline's height. Five variables on #sbTimeline: the
// box, and the four lanes inside it. Everything downstream — the CSS, the
// strip waveform's viewBox, the soundtrack canvas — reads the same numbers, so
// the picture and the pointer maths cannot disagree about where a strip is.
function sbeApplyTl(px) {
  const floor = sbeTlFloor();
  const tl = Math.max(floor, Math.round(sbeNum(px, floor)));
  SBE.tlNow = tl;
  const plan = sbeEl('sbTimeline');
  if (!plan || !plan.style) return;
  const L = sbeLaneHeights(tl);
  plan.style.setProperty('--sbe-tl-h', (tl + sbeExtraLanesH(L)) + 'px');
  plan.style.setProperty('--sbe-ov-h', L.ov + 'px');
  plan.style.setProperty('--sbe-cap-h', L.cap + 'px');
  plan.style.setProperty('--sbe-track-h', L.track + 'px');
  plan.style.setProperty('--sbe-alane-h', L.alane + 'px');
  plan.style.setProperty('--sbe-wave-h', L.wave + 'px');
}

// How tall one clip's sound strip is drawn, in the same pixels the lane was
// given. Read from the number rather than from the DOM because the lane is
// painted BEFORE sbeFitMonitors runs in any given paint, and a strip that
// measured the live lane would be drawing last frame's height.
function sbeStripH() {
  // SEVEN, not six: the lane is border-box with a 1px top rule, and the strip
  // inside it is inset 3px top and bottom. Off by that one pixel the viewBox
  // and the box disagree and every waveform is drawn 4% tall.
  // 14 is the shortest strip that can still hold a level line and a point —
  // and it is the wrong floor for a lane that is deliberately 18px, so a small
  // lane gets the only floor that matters there: the box it is drawn in.
  return Math.max(sbeAudioSmall() ? 8 : 14,
                  sbeLaneHeights(SBE.tlNow || SBE.tlH).alane - 7);
}

// ---- the drag itself ----------------------------------------------------
// Pointer capture, because a resize that stops working the moment the pointer
// leaves the 10px strip it started on is a resize that fights you.
function sbeTlGrabDown(ev) {
  SBE.tlDrag = { y0: ev.clientY, h0: SBE.tlNow || SBE.tlH };
  try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) {}
  document.body.classList.add('sbe-resizing');
  // NOT preventDefault: cancelling pointerdown suppresses the compatibility
  // mouse events, and the double-click reset is one of them. The body class
  // is what stops the drag selecting the transport's labels.
}

function sbeTlGrabMove(ev) {
  const d = SBE.tlDrag;
  if (!d) return;
  // UP IS TALLER. clientY falls as the pointer rises, so the delta is
  // subtracted and the edge follows the pointer exactly.
  sbeTlSet(d.h0 - (ev.clientY - d.y0));
  ev.preventDefault();
}

function sbeTlGrabUp(ev) {
  if (!SBE.tlDrag) return;
  SBE.tlDrag = null;
  document.body.classList.remove('sbe-resizing');
  try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (e) {}
  sbeTlPrefWrite(SBE.tlH);
}

// Set, lay out, repaint — in that order. sbeApplyTl runs FIRST so the lanes
// already have their new heights when sbePaint draws into them, and
// sbeFitMonitors (last inside sbePaint) gives the monitors what is left and
// corrects tlNow for what the window could actually spare.
function sbeTlSet(px) {
  SBE.tlH = sbeTlClamp(px, SBE.tlMax);
  sbeApplyTl(SBE.tlH);
  sbePaint();
}

// DOUBLE-CLICK RESETS, the same gesture the fade corners and the level line
// already answer to on this timeline.
function sbeTlReset() {
  sbeTlSet(sbeTlFloor());
  sbeTlPrefWrite(SBE.tlH);
}

function sbeTlGrabKey(ev) {
  const step = ev.shiftKey ? SBE_TL_STEP_BIG : SBE_TL_STEP;
  const now = SBE.tlNow || SBE.tlH;
  if (ev.key === 'ArrowUp') sbeTlSet(now + step);
  else if (ev.key === 'ArrowDown') sbeTlSet(now - step);
  else if (ev.key === 'Home') sbeTlSet(sbeTlFloor());
  else return;
  // The Editor's own shortcuts own the arrows (a frame at a time) and Home.
  // A focused handle is not the timeline, so the event stops here.
  ev.preventDefault();
  ev.stopPropagation();
  sbeTlPrefWrite(SBE.tlH);
}

// FILM-58: one small flag per marker, on the ruler. Click jumps the
// playhead to it, right-click removes it — see the listeners in edInit.
function sbeMarkerBands(markers, span) {
  let out = '';
  for (const m of markers || []) {
    const at = sbeNum(m.at);
    if (at < -1e-6 || at > span + 1e-6) continue;
    const kind = (m && (m.kind === 'beat' || m.kind === 'lyric')) ? m.kind : 'note';
    const word = kind === 'beat' ? T('editor.beat', 'Beat') : kind === 'lyric' ? T('editor.lyric', 'Lyric') : T('editor.marker', 'Marker');
    out += '<span class="sbe-marker is-' + kind + '" data-marker="' + escapeHtml(m.id)
      + '" data-at="' + at.toFixed(4) + '" '
      + 'style="left:' + sbePx(at).toFixed(1) + 'px" '
      + 'title="' + escapeHtml((m.label ? m.label + ' · ' : '') + word + ' · '
          + sbeFmtTime(at) + T('editor.click_to_jump_right_click', ' — click to jump, right-click to remove')) + '"></span>';
  }
  return out;
}

function sbePaintRuler(span, width) {
  const r = sbeEl('sbeRuler');
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  let step = steps[steps.length - 1];
  for (const s of steps) { if (s * SBE.pps >= 54) { step = s; break; } }
  // ONE FORMAT PER ZOOM, DECIDED FROM THE STEP. Stripping the fractional
  // zeros per LABEL made neighbouring ticks different shapes — 0:00.50 beside
  // 0:01 beside 0:01.50 — so the eye read a rhythm change where the time is
  // perfectly regular, and tabular numerals cannot save a ruler whose labels
  // have different lengths.
  const decimals = step < 1;
  let html = '';
  for (let t = 0; t <= span + 1e-6; t += step) {
    const x = sbePx(t);
    const lab = decimals ? sbeFmtTime(t) : sbeFmtTime(t).replace(/\.00$/, '');
    html += '<i style="left:' + x.toFixed(1) + 'px"></i>' +
            '<b style="left:' + x.toFixed(1) + 'px">' + lab + '</b>';
  }
  // THE SONG'S SECTIONS, as faint bands behind the ticks: the arc the
  // Director cut to, on the film's clock. Track seconds become film seconds
  // through the same music window the bed and the beat grid use, so a
  // trimmed or slid soundtrack moves its sections with it.
  html += sbeSectionBands(SBE.sections, SBE.audio, SBE.peaks ? SBE.peaks.duration : 0, span);
  html += sbeMarkerBands(SBE.markers, span);
  r.innerHTML = html;
  r.style.width = width + 'px';
  if (r.classList) r.classList.toggle('has-sections', !!(SBE.sections && SBE.sections.length));
}

function sbeSectionBands(sections, audio, trackDur, span) {
  if (!sections || !sections.length) return '';
  const w = sbeMusicWindow(audio || {}, trackDur || 0);
  let out = '';
  for (const s of sections) {
    const a = w.film_start + (sbeNum(s.start) - w.head);
    const b = w.film_start + (sbeNum(s.end) - w.head);
    const x0 = Math.max(0, a), x1 = Math.min(span, b);
    if (x1 - x0 <= 1e-6) continue;
    const px = sbePx(x1 - x0);
    const e = sbeNum(s.energy);
    const heat = e >= 0.75 ? 'loud' : (e <= 0.35 ? 'quiet' : 'steady');
    out += '<u class="sbe-sec is-' + escapeHtml(String(s.label || 'verse')) + '" ' +
           'title="' + escapeHtml(String(s.label || '') + ' · ' + sbeFmtTime(x0) + '–' + sbeFmtTime(x1)
             + ' · ' + heat + T('editor.the_director_cuts', ' — the Director cuts ') + (String(s.label) === 'chorus' ? 'fastest' : (String(s.label) === 'intro' || String(s.label) === 'outro' ? 'slowest' : T('editor.at_the_base_pace', 'at the base pace')) + ' here')) + '" ' +
           'style="left:' + sbePx(x0).toFixed(1) + 'px;width:' + px.toFixed(1) + 'px">' +
           (px > 40 ? escapeHtml(String(s.label || '')) : '') + '</u>';
  }
  return out;
}

function sbePaintWave(span, width) {
  const cv = sbeEl('sbeWave');
  const none = sbeEl('sbeWaveNone');
  // The soundtrack's lane takes its share of a dragged edge too — it is the
  // other surface you edit sound on. Read from the same distribution the CSS
  // variable came from, so the canvas's backing store and its box agree.
  const h = sbeLaneHeights(SBE.tlNow || SBE.tlH).wave;
  if (!SBE.peaks) {
    cv.hidden = true;
    none.hidden = false;
    none.style.width = width + 'px';
    none.innerHTML = SBE.audio && SBE.audio.path
      ? T('editor.no_waveform_yet_press_prepare', 'No waveform yet — press Prepare to build the proxies, the waveform and the beat grid.')
      : T('editor.no_soundtrack_on_this_timeline', 'No soundtrack on this timeline. Point one at it below and press Prepare.');
    return;
  }
  none.hidden = true;
  cv.hidden = false;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.ceil(width * dpr);
  cv.height = Math.ceil(h * dpr);
  cv.style.width = width + 'px';
  cv.style.height = h + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, h);
  const css = getComputedStyle(document.body);
  const mid = h / 2;

  // Beats go UNDER the waveform — they are the reference, not the subject.
  // Downbeats go OVER it, further down this function: a bar line you cannot
  // find behind the loudest part of the track is not a grid, it is a texture.
  const guess = sbeGridIsAGuess(SBE.beats);
  const grid = sbeBeatGrid(SBE.beats, 0, sbeSpan(), (SBE.audio || {}).offset);
  for (const b of grid) {
    if (b.down) continue;
    g.strokeStyle = guess ? 'rgba(182,191,209,0.16)' : 'rgba(88,166,255,0.30)';
    g.lineWidth = 1;
    const x = Math.round(sbePx(b.t)) + 0.5;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }

  const off = sbeNum((SBE.audio || {}).offset);
  const p = SBE.peaks;
  const win = sbeMusicWindow(SBE.audio, p.duration);
  const w = Math.max(1, SBE.pps / p.rate);
  const strong = (css.getPropertyValue('--border-strong') || '#3a3a40').trim();
  // THE TRIMMED-AWAY PART IS STILL DRAWN, faintly. A trim you cannot see the
  // other side of is a trim you cannot pull back — the seconds are not gone,
  // they are outside the window, and the picture should say which.
  for (let i = 0; i < p.count; i++) {
    const tt = i / p.rate;                 // where this bucket is IN THE TRACK
    const t = tt - off;                    // ...and where that lands on the film
    if (t < 0) continue;
    const x = sbePx(t);
    if (x > width) break;
    const live = tt >= win.head - 1e-9
              && (win.tail === null || tt <= win.tail + 1e-9);
    g.fillStyle = strong;
    g.globalAlpha = live ? 1 : 0.28;
    const y0 = mid - p.hi[i] * mid * 0.94;
    const y1 = mid - p.lo[i] * mid * 0.94;
    g.fillRect(x, y0, w, Math.max(1, y1 - y0));
  }
  g.globalAlpha = 1;
  for (const b of grid) {
    if (!b.down) continue;
    g.strokeStyle = guess ? 'rgba(182,191,209,0.42)' : 'rgba(88,166,255,0.85)';
    g.lineWidth = 1;
    const x = Math.round(sbePx(b.t)) + 0.5;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }

  // Where the music runs out. Past this line there is no grid and no waveform,
  // and the film is on its own.
  if (p.duration > 0) {
    const x = Math.round(sbePx(p.duration - off)) + 0.5;
    if (x < width) {
      g.strokeStyle = 'rgba(228,228,231,0.6)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    }
  }
}

// THE BLOCK, over the picture of the track. It exists whenever there is a
// soundtrack and a length to give it — the waveform is not a precondition,
// because `audio.duration` is known before prepare has run and a strip you
// cannot grab until you have pressed Prepare is a strip that looks broken.
function sbePaintMusic(width) {
  const el = sbeEl('sbeMusicClip');
  if (!el) return;
  const a = SBE.audio;
  const w = sbeMusicWindow(a, SBE.peaks ? SBE.peaks.duration : 0);
  if (!a || !a.path || w.duration <= 0 || w.tail === null) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const left = sbePx(w.film_start);
  const right = sbePx(w.film_end === null ? w.film_start : w.film_end);
  el.style.left = left.toFixed(1) + 'px';
  el.style.width = Math.max(3, right - left).toFixed(1) + 'px';
  el.classList.toggle('is-sel', SBE.sel === '@music');
  const name = String(a.path || '').split('/').pop();
  const played = Math.max(0, (w.film_end === null ? 0 : w.film_end) - w.film_start);
  const label = name + ' · ' + sbeFmtTime(w.film_start) + ' · ' +
    played.toFixed(2) + 's' + (w.trimmed ? T('editor.trimmed', ' · trimmed') : '');
  sbeEl('sbeMusicName').textContent = (right - left > 120) ? label : '';
  el.title = name + T('editor.starts_at', '\nStarts at ') + sbeFmtTime(w.film_start) +
    ' of the __SEQ__, from ' + sbeFmtTime(w.head) + T('editor.of_the_track', ' of the track.') +
    T('editor.drag_to_move_it_the', '\nDrag to move it (the others stay) · pull either end to trim · hold Alt to ignore the cuts.') +
    T('editor.corners_fade_it_double_click', '\nCorners fade it · double-click the level line to add a point.');
  sbePaintBedLevel(el, Math.max(3, right - left));
}

// THE BED'S LEVEL LINE, POINTS AND FADE RAMPS. Everything here is the strip
// painter's arithmetic with one substitution — the bed's curve instead of a
// clip's — because a second copy of it is a second thing to drift. The
// waveform is NOT redrawn: `#sbeWave` already paints the whole track under
// this block, and drawing it twice would be two pictures of one sound.
function sbePaintBedLevel(el, px) {
  const layer = el.querySelector('.sbe-mc-lvl');
  const band = el.querySelector('.sbe-fade-band');
  if (!layer) return;
  const a = SBE.audio || {};
  // THE FILM, NOT THE PROBE. The bed's clock is the document's own length and
  // the film's when the document is silent — the render reads edit.json and
  // has never seen peaks.json, so anything the probe contributed here would be
  // a level only the browser could compute. See `sbeBedLen`.
  const dur = sbeFilmDuration(SBE.clips);
  const n = sbeBedLen(a, dur);
  const H = Math.max(14, Math.round(el.getBoundingClientRect().height)
                     || (sbeLaneHeights(SBE.tlNow || SBE.tlH).wave - 8));
  // WHAT THE RENDER WILL DO, not what was authored. The fader and the duck
  // are in this line as well as the envelope, so the picture of the level is
  // the level — which is the entire complaint this feature answers.
  const curve = sbeBedGainPoints(a, SBE.clips, dur);
  const pts = curve.length ? curve : [[0, 1], [n || 1, 1]];
  const yOf = g => sbeStripY(g, H);
  const xOf = t => (n > 0 ? (t / n) * px : 0);
  let line = '';
  for (let i = 0; i < pts.length; i++) {
    line += (i ? 'L' : 'M') + xOf(pts[i][0]).toFixed(2) + ','
          + yOf(pts[i][1]).toFixed(2);
  }
  let body = '<path class="sbe-lvl-u" d="' + line + '"/>'
           + '<path class="sbe-lvl" d="' + line + '"/>';
  // THE TARGET STOPS WHERE THE CORNER HANDLES START — the same clip the
  // strips apply, for the same reason: two controls claiming one rectangle is
  // how the fade handle got lost inside the trim grip in the first place.
  const hit = sbeLvlHitPath(pts, xOf, yOf, SBE_LVL_CLEAR, px - SBE_LVL_CLEAR);
  if (hit) body += '<path class="sbe-lvl-hit" d="' + hit + '"/>';
  const gh = SBE.kfGhost;
  if (gh && gh.id === '@music') {
    body += '<circle class="sbe-kf-ghost" cx="' + xOf(gh.t).toFixed(2) + '" '
          + 'cy="' + yOf(gh.g).toFixed(2) + '" r="'
          + Math.max(3.6, Math.min(6.5, H / 5.5)).toFixed(2) + '"/>';
  }
  // Only the USER's points get a handle, exactly as on a strip: the fade
  // corners are already a gesture of their own, and a dot on them would offer
  // two ways to drag one number in opposite directions.
  const own = sbeAfx(a, n).points;
  const R = Math.max(3.2, Math.min(6, H / 6));
  for (let i = 0; i < own.length; i++) {
    body += '<circle class="sbe-kf" data-bkf="' + i + '" '
          + 'cx="' + xOf(own[i][0]).toFixed(2) + '" '
          + 'cy="' + yOf(sbeLerpGain(curve.length ? curve : own, own[i][0])).toFixed(2) + '" '
          + 'style="--kf-r:' + R.toFixed(2) + 'px" '
          + 'r="' + R.toFixed(2) + '"/>';
  }
  layer.innerHTML = '<svg width="' + Math.max(1, px).toFixed(0) + '" height="' + H
    + '" viewBox="0 0 ' + Math.max(1, px).toFixed(0) + ' ' + H
    + '" preserveAspectRatio="none">' + body + '</svg>';
  // A BED TOO SHORT TO CARRY THEM OFFERS NEITHER. An 8px stub of a control is
  // worse than none — the same rule the strips' handles follow.
  if (band) band.hidden = !(px >= 2 * SBE_LVL_CLEAR + SBE_LVL_MIN_SPAN);
}

// ---- the music, dragged --------------------------------------------------
// Same three modes as a clip, the same pointer-capture shape, and the same
// rule about a gesture that moved the pointer without moving the film.
// WHERE THE POINTER IS ON THE BED, in the coordinates a level cares about.
// The strip lane's `sbeStripAt` for the soundtrack: how far along the played
// window, and what gain that height means.
function sbeBedAt(ev) {
  const el = sbeEl('sbeMusicClip');
  if (!el || el.hidden) return null;
  const a = SBE.audio;
  if (!a || !a.path) return null;
  // NOT WHILE THE POINTER IS ON A CORNER HANDLE. The clipped hit path keeps
  // the LINE off those pixels, but the proximity test below knows nothing
  // about paths — and it is what the hover ghost asks, so without this a fade
  // handle would sit under a ghost promising a point it could never place.
  if (ev.target.closest('.sbe-fade-h')) return null;
  const r = el.getBoundingClientRect();
  const n = sbeBedLen(a, sbeFilmDuration(SBE.clips));
  if (n <= 0) return null;
  return {
    rect: r, len: n,
    t: n * Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
    g: sbeStripGain(ev.clientY, r.top, r.height),
  };
}

// A click within SBE_LVL_GRAB of the bed's level places a point and starts
// dragging it — one gesture, the same one the strips answer to.
function sbeBedLevelClick(ev) {
  const at = sbeBedAt(ev);
  if (!at) return false;
  const dur = sbeFilmDuration(SBE.clips);
  const onLine = sbeStripY(sbeBedGainAt(SBE.audio, SBE.clips, dur, at.t),
                           at.rect.height);
  const near = Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB;
  if (!near && !ev.target.closest('.sbe-lvl-hit')) return false;
  const before = JSON.stringify(SBE.audio || {});
  const next = sbeBedAddKeyframe(SBE.audio, at.t, at.g, dur);
  if (!next) return false;
  sbeSetAudio(next);
  SBE.sel = '@music';
  SBE.kfGhost = null;
  const pts = sbeAfx(SBE.audio, at.len).points;
  let idx = 0;
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(pts[i][0] - sbeRound(at.t)) < 1e-3) { idx = i; break; }
  }
  SBE.musicDrag = { mode: 'bkf', index: idx, rect: at.rect,
                    before: before, moved: true };
  try { sbeEl('sbeMusicLane').setPointerCapture(ev.pointerId); } catch (e) {}
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  return true;
}

function sbeOnMusicDown(ev) {
  // Only the main button drags. A right-click used to select the bed and arm
  // a drag on its way to the browser's own menu.
  if (ev && ev.button !== undefined && ev.button !== 0) return;
  if (sbeAudioSmall()) { sbeAudioOpenFrom(ev); return; }
  const el = sbeEl('sbeMusicClip');
  if (!el || el.hidden) return;
  const a = SBE.audio;
  if (!a || !a.path) return;
  const lane = sbeEl('sbeMusicLane');
  const w = sbeMusicWindow(a, SBE.peaks ? SBE.peaks.duration : 0);
  // The BED's clock, which is not the block's picture: see `sbeBedLen`.
  const dur = sbeFilmDuration(SBE.clips);
  SBE.sel = '@music';
  // GESTURE PRECEDENCE, MOST SPECIFIC FIRST, and it is deliberately the same
  // list the clip-sound lane uses — one rule for both, or the soundtrack would
  // behave differently from the strip above it for no reason a user could name.
  //   1. a point on the level line
  //   2. a corner fade handle  (sits over the grip's hit area)
  //   3. the level line itself
  //   4. the grips             (trim)
  //   5. the block             (move)
  const kf = ev.target.closest('.sbe-kf');
  if (kf && kf.dataset.bkf !== undefined) {
    const before = JSON.stringify(a);
    // SHIFT-CLICK DELETES. A modifier rather than a second affordance drawn on
    // a 6px target, which would be a delete nobody meant.
    if (ev.shiftKey) {
      const gone = sbeBedDeleteKeyframe(a, sbeNum(kf.dataset.bkf), dur);
      if (gone) { sbeSetAudio(gone); sbeMusicCommit(before); }
      ev.preventDefault();
      return;
    }
    SBE.musicDrag = { mode: 'bkf', index: sbeNum(kf.dataset.bkf),
                      rect: el.getBoundingClientRect(),
                      before: before, moved: false };
    try { lane.setPointerCapture(ev.pointerId); } catch (e) {}
    ev.preventDefault();
    sbePaint();
    return;
  }
  const fh = ev.target.closest('.sbe-fade-h');
  if (fh && fh.dataset.bfade !== undefined) {
    const e0 = sbeAfx(a, sbeBedLen(a, dur));
    SBE.musicDrag = {
      mode: 'bfade', edge: fh.dataset.bfade, x0: ev.clientX,
      f0: (fh.dataset.bfade === 'out') ? e0.fade_out : e0.fade_in,
      before: JSON.stringify(a), moved: false,
    };
    try { lane.setPointerCapture(ev.pointerId); } catch (e) {}
    ev.preventDefault();
    sbePaint();
    return;
  }
  if (!ev.target.closest('.sbe-grip') && sbeBedLevelClick(ev)) {
    ev.preventDefault();
    return;
  }
  const grip = ev.target.closest('.sbe-grip');
  SBE.musicDrag = {
    mode: grip ? (grip.classList.contains('r') ? 'trimR' : 'trimL') : 'move',
    x0: ev.clientX,
    t0: sbeTimeFromEvent(ev, lane),
    fs0: w.film_start,
    fe0: (w.film_end === null ? w.film_start : w.film_end),
    before: JSON.stringify(a), moved: false,
  };
  el.classList.add('is-drag');
  try { lane.setPointerCapture(ev.pointerId); } catch (e) {}
  ev.preventDefault();
  sbePaint();
}

// ONE WRITER for the soundtrack object, so every gesture that changes it —
// drag, trim, fade, point, level, duck — marks the document dirty the same way
// and none of them can forget the queued save.
function sbeSetAudio(next) {
  SBE.audio = next;
  SBE.edit = SBE.edit || {};
  SBE.edit.audio = next;
}

function sbeMusicCommit(beforeJson) {
  // THE FINGERPRINT IS THE WHOLE OBJECT, not a list of three field names. The
  // list was `offset`, `trim_start`, `trim_end` — written when those were all
  // a soundtrack had — and a fade, a keyframe or a level change would have
  // compared EQUAL and been silently discarded on pointerup. That defect has
  // already shipped twice on this timeline under the name `sbeDragFingerprint`.
  if (JSON.stringify(SBE.audio || {}) === beforeJson) { sbePaint(); return; }
  SBE.undo.push(sbeSnapshot(JSON.parse(beforeJson)));
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

function sbeOnMusicMove(ev) {
  const d = SBE.musicDrag;
  const dur = sbeFilmDuration(SBE.clips);   // the BED's clock — see sbeBedLen
  // NOTHING BEING DRAGGED IS A HOVER, and a hover is where the level line
  // teaches — the same answer the strip lane gives.
  if (!d) { sbeBedGhost(ev); return; }
  if (d.mode === 'bkf') {
    const r = d.rect;
    const n = sbeBedLen(SBE.audio, dur);
    const t = n * Math.max(0, Math.min(1,
      (ev.clientX - r.left) / Math.max(1, r.width)));
    d.moved = true;
    const next = sbeBedMoveKeyframe(SBE.audio, d.index, t,
                                    sbeStripGain(ev.clientY, r.top, r.height), dur);
    if (next) sbeSetAudio(next);
    sbePaint();
    return;
  }
  if (Math.abs(ev.clientX - d.x0) > 3) d.moved = true;
  if (!d.moved) return;
  if (d.mode === 'bfade') {
    // The out-fade grows LEFTWARD from the block's right edge, so its pointer
    // delta is negated — same as the strips'.
    const adt = (d.edge === 'out') ? -(ev.clientX - d.x0) / SBE.pps
                                   : (ev.clientX - d.x0) / SBE.pps;
    sbeSetAudio(sbeSetBedFade(SBE.audio, d.edge, Math.max(0, d.f0 + adt), dur));
    sbePaint();
    return;
  }
  const dt = (ev.clientX - d.x0) / SBE.pps;
  const tol = SBE_SNAP_PX / SBE.pps;
  const snapOn = sbeSnapEnabled(ev);
  const marks = sbeMusicSnaps(SBE.clips);
  const anchor = (d.mode === 'trimR') ? d.fe0 : d.fs0;
  const want = sbeSnapToList(Math.max(0, anchor + dt), marks, tol, snapOn);
  const next = sbeMusicEdit(SBE.audio, d.mode, want,
                            SBE.peaks ? SBE.peaks.duration : 0);
  sbeApplyMusic(next);
  sbePaint();
}

function sbeOnMusicUp(ev) {
  const d = SBE.musicDrag;
  SBE.musicDrag = null;
  if (!d) return;
  const el = sbeEl('sbeMusicClip');
  if (el) el.classList.remove('is-drag');
  if (!d.moved) {
    // A press that never travelled is a scrub, exactly as it is anywhere else
    // on this lane — the block covers most of the waveform, so swallowing the
    // click would take the lane's scrubber away with it. A press that landed
    // ON a control is not a scrub, though: a point tapped and released has
    // selected itself, and jumping the playhead would be a surprise.
    if (d.mode !== 'bkf' && d.mode !== 'bfade') {
      sbeSeek(sbeTimeFromEvent(ev, sbeEl('sbeMusicLane')));
      return;
    }
  }
  sbeMusicCommit(d.before);
}

// HOVER TEACHES, on the bed as on the strips: near the line, a ghost point
// follows the pointer so the gesture is visible before it is performed.
function sbeBedGhost(ev) {
  const at = sbeBedAt(ev);
  if (at) {
    const dur = sbeFilmDuration(SBE.clips);
    const onLine = sbeStripY(sbeBedGainAt(SBE.audio, SBE.clips, dur, at.t),
                             at.rect.height);
    if (Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB) {
      const g = SBE.kfGhost;
      if (!g || g.id !== '@music' || Math.abs(g.t - at.t) > 0.01) {
        SBE.kfGhost = { id: '@music', t: at.t, g: at.g };
        sbePaint();
      }
      return;
    }
  }
  if (SBE.kfGhost && SBE.kfGhost.id === '@music') {
    SBE.kfGhost = null;
    sbePaint();
  }
}

// DOUBLE-CLICK ADDS A POINT on the bed's body, exactly as on a strip. Plain
// drag stays "move the music" — the gesture this lane already had — so the
// control case is opt-in and the simple case is untouched.
function sbeOnMusicDbl(ev) {
  if (sbeAudioSmall()) { sbeSoundModeSet(true); return; }
  const el = sbeEl('sbeMusicClip');
  if (!el || el.hidden || !ev.target.closest('#sbeMusicClip')) return;
  if (ev.target.closest('.sbe-kf') || ev.target.closest('.sbe-fade-h')) return;
  const at = sbeBedAt(ev);
  if (!at) return;
  const before = JSON.stringify(SBE.audio || {});
  const next = sbeBedAddKeyframe(SBE.audio, at.t, at.g,
                                 sbeFilmDuration(SBE.clips));
  if (!next) return;
  SBE.sel = '@music';
  sbeSetAudio(next);
  sbeMusicCommit(before);
  ev.preventDefault();
}

// Writing the three fields back, and the ONE place that commits a soundtrack
// discovered from peaks.json into the document. `sbeFetchPeaks` deliberately
// does not — a track the arrangement was never cut to must not be saved as if
// it had been — but dragging its strip IS the user saying "this one, here",
// so from that gesture on it belongs to the edit.
function sbeApplyMusic(fields) {
  const a = Object.assign({}, SBE.audio || {});
  a.offset = sbeRound(sbeNum(fields.offset));
  if (fields.trim_start > 0) a.trim_start = sbeRound(fields.trim_start);
  else delete a.trim_start;
  if (fields.trim_end !== null && fields.trim_end !== undefined
      && sbeNum(fields.trim_end) > 0) a.trim_end = sbeRound(fields.trim_end);
  else delete a.trim_end;
  sbeSetAudio(a);
}

// ---- THE MIX CONTROLS, on the A2 head -----------------------------------
// The two numbers the renderer used to keep to itself. `sbeBedGainSlide` is
// the live one — the slider moves, the level line under it moves, the bed you
// are hearing moves — and the commit is what enters the undo stack, so a drag
// across the whole range is one undo and not sixty.
function sbeBedGainSlide(v) {
  if (!SBE.audio || !SBE.audio.path) return;
  if (!SBE.bedGainBefore) SBE.bedGainBefore = JSON.stringify(SBE.audio);
  sbeSetAudio(sbeMixWrite(SBE.audio, { bed_gain: Math.max(0, Math.min(1, sbeNum(v) / 100)) }));
  sbePaintMix();
  sbePaint();
  sbeMusicSync();
}

function sbeBedGainCommit(v) {
  if (!SBE.audio || !SBE.audio.path) return;
  const before = SBE.bedGainBefore || JSON.stringify(SBE.audio);
  SBE.bedGainBefore = null;
  sbeSetAudio(sbeMixWrite(SBE.audio, { bed_gain: Math.max(0, Math.min(1, sbeNum(v) / 100)) }));
  sbePaintMix();
  sbeMusicCommit(before);
  sbeMusicSync();
}

function sbeSetBedDuck(on) {
  if (!SBE.audio || !SBE.audio.path) {
    // Nothing to duck. Put the box back rather than recording a decision
    // about a soundtrack that does not exist.
    sbePaintMix();
    return;
  }
  const before = JSON.stringify(SBE.audio);
  sbeSetAudio(sbeMixWrite(SBE.audio, { duck: !!on }));
  sbePaintMix();
  sbeMusicCommit(before);
}

// The head, painted from the document — never the other way round, which is
// the bug `sbeSetMusicMode`'s comment records: a control that writes on every
// load turns every OPEN of a film into a save the user never made.
function sbePaintMix() {
  const a = SBE.audio || {};
  const has = !!a.path;
  const mix = sbeAudioMix(a);
  const sl = sbeEl('sbeBedGain');
  const num = sbeEl('sbeBedGainNum');
  const dk = sbeEl('sbeBedDuck');
  const note = sbeEl('sbeBedDuckNote');
  const head = document.querySelector('.sbe-gh-mus');
  const pct = Math.round(mix.bed_gain * 100);
  if (sl) { sl.value = String(pct); sl.disabled = !has; }
  if (num) num.textContent = pct + '%';
  // The chip on the A2 head and its pop-up slider: the same number, visible
  // whatever height the lane has.
  const sl2 = sbeEl('sbeBedGain2'), num2 = sbeEl('sbeBedGainNum2'), chip = sbeEl('sbeBedChip');
  if (sl2 && document.activeElement !== sl2) { sl2.value = String(pct); }
  if (sl2) sl2.disabled = !has;
  if (num2) num2.textContent = pct + '%';
  if (chip) { chip.textContent = pct + '%'; chip.hidden = !has; }
  if (dk) { dk.checked = !!mix.duck; dk.disabled = !has; }
  // A CONTROL THAT HAS STOPPED ACTING SAYS SO, LOUDLY. The duck stands down
  // under an authored envelope — never two curves on one level — and a ticked
  // box that was quietly doing nothing is the silent guard this editor has
  // paid for more than once.
  const off = has && sbeBedDuckSuppressed(a, sbeFilmDuration(SBE.clips));
  if (note) {
    note.hidden = !off;
    note.textContent = off ? T('editor.off_your_own_level_line', 'off — your own level line is driving the bed') : '';
  }
  if (head) head.classList.toggle('is-duck-off', off);
}

function sbePaintTrack() {
  const track = sbeEl('sbeTrack');
  const holes = sbeHoles(SBE.clips);
  // ONE LOOKUP FOR THE WHOLE LOOP. `sbeSelHas` normalises and sorts on every
  // call, which is nothing once and O(n^2) inside a sixty-clip paint.
  const selMap = sbeSelMap();
  const selN = sbeSelCount();
  // THE MESSAGE BELONGS WHERE THE EMPTINESS IS. This sentence used to live in
  // the inspector, which is a short auto-scrolled box in the corner — so on a
  // brand-new draft the user read "…media pool to put it here, or Add black
  // for a gap to fill", starting mid-word, while the track itself, the thing
  // that was empty, rendered nothing at all.
  let html = SBE.clips.length ? '' :
    '<div class="sbe-track-empty">' + edTrackHintHtml() + '</div>';
  for (const g of holes) {
    const w = sbePx(g.duration);
    html += '<div class="sbe-gap" data-gap-start="' + g.film_start + '" ' +
            'data-gap-dur="' + g.duration + '" ' +
            'title="Nothing plays here. Click to generate a shot for it." ' +
            'style="left:' + sbePx(g.film_start).toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">' +
            (w > 84 ? escapeHtml(g.duration.toFixed(2) + T('editor.s_hole_fill_it', 's hole · fill it')) : '+') +
            '</div>';
  }
  for (const c of SBE.clips) {
    const w = sbePx(sbeLen(c));
    const kind = sbeKind(c);
    const bright = sbeBright(c);
    const bad = SBE.errors.byId && SBE.errors.byId[c.id];
    const sp = sbeSpeed(c);
    // FILM-15: OFFLINE OUTRANKS EVERY OTHER FLAG — a moved or trashed file
    // is the one thing on this clip that stops it playing at all, so it is
    // the one thing a glance at the track has to say first (only a live
    // slip/roll HUD, FILM-03, which exists just for the length of a drag,
    // sits above it).
    const offline = sbeClipOffline(c);
    // FILM-03: "slip +3 f" ON THE CLIP WHILE IT MOVES — the one place a
    // number can answer "how far did I just move the picture inside its
    // slot", which a slip or a roll drag has no other way to show (the slot
    // itself does not move, so there is no gap or overlap to read it from).
    let dragHud = '';
    if (SBE.drag && SBE.drag.moved && SBE.slipHud !== undefined
        && ((SBE.drag.mode === 'slip' && SBE.drag.id === c.id)
            || (SBE.drag.mode === 'roll' && SBE.drag.roll
                && (SBE.drag.roll.prevId === c.id || SBE.drag.roll.nextId === c.id)))) {
      const f = Math.round(SBE.slipHud * sbeFps());
      dragHud = 'slip ' + (f >= 0 ? '+' : '') + f + ' f';
    }
    const flag = dragHud ? dragHud : offline ? 'offline'
      : (c.locked ? 'lock'
      : (Math.abs(sp - 1) >= 1e-6 ? sp.toFixed(2).replace(/\.?0+$/, '') + 'x'
      : (Math.abs(bright) >= 1e-6
          ? (bright > 0 ? '+' : '') + bright.toFixed(2)
          // "slow" is a VIDEO's problem. A still has no proxy because it needs
          // none and a slug has no file at all, so flagging either as
          // un-scrubbable would be advice to run a Prepare that would do
          // nothing.
          : (kind === 'video' && !c.proxy ? 'slow' : ''))));
    // A NARROW BLOCK KEEPS ITS NAME. A speed or grade badge on a 40 px block
    // printed over the shot code ("9.99X" for S14 at 0.99x); below ~70 px the
    // badge gives way (the speed is in the tooltip, the inspector and the
    // block's colour). A drag's live readout and Offline always show.
    const showFlag = !!flag && (dragHud || offline || (flag === 'slow' ? w >= 36 : w >= 70));
    const cls = T('editor.sbe_clip_is', 'sbe-clip is-') + kind + (selMap[String(c.id)] ? ' is-sel' : '')
              + ((selN > 1 && String(c.id) === String(SBE.sel)) ? ' is-primary' : '')
              + (c.id === SBE.curId ? ' is-playing' : '')
              + (bad ? ' is-bad' : '') + (c.locked ? ' is-locked' : '')
              + (Math.abs(bright) >= 1e-6 ? ' is-graded' : '')
              + (Math.abs(sp - 1) >= 1e-6 ? ' is-retimed' : '')
              + (!sbeFramingIsNeutral(c) ? ' is-framed' : '')
              + (offline ? ' is-offline' : '')
              + (showFlag ? ' has-flag' : '');
    // A still and a slug have no source window to report — their only number
    // is the hold, and printing "0.00→3.00" of a clock they do not have reads
    // as a trim somebody made.
    // THE BLOCK SAYS WHERE THE SHOT IS AND HOW LONG IT PLAYS: film start and
    // played length, the two numbers a cutter reads at a glance. The source
    // in/out ("12.40→16.40") read as jargon on the block; it moves to the
    // tooltip below, with the speed and framing spelled out.
    const meta = sbeFmtTime(c.film_start).replace(/(\.\d)\d$/, '$1')
      + ' · ' + sbeLen(c).toFixed(1) + 's'
      + (Math.abs(sp - 1) >= 1e-6 ? ' · ' + sp + '×' : '');
    const detail = (kind === 'video')
      ? (T('editor.starts_at_2', 'Starts at ') + sbeFmtTime(c.film_start) + T('editor.in_the_film_plays', ' in the film, plays ')
         + sbeLen(c).toFixed(2) + T('editor.s_uses', 's.\nUses ') + sbeNum(c.start).toFixed(2) + 's to '
         + sbeNum(c.end).toFixed(2) + T('editor.s_of_the_source_clip', 's of the source clip')
         + (Math.abs(sp - 1) >= 1e-6 ? ', at ' + sp + T('editor.speed', '× speed') : '') + '.'
         + (!sbeFramingIsNeutral(c) ? T('editor.zoomed_in', '\nZoomed in ') + sbeFraming(c).zoom.toFixed(1) + '×.' : ''))
      : (T('editor.starts_at_2', 'Starts at ') + sbeFmtTime(c.film_start) + T('editor.in_the_film_holds', ' in the film, holds ')
         + sbeLen(c).toFixed(2) + 's.'
         + (!sbeFramingIsNeutral(c) ? T('editor.zoomed_in', '\nZoomed in ') + sbeFraming(c).zoom.toFixed(1) + '×.' : ''));
    const label = (kind === 'slug')
      ? 'black'
      : (c.title || String(c.path || '').split('/').pop() || 'clip');
    // The still paints its own picture behind its name. One <img> per still on
    // the track, which is the same budget the pool already spends per row and
    // nothing like the media-element cap a <video> would eat.
    // FILM-39: A VIDEO CLIP NOW CARRIES ONE TOO — a cached first-frame JPEG
    // from its proxy (never the original: a clip with no proxy is exactly the
    // one flagged SLOW for the same reason, no fast seek, and asking ffmpeg to
    // open the source for a poster would be the slow decode Prepare exists to
    // avoid). Offline media gets no poster request at all — the file it would
    // ask for is already known not to answer, so this is not one more 404 on
    // top of the ones Relink already explains.
    const thumb = (kind === 'still' && c.path)
      ? '<img class="sbe-cl-thumb" alt="" src="/image?w=240&path=' +
        encodeURIComponent(c.path) + '">'
      : (kind === 'video' && c.proxy && !offline)
      ? '<img class="sbe-cl-thumb" alt="" loading="lazy" src="/storyboard/edit/poster?id='
        + encodeURIComponent(SBE.id) + '&name='
        + encodeURIComponent(String(c.proxy).split('/').pop()) + '&w=240">'
      // No proxy yet (Prepare not run): the same /poster frame the media
      // pool shows for this file, so every clip on the track has a picture.
      // /poster refuses paths outside OUTPUT/UPLOADS; onerror hides it.
      : (kind === 'video' && c.path && !offline)
      ? '<img class="sbe-cl-thumb" alt="" loading="lazy" onerror="this.remove()" src="/poster?path='
        + encodeURIComponent(c.path) + '">'
      : '';
    html += '<div class="' + cls + '" data-id="' + escapeHtml(c.id) + '" '
          + 'data-kind="' + escapeHtml(kind) + '" '
          + 'data-source="' + escapeHtml(c.source || 'auto') + '" '
          + 'title="' + escapeHtml(label + '\n' + detail
              + (offline ? T('editor.media_offline', '\nMedia offline — ') + (c.path || '') +
                           T('editor.relink_to_point_at_the', '. Relink to point at the file that has it now.') : '')
              + (bad ? '\n' + bad[0].message : '')) + '" '
          + 'style="left:' + sbePx(c.film_start).toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">'
          + thumb
          + '<div class="sbe-cl-name">' + escapeHtml(sbeClipShortName(label, w)) + '</div>'
          + (w > 96 ? '<div class="sbe-cl-meta">' + escapeHtml(meta) + '</div>' : '')
          // FILM-39: "SLOW" was jargon with no tooltip and no action — it
          // means "no proxy yet, so scrubbing decodes from the source GOP".
          // A nested title on the flag itself (the innermost one a browser
          // shows on hover) explains it in the same words Prepare uses,
          // without touching the clip's own drag/select handling.
          // 4.17: the flag is also the fix — a click runs Prepare
          // (sbeOnTrackDown routes it before any drag/select handling).
          + (!showFlag ? ''
              : flag === 'slow'
              ? '<div class="sbe-cl-flag sbe-slow-flag" role="button" title="Slow to scrub until Prepare builds a proxy — click to run Prepare.">⧖</div>'
              : (flag ? '<div class="sbe-cl-flag">' + escapeHtml(flag) + '</div>' : ''))
          + sbeSyncBadge(c)
          + (w > 60 ? sbeSongSyncBadge(c) : '')
          + sbeFadeMarks(c)
          + '<div class="sbe-grip l"></div><div class="sbe-grip r"></div>'
          // THE TWO CORNER HANDLES, IN A BAND INSET FROM BOTH GRIPS. The
          // wrapper is what keeps the fade gesture and the trim gesture off
          // each other's pixels (see `.sbe-fade-band`) — they were stacked in
          // the same corner and the trim won almost every aim.
          + (c.locked ? ''
             : '<div class="sbe-fade-band">'
               + '<div class="sbe-fade-h in" data-fade="in"></div>'
               + '<div class="sbe-fade-h out" data-fade="out"></div>'
               + '</div>')
          + '</div>';
  }
  track.innerHTML = html;
  // THE CUTS, each one a handle. A transition is not a lane and not a block:
  // it is a property of the boundary between two clips, so that is where it
  // is found — a small mark on every cut, a band the length of the
  // transition once one exists, and the inspector to set it. Drawn AFTER the
  // blocks so it sits on top of both grips.
  const order = SBE.clips.slice().sort((a, b) => sbeNum(a.film_start) - sbeNum(b.film_start));
  const resolved = sbeTxResolve(order, SBE.transitions || [], sbeFps());
  for (let k = 0; k + 1 < order.length; k++) {
    const a = order[k], b = order[k + 1];
    const at = sbeNum(a.film_end);
    if (sbeNum(b.film_start) - at > 0.5 / sbeFps()) continue;   // a hole, not a cut
    const r = resolved.find(x => x.after_clip === a.id) || null;
    const sel = SBE.txSel === a.id;
    const bad = r && r.problem;
    const x = sbePx(at);
    if (r && !bad) {
      const w = Math.max(6, sbePx(r.duration));
      html = '<div class="sbe-cut is-tx is-' + r.kind + (sel ? ' is-sel' : '') + '" data-after="'
           + escapeHtml(a.id) + '" title="' + escapeHtml(SBE_TX_LABELS[r.kind] + ' · '
           + r.duration.toFixed(2) + T('editor.s_centred_on_the_cut', 's, centred on the cut. Click to change it.'))
           + '" style="left:' + (x - w / 2).toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">'
           + (w > 44 ? '<span>' + escapeHtml((r.kind === 'dissolve' ? '\u2715 ' : '\u25d1 ')
              + r.duration.toFixed(2) + 's') + '</span>' : '') + '</div>';
    } else {
      html = '<div class="sbe-cut' + (sel ? ' is-sel' : '') + (bad ? ' is-bad' : '')
           + '" data-after="' + escapeHtml(a.id) + '" title="'
           + escapeHtml(bad ? r.problem.message : T('editor.cut_click_to_put_a', 'Cut. Click to put a transition here.'))
           + '" style="left:' + (x - 6).toFixed(1) + 'px"></div>';
    }
    track.insertAdjacentHTML('beforeend', html);
  }
  track.style.width = sbeEl('sbeInner').style.width;
  if (SBE.dropAt !== null && SBE.dropAt !== undefined) {
    const line = document.createElement('div');
    line.className = 'sbe-drop-line';
    line.style.left = sbePx(SBE.dropAt).toFixed(1) + 'px';
    track.appendChild(line);
  }
}

// The ramps, drawn to scale on the block: a fade you can see the length of
// without selecting the clip.
function sbeFadeMarks(c) {
  const e = sbeFx(c);
  let out = '';
  if (e.fade_in > 1e-9) {
    out += '<div class="sbe-cl-fade in" style="left:0;width:'
        + sbePx(e.fade_in).toFixed(1) + 'px"></div>';
  }
  if (e.fade_out > 1e-9) {
    out += '<div class="sbe-cl-fade out" style="right:0;width:'
        + sbePx(e.fade_out).toFixed(1) + 'px"></div>';
  }
  return out;
}

// THE SYNC FLAG, and it goes on BOTH halves — the picture block and the sound
// strip — because the pair is what has drifted and either one is where the eye
// happens to be. It is a button: clicking it is the rematch.
function sbeSyncBadge(c) {
  if (sbeKind(c) !== 'video') return '';
  const w = sbeClipAudio(c);
  // A COUPLED pair is never flagged: its offset is the relationship the user
  // froze and the two travel together, so it cannot come apart. Flagging it
  // would put a permanent warning on every J-cut in the film.
  if (!w.split || w.coupled || sbeAudioInSync(c)) return '';
  const d = sbeAudioDrift(c);
  return '<div class="sbe-sync" data-sync="' + escapeHtml(c.id) + '" '
       + 'title="' + escapeHtml(T('editor.the_sound_is', 'The sound is ') + sbeDriftLabel(d) + T('editor.out_of_sync', ' out of sync ')
           + T('editor.with_its_own_picture', 'with its own picture (') + (d > 0 ? 'late' : 'early') + '). '
           + T('editor.click_to_put_it_back', 'Click to put it back under the frame it came from.')) + '">'
       + escapeHtml(sbeDriftLabel(d)) + '</div>';
}

// FILM-05: "SYNC TO SONG". A singing shot is conditioned on one fixed
// stretch of the track (`audio_start_time`); the position it BELONGS at is
// that second plus however much its own head has been trimmed
// (`audio_start_time + start`), and the app never compared that against
// where the shot actually sits. Measured on the owner's cut: 16 of 19 a2v
// clips sat 4 to 9 frames off — his own hand corrections, recorded nowhere.
function sbeSongSyncOffset(c, shot) {
  if (!c || sbeKind(c) !== 'video' || !shot) return null;
  if (String(shot.mode || '').toLowerCase() !== 'a2v') return null;
  const ast = shot.audio_start_time;
  if (ast === null || ast === undefined) return null;
  const expected = sbeNum(ast) + sbeNum(c.start, 0);
  return sbeRound(sbeNum(c.film_start) - expected);
}

// FILM-05 item 4: AUTO-LOCK AGAINST MOVES THAT BREAK SONG SYNC. A trim or a
// roll leaves the offset above untouched — the film side and the source
// side of the mapping move together, by construction (a head trim moves the
// slot WITH the in-point; see sbeTrim) — but a plain MOVE, a multi-select
// MOVE or a REORDER slides only the slot: `film_start` changes, `start`
// does not, and the offset breaks silently with no gesture to catch it.
// This is the exact silent failure FILM-05 exists to surface, so a clip
// conditioned on the song refuses those three gestures outright. Slip stays
// open — it is the sanctioned way to correct the offset (`sbeSnapToSong`,
// FILM-03's own gesture) — and so does trim/roll, neither of which can move
// the offset. Editor-side only: the board's own lock is FILM-21's, a
// different surface entirely.
function sbeSongLocked(c) {
  if (!c) return false;
  const shot = sbeShotForClip(c);
  if (!shot || String(shot.mode || '').toLowerCase() !== 'a2v') return false;
  const ast = shot.audio_start_time;
  return ast !== null && ast !== undefined;
}

// The readout: "♪ +0.19 s vs song". Absent when the offset is under half a
// frame — a clip dead on its mark has nothing to say, the same rule
// `sbeSyncBadge` follows for the J/L-cut flag.
function sbeSongSyncBadge(c) {
  if (sbeKind(c) !== 'video') return '';
  const shot = sbeShotForClip(c);
  const off = sbeSongSyncOffset(c, shot);
  if (off === null || Math.abs(off) < 0.5 / sbeFps()) return '';
  const s = (off > 0 ? '+' : '') + off.toFixed(2) + ' s';
  return '<div class="sbe-songsync" data-songsync="' + escapeHtml(c.id) + '" '
       + 'title="' + escapeHtml(T('editor.this_shot_sits', 'This shot sits ') + s + T('editor.vs_the_song_it_was', ' vs the song it was conditioned on ')
           + '(' + (off > 0 ? 'late' : 'early') + T('editor.click_to_snap_it_back', '). Click to snap it back — a slip, the slot stays put.'))
       + '">♪ ' + escapeHtml(s) + '</div>';
}

// ONE CLICK, AND IT USES SLIP: the slot (film_start/film_end) does not
// move — only which seconds of the take play in it, exactly the FILM-03
// gesture, applied by the number FILM-05 measures instead of by hand.
function sbeSnapToSong(id) {
  const c = sbeById(SBE.clips, id);
  if (!c) return;
  const shot = sbeShotForClip(c);
  const off = sbeSongSyncOffset(c, shot);
  if (off === null || Math.abs(off) < 1e-6) return;
  // offset = film_start - (audio_start_time + start), so zeroing it means
  // start_new = film_start - audio_start_time = start + offset: the delta
  // IS the offset, not its negation — a slot that sits LATE (offset > 0)
  // needs LATER source content too, so `start` moves forward by the same
  // amount the slot is ahead by.
  const ok = sbeMutate(cs => sbeSlip(cs, id, off));
  if (ok) {
    const df = Math.round(off * sbeFps());
    phosToast(T('editor.snapped_to_the_song', 'Snapped to the song — ') + (df >= 0 ? '+' : '') + df + ' f.',
              { kind: 'success', duration: 4000 });
  } else {
    phosToast(T('editor.could_not_snap_it_the', 'Could not snap it — the take does not have that much head or tail left.'), {});
  }
}

// THE SOUND, UNDER THE PICTURE THAT MADE IT. One strip per video clip,
// directly beneath its block: linked ones are dim and inert, unlinked ones
// carry the same grips a clip does.
function sbePaintAudioLane() {
  const lane = sbeEl('sbeAudioLane');
  if (!lane) return;
  const aSelMap = sbeSelMap();
  let html = '';
  for (const c of SBE.clips) {
    if (sbeKind(c) !== 'video') continue;
    const w = sbeClipAudio(c);
    const x = sbePx(w.film_start);
    const px = sbePx(w.len);
    // A CLIP WITH NO SOUND AT ALL SAYS SO. `has_audio` rides on the pool row
    // and the clip (the probe already reads streams for `duration`), and it
    // is absent on documents written before it existed — so only an explicit
    // false is silence, and everything else draws as it always did. The rule
    // that paints this state has shipped since the lane did; the flag that
    // reaches it was hard-coded to false, so the lane claimed sound it did
    // not have.
    const mute = c.has_audio === false;
    const off = sbeClipMuted(c);
    const lane = sbeSoundLane(c);
    const cls = 'sbe-aclip ' + (w.linked ? 'is-linked' : 'is-split')
              + (lane === 2 ? ' is-b' : '')
              + (w.coupled ? ' is-coupled' : '')
              + (mute ? ' is-mute' : '')
              + (off ? ' is-silenced' : '')
              + (aSelMap[String(c.id)] ? ' is-sel' : '');
    // ONE WORD, EIGHT TIMES, IN A 26PX STRIP. The label is only news when the
    // sound has been pulled off its picture — the lane's own fill says the
    // rest, and a column of identical labels says nothing at all. A COUPLED
    // strip is news of a different kind: it is offset ON PURPOSE and moving
    // with its picture, so the label is the offset itself.
    // MUTED SAYS MUTED, over everything else the strip might have said. The
    // strip STAYS — it is still where the sound would be, and the decision has
    // to be visible and reversible in the place it was made.
    const label = mute ? T('editor.no_sound', 'no sound')
                : (off ? (T('editor.muted', 'MUTED · ') + w.len.toFixed(2) + 's')
                : (w.coupled ? (T('editor.j_cut', 'J-cut · ') + sbeDriftLabel(sbeAudioDrift(c)))
                : (w.linked ? '' : (T('editor.sound', 'sound · ') + w.len.toFixed(2) + 's'))));
    html += '<div class="' + cls + '" data-id="' + escapeHtml(c.id) + '" '
          + 'title="' + escapeHtml(off
              ? T('editor.muted_this_clip_s_own', 'Muted — this clip\'s own sound is switched off in the preview, the render and the export. Unmute sound, on the bar above the tracks.')
              : w.coupled
              ? T('editor.linked_at', 'Linked at ') + sbeDriftLabel(sbeAudioDrift(c)) + T('editor.the_sound_keeps_this_offset', ' — the sound keeps this offset and travels with the picture. Unlink it to slide it on its own.')
              : (w.linked
              ? T('editor.this_clip_s_sound_moves', 'This clip\'s sound moves with its picture. Unlink sound, on the bar above the tracks, to slide it under the neighbour (a J-cut or an L-cut). Drag it up or down to put it on the other sound lane.')
              : T('editor.unlinked_drag_to_slide_the', 'Unlinked — drag to slide the sound, pull either end to trim it, drag it up or down to the other sound lane. The picture does not move.'))
              + T('editor.sound_lane', ' Sound lane ') + sbeLaneName(lane) + '.') + '" '
          + 'style="left:' + x.toFixed(1) + 'px;width:' + Math.max(2, px).toFixed(1) + 'px">'
          + (mute ? '' : sbeStripWave(c, w, px))
          + (px > 70 ? '<span class="sbe-aclip-t">' + escapeHtml(label) + '</span>' : '')
          + (px > 46 ? sbeSyncBadge(c) : '')
          + sbeAudioFadeMarks(c, w)
          + (w.linked ? '' : '<div class="sbe-grip l"></div><div class="sbe-grip r"></div>')
          // The same band the picture block uses, on a strip that can be
          // shorter still — 37px at the lane's floor, which is why the handle
          // is sized against that floor and not against the lane.
          + (w.linked || c.locked ? ''
             : '<div class="sbe-fade-band">'
               + '<div class="sbe-fade-h in" data-afade="in"></div>'
               + '<div class="sbe-fade-h out" data-afade="out"></div>'
               + '</div>')
          + '</div>';
  }
  lane.innerHTML = html;
  lane.style.width = sbeEl('sbeInner').style.width;
}

// ---------------------------------------------------------------------------
// THE AUDIO TRACKS ON SCREEN — lanes, heads, gestures
// ---------------------------------------------------------------------------
// How much taller the timeline is for its audio tracks: one strip lane per
// track (the same height A1's lane is given) plus the add row.
function sbeTracksExtraH(L) {
  const lanes = L || sbeLaneHeights(SBE.tlNow || SBE.tlH);
  return (SBE.tracks || []).length * lanes.alane + SBE_TADD_H;
}

// EVERYTHING the lane table does not itemise: the audio tracks, and clip sound
// lane B — A1 is drawn as TWO strip lanes in one box (`#sbeAudioLane` is twice
// `--sbe-alane-h` tall), and the second one is paid for here, the way a track
// is, so the lanes the user sized keep their height.
function sbeExtraLanesH(L) {
  const lanes = L || sbeLaneHeights(SBE.tlNow || SBE.tlH);
  return sbeTracksExtraH(lanes) + lanes.alane;
}

// A LANE PER TRACK, directly under the music, and each strip drawn by the
// SAME painter A1's strips use — waveform, level line, points, fade ramps,
// grips and the corner band — handed the strip's render curve.
function sbePaintTracks() {
  const box = sbeEl('sbeTracks');
  if (!box) return;
  const tracks = SBE.tracks || [];
  const sel = {};
  for (const id of sbeTsSelIds()) sel[id] = true;
  const drop = SBE.tsDrop || null;
  let html = '';
  tracks.forEach((t) => {
    const tid = escapeHtml(String(t.id));
    const tmuted = t.muted === true;
    let body = '';
    for (const s of (t.strips || [])) {
      const w = sbeTsWindow(s);
      const px = sbePx(w.len);
      const item = { id: '@ts:' + s.id, path: s.path, afx: s.afx,
                     locked: s.locked === true, _ts: true };
      const off = tmuted || s.muted === true;
      const name = s.title || String(s.path || '').split('/').pop() || 'sound';
      const cls = 'sbe-aclip is-split sbe-tstrip' + (sel[String(s.id)] ? ' is-sel' : '')
                + (off ? ' is-silenced' : '') + (s.locked === true ? ' is-locked' : '');
      body += '<div class="' + cls + '" data-strip="' + escapeHtml(String(s.id)) + '" '
        + 'data-track="' + tid + '" title="' + escapeHtml(name + '\n'
            + (off ? T('editor.muted_silent_in_the_preview', 'Muted — silent in the preview, the render and the export.\n') : '')
            + (s.locked === true ? T('editor.locked_unlock_on_the_bar', 'Locked — Unlock on the bar above the tracks.')
               : T('editor.drag_to_move_it_onto', 'Drag to move it, onto another track too · pull either end to trim · ')
                 + T('editor.the_corners_fade_it_click', 'the corners fade it · click the yellow line for a level point.'))) + '" '
        + 'style="left:' + sbePx(w.film_start).toFixed(1) + 'px;width:'
        + Math.max(2, px).toFixed(1) + 'px">'
        + sbeStripWave(item, w, px, sbeTsGainPoints(t, s))
        + (px > 70 ? '<span class="sbe-aclip-t">' + escapeHtml((off ? T('editor.muted', 'MUTED · ') : '')
                     + sbeNiceName(name)) + '</span>' : '')
        + sbeAudioFadeMarks(item, w)
        + (s.locked === true ? ''
           : '<div class="sbe-grip l"></div><div class="sbe-grip r"></div>'
             + '<div class="sbe-fade-band">'
             + '<div class="sbe-fade-h in" data-afade="in"></div>'
             + '<div class="sbe-fade-h out" data-afade="out"></div></div>')
        + '</div>';
    }
    if (drop && String(drop.tid) === String(t.id)) {
      body += '<div class="sbe-drop-line" style="left:' + sbePx(drop.at).toFixed(1) + 'px"></div>';
    }
    html += '<div class="sbe-alane sbe-tlane' + (tmuted ? ' is-muted' : '') + '" '
          + 'data-track="' + tid + '">' + body + '</div>';
  });
  html += '<div class="sbe-tadd' + ((drop && drop.tid === 'new') ? ' is-drop' : '') + '" '
        + 'data-track="new"><span class="sbe-tadd-t">'
        + escapeHtml(tracks.length
            ? T('editor.drop_a_sound_here_for', 'Drop a sound here for a track of its own')
            : T('editor.audio_tracks_drop_a_sound', 'Audio tracks. Drop a sound from the media pool here, or press + Add audio track'))
        + '</span></div>';
  box.innerHTML = html;
  const inner = sbeEl('sbeInner');
  if (inner) box.style.width = inner.style.width;
  sbePaintTrackHeads();
}

// The heads: name, mute, level, remove. Rewritten only when what they show
// changed, and never while a level slider is being dragged — replacing the
// element under the pointer is how a slider drag dies halfway.
function sbePaintTrackHeads() {
  const heads = sbeEl('sbeTrackHeads');
  if (!heads) return;
  const tracks = SBE.tracks || [];
  const sig = JSON.stringify(tracks.map(t => [t.id, t.name || '', t.muted === true,
                                              sbeTrackGain(t)]));
  if (SBE.tgSliding || heads.dataset.sig === sig) return;
  heads.dataset.sig = sig;
  heads.innerHTML = tracks.map((t, ti) => {
    const tid = escapeHtml(String(t.id));
    const q = '\'' + tid + '\'';
    const label = sbeTrackLabel(ti);
    const pct = Math.round(sbeTrackGain(t) * 100);
    const muted = t.muted === true;
    return '<div class="sbe-gh sbe-gh-trk' + (muted ? ' is-muted' : '') + '" data-track="' + tid + '">'
      + '<span class="sbe-gh-tag"><i>' + label + '</i>'
      + '<input type="text" class="sbe-trk-name" maxlength="60" spellcheck="false" value="'
      + escapeHtml(t.name || 'Sound') + '" aria-label="Name of audio track ' + label + '" '
      + 'title="Rename this track" onchange="sbeTrackRename(' + q + ', this.value)">'
      + '<button type="button" class="sbe-gh-more sbe-trk-x" onclick="sbeTrackRemove(' + q + ')" '
      + 'title="Remove this track and every sound on it. Undo brings it back.">×</button></span>'
      + '<span class="sbe-trk-row">'
      + '<button type="button" class="sbe-trk-mute' + (muted ? ' is-on' : '') + '" '
      + 'aria-pressed="' + muted + '" onclick="sbeTrackMute(' + q + ')" title="'
      + (muted ? T('editor.unmute_this_track', 'Unmute this track')
               : T('editor.mute_this_track_silent_in', 'Mute this track — silent in the preview, the render and the export')) + '">M</button>'
      + '<input type="range" min="0" max="100" step="1" value="' + pct + '" '
      + 'aria-label="Level of audio track ' + label + '" '
      + 'title="How loud everything on this track plays. 100% is the files\' own level; the render applies exactly this." '
      + 'oninput="sbeTrackGainSlide(' + q + ', this.value)" onchange="sbeTrackGainCommit(' + q + ', this.value)">'
      + '<b>' + pct + '%</b></span></div>';
  }).join('');
}

// One undo step for a gesture whose live updates wrote SBE.tracks directly.
function sbeTsCommit(before) {
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

function sbeTrackAdd() {
  if (!SBE.open) return;
  if (sbeTsMutate(ts => sbeTsNewTrack(ts))) {
    phosToast(sbeTrackLabel(SBE.tracks.length - 1) + T('editor.added_drag_a_sound_from', ' added — drag a sound from the media ')
              + T('editor.pool_onto_it_or_use', 'pool onto it, or use Add sound file…. Sounds on different tracks play ')
              + 'together.', { duration: 6000 });
  }
}

function sbeTrackRemove(tid) {
  const t = sbeTsTrackById(SBE.tracks, tid);
  if (!t) return;
  const n = (t.strips || []).length;
  if (sbeTsMutate(ts => sbeTsRemoveTrack(ts, tid))) {
    phosToast(T('editor.track_removed', 'Track removed') + (n ? T('editor.with_its', ' with its ') + n + ' sound' + (n === 1 ? '' : 's') : '')
              + T('editor.undo_brings_it_back', ' — Undo brings it back.'), { duration: 6000 });
  }
}

function sbeTrackMute(tid) {
  const t = sbeTsTrackById(SBE.tracks, tid);
  if (!t) return;
  sbeTsMutate(ts => sbeTsSetTrack(ts, tid, { muted: t.muted !== true }));
}

function sbeTrackRename(tid, v) {
  const t = sbeTsTrackById(SBE.tracks, tid);
  if (!t || String(v || '').trim() === String(t.name || 'Sound')) return;
  sbeTsMutate(ts => sbeTsSetTrack(ts, tid, { name: v }));
}

function sbeTrackGainSlide(tid, v) {
  const r = sbeTsSetTrack(SBE.tracks, tid, { gain: sbeNum(v) / 100 });
  if (!r.ok) return;
  if (!SBE.tgBefore) SBE.tgBefore = sbeSnapshot();
  SBE.tgSliding = true;
  SBE.tracks = r.tracks;
  const head = document.querySelector('.sbe-gh-trk[data-track="' + String(tid).replace(/"/g, '') + '"] b');
  if (head) head.textContent = Math.round(sbeNum(v)) + '%';
  sbePaintTracks();
  sbeStripSync();
}

function sbeTrackGainCommit(tid, v) {
  sbeTrackGainSlide(tid, v);
  SBE.tgSliding = false;
  const before = SBE.tgBefore;
  SBE.tgBefore = null;
  if (!before || JSON.stringify(JSON.parse(before).tracks || []) === JSON.stringify(SBE.tracks)) {
    sbePaint();
    return;
  }
  sbeTsCommit(before);
}

// The selected strip's own level, from the inspector. Live on input, one undo
// step on change — the rule every slider here follows.
function sbeTsGainSlide(v) {
  const sid = String(SBE.sel || '').slice(4);
  const r = sbeTsSetStrip(SBE.tracks, sid, { gain: sbeNum(v) / 100 });
  if (!r.ok) return;
  if (!SBE.tsGainBefore) SBE.tsGainBefore = sbeSnapshot();
  SBE.tracks = r.tracks;
  const el = sbeEl('sbeTsGainVal');
  if (el) el.textContent = Math.round(sbeNum(v)) + '%';
  sbePaintTracks();
  sbeStripSync();
}

function sbeTsGainCommit(v) {
  sbeTsGainSlide(v);
  const before = SBE.tsGainBefore;
  SBE.tsGainBefore = null;
  if (!before || JSON.stringify(JSON.parse(before).tracks || []) === JSON.stringify(SBE.tracks)) {
    sbePaint();
    return;
  }
  sbeTsCommit(before);
}

function sbeTsFadeCommit(edge, v) {
  const sid = String(SBE.sel || '').slice(4);
  if (!sid) return;
  sbeTsMutate(tracks => sbeTsSetFade(tracks, sid, edge, v));
}

// THE INSPECTOR FOR A TRACK SOUND: what it is, where it plays, and its shape —
// level, fades and the level points. True when it painted the box.
function sbePaintTsInspector(box) {
  if (String(SBE.sel || '').indexOf('@ts:') !== 0) return false;
  const f = sbeTsFind(SBE.tracks, String(SBE.sel).slice(4));
  if (!f) return false;
  const s = f.strip;
  const w = sbeTsWindow(s);
  const ae = sbeAfx(s, w.len);
  const g = Math.round(sbeTsGain(s) * 100);
  const name = s.title || String(s.path || '').split('/').pop() || 'sound';
  const n = sbeTsSelIds().length;
  const arow = (edge, val) =>
    '<span class="sbe-fade-row"><label for="sbeTsFade' + edge + '">Fade ' + edge + '</label>'
    + '<input type="number" class="sb-input sbe-fade-num" id="sbeTsFade' + edge + '" min="0" '
    + 'max="' + w.len.toFixed(2) + '" step="0.05" value="' + val.toFixed(2) + '" '
    + 'onchange="sbeTsFadeCommit(\'' + edge + '\', this.value)" '
    + 'title="Seconds. Drag the corner of the strip for the same thing by eye.">'
    + '<span class="sbe-adj-val">s</span></span>';
  box.innerHTML =
    '<b>' + escapeHtml(sbeNiceName(name)) + '</b>'
    + (n > 1 ? '<span class="sbe-sect-lead">' + n + T('editor.sounds_selected_these_are_this', ' sounds selected · these are THIS ')
               + T('editor.one_s_properties_the_bar', 'one\'s properties. The bar above the tracks acts on all ') + n + '.</span>' : '')
    + '<span>' + escapeHtml(sbeTrackLabel(f.ti) + ' · ' + (f.track.name || 'Sound')
                            + (f.track.muted === true ? ' (muted)' : '')) + '</span>'
    + '<span>source ' + w.start.toFixed(2) + '–' + w.end.toFixed(2) + 's'
    + (sbeNum(s.duration, 0) > 0 ? ' of ' + sbeNum(s.duration).toFixed(2) + 's' : '') + '</span>'
    + '<span>film ' + w.film_start.toFixed(2) + '–' + w.film_end.toFixed(2) + 's</span>'
    + '<span class="sbe-why">' + escapeHtml(T('editor.a_sound_on_an_audio', 'A sound on an audio track plays over everything ')
        + T('editor.above_it_mixed_in_the', 'above it, mixed — in the preview, the render and the export.')
        + (s.locked === true ? T('editor.it_is_locked', ' It is locked.') : '')) + '</span>'
    + '<div class="sbe-sect"><div class="sbe-sect-h">Sound</div><div class="sbe-sect-b">'
    + '<span class="sbe-fade-row"><label for="sbeTsGain">Level</label>'
    + '<input type="range" id="sbeTsGain" min="0" max="100" step="1" value="' + g + '" '
    + 'oninput="sbeTsGainSlide(this.value)" onchange="sbeTsGainCommit(this.value)" '
    + 'title="How loud this sound plays. 100% is the file\'s own level; the track\'s level multiplies it.">'
    + '<span class="sbe-adj-val" id="sbeTsGainVal">' + g + '%</span></span>'
    + arow('in', ae.fade_in) + arow('out', ae.fade_out)
    + '<span class="sbe-fade-row sbe-levels"><label>Levels</label>'
    + '<button type="button" class="ghost-btn" onclick="sbeAddPointAtPlayhead()" '
    + 'title="Puts a level point where the playhead is. On the strip: click the yellow line to add one, drag it to set the level, right-click it to remove it.">'
    + 'Add point at playhead</button>'
    + '<span class="sbe-adj-val">' + ae.points.length + ' point'
    + (ae.points.length === 1 ? '' : 's') + '</span></span>'
    + '</div></div>';
  return true;
}

// ---- the gestures on a track lane ----------------------------------------
// The same precedence A1's lane uses, most specific first: a level point, a
// corner fade handle, the level line, the grips (trim), the body (move — and
// onto another lane). Listeners live on the #sbeTracks container, which
// outlives every repaint of the strips inside it.
function sbeTsStripAt(ev) {
  const blk = (ev.target && ev.target.closest) ? ev.target.closest('.sbe-tstrip') : null;
  if (!blk || ev.target.closest('.sbe-fade-h')) return null;
  const f = sbeTsFind(SBE.tracks, blk.dataset.strip);
  if (!f || f.strip.locked === true) return null;
  const r = blk.getBoundingClientRect();
  const w = sbeTsWindow(f.strip);
  return { f: f, sid: String(f.strip.id), rect: r, len: w.len,
           t: w.len * Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
           g: sbeStripGain(ev.clientY, r.top, r.height) };
}

// Which lane the pointer is over, by height: a track id, 'new' for the add
// row, or null. By rectangle rather than by target, because a captured
// pointer reports the container as its target wherever it is.
function sbeTsLaneAt(ev) {
  const box = sbeEl('sbeTracks');
  if (!box) return null;
  for (const el of Array.prototype.slice.call(box.children)) {
    const r = el.getBoundingClientRect();
    if (ev.clientY >= r.top && ev.clientY < r.bottom) return el.dataset.track || null;
  }
  return null;
}

// The envelope value that puts the line under the pointer: the line carries
// the strip and track faders, the point does not.
function sbeTsEnvGain(f, g) {
  const g0 = sbeTsGain(f.strip) * sbeTrackGain(f.track);
  return g0 > 1e-6 ? Math.min(1, Math.max(0, g / g0)) : 1;
}

function sbeTsLevelClick(ev) {
  const at = sbeTsStripAt(ev);
  if (!at) return false;
  const onLine = sbeStripY(sbeTsGainAt(at.f.track, at.f.strip, at.t), at.rect.height);
  const near = Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB;
  if (!near && !ev.target.closest('.sbe-lvl-hit')) return false;
  const before = sbeSnapshot();
  const r = sbeTsAddKeyframe(SBE.tracks, at.sid, at.t, sbeTsEnvGain(at.f, at.g));
  if (!r.ok) return false;
  SBE.tracks = r.tracks;
  sbeTsSelectOne(at.sid);
  SBE.kfGhost = null;
  const pts = sbeAfx(sbeTsFind(SBE.tracks, at.sid).strip, at.len).points;
  let idx = 0;
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(pts[i][0] - sbeRound(at.t)) < 1e-3) { idx = i; break; }
  }
  SBE.tsDrag = { mode: 'kf', sid: at.sid, index: idx, rect: at.rect, before: before, moved: true };
  try { sbeEl('sbeTracks').setPointerCapture(ev.pointerId); } catch (e) {}
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  return true;
}

function sbeOnTsDown(ev) {
  if (ev.button !== undefined && ev.button !== 0) return;
  if (sbeAudioSmall()) { sbeAudioOpenFrom(ev); return; }
  if (ev.target.closest && ev.target.closest('button, input')) return;
  sbeStop();
  const box = sbeEl('sbeTracks');
  const blk = ev.target.closest('.sbe-tstrip');
  if (!blk) {
    // EMPTY LANE: nothing selected, and the playhead goes there — the answer
    // every other lane on this timeline gives.
    const lane = ev.target.closest('.sbe-tlane, .sbe-tadd');
    SBE.sel = ''; SBE.selSet = []; SBE.tsSet = []; SBE.ovSel = ''; SBE.txSel = ''; SBE.selLane = '';
    if (lane) sbeSeek(sbeTimeFromEvent(ev, lane));
    sbePaint();
    return;
  }
  const sid = String(blk.dataset.strip);
  const f = sbeTsFind(SBE.tracks, sid);
  if (!f) return;
  const cap = () => { try { box.setPointerCapture(ev.pointerId); } catch (e) {} };
  const locked = f.strip.locked === true;
  const kf = ev.target.closest('.sbe-kf');
  if (kf && !locked) {
    sbeTsSelectOne(sid);
    if (ev.shiftKey) {
      sbeTsMutate(ts => sbeTsDeleteKeyframe(ts, sid, sbeNum(kf.dataset.kf)));
      ev.preventDefault();
      return;
    }
    SBE.tsDrag = { mode: 'kf', sid: sid, index: sbeNum(kf.dataset.kf),
                   rect: blk.getBoundingClientRect(), before: sbeSnapshot(), moved: false };
    cap(); ev.preventDefault(); sbePaint();
    return;
  }
  const fh = ev.target.closest('.sbe-fade-h');
  if (fh && !locked) {
    sbeTsSelectOne(sid);
    const e0 = sbeAfx(f.strip, sbeTsWindow(f.strip).len);
    SBE.tsDrag = { mode: 'afade', sid: sid, edge: fh.dataset.afade, x0: ev.clientX,
                   f0: (fh.dataset.afade === 'out') ? e0.fade_out : e0.fade_in,
                   before: sbeSnapshot(), moved: false };
    cap(); ev.preventDefault(); sbePaint();
    return;
  }
  // SHIFT AND ⌘ ADD OR DROP A STRIP from the selection, as on the picture.
  if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
    sbeTsSelectToggle(sid);
    ev.preventDefault();
    sbePaint();
    return;
  }
  if (!ev.target.closest('.sbe-grip') && sbeTsLevelClick(ev)) { ev.preventDefault(); return; }
  const already = sbeTsSelIds().indexOf(sid) >= 0;
  const many = already && sbeTsSelIds().length > 1;
  if (!already) sbeTsSelectOne(sid); else SBE.sel = '@ts:' + sid;
  if (locked) {
    sbePaint();
    phosToast(T('editor.that_sound_is_locked_to', 'That sound is locked to its place. Press Unlock on the bar above the tracks.'),
              { duration: 6000 });
    return;
  }
  const grip = ev.target.closest('.sbe-grip');
  const w = sbeTsWindow(f.strip);
  SBE.tsDrag = { mode: grip ? (grip.classList.contains('r') ? 'trimR' : 'trimL') : 'move',
                 sid: sid, tid: String(f.track.id), x0: ev.clientX,
                 fs0: w.film_start, fe0: w.film_end,
                 ids: (!grip && many) ? sbeTsSelIds() : null, collapse: many ? sid : '',
                 base: JSON.stringify(SBE.tracks), before: sbeSnapshot(),
                 moved: false, toNew: false };
  blk.classList.add('is-drag');
  cap(); ev.preventDefault(); sbePaint();
}

function sbeOnTsMove(ev) {
  const d = SBE.tsDrag;
  if (!d) { sbeTsGhost(ev); return; }
  if (d.mode === 'kf') {
    const f = sbeTsFind(SBE.tracks, d.sid);
    if (!f) return;
    const w = sbeTsWindow(f.strip);
    const r = d.rect;
    const t = w.len * Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
    const res = sbeTsMoveKeyframe(SBE.tracks, d.sid, d.index, t,
                                  sbeTsEnvGain(f, sbeStripGain(ev.clientY, r.top, r.height)));
    if (res.ok) SBE.tracks = res.tracks;
    d.moved = true;
    sbePaint();
    return;
  }
  const lane = (d.mode === 'move') ? sbeTsLaneAt(ev) : null;
  if (Math.abs(ev.clientX - d.x0) > 3 || (lane && lane !== d.tid)) d.moved = true;
  if (!d.moved) return;
  if (d.mode === 'afade') {
    const adt = (d.edge === 'out') ? -(ev.clientX - d.x0) / SBE.pps
                                   : (ev.clientX - d.x0) / SBE.pps;
    const r2 = sbeTsSetFade(SBE.tracks, d.sid, d.edge, Math.max(0, d.f0 + adt));
    if (r2.ok) SBE.tracks = r2.tracks;
    sbePaint();
    return;
  }
  // RE-DERIVED FROM WHERE THE GESTURE STARTED on every event, so a fast mouse
  // and a slow one land in the same place.
  const base = JSON.parse(d.base);
  const tol = SBE_SNAP_PX / SBE.pps;
  const snapOn = sbeSnapEnabled(ev);
  const anchor = (d.mode === 'trimR') ? d.fe0 : d.fs0;
  let want = Math.max(0, anchor + (ev.clientX - d.x0) / SBE.pps);
  // THE SNAPS: cuts, every other strip's ends, A1's strips, and the beat.
  const marks = sbeTsSnaps(base, SBE.clips, d.sid);
  if (snapOn && SBE.beats && typeof sbeBeatGrid === 'function') {
    for (const b of sbeBeatGrid(SBE.beats, want - tol, want + tol, (SBE.audio || {}).offset)) marks.push(b.t);
  }
  want = sbeSnapToList(want, marks, tol, snapOn);
  let r;
  if (d.mode === 'move') {
    if (d.ids && d.ids.length > 1) {
      r = sbeTsMoveGroup(base, d.ids, want - d.fs0);
    } else {
      d.toNew = (lane === 'new');
      r = sbeTsMove(base, d.sid, (lane && lane !== 'new') ? lane : d.tid, want);
    }
  } else {
    r = sbeTsTrim(base, d.sid, d.mode, want);
  }
  if (r && r.ok) SBE.tracks = r.tracks;
  sbePaint();
}

function sbeOnTsUp(ev) {
  const d = SBE.tsDrag;
  SBE.tsDrag = null;
  if (!d) return;
  if (!d.moved) {
    if (d.collapse) sbeTsSelectOne(d.collapse);
    sbePaint();
    return;
  }
  if (d.mode === 'move' && d.toNew && !(d.ids && d.ids.length > 1)) {
    // DROPPED ON THE ADD ROW: a track of its own, at the second it was held.
    const cur = sbeTsFind(SBE.tracks, d.sid);
    const nt = sbeTsNewTrack(JSON.parse(d.base));
    const r = sbeTsMove(nt.tracks, d.sid, nt.added.id, cur ? cur.strip.film_start : d.fs0);
    if (r.ok) SBE.tracks = r.tracks;
  }
  if (JSON.stringify(SBE.tracks || []) === JSON.stringify(JSON.parse(d.before).tracks || [])) {
    sbePaint();
    return;
  }
  sbeTsCommit(d.before);
}

// HOVER TEACHES, on a track strip as on A1's.
function sbeTsGhost(ev) {
  const at = sbeTsStripAt(ev);
  let want = null;
  if (at) {
    const onLine = sbeStripY(sbeTsGainAt(at.f.track, at.f.strip, at.t), at.rect.height);
    if (Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB) {
      want = { id: '@ts:' + at.sid, t: sbeRound(at.t), g: sbeRound(at.g) };
    }
  }
  const now = SBE.kfGhost;
  const same = (!want && !(now && String(now.id).indexOf('@ts:') === 0))
    || (want && now && want.id === now.id && Math.abs(want.t - now.t) < 1e-4
        && Math.abs(want.g - now.g) < 2e-3);
  if (same) return;
  SBE.kfGhost = want;
  sbePaintTracks();
}

function sbeOnTsDbl(ev) {
  if (sbeAudioSmall()) { sbeSoundModeSet(true); return; }
  const at = sbeTsStripAt(ev);
  if (!at || ev.target.closest('.sbe-kf')) return;
  // SILENT WHEN A POINT IS ALREADY THERE — the first press of this very
  // double-click is what put it there.
  const r = sbeTsAddKeyframe(SBE.tracks, at.sid, at.t, sbeTsEnvGain(at.f, at.g));
  if (!r.ok) return;
  sbeTsSelectOne(at.sid);
  sbeTsMutate(() => r);
  ev.preventDefault();
}

// RIGHT-CLICK: on a point it removes the point; on a strip it opens the menu.
function sbeOnTsMenu(ev) {
  const blk = (ev.target && ev.target.closest) ? ev.target.closest('.sbe-tstrip') : null;
  if (!blk) return;
  const kf = ev.target.closest('.sbe-kf');
  if (kf) {
    const f = sbeTsFind(SBE.tracks, blk.dataset.strip);
    if (!f || f.strip.locked === true) return;
    ev.preventDefault();
    sbeTsSelectOne(blk.dataset.strip);
    sbeTsMutate(ts => sbeTsDeleteKeyframe(ts, blk.dataset.strip, sbeNum(kf.dataset.kf)));
    return;
  }
  sbeCtxOpen(ev);
}

// ---- where a sound comes from --------------------------------------------
// One door for the pool's +, a drop on a lane and "Add sound file…": the
// server probes the file (and brings it into the film's audio/ folder when
// the preview could not play it where it is), the client places the strip.
async function sbeTsAddSoundPath(path, tid, at) {
  if (!SBE.open || !SBE.id) {
    phosToast('Open a __SEQ__ first — a sound belongs to a timeline.', {});
    return false;
  }
  // FILM-32: same as edPoolAdd — the import this awaits can outlast the
  // film that asked for it.
  const wantId = SBE.id;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('path', String(path || ''));
  let r;
  try {
    r = await (await fetch('/storyboard/edit/add-sound', { method: 'POST', body: fd })).json();
  } catch (e) { r = { ok: false, error: String(e) }; }
  if (SBE.id !== wantId) return false;
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'That sound could not be added.', { kind: 'danger' });
    return false;
  }
  const dur = sbeRound(sbeNum(r.duration_s, 0));
  const strip = { id: sbeNewId(), path: r.path, start: 0, end: dur, film_start: 0,
                  duration: dur, title: r.title || '' };
  const want = (at === undefined || at === null) ? SBE.playhead : sbeNum(at);
  const res = sbeTsMutate(ts => sbeTsPlace(ts, tid || '', strip, want));
  if (!res) return false;
  const idx = (SBE.tracks || []).findIndex(t => String(t.id) === String(res.track));
  sbeTsSelectOne(res.added.id);
  sbePaint();
  phosToast((r.imported ? T('editor.brought_into_this_film_s', 'Brought into this film\'s audio folder and put') : T('editor.put', 'Put'))
            + ' on ' + sbeTrackLabel(idx) + ' at ' + sbeFmtTime(res.added.film_start)
            + T('editor.drag_it_trim_either_end', ' — drag it, trim either end, fade its corners.'),
            { kind: 'success', duration: 6000 });
  if (ED.src === 'sound' && r.imported) edPoolRefresh(true);
  return true;
}

async function edPoolSound(i, tid, at) {
  if (ED.suppressClick && at === undefined) { ED.suppressClick = false; return; }
  const list = document.getElementById('edPoolList');
  const row = ((list || {})._rows || [])[i];
  if (!row) return;
  await sbeTsAddSoundPath(row.path, tid, at);
}

// "Add sound file…" — a path typed or pasted, the way A2's Change… takes one.
async function sbeAddSoundFile() {
  const inp = sbeEl('sbeSoundPath');
  const p = String((inp || {}).value || '').trim();
  if (!p) { phosToast(T('editor.paste_the_full_path_of', 'Paste the full path of a sound file first.'), {}); return; }
  if (await sbeTsAddSoundPath(p, '', SBE.playhead)) {
    sbePopCloseAll('');
    if (inp) inp.value = '';
  }
}

// ---------------------------------------------------------------------------
// ROOM TONE — a generated bed under the whole film
// ---------------------------------------------------------------------------
// "The cuts are very rough in terms of sound … if it was all over the timeline
// as an ambient sound, not something really subtle." The client half of
// `storyboard_editor.room_tone_*` and `room_tone.py`: a room-tone bed is an
// ordinary audio track tagged `room_tone: {variant, seed, level, ref_lufs}`
// with ONE locked strip from 0 to the film's end — so the preview, the render
// and the export already play it. `level` is the label (LUFS); the track's
// `gain` is the number the mix plays, `sbeRtGain(level, ref_lufs)`.
const SBE_RT_NAME = T('editor.room_tone', 'Room tone');
const SBE_RT_DEFAULT_LEVEL = -38;      // mirrors room_tone.DEFAULT_LEVEL
const SBE_RT_LEVEL_MIN = -60;          // mirrors LEVEL_MIN / LEVEL_MAX
const SBE_RT_LEVEL_MAX = -18;
const SBE_RT_REF = -18;                // mirrors REF_LUFS
const SBE_RT_STEP = 30;                // mirrors BED_STEP_S
const SBE_RT_MAX = 1800;               // mirrors BED_MAX_S

function sbeRtClampLevel(v) {
  const x = Number(v);
  if (v === null || v === undefined || v === '' || !(x === x) || !isFinite(x)) {
    return SBE_RT_DEFAULT_LEVEL;
  }
  return Math.round(Math.max(SBE_RT_LEVEL_MIN, Math.min(SBE_RT_LEVEL_MAX, x)) * 100) / 100;
}

// The fader for a level — the mirror of `room_tone.level_gain`. Never boosts.
function sbeRtGain(level, ref) {
  const r = (ref === null || ref === undefined || !isFinite(Number(ref)))
    ? SBE_RT_REF : Number(ref);
  const g = Math.pow(10, (sbeRtClampLevel(level) - r) / 20);
  return sbeRound(Math.max(0, Math.min(1, g)));
}

// The file length for a film — the mirror of `room_tone.bed_seconds`.
function sbeRtBedSeconds(filmLen) {
  const n = Math.max(0, sbeNum(filmLen)) + 0.5;
  return Math.min(SBE_RT_MAX, Math.max(SBE_RT_STEP, Math.ceil(n / SBE_RT_STEP) * SBE_RT_STEP));
}

// {track, ti} of the film's room-tone track — the first tagged one — or null.
function sbeRtFind(tracks) {
  const list = tracks || [];
  for (let ti = 0; ti < list.length; ti++) {
    const t = list[ti];
    if (t && t.room_tone && typeof t.room_tone === 'object') return { track: t, ti: ti };
  }
  return null;
}

function sbeRtLevelOf(track) {
  const rt = (track || {}).room_tone || {};
  return sbeRtClampLevel(rt.level);
}

// The level a room-tone track is ACTUALLY playing at: its own fader, read back
// through the same curve `sbeRtGain` writes. `room_tone.level` is only the
// number the bed was MADE with — the fader moves independently, and a rebuild
// that trusted the metadata reset the user's mix.
function sbeRtLevelOfTrack(track) {
  const tr = track || {};
  const rt = tr.room_tone || {};
  const stored = sbeRtClampLevel(rt.level);
  const g = sbeNum(tr.gain, 1);
  if (!isFinite(g) || g <= 0) return stored;
  const ref = isFinite(Number(rt.ref_lufs)) && rt.ref_lufs !== null
    ? Number(rt.ref_lufs) : SBE_RT_REF;
  // Unchanged fader (within rounding) → keep the stored level verbatim, so a
  // bed that was never touched rebuilds bit-identically.
  if (Math.abs(g - sbeRtGain(stored, ref)) < 5e-4) return stored;
  return sbeRtClampLevel(ref + 20 * Math.log10(g));
}

// A room-tone track from the server's facts — the mirror of
// `room_tone_new_track`: one locked strip, 0 → the film's end (bounded by the
// file), the fader set for `level`.
function sbeRtNewTrack(facts, filmLen, level, tid) {
  const f = facts || {};
  const dur = sbeRound(sbeNum(f.duration));
  const end = sbeRound(Math.max(SBE_TRACK_STRIP_MIN, Math.min(sbeNum(filmLen), dur)));
  const ref = isFinite(Number(f.ref_lufs)) && f.ref_lufs !== null ? Number(f.ref_lufs) : SBE_RT_REF;
  const lvl = sbeRtClampLevel(level);
  const label = String(f.label || '');
  const t = {
    id: tid || ('t' + sbeNewId().slice(1)),
    name: SBE_RT_NAME,
    room_tone: { variant: String(f.variant || 'film'), seed: Math.round(sbeNum(f.seed, 1)) || 1,
                 level: lvl, ref_lufs: Math.round(ref * 100) / 100 },
    strips: [{ id: sbeNewId(), path: String(f.path || ''), start: 0, end: end,
               film_start: 0, duration: dur,
               title: label ? SBE_RT_NAME + ' · ' + label : SBE_RT_NAME, locked: true }],
  };
  const g = sbeRtGain(lvl, ref);
  if (Math.abs(g - 1) > 1e-9) t.gain = g;
  return t;
}

// Put a room-tone track on the timeline: in the old one's lane (same id, same
// mute) when there is one, else as a new track under the others.
function sbeRtPlace(tracks, track) {
  const out = sbeTsCopy(tracks);
  const t = JSON.parse(JSON.stringify(track || {}));
  const cur = sbeRtFind(out);
  if (cur) {
    t.id = cur.track.id;
    if (cur.track.muted === true) t.muted = true;
    out[cur.ti] = t;
  } else {
    out.push(t);
  }
  return { tracks: out, ok: true, added: t, track: t.id };
}

function sbeRtRemove(tracks) {
  const cur = sbeRtFind(tracks);
  if (!cur) return { tracks: tracks, ok: false, why: T('editor.there_is_no_room_tone', 'there is no room tone on this timeline') };
  return { tracks: sbeTsCopy(tracks).filter((x, i) => i !== cur.ti), ok: true,
           removed: cur.track };
}

// A new level: the label and the fader move together.
function sbeRtSetLevel(tracks, level) {
  const out = sbeTsCopy(tracks);
  const cur = sbeRtFind(out);
  if (!cur) return { tracks: tracks, ok: false, why: T('editor.there_is_no_room_tone', 'there is no room tone on this timeline') };
  const lvl = sbeRtClampLevel(level);
  cur.track.room_tone.level = lvl;
  const g = sbeRtGain(lvl, cur.track.room_tone.ref_lufs);
  if (Math.abs(g - 1) > 1e-9) cur.track.gain = g; else delete cur.track.gain;
  return { tracks: out, ok: true };
}

// KEEP THE BED AS LONG AS THE FILM — the mirror of `room_tone_fit`. Only the
// untouched case (one strip starting at 0) is fitted; a bed somebody split or
// moved is an arrangement. `short` says the film outgrew the file.
function sbeRtFit(tracks, filmLen) {
  const cur = sbeRtFind(tracks);
  if (!cur) return { tracks: tracks, changed: false, short: false };
  const ss = cur.track.strips || [];
  if (ss.length !== 1 || Math.abs(sbeNum(ss[0].film_start)) > 1e-6) {
    return { tracks: tracks, changed: false, short: false };
  }
  const s = ss[0];
  const want = Math.max(0, sbeNum(filmLen));
  const st = sbeNum(s.start);
  const dur = sbeNum(s.duration) || (want + st);
  const end = sbeRound(st + Math.max(SBE_TRACK_STRIP_MIN, Math.min(want, dur - st)));
  const short = want > dur - st + 1e-3;
  if (Math.abs(sbeNum(s.end) - end) <= 1e-6) return { tracks: tracks, changed: false, short: short };
  const out = sbeTsCopy(tracks);
  out[cur.ti].strips[0].end = end;
  return { tracks: out, changed: true, short: short };
}

// The picture clips a "From this film" bed listens to, in SOURCE seconds.
function sbeRtClips(clips) {
  return (clips || []).filter(c => c && c.path && sbeKind(c) === 'video')
    .map(c => ({ path: c.path, start: sbeRound(c.start), end: sbeRound(c.end) }));
}

// ---- the card, and the requests behind it ---------------------------------
async function sbeRtRequest(variant, seed, filmLen) {
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('variant', variant);
  fd.set('seed', String(seed));
  fd.set('film_len', String(sbeRound(filmLen)));
  fd.set('clips', JSON.stringify(sbeRtClips(SBE.clips)));
  try {
    return await (await fetch('/storyboard/edit/room-tone', { method: 'POST', body: fd })).json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

async function edRtLoad() {
  if (ED.rtInfo) return ED.rtInfo;
  try {
    const r = await (await fetch('/storyboard/edit/room-tone')).json();
    if (r && r.ok) ED.rtInfo = r;
  } catch (e) { /* the card says it could not load */ }
  return ED.rtInfo || null;
}

// The card on the Sound tab. Painted from the timeline: what is on, at what
// level, and what the picker would change.
function edRtPaint() {
  const card = document.getElementById('edRoomTone');
  if (!card) return;
  card.hidden = (ED.src !== 'sound');
  if (card.hidden) return;
  const info = ED.rtInfo;
  const pick = document.getElementById('edRtVariant');
  const cur = (SBE.open ? sbeRtFind(SBE.tracks) : null);
  const rt = cur ? cur.track.room_tone : null;
  if (pick && info && pick.dataset.filled !== '1') {
    pick.innerHTML = info.variants.map(v =>
      '<option value="' + escapeHtml(v.id) + '" title="' + escapeHtml(v.blurb || '') + '">'
      + escapeHtml(v.label) + '</option>').join('');
    pick.dataset.filled = '1';
    pick.value = (rt && rt.variant) || info.default_variant || 'film';
  }
  if (pick && rt && !ED.rtPicked) pick.value = rt.variant;
  const level = cur ? sbeRtLevelOf(cur.track)
    : sbeRtClampLevel(ED.rtLevel === undefined ? SBE_RT_DEFAULT_LEVEL : ED.rtLevel);
  const slider = document.getElementById('edRtLevel');
  if (slider && !ED.rtSliding) slider.value = String(level);
  const out = document.getElementById('edRtLevelOut');
  if (out) out.textContent = sbeRtFmtLevel(level);
  const row = info ? (info.variants || []).find(v => pick && v.id === pick.value) : null;
  if (pick) pick.title = row ? row.label + ' — ' + row.blurb : T('editor.which_room_tone', 'Which room tone');
  const status = document.getElementById('edRtStatus');
  const busy = !!ED.rtBusy;
  if (status) {
    let msg;
    if (busy) msg = T('editor.making_the_room_tone', 'Making the room tone…');
    else if (!SBE.open) msg = 'Open a __SEQ__ to lay room tone under it.';
    else if (cur) {
      const muted = cur.track.muted === true;
      msg = sbeTrackLabel(cur.ti) + ' · ' + sbeRtVariantLabel(rt.variant) + T('editor.take', ' · take ')
        + (rt.seed || 1) + (muted ? T('editor.muted_2', ' · muted') : '')
        + ((cur.track.strips || []).length !== 1 ? T('editor.edited_by_hand', ' · edited by hand') : '');
    } else msg = T('editor.not_on_this_seq_yet_2', 'Not on this __SEQ__ yet.');
    status.textContent = msg;
    status.classList.toggle('is-on', !!cur && !busy);
  }
  const note = document.getElementById('edRtNote');
  if (note) {
    const fb = ED.rtFallback || '';
    note.textContent = fb;
    note.hidden = !fb;
  }
  const add = document.getElementById('edRtAdd');
  const take = document.getElementById('edRtTake');
  const del = document.getElementById('edRtRemoveBtn');
  const changed = !!(cur && pick && pick.value !== rt.variant);
  if (add) {
    add.textContent = cur ? (changed ? T('editor.use_this_sound', 'Use this sound') : T('editor.rebuild', 'Rebuild')) : T('editor.add_room_tone', 'Add room tone');
    add.disabled = busy || !SBE.open;
    add.title = cur
      ? (changed ? T('editor.swap_the_room_tone_for', 'Swap the room tone for ') + (row ? row.label : T('editor.this_sound', 'this sound')) + T('editor.same_level', ', same level')
                 : T('editor.make_the_bed_again_from', 'Make the bed again from the timeline as it is now (after a re-cut)'))
      : T('editor.lay_this_sound_under_the_2', 'Lay this sound under the whole __SEQ__ on its own audio track — cuts stop dropping to silence');
    add.classList.toggle('primary', !cur || changed);
  }
  if (take) { take.hidden = !cur; take.disabled = busy; }
  if (del) { del.hidden = !cur; del.disabled = busy; }
  const auto = document.getElementById('edRtAutoBox');
  // OFF unless the setting says on (2 Nov): the automatic bed is opt-in.
  if (auto && info) auto.checked = info.auto === true;
}

function sbeRtFmtLevel(v) {
  return String(sbeRtClampLevel(v).toFixed(0)).replace('-', '−') + ' LUFS';
}

function sbeRtVariantLabel(id) {
  const rows = ((ED.rtInfo || {}).variants) || [];
  const r = rows.find(v => v.id === id);
  return r ? r.label : String(id || '');
}

// ♪ menu → "Room tone…": the Sound tab, with the card in view.
async function edRtOpen() {
  if (typeof sbePopCloseAll === 'function') sbePopCloseAll('');
  if (document.body && document.body.classList.contains('ed-focus')
      && typeof sbePanelsApply === 'function') sbePanelsApply(false);
  if (ED.src !== 'sound') edPoolSrc('sound');
  await edRtLoad();
  edRtPaint();
  const card = document.getElementById('edRoomTone');
  if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const pick = document.getElementById('edRtVariant');
  if (pick) { try { pick.focus(); } catch (e) {} }
}

function edRtPick() { ED.rtPicked = true; edRtPaint(); }

// Add / swap / rebuild (`kind` 'apply') or a new take ('take').
async function edRtApply(kind) {
  if (!SBE.open || !SBE.id) {
    phosToast('Open a __SEQ__ first — room tone belongs to a timeline.', {});
    return false;
  }
  if (ED.rtBusy) return false;
  const filmLen = sbeFilmDuration(SBE.clips);
  if (filmLen <= 0) {
    phosToast(T('editor.put_a_clip_on_the_2', 'Put a clip on the timeline first — the room tone runs as long as the __SEQ__.'), {});
    return false;
  }
  await edRtLoad();
  const cur = sbeRtFind(SBE.tracks);
  const pick = document.getElementById('edRtVariant');
  const variant = (pick && pick.value) || (cur && cur.track.room_tone.variant) || 'film';
  let seed = 1;
  if (cur) {
    const was = Math.round(sbeNum(cur.track.room_tone.seed, 1)) || 1;
    seed = kind === 'take' ? was + 1 : (cur.track.room_tone.variant === variant ? was : 1);
  }
  // THE FADER IS THE TRUTH, not the metadata. `room_tone.level` is written
  // when the bed is made; dragging the track's fader afterwards writes
  // `track.gain` and leaves that number stale. Rebuilding from the stale one
  // threw the user's setting away — a bed pulled down to 10% came back at
  // 35% (+11 dB) on a New take. Read the gain that is actually on the track
  // and derive the level from it whenever the two disagree.
  const level = cur ? sbeRtLevelOfTrack(cur.track)
    : sbeRtClampLevel(ED.rtLevel === undefined ? SBE_RT_DEFAULT_LEVEL : ED.rtLevel);
  // WHICH FILM ASKED. The request takes seconds; the user can open another
  // __SEQ__ while it runs, and the response used to land on whatever was open
  // when it came back — replacing THAT film's bed with this one's.
  const askedFor = String(SBE.id || '');
  ED.rtBusy = true;
  edRtPaint();
  const r = await sbeRtRequest(variant, seed, filmLen);
  ED.rtBusy = false;
  if (String(SBE.id || '') !== askedFor) {
    edRtPaint();
    phosToast(T('editor.you_opened_another_seq_while_2', 'You opened another __SEQ__ while the room tone was being made, ')
              + T('editor.so_it_was_not_placed', 'so it was not placed.'), { kind: 'warn', duration: 6000 });
    return false;
  }
  if (!r || !r.ok) {
    edRtPaint();
    phosToast((r && r.error) || 'The room tone could not be made.', { kind: 'danger' });
    return false;
  }
  // The timeline may have moved while the bed was being made.
  const nowLen = sbeFilmDuration(SBE.clips);
  // A FIRST "FROM THIS FILM" BED GOES IN AT THE ROOM'S OWN LEVEL, measured
  // from the clips (`suggest_level`), unless the slider was moved. The fixed
  // −38 LUFS it used to take played 15-25 dB over the room it copied (SUNDAY
  // MASS, 2 Nov): a flat hiss under every line.
  let lvl = level;
  if (!cur && ED.rtLevel === undefined && r.suggest_level !== undefined
      && r.suggest_level !== null && isFinite(Number(r.suggest_level))) {
    lvl = sbeRtClampLevel(r.suggest_level);
    const sl = document.getElementById('edRtLevel');
    if (sl) sl.value = String(Math.round(lvl));
    const out = document.getElementById('edRtLevelOut');
    if (out) out.textContent = sbeRtFmtLevel(lvl);
  }
  const tr = sbeRtNewTrack(r, nowLen, lvl, cur ? cur.track.id : '');
  const res = sbeTsMutate(ts => sbeRtPlace(ts, tr));
  ED.rtPicked = false;
  ED.rtFallback = r.fallback
    ? (T('editor.not_enough_quiet_sound_in', 'Not enough quiet sound in these clips (') + r.fallback + ') — '
       + (r.label || 'a preset') + T('editor.stands_in', ' stands in.'))
    : '';
  SBE.rtLen = nowLen;
  edRtPaint();
  if (!res) return false;
  const idx = (SBE.tracks || []).findIndex(t => String(t.id) === String(res.track));
  phosToast(SBE_RT_NAME + ' on ' + sbeTrackLabel(idx) + ': ' + (r.label || variant)
            + (kind === 'take' ? T('editor.take_2', ', take ') + seed : '') + ', ' + sbeRtFmtLevel(lvl) + '.',
            { kind: 'success', duration: 5000 });
  return true;
}

function edRtRemove() {
  if (!SBE.open) return;
  if (sbeTsMutate(ts => sbeRtRemove(ts))) {
    ED.rtFallback = '';
    edRtPaint();
    phosToast(T('editor.room_tone_removed_undo_brings', 'Room tone removed — Undo brings it back.'), { duration: 5000 });
  }
}

// The level slider: live on input, one undo step on change (the rule every
// slider here follows). With no room tone on yet it only sets what Add uses.
function edRtLevelSlide(v) {
  const out = document.getElementById('edRtLevelOut');
  if (out) out.textContent = sbeRtFmtLevel(v);
  ED.rtLevel = sbeRtClampLevel(v);
  if (!SBE.open || !sbeRtFind(SBE.tracks)) return;
  const r = sbeRtSetLevel(SBE.tracks, v);
  if (!r.ok) return;
  if (!ED.rtBefore) ED.rtBefore = sbeSnapshot();
  ED.rtSliding = true;
  SBE.tracks = r.tracks;
  sbePaintTracks();
  sbeStripSync();
}

function edRtLevelCommit(v) {
  edRtLevelSlide(v);
  ED.rtSliding = false;
  const before = ED.rtBefore;
  ED.rtBefore = null;
  if (!before || JSON.stringify(JSON.parse(before).tracks || []) === JSON.stringify(SBE.tracks)) {
    edRtPaint();
    return;
  }
  sbeTsCommit(before);
  edRtPaint();
}

// "Add room tone to automatic cuts" — a panel setting, not a film one.
async function edRtAuto(on) {
  const fd = new URLSearchParams();
  fd.set('room_tone_auto', on ? '1' : '0');
  try {
    const r = await (await fetch('/settings', { method: 'POST', body: fd })).json();
    if (r && r.ok === false) throw new Error(r.error || 'refused');
    if (ED.rtInfo) ED.rtInfo.auto = !!on;
    phosToast(on ? T('editor.automatic_cuts_get_room_tone', 'Automatic cuts get room tone from now on.')
                 : T('editor.automatic_cuts_come_without_room', 'Automatic cuts come without room tone from now on.'), { duration: 4000 });
  } catch (e) {
    phosToast(T('editor.that_setting_could_not_be', 'That setting could not be saved: ') + e, { kind: 'danger' });
  }
  edRtPaint();
}

// FOLLOW THE FILM. Called from sbePaint: when the film's length changed since
// the last look, the untouched bed is refit — part of the edit that changed
// the length, not an undo step of its own — and a film that outgrew the file
// gets a longer bed, made in the background and swapped in.
function sbeRtFollow() {
  const cur = sbeRtFind(SBE.tracks);
  const len = sbeFilmDuration(SBE.clips);
  if (!cur) { SBE.rtLen = len; return; }
  if (SBE.rtLen !== undefined && Math.abs(SBE.rtLen - len) < 1e-6) return;
  SBE.rtLen = len;
  const r = sbeRtFit(SBE.tracks, len);
  if (r.changed) {
    SBE.tracks = r.tracks;
    SBE.dirty = true;
    sbeQueueSave();
  }
  if (r.short && len > 0) {
    if (SBE.rtGrowTimer) clearTimeout(SBE.rtGrowTimer);
    SBE.rtGrowTimer = setTimeout(sbeRtGrow, 900);
  }
}

async function sbeRtGrow() {
  SBE.rtGrowTimer = null;
  const cur = sbeRtFind(SBE.tracks);
  if (!SBE.open || !cur || ED.rtBusy) return;
  const len = sbeFilmDuration(SBE.clips);
  if (!sbeRtFit(SBE.tracks, len).short) return;
  const rt = cur.track.room_tone;
  const id = SBE.id;
  ED.rtBusy = true;
  edRtPaint();
  const r = await sbeRtRequest(rt.variant, rt.seed, len);
  ED.rtBusy = false;
  edRtPaint();
  if (!r || !r.ok || SBE.id !== id) return;
  const now = sbeRtFind(SBE.tracks);
  if (!now || (now.track.strips || []).length !== 1) return;
  const out = sbeTsCopy(SBE.tracks);
  const s = out[now.ti].strips[0];
  s.path = r.path;
  s.duration = sbeRound(sbeNum(r.duration));
  const fit = sbeRtFit(out, sbeFilmDuration(SBE.clips));
  SBE.tracks = fit.tracks;
  SBE.dirty = true;
  sbePaint();
  sbeQueueSave();
}

// Where a pool row would land on the audio tracks: {tid, at}, or null.
function edPoolOverTracks(ev) {
  const box = sbeEl('sbeTracks');
  if (!box) return null;
  for (const el of Array.prototype.slice.call(box.children)) {
    const r = el.getBoundingClientRect();
    if (ev.clientX >= r.left && ev.clientX <= r.right
        && ev.clientY >= r.top && ev.clientY < r.bottom) {
      return { tid: el.dataset.track || 'new', at: Math.max(0, sbeTimeFromEvent(ev, el)) };
    }
  }
  return null;
}

async function edPoolOverlay(i, at) {
  const rows = (document.getElementById('edPoolList') || {})._rows || [];
  const r = rows[i];
  if (!r || !SBE.open) {
    phosToast('Open a __SEQ__ first — an overlay belongs to a timeline.', {});
    return;
  }
  // A CARD THAT ARRIVES ON A BLACK PLATE IS FIXED ON THE WAY IN, and only on
  // the way to THIS lane. The server measures the file and either hands back a
  // keyed derivative or the path exactly as it came; either way the lane gets
  // one path, and preview, render and export all read that same file.
  const item = { path: r.path, title: r.title || '', duration_s: 3 };
  if (r.kind === 'still') item.kind = 'still';   // the pool already knows
  let keyed = null;
  try {
    // URLSearchParams, like every other editor POST. A `FormData` here sends
    // multipart, which `_storyboard_post` does not parse — the route answered
    // "that image is not in this panel's outputs" for a file sitting in the
    // outputs folder, and the card was placed plated with nothing on screen
    // to say the fix had not run.
    const fd = new URLSearchParams();
    fd.set('path', r.path);
    const res = await (await fetch('/storyboard/edit/overlay-key',
                                   { method: 'POST', body: fd })).json();
    if (res && res.ok && res.keyed && res.path) { item.path = res.path; keyed = res; }
  } catch (e) {
    // The lane still works with the file exactly as it arrived. A card that
    // could not be measured is not a card that cannot be placed.
  }
  const added = sbeOvAddAt(item, (at === null || at === undefined) ? SBE.playhead : at);
  if (added && keyed) sbeKeyedNotice(added.id, keyed);
}

// SAY SO QUIETLY, AND ALLOW UNDO. Automatic is not the same as silent, and it
// is certainly not the same as irreversible: the picture the user chose was
// changed, so the change is named, and the file it came from is one click away.
// It goes in the ONE notice surface, as a quiet chip, so it can never push the
// timeline down the screen — the rule the four stacked banners broke.
function sbeKeyedNotice(ovId, res) {
  const bar = sbeEl('sbeKeyed');
  if (!bar) return;
  SBE.keyed = { id: ovId, original: res.original || '', path: res.path || '' };
  const what = sbeEl('sbeKeyedWhat');
  if (what) {
    what.textContent = 'from ' + sbeNiceName(
      res.name || String(res.original || '').split('/').pop() || 'that image');
  }
  bar.hidden = false;
  sbePaintNotices();
}

function sbeKeyedKeepOriginal() {
  const k = SBE.keyed;
  sbeKeyedDismiss();
  if (!k || !k.id || !k.original) return;
  if (sbeOvMutate(os => sbeOvSetPath(os, k.id, k.original))) {
    phosToast(T('editor.kept_the_original_the_card', 'Kept the original — the card is back on its black background.'),
              { duration: 5000 });
  }
}

function sbeKeyedDismiss() {
  SBE.keyed = null;
  const bar = sbeEl('sbeKeyed');
  if (bar) bar.hidden = true;
  if (SBE.noticeLead === 'sbeKeyed') SBE.noticeLead = '';
  sbePaintNotices();
}

function sbePaintOverlays() {
  sbePaintCaptions();
  const lane = sbeEl('sbeOverlayLane');
  if (!lane || !lane.classList) return;
  let html = '';
  for (const o of SBE.overlays || []) {
    const x = sbePx(sbeNum(o.film_start));
    const w = Math.max(2, sbePx(sbeNum(o.film_end) - sbeNum(o.film_start)));
    const e = sbeFx(o);
    const okind = sbeOvKind(o);
    const name = (okind === 'text')
      ? (sbeOvText(o).text.split('\n')[0] || 'Title')
      : sbeNiceName(o.title || String(o.path || '').split('/').pop() || 'card');
    // STACKED: a title that shares seconds with a picture overlay is drawn in
    // the lane's lower half and the picture in the upper, so both stay
    // visible and grabbable.
    const other = (SBE.overlays || []).some(x => x !== o && sbeOvLayerOf(x) !== sbeOvLayerOf(o)
      && sbeNum(x.film_start) < sbeNum(o.film_end) - 1e-6 && sbeNum(x.film_end) > sbeNum(o.film_start) + 1e-6);
    const stack = other ? (okind === 'text' ? ' is-stack-lo' : ' is-stack-hi') : '';
    html += '<div class="sbe-ov is-' + okind + stack + (o.id === SBE.ovSel ? ' is-sel' : '') + '" '
          + 'data-id="' + escapeHtml(o.id) + '" '
          + 'title="' + escapeHtml((okind === 'text'
              ? T('editor.title_drawn_over_the_picture', 'Title — drawn over the picture. ')
              : T('editor.overlay_composited_over_the_picture', 'Overlay — composited over the picture. '))
              + T('editor.drag_to_move_pull_either', 'Drag to move, pull either end to change how long.')) + '" '
          + 'style="left:' + x.toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">'
          + (okind === 'still' && o.path
              ? '<img class="sbe-ov-thumb" alt="" src="/image?w=240&path='
                + encodeURIComponent(o.path) + '">'
              : '')
          + (okind === 'text' ? '<span class="sbe-ov-t">T</span>' : '')
          + (w > 60 ? escapeHtml(name) : '')
          + (e.fade_in > 1e-9 ? '<div class="sbe-cl-fade in" style="left:0;width:'
              + sbePx(e.fade_in).toFixed(1) + 'px"></div>' : '')
          + (e.fade_out > 1e-9 ? '<div class="sbe-cl-fade out" style="right:0;width:'
              + sbePx(e.fade_out).toFixed(1) + 'px"></div>' : '')
          + '<div class="sbe-grip l"></div><div class="sbe-grip r"></div>'
          + '</div>';
  }
  // AN EMPTY LANE IS A SENTENCE, NOT A BLANK — the convention the track and
  // the four pool sources already follow. Without it the overlay lane is a
  // strip of nothing that teaches nobody it exists.
  lane.innerHTML = html || '<div class="sbe-track-empty sbe-ovlane-empty">'
    + T('editor.overlay_lane_drop_a_still', 'Overlay lane. Drop a still here, press \u25a3 on an image in the ')
    + 'media pool, or Add title for text over the picture at the playhead.</div>';
  lane.style.width = sbeEl('sbeInner').style.width;
}

// THE STAGE'S CARD. Driven by the playhead like the strip player, because an
// overlay is its own lane and does not care which picture is underneath.
function sbeOvPaint(t) {
  const el = sbeEl('sbeOvLayer');
  if (!el || !el.classList) return;
  const tx = sbeEl('sbeOvText');
  const now = (t === undefined) ? SBE.playhead : sbeNum(t);
  // BOTH LAYERS, each on its own element: a title (the DOM text) can sit on
  // a picture overlay (the image layer) at the same second.
  const ot = sbeOvAt(SBE.overlays, now, 'text');
  const om = sbeOvAt(SBE.overlays, now, 'media');
  const txOff = () => { if (tx && tx.classList) tx.classList.remove('is-on'); };
  if (!ot && !om) { el.classList.remove('is-on'); txOff(); sbeOvVideoOff(); sbeOvNote(''); return; }
  if (ot) {
    const o = ot;
    // A TITLE IS DRAWN IN THE DOM, not re-rendered: the same string, the same
    // anchor and the same size rule (`font_size` at 1080 high, scaled to
    // the stage) the rasteriser uses, so what is on the stage is what lands
    // in the file. The stage's own height is the scale; the style values
    // are written as custom properties and the stylesheet does the rest.
    if (!tx || !tx.classList) return;
    const tt = sbeOvText(o);
    const st = tt.style;
    const stage = sbeEl('sbeStage');
    const H = (stage && stage.clientHeight) ? stage.clientHeight : SBE_TEXT_REF_H;
    if (tx.textContent !== tt.text) tx.textContent = tt.text;
    tx.style.setProperty('--tx-size', (st.font_size * H / SBE_TEXT_REF_H).toFixed(2) + 'px');
    tx.style.setProperty('--tx-color', st.color);
    tx.style.setProperty('--tx-y', (st.y * 100).toFixed(3) + '%');
    tx.style.setProperty('--tx-align', st.align);
    tx.style.setProperty('--tx-box', st.box ? sbeRgba(st.box_color, st.box_opacity) : 'transparent');
    tx.style.opacity = String(sbeFadeOpacityAt(o, now));
    tx.classList.add('is-on');
    sbeOvTextPlace(tx, st, stage);
  } else {
    txOff();
  }
  const o = om;
  if (!o || !o.path) { el.classList.remove('is-on'); sbeOvVideoOff(); sbeOvNote(''); return; }
  // A VIDEO NEVER GOES THROUGH THE <img>. It used to: every overlay was
  // `/image?path=<file>`, so a .mov sting failed to load and WebKit painted
  // its broken-image "?" in the middle of every frame of the film (owner,
  // SUNDAY MASS, 2 Nov). A video plays on its own layer from its preview.
  if (sbeOvKind(o) === 'video') {
    el.classList.remove('is-on');
    sbeOvVideoPaint(o, now);
    return;
  }
  sbeOvVideoOff();
  const url = '/image?w=1280&path=' + encodeURIComponent(o.path);
  if (!el.dataset) el.dataset = {};
  if (!el.dataset.errHooked && typeof el.addEventListener === 'function') {
    // NEVER A BROKEN-IMAGE GLYPH ON THE STAGE. A card that will not load is
    // taken off and named quietly in the corner instead.
    el.dataset.errHooked = '1';
    el.addEventListener('error', () => {
      el.dataset.failed = el.getAttribute('src') || '';
      el.classList.remove('is-on');
      sbeOvPaint();
    });
  }
  if (el.getAttribute('src') !== url) { el.dataset.failed = ''; el.setAttribute('src', url); }
  if (el.dataset.failed === url) {
    el.classList.remove('is-on');
    sbeOvNote(T('editor.this_overlay_can_t_be', 'This overlay can\u2019t be shown here \u2014 the render still includes it.'));
    return;
  }
  sbeOvNote('');
  el.style.opacity = String(sbeFadeOpacityAt(o, now));
  el.classList.add('is-on');
}

// ---- THE OVERLAY LANE'S VIDEO LAYER --------------------------------------
// The overlay's PREVIEW copy (made beside the clip proxies: HEVC with alpha
// for a transparent sting, all-intra H.264 otherwise) plays muted on its own
// <video>, following the playhead: seeked when parked, chased only past a
// sixth of a second when playing. A video overlay with no preview yet asks
// for one once and says so in the corner; one that cannot be previewed says
// that, and the render — which reads the original — is unaffected.
function sbeOvNote(text) {
  const n = sbeEl('sbeOvNote');
  if (!n) return;
  if (n.textContent !== text) n.textContent = text;
  n.hidden = !text;
}

function sbeOvVideoOff() {
  const v = sbeEl('sbeOvVideo');
  if (!v) return;
  v.style.opacity = '0';
  try { if (!v.paused) v.pause(); } catch (e) {}
}

function sbeOvPreviewFor(o) {
  return (o && o.preview) || ((SBE.ovPreviews || {})[(o || {}).path]) || '';
}

function sbeOvAskPreview(path) {
  if (!SBE.id || !path) return;
  SBE.ovAsked = SBE.ovAsked || {};
  if (SBE.ovAsked[path]) return;
  SBE.ovAsked[path] = 1;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('path', path);
  fetch('/storyboard/edit/overlay-preview', { method: 'POST', body: fd })
    .then(r => r.json())
    .then(r => {
      SBE.ovPreviews = Object.assign({}, SBE.ovPreviews || {}, (r && r.previews) || {});
      if (!SBE.ovPreviews[path]) { SBE.ovFailed = SBE.ovFailed || {}; SBE.ovFailed[path] = 1; }
      sbeOvPaint();
    })
    .catch(() => { SBE.ovFailed = SBE.ovFailed || {}; SBE.ovFailed[path] = 1; sbeOvPaint(); });
}

// A browser that decodes HEVC but not its alpha layer (Chromium) shows a
// transparent sting as an opaque black frame over the picture — worse than
// nothing. One look at the four corners of the first frame decides: opaque
// black corners on a non-WebKit engine means "cannot preview here".
function sbeOvAlphaLost(v) {
  if (!/Chrome\/|Firefox\//.test(navigator.userAgent || '')) return false;
  try {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    const g = c.getContext('2d');
    g.drawImage(v, 0, 0, 32, 18);
    const d = g.getImageData(0, 0, 32, 18).data;
    const at = (x, y) => { const i = (y * 32 + x) * 4; return d[i + 3] > 250 && d[i] + d[i + 1] + d[i + 2] < 12; };
    return at(0, 0) && at(31, 0) && at(0, 17) && at(31, 17);
  } catch (e) { return false; }
}

function sbeOvVideoPaint(o, now) {
  const v = sbeEl('sbeOvVideo');
  if (!v) return;
  const prev = sbeOvPreviewFor(o);
  if (!prev || !SBE.proxyUrl) {
    sbeOvVideoOff();
    if ((SBE.ovFailed || {})[o.path]) {
      sbeOvNote(T('editor.this_overlay_can_t_be_2', 'This overlay can\u2019t be previewed here \u2014 the render still includes it.'));
    } else {
      sbeOvNote(T('editor.making_a_preview_of_the', 'Making a preview of the overlay\u2026'));
      sbeOvAskPreview(o.path);
    }
    return;
  }
  const url = SBE.proxyUrl + encodeURIComponent(String(prev).split('/').pop());
  if (!v.dataset) v.dataset = {};
  if (!v.dataset.hooked && typeof v.addEventListener === 'function') {
    v.dataset.hooked = '1';
    v.addEventListener('error', () => { v.dataset.bad = v.dataset.src || ''; sbeOvPaint(); });
    v.addEventListener('loadeddata', () => {
      if (sbeOvAlphaLost(v)) v.dataset.bad = v.dataset.src || '';
      sbeOvPaint();
    });
    // The transport stopping does not repaint the overlay lane, so the
    // layer stops itself the moment it notices.
    v.addEventListener('timeupdate', () => { if (!SBE.playing && !v.paused) { try { v.pause(); } catch (e) {} } });
  }
  if (v.dataset.src !== url) { v.dataset.src = url; v.src = url; }
  if (v.dataset.bad === url) {
    sbeOvVideoOff();
    sbeOvNote(T('editor.this_overlay_can_t_be_2', 'This overlay can\u2019t be previewed here \u2014 the render still includes it.'));
    return;
  }
  sbeOvNote('');
  v.muted = true;
  const want = Math.max(0, sbeNum(o.start) + Math.max(0, now - sbeNum(o.film_start)));
  try {
    if (v.readyState >= 1) {
      const drift = v.currentTime - want;
      if (SBE.playing) {
        if (Math.abs(drift) > 0.16) v.currentTime = want;
        if (v.paused) v.play().catch(() => {});
      } else {
        if (!v.paused) v.pause();
        if (Math.abs(drift) > 0.5 / sbeFps()) v.currentTime = want;
      }
    }
  } catch (e) {}
  v.style.opacity = String(sbeFadeOpacityAt(o, now));
}

// WHERE THE BOX SITS, IN PIXELS, KEPT INSIDE THE FRAME. The anchor is a
// fraction and the align says which edge of the text sits on it; measured
// against the stage so a wide title at x=0.2 is pushed back in rather than
// cut at the frame's edge — the same clamp `render_title` applies.
function sbeOvTextPlace(tx, st, stage) {
  const W = (stage && stage.clientWidth) ? stage.clientWidth : 0;
  const tw = (tx && tx.offsetWidth) ? tx.offsetWidth : 0;
  const shift = st.align === 'left' ? 0 : (st.align === 'right' ? 1 : 0.5);
  if (!W || !tw || !tx.style || !tx.style.setProperty) {
    if (tx && tx.style && tx.style.setProperty) {
      tx.style.setProperty('--tx-left', (st.x * 100).toFixed(3) + '%');
      tx.style.setProperty('--tx-shift', (-shift * 100) + '%');
    }
    return;
  }
  let left = st.x * W - tw * shift;
  left = Math.max(0, Math.min(W - tw, left));
  tx.style.setProperty('--tx-left', left.toFixed(1) + 'px');
  tx.style.setProperty('--tx-shift', '0%');
}

function sbeRgba(hex, alpha) {
  const h = sbeHexColour(hex, '#000000').slice(1);
  return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16)
       + ',' + parseInt(h.slice(4, 6), 16) + ',' + Math.max(0, Math.min(1, sbeNum(alpha))).toFixed(3) + ')';
}

// THE TITLE'S ONE DOOR. Every field on a title — its text, its size, where
// it sits — goes through here, as one undo step and one queued snapshot,
// the way every other overlay edit does.
function sbeOvTextCommit(field, value) {
  if (!SBE.ovSel) return;
  sbeBlurControl();
  const id = SBE.ovSel;
  sbeOvMutate(os => {
    const o = sbeOvById(os, id);
    if (!o || sbeOvKind(o) !== 'text') return { overlays: os, ok: false, why: 'gone' };
    const out = os.map(x => Object.assign({}, x));
    const t = sbeOvById(out, id);
    if (field === 'text') {
      const s = String(value || '').replace(/\r\n?/g, '\n').slice(0, SBE_TEXT_MAX);
      if (!s.trim()) return { overlays: os, ok: false, why: T('editor.a_title_needs_some_text', 'a title needs some text') };
      if (s === String(t.text || '')) return { overlays: os, ok: false, why: '' };
      t.text = s;
    } else {
      const st = Object.assign({}, t.style || {});
      if (field === 'box') st.box = !!value;
      else if (field === 'align') st.align = String(value);
      else if (field === 'color' || field === 'box_color') st[field] = sbeHexColour(value, SBE_TEXT_DEFAULTS[field]);
      else st[field] = sbeNum(value, SBE_TEXT_DEFAULTS[field]);
      // NEUTRAL IS ABSENT, the server's rule: a style back at the defaults
      // is no style.
      const clean = sbeOvText({ style: st }).style;
      const keep = {};
      for (const k of Object.keys(clean)) if (clean[k] !== SBE_TEXT_DEFAULTS[k]) keep[k] = clean[k];
      if (Object.keys(keep).length) t.style = keep; else delete t.style;
      if (JSON.stringify(t.style || null) === JSON.stringify(o.style || null)) {
        return { overlays: os, ok: false, why: '' };
      }
    }
    t.source = 'human';
    return { overlays: out, ok: true };
  });
  sbeOvPaint();
}

// ADD TITLE: a text overlay at the playhead, selected, with the inspector's
// text box focused so the next thing typed is the title. No modal, no
// prompt — the inspector is where every other property of an overlay lives,
// so it is where the text lives too.
function edAddTitle() {
  if (!SBE.open || !SBE.id) {
    phosToast('Open a __SEQ__ first — a title belongs to a timeline.', {});
    return;
  }
  const res = sbeOvMutate(os => sbeOvAdd(os, { kind: 'text', text: 'Title',
                                               title: 'Title', duration_s: 3 },
                                         SBE.playhead));
  if (!res || !res.added) return;
  SBE.ovSel = res.added.id;
  SBE.sel = '';
  SBE.txSel = '';
  // THE TEXT BOX HAS TO BE ON SCREEN to type into: it lives in the
  // inspector, and with the inspector closed Add title selected a block the
  // user then had to find a panel for.
  if (!SBE.inspect && typeof sbeInspectSet === 'function') sbeInspectSet(true);
  sbePaint();
  sbeOvPaint();
  const box = sbeEl('sbeOvTextBox');
  if (box && box.focus) { try { box.focus(); box.select && box.select(); } catch (e) {} }
}

function sbeOnOvDown(ev) {
  const blk = ev.target.closest ? ev.target.closest('.sbe-ov') : null;
  if (!blk) { SBE.ovSel = ''; sbePaint(); return; }
  const id = blk.dataset.id;
  SBE.ovSel = id;
  SBE.sel = '';
  SBE.txSel = '';
  const o = sbeOvById(SBE.overlays, id);
  if (!o) return;
  const grip = ev.target.closest('.sbe-grip');
  SBE.ovDrag = { id: id, x0: ev.clientX,
                 mode: grip ? (grip.classList.contains('r') ? 'trimR' : 'trimL') : 'move',
                 fs0: sbeNum(o.film_start), fe0: sbeNum(o.film_end),
                 moved: false, lane0: JSON.stringify(SBE.overlays),
                 before: sbeSnapshot() };
  try { sbeEl('sbeOverlayLane').setPointerCapture(ev.pointerId); } catch (e) {}
  ev.preventDefault();
  sbePaint();
}

function sbeOnOvMove(ev) {
  const d = SBE.ovDrag;
  if (!d) return;
  if (Math.abs(ev.clientX - d.x0) > 3) d.moved = true;
  if (!d.moved) return;
  const dt = (ev.clientX - d.x0) / SBE.pps;
  const tol = SBE_SNAP_PX / SBE.pps;
  const marks = sbeMusicSnaps(SBE.clips);      // the CUTS: what a card aims at
  let r;
  if (d.mode === 'move') {
    r = sbeOvMove(SBE.overlays, d.id,
                  sbeSnapToList(Math.max(0, d.fs0 + dt), marks, tol,
                                sbeSnapEnabled(ev)));
  } else if (d.mode === 'trimL') {
    r = sbeOvTrim(SBE.overlays, d.id, 'l',
                  sbeSnapToList(Math.max(0, d.fs0 + dt), marks, tol,
                                sbeSnapEnabled(ev)));
  } else {
    r = sbeOvTrim(SBE.overlays, d.id, 'r',
                  sbeSnapToList(Math.max(0, d.fe0 + dt), marks, tol,
                                sbeSnapEnabled(ev)));
  }
  if (r && r.ok) SBE.overlays = r.overlays;
  sbePaint();
}

function sbeOnOvUp(ev) {
  const d = SBE.ovDrag;
  SBE.ovDrag = null;
  if (!d) return;
  if (!d.moved) { sbePaint(); return; }
  if (d.lane0 === JSON.stringify(SBE.overlays)) { sbePaint(); return; }
  SBE.undo.push(d.before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

// The strip's own ramps, drawn to scale. The SAME triangle the picture uses,
// because it is the same gesture and the muscle memory should transfer.
// The waveform and the level line, as ONE inline SVG per strip. An <svg>
// rather than a <canvas> because the lane is repainted on every drag and a
// canvas would need its own size/DPR bookkeeping to stay crisp; the point
// count here is a few hundred, which is nothing for the DOM.
// THE LEVEL LINE'S TARGET, CUT TO THE SPAN NOBODY ELSE OWNS. Same polyline as
// the one that is drawn, clipped to [x0, x1] with the y at each cut
// interpolated along the segment it falls in — so the target sits exactly on
// the line it belongs to rather than on a straight line between whole points.
// Returns '' when there is not enough left to aim at, and the caller then
// offers no target at all: an 8px stub of a control is worse than none, and
// the inspector's Sound section is the route that never depends on width.
function sbeLvlHitPath(pts, xOf, yOf, x0, x1) {
  if (!pts || pts.length < 2 || !(x1 - x0 >= SBE_LVL_MIN_SPAN)) return '';
  let d = '';
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = xOf(pts[i][0]), bx = xOf(pts[i + 1][0]);
    const ay = yOf(pts[i][1]), by = yOf(pts[i + 1][1]);
    if (bx < x0 || ax > x1) continue;
    const sx = Math.max(ax, x0), ex = Math.min(bx, x1);
    const yAt = (x) => (bx - ax <= 1e-9) ? by : ay + (by - ay) * ((x - ax) / (bx - ax));
    d += (d ? 'L' : 'M') + sx.toFixed(2) + ',' + yAt(sx).toFixed(2)
       + 'L' + ex.toFixed(2) + ',' + yAt(ex).toFixed(2);
  }
  return d;
}

// `lvl` is the curve to draw when it is not the item's own envelope — an audio
// track strip's line carries its strip and track faders, exactly as the bed's
// carries `bed_gain`. Absent, the clip strip's envelope, as it always was.
function sbeStripWave(c, w, px, lvl) {
  const peaks = sbeWaveWant(c.path);
  // THE STRIP IS AS TALL AS THE LANE WAS DRAGGED TO. Everything below is
  // expressed in H, so a taller lane is not a stretched picture — it is more
  // waveform, a longer level line and a point that is genuinely easier to hit.
  const H = sbeStripH(), MID = H / 2;
  const cols = Math.max(4, Math.floor(px));
  let body = '';
  if (peaks) {
    const slice = sbeWaveSlice(peaks, w.start, w.end, cols);
    let d = '';
    for (let i = 0; i < slice.length; i++) {
      const lo = Math.max(-1, slice[i][0]), hi = Math.min(1, slice[i][1]);
      const x = (i / cols) * px;
      d += 'M' + x.toFixed(2) + ',' + (MID - hi * MID).toFixed(2)
         + 'L' + x.toFixed(2) + ',' + (MID - lo * MID).toFixed(2);
    }
    body += '<path class="sbe-wave-p" d="' + d + '"/>';
  }
  // THE LEVEL LINE, drawn ON the waveform because that is what it acts on.
  // Unity sits at the top: a gain of 1 is "all of it", and a line that fell
  // to the middle at unity would read as half.
  const curve = lvl || sbeGainPoints(c, w.len);
  const pts = curve.length ? curve : [[0, 1], [w.len, 1]];
  const yOf = g => sbeStripY(g, H);
  const xOf = t => (w.len > 0 ? (t / w.len) * px : 0);
  let line = '';
  for (let i = 0; i < pts.length; i++) {
    line += (i ? 'L' : 'M') + xOf(pts[i][0]).toFixed(2) + ','
          + yOf(pts[i][1]).toFixed(2);
  }
  // THREE PATHS, ONE LINE. A dark stroke underneath so the level reads over a
  // loud passage instead of dissolving into it; the line itself; and a fat
  // transparent one on top that is the TARGET — `pointer-events: stroke`, so
  // the line is a thing you can hit rather than a thing you can see. Without
  // it the only way to reach a level was to already know a gesture.
  body += '<path class="sbe-lvl-u" d="' + line + '"/>';
  body += '<path class="sbe-lvl" d="' + line + '"/>';
  const shape = sbeStripEditable(c);
  // THE TWO ENDS OF THE LINE BELONG TO THE FADE HANDLES. The line is DRAWN end
  // to end, because that is the truth about the gain — but its TARGET stops
  // where the corner handles start, so the third affordance in this corner
  // cannot be ambiguous with the other two either. Without this the fat
  // transparent stroke ran the full width, under both 22px handles: the
  // handles win on z-index so nothing was actually stolen, but two controls
  // claiming the same rectangle is how the fade handle got lost inside the
  // trim grip in the first place, and "it happens to stack right" is not a
  // property anybody can see or keep.
  if (shape) {
    // IN USER UNITS, WHICH ARE NOT CSS PIXELS HERE. The strip is border-box
    // and 1px of border on each side, so its <svg> is laid out over `px - 2`
    // CSS pixels while its viewBox is `px` units wide — every user unit is a
    // hair narrower than a pixel, and the clip landed INSIDE the handle by
    // that fraction. Small on a wide strip and not small on a narrow one
    // (the error is 2/px of the span), so it is converted rather than padded.
    const scale = px / Math.max(1, px - 2);
    const clear = SBE_LVL_CLEAR * scale;
    const hit = sbeLvlHitPath(pts, xOf, yOf, clear, px - clear);
    if (hit) body += '<path class="sbe-lvl-hit" d="' + hit + '"/>';
  }
  // THE GHOST: where the click would land, drawn before it is clicked.
  const gh = SBE.kfGhost;
  if (shape && gh && gh.id === c.id) {
    body += '<circle class="sbe-kf-ghost" cx="' + xOf(gh.t).toFixed(2) + '" '
          + 'cy="' + yOf(gh.g).toFixed(2) + '" r="'
          + Math.max(3.6, Math.min(6.5, H / 5.5)).toFixed(2) + '"/>';
  }
  // Only the USER's points get a handle. The fade corners are already a
  // gesture of their own, and putting a dot on them would offer two ways to
  // drag the same number in opposite directions.
  const own = sbeAfx(c, w.len).points;
  // The dot grows with the strip, within reason: 3.2 was the whole of the
  // target in a 20px lane and is the floor here, and past ~6 a handle starts
  // hiding the line it is on.
  const R = Math.max(3.2, Math.min(6, H / 6));
  for (let i = 0; i < own.length; i++) {
    body += '<circle class="sbe-kf" data-kf="' + i + '" '
          + 'cx="' + xOf(own[i][0]).toFixed(2) + '" '
          + 'cy="' + yOf(sbeLerpGain(curve.length ? curve : own, own[i][0])).toFixed(2) + '" '
          + 'style="--kf-r:' + R.toFixed(2) + 'px" '
          + 'r="' + R.toFixed(2) + '"/>';
  }
  return '<svg class="sbe-wave-svg" width="' + Math.max(1, px).toFixed(0)
       + '" height="' + H + '" viewBox="0 0 ' + Math.max(1, px).toFixed(0)
       + ' ' + H + '" preserveAspectRatio="none">' + body + '</svg>';
}

// ONE RULE, ASKED ONCE. A level belongs to a strip you can shape: not locked,
// and unlinked — the same rule the double-click has always enforced, now named
// so the line, the ghost, the click and the inspector cannot disagree about it.
function sbeStripEditable(c) {
  if (!c || c.locked) return false;
  // A strip on an audio track has no picture to be linked to.
  if (c._ts) return true;
  if (c.has_audio === false) return false;
  return !sbeClipAudio(c).linked;
}

// Where the pointer is, in the coordinates a level cares about: which strip,
// how far along it, and what gain that height means. Null when the pointer is
// not over a strip that could take a point.
function sbeStripAt(ev) {
  const blk = ev.target && ev.target.closest ? ev.target.closest('.sbe-aclip') : null;
  if (!blk) return null;
  // NOT WHILE THE POINTER IS ON A CORNER HANDLE. The clipped hit path already
  // keeps the LINE off those pixels, but this pair also answers a proximity
  // test that knows nothing about paths — and it is what the hover ghost asks,
  // so without this a fade handle would sit under a ghost promising a
  // keyframe it could never place. Asked of the real hit target rather than of
  // a rectangle, so it stays exact at every lane height and every zoom.
  if (ev.target.closest('.sbe-fade-h')) return null;
  const c = sbeById(SBE.clips, blk.dataset.id);
  if (!c || !sbeStripEditable(c)) return null;
  const r = blk.getBoundingClientRect();
  const w = sbeClipAudio(c);
  return {
    c: c, id: c.id, rect: r, len: w.len,
    t: w.len * Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
    g: sbeStripGain(ev.clientY, r.top, r.height),
  };
}

// HOVER TEACHES. Near the line, a ghost point follows the pointer and the
// cursor turns into the one you use to change a level — so the answer to "how
// do I add a keyframe" is visible before anything is clicked. Away from it the
// strip is what it always was: a thing you drag.
function sbeAudioGhost(ev) {
  const at = sbeStripAt(ev);
  let want = null;
  if (at) {
    const H = at.rect.height;
    const onLine = sbeStripY(sbeGainAt(at.c, at.len, at.t), H);
    if (Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB) {
      want = { id: at.id, t: sbeRound(at.t), g: sbeRound(at.g) };
    }
  }
  const now = SBE.kfGhost;
  const same = (!want && !now) || (want && now && want.id === now.id
    && Math.abs(want.t - now.t) < 1e-4 && Math.abs(want.g - now.g) < 2e-3);
  if (same) return;
  SBE.kfGhost = want;
  // ONE LANE, NOT THE WHOLE TIMELINE. A ghost that repainted every clip block
  // and both canvases on every mouse move would make the pointer feel heavy
  // over the one lane this is meant to make inviting.
  sbePaintAudioLane();
}

function sbeAudioGhostClear() {
  if (!SBE.kfGhost) return;
  SBE.kfGhost = null;
  sbePaintAudioLane();
}

// A SINGLE CLICK ON THE LINE PLACES A POINT — and the same gesture goes on to
// drag it, so "click, then set the level" is one movement. Double-click still
// works, because muscle memory should not be taken away to teach somebody
// else. Returns true when it claimed the gesture.
function sbeLevelClick(ev) {
  const at = sbeStripAt(ev);
  if (!at) return false;
  const H = at.rect.height;
  const onLine = sbeStripY(sbeGainAt(at.c, at.len, at.t), H);
  const near = Math.abs((ev.clientY - at.rect.top) - onLine) <= SBE_LVL_GRAB;
  if (!near && !ev.target.closest('.sbe-lvl-hit')) return false;
  const before = sbeSnapshot();
  const r = sbeAddKeyframe(SBE.clips, at.id, at.t, at.g);
  if (!r.ok) return false;
  SBE.clips = r.clips;
  SBE.sel = at.id;
  SBE.selLane = at.id;
  SBE.kfGhost = null;
  // The point it just made is the point the drag continues on, so a level is
  // set in one gesture rather than two.
  const pts = sbeAfx(sbeById(SBE.clips, at.id), at.len).points;
  let idx = 0;
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(pts[i][0] - sbeRound(at.t)) < 1e-3) { idx = i; break; }
  }
  SBE.kfDrag = { id: at.id, index: idx, before: before, moved: true,
                 rect: at.rect };
  try { sbeEl('sbeAudioLane').setPointerCapture(ev.pointerId); } catch (e) {}
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  return true;
}

// RIGHT-CLICK REMOVES. Shift-click still does too, but a modifier on a 6px
// target is not a route anybody finds — and a context menu is where every
// other application on this machine keeps "remove".
function sbeOnAudioMenu(ev) {
  const kf = ev.target && ev.target.closest ? ev.target.closest('.sbe-kf') : null;
  // Anywhere else on a strip: the clip-sound menu, with the lane verbs in it.
  if (!kf) { sbeCtxOpen(ev); return; }
  const blk = ev.target.closest('.sbe-aclip');
  const c = blk ? sbeById(SBE.clips, blk.dataset.id) : null;
  if (!c || c.locked) return;
  ev.preventDefault();
  SBE.sel = c.id;
  sbeMutate(cs => sbeDeleteKeyframe(cs, c.id, sbeNum(kf.dataset.kf)));
}

// THE ROUTE THAT NEEDS NO GESTURE AT ALL. The inspector's Sound section can
// put a point exactly where the playhead is, which is also the only way to
// place one at a frame you have actually listened to.
function sbeAddPointAtPlayhead() {
  if (String(SBE.sel || '').indexOf('@ts:') === 0) {
    const sid = String(SBE.sel).slice(4);
    const f = sbeTsFind(SBE.tracks, sid);
    if (!f) return;
    const w = sbeTsWindow(f.strip);
    const t = sbeNum(SBE.playhead) - w.film_start;
    if (t < -1e-6 || t > w.len + 1e-6) {
      phosToast(T('editor.move_the_playhead_over_this', 'Move the playhead over this sound first — a point is placed where you ')
                + T('editor.are_listening', 'are listening.'), { duration: 6000 });
      return;
    }
    const at = Math.max(0, Math.min(w.len, t));
    sbeTsMutate(tracks => sbeTsAddKeyframe(tracks, sid, at, sbeGainAt(f.strip, w.len, at)));
    return;
  }
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  if (!sbeStripEditable(c)) {
    phosToast(T('editor.unlink_this_clip_s_sound', 'Unlink this clip\'s sound first — a level line belongs to a ')
              + T('editor.strip_you_can_shape', 'strip you can shape.'), { duration: 6000 });
    return;
  }
  const w = sbeClipAudio(c);
  const t = sbeNum(SBE.playhead) - sbeNum(w.film_start);
  if (t < -1e-6 || t > w.len + 1e-6) {
    phosToast(T('editor.move_the_playhead_over_this_2', 'Move the playhead over this clip\'s sound first — a point is ')
              + T('editor.placed_where_you_are_listening', 'placed where you are listening.'), { duration: 6000 });
    return;
  }
  const at = Math.max(0, Math.min(w.len, t));
  const r = sbeAddKeyframe(SBE.clips, c.id, at, sbeGainAt(c, w.len, at));
  if (!r.ok) {
    phosToast(r.why === 'there is already a point here'
      ? T('editor.there_is_already_a_point', 'There is already a point at the playhead — drag it, or right-click it ')
        + T('editor.to_remove_it', 'to remove it.') : T('editor.that_clip_is_locked', 'That clip is locked.'), { duration: 6000 });
    return;
  }
  sbeMutate(() => ({ clips: r.clips, ok: true }));
}

// "MAYBE SOME KIND OF DELETE BUTTON FOR THE ANCHORS OF THE AUDIO." The dots
// on the yellow level line are the only anchors a person PLACES on a sound,
// and the two ways to take them off were a right-click on each one and a
// "Clear 4" button that appeared and disappeared in the rail. This is that
// button, on the clip bar, over the whole selection.
function sbeClearPoints() {
  const ts = sbeTsSelIds().filter(id => {
    const f = sbeTsFind(SBE.tracks, id);
    return f && sbeAfx(f.strip, sbeTsWindow(f.strip).len).points.length;
  });
  if (ts.length) {
    if (sbeTsMutateEach(ts, (tracks, id) => sbeTsPointsWrite(tracks, id, []))) {
      phosToast(T('editor.level_points_removed_the_fades', 'Level points removed. The fades are untouched — those are the corner ')
                + 'handles.', { duration: 6000 });
    }
    return;
  }
  if (sbeTsSelIds().length) return;
  const ids = sbeSelIds().filter(x => {
    const c = sbeById(SBE.clips, x);
    return c && sbeAfx(c, sbeClipAudio(c).len).points.length;
  });
  if (!ids.length) return;
  const n = ids.reduce((a, x) => {
    const c = sbeById(SBE.clips, x);
    return a + sbeAfx(c, sbeClipAudio(c).len).points.length;
  }, 0);
  const ok = (ids.length === 1)
    ? sbeMutate(cs => sbeAfxWrite(cs, ids[0], []))
    : sbeMutateEach(ids, (cs, x) => sbeAfxWrite(cs, x, []));
  if (ok) {
    phosToast(n + T('editor.level_point', ' level point') + (n === 1 ? '' : 's') + T('editor.removed_the', ' removed. The ')
              + T('editor.fades_are_untouched_those_are', 'fades are untouched — those are the corner handles.'),
              { duration: 6000 });
  }
}

// THE LEGEND, in one function, because it is the only thing that tells a new
// user what the gestures are and it has to be true. The Keys chip renders it.
//
// THE ROWS ARE NOT HERE ANY MORE. They live in webapp/js/shortcuts.js — the
// one table the Docs page, this popover and the tooltips all read — so the
// keys a person is told about cannot drift from the keys the handler below
// answers to (test_docs_and_shortcuts.py drives the real handler with every
// row). This function only draws them.
function sbeKeysLegend() {
  const rows = (typeof shortcutRows === 'function')
    ? shortcutRows(['editor', 'editor-mouse'], 'sbe-kbd') : [];
  return rows.map(r => '<span class="sbe-key-row"><b>' + r.keys + '</b>' + r.label + '</span>')
   .join('');
}

function sbeAudioFadeMarks(c, w) {
  const e = sbeAfx(c, w.len);
  let out = '';
  if (e.fade_in > 1e-9) {
    out += '<div class="sbe-cl-fade in" style="left:0;width:'
        + sbePx(e.fade_in).toFixed(1) + 'px"></div>';
  }
  if (e.fade_out > 1e-9) {
    out += '<div class="sbe-cl-fade out" style="right:0;width:'
        + sbePx(e.fade_out).toFixed(1) + 'px"></div>';
  }
  return out;
}

// DOUBLE-CLICK ADDS A POINT, on the strip body and nowhere else. Plain drag
// stays "move the strip" — the gesture every lane on this timeline already
// uses — so the control case is opt-in and the simple case is untouched.
function sbeOnAudioDbl(ev) {
  if (sbeAudioSmall()) { sbeSoundModeSet(true); return; }
  const blk = ev.target.closest ? ev.target.closest('.sbe-aclip') : null;
  if (!blk) return;
  if (ev.target.closest('.sbe-kf') || ev.target.closest('.sbe-fade-h')) return;
  const c = sbeById(SBE.clips, blk.dataset.id);
  if (!c) return;
  const w = sbeClipAudio(c);
  if (w.linked) {
    phosToast(T('editor.unlink_this_clip_s_sound', 'Unlink this clip\'s sound first — a level line belongs to a ')
              + T('editor.strip_you_can_shape', 'strip you can shape.'), { duration: 6000 });
    return;
  }
  const r = blk.getBoundingClientRect();
  const t = w.len * Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
  // THE STRIP'S OWN RECTANGLE, through the one pair every gesture shares. The
  // `- 3` and `/ 20` this replaces were a lane that no longer has that inset
  // and a height the top edge can now drag to four times over: on a tall strip
  // every double-click past the first fourteen pixels landed a point at
  // silence, whatever the pointer was actually pointing at.
  const g = sbeStripGain(ev.clientY, r.top, r.height);
  SBE.sel = c.id;
  sbeMutate(cs => sbeAddKeyframe(cs, c.id, t, g));
  ev.preventDefault();
}

function sbeAudioFadeCommit(edge, v) {
  if (!SBE.sel) return;
  sbeMutate(cs => sbeSetAudioFade(cs, SBE.sel, edge, v));
}

function sbeOnAudioDown(ev) {
  // SMALL IS A PICTURE OF THE SOUND, NOT A CONTROL SURFACE. One click opens
  // the area and selects what was clicked; the second one edits it, at a
  // height where the grips and the level line are big enough to hit.
  if (sbeAudioSmall()) { sbeAudioOpenFrom(ev); return; }
  // The sync flag is a BUTTON inside the strip, and pointerdown would start a
  // drag before its click ever fired.
  const badge = ev.target.closest('.sbe-sync');
  if (badge) { ev.preventDefault(); sbeResyncSel(badge.dataset.sync); return; }
  // THE SAME PRECEDENCE THE PICTURE LANE SET: the corner handle sits over the
  // left grip's hit area, and a fade drag is the more specific gesture of the
  // two, so it is tested first. One rule for both lanes or the strip would
  // behave differently from the block above it for no reason a user could
  // name.
  // GESTURE PRECEDENCE ON THIS LANE, most specific first, and it is the same
  // shape the picture lane already uses:
  //   1. the sync flag      — a button
  //   2. a keyframe dot     — 6px of target inside the strip body
  //   3. the corner handle  — sits over the left grip's hit area
  //   4. the grips          — trim
  //   5. the strip body     — move  (and DOUBLE-CLICK there adds a point)
  // The dot is smaller than the body and is tested before it, so grabbing a
  // point can never be mistaken for moving the strip.
  const kf = ev.target.closest('.sbe-kf');
  if (kf) {
    const blk1 = ev.target.closest('.sbe-aclip');
    const c1 = blk1 ? sbeById(SBE.clips, blk1.dataset.id) : null;
    if (c1 && !c1.locked) {
      SBE.sel = c1.id; SBE.selLane = c1.id;
      // SHIFT-CLICK DELETES. A modifier rather than a second affordance
      // drawn on a 6px target, which would be a delete nobody meant.
      if (ev.shiftKey) {
        sbeMutate(cs => sbeDeleteKeyframe(cs, c1.id, sbeNum(kf.dataset.kf)));
        ev.preventDefault();
        return;
      }
      SBE.kfDrag = { id: c1.id, index: sbeNum(kf.dataset.kf),
                     before: sbeSnapshot(), moved: false,
                     rect: blk1.getBoundingClientRect() };
      try { sbeEl('sbeAudioLane').setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
      sbePaint();
    }
    return;
  }
  const afh = ev.target.closest('.sbe-fade-h');
  if (afh) {
    const blk0 = ev.target.closest('.sbe-aclip');
    const c0 = blk0 ? sbeById(SBE.clips, blk0.dataset.id) : null;
    if (c0) {
      SBE.sel = c0.id; SBE.selLane = c0.id;
      const w0 = sbeClipAudio(c0);
      const e0 = sbeAfx(c0, w0.len);
      SBE.audioDrag = {
        id: c0.id, mode: 'afade', edge: afh.dataset.afade, x0: ev.clientX,
        f0: (afh.dataset.afade === 'out') ? e0.fade_out : e0.fade_in,
        before: sbeSnapshot(), moved: false,
      };
      try { sbeEl('sbeAudioLane').setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
      sbePaint();
    }
    return;
  }
  // THE LINE ITSELF, after the two handles at the strip's corners and before
  // the strip body: a click within SBE_LVL_GRAB of the level places a point
  // and starts dragging it, which is the gesture the owner could not find. The
  // grips are tested first — they are 7px of edge and the more specific target
  // — so trimming a strip can never be mistaken for shaping it.
  if (!ev.target.closest('.sbe-grip') && sbeLevelClick(ev)) {
    ev.preventDefault();
    return;
  }
  const blk = ev.target.closest('.sbe-aclip');
  if (!blk) return;
  const id = blk.dataset.id;
  SBE.sel = id;
  // THE SOUND WAS CLICKED, not the shot — so the clip bar's Duplicate copies
  // this sound onto an audio track instead of duplicating the picture.
  SBE.selLane = id;
  SBE.drag = null;          // a pointerup lost off the edge must not wedge a lane
  const c = sbeById(SBE.clips, id);
  if (!c) return;
  const w = sbeClipAudio(c);
  if (w.linked && !c.locked && ev.button === 2) { sbePaint(); return; }   // the menu's
  if (w.linked && !c.locked) {
    // A LINKED STRIP CANNOT SLIDE, BUT IT CAN CHANGE LANE: which lane a sound
    // plays on moves nothing in time, so it needs no unlinking. A press that
    // never travels is still the instruction below, given on release.
    SBE.audioDrag = { id: id, mode: 'lane', x0: ev.clientX, y0: ev.clientY,
                      before: sbeSnapshot(), moved: false };
    try { sbeEl('sbeAudioLane').setPointerCapture(ev.pointerId); } catch (e) {}
    ev.preventDefault();
    sbePaint();
    return;
  }
  if (w.linked) {
    // Not an error — an instruction. The toggle is one click away and the
    // inspector is already showing this clip.
    sbePaint();
    phosToast(w.coupled
      ? T('editor.this_sound_is_linked_to', 'This sound is linked to its picture at ') + sbeDriftLabel(sbeAudioDrift(c))
        + T('editor.and_moves_with_it_press', ' and moves with it. Press Unlink sound on the bar above the tracks to slide it on its own.')
      : T('editor.that_clip_s_sound_is', 'That clip\'s sound is linked to its picture. Press Unlink sound on ')
        + T('editor.the_bar_above_the_tracks', 'the bar above the tracks to slide it under the neighbour.'), { duration: 6000 });
    return;
  }
  if (c.locked) {
    sbePaint();
    phosToast(T('editor.that_shot_is_locked_so', 'That shot is locked, so its sound is locked with it. Press ')
              + T('editor.unlock_on_the_bar_above', 'Unlock on the bar above the tracks.'), { duration: 6000 });
    return;
  }
  const lane = sbeEl('sbeAudioLane');
  const grip = ev.target.closest('.sbe-grip');
  SBE.audioDrag = {
    id: id, mode: grip ? (grip.classList.contains('r') ? 'trimR' : 'trimL') : 'move',
    x0: ev.clientX, y0: ev.clientY, fs0: w.film_start, fe0: w.film_start + w.len,
    before: sbeSnapshot(), moved: false,
  };
  blk.classList.add('is-drag');
  try { lane.setPointerCapture(ev.pointerId); } catch (e) {}
  ev.preventDefault();
  sbePaint();
}

function sbeOnAudioMove(ev) {
  const k = SBE.kfDrag;
  // NOTHING IS BEING DRAGGED: this is a hover, and a hover is where the level
  // line teaches. Cheap and early — one rect read, and a repaint only when the
  // ghost actually moves.
  if (!k && !SBE.audioDrag) { sbeAudioGhost(ev); return; }
  if (k) {
    const c = sbeById(SBE.clips, k.id);
    if (!c) return;
    const w = sbeClipAudio(c);
    const r = k.rect;
    const t = w.len * Math.max(0, Math.min(1,
      (ev.clientX - r.left) / Math.max(1, r.width)));
    // THE BAND IS THE STRIP, measured. It used to be `- 3` and `/ 20`: a 3px
    // inset the SVG no longer has and the height of a lane that can now be
    // dragged to eight times that. `r` is the strip's own rectangle, so the
    // maths follows the lane wherever the handle put it. UNITY IS THE TOP, so
    // the gain falls as the pointer descends — which is what the line the user
    // is looking at does.
    const g = sbeStripGain(ev.clientY, r.top, r.height);
    k.moved = true;
    const res = sbeMoveKeyframe(SBE.clips, k.id, k.index, t, g);
    if (res.ok) SBE.clips = res.clips;
    sbePaint();
    return;
  }
  const d = SBE.audioDrag;
  if (!d) return;
  if (Math.abs(ev.clientX - d.x0) > 3) { d.moved = true; d.xmoved = true; }
  if ((d.mode === 'move' || d.mode === 'lane')
      && Math.abs(ev.clientY - sbeNum(d.y0, ev.clientY)) > 6) d.moved = true;
  if (!d.moved) return;
  // UP OR DOWN IS THE LANE. The body of a strip — linked or not — goes to
  // whichever half of the A1 box the pointer is over; left and right stay time.
  if (d.mode === 'move' || d.mode === 'lane') {
    const want = sbeAudioLaneAtY(ev.clientY);
    const cl = sbeById(SBE.clips, d.id);
    if (want && cl && sbeSoundLane(cl) !== want) {
      const rl = sbeSetSoundLane(SBE.clips, d.id, want);
      if (rl.ok) SBE.clips = rl.clips;
    }
    if (d.mode === 'lane' || !d.xmoved) { sbePaint(); return; }
  }
  if (d.mode === 'afade') {
    const adt = (d.edge === 'out') ? -(ev.clientX - d.x0) / SBE.pps
                                   : (ev.clientX - d.x0) / SBE.pps;
    const r2 = sbeSetAudioFade(SBE.clips, d.id, d.edge, Math.max(0, d.f0 + adt));
    if (r2.ok) SBE.clips = r2.clips;
    sbePaint();
    return;
  }
  const dt = (ev.clientX - d.x0) / SBE.pps;
  const tol = SBE_SNAP_PX / SBE.pps;
  const marks = sbeMusicSnaps(SBE.clips);      // the CUTS: what a J-cut aims at
  // ...and every OTHER clip's sound, on either lane: a crossfade is made by
  // pulling one strip's edge onto its neighbour's.
  for (const o of SBE.clips) {
    if (String(o.id) === String(d.id) || sbeKind(o) !== 'video') continue;
    const ow = sbeClipAudio(o);
    marks.push(ow.film_start, sbeRound(ow.film_start + ow.len));
  }
  const anchor = (d.mode === 'trimR') ? d.fe0 : d.fs0;
  const want = sbeSnapToList(Math.max(0, anchor + dt), marks, tol,
                             sbeSnapEnabled(ev));
  const r = sbeAudioEdit(SBE.clips, d.id, d.mode, want);
  if (r.ok) SBE.clips = r.clips;
  sbePaint();
}

function sbeOnAudioUp(ev) {
  const k = SBE.kfDrag;
  SBE.kfDrag = null;
  if (k) {
    if (k.moved) {
      SBE.undo.push(k.before);
      if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
      SBE.redo.length = 0;
      SBE.dirty = true;
      sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
      sbeQueueSave();
    }
    sbePaint();
    return;
  }
  const d = SBE.audioDrag;
  SBE.audioDrag = null;
  if (!d) return;
  document.querySelectorAll('.sbe-aclip.is-drag').forEach(el => el.classList.remove('is-drag'));
  if (!d.moved && d.mode === 'lane') {
    const c0 = sbeById(SBE.clips, d.id);
    sbePaint();
    if (c0) {
      phosToast(sbeClipAudio(c0).coupled
        ? T('editor.this_sound_is_linked_to', 'This sound is linked to its picture at ') + sbeDriftLabel(sbeAudioDrift(c0))
          + T('editor.and_moves_with_it_press_2', ' and moves with it. Press Unlink sound on the bar above the tracks to slide it on its own')
          + T('editor.or_drag_it_up_or', ' — or drag it up or down to the other sound lane.')
        : T('editor.that_clip_s_sound_is_2', 'That clip\'s sound is linked to its picture. Press Unlink sound on the bar above the ')
          + T('editor.tracks_to_slide_it_under', 'tracks to slide it under the neighbour — or drag it up or down to the other sound lane.'),
        { duration: 6000 });
    }
    return;
  }
  if (!d.moved) { sbePaint(); return; }
  SBE.undo.push(d.before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

// WHICH LANE OF THE A1 BOX a pointer height is over: the top half is A, the
// bottom half B, clamped at both edges so a drag that strays over the picture
// or the music still means the nearer lane.
function sbeAudioLaneAtY(y) {
  const box = sbeEl('sbeAudioLane');
  if (!box) return 0;
  const r = box.getBoundingClientRect();
  if (!(r.height > 0)) return 0;
  return (sbeNum(y) - r.top) < r.height / 2 ? 1 : 2;
}

// "ALTERNATE SOUND LANES" — the one click that re-lays an existing timeline's
// clip sound A, B, A… without moving a picture or a sound. One undo step.
function sbeAlternateSel() {
  sbePopCloseAll('');
  const ok = sbeMutate(cs => sbeAlternateLanes(cs));
  if (ok) {
    phosToast(T('editor.clip_sound_now_alternates_between', 'Clip sound now alternates between lanes A and B — nothing moved in time. ')
              + T('editor.to_crossfade_two_shots_unlink', 'To crossfade two shots, unlink a sound, pull its edge under its neighbour on ')
              + T('editor.the_other_lane_and_fade', 'the other lane and fade both. Undo puts the lanes back.'),
              { kind: 'success', duration: 9000 });
  }
  sbeBlurControl();
}

// One clip's sound onto the named lane — the right-click menu's verb.
function sbeSoundLaneSet(id, lane) {
  sbePopCloseAll('');
  sbeMutate(cs => sbeSetSoundLane(cs, id, lane));
}

function sbeToggleAudioLink() {
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  const w = sbeClipAudio(c);
  const drift = sbeAudioDrift(c);
  const ids = sbeSelIds();
  if (ids.length > 1) {
    // THE PRIMARY'S STATE DECIDES FOR THE WHOLE SELECTION, for the same
    // reason Lock converges: the button's own label reads "Unlink sound", and
    // it has to mean that for every clip it was pressed over.
    const want = !w.linked;
    const ok = sbeMutateEach(ids, (cs, id) => sbeSetAudioLink(cs, id, want));
    if (ok) {
      phosToast(want
        ? ids.length + T('editor.strips_unlinked_each_one_now', ' strips unlinked — each one now drags and trims on ')
          + T('editor.its_own_under_its_own', 'its own, under its own picture.')
        : ids.length + T('editor.strips_re_linked_each_one', ' strips re-linked — each one travels with its picture ')
          + T('editor.again_keeping_whatever_offset_it', 'again, keeping whatever offset it had.'), { duration: 7000 });
    }
    return;
  }
  const ok = sbeMutate(cs => sbeSetAudioLink(cs, c.id, !w.linked));
  if (!ok) return;
  phosToast(w.linked
    ? T('editor.sound_unlinked_drag_the_strip', 'Sound unlinked — drag the strip under this clip to slide it, or pull ')
      + T('editor.either_end_the_picture_stays', 'either end. The picture stays where it is, and it stays draggable ')
      + T('editor.from_both_edges', 'from both edges.')
    : (Math.abs(drift) > SBE_SYNC_TOL
        ? T('editor.linked_at', 'Linked at ') + sbeDriftLabel(drift) + T('editor.the_sound_keeps_that', ' — the sound keeps that ')
          + T('editor.offset_and_now_travels_with', 'offset and now travels with the picture. Resync puts it back ')
          + T('editor.under_its_own_frame', 'under its own frame.')
        : T('editor.sound_re_linked_to_the', 'Sound re-linked to the picture.')), { duration: 7000 });
}

function sbeDeleteStripSel() {
  if (sbeTsDeleteSel(false)) return;
  const ids = sbeSelIds();
  if (!ids.length) return;
  if (ids.length > 1) {
    const ok = sbeMutateEach(ids, (cs, id) => sbeDeleteStrip(cs, id));
    if (ok) {
      phosToast(T('editor.sound_removed_from_the_selection', 'Sound removed from the selection — the pictures play silent ')
                + T('editor.and_none_of_them_moved', 'and none of them moved.'), { duration: 7000 });
    }
    return;
  }
  const c = sbeById(SBE.clips, ids[0]);
  if (!c) return;
  const ok = sbeMutate(cs => sbeDeleteStrip(cs, c.id));
  if (!ok) return;
  phosToast(T('editor.sound_removed_the_picture_plays', 'Sound removed — the picture plays silent and stays exactly where ')
            + T('editor.it_is_undo_brings_it', 'it is. Undo brings it back.'), { duration: 7000 });
}

function sbeToggleClipMute() {
  const ts = sbeTsSelIds();
  if (ts.length) {
    const f = sbeTsFind(SBE.tracks, String(SBE.sel).slice(4));
    const on = !(f && f.strip.muted === true);
    sbeTsMutateEach(ts, (tracks, id) => sbeTsSetStrip(tracks, id, { muted: on }));
    return;
  }
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  const on = !sbeClipMuted(c);
  const ids = sbeSelIds();
  if (ids.length > 1) {
    const ok = sbeMutateEach(ids, (cs, id) => sbeSetClipMute(cs, id, on));
    if (ok) {
      phosToast(on
        ? T('editor.the_selection_is_muted_their', 'The selection is muted — their own sound is off in the preview, ')
          + T('editor.the_render_and_the_export', 'the render and the export. The soundtrack is untouched.')
        : T('editor.the_selection_is_unmuted', 'The selection is unmuted.'), { duration: 6000 });
    }
    return;
  }
  const ok = sbeMutate(cs => sbeSetClipMute(cs, c.id, on));
  if (!ok) return;
  phosToast(on
    ? T('editor.clip_sound_muted_it_is', 'Clip sound muted — it is off in the preview, the render and the export. ')
      + T('editor.the_strip_stays_where_it', 'The strip stays where it is, and unmuting puts it back.')
    : T('editor.clip_sound_unmuted', 'Clip sound unmuted.'), { duration: 6000 });
}

// THE REMATCH, from the flag on either half, from the clip bar, or from the
// inspector. An explicit `id` is a click on one flag and means that strip
// alone; no id means the selection, which may be several.
function sbeResyncSel(id) {
  if (!id) {
    const ids = sbeSelIds().filter(x => {
      const c = sbeById(SBE.clips, x);
      return c && sbeClipAudio(c).split && !sbeAudioInSync(c);
    });
    if (ids.length > 1) {
      const ok = sbeMutateEach(ids, (cs, x) => sbeResyncAudio(cs, x));
      if (ok) {
        phosToast(ids.length + T('editor.strips_are_back_under_their', ' strips are back under their own pictures. ')
                  + T('editor.they_are_still_unlinked_so', 'They are still unlinked, so they can be moved again.'),
                  { duration: 6000 });
      }
      return;
    }
    if (ids.length === 1) id = ids[0];
  }
  const who = id || SBE.sel;
  const c = sbeById(SBE.clips, who);
  if (!c) return;
  SBE.sel = who;
  const was = sbeAudioDrift(c);
  const ok = sbeMutate(cs => sbeResyncAudio(cs, who));
  if (!ok) { sbePaint(); return; }
  phosToast(T('editor.sound_rematched_to_its_picture', 'Sound rematched to its picture — it was ') + sbeDriftLabel(was)
            + T('editor.out_it_is_still_unlinked', ' out. It is still unlinked, so it can be moved again.'),
            { duration: 6000 });
}

function sbePaintHead() {
  const el = sbeEl('sbeHead');
  if (el) el.style.left = sbePx(SBE.playhead).toFixed(1) + 'px';
  sbeFollow();
  sbeCbarPlayhead();
  const t = sbeEl('sbeTime');
  if (t) {
    const frames = sbeTimeMode() === 'frames';
    const fmt = frames ? (x) => sbeFmtTC(x, sbeFps()) : sbeFmtTime;
    t.innerHTML = escapeHtml(fmt(SBE.playhead)) +
      ' <span>/ ' + escapeHtml(fmt(sbeFilmDuration(SBE.clips))) + '</span>';
    t.title = frames
      ? 'HH:MM:SS:FF at ' + sbeFps() + T('editor.fps_click_for_seconds', ' fps. Click for seconds.')
      : T('editor.minutes_seconds_click_for_a', 'Minutes:seconds. Click for a frame timecode.');
  }
}

// ---------------------------------------------------------------------------
// THE POPOVER, once, for four menus
// ---------------------------------------------------------------------------
// Every menu on this screen holds the REAL controls — moved, not rebuilt — so
// an id the client already writes to keeps working wherever it now lives. The
// panel is `position: fixed` and measured against the anchor, which is the
// whole reason it can exist at all: an open menu must not push the workspace
// around, the same rule the notice surface has always followed.
// EVERY FIXED PANEL ON THIS SCREEN, in one list. It was written out twice —
// close-all and any-open — so the clip bar's overflow and the track's context
// menu would have been two more chances to add a panel that Escape and a
// click elsewhere could not shut.
const SBE_POPS = ['sbeFilmsMenu', 'sbeRenderMenu', 'sbeMoreMenu', 'sbeKeysPop', 'sbeMusicMenu',
                  'sbeCbarMenu', 'sbeCtxMenu', 'sbeSoundMenu', 'sbeBedPop'];

function sbePopToggle(id, anchorId) {
  const el = sbeEl(id);
  if (!el) return;
  const open = el.hidden;
  sbePopCloseAll(open ? id : '');
  if (!open) return;
  el.hidden = false;
  const a = sbeEl(anchorId);
  const r = a ? a.getBoundingClientRect() : null;
  const box = el.getBoundingClientRect();
  if (r) {
    // Right-aligned to the anchor, flipped up when there is no room below,
    // and clamped so a menu can never be opened off the edge of the window.
    let left = Math.min(window.innerWidth - box.width - 8,
                        Math.max(8, r.right - box.width));
    let top = r.bottom + 6;
    if (top + box.height > window.innerHeight - 8) {
      top = Math.max(8, r.top - box.height - 6);
    }
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }
  el.dataset.anchor = anchorId || '';
}

function sbePopCloseAll(except) {
  for (const id of SBE_POPS) {
    if (id === except) continue;
    const el = sbeEl(id);
    if (el && !el.hidden) el.hidden = true;
  }
}

// A menu closes when you click away from it, and when you press Escape —
// except that Escape already closes the DOCUMENT here, so an open menu eats
// the first press and the second one leaves, which is the order every other
// application uses.
function sbePopGlobal(ev) {
  if (ev.target && ev.target.closest
      && (ev.target.closest('.sbe-pop') || ev.target.closest('[aria-haspopup]'))) return;
  sbePopCloseAll('');
}

function sbePopAnyOpen() {
  for (const id of SBE_POPS) {
    const el = sbeEl(id);
    if (el && !el.hidden) return true;
  }
  return false;
}

// The two lane heads that carry a fact rather than a label: how much picture
// there is, and how much of the sound has been pulled off it.
function sbePaintHeads() {
  const pic = sbeEl('sbeHeadPic');
  if (pic) {
    const n = SBE.clips.length;
    pic.textContent = n
      ? n + ' clip' + (n === 1 ? '' : 's') + ' · ' + sbeFmtTime(sbeFilmDuration(SBE.clips))
      : 'empty';
  }
  const aud = sbeEl('sbeHeadAud');
  if (aud) {
    let split = 0, muted = 0;
    for (const c of SBE.clips) {
      if (sbeKind(c) !== 'video') continue;
      if (sbeClipAudio(c).split) split++;
      if (sbeClipMuted(c)) muted++;
    }
    const bits = [];
    if (split) bits.push(split + ' unlinked');
    if (muted) bits.push(muted + ' muted');
    aud.textContent = bits.length ? bits.join(' · ') : T('editor.linked_to_the_picture', 'linked to the picture');
    aud.classList.toggle('is-live', split > 0);
  }
  // THE SOUND AREA'S OWN CONTROL, on the head of the area it acts on — the
  // same place and the same 18px square the soundtrack's ▾ already uses.
  const sz = sbeEl('sbeAudioSize');
  if (sz) {
    const small = sbeAudioSmall();
    const hint = (typeof shortcutHint === 'function')
      ? shortcutHint('editor.soundMode') : '';
    sz.textContent = small ? '▸' : '▾';
    sz.setAttribute('aria-expanded', small ? 'false' : 'true');
    sz.title = (small
      ? T('editor.sound_mode_a1_a2_and', 'Sound mode — A1, A2 and every audio track at full height, the picture small')
      : T('editor.picture_mode_the_sound_lanes', 'Picture mode — the sound lanes become thin strips and the picture gets the height'))
      + '.' + hint;
  }
}

// The legend is painted rather than written into the markup so there is one
// copy of it — see sbeKeysLegend.
function sbePaintKeys() {
  const el = sbeEl('sbeKeys');
  if (el && !el._done) { el.innerHTML = sbeKeysLegend(); el._done = 1; }
}

// ---------------------------------------------------------------------------
// THE CLIP BAR
// ---------------------------------------------------------------------------
// ONE TABLE, THREE CONSUMERS. The bar above the tracks, the overflow panel it
// spills into at narrow widths, and the right-click menu on the track all say
// the same words about the same state, because they all read this. The
// alternative — three sets of labels — is three chances for one of them to go
// on offering a verb the model has stopped accepting, which is the defect the
// inspector kept producing by hiding a control instead of explaining it.
//
// A DISABLED BUTTON IS A TEACHER. Every row that cannot fire carries a `why`
// that says what would have to be true, because that is the sentence the
// inspector could never carry: it dropped the button, and a control that is
// not on screen reads as a feature that does not exist. "Delete sound" was
// invisible on every linked clip, which is every clip, until you happened to
// unlink one.
// WHY SPLIT CANNOT FIRE, or '' when it can. Its own function because it is
// the one row on the bar whose state follows the PLAYHEAD rather than the
// selection — the selection has nothing to do with it, the same as in every
// NLE — and the playhead moves without a full `sbePaint`, on every frame of
// playback and every pixel of a scrub. So two callers share this: the full
// paint, and the cheap per-frame refresh below.
function sbeSplitWhy() {
  // With sounds on an audio track selected, Split cuts THEM — the blade goes
  // where the selection is, the way every NLE targets a selected clip.
  const ts = sbeTsSelIds();
  if (ts.length) return sbeTsSplitWhy(ts);
  const under = sbeClipAt(SBE.clips, SBE.playhead);
  if (!under) {
    return T('editor.put_the_playhead_over_a', 'Put the playhead over a shot first — this cuts whatever is under ')
         + T('editor.it_into_two', 'it into two.') + sbeKeyHint('editor.split');
  }
  if (under.locked) {
    return T('editor.the_shot_under_the_playhead', 'The shot under the playhead is locked to its place. Unlock it to ')
         + T('editor.cut_it', 'cut it.');
  }
  const off = SBE.playhead - sbeNum(under.film_start);
  if (off < SBE_MIN_CLIP || sbeLen(under) - off < SBE_MIN_CLIP) {
    return T('editor.the_playhead_is_right_on', 'The playhead is right on a cut — move it into the middle of a ')
         + T('editor.shot_to_split_it', 'shot to split it.') + sbeKeyHint('editor.split');
  }
  return '';
}

// THE ONE BUTTON THAT HAS TO KEEP UP WITH THE PLAYHEAD. `sbeSeek` and the
// playback loop repaint the head and the time and deliberately NOT the rest of
// the screen, which is why Split sat greyed out over the middle of a shot the
// scrub had just landed in — the stale state lasted until the next real edit.
// One element, one comparison, no layout read: safe to call per frame.
function sbeCbarPlayhead() {
  const el = sbeEl('sbeCbSplit');
  if (!el) return;
  const why = sbeSplitWhy();
  // Keep the name line sbePaintCbar puts first: the row is icons only, and
  // every scrub used to replace "Split" + its consequence with bare text.
  const body = why || (sbeTsSelIds().length ? SBE_TS_SPLIT_TITLE : SBE_SPLIT_TITLE);
  const name = el.getAttribute('aria-label') || '';
  const want = name ? name + '\n' + body : body;
  if (el.title !== want) el.title = want;
  if (el.disabled !== !!why) el.disabled = !!why;
}

const SBE_SPLIT_TITLE = T('editor.cuts_the_shot_under_the', 'Cuts the shot under the playhead into two at the ')
  + T('editor.playhead_nothing_moves_and_nothing', 'playhead. Nothing moves and nothing is lost.') + sbeKeyHint('editor.split');
const SBE_TS_SPLIT_TITLE = T('editor.cuts_the_selected_sound_into', 'Cuts the selected sound into two at the playhead. ')
  + 'Nothing moves; its fades and level points stay where they were.' + sbeKeyHint('editor.split');

// DUPLICATE, READ FOR WHATEVER KIND OF SOUND IS SELECTED. The owner: "the
// duplicate button is disabled when you're touching the sound/music area." The
// A2 bed had no clip id, so the selection was empty and the button grey; an A1
// strip duplicated the SHOT. Both now copy the SOUND onto an audio track.
function sbeSoundLaneSel() {
  const c = sbeById(SBE.clips, SBE.sel);
  return !!(c && SBE.selLane && String(SBE.selLane) === String(c.id)
            && sbeSelCount() === 1);
}

function sbeCbarDupRow(n, many, c, noSel) {
  const hint = sbeKeyHint('editor.duplicate');
  const row = { id: 'sbeCbDup', act: 'sbeDuplicateSel()', label: T('editor.duplicate', 'Duplicate') };
  if (SBE.sel === '@music') {
    const r = sbeTsFromBed(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
    return Object.assign(row, { why: r.why || '',
      title: T('editor.copies_the_soundtrack_onto_an', 'Copies the soundtrack onto an audio track, right after itself — A2 ')
             + T('editor.holds_one_strip_so_the', 'holds one strip, so the copy lands on the first audio track with ')
             + T('editor.room_there_or_on_a', 'room there, or on a new one.') + hint });
  }
  if (c && sbeSoundLaneSel()) {
    const r = sbeTsFromClip(c);
    return Object.assign(row, { why: r.why || '',
      title: T('editor.copies_this_clip_s_sound', 'Copies this clip\'s sound onto an audio track, right after itself — ')
             + T('editor.the_shot_is_not_copied', 'the shot is not copied. It lands on the first audio track with room ')
             + T('editor.there_or_on_a_new', 'there, or on a new one.') + hint });
  }
  return Object.assign(row, { why: n ? '' : noSel,
    title: (many ? T('editor.each_selected_shot_again_right', 'Each selected shot again, right behind itself')
                 : T('editor.the_same_shot_again_right', 'The same shot again, right after this one'))
           + T('editor.window_speed_fades_and_grade', ' — window, speed, fades and grade included. Everything after ')
           + T('editor.it_slides', 'it slides.') + hint });
}

// WHY SPLIT CANNOT CUT the selected track sounds, or '' when it can.
function sbeTsSplitWhy(ids) {
  let locked = false;
  for (const id of ids || []) {
    const f = sbeTsFind(SBE.tracks, id);
    if (!f) continue;
    const w = sbeTsWindow(f.strip);
    const off = SBE.playhead - w.film_start;
    if (off >= SBE_TRACK_STRIP_MIN && w.len - off >= SBE_TRACK_STRIP_MIN) {
      if (f.strip.locked === true) locked = true; else return '';
    }
  }
  return locked
    ? T('editor.the_sound_under_the_playhead', 'The sound under the playhead is locked. Unlock it to cut it.')
    : T('editor.put_the_playhead_inside_the', 'Put the playhead inside the selected sound first — Split cuts it there.')
      + sbeKeyHint('editor.split');
}

// THE CLIP BAR FOR SOUNDS ON AN AUDIO TRACK. The same ten buttons in the same
// places, saying what each one does to a sound. Link and Resync stay grey and
// say why: a strip on a track has no picture to be linked to.
function sbeCbarTsModel(ids) {
  const n = ids.length;
  const many = n > 1;
  const f = sbeTsFind(SBE.tracks, String(SBE.sel).slice(4)) || sbeTsFind(SBE.tracks, ids[0]);
  const s = f.strip;
  const some = many ? ('all ' + n + ' sounds') : T('editor.this_sound', 'this sound');
  const noPic = T('editor.a_sound_on_an_audio_2', 'A sound on an audio track has no picture of its own — Link, Unlink and ')
              + T('editor.resync_are_for_a_clip', 'Resync are for a clip\'s sound on A1.');
  const pts = ids.reduce((a, id) => {
    const g = sbeTsFind(SBE.tracks, id);
    return a + (g ? sbeAfx(g.strip, sbeTsWindow(g.strip).len).points.length : 0);
  }, 0);
  const rows = [
    { id: 'sbeCbSplit', act: 'sbeSplitHere()', label: T('editor.split', 'Split'), why: sbeTsSplitWhy(ids),
      title: SBE_TS_SPLIT_TITLE },
    { id: 'sbeCbLift', act: 'sbeLiftSelected()', label: T('editor.lift', 'Lift'), why: '',
      title: T('editor.takes', 'Takes ') + some + T('editor.off_its_track_and_leaves', ' off its track and leaves the silence, so nothing after ')
             + T('editor.it_moves', 'it moves.') + sbeKeyHint('editor.lift') },
    { id: 'sbeCbRipple', act: 'sbeRippleSelected()', label: T('editor.ripple_delete', 'Ripple delete'), why: '',
      title: T('editor.takes', 'Takes ') + some + T('editor.off_and_closes_the_gap', ' off and closes the gap on that track — the sounds after ')
             + T('editor.it_on_the_same_track', 'it on the same track slide earlier. The picture and the other tracks do ')
             + T('editor.not_move', 'not move.') + sbeKeyHint('editor.ripple') },
    { id: 'sbeCbDup', act: 'sbeDuplicateSel()', label: T('editor.duplicate', 'Duplicate'), why: '',
      title: (many ? T('editor.each_selected_sound_again_right', 'Each selected sound again, right after itself')
                   : T('editor.the_same_sound_again_right', 'The same sound again, right after itself'))
             + T('editor.on_its_own_track_or', ' on its own track — or at the next free spot on it. Trim, level, fades ')
             + T('editor.and_points_included', 'and points included.') + sbeKeyHint('editor.duplicate') },
    { id: 'sbeCbLink', act: 'sbeToggleAudioLink()', icon: '#ic-unlink',
      label: T('editor.unlink_sound', 'Unlink sound'), why: noPic, title: noPic },
    { id: 'sbeCbResync', act: 'sbeResyncSel()', label: T('editor.resync_sound', 'Resync sound'), why: noPic,
      title: noPic },
    { id: 'sbeCbMute', act: 'sbeToggleClipMute()',
      icon: s.muted === true ? '#ic-sound' : '#ic-mute',
      label: s.muted === true ? T('editor.unmute_sound', 'Unmute sound') : T('editor.mute_sound', 'Mute sound'), on: s.muted === true, why: '',
      title: s.muted === true
        ? T('editor.lets', 'Lets ') + some + T('editor.play_again', ' play again.')
        : T('editor.switches', 'Switches ') + some + T('editor.off_in_the_preview_the', ' off — in the preview, the render and the export. The ')
          + T('editor.strip_stays_where_it_is', 'strip stays where it is.') },
    { id: 'sbeCbDelSound', act: 'sbeDeleteStripSel()', label: T('editor.delete_sound', 'Delete sound'), why: '',
      title: T('editor.removes', 'Removes ') + some + T('editor.from_its_track_nothing_else', ' from its track. Nothing else moves. Undo brings it ')
             + 'back.' },
    { id: 'sbeCbPoints', act: 'sbeClearPoints()', label: T('editor.clear_points', 'Clear points'),
      why: pts ? '' : T('editor.this_sound_has_no_level', 'This sound has no level anchors on it. Click the yellow line on ')
                      + T('editor.the_strip_or_double_click', 'the strip — or double-click the strip — to put one down.'),
      title: T('editor.deletes_the_level_anchors_the', 'Deletes the level anchors — the dots on the yellow line — from ')
             + (many ? T('editor.every_selected_sound', 'every selected sound') : T('editor.this_sound', 'this sound')) + T('editor.the_corner_fades_are', '. The corner fades are ')
             + T('editor.not_points_and_are_left', 'not points and are left alone.') },
    { id: 'sbeCbLock', act: 'sbeToggleLock()',
      icon: s.locked === true ? '#ic-unlock' : '#ic-lock',
      label: s.locked === true ? T('editor.unlock', 'Unlock') : T('editor.lock', 'Lock'), on: s.locked === true, why: '',
      title: s.locked === true
        ? T('editor.lets', 'Lets ') + some + T('editor.move_and_trim_again', ' move and trim again.')
        : T('editor.pins', 'Pins ') + some + T('editor.to_its_place_it_cannot', ' to its place — it cannot be dragged, trimmed or shaped ')
          + T('editor.until_it_is_unlocked', 'until it is unlocked.') },
    { id: 'sbeCbFaceFix', act: 'sbeFaceFixSel()', label: T('editor.face_fix_2', 'Face Fix ×2'),
      why: T('editor.a_sound_has_no_picture', 'A sound has no picture to upscale — select a clip on the picture lane.'),
      title: T('editor.a_sound_has_no_picture', 'A sound has no picture to upscale — select a clip on the picture lane.') },
    { id: 'sbeCbGrade', act: 'sbeGradeOpen()', label: T('grade.action', 'Grade'),
      why: T('grade.no_picture', 'A sound has no picture to grade. Select a clip on the picture lane.'), title: '' },
  ];
  const name = s.title || String(s.path || '').split('/').pop() || 'sound';
  return { rows: rows, count: n, many: many,
           who: many ? (n + T('editor.sounds_selected', ' sounds selected')) : (sbeNiceName(name) + ' · ' + sbeTrackLabel(f.ti)),
           whoWhy: T('editor.sounds_on_audio_tracks_shift', 'Sounds on audio tracks. Shift-click or ⌘-click a second strip to ')
                   + 'add it; click a shot to go back to the picture.' };
}

function sbeCbarModel() {
  const tsIds = sbeTsSelIds();
  if (tsIds.length) return sbeCbarTsModel(tsIds);
  const ids = sbeSelIds();
  const n = ids.length;
  const many = n > 1;
  const c = sbeById(SBE.clips, SBE.sel);
  const kind = c ? sbeKind(c) : '';
  const vid = !!c && kind === 'video';
  const w = c ? sbeClipAudio(c) : null;
  const track = vid && c.has_audio !== false;
  const split = !!(vid && w && w.split);
  const drift = c ? sbeAudioDrift(c) : 0;
  const pts = (c && w) ? sbeAfx(c, w.len).points.length : 0;
  const some = many ? ('all ' + n + ' shots') : T('editor.this_shot', 'this shot');
  const splitWhy = sbeSplitWhy();
  const pick = T('editor.click_a_shot_on_the', 'Click a shot on the track. Shift-click a second one to take ')
             + T('editor.the_range_between_them_click', 'the range between them, ⌘-click to add or drop one.');
  const noSel = (!n && SBE.sel === '@music')
    ? T('editor.the_soundtrack_on_a2_is', 'The soundtrack on A2 is selected, not a shot — its file, mode and level ')
      + T('editor.are_on_the_a2_head', 'are on the A2 head, and Duplicate copies it onto an audio track. ') + pick
    : (!n && SBE.ovSel) ? T('editor.a_title_or_card_is', 'A title or card is selected, not a shot ')
                  + T('editor.its_own_controls_are_in', '— its own controls are in the Inspector (⌘I), and ')
                  + T('editor.removes_it', '⌫ removes it. ') + pick
              : ((!n && SBE.txSel) ? T('editor.a_cut_is_selected_not', 'A cut is selected, not a shot — set its ')
                  + T('editor.transition_in_the_inspector_i', 'transition in the Inspector (⌘I). ') + pick
                 : pick);
  const rows = [
    { id: 'sbeCbSplit', act: 'sbeSplitHere()', label: T('editor.split', 'Split'),
      why: splitWhy,
      title: SBE_SPLIT_TITLE },
    { id: 'sbeCbLift', act: 'sbeLiftSelected()', label: T('editor.lift', 'Lift'),
      why: n ? '' : noSel,
      title: T('editor.takes', 'Takes ') + some + T('editor.out_and_leaves_the_hole', ' out and LEAVES the hole, so nothing after ')
             + T('editor.it_moves', 'it moves.') + sbeKeyHint('editor.lift') },
    { id: 'sbeCbRipple', act: 'sbeRippleSelected()', label: T('editor.ripple_delete', 'Ripple delete'),
      why: n ? '' : noSel,
      title: T('editor.takes', 'Takes ') + some + T('editor.out_and_closes_the_gap', ' out and CLOSES the gap — everything after ')
             + T('editor.slides_earlier_and_the_film', 'slides earlier and the film gets shorter.') + sbeKeyHint('editor.ripple') },
    sbeCbarDupRow(n, many, c, noSel),
    // THE SOUND GROUP. Link and Resync are adjacent on purpose: the thing
    // that is hard to hold in your head is the difference between them, and
    // side by side both tooltips can say it.
    { id: 'sbeCbLink', act: 'sbeToggleAudioLink()',
      icon: (split && !w.linked) ? '#ic-link' : '#ic-unlink',
      label: !vid ? T('editor.unlink_sound', 'Unlink sound')
             : (w.linked ? T('editor.unlink_sound', 'Unlink sound')
                : (sbeAudioIsThePicture(c) ? T('editor.re_link_sound', 'Re-link sound') : T('editor.link_sound', 'Link sound'))),
      why: !n ? noSel : (!vid ? T('editor.only_a_video_clip_has_6', 'Only a video clip has sound of its own — a ')
                                + T('editor.still_and_a_black_slug', 'still and a black slug have none to unlink.')
                         : ''),
      title: (w && w.linked)
        ? 'Frees ' + (many ? 'their' : T('editor.this_clip_s', 'this clip\'s')) + T('editor.sound_from_the', ' sound from the ')
          + T('editor.picture_so_you_can_slide', 'picture so you can slide it under the shot before or after — the ')
          + T('editor.j_cut_and_the_l', 'J-cut and the L-cut. The picture does not move.') + sbeKeyHint('editor.link')
        : ((c && sbeAudioIsThePicture(c))
           ? T('editor.puts_the_sound_back_under', 'Puts the sound back under its own picture and keeps the two ')
             + T('editor.together_from_here', 'together from here.') + sbeKeyHint('editor.link')
           : T('editor.keeps_the', 'Keeps the ') + sbeDriftLabel(drift) + T('editor.offset_you_made_and', ' offset you made and ')
             + T('editor.makes_the_pair_travel_together', 'makes the pair travel together from here. Resync is the ')
             + T('editor.button_that_puts_it_back', 'button that puts it back under its own frame.') + sbeKeyHint('editor.link')) },
    { id: 'sbeCbResync', act: 'sbeResyncSel()', label: T('editor.resync_sound', 'Resync sound'),
      why: !n ? noSel
           : (!split ? (w && w.linked
                        ? T('editor.this_sound_travels_with_its_2', 'This sound travels with its picture, so it cannot ')
                          + T('editor.be_out_of_sync_unlink', 'be out of sync. Unlink it first.')
                        : T('editor.this_clip_has_no_sound_3', 'This clip has no sound of its own.'))
              : (sbeAudioInSync(c)
                 ? T('editor.the_sound_is_already_under', 'The sound is already under its own picture.') : '')),
      title: T('editor.slides_the_sound_back_to', 'Slides the sound back to where its own picture plays it — it is ')
             + sbeDriftLabel(drift) + T('editor.out_the_trim_you_gave', ' out. The trim you gave it is kept and ')
             + T('editor.it_stays_unlinked_so_it', 'it stays unlinked, so it can be moved again.') + sbeKeyHint('editor.resync') },
    { id: 'sbeCbMute', act: 'sbeToggleClipMute()',
      icon: (c && sbeClipMuted(c)) ? '#ic-sound' : '#ic-mute',
      label: (c && sbeClipMuted(c)) ? T('editor.unmute_sound', 'Unmute sound') : T('editor.mute_sound', 'Mute sound'),
      on: !!(c && sbeClipMuted(c)),
      why: !n ? noSel : (!track ? T('editor.this_clip_has_no_sound_4', 'This clip has no sound of its own to ')
                                  + T('editor.switch_off', 'switch off.') : ''),
      title: (c && sbeClipMuted(c))
        ? T('editor.lets', 'Lets ') + (many ? 'their' : T('editor.this_clip_s', 'this clip\'s')) + T('editor.own_sound_play', ' own sound play ')
          + 'again.'
        : T('editor.switches', 'Switches ') + (many ? 'their' : T('editor.this_clip_s', 'this clip\'s')) + T('editor.own_sound_off', ' own sound off — ')
          + T('editor.in_the_preview_the_render', 'in the preview, the render and the export. The strip stays where ')
          + T('editor.it_is_and_the_soundtrack', 'it is and the soundtrack is not affected.') },
    { id: 'sbeCbDelSound', act: 'sbeDeleteStripSel()', label: T('editor.delete_sound', 'Delete sound'),
      why: !n ? noSel
           : (!split ? T('editor.unlink_the_sound_first_on', 'Unlink the sound first. On a clip whose sound is ')
                       + T('editor.still_attached_to_its_picture', 'still attached to its picture, removing it and ')
                       + T('editor.muting_it_would_be_the', 'muting it would be the same button twice.') : ''),
      title: T('editor.removes', 'Removes ') + (many ? 'their' : T('editor.this_clip_s', 'this clip\'s')) + T('editor.sound_the', ' sound. The ')
             + T('editor.picture_keeps_playing_silent_and', 'picture keeps playing, silent, and does not move. Undo brings ')
             + T('editor.it_back', 'it back.') },
    { id: 'sbeCbPoints', act: 'sbeClearPoints()', label: T('editor.clear_points', 'Clear points'),
      why: !n ? noSel
           : (!pts ? T('editor.this_sound_has_no_level_2', 'This sound has no level anchors on it. Click the yellow ')
                     + T('editor.line_on_a_strip_or', 'line on a strip — or double-click the strip — to put ')
                     + T('editor.one_down', 'one down.') : ''),
      title: T('editor.deletes_the_level_anchors_the', 'Deletes the level anchors — the dots on the yellow line — from ')
             + (many ? T('editor.every_selected_strip', 'every selected strip') : T('editor.this_strip', 'this strip')) + '. The corner '
             + T('editor.fades_are_not_points_and', 'fades are not points and are left alone.') },
    { id: 'sbeCbLock', act: 'sbeToggleLock()',
      icon: (c && c.locked) ? '#ic-unlock' : '#ic-lock',
      label: (c && c.locked) ? T('editor.unlock', 'Unlock') : T('editor.lock', 'Lock'),
      on: !!(c && c.locked),
      why: n ? '' : noSel,
      title: (c && c.locked)
        ? T('editor.lets', 'Lets ') + some + T('editor.move_and_trim_again', ' move and trim again.')
        : T('editor.pins', 'Pins ') + some + T('editor.to_its_place_on_the', ' to its place on the film — everything else ')
          + T('editor.flows_around_it_and_it', 'flows around it, and it cannot be dragged or trimmed until it ')
          + T('editor.is_unlocked', 'is unlocked.') },
    // UPSCALE & FACE FIX, on the clip itself. Queues the face-safe 2× of the
    // clip's file; the timeline is not touched until the person says so.
    // Short label on the bar (the full name did not fit at 1512 px and fell
    // into More); the tooltip and the right-click menu carry the full name.
    { id: 'sbeCbFaceFix', act: 'sbeFaceFixSel()', label: T('editor.face_fix_2', 'Face Fix ×2'), menuLabel: T('editor.upscale_face_fix', 'Upscale & Face Fix'),
      why: !n ? noSel
           : (many ? T('editor.pick_one_clip_each_fix', 'Pick one clip — each fix is its own render.')
              : (!vid ? T('editor.only_a_video_clip_can', 'Only a video clip can be upscaled — a still or a black ')
                        + T('editor.slug_has_no_frames_to', 'slug has no frames to fix.')
                 : (isUpscaledPath(c && c.path) ? T('editor.this_clip_is_already_upscaled', 'This clip is already upscaled.') : ''))),
      title: T('editor.upscale_face_fix_renders_this', 'Upscale & Face Fix — renders this clip again at twice the size with LTX-2.5 detail, ')
             + T('editor.keeping_the_face_and_the', 'keeping the face and the sound. It runs in the queue; when it ')
             + T('editor.lands_a_line_above_the', 'lands, a line above the timeline offers to swap it in — same ')
             + T('editor.cut_same_in_and_out', 'cut, same in and out points. The original file is not changed.') },
    // FILM-53: Retake was reachable only from the Inspector's Advanced
    // block — rare, but not THAT rare, and a right-click was the more
    // natural reach for it. Same verb, same dialog; now on the clip bar and
    // in the menu too.
    { id: 'sbeCbRetake', act: 'sbeRetakeSel()', label: T('editor.retake', 'Retake'),
      why: !n ? noSel
           : (many ? T('editor.pick_one_clip_each_retake', 'Pick one clip — each retake is its own render.')
              : (!vid || !sbeShotForClip(c) ? T('editor.only_a_clip_that_came', 'Only a clip that came from a storyboard shot ')
                                              + T('editor.can_be_retaken_it_has', 'can be retaken — it has no prompt to start from.')
                 : '')),
      title: T('editor.renders_a_new_take_of', 'Renders a new take of this shot — same character, a new seed, the prompt to edit. ')
             + T('editor.when_it_lands_you_choose', 'When it lands you choose whether it replaces this clip.') },
    // The full color page for this shot. The graded copy comes back into the same place on the timeline.
    { id: 'sbeCbGrade', act: 'sbeGradeOpen()', label: T('grade.action', 'Grade'), menuLabel: T('grade.this_shot', 'Grade this shot'),
      why: !n ? noSel
           : (many ? T('grade.pick_one', 'Pick one clip. Each shot is graded on its own.')
              : (!vid ? T('grade.only_video', 'Only a video clip can be graded.') : '')),
      title: T('grade.bar_title', 'Opens this shot in Grade. When you export it, one press puts the graded copy in its place: same cut, same timings.') },
    // FILM-08: "Replace with…" picks the newest rendered alternate for the
    // SAME hole this clip sits in — not any alternate anywhere, which would
    // need a picker this menu has no room for; the unplaced list's own
    // "Swap in" button is that picker.
    { id: 'sbeCbReplace', act: 'sbeReplaceSelWithAlt()', label: T('editor.replace_with', 'Replace with…'),
      why: !n ? noSel
           : (many ? T('editor.pick_one_clip', 'Pick one clip.')
              : (!vid ? T('editor.only_a_video_clip_can_2', 'Only a video clip can be replaced.')
                 : (!sbeAltForClip(c) ? T('editor.no_rendered_alternate_for_this', 'No rendered alternate for this shot is waiting — drag ')
                                        + T('editor.one_from_the_media_pool', 'one from the media pool, or ⌥-drop it onto this clip.')
                    : ''))),
      title: T('editor.swaps_in_the_newest_rendered', 'Swaps in the newest rendered alternate for this shot. Keeps the slot, the trim, ')
             + T('editor.adjustments_and_transitions_only_the', 'adjustments and transitions — only the picture changes.') },
  ];
  // The one readout that makes the rest of the row legible.
  // A SOUND IS NAMED AS A SOUND, so "Duplicate" beside it reads as copying
  // the sound: the A2 bed, or the A1 strip of the clip that was clicked.
  let who = T('editor.nothing_selected', 'Nothing selected');
  if (SBE.sel === '@music') who = T('editor.soundtrack_a2', 'Soundtrack (A2)');
  else if (c && sbeSoundLaneSel()) {
    who = T('editor.sound_of', 'Sound of ') + sbeNiceName(c.title || String(c.path || '').split('/').pop() || 'clip');
  } else if (many) who = n + T('editor.clips_selected', ' clips selected');
  else if (c) {
    who = (kind === 'slug') ? T('editor.black', 'Black')
      : sbeNiceName(c.title || String(c.path || '').split('/').pop() || 'clip');
  } else if (SBE.ovSel) who = T('editor.title_or_card_selected', 'Title or card selected');
  else if (SBE.txSel) who = T('editor.cut_selected', 'Cut selected');
  return { rows: rows, who: who, count: n, many: many, whoWhy: noSel };
}

// Apply the table to the row. Labels, tooltips, icons and the disabled state
// — and nothing is added or removed, which is what lets the overflow below
// move these very elements around without any of them losing a handler.
function sbePaintCbar() {
  const bar = sbeEl('sbeCbar');
  if (!bar) return;
  const m = sbeCbarModel();
  const who = sbeEl('sbeCbarWho');
  if (who) {
    who.textContent = m.who;
    who.title = m.whoWhy;
    who.classList.toggle('is-many', m.many);
  }
  for (const r of m.rows) {
    const el = sbeEl(r.id);
    if (!el) continue;
    const lab = el.querySelector('b');
    if (lab && lab.textContent !== r.label) lab.textContent = r.label;
    el.disabled = !!r.why;
    el.title = r.why || r.title;
    // ICONS ONLY on the row, so the tooltip leads with the name.
    el.title = r.label + '\n' + el.title;
    el.setAttribute('aria-label', r.label);
    el.classList.toggle('is-on', !!r.on);
    if (r.icon) {
      const use = el.querySelector('use');
      if (use && use.getAttribute('href') !== r.icon) {
        use.setAttribute('href', r.icon);
      }
    }
  }
  sbeCbarFit();
}

// The row's own order, stamped once, so a button that has been in the
// overflow can be put back exactly where it came from. Without it the bar
// slowly re-orders itself every time the pane is resized.
function sbeCbarStamp(bar) {
  if (bar.dataset.stamped) return;
  let i = 0;
  for (const kid of Array.prototype.slice.call(bar.children)) {
    kid.dataset.ord = String(i++);
  }
  bar.dataset.stamped = '1';
}

// OVERFLOW, NOT WRAP. `flex-wrap` would answer a narrow pane by growing a
// second row, and a second row pushes the tracks down the column — which
// sbeFitMonitors then pays for out of the PICTURE, the one thing this screen
// is for. So the bar measures itself and moves its tail into #sbeCbarMenu,
// last button first, until what is left fits. Everything comes home when the
// pane is widened: there is one copy of every control, never two.
//
// MEASURED, NOT GUESSED: the labels are words, the words change with the
// state (Unlink → Link), and the pane's own width is a drag handle, so the
// only number worth trusting is the one the browser just laid out. Gated on a
// signature of that number and those words, because sbePaint runs on every
// frame of a drag and of playback, and a forced reflow per frame is a
// stutter.
function sbeCbarFit(force) {
  const bar = sbeEl('sbeCbar');
  const pop = sbeEl('sbeCbarMenu');
  const more = sbeEl('sbeCbMoreBtn');
  if (!bar || !pop || !more) return;
  if (!bar.clientWidth) return;               // the timeline is not on screen
  sbeCbarStamp(bar);
  const verbs = Array.prototype.slice.call(bar.children)
    .concat(Array.prototype.slice.call(pop.children))
    .filter(k => k.classList && k.classList.contains('sbe-cbar-btn')
                 && k !== more)
    .sort((a, b) => sbeNum(a.dataset.ord) - sbeNum(b.dataset.ord));
  const sig = bar.clientWidth + '|' + verbs.map(v => v.textContent).join(',');
  if (!force && bar.dataset.fit === sig) return;
  bar.dataset.fit = sig;
  // Home first, in the stamped order, so the measurement below is of the
  // whole row and not of whatever was left after the last pass.
  const home = Array.prototype.slice.call(bar.children)
    .concat(Array.prototype.slice.call(pop.children))
    .sort((a, b) => sbeNum(a.dataset.ord) - sbeNum(b.dataset.ord));
  for (const kid of home) bar.appendChild(kid);
  more.hidden = true;
  if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
    // Below the stacking breakpoint the page is the scroller, there is no
    // column height to protect, and the CSS lets the bar wrap. Nothing to do.
    return;
  }
  // The overflow button has to be paid for out of the row before anything is
  // measured against it, or the last verb moves in and then does not fit.
  const spill = [];
  for (let guard = verbs.length; guard > 0; guard--) {
    if (bar.scrollWidth <= bar.clientWidth + 1) break;
    const last = verbs.pop();
    if (!last) break;
    spill.unshift(last);
    more.hidden = false;
    pop.insertBefore(last, pop.firstChild);
  }
  if (!spill.length) {
    more.hidden = true;
    if (!pop.hidden) sbePopCloseAll('');
  }
  // A GROUP DIVIDER WITH NOTHING LEFT AFTER IT is a hairline floating at the
  // end of the row. Hidden rather than removed, so homing puts it back.
  const kids = Array.prototype.slice.call(bar.children);
  for (let i = 0; i < kids.length; i++) {
    if (!kids[i].classList.contains('sbe-cbar-sep')) continue;
    let live = false;
    for (let j = i + 1; j < kids.length; j++) {
      if (kids[j].classList.contains('sbe-cbar-btn') && kids[j] !== more) {
        live = true; break;
      }
    }
    kids[i].hidden = !live;
  }
}

// ---------------------------------------------------------------------------
// RIGHT-CLICK ON THE TRACK
// ---------------------------------------------------------------------------
// The second place every editor's hand goes, and this timeline answered it
// with the browser's own menu. Items are written for whatever is UNDER the
// pointer: a shot gets the clip bar's verbs (the enabled ones, from the same
// table, so nothing can drift), and a hole gets the only two things a hole
// can be asked — close it, or fill it with a new shot.
function sbeCtxOpen(ev) {
  const menu = sbeEl('sbeCtxMenu');
  if (!menu) return;
  const gap = ev.target.closest ? ev.target.closest('.sbe-gap') : null;
  const blk = ev.target.closest ? ev.target.closest('.sbe-clip') : null;
  const tsb = ev.target.closest ? ev.target.closest('.sbe-tstrip') : null;
  const ablk = (ev.target.closest && ev.target.closest('#sbeAudioLane'))
    ? ev.target.closest('.sbe-aclip') : null;
  if (!gap && !blk && !tsb && !ablk) return;
  ev.preventDefault();
  sbePopCloseAll('');
  let html = '';
  if (gap) {
    const at = sbeNum(gap.dataset.gapStart);
    const dur = sbeNum(gap.dataset.gapDur);
    html = '<div class="sbe-ctx-h">Hole · ' + escapeHtml(dur.toFixed(2)) + 's</div>'
      + '<button type="button" class="sbe-cbar-btn" onclick="sbeCloseGapAt('
      + (at + dur / 2).toFixed(4) + ')" title="Slides everything after the '
      + T('editor.hole_earlier_by', 'hole earlier by ') + escapeHtml(dur.toFixed(2)) + T('editor.s_so_the_film', 's, so the film ')
      + 'gets that much shorter.">Close this hole</button>'
      + '<button type="button" class="sbe-cbar-btn" onclick="sbeGenOpen('
      + at.toFixed(4) + ',' + dur.toFixed(4) + ')" title="Render a new shot '
      + 'to fill exactly these seconds.">Generate a shot here…</button>';
  } else if (ablk) {
    // A CLIP'S OWN SOUND: the clip bar's verbs for that sound, then its lane.
    if (!sbeSelHas(ablk.dataset.id) || sbeSelCount() !== 1) sbeSelectOne(ablk.dataset.id);
    SBE.selLane = ablk.dataset.id;
    sbePaint();
    const m = sbeCbarModel();
    html = '<div class="sbe-ctx-h">' + escapeHtml(m.who) + '</div>';
    for (const r of m.rows) {
      if (r.why) continue;
      html += '<button type="button" class="sbe-cbar-btn" onclick="'
        + escapeHtml(r.act) + '" title="' + escapeHtml(r.title) + '">'
        + escapeHtml(r.label) + '</button>';
    }
    const ac = sbeById(SBE.clips, ablk.dataset.id);
    html += '<span class="sbe-pop-sep"></span>';
    if (ac && !ac.locked) {
      const other = sbeSoundLane(ac) === 2 ? 1 : 2;
      html += '<button type="button" class="sbe-cbar-btn" onclick="sbeSoundLaneSet('
        + escapeHtml(JSON.stringify(String(ac.id))) + ',' + other + ')" title="Puts this '
        + TA('editor.sound_on_sound_lane', 'sound on sound lane ') + sbeLaneName(other) + TA('editor.nothing_moves_in_time_sounds', '. Nothing moves in time; sounds on the ')
        + TA('editor.two_lanes_can_overlap_crossfade', 'two lanes can overlap and crossfade.') + '">' + T('editor.move_sound_to_lane', 'Move sound to lane ') + sbeLaneName(other)
        + '</button>';
    }
    html += '<button type="button" class="sbe-cbar-btn" onclick="sbeAlternateSel()" '
      + 'title="Lays every clip\'s sound A, B, A, B… in film order, so neighbouring shots '
      + T('editor.sit_on_different_lanes_and', 'sit on different lanes and can overlap and crossfade. Nothing moves in time; one ')
      + 'Undo puts it back.">Alternate sound lanes</button>';
  } else if (tsb) {
    // A SOUND ON AN AUDIO TRACK gets the same table's verbs, for sounds.
    if (sbeTsSelIds().indexOf(String(tsb.dataset.strip)) < 0) {
      sbeTsSelectOne(tsb.dataset.strip);
      sbePaint();
    }
    const m = sbeCbarModel();
    html = '<div class="sbe-ctx-h">' + escapeHtml(m.who) + '</div>';
    for (const r of m.rows) {
      if (r.why) continue;
      html += '<button type="button" class="sbe-cbar-btn" onclick="'
        + escapeHtml(r.act) + '" title="' + escapeHtml(r.title) + '">'
        + escapeHtml(r.label) + '</button>';
    }
  } else {
    // A right-click on a shot that is NOT in the selection selects it, which
    // is what every program does; a right-click INSIDE a selection leaves the
    // selection alone, so the menu acts on all of it.
    if (!sbeSelHas(blk.dataset.id)) { sbeSelectOne(blk.dataset.id); sbePaint(); }
    const m = sbeCbarModel();
    html = '<div class="sbe-ctx-h">' + escapeHtml(m.who) + '</div>';
    for (const r of m.rows) {
      if (r.why || (r.id === 'sbeCbGrade' && !proDoorShown('grade'))) continue;                    // only what can actually fire
      html += '<button type="button" class="sbe-cbar-btn" onclick="'
        + escapeHtml(r.act) + '" title="' + escapeHtml(r.title) + '">'
        + escapeHtml(r.menuLabel || r.label) + '</button>';
    }
    // REORDER LIVES HERE NOW. It used to be shift+drag, and shift had to go
    // to the range selection the owner asked for — so the gesture moved to
    // alt+shift+drag, and it also became two plain items in a menu, which is
    // strictly more discoverable than the modifier it lost.
    const order = (SBE.clips || []).map(c => String(c.id));
    const i = order.indexOf(String(blk.dataset.id));
    html += '<span class="sbe-pop-sep"></span>';
    if (i > 0) {
      html += '<button type="button" class="sbe-cbar-btn" '
        + 'onclick="sbeReorderSel(-1)" title="Swaps this shot with the one '
        + 'before it. The film stays exactly as long.">Move earlier</button>';
    }
    if (i >= 0 && i < order.length - 1) {
      html += '<button type="button" class="sbe-cbar-btn" '
        + 'onclick="sbeReorderSel(1)" title="Swaps this shot with the one '
        + 'after it. The film stays exactly as long.">Move later</button>';
    }
    html += '<button type="button" class="sbe-cbar-btn" onclick="sbeAlternateSel()" '
      + 'title="Lays every clip\'s sound A, B, A, B… in film order, so neighbouring shots '
      + T('editor.sit_on_different_lanes_and', 'sit on different lanes and can overlap and crossfade. Nothing moves in time; one ')
      + 'Undo puts it back.">Alternate sound lanes</button>';
  }
  menu.innerHTML = html;
  menu.hidden = false;
  // At the pointer, kept inside the window — the same rule sbePopToggle
  // applies to a button-anchored panel, against a point instead of a box.
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(ev.clientX,
                      window.innerWidth - r.width - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(ev.clientY,
                     window.innerHeight - r.height - 6)) + 'px';
}

// Swap the selected shot with its neighbour — the reorder verb, reachable by
// name. It goes through the model's own `sbeReorderTo`, so a locked shot
// refuses it the way a locked shot refuses everything else.
function sbeReorderSel(dir) {
  const id = String(SBE.sel || '');
  if (!id) return;
  const i = (SBE.clips || []).map(c => String(c.id)).indexOf(id);
  if (i < 0) return;
  // `sbeReorderTo` takes a TIME and turns it into a drop index against the
  // list with this clip already taken out. So one slot either way is "aim at
  // the head of the shot before" or "aim at the tail of the shot after",
  // which lands correctly however long the neighbours are.
  const rest = (SBE.clips || []).filter(c => String(c.id) !== id);
  const nb = (dir < 0) ? rest[i - 1] : rest[i];
  if (!nb) return;
  const at = (dir < 0) ? sbeNum(nb.film_start) : sbeNum(nb.film_end);
  sbeMutate(cs => sbeReorderTo(cs, id, at));
  sbePopCloseAll('');
}

function sbePaintInspector() {
  const box = sbeEl('sbeInspect');
  // A SELECTED CUT OWNS THE INSPECTOR. The boundary between two clips is a
  // subject in its own right — it is what a transition is a property of —
  // so it gets the same box every other subject gets, and the same shape:
  // what it is, then its controls.
  if (SBE.txSel && !SBE.sel && !SBE.ovSel) {
    const order = SBE.clips.slice().sort((p, q) => sbeNum(p.film_start) - sbeNum(q.film_start));
    const k = order.findIndex(c => c.id === SBE.txSel);
    const a = order[k], b = order[k + 1];
    if (!a || !b) { SBE.txSel = ''; }
    else {
      const row = sbeTxAfter(SBE.transitions, a.id);
      const r = sbeTxResolve(order, SBE.transitions || [], sbeFps()).find(x => x.after_clip === a.id) || null;
      const name = (c) => (sbeKind(c) === 'slug') ? 'black'
        : sbeNiceName(c.title || String(c.path || '').split('/').pop() || 'clip');
      const kind = row ? String(row.kind) : 'none';
      const dur = row ? sbeNum(row.duration, 0.5) : 0.5;
      const opt = (v, label) => '<option value="' + v + '"' + (kind === v ? ' selected' : '') + '>' + label + '</option>';
      const cap = Math.max(SBE_TX_MIN, Math.min(SBE_TX_MAX, 0.5 * Math.min(sbeLen(a), sbeLen(b))));
      const why = !row
        ? T('editor.a_transition_here_pulls', 'A transition here pulls ') + T('editor.extra_picture_from_beyond_each', 'extra picture from beyond each clip\'s trim — ')
          + T('editor.the_cut_itself_does_not', 'the cut itself does not move, and neither does the sound.')
        : (r && r.problem ? r.problem.message
           : (r ? SBE_TX_LABELS[r.kind] + ' over ' + r.duration.toFixed(2) + T('editor.s_centred_on_the_cut_2', 's, centred on the cut: ')
                  + r.half.toFixed(2) + T('editor.s_of_handle_each_side', 's of handle each side. ')
                  + (r.kind === 'dissolve'
                     ? T('editor.the_preview_only_approximates_it', 'The preview only approximates it (one picture at a time); the render is a true dissolve.')
                     : T('editor.the_preview_shows_it_the', 'The preview shows it; the render is exact.')) : ''));
      box.innerHTML =
        '<b>Cut · ' + escapeHtml(name(a)) + ' \u2192 ' + escapeHtml(name(b)) + '</b>' +
        '<span>at ' + sbeNum(a.film_end).toFixed(2) + 's on the __SEQ__</span>' +
        '<div class="sbe-sect"><div class="sbe-sect-h">Transition</div>' +
        '<div class="sbe-sect-b">' +
        '<span class="sbe-fade-row"><label for="sbeTxKind">Kind</label>' +
        '<select class="sb-input sbe-tx-kind" id="sbeTxKind" ' +
          'onchange="sbeTxCommit(this.value, sbeEl(\'sbeTxDur\').value)">' +
        opt('none', T('editor.none_a_hard_cut', 'None — a hard cut')) + opt('dissolve', T('editor.dissolve', 'Dissolve')) +
        opt('fade_black', T('editor.fade_through_black', 'Fade through black')) + '</select></span>' +
        '<span class="sbe-fade-row"><label for="sbeTxDur">Length</label>' +
        '<input type="number" class="sb-input sbe-fade-num" id="sbeTxDur" min="' +
          SBE_TX_MIN.toFixed(2) + '" max="' + cap.toFixed(2) + '" step="0.05" value="' + dur.toFixed(2) + '" ' +
          'onchange="sbeTxCommit(sbeEl(\'sbeTxKind\').value, this.value)" ' +
          'title="Seconds, centred on the cut. Snapped to an even number of frames.">' +
        '<span class="sbe-adj-val">s</span></span>' +
        (row ? '<button type="button" class="ghost-btn" onclick="sbeTxRemoveSel()">Remove</button>' : '') +
        '</div></div>' +
        '<span class="sbe-why' + (r && r.problem ? ' is-bad' : '') + '">' + escapeHtml(why) + '</span>';
      return;
    }
  }
  // A SELECTED CARD OWNS THE INSPECTOR. It is a lane of its own, so it gets
  // the same two sections that mean anything for it — what it is, and its
  // effects — and none of the Sound section, which it has no half of.
  const ov = sbeOvById(SBE.overlays, SBE.ovSel);
  if (ov && !SBE.sel) {
    const oe = sbeFx(ov);
    const okind = sbeOvKind(ov);
    const orow = (edge, val) =>
      '<span class="sbe-fade-row">' +
      '<label for="sbeOvFade' + edge + '">Fade ' + edge + '</label>' +
      '<input type="number" class="sb-input sbe-fade-num" id="sbeOvFade' + edge + '" ' +
        'min="0" step="0.05" value="' + val.toFixed(2) + '" ' +
        'onchange="sbeOvFadeCommit(\'' + edge + '\', this.value)">' +
      '<span class="sbe-adj-val">s</span></span>';
    // A TITLE'S OWN SECTION. The text and how it sits, beside the same
    // Effects every overlay has — a title is a card the render draws, and
    // the inspector says so by giving it the card's box plus one section.
    let textSect = '';
    if (okind === 'text') {
      const tt = sbeOvText(ov);
      const st = tt.style;
      const alignOpt = (v, l) => '<option value="' + v + '"' + (st.align === v ? ' selected' : '') + '>' + l + '</option>';
      textSect =
        '<div class="sbe-sect"><div class="sbe-sect-h">Text</div>' +
        '<div class="sbe-sect-b sbe-title-b">' +
        '<textarea class="sb-input sbe-title-text" id="sbeOvTextBox" rows="2" maxlength="' + SBE_TEXT_MAX + '" ' +
          'placeholder="What the title says" onchange="sbeOvTextCommit(\'text\', this.value)">' +
          escapeHtml(tt.text) + '</textarea>' +
        '<span class="sbe-fade-row"><label for="sbeOvTxSize">Size</label>' +
        '<input type="number" class="sb-input sbe-fade-num" id="sbeOvTxSize" min="8" max="400" step="4" ' +
          'value="' + st.font_size.toFixed(0) + '" onchange="sbeOvTextCommit(\'font_size\', this.value)" ' +
          'title="Pixels on a 1080-high frame; scales with the film."></span>' +
        '<span class="sbe-fade-row"><label for="sbeOvTxColor">Colour</label>' +
        '<input type="color" class="sbe-swatch" id="sbeOvTxColor" value="' + st.color + '" ' +
          'onchange="sbeOvTextCommit(\'color\', this.value)"></span>' +
        '<span class="sbe-fade-row"><label for="sbeOvTxAlign">Align</label>' +
        '<select class="sb-input sbe-tx-kind" id="sbeOvTxAlign" onchange="sbeOvTextCommit(\'align\', this.value)">' +
        alignOpt('left', T('editor.left', 'Left')) + alignOpt('center', T('editor.centre', 'Centre')) + alignOpt('right', T('editor.right', 'Right')) + '</select></span>' +
        '<span class="sbe-fade-row sbe-title-pos"><label for="sbeOvTxX">Across</label>' +
        '<input type="range" id="sbeOvTxX" min="0" max="1" step="0.01" value="' + st.x + '" ' +
          'oninput="sbeOvTextPreview(\'x\', this.value)" onchange="sbeOvTextCommit(\'x\', this.value)"></span>' +
        '<span class="sbe-fade-row sbe-title-pos"><label for="sbeOvTxY">Down</label>' +
        '<input type="range" id="sbeOvTxY" min="0" max="1" step="0.01" value="' + st.y + '" ' +
          'oninput="sbeOvTextPreview(\'y\', this.value)" onchange="sbeOvTextCommit(\'y\', this.value)"></span>' +
        '<label class="check sbe-title-box"><input type="checkbox" id="sbeOvTxBox"' + (st.box ? ' checked' : '') +
          ' onchange="sbeOvTextCommit(\'box\', this.checked)"> Box behind</label>' +
        (st.box
          ? '<span class="sbe-fade-row"><label for="sbeOvTxBoxColor">Box colour</label>' +
            '<input type="color" class="sbe-swatch" id="sbeOvTxBoxColor" value="' + st.box_color + '" ' +
              'onchange="sbeOvTextCommit(\'box_color\', this.value)">' +
            '<input type="range" id="sbeOvTxBoxOp" min="0" max="1" step="0.05" value="' + st.box_opacity + '" ' +
              'title="Box opacity" onchange="sbeOvTextCommit(\'box_opacity\', this.value)"></span>'
          : '') +
        '</div></div>';
    }
    box.innerHTML =
      '<b>' + escapeHtml(okind === 'text'
          ? (sbeOvText(ov).text.split('\n')[0] || 'Title')
          : sbeNiceName(ov.title || String(ov.path || '').split('/').pop() || 'overlay')) + '</b>' +
      '<span>overlay · ' + escapeHtml(okind === 'text' ? 'title' : okind) + '</span>' +
      '<span>' + sbeNum(ov.film_start).toFixed(2) + '–' +
      sbeNum(ov.film_end).toFixed(2) + 's on the __SEQ__</span>' +
      '<span class="sbe-why">' + (okind === 'text'
        ? T('editor.drawn_over_the_picture_by', 'Drawn over the picture by the render, in the same font the stage shows. ')
          + T('editor.fades_and_position_are_kept', 'Fades and position are kept in the preview and the film.')
        : T('editor.composited_over_the_picture_its', 'Composited over the picture. Its transparency is ')
          + T('editor.kept_in_the_preview_the', 'kept in the preview, the render and the export.')) + '</span>' +
      textSect +
      '<div class="sbe-sect"><div class="sbe-sect-h">Effects</div>' +
      '<div class="sbe-sect-b">' + orow('in', oe.fade_in)
      + orow('out', oe.fade_out) + '</div></div>' +
      '<div class="sbe-sect"><div class="sbe-sect-h">Overlay</div>' +
      '<div class="sbe-sect-b">' +
      '<button type="button" class="ghost-btn" onclick="sbeOvDeleteSel()">' +
      (okind === 'text' ? T('editor.remove_title', 'Remove title') : T('editor.remove_overlay', 'Remove overlay')) + '</button>' +
      '</div></div>';
    return;
  }
  if (sbePaintTsInspector(box)) return;
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) {
    const n = SBE.clips.length;
    const holes = sbeHoles(SBE.clips);
    const guess = sbeGridIsAGuess(SBE.beats);
    let bits = [n + ' clip' + (n === 1 ? '' : 's'),
                sbeFmtTime(sbeFilmDuration(SBE.clips)) + ' of the __SEQ__'];
    if (holes.length) {
      bits.push(holes.length + ' hole' + (holes.length === 1 ? '' : 's') + ' · ' +
                holes.reduce((a, g) => a + g.duration, 0).toFixed(2) + 's');
    }
    if (SBE.beats && SBE.beats.bpm) {
      bits.push(Math.round(SBE.beats.bpm) + ' bpm' +
                (guess ? T('editor.a_guess_confidence', ' — a guess, confidence ') + sbeNum(SBE.beats.confidence).toFixed(2) : ''));
    }
    box.innerHTML = '<span class="sbe-why">' + escapeHtml(bits.join(' · ')) +
      (n ? T('editor.click_a_clip_to_see', '. Click a clip to see why it was cut where it was.')
         : '.') + '</span>';
    return;
  }
  const a = c.analysis || {};
  const kind = sbeKind(c);
  const bright = sbeBright(c);
  const errs = (SBE.errors.byId || {})[c.id] || [];
  const why = [];
  if (a.reason) why.push(a.reason);
  if (a.snap && a.snap.kind && a.snap.kind !== 'none') {
    why.push(T('editor.snapped_to_the', 'snapped to the ') + a.snap.kind + ' (' + Math.round(sbeNum(a.snap.shift_ms)) + ' ms)');
  }
  if (a.usable === false) why.push('the auto-editor did not think this window was usable');
  for (const note of (a.notes || [])) why.push(note);
  const label = (kind === 'slug') ? T('editor.black', 'Black')
    : (c.title || String(c.path || '').split('/').pop() || 'clip');
  // Only a video HAS a source window; the other two are their slot and nothing
  // else, so the line that would report their in/out is the line that would
  // invent one.
  const src = (kind === 'video')
    ? ('<span>source ' + sbeNum(c.start).toFixed(2) + '–' + sbeNum(c.end).toFixed(2) + 's' +
       (c.duration ? ' of ' + sbeNum(c.duration).toFixed(2) + 's' : '') + '</span>')
    : ('<span>' + escapeHtml(kind === 'slug'
        ? T('editor.black_no_file_drawn_by', 'black — no file, drawn by the render')
        : T('editor.a_still_held_for_its', 'a still, held for its slot')) +
       ' · drag a handle to change how long</span>');
  // BRIGHTNESS, AND NOT A COLOUR PAGE. One constant-per-clip value, the flat
  // Adjust panel CapCut ships, refused for a slug because a slug's colour is
  // what a slug IS.
  const adjust = (kind === 'slug') ? '' :
    '<span class="sbe-adjust">Brightness' +
    '<input type="range" id="sbeBright" min="-0.5" max="0.5" step="0.01" ' +
      'value="' + bright.toFixed(2) + '" ' +
      'oninput="sbeBrightPreview(this.value)" ' +
      'onchange="sbeBrightCommit(this.value)" ' +
      'title="Approximate on screen, exact in the render.">' +
    '<span class="sbe-adj-val" id="sbeBrightVal">' +
      (bright > 0 ? '+' : '') + bright.toFixed(2) + '</span>' +
    (Math.abs(bright) >= 1e-6
      ? '<button type="button" class="ghost-btn" onclick="sbeBrightCommit(0)">Reset</button>'
      : '') +
    '</span>';
  // THREE SECTIONS, because the inspector grew one control at a time and had
  // become a flat run of buttons with a brightness slider floating in the
  // middle. Clip / Sound / Effects — and Effects is the home the ruling asked
  // for, so the next one lands without a decision.
  // THE SECTIONS STILL SAY Clip / Sound / Effects — that is the model
  // docs/EDITOR_EFFECTS_MODEL.md describes and the home the next effect lands
  // in without a decision. What is new is the LEAD: the verbs left this box
  // for the clip bar, so the box says what it is now, once, instead of
  // looking like a toolbar that has lost most of its buttons.
  let leadDone = false;
  const sect = (name, body) => {
    if (!body) return '';
    const lead = leadDone ? ''
      : '<div class="sbe-sect-lead">Advanced \u2014 the everyday verbs are on '
        + 'the bar above the tracks.</div>';
    leadDone = true;
    return lead + '<div class="sbe-sect"><div class="sbe-sect-h">' + name
      + '</div><div class="sbe-sect-b">' + body + '</div></div>';
  };
  const e = sbeFx(c);
  const fadeRow = (edge, val) =>
    '<span class="sbe-fade-row">' +
    '<label for="sbeFade' + edge + '">Fade ' + (edge === 'in' ? 'in' : 'out') + '</label>' +
    '<input type="number" class="sb-input sbe-fade-num" id="sbeFade' + edge + '" ' +
      'min="0" max="' + sbeClipLen(c).toFixed(2) + '" step="0.05" ' +
      'value="' + val.toFixed(2) + '" ' +
      'onchange="sbeFadeCommit(\'' + edge + '\', this.value)" ' +
      'title="Seconds. Drag the corner of the clip for the same thing by eye.">' +
    '<span class="sbe-adj-val">s</span>' +
    (val > 1e-6
      ? '<button type="button" class="ghost-btn" onclick="sbeFadeCommit(\'' + edge + '\', 0)">Clear</button>'
      : '') +
    '</span>';
  // HOW MANY, AND WHOSE PROPERTIES THESE ARE. With four shots selected the
  // bar acts on four and this box still describes ONE of them, so it has to
  // say which — otherwise a speed typed here would read as a speed set on all
  // of them.
  const nSel = sbeSelCount();
  box.innerHTML =
    '<b>' + escapeHtml(label) + '</b>' +
    (nSel > 1
      ? '<span class="sbe-sect-lead">' + nSel + T('editor.clips_selected_these', ' clips selected \u00b7 these ')
        + T('editor.are_this_one_s_properties', 'are THIS one\'s properties. The bar above the tracks acts on all ')
        + nSel + '.</span>'
      : '') + src +
    '<span>film ' + sbeNum(c.film_start).toFixed(2) + '–' + sbeNum(c.film_end).toFixed(2) + 's</span>' +
    '<span>' + escapeHtml(c.source === 'human' ? T('editor.moved_by_hand', 'moved by hand') : 'placed by the auto-editor') + '</span>' +
    // THE PAIR'S OWN LINE. An unlinked strip is either where the picture would
    // have played it or it is not, and the number is the only way to tell at
    // any zoom — this is the sentence the owner had no way to read.
    ((kind === 'video' && sbeClipAudio(c).split)
      ? '<span>' + escapeHtml(sbeClipAudio(c).coupled
          ? T('editor.sound_linked_at', 'sound linked at ') + sbeDriftLabel(sbeAudioDrift(c))
            + T('editor.it_travels_with_this_picture', ' — it travels with this picture')
          : (sbeAudioInSync(c)
             ? T('editor.sound_unlinked_in_sync_with', 'sound unlinked, in sync with its picture')
             : T('editor.sound_unlinked', 'sound unlinked, ') + sbeDriftLabel(sbeAudioDrift(c)) + T('editor.out_of_sync_2', ' out of sync (')
               + (sbeAudioDrift(c) > 0 ? 'late' : 'early') + ')')) + '</span>'
      : '') +
    ((kind === 'video' && !c.proxy)
      ? '<span>no proxy — scrubbing this one decodes from the top of the clip</span>' : '') +
    ((kind === 'video' && !sbeShotForClip(c))
      ? '<span>not a storyboard shot — it cannot be retaken from here, only re-cut</span>' : '') +
    '<span class="sbe-why">' + escapeHtml(why.join(' · ')) + '</span>' +
    (errs.length ? '<span style="color:var(--danger)">' + escapeHtml(errs[0].message) + '</span>' : '') +
    sect(T('editor.clip', 'Clip'),
      // SPEED, AS A CONTROL AND NEVER A GUESS. A number with the four rates
      // people actually reach for beside it; the slot follows and the rest
      // of the film ripples. Only a video clip has a clock.
      ((kind === 'video')
        ? '<span class="sbe-fade-row sbe-speed-row"><label for="sbeSpeed">Speed</label>' +
          '<input type="number" class="sb-input sbe-fade-num" id="sbeSpeed" min="' + SBE_SPEED_MIN +
            '" max="' + SBE_SPEED_MAX + '" step="0.05" value="' + sbeSpeed(c).toFixed(2) + '" ' +
            'onchange="sbeSpeedCommit(this.value)" ' +
            'title="Plays the same seconds of the take faster or slower. The slot on the film changes; everything after it moves.">' +
          '<span class="sbe-adj-val">x</span>' +
          [0.5, 1, 2].map(v => '<button type="button" class="ghost-btn sbe-speed-pill' +
            (Math.abs(sbeSpeed(c) - v) < 1e-6 ? ' is-on' : '') + '" onclick="sbeSpeedCommit(' + v + ')" ' +
            'title="' + (v === 1 ? TA('editor.normal_speed', 'Normal speed') : (v < 1 ? TA('editor.half_speed_twice_as_long', 'Half speed — twice as long on the film') : TA('editor.double_speed_half_as_long', 'Double speed — half as long on the film'))) + '">' + v + 'x</button>').join('') +
          '</span>'
        : '') +
      // LOCK, DUPLICATE, LIFT AND RIPPLE DELETE ARE NOT HERE ANY MORE. They
      // are verbs a cutter reaches for hundreds of times a session and they
      // were drawn identically to a brightness slider, in a 212px column, in
      // the corner of the screen: "they are hidden inside that menu, the
      // toggle menu on the right. That is not a good use." They live on the
      // clip bar above the tracks now — always visible, always in the same
      // place, disabled with a reason rather than dropped. What stays here is
      // what this box is FOR: the properties of the one selected clip.
      // See docs/EDITOR_TOOLBAR.md.
      // RETAKE: send this clip back through the renderer and get a new take
      // offered against it, in place. It stays in the inspector because it is
      // rare, slow and it opens a dialogue — nothing a toolbar should invite
      // by accident. Only a clip that came from a shot has a prompt to start
      // from, and the inspector says so when it cannot.
      ((kind === 'video' && sbeShotForClip(c))
        ? '<button type="button" class="ghost-btn" onclick="sbeRetakeSel()" ' +
          'title="Render a new take of this shot — same character, a new seed, the prompt to edit. When it lands you choose whether it replaces this clip.">Retake</button>'
        : '')) +
    sect('Sound',
    // UNLINK / LINK, RESYNC, MUTE AND DELETE SOUND ARE ON THE CLIP BAR NOW.
    // They were the four the owner named — "for instance, unlink and link
    // audio… I find myself all the time un-syncing and syncing" — and all
    // four were inside this box, two of them appearing and disappearing with
    // the state, which is how "Delete sound" managed to be invisible on every
    // linked clip and therefore on almost every clip. What is left here is
    // the sound's SHAPE: its ramps and its level line.
    // THE SOUND'S OWN RAMPS LIVE HERE, not under a fourth heading. Three
    // sections is what docs/EDITOR_EFFECTS_MODEL.md describes and what the
    // rail has room for; a "Sound fades" heading of its own pushed the
    // inspector past 460px and made two adjacent headings both say "sound".
    ((kind === 'video' && c.has_audio !== false)
      ? (() => {
          const w2 = sbeClipAudio(c);
          const ae = sbeAfx(c, w2.len);
          const arow = (edge, val) =>
            '<span class="sbe-fade-row">' +
            '<label for="sbeAFade' + edge + '">Fade ' + edge + '</label>' +
            '<input type="number" class="sb-input sbe-fade-num" ' +
              'id="sbeAFade' + edge + '" min="0" max="' + w2.len.toFixed(2) + '" ' +
              'step="0.05" value="' + val.toFixed(2) + '" ' +
              'onchange="sbeAudioFadeCommit(\'' + edge + '\', this.value)" ' +
              'title="Seconds. Drag the corner of the sound strip for the same thing by eye, or double-click the strip to add a level point.">' +
            '<span class="sbe-adj-val">s</span></span>';
          // LEVELS, SPELLED OUT. The line on the strip is the fast way and it
          // now teaches itself; this is the way that needs no gesture at all,
          // and it is also the only way to place a point at a frame you have
          // actually listened to. On a linked strip it says what to do rather
          // than offering a button that would refuse.
          const shape = sbeStripEditable(c);
          const n = ae.points.length;
          const levels = '<span class="sbe-fade-row sbe-levels">'
            + '<label>Levels</label>'
            + (shape
               ? '<button type="button" class="ghost-btn" '
                 + 'onclick="sbeAddPointAtPlayhead()" '
                 + 'title="Puts a level point where the playhead is. On the '
                 + 'strip: click the yellow line to add one, drag it to set '
                 + 'the level, right-click it to remove it.">'
                 + 'Add point at playhead</button>'
                 // "Clear" IS ON THE CLIP BAR — it is the owner's "delete
                 // button for the anchors of the audio", and a button that
                 // only existed once there was something to clear is a
                 // button nobody knew existed. This says how many there are.
                 + (n ? '<span class="sbe-adj-val">' + n + ' point'
                        + (n === 1 ? '' : 's') + T('editor.clear_points_on_the', ' \u00b7 Clear points on the ')
                        + 'bar above</span>'
                      : '<span class="sbe-adj-val">click the yellow line</span>')
               : '<span class="sbe-adj-val">unlink the sound to shape its '
                 + 'level</span>')
            + '</span>';
          return arow('in', ae.fade_in) + arow('out', ae.fade_out) + levels;
        })()
      : '') +
    '') +
    // EFFECTS. Brightness is the one legacy citizen — it stays at
    // `adjust.brightness` on disk, because a label is not worth a data
    // migration — and it is PRESENTED here, beside the fades, because this is
    // where a person looks for it.
    sect(T('editor.effects_2', 'Effects'), adjust + sbeGradeDoor(c) + sbeGradeRows(c) + fadeRow('in', e.fade_in) + fadeRow('out', e.fade_out)
         + ((kind !== 'slug') ? (() => {
             const fr = sbeFraming(c);
             const on = !sbeFramingIsNeutral(c);
             return '<span class="sbe-fade-row sbe-frame-row"><label for="sbeFrameZoom">Zoom</label>'
               + '<input type="range" id="sbeFrameZoom" min="1" max="' + SBE_FRAME_ZOOM_MAX + '" step="0.05" '
               + 'value="' + fr.zoom + '" oninput="sbeFramingPreview(\'zoom\', this.value)" '
               + 'onchange="sbeFramingCommit(\'zoom\', this.value)" '
               + 'title="Magnify the picture and reframe it. Approximate on the stage; the render crops the source exactly.">'
               + '<span class="sbe-adj-val" id="sbeFrameZoomVal">' + fr.zoom.toFixed(2) + 'x</span>'
               + (on ? '<button type="button" class="ghost-btn" onclick="sbeFramingReset()">Reset</button>' : '')
               + '</span>'
               + (on
                  ? '<span class="sbe-fade-row sbe-frame-row"><label for="sbeFrameX">Across</label>'
                    + '<input type="range" id="sbeFrameX" min="0" max="1" step="0.01" value="' + fr.x + '" '
                    + 'oninput="sbeFramingPreview(\'x\', this.value)" onchange="sbeFramingCommit(\'x\', this.value)"></span>'
                    + '<span class="sbe-fade-row sbe-frame-row"><label for="sbeFrameY">Down</label>'
                    + '<input type="range" id="sbeFrameY" min="0" max="1" step="0.01" value="' + fr.y + '" '
                    + 'oninput="sbeFramingPreview(\'y\', this.value)" onchange="sbeFramingCommit(\'y\', this.value)"></span>'
                  : '');
           })() : ''));
}

// The slider moves at pointer speed and the undo stack does not. `oninput`
// paints the CSS filter and the number and touches NOTHING else; `onchange`,
// which fires once when the drag ends, is the edit. Committing on every input
// event would push eighty undo steps and eighty saves for one gesture.
function sbeBrightPreview(v) {
  const b = Math.max(-SBE_BRIGHT_MAX, Math.min(SBE_BRIGHT_MAX, sbeNum(v)));
  const out = sbeEl('sbeBrightVal');
  if (out) out.textContent = (b > 0 ? '+' : '') + b.toFixed(2);
  sbeApplyPreviewFilter(b);
}

// The two position sliders move at pointer speed and the undo stack does
// not — the same split the brightness slider makes. `oninput` paints, and
// `onchange` (once, when the drag ends) is the edit.
function sbeOvTextPreview(field, v) {
  const o = sbeOvById(SBE.overlays, SBE.ovSel);
  if (!o || sbeOvKind(o) !== 'text') return;
  const tx = sbeEl('sbeOvText');
  if (!tx || !tx.style || !tx.style.setProperty) return;
  const val = Math.max(0, Math.min(1, sbeNum(v)));
  if (field === 'y') { tx.style.setProperty('--tx-y', (val * 100).toFixed(3) + '%'); return; }
  const st = Object.assign({}, sbeOvText(o).style, { x: val });
  sbeOvTextPlace(tx, st, sbeEl('sbeStage'));
}

function sbeOvFadeCommit(edge, v) {
  if (!SBE.ovSel) return;
  const id = SBE.ovSel;
  sbeOvMutate(os => {
    const o = sbeOvById(os, id);
    if (!o) return { overlays: os, ok: false, why: 'gone' };
    const len = Math.max(0, sbeNum(o.film_end) - sbeNum(o.film_start));
    const key = (edge === 'out') ? 'fade_out' : 'fade_in';
    const want = Math.max(0, Math.min(len, sbeNum(v)));
    const out = os.map(x => Object.assign({}, x));
    const t = sbeOvById(out, id);
    const fx = Object.assign({}, t.fx || {});
    if (want > 1e-9) fx[key] = sbeRound(want); else delete fx[key];
    if (fx.fade_in > 1e-9 || fx.fade_out > 1e-9) t.fx = fx; else delete t.fx;
    t.source = 'human';
    return { overlays: out, ok: true };
  });
}

function sbeFadeCommit(edge, v) {
  if (!SBE.sel) return;
  const ok = sbeMutate(cs => sbeSetFade(cs, SBE.sel, edge, v));
  if (!ok) { sbePaintInspector(); return; }
}

function sbeBrightCommit(v) {
  if (!SBE.sel) return;
  const ok = sbeMutate(cs => sbeSetBrightness(cs, SBE.sel, v));
  if (!ok) { sbePaintInspector(); return; }
  sbeQueueSave();
}

// FILM-14: the 5-slider grade's row markup, matching the existing brightness
// slider's shape exactly — a slug has no colour to grade.
// The full color page for the shot under the hand, and its way back onto the timeline: the graded copy takes the
// shot's place, with its cut, sound, fades and transitions as they were (Replace, one Undo).
function sbeGradeDoor(c) {
  if (!c || sbeKind(c) !== 'video' || !c.path) return '';
  return '<span class="sbe-fade-row" data-pro-studio="grade"><button type="button" class="ghost-btn" onclick="sbeGradeOpen()">'
    + escapeHtml(T('grade.this_shot', 'Grade this shot')) + ' <span class="pro-tag" data-pro-feature="grade">Pro</span></button></span>';
}
function sbeGradedFrom(c) {
  const g = c && c.extensions && c.extensions['phosphene.grade'];
  return (g && g.file === String(c.path || '').split('/').pop() && g.of) || '';
}
function sbeGradeOpen() {
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c || !c.path || typeof gradeOpen !== 'function') return;
  gradeOpen(c.path, { board: SBE.id, clip: c.id, path: c.path });
}
async function sbeGradeReturn(from, path, mark) {
  if (typeof workflowSwitch === 'function') workflowSwitch('editor');
  if (SBE.id !== from.board) {
    // Another film was opened while the grade was exporting: go back to the one the shot belongs to, and wait for it.
    sbeOpen(from.board);
    for (let i = 0; i < 100 && SBE.id === from.board && !(SBE.clips || []).length; i++) await new Promise(r => setTimeout(r, 100));
    if (SBE.id !== from.board) return;
  }
  // Only the shot that was graded, and the pieces it was cut into where they still touch it. The same file used
  // somewhere else in the film, or a shot that has another take by now, is left alone.
  const cs = SBE.clips || [], mine = new Set([from.path, ...(from.was || [])]);
  const at = cs.findIndex(x => x.id === from.clip && mine.has(x.path));
  if (at < 0) { phosToast(T('grade.shot_gone', 'That shot is not on the timeline any more. The graded copy is in your gallery.'), {}); return; }
  const c = cs[at], ids = [c.id];
  const joined = (a, b) => a && b && a.path === c.path && b.path === c.path && Math.abs(sbeNum(a.end) - sbeNum(b.start)) < 0.02;
  for (let i = at; joined(cs[i - 1], cs[i]); i--) ids.push(cs[i - 1].id);
  for (let i = at; joined(cs[i], cs[i + 1]); i++) ids.push(cs[i + 1].id);
  // `mark` is Grade's own note about the file (which grade it is, whether it has grain); the Studio only keeps it with the shot.
  // `of` is the file the shot came as: the graded copy is still that shot (its number, its prompt, a new take).
  const box = mark ? { 'phosphene.grade': Object.assign({}, mark, { file: String(path).split('/').pop(), of: sbeGradedFrom(c) || c.path }) } : undefined;
  const ok = sbeMutateEach(ids, (all, id) => sbeReplaceClip(all, id, { path: path, proxy: null, duration_s: c.duration, extensions: box }));
  if (!ok) return;
  if (SBE.sel !== from.clip && ids.includes(from.clip)) SBE.sel = from.clip;
  sbePaint();
  sbeSeek(SBE.playhead);      // the monitor still holds the old file: show the graded one at once
  from.was = [...mine, path];  // a second export of the same shot finds it again
  phosToast(T('grade.in_the_film', 'The graded shot is in the film. One Undo brings the old one back.'), { kind: 'success', duration: 6000 });
}

function sbeGradeRows(c) {
  if (!c || sbeKind(c) === 'slug') return '';
  const g = sbeGrade(c);
  const row = (label, field, step, fmt) => {
    const [lo, hi] = SBE_GRADE_FIELDS[field];
    return '<span class="sbe-fade-row"><label for="sbeGrade' + field + '">' + label + '</label>'
      + '<input type="range" id="sbeGrade' + field + '" min="' + lo + '" max="' + hi + '" step="' + step + '" '
      + 'value="' + g[field] + '" oninput="sbeGradePreview(\'' + field + '\', this.value)" '
      + 'onchange="sbeGradeCommit(\'' + field + '\', this.value)" onmouseup="sbeBlurControl()" '
      + 'title="Approximate on screen, exact in the render.">'
      + '<span class="sbe-adj-val" id="sbeGrade' + field + 'Val">' + fmt(g[field]) + '</span></span>';
  };
  const notNeutral = !sbeGradeIsNeutral(c);
  return row(T('editor.exposure', 'Exposure'), 'exposure', '0.01', (v) => (v > 0 ? '+' : '') + v.toFixed(2))
       + row(T('editor.contrast', 'Contrast'), 'contrast', '0.01', (v) => v.toFixed(2) + 'x')
       + row(T('editor.saturation', 'Saturation'), 'saturation', '0.01', (v) => v.toFixed(2) + 'x')
       + row(T('editor.temp', 'Temp'), 'temp', '0.01', (v) => (v > 0 ? '+' : '') + v.toFixed(2))
       + row(T('editor.tint', 'Tint'), 'tint', '0.01', (v) => (v > 0 ? '+' : '') + v.toFixed(2))
       + (notNeutral
          ? '<span class="sbe-fade-row"><button type="button" class="ghost-btn" '
            + 'onclick="sbeGradeResetSel()">Reset grade</button>'
            + (sbeSelCount() > 1
               ? '<button type="button" class="ghost-btn" onclick="sbeCopyGradeSel()" '
                 + 'title="Copies this clip\'s five grade numbers onto every other selected clip. '
                 + 'One Undo puts them all back.">Copy grade → selection</button>'
               : '') + '</span>'
          : '');
}

// oninput paints the CSS preview only; onchange (drag end) is the edit —
// the same split every slider in this inspector makes.
function sbeGradePreview(field, v) {
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  const [lo, hi] = SBE_GRADE_FIELDS[field];
  const val = sbeRound(Math.max(lo, Math.min(hi, sbeNum(v))));
  const out = sbeEl('sbeGrade' + field + 'Val');
  if (out) {
    out.textContent = (field === 'contrast' || field === 'saturation')
      ? val.toFixed(2) + 'x' : (val > 0 ? '+' : '') + val.toFixed(2);
  }
  const preview = Object.assign({}, c, { adjust: Object.assign({}, c.adjust || {}, { [field]: val }) });
  sbeApplyPreviewGrade(preview, sbeFraming(c));
}
function sbeGradeCommit(field, v) {
  if (!SBE.sel) return;
  const ok = sbeMutate(cs => sbeSetGrade(cs, SBE.sel, field, v));
  if (!ok) { sbePaintInspector(); return; }
}
function sbeGradeResetSel() {
  if (!SBE.sel) return;
  const ok = sbeMutateEach([SBE.sel], (cs, id) => {
    let res = { clips: cs, ok: true };
    for (const key of Object.keys(SBE_GRADE_FIELDS)) {
      res = sbeSetGrade(res.clips, id, key, SBE_GRADE_FIELDS[key][2]);
      if (!res.ok) return res;
    }
    return res;
  });
  if (ok) phosToast(T('editor.grade_reset', 'Grade reset.'), { duration: 3000 });
}
function sbeCopyGradeSel() {
  const ids = sbeSelIds();
  if (!SBE.sel || ids.length < 2) return;
  const ok = sbeMutate(cs => sbeCopyGrade(cs, SBE.sel, ids));
  if (ok) {
    phosToast(T('editor.grade_copied_to', 'Grade copied to ') + (ids.length - 1) + T('editor.clip_s_one_undo_puts', ' clip(s). One Undo puts them all back.'),
              { kind: 'success', duration: 5000 });
  }
}

// A CONTROL THAT KEEPS FOCUS EATS THE SPACE BAR — the next press re-clicks
// it instead of toggling play. Every inspector commit hands focus back.
function sbeBlurControl() {
  try {
    const a = document.activeElement;
    if (a && a.blur && a.tagName !== 'TEXTAREA') a.blur();
  } catch (e) {}
}

function sbeSpeedCommit(v) {
  if (!SBE.sel) return;
  sbeBlurControl();
  const ok = sbeMutate(cs => sbeSetSpeed(cs, SBE.sel, v));
  if (!ok) { sbePaintInspector(); return; }
  // The stage is showing a frame of a clip whose clock just changed.
  if (!SBE.playing) sbeShowFrameAt(SBE.playhead);
}

// One place decides what the stage looks like, so the video layer and the
// still layer can never disagree about the grade.
// THE PREVIEW'S OPACITY, a value per frame rather than a CSS transition: a
// scrub has to show what is TRUE at that second, not an animation that
// started when you arrived. The stage's black is what a fade to black fades
// to, so this is the whole of it on the picture lane.
function sbeFadePaint(t) {
  const img = sbeEl('sbeStill');
  const now = (t === undefined) ? SBE.playhead : sbeNum(t);
  // THE CLIP AT THE PLAYHEAD, not `curId`. `curId` is the transport's own
  // bookkeeping and is only current while something is playing — reading it
  // during a SCRUB gave the stale clip, or none at all, and the ramp a person
  // is dragging is exactly the one they are scrubbing to look at.
  const c = sbeClipAt(SBE.clips, now) || sbeById(SBE.clips, SBE.curId);
  const o = c ? sbeFadeOpacityAt(c, now, sbeTxEdges(SBE.clips, SBE.transitions, c.id, sbeFps())) : 1;
  // OPACITY IS ALSO THE LAYER SWITCH. `.sbe-still` is opacity:0 until it wins
  // `.is-on`, so writing the ramp onto BOTH layers turned the hidden one on --
  // and the still, being last in the stage and backed with #000, painted a
  // black rectangle over a perfectly loaded video. Grade the layer that is
  // showing; hand the other one back to the stylesheet.
  const paint = (el) => {
    if (!el) return;
    el.style.opacity = el.classList.contains('is-on') ? String(o) : '';
  };
  // BOTH pictures: the spare is never `.is-on`, so this hands it back to the
  // stylesheet, which is what clears a ramp it carried before the last swap.
  for (const v of sbeVids()) paint(v);
  paint(img);
}

function sbeApplyPreviewFilter(b, frame) {
  const css = (Math.abs(sbeNum(b)) < 1e-6) ? '' : 'brightness(' + sbeBrightnessCss(b) + ')';
  const v = sbeVid();
  const i = sbeEl('sbeStill');
  if (v) v.style.filter = css;
  if (i) i.style.filter = css;
  sbeApplyPreviewFraming(frame);
}

// FILM-14: exposure/contrast/saturation preview cleanly onto CSS's own
// brightness()/contrast()/saturate() — unlike ffmpeg's ADDITIVE brightness,
// CSS contrast()/saturate() are ALREADY 1.0-centred multipliers, the exact
// semantics eq=contrast/eq=saturation use, so these two need no
// approximation at all. temp/tint have no CSS equivalent and are not
// previewed on the stage; the render is exact regardless, same as the
// brightness mismatch this function's sibling already documents.
function sbeGradeCss(c) {
  const g = sbeGrade(c);
  const total = sbeBright(c) + g.exposure;
  const parts = [];
  if (Math.abs(total) >= 1e-6) parts.push('brightness(' + sbeBrightnessCss(total) + ')');
  if (Math.abs(g.contrast - 1) >= 1e-6) parts.push('contrast(' + g.contrast.toFixed(3) + ')');
  if (Math.abs(g.saturation - 1) >= 1e-6) parts.push('saturate(' + g.saturation.toFixed(3) + ')');
  return parts.join(' ');
}
function sbeApplyPreviewGrade(c, frame) {
  // The LIVE picture only. The incoming one is graded at the handover (sbeVidHandover), so
  // the outgoing clip is never shown wearing the incoming clip's look.
  const css = sbeGradeCss(c);
  const v = sbeVid();
  const i = sbeEl('sbeStill');
  if (v) v.style.filter = css;
  if (i) i.style.filter = css;
  sbeApplyPreviewFraming(frame);
}

// THE REFRAME ON THE STAGE: the layer scaled about the anchor. Approximate
// — the stage letterboxes with object-fit, so a picture that is not 16:9
// scales about a point slightly off the source's own fraction — and the
// inspector says so; the render's crop is exact.
function sbeApplyPreviewFraming(frame) {
  const f = sbeFraming({ frame: frame || {} });
  const t = (Math.abs(f.zoom - 1) < 1e-9) ? '' : 'scale(' + f.zoom.toFixed(3) + ')';
  const o = (f.x * 100).toFixed(2) + '% ' + (f.y * 100).toFixed(2) + '%';
  for (const el of [sbeVid(), sbeEl('sbeStill')]) {
    if (!el || !el.style) continue;
    el.style.transform = t;
    el.style.transformOrigin = t ? o : '';
  }
}

// The sliders move at pointer speed and the undo stack does not — `oninput`
// paints, `onchange` is the edit, the brightness slider's own split.
function sbeFramingPreview(field, v) {
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  const f = sbeFraming(c);
  f[field] = sbeNum(v, f[field]);
  sbeApplyPreviewFraming(f);
  const out = sbeEl('sbeFrameZoomVal');
  if (out && field === 'zoom') out.textContent = sbeFraming({ frame: f }).zoom.toFixed(2) + 'x';
}
function sbeFramingCommit(field, v) {
  if (!SBE.sel) return;
  sbeBlurControl();
  const ok = sbeMutate(cs => sbeSetFraming(cs, SBE.sel, field, v));
  if (!ok) { sbePaintInspector(); return; }
  const c = sbeById(SBE.clips, SBE.sel);
  if (c) sbeApplyPreviewFraming(sbeFraming(c));
}
function sbeFramingReset() {
  if (!SBE.sel) return;
  sbeMutate(cs => {
    const c = sbeById(cs, SBE.sel);
    if (!c || !c.frame) return { clips: cs, ok: false, why: '' };
    const out = cs.map(x => Object.assign({}, x));
    delete sbeById(out, SBE.sel).frame;
    sbeById(out, SBE.sel).source = 'human';
    return { clips: out, ok: true };
  });
  sbeApplyPreviewFraming(null);
}

// A play button is a triangle, a pause button two bars — the words are in the
// tooltip. One helper for both monitors so they cannot drift apart.
function sbePlayGlyph(btnId, useId, playing) {
  const use = sbeEl(useId);
  if (use && use.setAttribute) use.setAttribute('href', playing ? '#ic-pause' : '#ic-play');
  const btn = sbeEl(btnId);
  if (btn && btn.setAttribute) btn.setAttribute('aria-label', playing ? T('editor.pause', 'Pause') : T('editor.play', 'Play'));
}

function sbePaintChrome() {
  const board = sbeEl('sbeBoardBtn');
  if (board) board.hidden = !SBE.id;
  sbeEl('sbeUndoBtn').disabled = !SBE.undo.length;
  sbeEl('sbeRedoBtn').disabled = !SBE.redo.length;
  const save = sbeEl('sbeSaveBtn');
  save.disabled = !SBE.dirty || SBE.saving;
  // THE ROW HAS A HIERARCHY WHILE THERE IS SOMETHING TO DO. Seven buttons at
  // one fill made the safest action and the one that LEAVES look alike, and
  // nothing in the row changed when the state chip went amber.
  if (save.classList) {
    save.classList.toggle('primary', !!SBE.dirty && !SBE.saving);
    save.classList.toggle('ghost-btn', !(SBE.dirty && !SBE.saving));
  }
  sbePlayGlyph('sbePlayBtn', 'sbePlayUse', SBE.playing);
  // FILM-14: FILM LOOK — the active pill follows the saved document, not a
  // client-remembered preference like Deliver's format/size/finish, because
  // the look is part of the film itself and has to agree with what a
  // teammate opening the same __SEQ__ sees.
  const lookWrap = sbeEl('sbeFilmLook');
  if (lookWrap) {
    const look = ((SBE.edit || {}).settings || {}).film_look || 'none';
    lookWrap.querySelectorAll('.pill-btn').forEach(
      b => b.classList.toggle('active', (b.dataset.look || 'none') === look));
  }
  const aspectWrap = sbeEl('sbeSeqAspect');
  if (aspectWrap) {
    const aspect = sbeSeqAspect();
    aspectWrap.querySelectorAll('.pill-btn').forEach(
      b => b.classList.toggle('active', b.dataset.aspect === aspect));
  }
  sbePaintPanels();
  // The zoom slider is a VIEW of SBE.pps, not a second copy of it: the − / +
  // buttons, alt + wheel and a resize all move the handle by coming through
  // here, so the control can never disagree with the track it is scaling.
  const zr = sbeEl('sbeZoomRange');
  if (zr) {
    const lo = sbeZoomMin();
    zr.value = String(sbeZoomToSlider(SBE.pps, lo, Math.max(lo, SBE_PPS_MAX)));
  }
  const pn = sbeEl('sbeProgName');
  if (pn) {
    const n = SBE.clips.length;
    pn.textContent = n + ' clip' + (n === 1 ? '' : 's') + ' · ' +
                     sbeFmtTime(sbeFilmDuration(SBE.clips));
  }
  // THE PROGRAM MONITOR'S EMPTY STATE WAS MARKUP NOBODY FILLED. The element
  // and its style shipped with the two-monitor pass and nothing ever set its
  // text, so the source monitor greeted an empty state with a sentence while
  // the program monitor showed a black rectangle and a 10px chip — two
  // monitors speaking two languages about the same condition.
  const pe = sbeEl('sbeStageEmpty');
  if (pe) {
    if (SBE.clips.length) { pe.hidden = true; pe.textContent = ''; }
    else {
      pe.textContent = T('editor.nothing_on_the_timeline_yet', 'Nothing on the timeline yet. Drag a clip from the ')
                     + T('editor.media_pool_or_press_on', 'media pool, or press + on one.');
      pe.hidden = false;
    }
  }
  // The source monitor's own chrome — same rule, one painter.
  sbePaintSource();
  // unplaced
  const wrap = sbeEl('sbeUnplacedWrap');
  const list = SBE.unplaced || [];
  wrap.hidden = !list.length;
  // With the rail closed the offer is a count on the bar under the picture;
  // clicking it opens the rail, where Place lives.
  const ub = sbeEl('sbeUnplacedBtn');
  if (ub) {
    ub.hidden = !list.length || !!SBE.inspect;
    ub.textContent = list.length + T('editor.rendered_not_placed', ' rendered, not placed');
  }
  if (list.length) {
    sbeEl('sbeUnplaced').innerHTML = list.map((u, i) => {
      const at = (u.slot && u.slot.film_start !== undefined)
        ? sbeNum(u.slot.film_start) : sbeFilmDuration(SBE.clips);
      // The timecode is the same on every row, so it belongs on the button's
      // title rather than repeated thirteen times down a 230px column.
      // FILM-08: a "Swap in" offer when this take was rendered for a hole a
      // clip is already sitting in — an alternate (P1_s2, P2_s1…) of a shot
      // that already has SOMETHING on the timeline, not a hole waiting to be
      // filled. Matched by slot, not by `n`: the alternates are separate
      // shots the planner made for the same position, so `n` differs.
      const target = (u.slot && u.slot.film_start !== undefined)
        ? (SBE.clips || []).find(x => Math.abs(sbeNum(x.film_start) - sbeNum(u.slot.film_start)) < 0.05)
        : null;
      const swap = (target && !target.locked)
        ? '<button type="button" class="ghost-btn" onclick="sbeSwapIn(' + i + ')" ' +
          'title="Replaces shot ' + escapeHtml(String(target.n !== undefined && target.n !== null ? target.n : '')) +
          ' on the timeline with this take. Same slot, same trim, adjustments and transitions kept.">' +
          T('editor.swap_in_for_shot', 'Swap in for shot ') + escapeHtml(String(target.n !== undefined && target.n !== null ? target.n : '?')) +
          '</button>'
        : '';
      return '<span class="sbe-chip" title="' +
        escapeHtml((u.title || ('shot ' + u.n)) + T('editor.would_land_at', ' — would land at ') +
                   sbeFmtTime(at)) + '">' +
        '<b>' + escapeHtml(sbeNiceName(u.title || ('shot ' + u.n))) + '</b>' +
        '<span>' + escapeHtml(u.duration_s ? sbeNum(u.duration_s).toFixed(1) + 's' : (u.pass || '')) + '</span>' +
        '<button type="button" class="ghost-btn" onclick="sbePlace(' + i + ')">Place</button>' + swap + '</span>';
    }).join('');
  }
  // prepare
  const job = SBE.prepare || {};
  const running = job.state === 'running';
  sbeEl('sbePrepBtn').disabled = running;
  sbeEl('sbePrepCancel').hidden = !running;
  sbeEl('sbeAutoBtn').disabled = running;
  const bar = sbeEl('sbePrepBar');
  bar.hidden = !running;
  if (running) {
    const total = sbeNum(job.total, 0);
    const pct = total ? Math.min(100, Math.round(sbeNum(job.done) / total * 100)) : 12;
    bar.querySelector('i').style.width = pct + '%';
    const stage = { proxies: T('editor.building_proxies', 'building proxies'), peaks: T('editor.reading_the_waveform', 'reading the waveform'),
                    beats: T('editor.finding_the_beat', 'finding the beat'), start: 'starting' }[job.stage] || job.stage || 'working';
    sbeEl('sbePrepText').textContent = stage +
      (total ? ' · ' + sbeNum(job.done) + ' of ' + total : '') +
      (job.current ? ' · ' + job.current : '');
  } else if (job.state === 'failed') {
    sbeEl('sbePrepText').textContent = T('editor.prepare_failed', 'Prepare failed: ') + (job.error || 'unknown reason');
  } else if (job.state === 'cancelled') {
    sbeEl('sbePrepText').textContent = T('editor.prepare_cancelled_whatever_it_built', 'Prepare cancelled. Whatever it built is kept.');
  } else if (job.state === 'done') {
    const failed = (job.failed || []).length;
    sbeEl('sbePrepText').textContent =
      T('editor.ready', 'Ready · ') + sbeNum(job.built) + ' proxy(s) built' +
      (failed ? ', ' + failed + ' clip(s) could not be read' : '') +
      (job.peaks_error ? ' · ' + job.peaks_error : '') +
      (job.beats_error ? ' · ' + job.beats_error : '') +
      // A grid the ARRANGEMENT has never seen. Prepare found the beat, but only
      // the auto-editor writes it into edit.json — so say that plainly instead
      // of drawing a timeline with no lines on it and letting the user wonder.
      ((job.beats && !SBE.beats)
        ? T('editor.found_the_beat_at', ' · found the beat at ') + Math.round(sbeNum(job.beats.bpm)) +
          T('editor.bpm_this_arrangement_was_cut', ' bpm — this arrangement was cut without it, so Auto-edit is what ') +
          T('editor.puts_the_cuts_on_it', 'puts the cuts on it')
        : '');
  } else {
    sbeEl('sbePrepText').textContent =
      T('editor.the_soundtrack_drives_the_waveform', 'The soundtrack drives the waveform and the beat grid.');
  }
}

// ---------------------------------------------------------------------------
// POINTER: scrub, drag, trim
// ---------------------------------------------------------------------------
function sbeTimeFromEvent(ev, el) {
  const r = el.getBoundingClientRect();
  return Math.max(0, (ev.clientX - r.left + el.scrollLeft * 0) / SBE.pps);
}

function sbeSnapEnabled(ev) {
  const box = sbeEl('sbeSnapOn');
  const on = !box || box.checked;
  return on && !(ev && (ev.altKey || ev.metaKey));   // Alt is the override
}

function sbeOnTrackDown(ev) {
  const track = sbeEl('sbeTrack');
  if (ev.target.closest('.sbe-track-all')) return;      // a button of its own: the track swallowed its press
  SBE.slipHud = undefined;
  // Same as the lane: the flag is a button, not part of the block.
  const badge = ev.target.closest('.sbe-sync');
  if (badge) { ev.preventDefault(); sbeResyncSel(badge.dataset.sync); return; }
  // FILM-05: the song-sync flag — a different button, a different fix.
  const songBadge = ev.target.closest('.sbe-songsync');
  if (songBadge) { ev.preventDefault(); sbeSnapToSong(songBadge.dataset.songsync); return; }
  // FILM-39: the SLOW flag names its own fix, so clicking it runs that fix —
  // Prepare, which builds the proxies — instead of starting a drag.
  const slowFlag = ev.target.closest('.sbe-slow-flag');
  if (slowFlag) {
    ev.preventDefault();
    if (SBE.prepare && SBE.prepare.state === 'running') {
      phosToast(T('editor.prepare_is_already_running_smooth', 'Prepare is already running — smooth scrubbing arrives when it finishes.'), {});
    } else {
      sbePrepare();
    }
    return;
  }
  const gap = ev.target.closest('.sbe-gap');
  if (gap) {
    sbeGenOpen(sbeNum(gap.dataset.gapStart), sbeNum(gap.dataset.gapDur));
    return;
  }
  // A CUT IS A SUBJECT OF ITS OWN. Clicking the mark on a boundary selects
  // the boundary, and the inspector becomes the place to put a transition on
  // it — no lane, no panel, nothing that reads as bolted on.
  const cut = ev.target.closest('.sbe-cut');
  if (cut) {
    ev.preventDefault();
    SBE.txSel = cut.dataset.after;
    SBE.sel = '';
    SBE.ovSel = '';
    sbePaint();
    return;
  }
  const blk = ev.target.closest('.sbe-clip');
  // EMPTY TRACK CLEARS THE SELECTION as well as moving the playhead, which is
  // what every NLE does and what makes ⌘-click and shift-click safe to
  // experiment with: there is always an obvious way back to nothing.
  if (!blk) {
    SBE.txSel = ''; SBE.sel = ''; SBE.selSet = [];
    sbeSeek(sbeTimeFromEvent(ev, track));
    sbePaint();
    return;
  }
  const id = blk.dataset.id;
  SBE.selLane = '';         // a click on the PICTURE means the shot
  SBE.ovSel = '';           // one inspector, one subject
  SBE.txSel = '';
  SBE.audioDrag = null;     // same insurance the lane takes against the other
  const c = sbeById(SBE.clips, id);
  if (!c) return;
  // ---- WHAT THIS CLICK DOES TO THE SELECTION ----------------------------
  // Two of the three modifiers are already taken by this very gesture — ⌘ is
  // ripple-drag and shift was reorder-drag — so the selection cannot simply
  // claim them at pointerdown and hope.
  //
  //   shift  — takes the RANGE, now, because selection feedback that waits
  //            for pointerup feels broken. Reorder therefore moves to
  //            alt+shift (it never snapped, so alt costs it nothing) and to
  //            two named items in the right-click menu.
  //   ⌘/ctrl — cannot be decided here: the same chord means "ripple" once the
  //            pointer moves. Recorded, and resolved on pointerup, and only
  //            if the pointer never moved.
  //   plain  — selects this clip, UNLESS it is already part of a multiple
  //            selection, in which case the selection survives so the drag
  //            that follows can move the whole block. Clicking without
  //            dragging then collapses to this clip on pointerup — the rule
  //            Premiere and Resolve share.
  const meta = !!(ev.metaKey || ev.ctrlKey);
  const already = sbeSelHas(id);
  let toggle = '', collapse = '';
  if (ev.shiftKey && !meta && SBE.sel) sbeSelectRange(id);
  else if (meta) { toggle = id; }
  else if (!already) sbeSelectOne(id);
  else if (sbeSelCount() > 1) { SBE.sel = String(id); collapse = id; }
  else sbeSelectOne(id);
  // A LOCKED SHOT SAYS SO. Until now it refused every drag in silence: the CSS
  // turned the cursor to `not-allowed`, hid both grips, and nothing on screen
  // said why or what to press. The owner hit it while cutting — "trying to
  // drag the video clip from EITHER edge shows a forbidden cursor" — because
  // Lock was the only button that sounded like "keep these two together",
  // which is what re-link now actually does.
  if (c.locked) {
    sbePaint();
    // AND IT NAMES THE OTHER VERB. Lock pins a shot to its place on the film
    // so everything else flows around it; it is NOT the button that makes a
    // clip and its sound travel together, which is what he was reaching for
    // when he pressed it. That one is Link sound.
    phosToast(T('editor.that_shot_is_locked_to_2', 'That shot is locked to its place on the __SEQ__, so it cannot be ')
              + T('editor.moved_or_trimmed_from_either', 'moved or trimmed from either edge — press Unlock on the bar ')
              + T('editor.above_the_tracks_to_move', 'above the tracks. To move a shot and its sound TOGETHER, unlink the ')
              + T('editor.sound_put_it_where_you', 'sound, put it where you want it, then press Link sound.'),
              { duration: 9000 });
    return;
  }
  // THE CORNER HANDLE, before the grips: it sits on top of the left grip's
  // hit area at the head of the block, and a fade drag is the more specific
  // gesture of the two.
  const fh = ev.target.closest('.sbe-fade-h');
  if (fh) {
    const e0 = sbeFx(c);
    SBE.drag = { id: id, mode: 'fade', edge: fh.dataset.fade, x0: ev.clientX,
                 f0: (fh.dataset.fade === 'out') ? e0.fade_out : e0.fade_in,
                 moved: false, before: JSON.stringify(SBE.clips) };
    try { track.setPointerCapture(ev.pointerId); } catch (e) {}
    ev.preventDefault();
    sbePaint();
    return;
  }
  // AN EDGE IS A TRIM WHEREVER YOU GRAB IT. The grips are drawn 9 px wide; a
  // pointer within the edge zone of the block trims even when it lands a
  // pixel outside the grip element — the reach every NLE gives an edge.
  let grip = ev.target.closest('.sbe-grip');
  if (!grip) {
    const br = blk.getBoundingClientRect();
    const EDGE = 10;
    if (ev.clientX - br.left <= EDGE) grip = { classList: { contains: () => false } };
    else if (br.right - ev.clientX <= EDGE) grip = { classList: { contains: (k) => k === 'r' } };
  }
  // ALT+SHIFT IS REORDER. It was shift alone until multi-select needed shift
  // for the range every list in every program answers to. Alt costs the
  // gesture nothing — a reorder chooses a NEIGHBOUR, not a time, so it never
  // snapped to the beat grid that alt suppresses — and the verb also became
  // two named items in the right-click menu, which is strictly easier to find
  // than the modifier it gave up. Free drag stays the default: it is what
  // every arrangement on disk was made with, and it is the one that can open
  // a hole for the generate control to fill.
  //
  // A MULTIPLE SELECTION MAKES THE DRAG A BLOCK SLIDE. Only for `move`: a
  // trim is one clip's edge whatever else is selected, and a reorder chooses
  // one clip's neighbour.
  const many = sbeSelCount() > 1 && sbeSelHas(id);
  // FILM-03: ⌥⌘-DRAG THE BODY IS SLIP. Neither modifier means anything on a
  // body drag today (⌘ alone is ripple, which a bare body-move already
  // reads), so the combination is free, and it is the same chord After
  // Effects and Resolve both already use for it.
  const wantSlip = !grip && ev.altKey && (ev.metaKey || ev.ctrlKey);
  // ⌥-DRAG AN EDGE IS ROLL, but only where there is a cut to roll: the other
  // side of THIS edge has to be a different clip with no gap between them.
  // Anywhere else (the film's own head or tail, or a real hole) alt on an
  // edge falls back to an ordinary trim — there is nothing for it to share.
  let rollWith = null;
  if (grip && ev.altKey && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey) {
    const i = SBE.clips.indexOf(c);
    if (grip.classList.contains('r')) {
      const nb = SBE.clips[i + 1];
      if (nb && !nb.locked && Math.abs(sbeNum(nb.film_start) - sbeNum(c.film_end)) < 1e-6) {
        rollWith = { prevId: c.id, nextId: nb.id };
      }
    } else {
      const nb = SBE.clips[i - 1];
      if (nb && !nb.locked && Math.abs(sbeNum(nb.film_end) - sbeNum(c.film_start)) < 1e-6) {
        rollWith = { prevId: nb.id, nextId: c.id };
      }
    }
  }
  const mode = rollWith ? 'roll'
               : wantSlip ? 'slip'
               : grip ? (grip.classList.contains('r') ? 'trimR' : 'trimL')
               : ((ev.shiftKey && ev.altKey) ? 'reorder'
                  : (many ? 'movemany' : 'move'));
  // FILM-05 item 4: a clip conditioned on the song refuses move/movemany/
  // reorder — see sbeSongLocked. Trim, roll and slip are untouched by this
  // check (none of them can move the offset; slip is how you fix it).
  if (mode === 'move' || mode === 'movemany' || mode === 'reorder') {
    const ids = (mode === 'movemany') ? sbeSelIds() : [id];
    const lockedId = ids.find(i => sbeSongLocked(sbeById(SBE.clips, i)));
    if (lockedId) {
      phosToast(T('editor.that_shot_is_conditioned_on', 'That shot is conditioned on the song, so moving or reordering ')
                + T('editor.it_is_blocked_it_would', 'it is blocked — it would throw off the sync. Use the ♪ badge ')
                + T('editor.snap_to_song_or_slip', '(Snap to song) or slip it instead, or unlink its sound first.'),
                { duration: 8000 });
      return;
    }
  }
  // ⌘ / CTRL IS RIPPLE: the gesture also slides everything after the clip,
  // the way it did before 2026-09-05. Read again on every move so it can be
  // pressed or released mid-drag, as in Premiere.
  SBE.drag = { id: id, mode: mode, x0: ev.clientX, t0: sbeTimeFromEvent(ev, track),
               fs0: sbeNum(c.film_start), fe0: sbeNum(c.film_end), moved: false,
               ripple: !!(ev.metaKey || ev.ctrlKey),
               ids: (mode === 'movemany') ? sbeSelIds() : null,
               s0: sbeNum(c.start), sp: sbeSpeed(c),
               roll: rollWith,
               toggle: toggle, collapse: collapse,
               before: JSON.stringify(SBE.clips) };
  if (mode === 'move' || mode === 'movemany') {
    for (const el of document.querySelectorAll('.sbe-clip')) {
      if (mode === 'move' ? el === blk : sbeSelHas(el.dataset.id)) {
        el.classList.add('is-drag');
      }
    }
  }
  track.classList.toggle('is-ripple', SBE.drag.ripple);
  try { track.setPointerCapture(ev.pointerId); } catch (e) {}
  ev.preventDefault();
  sbePaint();
}

function sbeOnTrackMove(ev) {
  const d = SBE.drag;
  if (!d) return;
  const track = sbeEl('sbeTrack');
  const dt = (ev.clientX - d.x0) / SBE.pps;
  if (Math.abs(ev.clientX - d.x0) > 3) d.moved = true;
  if (!d.moved) return;
  const tol = SBE_SNAP_PX / SBE.pps;
  const snapOn = sbeSnapEnabled(ev);
  const off = (SBE.audio || {}).offset;
  if (d.mode === 'fade') {
    // Dragging INWARD lengthens the ramp, whichever end you grabbed — the
    // gesture every NLE uses, and the only one that reads as "pull the fade
    // out of the corner".
    const dt = (d.edge === 'out') ? -(ev.clientX - d.x0) / SBE.pps
                                  : (ev.clientX - d.x0) / SBE.pps;
    const r = sbeSetFade(SBE.clips, d.id, d.edge, Math.max(0, d.f0 + dt));
    if (r.ok) SBE.clips = r.clips;
    sbePaint();
    return;
  }
  if (d.mode === 'reorder') {
    // No snap: a reorder does not choose a TIME, it chooses a neighbour, and
    // pulling the drop index onto a beat would mean nothing.
    const r = sbeReorderTo(SBE.clips, d.id, Math.max(0, d.t0 + dt));
    if (r.ok) SBE.clips = r.clips;
  } else if (d.mode === 'slip') {
    // FILM-03. No snap: a slip does not choose a TIME either, it chooses
    // which seconds of the take fill a slot that is not moving.
    SBE.clips = JSON.parse(d.before);
    const r = sbeSlip(SBE.clips, d.id, dt * d.sp);
    if (r.ok) { SBE.clips = r.clips; SBE.slipHud = r.applied; }
  } else if (d.mode === 'roll') {
    SBE.clips = JSON.parse(d.before);
    const r = sbeRollEdit(SBE.clips, d.roll.prevId, d.roll.nextId, dt);
    if (r.ok) { SBE.clips = r.clips; SBE.slipHud = r.applied; }
  } else {
    // A SHOT DRAGGED UP ONTO THE SOURCE MONITOR loads there and the track
    // stays exactly as it was — the block springs back while it is over it.
    if (d.mode === 'move') {
      d.toSrc = sbeSrcDropHover(ev, true);
      if (d.toSrc) { SBE.clips = JSON.parse(d.before); sbePaint(); return; }
    }
    // A move or a trim always works from the SNAPSHOT: the model clamps at
    // neighbours, and re-applying deltas to an already-clamped state would
    // let a pointer that kept going drag the clip through the wall.
    // A SHOT WITH NO ROOM EITHER SIDE MOVES BETWEEN THE OTHERS. A plain drag
    // only slides a clip inside its own gaps, so on a film cut end to end
    // (SUNDAY MASS: 17 shots, no gaps) dragging a shot did nothing at all —
    // the model clamped it to where it was and nothing said why. Boxed in,
    // the drag is the reorder ⌘-drag already does: the shot goes where it is
    // dropped and the others close up around it. With a gap beside it, the
    // plain drag still slides it into the gap.
    if (d.boxed === undefined && d.mode === 'move') {
      const was = JSON.parse(d.before);
      const i = was.findIndex(x => String(x.id) === String(d.id));
      const me = was[i];
      const prev = i > 0 ? was[i - 1] : null, next = was[i + 1] || null;
      const tightL = prev ? Math.abs(sbeNum(prev.film_end) - sbeNum(me.film_start)) < 1e-3
                          : sbeNum(me.film_start) < 1e-3;
      const tightR = next ? Math.abs(sbeNum(next.film_start) - sbeNum(me.film_end)) < 1e-3 : false;
      d.boxed = !!(me && next && tightL && tightR);
    }
    const ripple = !!(ev.metaKey || ev.ctrlKey) || (d.mode === 'move' && d.boxed === true);
    d.ripple = ripple;
    track.classList.toggle('is-ripple', ripple);
    SBE.clips = JSON.parse(d.before);
    const o = { ripple: ripple, tight: d.mode === 'move' && d.boxed === true && !(ev.metaKey || ev.ctrlKey) };
    if (d.mode === 'movemany') {
      // THE BLOCK SLIDES BY ONE DELTA, and it is the PRIMARY clip's own start
      // that is snapped — the beat the user is watching is the one under the
      // clip he grabbed, and snapping each member separately would stretch
      // the selection instead of moving it.
      const want = sbeSnapTime(Math.max(0, d.fs0 + dt), SBE.beats, tol, snapOn, off);
      const r = sbeMoveGroup(SBE.clips, d.ids || [], want - d.fs0);
      if (r.ok) SBE.clips = r.clips;
    } else if (d.mode === 'move') {
      const want = sbeSnapTime(Math.max(0, d.fs0 + dt), SBE.beats, tol, snapOn, off);
      const r = sbeMoveTo(SBE.clips, d.id, want, o);
      if (r.ok) SBE.clips = r.clips;
    } else if (d.mode === 'trimL') {
      const want = sbeSnapTime(Math.max(0, d.fs0 + dt), SBE.beats, tol, snapOn, off);
      sbeTrim(SBE.clips, d.id, 'l', want, o);
    } else {
      const want = sbeSnapTime(Math.max(0, d.fe0 + dt), SBE.beats, tol, snapOn, off);
      sbeTrim(SBE.clips, d.id, 'r', want, o);
    }
  }
  sbeDragHudShow(ev, d);
  sbePaint();
}

// SAY WHAT THE DRAG IS DOING. One gesture means move, ripple, reorder, slip,
// roll or trim depending on modifiers and on whether the clip is boxed in
// (then a plain drag reorders). That used to happen silently; a small label
// at the pointer now names the action and, for a move, where the shot lands.
function sbeDragHudLabel(d, ev) {
  if (!d) return '';
  const c = (SBE.clips || []).find(x => String(x.id) === String(d.id));
  const at = c ? ' · ' + sbeFmtTime(c.film_start).replace(/(\.\d)\d$/, '$1') : '';
  if (d.mode === 'reorder') return T('editor.reorder', 'Reorder') + at;
  if (d.mode === 'slip') return T('editor.slip_picture_inside_its_slot', 'Slip (picture inside its slot)');
  if (d.mode === 'roll') return T('editor.roll_the_cut', 'Roll the cut');
  if (d.mode === 'trimL' || d.mode === 'trimR') return (d.ripple ? T('editor.trim_ripple', 'Trim + ripple') : T('editor.trim', 'Trim')) + at;
  // A block move stays inside the gaps even with ⌘ held, so it is a move.
  if (d.mode === 'movemany') return T('editor.move_selection', 'Move selection');
  if (d.mode === 'move') {
    // Boxed in (joined to both neighbours) without ⌘ is the "tight" drag:
    // the shot swaps places. d.ripple is true there too, so it cannot tell
    // the two apart; the held key can.
    const cmd = !!(ev && (ev.metaKey || ev.ctrlKey));
    if (d.boxed === true && !cmd) return T('editor.reorder', 'Reorder') + at;
    if (d.ripple) return T('editor.ripple_moves_everything_after', 'Ripple (moves everything after)') + at;
    return T('editor.move', 'Move') + at;
  }
  return '';
}

function sbeDragHudShow(ev, d) {
  const text = sbeDragHudLabel(d, ev);
  let hud = document.getElementById('sbeDragHud');
  if (!text) { if (hud) hud.hidden = true; return; }
  if (!hud) {
    hud = document.createElement('div');
    hud.id = 'sbeDragHud';
    hud.className = 'sbe-drag-hud';
    document.body.appendChild(hud);
  }
  hud.hidden = false;
  if (hud.textContent !== text) hud.textContent = text;
  hud.style.left = (ev.clientX + 14) + 'px';
  hud.style.top = (ev.clientY - 28) + 'px';
}

function sbeDragHudHide() {
  const hud = document.getElementById('sbeDragHud');
  if (hud) hud.hidden = true;
}

// EVERYTHING A DRAG ON THE TRACK CAN MOVE, in one string. `sbeOnTrackUp` asks
// "did the film actually change" and restores the pointerdown snapshot when it
// did not — dragging a clip left when it is already hard against its neighbour
// is the common case, and without this every such gesture would burn a
// revision and push an undo step that undoes nothing.
//
// SO THE LIST HAS TO BE COMPLETE, and twice now it has not been: a gesture
// whose only effect was on a strip compared equal and was discarded, and then
// a fade did the same. The rule is that every field any `SBE.drag.mode` writes
// belongs here — trimL and trimR move `start`/`end`, move and reorder move
// `film_start`, a ripple moves `audio`, and fade moves `fx`. Named and pure so
// a new mode can be checked against it instead of against a closure.
function sbeDragFingerprint(cs) {
  return (cs || []).map(c => [c.id, c.start, c.end, c.film_start,
                              JSON.stringify(c.audio || null),
                              JSON.stringify(c.fx || null)].join(':')).join('|');
}

function sbeOnTrackUp(ev) {
  const d = SBE.drag;
  SBE.drag = null;
  sbeDragHudHide();
  if (!d) return;
  document.querySelectorAll('.sbe-clip.is-drag').forEach(el => el.classList.remove('is-drag'));
  const trk = sbeEl('sbeTrack'); if (trk) trk.classList.remove('is-ripple');
  if (d.mode === 'move') sbeSrcDropHover(null, false);
  if (d.toSrc) {
    SBE.clips = JSON.parse(d.before);
    const c = SBE.clips.find(x => String(x.id) === String(d.id));
    sbePaint();
    if (!sbeSrcLoadClip(c) && typeof phosToast === 'function') {
      phosToast(T('editor.black_has_no_picture_to', 'Black has no picture to preview.'), { duration: 3000 });
    }
    return;
  }
  // A CLICK, NOT A DRAG — so the two modifiers this gesture shares with the
  // selection finally get to mean the selection. ⌘ could not be decided at
  // pointerdown (the same chord is ripple-drag) and a plain click inside a
  // multiple selection had to wait to find out whether it was the start of a
  // block move or a request to work on this one shot.
  if (!d.moved) {
    if (d.toggle) sbeSelectToggle(d.toggle);
    else if (d.collapse) sbeSelectOne(d.collapse);
    sbePaint();
    return;
  }
  // A DRAG THAT MOVED THE POINTER BUT NOT THE FILM IS NOT AN EDIT. Dragging a
  // clip left when it is already hard against its neighbour is the common case
  // — the maths clamps, nothing lands anywhere new, and without this the
  // document would still come back dirty, stamped `human`, with a revision
  // burned and an undo step that undoes nothing.
  // ...AND THE SOUND IS PART OF THE GEOMETRY. The fingerprint listed four
  // picture fields, so a gesture whose only effect was on a strip — a ripple
  // carrying an unlinked sound, a coupled pair travelling with its picture —
  // compared equal to the state it started from, and this line then RESTORED
  // the snapshot: the edit was discarded, the document was never marked
  // dirty, and the header went on saying "saved · revision N" over work that
  // had just been thrown away.
  // ...AND SO IS THE FADE, which is the SECOND HALF of "not sure that grabbing
  // the top corner is working. I'm not being able to do it." The corner handle
  // was too small to hit — that is the CSS — but on the times he DID hit it,
  // this comparison then threw the result away: `mode: 'fade'` moves `fx` and
  // nothing else, `fx` was not in the fingerprint, so the drag compared equal
  // to the state it started from and the snapshot was restored on pointerup.
  // The ramp followed the pointer the whole way and snapped back the moment he
  // let go. Exactly the bug the paragraph above describes, one field along —
  // which is why the fingerprint is a NAMED function now, listing every field
  // a track drag can move, rather than a closure written to the needs of
  // whichever gesture was being added at the time.
  const before = JSON.parse(d.before);
  if (sbeDragFingerprint(before) === sbeDragFingerprint(SBE.clips)) {
    SBE.clips = before; sbePaint();
    // A drag that travelled but could not land used to spring back with no
    // word. Say why, once, and what to do instead.
    // A real drag only: a click can wobble a few pixels (and the track
    // re-lays out when the inspector opens), which must not read as a
    // failed move.
    const travelled = Math.abs(sbeNum(ev && ev.clientX, d.x0) - d.x0);
    if (d.moved && travelled >= 12 && !SBE.noRoomTold && (d.mode === 'move' || d.mode === 'movemany')
        && typeof phosToast === 'function') {
      SBE.noRoomTold = true;   // once per session: hard-against is common
      phosToast(d.mode === 'movemany'
        ? T('editor.no_room_there_for_the', 'No room there for the selection. Trim a neighbour first, or move the clips one at a time.')
        : T('editor.no_room_there_trim_a', 'No room there. Trim a neighbour first, or hold ⌘ while ')
          + T('editor.dragging_to_push_the_later', 'dragging to push the later shots along.'), { duration: 4000 });
    }
    return;
  }
  // The drag mutated SBE.clips live so the block could follow the pointer;
  // register the ONE undo step now, from the snapshot taken on pointerdown.
  SBE.undo.push(d.before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

function sbeSeek(t) {
  const dur = Math.max(sbeFilmDuration(SBE.clips), 0);
  // A CLICK WHILE PLAYING PLAYS ON FROM THERE, the way every editor does.
  // It used to move the playhead and load the frame into the paused picture
  // element while the transport still read "playing": the picture froze on
  // that frame (no clock ran it) and the score played on from the OLD place
  // until the next cut re-synced it. Measured in the app's web view on
  // SUNDAY MASS (2 Nov): a click at 0:40 while playing from 0:03 left the
  // playhead parked at 40.00 for 2.7 s with the score at 0:05.7.
  if (SBE.playing) {
    sbeStop();
    SBE.playhead = Math.max(0, Math.min(dur, sbeNum(t)));
    sbePaintHead();
    sbeShowFrameAt(SBE.playhead).then(() => { if (!SBE.playing && SBE.open) sbePlay(); });
    return;
  }
  SBE.playhead = Math.max(0, Math.min(dur, sbeNum(t)));
  sbePaintHead();
  // A SCRUB LANDS ON THE RIGHT SOURCE SECOND. Forced, because the ground has
  // moved: the slip tolerance is for drift during playback, not for a seek.
  sbeStripSync(true);
  sbeShowFrameAt(SBE.playhead);
}

// ---------------------------------------------------------------------------
// PREVIEW — one <video>, proxies, and no pretence of frame accuracy
// ---------------------------------------------------------------------------
function sbeClipUrl(c) {
  // A STILL IS SERVED BY /image, NOT /file. `/file` is OUTPUT-bound and the
  // image library lives under panel_uploads — so the obvious fallback here
  // would 404 every still in the panel. `/image` already accepts OUTPUT,
  // UPLOADS and the state dir, which is exactly the set the pool draws from.
  if (sbeKind(c) === 'still') {
    return '/image?path=' + encodeURIComponent(c.path);
  }
  if (c.proxy && SBE.proxyUrl) {
    return SBE.proxyUrl + encodeURIComponent(String(c.proxy).split('/').pop());
  }
  return '/file?path=' + encodeURIComponent(c.path);
}

function sbeLoadInto(v, c, at) {
  return new Promise(resolve => {
    // The picture used to be hard-muted here, on the reasoning that sound comes
    // from the soundtrack <audio> and Chrome refuses unmuted autoplay. Both
    // halves were wrong once proxies carried an audio track: most timelines have
    // no soundtrack at all, and their sound — dialogue, the thing you are
    // cutting on — lives in the clips. Play is user-initiated, so there is
    // activation to spend; sbePlay falls back to muted if Chrome disagrees.
    // THE THIRD OUTPUT. The render drops the clip's lane and the export
    // disables its audio track; the preview has to agree or the one place the
    // user checks his work is the one place the decision does not exist.
    //
    // ...AND IT YIELDS TO THE STRIP PLAYER. A clip whose sound is described
    // separately is played by `sbeStripSync` at the strip's own film position;
    // leaving it on the picture element too would play those seconds twice,
    // a beat apart.
    v.muted = !!SBE.muted || !sbePictureCarriesSound(c);
    v.volume = 1;
    v.playsInline = true;
    // THE CLIP'S SPEED IS THE ELEMENT'S RATE. The browser plays the same
    // seconds of the take at the rate the render's `setpts` will, so the
    // preview and the file agree about how fast the shot goes by.
    try { v.playbackRate = sbeSpeed(c); } catch (e) {}
    const url = sbeClipUrl(c);
    const seek = () => {
      const t = Math.max(0, Math.min(sbeNum(c.end) - 1e-3, sbeNum(at)));
      const done = () => { v.removeEventListener('seeked', done); resolve(); };
      v.addEventListener('seeked', done);
      try { v.currentTime = t; } catch (e) { v.removeEventListener('seeked', done); resolve(); }
      setTimeout(() => { v.removeEventListener('seeked', done); resolve(); }, 2500);
    };
    if (v.dataset.src === url && v.readyState >= 1) { seek(); return; }
    // THE SAME FILE, STILL ARRIVING. The preloader may have started this very
    // file on the spare a moment ago; assigning the src again would throw that
    // load away and start it over, which is the delay the preload exists to
    // remove. Wait for the load already under way instead.
    if (v.dataset.src === url && !v.error && v.networkState !== 3) {
      const ready = () => { v.removeEventListener('loadedmetadata', ready); seek(); };
      v.addEventListener('loadedmetadata', ready);
      setTimeout(() => { v.removeEventListener('loadedmetadata', ready); resolve(); }, 2500);
      return;
    }
    v.dataset.src = url;
    // A later load may have replaced this one on the same element (the spare
    // is shared by the preloader and the cut); only the newest file seeks.
    const meta = () => { v.removeEventListener('loadedmetadata', meta);
                         if (v.dataset.src === url) seek(); else resolve(); };
    v.addEventListener('loadedmetadata', meta);
    const fail = () => { v.removeEventListener('error', fail); resolve(); };
    v.addEventListener('error', fail);
    v.src = url;
    try { v.load(); } catch (e) {}
  });
}

// ---------------------------------------------------------------------------
// TWO PICTURES, ONE ON SCREEN — why a cut is never black
// ---------------------------------------------------------------------------
// Pointing the visible <video> at the next clip's file is what made every cut
// flash black: WebKit drops the old picture the moment `src` changes and paints
// the element's own black until the new file has decoded its first frame
// after the seek. Measured in the app's own web view on a 17-clip film: all 16
// cuts went black, 60-200 ms each. Chrome tends to hold the old frame, which
// is why a desktop browser never showed it.
//
// So the stage owns two elements, `sbeVideo` and `sbeVideoB`. One is LIVE (on
// screen, carries the sound); the other is the SPARE. A new file is only ever
// loaded into the spare, off screen, and the two trade places in one
// synchronous step once the spare holds the decoded frame. The live element
// is never handed a new `src` while it is showing, so the stage always has a
// real picture on it. While a clip plays, the next clip is loaded and seeked
// on the spare ahead of time (sbePreloadNext), so most cuts are a swap with
// no wait at all.
//
// The spare is hidden with opacity like everything else on this stage, never
// display:none — WebKit will not load a display:none <video>.
function sbeVid() { return sbeEl(SBE.vidLive === 'sbeVideoB' ? 'sbeVideoB' : 'sbeVideo'); }
function sbeVidSpare() { return sbeEl(SBE.vidLive === 'sbeVideoB' ? 'sbeVideo' : 'sbeVideoB'); }
function sbeVids() { return [sbeEl('sbeVideo'), sbeEl('sbeVideoB')].filter(Boolean); }
// Both pictures off: a still, a slug or a hole is on the stage. It also
// cancels a video still being staged, so a slow load cannot land on top of
// the still that replaced it. `pause` is for the transport; a scrub that
// lands on a still has nothing playing to stop.
function sbeVidsOff(pause) {
  SBE.vidGen = (SBE.vidGen || 0) + 1;
  for (const el of sbeVids()) {
    if (pause !== false) { try { el.pause(); } catch (e) {} }
    el.classList.remove('is-on');
    if (el.style) el.style.opacity = '';
  }
}

// The source second of `c` that film second `t` shows, clamped the way
// sbeLoadInto clamps it, so "is the spare already there" compares like with like.
function sbeVidTarget(c, at) {
  return Math.max(0, Math.min(sbeNum(c.end) - 1e-3, sbeNum(at)));
}
// Is this element holding a decoded frame of `url` at source second `t`?
function sbeVidHolds(el, url, t) {
  return !!el && el.dataset.src === url && el.readyState >= 2 && !el.seeking
      && Math.abs(sbeNum(el.currentTime) - t) < 0.5 / sbeFps();
}

// WAIT FOR THE FRAME, NOT THE SEEK. 'seeked' says the position moved; the
// picture can still be on its way to the compositor. requestVideoFrameCallback
// fires when a frame is ready to present; a paused, freshly seeked element in
// WebKit may never fire it, so readyState >= 2 (the current frame is decoded)
// plus a short ceiling is the floor of the wait.
function sbeVidFrameReady(el) {
  return new Promise(resolve => {
    if (!el) { resolve(); return; }
    let done = false;
    const end = () => { if (!done) { done = true; resolve(); } };
    if (el.readyState >= 2) {
      if (typeof el.requestVideoFrameCallback === 'function') {
        try { el.requestVideoFrameCallback(end); } catch (e) {}
        setTimeout(end, 40);
      } else {
        end();
      }
      return;
    }
    const on = () => { el.removeEventListener('loadeddata', on); el.removeEventListener('canplay', on); end(); };
    el.addEventListener('loadeddata', on);
    el.addEventListener('canplay', on);
    setTimeout(() => { el.removeEventListener('loadeddata', on); el.removeEventListener('canplay', on); end(); }, 400);
  });
}

// THE SWAP. One synchronous step: the incoming element (already holding its
// decoded frame) turns on and starts, the outgoing one turns off and pauses,
// and the clip's look and fade go on the new live picture — so the browser
// paints one state or the other and never a third.
//
// The element that just went off is NOT handed the next clip's file at once.
// It waits a quarter of a second (SBE_VID_SETTLE_MS) before sbePreloadNext may
// load into it: re-sourcing a <video> in the frames right after it was on
// screen is the one step that still showed black in the app's web view.
const SBE_VID_SETTLE_MS = 250;
function sbeVidSwap(c, play) {
  const live = sbeVid(), spare = sbeVidSpare();
  if (!spare || spare === live) return live;
  try { spare.muted = !!SBE.muted || !sbePictureCarriesSound(c); spare.playbackRate = sbeSpeed(c); } catch (e) {}
  spare.classList.add('is-on');
  if (play) { try { const p = spare.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
  if (live) {
    live.classList.remove('is-on');
    if (live.style) live.style.opacity = '';
    try { live.pause(); } catch (e) {}
  }
  SBE.vidLive = spare.id;
  SBE.vidSettleAt = Date.now() + SBE_VID_SETTLE_MS;
  sbeApplyPreviewGrade(c, sbeFraming(c));
  sbeFadePaint();
  return spare;
}

// PUT FILM SECOND `at` OF VIDEO CLIP `c` ON THE STAGE without the stage ever
// going black. Resolves to the element now showing it, or null when a later
// request overtook this one (a fast scrub) — the later one owns the stage.
// `play`: the transport is running, so the incoming clip starts as it goes on.
async function sbeStageVideo(c, at, play) {
  const gen = SBE.vidGen = (SBE.vidGen || 0) + 1;
  const url = sbeClipUrl(c);
  const t = sbeVidTarget(c, at);
  const live = sbeVid(), spare = sbeVidSpare();
  if (!spare) {                       // a page without the second element
    await sbeLoadInto(live, c, at);
    if (live) live.classList.add('is-on');
    return live;
  }
  // 1. The spare is already there (the preloader got to it first): a cut.
  if (sbeVidHolds(spare, url, t)) return sbeVidSwap(c, play);
  // 2. The same file is already live (a split, a scrub inside one clip): a seek
  //    on the element that is showing holds its last frame until the new one
  //    lands, so there is nothing to hide.
  if (live && live.dataset.src === url && live.readyState >= 1) {
    await sbeLoadInto(live, c, at);
    if (gen !== SBE.vidGen) return null;
    live.classList.add('is-on');
    return live;
  }
  // 3. A file nobody has: load it OFF SCREEN, wait for its frame, then swap.
  //    The live element keeps showing the outgoing picture the whole time.
  await sbeLoadInto(spare, c, at);
  if (gen !== SBE.vidGen) return null;
  await sbeVidFrameReady(spare);
  if (gen !== SBE.vidGen) return null;
  return sbeVidSwap(c, play);
}

// THE NEXT CUT, PREPARED WHILE THIS CLIP PLAYS. The spare loads the next video
// clip and seeks it to its in-point, so when the playhead reaches the cut
// sbeStageVideo finds it waiting (case 1) and the cut costs nothing. Paused and
// silent until then; a still, a slug or the end of the film needs nothing.
function sbePreloadNext(c) {
  const spare = sbeVidSpare();
  if (!spare || !c) return;
  // Just off screen: give it SBE_VID_SETTLE_MS before it takes a new file.
  const wait = sbeNum(SBE.vidSettleAt, 0) - Date.now();
  if (wait > 0) {
    clearTimeout(SBE.preloadTimer);
    SBE.preloadTimer = setTimeout(() => { if (SBE.curId === c.id) sbePreloadNext(c); }, wait + 5);
    return;
  }
  const next = SBE.clips[SBE.clips.indexOf(c) + 1];
  if (!next || sbeKind(next) !== 'video') return;
  if (sbeVidHolds(spare, sbeClipUrl(next), sbeVidTarget(next, sbeNum(next.start)))) return;
  try { spare.pause(); } catch (e) {}
  sbeLoadInto(spare, next, sbeNum(next.start));
}

// The line under the program monitor for a video clip. Shared by the scrub
// (sbeShowFrameAt) and the cut (sbeEnter): the line used to be written only on
// a scrub, so during playback it kept naming the shot playback started on.
function sbeProgInfoVideo(c) {
  sbeProgInfo((c.title || String(c.path || '').split('/').pop()) + ' · ' + sbeNum(c.start).toFixed(2) + '–' +
              sbeNum(c.end).toFixed(2) + (c.proxy ? '' : T('editor.source', ' · source')),
              c.proxy ? '' : T('editor.source_slow_to_seek_run', 'SOURCE — slow to seek. Run Prepare (A2 head ▾) for proxies.'));
}

async function sbeShowFrameAt(t) {
  const v = sbeVid();
  const img = sbeEl('sbeStill');
  if (!v) return;
  // THE OVERLAY LANE IS NOT THE PICTURE'S BUSINESS, so it is painted BEFORE
  // any of the picture's early returns. A card may outlive the last shot —
  // that is the whole reason the render pads the base with black — and this
  // function bails out as soon as no clip covers the playhead, which left the
  // card stuck on screen at full opacity past its own end. Caught on the test
  // panel, not by a unit test.
  sbeOvPaint(t);
  sbeCaptionStage(t);
  const c = sbeClipAt(SBE.clips, t);
  SBE.curId = c ? c.id : '';
  if (!c) {
    sbeVidsOff(false);
    if (img) img.classList.remove('is-on');
    sbeProgInfo(SBE.clips.length ? T('editor.nothing_plays_here', 'nothing plays here') : T('editor.no_clips', 'no clips'), '');
    return;
  }
  const kind = sbeKind(c);
  // The grade goes on with the picture it belongs to: here for a still or a
  // slug, at the swap for a video (sbeStageVideo), never early onto the
  // outgoing frame.
  if (kind !== 'video') sbeApplyPreviewGrade(c, sbeFraming(c));
  if (kind === 'slug') {
    // NO FILE, SO NOTHING TO LOAD. Both layers off leaves the stage's own
    // black, which is the frame the render will write — the one case where the
    // preview is not an approximation at all.
    sbeVidsOff(false);
    if (img) img.classList.remove('is-on');
    sbeProgInfo(T('editor.black_2', 'black · ') + sbeLen(c).toFixed(2) + 's', '');
    sbePaintTrack();
    return;
  }
  if (kind === 'still') {
    // An <img> cannot land on the wrong frame and cannot be slow to seek, so
    // a still never reaches the missing-proxy path the badge exists to warn
    // about. Swap the src only when it changed — reassigning it re-decodes.
    sbeVidsOff(false);
    if (img) {
      const url = sbeClipUrl(c);
      if (img.getAttribute('src') !== url) img.src = url;
      img.classList.add('is-on');
    }
    sbeProgInfo((c.title || String(c.path || '').split('/').pop()) + T('editor.still', ' · still · ') +
                sbeLen(c).toFixed(2) + 's', '');
    sbePaintTrack();
    return;
  }
  // The still (if one was up) stays on until the video has a frame to show.
  const shown = await sbeStageVideo(c, sbeNum(c.start) + (t - sbeNum(c.film_start)) * sbeSpeed(c));
  if (!shown) return;                 // a later scrub owns the stage now
  shown.classList.add('is-on');
  if (img) img.classList.remove('is-on');
  sbeApplyPreviewGrade(c, sbeFraming(c));
  sbeProgInfoVideo(c);
  // A SCRUB SHOWS THE TRUE OPACITY at the second it landed on, which is the
  // only way a fade can be judged without playing the whole clip.
  sbeFadePaint(t);
  sbePaintTrack();
}

// ---------------------------------------------------------------------------
// THE SOURCE MONITOR — the left screen
// ---------------------------------------------------------------------------
// A pool row is a path and a title, not a clip: it has no proxy of its own
// until it lands on the track, and a row from the Generations tab has never
// been near this document. So the URL is the proxy of a clip already cut from
// the same file when there is one, and the file itself when there is not.
// That is fine here in a way it would not be on the timeline: a source
// monitor plays forward from zero, it does not scrub, so the 235 ms seek that
// makes source files useless under a playhead never happens.
function sbeSrcUrl(row) {
  if (!row || !row.path) return '';
  if (row.kind === 'still') return '/image?path=' + encodeURIComponent(row.path);
  const cut = (SBE.clips || []).find(c => c.path === row.path && c.proxy);
  if (cut && SBE.proxyUrl) {
    return SBE.proxyUrl + encodeURIComponent(String(cut.proxy).split('/').pop());
  }
  return '/file?path=' + encodeURIComponent(row.path);
}

// CLICKING A ROW WATCHES IT. It does not add it — that was the old verb for
// the whole row and it is now the + at the row's right edge, which is the
// swap the two-screen layout is for: "you can watch the clips before you add
// them".
function edPoolPreview(i) {
  // A drag ends in a click event on the row it started from. edPoolAdd has
  // carried this guard since drag-to-drop shipped; the preview needs it for
  // the same reason, or every drop would also change the left screen.
  if (ED.suppressClick) { ED.suppressClick = false; return; }
  const list = document.getElementById('edPoolList');
  const row = ((list || {})._rows || [])[i];
  if (!row) return;
  SBE.source = row;
  SBE.srcIndex = i;
  // Mark the row in place rather than repainting the list: a repaint drops
  // and re-attaches every thumbnail's src, which is sixty decoders for a
  // one-class change.
  list.querySelectorAll('.ed-pool-row').forEach((el, k) =>
    el.classList.toggle('is-source', k === i));
  sbeSrcLoad(row);
  sbePaintSource();
}

function sbeSrcLoad(row) {
  const v = sbeEl('sbeSrcVideo');
  const img = sbeEl('sbeSrcStill');
  const empty = sbeEl('sbeSrcEmpty');
  if (empty) empty.hidden = true;
  const url = sbeSrcUrl(row);
  if (row.kind === 'still') {
    sbeSrcStop();
    if (v) { try { v.pause(); } catch (e) {} v.classList.remove('is-on'); }
    if (img) {
      if (img.getAttribute('src') !== url) img.src = url;
      img.classList.add('is-on');
    }
    return;
  }
  if (img) img.classList.remove('is-on');
  if (!v) return;
  if (v.getAttribute('src') !== url) { v.src = url; try { v.load(); } catch (e) {} }
  v.classList.add('is-on');
  // Clicking a clip means "let me see it", so it plays. The program stops
  // first — one picture, one soundtrack, one thing to listen to.
  sbeSrcPlay();
}

async function sbeSrcPlay() {
  const v = sbeEl('sbeSrcVideo');
  if (!v || !SBE.source || SBE.source.kind === 'still') return;
  sbeStop();                      // the program yields; they never overlap
  v.muted = !!SBE.muted;
  v.volume = 1;
  SBE.srcPlaying = true;
  try { await v.play(); }
  catch (e) {
    // NOT EVERY REJECTED play() IS AN AUTOPLAY REFUSAL. Calling pause() while
    // a play promise is pending rejects it with AbortError — and pressing
    // Play on the program does exactly that, on purpose. The first version of
    // this caught that abort, decided the browser had blocked sound, muted
    // the editor and started the source playing again UNDER the program.
    // Measured: source paused:false, readyState 0, and a muted timeline.
    if (!SBE.srcPlaying) return;                 // stopped on purpose; stay stopped
    if (e && e.name === 'AbortError') return;
    // Same autoplay bargain the program makes: losing the sound beats losing
    // the picture, and a Play button that visibly does nothing is worse still.
    if (!v.muted) {
      v.muted = true;
      sbeSetMute(true, T('editor.browser_blocked_sound_click_to', 'browser blocked sound — click 🔊 to unmute'), false);
      try { await v.play(); } catch (e2) {}
    }
  }
  sbePaintSource();
}

function sbeSrcStop() {
  const v = sbeEl('sbeSrcVideo');
  SBE.srcPlaying = false;
  if (v) { try { v.pause(); } catch (e) {} }
  sbePaintSource();
}

function sbeSrcToggle() { SBE.srcPlaying ? sbeSrcStop() : sbeSrcPlay(); }

// The button under the left screen. Exactly the + on the row, by construction:
// same function, same index, same server call, and now the same PLACE (the
// playhead; ⌥ for the end). It used to append while its tooltip promised
// the row's behaviour.
function sbeSrcAdd(ev) {
  if (!SBE.source || SBE.srcIndex < 0) return;
  edPoolAdd(SBE.srcIndex, (ev && ev.altKey) ? undefined : SBE.playhead);
}

// WHAT IS UNDER THE PLAYHEAD, in the strip under the picture. The badge on the
// picture used to carry this and hid the top of the frame — "the name of the
// clip in the full screen is hiding a part of what is visible". It now carries
// only a WARNING (a clip with no proxy), and only on hover.
function sbeProgInfo(text, warn) {
  const el = sbeEl('sbeProgClip');
  if (el) { el.textContent = text || ''; el.title = text || ''; }
  const badge = sbeEl('sbeBadge');
  if (badge) {
    badge.textContent = warn || '';
    badge.hidden = !warn;
    if (badge.classList) badge.classList.toggle('is-warn', !!warn);
  }
}

function sbePaintSource() {
  const mon = sbeEl('sbeSrcMon');
  if (mon) mon.hidden = !sbeSrcShown();
  const row = SBE.source;
  // FILM-37: collapsed to a rail while nothing is loaded — see the CSS
  // comment on .sbe-mon-src.is-empty for why. `!row` is the exact same test
  // the rest of this function already uses to decide "nothing loaded", so
  // the collapse can never show one answer while the bar says another.
  if (mon && mon.classList) mon.classList.toggle('is-empty', !row);
  const name = sbeEl('sbeSrcName');
  const add = sbeEl('sbeSrcAddBtn');
  const play = sbeEl('sbeSrcPlayBtn');
  const badge = sbeEl('sbeSrcBadge');
  const empty = sbeEl('sbeSrcEmpty');
  if (!name) return;
  if (!row) {
    name.textContent = T('editor.nothing_loaded', 'Nothing loaded');
    if (add) add.disabled = true;
    if (play) { play.disabled = true; sbePlayGlyph('sbeSrcPlayBtn', 'sbeSrcPlayUse', false); }
    if (badge) badge.hidden = true;
    if (empty) empty.hidden = false;
    return;
  }
  const secs = sbeNum(row.duration_s, 0);
  name.textContent = (row.title || String(row.path || '').split('/').pop() || 'clip') +
    (secs ? ' · ' + secs.toFixed(1) + 's' : '');
  name.title = row.path || '';
  // Disabled when the row is no longer in the painted pool — a search or a
  // tab change can take it away, and an Add that pointed at whatever moved
  // into that slot would put the wrong clip on the film.
  if (add) add.disabled = !(SBE.open && SBE.id) || SBE.srcIndex < 0;
  if (play) {
    play.disabled = (row.kind === 'still');
    sbePlayGlyph('sbeSrcPlayBtn', 'sbeSrcPlayUse', SBE.srcPlaying);
  }
  if (empty) empty.hidden = true;
  if (badge) {
    // The same honesty the program badge carries: say when the picture is the
    // source file rather than a proxy, because that is the slow one.
    const proxied = (SBE.clips || []).some(c => c.path === row.path && c.proxy);
    badge.hidden = false;
    badge.textContent = (row.kind === 'still') ? 'still'
      : (proxied ? 'proxy' : T('editor.source_file', 'source file'));
  }
}

// What the soundtrack does to the clips' own sound. Lives on the edit so it
// survives a reload and so the render uses what the screen is showing.
function sbeMusicMode() {
  const el = sbeEl('sbeMusicMode');
  return (el && el.value === 'replace') ? 'replace' : 'under';
}

// SETTING A CONTROL TO WHAT IT ALREADY SAYS IS NOT AN EDIT. `sbeAdopt` calls
// this on every load to make the dropdown agree with the document — and it
// was marking that document dirty and queueing a write, so EVERY OPEN of
// every film produced a save the user never made. Under the old autosave that
// was silent revision churn; under drafts it would have been worse, because
// the backup lane would have overwritten an unanswered recovery offer with
// the very arrangement the offer existed to replace.
function sbeSetMusicMode(v) {
  const mode = (v === 'replace') ? 'replace' : 'under';
  const el = sbeEl('sbeMusicMode');
  if (el) el.value = mode;
  if (SBE.audio) {
    if (String(SBE.audio.mode || 'under') === mode) return;
    // FILM-33: THROUGH THE ONE WRITER, LIKE EVERY OTHER SOUNDTRACK GESTURE.
    // This used to mutate `SBE.audio.mode` in place. A clean save replaces
    // `SBE.edit` with a FRESH object built from the server's answer
    // (`SBE.edit = Object.assign({}, r.edit || {}, ...)`) but never touches
    // `SBE.audio` — so after the first save the two silently point at
    // different objects, and every mode change after that mutates the
    // orphaned one. `sbeSaveBody` reads `SBE.edit.audio`, so the change was
    // real on screen and never reached the file: "Replace" (the music-video
    // mode) reopened as "Under", the clips' own audio back beneath the song.
    // `sbeSetAudio` writes both references to the same new object;
    // `sbeMusicCommit` gives the change undo and the queued backup every
    // other soundtrack edit already gets.
    const beforeJson = JSON.stringify(SBE.audio);
    sbeSetAudio(Object.assign({}, SBE.audio, { mode: mode }));
    sbeMusicCommit(beforeJson);
  }
  // Only `replace` needs saying: it is the one that destroys something.
  const warn = sbeEl('sbeMusicWarn');
  if (warn) {
    warn.hidden = (mode !== 'replace');
    warn.textContent = T('editor.any_dialogue_in_the_clips', 'any dialogue in the clips is lost');
  }
}

// ---------------------------------------------------------------------------
// THE MEDIA POOL — three sources, one verb
// ---------------------------------------------------------------------------
// `ED.src` is which source is showing, `ED.rows` is what it holds. Nothing is
// cached across sources on purpose: the gallery changes while you cut, and a
// pool that shows yesterday's list is worse than a pool that takes 40 ms.
window.ED = { src: 'film', rows: [], films: [], film: '', loading: false,
              limit: 60, io: null, drag: null, suppressClick: false,
              // What THIS session uploaded, kept in front of the list. The
              // server puts an image somewhere the gallery already walks and a
              // clip somewhere the uploads route lists, so both come back on
              // their own — but `list_outputs` holds a file back for two
              // seconds while it decides nobody is still writing it, and "it
              // appears in a moment" is not what "immediately" means.
              uploaded: [] };

function edPoolSrc(name) {
  ED.src = name;
  const sel = document.getElementById('edPoolSrcSelect');
  if (sel && sel.value !== name) sel.value = name;
  const pick = document.getElementById('edPoolFilm');
  if (pick) pick.hidden = (name !== 'other');
  // Upload belongs to the source that shows what was uploaded.
  const up = document.getElementById('edPoolUploadBtn');
  if (up) up.hidden = (name !== 'images');
  // Black and titles are pictures; the Sound tab has the Room tone card there.
  const make = document.querySelector('.ed-pool-make');
  if (make) make.hidden = (name === 'sound');
  ED.limit = 60;
  edPoolRefresh();
}

// BRING YOUR OWN FILE. "You cannot upload your own images and insert them
// into the timeline" — and a clip from a phone is the same feature, so both
// are taken. One request per file so a rejected one names itself instead of
// failing a batch, and the answers go straight to the front of the pool.
async function edPoolUpload(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const btn = document.getElementById('edPoolUploadBtn');
  if (btn) { btn.disabled = true; btn.textContent = T('editor.uploading', 'Uploading…'); }
  const bad = [];
  let done = 0;
  for (const f of list) {
    const fd = new FormData();
    fd.append('file', f);
    let r;
    try {
      r = await (await fetch('/storyboard/edit/upload',
                             { method: 'POST', body: fd })).json();
    } catch (e) { r = { ok: false, error: String(e) }; }
    if (r && r.ok) {
      done++;
      ED.uploaded = [edPoolUploadRow(r)].concat(
        (ED.uploaded || []).filter(x => x.path !== r.path));
    } else {
      bad.push((f.name || 'file') + ' — ' + ((r && r.error) || 'upload failed'));
    }
  }
  if (btn) { btn.disabled = false; btn.textContent = T('editor.upload', 'Upload'); }
  if (ED.src !== 'images') edPoolSrc('images'); else await edPoolRefresh(true);
  if (done) {
    phosToast(done + (done === 1 ? T('editor.file_is', ' file is') : T('editor.files_are', ' files are')) +
              T('editor.in_the_pool_press_to', ' in the pool — press + to put it at the playhead, or drag it ')
              + T('editor.onto_the_track', 'onto the track.'),
              { kind: 'success', duration: 5000 });
  }
  for (const msg of bad) phosToast(msg, { kind: 'danger', duration: 7000 });
}

// "The_Line_Shot_2_Close_up.png": in a narrow list the project's name hid which shot it is.
function edStillTitle(name) {
  const m = /^(?:\d+_)?(.+)_((?:Shot|Circle)_\d+(?:_.+?)?)\.\w+$/.exec(name || '');
  return m ? (m[2] + ' · ' + m[1]).replace(/_/g, ' ') : name;
}

// One upload's answer, as the row shape every pool source produces.
function edPoolUploadRow(r) {
  const still = String(r.kind || 'still') === 'still';
  return {
    path: r.path, title: r.title || String(r.path || '').split('/').pop(),
    kind: still ? 'still' : undefined,
    sub: T('editor.uploaded', 'uploaded · ') + (still ? 'still' : 'clip') +
         (r.duration_s ? ' · ' + sbeNum(r.duration_s).toFixed(1) + 's' : ''),
    duration_s: still ? SBE_STILL_SECONDS : r.duration_s,
    uploaded: true,
  };
}

// One row shape for all three sources, so the paint and the click do not have
// to know where a clip came from: {path, title, sub, duration_s, from, only}.
async function edPoolRefresh(force) {
  const list = document.getElementById('edPoolList');
  const note = document.getElementById('edPoolNote');
  if (!list) return;
  if (ED.loading) { ED.again = true; return; }                       // another list was picked meanwhile: that one next
  ED.loading = true;
  if (force) ED.limit = 60;
  list.innerHTML = '<span class="ed-pool-note">reading…</span>';
  if (note) note.textContent = '';
  try {
    if (ED.src === 'film') {
      ED.rows = (SBE.pool || []).map(c => ({
        path: c.path, title: c.title || ('shot ' + c.n),
        sub: (c.pass || '') + (c.duration_s ? ' · ' + sbeNum(c.duration_s).toFixed(1) + 's' : '') +
             (c.placed ? T('editor.on_the_track', ' · on the track') : ''),
        duration_s: c.duration_s, placed: !!c.placed, n: c.n,
      }));
    } else if (ED.src === 'other') {
      await edPoolLoadFilms();
      ED.rows = await edPoolLoadFilmShots(ED.film);
    } else if (ED.src === 'images') {
      // THE GALLERY ALWAYS HAD THESE. `/outputs` has carried `kind: 'image'`
      // since the unified gallery shipped; what was missing was a clip that
      // could BE one. A still lands with a default hold and is resized by the
      // same trim handles every other block has.
      const r = await (await fetch('/outputs?limit=400&offset=0')).json();
      const gallery = ((r && r.outputs) || [])
        .filter(o => o.kind === 'image' && !o.hidden)
        .map(o => ({
          path: o.path, title: edStillTitle(o.name), kind: 'still',
          sub: T('editor.still_2', 'still · ') + (o.engine ? String(o.engine).toUpperCase() + ' · ' : '') +
               (o.mtime || '').slice(0, 10),
          duration_s: SBE_STILL_SECONDS,
        }));
      // The clips somebody brought with them. Deliberately NOT in OUTPUT —
      // that folder means "the panel made this" — so they come from their own
      // listing and sit at the front, with this session's uploads ahead of
      // them so a file is in the list the instant it lands.
      let mine = [];
      try {
        const u = await (await fetch('/storyboard/edit/uploads')).json();
        mine = ((u && u.uploads) || []).map(o => ({
          path: o.path, title: o.name, sub: T('editor.uploaded_clip', 'uploaded · clip'),
          uploaded: true,
        }));
      } catch (e) { mine = []; }
      const seen = {};
      ED.rows = (ED.uploaded || []).concat(mine, gallery)
        .filter(row => (row.path && !seen[row.path]) && (seen[row.path] = 1));
    } else if (ED.src === 'sound') {
      // SOUNDS, for the audio tracks: this film's own audio/ folder first,
      // then every sound file the engines left at the top of the outputs.
      const r = SBE.id
        ? await (await fetch('/storyboard/edit/sounds?id=' + encodeURIComponent(SBE.id))).json()
        : null;
      ED.rows = ((r && r.sounds) || []).map(o => ({
        path: o.path, title: o.name, kind: 'sound',
        sub: (o.where === 'film' ? 'this __SEQ__’s audio' : 'outputs') + T('editor.sound_2', ' · sound'),
      }));
    } else {
      const r = await (await fetch('/outputs?limit=400&offset=0')).json();
      ED.stills = ((r && r.outputs) || []).filter(o => o.kind === 'image' && !o.hidden).length;
      ED.rows = ((r && r.outputs) || [])
        .filter(o => o.kind === 'video' && !o.hidden)
        .map(o => ({
          path: o.path, title: o.name,
          sub: (o.clip_sec ? sbeNum(o.clip_sec).toFixed(1) + 's · ' : '') +
               (o.engine ? String(o.engine).toUpperCase() + ' · ' : '') +
               (o.mtime || '').slice(0, 10),
          duration_s: o.clip_sec,
        }));
    }
  } catch (e) {
    ED.rows = [];
    if (note) note.textContent = T('editor.the_panel_did_not_answer_2', 'The panel did not answer.');
  }
  ED.loading = false;
  if (ED.again) { ED.again = false; return edPoolRefresh(force); }
  edPoolPaint();
  if (ED.src === 'sound') edRtLoad().then(edRtPaint); else edRtPaint();
}

async function edPoolLoadFilms() {
  let boards = [];
  try {
    const r = await (await fetch('/storyboard/list')).json();
    boards = ((r && r.boards) || []).filter(b => (b.clips || 0) > 0 && b.id !== SBE.id);
  } catch (e) { boards = []; }
  ED.films = boards;
  if (!ED.film || !boards.some(b => b.id === ED.film)) {
    ED.film = boards.length ? boards[0].id : '';
  }
  const pick = document.getElementById('edPoolFilm');
  if (pick) {
    pick.innerHTML = boards.map(b =>
      '<option value="' + escapeHtml(b.id) + '"' + (b.id === ED.film ? ' selected' : '') +
      '>' + escapeHtml(b.title || b.id) + ' · ' + (b.clips || 0) + ' clips</option>').join('');
  }
}

function edPoolPickFilm(id) { ED.film = id; ED.limit = 60; edPoolRefresh(); }

// FILM-40: the one way past the pool's 60-row cap. Repaints only — the rows
// are already fetched, this just stops slicing them.
function edPoolShowAll() { ED.limit = Infinity; edPoolPaint(); }

async function edPoolLoadFilmShots(id) {
  if (!id) return [];
  let r;
  try { r = await (await fetch('/storyboard/get?id=' + encodeURIComponent(id))).json(); }
  catch (e) { return []; }
  const shots = (((r || {}).board) || {}).shots || [];
  return shots.map(sh => {
    const path = sh.final_output || sh.draft_output || '';
    if (!path || sh.status === 'skipped') return null;
    return { path: path, title: sh.title || sh.prompt || ('shot ' + sh.n),
             sub: 'S' + String(sh.n).padStart(2, '0') + ' · ' +
                  (sh.final_output ? 'delivery' : 'draft') +
                  (sh.duration_s ? ' · ' + sbeNum(sh.duration_s).toFixed(1) + 's' : ''),
             duration_s: sh.duration_s, from: id, only: sh.n };
  }).filter(Boolean);
}

function edPoolPaint() {
  const list = document.getElementById('edPoolList');
  const note = document.getElementById('edPoolNote');
  if (!list) return;
  edTrackHintRefresh();
  const q = ((document.getElementById('edPoolSearch') || {}).value || '')
    .trim().toLowerCase();
  const rows = (ED.rows || []).filter(r =>
    !q || (r.title || '').toLowerCase().indexOf(q) !== -1 ||
    (r.path || '').toLowerCase().indexOf(q) !== -1);
  if (!rows.length) {
    list.innerHTML = '<span class="ed-pool-note">' +
      // AN EMPTY LIST IS A SENTENCE, NOT A BLANK. Each of these says what is
      // true of THIS source and what the next move is — a pool that goes
      // quiet reads as broken, and the four sources fail for four different
      // reasons.
      (q
        ? T('editor.nothing_here_matches', 'Nothing here matches “') + escapeHtml(q) + T('editor.clear_the_filter_to_see', '”. Clear the filter to see everything.')
        : ED.src === 'gallery' && ED.stills
          ? T('editor.stills_are_there', 'No videos yet. The pictures and shots you made are under Images.') +
            '</span><button type="button" class="ghost-btn" onclick="edPoolSrc(\'images\')">' + T('editor.show_images', 'Show Images') + '</button><span>'
        : ED.src === 'gallery'
          ? T('editor.no_generations_yet_render_something', 'No generations yet. Render something in Video or Storyboard and it lands here.')
        : ED.src === 'images'
          ? T('editor.no_images_yet_press_upload', 'No images yet — press Upload to bring one in from this Mac, or make one in the Image studio.')
        : ED.src === 'sound'
          ? T('editor.no_sound_files_yet_on', 'No sound files yet. ♪ on the track heads adds one from this Mac — or lay Room tone above.')
        : ED.src === 'other'
          ? (ED.films && ED.films.length
              ? 'That __SEQ__ has no rendered clips yet.'
              : 'No other __SEQS__ yet. Every __SEQ__ you make shows up here to borrow clips from.')
        // FILM-40: THIS EMPTY STATE CONTRADICTED THE TIMELINE IT SAT NEXT
        // TO. "No rendered clips yet" is about the BOARD (this pool's own
        // source, the shots it rendered) — a film cut from imported or
        // Video-tab clips can have plenty on the timeline and nothing here
        // to borrow FROM, which is a different, true sentence.
        : ((SBE.clips || []).length
            ? T('editor.nothing_left_to_add_from_2', 'Nothing left to add from this __SEQ__’s own shots — every clip on the timeline came from somewhere else.')
            : T('editor.this_seq_has_no_rendered_2', 'This __SEQ__ has no rendered clips yet. Render its shots in Storyboard, or take one from another source above.'))) + '</span>';
    if (note) note.textContent = '';
    return;
  }
  const show = rows.slice(0, ED.limit);
  // `#t=0.1` is what makes a <video preload="metadata"> paint a frame instead
  // of black — no thumbnail pipeline, no extra request, and it is the same
  // /file route with ranges the gallery already uses.
  //
  // The src is NOT in the markup. Chrome caps how many media elements one
  // document may have (the carousel alone already holds ~240 on a working
  // install), and a pool that attached sixty more on paint would spend that
  // budget on rows nobody has scrolled to. `data-src` + an observer means at
  // most the visible dozen are ever loaded, and leaving a row unloads it.
  // A ROW IS A DIV WITH A ROLE, NOT A BUTTON. It has to hold a button of its
  // own now — the + that still adds without previewing — and a <button>
  // inside a <button> is not markup any browser will keep.
  const srcPath = (SBE.source || {}).path || '';
  list.innerHTML = show.map((r, i) =>
    '<div class="ed-pool-row' + ((srcPath && r.path === srcPath) ? ' is-source' : '') +
    '" role="button" tabindex="0" onclick="edPoolPreview(' + i + ')" ' +
    'onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();edPoolPreview(' + i + ');}" ' +
    'onpointerdown="edPoolDragStart(event,' + i + ')" ' +
    'title="' + escapeHtml(r.path) + '">' +
    // An image has no frame to seek to, so it is an <img> — and the /image
    // route's own `w=` resize is what keeps a 14 MB PNG from being decoded at
    // full size for a 44 px thumbnail.
    (r.kind === 'sound'
      ? '<span class="ed-pool-snd" aria-hidden="true">♪</span>'
      : r.kind === 'still'
      ? '<img alt="" data-src="/image?w=180&path=' + encodeURIComponent(r.path) + '">'
      : '<video preload="metadata" muted playsinline data-src="/file?path=' +
        encodeURIComponent(r.path) + '#t=0.1"></video>') +
    '<span class="ed-pool-meta">' +
      '<span class="ed-pool-name">' + escapeHtml(sbeNiceName(r.title || '')) + '</span>' +
      '<span class="ed-pool-sub">' + escapeHtml(r.sub || '') + '</span>' +
    '</span>' +
    (r.kind === 'sound'
      ? '<button type="button" class="ed-pool-add" ' +
        'title="Put this sound on an audio track at the playhead" ' +
        'onclick="event.stopPropagation();edPoolSound(' + i + ')">+</button>'
      // FILM-40: "+" USED TO MEAN "put this at the end", always — so a clip
      // swapped in mid-cut meant a click here and then a drag all the way
      // back to where you actually were. It inserts at the playhead now
      // (a ripple, like a drop does), which is where you were just looking;
      // ⌥+click keeps the old "append at the end" for the one time that is
      // actually what somebody wants.
      : '<button type="button" class="ed-pool-add" ' +
        'title="Put this clip at the playhead (⌥ for the end of the __SEQ__)" ' +
        'onclick="event.stopPropagation();edPoolAdd(' + i +
        ', event.altKey ? undefined : SBE.playhead)">+</button>') +
    // A VIDEO CAN GIVE ITS SOUND ALONE — onto an audio track, at the playhead,
    // with no picture.
    ((!r.kind || r.kind === 'video')
      ? '<button type="button" class="ed-pool-add ed-pool-ov" ' +
        'title="Put only this clip’s sound on an audio track at the playhead" ' +
        'onclick="event.stopPropagation();edPoolSound(' + i + ')">♪</button>'
      : '') +
    // AN IMAGE CAN BE A CARD. A transparent PNG belongs on the overlay lane,
    // not at the end of the picture track, and this is the one click that
    // says so — it lands at the playhead, where you are looking.
    (r.kind === 'still'
      ? '<button type="button" class="ed-pool-add ed-pool-ov" ' +
        'title="Lay this over the picture at the playhead (overlay lane)" ' +
        'onclick="event.stopPropagation();edPoolOverlay(' + i + ')">▣</button>'
      : '') +
    '</div>').join('');
  list._rows = show;
  edPoolObserve(list);
  // The row the source monitor is showing may have moved, or be gone: a
  // search, a tab change and a refresh all repaint this list, and the index
  // "Add to timeline" hands back has to be the one in the list on screen.
  if (SBE.source) {
    SBE.srcIndex = show.findIndex(r => r.path === SBE.source.path);
    sbePaintSource();
  }
  if (note) {
    // FILM-40: "60 of 75 shown." used to be the whole sentence — a cap with
    // no way past it. One link past the cap that raises it to "everything",
    // the same shape the search filter's own note already uses elsewhere.
    note.innerHTML = rows.length > show.length
      ? (show.length + ' of ' + rows.length + ' shown. ' +
         '<a href="#" onclick="event.preventDefault();edPoolShowAll();">Show all ' +
         rows.length + '</a>')
      : escapeHtml(rows.length + ' clip' + (rows.length === 1 ? '' : 's') +
         T('editor.click_one_to_watch_it', ' · click one to watch it, + to put it at the playhead, or drag it onto the track.'));
  }
}

// One observer for the pool's whole life, re-pointed at each repaint. It
// attaches a thumbnail's src on the way in and takes it away on the way out,
// so the number of live decoders is the number of rows you can see.
function edPoolObserve(list) {
  if (!('IntersectionObserver' in window)) {
    list.querySelectorAll('[data-src]').forEach(v => {
      v.src = v.dataset.src; });
    return;
  }
  if (ED.io) ED.io.disconnect();
  // The first screenful loads WITHOUT waiting for the observer. Intersection
  // callbacks do not run while a tab is occluded, and a pool of black
  // rectangles is indistinguishable from a pool of broken clips — so the rows
  // that are on screen at paint time never depend on a callback at all.
  [...list.querySelectorAll('[data-src]')].slice(0, 12).forEach(v => {
    if (!v.getAttribute('src')) v.src = v.dataset.src;
  });
  ED.io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = e.target;
      if (e.isIntersecting) {
        if (!v.getAttribute('src') && v.dataset.src) v.src = v.dataset.src;
      } else if (v.getAttribute('src')) {
        v.removeAttribute('src');
        // Only a <video> holds a decoder to release; load() on an <img> is not
        // a function, and calling it would throw once per row leaving the view.
        if (v.tagName === 'VIDEO') { try { v.load(); } catch (err) {} }
      }
    }
  }, { root: list, rootMargin: '150px' });
  list.querySelectorAll('[data-src]').forEach(v => ED.io.observe(v));
}

// THE VERB. A clip joins the timeline, gets its proxy built before it lands,
// and the user does not move: adding to a cut is not a reason to leave it.
async function edPoolAdd(i, dropAt, overwriteId) {
  const list = document.getElementById('edPoolList');
  const row = ((list || {})._rows || [])[i];
  if (!row) return;
  // A DRAG ENDS IN A CLICK EVENT. The browser fires one after every pointerup
  // on a <button>, so without this flag every drop would also add the clip a
  // second time, at the end of the track.
  if (ED.suppressClick && dropAt === undefined) { ED.suppressClick = false; return; }
  // A SOUND HAS NO PICTURE to put on V1 — it goes on an audio track.
  if (row.kind === 'sound') { await sbeTsAddSoundPath(row.path, '', SBE.playhead); return; }
  if (!SBE.open || !SBE.id) {
    // The Editor always has a timeline; if it was lost, make one and go on.
    await edShowPicker();
    if (!SBE.open || !SBE.id) return;
  }
  // The row's own word first, then the file's. The server checks the suffix
  // too — this is the half that keeps the CLIENT from asking /file for a
  // picture, which is what painted a black frame.
  const isStill = (row.kind === 'still')
    || /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(String(row.path || ''));
  const note = document.getElementById('edPoolNote');
  if (note) {
    note.textContent = isStill
      ? ('reading ' + (row.title || 'that image') + '…')
      : (T('editor.building_the_proxy_for', 'building the proxy for ') + (row.title || 'that clip') + '…');
  }
  // FILM-32: WHICH FILM THIS WAS FOR. The proxy build below is the slow
  // part — real footage, sometimes several seconds — and nothing stopped
  // the user from switching films while it ran. The clip landed in
  // whichever film happened to be open when the AWAIT returned, not the
  // one it was dropped onto.
  const wantId = SBE.id;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  if (isStill) { fd.set('kind', 'still'); fd.set('path', row.path); }
  else if (row.from) { fd.set('from', row.from); fd.set('only', String(row.only)); }
  else fd.set('path', row.path);
  if (row.title) fd.set('title', row.title);
  let r;
  try { r = await (await fetch('/storyboard/edit/add-clip', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (SBE.id !== wantId) {
    // Too late to land it here, and wrong to land it where the user is now.
    // The build already happened server-side and the clip sits in the pool
    // (and, if `wantId`'s edit is reopened, in its "unplaced" list) — a
    // quiet re-read of the CURRENT film covers the note this leaves blank.
    if (note) note.textContent = '';
    return;
  }
  if (!r.ok) {
    if (note) note.textContent = '';
    phosToast(r.error || 'That clip could not be added.', { kind: 'danger' });
    return;
  }
  const c = r.clip || {};
  const item = {
    path: c.path || row.path, proxy: c.proxy || null,
    kind: isStill ? 'still' : 'video',
    duration_s: (isStill ? SBE_STILL_SECONDS
                         : (c.duration_s || row.duration_s || null)),
    title: c.title || row.title || '', n: c.n,
  };
  // A CLICK LANDS AT THE END; A DROP LANDS WHERE IT WAS DROPPED; A ⌥-DROP ON
  // A CLIP REPLACES IT. The first cannot move anybody's cuts, which is why
  // it is still the default verb; the second was ASKED for, and a drop that
  // ignored where the pointer was would be a drag with no meaning; the
  // third (FILM-08) never ripples anything — the slot is not touched.
  let at;
  const ok = sbeMutate(cs => {
    if (overwriteId) { at = (sbeById(cs, overwriteId) || {}).film_start; return sbeReplaceClip(cs, overwriteId, item); }
    if (dropAt === undefined || dropAt === null) {
      at = sbeFilmDuration(cs);
      return sbePlaceUnplaced(cs, item, at);
    }
    at = Math.max(0, sbeNum(dropAt));
    return sbeInsertAt(cs, item, at);
  });
  if (!ok) { if (note) note.textContent = ''; return; }
  // FILM-29: `sbeMutate` above already marked this dirty and queued the
  // crash backup (immediately, on a clean timeline — see sbeQueueSave). A
  // manual save here was a second, silent write to edit.json the user never
  // pressed Save for. `sbeLoad(true)` below already refuses to clobber a
  // dirty document (see sbeAdoptMeta), so nothing needs the write to land
  // first.
  if (note) note.textContent = '';
  phosToast(overwriteId ? T('editor.replaced_the_clip_at', 'Replaced the clip at ') + sbeFmtTime(sbeNum(at)) + '. Same cut, same timings.'
            : (T('editor.added_at', 'Added at ') + sbeFmtTime(at) + (isStill ? T('editor.still_3', ' · still') : T('editor.proxy_ready', ' · proxy ready.'))),
            { kind: 'success', duration: 4000 });
  // The board may have gained a shot (an import), and the payload's `unplaced`
  // and `clips` are now stale. Re-read quietly; nothing on screen moves.
  sbeLoad(true);
}

// ---------------------------------------------------------------------------
// DROP ON THE SOURCE MONITOR — a pool row or a timeline clip, to watch it
// ---------------------------------------------------------------------------
// "a place where you can drag the clips and see them." Both drags are pointer
// gestures (see below), so the monitor is a rectangle the pointer is over, not
// an HTML5 drop zone. `ev` null clears the highlight. Returns whether the
// pointer is over the monitor and the thing dragged can play there (a sound
// has no picture, so it never can). A hidden monitor comes back for the drag:
// `is-drop-ready` dashes its border while any clip is in the air.
function sbeSrcDropHover(ev, playable) {
  const mon = sbeEl('sbeSrcMon');
  if (!mon || !mon.classList) return false;
  if (!ev) {
    mon.classList.remove('is-drop-ready', 'is-drop-over');
    return false;
  }
  const stage = sbeEl('sbeSrcStage');
  let over = false;
  if (playable && !mon.hidden && stage && stage.getBoundingClientRect) {
    const r = stage.getBoundingClientRect();
    over = r.width > 0 && ev.clientX >= r.left && ev.clientX <= r.right &&
           ev.clientY >= r.top && ev.clientY <= r.bottom;
  }
  // "Ready" only while the pointer is up among the monitors. Glowing for the
  // whole drag made it look like the destination even while the user was
  // dropping onto the timeline.
  const tl = sbeEl('sbTimeline');
  const aboveTimeline = !tl || !tl.getBoundingClientRect
    || ev.clientY < tl.getBoundingClientRect().top;
  mon.classList.toggle('is-drop-ready', !!playable && !over && aboveTimeline);
  mon.classList.toggle('is-drop-over', over);
  return over;
}

// A TIMELINE CLIP IN THE SOURCE MONITOR: the file it plays, as a pool row. The
// pool index is looked up by path so "Add to timeline" works when the clip is
// also in the pool, and is off (-1) when it is not.
function sbeSrcLoadClip(c) {
  if (!c || !c.path || sbeKind(c) === 'slug') return false;
  const list = document.getElementById('edPoolList');
  const rows = (list || {})._rows || [];
  const i = rows.findIndex(r => r && r.path === c.path);
  const row = i >= 0 ? rows[i] : {
    kind: sbeKind(c) === 'still' ? 'still' : 'video', path: c.path,
    title: c.title || sbeNiceName(String(c.path).split('/').pop()),
    duration_s: sbeNum(c.duration, 0) || undefined,
  };
  SBE.source = row;
  SBE.srcIndex = i;
  if (list && list.querySelectorAll) {
    list.querySelectorAll('.ed-pool-row').forEach((el, k) => el.classList.toggle('is-source', k === i));
  }
  sbeSrcLoad(row);
  sbePaintSource();
  sbePaintPanels();
  sbePaint();
  return true;
}

// ---------------------------------------------------------------------------
// DRAG: a pool row onto the track
// ---------------------------------------------------------------------------
// POINTER EVENTS, NOT HTML5 DRAG-AND-DROP. The track's own move/trim gestures
// are already pointerdown/move/up with pointer capture, and mixing the two
// models means a dragstart that swallows the capture and a drop the track
// never hears. This is the same substrate the track uses, so the two coexist
// by construction rather than by luck. Click-to-add is untouched: a press that
// never travels more than a few pixels is still a click.
function edPoolDragStart(ev, i) {
  const list = document.getElementById('edPoolList');
  const row = ((list || {})._rows || [])[i];
  if (!row || !SBE.open || !SBE.id) return;
  if (ev.button !== undefined && ev.button !== 0) return;
  // The ELEMENT the press started on, not just the data row — the guard at
  // the end of the drag needs to know whether the click the browser is about
  // to fire will land back here.
  ED.drag = { row: row, index: i, x0: ev.clientX, y0: ev.clientY,
              moved: false, ghost: null,
              el: (ev.target && ev.target.closest)
                ? ev.target.closest('.ed-pool-row') : null };
  // The pool's drag is the one gesture in this panel that let the browser
  // start a text selection underneath it, so every drop painted the entire
  // editor — labels, times, hint bar, rail — in selection blue until the
  // next click.
  if (ev.preventDefault) ev.preventDefault();
  window.addEventListener('pointermove', edPoolDragMove);
  window.addEventListener('pointerup', edPoolDragEnd, { once: true });
}

function edPoolDragMove(ev) {
  const d = ED.drag;
  if (!d) return;
  if (!d.moved) {
    if (Math.abs(ev.clientX - d.x0) + Math.abs(ev.clientY - d.y0) < 5) return;
    d.moved = true;
    // PORTALLED TO <body>, because the pool list has its own overflow and a
    // ghost parented inside it is clipped the instant it leaves the column —
    // which is every drag, since the track is in the other column.
    d.ghost = document.createElement('div');
    d.ghost.className = 'ed-drag-ghost';
    d.ghost.textContent = d.row.title || d.row.path || 'clip';
    document.body.appendChild(d.ghost);
  }
  d.ghost.style.left = (ev.clientX + 12) + 'px';
  d.ghost.style.top = (ev.clientY + 12) + 'px';
  // THE SOURCE MONITOR IS A TARGET TOO: over it, the drop loads the clip
  // there instead of cutting it in, and nothing on the tracks lights up.
  const toSrc = sbeSrcDropHover(ev, d.row.kind !== 'sound');
  d.toSrc = toSrc;
  const track = sbeEl('sbeTrack');
  if (toSrc) {
    if (track) track.classList.remove('is-dropping');
    SBE.dropAt = null; SBE.tsDrop = null;
    sbePaintTrack(); sbePaintTracks();
    return;
  }
  // THE OVERLAY LANE IS A TARGET. Its empty state always said "Drop a still
  // here", and nothing handled the drop. A picture or a video (a matte, a
  // loop) dropped on V2 becomes an overlay at that time; a sound never does.
  const ovLane = sbeEl('sbeOverlayLane');
  const toOv = d.row.kind !== 'sound' && edPoolOverLane(ev, ovLane);
  if (ovLane && ovLane.classList) ovLane.classList.toggle('is-dropping', !!toOv);
  d.ovAt = (toOv && track) ? sbeTimeFromEvent(ev, track) : null;
  if (toOv) {
    if (track) { track.classList.remove('is-dropping'); track.classList.remove('is-overwriting'); }
    SBE.dropAt = null; SBE.tsDrop = null; SBE.dropOverwriteId = null;
    sbePaintTrack(); sbePaintTracks();
    return;
  }
  // A SOUND lands on an audio track only; a VIDEO dropped on one gives its
  // sound; anything dropped on the picture track is a clip, as before.
  const onTracks = edPoolOverTracks(ev);
  const over = !onTracks && d.row.kind !== 'sound' && edPoolOverTrack(ev, track);
  track.classList.toggle('is-dropping', !!over);
  SBE.dropAt = over ? edPoolDropTime(ev, track) : null;
  SBE.tsDrop = (onTracks && d.row.kind !== 'still') ? onTracks : null;
  // FILM-08: ⌥-DROP IS OVERWRITE. Dropped square over a clip's own picture
  // with ⌥ held, it REPLACES that clip instead of inserting and rippling —
  // the modifier "Place" and a plain drop never had, so a swap always meant
  // pushing every later shot off the beat by hand.
  SBE.dropOverwriteId = (over && ev.altKey && d.row.kind !== 'sound')
    ? (sbeClipAt(SBE.clips, sbeTimeFromEvent(ev, track)) || {}).id || null
    : null;
  track.classList.toggle('is-overwriting', !!SBE.dropOverwriteId);
  sbePaintTrack();
  sbePaintTracks();
}

// The film time under the pointer, snapped to the boundary a drop would use —
// so the line the user sees is the position the clip will take, not the pixel
// their finger happens to be over.
function edPoolDropTime(ev, track) {
  const t = sbeTimeFromEvent(ev, track);
  const idx = sbeDropIndex(SBE.clips, t);
  const prev = SBE.clips[idx - 1];
  return prev ? sbeNum(prev.film_end) : 0;
}

// Strict, unlike the picture track's generous bounds: V2 sits directly
// above V1, so any slack here would steal drops aimed at the picture.
function edPoolOverLane(ev, el) {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect();
  return ev.clientX >= r.left && ev.clientX <= r.right &&
         ev.clientY >= r.top && ev.clientY <= r.bottom;
}

function edPoolOverTrack(ev, track) {
  if (!track) return false;
  const r = track.getBoundingClientRect();
  // Generous vertically: a drop aimed at a 78px strip from another column
  // should not fail because the pointer was four pixels high.
  return ev.clientX >= r.left && ev.clientX <= r.right &&
         ev.clientY >= r.top - 24 && ev.clientY <= r.bottom + 24;
}

async function edPoolDragEnd(ev) {
  const d = ED.drag;
  ED.drag = null;
  window.removeEventListener('pointermove', edPoolDragMove);
  if (!d) return;
  if (d.ghost) d.ghost.remove();
  const track = sbeEl('sbeTrack');
  if (track) { track.classList.remove('is-dropping'); track.classList.remove('is-overwriting'); }
  const ovLaneEl = sbeEl('sbeOverlayLane');
  if (ovLaneEl && ovLaneEl.classList) ovLaneEl.classList.remove('is-dropping');
  const at = SBE.dropAt;
  SBE.dropAt = null;
  const overwriteId = SBE.dropOverwriteId;
  SBE.dropOverwriteId = null;
  const tsDrop = SBE.tsDrop;
  SBE.tsDrop = null;
  sbeSrcDropHover(null, false);
  sbePaintTrack();
  sbePaintTracks();
  if (!d.moved) return;                       // a press that never travelled
  // ARMED ONLY IF THE CLICK IS ACTUALLY COMING. "A drag ends in a click event
  // on the row it started from" is true for a press that never left the row
  // and false for every drag onto the track — which is all of them. So the
  // flag outlived the gesture and ate the user's next genuine click: you drop
  // a clip on the timeline, click another clip to preview it, and the source
  // monitor does nothing until you click a second time.
  ED.suppressClick = !!(d.el && ev.target && d.el.contains(ev.target));
  if (d.toSrc) { edPoolPreview(d.index); return; }
  if (d.ovAt !== null && d.ovAt !== undefined) { await edPoolOverlay(d.index, d.ovAt); return; }
  if (tsDrop) { await edPoolSound(d.index, tsDrop.tid, tsDrop.at); return; }
  if (at === null || at === undefined) return;   // dropped in open space
  if (overwriteId) { await edPoolAdd(d.index, at, overwriteId); return; }
  await edPoolAdd(d.index, at);
}

// ---------------------------------------------------------------------------
// BLACK — the one clip with no file
// ---------------------------------------------------------------------------
// No server round trip, because there is nothing on disk to check, no
// geometry to probe and no proxy to build. It is a length and a kind.
function edAddSlug() {
  if (!SBE.open || !SBE.id) {
    phosToast(T('editor.open_a_seq_first_the_2', 'Open a __SEQ__ first — the Editor holds one timeline at a time.'), {});
    return;
  }
  const box = document.getElementById('edSlugSecs');
  const secs = Math.max(SBE_MIN_CLIP, Math.min(60, sbeNum(box && box.value, 2) || 2));
  const at = sbeFilmDuration(SBE.clips);
  const ok = sbeMutate(cs => sbeInsertAt(cs, {
    kind: 'slug', title: 'black', duration_s: secs,
  }, at));
  if (!ok) return;
  // FILM-29: same as edPoolAdd — sbeMutate already queued the crash backup.
  // No extra silent write to edit.json.
  phosToast(secs.toFixed(1) + T('editor.s_of_black_at', 's of black at ') + sbeFmtTime(at) + '.',
            { kind: 'success', duration: 3500 });
}

// ---------------------------------------------------------------------------
// OFFLINE MEDIA — FILM-15. A moved or trashed file, named rather than found
// out about from a black preview and a shorter, out-of-sync export.
// ---------------------------------------------------------------------------
// `SBE.offline` is a list of clip ids (see `_sbe_payload`) — a stat, not an
// ffprobe, so it is cheap enough for every read. A file that exists but will
// not decode reaches the assembler's own check instead, which pads it with
// black rather than shortening the film (`_sb_timeline_segments`).
function sbeClipOffline(c) {
  if (!c || !c.path) return false;
  const off = SBE.offline || [];
  return off.indexOf(String(c.id)) >= 0 || off.indexOf(String(c.path)) >= 0;
}

function sbePaintOffline() {
  const bar = sbeEl('sbeOffline');
  if (!bar) return;
  const ids = SBE.offline || [];
  bar.hidden = !ids.length;
  if (!ids.length) return;
  const names = (SBE.clips || [])
    .filter(c => sbeClipOffline(c))
    .map(c => sbeNiceName(c.title || String(c.path || '').split('/').pop()));
  sbeEl('sbeOfflineText').textContent =
    ids.length + (ids.length === 1 ? T('editor.clip_is', ' clip is') : T('editor.clips_are', ' clips are')) +
    ' offline' + (names.length ? ' — ' + names.slice(0, 4).join(', ') +
    (names.length > 4 ? ', …' : '') : '') + '.';
}

// ---------------------------------------------------------------------------
// RELINK — draft → delivery
// ---------------------------------------------------------------------------
function sbePaintRelink() {
  const bar = sbeEl('sbeRelink');
  if (!bar) return;
  const all = SBE.relink || [];
  const rows = all.filter(r => !r.retake);
  const takes = all.filter(r => r.retake && !sbeRetakeDismissed(r));
  bar.hidden = !rows.length;
  if (rows.length) {
    sbeEl('sbeRelinkText').textContent = TP('editor.shots_finished_since_this_cut', rows.length, {one: '{count} shot was finished since this cut — use the finished versions.', other: '{count} shots were finished since this cut — use the finished versions.'});
  }
  // A RETAKE IS ONE DECISION PER TAKE, so each gets its own line and its
  // own two answers. The old take stays until the person says otherwise.
  const tb = sbeEl('sbeRetakes');
  if (!tb) return;
  tb.hidden = !takes.length;
  if (!takes.length) return;
  // Arguments go through JSON inside a double-quoted attribute: a file name
  // with an apostrophe must not end the handler's string.
  const arg = v => escapeHtml(JSON.stringify(String(v == null ? '' : v)));
  tb.innerHTML = takes.map(r => {
    const nm = escapeHtml(sbeNiceName(r.title || ('shot ' + r.n)));
    return '<span class="sbe-relink-row">' +
      (r.face_fix
        ? '<span><b>Upscale &amp; Face Fix</b> of <b>' + nm + '</b> is ready.</span>'
        : '<span>New take of <b>' + nm + '</b> is ready.</span>') +
      '<button type="button" class="ghost-btn" onclick="' + (r.face_fix ? 'sbeFaceFixSwap(' : 'sbeRetakeUse(')
        + arg(r.id) + ', ' + arg(r.to) + ')" ' +
        'title="' + (r.face_fix
          ? T('editor.swap_the_clip_for_the', 'Swap the clip for the fixed version. Same cut, same in and out points.')
          : T('editor.replace_the_clip_with_the', 'Replace the clip with the new take. Same cut, same timings.')) + '">' +
        (r.face_fix ? T('editor.swap_it_in', 'Swap it in') : T('editor.use_it', 'Use it')) + '</button>' +
      '<button type="button" class="ghost-btn" onclick="sbeRetakeKeep(' + arg(r.id) + ', ' + arg(r.to) + ')" ' +
        'title="' + (r.face_fix
          ? T('editor.keep_the_clip_that_is', 'Keep the clip that is on the timeline. The fixed version stays in Outputs.')
          : T('editor.keep_the_take_that_is', 'Keep the take that is on the timeline. The new one stays in the media pool.')) + '">' +
        'Keep the old one</button>' +
      '</span>';
  }).join('');
}

// "Keep the old one" is a decision about ONE file against ONE clip, kept in
// this browser: the take stays in the pool, and this line does not come back
// for it.
function sbeRetakeDismissed(r) {
  try {
    const seen = JSON.parse(localStorage.getItem('phos_retake_keep') || '[]');
    return seen.indexOf(String(r.id) + '|' + String(r.to)) >= 0;
  } catch (e) { return false; }
}
function sbeRetakeKeep(id, to) {
  try {
    const seen = JSON.parse(localStorage.getItem('phos_retake_keep') || '[]');
    seen.push(String(id) + '|' + String(to));
    localStorage.setItem('phos_retake_keep', JSON.stringify(seen.slice(-200)));
  } catch (e) {}
  sbePaintRelink();
}
async function sbeRetakeUse(id, to) {
  // FILM-23: see sbeRestoreVersion — a conflict must refuse outright, not
  // silently skip the save and swap the take in over an arrangement the
  // server has never seen.
  if (SBE.conflict) {
    phosToast('This film was changed in another tab — resolve that first; ' +
              T('editor.the_swap_works_on_the', 'the swap works on the saved file.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  if (SBE.dirty && !(await sbeSave(true))) {
    phosToast(T('editor.your_arrangement_could_not_be', 'Your arrangement could not be saved, and the swap works on the saved file — fix the save first.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('only', id);
  if (to) fd.set('to', to);
  let r;
  try { r = await (await fetch('/storyboard/edit/relink', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) { phosToast((r && r.error) || 'The take could not be swapped in.', { kind: 'danger' }); return; }
  SBE.undo.length = 0; SBE.redo.length = 0;
  sbeAdopt(r, true);
  phosToast(T('editor.the_new_take_is_on', 'The new take is on the timeline. Same cut, same timings.'), { kind: 'success', duration: 5000 });
}

// SWAP IN A FACE FIX — an ordinary local edit, not a server rewrite: the
// clip's file changes, its in/out points, speed, fades and place do not; Undo
// puts the original back and the normal save writes it. Nothing is adopted
// from the server, so an edit made meanwhile can never be lost. The server
// only builds the proxy (add-clip with a bare path changes no timeline).
async function sbeFaceFixSwap(id, to) {
  const film = SBE.id;
  const row = (SBE.relink || []).find(x => x.face_fix && String(x.id) === String(id)
                                           && String(x.to) === String(to));
  const c0 = sbeById(SBE.clips, id);
  if (!row || !c0 || String(c0.path) !== String(row.path)) {
    phosToast(T('editor.that_clip_has_changed_since', 'That clip has changed since the fix was ordered — nothing was swapped.'), {});
    return;
  }
  if (c0.locked) { phosToast(T('editor.that_clip_is_locked_unlock', 'That clip is locked — unlock it first.'), {}); return; }
  const fd = new URLSearchParams();
  fd.set('id', film);
  fd.set('path', to);
  let r;
  try { r = await (await fetch('/storyboard/edit/add-clip', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) { phosToast((r && r.error) || 'The fixed clip could not be loaded.', { kind: 'danger' }); return; }
  const c = SBE.id === film ? sbeById(SBE.clips, id) : null;
  if (!c || String(c.path) !== String(row.path) || c.locked) {
    phosToast(T('editor.that_clip_changed_while_the', 'That clip changed while the fixed file was loading — nothing was swapped.'), {});
    return;
  }
  const before = sbeSnapshot();
  c.path = to;
  c.proxy = (r.clip && r.clip.proxy) || null;
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  SBE.relink = (SBE.relink || []).filter(x => x !== row);
  sbePaint();
  sbePaintRelink();
  sbeQueueSave();
  phosToast(T('editor.the_fixed_clip_is_on', 'The fixed clip is on the timeline — same cut, same in and out points. Undo puts the original back.'),
            { kind: 'success', duration: 6000 });
}

// UPSCALE & FACE FIX from the clip bar / right-click. The same server door as
// the player button (faceFixClip), plus the film and clip ids so the finished
// file is offered against THIS clip. The arrangement is saved first: the offer
// is matched against the saved timeline.
async function sbeFaceFixSel() {
  const film = SBE.id;
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c || sbeKind(c) !== 'video' || sbeSelCount() !== 1) {
    phosToast(T('editor.select_one_video_clip_first', 'Select one video clip first.'), {});
    return;
  }
  if (SBE.saving) {
    phosToast(T('editor.saving_press_it_again_in', 'Saving — press it again in a moment.'), { duration: 4000 });
    return;
  }
  if (SBE.conflict) {
    phosToast(T('editor.this_film_was_changed_in_2', 'This film was changed in another tab — resolve that first; the fix is offered ') +
              T('editor.against_the_saved_timeline', 'against the saved timeline.'), { kind: 'danger', duration: 8000 });
    return;
  }
  if (SBE.dirty && (await sbeSave(true)) !== true) {
    phosToast(T('editor.your_arrangement_could_not_be_2', 'Your arrangement could not be saved, and the fix is offered against the saved ') +
              T('editor.timeline_fix_the_save_first', 'timeline — fix the save first.'), { kind: 'danger', duration: 8000 });
    return;
  }
  if (SBE.id !== film || !sbeById(SBE.clips, c.id)) return;   // another film opened meanwhile
  const r = await faceFixClip(c.path, {
    board: film, clip: c.id,
    doneHint: T('editor.upscale_face_fix_queued_for', 'Upscale & Face Fix queued for ') + sbeNiceName(c.title || String(c.path).split('/').pop())
      + T('editor.when_it_lands_a_line', '. When it lands, a line above the timeline offers to swap it in.'),
  });
}

// Refresh ONLY the swap offers. A full sbeLoad would adopt the whole
// arrangement, and an edit made while the request is out would be lost.
async function sbeRefreshOffers() {
  const id = SBE.id;
  let r;
  try {
    r = await (await fetch('/storyboard/edit?id=' + encodeURIComponent(id)
              + '&session=' + encodeURIComponent(SBE.session))).json();
  } catch (e) { return false; }
  if (!r || !r.ok || SBE.id !== id) return false;
  SBE.relink = r.relink || [];
  sbePaintRelink();
  return true;
}

async function sbeRelink() {
  const btn = sbeEl('sbeRelinkBtn');
  if (btn) btn.disabled = true;
  // FILM-23: see sbeRestoreVersion — a conflict must refuse outright, not
  // silently skip the save and relink over an arrangement the server has
  // never seen.
  if (SBE.conflict) {
    if (btn) btn.disabled = false;
    phosToast('This film was changed in another tab — resolve that first; ' +
              T('editor.relinking_works_on_the_saved', 'relinking works on the saved file.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  // Save first: the server rewrites the file on disk, and an unsaved
  // arrangement would be rewritten out from under itself. CHECKED — a save
  // that did not land means the server is holding an older cut, and relinking
  // that one writes it back over what is on screen.
  if (SBE.dirty && !(await sbeSave(true))) {
    if (btn) btn.disabled = false;
    phosToast(T('editor.your_arrangement_could_not_be_3', 'Your arrangement could not be saved, and relinking works on ') +
              T('editor.the_saved_file_fix_the', 'the saved file — fix the save first.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  let r;
  try { r = await (await fetch('/storyboard/edit/relink', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (btn) btn.disabled = false;
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'Those clips could not be relinked.', { kind: 'danger' });
    return;
  }
  SBE.undo.length = 0; SBE.redo.length = 0;
  sbeAdopt(r, true);
  phosToast((r.relinked || 0) + ' clip(s) now play the finished files. ' +
            T('editor.same_cuts_same_timings', 'Same cuts, same timings.'), { kind: 'success', duration: 6000 });
}

// ---------------------------------------------------------------------------
// IMPORT — clips from another film, into this one
// ---------------------------------------------------------------------------
// The pool is a column away, and on a stacked window it is above the fold.
// This is the way back to it from the prepare bar.
function edPoolFocus() {
  const pane = document.getElementById('edSectionTab');
  if (pane && pane.scrollIntoView) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const q = document.getElementById('edPoolSearch');
  if (q) { try { q.focus(); } catch (e) {} }
}

function sbeTogglePlay() { SBE.playing ? sbeStop() : sbePlay(); }

// Sound. One switch drives the picture, the soundtrack bed and the button, so
// they can never disagree about whether this timeline is audible.
// A BROWSER REFUSING TO AUTOPLAY IS NOT A PREFERENCE, and this is the second
// half of why the Editor could go permanently silent. When Chrome declines an
// unmuted play() the editor mutes itself so the picture still runs — right
// call — but it wrote that decision to localStorage, so ONE refusal silenced
// every later session: clips AND soundtrack, across reloads, with a 34px
// speaker button as the only way back. Reported as total preview audio loss,
// which is exactly what it is.
//
// `remember` is FALSE for that path: the mute lasts as long as the tab, the
// stored preference is left alone, and it says so out loud instead of
// appending a sentence to a 10.5px line under the transport.
function sbeSetMute(on, note, remember) {
  SBE.muted = !!on;
  if (remember !== false) {
    try { localStorage.setItem('sbeMuted', SBE.muted ? '1' : '0'); } catch (e) {}
  }
  // The LIVE picture follows the same rule sbeLoadInto applies: a clip whose
  // sound is off, or played by the strip, stays muted under an unmute. The
  // spare is paused; sbeStageVideo sets its mute for its own clip at the swap.
  {
    const live = sbeVid();
    const cur = sbeById(SBE.clips || [], SBE.curId);
    for (const v of sbeVids()) {
      v.muted = SBE.muted || (v === live && cur ? !sbePictureCarriesSound(cur) : v !== live);
      v.volume = 1;
    }
  }
  // ONE OPINION ABOUT SOUND, across both monitors. A source screen with its
  // own mute would be a second source of truth for the exact state this
  // switch exists to keep single.
  const sv = sbeEl('sbeSrcVideo');
  if (sv) { sv.muted = SBE.muted; sv.volume = 1; }
  const a = SBE.musicEl;
  if (a) { a.muted = SBE.muted; }
  const b = sbeEl('sbeMuteBtn');
  if (b) {
    const use = sbeEl('sbeMuteUse');
    if (use && use.setAttribute) use.setAttribute('href', SBE.muted ? '#ic-mute' : '#ic-sound');
    b.setAttribute('aria-label', SBE.muted ? T('editor.unmute_the_preview', 'Unmute the preview') : T('editor.mute_the_preview', 'Mute the preview'));
    b.classList.toggle('is-off', SBE.muted);
    b.title = note || (SBE.muted ? T('editor.sound_off_click_to_unmute', 'Sound off — click to unmute the preview (M)')
                                 : T('editor.sound_on_click_to_mute', 'Sound on — click to mute the preview (M)'));
  }
  if (note) {
    const el = sbeEl('sbeApprox');
    if (el && el.dataset.muteNoted !== '1') {
      el.dataset.muteNoted = '1';
      // The (i) stays a 16px circle on the tool row: the note goes into its
      // tooltip and the circle turns amber to say there is one.
      el.title = note + ' ' + el.title;
      if (el.classList) el.classList.add('is-noted');
    }
    if (typeof phosToast === 'function' && !SBE.muteToasted) {
      SBE.muteToasted = true;
      phosToast(T('editor.the_browser_would_not_start', 'The browser would not start sound without a click, so the ')
                + T('editor.preview_is_muted_for_now', 'preview is muted for now — press the speaker (or M) to ')
                + T('editor.turn_it_back_on_your', 'turn it back on. Your setting has not been changed.'),
                { kind: 'warn', duration: 9000 });
    }
  }
}

// THE ONE-CLICK WAY BACK, and the reason the refusal above is survivable: a
// press of the speaker is a user gesture, so the sound it turns on is sound
// the browser will now allow.
function sbeUnmuteFromRefusal() {
  SBE.muteToasted = false;
  sbeSetMute(false);
  if (SBE.playing) { const v = sbeVid(); if (v) { try { v.play(); } catch (e) {} } }
  sbeMusicPlay();
}

// TAKE THE STAGE TO A CLIP, WHATEVER KIND IT IS. The video branch loads,
// seeks and plays; the other two only decide which layer is lit, because
// there is nothing to decode, nothing to seek, and no clock to start.
async function sbeEnter(c, at) {
  const img = sbeEl('sbeStill');
  const kind = sbeKind(c);
  if (kind === 'video') {
    // THE CUT. The incoming clip goes on the stage through the spare (already
    // loaded by sbePreloadNext when the cut was reached by playing into it),
    // so the outgoing picture holds until the incoming one is there to replace
    // it — never the element's own black in between.
    // Null means another caller changed the stage while this cut waited for
    // its frame (a repaint during the hold); the transport still has to run,
    // so it plays whatever is now live rather than stalling on a paused one.
    const v = (await sbeStageVideo(c, (at === undefined || at === null) ? sbeNum(c.start) : sbeNum(at), true))
              || sbeVid();
    if (!v) return;
    v.classList.add('is-on');
    if (img) img.classList.remove('is-on');
    sbeApplyPreviewGrade(c, sbeFraming(c));
    sbeProgInfoVideo(c);
    try { v.playbackRate = sbeSpeed(c); } catch (e) {}
    try { await v.play(); } catch (e) {}
    sbePreloadNext(c);
    return;
  }
  sbeApplyPreviewGrade(c, sbeFraming(c));
  sbeVidsOff();
  sbePreloadNext(c);
  sbeProgInfo(kind === 'still'
    ? (c.title || String(c.path || '').split('/').pop()) + T('editor.still', ' · still · ') + sbeLen(c).toFixed(2) + 's'
    : T('editor.black_2', 'black · ') + sbeLen(c).toFixed(2) + 's', '');
  if (img) {
    if (kind === 'still' && c.path) {
      const url = sbeClipUrl(c);
      if (img.getAttribute('src') !== url) img.src = url;
      img.classList.add('is-on');
    } else {
      img.classList.remove('is-on');   // a slug: the stage's own black
    }
  }
}

async function sbePlay() {
  if (SBE.playing) return;
  const c = sbeClipAt(SBE.clips, SBE.playhead) || SBE.clips[0];
  if (!c) return;
  sbeSrcStop();          // the source yields; the two monitors never overlap
  SBE.playing = true;
  SBE.lastTs = 0;
  sbePaintChrome();
  if (!sbeClipAt(SBE.clips, SBE.playhead)) SBE.playhead = sbeNum(c.film_start);
  SBE.curId = c.id;
  if (sbeKind(c) === 'video') {
    // ENTERING MID-CLIP: film seconds into the slot are `speed` source
    // seconds into the take — the review caught a 2x clip re-seeking on
    // every frame because this seek landed at the 1x position.
    const v = (await sbeStageVideo(c, sbeNum(c.start) + (SBE.playhead - sbeNum(c.film_start)) * sbeSpeed(c), true))
              || sbeVid();
    v.classList.add('is-on');
    const img = sbeEl('sbeStill');
    if (img) img.classList.remove('is-on');
    try { v.playbackRate = sbeSpeed(c); } catch (e) {}
    try {
      await v.play();
    } catch (e) {
      // NotAllowedError = no user activation to spend (autoplay policy). Losing
      // the picture is worse than losing the sound, so fall back to muted and say
      // so, rather than leaving a Play button that visibly does nothing.
      // An AbortError is a pause we asked for (the source monitor taking the
      // screen), and treating that as a block would mute the editor for a
      // reason that has nothing to do with the browser.
      if (!SBE.playing || (e && e.name === 'AbortError')) { /* stopped on purpose */ }
      else if (!v.muted) {
        v.muted = true;
        sbeSetMute(true, T('editor.browser_blocked_sound_click_to', 'browser blocked sound — click 🔊 to unmute'), false);
        try { await v.play(); } catch (e2) {}
      }
    }
    sbeApplyPreviewGrade(c, sbeFraming(c));
    sbePreloadNext(c);
  } else {
    await sbeEnter(c);
  }
  sbeMusicPlay();
  sbeStripSync(true);
  SBE.raf = requestAnimationFrame(sbeFrame);
}

function sbeStop() {
  SBE.playing = false;
  SBE.lastTs = 0;
  if (SBE.raf) { cancelAnimationFrame(SBE.raf); SBE.raf = 0; }
  for (const v of sbeVids()) { try { v.pause(); } catch (e) {} }
  sbeMusicStop();
  sbeStripStop();
  if (SBE.open) sbePaintChrome();
}

async function sbeFrame() {
  if (!SBE.playing) return;
  const v = sbeVid();
  // THE WALL CLOCK, for the clips that do not carry one. A still and a slug
  // have no <video> whose currentTime the playhead can be read off, so without
  // this the transport froze the instant a film reached its first black.
  // Capped at a quarter second so a backgrounded tab resumes rather than
  // jumping half a film forward on its first frame back.
  const now = (typeof performance !== 'undefined' && performance.now)
    ? performance.now() : Date.now();
  const dt = SBE.lastTs ? Math.max(0, Math.min(0.25, (now - SBE.lastTs) / 1000)) : 0;
  SBE.lastTs = now;
  const c = sbeById(SBE.clips, SBE.curId);
  if (c && sbeKind(c) !== 'video') {
    SBE.playhead += dt;
    if (SBE.playhead >= sbeNum(c.film_end) - 1e-3) {
      const next = SBE.clips[SBE.clips.indexOf(c) + 1];
      if (!next) {
        SBE.playhead = sbeNum(c.film_end);
        sbeStop(); sbePaintHead(); return;
      }
      SBE.playing = false;                       // hold the loop across the cut
      SBE.playhead = sbeNum(next.film_start);
      SBE.curId = next.id;
      await sbeEnter(next);
      SBE.playing = true;
      sbeMusicSync();
      sbePaintTrack();
    }
  } else if (c) {
    // FILM-04: IN REPLACE MODE THE SONG DRIVES THE PLAYHEAD; the picture
    // chases it with `playbackRate` rather than a seek. A seek is what gave
    // the preview its 6-frame tolerance (SBE_STRIP_SLIP's sibling, the 0.25s
    // in sbeMusicSync) — larger than most of the owner's real corrections
    // (0.15 to 0.39s), so the tool could not show the drift it exists to fix.
    const songT = sbeMusicMaster() ? sbeSongPlayhead() : null;
    if (songT !== null) {
      SBE.playhead = songT;
      const wantV = sbeNum(c.start) + Math.max(0, songT - sbeNum(c.film_start)) * sbeSpeed(c);
      const drift = wantV - v.currentTime;
      const oneFrame = 1 / sbeFps();
      // A CLIP THAT HAS JUST COME ON is allowed one seek at two frames: the
      // hold at the cut leaves it exactly that far behind the score, and a
      // seek in the first instant of a shot is invisible, where a rate ramp
      // would play the whole shot late (a 2 % ramp needs 5 s to close a
      // tenth of a second, longer than most shots are).
      const fresh = SBE.chaseId !== c.id;
      if (fresh) SBE.chaseId = c.id;
      // A SEEK TAKES TIME, and the score does not wait for it: landing on
      // where the score WAS leaves the picture behind by the seek's own
      // latency. `seekLead` is that latency, learned from the residual the
      // last seek left (half-step average, 0-0.4 s), and the next seek aims
      // that far ahead.
      if (SBE.chaseLearn === c.id && !v.seeking && !v.paused) {
        SBE.chaseLearn = null;
        SBE.seekLead = Math.max(0, Math.min(0.4, sbeNum(SBE.seekLead, 0) + 0.5 * drift));
      }
      try {
        if (Math.abs(drift) >= 0.5 || (fresh && Math.abs(drift) > 2 * oneFrame)) {
          // Bigger than a rate ramp should ever have to close (a scrub, a
          // stall, the clip that just loaded) — a seek is honest here.
          const lead = drift > 0 ? sbeNum(SBE.seekLead, 0) : 0;
          v.currentTime = Math.min(sbeNum(c.end) - 1e-3, wantV + lead);
          v.playbackRate = sbeSpeed(c);
          SBE.chaseLearn = c.id;
        } else if (Math.abs(drift) > oneFrame) {
          // PROPORTIONAL, capped at 5 %: pitch is preserved, so the ramp is
          // a hair of tempo on the clip's own sound, never a pitch bend.
          const k = Math.max(0.02, Math.min(0.05, Math.abs(drift) * 0.5));
          v.playbackRate = sbeSpeed(c) * (drift > 0 ? 1 + k : 1 - k);
        } else {
          v.playbackRate = sbeSpeed(c);
        }
      } catch (e) {}
    } else {
      SBE.playhead = sbeNum(c.film_start) + Math.max(0, v.currentTime - sbeNum(c.start)) / sbeSpeed(c);
    }
    const cutNow = (songT !== null) ? SBE.playhead >= sbeNum(c.film_end) - 1e-3
                                     : (v.currentTime >= sbeNum(c.end) - 1e-3 || v.ended);
    if (cutNow) {
      const next = SBE.clips[SBE.clips.indexOf(c) + 1];
      if (!next) { sbeStop(); sbePaintHead(); return; }
      SBE.playing = false;                       // hold the loop across the cut
      SBE.playhead = sbeNum(next.film_start);
      SBE.curId = next.id;
      await sbeEnter(next);
      SBE.playing = true;
      sbeMusicSync();
      sbePaintTrack();
    }
  } else {
    // A hole: the picture goes black and the clock keeps running, which is
    // exactly what the render will do if the gap is ever filled.
    for (const el of sbeVids()) el.classList.remove('is-on');
    const img = sbeEl('sbeStill');
    if (img) img.classList.remove('is-on');
    const nxt = SBE.clips.find(x => sbeNum(x.film_start) > SBE.playhead);
    SBE.playhead += dt || (1 / 60);
    if (!nxt) { sbeStop(); sbePaintHead(); return; }
    if (SBE.playhead >= sbeNum(nxt.film_start)) {
      SBE.curId = nxt.id;
      await sbeEnter(nxt);
      sbeMusicSync();
    }
  }
  // EVERY FRAME, because a strip starts and stops on its own clock rather
  // than at the cuts — `sbeMusicSync` can ride the transitions, this cannot.
  sbeStripSync();
  sbeFadePaint();
  sbeOvPaint();
  sbePaintHead();
  SBE.raf = requestAnimationFrame(sbeFrame);
}

// The soundtrack is best-effort and says so when it cannot be had: /file serves
// what is under mlx_outputs, and a track living anywhere else is still perfectly
// good for the waveform, the grid and the render — it just cannot be auditioned
// in this browser.
function sbeSyncMusic() {
  const path = (SBE.audio || {}).path || '';
  if (SBE.music === path && (SBE.musicEl || !path)) return;
  // A changed or removed soundtrack must not keep playing: the old element
  // was dropped while still audible, so a song swapped (or removed, or
  // undone) during playback carried on underneath the new one.
  if (SBE.musicEl) { try { SBE.musicEl.pause(); } catch (e) {} }
  if (!path) { SBE.musicEl = null; SBE.music = ''; return; }
  SBE.music = path;
  SBE.musicOk = true;
  if (typeof Audio === 'undefined') { SBE.musicEl = null; return; }
  const a = new Audio('/file?path=' + encodeURIComponent(path));
  a.preload = 'auto';
  a.muted = !!SBE.muted;
  a.addEventListener('error', () => {
    SBE.musicOk = false;
    const el = sbeEl('sbeApprox');
    if (el && el.dataset.musicNoted !== '1') {
      el.dataset.musicNoted = '1';
      el.title = el.title +
        T('editor.the_soundtrack_cannot_be_played', ' The soundtrack cannot be played from here (it lives outside mlx_outputs) — the waveform, the beat grid and the render still use it.');
      if (el.classList) el.classList.add('is-noted');
    }
  });
  SBE.musicEl = a;
}

// THE BED PLAYS THE WINDOW THE STRIP SHOWS. Both of these read `offset` and
// nothing else, so a track whose intro had been trimmed off played untrimmed
// in the Editor and trimmed in the file — the exact "what the strip shows and
// what the render builds cannot come apart" contract sbeMusicWindow claims to
// establish, broken on the one surface the user listens to.
function sbeMusicAt(t) {
  const w = sbeMusicWindow(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
  if (t < w.film_start - 1e-3) return null;               // not in yet
  if (w.film_end !== null && t >= w.film_end) return null;  // out already
  return Math.max(0, w.head + (t - w.film_start));
}

// FILM-04: THE SONG IS THE MASTER CLOCK in Replace mode. Every picture on a
// music video is conditioned on a fixed stretch of the song
// (`audio_start_time`), so the song's own position is the ground truth for
// where every clip's mouth SHOULD be — and it is the one clock in this page
// a browser does not stall, seek or decode-jitter the way a <video> can.
//
// ...AND IN UNDER MODE TOO (2 Nov), for the second half of that reason. The
// rule used to be Replace only, on the grounds that a film whose clips keep
// their own sound has no musical ground truth. It does not need one: what it
// needs is a clock that keeps running across a cut, and the picture is not
// that clock. Every cut holds the transport while the next clip loads, so a
// picture-driven playhead lost the length of that hold at every cut while the
// score played straight on — then `sbeMusicSync` yanked the score back once
// the gap passed its quarter-second tolerance. Measured on SUNDAY MASS (17
// shots, clip sound under a score) in WebKit: 9 jumps of the score in one
// play-through, the score up to 0.83 s away from the picture, which is what
// "there are problems with the sound... it's not the same as the version you
// have" was. The render has no such hold: its film clock is continuous, which
// is the score's clock. So whenever a soundtrack is actually playing, it
// drives the playhead and the picture (with its own sound) chases it.
// A film with no soundtrack, or a stretch the bed does not cover, keeps the
// picture as its clock — `sbeSongPlayhead` returns null there.
function sbeMusicMaster() {
  return !!(SBE.audio && SBE.audio.path && SBE.musicOk
            && SBE.musicEl && !SBE.musicEl.paused);
}
// The inverse of `sbeMusicAt`: the film second the song's own `currentTime`
// implies. Null before the song's window starts or after it ends, the same
// two cases `sbeMusicAt` refuses — those are the only moments the picture
// is still the better clock (a black head, a bed that has run out).
function sbeSongPlayhead() {
  const a = SBE.musicEl;
  if (!a) return null;
  const w = sbeMusicWindow(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
  const t = w.film_start + (a.currentTime - w.head);
  if (t < w.film_start - 1e-3) return null;
  if (w.film_end !== null && t >= w.film_end) return null;
  return Math.max(0, t);
}
function sbeMusicPlay() {
  const a = SBE.musicEl;
  if (!a || !SBE.musicOk) return;
  const at = sbeMusicAt(SBE.playhead);
  sbeMusicLevelSync();
  try {
    if (at === null) { a.pause(); return; }
    a.currentTime = at;
    a.play().catch(() => {});
  } catch (e) {}
}
function sbeMusicSync() {
  const a = SBE.musicEl;
  if (!a || !SBE.musicOk || !SBE.playing) return;
  const want = sbeMusicAt(SBE.playhead);
  if (want === null) { try { if (!a.paused) a.pause(); } catch (e) {} return; }
  // THE MIX, HEARD. Not the bed's envelope alone — the whole of what the
  // render will apply to this track: the fader, the envelope, and the duck if
  // it is on and nothing outranks it. `sbeBedGainPoints` is the same function
  // the render's `volume` expression is built from and the same one the level
  // line draws, so this <audio> element and the mp4 cannot come apart. It was
  // the envelope and nothing else, while the render silently held the bed at
  // 0.20 and ducked it — "when you render it, there are some weird
  // manipulations... the volume of the music goes low when the dialogue
  // appears."
  //
  // ON THE BED'S OWN CLOCK, which is the played window and not the track: the
  // playhead less the film second the music starts at.
  sbeMusicLevelSync();
  try {
    if (a.paused) a.play().catch(() => {});
    // THE MASTER IS NOT CORRECTED BY ITS FOLLOWER. While the score drives
    // the playhead, the only gap between them is the hold at a cut (the
    // playhead parked on the next clip's first second while it loads) — and
    // pulling the score back across that gap is the audible jump this rule
    // removed. However long the hold (a slow machine, a cold proxy), the
    // score plays on and the picture catches up to it. A real move while
    // playing (a marker click) re-seeks the score in `sbeSeek`.
    if (!sbeMusicMaster() && Math.abs(a.currentTime - want) > 0.25) a.currentTime = want;
  } catch (e) {}
}
function sbeMusicStop() { const a = SBE.musicEl; if (a) { try { a.pause(); } catch (e) {} } }

// THE BED'S LEVEL, EVERY FRAME. It used to be set only in `sbeMusicSync`,
// which runs at the cuts — so the first shot played the score at the
// element's default 1.0 whatever its fader said (SUNDAY MASS, 2 Nov: the
// score at 0.6 under the clips came in at full level for the opening three
// seconds), and a fade or keyframe on the bed between two cuts was never
// heard. Same curve as the render's `volume` and the level line.
function sbeMusicLevelSync() {
  const a = SBE.musicEl;
  if (!a || !SBE.musicOk) return;
  const bw = sbeMusicWindow(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
  const g = sbeBedGainAt(SBE.audio || {}, SBE.clips, sbeFilmDuration(SBE.clips),
                         SBE.playhead - bw.film_start);
  const want = Math.max(0, Math.min(1, sbeNum(g, 1)));
  try { if (Math.abs(a.volume - want) > 1e-3) a.volume = want; } catch (e) {}
}

// ---- THE STRIP PLAYER ---------------------------------------------------
// A POOL, NOT AN ELEMENT. The music bed is one track and one <audio>; clip
// strips overlap by design — that is what a split edit IS — so a J-cut needs
// two voices sounding at once across the cut. Three: two for the overlap and
// one spare, so a strip that starts while two are still ringing does not have
// to steal one that is audible.
const SBE_STRIP_VOICES = 3;
// The same tolerance the music bed uses. Re-seeking on every frame would
// stutter; letting it drift further than a quarter second would be audible.
const SBE_STRIP_SLIP = 0.25;

// `n` is how many voices this frame needs. The pool grows to it (capped — a
// browser allows a document only so many media elements) because audio
// tracks overlap by design: a laugh, a sting and a bed over a J-cut is five.
function sbeStripPool(n) {
  if (!SBE.stripEls) SBE.stripEls = [];
  const need = Math.max(SBE_STRIP_VOICES, Math.min(16, Math.round(sbeNum(n, 0))));
  while (SBE.stripEls.length < need) {
    const a = new Audio();
    a.preload = 'auto';
    a.dataset.clip = '';
    SBE.stripEls.push(a);
  }
  return SBE.stripEls;
}

// Drive every audible strip from the PLAYHEAD, exactly as the bed is driven —
// independent of which picture is on stage, which is the entire point.
// `force` re-seeks rather than tolerating slip: a scrub or an edit has moved
// the ground, so "close enough" is the wrong answer.
function sbeStripSync(force) {
  if (!SBE.open) return;
  // A1's strips AND every audio track's, one voice each, driven the same way.
  const want = sbeStripsAt(SBE.clips, SBE.playhead)
    .concat(sbeTsAt(SBE.tracks, SBE.playhead));
  const pool = sbeStripPool(want.length + 1);
  const live = {};
  for (const w of want) live[w.id] = w;
  // A voice whose strip has gone quiet is released BEFORE any is claimed, or
  // an overlap of two would find the pool full of yesterday's clips.
  for (const a of pool) {
    if (a.dataset.clip && !live[a.dataset.clip]) {
      try { a.pause(); } catch (e) {}
      a.dataset.clip = '';
    }
  }
  for (const w of want) {
    let a = null;
    for (const el of pool) if (el.dataset.clip === w.id) { a = el; break; }
    let fresh = false;
    if (!a) {
      for (const el of pool) if (!el.dataset.clip) { a = el; break; }
      if (!a) continue;                  // more overlap than voices: skip one
      a.dataset.clip = w.id;
      fresh = true;
    }
    const url = w.path ? ('/file?path=' + encodeURIComponent(w.path)) : '';
    if (url && a.dataset.src !== url) {
      a.dataset.src = url;
      a.src = url;
      fresh = true;
    }
    a.muted = !!SBE.muted;
    // THE ENVELOPE, HEARD. The render builds a `volume` expression and the
    // export writes level keyframes; the preview has to move the same number
    // or the one place the user checks his work is the one place the fade
    // does not exist. `w.at - w.start` is the STRIP-relative second, which is
    // the envelope's own clock.
    if (w.vol !== undefined) {
      // AN AUDIO TRACK STRIP brings its volume with it: the same curve the
      // render's `volume` is built from (envelope × strip fader × track
      // fader), at this second of the strip. It plays at 1x.
      a.volume = Math.max(0, Math.min(1, sbeNum(w.vol, 1)));
      try { a.playbackRate = 1; } catch (e) {}
    } else {
      const c2 = sbeById(SBE.clips, w.id);
      const win = c2 ? sbeClipAudio(c2) : null;
      // The envelope's clock is the strip AS PLAYED — film seconds into it —
      // which is `(source second - in-point) / speed`.
      a.volume = win ? sbeGainAt(c2, win.len, (w.at - win.start) / win.speed) : 1;
      try { a.playbackRate = win ? win.speed : 1; } catch (e) {}
    }
    try {
      if (fresh || force || Math.abs(a.currentTime - w.at) > SBE_STRIP_SLIP) {
        a.currentTime = w.at;
      }
      if (SBE.playing) { if (a.paused) a.play().catch(() => {}); }
      else if (!a.paused) a.pause();
    } catch (e) {}
  }
  sbePictureGainSync();
  sbeMusicLevelSync();
}

// THE PICTURE'S OWN SOUND GETS ITS ENVELOPE TOO. A linked clip is heard
// through the picture element, and that element was held at volume 1 — so a
// clip's level line, its keyframes and its fades were in the render (the
// clip lane's `volume` term) and in the export, and missing from the one
// place the person cutting listens. An agent's cut that set clip sound at
// 0.9 under the score played at 1.0 here and 0.9 in the file. Same curve,
// same clock as the strip voices above: film seconds into the strip.
// Runs wherever the strips are synced (every frame, every scrub).
function sbePictureGainSync() {
  // The picture element on screen. (With two stage videos this is the LIVE
  // one — the black-flash fix's `sbeVid()`.)
  const v = sbeVid();
  if (!v) return;
  const c = sbeClipAt(SBE.clips, SBE.playhead);
  if (!c || !sbePictureCarriesSound(c)) return;
  const win = sbeClipAudio(c);
  const g = sbeGainAt(c, win.len, Math.max(0, SBE.playhead - win.film_start));
  const want = Math.max(0, Math.min(1, sbeNum(g, 1)));
  try { if (Math.abs(v.volume - want) > 1e-3) v.volume = want; } catch (e) {}
}

function sbeStripStop() {
  for (const a of (SBE.stripEls || [])) {
    try { a.pause(); } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// COMMANDS
// ---------------------------------------------------------------------------
// THE VIEW FOLLOWS THE PICTURE, ONE SCREENFUL AT A TIME. Called from
// sbePaintHead, which runs on every animation frame while the film plays, so
// the cheap early return in sbeFollowScroll is what keeps it from writing
// scrollLeft sixty times a second and cancelling a drag of the scrollbar.
function sbeFollow() {
  if (!SBE.playing) return;
  const box = sbeEl('sbeScroll');
  if (!box) return;
  const max = Math.max(0, box.scrollWidth - box.clientWidth);
  if (max <= 0) return;
  const want = sbeFollowScroll(sbePx(SBE.playhead), box.scrollLeft,
                               box.clientWidth, max);
  if (Math.abs(want - box.scrollLeft) > 1) box.scrollLeft = want;
}

// ---- zoom, all three doors: the buttons, the slider, and alt + wheel ----
// The floor is never a constant: it is whatever puts THIS film in THIS
// window, so the slider's left end always means "all of it".
function sbeZoomMin() {
  const box = sbeEl('sbeScroll');
  return sbeZoomFitPps(sbeSpan(), box ? box.clientWidth : 900);
}

// `at` is a film time to hold still (alt + wheel passes the one under the
// pointer); without it the playhead is held if it is on screen, the middle of
// the view if it is not.
function sbeZoomTo(pps, at) {
  const box = sbeEl('sbeScroll');
  const lo = sbeZoomMin();
  const hi = Math.max(lo, SBE_PPS_MAX);
  const want = Math.max(lo, Math.min(hi, sbeNum(pps, SBE.pps)));
  if (!box) { SBE.pps = want; sbePaint(); return; }
  const anchor = sbeZoomAnchor(SBE.playhead, box.scrollLeft, box.clientWidth,
                               SBE.pps, at);
  SBE.pps = want;
  sbePaint();
  box.scrollLeft = sbeZoomScroll(anchor, SBE.pps,
                                 Math.max(0, box.scrollWidth - box.clientWidth));
  sbePaintChrome();
}

// The − / + buttons keep the old ladder, clamped to the live floor so they can
// never step past "the whole film" and leave the slider disagreeing with them.
function sbeZoom(dir) {
  const lo = sbeZoomMin();
  const steps = [8, 12, 18, 26, 42, 64, 96, 140, 200].filter(s => s > lo);
  steps.unshift(lo);
  let i = 0;
  for (let k = 0; k < steps.length; k++) if (steps[k] <= SBE.pps + 1e-6) i = k;
  sbeZoomTo(steps[Math.max(0, Math.min(steps.length - 1, i + dir))]);
}

// ⇧Z — FIT. The slider's left end already means "all of it"; this is its key.
function sbeZoomFit() { sbeZoomTo(sbeZoomMin()); }

// ↑ ↓ — THE PREVIOUS / NEXT CUT: every edge a clip has on the picture lane,
// plus the two ends of the sequence. The playhead lands exactly on one.
function sbeJumpCut(dir) {
  const marks = [0, sbeFilmDuration(SBE.clips)];
  for (const c of SBE.clips || []) marks.push(sbeNum(c.film_start), sbeNum(c.film_end));
  const eps = 0.5 / sbeFps();
  const now = SBE.playhead;
  let want = null;
  for (const m of marks) {
    if (dir < 0 && m < now - eps && (want === null || m > want)) want = m;
    if (dir > 0 && m > now + eps && (want === null || m < want)) want = m;
  }
  if (want === null) return;
  sbeStop();
  sbeSeek(want);
}

// N — SNAP. The transport's own checkbox, so the key and the box are one state.
function sbeToggleSnap() {
  const box = sbeEl('sbeSnapOn');
  if (!box) return;
  box.checked = !box.checked;
  sbePaint();
  phosToast(box.checked ? T('editor.snap_to_beat_is_on', 'Snap to beat is on.') : T('editor.snap_to_beat_is_off', 'Snap to beat is off — clips move freely.'),
            { duration: 2000 });
}

// A tooltip's keys, read from the one shortcut table (webapp/js/shortcuts.js).
function sbeKeyHint(id) {
  const h = (typeof shortcutHint === 'function') ? shortcutHint(id) : '';
  return h ? ' (' + h + ')' : '';
}

function sbeZoomSlide(v) {
  const lo = sbeZoomMin();
  sbeZoomTo(sbeZoomFromSlider(v, lo, Math.max(lo, SBE_PPS_MAX)));
}

// shift + wheel pans, alt + wheel (or a trackpad pinch) zooms around the
// pointer — the gestures every NLE and every DAW already has. A plain wheel is
// left alone: it belongs to the column, which scrolls vertically.
function sbeOnTlWheel(ev) {
  const box = sbeEl('sbeScroll');
  if (!box) return;
  // PINCH IS ZOOM, and it was not. A trackpad pinch arrives as a `wheel`
  // event with `ctrlKey` set — that is how every browser reports it — so the
  // one zoom gesture a Mac user tries first did nothing here, and on a page
  // with no handler it would have zoomed the whole panel instead. Alt+wheel
  // stays for a mouse.
  if (ev.altKey || ev.ctrlKey) {
    ev.preventDefault();
    const r = box.getBoundingClientRect();
    const at = (box.scrollLeft + (ev.clientX - r.left)) / Math.max(1e-6, SBE.pps);
    const k = Math.pow(1.0015, -(ev.deltaY || 0));
    sbeZoomTo(SBE.pps * k, at);
    return;
  }
  // A trackpad sends horizontal intent as deltaX with no modifier at all, and
  // refusing that would be refusing the one gesture Mac users already know.
  const dx = (ev.shiftKey ? (ev.deltaY || ev.deltaX) : ev.deltaX) || 0;
  if (!dx) return;
  ev.preventDefault();
  box.scrollLeft += dx;
}

// THE VERBS, AND THE ONE RULE THEY ALL FOLLOW. Each of these used to read
// `SBE.sel` and act on exactly one clip. They now act on the whole selection —
// and on a selection of one they take the SAME path they always did, with the
// same toast, because that is the behaviour on disk, in the tests and in the
// owner's hands. Only the plural case is new.
// LIFT, RIPPLE AND DELETE SOUND on track strips. Right to left, so a ripple
// never slides a later victim out from under the ids it was handed.
function sbeTsDeleteSel(ripple) {
  const ts = sbeTsSelIds();
  if (!ts.length) return false;
  const order = ts.map(id => sbeTsFind(SBE.tracks, id)).filter(Boolean)
    .sort((a, b) => sbeNum(b.strip.film_start) - sbeNum(a.strip.film_start))
    .map(f => String(f.strip.id));
  const done = sbeTsMutateEach(order, (tracks, id) => sbeTsDelete(tracks, id, ripple));
  if (done) { SBE.sel = ''; SBE.tsSet = []; sbePaint(); }
  return true;
}

// DUPLICATE ON SOUND. A track strip is copied right after itself on its own
// track; the A2 bed and an A1 clip's sound are copied onto an audio track,
// because A2 holds one strip and A1 belongs to its picture. True when the
// selection was a sound (whether or not it could act), false for a shot.
function sbeTsDuplicateSel() {
  const ts = sbeTsSelIds();
  if (ts.length) {
    const done = sbeTsMutateEach(ts, (tracks, id) => sbeTsDuplicate(tracks, id));
    if (done) {
      const made = done.map(r => String(r.added.id));
      SBE.tsSet = made;
      SBE.sel = '@ts:' + made[0];
      sbePaint();
    }
    sbeBlurControl();
    return true;
  }
  let src = null;
  let from = '';
  if (SBE.sel === '@music') {
    src = sbeTsFromBed(SBE.audio, SBE.peaks ? SBE.peaks.duration : 0);
    from = 'soundtrack';
  } else if (sbeSoundLaneSel()) {
    src = sbeTsFromClip(sbeById(SBE.clips, SBE.sel));
    from = T('editor.clip_s_sound', 'clip\'s sound');
  } else {
    return false;
  }
  if (!src.strip) { phosToast(src.why, { duration: 7000 }); return true; }
  const r = sbeTsMutate(tracks => sbeTsPlace(tracks, '', src.strip, src.strip.film_start));
  if (r) {
    const i = (SBE.tracks || []).findIndex(t => String(t.id) === String(r.track));
    sbeTsSelectOne(r.added.id);
    sbePaint();
    phosToast(T('editor.copied_the', 'Copied the ') + from + ' onto ' + sbeTrackLabel(i) + ' at '
              + sbeFmtTime(r.added.film_start) + T('editor.right_after_the_original_it', ', right after the original. It plays ')
              + 'with everything above it; drag it wherever it belongs.',
              { duration: 7000 });
  }
  sbeBlurControl();
  return true;
}

function sbeRippleSelected() {
  if (sbeTsDeleteSel(true)) return;
  const ids = sbeSelIds();
  if (!ids.length) return;
  if (ids.length === 1) {
    sbeMutate(cs => sbeRippleDelete(cs, ids[0]));
  } else {
    // RIGHT TO LEFT. A ripple closes the gap it leaves, so removing the
    // earliest first slides every later victim earlier — and the ids are
    // still valid, but the film underneath them is not the one the user was
    // looking at. Taking the last one first leaves the earlier ones exactly
    // where they were drawn.
    sbeMutateEach(ids.slice().reverse(), (cs, id) => sbeRippleDelete(cs, id));
  }
  SBE.sel = ''; SBE.selSet = [];
  sbePaint();
}

function sbeLiftSelected() {
  if (sbeTsDeleteSel(false)) return;
  const ids = sbeSelIds();
  if (!ids.length) return;
  if (ids.length === 1) sbeMutate(cs => sbeLiftDelete(cs, ids[0]));
  else sbeMutateEach(ids, (cs, id) => sbeLiftDelete(cs, id));
  SBE.sel = ''; SBE.selSet = [];
  sbePaint();
}

function sbeDuplicateSel() {
  if (sbeTsDuplicateSel()) return;
  const many = sbeSelIds();
  if (many.length > 1) {
    // Each selected shot gets its own copy right behind it, and the COPIES
    // become the selection — the same rule the single case follows, so the
    // next verb acts on the thing just made.
    const made = [];
    const ok = sbeMutateEach(many, (cs, id) => {
      const r = sbeDuplicate(cs, id);
      if (r.ok && r.added) made.push(String(r.added.id));
      return r;
    });
    if (ok && made.length) { SBE.selSet = made; SBE.sel = made[0]; sbePaint(); }
    sbeBlurControl();
    return;
  }
  if (!SBE.sel) return;
  let added = null;
  const ok = sbeMutate(cs => { const r = sbeDuplicate(cs, SBE.sel); if (r.ok) added = r.added; return r; });
  if (!ok) return;
  // THE COPY IS THE SELECTION NOW — it is the thing just made, and the one
  // the next key press should act on.
  if (added) { SBE.sel = added.id; sbePaint(); }
  sbeBlurControl();
}

function sbeSplitHere() {
  const ts = sbeTsSelIds();
  if (ts.length) {
    const at = SBE.playhead;
    const under = ts.filter(id => {
      const f = sbeTsFind(SBE.tracks, id);
      if (!f) return false;
      const w = sbeTsWindow(f.strip);
      return at > w.film_start && at < w.film_end;
    });
    if (!under.length) {
      phosToast(T('editor.put_the_playhead_inside_the', 'Put the playhead inside the selected sound first — Split cuts it there.'), {});
      return;
    }
    sbeTsMutateEach(under, (tracks, id) => sbeTsSplit(tracks, id, at));
    return;
  }
  sbeMutate(cs => sbeSplitAt(cs, SBE.playhead, undefined, SBE.transitions || []));
}

function sbeToggleLock() {
  const ts = sbeTsSelIds();
  if (ts.length) {
    const f = sbeTsFind(SBE.tracks, String(SBE.sel).slice(4));
    const on = !(f && f.strip.locked === true);
    sbeTsMutateEach(ts, (tracks, id) => sbeTsSetStrip(tracks, id, { locked: on }));
    return;
  }
  const ids = sbeSelIds();
  const first = sbeById(SBE.clips, ids[0]);
  if (!first) return;
  // THE PRIMARY DECIDES, so a mixed selection CONVERGES rather than inverting
  // clip by clip. Pressing Lock over three shots where one is already pinned
  // should end with three pinned shots, which is what the button says it will
  // do; per-clip inversion would leave the row half on and half off and the
  // label lying about both.
  const on = !first.locked;
  const before = JSON.stringify(SBE.clips);
  let touched = 0;
  for (const id of ids) {
    const c = sbeById(SBE.clips, id);
    if (!c || !!c.locked === on) continue;
    c.locked = on;
    if (on) c._pin = sbeNum(c.film_start); else delete c._pin;
    c.source = 'human';
    touched++;
  }
  if (!touched) return;
  sbeLayout(SBE.clips);
  SBE.undo.push(before);
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

function sbePlace(i) {
  const u = (SBE.unplaced || [])[i];
  if (!u) return;
  const at = (u.slot && u.slot.film_start !== undefined)
    ? sbeNum(u.slot.film_start) : sbeFilmDuration(SBE.clips);
  const ok = sbeMutate(cs => sbePlaceUnplaced(cs, u, at));
  if (ok) {
    SBE.unplaced = SBE.unplaced.filter((_, k) => k !== i);
    sbePaint();
  }
}

// FILM-08: the newest unplaced take rendered for the SAME slot a clip sits
// in — the thing "Replace with…" on the clip bar / context menu offers
// without a picker. Last match wins: `unplaced` lists in the order the
// server built it (render order), so the last one sharing this slot is the
// most recent alternate.
function sbeAltForClip(c) {
  if (!c) return null;
  let best = null;
  for (const u of (SBE.unplaced || [])) {
    if (u.slot && u.slot.film_start !== undefined
        && Math.abs(sbeNum(u.slot.film_start) - sbeNum(c.film_start)) < 0.05) {
      best = u;
    }
  }
  return best;
}

function sbeReplaceSelWithAlt() {
  const c = sbeById(SBE.clips, SBE.sel);
  if (!c) return;
  const u = sbeAltForClip(c);
  if (!u) { phosToast(T('editor.no_rendered_alternate_for_this_2', 'No rendered alternate for this shot is waiting.'), {}); return; }
  const item = { path: u.path, proxy: u.proxy || null, duration_s: u.duration_s, n: u.n, title: u.title };
  const ok = sbeMutate(cs => sbeReplaceClip(cs, c.id, item));
  if (ok) {
    SBE.unplaced = (SBE.unplaced || []).filter(x => x !== u);
    phosToast(T('editor.replaced_with_the_rendered_alternate', 'Replaced with the rendered alternate. Same cut, same timings.'),
              { kind: 'success', duration: 5000 });
    sbePaint();
  }
}

// FILM-08: swap an unplaced alternate into the clip already sitting in the
// hole it was rendered for. Same slot, same trim (clamped), adjustments,
// frame and transitions — only the source changes. Unlike Place, this never
// ripples anything: the film stays exactly as long as it was.
function sbeSwapIn(i) {
  const u = (SBE.unplaced || [])[i];
  if (!u || !u.slot || u.slot.film_start === undefined) return;
  const target = (SBE.clips || []).find(
    x => Math.abs(sbeNum(x.film_start) - sbeNum(u.slot.film_start)) < 0.05);
  if (!target) { phosToast(T('editor.that_slot_is_empty_now', 'That slot is empty now — use Place instead.'), {}); return; }
  const item = { path: u.path, proxy: u.proxy || null,
                 duration_s: u.duration_s, n: u.n, title: u.title };
  const ok = sbeMutate(cs => sbeReplaceClip(cs, target.id, item));
  if (ok) {
    SBE.unplaced = SBE.unplaced.filter((_, k) => k !== i);
    phosToast(T('editor.swapped_in_for_shot', 'Swapped in for shot ') + (target.n !== undefined && target.n !== null ? target.n : '')
              + '. Same cut, same timings.', { kind: 'success', duration: 5000 });
    sbePaint();
  }
}

// ---------------------------------------------------------------------------
// PREPARE / AUTO / GENERATE / RENDER
// ---------------------------------------------------------------------------
// The soundtrack the DOCUMENT holds: what Save, export, reload and Render use.
function sbeCommittedMusic() {
  return String((SBE.audio && SBE.audio.path) || '');
}

// A new soundtrack is ONE document edit (one undo step, one save). Before
// this, Prepare only wrote peaks beside the board: the preview kept the old
// song, Render took the typed path, and Save/export/reload kept the old one.
function sbeMusicAdopt(path) {
  path = String(path || '').trim();
  const owned = String((SBE.edit && SBE.edit.audio && SBE.edit.audio.path) || '');
  if (!path || path === owned) return false;
  const old = SBE.audio || {};
  const before = JSON.stringify(SBE.audio || null);
  const beforeEdit = JSON.stringify((SBE.edit && SBE.edit.audio) || null);
  // The track already on screen (discovered from peaks.json, never saved)
  // keeps its placement and cuts; a different song starts clean.
  const same = path === sbeCommittedMusic();
  const next = same ? Object.assign({}, old)
                    : { path: path, offset: 0, peaks: 'peaks.json' };
  if (!same && old.mode) next.mode = old.mode;          // keep the mix choices,
  if (!same && old.mix) next.mix = Object.assign({}, old.mix); // drop the cuts
  sbeSetAudio(next);
  if (!same) { SBE.peaks = null; SBE.peaksFor = ''; }
  if (typeof sbeSyncMusic === 'function') sbeSyncMusic();
  sbeMusicUndoPush(before, beforeEdit);
  sbePaintMusicName();
  return true;
}

function sbeMusicRemove() {
  if (!sbeCommittedMusic()) return;
  const before = JSON.stringify(SBE.audio || null);
  const beforeEdit = JSON.stringify((SBE.edit && SBE.edit.audio) || null);
  sbeSetAudio(null);
  SBE.edit.audio = { removed: true };   // no `path`: every reader sees no track
  SBE.peaks = null; SBE.peaksFor = '';
  if (typeof sbeSyncMusic === 'function') sbeSyncMusic();
  const box = sbeEl('sbeMusic'); if (box) box.value = '';
  sbeMusicUndoPush(before, beforeEdit);
  sbePaintMusicName();
  phosToast('Soundtrack removed. Undo brings it back.', { kind: 'info' });
}

// sbeMusicCommit compares objects and expects one before; a track appearing
// or disappearing is always a change, so push the step directly, recording
// what the DOCUMENT held before (it may differ from what was on screen).
function sbeMusicUndoPush(beforeJson, beforeEditJson) {
  const snap = JSON.parse(sbeSnapshot(JSON.parse(beforeJson)));
  snap.edit_audio = JSON.parse(beforeEditJson);
  SBE.undo.push(JSON.stringify(snap));
  if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
  SBE.redo.length = 0;
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaint();
  sbeQueueSave();
}

async function sbePrepare() {
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  // The film (and draft) this Prepare belongs to: another one may be open
  // by the time the server answers.
  const forId = SBE.id, forDraft = SBE.activeDraft || '';
  const music = (sbeEl('sbeMusic').value || '').trim();
  if (music) fd.set('music', music);
  let r;
  try { r = await (await fetch('/storyboard/edit/prepare', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) {
    phosToast(r.error || 'Could not start.', { kind: 'danger' });
    if (r.prepare) { SBE.prepare = r.prepare; sbePaintChrome(); }
    return;
  }
  // Only a path the server accepted becomes the film's soundtrack; a typo
  // or a missing file must not replace a good one.
  if (SBE.id !== forId || (SBE.activeDraft || '') !== forDraft) return;
  if (music) sbeMusicAdopt(music);
  SBE.prepare = r.prepare || { state: 'running', stage: 'start' };
  sbePaintChrome();
}

async function sbePrepareCancel() {
  const fd = new URLSearchParams(); fd.set('id', SBE.id);
  try { await fetch('/storyboard/edit/cancel', { method: 'POST', body: fd }); } catch (e) {}
}

async function sbeAuto() {
  if (!confirm(T('editor.re_cut_this_film_from', 'Re-cut this film from scratch?\n\n') +
      T('editor.the_auto_editor_picks_the', 'The auto-editor picks the best window of every clip and cuts on the beat. ') +
      T('editor.it_throws_away_the_arrangement', 'It THROWS AWAY the arrangement on screen — every trim, every move, every split.\n\n') +
      T('editor.the_clips_themselves_are_untouched', 'The clips themselves are untouched.'))) return;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  const music = (sbeEl('sbeMusic').value || '').trim();
  if (music) fd.set('music', music);
  let r;
  try { r = await (await fetch('/storyboard/edit/auto', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) { phosToast(r.error || 'The auto-edit failed.', { kind: 'danger' }); return; }
  SBE.undo.length = 0; SBE.redo.length = 0;
  sbeAdopt(r, true);
  phosToast(T('editor.re_cut', 'Re-cut · ') + (r.edit.clips || []).length + ' clips.', { kind: 'success' });
}

// EDITOR-13 (Codex 4.17.0): THE ARRANGEMENT AN ANALYSIS MEASURES. Match
// colour and Auto-align used to read the last SAVE, then apply to the clip on
// screen with the same id — a replaced or trimmed clip got a correction
// measured on its old file or window, and a clip added since was never
// measured. The request now carries what is on screen (the save's own
// serialisation), and each clip's fingerprint is kept so a proposal only
// lands on the clip it was measured on. `place`: where it sits on the film
// matters too (Auto-align reads the song under it; Match colour does not).
function sbeAnalysisFp(c, place) {
  if (!c) return '';
  const f = [String(c.path || ''), sbeRound(c.start), sbeRound(c.end), sbeSpeed(c)];
  if (place) f.push(sbeRound(c.film_start), sbeRound(c.film_end));
  return JSON.stringify(f);
}
function sbeAnalysisSnapshot(fd, place) {
  const body = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips,
                             overlays: SBE.overlays, tracks: SBE.tracks,
                             transitions: SBE.transitions, markers: SBE.markers,
                             expect: null });
  fd.set('edit', JSON.stringify(body.edit));
  const fp = {};
  for (const c of (SBE.clips || [])) fp[String(c.id)] = sbeAnalysisFp(c, place);
  return fp;
}
function sbeAnalysisFresh(id, fp, place) {
  const c = sbeById(SBE.clips, id);
  return !!c && fp[String(id)] !== undefined && sbeAnalysisFp(c, place) === fp[String(id)];
}

// FILM-05: "AUTO-ALIGN LIP-SYNC". A few seconds of CPU per shot, no render —
// the scorer's own best-lag search, run against the song for every singing
// shot on the film, and proposed rather than applied: one toast names how
// many are off by more than a frame, and Accept applies every proposal as
// ONE undo step (`sbeMutateEach`), same shape as every batch verb here.
async function sbeAutoAlign() {
  if (!SBE.open || !SBE.id) return;
  const btn = sbeEl('sbeAlignBtn');
  if (btn) btn.disabled = true;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  // EDITOR-13: MEASURE WHAT IS ON SCREEN, and remember exactly what that
  // was, so a proposal can only land on the clip it was measured on.
  const fp = sbeAnalysisSnapshot(fd, true);
  let r;
  try { r = await (await fetch('/storyboard/edit/auto-align', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (btn) btn.disabled = false;
  if (!r || !r.ok) { phosToast((r && r.error) || 'Auto-align could not run.', { kind: 'danger' }); return; }
  const props = (r.proposals || []).filter(p => sbeAnalysisFresh(p.id, fp, true));
  // EDITOR-9: A SHOT THAT COULD NOT BE MEASURED IS NOT A SHOT IN SYNC. No
  // face held, or too little voice or mouth motion to compare — said, and
  // never folded into "already matches".
  const skipped = (r.skipped || []).length;
  const unmeasured = skipped
    ? (skipped + (skipped === 1 ? T('editor.singing_shot', ' singing shot') : T('editor.singing_shots', ' singing shots')) + T('editor.could_not_be', ' could not be ') +
       T('editor.measured_no_face_held_or', 'measured (no face held, or too little voice to compare) and ') +
       (skipped === 1 ? 'was' : 'were') + T('editor.left_alone', ' left alone.'))
    : '';
  if (!props.length) {
    if (skipped) {
      phosToast(unmeasured + (sbeNum(r.checked, 0)
                  ? T('editor.the_rest_already_match_the', ' The rest already match the song within a frame.') : ''),
                { icon: 'ph-info', duration: 8000 });
    } else if (!sbeNum(r.checked, 0)) {
      phosToast(T('editor.there_are_no_singing_lip', 'There are no singing (lip-sync) shots on this film to align.'),
                { duration: 5000 });
    } else {
      phosToast(T('editor.every_singing_shot_already_matches', 'Every singing shot already matches the song within a frame.'),
                { kind: 'success', duration: 5000 });
    }
    return;
  }
  const deltas = {};
  const ids = [];
  for (const p of props) { deltas[p.id] = sbeNum(p.delta_sec); ids.push(p.id); }
  const el = phosToast(TP('editor.shots_off_the_song', props.length, {one: '{count} shot is off the song by more than a frame.', other: '{count} shots are off the song by more than a frame.'})
                       + (unmeasured ? ' ' + unmeasured : ''),
                       { icon: 'ph-info', duration: 20000 });
  if (!el) return;
  const a = document.createElement('a');
  a.href = '#';
  a.className = 'phos-toast-action';
  a.textContent = T('editor.accept_all', 'Accept all (') + ids.length + ')';
  a.onclick = (ev) => {
    ev.preventDefault();
    el.remove();
    // A shot trimmed, slipped, moved or replaced since it was measured is
    // not the shot the number is about — it is left alone, and said.
    const live = ids.filter(id => sbeAnalysisFresh(id, fp, true));
    const stale = ids.length - live.length;
    if (!live.length) {
      phosToast(T('editor.those_shots_changed_after_they', 'Those shots changed after they were measured — run Auto-align again.'),
                { duration: 6000 });
      return;
    }
    const ok = sbeMutateEach(live, (cs, id) => sbeSlip(cs, id, deltas[id]));
    if (ok) {
      phosToast(T('editor.snapped', 'Snapped ') + live.length + T('editor.shot_s_to_the_song', ' shot(s) to the song. One Undo puts them all back.')
                + (stale ? ' ' + stale + T('editor.changed_after_they_were_measured', ' changed after they were measured and were left alone.') : ''),
                { kind: 'success', duration: 6000 });
    }
  };
  el.appendChild(a);
}

// FILM-14: "Match colour across the film". Proposals at full (100%)
// strength are fetched once on open; the slider only SCALES them (cheap,
// no round trip per drag) until Apply writes the scaled values as one
// undo step. The hero is the one selected clip if exactly one is
// selected when the dialog opens, else the server's own median.
let _sbeMatchProposals = [];
let _sbeMatchFp = {};
async function sbeMatchColourOpen() {
  if (!SBE.open || !SBE.id) return;
  sbeEl('sbeMatchModal').classList.add('show');
  sbeEl('sbeMatchGo').disabled = true;
  sbeEl('sbeMatchStrength').value = 100;
  sbeEl('sbeMatchStrengthHint').textContent = '100%';
  sbeEl('sbeMatchWhere').textContent = T('editor.reading_one_frame_from_every', 'Reading one frame from every clip…');
  const heroId = (sbeSelCount() === 1) ? SBE.sel : '';
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  if (heroId) fd.set('ref', heroId);
  _sbeMatchFp = sbeAnalysisSnapshot(fd, false);
  let r;
  try { r = await (await fetch('/storyboard/edit/match-colour', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    sbeEl('sbeMatchWhere').textContent = (r && r.error) || 'Could not read the film.';
    return;
  }
  _sbeMatchProposals = (r.proposals || []).filter(p => sbeAnalysisFresh(p.id, _sbeMatchFp, false));
  const hero = heroId ? sbeNiceName((sbeById(SBE.clips, heroId) || {}).title || 'this clip')
                      : T('editor.the_film_s_median', "the film's median");
  sbeEl('sbeMatchWhere').textContent = _sbeMatchProposals.length
    ? (_sbeMatchProposals.length + ' of ' + (r.proposals || []).length + (heroId ? '' : ' other')
       + ' clip(s) differ from ' + hero + T('editor.by_more_than_a_touch', ' by more than a touch.'))
    : (T('editor.every_clip_already_matches', 'Every clip already matches ') + hero + '.');
  sbeEl('sbeMatchGo').disabled = !_sbeMatchProposals.length;
}
function sbeMatchClose() { sbeEl('sbeMatchModal').classList.remove('show'); }
function sbeMatchStrengthPreview(v) {
  sbeEl('sbeMatchStrengthHint').textContent = Math.round(sbeNum(v)) + '%';
}
function sbeMatchApply() {
  if (!_sbeMatchProposals.length) return;
  const k = Math.max(0, Math.min(100, sbeNum(sbeEl('sbeMatchStrength').value, 100))) / 100;
  // EDITOR-13: only onto the picture that was sampled.
  const ids = _sbeMatchProposals.map(p => p.id)
    .filter(id => sbeAnalysisFresh(id, _sbeMatchFp, false));
  const stale = _sbeMatchProposals.length - ids.length;
  if (!ids.length) {
    sbeMatchClose();
    phosToast(T('editor.those_clips_changed_after_they', 'Those clips changed after they were sampled — open Match colour again.'),
              { duration: 6000 });
    return;
  }
  const byId = {};
  for (const p of _sbeMatchProposals) byId[p.id] = p;
  const ok = sbeMutateEach(ids, (cs, id) => {
    const p = byId[id];
    let res = { clips: cs, ok: true };
    for (const field of ['exposure', 'temp', 'tint']) {
      res = sbeSetGrade(res.clips, id, field,
        sbeGrade(sbeById(res.clips, id))[field] + sbeNum(p[field], 0) * k);
      if (!res.ok) return res;
    }
    return res;
  });
  sbeMatchClose();
  if (ok) {
    phosToast(T('editor.colour_matched_on', 'Colour matched on ') + ids.length + ' clip(s) at ' + Math.round(k * 100)
              + T('editor.one_undo_puts_them_all', '%. One Undo puts them all back.')
              + (stale ? ' ' + stale + T('editor.changed_after_they_were_sampled', ' changed after they were sampled and were left alone.') : ''),
              { kind: 'success', duration: 6000 });
  }
}

let _sbeGenAt = 0;
// THE SHOT A CLIP CAME FROM, from the pool the payload already carries.
// By path — a clip on the timeline is a file, and the pool row for that
// file knows its shot number, its prompt and its character.
function sbeShotForClip(c) {
  if (!c || !c.path) return null;
  const from = sbeGradedFrom(c);
  return (SBE.pool || []).find(r => r.path === c.path) || (from && (SBE.pool || []).find(r => r.path === from)) || null;
}

// RETAKE: the same modal a hole uses, seeded from the clip — its prompt to
// edit, its length as the length, its slot as the slot — and `retake_of` so
// the new take comes back offered against THIS clip rather than as a loose
// shot under the timeline.
let _sbeRetakeOf = '';
// FILM-35: THE CLIP'S OWN PATH, sent alongside its id. The server used to
// resolve `retake_of` by loading the SAVED edit.json and looking the clip id
// up in it — so a clip split, duplicated or added since the last manual Save
// (the normal state of a timeline, under the save model) did not exist there
// yet, and the retake refused with "that clip is not on this timeline any
// more" while it sat selected on screen. The path is everything the server
// actually needs (it matches the source shot by `draft_output`/
// `final_output`), and the client already has it without asking anyone.
let _sbeRetakePath = '';
function sbeRetakeSel() {
  const c = sbeById(SBE.clips, SBE.sel);
  const shot = c ? sbeShotForClip(c) : null;
  if (!c || !shot) { phosToast(T('editor.only_a_clip_that_came_2', 'Only a clip that came from a shot can be retaken.'), {}); return; }
  const len = Math.max(0.5, sbeNum(shot.duration_s, 0) || (sbeLen(c) * sbeSpeed(c) + 1));
  sbeGenOpen(sbeNum(c.film_start), len, { retakeOf: c.id, retakePath: shot.path,
                                          prompt: shot.prompt || '',
                                          name: shot.title || String(c.path).split('/').pop(),
                                          summary: sbeRetakeSummary(shot) });
}

// FILM-53: WHAT WILL ACTUALLY RENDER, before the person queues it. The
// dialog used to say only "LENGTH 7.7" and Draft/Delivery — nothing about
// which mode, which engine, which stretch of the song a singing shot is
// conditioned on, or the cost. "LTX a2v · song 0:09-0:16.6 · new seed ·
// ~14 min", built from the same fields the render itself reads
// (mode/audio_start_time) and the same per-shot cost model the board's own
// estimate uses (est_min, from `shot_render_secs` on the server).
function sbeRetakeSummary(shot) {
  const mode = String(shot.mode || '').toLowerCase();
  const bits = [mode === 'a2v' ? 'LTX a2v' : 'LTX'];
  if (mode === 'a2v' && shot.audio) {
    const t0 = sbeNum(shot.audio_start_time, 0);
    const t1 = t0 + sbeNum(shot.duration_s, 0);
    bits.push('song ' + sbeFmtTime(t0) + '-' + sbeFmtTime(t1));
  }
  bits.push(T('editor.new_seed', 'new seed'));
  const est = (shot.est_min || {}).draft;
  if (est) bits.push('~' + (est < 1 ? '<1' : Math.round(est)) + T('editor.min_draft', ' min (draft)'));
  return bits.join(' · ');
}

function sbeGenOpen(filmStart, duration, opts) {
  _sbeGenAt = sbeNum(filmStart);
  _sbeRetakeOf = (opts && opts.retakeOf) || '';
  _sbeRetakePath = (opts && opts.retakePath) || '';
  sbeEl('sbeGenWhere').textContent = _sbeRetakeOf
    ? (((opts && opts.summary) ? opts.summary + ' — ' : '')
       + T('editor.a_new_take_of', 'A new take of ') + (opts.name || 'this clip') + T('editor.the_same_shot_and_character', ': the same shot and character, a new ') +
       T('editor.seed_the_prompt_below_to', 'seed, the prompt below to edit. When it lands, a line above the timeline offers it ') +
       T('editor.against_this_clip_use_it', 'against this clip — Use it, or keep the old one.'))
    : (T('editor.nothing_plays_between', 'Nothing plays between ') + sbeFmtTime(filmStart) + ' and ' +
       sbeFmtTime(sbeNum(filmStart) + sbeNum(duration)) + T('editor.this_shot_is_written_to', '. This shot is written to the ') +
       T('editor.storyboard_and_rendered_like_any', 'storyboard and rendered like any other.'));
  const ttl = sbeEl('sbeGenTitle');
  if (ttl) ttl.textContent = _sbeRetakeOf ? T('editor.retake_this_shot', 'Retake this shot') : T('editor.fill_this_hole', 'Fill this hole');
  const after = sbeEl('sbeGenAfter');
  if (after) after.hidden = !!_sbeRetakeOf;
  const box = sbeEl('sbeGenPrompt');
  if (box) box.value = (opts && opts.prompt) ? opts.prompt : '';
  const go = sbeEl('sbeGenGo');
  if (go) go.textContent = _sbeRetakeOf ? T('editor.queue_the_retake', 'Queue the retake') : T('editor.queue_the_shot', 'Queue the shot');
  // FLOOR, not round: a shot longer than the hole it was ordered for pushes
  // everything after it off the beat the moment it is placed.
  sbeEl('sbeGenDuration').value =
    Math.max(0.5, Math.floor(sbeNum(duration) * 10) / 10).toFixed(1);
  sbeEl('sbeGenParams').hidden = true;
  sbeEl('sbeGenParams').textContent = '';
  sbeEl('sbeGenGo').disabled = false;
  sbeEl('sbeGenModal').classList.add('show');
  setTimeout(() => { try { sbeEl('sbeGenPrompt').focus(); } catch (e) {} }, 30);
}
function sbeGenClose() { sbeEl('sbeGenModal').classList.remove('show'); }

async function sbeGenSubmit() {
  const prompt = (sbeEl('sbeGenPrompt').value || '').trim();
  if (!prompt) { phosToast(T('editor.write_what_the_shot_shows', 'Write what the shot shows.'), {}); return; }
  const btn = sbeEl('sbeGenGo');
  btn.disabled = true;
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  fd.set('prompt', prompt);
  fd.set('duration', String(sbeNum(sbeEl('sbeGenDuration').value, 5)));
  fd.set('film_start', String(_sbeGenAt));
  if (_sbeRetakeOf) fd.set('retake_of', _sbeRetakeOf);
  if (_sbeRetakePath) fd.set('retake_path', _sbeRetakePath);
  const on = document.querySelector('#sbeGenPass .pill-btn.active');
  fd.set('pass', (on && on.dataset.pass) || 'draft');
  let r;
  try { r = await (await fetch('/storyboard/edit/generate', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) {
    btn.disabled = false;
    phosToast(r.error || 'Could not queue the shot.', { kind: 'danger' });
    return;
  }
  // WHAT WILL ACTUALLY RENDER. make_job silently drops any form field it does
  // not name, so the server reads the params back off the queued job and hands
  // them here rather than echoing the request.
  const box = sbeEl('sbeGenParams');
  box.hidden = false;
  box.textContent = T('editor.queued_as_shot', 'queued as shot ') + r.n + ' (job ' + r.job_id + ')\n' +
    Object.keys(r.params || {}).map(k => k + ': ' + r.params[k]).join('\n');
  SBE.awaitingClip = Date.now();
  phosToast(T('editor.shot', 'Shot ') + r.n + T('editor.is_in_the_queue_it', ' is in the queue. It appears under the timeline when it lands.'),
            { kind: 'success', duration: 6000 });
}

// DELIVER AS — remembered in this browser, posted with every render, and
// painted onto the pills when the menu is built.
const SBE_DELIVER_FORMATS = ['h264', 'hevc', 'prores'];
const SBE_DELIVER_SIZES = ['native', '1080p', '2160p'];
const SBE_DELIVER_FINISH = ['none', 'grain', 'heavy_grain'];
function sbeDeliverGet() {
  let d = {};
  try { d = JSON.parse(localStorage.getItem('phos_deliver') || '{}') || {}; } catch (e) { d = {}; }
  return { format: SBE_DELIVER_FORMATS.indexOf(d.format) >= 0 ? d.format : 'h264',
           size: SBE_DELIVER_SIZES.indexOf(d.size) >= 0 ? d.size : 'native',
           finish: SBE_DELIVER_FINISH.indexOf(d.finish) >= 0 ? d.finish : 'none',
           // MASTER LOUDNESS IS ON BY DEFAULT (2 Nov). Off, the editor's film
           // came out 3-4 dB quieter than the agent's cut of the same film
           // and ~8 dB quieter in the dialogue: every film made by hand
           // sounded weak next to everything else. Unticking is remembered.
           loudnorm: d.loudnorm !== false };
}
// FILM-14: unlike Deliver's format/size/finish (a client preference posted
// with each render), the Film look rides IN THE DOCUMENT — `edit.settings`,
// which `sbeSaveBody` already carries through untouched — so it reaches the
// film render AND the NLE export (both read `edit.json` off disk) and
// stays true for whoever opens this __SEQ__ next.
function sbeSetFilmLook(value) {
  if (!SBE.open || !SBE.id) return;
  SBE.edit = SBE.edit || {};
  SBE.edit.settings = Object.assign({}, SBE.edit.settings || {}, { film_look: value || 'none' });
  SBE.dirty = true;
  sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
  sbePaintChrome();
  sbeQueueSave();
}

function sbeDeliverPick(key, value) {
  const d = sbeDeliverGet();
  d[key] = value;
  try { localStorage.setItem('phos_deliver', JSON.stringify(d)); } catch (e) {}
  sbeDeliverPaint();
}
function sbeDeliverToggleLoudnorm(on) {
  const d = sbeDeliverGet();
  d.loudnorm = !!on;
  try { localStorage.setItem('phos_deliver', JSON.stringify(d)); } catch (e) {}
  sbeDeliverPaint();
}
function sbeDeliverPaint() {
  const d = sbeDeliverGet();
  document.querySelectorAll('#sbeDeliverFormat .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.format === d.format));
  document.querySelectorAll('#sbeDeliverSize .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.size === d.size));
  document.querySelectorAll('#sbeDeliverFinish .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.finish === d.finish));
  const lnBox = sbeEl('sbeDeliverLoudnorm');
  if (lnBox && lnBox.checked !== d.loudnorm) lnBox.checked = d.loudnorm;
  const btn = sbeEl('sbeRenderBtn');
  if (btn && !SBE.rendering) {
    const short = ({ h264: '', hevc: 'HEVC', prores: 'ProRes' })[d.format];
    const size = d.size === 'native' ? '' : (d.size === '2160p' ? '4K' : '1080p');
    const fin = d.finish === 'none' ? '' : (d.finish === 'heavy_grain' ? T('editor.heavy_grain', 'heavy grain') : 'grain');
    // On is the default, so the button names only the exception.
    const ln = d.loudnorm ? '' : T('editor.no_master', 'no master');
    const tag = [short, size, fin, ln].filter(Boolean).join(' ');
    btn.textContent = tag ? (T('editor.render', 'Render · ') + tag) : T('editor.render_2', 'Render');
    btn.title = T('editor.assemble_the_film_as', 'Assemble the film as ') + ({ h264: 'H.264', hevc: 'HEVC', prores: T('editor.prores_422_hq', 'ProRes 422 HQ') })[d.format]
      + (d.size === 'native' ? T('editor.as_cut', ', as cut') : (d.size === '2160p' ? ' at 4K' : ' at 1080p'))
      + (d.loudnorm ? ', mastered to -15 LUFS with a -2 dB peak limit'
                    : T('editor.without_the_loudness_master', ', without the loudness master'))
      + T('editor.change_it_under_the_arrow', '. Change it under the arrow.');
  }
}

async function sbeRenderFilm() {
  if (SBE.rendering) return;
  // THE RENDER READS THE SAVED FILE, so a save that did not land renders the
  // previous cut — a film that is silently not the one on screen, which is
  // the worst possible way to find out about a failing save.
  if (SBE.dirty && !(await sbeSave(true))) {
    phosToast(T('editor.the_timeline_could_not_be', 'The timeline could not be saved, and the render builds from ') +
              T('editor.the_saved_file_it_would', 'the saved file — it would make the previous cut. Fix the save ') +
              'first.', { kind: 'danger', duration: 8000 });
    return;
  }
  // FILM-15: OFFLINE MEDIA BLOCKS THE RENDER, WITH THE LIST. Unlike a hole
  // (FILM-27, below) an offline clip is not something the assembler can make
  // honest on its own — it CAN pad the slot with black, but a film that
  // quietly went silent-black where a real shot used to be is the exact
  // "Rendered N clips" surprise this finding started from. Refuse here,
  // named, before spending an encode on it.
  if ((SBE.offline || []).length) {
    sbePaintOffline();
    const names = (SBE.clips || []).filter(c => sbeClipOffline(c))
      .map(c => sbeNiceName(c.title || String(c.path || '').split('/').pop()));
    phosToast((SBE.offline.length === 1 ? T('editor.1_clip_is', '1 clip is') : SBE.offline.length + T('editor.clips_are', ' clips are')) +
              ' offline' + (names.length ? ' — ' + names.slice(0, 4).join(', ') +
              (names.length > 4 ? ', …' : '') : '') +
              T('editor.relink_or_replace_them_before', '. Relink or replace them before rendering.'),
              { kind: 'danger', duration: 9000 });
    return;
  }
  // FILM-27: HOLES ARE NO LONGER DESTRUCTIVE. The assembler now pads every
  // gap with black at its exact length instead of closing it and sliding
  // everything after it — so the browser's own blocking "are you sure"
  // dialog was the wrong weight for "this will show some black", in the
  // one styled surface this app owns least. It warns in-app instead, and
  // does not block: "Fill" opens Generate a shot on the first hole, "Close
  // them" ripples every hole shut for whoever would rather have that.
  sbeNoticeHoles(sbeHoles(SBE.clips));
  const btn = sbeEl('sbeRenderBtn');
  const prev = btn.textContent;
  SBE.rendering = true;
  btn.disabled = true;
  btn.textContent = T('editor.starting', 'Starting…');
  sbeEl('sbeRenderNote').textContent =
    T('editor.one_ffmpeg_pass_over', 'One ffmpeg pass over ') + SBE.clips.length + T('editor.clips_this_takes_as_long', ' clips. This takes as long as an encode takes.');
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  // Render the DOCUMENT's soundtrack, the same one Save and export carry. A
  // path typed but never prepared is not part of the film.
  const music = String((SBE.audio && SBE.audio.path) || '');
  if (music) { fd.set('music', music); fd.set('music_mode', sbeMusicMode()); }
  const dl = sbeDeliverGet();
  fd.set('format', dl.format);
  fd.set('size', dl.size);
  fd.set('finish', dl.finish);
  fd.set('loudnorm', dl.loudnorm ? 'on' : 'off');
  // FILM-28: A JOB, NOT A BLOCKED REQUEST. The route used to hold the whole
  // fetch open until ffmpeg finished — no progress, and closing the tab (or
  // just impatience) had no way to say "stop". `edit/render/start` answers
  // with a job id the moment the render is queued; sbeRenderPoll below is
  // what actually watches it land.
  let started;
  try {
    started = await (await fetch('/storyboard/edit/render/start',
                                 { method: 'POST', body: fd })).json();
  } catch (e) { started = { ok: false, error: String(e) }; }
  if (!started.ok) {
    SBE.rendering = false;
    btn.disabled = false;
    btn.textContent = prev;
    sbeEl('sbeRenderNote').textContent = '';
    phosToast(started.error || 'The render could not be started.',
              { kind: 'danger', duration: 8000 });
    return;
  }
  SBE.renderJob = started.job;
  sbePaintRenderProgress(0);
  btn.textContent = T('editor.assembling', 'Assembling…');
  // EDITOR-12: THE FILM THIS RENDER IS OF, kept with the job — by the time
  // it lands the Editor may be showing another film.
  sbeRenderPoll(started.job, btn, prev, SBE.id, SBE.title || '');
}

// The job started above, watched to a finish. A fresh fetch every 1.2s
// rather than one held-open connection — the same reasoning `sbeTick`
// already uses for the save watchdog: a dropped poll costs nothing and
// re-arms on its own, where a held-open request either times out silently
// or, on some proxies, never notices the server went away at all.
async function sbeRenderPoll(job, btn, prev, boardId, boardTitle) {
  let r;
  try { r = await (await fetch('/storyboard/edit/render/status?job=' +
                               encodeURIComponent(job))).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (SBE.renderJob !== job) return;   // superseded — a newer poll owns the UI now
  if (!r.ok) {
    sbeRenderSettle(btn, prev);
    sbeEl('sbeRenderNote').textContent = '';
    phosToast(r.error || 'Lost track of the render.', { kind: 'danger', duration: 8000 });
    return;
  }
  if (r.state === 'running') {
    sbeEl('sbeRenderNote').innerHTML =
      T('editor.rendering', 'Rendering — ') + Math.round(sbeNum(r.elapsed_sec)) + T('editor.s_so_far', 's so far. ')
      + '<a href="#" class="phos-toast-action" onclick="sbeRenderCancel();return false;">Cancel</a>';
    sbePaintRenderProgress(sbeNum(r.elapsed_sec));
    SBE.renderPollTimer = setTimeout(() => sbeRenderPoll(job, btn, prev, boardId, boardTitle), 1200);
    return;
  }
  sbeRenderSettle(btn, prev);
  if (r.state === 'canceled') {
    sbeEl('sbeRenderNote').textContent = '';
    phosToast(T('editor.render_canceled', 'Render canceled.'), { duration: 4000 });
    return;
  }
  if (r.state !== 'done' || !r.result || !r.result.ok) {
    sbeEl('sbeRenderNote').textContent = '';
    phosToast((r.result && r.result.error) || r.error ||
              T('editor.the_film_could_not_be', 'The film could not be assembled.'), { kind: 'danger', duration: 8000 });
    return;
  }
  sbeRenderFinish(r.result, boardId, boardTitle);
}

// PROGRESS WHERE IT CAN BE SEEN. The note above lives inside the ▾ menu,
// which closes the moment Render is pressed, so a render ran with no visible
// progress and no reachable Cancel. The header chip is always on screen; it
// shows the running render, then goes back to "Last render" when it ends.
function sbePaintRenderProgress(sec) {
  const chip = sbeEl('sbeRenderChip');
  if (!chip) return;
  chip.hidden = false;
  chip.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'sbe-render-chip-label';
  label.textContent = T('editor.rendering_2', 'Rendering · ') + Math.round(sec || 0) + 's';
  chip.appendChild(label);
  const stop = document.createElement('button');
  stop.type = 'button'; stop.textContent = T('editor.cancel', 'Cancel');
  stop.onclick = () => sbeRenderCancel();
  chip.appendChild(stop);
}

function sbeRenderSettle(btn, prev) {
  SBE.rendering = false;
  SBE.renderJob = '';
  sbeRenderChipFor(SBE.id);
  if (SBE.renderPollTimer) { clearTimeout(SBE.renderPollTimer); SBE.renderPollTimer = null; }
  btn.disabled = false;
  btn.textContent = prev;
}

function sbeRenderCancel() {
  const job = SBE.renderJob;
  if (!job) return;
  sbeEl('sbeRenderNote').textContent = T('editor.canceling', 'Canceling…');
  const fd = new URLSearchParams();
  fd.set('job', job);
  fetch('/storyboard/edit/render/cancel', { method: 'POST', body: fd }).catch(() => {});
}

// The success tail — unchanged from before the job split, just no longer
// inline in sbeRenderFilm: it is reached from sbeRenderPoll the moment the
// job's own status answers "done".
function sbeRenderFinish(r, boardId, boardTitle) {
  // EDITOR-12 (Codex 4.17.0): EVERYTHING HERE IS ABOUT THE FILM THAT WAS
  // RENDERED, not the one open now. It used to read SBE.id at completion, so
  // switching films mid-render gave film B film A's "Last render" chip, and
  // Open / Show in Finder looked for A's file inside B.
  const id = boardId || SBE.id;
  const here = (id === SBE.id);
  if (here) {
    sbeEl('sbeRenderNote').textContent = (r.gaps_note || '') +
      T('editor.wrote', ' Wrote ') + Math.round(sbeNum(r.duration)) + 's to ' + (r.path || '').split('/').pop();
  }
  // FILM-24: THE RENDER STAYS ON THE TIMELINE. This used to end by switching
  // to Storyboard and opening the Film screen — which, combined with the
  // tab-entry race (FILM-02), sometimes landed on a DIFFERENT film's Film
  // screen while a "Rendered N clips" toast sat over it. Rendering to check
  // a cut is the normal loop, not a reason to leave the cut: the film is
  // ready where the user already is, one click from either place they might
  // want it.
  const focus = (r.path || '').split('/').pop();
  SBE.lastRenders = SBE.lastRenders || {};
  SBE.lastRenders[id] = { focus: focus, r: r };
  if (here) sbePaintRenderChip(id, focus, r);
  const toastEl = phosToast((here ? T('editor.film_ready', 'Film ready') : '"' + (boardTitle || 'The other film') + T('editor.is_ready', '" is ready'))
            + ' · ' + Math.round(sbeNum(r.duration)) + 's' +
            (r.deliver && r.deliver.label ? ' · ' + r.deliver.label : '') +
            (r.deliver && r.deliver.format === 'prores'
              ? T('editor.a_prores_mov_it_opens', ' — a ProRes .mov: it opens in an NLE or QuickTime, not in this preview') : '') +
            (r.gaps_note ? ' — ' + r.gaps_note : ''),
            { kind: 'success', duration: (r.gaps_note || (r.deliver && r.deliver.format === 'prores')) ? 11000 : 6000 });
  if (toastEl) {
    const open = document.createElement('a');
    open.href = '#'; open.className = 'phos-toast-action'; open.textContent = T('editor.open_3', 'Open');
    open.onclick = (ev) => { ev.preventDefault(); sbeOpenFilmScreen(id, focus); };
    const reveal = document.createElement('a');
    reveal.href = '#'; reveal.className = 'phos-toast-action'; reveal.textContent = T('editor.show_in_finder', 'Show in Finder');
    reveal.onclick = (ev) => { ev.preventDefault(); sbeRevealRender(id, focus); };
    toastEl.appendChild(open);
    toastEl.appendChild(reveal);
  }
}

// FILM-24's two actions, shared by the toast and the chip that outlives it.
// "Open" is exactly what the render used to do on its own: switch to
// Storyboard and land on this film's Film screen, focused on the file that
// just came out. Now it is something the user asks for instead of something
// that happens to them.
async function sbeOpenFilmScreen(id, focus) {
  if (typeof workflowSwitch === 'function') workflowSwitch('storyboard');
  if (id !== SB.id && typeof sbOpen === 'function') await sbOpen(id);
  if (typeof sbFilmOpen === 'function') sbFilmOpen({ focus: focus });
}

async function sbeRevealRender(id, focus) {
  const fd = new URLSearchParams();
  fd.set('id', id);
  if (focus) fd.set('name', focus);
  try { await fetch('/storyboard/reveal', { method: 'POST', body: fd }); }
  catch (e) {}
}

// THE LAST RENDER, next to the button that made it — so leaving the toast to
// vanish (or leaving the tab and coming back) does not cost the one thing
// most people actually want after a render: to look at it. Replaced by the
// next render; there is only ever one.
function sbePaintRenderChip(id, focus, r) {
  const chip = sbeEl('sbeRenderChip');
  if (!chip) return;
  chip.innerHTML = '';
  chip.hidden = false;
  if (chip.dataset) chip.dataset.board = String(id || '');
  const label = document.createElement('span');
  label.className = 'sbe-render-chip-label';
  label.textContent = T('editor.last_render', 'Last render · ') + Math.round(sbeNum(r.duration)) + 's';
  chip.appendChild(label);
  const open = document.createElement('button');
  open.type = 'button'; open.textContent = T('editor.open_3', 'Open');
  open.onclick = () => sbeOpenFilmScreen(id, focus);
  chip.appendChild(open);
  const reveal = document.createElement('button');
  reveal.type = 'button'; reveal.textContent = T('editor.show_in_finder', 'Show in Finder');
  reveal.onclick = () => sbeRevealRender(id, focus);
  chip.appendChild(reveal);
  if (r.path && typeof gradeOpen === 'function') {
    const grade = document.createElement('button');
    grade.type = 'button'; grade.dataset.proStudio = 'grade'; grade.textContent = T('grade.action', 'Grade');
    grade.onclick = () => gradeOpen(r.path);
    chip.appendChild(grade);
  }
}

// EDITOR-12: THE CHIP BELONGS TO A FILM. Opening another film shows that
// film's last render (this session), or none — never the previous film's.
function sbeRenderChipFor(id) {
  const chip = sbeEl('sbeRenderChip');
  if (!chip) return;
  const last = (SBE.lastRenders || {})[id];
  if (last) { sbePaintRenderChip(id, last.focus, last.r); return; }
  chip.innerHTML = '';
  chip.hidden = true;
  if (chip.dataset) chip.dataset.board = '';
}

// ---------------------------------------------------------------------------
// EXPORT FOR AN NLE — the film as a project the next room can open
// ---------------------------------------------------------------------------
async function sbeExportNle() {
  try { _uiEvent('feature_used', {feature: 'editor_export'}); } catch (_) {}
  if (!SBE.open || !SBE.id) return;
  // Same rule as the render: the project is written from the saved file.
  if (SBE.dirty && !(await sbeSave(true))) {
    phosToast(T('editor.the_timeline_could_not_be_2', 'The timeline could not be saved, and the project is written ') +
              T('editor.from_the_saved_file_fix', 'from the saved file — fix the save first.'),
              { kind: 'danger', duration: 8000 });
    return;
  }
  const btn = sbeEl('sbeNleBtn');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = T('editor.writing_the_project', 'Writing the project…');
  const fd = new URLSearchParams();
  fd.set('id', SBE.id);
  let r;
  try { r = await (await fetch('/storyboard/edit/export-nle', { method: 'POST', body: fd })).json(); }
  catch (e) { r = { ok: false, error: String(e) }; }
  btn.disabled = false;
  btn.textContent = prev;
  if (!r || !r.ok) {
    phosToast((r && r.error) || 'The project folder could not be written.',
              { kind: 'danger', duration: 8000 });
    return;
  }
  const folder = (r.dir || '').split('/').pop();
  // WHAT CAME OUT AND WHAT DID NOT, in the note rather than in a support
  // thread later: the audio is stems, and a slug is a gap the NLE draws black.
  sbeEl('sbeRenderNote').textContent =
    folder + ' · ' + r.clips + T('editor.clips_open_the_xml_in', ' clips · open the .xml in Premiere or Resolve, ') +
    T('editor.run_the_ae_jsx_from', 'run the _ae.jsx from After Effects. Sound comes out as STEMS — clip audio ') +
    T('editor.and_the_soundtrack_on_separate', 'and the soundtrack on separate tracks, not the ducked mix.') +
    ((r.missing || []).length ? ' ' + r.missing.length + ' file(s) were gone and left out.' : '');
  phosToast(T('editor.project_folder_ready', 'Project folder ready · ') + r.clips + ' clips, ' +
            (r.linked || 0) + ' hardlinked' +
            ((r.copied || 0) ? ', ' + r.copied + ' copied' : ''),
            { kind: 'success', duration: 8000 });
  // The folder, revealed. A path in a toast is a path somebody has to
  // retype; `open` on the server is the one honest "here it is".
  const rf = new URLSearchParams();
  rf.set('id', SBE.id);
  rf.set('what', 'project');
  try { await fetch('/storyboard/edit/reveal', { method: 'POST', body: rf }); }
  catch (e) {}
}

// ---------------------------------------------------------------------------
// TICK, KEYS, WIRING
// ---------------------------------------------------------------------------
// How long an unwritten change may sit before the editor stops calling it
// "unsaved changes" and starts calling it what it is. Three ticks: long enough
// that a slow save is not slandered, short enough that nobody gets twenty
// minutes into a cut that is not being stored.
const SBE_SAVE_GRACE_MS = 12000;

async function sbeTick() {
  if (!SBE.open || document.hidden) return;
  // THE WATCHDOG, AND IT RUNS BEFORE ANYTHING ELSE IN THE TICK. Every earlier
  // path out of this function was also a path past the one check that notices
  // work is not reaching the disk.
  //
  // Two jobs. First, nothing unsaved is ever left with no save on its way:
  // dirty, not saving, no timer pending is a dropped save, and re-queueing is
  // free. Second, if the oldest unwritten change is older than the grace, the
  // alarm goes up — whatever the reason, whoever swallowed it.
  // UNSAVED IS A LEGITIMATE STATE NOW — it means the user has not pressed
  // Save, which is his call. What is NOT legitimate is unsaved AND unbacked:
  // that is work living in one browser tab and nowhere else. So the watchdog
  // guards the BACKUP, not the save.
  sbePaintProtected();
  if (SBE.dirty && !SBE.conflict && SBE.id) {
    if (!SBE.backingUp && !SBE.saveTimer) sbeQueueSave();
    if (SBE.dirtyAt && Date.now() - SBE.dirtyAt > SBE_SAVE_GRACE_MS
        && SBE.backedUpAt < SBE.dirtyAt) {
      sbeSaveAlarm(T('editor.these_changes_have_not_been', 'these changes have not been backed up for ') +
                   Math.round((Date.now() - SBE.dirtyAt) / 1000) +
                   T('editor.seconds_press_save_to_store', ' seconds — press Save to store them'));
    }
  }
  // FILM-57: the undo stack rides the same clock. Cheap when nothing has
  // changed since the last write — see sbePersistUndo's own comment.
  sbePersistUndo();
  const job = SBE.prepare || {};
  if (job.state === 'running') {
    try {
      const r = await (await fetch('/storyboard/edit/status?id=' +
                                   encodeURIComponent(SBE.id))).json();
      const was = job.state;
      SBE.prepare = r.prepare || {};
      sbePaintChrome();
      if (was === 'running' && SBE.prepare.state !== 'running') {
        SBE.peaksFor = '';
        await sbeLoad(true);
      }
    } catch (e) {}
    return;
  }
  // A shot generated into a hole is rendering somewhere in the panel's one
  // queue. Poll for it — but never while the user has unsaved work in flight,
  // because a reload would be a reload over their arrangement.
  // Face Fixes ordered for this film — including retries and ones ordered
  // before a reload: any finished job in the queue history that names this
  // film is a reason to fetch the offers (only the offers). A job counts as
  // handled only after a fetch that worked.
  if (!SBE.fixBusy) {
    const hist = ((globalThis.LAST_STATUS || {}).history) || [];
    const landed = hist.filter(j => j && j.status === 'done' && !SBE.fixHandled[j.id]
      && ((j.params || {}).face_fix_targets || []).some(t => t && t[0] === SBE.id));
    if (landed.length) {
      SBE.fixBusy = true;
      const before = (SBE.relink || []).filter(x => x.face_fix).length;
      try {
        if (await sbeRefreshOffers()) {
          landed.forEach(j => { SBE.fixHandled[j.id] = 1; });
          const now = (SBE.relink || []).filter(x => x.face_fix && !sbeRetakeDismissed(x)).length;
          if (now > before) {
            phosToast(T('editor.upscale_face_fix_is_ready', 'Upscale & Face Fix is ready — swap it in from the line above the timeline.'),
                      { kind: 'success', duration: 6000 });
          }
        }
      } finally { SBE.fixBusy = false; }
    }
  }
  // FILM-35: POLL WHILE DIRTY TOO. Under the save model, unsaved is the
  // NORMAL state of a timeline someone is actively cutting — so gating this
  // on `!SBE.dirty` meant the "new take landed" notice almost never fired
  // for the person it exists for. The quiet re-read just below is already
  // safe here: it never adopts the arrangement while dirty (sbeAdoptMeta),
  // it only refreshes facts around it — proxies, `unplaced`, relink offers —
  // which is exactly what this poll needs and nothing this poll could break.
  if (SBE.awaitingClip && !SBE.drag && !SBE.saving) {
    const before = (SBE.unplaced || []).length;
    await sbeLoad(true);
    if ((SBE.unplaced || []).length > before) {
      SBE.awaitingClip = 0;
      phosToast(T('editor.the_new_shot_has_landed', 'The new shot has landed — place it on the timeline.'), { kind: 'success' });
    } else if (Date.now() - SBE.awaitingClip > 45 * 60 * 1000) {
      SBE.awaitingClip = 0;
    }
  }
}

document.addEventListener('keydown', (ev) => {
  if (!SBE.open || document.body.dataset.workflow !== 'editor') return;
  const t = ev.target;
  const inField = t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '');
  // FILM-36: A CHORD CANNOT BE A CHARACTER. ⌘S/⌘Z/⌘⇧Z/⌘E never insert
  // text into any field — the OS reserves them — so the field guard below
  // does not need to hide the app's OWN meaning for them, and hiding it was
  // the bug: dragging the Brightness or Zoom slider leaves focus on a range
  // input, and the next ⌘S either did nothing or (unblocked by
  // preventDefault) opened the browser's own "Save Page As". These four are
  // the ones the model doc and the render key already document, so they are
  // the ones let through — not every chord, which would also steal a text
  // field's own ⌘A/⌘Z (select-all, undo-my-typing) out from under it.
  if (inField && (ev.metaKey || ev.ctrlKey) && !ev.altKey) {
    if (ev.key === 's' || ev.key === 'S') { ev.preventDefault(); sbeSaveNow(); return; }
    if (ev.key === 'z' || ev.key === 'Z') {
      ev.preventDefault();
      ev.shiftKey ? sbeRedo() : sbeUndo();
      return;
    }
    if ((ev.key === 'e' || ev.key === 'E') && !ev.shiftKey) {
      ev.preventDefault(); sbeRenderFilm(); return;
    }
  }
  // SPACE ON A RANGE OR CHECKBOX is the one plain (unmodified) key worth
  // the same exemption: neither control uses it to enter TEXT, so play/pause
  // is not competing with anything the field itself would have done with it
  // — unlike a text input, where Space has to keep typing a space.
  if (inField && ev.key === ' '
      && (t.type === 'range' || t.type === 'checkbox')) {
    ev.preventDefault(); sbeTogglePlay(); return;
  }
  if (inField) return;
  if (document.querySelector('.modal-bg.show')) return;
  const step = 1 / sbeFps();
  if (ev.key === ' ') { ev.preventDefault(); sbeTogglePlay(); return; }
  // ALT+ARROW NUDGES THE SHOT, plain arrow moves the playhead. Every NLE has
  // the first and this one had only the second: there was no gesture at all
  // for "a hair later" short of dragging at a zoom high enough to see a
  // frame. The bare arrows stay the playhead's — they are the more frequent
  // of the two and changing them would move the ground under everybody.
  if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
    ev.preventDefault();
    sbeNudge(ev.key === 'ArrowLeft' ? -1 : 1, ev.shiftKey);
    return;
  }
  // FILM-03: SLIP, one frame (⇧ for ten) at a time. ⌥←/→ moves the whole clip
  // (nudge, above); ⌥, and ⌥. change which seconds of the TAKE play in the
  // same slot — the gesture a butt-joined lip-sync cut actually needs, since
  // there is no neighbour to nudge into. `.code` alongside `.key`: alt
  // remaps the character on some layouts, the same reason `` ` `` is read
  // both ways below.
  if (ev.altKey && (ev.key === ',' || ev.code === 'Comma' || ev.key === '.' || ev.code === 'Period')) {
    ev.preventDefault();
    sbeSlipNudge((ev.key === ',' || ev.code === 'Comma') ? -1 : 1, ev.shiftKey);
    return;
  }
  if (ev.key === 'ArrowLeft') { ev.preventDefault(); sbeStop(); sbeSeek(SBE.playhead - (ev.shiftKey ? step * 10 : step)); return; }
  if (ev.key === 'ArrowRight') { ev.preventDefault(); sbeStop(); sbeSeek(SBE.playhead + (ev.shiftKey ? step * 10 : step)); return; }
  // ↑ ↓ JUMP BETWEEN CUTS — where Premiere, Final Cut and Resolve all put
  // "previous / next edit point". The timeline's height handle keeps its own
  // ↑ ↓ while it has focus.
  if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !ev.metaKey && !ev.ctrlKey
      && !ev.altKey && !(t && t.id === 'sbeTlGrab')) {
    ev.preventDefault(); sbeJumpCut(ev.key === 'ArrowUp' ? -1 : 1); return;
  }
  // THE TWO ENDS OF THE FILM. Missing, and the only way to reach the tail was
  // to drag the playhead across the whole timeline.
  if (ev.key === 'Home') { ev.preventDefault(); sbeStop(); sbeSeek(0); return; }
  if (ev.key === 'End') {
    ev.preventDefault(); sbeStop(); sbeSeek(sbeFilmDuration(SBE.clips)); return;
  }
  // SELECT ALL, and it is a selection of CLIPS — there is nothing else on
  // this screen a ⌘A could plausibly mean, and the browser's own select-all
  // over a timeline is never what anybody wanted.
  if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'a' || ev.key === 'A')) {
    ev.preventDefault(); sbeSelectAll(); return;
  }
  // ZOOM ON THE KEYBOARD. The slider and alt+wheel were the only ways in, and
  // neither is reachable without letting go of what you were doing.
  if (!ev.metaKey && !ev.ctrlKey
      && (ev.key === '+' || ev.key === '=' || ev.key === '-' || ev.key === '_')) {
    ev.preventDefault();
    sbeZoom((ev.key === '-' || ev.key === '_') ? -1 : 1);
    return;
  }
  // ⇧Z FITS THE SEQUENCE (Final Cut's ⇧Z, Premiere's \) — the slider's left
  // end, on a key.
  if (!ev.metaKey && !ev.ctrlKey && !ev.altKey
      && ((ev.shiftKey && (ev.key === 'Z' || ev.key === 'z')) || ev.key === '\\')) {
    ev.preventDefault(); sbeZoomFit(); return;
  }
  // N IS SNAPPING in all three NLEs. It flips the transport's own "Snap to
  // beat" box, so the key and the checkbox are one state.
  if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.key === 'n' || ev.key === 'N')) {
    ev.preventDefault(); sbeToggleSnap(); return;
  }
  // THE SOUND PAIR, on the two keys the clip bar's tooltips name. Shift so
  // they cannot be hit while reaching for L or R, and because the bare
  // letters are worth keeping free for the J/K/L transport this timeline does
  // not have yet.
  // ⇧A — SOUND MODE, on a key, because it is the one thing on this screen you
  // reach for with both hands already on the timeline.
  if (ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey
      && (ev.key === 'A' || ev.key === 'a')) {
    ev.preventDefault(); sbeSoundModeToggle(); return;
  }
  // ⌘I — the Inspector. F — the Program monitor full screen. ` — the app's
  // own panels out of the way. All three are toggles and none moves anything
  // else on the screen.
  if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey
      && (ev.key === 'i' || ev.key === 'I')) {
    ev.preventDefault(); sbeInspectToggle(); return;
  }
  if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.key === 'f' || ev.key === 'F')) {
    ev.preventDefault(); sbeFullscreen(); return;
  }
  if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey
      && (ev.key === '`' || ev.code === 'Backquote')) {
    ev.preventDefault(); sbePanelsToggle(); return;
  }
  if (ev.shiftKey && !ev.metaKey && !ev.ctrlKey && (ev.key === 'L' || ev.key === 'l')) {
    ev.preventDefault(); sbeToggleAudioLink(); return;
  }
  if (ev.shiftKey && !ev.metaKey && !ev.ctrlKey && (ev.key === 'R' || ev.key === 'r')) {
    ev.preventDefault(); sbeResyncSel(); return;
  }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && SBE.txSel) { ev.preventDefault(); sbeTxRemoveSel(); return; }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && SBE.ovSel && !SBE.sel) { ev.preventDefault(); sbeOvDeleteSel(); return; }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && ev.shiftKey) { ev.preventDefault(); sbeRippleSelected(); return; }
  if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); sbeLiftSelected(); return; }
  // ⌘S SAVES. It has been documented as the manual save since the save model
  // was written — docs/EDITOR_SAVE_MODEL.md §1, "`Save` (and ⌘S)" — and it
  // has never done it: the bare-S split below took the key first, with no
  // modifier guard, so the one chord every person on a Mac presses to make
  // their work safe SPLIT THE SHOT under the playhead instead. Found while
  // adding the clip bar, which is exactly the class of thing this pass is
  // for.
  if ((ev.metaKey || ev.ctrlKey) && (ev.key === 's' || ev.key === 'S')) {
    ev.preventDefault(); sbeSaveNow(); return;
  }
  // ⌘K is Premiere's Add Edit and ⌘B the Blade in Final Cut and Resolve —
  // the same verb as S, so a cutter's hand finds it whichever app it learned in.
  if (((ev.key === 's' || ev.key === 'S') && !ev.metaKey && !ev.ctrlKey)
      || ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && /^[kKbB]$/.test(ev.key))) {
    ev.preventDefault(); sbeSplitHere(); return;
  }
  if ((ev.key === 'd' || ev.key === 'D') && !ev.metaKey && !ev.ctrlKey && SBE.sel) { ev.preventDefault(); sbeDuplicateSel(); return; }
  if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'z' || ev.key === 'Z')) {
    ev.preventDefault();
    ev.shiftKey ? sbeRedo() : sbeUndo();
    return;
  }
  // FILM-58: M is MARKER, the letter every NLE this timeline aliases
  // itself to (Premiere, Final Cut, Resolve) already gives it — mute moved
  // to ⇧M, the same displacement `editor.ripple` already uses for its own
  // delete key.
  if (ev.key === 'm' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
    ev.preventDefault();
    sbeMarkerAtPlayhead();
    return;
  }
  if (ev.key === 'M' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
    ev.preventDefault();
    SBE.muted ? sbeUnmuteFromRefusal() : sbeSetMute(true);
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && (ev.key === 'c' || ev.key === 'C')) {
    ev.preventDefault(); sbeClipCopy(); return;
  }
  if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && (ev.key === 'v' || ev.key === 'V')) {
    ev.preventDefault(); sbeClipPaste(); return;
  }
  if (ev.key === 'Escape') {
    ev.preventDefault();
    // The panel first: Escape means "close the thing on top", and closing the
    // whole document out from under an open picker is a surprise. A menu is
    // the same argument one layer higher.
    if (sbePopAnyOpen()) { sbePopCloseAll(''); return; }
    const vers = document.getElementById('sbeVersions');
    if (vers && !vers.hidden) { sbeVersionsClose(); return; }
    // THE SELECTION IS A THING ON TOP TOO, and it is the one Escape means far
    // more often than "shut the film". Multi-select made this urgent: a
    // person who has just ⌘-clicked eight shots needs one key that means
    // "never mind", and the key that meant it also closed the document.
    if (SBE.sel || SBE.ovSel || SBE.txSel) { sbeSelectNone(); return; }
    // AND NOTHING ELSE. Escape used to fall through to closing the document and
    // shut the
    // film: a second Escape after clearing a selection threw the editor out of
    // its timeline, and so did the Escape that closed the Docs on top of it —
    // the Docs close on keydown first, this handler then found no dialog up
    // and closed the document behind it. No editor closes a project on
    // Escape; closing is a choice, made from the ⋯ menu's Close.
    return;
  }
  // RENDER HAS A KEY — ⌘E, Export in Final Cut. It was ⌘R, which is the
  // browser's reload: refreshing the page queued a render of the timeline
  // instead. A page never claims a reserved chord (SHORTCUT_RESERVED in
  // webapp/js/shortcuts.js).
  if ((ev.key === 'e' || ev.key === 'E') && (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey) {
    ev.preventDefault();
    sbeRenderFilm();
  }
});

// A menu closes when you click away from it. Capture phase, like the picker
// below, so the control underneath still gets its click.
document.addEventListener('click', sbePopGlobal, true);

// Click-away, the same shape the engine menu uses. Capture phase, so a click
// on a control underneath still lands after the panel is gone.
document.addEventListener('click', (ev) => {
  const vers = document.getElementById('sbeVersions');
  if (!vers || vers.hidden) return;
  if (ev.target.closest('#sbeVersions') || ev.target.closest('#sbeVersBtn')
      || ev.target.closest('#sbeKeepBtn')) return;
  sbeVersionsClose();
}, true);

(function sbeWire() {
  const track = document.getElementById('sbeTrack');
  if (!track) return;
  sbeSetMute(SBE.muted);   // the button must agree with the stored state on load
  track.addEventListener('pointerdown', sbeOnTrackDown);
  // Double-click a clip: the Inspector, the way Premiere opens a clip's
  // properties. Cuts (the transition mark) and titles are on their own paths.
  track.addEventListener('dblclick', (ev) => {
    if (!ev.target.closest || !ev.target.closest('.sbe-clip')) return;
    if (ev.target.closest('.sbe-grip, .sbe-tx')) return;
    sbeInspectSet(true);
  });
  // THE SECOND PLACE EVERY EDITOR'S HAND GOES. Until now a right-click on the
  // picture lane got the browser's own menu — Reload, Save image as — over a
  // film somebody was cutting.
  track.addEventListener('contextmenu', sbeCtxOpen);
  const ctx = document.getElementById('sbeCtxMenu');
  if (ctx) {
    // A MENU ITEM CLOSES THE MENU. The click-away guard deliberately spares
    // anything inside a `.sbe-pop`, which is right for the render menu's
    // pills and wrong for a list of verbs that each do their thing once.
    ctx.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) setTimeout(() => { ctx.hidden = true; }, 0);
    });
  }
  track.addEventListener('pointermove', sbeOnTrackMove);
  track.addEventListener('pointerup', sbeOnTrackUp);
  track.addEventListener('pointercancel', sbeOnTrackUp);
  // Pan and zoom over the whole scroller — ruler, waveform and track at once,
  // because they are one view of one film and panning one of them alone would
  // be a bug. `passive: false` or preventDefault is a no-op and the column
  // scrolls out from under the gesture.
  const box = document.getElementById('sbeScroll');
  if (box) box.addEventListener('wheel', sbeOnTlWheel, { passive: false });
  // A RESIZE OBSERVER ON THE COLUMN, not just window.onresize. Measured: a
  // viewport change from 1900x1000 to 1440x900 left both monitors 437px tall
  // in a 501px column — 16:9 boxes squashed to 1.15:1 by `max-width` because
  // the window event never reached sbePaint. The column is the box the budget
  // is actually about, and it changes for reasons the window never hears:
  // the bottom pane opening, a scrollbar arriving, the pool being folded.
  // Coalesced on a TIMER, not on requestAnimationFrame. rAF does not run in
  // a tab the compositor has decided is not visible — measured in a headless
  // preview pane, where the callback simply never fired and the monitors kept
  // the previous window's height — and a resize is exactly the moment a
  // background tab is about to become the foreground one. sbePaint cannot
  // change this box's size, so this cannot feed itself.
  const colBox = document.getElementById('edStage');
  if (colBox && 'ResizeObserver' in window) {
    let pending = 0;
    new ResizeObserver(() => {
      if (pending) return;
      pending = setTimeout(() => { pending = 0; if (SBE.open) sbePaint(); }, 0);
    }).observe(colBox);
  }
  // THE MUSIC LANE. Listeners on the LANE and not on the block: the block is
  // repainted (and its class list rewritten) on every frame of the drag, and a
  // pointer captured by an element the paint replaces is a drag that dies
  // halfway. The lane outlives the gesture.
  const lane = document.getElementById('sbeMusicLane');
  if (lane) {
    lane.addEventListener('pointerdown', (ev) => {
      if (!ev.target.closest('#sbeMusicClip')) return;
      sbeStop();
      sbeOnMusicDown(ev);
    });
    lane.addEventListener('pointermove', sbeOnMusicMove);
    lane.addEventListener('pointerup', sbeOnMusicUp);
    lane.addEventListener('pointercancel', sbeOnMusicUp);
    lane.addEventListener('dblclick', sbeOnMusicDbl);
    // The ghost belongs to the pointer, so it goes when the pointer does.
    lane.addEventListener('pointerleave', () => {
      if (SBE.kfGhost && SBE.kfGhost.id === '@music') {
        SBE.kfGhost = null;
        sbePaint();
      }
    });
  }
  // THE POINTER ON THE SOUND AREA OPENS IT, which is also how anybody finds
  // out that it opens: the lanes answer before they are used. On the
  // CONTAINERS, which outlive every repaint of the strips inside them.
  const alane = document.getElementById('sbeAudioLane');
  if (alane) {
    alane.addEventListener('pointerdown', (ev) => { sbeStop(); sbeOnAudioDown(ev); });
    alane.addEventListener('dblclick', sbeOnAudioDbl);
    alane.addEventListener('pointermove', sbeOnAudioMove);
    alane.addEventListener('pointerup', sbeOnAudioUp);
    alane.addEventListener('pointercancel', sbeOnAudioUp);
    // The two halves of "hover teaches": the ghost follows the pointer while
    // it is near a level, and it goes when the pointer does.
    alane.addEventListener('pointerleave', sbeAudioGhostClear);
    alane.addEventListener('contextmenu', sbeOnAudioMenu);
  }
  // THE AUDIO TRACKS. On the container, which outlives every repaint of the
  // lanes and strips inside it — the rule the music lane states above.
  const tlanes = document.getElementById('sbeTracks');
  if (tlanes) {
    tlanes.addEventListener('pointerdown', sbeOnTsDown);
    tlanes.addEventListener('pointermove', sbeOnTsMove);
    tlanes.addEventListener('pointerup', sbeOnTsUp);
    tlanes.addEventListener('pointercancel', sbeOnTsUp);
    tlanes.addEventListener('dblclick', sbeOnTsDbl);
    tlanes.addEventListener('contextmenu', sbeOnTsMenu);
    tlanes.addEventListener('pointerleave', () => {
      if (SBE.kfGhost && String(SBE.kfGhost.id).indexOf('@ts:') === 0) {
        SBE.kfGhost = null;
        sbePaintTracks();
      }
    });
  }
  const scrubbers = ['sbeRuler', 'sbeWave', 'sbeWaveNone'];
  for (const id of scrubbers) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('pointerdown', (ev) => {
      // FILM-58: a marker is a button on the ruler, not part of the scrub
      // surface — the same rule the sync flag and the fade handle already
      // follow on the track itself.
      const mk = ev.target.closest && ev.target.closest('.sbe-marker');
      if (mk && id === 'sbeRuler') { ev.preventDefault(); sbeSeek(sbeNum(mk.dataset.at)); return; }
      sbeStop();
      el.setPointerCapture && el.setPointerCapture(ev.pointerId);
      el.dataset.scrub = '1';
      sbeSeek(sbeTimeFromEvent(ev, el));
    });
    el.addEventListener('pointermove', (ev) => {
      if (el.dataset.scrub !== '1') return;
      SBE.playhead = Math.max(0, Math.min(sbeFilmDuration(SBE.clips),
                                          sbeTimeFromEvent(ev, el)));
      sbePaintHead();
    });
    const end = (ev) => {
      if (el.dataset.scrub !== '1') return;
      el.dataset.scrub = '';
      sbeSeek(sbeTimeFromEvent(ev, el));
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
  const ruler = document.getElementById('sbeRuler');
  if (ruler) {
    ruler.addEventListener('contextmenu', (ev) => {
      const mk = ev.target.closest && ev.target.closest('.sbe-marker');
      if (!mk) return;
      ev.preventDefault();
      sbeMarkerMutate(ms => sbeMarkerRemove(ms, mk.dataset.marker));
    });
    // Double-click CYCLES THE KIND — note -> beat -> lyric -> note — the
    // gesture that needs no new keybinding and no menu for the two extra
    // colours "beat and lyric cues" asks for.
    ruler.addEventListener('dblclick', (ev) => {
      const mk = ev.target.closest && ev.target.closest('.sbe-marker');
      if (!mk) return;
      ev.preventDefault();
      const next = { note: 'beat', beat: 'lyric', lyric: 'note' };
      const cur = mk.classList.contains('is-beat') ? 'beat'
                : mk.classList.contains('is-lyric') ? 'lyric' : 'note';
      sbeMarkerMutate(ms => sbeMarkerSetKind(ms, mk.dataset.marker, next[cur]));
    });
  }
  const pass = document.getElementById('sbeGenPass');
  if (pass) {
    pass.addEventListener('click', (ev) => {
      const b = ev.target.closest('.pill-btn');
      if (!b) return;
      pass.querySelectorAll('.pill-btn').forEach(x => x.classList.toggle('active', x === b));
    });
  }
})();

document.getElementById('sbStyle') && document.getElementById('sbStyle')
  .addEventListener('input', () => {});

let _videoModeBeforeImages = 't2v';

function workflowSwitch(name) {
  // 2026-05-17 — Characters is no longer its own top-level tab. The
  // chip strip is integrated into Manual (T2V). If we get a stale
  // 'characters' value from localStorage, snap to 'manual'.
  if (name === 'characters') name = 'manual';
  // Grade is part of Pro: without it the tab stays where it is, and a window says what Grade does.
  if (name === 'grade' && typeof gradeAllowed === 'function' && !gradeAllowed()) return;
  // Q4 tier uses the distilled A2V pipeline (no Q8 dev required).
  document.querySelectorAll('#workflowTabs button[data-workflow]')
    .forEach(b => {
      const on = b.dataset.workflow === name;
      b.classList.toggle('active', on);
      // SYS-25: keep aria-selected in step with the visible .active state.
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  const manual = document.getElementById('genForm');
  const studio = document.getElementById('studioSection');
  const train = document.getElementById('trainSection');
  const audioTab = document.getElementById('audioSectionTab');
  const sbTab = document.getElementById('sbSectionTab');
  const edTab = document.getElementById('edSectionTab');
  const osTab = document.getElementById('oneshotSectionTab');
  const characters = document.getElementById('charactersSection');  // dead HTML; hide defensively
  const remoteTab = document.getElementById('remoteSection');
  if (remoteTab) remoteTab.hidden = (name !== 'remote');
  const gradeTab = document.getElementById('gradeSection');
  if (gradeTab) gradeTab.hidden = (name !== 'grade');
  if (name !== 'grade' && typeof gradeTabLeave === 'function') { try { gradeTabLeave(); } catch (e) {} }
  const is2Tab = document.getElementById('imageStudio2');
  if (is2Tab) is2Tab.hidden = (name !== 'studio');
  if (name !== 'studio' && typeof imageStudio2Leave === 'function') { try { imageStudio2Leave(); } catch (e) {} }
  // Models is a page in the rail's foot (webapp/js/models.js), not a workflow tab.
  if (name !== 'models' && typeof modelsPageLeave === 'function' && !document.getElementById('modelsPage')?.hidden) { try { modelsPageLeave(); } catch (e) {} }
  if (name !== 'remote' && typeof remoteTabLeave === 'function') { try { remoteTabLeave(); } catch (e) {} }
  // Set body data attribute so CSS can switch the layout per workflow.
  document.body.setAttribute('data-workflow', name);
  // All non-Manual panes start hidden; the active branch re-shows its own.
  if (studio) studio.classList.remove('show');
  if (train) train.classList.remove('show');
  if (audioTab) audioTab.style.display = 'none';
  if (sbTab) sbTab.style.display = 'none';
  if (edTab) edTab.style.display = 'none';
  if (osTab) osTab.style.display = 'none';
  if (name !== 'oneshot' && typeof oneshotTabLeave === 'function') { try { oneshotTabLeave(); } catch (e) {} }
  if (characters) characters.classList.remove('show');
  // The board poller is the Storyboard tab's only timer and it stops on exit —
  // no new polling loop runs while the tab is closed.
  if (name !== 'storyboard') {
    if (typeof sbTeardown === 'function') sbTeardown();
    document.body.classList.remove('sb-full');
  }
  // LEAVING THE EDITOR IS NOT CLOSING THE DOCUMENT. The storyboard's own
  // teardown used to take the editor down with it, so glancing at the gallery
  // threw away the undo stack and the open timeline; you came back to the shot
  // list. Suspend stops the clock and the picture and keeps everything else —
  // the document closes when the user closes it, and only then.
  if (name !== 'editor' && typeof sbeSuspend === 'function') sbeSuspend();
  if (name === 'storyboard') {
    // Storyboard is a layer ABOVE the video modes, not one of them: it submits
    // a brief to a planner and its output is a plan, not a clip. Hence a
    // workflow tab rather than a 6th chip in #modeGroup.
    if (manual) manual.style.display = 'none';
    if (sbTab) sbTab.style.display = 'block';
    if (typeof sbInit === 'function') sbInit();
  } else if (name === 'studio') {
    // Image Studio 2.0 — Canvas-first 3-zone workspace (#imageStudio2).
    // Keep #studioSection synced in the background so engine status, licences,
    // downloads, and Pro doors share one source of truth.
    if (manual) manual.style.display = 'none';
    if (studio) studio.classList.add('show');
    if (currentMode !== 'image') _videoModeBeforeImages = currentMode;
    if (typeof setMode === 'function') setMode('image');
    if (typeof imageStudio2Enter === 'function') { try { imageStudio2Enter(); } catch (e) { console.warn('imageStudio2Enter failed', e); } }
  } else if (name === 'train') {
    // Train Character is its own workflow tier. Hide the manual render
    // form, show the train section, run its init.
    if (manual) manual.style.display = 'none';
    if (train) train.classList.add('show');
    if (typeof trainInit === 'function') trainInit();
  } else if (name === 'audio') {
    // Audio → Video — own workflow tab. Pure A2V (audio + prompt) and
    // Image + Audio (audio + still + prompt) both live here, behind a
    // single drop-zone + optional image picker. Routes to make_job
    // with mode='a2v'.
    if (manual) manual.style.display = 'none';
    if (audioTab) audioTab.style.display = 'block';
    if (typeof audioStudioInit === 'function') audioStudioInit();
  } else if (name === 'models') {
    // The Models page: storage, every model, the first run's short list.
    if (manual) manual.style.display = 'none';
    if (typeof modelsPageEnter === 'function') { try { modelsPageEnter(); } catch (e) { console.warn('modelsPageEnter failed', e); } }
  } else if (name === 'remote') {
    // Remote Control: a page, not a tool. Its own file (webapp/js/remote.js).
    if (manual) manual.style.display = 'none';
    if (typeof remoteTabEnter === 'function') { try { remoteTabEnter(); } catch (e) { console.warn('remoteTabEnter failed', e); } }
  } else if (name === 'grade') {
    // Grade: color for any finished clip. The screen comes from the Pro pack; its door is webapp/js/grade.js.
    if (manual) manual.style.display = 'none';
    if (typeof gradeTabEnter === 'function') { try { gradeTabEnter(); } catch (e) { console.warn('gradeTabEnter failed', e); } }
  } else if (name === 'oneshot') {
    // One Shot: its own composer and its own API (webapp/js/oneshot.js,
    // POST /oneshot). A shot that never cuts is a different thing to make
    // than a clip, so it is a tab beside Video, not a chip inside it.
    if (manual) manual.style.display = 'none';
    if (osTab) osTab.style.display = 'grid';
    if (typeof oneshotTabEnter === 'function') { try { oneshotTabEnter(); } catch (e) { console.warn('oneshotTabEnter failed', e); } }
  } else if (name === 'editor') {
    // The Editor. Engine-agnostic and board-agnostic: it opens the document
    // it had open last, and an empty timeline is a legitimate place to stand.
    if (manual) manual.style.display = 'none';
    if (edTab) edTab.style.display = 'flex';
    if (typeof edInit === 'function') edInit();
  } else {
    // Restore Video's mode before repainting its picker, including when
    // returning from Images through another workflow tab.
    if (currentMode === 'image' && typeof setMode === 'function') {
      setMode(_videoModeBeforeImages);
    }
    // Re-voice keeps its own form in place of the video form.
    if (manual) manual.style.display = currentMode === 'revoice' ? 'none' : '';
  }
  // The Ideogram edit canvas belongs to the Images workflow only — re-sync
  // so leaving suspends it (player/outputs restored) and returning to
  // Images with Ideogram active brings it back with its boxes intact.
  if (typeof ideoSyncStage === 'function') ideoSyncStage();
  // The Model picker re-draws for the surface just entered: each ENGINES row
  // names the `surfaces` it belongs to (video, image, music), so Video lists
  // the video models, Images the image models, Compose YuE2; a tab with no
  // model choice (Train Character, Storyboard) folds it away.
  if (typeof renderEngineSwitch === 'function') {
    try { renderEngineSwitch(); } catch (e) {}
  }
  try { localStorage.setItem('phos_workflow', name); } catch(e) {}
}

document.querySelectorAll('#workflowTabs button[data-workflow]').forEach(b => {
  b.addEventListener('click', () => workflowSwitch(b.dataset.workflow));
});


// Initial workflow tab restore from localStorage.
try {
  const saved = localStorage.getItem('phos_workflow');
  // 2026-05-17 — Characters tab removed; 'characters' now snaps to
  // 'manual' (workflowSwitch handles the alias). 'studio' is new.
  // 2026-05-18 — 'audio' is the Audio → Video workflow tab.
  // 2026-08-11 — 'storyboard' is the plan-a-film workflow tab. It MUST be in
  // this list or the tab simply never restores across a reload.
  // 2026-08-17 — 'editor' is the timeline's own tab. Same rule, same list.
  if (saved === 'studio' || saved === 'train' || saved === 'characters' ||
      saved === 'audio' || saved === 'storyboard' || saved === 'editor' ||
      (saved === 'grade' && (proDoorHere('grade') || proDoorMember()))) {
    workflowSwitch(saved);
  }
  // Clear any stale agent-fullscreen flag from the removed chat surface.
  try { localStorage.removeItem('phos_agent_fullscreen'); } catch(e) {}
} catch(e) {}


// ---- published to the page --------------------------------------------------
// Inline handlers in the markup, the other files, and the repo's browser
// harnesses (scripts/measure_editor_layout.py) resolve these through the
// global scope; everything NOT listed here is private to this module.
Object.assign(globalThis, {
  sbeStripY, sbeStripGain, sbeEl, sbeNum,
  sbeRound, sbeFps, sbeLen, sbeGridGap,
  sbeAdoptGaps, sbeLayout, sbeFilmDuration, sbeMusicWindow,
  sbeMusicEdit, sbeMusicSnaps, sbeSnapToList, sbeClipAudio,
  sbeAudioField, sbeSetAudioLink, sbeAudioEdit, sbeAudioDrift,
  sbeAudioInSync, sbeClipMuted, sbeSetClipMute, sbeAudioIsThePicture,
  sbeDriftLabel, sbeSyncMark, sbeSyncCarry, sbeResyncAudio,
  sbeClipLen, sbeFx, sbeFadeOpacityAt, sbeSetFade,
  sbeWaveSlice, sbeWaveWant, sbeAfx, sbeLerpGain,
  sbeGainPoints, sbeGainAt, sbeAudioMix, sbeBedLen,
  sbeAudibleStrips, sbeDuckGainAt, sbeBedDuckPoints, sbeBedDuckSuppressed,
  sbeBedGainPoints, sbeBedGainAt, sbeMixWrite, sbeBedAfxWrite,
  sbeSetBedFade, sbeBedPointsWrite, sbeBedAddKeyframe, sbeBedMoveKeyframe,
  sbeBedDeleteKeyframe, sbeAfxWrite, sbeAddKeyframe, sbeMoveKeyframe,
  sbeDeleteKeyframe, sbeDeleteStrip, sbeSetAudioFade, sbeOvKind, sbeOvLayerOf, sbeClipShortName,
  sbeOvAt, sbeOvById, sbeOvFits, sbeOvMove,
  sbeOvTrim, sbeOvAdd, sbeOvDelete, sbeStripOwned,
  // Editor v2: speed on the clip, titles on the overlay lane, transitions on
  // the cut.
  sbeSpeed, sbeSetSpeed, sbeSpeedCommit,
  sbeOvText, sbeHexColour, sbeRgba, sbeOvTextCommit, sbeOvTextPreview, edAddTitle,
  sbeSectionBands, sbeShotForClip, sbeRetakeSel, sbeRetakeDismissed,
  sbeDeliverGet, sbeDeliverPick, sbeDeliverPaint, sbeDeliverToggleLoudnorm, sbeDuplicate, sbeDuplicateSel,
  sbeFraming, sbeFramingIsNeutral, sbeSetFraming, sbeApplyPreviewFraming, sbeFramingPreview,
  sbeFramingCommit, sbeFramingReset,
  sbeRetakeKeep, sbeRetakeUse, sbeFaceFixSel, sbeFaceFixSwap,
  sbeOvTextPlace, sbeBlurControl,
  sbeTxById, sbeTxAfter, sbeTxDuration, sbeTxSpare, sbeTxResolve, sbeTxEdges,
  sbeTxSet, sbeTxDelete, sbeTxPrune, sbeTxRepoint, sbeTxMutate, sbeTxCommit,
  sbeTxRemoveSel,
  sbePictureCarriesSound, sbeStripsAt, sbeClipAt, sbeHoles,
  sbeBeatGrid, sbeGridIsAGuess, sbeSnapTime, sbeById,
  sbeMoveTo, sbeTrim, sbeRippleDelete, sbeLiftDelete, sbeSplitAt,
  sbeNewId, sbePlaceUnplaced, sbeKind, sbeBright,
  sbeBrightnessCss, sbeSetBrightness, sbeDropIndex, sbeInsertAt,
  sbeReorderTo, sbeCleanClip, sbeSaveBody, sbeErrorsByClip,
  sbeDecodePeaks, sbeFmtTime, sbeZoomFitPps, sbeZoomFromSlider,
  sbeZoomToSlider, sbeZoomAnchor, sbeZoomScroll, sbeFollowScroll,
  sbeMonitorFit, sbeTlClamp, sbeLaneHeights, sbeTlPrefRead,
  sbeTlPrefWrite, edDoc, edRemember, edInit,
  edShowPicker, edOpenBoard, sbeOpen, sbeSuspend,
  sbeCloseDoc, sbeClose, sbeGoToBoard, sbeTeardown,
  sbeLoad, sbeAdopt, sbeFetchPeaks, sbeMusicEditPath,
  sbePaintProtected, sbeSetState, sbeSnapshot, sbeRestore,
  sbeOvMutate, sbeOvAddAt, sbeOvSetPath, sbeMutate,
  sbeUndo, sbeRedo, sbeQueueSave, sbeBackup, sbeBeaconBackup,
  sbeSave, sbeSaveAlarm, sbeSaveAlarmClear, sbeSaveInner,
  sbeRenderErrors, sbeErrsToggle, sbeTakeTheirs, sbeForceSave,
  sbeSaveNow, sbeAgo, sbeVersionLine, sbeVersionsEl,
  sbeVersionsClose, sbeVersionsOpen, sbeVersionsLoad, sbeVersionsPaint,
  sbeDraftOp, sbeNameEnter, sbeNameMode, sbeDraftNew,
  sbeDraftRename, sbeKeepVersion, sbeDraftDelete, sbePaintDraft,
  sbePaintNotices, sbeNoticeOpen, sbeNoticeClick, sbeNoticeLater,
  sbePaintRecovery, sbeRecover, sbeDiscardBackup, sbeRestoreVersion,
  sbeSpan, sbePaint, sbeFitMonitors, sbeApplyTl,
  sbeStripH, sbeTlGrabDown, sbeTlGrabMove, sbeTlGrabUp,
  sbeTlSet, sbeTlReset, sbeTlGrabKey, sbePaintWave,
  sbeOnMusicMove, sbeOnMusicUp, sbeBedGainSlide, sbeBedGainCommit,
  sbeSetBedDuck, sbePaintTrack, sbeFadeMarks, sbeSyncBadge,
  sbePaintAudioLane, edPoolOverlay, sbeKeyedKeepOriginal, sbeKeyedDismiss,
  sbePaintOverlays, sbeOvPaint, sbeOnOvDown, sbeOnOvMove,
  sbeOnOvUp, sbeLvlHitPath, sbeStripWave, sbeStripEditable,
  sbeStripAt, sbeAudioGhost, sbeLevelClick, sbeOnAudioMenu,
  sbeAddPointAtPlayhead, sbeClearPoints, sbeKeysLegend, sbeAudioFadeMarks,
  sbeOnAudioDbl, sbeAudioFadeCommit, sbeOnAudioDown, sbeOnAudioMove,
  sbeToggleAudioLink, sbeDeleteStripSel, sbeToggleClipMute, sbeResyncSel,
  sbePaintHead, sbePopToggle, sbePopCloseAll, sbePopGlobal,
  sbePopAnyOpen, sbePaintKeys, sbePaintInspector, sbeBrightPreview,
  sbeFadeCommit, sbeBrightCommit, sbeFadePaint, sbeApplyPreviewFilter,
  sbePaintChrome, sbeOnTrackDown, sbeOnTrackMove, sbeDragFingerprint,
  sbeOnTrackUp, sbeSeek, sbeClipUrl, sbeLoadInto,
  sbeShowFrameAt, sbeSrcUrl, edPoolPreview, sbeSrcPlay,
  sbeSrcStop, sbeSrcToggle, sbeSrcAdd, sbePaintSource,
  sbeMusicMode, sbeSetMusicMode, edPoolSrc, edPoolUpload,
  edPoolUploadRow, edPoolRefresh, edPoolLoadFilms, edPoolPickFilm, edPoolShowAll,
  edPoolLoadFilmShots, edPoolPaint, edPoolObserve, edPoolAdd,
  edPoolDragStart, edPoolDragMove, edPoolDragEnd, edAddSlug,
  sbePaintRelink, sbeRelink, sbeClipOffline, sbePaintOffline, edPoolFocus, sbeTogglePlay,
  sbeSetMute, sbeUnmuteFromRefusal, sbePlay, sbeStop,
  sbeFrame, sbeMusicPlay, sbeMusicSync, sbeStripSync,
  sbeStripStop, sbeZoomMin, sbeZoomTo, sbeZoom,
  sbeZoomSlide, sbeZoomFit, sbeJumpCut, sbeToggleSnap, sbeKeyHint,
  sbeOnTlWheel, sbePrepare, sbePrepareCancel,
  sbeAuto, sbeGenClose, sbeGenSubmit, sbeRenderFilm, sbeRenderCancel, sbeMusicRemove,
  sbeExportNle, sbeTick, workflowSwitch,
  // inline-handler targets: generated markup resolves these through the
  // global scope (the v4.9.0 regression, PR #69)
  sbeLiftSelected, sbeOvDeleteSel, sbeOvFadeCommit, sbePlace,
  sbeRippleSelected, sbeToggleLock,
  // THE SELECTION AND THE CLIP BAR. `sbeSplitHere` and the nine verbs beside
  // it are reached from onclick attributes in index.html now as well as from
  // generated markup, and `sbeCtxOpen` writes a menu whose items call back
  // into the same names — so every one of them has to be on the global scope
  // or the button is a silent no-op at event time. That is exactly the
  // module-split hazard scripts/lint_webapp.mjs exists to catch.
  sbeSelNormalise, sbeSelIds, sbeSelCount, sbeSelMap, sbeSelHas, sbeSelClips,
  sbeSelectOne, sbeSelectToggle, sbeSelectRange, sbeSelectAll, sbeSelectNone,
  sbeMutateEach, sbeGroupLimits, sbeMoveGroup, sbeCloseGapAt, sbeNudge,
  sbeCloseAllGaps, sbeNoticeHoles,
  sbeCbarModel, sbePaintCbar, sbeCbarFit, sbeCbarStamp,
  sbeSplitWhy, sbeCbarPlayhead,
  sbeCtxOpen, sbeReorderSel, sbeSplitHere, sbeGenOpen,
  // The header's film switcher (index.html onclicks + generated rows).
  sbeFilmsToggle, sbeFilmsPick, sbeFilmsAll, sbeFilmsNew, sbeRename, edPoolAddAll,
  // THE AUDIO TRACKS — the model (for the harnesses) and every name the
  // generated heads, strips, inspector and pool rows call back into.
  sbeTrackLabel, sbeUnitGain, sbeTrackGain, sbeTsGain, sbeTsWindow, sbeTsGainPoints,
  sbeTsGainAt, sbeTsCopy, sbeTsTrackById, sbeTsFind, sbeTsSort, sbeTsFits, sbeTsNearest,
  sbeTsNextFree, sbeTsNewTrack, sbeTsRemoveTrack, sbeTsSetTrack, sbeTsPlace, sbeTsMove,
  sbeTsMoveGroup, sbeTsTrim, sbeTsSplit, sbeTsCopyTitle, sbeTsDuplicate, sbeTsDelete,
  sbeTsSetStrip, sbeTsSetFade, sbeTsPointsWrite, sbeTsAddKeyframe, sbeTsMoveKeyframe,
  sbeTsDeleteKeyframe, sbeTsAt, sbeTsSnaps, sbeTsFromClip, sbeTsFromBed, sbeTsClean,
  sbeTsSelIds, sbeTsSelectOne, sbeTsSelectToggle, sbeTsMutateEach, sbeTsMutate,
  sbeSoundLaneSel, sbeCbarDupRow, sbeTsSplitWhy, sbeCbarTsModel, sbeTsDeleteSel,
  sbeTsDuplicateSel, sbeTracksExtraH, sbePaintTracks, sbePaintTrackHeads, sbeTsCommit,
  sbeTrackAdd, sbeTrackRemove, sbeTrackMute, sbeTrackRename, sbeTrackGainSlide,
  sbeTrackGainCommit, sbeTsGainSlide, sbeTsGainCommit, sbeTsFadeCommit,
  sbePaintTsInspector, sbeTsStripAt, sbeTsLaneAt, sbeTsEnvGain, sbeTsLevelClick,
  sbeOnTsDown, sbeOnTsMove, sbeOnTsUp, sbeTsGhost, sbeOnTsDbl, sbeOnTsMenu,
  sbeTsAddSoundPath, edPoolSound, sbeAddSoundFile, edPoolOverTracks,
  sbeRtClampLevel, sbeRtGain, sbeRtBedSeconds, sbeRtFind, sbeRtLevelOf,
  sbeRtNewTrack, sbeRtPlace, sbeRtRemove, sbeRtSetLevel, sbeRtFit, sbeRtClips,
  sbeRtRequest, edRtLoad, edRtPaint, sbeRtFmtLevel, sbeRtVariantLabel, edRtOpen,
  edRtPick, edRtApply, edRtRemove, edRtLevelSlide, edRtLevelCommit, edRtAuto,
  sbeRtFollow, sbeRtGrow,
  // THE TWO CLIP-SOUND LANES — the model (for the harnesses) and the verbs the
  // head button and the right-click menu call.
  sbeSoundLane, sbeLaneName, sbeSetSoundLane, sbeAlternateLanes, sbeLaneAfter, sbeLaneFit,
  sbeExtraLanesH, sbeAudioLaneAtY, sbeAlternateSel, sbeSoundLaneSet,
  sbeLaneBase, sbeLaneCap, sbeTlFloor, sbeTlRoof, sbeAudioSmall,
  sbeAudioOpenFrom, sbeModeRead, sbeSoundMode, sbeSoundModeSet, sbeSoundModeToggle,
  sbeInspectRead, sbeInspectSet, sbeInspectToggle, sbeSrcMonToggle, sbeSrcClose,
  sbeFullscreen, sbePanelsRead, sbePanelsApply, sbePanelsToggle, sbePaintPanels,
  sbeProgInfo, sbePlayGlyph, sbeTlPrefKey,
  // FILM package (2026-09-29 mega review): slip/roll, takes and replace,
  // the frame timecode toggle, colour and the retake summary.
  sbeFmtTC, sbeTimeMode, sbeToggleTimeMode, sbeSlip, sbeSlipNudge, sbeRollEdit,
  sbeReplaceClip, sbeSwapIn, sbeAltForClip, sbeReplaceSelWithAlt, sbeRetakeSummary,
  sbeMusicMaster, sbeSongPlayhead, sbeSongSyncOffset, sbeSongSyncBadge, sbeSnapToSong,
  sbeAutoAlign,
  // FILM-14: the grade — model, preview, commit, copy-to-selection.
  sbeGrade, sbeGradeIsNeutral, sbeSetGrade, sbeCopyGrade, sbeGradeRows,
  sbeGradePreview, sbeGradeCommit, sbeGradeResetSel, sbeCopyGradeSel, sbeGradeOpen, sbeGradeReturn,
  sbeGradeCss, sbeApplyPreviewGrade, sbeSetFilmLook,
  sbeMatchColourOpen, sbeMatchClose, sbeMatchStrengthPreview, sbeMatchApply,
  // FILM-58: markers, copy/paste, sequence aspect.
  sbeMarkerAdd, sbeMarkerRemove, sbeMarkerSetLabel, sbeMarkerSetKind,
  sbeMarkerMutate, sbeMarkerAtPlayhead, sbeMarkerBands,
  sbeClipCopy, sbeClipPaste, sbeClipboardCopy, sbeClipboardPasteAttrs, sbeClipboardPasteClips,
  sbeSetSeqAspect, sbeSeqAspect,
});

// Captions use their own lane. The document owns edits; the dialog owns clip-only sessions.
let SBE_CAP = { document: null, cut: false, busy: false, board: '', editKey: '' };
function sbeCaptionEdit() {
  const body = sbeSaveBody({ id: SBE.id, edit: SBE.edit, clips: SBE.clips, overlays: SBE.overlays,
    tracks: SBE.tracks, transitions: SBE.transitions, markers: SBE.markers });
  delete body.edit.captions;
  return body.edit;
}
function sbeCaptionEditKey() {
  const edit = sbeCaptionEdit(), fields = {};
  for (const key of ['clips', 'audio', 'audio_tracks', 'overlays', 'transitions', 'settings']) fields[key] = edit[key] || null;
  return JSON.stringify(fields);
}
function sbeCaptionsCurrent() {
  const doc = SBE.edit && SBE.edit.captions;
  return doc && (!doc.client_edit_key || doc.client_edit_key === sbeCaptionEditKey()) ? doc : null;
}
async function sbeCaptionsOpen(path) {
  if (SBE_CAP.busy) { sbeEl('sbeCaptionsDialog').showModal(); return; }
  const selClip = (SBE.clips || []).find(c => c && c.id === SBE.sel) || (SBE.clips || []).find(c => c && c.path) || {};
  const clip = typeof path === 'string' ? path : selClip.path;
  const isPro = typeof proIsOn === 'function' && proIsOn();
  const cut = typeof path !== 'string' && SBE.open && (isPro || !clip);
  SBE_CAP = { document: cut ? (SBE.edit || {}).captions || null : null, cut, clip: clip || '', busy: false,
    board: SBE.id, editKey: sbeCaptionEditKey() };
  sbeEl('sbeCaptionTarget').value = cut ? 'cut' : 'clip';
  sbeEl('sbeCaptionTarget').querySelector('[value="cut"]').disabled = !SBE.open || !SBE.clips.length;
  sbeEl('sbeCaptionTarget').querySelector('[value="clip"]').disabled = !clip;
  sbeEl('sbeCaptionMode').value = cut ? 'smart' : 'plain';
  sbeEl('sbeCaptionFiles').replaceChildren();
  sbeEl('sbeCaptionNote').textContent = T('captions.first_use', 'First use installs captions and downloads about 1.5 GB. Everything runs on your Mac.');
  sbeEl('sbeCaptionsDialog').showModal();
  sbeCaptionForm();
  try {
    const status = await (await fetch('/captions/status')).json();
    sbeEl('sbeCaptionMode').value = (SBE_CAP.cut || (isPro && status.smart)) ? 'smart' : 'plain';
  } catch (e) { sbeEl('sbeCaptionNote').textContent = String(e); }
}
function sbeCaptionTargetChange(value) {
  SBE_CAP.cut = value === 'cut';
  SBE_CAP.document = SBE_CAP.cut ? (SBE.edit || {}).captions || null : null;
  if (SBE_CAP.cut) sbeEl('sbeCaptionMode').value = 'smart';
  sbeCaptionForm();
}
function sbeCaptionCommit(doc) {
  if (SBE_CAP.cut && SBE.id === SBE_CAP.board) {
    SBE.undo.push(sbeSnapshot());
    if (SBE.undo.length > SBE_UNDO_MAX) SBE.undo.shift();
    SBE.redo.length = 0;
    SBE.edit.captions = doc ? JSON.parse(JSON.stringify(doc)) : null;
    SBE.dirty = true;
    sbeSetState(T('editor.unsaved_changes', 'unsaved changes'), 'dirty');
    sbeQueueSave();
    sbePaint();
  }
  SBE_CAP.document = doc;
}
async function sbeCaptionPoll(job) {
  for (;;) {
    const r = await (await fetch('/captions/status?job=' + encodeURIComponent(job))).json();
    sbeEl('sbeCaptionNote').textContent = r.message || r.error || '';
    if (!r.ok || r.state === 'failed') throw new Error(r.message || r.error);
    if (r.state === 'done') return r;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
async function sbeCaptionMake() {
  if (SBE_CAP.busy) return;
  SBE_CAP.busy = true; sbeCaptionBusy();
  try {
    SBE_CAP.cut = sbeEl('sbeCaptionTarget').value === 'cut';
    SBE_CAP.board = SBE.id;
    SBE_CAP.editKey = sbeCaptionEditKey();
    const edit = sbeCaptionEdit();
    const body = { mode: sbeEl('sbeCaptionMode').value, cut: SBE_CAP.cut, id: SBE.id, edit, clip: SBE_CAP.clip };
    const smartOpt = sbeEl('sbeCaptionMode') && sbeEl('sbeCaptionMode').querySelector && sbeEl('sbeCaptionMode').querySelector('[value="smart"]');
    const smartLabel = ((smartOpt && smartOpt.textContent) || '').replace(/\s*\(Pro\)\s*$/i, '').trim();
    const resp = await fetch('/captions/make', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const r = await resp.json();
    if (resp.status === 402) {
      if (typeof proIsOn === 'function' && proIsOn()) {
        if (typeof proAddonGetReady === 'function') {
          proAddonGetReady(smartLabel, sbeEl('sbeCaptionMake'), null, 'smart-captions');
          return;
        }
      } else if (typeof openProModal === 'function') {
        const dlg = sbeEl('sbeCaptionsDialog');
        if (dlg && dlg.open && typeof dlg.close === 'function') dlg.close();
        openProModal(sbeEl('sbeCaptionMake'), 'feature_gate', null, 'chip.smart-captions', smartLabel);
        return;
      }
    }
    if (!r.ok) throw new Error(r.error);
    const done = await sbeCaptionPoll(r.job);
    done.document.client_edit_key = SBE_CAP.editKey;
    sbeCaptionCommit(done.document);
    sbeCaptionForm();
  } catch (e) { sbeEl('sbeCaptionNote').textContent = String(e.message || e); }
  finally { SBE_CAP.busy = false; sbeCaptionBusy(); }
}
function sbeCaptionBusy() {
  for (const id of ['sbeCaptionMake', 'sbeCaptionExport', 'sbeCaptionSrt', 'sbeCaptionTarget', 'sbeCaptionMode', 'sbeCaptionStyle']) sbeEl(id).disabled = SBE_CAP.busy || (id === 'sbeCaptionStyle' && (!SBE_CAP.document || SBE_CAP.document.mode !== 'smart'));
}
function sbeCaptionForm() {
  const doc = SBE_CAP.document;
  const video = sbeEl('sbeCaptionVideo');
  const src = doc ? doc.clip : SBE_CAP.clip;
  if (src && video.dataset.path !== src) { video.src = doc ? '/captions/media?job=' + encodeURIComponent(doc.job) : '/file?path=' + encodeURIComponent(src); video.dataset.path = src; }
  sbeEl('sbeCaptionStyle').value = (doc || {}).style || 'plain';
  sbeEl('sbeCaptionStyle').disabled = !doc || doc.mode !== 'smart';
  const rows = sbeEl('sbeCaptionRows'); rows.replaceChildren();
  for (const [i, c] of ((doc || {}).cues || []).entries()) {
    const row = document.createElement('div'); row.className = 'sbe-caption-row';
    const seek = document.createElement('button'); seek.type = 'button'; seek.textContent = c.start.toFixed(2) + ' s';
    seek.onclick = () => { video.currentTime = c.start; sbeCaptionPreview(); }; row.append(seek);
    const input = document.createElement('textarea'); input.value = c.text; input.rows = 2;
    input.setAttribute('aria-label', T('captions.line', 'Caption line') + ' ' + (i + 1));
    input.disabled = doc.mode !== 'smart'; input.maxLength = 1000;
    input.onchange = () => { if (!input.value.trim()) { input.value = c.text; return; } const next = JSON.parse(JSON.stringify(SBE_CAP.document)); next.cues[i].text = input.value; sbeCaptionCommit(next); sbeCaptionPreview(); };
    row.append(input);
    if (!c.sure) {
      const confirm = document.createElement('button'); confirm.type = 'button'; confirm.textContent = T('captions.confirm', 'Confirm timing');
      confirm.onclick = () => { const next = JSON.parse(JSON.stringify(SBE_CAP.document)); next.cues[i].sure = true; sbeCaptionCommit(next); sbeCaptionForm(); }; row.append(confirm);
    }
    rows.append(row);
  }
  sbeCaptionPreview();
}
function sbeCaptionStyle(value) {
  if (!SBE_CAP.document || SBE_CAP.document.mode !== 'smart') return;
  sbeCaptionCommit(Object.assign({}, SBE_CAP.document, { style: value })); sbeCaptionPreview();
}
function sbeCaptionText(c) { return c ? (c.kind === 'song' ? '♪ ' + c.text + ' ♪' : c.text) + (c.translation ? '\n' + c.translation : '') : ''; }
function sbeCaptionPreview() {
  const doc = SBE_CAP.document, t = sbeEl('sbeCaptionVideo').currentTime;
  const c = doc && doc.cues.find(c => c.start <= t && t < c.end);
  const el = sbeEl('sbeCaptionPreview');
  el.textContent = sbeCaptionText(c);
  el.dataset.style = (doc || {}).style || 'plain';
  el.style.fontSize = (sbeEl('sbeCaptionVideo').clientHeight * ({plain: .047, cinema: .041, large: .060}[el.dataset.style])) + 'px';
  el.classList.toggle('is-song', !!c && c.kind === 'song');
  el.classList.toggle('is-unsure', !!c && !c.sure);
}
async function sbeCaptionExport(burn) {
  const doc = SBE_CAP.document;
  if (!doc || SBE_CAP.busy) return;
  SBE_CAP.busy = true; sbeCaptionBusy();
  try {
    const r = await (await fetch('/captions/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: doc.job, cues: doc.cues, style: doc.style, burn }) })).json();
    if (!r.ok) throw new Error(r.error);
    const done = await sbeCaptionPoll(r.job), files = sbeEl('sbeCaptionFiles'); files.replaceChildren();
    for (const [kind, url] of Object.entries(done.files)) {
      const a = document.createElement('a'); a.href = url; a.download = 'captions.' + kind; a.textContent = kind.toUpperCase(); files.append(a);
    }
  } catch (e) { sbeEl('sbeCaptionNote').textContent = String(e.message || e); }
  finally { SBE_CAP.busy = false; sbeCaptionBusy(); }
}
function sbePaintCaptions() {
  const lane = sbeEl('sbeCaptionLane'); if (!lane) return;
  lane.replaceChildren();
  const doc = sbeCaptionsCurrent();
  for (const [i, c] of ((doc || {}).cues || []).entries()) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sbe-caption-block' + (c.sure ? '' : ' is-unsure');
    b.style.left = sbePx(c.start) + 'px'; b.style.width = Math.max(3, sbePx(c.end - c.start)) + 'px';
    b.textContent = c.text; b.title = c.text;
    b.onclick = async () => { await sbeCaptionsOpen(); SBE_CAP.cut = true; sbeEl('sbeCaptionTarget').value = 'cut'; SBE_CAP.document = SBE.edit.captions; sbeCaptionForm(); sbeEl('sbeCaptionVideo').currentTime = c.start; sbeEl('sbeCaptionRows').children[i]?.scrollIntoView({ block: 'nearest' }); };
    lane.append(b);
  }
}
function sbeCaptionStage(t) {
  const doc = sbeCaptionsCurrent(), c = doc && doc.cues.find(c => c.sure && c.start <= t && t < c.end);
  const el = sbeEl('sbeCaptionStage'); if (!el) return;
  el.textContent = sbeCaptionText(c); el.dataset.style = (doc || {}).style || 'plain';
  el.style.fontSize = (sbeEl('sbeStage').clientHeight * ({plain: .047, cinema: .041, large: .060}[el.dataset.style])) + 'px';
  el.classList.toggle('is-song', !!c && c.kind === 'song');
}

Object.assign(globalThis, {sbeCaptionTargetChange, sbeCaptionsOpen, sbeCaptionMake, sbeCaptionExport, sbeCaptionPreview, sbeCaptionStyle});

function sbeCaptionRemove() {
  if (SBE_CAP.busy) return;
  sbeCaptionCommit(null);
  sbeCaptionForm();
}
Object.assign(globalThis, {sbeCaptionRemove});
