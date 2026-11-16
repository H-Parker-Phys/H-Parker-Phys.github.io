// N equal point charges confined to the unit disc, E = Σ_{i<j} 1/|r_i − r_j|.
// Random-walk Metropolis with geometric annealing, then a T = 0 quench.
// Faithful to the Year 3 code on the boundary: a move that would leave the
// disc is rejected (the charge stays put), not projected onto the rim.
// Pure: no DOM, so it can be tested in Node.

export interface DiscOptions {
  movesPerFrame?: number; // trial moves per animation frame
  T0?: number;            // starting temperature
  cooling?: number;       // T ← cooling · T per frame
  stepScale?: number;     // step = stepScale · √T ...
  stepFloor?: number;     // ... but never below this
  quenchBelow?: number;   // switch to T = 0 below this temperature
  settleFrames?: number;  // frames without meaningful improvement before "settled"
  settleTol?: number;     // a quench frame that lowers E by less than this counts as idle
}

const DEFAULTS: Required<DiscOptions> = {
  movesPerFrame: 300,
  T0: 0.5,
  cooling: 0.985,
  stepScale: 0.2,
  stepFloor: 0.004,
  quenchBelow: 2e-4,
  settleFrames: 60,
  settleTol: 1e-5,
};

export type DiscPhase = 'annealing' | 'quench' | 'settled';

export class DiscModel {
  n = 0;
  readonly x = new Float64Array(60);
  readonly y = new Float64Array(60);
  T = 0;
  phase: DiscPhase = 'annealing';
  private opt: Required<DiscOptions>;
  private rand: () => number;
  private idle = 0; // consecutive quench frames with negligible improvement

  constructor(n = 20, opts: DiscOptions = {}, rand: () => number = Math.random) {
    this.opt = { ...DEFAULTS, ...opts };
    this.rand = rand;
    this.reset(n);
  }

  /** Uniform random positions in the disc (rejection sampling), and re-heat. */
  reset(n: number): void {
    this.n = Math.max(2, Math.min(60, Math.round(n)));
    for (let i = 0; i < this.n; i++) {
      let px = 0;
      let py = 0;
      do {
        px = this.rand() * 2 - 1;
        py = this.rand() * 2 - 1;
      } while (px * px + py * py >= 1);
      this.x[i] = px;
      this.y[i] = py;
    }
    this.T = this.opt.T0;
    this.phase = 'annealing';
    this.idle = 0;
  }

  get step(): number {
    return Math.max(this.opt.stepFloor, this.opt.stepScale * Math.sqrt(this.T));
  }

  /** Energy change if charge i moved to (nx, ny). O(N). */
  private deltaE(i: number, nx: number, ny: number): number {
    const X = this.x;
    const Y = this.y;
    const ox = X[i] as number;
    const oy = Y[i] as number;
    let dE = 0;
    for (let j = 0; j < this.n; j++) {
      if (j === i) continue;
      const xj = X[j] as number;
      const yj = Y[j] as number;
      const ax = nx - xj;
      const ay = ny - yj;
      const bx = ox - xj;
      const by = oy - yj;
      dE += 1 / Math.sqrt(ax * ax + ay * ay + 1e-12) - 1 / Math.sqrt(bx * bx + by * by + 1e-12);
    }
    return dE;
  }

  /** One animation frame of Monte Carlo. Returns the summed accepted ΔE. */
  frame(): number {
    if (this.phase === 'settled') return 0;
    const { movesPerFrame, cooling, quenchBelow, settleFrames, settleTol } = this.opt;
    const step = this.step;
    const T = this.phase === 'quench' ? 0 : this.T;
    let gained = 0;
    for (let t = 0; t < movesPerFrame; t++) {
      const i = (this.rand() * this.n) | 0;
      const nx = (this.x[i] as number) + (this.rand() * 2 - 1) * step;
      const ny = (this.y[i] as number) + (this.rand() * 2 - 1) * step;
      if (nx * nx + ny * ny >= 1) continue; // leaves the disc: rejected
      const dE = this.deltaE(i, nx, ny);
      if (dE < 0 || (T > 0 && this.rand() < Math.exp(-dE / T))) {
        this.x[i] = nx;
        this.y[i] = ny;
        gained += dE;
      }
    }
    if (this.phase === 'annealing') {
      this.T *= cooling;
      if (this.T < quenchBelow) {
        this.T = 0;
        this.phase = 'quench';
      }
    } else {
      this.idle = gained > -settleTol ? this.idle + 1 : 0;
      if (this.idle >= settleFrames) this.phase = 'settled';
    }
    return gained;
  }

  /** Total energy, O(N²). Call occasionally, not every move. */
  energy(): number {
    let e = 0;
    for (let i = 0; i < this.n; i++) {
      for (let j = i + 1; j < this.n; j++) {
        const dx = (this.x[i] as number) - (this.x[j] as number);
        const dy = (this.y[i] as number) - (this.y[j] as number);
        e += 1 / Math.sqrt(dx * dx + dy * dy);
      }
    }
    return e;
  }
}
