#!/usr/bin/env node
// WCAG 2.x contrast check for every text/background token pair the landing
// page uses. Reads the hex values from src/styles/tokens.css, composites
// translucent colours onto their backdrop, and fails if any pair is below AA
// (4.5:1 for body text, 3:1 for large text: 24 px+, or 18.66 px+ bold).
//
// Usage: node scripts/check-contrast.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');
const tok = {};
for (const m of css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) tok[m[1]] = m[2].trim();

function parse(v) {
  v = v.trim();
  if (v.startsWith('var(')) return parse(tok[v.slice(6, -1)]);
  if (tok[v]) return parse(tok[v]);
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = v.match(/^rgba?\(([^)]+)\)$/);
  if (m) { const p = m[1].split(',').map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
  throw new Error(`can't parse colour ${v}`);
}
const over = (fg, bg) => { const a = fg[3]; return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1); };
const mix = (a, b, t) => [0, 1, 2].map((i) => a[i] * (1 - t) + b[i] * t).concat(1); // color-mix in srgb
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x); return (h + 0.05) / (l + 0.05); };
const c = (n) => parse(n);

const nowBgs = { 'now-bg': c('now-bg'), 'now-surface': c('now-surface'), 'now-surface-2': c('now-surface-2') };
const boardBgs = { 'board-bg': c('board-bg'), 'board-canvas': c('board-canvas') };
const borderMid = mix(c('now-bg'), c('board-bg'), 0.5);       // middle of the border gradient
const pillBg = over(c('now-pill-bg'), c('board-bg'));          // worst case: pill over the board
const borderAccent = mix(c('now-accent'), c('chalk-yellow'), 0.5);

const cases = [];
const add = (fg, fgName, bgs, large = false, note = '') => {
  for (const [bn, bg] of Object.entries(bgs)) cases.push({ fg: fgName, bg: bn, r: ratio(fg, bg), min: large ? 3 : 4.5, note });
};
for (const t of ['now-text', 'now-text-2', 'now-muted', 'now-accent', 'now-chip-text', 'now-nav', 'now-warn']) add(c(t), t, nowBgs);
add(c('now-hint'), 'now-hint', nowBgs);
for (const t of ['chalk', 'chalk-2', 'chalk-muted', 'chalk-yellow', 'chalk-pink', 'sepia']) add(c(t), t, boardBgs);
add(c('now-nav'), 'now-nav (border label)', { 'border gradient mid': borderMid, 'border top (now-bg)': c('now-bg') });
add(borderAccent, 'border accent at --era 0.5', { 'now-surface': c('now-surface'), 'border gradient mid': borderMid });
add(c('chalk-yellow'), 'border accent at --era 1', { 'now-surface': c('now-surface') });
add(c('now-chip-text'), 'pill text', { 'pill over now-bg': over(c('now-pill-bg'), c('now-bg')), 'pill over board': pillBg });
add(c('chalk'), 'pill text at --era 1', { 'pill over board': pillBg });
add(c('board-bg'), 'primary chalk button text', { 'chalk-yellow': c('chalk-yellow') });
add(c('chalk'), 'input text', { 'input on board': over(c('board-input-bg'), c('board-bg')) });
add(c('now-chip-text'), 'chips', { 'now-surface-2': c('now-surface-2') });
add(c('confirm-text'), 'confirm tag', { 'confirm on now-bg': over(c('confirm-bg'), c('now-bg')), 'confirm on now-surface': over(c('confirm-bg'), c('now-surface')) });
add(c('now-text-2'), 'confirmed copy', { 'confirm on now-bg': over(c('confirm-bg'), c('now-bg')), 'confirm on now-surface': over(c('confirm-bg'), c('now-surface')) });
add(c('confirm-board-text'), 'confirm tag (board)', { 'confirm on board': over(c('confirm-board-bg'), c('board-bg')) });
add(c('chalk-muted'), 'board caption in confirm', { 'confirm on board': over(c('confirm-board-bg'), c('board-bg')) });
// Mock dashboard (decorative image, checked anyway)
const paper = c('dash-paper');
const inkMuted = c('dash-ink-muted');
for (const bg of ['dash-paper', 'dash-sage', 'dash-coral', 'dash-teal', 'dash-lime']) {
  add(c('dash-ink'), 'dash ink', { [bg]: c(bg) });
  add(over(inkMuted, c(bg)), 'dash ink-muted', { [bg]: c(bg) }, false, 'decorative');
}
add(paper, 'dash paper', { 'dash-ink': c('dash-ink') });
add(c('dash-coral'), 'dash coral number', { 'dash-ink': c('dash-ink') }, true, 'large display number');

let fails = 0;
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('foreground', 34) + pad('background', 26) + pad('ratio', 8) + 'needs');
for (const x of cases) {
  const ok = x.r >= x.min;
  if (!ok) fails++;
  console.log(pad(x.fg, 34) + pad(x.bg, 26) + pad(x.r.toFixed(2), 8) + `${x.min}${ok ? '' : '  FAIL'}${x.note ? `  (${x.note})` : ''}`);
}
console.log(`\ncontrast: ${cases.length - fails}/${cases.length} pairs pass AA`);
process.exit(fails ? 1 : 0);
