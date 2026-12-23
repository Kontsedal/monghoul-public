/**
 * The view contract, stated explicitly.
 */

import type { FormSubmitEvent } from '@renderer/platform/viewTypes';
import type { TableTarget } from '@shared/providers/sql/tableDesign/tableDesign.types';
import type { DesignRunNote } from '../../sql/tableDialogs.types';
import type { FieldPathOption } from './createIndexModal.helpers';

/** A SQL table's Create Index: the table, and what its options depend on. */
export interface CreateIndexSqlProps {
  target: TableTarget;
  /** The revision the menu saw, for the table's description. */
  configRevision: number;
  /** A PostgreSQL materialized view takes an index too. */
  relation: 'table' | 'materialized-view';
}

export interface CreateIndexModalProps {
  connectionId: string;
  connectionName: string;
  dbName: string;
  collectionName: string;
  /** Prefilled when opened from a suggested index, e.g. `{ status: 1, createdAt: -1 }`. */
  initialKeys?: Record<string, number>;
  /**
   * Prefilled when opened from an explain's offer for a query with a collation: the index serves
   * the query's string order only with the same collation.
   */
  initialCollation?: Record<string, unknown>;
  /** Prefilled from an explain's offer whose name the window made free of the index list. */
  initialName?: string;
  /** A SQL table: the window builds the engine's index. */
  sql?: CreateIndexSqlProps;
}

/** One row of the compound-key editor. `id` is internal — a React key and a handle. */
export interface IndexField {
  id: string;
  field: string;
  order: 1 | -1;
}

export interface CreateIndexController {
  connectionName: string;
  dbName: string;
  collectionName: string;

  fields: IndexField[];
  addField: () => void;
  removeField: (fieldId: string) => void;
  updateFieldName: (fieldId: string, value: string) => void;
  toggleFieldOrder: (fieldId: string) => void;
  moveFieldUp: (index: number) => void;
  moveFieldDown: (index: number) => void;
  availableFieldOptions: FieldPathOption[];

  indexName: string;
  setIndexName: (value: string) => void;
  /** The name MongoDB generates from the keys. The name field shows it as its placeholder. */
  defaultIndexName: string;
  unique: boolean;
  setUnique: (value: boolean) => void;
  sparse: boolean;
  setSparse: (value: boolean) => void;
  partialFilterExpression: string;
  setPartialFilterExpression: (value: string) => void;
  /** Why the partial filter text does not parse, or `null` when it does (or is blank). */
  partialFilterError: string | null;
  collation: string;
  setCollation: (value: string) => void;
  /** Why the collation text does not parse, or `null` when it does (or is blank). */
  collationError: string | null;

  /** `null` until at least one field has a name — the preview block is hidden then. */
  previewKeys: Record<string, number> | null;
  /** `null` when no option is set. Invalid filter JSON is omitted rather than shown. */
  previewOptions: Record<string, unknown> | null;

  isPending: boolean;
  canSubmit: boolean;
  /** Takes the form event: the bridge calls `preventDefault` before the controller. */
  onSubmit: (e: FormSubmitEvent) => void;

  modalId: string;
  closeModal: (id: string) => void;
  /** A SQL table's index: absent for MongoDB. */
  sql?: SqlIndexExtras;
}

/** A field the SQL index adds beside the keys: a choice, a text or a number. */
export type SqlIndexExtraField =
  | {
      id: string;
      kind: 'select';
      label: string;
      description?: string;
      value: string;
      options: { value: string; label: string; description?: string }[];
      onChange: (value: string) => void;
    }
  | {
      id: string;
      kind: 'text' | 'number';
      label: string;
      description?: string;
      value: string;
      placeholder?: string;
      error?: string;
      onChange: (value: string) => void;
    };

/** A checkbox option of a SQL index, such as Unique or Concurrently. */
export interface SqlIndexOption {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * What a SQL table's Create Index adds to MongoDB's window: the keys stay the
 * shared rows, and this block replaces MongoDB's options, filter and preview with the engine's.
 */
export interface SqlIndexExtras {
  fieldPlaceholder: string;
  /** The ASC and DESC toggle: a B-tree and SQLite have an order, a skip index has none. */
  orderToggle: boolean;
  /** Which keys are expressions, not listed columns: the row says so under the field. */
  expressionKeys: boolean[];
  keyProblems: (string | undefined)[];
  nameRequired: boolean;
  nameDescription: string;
  nameError?: string;
  options: SqlIndexOption[];
  filter: {
    label: string;
    description: string;
    placeholder: string;
    value: string;
    error?: string;
    onChange: (value: string) => void;
  } | null;
  extraFields: SqlIndexExtraField[];
  /** The problems of a field the window does not show, such as `unique` on a hash index. */
  otherProblems: string[];
  preview: string;
  previewStale: boolean;
  hint: string | null;
  /** No problem but an empty required field: Open as Draft can try. */
  canDraft: boolean;
  /** The breadcrumb, with PostgreSQL's schema. */
  segments: { label: string; highlight?: boolean }[];
  fieldsTitle: string;
  addLabel: string;
  onCopy: () => void;
  note: DesignRunNote | null;
  readOnly: boolean;
  openAsDraft: () => void;
  /** A long build runs: the footer shows its Stop. */
  running: boolean;
  stop: () => void;
  /** A stopped CONCURRENTLY build can leave an INVALID index, so its Stop is the danger kind. */
  stopDanger: boolean;
}
