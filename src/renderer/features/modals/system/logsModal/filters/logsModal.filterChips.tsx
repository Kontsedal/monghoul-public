/**
 * The Logs window's "+ Filter" button and the chips of the set filters. An unset filter takes no
 * space; "+ Filter" opens one submenu per filter, and a set one shows as a chip (click for options,
 * ✕ to reset). Status and Connection come first, as the most asked. Time stays a select beside the
 * search. Options show counts ("Error (3)", `logsModal.counts.ts`); a chip prints the name without
 * the count, which changes with the list.
 */
import { Menu, type MenuItem } from '@renderer/components/menu';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import type { ChoiceOption } from '@renderer/platform/viewTypes';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { memo, useState } from 'react';
import { MdAdd, MdClose } from 'react-icons/md';

/** One filter the menu offers: its name, its value, its options and its setter. */
export interface ChipFilter {
  id: string;
  name: string;
  value: string;
  options: ChoiceOption[];
  onChange: (value: string) => void;
  /**
   * The options carry counts, "Error (3)", which the chip leaves out. A connection or a
   * collection name is the user's own and is printed as it is.
   */
  counted: boolean;
  /**
   * A list that can be long, the collections: it is picked in the shared searchable `Select`, not
   * in a menu, which has no search.
   */
  searchable: boolean;
}

/** An option's words without the count the counts module adds: "Error (3)" is "Error". */
export function optionName(label: string): string {
  return label.replace(/\s\([\d,.  ]+\)$/, '');
}

/** The filters the window offers, in the menu's order. A hidden one is left out. */
export function chipFilters(ctrl: LogsModalController): ChipFilter[] {
  const { filters, options } = ctrl;
  const all: (ChipFilter & { shown: boolean })[] = [
    {
      id: 'status',
      name: 'Status',
      value: filters.statusFilter,
      options: options.statusOptions,
      onChange: filters.handleStatusChange,
      counted: true,
      searchable: false,
      shown: true
    },
    {
      id: 'connection',
      name: 'Connection',
      value: filters.connectionFilter,
      options: options.connectionOptions,
      onChange: filters.handleConnectionChange,
      counted: false,
      searchable: false,
      shown: true
    },
    {
      id: 'type',
      name: 'Type',
      value: filters.operationTypeFilter,
      options: options.operationTypeOptions,
      onChange: filters.handleOperationTypeChange,
      counted: true,
      searchable: false,
      shown: true
    },
    {
      id: 'source',
      name: 'Source',
      value: filters.sourceFilter,
      options: options.sourceOptions,
      onChange: filters.handleSourceChange,
      counted: true,
      searchable: false,
      shown: filters.showSourceFilter
    },
    {
      id: 'provider',
      name: 'Database type',
      value: filters.providerFilter,
      options: options.providerOptions,
      onChange: filters.handleProviderChange,
      counted: false,
      searchable: false,
      shown: filters.showProviderFilter
    },
    {
      id: 'collection',
      name: 'Collection',
      value: filters.collectionFilter,
      options: options.collectionOptions,
      onChange: filters.handleCollectionChange,
      counted: false,
      searchable: true,
      shown: filters.showCollectionFilter
    }
  ];
  return all.filter((filter) => filter.shown).map(({ shown: _shown, ...filter }) => filter);
}

/** The radio rows of one filter: every option but "all", which the chip's ✕ stands for. */
function optionItems(filter: ChipFilter): MenuItem[] {
  return filter.options
    .filter((option) => option.value !== 'all')
    .map((option) => ({
      id: `${filter.id}:${option.value}`,
      label: option.label,
      checked: filter.value === option.value,
      onClick: () => filter.onChange(option.value)
    }));
}

/**
 * "+ Filter": one submenu per filter, the current value checked. A searchable filter has no
 * submenu: its row asks the window to show the filter's own searchable select (`onPick`).
 */
export const LogsAddFilter = memo(function LogsAddFilter({
  filters,
  onPick
}: {
  filters: ChipFilter[];
  onPick: (id: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items: MenuItem[] = filters.map((filter) => {
    const rows = optionItems(filter);
    if (rows.length === 0) {
      return { id: filter.id, label: filter.name, disabled: true, disabledReason: 'No values yet' };
    }
    return filter.searchable
      ? { id: filter.id, label: `${filter.name}…`, onClick: () => onPick(filter.id) }
      : { id: filter.id, label: filter.name, children: rows };
  });
  return (
    <>
      <Button
        onClick={(e) => setAnchor(e.currentTarget)}
        variant="secondary"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        data-testid="logs-add-filter"
      >
        <MdAdd size={14} />
        Filter
      </Button>
      <Menu
        items={items}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
      />
    </>
  );
});

/** One set filter: its name and value, a click to change it, ✕ to clear it. */
export const LogsFilterChip = memo(function LogsFilterChip({ filter }: { filter: ChipFilter }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const picked = filter.options.find((option) => option.value === filter.value);
  const valueName = picked
    ? filter.counted
      ? optionName(picked.label)
      : picked.label
    : filter.value;
  const text = `${filter.name}: ${valueName}`;
  return (
    <span
      className="inline-flex items-center h-6 pl-0.5 pr-0.5 rounded-full border min-w-0 max-w-full"
      style={{ borderColor: 'var(--color-border-control)' }}
      data-testid={`logs-chip-${filter.id}`}
    >
      <Button
        onClick={(e) => setAnchor(e.currentTarget)}
        variant="ghost"
        size="2xs"
        className="rounded-full min-w-0 text-11 text-foreground"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title={`Change the ${filter.name} filter`}
      >
        <span className="truncate" title={text}>
          <span style={{ color: 'var(--color-foreground-secondary)' }}>{filter.name}:</span>{' '}
          {valueName}
        </span>
      </Button>
      <Button
        onClick={() => filter.onChange('all')}
        variant="ghost"
        size="2xs"
        className="rounded-full px-1"
        aria-label={`Clear the ${filter.name} filter`}
        title={`Clear the ${filter.name} filter`}
      >
        <MdClose size={12} />
      </Button>
      <Menu
        items={optionItems(filter)}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
      />
    </span>
  );
});

/**
 * A searchable filter's chip: its name and the shared searchable `Select`. It
 * shows while the filter holds a value, or once "+ Filter" asked for it, and then opens its list.
 */
export const LogsSelectChip = memo(function LogsSelectChip({
  filter,
  open,
  onDone
}: {
  filter: ChipFilter;
  /** "+ Filter" asked for it: the list opens at once. */
  open: boolean;
  /** ✕: the filter goes back to all and the chip goes. */
  onDone: () => void;
}) {
  return (
    <span
      className="inline-flex items-center h-6 pl-2.5 pr-0.5 gap-1 rounded-full border min-w-0 max-w-full"
      style={{ borderColor: 'var(--color-border-control)' }}
      data-testid={`logs-chip-${filter.id}`}
    >
      <span className="shrink-0" style={{ color: 'var(--color-foreground-secondary)' }}>
        {filter.name}:
      </span>
      <Select
        options={filter.options.filter((option) => option.value !== 'all')}
        value={filter.value === 'all' ? '' : filter.value}
        onChange={filter.onChange}
        placeholder="Pick one"
        variant="ghost"
        selectSize="xs"
        searchable
        defaultOpen={open}
        className="min-w-[110px] max-w-[220px]"
        aria-label={`${filter.name} filter`}
      />
      <Button
        onClick={() => {
          filter.onChange('all');
          onDone();
        }}
        variant="ghost"
        size="2xs"
        className="rounded-full px-1"
        aria-label={`Clear the ${filter.name} filter`}
        title={`Clear the ${filter.name} filter`}
      >
        <MdClose size={12} />
      </Button>
    </span>
  );
});
