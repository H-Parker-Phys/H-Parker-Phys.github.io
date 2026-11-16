// Ising lattice toy: mounts onto a [data-ising] root (see IsingToy.astro).
// 96 × 96 lattice drawn at one canvas pixel per spin and scaled up with
// image-rendering: pixelated, so DPR doesn't affect the work per frame.
// One Metropolis sweep per animation frame.
import { IsingModel, T_C } from './ising-model';
import { runSim, cssColour } from './runner';

const L = 96;

function describe(T: number, absM: number): string {
  const phase =
    T < T_C - 0.15 ? 'below the critical temperature, so it orders'
    : T > T_C + 0.15 ? 'above the critical temperature, so it stays disordered'
    : 'close to the critical temperature';
  return `Live 2D Ising lattice at temperature ${T.toFixed(2)}, ${phase}; magnetisation about ${absM.toFixed(1)}. Chalk squares are up spins, bare board is down spins.`;
}

export function mountIsing(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas');
  const slider = root.querySelector<HTMLInputElement>('input[type="range"]');
  const tOut = root.querySelector<HTMLElement>('[data-ising-t]');
  const mOut = root.querySelector<HTMLElement>('[data-ising-m]');
  const reheat = root.querySelector<HTMLButtonElement>('[data-ising-reheat]');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !slider || !ctx) return;

  canvas.width = L;
  canvas.height = L;
  const model = new IsingModel(L, Number(slider.value));
  const img = ctx.createImageData(L, L);
  const [cr, cg, cb] = cssColour(root, '--chalk', [237, 235, 228]);
  // Per-cell chalk grain, fixed per lattice site.
  const grain = new Uint8Array(L * L);
  for (let k = 0; k < grain.length; k++) grain[k] = Math.round(235 * (0.7 + 0.3 * Math.random()));
  // RGB never changes, only alpha: fill it once.
  const d = img.data;
  for (let k = 0; k < L * L; k++) {
    d[k * 4] = cr;
    d[k * 4 + 1] = cg;
    d[k * 4 + 2] = cb;
  }

  let label = '';
  const updateLabel = (): void => {
    const next = describe(model.temperature, Math.abs(model.magnetisation()));
    if (next !== label) {
      label = next;
      canvas.setAttribute('aria-label', label);
    }
  };

  const sim = runSim('ising', root, {
    step: () => model.sweep(),
    draw: () => {
      const s = model.s;
      for (let k = 0; k < s.length; k++) d[k * 4 + 3] = (s[k] as number) > 0 ? (grain[k] as number) : 0;
      ctx.putImageData(img, 0, 0);
    },
    tick: (f) => {
      if (f % 6 === 0 && mOut) mOut.textContent = Math.abs(model.magnetisation()).toFixed(2);
      if (f % 90 === 0) updateLabel();
    },
  });

  const setT = (): void => {
    const T = Number(slider.value);
    model.setTemperature(T);
    if (tOut) tOut.textContent = T.toFixed(2);
    updateLabel();
  };
  slider.addEventListener('input', setT);
  reheat?.addEventListener('click', () => {
    model.randomise();
    if (mOut) mOut.textContent = Math.abs(model.magnetisation()).toFixed(2);
    updateLabel();
    sim.wake();
  });
  setT();
  if (mOut) mOut.textContent = Math.abs(model.magnetisation()).toFixed(2);
}
