/**
 * The Redis rows of the connection tree, as data. `sidebar.redisTree.ts` calls it for each Redis
 * root, and `buildTreeNodes` places the root where the `connections` section puts it.
 *
 * Root → databases → two entry rows, the key browser and the command console. A database shows
 * `db0` with its key count, when something counted it. The root row and
 * the listing's status line are every SQL engine's (`sidebar.sqlRows.ts`); the listing's facts add
 * note lines after it (`redisListingNotes`).
 */
import type { RedisListingFacts } from '@renderer/data/queries/catalog/redisCatalog';
import type { RedisDatabaseItem } from '@shared/providers/redis/redisCatalog';
import { RD_DATABASE_LIST_MAX } from '@shared/providers/redis/redisLimits';
import { type RedisEntry, redisEntryRowId } from '@shared/providers/redis/redisNavigation';
import { type SidebarRow, statusRow } from '../../rows/sidebar.rows';
import {
  createSqlRowKit,
  rootMatches,
  type SqlRootInput,
  type SqlRootRows,
  sqlRootRow
} from '../sidebar.sqlRows';
import type { RedisListingView } from './sidebar.redisNavigation';

export interface RedisRowsSource {
  listings: ReadonlyMap<string, RedisListingView>;
  /** Retry and the refresh button of the root's listing. */
  refresh(): void;
}

export interface RedisRootInput extends SqlRootInput {
  /** The member, or undefined before the root first expands. */
  source: RedisRowsSource | undefined;
}

const plural = (count: number, word: string) =>
  `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

/** A database's name as the tree shows it: `db0`. */
export const redisDatabaseLabel = (database: number) => `db${database}`;

/**
 * Whether a database's count is one the server gave: not `none`, and below `counted` or the
 * profile's own. A database past the `DBSIZE` probe shows no count, not a 0 that nobody read.
 * With no facts of this run (a cached read after a start), the cached row's source decides.
 */
export function isCounted(item: RedisDatabaseItem, facts: RedisListingFacts | undefined): boolean {
  if (item.metadata.source === 'none') return false;
  if (!facts) return true;
  const index = item.locator.database;
  return index < facts.counted || index === facts.own;
}

/**
 * A database row's tooltip: its name, its key count and its keys with an expiry. A count from the
 * cache, with no facts of this run, says when the listing read it.
 */
export function redisDatabaseTitle(
  item: RedisDatabaseItem,
  facts: RedisListingFacts | undefined,
  listedAt: number | null = null
): string {
  const name = redisDatabaseLabel(item.locator.database);
  if (!isCounted(item, facts)) return `${name} · keys not counted`;
  const { keys, expires } = item.metadata;
  const count =
    expires > 0
      ? `${name} · ${plural(keys, 'key')}, ${expires.toLocaleString('en-US')} with an expiry`
      : `${name} · ${plural(keys, 'key')}`;
  if (facts || listedAt === null) return count;
  const when = new Date(listedAt).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });
  return `${count} · counted ${when}`;
}

/** The note lines a listing's facts add after the shared status line. */
export function redisListingNotes(
  facts: RedisListingFacts | undefined,
  items: readonly RedisDatabaseItem[] = []
): string[] {
  if (!facts) return [];
  const notes: string[] = [];
  if (facts.cut) {
    notes.push(`Showing the first ${RD_DATABASE_LIST_MAX.toLocaleString('en-US')} databases.`);
  }
  if (facts.databasesAssumed) notes.push('The server may have more databases.');
  if (facts.counts === 'none') notes.push('Key counts need the INFO or DBSIZE permission.');
  // DBSIZE counts the first databases only: say where it stopped.
  const past = (item: RedisDatabaseItem) =>
    item.locator.database >= facts.counted && item.locator.database !== facts.own;
  if (facts.counts === 'dbsize' && items.some(past)) {
    notes.push(
      facts.counted > 0
        ? `Key counts stop at db${facts.counted - 1}.`
        : 'Key counts need the INFO permission.'
    );
  }
  return notes;
}

const ENTRY_ROWS: readonly { entry: RedisEntry; label: string; title: string }[] = [
  { entry: 'browse', label: 'Browse keys', title: 'Browse the keys of this database' },
  { entry: 'console', label: 'Command console', title: 'Run commands on this database' }
];

export function buildRedisRoot(input: RedisRootInput): SqlRootRows | null {
  const { source, color, connectionId } = input;
  if (!rootMatches(input.name, input.searchTerm)) return null;
  const term = input.searchTerm.toLowerCase().trim();
  const rootId = `connection:${connectionId}`;
  const { statusActions, refreshSuffix, withStatus, itemsOf } = createSqlRowKit(
    source && { listings: source.listings, loadMore: () => {}, refresh: () => source.refresh() },
    term
  );
  const facts = source?.listings.get(rootId)?.listing?.facts;
  const listedAt = source?.listings.get(rootId)?.listing?.listedAt ?? null;

  const entryRow = (database: number, entry: (typeof ENTRY_ROWS)[number]): SidebarRow => ({
    id: redisEntryRowId(connectionId, database, entry.entry),
    label: { kind: 'name', text: entry.label, term: '' },
    title: entry.title,
    icon: { kind: 'catalog', catalog: entry.entry, color },
    stickyLevel: null
  });

  const databaseRow = (item: RedisDatabaseItem): SidebarRow => {
    const database = item.locator.database;
    return {
      id: item.id,
      label: {
        kind: 'name',
        text: redisDatabaseLabel(database),
        term: '',
        spoken: `database ${database}`
      },
      title: redisDatabaseTitle(item, facts, listedAt),
      icon: { kind: 'catalog', catalog: 'database', color },
      stickyLevel: null,
      // The key count is the MongoDB `indexes` row's count: a `quiet` word is for a screen
      // reader only. A count nobody read shows none.
      ...(isCounted(item, facts) ? { suffix: { count: item.metadata.keys } } : {}),
      // A click opens a database, as a SQL database row.
      expandable: true,
      children: ENTRY_ROWS.map((entry) => entryRow(database, entry))
    };
  };

  const row = sqlRootRow(input, refreshSuffix(rootId, 'Refresh the databases'), () => {
    const rows = withStatus(rootId, 'databases', itemsOf(rootId).map(databaseRow));
    const notes = redisListingNotes(facts, itemsOf(rootId)).map((text, i) =>
      statusRow(`${rootId}|note${i}`, { kind: 'note', text, actions: [] })
    );
    // The notes follow the shared line, which leads when it is there.
    const lead = rows[0]?.label.kind === 'status' ? 1 : 0;
    return [...rows.slice(0, lead), ...notes, ...rows.slice(lead)];
  });
  return { row, statusActions };
}
