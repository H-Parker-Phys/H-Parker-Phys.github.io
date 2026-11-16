// Shared animation runner for the canvas toys.
// - Runs only while the toy is on screen (IntersectionObserver) and the tab
//   is visible; otherwise no frames are scheduled at all.
// - prefers-reduced-motion: starts paused; the Play button starts it.
// - Play/Pause button: [data-sim-toggle] inside the toy's root.
// - Exposes a frame counter on root.dataset.frames (every 30 frames) so the
//   off-screen pause can be verified, and per-frame timings in
//   window.__simPerf when the page URL has ?simdebug.

export interface SimHooks {
  /** Advance the simulation one frame. */
  step(): void;
  /** Draw the current state. */
  draw(): void;
  /** Called every frame after draw, with the frame count (for readouts). */
  tick?(frame: number): void;
  /** Return true when nothing will change until the next wake() (saves CPU). */
  idle?(): boolean;
}

export interface SimController {
  /** Restart the loop after an idle stop (e.g. new parameters). */
  wake(): void;
  readonly playing: boolean;
}

declare global {
  interface Window {
    __simPerf?: Record<string, number[]>;
  }
}

export function runSim(name: string, root: HTMLElement, hooks: SimHooks): SimController {
  const toggle = root.querySelector<HTMLButtonElement>('[data-sim-toggle]');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const debug = new URLSearchParams(location.search).has('simdebug');
  const perf: number[] = [];
  if (debug) {
    window.__simPerf = window.__simPerf ?? {};
    window.__simPerf[name] = perf;
  }

  let userPaused = reduced;
  let visible = false;
  let raf = 0;
  let frames = 0;

  const frame = (): void => {
    raf = 0;
    const t0 = debug ? performance.now() : 0;
    hooks.step();
    hooks.draw();
    frames++;
    hooks.tick?.(frames);
    if (debug) perf.push(performance.now() - t0);
    if (frames % 30 === 0) root.dataset['frames'] = String(frames);
    schedule();
  };

  const schedule = (): void => {
    if (raf) return;
    if (!visible || userPaused || document.hidden) return;
    if (hooks.idle?.()) return;
    raf = requestAnimationFrame(frame);
  };

  const stop = (): void => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const syncButton = (): void => {
    if (!toggle) return;
    toggle.textContent = userPaused ? 'Play' : 'Pause';
    toggle.setAttribute('aria-label', `${userPaused ? 'Play' : 'Pause'} the simulation`);
  };

  toggle?.addEventListener('click', () => {
    userPaused = !userPaused;
    syncButton();
    if (userPaused) stop();
    else schedule();
  });

  new IntersectionObserver(
    (entries) => {
      visible = entries.some((e) => e.isIntersecting);
      root.dataset['onscreen'] = String(visible);
      if (visible) schedule();
      else stop();
    },
    { threshold: 0 },
  ).observe(root);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else schedule();
  });

  syncButton();
  hooks.draw();
  hooks.tick?.(0);

  return {
    wake: () => {
      hooks.draw();
      hooks.tick?.(frames);
      schedule();
    },
    get playing() {
      return raf !== 0;
    },
  };
}

/** Read a CSS custom property colour (#rrggbb) as [r, g, b]. */
export function cssColour(el: Element, name: string, fallback: [number, number, number]): [number, number, number] {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (!m || !m[1]) return fallback;
  const h = m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
