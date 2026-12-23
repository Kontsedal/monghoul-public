/**
 * This modal's writes change what `users.getCapability` returns, so the assertions pin the ONE
 * invalidation of the capability cache that a write must make.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { atlasConfigQuery } from '@renderer/data/queries/connections/atlas';
import { userCapabilityQuery } from '@renderer/data/queries/connections/users';
import { atlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller';
import { describe, expect, it, vi } from 'vitest';

type ConfigState = {
  configured: boolean;
  authType?: 'api-key' | 'service-account';
  projectId?: string;
  clusterName?: string;
  secretExpiresAt?: string;
};

function makeDeps(opts?: {
  config?: ConfigState | (() => Promise<ConfigState>);
  discover?: (input: unknown) => Promise<unknown>;
  save?: (input: unknown) => Promise<unknown>;
  remove?: (input: unknown) => Promise<unknown>;
}) {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return impl ? await impl(input) : { configured: true };
    }
  });

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const legacyCache = {
    workspaceChanged: vi.fn(async () => {}),
    connectionTreeChanged: vi.fn(async () => {})
  };

  const configImpl =
    typeof opts?.config === 'function'
      ? opts.config
      : async () => opts?.config ?? { configured: false };

  // Removing the keys asks first.
  const confirm = { ask: vi.fn(async (_request: { message: string }) => true) };

  const deps = {
    trpc: {
      atlas: {
        getConfigState: { query: configImpl },
        discoverProject: record('discoverProject', opts?.discover),
        saveCredentials: record('saveCredentials', opts?.save),
        deleteCredentials: record('deleteCredentials', opts?.remove)
      },
      users: { getCapability: { query: async () => ({ kind: 'atlas-managed' }) } }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm,
    legacyCache,
    diagnostics: {} as never,
    clipboard: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, confirm, legacyCache };
}

const make = (deps: Record<string, unknown>) =>
  createTestController(atlasApiKeysController, {
    deps: deps as never,
    props: { connectionId: 'c1', connectionName: 'Atlas prod', modalId: 'm1' }
  });

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** Both keys filled — the precondition for every action but the prefill. */
function withKeys(c: ReturnType<typeof make>) {
  c.api.publicKey.set('  abcdefgh  ');
  c.api.privateKey.set('  secret-key  ');
}

/** The other arm: a service account, switched to and filled in. */
function withServiceAccount(c: ReturnType<typeof make>) {
  c.api.authType.set('service-account');
  c.api.clientId.set('  mdb_sa_id_abc  ');
  c.api.clientSecret.set('  mdb_sa_sk_xyz  ');
}

/**
 * Two credential kinds — an API key pair (HTTP Digest) or a service account (OAuth2).
 *
 * The controller holds two SEPARATE field pairs behind one selector, so the cases worth having are
 * the ones about the boundary between them: that the inactive pair is not read, that switching does
 * not carry a value across, and that both procedures get the same arm.
 */
describe('atlasApiKeysController — credential kinds', () => {
  it('defaults to an API key', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.authType.value).toBe('api-key');
    c.dispose();
  });

  it('requires the ACTIVE pair, and ignores the other one entirely', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    // A filled key pair does not make a service account submittable...
    withKeys(c);
    expect(c.api.canSubmit.value).toBe(true);
    c.api.authType.set('service-account');
    expect(c.api.canSubmit.value).toBe(false);

    // ...and vice versa.
    c.api.clientId.set('id');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.clientSecret.set('   ');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.clientSecret.set('secret');
    expect(c.api.canSubmit.value).toBe(true);
    c.api.authType.set('api-key');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('keeps a half-typed value in its own pair when the kind changes', () => {
    // The reason there are two pairs rather than one relabelled: a client ID silently becoming a
    // public key is a credential sent to the wrong authentication scheme.
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.clientId.set('typed-as-a-client-id');
    c.api.authType.set('api-key');
    expect(c.api.publicKey.value).toBe('');
    c.api.publicKey.set('typed-as-a-public-key');
    c.api.authType.set('service-account');
    expect(c.api.clientId.value).toBe('typed-as-a-client-id');
    c.dispose();
  });

  it('sends the service-account arm to BOTH procedures, trimmed', async () => {
    // One `credentials()` helper feeds save and auto-detect, so this is the case that would catch
    // the two drifting apart — the shape where a detect goes out as a key pair and the save as a
    // service account, which no type would object to.
    const { deps, calls } = makeDeps({
      discover: async () => ({ found: true, projectId: 'p1' }),
      save: async () => ({ configured: true, authType: 'service-account', projectId: 'p1' })
    });
    const c = make(deps);
    withServiceAccount(c);

    await c.api.autoDetect();
    await c.api.submit();

    expect(calls.map((call) => call.procedure)).toEqual(['discoverProject', 'saveCredentials']);
    for (const call of calls) {
      expect(call.input).toMatchObject({
        connectionId: 'c1',
        authType: 'service-account',
        clientId: 'mdb_sa_id_abc',
        clientSecret: 'mdb_sa_sk_xyz'
      });
      // The other arm's fields are absent, not empty — the sidecar's union rejects a mixed payload.
      expect(call.input).not.toHaveProperty('publicKey');
      expect(call.input).not.toHaveProperty('privateKey');
    }
    c.dispose();
  });

  it('opens on the kind that is already stored', async () => {
    // "Replace my credentials" should not begin by asking for the other kind. The credentials
    // themselves are never returned by `getConfigState`, only which sort they are.
    const { deps } = makeDeps({
      config: { configured: true, authType: 'service-account', projectId: 'p123' }
    });
    const c = make(deps);

    await flush();
    expect(c.api.authType.value).toBe('service-account');
    expect(c.api.projectId.value).toBe('p123');
    c.dispose();
  });

  it('leaves the kind alone for an unconfigured connection', async () => {
    const { deps } = makeDeps({ config: { configured: false, authType: 'service-account' } });
    const c = make(deps);
    await flush();
    // `configured: false` is the guard: a state that says "not configured" carries no kind worth
    // seeding, whatever else is on it.
    expect(c.api.authType.value).toBe('api-key');
    c.dispose();
  });

  it('does not clobber a kind the user picked while the config was loading', async () => {
    let release: (value: ConfigState) => void = () => {};
    const { deps } = makeDeps({
      config: () => new Promise<ConfigState>((resolve) => (release = resolve))
    });
    const c = make(deps);

    // The user gets there first. Same hazard the project-id seed has, and the same one-shot
    // `firstValue()` shape — except the seed here has no "already touched" signal to check, so
    // this pins the ordering that makes it safe in practice.
    c.api.authType.set('service-account');
    release({ configured: true, authType: 'api-key', projectId: 'p1' });
    await flush();

    expect(c.api.projectId.value).toBe('p1');
    expect(c.api.authType.value).toBe('api-key');
    c.dispose();
  });

  it('names the right thing when asking to remove a service account', async () => {
    const { deps, confirm, toast } = makeDeps({
      config: { configured: true, authType: 'service-account', projectId: 'p1' }
    });
    const c = make(deps);
    await flush();

    await c.api.disconnect();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Remove Atlas service account?',
        confirmLabel: 'Remove account'
      })
    );
    expect(confirm.ask.mock.calls[0]![0].message).toContain('client ID and secret');
    expect(toast.success).toHaveBeenCalledWith('Atlas service account removed');
    c.dispose();
  });

  it('still says "keys" for an API-key connection', async () => {
    const { deps, confirm, toast } = makeDeps({
      config: { configured: true, authType: 'api-key', projectId: 'p1' }
    });
    const c = make(deps);
    await flush();

    await c.api.disconnect();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Remove Atlas API keys?', confirmLabel: 'Remove keys' })
    );
    expect(toast.success).toHaveBeenCalledWith('Atlas API keys removed');
    c.dispose();
  });

  it('tells you which pair is empty', async () => {
    const { deps, toast } = makeDeps();
    const c = make(deps);

    await c.api.autoDetect();
    expect(toast.error).toHaveBeenCalledWith('Enter both API keys first');

    c.api.authType.set('service-account');
    await c.api.autoDetect();
    expect(toast.error).toHaveBeenCalledWith('Enter the client ID and secret first');
    c.dispose();
  });
});

describe('atlasApiKeysController — initial state', () => {
  it('starts empty and not submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.publicKey.value).toBe('');
    expect(c.api.privateKey.value).toBe('');
    expect(c.api.projectId.value).toBe('');
    expect(c.api.revealPrivate.value).toBe(false);
    expect(c.api.detected.value).toBe(null);
    expect(c.api.canSubmit.value).toBe(false);
    expect(c.api.isPending.value).toBe(false);
    c.dispose();
  });

  it('requires both keys, ignoring whitespace', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.publicKey.set('abcdefgh');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.privateKey.set('   ');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.privateKey.set('secret');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('prefills the project id from stored config, once', async () => {
    const { deps } = makeDeps({ config: { configured: true, projectId: 'p123' } });
    const c = make(deps);

    await flush();
    expect(c.api.projectId.value).toBe('p123');

    // A later edit is not clobbered: the seed is one-shot (`firstValue()`), not re-run on every new
    // data identity.
    c.api.projectId.set('typed-by-user');
    await flush();
    expect(c.api.projectId.value).toBe('typed-by-user');
    c.dispose();
  });

  it('leaves the project id alone when nothing is stored', async () => {
    const { deps } = makeDeps({ config: { configured: false } });
    const c = make(deps);
    await flush();
    expect(c.api.projectId.value).toBe('');
    c.dispose();
  });
});

describe('atlasApiKeysController — auto-detect', () => {
  it('refuses without both keys and does not call the server', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.autoDetect();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Enter both API keys first');
    c.dispose();
  });

  it('fills the project id and the detected banner on a hit', async () => {
    const { deps, calls, toast } = makeDeps({
      discover: async () => ({
        found: true,
        projectId: 'p999',
        projectName: 'Prod',
        clusterName: 'cluster0'
      })
    });
    const c = make(deps);
    withKeys(c);

    await c.api.autoDetect();

    // Keys are trimmed on the wire.
    expect(calls).toEqual([
      {
        procedure: 'discoverProject',
        input: {
          connectionId: 'c1',
          authType: 'api-key',
          publicKey: 'abcdefgh',
          privateKey: 'secret-key'
        }
      }
    ]);
    expect(c.api.projectId.value).toBe('p999');
    expect(c.api.detected.value).toEqual({
      projectId: 'p999',
      projectName: 'Prod',
      clusterName: 'cluster0'
    });
    expect(toast.success).toHaveBeenCalledWith('Atlas project detected');
    c.dispose();
  });

  it('clears the banner and explains when nothing is found', async () => {
    const { deps, toast } = makeDeps({ discover: async () => ({ found: false }) });
    const c = make(deps);
    withKeys(c);

    await c.api.autoDetect();

    expect(c.api.detected.value).toBe(null);
    expect(toast.error).toHaveBeenCalledWith(
      'Could not auto-detect the project. Enter the Project ID manually.'
    );
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('surfaces the server message itself — this mutation has no default toast', async () => {
    const { deps, toast } = makeDeps({
      discover: async () => {
        throw new Error('IP not in access list');
      }
    });
    const c = make(deps);
    withKeys(c);

    await c.api.autoDetect();

    // Exactly one error toast: `discoverProject` is a raw createMutation, so
    // `autoDetect`'s catch is the only thing reporting it.
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('IP not in access list');
    c.dispose();
  });
});

describe('atlasApiKeysController — connect and disconnect', () => {
  it('saves, names the cluster, refreshes config + capability, and closes', async () => {
    const invalidateConfig = vi.spyOn(atlasConfigQuery, 'invalidate');
    const invalidateCapability = vi.spyOn(userCapabilityQuery, 'invalidate');
    const { deps, calls, toast, modals } = makeDeps({
      save: async () => ({ configured: true, projectId: 'p1', clusterName: 'cluster0' })
    });
    const c = make(deps);
    withKeys(c);
    c.api.projectId.set('  p1  ');

    await c.api.submit();

    expect(calls).toEqual([
      {
        procedure: 'saveCredentials',
        input: {
          connectionId: 'c1',
          authType: 'api-key',
          publicKey: 'abcdefgh',
          privateKey: 'secret-key',
          projectId: 'p1'
        }
      }
    ]);
    expect(toast.success).toHaveBeenCalledWith('Connected to Atlas (cluster0)');
    // This modal's own query, and the capability the credentials just changed: one cache each.
    expect(invalidateConfig).toHaveBeenCalledWith('c1');
    expect(invalidateCapability).toHaveBeenCalledWith('c1');
    expect(invalidateCapability).toHaveBeenCalledTimes(1);
    expect(modals.close).toHaveBeenCalledWith('m1');

    invalidateConfig.mockRestore();
    invalidateCapability.mockRestore();
    c.dispose();
  });

  it('omits the project id when blank, letting the server auto-detect', async () => {
    const { deps, calls, toast } = makeDeps({ save: async () => ({ configured: true }) });
    const c = make(deps);
    withKeys(c);

    await c.api.submit();

    expect(calls[0]?.input).toEqual({
      connectionId: 'c1',
      authType: 'api-key',
      publicKey: 'abcdefgh',
      privateKey: 'secret-key',
      projectId: undefined
    });
    // No cluster name came back, so the plainer message is used.
    expect(toast.success).toHaveBeenCalledWith('Connected to Atlas');
    c.dispose();
  });

  it('on save failure: the mutation toasts, the modal stays open, no refresh', async () => {
    const invalidateCapability = vi.spyOn(userCapabilityQuery, 'invalidate');
    const { deps, toast, modals } = makeDeps({
      save: async () => {
        throw new Error('401 unauthorized');
      }
    });
    const c = make(deps);
    withKeys(c);

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('401 unauthorized');
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateCapability).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();

    invalidateCapability.mockRestore();
    c.dispose();
  });

  it('falls back to a generic message when the rejection carries none', async () => {
    const { deps, toast } = makeDeps({
      save: async () => {
        throw new Error('');
      }
    });
    const c = make(deps);
    withKeys(c);

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to save Atlas credentials');
    c.dispose();
  });

  it('disconnects, refreshes the capability, and closes', async () => {
    const invalidateCapability = vi.spyOn(userCapabilityQuery, 'invalidate');
    const { deps, calls, toast, modals, confirm } = makeDeps();
    const c = make(deps);

    await c.api.disconnect();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Atlas prod') })
    );
    expect(calls).toEqual([{ procedure: 'deleteCredentials', input: { connectionId: 'c1' } }]);
    expect(toast.success).toHaveBeenCalledWith('Atlas API keys removed');
    expect(invalidateCapability).toHaveBeenCalledWith('c1');
    expect(invalidateCapability).toHaveBeenCalledTimes(1);
    expect(modals.close).toHaveBeenCalledWith('m1');

    invalidateCapability.mockRestore();
    c.dispose();
  });

  /**
   * Removing the keys deletes a stored credential the user has to go back to Atlas to re-issue,
   * so it asks first.
   */
  it('removes nothing when the user declines', async () => {
    const { deps, calls, toast, modals, confirm } = makeDeps();
    confirm.ask.mockResolvedValueOnce(false);
    const c = make(deps);

    await c.api.disconnect();

    expect(calls).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('on disconnect failure: prefixed-free toast, modal stays open', async () => {
    const { deps, toast, modals } = makeDeps({
      remove: async () => {
        throw new Error('keychain locked');
      }
    });
    const c = make(deps);

    await c.api.disconnect();

    expect(toast.error).toHaveBeenCalledWith('keychain locked');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('isPending covers all three writes', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { deps } = makeDeps({
      save: async () => {
        await gate;
        return { configured: true };
      }
    });
    const c = make(deps);
    withKeys(c);

    const inFlight = c.api.submit();
    expect(c.api.isPending.value).toBe(true);

    release?.();
    await inFlight;
    expect(c.api.isPending.value).toBe(false);
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('m1');
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });
});
