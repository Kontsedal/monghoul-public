import type { MCPActivityFilter, MCPActivityListRow } from '@renderer/data/queries/mcp';
import { aiActivityModalController } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.controller';
import { registerToastService } from '@renderer/platform/services';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderAttachedModal } from '@tests/helpers/client/attachedModal';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The modal frame needs the modal stack; the window's content is the subject.
vi.mock('@renderer/workspace/modals/modalSystem', async (original) => ({
  ...(await original<object>()),
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-title': title }, children)
}));

import { AiActivityModal } from '@renderer/features/modals/system/aiActivityModal';

/**
 * The AI Activity window, mounted as the app mounts it: each filter narrows the request the
 * list sends, Reset clears them all, Clear asks first and empties the trail, and a trail that
 * is empty with the MCP server off says the window has nothing to show.
 */

const NOW = Date.now();

const row = (over: Partial<MCPActivityListRow> & { id: string }): MCPActivityListRow =>
  ({
    type: 'tool_call',
    toolName: 'query_execute',
    riskClass: 'destructive',
    connectionId: 'conn-1',
    connectionName: 'Local',
    dbName: 'testdb',
    outcome: 'success',
    durationMs: 12,
    createdAt: NOW - 30_000,
    ...over
  }) as MCPActivityListRow;

const ROWS = [
  row({ id: 'act-1' }),
  row({ id: 'act-2', toolName: 'profile_list', riskClass: 'read', outcome: 'error' })
];

beforeEach(() => {
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
});

function open(options: { rows?: MCPActivityListRow[]; enabled?: boolean } = {}) {
  let rows = options.rows ?? ROWS;
  const getActivity = vi.fn(async (_filter: MCPActivityFilter | undefined) => rows);
  const clearActivity = vi.fn(async () => {
    rows = [];
    return { ok: true };
  });
  const confirm = { ask: vi.fn(async (_options: unknown) => true) };
  const trpc = {
    providerProfiles: fakeProfileRoutes(() => [
      { id: 'conn-1', name: 'Local', color: '#fff', databases: [] }
    ]),
    mcp: {
      getActivity: { query: getActivity },
      activityCount: { query: vi.fn(async () => rows.length) },
      getSettings: { query: vi.fn(async () => ({ enabled: options.enabled ?? true })) },
      activityDistinctTools: { query: vi.fn(async () => ['query_execute', 'profile_list']) },
      activityDistinctClients: { query: vi.fn(async () => []) },
      activityStorageSize: { query: vi.fn(async () => 4096) },
      getActivityById: {
        query: vi.fn(async (id: string) => ({ ...rows.find((r) => r.id === id), id }))
      },
      clearActivity: { mutate: clearActivity }
    },
    operationLogs: { getActivity: { query: vi.fn(async () => ({ activity: null })) } },
    workspace: {
      getShell: {
        query: vi.fn(async () => ({ windows: [], panels: {}, version: 1, tabMeta: {} }))
      }
    }
  };
  const deps = {
    trpc: trpc as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { openRegistry: vi.fn(), open: vi.fn(), close: vi.fn(), closeAll: vi.fn() },
    confirm,
    platform: { focusWindow: vi.fn(async () => {}) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  };
  const view = renderAttachedModal(
    aiActivityModalController,
    { modalId: 'ai-activity-modal' } as never,
    deps,
    <AiActivityModal />
  );
  /** The filter of the newest list request. */
  const lastFilter = () => getActivity.mock.calls.at(-1)?.[0];
  return { ...view, getActivity, clearActivity, confirm, lastFilter };
}

/** The filters have no label of their own: each is found by the value it shows. */
const pick = (current: RegExp, option: RegExp) => {
  const trigger = screen
    .getAllByRole('combobox')
    .find((element) => current.test(element.textContent ?? ''));
  if (!trigger) throw new Error(`no filter shows ${current}`);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('the AI Activity window', () => {
  it('counts the trail, and each filter narrows the request the list sends', async () => {
    const { lastFilter } = open();
    expect(await screen.findByTestId('ai-activity-count')).toHaveTextContent('2 entries');
    pick(/All Outcomes/, /^Failed/);
    await waitFor(() => expect(lastFilter()).toMatchObject({ outcome: 'error' }));
    pick(/All Risk/, /^Read/);
    await waitFor(() =>
      expect(lastFilter()).toMatchObject({ outcome: 'error', riskClass: 'read' })
    );
    pick(/All Time/, /^Last Hour/);
    await waitFor(() => expect(lastFilter()?.startDate).toBeDefined());
    pick(/All Connections/, /Local/);
    await waitFor(() => expect(lastFilter()).toMatchObject({ connectionId: 'conn-1' }));
  });

  it('Reset shows how many filters are on, and clears them all', async () => {
    const { lastFilter } = open();
    await screen.findByTestId('ai-activity-count');
    pick(/All Outcomes/, /^Failed/);
    pick(/All Risk/, /^Read/);
    const reset = await screen.findByRole('button', { name: /Reset/ });
    expect(reset).toHaveTextContent('Reset2');
    fireEvent.click(reset);
    await waitFor(() => expect(lastFilter()?.outcome).toBeUndefined());
    expect(lastFilter()?.riskClass).toBeUndefined();
    expect(screen.queryByRole('button', { name: /Reset/ })).toBeNull();
  });

  it('a search waits for the typing to stop, then goes into the request', async () => {
    const { lastFilter } = open();
    await screen.findByTestId('ai-activity-count');
    fireEvent.change(screen.getByLabelText('Search AI activity'), { target: { value: 'drop' } });
    await waitFor(() => expect(lastFilter()).toMatchObject({ searchQuery: 'drop' }), {
      timeout: 3000
    });
    fireEvent.click(screen.getByLabelText('Clear the AI activity search'));
    await waitFor(() => expect(lastFilter()?.searchQuery).toBeUndefined(), { timeout: 3000 });
  });

  it('Clear asks first, then empties the trail', async () => {
    const { clearActivity, confirm } = open();
    await screen.findByTestId('ai-activity-count');
    confirm.ask.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('logs-ai-clear'));
    await waitFor(() => expect(confirm.ask).toHaveBeenCalledOnce());
    expect(clearActivity).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('logs-ai-clear'));
    await waitFor(() => expect(clearActivity).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('ai-activity-count')).toHaveTextContent('0 entries')
    );
    expect(screen.getByTestId('logs-ai-clear')).toBeDisabled();
  });

  it('an empty trail with the MCP server off says there is nothing to show', async () => {
    open({ rows: [], enabled: false });
    expect(await screen.findByTestId('ai-activity-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-activity-modal')).toBeNull();
  });
});
