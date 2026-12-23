import { describe, expect, it } from 'bun:test';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  decodeProviderTabData,
  encodeProviderTabData,
  planRequestSave,
  sameRequest,
  withViewPatch
} from '@sidecar/workspace/tabs/providerTabData';

/**
 * A provider tab's row: an unreadable payload reads as unavailable with its source, the view fields
 * fall back one by one, a save changes one revision step or none, and every write keeps the keys
 * this build does not know.
 */

const request = (text = 'SELECT 1', patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'sales',
  text,
  parameters: [],
  ...patch
});

const row = (patch: Record<string, unknown> = {}) => ({
  version: 1,
  connectionId: 'pg1',
  providerId: 'postgresql',
  request: request(),
  requestRevision: 3,
  resultLimit: 1000,
  view: 'table',
  table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
  ...patch
});

describe('decodeProviderTabData', () => {
  it('reads a row nested past the bound as unavailable, with no stack overflow', () => {
    let deep: unknown = 'x';
    for (let level = 0; level < 100_000; level++) deep = { a: deep };
    const decoded = decodeProviderTabData(row({ table: deep }), 't');
    expect(decoded.unavailable).toBe('request');
    expect(decoded.request.text).toBe('The stored tab nests too deep to show.');
  });

  it('reads a whole row', () => {
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'view',
      database: 'shop',
      schema: 'sales',
      name: 'orders_view'
    };
    const editorState = { selectionStart: 1, selectionEnd: 4, scrollTop: 20 };
    const decoded = decodeProviderTabData(
      row({ originResource: locator, origin: 'mcp', editorState }),
      't'
    );
    expect(decoded).toEqual({
      connectionId: 'pg1',
      providerId: 'postgresql',
      request: request(),
      requestRevision: 3,
      originResource: locator as never,
      origin: 'mcp',
      resultLimit: 1000,
      view: 'table',
      table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
      editorState
    });
    expect(decoded.unavailable).toBeUndefined();
  });

  it.each([
    ['another version', row({ version: 2 }), 'version'],
    ['no version', row({ version: undefined }), 'version'],
    ['no object', 'SELECT 1', 'version'],
    ['another provider', row({ providerId: 'mysql' }), 'provider'],
    [
      'a request of another provider',
      row({ request: { ...request(), providerId: 'mysql' } }),
      'provider'
    ],
    ['no connection', row({ connectionId: '' }), 'request'],
    ['an empty database', row({ request: request('SELECT 1', { database: '' }) }), 'request'],
    [
      'a NUL in the schema',
      row({ request: request('SELECT 1', { schema: 'a\u0000b' }) }),
      'request'
    ],
    ['an unknown request key', row({ request: { ...request(), extra: 1 } }), 'request'],
    ['revision 0', row({ requestRevision: 0 }), 'request'],
    ['a fractional revision', row({ requestRevision: 1.5 }), 'request']
  ])('%s reads as unavailable (%s)', (_name, raw, reason) => {
    const decoded = decodeProviderTabData(raw, 't');
    expect(decoded.unavailable).toBe(reason as never);
    expect(decoded.requestRevision).toBe(0);
  });

  it('a SQL tab row that names a non-SQL engine stays an unavailable SQL tab', () => {
    // A Redis tab is its own tab type, so a provider-query row never decodes as Redis.
    const named = row({ version: 2, providerId: 'redis', request: { text: 'GET k' } });
    const decoded = decodeProviderTabData(named, 't');
    expect(decoded.unavailable).toBe('version');
    expect(decoded.providerId).toBe('postgresql');
    expect(decoded.request).toMatchObject({ providerId: 'postgresql', kind: 'sql', text: 'GET k' });
  });

  it('an unavailable tab keeps its SQL text, or the stored payload as JSON', () => {
    const newer = row({ version: 2, request: { text: 'SELECT secret_sauce()' } });
    expect(decodeProviderTabData(newer, 't').request.text).toBe('SELECT secret_sauce()');
    expect(decodeProviderTabData(newer, 't').connectionId).toBe('pg1');
    const other = { version: 2, source: { sql: 'SELECT 2' } };
    expect(JSON.parse(decodeProviderTabData(other, 't').request.text)).toEqual(other);
  });

  it('the view fields fall back one by one, and the request stays', () => {
    const decoded = decodeProviderTabData(
      row({
        table: { columnOrder: 'x', columnWidths: { a: 40 }, pinnedColumns: [1], pageSize: -1 },
        editorState: { selectionStart: -1 },
        resultLimit: 0,
        origin: 'robot',
        originResource: { kind: 'function' }
      }),
      't'
    );
    expect(decoded.table).toEqual({
      columnOrder: [],
      columnWidths: { a: 40 },
      pinnedColumns: [],
      pageSize: 100
    });
    expect(decoded.editorState).toBeUndefined();
    expect(decoded.resultLimit).toBe(1000);
    expect(decoded.origin).toBeUndefined();
    expect(decoded.originResource).toBeUndefined();
    expect(decoded.request).toEqual(request());
    expect(decoded.unavailable).toBeUndefined();
  });

  it('reads the run in flight back, and drops a mark that does not fit', () => {
    const execution = {
      operationId: 'op-1',
      startedAt: '2026-10-24T10:00:00.000Z',
      requestRevision: 3
    };
    expect(decodeProviderTabData(row({ execution }), 't').execution).toEqual(execution);
    expect(
      decodeProviderTabData(row({ execution: { operationId: '', startedAt: 'now' } }), 't')
        .execution
    ).toBeUndefined();
  });

  it('one bad table member falls back alone', () => {
    const decoded = decodeProviderTabData(
      row({
        table: { columnOrder: ['a'], columnWidths: { a: -5 }, pinnedColumns: ['a'], pageSize: 50 }
      }),
      't'
    );
    expect(decoded.table).toEqual({
      columnOrder: ['a'],
      columnWidths: {},
      pinnedColumns: ['a'],
      pageSize: 50
    });
  });

  it('a Browse source must be a relation', () => {
    const sequence = {
      version: 1,
      providerId: 'postgresql',
      kind: 'sequence',
      database: 'shop',
      schema: 'sales',
      name: 'ids'
    };
    expect(decodeProviderTabData(row({ originResource: sequence }), 't').originResource).toBe(
      undefined
    );
  });

  // A draft keeps its dragged editor height and its preview drawer, as a MongoDB tab
  // keeps `editorSplitSize` and `previewDrawer`; a bad one reads as none.
  it('reads the dragged editor height and the preview drawer, and drops a bad one', () => {
    const drawer = { open: true, width: 320 };
    const decoded = decodeProviderTabData(
      row({ editorSplitSize: 37.5, previewDrawer: drawer }),
      't'
    );
    expect(decoded.editorSplitSize).toBe(37.5);
    expect(decoded.previewDrawer).toEqual(drawer);
    const zero = decodeProviderTabData(row({ editorSplitSize: 0 }), 't');
    expect(zero.editorSplitSize).toBe(0);
    const bad = decodeProviderTabData(
      row({ editorSplitSize: 140, previewDrawer: { open: 'yes', width: 320 } }),
      't'
    );
    expect(bad.editorSplitSize).toBeUndefined();
    expect(bad.previewDrawer).toBeUndefined();
    expect(encodeProviderTabData(decoded)).toMatchObject({
      editorSplitSize: 37.5,
      previewDrawer: drawer
    });
  });

  it('the encoder writes what the decoder reads', () => {
    const decoded = decodeProviderTabData(row({ origin: 'user' }), 't');
    expect(decodeProviderTabData(encodeProviderTabData(decoded), 't')).toEqual(decoded);
    expect(encodeProviderTabData(decoded)['version']).toBe(1);
  });
});

describe('planRequestSave', () => {
  const raw = row({ futureField: { kept: true } });
  const stored = decodeProviderTabData(raw, 't');

  it('a new request at the stored revision writes the next revision and keeps unknown keys', () => {
    const plan = planRequestSave(raw, stored, 3, request('SELECT 2'));
    expect(plan.answer).toEqual({ status: 'saved', requestRevision: 4 });
    expect(plan.data).toMatchObject({
      request: request('SELECT 2'),
      requestRevision: 4,
      futureField: { kept: true },
      table: raw.table
    });
  });

  it('refuses a request of another engine, and writes nothing', () => {
    for (const providerId of ['clickhouse', 'test-sql'] as const) {
      expect(() =>
        planRequestSave(raw, stored, 3, { ...request('SELECT 2'), providerId, schema: null })
      ).toThrow("A draft's request must be of the draft's engine.");
    }
  });

  it('the same request writes nothing, whatever revision it names', () => {
    for (const expected of [3, 1, 9]) {
      const plan = planRequestSave(raw, stored, expected, request());
      expect(plan).toEqual({ data: null, answer: { status: 'saved', requestRevision: 3 } });
    }
  });

  it('a stale revision writes nothing and answers the stored request', () => {
    const plan = planRequestSave(raw, stored, 2, request('SELECT 2'));
    expect(plan).toEqual({
      data: null,
      answer: {
        status: 'conflict',
        code: 'REQUEST_CONFLICT',
        requestRevision: 3,
        request: request()
      }
    });
  });

  it('a new target is a new revision', () => {
    const plan = planRequestSave(raw, stored, 3, request('SELECT 1', { schema: null }));
    expect(plan.answer).toEqual({ status: 'saved', requestRevision: 4 });
  });

  it('sameRequest compares every field, not the key order', () => {
    const reordered = JSON.parse(
      '{"text":"SELECT 1","parameters":[],"schema":"sales","database":"shop","kind":"sql","providerId":"postgresql","version":1}'
    );
    expect(sameRequest(request(), reordered)).toBe(true);
    const withParameter = request('SELECT 1', { parameters: [{ typeOid: 23, text: '1' }] });
    expect(sameRequest(request(), withParameter)).toBe(false);
    expect(
      sameRequest(withParameter, request('SELECT 1', { parameters: [{ typeOid: 23, text: '2' }] }))
    ).toBe(false);
    expect(sameRequest(request(), request('SELECT 1', { database: 'other' }))).toBe(false);
  });
});

describe('withViewPatch', () => {
  it('keeps a table key a newer build stored', () => {
    const raw = row({
      table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100, sort: 'a' }
    });
    const table = { columnOrder: ['a'], columnWidths: {}, pinnedColumns: [], pageSize: 50 };
    expect(withViewPatch(raw, { table })['table']).toEqual({ ...table, sort: 'a' });
  });

  it('writes the editor height and the preview drawer, and keeps the other view fields', () => {
    const raw = row({ resultFullscreen: 'tab', editorSplitSize: 60 });
    const next = withViewPatch(raw, {
      editorSplitSize: 0,
      previewDrawer: { open: true, width: 300 }
    });
    expect(next).toMatchObject({
      editorSplitSize: 0,
      previewDrawer: { open: true, width: 300 },
      resultFullscreen: 'tab'
    });
  });

  it('writes the named fields and keeps the rest', () => {
    const raw = row({
      futureField: 1,
      editorState: { selectionStart: 0, selectionEnd: 0, scrollTop: 0 }
    });
    const table = {
      columnOrder: ['a'],
      columnWidths: { a: 90 },
      pinnedColumns: ['a'],
      pageSize: 50
    };
    const next = withViewPatch(raw, { table });
    expect(next).toMatchObject({ table, futureField: 1, request: request(), requestRevision: 3 });
    expect(next['editorState']).toEqual((raw as Record<string, unknown>)['editorState']);
  });
});
