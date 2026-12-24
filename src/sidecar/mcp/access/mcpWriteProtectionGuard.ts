/**
 * Does this MCP call write into a target the user marked write-protected? It refuses nothing: the
 * answer goes onto the approval card, which names the protection and its target and keeps the
 * confirming button inert until a checkbox is ticked. A refusal would make a protected connection
 * unwritable by an assistant with no in-app way to allow it. This asks for more ceremony than
 * typing the query yourself, which is the right order.
 *
 * Two rules in `mcpServer.ts` hold it: a protected target always asks, whatever `toolPolicy` says,
 * and session trust cannot cover it.
 *
 * It covers the three tools that can write to a MongoDB server. `query_execute`'s code is scanned
 * the way the toolbar scans it; the two clone tools name their target, which is tested like an
 * administration action's. Other tools read, or land inside Monghoul (`toolTouches.ts`).
 */
import type { MCPWriteProtectionNotice } from '@shared/mcp/mcpApprovals';
import { checkWriteProtection, isProtectedTarget } from '@shared/writeProtection';
import { logger } from '../../platform/logger';
import type { ConnectionService } from '../../providers/mongodb/catalog/connectionService';
import { ProviderUnavailableError } from '../../providers/providerUnavailable';

export interface MCPWriteProtectionGuard {
  /**
   * The notice the approval card should carry, or `null` when nothing about this call is
   * protected. `null` is also the answer for a tool write protection has no opinion about.
   */
  check(toolName: string, args: unknown): Promise<MCPWriteProtectionNotice | null>;
}

const str = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

export function createWriteProtectionGuard(deps: {
  connectionService: Pick<ConnectionService, 'getById'>;
}): MCPWriteProtectionGuard {
  /**
   * Read per call, never cached: the user can switch protection on while a client is connected,
   * and the next tool call has to see it — the same rule the scope guard and the policy follow.
   */
  const protectionOf = async (connectionId: string) => {
    // A profile of another provider has no MongoDB protection to read; the provider gate answers
    // such a call before this guard, and a read tool reaches here unguarded.
    const connection = await deps.connectionService
      .getById(connectionId)
      .catch((error: unknown) => {
        if (error instanceof ProviderUnavailableError) return undefined;
        throw error;
      });
    // A connection that does not exist is not this guard's problem. The tool answers "Connection
    // not found", which is the accurate thing and already tested.
    return connection
      ? { name: connection.name, writeProtection: connection.writeProtection }
      : null;
  };

  return {
    async check(toolName, args) {
      if (!args || typeof args !== 'object') return null;
      const record = args as Record<string, unknown>;

      if (toolName === 'query_execute') {
        const connectionId = str(record, 'connectionId');
        const dbName = str(record, 'dbName');
        const code = str(record, 'code');
        if (!connectionId || dbName === undefined || code === undefined) return null;

        const connection = await protectionOf(connectionId);
        if (!connection) return null;

        // The same scan the toolbar runs before it shows its confirm, so a query the user would
        // have been warned about is the query an assistant is questioned harder about.
        const operations = checkWriteProtection(connection.writeProtection, dbName, code);
        if (operations.length === 0) return null;

        logger.info(
          { connectionId, dbName, operations },
          'MCP call targets write-protected scope — forcing a confirmed approval'
        );
        return { connectionName: connection.name, target: dbName, scope: 'database' };
      }

      if (toolName === 'mongodb_collection_copy' || toolName === 'mongodb_database_copy') {
        const connectionId = str(record, 'targetConnectionId');
        const dbName = str(record, 'targetDbName');
        if (!connectionId || dbName === undefined) return null;

        const connection = await protectionOf(connectionId);
        if (!connection) return null;

        // The TARGET only. A copy reads the source and writes the target, and protecting a
        // connection has never meant "nothing may be copied out of it" — the whole recommended
        // use of the clone tools is copying production down to somewhere scratch.
        const collectionName = str(record, 'targetCollectionName');
        if (!isProtectedTarget(connection.writeProtection, dbName, collectionName)) return null;

        const target = collectionName === undefined ? dbName : `${dbName}.${collectionName}`;
        logger.info(
          { connectionId, target },
          'MCP copy targets write-protected scope — forcing a confirmed approval'
        );
        return {
          connectionName: connection.name,
          target,
          scope: collectionName === undefined ? 'database' : 'collection'
        };
      }

      return null;
    }
  };
}
