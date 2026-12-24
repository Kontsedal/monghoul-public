/**
 * Ask the user to confirm something destructive. A command that returns a value: `ask` resolves
 * false when the bridge is not up, never proceeding. `message` and `details` are strings, so a
 * controller test can use a plain object.
 */
/**
 * The write-protection scope a confirmation is about, as data, so `ConfirmProvider` draws the
 * connection, database and collection as separate labelled values rather than a sentence.
 */
export interface ConfirmProtection {
  /**
   * `protected` (the default): the scope is write-protected. `destructive`: a SQL write that can
   * drop data or change every row on a connection with no protection.
   */
  kind?: 'protected' | 'destructive';
  connectionName: string;
  dbName: string;
  /** A SQL target's schema; absent for MongoDB. */
  schemaName?: string;
  /** Absent for a database-wide action, which is the broader question. */
  collectionName?: string;
  /** The destructive operations found in query text. Empty for an administration action. */
  operations?: string[];
  /** The exact statement that runs, when the question is about one. */
  statement?: string;
  /** The values the statement binds, under it. */
  values?: Array<{ label: string; text: string | null }>;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  details?: string;
  /** A side note under the question, drawn small and muted, such as a cap's limit. */
  note?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  /**
   * A third choice beside the two: its button calls `onTertiary`, and `ask` answers
   * false for it.
   */
  tertiaryLabel?: string;
  onTertiary?: () => void;
  /** Draws the write-protection strip above the message. See `ConfirmProtection`. */
  protection?: ConfirmProtection;
}

export interface ConfirmService {
  ask(options: ConfirmOptions): Promise<boolean>;
}
