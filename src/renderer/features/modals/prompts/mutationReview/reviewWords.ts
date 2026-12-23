/**
 * The words of the review dialog that differ by engine, so one dialog serves every engine. A SQL
 * engine changes rows with SQL statements; MongoDB changes documents with code. An engine that
 * writes with no transaction names what that means in a warning box.
 */

/** ClickHouse has no transactions: the box's title. */
const NO_TRANSACTION_TEXT = 'ClickHouse has no transactions';

/** What that means for the user: the box's first line. */
const STAGES_COMMIT_TEXT =
  'The stages commit one by one: if a later stage fails, the earlier stages stay applied.';

/** How Monghoul finds what was applied: folded under the box. */
const CHECK_TEXT =
  'A read checks the rows before the first stage, and a read after the last stage finds which changes were applied.';

/** ClickHouse locks no row: the check before the first stage cannot close this race. */
const ROW_RACE_REVIEW_TEXT =
  'ClickHouse cannot lock rows. A row with the same key that another session adds after the check is changed too.';

/** MongoDB writes each change with its own statement: the box's title. */
const MONGO_NO_TRANSACTION_TEXT = 'MongoDB writes each change on its own';
/** What that means for the user: the box's first line. */
const MONGO_COMMIT_TEXT = 'Changes before a failure stay written.';
/** How Monghoul checks a document: folded under the box. */
const MONGO_CHECK_TEXT =
  'Each update names the old values. A document that another client changed is not written.';

export interface ReviewWords {
  /** What a change changes: `row` or `document`, and its plural. */
  item: string;
  items: string;
  /** The table's first column, which names the changed item. */
  itemHeading: string;
  /** What the batch is written in: `SQL` or `Code`. */
  code: string;
  /** One unit of the batch with no transaction: a ClickHouse `stage`, a MongoDB `statement`. */
  unit: string;
  units: string;
  /** The warning box of an engine with no transaction. */
  noTransaction: { title: string; first: string; check: string; race?: string };
}

const SQL_WORDS: ReviewWords = {
  item: 'row',
  items: 'rows',
  itemHeading: 'Row',
  code: 'SQL',
  unit: 'stage',
  units: 'stages',
  noTransaction: {
    title: NO_TRANSACTION_TEXT,
    first: STAGES_COMMIT_TEXT,
    check: CHECK_TEXT,
    race: ROW_RACE_REVIEW_TEXT
  }
};

const MONGO_WORDS: ReviewWords = {
  item: 'document',
  items: 'documents',
  itemHeading: 'Document',
  code: 'Code',
  unit: 'statement',
  units: 'statements',
  noTransaction: {
    title: MONGO_NO_TRANSACTION_TEXT,
    first: MONGO_COMMIT_TEXT,
    check: MONGO_CHECK_TEXT
  }
};

export function reviewWords(providerId: string): ReviewWords {
  return providerId === 'mongodb' ? MONGO_WORDS : SQL_WORDS;
}
