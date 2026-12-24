/**
 * Connections to the demo servers of the other engines, made in a scene's `arrange`.
 *
 * MongoDB scenes use `connectTo` in `arrange.ts`. These four make a PostgreSQL, ClickHouse, Redis
 * or SQLite profile through the same `providerProfiles.create` route the connection dialog calls,
 * and connect it through `providerProfiles.connect`, which is what the sidebar's Connect calls. The
 * logins are the demo servers' own (`.wiki/guides/demo-queries.md`).
 *
 * SQLite has no server. `sqliteDemoFile` writes a new copy of the demo shop into a temp folder for
 * each take, so an edit on camera never changes `demo-data/shop.sqlite`, and the sidecar gets the
 * file through a dialog grant, as the Open dialog gives it in the app.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { Sidecar } from '../appSidecar';
import { writeSqliteDemo } from '../demoSeeds/sqliteDemo';
import { type ArrangeClient, DEMO_DATABASES, DEMO_URI } from './arrange';

/**
 * The MongoDB demo connection, collapsed, beside the engine a scene is about.
 *
 * The sidebar decides whether the workspace has connections from its MongoDB profiles only
 * (`hasConnections` in `features/sidebar/sidebar.controller.ts`), so a workspace with a PostgreSQL
 * profile and nothing else opens on "No Connections Yet". Until that is fixed, each engine scene
 * keeps a MongoDB connection in the tree. A tree of two engines is also what a 2.0 user has.
 */
export async function addMongoNeighbour(trpc: ArrangeClient): Promise<string> {
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: toMongoProfileInput({
      name: 'Production',
      uri: DEMO_URI,
      dbFilterMode: 'allow',
      filteredDatabases: DEMO_DATABASES
    })
  });
  return id;
}

/** The demo servers' logins. `admin` may read and write everything the seed made. */
const SQL_LOGINS = {
  admin: { user: 'monghoul_demo', password: 'monghoul-demo' },
  writer: { user: 'demo_writer', password: 'monghoul-demo-writer' },
  reader: { user: 'demo_reader', password: 'monghoul-demo-reader' }
} as const;

export type DemoLogin = keyof typeof SQL_LOGINS;

type SqlServerOptions = {
  name: string;
  login: DemoLogin;
  /** The database the profile opens. The seed's default when absent. */
  database?: string;
  color?: string;
};

const SECRETS = (password: string) => ({
  password: { action: 'set' as const, value: password, persist: true },
  sshPassword: { action: 'keep' as const }
});

/** The profile fields every engine's create takes and the scenes leave at their defaults. */
const COMMON = { storeResultDocs: null, writeProtection: null, savePassword: true } as const;

async function connect(trpc: ArrangeClient, connectionId: string): Promise<string> {
  // Awaited, as `connectTo` awaits MongoDB's: a take that opens on a spinner opens on nothing.
  await trpc.providerProfiles.connect.mutate({ connectionId });
  return connectionId;
}

/** A profile on the PostgreSQL demo, 127.0.0.1:54099, connected. */
export async function connectPostgresqlDemo(
  trpc: ArrangeClient,
  options: SqlServerOptions
): Promise<string> {
  const login = SQL_LOGINS[options.login];
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: options.name,
      color: options.color ?? null,
      ...COMMON,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: 54099,
        database: options.database ?? 'shop',
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: options.login === 'reader' ? 'read-only' : 'read-write'
      },
      secrets: SECRETS(login.password)
    }
  });
  return connect(trpc, id);
}

/** A profile on the ClickHouse demo, 127.0.0.1:58099 over HTTP, connected. */
export async function connectClickhouseDemo(
  trpc: ArrangeClient,
  options: SqlServerOptions
): Promise<string> {
  const login = SQL_LOGINS[options.login];
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'clickhouse',
      name: options.name,
      color: options.color ?? null,
      ...COMMON,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: 58099,
        database: options.database ?? 'demo',
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: options.login === 'reader' ? 'read-only' : 'read-write'
      },
      secrets: SECRETS(login.password)
    }
  });
  return connect(trpc, id);
}

/** A profile on the Redis demo, 127.0.0.1:56399 as its admin, connected. */
export async function connectRedisDemo(
  trpc: ArrangeClient,
  options: { name: string; color?: string }
): Promise<string> {
  const login = SQL_LOGINS.admin;
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'redis',
      name: options.name,
      color: options.color ?? null,
      ...COMMON,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: 56399,
        database: 0,
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: SECRETS(login.password)
    }
  });
  return connect(trpc, id);
}

/** A new copy of the SQLite demo shop, `shop.sqlite` in a temp folder of its own. */
export function sqliteDemoFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'monghoul-video-sqlite-')), 'shop.sqlite');
  writeSqliteDemo(path);
  return path;
}

/** A read-write profile on a SQLite file, connected. */
export async function connectSqliteFile(
  trpc: ArrangeClient,
  sidecar: Sidecar,
  options: { name: string; path: string; color?: string }
): Promise<string> {
  const grant = await sidecar.grant(options.path, 'read');
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'sqlite',
      name: options.name,
      color: options.color ?? null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant, intent: 'open' }
    }
  });
  return connect(trpc, id);
}
