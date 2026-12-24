/** String aggregation expressions. */
import type { MongoSnippet } from '../types';

export const STRING_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$trim',
    operator: '$trim',
    kind: 'expression',
    detail: 'Removes whitespace from both ends of a string',
    documentation: 'Trims leading and trailing whitespace, or the characters given in chars.',
    sortText: 'cxc01_trim',
    insertText: `{"\\$trim": { input: "\\$\${1:field}" }}`
  },
  {
    label: '$ltrim',
    operator: '$ltrim',
    kind: 'expression',
    detail: 'Removes whitespace from the start of a string',
    documentation: 'Trims leading whitespace, or the characters given in chars.',
    sortText: 'cxc02_ltrim',
    insertText: `{"\\$ltrim": { input: "\\$\${1:field}" }}`
  },
  {
    label: '$rtrim',
    operator: '$rtrim',
    kind: 'expression',
    detail: 'Removes whitespace from the end of a string',
    documentation: 'Trims trailing whitespace, or the characters given in chars.',
    sortText: 'cxc03_rtrim',
    insertText: `{"\\$rtrim": { input: "\\$\${1:field}" }}`
  },
  {
    label: '$replaceOne',
    operator: '$replaceOne',
    kind: 'expression',
    detail: 'Replaces the first occurrence of a substring',
    documentation: 'Replaces the first match of find with replacement.',
    sortText: 'cxc04_replaceOne',
    insertText: `{"\\$replaceOne": {
    input: "\\$\${1:field}",
    find: "\${2:old}",
    replacement: "\${3:new}"
  }
}`
  },
  {
    label: '$replaceAll',
    operator: '$replaceAll',
    kind: 'expression',
    detail: 'Replaces every occurrence of a substring',
    documentation: 'Replaces all matches of find with replacement.',
    sortText: 'cxc05_replaceAll',
    insertText: `{"\\$replaceAll": {
    input: "\\$\${1:field}",
    find: "\${2:old}",
    replacement: "\${3:new}"
  }
}`
  },
  {
    label: '$regexFind',
    operator: '$regexFind',
    kind: 'expression',
    detail: 'Returns the first regex match in a string',
    documentation: 'Returns a document with the match, its index, and its capture groups, or null.',
    sortText: 'cxc06_regexFind',
    insertText: `{"\\$regexFind": {
    input: "\\$\${1:field}",
    regex: "\${2:pattern}",
    options: "\${3:i}"
  }
}`
  },
  {
    label: '$regexFindAll',
    operator: '$regexFindAll',
    kind: 'expression',
    detail: 'Returns every regex match in a string',
    documentation: 'Returns an array of match documents, empty when nothing matches.',
    sortText: 'cxc07_regexFindAll',
    insertText: `{"\\$regexFindAll": {
    input: "\\$\${1:field}",
    regex: "\${2:pattern}",
    options: "\${3:i}"
  }
}`
  },
  {
    label: '$strLenCP',
    operator: '$strLenCP',
    kind: 'expression',
    detail: 'Returns the length of a string in code points',
    documentation: 'Counts UTF-8 code points — the length a person would count.',
    sortText: 'cxc08_strLenCP',
    insertText: `{"\\$strLenCP": "\\$\${1:field}"}`
  },
  {
    label: '$strLenBytes',
    operator: '$strLenBytes',
    kind: 'expression',
    detail: 'Returns the length of a string in bytes',
    documentation: 'Counts encoded bytes, which differs from $strLenCP for non-ASCII text.',
    sortText: 'cxc09_strLenBytes',
    insertText: `{"\\$strLenBytes": "\\$\${1:field}"}`
  },
  {
    label: '$substrCP',
    operator: '$substrCP',
    kind: 'expression',
    detail: 'Returns a substring by code-point offset',
    documentation: 'The Unicode-safe substring. Prefer this over the deprecated $substr.',
    sortText: 'cxc10_substrCP',
    insertText: `{"\\$substrCP": ["\\$\${1:field}", \${2:0}, \${3:10}]}`
  },
  {
    label: '$substrBytes',
    operator: '$substrBytes',
    kind: 'expression',
    detail: 'Returns a substring by byte offset',
    documentation: 'Slices by encoded bytes; splitting a multi-byte character raises an error.',
    sortText: 'cxc11_substrBytes',
    insertText: `{"\\$substrBytes": ["\\$\${1:field}", \${2:0}, \${3:10}]}`
  },
  {
    label: '$indexOfCP',
    operator: '$indexOfCP',
    kind: 'expression',
    detail: 'Finds a substring by code-point index',
    documentation: 'Returns the code-point index of the first occurrence, or -1.',
    sortText: 'cxc12_indexOfCP',
    insertText: `{"\\$indexOfCP": ["\\$\${1:field}", "\${2:search}"]}`
  },
  {
    label: '$indexOfBytes',
    operator: '$indexOfBytes',
    kind: 'expression',
    detail: 'Finds a substring by byte index',
    documentation: 'Returns the byte index of the first occurrence, or -1.',
    sortText: 'cxc13_indexOfBytes',
    insertText: `{"\\$indexOfBytes": ["\\$\${1:field}", "\${2:search}"]}`
  },
  {
    label: '$strcasecmp',
    operator: '$strcasecmp',
    kind: 'expression',
    detail: 'Compares two strings ignoring case',
    documentation: 'Returns 1, 0 or -1. Case-insensitive and ASCII-only.',
    sortText: 'cxc14_strcasecmp',
    insertText: `{"\\$strcasecmp": ["\\$\${1:first}", "\\$\${2:second}"]}`
  }
];
