export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / values.length;

/** Chance of a standard normal value above z. */
export function upperTail(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly =
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * poly;
  return z >= 0 ? tail : 1 - tail;
}

/**
 * Van Elteren's test: a rank test that compares runs with the suspect only
 * against runs without it from the same group (the same day), then adds up the
 * groups. Positive when runs with the suspect are higher.
 */
export function sameGroupZ(
  values: number[],
  has: ArrayLike<number>,
  groups: string[],
): number {
  const byGroup = new Map<string, number[]>();
  groups.forEach((g, i) => {
    const list = byGroup.get(g);
    if (list) list.push(i);
    else byGroup.set(g, [i]);
  });
  let sum = 0;
  let variance = 0;
  for (const runs of byGroup.values()) {
    const n = runs.length;
    const n1 = runs.reduce((c, i) => c + (has[i] ? 1 : 0), 0);
    if (!n1 || n1 === n) continue;
    const sorted = [...runs].sort((a, b) => values[a] - values[b]);
    let ranks = 0;
    let ties = 0;
    for (let i = 0; i < n; ) {
      let j = i;
      while (j < n && values[sorted[j]] === values[sorted[i]]) j++;
      const size = j - i;
      ties += size ** 3 - size;
      for (let k = i; k < j; k++) if (has[sorted[k]]) ranks += (i + j + 1) / 2;
      i = j;
    }
    const weight = 1 / (n + 1);
    sum += weight * (ranks - (n1 * (n + 1)) / 2);
    variance +=
      weight ** 2 * ((n1 * (n - n1)) / 12) * (n + 1 - ties / (n * (n - 1)));
  }
  return variance > 0 ? sum / Math.sqrt(variance) : 0;
}

/** Holm's correction: the more suspects are tested, the harder each one passes. */
export function holm(ps: number[]): number[] {
  const order = ps.map((_, i) => i).sort((a, b) => ps[a] - ps[b]);
  const out: number[] = Array(ps.length);
  let worst = 0;
  order.forEach((i, rank) => {
    worst = Math.max(worst, Math.min(1, ps[i] * (ps.length - rank)));
    out[i] = worst;
  });
  return out;
}
