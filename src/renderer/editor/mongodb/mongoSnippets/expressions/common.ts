/**
 * The aggregation expressions people reach for most, in the order they reach for them.
 *
 * Their `sortText` values (`c01`…`c59`) are a deliberate frequency ordering, not an
 * alphabetical one, and every family file beside this one sorts AFTER them — which is why this
 * list is grouped by usage while the rest of the folder is grouped by family.
 */
import type { MongoSnippet } from '../types';

export const COMMON_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$eq',
    operator: '$eq',
    kind: 'expression',
    detail: 'Compares two values for equality',
    documentation: 'Returns true if values are equal, false otherwise.',
    sortText: 'c01_eq',
    insertText: `{"\\$eq": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$ne',
    operator: '$ne',
    kind: 'expression',
    detail: 'Compares two values for inequality',
    documentation: 'Returns true if values are not equal, false otherwise.',
    sortText: 'c02_ne',
    insertText: `{"\\$ne": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$gt',
    operator: '$gt',
    kind: 'expression',
    detail: 'Compares if first value is greater than second',
    documentation: 'Returns true if first value is greater than second.',
    sortText: 'c03_gt',
    insertText: `{"\\$gt": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$gte',
    operator: '$gte',
    kind: 'expression',
    detail: 'Compares if first value is greater than or equal to second',
    documentation: 'Returns true if first value is greater than or equal to second.',
    sortText: 'c04_gte',
    insertText: `{"\\$gte": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$lt',
    operator: '$lt',
    kind: 'expression',
    detail: 'Compares if first value is less than second',
    documentation: 'Returns true if first value is less than second.',
    sortText: 'c05_lt',
    insertText: `{"\\$lt": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$lte',
    operator: '$lte',
    kind: 'expression',
    detail: 'Compares if first value is less than or equal to second',
    documentation: 'Returns true if first value is less than or equal to second.',
    sortText: 'c06_lte',
    insertText: `{"\\$lte": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$and',
    operator: '$and',
    kind: 'expression',
    detail: 'Returns true only if all expressions evaluate to true',
    documentation:
      'Evaluates one or more expressions and returns true only when all expressions evaluate to true.',
    sortText: 'c07_and',
    insertText: `{"\\$and": [
  {"\\$eq": [\${1:expr1}, "\${2:}"] },
  {"\\$eq": [\${3:expr2}, "\${4:}"] }
]}`
  },
  {
    label: '$or',
    operator: '$or',
    kind: 'expression',
    detail: 'Returns true if any expression evaluates to true',
    documentation: 'Evaluates one or more expressions and returns true if any expression is true.',
    sortText: 'c08_or',
    insertText: `{"\\$or": [
  {"\\$eq": [\${1:expr1}, "\${2:}"] },
  {"\\$eq": [\${3:expr2}, "\${4:}"] }
]}`
  },
  {
    label: '$not',
    operator: '$not',
    kind: 'expression',
    detail: 'Evaluates a boolean expression and returns the opposite result',
    documentation: 'Returns the boolean opposite of its argument expression.',
    sortText: 'c09_not',
    insertText: `{"\\$not": ["\${1:}"]}`
  },
  {
    label: '$cond',
    operator: '$cond',
    kind: 'expression',
    detail: 'Evaluates a boolean expression and returns one of two expressions',
    documentation:
      'A ternary operator. Returns one expression if the condition is true, another if it is false.',
    sortText: 'c10_cond',
    insertText: `{"\\$cond": {
  if: {"\\$eq": [\${1:field}, "\${2:}"] },
  then: "\${3:valueIfTrue}",
  else: "\${4:valueIfFalse}"
}}`
  },
  {
    label: '$multiply',
    operator: '$multiply',
    kind: 'expression',
    detail: 'Multiplies numbers together',
    documentation: 'Multiplies multiple numeric values.',
    sortText: 'c11_multiply',
    insertText: `{"\\$multiply": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$divide',
    operator: '$divide',
    kind: 'expression',
    detail: 'Divides the first number by the second number',
    documentation: 'Performs division of the first expression by the second.',
    sortText: 'c12_divide',
    insertText: `{"\\$divide": [\${1:dividend}, \${2:divisor}]}`
  },
  {
    label: '$add',
    operator: '$add',
    kind: 'expression',
    detail: 'Adds numbers or concatenates strings',
    documentation: 'Adds numbers or concatenates strings. Can add multiple values.',
    sortText: 'c13_add',
    insertText: `{"\\$add": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$subtract',
    operator: '$subtract',
    kind: 'expression',
    detail: 'Subtracts the second number from the first',
    documentation: 'Subtracts the second value from the first.',
    sortText: 'c14_subtract',
    insertText: `{"\\$subtract": [\${1:expr1}, \${2:expr2}]}`
  },
  {
    label: '$toUpper',
    operator: '$toUpper',
    kind: 'expression',
    detail: 'Converts a string to uppercase',
    documentation: 'Converts the string to uppercase.',
    sortText: 'c15_toUpper',
    insertText: `{"\\$toUpper": "\\$\${1:stringField}"}`
  },
  {
    label: '$toLower',
    operator: '$toLower',
    kind: 'expression',
    detail: 'Converts a string to lowercase',
    documentation: 'Converts the string to lowercase.',
    sortText: 'c16_toLower',
    insertText: `{"\\$toLower": "\\$\${1:stringField}"}`
  },
  {
    label: '$substr',
    operator: '$substr',
    kind: 'expression',
    detail: 'Returns a substring of a string',
    documentation: 'Extracts a substring from a string. Syntax: [$string, $start, $length].',
    sortText: 'c17_substr',
    insertText: `{"\\$substr": ["\\$\${1:stringField}", \${2:0}, \${3:5}]}`
  },
  {
    label: '$concat',
    operator: '$concat',
    kind: 'expression',
    detail: 'Concatenates strings together',
    documentation: 'Concatenates multiple strings into one string.',
    sortText: 'c18_concat',
    insertText: `{"\\$concat": ["\\$\${1:field1}", " ", "\\$\${2:field2}"]}`
  },
  {
    label: '$dateToString',
    operator: '$dateToString',
    kind: 'expression',
    detail: 'Formats a date as a string',
    documentation: 'Formats a date value as a string according to a specified format string.',
    sortText: 'c19_dateToString',
    insertText: `{"\\$dateToString": {
  format: "\${1:%Y-%m-%d}",
  date: "\\$\${2:dateField}"
}}`
  },
  {
    label: '$mergeObjects',
    operator: '$mergeObjects',
    kind: 'expression',
    detail: 'Merges multiple documents into one',
    documentation: 'Merges multiple documents into a single document.',
    sortText: 'c20_mergeObjects',
    insertText: `{"\\$mergeObjects": [
  "\\$\${1:doc1}",
  "\\$\${2:doc2}",
  { \${3:newField}: "\${4:}" }
]}`
  },
  {
    label: '$objectToArray',
    operator: '$objectToArray',
    kind: 'expression',
    detail: 'Converts a document to an array of key-value pairs',
    documentation: 'Converts a document to an array of key-value pairs.',
    sortText: 'c21_objectToArray',
    insertText: `{"\\$objectToArray": "\\$\${1:objectField}"}`
  },
  {
    label: '$arrayToObject',
    operator: '$arrayToObject',
    kind: 'expression',
    detail: 'Converts an array of key-value pairs to a document',
    documentation: 'Converts an array of key-value pairs back to a document.',
    sortText: 'c22_arrayToObject',
    insertText: `{"\\$arrayToObject": "\\$\${1:arrayField}"}`
  },
  {
    label: '$size',
    operator: '$size',
    kind: 'expression',
    detail: 'Returns the number of elements in an array',
    documentation: 'Returns the number of items in the array field.',
    sortText: 'c23_size',
    insertText: `{"\\$size": "\\$\${1:arrayField}"}`
  },
  {
    label: '$filter',
    operator: '$filter',
    kind: 'expression',
    detail: 'Filters elements from an array',
    documentation: 'Selects a subset of elements from an array.',
    sortText: 'c24_filter',
    insertText: `{"\\$filter": {
  input: "\\$\${1:arrayField}",
  as: "\${2:item}",
  cond: {"\\$gte": ["\\$\\$\${3:item}", "\${4:}"] }
}}`
  },
  {
    label: '$map',
    operator: '$map',
    kind: 'expression',
    detail: 'Applies an expression to each element in an array',
    documentation: 'Applies an expression to each element in an array and returns a new array.',
    sortText: 'c25_map',
    insertText: `{"\\$map": {
  input: "\\$\${1:arrayField}",
  as: "\${2:item}",
  in: {"\\$add": ["\\$\\$\${3:item}", 1] }
}}`
  },
  {
    label: '$reduce',
    operator: '$reduce',
    kind: 'expression',
    detail: 'Reduces an array to a single value',
    documentation:
      'Applies an accumulator expression to elements in an array and returns a single value.',
    sortText: 'c26_reduce',
    insertText: `{"\\$reduce": {
  input: "\\$\${1:arrayField}",
  initialValue: \${2:0},
  in: {"\\$add": ["\\$\\$value", "\\$\\$this"] }
}}`
  },
  {
    label: '$ifNull',
    operator: '$ifNull',
    kind: 'expression',
    detail: 'Returns a replacement expression if field is null',
    documentation: 'Returns the first expression if not null, otherwise returns the second.',
    sortText: 'c27_ifNull',
    insertText: `{"\\$ifNull": ["\\$\${1:field}", "\${2:}"]}`
  },
  {
    label: '$type',
    operator: '$type',
    kind: 'expression',
    detail: 'Returns the BSON type of a field',
    documentation: 'Returns a string representing the BSON type of the field.',
    sortText: 'c28_type',
    insertText: `{"\\$type": "\\$\${1:field}"}`
  },
  {
    label: '$switch',
    operator: '$switch',
    kind: 'expression',
    detail: 'Evaluates a series of case expressions and returns the matching result',
    documentation:
      'Like a switch/case statement. Evaluates conditions in order and returns the first match.',
    sortText: 'c29_switch',
    insertText: `{"\\$switch": {
  branches: [
    { case: {"\\$eq": ["\${1:}", "\${2:}"]}, then: "\${3:result1}" },
    { case: {"\\$eq": ["\${4:}", "\${5:}"]}, then: "\${6:result2}" }
  ],
  default: "\${7:defaultResult}"
}}`
  },
  {
    label: '$arrayElemAt',
    operator: '$arrayElemAt',
    kind: 'expression',
    detail: 'Returns the element at the specified array index',
    documentation:
      'Returns the element at the specified index in an array. Use -1 for the last element.',
    sortText: 'c30_arrayElemAt',
    insertText: `{"\\$arrayElemAt": ["\\$\${1:arrayField}", \${2:0}]}`
  },
  {
    label: '$concatArrays',
    operator: '$concatArrays',
    kind: 'expression',
    detail: 'Concatenates arrays into a single array',
    documentation: 'Concatenates multiple arrays into one.',
    sortText: 'c31_concatArrays',
    insertText: `{"\\$concatArrays": ["\\$\${1:array1}", "\\$\${2:array2}"]}`
  },
  {
    label: '$split',
    operator: '$split',
    kind: 'expression',
    detail: 'Splits a string into an array of substrings',
    documentation: 'Divides a string into an array of substrings based on a delimiter.',
    sortText: 'c32_split',
    insertText: `{"\\$split": ["\\$\${1:stringField}", "\${2:,}"]}`
  },
  {
    label: '$regexMatch',
    operator: '$regexMatch',
    kind: 'expression',
    detail: 'Tests if a string matches a regex pattern',
    documentation: 'Returns true if the string matches the regular expression pattern.',
    sortText: 'c33_regexMatch',
    insertText: `{"\\$regexMatch": {
  input: "\\$\${1:stringField}",
  regex: "\${2:pattern}",
  options: "\${3:i}"
}}`
  },
  {
    label: '$convert',
    operator: '$convert',
    kind: 'expression',
    detail: 'Converts a value to a specified type',
    documentation:
      'Converts a value to a specified type (double, string, objectId, bool, date, int, long, decimal).',
    sortText: 'c34_convert',
    insertText: `{"\\$convert": {
  input: "\\$\${1:field}",
  to: "\${2:int}",
  onError: "\${3:N/A}"
}}`
  },
  {
    label: '$toString',
    operator: '$toString',
    kind: 'expression',
    detail: 'Converts a value to a string',
    documentation: 'Converts the given expression to a string.',
    sortText: 'c35_toString',
    insertText: `{"\\$toString": "\\$\${1:field}"}`
  },
  {
    label: '$toInt',
    operator: '$toInt',
    kind: 'expression',
    detail: 'Converts a value to an integer',
    documentation: 'Converts the given expression to an integer.',
    sortText: 'c36_toInt',
    insertText: `{"\\$toInt": "\\$\${1:field}"}`
  },
  {
    label: '$toDate',
    operator: '$toDate',
    kind: 'expression',
    detail: 'Converts a value to a date',
    documentation: 'Converts the given expression to a date.',
    sortText: 'c37_toDate',
    insertText: `{"\\$toDate": "\\$\${1:field}"}`
  },
  {
    label: '$dateFromString',
    operator: '$dateFromString',
    kind: 'expression',
    detail: 'Converts a date string to a Date object',
    documentation: 'Parses a date string and returns a Date object.',
    sortText: 'c38_dateFromString',
    insertText: `{"\\$dateFromString": {
  dateString: "\\$\${1:dateStringField}",
  format: "\${2:%Y-%m-%dT%H:%M:%S.%LZ}"
}}`
  },
  {
    label: '$dateToParts',
    operator: '$dateToParts',
    kind: 'expression',
    detail: 'Returns a document with the date parts (year, month, day, etc.)',
    documentation: 'Returns a document with the individual parts of a date.',
    sortText: 'c39_dateToParts',
    insertText: `{"\\$dateToParts": { date: "\\$\${1:dateField}" }}`
  },
  {
    label: '$round',
    operator: '$round',
    kind: 'expression',
    detail: 'Rounds a number to a specified decimal place',
    documentation: 'Rounds a number to a whole number or to a specified decimal place.',
    sortText: 'c40_round',
    insertText: `{"\\$round": ["\\$\${1:numericField}", \${2:2}]}`
  },
  {
    label: '$abs',
    operator: '$abs',
    kind: 'expression',
    detail: 'Returns the absolute value of a number',
    documentation: 'Returns the absolute value of a number.',
    sortText: 'c41_abs',
    insertText: `{"\\$abs": "\\$\${1:numericField}"}`
  },
  {
    label: '$ceil',
    operator: '$ceil',
    kind: 'expression',
    detail: 'Returns the smallest integer greater than or equal to the number',
    documentation: 'Returns the ceiling value of a number.',
    sortText: 'c42_ceil',
    insertText: `{"\\$ceil": "\\$\${1:numericField}"}`
  },
  {
    label: '$floor',
    operator: '$floor',
    kind: 'expression',
    detail: 'Returns the largest integer less than or equal to the number',
    documentation: 'Returns the floor value of a number.',
    sortText: 'c43_floor',
    insertText: `{"\\$floor": "\\$\${1:numericField}"}`
  },
  {
    label: '$isArray',
    operator: '$isArray',
    kind: 'expression',
    detail: 'Determines if the operand is an array',
    documentation: 'Returns true if the operand is an array, false otherwise.',
    sortText: 'c44_isArray',
    insertText: `{"\\$isArray": "\\$\${1:field}"}`
  },
  {
    label: '$isNumber',
    operator: '$isNumber',
    kind: 'expression',
    detail: 'Determines if the operand is a numeric type',
    documentation: 'Returns true if the operand is an integer, decimal, double, or long.',
    sortText: 'c45_isNumber',
    insertText: `{"\\$isNumber": "\\$\${1:field}"}`
  },
  {
    label: '$literal',
    operator: '$literal',
    kind: 'expression',
    detail: 'Returns a value without parsing',
    documentation:
      'Returns a literal value that MongoDB does not interpret as an expression. Useful for values that start with $.',
    sortText: 'c46_literal',
    insertText: `{"\\$literal": "\${1:}"}`
  },
  {
    label: '$slice',
    operator: '$slice',
    kind: 'expression',
    detail: 'Returns a subset of an array',
    documentation:
      'Returns a subset of an array. Can specify starting position and number of elements.',
    sortText: 'c47_slice',
    insertText: `{"\\$slice": ["\\$\${1:arrayField}", \${2:0}, \${3:5}]}`
  },
  {
    label: '$first (array)',
    operator: '$first',
    kind: 'expression',
    detail: 'Returns the first element of an array',
    documentation: 'Returns the first element of an array expression.',
    sortText: 'c48_firstArray',
    insertText: `{"\\$first": "\\$\${1:arrayField}"}`
  },
  {
    label: '$last (array)',
    operator: '$last',
    kind: 'expression',
    detail: 'Returns the last element of an array',
    documentation: 'Returns the last element of an array expression.',
    sortText: 'c49_lastArray',
    insertText: `{"\\$last": "\\$\${1:arrayField}"}`
  },
  {
    label: '$let',
    operator: '$let',
    kind: 'expression',
    detail: 'Defines variables for use within an expression',
    documentation: 'Binds variables for use in a sub-expression and returns the result.',
    sortText: 'c50_let',
    insertText: `{"\\$let": {
  vars: { \${1:varName}: "\\$\${2:field}" },
  in: "\\$\\$\${3:varName}"
}}`
  },
  {
    label: '$setUnion',
    operator: '$setUnion',
    kind: 'expression',
    detail: 'Returns the union of two or more arrays (unique values)',
    documentation: 'Returns a set with elements that appear in any of the input arrays.',
    sortText: 'c51_setUnion',
    insertText: `{"\\$setUnion": ["\\$\${1:array1}", "\\$\${2:array2}"]}`
  },
  {
    label: '$setIntersection',
    operator: '$setIntersection',
    kind: 'expression',
    detail: 'Returns the intersection of two or more arrays',
    documentation: 'Returns a set with elements that appear in all of the input arrays.',
    sortText: 'c52_setIntersection',
    insertText: `{"\\$setIntersection": ["\\$\${1:array1}", "\\$\${2:array2}"]}`
  },
  {
    label: '$dateAdd',
    operator: '$dateAdd',
    kind: 'expression',
    detail: 'Adds a specified time period to a date',
    documentation: 'Increments a Date object by a specified number of time units.',
    sortText: 'c53_dateAdd',
    insertText: `{"\\$dateAdd": {
  startDate: "\\$\${1:dateField}",
  unit: "\${2|year,month,week,day,hour,minute,second,millisecond|}",
  amount: \${3:1}
}}`
  },
  {
    label: '$dateDiff',
    operator: '$dateDiff',
    kind: 'expression',
    detail: 'Returns the difference between two dates',
    documentation:
      'Returns the difference between two dates as a number in the specified time unit.',
    sortText: 'c54_dateDiff',
    insertText: `{"\\$dateDiff": {
  startDate: "\\$\${1:startDateField}",
  endDate: "\\$\${2:endDateField}",
  unit: "\${3|year,month,week,day,hour,minute,second,millisecond|}"
}}`
  },
  {
    label: '$dateSubtract',
    operator: '$dateSubtract',
    kind: 'expression',
    detail: 'Subtracts a specified time period from a date',
    documentation: 'Decrements a Date object by a specified number of time units.',
    sortText: 'c55_dateSubtract',
    insertText: `{"\\$dateSubtract": {
  startDate: "\\$\${1:dateField}",
  unit: "\${2|year,month,week,day,hour,minute,second,millisecond|}",
  amount: \${3:1}
}}`
  },
  {
    label: '$dateTrunc',
    operator: '$dateTrunc',
    kind: 'expression',
    detail: 'Truncates a date to a specified unit',
    documentation: 'Truncates a date to the precision of the specified time unit.',
    sortText: 'c56_dateTrunc',
    insertText: `{"\\$dateTrunc": {
  date: "\\$\${1:dateField}",
  unit: "\${2|year,month,week,day,hour,minute,second|}"
}}`
  },
  {
    label: '$getField',
    operator: '$getField',
    kind: 'expression',
    detail: 'Returns value of a named field',
    documentation:
      'Returns the value of a specified field from a document. Useful for field names containing dots or starting with $.',
    sortText: 'c57_getField',
    insertText: `{"\\$getField": { field: "\${1:fieldName}", input: "\\$\${2:ROOT}" }}`
  },
  {
    label: '$setField',
    operator: '$setField',
    kind: 'expression',
    detail: 'Adds or updates a field in a document',
    documentation:
      'Sets or unsets a field in a document. Useful for field names containing dots or starting with $.',
    sortText: 'c58_setField',
    insertText: `{"\\$setField": { field: "\${1:fieldName}", input: "\\$\\$ROOT", value: "\${2:}" }}`
  },
  {
    label: '$function',
    operator: '$function',
    kind: 'expression',
    detail: 'Custom JavaScript expression',
    documentation:
      'Defines a custom aggregation expression using JavaScript. Use only when built-in operators cannot express the needed logic.',
    sortText: 'c59_function',
    insertText: `{"\\$function": {
  body: "function(\${1:arg1}) { return \${2:arg1}; }",
  args: ["\\$\${3:field}"],
  lang: "js"
}}`
  }
];
