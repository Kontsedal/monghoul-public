import { describe, expect, it } from 'bun:test';
import {
  ARGS_CODE_MAX_BYTES,
  summarizeMCPArgs,
  VERBATIM_ARRAY_MAX,
  VERBATIM_STRING_MAX
} from '@sidecar/mcp/activity/mcpArgsSummary';

/**
 * The tools whose `code` argument is the payload. A saved query's code is its payload, so
 * `favorite_save` is one of them and the trail keeps and caps it as code.
 */
const CODE_TOOL_NAMES = ['query_execute', 'workspace_open', 'workspace_update', 'favorite_save'];

/**
 * The audit trail's privacy boundary. Two failures matter and they pull in opposite directions:
 * recording a credential (the trail outlives the call by a thousand rows) and recording so
 * little that a rejected call cannot be reviewed at all.
 */
describe('summarizeMCPArgs', () => {
  describe('targets', () => {
    it('keeps every target identifier verbatim', () => {
      // The exact argument names `cloneDataTools.ts` declares. A summary that shapes any of
      // them records a destructive clone whose target cannot be identified afterwards.
      const args = {
        sourceConnectionId: 'c1',
        sourceDbName: 'shop',
        sourceCollectionName: 'orders',
        targetConnectionId: 'c2',
        targetDbName: 'shop_copy',
        targetCollectionName: 'orders_v2'
      };

      expect(summarizeMCPArgs('mongodb_collection_copy', args, 'summary').summary).toEqual(args);
    });

    it('keeps the identifier the destructive single-argument tools name their target with', () => {
      // `sidebar_node_remove` / `favorite_remove` take a bare `id`; `theme_delete` takes
      // `themeId`. Shaped, each of their audit rows would say only that something was deleted.
      expect(summarizeMCPArgs('sidebar_node_remove', { id: 'node-1' }, 'summary').summary).toEqual({
        id: 'node-1'
      });
      expect(summarizeMCPArgs('favorite_remove', { id: 'fav-1' }, 'summary').summary).toEqual({
        id: 'fav-1'
      });
      expect(summarizeMCPArgs('theme_delete', { themeId: 'dracula' }, 'summary').summary).toEqual({
        themeId: 'dracula'
      });
    });

    it('keeps the panel, window and tab-list identifiers verbatim', () => {
      expect(
        summarizeMCPArgs('panel_move_tab', { tabId: 't1', targetPanelId: 'p2' }, 'summary').summary
      ).toEqual({ tabId: 't1', targetPanelId: 'p2' });
      expect(
        summarizeMCPArgs('tab_reorder', { panelId: 'p1', tabIds: ['t1', 't2'] }, 'summary').summary
      ).toEqual({ panelId: 'p1', tabIds: ['t1', 't2'] });
      expect(
        summarizeMCPArgs('window_set_bounds', { windowId: 'w1', x: 10 }, 'summary').summary
      ).toEqual({ windowId: 'w1', x: 'number' });
    });

    it('keeps the tab, operation and meta-tool identifiers verbatim', () => {
      expect(summarizeMCPArgs('result_get', { tabId: 't1' }, 'summary').summary).toEqual({
        tabId: 't1'
      });
      expect(
        summarizeMCPArgs('operation_cancel', { operationId: 'op-9' }, 'summary').summary
      ).toEqual({
        operationId: 'op-9'
      });
      expect(
        summarizeMCPArgs('enable_tools', { categories: ['tabs', 'logs'] }, 'summary').summary
      ).toEqual({ categories: ['tabs', 'logs'] });
    });
  });

  describe('the code family', () => {
    it('keeps query code verbatim for the tools whose payload it is', () => {
      const code = 'db.orders.deleteMany({ status: "old" })';

      for (const tool of CODE_TOOL_NAMES) {
        expect(summarizeMCPArgs(tool, { code }, 'summary').summary['code']).toBe(code);
      }
    });

    /** A `code` argument on some other tool is an incidental string, not the payload. */
    it('reduces a code argument on an unrelated tool to a shape', () => {
      expect(summarizeMCPArgs('toast_show', { code: 'db.c.find()' }, 'summary').summary).toEqual({
        code: 'string(11)'
      });
    });

    it('caps code at 10KB and says how much there was', () => {
      const code = 'x'.repeat(ARGS_CODE_MAX_BYTES + 500);

      const stored = summarizeMCPArgs('query_execute', { code }, 'summary').summary[
        'code'
      ] as string;

      expect(stored.startsWith('x'.repeat(100))).toBe(true);
      expect(stored).toContain(`truncated, ${ARGS_CODE_MAX_BYTES + 500} characters total`);
      expect(stored.length).toBeLessThan(code.length);
    });

    it('does not cap code that fits exactly', () => {
      const code = 'y'.repeat(ARGS_CODE_MAX_BYTES);

      expect(summarizeMCPArgs('query_execute', { code }, 'summary').summary['code']).toBe(code);
    });
  });

  describe('the verbatim caps', () => {
    /**
     * `summary` is the default mode, so "kept verbatim" has to have a bound. A name that long is
     * a client behaving oddly; the row should say so without storing all of it.
     */
    it('caps a verbatim string and says how long it was', () => {
      const name = 'n'.repeat(VERBATIM_STRING_MAX + 300);

      const stored = summarizeMCPArgs('sidebar_folder_create', { name }, 'summary').summary[
        'name'
      ] as string;

      expect(stored).toContain(`truncated, ${name.length} chars`);
      expect(stored.length).toBeLessThan(name.length);
    });

    it('does not touch a verbatim string that fits', () => {
      const name = 'n'.repeat(VERBATIM_STRING_MAX);

      expect(summarizeMCPArgs('sidebar_folder_create', { name }, 'summary').summary['name']).toBe(
        name
      );
    });

    it('caps a verbatim array to its first items plus a total', () => {
      const tabIds = Array.from({ length: VERBATIM_ARRAY_MAX + 30 }, (_, i) => `t${i}`);

      expect(summarizeMCPArgs('tab_reorder', { tabIds }, 'summary').summary['tabIds']).toEqual({
        _truncated: true,
        _totalItems: tabIds.length,
        _items: tabIds.slice(0, VERBATIM_ARRAY_MAX)
      });
    });

    it('keeps a verbatim array that fits as a plain array', () => {
      const tools = ['tab_get', 'tab_close'];

      expect(summarizeMCPArgs('enable_tools', { tools }, 'summary').summary['tools']).toEqual(
        tools
      );
    });

    it('caps the strings inside a kept array too', () => {
      const long = 'x'.repeat(VERBATIM_STRING_MAX + 10);

      const stored = summarizeMCPArgs('enable_tools', { tools: [long] }, 'summary').summary[
        'tools'
      ] as string[];

      expect(stored[0]).toContain('truncated');
    });

    /** A target key carrying an object is not a target: no schema declares one. */
    it('shapes an object arriving on a target key', () => {
      expect(summarizeMCPArgs('x', { name: { nested: 1 } }, 'summary').summary).toEqual({
        name: 'object(1 key)'
      });
    });
  });

  describe('credentials', () => {
    it("redacts a ClickHouse statement's credentials in the code, in summary and full mode", () => {
      const code = "SELECT * FROM s3('https://b/x.csv', 'AKIA', 'SECRETKEY', 'CSV')";
      for (const mode of ['summary', 'full'] as const) {
        const result = summarizeMCPArgs(
          'query_execute',
          { connectionId: 'c1', dbName: 'db', code, providerId: 'clickhouse' },
          mode
        );
        expect(JSON.stringify(result)).not.toContain('SECRETKEY');
        expect(result.summary['code']).toBe(
          "SELECT * FROM s3('[redacted]', '[redacted]', '[redacted]', '[redacted]')"
        );
      }
      // A draft names no engine: its credential strings go too, when it reads as SQL.
      expect(
        JSON.stringify(summarizeMCPArgs('workspace_open', { connectionId: 'c1', code }, 'full'))
      ).not.toContain('SECRETKEY');
      // A PostgreSQL statement takes PostgreSQL's rules, and keeps its ordinary strings.
      const pg = "ALTER ROLE r PASSWORD 'PGSECRET2'; SELECT * FROM unnest(ARRAY['a', 'b'])";
      const pgSummary = summarizeMCPArgs(
        'query_execute',
        { code: pg, providerId: 'postgresql' },
        'full'
      );
      expect(JSON.stringify(pgSummary)).not.toContain('PGSECRET2');
      expect(pgSummary.summary['code']).toContain("unnest(ARRAY['a', 'b'])");
      // A comment before the value and a string joined after it hide nothing, in the trail's
      // summary and in its full code.
      for (const hidden of [
        "ALTER ROLE app PASSWORD/**/'PGSECRET3'",
        "ALTER ROLE app PASSWORD -- note\n'PGSECRET3'",
        "ALTER ROLE app PASSWORD 'PG'\n'SECRET3'",
        // Built-up SQL: the value is a later argument or a joined string.
        "SELECT dblink_exec(format('ALTER ROLE %I PASSWORD %L', 'x', 'PGSECRET3'))",
        "SELECT dblink_exec('ALTER ROLE x PASSWORD ' || quote_literal('PGSECRET3'))",
        // PASSWORD at a string's end with no blank.
        "SELECT dblink_exec('ALTER ROLE x PASSWORD' || ' ' || quote_literal('PGSECRET3'))",
        "SELECT dblink_exec(concat('ALTER ROLE x PASSWORD', ' ', quote_literal('PGSECRET3')))"
      ]) {
        const trail = summarizeMCPArgs(
          'query_execute',
          { code: hidden, providerId: 'postgresql' },
          'full'
        );
        expect(JSON.stringify(trail)).not.toContain('SECRET3');
      }
      // A draft of no named engine hides PostgreSQL's password forms too.
      expect(
        JSON.stringify(
          summarizeMCPArgs(
            'workspace_open',
            { code: "SELECT dblink_connect('host=h password=PGSECRET1')" },
            'summary'
          )
        )
      ).not.toContain('PGSECRET1');
      // An unfinished draft keeps no credential written before its open string, in each tool that
      // carries code.
      const unfinished =
        "SELECT * FROM s3('https://bucket/file', 'ACCESSKEY', 'TOPSECRET', 'CSV') WHERE x = '";
      for (const tool of ['workspace_update', 'favorite_save', 'query_execute'] as const) {
        const shown = JSON.stringify(summarizeMCPArgs(tool, { code: unfinished }, 'full'));
        expect(shown).not.toContain('ACCESSKEY');
        expect(shown).not.toContain('TOPSECRET');
      }
      // A MongoDB script keeps its strings: a URL-like call is the case to watch.
      const script = "db.getCollection('orders').find({ status: 'open' })";
      expect(
        summarizeMCPArgs('query_execute', { code: script, providerId: 'mongodb' }, 'summary')
          .summary['code']
      ).toBe(script);
    });

    /**
     * `profile_create` is the whole reason the denylist exists: its URI carries the password
     * inline, and `full` mode is a verbosity setting, not consent to store secrets.
     */
    it('never keeps a connection URI or password, in either mode', () => {
      const args = {
        name: 'Prod',
        uri: 'mongodb://admin:hunter2@db.example.com:27017',
        password: 'hunter2'
      };

      for (const mode of ['summary', 'full'] as const) {
        const result = summarizeMCPArgs('profile_create', args, mode);
        expect(result.summary['uri']).toBe('[redacted]');
        expect(result.summary['password']).toBe('[redacted]');
        expect(JSON.stringify(result)).not.toContain('hunter2');
      }
    });

    it('redacts nested credentials in full mode', () => {
      const args = {
        name: 'Prod',
        authConfig: { username: 'admin', password: 'hunter2' },
        sshConfig: { host: 'bastion', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----' }
      };

      const { full } = summarizeMCPArgs('profile_create', args, 'full');

      expect(full).toEqual({
        name: 'Prod',
        authConfig: { username: 'admin', password: '[redacted]' },
        sshConfig: { host: 'bastion', privateKey: '[redacted]' }
      });
    });

    it('matches the denylist case-insensitively and as a substring', () => {
      const { summary } = summarizeMCPArgs(
        'profile_create',
        { apiKey: 'k', Authorization: 'Bearer x', accessToken: 't', mySecretThing: 's' },
        'summary'
      );

      expect(summary).toEqual({
        apiKey: '[redacted]',
        Authorization: '[redacted]',
        accessToken: '[redacted]',
        mySecretThing: '[redacted]'
      });
    });
  });

  describe('everything else', () => {
    it('reduces non-target arguments to their shape', () => {
      const { summary } = summarizeMCPArgs(
        'activity_list',
        {
          filter: { a: 1, b: 2, c: 3 },
          note: 'a'.repeat(142),
          limit: 50,
          verbose: true,
          ids: [1, 2, 3],
          missing: null
        },
        'summary'
      );

      expect(summary).toEqual({
        filter: 'object(3 keys)',
        note: 'string(142)',
        limit: 'number',
        verbose: 'boolean',
        ids: 'array(3)',
        missing: 'null'
      });
    });

    it('says "key" rather than "keys" for a single-member object', () => {
      expect(summarizeMCPArgs('x', { filter: { a: 1 } }, 'summary').summary).toEqual({
        filter: 'object(1 key)'
      });
    });

    it('drops undefined values rather than shaping them', () => {
      expect(summarizeMCPArgs('x', { a: undefined, b: 1 }, 'summary').summary).toEqual({
        b: 'number'
      });
    });
  });

  describe('metadata mode', () => {
    it('shapes query code instead of keeping it, and keeps the targets', () => {
      const args = {
        connectionId: 'c1',
        dbName: 'shop',
        code: 'db.users.find({ token: "hunter2" })'
      };

      // The point of the mode: which connection and database were touched survives, the text a
      // user typed does not. The denylist cannot help here: the secret is in the payload, not on a
      // key called `token`.
      expect(summarizeMCPArgs('query_execute', args, 'metadata').summary).toEqual({
        connectionId: 'c1',
        dbName: 'shop',
        code: `string(${args.code.length})`
      });
    });

    it('shapes code for every tool whose payload it is', () => {
      for (const tool of CODE_TOOL_NAMES) {
        expect(summarizeMCPArgs(tool, { code: 'abc' }, 'metadata').summary).toEqual({
          code: 'string(3)'
        });
      }
    });

    it('still redacts credentials rather than shaping them', () => {
      // A shape (`string(41)`) would leak a URI's length; the denylist has to win over the mode.
      expect(
        summarizeMCPArgs('profile_create', { uri: 'mongodb://u:p@host', name: 'Prod' }, 'metadata')
          .summary
      ).toEqual({ uri: '[redacted]', name: 'Prod' });
    });

    it('carries no full copy', () => {
      expect(summarizeMCPArgs('query_execute', { code: 'x' }, 'metadata').full).toBeUndefined();
    });
  });

  describe('modes', () => {
    it('returns no full copy under summary mode', () => {
      expect(summarizeMCPArgs('tab_get', { tabId: 't1' }, 'summary').full).toBeUndefined();
    });

    it('returns a deep copy under full mode, not the caller`s object', () => {
      const args = { filter: { status: 'new' } };

      const { full } = summarizeMCPArgs('activity_list', args, 'full');

      expect(full).toEqual({ filter: { status: 'new' } });
      expect(full?.['filter']).not.toBe(args.filter);
    });

    it('answers an empty summary for arguments that are not an object', () => {
      expect(summarizeMCPArgs('x', undefined, 'full')).toEqual({ summary: {} });
      expect(summarizeMCPArgs('x', 'nope', 'full')).toEqual({ summary: {} });
      expect(summarizeMCPArgs('x', [1, 2], 'full')).toEqual({ summary: {} });
    });
  });
});

describe('query parameters in the trail', () => {
  it('full mode keeps the names and blanks each value; summary mode keeps the shape', () => {
    const args = {
      operationId: 'G.1',
      connectionId: 'pg-1',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: 'SELECT $1',
        parameters: [{ name: '1', typeOid: null, text: 's3cret' }]
      }
    };
    const { summary, full } = summarizeMCPArgs('query_execute', args, 'full');
    expect(JSON.stringify(full)).not.toContain('s3cret');
    expect((full as { request: { parameters: unknown[] } }).request.parameters).toEqual([
      { name: '1', typeOid: null, text: '[redacted]' }
    ]);
    expect(JSON.stringify(summary)).not.toContain('s3cret');
    // The input is not changed.
    expect(args.request.parameters[0]?.text).toBe('s3cret');
  });
});

describe("a command engine's code in the trail", () => {
  it("keeps Redis's redacted text: SQL rules would keep AUTH and its password", () => {
    for (const mode of ['summary', 'full'] as const) {
      const result = summarizeMCPArgs(
        'query_execute',
        { connectionId: 'c1', code: 'AUTH admin hunter2', providerId: 'redis' },
        mode
      );
      expect(JSON.stringify(result)).not.toContain('hunter2');
      expect(result.summary['code']).toBe('AUTH <hidden> <hidden>');
    }
  });

  it('keeps the engine verbatim, so the card can tell a Redis hint from a name in the code', () => {
    const { summary } = summarizeMCPArgs(
      'query_execute',
      { connectionId: 'c1', code: 'DEL a b', providerId: 'redis' },
      'summary'
    );
    expect(summary['providerId']).toBe('redis');
  });

  it("keeps a write's keys and shows its values as sizes, a block's too", () => {
    const codeOf = (code: string) =>
      summarizeMCPArgs('query_execute', { connectionId: 'c1', code, providerId: 'redis' }, 'full');
    const set = codeOf('SET k PLANTED');
    expect(set.summary['code']).toBe('SET k <7 bytes>');
    expect(JSON.stringify(set)).not.toContain('PLANTED');
    const spaced = codeOf('SET "user 1" PLANTED');
    expect(spaced.summary['code']).toBe('SET "user 1" <7 bytes>');
    const block = codeOf('MULTI\nSET a PLANTED\nHSET h f PLANTED\nEXEC');
    expect(JSON.stringify(block)).not.toContain('PLANTED');
    // A field is a value too: only the key shows.
    expect(block.summary['code']).toBe('MULTI\nSET a <7 bytes>\nHSET h <1 byte> <7 bytes>\nEXEC');
  });
});

describe("a request's text in the trail's full mode", () => {
  it("redacts query_execute's request text with the request's engine, and keeps the input", () => {
    const cases = [
      { providerId: 'redis', text: 'AUTH admin hunter2' },
      { providerId: 'postgresql', text: "ALTER USER bob PASSWORD 'hunter2'" },
      { providerId: 'clickhouse', text: "SELECT * FROM mysql('h', 'db', 't', 'u', 'hunter2')" }
    ];
    for (const request of cases) {
      const args = { connectionId: 'c1', request: { ...request, database: '0' } };
      const { full } = summarizeMCPArgs('query_execute', args, 'full');
      expect({ request, full: JSON.stringify(full) }).not.toEqual(
        expect.objectContaining({ full: expect.stringContaining('hunter2') })
      );
      expect(args.request.text).toBe(request.text);
    }
  });
});
