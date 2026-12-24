/**
 * The view contract, stated explicitly.
 */
import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { SqlGenerateSource } from '@shared/providers/sql/sqlGenerate';
import type { FieldNode } from '@shared/types';

export interface GenerateDataModalProps {
  connectionId: string;
  dbName: string;
  collectionName: string;
  /** A SQL table's generation: the table, and `collectionName` is its shown name. */
  sql?: { locator: BrowseLocator };
}

/** What a SQL column's row shows beside MongoDB's field row. */
export interface SqlGenerateRowInfo {
  column: string;
  /** The column's type as the server writes it; the row shows it in place of the type select. */
  typeText: string;
  /** Short facts: Primary key, Unique, Foreign key to s.t, Required, Default. */
  chips: string[];
  /** Why the column takes no value; the row is off and cannot be turned on. */
  locked: string | null;
  /** NOT NULL, or a compound foreign key's parent row: the null percent stays 0. */
  nullLocked: boolean;
  /** Why the null percent stays 0 when the column is nullable, or null. */
  nullLockReason: string | null;
  source: SqlGenerateSource;
  /** The sources the column offers; one means no choice. */
  sources: { value: SqlGenerateSource; label: string }[];
}

/** The SQL part of the window; null for a MongoDB collection. */
export interface SqlGenerateView {
  engine: 'postgresql' | 'clickhouse' | 'sqlite';
  loading: boolean;
  loadError: string | null;
  /** Keyed by the top-level node's id. */
  rows: Record<string, SqlGenerateRowInfo>;
  /** Why Generate is off, or null (`generateProblem`). */
  problem: string | null;
  /** What the review says beside a refusal: the CHECK count, a key that takes NULL. */
  notes: string[];
  setSource: (nodeId: string, source: SqlGenerateSource) => void;
}

export interface GenerateDataController {
  connectionName: string;
  dbName: string;
  collectionName: string;

  documentCount: string;
  setDocumentCount: (value: string) => void;

  fields: FieldNode[];
  expandedNodes: Set<string>;
  /** Enabled fields at every depth, unlike the top-level-only set that gets sent. */
  enabledCount: number;
  addField: (parentId?: string, insertInArray?: boolean) => void;
  updateField: (fieldId: string, updates: Partial<FieldNode>) => void;
  deleteField: (fieldId: string) => void;
  toggleExpanded: (fieldId: string) => void;

  previewDocs: unknown[];
  previewLoading: boolean;
  previewError: string | null;
  handleCopyPreview: () => void;

  isGenerating: boolean;
  /** The run goes, or a SQL table's review runs: the count and the fields do not change. */
  inputsLocked: boolean;
  generateProgress: LongTaskProgress | null;
  handleGenerate: () => void;
  cancel: () => void;

  modalId: string;
  closeModal: (id: string) => void;

  /** A SQL table's part; null for a MongoDB collection. */
  sql?: SqlGenerateView | null;
}
