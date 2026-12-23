/**
 * The server information of a Redis profile: one read on the browse connection of eight
 * `INFO <section>` commands. One section a command, because
 * the `INFO a b c` form needs Redis 7.0 and the floor is 6.2 (`redisTest.ts`). A section the user
 * may not read (NOPERM) is in `denied`, and one that fails another way, such as on a proxy, is in
 * `failed`; the others still show. On the fixture the writer, the read-only user
 * and the scoped user may run no INFO at all. A section's rows are its `key:value` lines, at most
 * `SECTION_TEXT_MAX` characters of them, and `cut` says when it stopped. INFO holds no password.
 */
import type { RedisServerInfo } from '@shared/providers/redis/redisCatalog';
import { serverErrorOf } from '../client/redisErrors';
import { replyText } from '../client/redisReplies';
import type { RedisRead } from './redisCatalog';

/** The sections, in the order the window shows them. */
export const REDIS_INFO_SECTIONS = [
  'server',
  'clients',
  'memory',
  'persistence',
  'stats',
  'replication',
  'keyspace',
  'modules'
] as const;

/** The most text of one section's rows; Valkey's and Redis's largest is under 2 KiB. */
const SECTION_TEXT_MAX = 4096;

/** The `key:value` rows of one section's text, up to `SECTION_TEXT_MAX` characters. */
export function infoRows(text: string): { rows: [string, string][]; cut: boolean } {
  const rows: [string, string][] = [];
  let size = 0;
  for (const line of text.split(/\r?\n/)) {
    // A blank line and a `# Section` header have no `key:` part.
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    size += line.length;
    if (size > SECTION_TEXT_MAX) return { rows, cut: true };
    rows.push([line.slice(0, colon), line.slice(colon + 1)]);
  }
  return { rows, cut: false };
}

/** The server's sections, read on the profile's own database. */
export async function readRedisServerInfo(
  read: RedisRead,
  own: number,
  now: () => number = Date.now
): Promise<Omit<RedisServerInfo, 'providerId'>> {
  const replies = await read(
    own,
    REDIS_INFO_SECTIONS.map((section) => ['INFO', section])
  );
  const sections: RedisServerInfo['sections'] = [];
  const denied: string[] = [];
  const failed: RedisServerInfo['failed'] = [];
  for (const [i, name] of REDIS_INFO_SECTIONS.entries()) {
    const reply = replies[i];
    if (!reply) continue;
    if (reply.kind === 'error') {
      const error = serverErrorOf(reply, []);
      if (error.prefix === 'NOPERM') denied.push(name);
      else failed.push({ name, error: error.message });
      continue;
    }
    sections.push({ name, ...infoRows(replyText(reply)) });
  }
  return { sections, denied, failed, observedAt: now() };
}
