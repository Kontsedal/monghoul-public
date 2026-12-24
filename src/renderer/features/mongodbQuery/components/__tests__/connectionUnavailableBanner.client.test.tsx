import { signal } from '@kontsedal/olas-core';
import {
  ConnectionUnavailableBanner,
  NO_CONNECTION_TEXT,
  UNAVAILABLE_TEXT
} from '@renderer/features/mongodbQuery/components/connectionUnavailableBanner';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The connection unavailable bar. The tab member is a fake with real signals, so the bar reads them
 * as it does under a root.
 */
const member = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/hooks/useTabMember', () => ({ useTabMember: () => member.api }));

function fakeMember(
  unavailable: boolean,
  options = [{ value: 'c2', label: 'Staging' }],
  noConnection = false
) {
  const api = {
    connectionUnavailable: signal(unavailable),
    noConnection: signal(noConnection),
    connectionOptions: signal(options),
    selectConnection: vi.fn(),
    copyQuery: vi.fn(async () => {})
  };
  member.api = api;
  return api;
}

describe('ConnectionUnavailableBanner', () => {
  beforeEach(() => {
    member.api = null;
  });

  it('renders nothing while the connection is there, or before the member exists', () => {
    const { container, rerender } = render(<ConnectionUnavailableBanner tabId="t1" />);
    expect(container.innerHTML).toBe('');
    fakeMember(false);
    rerender(<ConnectionUnavailableBanner tabId="t1" />);
    expect(screen.queryByTestId('connection-unavailable-banner')).toBeNull();
  });

  it('says the connection is unavailable and offers Select connection and Copy query', () => {
    const api = fakeMember(true);
    render(<ConnectionUnavailableBanner tabId="t1" />);

    expect(screen.getByRole('status')).toHaveTextContent(UNAVAILABLE_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Copy query' }));
    expect(api.copyQuery).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('combobox', { name: 'Select connection' }));
    fireEvent.click(screen.getByTestId('connection-unavailable-select-option-c2'));
    expect(api.selectConnection).toHaveBeenCalledWith('c2');
  });

  it('asks a draft with no connection for one', () => {
    fakeMember(true, undefined, true);
    render(<ConnectionUnavailableBanner tabId="t1" />);

    expect(screen.getByRole('status')).toHaveTextContent(NO_CONNECTION_TEXT);
    expect(screen.getByRole('combobox', { name: 'Select connection' })).toBeInTheDocument();
  });

  it('offers no selector when no other connection exists', () => {
    fakeMember(true, []);
    render(<ConnectionUnavailableBanner tabId="t1" />);

    expect(screen.queryByTestId('connection-unavailable-select')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy query' })).toBeInTheDocument();
  });
});
