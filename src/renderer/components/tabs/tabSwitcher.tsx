/**
 * The "All tabs" menu behind the strip's "…" button: the way to a tab scrolled out of view, so each
 * row must identify its tab alone. A row carries the strip's marks (the type glyph in the
 * connection colour, the title, the AI and "Not saved" marks) and adds the connection's name,
 * because two connections can share a colour. The tab on screen has `bg-selection`.
 *
 * From `TAB_SEARCH_THRESHOLD` tabs a search field takes focus and the arrows move the highlight
 * from it; below that the list takes focus. Strip order, not grouped: the order says where the tab
 * sits.
 */
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdClose, MdErrorOutline, MdSmartToy } from 'react-icons/md';
import { anchorPosition, type CalculatedPosition } from '../menu/menuPosition';
import type { TabItem } from './sortableTab';
import { tabIconFor } from './tabIcons';
import {
  edgeHighlight,
  filterRows,
  type SwitcherRow,
  stepHighlight,
  TAB_SEARCH_THRESHOLD
} from './tabSwitcher.helpers';

interface TabSwitcherProps {
  tabs: TabItem[];
  /** The tab on screen in this panel. */
  value: string | false;
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onSelect: (event: React.SyntheticEvent | KeyboardEvent, tabId: string) => void;
}

type Row = SwitcherRow & { tab: TabItem };

const titleOf = (tab: TabItem): string =>
  tab.text || (typeof tab.label === 'string' ? tab.label : tab.id);

export function TabSwitcher({ tabs, value, anchorEl, open, onClose, onSelect }: TabSwitcherProps) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(-1);
  /**
   * The keys moved the highlight. Only then does it wear the focus ring: on open it sits on the
   * tab on screen, which already has its ground, and a primary ring there marks nothing the user
   * did (`guides/ui-guide.md` §2).
   */
  const [keyed, setKeyed] = useState(false);
  const [position, setPosition] = useState<CalculatedPosition>({});
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const searchable = tabs.length >= TAB_SEARCH_THRESHOLD;
  const rows = useMemo<Row[]>(
    () =>
      filterRows(
        tabs.map((tab) => ({
          id: tab.id,
          title: titleOf(tab),
          detail: tab.detail,
          disabled: tab.disabled,
          tab
        })),
        query
      ),
    [tabs, query]
  );

  // Open: a fresh search, the highlight on the tab on screen, the focus inside. Close: the focus
  // goes back to the "…" button, unless the user already moved it somewhere else.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on OPEN only. `tabs` and `value` are READ as the starting point; tracking them would move the highlight back to the active tab every time a tab closes from the list.
  useLayoutEffect(() => {
    if (!open) return;
    setQuery('');
    setKeyed(false);
    const active = tabs.findIndex((tab) => tab.id === value && !tab.disabled);
    setHighlight(active >= 0 ? active : edgeHighlight(tabs.map(toRow), 'first'));
    const frame = requestAnimationFrame(() => {
      (searchable ? inputRef.current : listRef.current)?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const focused = document.activeElement;
      if (!focused || focused === document.body || surfaceRef.current?.contains(focused)) {
        anchorEl?.focus();
      }
    };
  }, [open]);

  // A search or a close changes the rows: keep the highlight on a real row.
  useEffect(() => {
    if (!open) return;
    setHighlight((current) => {
      if (current >= 0 && current < rows.length && !rows[current]?.disabled) return current;
      return edgeHighlight(rows, 'first');
    });
  }, [rows, open]);

  // The highlighted row stays in view as the arrows move it.
  useEffect(() => {
    if (!open || highlight < 0) return;
    const row = rows[highlight];
    if (!row) return;
    listRef.current
      ?.querySelector(`[data-row-id="${CSS.escape(row.id)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight, rows, open]);

  // Placed under the "…" button, right edges together, flipped above it when there is no room.
  useLayoutEffect(() => {
    if (!open || !anchorEl || !surfaceRef.current) return;
    const place = () => {
      if (!surfaceRef.current) return;
      setPosition(
        anchorPosition(
          anchorEl.getBoundingClientRect(),
          surfaceRef.current.getBoundingClientRect(),
          { vertical: 'bottom', horizontal: 'right' },
          { vertical: 'top', horizontal: 'right' }
        )
      );
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchorEl]);

  // A press outside closes it. The "…" button is outside too, and its own click toggles.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (surfaceRef.current?.contains(target) || anchorEl?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, anchorEl, onClose]);

  useEscapeClaim(open, () => {
    onClose();
    return true;
  });

  if (!open) return null;

  const choose = (event: React.SyntheticEvent | KeyboardEvent, row: Row | undefined) => {
    if (!row || row.disabled) return;
    onSelect(event, row.id);
    onClose();
  };

  const closeRow = (row: Row | undefined) => {
    if (!row?.tab.onClose) return;
    row.tab.onClose(row.id);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) setKeyed(true);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setHighlight((current) => stepHighlight(rows, current, 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setHighlight((current) => stepHighlight(rows, current, -1));
        break;
      case 'Home':
      case 'End':
        // In the search field Home and End move the caret, as in any text field.
        if (event.target === inputRef.current) return;
        event.preventDefault();
        setHighlight(edgeHighlight(rows, event.key === 'Home' ? 'first' : 'last'));
        break;
      case 'Enter':
        event.preventDefault();
        choose(event, rows[highlight]);
        break;
      case 'Delete':
        // With text in the search field, Delete edits the text.
        if (event.target === inputRef.current && query !== '') return;
        event.preventDefault();
        closeRow(rows[highlight]);
        break;
      case 'Tab':
        // A menu is not a stop in the page's tab order: Tab leaves it, the way Escape does.
        onClose();
        break;
      default:
        break;
    }
  };

  const rowDomId = (id: string) => `${listId}-${id}`;
  const highlighted = rows[highlight];

  return createPortal(
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: a container owning a composite widget's keyboard. The dialog takes the keys of the search field and the listbox inside it, which drive the options through aria-activedescendant; the field and the listbox are the focusable parts.
    <div
      ref={surfaceRef}
      role="dialog"
      aria-label="All tabs"
      data-testid="tab-switcher"
      onKeyDown={onKeyDown}
      style={{
        position: 'fixed',
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        right: position.right,
        zIndex: 'var(--z-menu)'
      }}
      className="flex flex-col w-[min(420px,calc(100vw-16px))] max-h-[min(60vh,520px)] border rounded-lg overflow-hidden bg-background-tertiary border-border text-foreground"
    >
      {searchable && (
        <div className="shrink-0 border-b border-border p-1">
          <SearchInput
            ref={inputRef}
            variant="plain"
            searchSize="sm"
            aria-label="Find a tab"
            placeholder={`Find among ${tabs.length} tabs`}
            value={query}
            onChange={(event) => {
              // A new search starts on its first match, not on whichever row now has the old
              // highlight's position.
              const next = event.target.value;
              setQuery(next);
              setHighlight(edgeHighlight(filterRows(tabs.map(toRow), next), 'first'));
              setKeyed(false);
            }}
            role="combobox"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={highlighted ? rowDomId(highlighted.id) : undefined}
            aria-autocomplete="list"
          />
        </div>
      )}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Open tabs"
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={!searchable && highlighted ? rowDomId(highlighted.id) : undefined}
        className="flex-1 min-h-0 overflow-y-auto p-1 outline-none"
      >
        {rows.length === 0 && (
          <div className="px-2 py-3 text-xs text-foreground-secondary">No tab matches.</div>
        )}
        {rows.map((row, index) => (
          <SwitcherRowView
            key={row.id}
            row={row}
            domId={rowDomId(row.id)}
            isActive={row.id === value}
            isHighlighted={index === highlight}
            showRing={keyed && index === highlight}
            onHover={() => {
              if (row.disabled) return;
              setHighlight(index);
              setKeyed(false);
            }}
            onChoose={(event) => choose(event, row)}
            onCloseTab={() => closeRow(row)}
          />
        ))}
      </div>
    </div>,
    anchorEl?.ownerDocument.body ?? document.body
  );
}

const toRow = (tab: TabItem): SwitcherRow => ({
  id: tab.id,
  title: titleOf(tab),
  detail: tab.detail,
  disabled: tab.disabled
});

function SwitcherRowView({
  row,
  domId,
  isActive,
  isHighlighted,
  showRing,
  onHover,
  onChoose,
  onCloseTab
}: {
  row: Row;
  domId: string;
  isActive: boolean;
  isHighlighted: boolean;
  showRing: boolean;
  onHover: () => void;
  onChoose: (event: React.MouseEvent) => void;
  onCloseTab: () => void;
}) {
  const { tab } = row;
  const TypeIcon = tabIconFor(tab.tabType);
  // "Cluster · Production" already names its connection. A second "Production" beside it is the
  // same fact twice.
  const detail =
    row.detail && !row.title.toLowerCase().includes(row.detail.toLowerCase())
      ? row.detail
      : undefined;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: an option of a listbox driven through aria-activedescendant; its keys belong to the dialog surface around it (Enter, Delete, the arrows).
    // biome-ignore lint/a11y/useFocusableInteractive: an aria-activedescendant option is not focusable by design. The focus stays in the search field or on the listbox, and the option is named as the active descendant.
    <div
      id={domId}
      role="option"
      aria-selected={isHighlighted}
      aria-current={isActive ? 'page' : undefined}
      aria-disabled={row.disabled || undefined}
      data-row-id={row.id}
      data-testid={`tab-switcher-row-${row.id}`}
      onMouseMove={onHover}
      onClick={onChoose}
      className={cn(
        'group flex items-center gap-2 h-8 pl-2 pr-1 rounded-md text-xs cursor-pointer',
        row.disabled && 'opacity-60 cursor-not-allowed',
        isActive ? 'bg-selection font-medium' : isHighlighted && 'bg-hover',
        showRing && 'shadow-[inset_0_0_0_2px_var(--color-primary)]'
      )}
    >
      <TypeIcon
        size={12}
        aria-hidden="true"
        className="shrink-0"
        style={{ color: tab.color ?? 'var(--color-foreground-tertiary)' }}
      />
      <span className="min-w-0 truncate" title={row.title}>
        {row.title}
      </span>
      {/* After the title, not before it as on the strip: in a list the titles line up, and a
          glyph in front of one pushes it out of line with the rest. */}
      {tab.fromAi && (
        <MdSmartToy
          size={12}
          role="img"
          aria-label="Opened by an AI client over MCP"
          className="shrink-0 text-foreground-tertiary"
        />
      )}
      <span className="flex-1" />
      {tab.unsavedReason !== undefined && (
        <MdErrorOutline
          size={12}
          role="img"
          aria-label={`Not saved: ${tab.unsavedReason}`}
          title={`Not saved: ${tab.unsavedReason}`}
          className="shrink-0 text-error"
        />
      )}
      {tab.busy && (
        <span className="shrink-0 text-10 text-foreground-secondary" title="Running">
          Running
        </span>
      )}
      {detail && (
        <span
          className="shrink-0 max-w-[40%] truncate text-11 text-foreground-secondary"
          title={detail}
        >
          {detail}
        </span>
      )}
      {tab.onClose && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Close ${row.title}`}
          title="Close tab (Delete)"
          onClick={(event) => {
            event.stopPropagation();
            onCloseTab();
          }}
          className={cn(
            'shrink-0 flex p-0.5 rounded text-foreground-tertiary hover:text-foreground hover:bg-hover',
            isHighlighted ? 'visible' : 'invisible group-hover:visible'
          )}
        >
          <MdClose size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
