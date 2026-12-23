/**
 * The step phrases of the four engines: a phrase says what a step does, never how it
 * does it when the engine does not promise that. A sort can write to disk, an index only scan can
 * visit the table, a scan can stop early under a limit.
 */
import { MONGODB_STAGE_DESCRIPTIONS } from '@shared/providers/plan/planDescriptions.mongodb';
import {
  POSTGRESQL_NODE_DESCRIPTIONS,
  POSTGRESQL_OPERATION_DESCRIPTIONS
} from '@shared/providers/plan/planDescriptions.postgresql';
import { sqliteStepText } from '@shared/providers/plan/planDescriptions.sqlite';
import { describe, expect, it } from 'vitest';

/** Words that promise how a step runs. */
const PROMISE = /\b(in memory|alone|only|all|every|whole|first)\b/i;

/**
 * The phrases that keep such a word because the step's name makes it true: a compound's left-most
 * subquery is its first query by definition.
 */
const TRUE_BY_NAME = new Set(['The first query of the compound']);

const sqlitePhrases = [
  'QUERY PLAN',
  'SCAN t',
  'SCAN t USING INDEX i',
  'SEARCH t USING INDEX i (a=?)',
  'SEARCH t USING AUTOMATIC COVERING INDEX (a=?)',
  'SCAN CONSTANT ROW',
  'USE TEMP B-TREE FOR ORDER BY',
  'COMPOUND QUERY',
  'LEFT-MOST SUBQUERY',
  'UNION ALL',
  'CO-ROUTINE x',
  'MATERIALIZE x',
  'CORRELATED SCALAR SUBQUERY 1',
  'SCALAR SUBQUERY 1',
  'LIST SUBQUERY 1',
  'MULTI-INDEX OR',
  'BLOOM FILTER ON t (a=?)'
].flatMap((nodeType) => sqliteStepText({ nodeType, children: [] } as never) ?? []);

describe('the step phrases', () => {
  it('a MongoDB sort that wrote to disk is not said to sort in memory', () => {
    expect(MONGODB_STAGE_DESCRIPTIONS['SORT']).toBe('Sorts the documents');
  });

  it('an index only scan is not said to read the index alone, as it can visit the table', () => {
    expect(POSTGRESQL_NODE_DESCRIPTIONS['Index Only Scan']).toBe(
      'Gets column values from the index'
    );
  });

  it('promise no way of running in any engine', () => {
    const phrases = [
      ...Object.values(MONGODB_STAGE_DESCRIPTIONS),
      ...Object.values(POSTGRESQL_NODE_DESCRIPTIONS),
      ...Object.values(POSTGRESQL_OPERATION_DESCRIPTIONS),
      ...sqlitePhrases
    ];
    expect(sqlitePhrases.length).toBeGreaterThan(10);
    const promising = phrases.filter((phrase) => PROMISE.test(phrase) && !TRUE_BY_NAME.has(phrase));
    expect(promising).toEqual([]);
  });
});
