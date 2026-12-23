import { afterEach, describe, expect, it } from 'bun:test';
import { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import { MCP_TOKEN_AAD, MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { isV2Envelope } from '@sidecar/platform/secrets/fieldEncryption';
import { createSecretsContext } from '@sidecar/platform/secrets/secrets';
import * as schema from '@sidecar/platform/storage/schema';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import {
  TEST_DEVICE_ID,
  testKeyInfo,
  testRootKey,
  testSecretsProvider
} from '@tests/helpers/secrets';
import { eq } from 'drizzle-orm';

/**
 * The MCP bearer token at rest. It is the one secret here that is not a MongoDB credential, and
 * it grants a caller every tool the scope allows over every configured connection. It is stored
 * encrypted since 1.12.0.
 *
 * Two properties carry the design:
 *
 * 1. **The token column is written only when the caller asked to set it.** `save` is how every
 *    unrelated MCP setting is written too. In a read-only key state the decrypted token is `''`,
 *    so rewriting the token on every save would overwrite the ciphertext and lock every
 *    configured AI client out for good.
 * 2. **`save` reports the token that is on DISK**, not whatever it was given, so a caller never
 *    caches a value no later launch could reproduce.
 */

describe('the MCP token at rest', () => {
  const open: Array<{ close: () => void }> = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });

  function setup() {
    const created = createTestDatabase(`mcp-token-${Math.random().toString(36).slice(2)}`);
    open.push(created.sqlite);

    const repoFor = (state: Parameters<typeof testSecretsProvider>[0]) =>
      new MCPSettingsRepository(created.db, testSecretsProvider(state));

    const rawToken = () =>
      created.db
        .select({ token: schema.mcpSettings.token })
        .from(schema.mcpSettings)
        .where(eq(schema.mcpSettings.id, 1))
        .get()?.token;

    return { created, repoFor, rawToken };
  }

  it('encrypts the token on the way in, under the exact-field AAD', () => {
    // Proven by decrypting it with the AAD rather than by looking at the prefix: a value that
    // decrypts under the wrong AAD would pass a prefix check and fail in production.
    const { repoFor, rawToken } = setup();
    return repoFor('keychain')
      .save({ token: 'the-token' })
      .then(() => {
        const stored = rawToken() as string;
        expect(isV2Envelope(stored)).toBe(true);
        const secrets = createSecretsContext(testKeyInfo(1), TEST_DEVICE_ID, null);
        expect(secrets.tryDecrypt(stored, MCP_TOKEN_AAD)).toBe('the-token');
      });
  });

  it('round-trips it through get()', async () => {
    const { repoFor } = setup();
    await repoFor('keychain').save({ token: 'the-token' });
    expect((await repoFor('keychain').get()).token).toBe('the-token');
  });

  it('leaves the token column untouched when an unrelated setting changes', async () => {
    const { repoFor, rawToken } = setup();
    const repo = repoFor('keychain');
    await repo.save({ token: 'the-token' });
    const before = rawToken();

    await repo.save({ enabled: true });
    await repo.save({ activityArgsMode: 'full' });
    await repo.save({ skipQueryTabs: true });

    expect(rawToken()).toBe(before);
    expect((await repo.get()).token).toBe('the-token');
  });

  /**
   * The hazard the write guard exists for. In a read-only state the decrypted token is `''`, so a
   * `save` that rewrote the column on every settings change would put that empty string over the
   * ciphertext — and the token in every configured AI client would stop working, permanently.
   */
  it('does not clobber an unreadable token when a setting is toggled', async () => {
    const { repoFor, rawToken } = setup();
    await repoFor('keychain').save({ token: 'the-token' });
    const sealed = rawToken();

    const degraded = repoFor('degraded');
    expect((await degraded.get()).token).toBe('');
    expect((await degraded.get()).tokenUnreadable).toBe(true);

    await degraded.save({ enabled: true });
    await degraded.save({ reviewModeEnabled: true });

    expect(rawToken()).toBe(sealed);
    // And it still works once the key is back.
    expect((await repoFor('keychain').get()).token).toBe('the-token');
  });

  it('tells an ABSENT token apart from an unreadable one', async () => {
    const { repoFor } = setup();
    // A fresh row has never held one.
    const fresh = await repoFor('keychain').get();
    expect(fresh.token).toBe('');
    expect(fresh.tokenUnreadable).toBeUndefined();
  });

  describe('MCPSettingsManager.init', () => {
    it('mints a token on a first run', async () => {
      const { repoFor } = setup();
      const manager = new MCPSettingsManager(repoFor('keychain'));
      await manager.init();
      expect(manager.get().token).not.toBe('');
    });

    it('does NOT mint one to replace an unreadable token', async () => {
      // Replacing it would invalidate every client config the user has, over a keychain that is
      // missing for one launch. MCP goes without instead.
      const { repoFor, rawToken } = setup();
      await repoFor('keychain').save({ token: 'the-token' });
      const sealed = rawToken();

      const manager = new MCPSettingsManager(repoFor('degraded'));
      await manager.init();

      expect(manager.get().token).toBe('');
      expect(manager.get().tokenUnreadable).toBe(true);
      expect(rawToken()).toBe(sealed);
    });

    it('keeps an existing readable token rather than rotating it', async () => {
      const { repoFor } = setup();
      await repoFor('keychain').save({ token: 'the-token' });
      const manager = new MCPSettingsManager(repoFor('keychain'));
      await manager.init();
      expect(manager.get().token).toBe('the-token');
    });
  });

  describe('regenerateToken', () => {
    it('rotates it and keeps cache and disk in step', async () => {
      const { repoFor, rawToken } = setup();
      const manager = new MCPSettingsManager(repoFor('keychain'));
      await manager.init();
      const first = manager.get().token;
      const firstStored = rawToken();

      const rotated = await manager.regenerateToken();

      expect(rotated).not.toBe(first);
      expect(manager.get().token).toBe(rotated);
      expect(rawToken()).not.toBe(firstStored);
      expect((await repoFor('keychain').get()).token).toBe(rotated);
    });

    it('works in mismatch, which has a key even though it is not the stamped one', async () => {
      // `mismatch` is writable: refusing there left a copied profile unable to rotate anything.
      const { created } = setup();
      const repo = new MCPSettingsRepository(created.db, testSecretsProvider('mismatch'));
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const rotated = await manager.regenerateToken();

      expect(rotated).not.toBe('');
      expect((await repo.get()).token).toBe(rotated);
      // And the row this launch reads back is a healthy one. `merged` inherits `tokenUnreadable`
      // from the state before the rotation, so a save that SUCCEEDED handed back a good token
      // still labelled unreadable — a field contradicting the value beside it.
      expect((await repo.get()).tokenUnreadable).toBeUndefined();
      expect(manager.get().tokenUnreadable).toBeUndefined();
    });

    it('keeps the flag when the rotation was refused, because then it is still true', async () => {
      const { repoFor } = setup();
      await repoFor('keychain').save({ token: 'the-token' });

      const repo = repoFor('degraded');
      const manager = new MCPSettingsManager(repo);
      await manager.init();
      expect(manager.get().tokenUnreadable).toBe(true);

      const refusal = await rejection(manager.regenerateToken());
      expect(refusal.message).toContain('cannot be rotated');
      expect(manager.get().tokenUnreadable).toBe(true);
    });
  });

  it('a token written under one key is unreadable under another, and reported so', async () => {
    const { created } = setup();
    await new MCPSettingsRepository(created.db, testSecretsProvider('keychain')).save({
      token: 'the-token'
    });

    // A launch holding a different key entirely, which is the `mismatch` shape.
    const other = new MCPSettingsRepository(created.db, () =>
      Promise.resolve(
        createSecretsContext(
          { key: testRootKey(9), source: 'keychain', fingerprint: 'ninenine' },
          TEST_DEVICE_ID,
          'something-else'
        )
      )
    );

    const read = await other.get();
    expect(read.token).toBe('');
    expect(read.tokenUnreadable).toBe(true);
  });
});
