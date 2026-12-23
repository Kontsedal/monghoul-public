import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { MdSecurity, MdStorage } from 'react-icons/md';
import { describe, expect, it, vi } from 'vitest';

const tabs: ModalTab[] = [
  { key: 'general', label: 'General', icon: MdStorage },
  { key: 'security', label: 'Security', icon: MdSecurity, hasError: true }
];

describe('ModalTabBar', () => {
  it('renders all tabs', () => {
    render(<ModalTabBar tabs={tabs} activeTab="general" onTabChange={() => {}} />);
    expect(screen.getByRole('tab', { name: /General/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Security/ })).toBeInTheDocument();
  });

  // A tab bar is a control, like a segmented group: it takes the control edge.
  it('draws its edge with the control edge token, in both sizes', () => {
    const { unmount } = render(
      <ModalTabBar tabs={tabs} activeTab="general" onTabChange={() => {}} />
    );
    expect(screen.getByRole('tablist')).toHaveClass('border-[var(--color-border-control)]');
    unmount();
    render(<ModalTabBar size="compact" tabs={tabs} activeTab="general" onTabChange={() => {}} />);
    expect(screen.getByRole('tablist')).toHaveClass('border-[var(--color-border-control)]');
  });

  it('calls onTabChange with the tab key on click', () => {
    const onTabChange = vi.fn();
    render(<ModalTabBar tabs={tabs} activeTab="general" onTabChange={onTabChange} />);
    fireEvent.click(screen.getByRole('tab', { name: /Security/ }));
    expect(onTabChange).toHaveBeenCalledWith('security');
  });

  it('compact: one row that scrolls, tabs at their own width, a tooltip and no icon', () => {
    render(
      <ModalTabBar
        size="compact"
        ariaLabel="Script results"
        tabs={[{ key: 'result:0', label: 'Result 1', title: 'Result 1: statement 1, SELECT' }]}
        activeTab="result:0"
        onTabChange={() => {}}
      />
    );
    expect(screen.getByRole('tablist', { name: 'Script results' })).toHaveClass('overflow-x-auto');
    const tab = screen.getByRole('tab', { name: 'Result 1' });
    expect(tab).toHaveAttribute('title', 'Result 1: statement 1, SELECT');
    expect(tab).toHaveClass('shrink-0');
    expect(tab.querySelector('svg')).toBeNull();
  });
});
