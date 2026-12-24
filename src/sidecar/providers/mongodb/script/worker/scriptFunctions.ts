/**
 * The places where the server runs a JavaScript function that a script may pass: `$where`, the
 * body of `$function`, the parts of `$accumulator`, and the functions of a `mapReduce` command. The
 * driver leaves a function out of a document, so `$where: function () {...}` would match every
 * document. A function in one of these places crosses as its source, in a BSON `Code`.
 */
import vm from 'node:vm';
import { Code } from '../../client/bson';

const ACCUMULATOR_PARTS = new Set(['init', 'accumulate', 'merge', 'finalize']);
const MAP_REDUCE_PARTS = new Set(['map', 'reduce', 'finalize']);

/**
 * The name of the place `key` holds in `record`, when the server runs a function there. `parentKey`
 * is the key `record` itself sits under.
 */
export function serverFunctionPlace(
  record: Record<string, unknown>,
  key: string,
  parentKey: string | undefined
): string | undefined {
  if (key === '$where') return '$where';
  if (parentKey === '$function' && key === 'body') return '$function body';
  if (parentKey === '$accumulator' && ACCUMULATOR_PARTS.has(key)) return `$accumulator ${key}`;
  if (Object.hasOwn(record, 'mapReduce') && MAP_REDUCE_PARTS.has(key)) return `mapReduce ${key}`;
  return undefined;
}

/**
 * The function's source as a `Code`. A source that does not read as a function expression, such as
 * a method in short form or a built-in, fails here rather than reach the server.
 */
export function functionAsCode(place: string, fn: (...args: unknown[]) => unknown): Code {
  const source = Function.prototype.toString.call(fn);
  try {
    new vm.Script(`(${source}\n)`);
  } catch {
    throw new TypeError(
      `${place} takes a function written as "function () { ... }", or its source as a string. ` +
        'The function given here has no source the server can run.'
    );
  }
  return new Code(source);
}
