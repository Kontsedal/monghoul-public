import { splitNamespace, type WriteProtectionInput } from '@shared/writeProtection';
import { assertNotWriteProtected } from '../connections/writeProtectionGuard';

/** The admin database's `command`, as `killOp` uses it. */
interface AdminCommand {
  command(command: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/**
 * Refuse a kill of an operation in write-protected scope. The target is the
 * operation's own namespace, which the server reads with `currentOp`, so the renderer cannot name
 * another database for it. An operation that `currentOp` does not find has ended, and a kill of it
 * changes nothing, so it passes.
 */
export async function assertKillAllowed(
  adminDb: AdminCommand,
  connection: { name: string; writeProtection?: WriteProtectionInput },
  opid: string | number,
  bypass: boolean | undefined
): Promise<void> {
  if (bypass || !connection.writeProtection?.enabled) return;
  const found = await adminDb.command({ currentOp: true, $all: true, opid });
  const op = (found['inprog'] as ReadonlyArray<{ ns?: unknown }> | undefined)?.[0];
  if (!op) return;
  const { dbName, collectionName } = splitNamespace(typeof op.ns === 'string' ? op.ns : '');
  assertNotWriteProtected(connection, 'kill operation', dbName, collectionName, false);
}
