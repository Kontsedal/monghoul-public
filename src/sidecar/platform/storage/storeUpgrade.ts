/**
 * One startup run over the open store: the backup, the pending stages, then retention.
 *
 * The `AppDatabase` constructor calls it after `prepareStore` chose the store and the connection
 * is open, and the tests call it in-process with their own stage lists.
 */
import type { Database } from 'bun:sqlite';
import type { ReportProgress } from '../hostLines';
import { pendingStages, runStages } from './migrationLedger';
import type { MigrationStage } from './stages/stage';
import { prepareBackup, pruneBackups, removeLeftoverBackups } from './storeBackup';
import type { StorePlan } from './storeStartup';

export interface UpgradeOptions {
  stages: readonly MigrationStage[];
  appVersion: string;
  dataDir: string;
  plan: StorePlan;
  now?: () => Date;
  /** Called before the backup and before each pending stage. */
  onProgress?: ReportProgress;
}

/**
 * Applies the pending stages and returns their IDs. Every run with a pending stage has a restore
 * point before its first stage. A first launch from `monghoul.db` has one: the v1 file, which it
 * never writes, and the plan names it. Any other run writes or reuses a backup first: a
 * v2 store, and a v2 file with no ledger and no `monghoul.db` beside it, which the stages change
 * in place. A backup that cannot be written stops the run before any stage. A fresh install has
 * no pending stage. Retention runs only after every pending stage committed, so a run that stops
 * deletes nothing.
 */
export function upgradeStore(sqlite: Database, options: UpgradeOptions): string[] {
  const { plan } = options;
  const now = options.now ?? (() => new Date());
  removeLeftoverBackups(options.dataDir);
  const upgrade = plan.backupFile === null && pendingStages(sqlite, options.stages).length > 0;
  const backupFile = upgrade
    ? prepareBackup(sqlite, options.dataDir, { now, onProgress: options.onProgress })
    : plan.backupFile;
  const applied = runStages(sqlite, {
    stages: options.stages,
    appVersion: options.appVersion,
    detectedFormat: plan.detectedFormat,
    backupFile,
    runDetails: plan.runDetails,
    now: () => now().getTime(),
    onProgress: options.onProgress
  });
  if (upgrade) pruneBackups(options.dataDir, backupFile);
  return applied;
}
