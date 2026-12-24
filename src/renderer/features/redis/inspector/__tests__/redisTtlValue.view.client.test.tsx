import { RedisTtlValue } from '@renderer/features/redis/inspector/redisTtlValue';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The inspector's TTL as it counts down: it draws again when its words change and not between,
 * stops at zero, sleeps while the tab or the window is hidden and reads the clock again on return,
 * and starts again from a new read.
 */

const START = new Date('2026-11-01T12:00:00Z').getTime();
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

const text = () => screen.getByTestId('redis-ttl').textContent;
const setVisibility = (next: DocumentVisibilityState) => {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};

describe('RedisTtlValue', () => {
  it('counts down by the second, says May have expired at zero, and then sets no timer', () => {
    render(<RedisTtlValue pttl="3500" readAt={START} />);
    expect(text()).toBe('Expires in 3s');
    // The status is there, empty, before its words come.
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(text()).toBe('Expires in 3s');
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(text()).toBe('Expires in 2s');
    // Each tick sets the next timer when React runs its effects, so one act a tick.
    for (const words of ['Expires in 1s', 'Expires in under 1s', 'May have expired']) {
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(text()).toBe(words);
    }
    expect(screen.getByRole('status').textContent).toBe(
      'The TTL ran out: the key may have expired. Refresh to check.'
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('above an hour it waits for the next minute, not the next second', () => {
    render(<RedisTtlValue pttl={String(2 * 3_600_000 + 30_000)} readAt={START} />);
    expect(text()).toBe('Expires in 2h 0m');
    act(() => {
      vi.advanceTimersByTime(29_000);
    });
    expect(text()).toBe('Expires in 2h 0m');
    act(() => {
      vi.advanceTimersByTime(1_001);
    });
    expect(text()).toBe('Expires in 1h 59m');
  });

  it('a clock set back before the read shows the PTTL as read and waits for the read time', () => {
    vi.setSystemTime(START - 5_000);
    render(<RedisTtlValue pttl="60000" readAt={START} />);
    expect(text()).toBe('Expires in 1m 0s');
    // A round PTTL changes 1 ms after the read time, not 1 ms from now.
    act(() => {
      vi.advanceTimersToNextTimer();
    });
    expect(Date.now()).toBe(START + 1);
    expect(text()).toBe('Expires in 59s');
  });

  it('sleeps while the window is hidden and reads the clock at once on return', () => {
    render(<RedisTtlValue pttl="60000" readAt={START} />);
    setVisibility('hidden');
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(START + 20_000);
    setVisibility('visible');
    expect(text()).toBe('Expires in 40s');
    expect(vi.getTimerCount()).toBe(1);
  });

  it('sleeps while its tab is not active, and a new read starts it again', () => {
    const { rerender } = render(<RedisTtlValue pttl="60000" readAt={START} active={false} />);
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(START + 10_000);
    rerender(<RedisTtlValue pttl="60000" readAt={START} active />);
    expect(text()).toBe('Expires in 50s');
    // A new read: the countdown starts from its PTTL and its time.
    rerender(<RedisTtlValue pttl="90000" readAt={START + 10_000} active />);
    expect(text()).toBe('Expires in 1m 30s');
  });

  it('No TTL and Unknown set no timer, and say why in the title; unmount clears the timer', () => {
    const { unmount } = render(<RedisTtlValue pttl="-1" readAt={START} />);
    expect(text()).toBe('No TTL');
    expect(screen.getByTestId('redis-ttl').title).toBe('The key has no expiry.');
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    render(<RedisTtlValue pttl={undefined} readAt={START} />);
    expect(text()).toBe('Unknown');
    cleanup();
    const counting = render(<RedisTtlValue pttl="60000" readAt={START} />);
    expect(screen.getByTestId('redis-ttl').title).toMatch(/^PTTL 60000 ms when read at /);
    counting.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
