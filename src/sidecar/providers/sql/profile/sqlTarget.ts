/**
 * What a connection of a SQL profile needs: the config of one revision and its secrets in memory. The profile service builds it;
 * the engine's contexts and its Test Connection read it.
 */
export interface SqlTarget<Config> {
  connectionId: string;
  revision: number;
  /** The profile's name, the label of a connection's log row. An unsaved test has none. */
  name?: string;
  config: Config;
  /** The database password, or none for a server that asks for none. Never logged. */
  password: string | undefined;
  /**
   * The password is the one the user typed for this run (a session value), not a stored one: a
   * server's refusal of it forgets it and asks again.
   */
  passwordTyped?: true;
  /** The SSH password of the password method. Never logged. */
  sshPassword: string | undefined;
}
