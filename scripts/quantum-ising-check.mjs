#!/usr/bin/env node
// Headless checks for the quantum (world-line cluster) Ising toy, against
// the shipped model in src/sims/ising-quantum-model.ts.
//  1. Exact check: L = 4 open chain, β = 8. ⟨m²⟩ of the τ-averaged
//     magnetisation, m = (1/Lβ)∫Σσᶻ dτ, from exact diagonalisation (16 states)
//     vs the Monte Carlo estimate, for several h.
//  2. Crossover: ⟨|m|⟩ vs h at L = 12 (the toy) and L = 24, β = 2L.
// Usage: node scripts/quantum-ising-check.mjs
import { QuantumIsingModel } from '../src/sims/ising-quantum-model.ts';

const SEED = Number(process.env.SEED ?? 20261115);
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
let seedCounter = 0;
const rng = () => mulberry32(SEED + 7919 * ++seedCounter);
console.log(`seed ${SEED}`);
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

// ── exact diagonalisation helpers ──────────────────────────────────────
function jacobi(A) {
  const n = A.length; const a = A.map((r) => r.slice());
  const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < n; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
    }
  }
  return { E: a.map((r, i) => r[i]), V };
}
function exactM2(L, beta, h, J = 1) {
  const n = 1 << L;
  const sz = (st, i) => ((st >> i) & 1 ? -1 : 1);
  const H = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let st = 0; st < n; st++) {
    for (let i = 0; i + 1 < L; i++) H[st][st] -= J * sz(st, i) * sz(st, i + 1);
    for (let i = 0; i < L; i++) H[st][st ^ (1 << i)] -= h;
  }
  const { E, V } = jacobi(H);
  const M = (st) => { let m = 0; for (let i = 0; i < L; i++) m += sz(st, i); return m; };
  // M in the eigenbasis: Mnm = Σ_s V[s][n] M(s) V[s][m]
  const Mnm = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => { let x = 0; for (let s = 0; s < n; s++) x += V[s][a] * M(s) * V[s][b]; return x; }));
  const E0 = Math.min(...E);
  let Z = 0; for (const e of E) Z += Math.exp(-beta * (e - E0));
  // ⟨(∫M dτ)²⟩ = (2/Z) Σ_ab |M_ab|² ∫0^β (β−Δ) e^{−(β−Δ)(Ea−E0) − Δ(Eb−E0)} dΔ
  const steps = 4000; let total = 0;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    const w = Mnm[a][b] ** 2; if (w < 1e-14) continue;
    let integral = 0;
    for (let k = 0; k <= steps; k++) {
      const d = (k / steps) * beta; const f = (beta - d) * Math.exp(-(beta - d) * (E[a] - E0) - d * (E[b] - E0));
      integral += (k === 0 || k === steps ? 0.5 : 1) * f;
    }
    total += w * integral * (beta / steps);
  }
  return (2 * total) / Z / (L * beta) ** 2;
}

// ── 1. exact comparison ───────────────────────────────────────────────
console.log('Exact check: L = 4 open chain, beta = 8, <m^2> of the tau-averaged magnetisation');
for (const h of [0.3, 1.0, 2.5]) {
  const ex = exactM2(4, 8, h);
  const m = new QuantumIsingModel(4, h, rng(), 8);
  for (let c = 0; c < 2000; c++) m.cycle();
  const N = 60000; let s = 0, s2 = 0; const blocks = []; let blk = 0;
  for (let c = 0; c < N; c++) { m.cycle(); const x = m.magnetisation() ** 2; s += x; blk += x; if ((c + 1) % 3000 === 0) { blocks.push(blk / 3000); blk = 0; } }
  const mean = s / N;
  const bm = blocks.reduce((a, b) => a + b, 0) / blocks.length;
  const err = Math.sqrt(blocks.reduce((a, b) => a + (b - bm) ** 2, 0) / (blocks.length - 1) / blocks.length);
  const z = Math.abs(mean - ex) / err;
  console.log(`  h = ${h}: exact ${ex.toFixed(4)}   MC ${mean.toFixed(4)} ± ${err.toFixed(4)}   (${z.toFixed(1)} sigma)`);
  check(z < 4, `h = ${h}: Monte Carlo agrees with exact diagonalisation within 4 sigma`);
}

// ── 2. crossover near h/J = 1 ─────────────────────────────────────────
console.log('\nCrossover: <|m|> vs h, beta = 2L, open chain');
const hs = [0.2, 0.5, 0.8, 1.0, 1.2, 1.5, 2.0, 3.0];
const table = {};
for (const L of [12, 24]) {
  table[L] = hs.map((h) => {
    const m = new QuantumIsingModel(L, h, rng());
    for (let c = 0; c < 500; c++) m.cycle();
    let acc = 0; const N = 3000;
    for (let c = 0; c < N; c++) { m.cycle(); acc += Math.abs(m.magnetisation()); }
    return acc / N;
  });
  console.log(`  L = ${String(L).padStart(2)}: ` + hs.map((h, k) => `h=${h}: ${table[L][k].toFixed(3)}`).join('  '));
}
const at = (L, h) => table[L][hs.indexOf(h)];
check(at(12, 0.2) > 0.9 && at(24, 0.2) > 0.9, 'ordered at small h (<|m|> > 0.9 at h = 0.2)');
check(at(12, 3.0) < 0.25 && at(24, 3.0) < 0.2, 'disordered at large h (<|m|> small at h = 3)');
check(at(24, 0.5) > at(24, 1.5) + 0.3, 'the drop happens between h = 0.5 and 1.5, i.e. around h/J = 1');
check(at(24, 1.5) < at(12, 1.5), 'the drop sharpens with L (L = 24 below L = 12 at h = 1.5)');

console.log(`\nquantum-ising: ${failed ? `${failed} check(s) FAILED` : 'all checks passed'}`);
process.exit(failed ? 1 : 0);
