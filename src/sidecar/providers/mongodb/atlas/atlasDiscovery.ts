import type { AtlasApiClient } from './atlasApiClient';

/**
 * Project and cluster discovery for the Atlas Admin API: maps a connection
 * to its Atlas Project ID and cluster name.
 *
 * There is no reverse-lookup-by-hostname endpoint, so we enumerate the
 * credential's projects and match each cluster's connectionStrings.standardSrv
 * against the connection's SRV host.
 */

interface AtlasProject {
  id: string;
  name?: string;
  orgId?: string;
}
interface AtlasCluster {
  name: string;
  connectionStrings?: {
    standard?: string;
    standardSrv?: string;
    private?: string;
    privateSrv?: string;
  };
}

export interface AtlasProjectMatch {
  projectId: string;
  projectName?: string;
  clusterName?: string;
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

/** Extract the bare host from a `mongodb+srv://host/...` connection string. */
function srvHost(srv: string): string {
  try {
    return new URL(srv).hostname;
  } catch {
    return (srv.replace(/^mongodb\+srv:\/\//i, '').split('/')[0] ?? srv).trim();
  }
}

async function safeListClusters(client: AtlasApiClient, path: string): Promise<AtlasCluster[]> {
  try {
    return await client.list<AtlasCluster>(path);
  } catch {
    // Flex/serverless endpoints may not apply to every project — treat as empty.
    return [];
  }
}

/**
 * Best-effort cluster-name match for a host within a known project. The first
 * `/clusters` call is NOT swallowed — it validates the credentials, project, and
 * IP-access-list, so the probe can classify 401/403/404.
 */
export async function findClusterName(
  client: AtlasApiClient,
  projectId: string,
  host: string
): Promise<string | undefined> {
  const target = normalizeHost(host);
  const clusters = await client.list<AtlasCluster>(`/groups/${projectId}/clusters`);
  const flex = await safeListClusters(client, `/groups/${projectId}/flexClusters`);
  for (const cluster of [...clusters, ...flex]) {
    const srv = cluster.connectionStrings?.standardSrv;
    if (srv && normalizeHost(srvHost(srv)) === target) return cluster.name;
  }
  return undefined;
}

/**
 * Auto-detect a connection's Atlas project + cluster from its SRV host by
 * enumerating the credential's projects. O(projects × clusters); first match
 * wins. Returns null when nothing matches (caller falls back to manual entry).
 */
export async function resolveProject(
  client: AtlasApiClient,
  host: string
): Promise<AtlasProjectMatch | null> {
  const target = normalizeHost(host);
  const projects = await client.list<AtlasProject>('/groups');
  for (const project of projects) {
    const [standard, flex] = await Promise.all([
      safeListClusters(client, `/groups/${project.id}/clusters`),
      safeListClusters(client, `/groups/${project.id}/flexClusters`)
    ]);
    for (const cluster of [...standard, ...flex]) {
      const srv = cluster.connectionStrings?.standardSrv;
      if (srv && normalizeHost(srvHost(srv)) === target) {
        return { projectId: project.id, projectName: project.name, clusterName: cluster.name };
      }
    }
  }
  return null;
}
