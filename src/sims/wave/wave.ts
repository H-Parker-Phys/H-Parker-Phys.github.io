// Mounts the hero wave tank: WebGL2 Boussinesq solver when the browser can
// render to float textures, otherwise the coarse CPU shallow-water fallback.
// Uses the shared runner (off-screen pause, reduced motion, Play/Pause).
//
// Markup (Hero.astro): [data-wave] containing
//   img.tank-poster   still frame, shown without JS and while warming up
//   canvas            the tank (hidden until the script takes over)
//   [data-wave-aim]   keyboard aiming ring
//   [data-sim-toggle] Play/Pause, [data-wave-set] "Send a bigger set",
//   [data-wave-status] polite live region.
import { runSim } from '../runner';
import { WaveGL, glSupported } from './gl-solver';
import { CpuTank } from './cpu-fallback';
import { TANK_W, TANK_H } from './bathymetry';

/** Simulated time per real second (tank units, g = 1): about 1.6 s per wave. */
const SIM_SPEED = 14;
/** Simulated time to run before the first frame, so swell already fills the tank. */
const WARM_TIME = 240;
const MAX_STEPS_PER_FRAME = 4;

interface Backend {
  kind: 'gl' | 'cpu';
  dt: number;
  time(): number;
  step(n: number): void;
  draw(): void;
  poke(x: number, y: number): void;
  bigSet(): void;
  resize(): void;
}

declare global {
  interface Window { __wave?: { backend: string; grid: [number, number]; steps(): number } }
}

function glBackend(canvas: HTMLCanvasElement, small: boolean): Backend | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  } catch {
    gl = null;
  }
  if (!glSupported(gl)) return null;
  let sim: WaveGL;
  try {
    sim = small ? new WaveGL(gl, { nx: 256, ny: 128, jacobi: 8 }) : new WaveGL(gl, { nx: 512, ny: 256, jacobi: 10 });
  } catch {
    return null;
  }
  const resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.min(2048, Math.max(2, Math.round(canvas.clientWidth * dpr)));
    const h = Math.round(w / 2);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  };
  resize();
  window.__wave = { backend: 'gl', grid: [sim.nx, sim.ny], steps: () => sim.steps };
  return {
    kind: 'gl',
    dt: sim.dt,
    time: () => sim.time,
    step: (n) => sim.step(n),
    draw: () => sim.draw(canvas.width, canvas.height),
    poke: (x, y) => sim.poke(x, y),
    bigSet: () => sim.sendBigSet(),
    resize,
  };
}

function cpuBackend(canvas: HTMLCanvasElement): Backend {
  const t = new CpuTank(canvas);
  window.__wave = { backend: 'cpu', grid: [t.NX, t.NY], steps: () => Math.round(t.time / t.dt) };
  return {
    kind: 'cpu',
    dt: t.dt,
    time: () => t.time,
    step: (n) => { for (let k = 0; k < n; k++) t.step(); },
    draw: () => t.draw(),
    poke: (x, y) => t.poke(x, y),
    bigSet: () => t.sendBigSet(),
    resize: () => {},
  };
}

export function mountWave(root: HTMLElement): void {
  const frame = root.querySelector<HTMLElement>('.tank-frame');
  let canvas = root.querySelector<HTMLCanvasElement>('canvas');
  const poster = root.querySelector<HTMLImageElement>('.tank-poster');
  const aim = root.querySelector<HTMLElement>('[data-wave-aim]');
  const setBtn = root.querySelector<HTMLButtonElement>('[data-wave-set]');
  const toggle = root.querySelector<HTMLButtonElement>('[data-sim-toggle]');
  const status = root.querySelector<HTMLElement>('[data-wave-status]');
  if (!canvas || !frame) return;

  const small = frame.clientWidth < 700 || window.matchMedia('(max-width: 700px)').matches;
  const force = new URLSearchParams(location.search).get('wave');
  let be = force === 'cpu' ? null : glBackend(canvas, small);
  if (!be) {
    // A canvas that already holds a WebGL context can't hand out a 2D one.
    const fresh = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(fresh);
    canvas = fresh;
    be = cpuBackend(canvas);
    root.dataset['backend'] = 'cpu';
  } else {
    root.dataset['backend'] = 'gl';
  }
  let backend: Backend = be;
  // Set while the WebGL context is lost: stepping, drawing and pokes are no-ops
  // and the poster shows instead of a dead canvas.
  let lost = false;
  const cv = canvas;

  // Show the live canvas and controls; the poster stays underneath until the
  // tank has warmed up, then hides.
  cv.hidden = false;
  if (setBtn) setBtn.hidden = false;
  if (toggle) toggle.hidden = false;

  let warm = 0;
  const warmSteps = Math.ceil(WARM_TIME / backend.dt);
  const warmChunk = backend.kind === 'gl' ? 16 : warmSteps;
  const warmed = (): boolean => warm >= warmSteps;
  const finishWarm = (): void => {
    root.dataset['live'] = 'true';
    poster?.setAttribute('aria-hidden', 'true');
  };

  // ── stepping ──────────────────────────────────────────────────────
  let last = 0;
  let acc = 0;
  const hooks = {
    step: (): void => {
      const now = performance.now();
      const dtReal = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60;
      last = now;
      if (lost || !warmed()) return;
      acc += dtReal * SIM_SPEED;
      let n = Math.floor(acc / backend.dt);
      acc -= n * backend.dt;
      if (n > MAX_STEPS_PER_FRAME) { n = MAX_STEPS_PER_FRAME; acc = 0; }
      if (n > 0) backend.step(n);
    },
    draw: (): void => {
      if (!lost && warmed()) backend.draw();
    },
  };

  // Warm up in chunks once the tank is first on screen (also under reduced
  // motion, so the still frame shows a sea that is already running).
  const warmLoop = (): void => {
    if (lost) return;
    const n = Math.min(warmChunk, warmSteps - warm);
    backend.step(n);
    warm += n;
    if (warmed()) {
      backend.draw();
      finishWarm();
      ctl.wake();
    } else {
      requestAnimationFrame(warmLoop);
    }
  };
  let warmStarted = false;
  new IntersectionObserver((entries) => {
    if (!warmStarted && entries.some((e) => e.isIntersecting)) {
      warmStarted = true;
      requestAnimationFrame(warmLoop);
    }
  }).observe(root);

  const ctl = runSim('wave', root, hooks);
  // Reset the real-time clock whenever the loop restarts, so a pause doesn't
  // turn into a burst of catch-up steps.
  toggle?.addEventListener('click', () => { last = 0; });
  document.addEventListener('visibilitychange', () => { last = 0; });

  // ── interaction ───────────────────────────────────────────────────
  const toTank = (cx: number, cy: number): [number, number] => {
    const r = cv.getBoundingClientRect();
    return [((cx - r.left) / r.width) * TANK_W, ((cy - r.top) / r.height) * TANK_H];
  };
  const poke = (x: number, y: number): void => {
    if (lost || !warmed()) return;
    backend.poke(x, y);
    if (!ctl.playing) {
      backend.draw();
      ctl.wake();
    }
  };
  let down = false;
  let lastPoke: [number, number] = [-1e9, -1e9];
  cv.addEventListener('pointerdown', (e) => {
    down = true;
    cv.setPointerCapture?.(e.pointerId);
    const p = toTank(e.clientX, e.clientY);
    poke(p[0], p[1]);
    lastPoke = p;
  });
  cv.addEventListener('pointermove', (e) => {
    if (!down) return;
    const p = toTank(e.clientX, e.clientY);
    if (Math.hypot(p[0] - lastPoke[0], p[1] - lastPoke[1]) < 7) return;
    poke(p[0], p[1]);
    lastPoke = p;
  });
  const up = (): void => { down = false; };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);

  // Keyboard: arrows move an aiming ring, Enter/Space pokes there.
  let ax = TANK_W * 0.6;
  let ay = TANK_H * 0.57;
  const placeAim = (): void => {
    if (!aim) return;
    aim.style.left = `${(ax / TANK_W) * 100}%`;
    aim.style.top = `${(ay / TANK_H) * 100}%`;
  };
  placeAim();
  cv.addEventListener('keydown', (e) => {
    const stepX = TANK_W / 24;
    const stepY = TANK_H / 12;
    let handled = true;
    if (e.key === 'ArrowLeft') ax = Math.max(8, ax - stepX);
    else if (e.key === 'ArrowRight') ax = Math.min(TANK_W - 8, ax + stepX);
    else if (e.key === 'ArrowUp') ay = Math.max(8, ay - stepY);
    else if (e.key === 'ArrowDown') ay = Math.min(TANK_H - 8, ay + stepY);
    else if (e.key === 'Enter' || e.key === ' ') {
      poke(ax, ay);
      if (status && !lost) {
        status.textContent = 'Ripple added.';
        window.clearTimeout(statusTimer);
        statusTimer = window.setTimeout(() => { status.textContent = ''; }, 2000);
      }
    }
    else handled = false;
    if (handled) {
      e.preventDefault();
      placeAim();
    }
  });

  let statusTimer = 0;
  setBtn?.addEventListener('click', () => {
    if (lost) return;
    backend.bigSet();
    if (status) {
      status.textContent = 'A bigger set is on its way in.';
      window.clearTimeout(statusTimer);
      statusTimer = window.setTimeout(() => { status.textContent = ''; }, 6000);
    }
  });

  if (backend.kind === 'gl') {
    new ResizeObserver(() => {
      if (lost) return;
      backend.resize();
      if (warmed()) backend.draw();
    }).observe(cv);

    // ── WebGL context loss (GPU reset, mobile tab eviction) ─────────────
    // preventDefault() asks the browser to restore the context; meanwhile the
    // poster comes back. On restore the solver is rebuilt on the same canvas
    // (same listeners) and re-warmed; if that fails, the poster stays.
    cv.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      lost = true;
      delete root.dataset['live'];
      poster?.removeAttribute('aria-hidden');
    });
    cv.addEventListener('webglcontextrestored', () => {
      const rebuilt = glBackend(cv, small);
      if (!rebuilt) {
        cv.hidden = true;
        if (status) status.textContent = 'The live tank stopped; showing a still frame.';
        return;
      }
      backend = rebuilt;
      lost = false;
      warm = 0;
      acc = 0;
      last = 0;
      requestAnimationFrame(warmLoop);
    });
  }
}
