/**
 * The server's own list of commands, as a second check before a command is sent. A bare `COMMAND`
 * answers on every version from 6.2
 * and, on 7.0 and newer, holds each container's subcommands; it is read once a profile revision
 * and kept in memory. The check refuses a command the server does not know, a read the server
 * flags `write`, an admin command the table does not allow by name, and inside MULTI a command the
 * server flags `no_multi` or `blocking`. A server that refuses `COMMAND` leaves the table to decide
 * alone. `redisServerKeys` asks `COMMAND GETKEYS` for a command's keys without running it.
 */

import type { RedisClassified } from '@shared/providers/redis/redisClassify';
import { REDIS_REFUSAL_WORDS } from '@shared/providers/redis/redisCommandTable';
import type { RedisRefusalCode } from '@shared/providers/redis/redisCommandTypes';
import { RedisConnectionError } from '../client/redisErrors';
import type { RedisArgument, RedisReply } from '../client/redisReplies';

/** One command of the server: its flags and its ACL categories. */
interface RedisServerCommand {
  flags: ReadonlySet<string>;
  categories: ReadonlySet<string>;
}

/** The server's commands by lower-case name, a subcommand as `config|get`. */
export type RedisServerCommands = ReadonlyMap<string, RedisServerCommand>;

const decoder = new TextDecoder();

function textOf(reply: RedisReply | undefined): string | null {
  if (!reply) return null;
  if (reply.kind === 'simple' || reply.kind === 'bulk') return decoder.decode(reply.bytes);
  return null;
}

const itemsOf = (reply: RedisReply | undefined): RedisReply[] | null =>
  reply && (reply.kind === 'array' || reply.kind === 'set') ? reply.items : null;

/** The words of a list of simple strings; a word that is not text is left out. */
const wordsOf = (reply: RedisReply | undefined) =>
  new Set(
    (itemsOf(reply) ?? []).flatMap((item) => textOf(item) ?? []).map((word) => word.toLowerCase())
  );

function add(into: Map<string, RedisServerCommand>, row: RedisReply): void {
  const items = itemsOf(row);
  // A command is at least its name, arity, flags, first, last and step; another shape is skipped.
  if (!items || items.length < 6) return;
  const name = textOf(items[0]);
  if (name === null) return;
  into.set(name.toLowerCase(), { flags: wordsOf(items[2]), categories: wordsOf(items[6]) });
  for (const sub of itemsOf(items[9]) ?? []) add(into, sub);
}

/** The commands of a `COMMAND` reply, RESP3 or RESP2, or null when the server refused it. */
export function parseServerCommands(reply: RedisReply): RedisServerCommands | null {
  const rows = itemsOf(reply);
  if (!rows) return null;
  const commands = new Map<string, RedisServerCommand>();
  for (const row of rows) add(commands, row);
  return commands;
}

/**
 * The server's entry for a table name, and whether it is the container's: on 6.2 a subcommand
 * falls back to its container, whose flags are not the subcommand's.
 */
function serverEntry(
  server: RedisServerCommands,
  name: string
): { own: RedisServerCommand; container: boolean } | undefined {
  const [container, sub] = name.toLowerCase().split(' ');
  const exact = server.get(sub === undefined ? (container as string) : `${container}|${sub}`);
  if (exact) return { own: exact, container: false };
  const parent = sub === undefined ? undefined : server.get(container as string);
  return parent ? { own: parent, container: true } : undefined;
}

const refusal = (code: RedisRefusalCode) => ({ code, text: REDIS_REFUSAL_WORDS[code] });

/**
 * The server's word on a classed command, or null to send it. With no server list (a refusal of
 * `COMMAND`, a proxy) the table decides alone.
 */
export function checkAgainstServer(
  command: Extract<RedisClassified, { ok: true }>,
  server: RedisServerCommands | null,
  context: { inMulti: boolean }
): { code: RedisRefusalCode; text: string } | null {
  if (server === null) return null;
  const found = serverEntry(server, command.name);
  if (!found) return refusal('server-unknown');
  const { own, container } = found;
  if (command.commandClass === 'read' && !command.entry.marks.byArgs && own.flags.has('write')) {
    return refusal('server-write');
  }
  // A container's admin flag says nothing of its read subcommands, such as CLIENT INFO on 6.2; a
  // write is refused by it all the same.
  const adminOnly = container && command.commandClass === 'read';
  if (
    !adminOnly &&
    !command.entry.marks.allowAdmin &&
    (own.flags.has('admin') || own.categories.has('@dangerous'))
  ) {
    return refusal('server-admin');
  }
  if (context.inMulti && own.flags.has('no_multi')) return refusal('no-multi');
  // The server flags XREAD blocking whatever its arguments; it waits only with BLOCK.
  if (context.inMulti && own.flags.has('blocking') && command.blocking) {
    return refusal('blocking-in-multi');
  }
  return null;
}

/** The profiles whose server lists are kept: the oldest goes first past this. */
const KEPT = 32;

/**
 * The server lists of the profiles, one read of `COMMAND` a profile revision, shared by the callers
 * that ask while it runs. A failed read keeps nothing, so the next caller reads again.
 */
export class RedisServerCommandsCache {
  readonly #lists = new Map<string, Promise<RedisServerCommands | null>>();

  readonly #read: (connectionId: string) => Promise<RedisReply>;

  constructor(read: (connectionId: string) => Promise<RedisReply>) {
    this.#read = read;
  }

  of(connectionId: string, revision: number): Promise<RedisServerCommands | null> {
    const key = `${connectionId}\u0000${revision}`;
    const kept = this.#lists.get(key);
    if (kept) return kept;
    // A refused `COMMAND` answers an error, which keeps null for the revision; a failed read keeps
    // nothing, and a newer read of the same key stays. A connection that fails fails the caller
    // too: a run would only connect again and wait twice.
    const list: Promise<RedisServerCommands | null> = this.#read(connectionId).then(
      parseServerCommands,
      (error: unknown) => {
        if (this.#lists.get(key) === list) this.#lists.delete(key);
        if (error instanceof RedisConnectionError) throw error;
        return null;
      }
    );
    if (this.#lists.size >= KEPT) this.#lists.delete(this.#lists.keys().next().value as string);
    this.#lists.set(key, list);
    return list;
  }
}

/**
 * A command's keys as the server finds them, with `COMMAND GETKEYS`, which never runs the command.
 * The server answers an error for a command with no keys or bad arguments.
 */
export async function redisServerKeys(
  send: (args: readonly RedisArgument[]) => Promise<RedisReply>,
  args: readonly Uint8Array[]
): Promise<{ keys: Uint8Array[] } | { none: true } | { error: string }> {
  const reply = await send(['COMMAND', 'GETKEYS', ...args]);
  if (reply.kind === 'error') {
    const words = decoder.decode(reply.bytes);
    return /no key arguments|Invalid arguments/i.test(words) ? { none: true } : { error: words };
  }
  const keys = (itemsOf(reply) ?? []).flatMap((item) =>
    item.kind === 'bulk' || item.kind === 'simple' ? [item.bytes] : []
  );
  return keys.length === 0 ? { none: true } : { keys };
}
