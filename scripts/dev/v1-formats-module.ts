/**
 * Writes `src/sidecar/platform/storage/v1Formats.ts`, the union of the v1 store formats that startup
 * inspection reads, from the committed format fixtures.
 *
 * Usage: `bun scripts/dev/v1-formats-module.ts` from the repository root, after a change to
 * `tests/fixtures/v1Stores/formats/`. `src/sidecar/platform/storage/__tests__/v1Formats.unit.test.ts` builds the
 * same union from the fixtures and fails when the module differs, so a stale module cannot pass.
 *
 * The fixtures are test data and do not ship with the app; the module is how the sidecar knows
 * them. Each column and each index of the union is present in a contiguous range of formats, so a
 * row holds its first and last format.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildV1Union, renderV1FormatsModule } from '../lib/v1Union';

const ROOT = resolve(import.meta.dir, '..', '..');
const target = join(ROOT, 'src', 'sidecar', 'platform', 'storage', 'v1Formats.ts');
writeFileSync(
  target,
  renderV1FormatsModule(buildV1Union(join(ROOT, 'tests', 'fixtures', 'v1Stores')))
);
const formatted = Bun.spawnSync(['bunx', 'biome', 'format', '--write', target], { cwd: ROOT });
if (formatted.exitCode !== 0)
  console.warn('biome could not format the module; run `bun run format`');
console.log(`wrote ${target}`);
