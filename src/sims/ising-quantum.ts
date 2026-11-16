// Quantum Ising world-line toy: mounts onto a [data-qising] root
// (see QuantumIsingToy.astro). The displayed chain steps through the six
// stages of one Swendsen–Wang cycle, by hand (Next step) or on a timer (Play).
// The ⟨|m|⟩ readout comes from a second chain at the same h that runs whole
// cycles in the background while the toy plays (and a burst per manual
// cycle), so the average converges in seconds instead of minutes.
import { QuantumIsingModel, STAGE_NAMES, type Segment } from './ising-quantum-model';
import { runSim, cssColour } from './runner';

const L = 12;
const STAGE_MS = 380;      // time per stage in Play mode
const BG_FRAME_MS = 1.5;   // background-cycle time budget per frame while playing
const BG_PER_STEP = 40;    // background cycles each time a manual cycle completes
const BURN_IN = 60;        // background cycles discarded after h changes
const BURST = 300;         // cycles run (in time-sliced chunks) after load or an h change

type RGB = [number, number, number];
const rgba = (c: RGB, a: number): string => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

export function mountQuantumIsing(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas');
  const slider = root.querySelector<HTMLInputElement>('input[type="range"]');
  const hOut = root.querySelector<HTMLElement>('[data-q-h]');
  const mOut = root.querySelector<HTMLElement>('[data-q-m]');
  const stageOut = root.querySelector<HTMLElement>('[data-q-stage]');
  const status = root.querySelector<HTMLElement>('[data-q-status]');
  const next = root.querySelector<HTMLButtonElement>('[data-q-next]');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !slider || !ctx) return;

  const h0 = Number(slider.value);
  const view = new QuantumIsingModel(L, h0);
  const bg = new QuantumIsingModel(L, h0);
  let bgCount = 0;
  let mSum = 0;
  let mN = 0;
  /** Run up to n background cycles, stopping early once budgetMs has passed. Returns cycles run. */
  const runBackground = (n: number, budgetMs = Infinity): number => {
    const t0 = performance.now();
    let k = 0;
    for (; k < n; k++) {
      if (performance.now() - t0 > budgetMs) break;
      bg.cycle();
      bgCount++;
      if (bgCount > BURN_IN) {
        mSum += Math.abs(bg.magnetisation());
        mN++;
      }
    }
    return k;
  };
  // After load or an h change: a burst of cycles in 6 ms slices, so the
  // readout has a value even when paused, without blocking the page.
  let burstLeft = 0;
  let burstTimer = 0;
  const burstChunk = (): void => {
    burstTimer = 0;
    burstLeft -= runBackground(burstLeft, 6);
    updateReadouts();
    if (burstLeft > 0) burstTimer = window.setTimeout(burstChunk, 0);
  };
  const startBurst = (delay: number): void => {
    burstLeft = BURST;
    if (burstTimer) clearTimeout(burstTimer);
    burstTimer = window.setTimeout(burstChunk, delay);
  };

  const chalk = cssColour(root, '--chalk', [237, 235, 228]);
  const yellow = cssColour(root, '--chalk-yellow', [242, 214, 117]);
  const pink = cssColour(root, '--chalk-pink', [242, 167, 167]);
  const palette: RGB[] = [
    yellow, pink,
    cssColour(root, '--chalk-blue', [156, 201, 232]),
    cssColour(root, '--chalk-green', [168, 216, 160]),
    cssColour(root, '--chalk-lilac', [201, 179, 230]),
    cssColour(root, '--chalk-orange', [242, 184, 128]),
    cssColour(root, '--sepia', [199, 162, 122]),
    chalk,
  ];
  const muted = cssColour(root, '--chalk-muted', [201, 204, 192]);

  // ── drawing ───────────────────────────────────────────────────────
  let W = 0;
  let dirty = true;
  const resize = (): void => {
    const css = canvas.getBoundingClientRect().width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const next = Math.max(1, Math.round(css * dpr));
    if (next !== W) {
      W = next;
      canvas.width = W;
      canvas.height = W;
      dirty = true;
      draw();
    }
  };

  const draw = (): void => {
    if (!W || !dirty) return;
    dirty = false;
    const u = W / 480;
    const padL = 34 * u;
    const padR = 18 * u;
    const padT = 14 * u;
    const padB = 34 * u;
    const plotW = W - padL - padR;
    const plotH = W - padT - padB;
    const colX = (i: number): number => padL + ((i + 0.5) / L) * plotW;
    const tY = (t: number): number => padT + plotH * (1 - t / view.beta);
    const lineW = 5 * u;
    ctx.clearRect(0, 0, W, W);

    // axes in hand lettering
    ctx.fillStyle = rgba(muted, 0.9);
    ctx.font = `${17 * u}px Caveat, cursive`;
    ctx.textAlign = 'center';
    ctx.fillText('site →', padL + plotW / 2, W - 10 * u);
    ctx.save();
    ctx.translate(14 * u, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('imaginary time τ →', 0, 0);
    ctx.restore();

    const stage = view.stage;
    // cluster colours, in order of first appearance
    const colourOf = new Map<number, RGB>();
    const clusterColour = (seg: number): RGB => {
      const r = view.cluster[seg] as number;
      let c = colourOf.get(r);
      if (!c) {
        c = palette[colourOf.size % palette.length] as RGB;
        colourOf.set(r, c);
      }
      return c;
    };
    const showClusters = stage === 3 || stage === 4;

    const strokeSpan = (x: number, t0: number, t1: number, style: string): void => {
      ctx.strokeStyle = style;
      ctx.beginPath();
      ctx.moveTo(x, tY(t0));
      ctx.lineTo(x, tY(t1));
      ctx.stroke();
    };
    ctx.lineWidth = lineW;
    ctx.lineCap = 'butt';

    if (stage === 0 || stage === 5) {
      // plain world-lines from the kink lists: + bright chalk, − faint chalk
      for (let i = 0; i < L; i++) {
        let s = view.spin0[i] as number;
        let t = 0;
        for (const kt of view.kinks[i] as number[]) {
          strokeSpan(colX(i), t, kt, s > 0 ? rgba(chalk, 0.95) : rgba(chalk, 0.22));
          t = kt;
          s = -s;
        }
        strokeSpan(colX(i), t, view.beta, s > 0 ? rgba(chalk, 0.95) : rgba(chalk, 0.22));
      }
    } else {
      view.segments.forEach((seg: Segment, k: number) => {
        const base = showClusters ? clusterColour(k) : chalk;
        const style = rgba(base, seg.spin > 0 ? 0.95 : showClusters ? 0.4 : 0.22);
        const x = colX(seg.site);
        if (seg.t1 <= view.beta) strokeSpan(x, seg.t0, seg.t1, style);
        else {
          strokeSpan(x, seg.t0, view.beta, style);
          strokeSpan(x, 0, seg.t1 - view.beta, style);
        }
      });
    }

    // bonds (rungs) from stage 2 on
    if (stage >= 2 && stage <= 4) {
      ctx.lineWidth = 2.2 * u;
      for (const b of view.bonds) {
        ctx.strokeStyle = showClusters ? rgba(clusterColour(b.a), 0.9) : rgba(yellow, 0.85);
        ctx.beginPath();
        ctx.moveTo(colX(b.site), tY(b.t));
        ctx.lineTo(colX(b.site + 1), tY(b.t));
        ctx.stroke();
      }
    }

    // cuts from stage 1 to 2: new cuts pink, existing kinks (also cuts) fainter
    if (stage === 1 || stage === 2) {
      ctx.lineWidth = 2.4 * u;
      const half = 9 * u;
      for (let i = 0; i < L; i++) {
        const x = colX(i);
        for (const t of view.kinks[i] as number[]) {
          ctx.strokeStyle = rgba(pink, 0.5);
          ctx.beginPath(); ctx.moveTo(x - half, tY(t)); ctx.lineTo(x + half, tY(t)); ctx.stroke();
        }
        for (const t of view.newCuts[i] as number[]) {
          ctx.strokeStyle = rgba(pink, 1);
          ctx.beginPath(); ctx.moveTo(x - half, tY(t)); ctx.lineTo(x + half, tY(t)); ctx.stroke();
        }
      }
    }
  };

  // ── readouts and labels ───────────────────────────────────────────
  const stageText = (): string => `${view.stage + 1} · ${STAGE_NAMES[view.stage]}`;
  let label = '';
  const updateLabel = (): void => {
    const extra = view.stage === 3 || view.stage === 4 ? `, ${view.clusterCount} clusters` : '';
    const next =
      `World-lines of a ${L}-site quantum Ising chain in imaginary time, field h = ${view.h.toFixed(2)}: ` +
      `stage ${view.stage + 1} of 6, ${STAGE_NAMES[view.stage]}${extra}. Bright lines are up spins, faint lines are down spins.`;
    if (next !== label) {
      label = next;
      canvas.setAttribute('aria-label', label);
    }
  };
  const updateReadouts = (): void => {
    if (stageOut) stageOut.textContent = stageText();
    if (mOut) mOut.textContent = mN > 0 ? (mSum / mN).toFixed(2) : '—';
  };

  const advance = (): void => {
    const before = view.stage;
    view.advance();
    if (before === 4) runBackground(BG_PER_STEP, 8); // a cycle was just completed
    dirty = true;
  };

  let last = 0;
  runSim('qising', root, {
    step: () => {
      const now = performance.now();
      if (now - last >= STAGE_MS) {
        last = now;
        advance();
        updateReadouts();
        if (view.stage === 0) updateLabel(); // once per cycle while playing
      }
      runBackground(Infinity, BG_FRAME_MS);
    },
    draw,
    tick: (f) => {
      if (f % 15 === 0) updateReadouts();
    },
  });

  next?.addEventListener('click', () => {
    advance();
    draw();
    updateReadouts();
    updateLabel();
    if (status) status.textContent = `Stage ${stageText()}`;
  });
  slider.addEventListener('input', () => {
    const h = Number(slider.value);
    view.h = h;
    bg.h = h;
    bgCount = 0;
    mSum = 0;
    mN = 0;
    if (hOut) hOut.textContent = h.toFixed(2);
    updateReadouts();
    updateLabel();
    startBurst(150); // debounced while dragging
  });

  new ResizeObserver(resize).observe(canvas);
  resize();
  // Fill the readout the first time the toy comes into view (not at page load).
  const firstView = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      firstView.disconnect();
      if (mN === 0) startBurst(0);
    }
  }, { rootMargin: '300px' });
  firstView.observe(root);
  updateReadouts();
  updateLabel();
  // Caveat may arrive after the first paint: redraw the axis labels then.
  void document.fonts?.ready.then(() => {
    dirty = true;
    draw();
  });
}
