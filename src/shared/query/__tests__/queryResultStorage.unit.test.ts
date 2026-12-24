import { describe, expect, it } from 'bun:test';
import {
  restoreResultDocuments,
  storesResultDocuments,
  stripResultDocuments
} from '@shared/query/queryResultStorage';
import type { QueryResult } from '@shared/types';

/**
 * The setting's whole promise is "this connection's result documents do not reach disk", so the
 * two directions are not equally dangerous. Keeping a field that holds documents breaks the
 * promise silently. Dropping a field that does not costs a tab its timings, which the user sees.
 *
 * `stripResultDocuments` is written as a KEEP-LIST for that reason: a field added to `QueryResult`
 * later is dropped by default rather than carried, so a new place to put documents cannot quietly
 * start reaching disk. The guard test at the bottom is what makes that real — it fails when
 * `QueryResult` grows a field nobody has classified.
 */

/** Every field of `QueryResult`, and whether the strip is allowed to keep it. */
const FIELDS: Record<keyof QueryResult, 'keep' | 'drop'> = {
  // The payload version. A number, no document; without it a stripped result
  // would read as a v1 payload.
  version: 'keep',
  // The auto-run stopped state. A flag, no document.
  autoRunStopped: 'keep',
  value: 'drop',
  // `print()` and `console.log` output from the query script. A user who prints a document puts
  // that document here, so it goes with the payload.
  logs: 'drop',
  error: 'keep',
  // The unknown outcome. A word, no document.
  outcome: 'keep',
  executedAt: 'keep',
  executionTimeMs: 'keep',
  connectionTimeMs: 'keep',
  executing: 'keep',
  startedAt: 'keep',
  collectionName: 'keep',
  // Where the rows came from: names, a revision and an operation ID.
  source: 'keep',
  chartConfig: 'keep',
  hasMore: 'keep',
  resultLimit: 'keep',
  explainStats: 'keep',
  // The exact types. Their paths name the result's fields, so they go with the payload;
  // the flag says nothing without them.
  exactTypes: 'drop',
  exactTypesTruncated: 'drop',
  // The operations that wrote the result and that runs now. IDs, no document.
  operationId: 'keep',
  executingOperationId: 'keep',
  // Where the run ran: names and a revision.
  runTarget: 'keep',
  // A part of the tab's code, which the tab stores anyway; Load more needs it.
  selection: 'keep'
};

/** A result with every field populated, so "kept" and "dropped" are both observable. */
const FULL: QueryResult = {
  version: 1,
  autoRunStopped: true,
  value: [{ _id: '1', secret: 'hunter2' }] as unknown as QueryResult['value'],
  error: 'boom',
  outcome: 'unknown',
  executedAt: '2026-09-09T00:00:00.000Z',
  executionTimeMs: 12,
  connectionTimeMs: 3,
  executing: false,
  startedAt: '2026-09-09T00:00:00.000Z',
  collectionName: 'orders',
  source: {
    connectionId: 'c1',
    database: 'shop',
    operationId: 'op-1',
    configRevision: 2,
    documents: true
  },
  chartConfig: { kind: 'bar' } as unknown as QueryResult['chartConfig'],
  hasMore: true,
  resultLimit: 50,
  explainStats: { totalDocsExamined: 7 } as unknown as QueryResult['explainStats'],
  logs: [{ level: 'log', message: 'printed a document', ts: 1 }],
  exactTypes: [{ path: [0, 'secret'], type: 'undefined' }],
  exactTypesTruncated: true,
  operationId: 'gen.op-1',
  executingOperationId: 'gen.op-2',
  runTarget: { connectionId: 'c1', database: 'shop', configRevision: 2 },
  selection: { startUtf16: 0, endUtf16: 15, text: 'db.orders.find()' }
};

describe('stripResultDocuments', () => {
  const stripped = stripResultDocuments(FULL);

  for (const [field, verdict] of Object.entries(FIELDS) as Array<
    [keyof QueryResult, 'keep' | 'drop']
  >) {
    it(`${verdict}s ${field}`, () => {
      if (verdict === 'keep') {
        expect(stripped[field]).toEqual(FULL[field]);
      } else {
        expect(stripped[field]).toBeUndefined();
      }
    });
  }

  it('holds no trace of a document anywhere in what it writes', () => {
    // The per-field assertions above can only check the fields they know about. This one asks the
    // serialized form, which is what actually lands in the column.
    expect(JSON.stringify(stripped)).not.toContain('hunter2');
    expect(JSON.stringify(stripped)).not.toContain('printed a document');
  });

  it('keeps a saved chart, which lives inside the result rather than beside it', () => {
    // `tabSearch.ts` reads `json_extract(result, '$.chartConfig')`. Dropping the whole result would
    // delete the chart for the connection, which a privacy setting must not do.
    expect(stripped.chartConfig).toEqual(FULL.chartConfig);
  });

  it('marks a row whose only payload was printed output as withheld too', () => {
    const printed = stripResultDocuments({
      logs: [{ level: 'log', message: 'a document', ts: 1 }]
    });
    expect(printed).toEqual({ documentsWithheld: true });
  });

  it('leaves an empty result empty rather than inventing keys', () => {
    expect(stripResultDocuments({})).toEqual({});
  });

  it('does not carry an absent field through as undefined', () => {
    // `{ value: [...] }` in, `{}` out — not `{ error: undefined, ... }`. A column full of explicit
    // nulls is a different shape for anything reading it back.
    // The one key it adds says that documents were taken out.
    const only = stripResultDocuments({ value: [1] as unknown as QueryResult['value'] });
    expect(only).toEqual({ documentsWithheld: true });
  });

  /**
   * The guard on the keep-list. `FIELDS` is typed `Record<keyof QueryResult, …>`, so adding a
   * field to `QueryResult` without classifying it fails to COMPILE — and this asserts the other
   * direction, that nothing in the list has been removed from the type.
   */
  it('classifies every field the type has', () => {
    for (const field of Object.keys(FULL) as Array<keyof QueryResult>) {
      expect(FIELDS[field]).toBeDefined();
    }
    expect(Object.keys(FIELDS).sort()).toEqual(Object.keys(FULL).sort());
  });
});

/**
 * The strip's counterpart, which makes the setting about disk rather than about the user. The
 * session holds the documents, so the grid does not go empty on the query the user just ran, and
 * this is the put-back.
 *
 * The pairing is asserted against the same `FIELDS` table as the strip, from the other side: what
 * the strip drops, this restores, and what the strip keeps, the stored row owns.
 */
describe('restoreResultDocuments', () => {
  const stripped = stripResultDocuments(FULL);

  it('gives back exactly the result the query produced', () => {
    expect(restoreResultDocuments(stripped, FULL)).toEqual(FULL);
  });

  for (const [field, verdict] of Object.entries(FIELDS) as Array<
    [keyof QueryResult, 'keep' | 'drop']
  >) {
    if (verdict === 'drop') {
      it(`restores ${field}, which the strip dropped`, () => {
        expect(restoreResultDocuments(stripped, FULL)[field]).toEqual(FULL[field]);
      });
    }
  }

  it('lets the stored row win every field it kept', () => {
    // `executing` flips under it, and a chart edited after the run is only on the row. A live copy
    // that could overwrite those would redraw the tab as it was when the query finished.
    const stored: QueryResult = {
      ...stripped,
      executing: true,
      chartConfig: { kind: 'line' } as unknown as QueryResult['chartConfig']
    };

    const restored = restoreResultDocuments(stored, FULL);

    expect(restored.executing).toBe(true);
    expect(restored.chartConfig).toEqual(stored.chartConfig);
    expect(restored.value).toEqual(FULL.value);
  });

  it('needs no list of its own, so a field dropped later comes back with the rest', () => {
    // The guard the spread buys: `stored` here has kept nothing at all, which is what a future,
    // stricter strip looks like. Everything still arrives.
    expect(restoreResultDocuments({}, FULL)).toEqual(FULL);
  });
});

describe('storesResultDocuments', () => {
  it('is true when the connection says nothing, because that is what every release did', () => {
    expect(storesResultDocuments(undefined)).toBe(true);
  });

  it('is true for an explicit on, and false only for off', () => {
    expect(storesResultDocuments('on')).toBe(true);
    expect(storesResultDocuments('off')).toBe(false);
  });
});
