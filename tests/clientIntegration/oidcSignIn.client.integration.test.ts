/**
 * MONGODB-OIDC through the real tree and the real sidecar: the main window's sign-in handler
 * (`features/oidcSignIn/oidcSignIn.controller.ts`), the tree's Connect, and Sign Out, against the OIDC
 * fixture (`docker compose -f docker/docker-compose.test.yml up -d --wait mongodb-oidc mongodb-oidc-idp`).
 * Skipped when the fixture is not up.
 *
 * The harness fakes the platform at `ctx.deps`, so the opener is this test's "browser": when the
 * handler asks it to open the authorization URL, it loads the provider's sign-in page, posts
 * `username=alice` as the form does, and follows the redirect to the sidecar's loopback address.
 */
import { createServer } from 'node:net';
import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import type { ActionMenuRow as MenuItem } from '@renderer/workspace/providers/actionMenu';
import { refreshDatabases } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  waitFor
} from '@tests/clientIntegration/harness';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { afterEach, describe, expect, it } from 'vitest';

const SERVICE_UP =
  (await isServiceUp(TEST_PORTS.MONGODB_OIDC)) && (await isServiceUp(TEST_PORTS.OIDC_IDP));

/** A loopback port nothing listens on, for the profile's Redirect URI. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** The test browser: each URL it was asked to open, and each sign-in it finished. */
function createBrowser(username: string) {
  const opened: string[] = [];
  const signedIn: Promise<void>[] = [];
  async function signIn(url: string): Promise<void> {
    const page = await fetch(url);
    const html = await page.text();
    if (!html.includes('name="username"')) throw new Error('no sign-in form');
    // The form has no action, so it posts to its own address.
    const posted = await fetch(page.url, {
      method: 'POST',
      body: new URLSearchParams({ username, claims: '' }),
      redirect: 'manual'
    });
    const location = posted.headers.get('location');
    if (!location) throw new Error(`no redirect after the sign-in: HTTP ${posted.status}`);
    await (await fetch(location)).text();
  }
  return {
    opened,
    signedIn,
    opener: {
      openUrl: async (url: string) => {
        opened.push(url);
        signedIn.push(signIn(url));
      }
    }
  };
}

function menuItem(sidebar: SidebarApi, id: string): MenuItem | undefined {
  for (const section of sidebar.menuSections.peek()) {
    for (const item of section.items) if (item.id === id) return item;
  }
  return undefined;
}

let harness: IntegrationHarness | undefined;

afterEach(async () => {
  await harness?.dispose();
  harness = undefined;
});

describe.skipIf(!SERVICE_UP)('MONGODB-OIDC from the tree', () => {
  it('Connect signs in through the browser; Sign Out forgets it, and Connect asks again', async () => {
    const browser = createBrowser('alice');
    harness = await createIntegrationHarness({ isolate: true, deps: { opener: browser.opener } });
    const port = await freePort();
    const profile = await addConnection(harness.trpc, {
      name: 'Corp OIDC',
      uri: `mongodb://localhost:${TEST_PORTS.MONGODB_OIDC}/?directConnection=true`,
      authMethod: 'oidc',
      oidcRedirectUri: `http://127.0.0.1:${port}/redirect`,
      timeout: 10000
    });

    const app = harness.root;
    const sidebar = app.api.ensureSidebar();
    await waitFor(() => app.api.isConnectionsLoading.peek() === false, { label: 'connections' });
    await app.api.refetchConnections();
    await waitFor(() => sidebar.connections.peek()?.some((c) => c.id === profile.id) === true, {
      label: 'the connection in the tree'
    });
    const runFromMenu = (id: string) => {
      sidebar.onContextMenu(`connection:${profile.id}`, { x: 1, y: 1 });
      const item = menuItem(sidebar, id);
      if (!item) throw new Error(`no ${id} menu item`);
      item.onClick?.();
    };
    const fakes = harness.fakes;
    const connected = () =>
      fakes.toasts.filter((t) => t.message === 'Connected to "Corp OIDC"').length;

    // Connect: the handler opens the page, the browser signs in as alice, the connect succeeds.
    runFromMenu('connect');
    await waitFor(() => connected() === 1, { label: 'the first connect', timeoutMs: 45_000 });
    expect(browser.opened).toHaveLength(1);
    expect(new URL(browser.opened[0]!).origin).toBe(`http://localhost:${TEST_PORTS.OIDC_IDP}`);
    // The waiting toast named the connection while the browser was open.
    expect(
      fakes.toasts.some(
        (t) =>
          t.level === 'info' &&
          t.message.startsWith('Waiting for sign-in in your browser… Sign in to Corp OIDC at')
      )
    ).toBe(true);
    // The tree lists the database alice may read.
    const page = await refreshDatabases(harness.trpc, profile.id);
    expect(page.items.map((item) => item.name)).toContain('oidctest');

    // Sign Out, from the same menu, for this OIDC connection only.
    runFromMenu('sign-out');
    await waitFor(
      () =>
        fakes.toasts.some(
          (t) =>
            t.message ===
            'Signed out of "Corp OIDC". Monghoul forgot the sign-in, so the next connect opens your browser.'
        ),
      { label: 'the sign-out toast' }
    );

    // Connect again: the sidecar forgot the tokens, so the browser is asked again.
    await waitFor(() => sidebar.connectionStatuses.peek()[profile.id] !== 'online', {
      label: 'the disconnect after the sign-out'
    });
    runFromMenu('connect');
    await waitFor(() => connected() === 2, { label: 'the second connect', timeoutMs: 45_000 });
    expect(browser.opened).toHaveLength(2);
    await Promise.all(browser.signedIn);
    expect(fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
  }, 120_000);
});
