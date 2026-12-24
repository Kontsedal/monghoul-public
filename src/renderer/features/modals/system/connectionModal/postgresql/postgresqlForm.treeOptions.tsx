/**
 * The SQL form's "What the Tree Shows", under the tabs as MongoDB's form
 * has it: the tree select every engine shares, then the engine's own tree options.
 */
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { FormSection } from '@renderer/primitives/layout/formSection';
import {
  showsClickhouseSystemDatabases,
  withClickhouseSystemDatabases
} from '@shared/providers/providerUiState';
import { memo, useEffect, useRef } from 'react';
import { MdAccountTree, MdFilterList } from 'react-icons/md';
import { TreeFilterBound } from '../treeFilter/treeFilterBound';

export const PostgresqlTreeOptions = memo(function PostgresqlTreeOptions({
  model,
  openAtFilter = false
}: {
  model: PostgresqlFormModel;
  openAtFilter?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (openAtFilter) ref.current?.scrollIntoView({ block: 'start' });
  }, [openAtFilter]);
  return (
    <div ref={ref}>
      <Disclosure
        summary="What the Tree Shows"
        variant="heading"
        icon={MdFilterList}
        defaultOpen={openAtFilter}
        data-testid="connection-display-options"
      >
        <div className="space-y-4">
          <TreeFilterBound editor={model.treeFilter} />
          {/* ClickHouse has no schema and no other kinds: its one option is its system databases.
              It reads and writes the databases' rule, so it and the tree select agree. */}
          {model.engine?.providerId === 'clickhouse' && (
            <FormSection title="Connection Tree" icon={MdAccountTree}>
              <Checkbox
                checked={showsClickhouseSystemDatabases(model.tree)}
                onChange={(show) =>
                  model.updateTree(withClickhouseSystemDatabases(model.tree, show))
                }
                label="Show system databases"
                description="system and information_schema. The tree select above checks or clears them too."
                data-testid="connection-tree-system-databases"
              />
            </FormSection>
          )}
          {/* The schema and object kind options are PostgreSQL's; ClickHouse has neither level. */}
          {(model.engine?.providerId ?? 'postgresql') === 'postgresql' && (
            <FormSection title="Connection Tree" icon={MdAccountTree}>
              <Checkbox
                checked={model.tree.showAllKinds}
                onChange={(showAllKinds) => model.updateTree({ showAllKinds })}
                label="Show all object types"
                description="Sequences, functions, procedures and types show under Other objects in each schema. Tables and views always show."
                data-testid="connection-tree-all-kinds"
              />
              <Checkbox
                checked={model.tree.alwaysShowSchemas}
                onChange={(alwaysShowSchemas) => model.updateTree({ alwaysShowSchemas })}
                label="Always show schemas"
                description="When off, a database with one schema shows its tables directly."
                data-testid="connection-tree-schemas"
              />
              <Checkbox
                checked={model.tree.showSystemSchemas}
                onChange={(showSystemSchemas) => model.updateTree({ showSystemSchemas })}
                label="Show system schemas"
                description="information_schema and the pg_ schemas."
                data-testid="connection-tree-system-schemas"
              />
            </FormSection>
          )}
        </div>
      </Disclosure>
    </div>
  );
});
