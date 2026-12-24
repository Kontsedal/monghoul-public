/**
 * The Redis console's Monaco language: colors for the
 * command word, quoted arguments with redis-cli's escapes, numbers, and the block words MULTI,
 * EXEC and DISCARD. A quote that is not closed ends at its line, so it never colors the next
 * command. Registered once a Monaco; the analysis, not these colors, decides what runs.
 */
import type * as Monaco from 'monaco-editor';

/**
 * Monaco ships a `redis` language of its own, which colors a number inside a key such as `cart:7`;
 * the console's language has its own ID, so these rules apply.
 */
export const REDIS_LANGUAGE_ID = 'monghoul-redis';

const redisMonarch: Monaco.languages.IMonarchLanguage = {
  ignoreCase: true,
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*(?:MULTI|EXEC|DISCARD)(?=\s|$)/, 'keyword.control'],
      [/^\s*[A-Za-z][A-Za-z0-9_.|-]*/, 'keyword'],
      [/"/, { token: 'string.quote', next: '@double' }],
      [/'/, { token: 'string.quote', next: '@single' }],
      [/-?[0-9]+(?:\.[0-9]+)?(?=\s|$)/, 'number'],
      [/[^\s"']+/, 'identifier'],
      [/\s+/, 'white']
    ],
    double: [
      [/\\x[0-9a-fA-F]{2}/, 'string.escape'],
      [/\\./, 'string.escape'],
      [/[^\\"]+/, 'string'],
      [/"/, { token: 'string.quote', next: '@pop' }],
      [/$/, { token: 'string.invalid', next: '@pop' }]
    ],
    single: [
      [/\\'/, 'string.escape'],
      [/[^\\']+/, 'string'],
      [/\\/, 'string'],
      [/'/, { token: 'string.quote', next: '@pop' }],
      [/$/, { token: 'string.invalid', next: '@pop' }]
    ]
  }
};

/** Register the language once a Monaco; a second call does nothing. */
export function registerRedisLanguage(monaco: typeof Monaco): void {
  if (monaco.languages.getLanguages().some((language) => language.id === REDIS_LANGUAGE_ID)) return;
  monaco.languages.register({ id: REDIS_LANGUAGE_ID });
  monaco.languages.setMonarchTokensProvider(REDIS_LANGUAGE_ID, redisMonarch);
}
