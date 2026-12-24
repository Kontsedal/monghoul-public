import { TagList } from '@renderer/primitives/form/tagList/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('TagList', () => {
  it('renders nothing when empty', () => {
    const { container } = render(<TagList items={[]} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders each item', () => {
    const { container } = render(<TagList items={['alpha', 'beta']} onRemove={() => {}} />);
    expect(container).toHaveTextContent('alpha');
    expect(container).toHaveTextContent('beta');
  });

  it('calls onRemove with the item', () => {
    const onRemove = vi.fn();
    render(<TagList items={['alpha']} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from list' }));
    expect(onRemove).toHaveBeenCalledWith('alpha');
  });
});
