/**
 * Add Column: the bridge, the view and the mount point in one file, because the view
 * is the column editor's one row with the dialog's shared parts around it.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  AddColumnModalProps,
  addColumnModalController
} from '@renderer/features/modals/sql/addColumnModal/addColumnModal.controller';
import {
  ColumnEditorView,
  type ColumnEditorViewProps
} from '@renderer/features/modals/sql/columnEditor/columnEditor.view';
import { DesignPreview, DesignRunNoteBox } from '@renderer/features/modals/sql/designPreview';
import type { DesignRunNote } from '@renderer/features/modals/sql/tableDesignDialog';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import type {
  ColumnPosition,
  FieldProblem,
  TableTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { memo, useMemo } from 'react';
import { MdViewColumn } from 'react-icons/md';

type Api = CtrlApi<typeof addColumnModalController>;

interface AddColumnViewModel {
  connectionName: string;
  target: TableTarget;
  columns: Omit<ColumnEditorViewProps, 'pathOf' | 'onSubmitKey'>;
  position: ColumnPosition | null;
  setPosition: (position: ColumnPosition) => void;
  columnNames: string[];
  notes: string[];
  problems: FieldProblem[];
  readOnly: boolean;
  pending: boolean;
  executing: boolean;
  stop: () => void;
  canCreate: boolean;
  preview: string;
  previewStale: boolean;
  hint: string | null;
  canDraft: boolean;
  note: DesignRunNote | null;
  submit: () => void;
  openAsDraft: () => void;
  requestClose: () => void;
  copy: () => void;
}

function useAddColumnBridge(api: Api): AddColumnViewModel {
  const rows = useValue(api.editor.rows);
  const typeOptions = useValue(api.editor.typeOptions);
  const focusRow = useValue(api.editor.focusRow);
  const position = useValue(api.position);
  const columnNames = useValue(api.columnNames);
  const notes = useValue(api.notes);
  const problems = useValue(api.dialog.problems);
  const readOnly = useValue(api.dialog.readOnly);
  const pending = useValue(api.dialog.pending);
  const executing = useValue(api.dialog.executing);
  const canCreate = useValue(api.canCreate);
  const preview = useValue(api.dialog.preview);
  const previewStale = useValue(api.dialog.previewStale);
  const hint = useValue(api.dialog.hint);
  const blocked = useValue(api.dialog.blocked);
  const note = useValue(api.dialog.note);
  return useMemo(() => {
    const editor = api.editor;
    return {
      connectionName: api.connectionName,
      target: api.target,
      columns: {
        engine: { ...editor.engine, typeOptions },
        rows,
        focusRow,
        problems,
        single: true,
        disabled: pending,
        onAdd: () => editor.add(),
        onRemove: editor.remove,
        onMove: editor.move,
        onUpdate: editor.update,
        onSetOpen: editor.setOpen,
        onFocusDone: editor.focusDone,
        onEnter: () => undefined
      },
      position: api.engine === 'clickhouse' ? position : null,
      setPosition: (next: ColumnPosition) => api.position.set(next),
      columnNames,
      notes,
      problems,
      readOnly,
      pending,
      executing,
      stop: api.stop,
      canCreate,
      preview,
      previewStale,
      hint,
      canDraft: !blocked,
      note,
      submit: () => void api.submit(),
      openAsDraft: () => void api.openAsDraft(),
      requestClose: () => void api.requestClose(),
      copy: api.dialog.copy
    };
  }, [
    api,
    rows,
    typeOptions,
    focusRow,
    position,
    columnNames,
    notes,
    problems,
    readOnly,
    pending,
    executing,
    canCreate,
    preview,
    previewStale,
    hint,
    blocked,
    note
  ]);
}

const positionValue = (position: ColumnPosition) =>
  position.kind === 'after' ? `after:${position.column}` : position.kind;

const AddColumnView = memo(function AddColumnView({ model: m }: { model: AddColumnViewModel }) {
  const target = m.target;
  const segments = [
    { label: m.connectionName },
    ...(target.providerId === 'sqlite' ? [] : [{ label: target.database }]),
    ...(target.providerId === 'postgresql' ? [{ label: target.schema }] : []),
    { label: target.table, highlight: true }
  ];
  const positionOptions = [
    { value: 'last', label: 'Last' },
    { value: 'first', label: 'First' },
    ...m.columnNames.map((name) => ({ value: `after:${name}`, label: `After ${name}` }))
  ];
  return (
    <Modal
      title="Add Column"
      size="md"
      dismissable={!m.pending}
      onClose={m.requestClose}
      data-testid="add-column-modal"
    >
      <form onSubmit={(event) => event.preventDefault()} className="flex flex-col flex-1 min-h-0">
        <ModalContent>
          <ModalBreadcrumb segments={segments} />
          {m.readOnly && (
            <AlertBox variant="info">
              This connection is read-only, so the column cannot be added here. Open as Draft gives
              you the statement to run on a connection that can write.
            </AlertBox>
          )}
          <FormSection title="Column" icon={MdViewColumn}>
            <ColumnEditorView {...m.columns} pathOf={() => 'column'} onSubmitKey={m.submit} />
            {m.position && (
              <FormField
                label="Position"
                error={m.problems.find((p) => p.path === 'position')?.message}
              >
                <Select
                  selectSize="sm"
                  className="w-56 max-w-full"
                  options={positionOptions}
                  value={positionValue(m.position)}
                  onChange={(value) =>
                    m.setPosition(
                      value.startsWith('after:')
                        ? { kind: 'after', column: value.slice('after:'.length) }
                        : { kind: value === 'first' ? 'first' : 'last' }
                    )
                  }
                  disabled={m.pending}
                />
              </FormField>
            )}
            {m.notes.length > 0 && (
              <AlertBox variant="warning" data-testid="add-column-notes">
                {m.notes.join(' ')}
              </AlertBox>
            )}
          </FormSection>
          <DesignPreview text={m.preview} stale={m.previewStale} hint={m.hint} onCopy={m.copy} />
          {m.note && <DesignRunNoteBox note={m.note} />}
        </ModalContent>
        <ModalFooter
          onCancel={m.requestClose}
          loading={m.pending}
          {...(m.executing
            ? {
                task: {
                  cancelLabel: 'Stop Add Column',
                  onCancel: m.stop,
                  cancelVariant: 'secondary' as const,
                  progress: null
                }
              }
            : {})}
        >
          {m.readOnly ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={m.openAsDraft}
              disabled={!m.canDraft}
            >
              Open as Draft
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={m.openAsDraft}
                disabled={m.pending || !m.canDraft}
              >
                Open as Draft
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={m.submit}
                disabled={!m.canCreate}
                loading={m.pending}
                data-testid="add-column-submit"
              >
                {m.pending ? 'Adding...' : 'Add Column'}
              </Button>
            </>
          )}
        </ModalFooter>
      </form>
    </Modal>
  );
});

export function AddColumnModal(_props: AddColumnModalProps) {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <AddColumnBound api={api} />;
}

function AddColumnBound({ api }: { api: Api }) {
  const model = useAddColumnBridge(api);
  return <AddColumnView model={model} />;
}
