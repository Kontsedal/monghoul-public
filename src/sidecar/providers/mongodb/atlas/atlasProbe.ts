import type { AtlasApiConfig } from '../../../connections/connectionsModel';
import { parseUri } from '../client/mongoUri';
import {
  AtlasApiClient,
  AtlasApiError,
  type AtlasCredentials,
  credentialsFromConfig
} from './atlasApiClient';
import { findClusterName } from './atlasDiscovery';

/**
 * Connection-level Atlas probe: answers "is this an Atlas host, are credentials
 * configured, and do they work?"
 */

export type AtlasErrorKind = 'unauthorized' | 'forbidden' | 'not-found' | 'unknown';

export interface AtlasProbeResult {
  isAtlas: boolean;
  configured: boolean;
  ok: boolean;
  projectId?: string;
  clusterName?: string;
  errorKind?: AtlasErrorKind;
  message?: string;
}

export type AtlasClientFactory = (creds: AtlasCredentials) => AtlasApiClient;
const defaultClientFactory: AtlasClientFactory = (creds) => new AtlasApiClient(creds);

/**
 * Host-based Atlas detection, shared by `deriveCapability` and the probe.
 *
 * The fallback exists because `parseUri` uses `new URL`, which rejects a comma-separated seed list
 * and answers `localhost`, so a multi-host Atlas URI needs the authority read by hand. It must be
 * anchored: an unanchored `/mongodb\.net/i.test(uri)` scans the whole URI, so a database named
 * `mongodb.net`, an `appName=mongodb.net` parameter, or a lookalike domain like
 * `mongodb.net.evil.example.com` would read as Atlas.
 */
export function isAtlasHost(uri: string): boolean {
  const { host } = parseUri(uri);
  if (/\.mongodb\.net$/i.test(host)) return true;

  const authority = uri.replace(/^[a-z+]+:\/\//i, '').split(/[/?]/)[0] ?? '';
  // Past the credentials — `lastIndexOf`, so an `@` inside a password does not confuse it.
  const hosts = authority.slice(authority.lastIndexOf('@') + 1).split(',');
  return hosts.some((entry) => /\.mongodb\.net$/i.test(entry.trim().replace(/:\d+$/, '')));
}

export function classifyAtlasError(err: unknown): AtlasErrorKind {
  if (err instanceof AtlasApiError) {
    if (err.status === 401) return 'unauthorized';
    if (err.status === 403) return 'forbidden';
    if (err.status === 404) return 'not-found';
  }
  return 'unknown';
}

export function atlasErrorMessage(kind: AtlasErrorKind, fallback?: string): string {
  switch (kind) {
    case 'unauthorized':
      return 'Atlas API keys are invalid. Double-check the public and private key.';
    case 'forbidden':
      return 'Atlas denied the request (403). Add your current IP address to the API key’s access list, and make sure the key has the “Project Database Access Admin” role.';
    case 'not-found':
      return 'Atlas project not found. Check the Project ID.';
    default:
      return fallback ?? 'Could not reach the Atlas Administration API.';
  }
}

/**
 * Validate a connection's Atlas credentials and resolve its project/cluster.
 * Makes one cheap authenticated call (list clusters), which also confirms the
 * keys are valid and the caller's IP is allow-listed.
 */
export async function probeAtlasConnection(
  uri: string,
  cfg: AtlasApiConfig | undefined,
  clientFactory: AtlasClientFactory = defaultClientFactory
): Promise<AtlasProbeResult> {
  if (!isAtlasHost(uri)) return { isAtlas: false, configured: false, ok: false };
  const creds = credentialsFromConfig(cfg);
  if (!creds || !cfg?.projectId) {
    return { isAtlas: true, configured: false, ok: false };
  }
  const client = clientFactory(creds);
  try {
    const { host } = parseUri(uri);
    const clusterName = (await findClusterName(client, cfg.projectId, host)) ?? cfg.clusterName;
    return { isAtlas: true, configured: true, ok: true, projectId: cfg.projectId, clusterName };
  } catch (err) {
    const kind = classifyAtlasError(err);
    return {
      isAtlas: true,
      configured: true,
      ok: false,
      projectId: cfg.projectId,
      errorKind: kind,
      message: atlasErrorMessage(kind, err instanceof Error ? err.message : undefined)
    };
  }
}
