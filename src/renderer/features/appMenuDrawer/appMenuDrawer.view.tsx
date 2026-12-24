import { Drawer } from '@renderer/components/drawer';
import type {
  AppMenuDrawerController,
  AppMenuTab
} from '@renderer/features/appMenuDrawer/appMenuDrawer.types';
import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { memo } from 'react';
import { MdDashboardCustomize, MdTune } from 'react-icons/md';
import { GeneralSettings } from './components/generalSettings';
import { InterfaceSettings } from './components/interfaceSettings';

const TABS: ModalTab[] = [
  { key: 'general', label: 'General', icon: MdTune, testId: 'settings-tab-general' },
  {
    key: 'interface',
    label: 'Interface',
    icon: MdDashboardCustomize,
    testId: 'settings-tab-interface'
  }
];

export const AppMenuDrawerView = memo(function AppMenuDrawerView({
  controller
}: {
  controller: AppMenuDrawerController;
}) {
  const { activeTab, setActiveTab } = controller;

  return (
    <Drawer
      id="app-menu"
      title="Settings"
      ariaLabel="Settings"
      narrowSummary={
        <p className="text-11 leading-snug text-foreground-secondary">
          {TABS.find((tab) => tab.key === activeTab)?.label} settings. Widen this panel to change
          them.
        </p>
      }
    >
      <div className="px-3 py-2.5 shrink-0">
        <ModalTabBar
          ariaLabel="Settings sections"
          tabs={TABS}
          activeTab={activeTab}
          onTabChange={(t) => setActiveTab(t as AppMenuTab)}
        />
      </div>

      <div className="flex-1 overflow-y-auto">
        {activeTab === 'general' && <GeneralSettings controller={controller} />}

        {activeTab === 'interface' && <InterfaceSettings controller={controller} />}
      </div>
    </Drawer>
  );
});
