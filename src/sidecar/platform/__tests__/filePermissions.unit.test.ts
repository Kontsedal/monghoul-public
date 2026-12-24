import { afterEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isOwnedByApp,
  restrictDatabaseFiles,
  restrictDatabaseStore,
  restrictDirectory,
  withOwnerOnlyUmask
} from '@sidecar/platform/filePermissions';

/**
 * Ownership has to be SHOWN before this chmods anything, because the directory can be a path the
 * user pointed `MONGHOUL_DATA_DIR` at. What counts as proof depends on where the path came from:
 * a platform path is proven by holding a file only this app writes, and a path out of the
 * environment is proven only by this process having created it.
 *
 * Two cases matter most. The FIRST LAUNCH: the Tauri host creates the data directory before the
 * sidecar starts, so the sidecar did not create it and the database that would identify it does
 * not exist yet. `paths.ts` therefore leaves it alone, and `storage/database.ts` restricts it
 * once the marker is there. A SHARED directory: under the marker rule alone,
 * `MONGHOUL_DATA_DIR=/srv/shared` would be locked to 0700 by the second launch, because the
 * first left a `monghoul.db` in it, and the app would narrow a directory it does not own.
 */
const isPosix = process.platform !== 'win32';
const mode = (p: string) => statSync(p).mode & 0o777;

describe('file permissions', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const p of made.splice(0)) if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  });

  function tmpDir(): string {
    const dir = join(tmpdir(), `perm-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    // `mkdir`'s mode is masked by the umask, so the assertions below cannot read a starting mode
    // of 0755 off it. Set it explicitly, which is what makes "the mode was left alone" testable.
    if (isPosix) chmodSync(dir, 0o755);
    made.push(dir);
    return dir;
  }

  /**
   * The ownership PREDICATE, which runs on every platform. The chmod itself is POSIX-only and its
   * assertions are skipped on Windows.
   */
  describe('isOwnedByApp', () => {
    it('accepts a directory this process created', () => {
      expect(isOwnedByApp(tmpDir(), { marker: 'monghoul.db', created: true })).toBe(true);
    });

    it('accepts an existing platform directory that holds the marker', () => {
      const dir = tmpDir();
      writeFileSync(join(dir, 'monghoul.db'), '');
      expect(isOwnedByApp(dir, { marker: 'monghoul.db' })).toBe(true);
    });

    /**
     * The first-launch hole, pinned. The Tauri host runs `create_dir_all` before spawning the
     * sidecar, so `created` is false here, and the database does not exist yet, so the marker is
     * missing. This predicate says no — correctly — which is why `storage/database.ts` has to
     * call again after opening the database rather than leaving it to `paths.ts`.
     */
    it('rejects a first-launch directory the host created and nothing has written to', () => {
      expect(isOwnedByApp(tmpDir(), { marker: 'monghoul.db' })).toBe(false);
    });

    it('rejects a directory with no marker to look for', () => {
      expect(isOwnedByApp(tmpDir(), {})).toBe(false);
    });

    it('rejects the home directory even when it holds the marker', () => {
      // `MONGHOUL_DATA_DIR=$HOME` is the case that made a bare home-directory comparison the
      // first guard. It is kept as well as the ownership test, not instead of it.
      expect(isOwnedByApp(homedir(), { created: true })).toBe(false);
    });

    /**
     * A directory named by `MONGHOUL_DATA_DIR`. The marker stops being proof there, because the
     * app's own database being in a directory says nothing about who the directory belongs to —
     * a shared one gets a `monghoul.db` on the first launch like any other.
     */
    describe('a path out of the environment', () => {
      it('rejects it even when it holds the marker', () => {
        const dir = tmpDir();
        writeFileSync(join(dir, 'monghoul.db'), '');
        expect(isOwnedByApp(dir, { marker: 'monghoul.db', fromEnv: true })).toBe(false);
      });

      it('accepts it when this process created it', () => {
        // The one proof that still holds: a directory that did not exist a moment ago is not one
        // somebody else is sharing.
        expect(
          isOwnedByApp(tmpDir(), { marker: 'monghoul.db', created: true, fromEnv: true })
        ).toBe(true);
      });
    });

    /**
     * `resolve()` is lexical, so it would compare the LINK's path and see a home directory that
     * differs. `chmod` follows the link, so the guard has to follow it too, or a link is a way to
     * reach a refused directory.
     */
    it.if(isPosix)('refuses a symlink that points at the home directory', () => {
      const link = join(tmpDir(), 'home-link');
      symlinkSync(homedir(), link, 'dir');
      expect(isOwnedByApp(link, { created: true })).toBe(false);
    });
  });

  /**
   * `restrictDirectory` answers WHAT it did, not merely whether it chmodded. A boolean would
   * conflate "refused because ownership is unproven" with "the chmod failed", and a
   * correctly-behaving `MONGHOUL_DATA_DIR` would log "Could not restrict database file
   * permissions" on every launch, which reads as a security problem and is the guard working.
   */
  it.if(isPosix)('declines a directory that proves nothing', () => {
    const dir = tmpDir();
    expect(restrictDirectory(dir, { marker: 'monghoul.db' })).toBe('declined');
    // And it really did leave the mode alone.
    expect(mode(dir)).toBe(0o755);
  });

  it.if(isPosix)('leaves a shared directory alone however many times it is launched', () => {
    // `MONGHOUL_DATA_DIR=/srv/shared`: one launch leaves a database in it, and the next must not
    // lock every other account out.
    const dir = tmpDir();
    writeFileSync(join(dir, 'monghoul.db'), '');
    expect(restrictDirectory(dir, { marker: 'monghoul.db', fromEnv: true })).toBe('declined');
    expect(mode(dir)).toBe(0o755);
  });

  it.if(isPosix)('restricts a directory this process created', () => {
    const dir = tmpDir();
    expect(restrictDirectory(dir, { marker: 'monghoul.db', created: true })).toBe('restricted');
    expect(mode(dir)).toBe(0o700);
  });

  it.if(isPosix)('restricts a pre-existing directory once the marker is there', () => {
    // The first-launch shape: the host made the directory, the sidecar did not, and the database
    // has just been opened inside it.
    const dir = tmpDir();
    expect(restrictDirectory(dir, { marker: 'monghoul.db', created: false })).toBe('declined');
    writeFileSync(join(dir, 'monghoul.db'), '');
    expect(restrictDirectory(dir, { marker: 'monghoul.db', created: false })).toBe('restricted');
    expect(mode(dir)).toBe(0o700);
  });

  it.if(isPosix)('never restricts the home directory, marker or not', () => {
    expect(restrictDirectory(homedir(), { created: true })).toBe('declined');
  });

  it.if(isPosix)('declines a directory that is not there at all', () => {
    expect(restrictDirectory(join(tmpdir(), 'no-such-dir-here'), { created: true })).toBe(
      'declined'
    );
  });

  it.if(isPosix)('restricts the database and its wal siblings', () => {
    const dir = tmpDir();
    const db = join(dir, 'monghoul.db');
    for (const f of [db, `${db}-wal`, `${db}-shm`]) writeFileSync(f, '');
    expect(restrictDatabaseFiles(db)).toEqual([]);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(mode(f)).toBe(0o600);
  });

  it.if(isPosix)('withOwnerOnlyUmask creates owner-only files and restores the umask', () => {
    const dir = tmpDir();
    const before = process.umask();
    const file = join(dir, 'made.db');
    const result = withOwnerOnlyUmask(() => {
      writeFileSync(file, 'x');
      return 'done';
    });
    expect(result).toBe('done');
    expect(mode(file)).toBe(0o600);
    expect(process.umask()).toBe(before);
    expect(() =>
      withOwnerOnlyUmask(() => {
        throw new Error('stop');
      })
    ).toThrow('stop');
    expect(process.umask()).toBe(before);
  });

  it.if(isPosix)('restrictDatabaseStore leaves a shared data directory alone, files aside', () => {
    // The database and its siblings are the durable control and they still get 0600. Only the
    // directory is declined, and `storage/database.ts` logs that at debug rather than as a
    // failure.
    const dir = tmpDir();
    const db = join(dir, 'monghoul.db');
    for (const f of [db, `${db}-wal`, `${db}-shm`]) writeFileSync(f, '');

    expect(restrictDatabaseStore(db, dir, { fromEnv: true })).toEqual({
      failed: [],
      declined: dir
    });

    expect(mode(dir)).toBe(0o755);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(mode(f)).toBe(0o600);
  });

  it.if(isPosix)('restrictDatabaseStore restricts a custom directory it created itself', () => {
    // A standalone sidecar launch on a fresh `MONGHOUL_DATA_DIR`: nothing else can own a
    // directory that did not exist a moment ago, so this one is restricted.
    const dir = tmpDir();
    const db = join(dir, 'monghoul.db');
    writeFileSync(db, '');

    expect(restrictDatabaseStore(db, dir, { fromEnv: true, created: true })).toEqual({
      failed: [],
      declined: null
    });
    expect(mode(dir)).toBe(0o700);
  });

  it.if(isPosix)('restrictDatabaseStore covers the directory and every db file', () => {
    // The first-launch shape end to end: the directory already exists and this process did not
    // create it, and the database has just been opened inside it.
    const dir = tmpDir();
    const db = join(dir, 'monghoul.db');
    for (const f of [db, `${db}-wal`, `${db}-shm`]) writeFileSync(f, '');

    expect(restrictDatabaseStore(db, dir)).toEqual({ failed: [], declined: null });

    expect(mode(dir)).toBe(0o700);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(mode(f)).toBe(0o600);
  });

  it.if(isPosix)('reports a declined directory separately from a failure', () => {
    // No marker and this process did not create it, so the directory is declined — and that is
    // not a failure. `storage/database.ts` logs the two at different levels.
    const dir = tmpDir();
    const db = join(dir, 'other.db');
    writeFileSync(db, '');

    expect(restrictDatabaseStore(db, dir)).toEqual({ failed: [], declined: dir });
    expect(mode(dir)).toBe(0o755);
    expect(mode(db)).toBe(0o600);
  });

  it.if(!isPosix)('is a no-op on Windows rather than an error', () => {
    const dir = tmpDir();
    expect(restrictDirectory(dir, { created: true })).toBe('unsupported');
    expect(restrictDatabaseFiles(join(dir, 'x.db'))).toEqual([]);
    expect(restrictDatabaseStore(join(dir, 'x.db'), dir)).toEqual({
      failed: [],
      declined: null
    });
  });
});
