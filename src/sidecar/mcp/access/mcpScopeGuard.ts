/**
 * Enforces the MCP access scope at the tool boundary for every call; the `allows*` and `filter*`
 * members keep listing tools from reporting what the scope hides. Unrestricted is a no-op.
 */
import {
  filterAllowedDatabases,
  filterScopedFavorites,
  filterScopedRows,
  isConnectionAllowed,
  isDatabaseAllowed,
  isMCPScopeRestricted,
  type MCPScope
} from '@shared/mcp/mcpScope';
import type { OperationsModel } from '../../operations/operationsModel';
import { logger } from '../../platform/logger';
import type { OperationResults } from '../../providers/run/operationResults';
import type { FavoriteQueriesModel } from '../../sidebar/favoriteQueriesModel';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import type { ApprovalBroker } from '../approval/approvalBroker';
import type { MCPSettingsManager } from './mcpSettings';
import { liftMCPTarget, OPERATION_ID_ARGS, TARGET_ARGS } from './mcpTargetArgs';

type MCPScopeDenial = {
  content: Array<{ type: 'text'; text: string }>;
  isError: true;
};

export interface MCPScopeGuard {
  isRestricted(): boolean;
  allowsConnection(connectionId: string): boolean;
  allowsDatabase(connectionId: string, dbName?: string | null): boolean;
  /** Whether a tab's target is in scope. A tab that names no connection always is. */
  allowsTab(tabId: string): Promise<boolean>;
  filterDatabases(connectionId: string, names: string[]): string[];
  filterRows<T extends { connectionId?: string | null; dbName?: string | null }>(rows: T[]): T[];
  /** `filterRows` for favorites: a query favorite with no connection is out of a restricted scope. */
  filterFavorites<
    T extends { type?: string | null; connectionId?: string | null; dbName?: string | null }
  >(rows: T[]): T[];
  /** The result to return instead of running the tool, or `null` when the call is in scope. */
  rejectOutOfScope(args: unknown): Promise<MCPScopeDenial | null>;
  /** An operation's own target; an unknown id is allowed. */
  allowsOperation(operationId: string): Promise<boolean>;
  /** The call's connection and database, from a target argument or the tab it names. */
  targetOf(args: unknown): Promise<{ connectionId?: string; dbName?: string }>;
}

/** The control's name as the user sees it; `mcpCopyDrift.unit.test.ts` guards it. */
const WHERE_TO_CHANGE_IT = "Monghoul's AI Access settings, under Limit Access";

export function createScopeGuard(deps: {
  mcpSettings: MCPSettingsManager;
  workspaceModel: WorkspaceModel;
  operationsModel: OperationsModel;
  /** A settled query's target: `result_get` and `operation_get` name one by ID. */
  operationResults?: Pick<OperationResults, 'read' | 'targetOf'>;
  /** A gated request's target, by its operation ID. */
  approvalBroker?: Pick<ApprovalBroker, 'findByOperationId'>;
  /** A saved query named by its ID, and the saved queries a delete moves. */
  favoriteQueriesModel?: Pick<FavoriteQueriesModel, 'getById' | 'getAll'>;
}): MCPScopeGuard {
  // Read per call, so an allowlist change applies without a restart.
  const current = (): MCPScope => deps.mcpSettings.get().scope;

  const deny = (text: string): MCPScopeDenial => ({
    content: [{ type: 'text', text }],
    isError: true
  });

  const denyTarget = (connectionId: string, dbName?: string): MCPScopeDenial | null => {
    const scope = current();
    if (!isConnectionAllowed(scope, connectionId)) {
      logger.info({ connectionId }, 'MCP call blocked — connection out of scope');
      return deny(
        `Out of MCP scope: this connection is not on the allowlist the user configured in ${WHERE_TO_CHANGE_IT}. Call profile_list to see what you can reach.`
      );
    }
    if (!isDatabaseAllowed(scope, connectionId, dbName)) {
      logger.info({ connectionId, dbName }, 'MCP call blocked — database out of scope');
      return deny(
        `Out of MCP scope: database "${dbName}" is not on the allowlist for this connection (configured in ${WHERE_TO_CHANGE_IT}). Call profile_list to see the databases you can reach.`
      );
    }
    return null;
  };

  /** A tab is a target too: its id is enough to read the result of a query on it. */
  const tabTarget = async (
    tabId: string
  ): Promise<{ connectionId: string; dbName?: string } | null> => {
    const tab = await deps.workspaceModel.getTab(tabId);
    if (!tab || !('connectionId' in tab)) return null;
    // An unreadable draft names no connection, so a restricted scope refuses it.
    if (tab.type === 'provider-query') {
      if (tab.unavailable || !tab.request.database) return { connectionId: '' };
      return { connectionId: tab.connectionId, dbName: tab.request.database };
    }
    // The database index, since the database scope is a hard boundary.
    if (tab.type === 'redis') {
      if (tab.unavailable || !tab.database) return { connectionId: '' };
      return { connectionId: tab.connectionId, dbName: tab.database };
    }
    return { connectionId: tab.connectionId, dbName: 'dbName' in tab ? tab.dbName : undefined };
  };

  /**
   * An operation id is a target too, so an id learned another way is checked. Running operations
   * are checked per connection; settled results and gated requests per database. Unknown is `null`.
   */
  const operationTarget = async (
    operationId: string
  ): Promise<{ connectionId: string; dbName?: string } | null> => {
    // Exact targets first: the operations list holds only connection granularity.
    const read = await deps.operationResults?.read(operationId);
    // A run `read` leaves out (another provider's) still has its target.
    const exact =
      read?.kind === 'available'
        ? read.target
        : read?.kind === 'running' && read.target
          ? read.target
          : deps.operationResults?.targetOf(operationId);
    if (exact) {
      return {
        connectionId: exact.connectionId,
        ...(exact.database === undefined ? {} : { dbName: exact.database })
      };
    }
    const request = deps.approvalBroker?.findByOperationId(operationId);
    if (request?.connectionId) {
      return {
        connectionId: request.connectionId,
        ...(request.dbName === undefined ? {} : { dbName: request.dbName })
      };
    }
    const operation = deps.operationsModel.getAll().find((op) => op.id === operationId);
    if (operation?.connectionId) return { connectionId: operation.connectionId };
    return null;
  };

  return {
    isRestricted: () => isMCPScopeRestricted(current()),
    allowsConnection: (connectionId) => isConnectionAllowed(current(), connectionId),
    allowsDatabase: (connectionId, dbName) => isDatabaseAllowed(current(), connectionId, dbName),

    async targetOf(args) {
      const lifted = liftMCPTarget(args);
      if (lifted.connectionId !== undefined) return lifted;
      const tabId =
        args && typeof args === 'object' ? (args as Record<string, unknown>)['tabId'] : undefined;
      if (typeof tabId !== 'string' || tabId === '') return {};
      const target = await tabTarget(tabId);
      return target
        ? { connectionId: target.connectionId, ...(target.dbName ? { dbName: target.dbName } : {}) }
        : {};
    },

    async allowsOperation(operationId) {
      if (!isMCPScopeRestricted(current())) return true;
      const target = await operationTarget(operationId);
      return !target || isDatabaseAllowed(current(), target.connectionId, target.dbName);
    },

    async allowsTab(tabId) {
      if (!isMCPScopeRestricted(current())) return true;
      const target = await tabTarget(tabId);
      return !target || isDatabaseAllowed(current(), target.connectionId, target.dbName);
    },

    filterDatabases: (connectionId, names) =>
      filterAllowedDatabases(current(), connectionId, names),
    filterRows: (rows) => filterScopedRows(current(), rows),
    filterFavorites: (rows) => filterScopedFavorites(current(), rows),

    async rejectOutOfScope(args) {
      if (!isMCPScopeRestricted(current())) return null;
      if (!args || typeof args !== 'object') return null;
      const record = args as Record<string, unknown>;

      for (const { connection, database } of TARGET_ARGS) {
        const connectionId = record[connection];
        if (typeof connectionId !== 'string' || connectionId === '') continue;
        const dbName = record[database];
        const denial = denyTarget(connectionId, typeof dbName === 'string' ? dbName : undefined);
        if (denial) return denial;
      }

      const tabId = record['tabId'];
      if (typeof tabId === 'string' && tabId !== '') {
        const target = await tabTarget(tabId);
        if (target) return denyTarget(target.connectionId, target.dbName);
      }

      // A saved query named by its ID: the `favorite_list` rule.
      const favoriteId = record['favoriteId'];
      if (typeof favoriteId === 'string' && deps.favoriteQueriesModel) {
        const favorite = await deps.favoriteQueriesModel.getById(favoriteId);
        if (favorite && filterScopedFavorites(current(), [favorite]).length === 0) {
          return deny(
            `Out of MCP scope: this saved query belongs to a connection or database outside the allowlist the user configured in ${WHERE_TO_CHANGE_IT}.`
          );
        }
      }

      // Moved saved queries must all be visible and land on an allowed database.
      // a visible one. The target connection itself was checked with the pairs above.
      const moveTo = record['moveToConnectionId'];
      const source = record['connectionId'];
      if (typeof moveTo === 'string' && typeof source === 'string' && deps.favoriteQueriesModel) {
        const moved = (await deps.favoriteQueriesModel.getAll()).filter(
          (favorite) => favorite.connectionId === source
        );
        const hidden = moved.some(
          (favorite) =>
            filterScopedFavorites(current(), [favorite]).length === 0 ||
            !isDatabaseAllowed(current(), moveTo, favorite.dbName ?? undefined)
        );
        if (hidden) {
          return deny(
            `Out of MCP scope: this connection has saved queries outside the allowlist the user configured in ${WHERE_TO_CHANGE_IT}, so they cannot be moved by an assistant. Delete it with favorites "keep", or ask the user.`
          );
        }
      }

      for (const key of OPERATION_ID_ARGS) {
        const id = record[key];
        if (typeof id !== 'string' || id === '') continue;
        const target = await operationTarget(id);
        if (target) return denyTarget(target.connectionId, target.dbName);
      }

      return null;
    }
  };
}
