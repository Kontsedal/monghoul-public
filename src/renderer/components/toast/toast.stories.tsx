import { Button } from '@renderer/primitives/form/button';
import type { Meta, StoryObj } from '@storybook/react';
import { useEffect, useRef } from 'react';
import { useToast } from './index';

const meta: Meta = {
  title: 'Components/Toast',
  parameters: { layout: 'centered' }
};

export default meta;
type Story = StoryObj;

/**
 * A toast that is ON SCREEN when the story is photographed.
 *
 * A toast lives about 4s, so a shot of `Interactive` below shows buttons and no toast.
 * `duration: 0` disables the auto-dismiss (`toast/index.tsx`, `duration <= 0` returns before the
 * timer), so these hold.
 *
 * The ref guard is not decoration: enqueueing in an effect without one doubles every toast under
 * React's StrictMode double-invoke, which is exactly the "stack" case pretending to be the
 * single one.
 */
function ToastOnMount({
  enqueue,
  caption
}: {
  enqueue: (toast: ReturnType<typeof useToast>) => void;
  caption: string;
}): React.JSX.Element {
  const toast = useToast();
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    enqueue(toast);
  }, [enqueue, toast]);
  /*
   * The caption is load-bearing, not decoration. Toasts portal to `body`, so a component that
   * returned `null` would leave `#storybook-root` empty, and the shot script's first gate is "the
   * root has children". Rendering one line satisfies the gate and says what the shot is of.
   */
  return <p className="text-11 font-mono text-foreground-tertiary m-0">{caption}</p>;
}

export const Success: Story = {
  render: () => (
    <ToastOnMount
      enqueue={(t) => t.success('Collection created successfully', 0)}
      caption="success"
    />
  )
};

/* `ErrorTone`, not `Error`: the export name would shadow the global, which Biome rejects. `name`
   keeps the story called "Error" so the catalog reads by tone. */
export const ErrorTone: Story = {
  name: 'Error',
  render: () => (
    <ToastOnMount enqueue={(t) => t.error('Failed to delete document', 0)} caption="error" />
  )
};

export const Warning: Story = {
  render: () => (
    <ToastOnMount
      enqueue={(t) => t.warning('This operation will modify 500 documents', 0)}
      caption="warning"
    />
  )
};

export const Info: Story = {
  render: () => (
    <ToastOnMount enqueue={(t) => t.info('Query cached for 5 minutes', 0)} caption="info" />
  )
};

/** A toast with its one action beside Dismiss, as the theme library's apply shows it. */
export const WithAction: Story = {
  render: () => (
    <ToastOnMount
      enqueue={(t) =>
        t.success('Theme "Dusk" applied', 0, { action: { label: 'Undo', onClick: () => {} } })
      }
      caption="success with an action"
    />
  )
};

/**
 * A toast with an action and the DEFAULT duration, as the theme library sends it. It does not
 * expire, so a shot taken after its success's 4 s still shows it.
 */
export const WithActionDefaultDuration: Story = {
  render: () => (
    <ToastOnMount
      enqueue={(t) =>
        t.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick: () => {} } })
      }
      caption="success with an action, default duration"
    />
  )
};

/** All four at once — how the stack orders itself, and how four tones read side by side. */
export const Stack: Story = {
  render: () => (
    <ToastOnMount
      enqueue={(t) => {
        t.success('Collection created successfully', 0);
        t.info('Query cached for 5 minutes', 0);
        t.warning('This operation will modify 500 documents', 0);
        t.error('Failed to delete document', 0);
      }}
      caption="all four tones, stacked"
    />
  )
};

/** The buttons, for driving the real dismiss and hover-pause behaviour by hand in the browser. */
function ToastDemo() {
  const toast = useToast();
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <Button variant="primary" onClick={() => toast.success('Collection created successfully')}>
        Success
      </Button>
      <Button variant="danger" onClick={() => toast.error('Failed to delete document')}>
        Error
      </Button>
      <Button variant="secondary" onClick={() => toast.info('Query cached for 5 minutes')}>
        Info
      </Button>
      <Button
        variant="secondary"
        onClick={() => toast.warning('This operation will modify 500 documents')}
      >
        Warning
      </Button>
    </div>
  );
}

export const Interactive: Story = {
  render: () => <ToastDemo />
};
