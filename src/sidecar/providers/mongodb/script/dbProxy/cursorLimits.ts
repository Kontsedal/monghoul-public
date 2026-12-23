/**
 * Which cursors carry a limit the script set itself. The run reads such a cursor to its own end
 * rather than to the result cap. It asks about the cursor the script returned, so a limit on
 * another cursor of the same script does not lift the cap.
 */

/**
 * The documents a run reads from a cursor the script limited itself. A limit above it, such as
 * `.limit(1e9)`, is still read only this far, and the result says there is more.
 */
export const USER_LIMITED_RESULT_BUDGET = 100_000;

export interface CursorLimits {
  /** Records whether `cursor` carries the script's own limit now. */
  set(cursor: object, limited: boolean): void;
  has(value: unknown): boolean;
}

export function createCursorLimits(): CursorLimits {
  const limited = new WeakSet<object>();
  return {
    set(cursor, isLimited) {
      if (isLimited) limited.add(cursor);
      else limited.delete(cursor);
    },
    has: (value) => !!value && typeof value === 'object' && limited.has(value)
  };
}

/** Whether a `limit` value caps a find cursor. The driver reads 0 as no limit. */
export function limitCaps(limit: unknown): boolean {
  return typeof limit === 'number' && limit !== 0 && !Number.isNaN(limit);
}

/** Whether a pipeline has a `$limit` among its outer stages. */
export function pipelineCaps(pipeline: unknown): boolean {
  if (!Array.isArray(pipeline)) return false;
  return pipeline.some(
    (stage) => !!stage && typeof stage === 'object' && Object.hasOwn(stage, '$limit')
  );
}

/** The documents a run reads from the cursor the script returned. */
export function readCap(input: {
  userLimited: boolean;
  capUserLimited: boolean;
  resultLimit: number;
}): number {
  return input.userLimited && !input.capUserLimited
    ? Math.max(USER_LIMITED_RESULT_BUDGET, input.resultLimit)
    : input.resultLimit;
}

/** Strip top-level `$limit` and `$skip`; sub-pipeline limits shape joins and stay. */
export function stripPipelineLimits(pipeline: unknown): unknown {
  if (!Array.isArray(pipeline)) return pipeline;
  return pipeline.filter((stage) => {
    if (!stage || typeof stage !== 'object') return true;
    const keys = Object.keys(stage as Record<string, unknown>);
    if (keys.length !== 1) return true;
    const k = keys[0];
    return k !== '$limit' && k !== '$skip';
  });
}
