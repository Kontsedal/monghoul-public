import { createTestController } from '@kontsedal/olas-core/testing';
import { useCreateTableBridge } from '@renderer/features/modals/sql/createTableModal/createTableModal.bridge';
import { createTableModalController } from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** Create Table's bridge hands the column editor the type list that follows the Strict box. */

describe('the Create Table bridge', () => {
  it('narrows the type suggestions of a SQLite table when Strict is ticked', () => {
    const deps = {
      trpc: {
        providerActions: { prepareDesign: { mutate: vi.fn() }, executeDesign: { mutate: vi.fn() } },
        operations: { cancelTask: { mutate: vi.fn() } },
        providerProfiles: { get: { query: async () => ({ config: { accessMode: 'read-write' } }) } }
      },
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
      modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
      confirm: { ask: vi.fn(async () => true) },
      events: { revealSqlObject: { emit: vi.fn() } },
      clipboard: { writeText: vi.fn(async () => undefined) },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => 0
    };
    const ctrl = createTestController(createTableModalController, {
      deps: deps as never,
      props: {
        connectionId: 'sq1',
        connectionName: 'Local',
        target: { providerId: 'sqlite' as const },
        modalId: 'm1'
      }
    });
    const view = renderHook(() => useCreateTableBridge(ctrl.api));
    const types = () => view.result.current.columns.engine.typeOptions.map((o) => o.type);
    expect(types()).toContain('NUMERIC');
    act(() => view.result.current.setStrict(true));
    expect(types()).toEqual(['INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY']);
    act(() => view.result.current.setStrict(false));
    expect(types()).toContain('NUMERIC');
    view.unmount();
  });
});
