/**
 * MCP transport generations. Each start of the MCP HTTP server opens one. An operation an assistant
 * starts without approval records its generation (`OperationsModel.register` reads it from
 * `mcpActivityContext.ts`), and MCP stop cancels only that generation's running operations: user
 * runs, approved runs, shared clients, tunnels and session passwords stay. A session's own
 * disconnect ends nothing. Light on purpose: `app.ts` imports it at startup, and the SDK loads only
 * when MCP is on.
 */

/** What an end stops: `OperationsModel`, named by shape so this module imports nothing. */
interface GenerationOperations {
  stopByTransportGeneration(generation: number): number;
}

/** What an end settles: the approval broker, by shape. */
interface GenerationApprovals {
  expireGeneration(generation: number): Promise<number>;
}

let current = 0;
/**
 * The newest generation an MCP stop has ended; every generation up to it has ended. -1: none
 * has, so generation 0 (calls before any start, in a test app) is open.
 */
let lastEnded = -1;

/** Opens a new generation; the MCP server start calls it. Returns the generation's number. */
export function startTransportGeneration(): number {
  current += 1;
  return current;
}

/** The generation a tool call starting now runs under. 0 before any start (a test app). */
export function currentTransportGeneration(): number {
  return current;
}

/**
 * Whether an MCP stop has ended `generation`. A tool call that read its generation before the
 * stop can register an operation after it; the registry cancels such an operation at once.
 */
export function hasTransportGenerationEnded(generation: number): boolean {
  return generation <= lastEnded;
}

/**
 * Ends the current generation: cancels its running unattended operations, and every later one
 * that registers for it, and expires the approvals still pending that were asked under it.
 * Approved work runs on: it is the user's. The MCP server stop calls it before
 * it closes the sessions. Returns how many operations were running.
 */
export function endTransportGeneration(
  operations: GenerationOperations,
  approvals?: GenerationApprovals
): number {
  lastEnded = current;
  const ended = current;
  // `expireGeneration` changes every status before its first await, so none of the generation's
  // requests is pending once this returns.
  void approvals?.expireGeneration(ended).catch(() => undefined);
  return operations.stopByTransportGeneration(ended);
}
