// webapp/js/themes.js — Custom Theming engine (Card #2710).
// Manages the 5 built-in themes ("Sloppy Slop" default, "Flat Clean", "Paper",
// "Graphite", "Cinema Warm") + Custom Theme Creator with contrast-safe token
// auto-derivation, luminance-based light/dark detection, localStorage
// persistence (`phos_theme`, `phos_custom_theme`), and coordination with
// Settings -> Appearance (`Dark / Light / System`).

const THEME_LS_KEY = 'phos_theme';
const CUSTOM_THEME_LS_KEY = 'phos_custom_theme';
const APPEARANCE_LS_KEY = 'phos_appearance';
const DEFAULT_THEME_ID = 'sloppy_slop';

const PHOS_THEMES = {
  sloppy_slop: {
    id: 'sloppy_slop',
    tone: 'adaptive',
    flat: false,
    palette: { bg: '#0a0a0b', panel: '#121214', text: '#f4f4f5', accent: '#b14aff', border: '#2a2a2f' },
  },
  flat_clean: {
    id: 'flat_clean',
    tone: 'dark',
    flat: true,
    palette: { bg: '#111316', panel: '#191c21', text: '#edf0f5', accent: '#4c7bd9', border: '#2c313a' },
  },
  paper: {
    id: 'paper',
    tone: 'light',
    flat: true,
    palette: { bg: '#f6f7f9', panel: '#ffffff', text: '#141821', accent: '#2563eb', border: '#d8dde6' },
  },
  studio_graphite: {
    id: 'studio_graphite',
    tone: 'dark',
    flat: true,
    palette: { bg: '#131416', panel: '#1b1d21', text: '#e6e8ec', accent: '#527399', border: '#2e323a' },
  },
  amber_cinema: {
    id: 'amber_cinema',
    tone: 'dark',
    flat: true,
    palette: { bg: '#141012', panel: '#1d171b', text: '#f1eaee', accent: '#d95b7a', border: '#362c32' },
  },
};

const DEFAULT_CUSTOM_THEME = {
  bg: '#111316',
  panel: '#191c21',
  text: '#edf0f5',
  accent: '#4c7bd9',
  border: '#2c313a',
  flat: true,
};

const CUSTOM_CSS_VARS = [
  '--bg', '--bg-2', '--panel', '--panel-2',
  '--text', '--muted', '--faint',
  '--border', '--border-strong',
  '--accent', '--accent-bright', '--accent-dim',
  '--action-bg', '--action-ink', '--focus', '--live',
];

const PICKER_INPUTS = [
  { key: 'bg', inputId: 'themeColorBg', hexId: 'themeHexBg' },
  { key: 'panel', inputId: 'themeColorPanel', hexId: 'themeHexPanel' },
  { key: 'text', inputId: 'themeColorText', hexId: 'themeHexText' },
  { key: 'accent', inputId: 'themeColorAccent', hexId: 'themeHexAccent' },
  { key: 'border', inputId: 'themeColorBorder', hexId: 'themeHexBorder' },
];

// ---- Color math (sRGB + WCAG 2.1 luminance & contrast) ---------------------

function _normalizeHex(value, fallback) {
  const raw = String(value || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return ('#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3]).toLowerCase();
  }
  return fallback;
}

function _hexToRgb(hex) {
  const h = _normalizeHex(hex, '#000000').slice(1);
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function _rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  const hex2 = (n) => clamp(n).toString(16).padStart(2, '0');
  return '#' + hex2(r) + hex2(g) + hex2(b);
}

function _mixHex(hexA, hexB, weightA) {
  const w = Math.max(0, Math.min(1, Number(weightA)));
  const a = _hexToRgb(hexA);
  const b = _hexToRgb(hexB);
  return _rgbToHex(
    a[0] * w + b[0] * (1 - w),
    a[1] * w + b[1] * (1 - w),
    a[2] * w + b[2] * (1 - w),
  );
}

function _relativeLuminance(hex) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = _hexToRgb(hex);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function _contrastRatio(hexA, hexB) {
  const l1 = _relativeLuminance(hexA);
  const l2 = _relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function _isLightHex(hex) {
  return _relativeLuminance(hex) > 0.42;
}

function deriveCustomThemeTokens(custom) {
  const bg = _normalizeHex(custom && custom.bg, DEFAULT_CUSTOM_THEME.bg);
  const panel = _normalizeHex(custom && custom.panel, DEFAULT_CUSTOM_THEME.panel);
  const text = _normalizeHex(custom && custom.text, DEFAULT_CUSTOM_THEME.text);
  const accent = _normalizeHex(custom && custom.accent, DEFAULT_CUSTOM_THEME.accent);
  const border = _normalizeHex(custom && custom.border, DEFAULT_CUSTOM_THEME.border);
  const isLight = _isLightHex(bg);

  // Subtle surface ladder from bg -> bg-2 -> panel -> panel-2
  const bg2 = (bg === panel)
    ? _mixHex(bg, isLight ? '#000000' : '#ffffff', isLight ? 0.95 : 0.96)
    : _mixHex(bg, panel, 0.55);
  const panel2 = isLight
    ? _mixHex(panel, bg, 0.55)
    : _mixHex(panel, '#ffffff', 0.92);

  // Contrast-safe muted text: start at 68% text / 32% bg, step toward text
  // until WCAG AA (>= 4.5:1) holds against both bg and panel (when possible).
  let mutedWeight = 0.68;
  let muted = _mixHex(text, bg, mutedWeight);
  while (mutedWeight < 0.96 && (
    _contrastRatio(muted, bg) < 4.5 || _contrastRatio(muted, panel) < 4.5
  )) {
    mutedWeight = Math.min(0.96, mutedWeight + 0.08);
    muted = _mixHex(text, bg, mutedWeight);
  }
  const faint = _mixHex(muted, bg, 0.78);

  const borderStrong = isLight
    ? _mixHex(border, '#000000', 0.78)
    : _mixHex(border, '#ffffff', 0.80);

  const accentBright = isLight
    ? _mixHex(accent, '#000000', 0.82)
    : _mixHex(accent, '#ffffff', 0.76);

  const [ar, ag, ab] = _hexToRgb(accent);
  const accentDim = `rgba(${ar}, ${ag}, ${ab}, ${isLight ? 0.13 : 0.18})`;

  // Pick dark or light button ink for maximum readability on the chosen accent.
  const actionInk = _contrastRatio(accent, '#ffffff') >= _contrastRatio(accent, '#111114')
    ? '#ffffff'
    : '#111114';

  return {
    isLight,
    vars: {
      '--bg': bg,
      '--bg-2': bg2,
      '--panel': panel,
      '--panel-2': panel2,
      '--text': text,
      '--muted': muted,
      '--faint': faint,
      '--border': border,
      '--border-strong': borderStrong,
      '--accent': accent,
      '--accent-bright': accentBright,
      '--accent-dim': accentDim,
      '--action-bg': accent,
      '--action-ink': actionInk,
      '--focus': accentBright,
      '--live': accentBright,
    },
  };
}

// ---- Storage helpers -------------------------------------------------------

function _isValidThemeId(id) {
  return id === 'custom' || Object.prototype.hasOwnProperty.call(PHOS_THEMES, id);
}

function themeGet() {
  try {
    const v = localStorage.getItem(THEME_LS_KEY);
    return _isValidThemeId(v) ? v : DEFAULT_THEME_ID;
  } catch (e) {
    return DEFAULT_THEME_ID;
  }
}

function _hasSavedCustomTheme() {
  try {
    return !!localStorage.getItem(CUSTOM_THEME_LS_KEY);
  } catch (e) {
    return false;
  }
}

function _sanitizeCustomTheme(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  return {
    bg: _normalizeHex(src.bg, DEFAULT_CUSTOM_THEME.bg),
    panel: _normalizeHex(src.panel, DEFAULT_CUSTOM_THEME.panel),
    text: _normalizeHex(src.text, DEFAULT_CUSTOM_THEME.text),
    accent: _normalizeHex(src.accent, DEFAULT_CUSTOM_THEME.accent),
    border: _normalizeHex(src.border, DEFAULT_CUSTOM_THEME.border),
    flat: typeof src.flat === 'boolean' ? src.flat : DEFAULT_CUSTOM_THEME.flat,
  };
}

function customThemeGet() {
  try {
    const raw = localStorage.getItem(CUSTOM_THEME_LS_KEY);
    if (!raw) return { ...DEFAULT_CUSTOM_THEME };
    return _sanitizeCustomTheme(JSON.parse(raw));
  } catch (e) {
    return { ...DEFAULT_CUSTOM_THEME };
  }
}

function themeTone(id) {
  const tid = _isValidThemeId(id) ? id : themeGet();
  if (tid === 'custom') {
    const c = customThemeGet();
    return _isLightHex(c.bg) ? 'light' : 'dark';
  }
  const spec = PHOS_THEMES[tid] || PHOS_THEMES[DEFAULT_THEME_ID];
  return spec.tone;
}

function _systemPrefersLight() {
  try {
    return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme:light)').matches);
  } catch (e) {
    return false;
  }
}

function _storedAppearance() {
  try {
    const v = localStorage.getItem(APPEARANCE_LS_KEY);
    return (v === 'light' || v === 'system') ? v : 'dark';
  } catch (e) {
    return 'dark';
  }
}

function _syncDataThemeAndCookie(isLight, appearanceMode) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const polarity = isLight ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', polarity);
  try {
    document.cookie = 'phos_theme=' + polarity + ';path=/;max-age=31536000;samesite=lax';
  } catch (e) {}
  if (appearanceMode) {
    document.querySelectorAll('#appearanceGroup .pill-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.appearance === appearanceMode);
    });
  }
}

function _clearCustomInlineVars() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const st = document.documentElement.style;
  for (const name of CUSTOM_CSS_VARS) {
    st.removeProperty(name);
  }
}

function _syncThemePickerUi(activeId, custom) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('#themePickerGroup .phos-theme-card').forEach((btn) => {
    const on = btn.dataset.themeId === activeId;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  });

  const badge = document.getElementById('customThemeBadge');
  if (badge) badge.hidden = activeId !== 'custom';

  const details = document.getElementById('customThemeDetails');
  if (details && activeId === 'custom') details.open = true;

  const palette = (activeId === 'custom' || _hasSavedCustomTheme())
    ? custom
    : ((PHOS_THEMES[activeId] && PHOS_THEMES[activeId].palette) || DEFAULT_CUSTOM_THEME);
  const flatChecked = (activeId === 'custom' || _hasSavedCustomTheme())
    ? !!custom.flat
    : !!(PHOS_THEMES[activeId] && PHOS_THEMES[activeId].flat);

  for (const item of PICKER_INPUTS) {
    const input = document.getElementById(item.inputId);
    const hexEl = document.getElementById(item.hexId);
    const val = _normalizeHex(palette[item.key], DEFAULT_CUSTOM_THEME[item.key]);
    if (input && input.value.toLowerCase() !== val) input.value = val;
    if (hexEl) hexEl.textContent = val;
  }

  const flatCb = document.getElementById('themeCustomFlat');
  if (flatCb) flatCb.checked = flatChecked;
}

// ---- Public theme application API ------------------------------------------

function applyTheme(id, opts) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const options = opts || {};
  const themeId = _isValidThemeId(id) ? id : themeGet();
  const root = document.documentElement;
  const custom = options.custom ? _sanitizeCustomTheme(options.custom) : customThemeGet();

  root.setAttribute('data-phos-theme', themeId);

  if (themeId === 'custom') {
    const derived = deriveCustomThemeTokens(custom);
    for (const [k, v] of Object.entries(derived.vars)) {
      root.style.setProperty(k, v);
    }
    if (custom.flat) root.setAttribute('data-flat', '1');
    else root.removeAttribute('data-flat');

    const appMode = derived.isLight ? 'light' : 'dark';
    _syncDataThemeAndCookie(derived.isLight, options.syncAppearance === false ? null : appMode);
  } else {
    _clearCustomInlineVars();
    const spec = PHOS_THEMES[themeId] || PHOS_THEMES[DEFAULT_THEME_ID];
    if (spec.flat) root.setAttribute('data-flat', '1');
    else root.removeAttribute('data-flat');

    if (spec.tone === 'light') {
      _syncDataThemeAndCookie(true, options.syncAppearance === false ? null : _storedAppearance());
    } else if (spec.tone === 'dark') {
      _syncDataThemeAndCookie(false, options.syncAppearance === false ? null : _storedAppearance());
    } else if (!root.hasAttribute('data-theme')) {
      const m = _storedAppearance();
      const isLight = m === 'light' || (m === 'system' && _systemPrefersLight());
      _syncDataThemeAndCookie(isLight, options.syncAppearance === false ? null : m);
    }
  }

  _syncThemePickerUi(themeId, custom);
}

function setTheme(id, opts) {
  const options = opts || {};
  const themeId = _isValidThemeId(id) ? id : DEFAULT_THEME_ID;
  try { localStorage.setItem(THEME_LS_KEY, themeId); } catch (e) {}

  if (options.syncAppearance !== false) {
    const tone = themeTone(themeId);
    const curApp = _storedAppearance();
    if (tone === 'light') {
      if (!(curApp === 'system' && _systemPrefersLight())) {
        try { localStorage.setItem(APPEARANCE_LS_KEY, 'light'); } catch (e) {}
      }
    } else if (tone === 'dark') {
      if (!(curApp === 'system' && !_systemPrefersLight())) {
        try { localStorage.setItem(APPEARANCE_LS_KEY, 'dark'); } catch (e) {}
      }
    }
  }

  applyTheme(themeId, options);
  return themeId;
}

function setCustomTheme(patch) {
  const current = _hasSavedCustomTheme()
    ? customThemeGet()
    : _sanitizeCustomTheme({
        ...(PHOS_THEMES[themeGet()] ? PHOS_THEMES[themeGet()].palette : DEFAULT_CUSTOM_THEME),
        flat: PHOS_THEMES[themeGet()] ? PHOS_THEMES[themeGet()].flat : DEFAULT_CUSTOM_THEME.flat,
      });
  const next = _sanitizeCustomTheme(Object.assign({}, current, patch || {}));
  try {
    localStorage.setItem(CUSTOM_THEME_LS_KEY, JSON.stringify(next));
    localStorage.setItem(THEME_LS_KEY, 'custom');
    localStorage.setItem(APPEARANCE_LS_KEY, _isLightHex(next.bg) ? 'light' : 'dark');
  } catch (e) {}
  applyTheme('custom', { custom: next });
  return next;
}

function resetTheme() {
  try {
    localStorage.removeItem(CUSTOM_THEME_LS_KEY);
    localStorage.setItem(THEME_LS_KEY, DEFAULT_THEME_ID);
    localStorage.setItem(APPEARANCE_LS_KEY, 'dark');
  } catch (e) {}
  _clearCustomInlineVars();
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute('data-flat');
  }
  _syncDataThemeAndCookie(false, 'dark');
  applyTheme(DEFAULT_THEME_ID);
  return DEFAULT_THEME_ID;
}

// Called by settings.js setAppearance() / system color-scheme change so
// toggling Light/Dark/System never clashes with a fixed-tone theme.
function themeCoordinateAppearance(mode, resolvedDark) {
  const cur = themeGet();
  const tone = themeTone(cur);
  if (tone === 'adaptive') return false;
  if (resolvedDark && tone === 'light') {
    setTheme('flat_clean', { syncAppearance: false });
    return true;
  }
  if (!resolvedDark && tone === 'dark') {
    setTheme('paper', { syncAppearance: false });
    return true;
  }
  return false;
}

// ---- DOM wiring (no inline event handlers) ---------------------------------

function initThemePicker() {
  if (typeof document === 'undefined') return;
  const group = document.getElementById('themePickerGroup');
  if (group && group.dataset.wired !== '1') {
    group.dataset.wired = '1';
    group.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.phos-theme-card[data-theme-id]') : null;
      if (!btn) return;
      setTheme(btn.dataset.themeId);
    });
  }

  for (const item of PICKER_INPUTS) {
    const input = document.getElementById(item.inputId);
    if (!input || input.dataset.wired === '1') continue;
    input.dataset.wired = '1';
    const onColor = () => {
      const patch = {};
      patch[item.key] = input.value;
      setCustomTheme(patch);
    };
    input.addEventListener('input', onColor);
    input.addEventListener('change', onColor);
  }

  const flatCb = document.getElementById('themeCustomFlat');
  if (flatCb && flatCb.dataset.wired !== '1') {
    flatCb.dataset.wired = '1';
    flatCb.addEventListener('change', () => {
      setCustomTheme({ flat: !!flatCb.checked });
    });
  }

  const resetBtn = document.getElementById('themeResetBtn');
  if (resetBtn && resetBtn.dataset.wired !== '1') {
    resetBtn.dataset.wired = '1';
    resetBtn.addEventListener('click', () => {
      resetTheme();
    });
  }

  _syncThemePickerUi(themeGet(), customThemeGet());
}

Object.assign(globalThis, {
  PHOS_THEMES,
  DEFAULT_THEME_ID,
  DEFAULT_CUSTOM_THEME,
  themeGet,
  customThemeGet,
  themeTone,
  deriveCustomThemeTokens,
  applyTheme,
  setTheme,
  setCustomTheme,
  resetTheme,
  themeCoordinateAppearance,
  initThemePicker,
});

// Apply immediately at module evaluation time so stored themes take effect
// before the first interactive paint (no FOUC).
if (typeof document !== 'undefined' && document.documentElement) {
  applyTheme();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initThemePicker, { once: true });
  } else {
    initThemePicker();
  }
}
