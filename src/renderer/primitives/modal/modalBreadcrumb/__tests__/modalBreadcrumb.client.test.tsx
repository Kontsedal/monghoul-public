import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb/index';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('ModalBreadcrumb', () => {
  it('renders nothing for empty segments', () => {
    const { container } = render(<ModalBreadcrumb segments={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders all segment labels', () => {
    const { container } = render(
      <ModalBreadcrumb segments={[{ label: 'conn' }, { label: 'db' }, { label: 'coll' }]} />
    );
    expect(container).toHaveTextContent('conn');
    expect(container).toHaveTextContent('db');
    expect(container).toHaveTextContent('coll');
  });
});
