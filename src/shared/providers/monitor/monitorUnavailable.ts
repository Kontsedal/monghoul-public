/**
 * A section of a Cluster Monitor sample that the server could not give, and why. Its own file, so
 * an engine's wire file (`monitorWireRedis.ts`) and `monitorWire.ts` both import it with no cycle.
 */
export interface MonitorUnavailable {
  section: string;
  /**
   * `privilege`: the role cannot read it. `missing`: the server does not have it, for example an
   * extension. `version`: this server version has no such view or column. `failed`: any other
   * error, for example a statement time limit.
   */
  reason: 'privilege' | 'missing' | 'failed' | 'version';
  /** What the user can do about it, when there is something. */
  hint?: string;
}
