import { findChanges, findFindings } from 'src/findings/engine';
import { random, shuffleWithinDays } from 'src/findings/shuffle';
import { Measurement, Run } from 'src/findings/types';

const day = (d: number) => `2025-04-${String(d + 1).padStart(2, '0')}`;

interface Page {
  seed?: number;
  days?: number;
  perDay?: number;
  /** Chance of the suspect loading on a given day. */
  share?: (day: number) => number;
  /** What the suspect adds to the Speed Index. */
  adds?: number;
  /** What a day adds on its own: a heavier front page, for instance. */
  dayAdds?: (day: number) => number;
  startsAt?: number;
}

function page({
  seed = 1,
  days = 14,
  perDay = 20,
  share = () => 0.5,
  adds = 0,
  dayAdds = () => 0,
  startsAt = 2000,
}: Page = {}): Run[] {
  const next = random(seed);
  return Array.from({ length: days * perDay }, (_, i) => {
    const d = Math.floor(i / perDay);
    const suspect = next() < share(d);
    const noise = () => (next() + next() - 1) * 1500;
    const loaded: Record<string, number> = { 'site.test/app.js': 100 };
    if (suspect) {
      loaded['ads.test/start.js'] = startsAt;
      loaded['ads.test/video.js'] = startsAt + 50;
    }
    for (let k = 0; k < 20; k++)
      if (next() < 0.5) loaded[`other.test/${k}.js`] = 500;
    return {
      slug: `run-${seed}-${i}`,
      site: 'https://site.test',
      platform: 'mobile',
      at: `${day(d)} 10:00:00`,
      metrics: {
        fcp: 2000 + noise() / 5,
        lcp: 6000 + noise(),
        si: 10000 + noise() + dayAdds(d) + (suspect ? adds : 0),
        tbt: 300 + noise() / 20,
        cls: 0.01,
      },
      end: 20000,
      requests: 100,
      bytes: 1e6,
      loaded,
    };
  });
}

const strong = (runs: Run[], m: Measurement[] = runs) =>
  findFindings(m, runs).filter((f) => f.verdict === 'strong');

describe('findFindings', () => {
  it('names the planted cause, what it costs and what loads with it', () => {
    const [finding, ...rest] = strong(page({ adds: 6000 }));
    expect(rest).toEqual([]);
    expect(finding.suspect!.trigger).toBe('ads.test/start.js');
    expect(finding.suspect!.members).toEqual([
      'ads.test/start.js',
      'ads.test/video.js',
    ]);
    expect(finding.effects[0].metric).toBe('si');
    expect(Math.abs(finding.effects[0].sameDay - 6000)).toBeLessThan(800);
    expect(finding.reasons).toEqual([]);
  });

  it('ties a change to the cause that became more common', () => {
    const [finding] = strong(
      page({ adds: 8000, share: (d) => (d < 7 ? 0.25 : 0.9) }),
    );
    expect(finding.change).toMatchObject({ metric: 'si', day: day(7) });
    expect(finding.change!.shareAfter).toBeGreaterThan(0.8);
    expect(finding.change!.explained).toBeGreaterThan(0.7);
  });

  it('does not blame something that merely came on slow days', () => {
    const slow = (d: number) => d >= 7;
    const found = findFindings(
      ...(([r]) => [r, r] as const)([
        page({
          share: (d) => (slow(d) ? 0.9 : 0.1),
          dayAdds: (d) => (slow(d) ? 8000 : 0),
        }),
      ]),
    );
    expect(found.filter((f) => /strong|likely/.test(f.verdict))).toEqual([]);
    const tempting = found.find((f) => f.change?.metric === 'si')!;
    expect(tempting.verdict).toBe('not-proven');
    expect(tempting.suspect!.trigger).toBe('ads.test/start.js');
    expect(tempting.reasons).toContain('same-day difference too small');
  });

  it('does not blame something that starts when the page is nearly done', () => {
    const found = findFindings([], page({ adds: 6000, startsAt: 18000 }));
    expect(found.filter((f) => /strong|likely/.test(f.verdict))).toEqual([]);
  });

  it('does not blame something that starts after the screen is full', () => {
    // Long before the test ends at 20 s, but after the 6 s that LCP can reach.
    const runs = page({ startsAt: 9000 }).map((r) => ({
      ...r,
      metrics: {
        ...r.metrics,
        lcp: r.metrics.lcp + ('ads.test/start.js' in r.loaded ? 2000 : 0),
      },
    }));
    expect(
      findFindings([], runs).filter((f) => /strong|likely/.test(f.verdict)),
    ).toEqual([]);
  });

  it('stays silent when results are swapped within each day', () => {
    const loud = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((seed) =>
      strong(shuffleWithinDays(page({ seed, adds: 6000 }), seed)),
    );
    expect(loud).toEqual([]);
  });

  it('says so when a change has no report to explain it', () => {
    const measured = page({ dayAdds: (d) => (d < 7 ? 0 : 8000) });
    const [finding] = findFindings(measured, []);
    expect(finding).toMatchObject({
      verdict: 'unexplained',
      reasons: ['too few full reports'],
      suspect: null,
    });
  });

  it('blames the tool when unrelated sites move on the same day', () => {
    const measured = [1, 2, 3, 4].flatMap((seed) =>
      page({ seed, dayAdds: (d) => (d < 7 ? 0 : 8000) }).map((r) => ({
        ...r,
        site: `https://site-${seed}.test`,
      })),
    );
    const verdicts = (m: Measurement[]) => [
      ...new Set(findFindings(m, []).map((f) => f.verdict)),
    ];
    expect(verdicts(measured)).toEqual(['tool-changed']);
    expect(
      verdicts(measured.filter((m) => m.site !== 'https://site-4.test')),
    ).toEqual(['unexplained']);
  });

  it('gives the same answer every time', () => {
    const runs = page({ adds: 6000 });
    expect(findFindings(runs, runs)).toEqual(findFindings(runs, runs));
  });
});

describe('findChanges', () => {
  it('ignores a single bad day', () => {
    expect(
      findChanges(page({ dayAdds: (d) => (d === 6 ? 20000 : 0) })),
    ).toEqual([]);
  });
});
