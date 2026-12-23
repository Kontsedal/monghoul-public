import { CSVOptions } from '@renderer/features/modals/dataTransfer/components/csvOptions';
import { MongoDBImportOptions } from '@renderer/features/modals/dataTransfer/components/mongodbImportOptions';
import { RedisImportOptions } from '@renderer/features/modals/dataTransfer/components/redisImportOptions';
import { SqlImportColumnMap } from '@renderer/features/modals/dataTransfer/components/sqlImportColumnMap';
import { FORMAT_ICONS } from '@renderer/features/modals/dataTransfer/formatIcons';
import type { ImportIntoCollectionController as Controller } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo, useMemo } from 'react';
import { MdFileUpload, MdFolder } from 'react-icons/md';

export const ImportIntoCollectionView = memo(function ImportIntoCollectionView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  const sql = ctrl.sql;
  const redis = ctrl.redis;
  const formatOptions = useMemo(() => {
    // A SQL import reads JSON as plain JSON, and Excel as .xlsx only.
    const excel = sql ? 'Excel Files (.xlsx)' : 'Excel Files (.xlsx, .xls)';
    return [
      {
        value: 'json',
        label: sql ? 'JSON (Array or NDJSON)' : 'JSON/EJSON (Array or NDJSON)',
        icon: FORMAT_ICONS.json
      },
      { value: 'csv', label: 'CSV/TSV Files', icon: FORMAT_ICONS.csv },
      { value: 'excel', label: excel, icon: FORMAT_ICONS.excel }
    ];
  }, [sql]);
  const sqlStrategies = useMemo(
    () => [
      { value: 'insert' as const, label: 'Insert' },
      sql?.upsertReason
        ? {
            value: 'upsert' as const,
            label: sql.engine === 'clickhouse' ? 'Upsert' : 'Upsert on primary key',
            disabled: true,
            description: sql.upsertReason
          }
        : { value: 'upsert' as const, label: 'Upsert on primary key' },
      sql?.clearReason
        ? {
            value: 'drop-insert' as const,
            label: 'Clear table, then insert',
            disabled: true,
            description: sql.clearReason
          }
        : { value: 'drop-insert' as const, label: 'Clear table, then insert' }
    ],
    [sql?.upsertReason, sql?.clearReason, sql?.engine]
  );

  return (
    <Modal
      dismissable={!ctrl.isImporting}
      size="md"
      title={redis ? 'Import Keys' : sql ? 'Import into Table' : 'Import Collection'}
    >
      <ModalContent>
        {/* A Redis database is one segment, db9, as Export Keys names it. */}
        <ModalBreadcrumb
          segments={[
            { label: ctrl.connectionName },
            ...(redis
              ? [{ label: `db${redis.database}`, highlight: true }]
              : [{ label: ctrl.dbName }, { label: ctrl.collectionName, highlight: true }])
          ]}
        />

        <FormSection title="Source File" icon={MdFolder}>
          {/* A Redis keys file has one format: the JSON lines Export keys wrote. */}
          {redis ? null : (
            <FormField label="File Format">
              <Select
                aria-label="File format"
                value={ctrl.format}
                onChange={ctrl.onFormatChange}
                options={formatOptions}
                disabled={ctrl.inputsLocked}
              />
            </FormField>
          )}

          <FormField label="File Location">
            <FileLocationPicker
              value={ctrl.filePath}
              onChange={ctrl.setFilePath}
              onBrowse={ctrl.browseFile}
              mode="file"
              placeholder="Select file to import..."
              disabled={ctrl.inputsLocked}
            />
          </FormField>
        </FormSection>

        {/* Import Options: a Redis database has its own. */}
        {redis ? (
          <RedisImportOptions
            redis={redis}
            writeStrategy={ctrl.writeStrategy}
            onWriteStrategyChange={ctrl.setWriteStrategy}
            disabled={ctrl.inputsLocked}
          />
        ) : (
          <MongoDBImportOptions
            writeStrategy={ctrl.writeStrategy}
            onWriteStrategyChange={ctrl.setWriteStrategy}
            stopOnError={ctrl.stopOnError}
            onStopOnErrorChange={ctrl.setStopOnError}
            typeInference={ctrl.typeInference}
            onTypeInferenceChange={ctrl.setTypeInference}
            hideTypeInference={sql !== null || ctrl.format === 'json'}
            disabled={ctrl.inputsLocked}
            {...(sql
              ? {
                  strategyOptions: sqlStrategies,
                  strategyDescription: 'How to treat the rows the table has',
                  dropWarning: 'This deletes every row of the table before the import',
                  hideStopOnError: true
                }
              : {})}
          />
        )}

        {!redis && ctrl.format === 'csv' && (
          <CSVOptions
            delimiter={ctrl.csvDelimiter}
            onDelimiterChange={ctrl.setCsvDelimiter}
            hasHeader={ctrl.csvHasHeader}
            onHasHeaderChange={ctrl.setCsvHasHeader}
            disabled={ctrl.inputsLocked}
          />
        )}

        {/* The column map, after the file's options, which change what it reads. */}
        {sql && (
          <SqlImportColumnMap sql={sql} csv={ctrl.format === 'csv'} disabled={ctrl.inputsLocked} />
        )}

        {/* Info; a Redis database's notes are in its options. */}
        {redis ? null : (
          <AlertBox variant="info" title="How it works:">
            {sql ? (
              <ul className="list-disc list-inside space-y-1 ml-2 mt-1">
                {sql.engine === 'clickhouse' ? (
                  <>
                    <li>
                      Each batch of up to 5,000 rows is one INSERT. ClickHouse has no transactions:
                      if a batch fails, the batches before it stay
                    </li>
                    <li>
                      The import stops at the first row Monghoul or the server refuses, and names
                      its line when it can
                    </li>
                    <li>
                      Clear table, then insert clears the table first: the clear stays if the first
                      batch fails
                    </li>
                    <li>The column's type reads each value; a decimal keeps all its digits</li>
                  </>
                ) : (
                  <>
                    <li>Each batch of up to 500 rows is saved in one transaction</li>
                    <li>
                      The import stops at the first row the database refuses, and names its line
                    </li>
                    <li>The column's type reads each value; a number keeps all its digits</li>
                  </>
                )}
              </ul>
            ) : (
              <ul className="list-disc list-inside space-y-1 ml-2 mt-1">
                <li>The selected file will be imported into the collection</li>
                <li>Format is auto-detected when you select a file</li>
                <li>Progress will be tracked in this modal</li>
              </ul>
            )}
          </AlertBox>
        )}
      </ModalContent>

      {/* While the import runs, the footer is its progress and its one cancel. `danger`, because
          the documents it already imported stay. */}
      <ModalFooter
        onCancel={() => ctrl.closeModal(ctrl.modalId)}
        task={
          ctrl.isImporting
            ? {
                cancelLabel: 'Cancel Import',
                onCancel: ctrl.cancel,
                progress: ctrl.importProgress
              }
            : undefined
        }
      >
        <Button
          onClick={ctrl.handleImport}
          disabled={!ctrl.canImport}
          variant="primary"
          size="sm"
          data-testid="import-start"
        >
          <MdFileUpload className="inline mr-1" size={14} />
          Start Import
        </Button>
      </ModalFooter>
    </Modal>
  );
});
