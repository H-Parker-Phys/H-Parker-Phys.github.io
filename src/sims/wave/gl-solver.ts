// WebGL2 driver for the Boussinesq wave tank: ping-pong float textures, one
// fragment pass per stage. See shaders.ts for the equations and layout.
//
// One time step (S holds η and W = u − D(u); U holds u):
//   predictor: Tⁿ = RHS(Sⁿ, Uⁿ);  S* = Sⁿ + Δt/12 (23Tⁿ − 16Tⁿ⁻¹ + 5Tⁿ⁻²);
//              U* = Jacobi(S*), starting from 2Uⁿ − Uⁿ⁻¹
//   corrector: T* = RHS(S*, U*);  Sⁿ⁺¹ = Sⁿ + Δt/24 (9T* + 19Tⁿ − 5Tⁿ⁻¹ + Tⁿ⁻²);
//              Uⁿ⁺¹ = Jacobi(Sⁿ⁺¹), starting from U*
// Δt comes from a Courant number on the deepest water.
//
// The source is an internal line of mass source (a Gaussian in x times a sum
// of a few sinusoids), placed just inside the left sponge. Its strength for a
// target amplitude A comes from the linearised equations: with source
// f(x) e^{-iωt}, the far-field amplitude each side is
//   A = ω (1 + (kh)²/3) f̂(k_x) / (2 k_x (gh − ω²h²/3)),
// f̂ the Fourier transform of f. That relation is solved for the strength.

import { VERT, RHS, JACOBI, UPDATE, POKE, INIT, ZERO, DERIVE, DRAW } from './shaders';
import { bed as defaultBed, TANK_W, TANK_H, H_DEEP, type BedSample } from './bathymetry';

export interface SourceWave {
  /** Amplitude relative to the base swell amplitude. */
  rel: number;
  /** Direction from +x, radians. */
  angle: number;
  /** Frequency relative to the base frequency. */
  freq: number;
  phase: number;
}

export interface WaveOptions {
  nx: number;
  ny: number;
  /** Tank size in tank units (default 512 × 256). */
  tankW?: number;
  tankH?: number;
  bed?: (x: number, y: number) => BedSample;
  /** Still depth used for Δt and the source calibration (default H_DEEP). */
  hRef?: number;
  jacobi?: number;
  courant?: number;
  /** Sponge widths (tank units). */
  sponge?: { left: number; right: number; top: number; bottom: number };
  /** Source line; null for none. */
  source?: { x: number; wavelength: number; amplitude: number; waves: SourceWave[]; modulate: boolean } | null;
  breaking?: boolean;
  /** Bottom friction coefficient. */
  cf?: number;
  /** Scale on the advective terms (1; tests only). */
  advection?: number;
}

const DEFAULT_WAVES: SourceWave[] = [
  { rel: 1.0, angle: 0, freq: 1.0, phase: 0 },
  { rel: 0.2, angle: 0.13, freq: 1.045, phase: 1.3 },
  { rel: 0.16, angle: -0.1, freq: 0.958, phase: 4.1 },
];

export const DEFAULT_SOURCE = { x: 96, wavelength: 48, amplitude: 0.34, waves: DEFAULT_WAVES, modulate: true };

type Prog = { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null> };
type Tex = { t: WebGLTexture; fb: WebGLFramebuffer };

/** True when this context can render to (and read back) 32-bit float targets. */
export function glSupported(gl: WebGL2RenderingContext | null): gl is WebGL2RenderingContext {
  return !!gl && !!gl.getExtension('EXT_color_buffer_float');
}

export class WaveGL {
  readonly gl: WebGL2RenderingContext;
  readonly nx: number;
  readonly ny: number;
  readonly dx: number;
  readonly dt: number;
  readonly period: number;
  readonly omega: number;
  readonly k: number;
  time = 0;
  steps = 0;
  /** Swell multiplier from "Send a bigger set": (start time, duration). */
  private bigSet: [number, number] = [-1e9, 0];
  private opts: Required<Omit<WaveOptions, 'source'>> & { source: WaveOptions['source'] };
  private progs: Record<string, Prog> = {};
  private S: Tex[] = [];      // [n, star, next]
  private U: Tex[] = [];      // [n, n−1, star, next]
  private T: Tex[] = [];      // 4 rate slots
  private tPrev1 = 0;         // index of Tⁿ⁻¹ in T
  private tPrev2 = 1;         // index of Tⁿ⁻²
  private J: Tex[] = [];
  private bedTex!: WebGLTexture;
  private dispTex!: WebGLTexture;
  private bedVis!: WebGLTexture;
  private visTex!: Tex;
  private vao: WebGLVertexArrayObject;
  private srcStrength: number[] = [];
  private srcK: number[] = [];
  private srcW: number[] = [];

  constructor(gl: WebGL2RenderingContext, options: WaveOptions) {
    this.gl = gl;
    const o = options;
    this.opts = {
      nx: o.nx,
      ny: o.ny,
      tankW: o.tankW ?? TANK_W,
      tankH: o.tankH ?? TANK_H,
      bed: o.bed ?? defaultBed,
      hRef: o.hRef ?? H_DEEP,
      jacobi: o.jacobi ?? 10,
      courant: o.courant ?? 0.3,
      sponge: o.sponge ?? { left: 72, right: 0, top: 20, bottom: 20 },
      source: o.source === undefined ? DEFAULT_SOURCE : o.source,
      breaking: o.breaking ?? true,
      cf: o.cf ?? 0.003,
      advection: o.advection ?? 1,
    };
    this.nx = o.nx;
    this.ny = o.ny;
    this.dx = this.opts.tankW / o.nx;
    if (Math.abs(this.opts.tankH / o.ny - this.dx) > 1e-9) throw new Error('cells must be square');
    const h = this.opts.hRef;
    this.dt = (this.opts.courant * this.dx) / Math.sqrt(h);

    // Base swell: wavelength in the deep part → k, ω from Peregrine's
    // linear dispersion relation ω² = g h k² / (1 + (kh)²/3).
    const lam = this.opts.source?.wavelength ?? 48;
    this.k = (2 * Math.PI) / lam;
    this.omega = this.k * Math.sqrt(h / (1 + (this.k * h) ** 2 / 3));
    this.period = (2 * Math.PI) / this.omega;
    this.calibrateSource();

    this.vao = gl.createVertexArray()!;
    this.build();
  }

  // ── setup ───────────────────────────────────────────────────────────
  private calibrateSource(): void {
    const src = this.opts.source;
    if (!src) return;
    const h = this.opts.hRef;
    const sigma = 0.11 * src.wavelength;           // Gaussian half-width of the line
    const beta = 1 / (2 * sigma * sigma);
    for (const w of src.waves) {
      const om = this.omega * w.freq;
      // k for this frequency from the dispersion relation.
      const k = om / Math.sqrt(h - (om * om * h * h) / 3);
      const kx = k * Math.cos(w.angle);
      const ky = k * Math.sin(w.angle);
      const fhat = Math.sqrt(Math.PI / beta) * Math.exp(-(kx * kx) / (4 * beta));
      const D = (2 * kx * (h - (om * om * h * h) / 3)) / (om * (1 + (k * h) ** 2 / 3) * fhat);
      this.srcStrength.push(D * w.rel * src.amplitude);
      this.srcK.push(ky);
      this.srcW.push(om);
    }
  }

  // Shaders are submitted without querying their status, and checked together
  // later (checkPrograms), so the driver can compile them in parallel instead
  // of blocking the main thread once per shader. One vertex shader is shared.
  private vert: WebGLShader | null = null;
  private pending: { name: string; p: WebGLProgram; fs: WebGLShader }[] = [];

  private compile(name: string, frag: string): void {
    const gl = this.gl;
    const sh = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    if (!this.vert) this.vert = sh(gl.VERTEX_SHADER, VERT);
    const fs = sh(gl.FRAGMENT_SHADER, frag);
    const p = gl.createProgram()!;
    gl.attachShader(p, this.vert);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    this.pending.push({ name, p, fs });
    this.progs[name] = { p, u: new Map() };
  }

  /** Throw (with the same info logs as before) if any shader or program failed. */
  private checkPrograms(): void {
    const gl = this.gl;
    if (this.vert && !gl.getShaderParameter(this.vert, gl.COMPILE_STATUS)) throw new Error(`vertex: ${gl.getShaderInfoLog(this.vert)}`);
    for (const { name, p, fs } of this.pending) {
      if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(fs)}`);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    }
    this.pending = [];
  }

  private tex(w: number, h: number, internal: number, data: Float32Array | null, linear: boolean): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, gl.FLOAT, data);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private target(internal: number = this.gl.RGBA32F, linear = false): Tex {
    const gl = this.gl;
    const t = this.tex(this.nx, this.ny, internal, null, linear);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float render target incomplete');
    return { t, fb };
  }

  private build(): void {
    const gl = this.gl;
    const { nx, ny, dx } = this;
    for (const [n, f] of Object.entries({ rhs: RHS, jacobi: JACOBI, update: UPDATE, poke: POKE, init: INIT, zero: ZERO, derive: DERIVE, draw: DRAW })) {
      this.compile(n, f);
    }

    // Bed textures.
    const bed = new Float32Array(nx * ny * 4);
    const disp = new Float32Array(nx * ny * 4);
    const vis = new Float32Array(nx * ny * 4);
    const hArr = new Float32Array(nx * ny);
    const sp = this.opts.sponge;
    const src = this.opts.source;
    const sigma = src ? 0.11 * src.wavelength : 1;
    const gMax = 0.5;
    const ramp = (d: number, w: number): number => (w > 0 && d < w ? gMax * ((w - d) / w) ** 2 : 0);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5) * dx;
        const y = (j + 0.5) * dx;
        const b = this.opts.bed(x, y);
        const k = j * nx + i;
        hArr[k] = b.h;
        // Sponge rate: smooth quadratic ramps inside each edge band, only
        // over water deep enough that relaxing η to 0 makes sense.
        let g = Math.max(ramp(x, sp.left), ramp(this.opts.tankW - x, sp.right), ramp(y, sp.top), ramp(this.opts.tankH - y, sp.bottom));
        if (b.h < 0.5) g = 0;
        // Source shape: Gaussian in x, tapered to zero in the top/bottom sponges.
        let s = 0;
        if (src) {
          const ty = Math.min(1, sp.top > 0 ? Math.max(0, (y - sp.top) / 24) : 1, sp.bottom > 0 ? Math.max(0, (this.opts.tankH - sp.bottom - y) / 24) : 1);
          const taper = ty * ty * (3 - 2 * ty);
          s = Math.exp(-((x - src.x) ** 2) / (2 * sigma * sigma)) * taper;
          if (s < 1e-5) s = 0;
        }
        bed.set([b.h, b.rock, g, s], k * 4);
        vis.set([b.h, b.rock, 0, 0], k * 4);
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const hp = Math.max(hArr[k]!, 0);
        const he = i < nx - 1 ? 0.5 * (hp + Math.max(hArr[k + 1]!, 0)) : 0;
        const hs = j < ny - 1 ? 0.5 * (hp + Math.max(hArr[k + nx]!, 0)) : 0;
        disp.set([hp, he, hs, 0], k * 4);
      }
    }
    this.bedTex = this.tex(nx, ny, gl.RGBA32F, bed, false);
    this.dispTex = this.tex(nx, ny, gl.RGBA32F, disp, false);
    this.bedVis = this.tex(nx, ny, gl.RGBA16F, vis, true);

    this.S = [this.target(), this.target(), this.target()];
    this.U = [this.target(), this.target(), this.target(), this.target()];
    this.T = [this.target(), this.target(), this.target(), this.target()];
    this.J = [this.target(), this.target()];
    this.visTex = this.target(gl.RGBA16F, true);
    // Programs are needed from here on: check the compiles submitted at the top
    // of build() (they ran on the GPU process while the bed textures were built).
    this.checkPrograms();
    this.reset();
  }

  /** Back to still water. */
  reset(): void {
    const gl = this.gl;
    this.use('init');
    this.bind('uBed', 0, this.bedTex);
    this.drawTo(this.S[0]!);
    this.use('zero');
    for (const t of [...this.T, ...this.U]) this.drawTo(t);
    this.time = 0;
    this.steps = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ── pass helpers ────────────────────────────────────────────────────
  private cur!: Prog;
  private use(name: string): void {
    const gl = this.gl;
    this.cur = this.progs[name]!;
    gl.useProgram(this.cur.p);
    this.i('uN', this.nx, this.ny);
    this.f('uDx', this.dx);
  }
  private loc(n: string): WebGLUniformLocation | null {
    let l = this.cur.u.get(n);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.cur.p, n);
      this.cur.u.set(n, l);
    }
    return l;
  }
  private f(n: string, ...v: number[]): void {
    const gl = this.gl;
    const l = this.loc(n);
    if (!l) return;
    if (v.length === 1) gl.uniform1f(l, v[0]!);
    else if (v.length === 2) gl.uniform2f(l, v[0]!, v[1]!);
    else gl.uniform4f(l, v[0]!, v[1]!, v[2]!, v[3]!);
  }
  private i(n: string, a: number, b: number): void {
    const l = this.loc(n);
    if (l) this.gl.uniform2i(l, a, b);
  }
  private bind(n: string, unit: number, t: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    const l = this.loc(n);
    if (l) gl.uniform1i(l, unit);
  }
  private drawTo(t: Tex): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, this.nx, this.ny);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ── stepping ────────────────────────────────────────────────────────
  /** Swell envelope at time t (start-up ramp, slow modulation, bigger sets). */
  envelope(t: number): number {
    const src = this.opts.source;
    if (!src) return 0;
    const T = this.period;
    const ramp = t < 3 * T ? Math.sin((Math.PI / 2) * (t / (3 * T))) ** 2 : 1;
    const mod = src.modulate ? 0.82 + 0.18 * Math.sin((2 * Math.PI * t) / (11 * T)) : 1;
    const [t0, dur] = this.bigSet;
    const big = t > t0 && t < t0 + dur ? 1.1 * Math.sin((Math.PI * (t - t0)) / dur) ** 2 : 0;
    return ramp * mod * (1 + big);
  }

  /** Raise the source amplitude for a few wave periods. */
  sendBigSet(): void {
    const [t0, dur] = this.bigSet;
    if (this.time < t0 + dur) return;
    this.bigSet = [this.time, 4.5 * this.period];
  }

  private rhs(Sx: Tex, Ux: Tex, Tp: Tex, t: number, out: Tex): void {
    this.use('rhs');
    this.bind('uS', 0, Sx.t);
    this.bind('uBed', 1, this.bedTex);
    this.bind('uTp', 2, Tp.t);
    this.bind('uU', 3, Ux.t);
    const env = this.envelope(t);
    const v: number[] = [];
    for (let c = 0; c < 3; c++) {
      v.push((this.srcStrength[c] ?? 0) * env, this.srcK[c] ?? 0, this.srcW[c] ?? 0, this.opts.source?.waves[c]?.phase ?? 0);
    }
    this.gl.uniform4fv(this.loc('uSrc[0]'), v);
    this.f('uTime', t);
    this.f('uNuMax', (0.06 * this.dx * this.dx) / this.dt);
    this.f('uBreak', this.opts.breaking ? 1 : 0);
    this.f('uAdv', this.opts.advection);
    this.drawTo(out);
  }

  private jacobi(Sx: Tex, ga: Tex, gb: Tex, wa: number, wb: number, out: Tex): void {
    const K = Math.max(1, this.opts.jacobi);
    this.use('jacobi');
    this.bind('uS', 0, Sx.t);
    this.bind('uBed', 1, this.bedTex);
    this.bind('uDisp', 3, this.dispTex);
    let a = ga;
    let b = gb;
    for (let it = 0; it < K; it++) {
      const dst = it === K - 1 ? out : this.J[it % 2]!;
      this.bind('uXa', 4, a.t);
      this.bind('uXb', 5, b.t);
      this.f('uWa', it === 0 ? wa : 1);
      this.f('uWb', it === 0 ? wb : 0);
      this.drawTo(dst);
      a = dst;
      b = dst;
    }
  }

  private update(S0: Tex, U0: Tex, T: Tex[], c: number[], foam: boolean, out: Tex): void {
    this.use('update');
    this.bind('uS', 0, S0.t);
    this.bind('uBed', 1, this.bedTex);
    this.bind('uU', 6, U0.t);
    for (let k = 0; k < 4; k++) this.bind(`uT${k}`, 2 + k, (T[k] ?? T[0]!).t);
    this.f('uC', c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0);
    this.f('uDt', this.dt);
    this.f('uFoam', foam ? 1 : 0);
    const tau = 2.2 * this.period;  // foam e-folding time: about two waves
    this.f('uFoamDecay', Math.exp(-this.dt / tau));
    this.f('uFoamRate', 0.5);
    this.f('uCf', this.opts.cf);
    this.f('uSponge', 1);
    this.drawTo(out);
  }

  /** Advance n time steps. */
  step(n = 1): void {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    for (let s = 0; s < n; s++) {
      const [Sn, Sst, Snx] = this.S as [Tex, Tex, Tex];
      const [Un, Up, Ust, Unx] = this.U as [Tex, Tex, Tex, Tex];
      const T = this.T;
      const p1 = this.tPrev1;
      const p2 = this.tPrev2;
      const free = [0, 1, 2, 3].filter((k) => k !== p1 && k !== p2) as [number, number];
      const tn = free[0];
      const ts = free[1];
      const dt = this.dt;
      // Predictor.
      this.rhs(Sn, Un, T[p1]!, this.time, T[tn]!);
      this.update(Sn, Un, [T[tn]!, T[p1]!, T[p2]!, T[p2]!], [23 / 12, -16 / 12, 5 / 12, 0], false, Sst);
      this.jacobi(Sst, Un, Up, this.steps > 0 ? 2 : 1, this.steps > 0 ? -1 : 0, Ust);
      // Corrector.
      this.rhs(Sst, Ust, T[tn]!, this.time + dt, T[ts]!);
      this.update(Sn, Un, [T[ts]!, T[tn]!, T[p1]!, T[p2]!], [9 / 24, 19 / 24, -5 / 24, 1 / 24], true, Snx);
      this.jacobi(Snx, Ust, Ust, 1, 0, Unx);
      this.S = [Snx, Sn, Sst];
      this.U = [Unx, Un, Up, Ust];
      this.tPrev2 = p1;
      this.tPrev1 = tn;
      this.time += dt;
      this.steps++;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Drop a Gaussian hump at (x, y) in tank units. */
  poke(x: number, y: number, amp = 0.9, radius = 5): void {
    const [Sn, Sst, Snx] = this.S as [Tex, Tex, Tex];
    this.use('poke');
    this.bind('uS', 0, Sn.t);
    this.bind('uBed', 1, this.bedTex);
    this.f('uAt', x, y);
    this.f('uAmp', amp);
    this.f('uRad', Math.max(radius, 1.5 * this.dx));
    this.drawTo(Sst);
    this.S = [Sst, Sn, Snx];
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  // ── drawing ─────────────────────────────────────────────────────────
  draw(width: number, height: number): void {
    const gl = this.gl;
    this.use('derive');
    this.bind('uS', 0, this.S[0]!.t);
    this.bind('uBed', 1, this.bedTex);
    this.bind('uT', 2, this.T[this.tPrev1]!.t);
    this.drawTo(this.visTex);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    this.cur = this.progs['draw']!;
    gl.useProgram(this.cur.p);
    this.bind('uF', 0, this.visTex.t);
    this.bind('uBedV', 1, this.bedVis);
    this.f('uRes', width, height);
    this.f('uGrid', this.nx, this.ny);
    this.f('uDx', this.dx);
    this.f('uTime', this.time);
    this.f('uHDeep', this.opts.hRef);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ── test hooks ──────────────────────────────────────────────────────
  /** Read the state (η, Wx, Wy, φ per cell) back to the CPU. */
  readState(row?: number): Float32Array {
    const gl = this.gl;
    const y0 = row ?? 0;
    const rows = row === undefined ? this.ny : 1;
    const out = new Float32Array(this.nx * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.S[0]!.fb);
    gl.readPixels(0, y0, this.nx, rows, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
  /** Read the velocities (u, v on the +x/+y faces). */
  readVel(row?: number): Float32Array {
    const gl = this.gl;
    const y0 = row ?? 0;
    const rows = row === undefined ? this.ny : 1;
    const out = new Float32Array(this.nx * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.U[0]!.fb);
    gl.readPixels(0, y0, this.nx, rows, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
  /** Read the latest rates (η_t, Fx, Fy, B). */
  readRates(row?: number): Float32Array {
    const gl = this.gl;
    const y0 = row ?? 0;
    const rows = row === undefined ? this.ny : 1;
    const out = new Float32Array(this.nx * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.T[this.tPrev1]!.fb);
    gl.readPixels(0, y0, this.nx, rows, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
  /** Overwrite the state (η, Wx, Wy, φ per cell), clearing velocities and the rate history. */
  writeState(data: Float32Array): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.S[0]!.t);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.nx, this.ny, gl.RGBA, gl.FLOAT, data);
    this.use('zero');
    for (const t of [...this.T, ...this.U]) this.drawTo(t);
    this.steps = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  /** Still depth per cell, as sampled. */
  depths(): Float32Array {
    const h = new Float32Array(this.nx * this.ny);
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) h[j * this.nx + i] = this.opts.bed((i + 0.5) * this.dx, (j + 0.5) * this.dx).h;
    return h;
  }
  sourceStrengths(): number[] {
    return [...this.srcStrength];
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of [...this.S, ...this.U, ...this.T, ...this.J, this.visTex]) {
      gl.deleteTexture(t.t);
      gl.deleteFramebuffer(t.fb);
    }
    for (const t of [this.bedTex, this.dispTex, this.bedVis]) gl.deleteTexture(t);
    for (const p of Object.values(this.progs)) gl.deleteProgram(p.p);
  }
}
