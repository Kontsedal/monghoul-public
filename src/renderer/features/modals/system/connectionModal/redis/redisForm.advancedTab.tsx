import type { RedisFormModel } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import {
  STAGE_EDITS_DESCRIPTION,
  STAGE_EDITS_LABEL
} from '@renderer/workspace/providers/stageEdits';
import type { RedisKeySeparator } from '@shared/providers/redis/redisConfig';
import {
  RD_CONNECT_TIMEOUT_MS,
  RD_KEY_SEPARATORS,
  RD_QUERY_TIMEOUT_MS,
  RD_SCAN_COUNT
} from '@shared/providers/redis/redisLimits';
import { memo } from 'react';
import { MdSettings, MdShield, MdStorage } from 'react-icons/md';

const range = (limit: { min: number; max: number }, scale = 1) =>
  `${(limit.min / scale).toLocaleString('en-US')} to ${(limit.max / scale).toLocaleString('en-US')}`;

/**
 * Advanced: the access mode, the time limits, the key browser's
 * separator, scan batch and database list, result storage and the write approval.
 */
export const RedisAdvancedTab = memo(function RedisAdvancedTab({
  model
}: {
  model: RedisFormModel;
}) {
  const { draft, errors } = model;
  return (
    <div className="space-y-4">
      <FormSection title="Access and limits" icon={MdSettings}>
        {/* Redis has no read-only session on a primary: the app refuses writes. */}
        <FormField
          label="Access mode"
          description="Read-only makes Monghoul refuse commands that change data. The server may still allow them for this user."
        >
          <Select
            value={draft.accessMode}
            onChange={(value) => model.update({ accessMode: value as 'read-only' | 'read-write' })}
            options={[
              { value: 'read-write', label: 'Read/write' },
              { value: 'read-only', label: 'Read-only' }
            ]}
            data-testid="connection-access-mode"
          />
        </FormField>
        <FormGrid cols={2}>
          <FormField
            label="Connect timeout (seconds)"
            description={`From ${range(RD_CONNECT_TIMEOUT_MS, 1000)}.`}
            error={errors.connectTimeoutSeconds}
          >
            <Input
              value={draft.connectTimeoutSeconds}
              inputMode="decimal"
              onChange={(e) => model.update({ connectTimeoutSeconds: e.target.value })}
              invalid={!!errors.connectTimeoutSeconds}
              data-testid="connection-connect-timeout"
            />
          </FormField>
          <FormField
            label="Command time limit (seconds)"
            description={`From ${range(RD_QUERY_TIMEOUT_MS, 1000)}.`}
            error={errors.queryTimeoutSeconds}
          >
            <Input
              value={draft.queryTimeoutSeconds}
              inputMode="decimal"
              onChange={(e) => model.update({ queryTimeoutSeconds: e.target.value })}
              invalid={!!errors.queryTimeoutSeconds}
              data-testid="connection-query-timeout"
            />
          </FormField>
        </FormGrid>
      </FormSection>
      <FormSection title="Key browser" icon={MdStorage}>
        <FormGrid cols={2}>
          <FormField
            label="Key separator"
            description="The character that groups keys into folders, such as user:1."
          >
            <Select
              value={draft.keySeparator === '' ? 'none' : draft.keySeparator}
              onChange={(value) =>
                model.update({ keySeparator: (value === 'none' ? '' : value) as RedisKeySeparator })
              }
              options={RD_KEY_SEPARATORS.map((separator) => ({
                value: separator === '' ? 'none' : separator,
                label: separator === '' ? 'None' : separator
              }))}
              data-testid="connection-key-separator"
            />
          </FormField>
          <FormField
            label="Scan batch (keys)"
            description={`The COUNT of each SCAN call, from ${range(RD_SCAN_COUNT)}.`}
            error={errors.scanCount}
          >
            <Input
              value={draft.scanCount}
              inputMode="numeric"
              onChange={(e) => model.update({ scanCount: e.target.value })}
              invalid={!!errors.scanCount}
              data-testid="connection-scan-count"
            />
          </FormField>
        </FormGrid>
        <FormField label="Database list" description="The databases the connection tree shows.">
          <Select
            value={draft.databaseFilter}
            onChange={(value) => model.update({ databaseFilter: value as 'with-keys' | 'all' })}
            options={[
              { value: 'with-keys', label: 'Only databases with keys' },
              { value: 'all', label: 'All databases' }
            ]}
            data-testid="connection-database-filter"
          />
        </FormField>
        <Checkbox
          checked={draft.storeResultDocs === 'on'}
          onChange={(checked) => model.update({ storeResultDocs: checked ? 'on' : 'off' })}
          label="Save command results"
          description="When off, replies stay out of the local database and the command log. Replies still show while the app is open."
          data-testid="connection-store-result-docs"
        />
      </FormSection>
      <FormSection title="Write Protection" icon={MdShield} testId="write-protection-section">
        <Checkbox
          checked={draft.writeProtection}
          onChange={(writeProtection) => model.update({ writeProtection })}
          label="Confirm every write on this connection"
          description="A dialog asks before each command that changes data, such as SET, DEL or EXPIRE."
          data-testid="connection-write-protection"
        />
        <Checkbox
          checked={draft.stageEdits}
          onChange={(stageEdits) => model.update({ stageEdits })}
          label={STAGE_EDITS_LABEL}
          description={STAGE_EDITS_DESCRIPTION}
          data-testid="connection-stage-edits"
        />
      </FormSection>
    </div>
  );
});
