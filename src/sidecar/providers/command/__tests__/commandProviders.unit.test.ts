import { describe, expect, it } from 'bun:test';
import { isCommandProviderId, KV_TEST_PROVIDER_ID } from '@shared/providers/command/commandRequest';
import { isSqlProviderId } from '@shared/providers/sql/sqlRequest';
import {
  type CommandProviderAdapter,
  createCommandProviders
} from '@sidecar/providers/command/commandProviders';
import { createCommandProviderTable } from '@sidecar/providers/command/commandProviderTable';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  providerRegistry
} from '@sidecar/providers/providerRegistry';
import z from 'zod';

/**
 * The command provider table: one adapter a command engine, found by its ID; a second adapter of
 * one engine is a programming error; the runtime's table holds the engines the registry has, then a
 * test's adapters. The key-value test engine's ID is no SQL ID.
 */

const adapter = (providerId: CommandProviderAdapter['providerId']): CommandProviderAdapter => ({
  providerId,
  displayName: providerId,
  requestSchema: z.strictObject({
    version: z.literal(1),
    providerId: z.literal(providerId),
    kind: z.literal('command'),
    database: z.string(),
    text: z.string()
  })
});

describe('the command provider table', () => {
  it('finds an adapter by its ID and lists the IDs', () => {
    const table = createCommandProviders([adapter('kv-test'), adapter('redis')]);
    expect(table.of('kv-test')?.displayName).toBe('kv-test');
    expect(table.of('postgresql')).toBeUndefined();
    expect(table.of(undefined)).toBeUndefined();
    expect(table.ids).toEqual(['kv-test', 'redis']);
  });

  it('refuses two adapters of one engine', () => {
    expect(() => createCommandProviders([adapter('redis'), adapter('redis')])).toThrow(
      'Two command adapters for redis'
    );
  });

  it("the runtime's table holds Redis when the registry does, then a test's adapters", () => {
    expect(createCommandProviderTable({ registry: providerRegistry }).ids).toEqual(['redis']);
    const withTest = createCommandProviderTable({
      registry: providerRegistry,
      extra: [adapter('kv-test')]
    });
    expect(withTest.ids).toEqual(['redis', 'kv-test']);
    const mongoOnly = createProviderRegistry([MONGODB_PROVIDER]);
    expect(createCommandProviderTable({ registry: mongoOnly }).ids).toEqual([]);
  });

  it('the key-value test ID is a command ID and no SQL ID', () => {
    expect(isCommandProviderId(KV_TEST_PROVIDER_ID)).toBe(true);
    expect(isCommandProviderId('redis')).toBe(true);
    expect(isCommandProviderId('postgresql')).toBe(false);
    expect(isSqlProviderId(KV_TEST_PROVIDER_ID)).toBe(false);
  });
});
