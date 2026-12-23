import {
  __resetModalResolverForTest,
  installModalResolver,
  Modal,
  ModalProvider,
  useModalSettings,
  useModals
} from '@renderer/workspace/modals/modalSystem';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ publishTopModal: vi.fn() }));

vi.mock('@renderer/workspace/modals/modalStack', () => ({
  publishTopModal: mocks.publishTopModal
}));

/** Drives the provider from inside, since `openModal` only exists on the context. */
const Opener = ({ onReady }: { onReady: (api: ReturnType<typeof useModals>) => void }) => {
  const api = useModals();
  onReady(api);
  return null;
};

const IdProbe = () => <span data-testid="settings-id">{useModalSettings().id || '(none)'}</span>;

const renderProvider = (resolveModal?: Parameters<typeof installModalResolver>[0]) => {
  let api!: ReturnType<typeof useModals>;
  const view = render(
    <ModalProvider resolveModal={resolveModal}>
      <Opener
        onReady={(a) => {
          api = a;
        }}
      />
      <IdProbe />
    </ModalProvider>
  );
  return {
    ...view,
    get api() {
      return api;
    }
  };
};

describe('ModalProvider', () => {
  beforeEach(() => {
    mocks.publishTopModal.mockClear();
    __resetModalResolverForTest();
  });

  afterEach(() => {
    __resetModalResolverForTest();
  });

  it('opens and closes a modal given as ready-made JSX', () => {
    const view = renderProvider();

    act(() => {
      view.api.openModal({ id: 'legacy', content: <p>Legacy body</p> });
    });
    expect(screen.getByText('Legacy body')).toBeInTheDocument();

    act(() => view.api.closeModal('legacy'));
    expect(screen.queryByText('Legacy body')).toBeNull();
  });

  it('returns a closer from openModal', () => {
    const view = renderProvider();
    let close!: () => void;

    act(() => {
      close = view.api.openModal({ id: 'legacy', content: <p>Legacy body</p> });
    });
    expect(screen.getByText('Legacy body')).toBeInTheDocument();

    act(() => close());
    expect(screen.queryByText('Legacy body')).toBeNull();
  });

  it('resolves a registry modal through the prop it was handed', () => {
    const resolve = vi.fn((id: string, props: Record<string, any>) => (
      <p>
        {id}:{props['connectionId']}
      </p>
    ));
    const view = renderProvider(resolve);

    act(() => {
      (view.api.openModal as any)('create-index', { connectionId: 'conn-1' });
    });

    expect(resolve).toHaveBeenCalledWith('create-index', { connectionId: 'conn-1' });
    expect(screen.getByText('create-index:conn-1')).toBeInTheDocument();
  });

  it('falls back to the installed resolver when no prop was given', () => {
    installModalResolver((id) => <p>installed {id}</p>);
    const view = renderProvider();

    act(() => {
      (view.api.openModal as any)('logs', {});
    });
    expect(screen.getByText('installed logs')).toBeInTheDocument();
  });

  it('prefers the prop resolver over the installed one', () => {
    installModalResolver(() => <p>from install</p>);
    const view = renderProvider(() => <p>from prop</p>);

    act(() => {
      (view.api.openModal as any)('logs', {});
    });
    expect(screen.getByText('from prop')).toBeInTheDocument();
    expect(screen.queryByText('from install')).toBeNull();
  });

  it('opens nothing, and says so, for an unregistered id', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = renderProvider(() => null);
    let close!: () => void;

    act(() => {
      close = (view.api.openModal as any)('nope', {});
    });

    expect(error).toHaveBeenCalledWith(expect.stringContaining('"nope" is not registered'));
    expect(screen.getByTestId('settings-id')).toHaveTextContent('(none)');
    // The returned closer is a safe no-op.
    expect(() => act(() => close())).not.toThrow();
    error.mockRestore();
  });

  it('cannot open a registry modal with neither prop nor install', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = renderProvider();

    act(() => {
      (view.api.openModal as any)('logs', {});
    });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('renders only the top of the stack', () => {
    const view = renderProvider();

    act(() => {
      view.api.openModal({ id: 'first', content: <p>First body</p> });
    });
    act(() => {
      view.api.openModal({ id: 'second', content: <p>Second body</p> });
    });

    expect(screen.queryByText('First body')).toBeNull();
    expect(screen.getByText('Second body')).toBeInTheDocument();

    // Closing the top reveals the one underneath.
    act(() => view.api.closeModal('second'));
    expect(screen.getByText('First body')).toBeInTheDocument();
  });

  it('closes the whole stack at once', () => {
    const view = renderProvider();

    act(() => {
      view.api.openModal({ id: 'first', content: <p>First body</p> });
    });
    act(() => {
      view.api.openModal({ id: 'second', content: <p>Second body</p> });
    });
    act(() => view.api.closeAllModals());

    expect(screen.queryByText('First body')).toBeNull();
    expect(screen.queryByText('Second body')).toBeNull();
    expect(screen.getByTestId('settings-id')).toHaveTextContent('(none)');
  });

  it('exposes the top modal’s id to whatever it renders', () => {
    const view = renderProvider();
    expect(screen.getByTestId('settings-id')).toHaveTextContent('(none)');

    act(() => {
      view.api.openModal({ id: 'logs', content: <IdProbe /> });
    });
    expect(screen.getAllByTestId('settings-id')[1]).toHaveTextContent('logs');
  });

  it('publishes the top registry entry so the tree can build its controller', () => {
    const view = renderProvider((id) => <p>{id}</p>);

    act(() => {
      (view.api.openModal as any)('create-index', { connectionId: 'c1' });
    });
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith({
      id: 'create-index',
      props: { connectionId: 'c1' }
    });

    act(() => view.api.closeModal('create-index'));
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith(null);
  });

  it('publishes nothing for a legacy entry, which has no props to build from', () => {
    const view = renderProvider();

    act(() => {
      view.api.openModal({ id: 'legacy', content: <p>body</p> });
    });
    expect(mocks.publishTopModal).toHaveBeenLastCalledWith(null);
  });

  /**
   * The provider is built by `trpc.tsx`, above the app's own `ErrorBoundary`, so a throwing modal
   * must not unmount the whole document and leave a blank window with no crash screen.
   */
  describe('a modal that throws', () => {
    const Boom = () => {
      throw new Error('modal exploded');
    };

    /** React logs the caught error itself; the case is about the fallback, not the noise. */
    let consoleError: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => consoleError.mockRestore());

    it('is replaced by a recoverable fallback rather than taking the app down', () => {
      const view = renderProvider();

      act(() => {
        view.api.openModal({ id: 'boom', content: <Boom /> });
      });

      expect(screen.getByTestId('modal-crash-fallback')).toBeInTheDocument();
      // The app around it is untouched — this probe is a sibling of the modal surface.
      expect(screen.getByTestId('settings-id')).toBeInTheDocument();
    });

    it('closes from the fallback, and the next modal opens against a clean boundary', () => {
      const view = renderProvider();

      act(() => {
        view.api.openModal({ id: 'boom', content: <Boom /> });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByTestId('modal-crash-fallback')).toBeNull();

      // The boundary is keyed by modal id, so its latched error state does not outlive the modal
      // that caused it. A single long-lived boundary would swallow this one too.
      act(() => {
        view.api.openModal({ id: 'fine', content: <p>still works</p> });
      });
      expect(screen.getByText('still works')).toBeInTheDocument();
    });
  });
});

describe('Modal', () => {
  const renderModal = (props: Partial<React.ComponentProps<typeof Modal>> = {}) => {
    let api!: ReturnType<typeof useModals>;
    const view = render(
      <ModalProvider>
        <Opener
          onReady={(a) => {
            api = a;
          }}
        />
      </ModalProvider>
    );
    act(() => {
      api.openModal({
        id: 'demo',
        content: (
          <Modal title="Create index" {...props}>
            <button type="button">Inside first</button>
            <button type="button">Inside last</button>
          </Modal>
        )
      });
    });
    return { ...view, api };
  };

  it('labels the dialog with its own title', () => {
    renderModal();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const heading = screen.getByRole('heading', { name: 'Create index' });
    expect(dialog).toHaveAttribute('aria-labelledby', heading.id);
  });

  /**
   * The modal floor. happy-dom computes no layout, so this holds the two class names the rule
   * stands on, and the scenes at 280px are the proof that it holds: the dialog is the `modal`
   * container the form primitives ask, and its edge drops to 8px below a 25rem window.
   */
  it.each(['sm', 'md', 'lg', 'xl'] as const)(
    'names the %s dialog the modal container and narrows its edge below the floor',
    (size) => {
      renderModal({ size });

      const dialog = screen.getByRole('dialog');
      expect(dialog.className).toContain('@container/modal');
      expect(dialog.className).toContain('mx-4');
      expect(dialog.className).toContain('max-[25rem]:mx-2');
    }
  );

  /**
   * No window width stacks the form and then unstacks it. The container is the dialog's content
   * box: the window less two edges and the 1px border on each side. With the 8px edge a 384px
   * (24rem) content box needs a 402px window, so the edge may change only at 402px or below.
   */
  it('changes the edge only where the form has stacked already', () => {
    renderModal({ size: 'md' });
    const edgeAt = /max-\[(\d+(?:\.\d+)?)rem\]:mx-2/.exec(screen.getByRole('dialog').className);
    expect(edgeAt).not.toBeNull();
    const edgeWindow = Number(edgeAt![1]) * 16;
    const floor = 24 * 16;
    const border = 2;
    expect(edgeWindow).toBeLessThanOrEqual(floor + 2 * 8 + border);
    expect(edgeWindow).toBeLessThan(floor + 2 * 16 + border);
  });

  it('closes from the close button', () => {
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on a backdrop click that started on the backdrop', () => {
    const { container } = renderModal();
    const backdrop = container.parentElement!.querySelector('.fixed')!;

    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('survives a drag that starts inside the dialog and ends on the backdrop', () => {
    const { container } = renderModal();
    const backdrop = container.parentElement!.querySelector('.fixed')!;

    // Text selection inside the modal, released outside it: not a dismiss.
    fireEvent.mouseDown(screen.getByRole('dialog'));
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('ignores a click that lands on the dialog itself', () => {
    renderModal();

    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  /**
   * The scale is pinned by its order, not just by its members. A modal's width must not depend on
   * the longest line of text it holds, and moving a modal up a step must not make it narrower.
   * Asserting the Tailwind class per name would let both back in, which is why the second case
   * below reads the numbers and checks they ascend.
   */
  it('sizes itself from the size prop, and can fill the height', () => {
    const sizes = {
      sm: 'max-w-md',
      md: 'max-w-2xl',
      lg: 'max-w-4xl',
      xl: 'max-w-6xl'
    } as const;

    for (const [size, expected] of Object.entries(sizes)) {
      const view = renderModal({ size: size as keyof typeof sizes });
      const className = screen.getByRole('dialog').className;
      expect(className).toContain(expected);
      // Every step is a width, not a ceiling, and none of them can reach the viewport edge.
      expect(className).toContain('w-full');
      expect(className).toContain('mx-4');
      expect(className).not.toContain('w-auto');
      view.unmount();
    }

    const tall = renderModal({ fullHeight: true });
    expect(screen.getByRole('dialog').className).toContain('h-[calc(100vh-6rem)]');
    tall.unmount();
  });

  it('keeps the size scale monotonic, so a bigger name is never a smaller modal', () => {
    const rem = { md: 28, '2xl': 42, '4xl': 56, '6xl': 72 } as const;
    const widths = (['sm', 'md', 'lg', 'xl'] as const).map((size) => {
      const view = renderModal({ size });
      const match = /max-w-(md|2xl|4xl|6xl)\b/.exec(screen.getByRole('dialog').className);
      view.unmount();
      return rem[match![1] as keyof typeof rem];
    });

    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(new Set(widths).size).toBe(widths.length);
  });

  it('renders an extra header slot when given one', () => {
    renderModal({ headerExtra: <span>Draft</span> });
    expect(screen.getByText('Draft')).toBeInTheDocument();
  });

  it('forwards a test id to the dialog', () => {
    renderModal({ 'data-testid': 'create-index-modal' });
    expect(screen.getByTestId('create-index-modal')).toHaveAttribute('role', 'dialog');
  });

  it('takes focus on open, and gives it back on close', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    const view = renderModal();
    /*
     * The dialog, not the close button, takes focus. The header's × is above the children in DOM
     * order, so focusing the first focusable descendant would open every modal with Close focused:
     * the first keystroke goes nowhere and Enter dismisses it. The container is also what a screen
     * reader wants announced.
     */
    expect(document.activeElement).toBe(screen.getByRole('dialog'));

    view.unmount();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  /**
   * `autoFocus` is how form modals name the field the user came to type in. React applies it during
   * the commit, before the parent's mount effect runs, so the shell must not move focus to × after
   * it, or the first thing typed would land on Close.
   */
  it('leaves focus alone when something inside already claimed it', () => {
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
    act(() => {
      api.openModal({
        id: 'autofocus',
        content: (
          <Modal title="Create collection">
            <input aria-label="Collection name" autoFocus />
          </Modal>
        )
      });
    });

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Collection name' }));
  });

  it('prefers a field over the chrome when nothing claimed focus', () => {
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
    act(() => {
      api.openModal({
        id: 'field',
        content: (
          <Modal title="Create collection">
            <button type="button">Browse</button>
            <input aria-label="Collection name" />
          </Modal>
        )
      });
    });

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Collection name' }));
  });

  /**
   * ESCAPE HAD NO HANDLER AND NO TEST, for every modal in the app.
   *
   * The shell's only keydown listener matched `Tab`, so the 26 modals built on it could not be
   * dismissed from the keyboard at all — while the Tab trap actively held focus inside them. Both
   * `biome-ignore` comments on the backdrop justified the click-outside idiom by pointing at "the
   * dialog's own Escape handler", which did not exist. `confirmModal` and `passwordPrompt`, the
   * two dialogs that bypass this shell, were the only ones that handled the key.
   */
  it('closes on Escape', () => {
    renderModal();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('ignores Escape while it is marked undismissable', () => {
    // What a modal with a long task in flight passes, for the reason `ModalFooter` disables
    // Cancel during one: the operation must be stopped, not abandoned by a stray keystroke.
    renderModal({ dismissable: false });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('ignores a backdrop click while it is marked undismissable', () => {
    renderModal({ dismissable: false });
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  /*
   * The close button must not call `dismiss` unchecked, or it would skip Cancel Import while an
   * import runs. It is disabled instead, which also tells a screen reader.
   */
  it('disables the close button while it is marked undismissable', () => {
    renderModal({ dismissable: false });
    const close = screen.getByRole('button', { name: 'Close modal' });

    expect(close).toBeDisabled();
    fireEvent.click(close);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('enables the close button again when the task ends', () => {
    let unlock!: () => void;
    const Locked = () => {
      const [running, setRunning] = useState(true);
      unlock = () => setRunning(false);
      return (
        <Modal title="Import Collection" dismissable={!running}>
          body
        </Modal>
      );
    };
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
    act(() => {
      api.openModal({ id: 'import', content: <Locked /> });
    });
    expect(screen.getByRole('button', { name: 'Close modal' })).toBeDisabled();

    act(() => unlock());
    const close = screen.getByRole('button', { name: 'Close modal' });
    expect(close).toBeEnabled();
    fireEvent.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /**
   * The listener is bound to the dialog, never to `document`. `confirmModal` and `passwordPrompt`
   * render on a layer above this one and capture Escape on `document`; a document listener here
   * would also fire for their keystrokes and tear down both layers at once, so a confirm opened
   * over a modal would take the modal with it.
   */
  it('does not close on an Escape delivered outside the dialog', () => {
    renderModal();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('wraps Tab from the last control back to the first', () => {
    renderModal();
    const dialog = screen.getByRole('dialog');
    const close = screen.getByRole('button', { name: 'Close modal' });
    const last = screen.getByRole('button', { name: 'Inside last' });

    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
  });

  it('wraps Shift+Tab from the first control back to the last', () => {
    renderModal();
    const dialog = screen.getByRole('dialog');
    const close = screen.getByRole('button', { name: 'Close modal' });
    const last = screen.getByRole('button', { name: 'Inside last' });

    close.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('leaves Tab alone in the middle of the cycle, and ignores other keys', () => {
    renderModal();
    const dialog = screen.getByRole('dialog');
    const first = screen.getByRole('button', { name: 'Inside first' });

    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(document.activeElement).toBe(first);
  });
});
