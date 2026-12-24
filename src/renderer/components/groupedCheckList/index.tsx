import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { memo, useMemo, useState } from 'react';
import { MdExpandMore, MdSearch } from 'react-icons/md';

interface GroupedCheckListItem {
  value: string;
  label: string;
  description?: string;
}

export interface GroupedCheckListGroup {
  id: string;
  label: string;
  items: GroupedCheckListItem[];
}

interface GroupedCheckListProps {
  groups: GroupedCheckListGroup[];
  /** Controlled selection (set of item values). */
  selected: Set<string>;
  onToggle: (value: string) => void;
  /** Toggle every item in a group on/off (select-all). */
  onToggleGroup: (groupId: string, next: boolean) => void;
  searchable?: boolean;
  /** Collapse all groups by default (search still reveals matches). */
  defaultCollapsed?: boolean;
  maxHeight?: number;
  className?: string;
}

/**
 * A controlled, grouped, searchable multi-select checklist. Group headers are
 * tri-state (checked / indeterminate / empty) and act as select-all-per-group.
 * Holds only inherent UI-local state (search text, per-group collapse), so it is
 * a shared `components/` component (`.wiki/guides/client-architecture.md`).
 */
export const GroupedCheckList = memo(function GroupedCheckList({
  groups,
  selected,
  onToggle,
  onToggleGroup,
  searchable = true,
  defaultCollapsed = false,
  maxHeight = 320,
  className = ''
}: GroupedCheckListProps) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => new Set(defaultCollapsed ? groups.map((g) => g.id) : [])
  );
  const searching = query.trim().length > 0;

  const visibleGroups = useMemo(() => {
    if (!searching) return groups.map((g) => ({ group: g, items: g.items }));
    const q = query.trim().toLowerCase();
    return groups
      .map((g) => ({
        group: g,
        items: g.items.filter(
          (it) =>
            it.label.toLowerCase().includes(q) ||
            it.value.toLowerCase().includes(q) ||
            (it.description?.toLowerCase().includes(q) ?? false)
        )
      }))
      .filter((g) => g.items.length > 0);
  }, [groups, query, searching]);

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={className}>
      {searchable && (
        <div className="relative mb-2">
          <MdSearch
            size={14}
            className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          />
          <Input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter actions…"
            inputSize="sm"
            className="pl-7"
          />
        </div>
      )}

      <div
        className="overflow-y-auto rounded-md border"
        style={{ maxHeight, borderColor: 'var(--color-border)' }}
      >
        {visibleGroups.length === 0 && (
          <div
            className="px-3 py-4 text-xs text-center italic"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            No actions match “{query}”.
          </div>
        )}

        {visibleGroups.map(({ group, items }) => {
          const selectedInGroup = group.items.filter((it) => selected.has(it.value)).length;
          const allSelected = selectedInGroup === group.items.length && group.items.length > 0;
          const someSelected = selectedInGroup > 0 && !allSelected;
          const isCollapsed = !searching && collapsed.has(group.id);

          return (
            <div
              key={group.id}
              className="border-b last:border-b-0"
              style={{ borderColor: 'var(--color-border)' }}
            >
              <div
                className="flex items-center gap-2 px-2 py-1.5 sticky top-0 z-[1]"
                style={{ backgroundColor: 'var(--color-background-secondary)' }}
              >
                <Checkbox
                  size="sm"
                  checked={allSelected}
                  indeterminate={someSelected}
                  onChange={(next) => onToggleGroup(group.id, next)}
                />
                <button
                  type="button"
                  onClick={() => toggleCollapse(group.id)}
                  className="flex items-center gap-1 flex-1 text-left"
                  disabled={searching}
                >
                  <span
                    className="text-xs font-semibold"
                    style={{ color: 'var(--color-foreground)' }}
                  >
                    {group.label}
                  </span>
                  <span
                    className="text-10 font-mono"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    {selectedInGroup}/{group.items.length}
                  </span>
                  {!searching && (
                    <MdExpandMore
                      size={16}
                      className="ml-auto transition-transform"
                      style={{
                        color: 'var(--color-foreground-tertiary)',
                        transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)'
                      }}
                    />
                  )}
                </button>
              </div>

              {!isCollapsed && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 px-3 py-2">
                  {items.map((it) => (
                    <Checkbox
                      key={it.value}
                      size="sm"
                      checked={selected.has(it.value)}
                      onChange={() => onToggle(it.value)}
                      label={it.label}
                      description={it.description}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
