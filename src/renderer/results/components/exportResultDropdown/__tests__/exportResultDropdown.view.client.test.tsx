import type { ExportResultDropdownController } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { ExportResultDropdownView } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.view';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

function makeController(
  overrides: Partial<ExportResultDropdownController> = {}
): ExportResultDropdownController {
  return {
    isOpen: false,
    menuPos: { top: 20, right: 30, maxHeight: 400 },
    onOpen: vi.fn(),
    onClose: vi.fn(),
    isExporting: false,
    exportingFormat: null,
    exportingScope: null,
    scope: 'loaded',
    onScopeChange: vi.fn(),
    onExport: vi.fn(),
    isDisabled: false,
    documentCount: 2,
    hasMore: false,
    canExportAll: true,
    allTooltip: 'All matching documents can be exported',
    scopeHint: 'Writes the 2 documents in the result panel.',
    isSql: false,
    loadedLabel: 'Loaded',
    isRedis: false,
    formats: null,
    registerTriggerRef: vi.fn(),
    registerMenuRef: vi.fn(),
    ...overrides
  };
}

const formatRows = () =>
  Array.from(screen.getByTestId('export-format-list').querySelectorAll('button'));

/** The focus moves on the next frame, as `Menu`'s does. */
const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

describe('ExportResultDropdownView', () => {
  it('registers the trigger and delegates opening and closing', () => {
    const closed = makeController();
    const { rerender, unmount } = render(<ExportResultDropdownView controller={closed} />);

    const trigger = screen.getByTitle('Export results');
    expect(closed.registerTriggerRef).toHaveBeenCalledWith(trigger);
    fireEvent.click(trigger);
    expect(closed.onOpen).toHaveBeenCalledWith(expect.anything());

    const open = makeController({ isOpen: true });
    rerender(<ExportResultDropdownView controller={open} />);
    fireEvent.click(screen.getByTitle('Export results'));
    expect(open.onClose).toHaveBeenCalledOnce();

    unmount();
    expect(open.registerTriggerRef).toHaveBeenLastCalledWith(null);
  });

  it('renders disabled and exporting trigger states without opening', () => {
    const disabled = makeController({ isDisabled: true });
    const { rerender } = render(<ExportResultDropdownView controller={disabled} />);

    const noResults = screen.getByTitle('No results to export');
    expect(noResults).toBeDisabled();
    fireEvent.click(noResults);
    expect(disabled.onOpen).not.toHaveBeenCalled();

    const exporting = makeController({ isExporting: true });
    rerender(<ExportResultDropdownView controller={exporting} />);
    const progress = screen.getByRole('button', { name: 'Exporting...' });
    expect(progress).toBeDisabled();
    expect(progress.querySelector('svg')).toHaveClass('animate-spin');
    fireEvent.click(progress);
    expect(exporting.onOpen).not.toHaveBeenCalled();
  });

  it('draws the icon alone in a small panel, named by its label and tooltip', () => {
    const controller = makeController();
    render(<ExportResultDropdownView controller={controller} compact />);

    const trigger = screen.getByRole('button', { name: 'Export results' });
    expect(trigger).toHaveAttribute('title', 'Export results');
    expect(trigger).not.toHaveTextContent('Export');
    expect(trigger.querySelector('svg')).not.toBeNull();
    fireEvent.click(trigger);
    expect(controller.onOpen).toHaveBeenCalledOnce();
  });

  it('lists each format exactly once and exports through the one command', () => {
    const controller = makeController({ isOpen: true, documentCount: 1 });
    render(<ExportResultDropdownView controller={controller} />);

    // One row per format, not two sections of the same three formats.
    expect(formatRows()).toHaveLength(4);
    // TSV is a row of its own, the CSV writer with tabs.
    expect(formatRows().map((row) => row.dataset['exportFormat'])).toEqual([
      'json',
      'csv',
      'tsv',
      'excel'
    ]);
    expect(screen.getAllByText('JSON')).toHaveLength(1);
    // One line per row: the extension names the file type, and the longer name is the tooltip.
    expect(screen.getByText('.json')).toBeInTheDocument();
    const json = screen.getByText('JSON').closest('button')!;
    expect(json.textContent).toBe('JSON.json');
    // The loaded scope writes plain JSON, and the tooltip says so rather than "Extended JSON".
    expect(json.title).toMatch(/^Plain JSON/);
    // No title band: the result header already gives the count, and the scope line says it again.
    expect(screen.queryByText('Export Results')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Export results' })).toBeInTheDocument();

    fireEvent.click(screen.getByText('JSON').closest('button')!);
    expect(controller.onExport).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'json', extension: 'json' })
    );
    expect(controller.registerMenuRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
  });

  it("lists only a Redis reply's formats, each described in the reply's words", () => {
    const { unmount } = render(
      <ExportResultDropdownView
        controller={makeController({ isOpen: true, isSql: true, isRedis: true, formats: ['json'] })}
      />
    );
    expect(formatRows().map((row) => row.dataset['exportFormat'])).toEqual(['json']);
    // A reply has no next page: no Loaded and All toggle, only the line of what it writes.
    expect(screen.queryByRole('radiogroup', { name: 'Documents to export' })).toBeNull();
    expect(screen.getByTestId('export-scope-hint')).toBeInTheDocument();
    expect(screen.getByText('JSON').closest('button')!.title).toBe(
      'The reply with each kind, byte strings in base64 and numbers as exact text'
    );
    unmount();
    render(
      <ExportResultDropdownView
        controller={makeController({
          isOpen: true,
          isSql: true,
          isRedis: true,
          formats: ['csv', 'tsv', 'json', 'excel']
        })}
      />
    );
    expect(formatRows()).toHaveLength(4);
    expect(screen.getByText('CSV').closest('button')!.title).toBe(
      'Comma-separated entry and value columns, with each value as its exact text'
    );
  });

  it('a SQL result with a window bar names the Loaded scope This window', () => {
    render(
      <ExportResultDropdownView
        controller={makeController({ isOpen: true, isSql: true, loadedLabel: 'This window' })}
      />
    );
    expect(screen.getByRole('radio', { name: 'This window' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Loaded' })).toBeNull();
  });

  it('shows which scope is chosen and reports a change once', () => {
    const controller = makeController({ isOpen: true, documentCount: 1234 });
    const { rerender } = render(<ExportResultDropdownView controller={controller} />);

    // The shared `SegmentedGroup`, so the scope is a named radio group and not loose buttons.
    expect(screen.getByRole('radiogroup', { name: 'Documents to export' })).toBeInTheDocument();
    const loaded = screen.getByRole('radio', { name: 'Loaded' });
    const all = screen.getByRole('radio', { name: 'All matching' });
    expect(loaded).toBeChecked();
    expect(all).not.toBeChecked();
    expect(screen.getByTestId('export-scope-hint')).toHaveTextContent(
      'Writes the 2 documents in the result panel.'
    );

    fireEvent.click(all);
    expect(controller.onScopeChange).toHaveBeenCalledWith('all');

    const chosen = makeController({
      isOpen: true,
      scope: 'all',
      scopeHint: 'Re-runs your query and streams every match to disk'
    });
    rerender(<ExportResultDropdownView controller={chosen} />);
    expect(screen.getByRole('radio', { name: 'All matching' })).toBeChecked();
    // The streaming export is the one that writes Extended JSON.
    expect(screen.getByText('JSON').closest('button')).toHaveAttribute(
      'title',
      'Relaxed Extended JSON, one document per line'
    );
    expect(
      screen.getByText('Re-runs your query and streams every match to disk')
    ).toBeInTheDocument();
  });

  it('hands the menu over to the trigger while an export is running', () => {
    render(
      <ExportResultDropdownView
        controller={makeController({
          isOpen: true,
          isExporting: true,
          exportingFormat: 'csv',
          exportingScope: 'loaded'
        })}
      />
    );

    // The trigger carries the progress and the menu is not left open behind it: clicking a second
    // format mid-write must not be possible.
    expect(screen.getByRole('button', { name: 'Exporting...' })).toBeInTheDocument();
    expect(screen.queryByTestId('export-format-list')).toBeNull();
  });

  it('explains partial loading and gates what is unavailable accessibly', () => {
    const controller = makeController({
      isOpen: true,
      documentCount: 1234,
      hasMore: true,
      canExportAll: false,
      allTooltip: 'Run a saved iterable query to export every match',
      scopeHint: 'Writes the 1,234 documents loaded here.'
    });
    render(<ExportResultDropdownView controller={controller} />);

    expect(screen.getByTestId('export-scope-hint')).toHaveTextContent(
      'Writes the 1,234 documents loaded here.'
    );

    // The unavailable scope says why on its tooltip, and refuses the click.
    const all = screen.getByRole('radio', { name: 'All matching' });
    expect(all).toBeDisabled();
    expect(all.nextElementSibling).toHaveAttribute(
      'title',
      'Run a saved iterable query to export every match'
    );
    fireEvent.click(all);
    expect(controller.onScopeChange).not.toHaveBeenCalled();
  });

  it('can be reached from the keyboard, and walks the rows with the arrow keys', async () => {
    const controller = makeController({ isOpen: true });
    render(<ExportResultDropdownView controller={controller} />);
    const trigger = screen.getByTitle('Export results');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // The menu is portaled to the end of the body, so Tab from the trigger never reaches it. The
    // focus has to be moved in.
    await nextFrame();
    const [json, csv, , excel] = formatRows();
    expect(document.activeElement).toBe(json);

    fireEvent.keyDown(json!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(csv);
    fireEvent.keyDown(csv!, { key: 'End' });
    expect(document.activeElement).toBe(excel);
    fireEvent.keyDown(excel!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(json);
    fireEvent.keyDown(json!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(excel);
    fireEvent.keyDown(excel!, { key: 'Home' });
    expect(document.activeElement).toBe(json);
  });

  it('gives the focus back to the trigger when the menu closes', async () => {
    const { rerender } = render(
      <ExportResultDropdownView controller={makeController({ isOpen: true })} />
    );
    await nextFrame();
    expect(document.activeElement).toBe(formatRows()[0]);

    rerender(<ExportResultDropdownView controller={makeController({ isOpen: false })} />);
    expect(document.activeElement).toBe(screen.getByTitle('Export results'));
  });
});
