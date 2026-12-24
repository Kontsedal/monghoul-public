/**
 * `tab.executeGenerated`'s answer to a write for a configuration revision the profile no longer
 * has. Shared, so the renderer can tell this refusal, which wrote nothing, from a failure whose
 * outcome it cannot know.
 */
export const STALE_REVISION = 'The connection changed. Run the query again';

/**
 * The digest of a write the user confirmed. The server cannot see the confirm click, so the
 * renderer sends this digest of what the dialog showed (connection, configuration revision,
 * database, code); the server computes it from the stored tab and sets the write-protection bypass
 * only when they match. A confirm thus authorizes exactly the shown code on the shown connection;
 * code changed afterwards, by the user or an assistant, does not run under it. SHA-256 (WebCrypto,
 * in the renderer and Bun) of the UTF-8 JSON `[1, connectionId, configRevision, database, code]`,
 * lowercase hex.
 */
export async function writeConfirmationDigest(input: {
  connectionId: string;
  configRevision: number;
  database: string;
  code: string;
}): Promise<string> {
  const text = JSON.stringify([
    1,
    input.connectionId,
    input.configRevision,
    input.database,
    input.code
  ]);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
