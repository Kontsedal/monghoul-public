import { MongoDBExportOptions } from '@renderer/features/modals/dataTransfer/components/mongodbExportOptions';
import { RedisExportOptions } from '@renderer/features/modals/dataTransfer/components/redisExportOptions';
import type { ExportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types';
import { FORMAT_ICONS } from '@renderer/features/modals/dataTransfer/formatIcons';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdFileDownload, MdFolder, MdSettings } from 'react-icons/md';

export const ExportCollectionView = memo(function ExportCollectionView({
  controller: ctrl
}: {
  controller: ExportCollectionController;
}) {
  return (
    <Modal
      dismissable={!ctrl.isExporting}
      /* Keyed on the DESTINATION, so the header and the button below cannot disagree. */
      title={
        ctrl.redis
          ? 'Export Keys'
          : ctrl.destination === 'collection'
            ? 'Copy Collection'
            : ctrl.sqlEngine
              ? 'Export Table'
              : 'Export Collection'
      }
      size="md"
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: ctrl.connectionName },
            ...(ctrl.redis
              ? [{ label: `db${ctrl.redis.database}`, highlight: true }]
              : [{ label: ctrl.dbName }, { label: ctrl.collectionName, highlight: true }])
          ]}
        />

        {/* A Redis database's keys: one JSON lines file, no format choice. */}
        {ctrl.redis && (
          <>
            <FormSection title="Export To" icon={MdFileDownload}>
              <FormField label="Format">
                <p className="text-sm text-foreground" data-testid="redis-export-format">
                  JSON Lines (.jsonl)
                </p>
              </FormField>
              <FormField label="File location">
                <FileLocationPicker
                  value={ctrl.filePath}
                  onChange={ctrl.setFilePath}
                  onBrowse={ctrl.handleBrowseFile}
                  mode="file"
                  placeholder="Select file location..."
                />
              </FormField>
            </FormSection>
            <RedisExportOptions redis={ctrl.redis} />
          </>
        )}

        {/*
          Format and path are ONE section, because they are one question: where does this go.
          Separate one-field cards would be the "cards inside cards" tell from
          `.wiki/guides/ui-guide.md`.
        */}
        {!ctrl.redis && (!ctrl.prefillTarget || ctrl.destination !== 'collection') && (
          <FormSection title="Export To" icon={MdFileDownload}>
            {!ctrl.prefillTarget && (
              <FormField label="Format">
                <Select
                  aria-label="Export destination"
                  data-testid="export-destination"
                  value={ctrl.destination}
                  onChange={ctrl.handleDestinationChange}
                  options={[
                    {
                      value: 'json',
                      // A SQL table's values are JSON values, never EJSON.
                      label: ctrl.sqlEngine
                        ? 'JSON (Array or NDJSON)'
                        : 'JSON/EJSON (Array or NDJSON)',
                      icon: FORMAT_ICONS.json
                    },
                    { value: 'csv', label: 'CSV/TSV Files', icon: FORMAT_ICONS.csv },
                    {
                      value: 'excel',
                      label: 'Excel Files (.xlsx, .xls)',
                      icon: FORMAT_ICONS.excel
                    },
                    // A SQL table has no copy into a collection.
                    ...(ctrl.sqlEngine
                      ? []
                      : [
                          {
                            value: 'collection',
                            label: 'Another Collection',
                            icon: FORMAT_ICONS.collection
                          }
                        ])
                  ]}
                />
              </FormField>
            )}
            {ctrl.destination !== 'collection' && (
              <FormField label="File location">
                <FileLocationPicker
                  value={ctrl.filePath}
                  onChange={ctrl.setFilePath}
                  onBrowse={ctrl.handleBrowseFile}
                  mode="file"
                  placeholder="Select file location..."
                />
              </FormField>
            )}
          </FormSection>
        )}

        {!ctrl.redis && ctrl.destination === 'collection' && (
          <>
            <FormSection title="Target" icon={MdFolder}>
              <FormField label="Connection">
                <Select
                  aria-label="Target connection"
                  value={ctrl.targetConnectionId}
                  onChange={(value) => ctrl.setTargetConnectionId(value)}
                  options={ctrl.connectionOptions}
                />
              </FormField>
              <FormGrid cols={2}>
                <FormField label="Database">
                  <Select
                    aria-label="Target database"
                    value={ctrl.targetDbName}
                    onChange={(value) => ctrl.setTargetDbName(value)}
                    options={ctrl.targetDatabaseOptions}
                  />
                </FormField>
                <FormField label="Collection">
                  <Input
                    aria-label="Target collection"
                    value={ctrl.targetCollectionName}
                    onChange={(e) => ctrl.setTargetCollectionName(e.target.value)}
                    placeholder="Enter name..."
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            <FormSection title="Copy Options" icon={MdSettings}>
              <FormField label="Write Mode">
                <Select
                  aria-label="Write mode"
                  value={ctrl.writeMode}
                  onChange={(value) =>
                    ctrl.setWriteMode(value as 'insert' | 'upsert' | 'insertOnly')
                  }
                  options={[
                    { value: 'insert', label: 'Insert — append all documents' },
                    { value: 'upsert', label: 'Upsert — insert new, update existing (by _id)' },
                    { value: 'insertOnly', label: 'Insert only — skip existing documents' }
                  ]}
                />
              </FormField>
              <Checkbox
                checked={ctrl.copyIndexes}
                onChange={ctrl.handleToggleCopyIndexes}
                label="Copy indexes"
                size="sm"
              />
            </FormSection>
          </>
        )}

        {!ctrl.redis &&
          ctrl.destination !== 'collection' &&
          /* Three arms because the props are a `format`-keyed union, and the branch is what makes
             `format` narrow. `ctrl.destination` includes 'collection', which the guard above
             already excludes. */
          (() => {
            const common = {
              limit: ctrl.limit,
              onLimitChange: ctrl.setLimit,
              filter: ctrl.filter,
              onFilterChange: ctrl.setFilter,
              compress: ctrl.compress,
              onCompressChange: ctrl.setCompress,
              sqlEngine: ctrl.sqlEngine
            };
            if (ctrl.destination === 'json') {
              return (
                <MongoDBExportOptions
                  {...common}
                  format="json"
                  json={{
                    ejsonMode: ctrl.ejsonMode,
                    onEjsonModeChange: ctrl.setEjsonMode,
                    jsonFormat: ctrl.jsonFormat,
                    onJSONFormatChange: ctrl.setJSONFormat,
                    prettyPrint: ctrl.prettyPrint,
                    onPrettyPrintChange: ctrl.setPrettyPrint
                  }}
                />
              );
            }
            if (ctrl.destination === 'csv') {
              return (
                <MongoDBExportOptions
                  {...common}
                  format="csv"
                  csv={{
                    delimiter: ctrl.csvDelimiter,
                    onDelimiterChange: ctrl.setCsvDelimiter,
                    flattenArrays: ctrl.csvFlattenArrays,
                    onFlattenArraysChange: ctrl.setCsvFlattenArrays,
                    bom: ctrl.csvBom,
                    onBomChange: ctrl.setCsvBom,
                    escapeFormulas: ctrl.csvEscapeFormulas,
                    onEscapeFormulasChange: ctrl.setCsvEscapeFormulas
                  }}
                />
              );
            }
            return <MongoDBExportOptions {...common} format={ctrl.destination} />;
          })()}
      </ModalContent>

      <ModalFooter
        onCancel={() => ctrl.closeModal(ctrl.modalId)}
        /*
         * While the export runs, the footer is its progress and its one cancel.
         *
         * The variant FOLLOWS THE DESTINATION, because that decides whether stopping leaves a mess.
         * Cancelling a copy into another collection abandons a half-populated target:
         * `importService.ts` breaks its insert loop on the cancel flag and rolls nothing back.
         * Cancelling a file export leaves a partial file at a path the user chose, which they can
         * delete. So red for the first, `secondary` for the second.
         */
        task={
          ctrl.isExporting
            ? {
                cancelLabel: ctrl.destination === 'collection' ? 'Cancel Copy' : 'Cancel Export',
                onCancel: ctrl.cancel,
                cancelVariant: ctrl.destination === 'collection' ? 'danger' : 'secondary',
                progress: ctrl.exportProgress
              }
            : undefined
        }
      >
        <Button
          onClick={ctrl.handleExport}
          disabled={!ctrl.canExport}
          variant="primary"
          size="sm"
          data-testid="export-start"
        >
          <MdFileDownload className="inline mr-1" size={14} />
          {ctrl.destination === 'collection' ? 'Start Copy' : 'Start Export'}
        </Button>
      </ModalFooter>
    </Modal>
  );
});
