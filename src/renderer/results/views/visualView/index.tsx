import {
  extractBooleanValue,
  extractExtendedJSONValue,
  extractNumericValue,
  isExtendedJSONType
} from '@renderer/results/values/extendedJSON';
import { ResultType } from '@renderer/results/values/resultTypes';
import { getMongoTypeColorCSS } from '@renderer/theme/mongoTypes';
import { cn } from '@renderer/utils/cn';
import React from 'react';
import { MdAdd, MdDelete, MdEdit, MdInfo } from 'react-icons/md';

// Metric item for list view (shared with Explain view)
const MetricItem = ({
  label,
  value,
  highlight = false,
  copyable = false,
  icon
}: {
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
  copyable?: boolean;
  icon?: React.ReactNode;
}): React.JSX.Element => {
  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (copyable) navigator.clipboard.writeText(String(value));
  };

  return (
    <div
      className="flex justify-between items-center py-3 border-b last:border-0 group"
      style={{ borderColor: 'var(--color-border)' }}
    >
      <div className="flex items-center gap-2">
        {icon && (
          <span className="text-lg" style={{ color: 'var(--color-foreground-tertiary)' }}>
            {icon}
          </span>
        )}
        <span className="text-12" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {label}
        </span>
      </div>
      {/* The value is a <button> when it copies and a <span> when it does not, so copying is
          keyboard-reachable. The hover is a CSS class: an inline `style.color` would beat any
          `hover:` rule. */}
      <div className="flex items-center gap-2">
        {copyable ? (
          <button
            type="button"
            className={cn(
              'font-mono text-12 cursor-pointer transition-colors hover:text-foreground',
              highlight ? 'text-primary' : 'text-foreground-secondary'
            )}
            onClick={handleCopy}
            title="Click to copy"
          >
            {value}
          </button>
        ) : (
          <span
            className={cn(
              'font-mono text-12',
              highlight ? 'text-primary' : 'text-foreground-secondary'
            )}
          >
            {value}
          </span>
        )}
        {copyable && (
          <button
            type="button"
            className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity cursor-pointer text-10 text-foreground-tertiary hover:text-foreground"
            onClick={handleCopy}
            title="Copy"
            aria-label={`Copy ${label}`}
          >
            <MdInfo className="rotate-180" />
          </button>
        )}
      </div>
    </div>
  );
};

// Compact layout for write operation results
const ExplainStyleLayout = ({
  title,
  subtitle,
  icon,
  children,
  colorCSS = 'var(--color-primary)',
  footer
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  colorCSS?: string;
  /** What shows under the card, in its column. */
  footer?: React.ReactNode;
}): React.JSX.Element => (
  <div className="h-full overflow-auto">
    <div className="min-h-full flex items-center justify-center p-6">
      <div className="w-full max-w-xs">
        <div
          className="border rounded-lg overflow-hidden"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)'
          }}
        >
          {/* Header row */}
          <div
            className="flex items-center gap-2 px-4 py-2.5 border-b"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {React.cloneElement(
              icon as React.ReactElement<{ size?: number; style?: React.CSSProperties }>,
              { size: 15, style: { color: colorCSS } }
            )}
            <span className="text-12 font-medium" style={{ color: 'var(--color-foreground)' }}>
              {title}
            </span>
            {subtitle && (
              <span className="text-10 ml-auto" style={{ color: colorCSS }}>
                {subtitle}
              </span>
            )}
          </div>
          {/* Metrics */}
          <div className="px-4 py-1">{children}</div>
        </div>
        {footer}
      </div>
    </div>
  </div>
);

/**
 * A committed SQL write with no returned rows: MongoDB's write card with the command tag and the
 * rows the server counted. It is the same card, not a copy.
 */
export const SqlWriteResultView = ({
  command,
  affectedRows,
  executionTimeMs,
  completed = false,
  footer
}: {
  command: string;
  /** Decimal text, or null when the server gives no count (DDL, a data-modifying CTE). */
  affectedRows: string | null;
  executionTimeMs: number;
  /** A command outside a transaction, such as VACUUM: it completed, nothing committed. */
  completed?: boolean;
  /** What shows under the card: a restored write's note and actions. */
  footer?: React.ReactNode;
}): React.JSX.Element => {
  const verb = command.split(' ')[0] ?? command;
  const icon = verb === 'DELETE' ? <MdDelete /> : verb === 'INSERT' ? <MdAdd /> : <MdEdit />;
  const changed = affectedRows !== null && affectedRows !== '0';
  return (
    <div data-testid="sql-write-result" className="h-full">
      <ExplainStyleLayout
        title={`${command} Result`}
        subtitle={completed ? 'Completed' : 'Committed'}
        icon={icon}
        colorCSS="var(--color-success)"
        footer={footer}
      >
        <MetricItem
          label="Affected Rows"
          value={
            affectedRows === null ? 'Not counted' : BigInt(affectedRows).toLocaleString('en-US')
          }
          highlight={changed}
        />
        <MetricItem label="Command" value={command} />
        <MetricItem label="Time" value={`${executionTimeMs.toLocaleString('en-US')} ms`} />
      </ExplainStyleLayout>
    </div>
  );
};

// Delete result view
const DeleteResultView = ({ data }: { data: Record<string, unknown> }): React.JSX.Element => {
  const acknowledged = extractBooleanValue(data['acknowledged']);
  const deletedCount = extractNumericValue(data['deletedCount']) ?? 0;

  return (
    <ExplainStyleLayout
      title="Delete Result"
      subtitle={acknowledged ? 'Operation Successful' : 'Operation Failed'}
      icon={<MdDelete />}
      colorCSS={acknowledged ? 'var(--color-success)' : 'var(--color-error)'}
    >
      <MetricItem
        label="Deleted Documents"
        value={deletedCount.toLocaleString()}
        highlight={deletedCount > 0}
      />
      <MetricItem label="Acknowledged" value={acknowledged ? 'Yes' : 'No'} />
    </ExplainStyleLayout>
  );
};

// Update result view
const UpdateResultView = ({ data }: { data: Record<string, unknown> }): React.JSX.Element => {
  const acknowledged = extractBooleanValue(data['acknowledged']);
  const matchedCount = extractNumericValue(data['matchedCount']) ?? 0;
  const modifiedCount = extractNumericValue(data['modifiedCount']) ?? 0;
  const upsertedCount = extractNumericValue(data['upsertedCount']) ?? 0;

  return (
    <ExplainStyleLayout
      title="Update Result"
      subtitle={acknowledged ? 'Operation Successful' : 'Operation Failed'}
      icon={<MdEdit />}
      colorCSS={acknowledged ? 'var(--color-success)' : 'var(--color-error)'}
    >
      <MetricItem label="Matched Documents" value={matchedCount.toLocaleString()} />
      <MetricItem
        label="Modified Documents"
        value={modifiedCount.toLocaleString()}
        highlight={modifiedCount > 0}
      />
      {upsertedCount > 0 && (
        <MetricItem label="Upserted Documents" value={upsertedCount.toLocaleString()} highlight />
      )}
      <MetricItem label="Acknowledged" value={acknowledged ? 'Yes' : 'No'} />
    </ExplainStyleLayout>
  );
};

// Insert one result view
const InsertOneResultView = ({ data }: { data: Record<string, unknown> }): React.JSX.Element => {
  const acknowledged = extractBooleanValue(data['acknowledged']);
  const insertedId = data['insertedId'];

  // Extract ObjectId value if Extended JSON format
  let idValue = String(insertedId);
  if (insertedId && typeof insertedId === 'object' && !Array.isArray(insertedId)) {
    if (isExtendedJSONType(insertedId) && '$oid' in insertedId) {
      idValue = String(extractExtendedJSONValue(insertedId as Record<string, unknown>));
    }
  }

  return (
    <ExplainStyleLayout
      title="Insert One"
      subtitle={acknowledged ? 'Operation Successful' : 'Operation Failed'}
      icon={<MdAdd />}
      colorCSS={acknowledged ? 'var(--color-success)' : 'var(--color-error)'}
    >
      <MetricItem label="Inserted ID" value={idValue} highlight copyable />
      <MetricItem label="Acknowledged" value={acknowledged ? 'Yes' : 'No'} />
    </ExplainStyleLayout>
  );
};

// Insert many result view
const InsertManyResultView = ({ data }: { data: Record<string, unknown> }): React.JSX.Element => {
  const acknowledged = extractBooleanValue(data['acknowledged']);
  const insertedCount = extractNumericValue(data['insertedCount']) ?? 0;

  return (
    <ExplainStyleLayout
      title="Insert Many"
      subtitle={acknowledged ? 'Operation Successful' : 'Operation Failed'}
      icon={<MdAdd />}
      colorCSS={acknowledged ? 'var(--color-success)' : 'var(--color-error)'}
    >
      <MetricItem
        label="Inserted Documents"
        value={insertedCount.toLocaleString()}
        highlight={insertedCount > 0}
      />
      <MetricItem label="Acknowledged" value={acknowledged ? 'Yes' : 'No'} />
    </ExplainStyleLayout>
  );
};

// Count result view
const CountResultView = ({ data }: { data: number }): React.JSX.Element => {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-6xl font-bold font-mono" style={{ color: 'var(--color-primary)' }}>
        {data.toLocaleString()}
      </div>
    </div>
  );
};

// Primitive result view
const PrimitiveResultView = ({ data }: { data: unknown }): React.JSX.Element => {
  let displayValue: string;
  let valueType: string;

  // Handle serialized MongoDB types
  let rawData = data;
  /**
   * The BSON type name off a `SerializedMongoValue` (`@shared/types`), kept separate from
   * `valueType` because the chain below assigns that in every branch, so a BSON name written
   * into `valueType` there would be overwritten and an ObjectId would render as `String` in the
   * string colour. It wins over the JavaScript type once the chain is done.
   */
  let mongoType: string | undefined;
  if (data && typeof data === 'object' && '__type' in data) {
    const mongoValue = data as { __type: string; value?: unknown };
    rawData = mongoValue.value;
    mongoType = mongoValue.__type;
  }

  // Determine color variable based on type
  let colorVar: string;
  if (rawData === null) {
    displayValue = 'null';
    valueType = 'Null';
    colorVar = 'var(--color-mongo-type-null)';
  } else if (rawData === undefined) {
    displayValue = 'undefined';
    valueType = 'Undefined';
    colorVar = 'var(--color-mongo-type-undefined)';
  } else if (typeof rawData === 'boolean') {
    displayValue = String(rawData);
    valueType = 'Boolean';
    colorVar = 'var(--color-mongo-type-boolean)';
  } else if (typeof rawData === 'string') {
    displayValue = rawData.length > 100 ? `${rawData.slice(0, 100)}…` : rawData;
    valueType = 'String';
    colorVar = 'var(--color-mongo-type-string)';
  } else if (typeof rawData === 'number') {
    displayValue = rawData.toLocaleString();
    valueType = 'Number';
    colorVar = 'var(--color-mongo-type-number)';
  } else if (typeof rawData === 'object') {
    try {
      displayValue = JSON.stringify(rawData, null, 2);
      if (displayValue.length > 200) {
        displayValue = `${displayValue.slice(0, 200)}…`;
      }
    } catch {
      displayValue = '[Complex Object]';
    }
    valueType = 'Object';
    colorVar = 'var(--color-mongo-type-object)';
  } else {
    displayValue = String(rawData);
    valueType = typeof rawData;
    colorVar = 'var(--color-foreground-tertiary)';
  }

  // A BSON type name is more specific than the JavaScript type it deserialized into, so it
  // takes precedence for both the label and the colour (`getMongoTypeColorCSS` falls back to
  // the tertiary foreground for a name it doesn't know).
  if (mongoType !== undefined) {
    valueType = mongoType;
    colorVar = getMongoTypeColorCSS(mongoType);
  }

  return (
    <div className="flex flex-col items-center justify-center h-full p-8">
      <div className="max-w-md w-full">
        {/* Header */}
        <div className="text-center mb-6">
          <span className="text-10 font-mono" style={{ color: 'var(--color-foreground-tertiary)' }}>
            {valueType}
          </span>
        </div>

        {/* Value display */}
        <div
          className="text-center p-6 rounded-lg border"
          style={{
            backgroundColor: `color-mix(in srgb, ${colorVar} 15%, var(--color-background-secondary))`,
            borderColor: `color-mix(in srgb, ${colorVar} 30%, var(--color-border))`
          }}
        >
          <pre
            className="text-lg font-mono whitespace-pre-wrap break-all"
            style={{
              color: colorVar
            }}
          >
            {displayValue}
          </pre>
        </div>
      </div>
    </div>
  );
};

export interface VisualViewProps {
  data: unknown;
  resultType: ResultType;
}

export const VisualView = ({ data, resultType }: VisualViewProps): React.JSX.Element => {
  const isValidObject = data !== null && typeof data === 'object' && !Array.isArray(data);

  switch (resultType) {
    case ResultType.DELETE_RESULT:
      if (!isValidObject) return <PrimitiveResultView data={data} />;
      return <DeleteResultView data={data as Record<string, unknown>} />;

    case ResultType.UPDATE_RESULT:
      if (!isValidObject) return <PrimitiveResultView data={data} />;
      return <UpdateResultView data={data as Record<string, unknown>} />;

    case ResultType.INSERT_ONE_RESULT:
      if (!isValidObject) return <PrimitiveResultView data={data} />;
      return <InsertOneResultView data={data as Record<string, unknown>} />;

    case ResultType.INSERT_MANY_RESULT:
      if (!isValidObject) return <PrimitiveResultView data={data} />;
      return <InsertManyResultView data={data as Record<string, unknown>} />;

    case ResultType.COUNT_RESULT:
      if (typeof data !== 'number') {
        const numValue = extractNumericValue(data);
        if (numValue !== undefined) {
          return <CountResultView data={numValue} />;
        }
        return <PrimitiveResultView data={data} />;
      }
      return <CountResultView data={data} />;

    case ResultType.PRIMITIVE:
      return <PrimitiveResultView data={data} />;

    default:
      return <PrimitiveResultView data={data} />;
  }
};
