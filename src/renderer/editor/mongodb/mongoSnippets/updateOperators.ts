/** Update operators — the ones valid in the update argument of `updateOne` and friends. */
import type { MongoSnippet } from './types';

export const UPDATE_OPERATORS: MongoSnippet[] = [
  {
    label: '$set',
    operator: '$set',
    kind: 'operator',
    detail: 'Sets the value of a field in a document',
    documentation: 'Sets the value of a field. If the field does not exist, it will be created.',
    sortText: 'e01_set',
    insertText: `{"\\$set": { "\${1:field}": "\${2:}" }}`
  },
  {
    label: '$unset',
    operator: '$unset',
    kind: 'operator',
    detail: 'Removes the specified field from a document',
    documentation:
      'Deletes a particular field. Value can be any boolean expression (typically "" or 1).',
    sortText: 'e02_unset',
    insertText: `{"\\$unset": { "\${1:field}": "" }}`
  },
  {
    label: '$inc',
    operator: '$inc',
    kind: 'operator',
    detail: 'Increments the value of a field by a specified amount',
    documentation:
      'Increments a field by a specified value. Creates the field if it does not exist.',
    sortText: 'e03_inc',
    insertText: `{"\\$inc": { "\${1:field}": \${2:1} }}`
  },
  {
    label: '$mul',
    operator: '$mul',
    kind: 'operator',
    detail: 'Multiplies the value of a field by a specified amount',
    documentation: 'Multiplies the value of a field by a number.',
    sortText: 'e04_mul',
    insertText: `{"\\$mul": { "\${1:field}": \${2:2} }}`
  },
  {
    label: '$rename',
    operator: '$rename',
    kind: 'operator',
    detail: 'Renames a field',
    documentation: 'Renames a field to a new name.',
    sortText: 'e05_rename',
    insertText: `{"\\$rename": { "\${1:oldName}": "\${2:newName}" }}`
  },
  {
    label: '$min',
    operator: '$min',
    kind: 'operator',
    detail: 'Updates the field if specified value is less than existing value',
    documentation: 'Only updates if the specified value is less than the existing field value.',
    sortText: 'e06_min',
    insertText: `{"\\$min": { "\${1:field}": "\${2:}" }}`
  },
  {
    label: '$max',
    operator: '$max',
    kind: 'operator',
    detail: 'Updates the field if specified value is greater than existing value',
    documentation: 'Only updates if the specified value is greater than the existing field value.',
    sortText: 'e07_max',
    insertText: `{"\\$max": { "\${1:field}": "\${2:}" }}`
  },
  {
    label: '$currentDate',
    operator: '$currentDate',
    kind: 'operator',
    detail: 'Sets the value of a field to the current date',
    documentation: 'Sets the value of a field to the current date as a Date or Timestamp.',
    sortText: 'e08_currentDate',
    insertText: `{"\\$currentDate": { "\${1:field}": true }}`
  },
  {
    label: '$push',
    operator: '$push',
    kind: 'operator',
    detail: 'Appends a value to an array',
    documentation: 'Appends a specified value to an array field.',
    sortText: 'e09_push',
    insertText: `{"\\$push": { "\${1:arrayField}": "\${2:}" }}`
  },
  {
    label: '$push ($each)',
    operator: '$push',
    kind: 'operator',
    detail: 'Appends multiple values to an array with modifiers',
    documentation: 'Appends multiple values to an array. Use with $each, $slice, $sort, $position.',
    sortText: 'e09b_push_each',
    insertText: `{"\\$push": {
  "\${1:arrayField}": {"\\$each": ["\${2:}", "\${3:}"],"\\$sort": { "\${4:field}": 1 },"\\$slice": \${5:-10}
  }
}}`
  },
  {
    label: '$pop',
    operator: '$pop',
    kind: 'operator',
    detail: 'Removes the first or last element of an array',
    documentation: 'Removes the first (-1) or last (1) element of an array.',
    sortText: 'e10_pop',
    insertText: `{"\\$pop": { "\${1:arrayField}": \${2:1} }}`
  },
  {
    label: '$pull',
    operator: '$pull',
    kind: 'operator',
    detail: 'Removes all matching values from an array',
    documentation: 'Removes all array elements that match a specified query.',
    sortText: 'e11_pull',
    insertText: `{"\\$pull": { "\${1:arrayField}": "\${2:}" }}`
  },
  {
    label: '$pullAll',
    operator: '$pullAll',
    kind: 'operator',
    detail: 'Removes all specified values from an array',
    documentation: 'Removes all instances of the specified values from an array.',
    sortText: 'e12_pullAll',
    insertText: `{"\\$pullAll": { "\${1:arrayField}": ["\${2:}", "\${3:}"] }}`
  },
  {
    label: '$addToSet',
    operator: '$addToSet',
    kind: 'operator',
    detail: 'Adds elements to an array only if they do not already exist',
    documentation: 'Adds a value to an array unless the value is already present (set semantics).',
    sortText: 'e13_addToSet',
    insertText: `{"\\$addToSet": { "\${1:arrayField}": "\${2:}" }}`
  },
  {
    label: '$bit',
    operator: '$bit',
    kind: 'operator',
    detail: 'Performs bitwise update operations on integer values',
    documentation: 'Performs bitwise AND, OR, and XOR updates on integer values.',
    sortText: 'e14_bit',
    insertText: `{"\\$bit": { "\${1:field}": { "\${2:and}": \${3:5} } }}`
  }
];
