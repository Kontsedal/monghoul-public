import { monaco } from '@renderer/editor/monacoSetup';
import { nameInString } from '@shared/snippetPlaceholder';
import { detectPropertyKey, type stringContextAt } from './completionHelpers';
import { rangeOnLine } from './completionItems';
import { filterFieldsByLevel, keyFieldPaths } from './fieldPathCompletions';
import type { resolvePosition } from './resolvePosition';
import { isPlainFieldNameKey } from './stageStringCompletions';

/**
 * The field-path section of the stage editor's completion provider (`stageCompletions.ts`):
 * field names at a key, and field references inside a string. It runs inside that provider and
 * pushes onto its suggestion list, so the order of the sections there is unchanged.
 */

/**
 * A field path written as an object KEY. A key that is not an identifier needs its quotes:
 * `{ shipping.city: 1 }` is a syntax error, and the stage then fails to run at all.
 */
const asKey = (path: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(path) ? path : JSON.stringify(path);

export type StageFieldSuggestionInput = {
  paths: string[];
  op: string;
  position: import('monaco-editor').Position;
  fullText: string;
  textUntilPosition: string;
  stringCtx: ReturnType<typeof stringContextAt>;
  resolved: ReturnType<typeof resolvePosition>;
  dottedKeys: boolean;
  isValuePosition: boolean;
  /** Set when a slot with its OWN answer has filled the list — see the collection branch. */
  collectionSlotAnswered: boolean;
  isIndexed: (field: string) => boolean | undefined;
  getCompoundIndexHint: (field: string) => number | null;
};

/**
 * Push the field suggestions for this position onto `suggestions`.
 *
 * @returns true when a filter key's list grows on the next key. See `keyFieldPaths`.
 */
export function pushStageFieldSuggestions(
  suggestions: monaco.languages.CompletionItem[],
  input: StageFieldSuggestionInput
): boolean {
  const {
    paths,
    op,
    position,
    fullText,
    textUntilPosition,
    stringCtx,
    resolved,
    dottedKeys,
    isValuePosition,
    collectionSlotAnswered,
    isIndexed,
    getCompoundIndexHint
  } = input;
  let incomplete = false;

  // ── Field path suggestions ──
  // Progressive disclosure, one level at a time, by the query editor's own functions
  // (`filterFieldsByLevel`). The filter-key rule, `keyFieldPaths`,
  // is shared too, so a `$match` here offers the same dotted paths as one in the query editor.
  //
  // Same question the query editor asks, from the same flag — see `takesNothing`.
  if (paths.length > 0 && resolved.takesNothing !== true && !collectionSlotAnswered) {
    if (stringCtx.inString) {
      const typed = stringCtx.content;
      const replaceStart = stringCtx.stringStart + 2;

      // WHICH FORM a field takes here, decided the way the query editor decides it. This used
      // to be "did the user already type a `$`", which is not a question about the position:
      // `$unwind`'s `path` is documented as `"$items"` and was offered `items`, so accepting
      // the suggestion produced a stage that does nothing.
      const stringPropertyKey = detectPropertyKey(fullText, stringCtx.stringStartOffset);
      const wantsFieldRef =
        typed.startsWith('$') || (op !== '$match' && !isPlainFieldNameKey(stringPropertyKey, op));

      // A query predicate's string VALUE holds application data, not a field name — the same
      // rule the query editor applies, and for the same reason: `{ status: "|" }` was offered
      // the ten field names beside the four values that belong, and typing `p` to reach
      // `paid` kept `shipping` in the list. The known values still come from the enum gate.
      const predicateValueString =
        resolved.kind === 'query-predicate' && stringPropertyKey !== null;

      if (wantsFieldRef) {
        const search = typed.startsWith('$') ? typed.slice(1) : typed;
        const filtered = filterFieldsByLevel(paths, search);
        for (const path of filtered) {
          if (search !== '' && !path.toLowerCase().includes(search.toLowerCase())) continue;
          const ref = `$${path}`;
          const hasChildren = paths.some((p) => p.startsWith(`${path}.`));
          suggestions.push({
            label: ref,
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: nameInString(ref),
            range: rangeOnLine(position, replaceStart, position.column),
            detail: hasChildren ? 'Field (has nested)' : 'Field reference',
            sortText: `1_${path}`,
            filterText: ref
          });
        }
      } else if (!predicateValueString) {
        // A quoted key: `{ "ship| }` in a `$match` offers the dotted paths too.
        const keyPaths = keyFieldPaths(paths, typed, dottedKeys);
        incomplete = keyPaths.incomplete;
        for (const path of [...keyPaths.level, ...keyPaths.deeper]) {
          if (typed !== '' && !path.toLowerCase().includes(typed.toLowerCase())) continue;
          const hasChildren = paths.some((p) => p.startsWith(`${path}.`));
          suggestions.push({
            label: path,
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: nameInString(path),
            range: rangeOnLine(position, replaceStart, position.column),
            detail: hasChildren
              ? 'Field (has nested)'
              : path.includes('.')
                ? 'Nested field'
                : 'Field',
            sortText: path.includes('.') ? `2_${path}` : `1_${path}`,
            filterText: path
          });
        }
      }
    } else if (!stringCtx.inString && !isValuePosition) {
      // Key position: suggest field names with stage-specific snippets
      //
      // A brace opened as a VALUE — `{ total: { | } }` — is NOT a key position: what belongs
      // there is that field's comparison operators, which the families gate has already
      // pushed. The test below sees a trailing `{` and read it as "the user is naming a
      // field", so ten field names arrived on top of the operators in a slot that takes none
      // of them, and the query editor answered the same cursor with the operators alone.
      const atValueBrace = /:\s*\{\s*$/.test(textUntilPosition);
      const isKeyPosition =
        !atValueBrace &&
        (/(?:{\s*|,\s*)$/.test(textUntilPosition.trimEnd()) || suggestions.length === 0);
      const FIELD_KEY_STAGES = new Set([
        '$sort',
        '$match',
        '$project',
        '$addFields',
        '$set',
        '$unset'
      ]);

      if (isKeyPosition && FIELD_KEY_STAGES.has(op)) {
        // Read from the LINE rather than from Monaco's word, which stops at a dot: with
        // `{ shipping.| }` the word is empty and the level filter answered with the top-level
        // fields the cursor had just left. Same reason as the query editor's fallback.
        const typedWord = (/[\w$]*(?:\.[\w$]*)*$/.exec(textUntilPosition)?.[0] ?? '').toLowerCase();
        const word = { startColumn: position.column - typedWord.length };
        // `$match`, `$sort` and `$project` keys take the dotted paths; the others name
        // one level at a time.
        const keyPaths = keyFieldPaths(paths, typedWord, dottedKeys);
        incomplete = keyPaths.incomplete;
        const deeper = new Set(keyPaths.deeper);
        for (const path of [...keyPaths.level, ...keyPaths.deeper]) {
          if (typedWord !== '' && !path.toLowerCase().includes(typedWord)) continue;
          const hasChildren = paths.some((p) => p.startsWith(`${path}.`));
          const key = asKey(path);

          const indexed = isIndexed(path);
          // A path below the typed level ranks after the level, so `shipping` leads the
          // `shipping.city` it contains.
          const sortPrefix = indexed ? '0' : deeper.has(path) ? 'c' : hasChildren ? 'b' : 'a';
          const indexLabel = indexed ? ' (indexed)' : '';

          if (op === '$sort') {
            const compoundDir = getCompoundIndexHint(path);
            const compoundLabel = compoundDir !== null ? ' (next in index)' : '';
            // If compound index suggests a direction, show that first
            const primaryDir = compoundDir === -1 ? -1 : 1;
            const secondaryDir = compoundDir === -1 ? 1 : -1;
            const sp = compoundDir !== null ? '00' : sortPrefix;
            suggestions.push({
              label: `${path}: ${primaryDir}`,
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: `${key}: ${primaryDir}`,
              range: rangeOnLine(position, word.startColumn, position.column),
              detail: `Sort ${primaryDir === 1 ? 'ascending' : 'descending'}${indexLabel}${compoundLabel}`,
              sortText: `${sp}${path}`,
              filterText: path
            });
            suggestions.push({
              label: `${path}: ${secondaryDir}`,
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: `${key}: ${secondaryDir}`,
              range: rangeOnLine(position, word.startColumn, position.column),
              detail: `Sort ${secondaryDir === 1 ? 'ascending' : 'descending'}${indexLabel}`,
              sortText: `${sp}${path}z`,
              filterText: path
            });
          } else if (op === '$project') {
            suggestions.push({
              label: `${path}: 1`,
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: `${key}: 1`,
              range: rangeOnLine(position, word.startColumn, position.column),
              detail: 'Include',
              sortText: `${sortPrefix}${path}`,
              filterText: path
            });
            suggestions.push({
              label: `${path}: 0`,
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: `${key}: 0`,
              range: rangeOnLine(position, word.startColumn, position.column),
              detail: 'Exclude',
              sortText: `${sortPrefix}${path}z`,
              filterText: path
            });
          } else {
            // $match, $addFields, $set, $unset — suggest plain key
            const detail = indexed
              ? 'Indexed field'
              : hasChildren
                ? 'Field (has nested)'
                : path.includes('.')
                  ? 'Nested field'
                  : 'Field';
            suggestions.push({
              label: path,
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: key,
              range: rangeOnLine(position, word.startColumn, position.column),
              detail,
              sortText: `${sortPrefix}${path}`,
              filterText: path
            });
          }
        }
      } else if (suggestions.length === 0 && !atValueBrace) {
        // Generic fallback: quoted field names
        const typedWord = (/[\w$]*(?:\.[\w$]*)*$/.exec(textUntilPosition)?.[0] ?? '').toLowerCase();
        const wordStart = position.column - typedWord.length;
        // A filter slot of another stage, such as `$geoNear.query`, takes dotted keys too.
        const keyPaths = keyFieldPaths(paths, typedWord, dottedKeys);
        incomplete = keyPaths.incomplete;
        for (const path of [...keyPaths.level, ...keyPaths.deeper]) {
          if (typedWord !== '' && !path.toLowerCase().includes(typedWord)) continue;
          suggestions.push({
            label: path,
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: `"${path}"`,
            range: rangeOnLine(position, wordStart, position.column),
            detail: path.includes('.') ? 'Nested field' : 'Field',
            sortText: path.includes('.') ? `b${path}` : `a${path}`,
            filterText: path
          });
        }
      }
    }
  }
  return incomplete;
}
