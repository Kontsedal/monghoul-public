/**
 * The app-wide MONGODB-OIDC sign-in handler: it opens the sign-in page once, and only a web
 * address; the waiting toast that stays, its two actions, and its end; the dialog's own Test; and
 * the main window as the one window that opens the page.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  oidcSignInController,
  PAGE_NOT_OPENED_TEXT,
  signInToastKey
} from '@renderer/features/oidcSignIn/oidcSignIn.controller';
import { createAppEvents } from '@renderer/platform/events';
import { createAppRoot, createDetachedRoot } from '@renderer/root';
import type { OidcSignInEnded, OidcSignInStarted } from '@shared/oidcSignIn';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

const AUTHORIZE = 'https://login.example.com/authorize?client_id=app';

interface ToastOptionsSeen {
  key?: string;
  action?: { label: string; onClick: () => unknown; keepOpen?: boolean };
  secondaryAction?: { label: string; onClick: () => unknown };
}

function mount() {
  const events = createAppEvents();
  const toast = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn((_message: string, _duration?: number, _opts?: ToastOptionsSeen) => {}),
    dismiss: vi.fn()
  };
  const cancel = vi.fn(async (_input: { signInId: string }) => true);
  const opener = { openUrl: vi.fn(async (_url: string) => {}) };
  const deps = {
    events,
    toast,
    opener,
    trpc: {
      connectionTree: { cancelOidcSignIn: { mutate: cancel } },
      providerProfiles: { list: { query: async () => [] } }
    }
  };
  const c = createTestController(oidcSignInController, { deps: deps as never });
  providerProfilesListQuery.setData(() => [
    {
      id: 'conn-1',
      providerId: 'mongodb',
      name: 'Corp Atlas',
      color: null,
      sortOrder: 0,
      configRevision: 1,
      availability: 'available'
    }
  ]);
  return { c, events, toast, cancel, opener };
}

const started = (over: Partial<OidcSignInStarted> = {}): OidcSignInStarted => ({
  signInId: 'sign-in-1',
  connectionId: 'conn-1',
  operationId: 'op-1',
  authorizationUrl: AUTHORIZE,
  providerHost: 'login.example.com',
  ...over
});

const ended = (
  outcome: OidcSignInEnded['outcome'],
  message: string | null = null
): OidcSignInEnded => ({
  signInId: 'sign-in-1',
  connectionId: 'conn-1',
  operationId: 'op-1',
  outcome,
  message
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('opening the sign-in page', () => {
  it('opens the authorization URL once for each sign-in', async () => {
    const { events, opener } = mount();
    events.oidcSignInStarted.emit(started());
    await flush();
    expect(opener.openUrl).toHaveBeenCalledTimes(1);
    expect(opener.openUrl).toHaveBeenCalledWith(AUTHORIZE);
  });

  it.each([
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'http://example.com/authorize',
    'not a url'
  ])('refuses %s, and says the page did not open', async (url) => {
    const { events, opener, toast } = mount();
    events.oidcSignInStarted.emit(started({ authorizationUrl: url }));
    await flush();
    expect(opener.openUrl).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(PAGE_NOT_OPENED_TEXT);
  });

  it('opens an http page on this computer', async () => {
    const { events, opener } = mount();
    events.oidcSignInStarted.emit(started({ authorizationUrl: 'http://127.0.0.1:28090/auth' }));
    events.oidcSignInStarted.emit(
      started({ signInId: 's2', authorizationUrl: 'http://[::1]:28090/auth' })
    );
    await flush();
    expect(opener.openUrl.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:28090/auth',
      'http://[::1]:28090/auth'
    ]);
  });

  it('says so when the opener fails', async () => {
    const { events, opener, toast } = mount();
    opener.openUrl.mockRejectedValueOnce(new Error('no browser'));
    events.oidcSignInStarted.emit(started());
    await flush();
    expect(toast.error).toHaveBeenCalledWith(PAGE_NOT_OPENED_TEXT);
  });
});

describe('the waiting toast', () => {
  it('stays, and names the wait, the connection and the provider', () => {
    const { events, toast } = mount();
    events.oidcSignInStarted.emit(started());
    expect(toast.info).toHaveBeenCalledTimes(1);
    const [message, duration, opts] = toast.info.mock.calls[0]!;
    expect(message).toBe(
      'Waiting for sign-in in your browser… Sign in to Corp Atlas at login.example.com.'
    );
    expect(duration).toBe(0);
    expect(opts?.key).toBe(signInToastKey('conn-1'));
    expect(opts?.action).toMatchObject({ label: 'Open the page again', keepOpen: true });
    expect(opts?.secondaryAction?.label).toBe('Cancel');
  });

  it('Open the page again opens the same page', async () => {
    const { events, toast, opener } = mount();
    events.oidcSignInStarted.emit(started());
    await flush();
    await toast.info.mock.calls[0]![2]!.action!.onClick();
    expect(opener.openUrl).toHaveBeenCalledTimes(2);
    expect(opener.openUrl).toHaveBeenLastCalledWith(AUTHORIZE);
  });

  it('Cancel asks the sidecar to stop this sign-in', async () => {
    const { events, toast, cancel } = mount();
    events.oidcSignInStarted.emit(started());
    await toast.info.mock.calls[0]![2]!.secondaryAction!.onClick();
    expect(cancel).toHaveBeenCalledWith({ signInId: 'sign-in-1' });
  });

  it.each(['done', 'cancelled'] as const)('goes when the sign-in ends: %s', (outcome) => {
    const { events, toast } = mount();
    events.oidcSignInStarted.emit(started());
    events.oidcSignInEnded.emit(
      ended(outcome, outcome === 'cancelled' ? 'The sign-in was cancelled.' : null)
    );
    expect(toast.dismiss).toHaveBeenCalledWith(signInToastKey('conn-1'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', 'The sign-in failed: access_denied'],
    ['timed-out', 'The sign-in took too long, so Monghoul stopped it.']
  ] as const)('%s: the sentence takes the place of the wait', (outcome, message) => {
    const { events, toast } = mount();
    events.oidcSignInStarted.emit(started());
    events.oidcSignInEnded.emit(ended(outcome, message));
    expect(toast.error).toHaveBeenCalledWith(message, { key: signInToastKey('conn-1') });
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it('names a connection it cannot find in plain words', () => {
    const { events, toast } = mount();
    events.oidcSignInStarted.emit(started({ connectionId: 'gone' }));
    expect(toast.info.mock.calls[0]![0]).toContain('Sign in to this connection at');
  });

  it("leaves the dialog's own Test to the dialog, and still opens the page", async () => {
    const { events, toast, opener } = mount();
    events.oidcSignInShown.emit({ operationId: 'op-1', shown: true });
    events.oidcSignInStarted.emit(started());
    await flush();
    expect(opener.openUrl).toHaveBeenCalledWith(AUTHORIZE);
    expect(toast.info).not.toHaveBeenCalled();
    events.oidcSignInEnded.emit(ended('failed', 'The sign-in failed: x'));
    expect(toast.error).not.toHaveBeenCalled();

    // Once the Test ended, a sign-in of the same operation ID is the app's again.
    events.oidcSignInShown.emit({ operationId: 'op-1', shown: false });
    events.oidcSignInStarted.emit(started({ signInId: 'sign-in-2' }));
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('a sign-in with no operation gets the toast', () => {
    const { events, toast } = mount();
    events.oidcSignInStarted.emit(started({ operationId: null }));
    expect(toast.info).toHaveBeenCalledTimes(1);
  });
});

describe('which window opens the page', () => {
  const roots: { dispose(): void }[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) root.dispose();
  });

  it('the main window opens it, and a detached window with the same stream does not', async () => {
    const mainFakes = createFakeDeps();
    const mainTrpc = createFakeTrpc();
    const main = createAppRoot({ ...mainFakes.deps, trpc: mainTrpc.client });
    roots.push(main);
    main.api.ensureServerPush();

    const detachedFakes = createFakeDeps();
    const detachedTrpc = createFakeTrpc();
    const detached = createDetachedRoot({
      tabId: 'tab-1',
      deps: { ...detachedFakes.deps, trpc: detachedTrpc.client }
    });
    roots.push(detached);
    detached.api.ensureServerPush();

    // The sidecar broadcasts every event to every window's stream.
    const payload = started();
    mainTrpc.push('oidcSignIn:started', payload);
    detachedTrpc.push('oidcSignIn:started', payload);
    await flush();

    expect(mainFakes.opener.urls).toEqual([AUTHORIZE]);
    expect(detachedFakes.opener.urls).toEqual([]);
  });
});
