import { tabIconFor } from '@renderer/components/tabs/tabIcons';
import { footerLabel } from '@renderer/features/commandPalette/commandPalette.actions';
import { getResultSubtitle } from '@renderer/features/commandPalette/commandPalette.helpers';
import type { PaletteNote } from '@renderer/features/commandPalette/commandPalette.messages';
import {
  type PaletteType,
  TYPE_LABELS
} from '@renderer/features/commandPalette/commandPalette.typeFilter';
import type {
  CommandPaletteController,
  PaletteCandidate,
  PaletteCategory,
  ScoredResult
} from '@renderer/features/commandPalette/commandPalette.types';
import {
  objectKindOf,
  taggedKindsOf
} from '@renderer/features/commandPalette/preview/commandPalette.objectPreview';
import { catalogIconOf } from '@renderer/features/sidebar/rows/sidebar.catalogIcons';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Button } from '@renderer/primitives/form/button';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import { highlightPositions, highlightText } from '@renderer/utils/highlight';
import { Command } from 'cmdk';
import { memo, useMemo } from 'react';
import {
  MdBookmark,
  MdKeyboardCommandKey,
  MdLink,
  MdStar,
  MdStorage,
  MdTab,
  MdTableChart
} from 'react-icons/md';
import { CommandPalettePreview } from './preview/commandPalettePreview.view';
import { useCmdkSelection } from './useCmdkSelection';
import './commandPalette.css';

const ICON_MAP: Record<PaletteCategory, typeof MdLink> = {
  openTab: MdTab,
  connection: MdLink,
  database: MdStorage,
  collection: MdTableChart,
  favoriteQuery: MdBookmark,
  closedTab: MdTab,
  command: MdKeyboardCommandKey
};

/**
 * The icon's colour when the result has no connection colour. One neutral for every kind: the
 * icon's shape says the kind, and its colour says only the connection, as in the tab strip. A
 * status colour per kind would also be a colour a connection can pick, so the two would read alike.
 */
const ICON_FALLBACK_COLOR = 'var(--color-foreground-tertiary)';

/** The chip beside the input while a prefix is active. */
const PREFIX_LABELS = {
  command: 'Commands',
  collection: 'Objects',
  database: 'Locations'
} as const;

/** The connection filter's two choices that are not a connection. */
const ALL_CONNECTIONS = 'all';
const CURRENT_CONNECTION = 'current';

/** Explains a row whose own title shows no highlight. `title` needs no explaining. */
const MATCH_LABELS = {
  path: 'in path',
  code: 'in code',
  title: ''
} as const;

/**
 * A tab's icon by its KIND, for open and closed tabs alike, from the table the TAB STRIP draws.
 *
 * Titles in this list are auto-generated and often identical, so the kind's icon is one of the
 * few marks that tell two rows apart.
 *
 * `tabIconFor` carries the `MdTab` fallback for a type this build does not know, which a CLOSED
 * tab read back from storage can be.
 */
function iconFor(result: PaletteCandidate): typeof MdLink {
  switch (result.kind) {
    case 'openTab':
    case 'closedTab':
      return tabIconFor(result.tabType);
    // A SQL object takes the sidebar's icon for its kind.
    case 'sqlObject':
      return catalogIconOf(result.object.kind) ?? ICON_MAP[result.category];
    // A pinned Redis key takes the tree's key icon, so it does not read as a table. Its database
    // row keeps the database icon, as in the tree.
    case 'redisKey':
      return catalogIconOf('key') ?? ICON_MAP[result.category];
    default:
      return ICON_MAP[result.category];
  }
}

/**
 * The tag an object row shows: that a listing found it gone, else its kind where the icons in the
 * list do not tell the kinds apart. Its kind is always in the row's
 * accessible name.
 */
function objectTagOf(result: PaletteCandidate, tagged: ReadonlySet<string>): string {
  if (result.kind === 'sqlObject' && result.object.availability === 'unavailable') {
    return 'unavailable';
  }
  const kind = objectKindOf(result);
  return kind !== undefined && tagged.has(kind) ? kind : '';
}

type CommandPaletteViewProps = {
  controller: CommandPaletteController;
};

export const CommandPaletteView = memo(function CommandPaletteView({
  controller
}: CommandPaletteViewProps) {
  const {
    isOpen,
    search,
    setSearch,
    prefix,
    mode,
    grouped,
    recents,
    counts,
    availableCategories,
    activeCategory,
    toggleCategory,
    connectionFilter,
    setConnectionFilter,
    connectionChoices,
    currentConnectionId,
    typeFilter,
    setTypeFilter,
    typeChoices,
    typeChord,
    coverageNote,
    emptyNote,
    openCatalog,
    retryIndex,
    noteChord,
    matchedCount,
    visibleCount,
    hasResults,
    isCapped,
    handleClose,
    handleSelect,
    groupOrder,
    groupLabels,
    selectedId,
    selectionLost,
    setSelected,
    preview,
    actions,
    isPreviewOpen,
    previewChord
  } = controller;

  // The palette can open over a modal. An open palette takes Escape first, so the modal under it
  // stays open (`keybindings/escapeClaims.ts`). The two `onKeyDown` branches below stay for a
  // palette rendered with no keybinding dispatcher.
  useEscapeClaim(isOpen, () => {
    handleClose();
    return true;
  });
  // The controller owns the selection; cmdk gets only the user's moves (`useCmdkSelection.ts`).
  const selection = useCmdkSelection({ selectedId, selectionLost, setSelected, handleSelect });
  // The kinds the list shows a tag for: lookalike icons side by side.
  const taggedKinds = useMemo(
    () =>
      taggedKindsOf(
        (mode === 'recents' ? recents : Object.values(grouped).flat()).map((s) => s.result)
      ),
    [mode, recents, grouped]
  );

  if (!isOpen) return null;

  /**
   * The preview pane needs the user to have asked for it AND something to show in it.
   *
   * With nothing matched, the dialog would state its emptiness three times: "No results found"
   * in the list, "Nothing selected" in the preview, and "0 results" in the footer. Hiding the
   * pane alone would leave an empty bordered half-dialog. `data-preview="off"` is the mechanism
   * ⌘Y already uses to give the list its full width back, so the empty state gets the whole body
   * and one message.
   */
  const showPreview = isPreviewOpen && hasResults;
  /**
   * A search that found nothing draws its note beside the list, not in it: the note's buttons
   * are no valid child of cmdk's listbox. The list stays mounted, hidden, so the
   * input's `aria-controls` still names it.
   */
  const searchFoundNothing = mode === 'search' && !hasResults;

  /**
   * The palette's own keys are catalog commands in the `palette` context (`usePaletteKeys.ts`):
   * the dispatcher runs them in the capture phase and stops them there,
   * so cmdk's Enter handler on the `Command` root never sees Mod+Enter. Enter is the
   * selection's (`useCmdkSelection.ts`); the arrows fall through to cmdk. Escape is
   * `app.closeDialog`, through the claim above; this branch is for a palette rendered with no
   * dispatcher. A key press inside an IME composition belongs to the composition.
   */
  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (selection.onKeyDown(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a decorative dimmer. role=presentation satisfies the other two rules but this one counts the element as static regardless, so the click-outside-to-dismiss idiom cannot be made clean here -- only stated. The keyboard equivalent is the dialog's own Escape handler.
    <div
      role="presentation"
      className="command-palette-overlay"
      data-testid="command-palette"
      // The palette's keys are commands of this context (`usePaletteKeys.ts`).
      data-kb-context="palette"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          handleClose();
        } else if (e.key === 'Tab') {
          // The focus stays in the palette even when the user unbound Tab from the categories.
          e.preventDefault();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <Command
        className="command-palette"
        shouldFilter={false}
        loop
        // Controlled: the preview pane is derived from the selection, so the controller owns it.
        value={selection.value}
        onValueChange={selection.onValueChange}
        data-preview={showPreview ? 'on' : 'off'}
      >
        <div className="command-palette-header">
          {prefix && <span className="command-palette-mode">{PREFIX_LABELS[prefix]}</span>}
          <Command.Input
            value={search}
            onValueChange={setSearch}
            onKeyDown={handleInputKeyDown}
            placeholder="Search tabs, collections, queries — or type &gt; for commands"
            className="command-palette-input"
            autoFocus
            data-testid="command-palette-input"
          />
        </div>

        {(mode === 'search' || connectionFilter !== null || typeFilter !== null) && (
          <div className="command-palette-filters">
            {mode === 'search' && availableCategories.length > 0 && (
              <div className="command-palette-pills" data-testid="command-palette-pills">
                <CategoryPill
                  label="All"
                  count={matchedCount}
                  active={activeCategory === null}
                  onClick={() => toggleCategory(null)}
                />
                {availableCategories.map((type) => (
                  <CategoryPill
                    key={type}
                    label={groupLabels[type]}
                    count={counts[type] ?? 0}
                    active={activeCategory === type}
                    onClick={() => toggleCategory(type)}
                  />
                ))}
              </div>
            )}
            {typeChoices.length > 0 && (
              <TypeFilterSelect value={typeFilter} choices={typeChoices} onChange={setTypeFilter} />
            )}
            <ConnectionFilter
              value={connectionFilter}
              choices={connectionChoices}
              currentConnectionId={currentConnectionId}
              onChange={setConnectionFilter}
            />
          </div>
        )}

        {/* Above the list, not below it: at the bottom of a fifty-row list this said "narrow it
            down" to someone who had already given up scrolling. */}
        {isCapped && (
          <div className="command-palette-cap-hint">
            Showing 50 of {visibleCount} cached matches. Type more to narrow the list.
          </div>
        )}
        {/* One polite live region for the notes, outside the list and always mounted, so a reader
            hears a note when its text changes and not on each keystroke */}
        <div className="sr-only" aria-live="polite" data-testid="command-palette-note-announcer">
          {(coverageNote ?? emptyNote)?.text ?? ''}
        </div>
        {/* What the search covers: the cache, not the server */}
        {coverageNote && (
          <NoteLine
            note={coverageNote}
            className="command-palette-cap-hint command-palette-coverage-note"
            testId="command-palette-coverage-note"
            chord={noteChord}
            onOpenCatalog={openCatalog}
            onRetry={retryIndex}
          />
        )}

        <div className="command-palette-body">
          <div className="command-palette-main" hidden={searchFoundNothing}>
            <Command.List
              className="command-palette-list"
              data-testid="command-palette-results"
              hidden={searchFoundNothing}
            >
              {mode === 'recents' ? (
                recents.length > 0 ? (
                  <Command.Group heading="Recent" className="command-palette-group">
                    {recents.map((scored) => (
                      <ResultItem
                        key={scored.result.id}
                        scored={scored}
                        taggedKinds={taggedKinds}
                        search={search}
                        onSelect={handleSelect}
                        onPointerMove={selection.markUserMove}
                      />
                    ))}
                  </Command.Group>
                ) : (
                  <div className="command-palette-empty">
                    <p>Nothing recent yet — search for a collection, a query or a tab.</p>
                  </div>
                )
              ) : searchFoundNothing ? null : (
                groupOrder.map((type) => {
                  const items = grouped[type];
                  if (!items?.length) return null;
                  return (
                    <Command.Group
                      key={type}
                      heading={groupLabels[type]}
                      className="command-palette-group"
                    >
                      {items.map((scored) => (
                        <ResultItem
                          key={scored.result.id}
                          scored={scored}
                          taggedKinds={taggedKinds}
                          search={search}
                          onSelect={handleSelect}
                          onPointerMove={selection.markUserMove}
                        />
                      ))}
                    </Command.Group>
                  );
                })
              )}
            </Command.List>
            {/* Outside the list: a short window scrolls the recents and never hides these lines. */}
            {mode === 'recents' && <PrefixLegend />}
          </div>
          {searchFoundNothing && (
            <NoteLine
              note={emptyNote ?? { text: 'No results found' }}
              className="command-palette-empty command-palette-empty-note"
              testId="command-palette-empty"
              chord={noteChord}
              onOpenCatalog={openCatalog}
              onRetry={retryIndex}
            />
          )}

          {/*
            The preview pane is hidden when the list has nothing to preview, rather than showing
            "Nothing selected" beside "No results found" beside "0 results": three statements of
            the same emptiness in one dialog. The list's own message is the canonical one.
          */}
          {showPreview && <CommandPalettePreview preview={preview} search={search} />}
        </div>

        <div className="command-palette-footer">
          <div className="command-palette-hints">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> navigate
            </span>
            {actions.map((action) => (
              <span key={action.id}>
                <kbd>{action.keys}</kbd> {footerLabel(action.label)}
              </span>
            ))}
            {/* The type filter's key: Tab cycles the categories and never reaches the select. */}
            {typeChoices.length > 0 && typeChord && (
              <span>
                <kbd>{typeChord}</kbd> type
              </span>
            )}
            {/* The chord toggles the pane, and the pane shows only beside a result (`showPreview`). */}
            {hasResults && (
              <span>
                <kbd>{previewChord}</kbd> preview
              </span>
            )}
          </div>
          {/* `matchedCount > 0`: a `0 results` readout would restate the list's own "No results
              found" above it. A count is worth showing when there is something to count. */}
          {mode === 'search' && matchedCount > 0 && (
            <div className="command-palette-count">
              {activeCategory
                ? `${visibleCount} of ${matchedCount}`
                : `${matchedCount} ${matchedCount === 1 ? 'result' : 'results'}`}
            </div>
          )}
        </div>
      </Command>
    </div>
  );
});

/**
 * The three prefixes, shown where they are discoverable: under the recents, on every open, before
 * anyone has typed. A mode nobody can find is a mode nobody has.
 */
const PrefixLegend = memo(function PrefixLegend() {
  return (
    <div className="command-palette-legend" data-testid="command-palette-legend">
      <span>
        <kbd>&gt;</kbd> run a command
      </span>
      <span>
        <kbd>@</kbd> objects: collections
      </span>
      <span>
        <kbd>#</kbd> locations: databases
      </span>
    </div>
  );
});

/** The type filter's choice that is not an engine. */
const ALL_TYPES = 'all';

/**
 * The Database type filter: All types and each engine that has a
 * profile. Changing it clears a chosen connection of another engine. It is hidden when every
 * profile is of one engine.
 */
const TypeFilterSelect = memo(function TypeFilterSelect({
  value,
  choices,
  onChange
}: {
  value: PaletteType | null;
  choices: PaletteType[];
  onChange: (type: PaletteType | null) => void;
}) {
  const options: SelectOption[] = [
    { value: ALL_TYPES, label: 'All types' },
    ...choices.map((type) => ({ value: type, label: TYPE_LABELS[type] }))
  ];
  return (
    <Select
      className="command-palette-type-filter"
      selectSize="xs"
      options={options}
      value={value ?? ALL_TYPES}
      onChange={(next) => onChange(next === ALL_TYPES ? null : (next as PaletteType))}
      aria-label="Database type filter"
      data-testid="command-palette-type-filter"
    />
  );
});

/**
 * One note of the palette, with the action it offers: Open catalog shows the profile in the
 * sidebar and lists nothing; Retry reads the local cache again. The buttons keep the focus in the
 * input, as the pills do, and each names its key (`palette.note.action`), because Tab cycles the
 * categories and never reaches them.
 */
const NoteLine = memo(function NoteLine({
  note,
  className,
  testId,
  chord,
  onOpenCatalog,
  onRetry
}: {
  note: PaletteNote;
  className: string;
  testId: string;
  /** The note action's chord; no key is drawn when it is unbound. */
  chord: string;
  onOpenCatalog: (connectionId: string) => void;
  onRetry: () => void;
}) {
  const target = note.openCatalogFor;
  return (
    <div className={className} data-testid={testId}>
      <span>{note.text}</span>
      {target !== undefined && (
        <Button
          variant="secondary"
          size="xs"
          className="command-palette-note-action"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onOpenCatalog(target)}
          data-testid="command-palette-open-catalog"
        >
          Open catalog
          {chord && <kbd className="command-palette-note-key">{chord}</kbd>}
        </Button>
      )}
      {note.retry && (
        <Button
          variant="secondary"
          size="xs"
          className="command-palette-note-action"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRetry}
          data-testid="command-palette-retry-index"
        >
          Retry
          {chord && <kbd className="command-palette-note-key">{chord}</kbd>}
        </Button>
      )}
    </div>
  );
});

/**
 * The connection filter: All connections, the current tab's connection
 * when it has one, and each connection. A removed connection stays chosen as "Unavailable
 * connection" until the user changes it.
 */
const ConnectionFilter = memo(function ConnectionFilter({
  value,
  choices,
  currentConnectionId,
  onChange
}: {
  value: string | null;
  choices: CommandPaletteController['connectionChoices'];
  currentConnectionId: string | null;
  onChange: (connectionId: string | null) => void;
}) {
  const current = choices.find((choice) => choice.id === currentConnectionId);
  const options: SelectOption[] = [
    { value: ALL_CONNECTIONS, label: 'All connections' },
    ...(current && value !== current.id
      ? [{ value: CURRENT_CONNECTION, label: `Current connection: ${current.name}` }]
      : []),
    ...choices.map((choice) => ({
      value: choice.id,
      label: choice.name,
      ...(choice.color ? { color: choice.color } : {}),
      ...(choice.unavailable ? { description: 'This connection was removed' } : {})
    }))
  ];
  return (
    <Select
      className="command-palette-connection-filter"
      selectSize="xs"
      options={options}
      value={value ?? ALL_CONNECTIONS}
      onChange={(next) =>
        onChange(
          next === ALL_CONNECTIONS ? null : next === CURRENT_CONNECTION ? currentConnectionId : next
        )
      }
      aria-label="Connection filter"
      data-testid="command-palette-connection-filter"
    />
  );
});

const CategoryPill = memo(function CategoryPill({
  label,
  count,
  active,
  onClick
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="command-palette-pill"
      data-active={active}
      aria-pressed={active}
      // The label is the group name and it carries the match count with it, so a words-based
      // selector matches nothing the moment the count changes.
      data-testid={`command-palette-pill-${label}`}
      onClick={onClick}
      // Keep focus in the input so arrow-key navigation keeps working.
      onMouseDown={(e) => e.preventDefault()}
    >
      {label}
      <span className="command-palette-pill-count">{count}</span>
    </button>
  );
});

const ResultItem = memo(function ResultItem({
  scored,
  taggedKinds,
  search,
  onSelect,
  onPointerMove
}: {
  scored: ScoredResult;
  /** The object kinds this list shows a tag for (`taggedKindsOf`). */
  taggedKinds: ReadonlySet<string>;
  search: string;
  onSelect: (id: string) => void;
  /** Marks cmdk's selection on hover as the user's (`useCmdkSelection.ts`). */
  onPointerMove: () => void;
}) {
  const { result, titlePositions, snippet, matchedIn } = scored;
  const Icon = iconFor(result);
  const title = result.label;
  const subtitle = getResultSubtitle(result);
  const matchLabel = matchedIn ? MATCH_LABELS[matchedIn] : '';
  const objectTag = objectTagOf(result, taggedKinds);
  // The kind in words: the icon's tooltip, and the row's accessible name.
  const kind = objectKindOf(result);

  return (
    <Command.Item
      value={result.id}
      onSelect={onSelect}
      // Before cmdk's own handler on the same row, which selects it.
      onPointerMoveCapture={onPointerMove}
      className="command-palette-item"
      // The result's own id, which is what `onSelect` is given. The visible title is a collection
      // name that repeats across connections, and the row also carries a highlighted match.
      data-testid={`command-palette-result-${result.id}`}
    >
      <div className="command-palette-item-icon">
        <Icon
          size={16}
          style={{ color: result.connectionColor || ICON_FALLBACK_COLOR }}
          // The hidden word below gives a reader the kind; the title is the pointer's tooltip.
          aria-hidden
          {...(kind ? { title: kind } : {})}
        />
      </div>
      <div className="command-palette-item-content">
        <div className="command-palette-item-title">
          {titlePositions.length > 0 ? highlightPositions(title, titlePositions) : title}
          {kind && objectTag !== kind && <span className="sr-only">, {kind}</span>}
        </div>
        {subtitle && (
          <div className="command-palette-item-breadcrumb">{highlightText(subtitle, search)}</div>
        )}
        {snippet && (
          <div className="command-palette-item-snippet">
            {highlightPositions(snippet.text, snippet.positions)}
          </div>
        )}
      </div>
      {result.kind === 'openTab' && result.isCurrentTab && (
        <span className="command-palette-item-tag" data-current>
          current
        </span>
      )}
      {result.isPinned && (
        <div className="command-palette-item-badge">
          {/* The star's shape says pinned; colour in a row means the connection */}
          <MdStar size={14} aria-label="Pinned" style={{ color: ICON_FALLBACK_COLOR }} />
        </div>
      )}
      {result.kind === 'mongoDatabase' && result.isUnsynced && (
        <span className="command-palette-item-tag">not indexed</span>
      )}
      {objectTag && <span className="command-palette-item-tag">{objectTag}</span>}
      {matchLabel && <span className="command-palette-item-tag">{matchLabel}</span>}
    </Command.Item>
  );
});
