/**
 * The access scope's shape, checked at both doors: `mcp.updateSettings` and the read of the
 * `scope` column. Both use the same entry schema, so the two cannot disagree on what a valid
 * entry is.
 *
 * A damaged value always reads as less access. A damaged entry is dropped, so its connection is
 * out of scope. A damaged outer shape, an unknown key included, makes the caller deny everything,
 * because a damaged mode cannot be told from a chosen one.
 */
import { type MCPScope, normalizeMCPScope } from '@shared/mcp/mcpScope';
import z from 'zod';

/** One allowlisted connection: `null` or absent `databases` is every database. */
const scopeEntrySchema = z.strictObject({
  connectionId: z.string().min(1),
  databases: z.array(z.string().min(1)).nullable().optional()
});

/** The `mcp.updateSettings` input. One bad entry refuses the whole write. */
export const mcpScopeInputSchema = z.strictObject({
  mode: z.enum(['all', 'selected']),
  connections: z.array(scopeEntrySchema)
});

/** The stored envelope; entries are checked one at a time below. */
const storedScopeSchema = z.strictObject({
  mode: z.enum(['all', 'selected']),
  // Absent in no scope this app writes, but `{mode}` alone is still unambiguous.
  connections: z.array(z.unknown()).optional()
});

/**
 * The stored scope, or `null` when the value is not one this app could have written. `null` and
 * `undefined` also answer `null`: the caller decides what an absent column means.
 */
export function parseStoredMCPScope(raw: unknown): MCPScope | null {
  if (raw === null || raw === undefined) return null;
  const envelope = storedScopeSchema.safeParse(raw);
  if (!envelope.success) return null;

  const connections: MCPScope['connections'] = [];
  for (const entry of envelope.data.connections ?? []) {
    const parsed = scopeEntrySchema.safeParse(entry);
    if (parsed.success) connections.push(parsed.data);
  }
  return normalizeMCPScope({ mode: envelope.data.mode, connections });
}
