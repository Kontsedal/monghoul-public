/**
 * A console reply as the result views show it. Pure.
 *
 * - **Raw** is the stored tree as typed JSON: each number its text, so no digit is lost; a byte
 *   string its text when it is UTF-8, else its base64, with its size and `cut` when it holds only
 *   the value's start. A RESP2 flat array of pairs stays an array: the Raw view shows the kind the
 *   server sent.
 * - **The views.** Table for a flat reply (the result has a table), Tree for a container, Raw
 *   always. The default is the first of Table, Tree and Raw the reply offers.
 */

import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import {
  type RedisBytes,
  type RedisReplyJson,
  redisBytesCut
} from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisConsoleResultView } from '@shared/providers/redis/redisTab';

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** A byte string in the Raw form: its text when it is UTF-8, else its base64. */
function rawBytes(bytes: RedisBytes): Record<string, unknown> {
  const cut = redisBytesCut(bytes) ? { cut: true } : {};
  try {
    return { text: strict.decode(bytesOfBase64(bytes.base64)), size: bytes.size, ...cut };
  } catch {
    return { base64: bytes.base64, size: bytes.size, ...cut };
  }
}

/** `reply` in the Raw view's typed form. */
export function replyRaw(reply: RedisReplyJson): Record<string, unknown> {
  const attributes = reply.attributes
    ? {
        attributes: reply.attributes.map(([key, value]) => ({
          key: replyRaw(key),
          value: replyRaw(value)
        }))
      }
    : {};
  switch (reply.kind) {
    case 'simple':
    case 'bulk':
      return { kind: reply.kind, ...rawBytes(reply.bytes), ...attributes };
    case 'verbatim':
      return { kind: 'verbatim', format: reply.format, ...rawBytes(reply.bytes), ...attributes };
    case 'error': {
      const { text, base64, ...rest } = rawBytes(reply.bytes);
      return {
        kind: 'error',
        ...(text === undefined ? { base64 } : { text }),
        ...rest,
        ...attributes
      };
    }
    case 'integer':
    case 'double':
    case 'bignum':
      return { kind: reply.kind, text: reply.text, ...attributes };
    case 'boolean':
      return { kind: 'boolean', value: reply.value, ...attributes };
    case 'null':
      return { kind: 'null', ...attributes };
    case 'array':
    case 'set':
    case 'push':
      return {
        kind: reply.kind,
        items: reply.items.map(replyRaw),
        ...(reply.cut ? { cut: reply.cut } : {}),
        ...attributes
      };
    case 'map':
      return {
        kind: 'map',
        entries: reply.entries.map(([key, value]) => ({
          key: replyRaw(key),
          value: replyRaw(value)
        })),
        ...(reply.cut ? { cut: reply.cut } : {}),
        ...attributes
      };
  }
}

/** The Raw view's text: the typed form, two spaces a level. */
export function replyRawText(reply: RedisReplyJson): string {
  return JSON.stringify(replyRaw(reply), null, 2);
}

const isContainer = (reply: RedisReplyJson | undefined) =>
  reply !== undefined &&
  (reply.kind === 'array' || reply.kind === 'set' || reply.kind === 'push' || reply.kind === 'map');

/** The views a result offers, in the toolbar's order. */
export function supportedViews(result: RedisResult): RedisConsoleResultView[] {
  const views: RedisConsoleResultView[] = [];
  if (result.table) views.push('table');
  if (isContainer(result.reply)) views.push('tree');
  views.push('raw');
  // A flat reply's table charts; a nested reply or a scalar has nothing to chart.
  if (result.table) views.push('chart');
  return views;
}

/** The view a result shows: the stored choice when the result offers it, else its default. */
export function shownView(
  result: RedisResult,
  stored: RedisConsoleResultView | undefined
): RedisConsoleResultView {
  const views = supportedViews(result);
  if (stored !== undefined && views.includes(stored)) return stored;
  return views[0] ?? 'raw';
}

/** The reply's top-level item count: the server's total of a cut container, one for a scalar. */
export function itemCount(reply: RedisReplyJson | undefined): number {
  if (!reply || reply.kind === 'null') return 0;
  if ('items' in reply) return reply.cut?.total ?? reply.items.length;
  if ('entries' in reply) return reply.cut?.total ?? reply.entries.length;
  return 1;
}

/** The noun of the count: a map's entries, a container's items, a scalar's value. */
export function itemNoun(reply: RedisReplyJson | undefined): { one: string; many: string } {
  if (reply?.kind === 'map') return { one: 'entry', many: 'entries' };
  return isContainer(reply) ? { one: 'item', many: 'items' } : { one: 'value', many: 'values' };
}

/** The items a cut container keeps, or its count when whole. */
export function keptCount(reply: RedisReplyJson | undefined): number {
  if (reply && 'items' in reply) return reply.items.length;
  if (reply && 'entries' in reply) return reply.entries.length;
  return itemCount(reply);
}

/**
 * A scalar reply as redis-cli prints it: `(integer) 42`, `"text"`, `(nil)`. A
 * byte string that is not text says its size; a container answers null.
 */
export function scalarLine(reply: RedisReplyJson | undefined): string | null {
  if (!reply || isContainer(reply)) return null;
  switch (reply.kind) {
    case 'null':
      return '(nil)';
    case 'integer':
      return `(integer) ${reply.text}`;
    case 'double':
    case 'bignum':
      return `(${reply.kind}) ${reply.text}`;
    case 'boolean':
      return `(${reply.value ? 'true' : 'false'})`;
    case 'error':
    case 'simple':
    case 'bulk':
    case 'verbatim': {
      const raw = replyRaw(reply);
      const text = typeof raw['text'] === 'string' ? raw['text'] : null;
      if (text === null) return `(bytes) ${reply.bytes.size.toLocaleString('en-US')} bytes`;
      return reply.kind === 'error'
        ? `(error) ${text}`
        : reply.kind === 'simple'
          ? text
          : `"${text}"`;
    }
    default:
      return null;
  }
}

/**
 * The strip above a cut reply, so a cut reply never reads as whole; null for
 * a whole one.
 */
export function cutStripText(result: RedisResult): string | null {
  const reply = result.reply;
  const cut = reply && ('items' in reply || 'entries' in reply) ? reply.cut : undefined;
  switch (result.completeness.reason) {
    case 'item-limit':
      return cut
        ? `Showing the first ${cut.kept.toLocaleString('en-US')} of ${cut.total.toLocaleString('en-US')} items.`
        : 'Some lists are cut at 10,000 items.';
    case 'byte-limit':
      return 'The reply is cut at 8 MiB.';
    case 'value-limit':
      return 'Some values are cut at 1 MiB.';
    case 'depth-limit':
      return 'The reply nests deeper than 64 levels. The rest is cut.';
    default:
      return null;
  }
}

/** The words under a null reply that a cut block time explains. */
export function emptyReplyText(result: RedisResult): string | null {
  // A write answered from its receipt, which keeps no reply.
  if (result.reply === undefined && result.writeOutcome === 'committed') {
    return 'The write ran. Monghoul did not keep its reply.';
  }
  if (result.reply?.kind !== 'null') return null;
  return result.notices?.some((notice) => notice.code === 'block-cut')
    ? 'The server returned no entries before the time ran out.'
    : null;
}
