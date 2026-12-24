/**
 * Unwraps `createTableModalController`'s signals into the plain values the view draws.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { ColumnEditorViewProps } from '@renderer/features/modals/sql/columnEditor/columnEditor.view';
import type {
  CreateTableLike,
  createTableModalController
} from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import type { DesignRunNote } from '@renderer/features/modals/sql/tableDesignDialog';
import type {
  DesignTarget,
  FieldProblem,
  TableDesignEngine
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof createTableModalController>;

interface ClickhouseTableOptions {
  engine: string;
  engineParameters: string;
  orderBy: string;
  partitionBy: string;
  primaryKey: string;
  ttl: string;
  settings: string;
  comment: string;
}

export interface CreateTableViewModel {
  connectionName: string;
  engine: TableDesignEngine;
  target: DesignTarget;
  like: CreateTableLike | undefined;
  name: string;
  setName: (value: string) => void;
  schema: string;
  setSchema: (value: string) => void;
  strict: boolean;
  setStrict: (value: boolean) => void;
  withoutRowid: boolean;
  setWithoutRowid: (value: boolean) => void;
  clickhouse: ClickhouseTableOptions;
  setClickhouse: (patch: Partial<ClickhouseTableOptions>) => void;
  optionsOpen: boolean;
  setOptionsOpen: (open: boolean) => void;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  columns: Omit<ColumnEditorViewProps, 'pathOf' | 'onSubmitKey'>;
  problems: FieldProblem[];
  readOnly: boolean;
  pending: boolean;
  /** The statement went out: the footer shows its Stop. */
  executing: boolean;
  stop: () => void;
  canCreate: boolean;
  preview: string;
  previewStale: boolean;
  hint: string | null;
  /** No problem but an empty required field: Open as Draft and Create can try. */
  canDraft: boolean;
  note: DesignRunNote | null;
  submit: () => void;
  openAsDraft: () => void;
  requestClose: () => void;
  copy: () => void;
}

export function useCreateTableBridge(api: Api): CreateTableViewModel {
  const name = useValue(api.name);
  const schema = useValue(api.schema);
  const strict = useValue(api.strict);
  const withoutRowid = useValue(api.withoutRowid);
  const clickhouse = useValue(api.clickhouse);
  const optionsOpen = useValue(api.optionsOpen);
  const moreOpen = useValue(api.moreOpen);
  const rows = useValue(api.editor.rows);
  const typeOptions = useValue(api.editor.typeOptions);
  const focusRow = useValue(api.editor.focusRow);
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
  const target = useValue(api.target);

  return useMemo(() => {
    const editor = api.editor;
    return {
      connectionName: api.connectionName,
      engine: api.engine,
      target,
      like: api.like,
      name,
      setName: (value: string) => api.name.set(value),
      schema,
      setSchema: (value: string) => api.schema.set(value),
      strict,
      setStrict: (value: boolean) => api.strict.set(value),
      withoutRowid,
      setWithoutRowid: (value: boolean) => api.withoutRowid.set(value),
      clickhouse,
      setClickhouse: api.setClickhouse,
      optionsOpen,
      setOptionsOpen: (open: boolean) => api.optionsOpen.set(open),
      moreOpen,
      setMoreOpen: (open: boolean) => api.moreOpen.set(open),
      columns: {
        engine: { ...editor.engine, typeOptions },
        rows,
        focusRow,
        problems,
        disabled: pending,
        onAdd: () => editor.add(),
        onRemove: editor.remove,
        onMove: editor.move,
        onUpdate: editor.update,
        onSetOpen: editor.setOpen,
        onFocusDone: editor.focusDone,
        onEnter: editor.enter
      },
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
    target,
    name,
    schema,
    strict,
    withoutRowid,
    clickhouse,
    optionsOpen,
    moreOpen,
    rows,
    typeOptions,
    focusRow,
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
