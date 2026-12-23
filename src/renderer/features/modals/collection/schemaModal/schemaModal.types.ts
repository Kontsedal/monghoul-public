/**
 * The view contract, stated explicitly.
 */
import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { Freshness, SchemaSummary } from '@shared/schemaSummary';
import type {
  CollectionSchema,
  SchemaCuration,
  SchemaCurationEdit,
  SchemaRules
} from '@shared/types';

export interface SchemaModalProps {
  connectionId: string;
  dbName: string;
  collectionName: string;
  /**
   * A SQL table's Schema Analysis: the same window, with the table as its
   * source. `collectionName` is then the table's shown name.
   */
  sql?: { locator: BrowseLocator };
}

export type SchemaTab = 'fields' | 'rules';

/** Which fields the Fields tab lists. Each is also a count the chip shows. */
export type FieldFilter = 'all' | 'sparse' | 'mixed' | 'values' | 'indexed';

export interface SchemaModalController {
  /**
   * The SQL engine of a table's analysis, or null for a MongoDB collection. A SQL
   * analysis has no Detection rules tab, no curation, no indexes and no Insert into query, and
   * its fields are flat columns.
   */
  sqlEngine: 'postgresql' | 'clickhouse' | 'sqlite' | null;
  connectionName: string;
  dbName: string;
  collectionName: string;

  /** The size the next analysis samples: the user's pick, else the Settings default. */
  sampleSize: number;
  setSampleSize: (value: number) => void;

  schema: CollectionSchema | null;
  curation: SchemaCuration;
  summary: SchemaSummary | null;
  freshness: Freshness;
  /** The dot paths an index names, and the names of the indexes that name each. */
  indexesByPath: Map<string, string[]>;

  isAnalyzing: boolean;
  analysisProgress: LongTaskProgress | null;
  isCancelPending: boolean;
  handleAnalyze: () => void;
  handleCancel: () => void;

  tab: SchemaTab;
  setTab: (tab: SchemaTab) => void;
  searchTerm: string;
  setSearchTerm: (value: string) => void;
  filter: FieldFilter;
  setFilter: (filter: FieldFilter) => void;

  /** Apply one curation edit. The store saves it at once; there is no Save button. */
  editCuration: (edit: SchemaCurationEdit) => void;
  isSavingCuration: boolean;
  /** The rules as typed, before they are saved. */
  rulesDraft: SchemaRules;
  setRulesDraft: (update: (previous: SchemaRules) => SchemaRules) => void;
  /** Save the draft rules. The number inputs call it on blur and Enter; the toggles at once. */
  commitRules: () => void;
  /**
   * How many fields the draft rules give values, against how many the saved rules do. `null` on
   * a schema older than v2, whose values have no counts to judge.
   */
  rulesPreview: { count: number; current: number; added: string[]; removed: string[] } | null;

  handleCopySchema: () => void;
  copyPath: (path: readonly string[]) => void;
  insertPath: (path: readonly string[]) => void;
  /** Whether a query editor can take "Insert into query", read when the modal opened. */
  canInsert: boolean;

  modalId: string;
  closeModal: (id: string) => void;
}
