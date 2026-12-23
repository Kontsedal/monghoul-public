/**
 * System variables, available in any aggregation expression through the `$$` prefix.
 */
import type { SystemVariable } from './types';

export const SYSTEM_VARIABLES: SystemVariable[] = [
  {
    name: '$$ROOT',
    detail: 'Current input document',
    documentation:
      'References the root document (the top-level document currently being processed in the pipeline).'
  },
  {
    name: '$$CURRENT',
    detail: 'Current document (alias for $$ROOT)',
    documentation: 'An alias for $$ROOT. References the start of the field path being processed.'
  },
  {
    name: '$$NOW',
    detail: 'Current datetime',
    documentation:
      'Returns the current datetime as an ISODate. Same value throughout a single aggregation pipeline execution.'
  },
  {
    name: '$$REMOVE',
    detail: 'Remove field from output',
    documentation:
      'Evaluates to a missing value. Use in $project/$addFields to conditionally exclude a field.'
  },
  {
    name: '$$CLUSTER_TIME',
    detail: 'Current cluster time',
    documentation:
      'Returns the current timestamp from the oplog. Only available on replica sets and sharded clusters.'
  },
  {
    name: '$$DESCEND',
    detail: '$redact: process sub-documents',
    documentation:
      "Used in $redact. Returns the document with the current level's fields and continues to apply $redact to embedded documents."
  },
  {
    name: '$$PRUNE',
    detail: '$redact: exclude document',
    documentation:
      'Used in $redact. Excludes all fields at the current document/embedded document level.'
  },
  {
    name: '$$SEARCH_META',
    detail: 'Atlas Search metadata for the query',
    documentation:
      'Holds the metadata a preceding $search stage produced — facet counts and the like. Only set when the pipeline began with $search.'
  },
  {
    name: '$$USER_ROLES',
    detail: 'The roles of the authenticated user',
    documentation:
      'An array of the current user’s roles, each with a role and db. Used to build views that filter by who is reading them.'
  },
  {
    name: '$$KEEP',
    detail: '$redact: keep document',
    documentation:
      'Used in $redact. Keeps all fields at the current document/embedded document level.'
  }
];
