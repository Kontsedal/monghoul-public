import {
  HealthPanel,
  healthAnnouncement,
  healthHeadline,
  revealCard,
  worstAlert
} from '@renderer/features/clusterMonitor/metrics/monitorHealth';
import type { HealthAlert } from '@renderer/features/clusterMonitor/monitorModel';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

const ok = (label: string): HealthAlert => ({ label, value: '1', severity: 'ok' });
const warn: HealthAlert = {
  label: 'Lag',
  value: '14s',
  severity: 'warn',
  detail: 'Lag is 14s.',
  card: { key: 'members', title: 'Replicas' }
};
const critical: HealthAlert = {
  label: 'Cache',
  value: '95%',
  severity: 'critical',
  detail: 'Cache is 95% full.',
  card: { key: 'cache', title: 'Cache' }
};
const unknown: HealthAlert = {
  label: 'Max Lag',
  value: 'Not available',
  severity: 'unknown',
  detail: 'Grant pg_monitor.'
};

describe('the health panel', () => {
  it('counts critical and warning checks, and qualifies an all-clear it could not fully make', () => {
    expect(healthHeadline([ok('A')])).toBe('No issues detected');
    expect(healthHeadline([ok('A'), unknown])).toBe(
      'No issues detected in what this role can read'
    );
    expect(healthHeadline([{ ...ok('Blocked'), partial: true }])).toBe(
      'No issues detected in what this role can read'
    );
    expect(healthHeadline([warn, critical, { ...warn, label: 'Q' }])).toBe(
      '1 critical, 2 warnings'
    );
  });

  it('explains the worst check: critical over warn whatever the order, then not available', () => {
    expect(worstAlert([warn, critical])).toBe(critical);
    expect(worstAlert([unknown, warn])).toBe(warn);
    expect(worstAlert([ok('A'), unknown])).toBe(unknown);
    expect(worstAlert([ok('A')])).toBeNull();
  });

  it('announces the headline and the worst check, never a value that changes each poll', () => {
    expect(healthAnnouncement([warn, critical])).toBe('1 critical, 1 warning: Cache');
    expect(healthAnnouncement([{ ...critical, value: '96%' }, warn])).toBe(
      '1 critical, 1 warning: Cache'
    );
    expect(healthAnnouncement([ok('A'), unknown])).toBe(
      'No issues detected in what this role can read'
    );
  });

  it('offers Show only when its card is on screen, and Show moves focus to the heading', () => {
    const root = createRef<HTMLDivElement>();
    const onShowCard = vi.fn((key: string) => revealCard(root.current, key));
    const { rerender } = render(
      <div ref={root}>
        <HealthPanel alerts={[critical]} onShowCard={onShowCard} root={root} />
      </div>
    );
    // No cache card yet: no dead link.
    expect(screen.queryByRole('button', { name: 'Show Cache' })).toBeNull();

    const scrollIntoView = vi.fn();
    rerender(
      <div ref={root}>
        <HealthPanel alerts={[critical]} onShowCard={onShowCard} root={root} />
        <div
          data-monitor-card="cache"
          ref={(el) => {
            if (el) el.scrollIntoView = scrollIntoView;
          }}
        >
          <h3 tabIndex={-1}>Cache</h3>
        </div>
      </div>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show Cache' }));
    expect(onShowCard).toHaveBeenCalledWith('cache');
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Cache' }));
  });

  it('looks for the card inside its own root only, so two monitor tabs do not mix', () => {
    const other = document.createElement('div');
    other.innerHTML = '<div data-monitor-card="cache"><h3 tabindex="-1">Cache</h3></div>';
    document.body.append(other);
    const mine = document.createElement('div');
    revealCard(mine, 'cache');
    expect(document.activeElement).not.toBe(other.querySelector('h3'));
    other.remove();
  });
});
