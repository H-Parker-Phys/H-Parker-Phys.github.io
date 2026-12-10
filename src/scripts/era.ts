// Era hook. Two jobs:
// 1. Keep the sticky pill's label in step with the section under the 45 % line.
// 2. Drive the --era custom property (0 → 1) on <html> from scroll position
//    across the border section, so era-dependent styles can blend.
// Under prefers-reduced-motion, --era is left alone (sections keep their own
// era style) and only the pill label changes, without animation.
import { ERA_LABELS, type Era } from '../components/eras';

const isEra = (v: string | undefined): v is Era => v === 'now' || v === 'border' || v === 'board';

export function initEra(): void {
  const root = document.documentElement;
  const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-era]'));
  const pill = document.querySelector<HTMLElement>('[data-era-pill]');
  const label = pill?.querySelector<HTMLElement>('[data-era-pill-label]') ?? null;
  const border = document.querySelector<HTMLElement>('[data-era="border"]');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!sections.length) return;
  const syncMode = (): void => {
    root.classList.toggle('era-live', !motion.matches);
  };
  syncMode();

  let current: Era | null = null;
  let raf = 0;

  const update = (): void => {
    raf = 0;
    const vh = window.innerHeight;
    const line = vh * 0.45;

    let era: Era = isEra(sections[0]?.dataset['era']) ? (sections[0]?.dataset['era'] as Era) : 'now';
    for (const el of sections) {
      const e = el.dataset['era'];
      // The border is a content-free transition now: the pill keeps the
      // previous label until the board starts.
      if (isEra(e) && e !== 'border' && el.getBoundingClientRect().top < line) era = e;
    }
    if (era !== current) {
      current = era;
      if (pill) pill.dataset['pillEra'] = era;
      if (label) label.textContent = ERA_LABELS[era];
    }

    if (motion.matches) {
      root.style.removeProperty('--era');
      return;
    }
    let t = era === 'board' ? 1 : 0;
    if (border) {
      const r = border.getBoundingClientRect();
      // 0 when the border's top reaches the middle of the viewport,
      // 1 when its bottom does.
      const span = Math.max(r.height, 1);
      t = Math.min(1, Math.max(0, (vh * 0.5 - r.top) / span));
    }
    root.style.setProperty('--era', t.toFixed(3));
  };

  const schedule = (): void => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  motion.addEventListener('change', () => {
    syncMode();
    schedule();
  });
  update();
}
