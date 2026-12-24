import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import type { Meta, StoryObj } from '@storybook/react';
import { MdCloud, MdLock, MdSettings, MdStorage } from 'react-icons/md';
import { FormField, FormGrid, FormSection } from './index';

const meta: Meta<typeof FormSection> = {
  title: 'Components/FormSection',
  component: FormSection,
  argTypes: {
    variant: { control: 'select', options: ['default', 'outlined', 'subtle'] }
  }
};

export default meta;
type Story = StoryObj<typeof FormSection>;

export const Default: Story = {
  render: () => (
    <div style={{ width: 480 }}>
      <FormSection title="Connection" icon={MdCloud}>
        <FormField label="Host" required>
          <Input placeholder="localhost" />
        </FormField>
        <FormGrid>
          <FormField label="Port">
            <Input placeholder="27017" />
          </FormField>
          <FormField label="Database">
            <Input placeholder="mydb" />
          </FormField>
        </FormGrid>
      </FormSection>
    </div>
  )
};

export const Outlined: Story = {
  render: () => (
    <div style={{ width: 480 }}>
      <FormSection
        title="Authentication"
        icon={MdLock}
        iconColor="var(--color-warning)"
        variant="outlined"
      >
        <FormField label="Auth Mechanism">
          <Select
            options={[
              { value: 'scram-sha-256', label: 'SCRAM-SHA-256' },
              { value: 'scram-sha-1', label: 'SCRAM-SHA-1' },
              { value: 'x509', label: 'X.509 Certificate' }
            ]}
            value="scram-sha-256"
          />
        </FormField>
        <FormGrid>
          <FormField label="Username" required>
            <Input placeholder="admin" />
          </FormField>
          <FormField label="Password" required>
            <Input type="password" placeholder="••••••••" />
          </FormField>
        </FormGrid>
        <FormField label="Auth Database">
          <Input placeholder="admin" />
        </FormField>
      </FormSection>
    </div>
  )
};

export const Subtle: Story = {
  render: () => (
    <div style={{ width: 480 }}>
      <FormSection title="Advanced Options" icon={MdSettings} variant="subtle">
        <Checkbox
          checked={true}
          label="Enable SSL/TLS"
          description="Use encrypted connection"
          onChange={() => {}}
        />
        <Checkbox
          checked={false}
          label="Direct Connection"
          description="Connect directly to a specific host"
          onChange={() => {}}
        />
      </FormSection>
    </div>
  )
};

export const InlineFields: Story = {
  render: () => (
    <div style={{ width: 480 }}>
      <FormSection title="Storage" icon={MdStorage}>
        <FormField label="Max Pool Size" inline>
          <Input placeholder="100" inputSize="sm" />
        </FormField>
        <FormField label="Timeout (ms)" inline>
          <Input placeholder="5000" inputSize="sm" />
        </FormField>
        <FormField label="Retry Writes" inline>
          <Checkbox checked={true} onChange={() => {}} size="sm" />
        </FormField>
      </FormSection>
    </div>
  )
};

export const WithErrors: Story = {
  render: () => (
    <div style={{ width: 480 }}>
      <FormSection title="Connection" icon={MdCloud} iconColor="var(--color-error)">
        {/* `invalid`, not `error`: `FormField` prints the message, so the field asks for the
            border alone. Passing `error` to both would print it twice. */}
        <FormField label="Host" required error="Host is required">
          <Input placeholder="localhost" invalid />
        </FormField>
        <FormField label="Port" required error="Port must be between 1 and 65535">
          <Input placeholder="27017" invalid value="99999" onChange={() => {}} />
        </FormField>
      </FormSection>
    </div>
  )
};

export const ThreeColumnGrid: Story = {
  render: () => (
    <div style={{ width: 600 }}>
      <FormSection title="Replica Set" icon={MdStorage}>
        <FormGrid cols={3}>
          <FormField label="Host 1">
            <Input placeholder="host1:27017" inputSize="sm" />
          </FormField>
          <FormField label="Host 2">
            <Input placeholder="host2:27017" inputSize="sm" />
          </FormField>
          <FormField label="Host 3">
            <Input placeholder="host3:27017" inputSize="sm" />
          </FormField>
        </FormGrid>
        <FormField label="Replica Set Name">
          <Input placeholder="rs0" />
        </FormField>
      </FormSection>
    </div>
  )
};
