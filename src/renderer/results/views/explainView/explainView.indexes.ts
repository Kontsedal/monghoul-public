/**
 * The indexes a MongoDB plan's findings offer, less the ones the collection has. Pure.
 * The plan model's rules offer an index from the plan alone; the window knows the collection's
 * indexes (`connectionTree.getIndexes`) and drops an offer an index already covers. A finding
 * keeps its words and loses only the action.
 */
import { stringLiteral } from '@shared/codeLiterals';
import {
  collatedIndexName,
  freeIndexName,
  indexCommand
} from '@shared/providers/mongodb/collatedIndexName';
import type {
  PlanFinding,
  PlanFindingAction,
  PlanIndexProposal
} from '@shared/providers/plan/planFindings';

/**
 * An index as `connectionTree.getIndexes` gives it. A key's value is a number for an ordinary
 * index and a string for a special one (`'text'`, `'2dsphere'`, `'hashed'`).
 */
export type ExistingIndex = {
  key?: Record<string, number | string>;
  name?: string;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  /** A hidden index is not used by the planner. */
  hidden?: boolean;
  /** The index's collation, as the server fills it in: every field. */
  collation?: Record<string, unknown>;
};

/** The `_id_` index every collection has, while its index list loads. */
const ID_INDEX: ExistingIndex[] = [{ key: { _id: 1 }, name: '_id_' }];

/**
 * Whether the planner can use the index for every document a query considers: a partial index
 * holds the documents of its filter only and a sparse one the documents with the field. A hidden
 * index is checked apart (`hiddenServing`).
 */
const servesEveryDocument = (index: ExistingIndex): boolean =>
  !index.partialFilterExpression && !index.sparse;

/** A collation as it decides string order: none, and the `simple` locale, are the binary one. */
const collationOf = (collation: Record<string, unknown> | undefined) =>
  collation === undefined || collation['locale'] === 'simple' ? undefined : collation;

/**
 * Whether two collations order strings alike: both simple, or every field the same
 * but `version`, `maxVariable` and `normalization` too. The index's comes from `listIndexes` and
 * the query's from the explain's `queryPlanner.collation`, both expanded by the server.
 */
function sameCollation(
  index: Record<string, unknown> | undefined,
  query: Record<string, unknown> | undefined
): boolean {
  const own = collationOf(index);
  const wanted = collationOf(query);
  if (own === undefined || wanted === undefined) return own === wanted;
  const fields = new Set([...Object.keys(own), ...Object.keys(wanted)]);
  fields.delete('version');
  return [...fields].every((field) => own[field] === wanted[field]);
}

/**
 * The offer's effective collation, or `null` when the app cannot know every field of it (the
 * server did not expand it): then no index hides the offer.
 */
function queryCollation(proposal: PlanIndexProposal): Record<string, unknown> | undefined | null {
  const effective = proposal.effectiveCollation;
  if (!effective) return proposal.collation;
  return effective.known ? effective.value : null;
}

/** Whether an index's keys serve the offer's keys: a prefix, ordinary keys, the same directions. */
function servesKeys(index: ExistingIndex, keys: Record<string, number>): boolean {
  const wanted = Object.entries(keys);
  const fields = Object.entries(index.key ?? {});
  const same = wanted.every(([field, dir], i) => {
    const [name, value] = fields[i] ?? [];
    return name === field && typeof value === 'number' && Math.sign(value) === Math.sign(dir);
  });
  const reverse = wanted.every(([field, dir], i) => {
    const [name, value] = fields[i] ?? [];
    return name === field && typeof value === 'number' && Math.sign(value) === -Math.sign(dir);
  });
  return same || reverse;
}

/** Whether an index serves the offer apart from being hidden. */
function servesOffer(
  index: ExistingIndex,
  proposal: PlanIndexProposal,
  collation: Record<string, unknown> | undefined | null
): boolean {
  if (!servesEveryDocument(index) || collation === null) return false;
  return sameCollation(index.collation, collation) && servesKeys(index, proposal.keys);
}

/**
 * Whether an index serves the offer's purpose: the offer's keys are a prefix of
 * its fields in their order; each of those keys is an ordinary key, as a hashed, text or geo key
 * serves no range and no sort; the directions are the offer's or their exact reverse; it has the
 * query's collation; and it serves every document. A partial index on `{region: 1}` does not hide
 * the offer for a `region` filter outside its own filter.
 */
export function isCoveredByAnyIndex(
  indexes: readonly ExistingIndex[],
  proposal: PlanIndexProposal
): boolean {
  const collation = queryCollation(proposal);
  return indexes.some((index) => !index.hidden && servesOffer(index, proposal, collation));
}

/** The hidden index that would serve the offer, when no visible one does. */
function hiddenServing(
  indexes: readonly ExistingIndex[],
  proposal: PlanIndexProposal
): ExistingIndex | undefined {
  const collation = queryCollation(proposal);
  return indexes.find((index) => index.hidden && servesOffer(index, proposal, collation));
}

/** The cause sentence of a scan that no index serves (`planFindings.mongodb.ts`). */
const NO_INDEX_CAUSE = 'No index of the collection serves the filter.';

/**
 * The action that unhides an index, in place of an offer to create one. No Create index. The
 * driver's collection has no `unhideIndex`, so the command is `collMod`, which runs in a query
 * tab as copied.
 */
const unhideAction = (collection: string, name: string): PlanFindingAction => ({
  // Maintenance, not an index the app built: no candidate note and no Create index.
  kind: 'maintenance',
  label: 'Copy unhide command',
  // The finding's text says the index is hidden, so the action has no note of its own.
  sql: `db.runCommand({ collMod: ${stringLiteral(collection)}, index: { name: ${stringLiteral(name)}, hidden: false } })`
});

/**
 * The offer as the target collection needs it: a name the index list already holds
 * gets a number after it, and the command follows. The collation is the offer's own: an offer for
 * another collection carries the operation's, simple included, with no need of this list.
 */
function fitted(
  action: PlanFindingAction,
  proposal: PlanIndexProposal,
  indexes: readonly ExistingIndex[]
): PlanFindingAction {
  const collation = proposal.collation;
  if (!collation) return action;
  const taken = new Set(indexes.flatMap((index) => (index.name ? [index.name] : [])));
  const name = freeIndexName(proposal.name ?? collatedIndexName(proposal.keys, collation), taken);
  if (name === proposal.name) return action;
  return {
    ...action,
    sql: indexCommand(proposal.collection, proposal.keys, { name, collation }),
    createIndex: { ...proposal, collation, name }
  };
}

/**
 * The indexes of a collection the window knows: `undefined` while they load. The current
 * collection's list holds the `_id_` index while it loads; another collection's offer stays until
 * its list arrives.
 */
export type IndexesOf = (collection: string) => readonly ExistingIndex[] | undefined;

/** The findings with each offer of an index the collection already has taken out. */
export function withoutCoveredIndexes(
  findings: readonly PlanFinding[],
  indexesOf: IndexesOf
): PlanFinding[] {
  return findings.map((finding) => {
    let changed = false;
    let hiddenName: string | undefined;
    const actions = finding.actions.flatMap((action): PlanFindingAction[] => {
      const proposal = action.createIndex;
      if (proposal === undefined) return [action];
      const indexes = indexesOf(proposal.collection) ?? [];
      if (isCoveredByAnyIndex(indexes, proposal)) {
        changed = true;
        return [];
      }
      const hidden = hiddenServing(indexes, proposal);
      if (!hidden?.name) {
        const fit = fitted(action, proposal, indexes);
        if (fit !== action) changed = true;
        return [fit];
      }
      changed = true;
      hiddenName = hidden.name;
      return [unhideAction(proposal.collection, hidden.name)];
    });
    if (!changed) return finding;
    // The scan's cause names the index that exists.
    const text =
      hiddenName === undefined
        ? finding.text
        : finding.text.replace(
            NO_INDEX_CAUSE,
            `The index ${hiddenName} would serve the filter, but it is hidden.`
          );
    return { ...finding, text, actions };
  });
}

/**
 * The findings with each offer on the plan's own collection named for what it is when the query
 * reads a view: a view's explain reads the collection behind it, whose indexes
 * serve the view. Only the catalog's collection type says a collection is a view; any other
 * mismatch keeps its offer as it is, with its true target.
 */
export function labelViewOffers(
  findings: readonly PlanFinding[],
  planCollection: string | undefined,
  current: string | undefined,
  currentIsView: boolean
): PlanFinding[] {
  if (!currentIsView || !planCollection || !current || planCollection === current) {
    return [...findings];
  }
  const note = `Index on ${planCollection}, the collection behind the view ${current}.`;
  return findings.map((finding) => {
    if (!finding.actions.some((a) => a.createIndex?.collection === planCollection)) return finding;
    const actions = finding.actions.map((action) =>
      action.createIndex?.collection === planCollection ? { ...action, note } : action
    );
    return { ...finding, actions };
  });
}

/** The current collection's indexes, with the `_id_` index while the list loads. */
export const currentIndexes = (list: ExistingIndex[] | undefined): ExistingIndex[] =>
  list?.length ? list : ID_INDEX;

/** The collections other than the current one whose indexes decide an offer, in their order. */
export function otherCollectionsOf(
  findings: readonly PlanFinding[],
  current: string | undefined
): string[] {
  const out: string[] = [];
  for (const finding of findings) {
    for (const action of finding.actions) {
      const collection = action.createIndex?.collection;
      if (collection && collection !== current && !out.includes(collection)) out.push(collection);
    }
  }
  return out;
}
