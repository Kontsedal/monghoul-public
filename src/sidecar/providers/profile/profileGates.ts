/**
 * What a profile's delete, disconnect and edit do besides its clients: `ProfileDeleteEffects`,
 * which the profile service calls.
 *
 * The gates are closed, opened and raised together: the MongoDB pool and each SQL engine's
 * contexts take the same three calls. A delete refuses every caller of the profile, a cancelled
 * delete allows them again, and an edit raises the revision floor so a caller that read an older
 * revision is refused. A new engine adds its gate to the list.
 */

import { type OperationsModel, USER_CODE_KINDS } from '../../operations/operationsModel';
import { broadcastEvent } from '../../platform/eventBus';
import type { SidebarTreeModel } from '../../sidebar/sidebarTreeModel';
import type { UIStateModel } from '../../workspace/uiState/uiStateModel';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import type { MongoCatalogModel } from '../mongodb/catalog/mongoCatalogModel';
import type { ProfileDeleteEffects } from './profileDeleteEffects';

/** What a gate of a profile's clients does on a delete and an edit. */
export interface ProfileGate {
  refuse(connectionId: string): void;
  allow(connectionId: string): void;
  raiseFloor(connectionId: string, revision: number): void;
}

/** The calls of every gate in `gates`, in order. */
export function profileGates(gates: readonly ProfileGate[]): ProfileGate {
  return {
    refuse: (connectionId) => {
      for (const gate of gates) gate.refuse(connectionId);
    },
    allow: (connectionId) => {
      for (const gate of gates) gate.allow(connectionId);
    },
    raiseFloor: (connectionId, revision) => {
      for (const gate of gates) gate.raiseFloor(connectionId, revision);
    }
  };
}

/** The profile service's delete effects over the runtime's gates and models. */
export function createProfileDeleteEffects(deps: {
  gates: ProfileGate;
  models: {
    operationsModel: OperationsModel;
    workspaceModel: WorkspaceModel;
    catalogModel: MongoCatalogModel;
    sidebarTreeModel: SidebarTreeModel;
    uiStateModel: UIStateModel;
  };
  rejectApprovals: (connectionId: string) => Promise<unknown>;
  forgetResults: (connectionId: string) => void;
}): ProfileDeleteEffects {
  const { gates, models } = deps;
  return {
    closeProfile: (connectionId) => {
      gates.refuse(connectionId);
      return models.operationsModel.closeConnection(connectionId);
    },
    reopenProfile: (connectionId) => {
      gates.allow(connectionId);
      models.operationsModel.reopenConnection(connectionId);
    },
    stopWork: (connectionId) => models.operationsModel.stopProfileWork(connectionId, 'user'),
    endConfiguration: (connectionId, revision) => {
      gates.raiseFloor(connectionId, revision);
      return models.operationsModel.stopProfileWork(connectionId, 'profile-changed');
    },
    stopQueries: (connectionId, revision) => {
      models.operationsModel.raiseProtectionFloor(connectionId, revision);
      return models.operationsModel.stopProfileWork(
        connectionId,
        'protection-changed',
        USER_CODE_KINDS
      );
    },
    closeTabs: (connectionId) => models.workspaceModel.closeProfileTabs(connectionId),
    rejectApprovals: async (connectionId) => {
      await deps.rejectApprovals(connectionId);
    },
    forgetResults: (connectionId) => {
      deps.forgetResults(connectionId);
    },
    broadcast: broadcastEvent,
    markListingsUnverified: (tx, connectionId) =>
      models.catalogModel.markUnverifiedIn(tx, connectionId),
    addSidebarNode: (tx, connectionId) => {
      models.sidebarTreeModel.addItemNodeIn(tx, 'connections', connectionId);
    },
    removeSidebarState: (tx, connectionId) => {
      models.sidebarTreeModel.removeProfileNodesIn(tx, connectionId);
      models.uiStateModel.forgetProfileIn(tx, connectionId);
    }
  };
}
