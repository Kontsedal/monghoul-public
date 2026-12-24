import { SearchInput } from '@renderer/primitives/form/searchInput/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('SearchInput', () => {
  it('names the field from `aria-label`, which is required', () => {
    render(<SearchInput aria-label="Filter fields" value="" onChange={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Filter fields' })).toBeInTheDocument();
  });

  it('forwards typing through the native onChange', () => {
    const onChange = vi.fn();
    render(<SearchInput aria-label="Search" value="" onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ab' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('forwards a ref to the field itself, not the box', () => {
    // The sidebar focuses and blurs this ref on Escape, so it has to be the input.
    const ref = createRef<HTMLInputElement>();
    render(<SearchInput ref={ref} aria-label="Search" value="" onChange={vi.fn()} />);
    expect(ref.current).toBe(screen.getByRole('textbox'));
  });

  describe('the clear button', () => {
    it('appears only once there is something to clear', () => {
      const { rerender } = render(
        <SearchInput aria-label="Search" value="" onChange={vi.fn()} onClear={vi.fn()} />
      );
      expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

      rerender(<SearchInput aria-label="Search" value="x" onChange={vi.fn()} onClear={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
    });

    it('stays away entirely when the caller offers no `onClear`', () => {
      // A popover search that is discarded when the popover closes has nothing to clear, and two
      // ways to clear one field is the kind of thing this primitive exists to stop.
      render(<SearchInput aria-label="Search" value="something" onChange={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    });

    it('calls onClear when pressed', () => {
      const onClear = vi.fn();
      render(<SearchInput aria-label="Search" value="x" onChange={vi.fn()} onClear={onClear} />);
      fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
      expect(onClear).toHaveBeenCalledOnce();
    });
  });

  it('renders a trailing node inside the box, before the clear button', () => {
    render(
      <SearchInput
        aria-label="Filter sidebar items"
        value="db"
        onChange={vi.fn()}
        onClear={vi.fn()}
        trailing={<span>7</span>}
      />
    );
    const box = screen.getByRole('textbox').parentElement!;
    const order = Array.from(box.children).map((el) => el.tagName.toLowerCase());
    // icon, field, count, clear — the count sits with the term it counts.
    expect(order).toEqual(['svg', 'input', 'span', 'button']);
  });

  describe('sizes and variants', () => {
    it('takes the same three heights as Input and Select', () => {
      const heightOf = (size: 'xs' | 'sm' | 'md') => {
        const { unmount } = render(
          <SearchInput aria-label="Search" searchSize={size} value="" onChange={vi.fn()} />
        );
        const className = screen.getByRole('textbox').parentElement!.className;
        unmount();
        return className;
      };
      expect(heightOf('xs')).toContain('h-6');
      expect(heightOf('sm')).toContain('h-7');
      expect(heightOf('md')).toContain('h-9');
    });

    it('drops the border and the fill in the `plain` variant', () => {
      render(<SearchInput aria-label="Search" variant="plain" value="" onChange={vi.fn()} />);
      const box = screen.getByRole('textbox').parentElement!;
      expect(box.className).not.toContain('bg-background-secondary');
      expect(box.className).toContain('bg-transparent');
    });

    it('keeps the box but softens the resting border in the `quiet` variant', () => {
      render(<SearchInput aria-label="Search" variant="quiet" value="" onChange={vi.fn()} />);
      const box = screen.getByRole('textbox').parentElement!;
      // The fill and the shape stay — this is not `plain`.
      expect(box.className).toContain('bg-background-secondary');
      // The stroke is the divider hairline, not the 3:1 control border.
      expect(box.className).toContain('border-border');
      expect(box.className).not.toContain('--color-border-control');
      // Focus still lights it to primary, so the focus indicator keeps its contrast.
      expect(box.className).toContain('focus-within:border-primary');
    });

    it('lights the box from focus-within, since the input inside it is borderless', () => {
      render(<SearchInput aria-label="Search" value="" onChange={vi.fn()} />);
      const box = screen.getByRole('textbox').parentElement!;
      expect(box.className).toContain('focus-within:ring-1');
      expect(box.className).toContain('focus-within:border-primary');
    });
  });
});
