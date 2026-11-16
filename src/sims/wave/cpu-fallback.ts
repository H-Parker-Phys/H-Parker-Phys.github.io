// CPU fallback for browsers without WebGL2 float render targets: linear
// shallow-water equations on a coarse staggered grid (after the mock-up's
// solver), same invented bathymetry and palette as the GPU tank.
//   η_t = −∇·(h u) + source,   u_t = −g∇η − friction
// Breaking is a crude rule: where η exceeds a fraction of the depth, mark foam
// and damp the crest. Tank units and g = 1, as in bathymetry.ts.
import { sampleBed, TANK_W, TANK_H, H_DEEP } from './bathymetry';

const hex = (v: string): [number, number, number] => [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];
const DEEP = hex('#0b2e3f');
const SHALLOW = hex('#1d7a8c');
const FOAM = hex('#e8f1f0');
const SAND_WET = hex('#8a7a5e');
const SAND_DRY = hex('#d8c49a');
const ROCK = hex('#6b6258');

export class CpuTank {
  readonly NX = 192;
  readonly NY = 96;
  readonly dx = TANK_W / 192;
  readonly dt: number;
  readonly period: number;
  time = 0;
  private c: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private img: ImageData | null;
  private h: Float32Array;
  private rock: Float32Array;
  private wet: Uint8Array;
  private hu: Float32Array;
  private hv: Float32Array;
  private eta: Float32Array;
  private u: Float32Array;
  private v: Float32Array;
  private foam: Float32Array;
  private noise: Float32Array;
  private sponge: Float32Array;
  private src: Float32Array;
  private srcD: number;
  private omega: number;
  private bigSet: [number, number] = [-1e9, 0];

  constructor(canvas: HTMLCanvasElement) {
    const { NX, NY, dx } = this;
    this.c = canvas;
    canvas.width = NX;
    canvas.height = NY;
    this.ctx = canvas.getContext('2d');
    this.img = this.ctx ? this.ctx.createImageData(NX, NY) : null;
    const n = NX * NY;
    const b = sampleBed(NX, NY);
    this.h = b.h;
    this.rock = b.rock;
    this.wet = new Uint8Array(n);
    for (let k = 0; k < n; k++) this.wet[k] = this.h[k]! > 0.15 ? 1 : 0;
    // Face depths (zero where either side is dry: a wall).
    this.hu = new Float32Array((NX + 1) * NY);
    this.hv = new Float32Array(NX * (NY + 1));
    for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) {
      const a = j * NX + i - 1;
      this.hu[j * (NX + 1) + i] = this.wet[a] && this.wet[a + 1] ? 0.5 * (this.h[a]! + this.h[a + 1]!) : 0;
    }
    for (let j = 1; j < NY; j++) for (let i = 0; i < NX; i++) {
      const a = (j - 1) * NX + i, c = j * NX + i;
      this.hv[c] = this.wet[a] && this.wet[c] ? 0.5 * (this.h[a]! + this.h[c]!) : 0;
    }
    this.eta = new Float32Array(n);
    this.u = new Float32Array((NX + 1) * NY);
    this.v = new Float32Array(NX * (NY + 1));
    this.foam = new Float32Array(n);
    this.noise = new Float32Array(n);
    for (let k = 0; k < n; k++) this.noise[k] = Math.random();

    this.dt = (0.45 * dx) / Math.sqrt(H_DEEP);
    // Same swell wavelength as the GPU tank; non-dispersive here.
    const lam = 48;
    const k = (2 * Math.PI) / lam;
    this.omega = k * Math.sqrt(H_DEEP);
    this.period = (2 * Math.PI) / this.omega;
    // Sponges (left, top, bottom) and a Gaussian source line in x.
    this.sponge = new Float32Array(n);
    this.src = new Float32Array(n);
    const sigma = 0.11 * lam, xs = 96;
    const fhat = sigma * Math.sqrt(2 * Math.PI) * Math.exp(-(k * k * sigma * sigma) / 2);
    this.srcD = (2 * k * H_DEEP * 0.2) / (this.omega * fhat);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const x = (i + 0.5) * dx, y = (j + 0.5) * dx, c = j * NX + i;
      const r = (d: number, w: number): number => (d < w ? 0.5 * ((w - d) / w) ** 2 : 0);
      this.sponge[c] = Math.max(r(x, 72), r(y, 20), r(TANK_H - y, 20));
      const ty = Math.min(1, Math.max(0, (y - 20) / 24), Math.max(0, (TANK_H - 20 - y) / 24));
      this.src[c] = Math.exp(-((x - xs) ** 2) / (2 * sigma * sigma)) * ty * ty * (3 - 2 * ty);
    }
  }

  private envelope(t: number): number {
    const T = this.period;
    const ramp = t < 3 * T ? Math.sin((Math.PI / 2) * (t / (3 * T))) ** 2 : 1;
    const mod = 0.82 + 0.18 * Math.sin((2 * Math.PI * t) / (11 * T));
    const [t0, d] = this.bigSet;
    const big = t > t0 && t < t0 + d ? 1.1 * Math.sin((Math.PI * (t - t0)) / d) ** 2 : 0;
    return ramp * mod * (1 + big);
  }

  sendBigSet(): void {
    const [t0, d] = this.bigSet;
    if (this.time < t0 + d) return;
    this.bigSet = [this.time, 4.5 * this.period];
  }

  poke(x: number, y: number): void {
    const { NX, NY, dx } = this;
    const ci = x / dx - 0.5, cj = y / dx - 0.5, R = 5 / dx + 1;
    for (let j = Math.max(1, Math.floor(cj - 3 * R)); j < Math.min(NY - 1, cj + 3 * R); j++)
      for (let i = Math.max(1, Math.floor(ci - 3 * R)); i < Math.min(NX - 1, ci + 3 * R); i++) {
        const k = j * NX + i;
        if (!this.wet[k]) continue;
        this.eta[k]! += 0.9 * Math.exp(-((i - ci) ** 2 + (j - cj) ** 2) / (R * R));
      }
  }

  step(): void {
    const { NX, NY, dt, eta, u, v, hu, hv, wet, h, foam, sponge } = this;
    const NX1 = NX + 1, rdx = 1 / this.dx;
    this.time += dt;
    const s = this.srcD * this.envelope(this.time) * Math.sin(this.omega * this.time);
    for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) {
      const k = j * NX1 + i, hf = hu[k]!;
      if (hf <= 0) { u[k] = 0; continue; }
      const a = j * NX + i - 1;
      const damp = 1 + dt * (0.5 * (sponge[a]! + sponge[a + 1]!) + 0.004 / hf);
      u[k] = (u[k]! - dt * (eta[a + 1]! - eta[a]!) * rdx) / damp;
    }
    for (let j = 1; j < NY; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i, hf = hv[k]!;
      if (hf <= 0) { v[k] = 0; continue; }
      const damp = 1 + dt * (0.5 * (sponge[k]! + sponge[k - NX]!) + 0.004 / hf);
      v[k] = (v[k]! - dt * (eta[k]! - eta[k - NX]!) * rdx) / damp;
    }
    const fd = Math.exp(-dt / (2.2 * this.period));
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      if (!wet[k]) { eta[k] = 0; continue; }
      const ue = j * NX1 + i;
      const div = (u[ue + 1]! * hu[ue + 1]! - u[ue]! * hu[ue]!) + (v[k + NX]! * (j + 1 < NY ? hv[k + NX]! : 0) - v[k]! * hv[k]!);
      eta[k] = (eta[k]! - dt * (div * rdx - s * this.src[k]!)) / (1 + dt * sponge[k]!);
      if (eta[k]! > 0.4 * h[k]!) {
        foam[k] = 1;
        eta[k]! *= 0.85;
        u[ue]! *= 0.8;
        u[ue + 1]! *= 0.8;
      }
      foam[k]! *= fd;
    }
  }

  draw(): void {
    const { NX, NY, eta, h, rock } = this;
    if (!this.ctx || !this.img) return;
    const d = this.img.data;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i, p = k * 4;
      let r: number, g: number, b: number;
      if (!this.wet[k]) {
        const e = Math.min(1, Math.max(0, (-h[k]! - 0.15) / 1.45));
        const gr = 0.92 + 0.12 * this.noise[k]!;
        const rk = rock[k]!;
        r = ((SAND_WET[0] + (SAND_DRY[0] - SAND_WET[0]) * e) * (1 - rk) + ROCK[0] * rk) * gr;
        g = ((SAND_WET[1] + (SAND_DRY[1] - SAND_WET[1]) * e) * (1 - rk) + ROCK[1] * rk) * gr;
        b = ((SAND_WET[2] + (SAND_DRY[2] - SAND_WET[2]) * e) * (1 - rk) + ROCK[2] * rk) * gr;
      } else {
        const t = Math.min(1, Math.max(0, h[k]! / H_DEEP));
        const sm = t * t * (3 - 2 * t);
        r = SHALLOW[0] + (DEEP[0] - SHALLOW[0]) * sm;
        g = SHALLOW[1] + (DEEP[1] - SHALLOW[1]) * sm;
        b = SHALLOW[2] + (DEEP[2] - SHALLOW[2]) * sm;
        const ex = i > 0 && i < NX - 1 ? eta[k + 1]! - eta[k - 1]! : 0;
        const ey = j > 0 && j < NY - 1 ? eta[k + NX]! - eta[k - NX]! : 0;
        const l = Math.max(0.6, Math.min(1.5, 1 + 1.4 * ex + 0.6 * ey + 0.25 * eta[k]!));
        r *= l; g *= l; b *= l;
        const f = Math.min(0.9, this.foam[k]! * 1.2) * (0.75 + 0.25 * this.noise[k]!);
        r += (FOAM[0] - r) * f; g += (FOAM[1] - g) * f; b += (FOAM[2] - b) * f;
      }
      d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = 255;
    }
    this.ctx.putImageData(this.img, 0, 0);
  }

  // Test hooks.
  finite(): boolean { return this.eta.every((x) => Number.isFinite(x)) && this.u.every((x) => Number.isFinite(x)); }
  maxEta(): number { let m = 0; for (const x of this.eta) m = Math.max(m, Math.abs(x)); return m; }
  get canvas(): HTMLCanvasElement { return this.c; }
}
