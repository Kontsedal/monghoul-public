import { ModalContent } from '@renderer/primitives/modal/modalContent/index';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('ModalContent', () => {
  it('renders its children', () => {
    render(
      <ModalContent>
        <p>body content</p>
      </ModalContent>
    );
    expect(screen.getByText('body content')).toBeInTheDocument();
  });
});
