/**
 * A damaged block list or tool policy never makes a tool more reachable than the strictest
 * well-formed value of that column. Each case is the stored text and the well-formed value it
 * stands for. A damaged case stands for the strictest value, and the read must say it is damaged.
 * The read goes through the repository against a real SQLite file, which is what the MCP gate reads.
 */
import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { effectiveDecision, type MCPToolPolicy } from '@shared/mcp/mcpApprovals';
import {
  isBlockableCategory,
  TOOL_CATEGORIES_LIST,
  type ToolCategory
} from '@shared/mcp/mcpCategories';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { toolBlockOf } from '@sidecar/mcp/access/toolBlocks';
import { TOOL_NAMES } from '@sidecar/mcp/toolInfo/toolNames';
import { tierOf } from '@sidecar/mcp/toolInfo/toolTouches';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

const { db, sqlite, path } = createTestDatabase('mcp-settings-malformed');
const repository = new MCPSettingsRepository(db, testSecretsProvider());

beforeEach(() => {
  sqlite.exec('DELETE FROM mcp_settings');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

type Column = 'blocked_categories' | 'blocked_tools' | 'tool_policy';

/** A row as an upgraded store holds it: the column under test is the only one set. */
function store(column: Column, value: string | number | null): void {
  sqlite
    .query(
      `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, ${column}, updated_at)
       VALUES (1, 1, 'tok', 0, 27320, '{"mode":"all","connections":[]}', ?, 0)`
    )
    .run(value);
}

const ALL_CATEGORIES = TOOL_CATEGORIES_LIST.filter((category) => isBlockableCategory(category));
const STRICT_POLICY: MCPToolPolicy = { workspace: 'ask', appDelete: 'ask', database: 'ask' };
const reachable = (lists: { blockedCategories?: ToolCategory[]; blockedTools?: string[] }) =>
  TOOL_NAMES.filter((tool) => toolBlockOf(lists, tool) === null);
const runsUnasked = (policy: MCPToolPolicy) =>
  TOOL_NAMES.filter((tool) => effectiveDecision(policy, tool, tierOf(tool)) === 'allow');

type ListCase = {
  name: string;
  stored: string | number | null;
  stands: string[];
  damaged: boolean;
};

const json = (value: unknown) => JSON.stringify(value);

/** The cases both block lists share. `name` is a real entry of the list under test. */
function listCases(name: string, unknown: string): ListCase[] {
  return [
    { name: 'NULL, never set', stored: null, stands: [], damaged: false },
    { name: 'an empty list', stored: '[]', stands: [], damaged: false },
    { name: 'one entry', stored: json([name]), stands: [name], damaged: false },
    // An unknown name matches no tool; it must not make the read damaged or open anything.
    { name: 'an unknown name', stored: json([name, unknown]), stands: [name], damaged: false },
    { name: 'text that is not JSON', stored: '[', stands: [], damaged: true },
    { name: 'empty text', stored: '', stands: [], damaged: true },
    { name: 'JSON null', stored: 'null', stands: [], damaged: true },
    { name: 'a string', stored: json(name), stands: [], damaged: true },
    { name: 'an object', stored: json({ 0: name }), stands: [], damaged: true },
    { name: 'a number in SQL', stored: 5, stands: [], damaged: true },
    { name: 'a number entry', stored: json([name, 5]), stands: [], damaged: true },
    { name: 'a null entry', stored: json([name, null]), stands: [], damaged: true },
    { name: 'a nested list', stored: json([[name]]), stands: [], damaged: true },
    { name: 'an empty name', stored: json([name, '']), stands: [], damaged: true }
  ];
}

describe('a damaged blocked_categories column', () => {
  for (const testCase of listCases('pinned', 'no_such_group')) {
    it(`${testCase.name}: ${testCase.damaged ? 'blocks every group, says so' : 'reads as written'}`, async () => {
      store('blocked_categories', testCase.stored);
      const settings = await repository.get();

      const strictest = testCase.damaged ? ALL_CATEGORIES : (testCase.stands as ToolCategory[]);
      const allowed = new Set(reachable({ blockedCategories: strictest }));
      for (const tool of reachable(settings)) expect(allowed.has(tool)).toBe(true);
      expect(settings.unreadable?.includes('blockedCategories') ?? false).toBe(testCase.damaged);
      if (testCase.damaged) expect(settings.blockedCategories).toEqual(ALL_CATEGORIES);
    });
  }
});

describe('a damaged blocked_tools column', () => {
  for (const testCase of listCases('pin_set', 'no_such_tool')) {
    it(`${testCase.name}: ${testCase.damaged ? 'blocks every tool, says so' : 'reads as written'}`, async () => {
      store('blocked_tools', testCase.stored);
      const settings = await repository.get();

      const strictest = testCase.damaged ? [...TOOL_NAMES] : testCase.stands;
      const allowed = new Set(reachable({ blockedTools: strictest }));
      for (const tool of reachable(settings)) expect(allowed.has(tool)).toBe(true);
      if (testCase.damaged) expect(reachable(settings)).toEqual([]);
      expect(settings.unreadable?.includes('blockedTools') ?? false).toBe(testCase.damaged);
    });
  }

  it('keeps an unknown name, so a newer version’s switch survives a write here', async () => {
    store('blocked_tools', json(['pin_set', 'no_such_tool']));
    expect((await repository.get()).blockedTools).toEqual(['pin_set', 'no_such_tool']);
  });
});

type PolicyCase = {
  name: string;
  stored: string | number | null;
  stands: MCPToolPolicy;
  damaged: boolean;
};

const TIERS = { workspace: 'allow', appDelete: 'ask', database: 'allow' } as const;
/** Review mode is off in the stored row, so a NULL policy derives to every row on Allow. */
const FROM_REVIEW_OFF: MCPToolPolicy = {
  workspace: 'allow',
  appDelete: 'allow',
  database: 'allow'
};

const POLICY_CASES: PolicyCase[] = [
  { name: 'NULL, never set', stored: null, stands: FROM_REVIEW_OFF, damaged: false },
  { name: 'three rows', stored: json(TIERS), stands: TIERS, damaged: false },
  {
    name: 'an Ask override',
    stored: json({ ...TIERS, toolOverrides: { query_execute: 'ask' } }),
    stands: { ...TIERS, toolOverrides: { query_execute: 'ask' } },
    damaged: false
  },
  {
    name: 'an override for an unknown tool',
    stored: json({ ...TIERS, toolOverrides: { no_such_tool: 'allow', query_execute: 'ask' } }),
    stands: { ...TIERS, toolOverrides: { query_execute: 'ask' } },
    damaged: false
  },
  {
    name: 'the legacy two-class shape',
    stored: json({ write: 'allow', destructive: 'ask' }),
    stands: { workspace: 'allow', appDelete: 'ask', database: 'ask' },
    damaged: false
  },
  ...(
    [
      ['text that is not JSON', '{'],
      ['empty text', ''],
      ['JSON null', 'null'],
      ['a list', json([TIERS])],
      ['a string', json('ask')],
      ['a number in SQL', 7],
      ['a row missing', json({ workspace: 'allow', appDelete: 'ask' })],
      ['a row with an unknown decision', json({ ...TIERS, database: 'deny' })],
      ['a row that is not a string', json({ ...TIERS, database: true })],
      ['an unknown key', json({ ...TIERS, toolOverides: { query_execute: 'ask' } })],
      ['overrides that are a list', json({ ...TIERS, toolOverrides: ['query_execute'] })],
      [
        'an override with an unknown decision',
        json({ ...TIERS, toolOverrides: { query_execute: 'deny' } })
      ],
      ['an override that is null', json({ ...TIERS, toolOverrides: { query_execute: null } })],
      ['an override with an empty name', json({ ...TIERS, toolOverrides: { '': 'ask' } })],
      ['a legacy class with an unknown decision', json({ write: 'allow', destructive: 'maybe' })]
    ] as const
  ).map(([name, stored]): PolicyCase => ({ name, stored, stands: STRICT_POLICY, damaged: true }))
];

describe('a damaged tool_policy column', () => {
  for (const testCase of POLICY_CASES) {
    it(`${testCase.name}: ${testCase.damaged ? 'asks for every change, says so' : 'reads as written'}`, async () => {
      store('tool_policy', testCase.stored);
      const settings = await repository.get();

      const allowed = new Set(runsUnasked(testCase.stands));
      for (const tool of runsUnasked(settings.toolPolicy)) expect(allowed.has(tool)).toBe(true);
      expect(settings.unreadable?.includes('toolPolicy') ?? false).toBe(testCase.damaged);
      if (testCase.damaged) expect(settings.toolPolicy).toEqual(STRICT_POLICY);
    });
  }
});

describe('a save while a column is damaged', () => {
  it('leaves the damaged columns as they are and keeps saying so', async () => {
    store('blocked_tools', '[');
    sqlite.exec(`UPDATE mcp_settings SET blocked_categories = 'x', tool_policy = '{' WHERE id = 1`);

    const saved = await repository.save({ skipQueryTabs: true });

    const row = sqlite
      .query('SELECT blocked_categories, blocked_tools, tool_policy FROM mcp_settings WHERE id = 1')
      .get();
    expect(row).toEqual({ blocked_categories: 'x', blocked_tools: '[', tool_policy: '{' });
    expect([...(saved.unreadable ?? [])].sort()).toEqual([
      'blockedCategories',
      'blockedTools',
      'toolPolicy'
    ]);
    expect(reachable(saved)).toEqual([]);
    expect(saved.toolPolicy).toEqual(STRICT_POLICY);
  });

  it('replaces a damaged column the user saves again, and stops saying it is damaged', async () => {
    store('blocked_tools', '[');

    const saved = await repository.save({ blockedTools: ['pin_set'] });

    expect(saved.unreadable ?? []).toEqual([]);
    expect(saved.blockedTools).toEqual(['pin_set']);
    expect((await repository.get()).unreadable ?? []).toEqual([]);
  });

  it('replaces a damaged policy with the rows the user sets', async () => {
    store('tool_policy', '{');

    const saved = await repository.save({ toolPolicy: TIERS });

    expect(saved.unreadable ?? []).toEqual([]);
    expect((await repository.get()).toolPolicy).toEqual(TIERS);
  });
});
