/** The fields an aggregation's earlier stages leave for the stage at the cursor. */
import { extractStageOutputFields } from '../../parse/stageFields';
import type { QueryAnalysis } from '../../parse/types';
import type { DbSchema } from '../../types';

export function priorStageFieldsOf(
  { context: ctx, priorStages }: Pick<QueryAnalysis, 'context' | 'priorStages'>,
  dbSchemas: DbSchema[],
  getFieldPaths: (collectionName: string | null) => string[]
): string[] {
  if (ctx.type !== 'aggregation' || !priorStages || priorStages.length === 0) return [];
  let accumulated = getFieldPaths(ctx.collectionName);
  for (const stage of priorStages) {
    const { fields, reshapes, removes } = extractStageOutputFields(
      stage.operator,
      stage.body,
      dbSchemas,
      // The shape reaching this stage, so `$replaceRoot` and `$replaceWith` resolve.
      accumulated
    );
    if (fields.length === 0 && !reshapes) continue;
    if (removes) {
      accumulated = accumulated.filter(
        (f) => !fields.includes(f) && !fields.some((r) => f.startsWith(`${r}.`))
      );
    } else if (reshapes) {
      accumulated = fields;
    } else {
      const merged = new Set(accumulated);
      for (const f of fields) merged.add(f);
      accumulated = [...merged];
    }
  }
  return accumulated;
}
