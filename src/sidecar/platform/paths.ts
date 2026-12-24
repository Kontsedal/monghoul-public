import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { restrictDirectory, STORE_MARKERS } from './filePermissions';

const APP_NAME = 'monghoul';

function getPlatformUserDataPath(): string {
  // MONGHOUL_DATA_DIR is set by the Tauri host to its app data directory.
  if (process.env['MONGHOUL_DATA_DIR']) {
    return process.env['MONGHOUL_DATA_DIR'];
  }
  const home = homedir();
  switch (process.platform) {
    case 'darwin':
      return join(home, 'Library', 'Application Support', APP_NAME);
    case 'win32':
      return join(process.env['APPDATA'] || join(home, 'AppData', 'Roaming'), APP_NAME);
    default:
      return join(process.env['XDG_CONFIG_HOME'] || join(home, '.config'), APP_NAME);
  }
}

function getPlatformLogsPath(): string {
  const home = homedir();
  switch (process.platform) {
    case 'darwin':
      return join(home, 'Library', 'Logs', APP_NAME);
    case 'win32':
      return join(getPlatformUserDataPath(), 'logs');
    default:
      return join(process.env['XDG_STATE_HOME'] || join(home, '.local', 'state'), APP_NAME, 'logs');
  }
}

const userDataPath = getPlatformUserDataPath();
const logsPath = getPlatformLogsPath();

/**
 * Whether the data directory came from `MONGHOUL_DATA_DIR`. It decides what proves the directory is
 * the app's to chmod (`filePermissions.ts`'s `isOwnedByApp`), read here because only this module
 * knows, and importing it there would make a cycle. True for a normal install too, since the Tauri
 * host passes its directory this way; the sidecar treats both carefully and the host restricts its
 * own directory.
 */
export const userDataIsFromEnv = Boolean(process.env['MONGHOUL_DATA_DIR']);

/**
 * The two directories, as strings: importing this module touches no filesystem. A module-scope
 * `mkdirSync` or `chmod` would run for any importer, and one `bun test` file would narrow the
 * developer's real `~/Library/Logs/monghoul` to 700. The consumers create and restrict what they
 * use (`platform/logger.ts`, `platform/storage/database.ts` with `restrictDatabaseStore`).
 */
export const appPaths = {
  userData: userDataPath,
  logs: logsPath
};

let directoriesEnsured = false;

/**
 * Create both directories and restrict them, once per process. Both on every start: `mkdirSync`'s
 * `mode` is masked by the umask, and existing installs would never hit a "just created" branch. The
 * logs directory is separate on macOS and Linux. `logger.ts` calls this before opening `app.log`,
 * and `app.ts` again in case the logger short-circuited; repeats cost one boolean.
 */
export function ensureAppDirectories(): void {
  if (directoriesEnsured) return;
  directoriesEnsured = true;

  const createdUserData = !existsSync(userDataPath);
  if (createdUserData) {
    mkdirSync(userDataPath, { recursive: true });
  }
  const createdLogs = !existsSync(logsPath);
  if (createdLogs) {
    mkdirSync(logsPath, { recursive: true });
  }

  // The store files (`STORE_MARKERS`) and `app.log` are files only this app writes, so their
  // presence is what an EXISTING directory offers as proof it is ours. A freshly created one has
  // neither yet. For a path out of `MONGHOUL_DATA_DIR` the marker is not proof at all, so a
  // directory the app did not create is left alone. The logs path is always this module's own on
  // POSIX; on Windows it sits under the data directory and there is no mode to set there.
  restrictDirectory(userDataPath, {
    marker: STORE_MARKERS,
    created: createdUserData,
    fromEnv: userDataIsFromEnv
  });
  restrictDirectory(logsPath, { marker: 'app.log', created: createdLogs });
}
