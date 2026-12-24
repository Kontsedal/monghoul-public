import { Menu } from '@renderer/components/menu';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Control visibility through a mutable set of hidden ids.
const hidden = new Set<string>();
vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    isVisible: (id: string) => !hidden.has(id),
    isLoaded: true,
    visibility: {},
    setVisible: () => {}
  })
}));

import { FeatureVisible } from '@renderer/featureVisibility/featureVisible';

afterEach(() => {
  cleanup();
  hidden.clear();
});

describe('Menu visibility filtering', () => {
  it('renders nothing when every item is filtered out', () => {
    hidden.add('ctx.gone');
    render(
      <Menu
        open
        position={{ x: 0, y: 0 }}
        onClose={() => {}}
        sections={[{ id: 's', items: [{ id: 'a', label: 'Gone', featureId: 'ctx.gone' }] }]}
      />
    );
    expect(screen.queryByText('Gone')).toBeNull();
    expect(screen.queryByTestId('context-menu')).toBeNull();
  });

  it('renders the menu when at least one item is visible', () => {
    render(
      <Menu
        open
        position={{ x: 0, y: 0 }}
        onClose={() => {}}
        sections={[{ id: 's', items: [{ id: 'a', label: 'Keep' }] }]}
      />
    );
    expect(screen.queryByText('Keep')).not.toBeNull();
  });
});

describe('FeatureVisible', () => {
  it('renders children when the feature is visible (default)', () => {
    render(
      <FeatureVisible id="footer.mcp">
        <span>visible-content</span>
      </FeatureVisible>
    );
    expect(screen.queryByText('visible-content')).not.toBeNull();
  });

  it('renders the fallback when the feature is hidden', () => {
    hidden.add('footer.mcp');
    render(
      <FeatureVisible id="footer.mcp" fallback={<span>fallback-content</span>}>
        <span>visible-content</span>
      </FeatureVisible>
    );
    expect(screen.queryByText('visible-content')).toBeNull();
    expect(screen.queryByText('fallback-content')).not.toBeNull();
  });
});
