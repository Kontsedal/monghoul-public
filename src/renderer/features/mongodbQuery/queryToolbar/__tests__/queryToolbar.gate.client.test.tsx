/**
 * The query toolbar is not drawn for a tab a newer version saved: the tab cannot run, and a target
 * change would be a write the repository refuses.
 */
import { signal } from '@kontsedal/olas-core';
import { QueryToolbar } from '@renderer/features/mongodbQuery/queryToolbar';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

const member = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/hooks/useTabMember', () => ({ useTabMember: () => member.api }));
vi.mock('@renderer/features/mongodbQuery/queryToolbar/queryToolbar.bridge', () => ({
  useQueryToolbarBridge: () => ({})
}));
vi.mock('@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view', () => ({
  QueryToolbarView: () => React.createElement('div', { 'data-testid': 'toolbar' })
}));

function fakeMember(record: Record<string, unknown>) {
  member.api = {
    queryTab: signal(record),
    queryToolbar: { connectionId: signal('c1'), dbName: signal('shop') }
  };
}

describe('QueryToolbar', () => {
  it('draws the toolbar for a tab of this build', () => {
    fakeMember({ id: 't1', type: 'query' });
    render(<QueryToolbar tabId="t1" />);
    expect(screen.getByTestId('toolbar')).toBeInTheDocument();
  });

  it('draws nothing for a tab a newer version saved', () => {
    fakeMember({ id: 't1', type: 'query', payloadUnavailable: true });
    render(<QueryToolbar tabId="t1" />);
    expect(screen.queryByTestId('toolbar')).toBeNull();
  });
});
