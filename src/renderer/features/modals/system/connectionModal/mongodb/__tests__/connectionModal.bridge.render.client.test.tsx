/**
 * A bridge test for `connectionModal`, the widest of them and a pure unwrap: no refs, no
 * listeners, no state of its own. Roughly forty fields, most of them a `useField` paired with a
 * wrapped setter.
 *
 * Rather than enumerate all forty, this file covers the shapes that can actually break:
 *
 * - **Every setter is wrapped**, never handed out as a bare olas setter, which throws the moment
 *   it is detached. A representative set is pulled off the returned object by destructuring (the
 *   way a view does) and called from there.
 * - **The derived values follow.** `securityActive` / `advancedActive` / `generalHasError` and
 *   the error map are computeds; a bridge that read `.value` instead of subscribing would leave
 *   the tab badges and inline errors frozen at their first render.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { useConnectionModalBridge } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.bridge';
import { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { createAppEvents } from '@renderer/platform/events';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const EXISTING = [
  { id: 'conn-1', name: 'Local MongoDB' },
  { id: 'conn-2', name: 'Remote MongoDB' }
];

function makeDeps(opts: { filePath?: string | null } = {}) {
  const order: string[] = [];

  const connectionTree = {
    get: {
      query: async () => {
        await Promise.resolve();
        return EXISTING;
      }
    }
  };

  /** The profile routes the modal writes through. */
  const providerProfiles = {
    list: {
      query: async () => {
        await Promise.resolve();
        return EXISTING;
      }
    },
    test: {
      mutate: vi.fn(async () => {
        order.push('test');
      })
    },
    create: {
      mutate: vi.fn(async () => {
        order.push('add');
        return { id: 'new' };
      })
    },
    update: {
      mutate: vi.fn(async () => {
        order.push('edit');
        return { id: 'edited' };
      })
    }
  };

  const deps = {
    trpc: { connectionTree, providerProfiles },
    queryClient: {} as never,
    events: createAppEvents(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: {} as never,
    keybindings: {} as never,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {
      openFile: vi.fn(async () =>
        opts.filePath === undefined ? '/certs/client.pem' : opts.filePath
      ),
      openDirectory: vi.fn(),
      saveFileGrant: vi.fn()
    },
    formatter: {} as never,
    opener: {} as never,
    platform: { isMac: () => false },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, order, connectionTree };
}

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction and `renderHook` returns
 * as soon as React commits, so on a case that does not await, those promises resolve after the
 * test body returns and re-render the hook outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async (
  props: Record<string, unknown> = {},
  opts: { filePath?: string | null } = {}
) => {
  const fakes = makeDeps(opts);
  const ctrl = createTestController(connectionModalController, {
    deps: fakes.deps as never,
    props: { mode: 'add', modalId: 'connection-modal', ...props } as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  profilesQuery.setData(() => EXISTING as never);
  const view = renderHook(() => useConnectionModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ...fakes, ctrl };
};

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useConnectionModalBridge', () => {
  it('passes the mode and modal id straight through', async () => {
    const { result } = await mountBridge();

    expect(result.current.mode).toBe('add');
    expect(result.current.modalId).toBe('connection-modal');
  });

  it('starts on the general tab', async () => {
    const { result } = await mountBridge();
    expect(result.current.activeTab).toBe('general');
  });

  it('switches tabs through a wrapped setter', async () => {
    const { result } = await mountBridge();
    // Pulled off the object, as a destructuring view would — a raw olas setter throws
    // detached.
    const { setActiveTab } = result.current;

    await act(async () => setActiveTab('security'));
    await waitFor(() => expect(result.current.activeTab).toBe('security'));
  });

  it('types into the name field', async () => {
    const { result } = await mountBridge();
    const { setName } = result.current;

    await act(async () => setName('Staging'));
    await waitFor(() => expect(result.current.name).toBe('Staging'));
  });

  it('carries every general-tab setter', async () => {
    const { result } = await mountBridge();
    const { setColor, setHost, setPort, setDefaultDatabase } = result.current;

    await act(async () => {
      setColor('#ff0000');
      setHost('db.internal');
      setPort(27018);
      setDefaultDatabase('shop');
    });

    await waitFor(() => expect(result.current.host).toBe('db.internal'));
    expect(result.current.color).toBe('#ff0000');
    expect(result.current.port).toBe(27018);
    expect(result.current.defaultDatabase).toBe('shop');
  });

  it('switches between the URI and the individual-fields form', async () => {
    const { result } = await mountBridge();
    const { setConnectionMode, setUri } = result.current;

    await act(async () => setConnectionMode('uri'));
    await waitFor(() => expect(result.current.connectionMode).toBe('uri'));

    await act(async () => setUri('mongodb://db.internal:27017/shop'));
    await waitFor(() => expect(result.current.uri).toBe('mongodb://db.internal:27017/shop'));
  });

  it('carries the credential setters for the standard auth methods', async () => {
    const { result } = await mountBridge();
    const { setAuthMethod, setUsername, setPassword, setAuthSource } = result.current;

    await act(async () => setAuthMethod('username-password'));
    await waitFor(() => expect(result.current.authMethod).toBe('username-password'));

    await act(async () => {
      setUsername('admin');
      setPassword('hunter2');
      setAuthSource('admin');
    });
    await waitFor(() => expect(result.current.username).toBe('admin'));
    expect(result.current.password).toBe('hunter2');
    expect(result.current.authSource).toBe('admin');
  });

  it('carries the enterprise credential setters too', async () => {
    const { result } = await mountBridge();
    const {
      setX509CertificatePath,
      setX509Passphrase,
      setLDAPUsername,
      setKerberosServiceName,
      setKerberosCredentialCache
    } = result.current;

    await act(async () => {
      setX509CertificatePath('/certs/a.pem');
      setX509Passphrase('secret');
      setLDAPUsername('ldap-user');
      setKerberosServiceName('mongodb');
      setKerberosCredentialCache('/tmp/krb5cc');
    });

    await waitFor(() => expect(result.current.x509CertificatePath).toBe('/certs/a.pem'));
    expect(result.current.x509Passphrase).toBe('secret');
    expect(result.current.ldapUsername).toBe('ldap-user');
    expect(result.current.kerberosServiceName).toBe('mongodb');
    expect(result.current.kerberosCredentialCache).toBe('/tmp/krb5cc');
  });

  it('browses for a certificate and writes the chosen path back', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.browseX509Certificate());
    await waitFor(() => expect(result.current.x509CertificatePath).toBe('/certs/client.pem'));
  });

  it('leaves the path alone when the file picker is cancelled', async () => {
    const { result } = await mountBridge({}, { filePath: null });

    await act(async () => result.current.browseX509Certificate());
    expect(result.current.x509CertificatePath).toBe('');
  });

  it('returns void from the browse handlers the view wires to onClick', async () => {
    const { result, ctrl } = await mountBridge();

    // `act` around the CALLS, not the assertions: each opens a file dialog and writes the
    // resulting path back, and that write fans straight out to the mounted hook. The return
    // values are still what is asserted, unchanged.
    const returned: unknown[] = [];
    act(() => {
      returned.push(
        result.current.browseX509Certificate(),
        result.current.browseKerberosCredentialCache()
      );
    });
    expect(returned).toEqual([undefined, undefined]);

    await act(async () => {
      await ctrl.waitForIdle();
    });
  });

  it('surfaces a validation error once validation runs, and clears it again', async () => {
    const { result } = await mountBridge();
    expect(result.current.generalHasError).toBe(false);

    // Errors are written by validation, not by typing — "Test connection" is the
    // cheapest way to run it. `generalHasError` then watches the uri and host entries,
    // the two fields that live on the general tab.
    await act(async () => {
      result.current.setConnectionMode('uri');
      result.current.setUri('not a mongodb uri');
    });
    await act(async () => {
      await result.current.handleTestConnection();
    });

    await waitFor(() => expect(result.current.generalHasError).toBe(true));
    expect(result.current.errors.uri).toBeTruthy();

    await act(async () => result.current.setUri('mongodb://db.internal:27017/shop'));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    await waitFor(() => expect(result.current.generalHasError).toBe(false));
  });

  it('lights the Security tab once SSH or TLS is switched on', async () => {
    const { result } = await mountBridge();
    expect(result.current.securityActive).toBe(false);

    await act(async () => result.current.setSshEnabled(true));
    await waitFor(() => expect(result.current.securityActive).toBe(true));

    await act(async () => result.current.setSshEnabled(false));
    await waitFor(() => expect(result.current.securityActive).toBe(false));

    await act(async () => result.current.setSslEnabled(true));
    await waitFor(() => expect(result.current.securityActive).toBe(true));
  });

  it('lights the Advanced tab for a replica set or write protection', async () => {
    const { result } = await mountBridge();
    expect(result.current.advancedActive).toBe(false);

    await act(async () => result.current.setWriteProtectionEnabled(true));
    await waitFor(() => expect(result.current.advancedActive).toBe(true));
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setName('Staging'));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.mode).toBe('add'));
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
