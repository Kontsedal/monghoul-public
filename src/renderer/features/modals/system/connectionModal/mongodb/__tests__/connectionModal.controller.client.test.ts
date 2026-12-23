/**
 * Controller tests for the connection modal, on the olas harness: the deps are one plain object.
 * The *writes* are inspectable, so the cases are about what the controller sends, in what order,
 * and what it does with the answer. The pure `buildConnectionData` / `buildUriFromForm` cases
 * live in `connectionModal.helpers.client.test.ts`.
 *
 * Two things worth knowing before adding a case:
 *
 * 1. **No queries.** This controller has no `createQuery`, so there is nothing to flush at
 *    construction: `await` on the returned promise is the whole mechanic.
 * 2. **`isLoading` is controller-owned**, not `mutation.isPending`. `handleCancelRequest` is
 *    what proves the difference.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import type { ConnectionModalControllerProps } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { createAppEvents } from '@renderer/platform/events';
import {
  fromMongoProfileInput,
  type MongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionData } from '@shared/types';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { profileViewOf } from '@tests/helpers/client/profileView';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const MODAL_ID = 'modal-1';

/**
 * The save path's tree refresh. The seam is the olas query handle itself, spied per test so the
 * refresh keeps its place in `order`, and so `holdInvalidate` can still make "the close waits
 * for the refresh" observable. Module-scope + `beforeEach` because a spy re-created inside
 * `makeDeps` would accumulate calls across tests. The controller's second half,
 * `refreshSidebarSection('connections')`, needs no stub: no client binds `sidebarTreeQuery` in
 * this file, so it marks stale and resolves at once.
 */
let invalidateTree: MockInstance;
let refreshSection: MockInstance;
let orderUnderTest: string[] = [];
beforeEach(() => {
  invalidateTree = vi.spyOn(profilesQuery, 'invalidate').mockImplementation(async () => {
    orderUnderTest.push('invalidate');
  });
  // The save path's SECOND half: the sidebar's connections section is a separate olas query that
  // would otherwise keep showing the old list.
  refreshSection = vi
    .spyOn(sidebarTree, 'refreshSidebarSection')
    .mockImplementation(async (_trpc, section) => {
      orderUnderTest.push(`refresh:sidebarTree.${section}`);
    });
});
afterEach(() => {
  invalidateTree.mockRestore();
  refreshSection.mockRestore();
});

const EXISTING = [
  { id: 'conn-1', name: 'Local MongoDB' },
  { id: 'conn-2', name: 'Remote MongoDB' }
];

/**
 * `connectionTree.get` is olas-owned: the controller subscribes it and derives
 * `existingConnections` (the name-dedup set) itself. Tests seed the shared cache: the holder is
 * what the fetcher resolves to (so the save path's real `profilesQuery.invalidate()`, which this
 * controller *awaits* before closing, settles to the same value instead of hanging), and
 * `setData` makes the seed visible to synchronous reads at once. Must run AFTER construction: a
 * module-scope `setData` fans out to bound clients only.
 */
let treeHolder: unknown[] = EXISTING;
const seedConnections = (rows: unknown[]) => {
  treeHolder = rows;
  profilesQuery.setData(() => rows as never);
  // The name check reads the safe summaries; `{id, name}` is all it reads.
  providerProfilesListQuery.setData(() => rows as never);
};

/** The nested tree the cached rows are read off; set before a mount that reads it. */
let catalogTree: unknown[] = [];

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'conn-edit-1',
    uri: 'mongodb://myhost:27018/mydb',
    name: 'My Connection',
    ...overrides
  } as ConnectionData;
}

type WriteName = 'test' | 'add' | 'edit' | 'display';

interface DepsOptions {
  /** Rejections per write, so one test can fail exactly one procedure. */
  fail?: Partial<Record<WriteName, unknown>>;
  /** Never-resolving writes, for the in-flight cases. */
  hang?: WriteName[];
  /**
   * Writes that block until the test releases them **per call**, so overlapping
   * attempts on the same procedure can be settled out of order.
   */
  gate?: WriteName[];
  /** What the file picker resolves with; `null` is the user cancelling. */
  filePath?: string | null;
  /** What `deps.confirm.ask` answers. Defaults to true — the user says go ahead. */
  confirmAnswer?: boolean;
}

function makeDeps(opts: DepsOptions = {}) {
  /** Every observable side effect, in the order it happened. */
  const order: string[] = [];

  const toast = {
    success: vi.fn((message: string) => {
      order.push(`toast.success:${message}`);
    }),
    error: vi.fn((message: string) => {
      order.push(`toast.error:${message}`);
    }),
    info: vi.fn(),
    warning: vi.fn()
  };

  const modals = {
    close: vi.fn((id: string) => {
      order.push(`close:${id}`);
    }),
    closeAll: vi.fn(),
    openRegistry: vi.fn()
  };

  // The save path's tree refresh is spied at module scope (see `invalidateTree` there); point
  // it at *this* deps set's `order` so the refresh keeps its place in the sequence.
  orderUnderTest = order;

  /**
   * Make the refresh hang until the returned function is called, which is how the
   * "close waits for the refresh" ordering becomes observable at all.
   */
  function holdInvalidate(): () => void {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    invalidateTree.mockImplementation(async () => {
      order.push('invalidate');
      await gate;
    });
    return release;
  }

  const dialog = {
    openFile: vi.fn(async (_fileType: string) =>
      opts.filePath === undefined ? '/picked/file.pem' : opts.filePath
    ),
    openDirectory: vi.fn(),
    saveFileGrant: vi.fn()
  };

  /** One release function per gated call, in call order. */
  const gates: Record<WriteName, (() => void)[]> = { test: [], add: [], edit: [], display: [] };

  async function settle(name: WriteName) {
    if (opts.hang?.includes(name)) await new Promise(() => {});
    if (opts.gate?.includes(name)) {
      await new Promise<void>((resolve) => {
        gates[name].push(resolve);
      });
    }
    const failure = opts.fail?.[name];
    if (failure !== undefined) throw failure;
    return { success: true };
  }

  const connectionTree = {
    get: {
      query: async () => {
        await Promise.resolve();
        return treeHolder;
      }
    }
  };

  /** The profile routes the modal writes through. */
  const providerProfiles = {
    list: {
      query: async () => {
        await Promise.resolve();
        return treeHolder;
      }
    },
    test: {
      mutate: vi.fn(async (_vars: unknown, _o?: unknown) => {
        order.push('test');
        return settle('test');
      })
    },
    create: {
      mutate: vi.fn(async (_vars: unknown, _o?: unknown) => {
        order.push('add');
        return settle('add');
      })
    },
    update: {
      mutate: vi.fn(async (_vars: unknown, _o?: unknown) => {
        order.push('edit');
        return settle('edit');
      })
    },
    updateDisplay: {
      mutate: vi.fn(async (_vars: unknown, _o?: unknown) => {
        order.push('display');
        return settle('display');
      })
    },
    /** What a Reload reads: the view `profileHolder` names. */
    get: {
      query: vi.fn(async (_vars: { connectionId: string }) => {
        await Promise.resolve();
        if (!profileHolder) throw new Error('Connection not found');
        return profileHolder;
      })
    },
    forgetHostKey: {
      mutate: vi.fn(async (_vars: unknown, _o?: unknown) => {
        order.push('forgetHostKey');
        return undefined;
      })
    }
  };

  const confirm = {
    ask: vi.fn(async (request: { title: string; message: string }) => {
      order.push(`confirm:${request.title}`);
      return opts.confirmAnswer ?? true;
    })
  };

  const operations = {
    cancelTask: {
      mutate: vi.fn(async (_vars: { operationId: string }, _o?: unknown) => {
        order.push('cancelTask');
        return { stopped: true };
      })
    }
  };

  const deps = {
    // The name suggestions read the edited connection's cached rows.
    trpc: {
      connectionTree,
      providerProfiles,
      operations,
      providerCatalog: fakeCatalogRoutes(() => catalogTree)
    },
    queryClient: {} as never,
    events: createAppEvents(),
    toast,
    modals,
    confirm,
    keybindings: {} as never,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog,
    formatter: {} as never,
    opener: {} as never,
    platform: { isMac: () => false },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return {
    deps,
    connectionTree,
    providerProfiles,
    operations,
    toast,
    modals,
    confirm,
    dialog,
    get invalidateTree() {
      return invalidateTree;
    },
    order,
    gates,
    holdInvalidate
  };
}

/**
 * Construct a controller with the connection list already in the shared cache, which is what
 * its own `connectionTree.get` subscription reads.
 */
function mount(props: Partial<ConnectionModalControllerProps> = {}, opts: DepsOptions = {}) {
  const fakes = makeDeps(opts);
  const c = createTestController(connectionModalController, {
    deps: fakes.deps as never,
    props: { mode: 'add', modalId: MODAL_ID, ...props }
  });
  seedConnections(EXISTING);
  return { ...fakes, c };
}

/** Opens the editor as the sidebar does: with the connection's safe view. */
const mountEdit = (connection: ConnectionData = makeConnection(), opts: DepsOptions = {}) =>
  mount({ mode: 'edit', profile: profileViewOf(connection) }, opts);

/** The view a Reload reads; `null` makes the read fail. */
let profileHolder: ReturnType<typeof profileViewOf> | null = null;

/**
 * Changes a setting that is not the name or the color, so an edit's save is a configuration write
 * (`update`) rather than a display save (`updateDisplay`).
 */
const changeSetting = (c: { api: { timeoutMs: { set(value: number): void } } }) =>
  c.api.timeoutMs.set(45000);

/** Let queued microtasks and the current macrotask turn settle. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The payload the nth call of a write carried, in the modal's own shape. The profile routes take
 * the strict input, and `fromMongoProfileInput` is the server's inverse of the modal's mapping, so
 * a case can still read `password` or `name` off what was sent.
 */
function varsOf(mock: { mock: { calls: unknown[][] } }, index = 0): Record<string, unknown> {
  const sent = mock.mock.calls[index]?.[0] as
    | { profile?: MongoProfileInput; operationId?: string; connectionId?: string }
    | undefined;
  if (!sent?.profile) return sent as Record<string, unknown>;
  const { profile, operationId, connectionId } = sent;
  return {
    ...fromMongoProfileInput(profile),
    ...(operationId ? { operationId } : {}),
    ...(connectionId ? { id: connectionId } : {})
  };
}

describe('connectionModalController — initial state, add mode', () => {
  it('seeds the general tab', () => {
    const { c } = mount();
    expect(c.api.connectionMode.value).toBe('uri');
    expect(c.api.activeTab.value).toBe('general');
    expect(c.api.name.value).toBe('');
    expect(c.api.uri.value).toBe('mongodb://localhost:27017');
    expect(c.api.color.value).toBe('');
    expect(c.api.host.value).toBe('localhost');
    expect(c.api.port.value).toBe(27017);
    expect(c.api.srvMode.value).toBe(false);
    expect(c.api.defaultDatabase.value).toBe('');
    c.dispose();
  });

  it('seeds the auth fields', () => {
    const { c } = mount();
    expect(c.api.authMethod.value).toBe('none');
    expect(c.api.username.value).toBe('');
    expect(c.api.password.value).toBe('');
    expect(c.api.authSource.value).toBe('admin');
    // A signal, not a constant: the setting is real and has a checkbox.
    expect(c.api.savePassword.value).toBe(true);
    expect(c.api.kerberosServiceName.value).toBe('mongodb');
    c.dispose();
  });

  it('seeds the security tab off', () => {
    const { c } = mount();
    expect(c.api.sshEnabled.value).toBe(false);
    expect(c.api.sshPort.value).toBe(22);
    expect(c.api.sshAuthMethod.value).toBe('password');
    expect(c.api.sslEnabled.value).toBe(false);
    expect(c.api.allowInvalidCertificates.value).toBe(false);
    c.dispose();
  });

  it('seeds the advanced tab', () => {
    const { c } = mount();
    expect(c.api.connectionType.value).toBe('direct');
    expect(c.api.readPreference.value).toBe('primary');
    expect(c.api.timeoutMs.value).toBe(30000);
    expect(c.api.resultCap.value).toBeUndefined();
    expect(c.api.autoExplain.value).toBe(true);
    // On by default.
    expect(c.api.autoRunOnOpen.value).toBe(true);
    // Stage edits is off by default for MongoDB.
    expect(c.api.stageEdits.value).toBe(false);
    expect(c.api.autoSchemaAnalysis.value).toBe('default');
    expect(c.api.schemaSampleSize.value).toBe('default');
    expect(c.api.writeProtectionEnabled.value).toBe(false);
    c.dispose();
  });

  it('setTimeoutSeconds converts and clamps into timeoutMs', () => {
    // The wiring, not the rule: `timeoutMsFromSecondsInput` has its own cases in
    // `connectionModal.helpers.client.test.ts`. What this pins is that the setter the view calls reaches
    // the signal `buildConnectionData` reads.
    const { c } = mount();
    c.api.setTimeoutSeconds('45');
    expect(c.api.timeoutMs.value).toBe(45_000);
    c.api.setTimeoutSeconds('5000');
    expect(c.api.timeoutMs.value).toBe(3_600_000);
    c.api.setTimeoutSeconds('');
    expect(c.api.timeoutMs.value).toBe(1000);
    c.dispose();
  });

  it('hides the three system databases by default — add mode only', () => {
    const { c } = mount();
    expect(c.api.filteredDatabases.value).toEqual(['admin', 'config', 'local']);
    expect(c.api.dbFilterMode.value).toBe('ignore');
    expect(c.api.collectionFilterMode.value).toBe('ignore');
    expect(c.api.filteredCollections.value).toEqual([]);
    c.dispose();
  });

  it('starts with no test result and no errors', () => {
    const { c } = mount();
    expect(c.api.testStatus.value).toBe('idle');
    expect(c.api.errors.value).toEqual({});
    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });

  it('exposes mode and the modal id it was constructed with', () => {
    const { c } = mount();
    expect(c.api.mode).toBe('add');
    expect(c.api.modalId).toBe(MODAL_ID);
    c.dispose();
  });

  it('starts with every tab indicator off', () => {
    const { c } = mount();
    expect(c.api.securityActive.value).toBe(false);
    expect(c.api.advancedActive.value).toBe(false);
    expect(c.api.generalHasError.value).toBe(false);
    c.dispose();
  });
});

describe('connectionModalController — initial state, edit mode', () => {
  it('populates name and uri from the connection', () => {
    const { c } = mountEdit();
    expect(c.api.name.value).toBe('My Connection');
    expect(c.api.uri.value).toBe('mongodb://myhost:27018/mydb');
    expect(c.api.mode).toBe('edit');
    c.dispose();
  });

  it('populates host and port from a form-mode connection', () => {
    const { c } = mountEdit(
      makeConnection({ connectionMode: 'form', host: 'db.example.com', port: 27019 })
    );
    expect(c.api.host.value).toBe('db.example.com');
    expect(c.api.port.value).toBe(27019);
    expect(c.api.connectionMode.value).toBe('form');
    c.dispose();
  });

  it('populates auth fields', () => {
    const { c } = mountEdit(
      makeConnection({
        authMethod: 'scram-sha-256',
        username: 'admin',
        password: 'secret',
        authSource: 'mydb'
      })
    );
    expect(c.api.authMethod.value).toBe('scram-sha-256');
    expect(c.api.username.value).toBe('admin');
    // The box never holds a stored secret: it starts empty and says one is saved.
    expect(c.api.password.value).toBe('');
    expect(c.api.secrets.value.password).toBe('stored');
    expect(c.api.authSource.value).toBe('mydb');
    c.dispose();
  });

  it('populates SSH config', () => {
    const { c } = mountEdit(
      makeConnection({
        sshConfig: {
          enabled: true,
          host: 'bastion.example.com',
          port: 2222,
          username: 'tunnel',
          authMethod: 'privateKey',
          privateKeyPath: '/home/user/.ssh/id_rsa'
        }
      })
    );
    expect(c.api.sshEnabled.value).toBe(true);
    expect(c.api.sshHost.value).toBe('bastion.example.com');
    expect(c.api.sshPort.value).toBe(2222);
    expect(c.api.sshUsername.value).toBe('tunnel');
    expect(c.api.sshAuthMethod.value).toBe('privateKey');
    expect(c.api.sshPrivateKeyPath.value).toBe('/home/user/.ssh/id_rsa');
    // An enabled tunnel lights the Security tab.
    expect(c.api.securityActive.value).toBe(true);
    c.dispose();
  });

  it('populates SSL config', () => {
    const { c } = mountEdit(
      makeConnection({
        sslConfig: {
          enabled: true,
          allowInvalidCertificates: true,
          caCertificatePath: '/certs/ca.pem'
        }
      })
    );
    expect(c.api.sslEnabled.value).toBe(true);
    expect(c.api.allowInvalidCertificates.value).toBe(true);
    expect(c.api.caCertificatePath.value).toBe('/certs/ca.pem');
    c.dispose();
  });

  it('populates replica set config', () => {
    const { c } = mountEdit(
      makeConnection({
        connectionType: 'replica-set',
        replicaSetName: 'rs0',
        readPreference: 'secondaryPreferred'
      })
    );
    expect(c.api.connectionType.value).toBe('replica-set');
    expect(c.api.replicaSetName.value).toBe('rs0');
    expect(c.api.readPreference.value).toBe('secondaryPreferred');
    // A replica set lights the Advanced tab.
    expect(c.api.advancedActive.value).toBe(true);
    c.dispose();
  });

  it('populates write protection', () => {
    const { c } = mountEdit(
      makeConnection({
        writeProtection: {
          enabled: true,
          protectedDatabases: ['production'],
          protectedCollections: ['users']
        }
      })
    );
    expect(c.api.writeProtectionEnabled.value).toBe(true);
    expect(c.api.protectedDatabases.value).toEqual(['production']);
    expect(c.api.protectedCollections.value).toEqual(['users']);
    c.dispose();
  });

  it('populates the color', () => {
    const { c } = mountEdit(makeConnection({ color: '#ef4444' }));
    expect(c.api.color.value).toBe('#ef4444');
    c.dispose();
  });

  it('populates AWS IAM fields', () => {
    const { c } = mountEdit(
      makeConnection({
        authMethod: 'aws-iam',
        awsAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        awsSecretAccessKey: 'secret123',
        awsSessionToken: 'token456'
      })
    );
    expect(c.api.awsAccessKeyId.value).toBe('AKIAIOSFODNN7EXAMPLE');
    expect([c.api.awsSecretAccessKey.value, c.api.awsSessionToken.value]).toEqual(['', '']);
    expect([c.api.secrets.value.awsSecretAccessKey, c.api.secrets.value.awsSessionToken]).toEqual([
      'stored',
      'stored'
    ]);
    c.dispose();
  });

  it('populates Kerberos fields', () => {
    const { c } = mountEdit(
      makeConnection({
        authMethod: 'kerberos',
        kerberosServiceName: 'mongo',
        kerberosCredentialCache: '/tmp/krb5cc_1000'
      })
    );
    expect(c.api.kerberosServiceName.value).toBe('mongo');
    expect(c.api.kerberosCredentialCache.value).toBe('/tmp/krb5cc_1000');
    c.dispose();
  });

  it('populates X.509 fields', () => {
    const { c } = mountEdit(
      makeConnection({
        authMethod: 'x509',
        x509CertificatePath: '/certs/client.pem',
        x509CertificatePassphrase: 'pass123'
      })
    );
    expect(c.api.x509CertificatePath.value).toBe('/certs/client.pem');
    expect(c.api.x509Passphrase.value).toBe('');
    expect(c.api.secrets.value.x509CertificatePassphrase).toBe('stored');
    c.dispose();
  });

  it('populates the LDAP username', () => {
    const { c } = mountEdit(
      makeConnection({ authMethod: 'ldap', ldapUsername: 'cn=admin,dc=example,dc=com' })
    );
    expect(c.api.ldapUsername.value).toBe('cn=admin,dc=example,dc=com');
    c.dispose();
  });

  it('leaves the database filter empty when the connection has none', () => {
    const { c } = mountEdit(makeConnection({ filteredDatabases: undefined }));
    expect(c.api.filteredDatabases.value).toEqual([]);
    c.dispose();
  });

  it('keeps an empty uri empty rather than seeding the localhost default', () => {
    const { c } = mountEdit(makeConnection({ uri: '' }));
    expect(c.api.uri.value).toBe('');
    c.dispose();
  });

  it('turns SRV mode on for a mongodb+srv connection', () => {
    const { c } = mountEdit(makeConnection({ uri: 'mongodb+srv://cluster0.example.net/shop' }));
    expect(c.api.srvMode.value).toBe(true);
    c.dispose();
  });

  it('recovers the params the form has no field for, so a save does not drop them', () => {
    // `extraParams` is the only seed parsed out of the stored URI; every other
    // form value comes from its own stored field (here, `defaultDatabase`).
    const { c } = mountEdit(
      makeConnection({
        connectionMode: 'form',
        host: 'db.example.com',
        defaultDatabase: 'shop',
        uri: 'mongodb://db.example.com:27017/shop?retryWrites=true&w=majority'
      })
    );
    expect(c.api.buildUriFromForm()).toBe(
      'mongodb://db.example.com:27017/shop?retryWrites=true&w=majority'
    );
    c.dispose();
  });
});

describe('connectionModalController — form fields', () => {
  it('round-trips every text field', () => {
    const { c } = mount();
    const fields = [
      ['name', 'New Name'],
      ['uri', 'mongodb://other:27017'],
      ['host', 'db.example.com'],
      ['defaultDatabase', 'mydb'],
      ['username', 'admin'],
      ['password', 'secret'],
      ['authSource', 'mydb'],
      ['x509CertificatePath', '/certs/client.pem'],
      ['x509Passphrase', 'pass'],
      ['ldapUsername', 'cn=admin'],
      ['kerberosServiceName', 'mongo'],
      ['kerberosCredentialCache', '/tmp/krb5'],
      ['awsAccessKeyId', 'AKID'],
      ['awsSecretAccessKey', 'secret'],
      ['awsSessionToken', 'token'],
      ['sshHost', 'bastion.example.com'],
      ['sshUsername', 'tunnel'],
      ['sshPassword', 'sshpass'],
      ['sshPrivateKeyPath', '/home/user/.ssh/id_rsa'],
      ['caCertificatePath', '/certs/ca.pem'],
      ['replicaSetName', 'rs0'],
      ['newProtectedDbInput', 'prod'],
      ['newProtectedCollInput', 'users'],
      ['newCollectionInput', 'orders']
    ] as const;

    for (const [key, value] of fields) {
      c.api[key].set(value);
      expect(c.api[key].value, key).toBe(value);
    }
    c.dispose();
  });

  it('round-trips the non-text values', () => {
    const { c } = mount();
    c.api.color.set('#3b82f6');
    c.api.port.set(27018);
    c.api.srvMode.set(true);
    c.api.sshPort.set(2222);
    c.api.sshAuthMethod.set('privateKey');
    c.api.timeoutMs.set(60000);
    c.api.resultCap.set(500);
    c.api.autoExplain.set(false);
    c.api.autoRunOnOpen.set(true);
    c.api.autoSchemaAnalysis.set('on');
    c.api.schemaSampleSize.set(500);

    expect(c.api.color.value).toBe('#3b82f6');
    expect(c.api.port.value).toBe(27018);
    expect(c.api.srvMode.value).toBe(true);
    expect(c.api.sshPort.value).toBe(2222);
    expect(c.api.sshAuthMethod.value).toBe('privateKey');
    expect(c.api.timeoutMs.value).toBe(60000);
    expect(c.api.resultCap.value).toBe(500);
    expect(c.api.autoExplain.value).toBe(false);
    expect(c.api.autoRunOnOpen.value).toBe(true);
    expect(c.api.autoSchemaAnalysis.value).toBe('on');
    expect(c.api.schemaSampleSize.value).toBe(500);
    c.dispose();
  });

  it('switches connection mode and tabs', () => {
    const { c } = mount();
    c.api.connectionMode.set('form');
    expect(c.api.connectionMode.value).toBe('form');
    c.api.activeTab.set('security');
    expect(c.api.activeTab.value).toBe('security');
    c.api.activeTab.set('advanced');
    expect(c.api.activeTab.value).toBe('advanced');
    c.dispose();
  });

  it('manages the four list fields', () => {
    const { c } = mount();
    c.api.protectedDatabases.set(['production', 'staging']);
    c.api.protectedCollections.set(['users', 'orders']);
    c.api.filteredDatabases.set(['admin', 'test']);
    c.api.filteredCollections.set(['system.users']);
    c.api.dbFilterMode.set('allow');
    c.api.collectionFilterMode.set('allow');

    expect(c.api.protectedDatabases.value).toEqual(['production', 'staging']);
    expect(c.api.protectedCollections.value).toEqual(['users', 'orders']);
    expect(c.api.filteredDatabases.value).toEqual(['admin', 'test']);
    expect(c.api.filteredCollections.value).toEqual(['system.users']);
    expect(c.api.dbFilterMode.value).toBe('allow');
    expect(c.api.collectionFilterMode.value).toBe('allow');
    c.dispose();
  });

  it('retains auth-specific fields when switching auth methods', () => {
    const { c } = mount();
    c.api.authMethod.set('username-password');
    c.api.username.set('admin');
    c.api.password.set('secret');

    c.api.authMethod.set('kerberos');
    c.api.kerberosServiceName.set('mongodb');

    c.api.authMethod.set('username-password');
    expect(c.api.username.value).toBe('admin');
    expect(c.api.password.value).toBe('secret');
    c.dispose();
  });

  it('accepts every auth method — the gate lives in the view, not here', () => {
    const { c } = mount();
    for (const method of [
      'username-password',
      'scram-sha-1',
      'scram-sha-256',
      'x509',
      'ldap',
      'kerberos',
      'aws-iam',
      'none'
    ] as const) {
      c.api.authMethod.set(method);
      expect(c.api.authMethod.value).toBe(method);
    }
    c.dispose();
  });
});

describe('connectionModalController — tab indicators', () => {
  it('securityActive tracks either of SSH and SSL', () => {
    const { c } = mount();
    c.api.sslEnabled.set(true);
    expect(c.api.securityActive.value).toBe(true);
    c.api.sslEnabled.set(false);
    expect(c.api.securityActive.value).toBe(false);
    c.api.sshEnabled.set(true);
    expect(c.api.securityActive.value).toBe(true);
    c.dispose();
  });

  it('advancedActive tracks either of replica-set and write protection', () => {
    const { c } = mount();
    c.api.connectionType.set('replica-set');
    expect(c.api.advancedActive.value).toBe(true);
    c.api.connectionType.set('direct');
    expect(c.api.advancedActive.value).toBe(false);
    c.api.writeProtectionEnabled.set(true);
    expect(c.api.advancedActive.value).toBe(true);
    c.dispose();
  });

  it('Stage edits seeds from the profile and lights the Advanced tab', () => {
    const { c } = mountEdit(makeConnection({ stageEdits: true }));
    expect(c.api.stageEdits.value).toBe(true);
    expect(c.api.advancedActive.value).toBe(true);
    c.api.stageEdits.set(false);
    expect(c.api.advancedActive.value).toBe(false);
    c.dispose();
  });
});

describe('connectionModalController — the auth method', () => {
  it('takes the method the user picks', () => {
    const { c } = mount({});
    c.api.selectAuthMethod('scram-sha-256');
    expect(c.api.authMethod.value).toBe('scram-sha-256');

    c.api.selectAuthMethod('kerberos');
    expect(c.api.authMethod.value).toBe('kerberos');
    c.dispose();
  });
});

describe('connectionModalController — applyParsedUri', () => {
  it('parses a basic mongodb:// URI', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://myhost:27018/testdb');
    expect(c.api.host.value).toBe('myhost');
    expect(c.api.port.value).toBe(27018);
    expect(c.api.defaultDatabase.value).toBe('testdb');
    expect(c.api.authMethod.value).toBe('none');
    c.dispose();
  });

  it('parses credentials, decoding percent escapes', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://admin:pass%40word@myhost:27017/admin');
    expect(c.api.username.value).toBe('admin');
    expect(c.api.password.value).toBe('pass@word');
    expect(c.api.authMethod.value).toBe('username-password');
    expect(c.api.defaultDatabase.value).toBe('admin');
    c.dispose();
  });

  /**
   * Switching an existing connection to Individual Fields must not blank its password.
   *
   * The mode button calls `applyParsedUri(ctrl.uri)`, and `ctrl.uri` is the STORED URI, which
   * carries no credential. An unconditional set would empty the password field, and the form-mode
   * save that followed would read that empty string as an intent to clear and delete the stored
   * credential. A parsed credential still wins; a URI with none says nothing.
   */
  it('keeps a typed password when the URI carries none', () => {
    const { c } = mountEdit({
      ...makeConnection(),
      connectionMode: 'uri',
      uri: 'mongodb://app@localhost:27017',
      password: 'hunter2'
    });
    c.api.password.set('hunter2');

    c.api.applyParsedUri('mongodb://app@localhost:27017');

    expect(c.api.password.value).toBe('hunter2');
    c.dispose();
  });

  it('still lets a URI that DOES carry a credential replace it', () => {
    const { c } = mountEdit({
      ...makeConnection(),
      connectionMode: 'uri',
      uri: 'mongodb://app@localhost:27017',
      password: 'old'
    });

    c.api.applyParsedUri('mongodb://app:pasted@localhost:27017');

    expect(c.api.password.value).toBe('pasted');
    c.dispose();
  });

  it('maps every authMechanism to its auth method', () => {
    const { c } = mount();
    const cases = [
      ['SCRAM-SHA-256', 'scram-sha-256'],
      ['SCRAM-SHA-1', 'scram-sha-1'],
      ['MONGODB-X509', 'x509'],
      ['PLAIN', 'ldap'],
      ['GSSAPI', 'kerberos'],
      ['MONGODB-AWS', 'aws-iam']
    ] as const;

    for (const [mechanism, method] of cases) {
      c.api.applyParsedUri(`mongodb://user:pass@host:27017/?authMechanism=${mechanism}`);
      expect(c.api.authMethod.value, mechanism).toBe(method);
    }
    c.dispose();
  });

  /**
   * A pasted MONGODB-AWS string keeps its credentials in the userinfo, and this dialog keeps them
   * in the AWS fields.
   *
   * Atlas hands out `mongodb+srv://<access key>:<secret>@cluster/?authMechanism=MONGODB-AWS`, so
   * mapping the mechanism alone is only half the paste: the key would land in `username` and
   * `password`, the AWS fields would stay empty, and the app would refuse its own paste with "AWS
   * Access Key ID is required" before it dialled.
   */
  it('routes a pasted AWS key into the AWS fields, and clears the user fields', () => {
    const { c } = mount();
    c.api.applyParsedUri(
      'mongodb+srv://AKIAIOSFODNN7EXAMPLE:wJalrXUtnFEMI@cluster0.ab12c.mongodb.net/?authSource=$external&authMechanism=MONGODB-AWS'
    );
    expect(c.api.authMethod.value).toBe('aws-iam');
    expect(c.api.awsAccessKeyId.value).toBe('AKIAIOSFODNN7EXAMPLE');
    expect(c.api.awsSecretAccessKey.value).toBe('wJalrXUtnFEMI');
    // Left behind, an access key here would reach the driver as a database user on the next
    // method switch.
    expect(c.api.username.value).toBe('');
    expect(c.api.password.value).toBe('');
    c.dispose();
  });

  it('takes a temporary credential out of authMechanismProperties', () => {
    const { c } = mount();
    c.api.applyParsedUri(
      'mongodb://AKID:SECRET@host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:FwoGZXIvExample'
    );
    expect(c.api.awsSessionToken.value).toBe('FwoGZXIvExample');
    c.dispose();
  });

  it('leaves a non-AWS paste putting its credentials in the user fields', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://dbuser:dbpass@host:27017/?authMechanism=SCRAM-SHA-256');
    expect(c.api.username.value).toBe('dbuser');
    expect(c.api.password.value).toBe('dbpass');
    expect(c.api.awsAccessKeyId.value).toBe('');
    c.dispose();
  });

  it('reads authSource off the URI', () => {
    const { c } = mount();
    c.api.applyParsedUri(
      'mongodb://user:pass@host:27017/?authMechanism=SCRAM-SHA-256&authSource=admin'
    );
    expect(c.api.authSource.value).toBe('admin');
    c.dispose();
  });

  it('turns SSL on for ssl=true and for tls=true', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://host:27017/?ssl=true');
    expect(c.api.sslEnabled.value).toBe(true);

    c.api.applyParsedUri('mongodb://host:27017');
    expect(c.api.sslEnabled.value).toBe(false);

    c.api.applyParsedUri('mongodb://host:27017/?tls=true');
    expect(c.api.sslEnabled.value).toBe(true);
    c.dispose();
  });

  it('parses tlsAllowInvalidCertificates', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://host:27017/?ssl=true&tlsAllowInvalidCertificates=true');
    expect(c.api.allowInvalidCertificates.value).toBe(true);
    c.dispose();
  });

  it('parses replicaSet, which also switches the connection type', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://host:27017/?replicaSet=rs0');
    expect(c.api.connectionType.value).toBe('replica-set');
    expect(c.api.replicaSetName.value).toBe('rs0');
    c.dispose();
  });

  it('parses readPreference and falls back to primary for an unknown value', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb://host:27017/?readPreference=secondaryPreferred');
    expect(c.api.readPreference.value).toBe('secondaryPreferred');

    c.api.applyParsedUri('mongodb://host:27017/?readPreference=invalid');
    expect(c.api.readPreference.value).toBe('primary');
    c.dispose();
  });

  it('parses a mongodb+srv:// URI', () => {
    const { c } = mount();
    c.api.applyParsedUri('mongodb+srv://cluster0.example.net/mydb');
    expect(c.api.srvMode.value).toBe(true);
    expect(c.api.host.value).toBe('cluster0.example.net');
    expect(c.api.defaultDatabase.value).toBe('mydb');
    c.dispose();
  });

  it('does not apply anything for an invalid URI', () => {
    const { c } = mount();
    const hostBefore = c.api.host.value;
    c.api.applyParsedUri('not-a-valid-uri');
    expect(c.api.host.value).toBe(hostBefore);
    c.dispose();
  });
});

describe('connectionModalController — validation', () => {
  it('reports an empty URI in uri mode', async () => {
    const { c, providerProfiles } = mount();
    c.api.uri.set('');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBe('Connection URI is required');
    expect(c.api.generalHasError.value).toBe(true);
    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('reports a URI with the wrong protocol', async () => {
    const { c, providerProfiles } = mount();
    c.api.uri.set('http://localhost:27017');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBe('URI must start with mongodb:// or mongodb+srv://');
    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('checks emptiness on the trimmed URI but the prefix on the raw one', async () => {
    // A quirk, preserved: a leading space is not trimmed away before the prefix check, so a pasted
    // " mongodb://…" reports "must start with" instead of connecting.
    const { c } = mount();
    c.api.uri.set('  mongodb://localhost:27017');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBe('URI must start with mongodb:// or mongodb+srv://');

    c.api.uri.set('   ');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBe('Connection URI is required');
    c.dispose();
  });

  it('reports an empty host in form mode, on trimmed emptiness only', async () => {
    const { c, providerProfiles } = mount();
    c.api.connectionMode.set('form');
    c.api.host.set('  ');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.host).toBe('Host is required');
    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('accepts a valid URI and a valid host', async () => {
    const { c } = mount();
    c.api.uri.set('mongodb://localhost:27017');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBeUndefined();
    expect(c.api.errors.value.host).toBeUndefined();

    c.api.connectionMode.set('form');
    c.api.host.set('db.example.com');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.host).toBeUndefined();
    c.dispose();
  });

  it('bounces the user back to the General tab', async () => {
    const { c } = mount();
    c.api.activeTab.set('security');
    c.api.uri.set('');
    await c.api.handleTestConnection();
    expect(c.api.activeTab.value).toBe('general');
    c.dispose();
  });

  it('checks the prefix on the raw URI in submit too — the second code path', async () => {
    // `validate()` and the inline copy are kept separate, so they *can* drift: the quirk is pinned
    // on both.
    const { c, providerProfiles } = mount();
    c.api.uri.set('  mongodb://localhost:27017');
    await c.api.submit();
    expect(c.api.errors.value.uri).toBe('URI must start with mongodb:// or mongodb+srv://');
    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    expect(providerProfiles.create.mutate).not.toHaveBeenCalled();

    c.api.uri.set('   ');
    await c.api.submit();
    expect(c.api.errors.value.uri).toBe('Connection URI is required');
    c.dispose();
  });

  it('bounces back to General from submit as well — a second code path', async () => {
    // `validate()` and `handleTestConnection`'s inline copy are deliberately not
    // consolidated; this pins that both bounce.
    const { c, providerProfiles } = mount();
    c.api.activeTab.set('advanced');
    c.api.uri.set('');
    await c.api.submit();
    expect(c.api.activeTab.value).toBe('general');
    expect(c.api.errors.value.uri).toBe('Connection URI is required');
    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    expect(providerProfiles.create.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('connectionModalController — the Test Connection button', () => {
  it('sends what is on screen and reports success', async () => {
    const { c, providerProfiles, toast } = mount();
    await c.api.handleTestConnection();

    expect(varsOf(providerProfiles.test.mutate)).toMatchObject({
      uri: 'mongodb://localhost:27017',
      connectionMode: 'uri'
    });
    expect(c.api.testStatus.value).toBe('success');
    expect(toast.success).toHaveBeenCalledWith('Connection successful!');
    c.dispose();
  });

  it('sends the form-built URI in form mode', async () => {
    const { c, providerProfiles } = mount();
    c.api.connectionMode.set('form');
    c.api.host.set('db.example.com');
    c.api.port.set(27018);
    await c.api.handleTestConnection();

    expect(varsOf(providerProfiles.test.mutate)).toMatchObject({
      uri: 'mongodb://db.example.com:27018',
      connectionMode: 'form',
      host: 'db.example.com',
      port: 27018
    });
    c.dispose();
  });

  it('includes the SSH and SSL config it was given', async () => {
    const { c, providerProfiles } = mount();
    c.api.sshEnabled.set(true);
    c.api.sshHost.set('bastion.example.com');
    c.api.sslEnabled.set(true);
    await c.api.handleTestConnection();

    const vars = varsOf(providerProfiles.test.mutate);
    expect(vars['sshConfig']).toMatchObject({ enabled: true, host: 'bastion.example.com' });
    expect(vars['sslConfig']).toMatchObject({ enabled: true });
    c.dispose();
  });

  it('reports a failure with the server message', async () => {
    const { c, toast } = mount({}, { fail: { test: new Error('Connection refused') } });
    await c.api.handleTestConnection();
    expect(c.api.testStatus.value).toBe('error');
    expect(toast.error).toHaveBeenCalledWith('Connection failed', { detail: 'Connection refused' });
    c.dispose();
  });

  it('reports a non-Error throw with the bare message', async () => {
    const { c, toast } = mount({}, { fail: { test: 'string error' } });
    await c.api.handleTestConnection();
    expect(c.api.testStatus.value).toBe('error');
    expect(toast.error).toHaveBeenCalledWith('Connection failed');
    c.dispose();
  });

  it('clears a previous error before testing', async () => {
    const { c } = mount();
    c.api.uri.set('');
    await c.api.handleTestConnection();
    expect(c.api.errors.value.uri).toBeDefined();

    c.api.uri.set('mongodb://localhost:27017');
    await c.api.handleTestConnection();
    expect(c.api.errors.value).toEqual({});
    c.dispose();
  });

  it('is busy for exactly as long as the request', async () => {
    const { c } = mount({}, { hang: ['test'] });
    const pending = c.api.handleTestConnection();
    await tick();
    expect(c.api.isLoading.value).toBe(true);
    expect(c.api.testStatus.value).toBe('testing');
    void pending;
    c.dispose();
  });
});

describe('connectionModalController — cancel', () => {
  it('closes the modal by its id', () => {
    const { c, modals } = mount();
    c.api.handleCancel();
    expect(modals.close).toHaveBeenCalledWith(MODAL_ID);
    c.dispose();
  });

  /**
   * Cancel must stop the attempt on the sidecar, not only in the UI. Otherwise the sidecar keeps
   * dialling for the full connection timeout while the UI says idle, and a second Test opens a
   * parallel attempt. Aborting the REQUEST would not help: `testConnection` never reads
   * `req.signal`; it runs inside `withOperation`, cancellable only through `operations.cancelTask`
   * and only by id. So the controller names the operation and cancels it by that name.
   */
  it('asks the sidecar to stop the attempt, not just the UI', async () => {
    const { c, providerProfiles, operations } = mount({}, { hang: ['test'] });
    void c.api.handleTestConnection();
    await tick();
    expect(c.api.testStatus.value).toBe('testing');

    const sent = providerProfiles.test.mutate.mock.calls[0]?.[0] as {
      operationId?: string;
    };
    expect(sent?.operationId).toEqual(expect.any(String));

    c.api.handleCancelRequest();

    expect(operations.cancelTask.mutate).toHaveBeenCalledWith(
      { operationId: sent!.operationId },
      expect.anything()
    );
    expect(c.api.testStatus.value).toBe('idle');
    // The observable half of the three `.reset()` calls: the buttons come back to life at once.
    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });

  it('cancels the test Save runs before adding, by the same route', async () => {
    const { c, providerProfiles, operations } = mount({ mode: 'add' }, { hang: ['test'] });
    c.api.uri.set('mongodb://localhost:27017');
    void c.api.submit();
    await tick();
    expect(c.api.testStatus.value).toBe('testing');

    const sent = providerProfiles.test.mutate.mock.calls[0]?.[0] as {
      operationId?: string;
    };

    c.api.handleCancelRequest();

    expect(operations.cancelTask.mutate).toHaveBeenCalledWith(
      { operationId: sent!.operationId },
      expect.anything()
    );
    c.dispose();
  });

  it('gives each attempt its own id, and cancels the one that is running', async () => {
    const { c, providerProfiles, operations } = mount({}, { gate: ['test'] });

    void c.api.handleTestConnection();
    await tick();
    c.api.handleCancelRequest();
    void c.api.handleTestConnection();
    await tick();

    const idsSent = providerProfiles.test.mutate.mock.calls.map(
      (call) => (call[0] as { operationId: string }).operationId
    );
    const [first, second] = idsSent;
    expect(idsSent).toHaveLength(2);
    expect(second).not.toBe(first);

    c.api.handleCancelRequest();

    expect(operations.cancelTask.mutate.mock.calls.map((call) => call[0].operationId)).toEqual([
      first,
      second
    ]);
    c.dispose();
  });

  it('asks for nothing when no test is running', () => {
    const { c, operations } = mount();

    c.api.handleCancelRequest();

    expect(operations.cancelTask.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not ask again once the test has settled on its own', async () => {
    const { c, operations } = mount();

    await c.api.handleTestConnection();
    c.api.handleCancelRequest();

    expect(operations.cancelTask.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('drops the result of a cancelled test — no toast, no status', async () => {
    const { c, toast } = mount();
    // Cancel between the request going out and its answer coming back.
    const pending = c.api.handleTestConnection();
    c.api.handleCancelRequest();
    await pending;

    expect(c.api.testStatus.value).toBe('idle');
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('drops the failure of a cancelled test too', async () => {
    const { c, toast } = mount({}, { fail: { test: new Error('nope') } });
    const pending = c.api.handleTestConnection();
    c.api.handleCancelRequest();
    await pending;

    expect(c.api.testStatus.value).toBe('idle');
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('keeps the busy flag up when an abandoned attempt answers before the live one', async () => {
    // Cancel does not cancel the request, so "Test → Cancel → Test" leaves two live attempts on the
    // same mutation. If the abandoned one released the flag, the Save button
    // (`loading={ctrl.isLoading}`) would go clickable mid-test while the footer still offered to
    // cancel. The attempt counter prevents that.
    const { c, gates } = mount({}, { gate: ['test'] });

    const first = c.api.handleTestConnection();
    await tick();
    expect(c.api.isLoading.value).toBe(true);

    c.api.handleCancelRequest();
    expect(c.api.isLoading.value).toBe(false);

    const second = c.api.handleTestConnection();
    await tick();
    expect(c.api.isLoading.value).toBe(true);
    expect(gates.test).toHaveLength(2);

    // The abandoned attempt settles first.
    gates.test[0]?.();
    await first;
    expect(c.api.isLoading.value).toBe(true);
    expect(c.api.testStatus.value).toBe('testing');

    // Only the live one may release it.
    gates.test[1]?.();
    await second;
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.testStatus.value).toBe('success');
    c.dispose();
  });
});

describe('connectionModalController — save, add mode', () => {
  it('tests first, then adds, then refreshes, then closes', async () => {
    const { c, providerProfiles, toast, modals, order } = mount();
    c.api.name.set('New Connection');
    await c.api.submit();

    expect(varsOf(providerProfiles.create.mutate)).toMatchObject({
      name: 'New Connection',
      uri: 'mongodb://localhost:27017'
    });
    expect(toast.success).toHaveBeenCalledWith('Connection "New Connection" added successfully');
    expect(modals.close).toHaveBeenCalledWith(MODAL_ID);
    expect(order).toEqual([
      'test',
      'add',
      'toast.success:Connection "New Connection" added successfully',
      'invalidate',
      'refresh:sidebarTree.connections',
      `close:${MODAL_ID}`
    ]);
    c.dispose();
  });

  it('waits for the sidebar section refresh before closing', async () => {
    // The other half of the ordering above, held open so the await is provably load-bearing:
    // the modal closes when the whole refresh resolves, so a `void`ed
    // `refreshSidebarSection` would close the modal over a sidebar still listing the old
    // connections. The wait must be a MACROtask — one `await` yields a microtask, so a voided
    // call would still look unsettled after `Promise.resolve()`.
    const { c, modals } = mount();
    let release = (): void => {};
    refreshSection.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    c.api.name.set('New Connection');

    const pending = c.api.submit();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(modals.close).not.toHaveBeenCalled();

    release();
    await pending;
    expect(modals.close).toHaveBeenCalledWith(MODAL_ID);
    c.dispose();
  });

  it('does not add when the pre-flight test fails, and says so differently', async () => {
    // Same procedure as the Test button, different strings. Both verbatim.
    const { c, providerProfiles, toast } = mount(
      {},
      { fail: { test: new Error('Connection refused') } }
    );
    c.api.name.set('Failing Connection');
    await c.api.submit();

    expect(providerProfiles.test.mutate).toHaveBeenCalled();
    expect(providerProfiles.create.mutate).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Connection test failed', {
      detail: 'Connection refused'
    });
    expect(c.api.testStatus.value).toBe('error');
    c.dispose();
  });

  it('reports a non-Error pre-flight failure with the bare message', async () => {
    const { c, toast } = mount({}, { fail: { test: 'nope' } });
    await c.api.submit();
    expect(toast.error).toHaveBeenCalledWith('Connection test failed');
    c.dispose();
  });

  it('does not toast success for the pre-flight test, only sets the badge', async () => {
    const { c, toast } = mount();
    c.api.name.set('Quiet');
    await c.api.submit();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Connection "Quiet" added successfully');
    expect(c.api.testStatus.value).toBe('success');
    c.dispose();
  });

  it('auto-generates a name from the URI when the field is empty, and shows it', async () => {
    const { c, providerProfiles } = mount();
    await c.api.submit();

    expect(varsOf(providerProfiles.create.mutate)['name']).toBe('localhost');
    // Impure on purpose: the generated name is written back so the user sees it.
    expect(c.api.name.value).toBe('localhost');
    c.dispose();
  });

  it('deduplicates the generated name against the connections already there', async () => {
    const { c, providerProfiles } = mount();
    seedConnections([
      { id: 'a', name: 'localhost' },
      { id: 'b', name: 'localhost (2)' }
    ]);
    await c.api.submit();
    expect(varsOf(providerProfiles.create.mutate)['name']).toBe('localhost (3)');
    c.dispose();
  });

  it('takes the names from the profile summaries, not the connection tree', async () => {
    // The summaries list every row, of any provider; the tree leaves out a row this build
    // cannot read, though its name is still taken.
    const { c, providerProfiles } = mount();
    profilesQuery.setData(() => [] as never);
    providerProfilesListQuery.setData(() => [{ id: 'kv', name: 'localhost' }] as never);
    await c.api.submit();
    expect(varsOf(providerProfiles.create.mutate)['name']).toBe('localhost (2)');
    c.dispose();
  });

  it('refreshes the profiles after a save, whose read writes the summaries the next name check reads', async () => {
    const listInvalidate = vi.spyOn(providerProfilesListQuery, 'invalidate');
    const profilesInvalidate = vi.spyOn(profilesQuery, 'invalidate');
    const { c } = mount();
    await c.api.submit();
    expect(profilesInvalidate).toHaveBeenCalled();
    expect(listInvalidate).not.toHaveBeenCalled();
    listInvalidate.mockRestore();
    profilesInvalidate.mockRestore();
    c.dispose();
  });

  it('does not count the connection being edited as a name collision', async () => {
    // `getEffectiveName` filters the dedup set by id. Without that, clearing the
    // name of a connection already called `localhost` would regenerate it as
    // `localhost (3)` — it would collide with itself, then with the other row.
    const { c, providerProfiles } = mountEdit(
      makeConnection({ id: 'conn-edit-1', name: 'localhost', uri: 'mongodb://localhost:27017' })
    );
    seedConnections([
      { id: 'conn-edit-1', name: 'localhost' },
      { id: 'other', name: 'localhost (2)' }
    ]);
    c.api.name.set('');
    await c.api.submit();

    // A name alone saves through `updateDisplay`.
    expect(providerProfiles.updateDisplay.mutate.mock.calls[0]?.[0]).toMatchObject({
      name: 'localhost'
    });
    c.dispose();
  });

  it('trims a typed name rather than generating one', async () => {
    const { c, providerProfiles } = mount();
    c.api.name.set('  Padded  ');
    await c.api.submit();
    expect(varsOf(providerProfiles.create.mutate)['name']).toBe('Padded');
    c.dispose();
  });

  it('writes the server message into the name field and toasts it', async () => {
    const { c, toast } = mount({}, { fail: { add: new Error('Duplicate name') } });
    c.api.name.set('Dup');
    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Duplicate name');
    expect(c.api.errors.value.name).toBe('Duplicate name');
    c.dispose();
  });

  it('falls back to a generic message for a non-Error save failure', async () => {
    const { c, toast, modals } = mount({}, { fail: { add: 'unexpected' } });
    c.api.name.set('Test');
    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('An unexpected error occurred');
    // Nothing is written into `errors.name` on this path.
    expect(c.api.errors.value.name).toBeUndefined();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('neither refreshes nor closes when the save fails', async () => {
    const { c, invalidateTree, modals } = mount({}, { fail: { add: new Error('nope') } });
    await c.api.submit();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('connectionModalController — save, edit mode', () => {
  it('skips the pre-flight test and sends the id with the payload', async () => {
    const { c, providerProfiles, toast, modals } = mountEdit();
    changeSetting(c);
    await c.api.submit();

    expect(providerProfiles.test.mutate).not.toHaveBeenCalled();
    expect(varsOf(providerProfiles.update.mutate)).toMatchObject({
      id: 'conn-edit-1',
      name: 'My Connection'
    });
    expect(toast.success).toHaveBeenCalledWith('Connection "My Connection" updated successfully');
    expect(modals.close).toHaveBeenCalledWith(MODAL_ID);
    c.dispose();
  });

  it('sends the revision it opened, which the server checks', async () => {
    const { c, providerProfiles } = mountEdit(makeConnection({ configRevision: 7 }));
    changeSetting(c);
    await c.api.submit();

    const sent = providerProfiles.update.mutate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent['connectionId']).toBe('conn-edit-1');
    expect(sent['expectedConfigRevision']).toBe(7);
    c.dispose();
  });

  it("an edit's Test names the saved profile; an add's names none", async () => {
    const edit = mountEdit(
      makeConnection({ proxyPassword: 'stored-proxy', tlsCertificateKeyFilePassword: 'stored-tls' })
    );
    await edit.c.api.handleTestConnection();
    const sent = edit.providerProfiles.test.mutate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent['saved']).toEqual({ connectionId: 'conn-edit-1' });
    // The stored option-borne passwords no longer cross the wire: the server adds them.
    expect(JSON.stringify(sent)).not.toContain('stored-proxy');
    expect(JSON.stringify(sent)).not.toContain('stored-tls');
    edit.c.dispose();

    const add = mount();
    await add.c.api.handleTestConnection();
    const sentAdd = add.providerProfiles.test.mutate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sentAdd['saved']).toBeNull();
    add.c.dispose();
  });

  it('refreshes both connection views before closing', async () => {
    const { c, invalidateTree, order } = mountEdit();
    changeSetting(c);
    await c.api.submit();

    expect(invalidateTree).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      'edit',
      'toast.success:Connection "My Connection" updated successfully',
      'invalidate',
      'refresh:sidebarTree.connections',
      `close:${MODAL_ID}`
    ]);
    c.dispose();
  });

  it('waits for the refresh before closing — the await is the sequencing', async () => {
    // The refresh is awaited and then the sidebar invalidation, so the modal stays up across the
    // refresh. Dropping the await would close it over a sidebar that still shows the old name.
    const { c, modals, holdInvalidate } = mountEdit();
    const release = holdInvalidate();

    const pending = c.api.submit();
    await tick();
    expect(modals.close).not.toHaveBeenCalled();

    release();
    await pending;
    expect(modals.close).toHaveBeenCalledWith(MODAL_ID);
    c.dispose();
  });

  it('writes an edit failure into the name field and toasts it', async () => {
    const { c, toast, modals } = mountEdit(makeConnection(), {
      fail: { edit: new Error('Edit failed') }
    });
    changeSetting(c);
    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Edit failed');
    expect(c.api.errors.value.name).toBe('Edit failed');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('sends a typed password as the set, persisted while Save password is on', async () => {
    const { c, providerProfiles } = mountEdit();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('username-password');
    c.api.username.set('admin');
    c.api.password.set('secret');
    await c.api.submit();

    expect(varsOf(providerProfiles.update.mutate)['password']).toBe('secret');
    c.dispose();
  });

  it('is busy across the write but not across the refresh', async () => {
    const { c, gates, holdInvalidate } = mountEdit(makeConnection(), { gate: ['edit'] });
    const release = holdInvalidate();
    changeSetting(c);

    const pending = c.api.submit();
    await tick();
    // The write is open, so the Save button spins…
    expect(c.api.isLoading.value).toBe(true);

    gates.edit[0]?.();
    await tick();
    // …and stops the moment it settles: the refresh window is deliberately *not* covered.
    expect(c.api.isLoading.value).toBe(false);

    release();
    await pending;
    c.dispose();
  });
});

describe('connectionModalController — closing the modal mid-flight', () => {
  it('drops the continuation: no toast, no refresh, no close', async () => {
    const { c, toast, invalidateTree, modals } = mountEdit(makeConnection(), { hang: ['edit'] });
    changeSetting(c);
    const pending = c.api.submit();
    await tick();

    c.dispose();
    await tick();
    void pending;

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
  });
});

describe('connectionModalController — file pickers', () => {
  it('opens the right named picker for each credential field', async () => {
    const { c, dialog } = mount();

    await c.api.browseX509Certificate();
    expect(dialog.openFile).toHaveBeenLastCalledWith('x509-certificate');
    expect(c.api.x509CertificatePath.value).toBe('/picked/file.pem');

    await c.api.browseKerberosCredentialCache();
    expect(dialog.openFile).toHaveBeenLastCalledWith('kerberos-ccache');
    expect(c.api.kerberosCredentialCache.value).toBe('/picked/file.pem');

    await c.api.browseSSHPrivateKey();
    expect(dialog.openFile).toHaveBeenLastCalledWith('ssh-private-key');
    expect(c.api.sshPrivateKeyPath.value).toBe('/picked/file.pem');

    await c.api.browseCACertificate();
    expect(dialog.openFile).toHaveBeenLastCalledWith('ca-certificate');
    expect(c.api.caCertificatePath.value).toBe('/picked/file.pem');

    c.dispose();
  });

  it('leaves the field alone when the user cancels the dialog', async () => {
    const { c } = mount({}, { filePath: null });
    c.api.x509CertificatePath.set('/existing.pem');
    await c.api.browseX509Certificate();
    expect(c.api.x509CertificatePath.value).toBe('/existing.pem');
    c.dispose();
  });
});

describe('connectionModalController — autocomplete options', () => {
  /** The edited connection's cached rows, not the frozen prop, which carries no database tree. */
  const CACHED = [
    {
      id: 'conn-edit-1',
      databases: [
        { name: 'shop', collections: [{ name: 'orders' }, { name: 'users' }] },
        { name: 'analytics', collections: [{ name: 'events' }, { name: 'orders' }] }
      ]
    },
    { id: 'other', databases: [{ name: 'elsewhere', collections: [{ name: 'x' }] }] }
  ];
  afterEach(() => {
    catalogTree = [];
  });
  const withDatabases = async () => {
    catalogTree = CACHED;
    const mounted = mountEdit(makeConnection());
    await vi.waitFor(() => expect(mounted.c.api.dbAutocompleteOptions.value.length).toBe(2));
    return mounted;
  };

  it("derives all four lists from the edited connection's cached rows", async () => {
    const { c } = await withDatabases();
    expect(c.api.dbAutocompleteOptions.value.map((o) => o.value)).toEqual(['shop', 'analytics']);
    expect(c.api.protectedDbAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'shop',
      'analytics'
    ]);
    expect(c.api.collectionAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'orders',
      'users',
      'events',
      'orders'
    ]);
    expect(c.api.protectedCollAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'orders',
      'users',
      'events',
      'orders'
    ]);
    // Each database option counts its cached collections.
    expect(c.api.dbAutocompleteOptions.value[0]?.description).toBe('2 collections');
    c.dispose();
  });

  it('each list hides what its own field already holds, and only that', async () => {
    const { c } = await withDatabases();
    c.api.filteredDatabases.set(['shop']);
    c.api.protectedCollections.set(['orders']);

    expect(c.api.dbAutocompleteOptions.value.map((o) => o.value)).toEqual(['analytics']);
    // The protected-database list is unaffected by the *filtered* one.
    expect(c.api.protectedDbAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'shop',
      'analytics'
    ]);
    expect(c.api.protectedCollAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'users',
      'events'
    ]);
    expect(c.api.collectionAutocompleteOptions.value.map((o) => o.value)).toEqual([
      'orders',
      'users',
      'events',
      'orders'
    ]);
    c.dispose();
  });

  it('names, for each protected collection, the cached databases that hold one', async () => {
    const { c } = await withDatabases();
    c.api.protectedCollections.set(['orders', 'events', 'missing']);
    expect(c.api.protectedCollectionDatabases.value).toEqual({
      orders: ['shop', 'analytics'],
      events: ['analytics'],
      missing: []
    });
    c.dispose();
  });

  it('is empty for a connection whose tree has never been synced', async () => {
    const { c } = mountEdit(makeConnection());
    await tick();
    expect(c.api.dbAutocompleteOptions.value).toEqual([]);
    expect(c.api.collectionAutocompleteOptions.value).toEqual([]);
    c.dispose();
  });

  it('reads no cached rows in add mode, so it suggests nothing', async () => {
    catalogTree = CACHED;
    const { c, deps } = mount();
    await tick();
    const catalog = (
      deps['trpc'] as { providerCatalog: { listCachedResources: { query: unknown } } }
    ).providerCatalog;
    expect(catalog.listCachedResources.query).not.toHaveBeenCalled();
    expect(c.api.dbAutocompleteOptions.value).toEqual([]);
    expect(c.api.protectedCollectionDatabases.value).toEqual({});
    c.dispose();
  });
});

describe('connectionModalController — buildUriFromForm', () => {
  it('reads the live form, which is what the mode switch relies on', () => {
    const { c } = mount();
    c.api.connectionMode.set('form');
    c.api.host.set('db.example.com');
    c.api.port.set(27018);
    c.api.defaultDatabase.set('shop');
    expect(c.api.buildUriFromForm()).toBe('mongodb://db.example.com:27018/shop');

    c.api.srvMode.set(true);
    expect(c.api.buildUriFromForm()).toBe('mongodb+srv://db.example.com/shop');
    c.dispose();
  });
});

/**
 * "Individual Fields" → "Connection String" loses whatever the URI cannot describe: there is
 * nowhere in a connection string for an X.509 certificate path and passphrase, an LDAP user, a
 * Kerberos service and cache, or the AWS keys, and the save then forces `authMethod: 'none'` in
 * URI mode, so those fields go out as `undefined`. The user must be warned, or the connection
 * string looks complete when it is not.
 */
describe('connectionModalController — switching to a connection string', () => {
  it('switches straight through when the URI can carry the credentials', async () => {
    const { c, confirm } = mount();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('username-password');
    c.api.host.set('db.local');
    c.api.username.set('alice');
    c.api.password.set('pw');

    await c.api.switchToUriMode();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(c.api.connectionMode.value).toBe('uri');
    expect(c.api.uri.value).toContain('alice');
    c.dispose();
  });

  it('asks first for an auth method the URI cannot describe', async () => {
    const { c, confirm } = mount();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('x509');
    c.api.host.set('db.local');

    await c.api.switchToUriMode();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(confirm.ask.mock.calls[0]![0].message).toContain('X.509');
    expect(c.api.connectionMode.value).toBe('uri');
    c.dispose();
  });

  it('stays in form mode when the user declines, keeping the credentials', async () => {
    const { c, confirm } = mount({}, { confirmAnswer: false });
    c.api.connectionMode.set('form');
    c.api.authMethod.set('kerberos');
    c.api.host.set('db.local');
    const uriBefore = c.api.uri.value;

    await c.api.switchToUriMode();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(c.api.connectionMode.value).toBe('form');
    expect(c.api.uri.value).toBe(uriBefore);
    expect(c.api.authMethod.value).toBe('kerberos');
    c.dispose();
  });

  it('asks for each of the four methods a URI has no room for', async () => {
    for (const method of ['x509', 'ldap', 'kerberos', 'aws-iam'] as const) {
      const { c, confirm } = mount();
      c.api.connectionMode.set('form');
      c.api.authMethod.set(method);

      await c.api.switchToUriMode();

      expect(confirm.ask).toHaveBeenCalledTimes(1);
      c.dispose();
    }
  });

  it('does nothing at all when it is already in URI mode', async () => {
    const { c, confirm } = mount();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('x509');
    await c.api.switchToUriMode();
    const uriAfterSwitch = c.api.uri.value;
    confirm.ask.mockClear();

    await c.api.switchToUriMode();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(c.api.uri.value).toBe(uriAfterSwitch);
    c.dispose();
  });
});

/**
 * Switching to "Connection String" keeps a typed password in the string, and the save takes it out
 * again: the string never reaches disk with it, and "Save password" off makes it a session-only
 * `set`. The switch must not drop it, or a password typed for this session only is lost.
 */
describe('connectionModalController — switching to connection-string mode', () => {
  it('with Save password off, the typed password survives the switch as a session-only set', async () => {
    const { c, providerProfiles } = mount();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('username-password');
    c.api.username.set('app');
    c.api.password.set('hunter2');
    c.api.host.set('db.example.com');
    c.api.port.set(27017);
    c.api.savePassword.set(false);

    await c.api.switchToUriMode();
    await c.api.handleTestConnection();

    const sentInput = (
      providerProfiles.test.mutate.mock.calls[0]?.[0] as { profile: MongoProfileInput } | undefined
    )?.profile;
    expect(sentInput?.native.uri).toContain('app@db.example.com:27017');
    expect(sentInput?.native.uri).not.toContain('hunter2');
    expect(sentInput?.secrets.password).toEqual({
      action: 'set',
      value: 'hunter2',
      persist: false
    });
    c.dispose();
  });

  it('still embeds it when Save password is on', async () => {
    const { c } = mount();
    c.api.connectionMode.set('form');
    c.api.authMethod.set('username-password');
    c.api.username.set('app');
    c.api.password.set('hunter2');
    c.api.host.set('db.example.com');
    c.api.port.set(27017);
    c.api.savePassword.set(true);

    await c.api.switchToUriMode();

    expect(c.api.uri.value).toContain('hunter2');
    c.dispose();
  });
});

/**
 * `uriHasPassword` decides whether URI mode draws the "Save password" checkbox. It has to answer
 * yes in BOTH places the credential can be, and they look nothing alike: a URI the user typed
 * carries it inline, while a URI that was already saved does NOT. The repository takes it out
 * before storing and hands the copy back in `connection.password`, which seeds a field URI mode
 * draws no box for.
 *
 * Getting only the first case right would hide the control on exactly the saved connections.
 */
describe('connectionModalController — uriHasPassword', () => {
  it('is false for a URI with no credential and nothing stored', () => {
    const { c } = mount();
    c.api.uri.set('mongodb://localhost:27017');
    expect(c.api.uriHasPassword.value).toBe(false);
    c.dispose();
  });

  it('is false for a URI that names a user and no password', () => {
    const { c } = mount();
    c.api.uri.set('mongodb://admin@localhost:27017');
    expect(c.api.uriHasPassword.value).toBe(false);
    c.dispose();
  });

  it('is true for a password typed inline', () => {
    const { c } = mount();
    c.api.uri.set('mongodb://admin:secret@localhost:27017');
    expect(c.api.uriHasPassword.value).toBe(true);
    c.dispose();
  });

  it('is true for a saved connection whose stored URI was sanitised', () => {
    // The shape the repository stores: no credential in the string, the password beside it.
    const { c } = mountEdit(
      makeConnection({
        connectionMode: 'uri',
        uri: 'mongodb://admin@myhost:27018',
        password: 'secret'
      } as Partial<ConnectionData>)
    );
    expect(c.api.uri.value).toBe('mongodb://admin@myhost:27018');
    expect(c.api.uriHasPassword.value).toBe(true);
    c.dispose();
  });
});

describe('connectionModalController — the SSH host key', () => {
  const OFFERED = {
    host: 'bastion',
    port: 22,
    keyType: 'ssh-ed25519',
    sha256: `SHA256:${'k'.repeat(43)}`
  };
  const untrusted = () =>
    Object.assign(new Error('The SSH host key of bastion:22 is not trusted yet.'), {
      data: { appCode: 'HOST_KEY_UNTRUSTED', hostKey: { offered: OFFERED, recorded: null } }
    });
  const sent = (mock: { mock: { calls: unknown[][] } }, index: number) =>
    mock.mock.calls[index]?.[0] as Record<string, unknown> | undefined;

  it('a Test that meets an unknown key asks, then tests again with the trusted key', async () => {
    const { c, providerProfiles, confirm, toast } = mount();
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());

    await c.api.handleTestConnection();

    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Trust this SSH server?',
      message:
        "Monghoul has no trusted host key for bastion:22. Check that this fingerprint matches the server's host key, then trust it.",
      details: `ssh-ed25519 ${OFFERED.sha256}`,
      confirmLabel: 'Trust and test',
      variant: 'primary'
    });
    expect(providerProfiles.test.mutate).toHaveBeenCalledTimes(2);
    expect(sent(providerProfiles.test.mutate, 0)).not.toHaveProperty('trustedHostKey');
    expect(sent(providerProfiles.test.mutate, 1)?.['trustedHostKey']).toEqual(OFFERED);
    // Each run names its own operation, so Cancel reaches the one that is running.
    expect(sent(providerProfiles.test.mutate, 1)?.['operationId']).not.toBe(
      sent(providerProfiles.test.mutate, 0)?.['operationId']
    );
    expect(c.api.testStatus.value).toBe('success');
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a Test whose trust is cancelled ends idle, with no error', async () => {
    const { c, providerProfiles, toast } = mount({}, { confirmAnswer: false });
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());

    await c.api.handleTestConnection();

    expect(providerProfiles.test.mutate).toHaveBeenCalledTimes(1);
    expect(c.api.testStatus.value).toBe('idle');
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a Trust answered after the Test was cancelled runs no second test', async () => {
    const { c, providerProfiles, confirm, toast } = mount();
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());
    let answer: (value: boolean) => void = () => {};
    confirm.ask.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );

    const testing = c.api.handleTestConnection();
    await vi.waitFor(() => expect(confirm.ask).toHaveBeenCalled());
    c.api.handleCancelRequest();
    answer(true);
    await testing;

    expect(providerProfiles.test.mutate).toHaveBeenCalledTimes(1);
    expect(c.api.testStatus.value).toBe('idle');
    expect(toast.success).not.toHaveBeenCalled();
    // The key stays trusted: the next Test sends it.
    await c.api.handleTestConnection();
    expect(sent(providerProfiles.test.mutate, 1)?.['trustedHostKey']).toEqual(OFFERED);
    c.dispose();
  });

  it('a rename after a trust is a configuration save, so the server stores the key', async () => {
    const { c, providerProfiles } = mountEdit();
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());
    await c.api.handleTestConnection();
    c.api.name.set('Renamed');

    await c.api.submit();

    expect(providerProfiles.updateDisplay.mutate).not.toHaveBeenCalled();
    expect(sent(providerProfiles.update.mutate, 0)?.['trustedHostKey']).toEqual(OFFERED);
    c.dispose();
  });

  it('a Save after a trust sends the trusted key with its test and its create', async () => {
    const { c, providerProfiles } = mount();
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());
    await c.api.handleTestConnection();

    await c.api.submit();

    expect(sent(providerProfiles.test.mutate, 2)?.['trustedHostKey']).toEqual(OFFERED);
    expect(sent(providerProfiles.create.mutate, 0)?.['trustedHostKey']).toEqual(OFFERED);
    c.dispose();
  });

  it("Save's own test asks too; a cancel saves nothing and reports nothing", async () => {
    const { c, providerProfiles, toast } = mount({}, { confirmAnswer: false });
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());

    await c.api.submit();

    expect(providerProfiles.create.mutate).not.toHaveBeenCalled();
    expect(c.api.testStatus.value).toBe('idle');
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it("Save's own test, trusted, saves with the key", async () => {
    const { c, providerProfiles } = mount();
    providerProfiles.test.mutate.mockRejectedValueOnce(untrusted());

    await c.api.submit();

    expect(providerProfiles.test.mutate).toHaveBeenCalledTimes(2);
    expect(sent(providerProfiles.create.mutate, 0)?.['trustedHostKey']).toEqual(OFFERED);
    c.dispose();
  });

  it('an edit sends no key until the user trusts one', async () => {
    const { c, providerProfiles } = mountEdit();
    changeSetting(c);
    await c.api.submit();
    expect(sent(providerProfiles.update.mutate, 0)).not.toHaveProperty('trustedHostKey');
    c.dispose();
  });

  it('shows the recorded key and forgets it after the confirm', async () => {
    const hostKey = { keyType: 'ssh-ed25519', sha256: OFFERED.sha256 };
    const connection = makeConnection({
      sshConfig: {
        enabled: true,
        host: 'bastion',
        port: 22,
        username: 'u',
        authMethod: 'password',
        hostKey
      }
    });
    const { c, providerProfiles, confirm, order } = mountEdit(connection);
    expect(c.api.recordedHostKey.value).toEqual(hostKey);

    await c.api.forgetHostKey();

    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Forget this host key?',
      message: "The next connection to bastion:22 asks you to trust the server's key again.",
      confirmLabel: 'Forget key',
      variant: 'danger'
    });
    expect(sent(providerProfiles.forgetHostKey.mutate, 0)).toEqual({ connectionId: 'conn-edit-1' });
    expect(c.api.recordedHostKey.value).toBeNull();
    // The tree reads the profile again, so the next editor does not show the key.
    expect(order.slice(-2)).toEqual(['forgetHostKey', 'invalidate']);
    c.dispose();
  });

  it('a cancelled forget keeps the key; a failed one says so and keeps it', async () => {
    const hostKey = { keyType: 'ssh-ed25519', sha256: OFFERED.sha256 };
    const connection = makeConnection({
      sshConfig: {
        enabled: true,
        host: 'b',
        port: 22,
        username: 'u',
        authMethod: 'password',
        hostKey
      }
    });
    const declined = mountEdit(connection, { confirmAnswer: false });
    await declined.c.api.forgetHostKey();
    expect(declined.providerProfiles.forgetHostKey.mutate).not.toHaveBeenCalled();
    expect(declined.c.api.recordedHostKey.value).toEqual(hostKey);
    declined.c.dispose();

    const failing = mountEdit(connection);
    failing.providerProfiles.forgetHostKey.mutate.mockRejectedValueOnce(new Error('gone'));
    await failing.c.api.forgetHostKey();
    expect(failing.toast.error).toHaveBeenCalledWith('Failed to forget the host key', {
      detail: 'gone'
    });
    expect(failing.c.api.recordedHostKey.value).toEqual(hostKey);
    failing.c.dispose();
  });

  it('an add has no recorded key, and its forget does nothing', async () => {
    const { c, confirm, providerProfiles } = mount();
    expect(c.api.recordedHostKey.value).toBeNull();
    await c.api.forgetHostKey();
    expect(confirm.ask).not.toHaveBeenCalled();
    expect(providerProfiles.forgetHostKey.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('connectionModalController — secrets, the display save and a stale save', () => {
  const STORED = makeConnection({
    connectionMode: 'form',
    host: 'myhost',
    port: 27018,
    authMethod: 'username-password',
    username: 'app',
    password: 'stored-secret'
  });
  /** The strict input the nth call of a write carried. */
  const inputOf = (mock: { mock: { calls: unknown[][] } }, index = 0) =>
    (mock.mock.calls[index]?.[0] as { profile: MongoProfileInput } | undefined)
      ?.profile as MongoProfileInput;
  const staleError = () =>
    Object.assign(new Error('The connection changed in another window.'), {
      data: { code: 'CONFLICT', appCode: 'PROFILE_CONFLICT' }
    });

  afterEach(() => {
    profileHolder = null;
  });

  it('an untouched box keeps the stored password, and nothing stored crosses the wire', async () => {
    const { c, providerProfiles } = mountEdit(STORED);
    changeSetting(c);
    await c.api.submit();

    const input = inputOf(providerProfiles.update.mutate);
    expect(input.secrets.password).toEqual({ action: 'keep' });
    expect(JSON.stringify(providerProfiles.update.mutate.mock.calls)).not.toContain(
      'stored-secret'
    );
    c.dispose();
  });

  it('Clear empties the box and clears on save; Undo keeps it again', async () => {
    const { c, providerProfiles } = mountEdit(STORED);
    c.api.password.set('half-typed');
    c.api.clearSecret('password');
    expect([c.api.password.value, c.api.secrets.value.password]).toEqual(['', 'cleared']);

    await c.api.submit();
    expect(inputOf(providerProfiles.update.mutate).secrets.password).toEqual({ action: 'clear' });
    c.dispose();

    const again = mountEdit(STORED);
    again.c.api.clearSecret('password');
    again.c.api.undoClearSecret('password');
    expect(again.c.api.secrets.value.password).toBe('stored');
    changeSetting(again.c);
    await again.c.api.submit();
    expect(inputOf(again.providerProfiles.update.mutate).secrets.password).toEqual({
      action: 'keep'
    });
    again.c.dispose();
  });

  it('a new name or color alone saves through updateDisplay, then refreshes and closes', async () => {
    const { c, providerProfiles, order } = mountEdit(STORED);
    c.api.name.set('Renamed');
    c.api.color.set('#00ff00');
    await c.api.submit();

    expect(providerProfiles.update.mutate).not.toHaveBeenCalled();
    expect(providerProfiles.updateDisplay.mutate.mock.calls[0]?.[0]).toEqual({
      connectionId: 'conn-edit-1',
      name: 'Renamed',
      color: '#00ff00'
    });
    expect(order).toEqual([
      'display',
      'toast.success:Connection "Renamed" updated successfully',
      'invalidate',
      'refresh:sidebarTree.connections',
      `close:${MODAL_ID}`
    ]);
    c.dispose();
  });

  it('a typed or cleared secret beside a rename is a configuration save', async () => {
    const typed = mountEdit(STORED);
    typed.c.api.name.set('Renamed');
    typed.c.api.password.set('new-pass');
    await typed.c.api.submit();
    expect(typed.providerProfiles.updateDisplay.mutate).not.toHaveBeenCalled();
    expect(inputOf(typed.providerProfiles.update.mutate).secrets.password).toEqual({
      action: 'set',
      value: 'new-pass',
      persist: true
    });
    typed.c.dispose();

    const cleared = mountEdit(STORED);
    cleared.c.api.name.set('Renamed');
    cleared.c.api.clearSecret('password');
    await cleared.c.api.submit();
    expect(cleared.providerProfiles.updateDisplay.mutate).not.toHaveBeenCalled();
    cleared.c.dispose();
  });

  it('with Save password off, a typed password is held for the session only', async () => {
    const { c, providerProfiles } = mountEdit(STORED);
    c.api.savePassword.set(false);
    c.api.password.set('typed');
    await c.api.submit();
    expect(inputOf(providerProfiles.update.mutate).secrets.password).toEqual({
      action: 'set',
      value: 'typed',
      persist: false
    });
    c.dispose();
  });

  it('a stale save says so in the modal, toasts nothing and stays open', async () => {
    const { c, toast, modals } = mountEdit(STORED, { fail: { edit: staleError() } });
    changeSetting(c);
    await c.api.submit();

    expect(c.api.staleSave.value).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.errors.value.name).toBeUndefined();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a taken name is no stale save: it keeps its field error and toast', async () => {
    const taken = Object.assign(new Error('Connection with name X already exists'), {
      data: { code: 'CONFLICT' }
    });
    const { c, toast } = mountEdit(STORED, { fail: { edit: taken } });
    changeSetting(c);
    await c.api.submit();

    expect(c.api.staleSave.value).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Connection with name X already exists');
    c.dispose();
  });

  it('Reload takes the newer profile into the fields the user did not change, and the next save names its revision', async () => {
    const { c, providerProfiles } = mountEdit(STORED, { fail: { edit: staleError() } });
    c.api.resultCap.set(250);
    await c.api.submit();
    expect(c.api.staleSave.value).toBe(true);

    profileHolder = profileViewOf(
      makeConnection({
        ...STORED,
        name: 'Renamed elsewhere',
        timeout: 9000,
        resultCap: 100,
        configRevision: 5
      }),
      { password: 'none' }
    );
    await c.api.reloadProfile();

    expect(providerProfiles.get.query).toHaveBeenCalledWith({ connectionId: 'conn-edit-1' });
    expect(c.api.staleSave.value).toBe(false);
    // Not changed here: the other window's values.
    expect([c.api.name.value, c.api.timeoutMs.value]).toEqual(['Renamed elsewhere', 9000]);
    // Changed here: the user's value stays.
    expect(c.api.resultCap.value).toBe(250);
    expect(c.api.secrets.value.password).toBe('none');

    providerProfiles.update.mutate.mockImplementation(async () => ({ success: true }));
    await c.api.submit();
    const sent = providerProfiles.update.mutate.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(sent['expectedConfigRevision']).toBe(5);
    c.dispose();
  });

  it("a Reload takes the profile's current host key, and a second Reload compares with the first", async () => {
    const { c } = mountEdit(STORED, { fail: { edit: staleError() } });
    // The result cap, not the timeout: Reload keeps a field the user changed.
    c.api.resultCap.set(250);
    await c.api.submit();
    const hostKey = { keyType: 'ssh-ed25519', sha256: `SHA256:${'r'.repeat(43)}` };
    const view = (timeout: number) =>
      profileViewOf(
        makeConnection({
          ...STORED,
          timeout,
          sshConfig: {
            enabled: true,
            host: 'bastion',
            port: 22,
            username: 'u',
            authMethod: 'password',
            hostKey
          }
        })
      );

    profileHolder = view(7000);
    await c.api.reloadProfile();
    expect(c.api.recordedHostKey.value).toEqual(hostKey);
    expect(c.api.timeoutMs.value).toBe(7000);

    // The user did not touch the timeout since the first Reload, so the second one takes it.
    profileHolder = view(8000);
    await c.api.reloadProfile();
    expect(c.api.timeoutMs.value).toBe(8000);
    c.dispose();
  });

  it('a second Reload while one runs reads nothing more', async () => {
    const { c, providerProfiles } = mountEdit(STORED);
    profileHolder = profileViewOf(STORED);

    const first = c.api.reloadProfile();
    const second = c.api.reloadProfile();
    await Promise.all([first, second]);

    expect(providerProfiles.get.query).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('Clear in URI mode also takes a password typed into the string out of it', async () => {
    const { c, providerProfiles } = mountEdit(
      makeConnection({ connectionMode: 'uri', uri: 'mongodb://u@db:27017', password: 'stored' })
    );
    c.api.uri.set('mongodb://u:replacement@db:27017');
    c.api.clearSecret('password');
    expect(c.api.uri.value).toBe('mongodb://u@db:27017');

    await c.api.handleTestConnection();
    expect(inputOf(providerProfiles.test.mutate).secrets.password).toEqual({ action: 'clear' });
    c.dispose();
  });

  describe('Reload takes the endpoint as one group', () => {
    const FORM_SAVED = makeConnection({
      connectionMode: 'form',
      host: 'db',
      port: 27017,
      authMethod: 'username-password',
      username: 'u',
      authSource: 'admin',
      uri: 'mongodb://u@db:27017/?authSource=admin',
      password: 'stored'
    });
    const URI_SAVED = makeConnection({
      connectionMode: 'uri',
      uri: 'mongodb://u@db:27017/?authSource=admin&retryWrites=false',
      password: 'stored'
    });

    it('a display-mode switch alone is no edit: the newer endpoint comes in, mode included', async () => {
      const { c } = mountEdit(FORM_SAVED);
      await c.api.switchToUriMode();
      c.api.name.set('local name');
      profileHolder = profileViewOf({
        ...FORM_SAVED,
        configRevision: 2,
        host: 'remote-db',
        uri: 'mongodb://u@remote-db:27017/?authSource=admin'
      });

      await c.api.reloadProfile();

      expect([c.api.connectionMode.value, c.api.host.value]).toEqual(['form', 'remote-db']);
      expect(c.api.name.value).toBe('local name');
      c.dispose();
    });

    it('a URI read into the fields with no edit takes the newer string, its options and SRV', async () => {
      const { c } = mountEdit(URI_SAVED);
      c.api.connectionMode.set('form');
      c.api.applyParsedUri(c.api.uri.value);
      c.api.resultCap.set(123);
      profileHolder = profileViewOf({
        ...URI_SAVED,
        configRevision: 2,
        uri: 'mongodb+srv://remote-user@cluster.example/?authSource=remote-auth&retryWrites=true'
      });

      await c.api.reloadProfile();

      expect(c.api.connectionMode.value).toBe('uri');
      expect(c.api.uri.value).toContain('remote-user@cluster.example');
      expect(c.api.uri.value).toMatch(/^mongodb\+srv:\/\/.*retryWrites=true/);
      expect(c.api.srvMode.value).toBe(true);
      expect(c.api.resultCap.value).toBe(123);
      c.dispose();
    });

    it('an endpoint the user changed stays whole; the other fields still come in', async () => {
      const { c } = mountEdit(URI_SAVED);
      c.api.connectionMode.set('form');
      c.api.applyParsedUri(c.api.uri.value);
      c.api.host.set('local-edit');
      profileHolder = profileViewOf({
        ...URI_SAVED,
        configRevision: 2,
        timeout: 9000,
        uri: 'mongodb+srv://u@cluster.example/?retryWrites=true'
      });

      await c.api.reloadProfile();

      expect([c.api.connectionMode.value, c.api.host.value]).toEqual(['form', 'local-edit']);
      expect(c.api.buildUriFromForm()).toContain('retryWrites=false');
      expect(c.api.srvMode.value).toBe(false);
      expect(c.api.timeoutMs.value).toBe(9000);
      c.dispose();
    });
  });

  it('a password typed into the string keeps the endpoint over a Reload', async () => {
    const saved = makeConnection({
      connectionMode: 'uri',
      uri: 'mongodb://u@db:27017',
      password: 'stored'
    });
    const { c, providerProfiles } = mountEdit(saved, { fail: { edit: staleError() } });
    c.api.uri.set('mongodb://u:NEWPASS@db:27017');
    await c.api.submit();
    profileHolder = profileViewOf({ ...saved, configRevision: 2, uri: 'mongodb://u@db2:27017' });

    await c.api.reloadProfile();
    expect(c.api.uri.value).toBe('mongodb://u:NEWPASS@db:27017');

    providerProfiles.update.mutate.mockImplementation(async () => ({ success: true }));
    await c.api.submit();
    expect(providerProfiles.updateDisplay.mutate).not.toHaveBeenCalled();
    expect(inputOf(providerProfiles.update.mutate, 1).secrets.password).toEqual({
      action: 'set',
      value: 'NEWPASS',
      persist: true
    });
    c.dispose();
  });

  it('a password typed after a switch to the fields keeps the fields over a Reload', async () => {
    const saved = makeConnection({
      connectionMode: 'uri',
      uri: 'mongodb://u@db:27017',
      password: 'stored'
    });
    const { c, providerProfiles } = mountEdit(saved, { fail: { edit: staleError() } });
    c.api.connectionMode.set('form');
    c.api.applyParsedUri(c.api.uri.value);
    c.api.password.set('NEWPASS');
    await c.api.submit();
    profileHolder = profileViewOf({ ...saved, configRevision: 2, timeout: 9000 });

    await c.api.reloadProfile();
    expect(c.api.connectionMode.value).toBe('form');

    providerProfiles.update.mutate.mockImplementation(async () => ({ success: true }));
    await c.api.submit();
    expect(inputOf(providerProfiles.update.mutate, 1).secrets.password).toMatchObject({
      action: 'set',
      value: 'NEWPASS'
    });
    c.dispose();
  });

  it('after a Reload that took other changes, a rename alone is a display save', async () => {
    const { c, providerProfiles } = mountEdit(STORED, { fail: { edit: staleError() } });
    changeSetting(c);
    await c.api.submit();
    profileHolder = profileViewOf(makeConnection({ ...STORED, timeout: 45000, configRevision: 2 }));
    await c.api.reloadProfile();
    c.api.name.set('Renamed');

    await c.api.submit();

    expect(providerProfiles.updateDisplay.mutate).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('a Reload of a profile this build cannot edit says why', async () => {
    const { c, toast } = mountEdit(STORED);
    profileHolder = {
      id: 'conn-edit-1',
      providerId: 'test-kv',
      availability: 'unsupported',
      configRevision: 2,
      name: 'Cache',
      color: null
    } as never;

    await c.api.reloadProfile();

    expect(toast.error).toHaveBeenCalledWith('Could not reload the connection', {
      detail: 'This version of Monghoul cannot edit this connection.'
    });
    c.dispose();
  });

  it('a Reload of a deleted profile says so and the save sends nothing', async () => {
    const { c, providerProfiles, toast } = mountEdit(STORED, { fail: { edit: staleError() } });
    changeSetting(c);
    await c.api.submit();
    providerProfiles.get.query.mockRejectedValueOnce(
      Object.assign(new Error('Connection conn-edit-1 not found'), { data: { code: 'NOT_FOUND' } })
    );

    await c.api.reloadProfile();
    await c.api.submit();

    expect([c.api.profileDeleted.value, c.api.staleSave.value]).toEqual([true, false]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(providerProfiles.update.mutate).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('Clear on one AWS box leaves the other box as typed', () => {
    const aws = makeConnection({
      authMethod: 'aws-iam',
      connectionMode: 'form',
      awsSecretAccessKey: 's',
      awsSessionToken: 't'
    });
    const { c } = mountEdit(aws);
    c.api.awsSecretAccessKey.set('typed-key');
    c.api.awsSessionToken.set('typed-token');

    c.api.clearSecret('awsSessionToken');
    expect([c.api.awsSecretAccessKey.value, c.api.awsSessionToken.value]).toEqual([
      'typed-key',
      ''
    ]);
    c.api.awsSessionToken.set('typed-token');
    c.api.clearSecret('awsSecretAccessKey');
    expect([c.api.awsSecretAccessKey.value, c.api.awsSessionToken.value]).toEqual([
      '',
      'typed-token'
    ]);
    c.dispose();
  });

  it('a Reload that fails says so and keeps the stale-save message', async () => {
    const { c, toast } = mountEdit(STORED, { fail: { edit: staleError() } });
    changeSetting(c);
    await c.api.submit();
    profileHolder = null;

    await c.api.reloadProfile();

    expect(toast.error).toHaveBeenCalledWith('Could not reload the connection', {
      detail: 'Connection not found'
    });
    expect(c.api.staleSave.value).toBe(true);
    expect(c.api.reloading.value).toBe(false);
    c.dispose();
  });

  it('URI mode offers Save password for a stored password, until it is cleared', () => {
    const { c } = mountEdit(
      makeConnection({ connectionMode: 'uri', uri: 'mongodb://app@h:27017', password: 'stored' })
    );
    expect(c.api.uriHasPassword.value).toBe(true);
    c.api.clearSecret('password');
    expect(c.api.uriHasPassword.value).toBe(false);
    c.dispose();
  });

  it('add mode has nothing stored', () => {
    const { c } = mount();
    expect(Object.values(c.api.secrets.value)).toEqual(['none', 'none', 'none', 'none', 'none']);
    c.dispose();
  });
});
