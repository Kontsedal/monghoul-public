import { signal } from '@kontsedal/olas-core';
import type {
  RunProfile,
  RunProfileState
} from '@renderer/features/sqlQuery/plan/providerQuery.runProfile';
import {
  RunProfileButton,
  RunProfileFrame
} from '@renderer/features/sqlQuery/plan/providerRunProfile';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Last run button and section of a ClickHouse read: off by default, Load, the found profile,
 * pending with Retry, and no access as plain text.
 */

function fakeProfile(initial: RunProfileState, available = true) {
  const open = signal(false);
  const profile = signal<RunProfileState>(initial);
  const load = vi.fn(async () => {});
  const fake = {
    available: signal(available),
    open,
    profile,
    toggle: () => open.set(!open.peek()),
    close: () => open.set(false),
    load
  } as unknown as RunProfile;
  return { fake, open, profile, load };
}

function Scene({ profile }: { profile: RunProfile }) {
  return (
    <>
      <RunProfileButton profile={profile} />
      <RunProfileFrame profile={profile}>
        <div data-testid="grid">rows</div>
      </RunProfileFrame>
    </>
  );
}

describe('the run profile of a ClickHouse read', () => {
  it('is off by default; Last run opens the section with Load, and Load reads the log', () => {
    const { fake, load } = fakeProfile({ state: 'idle' });
    render(<Scene profile={fake} />);
    expect(screen.queryByTestId('run-profile')).toBeNull();
    expect(screen.getByTestId('grid')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('run-profile-toggle'));
    expect(screen.getByTestId('run-profile-toggle')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByTestId('run-profile-load'));
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close the profile' }));
    expect(screen.queryByTestId('run-profile')).toBeNull();
  });

  it('draws the found profile, pending with Retry, and no access as text', () => {
    const { fake, open, profile, load } = fakeProfile({
      state: 'pending',
      text: 'Not written yet.',
      tries: 4
    });
    render(<Scene profile={fake} />);
    act(() => open.set(true));
    expect(screen.getByText('Not written yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('run-profile-retry'));
    expect(load).toHaveBeenCalledTimes(1);
    act(() => profile.set({ state: 'no-access', text: 'No grant on system.query_log.' }));
    expect(screen.getByText('No grant on system.query_log.')).toBeInTheDocument();
    expect(screen.queryByTestId('run-profile-retry')).toBeNull();
    act(() =>
      profile.set({
        state: 'found',
        profile: {
          queryId: 'q',
          outcome: 'finished',
          queryDurationMs: 12,
          readRows: 10,
          readBytes: 1024,
          resultRows: 2,
          resultBytes: 64,
          writtenRows: 0,
          writtenBytes: 0,
          memoryUsage: 2048,
          events: {},
          distributed: true,
          notes: ['The run read other servers.']
        }
      })
    );
    const section = screen.getByTestId('run-profile');
    expect(section).toHaveTextContent('Duration12 ms');
    expect(section).toHaveTextContent('Read10 rows, 1 KB');
    expect(section).toHaveTextContent('The run read other servers.');
  });

  it('a result with no profile draws no button and its content alone', () => {
    const { fake } = fakeProfile({ state: 'idle' }, false);
    const { container } = render(<Scene profile={fake} />);
    expect(screen.queryByTestId('run-profile-toggle')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('data-testid', 'grid');
  });
});
