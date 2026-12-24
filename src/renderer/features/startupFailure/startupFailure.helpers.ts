/**
 * The text of the startup failure screen: the reason startup stopped, and the restore steps with
 * the names filled in.
 *
 * The steps are chosen by `backupFile` first:
 *
 * - `monghoul.db`: a first launch. The 1.x file is the backup, and the v2 file can go.
 * - `backups/<name>` from a 2.x version: copy the backup over `monghoul-v2.db`.
 * - `backups/<name>` from a 1.x version or `unknown`: the v2 file was a 1.x store with no
 *   `monghoul.db` beside it, so it is the only copy. It stays, and 1.x needs the backup as
 *   `monghoul.db`, the only file 1.x opens.
 *
 * A file name in a step is in backticks; the view shows it as code. A failed stage rolled back, so
 * the store is safe without a restore: the steps are for going back to the version that wrote the
 * backup.
 */
import {
  MIGRATION_TIMEOUT,
  SIDECAR_STOPPED,
  STARTUP_TIMEOUT,
  type StartupFailure
} from '@renderer/platform/bridge';

/** The last 1.x release; 1.x is frozen there. */
const LAST_V1 = '1.14.1';
const V2 = '`monghoul-v2.db`';

const EXITED_MESSAGE =
  "Monghoul's background service stopped while starting. The log in the data folder has the details.";
const TIMEOUT_MESSAGE =
  "Monghoul's background service did not start within 20 seconds. The log in the data folder has the details.";
const STOPPED_MESSAGE =
  "Monghoul's background service stopped while the app was open. The log in the data folder has the details.";
const MIGRATION_TIMEOUT_MESSAGE =
  'The data upgrade did not finish within 10 minutes. The log in the data folder has the details.';

export interface RestoreSteps {
  lead: string;
  steps: string[];
  /** The work a restore leaves out, for a store a later version upgraded. */
  leftOut: string | null;
}

export interface StartupFailureText {
  title: string;
  message: string;
  /** What happened to the data, when the code says. */
  note: string | null;
  dataDir: string | null;
  backupFile: string | null;
  /** "Start again" is a fix of its own when the failed step rolled back. */
  retry: string | null;
  restore: RestoreSteps | null;
}

const BACKUP_NAME =
  /^backups\/monghoul-v2\.(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{5}Z\.from-(.+)\.db$/;

interface BackupName {
  /** The UTC time in the name, as `2026-10-07 12:00 UTC`. */
  time: string;
  /** The version the backup returns to, as the run wrote it. */
  version: string;
}

function parseBackup(backupFile: string): BackupName | null {
  const match = BACKUP_NAME.exec(backupFile);
  if (!match) return null;
  const [, year, month, day, hour, minute, version = 'unknown'] = match;
  return { time: `${year}-${month}-${day} ${hour}:${minute} UTC`, version };
}

/** A 2.x or later version. `unknown` and 1.x are not; nor is a value that does not parse. */
function isV2(version: string): boolean {
  const major = /^(\d+)\./.exec(version)?.[1];
  return major !== undefined && Number(major) >= 2;
}

/** The timestamp form for the name a store moved aside gets. */
function stamp(now: Date): string {
  return now.toISOString().replace(/[-:.]/g, '');
}

const QUIT = 'Quit Monghoul.';
const KEEP_V1 =
  'Do not change `monghoul.db`, `monghoul.db-wal` or `monghoul.db-shm`. They hold your 1.x data.';

/** The steps after a failed run, back to the version the backup returns to. */
function goBack(backupFile: string): RestoreSteps {
  if (backupFile === 'monghoul.db') {
    return {
      lead: 'To go back to Monghoul 1.x:',
      steps: [
        QUIT,
        `In the data folder, delete ${V2}, \`monghoul-v2.db-wal\` and \`monghoul-v2.db-shm\`.`,
        KEEP_V1,
        `Install Monghoul ${LAST_V1} and start it.`
      ],
      leftOut: null
    };
  }
  const backup = parseBackup(backupFile);
  if (backup !== null && isV2(backup.version)) {
    return {
      lead: `To go back to Monghoul ${backup.version}:`,
      steps: [
        QUIT,
        'In the data folder, delete `monghoul-v2.db-wal` and `monghoul-v2.db-shm`.',
        `Copy \`${backupFile}\` over ${V2}. Keep the backup file.`,
        `Install Monghoul ${backup.version} and start it.`
      ],
      leftOut: null
    };
  }
  // The v2 file holds 1.x data and is the only copy of it.
  return {
    lead: 'To go back to Monghoul 1.x:',
    steps: [
      QUIT,
      'If `monghoul.db-wal` or `monghoul.db-shm` is in the data folder, move it into `backups/`.',
      `In the data folder, copy \`${backupFile}\` to \`monghoul.db\`. Keep the backup file and ${V2}.`,
      `Install Monghoul ${LAST_V1} and start it.`
    ],
    leftOut: null
  };
}

/** The steps after an unknown stage: move the newer store aside, then restore the backup. */
function goBackFromNewer(backupFile: string, now: Date): RestoreSteps {
  const aside = `monghoul-v2.${stamp(now)}.newer.db`;
  const steps = [
    QUIT,
    `In the data folder, move ${V2} into \`backups/\` as \`${aside}\`.`,
    `If \`monghoul-v2.db-wal\` is there, move it into \`backups/\` as \`${aside}-wal\`. Delete \`monghoul-v2.db-shm\`.`
  ];
  if (backupFile === 'monghoul.db') {
    return {
      lead: 'To go back to this version instead:',
      steps: [...steps, KEEP_V1, 'Start Monghoul again. It upgrades your 1.x data again.'],
      leftOut: 'A restore leaves out all the work done in Monghoul 2.x.'
    };
  }
  const backup = parseBackup(backupFile);
  return {
    lead: 'To go back to this version instead:',
    steps: [
      ...steps,
      `Copy \`${backupFile}\` to ${V2}. Keep the backup file.`,
      'Start Monghoul again.'
    ],
    leftOut:
      backup === null
        ? 'A restore leaves out the work done after the backup was written.'
        : `A restore leaves out the work done after ${backup.time}.`
  };
}

const ROLLED_BACK = 'It was rolled back, so your data is as it was before that step.';
/** The text of `migrationLedger.ts` for a stage whose own COMMIT kept part of its work. */
const OWN_COMMIT = 'ended the transaction itself';

/**
 * Whether the failed stage left nothing behind. The stages before it in the same start committed,
 * so the note speaks of "that step", not of the start. A stage that ended the transaction itself
 * kept part of its work, and its message says so.
 */
function storeUnchanged(failure: StartupFailure): boolean {
  // The bound passed during the first-launch copy or a backup: no stage ran, so nothing needs a
  // restore.
  return failure.phase === 'copy' || failure.phase === 'backup';
}

function rolledBack(failure: StartupFailure): boolean {
  return failure.code === 'STORE_STAGE_FAILED' && !failure.message?.includes(OWN_COMMIT);
}

export function startupFailureText(failure: StartupFailure, now = new Date()): StartupFailureText {
  const base = {
    title: 'Monghoul could not start',
    dataDir: failure.dataDir,
    backupFile: failure.backupFile,
    note: null,
    retry: null,
    restore: null
  };
  switch (failure.code) {
    case 'STORE_STAGE_FAILED':
    case MIGRATION_TIMEOUT:
      return {
        ...base,
        message:
          failure.code === MIGRATION_TIMEOUT
            ? MIGRATION_TIMEOUT_MESSAGE
            : (failure.message ?? 'An upgrade step failed.'),
        note: rolledBack(failure) ? ROLLED_BACK : null,
        retry: 'To try again, start Monghoul again.',
        restore:
          failure.backupFile === null || storeUnchanged(failure) ? null : goBack(failure.backupFile)
      };
    case 'STORE_UNKNOWN_STAGE':
      return {
        ...base,
        message: failure.message ?? 'A later version of Monghoul upgraded this data.',
        note: `This data was upgraded by ${failure.appVersion === null ? 'a later version of Monghoul' : `Monghoul ${failure.appVersion}`}. Install that version or a later one to keep the work done in it.`,
        restore:
          failure.backupFile === null
            ? {
                lead: 'No backup returns this data to this version.',
                steps: [],
                leftOut: null
              }
            : goBackFromNewer(failure.backupFile, now)
      };
    case STARTUP_TIMEOUT:
      return { ...base, message: TIMEOUT_MESSAGE };
    case SIDECAR_STOPPED:
      // A window that opened after the stop, such as a reload. The shell keeps no port to give it.
      return {
        ...base,
        title: "Monghoul's background service stopped",
        message: STOPPED_MESSAGE,
        retry: 'Quit Monghoul and start it again.'
      };
    default:
      // Another store stop carries its own safe message; it stopped before any change. A stop
      // outside the store, and an exit with no line, carry the fixed text.
      return { ...base, message: failure.message ?? EXITED_MESSAGE };
  }
}
