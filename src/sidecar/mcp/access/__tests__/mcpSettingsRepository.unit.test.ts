/**
 * The `scope` column against a real SQLite file — the JSON blob is the one part of
 * the MCP settings the Drizzle definition, the raw DDL and the repository all have
 * to agree on, and a missing piece there loses the allowlist silently (`db-guide.md`).
 */
import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { runStages } from '@sidecar/platform/storage/migrationLedger';
import { v1BaselineStage } from '@sidecar/platform/storage/stages/v1Baseline';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';

const { db, sqlite, path } = createTestDatabase('mcp-settings-repo');
const repository = new MCPSettingsRepository(db, testSecretsProvider());

beforeEach(() => {
  sqlite.exec('DELETE FROM mcp_settings');
  sqlite.exec('DELETE FROM migration_ledger');
});

/** The `v1-baseline` stage through the runner, as the first v2 launch of a v1 store runs it. */
const runBaseline = () =>
  runStages(sqlite, {
    stages: [v1BaselineStage],
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('MCPSettingsRepository — the access scope column', () => {
  it('defaults to unrestricted before any row exists', async () => {
    expect((await repository.get()).scope).toEqual({ mode: 'all', connections: [] });
  });

  /**
   * Review mode is the only control that puts a human between a model's query and the database, so
   * it starts ON: for a fresh row AND for the row `init()` writes on first launch. An install that
   * already stored `false` keeps it, which the next case pins.
   */
  it('defaults review mode ON for a fresh install', async () => {
    expect((await repository.get()).reviewModeEnabled).toBe(true);

    await repository.save({ token: 'tok' });

    expect((await repository.get()).reviewModeEnabled).toBe(true);
  });

  it('leaves a stored choice alone, in both directions', async () => {
    await repository.save({ token: 'tok', reviewModeEnabled: false });
    expect((await repository.get()).reviewModeEnabled).toBe(false);

    // And a later unrelated write does not quietly re-apply the default over it.
    await repository.save({ port: 27321 });
    expect((await repository.get()).reviewModeEnabled).toBe(false);
  });

  it('round-trips an allowlist through the insert path', async () => {
    await repository.save({
      token: 'tok',
      scope: {
        mode: 'selected',
        connections: [
          { connectionId: 'c1', databases: ['shop'] },
          { connectionId: 'c2', databases: null }
        ]
      }
    });

    expect((await repository.get()).scope).toEqual({
      mode: 'selected',
      connections: [
        { connectionId: 'c1', databases: ['shop'] },
        { connectionId: 'c2', databases: null }
      ]
    });
  });

  it('keeps the scope when another setting is saved on its own', async () => {
    await repository.save({ scope: { mode: 'selected', connections: [{ connectionId: 'c1' }] } });
    await repository.save({ port: 27400 });

    const stored = await repository.get();
    expect(stored.port).toBe(27400);
    expect(stored.scope).toEqual({
      mode: 'selected',
      connections: [{ connectionId: 'c1', databases: null }]
    });
  });

  /**
   * The two halves of the absent case.
   *
   * A row from before the v1.8.2 column reads NULL, and so does one whose JSON is syntactically
   * broken: `storage/jsonColumn.ts` degrades a syntax error to `null` so it cannot fail the
   * sidecar's boot. The `v1-baseline` stage stamps the legacy rows on the first v2 launch, so by
   * the time anything reads, NULL can only be corruption, and a corrupted permission column must
   * not grant every connection.
   */
  it('the v1-baseline stage stamps a row written before the column existed', async () => {
    // What the ALTER TABLE leaves behind on an upgrade: every other field set, scope NULL.
    sqlite.exec(
      "INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at) VALUES (1, 1, 'legacy', 0, 27320, NULL, 0)"
    );

    runBaseline();

    const stored = await repository.get();
    expect(stored.token).toBe('legacy');
    expect(stored.scope).toEqual({ mode: 'all', connections: [] });
  });

  it('the stage runs once and leaves a chosen scope alone', async () => {
    await repository.save({ scope: { mode: 'selected', connections: [{ connectionId: 'c1' }] } });

    expect(runBaseline()).toEqual(['v1-baseline']);
    expect(runBaseline()).toEqual([]);

    expect((await repository.get()).scope).toEqual({
      mode: 'selected',
      connections: [{ connectionId: 'c1', databases: null }]
    });
  });

  it('denies everything when a NULL scope reaches the read anyway', async () => {
    // Unreachable after the backfill unless the column is corrupt, which is the whole point:
    // NULL means "this app did not write it" now, and a permission that cannot be read must not
    // open. Nothing writes NULL back — `save` always writes the merged scope.
    sqlite.exec(
      "INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at) VALUES (1, 1, 'tok', 0, 27320, NULL, 0)"
    );

    expect((await repository.get()).scope).toEqual({ mode: 'selected', connections: [] });
  });

  /**
   * A permission that cannot be read must not open.
   *
   * `normalizeMCPScope` coerces anything object-shaped, so a `scope` column holding
   * `{"mode":"banana"}` would read back as `{mode: 'all'}` and hand an assistant every connection
   * because a setting was damaged. A present but unreadable scope denies everything; the user
   * re-picks a scope, which is the recoverable failure. A column whose JSON is syntactically broken
   * degrades to `null` by way of `storage/jsonColumn.ts` and lands in the same bucket.
   */
  it('denies everything when the stored scope is present and unreadable', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, '{"mode":"banana","connections":[]}', 0)`
    );

    expect((await repository.get()).scope).toEqual({ mode: 'selected', connections: [] });
  });

  it('denies everything when the stored scope is not an object at all', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, '"all"', 0)`
    );

    expect((await repository.get()).scope).toEqual({ mode: 'selected', connections: [] });
  });

  it('normalizes junk in the column rather than handing it to the guard', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, '{"mode":"selected","connections":[{"connectionId":"c1"},{"nope":true}]}', 0)`
    );

    expect((await repository.get()).scope).toEqual({
      mode: 'selected',
      connections: [{ connectionId: 'c1', databases: null }]
    });
  });
});

/**
 * The 1.10.0 permission columns. `tool_policy` is the one place in this schema where a NULL is
 * NOT "the default" — it is "this install predates the column and already answered the question
 * through review mode", and the derivation is what keeps that answer.
 */
describe('MCPSettingsRepository — the tool policy and args mode columns', () => {
  it('gives a fresh install the default policy and summary-only args', async () => {
    const stored = await repository.get();

    expect(stored.toolPolicy).toEqual({ workspace: 'allow', appDelete: 'ask', database: 'ask' });
    expect(stored.activityArgsMode).toBe('summary');
  });

  it('derives the policy from review mode ON when the column is NULL', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, tool_policy, activity_args_mode, updated_at)
       VALUES (1, 1, 'legacy', 1, 27320, NULL, NULL, NULL, 0)`
    );

    const stored = await repository.get();
    expect(stored.toolPolicy).toEqual({ workspace: 'allow', appDelete: 'ask', database: 'ask' });
    // The other NULL is an ordinary default — no derivation involved.
    expect(stored.activityArgsMode).toBe('summary');
  });

  it('derives the policy from review mode OFF when the column is NULL', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, tool_policy, activity_args_mode, updated_at)
       VALUES (1, 1, 'legacy', 0, 27320, NULL, NULL, NULL, 0)`
    );

    // Nothing changes for this install: it had gating off and still has it off.
    expect((await repository.get()).toolPolicy).toEqual({
      workspace: 'allow',
      appDelete: 'allow',
      database: 'allow'
    });
  });

  it('reads a malformed policy as every row on Ask, not as the derivation', async () => {
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, tool_policy, activity_args_mode, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, NULL, '{"write":"maybe"}', NULL, 0)`
    );

    // The derivation would allow every row: a damaged policy must not open what it gated.
    expect((await repository.get()).toolPolicy).toEqual({
      workspace: 'ask',
      appDelete: 'ask',
      database: 'ask'
    });
  });

  it('round-trips a stored policy, overrides included', async () => {
    await repository.save({
      token: 'tok',
      toolPolicy: {
        workspace: 'ask',
        appDelete: 'ask',
        database: 'ask',
        toolOverrides: { toast_show: 'allow' }
      }
    });

    expect((await repository.get()).toolPolicy).toEqual({
      workspace: 'ask',
      appDelete: 'ask',
      database: 'ask',
      toolOverrides: { toast_show: 'allow' }
    });
  });

  it('keeps the legacy review-mode column in sync when a policy is saved', async () => {
    await repository.save({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    expect((await repository.get()).reviewModeEnabled).toBe(false);

    await repository.save({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
    });
    expect((await repository.get()).reviewModeEnabled).toBe(true);
  });

  it('preserves overrides when a policy arrives without the key', async () => {
    await repository.save({
      toolPolicy: {
        workspace: 'allow',
        appDelete: 'ask',
        database: 'ask',
        toolOverrides: { toast_show: 'ask' }
      }
    });

    // What the permissions UI sends: the three row decisions, and no per-tool map because it has
    // no control for one. Taking that literally would delete the override.
    await repository.save({ toolPolicy: { workspace: 'ask', appDelete: 'ask', database: 'ask' } });

    expect((await repository.get()).toolPolicy).toEqual({
      workspace: 'ask',
      appDelete: 'ask',
      database: 'ask',
      toolOverrides: { toast_show: 'ask' }
    });
  });

  it('clears overrides when the caller says so with an empty map', async () => {
    await repository.save({
      toolPolicy: {
        workspace: 'allow',
        appDelete: 'ask',
        database: 'ask',
        toolOverrides: { toast_show: 'ask' }
      }
    });

    await repository.save({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask', toolOverrides: {} }
    });

    // An empty object is a present key, so it means "none" rather than "unsaid". It round-trips
    // as an absent field: `parseStoredToolPolicy` drops an override map with nothing in it.
    expect((await repository.get()).toolPolicy).toEqual({
      workspace: 'allow',
      appDelete: 'ask',
      database: 'ask'
    });
  });

  it('lets an explicit policy win when a legacy switch arrives in the same write', async () => {
    await repository.save({
      reviewModeEnabled: true,
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });

    const stored = await repository.get();
    expect(stored.toolPolicy).toEqual({
      workspace: 'allow',
      appDelete: 'allow',
      database: 'allow'
    });
    expect(stored.reviewModeEnabled).toBe(false);
  });

  it('round-trips the args mode and leaves it alone on an unrelated write', async () => {
    await repository.save({ activityArgsMode: 'full' });
    expect((await repository.get()).activityArgsMode).toBe('full');

    await repository.save({ port: 27500 });
    expect((await repository.get()).activityArgsMode).toBe('full');
  });

  /**
   * The tabless-query switch. It reads FALSE when absent, and that direction is the whole point:
   * an install that upgrades into this column has always had a tab per AI query, and a NULL
   * defaulting the other way would silently stop showing people what an assistant is running.
   */
  it('defaults the tabless-query switch off, for a missing row and a NULL column alike', async () => {
    expect((await repository.get()).skipQueryTabs).toBe(false);

    // A row that predates the column — exactly what an upgrade produces.
    await repository.save({ enabled: true });
    sqlite.exec('UPDATE mcp_settings SET skip_query_tabs = NULL WHERE id = 1');
    expect((await repository.get()).skipQueryTabs).toBe(false);
  });

  it('round-trips the tabless-query switch and leaves it alone on an unrelated write', async () => {
    await repository.save({ skipQueryTabs: true });
    expect((await repository.get()).skipQueryTabs).toBe(true);

    // The permissions UI writes three tier decisions and nothing else; it must not take this
    // with it, the way `toolOverrides` must not be taken by a tier write.
    await repository.save({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'allow' }
    });
    expect((await repository.get()).skipQueryTabs).toBe(true);
  });
});

/**
 * A rotation that rotates nothing must fail rather than report success. In the degraded state the
 * repository stores nothing, so a freshly minted token would be on disk nowhere, could not
 * authenticate against the cache the transport compares with, and would not replace the old one,
 * which still works.
 */
describe('regenerateToken in a read-only key state', () => {
  it('refuses rather than handing back a token it did not store', async () => {
    const db = createTestDatabase(`mcp-regen-${Math.random().toString(36).slice(2)}`);
    const repo = new MCPSettingsRepository(db.db, testSecretsProvider('keychain'));
    const manager = new MCPSettingsManager(repo);
    await manager.init();
    const original = manager.get().token;
    expect(original).not.toBe('');

    // The same row, now seen by a launch that cannot read it.
    const degraded = new MCPSettingsManager(
      new MCPSettingsRepository(db.db, testSecretsProvider('degraded'))
    );
    await degraded.init();

    // `rejection()` rather than the `.rejects` matcher, which is banned in the bun suites and
    // guarded by `tests/rules/suites/rejectsMatcherBan.unit.test.ts`.
    const error = await rejection(degraded.regenerateToken());
    expect(error.message).toContain('cannot be rotated');

    // And the old token is intact, so it still works once the key is back.
    const healthy = new MCPSettingsRepository(db.db, testSecretsProvider('keychain'));
    expect((await healthy.get()).token).toBe(original);
    db.sqlite.close();
  });
});
