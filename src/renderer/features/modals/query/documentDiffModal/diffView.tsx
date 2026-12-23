/**
 * The Document Diff modal's editor pane, split out so Monaco (about 4.2 MB) loads with the pane,
 * not with the shell: the modal is in the static catalog that `app.tsx` installs, and
 * `useMonacoEditor` is a hook, so the deferral needs a component boundary. The modal's chrome stays
 * eager, so it still opens in one commit.
 *
 * The counter uses `getLineChanges()` and `goToDiff('next' | 'previous')`. `getLineChanges()` is
 * `null` until the async diff is computed, hence `onDidUpdateDiff`.
 */
import { DiffEditor } from '@monaco-editor/react';
import { useMonacoEditor } from '@renderer/editor/useMonacoEditor';
import { useCallback, useRef, useState } from 'react';
import { MdKeyboardArrowDown, MdKeyboardArrowUp } from 'react-icons/md';

/** What `onMount` hands back — narrowed to the two members this pane uses. */
type DiffEditorInstance = {
  getLineChanges: () => unknown[] | null;
  onDidUpdateDiff: (listener: () => void) => { dispose: () => void };
  goToDiff: (target: 'next' | 'previous') => void;
};

/** The count's text when the loaded text is equal but a value is cut. */
const PARTIAL_IDENTICAL_TEXT = 'No difference in the loaded text; cut values are not compared';

export function DiffView({
  leftJSON,
  rightJSON,
  renderSideBySide,
  partial = false
}: {
  leftJSON: string;
  rightJSON: string;
  renderSideBySide: boolean;
  /** A side holds a cut value: equal text is not called identical. */
  partial?: boolean;
}): React.JSX.Element {
  const { themeId, fontOptions, beforeMount } = useMonacoEditor();
  const editorRef = useRef<DiffEditorInstance | null>(null);
  const [changeCount, setChangeCount] = useState<number | null>(null);

  const handleMount = useCallback((editor: unknown) => {
    const instance = editor as DiffEditorInstance;
    editorRef.current = instance;
    // The diff is computed asynchronously, so the count is read on every update rather than once.
    const sync = () => setChangeCount(instance.getLineChanges()?.length ?? null);
    sync();
    instance.onDidUpdateDiff(sync);
  }, []);

  const goToDiff = useCallback((target: 'next' | 'previous') => {
    editorRef.current?.goToDiff(target);
  }, []);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/*
        The count is the point, not the buttons: "12 differences" tells the reader whether the two
        documents are nearly the same or nothing alike, which is the question they opened this to
        answer. `0` says so out loud rather than leaving an apparently-blank diff ambiguous.
      */}
      <div
        className="flex items-center gap-1 px-4 py-1 shrink-0 border-b"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <span
          className="text-11 tabular-nums"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid="diff-change-count"
        >
          {changeCount === null
            ? 'Comparing…'
            : changeCount === 0
              ? partial
                ? PARTIAL_IDENTICAL_TEXT
                : 'Identical'
              : `${changeCount} ${changeCount === 1 ? 'difference' : 'differences'}`}
        </span>
        {changeCount !== null && changeCount > 0 && (
          <div className="flex items-center ml-1">
            <button
              type="button"
              onClick={() => goToDiff('previous')}
              title="Previous difference"
              aria-label="Previous difference"
              data-testid="diff-prev"
              className="p-0.5 rounded cursor-pointer text-foreground-tertiary hover:text-foreground-secondary hover:bg-hover"
            >
              <MdKeyboardArrowUp size={14} />
            </button>
            <button
              type="button"
              onClick={() => goToDiff('next')}
              title="Next difference"
              aria-label="Next difference"
              data-testid="diff-next"
              className="p-0.5 rounded cursor-pointer text-foreground-tertiary hover:text-foreground-secondary hover:bg-hover"
            >
              <MdKeyboardArrowDown size={14} />
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0">
        <DiffEditor
          original={leftJSON}
          modified={rightJSON}
          language="json"
          theme={themeId}
          beforeMount={beforeMount}
          onMount={handleMount}
          height="100%"
          loading={null}
          options={{
            readOnly: true,
            renderSideBySide,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            diffWordWrap: 'on',
            ...fontOptions
          }}
        />
      </div>
    </div>
  );
}
