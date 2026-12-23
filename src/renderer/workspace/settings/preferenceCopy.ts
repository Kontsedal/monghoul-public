/**
 * The app preferences, named and explained once for the two screens that offer them (first run and
 * the settings drawer). One label each, not a long and a short one: first run's columns are about
 * 360px and the longest label sets at about 130px in `text-10`, so a second spelling would only
 * invite drift.
 */
import type { SecretsProtection } from '@renderer/features/appMenuDrawer/appMenuDrawer.types';

export interface PreferenceCopy {
  label: string;
  /** Shown as a `Checkbox` description in the drawer and inside an `InfoTip` on first run. */
  description: string;
}

export const PREFERENCE_COPY = {
  telemetry: {
    label: 'Anonymous usage analytics',
    description:
      'Help improve Monghoul by sending anonymous feature usage data. No queries, credentials, or personal information are ever collected.'
  },
  tips: {
    label: 'Show contextual tips',
    description: 'Display one-time hints about hidden features as you discover them.'
  },
  mongodbSection: {
    label: 'MongoDB',
    description: 'These apply only to MongoDB connections.'
  },
  scanOffers: {
    label: 'Offer to scan databases',
    description:
      'When you open a database that was never mapped, offer to scan it so query results link to the documents they reference. The offer is a tip, so it needs contextual tips on.'
  },
  autoUpdate: {
    label: 'Automatic updates',
    description: 'Check for new versions on startup and offer to install them.'
  },
  autoSchema: {
    label: 'Auto schema analysis',
    description:
      'Analyze the schemas of the collections a query uses, in the background, and re-analyze one that is a day old or has changed. Connections can override this. You can always analyze from the editor or the Schema modal.'
  },
  schemaSampleSize: {
    label: 'Schema sample size',
    description:
      'Rows or documents each schema analysis reads, on MongoDB and SQL. When you analyze by hand it reads at least 100, and the Schema window can pick another size for one run.'
  }
} as const satisfies Record<string, PreferenceCopy>;

/** The sample sizes the schema analyser offers, in one place for the two Selects that offer them. */
export const SCHEMA_SAMPLE_SIZES = [50, 100, 500] as const;

export const SCHEMA_SAMPLE_OPTIONS = SCHEMA_SAMPLE_SIZES.map((n) => ({
  value: String(n),
  label: String(n)
}));

/**
 * What the settings drawer says about the key protecting the stored credentials.
 *
 * Written out per state rather than assembled from fragments, because every one of them is the
 * kind of sentence that has to be exact. "Encrypted" alone would be true in all of them and would
 * tell the user nothing: what differs is whether the key is somewhere a copy of the database does
 * not reach, and — for the three unhappy ones — what the user can actually do next. `unreadable`
 * cannot save a new credential and `foreign` can, so one asks for the keychain back and the other
 * asks for the password once.
 */
export const SECRETS_PROTECTION_COPY: Record<SecretsProtection, PreferenceCopy> = {
  keychain: {
    label: 'Credentials are protected by your system keychain',
    description:
      'The key that encrypts your saved passwords is held by your operating system, not in the app database. A copy of the database alone cannot be read.'
  },
  device: {
    label: 'Credentials are stored with reduced protection',
    description:
      'No system keychain is holding the encryption key, so a copy of this device\u2019s app data may be enough to read the saved passwords.'
  },
  unswept: {
    label: 'Credentials are stored with reduced protection',
    description:
      'Some saved passwords are not yet under your system keychain\u2019s key because an upgrade step failed. Restart Monghoul to try again; its log names the cause.'
  },
  partial: {
    label: 'Some saved credentials cannot be read',
    description:
      'Your system keychain holds the key and it opens most of what is stored here. The rest were written under a different key, or their stored form is damaged. They have been left untouched, so a key that comes back can still read them.'
  },
  unreadable: {
    label: 'Saved credentials cannot be read on this device',
    description:
      'No encryption key reached Monghoul this launch, so the stored passwords cannot be read and new ones cannot be saved. They have been left untouched. Restart with your system keychain available to get them back.'
  },
  foreign: {
    label: 'Saved credentials were encrypted with a different key',
    description:
      'This device has a working key, so new passwords save normally. The older ones were written under a key it no longer has, either because the database came from another machine or because the keychain entry was replaced. Enter each one once and it is saved under the current key.'
  },
  unknown: {
    label: 'Checking how credentials are protected',
    description: ''
  }
};
