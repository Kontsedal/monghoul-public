/**
 * The MONGODB-OIDC sign-in kept between starts: the refresh token, encrypted like a saved password,
 * plus the issuer, client id, username hint and redirect URI (never the access token or its
 * expiry). It lives in `kv` under `oidc.signIn:<profileId>`, not `auth_config`, because the
 * provider may rotate the token on every refresh, and that write must not raise `config_revision`,
 * race a profile save or fire profile events; profile reads never see it. The envelope is
 * `SecretsContext.encrypt` with AAD `kv.value.oidcRefreshToken.<profileId>`, so it opens for no
 * other profile; in `degraded` nothing is written, and an unreadable row counts as absent and is
 * removed once the launch can write. Each write and read is one synchronous transaction with a read
 * of the profile row: a profile that is gone, not MongoDB, not on OIDC browser sign-in, or without
 * "Stay signed in" gets nothing written and its row removed, so a refresh finishing after a delete
 * cannot restore it. The token never reaches a log or error.
 */
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { eq } from 'drizzle-orm';
import { logger as defaultLogger } from '../../../../platform/logger';
import { secretAAD } from '../../../../platform/secrets/fieldEncryption';
import type { SecretsContext, SecretsProvider } from '../../../../platform/secrets/secrets';
import type { DrizzleDB, DrizzleTransaction } from '../../../../platform/storage/database';
import * as schema from '../../../../platform/storage/schema';
import { uriUsesOidcHumanFlow } from '../uriCredentials';

/** A sign-in as the store keeps it between starts. */
export interface StoredOidcSignIn {
  issuer: string;
  clientId: string;
  username: string | null;
  redirectUri: string;
  refreshToken: string;
}

/** The record's format. A row of another version is left as it is and not used. */
const VERSION = 1;

const keyOf = (profileId: string) => `oidc.signIn:${profileId}`;
const aadOf = (profileId: string) => secretAAD('kv', 'value', 'oidcRefreshToken', profileId);

/** The log calls the module makes; a test passes a recorder. */
type Log = Pick<typeof defaultLogger, 'info' | 'warn'>;

type Reader = Pick<DrizzleTransaction, 'select'>;

/** The profile's auth fields that decide whether a sign-in may be stored. */
interface ProfileAuth {
  uri: string;
  auth: Record<string, unknown> | null;
}

/** True when the profile signs in with OIDC in the browser and keeps the sign-in. */
function keepsSignIn({ uri, auth }: ProfileAuth): boolean {
  const oidc = auth?.['method'] === 'oidc' || uriUsesOidcHumanFlow(uri);
  return oidc && auth?.['oidcStaySignedIn'] !== false;
}

/** The MongoDB profile row's auth fields, or null when no such row exists. */
function profileAuthIn(tx: Reader, profileId: string): ProfileAuth | null {
  const row = tx
    .select({
      providerId: schema.connections.providerId,
      uri: schema.connections.uri,
      authConfig: schema.connections.authConfig
    })
    .from(schema.connections)
    .where(eq(schema.connections.id, profileId))
    .get();
  if (!row || row.providerId !== MONGODB_PROVIDER_ID || row.uri === null) return null;
  return { uri: row.uri, auth: (row.authConfig as Record<string, unknown> | null) ?? null };
}

/**
 * Removes the profile's stored sign-in inside the caller's transaction: a profile delete, a save
 * that `storedSignInMayStay` refuses.
 */
export function forgetStoredSignInIn(tx: DrizzleTransaction, profileId: string): void {
  tx.delete(schema.kv)
    .where(eq(schema.kv.key, keyOf(profileId)))
    .run();
}

/** A profile row before and after a save, for `storedSignInMayStay`. */
export interface SignInSave {
  before: ProfileAuth;
  after: ProfileAuth;
  /** The repository's own test for rule 1c: the same endpoint and the same SSH route. */
  sameServer: boolean;
}

/**
 * Whether the stored sign-in survives a save of its profile. It goes when the method leaves OIDC,
 * when "Stay signed in" turns off, and when the server or the username hint changes. The last two
 * apply the thinking of rule 1c in `secretRules.ts` (`SERVER_CREDENTIALS`): the sign-in belongs to
 * that server and that person, and it does not follow a repoint. A rename keeps it.
 */
export function storedSignInMayStay(save: SignInSave): boolean {
  if (!keepsSignIn(save.after) || !save.sameServer) return false;
  return (save.before.auth?.['username'] ?? null) === (save.after.auth?.['username'] ?? null);
}

/** The stored row as written: every field but the token in plain text. */
interface StoredRow extends Omit<StoredOidcSignIn, 'refreshToken'> {
  version: number;
  /** The envelope of the refresh token. */
  refreshToken: string;
}

/** The row's fields, or null for text that is not a record this version wrote. */
function parseRow(value: string): StoredRow | 'other-version' | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const row = parsed as Record<string, unknown>;
  if (row['version'] !== VERSION)
    return typeof row['version'] === 'number' ? 'other-version' : null;
  const text = (field: string) => typeof row[field] === 'string' && row[field] !== '';
  const username = row['username'] === null || typeof row['username'] === 'string';
  if (!text('issuer') || !text('clientId') || !text('redirectUri') || !text('refreshToken')) {
    return null;
  }
  return username ? (row as unknown as StoredRow) : null;
}

type Intent = { kind: 'save'; signIn: StoredOidcSignIn } | { kind: 'remove' };

export interface OidcStoredSignInsDeps {
  db: DrizzleDB;
  getSecrets: SecretsProvider;
  log?: Log;
}

/**
 * The stored sign-ins. A save and a remove of one profile run one after the other, and only the
 * newest call runs: a call that a newer one overtook in the queue does nothing. No method rejects.
 * A failure is logged with no token, and the sign-in goes on in memory.
 */
export class OidcStoredSignIns {
  private readonly deps: OidcStoredSignInsDeps;
  private readonly log: Log;
  /** The newest call of each profile that has not run yet. */
  private readonly pending = new Map<string, Intent>();
  /** Each profile's queue: the last call's promise. */
  private readonly queues = new Map<string, Promise<void>>();

  constructor(deps: OidcStoredSignInsDeps) {
    this.deps = deps;
    this.log = deps.log ?? defaultLogger;
  }

  /** Stores the sign-in, when the profile keeps it (see the file's note). */
  save(profileId: string, signIn: StoredOidcSignIn): Promise<void> {
    return this.enqueue(profileId, { kind: 'save', signIn });
  }

  /** Removes the profile's stored sign-in. */
  remove(profileId: string): Promise<void> {
    return this.enqueue(profileId, { kind: 'remove' });
  }

  /**
   * The profile's stored sign-in, or null. It waits for the profile's queue first, so a read after
   * a sign-out never finds the token the sign-out removes.
   */
  async read(profileId: string): Promise<StoredOidcSignIn | null> {
    await this.queues.get(profileId);
    try {
      const secrets = await this.deps.getSecrets();
      return this.deps.db.transaction((tx) => this.readIn(tx, profileId, secrets));
    } catch (error) {
      this.log.warn(
        { connectionId: profileId, reason: reasonOf(error) },
        'The stored OIDC sign-in could not be read'
      );
      return null;
    }
  }

  /** Resolves when every queued save and remove has run. */
  async idle(): Promise<void> {
    while (this.queues.size > 0) await Promise.all([...this.queues.values()]);
  }

  private enqueue(profileId: string, intent: Intent): Promise<void> {
    this.pending.set(profileId, intent);
    const before = this.queues.get(profileId) ?? Promise.resolve();
    const run = before.then(() => this.apply(profileId));
    this.queues.set(profileId, run);
    void run.then(() => {
      if (this.queues.get(profileId) === run) this.queues.delete(profileId);
    });
    return run;
  }

  /** Runs the profile's newest call, when a run before this one has not run it already. */
  private async apply(profileId: string): Promise<void> {
    const intent = this.pending.get(profileId);
    if (!intent) return;
    this.pending.delete(profileId);
    try {
      const secrets = await this.deps.getSecrets();
      const outcome = this.deps.db.transaction((tx) => {
        if (intent.kind === 'remove') {
          forgetStoredSignInIn(tx, profileId);
          return 'removed';
        }
        return this.writeIn(tx, profileId, intent.signIn, secrets);
      });
      if (outcome === 'read-only') {
        this.log.info(
          { connectionId: profileId, state: secrets.state },
          'Secrets are read-only this launch; the OIDC sign-in was not stored'
        );
      }
    } catch (error) {
      this.log.warn(
        { connectionId: profileId, reason: reasonOf(error) },
        intent.kind === 'save'
          ? 'The OIDC sign-in could not be stored; it stays in memory'
          : 'The stored OIDC sign-in could not be removed'
      );
    }
  }

  private writeIn(
    tx: DrizzleTransaction,
    profileId: string,
    signIn: StoredOidcSignIn,
    secrets: SecretsContext
  ): 'stored' | 'not-kept' | 'read-only' {
    const profile = profileAuthIn(tx, profileId);
    if (!profile || !keepsSignIn(profile)) {
      forgetStoredSignInIn(tx, profileId);
      return 'not-kept';
    }
    // Nothing is written in `degraded`, and what is stored stays: a password does the same there.
    if (!secrets.canWriteSecrets) return 'read-only';
    const row: StoredRow = {
      version: VERSION,
      issuer: signIn.issuer,
      clientId: signIn.clientId,
      username: signIn.username,
      redirectUri: signIn.redirectUri,
      refreshToken: secrets.encrypt(signIn.refreshToken, aadOf(profileId))
    };
    const value = JSON.stringify(row);
    tx.insert(schema.kv)
      .values({ key: keyOf(profileId), value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } })
      .run();
    return 'stored';
  }

  private readIn(
    tx: DrizzleTransaction,
    profileId: string,
    secrets: SecretsContext
  ): StoredOidcSignIn | null {
    const stored = tx
      .select({ value: schema.kv.value })
      .from(schema.kv)
      .where(eq(schema.kv.key, keyOf(profileId)))
      .get();
    if (!stored) return null;
    const profile = profileAuthIn(tx, profileId);
    if (!profile || !keepsSignIn(profile)) {
      forgetStoredSignInIn(tx, profileId);
      return null;
    }
    const row = parseRow(stored.value);
    // A newer app wrote it: leave it for that app.
    if (row === 'other-version') return null;
    const refreshToken = row ? secrets.tryDecrypt(row.refreshToken, aadOf(profileId)) : null;
    if (row && refreshToken !== null) {
      const { issuer, clientId, username, redirectUri } = row;
      return { issuer, clientId, username, redirectUri, refreshToken };
    }
    // Unreadable is absent. A launch that can write removes it; `degraded` keeps it for the key.
    if (secrets.canWriteSecrets) forgetStoredSignInIn(tx, profileId);
    this.log.info(
      { connectionId: profileId, state: secrets.state },
      'The stored OIDC sign-in could not be read with this key; it is not used'
    );
    return null;
  }
}

/** An error's name and message: no caller passes text that holds a token. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
