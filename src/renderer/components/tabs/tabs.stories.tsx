import { TAB_ICON } from '@renderer/components/tabs/tabIcons';
import type { TabType } from '@shared/types';
import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { tabDomId, tabPanelDomId } from './domIds';
import type { TabItem } from './index';
import { Tabs } from './index';

const meta: Meta<typeof Tabs> = {
  title: 'Components/Tabs',
  component: Tabs,
  parameters: { layout: 'padded' }
};

export default meta;
type Story = StoryObj<typeof Tabs>;

function TabsDemo({
  initialTabs,
  initialActive
}: {
  initialTabs: TabItem[];
  initialActive: string;
}) {
  const [tabs, setTabs] = useState(initialTabs);
  const [active, setActive] = useState(initialActive);

  const handleClose = (id: string) => {
    setTabs((prev) => prev.filter((t) => t.id !== id));
    if (active === id) {
      const remaining = tabs.filter((t) => t.id !== id);
      setActive(remaining[0]?.id || '');
    }
  };

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 700,
        border: '1px solid var(--color-border)',
        borderRadius: 8,
        overflow: 'hidden',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      <Tabs
        value={active}
        tabs={tabs.map((t) => ({ ...t, onClose: handleClose }))}
        onChange={(_, id) => setActive(id)}
        onReorder={(ids) => {
          const map = new Map(tabs.map((t) => [t.id, t]));
          setTabs(ids.map((id) => map.get(id)!).filter(Boolean));
        }}
      />
      {/* One panel per tab, not one panel for the active tab: `Tabs` gives every tab an
          `aria-controls` pointing at `tabPanelDomId(tab.id)`, so a demo that renders a single
          shared box would leave every inactive tab pointing at nothing. This is the shape
          `tabPanel.view.tsx` uses — all panels mounted, the inactive ones hidden and `inert` —
          and the story is the place to show it. */}
      {tabs.map((t) => (
        <div
          key={t.id}
          id={tabPanelDomId(t.id)}
          role="tabpanel"
          aria-labelledby={tabDomId(t.id)}
          inert={active !== t.id}
          hidden={active !== t.id}
          style={{
            padding: 24,
            color: 'var(--color-foreground-secondary)',
            fontSize: 13,
            backgroundColor: 'var(--color-background-tertiary)',
            minHeight: 100
          }}
        >
          Active: <strong style={{ color: 'var(--color-foreground)' }}>{active}</strong>
        </div>
      ))}
    </div>
  );
}

export const Default: Story = {
  render: () => (
    <TabsDemo
      initialActive="tab1"
      initialTabs={[
        { id: 'tab1', label: 'find() - users' },
        { id: 'tab2', label: 'aggregate - orders' },
        { id: 'tab3', label: 'Query 3' }
      ]}
    />
  )
};

/**
 * A tab's label, as `tabPanel.view.tsx` builds it: ONE leading glyph whose SHAPE says what kind of
 * tab it is and whose COLOR says which connection it belongs to.
 *
 * `color` draws nothing on its own. The caller renders the mark inside `label`, and `Tabs` reads
 * the field only for the drag preview. It deliberately does not tint the active tab's background
 * or take over the selection underline: selection is application state and looks identical
 * whichever connection a tab belongs to.
 */
const tabLabel = (name: string, type: TabType, color?: string) => {
  const Icon = TAB_ICON[type];
  return (
    <span className="flex items-center gap-1.5">
      <Icon
        size={12}
        className="shrink-0"
        style={{ color: color ?? 'var(--color-foreground-tertiary)' }}
      />
      {name}
    </span>
  );
};

const connectionLabel = (name: string, color: string) => tabLabel(name, 'query', color);

export const WithColors: Story = {
  render: () => (
    <TabsDemo
      initialActive="prod"
      initialTabs={[
        { id: 'prod', label: connectionLabel('Production', '#ef4444'), color: '#ef4444' },
        { id: 'staging', label: connectionLabel('Staging', '#f59e0b'), color: '#f59e0b' },
        { id: 'dev', label: connectionLabel('Development', '#22c55e'), color: '#22c55e' },
        { id: 'local', label: connectionLabel('localhost', '#3b82f6'), color: '#3b82f6' }
      ]}
    />
  )
};

/**
 * `busy` draws the indeterminate sweep on the tab's TOP edge — the bottom belongs to the selection
 * underline, and the two cannot share it. The story keeps one busy tab ACTIVE and one INACTIVE on
 * purpose: the inactive one is the case the signal exists for, since you run a query and then
 * switch away from it.
 */
export const Busy: Story = {
  render: () => (
    <TabsDemo
      initialActive="running-active"
      initialTabs={[
        {
          id: 'running-active',
          label: connectionLabel('orders', '#ef4444'),
          color: '#ef4444',
          busy: true
        },
        {
          id: 'running-idle',
          label: connectionLabel('payments agg', '#ef4444'),
          color: '#ef4444',
          busy: true
        },
        { id: 'settled', label: connectionLabel('users.find', '#3b82f6'), color: '#3b82f6' }
      ]}
    />
  )
};

export const ManyTabs: Story = {
  render: () => (
    <TabsDemo
      initialActive="tab1"
      initialTabs={Array.from({ length: 12 }, (_, i) => ({
        id: `tab${i + 1}`,
        label: `Query ${i + 1} - ${['users', 'orders', 'products', 'sessions', 'logs', 'events'][i % 6]}`
      }))}
    />
  )
};

export const WithDisabled: Story = {
  render: () => (
    <TabsDemo
      initialActive="tab1"
      initialTabs={[
        { id: 'tab1', label: 'Active Tab' },
        { id: 'tab2', label: 'Running...', disabled: true },
        { id: 'tab3', label: 'Another Tab' }
      ]}
    />
  )
};

/**
 * A tab being renamed beside two at rest. The point is geometry, which happy-dom cannot measure:
 * the renaming tab must match its neighbours' height and its own title's width. As in
 * `tabPanel.view.tsx`, the title stays in `label` as `invisible` (giving the size), and the input
 * goes in `renaming`, drawn outside the tab's `<button>` (an input inside a button is invalid).
 */
export const Renaming: Story = {
  render: () => (
    <TabsDemo
      initialActive="renaming"
      initialTabs={[
        { id: 'resting', label: 'find() - users' },
        {
          id: 'renaming',
          label: (
            <span className="min-w-0">
              <span className="block truncate text-xs invisible" aria-hidden>
                aggregate - orders
              </span>
            </span>
          ),
          renaming: (
            <input
              defaultValue="aggregate - orders"
              className="w-full min-w-0 truncate text-xs border rounded px-1 py-0.5 focus:outline-none bg-background-secondary border-primary text-foreground"
              aria-label="Tab name"
            />
          )
        },
        { id: 'other', label: 'Query 3' }
      ]}
    />
  )
};

/**
 * Every tab type, beside the same type on three connections. The two axes the one mark carries.
 *
 * `.wiki/guides/ui-guide.md`: a state you cannot look at is a state you do not check.
 *
 * The top row is SHAPE with no connection. The bottom row is COLOR: one type, three connections,
 * plus the same type on a connection with no color at all — which is the default, since
 * `connectionModal.form.ts` starts a new connection at `''`.
 */
export const TabTypes: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <TabsDemo
        initialActive="query"
        initialTabs={[
          { id: 'query', label: tabLabel('orders · find', 'query'), text: 'orders · find' },
          { id: 'markdown', label: tabLabel('Incident runbook', 'markdown') },
          { id: 'json', label: tabLabel('sample · document', 'json-viewer') },
          { id: 'monitor', label: tabLabel('Cluster · Production', 'cluster-monitor') },
          { id: 'users', label: tabLabel('Users · Production', 'user-management') }
        ]}
      />
      <TabsDemo
        initialActive="prod"
        initialTabs={[
          { id: 'prod', label: tabLabel('orders · find', 'query', '#ef4444'), color: '#ef4444' },
          { id: 'staging', label: tabLabel('orders · find', 'query', '#f59e0b'), color: '#f59e0b' },
          { id: 'dev', label: tabLabel('orders · find', 'query', '#22c55e'), color: '#22c55e' },
          { id: 'none', label: tabLabel('orders · find', 'query') }
        ]}
      />
    </div>
  )
};
