//! The root key that protects the secrets in the store (`monghoul-v2.db`; `monghoul.db` in v1).
//!
//! The sidecar encrypts connection passwords, SSH passwords, Atlas keys and the MCP token with it.
//! The key lives in the OS keychain, and this module is the only thing that talks to it. The
//! legacy key derives from `ui_state.device_id`, in the same database file, so a copy of the file
//! carries the means to read it.
//!
//! The host owns this because the sidecar is a compiled Bun binary with no native bindings, and the
//! host already has an OS identity and passes the sidecar its environment.
//!
//! Failure is normal and never fatal: no Secret Service, a locked keychain or a changed macOS
//! signature returns `None`, and the sidecar runs on the legacy key and tells the user.

use base64::Engine as _;
use log::{info, warn};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

const SERVICE: &str = "monghoul";
/// The keychain account of the key. The Mac App Store build keeps its own: it imports nothing from
/// the website build, and the website build's entry belongs to another signature, so reading it
/// would make macOS ask the user, and a "Deny" would leave the new store on the legacy key.
#[cfg(not(feature = "mas"))]
pub(crate) const ACCOUNT: &str = "db-secret-key";
#[cfg(feature = "mas")]
pub(crate) const ACCOUNT: &str = "db-secret-key-macappstore";
/// Names which credential store to use. See `keyring_target`.
const ENV_KEYRING: &str = "MONGHOUL_KEYRING";
const KEY_BYTES: usize = 32;
/// How long to wait for the credential store before starting with reduced protection.
///
/// A keychain read can block for ever, and this runs inside Tauri's `setup`, before the window
/// exists. On Ubuntu 24.04 with no default Secret Service collection, gnome-keyring raises a GUI
/// unlock prompt and the read waits for an answer, so an unanswered prompt would hang the app with
/// no window and nothing in the log. Thirty seconds leaves time to answer a prompt that is
/// expected (a locked keyring), while a stuck store costs a delay rather than the start.
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(30);
/// The development key file, used only by debug builds. See `read_or_create_dev_key`.
const DEV_KEY_FILE: &str = ".secret-key-dev";

/// Where a key came from. The sidecar cannot tell these apart from the bytes, and the UI must not
/// claim keychain protection for a key from anywhere else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    Keychain,
    DevFile,
}

impl KeySource {
    pub fn as_str(self) -> &'static str {
        match self {
            KeySource::Keychain => "keychain",
            KeySource::DevFile => "devfile",
        }
    }
}

/// The first 32 hex characters of SHA-256 over the key. Safe to log; identifies the key without
/// revealing it.
///
/// It hashes the DECODED 32 bytes, not the base64 text, because the sidecar derives the same value
/// (`platform/secrets/secretKey.ts`, `fingerprintOf`) and stores it in `ui_state.secret_key_id`. A hash of
/// the text would not match the number the database holds, and this log line exists to triage a
/// key mismatch.
///
/// A value that does not decode has no fingerprint. Callers only ever hold a validated key.
pub fn fingerprint(key_b64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(key_b64)
        .ok()?;
    let hash = Sha256::digest(&bytes);
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    Some(hex[..32].to_string())
}

fn generate_key() -> Option<String> {
    let mut bytes = [0u8; KEY_BYTES];
    getrandom::fill(&mut bytes).ok()?;
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn is_valid(key_b64: &str) -> bool {
    base64::engine::general_purpose::STANDARD
        .decode(key_b64)
        .map(|b| b.len() == KEY_BYTES)
        .unwrap_or(false)
}

/// Which credential store to use, from `MONGHOUL_KEYRING`. `None` means the platform default.
///
/// A Linux Secret Service can run and still refuse every read: the `keyring` crate addresses the
/// default collection, and a session may have none (measured on Ubuntu 24.04: `no result found`).
/// `MONGHOUL_KEYRING=login` points at a collection that exists, like VS Code's `--password-store`.
///
/// Once set, keep it set: the key is written to the named collection, so unsetting the variable
/// looks like a lost keychain entry, a new key is created, and every stored credential must be
/// entered again. Blank or whitespace counts as unset.
pub fn keyring_target(raw: Option<&str>) -> Option<&str> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// True when the store is reachable but would not give access, as opposed to simply having no
/// entry yet. On Linux this is the missing-collection case above, and it is the one failure worth
/// a different sentence.
fn is_store_unusable(err: &keyring::Error) -> bool {
    matches!(err, keyring::Error::NoStorageAccess(_))
}

fn warn_store_unusable(err: &keyring::Error) {
    warn!("The credential store is present but refused access: {err}");
    warn!(
        "On Linux this usually means a Secret Service with no unlocked default collection. Unlock your login keyring, or set {ENV_KEYRING} to name a collection that exists, for example {ENV_KEYRING}=login."
    );
}

/// Run `f` on another thread and give up after `timeout`.
///
/// The thread is deliberately abandoned rather than cancelled: it is blocked inside a D-Bus call
/// that has no cancellation, and a leaked thread waiting on a prompt costs one stack. The
/// alternative is the whole application waiting on it.
pub fn with_timeout<T: Send + 'static>(
    timeout: Duration,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        // A send error means the receiver gave up first, which is exactly the timeout case.
        let _ = tx.send(f());
    });
    rx.recv_timeout(timeout).ok()
}

/// The keychain read, bounded. See `KEYCHAIN_TIMEOUT`.
fn read_keychain_key_bounded() -> Option<String> {
    match with_timeout(KEYCHAIN_TIMEOUT, read_or_create_keychain_key) {
        Some(key) => key,
        None => {
            warn!(
                "The credential store did not answer within {} seconds; starting with reduced protection",
                KEYCHAIN_TIMEOUT.as_secs()
            );
            warn!(
                "On Linux this usually means an unanswered keyring unlock prompt. Unlock your login keyring, or set {ENV_KEYRING} to name a collection that exists."
            );
            None
        }
    }
}

/// Read the key from the OS keychain, creating one on first run.
///
/// `None` on every error. The caller logs and carries on without a key.
fn read_or_create_keychain_key() -> Option<String> {
    let raw = std::env::var(ENV_KEYRING).ok();
    let target = keyring_target(raw.as_deref());
    if let Some(name) = target {
        info!("Using the credential store named by {ENV_KEYRING}: {name}");
    }

    let opened = match target {
        Some(name) => keyring::Entry::new_with_target(name, SERVICE, ACCOUNT),
        None => keyring::Entry::new(SERVICE, ACCOUNT),
    };
    let entry = match opened {
        Ok(entry) => entry,
        Err(err) => {
            if is_store_unusable(&err) {
                warn_store_unusable(&err);
            } else {
                warn!("Could not open the keychain entry: {err}");
            }
            return None;
        }
    };

    match entry.get_password() {
        Ok(existing) if is_valid(&existing) => return Some(existing),
        Ok(_) => {
            // A stored value that is not a 32-byte key cannot be used and must not be replaced:
            // overwriting it would destroy the key every stored secret was written under.
            warn!("The keychain entry does not hold a 32-byte key; refusing to replace it");
            return None;
        }
        Err(keyring::Error::NoEntry) => {}
        Err(err) => {
            if is_store_unusable(&err) {
                warn_store_unusable(&err);
            } else {
                warn!("Could not read the keychain entry: {err}");
            }
            return None;
        }
    }

    let key = generate_key()?;
    entry
        .set_password(&key)
        .map_err(|e| warn!("Could not write the keychain entry: {e}"))
        .ok()?;
    info!("Created a new secrets root key in the OS keychain");
    Some(key)
}

/// The debug-build key: a per-profile random key in a 0600 file beside the database.
///
/// A debug build is ad-hoc signed and its signature changes on every rebuild, so macOS treats each
/// one as a different application and re-prompts or refuses. That would drop a developer's
/// database into the degraded state and keep it there. A file avoids the prompt.
///
/// It is random PER PROFILE and never a constant. A key compiled into the source would sit in the
/// repository next to the database it protects, which is the weakness the keychain key removes.
fn read_or_create_dev_key(data_dir: &Path) -> Option<String> {
    let path = data_dir.join(DEV_KEY_FILE);

    match fs::read_to_string(&path) {
        Ok(existing) => {
            let trimmed = existing.trim().to_string();
            if is_valid(&trimmed) {
                // Repair the mode on every read, not only at creation. A file written before this
                // ran, or copied in, keeps whatever mode it had.
                restrict_dev_key(&path);
                return Some(trimmed);
            }
            // Present but not a key. Same policy as the keychain entry: do NOT replace it.
            // Overwriting would mint a new key and strand every secret the old one wrote, which
            // on a developer machine is the whole test database.
            warn!("{DEV_KEY_FILE} does not hold a 32-byte key; refusing to replace it");
            return None;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            // Unreadable is not the same as absent. A permissions problem or a transient error
            // must not cause the existing key to be overwritten.
            warn!("Could not read {DEV_KEY_FILE}: {e}");
            return None;
        }
    }

    let key = generate_key()?;
    fs::write(&path, &key)
        .map_err(|e| warn!("Could not write the development key file: {e}"))
        .ok()?;
    restrict_dev_key(&path);

    warn!("Using a development secrets key from {DEV_KEY_FILE}, not the OS keychain");
    Some(key)
}

/// `0600` on the development key file. A failure is reported rather than ignored: the file holds
/// the key to the developer's whole test database.
fn restrict_dev_key(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
            warn!("Could not restrict {DEV_KEY_FILE}: {e}");
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// The root key for this launch, and where it came from.
///
/// Debug builds take the file; release builds take the keychain. Nothing falls back from one to
/// the other: a release build that cannot reach the keychain must report reduced protection rather
/// than quietly write a key to disk beside the data it protects.
pub fn get_or_create_secret_key(data_dir: &Path) -> Option<(String, KeySource)> {
    let key = if cfg!(debug_assertions) {
        read_or_create_dev_key(data_dir).map(|k| (k, KeySource::DevFile))
    } else {
        read_keychain_key_bounded().map(|k| (k, KeySource::Keychain))
    };

    match &key {
        Some((k, source)) => info!(
            "Secrets root key ready (source: {}, fingerprint: {})",
            source.as_str(),
            fingerprint(k).unwrap_or_else(|| "unknown".to_string())
        ),
        None => warn!("No secrets root key: stored credentials keep the weaker device key"),
    }

    key
}
