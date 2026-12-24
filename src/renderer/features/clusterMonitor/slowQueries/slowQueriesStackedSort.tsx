import type { ReadSignal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  ProfilerSortKey,
  SortState
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { MdArrowDownward, MdArrowUpward } from 'react-icons/md';

/*
 * The order of a stacked list.
 *
 * Stacked rows have no header, so below the floor the count in the nested toolbar says the sort:
 * "12 ops, by [Duration]", and the value is a small `Select` of the table's sort columns. The
 * arrow is the header's, for the direction, and a click on it reverses the order, as a second
 * header click does. A new column sorts largest first, as a header click does.
 */

/** The Profiler table's sort columns, in its header's order (`slowQueriesProfilerView.tsx`). */
export const PROFILER_SORT_OPTIONS: ReadonlyArray<{ key: ProfilerSortKey; label: string }> = [
  { key: 'namespace', label: 'Collection' },
  { key: 'duration', label: 'Duration' },
  { key: 'plan', label: 'Plan' },
  { key: 'scanned', label: 'Scanned' },
  { key: 'time', label: 'Time' }
];

export function StackedSort<K extends string>({
  options,
  sort,
  onSort
}: {
  options: ReadonlyArray<{ key: K; label: string }>;
  sort: SortState<K>;
  onSort: (key: K) => void;
}) {
  // One entry for each sort key: two columns may sort by one key.
  const choices = options.filter(
    (option, index) => options.findIndex((other) => other.key === option.key) === index
  );
  return (
    <span className="flex items-center gap-1 shrink-0" data-testid="stacked-sort">
      <span className="text-10 text-foreground-tertiary">by</span>
      <Select
        selectSize="xs"
        disableFocusRing
        className="w-24"
        aria-label="Sort by"
        options={choices.map((option) => ({ value: option.key, label: option.label }))}
        value={sort.key}
        onChange={(value) => {
          if (value !== sort.key) onSort(value as K);
        }}
      />
      <Button
        variant="ghost"
        size="2xs"
        aria-label={
          sort.dir === 'asc' ? 'Ascending. Reverse the order' : 'Descending. Reverse the order'
        }
        title={
          sort.dir === 'asc' ? 'Ascending: click for descending' : 'Descending: click for ascending'
        }
        onClick={() => onSort(sort.key)}
      >
        {sort.dir === 'asc' ? <MdArrowUpward size={10} /> : <MdArrowDownward size={10} />}
      </Button>
    </span>
  );
}

/** The Statements and Query Log lists keep their sort in their own signals: this reads it. */
export function LogStackedSort<K extends string>({
  api,
  options
}: {
  api: { sort: ReadSignal<SortState<K>>; toggleSort: (key: K) => void };
  options: ReadonlyArray<{ key: K; label: string }>;
}) {
  const sort = useValue(api.sort);
  return <StackedSort options={options} sort={sort} onSort={(key) => api.toggleSort(key)} />;
}
