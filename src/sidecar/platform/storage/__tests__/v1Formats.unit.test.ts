import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { V1_COLUMNS, V1_FORMAT_TAGS, V1_INDEXES } from '@sidecar/platform/storage/v1Formats';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { buildV1Union } from '../../../../../scripts/lib/v1Union';

/**
 * The shipped union of the v1 store formats against the committed format fixtures. The fixtures do
 * not ship with the app, so startup inspection reads the generated module; this case keeps the two
 * equal. Regenerate with `bun scripts/dev/v1-formats-module.ts`.
 */
describe('the v1 formats module', () => {
  const union = buildV1Union(join(REPO_ROOT, 'tests/fixtures/v1Stores'));

  it('equals the union of the 18 format fixtures', () => {
    expect([...V1_FORMAT_TAGS]).toEqual(union.tags);
    expect(V1_COLUMNS.map((c) => [...c])).toEqual(union.columns);
    expect(V1_INDEXES.map((i) => [...i])).toEqual(union.indexes);
  });

  it('holds the 24 tables and 267 columns', () => {
    expect(V1_FORMAT_TAGS).toHaveLength(18);
    expect(new Set(V1_COLUMNS.map((c) => c[0])).size).toBe(24);
    expect(V1_COLUMNS).toHaveLength(267);
  });
});
