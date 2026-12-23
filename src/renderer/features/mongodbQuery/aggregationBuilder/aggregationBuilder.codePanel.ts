/** The code panel of the builder: open or closed, its width, the formatted copy and Copy. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, debounced, signal } from '@kontsedal/olas-core';

/** The code panel formats after typing stops, so a half-typed body does not flash in and out. */
const CODE_PANEL_FORMAT_DEBOUNCE_MS = 300;
/** The code panel width in percent, a preference shared by every builder. */
const CODE_PANEL_SIZE_KEY = 'monghoul-agg-code-panel-size';
const CODE_PANEL_SIZE = { initial: 30, min: 18, max: 60 };

/** A saved width, or the initial one for a value that is missing or out of bounds. */
function readCodePanelSize(raw: string | null): number {
  const size = Number(raw);
  return raw !== null && size >= CODE_PANEL_SIZE.min && size <= CODE_PANEL_SIZE.max
    ? size
    : CODE_PANEL_SIZE.initial;
}

export function createCodePanel(ctx: Ctx, generatedCode: ReadSignal<string>) {
  const showCodePanel = signal(false);
  const codePanelSize = signal(readCodePanelSize(ctx.deps.kv.get(CODE_PANEL_SIZE_KEY)));
  /** A drag of the panel's edge. The layout reports it once the drag ends. */
  function onCodePanelResize(size: number): void {
    const next =
      Math.round(Math.min(CODE_PANEL_SIZE.max, Math.max(CODE_PANEL_SIZE.min, size)) * 10) / 10;
    if (next === codePanelSize.peek()) return;
    codePanelSize.set(next);
    ctx.deps.kv.set(CODE_PANEL_SIZE_KEY, String(next));
  }

  /** The last formatted copy of the generated code (display only), and the code it came from. */
  const formattedCode = signal<{ from: string; code: string } | null>(null);
  const debouncedCode = debounced(generatedCode, CODE_PANEL_FORMAT_DEBOUNCE_MS);
  /** A body the formatter cannot read, such as a half-typed one, stays as it was typed. */
  function formatForPanel(raw: string): Promise<string> {
    return Promise.resolve()
      .then(() => ctx.deps.formatter.format(raw))
      .catch(() => raw);
  }
  ctx.effect(() => {
    // Nothing formats while the panel is closed, and a copy made before it closed is dropped.
    if (!showCodePanel.value) {
      formattedCode.set(null);
      return;
    }
    // The debounce says when. The code is read now, so a panel opened inside the debounce
    // does not show the code from before the last edit.
    void debouncedCode.value;
    const from = generatedCode.peek();
    if (formattedCode.peek()?.from === from) return;
    let current = true;
    void formatForPanel(from).then((code) => {
      if (current) formattedCode.set({ from, code });
    });
    // A newer code, a closed panel or a disposed builder makes this answer one nobody shows.
    return () => {
      current = false;
    };
  });
  /** What the panel shows. Until the first formatted copy lands, the code as generated. */
  const codePanelCode = computed(() => formattedCode.value?.code ?? generatedCode.value);

  const onCopyCode = async (): Promise<void> => {
    const raw = generatedCode.peek();
    const shown = formattedCode.peek();
    // What the panel shows, while that is the pipeline as it is now. The formatter runs here
    // only for an edit newer than the panel.
    const text = shown?.from === raw ? shown.code : await formatForPanel(raw);
    try {
      await ctx.deps.clipboard.writeText(text);
      ctx.deps.toast.success('Code copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  };

  return {
    showCodePanel,
    onCodePanelToggle: () => showCodePanel.update((v) => !v),
    codePanelSize,
    onCodePanelResize,
    codePanelCode,
    onCopyCode,
    /** For the controller's own teardown, which flushes the pipeline first. */
    disposeFormatDebounce: () => debouncedCode.dispose()
  };
}
