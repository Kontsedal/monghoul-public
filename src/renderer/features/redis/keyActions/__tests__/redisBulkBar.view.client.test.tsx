import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type {
  RedisBulkOutcome,
  RedisBulkPhase
} from '@renderer/features/redis/keyActions/redisBrowser.bulk';
import { RedisBulkBar } from '@renderer/features/redis/keyActions/redisBulkBar';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The bar of the key browser's bulk actions: the count of two or more selected keys with Set TTL…,
 * Delete… and Clear, the TTL form, the run with Stop, the outcome with Scan and Dismiss, and the
 * write actions off on a read-only connection.
 */

function bridge(patch: {
  selected?: string[];
  phase?: RedisBulkPhase;
  outcome?: RedisBulkOutcome | null;
  ttlOpen?: boolean;
  write?: RedisBrowserBridge['write'];
}) {
  const bulk = {
    phase: signal<RedisBulkPhase>(patch.phase ?? { kind: 'idle' }),
    outcome: signal<RedisBulkOutcome | null>(patch.outcome ?? null),
    ttlOpen: signal(patch.ttlOpen ?? false),
    openTtl: vi.fn(),
    closeTtl: vi.fn(),
    deleteSelected: vi.fn(),
    setTtlSelected: vi.fn(async () => null as string | null),
    deletePattern: vi.fn(),
    stop: vi.fn(),
    dismiss: vi.fn()
  };
  return {
    selectedKeys: patch.selected ?? [],
    write: patch.write ?? 'allowed',
    selection: { clear: vi.fn() },
    startScan: vi.fn(),
    bulk
  } as unknown as RedisBrowserBridge & { bulk: typeof bulk };
}

describe('the bulk bar', () => {
  it('takes no space with one key selected and nothing on', () => {
    render(<RedisBulkBar c={bridge({ selected: ['a'] })} />);
    expect(screen.getByTestId('redis-bulk-bar').children).toHaveLength(0);
  });

  it('shows the count with Set TTL, Delete and Clear for two or more keys', () => {
    const c = bridge({ selected: ['a', 'b', 'c'] });
    render(<RedisBulkBar c={c} />);
    expect(screen.getByTestId('redis-bulk-selection').textContent).toContain('3 keys selected');
    fireEvent.click(screen.getByTestId('redis-bulk-ttl'));
    expect(c.bulk.openTtl).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('redis-bulk-delete'));
    expect(c.bulk.deleteSelected).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('redis-bulk-clear'));
    expect(c.selection.clear).toHaveBeenCalled();
  });

  it('a read-only connection shows the write actions off with the reason', () => {
    render(<RedisBulkBar c={bridge({ selected: ['a', 'b'], write: 'read-only' })} />);
    const remove = screen.getByTestId('redis-bulk-delete');
    expect(remove.hasAttribute('disabled') || remove.getAttribute('aria-disabled') === 'true').toBe(
      true
    );
    expect(remove.getAttribute('title')).toBe('Delete is off. This connection is read-only.');
  });

  it('the TTL form sends the amount and the unit, and shows a refusal under the field', async () => {
    const c = bridge({ selected: ['a', 'b'], ttlOpen: true });
    c.bulk.setTtlSelected.mockResolvedValueOnce('A TTL is a whole number.');
    render(<RedisBulkBar c={c} />);
    fireEvent.change(screen.getByLabelText('TTL of 2 keys'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('redis-bulk-ttl-set'));
    expect(c.bulk.setTtlSelected).toHaveBeenCalledWith('5', 'hours');
    expect(await screen.findByText('A TTL is a whole number.')).toBeTruthy();
  });

  it('a count or a run shows its words with Stop; an outcome offers Scan and Dismiss', () => {
    const counting = bridge({ phase: { kind: 'counting', pattern: 'user:*' } });
    const { unmount } = render(<RedisBulkBar c={counting} />);
    expect(screen.getByTestId('redis-bulk-running').textContent).toContain(
      'Counting the keys that match user:*…'
    );
    fireEvent.click(screen.getByTestId('redis-bulk-stop'));
    expect(counting.bulk.stop).toHaveBeenCalled();
    unmount();
    const done = bridge({
      outcome: {
        tone: 'error',
        text: 'Deleted 3 keys. 1 key was not written (NOPERM).',
        scan: true
      }
    });
    render(<RedisBulkBar c={done} />);
    expect(screen.getByRole('alert').textContent).toContain('NOPERM');
    fireEvent.click(screen.getByText('Scan'));
    expect(done.startScan).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('redis-bulk-dismiss'));
    expect(done.bulk.dismiss).toHaveBeenCalled();
  });
});
