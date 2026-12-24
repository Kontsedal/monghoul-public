import { describe, expect, it } from 'bun:test';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { createScopeGuard } from '@sidecar/mcp/access/mcpScopeGuard';
import {
  MCP_INSTRUCTIONS,
  MCP_INSTRUCTIONS_EAGER,
  MCP_SCOPE_INSTRUCTIONS
} from '@sidecar/mcp/instructions';
import { buildQuerySandbox } from '@sidecar/providers/mongodb/script/sandboxGlobals';

/**
 * The strings an ASSISTANT reads, checked for names the product no longer has.
 *
 * Each of these is written to be relayed to a user ("ask them to change X") and is invisible to
 * the rest of the suite, because the only reader is a model. A string that names a renamed or
 * removed control sends the user to something that is not on screen.
 *
 * So this file checks the one property that survives a rename: **no assistant-facing string may
 * name a control by a name the product has retired.** It cannot check that a name is CURRENT,
 * but it can hold the list of retired ones.
 *
 * Adding a rename here is the last step of doing one.
 */

/** Names the product has used and dropped. Add to this when a surface is renamed. */
const RETIRED_NAMES = [
  // The single switch 1.10.0 replaced with per-kind permissions. The COLUMN survives
  // (`review_mode_enabled`, kept in lockstep for pre-1.9.2 installs): the user-facing name does
  // not, and a comment about the column is not a string an assistant reads.
  /review mode/i,
  // The settings modal, now called AI Access.
  /MCP Server settings/i,
  // The risk labels, now Reversible / Permanent. An assistant telling a user to "set
  // Destructive to Ask" is naming a row that is not on screen.
  /set (?:writes|destructive) to/i
] as const;

/**
 * The withdrawn-`fetch` message, which is only reachable by triggering it. Its own behaviour is
 * covered in `buildQuerySandbox.unit.test.ts`; it is here because the graveyard belongs in ONE place.
 */
function networkDenial(): string {
  const sandbox = buildQuerySandbox({
    db: {},
    timerGlobals: {},
    abortSignal: new AbortController().signal,
    logCapture: {},
    origin: 'mcp'
  });
  try {
    (sandbox['fetch'] as () => void)();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('fetch did not throw for an MCP-originated sandbox');
}

const STUB_DEPS = {
  mcpSettings: {
    get: () => ({ scope: { mode: 'all', connections: [] }, toolPolicy: defaultMCPToolPolicy() })
  },
  workspaceModel: {},
  operationsModel: {}
} as unknown as Parameters<typeof createScopeGuard>[0];

/**
 * Every assistant-facing string this module can reach without booting a server. The scope guard's
 * denials are produced rather than read off a constant, so they are collected by denying.
 */
async function assistantFacingCopy(): Promise<Array<{ where: string; text: string }>> {
  const restricted = {
    mcpSettings: {
      get: () => ({
        scope: { mode: 'selected', connections: [] },
        toolPolicy: defaultMCPToolPolicy()
      })
    },
    workspaceModel: {},
    operationsModel: {}
  } as unknown as Parameters<typeof createScopeGuard>[0];

  const guard = createScopeGuard(restricted);
  const denial = await guard.rejectOutOfScope({ connectionId: 'nope' });

  /*
   * `mcpWriteProtectionGuard` contributes no denial here: it answers a question the CARD
   * renders. Its words are user-facing rather than assistant-facing, so they belong to the
   * card's test, not this sweep.
   */
  return [
    { where: 'sandbox fetch denial', text: networkDenial() },
    { where: 'MCP_INSTRUCTIONS', text: MCP_INSTRUCTIONS },
    { where: 'MCP_INSTRUCTIONS_EAGER', text: MCP_INSTRUCTIONS_EAGER },
    { where: 'MCP_SCOPE_INSTRUCTIONS', text: MCP_SCOPE_INSTRUCTIONS },
    {
      where: 'mcpScopeGuard denial',
      text: denial?.content.map((part) => ('text' in part ? part.text : '')).join(' ') ?? ''
    }
  ];
}

describe('assistant-facing copy', () => {
  it('names no control the product has retired', async () => {
    const findings: string[] = [];

    for (const { where, text } of await assistantFacingCopy()) {
      for (const retired of RETIRED_NAMES) {
        if (retired.test(text)) findings.push(`${where} still says ${retired}`);
      }
    }

    expect(findings, findings.join('; ')).toEqual([]);
  });

  /** The guard is only worth having if it is actually reading something. */
  it('is looking at copy that exists', async () => {
    const copy = await assistantFacingCopy();

    expect(copy).not.toHaveLength(0);
    for (const { where, text } of copy) {
      expect(text.trim(), where).not.toBe('');
    }
  });

  /**
   * The scope denial's whole job: an assistant that cannot reach something has to be able to tell
   * the user where to change it, by a name they will find on screen.
   */
  it('points a scope denial at a setting a user can find', async () => {
    const guard = createScopeGuard(STUB_DEPS);
    expect(await guard.rejectOutOfScope({ connectionId: 'anything' })).toBeNull();

    const denial = (await assistantFacingCopy()).find((entry) =>
      entry.where.includes('ScopeGuard')
    );
    expect(denial).toBeDefined();
    expect(denial?.text ?? '').toContain('AI Access');
    expect(denial?.text ?? '').toContain('Limit Access');
  });

  /**
   * A query that runs with no review has the network globals withdrawn (`sandboxGlobals.ts`); a
   * query the user approves runs in the user's sandbox and has them (`providerApprovals.ts`).
   * The prompt must not list `fetch` as a plain global, and must not say a query has no network
   * access at all, which an approved review disproves. The withdrawal is defence in depth, never
   * a boundary, so the line names the rule only.
   */
  it('says which queries have fetch, and nothing more', () => {
    const expected =
      '- **Web APIs**: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, ' +
      '`crypto`, `Blob`, `AbortController`, `AbortSignal`. `fetch` is withdrawn from a query that ' +
      'runs with no review, and throws there; a query the user approves in a tab, or runs ' +
      'themselves, has it.';
    for (const prompt of [MCP_INSTRUCTIONS, MCP_INSTRUCTIONS_EAGER]) {
      const webApis = prompt.split(/\r?\n/).find((line) => line.includes('**Web APIs**'));
      expect(webApis).toBe(expected);
      expect(prompt).not.toContain('pass to `fetch`');
    }
  });
});
