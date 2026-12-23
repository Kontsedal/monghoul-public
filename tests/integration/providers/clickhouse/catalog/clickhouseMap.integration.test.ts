import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { clickhouseComparesNatively } from '@sidecar/databaseMap/sql/clickhouseMap';
import { readCatalogTable } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSql';
import {
  checkClickhouseMapLine,
  readClickhouseMapRow
} from '@sidecar/providers/clickhouse/catalog/clickhouseMapCatalog';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import {
  type ClickhouseEndpoint,
  readText,
  sendChecked
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The Database Map of a ClickHouse database on the fixture: the tables, views and materialized
 * views of the database with no dictionary, no declared line, the Likely line `events.user_id` to
 * `users.id`, a Scan that checks it with bounded reads, and the row a link names. Run with
 * `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-map-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer, user: ChFixtureUser = 'reader'): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-map-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS[server].port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS[user].user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const lineFrom = (map: DatabaseMap, at: string) =>
  map.relationships.find((line) => `${line.source.collection}.${line.source.path}` === at);

describe.skipIf(!up)('the ClickHouse Database Map', () => {
  for (const server of Object.keys(CH_SERVERS) as ChFixtureServer[]) {
    it(`${server}: the nodes, the Likely line, a Scan and the row a link names`, async () => {
      const connectionId = await profile(server);
      const target = { connectionId, dbName: CH_FIXTURE_DATABASE };
      const map = await app.caller.databaseMap.get(target);
      expect(map.providerId).toBe('clickhouse');
      const kinds = new Map(map.collections.map((node) => [node.name, node.kind]));
      expect(kinds.get('events')).toBe('table');
      expect(kinds.get('users')).toBe('table');
      expect(kinds.get('big_buyers')).toBe('view');
      expect(kinds.get('daily_counts_mv')).toBe('materialized-view');
      // A dictionary is no node.
      expect(kinds.has('user_names')).toBe(false);
      expect(map.collections.find((node) => node.name === 'users')?.relation).toEqual({
        schema: CH_FIXTURE_DATABASE,
        name: 'users'
      });
      expect(map.relationships.some((line) => line.origin === 'catalog')).toBe(false);
      // The plan's checks: `unsorted` is a MergeTree with ORDER BY tuple(); the reader may not read
      // the skip indexes, so that check is a gap.
      expect(map.findings.map((finding) => finding.id)).toContain('no-sorting-key:unsorted');
      expect(map.scan?.gaps).toContainEqual(
        expect.objectContaining({ kind: 'unauthorized', command: 'system.data_skipping_indices' })
      );
      expect(lineFrom(map, 'events.user_id')).toMatchObject({
        tier: 'likely',
        target: { collection: 'users', path: 'id' },
        evidence: { valuesUnknown: 'not-checked' }
      });

      await app.caller.databaseMap.startScan({ ...target, sampleSize: 100 });
      let after = map;
      for (let i = 0; i < 100; i++) {
        after = await app.caller.databaseMap.get(target);
        if (
          after.scan?.status !== 'running' &&
          lineFrom(after, 'events.user_id')?.evidence?.values
        ) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // Every checked value is a user, but no key is unique, so the line stays Likely.
      expect(lineFrom(after, 'events.user_id')).toMatchObject({
        tier: 'likely',
        evidence: {
          values: { tested: 30, matched: 30 },
          presence: { documents: 1000, sampled: 1000 }
        }
      });

      const key = { ...target, collection: 'users', path: 'id', columns: ['id'] };
      const found = await app.caller.databaseMap.followReference({ ...key, value: '7' });
      expect(found.document).toEqual({ id: 7, name: 'user 7', version: 1 });
      // A value that is not a UInt64 names no row.
      const none = await app.caller.databaseMap.followReference({ ...key, value: 'abc' });
      expect(none.document).toBeNull();
    });
  }

  for (const server of Object.keys(CH_SERVERS) as ChFixtureServer[]) {
    it(`${server}: Add Relationship checks the values, is never Verified, and can be removed`, async () => {
      const connectionId = await profile(server);
      const target = { connectionId, dbName: CH_FIXTURE_DATABASE };
      await app.caller.databaseMap.get(target);
      // A line to a view: its values are read through the view (review: view sources).
      const added = await app.caller.databaseMap.addRelationship({
        ...target,
        source: { collection: 'events', path: 'user_id' },
        target: { collection: 'big_buyers', path: 'user_id' }
      });
      expect(added).toMatchObject({ verdict: 'confirmed', evidence: { noUniqueKey: true } });
      expect(added.tier).not.toBe('verified');
      expect(added.evidence?.values?.tested).toBeGreaterThan(0);
      const map = await app.caller.databaseMap.get(target);
      expect(map.relationships.some((line) => line.id === added.id)).toBe(true);
      await app.caller.databaseMap.removeRelationship({ ...target, relationshipId: added.id });
      const after = await app.caller.databaseMap.get(target);
      expect(after.relationships.some((line) => line.id === added.id)).toBe(false);
    });
  }

  it('a line stored as Verified before the rule shows as Likely and links nothing', async () => {
    const connectionId = await profile('ch268');
    const target = { connectionId, dbName: CH_FIXTURE_DATABASE };
    await app.caller.databaseMap.get(target);
    // A line as an earlier build stored it: Verified, with no mark of the engine's rule.
    app.sqlite
      .query(
        "UPDATE database_map_relationships SET tier = 'verified', score = 90, evidence = json_remove(evidence, '$.noUniqueKey') WHERE source_collection = 'events' AND source_path = 'user_id'"
      )
      .run();
    const map = await app.caller.databaseMap.get(target);
    expect(lineFrom(map, 'events.user_id')).toMatchObject({
      tier: 'likely',
      evidence: { noUniqueKey: true }
    });
    const hint = (await app.caller.databaseMap.getHints(target)).relationships.find(
      (h) => h.source.collection === 'events' && h.source.path === 'user_id'
    );
    expect(hint?.shown).toBe('likely');
  });

  it('a peek has the bounds of a check; a user who cannot set them gets no peek', async () => {
    const reader = await profile('ch268');
    const key = {
      dbName: CH_FIXTURE_DATABASE,
      collection: 'users',
      path: 'id',
      columns: ['id'],
      value: '7'
    };
    await app.caller.databaseMap.get({ connectionId: reader, dbName: CH_FIXTURE_DATABASE });
    const line = lineFrom(
      await app.caller.databaseMap.get({ connectionId: reader, dbName: CH_FIXTURE_DATABASE }),
      'events.user_id'
    );
    if (!line) throw new Error('no line');
    await app.caller.databaseMap.setVerdict({
      connectionId: reader,
      dbName: CH_FIXTURE_DATABASE,
      relationshipId: line.id,
      verdict: 'confirmed'
    });
    const found = await app.caller.databaseMap.followReference({ connectionId: reader, ...key });
    expect(found.document).toMatchObject({ id: 7 });
    const readonly = await profile('ch268', 'readonly');
    const target = { connectionId: readonly, dbName: CH_FIXTURE_DATABASE };
    const roLine = lineFrom(await app.caller.databaseMap.get(target), 'events.user_id');
    if (!roLine) throw new Error('no line');
    await app.caller.databaseMap.setVerdict({
      ...target,
      relationshipId: roLine.id,
      verdict: 'confirmed'
    });
    const refused = await rejection(
      app.caller.databaseMap.followReference({ connectionId: readonly, ...key })
    );
    expect((refused as Error).message).toBe(
      'This login cannot set a time or row limit, so Monghoul does not read the row it points to.'
    );
  });

  it('a user with readonly = 1 reads the map, but a Scan reads no values', async () => {
    const connectionId = await profile('ch268', 'readonly');
    const target = { connectionId, dbName: CH_FIXTURE_DATABASE };
    const map = await app.caller.databaseMap.get(target);
    expect(lineFrom(map, 'events.user_id')).toMatchObject({ tier: 'likely' });
    // The user can set no time or row limit, so no check runs: one gap says so.
    await app.caller.databaseMap.startScan({ ...target, sampleSize: 100 });
    let after = map;
    for (let i = 0; i < 100; i++) {
      after = await app.caller.databaseMap.get(target);
      if (after.scan?.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(after.scan?.status).toBe('finished');
    expect(lineFrom(after, 'events.user_id')).toMatchObject({
      tier: 'likely',
      evidence: { valuesUnknown: 'not-checked', noUniqueKey: true }
    });
    expect(lineFrom(after, 'events.user_id')?.evidence?.values).toBeUndefined();
    const gaps = (after.scan?.gaps ?? []).filter((gap) =>
      gap.message.includes('time or row limit')
    );
    expect(gaps).toEqual([
      {
        kind: 'fields',
        message: 'This login cannot set a time or row limit, so the Scan does not read the values.'
      }
    ]);
  });
});

function endpointOf(server: ChFixtureServer, user: ChFixtureUser): ClickhouseEndpoint {
  return {
    protocol: 'http',
    dialHost: host,
    port: CH_SERVERS[server].port,
    identityHost: host,
    username: CH_FIXTURE_USERS[user].user,
    password: CH_FIXTURE_USERS[user].password,
    caPem: null,
    connectTimeoutMs: 5000
  };
}

/** A lease of the user's endpoint with no permit pool, for one map read. */
function contextsOf(server: ChFixtureServer, user: ChFixtureUser) {
  return {
    lease: async (_target: ClickhouseTarget, signal?: AbortSignal) =>
      ({
        endpoint: endpointOf(server, user),
        userReadonly: user === 'readonly' ? 1 : 0,
        settings: {},
        signal: signal ?? new AbortController().signal,
        lifecycle: new AbortController().signal,
        generation: {},
        release() {}
      }) as ClickhouseLease
  };
}

const TARGET = { config: { queryTimeoutMs: 30_000 } } as ClickhouseTarget;

/** How many queries of this ID the server runs now, read as the admin. */
async function running(server: ChFixtureServer, queryId: string): Promise<number> {
  const answer = await sendChecked(endpointOf(server, 'admin'), {
    query: 'SELECT count() FROM system.processes WHERE query_id = {id:String}',
    settings: { param_id: queryId }
  });
  return Number((await readText(answer.body)).trim());
}

async function until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return check();
}

describe.skipIf(!up)("the map's reads on the server", () => {
  for (const server of Object.keys(CH_SERVERS) as ChFixtureServer[]) {
    it(`${server}: a Stop ends the map's query on the server, not only the request`, async () => {
      const queryId = `map-stop-${server}-${Math.random().toString(36).slice(2, 8)}`;
      const stop = new AbortController();
      const read = readCatalogTable(
        contextsOf(server, 'reader'),
        TARGET,
        'SELECT sum(number) FROM numbers(1000000000000)',
        {},
        stop.signal,
        { queryId }
      );
      const outcome = read.then(
        () => 'done',
        () => 'stopped'
      );
      expect(await until(async () => (await running(server, queryId)) === 1, 5000)).toBe(true);
      stop.abort();
      expect(await outcome).toBe('stopped');
      expect(await until(async () => (await running(server, queryId)) === 0, 3000)).toBe(true);
    });

    it(`${server}: a value that does not parse as the key's type names no row, in each family`, async () => {
      for (const column of ['uid', 'day', 'day32', 'at', 'at64', 'ip4', 'ip6', 'u64', 'id']) {
        for (const value of ['bad', '-1', '9'.repeat(80)]) {
          const read = await readClickhouseMapRow(contextsOf(server, 'reader'), TARGET, {
            relation: { schema: CH_FIXTURE_DATABASE, name: 'value_types' },
            columns: [column],
            values: [value]
          });
          expect({ column, value: value.slice(0, 5), row: read.row }).toEqual({
            column,
            value: value.slice(0, 5),
            row: null
          });
        }
      }
    });
  }

  for (const server of Object.keys(CH_SERVERS) as ChFixtureServer[]) {
    it(`${server}: a peek shows bytes as the bytes cell; a check never counts -1 as a UInt64`, async () => {
      const admin = (query: string) =>
        sendChecked(endpointOf(server, 'admin'), { query }).then((answer) => readText(answer.body));
      // Tables of this test's own name: other suites use the fixture at the same time.
      const name = `map_b4_${Math.random().toString(36).slice(2, 8)}`;
      const keys = `${CH_FIXTURE_DATABASE}.${name}_keys`;
      const refs = `${CH_FIXTURE_DATABASE}.${name}_refs`;
      await admin(`CREATE TABLE ${keys} (id UInt64, blob String) ENGINE = MergeTree ORDER BY id`);
      await admin(`CREATE TABLE ${refs} (ref Int64) ENGINE = MergeTree ORDER BY tuple()`);
      try {
        await admin(
          `INSERT INTO ${keys} VALUES (18446744073709551615, 'top'), (5, unhex('ff41')), (6, 'plain')`
        );
        await admin(`INSERT INTO ${refs} VALUES (-1), (5), (-9)`);
        const read = (value: string) =>
          readClickhouseMapRow(contextsOf(server, 'reader'), TARGET, {
            relation: { schema: CH_FIXTURE_DATABASE, name: `${name}_keys` },
            columns: ['id'],
            values: [value]
          });
        const bytes = await read('5');
        expect(bytes.row).toEqual(['5', { kind: 'bytes', hex: 'ff41', originalBytes: 2 }]);
        expect((await read('6')).row).toEqual(['6', 'plain']);

        // The server's IN converts the Int64 values to UInt64 exactly: -1 is no 18446744073709551615.
        const counts = await checkClickhouseMapLine(
          contextsOf(server, 'reader'),
          TARGET,
          {
            source: { schema: CH_FIXTURE_DATABASE, name: `${name}_refs` },
            column: 'ref',
            target: { schema: CH_FIXTURE_DATABASE, name: `${name}_keys` },
            targetColumn: 'id',
            sameFamily: clickhouseComparesNatively('Int64', 'UInt64')
          },
          { rows: 100, values: 100 }
        );
        expect(counts).toEqual({ sampled: 3, present: 3, tested: 3, matched: 1 });
      } finally {
        await admin(`DROP TABLE IF EXISTS ${keys}`);
        await admin(`DROP TABLE IF EXISTS ${refs}`);
      }
    });
  }

  it('a Stop of a user who may not stop a query still ends the read at once', async () => {
    const stop = new AbortController();
    const started = Date.now();
    const read = readCatalogTable(
      contextsOf('ch268', 'readonly'),
      TARGET,
      'SELECT sleep(2)',
      {},
      stop.signal,
      { queryId: `map-stop-ro-${Math.random().toString(36).slice(2, 8)}` }
    ).then(
      () => 'done',
      () => 'stopped'
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop.abort();
    expect(await read).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe.skipIf(!up)('lookups of a ClickHouse result', () => {
  for (const server of Object.keys(CH_SERVERS) as ChFixtureServer[]) {
    it(`${server}: a plain read names its columns; a confirmed line links and reads the row`, async () => {
      const connectionId = await profile(server);
      const target = { connectionId, dbName: CH_FIXTURE_DATABASE };
      const map = await app.caller.databaseMap.get(target);
      const line = lineFrom(map, 'events.user_id');
      if (!line) throw new Error('no Likely line');
      const tab = await app.caller.providerTabs.create({
        connectionId,
        browse: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'table',
          database: CH_FIXTURE_DATABASE,
          name: 'events'
        }
      });
      const run = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: `ch-lookup-${server}`
      });
      expect(run.status).toBe('success');
      const sources = await app.caller.providerTabs.resultSources({
        tabId: tab.id,
        operationId: `ch-lookup-${server}`
      });
      expect(Object.values(sources)).toContainEqual({ collection: 'events', column: 'user_id' });

      // A Likely line offers Confirm and links nothing; a confirmed one links.
      const shown = async () =>
        (await app.caller.databaseMap.getHints(target)).relationships.find((h) => h.id === line.id)
          ?.shown;
      expect(await shown()).toBe('likely');
      await app.caller.databaseMap.setVerdict({
        ...target,
        relationshipId: line.id,
        verdict: 'confirmed'
      });
      expect(await shown()).toBe('confirmed');
      const found = await app.caller.databaseMap.followReference({
        ...target,
        collection: 'users',
        path: 'id',
        columns: ['id'],
        value: '7'
      });
      expect(found.document).toMatchObject({ id: 7, name: 'user 7' });

      // An edit of the text makes the result an earlier one: no sources.
      const saved = await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        request: { ...tab.request, text: 'SELECT user_id AS id FROM events' }
      });
      expect(
        await app.caller.providerTabs.resultSources({
          tabId: tab.id,
          operationId: `ch-lookup-${server}`
        })
      ).toEqual({});

      // The sources come from the statement that ran, not the whole text.
      const inner = `SELECT id FROM ${CH_FIXTURE_DATABASE}.value_types LIMIT 1`;
      const text = `SELECT id FROM ${CH_FIXTURE_DATABASE}.users WHERE id IN (${inner}) LIMIT 1`;
      const again = await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: saved.requestRevision,
        request: { ...tab.request, text }
      });
      const start = text.indexOf(inner);
      const selected = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: again.requestRevision,
        selectionStart: start,
        selectionEnd: start + inner.length,
        cursorOffset: start,
        operationId: `ch-lookup-inner-${server}`
      });
      expect(selected.status).toBe('success');
      expect(
        await app.caller.providerTabs.resultSources({
          tabId: tab.id,
          operationId: `ch-lookup-inner-${server}`
        })
      ).toEqual({ c0: { collection: 'value_types', column: 'id' } });
      // An Explain's result is the plan: it names no source.
      const explained = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: again.requestRevision,
        selectionStart: start,
        selectionEnd: start + inner.length,
        cursorOffset: start,
        explain: true,
        operationId: `ch-lookup-explain-${server}`
      });
      expect(explained.status).toBe('success');
      expect(
        await app.caller.providerTabs.resultSources({
          tabId: tab.id,
          operationId: `ch-lookup-explain-${server}`
        })
      ).toEqual({});
    });
  }
});
