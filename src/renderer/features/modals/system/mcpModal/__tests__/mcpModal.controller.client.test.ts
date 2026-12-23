/**
 * The MCP modal controller. Settings and the access log come off the controller's `createQuery`
 * reads, fed here through the query fetcher plus a synchronous `setData`. Every write invalidates
 * the matching query, which these tests spy on.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { cachedSqlDatabasesQuery } from '@renderer/data/queries/catalog/sqlCachedObjects';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import {
  mcpPermissionTiersQuery,
  mcpSettingsQuery,
  mcpToolCategoriesQuery
} from '@renderer/data/queries/mcp';
import { mcpModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.controller';
import type { MCPSettings } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import type { MCPScope } from '@shared/mcp/mcpScope';
import { fakeCatalogRoutes, profilesFrom } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { cachedResourcesFrom } from '../../../../../../../.storybook/fixtures/catalogFromTree';

const SETTINGS = {
  enabled: true,
  reviewModeEnabled: false,
  url: 'http://localhost:9090/mcp',
  token: 'abc123',
  port: null,
  activePort: 9090,
  scope: { mode: 'all', connections: [] },
  // The reserved per-tool map is present on purpose: every policy write has to carry it through.
  toolPolicy: {
    workspace: 'allow',
    appDelete: 'ask',
    database: 'ask',
    toolOverrides: { drop_database: 'ask' }
  },
  activityArgsMode: 'summary',
  skipQueryTabs: false
} as unknown as MCPSettings;

/** Two connections and their databases: what the access picker renders from. */
const CONNECTIONS = [
  { id: 'c1', name: 'Staging', databases: [{ name: 'shop' }, { name: 'admin' }] },
  { id: 'c2', name: 'Production', databases: [{ name: 'payroll' }] }
];

function withScope(scope: MCPScope): MCPSettings {
  return { ...SETTINGS, scope } as unknown as MCPSettings;
}

type Call = { procedure: string; input: unknown };

function makeDeps(opts?: { fail?: unknown; hold?: boolean }) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  /** `hold: true` parks each mutation until `release(i)`, for the in-flight cases. */
  const held: Array<() => void> = [];

  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      if (opts?.fail !== undefined) throw opts.fail;
      if (opts?.hold) await new Promise<void>((resolve) => held.push(resolve));
      return { success: true };
    }
  });

  const deps = {
    trpc: {
      mcp: {
        // The olas `createQuery` fetchers fire at construction; `make` patches `setData` on top
        // so the synchronous reads below agree with what the fetcher resolves to.
        getSettings: { query: vi.fn(async () => settingsHolder) },
        updateSettings: record('updateSettings'),
        regenerateToken: record('regenerateToken'),
        restartServer: record('restartServer')
      },
      providerProfiles: fakeProfileRoutes(() => treeHolder),
      // Each connection's databases are its cached rows.
      providerCatalog: fakeCatalogRoutes(() => treeHolder)
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    drawer: { open: vi.fn(), close: vi.fn(), isOpen: () => false, openDrawers: signal([]) },
    confirm: { ask: vi.fn(async () => true) },
    diagnostics: {} as never,
    clipboard,
    dialog: {} as never,
    formatter: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return {
    deps,
    calls,
    toast,
    clipboard,
    modals: deps['modals'] as { close: MockInstance; openRegistry: MockInstance },
    drawer: deps['drawer'] as { open: MockInstance },
    release: (i: number) => held[i]?.()
  };
}

/** Read by the olas fetcher; `make` sets it so a construction (or invalidate) refetch agrees. */
let settingsHolder: MCPSettings | undefined = SETTINGS;
/** The write path's `mcpSettingsQuery.invalidate()`. */
let invalidateSettings: MockInstance;

beforeEach(() => {
  settingsHolder = SETTINGS;
  invalidateSettings = vi
    .spyOn(mcpSettingsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  invalidateSettings.mockRestore();
});

/** The nested tree the profiles and the cached rows are read off. */
let treeHolder: unknown[] = CONNECTIONS;

/** `null` means settings have not loaded yet: the read stays `undefined`. */
function make(
  deps: Record<string, unknown>,
  settings: MCPSettings | null = SETTINGS,
  tree: unknown[] = CONNECTIONS
) {
  settingsHolder = settings ?? undefined;
  treeHolder = tree;
  const c = createTestController(mcpModalController, {
    deps: deps as never,
    props: { modalId: 'mcp-modal' }
  });
  // The olas `mcp.getSettings` read, patched for a synchronous read (the
  // fetchers agree). Settings are left unpatched when they have not "arrived" yet.
  if (settings !== null) mcpSettingsQuery.setData(() => settings);
  profilesQuery.setData(() => profilesFrom(tree) as never);
  // The picker lists every engine's profiles from the summaries.
  providerProfilesListQuery.setData(
    () =>
      (profilesFrom(tree) as Array<{ id: string; name: string; color?: string | null }>).map(
        (row, sortOrder) => ({
          id: row.id,
          providerId: 'mongodb',
          name: row.name,
          color: row.color ?? null,
          sortOrder,
          configRevision: 1,
          availability: 'available' as const
        })
      ) as never
  );
  cachedSqlDatabasesQuery.setData(() => []);
  cachedResourcesQuery.setData(() => cachedResourcesFrom(tree, { pageSize: 500 }).items as never);
  return c;
}

describe('mcpModalController — a cover by AI Activity', () => {
  afterEach(() => publishTopModal(null));

  it('comes back with the port being typed and the sections that were open', () => {
    const entry = { id: 'mcp-modal', props: {} };
    publishTopModal(entry);
    const first = make(makeDeps().deps);
    first.api.handlePortChange('80');
    first.api.toggleToolsPanel();
    first.api.toggleConnectPanel();
    first.api.toggleGroupExpanded('write');
    first.api.handleOpenLogs();
    // AI Activity covers it: its controller goes.
    publishTopModal({ id: 'ai-activity', props: {} });
    first.dispose();

    publishTopModal(entry);
    const second = make(makeDeps().deps);
    expect(second.api.portValue.value).toBe('80');
    expect(second.api.toolsOpen.value).toBe(true);
    expect(second.api.connectOpen.value).toBe(true);
    expect(second.api.expandedGroups.value).toEqual(['write']);
    second.dispose();

    // A new open of the modal is a new entry, and starts from the stored settings.
    publishTopModal({ id: 'mcp-modal', props: {} });
    const fresh = make(makeDeps().deps);
    expect(fresh.api.portValue.value).not.toBe('80');
    fresh.dispose();
  });
});

describe('mcpModalController — connection details', () => {
  it('opens the site guide for clients moving from the 1.x tool names', async () => {
    const { deps } = makeDeps();
    const openUrl = vi.fn(async (_url: string) => {});
    const c = make({ ...deps, opener: { openUrl } });
    await c.api.openMigrationGuide();
    expect(openUrl).toHaveBeenCalledWith('https://monghoul.com/docs/reference/mcp-2-migration/');
    c.dispose();
  });

  it('exposes the bare server url once settings arrive — no token in it', () => {
    const { deps } = makeDeps();
    const c = make(deps, null);
    expect(c.api.serverUrl.value).toBe('');
    expect(c.api.snippets.value).toEqual([]);

    mcpSettingsQuery.setData(() => SETTINGS);

    expect(c.api.serverUrl.value).toBe('http://localhost:9090/mcp');
    expect(c.api.serverUrl.value).not.toContain('token');
    c.dispose();
  });

  it('offers one snippet per documented client, each carrying the url', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    expect(c.api.snippets.value.map((snippet) => snippet.id)).toEqual([
      'claude-code',
      'claude-desktop',
      'cursor',
      'windsurf',
      'codex',
      'gemini'
    ]);
    for (const snippet of c.api.snippets.value) {
      expect(snippet.command).toContain('http://localhost:9090/mcp');
      expect(snippet.command).toContain('abc123');
    }
    c.dispose();
  });

  /**
   * The token is a bearer secret, so it belongs in a header. Every documented client can set one:
   * Codex through `http_headers` in its `config.toml`. No snippet puts the token in a URL, which
   * shell history and config files keep. The sidecar still takes `?token=` from an older setup.
   */
  it('puts the token in an Authorization header for every client, Codex included', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    for (const snippet of c.api.snippets.value) {
      expect({ id: snippet.id, header: snippet.command.includes('Bearer abc123') }).toEqual({
        id: snippet.id,
        header: true
      });
      expect(snippet.command).not.toContain('?token=');
    }
    const codex = c.api.snippets.value.find((snippet) => snippet.id === 'codex');
    expect(codex?.command).toBe(
      [
        '[mcp_servers.monghoul]',
        'url = "http://localhost:9090/mcp"',
        'http_headers = { Authorization = "Bearer abc123" }'
      ].join('\n')
    );
    expect(codex?.note).toBe('Add this to ~/.codex/config.toml.');
    c.dispose();
  });

  it('keeps the JSON snippets parseable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const desktop = c.api.snippets.value.find((snippet) => snippet.id === 'claude-desktop');
    expect(JSON.parse(desktop?.command ?? '')).toEqual({
      mcpServers: {
        monghoul: {
          transport: 'http',
          url: 'http://localhost:9090/mcp',
          headers: { Authorization: 'Bearer abc123' }
        }
      }
    });
    c.dispose();
  });

  it('rebuilds the snippets when the token is regenerated', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    mcpSettingsQuery.setData(() => ({ ...SETTINGS, token: 'rotated' }) as MCPSettings);

    expect(c.api.serverUrl.value).toBe('http://localhost:9090/mcp');
    expect(c.api.snippets.value[0]?.command).toContain('Bearer rotated');
    c.dispose();
  });

  it('starts on the Claude Code tab and follows the user', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.activeSnippet.value).toBe('claude-code');
    c.api.activeSnippet.set('cursor');
    expect(c.api.activeSnippet.value).toBe('cursor');
    c.dispose();
  });
});

describe('mcpModalController — copying', () => {
  it('copies, ticks the field, and clears the tick after two seconds', async () => {
    vi.useFakeTimers();
    const { deps, clipboard } = makeDeps();
    const c = make(deps);

    await c.api.copyToClipboard('some text', 'url');

    expect(clipboard.writeText).toHaveBeenCalledWith('some text');
    expect(c.api.copiedField.value).toBe('url');

    vi.advanceTimersByTime(2000);
    expect(c.api.copiedField.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });

  it('does not tick the field when the clipboard write is rejected', async () => {
    const { deps, clipboard, toast } = makeDeps();
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    const c = make(deps);

    await c.api.copyToClipboard('some text', 'url');

    expect(c.api.copiedField.value).toBe(null);
    expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    c.dispose();
  });

  it('restarts the tick when a second field is copied', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps();
    const c = make(deps);

    await c.api.copyToClipboard('a', 'url');
    vi.advanceTimersByTime(1500);
    await c.api.copyToClipboard('b', 'token');
    vi.advanceTimersByTime(1500);

    // The first field's timer must not clear the second field's tick.
    expect(c.api.copiedField.value).toBe('token');
    vi.advanceTimersByTime(500);
    expect(c.api.copiedField.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });
});

describe('mcpModalController — settings writes', () => {
  it('toggles the server off and refreshes the footer copy', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleToggleEnabled();

    expect(calls).toEqual([{ procedure: 'updateSettings', input: { enabled: false } }]);
    expect(invalidateSettings).toHaveBeenCalled();
    c.dispose();
  });

  it('does not toggle before settings load', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, null);

    await c.api.handleToggleEnabled();
    expect(calls).toEqual([]);
    c.dispose();
  });

  it('moves one permission row and leaves the other rows and the overrides alone', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    // Silencing the local deletions must leave `database` where it was, which a single destructive
    // switch could not do.
    await c.api.handleSetPolicy('appDelete', 'allow');

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          toolPolicy: {
            workspace: 'allow',
            appDelete: 'allow',
            database: 'ask',
            // Carried through untouched: no control here can see it, and dropping the key would
            // be indistinguishable from clearing it if the router did not treat absence as
            // "keep". Sending it back is what makes that independent of the router's rule.
            toolOverrides: { drop_database: 'ask' }
          }
        }
      }
    ]);
    c.dispose();
  });

  /**
   * The per-tool escape hatch is the durable answer to "stop asking me about this one thing":
   * session trust dies with the connection, and moving a row moves forty tools.
   */
  it('writes one tool’s own answer without touching the rows', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleSetToolOverride('mongodb_database_copy', 'allow');

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          toolPolicy: {
            workspace: 'allow',
            appDelete: 'ask',
            database: 'ask',
            // The stored one kept, the new one beside it.
            toolOverrides: { drop_database: 'ask', mongodb_database_copy: 'allow' }
          }
        }
      }
    ]);
    c.dispose();
  });

  /**
   * `null` REMOVES the exception rather than pinning the tool to its row's current value, and the
   * key has to be SENT for that to land: `MCPSettingsRepository.save` keeps the stored map when
   * `toolOverrides` is absent, which is what lets the tier dropdowns write three decisions without
   * deleting a map they do not show. A writer that removes an entry and omits the key writes
   * nothing at all.
   */
  it('removes one exception by sending the map without it', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleSetToolOverride('drop_database', null);

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask', toolOverrides: {} }
        }
      }
    ]);
    c.dispose();
  });

  it('clears every exception with one write', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleClearToolOverrides();

    expect(calls[0]?.input).toEqual({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask', toolOverrides: {} }
    });
    c.dispose();
  });

  /**
   * The list the Permissions section states its exceptions from. The control that writes one is in
   * the Tools section two levels of disclosure in, so a rule whose exceptions are invisible from
   * the rule is how someone comes to believe a setting is not being honoured.
   */
  it('publishes the exceptions in force, by name', async () => {
    const { deps } = makeDeps();
    const c = make(deps);

    expect(c.api.toolOverrides.value).toEqual([{ tool: 'drop_database', decision: 'ask' }]);
    c.dispose();
  });

  it('refuses an override write before the settings have loaded, and for an empty name', async () => {
    const { deps, calls } = makeDeps();
    const unloaded = make(deps, null);
    await unloaded.api.handleSetToolOverride('mongodb_database_copy', 'allow');
    await unloaded.api.handleClearToolOverrides();
    expect(calls).toEqual([]);
    unloaded.dispose();

    const c = make(deps);
    await c.api.handleSetToolOverride('', 'allow');
    expect(calls).toEqual([]);
    c.dispose();
  });

  it('gates the policy writes on settings having loaded', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, null);

    await c.api.handleSetPolicy('workspace', 'ask');
    await c.api.handleSetArgsMode('full');
    expect(calls).toEqual([]);
    c.dispose();
  });

  it('writes the args-recording mode on its own', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleSetArgsMode('full');

    expect(calls).toEqual([{ procedure: 'updateSettings', input: { activityArgsMode: 'full' } }]);
    c.dispose();
  });

  it('flips the tabless-query switch, and sends nothing else with it', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleToggleSkipQueryTabs();
    expect(calls).toEqual([{ procedure: 'updateSettings', input: { skipQueryTabs: true } }]);

    // Reads the STORED value each time rather than a local one, so a second click off a
    // refreshed setting turns it back off rather than writing `true` again.
    mcpSettingsQuery.setData(() => ({ ...SETTINGS, skipQueryTabs: true }) as MCPSettings);
    await c.api.handleToggleSkipQueryTabs();
    expect(calls[1]).toEqual({ procedure: 'updateSettings', input: { skipQueryTabs: false } });
    c.dispose();
  });

  it('lists the marked tools with what each now includes', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          blockedTools: ['pin_set', 'tab_close'],
          toolsToReview: ['pin_set']
        }) as MCPSettings
    );

    expect(c.api.reviewTools.value).toEqual([
      {
        name: 'pin_set',
        includes: ['pin_collection', 'unpin_collection'],
        summary: '',
        groupOff: false
      }
    ]);
    c.dispose();
  });

  it('Turn on unblocks a marked tool and clears its mark in one write; Keep off clears the mark', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          blockedTools: ['pin_set', 'tab_close', 'panel_split'],
          toolsToReview: ['pin_set', 'panel_split']
        }) as MCPSettings
    );

    await c.api.handleTurnOnReviewedTool('pin_set');
    expect(calls[0]).toEqual({
      procedure: 'updateSettings',
      input: { blockedTools: ['tab_close', 'panel_split'], toolsToReview: ['panel_split'] }
    });
    // The stored state after the first decision: the write refreshed the read.
    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          blockedTools: ['tab_close', 'panel_split'],
          toolsToReview: ['panel_split']
        }) as MCPSettings
    );
    await c.api.handleKeepOffReviewedTool('panel_split');
    expect(calls[1]).toEqual({ procedure: 'updateSettings', input: { toolsToReview: [] } });
    c.dispose();
  });

  it('names the summary and a switched-off group from the categories read', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    mcpToolCategoriesQuery.setData(
      () =>
        [
          {
            category: 'pinned',
            toolCount: 1,
            tools: [{ name: 'pin_set', risk: 'write', summary: 'Pin', blocked: true, tier: null }],
            blocked: true,
            blockable: true
          }
        ] as never
    );
    mcpSettingsQuery.setData(
      () => ({ ...SETTINGS, blockedTools: ['pin_set'], toolsToReview: ['pin_set'] }) as MCPSettings
    );

    expect(c.api.reviewTools.value).toEqual([
      {
        name: 'pin_set',
        includes: ['pin_collection', 'unpin_collection'],
        summary: 'Pin',
        groupOff: true
      }
    ]);
    c.dispose();
  });

  it('reads the categories and the tiers again after a decision', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const categories = vi
      .spyOn(mcpToolCategoriesQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const tiers = vi
      .spyOn(mcpPermissionTiersQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    mcpSettingsQuery.setData(
      () => ({ ...SETTINGS, blockedTools: ['pin_set'], toolsToReview: ['pin_set'] }) as MCPSettings
    );

    await c.api.handleTurnOnReviewedTool('pin_set');
    expect(categories).toHaveBeenCalled();
    expect(tiers).toHaveBeenCalled();
    categories.mockRestore();
    tiers.mockRestore();
    c.dispose();
  });

  it('two quick decisions both hold: the second write starts from the first', async () => {
    const { deps, calls, release } = makeDeps({ hold: true });
    const c = make(deps);
    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          blockedTools: ['pin_set', 'tab_close', 'panel_split'],
          toolsToReview: ['pin_set', 'panel_split']
        }) as MCPSettings
    );

    // The read is not refreshed between the clicks: the invalidate is a no-op here.
    const first = c.api.handleTurnOnReviewedTool('pin_set');
    const second = c.api.handleTurnOnReviewedTool('panel_split');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release(0);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    release(1);
    await Promise.all([first, second]);

    expect(calls[1]).toEqual({
      procedure: 'updateSettings',
      input: { blockedTools: ['tab_close'], toolsToReview: [] }
    });
    c.dispose();
  });

  it('a row switch then a decision keeps the switch', async () => {
    const { deps, calls, release } = makeDeps({ hold: true });
    const c = make(deps);
    mcpSettingsQuery.setData(
      () => ({ ...SETTINGS, blockedTools: ['pin_set'], toolsToReview: ['pin_set'] }) as MCPSettings
    );

    const block = c.api.handleToggleToolBlocked('tab_close');
    const decide = c.api.handleTurnOnReviewedTool('pin_set');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release(0);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    release(1);
    await Promise.all([block, decide]);

    expect(calls[1]).toEqual({
      procedure: 'updateSettings',
      input: { blockedTools: ['tab_close'], toolsToReview: [] }
    });
    c.dispose();
  });

  it('writes no toggle before the settings have arrived', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, null);

    await c.api.handleToggleSkipQueryTabs();
    expect(calls).toEqual([]);
    c.dispose();
  });

  it('reads "every query is gated anyway" through the override, not just the row', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    // The `database` row is `ask` in the fixture, so every query opens its review tab.
    expect(c.api.queriesAlwaysAsk.value).toBe(true);

    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'allow' }
        }) as MCPSettings
    );
    expect(c.api.queriesAlwaysAsk.value).toBe(false);

    // An override on this one tool wins over its row in both directions. That is exactly the user
    // the note would otherwise mislead.
    mcpSettingsQuery.setData(
      () =>
        ({
          ...SETTINGS,
          toolPolicy: {
            workspace: 'allow',
            appDelete: 'ask',
            database: 'allow',
            toolOverrides: { query_execute: 'ask' }
          }
        }) as MCPSettings
    );
    expect(c.api.queriesAlwaysAsk.value).toBe(true);
    c.dispose();
  });

  it('opens the Logs modal on its AI half, without closing itself', async () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);

    c.api.handleOpenLogs();

    // Its own window: it does not open the Logs modal.
    expect(modals.openRegistry).toHaveBeenCalledWith('ai-activity', {});
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('saves a port in range, and clears it when the field is emptied', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    c.api.handlePortChange('8080');
    await c.api.handlePortCommit();

    // Emptying it writes `null`: "no fixed port, pick one" is a real value, not an absence. The
    // stub does not feed the write back into the settings signal, so the stored port here is still
    // the fixture's `null`; the case below covers the no-op that produces.
    expect(calls.map((call) => call.input)).toEqual([{ port: 8080 }]);
    c.dispose();
  });

  it('writes null when a set port is cleared', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { ...SETTINGS, port: 8080 });

    c.api.handlePortChange('');
    await c.api.handlePortCommit();

    expect(calls.map((call) => call.input)).toEqual([{ port: null }]);
    c.dispose();
  });

  /**
   * The field must not write per keystroke: `8080` produces `8` first, which is under 1024, so the
   * write would be dropped and the controlled input would put the previous value back. The digit
   * would vanish, and so would every one after it.
   */
  it('does not write until the edit is committed, so a half-typed port is not a port', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    c.api.handlePortChange('8');
    c.api.handlePortChange('80');
    c.api.handlePortChange('808');
    c.api.handlePortChange('8080');
    expect(calls).toEqual([]);

    // And the box shows what was typed throughout, rather than snapping back.
    expect(c.api.portValue.peek()).toBe('8080');

    await c.api.handlePortCommit();
    expect(calls.map((call) => call.input)).toEqual([{ port: 8080 }]);
    c.dispose();
  });

  it('refuses a committed port outside 1024–65535, and says so', async () => {
    // A refusal reverts the box and explains; it never drops the value silently.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    c.api.handlePortChange('80');
    await c.api.handlePortCommit();
    c.api.handlePortChange('70000');
    await c.api.handlePortCommit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledTimes(2);
    // Back to the stored value, not a number that was never saved: an empty box, since this install
    // has no fixed port.
    expect(c.api.portValue.peek()).toBe('');
    c.dispose();
  });

  it('writes nothing when the committed value is what is already stored', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { ...SETTINGS, port: 8080 });

    c.api.handlePortChange('8080');
    await c.api.handlePortCommit();

    expect(calls).toEqual([]);
    c.dispose();
  });

  it('reads the server state, and a Retry restarts it once and reads it again', async () => {
    const { deps, calls, release } = makeDeps({ hold: true });
    const failed = { state: 'failed', reason: 'Port 27320 is in use or blocked.' } as const;
    const c = make(deps, { ...SETTINGS, enabled: true, server: failed } as MCPSettings);
    expect(c.api.server.value).toEqual(failed);

    const first = c.api.handleRetryStart();
    expect(c.api.retrying.value).toBe(true);
    // A second click while the first is in flight restarts nothing more.
    await c.api.handleRetryStart();
    release(0);
    await first;

    expect(calls.map((call) => call.procedure)).toEqual(['restartServer']);
    expect(invalidateSettings).toHaveBeenCalled();
    expect(c.api.retrying.value).toBe(false);
    c.dispose();
  });

  it('says so when a Retry is refused, and lets the user try again', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('The sidecar is gone.') });
    const c = make(deps, { ...SETTINGS, enabled: true } as MCPSettings);

    await c.api.handleRetryStart();

    expect(toast.error).toHaveBeenCalledWith('AI access could not start', {
      detail: 'The sidecar is gone.'
    });
    expect(c.api.retrying.value).toBe(false);
    c.dispose();
  });

  it('regenerates the token and refreshes settings', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleRegenerateToken();

    expect(calls.map((call) => call.procedure)).toEqual(['regenerateToken']);
    expect(invalidateSettings).toHaveBeenCalled();
    c.dispose();
  });
});

describe('mcpModalController — the access scope', () => {
  it('shows every connection as in scope while access is unrestricted', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    expect(c.api.scopeRestricted.value).toBe(false);
    expect(c.api.scopeRows.value.map((row) => [row.name, row.state])).toEqual([
      ['Staging', 'all'],
      ['Production', 'all']
    ]);
    c.dispose();
  });

  it('restricting keeps the picks, so a round trip through "all" loses nothing', async () => {
    const { deps, calls } = makeDeps();
    const scope: MCPScope = { mode: 'all', connections: [{ connectionId: 'c1', databases: null }] };
    const c = make(deps, withScope(scope));

    await c.api.handleToggleScopeRestricted();

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: null }] }
        }
      }
    ]);
    c.dispose();
  });

  it('marks the tri-state per connection once restricted', () => {
    const { deps } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c1', databases: ['shop'] }]
      })
    );

    expect(c.api.scopeRestricted.value).toBe(true);
    const [staging, production] = c.api.scopeRows.value;
    expect(staging?.state).toBe('partial');
    expect(staging?.databases).toEqual([
      { name: 'shop', allowed: true },
      { name: 'admin', allowed: false }
    ]);
    expect(production?.state).toBe('none');
    expect(production?.databases).toEqual([{ name: 'payroll', allowed: false }]);
    c.dispose();
  });

  it('ticking a connection writes it as "every database"', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, withScope({ mode: 'selected', connections: [] }));

    await c.api.handleToggleConnectionScope('c2');

    expect(calls[0]?.input).toEqual({
      scope: { mode: 'selected', connections: [{ connectionId: 'c2', databases: null }] }
    });
    c.dispose();
  });

  it('unticking one database of an allowed connection pins the others', async () => {
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({ mode: 'selected', connections: [{ connectionId: 'c1', databases: null }] })
    );

    // The known-databases list comes from the rows, so "all minus admin" resolves
    // to the connection's synced databases rather than an empty list.
    await c.api.handleToggleDatabaseScope('c1', 'admin');

    expect(calls[0]?.input).toEqual({
      scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop'] }] }
    });
    c.dispose();
  });

  it('shows the new state before the write lands, and chains the next tick onto it', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, withScope({ mode: 'selected', connections: [] }));

    const first = c.api.handleToggleConnectionScope('c1');
    // Optimistic: the row flips without waiting for the round trip.
    expect(c.api.scopeRows.value[0]?.state).toBe('all');

    const second = c.api.handleToggleConnectionScope('c2');
    await Promise.all([first, second]);

    // The second write carries both connections: it built on the pending value,
    // not on the server scope, which no refetch had updated yet.
    expect(calls.map((call) => call.input)).toEqual([
      { scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: null }] } },
      {
        scope: {
          mode: 'selected',
          connections: [
            { connectionId: 'c1', databases: null },
            { connectionId: 'c2', databases: null }
          ]
        }
      }
    ]);
    c.dispose();
  });

  it('a tick made mid-write survives the earlier write settling', async () => {
    const { deps, release } = makeDeps({ hold: true });
    const c = make(deps, withScope({ mode: 'selected', connections: [] }));

    const first = c.api.handleToggleConnectionScope('c1');
    const second = c.api.handleToggleConnectionScope('c2');

    release(0);
    await first;

    // The first write's cleanup must leave the second click's value in place —
    // otherwise the picker flashes back to the scope before that click.
    expect(c.api.scopeRows.value.map((row) => row.state)).toEqual(['all', 'all']);

    release(1);
    await second;
    c.dispose();
  });

  it('folds a connection open and shut', () => {
    const { deps } = makeDeps();
    const c = make(deps, withScope({ mode: 'selected', connections: [] }));

    expect(c.api.scopeRows.value[0]?.expanded).toBe(false);
    c.api.toggleScopeConnectionExpanded('c1');
    expect(c.api.scopeRows.value.map((row) => row.expanded)).toEqual([true, false]);
    c.api.toggleScopeConnectionExpanded('c1');
    expect(c.api.scopeRows.value[0]?.expanded).toBe(false);
    c.dispose();
  });

  it('does not write the scope before settings load', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, null);

    await c.api.handleToggleScopeRestricted();

    expect(calls).toEqual([]);
    c.dispose();
  });
});

/**
 * A failed MCP settings write must say so. Otherwise the switch stays where the user put it while
 * the sidecar keeps the old setting.
 */
describe('mcpModalController — a failed write says so', () => {
  it('reports the failure and re-reads what is actually stored', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('port in use') });
    const c = make(deps);

    await c.api.handleToggleEnabled();

    expect(toast.error).toHaveBeenCalledWith('Failed to save MCP settings', {
      detail: 'port in use'
    });
    // The re-read is what puts the control back to the stored value.
    expect(invalidateSettings).toHaveBeenCalled();
    c.dispose();
  });

  it('reports a failed token regeneration', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('port in use') });
    const c = make(deps);

    await c.api.handleRegenerateToken();

    expect(toast.error).toHaveBeenCalledWith('Failed to regenerate the token', {
      detail: 'port in use'
    });
    c.dispose();
  });
});

describe('mcpModalController — the allowlist is pruned to the tree it names', () => {
  /** Just the scope writes; a case that expects none must see none. */
  const scopeWrites = (calls: Call[]) =>
    calls.filter((call) => call.procedure === 'updateSettings').map((call) => call.input);

  it('drops a database the connection no longer has', async () => {
    // `admin` was dropped or renamed; the allowlist kept its name, which matches
    // nothing today and silently re-grants access the moment one is created again.
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c1', databases: ['shop', 'ghost'] }]
      })
    );
    await vi.waitFor(() => expect(scopeWrites(calls).length).toBe(1));

    expect(scopeWrites(calls)[0]).toEqual({
      scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop'] }] }
    });
    c.dispose();
  });

  it('writes nothing when the allowlist already matches', async () => {
    // The case that matters most: the prune runs off the reads, so a no-op that
    // wrote anyway would re-enter through the invalidate and never settle.
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c1', databases: ['shop', 'admin'] }]
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(scopeWrites(calls)).toEqual([]);
    c.dispose();
  });

  it('settles after one write rather than looping', async () => {
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c1', databases: ['ghost', 'shop'] }]
      })
    );
    await vi.waitFor(() => expect(scopeWrites(calls).length).toBe(1));
    // Feed the write back the way the server would, then give the effect room to
    // re-run: the pruned scope is its own fixed point, so nothing more is sent.
    mcpSettingsQuery.setData(() =>
      withScope({ mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop'] }] })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(scopeWrites(calls).length).toBe(1);
    c.dispose();
  });

  it('does not re-send a prune whose write never lands', async () => {
    // The prune is computed from the READ the write is meant to change, so a write
    // that is rejected or answered with the old value leaves the input identical —
    // and without the one-write-per-target guard the effect re-fires on every
    // settings push. Here the settings are never fed back, which is what a write
    // that did not take looks like from the renderer.
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({ mode: 'selected', connections: [{ connectionId: 'c1', databases: ['ghost'] }] })
    );
    await vi.waitFor(() => expect(scopeWrites(calls).length).toBe(1));

    // Push the SAME stale settings again, the way a refetch that changed nothing would.
    mcpSettingsQuery.setData(() =>
      withScope({ mode: 'selected', connections: [{ connectionId: 'c1', databases: ['ghost'] }] })
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(scopeWrites(calls).length).toBe(1);
    c.dispose();
  });

  it('leaves an allowlist for a connection it has not synced alone', async () => {
    // `c9` is not in the connection list, so nothing is known about its databases.
    // Pruning against "no databases" would revoke the user's picks on the strength
    // of a read that has not arrived.
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c9', databases: ['whatever'] }]
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(scopeWrites(calls)).toEqual([]);
    c.dispose();
  });

  it('leaves a listed connection with no cached database alone', async () => {
    // `c3` is a profile whose databases were never listed: its row holds no database, and a
    // prune against that would revoke the user's picks before any list arrived.
    const { deps, calls } = makeDeps();
    const tree = [...CONNECTIONS, { id: 'c3', name: 'Fresh', databases: [] }];
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [{ connectionId: 'c3', databases: ['picked'] }]
      }),
      tree
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(c.api.scopeRows.value.find((row) => row.connectionId === 'c3')?.databases).toEqual([]);
    expect(scopeWrites(calls)).toEqual([]);
    c.dispose();
  });

  it("lists each connection's databases from the cached rows, not the profile", () => {
    const { deps } = makeDeps();
    const c = make(deps);
    // The profiles carry no tree; the rows still list each connection's databases.
    expect(c.api.scopeRows.value.map((row) => row.databases.map((db) => db.name))).toEqual([
      ['shop', 'admin'],
      ['payroll']
    ]);
    c.dispose();
  });

  it('lists a PostgreSQL and a ClickHouse connection with their cached databases', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    providerProfilesListQuery.setData(
      () =>
        [
          ['c1', 'mongodb', 'Staging'],
          ['pg1', 'postgresql', 'Shop PG'],
          ['ch1', 'clickhouse', 'Events CH'],
          ['old', 'redis', 'Not registered']
        ].map(([id, providerId, name], sortOrder) => ({
          id,
          providerId,
          name,
          color: null,
          sortOrder,
          configRevision: 1,
          availability: providerId === 'redis' ? ('unsupported' as const) : ('available' as const)
        })) as never
    );
    cachedSqlDatabasesQuery.setData(() => [
      { connectionId: 'pg1', name: 'analytics' },
      { connectionId: 'pg1', name: 'shop' },
      { connectionId: 'ch1', name: 'demo' }
    ]);
    expect(
      c.api.scopeRows.value.map((row) => [
        row.connectionId,
        row.providerId,
        row.databases.map((db) => db.name)
      ])
    ).toEqual([
      ['c1', 'mongodb', ['shop', 'admin']],
      ['pg1', 'postgresql', ['analytics', 'shop']],
      ['ch1', 'clickhouse', ['demo']]
    ]);
    c.dispose();
  });

  it('leaves an unrestricted scope alone', async () => {
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({ mode: 'all', connections: [{ connectionId: 'c1', databases: ['ghost'] }] })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    // `mode: 'all'` means the entries are dormant picks kept for a trip back to
    // 'selected'. Pruning them would quietly edit what the user gets back.
    expect(scopeWrites(calls)).toEqual([]);
    c.dispose();
  });

  it('writes nothing before settings have loaded', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, null);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // An unloaded read falls back to an unrestricted scope; writing that back is
    // how you widen an allowlist by accident.
    expect(scopeWrites(calls)).toEqual([]);
    c.dispose();
  });

  it('drops a connection whose every allowed database is gone', async () => {
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      withScope({
        mode: 'selected',
        connections: [
          { connectionId: 'c1', databases: ['ghost'] },
          { connectionId: 'c2', databases: ['payroll'] }
        ]
      })
    );
    await vi.waitFor(() => expect(scopeWrites(calls).length).toBe(1));

    expect(scopeWrites(calls)[0]).toEqual({
      scope: { mode: 'selected', connections: [{ connectionId: 'c2', databases: ['payroll'] }] }
    });
    c.dispose();
  });
});

/**
 * The setup flow, and the one decision inside it that is not cosmetic.
 *
 * A fresh install stores `{mode: 'all'}`: `MCPSettingsManager.init()` writes the defaults on first
 * boot, so nothing in the data distinguishes "new here" from "chose everything". The flow is where
 * that gets decided: it OPENS on a limited scope, writes nothing until the user starts access, and
 * commits the choice with the enable in one call.
 */
describe('mcpModalController — the setup flow', () => {
  const off = (scope: MCPScope = { mode: 'all', connections: [] }) =>
    ({ ...withScope(scope), enabled: false }) as MCPSettings;

  it('is in setup while the server is off, and out of it once it is running', () => {
    const a = make(makeDeps().deps, off());
    expect(a.api.setupMode.value).toBe(true);
    a.dispose();

    const b = make(makeDeps().deps, SETTINGS);
    expect(b.api.setupMode.value).toBe(false);
    b.dispose();
  });

  it('opens on a limited scope even though the stored one is unrestricted', () => {
    const c = make(makeDeps().deps, off());

    expect(c.api.scopeRestricted.value).toBe(true);
    expect(c.api.scopeReachesNothing.value).toBe(true);
    // Every row reads as out of scope, so the picker agrees with the switch above it.
    expect(c.api.scopeRows.value.map((row) => row.state)).toEqual(['none', 'none']);

    c.dispose();
  });

  it('writes nothing on open — backing out of setup changes no setting', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    void c.api.scopeRestricted.value;
    void c.api.scopeRows.value;
    await Promise.resolve();

    expect(calls.filter((call) => call.procedure === 'updateSettings')).toEqual([]);
    c.dispose();
  });

  it('commits the limited scope together with the enable', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    await c.api.handleStartAccess();

    // ONE write. Scope first and enable second would leave a window where the server is running
    // under the old, unrestricted scope, which is the window this flow exists to close.
    expect(calls.filter((call) => call.procedure === 'updateSettings')).toEqual([
      {
        procedure: 'updateSettings',
        input: { enabled: true, scope: { mode: 'selected', connections: [] } }
      }
    ]);
    c.dispose();
  });

  it('leaves a deliberately unrestricted scope alone once the user has said so', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    // Turning the limit off IS the choice, and Start sends it with the enable.
    await c.api.handleToggleScopeRestricted();
    expect(c.api.scopeRestricted.value).toBe(false);
    expect(calls).toEqual([]);

    await c.api.handleStartAccess();

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: { enabled: true, scope: { mode: 'all', connections: [] } }
      }
    ]);
    c.dispose();
  });

  it('keeps a scope the user already restricted, rather than re-coercing it', () => {
    const stored: MCPScope = {
      mode: 'selected',
      connections: [{ connectionId: 'c1', databases: null }]
    };
    const c = make(makeDeps().deps, off(stored));

    expect(c.api.scopeRestricted.value).toBe(true);
    expect(c.api.scopeReachesNothing.value).toBe(false);
    expect(c.api.scopeRows.value.find((row) => row.connectionId === 'c1')?.state).toBe('all');

    c.dispose();
  });

  const writes = (calls: Call[]) => calls.filter((call) => call.procedure === 'updateSettings');

  it('saves exactly the one connection ticked in a fresh setup, with the start', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    await c.api.handleToggleConnectionScope('c1');

    expect(writes(calls)).toEqual([]);
    expect(c.api.scopeReachesNothing.value).toBe(false);
    expect(c.api.scopeRows.value.map((row) => [row.connectionId, row.state])).toEqual([
      ['c1', 'all'],
      ['c2', 'none']
    ]);

    await c.api.handleStartAccess();

    expect(writes(calls)).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          enabled: true,
          scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: null }] }
        }
      }
    ]);
    c.dispose();
  });

  it('saves exactly the one database ticked in a fresh setup, with the start', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    await c.api.handleToggleDatabaseScope('c1', 'shop');
    await c.api.handleStartAccess();

    expect(writes(calls)).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          enabled: true,
          scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop'] }] }
        }
      }
    ]);
    c.dispose();
  });

  it('keeps every choice in a draft until Start, and sends them in one write', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      ...off(),
      blockedCategories: [],
      blockedTools: ['theme_delete'],
      toolsToReview: ['theme_delete']
    } as unknown as MCPSettings);

    await c.api.handleToggleConnectionScope('c2');
    await c.api.handleToggleCategoryBlocked('themes');
    await c.api.handleToggleToolBlocked('pin_set');
    await c.api.handleKeepOffReviewedTool('theme_delete');
    await c.api.handleSetToolOverride('profile_test', 'ask');
    await c.api.handleToggleScopeRestricted();
    await c.api.handleToggleScopeRestricted();

    expect(writes(calls)).toEqual([]);
    // The view reads the draft: the switches show what Start will save.
    expect(c.api.settings.value?.blockedCategories).toEqual(['themes']);
    expect(c.api.settings.value?.blockedTools).toEqual(['theme_delete', 'pin_set']);
    expect(c.api.reviewTools.value).toEqual([]);

    await c.api.handleStartAccess();

    expect(writes(calls)).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          enabled: true,
          scope: { mode: 'selected', connections: [{ connectionId: 'c2', databases: null }] },
          blockedCategories: ['themes'],
          blockedTools: ['theme_delete', 'pin_set'],
          toolsToReview: [],
          toolPolicy: {
            ...SETTINGS.toolPolicy,
            toolOverrides: { drop_database: 'ask', profile_test: 'ask' }
          }
        }
      }
    ]);
    c.dispose();
  });

  it('stays in setup and says why when Start fails, keeping the draft', async () => {
    const { deps, calls, toast } = makeDeps({ fail: new Error('the store is read-only') });
    const c = make(deps, off());

    await c.api.handleToggleConnectionScope('c1');
    await c.api.handleStartAccess();

    expect(writes(calls)).toHaveLength(1);
    expect(c.api.setupMode.value).toBe(true);
    expect(c.api.startError.value).toBe('the store is read-only');
    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.connectOpen.value).toBe(false);
    // The picks are still on screen for a second try.
    expect(c.api.scopeRows.value.find((row) => row.connectionId === 'c1')?.state).toBe('all');
    c.dispose();
  });

  it('turns the enable switch in setup into Start, so the draft goes with it', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, off());

    await c.api.handleToggleConnectionScope('c2');
    await c.api.handleToggleEnabled();

    expect(writes(calls)).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          enabled: true,
          scope: { mode: 'selected', connections: [{ connectionId: 'c2', databases: null }] }
        }
      }
    ]);
    c.dispose();
  });

  it('discards the draft when the window closes', async () => {
    const { deps, calls } = makeDeps();
    const first = make(deps, off());
    await first.api.handleToggleConnectionScope('c1');
    await first.api.handleToggleCategoryBlocked('themes');
    first.dispose();

    const again = make(deps, off());
    expect(again.api.scopeRows.value.map((row) => row.state)).toEqual(['none', 'none']);
    expect(again.api.settings.value?.blockedCategories ?? []).toEqual([]);
    expect(writes(calls)).toEqual([]);
    again.dispose();
  });

  it('saves the pruned scope: a ticked database the tree no longer has is left out', async () => {
    const { deps, calls } = makeDeps();
    const c = make(
      deps,
      off({ mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop', 'gone'] }] })
    );

    // Nothing written while in setup, not even the pruning.
    await Promise.resolve();
    expect(writes(calls)).toEqual([]);

    await c.api.handleStartAccess();
    expect(writes(calls)).toEqual([
      {
        procedure: 'updateSettings',
        input: {
          enabled: true,
          scope: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['shop'] }] }
        }
      }
    ]);
    c.dispose();
  });
});

describe('mcpModalController — the tool switchboard', () => {
  it('adds a category to the block list without disturbing the others', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      ...SETTINGS,
      blockedCategories: ['themes']
    } as unknown as MCPSettings);

    await c.api.handleToggleCategoryBlocked('connections-admin');

    expect(calls).toEqual([
      {
        procedure: 'updateSettings',
        input: { blockedCategories: ['themes', 'connections-admin'] }
      }
    ]);
    c.dispose();
  });

  it('removes one that is already blocked', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      ...SETTINGS,
      blockedCategories: ['themes', 'connections-admin']
    } as unknown as MCPSettings);

    await c.api.handleToggleCategoryBlocked('themes');

    expect(calls).toEqual([
      { procedure: 'updateSettings', input: { blockedCategories: ['connections-admin'] } }
    ]);
    c.dispose();
  });

  /**
   * The row renders without a control, so reaching this is a keyboard path or a stale render.
   * Blocking `meta` would take away `operation_get`, which is how a client learns a decision was
   * made about a call it is waiting on.
   */
  it('refuses the two that may never be blocked', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { ...SETTINGS, blockedCategories: [] } as unknown as MCPSettings);

    await c.api.handleToggleCategoryBlocked('essentials');
    await c.api.handleToggleCategoryBlocked('meta');

    expect(calls).toEqual([]);
    c.dispose();
  });

  it('ignores a category it does not know', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { ...SETTINGS, blockedCategories: [] } as unknown as MCPSettings);

    await c.api.handleToggleCategoryBlocked('not-a-category');

    expect(calls).toEqual([]);
    c.dispose();
  });
});
