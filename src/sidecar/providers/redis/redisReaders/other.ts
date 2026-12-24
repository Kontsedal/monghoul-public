/**
 * The reader of a type the inspector has no reader for: a module type such as a vector set or a
 * Bloom filter. It sends no value command. It names the info command of a known module type, so
 * the client can put it in a console draft; the console's tokenizer quotes the key there.
 */
import type { Reader } from './common';

/** The info command of each module type word; another word has none. */
const INFO_COMMANDS = new Map([
  ['vectorset', 'VINFO'],
  ['MBbloom--', 'BF.INFO'],
  ['MBbloomCF', 'CF.INFO'],
  ['TSDB-TYPE', 'TS.INFO'],
  ['CMSk-TYPE', 'CMS.INFO'],
  ['TopK-TYPE', 'TOPK.INFO'],
  ['TDIS-TYPE', 'TDIGEST.INFO']
]);

/** The info command of a type word, or null. */
export const infoCommandOf = (type: string | undefined): string | null =>
  INFO_COMMANDS.get(type ?? '') ?? null;

export const otherReader: Reader = {
  // One page only: a later cursor does not fit.
  commands: ({ cursor }) => (cursor === '0' ? [] : null),
  build: ({ fact, cursor }) => ({
    value: { shape: 'none', infoCommand: infoCommandOf(fact.type) },
    page: { cursor, next: null, unit: 'items', kept: 0, cut: null }
  })
};
