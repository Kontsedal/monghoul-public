import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { restrictDatabaseStore } from '../filePermissions';
import { reportStoreMigrating } from '../hostLines';
import { logger } from '../logger';
import { appPaths, userDataIsFromEnv } from '../paths';
import { APP_VERSION } from '../version';
import { ensureDefaultWorkspace } from './defaultWorkspace';
import { STAGES } from './migrationStages';
import { reclaimDiskSpace, WAL_SIZE_LIMIT_BYTES } from './reclaimDiskSpace';
import * as schema from './schema';
import { prepareStore } from './storeStartup';
import { upgradeStore } from './storeUpgrade';

export type DrizzleDB = ReturnType<typeof drizzle<typeof schema>>;
/** The handle a synchronous `DrizzleDB.transaction` callback receives. */
export type DrizzleTransaction = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

export class AppDatabase {
  private static instance: AppDatabase | null = null;
  private sqlite: Database;
  private db: DrizzleDB;

  private constructor() {
    const userDataPath = appPaths.userData;

    // Whether THIS call made the directory, which is the only ownership proof a data directory
    // out of `MONGHOUL_DATA_DIR` has. Normally `ensureAppDirectories` got there first and this is
    // false; on a standalone sidecar launch it is the one that creates it.
    const createdDataDir = !fs.existsSync(userDataPath);
    if (createdDataDir) {
      fs.mkdirSync(userDataPath, { recursive: true });
    }

    // Inspect before anything changes a store: choose `monghoul-v2.db`, copy a supported
    // `monghoul.db` into it, or build a fresh one. A store this binary cannot upgrade stops here
    // with a `StoreStartupError`, before any write.
    // Each slow step writes a `STORE_MIGRATING` line first, so the renderer keeps waiting while
    // it blocks the process.
    const plan = prepareStore(userDataPath, {
      stages: STAGES,
      appVersion: APP_VERSION,
      onProgress: reportStoreMigrating
    });
    const dbPath = plan.dbPath;

    // `details` names what inspection kept and counted; the first ledger row holds it too.
    logger.info(
      { dbPath, store: plan.kind, format: plan.detectedFormat, details: plan.runDetails },
      'Opening database'
    );
    this.sqlite = new Database(dbPath);
    this.sqlite.exec('PRAGMA journal_mode = WAL;');
    // After the WAL pragma, so the `-wal` and `-shm` files exist to be restricted. The WAL holds
    // committed pages that have not been checkpointed, so a secret written this session is
    // readable out of it. `restrictDatabaseStore` covers those, the database and the directory.
    const restriction = restrictDatabaseStore(dbPath, userDataPath, {
      fromEnv: userDataIsFromEnv,
      created: createdDataDir
    });
    if (restriction.failed.length > 0) {
      logger.warn({ paths: restriction.failed }, 'Could not restrict database file permissions');
    }
    if (restriction.declined !== null) {
      /**
       * Not a warning: the ordinary outcome. The sidecar cannot tell the host's app data directory
       * from one a user pointed `MONGHOUL_DATA_DIR` at, so it chmods neither; the host restricts
       * its own before spawning, and a shared directory is not the app's to narrow. The database
       * files are restricted either way. `debug`, because it happens on every launch.
       */
      logger.debug(
        { path: restriction.declined },
        'Left the data directory permissions alone: this app cannot prove the directory is its own'
      );
    }
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this.sqlite.exec('PRAGMA busy_timeout = 5000;');
    this.sqlite.exec(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);

    this.db = drizzle(this.sqlite, { schema });

    // Each pending stage runs with its ledger row, after the backup of a v2 store; a second start
    // applies nothing. A failure stops startup with a `StoreStartupError`.
    upgradeStore(this.sqlite, {
      stages: STAGES,
      appVersion: APP_VERSION,
      dataDir: userDataPath,
      plan,
      onProgress: reportStoreMigrating
    });
    const panelId = ensureDefaultWorkspace(this.sqlite);
    if (panelId !== null) logger.info({ panelId }, 'Created default workspace');
    // After the migrations, not before: a `DROP COLUMN` frees pages of its own.
    reclaimDiskSpace(this.sqlite, dbPath, reportStoreMigrating);
    logger.info('Database initialized');
  }

  public static getInstance(): AppDatabase {
    if (!AppDatabase.instance) {
      AppDatabase.instance = new AppDatabase();
    }
    return AppDatabase.instance;
  }

  public getDb(): DrizzleDB {
    return this.db;
  }

  public getSqlite(): Database {
    return this.sqlite;
  }

  public close(): void {
    this.sqlite.close();
    AppDatabase.instance = null;
  }
}
