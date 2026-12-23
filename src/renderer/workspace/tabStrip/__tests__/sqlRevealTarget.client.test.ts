import { sqlRevealTarget } from '@renderer/workspace/tabStrip/sqlRevealTarget';
import { clickhouseDatabaseLocator } from '@shared/providers/clickhouse/clickhouseNavigation';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { describe, expect, it } from 'vitest';

/** What Reveal in Sidebar shows for a SQL draft. */

const tab = (patch: Partial<ProviderQueryTab>): ProviderQueryTab =>
  ({
    id: 't1',
    type: 'provider-query',
    title: 'orders',
    connectionId: 'pg-1',
    providerId: 'postgresql',
    request: { database: 'shop' },
    ...patch
  }) as unknown as ProviderQueryTab;

describe('sqlRevealTarget', () => {
  it('a Browse draft reveals its table; another draft its database; an unreadable one nothing', () => {
    const table = {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'sales',
      name: 'orders'
    } as const;
    expect(sqlRevealTarget(tab({ originResource: table }))).toEqual({
      connectionId: 'pg-1',
      locator: table,
      label: 'orders'
    });
    expect(sqlRevealTarget(tab({}))).toEqual({
      connectionId: 'pg-1',
      locator: { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' },
      label: 'shop'
    });
    expect(
      sqlRevealTarget(
        tab({
          providerId: 'clickhouse',
          connectionId: 'ch-1',
          request: { database: 'events' }
        } as never)
      )
    ).toMatchObject({ locator: clickhouseDatabaseLocator('events'), label: 'events' });
    expect(sqlRevealTarget(tab({ unavailable: 'version' } as never))).toBeNull();
  });
});
