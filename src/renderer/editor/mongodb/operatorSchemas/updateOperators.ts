import { type OperatorField, WILDCARD_KEY } from './types';

/**
 * The option KEYS inside an update operator's body.
 *
 * Only `$bit` has any: every other update operator takes a value, a field map of values, or the
 * array modifiers — and the modifiers are `$`-prefixed operators, so they come from the snippet
 * lists rather than from here.
 *
 * `$bit` is `{ $bit: { <field>: { and: <int> } } }`, so the first segment is a name the user chose
 * and the three bitwise operations sit under it. That is what `WILDCARD_KEY` is for: the whole
 * body is the map, with no named key to hang a `dynamicKeys` field on.
 */
export const UPDATE_OPERATOR_SCHEMAS: Record<string, OperatorField[]> = {
  /**
   * `$currentDate`'s object form, `{ <field>: { $type: "date" | "timestamp" } }`.
   *
   * The VALUE set is wired (`$currentDate.$type` owns `date`/`timestamp`), and this offers the
   * KEY, so the two values are reachable without knowing to type `$type`. A rule that answers the
   * second half of a question and not the first is invisible: the position simply looks like it
   * has no completions.
   */
  $currentDate: [
    {
      name: WILDCARD_KEY,
      detail: 'document',
      documentation: 'The field to set to the current date.',
      fields: [
        {
          name: '$type',
          detail: 'string',
          documentation: '"date" (the default) or "timestamp".',
          required: true
        }
      ]
    }
  ],
  $bit: [
    {
      name: WILDCARD_KEY,
      detail: 'document',
      documentation: 'The field whose integer value is updated bitwise.',
      fields: [
        {
          name: 'and',
          detail: 'int | long',
          documentation: 'Bitwise AND of the stored value and this operand.'
        },
        {
          name: 'or',
          detail: 'int | long',
          documentation: 'Bitwise OR of the stored value and this operand.'
        },
        {
          name: 'xor',
          detail: 'int | long',
          documentation: 'Bitwise XOR of the stored value and this operand.'
        }
      ]
    }
  ]
};
