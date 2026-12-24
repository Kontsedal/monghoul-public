/**
 * Replies read in a keep mode: each command sent at once with its own wait. The plan's check
 * (`redisApplyCheck.ts`) and the browse reads (`redisBrowse.ts`) share it.
 */
import type { RedisConnection } from './redisConnection';
import type { RedisArgument, RedisReply, RespKeep } from './redisReplies';

/** A reply the keep mode cut: a value with its full `size`, or a container it stopped in. */
const isCutReply = (reply: RedisReply) =>
  reply.cutBy !== undefined || ('size' in reply && reply.size !== undefined);

/**
 * The commands sent at once in a keep mode, each with its own wait. A reply cut past the reader's
 * bound ends the connection, so the replies after it fail: the cut one differs already, so the
 * answer ends there, and a caller counts the missing ones as changed. A failure before any cut
 * reply throws.
 */
export async function keptReplies(
  connection: RedisConnection,
  commands: readonly (readonly RedisArgument[])[],
  keep: RespKeep
): Promise<RedisReply[]> {
  const settled = await Promise.allSettled(commands.map((args) => connection.send(args, { keep })));
  const replies: RedisReply[] = [];
  for (const one of settled) {
    if (one.status === 'fulfilled') {
      replies.push(one.value);
      continue;
    }
    if (replies.some(isCutReply)) break;
    throw one.reason;
  }
  return replies;
}
