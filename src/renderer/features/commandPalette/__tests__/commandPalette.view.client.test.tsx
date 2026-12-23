import type {
  PaletteAction,
  PaletteCategory,
  PalettePreview,
  ScoredResult,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { CommandPaletteView } from '@renderer/features/commandPalette/commandPalette.view';
import {
  __resetEscapeClaimsForTest,
  type EscapeClaimAnswer,
  runEscapeClaims
} from '@renderer/keybindings/escapeClaims';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MdVpnKey } from 'react-icons/md';
import { afterEach, describe, expect, it, vi } from 'vitest';

const GROUP_ORDER: PaletteCategory[] = [
  'openTab',
  'favoriteQuery',
  'collection',
  'database',
  'connection',
  'closedTab',
  'command'
];
const GROUP_LABELS: Record<PaletteCategory, string> = {
  openTab: 'Open Tabs',
  favoriteQuery: 'Favorite Queries',
  collection: 'Objects',
  database: 'Locations',
  connection: 'Connections',
  closedTab: 'Recently Closed',
  command: 'Commands'
};

const openTab: ScoredResult = {
  result: {
    id: 'openTab:ot1',
    kind: 'openTab',
    category: 'openTab',
    connectionId: 'c1',
    connectionName: 'Local',
    dbName: 'shop',
    tabId: 'ot1',
    label: 'users dashboard',
    tabType: 'query',
    isCurrentTab: false,
    panelName: 'Panel 2',
    code: 'db.users.find({ active: true })'
  },
  score: 30,
  titlePositions: [0, 1, 2, 3, 4],
  snippet: { text: 'db.users.find({ active: true })', positions: [3, 4, 5, 6, 7] },
  matchedIn: 'title'
};

const collection: ScoredResult = {
  result: {
    id: 'collection:c1:shop:users',
    kind: 'mongoCollection',
    category: 'collection',
    connectionId: 'c1',
    connectionName: 'Local',
    label: 'users',
    dbName: 'shop',
    collectionName: 'users'
  },
  score: 20,
  titlePositions: [],
  snippet: null,
  matchedIn: 'path'
};

const closedTab: ScoredResult = {
  result: {
    id: 'closedTab:ct1',
    kind: 'closedTab',
    category: 'closedTab',
    connectionId: 'c1',
    connectionName: 'Local',
    dbName: 'shop',
    tabId: 'ct1',
    label: 'old report',
    tabType: 'query',
    closedAt: new Date('2026-01-01').toISOString()
  },
  score: 10,
  titlePositions: [],
  snippet: null,
  matchedIn: null
};

const PREVIEW: PalettePreview = {
  title: 'users dashboard',
  badge: 'query',
  subtitle: 'Local › shop · Panel 2',
  accentColor: '#22c55e',
  stats: [{ label: 'Documents', value: '412,908' }],
  sections: [{ label: 'Indexes', lines: ['_id_  —  _id ↑'] }],
  code: { text: 'db.users.find({\n  active: true\n})', language: 'javascript', truncated: false },
  footnote: 'Enter switches to this tab.'
};

const ACTIONS: PaletteAction[] = [
  { id: 'primary', keys: '⏎', label: 'Switch to tab' },
  { id: 'copy', keys: 'Ctrl+C', label: 'Copy query' }
];

function makeController(overrides: Record<string, unknown> = {}) {
  return {
    isOpen: true,
    search: 'users',
    setSearch: vi.fn(),
    prefix: null,
    mode: 'search' as const,
    grouped: { openTab: [openTab], collection: [collection] },
    recents: [] as ScoredResult[],
    counts: { openTab: 1, collection: 1 },
    availableCategories: ['openTab', 'collection'] as PaletteCategory[],
    activeCategory: null as PaletteCategory | null,
    toggleCategory: vi.fn(),
    cycleCategory: vi.fn(),
    matchedCount: 2,
    visibleCount: 2,
    hasResults: true,
    isCapped: false,
    handleClose: vi.fn(),
    handleSelect: vi.fn(),
    groupOrder: GROUP_ORDER,
    groupLabels: GROUP_LABELS,
    selectedId: 'openTab:ot1',
    setSelected: vi.fn(),
    preview: PREVIEW,
    actions: ACTIONS,
    runAction: vi.fn(),
    isPreviewOpen: true,
    togglePreview: vi.fn(),
    previewChord: 'Ctrl+Y',
    connectionFilter: null,
    setConnectionFilter: vi.fn(),
    connectionChoices: [{ id: 'c1', name: 'Local' }],
    currentConnectionId: null,
    typeFilter: null,
    setTypeFilter: vi.fn(),
    typeChoices: [],
    coverageNote: null,
    emptyNote: null,
    openCatalog: vi.fn(),
    retryIndex: vi.fn(),
    runNoteAction: vi.fn(() => false),
    noteChord: 'Ctrl+O',
    cycleTypeFilter: vi.fn(() => false),
    typeChord: 'Alt+T',
    ...overrides
  } as unknown as Parameters<typeof CommandPaletteView>[0]['controller'];
}

describe('CommandPaletteView', () => {
  it('renders category pills with counts', () => {
    render(<CommandPaletteView controller={makeController()} />);
    const pills = within(screen.getByTestId('command-palette-pills'));
    expect(pills.getByText('All')).toBeTruthy();
    expect(pills.getByText('Open Tabs')).toBeTruthy();
    expect(pills.getByText('Objects')).toBeTruthy();
  });

  it('renders the matched-code snippet and the differentiating subline', () => {
    const { container } = render(<CommandPaletteView controller={makeController()} />);
    // title + snippet text are split across highlight spans — assert on textContent
    expect(container.querySelector('.command-palette-item-title')?.textContent).toBe(
      'users dashboard'
    );
    expect(container.querySelector('.command-palette-item-snippet')?.textContent).toContain(
      'active: true'
    );
    // The panel is what separates two tabs with the same auto-generated title.
    expect(container.querySelector('.command-palette-item-breadcrumb')?.textContent).toContain(
      'Panel 2'
    );
  });

  it('tags a row that matched somewhere other than its title', () => {
    // A collection whose own name shows no highlight looks unmatched without this.
    render(<CommandPaletteView controller={makeController()} />);
    expect(screen.getByText('in path')).toBeTruthy();
  });

  it('groups in the order the controller gives, not a hardcoded one', () => {
    // The whole point of the ranking fix: cmdk selects the first row in the DOM, so the group
    // order IS which result Enter fires. Reversing it here must reverse the rendering.
    const { container } = render(
      <CommandPaletteView
        controller={makeController({ groupOrder: ['collection', 'openTab'] as PaletteCategory[] })}
      />
    );
    const headings = [...container.querySelectorAll('[cmdk-group-heading]')].map(
      (el) => el.textContent
    );
    expect(headings).toEqual(['Objects', 'Open Tabs']);
  });

  it('toggles a category when its pill is clicked', () => {
    const toggleCategory = vi.fn();
    render(<CommandPaletteView controller={makeController({ toggleCategory })} />);
    const pills = within(screen.getByTestId('command-palette-pills'));
    fireEvent.click(pills.getByText('Open Tabs'));
    expect(toggleCategory).toHaveBeenCalledWith('openTab');
  });

  it('renders the selected row’s actions in the footer, with the platform’s own chords', () => {
    // The chords come off the controller, which formats them for THIS platform — a hardcoded ⌘
    // in the JSX is how a Windows user was shown a modifier they do not have.
    render(<CommandPaletteView controller={makeController()} />);
    expect(screen.getByText('switch to tab')).toBeTruthy();
    expect(screen.getByText('copy query')).toBeTruthy();
    expect(screen.getByText('Ctrl+C')).toBeTruthy();
    expect(screen.getByText('Ctrl+Y')).toBeTruthy();
  });

  it('counts the whole match set, and says “of” once a filter narrows it', () => {
    const { container, rerender } = render(<CommandPaletteView controller={makeController()} />);
    expect(container.querySelector('.command-palette-count')?.textContent).toBe('2 results');

    // With a pill active the footer must not keep reporting the unfiltered total: it would say
    // "128 results" over a list of three.
    rerender(
      <CommandPaletteView
        controller={makeController({
          activeCategory: 'collection',
          matchedCount: 128,
          visibleCount: 3
        })}
      />
    );
    expect(container.querySelector('.command-palette-count')?.textContent).toBe('3 of 128');
  });

  it('puts the cap hint above the list, with the real total', () => {
    const { container } = render(
      <CommandPaletteView controller={makeController({ isCapped: true, visibleCount: 210 })} />
    );
    const hint = container.querySelector('.command-palette-cap-hint');
    expect(hint?.textContent).toContain('210');
    // Above, not below: `compareDocumentPosition` returns FOLLOWING (4) when the list comes after.
    const list = container.querySelector('.command-palette-list');
    expect(hint?.compareDocumentPosition(list as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('renders the preview pane for the selected row', () => {
    const { container } = render(<CommandPaletteView controller={makeController()} />);
    const pane = screen.getByLabelText('Preview');
    expect(within(pane).getByText('query')).toBeTruthy();
    expect(within(pane).getByText('Enter switches to this tab.')).toBeTruthy();
    expect(within(pane).getByText('412,908')).toBeTruthy();
    expect(within(pane).getByText(/_id_/)).toBeTruthy();
    expect(container.querySelector('.command-palette-preview-code')?.textContent).toContain(
      'active: true'
    );
  });

  it('marks the search term inside the previewed code', () => {
    const { container } = render(<CommandPaletteView controller={makeController()} />);
    const marks = [...container.querySelectorAll('.command-palette-preview-mark')].map(
      (el) => el.textContent
    );
    expect(marks).toContain('users');
  });

  it('hides the pane when the preview is toggled off', () => {
    render(<CommandPaletteView controller={makeController({ isPreviewOpen: false })} />);
    expect(screen.queryByLabelText('Preview')).toBeNull();
  });

  it('names the preview chord in the footer only while there is a result to preview', () => {
    const { rerender } = render(<CommandPaletteView controller={makeController()} />);
    expect(screen.getByText('Ctrl+Y')).toBeTruthy();
    rerender(<CommandPaletteView controller={makeController({ hasResults: false })} />);
    expect(screen.queryByText('Ctrl+Y')).toBeNull();
  });

  it('shows the prefix chip while a mode is active', () => {
    render(<CommandPaletteView controller={makeController({ prefix: 'command' })} />);
    expect(screen.getByText('Commands')).toBeTruthy();
  });

  it('teaches the prefixes under the recents', () => {
    render(
      <CommandPaletteView
        controller={makeController({
          mode: 'recents',
          search: '',
          grouped: {},
          recents: [closedTab],
          hasResults: true
        })}
      />
    );
    expect(screen.getByText('run a command')).toBeTruthy();
    expect(screen.getByText('objects: collections')).toBeTruthy();
    expect(screen.getByText('locations: databases')).toBeTruthy();
  });

  it('draws the legend outside the scrolling list, so a short window cannot hide it', () => {
    render(
      <CommandPaletteView
        controller={makeController({
          mode: 'recents',
          search: '',
          grouped: {},
          recents: [closedTab],
          hasResults: true
        })}
      />
    );
    const legend = screen.getByTestId('command-palette-legend');
    const list = screen.getByTestId('command-palette-results');
    expect(list.contains(legend)).toBe(false);
    expect(list.parentElement?.contains(legend)).toBe(true);
    // The legend stays out of the keyboard order: cmdk counts only the items of its list.
    expect(legend.querySelector('[cmdk-item]')).toBeNull();
  });

  it('teaches them on an empty workspace too', () => {
    render(
      <CommandPaletteView
        controller={makeController({
          mode: 'recents',
          search: '',
          grouped: {},
          recents: [],
          hasResults: false
        })}
      />
    );
    expect(screen.getByText(/Nothing recent yet/)).toBeTruthy();
    expect(screen.getByText('run a command')).toBeTruthy();
  });

  describe('the modifier verbs, claimed on the input', () => {
    /**
     * They have to be claimed on the INPUT: cmdk's own Enter handler sits on the `Command` root
     * and does not look at modifiers, so a ⌘↵ that reached it would run the PRIMARY action. Each
     * case asserts propagation is stopped as well as the call, because that is the half that
     * keeps cmdk out of it.
     */
    const press = (init: Partial<KeyboardEventInit> & { key: string }) => {
      const input = screen.getByTestId('command-palette-input');
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      fireEvent(input, event);
      return event;
    };

    it('leaves the modifier verbs and Tab to the dispatcher, and keeps the focus in', () => {
      // `usePaletteKeys.ts` registers them as `palette` commands; the dispatcher runs them in the
      // capture phase. Here there is no dispatcher, so nothing runs them.
      const runAction = vi.fn();
      const togglePreview = vi.fn();
      const cycleCategory = vi.fn();
      render(
        <CommandPaletteView
          controller={makeController({ runAction, togglePreview, cycleCategory })}
        />
      );
      expect(screen.getByTestId('command-palette')).toHaveAttribute('data-kb-context', 'palette');

      press({ key: 'Enter', metaKey: true });
      press({ key: 'c', ctrlKey: true });
      press({ key: 'y', metaKey: true });
      const tab = press({ key: 'Tab' });

      expect(runAction).not.toHaveBeenCalled();
      expect(togglePreview).not.toHaveBeenCalled();
      expect(cycleCategory).not.toHaveBeenCalled();
      expect(tab.defaultPrevented).toBe(true);
    });

    it('closes on Escape, but not in the middle of an IME composition', () => {
      const handleClose = vi.fn();
      render(<CommandPaletteView controller={makeController({ handleClose })} />);

      press({ key: 'Escape', isComposing: true });
      expect(handleClose).not.toHaveBeenCalled();

      press({ key: 'Escape' });
      expect(handleClose).toHaveBeenCalledTimes(1);
    });

    /*
     * The palette can open over a modal. In the app the global `app.closeDialog` sees Escape
     * first and offers it to the open surfaces, newest first (`keybindings/escapeClaims.ts`), so
     * the open palette has to claim it, or the modal under it closes and the palette stays.
     */
    describe('the Escape claim', () => {
      afterEach(() => __resetEscapeClaimsForTest());
      const escapeKey = () => new KeyboardEvent('keydown', { key: 'Escape' });

      it('takes Escape and closes while open', () => {
        const handleClose = vi.fn();
        render(<CommandPaletteView controller={makeController({ handleClose })} />);

        let taken: EscapeClaimAnswer = false;
        act(() => {
          taken = runEscapeClaims(escapeKey());
        });

        expect(taken).toBe(true);
        expect(handleClose).toHaveBeenCalledOnce();
      });

      it('makes no claim while closed', () => {
        render(<CommandPaletteView controller={makeController({ isOpen: false })} />);

        expect(runEscapeClaims(escapeKey())).toBe(false);
      });
    });

    it('lets a plain Enter through to cmdk', () => {
      // Not stopped, not prevented here — cmdk's own root handler owns the primary action.
      const runAction = vi.fn();
      render(<CommandPaletteView controller={makeController({ runAction })} />);

      press({ key: 'Enter' });

      expect(runAction).not.toHaveBeenCalled();
    });
  });
});

describe('CommandPaletteView — the connection filter', () => {
  const choices = [
    { id: 'c1', name: 'Local' },
    { id: 'c2', name: 'Remote' }
  ];
  const openFilter = () =>
    fireEvent.click(screen.getByRole('combobox', { name: 'Connection filter' }));

  it('offers all connections, the current one and each one, and maps the choice', () => {
    const setConnectionFilter = vi.fn();
    render(
      <CommandPaletteView
        controller={makeController({
          setConnectionFilter,
          connectionChoices: choices,
          currentConnectionId: 'c2'
        })}
      />
    );

    openFilter();
    // The result rows are options too; the filter's are the ones cmdk did not draw.
    const filterOptions = screen
      .getAllByRole('option')
      .filter((option) => !option.hasAttribute('cmdk-item'));
    expect(filterOptions.map((o) => o.textContent)).toEqual([
      'All connections',
      'Current connection: Remote',
      'Local',
      'Remote'
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Current connection: Remote' }));
    expect(setConnectionFilter).toHaveBeenLastCalledWith('c2');

    openFilter();
    fireEvent.click(screen.getByRole('option', { name: 'Local' }));
    expect(setConnectionFilter).toHaveBeenLastCalledWith('c1');
  });

  it('goes back to all connections, offers no current choice without a connection, and names a removed one', () => {
    const setConnectionFilter = vi.fn();
    render(
      <CommandPaletteView
        controller={makeController({
          mode: 'recents',
          setConnectionFilter,
          connectionFilter: 'gone',
          connectionChoices: [
            ...choices,
            { id: 'gone', name: 'Unavailable connection', unavailable: true }
          ],
          currentConnectionId: null
        })}
      />
    );

    // A filter set in search mode stays on screen after the text is cleared.
    openFilter();
    expect(screen.queryByRole('option', { name: /Current connection/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Unavailable connection/ })).toHaveTextContent(
      'This connection was removed'
    );
    fireEvent.click(screen.getByRole('option', { name: 'All connections' }));
    expect(setConnectionFilter).toHaveBeenLastCalledWith(null);
  });

  it('shows no filter row in the recents with no filter set', () => {
    render(<CommandPaletteView controller={makeController({ mode: 'recents' })} />);
    expect(screen.queryByRole('combobox', { name: 'Connection filter' })).toBeNull();
  });
});

describe('CommandPaletteView — a lost selection and a cut preview', () => {
  const input = () => screen.getByTestId('command-palette-input');
  const key = (init: KeyboardEventInit & { key: string }) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    fireEvent(input(), event);
    return event;
  };

  it('keeps cmdk’s own pick away from the selection when the chosen row leaves', () => {
    const setSelected = vi.fn();
    const handleSelect = vi.fn();
    const view = render(
      <CommandPaletteView controller={makeController({ setSelected, handleSelect })} />
    );

    // A background change removes the chosen open tab; the collection stays.
    view.rerender(
      <CommandPaletteView
        controller={makeController({
          setSelected,
          handleSelect,
          grouped: { collection: [collection] },
          selectedId: null,
          selectionLost: true
        })}
      />
    );

    expect(setSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId('command-palette-result-collection:c1:shop:users')).toHaveAttribute(
      'aria-selected',
      'false'
    );
    key({ key: 'Enter' });
    expect(handleSelect).not.toHaveBeenCalled();
  });

  it('runs the controller’s row on Enter, and nothing on a modified Enter no command took', () => {
    const handleSelect = vi.fn();
    const runAction = vi.fn();
    render(<CommandPaletteView controller={makeController({ handleSelect, runAction })} />);

    const modified = key({ key: 'Enter', ctrlKey: true });
    key({ key: 'Enter', shiftKey: true });
    key({ key: 'Enter', altKey: true });
    expect(handleSelect).not.toHaveBeenCalled();
    expect(runAction).not.toHaveBeenCalled();
    expect(modified.defaultPrevented).toBe(true);

    key({ key: 'Enter' });
    expect(handleSelect).toHaveBeenCalledExactlyOnceWith('openTab:ot1');
  });

  it('passes on an arrow key and a hover, and not cmdk’s pick on mount', async () => {
    const setSelected = vi.fn();
    const view = render(
      <CommandPaletteView
        controller={makeController({ search: '', selectedId: null, setSelected })}
      />
    );
    expect(setSelected).not.toHaveBeenCalled();
    view.unmount();

    render(<CommandPaletteView controller={makeController({ setSelected })} />);
    key({ key: 'ArrowDown' });
    expect(setSelected).toHaveBeenLastCalledWith('collection:c1:shop:users');
    // The key's mark ends with its event; the hover is an event of its own.
    await Promise.resolve();

    fireEvent.pointerMove(screen.getByTestId('command-palette-result-openTab:ot1'));
    expect(setSelected).toHaveBeenLastCalledWith('openTab:ot1');
  });

  it('says when the preview shows only the start of the code', () => {
    const cut = render(
      <CommandPaletteView
        controller={makeController({
          preview: { ...PREVIEW, code: { text: 'db.a', language: 'javascript', truncated: true } }
        })}
      />
    );
    expect(screen.getByTestId('command-palette-preview-cut')).toHaveTextContent(
      'Only the start is shown. Copy takes the full text.'
    );
    cut.unmount();

    render(<CommandPaletteView controller={makeController()} />);
    expect(screen.queryByTestId('command-palette-preview-cut')).toBeNull();
  });
});

describe('CommandPaletteView — cached SQL objects', () => {
  const routine: ScoredResult = {
    result: {
      id: 'object:postgresql:pg1:k',
      kind: 'sqlObject',
      category: 'collection',
      connectionId: 'pg1',
      connectionName: 'Analytics',
      dbName: 'shop',
      schemaName: 'sales',
      label: 'total(integer)',
      providerId: 'postgresql',
      object: {
        providerId: 'postgresql',
        kind: 'function',
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'function',
          database: 'shop',
          schema: 'sales',
          name: 'total',
          inputTypes: []
        },
        locatorKey: 'k',
        signature: 'integer',
        coverage: 'complete',
        cachedAt: 1,
        availability: 'available'
      }
    },
    score: 20,
    titlePositions: [],
    snippet: null,
    matchedIn: 'title'
  };

  it('offers the type filter when there are two engines, and maps the choice', () => {
    const setTypeFilter = vi.fn();
    render(
      <CommandPaletteView
        controller={makeController({ setTypeFilter, typeChoices: ['mongodb', 'postgresql'] })}
      />
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Database type filter' }));
    const options = screen
      .getAllByRole('option')
      .filter((option) => !option.hasAttribute('cmdk-item'))
      .map((option) => option.textContent);
    expect(options).toEqual(['All types', 'MongoDB', 'PostgreSQL']);
    fireEvent.click(screen.getByRole('option', { name: 'PostgreSQL' }));
    expect(setTypeFilter).toHaveBeenLastCalledWith('postgresql');
  });

  it('has no type filter with one engine', () => {
    render(<CommandPaletteView controller={makeController()} />);
    expect(screen.queryByRole('combobox', { name: 'Database type filter' })).toBeNull();
    expect(screen.getByTestId('command-palette').textContent).not.toContain('Alt+T');
  });

  it("names the type filter's key in the footer, and keeps a SQL keyword's case", () => {
    const { container } = render(
      <CommandPaletteView
        controller={makeController({
          typeChoices: ['mongodb', 'postgresql'],
          actions: [
            { id: 'primary', keys: 'Enter', label: 'Open Browse' },
            { id: 'secondary', keys: 'Ctrl+Enter', label: 'Open SELECT draft' }
          ]
        })}
      />
    );
    const hints = container.querySelector('.command-palette-hints')?.textContent ?? '';
    expect(hints).toContain('Enter open Browse');
    expect(hints).toContain('Ctrl+Enter open SELECT draft');
    expect(hints).toContain('Alt+T type');
  });

  it('says what the search covers above the list, and Open catalog shows the profile', () => {
    const openCatalog = vi.fn();
    render(
      <CommandPaletteView
        controller={makeController({
          openCatalog,
          coverageNote: { text: 'Search covers cached items.', openCatalogFor: 'pg1' }
        })}
      />
    );
    expect(screen.getByTestId('command-palette-coverage-note')).toHaveTextContent(
      'Search covers cached items.'
    );
    // One live region outside the list carries the text; the note itself is not a live region.
    expect(screen.getByTestId('command-palette-note-announcer')).toHaveTextContent(
      'Search covers cached items.'
    );
    expect(screen.getByTestId('command-palette-coverage-note').getAttribute('role')).toBeNull();
    // The button names its key, because Tab cycles the categories and never reaches it.
    expect(screen.getByTestId('command-palette-open-catalog')).toHaveTextContent(
      'Open catalogCtrl+O'
    );
    fireEvent.click(screen.getByTestId('command-palette-open-catalog'));
    expect(openCatalog).toHaveBeenCalledWith('pg1');
  });

  it("gives the list's text when nothing matches, with Retry after a failed read", () => {
    const retryIndex = vi.fn();
    render(
      <CommandPaletteView
        controller={makeController({
          hasResults: false,
          grouped: {},
          retryIndex,
          emptyNote: { text: 'Could not read the cached objects.', retry: true }
        })}
      />
    );
    expect(screen.getByTestId('command-palette-empty')).toHaveTextContent(
      'Could not read the cached objects.'
    );
    // Outside cmdk's listbox, where a button is no valid child.
    const list = screen.getByTestId('command-palette-results');
    expect(list.contains(screen.getByTestId('command-palette-retry-index'))).toBe(false);
    expect(list.hidden).toBe(true);
    fireEvent.click(screen.getByTestId('command-palette-retry-index'));
    expect(retryIndex).toHaveBeenCalledOnce();
  });

  it("draws an object row's kind once, as its icon with the kind as the icon's title", () => {
    render(
      <CommandPaletteView
        controller={makeController({
          grouped: { collection: [routine] },
          groupOrder: ['collection'],
          selectedId: routine.result.id
        })}
      />
    );
    const row = screen.getByTestId(`command-palette-result-${routine.result.id}`);
    expect(row).toHaveTextContent('total(integer)');
    expect(row.querySelector('.command-palette-item-tag')).toBeNull();
    expect(row.querySelector('.command-palette-item-icon title')?.textContent).toBe('function');
    // Not hover-only: the kind is in the row's accessible name.
    expect(row.querySelector('.command-palette-item-title .sr-only')?.textContent).toBe(
      ', function'
    );
    expect(row.querySelector('.command-palette-item-icon svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    // With no connection colour the icon is neutral, not a status colour for its kind.
    expect(row.querySelector('.command-palette-item-icon svg')?.getAttribute('style')).toContain(
      'var(--color-foreground-tertiary)'
    );
  });

  it('tags the kind where the icons in the list do not tell it apart', () => {
    const base = routine.result as SqlObjectCandidate;
    const procedure: ScoredResult = {
      ...routine,
      result: {
        ...base,
        id: 'object:postgresql:pg1:p',
        label: 'refund(integer)',
        object: { ...base.object, kind: 'procedure' }
      }
    };
    const table: ScoredResult = {
      ...routine,
      result: {
        ...base,
        id: 'object:postgresql:pg1:t',
        label: 'orders',
        object: { ...base.object, kind: 'table' }
      }
    };
    const tagsOf = (id: string) =>
      [
        ...screen
          .getByTestId(`command-palette-result-${id}`)
          .querySelectorAll('.command-palette-item-tag')
      ].map((tag) => tag.textContent);
    const { unmount } = render(
      <CommandPaletteView
        controller={makeController({
          grouped: { collection: [routine, procedure, table] },
          groupOrder: ['collection']
        })}
      />
    );
    // A function beside a procedure: both tagged, and the word is not said twice.
    expect(tagsOf(routine.result.id)).toEqual(['function']);
    expect(tagsOf(procedure.result.id)).toEqual(['procedure']);
    expect(
      screen
        .getByTestId(`command-palette-result-${routine.result.id}`)
        .querySelector('.command-palette-item-title .sr-only')
    ).toBeNull();
    // A table with no MongoDB collection in the list: its icon is the only one of its kind.
    expect(tagsOf(table.result.id)).toEqual([]);
    unmount();
    // A table beside a MongoDB collection, which shares its icon: the table is tagged.
    render(
      <CommandPaletteView
        controller={makeController({
          grouped: { collection: [table, collection] },
          groupOrder: ['collection']
        })}
      />
    );
    expect(tagsOf(table.result.id)).toEqual(['table']);
    expect(tagsOf(collection.result.id)).not.toContain('collection');
  });

  it("draws a pinned Redis key with the tree's key icon, not the table icon", () => {
    const key: ScoredResult = {
      result: {
        id: 'redisKey:pin1',
        kind: 'redisKey',
        category: 'collection',
        connectionId: 'rd1',
        connectionName: 'Cache',
        dbName: 'db0',
        label: 'user:1',
        providerId: 'redis',
        isPinned: true,
        key: { database: 0, base64: 'dXNlcjox' }
      },
      score: 20,
      titlePositions: [],
      snippet: null,
      matchedIn: 'title'
    };
    const table: ScoredResult = {
      ...key,
      result: {
        id: 'collection:pg1:a',
        kind: 'mongoCollection',
        category: 'collection',
        connectionId: 'rd1',
        connectionName: 'Cache',
        label: 'user:1',
        dbName: 'db0',
        collectionName: 'user:1'
      }
    };
    render(
      <CommandPaletteView
        controller={makeController({
          grouped: { collection: [key, table] },
          groupOrder: ['collection'],
          selectedId: key.result.id
        })}
      />
    );
    const iconOf = (id: string) =>
      screen
        .getByTestId(`command-palette-result-${id}`)
        .querySelector('.command-palette-item-icon svg')
        ?.innerHTML.replace(/<title>[^<]*<\/title>/, '');
    // The pin star is neutral: colour in a row means the connection.
    const star = screen
      .getByTestId(`command-palette-result-${key.result.id}`)
      .querySelector('.command-palette-item-badge svg') as SVGElement | null;
    expect(star?.style.color).toBe('var(--color-foreground-tertiary)');
    // The key's icon names its kind too.
    expect(
      screen
        .getByTestId(`command-palette-result-${key.result.id}`)
        .querySelector('.command-palette-item-icon title')?.textContent
    ).toBe('key');
    expect(iconOf(key.result.id)).toBe(
      renderToStaticMarkup(<MdVpnKey />).replace(/^<svg[^>]*>|<\/svg>$/g, '')
    );
    expect(iconOf(key.result.id)).not.toBe(iconOf(table.result.id));
  });

  it('runs no row on an Enter that ends an IME composition', () => {
    const handleSelect = vi.fn();
    render(<CommandPaletteView controller={makeController({ handleSelect })} />);
    const input = screen.getByTestId('command-palette-input');
    fireEvent(
      input,
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'Enter',
        isComposing: true
      })
    );
    fireEvent(
      input,
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', keyCode: 229 })
    );
    expect(handleSelect).not.toHaveBeenCalled();
    fireEvent(
      input,
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
    );
    expect(handleSelect).toHaveBeenCalledOnce();
  });
});

describe('CommandPaletteView — the object preview', () => {
  it('draws the cache lines as prose, and gives a cut line its full text', () => {
    const { container } = render(
      <CommandPaletteView
        controller={makeController({
          preview: {
            title: 'orders',
            badge: 'table',
            subtitle: 'Analytics › shop › sales › orders',
            stats: [{ label: 'Rows (estimate)', value: '48.2K' }],
            sections: [
              { label: 'Arguments', lines: ['order_id integer'] },
              {
                label: 'Cache',
                lines: ['Cached 3 min ago', 'The cached list of this schema is complete.'],
                prose: true
              }
            ]
          }
        })}
      />
    );
    const lists = container.querySelectorAll('.command-palette-preview-lines');
    expect(lists[0]?.classList.contains('command-palette-preview-lines--prose')).toBe(false);
    expect(lists[1]?.classList.contains('command-palette-preview-lines--prose')).toBe(true);
    expect(lists[0]?.querySelector('.command-palette-preview-line')?.getAttribute('title')).toBe(
      'order_id integer'
    );
    // One stat is one tile; the CSS gives a lone last tile the whole row.
    expect(container.querySelectorAll('.command-palette-preview-stat')).toHaveLength(1);
  });
});
