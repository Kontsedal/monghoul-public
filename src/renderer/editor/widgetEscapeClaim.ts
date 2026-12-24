import { claimEscape } from '@renderer/keybindings/escapeClaims';
import type { IDisposable, editor as MonacoEditor } from 'monaco-editor';

/**
 * Escape closes an open Monaco widget before the modal around the editor. `app.closeDialog` runs in
 * the capture phase, before Monaco's bubble-phase listener, and every `Modal` claims Escape, so one
 * Escape in the find box would close the modal.
 *
 * Each editor claims Escape while a widget is open (`keybindings/escapeClaims.ts`), answering
 * `'target'` so Monaco closes the widget it picks (the suggestion list before the find box) and
 * stops the event. The claim applies only to a key pressed inside this editor.
 * `editor/monacoSetup.ts` installs it for every editor through `monaco.editor.onDidCreateEditor`,
 * which covers diff and peek editors too.
 */

/**
 * The context keys Monaco sets while a widget is open that Escape closes. Each one is the
 * condition of Monaco's own Escape keybinding for that widget.
 */
export const ESCAPE_WIDGET_KEYS = [
  'suggestWidgetVisible',
  // The signature help box.
  'parameterHintsVisible',
  'findWidgetVisible',
  // The rename box (F2).
  'renameInputVisible',
  // The references peek (Shift+F12).
  'referenceSearchVisible',
  // The problem peek (F8).
  'markersNavigationVisible',
  // The quick fix menu.
  'codeActionMenuVisible',
  // An inline message, such as "Cannot edit in read-only editor".
  'messageVisible'
] as const;

const WIDGET_KEY_SET: ReadonlySet<string> = new Set(ESCAPE_WIDGET_KEYS);

/**
 * The part of the editor's context key service this file reads. The editor has a
 * `contextKeyService` getter, and Monaco's public types leave it out.
 */
interface EditorContextKeys {
  getContextKeyValue(key: string): unknown;
  onDidChangeContext(
    listener: (e: { affectsSome(keys: ReadonlySet<string>): boolean }) => void
  ): IDisposable;
}

/** Claim Escape for `editor` while one of its widgets is open. Released when the editor goes. */
export function claimEscapeWhileWidgetOpen(editor: MonacoEditor.ICodeEditor): void {
  const keys = (editor as unknown as { contextKeyService?: EditorContextKeys }).contextKeyService;
  // A Monaco that renames the getter leaves the editor with no claim: Escape closes the modal.
  // `widgetEscapeClaim.client.test.tsx` drives a real editor, so it fails first.
  if (!keys) return;

  const widgetOpen = () => ESCAPE_WIDGET_KEYS.some((key) => keys.getContextKeyValue(key) === true);
  const pressedInside = (e: KeyboardEvent) =>
    e.target instanceof Node && editor.getContainerDomNode().contains(e.target);

  let release: (() => void) | null = null;
  // The claim is made when a widget opens, so a popup opened before it answers after it.
  const sync = () => {
    const open = widgetOpen();
    if (open && !release) {
      release = claimEscape((e) => (pressedInside(e) && widgetOpen() ? 'target' : false));
    } else if (!open && release) {
      release();
      release = null;
    }
  };

  const listener = keys.onDidChangeContext((e) => {
    if (e.affectsSome(WIDGET_KEY_SET)) sync();
  });
  editor.onDidDispose(() => {
    listener.dispose();
    release?.();
    release = null;
  });
}
