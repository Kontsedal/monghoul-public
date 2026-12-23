import { POSTGRESQL_FORM } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { stagesAlways } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.draft';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import {
  STAGE_EDITS_ALWAYS_DESCRIPTION,
  STAGE_EDITS_DESCRIPTION,
  STAGE_EDITS_LABEL
} from '@renderer/workspace/providers/stageEdits';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import { memo } from 'react';
import { MdSettings, MdShield } from 'react-icons/md';

const range = (limit: { min: number; max: number }, scale = 1) =>
  `${limit.min / scale} to ${limit.max / scale}`;

/** Advanced: the access mode, the limits, result storage and the AI approval. */
export const PostgresqlAdvancedTab = memo(function PostgresqlAdvancedTab({
  model
}: {
  model: PostgresqlFormModel;
}) {
  const { draft, errors } = model;
  const alwaysStaged = stagesAlways(model.engine ?? POSTGRESQL_FORM);
  return (
    <div className="space-y-4">
      <FormSection title="Access and limits" icon={MdSettings}>
        <FormField
          label="Access mode"
          description="Read-only refuses statements that change data. The role's own permissions still apply in both modes."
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
            description={`From ${range((model.engine ?? POSTGRESQL_FORM).limits.connectTimeoutMs, 1000)}.`}
            error={errors.connectTimeoutSeconds}
          >
            <Input
              value={draft.connectTimeoutSeconds}
              inputMode="numeric"
              onChange={(e) => model.update({ connectTimeoutSeconds: e.target.value })}
              invalid={!!errors.connectTimeoutSeconds}
              data-testid="connection-connect-timeout"
            />
          </FormField>
          <FormField
            label="Query timeout (seconds)"
            description={`From ${range((model.engine ?? POSTGRESQL_FORM).limits.queryTimeoutMs, 1000)}.`}
            error={errors.queryTimeoutSeconds}
          >
            <Input
              value={draft.queryTimeoutSeconds}
              inputMode="numeric"
              onChange={(e) => model.update({ queryTimeoutSeconds: e.target.value })}
              invalid={!!errors.queryTimeoutSeconds}
              data-testid="connection-query-timeout"
            />
          </FormField>
        </FormGrid>
        <FormField
          label="Result cap (rows)"
          description={`From ${range(SQL_RESULT_CAP)}. It limits the rows a query returns, not the rows a statement changes.`}
          error={errors.resultCap}
        >
          <Input
            value={draft.resultCap}
            inputMode="numeric"
            onChange={(e) => model.update({ resultCap: e.target.value })}
            invalid={!!errors.resultCap}
            data-testid="connection-result-cap"
          />
        </FormField>
        <Checkbox
          checked={draft.storeResultDocs === 'on'}
          onChange={(checked) => model.update({ storeResultDocs: checked ? 'on' : 'off' })}
          label="Save query results"
          description="When off, result rows stay out of the local database and the query log. Rows still show while the app is open."
          data-testid="connection-store-result-docs"
        />
        {/* MongoDB's setting and words; a SQL tab runs only a read on open. */}
        <Checkbox
          checked={draft.autoRunOnOpen}
          onChange={(autoRunOnOpen) => model.update({ autoRunOnOpen })}
          label="Auto-run on open"
          description="Run a query automatically the first time its tab is opened from the tree or a saved query. Only a read runs."
          data-testid="connection-auto-run-on-open"
        />
      </FormSection>
      {/* MongoDB's Write Protection section and words: the switch asks before every
          write on the profile, the user's SQL and grid changes too, not before an
          assistant's read. PostgreSQL has no protected database or table lists yet. */}
      <FormSection title="Write Protection" icon={MdShield} testId="write-protection-section">
        <Checkbox
          checked={draft.writeProtection}
          onChange={(writeProtection) => model.update({ writeProtection })}
          // One name for one setting: it confirms every write, an INSERT too.
          label="Confirm every write on this connection"
          description="A dialog asks before each statement that changes data (INSERT, UPDATE, DELETE, DROP and the like) and before grid changes apply."
          data-testid="connection-write-protection"
        />
        {/* ClickHouse writes a grid edit as a mutation with no transaction: its edits always
            stage, so the box shows on and says why it cannot change. */}
        <Checkbox
          checked={alwaysStaged || draft.stageEdits}
          onChange={(stageEdits) => model.update({ stageEdits })}
          disabled={alwaysStaged}
          label={STAGE_EDITS_LABEL}
          description={alwaysStaged ? STAGE_EDITS_ALWAYS_DESCRIPTION : STAGE_EDITS_DESCRIPTION}
          data-testid="connection-stage-edits"
        />
      </FormSection>
    </div>
  );
});
