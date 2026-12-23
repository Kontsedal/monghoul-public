/**
 * SSH host keys over the real wire and through the sidebar's Connect.
 *
 * The sidecar connects through the test SSH server (`ssh-server`, port 2222) to `mongodb-ssh-only`,
 * which has no host port. The SSH server's key is not recorded at first, so a connect answers
 * `HOST_KEY_UNTRUSTED` with the offered key in the error's data, and the sidebar asks the user.
 * Needs `docker compose -f docker/docker-compose.test.yml up -d --wait ssh-server mongodb-ssh-only`;
 * skipped when the SSH server is not up.
 */
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import type { ActionMenuRow as MenuItem } from '@renderer/workspace/providers/actionMenu';
import type { HostKeyErrorData } from '@shared/connectionTypes';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  startSharedSidecar,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { addConnection, profileView } from '@tests/clientIntegration/profileRoutes';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const SSH_PORT = 2222;

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

const SSH_UP = await portOpen(SSH_PORT);

function containerIp(name: string): string {
  return execFileSync(
    'docker',
    ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name],
    { encoding: 'utf8' }
  ).trim();
}

type WireError = {
  message?: string;
  data?: { code?: string; appCode?: string; hostKey?: HostKeyErrorData };
};

async function failure(run: Promise<unknown>): Promise<WireError> {
  try {
    await run;
  } catch (error) {
    return error as WireError;
  }
  throw new Error('expected a rejection');
}

let harness: IntegrationHarness;

beforeAll(async () => {
  if (SSH_UP) await startSharedSidecar();
}, 90_000);

afterAll(async () => {
  if (SSH_UP) await stopSharedSidecar();
});

afterEach(async () => {
  await harness?.dispose();
});

async function arrange(): Promise<ProfileRecord> {
  harness = await createIntegrationHarness({ isolate: true });
  return addConnection(harness.trpc, {
    name: 'Through SSH',
    uri: `mongodb://${containerIp('monghoul-test-ssh-only')}:27017`,
    sshConfig: {
      enabled: true,
      host: 'localhost',
      port: SSH_PORT,
      username: 'testuser',
      authMethod: 'password',
      password: 'testpass'
    }
  });
}

async function storedHostKey(id: string) {
  return (await profileView(harness.trpc, id)).sshHostKey ?? undefined;
}

describe.skipIf(!SSH_UP)('SSH host keys over the wire', () => {
  it('an unknown key answers PRECONDITION_FAILED, HOST_KEY_UNTRUSTED and the offered key', async () => {
    const profile = await arrange();
    const error = await failure(
      harness.trpc.connectionTree.connect.mutate({ connectionId: profile.id })
    );

    expect(error.message).toBe(
      `The SSH host key of localhost:${SSH_PORT} is not trusted yet. Connect to the connection from the Monghoul sidebar once to trust it.`
    );
    expect([error.data?.code, error.data?.appCode]).toEqual([
      'PRECONDITION_FAILED',
      'HOST_KEY_UNTRUSTED'
    ]);
    expect(error.data?.hostKey?.recorded).toBeNull();
    expect(error.data?.hostKey?.offered).toMatchObject({
      host: 'localhost',
      port: SSH_PORT,
      keyType: 'ssh-ed25519'
    });
    expect(error.data?.hostKey?.offered.sha256).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(await storedHostKey(profile.id)).toBeUndefined();
  });

  it('a trust records the key and the connect succeeds; a forget removes it', async () => {
    const profile = await arrange();
    const offered = (
      await failure(harness.trpc.connectionTree.connect.mutate({ connectionId: profile.id }))
    ).data?.hostKey?.offered;
    if (!offered) throw new Error('no offered key');

    await harness.trpc.providerProfiles.trustHostKey.mutate({
      connectionId: profile.id,
      hostKey: offered
    });
    expect(await storedHostKey(profile.id)).toEqual({
      keyType: offered.keyType,
      sha256: offered.sha256
    });
    // The trust keeps the revision (profileHostKey.ts).
    const summary = (await harness.trpc.providerProfiles.list.query()).find(
      (row) => row.id === profile.id
    );
    expect(summary?.configRevision).toBe(1);

    await harness.trpc.connectionTree.connect.mutate({ connectionId: profile.id });

    await harness.trpc.providerProfiles.forgetHostKey.mutate({ connectionId: profile.id });
    expect(await storedHostKey(profile.id)).toBeUndefined();
  });

  it('a trust for another SSH server answers CONFLICT and records nothing', async () => {
    const profile = await arrange();
    const error = await failure(
      harness.trpc.providerProfiles.trustHostKey.mutate({
        connectionId: profile.id,
        hostKey: {
          host: 'elsewhere',
          port: SSH_PORT,
          keyType: 'ssh-ed25519',
          sha256: `SHA256:${'A'.repeat(43)}`
        }
      })
    );
    expect(error.data?.code).toBe('CONFLICT');
    expect(error.message).toBe(
      'The SSH server of this connection changed. Connect again to check its key.'
    );
    expect(await storedHostKey(profile.id)).toBeUndefined();
  });

  it('a recorded key the server does not offer answers HOST_KEY_CHANGED with both keys', async () => {
    const profile = await arrange();
    const wrong = { keyType: 'ssh-ed25519', sha256: `SHA256:${'A'.repeat(43)}` };
    await harness.trpc.providerProfiles.trustHostKey.mutate({
      connectionId: profile.id,
      hostKey: { host: 'localhost', port: SSH_PORT, ...wrong }
    });

    const error = await failure(
      harness.trpc.connectionTree.connect.mutate({ connectionId: profile.id })
    );
    expect([error.data?.code, error.data?.appCode]).toEqual([
      'PRECONDITION_FAILED',
      'HOST_KEY_CHANGED'
    ]);
    expect(error.data?.hostKey?.recorded).toEqual(wrong);
    expect(error.message).toContain(`Recorded: ssh-ed25519 ${wrong.sha256}`);
    expect(error.message).toContain(`Offered: ssh-ed25519 ${error.data?.hostKey?.offered.sha256}`);
  });
});

function findMenuItem(sidebar: SidebarApi, id: string): MenuItem | undefined {
  for (const section of sidebar.menuSections.peek()) {
    for (const item of section.items) if (item.id === id) return item;
  }
  return undefined;
}

describe.skipIf(!SSH_UP)("the sidebar's Connect asks to trust an unknown key", () => {
  it('Cancel records nothing and shows no error; Trust records the key and connects', async () => {
    const profile = await arrange();
    const app = harness.root;
    const sidebar = app.api.ensureSidebar();
    // A create through the routes pushes nothing, so the tree reads the new row again, as
    // `arrangeConnection` does.
    await waitFor(() => app.api.isConnectionsLoading.peek() === false, { label: 'connections' });
    await app.api.refetchConnections();
    await waitFor(() => sidebar.connections.peek()?.some((c) => c.id === profile.id) === true, {
      label: 'the connection in the tree'
    });
    const connectFromMenu = () => {
      sidebar.onContextMenu(`connection:${profile.id}`, { x: 1, y: 1 });
      const item = findMenuItem(sidebar, 'connect');
      if (!item) throw new Error('no Connect menu item');
      item.onClick?.();
    };

    harness.fakes.confirm.answer = false;
    connectFromMenu();
    await waitFor(() => harness.fakes.confirm.asked.length === 1, { label: 'the trust dialog' });
    const asked = harness.fakes.confirm.asked[0];
    expect(asked?.title).toBe('Trust this SSH server?');
    expect(asked?.message).toBe(
      `Monghoul has no trusted host key for localhost:${SSH_PORT}. Check that this fingerprint matches the server's host key, then trust it.`
    );
    expect(asked?.details).toMatch(/^ssh-ed25519 SHA256:[A-Za-z0-9+/]{43}$/);
    expect([asked?.confirmLabel, asked?.variant]).toEqual(['Trust and connect', 'primary']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await storedHostKey(profile.id)).toBeUndefined();
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);

    harness.fakes.confirm.answer = true;
    connectFromMenu();
    await waitFor(
      () => harness.fakes.toasts.some((t) => t.message === 'Connected to "Through SSH"'),
      { label: 'the connected toast', timeoutMs: 30_000 }
    );
    expect(harness.fakes.confirm.asked).toHaveLength(2);
    expect((await storedHostKey(profile.id))?.sha256).toBe(
      asked?.details?.toString().split(' ')[1]
    );
  }, 60_000);
});
