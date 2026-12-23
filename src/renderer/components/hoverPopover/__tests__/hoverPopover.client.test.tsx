import { HoverPopover } from '@renderer/components/hoverPopover/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('HoverPopover', () => {
  it('renders its trigger children', () => {
    render(
      <HoverPopover content={<span>card</span>}>
        <button type="button">trigger</button>
      </HoverPopover>
    );
    expect(screen.getByText('trigger')).toBeInTheDocument();
  });

  it('shows the content on hover', async () => {
    render(
      <HoverPopover content={<span>card content</span>} delay={0}>
        <button type="button">trigger</button>
      </HoverPopover>
    );
    const wrapper = screen.getByText('trigger').parentElement;
    if (!wrapper) throw new Error('wrapper not found');
    fireEvent.mouseEnter(wrapper);
    expect(await screen.findByText('card content')).toBeInTheDocument();
  });
});
