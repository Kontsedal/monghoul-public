/**
 * Which MCP calls write into write-protected scope, and what the card is told about them.
 *
 * The guard answers a question instead of making a decision: the card carries the answer, states
 * it, and holds its confirming button inert until the user ticks an override. So what is pinned
 * here is the DETECTION and the words. That the answer actually raises the bar (forced `ask`, no
 * session trust, no Approve until ticked) belongs to `mcpServer.ts`, the card and the integration
 * suite.
 */
import { describe, expect, it } from 'bun:test';
import { createWriteProtectionGuard } from '@sidecar/mcp/access/mcpWriteProtectionGuard';

type Protection = {
  enabled?: boolean;
  protectedDatabases?: string[];
  protectedCollections?: string[];
};

function guardFor(connections: Record<string, { name: string; writeProtection?: Protection }>) {
  return createWriteProtectionGuard({
    connectionService: {
      getById: async (id: string) => connections[id] as never
    } as never
  });
}

const PROTECTED = { 'c-1': { name: 'Prod-EU', writeProtection: { enabled: true } } };
const OPEN = { 'c-1': { name: 'Local', writeProtection: { enabled: false } } };

describe('query_execute', () => {
  const call = (code: string, dbName = 'shop') => ({ connectionId: 'c-1', dbName, code });

  it('reports a destructive query on a protected connection', async () => {
    const notice = await guardFor(PROTECTED).check(
      'query_execute',
      call('db.orders.deleteMany({})')
    );

    expect(notice).toEqual({ connectionName: 'Prod-EU', target: 'shop', scope: 'database' });
  });

  /**
   * The connection is named because the user set the protection BY name; the target is named
   * separately because the two often collide: the demo connection's own scratch database is also
   * called `demo`.
   */
  it('names the connection and the target separately', async () => {
    const guard = guardFor({ 'c-1': { name: 'demo', writeProtection: { enabled: true } } });

    const notice = await guard.check('query_execute', call('db.x.drop()', 'demo'));

    expect(notice?.connectionName).toBe('demo');
    expect(notice?.target).toBe('demo');
  });

  it('says nothing about a read on the same protected connection', async () => {
    const notice = await guardFor(PROTECTED).check(
      'query_execute',
      call('db.orders.find({}).limit(5)')
    );

    expect(notice).toBeNull();
  });

  it('says nothing about a destructive query when protection is off', async () => {
    const notice = await guardFor(OPEN).check('query_execute', call('db.orders.deleteMany({})'));

    expect(notice).toBeNull();
  });

  /**
   * A named list protects those databases and NO others. Over-protection merely annoys;
   * under-protection lets an assistant into a database the setting says is covered.
   */
  it('respects a database allowlist rather than protecting everything', async () => {
    const guard = guardFor({
      'c-1': { name: 'Prod', writeProtection: { enabled: true, protectedDatabases: ['payments'] } }
    });

    expect(await guard.check('query_execute', call('db.x.drop()', 'payments'))).not.toBeNull();
    expect(await guard.check('query_execute', call('db.x.drop()', 'scratch'))).toBeNull();
  });

  /**
   * The tool's own "Connection not found" is the accurate answer and is already tested there. A
   * guard that invented its own would turn a typo into a security-shaped message.
   */
  it('stands down for a connection that does not exist', async () => {
    expect(await guardFor({}).check('query_execute', call('db.orders.drop()'))).toBeNull();
  });

  it('stands down when the call names no code or no target', async () => {
    const guard = guardFor(PROTECTED);

    expect(await guard.check('query_execute', { connectionId: 'c-1', dbName: 'shop' })).toBeNull();
    expect(await guard.check('query_execute', { code: 'db.x.drop()' })).toBeNull();
    expect(await guard.check('query_execute', undefined)).toBeNull();
  });
});

describe('the clone tools', () => {
  const cloneCollection = {
    sourceConnectionId: 'c-2',
    sourceDbName: 'shop',
    sourceCollectionName: 'orders',
    targetConnectionId: 'c-1',
    targetDbName: 'shop',
    targetCollectionName: 'orders'
  };

  it('reports a copy INTO a protected target, down to the collection', async () => {
    const notice = await guardFor(PROTECTED).check('mongodb_collection_copy', cloneCollection);

    expect(notice).toEqual({
      connectionName: 'Prod-EU',
      target: 'shop.orders',
      scope: 'collection'
    });
  });

  it('reports a whole-database copy as covering the database', async () => {
    const notice = await guardFor(PROTECTED).check('mongodb_database_copy', {
      sourceConnectionId: 'c-2',
      sourceDbName: 'shop',
      targetConnectionId: 'c-1',
      targetDbName: 'shop'
    });

    expect(notice).toEqual({ connectionName: 'Prod-EU', target: 'shop', scope: 'database' });
  });

  /**
   * The direction matters and is easy to get backwards. "Clone prod to local before doing
   * something risky" is the workflow the tool's own description recommends — protecting prod must
   * not raise the bar on it, because nothing is written to prod.
   */
  it('says nothing about a copy OUT of a protected connection', async () => {
    const notice = await guardFor(PROTECTED).check('mongodb_collection_copy', {
      ...cloneCollection,
      sourceConnectionId: 'c-1',
      targetConnectionId: 'c-9'
    });

    expect(notice).toBeNull();
  });

  /**
   * Fails safe for a whole-database copy: a collection filter counts, because writing into a
   * database can land in any collection it names. Same rule as `isProtectedTarget`.
   */
  it('treats a collection filter as covering a whole-database copy', async () => {
    const guard = guardFor({
      'c-1': {
        name: 'Prod',
        writeProtection: { enabled: true, protectedCollections: ['payments'] }
      }
    });

    const notice = await guard.check('mongodb_database_copy', {
      sourceConnectionId: 'c-2',
      sourceDbName: 'shop',
      targetConnectionId: 'c-1',
      targetDbName: 'shop'
    });

    expect(notice).not.toBeNull();
  });
});

describe('every other tool', () => {
  /**
   * The guard answers about writes to a SERVER. A tool that cannot reach one has nothing for
   * write protection to say about it, and raising the bar on one would be a prompt nobody could
   * explain.
   */
  it.each([
    'profile_list',
    'resource_list',
    'mongodb_schema_analyze',
    'result_get',
    'sidebar_node_remove',
    'theme_delete',
    'profile_delete'
  ])('stands down for %s', async (tool) => {
    const notice = await guardFor(PROTECTED).check(tool, {
      connectionId: 'c-1',
      dbName: 'shop',
      targetConnectionId: 'c-1',
      targetDbName: 'shop'
    });

    expect(notice).toBeNull();
  });
});
