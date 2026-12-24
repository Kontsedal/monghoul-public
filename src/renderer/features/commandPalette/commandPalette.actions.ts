/**
 * The verbs on the selected palette row, and what Copy puts on the clipboard. Pure functions of
 * the row, moved out of the controller to keep it under the 800-line cap.
 */

import {
  forgetKeyNameCopy,
  noteKeyNameCopy
} from '@renderer/features/redis/keyActions/redisKeyClipboard';
import { qualifiedClickhouseName } from '@shared/providers/clickhouse/clickhouseQuote';
import { qualifiedName } from '@shared/providers/postgresql/postgresqlDescription';
import { redisCopyText } from '@shared/providers/redis/redisBytesText';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import type { PaletteAction, PaletteCandidate } from './commandPalette.types';
import { browseLocatorOf } from './items/commandPalette.cached';

/** The chords the footer prints for the verbs, formatted for this platform. */
export interface ActionChords {
  enter: string;
  modEnter: string;
  modC: string;
}

/**
 * `primary` is Enter and always exists. `secondary` only appears where there is a different
 * second thing to do: a database and a connection reveal on Enter and refresh on Mod+Enter, so
 * Enter never sends a network refresh at someone who pressed it to navigate.
 */
export function rowActions(result: PaletteCandidate | null, key: ActionChords): PaletteAction[] {
  if (!result) return [];
  const open = (label: string): PaletteAction => ({ id: 'primary', keys: key.enter, label });
  const copy = (label: string): PaletteAction => ({ id: 'copy', keys: key.modC, label });
  const second = (label: string): PaletteAction => ({
    id: 'secondary',
    keys: key.modEnter,
    label
  });
  switch (result.kind) {
    case 'openTab':
      return [open('Switch to tab'), ...(result.code ? [copy('Copy query')] : [])];
    case 'closedTab':
      return [open('Restore tab'), ...(result.code ? [copy('Copy query')] : [])];
    case 'favorite':
      // A saved query can be given a connection, as from its sidebar menu.
      return [
        open('Open query'),
        ...(result.favorite.type === 'markdown' ? [] : [second('Assign connection')]),
        ...(result.favorite.code ? [copy('Copy code')] : [])
      ];
    case 'redisKey':
      // A pinned Redis key opens the key browser on it.
      return [open('Open key'), copy('Copy key name')];
    case 'sqlObject':
      // A SQL object: a table or a view opens Browse, which runs once, or a
      // SELECT draft that does not run; a routine, a sequence or a type opens its details. A
      // pinned object a listing found gone only copies its name.
      if (result.object.availability !== 'available') return [copy('Copy name')];
      return browseLocatorOf(result.object)
        ? [open('Open Browse'), second('Open SELECT draft'), copy('Copy name')]
        : [open('View details'), copy('Copy name')];
    case 'mongoCollection':
      return [open('Open collection'), copy('Copy path')];
    case 'redisDatabase':
      // A Redis database reveals on Enter and opens its key browser on Mod+Enter.
      return [open('Reveal in sidebar'), second('Open key browser'), copy('Copy number')];
    case 'mongoDatabase':
      return [
        open('Reveal in sidebar'),
        second(result.isUnsynced ? 'Load collections' : 'Reload collections')
      ];
    case 'connection':
      // A SQL profile refreshes from its own row, not from the palette.
      return result.providerId
        ? [open('Reveal in sidebar')]
        : [open('Reveal in sidebar'), second('Refresh databases')];
    case 'command':
      return [open('Run command')];
  }
}

/**
 * A verb as the footer prints it: the label with its first letter in lower case, so "Open SELECT
 * draft" reads "open SELECT draft" and "Open Browse" "open Browse". The
 * labels keep their own case; a SQL keyword or a feature name stays as written.
 */
export function footerLabel(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * One part of a copied path: the name as it is when it holds only letters, digits, `_` and `-`,
 * else a JSON string. `shop.order.items` could be two paths; `shop."order.items"` is one.
 */
export function pathPart(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

/**
 * After a row's copy: a pinned key's raw name is kept with its bytes, so a paste of it into a key
 * field names the same key; any other copy forgets the last one.
 */
export function noteCopied(result: PaletteCandidate): void {
  const base64 = result.kind === 'redisKey' ? result.key.base64 : undefined;
  const copied = base64 === undefined ? null : redisCopyText(base64);
  if (base64 !== undefined && copied && !copied.base64) noteKeyNameCopy(copied.text, base64);
  else forgetKeyNameCopy();
}

/** What Mod+C puts on the clipboard, per kind. `null` when the row has nothing to copy. */
export function copyTextFor(result: PaletteCandidate): string | null {
  switch (result.kind) {
    // A Redis database copies its number; a key its name as text, or its base64.
    case 'redisDatabase':
      return String(result.database);
    case 'redisKey':
      return redisCopyText(result.key.base64)?.text ?? null;
    // A SQL object's name as the sidebar's Copy Name has it, quoted by the engine's rule, so a
    // paste reads the same object. A routine's carries its input
    // types.
    case 'sqlObject': {
      const { locator } = result.object;
      if (locator.providerId === 'sqlite') return quoteSqliteName(locator.name);
      return locator.providerId === 'clickhouse'
        ? qualifiedClickhouseName(locator)
        : qualifiedName(locator);
    }
    case 'mongoCollection':
      if (!result.dbName || !result.collectionName) return null;
      return `${pathPart(result.dbName)}.${pathPart(result.collectionName)}`;
    case 'favorite':
      return result.favorite.code || result.code || null;
    default:
      return result.code || null;
  }
}
