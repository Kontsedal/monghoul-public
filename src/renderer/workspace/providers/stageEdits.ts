/**
 * The Stage edits setting of a connection. PostgreSQL, SQLite and Redis may turn it off (absent is
 * on; only off is stored); ClickHouse always stages, because its edits are mutations with no
 * transaction. MongoDB may turn it on (absent is off, `mongoStagesEdits`). With it off, each saved
 * edit is staged and applied at once through the same checks as Apply; while a draft holds changes,
 * new edits stage into it, so the grid never mixes written and pending edits.
 */

/** The connection form's words of the setting, which every engine's form shows. */
export const STAGE_EDITS_LABEL = 'Stage edits and write them on Apply';
export const STAGE_EDITS_DESCRIPTION =
  'With it off, each edit is written when you save it. Write Protection still asks first.';
/** MongoDB's form: the default is off, so the line says what turning it on does. */
export const STAGE_EDITS_MONGO_DESCRIPTION =
  'With it on, edits and deletes of a result wait for Apply.';
/** ClickHouse's form: the box is on and off-limits, and says why. */
export const STAGE_EDITS_ALWAYS_DESCRIPTION =
  'ClickHouse writes a change as a mutation with no transaction, so grid edits always wait for Apply.';

/**
 * Whether a profile's edits stage, from its safe view (`providerProfiles.get`). A view that is not
 * read yet, or failed, stages: the safe side. A ClickHouse view stages always.
 */
export function stagesEdits(
  view: { providerId: string; config?: object } | null | undefined
): boolean {
  if (!view || view.providerId === 'clickhouse' || !view.config) return true;
  return (view.config as { stageEdits?: boolean }).stageEdits !== false;
}

/** Whether a MongoDB profile's result edits stage: the setting is on. Absent is off. */
export function mongoStagesEdits(profile: { stageEdits?: boolean } | null | undefined): boolean {
  return profile?.stageEdits === true;
}
