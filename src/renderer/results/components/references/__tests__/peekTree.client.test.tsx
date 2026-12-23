import { PeekTree } from '@renderer/results/components/references/peekTree';
import {
  type ReferenceLinks,
  ReferenceLinksContext
} from '@renderer/results/components/references/referenceLinks';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const COUNTRY = { $oid: '66a1c40de4b0a9f3d1c40c01' };
const FRIEND = { $oid: '66a1c40de4b0a9f3d1c40b44' };

const CUSTOMER = {
  _id: { $oid: '66a1c40de4b0a9f3d1c40b12' },
  name: 'Lena Hoffmann',
  referredBy: FRIEND,
  address: { city: 'Leipzig', countryId: COUNTRY },
  orders: [{ sku: 'A-1' }, { sku: 'B-2' }]
};

function inPeek(document: Record<string, unknown>) {
  const follow = vi.fn<ReferenceLinks['follow']>();
  const links: ReferenceLinks = {
    targets: new Map([
      ['referredBy', 'customers'],
      ['address.countryId', 'countries']
    ]),
    follow
  };
  render(
    <ReferenceLinksContext.Provider value={links}>
      <PeekTree document={document} />
    </ReferenceLinksContext.Provider>
  );
  return { follow };
}

describe("a peek's document tree", () => {
  it('shows the fields, with a document or an array closed to a preview', () => {
    inPeek(CUSTOMER);
    expect(screen.getByText('name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'address' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByTitle('city')).toBeNull();
    expect(screen.getByTestId('peek-tree').textContent).toContain('Leipzig');
  });

  it('opens a document in place, and names its size while open', () => {
    inPeek(CUSTOMER);
    fireEvent.click(screen.getByRole('button', { name: 'orders' }));
    expect(screen.getByText('2 items')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    expect(screen.getByTitle('sku')).toBeInTheDocument();
  });

  it("links a reference at the top and one deep inside, by the map's path", () => {
    const { follow } = inPeek(CUSTOMER);
    fireEvent.click(screen.getByRole('button', { name: 'Show the referenced customer' }));
    expect(follow).toHaveBeenLastCalledWith(
      'referredBy',
      FRIEND,
      expect.any(Object),
      false,
      expect.any(HTMLElement)
    );

    expect(screen.queryByRole('button', { name: 'Show the referenced country' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'address' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show the referenced country' }), {
      ctrlKey: true
    });
    expect(follow).toHaveBeenLastCalledWith(
      'address.countryId',
      COUNTRY,
      expect.any(Object),
      true,
      expect.any(HTMLElement)
    );
  });

  it("draws a SQL row's bytes that are not UTF-8 as the grid's bytes cell", () => {
    const bytes = { kind: 'bytes', hex: 'ff41', originalBytes: 2 };
    const row = { id: '5', blob: bytes, note: '\\xff41' };
    render(<PeekTree document={row} row={row} />);
    expect(screen.queryByRole('button', { name: 'blob' })).toBeNull();
    const badge = screen.getByText('bytes');
    expect(badge).toHaveAttribute('data-bytes', 'true');
    const value = badge.previousElementSibling;
    expect(value).toHaveTextContent('\\xff41');
    expect(value?.getAttribute('title')).toContain('Bytes that are not UTF-8 text, shown as hex');
    // The text `\xff41` has no badge: the two never look the same.
    expect(screen.getAllByText('bytes')).toHaveLength(1);
    // A MongoDB document's field of that shape is a document.
    render(<PeekTree document={{ blob: bytes }} />);
    expect(screen.getByRole('button', { name: 'blob' })).toBeInTheDocument();
  });

  it('draws a JSON column that holds {"kind":"bytes"} as JSON, not as bytes', () => {
    const row = { id: '5', payload: '{"kind":"bytes"}' };
    render(<PeekTree document={{ id: '5', payload: { kind: 'bytes' } }} row={row} />);
    expect(screen.getByRole('button', { name: 'payload' })).toBeInTheDocument();
    expect(screen.queryByText('bytes')).toBeNull();
  });

  it('shows ten fields first, and the rest on request', () => {
    const wide = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`field${i}`, i]));
    inPeek(wide);
    expect(screen.queryByText('field10')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 14 fields' }));
    expect(screen.getByText('field13')).toBeInTheDocument();
  });
});
