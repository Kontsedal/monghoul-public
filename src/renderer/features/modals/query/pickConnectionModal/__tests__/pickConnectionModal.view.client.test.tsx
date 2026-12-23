/**
 * The connection picker's view. The real controller runs on fake deps; the modal frame is a plain
 * container.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { PickConnectionModal } from '@renderer/features/modals/query/pickConnectionModal';
import { pickConnectionModalController } from '@renderer/features/modals/query/pickConnectionModal/pickConnectionModal.controller';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const modal = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => modal.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
}));

const FAVORITE = {
  id: 'fav-q',
  type: 'query',
  name: 'Orders',
  code: 'db.orders.find({})',
  dbName: 'shop',
  providerId: 'mongodb',
  formerConnectionName: 'Prod',
  createdAt: ''
};

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  modal.api = null;
});

function mount(
  purpose: 'open' | 'assign',
  profiles: unknown[] = [{ id: 'c1', name: 'Local' }],
  favorite: Record<string, unknown> = FAVORITE
) {
  const never = () => new Promise<never>(() => {});
  const deps = {
    trpc: {
      favoriteQueries: {
        getAll: { query: never },
        assignConnection: { mutate: vi.fn() },
        updateLastUsed: { mutate: vi.fn() }
      },
      providerProfiles: { list: { query: never } },
      tab: { addQuery: { mutate: vi.fn() } }
    },
    toast: { success: vi.fn(), error: vi.fn() },
    modals: { close: vi.fn() },
    platform: { focusWindow: vi.fn() },
    detachedTabId: null,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const c = createTestController(pickConnectionModalController, {
    deps: deps as never,
    props: { purpose, favoriteId: 'fav-q', modalId: 'm1' }
  });
  favoriteQueriesQuery.setData(() => [favorite] as never);
  // The summaries of every engine: a MongoDB favorite lists the MongoDB ones.
  providerProfilesListQuery.setData(
    () =>
      (profiles as Array<Record<string, unknown>>).map((p) => ({
        providerId: 'mongodb',
        ...p
      })) as never
  );
  dispose = () => c.dispose();
  modal.api = c.api;
  render(<PickConnectionModal purpose={purpose} favoriteId="fav-q" />);
}

describe('PickConnectionModal', () => {
  it('Open: says the query runs nothing, offers Keep, and its button opens', () => {
    mount('open');
    expect(screen.getByRole('dialog', { name: 'Open Saved Query' })).toBeInTheDocument();
    expect(screen.getByTestId('pick-connection-intro')).toHaveTextContent(
      'It was saved on Prod. Choose a connection to open it on. The query does not run until you run it.'
    );
    expect(screen.getByText('Keep this connection for the saved query')).toBeInTheDocument();
    expect(screen.getByTestId('pick-connection-submit')).toHaveTextContent('Open');
  });

  it('Open of a Redis favorite names a saved command', () => {
    mount('open', [{ id: 'rd1', name: 'Sessions', providerId: 'redis' }], {
      ...FAVORITE,
      providerId: 'redis',
      dbName: '3'
    });
    expect(screen.getByRole('dialog', { name: 'Open Saved Command' })).toBeInTheDocument();
    expect(screen.getByTestId('pick-connection-intro')).toHaveTextContent(
      'The command does not run until you run it.'
    );
    expect(screen.getByText('Keep this connection for the saved command')).toBeInTheDocument();
  });

  it('Assign: no Keep, and its button assigns', () => {
    mount('assign');
    expect(screen.getByRole('dialog', { name: 'Assign Connection' })).toBeInTheDocument();
    expect(screen.queryByText('Keep this connection for the saved query')).toBeNull();
    expect(screen.getByTestId('pick-connection-submit')).toHaveTextContent('Assign');
  });

  it('with no connection to choose, says so and offers no fields', () => {
    mount('open', []);
    expect(screen.getByTestId('pick-connection-none')).toHaveTextContent(
      'There is no connection to choose. Add a connection first.'
    );
    expect(screen.queryByTestId('pick-connection-db')).toBeNull();
    expect(screen.getByTestId('pick-connection-submit')).toBeDisabled();
  });
});
