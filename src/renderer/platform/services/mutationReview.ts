/**
 * The review of a grid batch. A service like `confirm`: the grid draft (`providerQuery.review.ts`)
 * passes the batch as plain data and gets the user's choice back; the app draws the dialog with
 * the shared modal parts (`features/modals/prompts/mutationReview`). The dialog owns neither the draft nor the
 * apply, so closing it discards nothing.
 *
 * `show` resolves `back` when the bridge is not up, so nothing applies with no review.
 *
 * The view lists the changes and the statements apart: a PostgreSQL statement is one
 * change, and a ClickHouse statement is a stage that runs every change of its kind.
 */
import type { PgEditValue, PgPreviewParameter } from '@shared/providers/postgresql/postgresqlEdit';

/**
 * A value as the review shows it: a text, or the keyword NULL or DEFAULT. A
 * MongoDB field that the document does not hold is `absent`.
 */
export type MutationReviewValue = PgEditValue | { kind: 'absent' };

/** One change as the review shows it, in the server's order. */
export interface MutationReviewChange {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  /** The row: its key values as the read showed them, or `New row` for an insert. */
  target: string;
  /**
   * Each changed or new column: its catalog type, so a text shows as a SQL literal, and
   * the value before (null when not known, or an insert) and after.
   */
  cells: {
    column: string;
    type: string;
    before: MutationReviewValue | null;
    after: MutationReviewValue;
    /** A json or jsonb column: the review offers the Document Diff window of the two. */
    json?: true;
    /** A Before the result holds only as the grid shows it: cut, or bytes. */
    beforePreview?: MutationReviewPreview;
  }[];
  /**
   * A delete's row as the loaded result shows it, each column with its value, or `null` when the
   * result does not hold it (cut, or not read). The review lists them, so a delete says what it
   * removes, not only its key. Absent for an update and an insert.
   */
  values?: {
    column: string;
    type: string;
    value: MutationReviewValue | null;
    /** A value the result holds only as the grid shows it. */
    preview?: MutationReviewPreview;
  }[];
}

/**
 * A cell the result holds as the grid shows it, not as a value: the start of a cut value, or
 * bytes that are not UTF-8 as `\x` and their hex. `cut` says the text is only the start.
 */
export interface MutationReviewPreview {
  text: string;
  cut: boolean;
}

/** One statement of the batch, in the order it runs. */
export interface MutationReviewStatement {
  kind: 'update' | 'delete' | 'insert';
  /** The statement as it runs: PostgreSQL's with placeholders, ClickHouse's with its literals. */
  sql: string;
  parameters: PgPreviewParameter[];
  /** The changes it runs: one for PostgreSQL, each change of its kind for a ClickHouse stage. */
  changeCount: number;
}

export interface MutationReviewView {
  /** The table, `schema.name`. */
  relation: string;
  /**
   * The table's columns in its order, with their types: the review's table keeps the grid's
   * column order. Absent when the read held no edit facts.
   */
  columns?: { name: string; type: string }[];
  /** The database of the table. */
  database: string;
  connectionName: string;
  counts: { updates: number; deletes: number; inserts: number };
  changes: MutationReviewChange[];
  statements: MutationReviewStatement[];
  /**
   * When the preview ends, in epoch milliseconds: the dialog then offers a new review. A review
   * with no end (MongoDB's, which the window builds) leaves it out, and shows no "Valid until".
   */
  expiresAt?: number;
  /**
   * The engine of the batch: a SQL value shows as its SQL writes it (`sqlLiteral`), a MongoDB
   * value as its text. The dialog's words follow it (`reviewWords.ts`).
   */
  providerId: string;
  /**
   * The batch runs in one transaction (PostgreSQL). ClickHouse has none: each stage commits on its
   * own, and the review says so.
   */
  transaction: boolean;
  /** ClickHouse: the table holds over 10 GiB, so the review notes the rewrite of parts. */
  largeTable?: true;
  /** ClickHouse: the row policies could not be read, so the review notes the risk. */
  rowPolicyUnread?: true;
}

/**
 * `apply`: run the batch; `again`: the preview ended, review again; `back`: keep the draft;
 * `{ discard }`: drop that change from the draft and review the rest.
 */
export type MutationReviewChoice = 'apply' | 'again' | 'back' | { discard: number };

export interface MutationReviewService {
  /**
   * Show the review and answer the user's choice. The dialog closes on `apply` and `back`. On a
   * `{ discard }` or `again` it stays open, marked as updating, because the caller prepares the
   * batch again and shows it in the same dialog: closing it there would make it vanish for the
   * length of a server round trip and come back.
   */
  show(view: MutationReviewView): Promise<MutationReviewChoice>;
  /**
   * Close a dialog that stayed open after `{ discard }` or `again` when the caller shows nothing
   * more: the draft is empty, the prepare failed, or the draft changed. A no-op otherwise.
   */
  close(): void;
}

let impl: MutationReviewService | null = null;

export const mutationReviewService: MutationReviewService = {
  async show(view) {
    if (impl === null) return 'back';
    return await impl.show(view);
  },
  close() {
    impl?.close();
  }
};

/** Last write wins; the disposer clears the slot only while it still holds this one. */
export function registerMutationReviewService(next: MutationReviewService): () => void {
  impl = next;
  return () => {
    if (impl === next) impl = null;
  };
}

/** Test only: drop the implementation (see `__resetServicesForTest`). */
export function __resetMutationReviewForTest(): void {
  impl = null;
}
