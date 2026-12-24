/**
 * What the palette's read of a SQL engine's catalog cache answers:
 * a page of cached rows, an opaque cursor, the snapshot the page was read at, and on the first
 * page the coverage of each known parent. `providerCatalog.listCachedResources` answers it; the
 * sidecar builds it in `sidecar/providers/catalog/providerCatalogCached.ts`.
 */

/**
 * How much the cache knows of one parent's children at the profile's current revision: `never` (no
 * listing wrote it), `partial` (a listing is running), `stale` (a listing failed or was cancelled,
 * or a later write changed the parent), `empty` (every listing ended with no child) or `complete`.
 * Judged per kind the profile's tree options list there: a schema with tables listed but functions
 * never is `never` while all object types show, and `complete` while only tables and views do.
 */
export type CachedCoverageState = 'never' | 'partial' | 'stale' | 'empty' | 'complete';

export interface CachedCoverage {
  connectionId: string;
  /** The parent's locator key, as each item's `parentKey` has it; `root` for the profile. */
  parentKey: string;
  state: CachedCoverageState;
  /** When the parent's newest listing started; null for `never`. */
  listedAt: number | null;
  /**
   * The kinds the profile's tree lists here that no listing covered, when another kind of the
   * parent was listed. The palette's note names them.
   */
  missing?: string[];
}

/** The most coverage entries the first page carries; then `coverageTruncated` is true. */
export const COVERAGE_LIMIT = 2000;

/** One page of a SQL engine's cached rows. */
export interface CachedResourcesPage<ProviderId extends string, Resource> {
  providerId: ProviderId;
  items: Resource[];
  /** Opaque. A cursor of an older snapshot is refused with `CATALOG_TOKEN_INVALID`. */
  nextCursor: string | null;
  /** The cache's state the page was read at; it changes when a listing writes. */
  snapshot: string;
  /** The first page only: every known parent of the profiles read. */
  coverage?: CachedCoverage[];
  coverageTruncated?: boolean;
}
