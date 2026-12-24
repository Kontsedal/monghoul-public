/**
 * The failure screen's text: the reason, then the restore steps, chosen by the backup first. Each
 * case is one branch of `startupFailureText`.
 */
import { startupFailureText } from '@renderer/features/startupFailure/startupFailure.helpers';
import type { StartupFailure } from '@renderer/platform/bridge';
import { describe, expect, it } from 'vitest';

const failure = (over: Partial<StartupFailure>): StartupFailure => ({
  code: 'STORE_STAGE_FAILED',
  message: 'Migration stage m09-later failed and changed nothing.',
  backupFile: null,
  appVersion: null,
  dataDir: 'C:\\Users\\a\\AppData\\Roaming\\com.monghoul.app',
  ...over
});

const NOW = new Date('2026-10-08T09:30:15.123Z');
const BACKUP_2X = 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db';
const BACKUP_1X = 'backups/monghoul-v2.20261007T120000000Z.from-1.14.1.db';

describe('a stage that failed and rolled back', () => {
  it('after a first launch, the 1.x file is the backup and the v2 file can go', () => {
    const text = startupFailureText(failure({ backupFile: 'monghoul.db' }));

    expect(text).toMatchObject({
      title: 'Monghoul could not start',
      message: 'Migration stage m09-later failed and changed nothing.',
      note: 'It was rolled back, so your data is as it was before that step.',
      backupFile: 'monghoul.db',
      dataDir: 'C:\\Users\\a\\AppData\\Roaming\\com.monghoul.app',
      retry: 'To try again, start Monghoul again.'
    });
    expect(text.restore).toEqual({
      lead: 'To go back to Monghoul 1.x:',
      steps: [
        'Quit Monghoul.',
        'In the data folder, delete `monghoul-v2.db`, `monghoul-v2.db-wal` and `monghoul-v2.db-shm`.',
        'Do not change `monghoul.db`, `monghoul.db-wal` or `monghoul.db-shm`. They hold your 1.x data.',
        'Install Monghoul 1.14.1 and start it.'
      ],
      leftOut: null
    });
  });

  it('after a later failure, the backup goes over monghoul-v2.db and the named version returns', () => {
    const text = startupFailureText(failure({ backupFile: BACKUP_2X }));

    expect(text.restore).toEqual({
      lead: 'To go back to Monghoul 2.0.0:',
      steps: [
        'Quit Monghoul.',
        'In the data folder, delete `monghoul-v2.db-wal` and `monghoul-v2.db-shm`.',
        `Copy \`${BACKUP_2X}\` over \`monghoul-v2.db\`. Keep the backup file.`,
        'Install Monghoul 2.0.0 and start it.'
      ],
      leftOut: null
    });
    expect(text.retry).toBe('To try again, start Monghoul again.');
  });

  it('a prerelease backup version is a 2.x version', () => {
    const backup = 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0-rc.1.db';
    expect(startupFailureText(failure({ backupFile: backup })).restore?.lead).toBe(
      'To go back to Monghoul 2.0.0-rc.1:'
    );
  });

  it('a backup of a 1.x store keeps monghoul-v2.db and becomes monghoul.db for 1.x', () => {
    for (const backupFile of [
      BACKUP_1X,
      'backups/monghoul-v2.20261007T120000000Z.from-unknown.db'
    ]) {
      const text = startupFailureText(failure({ backupFile }));

      expect(text.restore).toEqual({
        lead: 'To go back to Monghoul 1.x:',
        steps: [
          'Quit Monghoul.',
          'If `monghoul.db-wal` or `monghoul.db-shm` is in the data folder, move it into `backups/`.',
          `In the data folder, copy \`${backupFile}\` to \`monghoul.db\`. Keep the backup file and \`monghoul-v2.db\`.`,
          'Install Monghoul 1.14.1 and start it.'
        ],
        leftOut: null
      });
      // No step deletes or replaces the v2 file, the only copy of the data.
      expect(text.restore?.steps.join(' ')).not.toMatch(
        /delete `monghoul-v2\.db`|over `monghoul-v2\.db`/
      );
    }
  });

  it('a backup name outside the pattern is not taken for a 2.x backup', () => {
    expect(startupFailureText(failure({ backupFile: 'backups/other.db' })).restore?.lead).toBe(
      'To go back to Monghoul 1.x:'
    );
  });

  it('a stage that ended the transaction itself kept part of its work, so there is no note', () => {
    const text = startupFailureText(
      failure({
        backupFile: BACKUP_2X,
        message:
          'Migration stage m09-later ended the transaction itself: what it did before that is committed and was not checked, and the stage is not recorded.'
      })
    );
    expect(text.note).toBeNull();
    expect(text.restore?.lead).toBe('To go back to Monghoul 2.0.0:');
  });

  it('with no backup there are no steps, only the retry', () => {
    const text = startupFailureText(failure({ backupFile: null, message: null }));
    expect(text).toMatchObject({
      message: 'An upgrade step failed.',
      retry: 'To try again, start Monghoul again.',
      restore: null
    });
  });
});

describe('the 10-minute bound', () => {
  it('during the copy or a backup, no stage ran: the retry and no steps', () => {
    for (const phase of ['copy', 'backup'] as const) {
      const text = startupFailureText(
        failure({
          code: 'STORE_MIGRATING_TIMEOUT',
          message: null,
          // A backup name in both, so only the phase can keep the steps out.
          backupFile: phase === 'copy' ? 'monghoul.db' : BACKUP_2X,
          phase
        })
      );
      expect(text).toMatchObject({ retry: 'To try again, start Monghoul again.', restore: null });
    }
  });

  it('names the wait, makes no claim about a rollback, and gives the steps of its backup', () => {
    const text = startupFailureText(
      failure({ code: 'STORE_MIGRATING_TIMEOUT', message: null, backupFile: 'monghoul.db' })
    );
    expect(text).toMatchObject({
      message:
        'The data upgrade did not finish within 10 minutes. The log in the data folder has the details.',
      note: null,
      retry: 'To try again, start Monghoul again.'
    });
    expect(text.restore?.lead).toBe('To go back to Monghoul 1.x:');
  });
});

describe('a stage this version does not know', () => {
  const unknown = (over: Partial<StartupFailure>) =>
    startupFailureText(
      failure({
        code: 'STORE_UNKNOWN_STAGE',
        message: 'The store holds migration stage m09-next, which this version does not know.',
        appVersion: '2.1.0',
        ...over
      }),
      NOW
    );

  it('names the newer version, moves the newer store aside with its -wal, then restores', () => {
    const text = unknown({ backupFile: BACKUP_2X });

    expect(text.note).toBe(
      'This data was upgraded by Monghoul 2.1.0. Install that version or a later one to keep the work done in it.'
    );
    expect(text.retry).toBeNull();
    expect(text.restore).toEqual({
      lead: 'To go back to this version instead:',
      steps: [
        'Quit Monghoul.',
        'In the data folder, move `monghoul-v2.db` into `backups/` as `monghoul-v2.20261008T093015123Z.newer.db`.',
        'If `monghoul-v2.db-wal` is there, move it into `backups/` as `monghoul-v2.20261008T093015123Z.newer.db-wal`. Delete `monghoul-v2.db-shm`.',
        `Copy \`${BACKUP_2X}\` to \`monghoul-v2.db\`. Keep the backup file.`,
        'Start Monghoul again.'
      ],
      leftOut: 'A restore leaves out the work done after 2026-10-07 12:00 UTC.'
    });
  });

  it('with monghoul.db as the backup, a restore leaves out all the 2.x work', () => {
    const text = unknown({ backupFile: 'monghoul.db' });
    expect(text.restore?.steps.slice(3)).toEqual([
      'Do not change `monghoul.db`, `monghoul.db-wal` or `monghoul.db-shm`. They hold your 1.x data.',
      'Start Monghoul again. It upgrades your 1.x data again.'
    ]);
    expect(text.restore?.leftOut).toBe('A restore leaves out all the work done in Monghoul 2.x.');
  });

  it('a backup name outside the pattern still gets the steps, with no time', () => {
    expect(unknown({ backupFile: 'backups/other.db' }).restore?.leftOut).toBe(
      'A restore leaves out the work done after the backup was written.'
    );
  });

  it('with no backup, says that no backup returns to this version', () => {
    const text = unknown({ backupFile: null, appVersion: null });
    expect(text.note).toBe(
      'This data was upgraded by a later version of Monghoul. Install that version or a later one to keep the work done in it.'
    );
    expect(text.restore).toEqual({
      lead: 'No backup returns this data to this version.',
      steps: [],
      leftOut: null
    });
  });
});

describe('a stop with no steps', () => {
  it('another store stop shows its own message and no steps', () => {
    const text = startupFailureText(
      failure({
        code: 'STORE_SHAPE_CONFLICT',
        message: 'The table tabs has a column of another type. The store is unchanged.'
      })
    );
    expect(text).toMatchObject({
      message: 'The table tabs has a column of another type. The store is unchanged.',
      note: null,
      retry: null,
      restore: null
    });
  });

  it('an exit with no line, and a stop outside the store, carry the fixed text', () => {
    for (const code of ['SIDECAR_EXITED', 'STARTUP_ERROR']) {
      expect(startupFailureText(failure({ code, message: null })).message).toBe(
        "Monghoul's background service stopped while starting. The log in the data folder has the details."
      );
    }
  });

  it('a service that stopped after the start says so and tells the user to start again', () => {
    expect(startupFailureText(failure({ code: 'SIDECAR_STOPPED', message: null }))).toMatchObject({
      title: "Monghoul's background service stopped",
      message:
        "Monghoul's background service stopped while the app was open. The log in the data folder has the details.",
      retry: 'Quit Monghoul and start it again.',
      restore: null
    });
  });

  it('the 20-second deadline says so', () => {
    expect(
      startupFailureText(failure({ code: 'STARTUP_TIMEOUT', message: null, dataDir: null }))
    ).toMatchObject({
      message:
        "Monghoul's background service did not start within 20 seconds. The log in the data folder has the details.",
      dataDir: null,
      restore: null
    });
  });
});
