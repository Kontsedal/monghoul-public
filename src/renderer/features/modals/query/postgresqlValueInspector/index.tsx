/**
 * The value inspector of a PostgreSQL result cell. ATTACH, not construct:
 * the controller is owned by the root's modal child, keyed by the id this modal was opened with.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type {
  PostgresqlValueInspectorProps,
  postgresqlValueInspectorController
} from '@renderer/features/modals/query/postgresqlValueInspector/postgresqlValueInspector.controller';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdContentCopy } from 'react-icons/md';

type Api = CtrlApi<typeof postgresqlValueInspectorController>;

export const PostgresqlValueInspector = (
  _props: Omit<PostgresqlValueInspectorProps, 'modalId'>
) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <Bound api={api} />;
};

function Bound({ api }: { api: Api }) {
  const { column } = api;
  return (
    <Modal size="md" title="Value" data-testid="postgresql-value-inspector">
      <ModalContent>
        <div className="flex flex-col gap-3 text-xs">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-foreground-tertiary">Column</dt>
            <dd className="m-0 break-all font-mono" data-testid="inspector-column">
              {api.columnLabel}
              {api.rowNumber !== undefined && ` (row ${api.rowNumber})`}
            </dd>
            <dt className="text-foreground-tertiary">Type</dt>
            <dd className="m-0 break-all font-mono" data-testid="inspector-type">
              {column.typeName}
              {/* An engine with no type OID shows the type text alone. */}
              {column.typeOid !== undefined && ` (OID ${column.typeOid})`}
            </dd>
            <dt className="text-foreground-tertiary">Size</dt>
            <dd className="m-0" data-testid="inspector-bytes">
              {api.bytes === null ? 'NULL' : `${api.bytes.toLocaleString('en-US')} bytes`}
            </dd>
          </dl>
          {api.binary && (
            <p className="m-0 text-foreground-secondary" data-testid="inspector-binary">
              The value is bytes that are not UTF-8 text, shown as hex after \x.
            </p>
          )}
          {api.truncated && (
            <p className="m-0 text-foreground-secondary" data-testid="inspector-truncated">
              The value is longer than the app keeps. This is its start only.
            </p>
          )}
          {api.isNull ? (
            <p className="m-0 font-mono italic text-foreground-tertiary">NULL</p>
          ) : (
            <pre
              className="m-0 max-h-80 overflow-auto rounded border border-[var(--color-border)] p-2 font-mono whitespace-pre-wrap break-words"
              data-testid="inspector-value"
            >
              {api.text}
            </pre>
          )}
        </div>
      </ModalContent>
      <ModalFooter
        onCancel={api.close}
        cancelLabel="Close"
        leftContent={
          api.isNull ? undefined : (
            <Button variant="ghost" size="sm" onClick={api.copy} data-testid="inspector-copy">
              <MdContentCopy size={14} />
              {api.truncated ? 'Copy prefix' : 'Copy value'}
            </Button>
          )
        }
      />
    </Modal>
  );
}
