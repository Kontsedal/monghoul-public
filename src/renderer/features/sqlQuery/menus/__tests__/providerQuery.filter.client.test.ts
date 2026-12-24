import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderFilter,
  GONE_TEXT,
  LOADING_TEXT,
  LONG_STATEMENT_TEXT,
  loadFilterPlanner,
  NO_PLACE_TEXT,
  QUERY_CHANGED_TEXT,
  RUN_ON_TEXT
} from '@renderer/features/sqlQuery/menus/providerQuery.filter';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions';
import { CUT_FILTER_TEXT } from '@shared/providers/sql/sqlFilterLiteral';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/** Click-to-filter's module: the statement it changes, the refusals, apply and run. */

const STATEMENT = 'SELECT id, status FROM orders WHERE total > 10';

const col = (ordinal: number, name: string, category: SqlColumn['category'], typeName: string) =>
  ({ id: `c${ordinal}`, ordinal, name, typeName, format: 'postgres-text', category }) as SqlColumn;

const RESULT = {
  version: 1,
  providerId: 'postgresql',
  operationId: 'op',
  requestDigest: 'd',
  status: 'success',
  executedAt: 'x',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [col(0, 'id', 'integer', 'int4'), col(1, 'status', 'text', 'text')],
    rows: [
      ['1', 'shipped'],
      ['2', null],
      ['3', { kind: 'truncated', prefix: 'ab', originalBytes: 9 }]
    ],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
} as SqlResult;

function setup(code = `-- top\n${STATEMENT};\nSELECT 2;`, extra: Record<string, unknown> = {}) {
  const start = code.indexOf(STATEMENT);
  const place = signal<RunPlacement | null>({
    operationId: 'op',
    executedText: STATEMENT,
    sourceStartUtf16: start,
    sourceEndUtf16: start + STATEMENT.length,
    prefixUtf16: 0,
    requestRevision: 1
  });
  const buffer = { code };
  const idle = { value: true };
  const execute = vi.fn(async () => 'ran' as const);
  const toast = { info: vi.fn(), error: vi.fn(), success: vi.fn() };
  const editorBuffer = {
    getCode: () => buffer.code,
    replaceSqlText: vi.fn(
      (
        _tab: string,
        edits: { start: number; end: number; text: string }[],
        expected: { start: number; text: string }
      ) => {
        if (
          buffer.code.slice(expected.start, expected.start + expected.text.length) !== expected.text
        ) {
          return false;
        }
        for (const e of [...edits].sort((a, b) => b.start - a.start)) {
          buffer.code = buffer.code.slice(0, e.start) + e.text + buffer.code.slice(e.end);
        }
        return true;
      }
    )
  };
  const result = signal<SqlResult | null>(RESULT);
  const host = defineController((ctx) =>
    createProviderFilter(ctx, {
      tabId: 't1',
      result,
      place,
      idle: () => idle.value,
      runs: { execute },
      ...extra
    })
  );
  const c = createTestController(host, {
    deps: { editorBuffer, toast } as never,
    props: undefined as never
  });
  return { filter: c.api, buffer, place, idle, execute, toast, editorBuffer, result, start };
}

const cell = (rowIndex: number, columnId = 'c1') => ({ operationId: 'op', columnId, rowIndex });

describe('createProviderFilter', () => {
  // The planning loads on demand (the boot budget); every case below runs with it loaded.
  beforeAll(() => loadFilterPlanner());

  it('before the planning loads, a row says so and the load starts; then it works', async () => {
    vi.resetModules();
    const fresh = await import('@renderer/features/sqlQuery/menus/providerQuery.filter');
    const result = signal<SqlResult | null>(null);
    const host = defineController((ctx) =>
      fresh.createProviderFilter(ctx, {
        tabId: 't1',
        result,
        place: signal<RunPlacement | null>(null),
        idle: () => true,
        runs: { execute: vi.fn(async () => 'ran' as const) }
      })
    );
    const toast = { info: vi.fn(), error: vi.fn(), success: vi.fn() };
    const c = createTestController(host, {
      deps: { editorBuffer: { getCode: () => STATEMENT, replaceSqlText: vi.fn() }, toast } as never,
      props: undefined as never
    });
    expect(c.api.availability(cell(0), 'filter')).toEqual({ ok: false, reason: LOADING_TEXT });
    expect(c.api.apply(cell(0), 'filter')).toBe(false);
    expect(toast.info).toHaveBeenCalledWith('Filter unavailable', { detail: LOADING_TEXT });
    await fresh.loadFilterPlanner();
    expect(c.api.availability(cell(0), 'filter')).toEqual({ ok: false, reason: GONE_TEXT });
  });

  it('Filter by This Value changes the statement in the editor and runs that range', () => {
    const m = setup();
    expect(m.filter.availability(cell(0), 'filter')).toEqual({ ok: true });
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    const next = "SELECT id, status FROM orders WHERE (total > 10) AND status = 'shipped'";
    expect(m.buffer.code).toBe(`-- top\n${next};\nSELECT 2;`);
    expect(m.execute).toHaveBeenCalledWith('t1', {
      range: { startUtf16: m.start, endUtf16: m.start + next.length, text: next }
    });
  });

  it('a NULL cell filters with IS NULL; Exclude writes IS NOT NULL; a header sorts', () => {
    const m = setup(STATEMENT);
    m.filter.apply(cell(1), 'exclude');
    expect(m.buffer.code).toBe(
      'SELECT id, status FROM orders WHERE (total > 10) AND status IS NOT NULL'
    );
    const s = setup(STATEMENT);
    s.filter.apply({ operationId: 'op', columnId: 'c0' }, 'sortDesc');
    expect(s.buffer.code).toBe(`${STATEMENT} ORDER BY id DESC`);
  });

  it('text typed above the statement: it is found once and changed there', () => {
    const m = setup(`SELECT 0;\n-- new line\n${STATEMENT}`);
    m.place.set({ ...(m.place.peek() as RunPlacement), sourceStartUtf16: 0 });
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    expect(m.buffer.code).toContain("AND status = 'shipped'");
  });

  it('refuses: no place, an Explain, a run on, a changed query, a cut value, a gone result, a long statement', () => {
    const m = setup();
    m.idle.value = false;
    expect(m.filter.availability(cell(0), 'filter')).toEqual({ ok: false, reason: RUN_ON_TEXT });
    m.idle.value = true;
    expect(m.filter.availability(cell(2), 'filter')).toEqual({
      ok: false,
      reason: CUT_FILTER_TEXT
    });
    expect(m.filter.availability({ ...cell(0), operationId: 'old' }, 'filter')).toEqual({
      ok: false,
      reason: GONE_TEXT
    });
    m.buffer.code = 'SELECT id, status FROM orders WHERE total > 99';
    expect(m.filter.availability(cell(0), 'filter')).toEqual({
      ok: false,
      reason: QUERY_CHANGED_TEXT
    });
    m.buffer.code = `${STATEMENT};\n${STATEMENT}`;
    m.place.set({ ...(m.place.peek() as RunPlacement), sourceStartUtf16: 3 });
    expect(m.filter.availability(cell(0), 'filter')).toEqual({
      ok: false,
      reason: QUERY_CHANGED_TEXT
    });
    m.place.set({ ...(m.place.peek() as RunPlacement), prefixUtf16: 8 });
    expect(m.filter.availability(cell(0), 'filter')).toEqual({ ok: false, reason: NO_PLACE_TEXT });
    m.place.set(null);
    expect(m.filter.availability(cell(0), 'filter')).toEqual({ ok: false, reason: NO_PLACE_TEXT });
    const long = setup();
    long.place.set({ ...(long.place.peek() as RunPlacement), executedText: 'x'.repeat(70_000) });
    expect(long.filter.availability(cell(0), 'filter')).toEqual({
      ok: false,
      reason: LONG_STATEMENT_TEXT
    });
  });

  it('a seam that refuses changes nothing, runs nothing and says why', () => {
    const m = setup();
    m.editorBuffer.replaceSqlText.mockImplementation(() => false);
    expect(m.filter.apply(cell(0), 'filter')).toBe(false);
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.toast.info).toHaveBeenCalledWith('Filter unavailable', { detail: QUERY_CHANGED_TEXT });
  });

  it('the statement must be whole in the editor, not the start of a longer one', () => {
    // The user typed on after the run: `> 10` became `> 100`.
    const typed = setup(`${STATEMENT}0;`);
    typed.place.set({ ...(typed.place.peek() as RunPlacement), sourceStartUtf16: 0 });
    expect(typed.filter.availability(cell(0), 'filter')).toEqual({
      ok: false,
      reason: QUERY_CHANGED_TEXT
    });
    // A comment and a `;` after it, or text before a `;`, keep it whole.
    const commented = setup(`SELECT 1;
${STATEMENT} -- note
;`);
    expect(commented.filter.availability(cell(0), 'filter')).toEqual({ ok: true });
    const prefixed = setup(`EXPLAIN ${STATEMENT}`);
    expect(prefixed.filter.availability(cell(0), 'filter')).toEqual({
      ok: false,
      reason: QUERY_CHANGED_TEXT
    });
  });
});

describe('click-to-filter writes a query parameter', () => {
  beforeAll(() => loadFilterPlanner());

  const withParameters = (code: string, saved: SqlRequest['parameters'] = []) => {
    const set = vi.fn(() => true);
    const order: string[] = [];
    const m = setup(code, {
      parameters: () => saved,
      setParameter: (...args: unknown[]) => {
        order.push('set');
        return set(...(args as []));
      }
    });
    m.execute.mockImplementation(async () => {
      order.push('run');
      return 'ran' as const;
    });
    return { ...m, set, order };
  };

  it('adds the next $n, fills the strip with the exact value, then runs', () => {
    const m = withParameters(STATEMENT);
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    expect(m.buffer.code).toBe('SELECT id, status FROM orders WHERE (total > 10) AND status = $1');
    expect(m.set).toHaveBeenCalledWith('1', 'shipped', m.buffer.code);
    expect(m.order).toEqual(['set', 'run']);
  });

  it("takes the statement's next number; Exclude writes <>", () => {
    const text = 'SELECT id, status FROM orders WHERE total > $1';
    const m = withParameters(text, [{ name: '1', typeOid: null, text: '10' }]);
    m.place.set({
      ...(m.place.peek() as RunPlacement),
      executedText: text,
      sourceStartUtf16: 0,
      sourceEndUtf16: text.length
    });
    expect(m.filter.apply(cell(0), 'exclude')).toBe(true);
    expect(m.buffer.code).toBe(`SELECT id, status FROM orders WHERE (total > $1) AND status <> $2`);
    expect(m.set).toHaveBeenCalledWith('2', 'shipped', m.buffer.code);
  });

  it('writes the literal when the number belongs to another statement, and for NULL', () => {
    const m = withParameters(`${STATEMENT};\nSELECT $1;`);
    m.place.set({ ...(m.place.peek() as RunPlacement), sourceStartUtf16: 0 });
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    expect(m.buffer.code).toContain("status = 'shipped'");
    expect(m.set).not.toHaveBeenCalled();
    const n = withParameters(STATEMENT);
    n.filter.apply(cell(1), 'filter');
    expect(n.buffer.code).toContain('status IS NULL');
    expect(n.set).not.toHaveBeenCalled();
  });

  it('a value the strip refuses gets the literal; the run binds no older value', () => {
    const m = withParameters(STATEMENT);
    m.set.mockReturnValue(false);
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    expect(m.set).toHaveBeenCalledTimes(1);
    expect(m.buffer.code).toContain("status = 'shipped'");
    expect(m.buffer.code).not.toContain('$1');
    expect(m.order).toEqual(['set', 'run']);
  });

  it('a statement at $100 takes the literal: $101 takes no value', () => {
    const numbers = Array.from({ length: 100 }, (_, i) => `$${i + 1}`).join(', ');
    const text = `SELECT id, status FROM orders WHERE total IN (${numbers})`;
    const m = withParameters(text);
    m.place.set({
      ...(m.place.peek() as RunPlacement),
      executedText: text,
      sourceStartUtf16: 0,
      sourceEndUtf16: text.length
    });
    expect(m.filter.apply(cell(0), 'filter')).toBe(true);
    expect(m.buffer.code).toContain("status = 'shipped'");
    expect(m.buffer.code).not.toContain('$101');
    expect(m.set).not.toHaveBeenCalled();
  });

  it('ClickHouse: {name:Type} from the column, made unique while the draft uses it', () => {
    const text = 'SELECT id, status FROM orders WHERE id > {id:UInt64}';
    const m = withParameters(text, [{ name: 'id', typeOid: null, text: '0' }]);
    m.result.set({
      ...RESULT,
      providerId: 'clickhouse',
      payload: {
        ...(RESULT.payload as object),
        columns: [
          { ...col(0, 'id', 'integer', 'UInt64'), format: 'clickhouse-text' },
          { ...col(1, 'status', 'text', 'LowCardinality(String)'), format: 'clickhouse-text' }
        ]
      }
    } as SqlResult);
    m.place.set({
      ...(m.place.peek() as RunPlacement),
      executedText: text,
      sourceStartUtf16: 0,
      sourceEndUtf16: text.length
    });
    expect(m.filter.apply(cell(0, 'c0'), 'filter')).toBe(true);
    expect(m.buffer.code).toBe(
      'SELECT id, status FROM orders WHERE (id > {id:UInt64}) AND id = {id_2:UInt64}'
    );
    expect(m.set).toHaveBeenCalledWith('id_2', '1', m.buffer.code);
  });

  describe('SQLite: a placeholder SQLite names, so the strip takes the value', () => {
    const sqlite = (m: ReturnType<typeof withParameters>, text: string) => {
      m.result.set({
        ...RESULT,
        providerId: 'sqlite',
        payload: {
          ...(RESULT.payload as object),
          columns: [
            { ...col(0, 'id', 'integer', 'INTEGER'), format: 'sqlite-text' },
            { ...col(1, 'status', 'text', 'TEXT'), format: 'sqlite-text' }
          ]
        }
      } as SqlResult);
      m.place.set({
        ...(m.place.peek() as RunPlacement),
        executedText: text,
        sourceStartUtf16: 0,
        sourceEndUtf16: text.length
      });
    };

    it('a statement with no numbered place takes :column, made unique while the draft uses it', () => {
      const text = 'SELECT id, status FROM orders WHERE status <> :status';
      const m = withParameters(text, [{ name: ':status', typeOid: null, text: 'new' }]);
      sqlite(m, text);
      expect(m.filter.apply(cell(0), 'filter')).toBe(true);
      expect(m.buffer.code).toBe(
        'SELECT id, status FROM orders WHERE (status <> :status) AND status = :status_2'
      );
      expect(m.set).toHaveBeenCalledWith(':status_2', 'shipped', m.buffer.code);
      const n = withParameters(STATEMENT);
      sqlite(n, STATEMENT);
      expect(n.filter.apply(cell(0, 'c0'), 'filter')).toBe(true);
      expect(n.buffer.code).toBe('SELECT id, status FROM orders WHERE (total > 10) AND id = :id');
      expect(n.set).toHaveBeenCalledWith(':id', '1', n.buffer.code);
    });

    it('a statement that numbers its places takes the next ?n; a bare ? writes the literal', () => {
      const text = 'SELECT id, status FROM orders WHERE total > ?1';
      const m = withParameters(text, [{ name: '?1', typeOid: null, text: '10' }]);
      sqlite(m, text);
      expect(m.filter.apply(cell(0), 'exclude')).toBe(true);
      expect(m.buffer.code).toBe(
        'SELECT id, status FROM orders WHERE (total > ?1) AND status <> ?2'
      );
      expect(m.set).toHaveBeenCalledWith('?2', 'shipped', m.buffer.code);
      const bare = 'SELECT id, status FROM orders WHERE total > ?';
      const b = withParameters(bare, [{ name: '?1', typeOid: null, text: '10' }]);
      sqlite(b, bare);
      expect(b.filter.apply(cell(0), 'filter')).toBe(true);
      expect(b.buffer.code).toContain("status = 'shipped'");
      expect(b.set).not.toHaveBeenCalled();
    });
  });
});
