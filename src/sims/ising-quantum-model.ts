// 1D transverse-field Ising chain, H = −J Σ σᶻᵢσᶻᵢ₊₁ − h Σ σˣᵢ, simulated in
// continuous imaginary time τ ∈ [0, β) with a Swendsen–Wang cluster algorithm
// (the quantum–classical mapping: each site becomes a world-line in τ).
// Open chain in space (as in the MPhys code), periodic in τ.
//
// One Monte Carlo cycle, in the stages the toy steps through:
//   1. world-lines: each site's spin as a function of τ (kinks = spin flips)
//   2. cuts:        Poisson cuts at rate h on every line; existing kinks are
//                   cuts too. Cuts split each line into segments.
//   3. bonds:       Poisson bond events at rate 2J between neighbouring lines;
//                   a bond is kept only if both spins agree at that τ.
//   4. clusters:    union–find over segments joined by bonds. A segment with
//                   no bonds is its own cluster (it still gets flipped).
//   5. flip:        every cluster flips with probability ½.
//   6. clean:       cuts with the same spin on both sides are removed.
// Rates from the Trotter limit: in-τ coupling 1 − tanh(hΔτ) → cut rate h;
// in-space coupling 1 − e^(−2JΔτ) → bond rate 2J. Ground-state h_c/J = 1.
// Pure: no DOM, so it can be tested in Node.

export type Stage = 0 | 1 | 2 | 3 | 4 | 5;
export const STAGE_NAMES = [
  'world-lines',
  'cuts (transverse field, rate h)',
  'bonds where the spins agree (rate 2J)',
  'clusters',
  'flip each cluster with p = ½',
  'clean up: drop redundant cuts',
] as const;

export interface Segment {
  site: number;
  t0: number;   // start time
  t1: number;   // end time; may exceed β when it wraps through τ = 0
  spin: number; // +1 / −1
}
export interface Bond {
  site: number; // bond between site and site + 1
  t: number;
  a: number;    // segment index on site
  b: number;    // segment index on site + 1
}

export class QuantumIsingModel {
  readonly L: number;
  readonly beta: number;
  readonly J = 1;
  h: number;
  /** Per site: spin at τ = 0⁺ and sorted kink times (spin flips) in (0, β). */
  spin0: Int8Array;
  kinks: number[][];
  // Per-cycle working state, exposed for drawing.
  stage: Stage = 0;
  newCuts: number[][] = [];
  cuts: number[][] = [];          // kinks ∪ new cuts, sorted
  segments: Segment[] = [];
  segStart: number[] = [];        // first segment index for each site
  bonds: Bond[] = [];
  cluster: Int32Array = new Int32Array(0); // cluster root per segment
  clusterCount = 0;
  private rand: () => number;

  constructor(L = 12, h = 1, rand: () => number = Math.random, beta = 2 * L) {
    this.L = L;
    this.beta = beta;
    this.h = h;
    this.rand = rand;
    this.spin0 = new Int8Array(L);
    this.kinks = [];
    this.randomise();
  }

  /** Random start: random spins with a few random kinks per line. */
  randomise(): void {
    this.kinks = [];
    for (let i = 0; i < this.L; i++) {
      this.spin0[i] = this.rand() < 0.5 ? 1 : -1;
      const k: number[] = [];
      const n = 2 * Math.floor(this.rand() * 4); // even number of kinks (τ-periodic)
      for (let j = 0; j < n; j++) k.push(this.rand() * this.beta);
      k.sort((x, y) => x - y);
      this.kinks.push(k);
    }
    this.stage = 0;
    this.resetWork();
  }

  private resetWork(): void {
    this.newCuts = this.kinks.map(() => []);
    this.cuts = this.kinks.map((k) => k.slice());
    this.segments = [];
    this.segStart = [];
    this.bonds = [];
    this.cluster = new Int32Array(0);
    this.clusterCount = 0;
  }

  private poisson(rate: number): number[] {
    const out: number[] = [];
    if (rate <= 0) return out;
    let t = -Math.log(1 - this.rand()) / rate;
    while (t < this.beta) {
      out.push(t);
      t += -Math.log(1 - this.rand()) / rate;
    }
    return out;
  }

  /** Spin of site i at time t, from the kink list. */
  spinAt(i: number, t: number): number {
    const k = this.kinks[i] as number[];
    let s = this.spin0[i] as number;
    for (const kt of k) {
      if (kt > t) break;
      s = -s;
    }
    return s;
  }

  // ── stages ────────────────────────────────────────────────────────
  /** 1 → 2: add Poisson cuts; build segments. */
  private doCuts(): void {
    this.newCuts = [];
    this.cuts = [];
    for (let i = 0; i < this.L; i++) {
      const nc = this.poisson(this.h);
      this.newCuts.push(nc);
      this.cuts.push([...(this.kinks[i] as number[]), ...nc].sort((x, y) => x - y));
    }
    // Segments: arcs between consecutive cuts around the τ circle. With no
    // cuts the whole line is a single segment.
    this.segments = [];
    this.segStart = [];
    for (let i = 0; i < this.L; i++) {
      this.segStart.push(this.segments.length);
      const c = this.cuts[i] as number[];
      if (c.length === 0) {
        this.segments.push({ site: i, t0: 0, t1: this.beta, spin: this.spin0[i] as number });
        continue;
      }
      // Walk cuts and kinks together (kinks are a subset of cuts): the spin
      // just after cut j is spin0 flipped once per kink at or before it. O(k).
      const k = this.kinks[i] as number[];
      let spin = this.spin0[i] as number;
      let p = 0;
      for (let j = 0; j < c.length; j++) {
        const t0 = c[j] as number;
        while (p < k.length && (k[p] as number) <= t0) {
          spin = -spin;
          p++;
        }
        const t1 = j + 1 < c.length ? (c[j + 1] as number) : (c[0] as number) + this.beta; // last one wraps
        this.segments.push({ site: i, t0, t1, spin });
      }
    }
    this.segStart.push(this.segments.length);
  }

  /** Index of the segment on site i that contains time t. */
  segmentAt(i: number, t: number): number {
    const c = this.cuts[i] as number[];
    const base = this.segStart[i] as number;
    if (c.length === 0) return base;
    // segment j covers [c[j], c[j+1]); times before c[0] belong to the last (wrapping) segment
    let lo = 0;
    let hi = c.length - 1;
    if (t < (c[0] as number)) return base + c.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((c[mid] as number) <= t) lo = mid;
      else hi = mid - 1;
    }
    return base + lo;
  }

  /** 2 → 3: Poisson bond events at rate 2J; keep those joining equal spins. */
  private doBonds(): void {
    this.bonds = [];
    for (let i = 0; i + 1 < this.L; i++) {
      for (const t of this.poisson(2 * this.J)) {
        const a = this.segmentAt(i, t);
        const b = this.segmentAt(i + 1, t);
        if ((this.segments[a] as Segment).spin === (this.segments[b] as Segment).spin) {
          this.bonds.push({ site: i, t, a, b });
        }
      }
    }
  }

  /** 3 → 4: union–find over bonds. Every segment starts as its own cluster. */
  private doClusters(): void {
    const n = this.segments.length;
    const parent = new Int32Array(n);
    for (let k = 0; k < n; k++) parent[k] = k;
    const find = (k: number): number => {
      while (parent[k] !== k) {
        parent[k] = parent[parent[k] as number] as number; // path halving
        k = parent[k] as number;
      }
      return k;
    };
    for (const b of this.bonds) {
      const ra = find(b.a);
      const rb = find(b.b);
      if (ra !== rb) parent[ra] = rb;
    }
    this.cluster = new Int32Array(n);
    const roots = new Set<number>();
    for (let k = 0; k < n; k++) {
      const r = find(k);
      this.cluster[k] = r;
      roots.add(r);
    }
    this.clusterCount = roots.size;
  }

  /** 4 → 5: flip each cluster with probability ½ (isolated segments included). */
  private doFlip(): void {
    const flip = new Map<number, boolean>();
    for (let k = 0; k < this.segments.length; k++) {
      const r = this.cluster[k] as number;
      if (!flip.has(r)) flip.set(r, this.rand() < 0.5);
      if (flip.get(r)) {
        const s = this.segments[k] as Segment;
        s.spin = -s.spin;
      }
    }
  }

  /** 5 → 0: rebuild kinks from segments, dropping cuts with equal spins on both sides. */
  private doClean(): void {
    for (let i = 0; i < this.L; i++) {
      const a = this.segStart[i] as number;
      const b = this.segStart[i + 1] as number;
      const segs = this.segments.slice(a, b);
      if (segs.length === 1) {
        this.spin0[i] = (segs[0] as Segment).spin;
        this.kinks[i] = [];
        continue;
      }
      const k: number[] = [];
      for (let j = 0; j < segs.length; j++) {
        const prev = segs[(j - 1 + segs.length) % segs.length] as Segment;
        const cur = segs[j] as Segment;
        if (prev.spin !== cur.spin) k.push(cur.t0);
      }
      // the wrapping (last) segment holds the spin at τ = 0⁺
      this.spin0[i] = (segs[segs.length - 1] as Segment).spin;
      this.kinks[i] = k.sort((x, y) => x - y);
    }
  }

  /** Advance one stage (for the stepper). Returns the new stage. */
  advance(): Stage {
    switch (this.stage) {
      case 0: this.doCuts(); break;
      case 1: this.doBonds(); break;
      case 2: this.doClusters(); break;
      case 3: this.doFlip(); break;
      case 4: this.doClean(); break;
      case 5: this.resetWork(); break;
    }
    this.stage = ((this.stage + 1) % 6) as Stage;
    return this.stage;
  }

  /** One full cycle from stage 0 back to stage 0. */
  cycle(): void {
    // From stage 0 this is exactly six advances; from mid-cycle it finishes
    // the current cycle.
    do this.advance();
    while (this.stage !== 0);
  }

  /** Magnetisation per site, m = (1/Lβ) Σᵢ ∫ sᵢ(τ) dτ (valid at stage 0). */
  magnetisation(): number {
    let total = 0;
    for (let i = 0; i < this.L; i++) {
      const k = this.kinks[i] as number[];
      let s = this.spin0[i] as number;
      let t = 0;
      for (const kt of k) {
        total += s * (kt - t);
        t = kt;
        s = -s;
      }
      total += s * (this.beta - t);
    }
    return total / (this.L * this.beta);
  }
}
