/**
 * The "All tabs" menu (`components/tabs/tabSwitcher.tsx`): what a row says, the search, and the
 * keys. `tabsInteraction.client.test.tsx` covers how the strip opens it and the pointer half.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

import { type TabItem, Tabs } from '@renderer/components/tabs/index';
import {
  edgeHighlight,
  filterRows,
  stepHighlight,
  TAB_SEARCH_THRESHOLD
} from '@renderer/components/tabs/tabSwitcher.helpers';

const tab = (id: string, over: Partial<TabItem> = {}): TabItem => ({
  id,
  label: id,
  text: id,
  onClose: vi.fn(),
  ...over
});

/** Enough tabs for the search field. */
const MANY: TabItem[] = [
  tab('orders · find', { detail: 'Production', tabType: 'query' }),
  tab('orders · refunds', { detail: 'Staging', tabType: 'query' }),
  tab('customers · gold', { detail: 'Production', tabType: 'query' }),
  tab('events · purchases', { detail: 'Production', tabType: 'query', fromAi: true }),
  tab('Incident runbook', { tabType: 'markdown' }),
  tab('Cluster · Production', { detail: 'Production', tabType: 'cluster-monitor' }),
  tab('notes', { tabType: 'markdown', unsavedReason: 'disk full' })
];

async function open(tabs: TabItem[], value: string | false = tabs[0]?.id ?? false) {
  const onChange = vi.fn();
  render(<Tabs value={value} tabs={tabs} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'All tabs' }));
  // The focus moves in on the next frame.
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
  const dialog = screen.getByRole('dialog', { name: 'All tabs' });
  return { onChange, dialog, list: within(dialog).getByRole('listbox') };
}

const optionNames = (list: HTMLElement) =>
  within(list)
    .getAllByRole('option')
    .map((option) => option.getAttribute('data-row-id'));

const highlighted = (list: HTMLElement) =>
  within(list)
    .getAllByRole('option')
    .find((option) => option.getAttribute('aria-selected') === 'true')
    ?.getAttribute('data-row-id');

describe('filterRows', () => {
  const rows = [
    { id: '1', title: 'orders · find', detail: 'Production' },
    { id: '2', title: 'orders · refunds', detail: 'Staging' },
    { id: '3', title: 'Incident runbook' }
  ];

  it('keeps every row for an empty query', () => {
    expect(filterRows(rows, '  ')).toHaveLength(3);
  });

  it('needs every word in the title or the connection, in any case', () => {
    expect(filterRows(rows, 'ORDERS staging').map((r) => r.id)).toEqual(['2']);
    expect(filterRows(rows, 'prod').map((r) => r.id)).toEqual(['1']);
    expect(filterRows(rows, 'runbook staging')).toEqual([]);
  });
});

describe('stepHighlight', () => {
  const rows = [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }];

  it('passes over a disabled row and wraps at both ends', () => {
    expect(stepHighlight(rows, 0, 1)).toBe(2);
    expect(stepHighlight(rows, 2, 1)).toBe(0);
    expect(stepHighlight(rows, 0, -1)).toBe(2);
  });

  it('finds the first and the last row the keys can land on', () => {
    expect(edgeHighlight(rows, 'first')).toBe(0);
    expect(edgeHighlight(rows, 'last')).toBe(2);
    expect(edgeHighlight([{ disabled: true }], 'first')).toBe(-1);
  });
});

describe('TabSwitcher — rows', () => {
  it('lists every tab in strip order, with no cap that hides one', async () => {
    const { list } = await open(MANY);
    expect(optionNames(list)).toEqual(MANY.map((t) => t.id));
  });

  it('names the connection, once', async () => {
    const { list } = await open(MANY);
    const refunds = within(list).getByRole('option', { name: /orders · refunds/ });
    expect(within(refunds).getByText('Staging')).toBeInTheDocument();
    // The cluster tab's title already names its connection.
    const cluster = within(list).getByRole('option', { name: /Cluster · Production/ });
    expect(within(cluster).queryByText('Production')).toBeNull();
  });

  it('marks the tab on screen, an AI tab and a tab that did not save', async () => {
    const { list } = await open(MANY, 'customers · gold');
    expect(within(list).getByRole('option', { name: /customers · gold/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(within(list).getByRole('img', { name: 'Opened by an AI client over MCP' })).toBeTruthy();
    expect(within(list).getByRole('img', { name: 'Not saved: disk full' })).toBeTruthy();
  });

  it('starts on the tab on screen', async () => {
    const { list } = await open(MANY, 'events · purchases');
    expect(highlighted(list)).toBe('events · purchases');
  });
});

describe('TabSwitcher — search', () => {
  it(`has a search field from ${TAB_SEARCH_THRESHOLD} tabs, and takes the focus there`, async () => {
    const { dialog } = await open(MANY);
    expect(within(dialog).getByRole('combobox', { name: 'Find a tab' })).toHaveFocus();
  });

  it('has no search field for a few tabs, and the list takes the focus', async () => {
    const { dialog, list } = await open(MANY.slice(0, 3));
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(list).toHaveFocus();
  });

  it('narrows the list as you type, and says when nothing matches', async () => {
    const { dialog, list } = await open(MANY);
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    fireEvent.change(field, { target: { value: 'orders' } });
    expect(optionNames(list)).toEqual(['orders · find', 'orders · refunds']);

    fireEvent.change(field, { target: { value: 'nothing like it' } });
    expect(within(list).getByText('No tab matches.')).toBeInTheDocument();
  });

  it('moves the highlight to the first match as you type', async () => {
    const { dialog, list } = await open(MANY, 'orders · find');
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    // The highlight was on row 2, which is also a Production tab; the search starts at the top.
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.change(field, { target: { value: 'production' } });

    expect(highlighted(list)).toBe('orders · find');
  });

  it('opens the first match on Enter', async () => {
    const { dialog, onChange } = await open(MANY, 'notes');
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    fireEvent.change(field, { target: { value: 'staging' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith(expect.anything(), 'orders · refunds');
    expect(screen.queryByRole('dialog', { name: 'All tabs' })).toBeNull();
  });
});

describe('TabSwitcher — keys', () => {
  it('moves with the arrows, Home and End, and the field keeps the focus', async () => {
    const { dialog, list } = await open(MANY);
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(highlighted(list)).toBe('orders · refunds');
    expect(field).toHaveAttribute('aria-activedescendant', expect.stringContaining('refunds'));
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(highlighted(list)).toBe('notes');

    // Home and End move the caret in a text field, so they work from the list.
    fireEvent.keyDown(list, { key: 'Home' });
    expect(highlighted(list)).toBe('orders · find');
    expect(field).toHaveFocus();
  });

  it('closes the highlighted tab on Delete with an empty search, and stays open', async () => {
    const { dialog } = await open(MANY);
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Delete' });

    expect(MANY[1]?.onClose).toHaveBeenCalledWith('orders · refunds');
    expect(screen.getByRole('dialog', { name: 'All tabs' })).toBeInTheDocument();
  });

  it('leaves Delete to the text while the search has some', async () => {
    const onClose = vi.fn();
    const tabs = MANY.map((t, i) => (i === 0 ? { ...t, onClose } : t));
    const { dialog } = await open(tabs);
    const field = within(dialog).getByRole('combobox', { name: 'Find a tab' });

    fireEvent.change(field, { target: { value: 'ord' } });
    fireEvent.keyDown(field, { key: 'Delete' });

    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Tab, and gives the focus back to the "…" button', async () => {
    const { dialog } = await open(MANY);
    fireEvent.keyDown(within(dialog).getByRole('combobox'), { key: 'Tab' });

    expect(screen.queryByRole('dialog', { name: 'All tabs' })).toBeNull();
    expect(screen.getByRole('button', { name: 'All tabs' })).toHaveFocus();
  });

  it('closes on a press outside', async () => {
    await open(MANY);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'All tabs' })).toBeNull();
  });
});
