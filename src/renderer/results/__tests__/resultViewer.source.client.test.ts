import {
  CONNECTION_CHANGED,
  CONNECTION_LOADING,
  CONNECTION_UNAVAILABLE,
  hasDocumentId,
  idKeyOf,
  NO_COLLECTION,
  NOT_STORED_DOCUMENTS,
  offersWrites,
  RERUN_TO_EDIT,
  readTargetOf,
  resultGeneration,
  writeAuthorityOf
} from '@renderer/results/resultViewer.source';
import type { QueryResult } from '@shared/types';
import { describe, expect, it } from 'vitest';

/**
 * Where a result's rows came from, and what may write to them.
 */

const SOURCE = {
  connectionId: 'c1',
  database: 'shop',
  operationId: 'op-1',
  configRevision: 3,
  documents: true
};
const RESULT: QueryResult = {
  value: [],
  collectionName: 'orders',
  executedAt: '2026-10-14T00:00:00.000Z',
  source: SOURCE
};
const PROFILES = [
  { id: 'c1', name: 'Local', configRevision: 3, writeProtection: { enabled: true } }
] as never;

describe('the generation', () => {
  it("is the source's operation ID, else when the result ran, else none", () => {
    expect(resultGeneration(RESULT)).toBe('op-1');
    expect(resultGeneration({ executedAt: 't' })).toBe('t');
    expect(resultGeneration({})).toBe('');
    expect(resultGeneration(undefined)).toBe('');
  });
});

describe('the write target', () => {
  it("is the source's profile and database at its revision, not the tab's target", () => {
    expect(writeAuthorityOf(RESULT, PROFILES)).toEqual({
      ok: true,
      target: {
        connectionId: 'c1',
        dbName: 'shop',
        configRevision: 3,
        collectionName: 'orders',
        connectionName: 'Local',
        writeProtection: { enabled: true }
      }
    });
  });

  it('says why a write cannot go', () => {
    expect(writeAuthorityOf({ ...RESULT, collectionName: undefined }, PROFILES)).toEqual({
      ok: false,
      reason: NO_COLLECTION
    });
    expect(writeAuthorityOf({ ...RESULT, source: undefined }, PROFILES)).toEqual({
      ok: false,
      reason: RERUN_TO_EDIT
    });
    expect(
      writeAuthorityOf({ ...RESULT, source: { ...SOURCE, documents: false } }, PROFILES)
    ).toEqual({ ok: false, reason: NOT_STORED_DOCUMENTS });
    expect(writeAuthorityOf(RESULT, [] as never)).toEqual({
      ok: false,
      reason: CONNECTION_UNAVAILABLE
    });
    expect(
      writeAuthorityOf(RESULT, [{ id: 'c1', name: 'Local', configRevision: 4 }] as never)
    ).toEqual({ ok: false, reason: CONNECTION_CHANGED });
  });

  it('reads a profile with no revision as revision 1', () => {
    const one = { ...RESULT, source: { ...SOURCE, configRevision: 1 } };
    expect(writeAuthorityOf(one, [{ id: 'c1', name: 'Local' }] as never).ok).toBe(true);
  });

  it('holds a write while the profiles load: the revision cannot be checked yet', () => {
    expect(writeAuthorityOf(RESULT, undefined)).toEqual({
      ok: false,
      reason: CONNECTION_LOADING
    });
  });
});

describe('which results offer document writes', () => {
  it('one collection of stored documents does; a reshaped answer or none does not', () => {
    expect(offersWrites(RESULT)).toBe(true);
    // A result from before 2.0 offers them, disabled with "Run the query again".
    expect(offersWrites({ ...RESULT, source: undefined })).toBe(true);
    expect(offersWrites({ ...RESULT, source: { ...SOURCE, documents: false } })).toBe(false);
    expect(offersWrites({ ...RESULT, collectionName: undefined })).toBe(false);
    expect(offersWrites(undefined)).toBe(false);
  });
});

describe('the read target', () => {
  it("is the source when there is one, else the tab's", () => {
    const tab = { connectionId: 'tab-c', dbName: 'tab-db' };
    expect(readTargetOf(RESULT, tab)).toEqual({ connectionId: 'c1', dbName: 'shop' });
    expect(readTargetOf({}, tab)).toEqual(tab);
  });
});

describe('the _id rule', () => {
  it('a document has an _id of any type, 0 and false too, but not null or none', () => {
    expect(hasDocumentId({ _id: 0 })).toBe(true);
    expect(hasDocumentId({ _id: false })).toBe(true);
    expect(hasDocumentId({ _id: '' })).toBe(true);
    expect(hasDocumentId({ _id: { $numberDecimal: '1.5' } })).toBe(true);
    expect(hasDocumentId({ _id: null })).toBe(false);
    expect(hasDocumentId({ name: 'x' })).toBe(false);
    expect(hasDocumentId(null)).toBe(false);
    expect(hasDocumentId('text')).toBe(false);
  });

  it('keys an _id by its JSON text, and a document with none by nothing', () => {
    expect(idKeyOf({ _id: { $oid: 'a' } })).toBe('{"$oid":"a"}');
    expect(idKeyOf({ _id: 1 })).not.toBe(idKeyOf({ _id: '1' }));
    expect(idKeyOf({ name: 'x' })).toBeUndefined();
  });
});
