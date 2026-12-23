/**
 * The switch between the code editor and the aggregation builder. A switch to code flushes the
 * builder's last edit and formats the code before the editor shows.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { AggregationBuilderApi } from './aggregationBuilder/aggregationBuilder.controller';

/** How many times a switch to code formats, when builder edits keep moving the code under it. */
const FORMAT_ATTEMPTS = 3;

interface ModeSwitchInputs {
  tabId: string;
  /** The stored code, for a tab whose buffer is still empty. */
  code: ReadSignal<string>;
  editorMode: ReadSignal<'code' | 'builder'>;
  /** `null` while the code editor shows. */
  aggregationBuilder: ReadSignal<AggregationBuilderApi | null>;
  onCodeChange: (code: string) => void;
  onEditorModeChange: (mode: 'code' | 'builder') => void;
}

export function createModeSwitch(ctx: Ctx, inputs: ModeSwitchInputs) {
  const { tabId, code, editorMode, aggregationBuilder, onCodeChange, onEditorModeChange } = inputs;

  /** The mode the toolbar asked for last, so a format still running can tell it was overtaken. */
  let requestedMode: 'code' | 'builder' | null = null;

  /** The builder's last edit, written to the buffer, and the buffer as it then is. */
  function flushedCode(): string {
    aggregationBuilder.peek()?.flush();
    return ctx.deps.editorBuffer.getCode(tabId) || code.peek();
  }

  /**
   * Builder to code without loss: flush the builder's pending edit, format, then flip the mode. A
   * newer edit re-formats; after `FORMAT_ATTEMPTS` the newest code stays unformatted.
   */
  async function switchToCode(): Promise<void> {
    for (let attempt = 0; attempt < FORMAT_ATTEMPTS; attempt++) {
      const raw = flushedCode();
      let formatted: string;
      try {
        formatted = await ctx.deps.formatter.format(raw);
      } catch {
        break; // formatting failed — keep the code as-is
      }
      // Switched back to the builder while the formatter ran: that request is the one that
      // stands, and the builder's code with it.
      if (requestedMode !== 'code') return;
      if (flushedCode() !== raw) continue;
      if (formatted !== raw) onCodeChange(formatted);
      break;
    }
    if (requestedMode !== 'code') return;
    onEditorModeChange('code');
  }

  /** The toolbar's switch, or the seed's emit. */
  function requestMode(mode: 'code' | 'builder'): void {
    requestedMode = mode;
    // The restored mode sets `editorMode` before it emits, so it never comes this way.
    if (mode === 'code' && editorMode.peek() === 'builder') {
      void switchToCode();
      return;
    }
    onEditorModeChange(mode);
  }

  return { flushedCode, requestMode };
}
