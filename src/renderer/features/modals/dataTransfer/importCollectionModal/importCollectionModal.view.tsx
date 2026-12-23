import { CSVOptions } from '@renderer/features/modals/dataTransfer/components/csvOptions';
import { MongoDBImportOptions } from '@renderer/features/modals/dataTransfer/components/mongodbImportOptions';
import { FORMAT_ICONS } from '@renderer/features/modals/dataTransfer/formatIcons';
import type { ImportCollectionController as Controller } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdFileUpload, MdFolder } from 'react-icons/md';

export const ImportCollectionView = memo(function ImportCollectionView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  return (
    <Modal dismissable={!ctrl.isImporting} size="md" title="Import Collection">
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: ctrl.connectionName }, { label: ctrl.dbName, highlight: true }]}
        />

        <FormSection title="Source File" icon={MdFolder}>
          <FormField label="File Format">
            <Select
              value={ctrl.format}
              onChange={ctrl.onFormatChange}
              options={[
                {
                  value: 'json',
                  label: 'JSON/EJSON (Array or NDJSON)',
                  icon: FORMAT_ICONS.json
                },
                { value: 'csv', label: 'CSV/TSV Files', icon: FORMAT_ICONS.csv },
                {
                  value: 'excel',
                  label: 'Excel Files (.xlsx, .xls)',
                  icon: FORMAT_ICONS.excel
                }
              ]}
            />
          </FormField>

          <FormField label="File Location">
            <FileLocationPicker
              value={ctrl.filePath}
              onChange={ctrl.setFilePath}
              onBrowse={ctrl.browseFile}
              mode="file"
              placeholder="Select file to import..."
            />
          </FormField>

          <FormField
            label="Collection Name"
            description="Auto-filled from filename. The collection will be created if it doesn't exist."
          >
            <Input
              value={ctrl.collectionName}
              onChange={(e) => ctrl.setCollectionName(e.target.value)}
              placeholder="Enter collection name..."
            />
          </FormField>
        </FormSection>

        <MongoDBImportOptions
          writeStrategy={ctrl.writeStrategy}
          onWriteStrategyChange={ctrl.setWriteStrategy}
          stopOnError={ctrl.stopOnError}
          onStopOnErrorChange={ctrl.setStopOnError}
          typeInference={ctrl.typeInference}
          onTypeInferenceChange={ctrl.setTypeInference}
          hideTypeInference={ctrl.format === 'json'}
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
            <li>The selected file will be imported into the specified collection</li>
            <li>If the collection doesn't exist, it will be created automatically</li>
            <li>Format is auto-detected when you select a file</li>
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
