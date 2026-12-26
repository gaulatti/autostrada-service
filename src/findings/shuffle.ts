import { Run } from './types';

/** Small repeatable random generator (mulberry32). */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Swaps results between runs of the same page and day, which removes any cause. */
export function shuffleWithinDays(runs: Run[], seed: number): Run[] {
  const next = random(seed);
  const groups = new Map<string, number[]>();
  runs.forEach((r, i) => {
    const key = `${r.site} ${r.platform} ${r.at.slice(0, 10)}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const out = [...runs];
  for (const rows of groups.values()) {
    const from = [...rows];
    for (let i = from.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [from[i], from[j]] = [from[j], from[i]];
    }
    rows.forEach((row, i) => {
      out[row] = { ...runs[row], metrics: runs[from[i]].metrics };
    });
  }
  return out;
}
