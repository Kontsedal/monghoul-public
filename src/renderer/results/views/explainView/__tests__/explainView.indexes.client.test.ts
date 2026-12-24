/**
 * An index of the collection hides an offer only when it serves the same purpose: the same fields
 * as a prefix, ordinary keys, the directions or their exact reverse, the same whole collation, and
 * not hidden.
 */
import {
  type ExistingIndex,
  isCoveredByAnyIndex,
  labelViewOffers,
  withoutCoveredIndexes
} from '@renderer/results/views/explainView/explainView.indexes';
import type { PlanFinding, PlanIndexProposal } from '@shared/providers/plan/planFindings';
import { describe, expect, it } from 'vitest';

/** An index's collation as the server fills it in (8.0.15). */
const full = (locale: string, strength: number, more: Record<string, unknown> = {}) => ({
  locale,
  caseLevel: false,
  caseFirst: 'off',
  strength,
  numericOrdering: false,
  alternate: 'non-ignorable',
  maxVariable: 'punct',
  normalization: false,
  backwards: false,
  version: '57.1',
  ...more
});

/** The offer's effective collation: the server's expanded one, or simple when undefined. */
const covered = (
  index: ExistingIndex,
  keys: Record<string, number>,
  effective: PlanIndexProposal['effectiveCollation'] = { known: true }
) => isCoveredByAnyIndex([index], { collection: 'c', keys, effectiveCollation: effective });

describe('an index that covers an offer', () => {
  it('covers a prefix of its fields in the same order, or in the exact reverse', () => {
    expect(covered({ key: { a: 1, b: 1, c: 1 } }, { a: 1, b: 1 })).toBe(true);
    expect(covered({ key: { a: -1, b: -1 } }, { a: 1, b: 1 })).toBe(true);
    expect(covered({ key: { b: 1, a: 1 } }, { a: 1, b: 1 })).toBe(false);
  });

  it('does not cover a mixed sort it cannot give', () => {
    expect(covered({ key: { a: 1, b: 1 } }, { a: 1, b: -1 })).toBe(false);
    expect(covered({ key: { a: 1, b: -1 } }, { a: -1, b: 1 })).toBe(true);
  });

  it('is an ordinary key: a hashed, text or geo key serves no range and no sort', () => {
    expect(covered({ key: { a: 'hashed' } }, { a: 1 })).toBe(false);
    expect(covered({ key: { a: '2dsphere' } }, { a: 1 })).toBe(false);
  });

  it('serves every document, and is not hidden', () => {
    expect(covered({ key: { a: 1 }, sparse: true }, { a: 1 })).toBe(false);
    expect(covered({ key: { a: 1 }, partialFilterExpression: { x: 1 } }, { a: 1 })).toBe(false);
    expect(covered({ key: { a: 1 }, hidden: true }, { a: 1 })).toBe(false);
  });
});

describe('the whole collation', () => {
  it('compares every field of two server-expanded collations, maxVariable and normalization too', () => {
    const da = full('da', 3, { caseFirst: 'upper' });
    expect(covered({ key: { a: 1 }, collation: da }, { a: 1 }, { value: da, known: true })).toBe(
      true
    );
    const shifted = full('en', 2, { alternate: 'shifted', maxVariable: 'space' });
    expect(
      covered(
        { key: { a: 1 }, collation: full('en', 2, { alternate: 'shifted' }) },
        { a: 1 },
        { value: shifted, known: true }
      )
    ).toBe(false);
    expect(
      covered(
        { key: { a: 1 }, collation: full('en', 2) },
        { a: 1 },
        { value: full('en', 2, { normalization: true }), known: true }
      )
    ).toBe(false);
  });

  it('reads simple as simple: an explicit simple query is not served by a French index', () => {
    expect(covered({ key: { a: 1 }, collation: full('fr', 3) }, { a: 1 })).toBe(false);
    expect(covered({ key: { a: 1 } }, { a: 1 })).toBe(true);
    expect(covered({ key: { a: 1 }, collation: { locale: 'simple' } }, { a: 1 })).toBe(true);
  });

  it('claims no coverage when the query collation is not expanded by the server', () => {
    expect(
      covered(
        { key: { a: 1 }, collation: full('en', 2) },
        { a: 1 },
        { value: { locale: 'en', strength: 2 }, known: false }
      )
    ).toBe(false);
  });
});

/** A finding of a scan with one offer. */
const scanOf = (proposal: PlanIndexProposal, sql: string): PlanFinding => ({
  ruleId: 'mg.collscan',
  type: 'info',
  title: 't',
  text: 'No index of the collection serves the filter.',
  weight: 0,
  actions: [{ kind: 'ddl', label: 'Copy index command', sql, createIndex: proposal }]
});

describe('a name and a collation the target collection needs', () => {
  it('gives the offer a name no index of the list holds', () => {
    const proposal: PlanIndexProposal = {
      collection: 'orders',
      keys: { status: 1 },
      collation: full('en', 2),
      name: 'status_1_en_2_abcd',
      effectiveCollation: { value: full('en', 2), known: true }
    };
    const [out] = withoutCoveredIndexes([scanOf(proposal, 'x')], (): ExistingIndex[] => [
      { key: { _id: 1 }, name: '_id_' },
      {
        key: { status: 1 },
        name: 'status_1_en_2_abcd',
        collation: full('en', 2, { numericOrdering: true })
      }
    ]);
    const action = out?.actions[0];
    expect(action?.createIndex?.name).toBe('status_1_en_2_abcd_2');
    expect(action?.sql).toBe(
      `db.collection('orders').createIndex({"status":1}, ${JSON.stringify({ name: 'status_1_en_2_abcd_2', collation: full('en', 2) })})`
    );
  });

  it("keeps a foreign offer's collation whether the target's list is loaded or not", () => {
    // The offer already carries the operation's simple collation; the window adds nothing from
    // the target's `_id_`, so the command is right before the list arrives.
    const sql = `db.collection('customers').createIndex({"name":1}, {"name":"name_1_simple","collation":{"locale":"simple"}})`;
    const proposal: PlanIndexProposal = {
      collection: 'customers',
      keys: { name: 1 },
      collation: { locale: 'simple' },
      name: 'name_1_simple',
      effectiveCollation: { known: true }
    };
    const loading = withoutCoveredIndexes([scanOf(proposal, sql)], () => undefined);
    const loaded = withoutCoveredIndexes([scanOf(proposal, sql)], () => [
      { key: { _id: 1 }, name: '_id_', collation: full('fr', 3) }
    ]);
    for (const [out] of [loading, loaded]) {
      expect(out?.actions[0]?.sql).toBe(sql);
      expect(out?.actions[0]?.createIndex?.collation).toEqual({ locale: 'simple' });
    }
    // With no collation, the window does not add one from the target's default.
    const bare: PlanIndexProposal = {
      collection: 'customers',
      keys: { name: 1 },
      effectiveCollation: { known: true }
    };
    const [plain] = withoutCoveredIndexes(
      [scanOf(bare, `db.collection('customers').createIndex({"name":1})`)],
      () => [{ key: { _id: 1 }, name: '_id_', collation: full('fr', 3) }]
    );
    expect(plain?.actions[0]?.createIndex?.collation).toBeUndefined();
  });
});

describe('a hidden index that would serve the offer', () => {
  it('offers the collMod command that unhides it, with the name as a literal', () => {
    const finding: PlanFinding = {
      ...scanOf(
        { collection: 'orders', keys: { status: 1 }, effectiveCollation: { known: true } },
        'x'
      ),
      text: 'No index of the collection serves the filter.'
    };
    const [out] = withoutCoveredIndexes([finding], (): ExistingIndex[] => [
      { key: { _id: 1 }, name: '_id_' },
      { key: { status: 1 }, name: "status'1", hidden: true }
    ]);
    expect(out?.text).toBe("The index status'1 would serve the filter, but it is hidden.");
    expect(out?.actions).toEqual([
      {
        kind: 'maintenance',
        label: 'Copy unhide command',
        sql: `db.runCommand({ collMod: 'orders', index: { name: "status'1", hidden: false } })`
      }
    ]);
  });
});

describe('a view', () => {
  const finding = scanOf(
    { collection: 'events', keys: { note: 1, v: 1 }, effectiveCollation: { known: true } },
    `db.collection('events').createIndex({"note":1,"v":1})`
  );

  it('keeps the offer on the collection behind the view, and names it', () => {
    // MongoDB 8.0: find({note: 'b'}) on the view bigEvents explains as an aggregate on events.
    const [out] = labelViewOffers([finding], 'events', 'bigEvents', true);
    expect(out?.actions[0]?.createIndex?.collection).toBe('events');
    expect(out?.actions[0]?.note).toBe(
      'Index on events, the collection behind the view bigEvents.'
    );
  });

  it('leaves the offer alone when the catalog does not say the collection is a view', () => {
    expect(labelViewOffers([finding], 'events', 'bigEvents', false)).toEqual([finding]);
    expect(labelViewOffers([finding], 'events', 'events', true)).toEqual([finding]);
  });
});
