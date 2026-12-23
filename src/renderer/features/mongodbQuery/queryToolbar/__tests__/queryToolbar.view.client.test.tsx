import type { QueryToolbarController } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface DropdownProbeProps {
  options: Array<{ value: string; label: string }>;
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  'data-testid'?: string;
}

interface DateHelperProbeProps {
  api: unknown;
}

const mocks = vi.hoisted(() => ({
  dropdowns: [] as DropdownProbeProps[],
  dateHelperProps: null as DateHelperProbeProps | null
}));

vi.mock('@renderer/components/dropdown', () => ({
  Dropdown: (props: DropdownProbeProps) => {
    mocks.dropdowns.push(props);
    return React.createElement(
      'button',
      {
        type: 'button',
        'data-testid': props['data-testid'] ?? `dropdown-${props.placeholder}`,
        disabled: props.disabled,
        onClick: () => props.onChange?.(props.options.at(-1)?.value ?? '')
      },
      props.placeholder
    );
  }
}));

vi.mock('@renderer/features/mongodbQuery/queryToolbar/dateHelper', () => ({
  DateHelper: (props: DateHelperProbeProps) => {
    mocks.dateHelperProps = props;
    return React.createElement('div', { 'data-testid': 'date-helper' });
  }
}));

import { QueryToolbarView } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view';

function makeOptions(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    value: `${prefix}-${index + 1}`,
    label: `${prefix} ${index + 1}`
  }));
}

function makeController(overrides: Partial<QueryToolbarController> = {}): QueryToolbarController {
  return {
    toolbarRef: vi.fn(),
    hideLabels: false,
    hideDropdownIcons: false,
    hideDateHelper: false,
    dateHelperApi: { id: 'date-helper' } as never,
    hideSelectors: false,
    isExecuting: false,
    isExplaining: false,
    isStopPending: false,
    isExecuteDisabled: false,
    isExplainDisabled: false,
    onExecute: vi.fn(),
    onStop: vi.fn(),
    onExplain: vi.fn(),
    connectionOptions: makeOptions('connection', 6),
    databaseOptions: makeOptions('database', 6),
    replicaOptions: [
      { value: 'primary', label: 'Primary' },
      { value: 'secondary', label: 'Secondary' }
    ],
    onConnectionChange: vi.fn(),
    onDatabaseChange: vi.fn(),
    onReadPreferenceChange: vi.fn(),
    isTargetChangePending: false,
    isReadPreferencePending: false,
    hasReplicaSet: false,
    readPreference: 'primary',
    editorMode: 'code',
    onEditorModeSelect: vi.fn(),
    favoriteId: undefined,
    hasCode: true,
    onSaveFavorite: vi.fn(),
    onUpdateFavorite: vi.fn(),
    onRemoveFavorite: vi.fn(),
    isSavingFavorite: false,
    isSyncingFavorite: false,
    isRemovingFavorite: false,
    toolbarVisible: {
      explain: true,
      selectors: true,
      dateHelper: true,
      builder: true,
      favorites: true
    },
    showExecuteDivider: true,
    showBuilderFavoritesDivider: true,
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dropdowns = [];
  mocks.dateHelperProps = null;
});

describe('QueryToolbarView', () => {
  it('wires the complete idle toolbar and responsive child props', () => {
    const controller = makeController();
    render(
      <QueryToolbarView
        controller={controller}
        connectionId="connection-1"
        dbName="database-1"
        className="compact-toolbar"
      />
    );

    const toolbar = screen.getByTestId('query-toolbar');
    expect(toolbar).toHaveClass('compact-toolbar');
    expect(controller.toolbarRef).toHaveBeenCalledWith(toolbar);
    expect(screen.getByTestId('date-helper')).toBeInTheDocument();
    expect(mocks.dateHelperProps).toEqual({ api: controller.dateHelperApi });
    expect(mocks.dropdowns).toHaveLength(2);
    expect(mocks.dropdowns[0]).toMatchObject({
      value: 'connection-1',
      placeholder: 'Connection',
      searchable: true,
      disabled: false
    });
    expect(mocks.dropdowns[1]).toMatchObject({
      value: 'database-1',
      placeholder: 'Database',
      searchable: true,
      disabled: false
    });
    expect(toolbar.querySelectorAll('.toolbar-divider')).toHaveLength(2);

    const run = screen.getByTestId('query-run-btn');
    fireEvent.mouseEnter(run);
    fireEvent.mouseLeave(run);
    fireEvent.click(run);
    const explain = screen.getByTestId('query-explain-btn');
    fireEvent.mouseEnter(explain);
    fireEvent.mouseLeave(explain);
    fireEvent.click(explain);
    const builder = screen.getByTestId('query-mode-builder');
    fireEvent.mouseEnter(builder);
    fireEvent.mouseLeave(builder);
    fireEvent.click(builder);
    const favorite = screen.getByTestId('query-favorite-btn');
    fireEvent.mouseEnter(favorite);
    fireEvent.mouseLeave(favorite);
    fireEvent.click(favorite);
    fireEvent.click(screen.getByTestId('query-connection-selector'));
    fireEvent.click(screen.getByTestId('query-database-selector'));

    expect(controller.onExecute).toHaveBeenCalledOnce();
    expect(controller.onExplain).toHaveBeenCalledOnce();
    expect(controller.onEditorModeSelect).toHaveBeenCalledWith('builder');
    expect(controller.onSaveFavorite).toHaveBeenCalledOnce();
    expect(controller.onConnectionChange).toHaveBeenCalledWith('connection-6');
    expect(controller.onDatabaseChange).toHaveBeenCalledWith('database-6');
  });

  it('renders execution, explanation, replica, builder, and favorite pending states', () => {
    const controller = makeController({
      isExecuting: true,
      isExplaining: true,
      isExplainDisabled: true,
      hasReplicaSet: true,
      editorMode: 'builder',
      favoriteId: 'favorite-1',
      isSyncingFavorite: true,
      isRemovingFavorite: true,
      hideLabels: true
    });
    render(
      <QueryToolbarView controller={controller} connectionId="connection-1" dbName="database-1" />
    );

    expect(screen.queryByTestId('query-run-btn')).not.toBeInTheDocument();
    const stop = screen.getByTestId('query-stop-btn');
    fireEvent.mouseEnter(stop);
    fireEvent.mouseLeave(stop);
    fireEvent.click(stop);
    expect(controller.onStop).toHaveBeenCalledOnce();
    expect(screen.getByTestId('query-explain-btn').querySelector('.animate-spin')).not.toBeNull();
    // One toggle, lit and pressed while the builder is open. At this width its label hides and
    // the button keeps its name.
    const builderToggle = screen.getByTestId('query-mode-builder');
    expect(builderToggle).toHaveAttribute('aria-pressed', 'true');
    expect(builderToggle).toHaveAccessibleName('Aggregation builder');
    expect(builderToggle).toHaveAttribute('title', 'Close the aggregation builder');
    expect(screen.queryByText('Builder')).not.toBeInTheDocument();
    expect(screen.getByTestId('query-connection-selector')).toBeDisabled();
    expect(screen.getByTestId('query-database-selector')).toBeDisabled();
    expect(screen.getByTestId('dropdown-Primary')).toBeDisabled();
    expect(screen.getByTestId('query-favorite-remove-btn')).toBeDisabled();
    expect(screen.getByTestId('query-favorite-sync-btn')).toBeDisabled();
    fireEvent.mouseEnter(screen.getByTestId('query-explain-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-explain-btn'));
    fireEvent.mouseEnter(screen.getByTestId('query-favorite-remove-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-favorite-remove-btn'));
    fireEvent.mouseEnter(screen.getByTestId('query-favorite-sync-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-favorite-sync-btn'));

    fireEvent.click(builderToggle);
    expect(controller.onEditorModeSelect).toHaveBeenCalledWith('code');
  });

  it('wires existing-favorite actions and independent selector pending states', () => {
    const controller = makeController({ favoriteId: 'favorite-1', hasReplicaSet: true });
    const { rerender } = render(
      <QueryToolbarView controller={controller} connectionId="connection-1" dbName="database-1" />
    );

    const remove = screen.getByTestId('query-favorite-remove-btn');
    const sync = screen.getByTestId('query-favorite-sync-btn');
    fireEvent.mouseEnter(remove);
    fireEvent.mouseLeave(remove);
    fireEvent.click(remove);
    fireEvent.mouseEnter(sync);
    fireEvent.mouseLeave(sync);
    fireEvent.click(sync);
    fireEvent.click(screen.getByTestId('dropdown-Primary'));
    expect(controller.onRemoveFavorite).toHaveBeenCalledOnce();
    expect(controller.onUpdateFavorite).toHaveBeenCalledOnce();
    expect(controller.onReadPreferenceChange).toHaveBeenCalledWith('secondary');

    const pendingController = makeController({
      favoriteId: 'favorite-1',
      isRemovingFavorite: true,
      isSyncingFavorite: true,
      isTargetChangePending: true,
      isReadPreferencePending: true,
      hasReplicaSet: true,
      editorMode: 'builder',
      databaseOptions: [{ value: 'database-1', label: 'database 1' }]
    });
    rerender(
      <QueryToolbarView
        controller={pendingController}
        connectionId="connection-1"
        dbName="database-1"
      />
    );
    // The selectors stay live across their OWN write: disabling them for that round-trip is
    // what made the toolbar blink on every connection change (the execute path waits for the
    // write instead). They are still disabled while a query RUNS — the `isExecuting` case above.
    expect(screen.getByTestId('query-connection-selector')).not.toBeDisabled();
    expect(screen.getByTestId('query-database-selector')).not.toBeDisabled();
    expect(screen.getByTestId('dropdown-Primary')).not.toBeDisabled();
    expect(screen.getByTestId('query-favorite-remove-btn')).toBeDisabled();
    expect(screen.getByTestId('query-favorite-sync-btn')).toBeDisabled();
    // With the builder open and labels shown, the toggle still reads "Builder": its label
    // never changes with the mode, only its pressed state does.
    expect(screen.getByTestId('query-mode-builder')).toHaveTextContent('Builder');
    expect(screen.getByTestId('query-mode-builder')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.mouseEnter(screen.getByTestId('query-mode-builder'));
    fireEvent.mouseLeave(screen.getByTestId('query-mode-builder'));
    fireEvent.mouseEnter(screen.getByTestId('query-favorite-remove-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-favorite-remove-btn'));
    fireEvent.mouseEnter(screen.getByTestId('query-favorite-sync-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-favorite-sync-btn'));
  });

  it('locks favorite saves for every invalid or pending condition', () => {
    const { rerender } = render(
      <QueryToolbarView
        controller={makeController({
          isSavingFavorite: true,
          isExecuteDisabled: true,
          isExplainDisabled: true
        })}
        connectionId="connection-1"
        dbName="database-1"
      />
    );
    expect(screen.getByTestId('query-favorite-btn')).toBeDisabled();
    fireEvent.mouseEnter(screen.getByTestId('query-run-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-run-btn'));
    fireEvent.mouseEnter(screen.getByTestId('query-explain-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-explain-btn'));
    fireEvent.mouseEnter(screen.getByTestId('query-favorite-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-favorite-btn'));

    rerender(
      <QueryToolbarView
        controller={makeController({ hasCode: false })}
        connectionId="connection-1"
        dbName="database-1"
      />
    );
    expect(screen.getByTestId('query-favorite-btn')).toBeDisabled();

    rerender(
      <QueryToolbarView
        controller={makeController({ isExecuting: true, isStopPending: true })}
        connectionId="connection-1"
        dbName="database-1"
      />
    );
    expect(screen.getByTestId('query-favorite-btn')).toBeDisabled();
    fireEvent.mouseEnter(screen.getByTestId('query-stop-btn'));
    fireEvent.mouseLeave(screen.getByTestId('query-stop-btn'));
  });

  it('honors debloater and responsive visibility gates', () => {
    const controller = makeController({
      hideSelectors: true,
      hideDateHelper: true,
      showExecuteDivider: false,
      showBuilderFavoritesDivider: false,
      toolbarVisible: {
        explain: false,
        selectors: true,
        dateHelper: true,
        builder: false,
        favorites: false
      }
    });
    const { container } = render(
      <QueryToolbarView controller={controller} connectionId="connection-1" dbName="database-1" />
    );

    expect(screen.queryByTestId('query-explain-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('query-connection-selector')).not.toBeInTheDocument();
    expect(screen.queryByTestId('date-helper')).not.toBeInTheDocument();
    expect(screen.queryByTestId('query-mode-builder')).not.toBeInTheDocument();
    expect(screen.queryByTestId('query-favorite-btn')).not.toBeInTheDocument();
    expect(container.querySelector('.toolbar-divider')).not.toBeInTheDocument();
  });

  it('paints Run with the action fill, as every other primary button is', () => {
    // `primary` and `action` are two tokens. Sandstone gives them different values, so Run on
    // `bg-primary` would be a different colour from every `Button` primary in the app, and
    // `themeContrast.client.test.ts` gates `actionText` on `action`, not on `primary`.
    render(
      <QueryToolbarView controller={makeController()} connectionId="connection-1" dbName="db" />
    );

    const run = screen.getByTestId('query-run-btn');
    expect(run).toHaveClass('bg-action', 'text-action-text', 'enabled:hover:bg-secondary');
    expect(run).not.toHaveClass('bg-primary');
  });

  describe('a greyed Run says why', () => {
    const WHY = 'The editor holds no code';

    it('names the button by its label, and gives the reason as the title and the description', () => {
      render(
        <QueryToolbarView
          controller={makeController({
            isExecuteDisabled: true,
            runTitle: WHY,
            runLabel: 'Run selection'
          })}
          connectionId="connection-1"
          dbName="db"
        />
      );
      const run = screen.getByTestId('query-run-btn');
      expect(run).toBeDisabled();
      expect(run).toHaveAttribute('aria-label', 'Run selection');
      expect(run).toHaveAttribute('title', WHY);
      expect(screen.getByRole('button', { name: 'Run selection' })).toBe(run);
      expect(run).toHaveAccessibleDescription(WHY);
    });

    it('has no description while Run is on, and keeps its short name', () => {
      render(
        <QueryToolbarView
          controller={makeController({ runTitle: 'Run the query' })}
          connectionId="connection-1"
          dbName="db"
        />
      );
      const run = screen.getByTestId('query-run-btn');
      expect(run).toHaveAttribute('aria-label', 'Run');
      expect(run).toHaveAttribute('title', 'Run the query');
      expect(run).not.toHaveAttribute('aria-describedby');
      expect(document.querySelector('.sr-only')).toBeNull();
    });
  });
});
