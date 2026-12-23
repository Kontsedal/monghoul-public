import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  navigationGroupId,
  POSTGRESQL_NAVIGATION_GROUPS,
  postgresqlLocatorKey
} from '@shared/providers/postgresql/postgresqlNavigation';
import { sha256Hex } from '@shared/sha256';
import { locatorKey } from '@sidecar/providers/postgresql/contract/postgresqlLocator';

/** The renderer's synchronous SHA-256 and the PostgreSQL navigation IDs. */

const node = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('sha256Hex', () => {
  it('equals node:crypto at every padding boundary and for multibyte text', () => {
    const texts = ['', 'abc', 'é', '日本語', '🐘 orders', 'x'.repeat(1000)];
    for (let length = 50; length <= 130; length++) texts.push('a'.repeat(length));
    for (const text of texts) expect(sha256Hex(text)).toBe(node(text));
  });
});

describe('PostgreSQL navigation IDs', () => {
  const schema = {
    version: 1,
    providerId: 'postgresql',
    kind: 'schema',
    database: 'shop',
    schema: 'Sales "EU"'
  } as const;

  it("the locator key equals the sidecar's", () => {
    expect(postgresqlLocatorKey(schema)).toBe(locatorKey(schema));
    const routine: PostgresqlLocator = {
      ...schema,
      kind: 'function',
      name: 'area',
      inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
    };
    expect(postgresqlLocatorKey(routine)).toBe(locatorKey(routine));
  });

  it('a group ID hashes the provider, the connection, the parent key and the group', () => {
    const id = navigationGroupId('c1', schema, 'views');
    expect(id).toBe(
      `nav:${node(JSON.stringify(['postgresql', 'c1', locatorKey(schema), 'views']))}`
    );
    // Another connection, schema or group is another row.
    expect(navigationGroupId('c2', schema, 'views')).not.toBe(id);
    expect(navigationGroupId('c1', { ...schema, schema: 'sales' }, 'views')).not.toBe(id);
    expect(navigationGroupId('c1', schema, 'tables')).not.toBe(id);
  });

  it('eight kind groups: the relations, then the other kinds, one kind each', () => {
    expect(POSTGRESQL_NAVIGATION_GROUPS.map((group) => group.label)).toEqual([
      'Tables',
      'Views',
      'Materialized views',
      'Foreign tables',
      'Sequences',
      'Functions',
      'Procedures',
      'Types'
    ]);
    expect(POSTGRESQL_NAVIGATION_GROUPS.every((group) => group.kinds.length === 1)).toBe(true);
    expect(new Set(POSTGRESQL_NAVIGATION_GROUPS.flatMap((group) => group.kinds)).size).toBe(8);
  });
});
