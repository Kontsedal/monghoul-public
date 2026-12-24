/**
 * Records a connection attempt as one `connection` row with a step per stage. It never throws into
 * the opener, and the error hides each listed secret and every IP address.
 */
import type { ActivityOrigin, ActivityReason, SafeActivityTarget } from '@shared/activity';
import { REDACTED } from '@shared/query/queryRedaction';
import { nanoid } from 'nanoid';
import { logger, serializeError } from '../platform/logger';
import { hideSecrets } from '../providers/profile/secretText';
import type { ActivityPhaseName, ActivitySource } from './activity/activitySchema';
import { currentAttemptScope } from './attemptScope';
import { CONNECT_FAILED, type ConnectionFailure, connectionFailureOf } from './connectionFailure';
import type { OperationLogsService } from './operationLogsService';

type ConnectionAction = 'test' | 'open' | 'reconnect' | 'disconnect';

/** The catalog work the recorder writes: a listing, a refresh, a details read. */
export type CatalogAction = 'list' | 'refresh' | 'describe';

/** The code of a failed catalog read whose error names no code of its own. */
const CATALOG_FAILED = 'CATALOG_FAILED';

/** The steps an opener brackets. */
export type AttemptPhase = Extract<
  ActivityPhaseName,
  'tunnel' | 'connect' | 'select-target' | 'identity'
>;

/** A step's safe facts: how the connection travels. */
export interface AttemptStepFacts {
  transport?: 'direct' | 'ssh' | 'socks' | 'tls';
}

/** Run `run` as one step; an error goes to the caller unchanged. */
export type AttemptSteps = <T>(
  phase: AttemptPhase,
  run: () => Promise<T>,
  facts?: AttemptStepFacts
) => Promise<T>;

/** A name, hidden as a whole word, or a password, hidden where a message echoes it. */
export type AttemptSecret = string | null | undefined | { password: string | null | undefined };

/** The names and the passwords of a secret list, each non-empty. */
function splitSecrets(secrets: readonly AttemptSecret[]): { names: string[]; passwords: string[] } {
  const names: string[] = [];
  const passwords: string[] = [];
  for (const secret of secrets) {
    if (typeof secret === 'string') {
      if (secret !== '') names.push(secret);
    } else if (secret && typeof secret.password === 'string' && secret.password !== '') {
      passwords.push(secret.password);
    }
  }
  return { names, passwords };
}

/** The steps of an opener that records none: each one only runs. */
export const NO_STEPS: AttemptSteps = (_phase, run) => run();

/** A shared tunnel or probe is a step only for the caller that made it. */
export function ownStep<T>(
  steps: AttemptSteps,
  phase: AttemptPhase,
  mine: boolean,
  run: () => Promise<T>,
  facts?: AttemptStepFacts
): Promise<T> {
  return mine ? steps(phase, run, facts) : run();
}

export interface AttemptBegin {
  /** The row's operation ID: unique for each attempt. */
  operationId: string;
  providerId: string;
  /** `connection` when absent. A catalog row has no step. */
  category?: 'connection' | 'catalog';
  action: ConnectionAction | CatalogAction;
  /** The saved profile, or null for an unsaved test. */
  connectionId: string | null;
  /** A saved target with the profile's label, or the `unsaved-test` target. Never an endpoint. */
  target: SafeActivityTarget;
  /** The values the error can echo: the host, the user, the password, a key, a path. */
  secrets?: readonly AttemptSecret[];
  /** The scope's, unless the opener names them. */
  origin?: ActivityOrigin;
  source?: ActivitySource;
  parentOperationId?: string | null;
  reason?: ActivityReason;
  attempt?: number;
  /** When the attempt started, in ms since the epoch, if before its begin. */
  startedAt?: number;
}

type Owner = Pick<OperationLogsService, 'begin' | 'phase' | 'finish'>;

/** An open or reconnect row, one per attempt; a reconnect is the `system` origin. */
export function openAttemptOf(input: {
  providerId: string;
  connectionId: string;
  label: string;
  configRevision?: number | undefined;
  secrets: readonly AttemptSecret[];
  /** The number of this reconnect since the connection was lost. Absent for an open. */
  reconnect?: number | undefined;
}): AttemptBegin {
  return {
    operationId: `connect:${input.connectionId}:${nanoid()}`,
    providerId: input.providerId,
    action: input.reconnect === undefined ? 'open' : 'reconnect',
    connectionId: input.connectionId,
    target: {
      kind: 'saved',
      version: 1,
      profileId: input.connectionId,
      ...(input.configRevision === undefined ? {} : { configRevision: input.configRevision }),
      label: input.label
    },
    secrets: input.secrets,
    ...(input.reconnect === undefined
      ? {}
      : // The metadata holds 1000 at most: a longer run of losses keeps that number.
        { origin: 'system', reason: 'connection-lost', attempt: Math.min(input.reconnect, 1000) })
  };
}

/** A Disconnect row: no step and no secret. */
export function disconnectAttemptOf(input: {
  providerId: string;
  connectionId: string;
  label: string;
  configRevision: number;
}): AttemptBegin {
  return {
    operationId: `disconnect:${input.connectionId}:${nanoid()}`,
    providerId: input.providerId,
    action: 'disconnect',
    connectionId: input.connectionId,
    target: {
      kind: 'saved',
      version: 1,
      profileId: input.connectionId,
      configRevision: input.configRevision,
      label: input.label
    },
    origin: 'user',
    source: 'sidebar'
  };
}

/** An address with its port, including Node's unbracketed `::1`. */
const ADDRESS =
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b|\[[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*\](?::\d{1,5})?|(?<![\w:])::1(?!\w)(?::\d{1,5})?/g;

/** The port after a hidden host. */
const HIDDEN_PORT = new RegExp(`${REDACTED.replace(/[[\]]/g, '\\$&')}:\\d{1,5}\\b`, 'g');

/** A bare IPv6 address, as Node writes it in `connect ECONNREFUSED 2001:db8::10:5432`. */
const BARE_IPV6 =
  /(?<![\w:.])(?=[0-9A-Fa-f:]*::|(?:[0-9A-Fa-f]{1,4}:){3})[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,8}(?![\w:])/g;

/** Any host name with a port: a replica set member or a host the list does not name. */
const NAME_WITH_PORT =
  /(?<![\w.-])(?=[\w.-]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9-]+)*:\d{2,5}\b(?!:)/g;

/** The name a DNS failure names: an Atlas shard host or an SRV record the list does not name. */
const DNS_NAME = /\b(ENOTFOUND|EAI_AGAIN|EAI_NONAME|ESERVFAIL)\s+[^\s,;)'"]+/g;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `message` without listed secrets or endpoints: passwords where echoed, names as whole words in
 * any case, DNS names, `name:port`, and IPv4 and IPv6 addresses.
 */
export function attemptMessage(
  message: string,
  names: readonly string[],
  passwords: readonly string[] = []
): string {
  let out = hideSecrets(message, passwords);
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\w.-])${escaped(name)}(?![\\w-])`, 'gi'), REDACTED);
  }
  return out
    .replace(DNS_NAME, `$1 ${REDACTED}`)
    .replace(ADDRESS, REDACTED)
    .replace(BARE_IPV6, REDACTED)
    .replace(NAME_WITH_PORT, REDACTED)
    .replace(HIDDEN_PORT, REDACTED);
}

/** The signal of the caller whose error a row ends with; absent means the caller has none. */
export interface AbortedBy {
  signal: AbortSignal | undefined;
}

const isAbort = (error: unknown, signal: AbortSignal | undefined) =>
  signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');

/** A tunnel step's stage, else the error's own, else the failed step's. */
function stageOf(phase: AttemptPhase | undefined, failure: ConnectionFailure | null) {
  if (phase === 'tunnel') return 'tunnel';
  if (failure) return failure.stage;
  if (phase === 'connect' || phase === 'select-target') return phase;
  return 'unknown';
}

/** One attempt's row. Each call is safe: a failed log write changes nothing for the opener. */
export class ConnectionAttempt {
  readonly operationId: string;
  #owner: Owner | null;
  #providerId: string;
  #names: string[];
  #passwords: string[];
  #failedCode: string;
  #signal: AbortSignal | undefined;
  #started: number;
  #settled = false;
  /** The failure the raw error of the failed step named, and that step's phase. */
  #failed: { phase: AttemptPhase; failure: ConnectionFailure | null } | null = null;

  constructor(
    owner: Owner | null,
    input: {
      operationId: string;
      providerId: string;
      names: string[];
      passwords: string[];
      catalog?: boolean;
      /** When the attempt started, if before now: its duration counts from then. */
      startedAt?: number;
    },
    signal?: AbortSignal
  ) {
    const before = input.startedAt === undefined ? 0 : Math.max(0, Date.now() - input.startedAt);
    this.#started = performance.now() - before;
    this.#owner = owner;
    this.operationId = input.operationId;
    this.#providerId = input.providerId;
    this.#names = input.names;
    this.#passwords = input.passwords;
    this.#failedCode = input.catalog ? CATALOG_FAILED : CONNECT_FAILED;
    this.#signal = signal;
  }

  step: AttemptSteps = async (phase, run, facts) => {
    const startedAt = Date.now();
    const started = performance.now();
    const end = (outcome: 'success' | 'error' | 'cancelled', code?: string) =>
      // The end is the start plus the monotonic time, so a clock change gives no negative.
      this.#record(
        phase,
        startedAt,
        startedAt + Math.max(0, Math.round(performance.now() - started)),
        outcome,
        code,
        facts
      );
    try {
      const result = await run();
      end('success');
      return result;
    } catch (error) {
      if (isAbort(error, this.#signal)) {
        end('cancelled');
      } else {
        const failure = connectionFailureOf(this.#providerId, error);
        this.#failed ??= { phase, failure };
        end('error', failure?.code ?? this.#failedCode);
      }
      throw error;
    }
  };

  /**
   * A step before the row began: the ping that found the loss, so the reconnect explains its wait.
   */
  stepBefore(phase: AttemptPhase, startedAt: number, finishedAt: number, error: unknown): void {
    const code = connectionFailureOf(this.#providerId, error)?.code ?? this.#failedCode;
    this.#record(phase, startedAt, Math.max(startedAt, finishedAt), 'error', code);
  }

  #record(
    phase: AttemptPhase,
    startedAt: number,
    finishedAt: number,
    outcome: 'success' | 'error' | 'cancelled',
    code?: string,
    facts?: AttemptStepFacts
  ): void {
    this.#write(() =>
      this.#owner?.phase(this.operationId, {
        phase,
        startedAt,
        finishedAt,
        outcome,
        ...(code || facts?.transport
          ? {
              metadata: {
                ...(code ? { code } : {}),
                ...(facts?.transport ? { transport: facts.transport } : {})
              }
            }
          : {})
      })
    );
  }

  /** Ends the row `success`. */
  succeed(): Promise<void> {
    return this.#finish({ state: 'success' });
  }

  /** Ends the row `cancelled`, with no error. */
  cancel(): Promise<void> {
    return this.#finish({ state: 'cancelled' });
  }

  /** Whether `fail(error, by)` ends the row `cancelled`: the error is an abort. */
  endsCancelled(error: unknown, by: AbortedBy = { signal: this.#signal }): boolean {
    return isAbort(error, by.signal);
  }

  /** End the row `error`, or `cancelled` when `by`'s signal aborted. */
  fail(error: unknown, by: AbortedBy = { signal: this.#signal }): Promise<void> {
    if (isAbort(error, by.signal)) return this.cancel();
    const failure = this.#failed?.failure ?? connectionFailureOf(this.#providerId, error);
    const message = error instanceof Error ? error.message : String(error);
    return this.#finish({
      state: 'error',
      error: {
        code: failure?.code ?? this.#failedCode,
        ...(failure?.sqlState ? { sqlState: failure.sqlState } : {}),
        phase: stageOf(this.#failed?.phase, failure),
        message: attemptMessage(message || 'The connection failed.', this.#names, this.#passwords)
      }
    });
  }

  async #finish(input: Omit<Parameters<Owner['finish']>[1], 'durationMs'>): Promise<void> {
    if (this.#settled) return;
    this.#settled = true;
    const owner = this.#owner;
    if (!owner) return;
    const durationMs = performance.now() - this.#started;
    try {
      await owner.finish(this.operationId, { ...input, durationMs });
    } catch (error) {
      logger.warn(
        { operationId: this.operationId, error: serializeError(error) },
        'A connection log row did not end'
      );
    }
  }

  #write(write: () => unknown): void {
    try {
      write();
    } catch (error) {
      logger.warn(
        { operationId: this.operationId, error: serializeError(error) },
        'A connection log step was not stored'
      );
    }
  }
}

/** The recorder the runtime builds once over the log owner. */
export class ConnectionAttemptLog {
  #owner: Owner;

  constructor(owner: Owner) {
    this.#owner = owner;
  }

  /** Begins the row of one attempt. With a failed begin, the attempt has no row. */
  begin(input: AttemptBegin, signal?: AbortSignal): ConnectionAttempt {
    const scope = currentAttemptScope();
    const { names, passwords } = splitSecrets(input.secrets ?? []);
    let owner: Owner | null = this.#owner;
    try {
      this.#owner.begin({
        operationId: input.operationId,
        // An explicit null is no parent; only an absent one takes the scope's.
        parentOperationId:
          input.parentOperationId !== undefined ? input.parentOperationId : scope.parentOperationId,
        providerId: input.providerId,
        category: input.category ?? 'connection',
        action: input.action,
        origin: input.origin ?? scope.origin,
        source: input.source ?? scope.source,
        connectionId: input.connectionId,
        target: input.target,
        // The recorder hides the message itself; the owner's own pass would blank words.
        secrets: [],
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
        ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt })
      });
    } catch (error) {
      owner = null;
      logger.warn(
        { operationId: input.operationId, error: serializeError(error) },
        'A connection log row was not stored'
      );
    }
    return new ConnectionAttempt(
      owner,
      {
        operationId: input.operationId,
        providerId: input.providerId,
        names,
        passwords,
        catalog: input.category === 'catalog',
        ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt })
      },
      signal
    );
  }

  /** One attempt around `body`; its result or error goes to the caller unchanged. */
  async record<T>(
    input: AttemptBegin,
    signal: AbortSignal | undefined,
    body: (steps: AttemptSteps) => Promise<T>
  ): Promise<T> {
    const attempt = this.begin(input, signal);
    let result: T;
    try {
      result = await body(attempt.step);
    } catch (error) {
      await attempt.fail(error);
      throw error;
    }
    await attempt.succeed();
    return result;
  }
}
