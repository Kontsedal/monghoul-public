/**
 * The command provider table: one adapter for each command engine, beside the SQL table
 * (`sql/run/sqlProviders.ts`), so the routes and MCP tools that serve a command engine ask the table
 * for the profile's engine and never test a provider ID. A command engine has no SQL text, no
 * statement offsets, no bound parameters, no session and no script: an adapter holds its request
 * schema and its run, whose plan tokenizes and classes the text (the engine's command table).
 * The runtime builds the table (`commandProviderTable.ts`); a test passes another adapter
 * through the runtime's options.
 */
import type { CommandProviderId, CommandRequest } from '@shared/providers/command/commandRequest';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type z from 'zod';
import type { CoordinatedOutcome } from '../run/queryRunCoordinator';
import type { QueryRunInput } from '../run/queryRunTypes';

/** What a planned text is, for the run, the review and the log. */
interface CommandPlanFacts {
  commandClass: 'read' | 'write';
  /** The command's name for the header, such as HGETALL; never an argument. */
  command: string;
  /** The write needs the user's review whatever the profile says. */
  destructive: boolean;
}

/** A planned text: the exact text that runs, how many commands it holds, and its facts. */
export interface CommandRunPlan {
  text: string;
  commands: number;
  facts: CommandPlanFacts;
}

/** Why a planned write needs the user's review: the engine's reason code and its label. */
export interface CommandReviewReason {
  code: string;
  label: string;
}

/**
 * What a review shows of a planned write: the commands with their exact arguments as
 * escaped bytes, their count and, when the engine can tell, how many keys they change.
 */
interface CommandReviewChange {
  text: string;
  command: string;
  commands: number;
  keyCount?: number;
}

/** The saved profile of a run, as the shared code reads it. An engine's profile holds more. */
export interface CommandRunProfile {
  id: string;
  providerId: CommandProviderId;
  name: string;
  target: {
    connectionId: string;
    revision: number;
    config: { queryTimeoutMs: number; accessMode: 'read-only' | 'read-write' };
  };
  /** The profile's write protection: a write needs the user's review. */
  writeProtection: boolean;
}

/** The engine's run policy for the executor, as `SqlRunPolicy`. */
type CommandRunPolicy = object;

export type CommandRunInput = QueryRunInput<CommandRequest, CommandRunPolicy, CommandRunProfile>;

/** The run of a command text: the console's route, MCP's `query_execute` and a review's claim. */
export interface CommandRun {
  /**
   * The plan of `text`: its commands, their class and the review's facts. Throws
   * `StatementNotSupportedError` for a refused command.
   * Synchronous: the engine's tokenizer and command table are its own code.
   */
  plan(text: string, options: { database: string; caller: 'user' | 'mcp' }): CommandRunPlan;
  /**
   * The run policy of a planned text, for the executor. `destructive` is the route's word when the
   * server's keys made the write destructive; absent, the plan's facts say it.
   */
  policyOf(
    plan: CommandRunPlan,
    logOrigin: 'user' | 'mcp',
    requestRevision?: number,
    reviewed?: boolean,
    destructive?: boolean
  ): CommandRunPolicy;
  /** Why a planned write needs the user's review, from its arguments alone; none for a read. */
  reasons(plan: CommandRunPlan): CommandReviewReason[];
  /**
   * The reasons only the server's keys can give, read on the database's browse connection: RENAME
   * onto a key that exists, for one. A read that fails is a reason too.
   */
  dynamicReasons?(
    plan: CommandRunPlan,
    profile: CommandRunProfile,
    database: string,
    signal?: AbortSignal
  ): Promise<CommandReviewReason[]>;
  /** What the review shows of a planned write. */
  change(plan: CommandRunPlan): CommandReviewChange;
  /** The saved profile with its target, as `SqlRun.profile`. */
  profile(connectionId: string): Promise<CommandRunProfile>;
  /**
   * The profile with no password check, for a text the plan refused: the refusal is stored and
   * nothing connects, so it asks no password.
   */
  profileForRefusal?(connectionId: string): Promise<CommandRunProfile>;
  run(input: CommandRunInput): Promise<CoordinatedOutcome<RedisResult>>;
  /** The write receipt of an operation ID, or null. */
  receiptOf?(operationId: string): { submittedDigest: string; requesterId?: string } | null;
}

/** One command engine's adapter. A part the engine or the build does not have is absent. */
export interface CommandProviderAdapter {
  readonly providerId: CommandProviderId;
  /** The engine's name in a refusal, such as Redis. */
  readonly displayName: string;
  readonly requestSchema: z.ZodType<CommandRequest>;
  readonly run?: CommandRun;
}

/** The command engines of one runtime, by provider ID. */
export interface CommandProviders {
  of(providerId: string | undefined): CommandProviderAdapter | undefined;
  readonly ids: readonly CommandProviderId[];
}

/** A table of adapters; a second adapter of one provider is a programming error. */
export function createCommandProviders(
  adapters: readonly CommandProviderAdapter[]
): CommandProviders {
  const byId = new Map<string, CommandProviderAdapter>();
  for (const adapter of adapters) {
    if (byId.has(adapter.providerId)) {
      throw new Error(`Two command adapters for ${adapter.providerId}`);
    }
    byId.set(adapter.providerId, adapter);
  }
  return {
    of: (providerId) => (providerId === undefined ? undefined : byId.get(providerId)),
    ids: [...byId.keys()] as CommandProviderId[]
  };
}
