import {
  ALWAYS_STORED,
  type RememberPasswords
} from '@renderer/platform/secretsFallback/passwordStorage';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';

/** What each choice does, said under the control. */
const HELP: Record<RememberPasswords, string> = {
  session: 'A database password is asked for again after you quit.',
  stored: "A database password is saved, encrypted with a key in Monghoul's own data."
};

/**
 * The Security section's choice on a device with no credential store: where a typed database
 * password goes. The drawer shows it only there.
 */
export function RememberPasswordsRow({
  value,
  onChange
}: {
  value: RememberPasswords;
  onChange: (choice: RememberPasswords) => void;
}) {
  return (
    <div className="mt-2.5" data-testid="settings-remember-passwords">
      <div className="text-11 mb-1" style={{ color: 'var(--color-foreground)' }}>
        Remember passwords
      </div>
      <SegmentedGroup
        options={[
          { key: 'session', label: 'For this session only' },
          { key: 'stored', label: 'With reduced protection' }
        ]}
        value={value}
        onChange={onChange}
        size="sm"
        // Separate boxes that flow onto a second line when the drawer is narrow.
        layout="wrapped"
        ariaLabel="Remember passwords"
        testIdPrefix="remember-passwords"
      />
      <div className="text-10 mt-1" style={{ color: 'var(--color-foreground-secondary)' }}>
        {HELP[value]} {ALWAYS_STORED}
      </div>
    </div>
  );
}
