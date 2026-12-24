/**
 * The `MATCH` of a key scan. Redis before 6.0.18, 6.2.11 or 7.0.9 matches a glob by
 * backtracking, so a pattern of several `*` against long keys can hang `SCAN` for every client
 * (CVE-2022-36021). One `*` is linear, so such a pattern goes to the server as `MATCH`. A pattern
 * with more asks the server's name and version with a bare `HELLO`, which changes nothing on the
 * connection: Valkey and a Redis with the fix get `MATCH`; any other server, or no answer, gets no
 * `MATCH`, and Monghoul matches each key itself with the server's glob rules. The scan then reads
 * empty batches with a live cursor, as the TYPE filter does.
 */
import { helloOf } from '../client/redisConnection';
import { type RedisReply, replyText } from '../client/redisReplies';

/** One part of a glob: any bytes, any one byte, one byte, or a class of bytes. */
type GlobPart =
  | { kind: 'star' }
  | { kind: 'any' }
  | { kind: 'byte'; byte: number }
  | { kind: 'class'; negate: boolean; ranges: [number, number][] };

const BACKSLASH = 0x5c;

/**
 * A byte as the server's `char` reads it in a class range: signed, so 0x80 to 0xff are -128 to -1.
 * `[A-\xc3]` is then -61 to 65, as on the server.
 */
const signed = (byte: number) => (byte > 0x7f ? byte - 0x100 : byte);

/** The parts of a pattern, read as `stringmatchlen` reads it (Redis `util.c`). */
export function globParts(pattern: string): GlobPart[] {
  const bytes = new TextEncoder().encode(pattern);
  const parts: GlobPart[] = [];
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at]!;
    if (byte === 0x2a) {
      // Stars in a row are one star.
      if (parts.at(-1)?.kind !== 'star') parts.push({ kind: 'star' });
    } else if (byte === 0x3f) {
      parts.push({ kind: 'any' });
    } else if (byte === 0x5b) {
      at++;
      const negate = bytes[at] === 0x5e;
      if (negate) at++;
      const ranges: [number, number][] = [];
      // The class ends at `]`, or at the pattern's end with what it read.
      for (; at < bytes.length; at++) {
        const one = bytes[at]!;
        if (one === BACKSLASH && at + 1 < bytes.length) {
          at++;
          ranges.push([signed(bytes[at]!), signed(bytes[at]!)]);
        } else if (one === 0x5d) {
          break;
        } else if (at + 2 < bytes.length && bytes[at + 1] === 0x2d) {
          const start = signed(one);
          const end = signed(bytes[at + 2]!);
          ranges.push(start <= end ? [start, end] : [end, start]);
          at += 2;
        } else {
          ranges.push([signed(one), signed(one)]);
        }
      }
      parts.push({ kind: 'class', negate, ranges });
    } else if (byte === BACKSLASH && at + 1 < bytes.length) {
      at++;
      parts.push({ kind: 'byte', byte: bytes[at]! });
    } else {
      parts.push({ kind: 'byte', byte });
    }
  }
  return parts;
}

/** Whether one part takes one byte of the key. */
function takes(part: Exclude<GlobPart, { kind: 'star' }>, byte: number): boolean {
  if (part.kind === 'any') return true;
  if (part.kind === 'byte') return part.byte === byte;
  const value = signed(byte);
  const inside = part.ranges.some(([start, end]) => value >= start && value <= end);
  return part.negate ? !inside : inside;
}

/**
 * Whether a key matches the parts, case-sensitive as `SCAN MATCH` is. The last star is the only
 * one tried again, so the cost is at most the pattern's length times the key's length.
 */
export function globMatches(parts: readonly GlobPart[], key: Uint8Array): boolean {
  let p = 0;
  let k = 0;
  let starAt = -1;
  let starKey = 0;
  while (k < key.length) {
    const part = parts[p];
    if (part !== undefined && part.kind !== 'star' && takes(part, key[k]!)) {
      p++;
      k++;
    } else if (part?.kind === 'star') {
      starAt = p;
      starKey = k;
      p++;
    } else if (starAt !== -1) {
      p = starAt + 1;
      starKey++;
      k = starKey;
    } else {
      return false;
    }
  }
  while (parts[p]?.kind === 'star') p++;
  return p === parts.length;
}

/** The servers whose glob does not backtrack: Valkey, and Redis 6.0.18, 6.2.11, 7.0.9 or later. */
export function matchIsLinear(hello: Readonly<Record<string, string>>): boolean {
  if (hello['server'] === 'valkey') return true;
  if (hello['server'] !== 'redis') return false;
  const [major = 0, minor = 0, patch = 0] = (hello['version'] ?? '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  if (major !== 6 && major !== 7) return major > 7;
  if (major === 7) return minor > 0 || patch >= 9;
  if (minor === 0) return patch >= 18;
  if (minor === 2) return patch >= 11;
  // No Redis 6.1 or 6.3 shipped; a fork that says it is one is not known to have the fix.
  return false;
}

/**
 * The server's name and version from `INFO server`, for a Redis 6.0 that has no bare HELLO.
 * Valkey names itself in `server_name` or `valkey_version`.
 */
function infoServerOf(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && !line.startsWith('#')) fields[line.slice(0, colon)] = line.slice(colon + 1);
  }
  const valkey = fields['server_name'] === 'valkey' || fields['valkey_version'] !== undefined;
  return {
    server: valkey ? 'valkey' : 'redis',
    version: (valkey ? fields['valkey_version'] : undefined) ?? fields['redis_version'] ?? ''
  };
}

/** The `MATCH` words a scan sends, and whether a key it gets back is one the pattern takes. */
export interface ScanMatch {
  args: string[];
  keeps(key: Uint8Array): boolean;
}

const EVERY: ScanMatch = { args: [], keeps: () => true };

/**
 * The `MATCH` of `pattern`. `send` sends one command on the scan's connection and answers
 * its reply. It runs only for a pattern with more than one `*`: a bare `HELLO`, and on an error
 * (Redis 6.0 has no bare HELLO) `INFO server`.
 */
export async function scanMatchOf(
  pattern: string,
  send: (command: string[]) => Promise<RedisReply | undefined>
): Promise<ScanMatch> {
  if (pattern === '' || pattern === '*') return EVERY;
  const parts = globParts(pattern);
  const server: ScanMatch = { args: ['MATCH', pattern], keeps: () => true };
  if (parts.filter((part) => part.kind === 'star').length <= 1) return server;
  const ask = async (command: string[]) => {
    try {
      const reply = await send(command);
      return reply && reply.kind !== 'error' ? reply : undefined;
    } catch {
      return undefined;
    }
  };
  const hello = await ask(['HELLO']);
  if (hello) return matchIsLinear(helloOf(hello)) ? server : localOf(parts);
  const info = await ask(['INFO', 'server']);
  if (info && matchIsLinear(infoServerOf(replyText(info)))) return server;
  return localOf(parts);
}

/** No MATCH: Monghoul keeps each key that the parts take. */
const localOf = (parts: readonly GlobPart[]): ScanMatch => ({
  args: [],
  keeps: (key) => globMatches(parts, key)
});
