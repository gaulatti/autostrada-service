export const METRICS = ['fcp', 'lcp', 'si', 'tbt', 'cls'] as const;
export type Metric = (typeof METRICS)[number];

/** One test of one page: what it measured. */
export interface Measurement {
  slug: string;
  site: string;
  platform: string;
  /** `YYYY-MM-DD HH:MM:SS`, UTC. */
  at: string;
  metrics: Record<Metric, number>;
}

/** A test whose full report survived, so we also know what the page loaded. */
export interface Run extends Measurement {
  /** When the last request of the test ended, in ms. */
  end: number;
  requests: number;
  bytes: number;
  /** What it loaded, and when each thing was first requested, in ms. */
  loaded: Record<string, number>;
}

export interface Change {
  site: string;
  platform: string;
  metric: Metric;
  /** First day of the new normal. */
  day: string;
  before: number;
  after: number;
}

export type Verdict =
  | 'strong'
  | 'likely'
  | 'not-proven'
  /** The page moved and nothing we can see explains it. */
  | 'unexplained'
  /** Unrelated sites moved together, so the measuring tool did. */
  | 'tool-changed';

export interface SameDay {
  day: string;
  with: number;
  without: number;
  runsWith: number;
  runsWithout: number;
}

/** What a suspect does to one metric. */
export interface Effect {
  metric: Metric;
  with: number;
  without: number;
  /** Median of the same-day differences. */
  sameDay: number;
  days: SameDay[];
  daysAgreeing: number;
  /** Chance of a difference this large on runs the suspect was not picked from. */
  p: number;
}

export interface Suspect {
  /** The first thing of the group to be requested. */
  trigger: string;
  /** Everything that always loads together with it, in order of request. */
  members: string[];
  startsAt: number;
  runsWith: number;
  runsWithout: number;
}

export interface Finding {
  id: string;
  site: string;
  platform: string;
  verdict: Verdict;
  /** Why the verdict is not better. Empty when it is strong. */
  reasons: string[];
  suspect: Suspect | null;
  /** The main effect first. */
  effects: Effect[];
  /** The change this explains, or fails to explain. */
  change:
    | (Change & {
        shareBefore: number | null;
        shareAfter: number | null;
        /** Part of the change the suspect accounts for, 0 to 1. */
        explained: number | null;
      })
    | null;
}
