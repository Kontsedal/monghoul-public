/**
 * The access scope the modal edits: the scope on screen, its rows and their switches, and the prune
 * of databases that are gone. A write shows at once through `pendingScope`.
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import {
  connectionScopeState,
  defaultMCPScope,
  isDatabaseAllowed,
  isMCPScopeRestricted,
  type MCPScope,
  pruneScopeToKnownDatabases,
  withConnectionInScope,
  withDatabaseInScope
} from '@shared/mcp/mcpScope';
import { scopeRowsOf } from './mcpModal.scope';
import type { SettingsWriter } from './mcpModal.settingsWrite';
import type { MCPScopeRow, MCPSettings } from './mcpModal.types';

type ScopeRowsInput = Parameters<typeof scopeRowsOf>[0];

export interface ScopeEditorCollaborators extends SettingsWriter {
  settings: ReadSignal<MCPSettings | undefined>;
  setupMode: ReadSignal<boolean>;
  /** The connections whose databases show. The controller keeps it while the modal is covered. */
  expandedScopeConnections: Signal<string[]>;
  /** The saved profiles and their cached databases, read when the rows are built. */
  catalog: () => Pick<ScopeRowsInput, 'profiles' | 'mongoResources' | 'sqlDatabases'>;
}

export function createScopeEditor(ctx: Ctx, collaborators: ScopeEditorCollaborators) {
  const { settings, setupMode, expandedScopeConnections, catalog, drafted, writeSettings } =
    collaborators;
  const pendingScope = signal<MCPScope | null>(null);

  const scope = computed<MCPScope>(
    () => pendingScope.value ?? settings.value?.scope ?? defaultMCPScope()
  );
  const scopeRestricted = computed(() => scope.value.mode === 'selected');

  /** Selected-but-empty: the server would start and the assistant would reach nothing. */
  const scopeReachesNothing = computed(
    () => scope.value.mode === 'selected' && scope.value.connections.length === 0
  );

  /** One row per saved connection, each carrying its tri-state and its databases. */
  const scopeRows = computed<MCPScopeRow[]>(() =>
    scopeRowsOf({
      ...catalog(),
      scope: scope.value,
      expanded: expandedScopeConnections.value
    })
  );

  async function writeScope(next: MCPScope): Promise<void> {
    if (drafted({ scope: next })) return;
    pendingScope.set(next);
    try {
      await writeSettings({ scope: next });
    } finally {
      // Only release our own write; a newer click owns the pending value.
      if (pendingScope.value === next) pendingScope.set(null);
    }
  }

  /** Leaves `connections` in place, so flipping back restores the previous picks. */
  async function handleToggleScopeRestricted(): Promise<void> {
    if (!settings.value) return;
    await writeScope({
      mode: scopeRestricted.value ? 'all' : 'selected',
      connections: scope.value.connections
    });
  }

  // Gated on loaded settings: writing back the unloaded fallback would widen the scope.
  async function handleToggleConnectionScope(connectionId: string): Promise<void> {
    if (!settings.value) return;
    const allowed = connectionScopeState(scope.value, connectionId) === 'all';
    await writeScope(withConnectionInScope(scope.value, connectionId, !allowed));
  }

  async function handleToggleDatabaseScope(connectionId: string, dbName: string): Promise<void> {
    if (!settings.value) return;
    const known = scopeRows.value
      .find((row) => row.connectionId === connectionId)
      ?.databases.map((db) => db.name);
    const allowed = isDatabaseAllowed(scope.value, connectionId, dbName);
    await writeScope(
      withDatabaseInScope(scope.value, connectionId, dbName, !allowed, known ?? [dbName])
    );
  }

  // Pruning of databases the tree no longer has, gated on loaded settings. Not in setup, which
  // writes nothing before Start; Start prunes what it sends. Not a signal: the effect must not
  // react to its own bookkeeping.
  let lastPruneSent: string | null = null;
  ctx.effect(() => {
    const current = settings.value;
    const rows = scopeRows.value;
    if (setupMode.value) return;
    if (!current || !isMCPScopeRestricted(current.scope) || rows.length === 0) return;
    // Never prune from an optimistic value.
    if (pendingScope.value !== null) return;

    const known = new Map(
      rows.map((row) => [row.connectionId, row.databases.map((db) => db.name)])
    );
    const pruned = pruneScopeToKnownDatabases(current.scope, known);
    if (pruned === current.scope) return;

    // One write per target, or a failing write would loop.
    const target = JSON.stringify(pruned);
    if (target === lastPruneSent) return;
    lastPruneSent = target;
    void writeScope(pruned);
  });

  function toggleScopeConnectionExpanded(connectionId: string): void {
    const open = expandedScopeConnections.value;
    expandedScopeConnections.set(
      open.includes(connectionId)
        ? open.filter((id) => id !== connectionId)
        : [...open, connectionId]
    );
  }

  return {
    scopeRestricted,
    scopeReachesNothing,
    scopeRows,
    handleToggleScopeRestricted,
    handleToggleConnectionScope,
    handleToggleDatabaseScope,
    toggleScopeConnectionExpanded
  };
}
