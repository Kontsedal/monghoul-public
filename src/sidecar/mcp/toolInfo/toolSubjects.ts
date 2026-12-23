/**
 * What a call is about, by name rather than id. Some gateable tools take only an opaque id
 * (`sidebar_node_remove`, `tab_close`, `tab_clone`, `theme_delete`, `favorite_remove`,
 * `operation_cancel`), and the presenter alone can only say "Delete a custom theme".
 *
 * `presentTool` must stay pure and synchronous (it is drift-tested, and the card, banner and audit
 * row must agree), and naming needs a database read. So the gate resolves the name first and hands
 * it in, as it does for `connectionName`. This module owns the table of tool, id argument and the
 * model that knows the name. Every lookup fails soft to `undefined`: an approval must never fail to
 * appear for want of a display name.
 */
import { logger } from '../../platform/logger';
import { isToolName, type ToolName } from './toolNames';

/** Resolves a call's subject to something a person recognises, or `undefined`. */
export interface MCPSubjectResolver {
  resolve(toolName: string, args: unknown): Promise<string | undefined>;
}

/** First non-empty string among `keys`, or `undefined`. */
function idFrom(args: unknown, ...keys: string[]): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const record = args as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

/** Trim, and treat blank as absent — a tab titled `"   "` names nothing. */
function nameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * The five reads this needs, declared STRUCTURALLY rather than as a `Pick<MCPDependencies>`.
 *
 * Naming the dependency bag would import `mcpServer.ts`, which imports this module back — a
 * type-only ring that `bun run cycles` fails as a coupling gate. Listing the five methods
 * actually called is smaller than the ring anyway: this module needs five lookups, not the
 * eighteen services an MCP server is built from.
 */
export interface SubjectResolverDeps {
  sidebarTreeModel: { getById(id: string): Promise<{ name?: string | null } | null> };
  workspaceModel: { getTab(id: string): Promise<{ title?: string | null } | undefined> };
  themesModel: { getById(id: string): Promise<{ name?: string | null } | null> };
  favoriteQueriesModel: { getAll(): Promise<Array<{ id: string; name?: string | null }>> };
  operationsModel: { getAll(): Array<{ id: string; title?: string | null }> };
}

export function createSubjectResolver(deps: SubjectResolverDeps): MCPSubjectResolver {
  /**
   * The table. A tool absent from it resolves to `undefined`, which is the right answer for the
   * forty-odd tools whose arguments already name their subject in words (`sidebar_folder_create`
   * has the folder name, `query_execute` has the connection and database).
   */
  const LOOKUPS: Partial<Record<ToolName, (args: unknown) => Promise<string | undefined>>> = {
    sidebar_node_remove: async (args) => {
      const id = idFrom(args, 'id', 'nodeId');
      if (!id) return undefined;
      const node = await deps.sidebarTreeModel.getById(id);
      // An ITEM node has no name of its own — it is a pointer at a connection or a saved query,
      // and its label is that thing's. `null` name is the honest answer rather than a guess.
      return nameOf(node?.name);
    },
    tab_close: async (args) => nameOf((await tab(args))?.title),
    tab_clone: async (args) => nameOf((await tab(args))?.title),
    theme_delete: async (args) => {
      const id = idFrom(args, 'themeId', 'id');
      if (!id) return undefined;
      return nameOf((await deps.themesModel.getById(id))?.name);
    },
    favorite_remove: async (args) => {
      const id = idFrom(args, 'id', 'favoriteId');
      if (!id) return undefined;
      // No by-id read on the model, and adding one for a display name is not worth a repository
      // method — the saved-query list is small and already fully in memory for the sidebar.
      const all = await deps.favoriteQueriesModel.getAll();
      return nameOf(all.find((q) => q.id === id)?.name);
    },
    operation_cancel: async (args) => {
      const id = idFrom(args, 'operationId');
      if (!id) return undefined;
      return nameOf(deps.operationsModel.getAll().find((op) => op.id === id)?.title);
    }
  };

  async function tab(args: unknown) {
    const id = idFrom(args, 'tabId', 'id');
    return id ? await deps.workspaceModel.getTab(id) : undefined;
  }

  return {
    async resolve(toolName, args) {
      const lookup = isToolName(toolName) ? LOOKUPS[toolName] : undefined;
      if (!lookup) return undefined;
      try {
        return await lookup(args);
      } catch (err) {
        // Never fatal. A card that says "an item" is worse copy; a card that never appears
        // because a name could not be read is a request the user silently cannot answer.
        logger.warn({ err, tool: toolName }, 'Could not resolve an approval subject name');
        return undefined;
      }
    }
  };
}
