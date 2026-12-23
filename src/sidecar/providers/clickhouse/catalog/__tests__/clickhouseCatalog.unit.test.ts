import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  clickhouseBrowseSql,
  quoteClickhouseIdentifier
} from '@shared/providers/clickhouse/clickhouseQuote';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import { CatalogTokens } from '@sidecar/providers/catalog/catalogTokens';
import { ClickhouseCatalog } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalog';
import { ClickhouseCatalogCache } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogCache';
import {
  arrayParameter,
  catalogSettings
} from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSql';
import { cutUtf8 } from '@sidecar/providers/clickhouse/catalog/clickhouseDescribe';
import {
  ClickhouseContexts,
  type ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { CatalogRefreshCancelledError } from '@sidecar/providers/providerUnavailable';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The ClickHouse catalog's page logic on a fake server: the parameters and the settings a read
 * sends, Stop of a refresh, and the pure helpers. The SQL itself runs on the fixture
 * (`tests/integration/providers/clickhouse/catalog/clickhouseCatalog.integration.test.ts`).
 */

const requests: URL[] = [];
let hold: Promise<void> | null = null;
let server: ReturnType<typeof Bun.serve>;
let made: ReturnType<typeof createTestDatabase>;

const HEAD = '["name", "hex", "engine", "comment"]\n["String", "String", "String", "String"]\n';
const enc = new TextEncoder();
const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex').toUpperCase();

/** The databases the fake server lists, as name bytes; each case sets its own. */
let databases: Uint8Array[] = [enc.encode('a_db'), enc.encode('b_db')];
/** How the fake server answers a read: rows, a settings constraint, or a proxy's page. */
let mode: 'rows' | 'constraint' | 'proxy' = 'rows';

/** The databases after the read's boundary, up to its limit, as the server's rows. */
function databaseRows(url: URL): Uint8Array {
  const first = url.searchParams.get('param_first') === '1';
  const after = url.searchParams.get('param_after') ?? '';
  const limit = Number(url.searchParams.get('param_limit') ?? '1000');
  // The server's order: the names' bytes.
  const rows = [...databases]
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .filter((name) => first || hexOf(name) > after)
    .slice(0, limit)
    .map((name) => [
      ...enc.encode('["'),
      ...name,
      ...enc.encode(`", "${hexOf(name)}", "Atomic", ""]\n`)
    ]);
  return new Uint8Array([...enc.encode(HEAD), ...rows.flat()]);
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const query = await request.text();
      if (query.includes("getSetting('readonly')")) return new Response('0\n');
      requests.push(url);
      if (hold) await hold;
      if (mode === 'constraint' && url.searchParams.has('max_execution_time')) {
        return new Response(
          'Code: 452. DB::Exception: Setting max_execution_time should not be changed. (SETTING_CONSTRAINT_VIOLATION)',
          { status: 500, headers: { 'X-ClickHouse-Exception-Code': '452' } }
        );
      }
      if (mode === 'proxy') {
        const key = request.headers.get('X-ClickHouse-Key') ?? '';
        return new Response(`<html>bad gateway; key=${key}</html>`, { status: 502 });
      }
      if (query.includes('FROM system.databases')) return new Response(databaseRows(url));
      return new Response(`${HEAD}`);
    }
  });
  made = createTestDatabase('ch-catalog-unit');
  made.sqlite
    .query(
      "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('ch-1', 'clickhouse', 2, 1, '{}', 'CH', NULL, 0, 0)"
    )
    .run();
});
afterAll(() => {
  server.stop(true);
  made.sqlite.close();
  cleanupTestDatabase(made.path);
});

function target(): ClickhouseTarget {
  return {
    connectionId: 'ch-1',
    revision: 2,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: server.port as number,
      database: 'a_db',
      username: 'u',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 45_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    password: 'secret-pw',
    sshPassword: undefined
  };
}

function catalog(operationsModel = new OperationsModel()) {
  const cache = new ClickhouseCatalogCache(made.db);
  return {
    cache,
    operationsModel,
    catalog: new ClickhouseCatalog({
      contexts: new ClickhouseContexts({} as SSHTunnel),
      targetOf: async () => target(),
      revisionOf: async () => 2,
      tokens: new CatalogTokens(),
      cache,
      operationsModel,
      broadcast: () => {}
    })
  };
}

const ROOT = {
  connectionId: 'ch-1',
  providerId: 'clickhouse' as const,
  parent: null,
  pageSize: 1,
  refresh: true,
  showSystem: false
};

describe('ClickhouseCatalog', () => {
  it('sends every value as a parameter, with readonly = 2 and the time limit', async () => {
    requests.length = 0;
    const { catalog: c } = catalog();
    const page = await c.listChildren(ROOT);
    expect(page.items.map((item) => item.name)).toEqual(['a_db']);
    expect(page.items[0]?.metadata).toEqual({
      kind: 'database',
      engine: 'Atomic',
      comment: '',
      system: false
    });
    const url = requests.at(-1);
    expect(url?.searchParams.get('readonly')).toBe('2');
    expect(url?.searchParams.get('max_execution_time')).toBe('30');
    expect(url?.searchParams.get('param_own')).toBe('a_db');
    expect(url?.searchParams.get('param_show')).toBe('0');
    expect(url?.searchParams.get('param_limit')).toBe('2');
    expect(url?.searchParams.get('format_display_secrets_in_show_and_select')).toBe('0');
    expect(url?.searchParams.get('param_system')).toBe(
      "['system','INFORMATION_SCHEMA','information_schema']"
    );
    // The next page reads after the last name.
    const next = await c.listChildren({ ...ROOT, nextToken: page.nextToken ?? '' });
    // The boundary is the last name's bytes, as hex.
    expect(requests.at(-1)?.searchParams.get('param_after')).toBe('615F6462');
    expect(requests.at(-1)?.searchParams.get('param_first')).toBe('0');
    expect(next.providerId).toBe('clickhouse');
  });

  it('a Stop of the refresh ends it: the list is stale and nothing is written', async () => {
    const { catalog: c, cache, operationsModel } = catalog();
    let release: () => void = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    try {
      const scope = {
        connectionId: 'ch-1',
        parentKey: 'root',
        kinds: ['database'],
        showSystem: true
      };
      const before = cache.readPage(scope, 2, null, 10).length;
      const running = c.listChildren({ ...ROOT, showSystem: true, pageSize: 50 });
      for (let i = 0; i < 50 && operationsModel.stopByConnectionId('ch-1') === 0; i++) {
        await Bun.sleep(10);
      }
      const error = await rejection(running);
      expect(error).toBeInstanceOf(CatalogRefreshCancelledError);
      expect(cache.stateOf(scope, 2).coverage).toBe('stale');
      // The stopped listing wrote no row: the scope holds what the first case's pages wrote.
      expect(cache.readPage(scope, 2, null, 10).length).toBe(before);
    } finally {
      hold = null;
      release();
    }
  });
});

describe('the catalog helpers', () => {
  it('quotes an array parameter, and a user with readonly = 1 sends no setting', () => {
    expect(arrayParameter(["it's", 'a\\b'])).toBe("['it\\'s','a\\\\b']");
    expect(catalogSettings({ userReadonly: 1 }, 45_000)).toEqual({});
    expect(catalogSettings({ userReadonly: 0 }, 5_500)).toEqual({
      readonly: 2,
      max_execution_time: 6,
      // The time limit throws, also where a profile says break.
      timeout_overflow_mode: 'throw',
      format_display_secrets_in_show_and_select: 0
    });
  });

  it('quotes an identifier in backticks and builds Browse', () => {
    expect(quoteClickhouseIdentifier('odd.name é')).toBe('`odd.name é`');
    expect(quoteClickhouseIdentifier('a`b\\c')).toBe('`a\\`b\\\\c`');
    expect(
      clickhouseBrowseSql({
        version: 1,
        providerId: 'clickhouse',
        kind: 'view',
        database: 'd',
        name: 'v'
      })
    ).toBe('SELECT * FROM `d`.`v` LIMIT 100');
  });

  it('cuts a definition at the byte bound, never inside a character', () => {
    expect(cutUtf8('abc', 3)).toEqual({ text: 'abc', truncated: false });
    expect(cutUtf8('abcd', 3)).toEqual({ text: 'abc', truncated: true });
    // `é` is two bytes: a cut after its first byte keeps the text before it.
    expect(cutUtf8('aé', 2)).toEqual({ text: 'a', truncated: true });
    expect(cutUtf8('aéb', 3)).toEqual({ text: 'aé', truncated: true });
  });
});

describe('names that are not UTF-8, a settings constraint and an answer from another server', () => {
  const NAMES = ['a_db', 'BAD', 'c_db', 'd_db', 'e_db'];
  // `b` and a byte that is not UTF-8: it sorts between `a_db` and `c_db`.
  const bytesOf = (name: string) => (name === 'BAD' ? Uint8Array.of(0x62, 0xff) : enc.encode(name));

  async function listAll(pageSize: number) {
    const { catalog: c } = catalog();
    const pages = [];
    let nextToken: string | undefined;
    for (;;) {
      const page = await c.listChildren({
        ...ROOT,
        pageSize,
        showSystem: true,
        ...(nextToken ? { nextToken } : {})
      });
      pages.push(page);
      if (!page.nextToken) return pages;
      nextToken = page.nextToken;
    }
  }

  it('a name that is not UTF-8 never ends a page: the listing reads on and is whole', async () => {
    databases = NAMES.map(bytesOf);
    try {
      const pages = await listAll(2);
      expect(pages.map((page) => page.items.map((item) => item.name))).toEqual([
        ['a_db', 'c_db'],
        ['d_db', 'e_db']
      ]);
      expect(pages.at(-1)?.complete).toBe(true);
      // A page of names it cannot show only: the listing reads past them.
      databases = [
        Uint8Array.of(0xff),
        Uint8Array.of(0xfe),
        Uint8Array.of(0xfe, 0x01),
        enc.encode('z_db')
      ].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      const only = await listAll(2);
      expect(only.flatMap((page) => page.items.map((item) => item.name))).toEqual(['z_db']);
    } finally {
      databases = [enc.encode('a_db'), enc.encode('b_db')];
    }
  });

  it('a settings constraint reads the catalog again with no setting', async () => {
    mode = 'constraint';
    requests.length = 0;
    try {
      const { catalog: c } = catalog();
      const page = await c.listChildren({ ...ROOT, pageSize: 50, showSystem: true });
      expect(page.items.map((item) => item.name)).toEqual(['a_db', 'b_db']);
      expect(requests.at(-1)?.searchParams.has('readonly')).toBe(false);
    } finally {
      mode = 'rows';
    }
  });

  it("an answer that is not ClickHouse's never shows the password", async () => {
    mode = 'proxy';
    try {
      const { catalog: c } = catalog();
      const error = await rejection<Error>(
        c.listChildren({ ...ROOT, pageSize: 50, showSystem: true })
      );
      expect(error.message).toContain('bad gateway; key=[hidden]');
      expect(error.message).not.toContain(target().password ?? 'p');
    } finally {
      mode = 'rows';
    }
  });
});
