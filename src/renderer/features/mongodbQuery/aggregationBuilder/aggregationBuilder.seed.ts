/** The first content of the builder: which of the saved stages and the tab's code it starts from. */
import type { Signal } from '@kontsedal/olas-core';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { BuilderStage } from '@shared/types';
import type { KeptCode, PipelineStage } from './codegen/pipelineCodegen';
import {
  describesSamePipeline,
  generatePipelineCode,
  keptCodeOf,
  parsePipelineCode,
  sameCodeText
} from './codegen/pipelineCodegen';

/** The values the builder was opened with. */
export interface SeedInputs {
  savedStages: BuilderStage[] | undefined;
  savedCollectionName: string | undefined;
  defaultCollection: string | undefined;
  code: string;
  dbSchemas: DbSchema[];
}

/** The builder's own state, which the seed fills. */
export interface SeededState {
  collectionName: Signal<string>;
  stages: Signal<PipelineStage[]>;
  keptCode: Signal<KeptCode | undefined>;
  unreadableCode: Signal<string | null>;
}

/**
 * Seed from persisted stages while they still match the code, else parsed code, a named
 * collection, or a default. True when the saved state was restored unchanged.
 */
export async function applySeed(inputs: SeedInputs, state: SeededState): Promise<boolean> {
  const { savedStages, savedCollectionName, defaultCollection, code, dbSchemas } = inputs;
  const { collectionName, stages, keptCode, unreadableCode } = state;

  let parsed: Awaited<ReturnType<typeof parsePipelineCode>> | undefined;

  if (savedStages && savedStages.length > 0) {
    const savedName = savedCollectionName || defaultCollection || '';
    const saved = savedStages as PipelineStage[];
    // The code is usually still what these stages generated, so that is checked first and
    // synchronously: parsing loads the formatter, which delayed every restored builder.
    const kept = code.trim() ? keptCodeOf(code) : undefined;
    const stillTheirCode =
      !code.trim() || sameCodeText(generatePipelineCode(savedName, saved, kept), code);
    if (!stillTheirCode) {
      parsed = await parsePipelineCode(code);
    }
    const codeIsNewer =
      !stillTheirCode && !!parsed && !(await describesSamePipeline(savedName, saved, parsed));
    if (!codeIsNewer) {
      collectionName.set(savedName);
      stages.set(saved);
      keptCode.set(stillTheirCode ? kept : parsed?.kept);
      if (!stillTheirCode && !parsed) unreadableCode.set(code);
      // A name taken from the default collection is not saved yet.
      return savedName === (savedCollectionName || '');
    }
  }

  if (parsed === undefined) parsed = await parsePipelineCode(code);
  if (parsed) {
    collectionName.set(parsed.collectionName);
    stages.set(parsed.stages);
    keptCode.set(parsed.kept);
    return false;
  }

  if (code.trim()) {
    unreadableCode.set(code);
    const collMatch = code.match(
      /db\.(?:collection\(\s*['"]([^'"]+)['"]\s*\)|getCollection\(\s*['"]([^'"]+)['"]\s*\)|([a-zA-Z_]\w*))\s*\./
    );
    if (collMatch) {
      collectionName.set(collMatch[1] || collMatch[2] || collMatch[3] || '');
      return false;
    }
  }

  if (defaultCollection) {
    collectionName.set(defaultCollection);
  } else if (dbSchemas.length > 0) {
    collectionName.set(dbSchemas[0]!.collectionName);
  }
  return false;
}
