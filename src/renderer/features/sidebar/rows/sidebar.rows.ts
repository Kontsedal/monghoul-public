/**
 * The connection tree's rows as plain data, decided by `buildTreeNodes` and drawn by
 * `features/sidebar/rows/sidebarTreeNodes.tsx`, so tests read a row without a render.
 */
import { statusRowId } from '../utils/statusRowIds';

/** The folder row's callbacks: its rename field and its three hover buttons. */
export interface FolderActions {
  onRenameFolder?: (id: string) => void;
  onCommitRenameFolder?: (id: string, name: string) => void;
  onCancelRenameFolder?: () => void;
  onRemoveFolder?: (id: string) => void;
  onCreateSubfolder?: (parentId: string) => void;
}

/** A link on a status line; the first is Enter's. A one-word `label` keeps narrow rows inside. */
export interface StatusLineAction {
  label: string;
  title: string;
  run: () => void;
}

/** `error`: nothing loaded or saved. `note`: empty, filtered, or a failed check over saved rows. */
export interface StatusLine {
  kind: 'error' | 'note';
  text: string;
  /** The reason, after the text. The whole line is also the row's tooltip. */
  detail?: string;
  actions: StatusLineAction[];
}

/** What a row's label shows. */
export type SidebarRowLabel =
  /**
   * A name with the filter match marked; a connection also states its status for screen readers.
   */
  | {
      kind: 'name';
      text: string;
      term: string;
      connected?: boolean;
      /** A dim word after the name: a PostgreSQL root's type label. */
      quiet?: string;
      /** The row's kind for a screen reader only: `orders, table`. */
      spoken?: string;
      /** A Redis key with a byte that is not text: drawn in the binary colour. */
      binary?: boolean;
      /** Leading characters drawn dim, a key's prefix. */
      dim?: number;
    }
  /** A fixed word (`indexes`, `schema`, `validation`) or a folder's name. */
  | { kind: 'text'; text: string }
  /** An index's name, smaller and dimmer than a collection's. */
  | { kind: 'index'; text: string }
  /** Name, a dim type word, and the spoken whole. */
  | { kind: 'column'; text: string; detail: string; spoken: string }
  /** The folder's rename field, in place of its name. */
  | {
      kind: 'folderEditor';
      initialName: string;
      onCommit: (name: string) => void;
      onCancel: () => void;
    }
  /** A status line under `parentId`'s list. */
  | { kind: 'status'; parentId: string; line: StatusLine }
  /** A container's hidden row: "3 hidden", and the noun for a screen reader. */
  | { kind: 'hidden'; count: number; noun: string };

/** What a row's icon shows. */
export type SidebarRowIcon =
  /** A spinner, broken link, protection shield, or an engine logo. */
  | {
      kind: 'item';
      itemId: string;
      loading: boolean;
      color?: string;
      connected?: boolean;
      shield?: boolean;
      engine?: string;
    }
  | { kind: 'folder'; open: boolean }
  /** A SQL catalog row's icon by its kind, in its connection's colour. */
  | { kind: 'catalog'; catalog: CatalogRowKind; color?: string }
  /** A fixed-width badge, empty with no type read. */
  | { kind: 'keyType'; type?: string; token?: string }
  /** A failed list's status line. */
  | { kind: 'error' }
  /** A container's hidden row. */
  | { kind: 'hidden' };

/** What a PostgreSQL catalog row is, for its icon and its spoken kind. */
export type PostgresqlRowKind =
  | 'database'
  | 'schema'
  | 'group'
  | 'table'
  | 'partitioned-table'
  | 'view'
  | 'materialized-view'
  | 'foreign-table'
  | 'sequence'
  | 'function'
  | 'procedure'
  | 'type';

export type CatalogRowKind =
  | PostgresqlRowKind
  | 'dictionary'
  | 'index'
  | 'trigger'
  /** A Redis database's entry rows: the key browser and the command console. */
  | 'browse'
  | 'console'
  /** A pinned Redis key. */
  | 'key';

/** What sits at a row's end, drawn in this order. */
export interface SidebarRowSuffix {
  /** Present on every `indexes` row, so the shape holds while the count arrives. */
  count?: number | undefined;
  validation?: { level: string; action: string };
  /** The refresh button; it spins while the row is `busy`. */
  refresh?: { rowId: string; label: string; busy: boolean; onRefresh: () => void };
  /** A folder's three hover buttons. */
  folder?: { folderId: string; actions: FolderActions };
  statusActions?: StatusLineAction[];
  /** A Redis key's facts: a type badge and a TTL, or a note in words. */
  keyFacts?: RowFacts;
  /** A hidden child's Show Again button, before the refresh button. */
  show?: { rowId: string; title: string; run: () => void };
}

/** A Redis key row's facts, as `redisKeyLook.ts` words them. */
export interface RowFacts {
  /** The server's type word, and the type token whose colour its badge takes. */
  type?: string;
  token?: string;
  ttl?: string;
  /** `Expired or deleted`, `No permission to read this key`, `Facts not read`. */
  note?: string;
  title: string;
}

/** One connection-tree row, as `buildTreeNodes` builds it. */
export interface SidebarRow {
  id: string;
  label: SidebarRowLabel;
  title?: string;
  icon?: SidebarRowIcon;
  expandable?: boolean;
  /** Only the chevron and arrows open it, so a double-click can browse it. */
  opensFromChevron?: boolean;
  /** The row's place in the sticky stack, as `TreeNode.stickyLevel`. */
  stickyLevel?: 0 | 1 | null;
  /** A hidden child under its container's hidden row: its label draws dim. */
  dimmed?: boolean;
  suffix?: SidebarRowSuffix;
  children?: SidebarRow[];
}

/** One wording for MongoDB and SQL trees. */
export function hiddenByFilter(count: number, noun: 'database' | 'collection'): string {
  return count === 1
    ? `The only ${noun} is hidden by the filter`
    : `All ${count} ${noun}s are hidden by the filter`;
}

/** A real row, so arrows reach it and Enter runs its first action. */
export function statusRow(parentId: string, line: StatusLine): SidebarRow {
  return {
    id: statusRowId(parentId),
    label: { kind: 'status', parentId, line },
    icon: line.kind === 'error' ? { kind: 'error' } : undefined,
    suffix: line.actions.length > 0 ? { statusActions: line.actions } : undefined
  };
}
