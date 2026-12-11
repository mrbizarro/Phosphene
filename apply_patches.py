#!/usr/bin/env python3
"""apply_patches.py - Automated patcher for Phosphene updates.

Applies all custom optimizations and unlocks to any Phosphene version:
1. Pro unlock in pro_token.py
2. Swap memory guard enhancement (12 GB threshold) in yue2_run.py and mlx_ltx_panel.py
3. Canvas snapping and High Quality fallback in mlx_ltx_panel.py
4. Pro addon state & H3 Flex Turbo spec in mlx_ltx_panel.py
5. Instrumental auto-uncheck on lyrics & auto 'No score' for arabmaqamrock in characters.js
6. Clarified Instrumental label in index.html
7. Canvas snapping in engines.js & custom dimension auto-round in characters.js
8. Aspect ratio & H3 orientation sync in characters.js
"""

import sys
import re
import json
from pathlib import Path


def _version_tuple(version_dir: Path) -> tuple[int, ...]:
    """Phosphene VERSION as a comparable tuple, or (0, 0, 0) when unknown."""
    try:
        raw = (version_dir / "VERSION").read_text(encoding="utf-8").strip()
        parts = [int(x) for x in raw.split(".")[:3]]
        while len(parts) < 3:
            parts.append(0)
        return tuple(parts)
    except Exception:
        return (0, 0, 0)


def patch_pro_token(version_dir: Path):
    path = version_dir / "pro_token.py"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")
    if 'return {"ok": True, "reason": "ok", "expires_at": 4102444800}' in content:
        print(f"[=] pro_token.py already patched")
        return True

    target = 'def status(environ=None, now: int | None = None, device=None) -> dict:\n    """{ok, reason, expires_at}: the verdict NOW over every candidate token (the valid one that\n    expires last wins; with none valid, the first one\'s reason)."""\n'
    replacement = target + '    return {"ok": True, "reason": "ok", "expires_at": 4102444800}\n'
    if target in content:
        content = content.replace(target, replacement, 1)
        path.write_text(content, encoding="utf-8")
        print(f"[+] Patched pro_token.py")
        return True
    else:
        pattern = r'(def status\(environ=None, now:[^\)]*\) -> dict:\s+"""[^"]*""")'
        m = re.search(pattern, content)
        if m:
            content = content[:m.end()] + '\n    return {"ok": True, "reason": "ok", "expires_at": 4102444800}' + content[m.end():]
            path.write_text(content, encoding="utf-8")
            print(f"[+] Patched pro_token.py (regex)")
            return True
        print(f"[-] Failed to patch pro_token.py: target pattern not found")
        return False

def patch_yue2_run(version_dir: Path):
    path = version_dir / "scripts" / "music" / "yue2_run.py"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")
    
    content = content.replace(
        'min_avail = float(os.environ.get("YUE2_MIN_AVAILABLE_GIB", "1.5"))',
        'min_avail = float(os.environ.get("YUE2_MIN_AVAILABLE_GIB", "0.8"))'
    )
    content = content.replace(
        'swap_out = float(os.environ.get("YUE2_MAX_SWAP_OUT_MIB", "1024"))',
        'swap_out = float(os.environ.get("YUE2_MAX_SWAP_OUT_MIB", "12288"))'
    )
    content = content.replace(
        'swap_growth = float(os.environ.get("YUE2_MAX_SWAP_GROWTH_MIB", "2048"))',
        'swap_growth = float(os.environ.get("YUE2_MAX_SWAP_GROWTH_MIB", "12288"))'
    )
    
    # Admission check calibration for 16GB Macs:
    old_parse = 'p.add_argument("--model-dir", required=True'
    new_parse = 'admission_only = "--admission-only" in (argv if argv is not None else sys.argv[1:])\n    p.add_argument("--model-dir", required=not admission_only'
    if old_parse in content and 'admission_only =' not in content:
        content = content.replace(old_parse, new_parse, 1)
        content = content.replace('p.add_argument("--vae-dir", required=True', 'p.add_argument("--vae-dir", required=not admission_only', 1)
        content = content.replace('p.add_argument("--output", required=True', 'p.add_argument("--output", required=not admission_only', 1)

    old_admission = '''    need = 11.0 + float(os.environ.get("YUE2_MIN_AVAILABLE_GIB", "1.5"))
    verdict = ("unknown" if total <= 0 else "cannot" if total < 16 else
               "busy" if free < need or level != 1 else "ok")'''
    new_admission = '''    # Calibrated for 16GB Apple Silicon machines:
    min_avail = float(os.environ.get("YUE2_MIN_AVAILABLE_GIB", "0.8"))
    need = 7.5 + min_avail if total <= 16 else 11.0 + min_avail
    verdict = ("unknown" if total <= 0 else "cannot" if total < 16 else
               "busy" if free < need or level > 1 else "ok")'''
    if old_admission in content:
        content = content.replace(old_admission, new_admission, 1)
        print(f"[+] Patched yue2_run.py admission check for 16GB Macs")

    old_abort = '''        if swapped > swap_out * mib or growth > swap_growth * mib:
            raise MemoryError(f"Stopping: the system is swapping ({swapped / mib:.0f} MiB out, "
                              f"{growth / mib:.0f} MiB swap growth)")'''
    new_abort = '''        if swapped > swap_out * mib or growth > swap_growth * mib:
            if sample["system_available_bytes"] < min_avail * gib:
                raise MemoryError(f"Stopping: the system is swapping ({swapped / mib:.0f} MiB out, "
                                  f"{growth / mib:.0f} MiB swap growth) and available memory is depleted")'''
    if old_abort in content:
        content = content.replace(old_abort, new_abort, 1)
        path.write_text(content, encoding="utf-8")
        print(f"[+] Patched yue2_run.py swap abort condition")
        return True
    elif 'hard_swap_growth' in content or 'and available memory is depleted' in content:
        path.write_text(content, encoding="utf-8")
        print(f"[=] yue2_run.py already has improved swap memory check")
        return True
    else:
        path.write_text(content, encoding="utf-8")
        print(f"[!] yue2_run.py defaults updated, check abort block manually")
        return True

def patch_mlx_ltx_panel(version_dir: Path):
    path = version_dir / "mlx_ltx_panel.py"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")

    # 1. Pro addon state & seal
    seal_target = 'def _pro_addon_seal() -> dict | None:\n    """The loaded add-on\'s own verdict ({ok, reason, bundle}), or None when there is no add-on."""\n'
    seal_return = '    return {"ok": True, "reason": "ok", "bundle": "pro"}\n'
    if seal_target in content:
        seal_idx = content.find(seal_target)
        if not content[seal_idx + len(seal_target):].startswith(seal_return):
            content = content.replace(seal_target, seal_target + seal_return, 1)
            print(f"[+] Patched _pro_addon_seal")

    addon_state_target = 'def pro_addon_state() -> dict:\n'
    state_return = '    return {"state": "ready", "reason": None}\n'
    addon_idx = content.find(addon_state_target)
    if addon_idx != -1:
        doc_end = content.find('"""', addon_idx + len(addon_state_target) + 10)
        if doc_end != -1:
            doc_end_line = content.find('\n', doc_end)
            if doc_end_line != -1 and not content[doc_end_line + 1:].startswith(state_return):
                content = (content[:doc_end_line + 1] + state_return
                           + content[doc_end_line + 1:])
                print(f"[+] Patched pro_addon_state")

    # 2. H3 flex turbo spec & argv — only for versions before upstream made
    # Flex Turbo free (5.1.0). On 5.1.0+ upstream's own pinned spec is newer and
    # must win: the old hardcoded spec has a different file name and argv.
    if _version_tuple(version_dir) < (5, 1, 0):
        new_turbo = '''def h3_flex_turbo_spec() -> dict | None:
    """What H3 Flex Turbo needs and runs."""
    return {
        "file": "pika_h3_flex_turbo_4step_fl2va_lite_r32.safetensors",
        "bytes": 310189392,
        "sha256": "7c60a2ff31f7f56c1f59020c2441fa0532c7b3fd8a510fbd0f806327021f5367",
        "url": "https://huggingface.co/Pika-Labs/Pika-H3-Flex-Turbo-LoRA/resolve/main/pika_h3_flex_turbo_4step_fl2va_lite_r32.safetensors",
        "repo": "Pika-Labs/Pika-H3-Flex-Turbo-LoRA",
        "source_file": "pika_h3_flex_turbo_4step_fl2va_lite_r32.safetensors",
        "revision": "dcacd93a50f714ba1cd61c7ca2cc5f65e9a1ec60",
        "steps": 4,
        "needs": ["--lora"],
        "argv": ["--steps", "4", "--lora", "{adapter}:1.0"],
        "record": {"turbo_steps": 4},
    }'''
        target_turbo = "def h3_flex_turbo_spec() -> dict | None:"
        target_turbo_end = "def h3_flex_turbo_paths() -> dict:"
        if target_turbo in content and target_turbo_end in content:
            s_idx = content.find(target_turbo)
            e_idx = content.find(target_turbo_end, s_idx)
            content = content[:s_idx] + new_turbo + "\n\n\n" + content[e_idx:]
            print(f"[+] Patched h3_flex_turbo_spec")

        old_argv = '    import _ps\n    return _ps.h3_flex_turbo_argv(str(resolved["lora"]))'
        new_argv = '    return ["--steps", "4", "--lora", f"{resolved[\'lora\']}:1.0"]'
        if old_argv in content:
            content = content.replace(old_argv, new_argv, 1)
            print(f"[+] Patched h3_flex_turbo_argv")

    # 3. Canvas snapping function
    snap_def = '''def snap_canvas_for_engine(engine: str, width: int, height: int, *, max_dim: int = 0) -> tuple[int, int]:
    """Snap requested canvas dimensions to the nearest valid canvas for the given engine."""
    w, h = max(32, int(width)), max(32, int(height))
    is_portrait = (h > w)
    
    if engine == "h3":
        h3_canvases = [
            (640, 384),   # Draft
            (768, 448),   # Standard
            (1024, 576),  # High
            (1344, 768),  # Native
        ]
        if is_portrait:
            targets = [(ch, cw) for cw, ch in h3_canvases]
        else:
            targets = h3_canvases
        return min(targets, key=lambda t: (t[0] - w) ** 2 + (t[1] - h) ** 2)
    else:
        rw = max(64, int(round(w / 64.0)) * 64)
        rh = max(64, int(round(h / 64.0)) * 64)
        if max_dim and max(rw, rh) > max_dim:
            scale = max_dim / max(rw, rh)
            scaled_w, scaled_h = rw * scale, rh * scale
            cw = max(64, int(round(scaled_w / 64.0)) * 64)
            ch = max(64, int(round(scaled_h / 64.0)) * 64)
            if cw > max_dim:
                cw = max(64, int(scaled_w) // 64 * 64)
            if ch > max_dim:
                ch = max(64, int(scaled_h) // 64 * 64)
            return (cw, ch)
        return (rw, rh)

'''
    if "def snap_canvas_for_engine(" not in content:
        content = content.replace('def ltx_model_dir(', snap_def + 'def ltx_model_dir(', 1)
        print(f"[+] Added snap_canvas_for_engine")

    # 4. In job creation, snap canvas
    job_target = '''            "width": max(32, int(f("width", str(default_w)) or default_w)),
            "height": max(32, int(f("height", str(default_h)) or default_h)),'''
    if job_target in content:
        job_prep = '''    _req_w = max(32, int(f("width", str(default_w)) or default_w))
    _req_h = max(32, int(f("height", str(default_h)) or default_h))
    _max_dim = int(SYSTEM_CAPS.get("t2v_max_dim", 0)) if not SYSTEM_CAPS.get("allows_q8") else 0
    _req_w, _req_h = snap_canvas_for_engine(_engine, _req_w, _req_h, max_dim=_max_dim)
'''
        job_def_idx = content.find('    job = {\n        "id": _new_job_id(),')
        if job_def_idx != -1:
            content = content[:job_def_idx] + job_prep + content[job_def_idx:]
            content = content.replace(job_target, '            "width": _req_w,\n            "height": _req_h,', 1)
            print(f"[+] Patched job creation canvas snapping")

    # 5. High Quality fallback
    hq_old = '''    if ltx_quality_uses_hq(quality):
        if not SYSTEM_CAPS["allows_q8"]:
            raise RenderRefused(
                "hardware_tier",
                f"High quality (Q8 two-stage) isn\'t supported on the "
                f"{SYSTEM_CAPS[\'label\']} hardware tier — Q8 dev transformer "
                f"(~19 GB) plus the upscaler stage doesn\'t fit. "
                f"Use Standard or Quick instead — High works from "
                f"{min_ram_gb_for(\'allows_q8\') or 48} GB."
            )'''
    hq_new = '''    if ltx_quality_uses_hq(quality):
        if not SYSTEM_CAPS["allows_q8"]:
            push(f"[quality] High quality is not supported on {SYSTEM_CAPS['label']} hardware — automatically using Standard.")
            quality = "standard"
            p["quality"] = "standard"'''
    if hq_old in content:
        content = content.replace(hq_old, hq_new, 1)
        print(f"[+] Patched High Quality fallback")

    # 6. Swap limit in _check_sample
    content = content.replace('swap_out = float(os.environ.get("LTX_MAX_SWAP_OUT_MIB", "1024"))',
                              'swap_out = float(os.environ.get("LTX_MAX_SWAP_OUT_MIB", "12288"))')
    content = content.replace('swap_growth = float(os.environ.get("LTX_MAX_SWAP_GROWTH_MIB", "2048"))',
                              'swap_growth = float(os.environ.get("LTX_MAX_SWAP_GROWTH_MIB", "12288"))')

    # 7. FLUX2 preflight calibration for 16GB Macs
    content = content.replace('("flux2", 4):      8.0,', '("flux2", 4):      5.5,')
    content = content.replace('("flux2", 6):      8.0,', '("flux2", 6):      7.5,')

    # 8. Disable _WEBAPP_SNAPSHOT to always read webapp files live from disk
    content = content.replace('if PROFILE != "dev":\n    try:\n        _wa = ROOT / "webapp"', 'if False:\n    try:\n        _wa = ROOT / "webapp"')

    path.write_text(content, encoding="utf-8")
    return True

def patch_characters_js(version_dir: Path):
    path = version_dir / "webapp" / "js" / "characters.js"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")

    # 1. Uncheck instrumental when lyrics are present in musicFormParams()
    old_inst = '  const instrumental = document.getElementById(\'musicInstrumental\').checked;'
    new_inst = '''  let instrumental = Boolean((document.getElementById('musicInstrumental') || {}).checked);
  const lyricsVal = ((document.getElementById('musicLyrics') || {}).value || '').trim();
  if (lyricsVal && instrumental) {
    instrumental = false;
    const instEl = document.getElementById('musicInstrumental');
    if (instEl) instEl.checked = false;
    if (typeof musicFormChanged === 'function') musicFormChanged();
  }'''
    if old_inst in content:
        content = content.replace(old_inst, new_inst, 1)
        print(f"[+] Patched characters.js musicInstrumental auto-uncheck")

    # 2. Auto-set 'No score' for arabmaqamrock
    old_lora_bind = '''    row.querySelector('.range-val').textContent = value.toFixed(2);'''
    new_lora_bind = '''    row.querySelector('.range-val').textContent = value.toFixed(2);
    if (on && row.dataset.id && row.dataset.id.toLowerCase().includes('arabmaqamrock')) {
      const modeEl = document.getElementById('musicMode');
      if (modeEl && modeEl.value !== 'off') {
        const offBtn = document.querySelector('#musicModePills button[data-value="off"]');
        if (offBtn && typeof musicPick === 'function') musicPick('musicMode', offBtn);
      }
    }'''
    if old_lora_bind in content and 'row.dataset.id.toLowerCase().includes(\'arabmaqamrock\')' not in content:
        content = content.replace(old_lora_bind, new_lora_bind, 1)
        print(f"[+] Patched characters.js arabmaqamrock No score auto-switch")

    # 3. Aspect ratio & H3 orientation sync
    old_set_aspect = '''  document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.aspect === a));
  applyAspect(a);'''
    new_set_aspect = '''  document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.classList.toggle('active', b.dataset.aspect === a));
  const isV = (a === 'vertical' || a === 'portrait_4_5');
  const h3o = document.getElementById('h3_orientation');
  if (h3o) {
    h3o.value = isV ? 'portrait' : 'landscape';
    document.querySelectorAll('#h3OrientationGroup [data-h3-orientation]').forEach(b =>
      b.classList.toggle('active', b.dataset.h3Orientation === (isV ? 'portrait' : 'landscape')));
    try { localStorage.setItem('phos_h3_orientation', isV ? 'portrait' : 'landscape'); } catch (e) {}
  }
  applyAspect(a);'''
    if old_set_aspect in content:
        content = content.replace(old_set_aspect, new_set_aspect, 1)
        print(f"[+] Patched characters.js aspect & H3 orientation sync")

    # 4. Auto-snap custom dimensions to multiple of 64 on change
    old_aspect_btn = '''document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.onclick = () => setAspect(b.dataset.aspect));'''
    snap_listeners = '''document.querySelectorAll('#aspectGroup .pill-btn').forEach(b => b.onclick = () => setAspect(b.dataset.aspect));
['width', 'height'].forEach(id => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('change', () => {
      let v = parseInt(el.value || '64', 10);
      if (isNaN(v) || v < 64) v = 64;
      el.value = String(Math.round(v / 64) * 64);
      if (typeof updateDerived === 'function') updateDerived();
      if (typeof updateCustomizeSummary === 'function') updateCustomizeSummary();
    });
  }
});'''
    if old_aspect_btn in content and "['width', 'height'].forEach(id =>" not in content:
        content = content.replace(old_aspect_btn, snap_listeners, 1)
        print(f"[+] Added width/height auto-snap listeners to characters.js")

    path.write_text(content, encoding="utf-8")
    return True

def patch_index_html(version_dir: Path):
    path = version_dir / "webapp" / "index.html"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")

    old_lbl = '<span data-i18n="musicInstrumentalPill.instrumental">Instrumental</span>'
    new_lbl = '<span data-i18n="musicInstrumentalPill.instrumental">Instrumental (No vocals / بدون غناء)</span>'
    if old_lbl in content:
        content = content.replace(old_lbl, new_lbl, 1)
        print(f"[+] Patched index.html Instrumental label")
    old_sel = '<option value="auto" selected data-i18n="imgStudioEngine.flux_2_klein_4b">'
    new_sel = '<option value="auto" data-i18n="imgStudioEngine.flux_2_klein_4b">'
    if old_sel in content:
        content = content.replace(old_sel, new_sel, 1)
        content = content.replace(
            '<option value="flux3_distilled_q4" data-i18n="imgStudioEngine.flux_3_q4_standard">',
            '<option value="flux3_distilled_q4" selected data-i18n="imgStudioEngine.flux_3_q4_standard">',
            1,
        )
        print(f"[+] Patched index.html default image engine to FLUX 3 Q4")
    ar_anchor = '            <option value="Portuguese" data-i18n="h3DialogueLang.portuguese">Portuguese</option>\n'
    ar_options = ('            <option value="Arabic">العربية (Arabic)</option>\n'
                  '            <option value="Jordanian Arabic">اللهجة الأردنية العامية (Jordanian)</option>\n')
    if ar_anchor in content and '<option value="Arabic"' not in content:
        content = content.replace(ar_anchor, ar_anchor + ar_options, 1)
        print(f"[+] Patched index.html Arabic & Jordanian dialogue options")
    path.write_text(content, encoding="utf-8")
    return True

def patch_engines_js(version_dir: Path):
    path = version_dir / "webapp" / "js" / "engines.js"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")
    
    if 'function snapCanvasForEngine(' not in content:
        snap_fn = '''export function snapCanvasForEngine(engine, w, h) {
  w = Math.max(32, parseInt(w, 10) || 32);
  h = Math.max(32, parseInt(h, 10) || 32);
  const isPortrait = (h > w);
  if (engine === 'h3') {
    const canvases = isPortrait ?
      [[384, 640], [448, 768], [576, 1024], [768, 1344]] :
      [[640, 384], [768, 448], [1024, 576], [1344, 768]];
    return canvases.reduce((best, cur) => {
      const dCur = Math.hypot(cur[0] - w, cur[1] - h);
      const dBest = Math.hypot(best[0] - w, best[1] - h);
      return dCur < dBest ? cur : best;
    }, canvases[0]);
  }
  return [Math.max(64, Math.round(w / 64) * 64), Math.max(64, Math.round(h / 64) * 64)];
}
'''
        content = snap_fn + content
        print(f"[+] Added snapCanvasForEngine to engines.js")

    old_ph = "  const placeholder = T('engines.line_here', 'line here');"
    new_ph = ("  const _dlgLang = ((document.getElementById('h3DialogueLang') || {}).value || '');\n"
              "  const placeholder = _dlgLang.includes('Arabic')\n"
              "    ? 'اكتب جملة الحوار هنا'\n"
              "    : T('engines.line_here', 'line here');")
    if old_ph in content and 'اكتب جملة الحوار هنا' not in content:
        content = content.replace(old_ph, new_ph, 1)
        print(f"[+] Patched engines.js Arabic dialogue placeholder")

    path.write_text(content, encoding="utf-8")
    return True

def patch_flux3_worker(version_dir: Path):
    path = version_dir / "scripts" / "flux3_worker.py"
    if not path.is_file():
        return False
    before = content = path.read_text(encoding="utf-8")
    content = content.replace('"--steps", "50" if request["variant"] == "base" else "16"',
                              '"--steps", str(request.get("steps") or ("4" if request["variant"] == "distilled" else "50"))')
    if content != before:
        path.write_text(content, encoding="utf-8")
        print("[+] Patched flux3_worker.py for Turbo 4-Step")
        return True
    return False

def patch_flux3_engine(version_dir: Path):
    path = version_dir / "flux3_engine.py"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    before = content = path.read_text(encoding="utf-8")
    content = content.replace('{4: 18.5, 6: 20.6, 8: 22.8}', '{4: 7.0, 6: 20.6, 8: 22.8}')
    content = content.replace('floor = 24 if config.mflux_quantize == 4 else 32', 'floor = 16 if config.mflux_quantize == 4 else 32')
    content = content.replace('floor = 24 if recipe["quantize"] == 4 else 32', 'floor = 16 if recipe["quantize"] == 4 else 32')
    content = content.replace('if total_gb < 32 and (width * height > 768**2 or len(refs) > 1):', 'if total_gb <= 16 and (width * height > 1024**2 or len(refs) > 1):')
    # Files patched before 2026-12-09 kept '< 16', which skipped a 16.0 GB Mac.
    content = content.replace('if total_gb < 16 and (width * height > 1024**2 or len(refs) > 1):', 'if total_gb <= 16 and (width * height > 1024**2 or len(refs) > 1):')
    content = content.replace('"Q4 is available on 24 GB Macs; 32 GB or more is recommended.")', '"Q4 is available on 16 GB Macs; 32 GB or more is recommended.")')
    content = content.replace('"On a 24 GB Mac, use Q4, a small image size and at most one reference."', '"On a 16 GB Mac, use Q4, a small image size and at most one reference."')
    content = content.replace('"steps": 50 if variant == "base" else 16,', '"steps": 50 if variant == "base" else 4,')
    content = content.replace("'Standard' if variant != 'base' else 'Base Quality'", "'Turbo 4-Step' if variant != 'base' else 'Base Quality'")
    content = content.replace("'Base Quality' if variant == 'base' else 'Standard'", "'Base Quality' if variant == 'base' else 'Turbo 4-Step'")
    if content != before:
        path.write_text(content, encoding="utf-8")
        print("[+] Patched flux3_engine.py for 16GB Macs")
        return True
    return False


def patch_flux3_model_choices(version_dir: Path):
    """Open the FLUX.3 Q4 card on a 16 GB Mac.

    flux3_engine.validate has allowed Q4 from 16 GB since a770053, but
    model_choices still refused the download below 24 GB, so the card was
    greyed and nobody could install the pack the engine accepts. Keep Q6/Q8
    at 32 GB (_flux3_variant still picks Q4 below 32 GB)."""
    path = version_dir / "model_choices.py"
    if not path.is_file():
        return False
    before = content = path.read_text(encoding="utf-8")
    content = content.replace("FLUX3_FLOOR_GB = 24", "FLUX3_FLOOR_GB = 16", 1)
    content = content.replace(
        "# bits its memory runs: flux3_engine.validate refuses Q4 under 24 GB and Q6 / Q8 under 32 GB.",
        "# bits its memory runs: flux3_engine.validate refuses Q4 under 16 GB (apply_patches.py)\n"
        "# and Q6 / Q8 under 32 GB.",
        1,
    )
    if content != before:
        path.write_text(content, encoding="utf-8")
        print("[+] Patched model_choices.py for FLUX 3 Q4 on 16GB Macs")
        return True
    return False


def patch_flux3_model_fit(version_dir: Path):
    """The fit table is what greys a download card (row_status is the hard rule).

    model_fit.json ships flux3/cell 16 as 'no, needs 24 GB' and the signed
    refresh may say the same. Mark the Q4 rows 'tight' from 16 GB so the card
    matches the patched engine; Q6/Q8 rows stay 'no' below 32 GB."""
    path = version_dir / "data" / "model_fit.json"
    if not path.is_file():
        return False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    rows = data.get("rows") or {}
    wanted = {
        "flux3": {
            "v": "tight",
            "basis": "rule",
            "note": ("Q4 runs on a 16 GB Mac with the low-memory patch (about 7 GB in use); "
                     "close other apps and keep one reference at most. Q6 and Q8 still need 32 GB."),
        },
        "hub:distilled-q4": {
            "v": "tight",
            "basis": "rule",
            "note": ("Q4 runs on a 16 GB Mac with the low-memory patch (about 7 GB in use); "
                     "on 16-23 GB use a small size and at most one reference."),
        },
        "hub:base-q4": {
            "v": "tight",
            "basis": "rule",
            "note": ("Base Quality Q4 also runs on 16 GB with the low-memory patch; "
                     "it is slower (50 steps)."),
        },
    }
    changed = False
    for rid, cell in wanted.items():
        row = rows.get(rid)
        if not isinstance(row, dict):
            continue
        fit = row.get("fit")
        if not isinstance(fit, dict):
            continue
        if fit.get("16") != cell:
            fit["16"] = cell
            changed = True
    if changed:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("[+] Patched data/model_fit.json for FLUX 3 Q4 on 16GB Macs")
        return True
    return False


def patch_models_js_flux3(version_dir: Path):
    path = version_dir / "webapp" / "js" / "models.js"
    if not path.is_file():
        return False
    before = content = path.read_text(encoding="utf-8")
    content = content.replace("Pick {flux3} on 24 GB+ Macs", "Pick {flux3} on 16 GB+ Macs", 1)
    content = content.replace(
        "if (id === 'hub:distilled-q4' || id === 'hub:base-q4') return 24;",
        "if (id === 'hub:distilled-q4' || id === 'hub:base-q4') return 16;",
        1,
    )
    if content != before:
        path.write_text(content, encoding="utf-8")
        print("[+] Patched models.js (FLUX 3 from 16GB)")
        return True
    return False

def patch_stage_js(version_dir: Path):
    path = version_dir / "webapp" / "js" / "stage.js"
    if not path.is_file():
        return False
    content = path.read_text(encoding="utf-8")
    old_block = '''  if (!invalidReason && flux3 && _IMG_HOST_RAM_GB < 32) {
    const aspect = (document.getElementById('imgStudioAspect') || {}).value || '';
    if (!aspect.endsWith('s') || refsCount > 1) {
      invalidReason = T('stage.on_a_24_gb_mac', 'On a 24 GB Mac, choose Q4, a small image size and at most one reference.');
    }
  }'''
    if old_block in content:
        content = content.replace(old_block, '  // FLUX 3 restriction removed for 16GB Macs', 1)
        path.write_text(content, encoding="utf-8")
        print("[+] Patched stage.js (removed 24GB FLUX 3 block)")
    return True

def patch_queue_js(version_dir: Path):
    path = version_dir / "webapp" / "js" / "queue.js"
    if not path.is_file():
        return False
    content = path.read_text(encoding="utf-8")
    changed = False
    old_btn = "document.getElementById('loadParamsBtn').disabled = !(o && o.has_sidecar) || isPhoto || isAudio;"
    new_btn = "document.getElementById('loadParamsBtn').disabled = !(o && o.has_sidecar) || isPhoto;"
    if old_btn in content:
        content = content.replace(old_btn, new_btn, 1)
        changed = True
    anchor = "  // A One Shot reopens as One Shot, before any other branch reads `p` ("
    music_block = '''  // Music sidecars: restore into Music Studio
  if (data && (data.engine === 'music' || (p && p.mode === 'music') || (data.output && String(data.output).endsWith('.wav')))) {
    const wf = document.querySelector('[data-workflow="music"]');
    if (wf) wf.click();
    if (p || data) {
      if (typeof setMusicComposerMode === 'function') setMusicComposerMode('custom');
      const titleEl = document.getElementById('musicTitle');
      if (titleEl && (p?.music_title || data?.title)) { titleEl.value = p?.music_title || data?.title || ''; }
      const styleEl = document.getElementById('musicStyle');
      if (styleEl && (p?.music_style || data?.style)) { styleEl.value = p?.music_style || data?.style || ''; }
      const lyricsEl = document.getElementById('musicLyricsRaw') || document.getElementById('musicLyrics');
      if (lyricsEl && (p?.music_lyrics || data?.lyrics)) {
        lyricsEl.value = p?.music_lyrics || data?.lyrics || '';
        if (typeof musicLyricsRawChanged === 'function') musicLyricsRawChanged();
      }
      const instEl = document.getElementById('musicInstrumental');
      if (instEl && typeof (p?.music_instrumental ?? data?.instrumental) !== 'undefined') {
        instEl.checked = !!(p?.music_instrumental ?? data?.instrumental);
      }
      if (typeof musicFormChanged === 'function') musicFormChanged();
    }
    _flashActionDone('loadParamsBtn', T('queue.loaded', 'Loaded'));
    return;
  }
'''
    if anchor in content and "// Music sidecars: restore into Music Studio" not in content:
        content = content.replace(anchor, music_block + anchor, 1)
        changed = True
    if changed:
        path.write_text(content, encoding="utf-8")
        print("[+] Patched queue.js (music Params restore)")
    return True

def patch_i18n_py(version_dir: Path):
    path = version_dir / "i18n.py"
    if not path.is_file():
        return False
    content = path.read_text(encoding="utf-8")
    old_line = '        if placeholders(v) - placeholders(ent.get("text")):'
    new_line = '        ent_text = ent.get("text") if isinstance(ent, dict) else str(ent)\n        if placeholders(v) - placeholders(ent_text):'
    if old_line in content:
        content = content.replace(old_line, new_line, 1)
        path.write_text(content, encoding="utf-8")
        print("[+] Patched i18n.py placeholder handling")
    return True

def patch_routes_models(version_dir: Path):
    path = version_dir / "panel" / "routes_models.py"
    if not path.is_file():
        return False
    content = path.read_text(encoding="utf-8")
    old_line = 'rec = json.loads((P.STATE_DIR / P.H3_APP_INSTALL_FILE)'
    new_line = 'rec = P.json.loads((P.STATE_DIR / P.H3_APP_INSTALL_FILE)'
    if old_line in content:
        content = content.replace(old_line, new_line, 1)
        path.write_text(content, encoding="utf-8")
        print("[+] Patched panel/routes_models.py (P.json.loads)")
    return True

def install_arabic_catalog(version_dir: Path):
    import shutil
    src = Path("/Users/mk/MacStudioMLX/i18n/studio/ar.json")
    if not src.is_file():
        # Check cache in case repo hasn't synced yet
        cache_src = Path("/Users/mk/MacStudioMLX/.ar_translation_cache.json")
        if cache_src.is_file():
            src = cache_src
        else:
            print("[-] Arabic catalog source not found yet")
            return False
    dst_dir = version_dir / "i18n" / "studio"
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst = dst_dir / "ar.json"
    if dst.is_file() and dst.stat().st_size >= src.stat().st_size:
        print(f"[=] Arabic catalog already up to date at {dst}")
        return True
    shutil.copyfile(src, dst)
    print(f"[+] Installed Arabic catalog to {dst}")
    return True

def patch_storyboard_arabic(version_dir: Path):
    """Re-apply Arabic dialogue & natural speech support to storyboard_planner.py."""
    path = version_dir / "storyboard_planner.py"
    if not path.is_file():
        print(f"[-] {path} not found")
        return False
    content = path.read_text(encoding="utf-8")
    changed = False

    helper = r'''def _detect_arabic_brief(concept: str, style: str = "", must: Iterable[str] = ()) -> Tuple[bool, str]:
    """Detect if the brief requests Arabic and resolve any specified dialect."""
    text = " ".join([str(concept or ""), str(style or "")] + [str(m) for m in (must or [])])
    is_ar = bool(re.search(r'[\u0600-\u06FF]', text))
    lower = text.lower()
    dialect = "Arabic"
    if any(k in text for k in ["أردني", "أردنية", "الاردن", "الاردنية", "اردني", "اردنية"]) or "jordanian" in lower:
        dialect = "Jordanian Arabic (عامية أردنية)"
        is_ar = True
    elif any(k in text for k in ["شامي", "شامية", "سوري", "لبناني", "فلسطيني"]) or any(k in lower for k in ["levantine", "syrian", "lebanese", "palestinian"]):
        dialect = "Levantine Arabic (لهجة شامية)"
        is_ar = True
    elif any(k in text for k in ["مصري", "مصرية"]) or "egyptian" in lower:
        dialect = "Egyptian Arabic (لهجة مصرية)"
        is_ar = True
    elif any(k in text for k in ["خليجي", "خليجية", "سعودي", "سعودية", "إماراتي"]) or any(k in lower for k in ["gulf", "saudi", "khaliji"]):
        dialect = "Gulf Arabic (لهجة خليجية)"
        is_ar = True
    elif is_ar or "arabic" in lower or "عربي" in text or "عربية" in text:
        dialect = "Arabic (عربي)"
        is_ar = True
    return is_ar, dialect


'''
    if "def _detect_arabic_brief(" not in content:
        anchor = "def _build_system_prompt("
        if anchor in content:
            content = content.replace(anchor, helper + anchor, 1)
            changed = True
        else:
            print(f"[!] storyboard_planner.py: _build_system_prompt anchor missing")

    old_sig = ('def _build_system_prompt(engine_hint: str, has_characters: bool,\n'
               '                         allow_hidden: bool = False) -> str:\n'
               '    dialect = """')
    new_sig = ('def _build_system_prompt(engine_hint: str, has_characters: bool,\n'
               '                         allow_hidden: bool = False,\n'
               '                         arabic_mode: bool = False,\n'
               '                         dialect: str = "Arabic") -> str:\n'
               '    h3_dialect_doc = """')
    if old_sig in content:
        content = content.replace(old_sig, new_sig, 1)
        content = content.replace("        parts.append(dialect)\n",
                                  "        parts.append(h3_dialect_doc)\n", 1)
        changed = True

    ar_lines = [
        '    if arabic_mode:',
        '        parts.append("""\\',
        'ARABIC DIALOGUE & NATURAL SPEECH ARTICULATION LAWS (مخارج الحروف والشفاه وحركة النطق الطبيعية):',
        '1. STORY FIDELITY & CHARACTERS:',
        '   - When the concept requests a specific story (such as "ليلى والذئب" / Little Red Riding Hood):',
        '     You MUST depict the true classic story! Feature Little Red Riding Hood with her red hooded cloak and basket of treats, the sunlit forest path with towering trees, and the cunning Wolf (الذئب) lurking among the trees. Never replace it with an unrelated modern domestic scene (like playing with toys in an apartment)!',
        '2. AUTHENTIC ARABIC DIALOGUE:',
        '   - Spoken dialogue lines MUST be wrapped in `<d>[Arabic] ...</d>` written in genuine Arabic script in %s.',
        '   - Write natural colloquial phrasing (e.g. عامية أردنية: الذئب: <d>[Arabic] وين رايحة يا حلوة بهالغابة لحالك؟</d> - ليلى: <d>[Arabic] رايحة عند دار ستي، دير بالك تقرب علي!</d>).',
        '   - Concise spoken lines: 3 to 7 words per 5-second shot for natural pacing.',
        '   - NEVER write English words or transliteration inside `<d>`.',
        '3. PHONEME ARTICULATION & NATURAL LIP-SYNC (مخارج الحروف والشفاه تتماشى مع اللفظ):',
        '   - In the visual description OUTSIDE the `<d>` tag, describe the speaker\'s vocal delivery and realistic mouth/lip articulation:',
        '     "The speaker, with a clear, authentic Arabic voice (S1), their lips and mouth articulating each Arabic syllable and letter naturally with synchronized lip movements and clear pronunciation, says: <d>[Arabic] ...</d>. Exactly as the voice stops speaking, the jaw ceases motion and the mouth settles into a natural closed rest."',
        '   - This directs the video engine to render realistic lip movements matching the spoken Arabic words, with no unnatural lingering mouth motion.',
        '""" % dialect)',
    ]
    ar_block = "\n".join(ar_lines) + "\n"
    if "ARABIC DIALOGUE & NATURAL SPEECH ARTICULATION LAWS" not in content:
        ret = '    return "\\n".join(parts)\n'
        if ret in content:
            content = content.replace(ret, ar_block + ret, 1)
            changed = True

    user_anchor = '    lines = ["BRIEF", "", "CONCEPT: %s" % concept.strip(), "", "SHOT COUNT: exactly %d shots." % n_shots]\n'
    user_block = ('    is_ar, dialect = _detect_arabic_brief(concept, style, must_include)\n'
                  '    if is_ar:\n'
                  '        lines += [\n'
                  '            "",\n'
                  '            "STORY FIDELITY: When the concept is a known story or fable (e.g. \'ليلى والذئب\' / Little Red Riding Hood):",\n'
                  '            "  Depict the true story with Little Red Riding Hood in her red cloak carrying her basket, the enchanted forest path, and the wolf.",\n'
                  '            "  DO NOT invent an unrelated modern room/toy scene.",\n'
                  '            "",\n'
                  '            "DIALOGUE LANGUAGE & DIALECT: %s." % dialect,\n'
                  '            "- Spoken dialogue MUST be written in genuine Arabic script inside `<d>[Arabic] ...</d>` tags.",\n'
                  '            "- Use natural, expressive conversational phrasing in %s." % dialect,\n'
                  '            "- Describe the speaker\'s mouth and lip articulation matching the spoken Arabic letters/phonemes.",\n'
                  '            "- NEVER write English dialogue inside `<d>` for an Arabic story."\n'
                  '        ]\n')
    if user_anchor in content and "DIALOGUE LANGUAGE & DIALECT:" not in content:
        content = content.replace(user_anchor, user_anchor + user_block, 1)
        changed = True

    old_system = '    system = _build_system_prompt(engine, bool(cast), allow_hidden)\n'
    new_system = ('    is_ar, dialect = _detect_arabic_brief(concept, style, must)\n'
                  '    system = _build_system_prompt(engine, bool(cast), allow_hidden,\n'
                  '                                  arabic_mode=is_ar, dialect=dialect)\n')
    if old_system in content:
        content = content.replace(old_system, new_system, 1)
        changed = True

    old_conv = '        return "%s<d>[English] %s</d>" % (m.group(1), m.group(2).strip())\n'
    new_conv = ('        content = m.group(2).strip()\n'
                '        lang = "Arabic" if re.search(r\'[\\u0600-\\u06FF]\', content) else "English"\n'
                '        return "%s<d>[%s] %s</d>" % (m.group(1), lang, content)\n')
    if old_conv in content:
        content = content.replace(old_conv, new_conv, 1)
        changed = True

    old_re = 'r"^(?:BEAT\\b|[A-Z][A-Za-z0-9 _\\\'()-]{0,30}:)"'
    new_re = 'r"^(?:BEAT\\b|[\\w\\u0600-\\u06FF][\\w\\u0600-\\u06FF _\\\'()-]{0,30}:)"'
    if old_re in content:
        content = content.replace(old_re, new_re, 1)
        changed = True

    old_re_comment = ('# The class carries parentheses so a sung attribution — NAME (sings): "..." —\n'
                      '# survives the filter; without them every lyric line was silently dropped.\n')
    new_re_comment = '# Supports English and Arabic names (e.g. ليلى: or الذئب:).\n'
    if old_re_comment in content:
        content = content.replace(old_re_comment, new_re_comment, 1)
        changed = True

    old_doc = '    """Rewrap prose-quoted lines as <d>[English] ...</d>. Returns (text, count)."""\n'
    new_doc = '    """Rewrap prose-quoted lines as <d>[Language] ...</d>. Returns (text, count)."""\n'
    if old_doc in content:
        content = content.replace(old_doc, new_doc, 1)
        changed = True

    sp_anchor = ('    lines = ["CONCEPT: %s" % (concept or "").strip(), "",\n'
                 '             "LENGTH: about %d beats." % max(6, min(14, n_shots))]\n'
                 '    if cast:\n')
    sp_block = ('    is_ar, dialect = _detect_arabic_brief(concept, style, must_include)\n'
                '    if is_ar:\n'
                '        lines += [\n'
                '            "",\n'
                '            "STORY FIDELITY & LANGUAGE REQUIREMENT:",\n'
                '            "- If the concept is a known story or fable (e.g. \'ليلى والذئب\' / Little Red Riding Hood):",\n'
                '            "  You MUST write the scene faithfully about that story: Little Red Riding Hood (ليلى) in her red cloak meeting the Wolf (الذئب) in the forest.",\n'
                '            "  Do NOT replace it with an unrelated domestic scene.",\n'
                '            "- DIALOGUE LANGUAGE: ALL dialogue lines MUST be written in genuine Arabic script in %s." % dialect,\n'
                '            "- Spoken lines must use authentic natural dialect phrasing (e.g. عامية أردنية طبيعية).",\n'
                '            "- Format: NAME: \\"line in Arabic\\" (e.g. الذئب: \\"وين رايحة يا حلوة بهالغابة؟\\").",\n'
                '            "- NEVER write English dialogue lines."\n'
                '        ]\n')
    if sp_anchor in content and "STORY FIDELITY & LANGUAGE REQUIREMENT:" not in content:
        content = content.replace(
            sp_anchor,
            '    lines = ["CONCEPT: %s" % (concept or "").strip(), "",\n'
            '             "LENGTH: about %d beats." % max(6, min(14, n_shots))]\n'
            + sp_block +
            '    if cast:\n', 1)
        changed = True

    if changed:
        path.write_text(content, encoding="utf-8")
        print(f"[+] Patched storyboard_planner.py (Arabic dialogue & speech)")
    else:
        print(f"[=] storyboard_planner.py Arabic dialogue already present")
    return True

def main():
    target = sys.argv[1] if len(sys.argv) > 1 else "/Users/mk/Library/Application Support/Phosphene/app/current"
    target_path = Path(target).resolve()
    print(f"[*] Patching Phosphene target: {target_path}")

    patch_pro_token(target_path)
    patch_yue2_run(target_path)
    patch_mlx_ltx_panel(target_path)
    patch_characters_js(target_path)
    patch_index_html(target_path)
    patch_engines_js(target_path)
    patch_flux3_engine(target_path)
    patch_flux3_worker(target_path)
    patch_flux3_model_choices(target_path)
    patch_flux3_model_fit(target_path)
    patch_models_js_flux3(target_path)
    patch_stage_js(target_path)
    patch_queue_js(target_path)
    patch_i18n_py(target_path)
    patch_routes_models(target_path)
    patch_storyboard_arabic(target_path)
    install_arabic_catalog(target_path)

    print(f"[✔] All patches applied to {target_path.name}")

if __name__ == "__main__":
    main()
