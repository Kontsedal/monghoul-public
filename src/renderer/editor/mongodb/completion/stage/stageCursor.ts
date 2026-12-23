/** The cursor of a stage editor as its completion phases read it. */
import type { monaco } from '@renderer/editor/monacoSetup';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { StringContext } from '../../parse/documentScan';
import type { ExtractedVariable } from '../../parse/types';
import type { OperatorMatch } from '../completionHelpers';
import type { ResolvedPosition } from '../resolvePosition';

export interface StageEditorContext {
  stageOperator: string;
  fieldPaths: string[];
  enumValues: Map<string, string[]>;
  indexedFields?: Set<string>;
  indexes?: { name: string; keys: Record<string, number> }[];
  collectionNames?: string[];
  /** The collection the pipeline runs on. */
  collectionName?: string | null;
  /** The Database Map's relationships, already cut to the ones that hold at this stage. */
  relationshipHints?: readonly RelationshipHint[];
}

export interface StageCursor {
  model: monaco.editor.ITextModel;
  position: monaco.Position;
  lineContent: string;
  /** The cursor's line up to the cursor. */
  textUntilPosition: string;
  /** The stage body up to the cursor. */
  fullText: string;
  ctx: StageEditorContext;
  /** What the parse of the body found: its variables, and the field whose value holds the cursor. */
  stageAnalysis: { userVariables: ExtractedVariable[]; operatorValueField: string | null };
  stringCtx: StringContext;
  operatorMatch: OperatorMatch;
  /** What is valid here, shared with the query editor. */
  resolved: ResolvedPosition;
  /** Whether the cursor stands right after a key's `:`. */
  isValuePosition: boolean;
}

export type Suggestions = monaco.languages.CompletionItem[];
