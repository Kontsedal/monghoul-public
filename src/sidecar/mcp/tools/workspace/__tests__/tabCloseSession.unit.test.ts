import { describe, expect, it } from 'bun:test';
import { registerTabTools } from '@sidecar/mcp/tools/workspace/tabTools';

/**
 * `tab_close` and the user's open Manual-commit transaction: an assistant never closes a tab that
 * holds one, because the close would roll it back.
 */

function toolsWith(open: boolean) {
  const handlers = new Map<string, (input: { tabId: string }) => Promise<unknown>>();
  let removed = '';
  registerTabTools(
    {
      tool: (name: string, ...args: unknown[]) => {
        handlers.set(name, args.at(-1) as (input: { tabId: string }) => Promise<unknown>);
      }
    } as never,
    {
      workspaceModel: {
        isTabOpen: async () => true,
        removeTab: async (id: string) => {
          removed = id;
        }
      },
      approvalBroker: { findByTabId: () => undefined },
      operationsModel: { getAll: () => [] },
      gridDrafts: { pendingCount: () => 0 },
      openSessions: { snapshot: () => ({ state: open ? 'open' : 'none' }) }
    } as never
  );
  return { close: handlers.get('tab_close')!, removed: () => removed };
}

describe('tab_close and an open transaction', () => {
  it('refuses a tab that holds the user’s open transaction', async () => {
    const { close, removed } = toolsWith(true);
    const answer = (await close({ tabId: 't1' })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('TRANSACTION_OPEN');
    expect(removed()).toBe('');
  });

  it('closes a tab with none', async () => {
    const { close, removed } = toolsWith(false);
    await close({ tabId: 't1' });
    expect(removed()).toBe('t1');
  });
});
