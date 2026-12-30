// THE KEYBOARD, IN ONE TABLE.
//
// Every shortcut Phosphene answers to is a row here: the keys, where it
// works, and what it does. Three consumers read it and nothing else:
//
//   * the Docs page "Keyboard shortcuts" (webapp/js/docs.js renders it);
//   * the Editor's Keys popover (sbeKeysLegend in editor.js);
//   * the tooltips — any element with data-shortcut="<id>" gets its keys
//     appended to its title, and code that builds a title at runtime calls
//     shortcutHint(id).
//
// Rows with `run` are HANDLED here, by the one listener at the bottom, so the
// row and the behaviour cannot disagree. Rows without `run` describe a
// handler that lives next to the thing it acts on (the Editor, the Outputs
// lightbox, the Storyboard grade keys, the Images canvas); `owner` names the
// file, and test_docs_and_shortcuts.py drives the Editor's real handler with
// every Editor row's keys and asserts it calls the function the row names.
//
// Conventions, so a person who cuts in Premiere / Final Cut / Resolve or
// works in Photoshop / After Effects already knows them: Space plays,
// ⌘Z / ⇧⌘Z undo and redo, ⌘S saves, S / ⌘K / ⌘B split at the playhead,
// ⌫ lifts and ⇧⌫ ripple-deletes, ↑ ↓ jump between cuts, N toggles snapping,
// ⇧Z fits the timeline, ⌘⏎ submits the prompt you are typing in, ⌘⌫ moves
// to the Trash like Finder, Esc closes what is on top, ⇧1–⇧7 switch pages the
// way Resolve's ⇧ + number does. Nothing here claims a combination the
// browser or macOS reserves (SHORTCUT_RESERVED) — ⌘R is reload, never render.

// Where a shortcut works. The order is the order the Docs page shows them.
const SHORTCUT_SCOPES = [
  { id: 'global', title: T('shortcuts.anywhere', 'Anywhere'),
    note: T('shortcuts.not_while_you_are_typing', 'Not while you are typing in a text box — except ⌘⏎ and Esc.') },
  { id: 'prompt', title: T('shortcuts.while_writing_a_prompt', 'While writing a prompt'),
    note: T('shortcuts.these_work_inside_the_text', 'These work inside the text box.') },
  { id: 'outputs', title: T('shortcuts.outputs_and_the_player', 'Outputs and the player'),
    note: T('shortcuts.on_the_video_one_shot', 'On the Video, One Shot, Images and Audio tabs, with an output selected.') },
  { id: 'editor', title: T('shortcuts.editor_keys', 'Editor — keys'),
    note: T('shortcuts.with_a_timeline_open_on', 'With a timeline open on the Editor tab. The Keys button above the tracks shows the same list.') },
  { id: 'editor-mouse', title: T('shortcuts.editor_mouse_and_modifiers', 'Editor — mouse and modifiers'),
    note: T('shortcuts.hold_the_modifier_while_you', 'Hold the modifier while you click or drag.') },
  { id: 'storyboard', title: T('shortcuts.storyboard', 'Storyboard'), note: T('shortcuts.click_a_shot_card_first', 'Click a shot card first to focus it.') },
  { id: 'image-studio', title: T('shortcuts.image_studio', 'Images Beta'),
    note: T('shortcuts.image_studio_note', 'On the Images tab. Press ? anytime for the interactive visual guide.') },
  { id: 'canvas', title: T('shortcuts.images_layout_canvas', 'Images — Layout canvas'),
    note: T('shortcuts.ideogram_4_in_layout_mode', 'Ideogram 4 in Layout mode, with a box selected.') },
];

const SHORTCUT_TABS = ['manual', 'oneshot', 'studio', 'storyboard', 'editor', 'audio', 'train'];

const SHORTCUTS = [
  // ---- anywhere -------------------------------------------------------------
  // `?` is what a US keyboard reports; ⇧/ is the same physical chord as some
  // layouts and synthesized events report it.
  { id: 'docs.open', scope: 'global', combos: ['?'], hidden: ['shift+slash'], owner: 'shortcuts.js',
    label: T('shortcuts.open_the_docs_on_this', 'Open the Docs on this page'),
    run: () => {
      if (typeof IS2 === 'object' && IS2.active && typeof is2ToggleShortcuts === 'function') {
        is2ToggleShortcuts(true, 'guide');
        return true;
      }
      if (typeof openDocs !== 'function') return false;
      openDocs('shortcuts');
    } },
  { id: 'tabs.switch', scope: 'global', owner: 'shortcuts.js',
    combos: ['shift+digit1', 'shift+digit2', 'shift+digit3', 'shift+digit4',
             'shift+digit5', 'shift+digit6', 'shift+digit7'],
    display: [['⇧', '1'], ['⇧', '7']], displayJoin: '–',
    label: T('shortcuts.switch_tab_1_video_2', 'Switch tab: 1 Video · 2 One Shot · 3 Images · 4 Storyboard · 5 Editor · 6 Audio · 7 Train Character'),
    run: (ev) => {
      const n = Number(String(ev.code || '').replace('Digit', ''));
      const tab = SHORTCUT_TABS[n - 1];
      if (!tab || typeof workflowSwitch !== 'function') return false;
      workflowSwitch(tab);
    } },
  { id: 'search.focus', scope: 'global', combos: ['mod+f'], owner: 'shortcuts.js',
    label: T('shortcuts.jump_to_the_search_box', 'Jump to the search box on screen — Outputs, the Editor’s media pool, the LoRA browser or the Docs. Where there is none, the browser’s own Find opens.'),
    run: () => shortcutFocusSearch() },
  { id: 'escape.close', scope: 'global', combos: ['escape'], owner: 'health.js, engines.js',
    label: T('shortcuts.close_what_is_on_top', 'Close what is on top — a dialog, a menu, the Docs, the expanded player') },

  // ---- typing a prompt --------------------------------------------------------
  { id: 'prompt.generate', scope: 'prompt', combos: ['mod+enter'], typing: true,
    owner: 'shortcuts.js (Video, Images, Lip-sync) · oneshot.js (One Shot)',
    label: T('shortcuts.generate_from_the_video_prompt', 'Generate — from the Video prompt, the Images prompt, the Lip-sync prompt or the One Shot prompt. Same as pressing the Generate button, so it queues a render.'),
    run: (ev) => shortcutGenerateFrom(ev.target) },
  { id: 'oneshot.beats', scope: 'prompt', combos: ['enter', 'backspace'], owner: 'oneshot.js',
    label: T('shortcuts.in_one_shot_beats_goes', 'In One Shot beats: ⏎ goes to the next beat · ⌫ in an empty beat goes back one') },

  // ---- outputs and the player -------------------------------------------------
  { id: 'player.toggle', scope: 'outputs', combos: ['space'], owner: 'shortcuts.js',
    label: T('shortcuts.play_pause_the_selected_output', 'Play / pause the selected output'),
    run: (ev) => shortcutTogglePlayer(ev) },
  { id: 'player.mute', scope: 'outputs', combos: ['m'], owner: 'shortcuts.js',
    label: T('shortcuts.mute_unmute_the_player_works', 'Mute / unmute the player (works in the expanded player too)'),
    run: (ev) => shortcutMuteViewer(ev) },
  { id: 'outputs.step', scope: 'outputs', combos: ['arrowleft', 'arrowright'], owner: 'queue.js',
    label: T('shortcuts.previous_next_output_wraps_at', 'Previous / next output — wraps at the ends, works in the expanded player too') },
  { id: 'outputs.expand', scope: 'outputs', combos: ['f'], owner: 'queue.js',
    label: T('shortcuts.expand_the_selected_output_to', 'Expand the selected output to full screen (Esc closes it)') },
  { id: 'outputs.playall', scope: 'outputs', combos: ['p'], owner: 'queue.js',
    label: T('shortcuts.in_the_expanded_player_play', 'In the expanded player: Play all — every clip once, each photo for a few seconds — or pause it') },
  { id: 'outputs.trash', scope: 'outputs', combos: ['mod+backspace'], owner: 'shortcuts.js',
    label: T('shortcuts.move_the_selected_output_to', 'Move the selected output to the Trash — asks first, like the trash button on the card'),
    run: () => shortcutTrashOutput() },
  { id: 'outputs.newtake', scope: 'outputs', combos: ['r'], owner: 'shortcuts.js',
    label: T('shortcuts.new_take_queue_another_render', 'New take — queue another render of the selected output, same recipe, a fresh seed'),
    run: () => shortcutNewTake() },

  // ---- the Editor: keys ---------------------------------------------------------
  // `calls` is the function the Editor's own keydown handler runs for these
  // keys; the test drives the real handler and holds it to this.
  { id: 'editor.play', scope: 'editor', combos: ['space'], owner: 'editor.js',
    calls: 'sbeTogglePlay', label: T('shortcuts.play_pause', 'Play / pause') },
  { id: 'editor.frame', scope: 'editor', combos: ['arrowleft', 'arrowright'], owner: 'editor.js',
    calls: 'sbeSeek', label: T('shortcuts.move_the_playhead_one_frame', 'Move the playhead one frame') },
  { id: 'editor.frame10', scope: 'editor', combos: ['shift+arrowleft', 'shift+arrowright'],
    owner: 'editor.js', calls: 'sbeSeek', label: T('shortcuts.move_the_playhead_ten_frames', 'Move the playhead ten frames') },
  { id: 'editor.cut', scope: 'editor', combos: ['arrowup', 'arrowdown'], owner: 'editor.js',
    calls: 'sbeJumpCut', label: T('shortcuts.jump_to_the_previous_next', 'Jump to the previous / next cut') },
  { id: 'editor.ends', scope: 'editor', combos: ['home', 'end'], owner: 'editor.js',
    calls: 'sbeSeek', label: T('shortcuts.go_to_the_start_the', 'Go to the start / the end of the sequence (fn ← / fn → on a laptop)') },
  { id: 'editor.nudge', scope: 'editor', combos: ['alt+arrowleft', 'alt+arrowright'],
    hidden: ['alt+shift+arrowleft', 'alt+shift+arrowright'], owner: 'editor.js',
    calls: 'sbeNudge', label: T('shortcuts.nudge_the_selected_clips_one', 'Nudge the selected clips one frame earlier / later · add ⇧ for ten') },
  { id: 'editor.slip', scope: 'editor', combos: ['alt+comma', 'alt+period'],
    hidden: ['alt+shift+comma', 'alt+shift+period'], owner: 'editor.js',
    calls: 'sbeSlipNudge',
    label: T('shortcuts.slip_the_selected_clip_one', 'Slip the selected clip one frame — changes what plays, not when (⌥⌘-drag the clip body for the same thing by eye) · add ⇧ for ten') },
  { id: 'editor.split', scope: 'editor', combos: ['s', 'mod+k', 'mod+b'], owner: 'editor.js',
    calls: 'sbeSplitHere', label: T('shortcuts.split_the_shot_under_the', 'Split the shot under the playhead — or, with sounds on an audio track selected, those sounds (S, or ⌘K as in Premiere, ⌘B as in Final Cut and Resolve)') },
  { id: 'editor.lift', scope: 'editor', combos: ['backspace'], hidden: ['delete'], owner: 'editor.js',
    calls: 'sbeLiftSelected', label: T('shortcuts.lift_take_the_selected_clips', 'Lift — take the selected clips or sounds out and leave the hole') },
  { id: 'editor.ripple', scope: 'editor', combos: ['shift+backspace'], hidden: ['shift+delete'],
    owner: 'editor.js', calls: 'sbeRippleSelected',
    label: T('shortcuts.ripple_delete_take_them_out', 'Ripple delete — take them out and close the gap (for sounds, on their own track)') },
  { id: 'editor.removeOverlay', scope: 'editor', combos: ['backspace'], hidden: ['delete'],
    owner: 'editor.js', calls: 'sbeOvDeleteSel', label: T('shortcuts.with_a_title_or_card', 'With a title or card selected: remove it') },
  { id: 'editor.removeTransition', scope: 'editor', combos: ['backspace'], hidden: ['delete'],
    owner: 'editor.js', calls: 'sbeTxRemoveSel', label: T('shortcuts.with_a_cut_selected_remove', 'With a cut selected: remove its transition') },
  { id: 'editor.duplicate', scope: 'editor', combos: ['d'], owner: 'editor.js',
    calls: 'sbeDuplicateSel', label: T('shortcuts.duplicate_the_selected_clips_or', 'Duplicate the selected clips or sounds — the music and a clip\'s sound are copied onto an audio track') },
  { id: 'editor.link', scope: 'editor', combos: ['shift+l'], owner: 'editor.js',
    calls: 'sbeToggleAudioLink', label: T('shortcuts.unlink_link_the_sound', 'Unlink / link the sound') },
  { id: 'editor.resync', scope: 'editor', combos: ['shift+r'], owner: 'editor.js',
    calls: 'sbeResyncSel', label: T('shortcuts.resync_slide_the_sound_back', 'Resync — slide the sound back under its own picture') },
  { id: 'editor.selectAll', scope: 'editor', combos: ['mod+a'], owner: 'editor.js',
    calls: 'sbeSelectAll', label: T('shortcuts.select_every_clip', 'Select every clip') },
  // Escape never closes the timeline: no editor closes a project on Escape,
  // and the Escape that closed the Docs used to shut the film behind them.
  // Closing is the ⋯ menu's Close.
  { id: 'editor.deselect', scope: 'editor', combos: ['escape'], owner: 'editor.js',
    calls: 'sbeSelectNone', label: T('shortcuts.close_an_open_menu_then', 'Close an open menu, then clear the selection (never closes the timeline)') },
  { id: 'editor.zoom', scope: 'editor', combos: ['plus', 'minus'], hidden: ['equals', 'underscore'],
    owner: 'editor.js', calls: 'sbeZoom', label: T('shortcuts.zoom_the_timeline_in_out', 'Zoom the timeline in / out') },
  { id: 'editor.fit', scope: 'editor', combos: ['shift+z'], hidden: ['backslash'], owner: 'editor.js',
    calls: 'sbeZoomFit', label: T('shortcuts.fit_the_whole_sequence_in', 'Fit the whole sequence in the window') },
  { id: 'editor.snap', scope: 'editor', combos: ['n'], owner: 'editor.js',
    calls: 'sbeToggleSnap', label: T('shortcuts.snap_to_beat_on_off', 'Snap to beat on / off') },
  // FILM-58: M is MARKER in every NLE this timeline aliases itself to
  // (Premiere, Final Cut, Resolve) — the preview mute that used to own it
  // moved to ⇧M, the same displacement pattern editor.ripple already uses
  // for its own delete key.
  { id: 'editor.marker', scope: 'editor', combos: ['m'], owner: 'editor.js',
    calls: 'sbeMarkerAtPlayhead',
    label: T('shortcuts.add_a_marker_at_the', 'Add a marker at the playhead (Premiere\'s, Final Cut\'s and Resolve\'s M)') },
  { id: 'editor.mute', scope: 'editor', combos: ['shift+m'], owner: 'editor.js',
    calls: ['sbeSetMute', 'sbeUnmuteFromRefusal'],
    label: T('shortcuts.mute_unmute_the_preview_the', 'Mute / unmute the preview — the film itself is not changed') },
  { id: 'editor.copy', scope: 'editor', combos: ['mod+c'], owner: 'editor.js',
    calls: 'sbeClipCopy', label: T('shortcuts.copy_the_selected_clip_s', 'Copy the selected clip(s)') },
  { id: 'editor.paste', scope: 'editor', combos: ['mod+v'], owner: 'editor.js',
    calls: 'sbeClipPaste',
    label: 'Paste — onto one selected clip, pastes its grade, frame, fades and speed; otherwise pastes new clips at the playhead' },
  // THE SPLIT. Sound mode is the one thing that changes it: the sound lanes
  // at full height and the picture small, or back. The ⌁ button on the tool
  // row and the ▾ on the A1 head are the same control.
  { id: 'editor.soundMode', scope: 'editor', combos: ['shift+a'], owner: 'editor.js',
    calls: 'sbeSoundModeToggle',
    label: T('shortcuts.sound_mode_on_off_the', 'Sound mode on / off — the sound lanes at full height and the picture small (the ⌁ Sound button and the ▾ on the A1 head do the same)') },
  { id: 'editor.inspector', scope: 'editor', combos: ['mod+i'], owner: 'editor.js',
    calls: 'sbeInspectToggle',
    label: T('shortcuts.inspector_open_close_speed_fades', 'Inspector open / close — speed, fades, brightness, zoom, transitions, titles (double-clicking a clip opens it too)') },
  { id: 'editor.fullscreen', scope: 'editor', combos: ['f'], owner: 'editor.js',
    calls: 'sbeFullscreen',
    label: T('shortcuts.program_monitor_full_screen_f', 'Program monitor full screen — F or Esc brings it back') },
  { id: 'editor.panels', scope: 'editor', combos: ['backquote'], display: [['`']], owner: 'editor.js',
    calls: 'sbePanelsToggle',
    label: T('shortcuts.hide_show_the_media_pool', 'Hide / show the media pool and the queue, so the cut has the window (Photoshop\'s Tab)') },
  { id: 'editor.undo', scope: 'editor', combos: ['mod+z'], owner: 'editor.js',
    calls: 'sbeUndo', label: T('shortcuts.undo', 'Undo') },
  { id: 'editor.redo', scope: 'editor', combos: ['shift+mod+z'], owner: 'editor.js',
    calls: 'sbeRedo', label: T('shortcuts.redo', 'Redo') },
  { id: 'editor.save', scope: 'editor', combos: ['mod+s'], owner: 'editor.js',
    calls: 'sbeSaveNow', label: T('shortcuts.save_the_draft', 'Save the draft') },
  { id: 'editor.render', scope: 'editor', combos: ['mod+e'], owner: 'editor.js',
    calls: 'sbeRenderFilm', label: T('shortcuts.render_the_timeline_into_one', 'Render the timeline into one file (⌘E, as Export in Final Cut)') },

  // ---- the Editor: mouse -----------------------------------------------------------
  { id: 'editor.click', scope: 'editor-mouse', display: [['Click']], owner: 'editor.js',
    label: T('shortcuts.select_a_clip_click_an', 'Select a clip · click an empty part of the track to select nothing') },
  { id: 'editor.shiftClick', scope: 'editor-mouse', display: [['⇧', T('shortcuts.click', 'Click')]], owner: 'editor.js',
    label: T('shortcuts.select_the_range_from_the', 'Select the range from the selected clip to this one') },
  { id: 'editor.cmdClick', scope: 'editor-mouse', display: [['⌘', T('shortcuts.click', 'Click')]], owner: 'editor.js',
    label: T('shortcuts.add_one_clip_to_the', 'Add one clip to the selection, or drop it') },
  { id: 'editor.drag', scope: 'editor-mouse', display: [['Drag']], owner: 'editor.js',
    label: T('shortcuts.move_a_clip_or_the', 'Move a clip — or the whole selection, sound included · drag a clip’s edge to trim · the music strip drags and trims the same way') },
  { id: 'editor.cmdDrag', scope: 'editor-mouse', display: [['⌘', T('shortcuts.drag', 'Drag')]], owner: 'editor.js',
    label: T('shortcuts.ripple_everything_after_the_clip', 'Ripple — everything after the clip slides too') },
  { id: 'editor.altDrag', scope: 'editor-mouse', display: [['⌥', T('shortcuts.drag', 'Drag')]], owner: 'editor.js',
    label: T('shortcuts.ignore_the_beat_grid_while', 'Ignore the beat grid while dragging') },
  { id: 'editor.altShiftDrag', scope: 'editor-mouse', display: [['⌥', '⇧', T('shortcuts.drag', 'Drag')]], owner: 'editor.js',
    label: T('shortcuts.reorder_instead_of_move', 'Reorder instead of move') },
  { id: 'editor.rightClick', scope: 'editor-mouse', display: [['Right-click']], owner: 'editor.js',
    label: T('shortcuts.the_clip_bar_s_buttons', 'The clip bar’s buttons at the pointer, plus Move earlier / Move later · on a hole: Close this hole or Generate a shot here') },
  { id: 'editor.levels', scope: 'editor-mouse', display: [['Click'], ['⇧', T('shortcuts.click', 'Click')]], displayJoin: ' / ',
    owner: 'editor.js',
    label: T('shortcuts.level_points_on_an_unlinked', 'Level points, on an unlinked sound: click the yellow line to add one · drag it to set the level · ⇧-click it, or right-click it to remove it') },
  { id: 'editor.wheel', scope: 'editor-mouse', display: [['⌥', T('shortcuts.scroll', 'Scroll')], ['⇧', T('shortcuts.scroll', 'Scroll')]], displayJoin: ' / ',
    owner: 'editor.js',
    label: T('shortcuts.over_the_track_scroll_or', 'Over the track: ⌥ + scroll (or a trackpad pinch) zooms · ⇧ + scroll pans') },
  { id: 'editor.tlEdge', scope: 'editor-mouse', display: [['Drag'], ['Double-click']], displayJoin: ' / ',
    owner: 'editor.js',
    label: T('shortcuts.the_timeline_s_top_edge', 'The timeline’s top edge: drag up for taller tracks · double-click to reset · ↑ ↓ when it is focused') },

  // ---- storyboard ------------------------------------------------------------------
  { id: 'storyboard.grade', scope: 'storyboard', combos: ['k', 'r', 'c'], owner: 'storyboard.js',
    label: T('shortcuts.grade_the_focused_shot_k', 'Grade the focused shot: K Keep · R Re-roll · C Cut — the same key again clears it') },
  { id: 'storyboard.collapse', scope: 'storyboard', combos: ['escape'], owner: 'storyboard.js',
    label: T('shortcuts.collapse_the_docked_player_back', 'Collapse the docked player back to the shot list') },

  // ---- image studio 2.0 ----------------------------------------------------------
  { id: 'is2.tools', scope: 'image-studio', combos: ['v', 'a', 'b', 'x', 'e', 'p', 'c'], owner: 'image_studio.js',
    label: T('shortcuts.is2_tools', 'Switch tools: V Move · A Auto-Select · B Mask Brush · X Magic Eraser · E Eraser · P Pin Edit · C Expand Frame') },
  { id: 'is2.text', scope: 'image-studio', combos: ['t'], owner: 'image_studio.js',
    label: T('shortcuts.is2_text', 'Add a new text layer onto the canvas') },
  { id: 'is2.delete', scope: 'image-studio', combos: ['backspace'], hidden: ['delete'], owner: 'image_studio.js',
    label: T('shortcuts.is2_delete', 'Delete selected layer(s), or clear active selection mask / pin') },
  { id: 'is2.undo', scope: 'image-studio', combos: ['mod+z'], owner: 'image_studio.js',
    label: T('shortcuts.is2_undo', 'Undo last layer edit or brush stroke') },
  { id: 'is2.redo', scope: 'image-studio', combos: ['shift+mod+z'], owner: 'image_studio.js',
    label: T('shortcuts.is2_redo', 'Redo layer edit or brush stroke') },
  { id: 'is2.dup', scope: 'image-studio', combos: ['mod+d'], owner: 'image_studio.js',
    label: T('shortcuts.is2_dup', 'Duplicate selected layer(s)') },
  { id: 'is2.nudge', scope: 'image-studio', combos: ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'], owner: 'image_studio.js',
    label: T('shortcuts.is2_nudge', 'Nudge selected layer(s) 2 px · hold ⇧ for 12 px') },
  { id: 'is2.order', scope: 'image-studio', combos: ['mod+]', 'mod+['], owner: 'image_studio.js',
    label: T('shortcuts.is2_order', 'Bring layer forward / send backward · add ⇧ for Front / Back') },
  { id: 'is2.hidelock', scope: 'image-studio', combos: ['h', 'l'], owner: 'image_studio.js',
    label: T('shortcuts.is2_hidelock', 'H Hide / show selected layer · L Lock / unlock selected layer') },
  { id: 'is2.compare', scope: 'image-studio', combos: ['backslash'], owner: 'image_studio.js',
    label: T('shortcuts.is2_compare', 'Hold to peek Original (Before / After)') },
  { id: 'is2.pan', scope: 'image-studio', combos: ['space'], owner: 'image_studio.js',
    label: T('shortcuts.is2_pan', 'Hold Space + drag to pan the canvas · scroll to zoom · 0 Fit · 1 100%') },
  { id: 'is2.mouse', scope: 'image-studio', display: [['⇧', T('shortcuts.click', 'Click')], ['⌥', T('shortcuts.click', 'Click')], ['Right-click']], displayJoin: ' · ',
    owner: 'image_studio.js',
    label: T('shortcuts.is2_mouse', 'Move tool: ⇧Click multi-selects layers · ⌥Click picks layers underneath · Right-click (or ⋯) opens full layer menu. Auto-Select: Click new object · ⇧Click adds · ⌥Click excludes') },

  // ---- images: the layout canvas -------------------------------------------------
  { id: 'canvas.nudge', scope: 'canvas', combos: ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'],
    owner: 'stage.js', label: T('shortcuts.nudge_the_selected_box_add', 'Nudge the selected box · add ⇧ for a bigger step') },
  { id: 'canvas.delete', scope: 'canvas', combos: ['backspace'], hidden: ['delete'], owner: 'stage.js',
    label: T('shortcuts.delete_the_selected_box', 'Delete the selected box') },
  { id: 'canvas.deselect', scope: 'canvas', combos: ['escape'], owner: 'stage.js',
    label: T('shortcuts.deselect_the_box_while_editing', 'Deselect the box · while editing its words, stop editing') },
  { id: 'canvas.undo', scope: 'canvas', combos: ['mod+z'], owner: 'stage.js', label: T('shortcuts.undo', 'Undo') },
];

// Combinations the browser or macOS keeps for itself. A page that claims one
// either cannot (the OS wins) or breaks something people rely on — ⌘R was the
// Editor's Render key and turned a reload into a queued render.
const SHORTCUT_RESERVED = [
  'mod+w', 'mod+q', 'mod+t', 'mod+n', 'mod+r', 'mod+l', 'mod+h', 'mod+m',
  'mod+tab', 'mod+backquote', 'mod+space', 'shift+mod+t', 'shift+mod+n',
  'shift+mod+r', 'mod+comma', 'mod+p',
];

// ---- combos ----------------------------------------------------------------
const _SC_KEYNAMES = {
  space: ' ', enter: 'enter', escape: 'escape', backspace: 'backspace', delete: 'delete',
  arrowleft: 'arrowleft', arrowright: 'arrowright', arrowup: 'arrowup', arrowdown: 'arrowdown',
  home: 'home', end: 'end', plus: '+', minus: '-', equals: '=', underscore: '_',
  backslash: '\\', backquote: '`', comma: ',', period: '.', tab: 'tab', slash: '/',
};
// Keys whose character already needs Shift on a US layout: their combos do not
// say shift, and matching ignores it.
const _SC_SHIFTED = new Set(['?', '+', '_']);

function shortcutParse(combo) {
  const parts = String(combo).toLowerCase().split('+');
  const out = { mod: false, shift: false, alt: false, ctrl: false, key: '', code: '' };
  for (const p of parts) {
    if (p === 'mod') out.mod = true;
    else if (p === 'shift') out.shift = true;
    else if (p === 'alt') out.alt = true;
    else if (p === 'ctrl') out.ctrl = true;
    else if (/^digit\d$/.test(p)) out.code = 'Digit' + p.slice(5);
    else out.key = (p in _SC_KEYNAMES) ? _SC_KEYNAMES[p] : p;
  }
  return out;
}

// One normal form, so `shift+mod+z` and `mod+shift+z` are the same entry in
// the reserved check and in the tests.
function shortcutNormalise(combo) {
  const c = shortcutParse(combo);
  const bits = [];
  if (c.ctrl) bits.push('ctrl');
  if (c.alt) bits.push('alt');
  if (c.shift) bits.push('shift');
  if (c.mod) bits.push('mod');
  const inv = Object.fromEntries(Object.entries(_SC_KEYNAMES).map(([k, v]) => [v, k]));
  bits.push(c.code ? c.code.toLowerCase() : (inv[c.key] || c.key));
  return bits.join('+');
}

function shortcutMatches(ev, combo) {
  const c = shortcutParse(combo);
  if (!ev) return false;
  const mod = !!(ev.metaKey || ev.ctrlKey);
  if (c.mod !== mod) return false;
  if (c.alt !== !!ev.altKey) return false;
  if (c.code) {
    if (ev.code !== c.code) return false;
  } else {
    if (String(ev.key || '').toLowerCase() !== c.key) return false;
  }
  if (!_SC_SHIFTED.has(c.key) && c.shift !== !!ev.shiftKey) return false;
  return true;
}

// ---- glyphs ----------------------------------------------------------------
const _SC_GLYPH = {
  ' ': T('shortcuts.space', 'Space'), enter: '⏎', escape: T('shortcuts.esc', '⎋ Esc'), backspace: '⌫', delete: '⌦',
  arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
  home: T('shortcuts.home', 'Home'), end: T('shortcuts.end', 'End'), '+': '+', '-': '−', '\\': '\\',
};

// Apple's order: ⌃ ⌥ ⇧ ⌘, then the key.
function shortcutTokens(combo) {
  const c = shortcutParse(combo);
  const t = [];
  if (c.ctrl) t.push('⌃');
  if (c.alt) t.push('⌥');
  if (c.shift) t.push('⇧');
  if (c.mod) t.push('⌘');
  if (c.code) t.push(c.code.slice(5));
  else t.push(_SC_GLYPH[c.key] || c.key.toUpperCase());
  return t;
}

function shortcutById(id) {
  return SHORTCUTS.find(s => s.id === id) || null;
}

// The token groups a row DISPLAYS: its `display` override, or one group per
// visible combo.
function shortcutGroups(s) {
  if (!s) return [];
  if (s.display) return s.display;
  return (s.combos || []).map(shortcutTokens);
}

// Plain text for a tooltip: "⇧⌘Z", "S or ⌘K or ⌘B".
function shortcutHint(id) {
  const s = shortcutById(id);
  if (!s) return '';
  const groups = shortcutGroups(s).map(g => g.join(g.some(x => x.length > 1) ? ' ' : ''));
  return groups.join(s.displayJoin ? s.displayJoin : ' or ');
}

function _scEsc(t) {
  return String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

// Keycaps as markup. `cls` is the keycap class — the Docs page and the
// Editor's popover draw keys differently.
function shortcutKeysHtml(s, cls) {
  const k = cls || 'kbd';
  const joiner = s.displayJoin ? s.displayJoin : ' ';
  return shortcutGroups(s)
    .map(g => '<span class="sc-chord">' + g.map(x => '<kbd class="' + k + '">' + _scEsc(x) + '</kbd>').join('') + '</span>')
    .join('<span class="sc-or">' + _scEsc(joiner) + '</span>');
}

// Rows for a set of scopes, already in markup: [{id, scope, keys, label}].
function shortcutRows(scopes, cls) {
  const want = new Set(scopes || SHORTCUT_SCOPES.map(x => x.id));
  return SHORTCUTS.filter(s => want.has(s.scope))
    .map(s => ({ id: s.id, scope: s.scope, keys: shortcutKeysHtml(s, cls), label: _scEsc(s.label) }));
}

// The Docs page's table, grouped by scope. Every row carries data-shortcut so
// the test can find each registry entry on the page.
function shortcutsDocHtml(scopes, idPrefix) {
  const want = scopes ? new Set(scopes) : null;
  const pre = idPrefix || '';
  return SHORTCUT_SCOPES.map(sc => {
    if (want && !want.has(sc.id)) return '';
    const rows = SHORTCUTS.filter(s => s.scope === sc.id);
    if (!rows.length) return '';
    return '<h3 id="' + _scEsc(pre) + 'keys-' + sc.id + '">' + _scEsc(sc.title) + '</h3>' +
      (sc.note ? '<p class="docs-muted">' + _scEsc(sc.note) + '</p>' : '') +
      '<table class="docs-keys"><tbody>' +
      rows.map(s => '<tr data-shortcut="' + _scEsc(s.id) + '"><td class="docs-keys-k">' +
        shortcutKeysHtml(s, 'kbd') + '</td><td>' + _scEsc(s.label) + '</td></tr>').join('') +
      '</tbody></table>';
  }).join('');
}

// Any element with data-shortcut="<id>" names its keys in its tooltip. The
// title written in the markup is the base; the keys are appended once.
function shortcutDecorate(root) {
  const scope = root || document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll('[data-shortcut]').forEach(el => {
    const hint = shortcutHint(el.getAttribute('data-shortcut'));
    if (!hint) return;
    if (el.dataset.tipBase === undefined) el.dataset.tipBase = el.getAttribute('title') || '';
    const base = el.dataset.tipBase;
    el.setAttribute('title', base ? (base + ' (' + hint + ')') : hint);
  });
}

// ---- the handlers this file owns ---------------------------------------------
function shortcutTyping(t) {
  if (!t) return false;
  if (t.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '');
}

function _scVisible(el) {
  return !!el && (el.offsetWidth > 0 || el.offsetHeight > 0);
}

// The same list health.js's Esc scaffold closes, plus the Docs.
function shortcutTopModal() {
  if (typeof window.phosTopModal === 'function') return window.phosTopModal();
  const sel = '.models-modal, .model-browser-modal, .expand-lightbox, .modal-bg.show';
  const open = Array.from(document.querySelectorAll(sel)).filter(el =>
    el.classList.contains('open') || el.classList.contains('show')
    || el.style.display === 'flex' || el.style.display === 'block');
  return open.length ? open[open.length - 1] : null;
}

function shortcutFocusSearch() {
  const top = shortcutTopModal();
  let box = null;
  if (top) {
    box = Array.from(top.querySelectorAll('input[type="search"], input.docs-search')).find(_scVisible) || null;
  } else if (document.body.dataset.workflow === 'editor') {
    box = document.getElementById('edPoolSearch');
  } else {
    box = document.getElementById('outputsSearch');
  }
  if (!_scVisible(box)) return false;
  box.focus();
  if (box.select) box.select();
}

function shortcutGenerateFrom(t) {
  if (shortcutTopModal()) return false;
  const id = t && t.id;
  if (id === 'prompt') {
    const form = document.getElementById('genForm');
    const btn = document.getElementById('genBtn');
    if (!form || !btn) return false;
    if (btn.disabled) {
      if (typeof phosToast === 'function') phosToast(btn.title || 'Generate is not available right now.', { duration: 5000 });
      return;
    }
    // The ONE submit path — the same listener the Generate button fires.
    if (form.requestSubmit) form.requestSubmit(btn); else btn.click();
    return;
  }
  if (id === 'imgStudioPrompt') {
    const btn = document.getElementById('imgStudioGenBtn');
    if (!btn || typeof imgStudioGenerate !== 'function') return false;
    if (btn.disabled) {
      if (typeof phosToast === 'function') phosToast(btn.title || 'Generate is not available right now.', { duration: 5000 });
      return;
    }
    imgStudioGenerate();
    return;
  }
  // VA-34: Lip-sync's prompt box had no Cmd+Enter — shortcuts.js listed
  // Video and Images, oneshot.js has its own listener for One Shot, and
  // A2V (audioStudioGenerate, its own submit path outside #genForm) had
  // neither.
  if (id === 'audioStudioPrompt') {
    const btn = document.getElementById('audioStudioGenBtn');
    if (!btn || typeof audioStudioGenerate !== 'function') return false;
    if (btn.disabled) {
      if (typeof phosToast === 'function') phosToast(btn.title || 'Generate is not available right now.', { duration: 5000 });
      return;
    }
    audioStudioGenerate();
    return;
  }
  return false;   // One Shot's prompt has its own listener (oneshot.js)
}

const _SC_OUTPUT_TABS = new Set(['manual', 'oneshot', 'studio', 'audio']);

function _scOnOutputsTab() {
  if (!_SC_OUTPUT_TABS.has(document.body.dataset.workflow || 'manual')) return false;
  // The Layout canvas owns the arrows and ⌫ while it holds the stage.
  if (typeof ideoInLayout === 'function' && ideoInLayout()) return false;
  return true;
}

function shortcutTogglePlayer(ev) {
  const t = ev.target;
  // A focused control keeps Space — that is how a keyboard presses a button.
  if (t && t.closest && t.closest('button, a, [role="button"], video, audio, summary, label')) return false;
  const lb = document.getElementById('expandLightbox');
  const lbOpen = lb && lb.style.display === 'flex';
  if (!lbOpen && (shortcutTopModal() || !_scOnOutputsTab())) return false;
  const v = lbOpen
    ? lb.querySelector('video')
    : document.querySelector('#playerWrap video');
  if (!v) return false;
  window._stagePlaybackIntentAt = Date.now();
  if (v.paused) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
  else v.pause();
}

function shortcutMuteViewer(ev) {
  const t = ev.target;
  if (t && t.closest && t.closest('input, textarea, select, [contenteditable]')) return false;
  const lb = document.getElementById('expandLightbox');
  const lbOpen = lb && lb.style.display === 'flex';
  if (!lbOpen && (shortcutTopModal() || !_scOnOutputsTab())) return false;
  const v = (typeof viewerVideo === 'function') ? viewerVideo() : null;
  if (!v) return false;
  viewerBarMute(v);
}

function shortcutTrashOutput() {
  if (shortcutTopModal() || !_scOnOutputsTab()) return false;
  if (typeof activePath === 'undefined' || !activePath || typeof deleteOutput !== 'function') return false;
  deleteOutput(activePath);   // confirms before it moves anything
}

function shortcutNewTake() {
  if (shortcutTopModal() || !_scOnOutputsTab()) return false;
  if (typeof activePath === 'undefined' || !activePath || typeof newTakeActive !== 'function') return false;
  const btn = document.getElementById('newTakeBtn');
  if (btn && btn.disabled) return false;
  newTakeActive();
}

document.addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented || ev.isComposing) return;
  const typing = shortcutTyping(ev.target);
  for (const s of SHORTCUTS) {
    if (!s.run) continue;
    if (typing && !s.typing) continue;
    if (!s.typing && ev.target && ev.target.id === 'docsSearch' && s.id !== 'search.focus') continue;
    const combos = (s.combos || []).concat(s.hidden || []);
    if (!combos.some(c => shortcutMatches(ev, c))) continue;
    // The page-level keys stand down while a dialog is up — except ⌘F, which
    // finds the dialog's own search box, and ?, which is harmless on the Docs.
    if (s.scope === 'global' && s.id !== 'search.focus') {
      const top = shortcutTopModal();
      if (top && !(s.id === 'docs.open' && top.id === 'docsView')) continue;
    }
    if (s.run(ev) === false) continue;
    ev.preventDefault();
    return;
  }
});

shortcutDecorate(document);

// ---- published to the page ---------------------------------------------------
Object.assign(globalThis, {
  SHORTCUTS, SHORTCUT_SCOPES, SHORTCUT_RESERVED,
  shortcutParse, shortcutNormalise, shortcutMatches, shortcutTokens,
  shortcutById, shortcutHint, shortcutKeysHtml, shortcutRows, shortcutsDocHtml,
  shortcutDecorate, shortcutTyping,
});
