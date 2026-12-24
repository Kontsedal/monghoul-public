/**
 * What the Database Map adds to `$lookup` autocomplete: an order, and snippets. It builds no list
 * of its own for a slot the editors already answer.
 *
 * - **`from`** lists the collections related to the one the query runs on first, both ways.
 * - **`localField`** and **`foreignField`** put the two fields of that relationship first, once
 *   `from` names the other collection.
 * - At a **stage position**, one snippet per relationship writes the whole `$lookup`, with a
 *   one-document variant that adds an `$unwind` which keeps the unmatched documents
 *   (`preserveNullAndEmptyArrays: true`), and a reverse join for a relationship that points here.
 *
 * **No hints, no change.** Every function returns at once on an empty list, so an editor with no
 * map produces exactly the list it produced before the map existed. The hints are fetched when the
 * tab has its database (`databaseMapHintsQuery`), never on a keystroke.
 *
 * **A hint holds only where the field still means what the scan saw.** After a `$group` or a
 * `$project` the documents have a new shape, and inside a sub-pipeline the documents are another
 * collection's, so `hintsHold` turns the hints off there.
 */
import type { monaco } from '@renderer/editor/monacoSetup';
import { stringLiteral } from '@shared/codeLiterals';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { MongoSnippet } from '../mongoSnippets/types';

export const NO_HINTS: readonly RelationshipHint[] = [];

/** Stages that leave every field of the documents they pass at its path. */
const FIELD_PRESERVING = new Set([
  '$match',
  '$sort',
  '$limit',
  '$skip',
  '$sample',
  '$lookup',
  '$unwind',
  '$addFields',
  '$set'
]);

/**
 * Whether a hint still describes the documents at the cursor: every stage before it keeps the
 * fields where they were, and the cursor is not inside another stage's sub-pipeline.
 */
export function hintsHold(
  precedingStages: readonly string[],
  enclosingOperators: readonly string[]
): boolean {
  return (
    enclosingOperators.length === 0 && precedingStages.every((stage) => FIELD_PRESERVING.has(stage))
  );
}

const RANK: Record<RelationshipHint['shown'], number> = { confirmed: 0, verified: 0, likely: 1 };

type Slot = 'from' | 'localField' | 'foreignField';

/**
 * The field of each side a relationship joins on, seen from the collection the query runs on:
 * `local` is the field in `source`, `foreign` the field in `other`.
 */
function sides(
  hint: RelationshipHint,
  source: string
): { other: string; local: string; foreign: string; reverse: boolean } | null {
  if (hint.source.collection === source) {
    return {
      other: hint.target.collection,
      local: hint.source.path,
      foreign: hint.target.path,
      reverse: false
    };
  }
  if (hint.target.collection === source) {
    return {
      other: hint.source.collection,
      local: hint.target.path,
      foreign: hint.source.path,
      reverse: true
    };
  }
  return null;
}

function annotate(item: monaco.languages.CompletionItem, hint: RelationshipHint, rank: number) {
  const label = typeof item.label === 'string' ? item.label : item.label.label;
  item.sortText = `0_0map_${rank}_${label}`;
  item.detail = `${item.detail ?? ''} · ${hint.shown} reference`.replace(/^ · /, '');
  const previous =
    typeof item.documentation === 'string' ? item.documentation : item.documentation?.value;
  item.documentation = {
    value: `${previous ? `${previous}\n\n` : ''}\`${hint.source.collection}.${hint.source.path}\` → \`${hint.target.collection}.${hint.target.path}\`\n\n${hint.summary} From the Database Map.`
  };
}

/**
 * Re-rank the suggestions a `$lookup` slot already has. `source` is the collection the query
 * runs on; `from` the collection the stage names, for the two field slots.
 */
export function rankLookupSuggestions(
  items: monaco.languages.CompletionItem[],
  args: {
    slot: Slot;
    source: string | null;
    from: string | null;
    hints: readonly RelationshipHint[];
  }
): void {
  const { slot, source, from, hints } = args;
  if (hints.length === 0 || !source) return;
  const labelOf = (item: monaco.languages.CompletionItem) =>
    typeof item.label === 'string' ? item.label : item.label.label;
  const ordered = [...hints].sort((a, b) => RANK[a.shown] - RANK[b.shown]);
  ordered.forEach((hint, rank) => {
    const side = sides(hint, source);
    if (!side) return;
    if (slot !== 'from' && side.other !== from) return;
    const wanted = slot === 'from' ? side.other : slot === 'localField' ? side.local : side.foreign;
    const item = items.find(
      (candidate) => labelOf(candidate) === wanted && !candidate.sortText?.startsWith('0_0map_')
    );
    if (item) annotate(item, hint, rank);
  });
}

/** The collections `source` joins to, either way, strongest first, one entry each. */
export function relatedCollections(
  source: string | null,
  hints: readonly RelationshipHint[]
): { collection: string; hint: RelationshipHint }[] {
  if (hints.length === 0 || !source) return [];
  const out: { collection: string; hint: RelationshipHint }[] = [];
  for (const hint of [...hints].sort((a, b) => RANK[a.shown] - RANK[b.shown])) {
    const side = sides(hint, source);
    if (side && !out.some((e) => e.collection === side.other)) {
      out.push({ collection: side.other, hint });
    }
  }
  return out;
}

/** The two fields a `$lookup` from `source` into `from` joins on, when the map knows them. */
export function joinFields(
  source: string | null,
  from: string | null,
  hints: readonly RelationshipHint[]
): { local: string; foreign: string; hint: RelationshipHint } | null {
  if (hints.length === 0 || !source || !from) return null;
  for (const hint of [...hints].sort((a, b) => RANK[a.shown] - RANK[b.shown])) {
    const side = sides(hint, source);
    if (side && side.other === from) return { local: side.local, foreign: side.foreign, hint };
  }
  return null;
}

/** A name as a string literal in a snippet body, where `$`, `}` and `\` are snippet syntax. */
function literal(text: string): string {
  return stringLiteral(text).replace(/[\\$}]/g, (c) => `\\${c}`);
}

function lookupBody(from: string, local: string, foreign: string, as: string): string {
  return [
    '{"\\$lookup": {',
    `    from: ${literal(from)},`,
    `    localField: ${literal(local)},`,
    `    foreignField: ${literal(foreign)},`,
    `    as: ${literal(as)}`,
    '  }',
    '}'
  ].join('\n');
}

/** `orders` → `order`, for "payments of each order". */
function singular(name: string): string {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`;
  if (name.endsWith('ses')) return name.slice(0, -2);
  if (name.endsWith('s') && !name.endsWith('ss')) return name.slice(0, -1);
  return name;
}

/**
 * The `$lookup` snippets for the relationships of `source`, strongest first. Each sorts just ahead
 * of the plain `$lookup` snippet (`a04_lookup`), so typing `$look` shows them together.
 */
export function lookupSnippets(
  source: string | null,
  hints: readonly RelationshipHint[]
): MongoSnippet[] {
  if (hints.length === 0 || !source) return [];
  const out: MongoSnippet[] = [];
  const ordered = [...hints].sort((a, b) => RANK[a.shown] - RANK[b.shown]);
  for (const hint of ordered) {
    const side = sides(hint, source);
    if (!side) continue;
    const doc = `\`${hint.source.collection}.${hint.source.path}\` → \`${hint.target.collection}.${hint.target.path}\`\n\n${hint.summary} From the Database Map.`;
    if (!side.reverse) {
      out.push({
        label: `$lookup ${side.other} via ${side.local}`,
        operator: '$lookup',
        kind: 'stage',
        detail: hint.shown,
        documentation: doc,
        sortText: '',
        insertText: lookupBody(side.other, side.local, side.foreign, hint.as)
      });
      if (!hint.many && hint.source.collection !== hint.target.collection) {
        out.push({
          label: `$lookup ${side.other} via ${side.local}, one document`,
          operator: '$lookup',
          kind: 'stage',
          detail: 'adds $unwind, keeps unmatched',
          documentation: doc,
          sortText: '',
          insertText: `${lookupBody(side.other, side.local, side.foreign, hint.as)},\n{"\\$unwind": { path: ${literal(`$${hint.as}`)}, preserveNullAndEmptyArrays: true }}`
        });
      }
    } else if (hint.source.collection !== hint.target.collection) {
      out.push({
        label: `$lookup ${side.other} of each ${singular(source)}`,
        operator: '$lookup',
        kind: 'stage',
        detail: `${hint.shown} · points here`,
        documentation: doc,
        sortText: '',
        insertText: lookupBody(side.other, side.local, side.foreign, side.other)
      });
    }
  }
  return out.map((snippet, i) => ({
    ...snippet,
    sortText: `a04_0map_${String(i).padStart(3, '0')}`
  }));
}
