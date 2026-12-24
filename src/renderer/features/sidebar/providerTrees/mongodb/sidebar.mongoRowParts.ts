/**
 * What the rows of one MongoDB connection share: the write protection's shields, the refresh
 * buttons, the icons in the connection's colour and the status line of a list.
 */

import type { TreeChildFilter } from '@shared/connectionTypes';
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';
import type { MongoCatalogIndex } from '@shared/providers/mongodb/mongoCatalog';
import type { TreeRowExtras } from '../../rows/sidebar.rowExtras';
import {
  hiddenByFilter,
  type SidebarRowIcon,
  type SidebarRowSuffix,
  type StatusLine
} from '../../rows/sidebar.rows';

export interface Database {
  name: string;
  collections?: Collection[];
  tables?: Collection[];
  sizeStats?: {
    dataSize?: number;
    storageSize?: number;
    indexSize?: number;
    calculatedAt?: string;
  };
}

export interface Collection {
  name: string;
  schema?: {
    sampleSize: number;
    analyzedAt: string;
  };
  sizeStats?: {
    dataSize: number;
    storageSize: number;
    documentCount: number;
    avgDocumentSize: number;
    totalIndexSize: number;
    calculatedAt: string;
  };
  validation?: {
    level: string;
    action: string;
  };
  indexes?: MongoCatalogIndex[];
}

export interface Connection {
  id: string;
  name: string;
  uri: string;
  color?: string;
  folderId?: string;
  databases: Database[];
  dbFilterMode?: 'ignore' | 'allow';
  filteredDatabases?: string[];
  collectionFilterMode?: 'ignore' | 'allow';
  filteredCollections?: string[];
  childFilters?: TreeChildFilter[];
  writeProtection?: {
    enabled: boolean;
    protectedDatabases?: string[];
    protectedCollections?: string[];
  };
}

/** "last checked 14:05", in the user's own clock format. */
function checkedLabel(checkedAt: number | undefined): string {
  if (checkedAt === undefined) return '';
  const time = new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return ` · last checked ${time}`;
}

export type MongoRowParts = ReturnType<typeof createMongoRowParts>;

export function createMongoRowParts(
  connection: Connection,
  { loadingKeys, extras }: { loadingKeys: Set<string>; extras: TreeRowExtras | undefined }
) {
  const connectionColor = connection.color;

  // Write protection helpers
  const wp = connection.writeProtection;
  const wpEnabled = wp?.enabled === true;
  const wpDbs = wp?.protectedDatabases;
  const wpColls = wp?.protectedCollections;
  const hasSpecificDbs = wpDbs && wpDbs.length > 0;
  const hasSpecificColls = wpColls && wpColls.length > 0;
  // No scope at all → everything is protected
  const wpAll = wpEnabled && !hasSpecificDbs && !hasSpecificColls;

  const isDbProtected = (dbName: string) =>
    wpEnabled && (wpAll || (hasSpecificDbs && wpDbs!.includes(dbName)));
  const isCollProtected = (collName: string, dbName: string) =>
    wpEnabled &&
    (wpAll ||
      (hasSpecificDbs && wpDbs!.includes(dbName)) ||
      (hasSpecificColls && wpColls!.includes(collName)));

  const rowActions = extras?.rowActions;
  const editConnection = rowActions && {
    label: 'Edit',
    title: 'Edit connection',
    run: () => rowActions.editConnection(connection.id)
  };

  /**
   * The refresh button for a row, and whether the row's icon should spin instead. With the
   * button, the button spins and the icon stays. Without it (no `extras`), the icon spins.
   */
  const refreshSuffix = (rowId: string, label: string): SidebarRowSuffix['refresh'] =>
    rowActions
      ? {
          rowId,
          label: `${label}${checkedLabel(extras?.checkedAt[rowId])}`,
          busy: loadingKeys.has(rowId),
          onRefresh: () => rowActions.refresh(rowId)
        }
      : undefined;
  const iconSpins = (rowId: string) => !rowActions && loadingKeys.has(rowId);
  /** The icon of a tree id, in the connection's colour. */
  const itemIcon = (
    itemId: string,
    loading: boolean,
    shield = false,
    connected?: boolean,
    /** A connection row's engine: its icon is the engine's logo. */
    engine?: string
  ): SidebarRowIcon => ({
    kind: 'item',
    itemId,
    loading,
    color: connectionColor,
    ...(shield ? { shield } : {}),
    ...(connected === undefined ? {} : { connected }),
    ...(engine ? { engine } : {})
  });

  /**
   * An open list's status line. A failed check comes first, then a list the filter hides
   * completely, then a list that was checked and is empty. A list that was never checked and
   * is empty says nothing: its first check is what the spinner is for.
   */
  const listStatus = (
    listId: string,
    rowCount: number,
    visibleCount: number,
    noun: 'database' | 'collection',
    create: StatusLine['actions'][number] | undefined
  ): StatusLine | null => {
    if (!extras || !rowActions) return null;
    const retry = { label: 'Retry', title: 'Retry', run: () => rowActions.refresh(listId) };
    const problem = extras.problems[listId];
    // A background read found no OIDC sign-in: the sentence once, and Connect, which signs in.
    if (problem?.message === OIDC_SIGN_IN_REQUIRED_TEXT) {
      const signIn = {
        label: 'Sign in',
        title: 'Sign in in your browser',
        run: () => rowActions.connect(connection.id)
      };
      const kind = rowCount > 0 ? 'note' : 'error';
      return { kind, text: 'Not signed in', detail: problem.message, actions: [signIn] };
    }
    if (problem) {
      if (rowCount > 0) {
        return {
          kind: 'note',
          text: 'Couldn’t update. Showing the saved list.',
          detail: problem.message,
          actions: [retry]
        };
      }
      return {
        kind: 'error',
        text: `Couldn’t load ${noun}s`,
        detail: problem.message,
        actions: noun === 'database' && editConnection ? [retry, editConnection] : [retry]
      };
    }
    if (rowCount > 0 && visibleCount === 0) {
      // Edit opens the form at what the tree shows, where the filter is.
      const editFilter = rowActions && {
        label: 'Edit',
        title: 'Edit what the tree shows',
        run: () => rowActions.editConnection(connection.id, 'filter')
      };
      return {
        kind: 'note',
        text: hiddenByFilter(rowCount, noun),
        actions: editFilter ? [editFilter] : []
      };
    }
    if (rowCount === 0 && extras.checkedAt[listId] !== undefined && !loadingKeys.has(listId)) {
      return { kind: 'note', text: `No ${noun}s`, actions: create ? [create] : [] };
    }
    return null;
  };

  return {
    isWholeConnectionProtected: wpAll,
    isDbProtected,
    isCollProtected,
    refreshSuffix,
    iconSpins,
    itemIcon,
    listStatus
  };
}
