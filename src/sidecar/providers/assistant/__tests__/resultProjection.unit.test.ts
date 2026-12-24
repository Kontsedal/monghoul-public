import { describe, expect, it } from 'bun:test';
import { MCP_RESULT_BUDGET_BYTES, RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import type { ExactTypeMark, QueryResult, SerializedMongoValue } from '@shared/types';
import { projectResult, toMongoPayload } from '@sidecar/providers/assistant/resultProjection';

/**
 * The MCP answer's budget: a MongoDB MCP response has a 1 MiB serialized output cap. Whole result
 * items are omitted at value boundaries and the answer reports incompleteness. Serialized EJSON is
 * never cut and BSON values are never rounded.
 */

const BASE = {
  apiVersion: RESULT_API_VERSION,
  operationId: 'gen.op-1',
  providerId: 'mongodb',
  payloadAvailability: 'live' as const
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const docs = (count: number, size: number) =>
  Array.from({ length: count }, (_, i) => ({ _id: i, pad: 'x'.repeat(size) }));
const result = (value: unknown, extra: Partial<QueryResult> = {}): QueryResult => ({
  value: value as SerializedMongoValue,
  executionTimeMs: 3,
  hasMore: false,
  ...extra
});

describe('projectResult', () => {
  it('sends a result within the budget whole, and says it is complete', () => {
    const envelope = projectResult(BASE, result(docs(3, 10)));
    expect(envelope.projection).toEqual({ complete: true });
    expect(envelope.result?.value).toEqual(docs(3, 10));
    expect(envelope).toMatchObject({
      apiVersion: 2,
      operationId: 'gen.op-1',
      providerId: 'mongodb'
    });
  });

  it('keeps whole items in order up to the budget, counts the rest, and never cuts one', () => {
    const value = docs(10, 100);
    const envelope = projectResult(BASE, result(value), 600);

    const kept = envelope.result?.value as typeof value;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(10);
    expect(kept).toEqual(value.slice(0, kept.length));
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedItems: 10 - kept.length
    });
    expect(bytes(envelope)).toBeLessThanOrEqual(600);
    // One more item would pass the budget: the cut is the largest that fits.
    const oneMore = {
      ...envelope,
      result: { ...envelope.result, value: value.slice(0, kept.length + 1) }
    };
    expect(bytes(oneMore)).toBeGreaterThan(600);
  });

  it('drops the exact-type marks of the items it leaves out, and keeps the others', () => {
    const value = docs(10, 100);
    const marks: ExactTypeMark[] = [
      { path: [0, 'n'], type: 'long', value: '9007199254740993' },
      { path: [9, 'n'], type: 'double' }
    ];
    const envelope = projectResult(BASE, result(value, { exactTypes: marks }), 600);
    expect(envelope.result?.exactTypes).toEqual([marks[0] as ExactTypeMark]);
  });

  it('keeps the mark of every kept item and of no item it left out', () => {
    const value = docs(10, 100);
    const marks: ExactTypeMark[] = value.map((_, i) => ({ path: [i, 'n'], type: 'double' }));
    const envelope = projectResult(BASE, result(value, { exactTypes: marks }), 900);
    const kept = (envelope.result?.value as unknown[] | undefined)?.length ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(10);
    expect(envelope.result?.exactTypes).toEqual(marks.slice(0, kept));
  });

  it('counts the marks of the kept items against the budget too', () => {
    // Small items with long marks: the items alone fit, the items with their marks do not.
    const value = Array.from({ length: 20 }, (_, i) => ({ i }));
    const marks: ExactTypeMark[] = value.map((_, i) => ({
      path: [i, 'i', 'deep'.repeat(20)],
      type: 'long',
      value: '9'.repeat(40)
    }));
    const envelope = projectResult(BASE, result(value, { exactTypes: marks }), 1200);
    expect(bytes(envelope)).toBeLessThanOrEqual(1200);
    const kept = (envelope.result?.value as unknown[] | undefined)?.length ?? 0;
    expect(envelope.result?.exactTypes).toHaveLength(kept);
  });

  it('keeps the fields and counts every item when not even the first item fits', () => {
    const envelope = projectResult(BASE, result(docs(2, 2000)), 1000);
    expect(envelope.result?.value).toEqual([]);
    expect(envelope.result?.executionTimeMs).toBe(3);
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedItems: 2
    });
  });

  it('leaves out a result whose fields alone pass the budget, and says why', () => {
    // A field the answer cannot drop: the error text. The logs would be dropped first.
    const envelope = projectResult(BASE, result(docs(2, 10), { error: 'e'.repeat(3000) }), 1000);
    expect(envelope.result).toBeUndefined();
    expect(envelope.projection).toEqual({ complete: false, reason: 'output-limit' });
    expect(envelope.payloadAvailability).toBe('live');
  });

  it('leaves out a single value over the budget whole, rather than cut it', () => {
    const envelope = projectResult(BASE, result({ big: 'y'.repeat(5000) }), 1000);
    expect(envelope.result).toBeUndefined();
    expect(envelope.projection).toEqual({ complete: false, reason: 'output-limit' });
  });

  it('answers nothing held as incomplete with no reason', () => {
    expect(projectResult({ ...BASE, payloadAvailability: 'expired' }, undefined)).toEqual({
      ...BASE,
      payloadAvailability: 'expired',
      projection: { complete: false }
    });
  });

  it('keeps the large integers and decimals exactly as the payload holds them', () => {
    const value = [{ n: { $numberLong: '9007199254740993' }, d: { $numberDecimal: '0.1' } }];
    expect(projectResult(BASE, result(value)).result?.value).toEqual(value);
  });

  it('holds a real 1 MiB budget by default', () => {
    expect(MCP_RESULT_BUDGET_BYTES).toBe(1024 * 1024);
    const envelope = projectResult(BASE, result(docs(1500, 1000)));
    expect(envelope.projection.complete).toBe(false);
    expect(bytes(envelope)).toBeLessThanOrEqual(MCP_RESULT_BUDGET_BYTES);
  });
});

describe('toMongoPayload', () => {
  it('names the payload and its provider, and leaves out what belongs to the tab', () => {
    const payload = toMongoPayload({
      ...result([1]),
      chartConfig: { kind: 'bar' } as unknown as QueryResult['chartConfig'],
      executing: false,
      startedAt: 'x',
      operationId: 'gen.op-1',
      executingOperationId: 'gen.op-2'
    });
    expect(payload).toEqual({
      version: 1,
      providerId: 'mongodb',
      value: [1],
      executionTimeMs: 3,
      hasMore: false
    });
  });
});

describe('projectResult: printed output, budget and flags', () => {
  it('leaves the printed output out before the documents, and counts it', () => {
    const logs = Array.from({ length: 20 }, (_, ts) => ({
      level: 'log' as const,
      message: 'z'.repeat(500),
      ts
    }));
    const envelope = projectResult(BASE, result(docs(5, 10), { logs }), 2000);
    expect(envelope.result?.value).toEqual(docs(5, 10));
    expect(envelope.result?.logs).toBeUndefined();
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedLogs: 20
    });
  });

  it('fits a large result with many marks in few serializations', () => {
    const value = Array.from({ length: 1000 }, (_, i) => ({
      i,
      longs: Array.from({ length: 9 }, () => 1)
    }));
    const marks: ExactTypeMark[] = value.flatMap((_, i) =>
      Array.from({ length: 9 }, (_, j) => ({
        path: [i, 'longs', j],
        type: 'long' as const,
        value: '9007199254740993'
      }))
    );
    const many = [...value, ...Array.from({ length: 30000 }, (_, i) => ({ i }))];
    const started = performance.now();
    const envelope = projectResult(BASE, result(many, { exactTypes: marks }));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(bytes(envelope)).toBeLessThanOrEqual(MCP_RESULT_BUDGET_BYTES);
    const kept = (envelope.result?.value as unknown[] | undefined)?.length ?? 0;
    expect(kept).toBeGreaterThan(0);
  });

  it('sends a result exactly at the budget whole', () => {
    const answer = projectResult(BASE, result(docs(3, 10)));
    const exact = bytes(answer);
    expect(projectResult(BASE, result(docs(3, 10)), exact).projection).toEqual({ complete: true });
    expect(projectResult(BASE, result(docs(3, 10)), exact - 1).projection.complete).toBe(false);
  });

  it('counts UTF-8 bytes, not characters', () => {
    const wide = Array.from({ length: 10 }, () => ({ s: 'é'.repeat(50) }));
    const envelope = projectResult(BASE, result(wide), 600);
    expect(Buffer.byteLength(JSON.stringify(envelope), 'utf8')).toBeLessThanOrEqual(600);
  });

  it('carries the flags and the source the tab result holds', () => {
    const source = {
      connectionId: 'c1',
      database: 'shop',
      operationId: 'op-1',
      configRevision: 1,
      documents: true
    };
    expect(
      toMongoPayload({ value: [], exactTypesTruncated: true, autoRunStopped: true, source })
    ).toMatchObject({ exactTypesTruncated: true, autoRunStopped: true, source });
  });
});
