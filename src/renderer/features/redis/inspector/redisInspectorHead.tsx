/**
 * The top of the inspector: the key's type as a badge, its name with the prefix dim, then
 * Rename, Refresh, Copy Name, Pin and the `...` menu as icon buttons, and the facts as chips under
 * them. Rename is a button of its own, because it is frequent and it deletes nothing. Refresh turns into Stop while a read runs,
 * and into Stop loading during Load more. Pin is off for a key that is gone and not pinned. The
 * menu holds Copy Name as Base64, then Set TTL and Rename, and in a last section of
 * its own Delete; an item that is off says why. Rename turns the name into a field, and a click on
 * the TTL
 * puts the TTL form in place of the fact line. A binary key's name takes the binary
 * colour, and the name shows at most two lines with the full text in its `title`.
 */

import { Menu, type MenuSection } from '@renderer/components/menu';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { dimLength, redisKeyText } from '@renderer/features/redis/browser/redisBrowser.rows';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { typeToken, typeWord } from '@renderer/features/redis/redisKeyLook';
import { TypeBadge } from '@renderer/results/values/extendedJSONDisplay';
import { redisPinId } from '@shared/providers/redis/redisNavigation';
import { useRef, useState } from 'react';
import {
  MdContentCopy,
  MdDriveFileRenameOutline,
  MdMoreHoriz,
  MdOutlinePushPin,
  MdPushPin,
  MdRefresh,
  MdStop
} from 'react-icons/md';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { RedisRenameForm, RedisTtlForm, useKeyForms } from '../keyActions/redisKeyForms';
import { useKeyLock } from '../keyActions/redisKeyLock';
import { RedisFactLine } from './redisFactLine';

const ICON = 14;

/** The `...` button and its menu, anchored under the button's right edge. */
function KeyMenu({
  c,
  state,
  locked,
  onTtl,
  onRename
}: {
  c: RedisBrowserBridge;
  state: RedisInspectorState;
  /** Why no key action runs now, or null. */
  locked: string | null;
  onTtl(): void;
  onRename(): void;
}) {
  const [open, setOpen] = useState(false);
  // A click that a key fired has `detail` 0: the menu then takes the focus.
  const [byKey, setByKey] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The menu shows a reason once, so each row names its own action: both rows then show why
  // (the read-only menu).
  const off = (action: string) =>
    locked === null ? {} : { disabled: true, disabledReason: `${action} is off. ${locked}` };
  const sections: MenuSection[] = [
    {
      id: 'copy',
      items: [
        {
          id: 'copy-base64',
          label: 'Copy Name as Base64',
          featureId: 'ctx.redis.copyBase64',
          onClick: () => c.keyActions.copyBase64(state.base64)
        }
      ]
    },
    {
      id: 'key',
      items: [
        { id: 'ttl', label: 'Set TTL…', ...off('Set TTL'), onClick: onTtl },
        { id: 'rename', label: 'Rename…', ...off('Rename'), onClick: onRename }
      ]
    },
    {
      id: 'danger',
      items: [
        {
          id: 'delete',
          label: 'Delete…',
          danger: true,
          ...off('Delete'),
          onClick: () => void c.keyWrites.remove()
        }
      ]
    }
  ];
  return (
    <>
      <ToolbarButton
        ref={button}
        onClick={(event) => {
          setByKey(event.detail === 0);
          setOpen((was) => !was);
        }}
        title="More actions"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="redis-inspector-menu"
      >
        <MdMoreHoriz size={ICON} aria-hidden="true" />
      </ToolbarButton>
      <Menu
        sections={sections}
        anchorEl={button.current}
        open={open}
        onClose={() => setOpen(false)}
        minWidth={160}
        focusOnOpen={byKey}
      />
    </>
  );
}

export function RedisInspectorHead({
  c,
  state,
  isActive
}: {
  c: RedisBrowserBridge;
  state: RedisInspectorState;
  /** The tab shows: the TTL counts down only then. */
  isActive: boolean;
}) {
  const text = redisKeyText(state.base64);
  const reading = state.phase !== 'done';
  const pinned = c.pinIds.has(
    redisPinId(c.connectionId, {
      version: 1,
      providerId: 'redis',
      kind: 'key',
      database: c.database,
      key: { base64: state.base64 }
    })
  );
  const pinOff = !pinned && state.fact?.state === 'gone';
  const stopLabel = state.phase === 'more' ? 'Stop loading' : 'Stop';
  const { locked, noTtl } = useKeyLock(c);
  const head = useRef<HTMLDivElement>(null);
  // The forms live here, outside the TTL's clock, so a tick or a read keeps their values.
  const forms = useKeyForms(c, state.base64, head);
  const form = forms.open?.kind;
  const type = state.fact?.state === 'ok' ? state.fact.type : undefined;
  // The prefix draws dim, as on the key's row. A binary name keeps its one colour.
  const dim = text.binary || c.separator === '' ? 0 : dimLength(text.title, c.separator);
  const ttlNow =
    state.fact?.state === 'ok' && state.readAt !== undefined
      ? { pttl: state.fact.pttl, readAt: state.readAt }
      : null;
  return (
    <div ref={head} className="flex flex-col gap-1.5 min-w-0" data-testid="redis-inspector-head">
      <div className="flex items-start gap-2 min-w-0">
        {type && form !== 'rename' ? (
          // The badge sits on the name's first line.
          <span className="flex h-6 shrink-0 items-center" title={type}>
            <TypeBadge type={typeWord(type)} colorType={typeToken(type)} />
          </span>
        ) : null}
        {form === 'rename' ? (
          <RedisRenameForm c={c} forms={forms} />
        ) : (
          <h2
            className="flex-1 min-w-0 text-base leading-6 font-medium break-all line-clamp-2"
            title={text.title}
            style={text.binary ? { color: 'var(--color-mongo-type-binary)' } : undefined}
            data-testid="redis-inspector-name"
          >
            {dim > 0 ? (
              <>
                <span className="text-foreground-tertiary">{text.title.slice(0, dim)}</span>
                {text.title.slice(dim)}
              </>
            ) : (
              text.title
            )}
          </h2>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <ToolbarButton
            onClick={() => {
              if (locked === null) forms.openRename();
            }}
            // An off button keeps its focus and says why, as the edit bar's off buttons do.
            aria-disabled={locked !== null || undefined}
            className={locked !== null ? 'opacity-50 cursor-not-allowed' : undefined}
            title={locked === null ? 'Rename (F2 in the list)' : `Rename is off. ${locked}`}
            aria-label="Rename"
            data-testid="redis-inspector-rename"
          >
            <MdDriveFileRenameOutline size={ICON} aria-hidden="true" />
          </ToolbarButton>
          {reading ? (
            <ToolbarButton
              onClick={c.stopInspector}
              title={stopLabel}
              aria-label={stopLabel}
              data-testid="redis-inspector-refresh"
            >
              <MdStop size={ICON} aria-hidden="true" />
            </ToolbarButton>
          ) : (
            <ToolbarButton
              onClick={c.refreshInspector}
              title="Refresh"
              aria-label="Refresh"
              data-testid="redis-inspector-refresh"
            >
              <MdRefresh size={ICON} aria-hidden="true" />
            </ToolbarButton>
          )}
          <ToolbarButton
            onClick={() => c.keyActions.copyName(state.base64)}
            title="Copy Name"
            aria-label="Copy Name"
            data-testid="redis-inspector-copy-name"
          >
            <MdContentCopy size={ICON} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => c.keyActions.togglePin(state.base64)}
            disabled={pinOff}
            // A toggle keeps one name and says its state with `aria-pressed`; the title says
            // what a click does.
            title={pinOff ? 'This key no longer exists.' : pinned ? 'Unpin' : 'Pin'}
            aria-label="Pin"
            aria-pressed={pinned}
            active={pinned}
            data-testid="redis-inspector-pin"
          >
            {pinned ? (
              <MdPushPin size={ICON} aria-hidden="true" />
            ) : (
              <MdOutlinePushPin size={ICON} aria-hidden="true" />
            )}
          </ToolbarButton>
          <KeyMenu
            c={c}
            state={state}
            locked={locked}
            onTtl={forms.openTtl}
            onRename={forms.openRename}
          />
        </div>
      </div>
      {form === 'ttl' ? (
        <RedisTtlForm
          c={c}
          forms={forms}
          noTtl={locked ?? noTtl}
          now={ttlNow}
          isActive={isActive}
        />
      ) : (
        <RedisFactLine
          state={state}
          isActive={isActive}
          ttl={{ off: locked, onOpen: forms.openTtl }}
        />
      )}
    </div>
  );
}
