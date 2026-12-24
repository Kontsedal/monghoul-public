/**
 * The routes only the Tauri host calls. They live outside tRPC,
 * and the tRPC token does not open them. The sidecar generates a second secret at start and sends
 * it to the host in its `SERVER_READY` line on stdout; the host sends it back in the
 * `X-Monghoul-Host-Secret` header. No host command returns it, so the renderer never holds it.
 *
 * `POST /host/dialog-grant` takes `{ path, purpose }` for a path the host's file dialog returned,
 * and answers `{ grant }`.
 */
import { isAbsolute } from 'node:path';
import { type DialogGrants, GRANT_PURPOSES, type GrantPurpose } from './dialogGrants';
import { timingSafeEqualStr } from './httpServer';

export const HOST_SECRET_HEADER = 'x-monghoul-host-secret';
export const DIALOG_GRANT_PATH = '/host/dialog-grant';

export interface HostRoutes {
  /** The host secret, sent to the host in `SERVER_READY`. */
  secret: string;
  grants: DialogGrants;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

export async function handleHostRoute(request: Request, routes: HostRoutes): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== DIALOG_GRANT_PATH) {
    return json(404, { error: 'Not found' });
  }
  const provided = request.headers.get(HOST_SECRET_HEADER);
  if (!provided || !timingSafeEqualStr(provided, routes.secret)) {
    return json(401, { error: 'Unauthorized' });
  }
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'The body is not JSON' });
  }
  const { path, purpose } = (body ?? {}) as { path?: unknown; purpose?: unknown };
  if (typeof purpose !== 'string' || !GRANT_PURPOSES.includes(purpose as GrantPurpose)) {
    return json(400, { error: 'The purpose is not read, write or directory' });
  }
  if (typeof path !== 'string' || !isAbsolute(path)) {
    return json(400, { error: 'The path is not absolute' });
  }
  return json(200, { grant: routes.grants.issue(path, purpose as GrantPurpose) });
}
