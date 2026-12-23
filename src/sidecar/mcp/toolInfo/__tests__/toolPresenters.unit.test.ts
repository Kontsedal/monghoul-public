import { describe, expect, it } from 'bun:test';
import { presentedToolNames, presentTool } from '@sidecar/mcp/toolInfo/toolPresenters';
import { TOOL_RISK } from '@sidecar/mcp/toolInfo/toolRisk';

/** The map read by a name known only at run time. */
const TOOL_RISK_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_RISK;

/**
 * The drift check `toolRisk.unit.test.ts` and `toolCategories.unit.test.ts` both run, over the registry that
 * decides what an approval SAYS.
 *
 * A gap here is cheaper than a missing risk class: the card falls back to the humanised tool name
 * and the gate's generic sentence. But it fails silently, because missing copy looks like fine
 * copy unless you know which tool you are looking at. So the registry gets a test that names the
 * gap.
 *
 * The set it is checked against is `TOOL_RISK`'s, not the server's: `toolRisk.unit.test.ts` already
 * boots the real server and pins the two together name-for-name, so a tool that reaches an
 * approval card is a tool with a non-`read` entry there. Booting a second server would only
 * re-prove it.
 */

const gateable = Object.entries(TOOL_RISK)
  .filter(([, risk]) => risk !== 'read')
  .map(([name]) => name);

/** `a a`, `a an` — whole words, so `data and` is not a finding. */
const BARE_DOUBLE_ARTICLE = /\ba an?\b/i;

describe('the tool presenter registry', () => {
  describe('drift against the tools that can raise an approval', () => {
    it('has copy for every gateable tool', () => {
      const missing = gateable.filter((name) => !presentedToolNames().includes(name)).sort();

      expect(missing, `MCP tools with no presenter: ${missing.join(', ')}`).toEqual([]);
    });

    /**
     * The other direction, and it is not pedantry: a `read` is never gated, so copy for one is a
     * paragraph nobody will ever see — and the next person to read it will reasonably assume the
     * tool prompts.
     */
    it('has copy for nothing that is never gated', () => {
      const stale = presentedToolNames()
        .filter(
          (name) => TOOL_RISK_BY_NAME[name] === undefined || TOOL_RISK_BY_NAME[name] === 'read'
        )
        .sort();

      expect(stale, `presenters for tools that never ask: ${stale.join(', ')}`).toEqual([]);
    });
  });

  describe('what every presenter has to produce', () => {
    /**
     * Run over the whole registry with EMPTY arguments, which is the shape a presenter is least
     * likely to have been written for: no collection name, no connection, no target. A title that
     * reads `Pin collection '' on ` is the bug this catches, and it catches it for all fifty-one
     * rather than for the four somebody thought to write a case for.
     */
    const barePresentations = gateable.map((name) => ({
      name,
      presentation: presentTool(name, { args: {} })
    }));

    it('answers all three strings, non-empty, with nothing named', () => {
      for (const { name, presentation } of barePresentations) {
        expect(presentation, name).not.toBeNull();
        expect(presentation?.title.trim(), name).not.toBe('');
        expect(presentation?.consequence.trim(), name).not.toBe('');
        expect(presentation?.verb.trim(), name).not.toBe('');
      }
    });

    it('never leaves an empty quoted name or a dangling target', () => {
      for (const { name, presentation } of barePresentations) {
        expect(presentation?.title, name).not.toContain("''");
        expect(presentation?.title.endsWith(' on'), name).toBe(false);
        expect(presentation?.title.endsWith(' '), name).toBe(false);
      }
    });

    /**
     * `subject(x, 'a theme')` renders `a a theme` when nothing is named. This shape of helper
     * invites the mistake, and it is invisible in review because the fallback is exactly the branch
     * a hand-written case does not exercise.
     */
    it('never doubles an article', () => {
      for (const { name, presentation } of barePresentations) {
        expect(presentation?.title, name).not.toMatch(BARE_DOUBLE_ARTICLE);
        expect(presentation?.consequence, name).not.toMatch(BARE_DOUBLE_ARTICLE);
      }
    });

    /**
     * The title is a row of its own above the sentence, in a 360px corner card. Long enough to
     * name a collection, short enough not to wrap to three lines before it gets there.
     */
    it('keeps the title short and the verb shorter', () => {
      for (const { name, presentation } of barePresentations) {
        expect(presentation?.title.length, `${name} title`).toBeLessThanOrEqual(60);
        expect(presentation?.verb.length, `${name} verb`).toBeLessThanOrEqual(20);
      }
    });

    /**
     * The registry carries COPY, never RISK. `TOOL_RISK` is the single source of truth about danger
     * and the card colours itself from `approval.risk`; a presenter that also announced a class
     * would be a second answer to one question, and the two drift towards the softer one.
     */
    it('never states a risk class in its copy', () => {
      for (const { name, presentation } of barePresentations) {
        const copy = `${presentation?.title} ${presentation?.consequence}`.toLowerCase();
        expect(copy, name).not.toContain('destructive');
        expect(copy, name).not.toContain('read-only');
      }
    });
  });

  describe('naming what the call lands on', () => {
    it('names the collection and the target when the args carry them', () => {
      const presentation = presentTool('mongodb_collection_copy', {
        args: { sourceCollectionName: 'orders', targetCollectionName: 'orders_archive' },
        connectionName: 'Production',
        dbName: 'billing'
      });

      expect(presentation?.title).toBe(
        "Copy collection 'orders' on Production / billing into collection 'orders_archive'"
      );
    });

    it('names the connection a delete would remove', () => {
      const presentation = presentTool('profile_delete', {
        args: {},
        connectionName: 'Production'
      });

      expect(presentation?.title).toBe("Delete saved connection 'Production'");
      expect(presentation?.verb).toBe('Delete connection');
    });

    it('falls back to an article when the name is not there', () => {
      const presentation = presentTool('profile_delete', { args: {} });

      expect(presentation?.title).toBe('Delete a saved connection');
    });

    /**
     * The reason presenters read the REDACTED preview rather than the raw arguments. A title built
     * from `profile_create`'s real args would carry the URI — password and all — onto a card that
     * screenshots well, so `[redacted]` has to read as "nothing to name" and not as a name.
     */
    it('treats a redacted value as absent rather than printing it', () => {
      const presentation = presentTool('profile_create', {
        args: { name: '[redacted]', uri: '[redacted]' }
      });

      expect(presentation?.title).toBe('Save a new connection');
      expect(presentation?.title).not.toContain('redacted');
    });

    it('says nothing about a tool it has no copy for', () => {
      expect(presentTool('some_tool_added_next_week', { args: {} })).toBeNull();
    });
  });
});

/**
 * The seven whose only argument is an opaque id.
 *
 * `presentTool` cannot look a name up: it is pure and synchronous, and naming the thing means a
 * database read. So the gate resolves it first and hands it in as `subject`
 * (`sidecar/mcp/toolInfo/toolSubjects.ts`). Without it the best these could say is the indefinite form over a
 * UUID: *Remove an item from the sidebar*.
 */
describe('a subject the arguments cannot name', () => {
  const ID_ONLY: Array<[tool: string, named: string, unnamed: string]> = [
    ['sidebar_node_remove', "Remove from the sidebar 'Reports'", 'Remove an item from the sidebar'],
    ['tab_close', "Close tab 'Reports'", 'Close a tab'],
    ['tab_clone', "Duplicate tab 'Reports'", 'Duplicate a tab'],
    ['theme_delete', "Delete custom theme 'Reports'", 'Delete a custom theme'],
    ['favorite_remove', "Delete saved query 'Reports'", 'Delete a saved query'],
    ['operation_cancel', "Cancel running task 'Reports'", 'Cancel a running background task']
  ];

  it.each(ID_ONLY)('names the subject of %s when the gate resolved one', (tool, named) => {
    expect(presentTool(tool, { args: {}, subject: 'Reports' })?.title).toBe(named);
  });

  /**
   * The fallback is not decoration. A node deleted between the request and the card, an item node
   * with no name of its own, and a failed read all arrive as `undefined` — and the approval still
   * has to appear, because one that does not is a request the user is never offered.
   */
  it.each(ID_ONLY)('still reads as a sentence for %s with no subject', (tool, _named, unnamed) => {
    expect(presentTool(tool, { args: {} })?.title).toBe(unnamed);
  });

  /** No doubled article: `Delete custom theme 'X'`, never `Delete a custom theme 'X'`. */
  it.each(ID_ONLY)('drops the article once %s has a name', (tool) => {
    const title = presentTool(tool, { args: {}, subject: 'X' })?.title ?? '';
    expect(title).not.toMatch(/\b(a|an) [a-z ]+ '/);
  });
});

/** A SQL review's title names the statement's class and command. */
describe("the title of an assistant's query", () => {
  const where = { args: {}, connectionName: 'Production', dbName: 'billing' };

  it('says only "a query" for MongoDB, which has no statement class', () => {
    expect(presentTool('query_execute', where)?.title).toBe('Run a query on Production / billing');
  });

  it.each([
    ['read', 'SELECT', 'Run a read (SELECT) on Production / billing'],
    ['dml', 'UPDATE', 'Run a write (UPDATE) on Production / billing'],
    ['ddl', 'CREATE TABLE', 'Run a schema change (CREATE TABLE) on Production / billing']
  ] as const)('names a SQL %s statement and its command', (statementClass, command, title) => {
    expect(
      presentTool('query_execute', { ...where, statement: { statementClass, command } })?.title
    ).toBe(title);
  });

  it('leaves out an empty command', () => {
    expect(
      presentTool('query_execute', {
        args: {},
        statement: { statementClass: 'dml', command: ' ' }
      })?.title
    ).toBe('Run a write');
  });
});
