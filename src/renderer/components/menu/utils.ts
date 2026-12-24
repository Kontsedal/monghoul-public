import type { ReactNode } from 'react';
import type { MenuItem, MenuSection } from './menu.types';

export function createMenuItem(
  id: string,
  label: ReactNode,
  options?: {
    icon?: ReactNode;
    shortcut?: string;
    disabled?: boolean;
    onClick?: (e: React.MouseEvent | KeyboardEvent) => void;
    danger?: boolean;
    active?: boolean;
    action?: {
      icon: ReactNode;
      onClick: (e: React.MouseEvent) => void;
      label?: string;
    };
    children?: MenuItem[];
    featureId?: string;
  }
): MenuItem {
  return {
    id,
    label,
    icon: options?.icon,
    shortcut: options?.shortcut,
    disabled: options?.disabled,
    onClick: options?.onClick,
    danger: options?.danger,
    active: options?.active,
    action: options?.action,
    children: options?.children,
    featureId: options?.featureId
  };
}

export function createMenuSection(id: string, items: MenuItem[]): MenuSection {
  return {
    id,
    items
  };
}

/** Drops the sections that hold no item. */
export function buildMenuSections(sections: MenuSection[]): MenuSection[] {
  return sections.filter((section) => section.items.length > 0);
}
