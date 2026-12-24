import type { RedisFormModel } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormGrid } from '@renderer/primitives/layout/formSection';
import { RD_PORT } from '@shared/providers/redis/redisLimits';
import { memo } from 'react';
import { PasteUrl } from '../connectionModal.pasteUrl';
import { SecretInput } from '../connectionModal.secretInput';
import { TlsWeakerNote } from '../connectionModal.tlsWeakerNote';

/** General: Paste URL, the endpoint, the database, the user, the password and Save password. */
export const RedisGeneralTab = memo(function RedisGeneralTab({ model }: { model: RedisFormModel }) {
  const { draft, errors } = model;
  return (
    <div className="space-y-4">
      <PasteUrl
        model={model}
        description="A redis:// or rediss:// URL. The password goes into the password box and is not kept with the URL."
        placeholder="redis://user:password@host:6379/0"
      />
      <FormGrid cols={2}>
        <FormField label="Host" required error={errors.host}>
          <Input
            value={draft.host}
            onChange={(e) => model.update({ host: e.target.value })}
            placeholder="localhost"
            invalid={!!errors.host}
            data-testid="connection-host-input"
          />
        </FormField>
        <FormField label="Port" error={errors.port}>
          <Input
            value={draft.port}
            inputMode="numeric"
            onChange={(e) => model.update({ port: e.target.value })}
            placeholder={String(RD_PORT.default)}
            invalid={!!errors.port}
            data-testid="connection-port-input"
          />
        </FormField>
      </FormGrid>
      {/* A number, not a 0-15 list: Valkey and managed services can have more. */}
      <FormField
        label="Database"
        description="Redis starts with 16 databases, 0 to 15. Test Connection says if the server has this one."
        error={errors.database}
      >
        <Input
          value={draft.database}
          inputMode="numeric"
          onChange={(e) => model.update({ database: e.target.value })}
          placeholder="0"
          invalid={!!errors.database}
          data-testid="connection-database-input"
        />
      </FormField>
      <FormField
        label="Username"
        description="Leave it empty for the server's default user."
        error={errors.username}
      >
        <Input
          value={draft.username}
          onChange={(e) => model.update({ username: e.target.value })}
          autoComplete="off"
          placeholder="default"
          invalid={!!errors.username}
          data-testid="connection-username-input"
        />
      </FormField>
      <FormField label="Password">
        <SecretInput
          state={model.secrets.password}
          value={draft.password}
          onChange={(password) => model.update({ password })}
          onClear={() => model.clearSecret('password')}
          onUndo={() => model.undoClearSecret('password')}
          placeholder={draft.passwordSet ? 'Empty password, from the URL' : 'Password'}
          label="Password"
          revealable
          testId="connection-password-input"
        />
      </FormField>
      <Checkbox
        checked={draft.savePassword}
        onChange={(savePassword) => model.update({ savePassword })}
        label="Save password"
        description="When off, Monghoul keeps the password for this session only and asks for it after a restart."
        data-testid="connection-save-password"
      />
      <TlsWeakerNote text={model.tlsWeaker} testId="connection-tls-weaker-general" />
    </div>
  );
});
