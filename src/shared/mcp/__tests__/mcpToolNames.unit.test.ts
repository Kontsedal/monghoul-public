import { describe, expect, it } from 'bun:test';
import {
  MCP_MIGRATION_GUIDE_URL,
  normalizeToolSwitches,
  retiredToolGuidance,
  v1SourcesOf,
  v2ToolsOf
} from '@shared/mcp/mcpToolNames';

/**
 * The live reader of the saved switches. The stage rewrites the stored lists once; this reads a v1
 * name that still reaches them (an older window's save, a row the stage could not parse) as its v2
 * tools, switched off and marked, so a rename never switches a tool on.
 */
describe('normalizeToolSwitches', () => {
  it('reads a stray v1 name as its v2 tools, blocked and marked', () => {
    expect(normalizeToolSwitches(['get_tab_result'], [])).toEqual({
      blockedTools: ['operation_get', 'result_get'],
      toolsToReview: ['operation_get', 'result_get']
    });
  });

  it('leaves a v2 name blocked and unmarked, and a meta tool that kept its name too', () => {
    expect(normalizeToolSwitches(['profile_delete', 'discover_tools'], [])).toEqual({
      blockedTools: ['profile_delete', 'discover_tools'],
      toolsToReview: []
    });
  });

  it('keeps a mark only on a tool that is switched off', () => {
    expect(normalizeToolSwitches(['pin_set'], ['pin_set', 'tab_close'])).toEqual({
      blockedTools: ['pin_set'],
      toolsToReview: ['pin_set']
    });
  });

  it('reads a mark list it cannot parse as none', () => {
    expect(normalizeToolSwitches(['pin_set'], 'junk').toolsToReview).toEqual([]);
  });
});

describe('the name map', () => {
  it('maps a merged v1 tool both ways', () => {
    expect(v2ToolsOf('unpin_collection')).toEqual(['pin_set']);
    expect(v1SourcesOf('pin_set').sort()).toEqual(['pin_collection', 'unpin_collection']);
    expect(v2ToolsOf('query_execute')).toBeUndefined();
  });
});

describe('retiredToolGuidance', () => {
  it('names the 2.0 tools that carry a removed 1.x name, and the guide', () => {
    const text = retiredToolGuidance('get_tab_result');
    expect(text).toContain('"get_tab_result" is a Monghoul 1.x tool name');
    expect(text).toContain('"operation_get" or "result_get"');
    expect(text).toContain(MCP_MIGRATION_GUIDE_URL);
  });

  it('answers nothing for a 2.0 name, a name both versions share, and an unknown name', () => {
    expect(retiredToolGuidance('query_execute')).toBeUndefined();
    expect(retiredToolGuidance('enable_tools')).toBeUndefined();
    expect(retiredToolGuidance('no_such_tool')).toBeUndefined();
  });
});
