import { describe, expect, it } from 'bun:test';
import type { AtlasApiClient } from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import { AtlasApiError } from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import { findClusterName, resolveProject } from '@sidecar/providers/mongodb/atlas/atlasDiscovery';
import { isAtlasHost, probeAtlasConnection } from '@sidecar/providers/mongodb/atlas/atlasProbe';

/** Build a fake AtlasApiClient whose `list(path)` is driven by a lookup table. */
function fakeClient(routes: Record<string, unknown[]>, throwOn?: string): AtlasApiClient {
  return {
    list: async (path: string) => {
      if (throwOn && path === throwOn) throw new AtlasApiError(403, 'nope', 'IP_NOT_ALLOWED');
      return routes[path] ?? [];
    }
  } as unknown as AtlasApiClient;
}

const CLUSTER_C0 = {
  name: 'C0',
  connectionStrings: { standardSrv: 'mongodb+srv://c0.ab12c.mongodb.net' }
};

describe('atlasDiscovery.resolveProject', () => {
  it('matches the SRV host against a project cluster', async () => {
    const client = fakeClient({
      '/groups': [{ id: 'p1', name: 'Proj' }],
      '/groups/p1/clusters': [CLUSTER_C0],
      '/groups/p1/flexClusters': []
    });
    const match = await resolveProject(client, 'c0.ab12c.mongodb.net');
    expect(match).toEqual({ projectId: 'p1', projectName: 'Proj', clusterName: 'C0' });
  });

  it('returns null when no cluster host matches', async () => {
    const client = fakeClient({
      '/groups': [{ id: 'p1' }],
      '/groups/p1/clusters': [CLUSTER_C0]
    });
    expect(await resolveProject(client, 'other.zz999.mongodb.net')).toBeNull();
  });
});

describe('atlasDiscovery.findClusterName', () => {
  it('finds the cluster name for a host within a known project', async () => {
    const client = fakeClient({ '/groups/p1/clusters': [CLUSTER_C0] });
    expect(await findClusterName(client, 'p1', 'c0.ab12c.mongodb.net')).toBe('C0');
  });

  it('propagates auth/permission errors from the clusters call', async () => {
    const client = fakeClient({}, '/groups/p1/clusters');
    let caught: unknown;
    try {
      await findClusterName(client, 'p1', 'c0.ab12c.mongodb.net');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AtlasApiError);
  });
});

describe('AtlasProbe.isAtlasHost', () => {
  it('detects Atlas SRV hosts and rejects self-hosted', () => {
    expect(isAtlasHost('mongodb+srv://c0.ab12c.mongodb.net/db')).toBe(true);
    expect(isAtlasHost('mongodb://localhost:27017')).toBe(false);
    expect(isAtlasHost('mongodb://10.0.0.5:27017/app')).toBe(false);
  });
});

describe('AtlasProbe.probeAtlasConnection', () => {
  const uri = 'mongodb+srv://c0.ab12c.mongodb.net/db';

  it('reports not-Atlas for self-hosted URIs', async () => {
    const res = await probeAtlasConnection('mongodb://localhost:27017', undefined);
    expect(res).toMatchObject({ isAtlas: false, configured: false, ok: false });
  });

  it('reports Atlas-but-unconfigured when no credentials are present', async () => {
    const res = await probeAtlasConnection(uri, undefined);
    expect(res).toMatchObject({ isAtlas: true, configured: false, ok: false });
  });

  it('resolves the cluster and reports ok when credentials work', async () => {
    const client = fakeClient({
      '/groups/p1/clusters': [CLUSTER_C0],
      '/groups/p1/flexClusters': []
    });
    const res = await probeAtlasConnection(
      uri,
      { authType: 'api-key', publicKey: 'pub', privateKey: 'priv', projectId: 'p1' },
      () => client
    );
    expect(res).toMatchObject({
      isAtlas: true,
      configured: true,
      ok: true,
      projectId: 'p1',
      clusterName: 'C0'
    });
  });

  it('classifies a 403 as forbidden with actionable guidance', async () => {
    const client = fakeClient({}, '/groups/p1/clusters');
    const res = await probeAtlasConnection(
      uri,
      { authType: 'api-key', publicKey: 'pub', privateKey: 'priv', projectId: 'p1' },
      () => client
    );
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe('forbidden');
    expect(res.message).toContain('access list');
  });
});
