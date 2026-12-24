/**
 * What the preview pane draws, per result type. Nothing here may fetch: the pane re-renders on
 * every arrow key, so a request per selection would mean round trips and flicker. Every builder
 * reads what the controller already holds: profiles and the catalog's cached rows (`sizeStats`,
 * `indexes`, `schema`), `tab.search` and `tab.listClosedTabs` for a tab's code,
 * `favoriteQueries.getAll` for a favourite's code and `lastUsedAt`. So the pane can be always on.
 *
 * `PalettePreview` is one record with optional parts rather than a union: every kind names the
 * thing and then shows what distinguishes it, the same four blocks.
 */

import type { SqlCachedDatabase } from '@renderer/data/queries/catalog/sqlCachedObjects';
import {
  formatBytes,
  formatCount,
  formatDateTime,
  formatRelativeTime
} from '@renderer/utils/formatters';
import type {
  MongoCachedResource,
  MongoCatalogIndex,
  MongoDescriptionsPage,
  MongoResourceDescription
} from '@shared/providers/mongodb/mongoCatalog';
import type { TabType } from '@shared/types';
import { getResultPath } from '../commandPalette.helpers';
import { TYPE_LABELS } from '../commandPalette.typeFilter';
import type {
  ClosedTabCandidate,
  CommandCandidate,
  ConnectionCandidate,
  ConnectionTreeNode,
  FavoriteCandidate,
  MongoCollectionCandidate,
  MongoDatabaseCandidate,
  OpenTabCandidate,
  PaletteCandidate,
  PalettePreview,
  RedisDatabaseCandidate,
  RedisKeyCandidate
} from '../commandPalette.types';
import { objectPreview } from './commandPalette.objectPreview';

/**
 * How much of a tab's code the pane shows: 40 lines and 16 KiB of UTF-8, whichever ends first.
 * Beyond this you want the tab, not the preview.
 */
const PREVIEW_LINES = 40;
const PREVIEW_BYTES = 16 * 1024;

/**
 * What the pane reads of the catalog: the cached rows (names), the
 * descriptions of the selected row's list (a collection's database, or a database's
 * connection), and, for a collection, its database's stored schemas (the fields).
 */
export interface PreviewCatalog {
  resources: readonly MongoCachedResource[];
  descriptions?: MongoDescriptionsPage;
  dbSchemas?: readonly { collectionName: string; schema: { fields?: unknown[] } }[];
  /** The cached databases the trees show, of the PostgreSQL, ClickHouse and Redis profiles. */
  providerDatabases?: readonly SqlCachedDatabase[];
}

/** Names shown in a section list before it says "+N more". */
const LIST_LIMIT = 12;

function clip(lines: string[]): string[] {
  if (lines.length <= LIST_LIMIT) return lines;
  return [...lines.slice(0, LIST_LIMIT), `+${lines.length - LIST_LIMIT} more`];
}

/**
 * The start of `code` the pane shows, and whether it is all of it. Each UTF-16 unit is at least
 * one UTF-8 byte, so the first `PREVIEW_BYTES` units hold every byte the cap can keep, and a
 * huge text is never encoded whole. The byte cut backs up to a whole character.
 */
export function previewCode(code: string): { text: string; truncated: boolean } {
  let text = code.slice(0, PREVIEW_BYTES);
  let breaks = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 10) continue;
    breaks++;
    if (breaks === PREVIEW_LINES) {
      text = text.slice(0, i);
      break;
    }
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > PREVIEW_BYTES) {
    let end = PREVIEW_BYTES;
    // A byte 10xxxxxx continues a character: the cut goes before the character it is part of.
    while ((bytes[end] ?? 0) >> 6 === 2) end--;
    text = new TextDecoder().decode(bytes.subarray(0, end));
  }
  return { text, truncated: text.length < code.length };
}

/** `{ status: 1, createdAt: -1 }` → `status ↑ createdAt ↓`, which fits a narrow pane. */
function describeIndex(index: MongoCatalogIndex): string {
  const keys = Object.entries(index.key ?? {})
    .map(([field, direction]) => `${field} ${direction === -1 ? '↓' : '↑'}`)
    .join(', ');
  const flags = [
    index.unique && 'unique',
    index.sparse && 'sparse',
    index.expireAfterSeconds !== undefined && 'ttl'
  ]
    .filter(Boolean)
    .join(' · ');
  const name = index.name ?? '(unnamed)';
  return flags ? `${name}  —  ${keys}  (${flags})` : `${name}  —  ${keys}`;
}

/**
 * What a tab's KIND is called in the preview pane, in the user's words rather than the type's.
 *
 * `Record<TabType, string>` so a new tab type fails to compile until it is named here, instead of
 * falling through to the raw identifier. `tabIcons.client.test.ts` sweeps for any other object in the
 * renderer keyed by three or more tab types.
 */
const TAB_BADGE: Record<TabType, string> = {
  query: 'query',
  markdown: 'markdown',
  'json-viewer': 'json',
  'cluster-monitor': 'cluster monitor',
  'user-management': 'users',
  'database-map': 'database map',
  'provider-query': 'SQL query',
  redis: 'Redis'
};

/** A CLOSED tab's type is read back from storage, so it arrives as a loose `string`. */
const tabBadgeFor = (type: string): string | undefined =>
  Object.hasOwn(TAB_BADGE, type) ? TAB_BADGE[type as TabType] : undefined;

function languageFor(
  tabType: string | undefined
): 'javascript' | 'markdown' | 'json' | 'sql' | 'plaintext' {
  if (tabType === 'markdown') return 'markdown';
  // A Redis console's text is plain text.
  if (tabType === 'redis') return 'plaintext';
  if (tabType === 'json-viewer') return 'json';
  // A SQL draft's text reads as SQL.
  if (tabType === 'provider-query') return 'sql';
  return 'javascript';
}

/**
 * Build the preview for one result.
 *
 * `connections` are the profiles and `catalog` what the pane reads of the cache;
 * `defaultCodeFor` is the root's snippet-aware starter-query builder, passed in rather than
 * recomputed so the footnote quotes the code Enter will ACTUALLY open: a user with a custom
 * default snippet would otherwise be shown a query the app never writes.
 */
export function buildPreview(
  result: PaletteCandidate | null,
  connections: ConnectionTreeNode[],
  catalog: PreviewCatalog,
  defaultCodeFor: (collectionName: string) => string,
  /** The row's second verb as the user's keys show it, such as Ctrl+Enter. */
  secondaryChord = ''
): PalettePreview | null {
  if (!result) return null;
  const connection = result.connectionId
    ? connections.find((c) => c.id === result.connectionId)
    : undefined;
  const accentColor = result.connectionColor;

  switch (result.kind) {
    case 'openTab':
    case 'closedTab':
      return tabPreview(result, accentColor);
    case 'favorite':
      return favoritePreview(result, accentColor);
    case 'redisKey':
    case 'redisDatabase':
      return redisPreview(result, accentColor, secondaryChord);
    case 'sqlObject':
      return objectPreview(result, accentColor, secondaryChord);
    case 'mongoCollection':
      return collectionPreview(result, catalog, accentColor, defaultCodeFor);
    case 'mongoDatabase':
      return databasePreview(result, catalog, accentColor);
    case 'connection':
      return connectionPreview(result, connection, catalog, accentColor);
    case 'command':
      return commandPreview(result);
  }
}

function tabPreview(
  result: OpenTabCandidate | ClosedTabCandidate,
  accentColor: string | undefined
): PalettePreview {
  const badge = tabBadgeFor(result.tabType) ?? result.tabType;
  const where =
    result.kind === 'closedTab'
      ? result.closedAt
        ? `closed ${formatRelativeTime(result.closedAt)}`
        : 'closed'
      : result.isCurrentTab
        ? 'the tab you are on'
        : (result.panelName ?? 'open');
  const closed = result.kind === 'closedTab';

  const preview: PalettePreview = {
    title: result.label,
    badge,
    subtitle: [getResultPath(result), where].filter(Boolean).join(' · '),
    accentColor,
    footnote: closed ? 'Enter restores this tab where it was.' : 'Enter switches to this tab.'
  };

  if (result.code) {
    preview.code = { ...previewCode(result.code), language: languageFor(result.tabType) };
  } else {
    // A cluster monitor or a user-management tab has no text at all. Saying so beats an empty
    // pane that reads as a failed load.
    preview.description =
      result.tabType === 'cluster-monitor'
        ? 'A live cluster monitor. It has no saved query — it polls the server while it is open.'
        : result.tabType === 'user-management'
          ? "This connection's users and roles. No saved query."
          : result.tabType === 'database-map'
            ? "This database's collections and the references between them. No saved query."
            : 'This tab has no saved text.';
  }
  if (result.kind === 'closedTab' && result.closedAt) {
    preview.sections = [{ label: 'Closed', lines: [formatDateTime(result.closedAt)] }];
  }
  return preview;
}

/** A Redis database or pinned key row: what Enter does, and that nothing scans. */
function redisPreview(
  result: RedisKeyCandidate | RedisDatabaseCandidate,
  accentColor: string | undefined,
  secondaryChord: string
): PalettePreview {
  const key = result.kind === 'redisKey';
  return {
    title: result.label,
    badge: key ? 'Redis key · pinned' : 'Redis database',
    subtitle: key ? `${result.connectionName} › ${result.dbName}` : result.connectionName,
    accentColor,
    footnote: key
      ? 'Enter opens the key browser on this key. It reads this key only.'
      : secondaryChord
        ? `Enter reveals it in the sidebar. ${secondaryChord} opens its key browser.`
        : 'Enter reveals it in the sidebar.'
  };
}

function favoritePreview(
  result: FavoriteCandidate,
  accentColor: string | undefined
): PalettePreview {
  const { favorite } = result;
  const isMarkdown = favorite.type === 'markdown';
  // A Redis saved command opens a console and runs nothing.
  const isRedis = favorite.request?.kind === 'command';
  // A PostgreSQL saved query, by its request or its database type.
  const isSql = !isRedis && (!!favorite.request || favorite.providerId === 'postgresql');
  const preview: PalettePreview = {
    title: result.label,
    badge: isMarkdown
      ? 'favorite · note'
      : isRedis
        ? 'favorite · Redis command'
        : isSql
          ? 'favorite · SQL query'
          : 'favorite · query',
    subtitle: [
      getResultPath(result),
      result.lastUsedAt ? `used ${formatRelativeTime(result.lastUsedAt)}` : 'never used'
    ]
      .filter(Boolean)
      .join(' · '),
    accentColor,
    // The description the user gave it. It is the field that tells two favourites with
    // similar names apart.
    description: result.unavailableReason ?? favorite.description,
    footnote: result.unavailableReason
      ? 'This version cannot open it.'
      : isMarkdown
        ? 'Enter opens the note.'
        : isRedis
          ? 'Enter opens it in a console. It does not run.'
          : isSql
            ? 'Enter opens it as a SQL draft. It does not run.'
            : 'Enter opens it as a query tab.'
  };
  if (favorite.code) {
    preview.code = {
      ...previewCode(favorite.code),
      language: isMarkdown ? 'markdown' : isRedis ? 'plaintext' : isSql ? 'sql' : 'javascript'
    };
  }
  // A favourite carries saved view settings, and they change how it opens — a favourite saved on
  // the chart view does not open as a table. Worth a line when one is set.
  const view = favorite.viewType;
  if (view)
    preview.sections = [{ label: 'Opens as', lines: [VIEW_WORDS[view] ?? 'Its saved view'] }];
  return preview;
}

/** A saved view's name as the result's view switch says it. */
const VIEW_WORDS: Partial<Record<string, string>> = {
  tree: 'Tree view',
  table: 'Table view',
  raw: 'JSON view',
  chart: 'Chart view',
  visual: 'Visual plan',
  advanced_explain: 'Explain plan'
};

function collectionPreview(
  result: MongoCollectionCandidate,
  catalog: PreviewCatalog,
  accentColor: string | undefined,
  defaultCodeFor: (collectionName: string) => string
): PalettePreview {
  const node = describedCollection(catalog.descriptions, result.collectionName);
  const preview: PalettePreview = {
    title: result.collectionName,
    badge: result.isPinned ? 'collection · pinned' : 'collection',
    subtitle: getResultPath(result),
    accentColor,
    footnote: `Enter opens a query tab with ${firstLine(defaultCodeFor(result.collectionName || 'collection'))}`
  };

  const stats = node?.stats;
  if (stats) {
    preview.stats = [
      { label: 'Documents', value: formatCount(stats.documentCount) },
      { label: 'Data size', value: formatBytes(stats.dataSize) },
      { label: 'Avg document', value: formatBytes(stats.avgDocumentSize) },
      { label: 'Indexes', value: String(stats.indexCount) }
    ];
  }

  const sections: PalettePreview['sections'] = [];
  const indexes = node?.indexes ?? [];
  if (indexes.length > 0) {
    sections.push({ label: 'Indexes', lines: clip(indexes.map(describeIndex)) });
  }
  const stored = catalog.dbSchemas?.find((entry) => entry.collectionName === result.collectionName);
  const fields = (stored?.schema.fields ?? []) as { name: string; types: string[] }[];
  if (fields.length > 0) {
    sections.push({
      label: 'Fields',
      lines: clip(fields.map((f) => `${f.name}  ${f.types.join(' | ')}`))
    });
  }
  if (sections.length > 0) preview.sections = sections;
  if (!stats && sections.length === 0) {
    // Synced but never analysed — the tree knows the collection exists and nothing else. Said
    // plainly, because an empty pane under a real collection reads as a bug.
    preview.description =
      'No stats or schema cached for this collection yet. Open it, or refresh it from the sidebar, and they appear here.';
  }
  return preview;
}

function databasePreview(
  result: MongoDatabaseCandidate,
  catalog: PreviewCatalog,
  accentColor: string | undefined
): PalettePreview {
  const node = catalog.descriptions?.items.find(
    (d) => d.kind === 'database' && d.locator.database === result.dbName
  );
  const collections = catalog.resources.filter(
    (r) =>
      r.connectionId === result.connectionId &&
      r.item.kind === 'collection' &&
      r.item.locator.database === result.dbName
  );
  const preview: PalettePreview = {
    title: result.dbName,
    badge: result.isUnsynced ? 'not indexed' : undefined,
    subtitle: result.connectionName,
    accentColor,
    footnote: result.isUnsynced
      ? 'Enter loads its collections and reveals it in the sidebar.'
      : 'Enter reveals it in the sidebar.'
  };

  if (result.isUnsynced) {
    preview.description =
      "This database's collections have never been loaded, so the palette cannot find them yet. That is what Enter fixes.";
    return preview;
  }

  const stats = node?.stats;
  preview.stats = [
    { label: 'Collections', value: String(collections.length) },
    ...(stats ? [{ label: 'Data size', value: formatBytes(stats.dataSize) }] : [])
  ];
  preview.sections = [{ label: 'Collections', lines: clip(collections.map((c) => c.item.name)) }];
  return preview;
}

function connectionPreview(
  result: ConnectionCandidate,
  connection: ConnectionTreeNode | undefined,
  catalog: PreviewCatalog,
  accentColor: string | undefined
): PalettePreview {
  if (result.providerId !== undefined)
    return providerConnectionPreview(result, catalog, accentColor);
  const databases = catalog.resources.filter(
    (r) => r.connectionId === result.connectionId && r.item.kind === 'database'
  );
  return {
    title: result.connectionName,
    subtitle: describeHost(connection),
    accentColor,
    stats: [{ label: 'Databases', value: String(databases.length) }],
    sections:
      databases.length > 0
        ? [{ label: 'Databases', lines: clip(databases.map((d) => d.item.name)) }]
        : undefined,
    footnote: 'Enter reveals it in the sidebar.'
  };
}

/**
 * A SQL or Redis profile's row: its engine, and the databases its listings cached. The MongoDB
 * resources hold none of them, so a count from those would read "0 databases" for every profile.
 * A SQLite file has no database list, and a profile with none cached says so.
 */
function providerConnectionPreview(
  result: ConnectionCandidate,
  catalog: PreviewCatalog,
  accentColor: string | undefined
): PalettePreview {
  const providerId = result.providerId ?? 'postgresql';
  const preview: PalettePreview = {
    title: result.connectionName,
    subtitle: TYPE_LABELS[providerId],
    accentColor,
    footnote: 'Enter reveals it in the sidebar.'
  };
  if (providerId === 'sqlite') return preview;
  const own = (catalog.providerDatabases ?? []).filter(
    (database) => database.connectionId === result.connectionId
  );
  // A Redis database is a number, shown as the tree shows it.
  const names =
    providerId === 'redis'
      ? own
          .map((database) => Number(database.name))
          .filter((index) => Number.isInteger(index))
          .sort((a, b) => a - b)
          .map((index) => `db${index}`)
      : own.map((database) => database.name);
  if (names.length === 0) {
    preview.description =
      'No databases are cached for this connection yet. Open it in the sidebar to list them.';
    return preview;
  }
  preview.stats = [{ label: 'Databases', value: String(names.length) }];
  preview.sections = [{ label: 'Databases', lines: clip(names) }];
  return preview;
}

/**
 * What Enter does, in words. A command with no shortcut has none to compare with, and a log
 * command opens the Logs window.
 */
function commandFootnote(result: CommandCandidate): string {
  if (result.scope !== undefined) return 'Enter opens the Operation Logs window.';
  if (result.keys.length === 0) return 'Enter runs it.';
  return 'Enter runs it, exactly as its shortcut would.';
}

function commandPreview(result: CommandCandidate): PalettePreview {
  return {
    title: result.label,
    badge: 'command',
    subtitle: [result.commandCategory, ...result.keys].filter(Boolean).join(' · '),
    description: result.description,
    ...(result.targetTitle
      ? { sections: [{ label: 'Runs on', lines: [result.targetTitle] }] }
      : result.scope
        ? // A sentence, so the pane draws it in the body font, not as code.
          { sections: [{ label: 'Opens', lines: [result.scope], prose: true }] }
        : {}),
    footnote: result.unavailableReason ?? commandFootnote(result)
  };
}

/**
 * Host and port without credentials. A URI carries the password, and this pane is a thing people
 * screen-share — so the form fields win, and a URI connection is described rather than printed.
 */
function describeHost(connection: ConnectionTreeNode | undefined): string {
  if (!connection) return '';
  if (connection.host) {
    return connection.port ? `${connection.host}:${connection.port}` : connection.host;
  }
  return connection.uri ? 'connection string' : '';
}

/** The collection's description in its database's descriptions. */
function describedCollection(
  descriptions: MongoDescriptionsPage | undefined,
  collectionName: string
): Extract<MongoResourceDescription, { kind: 'collection' }> | undefined {
  if (!collectionName) return undefined;
  const found = descriptions?.items.find(
    (d) => d.kind === 'collection' && d.locator.collection === collectionName
  );
  return found?.kind === 'collection' ? found : undefined;
}

function firstLine(code: string): string {
  const line = code.split('\n').find((l) => l.trim().length > 0) ?? code;
  const trimmed = line.trim();
  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
}
