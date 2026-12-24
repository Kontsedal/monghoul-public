import {
  formatBytes,
  formatCount,
  formatDuration,
  formatRelativeTime
} from '@renderer/utils/formatters';
import type { CollectionSchema } from '@shared/connectionTypes';
import { OIDC_AUTH_LABEL } from '@shared/oidcSignIn';
import { schemaFreshness, summarizeSchema } from '@shared/schemaSummary';
import {
  MdBolt,
  MdDescription,
  MdLink,
  MdLinkOff,
  MdList,
  MdLock,
  MdSchedule,
  MdSchema,
  MdShield,
  MdStorage,
  MdTune,
  MdViewColumn,
  MdVpnKey
} from 'react-icons/md';
import type {
  CollectionPreviewData,
  ConnectionPreviewData,
  DatabasePreviewData,
  SchemaPreviewData
} from '../preview/sidebar.previewTypes';
import {
  CardShell,
  getCardPosition,
  type PreviewCardProps,
  SuggestionRow
} from './previewCardShell';

interface CollectionPreviewCardProps extends PreviewCardProps {
  data: CollectionPreviewData;
}

export const CollectionPreviewCard = ({
  data,
  anchorRect,
  sidebarRight
}: CollectionPreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);
  const hasStats = data.documentCount != null || data.storageSize != null || data.dataSize != null;

  const suggestions: string[] = data.suggestions ?? [];
  if (!data.suggestions) {
    if (!hasStats) suggestions.push('Right-click to calculate size stats');
    if (!data.schema) suggestions.push('Right-click to analyze schema');
  }
  const perItem = data.countNoun ? data.countNoun.replace(/s$/, '') : 'doc';

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      {/* Header */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          {data.collectionName}
        </span>
      </div>
      <div className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {data.connectionName} &rsaquo; {data.dbName}
        {data.kindLabel ? ` · ${data.kindLabel}` : ''}
      </div>

      {/* Stats */}
      {hasStats && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {data.documentCount != null && (
            <div className="flex items-center gap-1.5">
              <MdDescription size={11} style={{ color: 'var(--color-info)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {data.countEstimate ? 'about ' : ''}
                {formatCount(data.documentCount)} {data.countNoun ?? 'documents'}
              </span>
            </div>
          )}
          {data.storageSize != null && (
            <div className="flex items-center gap-1.5">
              <MdStorage size={11} style={{ color: 'var(--color-info)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatBytes(data.storageSize)}
                {data.avgDocumentSize != null && data.avgDocumentSize > 0
                  ? ` (~${formatBytes(data.avgDocumentSize)}/${perItem})`
                  : ''}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Schema + Columns + Indexes + Triggers + Validation */}
      {(data.schema ||
        data.columnCount != null ||
        (data.indexCount != null && data.indexCount > 0) ||
        (data.triggerCount != null && data.triggerCount > 0) ||
        data.validation) && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {data.schema && (
            <div className="flex items-center gap-1.5">
              <MdSchema size={11} style={{ color: 'var(--color-success)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                Schema ({data.schema.sampleSize} docs, {formatRelativeTime(data.schema.analyzedAt)})
              </span>
            </div>
          )}
          {data.columnCount != null && (
            <div className="flex items-center gap-1.5">
              <MdViewColumn size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {data.columnCount} column{data.columnCount !== 1 ? 's' : ''}
              </span>
            </div>
          )}
          {data.indexCount != null && data.indexCount > 0 && (
            <div className="flex items-center gap-1.5">
              <MdList size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {data.indexCount} index{data.indexCount !== 1 ? 'es' : ''}
                {data.totalIndexSize != null && data.totalIndexSize > 0
                  ? ` (${formatBytes(data.totalIndexSize)})`
                  : ''}
              </span>
            </div>
          )}
          {data.triggerCount != null && data.triggerCount > 0 && (
            <div className="flex items-center gap-1.5">
              <MdBolt size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {data.triggerCount} trigger{data.triggerCount !== 1 ? 's' : ''}
              </span>
            </div>
          )}
          {data.validation && (
            <div className="flex items-center gap-1.5">
              <MdShield size={11} style={{ color: 'var(--color-warning)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                Validator ({data.validation.level}, {data.validation.action})
              </span>
            </div>
          )}
        </div>
      )}

      {/* Write protection */}
      {data.writeProtected && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-1.5">
            <MdLock size={11} style={{ color: 'var(--color-warning)' }} />
            <span className="text-11" style={{ color: 'var(--color-warning)' }}>
              Write-protected
            </span>
          </div>
        </div>
      )}

      {/* Suggestions */}
      {suggestions.length > 0 && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {suggestions.map((s) => (
            <SuggestionRow key={s} text={s} />
          ))}
        </div>
      )}
    </CardShell>
  );
};

interface DatabasePreviewCardProps extends PreviewCardProps {
  data: DatabasePreviewData;
}

export const DatabasePreviewCard = ({
  data,
  anchorRect,
  sidebarRight
}: DatabasePreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);
  const hasStats = data.dataSize != null || data.storageSize != null;
  const noun = data.childNoun ?? { one: 'collection', many: 'collections' };
  const suggestions = data.suggestions ?? (hasStats ? [] : ['Right-click to calculate size stats']);

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      {/* Header */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          {data.dbName}
        </span>
      </div>
      <div className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {data.connectionName}
      </div>

      {/* Collection count */}
      {data.collectionCount != null && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-1.5">
            <MdDescription size={11} style={{ color: 'var(--color-info)' }} />
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              {/* The full number, not the short form of `formatCount`. */}
              {`${data.collectionCount.toLocaleString('en-US')} ${data.collectionCount !== 1 ? noun.many : noun.one}`}
            </span>
          </div>
        </div>
      )}

      {/* Size stats */}
      {hasStats && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {data.dataSize != null && (
            <div className="flex items-center gap-1.5">
              <MdStorage size={11} style={{ color: 'var(--color-info)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatBytes(data.dataSize)} uncompressed
              </span>
            </div>
          )}
          {data.storageSize != null && (
            <div className="flex items-center gap-1.5">
              <MdStorage size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatBytes(data.storageSize)} on disk
              </span>
            </div>
          )}
          {data.indexSize != null && (
            <div className="flex items-center gap-1.5">
              <MdList size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatBytes(data.indexSize)} in indexes
              </span>
            </div>
          )}
        </div>
      )}

      {/* Write protection */}
      {data.writeProtected && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-1.5">
            <MdLock size={11} style={{ color: 'var(--color-warning)' }} />
            <span className="text-11" style={{ color: 'var(--color-warning)' }}>
              Write-protected
            </span>
          </div>
        </div>
      )}

      {/* Suggestions */}
      {suggestions.length > 0 && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {suggestions.map((text) => (
            <SuggestionRow key={text} text={text} />
          ))}
        </div>
      )}
    </CardShell>
  );
};

export { IndexesPreviewCard, IndexPreviewCard } from './indexPreviewCards';

interface SchemaPreviewCardProps extends PreviewCardProps {
  data: SchemaPreviewData;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/**
 * The same counts as the Schema modal's filter chips, from the same `summarizeSchema`, so both
 * compare a nested field with its parent and a sparse object gives one answer.
 */
export const SchemaPreviewCard = ({ data, anchorRect, sidebarRight }: SchemaPreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);
  const schema: CollectionSchema = {
    fields: data.fields,
    sampleSize: data.sampleSize,
    analyzedAt: data.analyzedAt,
    ...(data.documentCount !== undefined ? { documentCount: data.documentCount } : {}),
    ...(data.changedAt ? { changedAt: data.changedAt } : {})
  };
  const summary = summarizeSchema(schema, data.indexes);
  const freshness = schemaFreshness(schema, {
    now: Date.now(),
    ...(data.currentDocumentCount !== undefined ? { documentCount: data.currentDocumentCount } : {})
  });
  const valued = [
    summary.withValues > 0 ? `${summary.withValues.toLocaleString()} with values` : null,
    summary.indexed > 0 ? `${summary.indexed.toLocaleString()} indexed` : null
  ].filter(Boolean);

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      {/* Header */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          Schema
        </span>
        {freshness.reason && (
          <span
            className="ml-auto px-1.5 rounded-full text-10 shrink-0"
            style={{
              color: 'var(--color-warning)',
              border: '1px solid color-mix(in srgb, var(--color-warning) 40%, transparent)'
            }}
          >
            May have changed
          </span>
        )}
      </div>
      <div className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {data.connectionName} &rsaquo; {data.dbName} &rsaquo; {data.collectionName}
      </div>

      {/* Analysis info */}
      <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center gap-1.5">
          <MdDescription size={11} style={{ color: 'var(--color-success)' }} />
          <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
            {data.documentCount !== undefined
              ? `${data.sampleSize.toLocaleString()} of ${plural(data.documentCount, 'document')}`
              : `${data.sampleSize.toLocaleString()} documents sampled`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <MdSchema size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
          <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
            Analyzed {formatRelativeTime(data.analyzedAt)}
          </span>
        </div>
      </div>

      {/* Field stats */}
      {summary.fields > 0 && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-1.5">
            <MdList size={11} style={{ color: 'var(--color-info)' }} />
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              {plural(summary.fields, 'field')} · {summary.sparse.toLocaleString()} sparse
            </span>
          </div>
          {summary.mixed > 0 && (
            <div className="flex items-center gap-1.5">
              <MdShield size={11} style={{ color: 'var(--color-warning)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {summary.mixed.toLocaleString()} with mixed types
              </span>
            </div>
          )}
          {valued.length > 0 && (
            <div className="flex items-center gap-1.5">
              <MdList size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {valued.join(' · ')}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Hint */}
      <div className="pt-1.5 border-t" style={{ borderColor: 'var(--color-border)' }}>
        <SuggestionRow text="Click to open the schema" />
      </div>
    </CardShell>
  );
};

interface ConnectionPreviewCardProps extends PreviewCardProps {
  data: ConnectionPreviewData;
}

const authLabels: Record<string, string> = {
  'username-password': 'Password',
  'scram-sha-1': 'SCRAM-SHA-1',
  'scram-sha-256': 'SCRAM-SHA-256',
  x509: 'X.509',
  ldap: 'LDAP',
  kerberos: 'Kerberos',
  'aws-iam': 'AWS IAM',
  oidc: OIDC_AUTH_LABEL
};

const readPrefLabels: Record<string, string> = {
  primary: 'Primary',
  primaryPreferred: 'Primary preferred',
  secondary: 'Secondary',
  secondaryPreferred: 'Secondary preferred',
  nearest: 'Nearest'
};

function InfoRow({
  icon: Icon,
  iconColor,
  label,
  value,
  valueColor
}: {
  icon: React.ComponentType<{ size: number; style?: React.CSSProperties }>;
  iconColor?: string;
  label: string;
  value: string;
  valueColor?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 shrink-0">
        <Icon
          size={11}
          style={{ color: iconColor || 'var(--color-foreground-tertiary)', flexShrink: 0 }}
        />
        <span className="text-10 shrink-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {label}
        </span>
      </div>
      <span
        className="text-11 font-medium truncate text-right min-w-0"
        style={{ color: valueColor || 'var(--color-foreground-secondary)' }}
        title={value}
      >
        {value}
      </span>
    </div>
  );
}

export const ConnectionPreviewCard = ({
  data,
  anchorRect,
  sidebarRight
}: ConnectionPreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);

  const hasCustomSettings =
    (data.resultCap != null && data.resultCap !== 1000) ||
    (data.timeout != null && data.timeout > 0) ||
    data.autoExplain === false ||
    (data.extraRows?.length ?? 0) > 0;

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      {/* Header */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          {data.connectionName}
        </span>
        {data.serverVersion && (
          <span
            className="text-9 px-1 py-px rounded font-mono shrink-0"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-success) 12%, transparent)',
              color: 'var(--color-success)'
            }}
          >
            v{data.serverVersion}
          </span>
        )}
      </div>
      <div
        className="text-10 truncate font-mono"
        style={{ color: 'var(--color-foreground-tertiary)' }}
        title={data.engine ? `${data.engine} · ${data.host}` : data.host}
      >
        {data.engine && <span className="font-sans">{data.engine} · </span>}
        {data.host}
      </div>

      {/* Topology */}
      <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
        {data.isOnline != null && (
          <InfoRow
            icon={data.isOnline ? MdLink : MdLinkOff}
            iconColor={data.isOnline ? 'var(--color-success)' : 'var(--color-foreground-tertiary)'}
            label="Status"
            value={data.isOnline ? 'Connected' : 'Disconnected'}
            valueColor={data.isOnline ? 'var(--color-success)' : 'var(--color-foreground-tertiary)'}
          />
        )}
        {data.listedAt != null && (
          <InfoRow
            icon={MdSchedule}
            label="Listed"
            value={formatRelativeTime(new Date(data.listedAt).toISOString())}
          />
        )}
        {data.databaseCount != null && (
          <InfoRow
            icon={MdStorage}
            iconColor="var(--color-info)"
            label="Databases"
            value={`${data.databaseCount}`}
          />
        )}
        {data.totalCollections != null && (
          <InfoRow
            icon={MdList}
            iconColor="var(--color-info)"
            label="Collections"
            value={`${data.totalCollections}`}
          />
        )}
        {data.totalDataSize != null && data.totalDataSize > 0 && (
          <InfoRow
            icon={MdDescription}
            iconColor="var(--color-info)"
            label="Data"
            value={formatBytes(data.totalDataSize)}
          />
        )}
        {data.totalStorageSize != null && data.totalStorageSize > 0 && (
          <InfoRow
            icon={MdStorage}
            iconColor="var(--color-info)"
            label="On disk"
            value={formatBytes(data.totalStorageSize)}
          />
        )}
        {data.connectionType === 'replica-set' && (
          <InfoRow
            icon={MdStorage}
            label="Topology"
            value={`Replica set${data.replicaSetName ? ` · ${data.replicaSetName}` : ''}`}
          />
        )}
        {data.readPreference && data.readPreference !== 'primary' && (
          <InfoRow
            icon={MdStorage}
            label="Read pref"
            value={readPrefLabels[data.readPreference] || data.readPreference}
          />
        )}
      </div>

      {/* Security */}
      {(data.authMethod && data.authMethod !== 'none') || data.sshEnabled || data.sslEnabled ? (
        <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
          {data.authMethod && data.authMethod !== 'none' && (
            <InfoRow
              icon={MdVpnKey}
              label="Auth"
              value={authLabels[data.authMethod] || data.authMethod}
            />
          )}
          {(data.sshEnabled || data.sslEnabled) && (
            <InfoRow
              icon={MdShield}
              label="Transport"
              value={[data.sslEnabled && 'TLS', data.sshEnabled && 'SSH tunnel']
                .filter(Boolean)
                .join(' + ')}
            />
          )}
        </div>
      ) : null}

      {/* Settings */}
      {hasCustomSettings && (
        <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
          {data.resultCap != null && data.resultCap !== 1000 && (
            <InfoRow icon={MdTune} label="Result cap" value={formatCount(data.resultCap)} />
          )}
          {data.timeout != null && data.timeout > 0 && (
            <InfoRow
              icon={MdTune}
              label={data.timeoutLabel ?? 'Timeout'}
              value={formatDuration(data.timeout)}
            />
          )}
          {data.autoExplain === false && <InfoRow icon={MdTune} label="Auto-explain" value="Off" />}
          {data.extraRows?.map((row) => (
            <InfoRow key={row.label} icon={MdTune} label={row.label} value={row.value} />
          ))}
        </div>
      )}

      {/* Write protection */}
      {data.writeProtection?.enabled && (
        <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
          <InfoRow
            icon={MdLock}
            iconColor="var(--color-warning)"
            label="Write protection"
            value={(() => {
              const wp = data.writeProtection!;
              const dbs = wp.protectedDatabases?.length ?? 0;
              const colls = wp.protectedCollections?.length ?? 0;
              if (dbs === 0 && colls === 0) return 'All';
              const parts: string[] = [];
              if (dbs > 0) parts.push(`${dbs} db${dbs !== 1 ? 's' : ''}`);
              if (colls > 0) parts.push(`${colls} coll${colls !== 1 ? 's' : ''}`);
              return parts.join(', ');
            })()}
            valueColor="var(--color-warning)"
          />
        </div>
      )}
    </CardShell>
  );
};
