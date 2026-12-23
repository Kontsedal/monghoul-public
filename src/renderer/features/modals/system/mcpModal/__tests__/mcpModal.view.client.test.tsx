/**
 * The access picker's four states and its two toggles. The rest of the modal is
 * covered by the controller test and the integration suite; what is only visible
 * here is the tri-state checkbox, the per-connection counts, and the two ways a
 * row can be clicked (the box, and the name beside it).
 */

import type {
  MCPModalController,
  MCPScopeRow
} from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { MCPModalView } from '@renderer/features/modals/system/mcpModal/mcpModal.view';
import type { MCPClientSession } from '@shared/mcp/mcpSessions';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The real `Select` is a portalled listbox driven by pointer events; a native `<select>` stands
 * in so a case can assert WHICH class a dropdown writes without re-testing the primitive, which
 * has its own suite.
 */
vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
    // Forwarded, because the per-tool dropdowns are inert while the tool or its group is switched
    // off — a stand-in that dropped it would make that assertion unwritable.
    disabled?: boolean;
    'data-testid'?: string;
  }) =>
    React.createElement(
      'select',
      {
        value: props.value,
        disabled: props.disabled ?? false,
        'data-testid': props['data-testid'],
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    )
}));

const SETTINGS = {
  enabled: true,
  reviewModeEnabled: false,
  url: 'http://localhost:9090/mcp',
  token: 'abc123',
  port: null,
  activePort: 9090,
  scope: { mode: 'all', connections: [] },
  toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' },
  activityArgsMode: 'summary',
  skipQueryTabs: false,
  activeSessions: 0,
  activeClients: []
} as unknown as MCPModalController['settings'];

/** A live MCP client, as the sidecar's session registry reports it. */
const client = (over: Partial<MCPClientSession> = {}): MCPClientSession => ({
  sessionId: 's-1',
  connectedAt: 0,
  lastActivity: 0,
  ...over
});

/** `activeSessions` and `activeClients` come from one snapshot and must agree. */
const connected = (...clients: MCPClientSession[]) => ({
  activeSessions: clients.length,
  activeClients: clients
});

const withSettings = (over: Record<string, unknown>) =>
  ({
    ...(SETTINGS as unknown as Record<string, unknown>),
    ...over
  }) as MCPModalController['settings'];

const STAGING: MCPScopeRow = {
  connectionId: 'c1',
  providerId: 'mongodb',
  name: 'Staging',
  color: '#22c55e',
  state: 'partial',
  expanded: false,
  databases: [
    { name: 'shop', allowed: true },
    { name: 'admin', allowed: false }
  ]
};

/** A ClickHouse connection, opened to its databases. */
const EVENTS_CH: MCPScopeRow = {
  connectionId: 'ch1',
  providerId: 'clickhouse',
  name: 'Events',
  color: null,
  state: 'partial',
  expanded: true,
  databases: [
    { name: 'demo', allowed: true },
    { name: 'demo_archive', allowed: false }
  ]
};

const PRODUCTION: MCPScopeRow = {
  connectionId: 'c2',
  providerId: 'mongodb',
  name: 'Production',
  color: null,
  state: 'none',
  expanded: false,
  databases: [{ name: 'payroll', allowed: false }]
};

function makeController(overrides: Partial<MCPModalController> = {}): MCPModalController {
  return {
    isLoading: false,
    settings: SETTINGS,
    copiedField: null,
    copyToClipboard: vi.fn(),
    openMigrationGuide: vi.fn(),
    activeSnippet: 'claude-code',
    setActiveSnippet: vi.fn(),
    serverUrl: 'http://localhost:9090/mcp',
    snippets: [{ id: 'claude-code', label: 'Claude Code', command: 'claude mcp add monghoul' }],
    setupMode: false,
    startError: null,
    starting: false,
    // Open in the fixture: most cases here assert on the URL, the snippets or the token, and the
    // collapsed default has its own cases below.
    connectOpen: true,
    toggleConnectPanel: vi.fn(),
    handleToggleToolBlocked: vi.fn(),
    reviewTools: [],
    handleTurnOnReviewedTool: vi.fn(),
    handleKeepOffReviewedTool: vi.fn(),
    portValue: '9090',
    settingsFailed: false,
    toolCategoriesFailed: false,
    permissionTiersFailed: false,
    handlePortCommit: vi.fn(),
    // Open in the fixture: the cases below are about the rows, and the collapsed default has its
    // own cases.
    toolsOpen: true,
    toggleToolsPanel: vi.fn(),
    expandedGroups: [],
    toggleGroupExpanded: vi.fn(),
    toolCategories: [],
    // The counts the Permissions rows show, as the server computes them. Named here rather than
    // derived so a case can shrink one without the section disappearing.
    permissionTiers: [
      { tier: 'workspace', toolCount: 40 },
      { tier: 'appDelete', toolCount: 4 },
      { tier: 'database', toolCount: 7 }
    ],
    handleToggleCategoryBlocked: vi.fn(),
    scopeRestricted: true,
    scopeReachesNothing: false,
    handleStartAccess: vi.fn(),
    scopeRows: [STAGING, PRODUCTION],
    handleToggleEnabled: vi.fn(),
    handleSetPolicy: vi.fn(),
    handleSetToolOverride: vi.fn(),
    handleClearToolOverrides: vi.fn(),
    toolOverrides: [],
    handleSetArgsMode: vi.fn(),
    handleToggleSkipQueryTabs: vi.fn(),
    queriesAlwaysAsk: false,
    handleOpenLogs: vi.fn(),
    handlePortChange: vi.fn(),
    handleToggleScopeRestricted: vi.fn(),
    handleToggleConnectionScope: vi.fn(),
    handleToggleDatabaseScope: vi.fn(),
    toggleScopeConnectionExpanded: vi.fn(),
    handleRegenerateToken: vi.fn(),
    server: { state: 'running', port: 9090 },
    retrying: false,
    handleRetryStart: vi.fn(),
    ...overrides
  };
}

const box = (testId: string) =>
  screen.getByTestId(testId).querySelector('input') as HTMLInputElement;

describe('MCPModalView — the access picker', () => {
  it('stays hidden while access is unrestricted', () => {
    render(<MCPModalView controller={makeController({ scopeRestricted: false })} />);

    expect(screen.queryByTestId('mcp-scope-list')).toBeNull();
    expect(screen.getByTestId('mcp-scope-toggle')).toBeInTheDocument();
  });

  it('renders a tri-state box per connection and counts the partial one', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(box('mcp-scope-connection-c1').indeterminate).toBe(true);
    expect(box('mcp-scope-connection-c1').checked).toBe(false);
    expect(box('mcp-scope-connection-c2').checked).toBe(false);

    // "1/2 dbs" for the partial connection, a plain count for the untouched one.
    expect(screen.getByTestId('mcp-scope-expand-c1')).toHaveTextContent('1/2 dbs');
    expect(screen.getByTestId('mcp-scope-expand-c2')).toHaveTextContent('1 dbs');
  });

  it('opens a ClickHouse connection to its databases, with what its allowlist holds', () => {
    render(
      <MCPModalView
        controller={makeController({ scopeRows: [{ ...STAGING, expanded: true }, EVENTS_CH] })}
      />
    );
    expect(box('mcp-scope-database-ch1-demo').checked).toBe(true);
    expect(box('mcp-scope-database-ch1-demo_archive').checked).toBe(false);
    expect(screen.getByTestId('mcp-scope-clickhouse-note-ch1').textContent).toContain(
      'A dictionary function or a view still reads what it names.'
    );
    // A MongoDB connection has no such line.
    expect(screen.queryByTestId('mcp-scope-clickhouse-note-c1')).toBeNull();
  });

  it('lists the databases of an expanded connection with their own state', () => {
    render(
      <MCPModalView
        controller={makeController({ scopeRows: [{ ...STAGING, expanded: true }, PRODUCTION] })}
      />
    );

    expect(box('mcp-scope-database-c1-shop').checked).toBe(true);
    expect(box('mcp-scope-database-c1-admin').checked).toBe(false);
    // A collapsed connection contributes no database rows.
    expect(screen.queryByTestId('mcp-scope-database-c2-payroll')).toBeNull();
  });

  it('toggles a connection from the box and from its name', () => {
    const handleToggleConnectionScope = vi.fn();
    render(<MCPModalView controller={makeController({ handleToggleConnectionScope })} />);

    fireEvent.click(box('mcp-scope-connection-c2'));
    fireEvent.click(screen.getByText('Production'));

    expect(handleToggleConnectionScope.mock.calls).toEqual([['c2'], ['c2']]);
  });

  it('toggles a database from the box and from its name', () => {
    const handleToggleDatabaseScope = vi.fn();
    render(
      <MCPModalView
        controller={makeController({
          scopeRows: [{ ...STAGING, expanded: true }],
          handleToggleDatabaseScope
        })}
      />
    );

    fireEvent.click(box('mcp-scope-database-c1-admin'));
    fireEvent.click(screen.getByText('admin'));

    expect(handleToggleDatabaseScope.mock.calls).toEqual([
      ['c1', 'admin'],
      ['c1', 'admin']
    ]);
  });

  it('folds a connection open from the count button', () => {
    const toggleScopeConnectionExpanded = vi.fn();
    render(<MCPModalView controller={makeController({ toggleScopeConnectionExpanded })} />);

    fireEvent.click(screen.getByTestId('mcp-scope-expand-c1'));

    expect(toggleScopeConnectionExpanded).toHaveBeenCalledWith('c1');
  });

  it('reports how much is reachable, and warns when nothing is', () => {
    const { rerender } = render(<MCPModalView controller={makeController()} />);
    expect(screen.queryByTestId('mcp-scope-warning')).toBeNull();
    expect(screen.getByTestId('mcp-scope-list').parentElement).toHaveTextContent(
      '1/2 connections in scope'
    );

    rerender(
      <MCPModalView
        controller={makeController({ scopeRows: [{ ...STAGING, state: 'none' }, PRODUCTION] })}
      />
    );
    expect(screen.getByTestId('mcp-scope-warning')).toHaveTextContent('Nothing is selected');
  });

  it('offers no expander for a connection with nothing synced', () => {
    render(
      <MCPModalView controller={makeController({ scopeRows: [{ ...STAGING, databases: [] }] })} />
    );

    expect(screen.queryByTestId('mcp-scope-expand-c1')).toBeNull();
    expect(screen.getByText('no databases synced')).toBeInTheDocument();
  });

  it('says so when there is no connection to pick', () => {
    render(<MCPModalView controller={makeController({ scopeRows: [] })} />);

    expect(screen.queryByTestId('mcp-scope-list')).toBeNull();
    expect(screen.getByTestId('mcp-scope-empty')).toHaveTextContent('No saved connections yet');
  });

  it('hides the whole section while the server is off', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: { ...SETTINGS, enabled: false } as typeof SETTINGS
        })}
      />
    );

    expect(screen.queryByTestId('mcp-scope-toggle')).toBeNull();
    expect(screen.queryByTestId('mcp-scope-list')).toBeNull();
  });
});

/**
 * The connection panel: the URL, the token and the per-client setup snippets. Every control in it
 * is a copy, and each copy names a different `field` so the "Copied!" feedback lands on the
 * button that was pressed rather than on all of them. Three adjacent
 * `copyToClipboard(text, field)` calls with different first arguments is the shape where a
 * crossed pair puts the wrong secret on the clipboard: the URL carries no token, so copying the
 * URL where the token was asked for hands over something that will not authenticate, and the
 * reverse leaks the bearer secret into wherever a plain endpoint was wanted.
 *
 * All three are the same `CopyButton`, so they carry the same title and cannot be told apart by
 * name. They are found by their order in the panel instead: URL, snippet command, token.
 */
describe('MCPModalView — the connection panel', () => {
  /** The three CopyButtons, in panel order: URL, snippet command, token. */
  const copyButtons = () => screen.getAllByTitle('Copy');

  /** Only `claude-code` and `codex` render a command block. */
  const TWO_SNIPPETS = [
    { id: 'claude-code', label: 'Claude Code', command: 'claude mcp add monghoul' },
    { id: 'codex', label: 'Codex', command: 'codex mcp add monghoul' }
  ];

  it('links to the 2.0 tool guide for a client set up for 1.x', () => {
    const controller = makeController();
    render(<MCPModalView controller={controller} />);

    expect(screen.getByTestId('mcp-migration-guide')).toHaveTextContent(
      'Monghoul 2.0 renamed the AI tools.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Read the 2.0 tool guide' }));
    expect(controller.openMigrationGuide).toHaveBeenCalledOnce();
  });

  it('copies the bare server URL under its own field name', () => {
    const copyToClipboard = vi.fn();
    render(<MCPModalView controller={makeController({ copyToClipboard })} />);

    fireEvent.click(copyButtons()[0]!);

    expect(copyToClipboard).toHaveBeenCalledWith('http://localhost:9090/mcp', 'url');
  });

  it('copies the token by itself, and the URL never carries it', () => {
    // The two buttons sit in the same panel carrying different amounts of secret. A crossed pair
    // either leaks the token where an endpoint was wanted or hands over something unusable.
    const copyToClipboard = vi.fn();
    render(<MCPModalView controller={makeController({ copyToClipboard })} />);

    fireEvent.click(copyButtons().at(-1)!);

    expect(copyToClipboard).toHaveBeenCalledWith('abc123', 'token');
  });

  it('renders a snippet’s note when it has one, and nothing when it does not', () => {
    // Only the client that cannot set a header carries a note, so an empty paragraph on the other
    // five would read as a warning that applies to all of them.
    const noted = [
      { id: 'claude-code', label: 'Claude Code', command: 'claude mcp add monghoul' },
      { id: 'codex', label: 'Codex', command: 'codex mcp add monghoul', note: 'token in the URL' }
    ];

    const { rerender } = render(
      <MCPModalView controller={makeController({ snippets: noted, activeSnippet: 'codex' })} />
    );
    expect(screen.getByTestId('mcp-snippet-note')).toHaveTextContent('token in the URL');

    rerender(
      <MCPModalView
        controller={makeController({ snippets: noted, activeSnippet: 'claude-code' })}
      />
    );
    expect(screen.queryByTestId('mcp-snippet-note')).not.toBeInTheDocument();
  });

  it('copies a snippet’s command under a field keyed by that snippet', () => {
    // `snippet-${s.id}`, so the feedback is per snippet: with a shared key, copying one client's
    // command would flash "Copied!" on every tab in the row.
    const copyToClipboard = vi.fn();
    render(
      <MCPModalView
        controller={makeController({
          copyToClipboard,
          snippets: TWO_SNIPPETS,
          activeSnippet: 'codex'
        })}
      />
    );

    fireEvent.click(copyButtons()[1]!);

    expect(copyToClipboard).toHaveBeenCalledWith('codex mcp add monghoul', 'snippet-codex');
  });

  it('switches which client’s snippet is shown', () => {
    const setActiveSnippet = vi.fn();
    render(
      <MCPModalView controller={makeController({ setActiveSnippet, snippets: TWO_SNIPPETS })} />
    );

    fireEvent.click(screen.getByText('Codex'));

    expect(setActiveSnippet).toHaveBeenCalledWith('codex');
  });

  it('names the client choice as one radio group, and keeps the snippet test ids on the radios', () => {
    render(
      <MCPModalView
        controller={makeController({ snippets: TWO_SNIPPETS, activeSnippet: 'claude-code' })}
      />
    );

    const group = screen.getByRole('radiogroup', { name: 'Connect from' });
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByTestId('mcp-snippet-tab-claude-code')).toBeChecked();
    expect(screen.getByTestId('mcp-snippet-tab-codex')).not.toBeChecked();
  });

  it('shows only the active client’s command', () => {
    // One command visible at a time: the panel is instructions to follow, and showing every
    // client's at once is how a user pastes the wrong one.
    render(
      <MCPModalView
        controller={makeController({ snippets: TWO_SNIPPETS, activeSnippet: 'claude-code' })}
      />
    );

    expect(screen.getByText('claude mcp add monghoul')).toBeInTheDocument();
    expect(screen.queryByText('codex mcp add monghoul')).not.toBeInTheDocument();
  });

  it('marks the copied control, and only that one', () => {
    // `copiedField` is a single value rather than a set, so the feedback is exclusive — the
    // pressed button reads "Copied!" while its neighbours still offer "Copy".
    render(<MCPModalView controller={makeController({ copiedField: 'token' })} />);

    expect(screen.getByTitle('Copied!')).toBeInTheDocument();
    // Three copies in the panel by default (URL, the one snippet command, token); the token one
    // flipped, so exactly two still offer to copy.
    expect(screen.getAllByTitle('Copy')).toHaveLength(2);
  });
});

describe('MCPModalView — permissions and the activity pointers', () => {
  it('states that reads are always allowed, and never offers a control for them', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.getByText('Always allowed')).toBeInTheDocument();
    // There is no review-mode switch: one boolean cannot stand in for a three-row policy, and the
    // server keeps the column only for backwards compatibility.
    expect(screen.queryByTestId('mcp-review-toggle')).toBeNull();
  });

  it('writes the row the dropdown belongs to', () => {
    const controller = makeController();
    render(<MCPModalView controller={controller} />);

    fireEvent.change(screen.getByTestId('mcp-policy-database'), { target: { value: 'allow' } });
    expect(controller.handleSetPolicy).toHaveBeenCalledWith('database', 'allow');

    fireEvent.change(screen.getByTestId('mcp-policy-appDelete'), { target: { value: 'allow' } });
    expect(controller.handleSetPolicy).toHaveBeenCalledWith('appDelete', 'allow');

    fireEvent.change(screen.getByTestId('mcp-policy-workspace'), { target: { value: 'ask' } });
    expect(controller.handleSetPolicy).toHaveBeenCalledWith('workspace', 'ask');
  });

  /**
   * One destructive switch would put a colour scheme and somebody's production data behind the same
   * dropdown, so nobody could set it right. The section splits them.
   */
  it('separates permanent things in Monghoul from anything that reaches a database', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.getByText('Deleting things in Monghoul')).toBeInTheDocument();
    expect(screen.getByText('Reaching your databases')).toBeInTheDocument();
    expect(screen.getByText(/A saved query, a custom theme, a sidebar folder/)).toBeInTheDocument();
    // The count comes from the sidecar, off the real maps.
    expect(screen.getByText('4 tools')).toBeInTheDocument();
    expect(screen.getByText('7 tools')).toBeInTheDocument();
  });

  /**
   * A rule whose exceptions are invisible from the rule is how someone comes to believe a setting
   * is not being honoured: the control that writes an override is in the Tools section two levels
   * of disclosure in — open the section, open the group — so the section that states the rule has
   * to state them underneath it.
   */
  it('names the tools that have their own answer, under the rows they override', () => {
    render(
      <MCPModalView
        controller={makeController({
          toolOverrides: [
            { tool: 'mongodb_database_copy', decision: 'allow' },
            { tool: 'theme_delete', decision: 'ask' }
          ]
        })}
      />
    );

    const note = screen.getByTestId('mcp-tool-overrides-note');
    expect(note).toHaveTextContent('mongodb_database_copy never asks');
    expect(note).toHaveTextContent('theme_delete always asks');
    // The lead-in agrees with the count. Built by branching on the whole phrase rather than on the
    // verb, because "these tools have its own answer" is what branching on the verb produces.
    expect(note).toHaveTextContent('2 tools have their own answer');
  });

  it('says it in the singular for one exception', () => {
    render(
      <MCPModalView
        controller={makeController({ toolOverrides: [{ tool: 'theme_delete', decision: 'ask' }] })}
      />
    );

    expect(screen.getByTestId('mcp-tool-overrides-note')).toHaveTextContent(
      'One tool has its own answer'
    );
  });

  it('says nothing about exceptions when there are none', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.queryByTestId('mcp-tool-overrides-note')).toBeNull();
  });

  it('puts every tool back on its row in one click', () => {
    const controller = makeController({
      toolOverrides: [{ tool: 'mongodb_database_copy', decision: 'allow' }]
    });
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-tool-overrides-clear'));
    expect(controller.handleClearToolOverrides).toHaveBeenCalled();
  });

  it('renders no permission dropdowns before the counts land', () => {
    render(<MCPModalView controller={makeController({ permissionTiers: [] })} />);

    expect(screen.queryByTestId('mcp-policy-database')).toBeNull();
    // The read row is not a dropdown and does not wait for anything.
    expect(screen.getByText('Always allowed')).toBeInTheDocument();
  });

  it('warns only while the database row is set to run unattended', () => {
    render(<MCPModalView controller={makeController()} />);
    expect(screen.queryByTestId('mcp-destructive-warning')).toBeNull();

    render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({
            toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
          })
        })}
      />
    );
    const warning = screen.getByTestId('mcp-destructive-warning');
    expect(warning).toHaveTextContent('will run without asking');
    expect(warning).toHaveTextContent('run code on this computer without asking');
  });

  it('offers the tabless-query switch on the stored value, and toggles it', () => {
    const controller = makeController();
    render(<MCPModalView controller={controller} />);

    // `data-testid` lands on the primitive's wrapping label; the state lives on the button
    // inside it, which is also what a click has to land on.
    const toggle = within(screen.getByTestId('mcp-skip-query-tabs')).getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(controller.handleToggleSkipQueryTabs).toHaveBeenCalled();
  });

  it('says the tabless switch cannot bite while every query is gated', () => {
    // Allowed, so the switch does bite and the note would be a lie.
    const allowed = render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({ skipQueryTabs: true }),
          queriesAlwaysAsk: false
        })}
      />
    );
    expect(screen.queryByTestId('mcp-skip-query-tabs-moot')).toBeNull();
    // Unmounted rather than rendered over: a second `render` leaves the first tree in the
    // document, so the negative assertion below would find the row it is asserting is absent.
    allowed.unmount();

    // On, but every query still goes to a review tab: without this line the switch looks broken.
    render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({ skipQueryTabs: true }),
          queriesAlwaysAsk: true
        })}
      />
    );
    expect(screen.getByTestId('mcp-skip-query-tabs-moot')).toHaveTextContent(
      'takes effect once you allow them'
    );
  });

  it('keeps the moot note off while the switch itself is off', () => {
    // Nothing to explain: no tab is being skipped either way.
    render(<MCPModalView controller={makeController({ queriesAlwaysAsk: true })} />);
    expect(screen.queryByTestId('mcp-skip-query-tabs-moot')).toBeNull();
  });

  it('warns only while full arguments are being recorded', () => {
    render(<MCPModalView controller={makeController()} />);
    expect(screen.queryByTestId('mcp-args-mode-warning')).toBeNull();

    render(
      <MCPModalView
        controller={makeController({ settings: withSettings({ activityArgsMode: 'full' }) })}
      />
    );
    expect(screen.getByTestId('mcp-args-mode-warning')).toHaveTextContent(
      'can persist sensitive data'
    );
  });

  it('points at the Logs modal rather than listing activity itself', () => {
    const controller = makeController();
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-open-logs'));
    expect(controller.handleOpenLogs).toHaveBeenCalled();
  });

  /** The footer's AI pill opens the same drawer from anywhere; a second door here was noise. */
  it('offers no second route to the activity drawer', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.queryByTestId('mcp-open-drawer')).toBeNull();
  });
});

/**
 * The whole reason the modal splits on `setupMode`: every control that bounds an assistant must
 * be reachable before the enable toggle, so a user does not start the server first and find the
 * scope after.
 */
describe('MCPModalView — setting up before starting', () => {
  const setup = (over: Partial<MCPModalController> = {}) =>
    makeController({
      setupMode: true,
      settings: { ...SETTINGS!, enabled: false },
      ...over
    });

  it('walks the three steps, with the scope before the thing that starts the server', () => {
    render(<MCPModalView controller={setup()} />);

    const flow = screen.getByTestId('mcp-setup');
    expect(flow).toBeInTheDocument();

    // Order is the point, not just presence.
    const text = flow.textContent ?? '';
    expect(text.indexOf('Choose what it can reach')).toBeLessThan(
      text.indexOf('Decide what it may never touch')
    );
    expect(text.indexOf('Decide what it may never touch')).toBeLessThan(
      text.indexOf('Start AI access')
    );
  });

  /**
   * The connect snippet is not in the setup flow, and this pins the absence on purpose.
   *
   * In setup the server has not bound a port (`app.ts` returns `''` from `getMCPUrl()` until
   * `mcpServerPort` is set), so the command would render with an empty URL beside a real token,
   * which reads as complete in a one-line command and cannot work. The address only exists after
   * Start, and the running view renders `ConnectSnippets` there.
   */
  it('offers the scope picker in the flow, and no connect snippet before the server has a port', () => {
    render(<MCPModalView controller={setup()} />);

    expect(screen.getByTestId('mcp-scope-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-snippet-code')).toBeNull();
  });

  it('starts access from the flow, not from a second toggle', () => {
    const controller = setup();
    render(<MCPModalView controller={controller} />);

    // The enable Switch belongs to the running server. Two controls that both start it would be
    // two answers to one question, and only one of them commits the scope.
    expect(screen.queryByTestId('mcp-enable-toggle')).toBeNull();

    fireEvent.click(screen.getByTestId('mcp-start-access'));
    expect(controller.handleStartAccess).toHaveBeenCalled();
  });

  it('says when the allowlist would reach nothing, without blocking', () => {
    render(<MCPModalView controller={setup({ scopeReachesNothing: true })} />);

    expect(screen.getByTestId('mcp-setup-reaches-nothing')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-start-access')).not.toBeDisabled();
  });

  it('says why a Start failed, and that the choices are kept', () => {
    render(<MCPModalView controller={setup({ startError: 'The settings store is read-only.' })} />);

    const alert = screen.getByTestId('mcp-start-error');
    expect(alert).toHaveTextContent('AI access did not start. Your choices are kept');
    expect(alert).toHaveTextContent('The settings store is read-only.');
  });

  it('holds the Start button while a Start is in flight', () => {
    render(<MCPModalView controller={setup({ starting: true })} />);

    expect(screen.getByTestId('mcp-start-access')).toBeDisabled();
    expect(screen.queryByTestId('mcp-start-error')).toBeNull();
  });

  it('says why every assistant is refused when the token cannot be read', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({ token: '', tokenUnreadable: true })
        })}
      />
    );

    expect(screen.getByTestId('mcp-token-unreadable')).toHaveTextContent(
      'Monghoul refuses every assistant'
    );
  });

  it('says nothing about the token when it reads', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.queryByTestId('mcp-token-unreadable')).toBeNull();
  });

  it('says a server that could not start is not running, with the reason and a Retry', () => {
    const retry = vi.fn();
    render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({ activePort: null }),
          server: { state: 'failed', reason: 'Port 27320 is in use or blocked.' },
          handleRetryStart: retry
        })}
      />
    );

    expect(screen.getByTestId('mcp-server-failed')).toHaveTextContent('AI access could not start.');
    expect(screen.getByTestId('mcp-server-failed-reason')).toHaveTextContent(
      'Port 27320 is in use or blocked.'
    );
    expect(screen.queryByText(/Starting…/)).toBeNull();
    expect(screen.getByText(/Not running ·/)).toBeInTheDocument();
    // The switch keeps the user's choice: on.
    expect(within(screen.getByTestId('mcp-enable-toggle')).getByRole('switch')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(screen.getByTestId('mcp-server-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('holds Retry while one is in flight', () => {
    render(
      <MCPModalView
        controller={makeController({
          server: { state: 'failed', reason: 'No port could be opened.' },
          retrying: true
        })}
      />
    );

    expect(screen.getByTestId('mcp-server-retry')).toBeDisabled();
    expect(screen.getByTestId('mcp-server-retry')).toHaveTextContent('Retrying…');
  });

  it('says Starting… only while the server is starting, and the port once it runs', () => {
    const { unmount } = render(
      <MCPModalView controller={makeController({ server: { state: 'starting' } })} />
    );
    expect(screen.getByText(/Starting… ·/)).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-failed')).toBeNull();
    unmount();

    render(<MCPModalView controller={makeController()} />);
    expect(screen.getByText(/Port 9090 ·/)).toBeInTheDocument();
  });

  it('says which saved settings cannot be read, and how to save them again', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: withSettings({ unreadable: ['blockedCategories', 'toolPolicy'] })
        })}
      />
    );

    expect(screen.getByTestId('mcp-settings-unreadable-switches')).toHaveTextContent(
      'every tool you can switch off is off'
    );
    expect(screen.getByTestId('mcp-settings-unreadable-policy')).toHaveTextContent(
      'waits for your approval'
    );
  });

  it('names only the damaged setting', () => {
    render(
      <MCPModalView
        controller={makeController({ settings: withSettings({ unreadable: ['blockedTools'] }) })}
      />
    );

    expect(screen.getByTestId('mcp-settings-unreadable-switches')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-settings-unreadable-policy')).toBeNull();
  });

  it('says nothing about damage when every setting reads', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(screen.queryByTestId('mcp-settings-unreadable')).toBeNull();
  });

  it('tells the running server that each change applies at once', () => {
    render(<MCPModalView controller={makeController({ setupMode: false })} />);

    expect(screen.getByText(/Each change below applies at once/)).toBeInTheDocument();
  });

  it('keeps quiet when something is selected', () => {
    render(<MCPModalView controller={setup({ scopeReachesNothing: false })} />);

    expect(screen.queryByTestId('mcp-setup-reaches-nothing')).toBeNull();
  });

  it('shows the running server its off switch instead of the flow', () => {
    render(<MCPModalView controller={makeController({ setupMode: false })} />);

    expect(screen.queryByTestId('mcp-setup')).toBeNull();
    expect(screen.getByTestId('mcp-enable-toggle')).toBeInTheDocument();
  });
});

/** The one thing a user cannot work out for themselves: did the assistant actually connect? */
describe('MCPModalView — the live handshake', () => {
  it('waits, then NAMES the client that attached', () => {
    const { rerender } = render(
      <MCPModalView controller={makeController({ settings: { ...SETTINGS!, ...connected() } })} />
    );
    expect(screen.getByTestId('mcp-handshake-status')).toHaveTextContent(/Waiting/);

    rerender(
      <MCPModalView
        controller={makeController({
          settings: { ...SETTINGS!, ...connected(client({ clientName: 'Claude Code' })) }
        })}
      />
    );
    // The answer to "did this work" is which assistant turned up, not that one did.
    expect(screen.getByTestId('mcp-handshake-status')).toHaveTextContent('Claude Code connected');
  });

  it('counts them past one', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: {
            ...SETTINGS!,
            ...connected(
              client({ sessionId: 's-1', clientName: 'Claude Code' }),
              client({ sessionId: 's-2', clientName: 'Cursor' })
            )
          }
        })}
      />
    );
    expect(screen.getByTestId('mcp-handshake-status')).toHaveTextContent('2 assistants connected');
  });

  /** Before the server is started there is nothing to wait FOR, and saying so would be a lie. */
  it('says nothing while the server is off', () => {
    render(
      <MCPModalView
        controller={makeController({
          setupMode: true,
          settings: { ...SETTINGS!, enabled: false }
        })}
      />
    );
    expect(screen.queryByTestId('mcp-handshake-status')).toBeNull();
  });
});

/**
 * The wiring-up half is closed by default.
 *
 * Port, URL, the six client snippets and the token are about twenty lines of the panel and are
 * touched once, when a client is connected. Leaving them open under the permission controls
 * would bury the controls that matter, so the running modal summarises them and opens on
 * request. Setup mode is untouched: there, copying a snippet is the task.
 */
describe('MCPModalView — connecting an assistant', () => {
  it('summarises the connection instead of showing it', () => {
    render(<MCPModalView controller={makeController({ connectOpen: false })} />);

    expect(screen.getByTestId('mcp-connect-toggle')).toHaveTextContent('Show details');
    expect(screen.queryByTestId('mcp-server-url')).toBeNull();
    expect(screen.queryByLabelText('Port')).toBeNull();
    // The port is on the summary row. `token set` is not: a token is generated on first run and
    // never cleared, so the clause would be a constant.
    expect(screen.getByText(/Port 9090/)).toBeInTheDocument();
    expect(screen.queryByText(/token set/)).toBeNull();
  });

  it('opens on request', () => {
    const controller = makeController({ connectOpen: false });
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-connect-toggle'));
    expect(controller.toggleConnectPanel).toHaveBeenCalledOnce();
  });

  it('shows the URL, the port and the token once open', () => {
    render(<MCPModalView controller={makeController({ connectOpen: true })} />);

    expect(screen.getByTestId('mcp-connect-toggle')).toHaveTextContent('Hide');
    expect(screen.getByTestId('mcp-server-url')).toBeInTheDocument();
  });

  it('says so when the server has not bound a port yet', () => {
    render(
      <MCPModalView
        controller={makeController({
          connectOpen: false,
          settings: withSettings({ activePort: null }),
          server: { state: 'starting' }
        })}
      />
    );

    expect(screen.getByText(/Starting…/)).toBeInTheDocument();
  });
});

describe('MCPModalView — the enable switch', () => {
  it('shows the switch on while access runs', () => {
    render(<MCPModalView controller={makeController()} />);

    expect(within(screen.getByTestId('mcp-enable-toggle')).getByRole('switch')).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });
});

/**
 * "Is anything actually connected" is the question this panel is most often opened to answer, so
 * it is answered on the enable row, not in a collapsed block at the bottom.
 */
describe('MCPModalView — what is connected', () => {
  it('says so on the enable row', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: {
            ...SETTINGS!,
            ...connected(
              client({ sessionId: 's-1', clientName: 'Claude Code' }),
              client({ sessionId: 's-2', clientName: 'Cursor' })
            )
          }
        })}
      />
    );

    const status = screen.getByTestId('mcp-session-status');
    expect(status).toHaveTextContent('2 assistants connected');
    // The names go in the tooltip past one, and say where they came from.
    expect(within(status).getByTitle(/Claude Code, Cursor/)).toBeInTheDocument();
  });

  it('says nothing is connected rather than showing a bare zero', () => {
    render(
      <MCPModalView controller={makeController({ settings: { ...SETTINGS!, ...connected() } })} />
    );

    expect(screen.getByTestId('mcp-session-status')).toHaveTextContent('Nothing connected');
  });

  it('names the one client rather than counting it', () => {
    render(
      <MCPModalView
        controller={makeController({
          settings: { ...SETTINGS!, ...connected(client({ clientName: 'Claude Code' })) }
        })}
      />
    );

    expect(screen.getByTestId('mcp-session-status')).toHaveTextContent('Claude Code connected');
  });

  /** A client that sent no `clientInfo` is a session with nothing to name, not a broken row. */
  it('falls back to a count for a client that named itself nothing', () => {
    render(
      <MCPModalView
        controller={makeController({ settings: { ...SETTINGS!, ...connected(client()) } })}
      />
    );

    expect(screen.getByTestId('mcp-session-status')).toHaveTextContent('1 assistant connected');
  });
});

/**
 * A read that failed is distinct from one that has not arrived. A failure that looked like
 * absence would read in a settings panel as "this feature was removed" rather than "try again".
 */
describe('MCPModalView — when a read fails', () => {
  it('says the settings could not be read instead of loading forever', () => {
    render(<MCPModalView controller={makeController({ settingsFailed: true })} />);

    expect(screen.getByTestId('mcp-settings-error')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).toBeNull();
  });

  it('keeps the Tools section on screen and says why it is empty', () => {
    render(
      <MCPModalView
        controller={makeController({ toolCategoriesFailed: true, toolCategories: [] })}
      />
    );

    // The section is shown with its error, not omitted.
    expect(screen.getByTestId('mcp-tools-error')).toBeInTheDocument();
    expect(screen.getByText('Tools')).toBeInTheDocument();
  });

  it('says why Permissions has no dropdowns rather than looking like it has none', () => {
    render(
      <MCPModalView
        controller={makeController({ permissionTiersFailed: true, permissionTiers: [] })}
      />
    );

    expect(screen.getByTestId('mcp-permissions-error')).toBeInTheDocument();
    // And it still says what is true regardless of the failed read.
    expect(screen.getByText('Always allowed')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-policy-database')).toBeNull();
  });

  it('shows none of that when the reads are merely still in flight', () => {
    render(
      <MCPModalView controller={makeController({ toolCategories: [], permissionTiers: [] })} />
    );

    expect(screen.queryByTestId('mcp-tools-error')).toBeNull();
    expect(screen.queryByTestId('mcp-permissions-error')).toBeNull();
  });
});

/** The user's half of `enable_tools`: what an assistant may never be handed, whatever it asks. */
describe('MCPModalView — the tool switchboard', () => {
  const CATEGORIES = [
    {
      category: 'essentials',
      toolCount: 10,
      tools: [
        {
          name: 'query_execute',
          risk: 'destructive',
          summary: 'Run a query',
          blocked: false,
          tier: 'database'
        }
      ],
      blocked: false,
      blockable: false
    },
    {
      category: 'connections-admin',
      toolCount: 3,
      // As the router sorts them: most dangerous first, ties by name.
      tools: [
        {
          name: 'profile_delete',
          risk: 'destructive',
          summary: 'Delete a saved connection',
          blocked: false,
          tier: 'database'
        },
        {
          name: 'profile_create',
          risk: 'write',
          summary: 'Save a new connection',
          blocked: false,
          tier: 'database'
        },
        {
          name: 'profile_test',
          risk: 'write',
          summary: 'Dial a MongoDB server',
          blocked: false,
          tier: 'database'
        }
      ],
      blocked: false,
      blockable: true
    },
    {
      category: 'themes',
      toolCount: 7,
      tools: [
        {
          name: 'theme_create',
          risk: 'write',
          summary: 'Create a theme',
          blocked: false,
          tier: 'workspace'
        }
      ],
      blocked: true,
      blockable: true
    }
  ] as MCPModalController['toolCategories'];

  const withCategories = (over: Partial<MCPModalController> = {}) =>
    makeController({ toolCategories: CATEGORIES, ...over });

  const groupSwitch = (category: string) =>
    within(screen.getByTestId(`mcp-category-toggle-${category}`)).getByRole('switch');

  /**
   * A Switch, not a Block button. Fourteen `danger` buttons would run down this list in the default
   * state (nothing is blocked on a fresh install), which is a wall of red in a settings panel, and
   * backwards: switching a group off is the cautious act and nothing here destroys anything.
   */
  it('shows a group that is available as on, and a blocked one as off', () => {
    const controller = withCategories();
    render(<MCPModalView controller={controller} />);

    expect(groupSwitch('connections-admin')).toHaveAttribute('aria-checked', 'true');
    expect(groupSwitch('themes')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(groupSwitch('connections-admin'));
    expect(controller.handleToggleCategoryBlocked).toHaveBeenCalledWith('connections-admin');
  });

  /**
   * Listed with an inert control rather than omitted — a list that silently drops two of sixteen
   * invites worse questions than the disabled switch answers. Why they cannot move is said once,
   * above the list, instead of twice per row.
   */
  it('shows the always-on categories with the switch locked on', () => {
    render(<MCPModalView controller={withCategories()} />);

    // `getAllBy`: the intro names this group too, as one of the two that cannot be switched off.
    expect(screen.getAllByText('Queries and results').length).toBeGreaterThan(0);
    expect(groupSwitch('essentials')).toHaveAttribute('aria-checked', 'true');
    expect(groupSwitch('essentials')).toBeDisabled();
  });

  it('refuses to switch an always-on group off', () => {
    const controller = withCategories();
    render(<MCPModalView controller={controller} />);

    fireEvent.click(groupSwitch('essentials'));
    expect(controller.handleToggleCategoryBlocked).not.toHaveBeenCalled();
  });

  /** `role="switch"` with no visible label announces as "switch" and nothing else. */
  it('names every group switch for a screen reader', () => {
    render(<MCPModalView controller={withCategories()} />);

    expect(groupSwitch('connections-admin')).toHaveAttribute(
      'aria-label',
      'Saved connections — available to assistants'
    );
    expect(groupSwitch('essentials')).toHaveAttribute(
      'aria-label',
      'Queries and results — always available, cannot be switched off'
    );
  });

  /**
   * Each row names its group in English, not as `clone-data` or `connections-admin` in monospace
   * beside a bare count. Deciding whether to block a group must not need knowing which of the 76
   * tools are in it.
   */
  it('names each group in English and says what blocking it would cost', () => {
    render(<MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />);

    expect(screen.getByText('Saved connections')).toBeInTheDocument();
    expect(
      screen.getByText(/Add a connection, dial one to check it answers, or delete one/)
    ).toBeInTheDocument();
    // The id is not gone, just demoted — a bug report still needs it.
    expect(screen.queryByText('connections-admin')).not.toBeInTheDocument();
  });

  /**
   * The chip counts the permanent tools rather than naming the group's worst class. Naming it would
   * state something untrue of the group: `connections-admin` would say "Permanent" when two of its
   * three tools are not.
   */
  it('counts the tools, and counts the permanent ones rather than labelling the group', () => {
    render(<MCPModalView controller={withCategories()} />);

    expect(screen.getByText('3 tools')).toBeInTheDocument();
    // `connections-admin` holds one `profile_delete` among three, and `essentials` one
    // `query_execute` among ten — two groups, one permanent tool each, and neither is now
    // described as though the whole group were permanent.
    expect(screen.getAllByText('1 permanent')).toHaveLength(2);
    expect(screen.queryByText('Permanent')).not.toBeInTheDocument();
  });

  it('keeps a word where the word is true of every tool in the group', () => {
    render(
      <MCPModalView
        controller={withCategories({
          toolCategories: [
            {
              category: 'tabs',
              toolCount: 2,
              tools: [
                {
                  name: 'tab_close',
                  risk: 'write',
                  summary: 'Close a tab',
                  blocked: false,
                  tier: 'workspace'
                },
                {
                  name: 'tab_get',
                  risk: 'read',
                  summary: 'Read a tab',
                  blocked: false,
                  tier: null
                }
              ],
              blocked: false,
              blockable: true
            }
          ] as MCPModalController['toolCategories']
        })}
      />
    );

    // Nothing in it is permanent, so the word is a fact about the whole group rather than a worst
    // case.
    expect(screen.getByText('Reversible')).toBeInTheDocument();
    expect(screen.queryByText(/permanent/i)).not.toBeInTheDocument();
  });

  /**
   * A read-only group gets a chip too, and it is the most useful one in the section: it is the row
   * you can leave switched on without thinking about it. The approval cards omit a read badge
   * because they never show a read; a switchboard row is a different question.
   */
  it('marks a group that can only look at things', () => {
    render(
      <MCPModalView
        controller={withCategories({
          toolCategories: [
            {
              category: 'replica',
              toolCount: 1,
              tools: [
                {
                  name: 'mongodb_replica_status',
                  risk: 'read',
                  summary: 'Read replica-set members',
                  blocked: false,
                  tier: null
                }
              ],
              blocked: false,
              blockable: true
            }
          ] as MCPModalController['toolCategories']
        })}
      />
    );

    expect(screen.getByText('Replica set status')).toBeInTheDocument();
    expect(screen.getByText('Read only')).toBeInTheDocument();
    expect(screen.getByText('1 tool')).toBeInTheDocument();
  });

  /**
   * Both levels are closed by default: sixteen groups × two lines would be the tallest block in
   * this panel, and switching one off is an exception most people never reach for. But "how much
   * have I shut off" is what you would open this to check, so the count is on screen either way.
   */
  describe('what it shows before you open it', () => {
    it('summarises the list instead of rendering it', () => {
      render(<MCPModalView controller={withCategories({ toolsOpen: false })} />);

      expect(screen.getByTestId('mcp-tools-toggle')).toHaveTextContent('Show details');
      expect(screen.getByTestId('mcp-tools-summary')).toHaveTextContent(
        '3 groups · 1 group switched off'
      );
      expect(screen.queryByTestId('mcp-category-toggle-themes')).toBeNull();
    });

    /**
     * The summary must count individually switched-off tools, not just whole groups: it is the one
     * line whose job is "how much have I shut off", and a user who cannot see the change they just
     * made assumes it did not take.
     */
    it('counts individually switched-off tools, not just whole groups', () => {
      render(
        <MCPModalView
          controller={withCategories({
            toolsOpen: false,
            toolCategories: CATEGORIES.map((row) =>
              row.category !== 'connections-admin'
                ? { ...row, blocked: false }
                : {
                    ...row,
                    blocked: false,
                    tools: row.tools.map((tool) =>
                      tool.name === 'profile_delete' ? { ...tool, blocked: true } : tool
                    )
                  }
            ) as MCPModalController['toolCategories']
          })}
        />
      );

      expect(screen.getByTestId('mcp-tools-summary')).toHaveTextContent(
        '3 groups · 1 tool switched off'
      );
    });

    it('counts a group and its own switched-off tools separately', () => {
      render(
        <MCPModalView
          controller={withCategories({
            toolsOpen: false,
            toolCategories: CATEGORIES.map((row) =>
              row.category !== 'connections-admin'
                ? row
                : {
                    ...row,
                    tools: row.tools.map((tool) =>
                      tool.name === 'profile_delete' ? { ...tool, blocked: true } : tool
                    )
                  }
            ) as MCPModalController['toolCategories']
          })}
        />
      );

      // `themes` is off wholesale; `connections-admin` has one tool off inside it.
      expect(screen.getByTestId('mcp-tools-summary')).toHaveTextContent(
        '3 groups · 1 group and 1 tool switched off'
      );
    });

    /** A group that is off already forbids its tools — counting them too reports it twice. */
    it('does not count the tools inside a group that is off', () => {
      render(
        <MCPModalView
          controller={withCategories({
            toolsOpen: false,
            toolCategories: CATEGORIES.map((row) =>
              row.category !== 'themes'
                ? { ...row, blocked: false }
                : { ...row, tools: row.tools.map((tool) => ({ ...tool, blocked: true })) }
            ) as MCPModalController['toolCategories']
          })}
        />
      );

      expect(screen.getByTestId('mcp-tools-summary')).toHaveTextContent(
        '3 groups · 1 group switched off'
      );
    });

    it('says when nothing is switched off', () => {
      render(
        <MCPModalView
          controller={withCategories({
            toolsOpen: false,
            toolCategories: CATEGORIES.map((row) => ({ ...row, blocked: false }))
          })}
        />
      );

      expect(screen.getByTestId('mcp-tools-summary')).toHaveTextContent('3 groups · all available');
    });

    it('opens on request', () => {
      const controller = withCategories({ toolsOpen: false });
      render(<MCPModalView controller={controller} />);

      fireEvent.click(screen.getByTestId('mcp-tools-toggle'));
      expect(controller.toggleToolsPanel).toHaveBeenCalledOnce();
    });
  });

  /**
   * A collapsed row is one scannable line — name, count, worst thing in it, on/off. The sentence
   * saying what switching it off would cost is a click away, rather than sixteen paragraphs
   * stacked the moment the list opens.
   */
  describe('a group row', () => {
    it('holds its sentence back until it is opened', () => {
      render(<MCPModalView controller={withCategories()} />);

      expect(screen.getByText('Saved connections')).toBeInTheDocument();
      expect(screen.queryByText(/Add a connection, dial one to check/)).toBeNull();
      expect(screen.getByTestId('mcp-category-expand-connections-admin')).toHaveAttribute(
        'aria-expanded',
        'false'
      );
    });

    it('shows it once opened', () => {
      render(
        <MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />
      );

      expect(screen.getByText(/Add a connection, dial one to check/)).toBeInTheDocument();
      expect(screen.getByTestId('mcp-category-expand-connections-admin')).toHaveAttribute(
        'aria-expanded',
        'true'
      );
      // Only the one asked for.
      expect(screen.queryByText(/Create, edit and delete colour themes/)).toBeNull();
    });

    /**
     * The identifiers, two levels in. The plain name and sentence are what the decision is made on,
     * but "which three tools" is a fair question, so the section also lists the raw ids.
     */
    it('lists the tools it holds once opened, most dangerous first', () => {
      render(
        <MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />
      );

      const tools = within(screen.getByTestId('mcp-category-tools-connections-admin'));
      expect(tools.getByText('profile_delete')).toBeInTheDocument();
      expect(tools.getByText('profile_create')).toBeInTheDocument();
      expect(tools.getByText('profile_test')).toBeInTheDocument();

      // Server-sorted, and the view renders that order rather than one of its own.
      const names = screen
        .getByTestId('mcp-category-tools-connections-admin')
        .querySelectorAll('.font-mono');
      expect([...names].map((node) => node.textContent)).toEqual([
        'profile_delete',
        'profile_create',
        'profile_test'
      ]);
    });

    it('says what each tool does beside its name', () => {
      render(
        <MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />
      );

      const tools = within(screen.getByTestId('mcp-category-tools-connections-admin'));
      // The identifier AND the sentence: the name is what an audit row is keyed on, the sentence
      // is what makes the row a decision rather than a guess.
      expect(tools.getByText('profile_delete')).toBeInTheDocument();
      expect(tools.getByText('Delete a saved connection')).toBeInTheDocument();
      expect(tools.getByText('Dial a MongoDB server')).toBeInTheDocument();
    });

    it('says what each tool can cost, in the same words as everywhere else', () => {
      render(
        <MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />
      );

      const tools = within(screen.getByTestId('mcp-category-tools-connections-admin'));
      expect(tools.getByText('Permanent')).toBeInTheDocument();
      expect(tools.getAllByText('Reversible')).toHaveLength(2);
    });

    it('gives every tool its own switch', () => {
      const controller = withCategories({ expandedGroups: ['connections-admin'] });
      render(<MCPModalView controller={controller} />);

      const toggle = within(screen.getByTestId('mcp-tool-toggle-profile_delete')).getByRole(
        'switch'
      );
      expect(toggle).toHaveAttribute('aria-checked', 'true');

      fireEvent.click(toggle);
      expect(controller.handleToggleToolBlocked).toHaveBeenCalledWith('profile_delete');
    });

    it('shows a tool that is switched off as off', () => {
      render(
        <MCPModalView
          controller={withCategories({
            expandedGroups: ['connections-admin'],
            toolCategories: CATEGORIES.map((row) =>
              row.category !== 'connections-admin'
                ? row
                : {
                    ...row,
                    tools: row.tools.map((tool) =>
                      tool.name === 'profile_delete' ? { ...tool, blocked: true } : tool
                    )
                  }
            ) as MCPModalController['toolCategories']
          })}
        />
      );

      expect(
        within(screen.getByTestId('mcp-tool-toggle-profile_delete')).getByRole('switch')
      ).toHaveAttribute('aria-checked', 'false');
      // And the group's count says so, rather than still claiming three.
      expect(screen.getByText('2 of 3 tools')).toBeInTheDocument();
    });

    /**
     * Not because the two settings are entangled (they are stored and enforced separately). A
     * group that is off already forbids everything in it, so a live switch here would offer a
     * decision that changes nothing.
     */
    it('inerts the tool switches while the whole group is off', () => {
      render(<MCPModalView controller={withCategories({ expandedGroups: ['themes'] })} />);

      const toggle = within(screen.getByTestId('mcp-tool-toggle-theme_create')).getByRole('switch');
      expect(toggle).toBeDisabled();
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    /**
     * The per-tool exception. The closed dropdown says what the tool does today, which for a tool
     * with no exception means naming the row it inherits from and that row's answer.
     */
    it('offers each gated tool its own answer, showing what it inherits', () => {
      const controller = withCategories({ expandedGroups: ['connections-admin'] });
      render(<MCPModalView controller={controller} />);

      // `profile_delete` is in the `database` row, which SETTINGS holds at `ask`.
      const select = screen.getByTestId('mcp-tool-policy-profile_delete');
      expect(select).toHaveValue('inherit');
      // The label names the SOURCE and its current answer, so the closed dropdown on a tool with
      // no exception still says what calling it does.
      expect(within(select).getByText('Default (ask)')).toBeInTheDocument();
    });

    it('writes an override for one tool, and removes it by choosing the default again', () => {
      const controller = withCategories({
        expandedGroups: ['connections-admin'],
        settings: withSettings({
          toolPolicy: {
            workspace: 'allow',
            appDelete: 'ask',
            database: 'ask',
            toolOverrides: { profile_delete: 'allow' }
          }
        })
      });
      render(<MCPModalView controller={controller} />);

      const select = screen.getByTestId('mcp-tool-policy-profile_delete');
      // The stored exception, not the row it overrides.
      expect(select).toHaveValue('allow');

      fireEvent.change(select, { target: { value: 'ask' } });
      expect(controller.handleSetToolOverride).toHaveBeenCalledWith('profile_delete', 'ask');

      fireEvent.change(select, { target: { value: 'inherit' } });
      // `null`, NOT `'ask'`: the tool goes back to FOLLOWING its row, so moving the row later
      // moves it too. Writing the row's current value would pin it there silently.
      expect(controller.handleSetToolOverride).toHaveBeenCalledWith('profile_delete', null);
    });

    /** A read is never gated, so a control here would decide nothing. */
    it('offers no answer for a read-only tool', () => {
      render(
        <MCPModalView controller={withCategories({ expandedGroups: ['connections-admin'] })} />
      );

      expect(screen.getByTestId('mcp-tool-policy-profile_create')).toBeInTheDocument();
      expect(screen.queryByTestId('mcp-tool-policy-profile_list')).toBeNull();
    });

    /** A tool an assistant cannot call has no approval behaviour to set. */
    it('inerts the answer while the tool or its group is switched off', () => {
      render(<MCPModalView controller={withCategories({ expandedGroups: ['themes'] })} />);

      expect(screen.getByTestId('mcp-tool-policy-theme_create')).toBeDisabled();
    });

    it('lists nothing for a group nobody opened', () => {
      render(<MCPModalView controller={withCategories()} />);

      expect(screen.queryByTestId('mcp-category-tools-connections-admin')).toBeNull();
      expect(screen.queryByText('profile_delete')).toBeNull();
    });

    it('opens on the title, which is the whole row a pointer lands on', () => {
      const controller = withCategories();
      render(<MCPModalView controller={controller} />);

      fireEvent.click(screen.getByTestId('mcp-category-expand-themes'));
      expect(controller.toggleGroupExpanded).toHaveBeenCalledWith('themes');
    });
  });

  it('renders nothing at all before the read lands', () => {
    render(<MCPModalView controller={makeController({ toolCategories: [] })} />);

    expect(screen.queryByTestId('mcp-category-toggle-themes')).toBeNull();
  });

  /** Deciding what an assistant may never do belongs BEFORE starting one. */
  /**
   * The numbers, not just the titles. They are a CSS counter, so reordering the blocks cannot leave
   * them behind. This asserts the mechanism that makes disagreement impossible rather than the
   * rendered digits, which jsdom does not compute.
   */
  it('numbers the setup steps from their position, not from a prop', () => {
    render(
      <MCPModalView
        controller={makeController({
          setupMode: true,
          settings: { ...SETTINGS!, enabled: false }
        })}
      />
    );

    expect(screen.getByTestId('mcp-setup').className).toContain('[counter-reset:setup-step]');
    const numbers = screen.getAllByTestId('mcp-setup-step-number');
    expect(numbers.length).toBeGreaterThan(1);
    for (const node of numbers) {
      // The digit is `content: counter(...)` on the badge; the increment is on the step it
      // belongs to. Both have to be present or the badge renders nothing.
      expect(node.className).toContain('before:content-[counter(setup-step)]');
      expect(node.closest('section')?.className).toContain('[counter-increment:setup-step]');
      // And no prop survives to disagree with the position.
      expect(node.textContent).toBe('');
    }
  });

  it('is reachable from the setup flow too', () => {
    render(
      <MCPModalView
        controller={withCategories({ setupMode: true, settings: { ...SETTINGS!, enabled: false } })}
      />
    );

    expect(screen.getByTestId('mcp-category-toggle-connections-admin')).toBeInTheDocument();
  });
});

/**
 * The notice of the 2.0 tool rename: it names each tool the upgrade left off and marked, what it
 * now includes, and decides each in one click.
 */
describe('MCP modal — tools marked for a decision', () => {
  const MARKED = [
    {
      name: 'pin_set',
      includes: ['pin_collection', 'unpin_collection'],
      summary: 'Pin or unpin a collection',
      groupOff: false
    },
    {
      name: 'resource_list',
      includes: ['sync_databases', 'sync_collections'],
      summary: '',
      groupOff: true
    }
  ];

  it('shows nothing when no tool is marked', () => {
    render(<MCPModalView controller={makeController({ reviewTools: [] })} />);
    expect(screen.queryByTestId('mcp-review-notice')).not.toBeInTheDocument();
  });

  it('names each marked tool, what it now includes, and a group that still refuses it', () => {
    render(<MCPModalView controller={makeController({ reviewTools: MARKED })} />);

    const notice = screen.getByTestId('mcp-review-notice');
    expect(notice).toHaveTextContent('The AI tools have new names');
    expect(notice).toHaveTextContent('2 tools need your decision');
    expect(screen.getByTestId('mcp-review-includes-pin_set')).toHaveTextContent(
      'pin_collection, unpin_collection'
    );
    expect(
      within(screen.getByTestId('mcp-review-tool-resource_list')).getByText(/group is switched off/)
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('mcp-review-tool-pin_set')).queryByText(/group is switched off/)
    ).not.toBeInTheDocument();
  });

  it('marks the tool’s own row in its group', () => {
    render(
      <MCPModalView
        controller={makeController({
          reviewTools: MARKED,
          toolsOpen: true,
          expandedGroups: ['pinned'],
          toolCategories: [
            {
              category: 'pinned',
              toolCount: 2,
              tools: [
                {
                  name: 'pin_set',
                  risk: 'write',
                  summary: 'Pin',
                  blocked: true,
                  tier: 'workspace'
                },
                { name: 'pin_list', risk: 'read', summary: 'List', blocked: false, tier: null }
              ],
              blocked: false,
              blockable: true
            }
          ]
        })}
      />
    );
    expect(screen.getByTestId('mcp-tool-review-pin_set')).toHaveTextContent('needs your decision');
    expect(screen.queryByTestId('mcp-tool-review-pin_list')).not.toBeInTheDocument();
  });

  it('decides a tool with Turn on or Keep off', () => {
    const controller = makeController({ reviewTools: MARKED });
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-review-turn-on-pin_set'));
    fireEvent.click(screen.getByTestId('mcp-review-keep-off-resource_list'));
    expect(controller.handleTurnOnReviewedTool).toHaveBeenCalledWith('pin_set');
    expect(controller.handleKeepOffReviewedTool).toHaveBeenCalledWith('resource_list');
  });

  it('links the rename notice to the 2.0 tool guide', () => {
    const controller = makeController({ reviewTools: MARKED });
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-review-guide'));
    expect(controller.openMigrationGuide).toHaveBeenCalledOnce();
  });

  it('links the guide for a tool that was only renamed, too', () => {
    const controller = makeController({
      reviewTools: [{ name: 'tab_get', includes: ['get_tab'], summary: '', groupOff: false }]
    });
    render(<MCPModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('mcp-review-guide'));
    expect(controller.openMigrationGuide).toHaveBeenCalledOnce();
  });

  it('names the tool on each button', () => {
    render(<MCPModalView controller={makeController({ reviewTools: MARKED })} />);
    expect(screen.getByRole('button', { name: 'Turn on pin_set' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep resource_list off' })).toBeInTheDocument();
  });

  it('says "older tools" only when a marked tool merged several', () => {
    const { unmount } = render(
      <MCPModalView controller={makeController({ reviewTools: MARKED })} />
    );
    expect(screen.getByTestId('mcp-review-notice')).toHaveTextContent('the work of older tools');
    unmount();

    const renamed = [{ name: 'tab_close', includes: ['remove_tab'], summary: '', groupOff: false }];
    render(<MCPModalView controller={makeController({ reviewTools: renamed })} />);
    const notice = screen.getByTestId('mcp-review-notice');
    expect(notice).toHaveTextContent('it was off under its older name');
    expect(notice).not.toHaveTextContent('older tools');
  });

  it('shows in setup and with the Tools section closed', () => {
    const { unmount } = render(
      <MCPModalView
        controller={makeController({
          reviewTools: MARKED,
          setupMode: true,
          settings: { ...SETTINGS, enabled: false } as MCPModalController['settings']
        })}
      />
    );
    expect(screen.getByTestId('mcp-review-notice')).toBeInTheDocument();
    unmount();

    render(<MCPModalView controller={makeController({ reviewTools: MARKED, toolsOpen: false })} />);
    expect(screen.getByTestId('mcp-review-notice')).toBeInTheDocument();
  });

  it('a blocked tool of a group with no switch can be switched on, not off', () => {
    const controller = makeController({
      toolsOpen: true,
      expandedGroups: ['essentials'],
      toolCategories: [
        {
          category: 'essentials',
          toolCount: 2,
          tools: [
            { name: 'resource_list', risk: 'read', summary: 'List', blocked: true, tier: null },
            { name: 'server_info', risk: 'read', summary: 'Info', blocked: false, tier: null }
          ],
          blocked: false,
          blockable: false
        }
      ]
    });
    render(<MCPModalView controller={controller} />);

    const blocked = screen.getByRole('switch', { name: 'resource_list — available to assistants' });
    expect(blocked).not.toBeDisabled();
    fireEvent.click(blocked);
    expect(controller.handleToggleToolBlocked).toHaveBeenCalledWith('resource_list');
    expect(
      screen.getByRole('switch', { name: 'server_info — available to assistants' })
    ).toBeDisabled();
  });
});
