import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import {
  databaseExists,
  hexOfName,
  readCatalog,
  readDatabases,
  readObjects
} from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSql';
import {
  CH_DEFINITION_CAP_BYTES,
  cutUtf8,
  describeObject
} from '@sidecar/providers/clickhouse/catalog/clickhouseDescribe';
import {
  ClickhouseContexts,
  type ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { CatalogParentError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { startFakeClickhouse } from '@tests/helpers/servers/clickhouseFakeServer';

/**
 * The ClickHouse catalog's reads and the object details on a fake server: what a read sends, how it
 * reads a row, and each field of the details. The SQL itself runs on the fixture
 * (`tests/integration/providers/clickhouse/catalog/clickhouseCatalog.integration.test.ts`).
 */

const fake = startFakeClickhouse();
afterAll(() => fake.stop());
beforeEach(() => fake.reset());

const enc = new TextEncoder();
// A new context per case: a leaked permit then fails one case, not every later one.
let contexts = new ClickhouseContexts({} as SSHTunnel);
beforeEach(() => {
  void contexts.closeAll();
  contexts = new ClickhouseContexts({} as SSHTunnel);
});
afterAll(() => contexts.closeAll());

function target(queryTimeoutMs = 45_000): ClickhouseTarget {
  return {
    connectionId: 'ch-reads',
    revision: 1,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: fake.port,
      database: 'own_db',
      username: 'u',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    password: 'pw',
    sshPassword: undefined
  };
}

const last = () => fake.log.at(-1);

describe('readCatalog', () => {
  it('reads a Bool as the text true or false', async () => {
    fake.rules = [{ match: 'SELECT flags', rows: [[true, false, 'x']] }];
    const rows = await readCatalog(contexts, target(), 'SELECT flags', {}, undefined);
    expect(rows[0]?.values).toEqual(['true', 'false', 'x']);
    expect(rows[0]?.shown).toEqual(['true', 'false', 'x']);
  });

  it('waits for the headers up to the query limit plus two seconds', async () => {
    fake.rules = [{ match: 'SELECT slow', rows: [['x']] }];
    fake.delayMs = 40;
    const rows = await readCatalog(contexts, target(100), 'SELECT slow', {}, undefined);
    expect(rows[0]?.values).toEqual(['x']);
  });

  it('gives the permit back after a read and after a failed read', async () => {
    fake.rules = [{ match: 'SELECT fine', rows: [['x']] }];
    await readCatalog(contexts, target(), 'SELECT fine', {}, undefined);
    expect(contexts.inFlight('ch-reads')).toBe(0);
    fake.rules = [{ match: 'SELECT broken', error: 60 }];
    await rejection(readCatalog(contexts, target(), 'SELECT broken', {}, undefined));
    expect(contexts.inFlight('ch-reads')).toBe(0);
  });
});

describe('readDatabases', () => {
  it('hides a name with a NUL byte but keeps its hex', async () => {
    fake.rules = [
      {
        match: 'FROM system.databases',
        rows: [
          ['nu\u0000ll', '6E7500', 'Atomic', ''],
          ['fine', '66696E65', 'Atomic', '']
        ]
      }
    ];
    const rows = await readDatabases(
      contexts,
      target(),
      { showSystem: true, afterHex: null, limit: 10 },
      undefined
    );
    expect(rows.map((row) => row.name)).toEqual([null, 'fine']);
    expect(rows[0]?.hex).toBe('6E7500');
  });

  it('reads after the boundary with a strict comparison', async () => {
    fake.databases = [enc.encode('a_db')];
    await readDatabases(
      contexts,
      target(),
      { showSystem: false, afterHex: hexOfName('a'), limit: 5 },
      undefined
    );
    const sent = last();
    expect(sent?.query).toContain('name > unhex({after:String})');
    expect(sent?.query).not.toContain('>=');
    expect(sent?.url.searchParams.get('param_after')).toBe('61');
    expect(sent?.url.searchParams.get('param_first')).toBe('0');
    expect(sent?.url.searchParams.get('param_show')).toBe('0');
  });
});

describe('readObjects', () => {
  const options = { database: 'shop', kinds: ['table', 'view'] as const, after: null, limit: 10 };

  it('leaves out temporary tables and orders by name, then kind', async () => {
    await readObjects(contexts, target(), options, undefined);
    const query = last()?.query ?? '';
    expect(query).toContain('AND is_temporary = 0');
    expect(query).toContain('ORDER BY name, kind LIMIT');
  });

  it('drops a row whose kind is not text', async () => {
    fake.rules = [
      {
        match: 'ORDER BY name, kind LIMIT',
        rows: [
          ['odd', '6F6464', null, 'MergeTree', '', '1', '2'],
          ['ok', '6F6B', 'table', 'MergeTree', '', '1', '2']
        ]
      }
    ];
    const rows = await readObjects(contexts, target(), options, undefined);
    expect(rows.map((row) => row.name)).toEqual(['ok']);
    expect(rows[0]).toMatchObject({ kind: 'table', totalRows: '1', totalBytes: '2' });
  });
});

describe('databaseExists', () => {
  it('is false for a count of 0 and true otherwise', async () => {
    fake.rules = [{ match: 'SELECT count()', rows: [['0']] }];
    expect(await databaseExists(contexts, target(), 'gone', undefined)).toBe(false);
    fake.rules = [{ match: 'SELECT count()', rows: [['1']] }];
    expect(await databaseExists(contexts, target(), 'here', undefined)).toBe(true);
  });
});

describe('cutUtf8', () => {
  it('has a cap of one MiB and does not cut a definition of exactly that size', () => {
    expect(CH_DEFINITION_CAP_BYTES).toBe(1024 * 1024);
    const exact = 'a'.repeat(CH_DEFINITION_CAP_BYTES);
    expect(cutUtf8(exact, CH_DEFINITION_CAP_BYTES)).toEqual({ text: exact, truncated: false });
    const over = cutUtf8(`${exact}b`, CH_DEFINITION_CAP_BYTES);
    expect(over.truncated).toBe(true);
    expect(over.text.length).toBe(CH_DEFINITION_CAP_BYTES);
  });
});

type ObjectLocator = Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;

describe('describeObject', () => {
  const TABLE: ObjectLocator = {
    version: 1,
    providerId: 'clickhouse',
    kind: 'table',
    database: 'shop',
    name: 'orders'
  };
  const DICTIONARY: ObjectLocator = { ...TABLE, kind: 'dictionary', name: 'rates' };

  /** Each value of every row differs, so a read of a wrong column shows. */
  function script(engine: string, comment: string | Uint8Array = 'table comment') {
    fake.rules = [
      {
        match: 'FROM system.tables WHERE database = {db:String} AND name',
        rows: [
          [
            engine,
            `${engine} ORDER BY id`,
            comment,
            'part-key',
            'sort-key',
            'primary-key',
            'sample-key',
            '123',
            '456',
            'CREATE TABLE shop.orders'
          ]
        ]
      },
      {
        match: 'FROM system.columns',
        rows: [
          ['id', 'UInt64', '1', 'DEFAULT', 'expr-1', 'ZSTD(1)', 'id comment', '1', '0', '1', '0'],
          [
            'at',
            'DateTime',
            '2',
            'MATERIALIZED',
            'expr-2',
            'LZ4',
            'at comment',
            '0',
            '1',
            '0',
            '1'
          ],
          ['plain', 'String', '3', '', '', '', '', '0', '0', '0', '0']
        ]
      },
      {
        match: 'system.data_skipping_indices',
        rows: [['idx', 'minmax', 'a + b', '3']]
      },
      { match: 'system.projections', rows: [['proj', 'Normal', 'SELECT 1']] },
      {
        match: 'system.dictionaries',
        rows: [['LOADED', 'FLAT', 'source-text', '77', '88', 'none']]
      }
    ];
  }

  it('shows every field of the object, in its own place', async () => {
    script('MergeTree');
    const details = await describeObject(contexts, target(), TABLE, 99, undefined);
    expect(details).toMatchObject({
      providerId: 'clickhouse',
      kind: 'table',
      observedAt: 99,
      engine: 'MergeTree',
      engineFull: 'MergeTree ORDER BY id',
      comment: 'table comment',
      keys: {
        partition: 'part-key',
        sorting: 'sort-key',
        primary: 'primary-key',
        sampling: 'sample-key'
      },
      totalRows: '123',
      totalBytes: '456',
      definition: { text: 'CREATE TABLE shop.orders', truncated: false }
    });
    expect(details.dictionary).toBeNull();
  });

  it('shows every field of each column, with its key marks', async () => {
    script('MergeTree');
    const { columns } = await describeObject(contexts, target(), TABLE, 1, undefined);
    expect(columns).toEqual([
      {
        name: 'id',
        type: 'UInt64',
        position: 1,
        defaultKind: 'DEFAULT',
        defaultExpression: 'expr-1',
        codec: 'ZSTD(1)',
        comment: 'id comment',
        keys: ['partition', 'primary']
      },
      {
        name: 'at',
        type: 'DateTime',
        position: 2,
        defaultKind: 'MATERIALIZED',
        defaultExpression: 'expr-2',
        codec: 'LZ4',
        comment: 'at comment',
        keys: ['sorting', 'sampling']
      },
      {
        name: 'plain',
        type: 'String',
        position: 3,
        defaultKind: '',
        defaultExpression: '',
        codec: '',
        comment: '',
        keys: []
      }
    ]);
  });

  it('shows the skip indexes and the projections', async () => {
    script('MergeTree');
    const details = await describeObject(contexts, target(), TABLE, 1, undefined);
    expect(details.skipIndexes).toEqual({
      state: 'available',
      rows: [{ name: 'idx', type: 'minmax', expression: 'a + b', granularity: '3' }]
    });
    expect(details.projections).toEqual({
      state: 'available',
      rows: [{ name: 'proj', type: 'Normal', query: 'SELECT 1' }]
    });
  });

  it('shows the state of a dictionary, and only for a dictionary', async () => {
    script('Dictionary');
    const details = await describeObject(contexts, target(), DICTIONARY, 1, undefined);
    expect(details.dictionary).toEqual({
      state: 'available',
      rows: [
        {
          status: 'LOADED',
          layout: 'FLAT',
          source: 'source-text',
          elementCount: '77',
          bytesAllocated: '88',
          lastException: 'none'
        }
      ]
    });
  });

  it('shows the text of a value that is not UTF-8 with replacement characters', async () => {
    script('MergeTree', Uint8Array.of(0x62, 0xff, 0x63));
    const details = await describeObject(contexts, target(), TABLE, 1, undefined);
    expect(details.comment).toBe('b�c');
  });

  it('says the object is missing when its engine gives another kind', async () => {
    script('View');
    const error = await rejection<CatalogParentError>(
      describeObject(contexts, target(), TABLE, 1, undefined)
    );
    expect(error).toBeInstanceOf(CatalogParentError);
    expect(error.code).toBe(new CatalogParentError('missing', 'object').code);
    fake.rules = [{ match: 'FROM system.tables WHERE database = {db:String} AND name', rows: [] }];
    const gone = await rejection(describeObject(contexts, target(), TABLE, 1, undefined));
    expect(gone).toBeInstanceOf(CatalogParentError);
  });
});
