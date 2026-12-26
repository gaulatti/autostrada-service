import { createHash } from 'crypto';
import { holm, mean, median, sameGroupZ, upperTail } from './stats';
import {
  Change,
  Effect,
  Finding,
  Measurement,
  Metric,
  METRICS,
  Run,
  Suspect,
} from './types';

export const RULES = {
  /** A change holds this many days on each side. */
  changeDays: 4,
  changeRunsPerDay: 8,
  changeSize: 0.18,
  /** A suspect is present in this share of the runs, and absent in as many. */
  minShare: 0.08,
  /** Things that load together in all but this share of the runs are one suspect. */
  togetherness: 0.03,
  /** How far out a suspect must be to go to trial. */
  pickZ: 3,
  suspectsPerMetric: 3,
  /** An effect smaller than this is not worth a tune-up. */
  minEffect: { fcp: 300, lcp: 500, si: 500, tbt: 100, cls: 0.05 } as Record<
    Metric,
    number
  >,
  minRelativeEffect: 0.1,
  strong: { p: 0.01, days: 5, agreeing: 0.8 },
  likely: { p: 0.05, days: 3, agreeing: 0.7 },
  /** A cause starts before this share of the time a run without it lasts. */
  startsBefore: 0.7,
  /** A suspect explains a change when it accounts for this much of it. */
  explains: 0.3,
  /** This many sites moving together, a day apart at most, point at the tool. */
  sitesTogether: 4,
  /** A tempting suspect moved at least this much when the change happened. */
  temptingShare: 0.4,
} as const;

/** Metrics that are a moment in the load, not an amount. */
const TIMES = new Set<Metric>(['fcp', 'lcp', 'si']);

const dayOf = (m: Measurement) => m.at.slice(0, 10);

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(key(item));
    if (list) list.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

/** Days when a metric moved to a new level and stayed there. */
export function findChanges(measurements: Measurement[]): Change[] {
  const w = RULES.changeDays;
  const out: Change[] = [];
  for (const runs of groupBy(
    measurements,
    (m) => `${m.site} ${m.platform}`,
  ).values()) {
    const days = [...groupBy(runs, dayOf)]
      .filter(([, r]) => r.length >= RULES.changeRunsPerDay)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    for (const metric of METRICS) {
      const levels = days.map(([, r]) =>
        median(r.map((x) => x.metrics[metric])),
      );
      const found: (Change & { gap: number; at: number })[] = [];
      for (let i = w; i + w <= days.length; i++) {
        const a = levels.slice(i - w, i);
        const b = levels.slice(i, i + w);
        // Between the closest days of the two levels; negative if they overlap.
        const gap = Math.max(
          Math.min(...b) - Math.max(...a),
          Math.min(...a) - Math.max(...b),
        );
        const before = median(a);
        const after = median(b);
        const size = Math.abs(after - before);
        if (gap <= 0 || size < RULES.minEffect[metric]) continue;
        if (size < RULES.changeSize * before) continue;
        const { site, platform } = runs[0];
        found.push({
          site,
          platform,
          metric,
          day: days[i][0],
          before,
          after,
          gap,
          at: i,
        });
      }
      // Neighbouring days see the same step: keep where it is clearest.
      found.sort((x, y) => y.gap - x.gap);
      const kept: typeof found = [];
      for (const c of found)
        if (kept.every((k) => Math.abs(k.at - c.at) >= w)) kept.push(c);
      out.push(
        ...kept.map(({ day, before, after }) => ({
          site: runs[0].site,
          platform: runs[0].platform,
          metric,
          day,
          before,
          after,
        })),
      );
    }
  }
  return out;
}

/**
 * Changes that hit unrelated sites at once: the way of measuring moved, not the
 * sites. Returns how many sites moved with each of those changes.
 */
export function findToolChanges(changes: Change[]): Map<Change, number> {
  const out = new Map<Change, number>();
  const slower = (c: Change) => c.after > c.before;
  for (const c of changes) {
    const sites = new Set(
      changes
        .filter(
          (o) =>
            o.metric === c.metric &&
            slower(o) === slower(c) &&
            Math.abs(Date.parse(o.day) - Date.parse(c.day)) <= 864e5,
        )
        .map((o) => o.site),
    );
    if (sites.size >= RULES.sitesTogether) out.set(c, sites.size);
  }
  return out;
}

interface Group extends Suspect {
  has: Uint8Array;
}

const differing = (a: Uint8Array, b: Uint8Array) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
};

/** Everything the runs load, with what always loads together joined up. */
function findSuspects(runs: Run[]): Group[] {
  const seen = new Map<string, { has: Uint8Array; count: number }>();
  runs.forEach((run, i) => {
    for (const key of Object.keys(run.loaded)) {
      let s = seen.get(key);
      if (!s)
        seen.set(key, (s = { has: new Uint8Array(runs.length), count: 0 }));
      s.has[i] = 1;
      s.count++;
    }
  });
  const least = Math.max(6, RULES.minShare * runs.length);
  const things = [...seen]
    .filter(([, s]) => s.count >= least && s.count <= runs.length - least)
    .map(([key, s]) => ({
      key,
      ...s,
      startsAt: median(
        runs.filter((r) => key in r.loaded).map((r) => r.loaded[key]),
      ),
    }))
    .sort((a, b) => a.startsAt - b.startsAt || (a.key < b.key ? -1 : 1));
  const groups: Group[] = [];
  for (const t of things) {
    const home = groups.find(
      (g) =>
        Math.abs(g.runsWith - t.count) <= RULES.togetherness * runs.length &&
        differing(g.has, t.has) <= RULES.togetherness * runs.length,
    );
    if (home) home.members.push(t.key);
    else
      groups.push({
        trigger: t.key,
        members: [t.key],
        startsAt: t.startsAt,
        runsWith: t.count,
        runsWithout: runs.length - t.count,
        has: t.has,
      });
  }
  return groups;
}

function measureEffect(
  runs: Run[],
  has: Uint8Array,
  metric: Metric,
  p: number,
): Effect {
  const pick = (rows: number[], side: number) =>
    rows.filter((i) => has[i] === side).map((i) => runs[i].metrics[metric]);
  const all = runs.map((_, i) => i);
  const days = [...groupBy(all.map(String), (i) => dayOf(runs[+i]))]
    .map(([day, rows]) => {
      const a = pick(rows.map(Number), 1);
      const b = pick(rows.map(Number), 0);
      return { day, a, b };
    })
    .filter((d) => d.a.length > 1 && d.b.length > 1)
    .map(({ day, a, b }) => ({
      day,
      with: median(a),
      without: median(b),
      runsWith: a.length,
      runsWithout: b.length,
    }))
    .sort((x, y) => (x.day < y.day ? -1 : 1));
  return {
    metric,
    with: median(pick(all, 1)),
    without: median(pick(all, 0)),
    sameDay: days.length ? median(days.map((d) => d.with - d.without)) : 0,
    days,
    daysAgreeing: days.filter((d) => d.with > d.without).length,
    p,
  };
}

function judge(effect: Effect, suspect: Suspect, endWithout: number) {
  const reasons: string[] = [];
  const size = effect.sameDay;
  if (
    size < RULES.minEffect[effect.metric] ||
    size < RULES.minRelativeEffect * effect.without
  )
    reasons.push('same-day difference too small');
  // The end of the test is a loose limit. For times, the effect itself is a
  // tighter one: what starts after the screen is full didn't delay it.
  const tooLate =
    suspect.startsAt > RULES.startsBefore * endWithout ||
    (TIMES.has(effect.metric) && suspect.startsAt > effect.with);
  if (tooLate) reasons.push('starts too late to be the cause');
  const fits = (r: { p: number; days: number; agreeing: number }) =>
    effect.p < r.p &&
    effect.days.length >= r.days &&
    effect.daysAgreeing >= r.agreeing * effect.days.length;
  if (!reasons.length && fits(RULES.strong))
    return { verdict: 'strong' as const, reasons };
  if (effect.days.length < RULES.strong.days)
    reasons.push('too few days with both kinds of test');
  if (effect.daysAgreeing < RULES.strong.agreeing * effect.days.length)
    reasons.push('days disagree');
  if (effect.p >= RULES.strong.p) reasons.push('could be chance');
  const blocked = reasons.some((r) => /too small|too late/.test(r));
  return {
    verdict:
      !blocked && fits(RULES.likely)
        ? ('likely' as const)
        : ('not-proven' as const),
    reasons,
  };
}

/** Half of the runs pick the suspects; the other half puts them on trial. */
const picksSuspects = (run: Run) =>
  createHash('sha1').update(run.slug).digest()[0] % 2 === 0;

interface Trial {
  group: Group;
  metric: Metric;
  p: number;
}

function runTrials(runs: Run[], groups: Group[]): Trial[] {
  const halves = [true, false].map((side) =>
    runs.flatMap((r, i) => (picksSuspects(r) === side ? [i] : [])),
  );
  const z = (rows: number[], metric: Metric, g: Group, held: Group[]) =>
    sameGroupZ(
      rows.map((i) => runs[i].metrics[metric]),
      rows.map((i) => g.has[i]),
      rows.map((i) => dayOf(runs[i]) + held.map((h) => h.has[i]).join('')),
    );
  const trials: Trial[] = [];
  for (const metric of METRICS) {
    // Each pick is held fixed while looking for the next one, so a bystander
    // that merely keeps the culprit company doesn't get blamed too.
    const held: Group[] = [];
    while (held.length < RULES.suspectsPerMetric) {
      let best: Group | null = null;
      let bestZ: number = RULES.pickZ;
      for (const g of groups) {
        if (held.includes(g)) continue;
        const value = z(halves[0], metric, g, held);
        if (value > bestZ) [best, bestZ] = [g, value];
      }
      if (!best) break;
      trials.push({
        group: best,
        metric,
        p: upperTail(z(halves[1], metric, best, held)),
      });
      held.push(best);
    }
  }
  return trials;
}

const nextDay = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);

/** How the presence of a suspect moved when the metric did. */
function shift(runs: Run[], has: Uint8Array, change: Change) {
  const w = RULES.changeDays;
  const side = (from: string, to: string) =>
    runs.flatMap((r, i) => (dayOf(r) >= from && dayOf(r) < to ? [i] : []));
  const a = side(nextDay(change.day, -w), change.day);
  const b = side(change.day, nextDay(change.day, w));
  if (a.length < 6 || b.length < 6) return null;
  const level = (rows: number[]) =>
    mean(rows.map((i) => runs[i].metrics[change.metric]));
  return {
    shareBefore: mean(a.map((i) => has[i])),
    shareAfter: mean(b.map((i) => has[i])),
    moved: level(b) - level(a),
  };
}

const idOf = (...parts: string[]) =>
  createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10);

const publicSuspect = (group: Group): Suspect => ({
  trigger: group.trigger,
  members: group.members,
  startsAt: group.startsAt,
  runsWith: group.runsWith,
  runsWithout: group.runsWithout,
});

export function findFindings(
  measurements: Measurement[],
  runs: Run[],
): Finding[] {
  const allChanges = findChanges(measurements);
  const toolChanges = findToolChanges(allChanges);
  const changes = allChanges.filter((c) => !toolChanges.has(c));
  const pages = [
    ...groupBy(runs, (r) => `${r.site} ${r.platform}`).entries(),
  ].map(([key, pageRuns]) => {
    const groups = findSuspects(pageRuns);
    return { key, runs: pageRuns, groups, trials: runTrials(pageRuns, groups) };
  });
  // Every trial of every page counts against the others.
  const everyTrial = pages.flatMap((p) => p.trials);
  const corrected = holm(everyTrial.map((t) => t.p));
  everyTrial.forEach((t, i) => (t.p = corrected[i]));

  const out: Finding[] = [];
  const explained = new Set<Change>();
  const tooFew = new Set<Change>();
  for (const page of pages) {
    const { site, platform } = page.runs[0];
    const endWithout = (g: Group) =>
      median(page.runs.filter((_, i) => !g.has[i]).map((r) => r.end));
    const mine = changes.filter(
      (c) => c.site === site && c.platform === platform,
    );
    const proven: { group: Group; finding: Finding }[] = [];

    for (const group of new Set(page.trials.map((t) => t.group))) {
      const judged = page.trials
        .filter((t) => t.group === group)
        .map((t) => {
          const effect = measureEffect(page.runs, group.has, t.metric, t.p);
          return { effect, ...judge(effect, group, endWithout(group)) };
        })
        .filter((j) => j.verdict !== 'not-proven')
        .sort(
          (a, b) =>
            Number(b.verdict === 'strong') - Number(a.verdict === 'strong') ||
            b.effect.sameDay / (b.effect.without || 1) -
              a.effect.sameDay / (a.effect.without || 1),
        );
      if (!judged.length) continue;
      proven.push({
        group,
        finding: {
          id: idOf(site, platform, group.trigger),
          site,
          platform,
          verdict: judged[0].verdict,
          reasons: judged[0].reasons,
          suspect: publicSuspect(group),
          effects: judged.map((j) => j.effect),
          change: null,
        },
      });
    }

    for (const change of mine) {
      for (const { group, finding } of proven) {
        const effect = finding.effects.find((e) => e.metric === change.metric);
        const moved = effect && shift(page.runs, group.has, change);
        if (!effect || !moved) continue;
        const part =
          ((moved.shareAfter - moved.shareBefore) * effect.sameDay) /
          moved.moved;
        if (part < RULES.explains) continue;
        explained.add(change);
        if (part > (finding.change?.explained ?? 0))
          finding.change = {
            ...change,
            shareBefore: moved.shareBefore,
            shareAfter: moved.shareAfter,
            explained: Math.min(1, part),
          };
      }
      if (explained.has(change)) continue;
      const none = new Uint8Array(page.runs.length);
      if (!shift(page.runs, none, change)) {
        tooFew.add(change);
        continue;
      }

      // Name whoever moved with the change, and say why that is not enough.
      const slower = change.after > change.before;
      const tempting = page.groups
        .map((group) => ({ group, moved: shift(page.runs, group.has, change) }))
        .filter((t) => t.moved)
        .map((t) => ({
          ...t,
          by: (t.moved!.shareAfter - t.moved!.shareBefore) * (slower ? 1 : -1),
        }))
        .filter((t) => t.by >= RULES.temptingShare)
        .sort((a, b) => b.by - a.by)[0];
      if (!tempting) continue;
      const { group, moved } = tempting;
      const p = upperTail(
        sameGroupZ(
          page.runs.map((r) => r.metrics[change.metric]),
          group.has,
          page.runs.map(dayOf),
        ),
      );
      const effect = measureEffect(page.runs, group.has, change.metric, p);
      const { reasons } = judge(effect, group, endWithout(group));
      explained.add(change);
      out.push({
        id: idOf(site, platform, change.metric, change.day),
        site,
        platform,
        verdict: 'not-proven',
        // Picked because it moved with the change, so passing here proves little.
        reasons: reasons.length ? reasons : ['picked after the fact'],
        suspect: publicSuspect(group),
        effects: [effect],
        change: {
          ...change,
          shareBefore: moved!.shareBefore,
          shareAfter: moved!.shareAfter,
          explained: null,
        },
      });
    }
    out.push(...proven.map((p) => p.finding));
  }

  const analysed = new Set(pages.map((p) => p.key));
  for (const change of allChanges) {
    if (explained.has(change)) continue;
    const together = toolChanges.get(change);
    const blind =
      tooFew.has(change) || !analysed.has(`${change.site} ${change.platform}`);
    out.push({
      id: idOf(change.site, change.platform, change.metric, change.day),
      site: change.site,
      platform: change.platform,
      verdict: together ? 'tool-changed' : 'unexplained',
      reasons: [
        together
          ? `${together} unrelated sites moved together`
          : blind
            ? 'too few full reports'
            : 'nothing it loads moved with it',
      ],
      suspect: null,
      effects: [],
      change: {
        ...change,
        shareBefore: null,
        shareAfter: null,
        explained: null,
      },
    });
  }
  const rank = [
    'strong',
    'likely',
    'not-proven',
    'unexplained',
    'tool-changed',
  ];
  const size = (f: Finding) =>
    f.effects.length ? f.effects[0].sameDay / (f.effects[0].without || 1) : 0;
  return out.sort(
    (a, b) =>
      rank.indexOf(a.verdict) - rank.indexOf(b.verdict) ||
      size(b) - size(a) ||
      (a.id < b.id ? -1 : 1),
  );
}
