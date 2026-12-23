/**
 * Passwords on a device with no credential store, end to end: a suite sidecar runs with no key,
 * which is that device. The first save of a password asks; "Keep for this session" stores
 * nothing, and after a restart the connection has no password; "Store with reduced protection"
 * keeps it across the restart.
 *
 * Needs no fixture: the profiles are saved, never opened.
 */

import { storesTypedPassword } from '@renderer/features/modals/system/connectionModal/connectionModal.writes';
import { askWherePasswordsGo } from '@renderer/platform/secretsFallback/passwordStorage';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import {
  createIntegrationHarness,
  type IntegrationHarness
} from '@tests/clientIntegration/harness';
import { createTestTrpcClient } from '@tests/clientIntegration/testTrpcClient';
import { afterEach, describe, expect, it } from 'vitest';
import { restartSidecar, type Sidecar } from '../../scripts/lib/appSidecar';

let harness: IntegrationHarness | null = null;
let restarted: Sidecar | null = null;
afterEach(async () => {
  await restarted?.stop();
  restarted = null;
  await harness?.dispose();
  harness = null;
});

const PROFILE: PostgresqlProfileInput = {
  providerId: 'postgresql',
  name: 'Shop',
  color: null,
  storeResultDocs: null,
  writeProtection: null,
  savePassword: true,
  config: {
    version: 1,
    host: '127.0.0.1',
    port: 5432,
    database: 'shop',
    username: 'reader',
    tls: { mode: 'disable' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  secrets: {
    password: { action: 'set', value: 'shop-password', persist: true },
    sshPassword: { action: 'keep' }
  }
};

/** The password state the profile view reports, on a client of `sidecar`. */
async function passwordOf(sidecar: Sidecar, id: string): Promise<string> {
  const view = await createTestTrpcClient(sidecar.url, sidecar.token).providerProfiles.get.query({
    connectionId: id
  });
  return (view as { secrets?: { password?: string } }).secrets?.password ?? 'absent';
}

/** Ask as the connection form does, answer with `choice`, then save the profile. */
async function saveAnswering(choice: 'keep' | 'store'): Promise<string> {
  harness = await createIntegrationHarness({ askWherePasswordsGo: true });
  const confirm = {
    ask: async (options: { onTertiary?: () => void }) => {
      if (choice === 'store') options.onTertiary?.();
      return choice === 'keep';
    }
  };
  await askWherePasswordsGo({ trpc: harness.trpc, confirm }, storesTypedPassword(PROFILE));
  return (await harness.trpc.providerProfiles.create.mutate({ profile: PROFILE })).id;
}

describe('the first stored password on a device with no credential store', () => {
  it('Keep for this session holds it now and asks after a restart', async () => {
    const id = await saveAnswering('keep');
    expect(await passwordOf(harness!.sidecar, id)).toBe('session');
    expect((await harness!.trpc.system.getSecretsStatus.query()).fallback).toBe('session');

    restarted = await restartSidecar(harness!.sidecar);
    expect(await passwordOf(restarted, id)).toBe('none');
  });

  it('Store with reduced protection keeps it across a restart', async () => {
    const id = await saveAnswering('store');
    expect(await passwordOf(harness!.sidecar, id)).toBe('stored');

    restarted = await restartSidecar(harness!.sidecar);
    expect(await passwordOf(restarted, id)).toBe('stored');
  });
});
