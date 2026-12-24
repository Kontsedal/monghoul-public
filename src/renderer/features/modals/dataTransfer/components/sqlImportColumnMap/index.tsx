/**
 * The column map of a SQL table's import: one row per file field, with
 * its first value and the column it goes to, or Skip. A column the import cannot write is shown and
 * not choosable, with the reason. The map's problem (a required column left out, an upsert's key)
 * shows under it, and Start stays off until it is gone. A CSV file has the Empty cell is NULL box.
 * While the review or the import runs (`disabled`), the box and the column choices do not change.
 * A file with no row after its header shows no sample under a field.
 */
import type { SqlImportView } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import { FormSection } from '@renderer/primitives/layout/formSection';
import type React from 'react';
import { MdViewColumn } from 'react-icons/md';

export const SqlImportColumnMap: React.FC<{
  sql: SqlImportView;
  csv: boolean;
  disabled?: boolean;
}> = ({ sql, csv, disabled = false }) => (
  <FormSection title="Columns" icon={MdViewColumn}>
    {csv && (
      <Checkbox
        checked={sql.nullEmpty}
        onChange={sql.setNullEmpty}
        label="Empty cell is NULL"
        description="Off: an empty cell is empty text, which only a text column takes"
        disabled={disabled}
      />
    )}
    {sql.previewLoading && (
      <p className="text-11 text-foreground-tertiary" data-testid="sql-import-loading">
        Reading the file…
      </p>
    )}
    {sql.previewError !== null && (
      <AlertBox variant="error" title="The file cannot be imported:">
        {sql.previewError}
      </AlertBox>
    )}
    {sql.rows.length === 0 && !sql.previewLoading && sql.previewError === null && (
      <p className="text-11 text-foreground-tertiary">
        Choose a file to map its fields to columns.
      </p>
    )}
    {sql.rows.length > 0 && (
      <div
        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-3 gap-y-1.5 items-center"
        data-testid="sql-import-map"
      >
        <span className="text-11 font-semibold text-foreground-tertiary">File field</span>
        <span className="text-11 font-semibold text-foreground-tertiary">Column</span>
        {sql.rows.map((row) => (
          <SqlImportFieldRowView key={row.field} sql={sql} row={row} disabled={disabled} />
        ))}
      </div>
    )}
    {sql.problem !== null && sql.rows.length > 0 && (
      <AlertBox variant="warning" title="Before the import:">
        <span data-testid="sql-import-problem">{sql.problem}</span>
      </AlertBox>
    )}
  </FormSection>
);

function SqlImportFieldRowView({
  sql,
  row,
  disabled
}: {
  sql: SqlImportView;
  row: SqlImportView['rows'][number];
  disabled: boolean;
}): React.JSX.Element {
  const sample = row.sample === null ? 'NULL' : row.sample;
  return (
    <>
      <div className="min-w-0">
        <div className="font-mono text-xs text-foreground truncate" title={row.field}>
          {row.field}
        </div>
        {sample !== undefined && (
          <div className="font-mono text-10 text-foreground-tertiary truncate" title={sample}>
            {sample}
          </div>
        )}
      </div>
      <Select
        aria-label={`Column for ${row.field}`}
        data-testid={`sql-import-column-${row.field}`}
        value={row.column}
        onChange={(column) => sql.setColumn(row.field, column)}
        options={sql.columnOptions}
        selectSize="sm"
        searchable={sql.columnOptions.length > 12}
        disabled={disabled}
      />
    </>
  );
}
