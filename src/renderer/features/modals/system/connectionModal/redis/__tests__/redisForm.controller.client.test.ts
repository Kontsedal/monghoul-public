import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { TLS_WEAKER_TEXT } from '@renderer/features/modals/system/connectionModal/connectionModal.tlsWeaker';
import { redisFormController } from '@renderer/features/modals/system/connectionModal/redis/redisForm.controller';
import type { RedisFormProps } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The Redis form's controller: a Test sends a Redis profile and keeps the answer only while the
 * draft is the one it tested; Paste URL fills the fields with no password in the summary; a Save of
 * the name alone keeps the revision; Edit seeds the saved profile.
 */

const MODAL_ID = 'modal-rd';

let invalidate: MockInstance;
let refresh: MockInstance;
beforeEach(() => {
  invalidate = vi.spyOn(profilesQuery, 'invalidate').mockImplementation(async () => {});
  refresh = vi.spyOn(sidebarTree, 'refreshSidebarSection').mockImplementation(async () => {});
});
afterEach(() => {
  invalidate.mockRestore();
  refresh.mockRestore();
});

const VIEW: RedisProfileView = {
  id: 'rd-1',
  providerId: 'redis',
  availability: 'available',
  configRevision: 2,
  name: 'Sessions',
  color: null,
  config: {
    version: 1,
    host: 'cache.internal',
    port: 6380,
    database: 4,
    username: 'app',
    tls: { mode: 'verify-system', skipHostCheck: true },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    accessMode: 'read-only',
    keySeparator: '/',
    scanCount: 1000,
    databaseFilter: 'all'
  },
  settings: { storeResultDocs: 'off', writeProtection: true },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

const ANSWER = {
  providerId: 'redis',
  serverKind: 'valkey',
  serverVersion: '8.1.11',
  role: 'primary',
  user: { name: 'app', verified: true },
  database: 4,
  connectionTimeMs: 3,
  notices: [],
  guard: { kind: 'app-only', text: 'Only Monghoul refuses writes.' }
};

function mount(props: Partial<RedisFormProps> = {}) {
  const test = vi.fn(async () => ANSWER);
  const create = vi.fn(async () => ({ id: 'rd-new' }));
  const update = vi.fn(async () => ({ id: 'rd-1' }));
  const updateDisplay = vi.fn(async () => undefined);
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        test: { mutate: test },
        create: { mutate: create },
        update: { mutate: update },
        updateDisplay: { mutate: updateDisplay },
        get: { query: vi.fn(async () => VIEW) },
        forgetHostKey: { mutate: vi.fn(async () => undefined) }
      },
      operations: { cancelTask: { mutate: vi.fn(async () => ({ stopped: true })) } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFile: vi.fn(async () => '/picked/client.crt') },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(redisFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: MODAL_ID, ...props }
  });
  providerProfilesListQuery.setData(() => [] as never);
  return { c, deps, test, create, update, updateDisplay };
}

describe('the Redis form', () => {
  it('Test sends a Redis profile and shows the answer until a read field changes', async () => {
    const { c, test } = mount();
    c.api.update({ host: 'cache.internal', username: 'app', password: 'pw', database: '4' });
    await c.api.testConnection();
    const [vars] = test.mock.calls[0] as unknown as [{ profile: Record<string, unknown> }];
    expect(vars.profile).toMatchObject({
      providerId: 'redis',
      config: {
        host: 'cache.internal',
        port: 6379,
        database: 4,
        username: 'app',
        tls: { mode: 'disable' }
      },
      secrets: { password: { action: 'set', value: 'pw', persist: true } }
    });
    expect(c.api.testState.peek()).toMatchObject({
      status: 'succeeded',
      answer: { serverKind: 'valkey' }
    });
    c.api.update({ name: 'Renamed' });
    expect(c.api.testState.peek().status).toBe('succeeded');
    c.api.update({ database: '5' });
    expect(c.api.testState.peek().status).toBe('idle');
  });

  it('a failed check sends nothing and shows the tab that holds the error', async () => {
    const { c, test } = mount();
    c.api.update({ scanCount: '1' });
    await c.api.testConnection();
    expect(test).not.toHaveBeenCalled();
    expect(c.api.activeTab.peek()).toBe('advanced');
  });

  it('Paste URL fills the fields; its summary holds no password; a note for an option', () => {
    const { c } = mount();
    c.api.openPasteUrl();
    c.api.setPasteUrl('rediss://ann:secret@cache.internal:6380/2?timeout=5');
    c.api.applyPasteUrl();
    expect(c.api.draft.peek()).toMatchObject({
      host: 'cache.internal',
      port: '6380',
      database: '2',
      username: 'ann',
      password: 'secret',
      tlsMode: 'verify-system'
    });
    expect(c.api.appliedUrl.peek()).toEqual({
      summary: 'rediss://ann@cache.internal:6380/2',
      notes: ["The URL's option timeout was not used. Set Connect timeout on the Advanced tab."]
    });
    expect(c.api.pasteUrl.peek().value).toBe('');
  });

  it('a bad URL shows its error and keeps the draft', () => {
    const { c } = mount();
    c.api.openPasteUrl();
    c.api.setPasteUrl('redis+sentinel://h');
    c.api.applyPasteUrl();
    expect(c.api.pasteUrl.peek().error).toContain('Sentinel');
    expect(c.api.draft.peek().host).toBe('localhost');
  });

  it('Edit seeds the saved profile; a name change alone keeps the revision', async () => {
    const { c, update, updateDisplay } = mount({ mode: 'edit', profile: VIEW });
    expect(c.api.draft.peek()).toMatchObject({
      host: 'cache.internal',
      port: '6380',
      database: '4',
      username: 'app',
      tlsMode: 'verify-system',
      skipHostCheck: true,
      accessMode: 'read-only',
      keySeparator: '/',
      scanCount: '1000',
      databaseFilter: 'all',
      storeResultDocs: 'off',
      writeProtection: true
    });
    expect(c.api.secrets.peek().password).toBe('stored');
    c.api.update({ name: 'Sessions EU' });
    await c.api.submit();
    expect(updateDisplay).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });

  it('Save creates the profile with the empty password box kept, then closes', async () => {
    const { c, create, deps } = mount();
    c.api.update({ name: 'Local' });
    await c.api.submit();
    const [vars] = create.mock.calls[0] as unknown as [
      { profile: { secrets: { password: unknown } } }
    ];
    expect(vars.profile.secrets.password).toEqual({ action: 'keep' });
    expect(deps.modals.close).toHaveBeenCalledWith(MODAL_ID);
  });

  it('the client key picker reuses the CA dialog', async () => {
    const { c, deps } = mount();
    await c.api.browseFile('clientKeyPath');
    expect(deps.dialog.openFile).toHaveBeenCalledWith('ca-certificate');
    expect(c.api.draft.peek().clientKeyPath).toBe('/picked/client.crt');
  });

  it('warns when an edit makes TLS weaker while the saved password stays saved', () => {
    // The profile verifies with the system CAs and skips the host check: TLS with no check.
    const { c } = mount({ mode: 'edit', profile: VIEW });
    expect(c.api.tlsWeaker.peek()).toBeNull();
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.tlsWeaker.peek()).toBe(TLS_WEAKER_TEXT);
    // Save password off removes it; a stronger mode needs no warning.
    c.api.update({ savePassword: false });
    expect(c.api.tlsWeaker.peek()).toBeNull();
    c.api.update({ savePassword: true, tlsMode: 'verify-system', skipHostCheck: false });
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('Clear of the stored password ends the TLS warning', () => {
    const { c } = mount({ mode: 'edit', profile: VIEW });
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.tlsWeaker.peek()).toBe(TLS_WEAKER_TEXT);
    c.api.clearSecret('password');
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('a Reload compares with the reloaded profile, not the first one', async () => {
    const { c, deps } = mount({ mode: 'edit', profile: VIEW });
    // Another window turned the stored profile's TLS off, so the same draft is not weaker.
    const off = { ...VIEW, config: { ...VIEW.config, tls: { mode: 'disable' as const } } };
    (deps.trpc.providerProfiles.get.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce(off);
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.tlsWeaker.peek()).toBe(TLS_WEAKER_TEXT);
    await c.api.reloadProfile();
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('a host on this computer gets no warning', () => {
    const { c } = mount({ mode: 'edit', profile: VIEW });
    c.api.update({ host: '127.0.0.1', tlsMode: 'disable' });
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('a new profile has no saved password, so TLS off gives no warning', () => {
    const { c } = mount({ mode: 'add' });
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('Clear then a pasted password replaces the stored one', () => {
    const { c } = mount({ mode: 'edit', profile: VIEW });
    c.api.clearSecret('password');
    expect(c.api.secrets.peek().password).toBe('cleared');
    c.api.openPasteUrl();
    c.api.setPasteUrl('redis://app:new@cache.internal:6380/4');
    c.api.applyPasteUrl();
    expect(c.api.secrets.peek().password).toBe('stored');
    expect(c.api.draft.peek()).toMatchObject({ password: 'new', passwordSet: true });
  });

  it('Cancel test stops the operation and keeps the draft', async () => {
    const { c, deps, test } = mount();
    let release: (value: unknown) => void = () => undefined;
    test.mockImplementationOnce(() => new Promise((done) => (release = done)) as never);
    c.api.update({ host: 'cache.internal' });
    const running = c.api.testConnection();
    await Promise.resolve();
    c.api.cancelTest();
    expect(c.api.testState.peek().status).toBe('cancelled');
    release(ANSWER);
    await running;
    expect(c.api.testState.peek().status).toBe('cancelled');
    expect(deps.trpc.operations.cancelTask.mutate).toHaveBeenCalledTimes(1);
    expect(c.api.draft.peek().host).toBe('cache.internal');
  });

  it('a TLS change drops the CA error it hid', async () => {
    const { c } = mount();
    c.api.update({ tlsMode: 'verify-ca' });
    await c.api.testConnection();
    expect(c.api.errors.peek().caPath).toBeDefined();
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.errors.peek().caPath).toBeUndefined();
  });
});
