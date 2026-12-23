/**
 * A damaged `scope` column never grants more than the scope it was damaged from. Each case is a
 * stored JSON value and the well-formed minimal scope it stands for, and every probe the parsed
 * scope allows must be one the well-formed scope allows too. The read goes through the
 * repository against a real SQLite file, which is the boundary the MCP gate reads.
 */
import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { isConnectionAllowed, isDatabaseAllowed, type MCPScope } from '@shared/mcp/mcpScope';
import { mcpScopeInputSchema, parseStoredMCPScope } from '@sidecar/mcp/access/mcpScopeSchema';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

const { db, sqlite, path } = createTestDatabase('mcp-scope-malformed');
const repository = new MCPSettingsRepository(db, testSecretsProvider());

beforeEach(() => {
  sqlite.exec('DELETE FROM mcp_settings');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

async function readStored(json: string): Promise<MCPScope> {
  sqlite
    .query(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, ?, 0)`
    )
    .run(json);
  return (await repository.get()).scope;
}

/** Every target a probe can name: two connections, each with two databases and none. */
const PROBES: Array<[string, string | undefined]> = [
  ['c1', undefined],
  ['c1', 'a'],
  ['c1', 'b'],
  ['c2', undefined],
  ['c2', 'a'],
  ['c2', 'b']
];

const allows = (scope: MCPScope, [connectionId, dbName]: [string, string | undefined]) =>
  isConnectionAllowed(scope, connectionId) && isDatabaseAllowed(scope, connectionId, dbName);

const ONE_DB = { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['a'] }] };
const NOTHING = { mode: 'selected', connections: [] };
const DENY_ALL: MCPScope = { mode: 'selected', connections: [] };

type Case = { name: string; stored: unknown; wellFormed: unknown; parsed: MCPScope };

const CASES: Case[] = [
  // The databases list, which decides between some databases and every database.
  ...[
    ['a string', 'a'],
    ['an object', {}],
    ['a number', 5],
    ['a boolean', true]
  ].map(
    ([label, databases]): Case => ({
      name: `databases is ${label}`,
      stored: { mode: 'selected', connections: [{ connectionId: 'c1', databases }] },
      wellFormed: ONE_DB,
      parsed: DENY_ALL
    })
  ),
  {
    name: 'a database name is a number',
    stored: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['a', 5] }] },
    wellFormed: ONE_DB,
    parsed: DENY_ALL
  },
  {
    name: 'a database name is null',
    stored: { mode: 'selected', connections: [{ connectionId: 'c1', databases: [null] }] },
    wellFormed: ONE_DB,
    parsed: DENY_ALL
  },
  {
    name: 'a database name is empty',
    stored: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['a', ''] }] },
    wellFormed: ONE_DB,
    parsed: DENY_ALL
  },
  // The entry: dropped, while a well-formed sibling keeps its access.
  {
    name: 'an entry has an extra key',
    stored: {
      mode: 'selected',
      connections: [
        { connectionId: 'c1', databases: ['a'], everything: true },
        { connectionId: 'c2', databases: null }
      ]
    },
    wellFormed: {
      mode: 'selected',
      connections: [
        { connectionId: 'c1', databases: ['a'] },
        { connectionId: 'c2', databases: null }
      ]
    },
    parsed: { mode: 'selected', connections: [{ connectionId: 'c2', databases: null }] }
  },
  {
    name: 'an entry has a numeric connection id',
    stored: { mode: 'selected', connections: [{ connectionId: 5, databases: null }] },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'an entry is a bare string',
    stored: { mode: 'selected', connections: ['c1'] },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'an entry is null',
    stored: { mode: 'selected', connections: [null, { connectionId: 'c1', databases: ['a'] }] },
    wellFormed: ONE_DB,
    parsed: { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['a'] }] }
  },
  {
    name: 'a connection is listed twice, the wider entry second',
    stored: {
      mode: 'selected',
      connections: [
        { connectionId: 'c1', databases: ['a'] },
        { connectionId: 'c1', databases: null }
      ]
    },
    wellFormed: ONE_DB,
    parsed: DENY_ALL
  },
  // The outer shape: the whole scope reaches nothing.
  {
    name: 'the mode is unknown',
    stored: { mode: 'everything', connections: [] },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'the mode is missing',
    stored: { connections: [{ connectionId: 'c1', databases: ['a'] }] },
    wellFormed: ONE_DB,
    parsed: DENY_ALL
  },
  {
    name: 'connections is null',
    stored: { mode: 'selected', connections: null },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'connections is an object',
    stored: { mode: 'selected', connections: { c1: null } },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'the scope has an extra key',
    stored: { mode: 'selected', connections: [], allowAll: true },
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'the scope is an array',
    stored: [],
    wellFormed: NOTHING,
    parsed: DENY_ALL
  },
  {
    name: 'the scope is a string',
    stored: 'all',
    wellFormed: NOTHING,
    parsed: DENY_ALL
  }
];

describe('a malformed stored scope gains no access', () => {
  for (const testCase of CASES) {
    it(testCase.name, async () => {
      const parsed = await readStored(JSON.stringify(testCase.stored));
      const wellFormed = await (async () => {
        sqlite.exec('DELETE FROM mcp_settings');
        return readStored(JSON.stringify(testCase.wellFormed));
      })();

      const gained = PROBES.filter((probe) => allows(parsed, probe) && !allows(wellFormed, probe));
      expect(gained).toEqual([]);
      expect(parsed).toEqual(testCase.parsed);
    });
  }

  it('leaves an absent value to the caller, which denies a NULL column', async () => {
    // A column whose JSON failed to parse reads as null too (`storage/jsonColumn.ts`).
    expect(parseStoredMCPScope(null)).toBeNull();
    expect(parseStoredMCPScope(undefined)).toBeNull();
    sqlite.exec(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, NULL, 0)`
    );
    expect((await repository.get()).scope).toEqual(DENY_ALL);
  });

  it('reads the well-formed shapes as written', async () => {
    expect(await readStored(JSON.stringify(ONE_DB))).toEqual(ONE_DB as MCPScope);
    sqlite.exec('DELETE FROM mcp_settings');
    expect(await readStored('{"mode":"all","connections":[]}')).toEqual({
      mode: 'all',
      connections: []
    });
    sqlite.exec('DELETE FROM mcp_settings');
    // A scope stored before `databases` existed names whole connections.
    expect(await readStored('{"mode":"selected","connections":[{"connectionId":"c1"}]}')).toEqual({
      mode: 'selected',
      connections: [{ connectionId: 'c1', databases: null }]
    });
  });
});

/** `mcp.updateSettings` takes the scope through the same entry schema, and refuses the write. */
describe('the scope a settings write sends', () => {
  const refused = [
    { mode: 'selected', connections: [{ connectionId: 'c1', databases: 'a' }] },
    { mode: 'selected', connections: [{ connectionId: 'c1', databases: [5] }] },
    { mode: 'selected', connections: [{ connectionId: '', databases: null }] },
    { mode: 'selected', connections: [{ connectionId: 'c1', everything: true }] },
    { mode: 'selected', connections: null },
    { mode: 'everything', connections: [] },
    { mode: 'selected', connections: [], allowAll: true }
  ];

  for (const scope of refused) {
    it(`refuses ${JSON.stringify(scope)}`, () => {
      expect(mcpScopeInputSchema.safeParse(scope).success).toBe(false);
    });
  }

  it('takes the shapes the access picker sends', () => {
    for (const scope of [
      { mode: 'all', connections: [] },
      { mode: 'selected', connections: [] },
      { mode: 'selected', connections: [{ connectionId: 'c1', databases: null }] },
      { mode: 'selected', connections: [{ connectionId: 'c1', databases: ['a'] }] }
    ]) {
      expect(mcpScopeInputSchema.safeParse(scope).success).toBe(true);
    }
  });
});
