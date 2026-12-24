/**
 * Widget tests for the SlowQueries toolbar. All four widgets are presentational, so what each
 * one does is covered in `slowQueries.controller.client.test.ts`: `listDatabaseNames`,
 * `getProfilerStatus`, `setProfilingLevel`, the export flow and the auto-selection of the first
 * database.
 *
 * The two pickers are the shared `Select` and the export menu is the shared `Menu`. The cases
 * below pin what the primitives bring, at these call sites: popup ARIA, arrow keys, Escape and the
 * named stacking scale. The Escape cases go through `runEscapeClaims`, which is the stack
 * `app.closeDialog` hands the key to before it does anything else, so a claim taken there is
 * Escape closing the popup and nothing behind it.
 */

import type { ProfilerEntry } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  DbSelector,
  DurationDropdown,
  ExportButton,
  ProfilerControls
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesControls';
import { __resetEscapeClaimsForTest, runEscapeClaims } from '@renderer/keybindings/escapeClaims';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const escapeKey = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });

/**
 * Offer Escape to the claim stack, as the dispatcher's `app.closeDialog` does. `true` is a popup
 * taking the key and closing; `false` is no claim at all.
 */
const pressEscapeThroughClaims = () => {
  let taken: ReturnType<typeof runEscapeClaims> = false;
  act(() => {
    taken = runEscapeClaims(escapeKey());
  });
  return taken;
};

afterEach(() => {
  __resetEscapeClaimsForTest();
});

describe('DurationDropdown', () => {
  const options = [
    { label: 'All', value: 0 },
    { label: '> 1s', value: 1000 }
  ];

  it('is a combobox that opens a listbox and selects a duration option', () => {
    const onChange = vi.fn();
    render(<DurationDropdown value={0} onChange={onChange} options={options} />);

    const trigger = screen.getByRole('combobox', { name: 'Duration filter' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveTextContent('All');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'All' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('option', { name: '> 1s' }));
    // A number again: `Select` works in strings, and the filter is milliseconds.
    expect(onChange).toHaveBeenCalledWith(1000);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('has a keyboard path: Enter opens, the arrows choose, Escape closes', () => {
    const onChange = vi.fn();
    render(<DurationDropdown value={0} onChange={onChange} options={options} />);
    const trigger = screen.getByRole('combobox', { name: 'Duration filter' });

    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenCalledWith(1000);

    // The trigger's own handler, for a render with no keybinding dispatcher.
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('claims Escape while open, so the key closes the list and nothing behind it', () => {
    render(<DurationDropdown value={0} onChange={vi.fn()} options={options} />);
    expect(pressEscapeThroughClaims()).toBe(false);

    fireEvent.click(screen.getByRole('combobox', { name: 'Duration filter' }));
    expect(pressEscapeThroughClaims()).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();

    // Released with the list: the next Escape is not this widget's.
    expect(pressEscapeThroughClaims()).toBe(false);
  });

  it('places its list on the named stacking scale, not at a bare z-50', () => {
    render(<DurationDropdown value={0} onChange={vi.fn()} options={options} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Duration filter' }));

    const list = document.querySelector<HTMLElement>('[data-select-dropdown]');
    // `--z-dropdown`. happy-dom computes no styles, so this is `Select`'s fallback copy, which
    // `zIndexScale.client.test.ts` holds equal to the CSS.
    expect(list?.style.zIndex).toBe('2100');
    expect(list?.className).not.toContain('z-50');
  });

  it('marks a set filter with the primary border, as the search box does', () => {
    const { rerender } = render(
      <DurationDropdown value={0} onChange={vi.fn()} options={options} />
    );
    expect(screen.getByRole('combobox', { name: 'Duration filter' })).not.toHaveClass(
      'border-primary'
    );

    rerender(<DurationDropdown value={1000} onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('combobox', { name: 'Duration filter' });
    expect(trigger).toHaveClass('border-primary');
    expect(trigger).toHaveTextContent('> 1s');
  });
});

describe('DbSelector', () => {
  const databases = ['db1', 'db2'];

  it('lists databases as options and selects one', () => {
    const onChange = vi.fn();
    render(
      <DbSelector
        value="db1"
        onChange={onChange}
        databases={databases}
        isLoading={false}
        error={undefined}
      />
    );
    const trigger = screen.getByRole('combobox', { name: 'Profiler database' });
    expect(trigger).toHaveTextContent('db1');

    fireEvent.click(trigger);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['db1', 'db2']);
    fireEvent.click(screen.getByRole('option', { name: 'db2' }));
    expect(onChange).toHaveBeenCalledWith('db2');
  });

  it('says on the trigger why the list is empty: loading and the two error states', () => {
    const { rerender } = render(
      <DbSelector value="" onChange={vi.fn()} databases={[]} isLoading error={undefined} />
    );
    const trigger = () => screen.getByRole('combobox', { name: 'Profiler database' });
    expect(trigger()).toHaveTextContent('Loading…');

    rerender(
      <DbSelector
        value=""
        onChange={vi.fn()}
        databases={[]}
        isLoading={false}
        error={{ data: { code: 'FORBIDDEN' } }}
      />
    );
    expect(trigger()).toHaveTextContent('No permission');

    rerender(
      <DbSelector
        value=""
        onChange={vi.fn()}
        databases={[]}
        isLoading={false}
        error={new Error('boom')}
      />
    );
    expect(trigger()).toHaveTextContent('Failed to load');

    rerender(
      <DbSelector value="" onChange={vi.fn()} databases={[]} isLoading={false} error={undefined} />
    );
    expect(trigger()).toHaveTextContent('Select DB');
  });

  it('keeps the chosen database on the trigger when a refetch empties the list', () => {
    render(
      <DbSelector
        value="shop"
        onChange={vi.fn()}
        databases={[]}
        isLoading={false}
        error={new Error('boom')}
      />
    );
    expect(screen.getByRole('combobox', { name: 'Profiler database' })).toHaveTextContent('shop');
  });

  it('claims Escape while open', () => {
    render(
      <DbSelector
        value="db1"
        onChange={vi.fn()}
        databases={databases}
        isLoading={false}
        error={undefined}
      />
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Profiler database' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    expect(pressEscapeThroughClaims()).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('ProfilerControls', () => {
  const base = {
    dbName: 'mydb',
    level: 1,
    slowms: 100,
    statusError: undefined,
    setLevel: vi.fn(),
    isPending: false
  };

  it('renders the levels/threshold and sets a new profiling level', () => {
    const setLevel = vi.fn();
    render(<ProfilerControls {...base} setLevel={setLevel} />);
    expect(screen.getByText('100ms')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(setLevel).toHaveBeenCalledWith(2);
  });

  it('renders nothing without a database', () => {
    const { container } = render(<ProfilerControls {...base} dbName="" />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the privilege hint on a forbidden status and nothing on any other error', () => {
    const { container, rerender } = render(
      <ProfilerControls {...base} statusError={{ message: 'not authorized' }} />
    );
    expect(screen.getByText('No dbAdmin access')).toBeInTheDocument();

    rerender(<ProfilerControls {...base} statusError={new Error('timeout')} />);
    expect(container.firstChild).toBeNull();
  });

  it('disables every level button while a write is in flight', () => {
    render(<ProfilerControls {...base} isPending />);
    expect(screen.getByRole('radio', { name: 'Off' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'All' })).toBeDisabled();
  });
});

describe('ExportButton', () => {
  const entries = [{ ns: 'db.x' } as ProfilerEntry];

  it('is disabled when there are no entries', () => {
    render(<ExportButton entries={[]} onExport={vi.fn()} exporting={false} />);
    expect(screen.getByRole('button', { name: 'Export profiler data' })).toBeDisabled();
  });

  it('is disabled while an export is running', () => {
    render(<ExportButton entries={entries} onExport={vi.fn()} exporting />);
    expect(screen.getByRole('button', { name: 'Export profiler data' })).toBeDisabled();
  });

  it('opens a menu and asks the controller for the chosen format', () => {
    const onExport = vi.fn();
    render(<ExportButton entries={entries} onExport={onExport} exporting={false} />);

    const trigger = screen.getByRole('button', { name: 'Export profiler data' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Export as JSON',
      'Export as CSV'
    ]);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Export as JSON' }));
    expect(onExport).toHaveBeenCalledWith('json');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes when its trigger is pressed again', () => {
    render(<ExportButton entries={entries} onExport={vi.fn()} exporting={false} />);
    const trigger = screen.getByRole('button', { name: 'Export profiler data' });

    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('claims Escape while open, and sits on the named stacking scale', () => {
    render(<ExportButton entries={entries} onExport={vi.fn()} exporting={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export profiler data' }));

    const menu = screen.getByRole('menu');
    expect(menu.style.zIndex).toBe('var(--z-menu)');
    expect(menu.className).not.toContain('z-50');

    expect(pressEscapeThroughClaims()).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export profiler data' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });
});
