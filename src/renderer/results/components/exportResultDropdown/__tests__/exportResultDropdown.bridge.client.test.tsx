/**
 * A bridge test: the real `ExportResultDropdown` view rendered through the real
 * `useExportResultDropdownBridge`, `createAppRoot` and service-registration path. It is the only
 * place the bridge's memo-dep seams can break loudly (the AppMenuDrawer memo-staleness class).
 * The full memo-dep enumeration lives in the header of `exportResultDropdown.bridge.ts`. This
 * file owns:
 *
 * - `isOpen`: closing the menu (outside click) moves ONLY `isOpen`. Without it in the memo deps
 *   the menu never closes.
 * - `documentCount`: pushing the count from 0 to 1 enables the trigger (via the `isDisabled`
 *   computed).
 * - The settlement of `{ isExporting, exportingFormat, exportingScope }` and the `requestClose`
 *   command push: a loaded export shows the trigger spinner and `requestClose` closes the menu;
 *   releasing the held write clears the spinner (the triple settles as a group, alone) and the
 *   menu does NOT reappear. Dropping all three of the triple leaves the spinner stuck; dropping
 *   any one stays green, because the other two re-mint.
 * - `canExportAll`: with the menu open, a tabId-ONLY rerender flips it while `allTooltip` and
 *   every other `use()`'d value hold, so the "All matching" scope's enable is driven by it
 *   alone.
 * - `scope`: clicking "All matching" runs no write and pushes no prop, so among the `use()`'d
 *   values only `scope` (and the `scopeHint` that reads it) move.
 *
 * `vi.mock` on `@renderer/platform/client` (the root's vanilla `deps.trpc`) and `@tauri-apps/api/core`
 * (behind `deps.dialog.saveFileGrant`) is the standard bridge-test call: those two are the
 * bridge's external world. All payload holders are hoisted module constants so identity never
 * churns.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import type { SerializedMongoValue } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({
  savePath: '/tmp/out.json' as string | null,
  /** Held export write: `release()` settles the in-flight `.mutate`. */
  exportGate: { release: () => {}, calls: [] as unknown[] },
  /** The SQL result exports. */
  sqlCalls: [] as unknown[]
}));

// `dialogService.saveFileGrant` asks the host through `invoke('dialog_save')`, which answers the
// picked path with its grant (null = cancelled).
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    if (cmd !== 'dialog_save') return null;
    const path = stores.savePath;
    return path === null ? null : { path, grant: `grant:${path}` };
  }
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    export: {
      exportQueryResultToJSON: {
        mutate: (input: unknown) =>
          new Promise((resolve) => {
            stores.exportGate.calls.push(input);
            stores.exportGate.release = () => resolve({ success: true });
          })
      },
      exportQueryResultToCSV: { mutate: async () => ({ success: true }) },
      exportQueryResultToExcel: { mutate: async () => ({ success: true }) },
      exportSqlResult: {
        mutate: async (input: unknown) => {
          stores.sqlCalls.push(input);
          return { success: true };
        }
      }
    }
  }
}));

import { ExportResultDropdown } from '@renderer/results/components/exportResultDropdown/exportResultDropdown';
import {
  type ExportResultDropdownApi,
  exportResultDropdownController
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { ExportResultDropdownProps } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * The mount point takes its `api` as a prop. `resultViewerController` owns the child and threads
 * it through `ResultHeader`, so this harness stands in for that owner with a session of its own
 * (the `resultViewer.bridge.client.test.tsx` shape); the bridge, the controller and the root are real.
 */
function ExportResultDropdownHarness(props: ExportResultDropdownProps) {
  const api = useSession(exportResultDropdownController, undefined);
  return <ExportResultDropdown api={api} {...props} />;
}

const DATA = [{ _id: '1', name: 'test' }] as unknown as SerializedMongoValue;
const NON_MUTATING_CODE = "db.collection('users').find({})";

beforeEach(() => {
  stores.savePath = '/tmp/out.json';
  stores.exportGate.release = () => {};
  stores.exportGate.calls = [];
  stores.sqlCalls = [];
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderDropdown(props: {
  data: SerializedMongoValue;
  documentCount: number;
  disabled?: boolean;
  tabTitle?: string;
  tabId?: string;
  tabCode?: string;
  hasMore?: boolean;
  resultIsIterable?: boolean;
  resultOperationId?: string | null;
  sqlSource?: { hasCut: boolean; window?: true };
}) {
  const harness = testHarness();
  const view = render(<ExportResultDropdownHarness {...props} />, { wrapper: harness.wrapper });
  await act(async () => {}); // let useSession's layout effect build the controller + push
  return { view, harness };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ExportResultDropdown bridge — the isOpen solo-mover', () => {
  it('closes the menu on an outside click (solo)', async () => {
    // Opening co-moves isOpen with menuPos; closing moves ONLY isOpen. Without `isOpen` in the memo
    // deps, the memo freezes and the menu never closes.
    await renderDropdown({ data: DATA, documentCount: 1 });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    expect(screen.getByRole('dialog', { name: 'Export results' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });
    expect(screen.queryByRole('dialog', { name: 'Export results' })).toBeNull();
  });
});

describe('ExportResultDropdown bridge — the placement', () => {
  it('opens above the trigger when the window has no room below it', async () => {
    // happy-dom computes no layout, so the three numbers the placement reads are set by hand: the
    // window, the trigger's rect, and the rendered menu's height.
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(670);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    await renderDropdown({ data: DATA, documentCount: 1 });
    const trigger = screen.getByTitle('Export results');
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 1040, y: 560, width: 60, height: 22 })
    );

    await act(async () => {
      fireEvent.click(trigger);
    });
    const menu = screen.getByRole('dialog', { name: 'Export results' });
    // 670 - 560 + 6: the menu's bottom edge is 6px above the trigger's top edge.
    expect(menu.style.bottom).toBe('116px');
    expect(menu.style.top).toBe('');
    expect(menu.style.right).toBe('100px');
    expect(menu.style.maxHeight).toBe('546px');
  });

  it('places the menu again when the window is resized', async () => {
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(1000);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    await renderDropdown({ data: DATA, documentCount: 1 });
    const trigger = screen.getByTitle('Export results');
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 1040, y: 560, width: 60, height: 22 })
    );
    await act(async () => {
      fireEvent.click(trigger);
    });
    const menu = screen.getByRole('dialog', { name: 'Export results' });
    expect(menu.style.top).toBe('588px');

    // The window shrinks to 670px, and the room below the trigger is 68px.
    height.mockReturnValue(670);
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(menu.style.top).toBe('');
    expect(menu.style.bottom).toBe('116px');
  });
});

describe('ExportResultDropdown bridge — the keyboard', () => {
  const menu = () => screen.queryByRole('dialog', { name: 'Export results' });
  const open = () =>
    act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });

  it('closes on Escape without letting the key reach the window', async () => {
    await renderDropdown({ data: DATA, documentCount: 1 });
    await open();
    // The window-fullscreen result listens on the window for Escape, to leave fullscreen.
    const windowEscape = vi.fn();
    window.addEventListener('keydown', windowEscape);
    try {
      await act(async () => {
        fireEvent.keyDown(screen.getByText('JSON').closest('button')!, { key: 'Escape' });
      });
      expect(menu()).toBeNull();
      expect(windowEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', windowEscape);
    }
  });

  it('closes on Tab past the last row, and on Shift+Tab before the chosen scope', async () => {
    await renderDropdown({ data: DATA, documentCount: 1 });
    await open();
    // Tab from a row that is not the last one stays inside.
    const csv = screen.getByText('CSV').closest('button')!;
    csv.focus();
    fireEvent.keyDown(csv, { key: 'Tab' });
    expect(menu()).not.toBeNull();

    const excel = screen.getByText('Excel').closest('button')!;
    excel.focus();
    await act(async () => {
      fireEvent.keyDown(excel, { key: 'Tab' });
    });
    expect(menu()).toBeNull();

    await open();
    const loaded = screen.getByRole('radio', { name: 'Loaded' });
    loaded.focus();
    await act(async () => {
      fireEvent.keyDown(loaded, { key: 'Tab', shiftKey: true });
    });
    expect(menu()).toBeNull();
  });
});

describe('ExportResultDropdown bridge — the documentCount push', () => {
  it('enables the trigger once a non-zero count is pushed in', async () => {
    // With count 0 the trigger is disabled (`isDisabled`); pushing count 1 enables it. Without the
    // `setDocumentCount` layout push, the trigger stays disabled and its title never changes off
    // "No results to export". The rerender does NOT re-wrap: RTL re-applies the harness wrapper
    // (same root), so the controller is not remounted and only the prop updates and the push
    // re-fires.
    const { view } = await renderDropdown({ data: DATA, documentCount: 0 });
    expect(screen.getByTitle('No results to export')).toBeDisabled();

    await act(async () => {
      view.rerender(<ExportResultDropdownHarness data={DATA} documentCount={1} />);
    });
    expect(screen.getByTitle('Export results')).not.toBeDisabled();
  });
});

describe('ExportResultDropdown bridge — the canExportAll conditional solo-mover', () => {
  it('enables the "All matching" scope when a tabId-only push arrives with the menu open (solo)', async () => {
    // Enabling state: tabCode set and resultIsIterable true (default). With hasMore false and the
    // count held, allTooltip reads only resultIsIterable/hasMore/documentCount, never the tab
    // identity, so the tabId-only push moves `canExportAll` ALONE among the memo's use()'d values.
    // Without `canExportAll` in the memo deps, the memo never re-mints and the rows stay disabled
    // forever. The rerender does NOT re-wrap: same root, controller not remounted, isOpen (bridge
    // state) survives, and only the tabId prop lands and its layout push re-fires.
    const { view } = await renderDropdown({
      data: DATA,
      documentCount: 1,
      tabCode: NON_MUTATING_CODE
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    const allScope = () => screen.getByRole('radio', { name: 'All matching' });
    expect(allScope()).toBeDisabled();

    await act(async () => {
      view.rerender(
        <ExportResultDropdownHarness
          data={DATA}
          documentCount={1}
          tabCode={NON_MUTATING_CODE}
          tabId="tab-1"
        />
      );
    });
    expect(allScope()).not.toBeDisabled();
  });

  it('switches the format rows onto the chosen scope (solo)', async () => {
    // A scope click writes only the controller's `chosenScope`. Without `scope` in the memo deps,
    // the toggle keeps reporting `loaded` and a format row would still call the loaded command.
    await renderDropdown({
      data: DATA,
      documentCount: 1,
      tabCode: NON_MUTATING_CODE,
      tabId: 'tab-1'
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    const allScope = () => screen.getByRole('radio', { name: 'All matching' });
    expect(allScope()).not.toBeChecked();

    await act(async () => {
      fireEvent.click(allScope());
    });
    expect(allScope()).toBeChecked();

    // And the row now takes the streaming path: a progress modal, not a save dialog.
    await act(async () => {
      fireEvent.click(screen.getAllByText('JSON')[0]!.closest('button')!);
      await flush();
    });
    expect(stores.exportGate.calls.length).toBe(0);
  });
});

describe('ExportResultDropdown bridge — the isExporting settlement solo-mover', () => {
  it('spins while exporting, clears when the write settles, and does not re-open the menu', async () => {
    // Click a loaded export, saveFileGrant resolves, and isExporting flips true (menu closed by the
    // requestClose push). The held write keeps it pending. Releasing it settles the triple ALONE
    // (the trigger swaps Exporting… → Export), and the menu stays closed because requestClose
    // already set isOpen false. Dropping ALL THREE of { isExporting, exportingFormat,
    // exportingScope } leaves the spinner stuck (dropping any one stays green), and deleting the
    // `requestClose` push re-opens the menu.
    await renderDropdown({
      data: DATA,
      documentCount: 1,
      tabId: 'tab-1',
      resultOperationId: 'op-7'
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    // The JSON row. There is one list of formats, and the scope toggle picks the command.
    await act(async () => {
      const jsonRow = screen.getAllByText('JSON')[0]!.closest('button')!;
      fireEvent.click(jsonRow);
    });
    // Flush the awaited saveFileGrant (dynamic import + resolve) so isExporting flips true.
    await act(async () => {
      await flush();
    });
    expect(stores.exportGate.calls.length).toBe(1);
    // The bridge pushed the result's operation, and the export names it.
    expect(stores.exportGate.calls[0]).toMatchObject({
      source: { kind: 'tab', tabId: 'tab-1', operationId: 'op-7' }
    });
    expect(screen.getByText('Exporting...')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Export results' })).toBeNull(); // menu closed by requestClose

    await act(async () => {
      stores.exportGate.release();
      await flush();
    });
    expect(screen.queryByText('Exporting...')).toBeNull();
    expect(screen.getByTitle('Export results')).not.toBeDisabled();
    expect(screen.queryByRole('dialog', { name: 'Export results' })).toBeNull(); // did NOT re-open
  });
});

describe('ExportResultDropdown bridge — a SQL result', () => {
  it('a SQL window names its Loaded scope This window, and the hint says the same', async () => {
    await renderDropdown({
      data: [] as unknown as SerializedMongoValue,
      documentCount: 2,
      tabCode: 'SELECT 1',
      tabId: 'tab-1',
      resultOperationId: 'op-8',
      hasMore: true,
      sqlSource: { hasCut: false, window: true }
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    expect(screen.getByRole('radio', { name: 'This window' })).toBeInTheDocument();
    // The window is in the push: the hint would otherwise say "loaded here" and "Load more".
    expect(screen.getByTestId('export-scope-hint')).toHaveTextContent(
      'Writes the 2 rows of this window. In CSV and TSV'
    );
  });

  it("pushes the SQL source: the rows say what a SQL file holds, and a pick goes to the sidecar's export", async () => {
    // Without the `setSqlSource` push, the menu offers All matching and the pick writes the
    // window's rows through MongoDB's route.
    stores.savePath = '/tmp/out.csv';
    await renderDropdown({
      data: [] as unknown as SerializedMongoValue,
      documentCount: 2,
      tabCode: 'SELECT 1',
      tabId: 'tab-1',
      resultOperationId: 'op-7',
      sqlSource: { hasCut: false }
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Export results'));
    });
    // A SQL result's scope is All rows, off when the result cannot run again.
    expect(screen.getByRole('radio', { name: 'All rows' })).toBeDisabled();
    const csv = screen.getAllByText('CSV')[0]!.closest('button')!;
    expect(csv).toHaveAttribute(
      'title',
      'Comma-separated values, with each value as its exact text'
    );
    expect(screen.getByTestId('export-scope-hint')).toHaveTextContent(
      'NULL and empty text are both empty fields'
    );
    await act(async () => {
      fireEvent.click(csv);
      await flush();
      await flush();
    });
    expect(stores.sqlCalls).toEqual([
      {
        tabId: 'tab-1',
        operationId: 'op-7',
        format: 'csv',
        grant: 'grant:/tmp/out.csv',
        acceptCut: false
      }
    ]);
  });
});

describe('ExportResultDropdown bridge — the open request', () => {
  it('says the button is shown while mounted, and opens the menu at the button on a request', async () => {
    let held: ExportResultDropdownApi | null = null;
    function Holder(props: ExportResultDropdownProps) {
      const api = useSession(exportResultDropdownController, undefined);
      held = api;
      return <ExportResultDropdown api={api} {...props} />;
    }
    const harness = testHarness();
    const view = render(<Holder data={DATA} documentCount={2} />, { wrapper: harness.wrapper });
    await act(async () => {});
    const api = held!;
    expect(api.openRefusal.peek()).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Export results' })).toBeNull();

    await act(async () => {
      expect(api.openMenu('loaded')).toBeNull();
    });
    expect(screen.getByRole('dialog', { name: 'Export results' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Loaded' })).toBeChecked();

    // Unmounted, the button is gone, and the request says so.
    view.unmount();
    expect(api.openRefusal.peek()).toMatch(/no Export button/);
  });
});
