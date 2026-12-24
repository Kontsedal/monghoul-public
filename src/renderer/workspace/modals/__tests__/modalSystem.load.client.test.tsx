/**
 * A window that loads on its first open.
 *
 * `ModalProvider` asks the installed loader before it opens a registry window. While the load
 * runs, nothing is on the stack, so the first frame of the window is the whole window: there is
 * no fallback to flash. A close before the load ends opens nothing, and a failed load shows a
 * window with a Retry.
 */
import {
  __resetModalResolverForTest,
  installModalLoader,
  installModalResolver,
  ModalProvider,
  useModals
} from '@renderer/workspace/modals/modalSystem';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ publishTopModal: vi.fn() }));

vi.mock('@renderer/workspace/modals/modalStack', () => ({
  publishTopModal: mocks.publishTopModal
}));

/** Drives the provider from inside, since `openModal` only exists on the context. */
const Opener = ({ onReady }: { onReady: (api: ReturnType<typeof useModals>) => void }) => {
  onReady(useModals());
  return null;
};

function renderProvider() {
  let api!: ReturnType<typeof useModals>;
  render(
    <ModalProvider>
      <Opener
        onReady={(a) => {
          api = a;
        }}
      />
    </ModalProvider>
  );
  return () => api;
}

/** A load the test settles by hand, and the resolver that answers only once it has settled. */
function manualLoad() {
  let loaded = false;
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const loader = vi.fn((_id: string) => {
    if (loaded) return null;
    return new Promise<void>((resolve, reject) => {
      settle = {
        resolve: () => {
          loaded = true;
          resolve();
        },
        reject
      };
    });
  });
  installModalLoader(loader);
  installModalResolver((id) => (loaded ? <p>{`${id} body`}</p> : null));
  return {
    loader,
    resolve: () => act(async () => settle.resolve()),
    reject: (message: string) => act(async () => settle.reject(new Error(message)))
  };
}

beforeEach(() => {
  mocks.publishTopModal.mockClear();
  __resetModalResolverForTest();
});

afterEach(() => {
  __resetModalResolverForTest();
});

describe('a window that loads on its first open', () => {
  it('opens only when its load ends, and then whole', async () => {
    const load = manualLoad();
    const api = renderProvider();

    act(() => {
      api().openModal('logs', {});
    });
    expect(load.loader).toHaveBeenCalledWith('logs');
    expect(screen.queryByText('logs body')).toBeNull();
    expect(api().modals).toEqual([]);

    await load.resolve();
    expect(screen.getByText('logs body')).toBeInTheDocument();
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith({ id: 'logs', props: {} });
  });

  it('opens at once when the loader has nothing to wait for', () => {
    installModalLoader(() => null);
    installModalResolver((id) => <p>{`${id} body`}</p>);
    const api = renderProvider();

    act(() => {
      api().openModal('logs', {});
    });
    expect(screen.getByText('logs body')).toBeInTheDocument();
  });

  it('opens nothing when the window is closed before its load ends', async () => {
    const load = manualLoad();
    const api = renderProvider();

    let close!: () => void;
    act(() => {
      close = api().openModal('logs', {});
    });
    act(() => close());
    await load.resolve();

    expect(screen.queryByText('logs body')).toBeNull();
    expect(api().modals).toEqual([]);
  });

  it('opens nothing when every window is closed before the load ends', async () => {
    const load = manualLoad();
    const api = renderProvider();

    act(() => {
      api().openModal('logs', {});
    });
    act(() => api().closeAllModals());
    await load.resolve();

    expect(api().modals).toEqual([]);
  });

  it('shows a failed load with its reason, and Close closes it', async () => {
    const load = manualLoad();
    const api = renderProvider();

    act(() => {
      api().openModal('logs', {});
    });
    await load.reject('Failed to fetch dynamically imported module');

    expect(screen.getByText('This window did not load')).toBeInTheDocument();
    expect(screen.getByText(/Failed to fetch dynamically imported module/)).toBeInTheDocument();
    // A failure has no props, so no controller is built for it.
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith(null);

    act(() => {
      fireEvent.click(screen.getByText('Close'));
    });
    expect(screen.queryByText('This window did not load')).toBeNull();
    expect(api().modals).toEqual([]);
  });

  it('loads the window again on Retry, and opens it with its props', async () => {
    const load = manualLoad();
    const api = renderProvider();

    act(() => {
      api().openModal('logs', { initialLogId: 'l1' });
    });
    await load.reject('offline');
    act(() => {
      fireEvent.click(screen.getByTestId('modal-load-retry'));
    });
    expect(load.loader).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('This window did not load')).toBeNull();

    await load.resolve();
    expect(screen.getByText('logs body')).toBeInTheDocument();
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith({
      id: 'logs',
      props: { initialLogId: 'l1' }
    });
  });

  it('keeps the order of the opens when the second load ends first', async () => {
    // Each window has its own load, which the test ends by hand.
    const loaded = new Set<string>();
    const settle = new Map<string, () => void>();
    installModalLoader((id) =>
      loaded.has(id)
        ? null
        : new Promise<void>((resolve) =>
            settle.set(id, () => {
              loaded.add(id);
              resolve();
            })
          )
    );
    installModalResolver((id) => (loaded.has(id) ? <p>{`${id} body`}</p> : null));
    const api = renderProvider();

    act(() => {
      api().openModal('logs', {});
    });
    act(() => {
      api().openModal('report-issue', {});
    });
    await act(async () => settle.get('report-issue')?.());
    expect(api().modals.map((modal) => modal.id)).toEqual(['report-issue']);
    await act(async () => settle.get('logs')?.());

    // Report Issue was opened last, so it stays on top and keeps its controller.
    expect(api().modals.map((modal) => modal.id)).toEqual(['logs', 'report-issue']);
    expect(screen.getByText('report-issue body')).toBeInTheDocument();
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith({ id: 'report-issue', props: {} });
  });

  it('opens nothing when the open is no longer live as its load ends', async () => {
    const load = manualLoad();
    const api = renderProvider();

    let live = true;
    act(() => {
      api().openModal('logs', {}, { live: () => live });
    });
    // The controller that asked was disposed while the window loaded.
    live = false;
    await load.resolve();

    expect(screen.queryByText('logs body')).toBeNull();
    expect(api().modals).toEqual([]);
  });

  it('shows no failed load for an open that is no longer live', async () => {
    const load = manualLoad();
    const api = renderProvider();

    let live = true;
    act(() => {
      api().openModal('logs', {}, { live: () => live });
    });
    live = false;
    await load.reject('offline');

    expect(screen.queryByText('This window did not load')).toBeNull();
    expect(api().modals).toEqual([]);
  });
});
