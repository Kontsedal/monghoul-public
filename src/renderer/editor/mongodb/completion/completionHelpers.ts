/** Cursor-level helpers for MongoDB completion. Whole-document parsing lives in `parse/`. */

import type { SchemaField } from '@shared/types';
import { openBracketStack, scanDocument, TEMPLATE_HOLE } from '../parse/documentScan';

export {
  isInsideComment,
  isInsideMultilineString,
  stringContextAt
} from '../parse/documentScan';

export interface OperatorMatch {
  hasOperator: boolean;
  /** 0-based position of the `$` in the line text */
  operatorStart: number;
  /** Characters after `$` (e.g. "mat" for `$mat`) */
  partialOperator: string;
  /**
   * The `$` opens a quoted operator key (`{ '$ma| }`), so the caller must let completion fire and
   * swallow the quotes. Only at a key position: `x: '$|'` is a field reference.
   */
  quoted: boolean;
}

/** A `$operator` at the cursor, after `{`, `,`, `:`, whitespace, `[`, `(` or at the start. */
export function matchOperatorAtCursor(text: string): OperatorMatch {
  const match = text.match(/(?:^|[{\s,:(["'[])(\$([a-zA-Z0-9]*))$/);
  if (match) {
    const operatorStart = text.length - match[1]!.length;
    const before = text[operatorStart - 1];
    const afterQuote = before === '"' || before === "'";
    return {
      hasOperator: true,
      operatorStart,
      partialOperator: match[2] || '',
      quoted: afterQuote && /[{,]\s*$/.test(text.slice(0, operatorStart - 1))
    };
  }
  return { hasOperator: false, operatorStart: -1, partialOperator: '', quoted: false };
}

/**
 * The range a quoted operator key's snippet replaces, in 1-based columns. The closing quote is
 * included only if present: Monaco's auto-close adds one, and a typed key may lack it.
 */
export function quotedKeyRange(
  lineText: string,
  cursorColumn: number,
  operatorStart: number
): { startColumn: number; endColumn: number } {
  const closing = lineText[cursorColumn - 1];
  return {
    startColumn: operatorStart, // 1-based column of the opening quote
    endColumn: closing === '"' || closing === "'" ? cursorColumn + 1 : cursorColumn
  };
}

/**
 * True inside the string argument of `collection("…` or `getCollection("…`. Any non-quote may
 * follow, so the list stays open while the user narrows it.
 */
export function isInCollectionCall(text: string): boolean {
  return /(?:db\.)?(?:collection|getCollection)\s*\(\s*["'][^"']*$/.test(text);
}

/**
 * The range for an operator snippet. After `{ $ma|`, it grows to cover the `{` and a following
 * `}`, and the caller must then insert the full snippet with braces (`includesBraces`).
 */
export function calculateSnippetRange(
  lineText: string,
  cursorColumn: number,
  operatorStart: number
): {
  startColumn: number;
  endColumn: number;
  /** true when the range covers a surrounding `{ … }` pair */
  includesBraces: boolean;
} {
  let startCol = operatorStart + 1;
  let endCol = cursorColumn;
  let includesBraces = false;

  const beforeOp = lineText.substring(0, operatorStart);
  const braceMatch = beforeOp.match(/\{\s*$/);
  if (braceMatch) {
    startCol = operatorStart - braceMatch[0].length + 1;

    const afterCursor = lineText.substring(cursorColumn - 1);
    const closeMatch = afterCursor.match(/^\s*}/);
    if (closeMatch) {
      endCol = cursorColumn + closeMatch[0].length;
    }

    includesBraces = true;
  }

  return { startColumn: startCol, endColumn: endCol, includesBraces };
}

/**
 * The key whose value (or array element) the string at `stringStart` is: `"from"` for
 * `from: "ord`. It reads the whole text, so a key on an earlier line is found.
 */
export function detectPropertyKey(text: string, stringStart: number): string | null {
  const before = text.slice(0, stringStart);
  // The `[ … ` group is for an array element. It cannot cross a `]`: `a: [1,2], b: "|"` is `b`.
  const match = before.match(/(?:["']([^"']+)["']|([a-zA-Z_$][\w.$]*))\s*:\s*(?:\[[^\]]*)?$/);
  return match ? match[1] || match[2] || null : null;
}

/** The `$op:` key left of the brace at `index`. A comment may sit between colon and brace. */
const KEY_BEFORE_BRACE =
  /(?:["']([^"']+)["']|([A-Za-z_$][\w$]*))\s*:\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*)*$/;

function operatorBefore(textBeforeCursor: string, index: number): string | null {
  const match = textBeforeCursor.slice(0, index).match(KEY_BEFORE_BRACE);
  const key = match ? (match[1] ?? match[2] ?? null) : null;
  return key?.startsWith('$') ? key : null;
}

/** The operator whose body the innermost open brace is, or null. */
export function findEnclosingOperator(textBeforeCursor: string): string | null {
  const stack = openBracketStack(textBeforeCursor);
  const innermost = stack[stack.length - 1];
  if (innermost?.char !== '{') return null;
  return operatorBefore(textBeforeCursor, innermost.index);
}

/**
 * The key path from `stageType`'s body down to the cursor, or null when the nearest operator is
 * another one. `bodyIsStage` is for the stage editor, where no `$bucket:` precedes the brace.
 */
export function stageBodyPath(
  textBeforeCursor: string,
  stageType: string | null | undefined,
  bodyIsStage = false
): string[] | null {
  if (!stageType) return null;
  const { operator, path } = operatorKeyPath(textBeforeCursor);
  if (operator !== stageType && !(bodyIsStage && operator === null)) return null;
  return path;
}

/**
 * The nearest enclosing operator and the key path from its body to the cursor, outermost first.
 * Arrays add no segment. With no operator, the path is still returned for the stage editor.
 */
export function operatorKeyPath(textBeforeCursor: string): {
  operator: string | null;
  path: string[];
} {
  const stack = openBracketStack(textBeforeCursor);
  const path: string[] = [];

  for (let i = stack.length - 1; i >= 0; i--) {
    const { index } = stack[i]!;
    const operator = operatorBefore(textBeforeCursor, index);
    if (operator) return { operator, path: path.reverse() };
    const match = textBeforeCursor.slice(0, index).match(KEY_BEFORE_BRACE);
    const key = match ? (match[1] ?? match[2] ?? null) : null;
    if (key) path.push(key);
  }
  return { operator: null, path: path.reverse() };
}

/** The function being called, for a `(` at `index`. */
const CALLEE_BEFORE_PAREN = /([A-Za-z_$][\w$]*)\s*$/;

/**
 * Every name the cursor is nested in, innermost first: operators, plain keys and callees. Needed
 * for keys with no operator above them, such as `level` in `readConcern({ level })`.
 */
export function enclosingKeyChain(textBeforeCursor: string): string[] {
  const chain: string[] = [];
  for (const { char, index } of scanDocument(textBeforeCursor).brackets.reverse()) {
    // Text before a `${` is template text, not a name.
    if (char === TEMPLATE_HOLE) continue;
    const before = textBeforeCursor.slice(0, index);
    const match = char === '(' ? before.match(CALLEE_BEFORE_PAREN) : before.match(KEY_BEFORE_BRACE);
    const name = match ? (match[1] ?? match[2] ?? null) : null;
    if (name) chain.push(name);
  }
  return chain;
}

/** One step of the enclosing path: the key, and the bracket its value opened. */
export interface KeyPathStep {
  /** The key in front of the bracket, or null for an array element or an anonymous brace. */
  name: string | null;
  bracket: string;
  /** Offset of the bracket, so a caller can read the body it opened. */
  index: number;
}

/**
 * The enclosing path with bracket kinds, innermost first: `update:` is a document under `{` and
 * a pipeline under `[`.
 */
export function enclosingKeyPath(textBeforeCursor: string): KeyPathStep[] {
  const path: KeyPathStep[] = [];
  for (const { char, index } of scanDocument(textBeforeCursor).brackets.reverse()) {
    if (char === TEMPLATE_HOLE) continue;
    const before = textBeforeCursor.slice(0, index);
    const match = char === '(' ? before.match(CALLEE_BEFORE_PAREN) : before.match(KEY_BEFORE_BRACE);
    path.push({ name: match ? (match[1] ?? match[2] ?? null) : null, bracket: char, index });
  }
  return path;
}

/**
 * Every operator body the cursor is inside, innermost first. It asks about ancestors, so an
 * `$expr` that already closed does not count.
 */
export function enclosingOperatorChain(textBeforeCursor: string): string[] {
  const chain: string[] = [];
  for (const { char, index } of openBracketStack(textBeforeCursor).reverse()) {
    if (char !== '{') continue;
    const op = operatorBefore(textBeforeCursor, index);
    if (op) chain.push(op);
  }
  return chain;
}

/**
 * Where a pipeline lives inside an operator's body, as a key path (`*` is a user-named segment).
 * An allowlist: looser tests match a projected `pipeline` field too.
 */
const PIPELINE_PATHS: Record<string, readonly (readonly string[])[]> = {
  // `whenMatched` accepts a pipeline as well as a keyword.
  $merge: [['whenMatched']],
  $lookup: [['pipeline']],
  $unionWith: [['pipeline']],
  $facet: [['*']],
  $rankFusion: [['input', 'pipelines', '*']],
  $scoreFusion: [['input', 'pipelines', '*']]
};

/**
 * Pipelines that are a key inside a call's options document, such as
 * `findAndModify({ update: [ … ] })`. No operator encloses them.
 */
const CALL_PIPELINE_PATHS: Record<string, readonly (readonly string[])[]> = {
  findAndModify: [['update']],
  // A bulkWrite element is `{ updateOne: { filter, update } }`, one user-chosen name down.
  bulkWrite: [['update', '*']],
  createCollection: [['pipeline']],
  createView: [['pipeline']]
};

/**
 * Matched as an exact path from the call, so a `pipeline` field inside a `validator` schema is
 * not a pipeline.
 */
export function isCallPipelineKey(chain: readonly string[]): boolean {
  for (const [callee, paths] of Object.entries(CALL_PIPELINE_PATHS)) {
    const callAt = chain.indexOf(callee);
    if (callAt === -1) continue;
    const between = chain.slice(0, callAt);
    for (const path of paths) {
      if (path.length !== between.length) continue;
      if (path.every((seg, i) => seg === '*' || seg === between[i])) return true;
    }
  }
  return false;
}

const isPipelinePath = (operator: string, path: readonly string[]): boolean =>
  (PIPELINE_PATHS[operator] ?? []).some(
    (spec) => spec.length === path.length && spec.every((seg, i) => seg === '*' || seg === path[i])
  );

/**
 * Calls whose array argument is a pipeline. `replaceOne` is absent: MongoDB rejects a pipeline
 * there. A comment may sit between the callee and the `(`.
 */
const PIPELINE_ARGUMENT_CALL =
  /(?:^|[^\w$])(?:aggregate|watch|updateOne|updateMany|update|findOneAndUpdate|createView)\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*)*$/;

/** From the comma count the scan keeps, which ignores commas in nested objects. */
export function isFirstElementOfArray(textBeforeCursor: string): boolean {
  const stack = openBracketStack(textBeforeCursor);
  return (stack[stack.length - 1]?.precedingCommas ?? 0) === 0;
}

/**
 * Is the cursor a direct element of a pipeline array? The array must be a call argument
 * (`aggregate([…])`), a pipeline-valued key, or a named pipeline in `$facet` or a fusion stage.
 */
export function isAtPipelineStageLevel(
  textBeforeCursor: string,
  /** The stage-editor body's stage: its root is known but unwritten. */
  bodyStageOperator?: string
): boolean {
  // The unfiltered stack keeps parens, to tell a call argument from an array after a comma.
  const stack = scanDocument(textBeforeCursor).brackets;
  const innermost = stack[stack.length - 1];
  const parent = stack[stack.length - 2];
  const grandparent = stack[stack.length - 3];
  if (innermost?.char !== '{') return false;

  // A `{` directly in the call's parens is the options document. The variadic
  // `aggregate({…}, {…})` is mongosh only: the Node driver throws on it.
  if (parent?.char === '(') return false;

  if (parent?.char !== '[') return false;

  // A call argument: the array's parent is a `(` of a call that takes a pipeline. A `,` before
  // the `[` is not enough: `$concatArrays: [[], [ … ]]` has one.
  if (grandparent?.char === '(') {
    return PIPELINE_ARGUMENT_CALL.test(textBeforeCursor.slice(0, grandparent.index));
  }

  // Otherwise the array sits at a pipeline position in an operator's body,
  const { operator, path } = operatorKeyPath(textBeforeCursor);
  if (operator !== null) return isPipelinePath(operator, path);
  // or, in the stage editor, in the body's own stage,
  if (bodyStageOperator !== undefined) {
    const keys = enclosingKeyChain(textBeforeCursor).filter((k) => !k.startsWith('$'));
    if (isPipelinePath(bodyStageOperator, keys.reverse())) return true;
  }
  // or is the pipeline-valued key of a call's options document.
  return isCallPipelineKey(enclosingKeyChain(textBeforeCursor));
}

/**
 * The key whose value the cursor starts before any bracket: `{ $group: { values: $| } }`, so
 * `$push` is offered before the braces are typed. Null in a key position.
 */
export function pendingValueKey(textBeforeCursor: string): string | null {
  // A comment may sit between the colon and the value, as in `KEY_BEFORE_BRACE`.
  const match = textBeforeCursor.match(
    /(?:["']([^"']+)["']|([A-Za-z_$][\w$.]*))\s*:\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*)*\$?[\w$]*$/
  );
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/**
 * Is the cursor where a key goes: after `{` or `,`, or inside an identifier there? It reads the
 * whole text, because a snippet's `{` is usually on the line above.
 */
export function isAtKeyPosition(textBeforeCursor: string): boolean {
  // A key may hold a dot (`shipping.|`) or a digit (`field1`).
  return /[{,]\s*[\w$.]*$/.test(textBeforeCursor);
}

/** The collection name of the last `collection("name")` or `getCollection("name")` call. */
export function detectCollectionName(text: string): string | null {
  const matches = [
    ...text.matchAll(/(?:db\.)?(?:collection|getCollection)\s*\(\s*["']([^"']+)["']\s*\)/g)
  ];
  return matches.length > 0 ? (matches[matches.length - 1]![1] ?? null) : null;
}

/** The `from` collection of the last `$lookup` or `$graphLookup` before the cursor. */
export function detectLookupFromCollection(fullText: string): string | null {
  const lookupIdx = Math.max(fullText.lastIndexOf('$lookup'), fullText.lastIndexOf('$graphLookup'));
  if (lookupIdx === -1) return null;
  const afterLookup = fullText.slice(lookupIdx);
  const fromMatch = afterLookup.match(/from\s*:\s*["']([^"']+)["']/);
  return fromMatch ? (fromMatch[1] ?? null) : null;
}

/** Enum values of schema fields, by dotted field path. */
export function collectEnumValues(fields: SchemaField[], prefix = ''): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const field of fields) {
    const fullPath = prefix ? `${prefix}.${field.name}` : field.name;
    if (field.enumValues && field.enumValues.length > 0) {
      result.set(fullPath, field.enumValues);
    }
    if (field.nested && field.nested.length > 0) {
      for (const [k, v] of collectEnumValues(field.nested, fullPath)) {
        result.set(k, v);
      }
    }
  }
  return result;
}
