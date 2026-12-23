/** What a result menu opened on, captured when it opened. */

/** What a result menu opens on. */
export type ResultTargetKind =
  /** A table cell. */
  | 'cell'
  /** A table row's number. */
  | 'row'
  /** A tree field. */
  | 'field'
  /** A tree document. */
  | 'document'
  /** A field of the table's expanded value. */
  | 'node'
  /** Several selected documents. */
  | 'bulk'
  /** The result itself: the table's empty places. */
  | 'background';

/** The row a menu opened on. */
export interface ResultRowRef {
  /** The document's position in the result. */
  readonly index: number;
  readonly document: Record<string, unknown>;
  /** The document's `_id` key; undefined when it has none. */
  readonly idKey: string | undefined;
}

/** The field a menu opened on. */
export interface ResultFieldRef {
  /** The field's path inside the document, as the view spells it (`meta.tier`, `items.[2].sku`). */
  readonly path: string;
  /** The path the inline editor takes (`doc[3].meta.tier`, `.meta.tier`). */
  readonly editPath: string;
  /** The field's key: the column, the tree key, the last segment. */
  readonly key: string;
  readonly value: unknown;
  /** An object or an array: Edit Field in New Tab instead of Edit Value. */
  readonly complex: boolean;
}

export interface ResultMenuTarget {
  readonly kind: ResultTargetKind;
  /** The result's generation when the menu opened. */
  readonly generation: string;
  readonly row?: ResultRowRef;
  readonly field?: ResultFieldRef;
  /** A bulk target's documents, as they were when the menu opened. */
  readonly documents?: readonly Record<string, unknown>[];
}
