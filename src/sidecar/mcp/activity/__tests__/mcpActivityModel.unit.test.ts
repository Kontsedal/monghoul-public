import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import type { MCPActivityEntry } from '@shared/mcp/mcpActivity';
import { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { MCPActivityModel } from '@sidecar/mcp/activity/mcpActivityModel';
import { MCPActivityRepository } from '@sidecar/mcp/activity/mcpActivityRepository';
import { subscribe } from '@sidecar/platform/eventBus';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

/**
 * The write path into the audit trail: what it stores, what it pushes, and what it does when the
 * storage underneath it fails, which must be "nothing the caller can notice". A tool that
 * worked must not report an error because an audit insert did.
 */

const { db, sqlite, path } = createTestDatabase('mcp-activity-model');
const repository = new MCPActivityRepository(db);
const settingsRepository = new MCPSettingsRepository(db, testSecretsProvider());
const settings = new MCPSettingsManager(settingsRepository);
const model = new MCPActivityModel(repository, settings);

let unsubscribes: Array<() => void>;
let pushed: AtomicEvent[];

/** Only the MCP events: the settings writes below broadcast nothing, but a stray one would. */
function captureEvents(): void {
  unsubscribes.push(
    subscribe((event) => {
      pushed.push(event as AtomicEvent);
    })
  );
}

const activityOf = (event: AtomicEvent): MCPActivityEntry =>
  (event as Extract<AtomicEvent, { type: 'mcp:activity' }>).payload.activity;

beforeEach(async () => {
  sqlite.exec('DELETE FROM mcp_activity');
  sqlite.exec('DELETE FROM mcp_settings');
  await settings.init();
  unsubscribes = [];
  pushed = [];
  captureEvents();
});

afterEach(() => {
  for (const fn of unsubscribes) fn();
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe("the engine of a workspace tool's code", () => {
  it('redacts the code by the engine given beside the args, and stores no providerId', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'workspace_update',
      args: { tabId: 'tab-1', code: 'AUTH admin hunter2' },
      engine: 'redis',
      outcome: 'success'
    });
    expect(entry?.argsSummary).toEqual({ tabId: 'tab-1', code: 'AUTH <hidden> <hidden>' });
    const unknown = await model.record({
      type: 'tool_call',
      toolName: 'workspace_update',
      args: { tabId: 'tab-1', code: 'AUTH admin hunter2' },
      engine: 'unknown',
      outcome: 'success'
    });
    expect(unknown?.argsSummary).toEqual({ tabId: 'tab-1', code: 'string(18)' });
  });
});

describe('subject names on the row', () => {
  /**
   * The audit trail's own version of the defect `toolSubjects.ts` was written for. The approval
   * CARD names its subject, but the feed would build its title from the redacted args alone, so
   * the six tools whose only argument is an opaque id would read as "Close a tab" / "Delete a
   * custom theme" in the log, over a UUID that names nothing.
   *
   * Stamped at WRITE time rather than looked up when the feed is read, because four of those six
   * destroy their subject: by the time anyone opens the log the tab is closed and the theme is
   * gone, so a read-time lookup would answer `undefined` for exactly the rows that need a name.
   */
  it('carries the resolved name into the feed title', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'theme_delete',
      args: { themeId: 'custom-mtfkcmek' },
      subject: 'Midnight Ocean',
      outcome: 'success'
    });

    expect(entry?.title).toBe("Delete custom theme 'Midnight Ocean'");
  });

  it('falls back to the indefinite copy when nothing could be resolved', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'theme_delete',
      args: { themeId: 'custom-mtfkcmek' },
      outcome: 'success'
    });

    // A row written by an older build, with no stored name, reads the same way.
    expect(entry?.title).toBe('Delete a custom theme');
  });

  it('keeps the redacted args intact beside it', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'tab_close',
      args: { tabId: 'tab-1' },
      subject: 'demo:ecommerce:orders',
      outcome: 'success'
    });

    expect(entry?.title).toBe("Close tab 'demo:ecommerce:orders'");
    expect(entry?.argsSummary).toMatchObject({ tabId: 'tab-1' });
  });

  it('ignores a blank subject rather than titling a row with an empty quote', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'tab_close',
      args: { tabId: 'tab-1' },
      subject: '   ',
      outcome: 'success'
    });

    expect(entry?.title).toBe('Close a tab');
  });
});

describe('MCPActivityModel', () => {
  describe('record', () => {
    it('stores the call and answers the stored entry', async () => {
      const entry = await model.record({
        type: 'tool_call',
        toolName: 'mongodb_database_copy',
        sessionId: 's1',
        riskClass: 'destructive',
        target: { connectionId: 'c1', dbName: 'shop', connectionName: 'Prod' },
        args: { sourceDbName: 'shop' },
        outcome: 'success',
        durationMs: 12,
        operationLogId: 'log-1',
        tabId: 'tab-1'
      });

      expect(entry).not.toBeNull();
      expect(entry?.toolName).toBe('mongodb_database_copy');
      expect(entry?.connectionName).toBe('Prod');
      expect(entry?.argsSummary).toEqual({ sourceDbName: 'shop' });
      // Epoch ms on the wire, a Date in the row.
      expect(typeof entry?.createdAt).toBe('number');
      expect(await repository.count()).toBe(1);
    });

    it('broadcasts a typed mcp:activity event carrying the entry', async () => {
      const entry = await model.record({
        type: 'tool_call',
        toolName: 'tab_get',
        outcome: 'success'
      });

      const events = pushed.filter((e) => e.type === 'mcp:activity');
      expect(events).toHaveLength(1);
      expect(activityOf(events[0]!).id).toBe(entry!.id);
      expect(activityOf(events[0]!).toolName).toBe('tab_get');
    });

    it('records a session_init row with no tool at all', async () => {
      const entry = await model.record({
        type: 'session_init',
        sessionId: 's1',
        outcome: 'success'
      });

      expect(entry?.type).toBe('session_init');
      expect(entry?.toolName).toBeUndefined();
    });

    it('carries the approval decision and its latency', async () => {
      const entry = await model.record({
        type: 'tool_call',
        toolName: 'query_execute',
        outcome: 'rejected',
        approval: { decision: 'rejected', decidedAt: 1_700_000_000_500, latencyMs: 3200 }
      });

      expect(entry?.approvalDecision).toBe('rejected');
      expect(entry?.approvalDecidedAt).toBe(1_700_000_000_500);
      expect(entry?.approvalLatencyMs).toBe(3200);
    });

    describe('the args mode is read per write, not per session', () => {
      /**
       * The setting can be flipped while a client is connected, and the next call has to honour
       * it, like the per-call read the scope guard does. Two records around one settings write
       * is the only way to see the difference.
       */
      it('switches between summary-only and full mid-stream', async () => {
        const args = { collectionName: 'orders', filter: { a: 1, b: 2 } };

        const first = await model.record({
          type: 'tool_call',
          toolName: 'mongodb_schema_analyze',
          args,
          outcome: 'success'
        });
        await settings.save({ activityArgsMode: 'full' });
        const second = await model.record({
          type: 'tool_call',
          toolName: 'mongodb_schema_analyze',
          args,
          outcome: 'success'
        });

        // Both keep the target verbatim and shape the rest. That never changes.
        expect(first?.argsSummary).toEqual({ collectionName: 'orders', filter: 'object(2 keys)' });
        expect(second?.argsSummary).toEqual({ collectionName: 'orders', filter: 'object(2 keys)' });

        // Only the second stores the blob.
        expect((await repository.getById(first!.id))?.argsFull).toBeNull();
        expect((await repository.getById(second!.id))?.argsFull).toEqual(args);

        /**
         * And only the BY-ID read hands it out. The Logs modal's detail pane is the one surface
         * that renders full arguments, so a blob stored under the consent setting and never
         * surfaced would be a privacy cost with no benefit at all; `list` still omits it,
         * because a 50-row page must not haul 50 argument blobs across the wire.
         */
        expect((await model.getById(second!.id))?.argsFull).toEqual(args);
        expect((await model.getById(first!.id))?.argsFull).toBeUndefined();
        const listed = (await model.list()).find((row) => row.id === second!.id);
        expect(listed?.argsFull).toBeUndefined();
      });
    });

    it('records nothing about arguments that were not supplied', async () => {
      const entry = await model.record({
        type: 'tool_call',
        toolName: 'workspace_get',
        outcome: 'success'
      });

      expect(entry?.argsSummary).toBeUndefined();
    });

    /**
     * Never throw at the caller. The gate wrapper records around every tool call, and a locked
     * database must not turn a successful `mongodb_database_copy` into an error the AI reports back.
     */
    it('swallows a repository failure and answers null', async () => {
      const failing = new MCPActivityModel(
        { create: async () => Promise.reject(new Error('database is locked')) } as never,
        settings
      );

      const entry = await failing.record({ type: 'tool_call', toolName: 'x', outcome: 'success' });

      expect(entry).toBeNull();
      expect(pushed.filter((e) => e.type === 'mcp:activity')).toHaveLength(0);
    });
  });

  describe('resolve', () => {
    it('settles a pending row and pushes it again under the same id', async () => {
      const pending = await model.record({
        type: 'tool_call',
        toolName: 'mongodb_database_copy',
        outcome: 'pending'
      });
      pushed.length = 0;

      const settled = await model.resolve(pending!.id, {
        outcome: 'success',
        approval: { decision: 'approved', decidedAt: 1_700_000_000_000, latencyMs: 9000 },
        durationMs: 88
      });

      expect(settled?.id).toBe(pending!.id);
      expect(settled?.outcome).toBe('success');
      expect(settled?.approvalDecision).toBe('approved');
      expect(settled?.durationMs).toBe(88);
      // One row, not two: the renderer upserts by id.
      expect(await repository.count()).toBe(1);

      const events = pushed.filter((e) => e.type === 'mcp:activity');
      expect(events).toHaveLength(1);
      expect(activityOf(events[0]!).id).toBe(pending!.id);
      expect(activityOf(events[0]!).outcome).toBe('success');
    });

    it('answers null for a row that is gone, without pushing', async () => {
      expect(await model.resolve('missing', { outcome: 'success' })).toBeNull();
      expect(pushed.filter((e) => e.type === 'mcp:activity')).toHaveLength(0);
    });

    it('swallows a repository failure', async () => {
      const failing = new MCPActivityModel(
        { update: async () => Promise.reject(new Error('database is locked')) } as never,
        settings
      );

      expect(await failing.resolve('any', { outcome: 'success' })).toBeNull();
    });
  });

  describe('reads', () => {
    it('passes through list, count, distinctTools, storage size and clear', async () => {
      await model.record({ type: 'tool_call', toolName: 'tab_get', outcome: 'success' });
      await model.record({ type: 'tool_call', toolName: 'query_execute', outcome: 'error' });

      expect((await model.list()).map((e) => e.toolName)).toEqual(['query_execute', 'tab_get']);
      expect(await model.count({ outcome: 'error' })).toBe(1);
      expect(await model.distinctTools()).toEqual(['query_execute', 'tab_get']);
      expect(await model.getStorageSize()).toBeGreaterThan(0);

      const [first] = await model.list();
      expect((await model.getById(first!.id))?.id).toBe(first!.id);

      await model.clear();
      expect(await model.count()).toBe(0);
    });
  });

  /**
   * Every row carries a sentence saying what the call DID, built at read time from the same
   * presenter registry the approval card uses, so a feed row and the card that gated it cannot
   * describe one call differently.
   *
   * Read time rather than a stored column, deliberately: a stored sentence would freeze the copy
   * at the moment of writing, so every later improvement to `toolPresenters.ts` would reach only
   * rows recorded after it.
   */
  describe('the human sentence on a row', () => {
    it('interpolates the call, not just the tool', async () => {
      await model.record({
        type: 'tool_call',
        toolName: 'query_execute',
        target: { connectionName: 'Prod-EU', dbName: 'shop' },
        outcome: 'success'
      });

      expect((await model.list())[0]?.title).toBe('Run a query on Prod-EU / shop');
    });

    /** A read never reaches an approval, so it has no presenter: the summaries cover it. */
    it('describes a read too', async () => {
      await model.record({ type: 'tool_call', toolName: 'profile_list', outcome: 'success' });

      expect((await model.list())[0]?.title).toBe('List your saved connections');
    });

    it('answers undefined for a tool nobody has written copy for', async () => {
      // The feed falls back to the raw name, which is at least an identifier you can grep.
      // `toolSummaries.unit.test.ts` is what stops this happening for a REAL tool.
      await model.record({ type: 'tool_call', toolName: 'some_new_tool', outcome: 'success' });

      expect((await model.list())[0]?.title).toBeUndefined();
    });

    it('says nothing for a session row, which names no tool', async () => {
      await model.record({ type: 'session_init', outcome: 'success' });

      expect((await model.list())[0]?.title).toBeUndefined();
    });

    /** Built from the REDACTED summary, so a row can never name a value the trail withheld. */
    it('is built from the stored summary rather than the raw arguments', async () => {
      await model.record({
        type: 'tool_call',
        toolName: 'profile_create',
        args: { name: 'Prod', uri: 'mongodb://user:hunter2@host/db' },
        outcome: 'success'
      });

      expect((await model.list())[0]?.title ?? '').not.toContain('hunter2');
    });
  });
});

describe('the request identity on the wire', () => {
  it('carries the operation and both digests from the record and the claim to the entry', async () => {
    const recorded = await model.record({
      type: 'tool_call',
      toolName: 'query_execute',
      outcome: 'pending',
      operationId: 'gen.op-1',
      submittedDigest: 'sub-1'
    });
    expect(recorded).toMatchObject({ operationId: 'gen.op-1', submittedDigest: 'sub-1' });
    expect(recorded?.executedDigest).toBeUndefined();

    const settled = await model.resolve(recorded?.id ?? '', {
      executedDigest: 'exec-1',
      modifiedByUser: false
    });
    expect(settled).toMatchObject({
      operationId: 'gen.op-1',
      submittedDigest: 'sub-1',
      executedDigest: 'exec-1',
      modifiedByUser: false
    });
  });

  it('leaves the four fields absent on a call with no operation', async () => {
    const entry = await model.record({
      type: 'tool_call',
      toolName: 'theme_list',
      outcome: 'success'
    });
    for (const key of ['operationId', 'submittedDigest', 'executedDigest', 'modifiedByUser']) {
      expect(entry && key in entry && entry[key as keyof typeof entry] !== undefined).toBe(false);
    }
  });
});
