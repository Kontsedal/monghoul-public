import { TabContent } from '@renderer/workspace/tabContent/index';
import { TAB_TYPES } from '@shared/tabTypes';
import type { Tab, TabStripItem } from '@shared/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * Each tab view stubbed with one that names itself and echoes its props, so the dispatch through
 * the presentation registry is visible: the right view, with the tab's ID and its active flag.
 */
const stub = (name: string) => ({
  default: ({ tabId, isActive }: { tabId: string; isActive?: boolean }) => {
    if (tabId === 'crash') throw new Error('a broken view');
    return <div>{`${name}:${tabId}:${String(isActive)}`}</div>;
  }
});
vi.mock('@renderer/features/mongodbQuery', () => stub('query-view'));
vi.mock('@renderer/features/markdownViewer', () => stub('markdown-view'));
vi.mock('@renderer/features/jsonViewer', () => stub('json-view'));
vi.mock('@renderer/features/clusterMonitor', () => stub('monitor-view'));
vi.mock('@renderer/features/userManagement', () => stub('users-view'));
vi.mock('@renderer/features/databaseMap', () => stub('map-view'));
vi.mock('@renderer/features/sqlQuery', () => stub('sql-view'));
vi.mock('@renderer/features/redis', () => stub('redis-view'));

const VIEW_OF: Record<(typeof TAB_TYPES)[number], string> = {
  query: 'query-view',
  markdown: 'markdown-view',
  'json-viewer': 'json-view',
  'cluster-monitor': 'monitor-view',
  'user-management': 'users-view',
  'database-map': 'map-view',
  'provider-query': 'sql-view',
  redis: 'redis-view'
};

describe('TabContent', () => {
  it('renders a fallback for an unknown tab type', () => {
    render(<TabContent tab={{ type: 'not-a-real-type' } as unknown as Tab} />);
    expect(screen.getByText('Unknown tab type')).toBeInTheDocument();
  });

  it('a view that throws shows the crash screen in its tab, and the next tab still works', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <>
        <TabContent tab={{ id: 'crash', type: 'markdown' } as TabStripItem} isActive={true} />
        <TabContent tab={{ id: 'fine', type: 'query' } as TabStripItem} isActive={false} />
      </>
    );
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(await screen.findByText('query-view:fine:false')).toBeInTheDocument();
    quiet.mockRestore();
  });

  it.each(TAB_TYPES)('renders the %s view with the tab ID and its active flag', async (type) => {
    const tab = { id: `tab-${type}`, type } as TabStripItem;
    const { rerender } = render(<TabContent tab={tab} isActive={true} />);
    const view = VIEW_OF[type];
    expect(await screen.findByText(`${view}:tab-${type}:true`)).toBeInTheDocument();
    rerender(<TabContent tab={tab} isActive={false} />);
    expect(await screen.findByText(`${view}:tab-${type}:false`)).toBeInTheDocument();
  });
});
