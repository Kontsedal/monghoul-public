/**
 * The plan of a console text: one command or one MULTI block, classed by the table before anything
 * is sent. Synchronous, like `CommandRun.plan`; the server's own list is checked separately before
 * the send (`checkAgainstServer`). A block is MULTI, commands, EXEC and nothing after; one refused
 * command refuses it, and so does a blocking command (the server would not wait). Its class is its
 * highest command's. Argument-only destructive reasons are `redisReviewStatic`; key reasons are
 * the route's (`redisDynamicReasons`).
 */

import { classifyRedisCommand, type RedisClassified } from '@shared/providers/redis/redisClassify';
import { REDIS_REFUSAL_WORDS, redisCommandName } from '@shared/providers/redis/redisCommandTable';
import type { RedisRefusalCode } from '@shared/providers/redis/redisCommandTypes';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import type { CommandRunPlan } from '../../command/commandProviders';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { redisReviewStatic } from './redisReview';
import { checkAgainstServer, type RedisServerCommands } from './redisServerCommands';

const refuse = (code: RedisRefusalCode, message = REDIS_REFUSAL_WORDS[code]) =>
  new StatementNotSupportedError(code, message);

/** Whether `args` is the one word `word`, as the server folds a name. */
const isOnly = (args: readonly Uint8Array[], word: string) =>
  args.length === 1 && args[0] !== undefined && redisCommandName(args[0]) === word;
const startsWith = (args: readonly Uint8Array[], word: string) =>
  args[0] !== undefined && redisCommandName(args[0]) === word;

/** One command classed, or its refusal thrown. */
function classified(args: readonly Uint8Array[]): Extract<RedisClassified, { ok: true }> {
  const command = classifyRedisCommand(args);
  if (!command.ok) throw refuse(command.code, command.text);
  return command;
}

/** The plan of `text`; throws `StatementNotSupportedError` with the reason of a refusal. */
export function planRedisText(text: string): CommandRunPlan {
  const lines = tokenizeRedisText(text);
  const bad = lines.find((line) => !line.ok);
  // The line and the error, never the text: it may hold a password.
  if (bad && !bad.ok) {
    throw new StatementNotSupportedError('syntax', `Line ${bad.line + 1}: ${bad.error.message}`);
  }
  const commands = lines.flatMap((line) => (line.ok ? [line.args] : []));
  const [first] = commands;
  if (first === undefined) throw refuse('no-command');
  let commandClass: 'read' | 'write';
  let command: string;
  if (startsWith(first, 'MULTI')) {
    const last = commands[commands.length - 1] as Uint8Array[];
    const inner = commands.slice(1, -1);
    if (!isOnly(first, 'MULTI') || commands.length < 2 || !isOnly(last, 'EXEC')) {
      throw refuse('multi-shape');
    }
    if (inner.length === 0) throw refuse('multi-shape', 'The block has no command.');
    if (inner.some((args) => startsWith(args, 'MULTI') || startsWith(args, 'EXEC'))) {
      throw refuse('multi-shape');
    }
    const classes = inner.map(classified);
    // A command that waits with these arguments: XREAD with no BLOCK does not.
    if (classes.some((one) => one.blocking)) {
      throw refuse('blocking-in-multi');
    }
    commandClass = classes.some((one) => one.commandClass === 'write') ? 'write' : 'read';
    command = 'MULTI';
  } else {
    if (commands.length > 1) throw refuse('several-commands');
    const one = classified(first);
    commandClass = one.commandClass;
    command = one.name;
  }
  const destructive = commandClass === 'write' && redisReviewStatic(text).reasons.length > 0;
  return { text, commands: commands.length, facts: { commandClass, command, destructive } };
}

/**
 * The server's word on each command of a text that `planRedisText` planned, the step the executor
 * runs before it sends: the first refusal, or null to send. A text the plan refuses
 * throws its refusal. Inside a block, a command the server flags `no_multi`, and one that waits,
 * is refused. With no server list the table has decided alone.
 */
export function checkPlanAgainstServer(
  text: string,
  server: RedisServerCommands | null
): StatementNotSupportedError | null {
  const commands = tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
  const inMulti = commands[0] !== undefined && startsWith(commands[0], 'MULTI');
  const checked = inMulti ? commands.slice(1, -1) : commands;
  for (const args of checked) {
    const word = checkAgainstServer(classified(args), server, { inMulti });
    if (word) return refuse(word.code, word.text);
  }
  return null;
}
