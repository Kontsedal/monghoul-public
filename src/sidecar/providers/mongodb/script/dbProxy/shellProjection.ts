/**
 * The refusal of mongosh's `find(filter, projection)`, which the Node driver would ignore. It runs
 * in the guarded proxy and in a script's worker, so the script sees the throw at the call.
 */
import { FIND_OPTION_NAMES } from '@shared/providers/mongodb/mongoDriverOptions';

/** Tells a driver options bag from a mongosh projection; shared with the editor. */
const FIND_OPTION_KEYS = FIND_OPTION_NAMES;

/** `1`, `0`, `true`, `false`, or a projection operator like `{ $slice: 2 }`. */
function isProjectionValue(value: unknown): boolean {
  if (value === 0 || value === 1 || value === true || value === false) return true;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value as Record<string, unknown>);
    return (
      keys.length > 0 && keys.every((k) => k === '$slice' || k === '$elemMatch' || k === '$meta')
    );
  }
  return false;
}

/**
 * The user's projection as code, for the refusal's suggestion. An `$elemMatch` filter is left out,
 * because its values are the user's data.
 */
function projectionText(entries: [string, unknown][]): string {
  const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
  const value = (projected: unknown): string => {
    if (!projected || typeof projected !== 'object') return String(projected);
    const operators = Object.entries(projected as Record<string, unknown>).map(
      ([operator, argument]) =>
        `${operator}: ${operator === '$elemMatch' ? '{ … }' : JSON.stringify(argument)}`
    );
    return `{ ${operators.join(', ')} }`;
  };
  return `{ ${entries.map(([name, projected]) => `${key(name)}: ${value(projected)}`).join(', ')} }`;
}

/**
 * Refuse mongosh's `find(filter, { name: 1 })`, which the driver would ignore and return every
 * field. Fires only when no key is a driver option and every value looks like a projection.
 */
export function assertNotAShellProjection(method: 'find' | 'findOne', options: unknown): void {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return;
  const entries = Object.entries(options as Record<string, unknown>);
  if (entries.length === 0) return;
  if (entries.some(([key]) => FIND_OPTION_KEYS.has(key))) return;
  if (!entries.every(([, value]) => isProjectionValue(value))) return;

  const fields = projectionText(entries);
  const fix =
    method === 'find'
      ? `.project(${fields}) on the cursor, or { projection: ${fields} } as the second argument`
      : `{ projection: ${fields} } as the second argument`;
  throw new TypeError(
    `${method}(filter, projection) is mongo shell syntax; this editor runs the Node driver, ` +
      `where the second argument is an options bag and a projection there is ignored. Use ${fix}.`
  );
}
