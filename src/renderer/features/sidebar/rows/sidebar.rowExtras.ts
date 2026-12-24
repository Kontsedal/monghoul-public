/** What a tree row draws beyond its data: the refresh buttons, the status lines and their actions. */
import type { ListProblem } from '../sidebar.freshness';
import type { SidebarRow } from './sidebar.rows';

/** What the refresh buttons and the status lines call. Tree ids, as `encodeTreeId` makes them. */
export interface TreeRowActions {
  refresh: (treeId: string) => void;
  /** The menu's Connect: the "Sign in" of a list that needs a MONGODB-OIDC sign-in. */
  connect: (connectionId: string) => void;
  /** `section: 'filter'` opens the form at what the tree shows. */
  editConnection: (connectionId: string, section?: 'filter') => void;
  createDatabase: (connectionId: string) => void;
  createCollection: (connectionId: string, dbName: string) => void;
  /** A hidden child's Show Again (`sidebar.visibility.ts`); `path` is `[]` for a database. */
  showAgain?: (connectionId: string, path: string[], name: string) => void;
}

/**
 * What the tree knows about each list beyond its rows, keyed by the tree id of the row that owns
 * the list (`sidebar.freshness.ts`). With `rowActions` it turns on the refresh buttons and the
 * status lines. A caller that passes none gets neither.
 */
export interface TreeRowExtras {
  checkedAt: Record<string, number>;
  problems: Record<string, ListProblem>;
  rowActions: TreeRowActions;
  /**
   * The roots of the profiles that are not MongoDB's, by profile ID, built by their provider's
   * tree (`sidebar.postgresqlTree.ts`). A root the filter hides is absent.
   */
  providerRoots?: ReadonlyMap<string, { row: SidebarRow; statusActions: Map<string, () => void> }>;
}
