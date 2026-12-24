import { describe, expect, it } from 'bun:test';
import { presentedToolNames } from '@sidecar/mcp/toolInfo/toolPresenters';
import { TOOL_RISK } from '@sidecar/mcp/toolInfo/toolRisk';
import { summarisedReadToolNames, toolSummary } from '@sidecar/mcp/toolInfo/toolSummaries';

/** The map read by a name known only at run time. */
const TOOL_RISK_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_RISK;

/**
 * A line per tool, checked the way the presenter and category registries are.
 *
 * The interesting property is not coverage but that most of the lines are DERIVED from
 * `toolPresenters.ts` rather than written again. A second hand-written description of
 * `profile_delete` would drift from the first. So this file proves two things: that every tool
 * has a line, and that the reads are the only ones written here.
 */

const allTools = Object.keys(TOOL_RISK).sort();
const reads = allTools.filter((tool) => TOOL_RISK_BY_NAME[tool] === 'read');

describe('tool summaries', () => {
  describe('coverage', () => {
    it('has a line for every tool the risk map knows', () => {
      const missing = allTools.filter((tool) => toolSummary(tool) === null);

      expect(missing, `MCP tools with no summary: ${missing.join(', ')}`).toEqual([]);
    });

    it('writes one for every read, since no presenter covers those', () => {
      const missing = reads.filter((tool) => !summarisedReadToolNames().includes(tool)).sort();

      expect(missing, `reads with no summary: ${missing.join(', ')}`).toEqual([]);
    });

    /**
     * The no-duplication rule, as a test. A read summary for a tool that HAS a presenter would be
     * dead — `toolSummary` prefers the presenter — and would sit there looking authoritative.
     */
    it('writes one for nothing a presenter already covers', () => {
      const duplicated = summarisedReadToolNames()
        .filter((tool) => presentedToolNames().includes(tool))
        .sort();

      expect(duplicated, `summaries shadowed by a presenter: ${duplicated.join(', ')}`).toEqual([]);
    });

    it('writes one for nothing that is not a tool', () => {
      const stale = summarisedReadToolNames()
        .filter((tool) => TOOL_RISK_BY_NAME[tool] === undefined)
        .sort();

      expect(stale, `summaries for tools that do not exist: ${stale.join(', ')}`).toEqual([]);
    });
  });

  describe('what a line has to be', () => {
    it('is non-empty and fits one row', () => {
      for (const tool of allTools) {
        const summary = toolSummary(tool) ?? '';
        expect(summary.trim(), tool).not.toBe('');
        // Beside a mono identifier and a risk word in a 3xl modal. Longer wraps to two lines,
        // and thirteen of those in one opened group is the thing this section keeps escaping.
        expect(summary.length, `${tool} summary`).toBeLessThanOrEqual(70);
      }
    });

    /** It is a description, not a sentence in a paragraph — a full stop reads as truncation. */
    it('ends without a full stop', () => {
      for (const tool of allTools) {
        expect((toolSummary(tool) ?? '').endsWith('.'), tool).toBe(false);
      }
    });

    /** The identifier is already in the row, in mono, right next to it. */
    it('does not repeat the tool name at it', () => {
      for (const tool of allTools) {
        expect(toolSummary(tool) ?? '', tool).not.toContain(tool);
      }
    });
  });

  describe('where a line comes from', () => {
    it('takes a gateable tool’s from its presenter, with nothing to interpolate', () => {
      expect(toolSummary('profile_delete')).toBe('Delete a saved connection');
      expect(toolSummary('tab_close')).toBe('Close a tab');
    });

    it('takes a read’s from the map here', () => {
      expect(toolSummary('profile_list')).toBe('List your saved connections');
    });

    /** `null`, not the raw name: a row reading `some_new_tool` beside 75 sentences is a bug. */
    it('answers nothing for a tool nobody has written copy for', () => {
      expect(toolSummary('added_next_week')).toBeNull();
    });
  });
});
