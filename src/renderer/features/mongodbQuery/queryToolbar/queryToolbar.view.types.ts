import type { DropdownOption } from '@renderer/components/dropdown';
import type { DateHelperApi } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import type { ExplainMenuSection } from '@renderer/workspace/providers/sql/sqlExplainMenu';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';

export type QueryToolbarController = {
  // Container width
  toolbarRef: React.RefCallback<HTMLDivElement>;
  hideLabels: boolean;
  /** The leading icon inside the database and read-preference dropdowns. */
  hideDropdownIcons: boolean;
  hideDateHelper: boolean;
  /**
   * The date-helper child's controller, owned by `queryToolbarController` and handed to
   * `<DateHelper/>`. `null` exactly when the toolbar is not rendering it.
   */
  dateHelperApi: DateHelperApi | null;
  hideSelectors: boolean;

  // Execution
  isExecuting: boolean;
  isExplaining: boolean;
  isStopPending: boolean;
  isExecuteDisabled: boolean;
  isExplainDisabled: boolean;
  onExecute: () => void;
  onStop: () => void;
  onExplain: () => void;
  /**
   * What Run's title says runs; `Run the query` when absent. A SQL draft names the statement at
   * the cursor or the selection; the label is `Run` on every engine.
   */
  runTitle?: string;
  /**
   * Run's words: `Run statement` or `Run selection` when the text has a choice; `Run` when
   * absent.
   */
  runLabel?: string;
  /** What Explain's title says; MongoDB's `.explain()` text when absent. */
  explainTitle?: string;
  /**
   * The menu on Run's chevron of a SQL draft: Run all, what Run all
   * does after a statement fails, and the tab's commit mode. Absent on a MongoDB tab and on an
   * engine with no scripts.
   */
  runMenu?: {
    runAllDisabled: boolean;
    onRunAll: () => void;
    onError: 'stop' | 'continue';
    onErrorChange: (onError: 'stop' | 'continue') => void;
    /** Auto-commit or Manual commit. Absent on an engine with no transactions. */
    commit?: {
      manual: boolean;
      onChange: (manual: boolean) => void;
      /** The tab's transaction is open: Auto-commit waits for its commit or rollback. */
      open: boolean;
    };
  };
  /**
   * The menu on Explain's chevron: PostgreSQL's mode and options, ClickHouse's kinds, or
   * MongoDB's verbosity. Explain runs the choice; the menu only changes it. Absent on an
   * engine with no options.
   */
  explainMenu?: {
    sections: ExplainMenuSection[];
    /** The menu opens: the controller reads what the server takes. */
    onOpen: () => void;
    onPick: (next: SqlExplainRequest) => void;
    /** The words of the chevron's name. */
    label: string;
  };
  /**
   * Stop's label while it is on screen; `Stop` when absent. A SQL write whose COMMIT went out
   * says `Committing`, with Stop off.
   */
  stopLabel?: string;

  // Connection/Database
  connectionOptions: DropdownOption[];
  databaseOptions: DropdownOption[];
  replicaOptions: DropdownOption[];
  onConnectionChange: (id: string) => void;
  onDatabaseChange: (name: string) => void;
  onReadPreferenceChange: (pref: string) => void;
  isTargetChangePending: boolean;
  /**
   * Why the connection, database and schema selectors are off: an assistant's request waits for
   * the user's review, and its target stays. Absent when they are not locked.
   */
  targetLockReason?: string | undefined;
  isReadPreferencePending: boolean;
  hasReplicaSet: boolean;
  readPreference: string;
  /** A SQL draft's schema dropdown, after the database one. */
  schemaSelector?: {
    options: DropdownOption[];
    value: string;
    onChange: (value: string) => void;
  };

  // Editor mode
  editorMode: 'code' | 'builder';
  /** The Builder toggle asks for the other mode. Asking for the current one does nothing. */
  onEditorModeSelect: (mode: 'code' | 'builder') => void;

  // Favorites
  favoriteId: string | undefined;
  hasCode: boolean;
  onSaveFavorite: () => void;
  onUpdateFavorite: () => void;
  onRemoveFavorite: () => void;
  isSavingFavorite: boolean;
  isSyncingFavorite: boolean;
  isRemovingFavorite: boolean;

  // Debloater visibility
  toolbarVisible: {
    explain: boolean;
    selectors: boolean;
    dateHelper: boolean;
    builder: boolean;
    favorites: boolean;
  };
  /** Divider after Run/Explain — render only when something to its right is visible. */
  showExecuteDivider: boolean;
  /** Divider between the builder toggle and favorites — render only when both are visible. */
  showBuilderFavoritesDivider: boolean;
};
