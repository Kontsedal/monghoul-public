import { CSVOptions } from '@renderer/features/modals/dataTransfer/components/csvOptions';
import { MongoDBImportOptions } from '@renderer/features/modals/dataTransfer/components/mongodbImportOptions';
import { FORMAT_ICONS } from '@renderer/features/modals/dataTransfer/formatIcons';
import type { ImportDatabaseController as Controller } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type { ImportFormat } from '@shared/dataTransfer';
import { memo } from 'react';
import { MdFileUpload, MdFolder, MdStorage } from 'react-icons/md';

export const ImportDatabaseView = memo(function ImportDatabaseView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  return (
    <Modal dismissable={!ctrl.isImporting} size="md" title="Import Database">
      <ModalContent>
        {/* Breadcrumb — always show connection context */}
        <ModalBreadcrumb segments={ctrl.breadcrumbSegments} />

        {/* Database Selection (when opened from connection) */}
        {ctrl.showDbSelector && (
          <FormSection title="Target Database" icon={MdStorage}>
            <FormField
              label="Database Name"
              description="Enter a new database name or select an existing one"
            >
              <FormGrid cols={ctrl.availableDatabases.length > 0 ? 2 : 1}>
                <Input
                  aria-label="Database name"
                  value={ctrl.dbName}
                  onChange={(e) => ctrl.setDbName(e.target.value)}
                  placeholder="Enter database name..."
                />
                {ctrl.availableDatabases.length > 0 && (
                  <Select
                    aria-label="Existing database"
                    value=""
                    onChange={(value) => ctrl.setDbName(value)}
                    options={[
                      { value: '', label: 'Or select existing...' },
                      ...ctrl.availableDatabases.map((db) => ({ value: db, label: db }))
                    ]}
                  />
                )}
              </FormGrid>
            </FormField>
          </FormSection>
        )}

        <FormSection title="Source Directory" icon={MdFolder}>
          <FormField
            label="Directory Path"
            description="Select a directory containing files to import. Files will be imported as collections."
          >
            <FileLocationPicker
              value={ctrl.dirPath}
              onChange={ctrl.setDirPath}
              onBrowse={ctrl.browseDirectory}
              mode="directory"
              placeholder="Select a directory..."
            />
          </FormField>

          <FormField label="File Format">
            <Select
              aria-label="File format"
              value={ctrl.format}
              onChange={(value) => ctrl.setFormat(value as ImportFormat)}
              options={[
                {
                  value: 'json',
                  label: 'JSON/EJSON (Array or NDJSON)',
                  icon: FORMAT_ICONS.json
                },
                { value: 'csv', label: 'CSV/TSV Files', icon: FORMAT_ICONS.csv },
                { value: 'excel', label: 'Excel Files (.xlsx, .xls)', icon: FORMAT_ICONS.excel }
              ]}
            />
            {ctrl.dirScan && ctrl.dirPath ? (
              <p
                className="text-xs mt-1.5 font-medium"
                style={{
                  color: ctrl.dirScan.count > 0 ? 'var(--color-success)' : 'var(--color-warning)'
                }}
              >
                {ctrl.dirScan.count > 0
                  ? `Found ${ctrl.dirScan.count} file${ctrl.dirScan.count !== 1 ? 's' : ''} to import as collection${ctrl.dirScan.count !== 1 ? 's' : ''}`
                  : 'No matching files found in this directory'}
              </p>
            ) : (
              <p className="text-xs mt-1.5" style={{ color: 'var(--color-foreground-secondary)' }}>
                Each file will be imported as a separate collection
              </p>
            )}
          </FormField>
        </FormSection>

        <MongoDBImportOptions
          writeStrategy={ctrl.writeStrategy}
          onWriteStrategyChange={ctrl.setWriteStrategy}
          stopOnError={ctrl.stopOnError}
          onStopOnErrorChange={ctrl.setStopOnError}
          typeInference={ctrl.typeInference}
          onTypeInferenceChange={ctrl.setTypeInference}
        />

        {ctrl.format === 'csv' && (
          <CSVOptions
            delimiter={ctrl.csvDelimiter}
            onDelimiterChange={ctrl.setCsvDelimiter}
            hasHeader={ctrl.csvHasHeader}
            onHasHeaderChange={ctrl.setCsvHasHeader}
          />
        )}

        <AlertBox variant="info" title="How it works:">
          <ul className="list-disc list-inside space-y-1 ml-2 mt-1">
            <li>Files in the directory will be imported as collections</li>
            <li>Collection names will match file names (without extension)</li>
            <li>Supports multiple files in batch import</li>
            <li>Progress will be tracked in this modal</li>
          </ul>
        </AlertBox>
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
        <Button onClick={ctrl.handleImport} disabled={!ctrl.canImport} variant="primary" size="sm">
          <MdFileUpload className="inline mr-1" size={14} />
          Start Import
        </Button>
      </ModalFooter>
    </Modal>
  );
});
