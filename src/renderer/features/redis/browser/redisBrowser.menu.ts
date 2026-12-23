/**
 * What a key can do in the key browser: Copy Name, Copy Name as Base64, and Pin or Unpin, from the
 * key's menu and from the inspector, and the
 * inspector's Copy Value, Copy Value as Base64 and Copy Value Escaped. A group has none.
 *
 * Copy Name writes the key as it is when it is UTF-8 text, else its base64; Copy
 * Name as Base64 writes the exact bytes. A pin is the app's store, not a write to the server, so a
 * read-only profile pins too.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { sqlPinsQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { openRedisConsole } from '@renderer/workspace/providers/redis/openRedisConsole';
import { redisBytesText, redisCopyText } from '@shared/providers/redis/redisBytesText';
import type { RedisKeyLocator } from '@shared/providers/redis/redisLocator';
import { redisPinId } from '@shared/providers/redis/redisNavigation';
import { INSPECTOR_MAX_STRING_BYTES } from '../inspector/redisInspector.value';
import { forgetKeyNameCopy, noteKeyNameCopy } from '../keyActions/redisKeyClipboard';
import { base64Of, copyValueOf } from '../values/redisValue.bytes';

/** The most characters of a command in the title of its console tab. */
const TITLE_CHARS = 40;

export interface RedisKeyActions {
  /** The pin IDs of this profile's pins. */
  readonly pinIds: ReadSignal<ReadonlySet<string>>;
  isPinned(base64: string): boolean;
  copyName(base64: string): void;
  copyBase64(base64: string): void;
  /**
   * A value's exact text, or its base64 when it is not text. `total` is the value's
   * size: a copy of fewer bytes says how many of how many.
   */
  copyValue(bytes: Uint8Array, total?: number): void;
  copyValueBase64(bytes: Uint8Array, total?: number): void;
  /**
   * The value in the key's escaped form (`redisBytesText`: every control character, a line break
   * and a tab too, and a doubled backslash), which Go to key reads back.
   */
  copyValueEscaped(bytes: Uint8Array, total?: number): void;
  /** A console command, such as the info command of a module type. */
  copyCommand(text: string): void;
  /** A console command in a new console tab of this database, as a draft that runs nothing. */
  openInConsole(text: string): void;
  togglePin(base64: string): void;
}

export function keyMenuRows(
  pinned: boolean
): { id: 'copy-name' | 'copy-base64' | 'pin'; label: string; featureId?: string }[] {
  return [
    { id: 'copy-name', label: 'Copy Name' },
    { id: 'copy-base64', label: 'Copy Name as Base64', featureId: 'ctx.redis.copyBase64' },
    { id: 'pin', label: pinned ? 'Unpin' : 'Pin', featureId: 'ctx.sidebar.pin' }
  ];
}

export function createRedisKeyActions(
  ctx: Ctx,
  target: { connectionId: string; database: number }
): RedisKeyActions {
  const { connectionId, database } = target;
  const pins = createQuery(ctx, sqlPinsQuery, { key: () => [] });
  const pinIds = computed<ReadonlySet<string>>(
    () =>
      new Set(
        (pins.data.value ?? [])
          .filter((pin) => pin.connectionId === connectionId)
          .map((pin) => pin.id)
      )
  );
  const locatorOf = (base64: string): RedisKeyLocator => ({
    version: 1,
    providerId: 'redis',
    kind: 'key',
    database,
    key: { base64 }
  });
  /**
   * Writes `text` to the clipboard. `keyName` is the key's base64 when the text is its raw name,
   * so a paste of it into a key field names the same key; any other copy forgets the last one.
   */
  const copy = (text: string, done: string, keyName?: string) =>
    void ctx.deps.clipboard
      .writeText(text)
      .then(() => {
        if (keyName === undefined) forgetKeyNameCopy();
        else noteKeyNameCopy(text, keyName);
        ctx.deps.toast.success(done);
      })
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  /**
   * The words of a copy of a value not whole, with its format, or null for a whole value.
   * At the cap Load more is off, so the rest is redis-cli's.
   */
  const partOf = (bytes: Uint8Array, total: number | undefined, format: string) => {
    if (total === undefined || total <= bytes.length) return null;
    const rest =
      bytes.length >= INSPECTOR_MAX_STRING_BYTES
        ? 'Read the rest with redis-cli.'
        : 'Load more to copy the rest.';
    return `Copied the first ${bytes.length.toLocaleString('en-US')} bytes of ${total.toLocaleString('en-US')}${format} ${rest}`;
  };
  const failed = (title: string) => (error: unknown) =>
    ctx.deps.toast.error(title, { detail: error instanceof Error ? error.message : String(error) });

  return {
    pinIds,
    isPinned: (base64) => pinIds.peek().has(redisPinId(connectionId, locatorOf(base64))),
    copyName(base64) {
      const text = redisCopyText(base64);
      if (!text) {
        ctx.deps.toast.info('The key is empty.');
        return;
      }
      copy(
        text.text,
        text.base64 ? 'Copied as base64: the key is not UTF-8 text' : 'Copied to clipboard',
        text.base64 ? undefined : base64
      );
    },
    copyBase64(base64) {
      if (base64 === '') {
        ctx.deps.toast.info('The key is empty.');
        return;
      }
      copy(base64, 'Copied the key as base64');
    },
    copyValue(bytes, total) {
      const value = copyValueOf(bytes);
      copy(
        value.text,
        value.base64
          ? (partOf(bytes, total, ' as base64: the value is not UTF-8 text.') ??
              `Copied as base64: the value is not UTF-8 text (${bytes.length.toLocaleString('en-US')} bytes)`)
          : (partOf(bytes, total, '.') ?? 'Copied to clipboard')
      );
    },
    copyValueBase64(bytes, total) {
      copy(base64Of(bytes), partOf(bytes, total, ' as base64.') ?? 'Copied the value as base64');
    },
    copyValueEscaped(bytes, total) {
      copy(
        redisBytesText(bytes),
        partOf(bytes, total, ' as escaped text.') ?? 'Copied as escaped text'
      );
    },
    copyCommand(text) {
      copy(text, 'Copied the command');
    },
    openInConsole(text) {
      void openRedisConsole(ctx.deps, {
        connectionId,
        database,
        title: text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS)}…` : text,
        text
      });
    },
    togglePin(base64) {
      const locator = locatorOf(base64);
      const pinId = redisPinId(connectionId, locator);
      if (pinIds.peek().has(pinId)) {
        void ctx.deps.trpc.providerCatalog.unpin.mutate({ pinId }).catch(failed('Could not unpin'));
      } else {
        void ctx.deps.trpc.providerCatalog.redisPin
          .mutate({ connectionId, locator })
          .catch(failed('Could not pin'));
      }
    }
  };
}
