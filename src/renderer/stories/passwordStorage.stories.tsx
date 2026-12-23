/**
 * Passwords on a device with no credential store: the question at the first stored password,
 * the Settings choice in both modes, its delete question, and the Security section on a device
 * that has a keychain.
 */

import {
  deletePasswordsQuestion,
  passwordQuestion
} from '@renderer/platform/secretsFallback/passwordStorage';
import type { Meta, StoryObj } from '@storybook/react';
import { click, confirm, drawer, wait } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Password storage', ...fullscreen };
export default meta;

/** The status of a Linux desktop with no Secret Service. */
const noStore = (fallback: 'ask' | 'session' | 'stored', storedPasswords: number) => ({
  'system.getSecretsStatus': {
    state: 'legacy' as const,
    source: 'none' as const,
    unreadableSecrets: 0,
    pendingSecrets: 0,
    migratedAt: null,
    fallback,
    storedPasswords
  }
});

/** The question at the first save of a password, as the connection form raises it. */
export const FirstSaveQuestion: StoryObj = scene({
  world: noStore('ask', 0),
  // The app passes the handler of the second button; the question draws it only with one.
  steps: [confirm({ ...passwordQuestion('the Secret Service'), onTertiary: () => {} })]
});

/** Settings, Security: passwords kept for the session, the default. */
export const SettingsSessionOnly: StoryObj = scene({
  world: noStore('session', 0),
  steps: [drawer('app-menu'), wait(200)]
});

/** Settings, Security: passwords stored with reduced protection. */
export const SettingsReducedProtection: StoryObj = scene({
  world: noStore('stored', 3),
  steps: [drawer('app-menu'), wait(200)]
});

/** A switch to the session with three stored passwords asks before it deletes them. */
export const SettingsDeleteQuestion: StoryObj = scene({
  world: noStore('stored', 3),
  steps: [
    drawer('app-menu'),
    click('[data-testid="remember-passwords-session"] + label'),
    wait(200)
  ]
});

/** The same question, drawn alone. */
export const DeleteQuestion: StoryObj = scene({
  world: noStore('stored', 3),
  steps: [confirm({ ...deletePasswordsQuestion(3), onTertiary: () => {} })]
});

/** A device with a keychain: the Security section has no choice to make. */
export const SettingsWithKeychain: StoryObj = scene({
  steps: [drawer('app-menu'), wait(200)]
});
