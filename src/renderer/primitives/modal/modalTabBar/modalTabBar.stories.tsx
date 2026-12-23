import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { MdCloud, MdLink, MdLock, MdSettings, MdTune, MdVpnKey } from 'react-icons/md';
import type { ModalTab } from './index';
import { ModalTabBar } from './index';

const meta: Meta<typeof ModalTabBar> = {
  title: 'Components/ModalTabBar',
  component: ModalTabBar
};

export default meta;
type Story = StoryObj<typeof ModalTabBar>;

function ModalTabBarDemo({ tabs }: { tabs: ModalTab[] }) {
  const [active, setActive] = useState(tabs[0]!.key);
  return (
    <div style={{ width: 500 }}>
      <ModalTabBar tabs={tabs} activeTab={active} onTabChange={setActive} />
    </div>
  );
}

export const ConnectionTabs: Story = {
  render: () => (
    <ModalTabBarDemo
      tabs={[
        { key: 'general', label: 'General', icon: MdCloud },
        { key: 'auth', label: 'Auth', icon: MdLock },
        { key: 'ssh', label: 'SSH Tunnel', icon: MdVpnKey },
        { key: 'tls', label: 'TLS/SSL', icon: MdLink },
        { key: 'advanced', label: 'Advanced', icon: MdSettings }
      ]}
    />
  )
};

export const WithIndicators: Story = {
  render: () => (
    <ModalTabBarDemo
      tabs={[
        { key: 'general', label: 'General', icon: MdCloud, indicator: true },
        { key: 'auth', label: 'Auth', icon: MdLock },
        { key: 'options', label: 'Options', icon: MdTune, hasError: true },
        { key: 'advanced', label: 'Advanced', icon: MdSettings }
      ]}
    />
  )
};

export const ThreeTabs: Story = {
  render: () => (
    <ModalTabBarDemo
      tabs={[
        { key: 'export', label: 'Export', icon: MdCloud },
        { key: 'options', label: 'Options', icon: MdSettings },
        { key: 'preview', label: 'Preview', icon: MdTune }
      ]}
    />
  )
};
