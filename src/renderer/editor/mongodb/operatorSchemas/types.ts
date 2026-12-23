/**
 * The name of a field that matches ANY key the user writes.
 *
 * `dynamicKeys` covers a map that sits under a NAMED key — `$fill.output.<field>`. It cannot
 * describe an operator whose whole body is such a map, because there is no named key to hang it
 * on: `$bit` is `{ <field>: { and | or | xor } }` and the user's field name is the first segment.
 * A field called this matches that segment, and `operatorFieldsAt` never returns one, so it
 * descends without ever being offered as a key.
 */
export const WILDCARD_KEY = '*';

/** One key inside an operator's body. */
export interface OperatorField {
  /** The key, as it is written in the document. `WILDCARD_KEY` matches whatever the user wrote. */
  name: string;
  /** A short type hint, shown to the right of the name in the completion list. */
  detail: string;
  documentation: string;
  /** Omitting it is an error, so these sort first and are marked in the list. */
  required?: boolean;
  /**
   * The keys of the document(s) inside this key's value.
   *
   * Two operators need it and a flat table could not express either: `$switch.branches` is an
   * ARRAY of `{ case, then }`, and `$fill.output` is a map of user-named fields to
   * `{ value | method }`. Both were offering nothing at the level that matters.
   */
  fields?: OperatorField[];
  /**
   * The value is a map whose keys the USER names, so `fields` describes what sits one level
   * below a key this table cannot know — `$fill.output.<fieldName>.method`.
   */
  dynamicKeys?: boolean;
  /**
   * The value is a document with NO keys of its own — `$collStats`'s `count: {}`.
   *
   * Distinct from having no `fields` at all, which means "this table does not describe the inside
   * of this value" and correctly falls through to the expression family. An empty document is
   * DESCRIBED, and what it is described as taking is nothing: `{ $collStats: { count: { | } } }`
   * offered all 167 expressions in a slot whose documented prototype is `{}`.
   */
  emptyDocument?: boolean;
  /**
   * The value's keys are another operator's body, resolved BY NAME at lookup time.
   *
   * For unbounded nesting: a JSON Schema contains JSON Schemas (`sameAs: '$jsonSchema'`), and an
   * Atlas Search `compound.must` contains search clauses which may themselves be compounds. The
   * alternatives are to pre-build a fixed depth and stop answering below it, or to write a
   * self-referential `fields` and make every consumer that walks the tree recurse forever. A name
   * resolves lazily and does neither.
   */
  sameAs?: string;
}
