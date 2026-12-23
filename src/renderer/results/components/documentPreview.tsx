/** The preview drawer beside the table or the tree: the focused row's document as JSON. */
// `@renderer/editor/lazy`, never the `@renderer/editor` barrel: the barrel re-exports the
// editors, so reaching `MonacoViewer` through it would put monaco and the injected-types blob in
// this chunk, on the path to a rendered result table, which uses neither. See `editor/lazy.tsx`.
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import { PreviewDrawer } from '@renderer/results/grid/previewDrawer';
import type { RefObject } from 'react';
import { MdClose, MdEdit } from 'react-icons/md';
import type { ResultViewerController } from '../resultViewer.view.types';

/**
 * The document-preview viewer's options, at module scope.
 *
 * `@monaco-editor/react` re-applies `updateOptions` whenever the object IDENTITY changes, and
 * this panel re-renders with the result set behind it. Nothing in here depends on a prop.
 */
const DOCUMENT_PREVIEW_OPTIONS: import('monaco-editor').editor.IStandaloneEditorConstructionOptions =
  {
    lineNumbers: 'off',
    glyphMargin: false,
    lineDecorationsWidth: 4,
    lineNumbersMinChars: 0,
    folding: true,
    showFoldingControls: 'always',
    fontSize: 12,
    padding: { top: 6, bottom: 6 },
    wordWrap: 'on',
    scrollbar: {
      vertical: 'auto',
      horizontal: 'hidden',
      verticalScrollbarSize: 6
    }
  };

export function DocumentPreview({
  controller,
  containerRef
}: {
  controller: Pick<
    ResultViewerController,
    | 'previewWidth'
    | 'previewDoc'
    | 'previewDocIndex'
    | 'onPreviewWidthChange'
    | 'onTogglePreview'
    | 'onEditDocument'
    | 'resultActions'
  >;
  /** The row that holds the view and this drawer: its width bounds a resize. */
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const {
    previewWidth,
    previewDoc,
    previewDocIndex,
    onPreviewWidthChange,
    onTogglePreview,
    onEditDocument,
    resultActions
  } = controller;

  const previewJSON = previewDoc
    ? (() => {
        try {
          return JSON.stringify(previewDoc, null, 2);
        } catch {
          return String(previewDoc);
        }
      })()
    : '';

  // Edit Document's own rule: an `_id` of any type, a write target.
  const editState =
    previewDoc && previewDocIndex != null
      ? resultActions.menu.availability(
          'mongodb.document.edit',
          resultActions.target('row', { row: { index: previewDocIndex, document: previewDoc } })
        )
      : undefined;
  const canEdit = editState?.ok === true;
  return (
    <PreviewDrawer
      width={previewWidth}
      onWidthChange={onPreviewWidthChange}
      containerRef={containerRef}
      resizeLabel="Resize document preview"
      title={previewDoc != null ? `Document ${previewDocIndex ?? 0}` : 'Focus a row to preview'}
      actions={
        <>
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => {
              if (canEdit && previewDoc && previewDocIndex != null) {
                onEditDocument(previewDocIndex, previewDoc);
              }
            }}
            title={
              canEdit
                ? 'Edit Document (Cmd/Ctrl+E)'
                : editState && !editState.ok
                  ? editState.reason
                  : 'Focus a row to preview'
            }
            className="rounded p-0.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed hover:bg-(--color-button-hoverBackground)"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <MdEdit size={14} />
          </button>
          <button
            type="button"
            onClick={onTogglePreview}
            title="Close (Cmd/Ctrl+I)"
            className="rounded p-0.5 transition-colors hover:bg-(--color-button-hoverBackground)"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <MdClose size={14} />
          </button>
        </>
      }
    >
      {previewDoc ? (
        <LazyMonacoViewer
          value={previewJSON}
          language="json"
          height="100%"
          editorOptions={DOCUMENT_PREVIEW_OPTIONS}
        />
      ) : (
        /* `text-12`: the BODY role, because this sentence tells a user how to use the preview
           drawer. See the note in `views/chartView/chartView.view.tsx`. */
        <div
          className="flex items-center justify-center h-full text-12 px-3 text-center"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Focus a row with the arrow keys or click to preview it here.
        </div>
      )}
    </PreviewDrawer>
  );
}
