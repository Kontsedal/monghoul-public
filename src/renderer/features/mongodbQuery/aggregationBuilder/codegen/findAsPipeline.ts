/**
 * A `find()` chain read as the pipeline it equals, so the builder opens a collection tab's code as
 * stages. `findAsAggregateCode` writes `aggregate()` code that `parsePipelineCode` reads like any
 * pipeline. The tab's code changes only when the user edits in the builder (`lastSyncedCode`).
 *
 * The stages follow MongoDB's cursor order whatever order the chain names: `$match`, `$sort`,
 * `$skip`, `$limit`, then `$project`, so a sort on a projected-out field still sorts. An empty
 * filter, projection or sort, and `limit(0)`, write no stage.
 *
 * Only a chain whose result cannot change is read; anything else returns null:
 * - an argument that is not an object literal, or a skip or limit that is not a whole number;
 * - a method other than `project`, `sort`, `skip`, `limit` and a closing `toArray()`, or one of
 *   them twice;
 * - a filter with `$where`, `$near` or `$nearSphere`, which `$match` refuses;
 * - a projection or sort with any `$` operator (`$elemMatch`, `$slice`, positional `$`,
 *   `$natural`).
 */
import { collectionCall } from '@shared/codeLiterals';
import { closingBracket, skipTrivia } from './stageBodyScanner';

/** `db.collection('name').find(`, `db.getCollection('name').find(` or `db.name.find(`. */
const FIND_CALL =
  /db\s*\.\s*(?:collection\(\s*['"]([^'"]+)['"]\s*\)|getCollection\(\s*['"]([^'"]+)['"]\s*\)|([a-zA-Z_]\w*))\s*\.\s*find\s*\(/;

const CURSOR_METHODS = new Set(['project', 'sort', 'skip', 'limit']);
const MATCH_REFUSES = /\$(where|near|nearSphere)\b/;

/** The arguments of the call whose `(` is at `open`: their texts and the index after `)`. */
function callArguments(code: string, open: number): { args: string[]; end: number } | null {
  const close = closingBracket(code, open);
  if (close === -1) return null;
  const args: string[] = [];
  let i = open + 1;
  while (true) {
    i = skipTrivia(code, i);
    if (i === -1 || i > close) return null;
    if (code[i] === ')') break;
    const start = i;
    if (code[i] === '{') {
      const end = closingBracket(code, i);
      if (end === -1 || end > close) return null;
      i = end + 1;
    } else {
      const number = /^\d+/.exec(code.slice(i));
      if (!number) return null;
      i += number[0].length;
    }
    args.push(code.slice(start, i));
    i = skipTrivia(code, i);
    if (i === -1) return null;
    if (code[i] === ',') i++;
    else if (code[i] !== ')') return null;
  }
  return { args, end: close + 1 };
}

/** `{}` with nothing in it but white space and comments. */
const isEmptyObject = (text: string) => skipTrivia(text, 1) === text.length - 1;
const isObject = (text: string | undefined) => text?.startsWith('{') === true;
const isCount = (text: string | undefined) => text !== undefined && /^\d+$/.test(text);

/**
 * The `aggregate()` code a `find()` chain equals, with the code before and after the chain kept as
 * typed, or null when the chain is not one the header lists.
 */
export function findAsAggregateCode(code: string): string | null {
  const head = FIND_CALL.exec(code);
  if (!head) return null;
  const collectionName = head[1] || head[2] || head[3];
  if (!collectionName) return null;

  const find = callArguments(code, head.index + head[0].length - 1);
  if (!find || find.args.length > 2 || !find.args.every(isObject)) return null;
  const [filter, findProjection] = find.args;

  const parts = new Map<string, string>();
  let i = find.end;
  let after = '';
  while (true) {
    const next = skipTrivia(code, i);
    if (next === -1) return null;
    if (code[next] !== '.') {
      after = code.slice(i);
      break;
    }
    const name = /^\.\s*([a-zA-Z_]\w*)\s*\(/.exec(code.slice(next));
    if (!name) return null;
    if (name[1] === 'toArray') {
      after = code.slice(i);
      break;
    }
    if (!CURSOR_METHODS.has(name[1]!) || parts.has(name[1]!)) return null;
    const call = callArguments(code, next + name[0].length - 1);
    if (call?.args.length !== 1) return null;
    parts.set(name[1]!, call.args[0]!);
    i = call.end;
  }
  // A method after `toArray()` is not a pipeline's result any more.
  if (/^\s*\.\s*toArray\s*\(\s*\)\s*\./.test(after)) return null;

  if (findProjection !== undefined && parts.has('project')) return null;
  const projection = findProjection ?? parts.get('project');
  const sort = parts.get('sort');
  const skip = parts.get('skip');
  const limit = parts.get('limit');
  if (sort !== undefined && !isObject(sort)) return null;
  if (projection !== undefined && !isObject(projection)) return null;
  if (skip !== undefined && !isCount(skip)) return null;
  if (limit !== undefined && !isCount(limit)) return null;
  if (filter !== undefined && MATCH_REFUSES.test(filter)) return null;
  if (projection?.includes('$') || sort?.includes('$')) return null;

  const stages: string[] = [];
  if (filter !== undefined && !isEmptyObject(filter)) stages.push(`{ $match: ${filter} }`);
  if (sort !== undefined && !isEmptyObject(sort)) stages.push(`{ $sort: ${sort} }`);
  if (skip !== undefined && Number(skip) > 0) stages.push(`{ $skip: ${skip} }`);
  if (limit !== undefined && Number(limit) > 0) stages.push(`{ $limit: ${limit} }`);
  if (projection !== undefined && !isEmptyObject(projection)) {
    stages.push(`{ $project: ${projection} }`);
  }

  const before = code.slice(0, head.index);
  return `${before}${collectionCall(collectionName)}.aggregate([${stages.join(', ')}])${after}`;
}
