import { monaco } from '@renderer/editor/monacoSetup';
import type { MongoContext } from '../parse/types';
import {
  detectPropertyKey,
  enclosingKeyPath,
  isAtKeyPosition,
  isInCollectionCall
} from './completionHelpers';
import type { ResolvedPosition } from './resolvePosition';
import { isPlainFieldNameKey } from './stageStringCompletions';

/**
 * The generic field-path list, shared with the stage editor. It runs last among the field gates,
 * after `takesNothing` and `stageAware`.
 */
export interface FieldPathContext {
  ctx: MongoContext;
  stringCtx: {
    inString: boolean;
    content: string;
    stringStart: number;
    /** Whole-text offset of the opening quote — `detectPropertyKey` reads across lines. */
    stringStartOffset: number;
  };
  textUntilPosition: string;
  /** Source up to the cursor. The level rules read back past the current line. */
  fullText: string;
  position: { lineNumber: number; column: number };
  suggestions: monaco.languages.CompletionItem[];
  resolved: ResolvedPosition;
  /** Whether a stage-aware gate already produced suggestions for this position. */
  stageAware: boolean;
  rangeOnLine: (pos: { lineNumber: number }, startCol: number, endCol: number) => monaco.IRange;
  fieldTypeDoc: (
    path: string,
    collectionName: string | null,
    prefix?: string
  ) => monaco.IMarkdownString | undefined;
  getFieldPaths: (collectionName: string | null) => string[];
  /** Fields produced by earlier pipeline stages, which are offerable but not in the schema. */
  priorStageExtraFields: string[];
}

/** One nesting level at a time: `shipping.` offers `city`, not every top-level name too. */
export function filterFieldsByLevel(allPaths: string[], typed: string): string[] {
  const prefix = typed.includes('.') ? typed.substring(0, typed.lastIndexOf('.') + 1) : '';
  return allPaths.filter((p) => {
    if (prefix && !p.toLowerCase().startsWith(prefix.toLowerCase())) return false;
    const rest = prefix ? p.substring(prefix.length) : p;
    return !rest.includes('.');
  });
}

/**
 * A filter key, or a `$sort` or `$project` key, takes dotted paths, in both editors; `find` already
 * gets them from the generated `<Name>Filter` type.
 */
export function takesDottedKeys(resolved: ResolvedPosition): boolean {
  return resolved.kind === 'query-predicate' || resolved.dottedKeys === true;
}

/** Paths for the typed text; `incomplete` makes Monaco ask again on the next key. */
export function keyFieldPaths(
  allPaths: string[],
  typed: string,
  dottedKeys: boolean
): { level: string[]; deeper: string[]; incomplete: boolean } {
  const level = filterFieldsByLevel(allPaths, typed);
  if (!dottedKeys) return { level, deeper: [], incomplete: false };
  const cut = typed.lastIndexOf('.') + 1;
  const prefix = typed.slice(0, cut).toLowerCase();
  const deeper = allPaths.filter(
    (p) => p.toLowerCase().startsWith(prefix) && p.slice(cut).includes('.')
  );
  if (typed.length === cut) return { level, deeper: [], incomplete: deeper.length > 0 };
  return { level, deeper, incomplete: false };
}

/** The sub-document path the cursor is inside, used only when it prefixes a known path. */
function enclosingDocumentPath(fullText: string, fieldPaths: string[]): string {
  const names: string[] = [];
  for (const step of enclosingKeyPath(fullText)) {
    if (step.bracket !== '{' || step.name === null || step.name.startsWith('$')) break;
    names.push(step.name);
  }
  if (names.length === 0) return '';
  const prefix = `${names.reverse().join('.')}.`;
  return fieldPaths.some((p) => p.startsWith(prefix)) ? prefix : '';
}

/** The array operators whose elements are filters of the same collection. */
const FILTER_LISTS = new Set(['$and', '$or', '$nor']);

/**
 * A typed collection filter's key, where TypeScript already offers fields; Monaco would show them
 * twice.
 */
function inTypedFilter(fullText: string, method: string | null): boolean {
  if (!method) return false;
  const steps = enclosingKeyPath(fullText);
  for (let i = 0; steps[i]?.bracket === '{'; i += 2) {
    const next = steps[i + 1];
    if (next?.bracket === '(') {
      if (next.name !== method) return false;
      const receiver = fullText.slice(0, next.index);
      return !/getCollection\s*\(\s*(['"`])[^'"`]*\1\s*\)\s*\.\s*[\w$]+\s*$/.test(receiver);
    }
    if (next?.bracket !== '[' || !next.name || !FILTER_LISTS.has(next.name)) return false;
  }
  return false;
}

/** Push the fitting paths; returns whether the list is incomplete. */
export function pushFieldPathSuggestions(args: FieldPathContext): boolean {
  const {
    ctx,
    stringCtx,
    textUntilPosition,
    fullText,
    position,
    suggestions,
    resolved,
    stageAware,
    rangeOnLine,
    fieldTypeDoc,
    getFieldPaths,
    priorStageExtraFields
  } = args;

  // Field paths scoped to the detected collection, enriched with fields produced by prior
  // aggregation stages.
  const fieldPaths =
    priorStageExtraFields.length > 0 ? priorStageExtraFields : getFieldPaths(ctx.collectionName);

  if (fieldPaths.length === 0 || stageAware || resolved.takesNothing === true) return false;

  // A collection method's own filter, `find({ | })`, is left out: TypeScript already offers its
  // dotted keys from the generated `<Name>Filter`, so this provider would list each one twice.
  // Every other filter here is untyped, and a pipeline's `$match` is the common one.
  const dottedKeys = takesDottedKeys(resolved) && ctx.type !== 'query';

  if (stringCtx.inString && !isInCollectionCall(textUntilPosition)) {
    const typed = stringCtx.content;
    const replaceStart = stringCtx.stringStart + 2;

    // A `$` reference is an expression, but some keys take a plain field name
    // (`$vectorSearch.path`).
    const propertyKey = detectPropertyKey(fullText, stringCtx.stringStartOffset);
    const plainFieldName = isPlainFieldNameKey(propertyKey, ctx.currentStageType);
    const isFieldRef =
      typed.startsWith('$') ||
      (ctx.type === 'aggregation' && ctx.currentStageType !== '$match' && !plainFieldName);

    /** A predicate's string value is data, not a field name. */
    const predicateValueString = resolved.kind === 'query-predicate' && propertyKey !== null;

    if (isFieldRef) {
      const search = typed.startsWith('$') ? typed.slice(1) : typed;
      const filtered = filterFieldsByLevel(fieldPaths, search);
      for (const path of filtered) {
        if (search !== '' && !path.toLowerCase().includes(search.toLowerCase())) continue;
        const ref = `$${path}`;
        const hasChildren = fieldPaths.some((p) => p.startsWith(`${path}.`));
        suggestions.push({
          label: ref,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: ref,
          range: rangeOnLine(position, replaceStart, position.column),
          detail: hasChildren ? 'Field (has nested)' : 'Field reference',
          documentation: fieldTypeDoc(path, ctx.collectionName, `Reference to field \`${path}\``),
          sortText: `1_${path}`,
          filterText: ref
        });
      }
    } else if (!predicateValueString) {
      const { level, deeper, incomplete } = keyFieldPaths(fieldPaths, typed, dottedKeys);
      for (const path of [...level, ...deeper]) {
        if (typed !== '' && !path.toLowerCase().includes(typed.toLowerCase())) continue;
        const hasChildren = fieldPaths.some((p) => p.startsWith(`${path}.`));
        suggestions.push({
          label: path,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: path,
          range: rangeOnLine(position, replaceStart, position.column),
          detail: hasChildren
            ? 'Field (has nested)'
            : path.includes('.')
              ? 'Nested field'
              : 'Field',
          documentation: fieldTypeDoc(path, ctx.collectionName),
          sortText: path.includes('.') ? `2_${path}` : `1_${path}`,
          filterText: path
        });
      }
      return incomplete;
    }
    return false;
  }

  if (
    stringCtx.inString ||
    suggestions.length !== 0 ||
    // ...and the cursor is at a KEY of some document. Without that test an empty list read as
    // permission to append the schema ANYWHERE the provider had nothing else to say: a plain
    // JavaScript line (`const x = |`), and the numeric argument of a chained `.limit(|)` or
    // `.skip(|)`, both offered every field in the database as a quoted string.
    !isAtKeyPosition(fullText)
  ) {
    return false;
  }

  // Quoted-key fallback. The word comes from the line, since Monaco's word stops at a dot.
  const typedWord = (/[\w$]*(?:\.[\w$]*)*$/.exec(textUntilPosition)?.[0] ?? '').toLowerCase();
  const wordStart = position.column - typedWord.length;
  // The keys of a sub-document the user already opened are RELATIVE to it, so the prefix goes
  // into the filter and comes back off the label: inside `{ shipping: { | } }` the key to write
  // is `city`, not `shipping.city`.
  const enclosing = enclosingDocumentPath(fullText, fieldPaths);
  // TypeScript offers these keys already (`inTypedFilter`). Inside a sub-document it offers the
  // query operators and no field, and after an unquoted dot it offers nothing, so this provider
  // still answers there.
  if (
    ctx.type === 'query' &&
    takesDottedKeys(resolved) &&
    !typedWord.includes('.') &&
    inTypedFilter(fullText, ctx.method)
  ) {
    return false;
  }
  const { level, deeper, incomplete } = keyFieldPaths(
    fieldPaths,
    `${enclosing}${typedWord}`,
    dottedKeys
  );
  for (const path of [...level, ...deeper]) {
    const key = enclosing ? path.slice(enclosing.length) : path;
    if (typedWord !== '' && !key.toLowerCase().includes(typedWord)) continue;
    const hasChildren = fieldPaths.some((p) => p.startsWith(`${path}.`));
    suggestions.push({
      label: key,
      kind: monaco.languages.CompletionItemKind.Field,
      insertText: `"${key}"`,
      range: rangeOnLine(position, wordStart, position.column),
      detail: hasChildren ? 'Field (has nested)' : path.includes('.') ? 'Nested field' : 'Field',
      documentation: fieldTypeDoc(path, ctx.collectionName),
      sortText: path.includes('.') ? `b${path}` : `a${path}`,
      filterText: key
    });
  }
  return incomplete;
}
