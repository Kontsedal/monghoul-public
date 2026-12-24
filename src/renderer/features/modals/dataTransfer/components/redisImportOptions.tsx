/**
 * The Redis part of the import window: the mode
 * in Redis's words, a warning under Replace, the file's facts and first keys, what the file does
 * not restore, and last, above Start, the refusal that keeps Start off.
 */

import type { RedisImportView } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { bytesText, durationText } from '@renderer/features/redis/redisKeyLook';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import type { WriteStrategy } from '@shared/dataTransfer';
import { MdSettings } from 'react-icons/md';

const MODES = [
  { value: 'insert', label: 'Skip keys that exist' },
  { value: 'upsert', label: 'Replace keys that exist' }
];

/** The label of the first keys' list; the window holds one list. */
const FIRST_KEYS_ID = 'redis-import-first-keys';

/** A key's TTL as the file holds it, in the key browser's units. */
const ttlText = (ms: string | null) =>
  ms === null ? 'no TTL' : `TTL ${durationText(BigInt(ms))} at export`;

export function RedisImportOptions({
  redis,
  writeStrategy,
  onWriteStrategyChange,
  disabled
}: {
  redis: RedisImportView;
  writeStrategy: WriteStrategy;
  onWriteStrategyChange: (value: WriteStrategy) => void;
  disabled: boolean;
}) {
  const preview = redis.preview;
  const error = redis.previewError ?? redis.problem;
  return (
    <FormSection title="Import Options" icon={MdSettings}>
      <FormField label="Keys that exist">
        {/* A connection that may not import has no mode to choose. */}
        <Select
          aria-label="Keys that exist"
          data-testid="redis-import-mode"
          value={writeStrategy === 'upsert' ? 'upsert' : 'insert'}
          onChange={(value) => onWriteStrategyChange(value as WriteStrategy)}
          options={MODES}
          disabled={disabled || redis.problem !== null}
        />
      </FormField>
      {/* A connection that may not import shows no Replace warning. */}
      {writeStrategy === 'upsert' && redis.problem === null ? (
        <AlertBox variant="warning">
          Keys of the file that exist in db{redis.database} are deleted and written again.
        </AlertBox>
      ) : null}
      {redis.previewLoading ? (
        <div className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
          Reading the file…
        </div>
      ) : null}
      {redis.preparing ? (
        <div
          className="text-xs"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          role="status"
        >
          {writeStrategy === 'upsert'
            ? `Counting the keys of the file that exist in db${redis.database}…`
            : 'Preparing the import…'}
        </div>
      ) : null}
      {preview ? (
        <div className="flex flex-col gap-1 text-xs min-w-0" data-testid="redis-import-preview">
          <div className="break-words">
            {preview.fileName}, {bytesText(BigInt(preview.bytes))}:{' '}
            {preview.keys.toLocaleString('en-US')} {preview.keys === 1 ? 'key' : 'keys'} exported
            from {preview.server === 'valkey' ? 'Valkey' : 'Redis'} db{preview.database}.
            {preview.ended !== 'complete'
              ? ' The export stopped early, so the file holds part of the database.'
              : ''}
          </div>
          <div id={FIRST_KEYS_ID} style={{ color: 'var(--color-foreground-secondary)' }}>
            First keys in the file
          </div>
          {/* A long key wraps, so its whole name is on screen for every reader. */}
          <ul aria-labelledby={FIRST_KEYS_ID} className="flex flex-col gap-0.5 min-w-0">
            {preview.sample.map((one) => (
              <li key={one.key} className="break-all font-mono">
                {one.key}{' '}
                <span style={{ color: 'var(--color-foreground-tertiary)' }}>
                  {one.type}, {ttlText(one.ttlMs)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <AlertBox variant="info" title="How it works:">
        <ul className="list-disc list-inside space-y-1 ml-2 mt-1">
          <li>Each key is written whole, in one transaction, with its time to live</li>
          <li>The time to live is what the key had when it was exported</li>
          <li>
            Hash field expiry times and stream groups are not in the file, so they are not restored
          </li>
          <li>A JSON key needs the JSON module on the server</li>
          <li>Stop ends the import between keys: the keys written before it stay</li>
        </ul>
      </AlertBox>
      {error ? (
        <div
          className="text-xs"
          style={{ color: 'var(--color-error)' }}
          role="alert"
          data-testid="redis-import-error"
        >
          {error}
        </div>
      ) : null}
    </FormSection>
  );
}
