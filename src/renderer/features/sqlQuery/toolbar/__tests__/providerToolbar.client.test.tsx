import { createEmitter, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  UNDER_REVIEW_RUN_HINT,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { RUN_MENU_TEXT } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbarRunMenu';
import type { RunPhase } from '@renderer/features/sqlQuery/providerQuery.controller';
import { createProviderToolbar } from '@renderer/features/sqlQuery/toolbar/providerQuery.toolbar';
import { ProviderQueryToolbar } from '@renderer/features/sqlQuery/toolbar/providerToolbar';
import {
  EXPLAIN_RUNS_TITLE,
  EXPLAIN_TITLE
} from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { EXPLAIN_MENU_TEXT } from '@renderer/workspace/providers/sql/sqlExplainMenu';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import type { SqlExplainRequest, SqlExplainSupport } from '@shared/providers/sql/sqlExplain';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * A draft's toolbar is MongoDB's query toolbar over the draft: the same Run, Stop and Explain
 * buttons and dropdowns, a schema dropdown, the selectors off while a run is on, no save state, and
 * no toolbar for a draft that cannot run.
 */

const member = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/hooks/useTabMember', () => ({ useTabMember: () => member.api }));

const request = (text: string, schema: string | null = null): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema,
  text,
  parameters: []
});

function setup(
  options: {
    explain?: boolean;
    text?: string;
    schema?: string | null;
    scripts?: boolean;
    transactions?: boolean;
    sessions?: boolean;
    manual?: boolean;
    providerId?: string;
    /** The draft's connection: its Explain menu needs one. */
    connectionId?: string;
    /** What `providerTabs.explainSupport` answers. */
    support?: SqlExplainSupport;
    /** The connection's saved Explain choice. */
    savedExplain?: SqlExplainRequest | null;
  } = {}
) {
  /** The choices the menu saved. */
  const savedChoices: SqlExplainRequest[] = [];
  const phase = signal<RunPhase>('idle');
  const hasSelection = signal(false);
  const runLabel = signal('Run');
  const req = signal<SqlRequest | null>(request(options.text ?? 'SELECT 1', options.schema));
  const record = signal<unknown>({
    id: 't1',
    type: 'provider-query',
    ...(options.providerId ? { providerId: options.providerId } : {})
  });
  const connectionGone = signal(false);
  // An assistant's query waiting for review.
  const underReview = signal(false);
  const onError = signal<'stop' | 'continue'>('stop');
  const sessionOpen = signal(false);
  const sessionBusy = signal(false);
  const sessionWrote = signal(false);
  const manual = signal(options.manual ?? false);
  const c = createTestController(
    defineController((ctx) =>
      createProviderToolbar(ctx, {
        phase,
        hasSelection,
        runLabel,
        request: req,
        connections: signal([
          { value: 'pg1', label: 'Analytics', color: '#123456' },
          { value: 'pg2', label: 'Reporting' }
        ]),
        databases: signal(['shop', 'archive']),
        schemas: signal(['public', 'sales']),
        tabId: 't1',
        favoriteId: signal<string | undefined>(undefined),
        title: signal('Draft'),
        underReview,
        scripts: signal(options.scripts ?? true),
        ...(options.providerId
          ? { providerId: signal<string | undefined>(options.providerId) }
          : {}),
        ...(options.connectionId
          ? { connectionId: signal<string | undefined>(options.connectionId) }
          : {})
      })
    ),
    {
      props: undefined as never,
      deps: {
        trpc: {
          uiState: {
            getProviderState: {
              query: async () => ({
                tree: DEFAULT_POSTGRESQL_TREE,
                navigation: null,
                explain: options.savedExplain ?? null
              })
            },
            setProviderExplain: {
              mutate: async (vars: { explain: SqlExplainRequest }) => {
                savedChoices.push(vars.explain);
              }
            }
          },
          providerTabs: {
            explainSupport: { query: async () => options.support ?? { serverVersion: null } }
          }
        },
        toast: { error: vi.fn() },
        events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
        features: {
          isVisible: (id: string) => id !== 'editor.explain' || options.explain !== false
        }
      } as never
    }
  );
  const api = {
    toolbar: c.api,
    record,
    connectionGone,
    connectionId: signal('pg1'),
    request: req,
    run: vi.fn(),
    stop: vi.fn(),
    explain: vi.fn(),
    setConnection: vi.fn(),
    setDatabase: vi.fn(),
    setSchema: vi.fn(),
    // Run all and its On error choice.
    script: {
      onError,
      run: vi.fn(async () => 'ran'),
      setOnError: vi.fn((next: 'stop' | 'continue') => onError.set(next))
    },
    // The commit mode and the open transaction: off unless the engine has one.
    session: {
      available: signal(options.sessions ?? false),
      open: sessionOpen,
      busy: sessionBusy,
      pending: signal(false),
      manual,
      setManual: vi.fn((next: boolean) => manual.set(next)),
      wrote: sessionWrote,
      affectedRows: signal('3'),
      commit: vi.fn(async () => sessionOpen.set(false)),
      rollback: vi.fn(async () => sessionOpen.set(false))
    }
  };
  member.api = api;
  return {
    api,
    phase,
    hasSelection,
    runLabel,
    record,
    connectionGone,
    underReview,
    c,
    sessionBusy,
    sessionOpen,
    sessionWrote,
    savedChoices
  };
}

const trigger = (testId: string) => screen.getByTestId(testId).querySelector('button')!;

describe("a draft's toolbar is MongoDB's", () => {
  it('Run is `Run`, and its title names what runs; Explain runs Explain; no save state', () => {
    const { api, hasSelection } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-toolbar')).toBeInTheDocument();
    const run = screen.getByTestId('query-run-btn');
    expect(run).toHaveTextContent('Run');
    expect(run).toHaveAttribute('title', 'Run the statement at the cursor');
    fireEvent.click(run);
    expect(api.run).toHaveBeenCalled();
    // Explain's title is the draft's, not MongoDB's `.explain()` text.
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute(
      'title',
      'Show the plan of the statement without running it'
    );
    fireEvent.click(screen.getByTestId('query-explain-btn'));
    expect(api.explain).toHaveBeenCalled();
    act(() => hasSelection.set(true));
    expect(screen.getByTestId('query-run-btn')).toHaveAttribute('title', 'Run the selection');
    // No save state text, and none of MongoDB's own parts.
    expect(screen.queryByTestId('draft-state')).toBeNull();
    expect(screen.queryByTestId('query-mode-builder')).toBeNull();
    // The favorite control is MongoDB's.
    expect(screen.getByTestId('query-favorite-btn')).toBeInTheDocument();
  });

  it('Run says what a click runs when the text has a choice', () => {
    const { runLabel } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-run-btn')).toHaveTextContent(/^Run$/);
    act(() => runLabel.set('Run statement'));
    expect(screen.getByTestId('query-run-btn')).toHaveTextContent('Run statement');
    act(() => runLabel.set('Run selection'));
    expect(screen.getByTestId('query-run-btn')).toHaveTextContent('Run selection');
  });

  it('a run shows Stop; a Stop on the wire disables it; the selectors are off while it runs', () => {
    const { api, phase } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    act(() => phase.set('running'));
    expect(screen.queryByTestId('query-run-btn')).toBeNull();
    expect(screen.getByTestId('query-explain-btn')).toBeDisabled();
    for (const id of [
      'query-connection-selector',
      'query-database-selector',
      'query-schema-selector'
    ]) {
      expect(trigger(id)).toBeDisabled();
    }
    fireEvent.click(screen.getByTestId('query-stop-btn'));
    expect(api.stop).toHaveBeenCalled();
    act(() => phase.set('stopping'));
    expect(screen.getByTestId('query-stop-btn')).toBeDisabled();
  });

  it('while the COMMIT is out the Stop button says Committing and is off', () => {
    const { phase } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    act(() => phase.set('running'));
    expect(screen.getByTestId('query-stop-btn')).toHaveTextContent('Stop');
    act(() => phase.set('committing'));
    expect(screen.getByTestId('query-stop-btn')).toHaveTextContent('Committing');
    expect(screen.getByTestId('query-stop-btn')).toBeDisabled();
  });

  it('an empty text does not run; the feature flag hides Explain', () => {
    setup({ text: '   ' });
    const { unmount } = render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-run-btn')).toBeDisabled();
    expect(screen.getByTestId('query-explain-btn')).toBeDisabled();
    unmount();
    setup({ explain: false });
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('query-explain-btn')).toBeNull();
  });

  it('the dropdowns send a move, a database and a schema; the search path is `null`', async () => {
    const { api } = setup({ schema: 'sales' });
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(trigger('query-connection-selector')).toHaveTextContent('Analytics');
    expect(trigger('query-database-selector')).toHaveTextContent('shop');
    expect(trigger('query-schema-selector')).toHaveTextContent('sales');
    fireEvent.click(trigger('query-connection-selector'));
    fireEvent.click(screen.getByText('Reporting'));
    expect(api.setConnection).toHaveBeenCalledWith('pg2');
    fireEvent.click(trigger('query-database-selector'));
    fireEvent.click(screen.getByText('archive'));
    expect(api.setDatabase).toHaveBeenCalledWith('archive');
    fireEvent.click(trigger('query-schema-selector'));
    fireEvent.click(screen.getByText('public'));
    expect(api.setSchema).toHaveBeenLastCalledWith('public');
    fireEvent.click(trigger('query-schema-selector'));
    fireEvent.click(screen.getByText('Default search path'));
    expect(api.setSchema).toHaveBeenLastCalledWith(null);
  });

  it('no toolbar while the draft loads or is unavailable; a gone connection keeps it', () => {
    const { record, connectionGone } = setup();
    const view = render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-toolbar')).toBeInTheDocument();
    act(() => record.set(undefined));
    expect(screen.queryByTestId('query-toolbar')).toBeNull();
    act(() => record.set({ id: 't1', type: 'provider-query', unavailable: 'version' }));
    expect(screen.queryByTestId('query-toolbar')).toBeNull();
    act(() => {
      record.set({ id: 't1', type: 'provider-query' });
      connectionGone.set(true);
    });
    // The move is how the draft gets a connection again.
    expect(screen.getByTestId('query-toolbar')).toBeInTheDocument();
    view.unmount();
    member.api = null;
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('query-toolbar')).toBeNull();
  });
});

describe("Run's menu: Run all and its On error choice", () => {
  it('Run all runs the script, and the menu says and changes the On error choice', () => {
    const { api } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByText('Run script')).toBeNull();
    fireEvent.click(screen.getByTestId('query-run-menu'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Run all statements' }));
    expect(api.script.run).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.getByRole('menuitemradio', { name: 'Stop at the first error' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Continue after an error' }));
    expect(api.script.setOnError).toHaveBeenCalledWith('continue');
  });

  it('Run all is off while the text cannot run; the chevron is absent while a run is on and for an engine with no scripts', () => {
    const { phase } = setup({ text: ' ' });
    const { unmount } = render(<ProviderQueryToolbar tabId="t1" />);
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.getByRole('menuitem', { name: 'Run all statements' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    act(() => phase.set('running'));
    expect(screen.queryByTestId('query-run-menu')).toBeNull();
    unmount();
    setup({ scripts: false });
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('query-run-menu')).toBeNull();
  });
});

describe('the commit mode in the Run menu', () => {
  it('Auto-commit is the default; Manual commit is a choice, and Continue is off in it', () => {
    const { api } = setup({ sessions: true });
    render(<ProviderQueryToolbar tabId="t1" />);
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.getByRole('menuitemradio', { name: 'Auto-commit' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Manual commit' }));
    expect(api.session.setManual).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.getByRole('menuitemradio', { name: 'Manual commit' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    const proceed = screen.getByRole('menuitemradio', { name: 'Continue after an error' });
    expect(proceed).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(proceed);
    expect(api.script.setOnError).not.toHaveBeenCalled();
  });

  it('Auto-commit waits while the transaction is open', () => {
    const { sessionOpen, api } = setup({ sessions: true, manual: true });
    act(() => sessionOpen.set(true));
    render(<ProviderQueryToolbar tabId="t1" />);
    fireEvent.click(screen.getByTestId('query-run-menu'));
    const auto = screen.getByRole('menuitemradio', { name: 'Auto-commit' });
    expect(auto).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(auto);
    expect(api.session.setManual).not.toHaveBeenCalled();
  });

  it('an engine with no transactions has no Commit choice', () => {
    setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.queryByRole('menuitemradio', { name: 'Manual commit' })).toBeNull();
  });
});

describe("Explain's menu and the Manual commit mark", () => {
  /** Opens Explain's menu and waits for what the server takes. */
  async function openExplainMenu() {
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-explain-menu'));
    });
  }

  it("PostgreSQL's Explain analyzes a read by default; its menu has the mode and the options", async () => {
    const { savedChoices } = setup({
      providerId: 'postgresql',
      connectionId: 'pg1',
      support: { serverVersion: 150004 }
    });
    render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute('title', EXPLAIN_RUNS_TITLE);
    expect(screen.getByTestId('query-explain-menu')).toHaveAttribute(
      'aria-label',
      EXPLAIN_MENU_TEXT.chevron
    );
    // Run's menu has no Estimate plan: Explain's menu has the mode.
    fireEvent.click(screen.getByTestId('query-run-menu'));
    expect(screen.queryByRole('menuitem', { name: /Estimate plan/ })).toBeNull();
    fireEvent.click(screen.getByTestId('query-run-menu'));
    await openExplainMenu();
    expect(screen.getByRole('menuitemradio', { name: /Analyze/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByText(EXPLAIN_MENU_TEXT.analyzeHint)).toBeInTheDocument();
    expect(screen.getByRole('menuitemcheckbox', { name: /Buffers/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    // PostgreSQL 15 has no SERIALIZE: the row is off with the version it needs.
    expect(screen.getByRole('menuitemcheckbox', { name: /Serialization/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getAllByText('Needs PostgreSQL 17. This server runs 15.').length).toBeGreaterThan(
      0
    );
    // Estimate keeps the options that plan with no run, and the title says nothing runs.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Estimate/ }));
    await act(async () => {});
    expect(savedChoices).toEqual([{ mode: 'estimate', options: ['BUFFERS'] }]);
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute('title', EXPLAIN_TITLE);
    // WAL measures a run: off in an estimate.
    expect(screen.getByRole('menuitemcheckbox', { name: /WAL/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    // An option toggles and the menu stays open for the next one.
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Verbose/ }));
    await act(async () => {});
    expect(savedChoices.at(-1)).toEqual({ mode: 'estimate', options: ['BUFFERS', 'VERBOSE'] });
    expect(screen.getByRole('menuitemcheckbox', { name: /Verbose/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it("a connection's saved choice shows in the menu and the title", async () => {
    setup({
      providerId: 'postgresql',
      connectionId: 'pg1',
      savedExplain: { mode: 'estimate', options: ['SETTINGS'] }
    });
    render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute('title', EXPLAIN_TITLE);
    await openExplainMenu();
    expect(screen.getByRole('menuitemradio', { name: /Estimate/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('menuitemcheckbox', { name: /Settings/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it("ClickHouse's menu has its kinds, and Analyze only after the probe passed", async () => {
    const supported = setup({
      providerId: 'clickhouse',
      connectionId: 'ch1',
      support: { serverVersion: null, analyze: 'supported' }
    });
    const { unmount } = render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute('title', EXPLAIN_TITLE);
    expect(screen.getByTestId('query-explain-menu')).toHaveAttribute(
      'aria-label',
      EXPLAIN_MENU_TEXT.chevronClickhouse
    );
    await openExplainMenu();
    for (const name of ['Plan', 'Analyze', 'Pipeline', 'Syntax']) {
      expect(
        screen.getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
      ).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Analyze/ }));
    await act(async () => {});
    expect(supported.savedChoices).toEqual([{ mode: 'analyze', options: ['ANALYZE'] }]);
    expect(screen.getByTestId('query-explain-btn')).toHaveAttribute('title', EXPLAIN_RUNS_TITLE);
    unmount();

    setup({
      providerId: 'clickhouse',
      connectionId: 'ch1',
      support: { serverVersion: null, analyze: 'unsupported' }
    });
    render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    await openExplainMenu();
    expect(screen.getByRole('menuitemradio', { name: /^Plan/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.queryByRole('menuitemradio', { name: /^Analyze/ })).toBeNull();
  });

  it('SQLite and a draft with no connection have no Explain menu', async () => {
    setup({ providerId: 'sqlite', connectionId: 'sq1' });
    const sqlite = render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    expect(screen.queryByTestId('query-explain-menu')).toBeNull();
    sqlite.unmount();
    setup({ providerId: 'postgresql' });
    render(<ProviderQueryToolbar tabId="t1" />);
    await act(async () => {});
    expect(screen.queryByTestId('query-explain-menu')).toBeNull();
  });

  it("Run's chevron has one mark while Manual commit is on, and its title says why", () => {
    setup({ sessions: true, manual: true });
    const { unmount } = render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-run-menu-manual')).toBeInTheDocument();
    expect(screen.getByTestId('query-run-menu')).toHaveAttribute(
      'title',
      RUN_MENU_TEXT.chevronManual
    );
    unmount();
    setup({ sessions: true });
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('query-run-menu-manual')).toBeNull();
    expect(screen.getByTestId('query-run-menu')).toHaveAttribute('title', RUN_MENU_TEXT.chevron);
  });
});

describe('the band of an open transaction', () => {
  // The band is a lazy chunk. Loading it first keeps a busy run from timing out the first wait.
  beforeAll(async () => {
    await import('@renderer/features/sqlQuery/toolbar/transactionBand');
  });

  it('shows only while one is open, says what it changed, and a running statement holds its buttons', async () => {
    const { api, sessionOpen, sessionBusy, sessionWrote, phase } = setup({
      sessions: true,
      manual: true
    });
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('query-transaction-band')).toBeNull();
    act(() => sessionOpen.set(true));
    // The band loads when a transaction opens, off the boot path.
    expect(await screen.findByTestId('query-transaction-band')).toHaveTextContent(
      'Transaction open. No changes yet.'
    );
    act(() => sessionWrote.set(true));
    expect(screen.getByTestId('query-transaction-band')).toHaveTextContent(
      'Transaction open. 3 rows changed, not committed.'
    );
    act(() => sessionBusy.set(true));
    expect(screen.getByTestId('query-session-commit')).toBeDisabled();
    expect(screen.getByTestId('query-session-rollback')).toBeDisabled();
    act(() => sessionBusy.set(false));
    // A run of the tab holds them too, such as Run all between statements.
    act(() => phase.set('running'));
    expect(screen.getByTestId('query-session-commit')).toBeDisabled();
    act(() => phase.set('idle'));
    fireEvent.click(screen.getByTestId('query-session-rollback'));
    expect(api.session.rollback).toHaveBeenCalled();
    act(() => sessionOpen.set(true));
    fireEvent.click(screen.getByTestId('query-session-commit'));
    expect(api.session.commit).toHaveBeenCalled();
    expect(screen.queryByTestId('query-transaction-band')).toBeNull();
  });
});

/** A draft under review: Run waits for Approve & Run, and the target is locked. */
describe("a draft's toolbar under review", () => {
  it('Run is off with the hint, and the three selectors are off with the reason', () => {
    const { underReview } = setup();
    render(<ProviderQueryToolbar tabId="t1" />);
    expect(screen.getByTestId('query-run-btn')).toBeEnabled();
    act(() => underReview.set(true));
    expect(screen.getByTestId('query-run-btn')).toBeDisabled();
    expect(screen.getByTestId('query-run-btn')).toHaveAttribute('title', UNDER_REVIEW_RUN_HINT);
    for (const id of [
      'query-connection-selector',
      'query-database-selector',
      'query-schema-selector'
    ]) {
      expect(trigger(id)).toBeDisabled();
      expect(trigger(id).querySelector('[title]')?.getAttribute('title')).toContain(
        UNDER_REVIEW_TARGET_HINT
      );
    }
  });
});
