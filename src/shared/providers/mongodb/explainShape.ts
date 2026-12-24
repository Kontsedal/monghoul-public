/**
 * Whether a document is a MongoDB explain: the one test the result view and the plan reader share.
 * A module with no imports, so the result view reads it at
 * boot without the plan code.
 *
 * An explain has one of these, each with what the server writes and a stored document does not:
 * - a planner tree: `queryPlanner.winningPlan` with a `stage`, a `queryPlan` (8.0's pushed-down
 *   plan), `shards` (a sharded find) or a `slotBasedPlan`;
 * - an aggregate's `stages`, each an object keyed by one `$` stage name, beside a server field of
 *   the server's type: `serverInfo` with a `version`, a `command` object, or an `explainVersion`
 *   such as `'1'`. A saved pipeline such as `{_id: 'a', stages: [{$match: {}}]}` has none;
 * - `shards` whose values are each a shard's explain, beside a field the server writes at the top
 *   of every captured sharded aggregate. A shard's value has no server field on 7.0 (`host` and
 *   `stages` only), so a shard's stages need none. A sharded aggregate routed whole to one shard
 *   has no `mergeType` (8.0.15), so none is asked for.
 */

const plainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** The keys of a winning plan, one of which every captured explain has (7.0, 8.0.15). */
const PLAN_KEYS = ['stage', 'queryPlan', 'shards', 'slotBasedPlan'];

/** Whether `value` holds a server field of the server's own type. */
function hasServerField(value: Record<string, unknown>): boolean {
  const info = value['serverInfo'];
  const version = value['explainVersion'];
  return (
    (plainObject(info) && typeof info['version'] === 'string') ||
    plainObject(value['command']) ||
    (typeof version === 'string' && /^\d+$/.test(version))
  );
}

/**
 * The fields the server writes beside `shards` in every captured sharded aggregate (7.0.30 and
 * 8.0.15), with their types.
 */
function besideShards(value: Record<string, unknown>): boolean {
  const split = value['splitPipeline'];
  return (
    hasServerField(value) ||
    typeof value['ok'] === 'number' ||
    plainObject(value['serverParameters']) ||
    typeof value['mergeType'] === 'string' ||
    split === null ||
    plainObject(split)
  );
}

/** An aggregate's stages: a non-empty array of objects, each keyed by one `$` stage name. */
function isStages(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((stage) => plainObject(stage) && (Object.keys(stage)[0] ?? '').startsWith('$'))
  );
}

/** A planner tree whose winning plan has a key every captured plan has. */
function isPlannerTree(value: Record<string, unknown>): boolean {
  const planner = value['queryPlanner'];
  const winning = plainObject(planner) ? planner['winningPlan'] : undefined;
  return plainObject(winning) && PLAN_KEYS.some((key) => winning[key] !== undefined);
}

/** A planner tree, or stages; a top-level document's stages need a server field too. */
function isPlan(value: Record<string, unknown>, top: boolean): boolean {
  if (isPlannerTree(value)) return true;
  if (!isStages(value['stages'])) return false;
  return !top || hasServerField(value);
}

/** A shard's explain: its own plan, or shards of its own. */
export function isShardExplain(value: unknown): boolean {
  return plainObject(value) && (isPlan(value, false) || isShards(value['shards']));
}

/** A non-empty `shards` object whose every value is a shard's explain. */
function isShards(value: unknown): boolean {
  if (!plainObject(value)) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every(isShardExplain);
}

/** Whether `value` is a MongoDB explain. */
export function isExplainShape(value: unknown): boolean {
  if (!plainObject(value)) return false;
  return isPlan(value, true) || (isShards(value['shards']) && besideShards(value));
}
