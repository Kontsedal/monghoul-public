/**
 * Writes the coverage badge's JSON from the lcov reports of the three suites.
 *
 * ```sh
 * bun run coverage:badge --unit u.info --integration i.info --client c.info --out coverage.json
 * ```
 *
 * `.github/workflows/coverage.yml` runs it each night and puts the file on the `badges` branch.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { appLines, badgeOf, sumLines } from '../lib/coverageBadge';
import { parseLcov, percent, sourceFiles } from '../lib/serverCoverage';

const REPOSITORY = resolve(import.meta.dir, '..', '..');

const { values } = parseArgs({
  options: {
    unit: { type: 'string' },
    integration: { type: 'string' },
    client: { type: 'string' },
    out: { type: 'string' }
  }
});

function required(name: keyof typeof values): string {
  const value = values[name];
  if (!value) throw new Error(`--${name} needs a file`);
  return value;
}

const report = (name: 'unit' | 'integration' | 'client') =>
  parseLcov(readFileSync(required(name), 'utf8'));

const areas = appLines(
  { unit: report('unit'), integration: report('integration'), client: report('client') },
  sourceFiles(REPOSITORY),
  (path) => readFileSync(join(REPOSITORY, path), 'utf8')
);
const total = sumLines(areas.values());
for (const [prefix, { hit, found }] of [...areas, ['all', total] as const]) {
  console.log(`${prefix.padEnd(14)} ${percent(hit, found)}% of ${found} lines`);
}
writeFileSync(required('out'), `${JSON.stringify(badgeOf(total))}\n`);
