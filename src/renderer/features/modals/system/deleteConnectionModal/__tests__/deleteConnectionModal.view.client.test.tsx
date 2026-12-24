import { signal } from '@kontsedal/olas-core';
import { DeleteConnectionModal } from '@renderer/features/modals/system/deleteConnectionModal';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The delete confirmation's view. The controller is a fake with real signals; the modal frame is
 * a plain container.
 */
const modal = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => modal.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
}));

const tab = (id: string, type: string, title: string) => ({ id, type, title });

function fakeApi(over: Partial<Record<string, unknown>> = {}) {
  const api = {
    connectionName: 'Prod',
    ready: signal(true),
    pins: signal(2),
    favorites: signal(1),
    runningWork: signal(1),
    closingTabs: signal([tab('t2', 'cluster-monitor', 'monitor')]),
    keptTabs: signal([tab('t1', 'query', 'orders'), tab('t5', 'query', 'users query')]),
    tabsFailed: signal(false),
    countsFailed: signal(false),
    connectionGone: signal(false),
    favoritesOptions: signal([
      { value: 'keep', label: 'Keep them with no connection' },
      { value: 'c2', label: 'Move them to Staging' }
    ]),
    favoritesChoice: signal('keep'),
    chosenFavorites: signal('keep'),
    deleting: signal(false),
    submit: vi.fn(async () => {}),
    close: vi.fn(),
    ...over
  };
  modal.api = api;
  return api;
}

const renderModal = () => render(<DeleteConnectionModal connectionId="c1" connectionName="Prod" />);

describe('DeleteConnectionModal', () => {
  beforeEach(() => {
    modal.api = null;
  });

  it('renders nothing before its controller is attached', () => {
    const { container } = renderModal();
    expect(container.innerHTML).toBe('');
  });

  it('names what goes and what stays', () => {
    fakeApi();
    renderModal();

    expect(screen.getByRole('dialog', { name: 'Delete Connection' })).toBeInTheDocument();
    const goes = within(screen.getByTestId('delete-connection-goes'));
    expect(goes.getByText('2 pinned items')).toBeInTheDocument();
    expect(goes.getByText('Its schema curation and Database Map data')).toBeInTheDocument();
    expect(goes.getByText('1 running operation, which stop')).toBeInTheDocument();
    expect(goes.getByText('1 tab that closes: monitor')).toBeInTheDocument();
    const stays = within(screen.getByTestId('delete-connection-stays'));
    expect(
      stays.getByText('2 query tabs, open with the connection unavailable: orders, users query')
    ).toBeInTheDocument();
    expect(stays.getByText('The query history')).toBeInTheDocument();
    expect(screen.getByText('1 favorite query uses this connection')).toBeInTheDocument();
  });

  it('leaves out the lines with nothing to count, and the favorites choice with no favorite', () => {
    fakeApi({
      pins: signal(0),
      favorites: signal(0),
      runningWork: signal(0),
      closingTabs: signal([]),
      keptTabs: signal([])
    });
    renderModal();

    expect(screen.getByTestId('delete-connection-goes').querySelectorAll('li')).toHaveLength(1);
    expect(screen.getByTestId('delete-connection-stays').querySelectorAll('li')).toHaveLength(1);
    expect(screen.queryByTestId('delete-connection-favorites')).toBeNull();
  });

  it('sets the favorites choice from the selector', () => {
    const api = fakeApi();
    renderModal();

    fireEvent.click(screen.getByText('Keep them with no connection'));
    fireEvent.click(screen.getByTestId('delete-connection-favorites-option-c2'));

    expect(api.favoritesChoice.peek()).toBe('c2');
  });

  it('says when the tabs could not be read', () => {
    fakeApi({ tabsFailed: signal(true) });
    renderModal();
    expect(screen.getByText('The open tabs could not be read.')).toBeInTheDocument();
  });

  it('says when a count could not be read, and when another window deleted the connection', () => {
    fakeApi({ countsFailed: signal(true), connectionGone: signal(true) });
    renderModal();
    expect(screen.getByText('Some counts could not be read.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('This connection was deleted.');
  });

  it('turns Delete on once the counts are read, and deletes on a click', () => {
    const ready = signal(false);
    const api = fakeApi({ ready });
    renderModal();

    const submit = screen.getByTestId('delete-connection-submit');
    expect(submit).toBeDisabled();
    React.act(() => ready.set(true));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(api.submit).toHaveBeenCalledTimes(1);
  });
});
