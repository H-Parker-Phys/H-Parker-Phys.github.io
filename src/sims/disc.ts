// Electrons-on-a-disc toy: mounts onto a [data-disc] root (see DiscToy.astro).
// ~300 trial moves per frame, geometric cooling, T = 0 quench, then stops
// computing once settled. Canvas backing store follows the CSS size, with
// devicePixelRatio capped at 2.
import { DiscModel, type DiscPhase } from './disc-model';
import { runSim, cssColour } from './runner';

const PHASE_TEXT: Record<DiscPhase, string> = {
  annealing: 'cooling',
  quench: 'final quench',
  settled: 'settled',
};

export function mountDisc(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas');
  const slider = root.querySelector<HTMLInputElement>('input[type="range"]');
  const nOut = root.querySelector<HTMLElement>('[data-disc-n]');
  const eOut = root.querySelector<HTMLElement>('[data-disc-e]');
  const pOut = root.querySelector<HTMLElement>('[data-disc-phase]');
  const shake = root.querySelector<HTMLButtonElement>('[data-disc-shake]');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !slider || !ctx) return;

  const model = new DiscModel(Number(slider.value));
  const [chR, chG, chB] = cssColour(root, '--chalk', [237, 235, 228]);
  const [yR, yG, yB] = cssColour(root, '--chalk-yellow', [242, 214, 117]);
  const stroke = `rgba(${chR}, ${chG}, ${chB}, 0.75)`;
  const dot = `rgba(${chR}, ${chG}, ${chB}, 0.95)`;
  const halo = `rgba(${yR}, ${yG}, ${yB}, 0.18)`;

  let W = 0; // backing-store size in device pixels
  const resize = (): void => {
    const css = canvas.getBoundingClientRect().width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const next = Math.max(1, Math.round(css * dpr));
    if (next !== W) {
      W = next;
      canvas.width = W;
      canvas.height = W;
      draw();
    }
  };

  const draw = (): void => {
    if (!W) return;
    const cx = W / 2;
    const R = W / 2 - W * 0.046; // margin for the wobble and dot halos
    const unit = W / 480;        // mock-up was drawn at 480 px
    ctx.clearRect(0, 0, W, W);
    // hand-drawn wobble: a few low harmonics on the radius
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 3 * unit;
    ctx.beginPath();
    const segs = 126; // integer harmonics close exactly at 2π
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * 2 * Math.PI;
      const rr = R + unit * (1.2 * Math.sin(a * 7) + 0.8 * Math.sin(a * 13));
      const px = cx + rr * Math.cos(a);
      const py = cx + rr * Math.sin(a);
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    for (let i = 0; i < model.n; i++) {
      const px = cx + (model.x[i] as number) * R;
      const py = cx + (model.y[i] as number) * R;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(px, py, 13 * unit, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(px, py, 6 * unit, 0, 2 * Math.PI);
      ctx.fill();
    }
  };

  let label = '';
  let shownPhase: DiscPhase | null = null;
  const readouts = (): void => {
    if (eOut) eOut.textContent = model.energy().toFixed(3);
    if (model.phase !== shownPhase) {
      shownPhase = model.phase;
      if (pOut) pOut.textContent = PHASE_TEXT[model.phase];
      const next =
        model.phase === 'settled'
          ? `${model.n} charges on a disc, settled at energy ${model.energy().toFixed(2)}: most sit on the rim, any extras form an inner ring.`
          : `${model.n} charges on a disc, ${PHASE_TEXT[model.phase]}: random moves that lower the energy are kept while the system cools.`;
      if (next !== label) {
        label = next;
        canvas.setAttribute('aria-label', label);
      }
    }
  };

  const sim = runSim('disc', root, {
    step: () => {
      model.frame();
    },
    draw,
    tick: (f) => {
      if (f % 10 === 0 || model.phase === 'settled') readouts();
    },
    idle: () => model.phase === 'settled',
  });

  const restart = (n: number): void => {
    model.reset(n);
    shownPhase = null;
    readouts();
    sim.wake();
  };
  slider.addEventListener('input', () => {
    const n = Number(slider.value);
    if (nOut) nOut.textContent = String(n);
    restart(n);
  });
  shake?.addEventListener('click', () => restart(model.n));

  new ResizeObserver(resize).observe(canvas);
  resize();
  readouts();
}
