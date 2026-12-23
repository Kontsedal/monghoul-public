import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { useRedisFormBridge } from '@renderer/features/modals/system/connectionModal/redis/redisForm.bridge';
import { redisFormController } from '@renderer/features/modals/system/connectionModal/redis/redisForm.controller';
import type { RedisFormProps } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { RedisForm } from '@renderer/features/modals/system/connectionModal/redis/redisForm.view';
import { PROFILE_CONFLICT } from '@shared/providers/providerErrors';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The Redis connection form, rendered on its real controller: General's server fields, the
 * Security tab's TLS modes and SSH tunnel, each showing only the fields it uses, and Test and
 * Save sending what the form shows.
 */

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

const VIEW = {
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
    tls: { mode: 'disable' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    accessMode: 'read-write',
    keySeparator: ':',
    scanCount: 1000,
    databaseFilter: 'all'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'none', sshPassword: 'none' },
  passwordSaved: false,
  hasPassword: false,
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
  const test = vi.fn(async (_input: unknown): Promise<unknown> => ANSWER);
  const create = vi.fn(async (_input: unknown): Promise<unknown> => ({ id: 'rd-new' }));
  const update = vi.fn(async (_input: unknown): Promise<unknown> => ({ id: 'rd-1' }));
  const get = vi.fn(async (_input: unknown): Promise<unknown> => VIEW);
  const cancelTask = vi.fn(async () => ({ stopped: true }));
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        test: { mutate: test },
        create: { mutate: create },
        update: { mutate: update },
        updateDisplay: { mutate: vi.fn(async () => undefined) },
        get: { query: get },
        forgetHostKey: { mutate: vi.fn(async () => undefined) }
      },
      operations: { cancelTask: { mutate: cancelTask } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFile: vi.fn(async () => '/picked/ca.crt') },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(redisFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: 'modal-rd', ...props }
  });
  providerProfilesListQuery.setData(() => [] as never);
  function Bound() {
    return <RedisForm model={useRedisFormBridge(c.api)} databaseType={null} />;
  }
  render(<Bound />);
  const sentProfile = (mock: typeof test | typeof create) =>
    (mock.mock.calls.at(-1)![0] as { profile: Record<string, unknown> }).profile;
  return { c, deps, test, create, update, get, cancelTask, sentProfile };
}

const setValue = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
const pickTls = (label: RegExp) => {
  fireEvent.click(screen.getByRole('combobox', { name: 'TLS mode' }));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

describe('the Redis connection form', () => {
  it('Test sends the server the General tab names, and shows what the server is', async () => {
    const { test, sentProfile } = mount();
    setValue('connection-host-input', 'cache.internal');
    setValue('connection-port-input', '6380');
    setValue('connection-database-input', '4');
    setValue('connection-username-input', 'app');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    await waitFor(() => expect(test).toHaveBeenCalledOnce());
    expect(sentProfile(test)).toMatchObject({
      providerId: 'redis',
      config: { host: 'cache.internal', port: 6380, database: 4, username: 'app' }
    });
    await waitFor(() =>
      expect(screen.getByTestId('connection-test-status').textContent).toMatch(/8\.1\.11/)
    );
  });

  it('a failed test says why and keeps the form', async () => {
    const { test } = mount();
    test.mockRejectedValueOnce(new Error('WRONGPASS invalid username-password pair'));
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    expect(await screen.findByTestId('connection-test-error')).toHaveTextContent('WRONGPASS');
  });

  it('plain text to a remote host warns, and a local host does not', () => {
    mount();
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-tab-security'));
    expect(screen.getByTestId('connection-plain-warning')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('connection-tab-general'));
    setValue('connection-host-input', '127.0.0.1');
    fireEvent.click(screen.getByTestId('connection-tab-security'));
    expect(screen.queryByTestId('connection-plain-warning')).toBeNull();
  });

  it('each TLS mode shows the fields it uses, and Save sends the mode with its files', async () => {
    const { create, sentProfile, deps } = mount();
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-tab-security'));
    expect(screen.queryByTestId('connection-skip-host-check')).toBeNull();

    pickTls(/system/i);
    expect(screen.getByTestId('connection-skip-host-check')).toHaveTextContent(
      /Any certificate that a public authority issued then passes/
    );
    expect(screen.queryByText('CA certificate file')).toBeNull();

    pickTls(/CA file/i);
    expect(screen.getByText('CA certificate file')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Browse/i })[0]!);
    await waitFor(() => expect(deps.dialog.openFile).toHaveBeenCalled());
    fireEvent.click(within(screen.getByTestId('connection-skip-host-check')).getByRole('checkbox'));

    fireEvent.click(screen.getByTestId('connection-save-btn'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect((sentProfile(create)['config'] as { tls: unknown }).tls).toEqual({
      mode: 'verify-ca',
      caPath: '/picked/ca.crt',
      skipHostCheck: true
    });
  });

  it('the SSH tunnel shows its fields, and a private key replaces the password', async () => {
    const { create, sentProfile } = mount();
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-tab-security'));
    expect(screen.queryByTestId('connection-ssh-host-input')).toBeNull();
    fireEvent.click(within(screen.getByTestId('connection-ssh-enabled')).getByRole('checkbox'));
    // Plain text through a tunnel says so in its own words.
    expect(screen.getByTestId('connection-plain-warning')).toBeInTheDocument();
    setValue('connection-ssh-host-input', 'bastion.internal');
    fireEvent.change(screen.getByPlaceholderText('ssh_user'), { target: { value: 'ops' } });
    expect(screen.getByPlaceholderText('SSH password')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'SSH Authentication Method' }));
    fireEvent.click(screen.getByRole('option', { name: 'Private Key Authentication' }));
    expect(screen.queryByPlaceholderText('SSH password')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('~/.ssh/id_ed25519'), {
      target: { value: '/keys/id' }
    });
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(sentProfile(create)['config']).toMatchObject({
      ssh: { host: 'bastion.internal', username: 'ops', privateKeyPath: '/keys/id' }
    });
  });

  it('the Advanced tab sets the access mode and the scan batch, and Save sends them', async () => {
    const { create, sentProfile } = mount();
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-tab-advanced'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Access mode' }));
    fireEvent.click(screen.getByRole('option', { name: /Read-only/ }));
    setValue('connection-scan-count', '250');
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(sentProfile(create)['config']).toMatchObject({
      accessMode: 'read-only',
      scanCount: 250
    });
  });

  it('a running test can be stopped, and the server is told', async () => {
    const { test, cancelTask } = mount();
    test.mockImplementationOnce(() => new Promise(() => {}));
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    fireEvent.click(await screen.findByTestId('connection-test-cancel'));
    await waitFor(() =>
      expect(screen.getByTestId('connection-test-status')).toHaveAttribute(
        'data-test-status',
        'cancelled'
      )
    );
    expect(cancelTask).toHaveBeenCalledOnce();
  });

  it('a refused save says why and keeps the form; Cancel closes it', async () => {
    const { create, deps } = mount();
    create.mockRejectedValueOnce(new Error('A connection with this name exists.'));
    setValue('connection-host-input', 'cache.internal');
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    expect(await screen.findByTestId('connection-save-error')).toHaveTextContent(
      'A connection with this name exists.'
    );
    expect(deps.modals.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deps.modals.close).toHaveBeenCalledWith('modal-rd');
  });

  it('a save over a profile another window changed offers Reload, which keeps the edits', async () => {
    const { update, get } = mount({ mode: 'edit', profile: VIEW as never });
    update.mockRejectedValueOnce(
      Object.assign(new Error('changed'), { data: { appCode: PROFILE_CONFLICT } })
    );
    setValue('connection-port-input', '6390');
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    expect(await screen.findByTestId('connection-stale-save')).toBeInTheDocument();
    get.mockResolvedValueOnce({
      ...VIEW,
      configRevision: 3,
      config: { ...VIEW.config, host: 'cache.other' }
    });
    fireEvent.click(screen.getByTestId('connection-reload'));
    await waitFor(() => expect(screen.queryByTestId('connection-stale-save')).toBeNull());
    expect(screen.getByTestId('connection-host-input')).toHaveValue('cache.other');
    expect(screen.getByTestId('connection-port-input')).toHaveValue('6390');
  });
});
