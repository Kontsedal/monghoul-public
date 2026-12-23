import { monaco } from '@renderer/editor/monacoSetup';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { nameInString } from '@shared/snippetPlaceholder';
import type { MongoContext } from '../parse/types';
import type { DbSchema } from '../types';
import {
  detectLookupFromCollection,
  detectPropertyKey,
  isInCollectionCall
} from './completionHelpers';
import type { FieldPathInfo } from './fieldPaths';
import { rankLookupSuggestions } from './relationshipCompletions';

/**
 * String-position suggestions that depend on the stage: collection names for `$lookup.from` and
 * friends, ObjectId-first fields for `localField` and `foreignField`, `$` field references for
 * `$group._id`.
 *
 * @returns whether it produced anything; the caller then drops its generic field-path list.
 */
/**
 * Keys whose string value names a collection, and the stages that own them. Keyed on the name
 * alone, every `from` (such as a `$project` output field) offered collections. `$out`, `$merge` and
 * `$unionWith` own their own spelling for `{ $out: "archive" }`.
 */
const COLLECTION_KEY_OWNERS: Record<string, ReadonlySet<string>> = {
  from: new Set(['$lookup', '$graphLookup', '$unionWith']),
  // `$out` and `$merge` both take a `{ db, coll }` form beside the bare string.
  coll: new Set(['$unionWith', '$out', '$merge']),
  into: new Set(['$merge']),
  $out: new Set(['$out']),
  $merge: new Set(['$merge']),
  $unionWith: new Set(['$unionWith'])
};

/** Does this key name a collection in the stage the cursor is in? */
export function isCollectionNameKey(key: string, stageType: string | null | undefined): boolean {
  const owners = COLLECTION_KEY_OWNERS[key];
  return owners !== undefined && stageType != null && owners.has(stageType);
}

/**
 * Keys whose string value is a plain field NAME, and the stages that give them that meaning.
 *
 * Every aggregation string outside `$match` was treated as a `$`-prefixed field REFERENCE, which
 * is right for `$project: { x: "$total" }` and wrong for a slot the server reads as the literal
 * name of an indexed field: `$vectorSearch.path` was offered `$embedding`.
 *
 * A list rather than a rule about the word `path`, because `$unwind.path` IS written `"$items"` —
 * the same key, the opposite answer, one stage apart. The Search `path` is documented as taking
 * plain names ("`"path": "description"`, not `$description`").
 */
const PLAIN_FIELD_NAME_KEYS: Record<string, ReadonlySet<string>> = {
  path: new Set(['$vectorSearch', '$search', '$searchMeta']),
  // `$lookup` and `$graphLookup` name fields on the two sides of a join, all four as bare paths.
  // Written out here because the STAGE editor consults this table too: the query editor reaches
  // these keys through its stage-aware branch, which the stage editor does not have.
  localField: new Set(['$lookup']),
  foreignField: new Set(['$lookup']),
  connectFromField: new Set(['$graphLookup']),
  connectToField: new Set(['$graphLookup'])
};

/** Does this key take a plain field name rather than a `$`-prefixed reference? */
export function isPlainFieldNameKey(
  key: string | null | undefined,
  stageType: string | null | undefined
): boolean {
  if (key == null || stageType == null) return false;
  return PLAIN_FIELD_NAME_KEYS[key]?.has(stageType) === true;
}

/** What `pushStageAwareStringSuggestions` needs from the provider's closure. */
export interface StageStringContext {
  ctx: MongoContext;
  stringCtx: {
    inString: boolean;
    content: string;
    stringStart: number;
    /** Whole-text offset of the opening quote — `detectPropertyKey` reads across lines. */
    stringStartOffset: number;
  };
  textUntilPosition: string;
  /** Source up to the cursor — `$lookup` detection reads back past the current line. */
  fullText: string;
  position: { lineNumber: number; column: number };
  suggestions: monaco.languages.CompletionItem[];
  dbSchemas: DbSchema[];
  allCollectionNames: string[];
  rangeOnLine: (pos: { lineNumber: number }, startCol: number, endCol: number) => monaco.IRange;
  fieldTypeDoc: (
    path: string,
    collectionName: string | null,
    prefix?: string
  ) => monaco.IMarkdownString | undefined;
  getFieldPaths: (collectionName: string | null) => string[];
  getTypedFieldPaths: (collectionName: string | null) => FieldPathInfo[];
  /** Fields produced by earlier pipeline stages, which are offerable but not in the schema. */
  priorStageExtraFields: string[];
  /** The Database Map's relationships, when they still hold at the cursor. Empty changes nothing. */
  relationshipHints?: readonly RelationshipHint[];
}

export function pushStageAwareStringSuggestions(args: StageStringContext): boolean {
  const {
    ctx,
    stringCtx,
    textUntilPosition,
    fullText,
    position,
    suggestions,
    dbSchemas,
    allCollectionNames,
    rangeOnLine,
    fieldTypeDoc,
    getFieldPaths,
    getTypedFieldPaths,
    priorStageExtraFields,
    relationshipHints = []
  } = args;

  // Provide intelligent suggestions based on the current pipeline
  // stage and property key (e.g., collection names in $lookup.from,
  // ObjectId-prioritized fields in localField/foreignField, etc.)
  let stageAwareSuggestions = false;

  if (stringCtx.inString && ctx.currentStageType && !isInCollectionCall(textUntilPosition)) {
    const propKey = detectPropertyKey(fullText, stringCtx.stringStartOffset);
    const typed = stringCtx.content;
    const rStart = stringCtx.stringStart + 2; // 1-based, after opening quote
    const rRange = rangeOnLine(position, rStart, position.column);

    /**
     * One level of nesting at a time — the same progressive disclosure the two general field
     * branches apply, applied here too.
     *
     * Every slot below listed EVERY path instead, so a `$group`'s `_id` offered `$items.sku` and
     * `$shipping.city` from the first keystroke in the query editor while the stage editor, whose
     * general branch does filter, offered the ten top-level fields and waited for `items.`. Same
     * cursor, same schema, two lists — and on a real collection the unfiltered one is hundreds of
     * entries deep, which is what the filter exists to prevent.
     */
    const atCursorLevel = (paths: string[]): string[] => {
      const search = typed.startsWith('$') ? typed.slice(1) : typed;
      const prefix = search.includes('.') ? search.slice(0, search.lastIndexOf('.') + 1) : '';
      return paths.filter((p) => {
        if (prefix && !p.toLowerCase().startsWith(prefix.toLowerCase())) return false;
        return !(prefix ? p.slice(prefix.length) : p).includes('.');
      });
    };

    if (propKey && isCollectionNameKey(propKey, ctx.currentStageType)) {
      stageAwareSuggestions = true;
      for (const name of allCollectionNames) {
        if (typed !== '' && !name.toLowerCase().includes(typed.toLowerCase())) continue;
        const schema = dbSchemas.find((s) => s.collectionName === name)?.schema;
        const fc = schema?.fields?.length ?? 0;
        suggestions.push({
          label: name,
          kind: monaco.languages.CompletionItemKind.Module,
          insertText: nameInString(name),
          range: rRange,
          detail: 'Collection',
          documentation:
            fc > 0
              ? ({
                  value: `Target collection for \`${propKey}\`\n\n${fc} fields: ${schema!.fields
                    .slice(0, 8)
                    .map((f) => `\`${f.name}\``)
                    .join(', ')}${fc > 8 ? ', ...' : ''}`
                } as monaco.IMarkdownString)
              : ({
                  value: `Target collection for \`${propKey}\``
                } as monaco.IMarkdownString),
          sortText: `0_coll_${name}`,
          filterText: name
        });
      }
    }

    // $lookup / $graphLookup field suggestions
    const isLookupStage =
      ctx.currentStageType === '$lookup' || ctx.currentStageType === '$graphLookup';

    if (isLookupStage && propKey === 'localField') {
      stageAwareSuggestions = true;
      const fields = getTypedFieldPaths(ctx.collectionName);
      const atLevel = new Set(atCursorLevel(fields.map((f) => f.path)));
      for (const { path, isObjectId, types } of fields) {
        if (!atLevel.has(path)) continue;
        if (typed !== '' && !path.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: path,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(path),
          range: rRange,
          detail: isObjectId ? 'ObjectId' : 'Field',
          documentation: {
            value: `Local field to match against \`foreignField\`\n\nType: \`${types.join(' | ')}\``
          } as monaco.IMarkdownString,
          sortText: isObjectId ? `0_${path}` : `2_${path}`,
          filterText: path
        });
      }
    }

    if (
      isLookupStage &&
      (propKey === 'foreignField' || propKey === 'connectToField' || propKey === 'connectFromField')
    ) {
      stageAwareSuggestions = true;
      const fromColl = detectLookupFromCollection(fullText);
      const fields = getTypedFieldPaths(fromColl);
      const atLevel = new Set(atCursorLevel(fields.map((f) => f.path)));
      for (const { path, isObjectId, types } of fields) {
        if (!atLevel.has(path)) continue;
        if (typed !== '' && !path.toLowerCase().includes(typed.toLowerCase())) continue;
        const isId = path === '_id';
        const fromLabel = fromColl ? ` in \`${fromColl}\`` : '';
        suggestions.push({
          label: path,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(path),
          range: rRange,
          detail: isId ? 'Primary key' : isObjectId ? 'ObjectId' : 'Field',
          documentation: {
            value: `Foreign field${fromLabel} to match against \`localField\`\n\nType: \`${types.join(' | ')}\``
          } as monaco.IMarkdownString,
          sortText: isId ? `0_${path}` : isObjectId ? `1_${path}` : `2_${path}`,
          filterText: path
        });
      }
    }

    // The map's order, over the lists the three branches above built.
    if (
      relationshipHints.length > 0 &&
      ctx.currentStageType === '$lookup' &&
      (propKey === 'from' || propKey === 'localField' || propKey === 'foreignField')
    ) {
      rankLookupSuggestions(suggestions, {
        slot: propKey,
        source: ctx.collectionName,
        from: propKey === 'from' ? null : detectLookupFromCollection(fullText),
        hints: relationshipHints
      });
    }

    if (isLookupStage && propKey === 'as') {
      stageAwareSuggestions = true;
      const fromColl = detectLookupFromCollection(fullText);
      if (fromColl) {
        const camel = `matched${fromColl.charAt(0).toUpperCase() + fromColl.slice(1)}`;
        for (const name of [fromColl, camel]) {
          suggestions.push({
            label: name,
            kind: monaco.languages.CompletionItemKind.Variable,
            insertText: nameInString(name),
            range: rRange,
            detail: 'Join result name',
            documentation: {
              value: `Output array field name for joined documents from \`${fromColl}\``
            } as monaco.IMarkdownString,
            sortText: `0_${name}`,
            filterText: name
          });
        }
      }
    }

    if (isLookupStage && propKey === 'startWith') {
      stageAwareSuggestions = true;
      const fields = atCursorLevel(getFieldPaths(ctx.collectionName));
      for (const path of fields) {
        const ref = `$${path}`;
        if (typed !== '' && !ref.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: ref,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(ref),
          range: rRange,
          detail: 'Field reference',
          documentation: fieldTypeDoc(
            path,
            ctx.collectionName,
            'Starting value for `$graphLookup` recursive traversal'
          ),
          sortText: `0_${path}`,
          filterText: ref
        });
      }
    }

    // $unwind — suggest field references, prioritize array fields
    if (ctx.currentStageType === '$unwind' && (propKey === 'path' || propKey === '$unwind')) {
      stageAwareSuggestions = true;
      const typedFields = getTypedFieldPaths(ctx.collectionName);
      const atLevel = new Set(atCursorLevel(typedFields.map((f) => f.path)));
      const seenPaths = new Set<string>();
      for (const { path, isArray, types } of typedFields) {
        seenPaths.add(path);
        if (!atLevel.has(path)) continue;
        const ref = `$${path}`;
        if (typed !== '' && !ref.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: ref,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(ref),
          range: rRange,
          detail: isArray ? 'Array field' : 'Field',
          documentation: {
            value: `${isArray ? 'Deconstructs this array into individual documents' : 'Non-array field — $unwind will output the value as-is'}\n\nType: \`${types.join(' | ')}\``
          } as monaco.IMarkdownString,
          sortText: isArray ? `0_${path}` : `2_${path}`,
          filterText: ref
        });
      }
      // Add fields from prior stages that aren't in the schema
      for (const path of atCursorLevel(priorStageExtraFields)) {
        if (seenPaths.has(path)) continue;
        const ref = `$${path}`;
        if (typed !== '' && !ref.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: ref,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(ref),
          range: rRange,
          detail: 'Pipeline field',
          sortText: `1_${path}`,
          filterText: ref
        });
      }
    }

    // $group._id — suggest field references
    if (ctx.currentStageType === '$group' && propKey === '_id') {
      stageAwareSuggestions = true;
      const schemaFields = getFieldPaths(ctx.collectionName);
      const enrichedFields = atCursorLevel(
        priorStageExtraFields.length > 0 ? priorStageExtraFields : schemaFields
      );
      for (const path of enrichedFields) {
        const ref = `$${path}`;
        if (typed !== '' && !ref.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: ref,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: nameInString(ref),
          range: rRange,
          detail: 'Group by field',
          documentation: fieldTypeDoc(path, ctx.collectionName, 'Group documents by this field'),
          sortText: `0_${path}`,
          filterText: ref
        });
      }
    }
  }

  return stageAwareSuggestions;
}
