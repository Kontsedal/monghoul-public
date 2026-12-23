import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormRow, FormRowField } from '@renderer/primitives/layout/formSection';
import type { ResourceSpec } from '@shared/types';
import { memo } from 'react';

type ResourceKind = 'namespace' | 'cluster' | 'anyResource';

const kindOf = (r: ResourceSpec): ResourceKind =>
  'cluster' in r ? 'cluster' : 'anyResource' in r ? 'anyResource' : 'namespace';

/**
 * Choose the resource a privilege applies to: a database/collection namespace,
 * the whole cluster, or anyResource. The last two are powerful and admin-scoped,
 * so selecting them surfaces a warning.
 *
 * `allowAnyResource` is false for an Atlas-managed connection: the Atlas Admin API cannot grant
 * `anyResource` at all, so offering it means an invalid pick that travels to the API and returns as
 * a mapped 400. Hidden rather than disabled — a disabled option in a `Select` still reads as
 * "available once you do something else", and there is nothing to do.
 */
export const ResourcePicker = memo(function ResourcePicker({
  value,
  onChange,
  roleDb,
  allowAnyResource = true
}: {
  value: ResourceSpec;
  onChange: (r: ResourceSpec) => void;
  roleDb: string;
  allowAnyResource?: boolean;
}) {
  const kind = kindOf(value);
  const ns =
    kind === 'namespace'
      ? (value as { db: string; collection: string })
      : { db: roleDb, collection: '' };

  return (
    <div className="space-y-2">
      <Select
        selectSize="sm"
        value={kind}
        onChange={(k) => {
          if (k === 'cluster') onChange({ cluster: true });
          else if (k === 'anyResource') onChange({ anyResource: true });
          else onChange({ db: roleDb, collection: '' });
        }}
        options={[
          { value: 'namespace', label: 'Database / collection' },
          { value: 'cluster', label: 'Cluster-wide', description: 'admin-database roles only' },
          ...(allowAnyResource
            ? [
                {
                  value: 'anyResource',
                  label: 'Any resource',
                  description: 'internal — use with care'
                }
              ]
            : [])
        ]}
      />
      {kind === 'namespace' && (
        // Side by side, and stacked below the modal floor, where two 77px inputs could
        // not show `collection (blank = all)`.
        <FormRow className="gap-2" data-testid="resource-picker-namespace">
          <FormRowField>
            <Input
              inputSize="sm"
              className="font-mono"
              placeholder="database"
              value={ns.db}
              onChange={(e) => onChange({ db: e.target.value, collection: ns.collection })}
            />
          </FormRowField>
          <FormRowField>
            <Input
              inputSize="sm"
              className="font-mono"
              placeholder="collection (blank = all)"
              value={ns.collection}
              onChange={(e) => onChange({ db: ns.db, collection: e.target.value })}
            />
          </FormRowField>
        </FormRow>
      )}
      {kind === 'cluster' && (
        <AlertBox variant="warning">
          Cluster-wide privileges affect the whole deployment. The role must live on the admin
          database.
        </AlertBox>
      )}
      {kind === 'anyResource' && (
        <AlertBox variant="warning">
          anyResource grants access to everything and is intended for internal use only.
        </AlertBox>
      )}
    </div>
  );
});
