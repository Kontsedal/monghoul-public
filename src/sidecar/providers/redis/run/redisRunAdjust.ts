/**
 * What a console run changes in what it sends, and says so. Pure; the typed text and stored request
 * stay as typed.
 * - COUNT: a `SCAN`/`HSCAN`/`SSCAN`/`ZSCAN` COUNT over 5,000 sends 5,000 (`count-cap`).
 * - Block time: a waiting command sends at most the limit's time left less 500 ms, at least 1 ms,
 *   so the server's empty answer beats the deadline; `0` (forever) always becomes that time.
 *   `BLOCK` is in milliseconds, `BLPOP` and the other pops in seconds; a non-number is left for the
 *   server's error.
 * - A command that reads a whole key gets a slow-read notice, once a run.
 * Notices hold numbers only, never a key or value.
 */

import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { RD_CONSOLE_NOTICES, RD_SCAN_COUNT } from '@shared/providers/redis/redisLimits';
import type { RedisNotice } from '@shared/providers/redis/redisResult';

/** The time a block keeps free before the deadline, for the server's own answer. */
export const BLOCK_MARGIN_MS = 500;

const TIME = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;

export const SLOW_READ_TEXT =
  'The server reads the whole key for this command, so it can take long on a large key.';

export interface RedisAdjusted {
  /** The commands to send: the typed ones, with the adjusted arguments replaced. */
  commands: Uint8Array[][];
  notices: RedisNotice[];
  /** A command of the run waits on the server: a Stop unblocks it first. */
  blocking: boolean;
  /** A command of the run reads a whole key: a Stop says the server may finish it. */
  slow: boolean;
}

const encode = (text: string) => new TextEncoder().encode(text);
const textOf = (bytes: Uint8Array | undefined) =>
  bytes === undefined ? '' : Buffer.from(bytes).toString('latin1');

/** A number of `digits` for a notice; a very long one is not repeated. */
const shown = (digits: string) => (digits.length > 20 ? 'the typed value' : digits);

/** The commands of a run as it sends them, and what it says of them. */
export function applyAdjustments(
  commands: readonly (readonly Uint8Array[])[],
  remainingMs: number
): RedisAdjusted {
  const notices: RedisNotice[] = [];
  let blocking = false;
  let slow = false;
  const sent = commands.map((typed) => {
    const args = [...typed];
    const classified = classifyRedisCommand(args);
    if (!classified.ok) return args;
    slow ||= classified.slow;
    for (const adjust of classified.adjust) {
      const at = adjust.at;
      if (adjust.kind === 'count-cap') {
        notices.push({
          code: 'count-cut',
          text: `COUNT ${shown(textOf(args[at]))} was cut to ${RD_SCAN_COUNT.max}.`
        });
        args[at] = encode(adjust.to);
        continue;
      }
      const typedText = textOf(args[at]);
      if (!TIME.test(typedText)) continue;
      blocking = true;
      const millis = classified.entry.marks.blocking === 'BLOCK';
      const typedMs = Number(typedText) * (millis ? 1 : 1000);
      const limitMs = Math.max(1, Math.floor(remainingMs - BLOCK_MARGIN_MS));
      if (typedMs !== 0 && typedMs <= limitMs) continue;
      const value = millis ? String(limitMs) : String(limitMs / 1000);
      const unit = millis ? 'ms' : 'seconds';
      const from =
        typedMs === 0
          ? 'A wait with no end'
          : typedText.length > 20
            ? 'The typed wait'
            : `A wait of ${typedText} ${unit}`;
      notices.push({
        code: 'block-cut',
        text: `${from} was cut to ${value} ${unit}, the time left of the command time limit.`
      });
      args[at] = encode(value);
    }
    return args;
  });
  if (slow) notices.push({ code: 'slow-read', text: SLOW_READ_TEXT });
  return { commands: sent, notices: notices.slice(0, RD_CONSOLE_NOTICES.items), blocking, slow };
}

/** Whether a command of the run waits on the server with a time it typed. */
export function waitsOnServer(commands: readonly (readonly Uint8Array[])[]): boolean {
  return applyAdjustments(commands, Number.POSITIVE_INFINITY).blocking;
}
