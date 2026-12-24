/**
 * The digest of a PostgreSQL query an assistant asked to run and the user reviews. The MCP tool
 * records it as the submitted digest; the renderer computes it of what the user approves and the
 * server of what it is about to run, so an approval authorizes exactly the shown connection,
 * revision, database, schema, SQL text and row cap. SHA-256 (WebCrypto, in the renderer and Bun) of
 * the UTF-8 JSON `[2, 'postgresql', connectionId, configRevision, database, schema, text,
 * resultLimit]`, lowercase hex; the leading 2 separates it from `writeConfirmationDigest`. Bound
 * values append their `[name, text]` list; a request with none keeps its old digest.
 */
export async function sqlReviewDigest(input: {
  connectionId: string;
  configRevision: number;
  database: string;
  schema: string | null;
  text: string;
  resultLimit: number;
  parameters?: ReadonlyArray<{ name?: string | null; text: string | null }>;
}): Promise<string> {
  const values = (input.parameters ?? []).map((parameter) => [
    parameter.name ?? null,
    parameter.text
  ]);
  const text = JSON.stringify([
    2,
    'postgresql',
    input.connectionId,
    input.configRevision,
    input.database,
    input.schema,
    input.text,
    input.resultLimit,
    ...(values.length > 0 ? [values] : [])
  ]);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
