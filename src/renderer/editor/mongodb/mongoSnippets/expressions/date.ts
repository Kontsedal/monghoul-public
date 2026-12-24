/** Date-component aggregation expressions. */
import type { MongoSnippet } from '../types';

export const DATE_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$year',
    operator: '$year',
    kind: 'expression',
    detail: 'Returns the year of a date',
    documentation: 'Extracts the four-digit year, optionally in a given timezone.',
    sortText: 'cxd01_year',
    insertText: `{"\\$year": "\\$\${1:dateField}"}`
  },
  {
    label: '$month',
    operator: '$month',
    kind: 'expression',
    detail: 'Returns the month of a date (1-12)',
    documentation: 'Extracts the month, optionally in a given timezone.',
    sortText: 'cxd02_month',
    insertText: `{"\\$month": "\\$\${1:dateField}"}`
  },
  {
    label: '$dayOfMonth',
    operator: '$dayOfMonth',
    kind: 'expression',
    detail: 'Returns the day of the month (1-31)',
    documentation: 'Extracts the day of the month, optionally in a given timezone.',
    sortText: 'cxd03_dayOfMonth',
    insertText: `{"\\$dayOfMonth": "\\$\${1:dateField}"}`
  },
  {
    label: '$dayOfWeek',
    operator: '$dayOfWeek',
    kind: 'expression',
    detail: 'Returns the day of the week (1=Sunday)',
    documentation: 'Extracts the weekday as 1 through 7, starting on Sunday.',
    sortText: 'cxd04_dayOfWeek',
    insertText: `{"\\$dayOfWeek": "\\$\${1:dateField}"}`
  },
  {
    label: '$dayOfYear',
    operator: '$dayOfYear',
    kind: 'expression',
    detail: 'Returns the day of the year (1-366)',
    documentation: 'Extracts the ordinal day within the year.',
    sortText: 'cxd05_dayOfYear',
    insertText: `{"\\$dayOfYear": "\\$\${1:dateField}"}`
  },
  {
    label: '$hour',
    operator: '$hour',
    kind: 'expression',
    detail: 'Returns the hour of a date (0-23)',
    documentation: 'Extracts the hour, optionally in a given timezone.',
    sortText: 'cxd06_hour',
    insertText: `{"\\$hour": "\\$\${1:dateField}"}`
  },
  {
    label: '$minute',
    operator: '$minute',
    kind: 'expression',
    detail: 'Returns the minute of a date (0-59)',
    documentation: 'Extracts the minute, optionally in a given timezone.',
    sortText: 'cxd07_minute',
    insertText: `{"\\$minute": "\\$\${1:dateField}"}`
  },
  {
    label: '$second',
    operator: '$second',
    kind: 'expression',
    detail: 'Returns the second of a date (0-60)',
    documentation: 'Extracts the second; 60 is possible for a leap second.',
    sortText: 'cxd08_second',
    insertText: `{"\\$second": "\\$\${1:dateField}"}`
  },
  {
    label: '$millisecond',
    operator: '$millisecond',
    kind: 'expression',
    detail: 'Returns the milliseconds of a date (0-999)',
    documentation: 'Extracts the millisecond part of a date.',
    sortText: 'cxd09_millisecond',
    insertText: `{"\\$millisecond": "\\$\${1:dateField}"}`
  },
  {
    label: '$week',
    operator: '$week',
    kind: 'expression',
    detail: 'Returns the week of the year (0-53)',
    documentation: 'Weeks begin on Sunday; days before the first Sunday are week 0.',
    sortText: 'cxd10_week',
    insertText: `{"\\$week": "\\$\${1:dateField}"}`
  },
  {
    label: '$isoWeek',
    operator: '$isoWeek',
    kind: 'expression',
    detail: 'Returns the ISO 8601 week number (1-53)',
    documentation: 'ISO weeks begin on Monday and week 1 contains the first Thursday.',
    sortText: 'cxd11_isoWeek',
    insertText: `{"\\$isoWeek": "\\$\${1:dateField}"}`
  },
  {
    label: '$isoWeekYear',
    operator: '$isoWeekYear',
    kind: 'expression',
    detail: 'Returns the ISO 8601 week-numbering year',
    documentation: 'Differs from $year around New Year, which is the reason to use it.',
    sortText: 'cxd12_isoWeekYear',
    insertText: `{"\\$isoWeekYear": "\\$\${1:dateField}"}`
  },
  {
    label: '$isoDayOfWeek',
    operator: '$isoDayOfWeek',
    kind: 'expression',
    detail: 'Returns the ISO weekday (1=Monday)',
    documentation: 'Extracts the weekday as 1 through 7, starting on Monday.',
    sortText: 'cxd13_isoDayOfWeek',
    insertText: `{"\\$isoDayOfWeek": "\\$\${1:dateField}"}`
  },
  {
    label: '$dateFromParts',
    operator: '$dateFromParts',
    kind: 'expression',
    detail: 'Builds a date from its components',
    documentation: 'Constructs a date from year/month/day parts, or from ISO week-date parts.',
    sortText: 'cxd14_dateFromParts',
    insertText: `{"\\$dateFromParts": {
    year: \${1:2026},
    month: \${2:1},
    day: \${3:1},
    timezone: "\${4:UTC}"
  }
}`
  }
];
