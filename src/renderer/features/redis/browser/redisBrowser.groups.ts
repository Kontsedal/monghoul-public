/**
 * The grouped key list: loaded keys under the prefixes their separator makes, as groups the user
 * opens and closes. Separators are one ASCII byte, which never occurs inside a UTF-8 sequence, so
 * splitting never cuts a character; groups are keyed by prefix bytes. At most 8 levels over a key's
 * first 1 KiB; an empty segment is `(empty)`, and a key ending in the separator is a leaf showing
 * the whole key. `addKeys` inserts each new key into the trie, so Scan more rebuilds nothing;
 * counts are loaded keys, never server counts.
 */
import { redisBytesTokens } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { base64Of } from '../values/redisValue.bytes';

/** The most group levels, and the key bytes a split reads. */
export const GROUP_DEPTH = 8;
export const GROUP_BYTES = 1024;
/** The most tokens a group's label shows. */
const LABEL_TOKENS = 256;

export interface RedisGroupNode {
  /** `g:` and the base64 of the prefix bytes, the separators in it; the root's is ''. */
  id: string;
  label: string;
  /** The prefix as text, for the title. */
  prefix: string;
  /** The loaded keys under it, at any depth. */
  count: number;
  groups: Map<string, RedisGroupNode>;
  /** The keys right under it, in scan order, with the label each shows here. */
  keys: { base64: string; label: string }[];
}

export const newGroupRoot = (): RedisGroupNode => ({
  id: '',
  label: '',
  prefix: '',
  count: 0,
  groups: new Map(),
  keys: []
});

const textOf = (bytes: Uint8Array): string => {
  const tokens = redisBytesTokens(bytes);
  return tokens.length > LABEL_TOKENS
    ? `${tokens.slice(0, LABEL_TOKENS).join('')}…`
    : tokens.join('');
};

/** Puts each key in the trie under the prefixes `separator` makes. */
export function addKeys(root: RedisGroupNode, keys: readonly string[], separator: number): void {
  for (const base64 of keys) {
    const bytes = bytesOfBase64(base64);
    const head = bytes.subarray(0, Math.min(bytes.length, GROUP_BYTES));
    let node = root;
    node.count++;
    let start = 0;
    let depth = 0;
    while (depth < GROUP_DEPTH) {
      const at = head.indexOf(separator, start);
      if (at === -1) break;
      // A key that ends with the separator is a leaf: no group with nothing under it.
      if (at === bytes.length - 1) break;
      const prefix = bytes.subarray(0, at + 1);
      const id = `g:${base64Of(prefix)}`;
      let next = node.groups.get(id);
      if (!next) {
        const segment = bytes.subarray(start, at);
        next = {
          id,
          label: segment.length === 0 ? '(empty)' : textOf(segment),
          prefix: textOf(prefix),
          count: 0,
          groups: new Map(),
          keys: []
        };
        node.groups.set(id, next);
      }
      next.count++;
      node = next;
      start = at + 1;
      depth++;
    }
    // A key under no group, or one that ends with the separator, shows whole: `start` is 0.
    const rest = bytes.subarray(start);
    // Only the empty key has no bytes here; it reads as the list mode reads it.
    node.keys.push({ base64, label: rest.length === 0 ? '(empty key)' : textOf(rest) });
  }
}

/**
 * The group trie of a tab, built as keys arrive: a scan only adds keys, so the
 * trie of the same scan (`epoch`) and separator grows. A new scan, a removal or another separator
 * starts it again.
 */
export function createGroupTrie(): (
  keys: readonly string[],
  separator: string,
  epoch: number
) => RedisGroupNode {
  let trie = newGroupRoot();
  let trieKeys: readonly string[] = [];
  let trieSeparator = '';
  let trieEpoch = 0;
  return (keys, separator, epoch) => {
    const grows =
      separator === trieSeparator && trieEpoch === epoch && keys.length >= trieKeys.length;
    if (!grows) {
      trie = newGroupRoot();
      trieKeys = [];
      trieSeparator = separator;
      trieEpoch = epoch;
    }
    addKeys(trie, keys.slice(trieKeys.length), separator.charCodeAt(0));
    trieKeys = keys;
    return trie;
  };
}

export function sortedGroups(node: RedisGroupNode): RedisGroupNode[] {
  return [...node.groups.values()].sort((a, b) =>
    a.label < b.label ? -1 : a.label > b.label ? 1 : 0
  );
}
