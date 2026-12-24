/**
 * The error contract every MCP tool owes its caller, swept over the whole registry rather than
 * asserted tool by tool.
 *
 * An MCP client is a language model. It cannot read a stack trace, and a tool that THROWS gives it
 * a JSON-RPC protocol error rather than a sentence it can act on — so the rule the tools are
 * written to is "answer, with `isError: true`, never throw". That rule is invisible in any one
 * tool's source: it lives in the `try`/`catch` each one repeats, and the way it breaks is that
 * somebody adds tool number 60 without one.
 *
 * So the sweep is driven off `listTools()`, not off a hand-kept list. A tool added tomorrow is in
 * this test tomorrow, which is the only version of this assertion worth having — the failure mode
 * being guarded against is precisely the tool nobody remembered to add.
 *
 * The probe is an unknown connection id, because it is the one failure every connection-taking
 * tool can be driven into without a server, a fixture or a mock: the lookup misses, and whatever
 * the tool does next is its error path. Arguments other than `connectionId` are synthesised from
 * the tool's own JSON schema, so a tool with new required fields needs no change here.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { placeholderFor } from '@tests/helpers/app/mcpV2';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

const UNKNOWN = 'no-such-connection-id';

interface ToolSchema {
  properties?: Record<string, { type?: string; enum?: unknown[]; pattern?: string }>;
  required?: string[];
}

/**
 * Empty, and kept as the place an exemption has to be argued for rather than added quietly.
 *
 * A fire-and-forget UI nudge has no lookup to miss, but a model reading "Navigated to collection"
 * concludes the connection is real and keeps building on it, so the sidebar tools check the
 * connection too (`sidebarTools.ts`). The next exemption has to justify itself against
 * `KNOWN_UNVALIDATED` below.
 */
const UI_EVENT_ONLY = new Set<string>();

/**
 * Empty, and kept as the place a future exemption has to be argued for rather than added quietly.
 *
 * A tool that skips the lookup hands the model a raw `FOREIGN KEY constraint failed`, or claims a
 * change it did not make, or builds a tab against a connection that does not exist.
 */
const KNOWN_UNVALIDATED = new Set<string>();

describe('MCP tools — the error contract', () => {
  let app: TestApp;
  let mcp: Client;
  let tools: Array<{ name: string; inputSchema: unknown }>;

  beforeAll(async () => {
    app = await createTestApp('mcp-error-contract');
    // Gating OFF for the whole sweep. This file probes ERROR paths, and the shipped default
    // (`destructive: 'ask'`) would park every destructive tool in the hold window waiting for a
    // human who is not there — the file would take minutes and then fail by timeout, saying
    // nothing about the contract it exists to check. Stated here rather than in the harness for
    // the same reason `dataTools.integration.test.ts` states it: a harness that quietly differs from the
    // product default hides the change instead of recording it.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    tools = (await mcp.listTools()).tools as typeof tools;
  });

  afterAll(async () => {
    await app?.cleanup();
  });

  /** A required argument filled from its declared type — a placeholder, never a real target. */
  function synthesise(schema: ToolSchema): Record<string, unknown> {
    const args: Record<string, unknown> = {};
    for (const key of schema.required ?? []) {
      if (key === 'connectionId') {
        args[key] = UNKNOWN;
        continue;
      }
      // `query_execute`'s native request: an object whose fields the schema checks, so `{}` would
      // fail validation before the tool runs, which tests the protocol and not the tool.
      if (key === 'request') {
        args[key] = {
          version: 1,
          providerId: 'mongodb',
          kind: 'javascript',
          database: 'placeholder',
          text: '1'
        };
        continue;
      }
      // An enum takes one of its own values: a placeholder fails validation before the tool runs,
      // which tests the protocol and not the tool (`mongodb_map_set_verdict`'s `action`).
      const allowed = schema.properties?.[key]?.enum;
      if (allowed && allowed.length > 0) {
        args[key] = allowed[0];
        continue;
      }
      switch (schema.properties?.[key]?.type) {
        case 'number':
        case 'integer':
          args[key] = 1;
          break;
        case 'boolean':
          args[key] = false;
          break;
        case 'array':
          args[key] = [];
          break;
        case 'object':
          args[key] = {};
          break;
        default:
          args[key] = placeholderFor(schema.properties?.[key]?.pattern, 'placeholder');
      }
    }
    return args;
  }

  function connectionTools() {
    return tools.filter((t) =>
      ((t.inputSchema as ToolSchema).required ?? []).includes('connectionId')
    );
  }

  /**
   * The registry is discovered, so a filter that silently matched nothing would make every
   * assertion below vacuous — a green sweep over zero tools. This is the guard against that.
   */
  it('finds a substantial set of connection-taking tools to sweep', () => {
    expect(tools.length).toBeGreaterThan(40);
    expect(connectionTools().length).toBeGreaterThan(10);
  });

  /**
   * The contract itself. `callTool` REJECTS when the tool throws, and resolves with
   * `isError: true` when the tool reports a failure — so this distinguishes the two outcomes that
   * look identical from inside the tool and completely different to the model calling it.
   */
  it('answers rather than throwing when the connection does not exist', async () => {
    const threw: string[] = [];

    for (const tool of connectionTools()) {
      const args = synthesise(tool.inputSchema as ToolSchema);
      try {
        await mcp.callTool({ name: tool.name, arguments: args });
      } catch (error) {
        threw.push(`${tool.name}: ${(error as Error).message}`);
      }
    }

    expect(threw).toEqual([]);
  });

  it('a connection of an unregistered provider is never opened as MongoDB, by any tool', async () => {
    // A row a later version wrote: every tool answers an error, and the
    // row keeps its bytes.
    const now = Date.now();
    app.sqlite
      .query(
        "INSERT INTO connections (id, provider_id, config_revision, name, uri, created_at, updated_at) VALUES ('kv-unregistered', 'test-kv', 2, 'Cache', 'kv://cache:6379', ?, ?)"
      )
      .run(now, now);
    const row = () =>
      app.sqlite.query("SELECT * FROM connections WHERE id = 'kv-unregistered'").get();
    const before = row();
    const threw: string[] = [];
    const notError: string[] = [];
    /** Every tool's answer, as `tool: text`. */
    const texts: string[] = [];

    for (const tool of connectionTools()) {
      const args = {
        ...synthesise(tool.inputSchema as ToolSchema),
        connectionId: 'kv-unregistered'
      };
      try {
        const result = (await mcp.callTool({ name: tool.name, arguments: args })) as {
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        if (result.isError !== true) notError.push(tool.name);
        texts.push(`${tool.name}: ${result.content?.[0]?.text ?? ''}`);
      } catch (error) {
        threw.push(`${tool.name}: ${(error as Error).message}`);
      }
    }

    expect(threw).toEqual([]);
    expect(notError).toEqual([]);
    expect(texts.filter((text) => !text.includes('PROVIDER_UNAVAILABLE'))).toEqual([]);
    expect(row()).toEqual(before);
    app.sqlite.query("DELETE FROM connections WHERE id = 'kv-unregistered'").run();
  });

  /**
   * …and the answer says it failed. A tool that reports success for a connection that is not there
   * is worse than one that throws: the model believes the work happened and carries on, and the
   * user finds out later. The two exemption sets above are the whole allowance, and both are
   * named — a new tool answering OK here fails until somebody decides which it is.
   */
  it('reports a failure rather than a false success', async () => {
    const falseSuccess: string[] = [];

    for (const tool of connectionTools()) {
      if (UI_EVENT_ONLY.has(tool.name) || KNOWN_UNVALIDATED.has(tool.name)) continue;
      const result = (await mcp.callTool({
        name: tool.name,
        arguments: synthesise(tool.inputSchema as ToolSchema)
      })) as { content?: Array<{ text?: string }>; isError?: boolean };

      if (result.isError !== true) {
        falseSuccess.push(`${tool.name}: ${result.content?.[0]?.text ?? '(no text)'}`);
      }
    }

    expect(falseSuccess).toEqual([]);
  });

  /**
   * The message has to be usable by a model with no other context, which means it names the thing
   * that was wrong. Asserted on every swept tool rather than on a sample, because a tool that
   * answers `isError` with an empty string satisfies the case above and helps nobody.
   */
  it('explains the failure in text the caller can act on', async () => {
    const unhelpful: string[] = [];

    for (const tool of connectionTools()) {
      if (UI_EVENT_ONLY.has(tool.name) || KNOWN_UNVALIDATED.has(tool.name)) continue;
      const result = (await mcp.callTool({
        name: tool.name,
        arguments: synthesise(tool.inputSchema as ToolSchema)
      })) as { content?: Array<{ text?: string }> };

      const text = result.content?.[0]?.text ?? '';
      if (!/connection/i.test(text)) unhelpful.push(`${tool.name}: ${text}`);
    }

    expect(unhelpful).toEqual([]);
  });

  /**
   * …and the audit trail says it failed too. This is the false-green regression test at sweep
   * scale: the old access log read the HTTP status, an MCP tool reports failure as 200 with
   * `isError: true`, so every one of these calls was recorded green. Driven off the same
   * discovered registry, so a tool added tomorrow is checked tomorrow.
   */
  it('records every failure it reports, with an outcome that is not success', async () => {
    await app.mcpModels.mcpActivityModel.clear();
    const failed: string[] = [];

    for (const tool of connectionTools()) {
      if (UI_EVENT_ONLY.has(tool.name) || KNOWN_UNVALIDATED.has(tool.name)) continue;
      const result = (await mcp.callTool({
        name: tool.name,
        arguments: synthesise(tool.inputSchema as ToolSchema)
      })) as { isError?: boolean };
      if (result.isError === true) failed.push(tool.name);
    }

    expect(failed.length).toBeGreaterThan(10);
    const rows = await app.mcpModels.mcpActivityModel.list({ limit: 1000 });
    const green = failed.filter((name) => {
      const row = rows.find((entry) => entry.toolName === name);
      return !row || row.outcome === 'success';
    });

    expect(green, `failures recorded as success: ${green.join(', ')}`).toEqual([]);
  });

  /**
   * The exemption lists are themselves checked, so they cannot rot into a permanent excuse for a
   * tool that has since been fixed. A name here that no longer needs exempting fails this case and
   * is deleted — which is how the list stays honest rather than growing.
   */
  it('keeps no stale exemptions', async () => {
    const stale: string[] = [];

    for (const name of [...UI_EVENT_ONLY, ...KNOWN_UNVALIDATED]) {
      const tool = tools.find((t) => t.name === name);
      // A tool that was renamed or removed is stale in a different way, and equally worth failing.
      if (!tool) {
        stale.push(`${name}: no such tool`);
        continue;
      }
      const result = (await mcp.callTool({
        name,
        arguments: synthesise(tool.inputSchema as ToolSchema)
      })) as { isError?: boolean };
      if (result.isError === true) stale.push(`${name}: now reports an error, drop the exemption`);
    }

    expect(stale).toEqual([]);
  });
});
