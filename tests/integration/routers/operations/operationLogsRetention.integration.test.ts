import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as schema from '@sidecar/platform/storage/schema';
import { logThroughOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The operation log is the only unbounded-by-nature table in the app — every query, export and
 * import appends a row, and `queryResponse` can carry a whole result set. Two settings keep it
 * from eating the disk, and `operationLogs.integration.test.ts` covers neither: the retention limit (how many
 * rows survive) and the response-storage config (how much of each response is kept).
 *
 * Retention is enforced at EVERY end of a log row (`OperationLogsService.finish` →
 * `cleanupOldEntries`), so a mistake here is not a one-off — it compounds on every logged
 * operation.
 */
describe('operationLogs retention and response storage', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('operation-logs-retention');
  });

  afterEach(() => app.cleanup());

  /**
   * Writes through the log OWNER, not straight into SQLite, because retention runs when a row ends
   * — a direct row insert would bypass the very thing under test. `createdAt` is explicit and
   * spaced by seconds; see the tie note in the pruning tests.
   */
  async function logViaModel(overrides: { createdAt?: Date; queryResponse?: unknown } = {}) {
    return logThroughOwner(app.operationLogsModel.owner, app.sqlite, {
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
      ...(overrides.queryResponse === undefined ? {} : { response: overrides.queryResponse })
    });
  }

  function rowCount(): number {
    const rows = app.db.select({ id: schema.operationLogs.id }).from(schema.operationLogs).all();
    return rows.length;
  }

  describe('the retention limit', () => {
    it('defaults to 500 with no ui_state row at all', async () => {
      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(500);
    });

    it('round-trips a limit through the router', async () => {
      await app.caller.operationLogs.setRetentionLimit(42);

      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(42);
    });

    it('accepts -1 as unlimited', async () => {
      await app.caller.operationLogs.setRetentionLimit(-1);

      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(-1);
    });

    it('rejects a limit below -1', async () => {
      await rejection(app.caller.operationLogs.setRetentionLimit(-2));
    });

    it('rejects a limit above the 10000 ceiling', async () => {
      await rejection(app.caller.operationLogs.setRetentionLimit(10_001));
    });

    it('accepts the boundary values', async () => {
      await app.caller.operationLogs.setRetentionLimit(10_000);
      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(10_000);
    });

    /**
     * REGRESSION GUARD. 0 is refused: the falsy default in `getRetentionLimit` would read it back
     * as 500 forever, and the other reading, "keep nothing", is `LIMIT 0`: every log deleted on
     * every insert. No UI offers it (`RETENTION_OPTIONS` runs 100…5000 plus Unlimited), so the
     * schema refuses it rather than honouring something destructive nobody asked for.
     */
    it('rejects 0 rather than accepting a value it cannot represent', async () => {
      await rejection(app.caller.operationLogs.setRetentionLimit(0));

      // Nothing was written, so the default still stands.
      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(500);
    });

    it('points at -1 in the refusal message', async () => {
      const err = await app.caller.operationLogs.setRetentionLimit(0).catch((e) => e);

      expect(String(err.message)).toContain('-1');
    });

    /**
     * REGRESSION GUARD for a worse one. `cleanupOldEntries` interpolates the limit straight into
     * `... LIMIT ${limit}`, and SQLite rejects a fractional LIMIT with "datatype mismatch". The
     * old `z.number()` accepted `3.5`, and `setRetentionLimit` writes the row BEFORE running the
     * cleanup that throws on it — so one bad call left every later log write failing
     * too, permanently, until the setting was changed back.
     */
    it('rejects a fractional limit, which SQLite cannot use as a LIMIT', async () => {
      await rejection(app.caller.operationLogs.setRetentionLimit(3.5));
    });

    it('leaves logging working after a rejected fractional limit', async () => {
      await app.caller.operationLogs.setRetentionLimit(3.5).catch(() => {});

      // The write never happened, so the stored limit is untouched and inserts still succeed.
      expect(await app.caller.operationLogs.getRetentionLimit()).toBe(500);
      await expect(logViaModel()).resolves.toBeDefined();
      expect(rowCount()).toBe(1);
    });

    it('still accepts whole numbers either side of the rejected ones', async () => {
      for (const limit of [-1, 1, 100, 10_000]) {
        await app.caller.operationLogs.setRetentionLimit(limit);
        expect(await app.caller.operationLogs.getRetentionLimit()).toBe(limit);
      }
    });
  });

  describe('pruning on insert', () => {
    /**
     * `cleanupOldEntries` orders by `createdAt DESC LIMIT n`, and drizzle stores that column in
     * WHOLE SECONDS — so rows written in the same second all tie and which ones survive is
     * whatever SQLite returns. Every test here spaces `createdAt` by a second or more so the
     * ordering is the one being asserted rather than an accident. (The tie itself is filed; see
     * the last test in this block.)
     */
    async function logAt(secondsAgo: number) {
      // Returns the row's log ID: the owner mints it, so the returned ID is the only handle on
      // the row.
      return logViaModel({ createdAt: new Date(Date.now() - secondsAgo * 1000) });
    }

    it('prunes down to the limit as rows are inserted', async () => {
      await app.caller.operationLogs.setRetentionLimit(3);

      for (let i = 6; i >= 1; i--) await logAt(i);

      expect(rowCount()).toBe(3);
    });

    it('keeps the newest rows and drops the oldest', async () => {
      await app.caller.operationLogs.setRetentionLimit(2);

      const oldest = await logAt(5);
      const middle = await logAt(3);
      const newest = await logAt(1);

      const survivors = new Set(
        app.db
          .select({ id: schema.operationLogs.id })
          .from(schema.operationLogs)
          .all()
          .map((r) => r.id)
      );
      expect(survivors.has(newest.id)).toBe(true);
      expect(survivors.has(middle.id)).toBe(true);
      expect(survivors.has(oldest.id)).toBe(false);
    });

    /** A row inserted while already at the limit evicts one rather than growing the table. */
    it('holds steady at the limit across many inserts', async () => {
      await app.caller.operationLogs.setRetentionLimit(4);

      for (let i = 20; i >= 1; i--) {
        await logAt(i);
        expect(rowCount()).toBeLessThanOrEqual(4);
      }

      expect(rowCount()).toBe(4);
    });

    it('prunes nothing when the limit is -1', async () => {
      await app.caller.operationLogs.setRetentionLimit(-1);

      for (let i = 10; i >= 1; i--) await logAt(i);

      expect(rowCount()).toBe(10);
    });

    /**
     * Lowering the limit applies immediately — `setRetentionLimit` calls `cleanupOldEntries`
     * itself rather than waiting for the next logged operation.
     */
    it('applies a lowered limit right away, without a new insert', async () => {
      await app.caller.operationLogs.setRetentionLimit(-1);
      for (let i = 10; i >= 1; i--) await logAt(i);
      expect(rowCount()).toBe(10);

      await app.caller.operationLogs.setRetentionLimit(3);

      expect(rowCount()).toBe(3);
    });

    it('does not resurrect rows when the limit is raised again', async () => {
      await app.caller.operationLogs.setRetentionLimit(2);
      for (let i = 5; i >= 1; i--) await logAt(i);
      expect(rowCount()).toBe(2);

      await app.caller.operationLogs.setRetentionLimit(100);

      expect(rowCount()).toBe(2);
    });

    /**
     * `created_at` is a whole-second column, so a burst of logged operations inside one second
     * — entirely normal for a script running queries in a loop, or an import logging per batch
     * — gives `ORDER BY createdAt DESC` nothing to order by, and which rows survived was
     * SQLite's choice rather than "the newest n". `rowid DESC` is the tiebreak; it is monotonic
     * per insert and needs no schema change (fixed 2026-08-19).
     */
    it('keeps the LAST n written when a whole burst lands in one second', async () => {
      await app.caller.operationLogs.setRetentionLimit(3);
      const sameInstant = new Date();

      const inserted: string[] = [];
      for (let i = 0; i < 8; i++) {
        const created = await logViaModel({ createdAt: sameInstant });
        inserted.push(created.id);
      }

      const survivors = app.db
        .select({ id: schema.operationLogs.id })
        .from(schema.operationLogs)
        .all()
        .map((r) => r.id);

      expect(survivors).toHaveLength(3);
      // The three most recently written, in insertion order — not an arbitrary three.
      expect(survivors.sort()).toEqual(inserted.slice(-3).sort());
    });
  });

  describe('the response storage config', () => {
    it('defaults to stripped at 10 KB', async () => {
      expect(await app.caller.operationLogs.getResponseStorageConfig()).toEqual({
        mode: 'stripped',
        maxSizeKb: 10
      });
    });

    it('round-trips a config through the router', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 250 });

      expect(await app.caller.operationLogs.getResponseStorageConfig()).toEqual({
        mode: 'full',
        maxSizeKb: 250
      });
    });

    it('accepts every declared mode', async () => {
      for (const mode of ['none', 'stripped', 'full'] as const) {
        await app.caller.operationLogs.setResponseStorageConfig({ mode, maxSizeKb: 10 });
        expect((await app.caller.operationLogs.getResponseStorageConfig()).mode).toBe(mode);
      }
    });

    it('rejects a mode outside the enum', async () => {
      await rejection(
        // @ts-expect-error — deliberately driving the schema with an invalid mode
        app.caller.operationLogs.setResponseStorageConfig({ mode: 'everything', maxSizeKb: 10 })
      );
    });

    /**
     * `maxSizeKb` is floored at 1 by the schema, which is what keeps the `|| 10` fallback in
     * `getResponseStorageConfig` from being reachable the way the retention `|| 500` is. Pinned
     * so the two stay distinguishable: the same latent coercion, closed off in one place and
     * open in the other.
     */
    it('rejects a zero or negative size, so the falsy-default is unreachable here', async () => {
      await rejection(
        app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 0 })
      );
      await rejection(
        app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: -1 })
      );
    });

    it('rejects a size above the 1000 KB ceiling', async () => {
      await rejection(
        app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 1001 })
      );
    });
  });

  describe('response truncation on write', () => {
    /** The repository's hard cap: an oversized response is replaced by a size marker. */
    it('replaces a response larger than the configured cap', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 1 });

      const created = await logViaModel({
        queryResponse: { blob: 'x'.repeat(5000) }
      });

      const stored = await app.caller.operationLogs.getActivity({ logId: created.id });
      expect(stored.response).toMatchObject({ _truncated: true });
      expect((stored.response as { _originalSize: number })._originalSize).toBeGreaterThan(1024);
    });

    it('stores a response that fits under the cap verbatim', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 100 });

      const created = await logViaModel({ queryResponse: { hello: 'world' } });

      const stored = await app.caller.operationLogs.getActivity({ logId: created.id });
      expect(stored.response).toEqual({ hello: 'world' });
    });

    /**
     * The cap is enforced in the REPOSITORY and the mode in the MODEL
     * (`operationLogsModel.prepareQueryResponse`), so a producer that writes a response without
     * going through `prepareQueryResponse` stores it whatever the mode says. Pinned as the
     * boundary it is: `mode: 'none'` is a filter callers opt into, not something the owner's
     * `finish` enforces.
     */
    it('still stores a response written directly under mode "none"', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'none', maxSizeKb: 100 });

      const created = await logViaModel({ queryResponse: { hello: 'world' } });

      const stored = await app.caller.operationLogs.getActivity({ logId: created.id });
      expect(stored.response).toEqual({ hello: 'world' });
    });

    it('drops the response when the caller routes it through prepareQueryResponse', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'none', maxSizeKb: 100 });

      const prepared = await app.operationLogsModel.prepareQueryResponse({ hello: 'world' });

      expect(prepared).toBeUndefined();
    });
  });

  describe('storageSize', () => {
    it('is zero for an empty log', async () => {
      expect(await app.caller.operationLogs.storageSize()).toBe(0);
    });

    it('grows as rows are added', async () => {
      await app.caller.operationLogs.setResponseStorageConfig({ mode: 'full', maxSizeKb: 1000 });
      const before = await app.caller.operationLogs.storageSize();

      await logViaModel({ queryResponse: { blob: 'x'.repeat(2000) } });

      expect(await app.caller.operationLogs.storageSize()).toBeGreaterThan(before);
    });

    it('returns to zero after a clear', async () => {
      await logViaModel();
      await app.caller.operationLogs.clear();

      expect(await app.caller.operationLogs.storageSize()).toBe(0);
    });
  });
});
