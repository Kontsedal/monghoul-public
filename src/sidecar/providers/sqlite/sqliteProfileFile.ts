/**
 * The file of a SQLite profile, as the providerProfiles routes take it.
 *
 * The renderer never sends a path. Open file sends a `read` grant and New file a `write` grant; the
 * route redeems it here, once, and stores the path. A restart drops every grant, so the stored path
 * is the profile's own from then on, and only a new grant changes it. A `write` grant is single use,
 * so a Test does not redeem it: a new file is made only when the profile is saved.
 */
import { rmSync } from 'node:fs';
import type { SecretUpdate } from '@shared/providers/providerTypes';
import type { SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import type {
  SqliteProfileInput,
  SqliteProfileRequest
} from '@shared/providers/sqlite/sqliteProfile';
import { TRPCError } from '@trpc/server';
import { type GrantRedeemer, redeemGrant } from '../../dataTransfer/grantedPaths';
import { openSqliteFile } from './host/sqliteTest';

/** A save that names no file for a new profile. */
export const SQLITE_FILE_REQUIRED = 'Choose a SQLite file, or create a new one.';

const KEEP: SecretUpdate = { action: 'keep' };

/** The saved input of a request whose file is `path`. Pure. */
function sqliteSavedInput(request: SqliteProfileRequest, path: string): SqliteProfileInput {
  const config: SqliteConfig = { ...request.config, path };
  return {
    providerId: 'sqlite',
    name: request.name,
    color: request.color,
    storeResultDocs: request.storeResultDocs,
    writeProtection: request.writeProtection,
    // A file has no password: nothing to save, nothing typed for the session.
    savePassword: false,
    config,
    secrets: { password: KEEP, sshPassword: KEEP }
  };
}

/**
 * The path a save stores: the redeemed grant's, after the file is opened as the save asks (a new
 * file made, an existing one checked to be a database); else the saved profile's path, when the
 * request keeps its file. Throws BAD_REQUEST for no file at all and for a refused open.
 */
async function sqliteSavePath(
  request: SqliteProfileRequest,
  grants: GrantRedeemer,
  savedPath: string | null
): Promise<string> {
  if (request.file === null) {
    if (savedPath === null)
      throw new TRPCError({ code: 'BAD_REQUEST', message: SQLITE_FILE_REQUIRED });
    return savedPath;
  }
  const { grant, intent } = request.file;
  const path = redeemGrant(grants, grant, intent === 'create' ? 'write' : 'read');
  const mode = intent === 'create' ? 'create' : request.config.accessMode;
  await openSqliteFile(path, mode).catch((error: unknown) => {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: error instanceof Error ? error.message : String(error),
      cause: error
    });
  });
  return path;
}

/** A SQLite save the profile service runs after its checks. */
export interface SqliteSave {
  name: string;
  /** Redeems the grant, opens or makes the file, and gives the saved input. */
  prepare(): Promise<SqliteProfileInput>;
  /** Removes the new file this save made, after the write failed; it never throws. */
  undo(): void;
}

/**
 * The save of `request`. The service checks the name and the revision before `prepare`,
 * so a refused save spends no grant and makes no file.
 */
export function sqliteSave(
  request: SqliteProfileRequest,
  grants: GrantRedeemer,
  savedPath: string | null
): SqliteSave {
  let made: string | null = null;
  return {
    name: request.name,
    prepare: async () => {
      const path = await sqliteSavePath(request, grants, savedPath);
      if (request.file?.intent === 'create') made = path;
      return sqliteSavedInput(request, path);
    },
    undo: () => {
      if (made === null) return;
      try {
        rmSync(made, { force: true });
      } catch {
        // The file stays; the next New file of the path says that a file is there.
      }
      made = null;
    }
  };
}

/**
 * The path a Test opens, or `null` for a new file, which the save makes: a `write` grant is single
 * use, so a Test leaves it for the save. Throws BAD_REQUEST for no file at all.
 */
export function sqliteTestPath(
  request: SqliteProfileRequest,
  grants: GrantRedeemer,
  savedPath: string | null
): string | null {
  if (request.file === null) {
    if (savedPath === null)
      throw new TRPCError({ code: 'BAD_REQUEST', message: SQLITE_FILE_REQUIRED });
    return savedPath;
  }
  if (request.file.intent === 'create') return null;
  return redeemGrant(grants, request.file.grant, 'read');
}
