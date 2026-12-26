/**
 * Turns the 2025 archive into the two files the engine reads.
 *
 *   node dist/findings/extract.js <backup.sql> <bucket> <output folder>
 *
 * It takes a while. If it stops, run it again: it keeps what it already has.
 */
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { Archive, readMeasurements, sample } from './archive';
import { Run } from './types';

/** Full reports survive only for these days. */
const FROM = '2025-03-29';
const TO = '2025-04-22';
const PER_DAY = 10;
const AT_ONCE = 24;

async function main([backup, bucket, folder]: string[]) {
  mkdirSync(folder, { recursive: true });
  const all = readMeasurements(readFileSync(backup, 'utf8'));
  writeFileSync(
    join(folder, 'measurements.jsonl'),
    all.map((m) => JSON.stringify(m)).join('\n'),
  );
  const file = join(folder, 'runs.jsonl');
  // A line cut short by a crash is dropped, and its report read again.
  const had = (existsSync(file) ? readFileSync(file, 'utf8') : '')
    .split('\n')
    .filter((line) => line.endsWith('}}'));
  writeFileSync(file, had.map((line) => line + '\n').join(''));
  const done = new Set(had.map((line) => (JSON.parse(line) as Run).slug));
  const queue = sample(all, FROM, TO, PER_DAY).filter((m) => !done.has(m.slug));
  const out = createWriteStream(file, { flags: 'a' });
  const archive = new Archive(bucket);
  const total = queue.length + done.size;
  let kept = done.size;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let m = queue.pop(); m; m = queue.pop()) {
        const run = await archive.run(m);
        if (!run) continue;
        kept++;
        out.write(JSON.stringify(run) + '\n');
      }
    }),
  );
  await new Promise<void>((done) => out.end(() => done()));
  console.log(
    `${all.length} measurements; ${kept} of ${total} sampled reports usable`,
  );
}

void main(process.argv.slice(2));
