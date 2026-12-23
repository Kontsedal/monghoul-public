/**
 * The engine of a tool call's code, for the trail's redaction. `workspace_open`, `workspace_update`
 * and `favorite_save` send code with no `providerId`, so the engine is looked up from the
 * connection or tab and passed beside the arguments, never into them. A failed or missing lookup
 * gives `UNKNOWN_TRAIL_ENGINE`, and the trail keeps only the code's size, because SQL redaction
 * would keep a Redis `AUTH` argument. The lookup never stops the call.
 */

/** The tools whose `code` is a text of the target's engine. */
const ENGINE_TRAIL_TOOLS = new Set(['workspace_open', 'workspace_update', 'favorite_save']);

/** The engine of a code whose connection's engine is not known: the trail keeps its size. */
export const UNKNOWN_TRAIL_ENGINE = 'unknown';

export interface TrailEngineDeps {
  /** The scope guard's target of a call's arguments: its connection, or a tab's. */
  scope: { targetOf(args: unknown): Promise<{ connectionId?: string }> };
  providerOf: (connectionId: string) => Promise<string | undefined>;
}

/** The engine of the call's code, or undefined for a call whose code needs no lookup. */
export async function trailEngineOf(
  name: string,
  toolArgs: unknown,
  deps: TrailEngineDeps
): Promise<string | undefined> {
  if (!ENGINE_TRAIL_TOOLS.has(name) || !toolArgs || typeof toolArgs !== 'object') return undefined;
  const args = toolArgs as Record<string, unknown>;
  // The call names its own engine: the redaction reads it from the arguments.
  if (typeof args['providerId'] === 'string') return undefined;
  try {
    const connectionId =
      typeof args['connectionId'] === 'string'
        ? args['connectionId']
        : (await deps.scope.targetOf(args)).connectionId;
    // No connection, as for a tab that is gone: the code's engine is not known.
    if (connectionId === undefined) return UNKNOWN_TRAIL_ENGINE;
    return (await deps.providerOf(connectionId)) ?? UNKNOWN_TRAIL_ENGINE;
  } catch {
    return UNKNOWN_TRAIL_ENGINE;
  }
}
