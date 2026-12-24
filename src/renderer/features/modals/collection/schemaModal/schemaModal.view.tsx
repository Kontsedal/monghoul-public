/**
 * The Schema modal's shell: the breadcrumb, the status strip, the two tabs and the footer.
 *
 * Titled "Schema", the one name for this view in the collection menu, the tree row and the editor
 * banner. The footer says what reads the schema.
 */

import type {
  SchemaModalController as Controller,
  SchemaTab
} from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { Button } from '@renderer/primitives/form/button';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { curationChangeCount } from '@shared/schemaCuration';
import { memo } from 'react';
import { MdAccountTree, MdContentCopy, MdTune } from 'react-icons/md';
import { FieldsView } from './schemaModal.fields';
import { RulesView } from './schemaModal.rules';
import { StatusStrip } from './schemaModal.status';

export const SchemaView = memo(function SchemaView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  const hasSchema = !!ctrl.schema && ctrl.schema.fields.length > 0;
  const changes = curationChangeCount(ctrl.curation);

  return (
    <Modal title="Schema" size="lg" data-testid="schema-modal">
      <div className="flex flex-col flex-1 min-h-0">
        {/* No `maxHeight` of its own: the dialog is a flex column with its own cap, so
            `flex-1 min-h-0` derives the bound from the chrome that is actually there. */}
        <div className="flex-1 min-h-0 flex flex-col gap-3 p-4 overflow-hidden">
          <div className="shrink-0">
            <ModalBreadcrumb
              segments={[
                { label: ctrl.connectionName },
                { label: ctrl.dbName },
                { label: ctrl.collectionName, highlight: true }
              ]}
            />
          </div>

          <StatusStrip ctrl={ctrl} />

          {hasSchema && ctrl.sqlEngine ? (
            // A SQL table's columns: no Detection rules tab, because nothing is curated.
            <FieldsView ctrl={ctrl} />
          ) : hasSchema ? (
            <>
              <div className="shrink-0">
                <ModalTabBar
                  ariaLabel="Schema sections"
                  tabs={[
                    {
                      key: 'fields',
                      label: `Fields ${ctrl.summary?.fields ?? ''}`.trim(),
                      icon: MdAccountTree
                    },
                    {
                      key: 'rules',
                      label: changes > 0 ? `Detection rules (${changes})` : 'Detection rules',
                      icon: MdTune,
                      indicator: changes > 0,
                      testId: 'schema-tab-rules'
                    }
                  ]}
                  activeTab={ctrl.tab}
                  onTabChange={(tab) => ctrl.setTab(tab as SchemaTab)}
                />
              </div>
              {ctrl.tab === 'fields' ? <FieldsView ctrl={ctrl} /> : <RulesView ctrl={ctrl} />}
            </>
          ) : (
            !ctrl.isAnalyzing && (
              <div className="flex-1 min-h-[200px] flex items-center justify-center rounded-lg border border-border bg-background-secondary">
                <div className="text-center px-4">
                  <p className="m-0 mb-1 text-xs text-foreground-secondary">
                    No schema analyzed yet
                  </p>
                  <p className="m-0 text-xs text-foreground-tertiary">
                    {ctrl.sqlEngine
                      ? 'Analyze the table to see its columns, their NULLs, distinct values, range and common values.'
                      : 'Analyze the collection to see its fields, their types and values, and to turn on autocomplete for them.'}
                  </p>
                </div>
              </div>
            )
          )}
        </div>

        <ModalFooter
          onCancel={() => ctrl.closeModal(ctrl.modalId)}
          cancelLabel="Close"
          leftContent={
            <span className="text-11 text-foreground-tertiary">
              {ctrl.sqlEngine
                ? 'Monghoul keeps this analysis until it closes, and saves nothing to disk.'
                : 'Autocomplete, the aggregation builder and Generate Data read this schema.'}
            </span>
          }
        >
          {hasSchema && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={ctrl.handleCopySchema}
              data-testid="schema-copy-json"
            >
              <MdContentCopy size={12} aria-hidden="true" />
              Copy JSON
            </Button>
          )}
        </ModalFooter>
      </div>
    </Modal>
  );
});
