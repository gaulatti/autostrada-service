/**
 * Finds what made each page slower.
 *
 *   node dist/findings/run.js <folder with measurements.jsonl and runs.jsonl>
 *
 * With --shuffle, results are swapped between runs of the same page and day, so
 * nothing in them has a cause. Any strong finding it still prints is a false one.
 */
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { findFindings } from './engine';
import { shuffleWithinDays } from './shuffle';
import { Measurement, Run } from './types';

const read = <T>(file: string): T[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

function main(args: string[]) {
  const folder = args.find((a) => !a.startsWith('--')) ?? '.';
  const measurements = read<Measurement>(join(folder, 'measurements.jsonl'));
  // The archive arrives in any order; the answer must not depend on it.
  const runs = read<Run>(join(folder, 'runs.jsonl')).sort((a, b) =>
    a.slug < b.slug ? -1 : 1,
  );
  const seed = args.find((a) => a.startsWith('--shuffle'));
  if (seed) {
    const found = findFindings(
      measurements,
      shuffleWithinDays(runs, Number(seed.split('=')[1] ?? 1)),
    );
    const count = (v: string) => found.filter((f) => f.verdict === v).length;
    console.log(`strong ${count('strong')}, likely ${count('likely')}`);
    return;
  }
  const findings = findFindings(measurements, runs);
  writeFileSync(
    join(folder, 'findings.json'),
    JSON.stringify(findings, null, 2),
  );
  for (const f of findings) {
    const e = f.effects[0];
    console.log(
      [
        f.verdict.padEnd(11),
        f.site.replace('https://', ''),
        f.platform,
        e
          ? `${e.metric} ${e.without} -> ${e.with}, same day +${e.sameDay} (${e.daysAgreeing}/${e.days.length} days, p ${e.p.toExponential(1)})`
          : '',
        f.suspect
          ? `| ${f.suspect.trigger} +${f.suspect.members.length - 1} [${f.suspect.runsWith}/${f.suspect.runsWithout}]`
          : '',
        f.change
          ? `| ${f.change.metric} ${f.change.day}: ${f.change.before} -> ${f.change.after}, explained ${f.change.explained?.toFixed(2) ?? '-'}`
          : '',
        f.reasons.join('; '),
      ].join(' '),
    );
  }
}

main(process.argv.slice(2));
