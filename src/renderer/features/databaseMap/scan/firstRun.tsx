/**
 * The tab before its first scan: what a scan does, its three settings, and Start scan, which is
 * the tab's verb and so the one saturated fill (`md`, 36px).
 *
 * It states the limits a scan keeps, in numbers, because a person pointing this at a production
 * database has to know what it will send before it sends it.
 */

import { SCAN_NOT_READY_REASON } from '@renderer/features/databaseMap/databaseMap.actions';
import {
  DEADLINES,
  SAMPLE_SIZES,
  VERIFY_LABEL
} from '@renderer/features/databaseMap/scan/scanSettings';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import { SCAN_LIMITS } from '@shared/databaseMap/databaseMap';
import { MdInfoOutline } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';

function SettingRow({
  title,
  help,
  children
}: {
  title: string;
  help: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 border-b border-border">
      <div className="flex-1 basis-40 min-w-0 flex flex-col gap-0.5">
        <span className="text-xs font-medium">{title}</span>
        <span className="text-xs text-foreground-tertiary">{help}</span>
      </div>
      <div className="shrink-0 w-36">{children}</div>
    </div>
  );
}

export function FirstRun({ c }: { c: DatabaseMapBridge }) {
  const options = c.scanOptions;
  const collections = c.map?.collections ?? [];
  const withSchema = collections.filter((col) => col.schema).length;
  const sampleOptions = SAMPLE_SIZES.map((size) => ({
    value: String(size),
    label: size.toLocaleString()
  }));
  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex justify-center p-6">
      <div className="w-full max-w-lg flex flex-col gap-5 my-auto" data-testid="map-first-run">
        <div className="flex flex-col gap-2">
          <h2 className="m-0 text-lg font-semibold">Map the {c.dbName} database</h2>
          <p className="m-0 text-xs leading-relaxed text-foreground-secondary">
            {/* What the map gives a MongoDB user, in the offer's words, as the
                paragraph's first sentence so it does not repeat the heading. */}
            {(c.map?.providerId ?? 'mongodb') === 'mongodb' && (
              <span data-testid="map-first-run-why">
                A scan lets query results link to the documents they reference.{' '}
              </span>
            )}
            Monghoul reads a sample of every collection, finds the fields that point at other
            collections, and looks a few of their values up to check each one. Nothing is written to{' '}
            {c.dbName}.
          </p>
        </div>

        <div className="rounded-lg border border-border bg-background-secondary">
          <SettingRow title="Documents per collection" help="Larger samples find rarer fields">
            <Select
              selectSize="sm"
              options={sampleOptions}
              value={String(options.sampleSize)}
              onChange={(value) => c.setScanOptions({ ...options, sampleSize: Number(value) })}
            />
          </SettingRow>
          <SettingRow
            title="Stop the scan after"
            help="What is done by then is kept, and Resume carries on"
          >
            <Select
              selectSize="sm"
              options={DEADLINES.map((d) => ({ value: String(d.seconds), label: d.label }))}
              value={String(options.deadlineSeconds)}
              onChange={(value) => c.setScanOptions({ ...options, deadlineSeconds: Number(value) })}
            />
          </SettingRow>
          <div className="px-3 py-2.5 border-b border-border">
            <Checkbox
              checked={options.verify}
              onChange={(verify) => c.setScanOptions({ ...options, verify })}
              label={VERIFY_LABEL}
              description={`Looks up at most ${SCAN_LIMITS.valuesPerCandidate} sampled values per candidate in the target collection's index. Without it, references are judged by name and type only.`}
            />
          </div>
          <div className="flex items-start gap-2.5 px-3 py-2.5">
            <MdInfoOutline
              size={14}
              className="shrink-0 mt-px text-foreground-tertiary"
              aria-hidden="true"
            />
            <span className="text-xs leading-relaxed text-foreground-tertiary">
              One command runs at a time, each with a {SCAN_LIMITS.commandMs / 1000}-second limit,
              and each collection gets {SCAN_LIMITS.bytesPerCollection / (1024 * 1024)} MB, so large
              documents mean fewer of them are sampled. It checks up to{' '}
              {SCAN_LIMITS.fieldsPerCollection} fields per collection, nested ones included, the
              likeliest references first, and says so when a collection has more. It reads with the
              connection&apos;s own read preference. A collection that does not answer is marked
              unknown, never &ldquo;no references&rdquo;. Views are read from their definitions, not
              sampled.
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            size="md"
            onClick={c.startScan}
            disabled={!c.scanReady}
            {...(c.scanReady ? {} : { title: SCAN_NOT_READY_REASON })}
            data-testid="map-start-scan"
          >
            Start scan
          </Button>
          <span className="text-xs text-foreground-tertiary">
            {collections.length > 0
              ? `${collections.length} ${collections.length === 1 ? 'collection' : 'collections'}`
              : 'The scan lists the collections first'}
          </span>
        </div>
        {withSchema > 0 && (
          <p className="m-0 text-xs leading-relaxed text-foreground-tertiary">
            {withSchema} {withSchema === 1 ? 'collection already has' : 'collections already have'}{' '}
            a schema from earlier analyses, so {withSchema === 1 ? 'its' : 'their'} fields show at
            once. The scan still takes a small sample of their values, because a stored schema keeps
            none to check references with.
          </p>
        )}
      </div>
    </div>
  );
}
