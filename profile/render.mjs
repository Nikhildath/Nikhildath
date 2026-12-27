// Render every profile card in light and dark mode, then write README.md and preview/index.html.
// Usage: node profile/render.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as icons from 'simple-icons';
import subsetFont from 'subset-font';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CARDS_DIR = path.join(HERE, 'cards');
const PREVIEW_DIR = path.join(ROOT, 'preview');
const THEMES = ['light', 'dark'];

const config = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'));

const PALETTE = {
  light: {
    bg: '#FBF3EC', border: '#EAD3CC', text: '#1E0B0C', secondary: '#7A5E5A',
    empty: '#F1E2DD', ramp: ['#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
    accent: '#E1141A', icon: '#9A0B10', highlight: '#FFFFFF', mark: 'rgba(30,11,12,0.08)',
  },
  dark: {
    bg: '#140A0B', border: '#2E1A1C', text: '#FBF3EC', secondary: '#A98F8B',
    empty: '#24100F', ramp: ['#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
    accent: '#E1141A', icon: '#FF5A5E', highlight: '#FFE7E3', mark: 'rgba(255,255,255,0.08)',
  },
};

const FONT_400 = await fs.readFile(path.join(ROOT, 'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'));
const FONT_700 = await fs.readFile(path.join(ROOT, 'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2'));
const fontCache = new Map();

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

// ---------- small helpers ----------

const num = (value) => String(Math.round(value * 100) / 100);
const pct = (seconds, duration) => num((seconds / duration) * 100);
const pad2 = (value) => String(value).padStart(2, '0');
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const sum = (items) => items.reduce((total, item) => total + item, 0);

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}

function rgbToHex(rgb) {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function mix(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex(ca.map((v, i) => v + (cb[i] - v) * t));
}

function rampAt(themeName, t) {
  const stops = PALETTE[themeName].ramp;
  const scaled = clamp(t, 0, 1) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(scaled));
  return mix(stops[i], stops[i + 1], scaled - i);
}

// Seven accent shades (1 = closest to empty, 7 = strongest). 0 is the empty square.
function shade7(themeName, level) {
  if (level <= 0) return PALETTE[themeName].empty;
  return rampAt(themeName, (clamp(level, 1, 7) - 1) / 6);
}

function wrapPlain(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= maxChars || !line) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value ?? 0);
}

function parseDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function isoDay(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function dayLabel(dateStr) {
  const d = parseDay(dateStr);
  return `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function shortDayLabel(dateStr) {
  const d = parseDay(dateStr);
  return `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`;
}

function rangeLabel(start, end) {
  if (!start || !end) return '';
  if (start === end) return dayLabel(start);
  const a = parseDay(start);
  const b = parseDay(end);
  if (a.getUTCFullYear() === b.getUTCFullYear()) {
    if (a.getUTCMonth() === b.getUTCMonth()) return `${pad2(a.getUTCDate())} - ${dayLabel(end)}`;
    return `${shortDayLabel(start)} - ${dayLabel(end)}`;
  }
  return `${dayLabel(start)} - ${dayLabel(end)}`;
}

function pluralize(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

// ---------- sample data (used only when no fetched data exists) ----------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSample() {
  const rng = mulberry32(0x51A7E);
  const rangeStart = Date.UTC(2025, 11, 28); // Sunday before 2026
  const yearStart = Date.UTC(2026, 0, 1);
  const yearEnd = Date.UTC(2026, 11, 27); // today in the sample calendar
  const longestStart = Date.UTC(2026, 6, 8);
  const longestEnd = Date.UTC(2026, 7, 12);
  const currentStart = Date.UTC(2026, 11, 17);
  const weeks = [];
  let total = 0;

  for (let w = 0; w < 53; w += 1) {
    const days = [];
    for (let r = 0; r < 7; r += 1) {
      const time = rangeStart + (w * 7 + r) * DAY_MS;
      const outside = time < yearStart || time > yearEnd;
      let count = 0;
      if (!outside) {
        if (time >= longestStart && time <= longestEnd) {
          count = 1 + Math.floor(rng() * 6);
        } else if (time >= currentStart && time <= yearEnd) {
          count = 1 + Math.floor(rng() * 5);
        } else {
          const roll = rng();
          count = roll < 0.43 ? 0 : roll < 0.72 ? 1 + Math.floor(rng() * 2) : roll < 0.9 ? 3 + Math.floor(rng() * 3) : 6 + Math.floor(rng() * 6);
        }
      }
      total += count;
      days.push({ date: isoDay(new Date(time)), count, weekday: r, outside });
    }
    weeks.push({ days });
  }

  return {
    fetchedAt: null,
    login: config.username,
    sample: true,
    stats: { commits: 186, pullRequests: 14, issues: 9, stars: 7, repos: 12, followers: 12 },
    languages: {
      totalBytes: 1210000,
      items: [
        { name: 'JavaScript', size: 480000 },
        { name: 'C++', size: 250000 },
        { name: 'Python', size: 190000 },
        { name: 'C', size: 130000 },
        { name: 'TypeScript', size: 100000 },
        { name: 'HTML', size: 60000 },
      ],
    },
    calendar: { total, rangeLabel: '2026', start: '2026-01-01', end: '2026-12-27', weeks },
  };
}

async function loadData() {
  try {
    const raw = await fs.readFile(path.join(HERE, 'data', 'github.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const hasCalendar = parsed?.calendar?.weeks?.length > 0;
    const hasStats = parsed?.stats && typeof parsed.stats.commits === 'number';
    if (hasCalendar && hasStats && parsed.sample === false) return { data: parsed, isSample: false };
  } catch {
    // No fetched data yet. Fall through to the sample.
  }
  return { data: makeSample(), isSample: true };
}

const { data, isSample } = await loadData();

// ---------- calendar + language maths ----------

function computeStreaks(calendar) {
  const days = calendar.weeks.flatMap((w) => w.days).filter((d) => !d.outside).sort((a, b) => a.date.localeCompare(b.date));
  let longest = { length: 0, start: '', end: '' };
  let run = null;
  for (const day of days) {
    if (day.count > 0) {
      if (!run) run = { length: 1, start: day.date, end: day.date };
      else { run.length += 1; run.end = day.date; }
      if (run.length > longest.length) longest = { ...run };
    } else {
      run = null;
    }
  }
  let current = { length: 0, start: '', end: '' };
  let idx = days.length - 1;
  if (idx >= 0 && days[idx].count === 0) idx -= 1; // yesterday still counts as a live streak
  if (idx >= 0 && days[idx].count > 0) {
    const end = idx;
    while (idx >= 0 && days[idx].count > 0) idx -= 1;
    current = { length: end - idx, start: days[idx + 1].date, end: days[end].date };
  }
  return { longest, current, days };
}

function allocate(items) {
  const total = sum(items.map((i) => i.size));
  if (!total) return [];
  const raw = items.map((i) => (i.size / total) * 100);
  const floored = raw.map(Math.floor);
  let remaining = 100 - sum(floored);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floored[i] += 1;
    remaining -= 1;
  }
  return items.map((item, i) => ({ name: item.name, size: item.size, pct: floored[i] }));
}

function languageEntries(source) {
  const all = (source.languages?.items ?? []).filter((item) => item && item.size > 0).sort((a, b) => b.size - a.size);
  if (!all.length) return [];
  if (all.length <= 6) return allocate(all);
  const top = all.slice(0, 5);
  const otherSize = sum(all.slice(5).map((i) => i.size));
  return allocate([...top, { name: 'Other', size: otherSize }]);
}

function languageColors(themeName, count) {
  const t = PALETTE[themeName];
  const accent = [t.ramp[2], t.ramp[3], t.ramp[1], t.ramp[0], mix(t.ramp[1], t.ramp[2], 0.5), t.secondary];
  return accent.slice(0, count);
}

function contributionLevel(count, thresholds) {
  if (count <= 0) return 0;
  let level = 1;
  for (const threshold of thresholds) if (count > threshold) level += 1;
  return level;
}

function levelThresholds(days) {
  const positive = days.filter((d) => !d.outside && d.count > 0).map((d) => d.count).sort((a, b) => a - b);
  if (!positive.length) return [Infinity, Infinity, Infinity];
  const at = (q) => positive[Math.min(positive.length - 1, Math.floor((positive.length - 1) * q))];
  // Strict "greater than" thresholds ensure at least one day reaches level 4.
  return [at(0.25) - 0.001, at(0.5) - 0.001, at(0.75) - 0.001];
}

const streakInfo = computeStreaks(data.calendar);
const totalContributions = data.calendar.total ?? sum(streakInfo.days.map((d) => d.count));
const langEntries = languageEntries(data);
const statDefs = [
  { key: 'commits', short: 'commits', long: 'commits' },
  { key: 'pullRequests', short: 'PRs', long: 'pull requests' },
  { key: 'issues', short: 'issues', long: 'issues' },
  { key: 'stars', short: 'stars', long: 'stars' },
  { key: 'repos', short: 'repos', long: 'repositories' },
];

// ---------- SVG text + animation helpers ----------

function makeCtx(themeName, width, height) {
  const theme = PALETTE[themeName];
  const texts = new Set();
  return {
    themeName, theme, w: width, h: height, texts,
    addText(value) {
      const str = String(value);
      for (const ch of str) texts.add(ch);
      return esc(str);
    },
  };
}

function T(ctx, x, y, str, opts = {}) {
  const {
    size = 14, weight = 400, fill = ctx.theme.text, anchor = 'start', ls = 0, opacity = 1, cls = '',
  } = opts;
  return `<text x="${num(x)}" y="${num(y)}" font-size="${num(size)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls ? ` letter-spacing="${num(ls)}"` : ''}${opacity !== 1 ? ` opacity="${num(opacity)}"` : ''}${cls ? ` class="${cls}"` : ''}>${ctx.addText(str)}</text>`;
}

function bgRect(theme, w, h, radius = 28) {
  return `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="${radius}" fill="${theme.bg}" stroke="${theme.border}" stroke-width="2"/>`;
}

function fadeProfile({
  name, duration, start = 0.3, end = 0.7, dy = 8, dx = 0, hold = 0.87, clear = 0.93,
}) {
  const h = hold * duration;
  const c = clear * duration;
  return {
    cls: name,
    css: `@keyframes ${name}{0%,${pct(start, duration)}%{opacity:0;transform:translate(${dx}px,${dy}px)}${pct(end, duration)}%,${pct(h, duration)}%{opacity:1;transform:translate(0px,0px)}${pct(c, duration)}%,100%{opacity:0;transform:translate(${dx}px,${dy}px)}}.${name}{animation:${name} ${duration}s linear infinite both;transform-box:fill-box;transform-origin:center}`,
  };
}

function popProfile({
  key, duration, steps, start = 0.3, stagger = 2, pop = 0.32, hold = 0.87, clear = 0.93, from = 0.2, overshoot = 1.07,
}) {
  const rules = [];
  const keyframes = [];
  const h = hold * duration;
  const c = clear * duration;
  for (let k = 0; k < steps; k += 1) {
    const s = start + (steps <= 1 ? 0 : (stagger * k) / (steps - 1));
    const e = s + pop;
    const name = `${key}${k}`;
    keyframes.push(`@keyframes ${name}{0%,${pct(s, duration)}%{opacity:0;transform:scale(${from})}${pct(s + pop * 0.65, duration)}%{opacity:1;transform:scale(${overshoot})}${pct(e, duration)}%,${pct(h, duration)}%{opacity:1;transform:scale(1)}${pct(c, duration)}%,100%{opacity:0;transform:scale(${from})}}`);
    rules.push(`.${name}{animation:${name} ${duration}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
  }
  return { cls: (k) => `${key}${k}`, css: `${keyframes.join('')}${rules.join('')}` };
}

function dropProfile({
  key, duration, steps, start = 0.5, stagger = 2, fall = 0.4, hold = 0.87, clear = 0.93,
}) {
  const rules = [];
  const keyframes = [];
  const h = hold * duration;
  const c = clear * duration;
  for (let k = 0; k < steps; k += 1) {
    const s = start + (steps <= 1 ? 0 : (stagger * k) / (steps - 1));
    const name = `${key}${k}`;
    keyframes.push(`@keyframes ${name}{0%,${pct(s, duration)}%{opacity:0;transform:translateY(-30px) scale(.92)}${pct(s + fall * 0.58, duration)}%{opacity:1;transform:translateY(3px) scale(1.03)}${pct(s + fall, duration)}%,${pct(h, duration)}%{opacity:1;transform:translateY(0px) scale(1)}${pct(c, duration)}%,100%{opacity:0;transform:translateY(10px) scale(.85)}}`);
    rules.push(`.${name}{animation:${name} ${duration}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
  }
  return { cls: (k) => `${key}${k}`, css: `${keyframes.join('')}${rules.join('')}` };
}

// A horizontal flip used by the stack tiles.
function flipProfile({
  key, duration, steps, start = 0.4, stagger = 3.7, pop = 0.5, hold = 0.87, clear = 0.93,
}) {
  const rules = [];
  const keyframes = [];
  const h = hold * duration;
  const c = clear * duration;
  for (let k = 0; k < steps; k += 1) {
    const s = start + (steps <= 1 ? 0 : (stagger * k) / (steps - 1));
    const name = `${key}${k}`;
    keyframes.push(`@keyframes ${name}{0%,${pct(s, duration)}%{opacity:0;transform:scaleX(.04)}${pct(s + pop * 0.55, duration)}%{opacity:1;transform:scaleX(1.07)}${pct(s + pop, duration)}%,${pct(h, duration)}%{opacity:1;transform:scaleX(1)}${pct(c, duration)}%,100%{opacity:0;transform:scaleX(.05)}}`);
    rules.push(`.${name}{animation:${name} ${duration}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
  }
  return { cls: (k) => `${key}${k}`, css: `${keyframes.join('')}${rules.join('')}` };
}

async function fontBase64(weight, chars) {
  const key = `${weight}|${chars}`;
  if (!fontCache.has(key)) {
    const source = weight === 700 ? FONT_700 : FONT_400;
    const subset = await subsetFont(source, chars || ' ', { targetFormat: 'woff2' });
    fontCache.set(key, subset.toString('base64'));
  }
  return fontCache.get(key);
}

async function finishSvg(ctx, { body, defs = '', css = '' }) {
  const chars = [...ctx.texts].sort().join('') || ' ';
  const [regular, bold] = await Promise.all([fontBase64(400, chars), fontBase64(700, chars)]);
  const fontCss = `@font-face{font-family:'JetBrains Mono';font-style:normal;font-weight:400;src:url(data:font/woff2;base64,${regular}) format('woff2')}@font-face{font-family:'JetBrains Mono';font-style:normal;font-weight:700;src:url(data:font/woff2;base64,${bold}) format('woff2')}text{font-family:'JetBrains Mono','Courier New',monospace}@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ctx.w}" height="${ctx.h}" viewBox="0 0 ${ctx.w} ${ctx.h}" fill="none">${defs ? `<defs>${defs}</defs>` : ''}<style>${fontCss}${css}</style>${body}</svg>\n`;
}

function headerBlock(ctx, { title, subtitle, sample = false, rightText = '', duration, cls }) {
  const t = ctx.theme;
  const badge = sample
    ? `<g class="${cls}"><rect x="${ctx.w - 152}" y="31" width="112" height="27" rx="8" fill="${t.empty}" stroke="${t.border}" stroke-width="1.5"/><rect x="${ctx.w - 140}" y="41" width="7" height="7" rx="2" fill="${t.accent}"/>${T(ctx, ctx.w - 126, 49, 'Sample data', { size: 11.5, fill: t.secondary })}</g>`
    : '';
  const right = rightText ? `<g class="${cls}">${T(ctx, ctx.w - 40, 53, rightText, { size: 12, fill: t.secondary, anchor: 'end' })}</g>` : '';
  return {
    body: `<g class="${cls}"><rect x="40" y="40" width="10" height="10" rx="2.5" fill="${t.accent}"/>${T(ctx, 58, 53, title, { size: 19, weight: 700, ls: 2.2 })}${T(ctx, 40, 81, subtitle, { size: 12.5, fill: t.secondary })}</g>${badge}${right}`,
    css: fadeProfile({ name: cls, duration, start: 0.2, end: 0.65, hold: 0.87, clear: 0.93 }).css,
  };
}

function iconMarkup(iconKey, x, y, size, color) {
  const scale = size / 24;
  const icon = icons[iconKey];
  if (icon?.path) {
    return `<g transform="translate(${num(x)} ${num(y)}) scale(${num(scale)})"><path fill="${color}" d="${icon.path}"/></g>`;
  }
  // simple-icons does not ship a LinkedIn mark, so draw a simple line icon.
  return `<g transform="translate(${num(x)} ${num(y)}) scale(${num(scale)})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 10.5V17"/><circle cx="8" cy="7.1" r="1.15" fill="${color}" stroke="none"/><path d="M12 17v-3.8a2.6 2.6 0 0 1 5.2 0V17"/><path d="M12 10.5V17"/></g>`;
}

// ---------- 1. header ----------

async function computePortrait(photoFile, crop) {
  const SIZE = 160; // 4 x 4 analysis pixels per portrait square
  const CELL = 40;
  const { data: raw, info } = await sharp(photoFile)
    .rotate()
    .extract({ left: crop.x, top: crop.y, width: crop.size, height: crop.size })
    .resize(SIZE, SIZE, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  const total = SIZE * SIZE;
  const luma = new Float32Array(total);
  const spread = new Float32Array(total);
  const bgLike = new Uint8Array(total);

  for (let i = 0; i < total; i += 1) {
    const r = raw[i * channels];
    const g = raw[i * channels + 1];
    const b = raw[i * channels + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    spread[i] = Math.max(r, g, b) - Math.min(r, g, b);
    bgLike[i] = luma[i] < 36 && spread[i] < 12 ? 1 : 0;
  }

  // Flood fill the plain background from the image border.
  const bg = new Uint8Array(total);
  const queue = [];
  const push = (x, y) => {
    const i = y * SIZE + x;
    if (bgLike[i] && !bg[i]) { bg[i] = 1; queue.push(i); }
  };
  for (let x = 0; x < SIZE; x += 1) { push(x, 0); push(x, SIZE - 1); }
  for (let y = 0; y < SIZE; y += 1) { push(0, y); push(SIZE - 1, y); }
  for (let head = 0; head < queue.length; head += 1) {
    const i = queue[head];
    const x = i % SIZE;
    const y = Math.floor(i / SIZE);
    if (x > 0) push(x - 1, y);
    if (x < SIZE - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < SIZE - 1) push(x, y + 1);
  }

  const tones = new Float32Array(CELL * CELL);
  const subject = [];
  const bgFrac = new Float32Array(CELL * CELL);
  for (let cy = 0; cy < CELL; cy += 1) {
    for (let cx = 0; cx < CELL; cx += 1) {
      let bgCount = 0;
      let lumSum = 0;
      let lumCount = 0;
      for (let py = 0; py < 4; py += 1) {
        for (let px = 0; px < 4; px += 1) {
          const x = cx * 4 + px;
          const y = cy * 4 + py;
          const i = y * SIZE + x;
          if (bg[i]) bgCount += 1;
          else { lumSum += luma[i]; lumCount += 1; }
        }
      }
      const cellIndex = cy * CELL + cx;
      bgFrac[cellIndex] = bgCount / 16;
      if (bgCount / 16 >= 0.72 || lumCount === 0) {
        tones[cellIndex] = -1;
      } else {
        const value = lumSum / lumCount;
        tones[cellIndex] = value;
        subject.push(value);
      }
    }
  }

  subject.sort((a, b) => a - b);
  const q = (p) => subject[Math.min(subject.length - 1, Math.floor((subject.length - 1) * p))] ?? 0;
  const low = q(0.08);
  const high = q(0.96);
  const matrix = [];
  for (let cy = 0; cy < CELL; cy += 1) {
    const row = [];
    for (let cx = 0; cx < CELL; cx += 1) {
      const value = tones[cy * CELL + cx];
      if (value < 0) row.push({ empty: true, tone: 0 });
      else {
        const normalized = clamp((value - low) / Math.max(1, high - low), 0, 1);
        row.push({ empty: false, tone: Math.pow(normalized, 0.72) });
      }
    }
    matrix.push(row);
  }
  return matrix;
}

function nameGrid(x0, y0, cell = 14, gap = 4) {
  const font = {
    N: ['10001', '11001', '10101', '10101', '10011', '10001', '10001'],
    I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
    K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
    H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  };
  const name = String(config.name).toUpperCase();
  const letters = new Set();
  name.split('').forEach((ch, index) => {
    const glyph = font[ch];
    if (!glyph) return;
    const offset = index * 6;
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (glyph[r][c] === '1') letters.add(`${offset + c},${r}`);
      }
    }
  });
  const cols = Math.max(1, name.length * 6 - 1);
  const step = cell + gap;
  return {
    letters, cols, rows: 7, cell, gap, step, x0, y0,
    width: cols * cell + (cols - 1) * gap,
    height: 7 * cell + 6 * gap,
    rect(col, row) { return { x: x0 + col * step, y: y0 + row * step }; },
  };
}

async function buildHeader(themeName, portrait) {
  const W = 1280, H = 420, D = 13;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];

  // Left: 40 x 40 portrait grid.
  const pStep = 9.6, pCell = 8.2, pX = 56, pY = 18.7;
  const portraitAnim = popProfile({ key: 'pp', duration: D, steps: 100, start: 0.3, stagger: 2.2, pop: 0.34, hold: 0.87, clear: 0.93 });
  const portraitCss = [];
  for (let r = 0; r < 40; r += 1) {
    for (let c = 0; c < 40; c += 1) {
      const info = portrait[r][c];
      let level = 0;
      if (!info.empty) {
        // Light mode flips the tone map: dark hair takes the deepest ink, highlights stay pale.
        const effective = themeName === 'dark' ? info.tone : 1 - info.tone;
        level = 1 + Math.min(6, Math.floor(effective * 7));
      }
      const bucket = Math.min(99, Math.round(((c * 0.65 + r * 0.35) / 39) * 99));
      portraitCss.push(`<rect x="${num(pX + c * pStep)}" y="${num(pY + r * pStep)}" width="${pCell}" height="${pCell}" rx="2.2" fill="${shade7(themeName, level)}" class="pp${bucket}"/>`);
    }
  }
  body.push(`<g>${portraitCss.join('')}</g>`);

  const split = fadeProfile({ name: 'hdr', duration: D, start: 0.25, end: 0.7, hold: 0.87, clear: 0.93 });
  body.push(`<g class="hdr"><line x1="484" y1="42" x2="484" y2="378" stroke="${th.border}" stroke-width="2"/></g>`);

  // Right: name grid first shows a random contribution graph, then the letters light up.
  const grid = nameGrid(566, 64);
  const rng = mulberry32([...config.name].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7));
  const nameCss = [];
  const nameCells = [];
  const clipRects = [];
  const nameHold = 0.87 * D;
  const nameClear = 0.93 * D;

  for (let c = 0; c < grid.cols; c += 1) {
    const appearStart = 0.3 + c * 0.05;
    const appearEnd = appearStart + 0.28;
    const lightStart = 2.35 + c * 0.065;
    const lightEnd = lightStart + 0.24;
    const kf = `hc${c}`;
    nameCss.push(`@keyframes ${kf}{0%,${pct(appearStart, D)}%{opacity:0;transform:scale(.25);fill:var(--from)}${pct(appearStart + 0.19, D)}%{opacity:1;transform:scale(1.06)}${pct(appearEnd, D)}%,${pct(lightStart, D)}%{opacity:1;transform:scale(1);fill:var(--from)}${pct(lightEnd, D)}%,${pct(nameHold, D)}%{opacity:1;transform:scale(1);fill:var(--to)}${pct(nameClear, D)}%,100%{opacity:0;transform:scale(.25);fill:var(--to)}}.${kf}{animation:${kf} ${D}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
  }
  for (let r = 0; r < 7; r += 1) {
    for (let c = 0; c < grid.cols; c += 1) {
      const isLetter = grid.letters.has(`${c},${r}`);
      const roll = rng();
      const initial = roll < 0.18 ? 0 : roll < 0.42 ? 1 : roll < 0.66 ? 2 : roll < 0.86 ? 3 : 4;
      const from = initial === 0 ? th.empty : shade7(themeName, initial + 1);
      const toLevel = r <= 1 ? 5 : r <= 4 ? 6 : 7;
      const to = isLetter ? shade7(themeName, toLevel) : th.empty;
      const { x, y } = grid.rect(c, r);
      nameCells.push(`<rect x="${num(x)}" y="${num(y)}" width="${grid.cell}" height="${grid.cell}" rx="3.4" fill="${to}" style="--from:${from};--to:${to}" class="hc${c}"/>`);
      if (isLetter) clipRects.push(`<rect x="${num(x)}" y="${num(y)}" width="${grid.cell}" height="${grid.cell}" rx="3.4"/>`);
    }
  }
  body.push(`<g class="hdr">${T(ctx, 566, 48, '// whoami --name', { size: 12, fill: th.secondary })}${T(ctx, 1192, 207, 'contrib graph -> name', { size: 11, fill: th.secondary, anchor: 'end', ls: 0.8 })}</g>`);
  body.push(`<g>${nameCells.join('')}</g>`);

  // Right: role + location.
  const roleLines = wrapPlain(config.role, 62);
  const roleSvg = roleLines.map((line, i) => T(ctx, 566, 236 + i * 30, line, { size: 18 })).join('');
  const locY = 236 + roleLines.length * 30 + 8;
  const pinY = locY - 17;
  const pin = `<g transform="translate(566 ${num(pinY)})"><path d="M9 20.5C9 20.5 15 15.2 15 9.5A6 6 0 1 0 3 9.5C3 15.2 9 20.5 9 20.5Z" stroke="${th.secondary}" stroke-width="1.8" stroke-linejoin="round"/><rect x="6.6" y="7.1" width="4.8" height="4.8" rx="1.4" fill="${th.accent}"/></g>`;
  body.push(`<g class="hdr">${roleSvg}${pin}${T(ctx, 592, locY, config.location, { size: 17, fill: th.secondary })}${T(ctx, 566, 388, 'PORTRAIT 40x40 / 7 SHADES / LIGHT FLIPS DARK', { size: 11, fill: th.secondary, ls: 0.7 })}</g>`);

  const sweepKey = `@keyframes sweep{0%,37%{opacity:0;transform:translateX(0px)}38.5%{opacity:.95;transform:translateX(10px)}47.5%{opacity:0;transform:translateX(760px)}100%{opacity:0;transform:translateX(760px)}}.sweep{opacity:0;animation:sweep ${D}s linear infinite both}`;
  const defs = `<clipPath id="nameClip">${clipRects.join('')}</clipPath><linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${th.highlight}" stop-opacity="0"/><stop offset="0.5" stop-color="${th.highlight}" stop-opacity="0.82"/><stop offset="1" stop-color="${th.highlight}" stop-opacity="0"/></linearGradient>`;
  body.push(`<g clip-path="url(#nameClip)"><g class="sweep"><rect x="498" y="24" width="118" height="238" fill="url(#sweepGrad)" transform="rotate(16 557 143)"/></g></g>`);

  const css = `${portraitAnim.css}${split.css}${nameCss.join('')}${sweepKey}`;
  return {
    svg: await finishSvg(ctx, { body: body.join(''), defs, css }),
    w: W, h: H,
    alt: `${config.name}: ${config.role} Based in ${config.location}. Portrait redrawn as a 40 by 40 square grid, name in a 5 by 7 pixel font on a contribution graph.`,
  };
}

// ---------- 2. about / git log ----------

function shortHash(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 7);
}

async function buildAbout(themeName) {
  const W = 1280, H = 408, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const rows = config.about.slice(0, 4).map((item, i) => ({
    ...item, hash: shortHash(item.message), y: 112 + i * 62, head: i === 0,
  }));
  const body = [bgRect(th, W, H)];

  // Window bar.
  const winFade = fadeProfile({ name: 'ui', duration: D, start: 0.2, end: 0.65, hold: 0.87, clear: 0.93 });
  body.push(`<g class="ui"><rect x="40" y="26" width="8" height="8" rx="2" fill="${th.ramp[0]}"/><rect x="54" y="26" width="8" height="8" rx="2" fill="${th.ramp[1]}"/><rect x="68" y="26" width="8" height="8" rx="2" fill="${th.ramp[2]}"/>${T(ctx, 94, 35, 'git log --graph --oneline --decorate', { size: 12.5, fill: th.secondary })}${T(ctx, 1238, 35, '~/about', { size: 12.5, fill: th.secondary, anchor: 'end' })}<line x1="2" y1="56" x2="1278" y2="56" stroke="${th.border}" stroke-width="2"/></g>`);

  // Graph: a main lane and an accent branch that draws downward.
  const mainY0 = rows[0].y - 4, mainY3 = rows[3].y - 4;
  body.push(`<path class="graphMain" d="M52 ${mainY0} L52 ${mainY3}" pathLength="100" stroke="${th.ramp[0]}" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="100" stroke-dashoffset="0"/>`);
  body.push(`<path class="graphBranch" d="M52 ${rows[0].y - 4} C52 ${rows[0].y + 30} 78 ${rows[1].y - 30} 78 ${rows[1].y - 4} L78 ${rows[1].y + 28} C78 ${rows[2].y - 12} 52 ${rows[2].y - 6} 52 ${rows[2].y - 4}" pathLength="100" stroke="${th.accent}" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="100" stroke-dashoffset="0"/>`);

  const css = [winFade.css];
  css.push(`@keyframes graphMain{0%,${pct(0.5, D)}%{opacity:0;stroke-dashoffset:100}${pct(0.9, D)}%{opacity:1;stroke-dashoffset:100}${pct(4.4, D)}%,${pct(0.87 * D, D)}%{opacity:1;stroke-dashoffset:0}${pct(0.93 * D, D)}%,100%{opacity:0;stroke-dashoffset:0}}.graphMain{animation:graphMain ${D}s linear infinite both}`);
  css.push(`@keyframes graphBranch{0%,${pct(1.3, D)}%{opacity:0;stroke-dashoffset:100}${pct(1.8, D)}%{opacity:1;stroke-dashoffset:100}${pct(4.8, D)}%,${pct(0.87 * D, D)}%{opacity:1;stroke-dashoffset:0}${pct(0.93 * D, D)}%,100%{opacity:0;stroke-dashoffset:0}}.graphBranch{animation:graphBranch ${D}s linear infinite both}`);

  const rowPop = popProfile({ key: 'node', duration: D, steps: rows.length, start: 0.7, stagger: 2.6, pop: 0.3, hold: 0.87, clear: 0.93 });

  rows.forEach((row, i) => {
    const start = 0.65 + i * 0.62;
    const end = start + 0.38;
    const hold = 0.87 * D;
    const clear = 0.93 * D;
    const kf = `logRow${i}`;
    css.push(`@keyframes ${kf}{0%,${pct(start, D)}%{opacity:0;transform:translateX(-12px)}${pct(end, D)}%,${pct(hold, D)}%{opacity:1;transform:translateX(0px)}${pct(clear, D)}%,100%{opacity:0;transform:translateX(-8px)}}.${kf}{animation:${kf} ${D}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
    const isBranch = i === 1;
    const nx = isBranch ? 78 : 52;
    const nodeLevel = i === 0 ? 7 : i === 1 ? 5 : i === 2 ? 6 : 4;
    const node = `<rect x="${nx - 5.5}" y="${row.y - 9.5}" width="11" height="11" rx="2.6" fill="${shade7(themeName, nodeLevel)}" class="node${i}"/>`;
    const head = row.head ? T(ctx, 186, row.y, '(HEAD -> main)', { size: 12, weight: 700, fill: th.accent }) : '';
    body.push(`<g class="${kf}">${node}${T(ctx, 108, row.y, row.hash, { size: 12, weight: 700, fill: th.accent })}${head}${T(ctx, 300, row.y, row.message, { size: 12, fill: th.text })}${T(ctx, 1238, row.y, row.date, { size: 12, fill: th.secondary, anchor: 'end' })}</g>`);
  });

  const commitWord = rows.length === 1 ? 'commit' : 'commits';
  body.push(`<g class="ui">${T(ctx, 108, 376, `${rows.length} ${commitWord} / newest first`, { size: 12, fill: th.secondary })}${T(ctx, 1238, 376, 'main', { size: 12, weight: 700, fill: th.accent, anchor: 'end' })}</g>`);

  css.push(rowPop.css);
  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: css.join('') }),
    w: W, h: H,
    alt: `Git log graph with ${rows.length} commits, newest first: ${rows.map((r) => `${r.date}: ${r.message}`).join(' ')}`,
  };
}

// ---------- 3. stack ----------

async function buildStack(themeName) {
  const W = 1280, H = 412, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const head = headerBlock(ctx, { title: 'STACK', subtitle: 'tools I build with / eight square tiles per row', rightText: `${config.stack.length} TOOLS`, duration: D, cls: 'hdr' });
  body.push(head.body);

  const items = config.stack.slice(0, 16);
  const tile = 132, gapX = 18, cols = 8, x0 = (W - (cols * tile + (cols - 1) * gapX)) / 2, y0 = 96, gapY = 16;
  const flip = flipProfile({ key: 'flip', duration: D, steps: items.length, start: 0.42, stagger: 3.0, pop: 0.5, hold: 0.87, clear: 0.93 });
  const tiles = [];
  items.forEach((item, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const x = x0 + col * (tile + gapX);
    const y = y0 + row * (tile + gapY);
    const tileLevel = 2 + ((col + row * 2) % 3);
    // The MySQL mark is much wider than it is tall, so fit it by height and center it.
    const iconW = item.icon === 'siMysql' ? 48 : 42;
    const iconH = item.icon === 'siMysql' ? (48 * 286) / 420 : 42;
    const iconX = x + (tile - iconW) / 2;
    const iconY = y + 22 + (42 - iconH) / 2;
    tiles.push(`<g class="flip${i}"><rect x="${num(x)}" y="${num(y)}" width="${tile}" height="${tile}" rx="18" fill="${th.empty}" stroke="${th.border}" stroke-width="1.5"/><rect x="${num(x + 12)}" y="${num(y + 12)}" width="6" height="6" rx="2" fill="${shade7(themeName, tileLevel)}"/>${T(ctx, x + tile - 13, y + 21, pad2(i + 1), { size: 10, fill: th.secondary, anchor: 'end' })}${iconMarkup(item.icon, iconX, iconY, iconW, th.icon)}${T(ctx, x + tile / 2, y + 101, item.name, { size: item.name.length > 10 ? 12.5 : 14.5, weight: 700, anchor: 'middle' })}</g>`);
  });
  body.push(tiles.join(''));
  const defs = `<clipPath id="cardClip"><rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="27"/></clipPath>`;
  const footer = `<g class="hdr">${T(ctx, 40, 394, '16 squares / one stack', { size: 11.5, fill: th.secondary })}${T(ctx, W - 40, 394, 'flip order: left to right, top to bottom', { size: 11.5, fill: th.secondary, anchor: 'end' })}</g>`;

  return {
    svg: await finishSvg(ctx, { body: `<g clip-path="url(#cardClip)">${body.join('')}${footer}</g>`, defs, css: `${head.css}${flip.css}` }),
    w: W, h: H,
    alt: `Tech stack: ${config.stack.map((s) => s.name).join(', ')}. Shown as sixteen square tiles with logos that flip in one by one.`,
  };
}

// ---------- 4. stats ----------

async function buildStats(themeName) {
  const W = 630, H = 560, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const head = headerBlock(ctx, { title: 'STATS', subtitle: 'commits / PRs / issues / stars / repos', sample: isSample, duration: D, cls: 'hdr' });
  body.push(head.body);

  const values = statDefs.map((def) => data.stats[def.key] ?? 0);
  const maxValue = Math.max(1, ...values);
  const levels = values.map((value) => clamp(Math.ceil((Math.log10(value + 1) / Math.log10(maxValue + 1)) * 6), 1, 6));
  const baseY = 444, block = 34, bGap = 7, step = block + bGap;
  const centers = Array.from({ length: 5 }, (_, i) => 98 + i * 108.4);

  // One bucket per block, counted from bottom to top, tower by tower.
  const placements = [];
  levels.forEach((level, tower) => {
    for (let j = 0; j < level; j += 1) placements.push({ tower, j, level });
  });
  const blocks = dropProfile({ key: 'blk', duration: D, steps: placements.length, start: 0.55, stagger: 2.9, fall: 0.4, hold: 0.87, clear: 0.93 });
  const valuePop = popProfile({ key: 'val', duration: D, steps: 5, start: 0.7, stagger: 3.1, pop: 0.3, hold: 0.87, clear: 0.93, from: 0.6, overshoot: 1.05 });
  const labelsAnim = popProfile({ key: 'lbl', duration: D, steps: 5, start: 0.4, stagger: 0.9, pop: 0.3, hold: 0.87, clear: 0.93 });

  const svgBlocks = placements.map(({ tower, j, level }, k) => {
    const shade = level === 1 ? 7 : Math.round(3 + (j / (level - 1)) * 4);
    const x = centers[tower] - block / 2;
    const y = baseY - (j + 1) * block - j * bGap;
    return `<rect x="${num(x)}" y="${num(y)}" width="${block}" height="${block}" rx="8" fill="${shade7(themeName, shade)}" class="blk${k}"/>`;
  });

  const svgValues = values.map((value, i) => T(ctx, centers[i], baseY - levels[i] * step + bGap - 17, formatNumber(value), { size: 28, weight: 700, anchor: 'middle', cls: `val${i}` }));
  const svgLabels = statDefs.map((def, i) => T(ctx, centers[i], 484, def.short, { size: 15, weight: 700, anchor: 'middle', cls: `lbl${i}` }));

  body.push(`<line x1="40" y1="444" x2="590" y2="444" stroke="${th.border}" stroke-width="1.5" stroke-dasharray="3 7" stroke-linecap="round" class="hdr"/>`);
  body.push(svgBlocks.join(''));
  body.push(svgValues.join(''));
  body.push(svgLabels.join(''));
  body.push(`<g class="hdr">${T(ctx, 40, 532, 'each tower = stacked square blocks', { size: 11.5, fill: th.secondary })}${T(ctx, 590, 532, 'LOG SCALE', { size: 11.5, weight: 700, fill: th.secondary, anchor: 'end', ls: 1.4 })}</g>`);

  const altStats = statDefs.map((def, i) => `${formatNumber(values[i])} ${def.long}`).join(', ');
  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: `${head.css}${blocks.css}${valuePop.css}${labelsAnim.css}` }),
    w: W, h: H,
    alt: `GitHub stats${isSample ? ' (sample data)' : ''}: ${altStats}. Values are shown as towers of stacked square blocks on a log scale.`,
  };
}

// ---------- 5. languages ----------

async function buildLanguages(themeName) {
  const W = 630, H = 560, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const head = headerBlock(ctx, { title: 'LANGUAGES', subtitle: 'share of code by bytes / one square is one percent', sample: isSample, duration: D, cls: 'hdr' });
  body.push(head.body);

  const entries = langEntries.length ? langEntries : makeSample().languages.items.map((i) => ({ ...i, pct: Math.floor(i.size / 12.1) })).slice(0, 6);
  const colors = languageColors(themeName, entries.length);
  const cells = [];
  entries.forEach((entry, index) => {
    for (let k = 0; k < entry.pct; k += 1) cells.push(index);
  });
  while (cells.length < 100) cells.push(0);
  cells.length = 100;

  const gridX = 40, gridY = 132, cell = 30, gap = 5.5, step = cell + gap;
  const baseRects = [];
  for (let i = 0; i < 100; i += 1) {
    const col = i % 10, row = Math.floor(i / 10);
    baseRects.push(`<rect x="${num(gridX + col * step)}" y="${num(gridY + row * step)}" width="${cell}" height="${cell}" rx="6.5" fill="${th.empty}"/>`);
  }
  const fillAnim = popProfile({ key: 'lg', duration: D, steps: 100, start: 0.5, stagger: 3.4, pop: 0.24, hold: 0.87, clear: 0.93, from: 0.25 });
  const fillRects = cells.map((langIndex, i) => {
    const col = i % 10, row = Math.floor(i / 10);
    return `<rect x="${num(gridX + col * step)}" y="${num(gridY + row * step)}" width="${cell}" height="${cell}" rx="6.5" fill="${colors[langIndex]}" class="lg${i}"/>`;
  });
  body.push(`<g>${baseRects.join('')}</g><g>${fillRects.join('')}</g>`);

  const legendAnim = fadeProfile({ name: 'legend', duration: D, start: 0.35, end: 0.9, dy: 5, hold: 0.87, clear: 0.93 });
  const legendRows = entries.map((entry, i) => {
    const y = 145 + i * 43;
    const nameSize = Math.min(14, 118 / Math.max(1, entry.name.length * 0.6));
    return `<g class="legend"><rect x="420" y="${num(y - 12)}" width="13" height="13" rx="3.5" fill="${colors[i]}"/>${T(ctx, 443, y, entry.name, { size: nameSize, weight: 700 })}${T(ctx, 592, y, `${entry.pct}%`, { size: 14, weight: 700, anchor: 'end' })}</g>`;
  });
  body.push(legendRows.join(''));
  body.push(`<g class="hdr">${T(ctx, 40, 526, '1 square = 1%', { size: 12, fill: th.secondary })}${T(ctx, 592, 526, '100 squares = 100%', { size: 12, fill: th.secondary, anchor: 'end' })}</g>`);

  const altLangs = entries.map((e) => `${e.name} ${e.pct}%`).join(', ');
  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: `${head.css}${fillAnim.css}${legendAnim.css}` }),
    w: W, h: H,
    alt: `Language share${isSample ? ' (sample data)' : ''}: ${altLangs}. A 10 by 10 grid of squares fills one square at a time.`,
  };
}

// ---------- 6. streak ----------

async function buildStreak(themeName) {
  const W = 1280, H = 420, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const sub = `${data.calendar.rangeLabel || 'contribution graph'} / every square is one day`;
  const head = headerBlock(ctx, { title: 'CONTRIBUTION GRAPH', subtitle: sub, sample: isSample, duration: D, cls: 'hdr' });
  body.push(head.body);

  const weeks = data.calendar.weeks;
  const thresholds = levelThresholds(streakInfo.days);
  const gridX = 78, gridY = 170, cell = 12, gap = 3.4, step = cell + gap;
  const graphWidth = weeks.length * step - gap;
  const gridBottom = gridY + 7 * step - gap;

  // Month labels sit above the first column that belongs to a new month.
  const monthLabels = [];
  let previousMonth = null;
  weeks.forEach((week, col) => {
    const inside = week.days.find((d) => !d.outside) ?? week.days[0];
    if (!inside) return;
    const month = parseDay(inside.date).getUTCMonth();
    if (month !== previousMonth) {
      monthLabels.push(T(ctx, gridX + col * step, 158, MONTHS[month], { size: 11, fill: th.secondary }));
      previousMonth = month;
    }
  });
  // Weekday labels.
  const weekdayLabels = [['Mon', 1], ['Wed', 3], ['Fri', 5]].map(([label, row]) => T(ctx, 42, gridY + row * step + 10, label, { size: 10.5, fill: th.secondary })).join('');
  body.push(`<g class="hdr">${monthLabels.join('')}${weekdayLabels}</g>`);

  const colAnim = popProfile({ key: 'cg', duration: D, steps: weeks.length, start: 0.3, stagger: 2.6, pop: 0.26, hold: 0.87, clear: 0.93, from: 0.25 });
  const baseRects = [];
  const dayPos = new Map();
  weeks.forEach((week, col) => {
    week.days.forEach((day, row) => {
      const x = gridX + col * step;
      const y = gridY + row * step;
      if (day.outside) {
        baseRects.push(`<rect x="${num(x)}" y="${num(y)}" width="${cell}" height="${cell}" rx="3.2" fill="${th.empty}" opacity="0.35"/>`);
        return;
      }
      dayPos.set(day.date, { x, y, col, row, day });
      const level = contributionLevel(day.count, thresholds);
      const fill = level === 0 ? th.empty : shade7(themeName, level + 1);
      baseRects.push(`<rect x="${num(x)}" y="${num(y)}" width="${cell}" height="${cell}" rx="3.2" fill="${fill}" class="cg${col}"/>`);
    });
  });
  body.push(`<g>${baseRects.join('')}</g>`);

  // Longest streak overlay: one square lights up at a time.
  const streakDays = [];
  if (streakInfo.longest.length > 0) {
    let cursor = parseDay(streakInfo.longest.start);
    const end = parseDay(streakInfo.longest.end);
    while (cursor <= end) {
      const pos = dayPos.get(isoDay(cursor));
      if (pos) streakDays.push(pos);
      cursor = new Date(cursor.getTime() + DAY_MS);
    }
  }
  const streakPop = popProfile({ key: 'ls', duration: D, steps: Math.max(1, streakDays.length), start: 2.85, stagger: 1.6, pop: 0.22, hold: 0.87, clear: 0.93, from: 0.35, overshoot: 1.14 });
  const streakRects = streakDays.map((pos, i) => `<rect x="${num(pos.x - 0.7)}" y="${num(pos.y - 0.7)}" width="${cell + 1.4}" height="${cell + 1.4}" rx="3.6" fill="${shade7(themeName, 7)}" class="ls${i}"/>`);
  body.push(`<g>${streakRects.join('')}</g>`);

  // Legend below the graph.
  const legendY = 336;
  const legendSquares = [3, 4, 5, 7].map((level, i) => `<rect x="${num(128 + i * 20)}" y="${legendY - 11}" width="12" height="12" rx="3.2" fill="${shade7(themeName, level)}"/>`).join('');
  body.push(`<g class="hdr">${T(ctx, 78, legendY, 'Less', { size: 12, fill: th.secondary })}${legendSquares}${T(ctx, 216, legendY, 'More', { size: 12, fill: th.secondary })}<rect x="78" y="${legendY + 18}" width="12" height="12" rx="3.2" fill="${shade7(themeName, 7)}"/>${T(ctx, 100, legendY + 29, 'longest streak, one day at a time', { size: 12, fill: th.secondary })}</g>`);

  // Right-hand numbers.
  const panelX = 948;
  body.push(`<g class="hdr"><line x1="922" y1="108" x2="922" y2="376" stroke="${th.border}" stroke-width="2"/>${T(ctx, panelX, 126, 'TOTAL CONTRIBUTIONS', { size: 11, weight: 700, fill: th.secondary, ls: 1.2 })}${T(ctx, panelX, 176, formatNumber(totalContributions), { size: 48, weight: 700 })}${T(ctx, panelX, 198, data.calendar.rangeLabel ? `in ${data.calendar.rangeLabel}` : 'all contributions', { size: 12, fill: th.secondary })}<line x1="${panelX}" y1="218" x2="1238" y2="218" stroke="${th.border}" stroke-width="1.5"/>`);
  body.push(`${T(ctx, panelX, 244, 'CURRENT STREAK', { size: 11, weight: 700, fill: th.secondary, ls: 1.2 })}${T(ctx, panelX, 278, pluralize(streakInfo.current.length, 'day'), { size: 28, weight: 700 })}${T(ctx, panelX, 300, rangeLabel(streakInfo.current.start, streakInfo.current.end) || 'no active streak', { size: 11.5, fill: th.secondary })}`);
  body.push(`${T(ctx, panelX, 332, 'LONGEST STREAK', { size: 11, weight: 700, fill: th.secondary, ls: 1.2 })}${T(ctx, panelX, 366, pluralize(streakInfo.longest.length, 'day'), { size: 28, weight: 700, fill: th.accent })}${T(ctx, panelX, 388, rangeLabel(streakInfo.longest.start, streakInfo.longest.end) || 'no streak yet', { size: 11.5, fill: th.secondary })}</g>`);

  // Fade the whole overlay group on clear/return; the squares inside already loop.
  const css = `${head.css}${colAnim.css}${streakPop.css}`;
  const alt = `Contribution graph for ${data.calendar.rangeLabel || 'the last 12 months'}${isSample ? ' (sample data)' : ''}: ${formatNumber(totalContributions)} total contributions. Current streak: ${pluralize(streakInfo.current.length, 'day')}${streakInfo.current.length ? ` (${rangeLabel(streakInfo.current.start, streakInfo.current.end)})` : ''}. Longest streak: ${pluralize(streakInfo.longest.length, 'day')}${streakInfo.longest.length ? ` (${rangeLabel(streakInfo.longest.start, streakInfo.longest.end)})` : ''}. The longest streak squares light up one day at a time.`;
  return { svg: await finishSvg(ctx, { body: body.join(''), css }), w: W, h: H, alt };
}

// ---------- 7. projects ----------

async function buildProjectsHeading(themeName) {
  const W = 1280, H = 172, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const fade = fadeProfile({ name: 'hdr', duration: D, start: 0.25, end: 0.8, hold: 0.87, clear: 0.93 });
  const pop = popProfile({ key: 'hd', duration: D, steps: 4, start: 0.35, stagger: 0.7, pop: 0.3, hold: 0.87, clear: 0.93 });
  body.push(`<g class="hdr"><rect x="44" y="58" width="16" height="16" rx="4" fill="${th.accent}"/>${T(ctx, 76, 86, 'PROJECTS', { size: 36, weight: 700, ls: 4 })}${T(ctx, 44, 120, 'four builds / web, AI, IoT and embedded systems', { size: 14.5, fill: th.secondary })}${T(ctx, 1236, 86, '04 SELECTED BUILDS', { size: 13, weight: 700, fill: th.secondary, anchor: 'end', ls: 1.6 })}</g>`);
  const squares = [5, 6, 7, 7].map((level, i) => `<rect x="${1168 + i * 19}" y="104" width="12" height="12" rx="3.2" fill="${shade7(themeName, level)}" class="hd${i}"/>`).join('');
  body.push(squares);
  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: `${fade.css}${pop.css}` }),
    w: W, h: H,
    alt: `Projects: ${config.projects.map((p) => p.name).join(', ')}.`,
  };
}

async function buildProjectCard(themeName, project, index) {
  const W = 630, H = 270, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const nameFade = fadeProfile({ name: 'nameIn', duration: D, start: 0.3, end: 0.85, dy: 7, hold: 0.87, clear: 0.93 });
  const descFade = fadeProfile({ name: 'descIn', duration: D, start: 0.6, end: 1.15, dy: 7, hold: 0.87, clear: 0.93 });
  const footFade = fadeProfile({ name: 'footIn', duration: D, start: 0.85, end: 1.35, dy: 5, hold: 0.87, clear: 0.93 });
  const tagPop = popProfile({ key: 'tag', duration: D, steps: project.tags.length, start: 0.95, stagger: 0.5, pop: 0.3, hold: 0.87, clear: 0.93 });

  body.push(`<g class="nameIn"><rect x="40" y="36" width="8" height="8" rx="2.2" fill="${th.accent}"/>${T(ctx, 58, 60, project.name, { size: 27, weight: 700 })}${T(ctx, 590, 46, `REPO ${pad2(index + 1)} / 04`, { size: 11, weight: 700, fill: th.secondary, anchor: 'end', ls: 1.3 })}<g transform="translate(564 50)"><path d="M22 0 L0 22 M6 0 H22 V16" stroke="${th.accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></g></g>`);

  const lines = wrapPlain(project.description, 62).slice(0, 4);
  body.push(`<g class="descIn">${lines.map((line, i) => T(ctx, 40, 106 + i * 24, line, { size: 14.5, fill: th.secondary })).join('')}</g>`);
  body.push(`<g class="footIn"><line x1="40" y1="194" x2="590" y2="194" stroke="${th.border}" stroke-width="1.5"/><rect x="40" y="224.5" width="10" height="10" rx="3" fill="${th.accent}"/>${T(ctx, 60, 234, project.language, { size: 13.5, weight: 700 })}</g>`);

  // Tags are right-aligned.
  const tagSize = 11.5;
  const tagWidths = project.tags.map((tag) => Math.ceil(tag.length * tagSize * 0.6 + 20));
  const totalTagWidth = sum(tagWidths) + 8 * (project.tags.length - 1);
  let cursor = 590 - totalTagWidth;
  const tags = project.tags.map((tag, i) => {
    const w = tagWidths[i];
    const svg = `<g class="tag${i}"><rect x="${num(cursor)}" y="217" width="${w}" height="24" rx="7" fill="${th.empty}" stroke="${th.border}" stroke-width="1.2"/>${T(ctx, cursor + w / 2, 233.5, tag, { size: tagSize, weight: 700, anchor: 'middle' })}</g>`;
    cursor += w + 8;
    return svg;
  });
  body.push(tags.join(''));

  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: `${nameFade.css}${descFade.css}${footFade.css}${tagPop.css}` }),
    w: W, h: H,
    alt: `${project.name}: ${project.description} Main language: ${project.language}. Tags: ${project.tags.join(', ')}.`,
  };
}

// ---------- 8. link buttons ----------

async function buildLinkCard(themeName, link) {
  const W = 630, H = 128, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H, 24)];
  const fade = fadeProfile({ name: 'linkIn', duration: D, start: 0.3, end: 0.85, dy: 5, dx: -4, hold: 0.87, clear: 0.93 });
  const iconCls = 'iconIn';
  const iconAnim = popProfile({ key: iconCls, duration: D, steps: 1, start: 0.4, pop: 0.38, hold: 0.87, clear: 0.93, from: 0.3, overshoot: 1.08 });
  body.push(`<g class="linkIn"><rect x="30" y="46" width="36" height="36" rx="10" fill="${th.empty}" stroke="${th.border}" stroke-width="1.5"/>${iconMarkup(link.icon, 38, 54, 20, th.icon)}${T(ctx, 86, 71, link.label, { size: 25, weight: 700 })}<g transform="translate(570 50)"><path d="M20 0 L0 20 M5 0 H20 V15" stroke="${th.secondary}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g></g>`);
  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: `${fade.css}${iconAnim.css}` }),
    w: W, h: H,
    alt: `${link.name} profile link button.`,
  };
}

// ---------- 9. footer ----------

async function buildFooter(themeName) {
  const W = 1280, H = 184, D = 12;
  const ctx = makeCtx(themeName, W, H);
  const th = ctx.theme;
  const body = [bgRect(th, W, H)];
  const ui = fadeProfile({ name: 'ui', duration: D, start: 0.2, end: 0.65, hold: 0.87, clear: 0.93 });
  body.push(`<g class="ui"><rect x="40" y="26" width="8" height="8" rx="2" fill="${th.ramp[0]}"/><rect x="54" y="26" width="8" height="8" rx="2" fill="${th.ramp[1]}"/><rect x="68" y="26" width="8" height="8" rx="2" fill="${th.ramp[2]}"/>${T(ctx, 94, 35, 'git push', { size: 12.5, fill: th.secondary })}${T(ctx, 1238, 35, 'origin/main', { size: 12.5, fill: th.secondary, anchor: 'end' })}<line x1="2" y1="50" x2="1278" y2="50" stroke="${th.border}" stroke-width="2"/></g>`);
  body.push(`<g class="ui"><text x="56" y="90" font-size="23" font-weight="700" fill="${th.text}"><tspan fill="${th.accent}">$</tspan><tspan dx="14">${ctx.addText('git push origin main')}</tspan></text></g>`);

  const count = 32, cell = 18, gap = 7.5, step = cell + gap, x0 = 56, y0 = 112;
  const empties = Array.from({ length: count }, (_, i) => `<rect x="${num(x0 + i * step)}" y="${y0}" width="${cell}" height="${cell}" rx="5" fill="${th.empty}"/>`).join('');
  const fillAnim = popProfile({ key: 'bar', duration: D, steps: count, start: 0.65, stagger: 2.1, pop: 0.28, hold: 0.87, clear: 0.93, from: 0.3 });
  const fills = Array.from({ length: count }, (_, i) => {
    const level = i < 8 ? 4 : i < 16 ? 5 : i < 24 ? 6 : 7;
    return `<rect x="${num(x0 + i * step)}" y="${y0}" width="${cell}" height="${cell}" rx="5" fill="${shade7(themeName, level)}" class="bar${i}"/>`;
  }).join('');
  body.push(`<g class="ui">${empties}</g>${fills}`);

  const doneStart = 3.15, doneEnd = 3.65, doneHold = 0.87 * D, doneClear = 0.93 * D;
  const css = [ui.css, fillAnim.css];
  css.push(`@keyframes done{0%,${pct(doneStart, D)}%{opacity:0;transform:translateY(6px)}${pct(doneEnd, D)}%,${pct(doneHold, D)}%{opacity:1;transform:translateY(0px)}${pct(doneClear, D)}%,100%{opacity:0;transform:translateY(6px)}}.done{animation:done ${D}s linear infinite both;transform-box:fill-box;transform-origin:center}`);
  body.push(`<g class="done"><g transform="translate(953 119)"><rect x="0" y="0" width="18" height="18" rx="5" fill="${th.empty}" stroke="${th.border}" stroke-width="1.5"/><path d="M5 9.5 L8 12.5 L13.5 6.2" stroke="${th.accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>${T(ctx, 1238, 134, 'Everything up-to-date', { size: 19, weight: 700, anchor: 'end' })}</g>`);
  body.push(`<g class="ui">${T(ctx, 56, 164, '32 objects / main is current', { size: 11.5, fill: th.secondary })}</g>`);

  return {
    svg: await finishSvg(ctx, { body: body.join(''), css: css.join('') }),
    w: W, h: H,
    alt: 'Terminal footer: git push origin main, a bar of square blocks fills from left to right, then the message Everything up-to-date appears.',
  };
}

// ---------- render every card ----------

await fs.mkdir(CARDS_DIR, { recursive: true });
await fs.mkdir(PREVIEW_DIR, { recursive: true });

const portrait = await computePortrait(path.join(HERE, config.photo), config.photoCrop);

const defsList = [
  { id: 'header', kind: 'full', build: (theme) => buildHeader(theme, portrait) },
  { id: 'about', kind: 'full', build: buildAbout },
  { id: 'stack', kind: 'full', build: buildStack },
  { id: 'stats', kind: 'half', build: buildStats },
  { id: 'languages', kind: 'half', build: buildLanguages },
  { id: 'streak', kind: 'full', build: buildStreak },
  { id: 'projects-heading', kind: 'full', build: buildProjectsHeading },
  ...config.projects.map((project, i) => ({
    id: `project-${project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'half', href: project.url, build: (theme) => buildProjectCard(theme, project, i),
  })),
  ...config.links.map((link) => ({
    id: `link-${link.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'link', href: link.url, build: (theme) => buildLinkCard(theme, link),
  })),
  { id: 'footer', kind: 'full', build: buildFooter },
];

const cards = [];
for (const def of defsList) {
  const card = { ...def, files: {} };
  for (const theme of THEMES) {
    const built = await def.build(theme);
    const file = `${def.id}-${theme}.svg`;
    await fs.writeFile(path.join(CARDS_DIR, file), built.svg, 'utf8');
    card.files[theme] = `profile/cards/${file}`;
    card.w = built.w;
    card.h = built.h;
    card.alt = built.alt;
  }
  cards.push(card);
}

const byId = (id) => {
  const card = cards.find((c) => c.id === id);
  if (!card) throw new Error(`Card not found: ${id}`);
  return card;
};

const projectCards = cards.filter((c) => c.id.startsWith('project-'));
const rows = [
  { type: 'full', items: [byId('header')] },
  { type: 'full', items: [byId('about')] },
  { type: 'full', items: [byId('stack')] },
  { type: 'pair', items: [byId('stats'), byId('languages')] },
  { type: 'full', items: [byId('streak')] },
  { type: 'full', items: [byId('projects-heading')] },
  { type: 'pair', items: [projectCards[0], projectCards[1]] },
  { type: 'pair', items: [projectCards[2], projectCards[3]] },
  { type: 'links', items: config.links.map((link) => byId(`link-${link.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`)) },
  { type: 'full', items: [byId('footer')] },
];

// ---------- README.md ----------

function pictureHtml(card, width) {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="${card.files.dark}"><source media="(prefers-color-scheme: light)" srcset="${card.files.light}"><img src="${card.files.light}" width="${width}" alt="${esc(card.alt)}"></picture>`;
  return card.href ? `<a href="${esc(card.href)}">${img}</a>` : img;
}

const readmeLines = [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json, then run npm run render. -->',
  '',
];
for (const row of rows) {
  readmeLines.push('<p align="center">');
  if (row.type === 'full') readmeLines.push(`  ${pictureHtml(row.items[0], '100%')}`);
  else if (row.type === 'pair') readmeLines.push(`  ${pictureHtml(row.items[0], '49%')} ${pictureHtml(row.items[1], '49%')}`);
  else if (row.type === 'links') readmeLines.push(`  ${row.items.map((card) => pictureHtml(card, '23%')).join(' ')}`);
  readmeLines.push('</p>', '');
}
await fs.writeFile(path.join(ROOT, 'README.md'), readmeLines.join('\n'), 'utf8');

// ---------- local preview page ----------

const previewRows = rows.map((row) => ({
  type: row.type,
  items: row.items.map((card) => ({
    id: card.id, light: `../${card.files.light}`, dark: `../${card.files.dark}`,
    alt: card.alt, href: card.href || null, w: card.w, h: card.h,
  })),
}));

const previewData = { rows: previewRows, readmeWidth: 888, isSample: isSample };
const previewHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Nikhil - README card preview</title>
<style>
  :root { color-scheme: light; --page: #e9e5e0; --panel: #ffffff; --ink: #1E0B0C; --muted: #7A5E5A; --line: #d9d2cc; --accent: #E1141A; }
  body.dark { color-scheme: dark; --page: #0b0708; --panel: #140A0B; --ink: #FBF3EC; --muted: #A98F8B; --line: #2E1A1C; --accent: #FF5A5E; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--ink); font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  header.bar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 18px; padding: 12px 20px; background: color-mix(in srgb, var(--page) 88%, transparent); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
  header.bar h1 { margin: 0; font-size: 14px; letter-spacing: 0.06em; text-transform: uppercase; }
  header.bar .dot { width: 9px; height: 9px; border-radius: 2px; background: var(--accent); display: inline-block; margin-right: 8px; }
  header.bar .meta { color: var(--muted); font-size: 12px; }
  .spacer { flex: 1; }
  .modes { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .modes button { appearance: none; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12px; padding: 6px 11px; cursor: pointer; }
  .modes button + button { border-left: 1px solid var(--line); }
  .modes button[aria-pressed="true"] { background: var(--accent); color: #fff; }
  main { padding: 22px 20px 60px; overflow-x: auto; }
  .boards { display: flex; flex-wrap: wrap; gap: 28px; align-items: flex-start; justify-content: center; width: max-content; min-width: 100%; }
  .boards.single { width: auto; }
  .board { flex: 0 0 auto; }
  .board-label { display: flex; align-items: center; gap: 8px; margin: 0 0 8px 2px; color: var(--muted); font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; }
  .board-label i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; background: var(--accent); }
  .board-label span { margin-left: auto; letter-spacing: 0.02em; text-transform: none; }
  .gh { width: 888px; padding: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; box-shadow: 0 12px 34px rgba(0,0,0,0.10); }
  .gh.light { background: #ffffff; }
  .gh.dark { background: #0d1117; }
  .readme { width: 888px; padding: 0; }
  .readme p { margin: 0; padding: 0 0 16px; text-align: center; line-height: 0; font-size: 0; }
  .readme p:first-child { padding-top: 0; }
  .readme img { display: inline-block; height: auto; vertical-align: middle; border: 0; }
  .readme p img[width="100%"] { width: 100%; }
  .readme p img[width="49%"] { width: 49%; }
  .readme p img[width="23%"] { width: 23%; }
  .readme a { text-decoration: none; }
  .hidden { display: none !important; }
  footer.note { max-width: 960px; margin: 0 auto; padding: 0 20px 40px; color: var(--muted); font-size: 12px; text-align: center; }
  @media (max-width: 960px) { .gh, .readme { width: 888px; } }
</style>
</head>
<body>
<header class="bar">
  <h1><span class="dot"></span>README card preview</h1>
  <span class="meta">GitHub README width: ${previewData.readmeWidth}px &middot; ${isSample ? 'sample data' : 'live fetched data'}</span>
  <span class="spacer"></span>
  <div class="modes" role="group" aria-label="Preview layout">
    <button type="button" data-mode="split" aria-pressed="true">Light + dark</button>
    <button type="button" data-mode="light" aria-pressed="false">Light only</button>
    <button type="button" data-mode="dark" aria-pressed="false">Dark only</button>
  </div>
  <a href="../README.md" style="color: var(--accent); font-size: 12px;">README.md</a>
</header>
<main>
  <div class="boards" id="boards"></div>
</main>
<footer class="note">Each board is 888px wide, the README content width. Cards loop every 12-13 seconds. With <code>prefers-reduced-motion: reduce</code> they show their finished state and do not move. The SVGs use only inline CSS and embedded, subset JetBrains Mono; no scripts or outside files.</footer>
<script>
const preview = ${JSON.stringify(previewData).replaceAll('<', '\\u003c')};
const boards = document.getElementById('boards');
const themeNames = ['light', 'dark'];
let mode = 'split';

function buildRow(row, theme) {
  const p = document.createElement('p');
  for (const item of row.items) {
    let node;
    if (item.href) {
      node = document.createElement('a');
      node.href = item.href;
      if (!item.href.startsWith('mailto:')) { node.target = '_blank'; node.rel = 'noopener'; }
    } else {
      node = document.createElement('span');
    }
    const img = document.createElement('img');
    img.src = item[theme];
    img.alt = item.alt;
    if (row.type === 'full') img.setAttribute('width', '100%');
    else if (row.type === 'pair') img.setAttribute('width', '49%');
    else img.setAttribute('width', '23%');
    img.loading = 'eager';
    node.appendChild(img);
    p.appendChild(node);
    if (row.type !== 'links') p.appendChild(document.createTextNode(' '));
  }
  return p;
}

function render() {
  boards.innerHTML = '';
  boards.classList.toggle('single', mode !== 'split');
  const themes = mode === 'split' ? themeNames : [mode];
  for (const theme of themes) {
    const board = document.createElement('section');
    board.className = 'board';
    const label = document.createElement('div');
    label.className = 'board-label';
    label.innerHTML = '<i></i>' + (theme === 'light' ? 'Light' : 'Dark') + '<span>' + preview.readmeWidth + ' px &middot; README width</span>';
    const gh = document.createElement('div');
    gh.className = 'gh ' + theme;
    const readme = document.createElement('div');
    readme.className = 'readme';
    for (const row of preview.rows) readme.appendChild(buildRow(row, theme));
    gh.appendChild(readme);
    board.appendChild(label);
    board.appendChild(gh);
    boards.appendChild(board);
  }
  for (const button of document.querySelectorAll('.modes button')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
}

for (const button of document.querySelectorAll('.modes button')) {
  button.addEventListener('click', () => { mode = button.dataset.mode; render(); });
}
render();
</script>
</body>
</html>
`;
await fs.writeFile(path.join(PREVIEW_DIR, 'index.html'), previewHtml, 'utf8');

console.log(`Rendered ${cards.length} cards x 2 themes into profile/cards/.`);
console.log(`Wrote README.md and preview/index.html using ${isSample ? 'SAMPLE' : 'live'} data.`);
