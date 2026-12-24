import {
  meetsMinVersion,
  STAGE_CATEGORIES,
  STAGE_DEFINITIONS,
  type StageDefinition
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdAdd, MdLock } from 'react-icons/md';

interface AddStageMenuProps {
  onAdd: (operator: string) => void;
  /**
   * The trigger's look. `row` is the last row of the builder's stage outline. `none` draws no
   * trigger at all: a row's own menu opens the picker, through `open` and `anchorRef`.
   */
  variant?: 'button' | 'inline' | 'primary' | 'row' | 'none';
  /** Controlled open state, for `variant="none"`. Leave it out and the trigger owns it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** What the picker opens beside, and gives focus back to, when there is no trigger of its own. */
  anchorRef?: React.RefObject<HTMLElement | null>;
  /**
   * Whether adding a stage gives the focus back to the trigger. Default true. The empty
   * pipeline's trigger goes away when its first stage arrives, so the view gives the focus to
   * that stage's editor instead.
   */
  returnFocus?: boolean;
  isWriteProtected?: boolean;
  /** Connected MongoDB server version (e.g. "6.0.5"). When set, stages requiring a newer version are disabled. */
  serverVersion?: string;
  'data-testid'?: string;
}

/** The popover's widest and tallest. Both give way to the window. */
const MENU_WIDTH = 300;
const MENU_MAX_HEIGHT = 380;
/** The search row above the list. */
const SEARCH_ROW = 36;
const EDGE = 8;

export const AddStageMenu = memo(
  ({
    onAdd,
    variant = 'button',
    isWriteProtected,
    serverVersion,
    open,
    onOpenChange,
    anchorRef,
    returnFocus = true,
    'data-testid': dataTestId
  }: AddStageMenuProps) => {
    const [ownOpen, setOwnOpen] = useState(false);
    const isOpen = open ?? ownOpen;
    const setIsOpen = useCallback(
      (next: boolean | ((was: boolean) => boolean)) => {
        const value = typeof next === 'function' ? next(open ?? ownOpen) : next;
        if (open === undefined) setOwnOpen(value);
        onOpenChange?.(value);
      },
      [open, ownOpen, onOpenChange]
    );
    const [search, setSearch] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const [position, setPosition] = useState({
      top: 0,
      left: 0,
      width: MENU_WIDTH,
      height: MENU_MAX_HEIGHT
    });
    const buttonRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const listId = useId();

    const isUnsupported = useCallback(
      (stage: StageDefinition) =>
        !!stage.minVersion && !!serverVersion && !meetsMinVersion(serverVersion, stage.minVersion),
      [serverVersion]
    );

    const term = search.toLowerCase();
    const filteredStages = STAGE_DEFINITIONS.filter(
      (s) => s.operator.toLowerCase().includes(term) || s.description.toLowerCase().includes(term)
    );

    // Group by category, and keep the order the groups draw in for the keyboard.
    const grouped = filteredStages.reduce(
      (acc, stage) => {
        if (!acc[stage.category]) acc[stage.category] = [];
        acc[stage.category]!.push(stage);
        return acc;
      },
      {} as Record<string, StageDefinition[]>
    );
    const ordered = Object.values(grouped).flat();
    /** The rows the arrow keys walk: the ones that can be added. */
    const selectable = ordered.filter((s) => !isUnsupported(s));
    const active = selectable[Math.min(activeIndex, selectable.length - 1)];

    /** The trigger, or the element a controlled picker was given to open beside. */
    const anchor = useCallback(() => anchorRef?.current ?? buttonRef.current, [anchorRef]);

    const updatePosition = useCallback(() => {
      const el = anchor();
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.min(MENU_WIDTH, window.innerWidth - EDGE * 2);
      const below = window.innerHeight - rect.bottom - EDGE - 4;
      const above = rect.top - EDGE - 4;
      // Open where there is more room, and never taller than that room.
      const flipped = below < MENU_MAX_HEIGHT && above > below;
      const height = Math.max(SEARCH_ROW + 80, Math.min(MENU_MAX_HEIGHT, flipped ? above : below));
      setPosition({
        top: flipped ? Math.max(EDGE, rect.top - height - 4) : rect.bottom + 4,
        left: Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE)),
        width,
        height
      });
    }, [anchor]);

    /** Closing always drops the filter, so the menu never reopens onto a stale search. */
    const close = useCallback(
      (returnFocus: boolean) => {
        setIsOpen(false);
        setSearch('');
        setActiveIndex(0);
        if (returnFocus) anchor()?.focus();
      },
      [setIsOpen, anchor]
    );

    const toggle = useCallback(() => {
      setIsOpen((was) => {
        if (was) setSearch('');
        return !was;
      });
      setActiveIndex(0);
    }, [setIsOpen]);

    useEffect(() => {
      if (!isOpen) return;

      updatePosition();
      setTimeout(() => searchRef.current?.focus(), 50);

      const handleClickOutside = (e: MouseEvent) => {
        const trigger = anchor();
        if (
          menuRef.current &&
          !menuRef.current.contains(e.target as Node) &&
          trigger &&
          !trigger.contains(e.target as Node)
        ) {
          close(false);
        }
      };

      // The search field handles Escape itself; this catches it wherever else focus went.
      const handleEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') close(true);
      };

      setTimeout(() => document.addEventListener('mousedown', handleClickOutside), 0);
      document.addEventListener('keydown', handleEscape);
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);

      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleEscape);
        window.removeEventListener('scroll', updatePosition, true);
        window.removeEventListener('resize', updatePosition);
      };
    }, [isOpen, updatePosition, close, anchor]);

    // Keep the highlighted row in view as the arrow keys walk past the list's edge.
    useEffect(() => {
      if (!isOpen || !active) return;
      document
        .getElementById(`${listId}-${active.operator}`)
        ?.scrollIntoView?.({ block: 'nearest' });
    }, [isOpen, active, listId]);

    const handleSelect = (operator: string) => {
      onAdd(operator);
      close(returnFocus);
    };

    /** The search field drives the list, the way the command palette does: arrows, Enter, Escape. */
    const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (selectable.length === 0) return;
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActiveIndex((i) => (i + step + selectable.length) % selectable.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (active) handleSelect(active.operator);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };

    return (
      <>
        {variant !== 'none' && (
          <AddStageTrigger
            variant={variant}
            buttonRef={buttonRef}
            isOpen={isOpen}
            onToggle={toggle}
            data-testid={dataTestId}
          />
        )}

        {isOpen &&
          createPortal(
            <div
              ref={menuRef}
              data-testid="add-stage-menu"
              className="border rounded-lg overflow-hidden flex flex-col"
              style={{
                position: 'fixed',
                top: `${position.top}px`,
                left: `${position.left}px`,
                width: `${position.width}px`,
                maxHeight: `${position.height}px`,
                zIndex: 'var(--z-menu)',
                backgroundColor: 'var(--color-background-tertiary)',
                borderColor: 'var(--color-border)'
              }}
            >
              <SearchInput
                ref={searchRef}
                variant="plain"
                searchSize="md"
                aria-label="Search stages"
                placeholder="Search stages..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                role="combobox"
                aria-expanded={true}
                aria-controls={listId}
                aria-activedescendant={active ? `${listId}-${active.operator}` : undefined}
                // The popover already has a border; this row is separated from the list by one
                // rather than boxed inside it.
                wrapperClassName="border-b border-[var(--color-border)] shrink-0"
              />

              <div
                id={listId}
                role="listbox"
                aria-label="Stages"
                className="flex-1 min-h-0 overflow-y-auto py-1"
              >
                {Object.entries(grouped).map(([category, stages]) => (
                  // biome-ignore lint/a11y/useSemanticElements: a group inside a listbox, one of the five families the pitfall page names — the options are the interactive elements and the listbox owns the keyboard.
                  <div
                    key={category}
                    role="group"
                    aria-label={
                      STAGE_CATEGORIES[category as keyof typeof STAGE_CATEGORIES]?.label || category
                    }
                  >
                    {/* The category's colour stays on each row's dot, its one mark. */}
                    <div
                      className="text-10 font-mono uppercase px-3 pt-2 pb-1"
                      style={{ color: 'var(--color-foreground-tertiary)' }}
                      aria-hidden="true"
                    >
                      {STAGE_CATEGORIES[category as keyof typeof STAGE_CATEGORIES]?.label ||
                        category}
                    </div>
                    {stages.map((stage) => (
                      <StageOption
                        key={stage.operator}
                        id={`${listId}-${stage.operator}`}
                        stage={stage}
                        isActive={active?.operator === stage.operator}
                        unsupported={isUnsupported(stage)}
                        serverVersion={serverVersion}
                        isWriteProtected={isWriteProtected}
                        onSelect={() => handleSelect(stage.operator)}
                        onHover={() => {
                          const at = selectable.indexOf(stage);
                          if (at !== -1) setActiveIndex(at);
                        }}
                      />
                    ))}
                  </div>
                ))}
                {filteredStages.length === 0 && (
                  <div
                    className="px-3 py-4 text-center text-xs"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    No stages found
                  </div>
                )}
              </div>
              <div
                className="flex gap-3 px-3 py-1.5 border-t text-10 shrink-0"
                style={{
                  borderColor: 'var(--color-border)',
                  color: 'var(--color-foreground-tertiary)'
                }}
                aria-hidden="true"
              >
                <span>↑↓ move</span>
                <span>↵ add</span>
                <span>Esc close</span>
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }
);

AddStageMenu.displayName = 'AddStageMenu';

/** The button that opens the picker, in each of its looks. */
function AddStageTrigger({
  variant,
  buttonRef,
  isOpen,
  onToggle,
  'data-testid': dataTestId
}: {
  variant: Exclude<AddStageMenuProps['variant'], 'none' | undefined>;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  isOpen: boolean;
  onToggle: () => void;
  'data-testid'?: string;
}) {
  if (variant === 'primary') {
    return (
      <button
        type="button"
        ref={buttonRef}
        onClick={onToggle}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        data-testid={dataTestId}
        className="flex items-center gap-1.5 px-3 h-7 rounded-md transition-colors duration-200 text-xs font-medium text-action-text bg-action hover:bg-secondary"
      >
        <MdAdd size={15} aria-hidden="true" />
        Add Stage
      </button>
    );
  }
  if (variant === 'row') {
    return (
      <button
        type="button"
        ref={buttonRef}
        onClick={onToggle}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        data-testid={dataTestId}
        className="flex items-center gap-1.5 w-full h-8 pl-3 pr-2 text-xs font-medium text-left transition-colors text-foreground-secondary hover:text-foreground hover:bg-hover"
      >
        <MdAdd size={15} aria-hidden="true" />
        Add Stage
      </button>
    );
  }
  if (variant === 'button') {
    return (
      <button
        type="button"
        ref={buttonRef}
        onClick={onToggle}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        data-testid={dataTestId}
        className="flex items-center gap-1.5 px-2.5 h-7 rounded-md border border-dashed transition-colors duration-200 text-xs font-medium border-[var(--color-border-control)] text-foreground-secondary bg-transparent hover:border-primary hover:text-foreground hover:bg-hover"
      >
        <MdAdd size={15} aria-hidden="true" />
        Add Stage
      </button>
    );
  }
  return (
    <button
      type="button"
      ref={buttonRef}
      onClick={onToggle}
      aria-haspopup="listbox"
      aria-expanded={isOpen}
      className="p-1 rounded transition-colors text-foreground-tertiary hover:text-foreground hover:bg-hover"
      title="Insert a stage here"
      aria-label="Insert a stage here"
    >
      <MdAdd size={16} aria-hidden="true" />
    </button>
  );
}

/** One stage of the list. A stage the server is too old for stays in it, off, and says why. */
function StageOption({
  id,
  stage,
  isActive,
  unsupported,
  serverVersion,
  isWriteProtected,
  onSelect,
  onHover
}: {
  id: string;
  stage: StageDefinition;
  isActive: boolean;
  unsupported: boolean;
  serverVersion?: string;
  isWriteProtected?: boolean;
  onSelect: () => void;
  onHover: () => void;
}) {
  return (
    <button
      type="button"
      id={id}
      role="option"
      aria-selected={isActive}
      aria-disabled={unsupported}
      tabIndex={-1}
      onClick={() => !unsupported && onSelect()}
      onMouseEnter={onHover}
      disabled={unsupported}
      className="flex items-center gap-2.5 w-[calc(100%-8px)] mx-1 px-2 py-1.5 rounded-md text-left transition-colors text-foreground bg-transparent aria-selected:bg-hover disabled:cursor-not-allowed"
      title={unsupported ? `Requires MongoDB ${stage.minVersion}+` : stage.description}
    >
      <div className="flex flex-col min-w-0 flex-1">
        <span
          className="text-xs font-medium font-mono"
          style={{
            color: unsupported ? 'var(--color-foreground-tertiary)' : 'var(--color-foreground)'
          }}
        >
          {stage.label}
        </span>
        <span className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {/* Why it cannot be picked, in words. */}
          {unsupported
            ? `Needs MongoDB ${stage.minVersion}. This server runs ${serverVersion}.`
            : stage.description}
        </span>
      </div>
      {unsupported && (
        <span
          className="text-9 font-medium px-1 py-0.5 rounded border shrink-0 whitespace-nowrap"
          style={{
            color: 'var(--color-foreground-tertiary)',
            borderColor: 'var(--color-border-control)'
          }}
        >
          {stage.minVersion}+
        </span>
      )}
      {stage.destructive && isWriteProtected && !unsupported && (
        <span
          className="flex items-center gap-0.5 text-9 font-medium px-1 py-0.5 rounded border shrink-0"
          style={{
            color: 'var(--color-warning)',
            borderColor: 'var(--color-border-control)'
          }}
          title="Write-protected connection"
        >
          <MdLock size={9} aria-hidden="true" />
        </span>
      )}
    </button>
  );
}
