// The three eras. The pill names the method, never a year (spec: Concept).
export type Era = 'now' | 'border' | 'board';

export const ERA_LABELS: Record<Era, string> = {
  now: 'Built with agents',
  border: 'The border · ChatGPT v1',
  board: 'By hand · no AI allowed',
};
