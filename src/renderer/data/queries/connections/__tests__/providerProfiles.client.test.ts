import { createQuery, defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  hasListedProfile,
  type ProfileRecord,
  profileMissing,
  profilesQuery
} from '@renderer/data/queries/connections/providerProfiles';
import type { ConnectionData } from '@shared/types';
import { profileViewOf } from '@tests/helpers/client/profileView';
import { describe, expect, it, vi } from 'vitest';

/**
 * `profilesQuery`: the summaries, then the safe view of each available profile, as records with no
 * secret field.
 */

const probe = defineController((ctx) => ({
  profiles: createQuery(ctx, profilesQuery, { key: () => [] as [] })
}));

type Row = { id: string; availability?: 'available' | 'unsupported' } & Partial<ConnectionData>;

function routes(rows: Row[], getFails: Record<string, unknown> = {}) {
  return {
    list: {
      query: vi.fn(async () =>
        rows.map((row, sortOrder) => ({
          id: row.id,
          providerId: row.availability === 'unsupported' ? 'test-kv' : 'mongodb',
          name: row.name ?? row.id,
          color: null,
          sortOrder,
          configRevision: 1,
          availability: row.availability ?? 'available'
        }))
      )
    },
    get: {
      query: vi.fn(async ({ connectionId }: { connectionId: string }) => {
        if (connectionId in getFails) throw getFails[connectionId];
        const row = rows.find((r) => r.id === connectionId)!;
        if (row.availability === 'unsupported') {
          return {
            id: row.id,
            providerId: 'test-kv',
            availability: 'unsupported',
            configRevision: 1,
            name: row.id,
            color: null
          };
        }
        return profileViewOf({ uri: 'mongodb://h', name: row.id, ...row } as ConnectionData);
      })
    }
  };
}

async function read(providerProfiles: ReturnType<typeof routes>) {
  const c = createTestController(probe, { deps: { trpc: { providerProfiles } } as never });
  // The entry is shared across cases; a fresh read takes this case's routes.
  await profilesQuery.invalidate().catch(() => {});
  await vi.waitFor(() =>
    expect(
      c.api.profiles.isFetching.value || providerProfiles.list.query.mock.calls.length === 0
    ).toBe(false)
  );
  return c;
}

describe('profilesQuery', () => {
  it('reads each available profile in the list order, and skips another provider', async () => {
    const providerProfiles = routes([
      { id: 'b', name: 'Second' },
      { id: 'kv', availability: 'unsupported' },
      { id: 'a', name: 'First' }
    ]);
    const c = await read(providerProfiles);

    const ids = (c.api.profiles.data.value as ProfileRecord[] | undefined)?.map((p) => p.id);
    expect(ids).toEqual(['b', 'a']);
    // The last read: the controller's own read and the invalidate each ran one.
    expect(
      providerProfiles.get.query.mock.calls.slice(-2).map(([input]) => input.connectionId)
    ).toEqual(['b', 'a']);
    c.dispose();
  });

  it('leaves out a profile deleted between the two reads; another failure fails the read', async () => {
    const notFound = Object.assign(new Error('gone'), { data: { code: 'NOT_FOUND' } });
    const gone = await read(routes([{ id: 'a' }, { id: 'b' }], { b: notFound }));
    expect((gone.api.profiles.data.value as ProfileRecord[]).map((p) => p.id)).toEqual(['a']);
    gone.dispose();

    const broken = await read(routes([{ id: 'a' }], { a: new Error('sidecar down') }));
    await vi.waitFor(() => expect(broken.api.profiles.error.value).toBeTruthy());
    broken.dispose();
  });

  it('leaves out a profile whose view turned unsupported between the two reads', async () => {
    const providerProfiles = routes([{ id: 'a' }, { id: 'b' }]);
    const answer = providerProfiles.get.query.getMockImplementation()!;
    providerProfiles.get.query.mockImplementation(async (input: { connectionId: string }) =>
      input.connectionId === 'b'
        ? ({ id: 'b', providerId: 'test-kv', availability: 'unsupported' } as never)
        : answer(input)
    );
    const c = await read(providerProfiles);

    expect((c.api.profiles.data.value as ProfileRecord[]).map((p) => p.id)).toEqual(['a']);
    c.dispose();
  });

  it('leaves out an available view of another provider', async () => {
    const providerProfiles = routes([{ id: 'a' }, { id: 'kv' }]);
    const answer = providerProfiles.get.query.getMockImplementation()!;
    providerProfiles.get.query.mockImplementation(async (input: { connectionId: string }) =>
      input.connectionId === 'kv'
        ? ({ id: 'kv', providerId: 'test-kv', availability: 'available' } as never)
        : answer(input)
    );
    const c = await read(providerProfiles);

    expect((c.api.profiles.data.value as ProfileRecord[]).map((p) => p.id)).toEqual(['a']);
    c.dispose();
  });

  it('a record keeps the fields the readers read, at the revision of the view', async () => {
    const c = await read(
      routes([
        {
          id: 'full',
          configRevision: 3,
          color: '#ff0000',
          connectionMode: 'form',
          host: 'db',
          port: 27018,
          connectionType: 'replica-set',
          replicaSetName: 'rs0',
          readPreference: 'secondary',
          resultCap: 250,
          autoExplain: false,
          autoRunOnOpen: true,
          autoSchemaAnalysis: 'off',
          schemaSampleSize: 500,
          storeResultDocs: 'off',
          dbFilterMode: 'allow',
          filteredDatabases: ['shop'],
          collectionFilterMode: 'ignore',
          filteredCollections: ['logs'],
          writeProtection: {
            enabled: true,
            protectedDatabases: ['shop'],
            protectedCollections: ['orders']
          }
        }
      ])
    );

    const [record] = c.api.profiles.data.value as ProfileRecord[];
    expect(record).toMatchObject({
      id: 'full',
      configRevision: 3,
      color: '#ff0000',
      host: 'db',
      port: 27018,
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'secondary',
      resultCap: 250,
      autoExplain: false,
      autoRunOnOpen: true,
      autoSchemaAnalysis: 'off',
      schemaSampleSize: 500,
      storeResultDocs: 'off',
      dbFilterMode: 'allow',
      filteredDatabases: ['shop'],
      collectionFilterMode: 'ignore',
      filteredCollections: ['logs'],
      writeProtection: {
        enabled: true,
        protectedDatabases: ['shop'],
        protectedCollections: ['orders']
      }
    });
    c.dispose();
  });

  it('a record holds no secret field, and carries the server version', async () => {
    const c = await read(
      routes([
        {
          id: 'secret',
          authMethod: 'aws-iam',
          connectionMode: 'form',
          password: 'pw',
          awsSecretAccessKey: 'aws-secret',
          awsSessionToken: 'aws-token',
          x509CertificatePassphrase: 'pp',
          serverVersion: '7.0.14',
          sshConfig: {
            enabled: true,
            host: 'jump',
            port: 22,
            username: 'u',
            authMethod: 'password',
            password: 'ssh-pw'
          }
        }
      ])
    );

    const [record] = c.api.profiles.data.value as ProfileRecord[];
    const text = JSON.stringify(record);
    for (const secret of ['pw', 'aws-secret', 'aws-token', 'ssh-pw', '"pp"']) {
      expect(text).not.toContain(secret);
    }
    for (const key of [
      'password',
      'x509CertificatePassphrase',
      'awsSecretAccessKey',
      'awsSessionToken',
      'proxyPassword',
      'tlsCertificateKeyFilePassword',
      'uriAwsSessionToken'
    ]) {
      expect(Object.keys(record ?? {})).not.toContain(key);
    }
    expect(record?.sshConfig).not.toHaveProperty('password');
    expect(record?.serverVersion).toBe('7.0.14');
    c.dispose();
  });
});

describe('profileMissing', () => {
  it('is true only for an id the loaded list lacks', () => {
    const list = [{ id: 'c1' }, { id: 'c2' }];
    expect(profileMissing(list, 'c3')).toBe(true);
    expect(profileMissing(list, 'c1')).toBe(false);
    expect(profileMissing([], 'c1')).toBe(true);
    // Still loading: nothing reads as gone.
    expect(profileMissing(undefined, 'c1')).toBe(false);
    // No id: a tab with no connection is not a tab whose connection went.
    expect(profileMissing(list, undefined)).toBe(false);
    expect(profileMissing(list, '')).toBe(false);
  });
});

describe('hasListedProfile', () => {
  it('is true for a listed profile of any engine, not only MongoDB', () => {
    expect(hasListedProfile([{ availability: 'available' }])).toBe(true);
    expect(hasListedProfile([{ availability: 'credentials-required' }])).toBe(true);
  });

  it('is false while the list loads, for an empty list and for unsupported profiles only', () => {
    expect(hasListedProfile(undefined)).toBe(false);
    expect(hasListedProfile([])).toBe(false);
    expect(hasListedProfile([{ availability: 'unsupported' }])).toBe(false);
  });
});
