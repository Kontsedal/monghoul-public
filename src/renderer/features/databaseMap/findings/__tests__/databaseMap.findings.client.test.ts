import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createMapFindings } from '@renderer/features/databaseMap/findings/databaseMap.findings';
import type { DatabaseMap, DatabaseMapFinding } from '@shared/databaseMap/databaseMap';
import { describe, expect, it, vi } from 'vitest';

/**
 * The map tab's Findings: the Kind filter and "Show hidden" split one list, and an earlier scan
 * picked as the baseline replaces the "Newly seen" group with its comparison.
 */

const finding = (
  id: string,
  kind: DatabaseMapFinding['kind'],
  hidden = false
): DatabaseMapFinding =>
  ({ id, kind, collection: 'orders', path: 'x', hidden }) as unknown as DatabaseMapFinding;

const SHOWN = finding('no-index:a', 'no-index');
const HIDDEN = finding('mixed:b', 'mixed-types', true);
const NEW_BEFORE = finding('new-field:c', 'new-field');
const NEW_AFTER = finding('new-field:d', 'new-field');

function setup() {
  const map = signal<DatabaseMap | undefined>({
    findings: [SHOWN, HIDDEN, NEW_BEFORE],
    history: { snapshots: [] }
  } as unknown as DatabaseMap);
  const compare = vi.fn(async () => ({
    history: { snapshots: [], baseline: { scanId: 's0', takenAt: 'x' } },
    findings: [NEW_AFTER]
  }));
  const deps = {
    trpc: { databaseMap: { compare: { query: compare }, setFindingHidden: { mutate: vi.fn() } } },
    toast: { error: vi.fn() }
  };
  const def = defineController((ctx) =>
    createMapFindings(ctx, {
      map,
      connectionId: signal('c'),
      dbName: signal('shop'),
      connectionName: signal('prod'),
      target: () => ({ connectionId: 'c', dbName: 'shop' })
    })
  );
  const c = createTestController(def, { deps: deps as never, props: undefined as never });
  return { c, f: c.api, compare };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('createMapFindings', () => {
  it('splits the list by "Show hidden" and the Kind filter, and counts the shown ones', () => {
    const { c, f } = setup();
    expect(f.findings.value.map((x) => x.id)).toEqual(['no-index:a', 'new-field:c']);
    expect(f.findingCount.value).toBe(2);
    expect(f.hiddenFindingCount.value).toBe(1);
    f.setFindingKind('no-index');
    expect(f.findings.value.map((x) => x.id)).toEqual(['no-index:a']);
    f.setFindingKind('all');
    f.setShowHidden(true);
    expect(f.findings.value.map((x) => x.id)).toEqual(['mixed:b']);
    c.dispose();
  });

  it('takes the baseline comparison in place of the newly seen group', async () => {
    const { c, f, compare } = setup();
    f.setBaseline('s0');
    await flush();
    expect(compare).toHaveBeenCalled();
    expect(f.findings.value.map((x) => x.id)).toEqual(['no-index:a', 'new-field:d']);
    expect(f.history.value).toMatchObject({ baseline: { scanId: 's0' } });
    c.dispose();
  });
});
