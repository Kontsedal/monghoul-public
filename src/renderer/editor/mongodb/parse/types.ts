/**
 * Types for the AST-based MongoDB editor autocomplete system.
 */

import type { DbSchema } from '../types';

type MongoContextType =
  | 'query'
  | 'update'
  | 'aggregation'
  | 'sort'
  | 'insert'
  | 'fieldName'
  /**
   * A `createIndex(keys, …)` KEY SPECIFICATION — a map of field name to direction (`1`, `-1`) or
   * to an index type (`"text"`, `"hashed"`, `"2dsphere"`). No operator is valid in one, but the
   * directions and types are, and classifying the whole call as an options document offered
   * neither.
   */
  | 'indexKeys'
  /**
   * An OPTIONS document whose meaning depends on which key the cursor is under —
   * `findAndModify({ query, update })`, `bulkWrite([{ updateOne: { filter, update } }])`,
   * `createCollection(name, { viewOn, pipeline, validator })`. There is no single family for the
   * whole argument, so the provider routes these by the enclosing key chain.
   */
  | 'options'
  | 'none';

export interface MongoContext {
  type: MongoContextType;
  /** The enclosing method name (find, aggregate, updateOne …) */
  method: string | null;
  /** Which argument of the method call we are in (0-based) */
  argIndex: number;
  /** Current aggregation stage type ($match, $group …) when inside a pipeline */
  currentStageType: string | null;
  /** true when cursor is inside the pipeline array of an aggregate() call */
  inPipeline: boolean;
  /** true when there is at least one unclosed `{` */
  inObject: boolean;
  /** true when there is at least one unclosed `[` */
  inArray: boolean;
  /** Collection name parsed from db.collection("name") if detectable */
  collectionName: string | null;
  /**
   * Is this a DATABASE-level call — `db.aggregate()` rather than any collection's?
   *
   * Separate from `collectionName === null`, which cannot answer it: the shell shorthand
   * `db.orders.aggregate()` names its collection with a member access rather than a
   * `collection('…')` call, so the name comes back null for a call that is plainly on a
   * collection. Reading the split off the name meant `$documents` — legal only without a
   * collection — was offered for the shorthand, and would have hidden 39 stages from it.
   */
  databaseLevel: boolean;
}

export interface QueryAnalysis {
  /** Is cursor inside a utility library expression (_, dayjs, luxon, faker)? */
  insideLibraryCall: boolean;
  context: MongoContext;
  /** Prior completed stages in an aggregate pipeline (null if not in aggregate) */
  priorStages: PriorStage[] | null;
  /** Field name when cursor is inside an enum-propagating operator value */
  operatorValueField: string | null;
  /** User-defined $$ variables in scope */
  userVariables: ExtractedVariable[];
}

export interface StageBodyAnalysis {
  /** Is cursor inside a utility library expression? */
  insideLibraryCall: boolean;
  /** Field name for operator value context (for enum suggestions) */
  operatorValueField: string | null;
  /** User-defined $$ variables in scope */
  userVariables: ExtractedVariable[];
}

interface PriorStage {
  operator: string;
  body: string;
}

export interface StageOutputFields {
  /** Field names produced by this stage */
  fields: string[];
  /** True if this stage completely replaces the document shape (e.g. $group, $project) */
  reshapes: boolean;
  /** True if this stage removes the listed fields instead of adding them (e.g. $unset) */
  removes?: boolean;
}

export interface ExtractedVariable {
  /** Variable name including $$ prefix (e.g. "$$price") */
  name: string;
  /** Where the variable was defined */
  source: '$let' | '$lookup' | '$map' | '$filter' | '$reduce';
  /** Human-readable detail */
  detail: string;
}

export type { DbSchema };
