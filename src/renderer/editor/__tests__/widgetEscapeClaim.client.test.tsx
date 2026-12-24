/**
 * Escape in a code editor inside a modal (`editor/widgetEscapeClaim.ts`).
 *
 * These drive a real Monaco editor, which gets its claim through the real `onDidCreateEditor`
 * wiring in `editor/monacoSetup.ts`. The modal cases add the real dispatcher, the real
 * `app.closeDialog`, `ModalProvider` and `Modal`. They guard against Escape in the find box or
 * the suggestion list closing the modal: the modal's claim took the key and the command stopped
 * it before Monaco's own listener saw it.
 *
 * happy-dom has no canvas and no workers, so the editors run with the minimap and the overview
 * ruler off, on plain text. The find box and the suggestion list open here. Parameter hints,
 * rename, the two peeks and the quick fix menu need the TypeScript worker, so for those the file
 * pins only that their context keys are keys Monaco declares.
 */
import { vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => null } },
    snippets: { getAll: { query: async () => [] } },
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    uiState: {
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      },
      updateKeybindingOverrides: { mutate: vi.fn(async () => ({})) }
    }
  }
}));

vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

vi.mock('@renderer/utils/platform', () => ({ isMac: () => false, IS_MAC: false }));

import { monaco } from '@renderer/editor/monacoSetup';
import { ESCAPE_WIDGET_KEYS } from '@renderer/editor/widgetEscapeClaim';
import { useGlobalCommands } from '@renderer/hooks/useGlobalCommands';
import { __resetEscapeClaimsForTest, runEscapeClaims } from '@renderer/keybindings/escapeClaims';
import { KeybindingProvider } from '@renderer/keybindings/keybindingProvider';
import { Modal, ModalProvider, useModals } from '@renderer/workspace/modals/modalSystem';
import { act, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { editor as MonacoEditor } from 'monaco-editor';
import { type ReactNode, useEffect, useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

/** What happy-dom can draw. The minimap and the overview ruler paint on a canvas. */
const EDITOR_OPTIONS: MonacoEditor.IStandaloneEditorConstructionOptions = {
  value: 'db.users.find({})',
  language: 'plaintext',
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true
};

/** The editor's context key service, which Monaco's public types leave out. */
function contextKey(editor: MonacoEditor.ICodeEditor, key: string): unknown {
  const service = (
    editor as unknown as { contextKeyService: { getContextKeyValue(k: string): unknown } }
  ).contextKeyService;
  return service.getContextKeyValue(key);
}

async function openFind(editor: MonacoEditor.ICodeEditor): Promise<void> {
  await act(async () => {
    await editor.getAction('actions.find')!.run();
  });
}

/** An Escape that reads as pressed in `el`, for a claim asked directly. */
function escapeIn(el: Element): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
  Object.defineProperty(event, 'target', { value: el });
  return event;
}

/** One Escape, delivered where the focus is, as the WebView delivers it. */
function pressEscape(): void {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    bubbles: true,
    cancelable: true
  });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
}

const created: MonacoEditor.ICodeEditor[] = [];
const added: Element[] = [];

/** Append `el` to the page, and remove it after the test. */
function addToPage<T extends Element>(el: T): T {
  document.body.appendChild(el);
  added.push(el);
  return el;
}

function createEditor(): MonacoEditor.IStandaloneCodeEditor {
  const editor = monaco.editor.create(addToPage(document.createElement('div')), EDITOR_OPTIONS);
  created.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of created.splice(0)) editor.dispose();
  for (const el of added.splice(0)) el.remove();
  __resetEscapeClaimsForTest();
});

describe('the claim an editor makes while a widget is open', () => {
  /*
   * A Monaco upgrade that renames a key would leave that widget with no claim, and nothing else
   * would fail. Monaco keeps every key it declares in one list.
   */
  it('names only context keys that Monaco declares', async () => {
    const specifier: string = 'monaco-editor/platform/contextkey/common/contextkey.js';
    const { RawContextKey } = (await import(/* @vite-ignore */ specifier)) as {
      RawContextKey: { all(): Iterable<{ key: string }> };
    };
    const declared = new Set([...RawContextKey.all()].map((info) => info.key));

    expect(ESCAPE_WIDGET_KEYS.filter((key) => !declared.has(key))).toEqual([]);
  });

  it('claims Escape only while a widget is open', async () => {
    const editor = createEditor();
    editor.focus();
    const textArea = document.activeElement!;
    expect(runEscapeClaims(escapeIn(textArea))).toBe(false);

    await openFind(editor);
    expect(contextKey(editor, 'findWidgetVisible')).toBe(true);
    expect(runEscapeClaims(escapeIn(document.activeElement!))).toBe('target');

    act(() => editor.trigger('test', 'closeFindWidget', null));
    expect(runEscapeClaims(escapeIn(textArea))).toBe(false);
  });

  it('declines a key pressed outside the editor, even with the find box open', async () => {
    const editor = createEditor();
    await openFind(editor);
    const outside = addToPage(document.createElement('button'));

    expect(runEscapeClaims(escapeIn(outside))).toBe(false);
  });

  it('releases the claim when the editor goes with a widget open', async () => {
    const editor = createEditor();
    await openFind(editor);
    const findInput = document.activeElement!;

    editor.dispose();

    expect(runEscapeClaims(escapeIn(findInput))).toBe(false);
  });
});

/** The real `app.closeDialog`, with the rest of the options stubbed. */
function GlobalCommands() {
  const { closeAllModals } = useModals();
  useGlobalCommands({
    shell: null,
    onCloseTab: vi.fn(),
    onCloneTab: vi.fn(),
    onRestoreTab: vi.fn(),
    onExecuteQuery: vi.fn(),
    onActivateTab: vi.fn(),
    closeAllModals,
    openAddConnectionModal: vi.fn()
  });
  return null;
}

const Opener = ({ onReady }: { onReady: (api: ReturnType<typeof useModals>) => void }) => {
  onReady(useModals());
  return null;
};

async function openInApp(content: ReactNode) {
  const { root, wrapper } = testHarness();
  let api!: ReturnType<typeof useModals>;
  render(
    <KeybindingProvider>
      <ModalProvider>
        <GlobalCommands />
        <Opener
          onReady={(a) => {
            api = a;
          }}
        />
      </ModalProvider>
    </KeybindingProvider>,
    { wrapper }
  );
  await act(async () => {
    await root.waitForIdle();
  });
  act(() => {
    api.openModal({ id: 'editor', content });
  });
}

/** The editor the modal hosts, set when it mounts. */
let hosted: MonacoEditor.ICodeEditor | null = null;

/** A code editor in a modal, as the validation rules and snippets modals host one. */
function CodeEditor({ diff = false }: { diff?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current!;
    if (diff) {
      // A diff editor, as the document diff and the log entry diff host one. Its two sides are
      // editors no component mounts, and Monaco listens for keys on the diff editor's container.
      // The diff editor draws an overview ruler of its own, on a canvas too.
      const diffEditor = monaco.editor.createDiffEditor(host, {
        ...EDITOR_OPTIONS,
        renderOverviewRuler: false
      });
      diffEditor.setModel({
        original: monaco.editor.createModel('{ "a": 1 }', 'plaintext'),
        modified: monaco.editor.createModel('{ "a": 2 }', 'plaintext')
      });
      hosted = diffEditor.getModifiedEditor();
      return () => {
        const model = diffEditor.getModel();
        diffEditor.dispose();
        model?.original.dispose();
        model?.modified.dispose();
      };
    }
    const editor = monaco.editor.create(host, EDITOR_OPTIONS);
    hosted = editor;
    return () => editor.dispose();
  }, [diff]);
  return <div ref={hostRef} style={{ width: 400, height: 200 }} />;
}

describe('Escape in a modal with a code editor: the open widget closes first', () => {
  afterEach(() => {
    hosted = null;
  });

  it('closes the find box first, and the modal on the next Escape', async () => {
    await openInApp(
      <Modal title="Validation rules">
        <CodeEditor />
      </Modal>
    );
    await openFind(hosted!);

    pressEscape();
    expect(contextKey(hosted!, 'findWidgetVisible')).toBe(false);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    hosted!.focus();
    pressEscape();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the suggestion list first', async () => {
    const provider = monaco.languages.registerCompletionItemProvider('plaintext', {
      provideCompletionItems: (model, position) => {
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn
        };
        return {
          suggestions: [
            {
              label: 'users',
              kind: monaco.languages.CompletionItemKind.Field,
              insertText: 'users',
              range
            }
          ]
        };
      }
    });
    try {
      await openInApp(
        <Modal title="Snippets">
          <CodeEditor />
        </Modal>
      );
      const editor = hosted!;
      editor.focus();
      act(() => editor.trigger('test', 'editor.action.triggerSuggest', {}));
      await vi.waitFor(() => expect(contextKey(editor, 'suggestWidgetVisible')).toBe(true));

      pressEscape();

      expect(contextKey(editor, 'suggestWidgetVisible')).toBe(false);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    } finally {
      provider.dispose();
    }
  });

  it('closes the find box in a diff editor first', async () => {
    await openInApp(
      <Modal title="Compare documents">
        <CodeEditor diff />
      </Modal>
    );
    hosted!.focus();
    await openFind(hosted!);

    pressEscape();

    expect(contextKey(hosted!, 'findWidgetVisible')).toBe(false);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes the modal when the focus has left the editor, even with the find box open', async () => {
    await openInApp(
      <Modal title="Validation rules">
        <CodeEditor />
        <button type="button">Apply</button>
      </Modal>
    );
    await openFind(hosted!);
    act(() => screen.getByRole('button', { name: 'Apply' }).focus());

    pressEscape();

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a locked modal open after the find box closes', async () => {
    await openInApp(
      <Modal title="Import Collection" dismissable={false}>
        <CodeEditor />
      </Modal>
    );
    await openFind(hosted!);

    pressEscape();
    expect(contextKey(hosted!, 'findWidgetVisible')).toBe(false);

    hosted!.focus();
    pressEscape();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
