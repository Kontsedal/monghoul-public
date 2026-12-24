import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { PROFILE_CHANGED_TEXT } from '@sidecar/connections/connectionTree';
import { hasSessionPassword } from '@sidecar/providers/profile/sessionPasswords';
import {
  refreshCollections,
  refreshDatabases,
  refreshIndexes
} from '@tests/helpers/app/catalogRefresh';
import { pinCollection, unpinCollection } from '@tests/helpers/app/pins';
import {
  addConnection,
  deleteConnection,
  editConnection,
  testConnection
} from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * Probed once at module load: `describe.skipIf` needs the answer synchronously, and the nested
 * `describe` below is inside a non-async callback where a top-level `await` is a parse error.
 */
const SCRAM_UP = await isServiceUp(TEST_PORTS.MONGODB_SCRAM);
const PLAIN_UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);

describe('connectionTree router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('connection-tree');
  });

  afterEach(() => app.cleanup());

  // Connection CRUD

  // The profile read is `providerProfiles.list` and `get`.
  describe('providerProfiles.list', () => {
    it('returns empty array when no connections', async () => {
      const result = await app.caller.providerProfiles.list();
      expect(result).toEqual([]);
    });

    it('returns all connections', async () => {
      seedConnection(app, { name: 'conn1', uri: 'mongodb://host1' });
      seedConnection(app, { name: 'conn2', uri: 'mongodb://host2' });

      const result = await app.caller.providerProfiles.list();
      expect(result.length).toBe(2);
    });

    it('answers the profiles with no database tree, in the sidebar order', async () => {
      const second = seedConnection(app, { name: 'second', uri: 'mongodb://host2' });
      const first = seedConnection(app, { name: 'first', uri: 'mongodb://host1' });
      app.sqlite.query('UPDATE connections SET sort_order = 1 WHERE id = ?').run(second);
      app.sqlite.query('UPDATE connections SET sort_order = 0 WHERE id = ?').run(first);
      await app.mcpModels.catalogModel.syncDatabases({ connectionId: first, databases: ['shop'] });
      await app.mcpModels.catalogModel.syncCollections({
        connectionId: first,
        dbName: 'shop',
        collections: [{ name: 'orders' }]
      });

      const result = await app.caller.providerProfiles.list();
      expect(result.map((profile) => profile.id)).toEqual([first, second]);
      // The value, not `'databases' in`: the direct caller keeps a key set to `undefined`.
      for (const profile of result)
        expect((profile as { databases?: unknown }).databases).toBeUndefined();
      // The tree is the catalog routes' answer now.
      const listed = await app.caller.providerCatalog.listChildren({
        connectionId: first,
        parent: null,
        refresh: false,
        pageSize: 500
      });
      expect(listed.items.map((item) => item.name)).toEqual(['shop']);
    });
  });

  describe('addConnection', () => {
    it('adds a new connection and returns it with correct fields', async () => {
      const result = await addConnection(app, {
        name: 'New Connection',
        uri: 'mongodb://localhost:27017',
        color: '#ff0000',
        authMethod: 'none'
      });

      expect(result).toBeDefined();

      const all = await app.profiles();
      expect(all).toHaveLength(1);
      expect(all[0]!.name).toBe('New Connection');
      expect(all[0]!.uri).toBe('mongodb://localhost:27017');
      expect(all[0]!.color).toBe('#ff0000');
      expect(all[0]!.authMethod).toBe('none');
    });

    it('rejects duplicate connection name', async () => {
      await addConnection(app, {
        name: 'Duplicate',
        uri: 'mongodb://localhost'
      });

      const error = await rejection(
        addConnection(app, {
          name: 'Duplicate',
          uri: 'mongodb://otherhost'
        })
      );
      expect(error.message).toMatch(/already exists/i);
    });

    it('creates connection with all auth methods', async () => {
      for (const method of ['none', 'username-password', 'scram-sha-1', 'scram-sha-256'] as const) {
        await addConnection(app, {
          name: `conn-${method}`,
          uri: 'mongodb://localhost',
          authMethod: method,
          username: method !== 'none' ? 'user' : undefined,
          password: method !== 'none' ? 'pass' : undefined
        });
      }

      const all = await app.profiles();
      expect(all.length).toBe(4);
    });

    it('creates connection with SSH config and persists it', async () => {
      const sshConfig = {
        enabled: true,
        host: 'bastion.example.com',
        port: 22,
        username: 'admin',
        authMethod: 'password' as const,
        password: 'secret'
      };

      await addConnection(app, {
        name: 'ssh-conn',
        uri: 'mongodb://localhost',
        sshConfig
      });

      const all = await app.profiles();
      expect(all).toHaveLength(1);
      expect(all[0]!.sshConfig).toMatchObject({
        enabled: true,
        host: 'bastion.example.com',
        port: 22,
        username: 'admin'
      });
    });

    it('creates connection with SSL config and persists it', async () => {
      await addConnection(app, {
        name: 'ssl-conn',
        uri: 'mongodb://localhost',
        sslConfig: {
          enabled: true,
          allowInvalidCertificates: false,
          caCertificatePath: '/path/to/ca.pem'
        }
      });

      const all = await app.profiles();
      expect(all).toHaveLength(1);
      expect(all[0]!.sslConfig).toMatchObject({
        enabled: true,
        allowInvalidCertificates: false
      });
    });

    it('creates connection with replica set config and persists it', async () => {
      await addConnection(app, {
        name: 'rs-conn',
        uri: 'mongodb://host1,host2,host3',
        connectionType: 'replica-set',
        replicaSetName: 'rs0',
        readPreference: 'secondaryPreferred'
      });

      const all = await app.profiles();
      expect(all).toHaveLength(1);
      expect(all[0]!.connectionType).toBe('replica-set');
      expect(all[0]!.replicaSetName).toBe('rs0');
      expect(all[0]!.readPreference).toBe('secondaryPreferred');
    });

    it('creates connection with db/collection filters and persists them', async () => {
      await addConnection(app, {
        name: 'filtered-conn',
        uri: 'mongodb://localhost',
        dbFilterMode: 'allow',
        filteredDatabases: ['prod', 'staging'],
        collectionFilterMode: 'ignore',
        filteredCollections: ['system.profile']
      });

      const all = await app.profiles();
      expect(all).toHaveLength(1);
      expect(all[0]!.dbFilterMode).toBe('allow');
      expect(all[0]!.filteredDatabases).toEqual(['prod', 'staging']);
      expect(all[0]!.collectionFilterMode).toBe('ignore');
      expect(all[0]!.filteredCollections).toEqual(['system.profile']);
    });
  });

  describe('editConnection', () => {
    it('edits an existing connection and persists all changed fields', async () => {
      const id = seedConnection(app, {
        name: 'edit-me',
        uri: 'mongodb://localhost'
      });

      await editConnection(app.caller, {
        id,
        name: 'edited',
        uri: 'mongodb://newhost',
        color: '#00ff00'
      });

      const all = await app.profiles();
      const conn = all.find((c) => c.id === id);
      expect(conn).toBeDefined();
      expect(conn!.name).toBe('edited');
      expect(conn!.uri).toBe('mongodb://newhost');
      expect(conn!.color).toBe('#00ff00');
    });

    it('throws NOT_FOUND for non-existent connection', async () => {
      const error = await rejection(
        editConnection(app.caller, {
          id: 'non-existent',
          name: 'test',
          uri: 'mongodb://localhost'
        })
      );
      expect(error.message).toMatch(/not found/i);
    });

    it('rejects renaming to existing name', async () => {
      seedConnection(app, { name: 'existing', uri: 'mongodb://localhost' });
      const id = seedConnection(app, {
        name: 'to-rename',
        uri: 'mongodb://localhost'
      });

      const error = await rejection(
        editConnection(app.caller, {
          id,
          name: 'existing',
          uri: 'mongodb://localhost'
        })
      );
      expect(error.message).toMatch(/already exists/i);
    });

    it('allows keeping the same name', async () => {
      const id = seedConnection(app, {
        name: 'keep-name',
        uri: 'mongodb://localhost'
      });

      await editConnection(app.caller, {
        id,
        name: 'keep-name',
        uri: 'mongodb://newuri'
      });

      const all = await app.profiles();
      expect(all.find((c) => c.id === id)!.name).toBe('keep-name');
    });
  });

  describe('deleteConnection', () => {
    it('deletes an existing connection', async () => {
      const id = seedConnection(app, {
        name: 'delete-me',
        uri: 'mongodb://localhost'
      });

      await deleteConnection(app.caller, { id });

      const all = await app.profiles();
      expect(all.length).toBe(0);
    });

    it('throws NOT_FOUND for non-existent connection', async () => {
      const error = await rejection(deleteConnection(app.caller, { id: 'non-existent' }));
      expect(error.message).toMatch(/not found/i);
    });

    it('cascades delete to pinned collections', async () => {
      const id = seedConnection(app, {
        name: 'cascade-test',
        uri: 'mongodb://localhost'
      });
      await pinCollection(app, {
        connectionId: id,
        dbName: 'db1',
        collectionName: 'col1'
      });

      await deleteConnection(app.caller, { id });

      const pinned = await app.caller.providerCatalog.listPins();
      expect(pinned.length).toBe(0);
    });
  });

  // Pinned collections

  // A profile of a provider this build does not register

  describe('a profile of an unregistered provider', () => {
    /** A row a later version wrote for a provider 2.0 does not register. */
    const seedUnknown = (name = 'Key-value') =>
      seedConnection(app, {
        id: 'kv-1',
        name,
        uri: 'kv://cache.internal:6379',
        providerId: 'test-kv',
        configRevision: 3
      });
    const storedRow = () =>
      app.sqlite
        .query(
          "SELECT provider_id, config_revision, name, uri, updated_at FROM connections WHERE id = 'kv-1'"
        )
        .get();

    it('is not listed, and answers PROVIDER_UNAVAILABLE by ID', async () => {
      seedConnection(app, { id: 'mongo-1', name: 'Mongo', uri: 'mongodb://localhost:27017' });
      seedUnknown();
      const before = storedRow();

      expect((await app.profiles()).map((c) => c.id)).toEqual(['mongo-1']);
      // The safe summaries list every row; this one says its provider is not in this build.
      expect(
        (await app.caller.providerProfiles.list()).map((c) => [c.id, c.availability]).sort()
      ).toEqual([
        ['kv-1', 'unsupported'],
        ['mongo-1', 'available']
      ]);

      const edit = await rejection<{ code: string; message: string }>(
        editConnection(app.caller, {
          id: 'kv-1',
          name: 'Key-value',
          uri: 'mongodb://localhost:27017'
        })
      );
      expect(edit.code).toBe('PRECONDITION_FAILED');
      expect(edit.message).toContain('PROVIDER_UNAVAILABLE');
      expect(edit.message).toContain('test-kv');
      const remove = await rejection<{ code: string; message: string }>(
        deleteConnection(app.caller, { id: 'kv-1' })
      );
      expect(remove.code).toBe('PRECONDITION_FAILED');
      expect(remove.message).toContain('PROVIDER_UNAVAILABLE');

      // Never rewritten as MongoDB, never deleted.
      expect(storedRow()).toEqual(before);
    });

    it('still blocks a duplicate name', async () => {
      seedUnknown('Shared name');

      const error = await rejection(
        addConnection(app, {
          name: 'Shared name',
          uri: 'mongodb://localhost:27017'
        })
      );
      expect(error.message).toMatch(/already exists/i);
    });

    it('its Atlas credentials are neither read nor cleared', async () => {
      seedUnknown();
      app.sqlite
        .query("UPDATE connections SET atlas_config = ? WHERE id = 'kv-1'")
        .run(JSON.stringify({ projectId: 'p1', publicKey: 'pub', privateKey: 'sealed' }));
      const before = app.sqlite.query("SELECT * FROM connections WHERE id = 'kv-1'").get();

      for (const attempt of [
        app.caller.atlas.getConfigState({ connectionId: 'kv-1' }),
        app.caller.atlas.deleteCredentials({ connectionId: 'kv-1' })
      ]) {
        const error = await rejection<{ code: string; message: string }>(attempt);
        expect(error.code).toBe('PRECONDITION_FAILED');
        expect(error.message).toContain('PROVIDER_UNAVAILABLE');
      }
      expect(app.sqlite.query("SELECT * FROM connections WHERE id = 'kv-1'").get()).toEqual(before);
    });

    it('keeps its folder placement in the sidebar', async () => {
      seedUnknown();
      const section = { section: 'connections' } as const;
      const [node] = await app.caller.sidebarTree.getBySection(section);
      expect(node?.itemId).toBe('kv-1');
      const folder = await app.caller.sidebarTree.createFolder({ ...section, name: 'Caches' });
      await app.caller.sidebarTree.moveNode({
        id: node!.id,
        parentId: folder.id,
        siblingIds: [node!.id]
      });

      // A sync drops the node of a row it does not get, and the node holds the folder.
      const after = await app.caller.sidebarTree.getBySection(section);

      expect(after.find((n) => n.itemId === 'kv-1')?.parentId).toBe(folder.id);
    });
  });

  describe('providerCatalog.listPins', () => {
    it('returns empty array initially', async () => {
      const result = await app.caller.providerCatalog.listPins();
      expect(result).toEqual([]);
    });
  });

  describe('providerCatalog.pin', () => {
    it('pins a collection', async () => {
      const id = seedConnection(app, {
        name: 'pin-test',
        uri: 'mongodb://localhost'
      });

      await pinCollection(app, {
        connectionId: id,
        dbName: 'mydb',
        collectionName: 'users'
      });

      const pinned = await app.caller.providerCatalog.listPins();
      expect(pinned.length).toBe(1);
      expect((pinned[0] as { collectionName?: string }).collectionName).toBe('users');
    });

    it('is idempotent (pinning twice does not duplicate)', async () => {
      const id = seedConnection(app, {
        name: 'pin-idempotent',
        uri: 'mongodb://localhost'
      });

      await pinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });
      await pinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });

      const pinned = await app.caller.providerCatalog.listPins();
      expect(pinned.length).toBe(1);
    });
  });

  describe('providerCatalog.unpin', () => {
    it('unpins a previously pinned collection', async () => {
      const id = seedConnection(app, {
        name: 'unpin-test',
        uri: 'mongodb://localhost'
      });

      await pinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });
      await unpinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });

      const pinned = await app.caller.providerCatalog.listPins();
      expect(pinned.length).toBe(0);
    });
  });

  describe('a pin and its node', () => {
    it('pins once, with its sidebar node in the same write, and unpin removes both', async () => {
      const id = seedConnection(app, { name: 'node-pin', uri: 'mongodb://localhost' });
      const first = await pinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });
      const again = await pinCollection(app, {
        connectionId: id,
        dbName: 'db',
        collectionName: 'col'
      });
      expect(first.created).toBe(true);
      expect(again).toEqual({ pinId: first.pinId, created: false });
      const stored = () =>
        app.sqlite
          .query("SELECT item_id FROM sidebar_tree_nodes WHERE section = 'pinned'")
          .all() as { item_id: string }[];
      expect(stored()).toEqual([{ item_id: first.pinId }]);

      await app.caller.providerCatalog.unpin({ pinId: first.pinId });
      expect(await app.caller.providerCatalog.listPins()).toEqual([]);
      expect(stored()).toEqual([]);
    });
  });

  // MongoDB-dependent procedures — error path coverage

  describe('testConnection', () => {
    it('throws when MongoDB is unreachable', async () => {
      await rejection(
        testConnection(app.caller, {
          name: 'bad',
          uri: 'mongodb://unreachable-host-abc:99999',
          timeout: 500
        })
      );
    });

    /**
     * The attempt is cancellable only through `operations.cancelTask`, and only by id: this
     * procedure never reads `req.signal`, so aborting the HTTP request stops nothing. The caller
     * names the operation, so the connection modal's Cancel button has an id to cancel by.
     */
    it("registers the operation under the caller's id, and stops on it", async () => {
      const operationId = 'test-conn-op-1';
      // A non-routable address, so the attempt is still dialling when we cancel it.
      const pending = testConnection(app.caller, {
        name: 'slow',
        uri: 'mongodb://10.255.255.1:27017',
        timeout: 30000,
        operationId
      });
      pending.catch(() => {});

      // Registration is synchronous with the call, but the await above yields first.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const running = await app.caller.operations.listOperations();
      expect(running.map((op) => op.id)).toContain(operationId);
      expect(running.find((op) => op.id === operationId)?.kind).toBe('testConnection');

      expect(await app.caller.operations.cancelTask({ operationId })).toEqual({ stopped: true });

      let rejection: Error | undefined;
      try {
        await pending;
      } catch (error) {
        rejection = error as Error;
      }
      expect(rejection?.message).toBe('Operation cancelled');
    }, 20000);

    it('still works with no id, minting its own', async () => {
      await rejection(
        testConnection(app.caller, {
          name: 'bad',
          uri: 'mongodb://unreachable-host-abc:99999',
          timeout: 500
        })
      );
      // Nothing is left running behind it.
      const running = await app.caller.operations.listOperations();
      expect(running.filter((op) => op.status === 'running')).toEqual([]);
    });
  });

  describe('getDbSchemas', () => {
    it('returns empty schemas for a connection with no synced data', async () => {
      const id = seedConnection(app, {
        name: 'schema-test',
        uri: 'mongodb://localhost'
      });

      const result = await app.caller.connectionTree.getDbSchemas({
        connectionId: id,
        dbName: 'db'
      });
      expect(result).toEqual([]);
    });
  });

  // All MongoDB-dependent mutations share the same NOT_FOUND guard.
  // Test them in a single parameterized block to eliminate repetition.
  describe('NOT_FOUND guard for connection-dependent operations', () => {
    const cases: [string, () => Promise<unknown>][] = [
      [
        'listChildren with refresh',
        () => refreshDatabases(app.caller, { connectionId: 'non-existent' })
      ],
      [
        'listChildren of a database with refresh',
        () => refreshCollections(app.caller, { connectionId: 'non-existent', dbName: 'db' })
      ],
      [
        'describe with refresh',
        () =>
          refreshIndexes(app.caller, {
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col'
          })
      ],
      [
        'calculateDbSize',
        () =>
          app.caller.connectionTree.calculateDbSize({ connectionId: 'non-existent', dbName: 'db' })
      ],
      [
        'calculateCollectionStats',
        () =>
          app.caller.connectionTree.calculateCollectionStats({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col'
          })
      ],
      [
        'getReplicaSetStatus',
        () => app.caller.connectionTree.getReplicaSetStatus({ connectionId: 'non-existent' })
      ],
      [
        'deleteCollection',
        () =>
          app.caller.connectionTree.deleteCollection({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col'
          })
      ],
      [
        'clearCollection',
        () =>
          app.caller.connectionTree.clearCollection({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col'
          })
      ],
      [
        'dropDatabase',
        () => app.caller.connectionTree.dropDatabase({ connectionId: 'non-existent', dbName: 'db' })
      ],
      [
        'renameDatabase',
        () =>
          app.caller.connectionTree.renameDatabase({
            connectionId: 'non-existent',
            oldDbName: 'old',
            newDbName: 'new',
            operationId: 'op-rename'
          })
      ],
      [
        'renameCollection',
        () =>
          app.caller.connectionTree.renameCollection({
            connectionId: 'non-existent',
            dbName: 'db',
            oldCollectionName: 'old',
            newCollectionName: 'new'
          })
      ],
      [
        'analyzeSchema',
        () =>
          app.caller.connectionTree.analyzeSchema({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col',
            sampleSize: 100
          })
      ],
      [
        'createIndex',
        () =>
          app.caller.connectionTree.createIndex({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col',
            keys: { name: 1 }
          })
      ],
      [
        'dropIndex',
        () =>
          app.caller.connectionTree.dropIndex({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col',
            indexName: 'idx'
          })
      ],
      [
        'rebuildIndex',
        () =>
          app.caller.connectionTree.rebuildIndex({
            connectionId: 'non-existent',
            dbName: 'db',
            collectionName: 'col',
            indexName: 'idx'
          })
      ]
    ];

    it.each(cases)('%s throws NOT_FOUND for non-existent connection', async (_name, callFn) => {
      const error = await rejection(callFn());
      expect(error.message).toMatch(/not found/i);
    });
  });

  /**
   * `connect` on a connection saved with "Save password" off.
   *
   * These need no server: the password gate is checked while the URI is being assembled, before a
   * socket is opened. That is also what makes the assertions sharp — a refused connection to
   * `127.0.0.1:1` is the PROOF that the gate let the attempt through, so the two outcomes are
   * distinguishable without a Mongo instance either way.
   *
   * The reason this lives here and not only in the `sessionPasswords` unit tests: the pooled path
   * (`ConnectionPool.createConnection`) and the one-shot path (`MongoClientFactory.createClient`)
   * are separate, and `connect` uses the pooled one. Patching only the factory left every unit
   * test green and `connect` still opening a credential-less URI.
   */
  describe('connect without a stored password', () => {
    /** A `savePassword: false` connection as it sits on disk: a username and no credential. */
    const seedNoPassword = (name: string) =>
      seedConnection(app, { name, uri: 'mongodb://alice@127.0.0.1:1', timeout: 1000 });

    it('answers UNAUTHORIZED / PASSWORD_REQUIRED when no password is supplied', async () => {
      const id = seedNoPassword('needs-password');
      const error = await rejection<{ message: string; code?: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      // The renderer matches on the MESSAGE, because that is what survives the tRPC boundary
      // intact — a reworded sentence here silently turns the prompt into an error toast.
      expect(error.message).toBe('PASSWORD_REQUIRED');
      expect(error.code).toBe('UNAUTHORIZED');
    });

    it('gets past the gate once a password is supplied', async () => {
      const id = seedNoPassword('has-answer');
      const error = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({
          connectionId: id,
          password: 'whatever',
          configRevision: 1
        })
      );
      // A network failure rather than PASSWORD_REQUIRED: the URI was assembled and the driver
      // actually tried. Nothing here can assert authentication succeeded without a server, and
      // that is the auth suites' job, not this one's.
      expect(error.message).not.toBe('PASSWORD_REQUIRED');
      expect(error.message).toMatch(/ECONNREFUSED/);
    });

    it('refuses a password typed for a revision the profile has left, and holds nothing', async () => {
      const id = seedNoPassword('repointed');
      const profile = await app.runtime.connectionService.getById(id);
      // The prompt showed revision 1; an edit meanwhile repointed the profile to another server.
      await app.runtime.profileService.edit(
        { ...(profile as NonNullable<typeof profile>), uri: 'mongodb://alice@127.0.0.2:1' },
        {}
      );
      expect((await app.runtime.connectionService.getById(id))?.configRevision).toBe(2);
      const error = await rejection<{ message: string; code?: string }>(
        app.caller.connectionTree.connect({
          connectionId: id,
          password: 'typed-for-a',
          configRevision: 1
        })
      );
      expect(error.code).toBe('CONFLICT');
      expect(error.message).toBe(PROFILE_CHANGED_TEXT);
      expect(hasSessionPassword(id)).toBe(false);
    });

    it('refuses a password with no revision at input', async () => {
      const id = seedNoPassword('no-revision');
      const error = await rejection<{ code?: string }>(
        app.caller.connectionTree.connect({ connectionId: id, password: 'x' })
      );
      expect(error.code).toBe('BAD_REQUEST');
      expect(hasSessionPassword(id)).toBe(false);
    });

    it('holds the password for later attempts within the session', async () => {
      const id = seedNoPassword('remembers');
      await rejection(
        app.caller.connectionTree.connect({ connectionId: id, password: 'held', configRevision: 1 })
      );

      // The second attempt sends no password and must NOT be refused: one prompt covers the
      // session, which is the whole point of holding it rather than asking per operation.
      const second = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(second.message).toMatch(/ECONNREFUSED/);
    });

    it('forgets the password on disconnect, so a typo can be corrected', async () => {
      const id = seedNoPassword('forgets');
      await rejection(
        app.caller.connectionTree.connect({ connectionId: id, password: 'typo', configRevision: 1 })
      );

      await app.caller.providerProfiles.disconnect({ connectionId: id });

      const again = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(again.message).toBe('PASSWORD_REQUIRED');
    });

    it('holds passwords per connection, not per process', async () => {
      const first = seedNoPassword('conn-a');
      const second = seedNoPassword('conn-b');
      await rejection(
        app.caller.connectionTree.connect({ connectionId: first, password: 'a', configRevision: 1 })
      );

      const error = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: second })
      );
      expect(error.message).toBe('PASSWORD_REQUIRED');
    });

    it('leaves a connection that stores its own password alone', async () => {
      const id = seedConnection(app, {
        name: 'stores-it',
        uri: 'mongodb://alice:secret@127.0.0.1:1',
        timeout: 1000
      });
      const error = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(error.message).toMatch(/ECONNREFUSED/);
    });
  });

  /**
   * The same flow against a server that can actually reject a password.
   *
   * Everything above stops at the gate; only a real SCRAM server distinguishes "the password was
   * held and sent" from "the password was held and WRONG", and that second case is the one the
   * renderer's retry loop depends on. Without it the loop's second iteration is unreachable: a
   * rejected password would surface as an opaque auth error rather than as `PASSWORD_REQUIRED`,
   * so the user would get one prompt, one failure, and no way to correct a typo.
   */
  describe.skipIf(!SCRAM_UP)('connect against a real SCRAM server', () => {
    /** `testuser` / `testpass` on `mongodb-scram`, stored WITHOUT its password. */
    const seedScram = (name: string) =>
      seedConnection(app, {
        name,
        uri: `mongodb://testuser@localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`,
        timeout: 5000
      });

    it('connects when the supplied password is right', async () => {
      const id = seedScram('right-password');
      await app.caller.connectionTree.connect({
        connectionId: id,
        password: 'testpass',
        configRevision: 1
      });
      expect((await app.caller.connectionTree.getConnectionStatuses())[id]).toBe('online');
      await app.caller.providerProfiles.disconnect({ connectionId: id });
    });

    it('answers PASSWORD_REQUIRED again when the supplied password is wrong', async () => {
      const id = seedScram('wrong-password');
      const error = await rejection<{ message: string; code?: string }>(
        app.caller.connectionTree.connect({
          connectionId: id,
          password: 'not-testpass',
          configRevision: 1
        })
      );
      // Mapped, not passed through: the renderer matches this exact string to decide between
      // re-prompting and showing an error toast.
      expect(error.message).toBe('PASSWORD_REQUIRED');
      expect(error.code).toBe('UNAUTHORIZED');
    });

    it('drops a rejected password instead of holding it for the session', async () => {
      const id = seedScram('drops-the-typo');
      await rejection(
        app.caller.connectionTree.connect({ connectionId: id, password: 'typo', configRevision: 1 })
      );

      // The held value is asserted DIRECTLY. Going through `connect` again cannot tell the two
      // states apart: a held typo also answers `PASSWORD_REQUIRED`, by the very mapping being
      // tested here, so a second-call assertion stays green whether the drop happens or not.
      expect(hasSessionPassword(id)).toBe(false);

      const second = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(second.message).toBe('PASSWORD_REQUIRED');
    });

    it('does not prompt for a connection that stores its own password', async () => {
      // Without the "is one held?" check, a wrong STORED password would also be answered with
      // `PASSWORD_REQUIRED` — and the prompt would be a dead end: the stored URI already carries
      // a credential, so `uriNeedsPassword` is false and nothing the user typed would be used.
      const id = seedConnection(app, {
        name: 'stores-a-wrong-one',
        uri: `mongodb://testuser:not-testpass@localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`,
        timeout: 5000
      });

      const error = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(error.message).not.toBe('PASSWORD_REQUIRED');
      expect(error.message).toMatch(/[Aa]uthentication failed/);
    });

    it('accepts the right password after a wrong one, in the same session', async () => {
      // The retry loop's whole purpose. A held typo would make this fail.
      const id = seedScram('second-time-lucky');
      await rejection(
        app.caller.connectionTree.connect({ connectionId: id, password: 'typo', configRevision: 1 })
      );
      await app.caller.connectionTree.connect({
        connectionId: id,
        password: 'testpass',
        configRevision: 1
      });
      await app.caller.providerProfiles.disconnect({ connectionId: id });
    });

    /**
     * The same server, but the connection saved the way the FORM saves it — and the shape every
     * real "Save password off" connection has on disk.
     *
     * `seedScram` above writes a bare row: no `authMethod`, no `username`, so `createAuthStrategy`
     * picks `NoAuthStrategy` and the driver is left to read the credential out of the URI, which
     * is where `applySessionPassword` put it. That is not what the form stores. It stores
     * `authMethod: 'username-password'` and the username, with the password withheld — and THAT
     * path built `auth: { username, password: '' }`, which replaces the URI's credential instead
     * of adding to it. The server answered `AuthenticationFailed`, `connect` mapped it back to
     * `PASSWORD_REQUIRED`, and the prompt reappeared claiming the password was wrong no matter how
     * right it was. Every case above stayed green throughout.
     */
    for (const authMethod of ['username-password', 'scram-sha-256'] as const) {
      it(`connects a form-saved ${authMethod} connection whose password is withheld`, async () => {
        const created = await addConnection(app, {
          name: `form-saved-${authMethod}`,
          uri: `mongodb://testuser@localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`,
          connectionMode: 'form',
          authMethod,
          authSource: 'admin',
          username: 'testuser',
          savePassword: false,
          timeout: 5000
        });

        await app.caller.connectionTree.connect({
          connectionId: created.id,
          password: 'testpass',
          configRevision: created.configRevision ?? 1
        });
        expect((await app.caller.connectionTree.getConnectionStatuses())[created.id]).toBe(
          'online'
        );
        await app.caller.providerProfiles.disconnect({ connectionId: created.id });
      });
    }

    it('keeps a working password held for the rest of the session', async () => {
      const id = seedScram('stays-held');
      await app.caller.connectionTree.connect({
        connectionId: id,
        password: 'testpass',
        configRevision: 1
      });
      expect(hasSessionPassword(id)).toBe(true);
      await app.caller.providerProfiles.disconnect({ connectionId: id });

      // Disconnect forgets it, so this one must ask again — the pair of assertions is what
      // distinguishes "held per session" from "held forever" and from "not held at all".
      const error = await rejection<{ message: string }>(
        app.caller.connectionTree.connect({ connectionId: id })
      );
      expect(error.message).toBe('PASSWORD_REQUIRED');
    });
  });
  // Creating inside a write-protected connection

  /**
   * `createDatabase` and `createCollection` are administration writes like the rest: a connection
   * marked write-protected refuses every write by default, creating included.
   *
   * No MongoDB is needed for any of this. The guard runs before `withMongoClient`, so a refusal
   * never opens a socket, and the allowed cases are asserted on the error they DO reach: a
   * connection failure against a URI nothing is listening on, which is proof the guard let them
   * through.
   */
  describe('create under write protection', () => {
    const UNREACHABLE = 'mongodb://127.0.0.1:1/';

    /*
     * `timeout` becomes `serverSelectionTimeoutMS` (`providers/mongodb/client/mongoClientOptions.ts`), and
     * it is the difference between this block costing a second and costing a minute: the driver
     * retries a refused connection for the whole selection window, so the default 30 s was paid
     * twice by the two cases the guard deliberately lets through.
     */
    const protectedBy = (writeProtection: Record<string, unknown>) =>
      seedConnection(app, {
        name: `protected-${Math.random()}`,
        uri: UNREACHABLE,
        timeout: 200,
        writeProtection
      });

    it('refuses createDatabase on a fully protected connection', async () => {
      const connectionId = protectedBy({ enabled: true });

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.connectionTree.createDatabase({ connectionId, dbName: 'analytics' })
      );

      // FORBIDDEN, not BAD_REQUEST: the renderer tells "you may not" from "that failed".
      expect(error.code).toBe('FORBIDDEN');
      expect(error.message).toContain('create database');
      expect(error.message).toContain('write-protected');
    });

    it('refuses createCollection inside a protected database', async () => {
      const connectionId = protectedBy({ enabled: true, protectedDatabases: ['shop'] });

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.connectionTree.createCollection({
          connectionId,
          dbName: 'shop',
          collectionName: 'orders'
        })
      );

      expect(error.code).toBe('FORBIDDEN');
      expect(error.message).toContain('create collection');
      expect(error.message).toContain('shop.orders');
    });

    it('lets the confirmed call through, carrying the bypass', async () => {
      const connectionId = protectedBy({ enabled: true });

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.connectionTree.createDatabase({
          connectionId,
          dbName: 'analytics',
          bypassWriteProtection: true
        })
      );

      // Past the guard, so the only thing left to fail is the connection itself.
      expect(error.code).not.toBe('FORBIDDEN');
    });

    /**
     * The reason `createDatabase` asks about its initial COLLECTION rather than about the
     * database. A new database is never in `protectedDatabases`, and the database-wide question
     * answers "yes" whenever any collection filter exists — a fail-safe built for a drop, which
     * destroys every collection it names. Creating destroys nothing, so that branch would refuse
     * a database nobody protected.
     */
    it('allows a new database when only unrelated collections are protected', async () => {
      const connectionId = protectedBy({ enabled: true, protectedCollections: ['orders'] });

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.connectionTree.createDatabase({ connectionId, dbName: 'analytics' })
      );

      expect(error.code).not.toBe('FORBIDDEN');
    });

    it('refuses when the initial collection is itself protected', async () => {
      const connectionId = protectedBy({ enabled: true, protectedCollections: ['orders'] });

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.connectionTree.createDatabase({
          connectionId,
          dbName: 'analytics',
          collectionName: 'orders'
        })
      );

      expect(error.code).toBe('FORBIDDEN');
    });
  });
});

/**
 * The status, connect and warm connect read the runtime's query pool, not a module getter (M02
 * adapter 5).
 */
describe.skipIf(!PLAIN_UP)('the runtime pool behind the status, connect and warm routes', () => {
  let app: TestApp;
  beforeEach(async () => {
    app = await createTestApp('connection-tree-pool');
  });
  afterEach(() => app.cleanup());

  const plain = () =>
    seedConnection(app, { name: 'plain', uri: `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}` });
  const status = async (id: string) =>
    (await app.caller.connectionTree.getConnectionStatuses())[id];

  it('connect opens the runtime pool, and the status route reads it', async () => {
    const id = plain();
    expect(await status(id)).toBe('offline');
    await app.caller.connectionTree.connect({ connectionId: id });
    expect([app.runtime.connectionPool.has(id), await status(id)]).toEqual([true, 'online']);
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect(await status(id)).toBe('offline');
  });

  it('activating a query tab warms the runtime pool', async () => {
    const id = plain();
    const tab = await app.caller.tab.addQuery({
      connectionId: id,
      dbName: 'warm',
      code: 'db.x.find()',
      title: 'warm',
      panelId: app.defaultPanelId
    });
    await app.caller.tab.activate({ id: tab.id });
    for (let i = 0; i < 200 && !app.runtime.connectionPool.has(id); i++) await Bun.sleep(10);
    expect(app.runtime.connectionPool.has(id)).toBe(true);
  });
});
