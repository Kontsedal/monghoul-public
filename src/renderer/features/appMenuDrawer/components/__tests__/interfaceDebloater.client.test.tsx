import {
  InterfaceDebloater,
  VIEW_LOCK_TITLE
} from '@renderer/features/appMenuDrawer/components/interfaceDebloater';
import {
  CHART_VIEW_FEATURE_ID,
  FEATURE_GROUPS,
  FEATURE_REGISTRY
} from '@renderer/featureVisibility/featureRegistry';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A stand-in for `Switch` that KEEPS the name props: a double that drops the prop under test
 * deletes the claim, and every switch here would pass with an empty accessible name. The real
 * `Switch` turns `ariaLabel` into `aria-label` when it has no `label`, and `switch.client.test.tsx` pins
 * that half.
 */
vi.mock('@renderer/primitives/form/switch', () => ({
  Switch: (props: {
    checked: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
    label?: string;
    ariaLabel?: string;
    'data-testid'?: string;
  }) =>
    React.createElement('input', {
      type: 'checkbox',
      role: 'switch',
      'aria-label': props.label === undefined ? props.ariaLabel : undefined,
      'data-testid': props['data-testid'],
      checked: props.checked,
      disabled: props.disabled,
      onChange: () => props.onChange(!props.checked)
    })
}));

const renderDebloater = (over: Partial<React.ComponentProps<typeof InterfaceDebloater>> = {}) => {
  const spies = {
    isVisible: vi.fn(() => true),
    setVisible: vi.fn(),
    canHide: vi.fn(() => true)
  };
  const view = render(<InterfaceDebloater {...spies} {...over} />);
  return { ...view, ...spies };
};

describe('InterfaceDebloater', () => {
  it('renders every group in the registry with its explanation', () => {
    renderDebloater();

    for (const { group, description } of FEATURE_GROUPS) {
      expect(screen.getByText(group)).toBeInTheDocument();
      expect(screen.getByText(description)).toBeInTheDocument();
    }
  });

  /**
   * Group headings are UPPERCASE, as `.wiki/guides/ui-guide.md` says for a heading above a group:
   * these are section titles a user scans down a list, not field
   * names beside a value. The SUBGROUP headings below them keep sentence case, so the two
   * levels stay distinguishable. Pinned because `token-lint.ts` only bans the
   * `uppercase tracking-wider` pair and this carries no tracking.
   */
  it('sets its group headings in uppercase, and leaves subgroups alone', () => {
    renderDebloater();

    const first = FEATURE_GROUPS[0]!;
    expect(screen.getByText(first.group)).toHaveClass('uppercase');

    const subgroup = FEATURE_REGISTRY.find((f) => f.subgroup)?.subgroup;
    expect(subgroup).toBeDefined();
    expect(screen.getAllByText(subgroup!)[0]).not.toHaveClass('uppercase');
  });

  it('offers a toggle for every registered feature', () => {
    renderDebloater();

    for (const feature of FEATURE_REGISTRY) {
      expect(screen.getByTestId(`feature-toggle-${feature.id}`)).toBeInTheDocument();
    }
  });

  it('names every switch after its feature, for a screen reader', () => {
    renderDebloater();

    for (const feature of FEATURE_REGISTRY) {
      expect(screen.getByTestId(`feature-toggle-${feature.id}`)).toHaveAccessibleName(
        feature.label
      );
    }
    expect(screen.getAllByRole('switch')).toHaveLength(FEATURE_REGISTRY.length);
  });

  it('labels each feature and shows the note when it has one', () => {
    renderDebloater();

    const withDescription = FEATURE_REGISTRY.find((f) => f.description)!;
    expect(screen.getAllByText(withDescription.label).length).toBeGreaterThan(0);
    expect(screen.getAllByText(withDescription.description!).length).toBeGreaterThan(0);
  });

  it('groups the long context-menu list under its subgroup headings', () => {
    renderDebloater();

    const subgroups = [...new Set(FEATURE_REGISTRY.map((f) => f.subgroup).filter(Boolean))];
    expect(subgroups.length).toBeGreaterThan(0);
    for (const subgroup of subgroups) {
      expect(screen.getAllByText(subgroup!).length).toBeGreaterThan(0);
    }
  });

  it('reflects each feature’s current visibility', () => {
    const hidden = new Set(['footer.logs', 'footer.mcp']);
    renderDebloater({ isVisible: (id) => !hidden.has(id) });

    expect(screen.getByTestId('feature-toggle-footer.logs')).not.toBeChecked();
    expect(screen.getByTestId('feature-toggle-footer.mcp')).not.toBeChecked();
    expect(screen.getByTestId('feature-toggle-footer.hotkeys')).toBeChecked();
  });

  it('hides a visible feature and re-shows a hidden one', () => {
    const { setVisible } = renderDebloater({ isVisible: (id) => id !== 'footer.logs' });

    fireEvent.click(screen.getByTestId('feature-toggle-footer.hotkeys'));
    expect(setVisible).toHaveBeenCalledWith('footer.hotkeys', false);

    fireEvent.click(screen.getByTestId('feature-toggle-footer.logs'));
    expect(setVisible).toHaveBeenLastCalledWith('footer.logs', true);
  });

  it('locks the last remaining result view on, and says why', () => {
    const lastView = FEATURE_REGISTRY.find(
      (f) => f.group === 'Result views' && f.id !== CHART_VIEW_FEATURE_ID
    )!;
    const { setVisible } = renderDebloater({ canHide: (id) => id !== lastView.id });

    const toggle = screen.getByTestId(`feature-toggle-${lastView.id}`);
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(setVisible).not.toHaveBeenCalled();

    expect(screen.getByTitle(VIEW_LOCK_TITLE)).toBeInTheDocument();
  });

  it('leaves an already-hidden feature switchable even when it cannot be hidden', () => {
    const target = FEATURE_REGISTRY.find((f) => f.group === 'Result views')!;
    const { setVisible } = renderDebloater({
      isVisible: (id) => id !== target.id,
      canHide: () => false
    });

    // `locked` only bites a feature that is currently on — turning one back ON is always fine.
    const toggle = screen.getByTestId(`feature-toggle-${target.id}`);
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    expect(setVisible).toHaveBeenCalledWith(target.id, true);
  });

  it('adds no lock explanation while nothing is locked', () => {
    renderDebloater();
    expect(screen.queryByTitle(VIEW_LOCK_TITLE)).toBeNull();
  });
});

describe('the Interface page and the engines (2.1.0)', () => {
  it('tags a part of some engines, and no part of every engine', () => {
    renderDebloater();
    const tags = (id: string) => screen.queryByTestId(`feature-engine-${id}`)?.textContent ?? null;
    expect(tags('ctx.sidebar.copyDdl')).toBe('Engines: SQL');
    expect(tags('ctx.sidebar.databaseMap')).toBe('Engines: MongoDB, SQL');
    expect(tags('ctx.redis.deleteMatching')).toBe('Engines: Redis');
    expect(tags('footer.logs')).toBeNull();
  });

  it('shows every switch under All engines', () => {
    renderDebloater({ engine: 'all' });
    expect(screen.getAllByRole('switch')).toHaveLength(FEATURE_REGISTRY.length);
  });

  it("shows one engine's parts and the parts of every engine, and leaves out an empty group", () => {
    const redis = renderDebloater({ engine: 'redis' });
    expect(screen.getByTestId('feature-toggle-ctx.redis.deleteMatching')).toBeInTheDocument();
    expect(screen.getByTestId('feature-toggle-footer.logs')).toBeInTheDocument();
    expect(screen.queryByTestId('feature-toggle-ctx.sidebar.copyDdl')).toBeNull();
    expect(screen.queryByTestId('feature-toggle-editor.aggregationBuilder')).toBeNull();
    redis.unmount();

    renderDebloater({ engine: 'mongodb' });
    // No part of the Redis keys subgroup is MongoDB's, so its heading goes with it.
    expect(screen.queryByText('Redis keys')).toBeNull();
  });
});
