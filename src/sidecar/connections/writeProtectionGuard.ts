import type { WriteProtectionInput } from '@shared/writeProtection';
import { isProtectedTarget } from '@shared/writeProtection';
import { TRPCError } from '@trpc/server';
import z from 'zod';

/** Shared by every destructive administration procedure and by the drop-then-insert imports. */
export const bypassWriteProtection = z.boolean().optional();

/**
 * Refuse a destructive administration action whose target is write-protected.
 *
 * The mirror of the query kernel's guard, and deliberately the same handshake: the renderer
 * asks for confirmation and re-sends with `bypassWriteProtection`, while the sidecar is the
 * boundary that enforces the setting. A drop from the sidebar is stopped like the same
 * `dropDatabase()` typed into a query tab.
 *
 * Throws rather than returning a flag so a procedure cannot forget to check the result, and
 * FORBIDDEN rather than BAD_REQUEST so the renderer can tell "you may not" from "that failed".
 */
export function assertNotWriteProtected(
  connection: { name: string; writeProtection?: WriteProtectionInput },
  action: string,
  dbName: string,
  collectionName: string | undefined,
  bypass: boolean | undefined
): void {
  if (bypass) return;
  if (!isProtectedTarget(connection.writeProtection, dbName, collectionName)) return;

  const target = collectionName === undefined ? dbName : `${dbName}.${collectionName}`;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: `Write protection blocked: ${action} on "${target}". Connection "${connection.name}" is write-protected.`
  });
}
