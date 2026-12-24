import { RolePicker } from '@renderer/features/userManagement/components/rolePicker';
import type { MongoRole } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * Built-in or custom is a KIND, so the picker paints neither with `--color-primary`. Every chip is
 * a role the user chose and looks like the others; the kind is in the chip's title and in the
 * option's words.
 */
const role = (name: string, isBuiltin: boolean): MongoRole => ({
  role: name,
  db: 'shop',
  isBuiltin,
  roles: [],
  inheritedRoles: []
});
const ROLES = [role('read', true), role('reporter', false), role('auditor', false)];

describe('RolePicker', () => {
  it('draws a custom role chip as a built-in one, with the kind in its title', () => {
    render(
      <RolePicker
        availableRoles={ROLES}
        value={[
          { role: 'read', db: 'shop' },
          { role: 'reporter', db: 'shop' }
        ]}
        onChange={vi.fn()}
      />
    );
    const custom = screen.getByTitle('reporter@shop · custom role');
    const builtin = screen.getByTitle('read@shop · built-in role');
    expect(custom.className).toBe(builtin.className);
    expect(custom.getAttribute('style') ?? '').not.toContain('--color-primary');
  });

  it('says the kind of an option in words, with no colour mark', () => {
    const { container } = render(
      <RolePicker availableRoles={ROLES} value={[]} onChange={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getAllByText('shop · custom')).toHaveLength(2);
    expect(container.ownerDocument.body.innerHTML).not.toContain('var(--color-primary)');
  });
});
