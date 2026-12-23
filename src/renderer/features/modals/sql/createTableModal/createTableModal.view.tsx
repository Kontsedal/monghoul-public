/**
 * Create Table's view: the table's name, its columns, the engine's table options and
 * the statement, then Cancel, Open as Draft and Create Table. A read-only connection gets Open as
 * Draft as its one action and says why. The form never submits on Enter: Enter in a column moves
 * to the next row, and Mod+Enter creates.
 */

import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import { ColumnEditorView } from '@renderer/features/modals/sql/columnEditor/columnEditor.view';
import {
  keyOptions,
  lastKeyPart,
  pickKeyColumn
} from '@renderer/features/modals/sql/createTableModal/orderByKey';
import { DesignPreview, DesignRunNoteBox } from '@renderer/features/modals/sql/designPreview';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import {
  CLICKHOUSE_ENGINES,
  clickhouseKeyName,
  isKeylessEngine
} from '@shared/providers/sql/tableDesign/clickhouseDesign';
import type React from 'react';
import { memo } from 'react';
import { MdSettings, MdTableChart, MdViewColumn } from 'react-icons/md';
import type { CreateTableViewModel } from './createTableModal.bridge';

const ENGINE_OPTIONS = CLICKHOUSE_ENGINES.map((engine) => ({ value: engine, label: engine }));

export const CreateTableView = memo(function CreateTableView({
  model: m
}: {
  model: CreateTableViewModel;
}) {
  const problem = (path: string) => m.problems.find((p) => p.path === path)?.message;
  const submitKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) m.submit();
  };
  const segments = [
    { label: m.connectionName },
    ...(m.target.providerId === 'sqlite' ? [] : [{ label: m.target.database }]),
    ...(m.target.providerId === 'postgresql' ? [{ label: m.target.schema, highlight: true }] : [])
  ];
  const keyless = isKeylessEngine(m.clickhouse.engine);
  // A picked column goes in as a key: quoted when its name needs quotes.
  const columnNames = m.columns.rows
    .map((row) => row.column.name)
    .filter((name) => name !== '')
    .map((name) => ({ value: clickhouseKeyName(name), label: name }));

  return (
    <Modal
      title="Create Table"
      size="lg"
      dismissable={!m.pending}
      onClose={m.requestClose}
      data-testid="create-table-modal"
    >
      <form onSubmit={(event) => event.preventDefault()} className="flex flex-col flex-1 min-h-0">
        <ModalContent>
          <ModalBreadcrumb segments={segments} />

          {m.readOnly && (
            <AlertBox variant="info" data-testid="create-table-read-only">
              This connection is read-only, so the table cannot be created here. Open as Draft gives
              you the statement to run on a connection that can write.
            </AlertBox>
          )}
          {m.like && (
            <AlertBox variant="info" data-testid="create-table-like-note">
              Copied from {m.like.sourceName}: the columns, their defaults and the primary key. Not
              copied: {m.like.notCopied}.
              {m.like.generated.length > 0 &&
                ` The generated columns ${m.like.generated.join(', ')} are plain columns here.`}
            </AlertBox>
          )}

          <FormSection title="Table" icon={MdTableChart}>
            <div className="flex flex-wrap gap-3">
              {m.target.providerId === 'postgresql' && (
                <FormField label="Schema" className="w-40 max-w-full" error={problem('target')}>
                  <Input
                    value={m.schema}
                    onChange={(event) => m.setSchema(event.target.value)}
                    onKeyDown={submitKey}
                    className="font-mono"
                    disabled={m.pending}
                    data-testid="create-table-schema"
                  />
                </FormField>
              )}
              <FormField label="Name" className="min-w-[10rem] flex-1" error={problem('name')}>
                <Input
                  value={m.name}
                  onChange={(event) => m.setName(event.target.value)}
                  onKeyDown={submitKey}
                  placeholder="orders"
                  className="font-mono"
                  autoFocus
                  disabled={m.pending}
                  invalid={problem('name') !== undefined}
                  data-testid="create-table-name"
                />
              </FormField>
            </div>
            {m.target.providerId !== 'postgresql' && problem('target') && (
              <p className="text-xs text-error">{problem('target')}</p>
            )}
          </FormSection>

          <FormSection title="Columns" icon={MdViewColumn}>
            <ColumnEditorView
              {...m.columns}
              pathOf={(index) => `columns.${index}`}
              onSubmitKey={m.submit}
            />
            {problem('columns') && <p className="text-xs text-error">{problem('columns')}</p>}
          </FormSection>

          {m.engine === 'sqlite' && (
            <Disclosure
              variant="heading"
              summary={
                m.strict || m.withoutRowid
                  ? `Table options: ${[m.strict ? 'Strict' : '', m.withoutRowid ? 'Without rowid' : ''].filter(Boolean).join(', ')}`
                  : 'Table options'
              }
              open={m.optionsOpen}
              onOpenChange={m.setOptionsOpen}
              data-testid="create-table-options"
            >
              <div className="flex flex-col gap-2">
                <Checkbox
                  checked={m.strict}
                  onChange={m.setStrict}
                  label="Strict"
                  data-testid="create-table-strict"
                  description="Each column takes INT, INTEGER, REAL, TEXT, BLOB or ANY, and SQLite refuses a value of another type."
                  disabled={m.pending}
                />
                <Checkbox
                  checked={m.withoutRowid}
                  onChange={m.setWithoutRowid}
                  label="Without rowid"
                  description="Stores the rows in primary key order. The table needs a primary key."
                  disabled={m.pending}
                />
                {problem('withoutRowid') && (
                  <p className="text-xs text-error">{problem('withoutRowid')}</p>
                )}
              </div>
            </Disclosure>
          )}

          {m.engine === 'clickhouse' && (
            <FormSection title="Engine" icon={MdSettings}>
              <div className="flex flex-wrap gap-3">
                <FormField label="Engine" className="w-56 max-w-full" error={problem('engine')}>
                  <AutocompleteInput
                    value={m.clickhouse.engine}
                    onChange={(value) => m.setClickhouse({ engine: value })}
                    onSelect={(value) => m.setClickhouse({ engine: value })}
                    options={ENGINE_OPTIONS}
                    showAllOnFocus
                    wrapperClassName="font-mono"
                    invalid={problem('engine') !== undefined}
                    disabled={m.pending}
                    data-testid="create-table-engine"
                  />
                </FormField>
                <FormField
                  label="Engine parameters"
                  description="Such as the version column of ReplacingMergeTree."
                  className="min-w-[12rem] flex-1"
                  error={problem('engineParameters')}
                >
                  <Input
                    value={m.clickhouse.engineParameters}
                    onChange={(event) => m.setClickhouse({ engineParameters: event.target.value })}
                    className="font-mono"
                    invalid={problem('engineParameters') !== undefined}
                    disabled={m.pending}
                  />
                </FormField>
              </div>
              {!keyless && (
                <FormField
                  label="Order by"
                  description={
                    m.clickhouse.orderBy.trim() === ''
                      ? 'No sorting key. Reads scan the whole table.'
                      : 'The sorting key, and the primary key when Primary key is empty.'
                  }
                  error={problem('orderBy')}
                >
                  <AutocompleteInput
                    value={m.clickhouse.orderBy}
                    onChange={(value) => m.setClickhouse({ orderBy: value })}
                    onSelect={(value) =>
                      m.setClickhouse({ orderBy: pickKeyColumn(m.clickhouse.orderBy, value) })
                    }
                    query={lastKeyPart(m.clickhouse.orderBy)}
                    options={keyOptions(m.clickhouse.orderBy, columnNames)}
                    showAllOnFocus
                    wrapperClassName="font-mono"
                    invalid={problem('orderBy') !== undefined}
                    disabled={m.pending}
                    data-testid="create-table-order-by"
                  />
                </FormField>
              )}
              <Disclosure
                summary="Partition, primary key, TTL, settings and comment"
                variant="compact"
                open={m.moreOpen}
                onOpenChange={m.setMoreOpen}
              >
                <div className="flex flex-col gap-2">
                  {!keyless &&
                    (
                      [
                        ['partitionBy', 'Partition by', 'toYYYYMM(created_at)'],
                        ['primaryKey', 'Primary key', 'A prefix of Order by'],
                        ['ttl', 'TTL', 'created_at + INTERVAL 90 DAY']
                      ] as const
                    ).map(([field, label, placeholder]) => (
                      <FormField key={field} label={label} error={problem(field)}>
                        <Input
                          value={m.clickhouse[field]}
                          onChange={(event) => m.setClickhouse({ [field]: event.target.value })}
                          placeholder={placeholder}
                          className="font-mono"
                          invalid={problem(field) !== undefined}
                          disabled={m.pending}
                        />
                      </FormField>
                    ))}
                  <FormField label="Settings" error={problem('settings')}>
                    <Input
                      value={m.clickhouse.settings}
                      onChange={(event) => m.setClickhouse({ settings: event.target.value })}
                      placeholder="index_granularity = 8192"
                      className="font-mono"
                      invalid={problem('settings') !== undefined}
                      disabled={m.pending}
                    />
                  </FormField>
                  <FormField label="Comment" error={problem('comment')}>
                    <Input
                      value={m.clickhouse.comment}
                      onChange={(event) => m.setClickhouse({ comment: event.target.value })}
                      disabled={m.pending}
                    />
                  </FormField>
                </div>
              </Disclosure>
            </FormSection>
          )}

          <DesignPreview text={m.preview} stale={m.previewStale} hint={m.hint} onCopy={m.copy} />
          {m.note && <DesignRunNoteBox note={m.note} />}
        </ModalContent>

        <ModalFooter
          onCancel={m.requestClose}
          loading={m.pending}
          {...(m.executing
            ? {
                task: {
                  cancelLabel: 'Stop Create Table',
                  onCancel: m.stop,
                  cancelVariant: 'secondary' as const,
                  progress: null
                }
              }
            : {})}
        >
          {m.readOnly ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={m.openAsDraft}
              disabled={!m.canDraft}
              data-testid="create-table-draft"
            >
              Open as Draft
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={m.openAsDraft}
                disabled={m.pending || !m.canDraft}
                data-testid="create-table-draft"
              >
                Open as Draft
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={m.submit}
                disabled={!m.canCreate}
                loading={m.pending}
                data-testid="create-table-submit"
              >
                {m.pending ? 'Creating...' : 'Create Table'}
              </Button>
            </>
          )}
        </ModalFooter>
      </form>
    </Modal>
  );
});
