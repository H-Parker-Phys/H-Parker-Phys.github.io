// Browser-side physics checks for the wave tank. Bundled and run in headless
// Chrome by scripts/wave-check/run.mjs; every test drives the shipped solver
// (src/sims/wave/gl-solver.ts) and reads its state back from the GPU.
import { WaveGL, glSupported, DEFAULT_SOURCE } from '../../src/sims/wave/gl-solver';
import { bed as tankBed, TANK_W, TANK_H, H_DEEP } from '../../src/sims/wave/bathymetry';
import { CpuTank } from '../../src/sims/wave/cpu-fallback';

const gl0 = (): WebGL2RenderingContext => {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const gl = c.getContext('webgl2');
  if (!glSupported(gl)) throw new Error('no WebGL2 + EXT_color_buffer_float');
  return gl;
};
const flat = (h: number) => () => ({ h, rock: 0 });
const NOSPONGE = { left: 0, right: 0, top: 0, bottom: 0 };
const finite = (a: Float32Array): boolean => a.every((x) => Number.isFinite(x));

/** Standing-wave period in a closed 1-D channel of flat depth h. */
function dispersion(h: number, lambda: number, dx: number, jacobi: number): Record<string, number> {
  const L = lambda * 10;                      // 20 half-wavelengths
  const nx = Math.round(L / dx);
  const ny = 4;
  const sim = new WaveGL(gl0(), { nx, ny, tankW: L, tankH: ny * dx, bed: flat(h), hRef: h, jacobi, sponge: NOSPONGE, source: null, breaking: false, cf: 0 });
  const k = (2 * Math.PI) / lambda;
  const A = 1e-3 * h;
  const s = new Float32Array(nx * ny * 4);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) s[(j * nx + i) * 4] = A * Math.cos(k * (i + 0.5) * dx);
  sim.writeState(s);
  const peregrine = k * Math.sqrt(h / (1 + (k * h) ** 2 / 3));
  const Tp = (2 * Math.PI) / peregrine;
  const nSteps = Math.ceil((8 * Tp) / sim.dt);
  const series: number[] = [];
  for (let n = 0; n < nSteps; n++) {
    series.push(sim.readState(0)[0]!);
    sim.step(1);
  }
  // Downward zero crossings of η at the wall (an antinode), linear interp.
  const cross: number[] = [];
  for (let n = 1; n < series.length; n++) {
    const a = series[n - 1]!, b = series[n]!;
    if (a > 0 && b <= 0) cross.push((n - 1 + a / (a - b)) * sim.dt);
  }
  const T = (cross[cross.length - 1]! - cross[0]!) / (cross.length - 1);
  const omega = (2 * Math.PI) / T;
  const K = (2 / dx) * Math.sin((k * dx) / 2);
  const discrete = K * Math.sqrt(h / (1 + (K * h) ** 2 / 3));
  const amps = series.slice(-Math.ceil(Tp / sim.dt));
  const ampEnd = Math.max(...amps.map(Math.abs));
  sim.dispose();
  return {
    h, lambda, dx, jacobi, kh: k * h, dt: sim.dt,
    omega_measured: omega,
    omega_peregrine: peregrine,
    omega_peregrine_discrete: discrete,
    omega_nondispersive: k * Math.sqrt(h),
    omega_full_linear: Math.sqrt(k * Math.tanh(k * h)),
    err_vs_peregrine_pct: (100 * (omega - peregrine)) / peregrine,
    err_vs_discrete_pct: (100 * (omega - discrete)) / discrete,
    amp_ratio_after_8T: ampEnd / A,
  };
}

/** Source amplitude and sponge reflection in a 1-D channel. */
function sponge(rightSponge: number): Record<string, number> {
  const L = 768, nx = 768, ny = 4;
  const amp = 0.02;
  const src = { ...DEFAULT_SOURCE, amplitude: amp, modulate: false, waves: [{ rel: 1, angle: 0, freq: 1, phase: 0 }] };
  const sim = new WaveGL(gl0(), { nx, ny, tankW: L, tankH: ny, bed: flat(H_DEEP), sponge: { left: 72, right: rightSponge, top: 0, bottom: 0 }, source: src, breaking: false, cf: 0 });
  const settle = Math.ceil(900 / sim.dt);
  sim.step(settle);
  const nT = Math.ceil((3 * sim.period) / sim.dt);
  const hi = new Float32Array(nx).fill(-1e9), lo = new Float32Array(nx).fill(1e9);
  for (let n = 0; n < nT; n++) {
    sim.step(1);
    const r = sim.readState(1);
    for (let i = 0; i < nx; i++) { const e = r[i * 4]!; if (e > hi[i]!) hi[i] = e; if (e < lo[i]!) lo[i] = e; }
  }
  // Envelope between one wavelength past the source and the right sponge.
  const x0 = 96 + 60, x1 = L - Math.max(rightSponge, 1) - 24;
  let Hmax = 0, Hmin = 1e9, Hsum = 0, n = 0;
  for (let i = x0; i < x1; i++) { const H = hi[i]! - lo[i]!; Hmax = Math.max(Hmax, H); Hmin = Math.min(Hmin, H); Hsum += H; n++; }
  // Left of the source, inside the left sponge entrance → outgoing wave check.
  let Hleft = 0, nl = 0;
  for (let i = 76; i < 86; i++) { Hleft += hi[i]! - lo[i]!; nl++; }
  sim.dispose();
  return {
    right_sponge_width: rightSponge,
    target_amplitude: amp,
    mean_amplitude: Hsum / n / 2,
    amplitude_ratio: Hsum / n / 2 / amp,
    envelope_Hmax: Hmax, envelope_Hmin: Hmin,
    reflection_coeff: (Hmax - Hmin) / (Hmax + Hmin),
    left_going_amp_ratio_near_sponge: Hleft / nl / 2 / amp,
  };
}

/** Closed basin over the real bathymetry: volume with pokes, no source/sponge. */
function mass(): Record<string, unknown> {
  const sim = new WaveGL(gl0(), { nx: 512, ny: 256, sponge: NOSPONGE, source: null });
  const h = sim.depths();
  const vol = (): number => {
    const s = sim.readState();
    let v = 0;
    for (let k = 0; k < h.length; k++) v += Math.max(0, s[k * 4]! + h[k]!);
    return v * sim.dx * sim.dx;
  };
  const v0 = vol();
  sim.poke(200, 120, 1.5, 12);
  sim.poke(330, 150, 1.2, 10);
  sim.poke(420, 200, 1.0, 10); // near the shoreline: run-up and drying
  const v1 = vol();
  const added = v1 - v0;
  const trace: number[][] = [];
  let ok = true;
  for (let n = 0; n <= 20000; n += 1000) {
    if (n > 0) sim.step(1000);
    const v = vol();
    trace.push([n, v - v1]);
    if (!Number.isFinite(v)) ok = false;
  }
  const maxDrift = Math.max(...trace.map((t) => Math.abs(t[1]!)));
  sim.dispose();
  return { still_volume: v0, poke_volume: added, max_abs_drift: maxDrift, drift_rel_to_poke: maxDrift / added, drift_rel_to_total: maxDrift / v1, finite: ok, trace };
}

/** Long run with the shipped settings, pokes and bigger sets. */
function stability(steps: number): Record<string, unknown> {
  const sim = new WaveGL(gl0(), { nx: 512, ny: 256 });
  const hs = sim.depths();
  let rnd = 12345;
  const rand = (): number => ((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648);
  const log: number[][] = [];
  let finiteAll = true, maxEta = 0, maxU = 0;
  for (let n = 0; n < steps; n += 250) {
    if (n % 4000 === 0) sim.sendBigSet();
    sim.poke(40 + rand() * 440, 20 + rand() * 216, 0.9, 5);
    sim.step(250);
    if (n % 2000 === 0 || n + 250 >= steps) {
      const s = sim.readState();
      const vel = sim.readVel();
      let me = 0, mu = 0;
      const fin = finite(s) && finite(vel);
      // Surface over still water only (dry land carries η = −h by design).
      for (let k = 0; k < s.length / 4; k++) { if (hs[k]! > 0) me = Math.max(me, Math.abs(s[k * 4]!)); mu = Math.max(mu, Math.abs(vel[k * 4]!), Math.abs(vel[k * 4 + 1]!)); }
      if (!fin) finiteAll = false;
      maxEta = Math.max(maxEta, me);
      maxU = Math.max(maxU, mu);
      log.push([n + 250, me, mu, fin ? 1 : 0]);
    }
  }
  const res = { steps, sim_time: sim.time, periods: sim.time / sim.period, finite: finiteAll, max_abs_eta_water: maxEta, max_abs_velocity: maxU, log };
  sim.dispose();
  return res;
}

/** Wave height and breaking along cross-shore transects (steady swell). */
function shoaling(): Record<string, unknown> {
  const src = { ...DEFAULT_SOURCE, modulate: false, waves: [{ rel: 1, angle: 0, freq: 1, phase: 0 }] };
  const sim = new WaveGL(gl0(), { nx: 512, ny: 256, source: src });
  sim.step(Math.ceil(420 / sim.dt));
  const rows = { bar: Math.round(0.57 * 256), away: 205 };
  const nx = 512;
  const out: Record<string, unknown> = { amplitude: src.amplitude };
  const nT = Math.ceil((4 * sim.period) / sim.dt);
  const acc: Record<string, { hi: Float32Array; lo: Float32Array; b: Float32Array; foam: Float32Array }> = {};
  for (const k of Object.keys(rows)) acc[k] = { hi: new Float32Array(nx).fill(-1e9), lo: new Float32Array(nx).fill(1e9), b: new Float32Array(nx), foam: new Float32Array(nx) };
  for (let n = 0; n < nT; n++) {
    sim.step(1);
    for (const [k, j] of Object.entries(rows)) {
      const s = sim.readState(j), r = sim.readRates(j), a = acc[k]!;
      for (let i = 0; i < nx; i++) {
        const e = s[i * 4]!;
        if (e > a.hi[i]!) a.hi[i] = e;
        if (e < a.lo[i]!) a.lo[i] = e;
        a.b[i] = Math.max(a.b[i]!, r[i * 4 + 3]!);
        a.foam[i] = Math.max(a.foam[i]!, s[i * 4 + 3]!);
      }
    }
  }
  for (const [k, j] of Object.entries(rows)) {
    const a = acc[k]!;
    const pts: number[][] = [];
    for (let i = 100; i < nx; i += 8) {
      const h = tankBed(i + 0.5, j + 0.5).h;
      pts.push([i, +h.toFixed(2), +(a.hi[i]! - a.lo[i]!).toFixed(3), +a.b[i]!.toFixed(2), +a.foam[i]!.toFixed(2)]);
    }
    out[k] = { row: j, cols: ['x', 'h', 'H (crest-trough)', 'max B', 'max foam'], pts };
  }
  sim.dispose();
  return out;
}

/** GPU cost: wall time per step after gl.finish (headless). */
function timing(nx: number, ny: number, jacobi: number): Record<string, number> {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 600;
  const gl = c.getContext('webgl2')!;
  glSupported(gl);
  const sim = new WaveGL(gl, { nx, ny, jacobi });
  sim.step(50);
  sim.draw(1200, 600);
  gl.finish();
  const n = 400;
  const t0 = performance.now();
  sim.step(n);
  sim.readState(0); // forces completion
  const t1 = performance.now();
  for (let k = 0; k < 100; k++) sim.draw(1200, 600);
  sim.readState(0);
  const t2 = performance.now();
  const r = { nx, ny, jacobi, dt: sim.dt, ms_per_step: (t1 - t0) / n, ms_per_draw: (t2 - t1) / 100, period_steps: sim.period / sim.dt };
  sim.dispose();
  return r;
}

function cpuTiming(): Record<string, number> {
  const c = document.createElement('canvas');
  const t = new CpuTank(c);
  for (let k = 0; k < 30; k++) { t.step(); t.draw(); }
  const n = 300;
  const t0 = performance.now();
  for (let k = 0; k < n; k++) { t.step(); t.draw(); }
  const t1 = performance.now();
  // Finite and bounded after a long run.
  for (let k = 0; k < 20000; k++) t.step();
  return { ms_per_frame: (t1 - t0) / n, nx: t.NX, ny: t.NY, finite_after_20k_frames: t.finite() ? 1 : 0, max_eta: t.maxEta() };
}

const tests: Record<string, () => unknown> = {
  info: () => {
    const gl = gl0();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), tank: [TANK_W, TANK_H], hDeep: H_DEEP };
  },
  dispersion: () => [
    dispersion(H_DEEP, 48, 1, 10),
    dispersion(H_DEEP, 48, 1, 40),
    dispersion(H_DEEP, 32, 1, 10),
    dispersion(H_DEEP, 48, 2, 8),
    dispersion(2.0, 48, 1, 10),
    dispersion(0.8, 48, 1, 10),
  ],
  sponge: () => [sponge(72), sponge(0)],
  mass,
  stability: () => stability(66000),
  shoaling,
  timing: () => [timing(512, 256, 10), timing(256, 128, 8)],
  cpu: cpuTiming,
};

declare global {
  interface Window { __run: (name: string) => Promise<unknown>; __ready: boolean }
}
window.__run = async (name: string) => {
  const f = tests[name];
  if (!f) throw new Error(`no test ${name}`);
  const t0 = performance.now();
  const result = f();
  return { name, wall_ms: Math.round(performance.now() - t0), result };
};
window.__ready = true;

// Diagnostic: per-period amplitude at the wall for a deep standing wave.
(tests as Record<string, () => unknown>)['diag'] = () => {
  const res: Record<string, number[]> = {};
  for (const [label, K, ny] of [['K10', 10, 4], ['K40', 40, 4], ['K10ny1', 10, 1], ['K0', 1, 4]] as [string, number, number][]) {
    const h = 5.6, lambda = 48, L = 480, nx = 480;
    const sim = new WaveGL(gl0(), { nx, ny, tankW: L, tankH: ny, bed: flat(h), hRef: h, jacobi: K, sponge: NOSPONGE, source: null, breaking: false, cf: 0 });
    const k = (2 * Math.PI) / lambda, A = 1e-3 * h;
    const s = new Float32Array(nx * ny * 4);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) s[(j * nx + i) * 4] = A * Math.cos(k * (i + 0.5));
    sim.writeState(s);
    const per = Math.round(sim.period / sim.dt);
    const amps: number[] = [];
    for (let p = 0; p < 8; p++) {
      let m = 0;
      for (let n = 0; n < per; n++) { sim.step(1); m = Math.max(m, Math.abs(sim.readState(0)[0]!)); }
      amps.push(m / A);
    }
    res[label] = amps;
    sim.dispose();
  }
  return res;
};

// Grid-noise probe: shipped settings, report the largest second difference
// of η over wet water (a grid-scale noise indicator) and where it is.
const probeRun = (opts: Partial<import('../../src/sims/wave/gl-solver').WaveOptions>, blocks: number): unknown[] => {
  const sim = new WaveGL(gl0(), { nx: 512, ny: 256, ...opts });
  const h = sim.depths();
  const out: unknown[] = [];
  for (let blk = 0; blk < blocks; blk++) {
    sim.step(500);
    const s = sim.readState();
    const nx = 512, ny = 256;
    let worst = 0, wi = 0, wj = 0, maxEta = 0, mi = 0, mj = 0;
    for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      const ok = [k, k - 1, k + 1, k - nx, k + nx].every((q) => s[q * 4]! + h[q]! > 0.05);
      if (!ok) continue;
      const e = s[k * 4]!;
      const d2 = Math.max(Math.abs(s[(k - 1) * 4]! - 2 * e + s[(k + 1) * 4]!), Math.abs(s[(k - nx) * 4]! - 2 * e + s[(k + nx) * 4]!));
      if (d2 > worst) { worst = d2; wi = i; wj = j; }
      if (h[k]! > 0 && Math.abs(e) > maxEta) { maxEta = Math.abs(e); mi = i; mj = j; }
    }
    out.push({ steps: sim.steps, max_d2: +worst.toFixed(3), at: [wi, wj], h_at: +h[wj * nx + wi]!.toFixed(2), max_eta: +maxEta.toFixed(2), eta_at: [mi, mj], h_eta: +h[mj * nx + mi]!.toFixed(2) });
  }
  sim.dispose();
  return out;
};
(tests as Record<string, () => unknown>)['probe'] = () => probeRun({}, 10);
(tests as Record<string, () => unknown>)['bisect'] = () => {
  const last = (r: unknown[]) => r[r.length - 1];
  return {
    default: last(probeRun({}, 8)),
    no_advection: last(probeRun({ advection: 0 }, 8)),
  };
};
