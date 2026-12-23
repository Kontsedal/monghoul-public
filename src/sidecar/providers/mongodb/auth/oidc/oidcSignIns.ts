/**
 * The MONGODB-OIDC token store, one per sidecar, shared by the client factory, the query pool and
 * worker targets, so a profile asks the person once rather than once per `MongoClient`. Each
 * request is answered from one token set per key: a token not near expiry; else the refresh grant
 * (no browser, so non-interactive callers may use it), from memory or a token stored by an earlier
 * start (`oidcStoredSignIns.ts`); else, for an `interactive` caller only, one browser sign-in,
 * others get `OidcSignInRequiredError`. One refresh or sign-in runs per key and every caller awaits
 * it; an aborted caller leaves, and the sign-in stops with no caller left, at 5 minutes, or on
 * `cancel`, `signOut` or `dispose`. The key is profile id, issuer, client id and username hint (not
 * the revision, so a rename does not ask again). With "Stay signed in", the newest refresh token
 * persists through `deps.stored` (removed by `signOut` or a refused refresh); access tokens stay in
 * memory, and no token reaches a log, error, event or the renderer.
 */
import { randomUUID } from 'node:crypto';
import type { AtomicEvent } from '@shared/events';
import { OIDC_SIGN_IN_TIMEOUT_MS, type OidcSignInOutcome } from '@shared/oidcSignIn';
import { withAbort } from '../../../../platform/abort';
import { logger as defaultLogger } from '../../../../platform/logger';
import { BrowserWait, type SignInWaiter, type WaitOperations } from './oidcBrowserWait';
import {
  APP_CLOSING_TEXT,
  OidcRefreshRefusedError,
  OidcSignInError,
  OidcSignInRequiredError,
  SIGN_IN_CANCELLED_TEXT,
  SIGN_IN_TIMED_OUT_TEXT
} from './oidcErrors';
import type { OidcFlow, OidcIdp, OidcTokens } from './oidcFlow';
import { providerHostOf } from './oidcIssuer';
import type { OidcStoredSignIns } from './oidcStoredSignIns';

/** Whose sign-in a token is. See the file's note on the key. */
export interface OidcKey {
  profileId: string;
  issuer: string;
  clientId: string;
  username: string | null;
}

/** One caller's request for a token. */
export interface TokenRequest {
  /** The connection the sign-in events name. */
  connectionId: string;
  /** May this request open a browser? */
  interactive: boolean;
  redirectUri: string;
  username?: string;
  /** The caller's signal: the operation's cancel, the driver's own limit. */
  signal?: AbortSignal;
  /** The operation that waits: it shows `OIDC_WAITING_TEXT` during the browser step. */
  operationId?: string | null;
  /** The access token the caller's client holds and the server refused: never answer it again. */
  refused?: string;
  /** A token valid for less than this is renewed first: a job wants a fresh one. */
  minValidityMs?: number;
  /** Pauses (`true`) and resumes (`false`) a deadline while the person is in the browser. */
  onBrowserWait?: (waiting: boolean) => void;
}

interface Entry {
  key: OidcKey;
  idp: OidcIdp;
  tokens: OidcTokens;
  redirectUri: string;
  username?: string;
}

interface Task {
  profileId: string;
  interactive: boolean;
  controller: AbortController;
  promise: Promise<OidcTokens>;
  wait: BrowserWait;
  settled: boolean;
  signInId: string | null;
}

/** The log calls the store makes; a test passes a recorder. */
type Log = Pick<typeof defaultLogger, 'info' | 'warn'>;

export interface OidcSignInsDeps {
  flow: OidcFlow;
  broadcast: (event: AtomicEvent) => void;
  operations?: WaitOperations;
  log?: Log;
  timeoutMs?: number;
  /** The sign-ins kept between app starts (`oidcStoredSignIns.ts`); absent: memory only. */
  stored?: Pick<OidcStoredSignIns, 'read' | 'save' | 'remove' | 'idle'>;
}

/** The margin before expiry: a minute, or a quarter of a short token's life. */
const MAX_MARGIN_MS = 60_000;
/** A token that cannot be renewed is still used while it has this long left. */
const LAST_USE_MS = 5_000;

const keyOf = (key: OidcKey) =>
  JSON.stringify([key.profileId, key.issuer, key.clientId, key.username]);

export class OidcSignIns {
  private readonly entries = new Map<string, Entry>();
  private readonly tasks = new Map<string, Task>();
  /** Each profile's newest key, for a worker job, which has no server reply to read it from. */
  private readonly latest = new Map<string, string>();
  private readonly deps: OidcSignInsDeps;
  private readonly log: Log;

  constructor(deps: OidcSignInsDeps) {
    this.deps = deps;
    this.log = deps.log ?? defaultLogger;
  }

  /** A valid access token for `key`. See the file's note for the order. */
  async tokenFor(key: OidcKey, idp: OidcIdp, request: TokenRequest): Promise<OidcTokens> {
    const id = keyOf(key);
    for (;;) {
      request.signal?.throwIfAborted();
      const entry = this.entries.get(id);
      if (entry && usable(entry.tokens, request, Date.now())) return entry.tokens;
      const running = this.tasks.get(id);
      if (!running) return this.join(this.start(id, key, idp, request), request);
      try {
        return await this.join(running, request);
      } catch (error) {
        // A background renewal found no way in; a person is here and may sign in.
        const retry =
          error instanceof OidcSignInRequiredError && request.interactive && !running.interactive;
        if (!retry) throw error;
      }
    }
  }

  /**
   * The token a worker job ships: the profile's newest sign-in, renewed when it
   * has less than `minValidityMs` left. Never opens a browser. After a start with nothing in
   * memory, the stored sign-in names the key, because a job has no server reply to read it from.
   */
  async tokenForJob(profileId: string, minValidityMs: number): Promise<OidcTokens> {
    const id = this.latest.get(profileId);
    const entry = id === undefined ? undefined : this.entries.get(id);
    const target = entry ?? (await this.storedTarget(profileId));
    if (!target) throw new OidcSignInRequiredError();
    return this.tokenFor(target.key, target.idp, {
      connectionId: profileId,
      interactive: false,
      redirectUri: target.redirectUri,
      ...(target.username === undefined ? {} : { username: target.username }),
      minValidityMs
    });
  }

  /**
   * Forgets the profile's tokens, in memory and on disk, and stops its running sign-in. The
   * promise resolves when the stored sign-in is gone; it never rejects. A disconnect does not call
   * this: a person who disconnects and connects again a minute later must not sign in again.
   */
  signOut(profileId: string): Promise<void> {
    let forgot = 0;
    for (const [id, entry] of this.entries) {
      if (entry.key.profileId !== profileId) continue;
      this.entries.delete(id);
      forgot++;
    }
    this.latest.delete(profileId);
    for (const task of this.tasks.values()) {
      if (task.profileId === profileId) task.controller.abort(cancelled(SIGN_IN_CANCELLED_TEXT));
    }
    if (forgot > 0) this.log.info({ connectionId: profileId }, 'Signed out of the OIDC provider');
    return this.deps.stored?.remove(profileId) ?? Promise.resolve();
  }

  /** Stops the sign-in with this ID. False when no sign-in has it: it ended already. */
  cancel(signInId: string): boolean {
    for (const task of this.tasks.values()) {
      if (task.signInId !== signInId) continue;
      task.controller.abort(cancelled(SIGN_IN_CANCELLED_TEXT));
      return true;
    }
    return false;
  }

  /**
   * Stops every sign-in and forgets every token in memory: the runtime closes. The stored sign-ins
   * stay; the promise resolves when the writes already queued have run.
   */
  dispose(): Promise<void> {
    for (const task of this.tasks.values()) task.controller.abort(cancelled(APP_CLOSING_TEXT));
    this.entries.clear();
    this.latest.clear();
    return this.deps.stored?.idle() ?? Promise.resolve();
  }

  private start(id: string, key: OidcKey, idp: OidcIdp, request: TokenRequest): Task {
    const controller = new AbortController();
    const task: Task = {
      profileId: key.profileId,
      interactive: request.interactive,
      controller,
      promise: Promise.resolve(null as never),
      wait: new BrowserWait(this.deps.operations),
      settled: false,
      signInId: null
    };
    const timer = setTimeout(
      () => controller.abort(new OidcSignInError('timed-out', SIGN_IN_TIMED_OUT_TEXT)),
      this.deps.timeoutMs ?? OIDC_SIGN_IN_TIMEOUT_MS
    );
    // In the map before the work starts, so every later caller of the key joins this task.
    this.tasks.set(id, task);
    task.promise = this.obtain(task, id, key, idp, request).finally(() => {
      clearTimeout(timer);
      task.settled = true;
      if (this.tasks.get(id) === task) this.tasks.delete(id);
    });
    // Each caller handles the outcome through `join`; this keeps a lone rejection quiet.
    task.promise.catch(() => {});
    return task;
  }

  private async join(task: Task, request: TokenRequest): Promise<OidcTokens> {
    const waiter: SignInWaiter = {
      operationId: request.operationId ?? null,
      ...(request.onBrowserWait ? { onBrowserWait: request.onBrowserWait } : {})
    };
    task.wait.add(waiter);
    try {
      return await (request.signal ? withAbort(task.promise, request.signal) : task.promise);
    } finally {
      task.wait.remove(waiter);
      // The last caller left: nobody waits for this sign-in any more.
      if (task.wait.size === 0 && !task.settled) {
        const reason = request.signal?.reason;
        task.controller.abort(
          reason instanceof OidcSignInError ? reason : cancelled(SIGN_IN_CANCELLED_TEXT)
        );
      }
    }
  }

  /** Refresh, else a browser sign-in for an interactive task, else the typed error. */
  private async obtain(
    task: Task,
    id: string,
    key: OidcKey,
    idp: OidcIdp,
    request: TokenRequest
  ): Promise<OidcTokens> {
    const signal = task.controller.signal;
    const held = this.entries.get(id);
    const provider = providerHostOf(idp.issuer);
    // Memory first; with no refresh token there, the sign-in an earlier start stored. Inside the
    // task, so the callers of one key share one read, one refresh and one write.
    const refreshToken = held?.tokens.refreshToken ?? (await this.storedRefreshToken(key, signal));
    if (refreshToken) {
      try {
        const tokens = await this.deps.flow.refresh(idp, refreshToken, signal);
        return this.keep(task, id, key, idp, tokens, request);
      } catch (error) {
        if (signal.aborted) throw reasonOf(signal);
        const reason = error instanceof Error ? error.message : String(error);
        this.log.info(
          { connectionId: request.connectionId, provider, reason },
          'OIDC refresh failed'
        );
        if (held) held.tokens = { ...held.tokens, refreshToken: null };
        // The provider refused the token: the next start must not try it again.
        if (error instanceof OidcRefreshRefusedError) void this.deps.stored?.remove(key.profileId);
      }
    }
    // Nothing renews it, but the server still takes it for a while: use it rather than ask.
    if (held && stillValid(held.tokens, request, Date.now())) return held.tokens;
    this.entries.delete(id);
    if (!task.interactive) throw new OidcSignInRequiredError();
    return this.keep(task, id, key, idp, await this.browserSignIn(task, idp, request), request);
  }

  /**
   * The refresh token of the stored sign-in, when it belongs to this key. The issuer and the client
   * ID come from the server's reply: a token is never sent to another provider, or to the same
   * provider for another client. The username hint must match too.
   */
  private async storedRefreshToken(key: OidcKey, signal: AbortSignal): Promise<string | null> {
    const stored = await this.deps.stored?.read(key.profileId);
    signal.throwIfAborted();
    if (!stored) return null;
    if (
      stored.issuer !== key.issuer ||
      stored.clientId !== key.clientId ||
      stored.username !== key.username
    ) {
      this.log.info(
        { connectionId: key.profileId, provider: providerHostOf(key.issuer) },
        'The stored OIDC sign-in is for another provider, client or user; it is not used'
      );
      return null;
    }
    return stored.refreshToken;
  }

  /** The key a job uses after a start with nothing in memory: the stored sign-in's. */
  private async storedTarget(
    profileId: string
  ): Promise<Pick<Entry, 'key' | 'idp' | 'redirectUri' | 'username'> | null> {
    const stored = await this.deps.stored?.read(profileId);
    if (!stored) return null;
    const { issuer, clientId, username, redirectUri } = stored;
    return {
      key: { profileId, issuer, clientId, username },
      idp: { issuer, clientId },
      redirectUri,
      ...(username === null ? {} : { username })
    };
  }

  private async browserSignIn(
    task: Task,
    idp: OidcIdp,
    request: TokenRequest
  ): Promise<OidcTokens> {
    const signInId = randomUUID();
    const base = {
      signInId,
      connectionId: request.connectionId,
      operationId: request.operationId ?? null
    };
    const provider = providerHostOf(idp.issuer);
    let opened = false;
    task.signInId = signInId;
    try {
      const tokens = await this.deps.flow.signIn(idp, {
        redirectUri: request.redirectUri,
        ...(request.username ? { username: request.username } : {}),
        signal: task.controller.signal,
        browser: {
          open: (authorizationUrl) => {
            opened = true;
            this.deps.broadcast({
              type: 'oidcSignIn:started',
              payload: { ...base, authorizationUrl, providerHost: provider }
            });
            task.wait.set(true);
          },
          returned: () => task.wait.set(false)
        }
      });
      if (opened) this.ended(base, 'done', null);
      this.log.info({ connectionId: request.connectionId, provider }, 'Signed in with OIDC');
      return tokens;
    } catch (error) {
      const failure = task.controller.signal.aborted ? reasonOf(task.controller.signal) : error;
      const ending = endingOf(failure);
      if (opened) this.ended(base, ending.outcome, ending.error.message);
      this.log.info(
        { connectionId: request.connectionId, provider, outcome: ending.outcome },
        'The OIDC sign-in ended without a token'
      );
      throw ending.error;
    } finally {
      task.wait.set(false);
      task.signInId = null;
    }
  }

  private ended(
    base: { signInId: string; connectionId: string; operationId: string | null },
    outcome: OidcSignInOutcome,
    message: string | null
  ): void {
    this.deps.broadcast({ type: 'oidcSignIn:ended', payload: { ...base, outcome, message } });
  }

  private keep(
    task: Task,
    id: string,
    key: OidcKey,
    idp: OidcIdp,
    tokens: OidcTokens,
    request: TokenRequest
  ): OidcTokens {
    // A sign-out, a cancel or the close stopped this task while the provider still answered. The
    // answer is not kept: after a sign-out no token of the profile may stay in memory.
    if (task.controller.signal.aborted) throw reasonOf(task.controller.signal);
    this.entries.set(id, {
      key,
      idp,
      tokens,
      redirectUri: request.redirectUri,
      ...(request.username ? { username: request.username } : {})
    });
    this.latest.set(key.profileId, id);
    this.store(task, key, tokens, request);
    return tokens;
  }

  /**
   * Stores the sign-in for the next start after each sign-in and refresh: the newest refresh
   * token, which the provider may have rotated. A sign-in with no refresh token removes an older
   * one. The stored module checks the profile's "Stay signed in" in the write's own transaction,
   * so a save that turns it off is never undone by a refresh that was running. A failed write is
   * logged there and the token stays in memory. A task a sign-out stopped stores nothing.
   */
  private store(task: Task, key: OidcKey, tokens: OidcTokens, request: TokenRequest): void {
    if (!this.deps.stored || task.controller.signal.aborted) return;
    if (!tokens.refreshToken) {
      void this.deps.stored.remove(key.profileId);
      return;
    }
    void this.deps.stored.save(key.profileId, {
      issuer: key.issuer,
      clientId: key.clientId,
      username: key.username,
      redirectUri: request.redirectUri,
      refreshToken: tokens.refreshToken
    });
  }
}

const cancelled = (message: string) => new OidcSignInError('cancelled', message);

function reasonOf(signal: AbortSignal): Error {
  const reason = signal.reason;
  return reason instanceof Error ? reason : cancelled(SIGN_IN_CANCELLED_TEXT);
}

/** How a failed sign-in ended, and the error its callers get. */
function endingOf(error: unknown): {
  outcome: Exclude<OidcSignInOutcome, 'done'>;
  error: Error;
} {
  if (error instanceof OidcSignInError) return { outcome: error.outcome, error };
  const message = error instanceof Error && error.message ? error.message : String(error);
  return {
    outcome: 'failed',
    error: new OidcSignInError('failed', `The sign-in failed: ${message}`)
  };
}

/** True when the token answers this request without a renewal. */
function usable(tokens: OidcTokens, request: TokenRequest, now: number): boolean {
  if (request.refused === tokens.accessToken) return false;
  if (tokens.expiresAt === null) return true;
  const margin = Math.min(MAX_MARGIN_MS, (tokens.expiresAt - tokens.receivedAt) / 4);
  return tokens.expiresAt - now > Math.max(margin, request.minValidityMs ?? 0);
}

/** True when the server still takes the token, though it is near its expiry. */
function stillValid(tokens: OidcTokens, request: TokenRequest, now: number): boolean {
  if (request.refused === tokens.accessToken) return false;
  return tokens.expiresAt === null || tokens.expiresAt - now > LAST_USE_MS;
}
