import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  ARGS_FULL_MAX_BYTES,
  ARGS_SUMMARY_MAX_BYTES,
  MCP_ACTIVITY_RETENTION,
  MCPActivityRepository,
  STALE_PENDING_TEXT
} from '@sidecar/mcp/activity/mcpActivityRepository';
import type { NewMCPActivityRow } from '@sidecar/platform/storage/schema';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The audit trail against a real SQLite file. Three things here are not obvious from the code:
 * the `argsFull` split between `list` and `getById` (a 50-row feed must not carry 50 argument
 * blobs), the 32KB cap on that blob, and the retention tiebreak, which is the one a burst of
 * tool calls inside a single second actually exercises.
 */

const { db, sqlite, path } = createTestDatabase('mcp-activity-repo');
const repository = new MCPActivityRepository(db);

/** Epoch MS, not a Date: this table's `created_at` is millisecond-granular (see schema.ts). */
const AT = Date.parse('2026-08-25T12:00:00.000Z');

const row = (over: Partial<NewMCPActivityRow> = {}): Omit<NewMCPActivityRow, 'id'> => ({
  type: 'tool_call',
  toolName: 'query_execute',
  outcome: 'success',
  createdAt: AT,
  ...over
});

beforeEach(() => {
  sqlite.exec('DELETE FROM mcp_activity');
  sqlite.exec('DELETE FROM connections');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('MCPActivityRepository', () => {
  describe('create and read back', () => {
    it('round-trips every field', async () => {
      const created = await repository.create(
        row({
          type: 'tool_call',
          toolName: 'mongodb_database_copy',
          sessionId: 's1',
          riskClass: 'destructive',
          connectionId: 'c1',
          connectionName: 'Prod',
          dbName: 'shop',
          argsSummary: { sourceDbName: 'shop' },
          argsFull: { sourceDbName: 'shop', filter: { a: 1 } },
          outcome: 'error',
          error: 'boom',
          approvalDecision: 'approved',
          approvalDecidedAt: 1_700_000_000_123,
          approvalLatencyMs: 4200,
          durationMs: 17,
          operationLogId: 'log-1',
          tabId: 'tab-1'
        })
      );

      const stored = await repository.getById(created.id);

      expect(stored).toBeDefined();
      expect(stored?.toolName).toBe('mongodb_database_copy');
      expect(stored?.riskClass).toBe('destructive');
      expect(stored?.outcome).toBe('error');
      expect(stored?.error).toBe('boom');
      expect(stored?.approvalDecision).toBe('approved');
      // Epoch ms, not a whole-second timestamp: the latency beside it is measured in ms.
      expect(stored?.approvalDecidedAt).toBe(1_700_000_000_123);
      expect(stored?.approvalLatencyMs).toBe(4200);
      expect(stored?.operationLogId).toBe('log-1');
      expect(stored?.tabId).toBe('tab-1');
      expect(stored?.argsFull).toEqual({ sourceDbName: 'shop', filter: { a: 1 } });
    });

    it('gives every row its own id', async () => {
      const a = await repository.create(row());
      const b = await repository.create(row());

      expect(a.id).not.toBe(b.id);
    });

    it('resolves the connection name from the connections table', async () => {
      sqlite.exec(
        "INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at) VALUES ('c1', 'Prod', 'mongodb://localhost:27017', 0, 1, 1)"
      );

      const created = await repository.create(row({ connectionId: 'c1' }));

      expect(created.connectionName).toBe('Prod');
    });

    /**
     * "The connection you named does not exist" is one of the calls this table most needs to
     * record, which is why `connection_id` carries no foreign key.
     */
    it('records a call against a connection that does not exist', async () => {
      const created = await repository.create(row({ connectionId: 'gone' }));

      expect(created.connectionId).toBe('gone');
      expect(created.connectionName).toBeNull();
    });

    it('replaces an oversized argsFull with a truncation marker', async () => {
      const big = { blob: 'x'.repeat(ARGS_FULL_MAX_BYTES + 1000) };

      const created = await repository.create(row({ argsFull: big }));

      const stored = await repository.getById(created.id);
      expect(stored?.argsFull).toEqual({
        _truncated: true,
        _originalSize: JSON.stringify(big).length
      });
    });

    it('keeps an argsFull that fits', async () => {
      const created = await repository.create(row({ argsFull: { a: 1 } }));

      expect((await repository.getById(created.id))?.argsFull).toEqual({ a: 1 });
    });

    /**
     * The summary is written for EVERY call, opt-in or not, so it needs a bound of its own.
     * `mcpArgsSummary` caps each value it keeps, and this catches the row that passes every
     * per-value cap by having hundreds of them.
     */
    it('replaces an oversized argsSummary with a truncation marker', async () => {
      const wide: Record<string, string> = {};
      for (let i = 0; i < 2000; i++) wide[`key_${i}`] = 'x'.repeat(20);

      const created = await repository.create(row({ argsSummary: wide }));

      expect((await repository.getById(created.id))?.argsSummary).toEqual({
        _truncated: true,
        _originalSize: JSON.stringify(wide).length
      });
    });

    it('keeps an argsSummary that fits', async () => {
      const created = await repository.create(row({ argsSummary: { dbName: 'shop' } }));

      expect((await repository.getById(created.id))?.argsSummary).toEqual({ dbName: 'shop' });
      expect(JSON.stringify({ dbName: 'shop' }).length).toBeLessThan(ARGS_SUMMARY_MAX_BYTES);
    });

    it('stamps created_at in milliseconds, not whole seconds', async () => {
      const before = Date.now();

      const created = await repository.create({ type: 'tool_call', outcome: 'success' });

      expect(created.createdAt).toBeGreaterThanOrEqual(before);
      expect(created.createdAt).toBeLessThanOrEqual(Date.now());
      // A whole-second column would land on a multiple of 1000 far more often than 1 in 1000.
      expect(Number.isInteger(created.createdAt)).toBe(true);
    });
  });

  describe('list', () => {
    it('excludes argsFull, which getById includes', async () => {
      const created = await repository.create(row({ argsFull: { secretless: true } }));

      const [listed] = await repository.list();

      expect(listed?.id).toBe(created.id);
      expect((listed as { argsFull?: unknown }).argsFull).toBeUndefined();
      expect((await repository.getById(created.id))?.argsFull).toEqual({ secretless: true });
    });

    it('orders newest first', async () => {
      await repository.create(row({ toolName: 'first', createdAt: 1000 }));
      await repository.create(row({ toolName: 'second', createdAt: 2000 }));

      expect((await repository.list()).map((r) => r.toolName)).toEqual(['second', 'first']);
    });

    it('honours limit and offset', async () => {
      for (const n of [1, 2, 3]) {
        await repository.create(row({ toolName: `t${n}`, createdAt: n * 1000 }));
      }

      expect((await repository.list({ limit: 2 })).map((r) => r.toolName)).toEqual(['t3', 't2']);
      expect((await repository.list({ limit: 2, offset: 2 })).map((r) => r.toolName)).toEqual([
        't1'
      ]);
    });
  });

  describe('filters', () => {
    beforeEach(async () => {
      await repository.create(
        row({
          type: 'session_init',
          toolName: undefined,
          sessionId: 's1',
          outcome: 'success',
          createdAt: Date.parse('2026-08-01T00:00:00.000Z')
        })
      );
      await repository.create(
        row({
          toolName: 'query_execute',
          sessionId: 's1',
          riskClass: 'destructive',
          connectionId: 'c1',
          connectionName: 'Prod',
          dbName: 'shop',
          outcome: 'rejected',
          argsSummary: { code: 'db.orders.drop()' },
          operationLogId: 'log-7',
          createdAt: Date.parse('2026-08-10T00:00:00.000Z')
        })
      );
      await repository.create(
        row({
          toolName: 'profile_list',
          sessionId: 's2',
          riskClass: 'read',
          connectionId: 'c2',
          connectionName: 'Staging',
          outcome: 'denied_scope',
          error: 'Out of MCP scope',
          createdAt: Date.parse('2026-08-20T00:00:00.000Z')
        })
      );
    });

    const names = async (filter: Parameters<typeof repository.list>[0]) =>
      (await repository.list(filter)).map((r) => r.toolName ?? '(session)');

    it('filters by type', async () => {
      expect(await names({ type: 'session_init' })).toEqual(['(session)']);
    });

    it('filters by tool name exactly', async () => {
      expect(await names({ toolName: 'query_execute' })).toEqual(['query_execute']);
    });

    it('filters by outcome', async () => {
      expect(await names({ outcome: 'denied_scope' })).toEqual(['profile_list']);
    });

    it('filters by risk class', async () => {
      expect(await names({ riskClass: 'destructive' })).toEqual(['query_execute']);
    });

    it('filters by connection', async () => {
      expect(await names({ connectionId: 'c2' })).toEqual(['profile_list']);
    });

    it('filters by session', async () => {
      expect(await names({ sessionId: 's1' })).toEqual(['query_execute', '(session)']);
    });

    // The Logs modal's "View in AI Activity": the audit row stores the log's id, not the reverse.
    it('finds the call that produced an operation log', async () => {
      expect(await names({ operationLogId: 'log-7' })).toEqual(['query_execute']);
      expect(await names({ operationLogId: 'log-gone' })).toEqual([]);
    });

    it('filters by date range', async () => {
      expect(
        await names({
          startDate: new Date('2026-08-05T00:00:00.000Z'),
          endDate: new Date('2026-08-15T00:00:00.000Z')
        })
      ).toEqual(['query_execute']);
    });

    describe('searchQuery', () => {
      it('matches the tool name', async () => {
        expect(await names({ searchQuery: 'execute' })).toEqual(['query_execute']);
      });

      it('matches the connection name', async () => {
        expect(await names({ searchQuery: 'Staging' })).toEqual(['profile_list']);
      });

      it('matches the database name', async () => {
        expect(await names({ searchQuery: 'shop' })).toEqual(['query_execute']);
      });

      it('matches the error text', async () => {
        expect(await names({ searchQuery: 'Out of MCP' })).toEqual(['profile_list']);
      });

      /** The summary is JSON text, so the code kept verbatim inside it is searchable. */
      it('matches inside the argument summary', async () => {
        expect(await names({ searchQuery: 'orders.drop' })).toEqual(['query_execute']);
      });
    });

    it('counts what the same filter lists', async () => {
      expect(await repository.count()).toBe(3);
      expect(await repository.count({ sessionId: 's1' })).toBe(2);
    });

    it('lists every tool mentioned, sorted, ignoring the tool filter itself', async () => {
      expect(await repository.distinctTools()).toEqual(['profile_list', 'query_execute']);
      expect(await repository.distinctTools({ toolName: 'query_execute' })).toEqual([
        'profile_list',
        'query_execute'
      ]);
      expect(await repository.distinctTools({ sessionId: 's2' })).toEqual(['profile_list']);
    });
  });

  describe('update', () => {
    it('settles a pending row and leaves the rest alone', async () => {
      const created = await repository.create(
        row({ outcome: 'pending', toolName: 'mongodb_database_copy', sessionId: 's9' })
      );

      await repository.update(created.id, {
        outcome: 'success',
        approvalDecision: 'approved',
        approvalDecidedAt: 1_700_000_000_000,
        approvalLatencyMs: 8000,
        durationMs: 45
      });

      const stored = await repository.getById(created.id);
      expect(stored?.outcome).toBe('success');
      expect(stored?.approvalDecision).toBe('approved');
      expect(stored?.approvalLatencyMs).toBe(8000);
      // Untouched by the patch: drizzle omits `undefined` from `.set()`.
      expect(stored?.toolName).toBe('mongodb_database_copy');
      expect(stored?.sessionId).toBe('s9');
    });

    it('does nothing for an id that is gone', async () => {
      await repository.update('missing', { outcome: 'success' });

      expect(await repository.count()).toBe(0);
    });
  });

  describe('retention', () => {
    /**
     * The burst case, and the reason `rowid DESC` is in the delete. Drizzle stores `created_at`
     * in whole seconds; an AI client makes tens of calls inside one, so without the tiebreak the
     * thousand rows kept are SQLite's choice rather than the newest thousand.
     */
    it('keeps the newest 1000 by insertion order when the timestamps all tie', async () => {
      const sameSecond = Date.parse('2026-08-25T09:00:00.000Z');
      const total = MCP_ACTIVITY_RETENTION + 5;

      for (let i = 0; i < total; i++) {
        await repository.create(row({ toolName: `call_${i}`, createdAt: sameSecond }));
      }

      expect(await repository.count()).toBe(MCP_ACTIVITY_RETENTION);

      const survivors = new Set((await repository.list({ limit: 2000 })).map((r) => r.toolName));
      // The five oldest went; the newest and the first survivor are both still here.
      for (let i = 0; i < 5; i++) expect(survivors.has(`call_${i}`)).toBe(false);
      expect(survivors.has('call_5')).toBe(true);
      expect(survivors.has(`call_${total - 1}`)).toBe(true);
    }, 60_000);

    /**
     * A pending row is an approval a human has not answered yet, and `resolve()` settles it BY
     * ID. Evicted, that update matches nothing and the decision is recorded nowhere, so the
     * sweep steps over pending rows however old they are.
     */
    it('never evicts a pending row, however far past the cap it falls', async () => {
      const oldest = await repository.create(
        row({ toolName: 'awaiting_approval', outcome: 'pending', createdAt: 1 })
      );

      for (let i = 0; i < MCP_ACTIVITY_RETENTION + 5; i++) {
        await repository.create(row({ toolName: `call_${i}`, createdAt: 1000 + i }));
      }

      expect(await repository.getById(oldest.id)).toBeDefined();
      // And the settle still lands.
      await repository.update(oldest.id, { outcome: 'success' });
      expect((await repository.getById(oldest.id))?.outcome).toBe('success');
    }, 60_000);
  });

  describe('housekeeping', () => {
    it('clears everything', async () => {
      await repository.create(row());
      await repository.clear();

      expect(await repository.count()).toBe(0);
    });

    it('reports a non-zero storage size once there are rows', async () => {
      expect(await repository.getStorageSize()).toBe(0);

      await repository.create(row({ argsFull: { a: 'x'.repeat(500) } }));

      expect(await repository.getStorageSize()).toBeGreaterThan(500);
    });
  });
});

describe('the identity columns and the startup settle', () => {
  it('stores the operation and the submitted digest, and reads them back', async () => {
    const created = await repository.create(
      row({ outcome: 'pending', operationId: 'gen.op-1', submittedDigest: 'sub-1' })
    );
    await repository.update(created.id, { executedDigest: 'exec-1', modifiedByUser: true });

    expect(await repository.getById(created.id)).toMatchObject({
      operationId: 'gen.op-1',
      submittedDigest: 'sub-1',
      executedDigest: 'exec-1',
      modifiedByUser: true
    });
  });

  it('settles every pending row as expired, keeps its decision, and touches no settled row', async () => {
    const waiting = await repository.create(row({ outcome: 'pending' }));
    const running = await repository.create(
      row({ outcome: 'pending', approvalDecision: 'approved', approvalDecidedAt: AT })
    );
    const done = await repository.create(row({ outcome: 'success' }));

    expect(await repository.expireStalePending()).toBe(2);

    expect(await repository.getById(waiting.id)).toMatchObject({
      outcome: 'expired',
      error: STALE_PENDING_TEXT
    });
    expect(await repository.getById(running.id)).toMatchObject({
      outcome: 'expired',
      approvalDecision: 'approved'
    });
    expect(await repository.getById(done.id)).toMatchObject({ outcome: 'success', error: null });
    expect(await repository.expireStalePending()).toBe(0);
  });
});

/**
 * The rows keep the tool name they were written with: a 1.x row says `execute_query`, a 2.0 row
 * `query_execute`. The filter matches a tool by its family, and the tool list offers the v2 names.
 */
describe('MCPActivityRepository — v1 and v2 tool names', () => {
  beforeEach(async () => {
    await repository.create(row({ toolName: 'execute_query' }));
    await repository.create(row({ toolName: 'query_execute' }));
    await repository.create(row({ toolName: 'unpin_collection' }));
    await repository.create(row({ toolName: 'pin_set' }));
    await repository.create(row({ toolName: 'create_index' }));
  });

  const toolsOf = async (toolName: string) =>
    (await repository.list({ toolName })).map((r) => r.toolName).sort();

  it('matches a v2 tool and the v1 tools it carries', async () => {
    expect(await toolsOf('query_execute')).toEqual(['execute_query', 'query_execute']);
    expect(await toolsOf('pin_set')).toEqual(['pin_set', 'unpin_collection']);
    expect(await repository.count({ toolName: 'pin_set' })).toBe(2);
  });

  it('matches a v1 name with its v2 tool and that tool’s other sources', async () => {
    expect(await toolsOf('unpin_collection')).toEqual(['pin_set', 'unpin_collection']);
  });

  it('matches a name the map does not know by itself', async () => {
    expect(await toolsOf('create_index')).toEqual(['create_index']);
  });

  it('offers the v2 names, and a name the map does not know as it is', async () => {
    expect(await repository.distinctTools()).toEqual(['create_index', 'pin_set', 'query_execute']);
  });
});

describe('MCPActivityRepository — a v1 name of two v2 tools, and sibling sources', () => {
  beforeEach(async () => {
    await repository.create(row({ toolName: 'get_tab_result' }));
    await repository.create(row({ toolName: 'pin_collection' }));
    await repository.create(row({ toolName: 'unpin_collection' }));
  });

  it('offers `get_tab_result` as `result_get`, the last tool it carries', async () => {
    expect(await repository.distinctTools()).toEqual(['pin_set', 'result_get']);
  });

  it('matches a v1 name with the other v1 sources of its v2 tool', async () => {
    const tools = (await repository.list({ toolName: 'pin_collection' })).map((r) => r.toolName);
    expect(tools.sort()).toEqual(['pin_collection', 'unpin_collection']);
  });
});

describe('MCPActivityRepository — the operation of a row', () => {
  it('lists the operation and the edit flag of a reviewed query', async () => {
    const created = await repository.create(row({ operationId: 'G.op-1' }));
    // The claim's settle writes the flag later; here it is set on the stored row directly.
    sqlite.query('UPDATE mcp_activity SET modified_by_user = 1 WHERE id = ?').run(created.id);
    const [listed] = await repository.list();
    expect(listed).toMatchObject({ operationId: 'G.op-1', modifiedByUser: true });
  });
});
