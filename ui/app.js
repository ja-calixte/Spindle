/* Spindle – front end.
   Talks to Python through window.pywebview.api (see core/api.py). */
(() => {
  'use strict';

  const APP_NAME = 'Spindle';

  // ======================================================================
  // helpers
  // ======================================================================

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = Math.max(0, Number(n));
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function bytesParts(n) {
    const [value, unit] = fmtBytes(n).split(' ');
    return [value, unit];
  }

  function fmtDur(sec) {
    if (sec == null || !isFinite(sec)) return '';
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const ss = String(s).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  function fmtEta(sec) {
    if (sec == null || !isFinite(sec)) return '';
    sec = Math.round(sec);
    if (sec < 60) return `${sec}s left`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s left`;
    return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m left`;
  }

  function fmtCount(n) {
    if (n == null) return '';
    if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
    return String(n);
  }

  function fmtDate(isoDate) {
    const d = new Date(`${isoDate}T12:00:00`);
    if (isNaN(d)) return isoDate;
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function fmtTime(epoch) {
    return new Date(epoch * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function dayLabel(epoch) {
    const d = new Date(epoch * 1000);
    const today = new Date();
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((start(today) - start(d)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  }

  function parseTime(text) {
    text = String(text ?? '').trim();
    if (!text) return null;
    if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(text)) return NaN;
    return text.split(':').reduce((acc, part) => acc * 60 + parseFloat(part), 0);
  }

  function greeting() {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  function shortPath(path, max = 52) {
    path = String(path || '');
    if (path.length <= max) return path;
    const head = Math.max(8, Math.floor(max * 0.35));
    return `${path.slice(0, head)}…${path.slice(path.length - (max - head - 1))}`;
  }

  function host(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
  const BARE_RE = /^(?:www\.|m\.|music\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S+$/i;

  function extractUrls(text) {
    const found = (String(text || '').match(URL_RE) || []).map((u) => u.replace(/[.,;:!?)\]}>]+$/, ''));
    if (found.length) return [...new Set(found)];
    const lines = String(text || '').split(/\s+/).filter(Boolean);
    if (lines.length && lines.every((l) => BARE_RE.test(l))) return lines.map((l) => `https://${l}`);
    return [];
  }

  const hasUrl = (text) => extractUrls(text).length > 0;

  // ======================================================================
  // icons (24×24, stroke based)
  // ======================================================================

  const I = {
    home: '<path d="M4 10.2 12 4l8 6.2V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>',
    layers: '<path d="M12 3.5 3 8l9 4.5L21 8z"/><path d="M3 12.5 12 17l9-4.5"/><path d="M3 16.5 12 21l9-4.5"/>',
    history: '<path d="M3.6 12a8.4 8.4 0 1 0 2.5-6"/><path d="M3.5 4.2v4h4"/><path d="M12 8v4.4l3 1.8"/>',
    sliders: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20 14.6A8.2 8.2 0 0 1 9.4 4a8.2 8.2 0 1 0 10.6 10.6z"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M8.5 20h7M12 16v4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
    clipboard: '<path d="M9 3.5h6v3H9z"/><path d="M15 5h2a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 7 5h2"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    pause: '<path d="M9 5.5v13M15 5.5v13" stroke-width="3"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.7l2.3 2.5h7A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    more: '<circle cx="5.5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18.5" cy="12" r="1.8"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    retry: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20.5 4v4.8h-4.8"/>',
    music: '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    film: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9.2 5 2.8-5 2.8z"/>',
    headphones: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="5" height="6.5" rx="1.8"/><rect x="16" y="14" width="5" height="6.5" rx="1.8"/>',
    sparkles: '<path d="m12 3 1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="m18.5 15 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    scissors: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="M8.2 8.3 20 18M8.2 15.7 20 6"/>',
    cc: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.6 10.3a2.2 2.2 0 1 0 0 3.4M16.6 10.3a2.2 2.2 0 1 0 0 3.4"/>',
    shield: '<path d="M12 3 5 6v5.5c0 4.3 3 7.6 7 9.5 4-1.9 7-5.2 7-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
    edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M12.5 15H17"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
    box: '<path d="M12 3 3.5 7.5v9L12 21l8.5-4.5v-9z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/>',
    bolt: '<path d="M13 2.5 4.5 13.5H11l-1 8L18.5 10.5H12z"/>',
    alert: '<path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6h.01"/>',
    chevronRight: '<path d="m9.5 6 6 6-6 6"/>',
    chevronDown: '<path d="m6 9.5 6 6 6-6"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.3 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>',
    list: '<path d="M4 6h11M4 12h11M4 18h7"/><path d="m16.5 15 4.5 3-4.5 3z"/>',
    gauge: '<path d="M4.5 18a8.5 8.5 0 1 1 15 0"/><path d="m12 13.5 4-4.5"/><circle cx="12" cy="14" r="1.4"/>',
    drive: '<rect x="3" y="13" width="18" height="7" rx="2.2"/><path d="M5 13 7.6 5.5h8.8L19 13"/><path d="M16.5 16.5h.01"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/>',
    cookie: '<path d="M20.8 12.6A8.8 8.8 0 1 1 11.4 3.2a3 3 0 0 0 4 4 3 3 0 0 0 5.4 5.4z"/><path d="M8.5 9h.01M15 15h.01M10 15.5h.01M12.5 11.5h.01"/>',
    bell: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9"/>',
    phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    split: '<path d="M4 6h16M4 12h10M4 18h16"/><path d="M18 9.5 20.5 12 18 14.5"/>',
    palette: '<path d="M12 3a9 9 0 0 0 0 18c1.2 0 1.8-.9 1.8-1.8 0-1.2-1-1.6-1-2.7 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10.5" cy="7" r="1.2"/><circle cx="15" cy="7.5" r="1.2"/>',
    dot: '<circle cx="12" cy="12" r="1.5"/>',
    wand: '<path d="m4 20 11-11M14 4l1 2.5L17.5 7.5 15 8.5 14 11l-1-2.5L10.5 7.5 13 6.5z"/>',
    tag: '<path d="M3.5 12.5V4.5h8l9 9-8 8z"/><circle cx="8" cy="9" r="1.5"/>',
    power: '<path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>',
  };

  const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${I[name] || I.dot}</svg>`;

  // ======================================================================
  // Python bridge
  // ======================================================================

  const ready = new Promise((resolve) => {
    const ok = () => window.pywebview && window.pywebview.api && typeof window.pywebview.api.bootstrap === 'function';
    if (ok()) { resolve(); return; }
    window.addEventListener('pywebviewready', () => resolve());
    const timer = setInterval(() => { if (ok()) { clearInterval(timer); resolve(); } }, 60);
  });

  async function call(name, ...args) {
    await ready;
    try {
      const fn = window.pywebview.api[name];
      if (typeof fn !== 'function') return { error: `Missing function: ${name}` };
      const result = await fn(...args);
      return result ?? {};
    } catch (err) {
      return { error: (err && (err.message || err.name)) || String(err) };
    }
  }

  // ======================================================================
  // state
  // ======================================================================

  const BOOT = window.__BOOT__ || {};
  const ACTIVE = new Set(['starting', 'downloading', 'processing']);
  const VIEWS = ['home', 'queue', 'history', 'settings'];

  const S = {
    settings: { theme: BOOT.theme || 'system', accent: BOOT.accent || 'violet', preset: '1080', container: 'mp4', audio_format: 'mp3', audio_quality: '320' },
    app: {},
    jobs: [],
    version: -1,
    eventId: 0,
    stats: {},
    disk: {},
    view: null,
    res: { state: 'idle' },
    seq: 0,
    pick: null,
    queueFilter: 'all',
    queueSig: '',
    nowSig: '',
    history: { items: [], loaded: false, query: '', filter: 'all' },
    historyVersion: -1,
    components: null,
    compVersion: -1,
    categories: [],
    browsers: [],
    quitOpen: false,
    updateToastShown: false,
    pollTimer: null,
  };

  const PRESETS = [
    { id: 'best', label: 'Best quality', icon: 'sparkles', mode: 'video', quality: 'best' },
    { id: '2160', label: '4K', icon: 'film', mode: 'video', quality: '2160' },
    { id: '1080', label: '1080p', icon: 'monitor', mode: 'video', quality: '1080' },
    { id: '720', label: '720p', icon: 'phone', mode: 'video', quality: '720' },
    { id: 'mp3', label: 'MP3', icon: 'music', mode: 'audio', audio_format: 'mp3' },
    { id: 'audio', label: 'Original audio', icon: 'headphones', mode: 'audio', audio_format: 'best' },
  ];

  const GENERIC_QUALITIES = ['best', '2160', '1440', '1080', '720', '480', '360'];
  const QUALITY_LABEL = { best: 'Best', 4320: '8K', 2160: '4K', 1440: '1440p', 1080: '1080p', 720: '720p', 480: '480p', 360: '360p', 240: '240p', 144: '144p' };
  const AUDIO_FORMATS = [['mp3', 'MP3'], ['m4a', 'M4A'], ['opus', 'Opus'], ['flac', 'FLAC'], ['wav', 'WAV'], ['best', 'Original']];
  const BITRATES = ['128', '192', '256', '320'];

  const CATEGORY_LABELS = {
    sponsor: 'Sponsors', selfpromo: 'Self-promotion', interaction: 'Like & subscribe reminders',
    intro: 'Intros', outro: 'Outros & end cards', preview: 'Previews & recaps',
    hook: 'Hooks & teasers', music_offtopic: 'Non-music parts', filler: 'Filler & tangents',
  };

  const BROWSER_LABELS = {
    none: "Don't use cookies", firefox: 'Firefox', chrome: 'Google Chrome', edge: 'Microsoft Edge',
    brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi', chromium: 'Chromium', whale: 'Naver Whale',
  };

  const TEMPLATES = [
    ['%(title)s', 'Title'],
    ['%(uploader)s - %(title)s', 'Channel – Title'],
    ['%(title)s [%(id)s]', 'Title [ID]'],
    ['%(upload_date>%Y-%m-%d)s - %(title)s', 'Date – Title'],
    ['%(uploader)s/%(title)s', 'Channel folder / Title'],
  ];

  const PALETTES = [
    ['#2563EB', '#06B6D4', '#93C5FD'],
    ['#FF7A3D', '#8E5CF7', '#FF3D7F'],
    ['#E85DA8', '#6C6CF0', '#A78BFA'],
    ['#0EA5A0', '#2563EB', '#5EEAD4'],
    ['#F59E0B', '#EF4444', '#FB7185'],
    ['#8B5CF6', '#EC4899', '#F0ABFC'],
  ];

  const LIMITS = { max_concurrent: [1, 6], fragments: [1, 16], retries: [0, 100] };

  // ======================================================================
  // theme
  // ======================================================================

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => S.settings.theme === 'dark' || (S.settings.theme === 'system' && darkQuery.matches);
  let themeTimer = null;

  function applyTheme(animate = false, tellPython = true) {
    const root = document.documentElement;
    if (animate) {
      root.classList.add('theming');
      clearTimeout(themeTimer);
      themeTimer = setTimeout(() => root.classList.remove('theming'), 450);
    }
    root.dataset.theme = isDark() ? 'dark' : 'light';
    root.dataset.accent = S.settings.accent || 'violet';
    $$('#theme-switch button').forEach((b) => {
      const on = b.dataset.value === S.settings.theme;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    if (tellPython) {
      const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
      call('window_theme', isDark(), bg, isDark() ? '#F3F2F9' : '#17152B');
    }
  }

  darkQuery.addEventListener('change', () => { if (S.settings.theme === 'system') applyTheme(true); });

  // ======================================================================
  // toasts, modals, menus
  // ======================================================================

  function toast({ kind = 'info', title, text = '', actions = [], timeout = 6000, iconName, onClose } = {}) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    const ic = iconName || (kind === 'success' ? 'check' : kind === 'error' ? 'alert' : 'info');
    el.innerHTML = `
      <div class="t-icon">${icon(ic)}</div>
      <div class="t-body">
        <div class="t-title">${esc(title)}</div>
        ${text ? `<div class="t-text">${esc(text)}</div>` : ''}
        ${actions.length ? `<div class="t-actions">${actions.map((a, i) => `<button class="btn btn-sm ${i === 0 ? 'btn-ink' : 'btn-soft'}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}
      </div>
      <button class="icon-btn t-close" title="Dismiss">${icon('x')}</button>`;
    let timer = null;
    const close = (instant = false) => {
      if (el.classList.contains('out')) return;
      clearTimeout(timer);
      el.classList.add('out');
      if (onClose) onClose();
      if (instant === true) el.remove(); else setTimeout(() => el.remove(), 260);
    };
    el.querySelector('.t-close').addEventListener('click', close);
    el.querySelectorAll('.t-actions button').forEach((b) => b.addEventListener('click', () => {
      const action = actions[Number(b.dataset.i)];
      close();
      if (action && action.run) action.run();
    }));
    const box = $('#toasts');
    box.appendChild(el);
    const open = $$('.toast:not(.out)', box);
    if (open.length > 4) open[0].querySelector('.t-close').click();
    if (timeout) {
      timer = setTimeout(close, timeout);
      el.addEventListener('mouseenter', () => clearTimeout(timer));
      el.addEventListener('mouseleave', () => { timer = setTimeout(close, 2500); });
    }
    return close;
  }

  function modal({ title, text = '', html = '', iconName = 'info', danger = false, wide = false, actions = [{ label: 'OK', value: true, kind: 'ink' }] }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'backdrop';
      const kinds = { ink: 'btn-ink', danger: 'btn-danger', grad: 'btn-grad', soft: 'btn-soft', ghost: 'btn-ghost' };
      wrap.innerHTML = `
        <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
          <div class="m-icon ${danger ? 'danger' : ''}">${icon(iconName)}</div>
          <h2>${esc(title)}</h2>
          ${text ? `<p>${esc(text)}</p>` : ''}
          ${html}
          <div class="m-actions">${actions.map((a, i) => `<button class="btn ${kinds[a.kind] || 'btn-soft'}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>
        </div>`;
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
      const finish = (value) => {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(value);
      };
      document.addEventListener('keydown', onKey, true);
      wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) finish(null); });
      wrap.querySelectorAll('.m-actions button').forEach((b) => b.addEventListener('click', () => finish(actions[Number(b.dataset.i)].value)));
      $('#modal-root').appendChild(wrap);
      const primary = wrap.querySelector('.m-actions .btn-ink, .m-actions .btn-danger, .m-actions .btn-grad');
      if (primary) primary.focus();
    });
  }

  let menuCleanup = null;

  function closeMenu() {
    if (menuCleanup) { menuCleanup(); menuCleanup = null; }
  }

  function openMenu(x, y, items) {
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = items.map((it, i) => (it === '-' ? '<hr>' : `
      <button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}>
        ${icon(it.icon || 'dot')}<span>${esc(it.label)}</span>${it.kb ? `<span class="kb">${esc(it.kb)}</span>` : ''}
      </button>`)).join('');
    $('#menu-root').appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${y + rect.height > window.innerHeight - 8 ? Math.max(8, y - rect.height) : y}px`;
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b || b.disabled) return;
      const item = items[Number(b.dataset.i)];
      closeMenu();
      if (item.run) item.run();
    });
    const outside = (e) => { if (!menu.contains(e.target)) closeMenu(); };
    const onKey = (e) => { if (e.key === 'Escape') closeMenu(); };
    setTimeout(() => {
      document.addEventListener('mousedown', outside, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', closeMenu);
      $('#main').addEventListener('scroll', closeMenu, { passive: true });
    }, 0);
    menuCleanup = () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', closeMenu);
      $('#main').removeEventListener('scroll', closeMenu);
      menu.remove();
    };
  }

  function menuAt(el, items) {
    const r = el.getBoundingClientRect();
    openMenu(r.right - 210, r.bottom + 6, items);
  }

  function flashButton(btn, label) {
    if (!btn) return;
    const old = btn.innerHTML;
    btn.classList.add('done-flash');
    btn.innerHTML = `${icon('check')} ${esc(label)}`;
    setTimeout(() => { btn.classList.remove('done-flash'); btn.innerHTML = old; }, 1300);
  }

  async function copyText(text, title = 'Copied') {
    const r = await call('write_clipboard', text);
    if (r.error) toast({ kind: 'error', title: "Couldn't copy", text: r.error });
    else toast({ kind: 'success', title, text, iconName: 'copy', timeout: 3500 });
  }

  // ======================================================================
  // navigation
  // ======================================================================

  function go(view) {
    if (!VIEWS.includes(view)) return;
    const changed = S.view !== view;
    S.view = view;
    VIEWS.forEach((v) => { $(`#view-${v}`).hidden = v !== view; });
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    closeMenu();
    if (view === 'home') {
      if (!$('#view-home').dataset.ready) renderHome();
      else {
        updateTiles();
        renderNow();
        if (S.res.state === 'idle') renderResult();
      }
    } else if (view === 'queue') {
      S.queueSig = '';
      renderQueue();
    } else if (view === 'history') {
      renderHistory();
      loadHistory();
    } else if (view === 'settings') {
      renderSettings();
      refreshComponents();
    }
    if (changed) {
      $('#main').scrollTop = 0;
      const el = $(`#view-${view}`);
      el.style.animation = 'none';
      void el.offsetHeight;
      el.style.animation = '';
    }
  }

  function updateBadge() {
    const n = S.jobs.filter((j) => ACTIVE.has(j.status) || j.status === 'queued').length;
    const badge = $('#queue-badge');
    badge.hidden = n === 0;
    badge.textContent = n;
  }

  function renderStorage() {
    const el = $('#side-storage');
    const d = S.disk || {};
    if (d.free == null) { el.hidden = true; return; }
    const used = d.total ? clamp(1 - d.free / d.total, 0, 1) : 0;
    el.hidden = false;
    el.innerHTML = `
      <div class="label">Free space</div>
      <div class="value">${fmtBytes(d.free)} <span class="faint">of ${fmtBytes(d.total)}</span></div>
      <div class="bar"><i style="width:${Math.round(used * 100)}%"></i></div>`;
  }

  // ======================================================================
  // home
  // ======================================================================

  function renderHome() {
    const el = $('#view-home');
    el.dataset.ready = '1';
    el.innerHTML = `
      <header class="page-head">
        <div>
          <div class="eyebrow">${esc(greeting())}</div>
          <h1 class="display">New download</h1>
        </div>
        <div class="head-actions">
          <button class="btn btn-line" data-action="open-folder" title="Open your download folder (Ctrl+O)">${icon('folder')} Open folder</button>
        </div>
      </header>

      <section class="hero">
        <div class="hero-rings"></div>
        <div class="omni">
          ${icon('search')}
          <input id="omni" type="text" placeholder="Paste a link, or type to search YouTube" autocomplete="off" spellcheck="false" aria-label="Link or search">
          <button class="icon-btn omni-clear" data-action="clear-omni" title="Clear (Esc)" hidden>${icon('x')}</button>
          <button class="omni-paste" data-action="paste" title="Paste from clipboard (Ctrl+V)">${icon('clipboard')}<span>Paste</span></button>
          <button class="omni-go" data-action="go" title="Look it up (Enter)">${icon('arrowRight')}</button>
        </div>
        <div class="hero-foot">
          <span>Works with</span>
          ${['YouTube', 'TikTok', 'Instagram', 'X', 'Twitch', 'SoundCloud', 'Vimeo', 'Reddit'].map((s) => `<span class="site">${s}</span>`).join('')}
          <span>and 1,800+ more</span>
        </div>
      </section>

      <section class="stats" id="tiles"></section>

      <section class="block">
        <div class="block-head">
          <h2>Presets</h2>
          <button class="link" data-action="settings-section" data-section="quality-card">Defaults ${icon('chevronRight')}</button>
        </div>
        <div class="presets" id="presets"></div>
      </section>

      <section class="result" id="result"></section>

      <section class="block" id="now-block" hidden>
        <div class="block-head">
          <h2>Downloading now</h2>
          <button class="link" data-action="nav" data-view="queue">Open queue ${icon('chevronRight')}</button>
        </div>
        <div class="strip" id="now-strip"></div>
      </section>`;

    const input = $('#omni');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.ctrlKey) quickDownload(); else lookUp();
      } else if (e.key === 'Escape') {
        if (input.value) { input.value = ''; onOmniInput(); } else input.blur();
      }
    });
    input.addEventListener('input', onOmniInput);
    input.addEventListener('paste', () => setTimeout(() => { onOmniInput(); if (hasUrl(input.value)) lookUp(); }, 0));
    renderPresets();
    updateTiles();
    renderResult();
    renderNow();
  }

  function onOmniInput() {
    const input = $('#omni');
    if (!input) return;
    const clear = $('.omni-clear');
    if (clear) clear.hidden = !input.value;
    if (!input.value.trim() && S.res.state !== 'idle') {
      S.seq++;
      S.res = { state: 'idle' };
      renderResult();
    }
  }

  function setOmni(text) {
    if (!$('#omni')) renderHome();
    const input = $('#omni');
    input.value = text;
    onOmniInput();
  }

  function focusOmni() {
    if (S.view !== 'home') go('home');
    const input = $('#omni');
    if (input) { input.focus(); input.select(); }
  }

  function clearOmni() {
    const input = $('#omni');
    if (input) input.value = '';
    S.seq++;
    S.res = { state: 'idle' };
    onOmniInput();
    renderResult();
  }

  function updateTiles() {
    const el = $('#tiles');
    if (!el) return;
    const st = S.stats || {};
    // Live speed while downloading; otherwise the last download's average.
    let shownSpeed = null;
    let speedLabel = 'download speed';
    if (st.active) {
      shownSpeed = st.speed;
      speedLabel = st.progress != null ? `speed · ${Math.round(st.progress)}% done` : 'speed';
    } else if (st.last_speed) {
      shownSpeed = st.last_speed;
      speedLabel = 'avg speed · last download';
    }
    const [speedValue, speedUnit] = shownSpeed ? bytesParts(shownSpeed) : ['—', ''];
    const stats = [
      { value: String(st.active || 0), unit: '', label: st.queued ? `downloading · ${st.queued} waiting` : 'downloading' },
      { value: String(st.today || 0), unit: '', label: st.today_bytes ? `saved today · ${fmtBytes(st.today_bytes)}` : 'saved today' },
      { value: speedValue, unit: speedUnit ? `${speedUnit}/s` : '', label: speedLabel },
      { value: String(st.total || 0), unit: '', label: st.total_bytes ? `in your library · ${fmtBytes(st.total_bytes)}` : 'in your library' },
    ];
    el.innerHTML = stats.map((t) => `
      <div class="stat">
        <div class="stat-value">${esc(t.value)}${t.unit ? `<small>${esc(t.unit)}</small>` : ''}</div>
        <div class="stat-label">${esc(t.label)}</div>
      </div>`).join('');
  }

  function presetSub(p) {
    const s = S.settings;
    if (p.id === 'mp3') return `${s.audio_quality} kbps`;
    if (p.id === 'audio') return 'no re-encoding';
    if (p.id === 'best') return `highest · ${s.container.toUpperCase()}`;
    return s.container.toUpperCase();
  }

  function renderPresets() {
    const el = $('#presets');
    if (!el) return;
    el.innerHTML = PRESETS.map((p) => `
      <button class="preset ${S.settings.preset === p.id ? 'on' : ''}" data-action="preset" data-id="${p.id}" title="Use ${esc(p.label)} for new downloads">
        <span class="p-icon">${icon(p.icon)}</span>
        <span>${esc(p.label)}</span>
        <span class="p-sub">${esc(presetSub(p))}</span>
      </button>`).join('');
  }

  const presetById = (id) => PRESETS.find((p) => p.id === id) || PRESETS[2];

  // ----- look-ups -----

  async function lookUp(text, playlist = false) {
    text = String(text ?? $('#omni')?.value ?? '').trim();
    if (!text) { focusOmni(); return; }
    if (S.view !== 'home') go('home');
    const seq = ++S.seq;
    S.res = { state: 'loading', text };
    renderResult();
    revealResult();
    const r = await call('inspect', text, playlist);
    if (seq !== S.seq) return;
    if (r.error) {
      S.res = { state: 'error', data: r };
    } else if (r.kind === 'video') {
      initPick(r);
      S.res = { state: 'video', data: r };
    } else if (r.kind === 'playlist') {
      initPlaylistPick(r);
      S.res = { state: 'playlist', data: r };
    } else if (r.kind === 'search') {
      S.res = { state: 'search', data: r };
    } else if (r.kind === 'batch') {
      S.pick = { preset: S.settings.preset };
      S.res = { state: 'batch', data: r };
    } else {
      S.res = { state: 'error', data: { error: 'Unexpected answer from the app.' } };
    }
    renderResult();
  }

  async function quickDownload(text) {
    text = String(text ?? $('#omni')?.value ?? '').trim();
    const urls = extractUrls(text);
    if (!urls.length) { if (text) lookUp(text); else focusOmni(); return; }
    const r = await call('add', urls.map((url) => ({ url })), { preset: S.settings.preset });
    if (r.error) { toast({ kind: 'error', title: "Couldn't add that", text: r.error }); return; }
    toast({ kind: 'success', iconName: 'download', title: urls.length > 1 ? `${urls.length} downloads added` : 'Download added', text: `Using the ${presetById(S.settings.preset).label} preset.`, timeout: 3500 });
    clearOmni();
    forcePoll();
  }

  async function pasteAndLookUp() {
    const r = await call('read_clipboard');
    const text = (r.text || '').trim();
    if (!text) { toast({ title: 'Your clipboard is empty', text: 'Copy a link first, then press Ctrl+V.', timeout: 3000 }); return; }
    if (S.view !== 'home') go('home');
    setOmni(text);
    lookUp(text);
  }

  // ----- result area -----

  function renderResult() {
    const el = $('#result');
    if (!el) return;
    const r = S.res;
    if (r.state === 'loading') el.innerHTML = loadingCard(r.text);
    else if (r.state === 'error') el.innerHTML = errorCard(r.data);
    else if (r.state === 'video') { el.innerHTML = videoCard(r.data); bindVideoCard(); }
    else if (r.state === 'playlist') el.innerHTML = playlistCard(r.data);
    else if (r.state === 'search') el.innerHTML = searchView(r.data);
    else if (r.state === 'batch') el.innerHTML = batchCard(r.data);
    else el.innerHTML = idleView();
  }

  function revealResult() {
    const el = $('#result');
    const main = $('#main');
    if (!el || !main) return;
    const top = el.getBoundingClientRect().top;
    if (top > window.innerHeight - 260) main.scrollTo({ top: main.scrollTop + top - 24, behavior: 'smooth' });
  }

  function needsSetup() {
    const c = S.components;
    return !!(c && c.windows && (!c.ffmpeg.installed || !c.js.installed));
  }

  function idleView() {
    const tip = (S.stats.total || 0) === 0 && !S.jobs.length
      ? `<p class="tip">${icon('info', 'ic-sm')}<span>Tip: press <kbd>Ctrl</kbd> <kbd>V</kbd> anywhere in the app to paste a link, or drag links from your browser onto the window.</span></p>`
      : '';
    return `<div id="setup-slot">${needsSetup() ? setupCard() : ''}</div>${tip}`;
  }

  function taskRow(name, title, desc, iconName, installed) {
    const task = (S.components.tasks || {})[name] || {};
    let control;
    if (task.state === 'running') {
      const pct = Math.round((task.progress || 0) * 100);
      const label = task.total && task.progress < 1 ? `Downloading · ${pct}%` : (task.message || 'Working…');
      control = `<div style="width:200px"><div class="s-text nowrap" style="margin-bottom:6px">${esc(label)}</div><div class="bar ${task.total && task.progress < 1 ? '' : 'indeterminate'}"><i style="width:${pct}%"></i></div></div>`;
    } else if (installed) {
      control = `<span class="ok-badge">${icon('check', 'ic-sm')} Ready</span>`;
    } else {
      control = `<button class="btn btn-ink btn-sm" data-action="component" data-name="${name}" data-op="install">${icon('download')} Install</button>`;
    }
    return `
      <div class="setup-row">
        <div class="s-icon">${icon(iconName)}</div>
        <div class="grow"><div class="s-title">${esc(title)}</div><div class="s-text">${esc(task.state === 'error' ? task.message : desc)}</div></div>
        ${control}
      </div>`;
  }

  function setupCard() {
    const c = S.components;
    return `
      <div class="card setup" style="margin-bottom:18px">
        <h3>Finish setting up</h3>
        <p>Two free helpers make every download work. Each installs with one click.</p>
        ${taskRow('ffmpeg', 'ffmpeg', 'Merges HD video with its sound, converts audio, trims clips. ~90 MB download.', 'film', c.ffmpeg.installed)}
        ${taskRow('deno', 'YouTube helper (Deno)', 'Lets yt-dlp unlock every YouTube quality. ~40 MB download.', 'bolt', c.js.installed)}
      </div>`;
  }

  function loadingCard(text) {
    const searching = !hasUrl(text);
    const chips = [64, 92, 84, 70, 78].map((w) => `<span class="skeleton" style="width:${w}px;height:36px;border-radius:99px"></span>`).join('');
    return `
      <div class="card preview" aria-busy="true">
        <div>
          <div class="thumb skeleton"></div>
          <div class="pv-side-meta">
            <span class="skeleton" style="width:96px;height:30px;border-radius:99px"></span>
            <span class="skeleton" style="width:72px;height:30px;border-radius:99px"></span>
          </div>
        </div>
        <div>
          <div class="skeleton" style="height:26px;width:88%"></div>
          <div class="skeleton" style="height:26px;width:52%;margin-top:10px"></div>
          <div class="skeleton" style="height:15px;width:38%;margin-top:16px"></div>
          <div class="chips" style="margin-top:28px">${chips}</div>
          <div class="loading-line"><span class="spinner"></span>${searching ? `Searching YouTube for “${esc(text)}”…` : 'Fetching details and available qualities…'}</div>
        </div>
      </div>`;
  }

  function errorCard(d) {
    const cookieHint = /cookie|sign in|age-restricted|account/i.test(d.hint || '');
    const helperHint = /deno|youtube helper/i.test(d.hint || '');
    return `
      <div class="card err">
        <div class="err-icon">${icon('alert')}</div>
        <div class="grow">
          <h3>Couldn't load that</h3>
          <p class="selectable">${esc(d.error)}</p>
          ${d.hint ? `<div class="hint">${esc(d.hint)}</div>` : ''}
          <div class="pv-actions" style="justify-content:flex-start;margin-top:16px">
            <button class="btn btn-ink btn-sm" data-action="go">${icon('retry')} Try again</button>
            ${cookieHint ? `<button class="btn btn-soft btn-sm" data-action="nav" data-view="settings">${icon('cookie')} Cookie settings</button>` : ''}
            ${helperHint ? `<button class="btn btn-soft btn-sm" data-action="component" data-name="deno" data-op="install">${icon('download')} Install YouTube helper</button>` : ''}
            ${d.url ? `<button class="btn btn-ghost btn-sm" data-action="add-anyway">${icon('download')} Try downloading anyway</button>` : ''}
          </div>
        </div>
      </div>`;
  }

  function thumbHtml(src, duration, site) {
    return `
      <div class="thumb">
        ${src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()">` : `<div class="noimg">${icon('film')}</div>`}
        ${site ? `<span class="badge-site">${esc(site)}</span>` : ''}
        ${duration ? `<span class="badge-dur">${fmtDur(duration)}</span>` : ''}
      </div>`;
  }

  // ----- single video -----

  function initPick(d) {
    const preset = presetById(S.settings.preset);
    const mode = d.has_video ? preset.mode : 'audio';
    let quality = 'best';
    const quals = d.qualities || [];
    if (preset.quality && preset.quality !== 'best' && quals.length) {
      const target = Number(preset.quality);
      const fit = quals.find((q) => q.res <= target);
      quality = fit ? (fit === quals[0] ? 'best' : fit.value) : quals[quals.length - 1].value;
    }
    S.pick = {
      mode,
      quality,
      container: S.settings.container,
      audio_format: preset.audio_format || S.settings.audio_format,
      audio_quality: S.settings.audio_quality,
      panel: null,
      trim: false,
      exact: false,
      start: 0,
      end: d.duration || null,
      subtitles: null,
      sub_langs: null,
      sponsorblock: null,
      name: '',
      folder: '',
    };
  }

  const effectiveSubs = (p) => p.subtitles || S.settings.subtitles;
  const effectiveSponsor = (p) => p.sponsorblock || S.settings.sponsorblock;

  function estimateSize(d, p) {
    let size = null;
    if (p.mode === 'audio') {
      if (d.duration && ['mp3', 'm4a', 'opus'].includes(p.audio_format)) size = d.duration * Number(p.audio_quality) * 125;
      else if (d.duration && p.audio_format === 'flac') size = d.duration * 110000;
      else if (d.duration && p.audio_format === 'wav') size = d.duration * 176400;
      else size = d.audio_size;
    } else {
      const quals = d.qualities || [];
      const q = p.quality === 'best' ? quals[0] : quals.find((x) => x.value === p.quality);
      size = q ? q.size : null;
    }
    if (size && p.trim && d.duration) {
      const length = Math.max(1, (p.end ?? d.duration) - (p.start || 0));
      size = size * (length / d.duration);
    }
    return size;
  }

  const seg = (key, value, options) => `<div class="seg">${options.map(([v, label, ic]) => `<button class="${value === v ? 'on' : ''}" data-action="pick" data-key="${key}" data-value="${v}">${ic ? icon(ic) : ''}${esc(label)}</button>`).join('')}</div>`;
  const pickChip = (key, value, label, on, sub = '', extra = '') => `<button class="chip ${on ? 'on' : ''} ${extra}" data-action="pick" data-key="${key}" data-value="${esc(value)}">${label}${sub ? ` <span class="sub">${sub}</span>` : ''}</button>`;
  const tool = (panel, ic, label, active, open) => `<button class="tool ${active ? 'active' : ''} ${open ? 'open' : ''}" data-action="panel" data-panel="${panel}">${icon(ic)} ${esc(label)}${active ? '<span class="tdot"></span>' : ''}</button>`;

  function videoQualityGroup(d, p) {
    const quals = d.qualities || [];
    const chips = [pickChip('quality', 'best', `${icon('sparkles')} Best`, p.quality === 'best')];
    quals.forEach((q) => chips.push(pickChip('quality', q.value, esc(q.label) + (q.hdr ? ' <span class="sub">HDR</span>' : ''), p.quality === q.value, q.size ? fmtBytes(q.size) : '')));
    return `
      <div class="pv-group"><div class="pv-label">Quality</div><div class="chips">${chips.join('')}</div></div>
      <div class="pv-group"><div class="pv-label">Format</div><div class="chips">${['mp4', 'mkv', 'webm'].map((c) => pickChip('container', c, c.toUpperCase(), p.container === c)).join('')}</div></div>`;
  }

  function audioGroup(p) {
    const lossy = ['mp3', 'm4a', 'opus'].includes(p.audio_format);
    return `
      <div class="pv-group"><div class="pv-label">Audio format</div><div class="chips">${AUDIO_FORMATS.map(([v, l]) => pickChip('audio_format', v, l, p.audio_format === v)).join('')}</div></div>
      ${lossy ? `<div class="pv-group"><div class="pv-label">Bitrate</div><div class="chips">${BITRATES.map((b) => pickChip('audio_quality', b, `${b} kbps`, p.audio_quality === b)).join('')}</div></div>` : ''}`;
  }

  function installNotice(name, text) {
    const task = ((S.components || {}).tasks || {})[name] || {};
    if (task.state === 'running') {
      const pct = Math.round((task.progress || 0) * 100);
      return `<div class="notice">${icon('download')}<div class="grow">${esc(task.message || 'Installing…')} ${task.total ? `${pct}%` : ''}<div class="bar ${task.total ? '' : 'indeterminate'}"><i style="width:${pct}%"></i></div></div></div>`;
    }
    return `<div class="notice warn">${icon('alert')}<div class="grow">${esc(text)}</div><button class="btn btn-soft btn-sm" data-action="component" data-name="${name}" data-op="install">Install</button></div>`;
  }

  function notices(d, p) {
    const c = S.components;
    const out = [];
    if (d.playlist_available) {
      out.push(`<div class="notice">${icon('list')}<div class="grow">This video is part of a playlist.</div><button class="btn btn-soft btn-sm" data-action="load-playlist">Get the whole playlist</button></div>`);
    }
    if (d.is_youtube && c && c.windows && !c.js.installed) {
      out.push(installNotice('deno', 'Some YouTube qualities need the free YouTube helper.'));
    } else if (d.js_missing && c && c.js.installed) {
      out.push(`<div class="notice">${icon('check')}<div class="grow">The YouTube helper is ready. Look this link up again to see every quality.</div><button class="btn btn-soft btn-sm" data-action="go">Reload</button></div>`);
    } else if (d.js_missing) {
      out.push(`<div class="notice warn">${icon('alert')}<div class="grow">yt-dlp couldn't find a JavaScript runtime, so some formats may be missing.</div></div>`);
    }
    const needsFfmpeg = p.mode === 'audio' || p.trim || (d.qualities || []).length > 1;
    if (c && c.windows && !c.ffmpeg.installed && needsFfmpeg) {
      out.push(installNotice('ffmpeg', "ffmpeg isn't installed. It's needed to merge HD video with sound and to convert audio."));
    }
    if (d.live) {
      out.push(`<div class="notice">${icon('info')}<div class="grow">This is a live stream. It records until the stream ends or you stop it.</div></div>`);
    }
    return out.join('');
  }

  function panelHtml(d, p) {
    if (p.panel === 'trim') {
      const dur = d.duration;
      return `
        <div class="panel">
          <div class="panel-row">
            <button class="switch ${p.trim ? 'on' : ''}" data-action="trim-toggle" role="switch" aria-checked="${p.trim}"></button>
            <div class="grow"><b>Only download part of it</b><div class="s-desc muted">Drag the handles or type times like 1:30 or 1:02:03.</div></div>
          </div>
          ${dur ? `
          <div class="range" id="trim-range">
            <div class="range-track"><div class="range-fill" id="trim-fill"></div></div>
            <input type="range" id="trim-a" min="0" max="${Math.floor(dur)}" step="1" value="${Math.floor(p.start || 0)}" aria-label="Clip start">
            <input type="range" id="trim-b" min="0" max="${Math.floor(dur)}" step="1" value="${Math.floor(p.end ?? dur)}" aria-label="Clip end">
          </div>` : ''}
          <div class="panel-row">
            <span class="muted">From</span><input class="time-input" id="trim-start" value="${fmtDur(p.start || 0)}">
            <span class="muted">to</span><input class="time-input" id="trim-end" value="${p.end != null ? fmtDur(p.end) : ''}" placeholder="end">
            <span class="grow"></span><span class="pv-size" id="trim-len"></span>
          </div>
          <div class="panel-row">
            <button class="switch ${p.exact ? 'on' : ''}" data-action="exact-toggle" role="switch" aria-checked="${p.exact}"></button>
            <div class="grow"><b>Exact cut</b><div class="s-desc muted">Re-encodes the clip so it starts on the exact frame. Much slower, especially in 4K. When off, a clip that doesn't start at 0:00 may begin a second or two early.</div></div>
          </div>
        </div>`;
    }
    if (p.panel === 'subs') {
      const mode = effectiveSubs(p);
      const langs = new Set((p.sub_langs || S.settings.sub_langs || 'en').split(',').map((s) => s.trim()).filter(Boolean));
      const available = [...new Set([...(d.subtitles || []), ...(d.auto_subtitles || [])])].slice(0, 40);
      const autoSet = new Set(d.auto_subtitles || []);
      const options = p.mode === 'audio'
        ? [['off', 'Off'], ['file', 'Save as file']]
        : [['off', 'Off'], ['embed', 'Embed'], ['file', 'Save file'], ['both', 'Both']];
      return `
        <div class="panel">
          <div class="panel-row">${seg('subtitles', mode === 'both' && p.mode === 'audio' ? 'file' : mode, options)}</div>
          ${mode !== 'off' ? `
          <div class="panel-row">
            ${available.length
              ? `<div class="chips">${available.map((l) => `<button class="chip small ${langs.has(l) ? 'on' : ''}" data-action="sub-lang" data-lang="${esc(l)}">${esc(l)}${autoSet.has(l) && !(d.subtitles || []).includes(l) ? ' <span class="sub">auto</span>' : ''}</button>`).join('')}</div>`
              : `<span class="muted">No subtitles were listed for this video. Your default languages (${esc([...langs].join(', '))}) will be tried.</span>`}
          </div>` : ''}
          <div class="panel-note">${p.mode === 'audio' ? 'Subtitles are saved as .srt files next to the audio.' : 'Embedding works with MP4 and MKV.'} ${d.auto_count ? `${d.auto_count} auto-generated languages are available.` : ''}</div>
        </div>`;
    }
    if (p.panel === 'sponsor') {
      return `
        <div class="panel">
          <div class="panel-row">${seg('sponsorblock', effectiveSponsor(p), [['off', 'Off'], ['remove', 'Cut them out'], ['mark', 'Mark as chapters']])}</div>
          <div class="panel-note">Uses the community SponsorBlock database for: ${esc((S.settings.sponsor_categories || []).map((c) => CATEGORY_LABELS[c] || c).join(', ') || 'nothing yet')}. Change categories in Settings.</div>
        </div>`;
    }
    if (p.panel === 'save') {
      return `
        <div class="panel">
          <div class="panel-row"><input class="field wide" id="pick-name" maxlength="180" placeholder="${esc(d.title)}" value="${esc(p.name)}" aria-label="File name"></div>
          <div class="panel-row">
            <div class="path-box grow">${icon('folder')}<span class="p" title="${esc(p.folder || S.settings.folder)}">${esc(shortPath(p.folder || S.settings.folder))}</span></div>
            <button class="btn btn-soft btn-sm" data-action="pick-job-folder">Change</button>
            ${p.folder ? `<button class="btn btn-ghost btn-sm" data-action="reset-job-folder">Reset</button>` : ''}
          </div>
        </div>`;
    }
    return '';
  }

  function videoCard(d) {
    const p = S.pick;
    const size = estimateSize(d, p);
    const meta = [d.uploader, d.upload_date ? fmtDate(d.upload_date) : null, d.duration ? fmtDur(d.duration) : null].filter(Boolean);
    const subsOn = effectiveSubs(p) !== 'off';
    const sbOn = effectiveSponsor(p) !== 'off';
    return `
      <article class="card preview">
        <div>
          ${thumbHtml(d.thumbnail, d.duration, d.site)}
          <div class="pv-side-meta">
            ${d.view_count != null ? `<span class="stat-pill">${icon('eye')} ${fmtCount(d.view_count)} views</span>` : ''}
            ${d.like_count != null ? `<span class="stat-pill">${icon('heart')} ${fmtCount(d.like_count)}</span>` : ''}
            ${d.chapters ? `<span class="stat-pill">${icon('list')} ${d.chapters} chapters</span>` : ''}
            ${(d.subtitles || []).length || d.auto_count ? `<span class="stat-pill">${icon('cc')} Subtitles</span>` : ''}
            ${d.live ? `<span class="stat-pill" style="color:var(--danger)">● Live</span>` : ''}
          </div>
        </div>
        <div class="pv-body">
          <h2 class="pv-title" title="${esc(d.title)}">${esc(d.title)}</h2>
          <div class="pv-meta">${meta.map(esc).join('<span class="dot">•</span>')}</div>
          <div class="pv-row">
            ${d.has_video ? seg('mode', p.mode, [['video', 'Video', 'film'], ['audio', 'Audio only', 'music']]) : `<div class="seg"><button class="on">${icon('music')} Audio</button></div>`}
            <div class="pv-size" id="pv-size">${size ? `≈ ${fmtBytes(size)}` : ''}</div>
          </div>
          ${p.mode === 'audio' ? audioGroup(p) : videoQualityGroup(d, p)}
          <div id="pv-notices">${notices(d, p)}</div>
          <div class="pv-tools">
            ${tool('trim', 'scissors', 'Trim', p.trim, p.panel === 'trim')}
            ${tool('subs', 'cc', 'Subtitles', subsOn, p.panel === 'subs')}
            ${d.is_youtube ? tool('sponsor', 'shield', 'SponsorBlock', sbOn, p.panel === 'sponsor') : ''}
            ${tool('save', 'edit', 'Name & folder', !!(p.name || p.folder), p.panel === 'save')}
          </div>
          ${panelHtml(d, p)}
          <div class="pv-actions">
            <button class="btn btn-ghost" data-action="copy-command" title="Copy the equivalent yt-dlp command">${icon('terminal')} Copy command</button>
            <div class="spacer"></div>
            <button class="btn btn-ink btn-lg" data-action="download" title="Download (Ctrl+D)">${icon('download')} Download</button>
          </div>
        </div>
      </article>`;
  }

  function paintTrim() {
    const d = S.res.data;
    const p = S.pick;
    if (!d || !p) return;
    const dur = d.duration;
    const fill = $('#trim-fill');
    if (fill && dur) {
      const a = (p.start || 0) / dur * 100;
      const b = (p.end ?? dur) / dur * 100;
      fill.style.left = `${a}%`;
      fill.style.width = `${Math.max(0, b - a)}%`;
      fill.style.opacity = p.trim ? '1' : '.35';
    }
    const len = $('#trim-len');
    if (len) {
      const end = p.end ?? dur;
      len.textContent = end != null ? `Clip length ${fmtDur(Math.max(0, end - (p.start || 0)))}` : '';
    }
    const sw = $('[data-action="trim-toggle"]');
    if (sw) { sw.classList.toggle('on', p.trim); sw.setAttribute('aria-checked', String(p.trim)); }
    const trimTool = $('.tool[data-panel="trim"]');
    if (trimTool) trimTool.classList.toggle('active', p.trim);
    const sizeEl = $('#pv-size');
    if (sizeEl) { const s = estimateSize(d, p); sizeEl.textContent = s ? `≈ ${fmtBytes(s)}` : ''; }
  }

  function bindVideoCard() {
    const p = S.pick;
    const d = S.res.data;
    const a = $('#trim-a');
    const b = $('#trim-b');
    if (a && b) {
      const sync = (moved) => {
        let s = Number(a.value);
        let e = Number(b.value);
        if (s > e - 1) {
          if (moved === 'a') { s = Math.max(0, e - 1); a.value = s; } else { e = Math.min(Number(b.max), s + 1); b.value = e; }
        }
        p.start = s;
        p.end = e;
        p.trim = true;
        const st = $('#trim-start');
        const en = $('#trim-end');
        if (st) st.value = fmtDur(s);
        if (en) en.value = fmtDur(e);
        paintTrim();
      };
      a.addEventListener('input', () => sync('a'));
      b.addEventListener('input', () => sync('b'));
    }
    const commit = (input, which) => {
      if (!input) return;
      input.addEventListener('change', () => {
        let v = parseTime(input.value);
        if (v === null) v = which === 'start' ? 0 : (d.duration ?? null);
        if (Number.isNaN(v)) { input.value = which === 'start' ? fmtDur(p.start) : (p.end != null ? fmtDur(p.end) : ''); toast({ kind: 'error', title: 'Use a time like 1:30 or 1:02:03', timeout: 3000 }); return; }
        if (d.duration) v = clamp(v, 0, d.duration);
        p[which] = v;
        p.trim = true;
        if (p.end != null && p.start >= p.end) {
          if (which === 'start') p.start = Math.max(0, p.end - 1); else p.end = Math.min(d.duration ?? p.start + 1, p.start + 1);
        }
        input.value = v != null ? fmtDur(p[which]) : '';
        if (a) a.value = Math.floor(p.start || 0);
        if (b) b.value = Math.floor(p.end ?? d.duration);
        paintTrim();
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    };
    commit($('#trim-start'), 'start');
    commit($('#trim-end'), 'end');
    const name = $('#pick-name');
    if (name) name.addEventListener('input', () => {
      p.name = name.value;
      const saveTool = $('.tool[data-panel="save"]');
      if (saveTool) saveTool.classList.toggle('active', !!(p.name || p.folder));
    });
    paintTrim();
  }

  function buildRequest(p, d) {
    const req = { mode: p.mode, quality: p.quality, container: p.container, audio_format: p.audio_format, audio_quality: p.audio_quality };
    if (p.trim) {
      if (p.start > 0) req.start = p.start;
      if (p.end != null && (!d || !d.duration || p.end < d.duration - 0.5)) req.end = p.end;
      if (p.exact && p.start > 0) req.exact_cuts = true;
    }
    if (p.subtitles) req.subtitles = p.subtitles;
    if (p.sub_langs) req.sub_langs = p.sub_langs;
    if (p.sponsorblock) req.sponsorblock = p.sponsorblock;
    if (p.name && p.name.trim()) req.name = p.name.trim();
    if (p.folder) req.folder = p.folder;
    return req;
  }

  async function downloadPreview(btn) {
    const d = S.res.data;
    const req = buildRequest(S.pick, d);
    const r = await call('add', [{ url: d.url, title: d.title, thumbnail: d.thumbnail, uploader: d.uploader, duration: d.duration }], req);
    if (r.error) { toast({ kind: 'error', title: "Couldn't start the download", text: r.error }); return; }
    flashButton(btn, 'Added');
    forcePoll();
    setTimeout(() => { if (S.res.data === d) clearOmni(); }, 650);
  }

  // ----- playlists -----

  function initPlaylistPick(d) {
    const preset = presetById(S.settings.preset);
    S.pick = {
      mode: preset.mode,
      quality: preset.quality || 'best',
      container: S.settings.container,
      audio_format: preset.audio_format || S.settings.audio_format,
      audio_quality: S.settings.audio_quality,
      selected: new Set(d.entries.map((e) => e.index)),
    };
  }

  function rangesOf(numbers) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const parts = [];
    for (let i = 0; i < sorted.length; i++) {
      const start = sorted[i];
      let end = start;
      while (i + 1 < sorted.length && sorted[i + 1] === end + 1) { end = sorted[++i]; }
      parts.push(start === end ? `${start}` : `${start}-${end}`);
    }
    return parts.join(',');
  }

  function playlistCount() {
    const d = S.res.data;
    const n = S.pick.selected.size;
    const countEl = $('#pl-count');
    if (countEl) countEl.textContent = `${n} of ${d.entries.length} selected`;
    const btn = $('[data-action="pl-download"]');
    if (btn) {
      btn.disabled = n === 0;
      btn.innerHTML = `${icon('download')} Download ${n === d.entries.length ? 'all ' : ''}${n} ${n === 1 ? 'item' : 'items'}`;
    }
  }

  function playlistCard(d) {
    const p = S.pick;
    const audio = p.mode === 'audio';
    const chips = audio
      ? AUDIO_FORMATS.map(([v, l]) => pickChip('audio_format', v, l, p.audio_format === v, '', 'small')).join('')
      : GENERIC_QUALITIES.map((q) => pickChip('quality', q, q === 'best' ? `${icon('sparkles')} Best` : QUALITY_LABEL[q], p.quality === q, '', 'small')).join('');
    const rows = d.entries.map((e) => {
      const on = p.selected.has(e.index);
      return `
        <div class="pl-item ${on ? '' : 'off'}" data-action="pl-toggle" data-index="${e.index}">
          <span class="check ${on ? 'on' : ''}">${icon('check')}</span>
          <span class="idx">${e.index}</span>
          ${e.thumbnail ? `<img class="pthumb" src="${esc(e.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">` : '<span class="pthumb"></span>'}
          <div style="min-width:0"><div class="ptitle" title="${esc(e.title)}">${esc(e.title)}</div>${e.uploader ? `<div class="pdur">${esc(e.uploader)}</div>` : ''}</div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="pdur">${fmtDur(e.duration)}</span>
            ${e.url ? `<button class="icon-btn" data-action="open-entry" data-url="${esc(e.url)}" title="Open just this one">${icon('eye')}</button>` : ''}
          </div>
        </div>`;
    }).join('');
    return `
      <article class="card" style="overflow:hidden;animation:popIn .35s var(--ease)">
        <div class="pl-head">
          ${thumbHtml(d.thumbnail, null, d.site)}
          <div class="grow">
            <span class="pl-badge">${icon('list', 'ic-sm')} Playlist · ${d.count} items</span>
            <h2 class="pv-title">${esc(d.title)}</h2>
            <div class="pv-meta">${[d.uploader, d.site].filter(Boolean).map(esc).join('<span class="dot">•</span>')}</div>
          </div>
        </div>
        <div class="pl-tools">
          <div class="seg small">${[['video', 'Video', 'film'], ['audio', 'Audio', 'music']].map(([v, l, ic]) => `<button class="${p.mode === v ? 'on' : ''}" data-action="pick" data-key="mode" data-value="${v}">${icon(ic)}${l}</button>`).join('')}</div>
          <div class="chips">${chips}</div>
          <span class="grow"></span>
          <button class="btn btn-ghost btn-sm" data-action="pl-all">Select all</button>
          <button class="btn btn-ghost btn-sm" data-action="pl-none">None</button>
        </div>
        <div class="pl-list">${rows || '<div class="empty-small">This playlist looks empty.</div>'}</div>
        <div class="pl-foot">
          <span class="muted" id="pl-count"></span>
          <span class="grow"></span>
          <button class="btn btn-ghost" data-action="copy-command">${icon('terminal')} Copy command</button>
          <button class="btn btn-ink btn-lg" data-action="pl-download"></button>
        </div>
      </article>`;
  }

  async function downloadPlaylist(btn) {
    const d = S.res.data;
    const p = S.pick;
    if (!p.selected.size) return;
    const req = buildRequest(p, null);
    req.playlist = true;
    if (p.selected.size !== d.entries.length) req.items = rangesOf(p.selected);
    const r = await call('add', [{ url: d.url, title: d.title, thumbnail: d.thumbnail, uploader: d.uploader, count: p.selected.size }], req);
    if (r.error) { toast({ kind: 'error', title: "Couldn't start the playlist", text: r.error }); return; }
    flashButton(btn, 'Added');
    forcePoll();
    setTimeout(() => { if (S.res.data === d) clearOmni(); }, 650);
  }

  // ----- search -----

  function searchView(d) {
    if (!d.results.length) {
      return `<div class="card empty-small"><div class="big-icon">${icon('search')}</div><h3>No results for “${esc(d.query)}”</h3><p>Try different words, or paste a link instead.</p></div>`;
    }
    return `
      <div class="block-head"><h2>Results for “${esc(d.query)}”</h2><span class="muted">${d.results.length} videos · hover a card to download it right away</span></div>
      <div class="results-grid">
        ${d.results.map((r, i) => `
          <div class="rcard" data-action="open-result" data-i="${i}" style="animation-delay:${Math.min(i, 12) * 25}ms" title="${esc(r.title)}">
            <div class="thumb">
              ${r.thumbnail ? `<img src="${esc(r.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : `<div class="noimg">${icon('film')}</div>`}
              ${r.live ? '<span class="badge-site" style="background:#E5484D">LIVE</span>' : ''}
              ${r.duration ? `<span class="badge-dur">${fmtDur(r.duration)}</span>` : ''}
              <button class="quick" data-action="add-result" data-i="${i}" title="Download with the ${esc(presetById(S.settings.preset).label)} preset">${icon('download')}</button>
            </div>
            <div class="rcard-body">
              <div class="rcard-title">${esc(r.title)}</div>
              <div class="rcard-meta">${[r.uploader, r.view_count != null ? `${fmtCount(r.view_count)} views` : null].filter(Boolean).map(esc).join(' • ')}</div>
            </div>
          </div>`).join('')}
      </div>`;
  }

  // ----- batch -----

  function batchCard(d) {
    return `
      <article class="card" style="overflow:hidden;animation:popIn .35s var(--ease)">
        <div class="pl-head">
          <div class="batch-art">${icon('layers')}</div>
          <div class="grow">
            <span class="pl-badge">${icon('link', 'ic-sm')} Several links</span>
            <h2 class="pv-title">${d.urls.length} links ready</h2>
            <div class="pv-meta">They'll all download with the preset you pick here.</div>
          </div>
        </div>
        <div class="pl-tools"><div class="chips">${PRESETS.map((p) => `<button class="chip small ${S.pick.preset === p.id ? 'on' : ''}" data-action="batch-preset" data-id="${p.id}">${icon(p.icon)} ${esc(p.label)}</button>`).join('')}</div></div>
        <div class="batch-list">
          ${d.urls.map((u, i) => `
            <div class="batch-row">
              <span class="bnum">${i + 1}</span>${icon('link', 'ic-sm faint')}
              <span class="burl selectable" title="${esc(u)}">${esc(u)}</span>
              <button class="icon-btn" data-action="batch-remove" data-i="${i}" title="Remove">${icon('x')}</button>
            </div>`).join('')}
        </div>
        <div class="pl-foot">
          <span class="grow"></span>
          <button class="btn btn-ink btn-lg" data-action="batch-download" ${d.urls.length ? '' : 'disabled'}>${icon('download')} Download all ${d.urls.length}</button>
        </div>
      </article>`;
  }

  // ======================================================================
  // download cards (home strip + queue)
  // ======================================================================

  function palette(id) {
    const index = S.jobs.findIndex((j) => j.id === id);
    const p = PALETTES[(index >= 0 ? index : hash(id)) % PALETTES.length];
    return `--c1:${p[0]};--c2:${p[1]};--c3:${p[2]}`;
  }

  function jobSub(j) {
    if (j.playlist) {
      const where = j.item_count ? `Item ${j.item_index || Math.min(j.items_done + 1, j.item_count)} of ${j.item_count}` : 'Playlist';
      return j.current_title ? `${where} · ${j.current_title}` : where;
    }
    return j.uploader || host(j.url);
  }

  function jobStats(j, compact = false) {
    if (j.status === 'downloading' && j.clip) {
      const parts = [];
      if (j.speed) parts.push(`${fmtBytes(j.speed)}/s`);
      if (j.eta != null) parts.push(fmtEta(j.eta));
      if (j.downloaded && (!compact || !parts.length)) parts.push(j.total ? `${fmtBytes(j.downloaded)} of ~${fmtBytes(j.total)}` : `${fmtBytes(j.downloaded)} so far`);
      return parts.join(' · ') || 'Cutting the clip…';
    }
    if (j.status === 'downloading') {
      const parts = [];
      if (j.speed) parts.push(`${fmtBytes(j.speed)}/s`);
      if (j.eta != null) parts.push(fmtEta(j.eta));
      if (j.total && (!compact || !parts.length)) parts.push(`${fmtBytes(j.downloaded)} of ${fmtBytes(j.total)}`);
      return parts.join(' · ') || j.stage;
    }
    if (j.status === 'queued') return 'Waiting for a free slot';
    if (j.status === 'paused') return 'Paused';
    return j.stage || '';
  }

  const unknownProgress = (j) => j.status === 'starting' || (j.status === 'downloading' && j.clip && !j.total);
  const pctText = (j) => (unknownProgress(j) || (j.status === 'queued' && !j.progress) ? '—' : `${Math.floor(j.progress || 0)}%`);

  function cardButtons(j) {
    if (j.status === 'paused') {
      return `<button class="glass-btn" data-action="job" data-op="cancel" data-id="${j.id}" title="Cancel">${icon('x')}</button>
        <button class="white-btn" data-action="job" data-op="resume" data-id="${j.id}" title="Resume">${icon('play')}</button>`;
    }
    return `<button class="glass-btn" data-action="job" data-op="cancel" data-id="${j.id}" title="Cancel">${icon('x')}</button>
      <button class="white-btn" data-action="job" data-op="pause" data-id="${j.id}" title="Pause">${icon('pause')}</button>`;
  }

  function featureCard(j, compact = false) {
    const pct = Math.floor(j.progress || 0);
    const busy = unknownProgress(j) || j.status === 'processing';
    return `
      <article class="fcard ${compact ? 'compact' : ''} ${busy ? 'busy' : ''}" data-id="${j.id}" data-ctx="job" style="${palette(j.id)}">
        <div class="art">${j.thumbnail ? `<img src="${esc(j.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<div class="rings"></div></div>
        <div class="fc-top">
          <span class="glass-pill">${icon(j.mode === 'audio' ? 'music' : j.playlist ? 'list' : 'film')} ${esc(j.label)}</span>
          <span class="grow"></span>
          <button class="glass-btn" data-action="job-menu" data-id="${j.id}" title="More">${icon('more', 'fill')}</button>
        </div>
        <div class="fc-title" title="${esc(j.title)}">${esc(j.title)}</div>
        <div class="fc-sub" data-f="sub">${esc(jobSub(j))}</div>
        <div class="fc-bottom">
          <div class="fc-progress">
            <span class="meter"><i data-f="meter" style="height:${Math.max(14, pct)}%"></i></span>
            <div style="min-width:0">
              <div class="fc-pct" data-f="pct">${pctText(j)}</div>
              <div class="fc-stats" data-f="stats">${esc(jobStats(j, compact))}</div>
            </div>
          </div>
          <div class="fc-actions">${cardButtons(j)}</div>
        </div>
        <div class="fc-bar"><i data-f="bar" style="width:${pct}%"></i></div>
      </article>`;
  }

  function patchCard(el, j) {
    const pct = Math.floor(j.progress || 0);
    const set = (name, value) => { const f = el.querySelector(`[data-f="${name}"]`); if (f && f.textContent !== value) f.textContent = value; };
    set('sub', jobSub(j));
    set('pct', pctText(j));
    set('stats', jobStats(j, el.classList.contains('compact')));
    const meter = el.querySelector('[data-f="meter"]');
    if (meter) meter.style.height = `${Math.max(14, pct)}%`;
    const bar = el.querySelector('[data-f="bar"]');
    if (bar) bar.style.width = `${pct}%`;
    el.classList.toggle('busy', unknownProgress(j) || j.status === 'processing');
  }

  function renderNow() {
    const block = $('#now-block');
    if (!block) return;
    const list = S.jobs.filter((j) => ACTIVE.has(j.status)).concat(S.jobs.filter((j) => j.status === 'queued')).slice(0, 10);
    block.hidden = list.length === 0;
    const strip = $('#now-strip');
    const sig = list.map((j) => `${j.id}~${j.status}~${j.title}~${j.thumbnail}~${j.label}`).join('|');
    if (sig !== S.nowSig) {
      S.nowSig = sig;
      strip.innerHTML = list.map((j) => featureCard(j, true)).join('');
    } else {
      list.forEach((j) => { const el = strip.querySelector(`[data-id="${j.id}"]`); if (el) patchCard(el, j); });
    }
  }

  // ======================================================================
  // queue
  // ======================================================================

  function groupJobs() {
    const jobs = S.jobs;
    const byFinish = (a, b) => (b.finished_at || 0) - (a.finished_at || 0);
    return {
      active: jobs.filter((j) => ACTIVE.has(j.status)),
      waiting: jobs.filter((j) => j.status === 'queued' || j.status === 'paused'),
      failed: jobs.filter((j) => j.status === 'error' || j.status === 'cancelled').sort(byFinish),
      done: jobs.filter((j) => j.status === 'done').sort(byFinish),
    };
  }

  function thumbSmall(j) {
    return j.thumbnail
      ? `<img class="qthumb" src="${esc(j.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<span class=&quot;qthumb ph&quot;></span>'">`
      : `<span class="qthumb ph">${icon(j.mode === 'audio' ? 'music' : 'film')}</span>`;
  }

  function waitingRow(j) {
    const paused = j.status === 'paused';
    return `
      <div class="qrow ${paused ? 'muted' : ''}" data-id="${j.id}" data-ctx="job">
        <span class="check muted">${paused ? icon('pause') : ''}</span>
        ${thumbSmall(j)}
        <div class="qmain">
          <div class="qtitle" title="${esc(j.title)}">${esc(j.title)}</div>
          <div class="qmeta"><span class="tag">${esc(j.label)}</span>${paused ? `Paused${j.progress ? ` at ${Math.floor(j.progress)}%` : ''}` : 'Waiting for a free slot'}</div>
        </div>
        <div class="qacts">
          ${paused
            ? `<button class="btn btn-ink btn-sm" data-action="job" data-op="resume" data-id="${j.id}">${icon('play')} Resume</button>`
            : `<button class="icon-btn" data-action="job" data-op="top" data-id="${j.id}" title="Start this next">${icon('arrowUp')}</button>
               <button class="icon-btn" data-action="job" data-op="pause" data-id="${j.id}" title="Hold">${icon('pause')}</button>`}
          <button class="icon-btn danger" data-action="job" data-op="remove" data-id="${j.id}" title="Remove">${icon('x')}</button>
        </div>
      </div>`;
  }

  function failedRow(j) {
    const cancelled = j.status === 'cancelled';
    return `
      <div class="qrow muted" data-id="${j.id}" data-ctx="job">
        <span class="check ${cancelled ? 'muted' : 'fail'}">${icon(cancelled ? 'x' : 'alert')}</span>
        ${thumbSmall(j)}
        <div class="qmain">
          <div class="qtitle" title="${esc(j.title)}">${esc(j.title)}</div>
          <div class="qmeta"><span class="tag">${esc(j.label)}</span>${cancelled ? 'Cancelled' : `<span class="err-text">${esc(j.error || 'Failed')}</span>`}</div>
          ${!cancelled && j.hint ? `<div class="qhint">${esc(j.hint)}</div>` : ''}
        </div>
        <div class="qacts">
          <button class="btn btn-soft btn-sm" data-action="job" data-op="retry" data-id="${j.id}">${icon('retry')} Retry</button>
          ${!cancelled ? `<button class="icon-btn" data-action="job-details" data-id="${j.id}" title="Details">${icon('terminal')}</button>` : ''}
          <button class="icon-btn danger" data-action="job" data-op="remove" data-id="${j.id}" title="Remove">${icon('x')}</button>
        </div>
      </div>`;
  }

  function doneRow(j) {
    const extra = [];
    if (j.playlist) extra.push(`${j.items_done} ${j.items_done === 1 ? 'item' : 'items'}`);
    if (j.size) extra.push(fmtBytes(j.size));
    if (j.finished_at) extra.push(fmtTime(j.finished_at));
    return `
      <div class="qrow done" data-id="${j.id}" data-ctx="job">
        <span class="check grad">${icon('check')}</span>
        ${thumbSmall(j)}
        <div class="qmain">
          <div class="qtitle" title="${esc(j.title)}">${esc(j.title)}</div>
          <div class="qmeta"><span class="tag">${esc(j.label)}</span>${esc(extra.join(' · '))}${j.note ? ` · <span class="faint">${esc(j.note)}</span>` : ''}</div>
        </div>
        <div class="qacts">
          ${j.file ? `<button class="icon-btn" data-action="job" data-op="open" data-id="${j.id}" title="Open">${icon('play')}</button>` : ''}
          <button class="icon-btn" data-action="job" data-op="reveal" data-id="${j.id}" title="Show in folder">${icon('folder')}</button>
          <button class="icon-btn" data-action="job-menu" data-id="${j.id}" title="More">${icon('more', 'fill')}</button>
        </div>
      </div>`;
  }

  function renderQueue() {
    if (S.view !== 'queue') return;
    const el = $('#view-queue');
    const g = groupJobs();
    const f = S.queueFilter;
    const sig = `${f}#${S.jobs.map((j) => [j.id, j.status, j.title, j.thumbnail, (j.files || []).length, j.error, j.hint, j.label, j.note].join('~')).join('|')}`;
    if (sig === S.queueSig && el.dataset.ready) {
      g.active.forEach((j) => { const c = el.querySelector(`.fcard[data-id="${j.id}"]`); if (c) patchCard(c, j); });
      return;
    }
    S.queueSig = sig;
    el.dataset.ready = '1';
    const total = S.jobs.length;
    const counts = { all: total, active: g.active.length, waiting: g.waiting.length, done: g.done.length, failed: g.failed.length };
    const filterChip = (key, label) => `<button class="chip ${f === key ? 'on' : ''}" data-action="queue-filter" data-value="${key}">${label}${key === 'all' ? '' : `<span class="count">${counts[key]}</span>`}</button>`;
    const show = (key) => f === 'all' || f === key;
    const anyPaused = g.waiting.some((j) => j.status === 'paused');
    const running = g.active.length + g.waiting.filter((j) => j.status === 'queued').length;
    const sections = [];
    if (show('active') && g.active.length) {
      sections.push(`<section class="qsection"><div class="qsection-title">${icon('download', 'ic-sm')} Downloading</div><div class="fgrid">${g.active.map((j) => featureCard(j)).join('')}</div></section>`);
    }
    if (show('waiting') && g.waiting.length) {
      sections.push(`<section class="qsection"><div class="qsection-title">${icon('layers', 'ic-sm')} Up next</div><div class="qlist">${g.waiting.map(waitingRow).join('')}</div></section>`);
    }
    if (show('failed') && g.failed.length) {
      sections.push(`<section class="qsection"><div class="qsection-title">${icon('alert', 'ic-sm')} Needs attention</div><div class="qlist">${g.failed.map(failedRow).join('')}</div></section>`);
    }
    if (show('done') && g.done.length) {
      sections.push(`<section class="qsection"><div class="qsection-title">${icon('check', 'ic-sm')} Completed (${g.done.length})</div><div class="qlist">${g.done.map(doneRow).join('')}</div></section>`);
    }
    const empty = `
      <div class="card empty-small">
        <div class="big-icon">${icon('layers')}</div>
        <h3>${total ? 'Nothing here' : 'Your queue is empty'}</h3>
        <p>${total ? 'Try another filter.' : 'Paste a link on the Home page and it shows up here.'}</p>
        ${total ? '' : `<button class="btn btn-ink" data-action="focus-omni">${icon('link')} Paste a link</button>`}
      </div>`;
    el.innerHTML = `
      <header class="page-head">
        <div>
          <div class="eyebrow">${g.active.length || g.waiting.length ? [g.active.length ? `${g.active.length} downloading` : '', g.waiting.length ? `${g.waiting.length} up next` : ''].filter(Boolean).join(' · ') : 'Nothing running'}</div>
          <h1 class="display">Your downloads <span class="count">(${total})</span></h1>
        </div>
        <div class="head-actions">
          ${running ? `<button class="btn btn-line" data-action="queue-all" data-op="pause_all">${icon('pause')} Pause all</button>` : ''}
          ${anyPaused ? `<button class="btn btn-ink" data-action="queue-all" data-op="resume_all">${icon('play')} Resume all</button>` : ''}
          ${g.failed.some((j) => j.status === 'error') ? `<button class="btn btn-soft" data-action="queue-all" data-op="retry_failed">${icon('retry')} Retry failed</button>` : ''}
          ${g.done.length || g.failed.length ? `<button class="btn btn-ghost" data-action="queue-all" data-op="clear_finished">${icon('trash')} Clear finished</button>` : ''}
          <button class="icon-btn solid" data-action="open-folder" title="Open download folder">${icon('folder')}</button>
        </div>
      </header>
      <div class="filters">
        ${filterChip('all', 'All')}${filterChip('active', 'Downloading')}${filterChip('waiting', 'Up next')}${filterChip('done', 'Completed')}${filterChip('failed', 'Failed')}
      </div>
      ${sections.join('') || empty}`;
  }

  function jobMenuItems(j) {
    const items = [];
    if (j.status === 'done' && j.file) items.push({ label: 'Open', icon: 'play', run: () => jobAction(j.id, 'open') });
    items.push({ label: 'Show in folder', icon: 'folder', run: () => jobAction(j.id, 'reveal') });
    items.push('-');
    if (ACTIVE.has(j.status)) items.push({ label: 'Pause', icon: 'pause', run: () => jobAction(j.id, 'pause') });
    if (j.status === 'paused') items.push({ label: 'Resume', icon: 'play', run: () => jobAction(j.id, 'resume') });
    if (j.status === 'queued') items.push({ label: 'Start next', icon: 'arrowUp', run: () => jobAction(j.id, 'top') });
    if (['error', 'cancelled'].includes(j.status)) items.push({ label: 'Retry', icon: 'retry', run: () => jobAction(j.id, 'retry') });
    if (j.status === 'done') items.push({ label: 'Download again', icon: 'retry', run: () => jobAction(j.id, 'retry') });
    items.push({ label: 'Copy link', icon: 'link', run: () => jobAction(j.id, 'copy_link', 'Link copied') });
    items.push({ label: 'Open page in browser', icon: 'external', run: () => jobAction(j.id, 'open_page') });
    items.push({ label: 'Details & command', icon: 'terminal', run: () => jobDetails(j.id) });
    items.push('-');
    if (ACTIVE.has(j.status)) items.push({ label: 'Cancel', icon: 'x', danger: true, run: () => jobAction(j.id, 'cancel') });
    items.push({ label: 'Remove from list', icon: 'trash', danger: true, run: () => jobAction(j.id, 'remove') });
    return items;
  }

  async function jobAction(id, op, copiedTitle) {
    const r = await call('job', id, op);
    if (r.error) { toast({ kind: 'error', title: 'That didn\'t work', text: r.error }); return; }
    if (copiedTitle) toast({ kind: 'success', title: copiedTitle, iconName: 'copy', timeout: 2500 });
    forcePoll();
  }

  async function jobDetails(id) {
    const j = S.jobs.find((x) => x.id === id);
    const r = await call('job', id, 'log');
    if (r.error) { toast({ kind: 'error', title: "Couldn't load details", text: r.error }); return; }
    const html = `
      ${j && j.error ? `<div class="notice warn">${icon('alert')}<div class="grow"><b>${esc(j.error)}</b>${j.hint ? `<div style="margin-top:4px">${esc(j.hint)}</div>` : ''}</div></div>` : ''}
      <div class="pv-label" style="margin-top:18px">Equivalent command</div>
      <div class="code">${esc(r.command || 'Not available yet.')}</div>
      <div class="pv-label" style="margin-top:18px">Log</div>
      <div class="code">${esc((r.log || []).join('\n') || 'No messages yet.')}</div>`;
    const choice = await modal({
      title: j ? j.title : 'Download details', html, iconName: 'terminal', wide: true,
      actions: [{ label: 'Copy command', value: 'command', kind: 'soft' }, { label: 'Copy log', value: 'log', kind: 'soft' }, { label: 'Close', value: null, kind: 'ink' }],
    });
    if (choice === 'command' && r.command) copyText(r.command, 'Command copied');
    if (choice === 'log') copyText((r.log || []).join('\n'), 'Log copied');
  }

  // ======================================================================
  // history
  // ======================================================================

  async function loadHistory() {
    const r = await call('history_list');
    if (r.error) return;
    S.history.items = r.items || [];
    S.history.loaded = true;
    if (S.view === 'history') renderHistoryList();
  }

  function renderHistory() {
    const el = $('#view-history');
    const h = S.history;
    el.innerHTML = `
      <header class="page-head">
        <div>
          <div class="eyebrow" id="history-eyebrow">&nbsp;</div>
          <h1 class="display">History <span class="count" id="history-count"></span></h1>
        </div>
        <div class="head-actions">
          <button class="btn btn-ghost" data-action="clear-history">${icon('trash')} Clear history</button>
        </div>
      </header>
      <div class="toolbar">
        <label class="search-field">${icon('search')}<input id="history-search" type="text" placeholder="Search titles and channels" value="${esc(h.query)}"></label>
        <div class="seg small">
          ${[['all', 'All'], ['video', 'Video', 'film'], ['audio', 'Audio', 'music']].map(([v, l, ic]) => `<button class="${h.filter === v ? 'on' : ''}" data-action="history-filter" data-value="${v}">${ic ? icon(ic) : ''}${l}</button>`).join('')}
        </div>
      </div>
      <div id="history-list"></div>`;
    const input = $('#history-search');
    input.addEventListener('input', () => { h.query = input.value; renderHistoryList(); });
    renderHistoryList();
  }

  function renderHistoryList() {
    const list = $('#history-list');
    if (!list) return;
    const h = S.history;
    const q = h.query.trim().toLowerCase();
    const items = h.items.filter((it) => (h.filter === 'all' || it.mode === h.filter)
      && (!q || `${it.title} ${it.uploader || ''} ${it.url}`.toLowerCase().includes(q)));
    const countEl = $('#history-count');
    if (countEl) countEl.textContent = h.loaded ? `(${h.items.length})` : '';
    const eyebrow = $('#history-eyebrow');
    if (eyebrow && h.loaded) {
      const bytes = h.items.reduce((sum, it) => sum + (it.size || 0), 0);
      eyebrow.textContent = h.items.length ? `${h.items.length} ${h.items.length === 1 ? 'file' : 'files'} · ${fmtBytes(bytes)}` : 'Nothing yet';
    }
    if (!h.loaded) { list.innerHTML = `<div class="loading-line"><span class="spinner"></span>Loading…</div>`; return; }
    if (!items.length) {
      list.innerHTML = `
        <div class="card empty-small">
          <div class="big-icon">${icon('history')}</div>
          <h3>${h.items.length ? 'No matches' : 'Nothing here yet'}</h3>
          <p>${h.items.length ? 'Try another search.' : 'Finished downloads are listed here so you can find them again.'}</p>
        </div>`;
      return;
    }
    const groups = [];
    let current = null;
    items.slice(0, 600).forEach((it) => {
      const label = dayLabel(it.finished_at || 0);
      if (!current || current.label !== label) { current = { label, items: [] }; groups.push(current); }
      current.items.push(it);
    });
    list.innerHTML = groups.map((g) => `
      <div class="day-label">${esc(g.label)}</div>
      <div class="qlist">${g.items.map((it) => `
        <div class="qrow hrow ${it.exists ? '' : 'missing'}" data-hid="${it.id}" data-ctx="history">
          ${it.thumbnail ? `<img class="qthumb" src="${esc(it.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">` : `<span class="qthumb ph">${icon(it.mode === 'audio' ? 'music' : 'film')}</span>`}
          <div class="qmain">
            <div class="qtitle" title="${esc(it.title)}">${esc(it.title)}</div>
            <div class="qmeta"><span class="tag">${esc(it.label || '')}</span>${esc([it.uploader, it.size ? fmtBytes(it.size) : null, it.exists ? null : 'file moved or deleted'].filter(Boolean).join(' · '))}</div>
          </div>
          <span class="when">${fmtTime(it.finished_at)}</span>
          <div class="qacts">
            <button class="icon-btn" data-action="history" data-op="open" data-hid="${it.id}" title="Open" ${it.exists ? '' : 'disabled'}>${icon('play')}</button>
            <button class="icon-btn" data-action="history" data-op="reveal" data-hid="${it.id}" title="Show in folder">${icon('folder')}</button>
            <button class="icon-btn" data-action="history-menu" data-hid="${it.id}" title="More">${icon('more', 'fill')}</button>
          </div>
        </div>`).join('')}
      </div>`).join('');
  }

  function historyMenuItems(it) {
    return [
      { label: 'Open', icon: 'play', disabled: !it.exists, run: () => historyAction(it.id, 'open') },
      { label: 'Show in folder', icon: 'folder', run: () => historyAction(it.id, 'reveal') },
      '-',
      { label: 'Download again', icon: 'retry', run: () => historyAction(it.id, 'again', 'Added to the queue') },
      { label: 'Copy link', icon: 'link', run: () => historyAction(it.id, 'copy_link', 'Link copied') },
      { label: 'Open page in browser', icon: 'external', run: () => historyAction(it.id, 'open_page') },
      '-',
      { label: 'Remove from history', icon: 'trash', danger: true, run: () => historyAction(it.id, 'remove') },
    ];
  }

  async function historyAction(id, op, doneTitle) {
    const r = await call('history', id, op);
    if (r.error) { toast({ kind: 'error', title: 'That didn\'t work', text: r.error }); return; }
    if (doneTitle) toast({ kind: 'success', title: doneTitle, timeout: 2500 });
    if (op === 'remove') { S.history.items = S.history.items.filter((x) => x.id !== id); renderHistoryList(); }
    if (op === 'again') forcePoll();
  }

  // ======================================================================
  // settings
  // ======================================================================

  const sw = (key, on) => `<button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" data-action="set" data-key="${key}" data-value="${!on}"></button>`;

  function srow(title, desc, control, cls = '') {
    return `
      <div class="srow ${cls}">
        <div class="s-main"><div class="s-title">${title}</div>${desc ? `<div class="s-desc">${desc}</div>` : ''}</div>
        ${control ? `<div class="s-control">${control}</div>` : ''}
      </div>`;
  }

  const segSet = (key, value, options) => `<div class="seg small">${options.map(([v, label, ic]) => `<button class="${String(value) === String(v) ? 'on' : ''}" data-action="set" data-key="${key}" data-value="${esc(v)}">${ic ? icon(ic) : ''}${esc(label)}</button>`).join('')}</div>`;
  const stepper = (key) => `<div class="stepper"><button data-action="step" data-key="${key}" data-delta="-1" aria-label="Less">−</button><span class="v">${S.settings[key]}</span><button data-action="step" data-key="${key}" data-delta="1" aria-label="More">+</button></div>`;
  const cardHead = (ic, title) => `<div class="scard-head"><div class="s-icon">${icon(ic)}</div><h3>${esc(title)}</h3></div>`;

  function renderSettings() {
    const s = S.settings;
    const el = $('#view-settings');
    const scroll = $('#main').scrollTop;
    const templateKnown = TEMPLATES.some(([t]) => t === s.template);
    el.innerHTML = `
      <header class="page-head">
        <div>
          <div class="eyebrow">Changes save automatically</div>
          <h1 class="display">Settings</h1>
        </div>
      </header>
      <div class="settings-grid">

        <div class="card scard">
          ${cardHead('palette', 'Appearance')}
          <div class="srow">
            <div class="s-main"><div class="s-title">Accent color</div><div class="s-desc">Light and dark mode are at the bottom of the sidebar.</div></div>
            <div class="accents">
              ${[['violet', 'linear-gradient(135deg,#6C7CF5,#9A6BF2,#E56BB0)'], ['ocean', 'linear-gradient(135deg,#2563EB,#2F9BFF,#22D3EE)'], ['sunset', 'linear-gradient(135deg,#FF8A3D,#FF4F8B,#8E5CF7)'], ['mint', 'linear-gradient(135deg,#0EA5A0,#10B981,#8BD446)'], ['mono', 'linear-gradient(135deg,#1F1E27,#5E5A70,#D2CFE2)']].map(([v, g]) => `<button class="accent-dot ${s.accent === v ? 'on' : ''}" style="background:${g}" data-action="set" data-key="accent" data-value="${v}" title="${v[0].toUpperCase() + v.slice(1)}"></button>`).join('')}
            </div>
          </div>
        </div>

        <div class="card scard" id="components-card">${componentsCardInner()}</div>

        <div class="card scard">
          ${cardHead('folder', 'Downloads')}
          <div class="srow stack">
            <div class="s-title">Save to</div>
            <div style="display:flex;gap:8px;align-items:center">
              <div class="path-box grow">${icon('folder')}<span class="p" title="${esc(s.folder)}">${esc(shortPath(s.folder))}</span></div>
              <button class="btn btn-soft btn-sm" data-action="pick-folder">Change</button>
              <button class="icon-btn" data-action="open-folder" title="Open">${icon('external')}</button>
            </div>
          </div>
          <div class="srow stack">
            <div class="s-main"><div class="s-title">File names</div><div class="s-desc">Uses yt-dlp's output template. <span class="faint">Example:</span> <b id="name-preview" class="selectable"></b></div></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${TEMPLATES.map(([t, l]) => `<button class="chip small ${s.template === t ? 'on' : ''}" data-action="set" data-key="template" data-value="${esc(t)}">${esc(l)}</button>`).join('')}
              <button class="chip small ${templateKnown ? '' : 'on'}" data-action="custom-template">${icon('edit')} Custom</button>
            </div>
            <input class="field mono wide" id="template-input" value="${esc(s.template)}" ${templateKnown ? 'hidden' : ''} placeholder="%(title)s" spellcheck="false">
          </div>
          ${srow('Downloads at the same time', 'More finishes a big queue faster.', stepper('max_concurrent'))}
          ${srow('Playlists get their own folder', 'Files are numbered in playlist order.', sw('playlist_folder', s.playlist_folder))}
          ${srow('Skip things you already downloaded', 'Remembers every video ID in a download archive.', sw('use_archive', s.use_archive))}
          ${srow('Speed limit', 'Leave empty for full speed.', `<div class="input-wrap"><input class="field" style="width:120px;padding-right:48px" data-setting="rate_limit" data-type="number" value="${s.rate_limit || ''}" placeholder="No limit"><span class="suffix">MB/s</span></div>`)}
          ${srow('Parallel fragments', 'Speeds up streams that come in pieces (most HD video).', stepper('fragments'))}
          ${srow('Simple file names', 'Only letters, numbers and dashes. No spaces or emoji.', sw('restrict_filenames', s.restrict_filenames))}
        </div>

        <div class="card scard" id="quality-card">
          ${cardHead('film', 'Quality & formats')}
          ${srow('Video format', 'MP4 plays everywhere. MKV holds anything. WEBM is smallest.', segSet('container', s.container, [['mp4', 'MP4'], ['mkv', 'MKV'], ['webm', 'WEBM']]))}
          ${srow('Prefer H.264 (maximum compatibility)', 'Plays on any TV, phone or editor. Turn off for AV1/VP9, which look better at the same size. Above 1080p, quality always wins.', sw('prefer_h264', s.prefer_h264))}
          ${srow('Audio format', 'Used by "Audio only" and the MP3 preset.', `<select class="field" data-setting="audio_format">${AUDIO_FORMATS.map(([v, l]) => `<option value="${v}" ${s.audio_format === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
          ${srow('Audio bitrate', 'For MP3, M4A and Opus.', segSet('audio_quality', s.audio_quality, BITRATES.map((b) => [b, b])))}
        </div>

        <div class="card scard">
          ${cardHead('wand', 'Extras')}
          ${srow('Embed metadata & chapters', 'Title, artist, date and chapter marks inside the file.', sw('embed_metadata', s.embed_metadata))}
          ${srow('Embed thumbnail', 'Cover art for music, poster frame for video.', sw('embed_thumbnail', s.embed_thumbnail))}
          ${srow('Also save the thumbnail as an image', '', sw('write_thumbnail', s.write_thumbnail))}
          ${srow('Split chapters into separate files', 'Great for albums and long mixes.', sw('split_chapters', s.split_chapters))}
          <div class="srow stack">
            <div class="s-main"><div class="s-title">Subtitles</div><div class="s-desc">Languages are codes like en, es, fr. Separate with commas, regex works too (en.*).</div></div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              ${segSet('subtitles', s.subtitles, [['off', 'Off'], ['embed', 'Embed'], ['file', 'Save file'], ['both', 'Both']])}
              <input class="field" style="width:130px" data-setting="sub_langs" value="${esc(s.sub_langs)}" placeholder="en" spellcheck="false">
            </div>
          </div>
          ${srow('Include auto-generated subtitles', 'When a video has no subtitles made by a person.', sw('auto_subs', s.auto_subs))}
          <div class="srow stack">
            <div class="s-main"><div class="s-title">SponsorBlock</div><div class="s-desc">Community-made timestamps for YouTube sponsor reads and other filler.</div></div>
            ${segSet('sponsorblock', s.sponsorblock, [['off', 'Off'], ['remove', 'Cut them out'], ['mark', 'Mark as chapters']])}
            <div class="chips">${S.categories.map((c) => `<button class="chip small ${(s.sponsor_categories || []).includes(c) ? 'on' : ''}" data-action="toggle-cat" data-value="${c}">${esc(CATEGORY_LABELS[c] || c)}</button>`).join('')}</div>
          </div>
        </div>

        <div class="card scard">
          ${cardHead('globe', 'Network & accounts')}
          ${srow('Use cookies from', 'Needed for private, members-only or age-restricted videos, and when YouTube asks you to sign in. Firefox works most reliably. Chrome and Edge may need to be closed first.', `<select class="field" data-setting="cookies_browser">${S.browsers.map((b) => `<option value="${b}" ${s.cookies_browser === b ? 'selected' : ''}>${esc(BROWSER_LABELS[b] || b)}</option>`).join('')}</select>`)}
          ${srow('Or a cookies.txt file', s.cookies_file ? `<span class="selectable">${esc(s.cookies_file)}</span>` : 'Export one with a browser extension. This takes priority over the browser setting.', `${s.cookies_file ? `<button class="btn btn-ghost btn-sm" data-action="set" data-key="cookies_file" data-value="">Clear</button>` : ''}<button class="btn btn-soft btn-sm" data-action="pick-cookies">Choose…</button>`)}
          ${srow('Proxy', 'For example socks5://127.0.0.1:1080', `<input class="field" style="width:210px" data-setting="proxy" value="${esc(s.proxy)}" placeholder="None" spellcheck="false">`)}
          ${srow('Retries', 'How often to retry a failed piece before giving up.', stepper('retries'))}
        </div>

        <div class="card scard">
          ${cardHead('bell', 'Behavior')}
          ${srow('When you copy a link', 'Offers to download links you copy anywhere on your PC.', segSet('clipboard', s.clipboard, [['off', 'Ignore'], ['ask', 'Ask me'], ['auto', 'Download it']]))}
          ${srow('Play a sound when a download finishes', '', sw('notify_sound', s.notify_sound))}
          ${srow('Ask before closing while downloading', 'Running downloads are paused and resumed next time.', sw('confirm_close', s.confirm_close))}
          ${srow('Bring back unfinished downloads', 'Restores the queue when you reopen the app.', sw('restore_queue', s.restore_queue))}
          ${srow('Check for yt-dlp updates on start', 'Sites change often. Fresh versions keep downloads working.', sw('auto_update_check', s.auto_update_check))}
        </div>

        <div class="card scard">
          ${cardHead('info', 'About')}
          ${srow(`${esc(S.app.name || APP_NAME)} ${esc(S.app.version || '')}`, `A friendly app for <b>yt-dlp</b>, the open-source downloader. Data folder: <span class="selectable">${esc(S.app.data_dir || '')}</span>`, `<button class="btn btn-soft btn-sm" data-action="open-data">${icon('folder')} Open</button>`)}
          ${srow('Keyboard shortcuts', '', `<button class="btn btn-soft btn-sm" data-action="shortcuts">${icon('keyboard')} Show</button>`)}
          ${srow('Reset all settings', 'Your history and downloads stay as they are.', `<button class="btn btn-danger btn-sm" data-action="reset-settings">Reset</button>`)}
        </div>
      </div>`;
    $('#main').scrollTop = scroll;
    $$('#view-settings [data-setting]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.setting;
        let value = input.value;
        if (input.dataset.type === 'number') value = value.trim() === '' ? 0 : Number(value);
        saveSettings({ [key]: value }, input.tagName === 'SELECT');
      });
      if (input.tagName === 'INPUT') input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    });
    const tpl = $('#template-input');
    if (tpl) {
      tpl.addEventListener('input', debounce(() => previewName(tpl.value), 250));
      tpl.addEventListener('change', () => saveSettings({ template: tpl.value || '%(title)s' }, false));
    }
    previewName(s.template);
  }

  function debounce(fn, ms) {
    let t = null;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  async function previewName(template) {
    const r = await call('preview_name', template || '%(title)s', false);
    const el = $('#name-preview');
    if (!el) return;
    el.textContent = r.error ? 'That template has a mistake' : r.name;
    el.style.color = r.error ? 'var(--danger)' : '';
  }

  function componentsCardInner() {
    const c = S.components;
    if (!c) return `${cardHead('box', 'Components')}<div class="loading-line"><span class="spinner"></span>Checking…</div>`;
    const tasks = c.tasks || {};
    const progress = (name) => {
      const t = tasks[name];
      if (!t || t.state !== 'running') return t && t.state === 'error' ? `<div class="s-desc" style="color:var(--danger);margin-top:6px">${esc(t.message)}</div>` : '';
      const pct = Math.round((t.progress || 0) * 100);
      return `<div class="s-desc" style="margin-top:6px">${esc(t.message || '')} ${t.total ? `${pct}% of ${fmtBytes(t.total)}` : ''}</div><div class="bar ${t.total ? '' : 'indeterminate'}"><i style="width:${pct}%"></i></div>`;
    };
    const y = c.ytdlp;
    const ytTask = tasks.ytdlp || {};
    let ytControl;
    if (ytTask.state === 'running') ytControl = '';
    else if (y.restart_needed) ytControl = `<button class="btn btn-grad btn-sm" data-action="restart">${icon('power')} Restart now</button>`;
    else if (y.update_available) ytControl = `<button class="btn btn-ink btn-sm" data-action="component" data-name="ytdlp" data-op="update">${icon('download')} Update to ${esc(y.latest)}</button>`;
    else ytControl = `<button class="btn btn-soft btn-sm" data-action="component" data-name="ytdlp" data-op="check">${icon('retry')} Check</button>`;
    const ytStatus = y.restart_needed ? '<span class="status-dot warn"></span>Restart to finish updating'
      : y.update_available ? `<span class="status-dot warn"></span>Update available: ${esc(y.latest)}`
      : y.latest ? '<span class="status-dot ok"></span>Up to date'
      : y.error ? `<span class="status-dot bad"></span>${esc(y.error)}` : '<span class="status-dot ok"></span>Installed';
    const ff = c.ffmpeg;
    const js = c.js;
    const where = (src) => (src === 'app' ? `installed by ${APP_NAME}` : src === 'local' ? 'next to the app' : 'found on your PC');
    const installBtn = (name, installed) => (!c.windows || (tasks[name] || {}).state === 'running' ? '' : `<button class="btn ${installed ? 'btn-ghost' : 'btn-ink'} btn-sm" data-action="component" data-name="${name}" data-op="install">${installed ? 'Reinstall' : `${icon('download')} Install`}</button>`);
    return `
      ${cardHead('box', 'Components')}
      <div class="srow stack comp-row">
        <div class="s-main">
          <div class="s-title">yt-dlp <span class="version">${esc(y.version)}</span></div>
          <div class="s-desc">${ytStatus}${y.ejs ? ` · YouTube solver ${esc(y.ejs)}` : ' · <span style="color:var(--warning)">YouTube solver missing</span>'}</div>
          ${progress('ytdlp')}
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          ${segSet('update_channel', S.settings.update_channel, [['stable', 'Stable'], ['nightly', 'Nightly']])}
          <span class="s-desc grow">${S.settings.update_channel === 'nightly' ? 'Newest fixes, updated daily.' : 'Tested releases.'}</span>
          ${ytControl}
        </div>
      </div>
      <div class="srow comp-row">
        <div class="s-main">
          <div class="s-title">ffmpeg ${ff.version ? `<span class="version">${esc(String(ff.version).slice(0, 24))}</span>` : ''}</div>
          <div class="s-desc">${ff.installed ? `<span class="status-dot ok"></span>Ready, ${where(ff.source)}` : '<span class="status-dot bad"></span>Not installed. Needed for HD video, audio conversion and clips.'}</div>
          ${progress('ffmpeg')}
        </div>
        <div class="s-control">${installBtn('ffmpeg', ff.installed && ff.source === 'app')}</div>
      </div>
      <div class="srow comp-row">
        <div class="s-main">
          <div class="s-title">YouTube helper ${js.installed ? `<span class="version">${esc(js.name)} ${esc(js.version || '')}</span>` : ''}</div>
          <div class="s-desc">${js.installed ? `<span class="status-dot ok"></span>Ready, ${where(js.source)}` : '<span class="status-dot bad"></span>Not installed. YouTube needs it for most qualities.'}</div>
          ${progress('deno')}
        </div>
        <div class="s-control">${installBtn('deno', js.installed && js.source === 'app')}</div>
      </div>`;
  }

  function renderComponentsCard() {
    const card = $('#components-card');
    if (card) card.innerHTML = componentsCardInner();
  }

  async function saveSettings(partial, rerender = true) {
    Object.assign(S.settings, partial);
    if ('theme' in partial || 'accent' in partial) applyTheme(true);
    const r = await call('save_settings', partial);
    if (r.error) { toast({ kind: 'error', title: "Couldn't save that setting", text: r.error }); return; }
    S.settings = r.settings;
    if (r.disk) { S.disk = r.disk; renderStorage(); }
    if (rerender && S.view === 'settings') renderSettings();
    if ($('#presets')) renderPresets();
    if (['subtitles', 'sponsorblock', 'sponsor_categories'].some((k) => k in partial) && S.res.state === 'video') renderResult();
  }

  function coerce(key, raw) {
    const current = S.settings[key];
    if (typeof current === 'boolean') return raw === 'true';
    if (typeof current === 'number') return Number(raw);
    return raw;
  }

  // ======================================================================
  // components
  // ======================================================================

  async function refreshComponents() {
    const r = await call('components_status');
    if (!r.error) applyComponents(r);
  }

  // Every place that shows install state is refreshed here, whichever page is open.
  function applyComponents(r) {
    const prev = S.components;
    S.components = r;
    S.compVersion = r.comp_version;
    for (const name of ['ffmpeg', 'deno', 'ytdlp']) {
      const was = prev && prev.tasks && prev.tasks[name] ? prev.tasks[name].state : null;
      const now = r.tasks && r.tasks[name] ? r.tasks[name].state : null;
      if (was === 'running' && now === 'done') {
        if (name === 'ytdlp') {
          toast({ kind: 'success', title: 'yt-dlp updated', text: r.tasks[name].message, timeout: 0, actions: [{ label: 'Restart now', run: () => call('restart') }, { label: 'Later' }] });
        } else {
          toast({ kind: 'success', title: `${name === 'deno' ? 'YouTube helper' : 'ffmpeg'} installed`, text: r.tasks[name].message });
        }
      } else if (was === 'running' && now === 'error') {
        toast({ kind: 'error', title: 'Install failed', text: r.tasks[name].message, timeout: 10000 });
      }
    }
    $('#settings-dot').hidden = !(r.ytdlp.update_available || r.ytdlp.restart_needed || needsSetup());
    renderComponentsCard();
    const setupSlot = $('#setup-slot');
    if (setupSlot) setupSlot.innerHTML = needsSetup() ? setupCard() : '';
    const noticeSlot = $('#pv-notices');
    if (noticeSlot && S.res.state === 'video') noticeSlot.innerHTML = notices(S.res.data, S.pick);
    if (r.ytdlp.update_available && !r.ytdlp.restart_needed && !S.updateToastShown) {
      S.updateToastShown = true;
      toast({
        title: 'A yt-dlp update is ready', iconName: 'sparkles', timeout: 14000,
        text: `${r.ytdlp.version} → ${r.ytdlp.latest}. Sites change all the time, so updating keeps downloads working.`,
        actions: [{ label: 'Update now', run: () => componentAction('ytdlp', 'update') }, { label: 'Later' }],
      });
    }
  }

  async function componentAction(name, op) {
    const r = await call('component', name, op);
    if (r.error && !r.ytdlp) { toast({ kind: 'error', title: "Couldn't do that", text: r.error }); return; }
    if (r.error) toast({ kind: 'error', title: "Couldn't check for updates", text: r.error });
    if (r.ytdlp) applyComponents(r);
    if (name === 'ytdlp' && op === 'check' && !r.error) {
      toast(r.ytdlp.update_available
        ? { title: 'Update available', text: `yt-dlp ${r.ytdlp.latest} is out.`, iconName: 'sparkles', actions: [{ label: 'Update now', run: () => componentAction('ytdlp', 'update') }] }
        : { kind: 'success', title: 'yt-dlp is up to date', text: r.ytdlp.version, timeout: 3000 });
    }
  }

  // ======================================================================
  // polling & events
  // ======================================================================

  function forcePoll() {
    clearTimeout(S.pollTimer);
    S.pollTimer = setTimeout(poll, 30);
  }

  async function poll() {
    clearTimeout(S.pollTimer);
    const r = await call('poll', S.version, S.eventId);
    if (!r.error) {
      S.stats = r.stats || {};
      if (r.jobs) {
        S.jobs = r.jobs;
        S.version = r.version;
        updateBadge();
      }
      if (S.view === 'queue') renderQueue();
      if (S.view === 'home') { renderNow(); updateTiles(); }
      (r.events || []).forEach(handleEvent);
      if (r.events && r.events.length) S.eventId = r.events[r.events.length - 1].id;
      if (r.close_requested) showQuitModal();
      if (r.comp_version !== S.compVersion) { S.compVersion = r.comp_version; refreshComponents(); }
      if (r.history_version !== S.historyVersion) {
        S.historyVersion = r.history_version;
        if (S.view === 'history') loadHistory(); else S.history.loaded = false;
      }
    }
    const busy = (S.stats.active || 0) > 0 || (S.components && Object.values(S.components.tasks || {}).some((t) => t.state === 'running'));
    S.pollTimer = setTimeout(poll, busy ? 350 : 900);
  }

  function handleEvent(ev) {
    if (ev.type === 'job_done') {
      const count = (S.doneToast ? S.doneToast.count : 0) + 1;
      if (S.doneToast) { const old = S.doneToast; S.doneToast = null; old.close(true); }
      const entry = { count, close: null };
      entry.close = toast({
        kind: 'success', iconName: 'check',
        title: count > 1 ? `${count} downloads finished` : 'Download finished',
        text: ev.title + (ev.note ? ` (${ev.note})` : ''),
        actions: count > 1
          ? [{ label: 'Show queue', run: () => go('queue') }, { label: 'Open folder', run: () => A['open-folder']() }]
          : ev.file ? [{ label: 'Open', run: () => jobAction(ev.job, 'open') }, { label: 'Show in folder', run: () => jobAction(ev.job, 'reveal') }] : [],
        onClose: () => { if (S.doneToast === entry) S.doneToast = null; },
      });
      S.doneToast = entry;
    } else if (ev.type === 'job_error') {
      toast({
        kind: 'error', title: "A download didn't work", text: `${ev.title}: ${ev.hint || ev.error}`, timeout: 10000,
        actions: [{ label: 'Retry', run: () => jobAction(ev.job, 'retry') }, { label: 'Details', run: () => jobDetails(ev.job) }],
      });
    } else if (ev.type === 'clipboard') {
      toast({
        iconName: 'clipboard', title: 'You copied a link', text: ev.url, timeout: 12000,
        actions: [
          { label: `Download (${presetById(S.settings.preset).label})`, run: () => quickDownload(ev.url) },
          { label: 'Preview', run: () => { go('home'); setOmni(ev.url); lookUp(ev.url); } },
        ],
      });
    } else if (ev.type === 'clip_added') {
      toast({ kind: 'success', iconName: 'clipboard', title: 'Added from your clipboard', text: ev.url, timeout: 4000 });
    } else if (ev.type === 'restored') {
      toast({
        iconName: 'history', title: `${ev.count} unfinished ${ev.count === 1 ? 'download' : 'downloads'} from last time`, text: 'They\'re paused. Pick up where you left off?', timeout: 15000,
        actions: [{ label: 'Resume all', run: () => queueAll('resume_all') }, { label: 'Show queue', run: () => go('queue') }],
      });
    }
  }

  async function queueAll(op) {
    const r = await call('queue', op);
    if (r.error) toast({ kind: 'error', title: 'That didn\'t work', text: r.error });
    forcePoll();
  }

  async function showQuitModal() {
    if (S.quitOpen) return;
    S.quitOpen = true;
    const st = S.stats;
    const parts = [];
    if (st.active) parts.push(`${st.active} downloading`);
    if (st.queued) parts.push(`${st.queued} waiting`);
    const value = await modal({
      title: 'Downloads are still running', iconName: 'download',
      text: `${parts.join(' and ')}. If you quit, they're paused and you can resume them next time.`,
      actions: [{ label: 'Keep downloading', value: false, kind: 'soft' }, { label: 'Quit anyway', value: true, kind: 'ink' }],
    });
    S.quitOpen = false;
    if (value) await call('quit', true); else await call('cancel_quit');
  }

  // ======================================================================
  // actions (event delegation)
  // ======================================================================

  const A = {
    nav: (el) => go(el.dataset.view),
    'settings-section': (el) => {
      go('settings');
      const target = $(`#${el.dataset.section}`);
      if (target) requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },
    theme: (el) => saveSettings({ theme: el.dataset.value }),
    'open-folder': async () => { const r = await call('open_folder'); if (r.error) toast({ kind: 'error', title: "Couldn't open the folder", text: r.error }); },
    'open-data': () => call('open_data_folder'),
    paste: () => pasteAndLookUp(),
    go: () => lookUp(),
    'clear-omni': () => { clearOmni(); $('#omni').focus(); },
    'focus-omni': () => focusOmni(),
    preset: (el) => {
      saveSettings({ preset: el.dataset.id }, false);
      if (S.res.state === 'video') { initPick(S.res.data); renderResult(); }
      if (S.res.state === 'playlist') { const sel = S.pick.selected; initPlaylistPick(S.res.data); S.pick.selected = sel; renderResult(); }
    },
    pick: (el) => {
      const key = el.dataset.key;
      S.pick[key] = el.dataset.value;
      renderResult();
    },
    panel: (el) => { S.pick.panel = S.pick.panel === el.dataset.panel ? null : el.dataset.panel; renderResult(); },
    'trim-toggle': () => { S.pick.trim = !S.pick.trim; renderResult(); },
    'exact-toggle': () => { S.pick.exact = !S.pick.exact; if (S.pick.exact) S.pick.trim = true; renderResult(); },
    'sub-lang': (el) => {
      const p = S.pick;
      const langs = new Set((p.sub_langs || S.settings.sub_langs || 'en').split(',').map((s) => s.trim()).filter(Boolean));
      const lang = el.dataset.lang;
      if (langs.has(lang)) langs.delete(lang); else langs.add(lang);
      p.sub_langs = [...langs].join(',') || null;
      renderResult();
    },
    'pick-job-folder': async () => {
      const r = await call('pick_folder', S.pick.folder || S.settings.folder);
      if (r.path) { S.pick.folder = r.path; renderResult(); }
    },
    'reset-job-folder': () => { S.pick.folder = ''; renderResult(); },
    download: (el) => downloadPreview(el),
    'load-playlist': () => lookUp(S.res.data.url, true),
    'copy-command': async () => {
      const d = S.res.data;
      let req;
      if (S.res.state === 'playlist') {
        req = buildRequest(S.pick, null);
        req.playlist = true;
        if (S.pick.selected.size !== d.entries.length) req.items = rangesOf(S.pick.selected);
      } else req = buildRequest(S.pick, d);
      const r = await call('command_for', d.url, req);
      if (r.error) { toast({ kind: 'error', title: "Couldn't build the command", text: r.error }); return; }
      copyText(r.command, 'Command copied');
    },
    'add-anyway': async () => {
      const url = S.res.data.url;
      const r = await call('add', [{ url }], { preset: S.settings.preset });
      if (r.error) toast({ kind: 'error', title: "Couldn't add that", text: r.error });
      else { toast({ kind: 'success', title: 'Added to the queue', timeout: 3000 }); clearOmni(); forcePoll(); }
    },
    'pl-toggle': (el) => {
      const index = Number(el.dataset.index);
      const sel = S.pick.selected;
      if (sel.has(index)) sel.delete(index); else sel.add(index);
      const on = sel.has(index);
      el.classList.toggle('off', !on);
      const check = el.querySelector('.check');
      if (check) check.classList.toggle('on', on);
      playlistCount();
    },
    'pl-all': () => { S.pick.selected = new Set(S.res.data.entries.map((e) => e.index)); renderResult(); },
    'pl-none': () => { S.pick.selected = new Set(); renderResult(); },
    'pl-download': (el) => downloadPlaylist(el),
    'open-entry': (el) => { setOmni(el.dataset.url); lookUp(el.dataset.url); },
    'open-result': (el) => { const r = S.res.data.results[Number(el.dataset.i)]; setOmni(r.url); lookUp(r.url); },
    'add-result': async (el) => {
      const r = S.res.data.results[Number(el.dataset.i)];
      const res = await call('add', [{ url: r.url, title: r.title, thumbnail: r.thumbnail, uploader: r.uploader, duration: r.duration }], { preset: S.settings.preset });
      if (res.error) { toast({ kind: 'error', title: "Couldn't add that", text: res.error }); return; }
      el.innerHTML = icon('check');
      el.style.opacity = '1';
      toast({ kind: 'success', iconName: 'download', title: 'Download added', text: r.title, timeout: 3000 });
      forcePoll();
    },
    'batch-preset': (el) => { S.pick.preset = el.dataset.id; renderResult(); },
    'batch-remove': (el) => { S.res.data.urls.splice(Number(el.dataset.i), 1); if (!S.res.data.urls.length) clearOmni(); else renderResult(); },
    'batch-download': async (el) => {
      const urls = S.res.data.urls;
      const r = await call('add', urls.map((url) => ({ url })), { preset: S.pick.preset });
      if (r.error) { toast({ kind: 'error', title: "Couldn't add those", text: r.error }); return; }
      flashButton(el, 'Added');
      forcePoll();
      setTimeout(clearOmni, 650);
    },
    job: (el) => jobAction(el.dataset.id, el.dataset.op),
    'job-menu': (el) => { const j = S.jobs.find((x) => x.id === el.dataset.id); if (j) menuAt(el, jobMenuItems(j)); },
    'job-details': (el) => jobDetails(el.dataset.id),
    'queue-filter': (el) => { S.queueFilter = el.dataset.value; renderQueue(); },
    'queue-all': (el) => queueAll(el.dataset.op),
    history: (el) => historyAction(el.dataset.hid, el.dataset.op),
    'history-menu': (el) => { const it = S.history.items.find((x) => x.id === el.dataset.hid); if (it) menuAt(el, historyMenuItems(it)); },
    'history-filter': (el) => { S.history.filter = el.dataset.value; $$('[data-action="history-filter"]').forEach((b) => b.classList.toggle('on', b === el)); renderHistoryList(); },
    'clear-history': async () => {
      const ok = await modal({ title: 'Clear your history?', text: 'This only clears the list. Your downloaded files stay where they are.', iconName: 'trash', danger: true, actions: [{ label: 'Cancel', value: false, kind: 'soft' }, { label: 'Clear history', value: true, kind: 'danger' }] });
      if (!ok) return;
      await call('history', '', 'clear');
      S.history.items = [];
      renderHistoryList();
    },
    set: (el) => saveSettings({ [el.dataset.key]: coerce(el.dataset.key, el.dataset.value) }),
    step: (el) => {
      const key = el.dataset.key;
      const [lo, hi] = LIMITS[key] || [0, 100];
      saveSettings({ [key]: clamp((S.settings[key] || 0) + Number(el.dataset.delta), lo, hi) });
    },
    'toggle-cat': (el) => {
      const cats = new Set(S.settings.sponsor_categories || []);
      const c = el.dataset.value;
      if (cats.has(c)) cats.delete(c); else cats.add(c);
      saveSettings({ sponsor_categories: [...cats] });
    },
    'custom-template': () => { const input = $('#template-input'); input.hidden = false; input.focus(); input.select(); },
    'pick-folder': async () => { const r = await call('pick_folder', S.settings.folder); if (r.path) saveSettings({ folder: r.path }); },
    'pick-cookies': async () => { const r = await call('pick_cookies_file'); if (r.path) saveSettings({ cookies_file: r.path }); },
    component: (el) => componentAction(el.dataset.name, el.dataset.op),
    restart: () => call('restart'),
    shortcuts: () => modal({
      title: 'Keyboard shortcuts', iconName: 'keyboard',
      html: `<div class="shortcut-list" style="margin-top:16px">${[
        ['Paste a link and look it up', ['Ctrl', 'V']], ['Focus the link box', ['Ctrl', 'L']], ['Look up / search', ['Enter']],
        ['Quick download with your preset', ['Ctrl', 'Enter']], ['Download the preview', ['Ctrl', 'D']], ['Home / Queue / History / Settings', ['Ctrl', '1–4']],
        ['Settings', ['Ctrl', ',']], ['Open download folder', ['Ctrl', 'O']], ['Close dialogs and menus', ['Esc']],
      ].map(([label, keys]) => `<span>${esc(label)}</span><span class="k">${keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`).join('')}</div>`,
      actions: [{ label: 'Got it', value: true, kind: 'ink' }],
    }),
    'reset-settings': async () => {
      const ok = await modal({ title: 'Reset all settings?', text: 'Everything goes back to how it was on first launch. Your history and files are kept.', iconName: 'retry', danger: true, actions: [{ label: 'Cancel', value: false, kind: 'soft' }, { label: 'Reset', value: true, kind: 'danger' }] });
      if (!ok) return;
      const r = await call('reset_settings');
      if (!r.error) { S.settings = r.settings; applyTheme(true); renderSettings(); renderPresets(); toast({ kind: 'success', title: 'Settings reset', timeout: 3000 }); }
    },
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = A[el.dataset.action];
    if (!fn) return;
    e.preventDefault();
    fn(el, e);
  });

  // ----- right-click menus -----

  function fieldMenu(field, x, y) {
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? 0;
    const selected = field.value.slice(start, end);
    const insert = (text) => {
      field.focus();
      field.setRangeText(text, start, end, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    openMenu(x, y, [
      { label: 'Cut', icon: 'scissors', kb: 'Ctrl+X', disabled: !selected || field.readOnly, run: () => { call('write_clipboard', selected); insert(''); } },
      { label: 'Copy', icon: 'copy', kb: 'Ctrl+C', disabled: !selected, run: () => call('write_clipboard', selected) },
      { label: 'Paste', icon: 'clipboard', kb: 'Ctrl+V', disabled: field.readOnly, run: async () => {
        const r = await call('read_clipboard');
        if (r.text) { insert(r.text); if (field.id === 'omni' && hasUrl(field.value)) lookUp(); }
      } },
      '-',
      { label: 'Select all', icon: 'check', kb: 'Ctrl+A', run: () => { field.focus(); field.select(); } },
    ]);
  }

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const field = e.target.closest('input[type="text"], input:not([type]), textarea');
    if (field) { fieldMenu(field, e.clientX, e.clientY); return; }
    const jobEl = e.target.closest('[data-ctx="job"]');
    if (jobEl) {
      const j = S.jobs.find((x) => x.id === jobEl.dataset.id);
      if (j) openMenu(e.clientX, e.clientY, jobMenuItems(j));
      return;
    }
    const histEl = e.target.closest('[data-ctx="history"]');
    if (histEl) {
      const it = S.history.items.find((x) => x.id === histEl.dataset.hid);
      if (it) openMenu(e.clientX, e.clientY, historyMenuItems(it));
    }
  });

  // ----- keyboard -----

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || $('.backdrop')) return;
    const inField = !!e.target.closest('input, textarea, select, [contenteditable="true"]');
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { closeMenu(); return; }
    if (ctrl && !e.shiftKey && !e.altKey) {
      if (key === 'v' && !inField) { e.preventDefault(); pasteAndLookUp(); return; }
      if (key === 'l' || key === 'k') { e.preventDefault(); focusOmni(); return; }
      if (key === ',') { e.preventDefault(); go('settings'); return; }
      if (key === 'o') { e.preventDefault(); A['open-folder'](); return; }
      if (key === 'd' && S.view === 'home') {
        e.preventDefault();
        if (S.res.state === 'video') downloadPreview($('[data-action="download"]'));
        else if (S.res.state === 'playlist') downloadPlaylist($('[data-action="pl-download"]'));
        return;
      }
      if (['1', '2', '3', '4'].includes(key)) { e.preventDefault(); go(VIEWS[Number(key) - 1]); return; }
    }
    if (!inField && !ctrl && e.key === '/') { e.preventDefault(); focusOmni(); }
  });

  // ----- drag & drop links -----

  let dragDepth = 0;
  const dropEl = () => $('#drop');
  const draggingText = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).some((t) => t === 'text/uri-list' || t === 'text/plain');

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (!draggingText(e)) return;
    dragDepth++;
    dropEl().hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = draggingText(e) ? 'copy' : 'none';
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropEl().hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropEl().hidden = true;
    const dt = e.dataTransfer;
    if (!dt) return;
    const raw = dt.getData('text/uri-list') || dt.getData('text/plain') || '';
    const text = raw.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join('\n').trim();
    if (!text) return;
    go('home');
    setOmni(text);
    lookUp(text);
  });

  // Never let the page navigate away (e.g. a stray link).
  window.addEventListener('beforeunload', () => {});

  // ======================================================================
  // boot
  // ======================================================================

  function hydrateIcons(root = document) {
    $$('i[data-icon]', root).forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
  }

  // If starting up fails, say so on screen instead of showing the logo forever.
  const startupErrors = [];
  window.addEventListener('error', (e) => startupErrors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => startupErrors.push(String((e.reason && e.reason.message) || e.reason)));
  let booted = false;

  function showStartupProblem(title, detail) {
    const box = $('#boot');
    if (!box || booted) return;
    box.innerHTML = `
      <div class="card err" style="max-width:560px">
        <div class="err-icon">${icon('alert')}</div>
        <div class="grow">
          <h3>${esc(title)}</h3>
          <p>Close ${APP_NAME} and open it again. If this keeps happening, rebuild it with build.bat and share the details below.</p>
          ${detail ? `<div class="code">${esc(detail)}</div>` : ''}
        </div>
      </div>`;
  }

  setTimeout(() => {
    if (!booted) showStartupProblem(`${APP_NAME} is taking too long to start`, startupErrors.join('\n') || 'The app engine did not answer within 20 seconds.');
  }, 20000);

  async function boot() {
    try {
      await start();
    } catch (err) {
      showStartupProblem(`${APP_NAME} couldn't start`, (err && (err.stack || err.message)) || String(err));
    }
  }

  async function start() {
    hydrateIcons();
    applyTheme(false, false);
    await ready;
    const b = await call('bootstrap');
    if (b.error) {
      showStartupProblem(`${APP_NAME} couldn't start`, b.error);
      return;
    }
    S.settings = b.settings;
    S.app = b.app;
    S.jobs = b.jobs;
    S.version = b.version;
    S.stats = b.stats;
    S.disk = b.disk;
    S.categories = b.sponsor_categories;
    S.browsers = b.browsers;
    S.historyVersion = b.history_version;
    S.eventId = b.event_id || 0;
    applyTheme(false);
    renderStorage();
    updateBadge();
    go('home');
    booted = true;
    requestAnimationFrame(() => $('#boot').classList.add('gone'));
    setTimeout(() => { const input = $('#omni'); if (input) input.focus(); }, 300);
    (b.startup || []).forEach(handleEvent);
    poll();
    refreshComponents();
    setInterval(async () => { const d = await call('disk'); if (!d.error) { S.disk = d; renderStorage(); } }, 30000);
  }

  boot();
})();
