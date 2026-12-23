import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import type { EjsonMode, ExportFormat, JSONFormat } from '@shared/dataTransfer';
import type React from 'react';
import { MdSettings, MdTune } from 'react-icons/md';

/** Options every format has, whatever the format is. */
interface CommonExportOptions {
  limit: string;
  onLimitChange: (value: string) => void;
  filter: string;
  onFilterChange: (value: string) => void;
  compress: boolean;
  onCompressChange: (value: boolean) => void;
  /**
   * A SQL table's export: rows and a WHERE condition in the engine's SQL, and
   * no EJSON mode or array expansion, because a SQL value is the server's text.
   */
  sqlEngine?: 'postgresql' | 'clickhouse' | 'sqlite' | null;
}

const ENGINE_NAMES = {
  postgresql: 'PostgreSQL',
  clickhouse: 'ClickHouse',
  sqlite: 'SQLite'
} as const;

/** Only meaningful when `format` is `'json'`. */
interface JsonExportOptions {
  ejsonMode: EjsonMode;
  onEjsonModeChange: (value: EjsonMode) => void;
  jsonFormat: JSONFormat;
  onJSONFormatChange: (value: JSONFormat) => void;
  prettyPrint: boolean;
  onPrettyPrintChange: (value: boolean) => void;
}

/** Only meaningful when `format` is `'csv'`. */
interface CsvExportOptions {
  delimiter: string;
  onDelimiterChange: (value: string) => void;
  flattenArrays: boolean;
  onFlattenArraysChange: (value: boolean) => void;
  /** Default ON — Excel has no other way to know the file is UTF-8. */
  bom: boolean;
  onBomChange: (value: boolean) => void;
  /** Default OFF: it changes the text that is written. */
  escapeFormulas: boolean;
  onEscapeFormulasChange: (value: boolean) => void;
}

/**
 * Keyed on `format`, so a caller cannot hand CSV delimiters to a JSON export. Inside the `'json'`
 * arm `json` is present and complete, and `csv` does not exist. Excel has no options of its own,
 * which the third arm says by carrying neither bag.
 */
type MongoDBExportOptionsProps = CommonExportOptions &
  (
    | { format: 'json'; json: JsonExportOptions }
    | { format: 'csv'; csv: CsvExportOptions }
    | { format: Exclude<ExportFormat, 'json' | 'csv'> }
  );

export const MongoDBExportOptions: React.FC<MongoDBExportOptionsProps> = (props) => {
  const { limit, onLimitChange, filter, onFilterChange, compress, onCompressChange } = props;
  const sql = props.sqlEngine ?? null;

  return (
    <>
      <FormSection title="Export Options" icon={MdSettings} variant="outlined">
        <FormGrid cols={2}>
          <FormField label={sql ? 'Row Limit' : 'Document Limit'} description="Leave empty for all">
            <Input
              type="number"
              value={limit}
              onChange={(e) => onLimitChange(e.target.value)}
              placeholder={sql ? 'All rows' : 'All documents'}
            />
          </FormField>
          <FormField
            label={sql ? 'WHERE Condition' : 'MongoDB Filter'}
            description={sql ? `Optional, in ${ENGINE_NAMES[sql]} SQL` : 'Optional JSON query'}
          >
            <Input
              value={filter}
              onChange={(e) => onFilterChange(e.target.value)}
              placeholder={sql ? "status = 'active'" : '{"status": "active"}'}
              className="font-mono text-xs"
            />
          </FormField>
        </FormGrid>
      </FormSection>

      {/*
        One disclosure instead of a bare button: `primitives/layout/disclosure` is a native
        `<details>`, so the label is focusable, Enter and Space both work and the state is
        announced. Uncontrolled: nothing outside this component reads whether it is open.
      */}
      <Disclosure summary="Advanced options" icon={MdTune}>
        {/* One narrowing check instead of five presence checks. */}
        {props.format === 'json' && (
          <FormSection title="JSON Options" variant="outlined">
            {!sql && (
              <FormField label="EJSON Mode" description="Type preservation">
                <Select
                  value={props.json.ejsonMode}
                  onChange={(value) => props.json.onEjsonModeChange(value as EjsonMode)}
                  options={[
                    { value: 'relaxed', label: 'Relaxed (Human-readable dates)' },
                    { value: 'canonical', label: 'Canonical (Strict type fidelity)' }
                  ]}
                />
              </FormField>
            )}
            <FormField label="Format" description="Output structure">
              <Select
                value={props.json.jsonFormat}
                onChange={(value) => props.json.onJSONFormatChange(value as JSONFormat)}
                options={[
                  { value: 'array', label: 'JSON Array [...]' },
                  { value: 'ndjson', label: 'Newline-Delimited JSON' }
                ]}
              />
            </FormField>
            {/* `flex-wrap`: at a 280px window the two checkboxes do not fit one row, so they wrap to
                a second line. */}
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <Checkbox
                checked={props.json.prettyPrint}
                onChange={props.json.onPrettyPrintChange}
                label="Pretty Print (Indented)"
              />
              <Checkbox checked={compress} onChange={onCompressChange} label="Compress (.gz)" />
            </div>
          </FormSection>
        )}

        {props.format === 'csv' && (
          <FormSection title="CSV Options" variant="outlined">
            <FormField label="Delimiter">
              <Select
                value={props.csv.delimiter}
                onChange={props.csv.onDelimiterChange}
                options={[
                  { value: ',', label: 'Comma (,)' },
                  { value: '\t', label: 'Tab' },
                  { value: ';', label: 'Semicolon (;)' },
                  { value: '|', label: 'Pipe (|)' }
                ]}
              />
            </FormField>
            {/* `flex-wrap`, for the same reason as the JSON row above. */}
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {!sql && (
                <Checkbox
                  checked={props.csv.flattenArrays}
                  onChange={props.csv.onFlattenArraysChange}
                  label="Expand Arrays by Index"
                  description="Otherwise arrays are stringified"
                />
              )}
              <Checkbox checked={compress} onChange={onCompressChange} label="Compress (.gz)" />
            </div>
            <Checkbox
              checked={props.csv.bom}
              onChange={props.csv.onBomChange}
              label="UTF-8 BOM"
              description="Excel needs it to read accents and non-Latin text; a few strict parsers read it as part of the first column name"
            />
            <Checkbox
              checked={props.csv.escapeFormulas}
              onChange={props.csv.onEscapeFormulasChange}
              label="Escape Formulas"
              description="Puts ' before text that starts with =, +, - or @, so a spreadsheet does not run it"
            />
          </FormSection>
        )}

        {/*
          Excel has no options, so this arm is one sentence and not a section.
        */}
        {props.format === 'excel' && (
          <p className="text-xs text-foreground-tertiary">
            {sql
              ? 'Excel export writes one sheet. A number with more than 15 digits stays text, so no digit is lost.'
              : 'Excel export uses default settings. Nested objects are flattened automatically.'}
          </p>
        )}
      </Disclosure>
    </>
  );
};
