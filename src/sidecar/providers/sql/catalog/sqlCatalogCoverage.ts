/**
 * The palette's coverage of one parent, from the scopes `SqlCatalogCache.cachedCoverage` read.
 * A sibling of the cache, because the rule is pure.
 *
 * - **Per kind.** With the profile's `ListedKinds`, a parent is complete when each kind
 *   its tree lists there has a complete scope. Each scope row records the kinds its listing
 *   covered, in its filter (`[1, kinds, showSystem]`). A kind with no scope is `never`, the
 *   parent's state is the worst of its kinds, and `missing` names the kinds no listing covered.
 *   A scope of a kind the tree does not list counts for nothing. Because the read takes the tree
 *   options, a change of them changes the coverage at the next read.
 * - **System places.** When the tree shows system schemas, a listing that left them out does not
 *   cover a `root` or a `database` parent, whose children are the system places. A schema's own
 *   listing holds no system row either way.
 * - **With no `ListedKinds`**, or for a parent of a kind they do not name, the state is the worst
 *   of the parent's scopes.
 */
import type { CachedCoverage, CachedCoverageState } from '@shared/providers/catalogCoverage';

/** One listed scope of a parent. */
interface ParentScope {
  coverage: 'partial' | 'complete' | 'stale';
  listedAt: number;
  /** The scope's kinds hold a live row. */
  hasRows: boolean;
  /** The kinds the listing covered, from the scope row's filter. */
  kinds: readonly string[];
  showSystem: boolean;
}

/** What a profile's tree lists: the kinds at each kind of parent, and its system choice. */
export interface ListedKinds {
  /** By the parent's kind: `root` for the profile, `database`, `schema`. */
  byParent: Readonly<Record<string, readonly string[]>>;
  /** The tree shows system places, so a listing without them does not cover the parent. */
  showSystem: boolean;
}

/** A known parent and its scopes. `parentKind` is `root`, the cached row's kind, or unknown. */
export interface CoverageParent {
  connectionId: string;
  parentKey: string;
  parentKind?: string;
  scopes: ParentScope[];
}

/** The worst state first: one partial scope makes its parent partial. */
const STATE_ORDER: readonly CachedCoverageState[] = ['partial', 'stale', 'never', 'complete'];

const worstOf = (states: readonly CachedCoverageState[]): CachedCoverageState =>
  STATE_ORDER.find((state) => states.includes(state)) ?? 'complete';

/** The state of these scopes: the worst one, `empty` when all are complete with no row. */
function stateOfScopes(scopes: readonly ParentScope[]): CachedCoverageState {
  const worst = worstOf(scopes.map((scope) => scope.coverage));
  return worst === 'complete' && scopes.every((scope) => !scope.hasRows) ? 'empty' : worst;
}

/** One parent's coverage entry. */
export function coverageOf(parent: CoverageParent, listed?: ListedKinds): CachedCoverage {
  const { connectionId, parentKey, scopes } = parent;
  const expected = listed && parent.parentKind ? listed.byParent[parent.parentKind] : undefined;
  const never: CachedCoverage = { connectionId, parentKey, state: 'never', listedAt: null };
  if (!listed || !expected) {
    if (scopes.length === 0) return never;
    const listedAt = Math.max(...scopes.map((scope) => scope.listedAt));
    return { connectionId, parentKey, state: stateOfScopes(scopes), listedAt };
  }
  const systemPlaces = parent.parentKind === 'root' || parent.parentKind === 'database';
  const counted = scopes.filter(
    (scope) =>
      (scope.showSystem || !listed.showSystem || !systemPlaces) &&
      scope.kinds.some((k) => expected.includes(k))
  );
  if (counted.length === 0) return never;
  const missing = expected.filter((kind) => !counted.some((scope) => scope.kinds.includes(kind)));
  const states = expected.map((kind) => {
    const own = counted.filter((scope) => scope.kinds.includes(kind));
    return own.length === 0 ? 'never' : stateOfScopes(own);
  });
  // `empty` per kind becomes the parent's `empty` only when every kind is empty.
  const state = states.every((s) => s === 'empty')
    ? 'empty'
    : worstOf(states.map((s) => (s === 'empty' ? 'complete' : s)));
  const listedAt = Math.max(...counted.map((scope) => scope.listedAt));
  return { connectionId, parentKey, state, listedAt, ...(missing.length > 0 ? { missing } : {}) };
}
