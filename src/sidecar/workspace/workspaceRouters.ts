/** The window, its panels and tabs, the UI state, the themes and telemetry. */
import type { RouterDependencies } from '../routerDependencies';
import { createTelemetryRouter } from '../telemetry/telemetryRouter';
import { createThemesRouter } from '../themes/themes';
import {
  createPanelRouter,
  createUIStateRouter,
  createWindowRouter,
  createWorkspaceRouter
} from './workspace';

/** The window, its panels and tabs, the UI state, the themes and telemetry. */
export function workspaceRouters(
  deps: Pick<RouterDependencies, 'workspaceModel' | 'uiStateModel' | 'telemetry' | 'themesModel'>
) {
  const { workspaceModel, uiStateModel } = deps;
  return {
    workspace: createWorkspaceRouter({ workspaceModel, uiStateModel }),
    uiState: createUIStateRouter({ uiStateModel, telemetry: deps.telemetry }),
    telemetry: createTelemetryRouter(),
    panel: createPanelRouter({ workspaceModel }),
    window: createWindowRouter({ workspaceModel }),
    themes: createThemesRouter({ themesModel: deps.themesModel })
  };
}
