/** The cursor of the query editor as its completion phases read it. */
import type { monaco } from '@renderer/editor/monacoSetup';
import type { StringContext } from '../../parse/documentScan';
import type { MongoContext } from '../../parse/types';
import type { OperatorMatch } from '../completionHelpers';
import type { ResolvedPosition } from '../resolvePosition';

export interface QueryCursor {
  model: monaco.editor.ITextModel;
  position: monaco.Position;
  lineContent: string;
  /** The cursor's line up to the cursor. */
  textUntilPosition: string;
  /** The source up to the cursor. */
  fullText: string;
  ctx: MongoContext;
  stringCtx: StringContext;
  operatorMatch: OperatorMatch;
  /** What is valid here, shared with the stage editor. */
  resolved: ResolvedPosition;
}

export type Suggestions = monaco.languages.CompletionItem[];
