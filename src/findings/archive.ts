import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import { Measurement, Run } from './types';

/** Reads the rows of one table out of a mysqldump file. */
export function readTable(sql: string, table: string): string[][] {
  const rows: string[][] = [];
  const statement = new RegExp(
    `INSERT INTO \`${table}\` VALUES\\s*([\\s\\S]*?);\\n`,
    'g',
  );
  for (const [, body] of sql.matchAll(statement)) {
    for (const [, row] of body.matchAll(
      /\(((?:'(?:[^'\\]|\\.)*'|[^()'])*)\)/g,
    )) {
      rows.push(
        [...row.matchAll(/'((?:[^'\\]|\\.)*)'|([^,]+)/g)].map(
          (m) => m[1] ?? m[2].trim(),
        ),
      );
    }
  }
  return rows;
}

/** Joins the tables of the last backup taken before the May 2025 refactor. */
export function readMeasurements(sql: string): Measurement[] {
  const urls = new Map(readTable(sql, 'urls').map((r) => [r[0], r[1]]));
  const pulses = new Map(
    readTable(sql, 'pulses').map((r) => [r[0], urls.get(r[1])]),
  );
  const platforms = new Map(
    readTable(sql, 'platforms').map((r) => [r[0], r[1]]),
  );
  const heartbeats = new Map(
    readTable(sql, 'heartbeats').map((r) => [r[0], r]),
  );
  const out: Measurement[] = [];
  for (const r of readTable(sql, 'cwv')) {
    const beat = heartbeats.get(r[1]);
    const site = beat && pulses.get(beat[1]);
    // An LCP of zero is a test that failed to load the page.
    if (!beat || !site || !Number(r[5])) continue;
    out.push({
      slug: beat[6],
      site,
      platform: platforms.get(beat[2]) ?? beat[2],
      at: beat[4],
      metrics: {
        fcp: +r[3],
        lcp: +r[5],
        si: +r[7],
        tbt: +r[9],
        cls: +r[8],
      },
    });
  }
  return out;
}

const order = (slug: string) => createHash('sha1').update(slug).digest('hex');

/** The same runs every time: at most `perDay` for each site, platform and day. */
export function sample(
  all: Measurement[],
  from: string,
  to: string,
  perDay: number,
): Measurement[] {
  const groups = new Map<string, Measurement[]>();
  for (const m of all) {
    const day = m.at.slice(0, 10);
    if (day < from || day > to) continue;
    const key = `${m.site} ${m.platform} ${day}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups.values()].flatMap((g) =>
    g.sort((a, b) => (order(a.slug) < order(b.slug) ? -1 : 1)).slice(0, perDay),
  );
}

interface Request {
  url: string;
  resourceType?: string;
  networkRequestTime?: number;
  networkEndTime?: number;
  transferSize?: number;
}

/** Same resource, whatever its version, id or query. */
export function resourceKey(url: string): string | null {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/.exec(url);
  if (!m) return null;
  const path = m[2]
    .replace(/[0-9a-f]{8,}/gi, '#')
    .replace(/\d+(\.\d+)+/g, '#')
    .replace(/\d{3,}/g, '#')
    .slice(0, 100);
  return m[1] + path;
}

/**
 * Keeps what the engine needs of a Lighthouse report. Images are left out: they
 * change with every story and with every tracker, so they are never the cause we
 * could act on.
 */
export function toRun(m: Measurement, report: unknown): Run | null {
  const root = report as { lighthouseResult?: unknown };
  const audits = ((root.lighthouseResult ?? root) as { audits?: any }).audits;
  const items: Request[] = audits?.['network-requests']?.details?.items ?? [];
  if (!items.length) return null;
  const run: Run = { ...m, end: 0, requests: 0, bytes: 0, loaded: {} };
  for (const r of items) {
    run.requests++;
    run.bytes += r.transferSize ?? 0;
    run.end = Math.max(run.end, Math.round(r.networkEndTime ?? 0));
    if (r.resourceType === 'Image' || r.resourceType === 'Ping') continue;
    const key = resourceKey(r.url);
    if (!key) continue;
    const at = Math.round(r.networkRequestTime ?? 0);
    run.loaded[key] = Math.min(run.loaded[key] ?? Infinity, at);
  }
  return run;
}

export class Archive {
  constructor(
    private readonly bucket: string,
    private readonly s3 = new S3Client({ maxAttempts: 10 }),
  ) {}

  /** Null when the old collector lost the report: missing, empty or cut short. */
  async run(m: Measurement): Promise<Run | null> {
    const [year, month] = m.at.split('-').map(Number);
    let body: string;
    try {
      const object = await this.s3.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: `scans/${year}/${month}/${m.slug}.json`,
        }),
      );
      if (!object.ContentLength) return null;
      body = await object.Body!.transformToString();
    } catch (e) {
      if ((e as Error).name === 'NoSuchKey') return null;
      throw e;
    }
    try {
      return toRun(m, JSON.parse(body));
    } catch {
      return null;
    }
  }
}
