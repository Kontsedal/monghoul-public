/**
 * How the cell editor's date field (`DateInput`) reads and writes its text. The
 * calendar works on an instant; the field holds text. A MongoDB date is ISO 8601 text, the
 * default. A SQL draft's adapter passes a codec of the column's type, so the field keeps
 * PostgreSQL's own text (`sqlDateText.ts`).
 */
export interface DateTextCodec {
  /** The instant the text names, or null: the calendar then opens on today. */
  parse(text: string): Date | null;
  /**
   * The text of an instant the calendar chose. `previous` is the field's text before the pick:
   * a codec may keep a part of it the instant cannot hold, such as a fraction past milliseconds.
   */
  format(instant: Date, previous?: string): string;
  /** The type has a time of day: the calendar shows the clock. */
  withTime: boolean;
  /** The type has a zone: the calendar offers the zone choice; else it reads UTC parts. */
  zoned: boolean;
  /** The field's placeholder; absent: MongoDB's. */
  placeholder?: string;
}

/** MongoDB's date: ISO 8601 text, any instant `Date` reads. */
export const ISO_DATE_TEXT: DateTextCodec = {
  parse(text) {
    const instant = new Date(text);
    return Number.isNaN(instant.getTime()) ? null : instant;
  },
  format: (instant) => instant.toISOString(),
  withTime: true,
  zoned: true
};
