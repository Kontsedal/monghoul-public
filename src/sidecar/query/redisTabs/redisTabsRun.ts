/**
 * The Redis console's Run. The checks come before any registration: an open, readable console of a Redis profile this build
 * runs, no assistant's review of the tab pending, the saved revision, and the offsets inside the
 * saved text. The route then picks the statement as the editor marks it (`pickRedisStatement`) and
 * plans it.
 *
 * A write that is destructive, or on a write-protected profile, runs only with the user's review:
 * `prepareWriteReview` plans the same text, reads the keys only
 * the server can check, and answers the review with a single-use token bound to the request's
 * digest; `execute` reads those keys again and consumes the token before anything registers. A
 * text changed after the review is a new request and is classified again.
 *
 * A text the plan refuses still goes to the coordinator, whose executor refuses it again and
 * stores the refusal on the tab, so the Query Error panel shows the table's words.
 * Nothing reaches the server. Stop is `tab.stopOperation`, as for every tab.
 */
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { isRedisTableWord } from '@shared/providers/redis/redisCommandTable';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import {
  hasHiddenRedisParts,
  REDACTED_COMMAND_TEXT
} from '@shared/providers/redis/redisRedactionMarks';
import { pickRedisStatement, redisStatements } from '@shared/providers/redis/redisStatements';
import type { RedisRunAnswer } from '@shared/providers/redis/redisTab';
import type { RedisReviewCode, RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import type {
  CommandProviders,
  CommandRun,
  CommandRunPlan,
  CommandRunProfile
} from '../../providers/command/commandProviders';
import {
  StaleProfileRevisionError,
  StaleRequestRevisionError,
  StatementNotSupportedError,
  WRITE_BUSY_TEXT
} from '../../providers/providerUnavailable';
import { needsRedisWriteReview, redisCommandNames } from '../../providers/redis/run/redisReview';
import { redisExecutionDigest } from '../../providers/run/requestDigest';
import type { CommandWriteReviewBinding, WriteReviews } from '../../providers/writes/writeReviews';
import { procedure } from '../../trpc';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { UNDER_REVIEW_TEXT } from '../previewProcedures';
import { requireWriteReview } from '../providerWriteReview';
import { runErrorToTRPC, throwUnshownRefusal } from '../runErrors';

export interface RedisTabsRunDeps {
  workspaceModel: Pick<WorkspaceModel, 'getTab' | 'isTabOpen'>;
  /** The command engines; a build with no Redis run refuses. */
  commandProviders?: Pick<CommandProviders, 'of'>;
  approvalBroker?: Pick<ApprovalBroker, 'findByTabId'>;
  /** The review tokens; with none, a write that needs a review is refused. */
  writeReviews?: Pick<WriteReviews, 'prepare' | 'consume'>;
  /** Whether a write runs on the tab now: a review waits until it ends. */
  writeRunning?: (tabId: string) => boolean;
}

const offset = z.number().int().nonnegative();

/** A Run's place in the saved text. */
const runInput = {
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  selectionStart: offset,
  selectionEnd: offset,
  cursorOffset: offset,
  /** The user chose to send a command that holds a log's hidden-part marks as it is. */
  sendHiddenParts: z.boolean().optional()
};

const redisExecuteInput = z.strictObject({
  ...runInput,
  operationId: z.string().min(1).max(200),
  /** The user's review of this write (`prepareWriteReview`), when it needs one. */
  writeReviewToken: z.string().uuid().optional()
});

export const redisPrepareReviewInput = z.strictObject(runInput);

/**
 * The words of a review asked for a command that needs none, with its reason
 * `write-review-not-needed`: the window then sends the Run once with no token.
 */
export const NO_REVIEW_TEXT = 'This command needs no confirmation now. Run it again.';
/** The words of a Run whose keys could not be read: nothing was sent. */
export const REVIEW_READ_FAILED_TEXT =
  'Monghoul could not read the keys this command may overwrite, so it did not send it. Check the connection and run it again.';
/** The time the review's read of the keys may take. */
export const REVIEW_READ_MS = 5000;

/** The words of a Run with no command at the caret or in the selection. */
export const NO_COMMAND_TEXT = 'There is no command to run.';

/** An open, readable console of the tab ID, with the run of a build that has Redis's. */
async function consoleOf(deps: RedisTabsRunDeps, tabId: string) {
  const tab = await deps.workspaceModel.getTab(tabId);
  if (
    tab?.type !== 'redis' ||
    tab.view !== 'console' ||
    !(await deps.workspaceModel.isTabOpen(tabId))
  ) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Redis console ${tabId} not found` });
  }
  if (tab.unavailable) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This tab cannot be read.' });
  }
  const run = deps.commandProviders?.of(REDIS_PROVIDER_ID)?.run;
  if (!run) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This build does not run Redis commands.'
    });
  }
  return { tab, run };
}

/** The plan of a picked text, or the refused policy that lets the executor store the refusal. */
function planned(run: CommandRun, text: string, database: string) {
  try {
    return run.plan(text, { database, caller: 'user' });
  } catch (error) {
    if (!(error instanceof StatementNotSupportedError)) throw error;
    return null;
  }
}

/** The checks, the picked text, the profile and the plan of a Run, before anything registers. */
async function plannedConsoleRun(
  deps: RedisTabsRunDeps,
  input: z.infer<typeof redisPrepareReviewInput>
) {
  const { tab, run } = await consoleOf(deps, input.tabId);
  // An assistant's command under review runs only through its claim.
  if (deps.approvalBroker?.findByTabId(tab.id)?.status === 'pending') {
    throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
  }
  const revision = tab.console?.requestRevision ?? 1;
  if (revision !== input.expectedRequestRevision) {
    const cause = new StaleRequestRevisionError(tab.id, revision);
    throw new TRPCError({ code: 'CONFLICT', message: cause.message, cause });
  }
  const source = tab.console?.text ?? '';
  if (Math.max(input.selectionStart, input.selectionEnd, input.cursorOffset) > source.length) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'The offsets must be inside the saved text'
    });
  }
  const picked = pickRedisStatement(source, {
    start: Math.min(input.selectionStart, input.selectionEnd),
    end: Math.max(input.selectionStart, input.selectionEnd),
    caret: input.cursorOffset
  });
  if (!picked) throw new TRPCError({ code: 'BAD_REQUEST', message: NO_COMMAND_TEXT });
  // A command opened from the log holds `<N bytes>` or `<hidden>` where it hid a part. Sent as
  // it is, each mark is an argument, so the window asks first. A literal value of
  // that shape is legal, so the user may send it.
  if (!input.sendHiddenParts && hasHiddenRedisParts(picked.text)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: REDACTED_COMMAND_TEXT,
      cause: new StatementNotSupportedError('hidden-parts', REDACTED_COMMAND_TEXT)
    });
  }
  // The plan first: a text the analysis refuses stores its refusal with a profile read that asks
  // no password, so it never asks for one.
  const plan = planned(run, picked.text, tab.database);
  const readProfile = plan === null && run.profileForRefusal ? run.profileForRefusal : run.profile;
  const profile = await readProfile(tab.connectionId).catch((error: unknown) => {
    if (error instanceof StaleProfileRevisionError) {
      throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
    }
    throw error;
  });
  const origin: 'user' | 'mcp' = tab.origin === 'mcp' ? 'mcp' : 'user';
  const request: CommandRequest = {
    version: 1,
    providerId: REDIS_PROVIDER_ID,
    kind: 'command',
    database: tab.database,
    text: picked.text
  };
  return { tab, run, revision, picked, profile, origin, plan, request };
}

/**
 * Whether a planned write needs the user's review, with the reasons the server's keys add: read
 * here, so `prepareWriteReview` and `execute` each read the keys as they are then. The
 * inspector's plans take the same rule.
 */
export async function reviewOf(
  run: CommandRun,
  plan: CommandRunPlan | null,
  profile: CommandRunProfile,
  database: string
) {
  // A read-only profile refuses the write before the run: no key read reaches the server.
  if (plan?.facts.commandClass !== 'write' || profile.target.config.accessMode === 'read-only') {
    return { needed: false, destructive: false, reasons: [] as { code: string; label: string }[] };
  }
  let dynamic: { code: string; label: string }[];
  try {
    dynamic =
      (await run.dynamicReasons?.(plan, profile, database, AbortSignal.timeout(REVIEW_READ_MS))) ??
      [];
  } catch {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REVIEW_READ_FAILED_TEXT });
  }
  const reasons = [...run.reasons(plan), ...dynamic];
  const destructive = plan.facts.destructive || reasons.length > 0;
  return {
    needed: needsRedisWriteReview({ commandClass: 'write', destructive }, profile),
    destructive,
    reasons
  };
}

/** What a Redis review token is bound to: the tab, its revision and the request. */
function bindingOf(
  tab: { id: string },
  revision: number,
  profile: CommandRunProfile,
  plan: CommandRunPlan,
  request: CommandRequest,
  origin: 'user' | 'mcp',
  reasons: readonly { code: string }[]
): CommandWriteReviewBinding {
  return {
    engine: 'command',
    tabId: tab.id,
    requestRevision: revision,
    subject: null,
    requestDigest: redisExecutionDigest({
      connectionId: profile.id,
      configRevision: profile.target.revision,
      request,
      accessMode: profile.target.config.accessMode,
      commandClass: plan.facts.commandClass,
      origin
    }),
    connectionId: profile.id,
    database: request.database,
    configRevision: profile.target.revision,
    reasons: reasons
      .map((reason) => reason.code)
      .sort()
      .join(',')
  };
}

/**
 * The user's review of a console write (`redisTabs.prepareWriteReview`): after the window asks,
 * it plans the text as `execute` does and answers what the confirm shows, with the token the next
 * Run sends. A command that needs no review is BAD_REQUEST. Nothing runs.
 */
export function redisPrepareReviewProcedure(deps: RedisTabsRunDeps) {
  return procedure
    .input(redisPrepareReviewInput)
    .mutation(async ({ input }): Promise<RedisWriteReview> => {
      const { tab, run, revision, profile, origin, plan, request } = await plannedConsoleRun(
        deps,
        input
      );
      const review = await reviewOf(run, plan, profile, tab.database);
      if (!plan || !review.needed || !deps.writeReviews) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: NO_REVIEW_TEXT,
          cause: new StatementNotSupportedError('write-review-not-needed', NO_REVIEW_TEXT)
        });
      }
      if (deps.writeRunning?.(tab.id)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: WRITE_BUSY_TEXT });
      }
      const { token, expiresAt } = deps.writeReviews.prepare(
        bindingOf(tab, revision, profile, plan, request, origin, review.reasons)
      );
      const change = run.change(plan);
      return {
        token,
        expiresAt,
        text: change.text,
        command: change.command,
        commands: change.commands,
        commandNames: redisCommandNames(plan.text),
        keyCount: change.keyCount ?? 0,
        reasons: review.reasons.map((reason) => reason.code as RedisReviewCode),
        reasonLabels: review.reasons.map((reason) => reason.label),
        writeProtected: profile.writeProtection,
        connectionName: profile.name,
        database: tab.database
      };
    });
}

/** The console's Run procedure (`redisTabs.execute`). */
export function redisExecuteProcedure(deps: RedisTabsRunDeps) {
  return procedure.input(redisExecuteInput).mutation(async ({ input }): Promise<RedisRunAnswer> => {
    const { tab, run, revision, picked, profile, origin, plan, request } = await plannedConsoleRun(
      deps,
      input
    );
    // A write that needs the user's review runs only with its token, consumed here before
    // anything registers.
    const review = await reviewOf(run, plan, profile, tab.database);
    if (plan && review.needed) {
      try {
        requireWriteReview(
          deps.writeReviews,
          input.writeReviewToken,
          bindingOf(tab, revision, profile, plan, request, origin, review.reasons)
        );
      } catch (error) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: (error as Error).message,
          cause: error
        });
      }
    }
    // A refused text names no argument: the policy holds its command when the table knows the
    // word, else the word "Redis" alone.
    const word = plan ? null : redisStatements(picked.text)[0]?.command;
    const policy = plan
      ? run.policyOf(plan, origin, revision, review.needed, review.destructive)
      : {
          commandClass: 'read',
          command: word && isRedisTableWord(word) ? word : 'Redis',
          logOrigin: origin,
          requestRevision: revision,
          // The executor refuses it even if its own plan takes the text.
          refused: true as const
        };
    const outcome = await run
      .run({
        operationId: input.operationId,
        tabId: tab.id,
        profile,
        configRevision: profile.target.revision,
        request,
        origin,
        owner: { kind: 'user' },
        authorization: { kind: 'user' },
        policy,
        // Redis's bounds are the keep mode's constants; the limit is the item cap.
        executionOptions: {
          resultLimit: RD_CONSOLE_REPLY.items,
          timeoutMs: profile.target.config.queryTimeoutMs
        },
        publication: 'query-result'
      })
      .catch((error: unknown) => runErrorToTRPC(error));
    throwUnshownRefusal(outcome);
    return {
      operationId: outcome.operationId,
      status: outcome.state === 'rejected' ? 'rejected' : outcome.status,
      result: outcome.result,
      statement: { startUtf16: picked.startUtf16, endUtf16: picked.endUtf16 }
    };
  });
}
