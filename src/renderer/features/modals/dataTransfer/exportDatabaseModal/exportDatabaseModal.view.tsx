import type { ExportDatabaseController as Controller } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.types';
import { FORMAT_ICONS } from '@renderer/features/modals/dataTransfer/formatIcons';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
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
import { MdFileDownload, MdFolder, MdSelectAll, MdStorage } from 'react-icons/md';

export const ExportDatabaseView = memo(function ExportDatabaseView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  return (
    <Modal
      dismissable={!ctrl.isExporting}
      size="md"
      /* Keyed on MODE, not on `prefillTarget`, so the header and the action below cannot disagree. */
      title={ctrl.mode === 'files' ? 'Export Database' : 'Copy Database'}
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: ctrl.connectionName }, { label: ctrl.dbName, highlight: true }]}
        />

        {/* Mode Selection. `icon` because both sections below it have one, and a captioned card
            with no mark above two that have them reads as unfinished rather than as a choice. */}
        {/* A SQL database has no copy mode. */}
        {!ctrl.prefillTarget && !ctrl.sqlEngine && (
          <FormSection title="Export Mode" icon={MdFileDownload}>
            <Select
              aria-label="Export mode"
              value={ctrl.mode}
              onChange={(value) => ctrl.setMode(value as 'files' | 'database')}
              options={[
                { value: 'files', label: 'Export to Files', icon: FORMAT_ICONS.files },
                {
                  value: 'database',
                  label: 'Copy to Another Database',
                  icon: FORMAT_ICONS.database
                }
              ]}
            />
          </FormSection>
        )}

        <FormSection title={ctrl.sqlEngine ? 'Tables' : 'Collections'} icon={MdSelectAll}>
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
              {ctrl.selectedCollections.size} of {ctrl.allCollectionNames.length}{' '}
              {ctrl.sqlEngine ? 'table' : 'collection'}
              {ctrl.allCollectionNames.length !== 1 ? 's' : ''} selected
            </p>
            <button
              type="button"
              className="text-xs transition-colors"
              style={{ color: 'var(--color-primary)' }}
              onClick={ctrl.allSelected ? ctrl.deselectAll : ctrl.selectAll}
            >
              {ctrl.allSelected ? 'Deselect All' : 'Select All'}
            </button>
          </div>
          {ctrl.allCollectionNames.length > 5 && (
            <Input
              value={ctrl.collectionSearch}
              onChange={(e) => ctrl.setCollectionSearch(e.target.value)}
              placeholder={ctrl.sqlEngine ? 'Search tables...' : 'Search collections...'}
            />
          )}
          {ctrl.allCollectionNames.length > 0 ? (
            <div
              className="rounded border overflow-y-auto"
              style={{
                borderColor: 'var(--color-border)',
                backgroundColor: 'var(--color-background-secondary)',
                maxHeight: '16rem'
              }}
            >
              {ctrl.filteredCollections.map((name) => (
                <div
                  key={name}
                  className="px-3 py-1.5 border-b last:border-b-0 transition-colors hover:bg-hover"
                  style={{ borderColor: 'var(--color-border)' }}
                >
                  <Checkbox
                    checked={ctrl.selectedCollections.has(name)}
                    onChange={() => ctrl.toggleCollection(name)}
                    label={ctrl.sqlKinds.has(name) ? `${name} (${ctrl.sqlKinds.get(name)})` : name}
                    size="sm"
                    className="min-w-0 [&_span]:truncate [&_span]:font-mono"
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
              {ctrl.sqlEngine
                ? 'No tables found in this database'
                : 'No collections found in this database'}
            </p>
          )}
          {ctrl.tablesCapped && (
            <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
              The list shows the first 2,000 tables of this database.
            </p>
          )}
        </FormSection>

        {ctrl.mode === 'files' && (
          <>
            <FormSection title="File Export Settings" icon={MdFolder}>
              <FormField label="Export Directory">
                <FileLocationPicker
                  value={ctrl.dirPath}
                  onChange={ctrl.setDirPath}
                  onBrowse={ctrl.browseDirectory}
                  mode="directory"
                  placeholder="Select a directory..."
                />
                <p
                  className="text-xs mt-1.5"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  {ctrl.sqlEngine
                    ? 'Each table will be exported as a separate file'
                    : 'Each collection will be exported as a separate file'}
                </p>
              </FormField>

              <FormField label="Format">
                <Select
                  aria-label="Export format"
                  value={ctrl.format}
                  onChange={(value) => ctrl.setFormat(value as 'json' | 'csv' | 'xlsx')}
                  options={[
                    {
                      value: 'json',
                      label: ctrl.sqlEngine
                        ? 'JSON (Array of Objects)'
                        : 'JSON/EJSON (Array or NDJSON)',
                      icon: FORMAT_ICONS.json
                    },
                    { value: 'csv', label: 'CSV/TSV Files', icon: FORMAT_ICONS.csv },
                    // A SQL database's tables to Excel files.
                    ...(ctrl.sqlEngine
                      ? [
                          {
                            value: 'xlsx',
                            label: 'Excel Files (.xlsx)',
                            icon: FORMAT_ICONS.excel
                          }
                        ]
                      : [])
                  ]}
                />
              </FormField>
            </FormSection>

            <AlertBox variant="info" title="Note:">
              {ctrl.sqlEngine
                ? 'Selected tables will be exported. A view is not selected at first, because it runs its query for each row it exports.'
                : 'Selected collections will be exported. This may take some time for large databases.'}
            </AlertBox>
          </>
        )}

        {ctrl.mode === 'database' && (
          <>
            <FormSection title="Target Database" icon={MdStorage}>
              <FormGrid cols={2}>
                <FormField label="Connection">
                  <Select
                    aria-label="Target connection"
                    value={ctrl.targetConnectionId}
                    onChange={(value) => ctrl.setTargetConnectionId(value)}
                    options={ctrl.connectionOptions}
                  />
                </FormField>
                <FormField label="Database Name">
                  <Input
                    value={ctrl.targetDbName}
                    onChange={(e) => ctrl.setTargetDbName(e.target.value)}
                    placeholder="Enter database name..."
                  />
                </FormField>
              </FormGrid>
            </FormSection>

            <AlertBox variant="info" title="Note:">
              Selected collections will be copied to the target database. If the database already
              exists, collections will be created/replaced.
            </AlertBox>
          </>
        )}
      </ModalContent>

      {/* While the export runs, the footer is its progress and its one cancel. The variant splits
          as in `exportCollectionModal`: a cancelled copy leaves a half-populated target database
          with no rollback, and a cancelled file export leaves a partial file. */}
      <ModalFooter
        onCancel={() => ctrl.closeModal(ctrl.modalId)}
        task={
          ctrl.isExporting
            ? {
                cancelLabel: ctrl.mode === 'files' ? 'Cancel Export' : 'Cancel Copy',
                onCancel: ctrl.cancel,
                cancelVariant: ctrl.mode === 'files' ? 'secondary' : 'danger',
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
          {ctrl.mode === 'files' ? 'Start Export' : 'Start Copy'}
        </Button>
      </ModalFooter>
    </Modal>
  );
});
