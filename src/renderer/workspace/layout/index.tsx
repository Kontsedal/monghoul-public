import { useWorkspaceLayoutController } from './useWorkspaceLayoutController';
import { WorkspaceLayoutView } from './workspaceLayout.view';

export function WorkspaceLayout(props: Parameters<typeof useWorkspaceLayoutController>[0]) {
  const controller = useWorkspaceLayoutController(props);
  return <WorkspaceLayoutView controller={controller} />;
}
