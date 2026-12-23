/**
 * MongoDB's every-database collection rule, under the tree select: the collections the tree hides,
 * or the only ones it shows, in every database of the connection. It is closed while the rule is
 * empty. A row the rule hides in the tree select links here.
 */
import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Select } from '@renderer/primitives/form/select';
import { TagList } from '@renderer/primitives/form/tagList';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { FormField } from '@renderer/primitives/layout/formSection';
import { forwardRef } from 'react';
import { everyDatabaseWords } from '../treeFilter/treeFilterRow';

export const EveryDatabaseRule = forwardRef<
  HTMLDivElement,
  {
    ctrl: ConnectionModalController;
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }
>(function EveryDatabaseRule({ ctrl, open, onOpenChange }, ref) {
  const count = ctrl.filteredCollections.length;
  // The summary names the mode, so a closed section still says what its list does.
  const { summary } = everyDatabaseWords(ctrl.collectionFilterMode);
  return (
    <div ref={ref}>
      <Disclosure
        summary={count > 0 ? `${summary} (${count})` : summary}
        variant="compact"
        open={open}
        onOpenChange={onOpenChange}
        data-testid="connection-every-database"
      >
        <div className="space-y-3 pt-2">
          <FormField
            label="These collections"
            description="Names that match in every database of this connection"
          >
            <Select
              value={ctrl.collectionFilterMode}
              onChange={(value) => ctrl.setCollectionFilterMode(value as 'ignore' | 'allow')}
              options={[
                { value: 'ignore', label: 'Hidden in every database' },
                { value: 'allow', label: 'The only ones shown in every database' }
              ]}
            />
          </FormField>
          <AutocompleteInput
            ariaLabel="Add a collection name"
            value={ctrl.newCollectionInput}
            onChange={(v) => ctrl.setNewCollectionInput(v)}
            onSelect={(v) => {
              if (v && !ctrl.filteredCollections.includes(v)) {
                ctrl.setFilteredCollections([...ctrl.filteredCollections, v]);
              }
              ctrl.setNewCollectionInput('');
            }}
            options={ctrl.collectionAutocompleteOptions}
            placeholder="Add a collection name"
          />
          <TagList
            items={ctrl.filteredCollections}
            onRemove={(coll) =>
              ctrl.setFilteredCollections(ctrl.filteredCollections.filter((c) => c !== coll))
            }
          />
        </div>
      </Disclosure>
    </div>
  );
});
