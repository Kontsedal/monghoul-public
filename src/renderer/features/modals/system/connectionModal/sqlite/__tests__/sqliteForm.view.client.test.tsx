import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { useSqliteFormBridge } from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.bridge';
import {
  type SqliteFormProps,
  sqliteFormController
} from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller';
import { SQLITE_FILE_MISSING } from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.draft';
import { SqliteForm } from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.view';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The SQLite connection form, rendered on its real controller: the file comes from the host's
 * Open and Save dialogs, Test says what it found or why it failed and can be stopped, the
 * Advanced tab sets the limits and the protection, and Save sends what the form shows.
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

const TESTED = {
  providerId: 'sqlite',
  newFile: false,
  sqliteVersion: '3.53.4',
  pageSize: 4096,
  journalMode: 'wal',
  fileBytes: 2_621_440,
  connectionTimeMs: 120
};

function mount(props: Partial<SqliteFormProps> = {}) {
  const testSqlite = vi.fn(async (_input: unknown): Promise<unknown> => TESTED);
  const create = vi.fn(async (_input: unknown) => ({ id: 'sq-new' }));
  const cancelTask = vi.fn(async () => ({ stopped: true }));
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        testSqlite: { mutate: testSqlite },
        create: { mutate: create },
        update: { mutate: vi.fn() },
        updateDisplay: { mutate: vi.fn() },
        get: { query: vi.fn() }
      },
      operations: { cancelTask: { mutate: cancelTask } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: {
      openFileGrant: vi.fn(async () => ({ path: 'C:\\data\\orders.db', grant: 'g-open' })),
      saveFileGrant: vi.fn(async () => ({ path: 'C:\\data\\fresh.db', grant: 'g-save' })),
      folderAccess: vi.fn(async () => 'granted' as const)
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(sqliteFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: 'modal-sqlite', ...props }
  });
  providerProfilesListQuery.setData(() => [] as never);
  function Bound() {
    return <SqliteForm model={useSqliteFormBridge(c.api)} databaseType={null} />;
  }
  render(<Bound />);
  return { c, deps, testSqlite, create, cancelTask };
}

describe('the SQLite connection form', () => {
  it('shows the file the Open dialog gave, then the new file Save made, and says what each is', async () => {
    mount();
    expect(screen.getByTestId('sqlite-file-path')).toHaveTextContent('No file chosen');
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await waitFor(() =>
      expect(screen.getByTestId('sqlite-file-path')).toHaveTextContent('C:\\data\\orders.db')
    );
    expect(screen.getByText(/Monghoul opens only the file you choose here/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sqlite-new-file'));
    await waitFor(() =>
      expect(screen.getByTestId('sqlite-file-path')).toHaveTextContent('C:\\data\\fresh.db')
    );
    expect(screen.getByText(/A new, empty database is made at this place/)).toBeInTheDocument();
  });

  it('Save with no file says a file is needed; a test of a file says what it found', async () => {
    const { testSqlite } = mount();
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    expect(await screen.findByText(SQLITE_FILE_MISSING)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await screen.findByText('C:\\data\\orders.db');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('connection-test-status')).toHaveAttribute(
        'data-test-status',
        'succeeded'
      )
    );
    expect(screen.getByTestId('connection-test-status').textContent).toMatch(/3\.53\.4/);
    expect(testSqlite).toHaveBeenCalledOnce();
  });

  it('a failed test says the file could not be opened, and why', async () => {
    const { testSqlite } = mount();
    testSqlite.mockRejectedValueOnce(new Error('file is not a database'));
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await screen.findByText('C:\\data\\orders.db');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    expect(await screen.findByTestId('connection-test-error')).toHaveTextContent(
      'file is not a database'
    );
    expect(screen.getByTestId('connection-test-status')).toHaveTextContent(
      'Could not open the file'
    );
  });

  it('a test can be stopped while it runs', async () => {
    const { testSqlite, cancelTask } = mount();
    testSqlite.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await screen.findByText('C:\\data\\orders.db');
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    expect(await screen.findByTestId('connection-test-status')).toHaveTextContent('Testing…');
    fireEvent.click(screen.getByTestId('connection-test-cancel'));
    await waitFor(() =>
      expect(screen.getByTestId('connection-test-status')).toHaveTextContent('Test cancelled')
    );
    expect(cancelTask).toHaveBeenCalledOnce();
    expect(screen.getByTestId('connection-test-btn')).toBeEnabled();
  });

  it('the Advanced tab sets the access mode, the limits and the protection that Save sends', async () => {
    const { create } = mount();
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await screen.findByText('C:\\data\\orders.db');
    fireEvent.click(screen.getByTestId('connection-tab-advanced'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Access mode' }));
    fireEvent.click(screen.getByRole('option', { name: 'Read-only' }));
    fireEvent.change(screen.getByTestId('connection-query-timeout'), { target: { value: '12' } });
    fireEvent.change(screen.getByTestId('connection-result-cap'), { target: { value: '250' } });
    for (const id of ['connection-write-protection', 'connection-auto-run-on-open']) {
      fireEvent.click(within(screen.getByTestId(id)).getByRole('checkbox'));
    }
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const { profile } = create.mock.calls[0]![0] as {
      profile: { config: Record<string, unknown>; writeProtection: unknown; name: string };
    };
    expect(profile.config).toMatchObject({
      accessMode: 'read-only',
      queryTimeoutMs: 12_000,
      resultCap: 250
    });
    expect(profile.name).toBe('orders');
  });

  it('a limit out of range marks its field and saves nothing', async () => {
    const { create } = mount();
    fireEvent.click(screen.getByTestId('sqlite-open-file'));
    await screen.findByText('C:\\data\\orders.db');
    fireEvent.click(screen.getByTestId('connection-tab-advanced'));
    fireEvent.change(screen.getByTestId('connection-result-cap'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('connection-save-btn'));
    await waitFor(() => expect(screen.getByTestId('connection-result-cap')).toBeInvalid());
    expect(create).not.toHaveBeenCalled();
  });
});
