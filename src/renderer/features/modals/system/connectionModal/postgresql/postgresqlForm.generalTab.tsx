import { POSTGRESQL_FORM } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormGrid } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { PasteUrl } from '../connectionModal.pasteUrl';
import { SecretInput } from '../connectionModal.secretInput';
import { TlsWeakerNote } from '../connectionModal.tlsWeakerNote';
import { sqlFormTexts } from '../sql/sqlFormTexts';

/** General: Paste URL, the endpoint, the user, the password and Save password. */
export const PostgresqlGeneralTab = memo(function PostgresqlGeneralTab({
  model
}: {
  model: PostgresqlFormModel;
}) {
  const { draft, errors } = model;
  return (
    <div className="space-y-4">
      <PasteUrl
        model={model}
        description={sqlFormTexts(model.engine).pasteDescription}
        placeholder={sqlFormTexts(model.engine).pastePlaceholder}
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
            placeholder={String((model.engine ?? POSTGRESQL_FORM).portFor(draft.tlsMode))}
            invalid={!!errors.port}
            data-testid="connection-port-input"
          />
        </FormField>
      </FormGrid>
      <FormField
        label="Database"
        required
        description="Test Connection connects to this database."
        error={errors.database}
      >
        <Input
          value={draft.database}
          onChange={(e) => model.update({ database: e.target.value })}
          placeholder={(model.engine ?? POSTGRESQL_FORM).defaults.database}
          invalid={!!errors.database}
          data-testid="connection-database-input"
        />
      </FormField>
      <FormField label="Username" required error={errors.username}>
        <Input
          value={draft.username}
          onChange={(e) => model.update({ username: e.target.value })}
          autoComplete="off"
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
