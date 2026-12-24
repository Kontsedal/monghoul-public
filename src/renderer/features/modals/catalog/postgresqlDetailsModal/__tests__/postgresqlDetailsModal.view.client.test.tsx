import { signal } from '@kontsedal/olas-core';
import { PostgresqlDetailsModal } from '@renderer/features/modals/catalog/postgresqlDetailsModal';
import type { PostgresqlSchemaObjectLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The details modal's frame: the name, each problem with Retry, Refresh and Copy, and Browse: on
 * for a relation that offers it, off with the reason when the description says why not, absent for
 * another kind. The controller is a fake with real signals; the modal frame is a plain container.
 */
const modal = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => modal.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
}));

const LOCATOR: PostgresqlSchemaObjectLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
};

function fakeApi(over: Record<string, unknown> = {}) {
  const api = {
    connectionName: 'Analytics',
    locator: LOCATOR,
    kindLabel: 'Table',
    name: signal('"sales"."orders"'),
    description: signal<unknown>(undefined),
    problem: signal<unknown>(null),
    loading: signal(false),
    refreshing: signal(false),
    browse: signal<unknown>(null),
    refresh: vi.fn(),
    copyName: vi.fn(),
    openBrowse: vi.fn(),
    close: vi.fn(),
    ...over
  };
  modal.api = api;
  return api;
}

const renderModal = () =>
  render(
    <PostgresqlDetailsModal connectionId="pg1" connectionName="Analytics" locator={LOCATOR} />
  );

describe('the PostgreSQL details modal', () => {
  it('names the object; Refresh and Copy reach the controller', () => {
    const api = fakeApi({ loading: signal(true) });
    renderModal();
    expect(screen.getByRole('dialog', { name: 'Table details' })).toBeInTheDocument();
    // The header drops the quotes of plain names; Copy still copies the quoted name.
    expect(screen.getByText('sales.orders')).toBeInTheDocument();
    expect(screen.getByText('sales.orders')).toHaveAttribute('title', '"sales"."orders"');
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('postgresql-details-refresh'));
    fireEvent.click(screen.getByTestId('postgresql-details-copy'));
    expect(api.refresh).toHaveBeenCalled();
    expect(api.copyName).toHaveBeenCalled();
    expect(screen.queryByTestId('postgresql-details-browse')).toBeNull();
  });

  it('each problem has its text, the detail and Retry', () => {
    for (const [kind, text] of [
      ['denied', 'The connection’s user may not read this object.'],
      ['missing', 'This object no longer exists.'],
      ['password', 'Password needed.'],
      ['error', 'The details could not be read.']
    ] as const) {
      const api = fakeApi({ problem: signal({ kind, message: `why ${kind}` }) });
      const { unmount } = renderModal();
      expect(screen.getByText(text)).toBeInTheDocument();
      expect(screen.getByText(`why ${kind}`)).toBeInTheDocument();
      fireEvent.click(screen.getByText('Retry'));
      expect(api.refresh).toHaveBeenCalled();
      unmount();
    }
  });

  it('a deleted connection says so and offers no Retry', () => {
    fakeApi({
      problem: signal({ kind: 'connection', message: 'It was deleted. Close this window.' })
    });
    renderModal();
    expect(screen.getByText('The connection no longer exists.')).toBeInTheDocument();
    expect(screen.getByText('It was deleted. Close this window.')).toBeInTheDocument();
    expect(screen.queryByText('Retry')).toBeNull();
  });

  it('Browse is on when the relation offers it, off with the reason when not', () => {
    const api = fakeApi({ browse: signal({ state: 'available', sql: 'SELECT 1', ordered: true }) });
    const { unmount } = renderModal();
    const button = screen.getByTestId('postgresql-details-browse');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(api.openBrowse).toHaveBeenCalled();
    unmount();
    fakeApi({ browse: signal({ state: 'unavailable', reason: 'This relation has no column.' }) });
    renderModal();
    const off = screen.getByTestId('postgresql-details-browse');
    expect(off).toBeDisabled();
    expect(off).toHaveAttribute('title', 'This relation has no column.');
    // The reason is text too, which the button names as its description.
    expect(screen.getByTestId('postgresql-details-browse-reason')).toHaveTextContent(
      'Browse is off: This relation has no column.'
    );
    expect(off).toHaveAttribute('aria-describedby', 'postgresql-details-browse-reason');
  });
});
