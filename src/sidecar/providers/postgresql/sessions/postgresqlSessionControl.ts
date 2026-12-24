/**
 * PostgreSQL's part of `SqlRun.session`: the routes open, read, commit
 * and roll back a tab's transaction through it. A read-only profile opens a READ ONLY one. The
 * COMMIT has the final recheck of the profile's revision, and a transaction that wrote and
 * committed, or may have, tells the clients what changed.
 */
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { SqlSessionCommitAnswer, SqlSessionSnapshot } from '@shared/providers/sql/sqlSession';
import { profileRecheck } from '../../sql/writes/sqlWriteRules';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { PostgresqlRunProfile } from '../run/postgresqlExecutor';
import { commitSession } from './postgresqlSessionCommit';
import type { PostgresqlSessions } from './postgresqlSessions';

export interface PostgresqlSessionControl {
  snapshot(tabId: string): SqlSessionSnapshot;
  active(tabId: string): boolean;
  setManual(tabId: string, manual: boolean): void;
  begin(tabId: string, profile: PostgresqlRunProfile, database: string): Promise<void>;
  commit(
    tabId: string,
    profile: PostgresqlRunProfile,
    configRevision: number
  ): Promise<SqlSessionCommitAnswer>;
  rollback(tabId: string): Promise<boolean>;
}

export function postgresqlSessionControl(deps: {
  sessions: PostgresqlSessions;
  writeReceipts: Pick<ProviderWriteReceiptsModel, 'markCommitPending' | 'settle'>;
  currentRevision: (connectionId: string) => number | null;
  afterWrite: (
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ) => void;
}): PostgresqlSessionControl {
  const { sessions } = deps;
  return {
    snapshot: (tabId) => sessions.snapshot(tabId),
    active: (tabId) => sessions.active(tabId),
    setManual: (tabId, manual) => sessions.setManual(tabId, manual),
    begin: (tabId, profile, database) =>
      sessions.begin(tabId, profile.target, database, {
        readOnly: profile.target.config.accessMode === 'read-only'
      }),
    async commit(tabId, profile, configRevision) {
      const open = sessions.snapshot(tabId);
      // Read before the COMMIT, which ends the session.
      const catalogChanged = sessions.catalogChanged(tabId);
      const answer = await commitSession({ sessions, writeReceipts: deps.writeReceipts }, tabId, {
        beforeCommit: () => profileRecheck(deps.currentRevision, profile.id, configRevision),
        waitMs: profile.target.config.queryTimeoutMs
      });
      if (answer.wrote && answer.outcome !== 'rolled-back' && open.state === 'open') {
        try {
          // The catalog is read again only after a DDL that changes it, not after DML only or an
          // ANALYZE (2.2.0).
          deps.afterWrite({ profile: { id: profile.id }, request: { database: open.database } }, {
            operationId: `session:${tabId}`,
            statementClass: catalogChanged ? 'ddl' : 'dml'
          } as SqlResult);
        } catch {
          // The clients read again on their own next refresh.
        }
      }
      const { wrote: _wrote, ...shown } = answer;
      return shown;
    },
    rollback: (tabId) => sessions.end(tabId, 'rolled-back')
  };
}
