/**
 * The Redis fields of the export window: the key pattern, the key
 * type, the key limit, and the note on what the file holds.
 */

import { REDIS_EXPORT_NOTE } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.redis';
import type { ExportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { MdKey } from 'react-icons/md';

type RedisFields = NonNullable<ExportCollectionController['redis']>;

export function RedisExportOptions({ redis }: { redis: RedisFields }) {
  return (
    <FormSection title="Keys" icon={MdKey}>
      <FormField
        label="Key pattern"
        description="Matches keys the way SCAN MATCH does. * exports every key."
        {...(redis.patternError ? { error: redis.patternError } : {})}
      >
        <Input
          aria-label="Key pattern"
          value={redis.pattern}
          onChange={(e) => redis.setPattern(e.target.value)}
          placeholder="*"
        />
      </FormField>
      <FormGrid cols={2}>
        <FormField label="Key type" {...(redis.typeError ? { error: redis.typeError } : {})}>
          <Select
            aria-label="Key type"
            value={redis.type}
            onChange={redis.setType}
            options={redis.typeOptions}
          />
        </FormField>
        <FormField
          label="Max keys"
          description="At most 1,000,000."
          {...(redis.maxKeysError ? { error: redis.maxKeysError } : {})}
        >
          <Input
            aria-label="Max keys"
            value={redis.maxKeys}
            onChange={(e) => redis.setMaxKeys(e.target.value)}
            placeholder="No limit"
            inputMode="numeric"
          />
        </FormField>
      </FormGrid>
      <p className="text-xs text-foreground-secondary" data-testid="redis-export-note">
        {REDIS_EXPORT_NOTE}
      </p>
    </FormSection>
  );
}
