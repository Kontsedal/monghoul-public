/**
 * The SQLite profile as the routes answer it and take it.
 *
 * The view and the saved input have the shapes of the other SQL engines (`../sql/sqlProfile.ts`),
 * so the shared codec, write rules and service read a SQLite profile as they read a ClickHouse one.
 * A file has no secret: the view says `none` for both, and the saved input keeps both and saves no
 * password. The renderer sends a `SqliteProfileRequest`: the configuration with no path, and the
 * file the user chose as a dialog grant. The route redeems the grant and builds the saved input.
 */
import type { SecretPresence, SecretUpdate } from '../providerTypes';
import type { SqliteConfig, SqliteConfigInput } from './sqliteConfig';

type SqliteSecretField = 'password' | 'sshPassword';

export interface SqliteProfileSettings {
  storeResultDocs: 'on' | 'off';
  writeProtection: boolean;
}

export interface SqliteProfileView {
  id: string;
  providerId: 'sqlite';
  availability: 'available';
  configRevision: number;
  name: string;
  color: string | null;
  config: SqliteConfig;
  settings: SqliteProfileSettings;
  /** Always `none`: a file has no secret. */
  secrets: Record<SqliteSecretField, SecretPresence>;
  passwordSaved: boolean;
  /**
   * The profile's Save password choice itself: `passwordSaved` is true only
   * when a password is also stored, so a profile with no password would seed the box off.
   * Absent in a view built before the field existed.
   */
  savePassword?: boolean;
  hasPassword: boolean;
  credentialsRequired: boolean;
}

/** The saved input the codec writes: the shared SQL shape with the file's path. */
export interface SqliteProfileInput {
  providerId: 'sqlite';
  name: string;
  color: string | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
  savePassword: boolean;
  config: SqliteConfig;
  secrets: Record<SqliteSecretField, SecretUpdate>;
}

/**
 * The file a save or a test names: a grant of the Open dialog (`open`, a file that exists)
 * or of the Save dialog (`create`, a new file). The grant holds no path.
 */
interface SqliteFileChoice {
  grant: string;
  intent: 'open' | 'create';
}

/** A SQLite profile as the renderer sends it to `create`, `update` and `test`. */
export interface SqliteProfileRequest {
  providerId: 'sqlite';
  name: string;
  color: string | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
  config: SqliteConfigInput;
  /** The file to open or create; `null` on `update` keeps the saved file. */
  file: SqliteFileChoice | null;
}
