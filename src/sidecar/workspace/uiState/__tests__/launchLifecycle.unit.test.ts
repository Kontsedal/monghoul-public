/**
 * `recordLaunch`, which makes the activation funnel possible.
 *
 * `ui_state` carries `updatedAt` and no `createdAt`, so without these three columns nothing could
 * tell a first-day user from a veteran. One read and one write answer all three questions, because
 * they come off the same row and are needed on the same boot path.
 *
 * A database that predates these columns reports its first launch as a FIRST RUN. That is wrong
 * about the install date and right about everything that can be known; the alternative is
 * inventing a date.
 */

import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

let repo: UIStateRepository;
let sqlite: Database;
let dbPath: string;

beforeEach(() => {
  const created = createTestDatabase(`launch-${Math.random().toString(36).slice(2)}`);
  sqlite = created.sqlite;
  dbPath = created.path;
  repo = new UIStateRepository(created.db);
});

afterEach(() => {
  sqlite.close();
  cleanupTestDatabase(dbPath);
});

describe('recordLaunch', () => {
  it('reports the first boot as a first run', async () => {
    const launch = await repo.recordLaunch('1.12.0');

    expect(launch.isFirstRun).toBe(true);
    expect(launch.launchNumber).toBe(1);
    expect(launch.previousVersion).toBeNull();
  });

  it('counts each boot after the first', async () => {
    await repo.recordLaunch('1.12.0');
    await repo.recordLaunch('1.12.0');
    const third = await repo.recordLaunch('1.12.0');

    expect(third.launchNumber).toBe(3);
    expect(third.isFirstRun).toBe(false);
  });

  /** The install date is stamped once. A later boot must not move it. */
  it('keeps the install date across boots', async () => {
    const first = await repo.recordLaunch('1.12.0');
    const second = await repo.recordLaunch('1.12.0');

    expect(second.installedAt.getTime()).toBe(first.installedAt.getTime());
  });

  it('reports the version the previous boot left', async () => {
    await repo.recordLaunch('1.11.0');
    const afterUpgrade = await repo.recordLaunch('1.12.0');

    expect(afterUpgrade.previousVersion).toBe('1.11.0');
  });

  /**
   * The caller only sends `app:updated` when the two differ, so a re-run of the same version
   * has to come back equal rather than as a null that would read as an upgrade from nothing.
   */
  it('reports the same version when nothing changed', async () => {
    await repo.recordLaunch('1.12.0');
    const again = await repo.recordLaunch('1.12.0');

    expect(again.previousVersion).toBe('1.12.0');
  });

  /**
   * A database written before these columns existed. `installedAt` is null, so the first boot
   * after the upgrade stamps it and reports a first run. That is wrong about the install date
   * and right about everything knowable: nothing recorded when the app arrived, and inventing a
   * date would be worse than a late one.
   */
  it('treats a database that predates the columns as a first run', async () => {
    await repo.setTelemetryEnabled(true);

    const launch = await repo.recordLaunch('1.12.0');

    expect(launch.isFirstRun).toBe(true);
    expect(launch.launchNumber).toBe(1);
  });
});

/**
 * The session record, which is how `app:shutdown` gets delivered rather than attempted.
 *
 * Sending it at exit cannot work: the request races the process ending. So it is written here and
 * reported on the next boot. A record left OPEN is a session that never reached
 * `gracefulShutdown` (killed, crashed or powered off), which makes crash rate measurable.
 */
describe('the session record', () => {
  it('reports nothing on the very first boot', async () => {
    const launch = await repo.recordLaunch('1.12.0');
    expect(launch.previousSession).toBeNull();
  });

  it('reports the previous session on the next boot', async () => {
    await repo.recordLaunch('1.12.0');
    await repo.markSessionEnded();

    const next = await repo.recordLaunch('1.12.0');

    expect(next.previousSession).not.toBeNull();
    expect(next.previousSession?.endedAt).not.toBeNull();
    expect(next.previousSession?.version).toBe('1.12.0');
  });

  /** The version that session RAN, which differs from the reporter's after an upgrade. */
  it('reports the version the previous session ran, not the current one', async () => {
    await repo.recordLaunch('1.11.0');
    await repo.markSessionEnded();

    const afterUpgrade = await repo.recordLaunch('1.12.0');

    expect(afterUpgrade.previousSession?.version).toBe('1.11.0');
  });

  it('opens a fresh record for this boot', async () => {
    await repo.recordLaunch('1.12.0');
    await repo.markSessionEnded();
    await repo.recordLaunch('1.12.0');

    // The record this boot opened is still open, so a third boot reads it as unclean.
    const third = await repo.recordLaunch('1.12.0');
    expect(third.previousSession?.endedAt).toBeNull();
  });
});

describe('a session that never ended', () => {
  /**
   * No `markSessionEnded`, which is what a kill, a crash or a power cut looks like. The caller
   * reports `clean: false` and sends no uptime, because subtracting from `now` would report the
   * time the app was CLOSED as time it was open.
   */
  it('comes back with no end time', async () => {
    await repo.recordLaunch('1.12.0');

    const next = await repo.recordLaunch('1.12.0');

    expect(next.previousSession).not.toBeNull();
    expect(next.previousSession?.endedAt).toBeNull();
    expect(next.previousSession?.startedAt).toBeInstanceOf(Date);
  });

  /** A clean run after an unclean one must not inherit the verdict. */
  it('does not leak its state into the next clean session', async () => {
    await repo.recordLaunch('1.12.0');
    await repo.recordLaunch('1.12.0');
    await repo.markSessionEnded();

    const third = await repo.recordLaunch('1.12.0');
    expect(third.previousSession?.endedAt).not.toBeNull();
  });
});

describe('the telemetry preference', () => {
  /** The column's SQL default is 1, so the row must store the `false` itself. */
  it.each([
    ['recordLaunch', () => repo.recordLaunch('3.0.0')],
    ['get', () => repo.get()]
  ])('is off in the row that %s makes', async (_name, makeRow) => {
    await makeRow();

    expect(sqlite.query('SELECT telemetry_enabled AS v FROM ui_state').get()).toEqual({ v: 0 });
    expect(await repo.isTelemetryEnabled()).toBe(false);
  });

  it('stays as an older build stored it', async () => {
    sqlite.exec('INSERT INTO ui_state (id, updated_at) VALUES (1, 0)');
    await repo.recordLaunch('3.0.0');

    expect(await repo.isTelemetryEnabled()).toBe(true);
  });
});
