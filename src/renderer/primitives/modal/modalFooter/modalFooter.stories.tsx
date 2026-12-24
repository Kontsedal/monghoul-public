import { Button } from '@renderer/primitives/form/button';
import type { Meta, StoryObj } from '@storybook/react';
import type { ReactNode } from 'react';
import { ModalFooter } from './index';

const meta: Meta<typeof ModalFooter> = {
  title: 'Components/ModalFooter',
  component: ModalFooter,
  parameters: { layout: 'padded' }
};

export default meta;
type Story = StoryObj<typeof ModalFooter>;

/**
 * A dialog's edge around the footer. `maxWidth` rather than a fixed width: a fixed 500px frame
 * would overflow a 280-420px window by itself, so `layout:check` would report the story and not
 * the footer. With it, the check sees the footer's own row wrap in a narrow dialog.
 */
const FooterFrame = ({ children }: { children: ReactNode }) => (
  <div
    style={{
      width: '100%',
      maxWidth: 500,
      border: '1px solid var(--color-border)',
      borderRadius: 8,
      overflow: 'hidden'
    }}
  >
    {children}
  </div>
);

export const SaveCancel: Story = {
  render: () => (
    <FooterFrame>
      <ModalFooter onCancel={() => {}}>
        <Button variant="primary">Save</Button>
      </ModalFooter>
    </FooterFrame>
  )
};

export const Loading: Story = {
  render: () => (
    <FooterFrame>
      <ModalFooter onCancel={() => {}} loading>
        <Button variant="primary" loading>
          Connecting...
        </Button>
      </ModalFooter>
    </FooterFrame>
  )
};

/** A long task in flight: its progress and the one control that stops it. */
export const RunningTask: Story = {
  render: () => (
    <FooterFrame>
      <ModalFooter
        onCancel={() => {}}
        task={{
          cancelLabel: 'Cancel Import',
          onCancel: () => {},
          progress: { progress: 45, description: 'Imported 4,500 of 10,000 documents' }
        }}
      />
    </FooterFrame>
  )
};

export const WithLeftContent: Story = {
  render: () => (
    <FooterFrame>
      <ModalFooter
        onCancel={() => {}}
        leftContent={<Button variant="secondary">Test Connection</Button>}
      >
        <Button variant="primary">Save & Connect</Button>
      </ModalFooter>
    </FooterFrame>
  )
};

export const DangerAction: Story = {
  render: () => (
    <FooterFrame>
      <ModalFooter onCancel={() => {}} cancelLabel="Keep">
        <Button variant="danger">Drop Collection</Button>
      </ModalFooter>
    </FooterFrame>
  )
};
