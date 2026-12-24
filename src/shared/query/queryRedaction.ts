/**
 * Redact credentials from query text the app records by itself, such as `operation_logs`. Saved
 * queries, snippets and editor text are the user's and stay; `containsCredential` warns about them.
 */

/** Credential keys, matched whole; `pwd` is MongoDB's `createUser` spelling. */
const SECRET_KEY =
  /(^|[^\w$.])((?:pwd|password|passwd|passphrase|secret|token|apiKey|api_key|accessKey|access_key|secretAccessKey|secret_access_key|privateKey|private_key|authorization|sessionToken|session_token)\s*:\s*)(['"`])((?:\\.|(?!\3)[^\\])*)\3/gi;

/** URI credentials; the username stays. */
const URI_CREDENTIALS = /\b(mongodb(?:\+srv)?:\/\/[^\s:/'"`@]+:)([^@\s'"`]+)(@)/gi;

export const REDACTED = '[redacted]';

/** Returns `code` with every credential replaced by `[redacted]`. The quoting is preserved. */
export function redactQueryText(code: string): string {
  return code
    .replace(
      SECRET_KEY,
      (_match, before, key, quote) => `${before}${key}${quote}${REDACTED}${quote}`
    )
    .replace(URI_CREDENTIALS, (_match, prefix, _secret, at) => `${prefix}${REDACTED}${at}`);
}

// Non-global copies, since `test` on a `/g` pattern moves `lastIndex`.
const SECRET_KEY_PRESENT = new RegExp(SECRET_KEY.source, 'i');
const URI_CREDENTIALS_PRESENT = new RegExp(URI_CREDENTIALS.source, 'i');

/** The same two patterns as `redactQueryText`. */
export function containsCredential(code: string | undefined): boolean {
  if (!code) return false;
  return SECRET_KEY_PRESENT.test(code) || URI_CREDENTIALS_PRESENT.test(code);
}
