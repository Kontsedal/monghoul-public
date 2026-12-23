import type {
  DatabaseMapRelationship,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import {
  evidenceLines,
  lookupStage,
  lookupStageText,
  shapeSentence,
  whyNotVerified
} from '@shared/databaseMap/databaseMapText';
import { AWKWARD_NAMES } from '@tests/helpers/app/generatedCode';
import { describe, expect, it } from 'vitest';

/**
 * The map's words for a line: MongoDB's sentences stay as they were, and a SQL line that no Scan
 * has read says its shape only and names no saved query.
 */

const evidence = (patch: Partial<RelationshipEvidence> = {}): RelationshipEvidence => ({
  rivals: [],
  rivalsChecked: 0,
  nameMatch: 'exact',
  sourceTypes: { integer: 1 },
  queryUses: 0,
  querySources: [],
  dbRef: false,
  presence: { documents: 0, sampled: 0 },
  ...patch
});

const line = (
  e: RelationshipEvidence,
  source = 'orders',
  target = 'customers'
): DatabaseMapRelationship => ({
  id: 'x',
  source: { collection: source, path: 'customer_id' },
  target: { collection: target, path: 'id' },
  tier: 'likely',
  score: 35,
  evidence: e,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
});

describe('shapeSentence', () => {
  it("keeps MongoDB's sentence for a line that sampled nothing", () => {
    expect(shapeSentence(line(evidence()))).toBe('Many to one. Present in 0% of sampled orders.');
    expect(shapeSentence(line(evidence({ presence: { documents: 9, sampled: 10 } })))).toBe(
      'Many to one. Present in 90% of sampled orders.'
    );
  });

  it('says only the shape of a SQL line no Scan has read', () => {
    expect(shapeSentence(line(evidence()), { sql: true })).toBe('Many to one.');
    expect(shapeSentence(line(evidence(), 'parts', 'parts'), { sql: true })).toBe(
      'Self-reference.'
    );
    expect(
      shapeSentence(line(evidence({ presence: { documents: 9, sampled: 10 } })), { sql: true })
    ).toBe('Many to one. Present in 90% of sampled orders.');
  });
});

describe('evidenceLines', () => {
  it('names no saved query for a SQL line, and does for MongoDB', () => {
    const texts = (sql: boolean) => evidenceLines(line(evidence()), { sql }).map((l) => l.text);
    expect(texts(false)).toContain('No saved query uses it');
    expect(texts(true)).not.toContain('No saved query uses it');
  });

  it('says a rival of the name shares the name, and a rival of the values the values', () => {
    const values = { tested: 20, matched: 20, valueType: 'integer', checkedAt: 'x' };
    const byName = line(
      evidence({ rivals: ['billing.customers'], rivalsChecked: 1, rivalsByName: true, values }),
      'sales.orders',
      'crm.customers'
    );
    const texts = (l: DatabaseMapRelationship) =>
      evidenceLines(l, { sql: true }).map((e) => e.text);
    expect(texts(byName)).toContain('billing.customers has the same name too');
    expect(whyNotVerified({ ...byName, score: 90 })).toBe(
      'billing.customers has the same name too, so the map cannot tell which one it points at.'
    );
    const byValues = line(evidence({ rivals: ['a', 'b'], rivalsChecked: 2, values }));
    expect(texts(byValues)).toContain('a, b also hold most of these values');
  });
});

describe('whyNotVerified for a key that is not unique', () => {
  it("says a ClickHouse line's target holds a value more than once; MongoDB's text stays", () => {
    const checked = {
      values: { tested: 30, matched: 30, valueType: 'UInt64', checkedAt: 'x' },
      presence: { documents: 1000, sampled: 1000 }
    };
    const clickhouse = {
      ...line(evidence({ ...checked, targetUnique: false, noUniqueKey: true })),
      score: 85
    };
    expect(whyNotVerified(clickhouse)).toBe(
      'It points at customers.id, which no unique key holds, so a value can name more than one row. Confirm it to use it as a reference.'
    );
    // Also a ClickHouse column named _id, which is no identity.
    const named = { ...clickhouse, target: { collection: 'customers', path: '_id' } };
    expect(whyNotVerified(named)).toContain('which no unique key holds');
    const mongo = { ...line(evidence(checked)), score: 85 };
    expect(whyNotVerified(mongo)).toBe(
      'It points at customers.id, not _id, and no saved query joins the two.'
    );
    // MongoDB's target with no unique index keeps its own text.
    const notUnique = { ...line(evidence({ ...checked, targetUnique: false })), score: 85 };
    expect(whyNotVerified(notUnique)).toBe(
      'It points at customers.id, not _id, and no saved query joins the two.'
    );
  });
});

describe('lookupStageText, evaluated', () => {
  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    'names %s itself in every field of the stage',
    (_label, name) => {
      const relationship: DatabaseMapRelationship = {
        ...line(evidence(), name, name),
        source: { collection: name, path: name },
        target: { collection: name, path: name }
      };
      const stage = new Function(`return ${lookupStageText(relationship)}`)() as {
        $lookup: Record<string, string>;
      };
      expect(stage.$lookup).toEqual(lookupStage(relationship));
    }
  );
});
