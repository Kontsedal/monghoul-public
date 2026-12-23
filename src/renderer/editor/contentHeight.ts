/**
 * Reports an editor's content height and line height once, after its first layout with a real
 * width: the tab sizes the editor to its code. The line height is the distance between two
 * lines, so no Monaco namespace is needed.
 *
 * The width matters because the editors wrap long lines. An editor that mounts before its panel
 * has a width wraps each character to a line of its own, so four short lines would measure as
 * about thirty and the fit would take its upper limit, half the tab. So the report waits for a
 * layout of at least `FIT_MIN_WIDTH_PX`, then one frame for the wrap.
 */
export const FIT_MIN_WIDTH_PX = 120;

export function reportContentHeight(
  editor: Pick<
    import('monaco-editor').editor.IStandaloneCodeEditor,
    'getTopForLineNumber' | 'getContentHeight' | 'getLayoutInfo' | 'onDidLayoutChange'
  >,
  report: ((contentPx: number, lineHeightPx: number) => void) | undefined
): void {
  if (!report) return;
  const measure = () =>
    requestAnimationFrame(() => {
      const line = editor.getTopForLineNumber(2) - editor.getTopForLineNumber(1);
      report(editor.getContentHeight(), line > 0 ? line : 19);
    });
  if (editor.getLayoutInfo().contentWidth >= FIT_MIN_WIDTH_PX) {
    measure();
    return;
  }
  let done = false;
  const listener = editor.onDidLayoutChange((layout) => {
    if (done || layout.contentWidth < FIT_MIN_WIDTH_PX) return;
    done = true;
    listener.dispose();
    measure();
  });
}
