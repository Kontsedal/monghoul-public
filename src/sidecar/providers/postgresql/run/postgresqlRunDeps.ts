import type { ProviderProfilesService } from '../../profile/providerProfilesService';
import type { QueryRunCoordinator } from '../../run/queryRunCoordinator';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { PostgresqlRunDeps } from '../contract/postgresqlRunPlan';
import type { PostgresqlSessionControl } from '../sessions/postgresqlSessionControl';
import {
  selectPostgresqlScript,
  selectPostgresqlStatement
} from '../statements/postgresqlAnalysis';
import { destructiveReasons } from '../statements/postgresqlClassify';
import { postgresqlWriteTargets } from '../statements/postgresqlWriteTargets';

/**
 * The PostgreSQL run of the runtime's SQL table: the statement selection,
 * the run profile, the coordinator's run, the destructive reasons and the write receipts.
 * The tRPC routes and MCP read it through `sqlProviders`, so they agree.
 */
export function postgresqlRunDepsOf(runtime: {
  profileService: Pick<ProviderProfilesService, 'postgresqlRunProfile'>;
  queryRunCoordinator: Pick<QueryRunCoordinator, 'run'>;
  writeReceipts: Pick<ProviderWriteReceiptsModel, 'get'>;
  postgresqlSessionControl: PostgresqlSessionControl;
}): PostgresqlRunDeps {
  return {
    select: selectPostgresqlStatement,
    profile: (id) => runtime.profileService.postgresqlRunProfile(id),
    run: (input) => runtime.queryRunCoordinator.run(input),
    selectScript: selectPostgresqlScript,
    runScript: (input) => runtime.queryRunCoordinator.run(input),
    reasons: destructiveReasons,
    targets: postgresqlWriteTargets,
    receiptOf: (operationId) => runtime.writeReceipts.get(operationId),
    session: runtime.postgresqlSessionControl
  };
}
