// 2D Ising model, J = 1, k_B = 1, no field, periodic boundaries.
// Single-spin Metropolis with a local ΔE: the same Markov chain as the MPhys
// code (random site, accept if ΔE ≤ 0 or r < exp(−ΔE/T)), which recomputed
// the whole-lattice energy per attempt; here ΔE = 2 s_k Σ neighbours, O(1).
// Pure: no DOM, so it can be tested in Node.

export class IsingModel {
  readonly L: number;
  readonly s: Int8Array;
  private T = 2.27;
  private w4 = 0; // exp(−4/T), the ΔE = 4 acceptance probability
  private w8 = 0; // exp(−8/T), the ΔE = 8 acceptance probability
  private rand: () => number;

  constructor(L = 96, T = 2.27, rand: () => number = Math.random) {
    this.L = L;
    this.s = new Int8Array(L * L);
    this.rand = rand;
    this.setTemperature(T);
    this.randomise();
  }

  get temperature(): number {
    return this.T;
  }

  /** Cache the two Boltzmann factors; called only when T changes. */
  setTemperature(T: number): void {
    this.T = T;
    this.w4 = Math.exp(-4 / T);
    this.w8 = Math.exp(-8 / T);
  }

  /** Infinite-temperature start (the "Re-heat" button). */
  randomise(): void {
    const s = this.s;
    for (let k = 0; k < s.length; k++) s[k] = this.rand() < 0.5 ? 1 : -1;
  }

  /** One sweep = L² single-spin attempts at random sites. */
  sweep(): void {
    const L = this.L;
    const s = this.s;
    const n = L * L;
    const rand = this.rand;
    const w4 = this.w4;
    const w8 = this.w8;
    for (let a = 0; a < n; a++) {
      const i = (rand() * L) | 0;
      const j = (rand() * L) | 0;
      const row = j * L;
      const k = row + i;
      const nb =
        (s[row + (i + 1 === L ? 0 : i + 1)] as number) +
        (s[row + (i === 0 ? L - 1 : i - 1)] as number) +
        (s[(j + 1 === L ? 0 : j + 1) * L + i] as number) +
        (s[(j === 0 ? L - 1 : j - 1) * L + i] as number);
      const dE = 2 * (s[k] as number) * nb;
      if (dE <= 0 || rand() < (dE === 4 ? w4 : w8)) s[k] = -(s[k] as number);
    }
  }

  /** Magnetisation per spin, m = Σ s / L² (in [−1, 1]). */
  magnetisation(): number {
    let sum = 0;
    const s = this.s;
    for (let k = 0; k < s.length; k++) sum += s[k] as number;
    return sum / s.length;
  }
}

/** Onsager's exact critical temperature, 2 / ln(1 + √2). */
export const T_C = 2 / Math.log(1 + Math.SQRT2);
