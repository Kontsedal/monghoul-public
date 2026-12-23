/**
 * One console run, from typed text to stored `RedisResult`; it never throws. The command list
 * checks the text before a lease; the send is one write (MULTI and EXEC for a block); errors are
 * scrubbed of secrets. A write records its step before the send, and Stop, deadline or loss after
 * it is `unknown`, never re-sent.
 */
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import {
  CONNECTION_REFUSED,
  STATEMENT_NOT_SUPPORTED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import type { RedisPlan } from '@shared/providers/redis/redisKeyPlans';
import { RD_CONSOLE_NOTICES, RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import {
  REDIS_RESULT_VERSION,
  type RedisNotice,
  type RedisResult
} from '@shared/providers/redis/redisResult';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { refusedConnect } from '../../../operations/connectionFailure';
import type { CommandRunProfile } from '../../command/commandProviders';
import { commandSecrets, withoutEchoedArgs } from '../../command/commandRedaction';
import { hideSecrets } from '../../profile/secretText';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { ProviderRunContext, QueryRunInput } from '../../run/queryRunTypes';
import type { RedisConnection } from '../client/redisConnection';
import type { RedisConnections, RedisLease } from '../client/redisConnections';
import type { RedisTarget } from '../client/redisEndpoint';
import { RedisConnectionError, RedisServerError } from '../client/redisErrors';
import type { RedisArgument } from '../client/redisReplies';
import { WRITE_CONFLICT } from '../inspector/redisApplyCheck';
import { checkPlanAgainstServer } from './redisCommandPlan';
import {
  REDIS_UNKNOWN_LIMIT_TEXT,
  REDIS_UNKNOWN_STOP_TEXT,
  REDIS_UNKNOWN_TEXT,
  REDIS_UNKNOWN_TIME_TEXT
} from './redisReceiptResult';
import { consoleResultParts } from './redisReplyJson';
import { applyAdjustments, waitsOnServer } from './redisRunAdjust';
import type { RedisServerCommands } from './redisServerCommands';

/** The run policy of a console text, as the adapter's `policyOf` makes it. */
export interface RedisRunPolicy {
  commandClass: 'read' | 'write';
  /** The command's name, never an argument. */
  command: string;
  logOrigin: 'user' | 'mcp';
  requestRevision?: number;
  /** The write can delete or replace data, by its arguments or the server's keys. */
  destructive?: boolean;
  /** The user reviewed the write: a token, or an assistant's review the user approved. */
  reviewed?: boolean;
  /** An assistant's `writeConfirmationDigest`; absent, the run's own. */
  submittedDigest?: string;
  /** The user edited an assistant's text in the review, for the receipt. */
  modifiedByUser?: boolean;
  /** An inspector plan; the sidecar rebuilds its block as the text. */
  plan?: RedisPlan;
  /** The route's plan refused it, so the executor refuses even if its own plan would not. */
  refused?: true;
}

/** The saved profile of a console run: the shared parts, the target and the result setting. */
export interface RedisRunProfile extends CommandRunProfile {
  providerId: 'redis';
  target: RedisTarget;
  storeResultDocs: 'on' | 'off';
}

export type RedisRunInput = QueryRunInput<CommandRequest, RedisRunPolicy, RedisRunProfile>;

export interface RedisConsoleDeps {
  connections: Pick<RedisConnections, 'lease'>;
  /** The server's own commands of a profile revision; null when they are not known. */
  serverCommands(connectionId: string, revision: number): Promise<RedisServerCommands | null>;
}

export const NOT_CHECKED_TEXT =
  'The server did not give its list of commands, so the command was not checked against it.';
export const MAY_FINISH_TEXT = 'The server may have finished the command.';
/** A block whose EXEC array holds an error: Redis has no rollback. */
export const BLOCK_FAILED_TEXT = 'At least one command in the block failed; the others ran.';
/** A cut EXEC reply with no visible failure: a command past the cut may have failed. */
export const BLOCK_REPLY_CUT_TEXT =
  "The block's reply was cut. An error from a command after the cut does not show.";

/** The cuts that drop replies from the end of an array, not only part of one value. */
const DROPS_REPLIES: ReadonlySet<string> = new Set(['item-limit', 'byte-limit']);

/** Called once after the lease with nothing awaited after it; an answer refuses the send. */
export interface RedisWriteStep {
  beforeSend(): { code: string; message: string } | null;
  /** WATCH, reads and compare on the leased connection; an answer stops the write. */
  check?(
    connection: RedisConnection
  ): Promise<{ code: string; message: string } | { more: RedisArgument[][] } | null>;
}

/** The words of a plan whose EXEC answered null: a watched key changed after the check. */
export const LATE_CONFLICT_TEXT =
  'Another client changed this key after Monghoul read it. Nothing was written.';

/** The most characters of an error's message: a server's error can be as long as a value. */
const MESSAGE_CHARS = 4096;
/** The longest prefix a stored result holds. */
const PREFIX_CHARS = 64;

/** The words of a run that passed its time limit, with the limit the timer held. */
export function timeoutText(limitMs: number): string {
  return `The command passed its time limit of ${limitMs / 1000} seconds. Raise Command time limit in the connection's settings to allow a longer command.`;
}

/** The notices a result keeps: each once, the run's own first, at most 8. */
function keptNotices(all: readonly RedisNotice[]): RedisNotice[] {
  const first = (notice: RedisNotice) =>
    notice.code === 'not-checked' || notice.code === 'may-finish' || notice.code === 'block-failed'
      ? 0
      : 1;
  const seen = new Set<string>();
  return [...all]
    .sort((a, b) => first(a) - first(b))
    .filter((notice) => {
      const key = `${notice.code}\u0000${notice.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, RD_CONSOLE_NOTICES.items);
}

const complete = { complete: true, reason: 'complete' } as const;
const QUERY_FAILED = 'QUERY_FAILED';
const QUERY_TIMEOUT = 'QUERY_TIMEOUT';
const CONNECTION_LOST = 'CONNECTION_LOST';

/** `promise`, or the signal's reason as soon as it aborts. */
function raced<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/** Cut the argument echo first, then remove the password and the command's secrets. */
function scrubberOf(connection: RedisConnection | undefined, secrets: readonly string[]) {
  return (text: string): string => {
    const short = withoutEchoedArgs(text);
    const own = connection
      ? connection.serverError({ kind: 'error', bytes: new TextEncoder().encode(short) }).message
      : short;
    return hideSecrets(own, secrets);
  };
}

/** Whether EXEC's array holds an error: some commands of the block failed. */
const blockFailed = (reply: RedisResult['reply']) =>
  reply?.kind === 'array' && reply.items.some((item) => item.kind === 'error');

/** The result of one console run, a write's with its step before the send. It never throws. */
export async function runRedisConsole(
  input: RedisRunInput,
  ctx: ProviderRunContext,
  digest: string,
  deps: RedisConsoleDeps,
  write?: RedisWriteStep
): Promise<RedisResult> {
  const startedAt = Date.now();
  const { request, policy, profile } = input;
  const text = request.text;
  const commands = tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
  const secrets = commandSecrets('redis', text);
  const notices: RedisNotice[] = [];
  let lease: RedisLease | undefined;
  let connectedAt: number | undefined;
  let sentAt: number | undefined;
  let slow = false;
  const result = (fields: Partial<RedisResult> & Pick<RedisResult, 'status'>): RedisResult => {
    const end = Date.now();
    return {
      version: REDIS_RESULT_VERSION,
      providerId: 'redis',
      operationId: ctx.operationId,
      requestDigest: digest,
      executedAt: new Date(startedAt).toISOString(),
      // The whole run, never negative.
      executionTimeMs: Math.max(0, end - startedAt),
      connectionTimeMs: Math.max(0, (connectedAt ?? end) - startedAt),
      database: request.database,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      command: policy.command,
      commandClass: policy.commandClass,
      completeness: complete,
      // A write that never went out says so, whatever ended it.
      ...(write && sentAt === undefined ? { writeOutcome: 'not-dispatched' as const } : {}),
      ...fields,
      ...(notices.length > 0 ? { notices: keptNotices(notices) } : {})
    };
  };
  /** A write that went out with no reply after it: it may have run, and never runs again. */
  const unknown = (message: string) =>
    result({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: WRITE_OUTCOME_UNKNOWN, message, retryable: false }
    });
  const failed = (code: string, message: string, retryable: boolean, prefix?: string) =>
    result({
      status: 'error',
      error: {
        code,
        message: message.length > MESSAGE_CHARS ? `${message.slice(0, MESSAGE_CHARS)}…` : message,
        retryable,
        // A prefix past the stored bound is no Redis prefix.
        ...(prefix === undefined || prefix.length > PREFIX_CHARS ? {} : { prefix })
      }
    });
  /** A sent write is unknown, unless the server unblocked it before it ran. */
  const stopped = async (unblocked = false): Promise<RedisResult> => {
    const stop = await lease?.stopped();
    if (write && sentAt !== undefined && !unblocked) {
      return unknown(
        ctx.signal.reason instanceof QueryTimeoutError
          ? REDIS_UNKNOWN_TIME_TEXT
          : stop?.cause === 'closed'
            ? REDIS_UNKNOWN_TEXT
            : REDIS_UNKNOWN_STOP_TEXT
      );
    }
    if (sentAt !== undefined && slow) notices.push({ code: 'may-finish', text: MAY_FINISH_TEXT });
    if (ctx.signal.reason instanceof QueryTimeoutError) {
      return failed(QUERY_TIMEOUT, timeoutText(ctx.signal.reason.timeoutMs), true);
    }
    const reason =
      stop?.cause === 'closed'
        ? 'closed'
        : ctx.signal.reason instanceof QueryCancelledError
          ? ctx.signal.reason.stopReason
          : 'user';
    const confirmation =
      sentAt === undefined ? 'not-dispatched' : (stop?.confirmation ?? 'client-disconnected');
    return result({ status: 'cancelled', cancellation: { reason, confirmation } });
  };
  try {
    const server = await raced(
      deps.serverCommands(profile.target.connectionId, profile.target.revision),
      ctx.signal
    );
    if (server === null) notices.push({ code: 'not-checked', text: NOT_CHECKED_TEXT });
    const refusal = checkPlanAgainstServer(text, server);
    if (refusal) return failed(STATEMENT_NOT_SUPPORTED, refusal.message, false);
    lease = await deps.connections.lease(profile.target, {
      signal: ctx.signal,
      operationId: ctx.operationId,
      database: Number(request.database),
      blocking: waitsOnServer(commands)
    });
    connectedAt = Date.now();
    const adjusted = applyAdjustments(commands, ctx.deadlineAt - connectedAt);
    notices.push(...adjusted.notices);
    slow = adjusted.slow;
    const checked = write?.check ? await write.check(lease.connection) : null;
    if (checked && 'code' in checked) return failed(checked.code, checked.message, false);
    // The check's own commands go into the block before EXEC.
    const block =
      checked && 'more' in checked
        ? [...adjusted.commands.slice(0, -1), ...checked.more, ...adjusted.commands.slice(-1)]
        : adjusted.commands;
    // A Stop during the lease ends a write before its step, so nothing reads as sent.
    if (write && ctx.signal.aborted) return await stopped();
    const refused = write?.beforeSend() ?? null;
    if (refused) return failed(refused.code, refused.message, false);
    sentAt = Date.now();
    const keep = { keep: RD_CONSOLE_REPLY };
    const [first] = block;
    const replies =
      block.length > 1
        ? await lease.connection.pipeline(block, keep)
        : first
          ? [await lease.connection.send(first, keep)]
          : [];
    const reply = replies.at(-1);
    if (!reply) return failed(QUERY_FAILED, 'The server sent no reply.', false);
    // A watched key changed after the check: EXEC ran nothing.
    if (write?.check && reply.kind === 'null') {
      return result({
        status: 'error',
        writeOutcome: 'conflict',
        error: { code: WRITE_CONFLICT, message: LATE_CONFLICT_TEXT, retryable: false }
      });
    }
    const scrub = scrubberOf(lease.connection, secrets);
    const parts = consoleResultParts(reply, commands, scrub);
    if (parts.kind === 'error') {
      // A Stop's `CLIENT UNBLOCK` ends the wait with this error: the run was stopped.
      if (parts.prefix === 'UNBLOCKED' && ctx.signal.aborted) return await stopped(true);
      // The queued command's own error says why.
      const queued = parts.prefix === 'EXECABORT' ? replies.slice(1, -1) : [];
      const at = queued.findIndex((one) => one.kind === 'error');
      const own = queued[at];
      if (own) {
        const cause = consoleResultParts(own, [], scrub);
        if (cause.kind === 'error') {
          return failed(
            QUERY_FAILED,
            `The block did not run. Command ${at + 1} of the block failed: ${cause.message}`,
            false,
            cause.prefix
          );
        }
      }
      return failed(QUERY_FAILED, parts.message, false, parts.prefix);
    }
    if (write && blockFailed(parts.reply)) {
      notices.push({ code: 'block-failed', text: BLOCK_FAILED_TEXT });
    } else if (
      write &&
      parts.reply?.kind === 'array' &&
      DROPS_REPLIES.has(parts.completeness.reason) &&
      block.length > 1
    ) {
      notices.push({ code: 'block-reply-cut', text: BLOCK_REPLY_CUT_TEXT });
    }
    return result({
      status: 'success',
      reply: parts.reply,
      ...(parts.table ? { table: parts.table } : {}),
      completeness: parts.completeness,
      ...(write ? { writeOutcome: 'committed' as const } : {})
    });
  } catch (error) {
    if (ctx.signal.aborted || (await lease?.stopped())?.cause === 'closed') return await stopped();
    const scrub = scrubberOf(lease?.connection, secrets);
    // An error reply changed nothing; any other end after the send is unknown.
    if (write && sentAt !== undefined && !(error instanceof RedisServerError)) {
      // A reply past the reader's bounds came, but its end cannot be read.
      const limit = error instanceof RedisConnectionError && error.failure === 'limit';
      return unknown(limit ? REDIS_UNKNOWN_LIMIT_TEXT : REDIS_UNKNOWN_TEXT);
    }
    if (error instanceof RedisServerError) {
      return failed(QUERY_FAILED, scrub(error.message), false, error.prefix);
    }
    if (error instanceof RedisConnectionError) {
      // A reply past the reader's bounds fails the same way again.
      if (error.failure === 'limit') return failed(QUERY_FAILED, scrub(error.message), false);
      // A refused connect never opened the connection: nothing was sent.
      if (lease === undefined && refusedConnect('redis', error)) {
        return failed(CONNECTION_REFUSED, scrub(error.message), true);
      }
      return failed(CONNECTION_LOST, scrub(error.message), true);
    }
    const message = error instanceof Error ? error.message : String(error);
    return failed(QUERY_FAILED, scrub(message), false);
  } finally {
    lease?.release();
  }
}
