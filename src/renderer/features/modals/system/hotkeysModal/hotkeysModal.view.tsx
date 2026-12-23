import type {
  HotkeyRow,
  HotkeysModalController
} from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.types';
import { chordToString, formatChord, formatChordTokens } from '@renderer/keybindings/chord';
import type { Command } from '@renderer/keybindings/types';
import { Button } from '@renderer/primitives/form/button';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal, useModalSettings, useModals } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdEdit, MdRefresh } from 'react-icons/md';
import { KeyCaptureField } from './keyCaptureField';
import './hotkeysModal.css';

/** Renders a binding's chord(s) as individual `<kbd>` chips. */
function KeyChips({
  keys,
  isMac,
  commandId
}: {
  keys: string[];
  isMac: boolean;
  commandId: string;
}): React.JSX.Element {
  // The tab-jump family (⌘1…⌘9) renders as a compact range, not 9 chips.
  if (commandId === 'tab.goToNumber' && keys.length > 1 && keys[0]) {
    const modifiers = formatChordTokens(keys[0], isMac).slice(0, -1);
    return (
      <>
        {modifiers.map((token, i) => (
          <kbd key={`${token}-${i}`} className="kb-chip">
            {token}
          </kbd>
        ))}
        <kbd className="kb-chip">1–9</kbd>
      </>
    );
  }
  /*
   * ONE chord gets keycaps. The rest are a quiet second line.
   *
   * The alternatives are not equals, and the EDITOR is what says so. `commit` writes exactly one
   * chord and `assignChord` replaces the whole array, so once a user rebinds anything every
   * alternative is gone. They exist only as aliases the defaults ship with. Drawing them as full
   * keycaps would promise a set this editor cannot hold.
   *
   * So the first chord is the shortcut, in keycaps, and anything else is one line of dim text
   * under it. Every row is at most two lines, which keeps the rhythm even.
   */
  const [primary, ...alternatives] = keys;
  return (
    <span className="flex flex-col items-end gap-0.5">
      <span className="flex items-center gap-1">
        {primary &&
          formatChordTokens(primary, isMac).map((token, ti) => (
            <kbd key={`${token}-${ti}`} className="kb-chip">
              {token}
            </kbd>
          ))}
      </span>
      {alternatives.length > 0 && (
        <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          also {alternatives.map((key) => formatChord(key, isMac)).join(' · ')}
        </span>
      )}
    </span>
  );
}

/**
 * The keys themselves. No box, no button, no affordance of its own: the whole row is the button.
 * An unbound command says so in words instead.
 */
function BindingCell({ row, isMac }: { row: HotkeyRow; isMac: boolean }): React.JSX.Element {
  if (row.keys.length === 0) {
    return (
      <span className="kb-binding--empty flex items-center gap-1.5">
        <MdEdit size={12} className="kb-binding-pencil" aria-hidden />
        Add shortcut
      </span>
    );
  }
  return (
    <span className="flex items-center">
      <KeyChips keys={row.keys} isMac={isMac} commandId={row.command.id} />
    </span>
  );
}

/**
 * The reset action, in a rail of its own. The rail is always there and always the same width.
 * The reset only exists on a customized row, so beside the keys it would push that row's keys
 * out of line with every other row's.
 */
function ResetSlot({
  customized,
  title,
  onReset
}: {
  customized: boolean;
  title: string;
  onReset: () => void;
}): React.JSX.Element | null {
  if (!customized) return null;
  return (
    <button
      type="button"
      className="kb-icon-btn"
      onClick={onReset}
      title="Reset to default"
      aria-label={`Reset ${title} to its default shortcut`}
    >
      <MdRefresh size={14} />
    </button>
  );
}

/**
 * What saving is about to change, stated in full. `assignChord` takes the chord off EVERY
 * overlapping editable command, not only the first, so the message names all of them. A command
 * left with no chord at all is a bigger event than a reassignment, so it is said separately.
 */
function ConflictNote({
  conflicts,
  reserved,
  label,
  replacedAlternatives
}: {
  conflicts: Command[];
  reserved: boolean;
  label: string;
  /** Chords this command currently answers to that saving will drop. */
  replacedAlternatives: string[];
}): React.JSX.Element | null {
  if (!conflicts.length && !replacedAlternatives.length) return null;
  const names = conflicts.map((c) => `“${c.title}”`).join(', ');
  return (
    <div className="kb-conflict px-2 pb-1.5 text-xs" style={{ color: 'var(--color-warning)' }}>
      {conflicts.length > 0 &&
        (reserved ? (
          <>
            <strong>{label}</strong> is used by {names}, which cannot be changed. Pick another
            shortcut.
          </>
        ) : (
          <>
            <strong>{label}</strong> is used by {names}. Saving takes it away, leaving{' '}
            {conflicts.length > 1 ? 'those commands' : 'that command'} without this shortcut.
          </>
        ))}
      {replacedAlternatives.length > 0 && (
        <div className={conflicts.length > 0 ? 'mt-1' : undefined}>
          This replaces every shortcut on this command, so {replacedAlternatives.join(' and ')}{' '}
          {replacedAlternatives.length > 1 ? 'stop' : 'stops'} working.
        </div>
      )}
    </div>
  );
}

/**
 * `size="sm"`, not `md`: two short columns, titles and keys, cannot fill a wide dialog, and the
 * gap makes the modal read as unlike the rest of the app. The alternatives stack, so the widest
 * cell is a single chord and the list fits a narrow dialog.
 */
export const HotkeysModalView = memo(function HotkeysModalView({
  controller
}: {
  controller: HotkeysModalController;
}): React.JSX.Element {
  const { id } = useModalSettings();
  const { closeModal } = useModals();
  const {
    groups,
    search,
    onSearchChange,
    recordingId,
    pendingChord,
    conflicts,
    reservedConflict,
    isMac,
    startRecording,
    capturePending,
    rearm,
    commit,
    cancelRecording,
    resetBinding,
    resetAll,
    customizedCount
  } = controller;

  return (
    <Modal title="Keyboard Shortcuts" size="sm">
      <div className="px-4 pt-4 pb-3 shrink-0">
        <SearchInput
          aria-label="Search shortcuts"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          onClear={() => onSearchChange('')}
          placeholder="Search shortcuts…"
        />
        {/* One sentence beats twenty icons. Nothing at rest said these rows were editable at all,
            and a hover affordance cannot teach someone who has not hovered yet. */}
        <p className="mt-2 text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
          Click a shortcut to change it.
        </p>
      </div>

      <ModalContent>
        {groups.length === 0 ? (
          <div
            className="py-12 text-center text-xs"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            No shortcuts match “{search}”.
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.category}>
              <div
                className="text-10 font-mono uppercase mb-1.5 px-1"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                {group.category}
              </div>
              {/* The stripes give a long two-column list something to track along. There is no category
              card: it would make the group read as a settings panel. */}
              <div>
                {group.rows.map((row, i) => {
                  const recording = recordingId === row.command.id;
                  const striped = i % 2 === 1;
                  /*
                   * The whole row is the button. `Reset to default` is a sibling, not a child (a
                   * button inside a button is invalid). While recording, the row is not a button:
                   * the capture field owns the keyboard.
                   */
                  const rowBody = (
                    <div className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] items-center gap-x-2 min-h-[26px] w-full">
                      <span
                        /* `py-1` keeps the title on the same baseline as the first chord of a
                           two-line cell, now that the row top-aligns rather than centres. */
                        className="text-sm truncate text-left"
                        style={{ color: 'var(--color-foreground)' }}
                        title={row.command.description}
                      >
                        {row.command.title}
                      </span>
                      <div className="flex items-center min-w-0 justify-end">
                        {recording ? (
                          <KeyCaptureField
                            pendingChord={pendingChord}
                            conflicts={conflicts}
                            reserved={!!reservedConflict}
                            isMac={isMac}
                            onCapture={capturePending}
                            onRecordAgain={rearm}
                            onCommit={commit}
                            onCancel={cancelRecording}
                          />
                        ) : (
                          <BindingCell row={row} isMac={isMac} />
                        )}
                      </div>
                    </div>
                  );
                  const clickable = row.editable && !recording;
                  return (
                    <div
                      key={row.command.id}
                      className={`kb-row${clickable ? ' kb-row--editable' : ''}`}
                      style={{
                        backgroundColor: striped
                          ? 'var(--color-background-tertiary)'
                          : 'var(--color-background-secondary)',
                        borderTop: i > 0 ? '1px solid var(--color-border)' : undefined
                      }}
                    >
                      <div className="flex items-start gap-1 px-2 py-1.5">
                        {clickable ? (
                          <button
                            type="button"
                            onClick={() => startRecording(row.command.id)}
                            className="kb-row-main flex-1 min-w-0"
                            aria-label={
                              row.keys.length === 0
                                ? `Add shortcut for ${row.command.title}`
                                : `Change shortcut for ${row.command.title}`
                            }
                          >
                            {rowBody}
                          </button>
                        ) : (
                          <div className="flex-1 min-w-0">{rowBody}</div>
                        )}
                        {!recording && (
                          <ResetSlot
                            customized={row.customized}
                            title={row.command.title}
                            onReset={() => resetBinding(row.command.id)}
                          />
                        )}
                      </div>
                      {recording && pendingChord && (
                        <ConflictNote
                          conflicts={conflicts}
                          reserved={!!reservedConflict}
                          label={formatChord(pendingChord, isMac)}
                          /* Saving writes ONE chord, so a command that answered to SEVERAL loses the rest, and only
                          then is there anything to warn about. On a command with a single binding
                          the warning would
                          only restate the edit. The chord being recorded is excluded either way: it
                          is what the
                          command is about to become, not something it loses. */
                          replacedAlternatives={
                            row.keys.length > 1
                              ? row.keys
                                  .filter((k) => k !== chordToString(pendingChord))
                                  .map((k) => formatChord(k, isMac))
                              : []
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </ModalContent>

      <ModalFooter
        onCancel={() => closeModal(id)}
        cancelLabel="Close"
        leftContent={
          <Button
            variant="secondary"
            size="sm"
            onClick={resetAll}
            disabled={customizedCount === 0}
            /* The ellipsis is the convention for "this asks first", and the disabled state says
               there is nothing to restore rather than letting the click do nothing. */
            title={
              customizedCount === 0
                ? 'No shortcuts have been changed'
                : 'Restore every shortcut to its default'
            }
          >
            <MdRefresh className="inline mr-1" size={14} />
            Restore defaults…
          </Button>
        }
      />
    </Modal>
  );
});
