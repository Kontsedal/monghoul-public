/** What Create Index asks beside the keys for a MongoDB collection: the preview, the name, the options. */
import { previewParts } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.helpers';
import type { CreateIndexController } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Textarea } from '@renderer/primitives/form/textarea';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { MdTune } from 'react-icons/md';

export function MongoIndexSection({ ctrl }: { ctrl: CreateIndexController }) {
  const preview = ctrl.previewKeys
    ? previewParts(ctrl.collectionName, ctrl.previewKeys, ctrl.previewOptions)
    : null;
  return (
    <>
      {ctrl.previewKeys && (
        <div
          className="font-mono text-11 px-3 py-2 rounded-md whitespace-pre-wrap"
          style={{
            backgroundColor: 'var(--color-background)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-foreground-tertiary)'
          }}
        >
          {/* The parts `previewText` joins, with the values in the foreground colour. */}
          {'db.collection('}
          <span style={{ color: 'var(--color-foreground)' }}>{preview?.collection}</span>
          {').createIndex(\n  '}
          <span style={{ color: 'var(--color-foreground)' }}>{preview?.keys}</span>
          {preview?.options && `,\n  ${preview.options}`}
          {'\n)'}
        </div>
      )}

      <FormField
        label="Index Name"
        description="Optional. Monghoul generates a name when this is empty."
      >
        <Input
          data-testid="create-index-name"
          value={ctrl.indexName}
          onChange={(e) => ctrl.setIndexName(e.target.value)}
          placeholder={ctrl.defaultIndexName}
          className="font-mono"
          inputSize="sm"
        />
      </FormField>

      <FormSection title="Options" icon={MdTune}>
        <FormGrid cols={2}>
          <Checkbox
            checked={ctrl.unique}
            onChange={ctrl.setUnique}
            label="Unique"
            description="Reject duplicate values"
            size="sm"
            data-testid="create-index-unique"
          />
          <Checkbox
            checked={ctrl.sparse}
            onChange={ctrl.setSparse}
            label="Sparse"
            description="Skip documents without this field"
            size="sm"
            data-testid="create-index-sparse"
          />
        </FormGrid>
      </FormSection>

      {/*
        The field says when it does not parse, and Create Index goes inert while it does not.
        The preview would otherwise drop an unparseable filter and show a valid-looking command
        with no mark on the field.

        `error` on the `FormField` prints the message and `invalid` on the `Textarea` asks for
        the red border only. The submit path keeps its toast as a backstop.
      */}
      <FormField
        label="Partial Filter Expression"
        description="Only index documents matching this JSON filter"
        error={ctrl.partialFilterError ?? undefined}
      >
        <Textarea
          value={ctrl.partialFilterExpression}
          onChange={(e) => ctrl.setPartialFilterExpression(e.target.value)}
          placeholder='{ "status": "active" }'
          rows={3}
          className="font-mono"
          invalid={!!ctrl.partialFilterError}
          data-testid="create-index-partial-filter"
        />
      </FormField>
      <FormField
        label="Collation"
        description="Optional. The string order of the index. A query uses it for strings only with the same collation."
        error={ctrl.collationError ?? undefined}
      >
        <Input
          value={ctrl.collation}
          onChange={(e) => ctrl.setCollation(e.target.value)}
          placeholder='{ "locale": "en", "strength": 2 }'
          className="font-mono"
          inputSize="sm"
          invalid={!!ctrl.collationError}
          data-testid="create-index-collation"
        />
      </FormField>
    </>
  );
}
