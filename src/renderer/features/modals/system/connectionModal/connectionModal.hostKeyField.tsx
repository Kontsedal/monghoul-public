/** The saved profile's SSH host key with Forget, shared by the engine forms. */
import { Button } from '@renderer/primitives/form/button';
import { FormField } from '@renderer/primitives/layout/formSection';

/** What the host key field reads of a form's model. */
export interface HostKeyModel {
  recordedHostKey: { keyType: string; sha256: string } | null;
  forgetHostKey(): void;
}

const tertiary = { color: 'var(--color-foreground-tertiary)' };

/** The saved profile's SSH host key, with Forget. */
export function HostKeyField({ model }: { model: HostKeyModel }) {
  const key = model.recordedHostKey;
  return (
    <FormField label="Host key">
      {key ? (
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs"
            title={`${key.keyType} ${key.sha256}`}
          >
            {key.keyType} {key.sha256}
          </span>
          <Button size="sm" variant="secondary" type="button" onClick={model.forgetHostKey}>
            Forget
          </Button>
        </div>
      ) : (
        <span className="text-xs" style={tertiary}>
          No host key recorded. The next connection asks you to trust it.
        </span>
      )}
    </FormField>
  );
}
