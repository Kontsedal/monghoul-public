/**
 * The pure half of the logs modal: state colours, type labels, the option sets and the connection
 * derivations. `startDateFor` is pinned here too, because its boundaries come from `Date.now()`.
 */

import {
  statusOptions,
  typeOptions
} from '@renderer/features/modals/system/logsModal/filters/logsModal.counts';
import { logViewOf } from '@renderer/features/modals/system/logsModal/filters/logsModal.views';
import {
  activityTarget,
  canCompare,
  canOpenAsDraft,
  collectionOptions,
  connectionColorMap,
  connectionOptions,
  detailActions,
  detailMetadata,
  displayState,
  getActivityTypeLabel,
  getStatusColor,
  hasActiveWork,
  isActive,
  isRedactedText,
  parentChipLabel,
  providerOptions,
  STORAGE_WARNING_BYTES,
  startDateFor,
  statesOf,
  typeFilterOf
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import { describe, expect, it } from 'vitest';

const CONNECTIONS = [
  { id: 'conn-1', name: 'Local', color: '#ff0000' },
  { id: 'conn-2', name: 'Remote', color: '#00ff00' }
];

/** Only the fields the derivations touch; the rest of the row is irrelevant. */

describe('states', () => {
  it('maps each state to its colour token, the two active states to one', () => {
    expect(getStatusColor('success')).toBe('var(--color-success)');
    expect(getStatusColor('error')).toBe('var(--color-error)');
    expect(getStatusColor('cancelled')).toBe('var(--color-warning)');
    expect(getStatusColor('interrupted')).toBe('var(--color-warning)');
    expect(getStatusColor('unknown')).toBe('var(--color-warning)');
    expect(getStatusColor('queued')).toBe('var(--color-info)');
    expect(getStatusColor('running')).toBe('var(--color-info)');
  });

  it('falls back to the tertiary token for a state it does not know', () => {
    expect(getStatusColor('sharded' as never)).toBe('var(--color-foreground-tertiary)');
  });

  it('shows queued as running, filters Running on both, and calls both active', () => {
    expect(displayState('queued')).toBe('running');
    expect(displayState('interrupted')).toBe('interrupted');
    expect(statesOf('running')).toEqual(['queued', 'running']);
    expect(statesOf('error')).toEqual(['error']);
    expect(isActive({ state: 'queued' })).toBe(true);
    expect(isActive({ state: 'running' })).toBe(true);
    expect(isActive({ state: 'interrupted' })).toBe(false);
  });
});

describe('the "Attempts of" chip', () => {
  it('names a run by its type as the list shows it, not by the type key', () => {
    expect(parentChipLabel('query.execute')).toBe('Query');
    expect(parentChipLabel('query.execute: Events / page_views')).toBe(
      'Query: Events / page_views'
    );
    expect(parentChipLabel('connection.test: Sessions')).toBe('Test connection: Sessions');
  });

  it('keeps a summary that does not start with a known type', () => {
    expect(parentChipLabel('find on orders')).toBe('find on orders');
    expect(parentChipLabel('robot.dance: x')).toBe('robot.dance: x');
  });
});

describe('types', () => {
  it('names each category and action the modal knows', () => {
    expect(getActivityTypeLabel({ category: 'query', action: 'execute' })).toBe('Query');
    expect(getActivityTypeLabel({ category: 'transfer', action: 'export' })).toBe('Export');
    expect(getActivityTypeLabel({ category: 'administration', action: 'drop' })).toBe('Delete');
    expect(getActivityTypeLabel({ category: 'administration', action: 'index' })).toBe('Index');
    expect(getActivityTypeLabel({ category: 'mutation', action: 'apply' })).toBe('Document change');
    // A verb, as Connect and Reconnect are.
    expect(getActivityTypeLabel({ category: 'connection', action: 'test' })).toBe(
      'Test connection'
    );
  });

  it('names a pair it does not know by its action, and a record that does not decode as Unknown', () => {
    expect(getActivityTypeLabel({ category: 'catalog', action: 'prune' })).toBe('Prune');
    expect(getActivityTypeLabel({ category: 'unknown', action: 'unknown' })).toBe('Unknown');
  });

  it('maps a 2.0 type to its pair, keeps a known pair, and turns anything else into all', () => {
    expect(typeFilterOf('delete')).toBe('administration.drop');
    expect(typeFilterOf('other')).toBe('administration.other');
    expect(typeFilterOf('administration.users')).toBe('administration.users');
    expect(typeFilterOf(undefined)).toBe('all');
    expect(typeFilterOf('nonsense')).toBe('all');
  });
});

describe('the record helpers', () => {
  const target = {
    kind: 'saved' as const,
    version: 1 as const,
    profileId: 'conn-1',
    label: 'Local',
    native: { providerId: 'mongodb' as const, database: 'shop', collection: 'orders' }
  };

  it('reads the target of a MongoDB record and the database of a PostgreSQL locator', () => {
    expect(activityTarget({ targetSnapshot: target })).toEqual({
      connectionName: 'Local',
      database: 'shop',
      collection: 'orders'
    });
    expect(
      activityTarget({
        targetSnapshot: {
          ...target,
          native: {
            providerId: 'postgresql',
            locator: { version: 1, providerId: 'postgresql', kind: 'database', database: 'app' }
          }
        }
      })
    ).toEqual({ connectionName: 'Local', database: 'app' });
    // A schema locator names its schema too.
    expect(
      activityTarget({
        targetSnapshot: {
          kind: 'saved',
          version: 1,
          profileId: 'p',
          label: 'Local',
          native: {
            providerId: 'postgresql',
            locator: {
              version: 1,
              providerId: 'postgresql',
              kind: 'schema',
              database: 'app',
              schema: 'sales'
            }
          }
        }
      } as never)
    ).toEqual({ connectionName: 'Local', database: 'app', schema: 'sales' });
    expect(activityTarget({ targetSnapshot: { kind: 'app', version: 1 } })).toEqual({
      connectionName: ''
    });
  });

  const detail = (category: string, providerId = 'mongodb') =>
    ({
      activity: { category, counts: { returned: '3' } },
      request: { version: 1, providerId, text: 'db.a.find()' }
    }) as never;

  it('offers a draft for a query; a PostgreSQL one needs its connection', () => {
    expect(canOpenAsDraft(detail('query'))).toBe(true);
    expect(canOpenAsDraft(detail('administration'))).toBe(false);
    expect(canOpenAsDraft(detail('transfer'))).toBe(false);
    // A PostgreSQL row of a deleted connection keeps Copy only.
    expect(canOpenAsDraft(detail('query', 'postgresql'))).toBe(false);
    const sql = detail('query', 'postgresql') as { activity: Record<string, unknown> };
    expect(
      canOpenAsDraft({ ...sql, activity: { ...sql.activity, connectionId: 'pg' } } as never)
    ).toBe(true);
    // A Redis command opens a console of its connection, which must still be there.
    expect(canOpenAsDraft(detail('query', 'redis'))).toBe(false);
    const redis = detail('query', 'redis') as { activity: Record<string, unknown> };
    expect(
      canOpenAsDraft({ ...redis, activity: { ...redis.activity, connectionId: 'rd' } } as never)
    ).toBe(true);
    expect(canOpenAsDraft(undefined)).toBe(false);
    // A grid apply's row opens as a SQL draft too, with its connection.
    const applied = detail('mutation', 'postgresql') as { activity: Record<string, unknown> };
    expect(canOpenAsDraft(applied as never)).toBe(false);
    expect(
      canOpenAsDraft({ ...applied, activity: { ...applied.activity, connectionId: 'pg' } } as never)
    ).toBe(true);
    expect(canOpenAsDraft(detail('mutation'))).toBe(false);
    // A ClickHouse grid apply opens as a draft as PostgreSQL's does.
    const chApplied = detail('mutation', 'clickhouse') as { activity: Record<string, unknown> };
    expect(canOpenAsDraft(chApplied as never)).toBe(false);
    expect(
      canOpenAsDraft({
        ...chApplied,
        activity: { ...chApplied.activity, connectionId: 'ch' }
      } as never)
    ).toBe(true);
  });

  it('names the database types, keeps a picked one, and finds a redacted text', () => {
    expect(providerOptions(['mongodb', 'postgresql'], 'all')).toEqual([
      { value: 'all', label: 'All Database Types' },
      { value: 'mongodb', label: 'MongoDB' },
      { value: 'postgresql', label: 'PostgreSQL' }
    ]);
    // SQLite and Redis name their engines.
    expect(providerOptions(['sqlite', 'redis'], 'all').map((o) => o.label)).toEqual([
      'All Database Types',
      'SQLite',
      'Redis'
    ]);
    expect(providerOptions(['mongodb'], 'redis').map((o) => o.value)).toEqual([
      'all',
      'mongodb',
      'redis'
    ]);
    // ClickHouse by its name.
    expect(providerOptions(['clickhouse'], 'all')[1]).toEqual({
      value: 'clickhouse',
      label: 'ClickHouse'
    });
    expect(isRedactedText("PASSWORD '[redacted]'")).toBe(true);
    expect(isRedactedText('SELECT 1')).toBe(false);
  });

  it('shows a legacy row its metadata, and a new record its facts', () => {
    expect(
      detailMetadata({ ...(detail('query') as object), legacyMetadata: { a: 1 } } as never)
    ).toEqual({
      a: 1
    });
    expect(detailMetadata(detail('query'))).toEqual({ counts: { returned: '3' } });
    expect(detailMetadata({ activity: { category: 'query' } } as never)).toBeUndefined();
  });

  it("a SQL write's command tag is a fact of its query row; an administration row's is not", () => {
    expect(
      detailMetadata({
        activity: {
          category: 'query',
          command: 'UPDATE',
          counts: { returned: '0', affected: '3' },
          writeOutcome: 'committed'
        }
      } as never)
    ).toEqual({
      command: 'UPDATE',
      counts: { returned: '0', affected: '3' },
      writeOutcome: 'committed'
    });
    expect(
      detailMetadata({ activity: { category: 'administration', command: 'db.a.drop()' } } as never)
    ).toBeUndefined();
  });
});

describe('startDateFor', () => {
  const NOW = Date.UTC(2026, 6, 30, 12, 0, 0);

  it('has no lower bound for "all"', () => {
    expect(startDateFor('all', NOW)).toBeUndefined();
  });

  it('has no lower bound for a value the switch does not know', () => {
    expect(startDateFor('90d', NOW)).toBeUndefined();
  });

  it('computes each window off the passed clock', () => {
    expect(startDateFor('1h', NOW)?.getTime()).toBe(NOW - 60 * 60 * 1000);
    expect(startDateFor('24h', NOW)?.getTime()).toBe(NOW - 24 * 60 * 60 * 1000);
    expect(startDateFor('7d', NOW)?.getTime()).toBe(NOW - 7 * 24 * 60 * 60 * 1000);
    expect(startDateFor('30d', NOW)?.getTime()).toBe(NOW - 30 * 24 * 60 * 60 * 1000);
  });

  /**
   * The boundary is quantised to the minute. The 30s ticker moves `now`, the start date is part of
   * the list query's KEY, and a key with no cached data replaces the list with "Loading logs..."
   * for a round trip. An unrounded boundary would blank the log list twice a minute. Flooring costs
   * at most 59 seconds of window.
   */
  it('holds still across the 30s tick, and moves once the minute turns', () => {
    const first = startDateFor('1h', NOW)!.getTime();
    expect(startDateFor('1h', NOW + 30_000)!.getTime()).toBe(first);

    expect(startDateFor('1h', NOW + 60_000)!.getTime() - first).toBe(60_000);
  });

  it('floors a clock that is mid-minute', () => {
    const mid = NOW + 37_500;
    expect(startDateFor('1h', mid)!.getTime()).toBe(NOW - 60 * 60 * 1000);
  });
});

describe('connection derivations (the bridge half)', () => {
  it('builds the dropdown from the tree, colours included', () => {
    expect(connectionOptions(CONNECTIONS)).toEqual([
      { value: 'all', label: 'All Connections' },
      { value: 'conn-1', label: 'Local', color: '#ff0000' },
      { value: 'conn-2', label: 'Remote', color: '#00ff00' }
    ]);
  });

  it('offers only "All Connections" before the tree loads', () => {
    expect(connectionOptions(undefined)).toEqual([{ value: 'all', label: 'All Connections' }]);
  });

  it('maps ids to colours for the row dots', () => {
    expect(connectionColorMap(CONNECTIONS)).toEqual({ 'conn-1': '#ff0000', 'conn-2': '#00ff00' });
  });

  it('normalises a missing colour to undefined rather than omitting the id', () => {
    const map = connectionColorMap([{ id: 'conn-3', name: 'No colour' }]);
    expect('conn-3' in map).toBe(true);
    expect(map['conn-3']).toBeUndefined();
  });

  it('is empty before the tree loads', () => {
    expect(connectionColorMap(undefined)).toEqual({});
  });
});

/**
 * This is the presentation half only: the names come from their own query
 * (`operationLogs.activityFacets`), so the dropdown is not scoped to the rows on the loaded page.
 */
describe('collectionOptions', () => {
  it('puts "All Collections" in front of the names it is given', () => {
    const options = collectionOptions(['orders', 'users']);
    expect(options).toEqual([
      { value: 'all', label: 'All Collections' },
      { value: 'orders', label: 'orders' },
      { value: 'users', label: 'users' }
    ]);
  });

  it('offers only "All Collections" before the names arrive', () => {
    expect(collectionOptions(undefined)).toEqual([{ value: 'all', label: 'All Collections' }]);
  });
});

describe('the option sets (built per view, with counts)', () => {
  it('offers every operation type plus "all" in the All view, and the category entries', () => {
    const options = typeOptions(logViewOf('all'), undefined);
    expect(options[0]!.value).toBe('all');
    // The eleven types, Generate, the seven connection and catalog types and the four category
    // entries.
    expect(options.length).toBe(24);
    expect(options.map((o) => o.label)).toContain('Document change');
    expect(options.find((o) => o.label === 'Generate')?.value).toBe('transfer.generate');
    expect(options.find((o) => o.label === 'All connection work')?.value).toBe('connection');
  });

  it('offers only the view`s own types in a view', () => {
    const values = typeOptions(logViewOf('connections'), undefined).map((o) => o.value);
    expect(values).toEqual([
      'all',
      'connection',
      'connection.test',
      'connection.open',
      'connection.reconnect',
      'connection.disconnect'
    ]);
  });

  it('offers every status plus "all"', () => {
    const options = statusOptions(undefined);
    expect(options[0]!.value).toBe('all');
    // The six shown states.
    expect(options.length).toBe(7);
  });
});

describe('constants', () => {
  it('warns about storage at 50 MB', () => {
    expect(STORAGE_WARNING_BYTES).toBe(50 * 1024 * 1024);
  });
});

describe('canCompare', () => {
  it('lets compare mode pick a query with a stored request, and only that', () => {
    expect(canCompare({ category: 'query', requestPreview: 'db.users.find({})' })).toBe(true);
    expect(canCompare({ category: 'query', requestPreview: '' })).toBe(false);
    expect(canCompare({ category: 'query' })).toBe(false);
    expect(canCompare({ category: 'administration', requestPreview: 'db.a.drop()' })).toBe(false);
    expect(canCompare({ category: 'transfer', requestPreview: 'db.a.find()' })).toBe(false);
  });
});

describe('hasActiveWork', () => {
  it('holds a row that runs, or whose child runs, as active work', () => {
    expect(hasActiveWork({ state: 'running' })).toBe(true);
    expect(hasActiveWork({ state: 'success' })).toBe(false);
    // A reconnect that runs under a query that ended: the server keeps the group.
    expect(hasActiveWork({ state: 'success', children: { total: 2, failed: 0, running: 1 } })).toBe(
      true
    );
    expect(hasActiveWork({ state: 'error', children: { total: 2, failed: 2, running: 0 } })).toBe(
      false
    );
  });
});

describe('detailActions', () => {
  const saved = (profileId: string | null) =>
    ({ kind: 'saved', version: 1, profileId, label: 'Orders' }) as const;
  const exists = (id: string) => id === 'p-1';

  it('offers a connection row its settings, a summary and its attempts, and no draft', () => {
    expect(
      detailActions(
        {
          category: 'connection',
          targetSnapshot: saved('p-1'),
          connectionId: 'p-1',
          providerId: 'postgresql'
        },
        null,
        exists
      )
    ).toEqual({ openDraft: false, openSettings: true, copySummary: true, showAttempts: true });
  });

  it('offers no settings for a profile that is gone', () => {
    const actions = detailActions(
      {
        category: 'catalog',
        targetSnapshot: saved('p-gone'),
        connectionId: null,
        providerId: 'sqlite'
      },
      null,
      exists
    );
    expect(actions.openSettings).toBe(false);
    expect(actions.showAttempts).toBe(false);
    expect(actions.copySummary).toBe(true);
  });

  it('offers an unsaved test the summary only', () => {
    expect(
      detailActions(
        {
          category: 'connection',
          targetSnapshot: { kind: 'unsaved-test', version: 1, providerId: 'redis', label: 'New' },
          connectionId: null,
          providerId: 'redis'
        },
        null,
        exists
      )
    ).toEqual({ openDraft: false, openSettings: false, copySummary: true, showAttempts: false });
  });

  it('keeps the Open as draft of a query, and gives it none of the connection actions', () => {
    const actions = detailActions(
      {
        category: 'query',
        targetSnapshot: saved('p-1'),
        connectionId: 'p-1',
        providerId: 'mongodb'
      },
      {
        activity: { category: 'query', connectionId: 'p-1' } as never,
        request: { version: 1, providerId: 'mongodb', text: 'db.a.find()' }
      },
      exists
    );
    expect(actions).toEqual({
      openDraft: true,
      openSettings: false,
      copySummary: false,
      showAttempts: false
    });
  });
});
