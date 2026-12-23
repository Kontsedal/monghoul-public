import { TabPanelView } from './tabPanel.view';
import { type TabPanelProps, useTabPanelController } from './useTabPanelController';

export function TabPanel(props: TabPanelProps) {
  const controller = useTabPanelController(props);
  return <TabPanelView controller={controller} />;
}
