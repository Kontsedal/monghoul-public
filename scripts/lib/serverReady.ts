/**
 * The sidecar's `SERVER_READY` line, by the Rust shell's rule (`parse_server_ready` in
 * `src-tauri/src/sidecar.rs`): a whole-number port from 1 to 65535, and a token and a host secret
 * that are not empty. The packaged smoke and the test sidecar both read the line through it.
 */

export type ServerReady = { port: number; token: string; hostSecret: string };

/** The field a `SERVER_READY` line got wrong. */
export type HandshakeField = 'port' | 'token' | 'hostSecret';

/** `null` for any other line, and for a line that is not JSON yet. */
export function parseServerReady(
  line: string
): { ready: ServerReady } | { malformed: HandshakeField } | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (row['type'] !== 'SERVER_READY') return null;
  const { port, token, hostSecret } = row;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { malformed: 'port' };
  }
  if (typeof token !== 'string' || token === '') return { malformed: 'token' };
  if (typeof hostSecret !== 'string' || hostSecret === '') return { malformed: 'hostSecret' };
  return { ready: { port, token, hostSecret } };
}
