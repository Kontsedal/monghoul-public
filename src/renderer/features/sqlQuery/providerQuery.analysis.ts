/**
 * The engine's analysis of a SQL draft's text: after a pause in typing it asks
 * `providerTabs.analyzeSql` for the markers and the statements, and gives them to the editor. A
 * text over the source limit, or no tab read yet, has none; an analysis of an older text is
 * dropped. A Run still parses on the server, which is the authority.
 */
import { type Ctx, computed, type ReadSignal } from '@kontsedal/olas-core';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { statementsOf } from './providerQuery.runTarget';
import { analysisMarkers } from './resultArea/providerQuery.result';

/** How long the analysis waits after the last change. */
export const ANALYSIS_DEBOUNCE_MS = 300;

export interface AnalysisInputs {
  tabId: string;
  /** The request the user edits. */
  local: ReadSignal<SqlRequest | null>;
  record: ReadSignal<ProviderQueryTab | undefined>;
  /** The request revision a save on the wire is based on, if any. */
  requestBase(): number | undefined;
}

export function createProviderAnalysis(ctx: Ctx, inputs: AnalysisInputs): void {
  const { tabId, local, record } = inputs;
  let analysisTimer: ReturnType<typeof setTimeout> | undefined;
  let analysisSeq = 0;
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
    if (analysisTimer !== undefined) clearTimeout(analysisTimer);
  });
  async function analyze(text: string): Promise<void> {
    const seq = ++analysisSeq;
    const stale = () => disposed || seq !== analysisSeq || local.peek()?.text !== text;
    // The route refuses a source over the limit; the run refuses it too, with the reason.
    if (new TextEncoder().encode(text).length > SQL_SOURCE_BYTES) {
      ctx.deps.editorBuffer.setSqlMarkers(tabId, []);
      ctx.deps.editorBuffer.setSqlStatements(tabId, null);
      return;
    }
    const tab = record.peek();
    // The engine's own analysis: no tab read yet, no markers.
    if (!tab) {
      ctx.deps.editorBuffer.setSqlMarkers(tabId, []);
      ctx.deps.editorBuffer.setSqlStatements(tabId, null);
      return;
    }
    const requestRevision = inputs.requestBase() ?? tab.requestRevision;
    try {
      const analysis = await ctx.deps.trpc.providerTabs.analyzeSql.mutate({
        providerId: tab.providerId,
        text,
        requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0
      });
      if (stale()) return;
      ctx.deps.editorBuffer.setSqlMarkers(tabId, analysisMarkers(analysis));
      // The statements the band and the button's words read.
      ctx.deps.editorBuffer.setSqlStatements(tabId, statementsOf(analysis, text));
    } catch {
      // No analysis (no parser in this build, the sidecar away): no markers. A Run still
      // parses on the server, which is the authority.
      if (!stale()) {
        ctx.deps.editorBuffer.setSqlMarkers(tabId, []);
        ctx.deps.editorBuffer.setSqlStatements(tabId, null);
      }
    }
  }
  // The text alone: a target change does not analyze again.
  const sourceText = computed(() => local.value?.text);
  ctx.effect(() => {
    const text = sourceText.value;
    if (text === undefined) return;
    if (analysisTimer !== undefined) clearTimeout(analysisTimer);
    analysisTimer = setTimeout(() => {
      analysisTimer = undefined;
      void analyze(text);
    }, ANALYSIS_DEBOUNCE_MS);
  });
}
