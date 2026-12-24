import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { TagList } from '@renderer/primitives/form/tagList';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import {
  STAGE_EDITS_LABEL,
  STAGE_EDITS_MONGO_DESCRIPTION
} from '@renderer/workspace/providers/stageEdits';
import type { ConnectionType, ReadPreference } from '@shared/types';
import { memo } from 'react';
import { MdSettings, MdShield, MdSpeed } from 'react-icons/md';

type Controller = ConnectionModalController;

/**
 * The Advanced tab: query settings, replica-set configuration and write protection.
 */
export const AdvancedTab = memo(function AdvancedTab({ ctrl }: { ctrl: Controller }) {
  return (
    <div className="space-y-4">
      <FormSection title="Query Settings" icon={MdSpeed}>
        <FormGrid cols={2}>
          <FormField
            label="Timeout Duration"
            description="Max wait time for query execution (1-3600s)"
          >
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                max={3600}
                value={ctrl.timeoutMs / 1000}
                onChange={(e) => ctrl.setTimeoutSeconds(e.target.value)}
                /* On the wrapper, so "seconds" sits beside the field rather than at the
               far edge of the column — see the note in `mcpModal`'s port row. */
                wrapperClassName="w-28 shrink-0"
              />
              <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                seconds
              </span>
            </div>
          </FormField>
          <FormField
            label="Result Auto-Cap"
            description="Max documents per query. Queries with .limit() are not affected."
          >
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min="1"
                max="1000000"
                value={ctrl.resultCap ?? ''}
                onChange={(e) =>
                  ctrl.setResultCap(e.target.value ? Number(e.target.value) : undefined)
                }
                placeholder="1000"
                wrapperClassName="w-28 shrink-0"
              />
              <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                docs
              </span>
            </div>
          </FormField>
        </FormGrid>
        <Checkbox
          checked={ctrl.autoExplain}
          onChange={ctrl.setAutoExplain}
          label="Auto-explain"
          description="Collect execution plan stats for each query: documents scanned, and which index was used."
        />
        <Checkbox
          checked={ctrl.autoRunOnOpen}
          onChange={ctrl.setAutoRunOnOpen}
          label="Auto-run on open"
          description="Run the tab's code automatically the first time a query tab is opened."
        />
        <FormGrid cols={2}>
          <FormField
            label="Auto Schema Analysis"
            description="Override the global setting for this connection"
          >
            <Select
              value={ctrl.autoSchemaAnalysis}
              onChange={(v) => ctrl.setAutoSchemaAnalysis(v as 'default' | 'on' | 'off')}
              options={[
                { value: 'default', label: 'Default (global setting)' },
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' }
              ]}
            />
          </FormField>
          <FormField
            label="Schema Sample Size"
            description="Documents to sample for schema analysis"
          >
            <Select
              value={String(ctrl.schemaSampleSize)}
              onChange={(v) =>
                ctrl.setSchemaSampleSize(
                  v === 'default' ? 'default' : (Number(v) as 50 | 100 | 500)
                )
              }
              options={[
                { value: 'default', label: 'Default (global setting)' },
                { value: '50', label: '50 documents' },
                { value: '100', label: '100 documents' },
                { value: '500', label: '500 documents' }
              ]}
            />
          </FormField>
        </FormGrid>
        {/*
          A CHECKBOX rather than the three-state Select its two neighbours use, and the difference
          is not cosmetic. Those two defer to a real global setting, so `Default` there is a third
          behaviour. This one has no third behaviour to offer: the connection setting is checked
          FIRST and can only refuse, never widen the global log mode, so an explicit `On` would be
          indistinguishable from saying nothing. A dropdown whose middle option does nothing is
          worse than the checkbox that matches what the setting actually is.
        */}
        <Checkbox
          checked={ctrl.storeResultDocs !== 'off'}
          onChange={(checked) => ctrl.setStoreResultDocs(checked ? 'default' : 'off')}
          label="Save query results"
          description="When off, result documents stay out of the local database and the query log. Rows still show while the app is open. After a restart a tab restores its code, its timings and its saved chart, and you run it again to see rows."
          data-testid="connection-store-result-docs"
        />
      </FormSection>

      <FormSection title="Replica Set Configuration" icon={MdSettings}>
        <FormField
          label="Connection Type"
          description="Choose between direct connection or replica set"
        >
          <Select
            value={ctrl.connectionType}
            onChange={(value) => ctrl.setConnectionType(value as ConnectionType)}
            options={[
              { value: 'direct', label: 'Direct Connection (Single Server)' },
              { value: 'replica-set', label: 'Replica Set (High Availability)' }
            ]}
          />
        </FormField>
        {ctrl.connectionType === 'replica-set' && (
          <>
            <FormField
              label="Replica Set Name"
              required
              description="Name of the MongoDB replica set"
            >
              <Input
                value={ctrl.replicaSetName}
                onChange={(e) => ctrl.setReplicaSetName(e.target.value)}
                placeholder="rs0"
              />
            </FormField>
            <FormField
              label="Read Preference"
              description="Determines which replica set members receive read operations"
            >
              <Select
                value={ctrl.readPreference}
                onChange={(value) => ctrl.setReadPreference(value as ReadPreference)}
                options={[
                  {
                    value: 'primary',
                    label: 'Primary (Default - Read from primary only)'
                  },
                  {
                    value: 'primaryPreferred',
                    label: 'Primary Preferred (Read from primary, fallback to secondary)'
                  },
                  {
                    value: 'secondary',
                    label: 'Secondary (Read from secondary replicas only)'
                  },
                  {
                    value: 'secondaryPreferred',
                    label: 'Secondary Preferred (Read from secondary, fallback to primary)'
                  },
                  {
                    value: 'nearest',
                    label: 'Nearest (Read from lowest latency member)'
                  }
                ]}
              />
            </FormField>
          </>
        )}
      </FormSection>

      <FormSection title="Write Protection" icon={MdShield} testId="write-protection-section">
        <Checkbox
          checked={ctrl.writeProtectionEnabled}
          onChange={ctrl.setWriteProtectionEnabled}
          // One name for one setting: it confirms every write, an insert too.
          label="Confirm every write on this connection"
          description="A dialog asks before each query that changes data: insert, update, delete, drop and the like. With the lists below, only in those databases and collections."
        />
        {ctrl.writeProtectionEnabled && (
          <>
            <FormField
              label="Protected Databases"
              description="Only require confirmation for these databases (empty = all databases)"
            >
              <AutocompleteInput
                value={ctrl.newProtectedDbInput}
                onChange={(v) => ctrl.setNewProtectedDbInput(v)}
                onSelect={(v) => {
                  if (v && !ctrl.protectedDatabases.includes(v)) {
                    ctrl.setProtectedDatabases([...ctrl.protectedDatabases, v]);
                  }
                  ctrl.setNewProtectedDbInput('');
                }}
                options={ctrl.protectedDbAutocompleteOptions}
                placeholder="Type to add a database..."
              />
            </FormField>
            {ctrl.protectedDatabases.length > 0 && (
              <TagList
                items={ctrl.protectedDatabases}
                onRemove={(db) =>
                  ctrl.setProtectedDatabases(ctrl.protectedDatabases.filter((d) => d !== db))
                }
              />
            )}
            <FormField
              label="Protected Collections"
              description="Only require confirmation for these collections (empty = all collections)"
            >
              <AutocompleteInput
                value={ctrl.newProtectedCollInput}
                onChange={(v) => ctrl.setNewProtectedCollInput(v)}
                onSelect={(v) => {
                  if (v && !ctrl.protectedCollections.includes(v)) {
                    ctrl.setProtectedCollections([...ctrl.protectedCollections, v]);
                  }
                  ctrl.setNewProtectedCollInput('');
                }}
                options={ctrl.protectedCollAutocompleteOptions}
                placeholder="Type to add a collection..."
              />
            </FormField>
            {ctrl.protectedCollections.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {ctrl.protectedCollections.map((coll) => {
                  const dbs = ctrl.protectedCollectionDatabases[coll];
                  return (
                    <span
                      key={coll}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border"
                      style={{
                        backgroundColor: 'var(--color-background-tertiary)',
                        borderColor: 'var(--color-border-hover)',
                        color: 'var(--color-foreground)'
                      }}
                    >
                      {coll}
                      {dbs && dbs.length > 0 && (
                        <span style={{ color: 'var(--color-foreground-tertiary)' }}>
                          ({dbs.join(', ')})
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          ctrl.setProtectedCollections(
                            ctrl.protectedCollections.filter((c) => c !== coll)
                          )
                        }
                        className="transition-colors text-foreground-secondary hover:text-error"
                        title="Remove"
                        aria-label="Remove from list"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </>
        )}
        {/* The SQL forms' setting and label, under Write Protection. MongoDB's default is
            off, so its line says what on does. */}
        <Checkbox
          checked={ctrl.stageEdits}
          onChange={ctrl.setStageEdits}
          label={STAGE_EDITS_LABEL}
          description={STAGE_EDITS_MONGO_DESCRIPTION}
          data-testid="connection-stage-edits"
        />
      </FormSection>
    </div>
  );
});
