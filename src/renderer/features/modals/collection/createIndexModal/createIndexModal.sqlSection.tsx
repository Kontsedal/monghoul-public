/**
 * The SQL part of the Create Index window: the name, the engine's options and
 * fields, the condition, the statement and a run's note, under the shared key rows. MongoDB's
 * window draws its own options, filter and preview instead.
 */

import type { SqlIndexExtras } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { DesignPreview, DesignRunNoteBox } from '@renderer/features/modals/sql/designPreview';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdTune } from 'react-icons/md';

export const SqlIndexSection = memo(function SqlIndexSection({
  sql,
  indexName,
  setIndexName,
  defaultIndexName,
  disabled
}: {
  sql: SqlIndexExtras;
  indexName: string;
  setIndexName: (value: string) => void;
  defaultIndexName: string;
  disabled: boolean;
}) {
  return (
    <>
      {sql.readOnly && (
        <AlertBox variant="info">
          This connection is read-only, so the index cannot be created here. Open as Draft gives you
          the statement to run on a connection that can write.
        </AlertBox>
      )}

      <FormField
        label="Index Name"
        description={sql.nameDescription}
        {...(sql.nameError ? { error: sql.nameError } : {})}
      >
        <Input
          data-testid="create-index-name"
          value={indexName}
          onChange={(event) => setIndexName(event.target.value)}
          placeholder={defaultIndexName}
          className="font-mono"
          inputSize="sm"
          invalid={sql.nameError !== undefined}
          disabled={disabled}
        />
      </FormField>

      {(sql.options.length > 0 || sql.extraFields.length > 0) && (
        <FormSection title="Options" icon={MdTune}>
          {sql.extraFields.length > 0 && (
            <FormGrid cols={2}>
              {sql.extraFields.map((field) => (
                <FormField
                  key={field.id}
                  label={field.label}
                  {...(field.description ? { description: field.description } : {})}
                  {...(field.kind !== 'select' && field.error ? { error: field.error } : {})}
                >
                  {field.kind === 'select' ? (
                    <Select
                      options={field.options}
                      value={field.value}
                      onChange={field.onChange}
                      disabled={disabled}
                    />
                  ) : (
                    <Input
                      value={field.value}
                      onChange={(event) => field.onChange(event.target.value)}
                      {...(field.placeholder ? { placeholder: field.placeholder } : {})}
                      inputMode={field.kind === 'number' ? 'numeric' : undefined}
                      className="font-mono"
                      inputSize="sm"
                      invalid={field.error !== undefined}
                      disabled={disabled}
                      data-testid={`create-index-${field.id}`}
                    />
                  )}
                </FormField>
              ))}
            </FormGrid>
          )}
          {sql.options.length > 0 && (
            <FormGrid cols={2}>
              {sql.options.map((option) => (
                <Checkbox
                  key={option.id}
                  checked={option.checked}
                  onChange={option.onChange}
                  label={option.label}
                  description={option.description}
                  size="sm"
                  disabled={disabled || option.disabled === true}
                  data-testid={`create-index-${option.id}`}
                />
              ))}
            </FormGrid>
          )}
        </FormSection>
      )}

      {sql.filter && (
        <FormField
          label={sql.filter.label}
          description={sql.filter.description}
          {...(sql.filter.error ? { error: sql.filter.error } : {})}
        >
          <Input
            value={sql.filter.value}
            onChange={(event) => sql.filter?.onChange(event.target.value)}
            placeholder={sql.filter.placeholder}
            className="font-mono"
            inputSize="sm"
            invalid={sql.filter.error !== undefined}
            disabled={disabled}
            data-testid="create-index-where"
          />
        </FormField>
      )}

      {sql.otherProblems.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 text-xs text-error"
          data-testid="create-index-problems"
        >
          {sql.otherProblems.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      <DesignPreview
        text={sql.preview}
        stale={sql.previewStale}
        hint={sql.hint}
        onCopy={sql.onCopy}
      />
      {sql.note && <DesignRunNoteBox note={sql.note} />}
    </>
  );
});
