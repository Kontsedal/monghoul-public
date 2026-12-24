import {
  HiddenRolesBadge,
  RoleBadge,
  RoleRiskChip
} from '@renderer/features/userManagement/components/roleBadge';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The role chip is a soft chip with a neutral label, and only its glyph has the grade colour.
 *
 * `themeContrast.client.test.ts` holds the tokens: each text tier at 4.5:1 on `backgroundTertiary`, and
 * each status token at 3:1 there. That gate is true for this chip only while the chip uses those
 * tokens, so this file pins them.
 */
describe('RoleBadge', () => {
  it('draws a neutral label on the tertiary ground, with no edge', () => {
    render(<RoleBadge role={{ role: 'readWrite', db: 'shop' }} showDb />);
    const chip = screen.getByTestId('role-chip');
    expect(chip.className).toContain('bg-background-tertiary');
    expect(chip.className).toContain('text-foreground');
    expect(chip.className).not.toContain('border');
    // The label takes no status colour: a status colour on a fill falls under 4.5:1.
    expect(chip.style.color).toBe('');
  });

  it.each([
    ['root', 'admin', 'var(--color-error)'],
    ['readWrite', 'write', 'var(--color-warning)'],
    ['read', 'read', 'var(--color-info)'],
    ['legacyMigrator', 'unknown', 'var(--color-foreground-secondary)']
  ])('gives %s the %s glyph colour, and a glyph', (role, risk, color) => {
    render(<RoleBadge role={{ role, db: 'admin' }} showDb={false} />);
    const chip = screen.getByTestId('role-chip');
    expect(chip).toHaveAttribute('data-risk', risk);
    const holder = chip.querySelector<HTMLElement>('span:has(> svg)');
    if (!holder) throw new Error('the chip has no glyph');
    expect(holder.style.color).toBe(color);
  });

  it('draws the database as a dim suffix only when asked', () => {
    const { rerender } = render(<RoleBadge role={{ role: 'read', db: 'analytics' }} showDb />);
    const suffix = screen.getByText('@analytics');
    expect(suffix.className).toContain('text-foreground-secondary');
    expect(screen.getByTestId('role-chip')).toHaveTextContent('read@analytics');

    rerender(<RoleBadge role={{ role: 'read', db: 'analytics' }} showDb={false} />);
    expect(screen.queryByText('@analytics')).toBeNull();
  });

  it('says the grade in the title and in a hidden word, so colour is not the only carrier', () => {
    render(<RoleBadge role={{ role: 'root', db: 'admin' }} showDb={false} />);
    const chip = screen.getByTestId('role-chip');
    expect(chip).toHaveAttribute('title', expect.stringContaining('Controls access'));
    expect(chip.querySelector('.sr-only')).toHaveTextContent('admin');
  });
});

describe('HiddenRolesBadge', () => {
  it('takes the loudest hidden grade and lists every hidden role in its title', () => {
    render(
      <HiddenRolesBadge
        hidden={[
          { role: 'read', db: 'logs' },
          { role: 'dbOwner', db: 'shop' }
        ]}
      />
    );
    const chip = screen.getByTestId('role-chip');
    expect(chip).toHaveAttribute('data-risk', 'admin');
    expect(chip).toHaveAttribute('title', 'read@logs, dbOwner@shop');
    expect(chip).toHaveTextContent('+2');
  });
});

describe('RoleRiskChip', () => {
  it('prints the grade word in the same chip', () => {
    render(<RoleRiskChip role={{ role: 'backup', db: 'admin' }} />);
    const chip = screen.getByTestId('role-chip');
    expect(chip).toHaveTextContent('read-only');
    expect(chip.className).toContain('bg-background-tertiary');
  });
});
