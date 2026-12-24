use log::{info, warn};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Listener, Manager, RunEvent};

mod autofill;
mod bookmarks;
mod dialog_grant;
mod locked;
mod mas;
mod msix;
mod secret_key;
mod sidecar;
mod startup;

use sidecar::{
    ServerPort, ServerProcess, ServerToken, SidecarExitGuard, kill_sidecar, spawn_sidecar,
};
use startup::{StartupState, StartupStatus};

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_handshake;
#[cfg(test)]
mod tests_mas;

/// How often the log directory is swept to put 0600 back on a file rotation has replaced.
///
/// 30 seconds is the window a rotated file spends readable by another local account that has
/// already got into the directory — which the 0700 on the directory is what prevents — and by a
/// copy taken in those seconds. Short enough to make that a corner, long enough that the steady
/// state is one `read_dir` of a handful of files twice a minute.
///
/// Windows has no mode to set, so nothing there reads this.
#[cfg_attr(not(unix), allow(dead_code))]
const LOG_SWEEP_INTERVAL: Duration = Duration::from_secs(30);

/// Generate a stable device fingerprint from the OS-level machine ID.
///
/// Uses the machine-uid crate, which reads:
///   - macOS: IOPlatformUUID (hardware UUID, survives OS reinstalls)
///   - Linux: /etc/machine-id
///   - Windows: MachineGuid from registry
///
/// Returns a 32-char hex SHA-256 hash, or `None` when the id cannot be read.
fn get_device_fingerprint() -> Option<String> {
    fingerprint_from_lookup(machine_uid::get().map_err(|e| e.to_string()))
}

/// The fingerprint for one machine-id lookup. A failed lookup, or an id that is only white space,
/// has none: hashing a placeholder gave every such machine one shared identity. The id is hashed
/// as it was read, so a machine whose lookup works keeps its fingerprint.
fn fingerprint_from_lookup(lookup: Result<String, String>) -> Option<String> {
    let machine_id = lookup.ok().filter(|id| !id.trim().is_empty())?;
    Some(fingerprint_from_machine_id(&machine_id))
}

/// The derivation half, split from the OS read so it can be asserted.
///
/// SHA-256 of the machine id, first 32 hex characters. Telemetry identifies the device by it, so
/// the mapping is a compatibility surface rather than an implementation detail: change it and
/// every device looks like a new one.
fn fingerprint_from_machine_id(machine_id: &str) -> String {
    let hash = Sha256::digest(machine_id.as_bytes());
    // sha2 0.11 (digest 0.11) returns a hybrid-array `Array` that does not implement LowerHex,
    // so hex-encode the bytes by hand. The output is what `{:x}` gives.
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    hex[..32].to_string()
}

/// The `-dev` sibling of the app data directory, for a debug build.
///
/// There is one bundle identifier, so without this `bun run dev` and an installed release share
/// the store (`monghoul-v2.db`), and they differ in every way that matters:
///
/// - The keys: a debug build uses `.secret-key-dev`, a release the OS keychain, with no fallback
///   between them (`secret_key::get_or_create_secret_key`), so whichever ran second hits the
///   `mismatch` state.
/// - The schemas: the sidecar applies pending migration stages at startup (`migrationStages.ts`),
///   so a branch's new stage would run on the real store and the installed build would stop on it.
/// - The contents: test connections and scratch tabs would land in the real workspace.
///
/// This one path is what the sidecar receives as `MONGHOUL_DATA_DIR`, what gets the owner-only
/// chmod and where the dev key lives, so suffixing it covers all three. The host's log directory
/// stays shared: the log plugin resolves it before this runs.
fn dev_data_dir(dir: &Path) -> PathBuf {
    match dir.file_name() {
        Some(name) => dir.with_file_name(format!("{}-dev", name.to_string_lossy())),
        // No final component to suffix, which a resolved app data dir always has. Nesting is the
        // safe answer: it is still this app's own directory, and it is still not the shared one.
        None => dir.join("monghoul-dev"),
    }
}

/// Owner-only permissions on the host's own log directory, which the sidecar cannot reach: Tauri's
/// `LogDir` resolves through the bundle identifier (`~/Library/Logs/com.monghoul.app` on macOS),
/// while the sidecar's `paths.ts` uses the app name. An earlier version's `sidecar.log` here can
/// still hold secrets it logged in clear; this does not erase them, it stops other local accounts
/// reading them.
///
/// The 0700 on the directory is the durable control; the file mode protects a copy. The log plugin
/// opens a new file every `DEFAULT_MAX_FILE_SIZE` (40 KB) with the umask default, so
/// `spawn_log_sweep` re-applies the mode every `LOG_SWEEP_INTERVAL`. Windows has no mode and
/// inherits the profile ACL. Every failure is a warning, never a reason to refuse to start.
fn restrict_log_dir(app: &AppHandle) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let Ok(dir) = app.path().app_log_dir() else {
            warn!("Could not resolve the log directory to restrict it");
            return;
        };
        if !dir.exists() {
            return;
        }
        if let Err(e) = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)) {
            warn!("Could not restrict the log directory: {e}");
        }
        // The log files themselves, which are the things with the history in them. This first
        // pass reports what it could not do; the sweep that follows it is deliberately quieter.
        if let Err(e) = sweep_log_files(&dir) {
            warn!("Could not restrict the log files: {e}");
        }
    }
    #[cfg(not(unix))]
    let _ = app;
}

/// Whether a directory entry is one of the log files this app is responsible for.
///
/// Every `.log` file, not one name. A rotated `sidecar_<date>.log` holds the same history, and so
/// does the `Monghoul.log` that older builds wrote beside it. Only the unix sweep calls it, but
/// `tests.rs` asserts on it on every platform, so it takes the allow rather than a `#[cfg(unix)]`
/// that would take the test with it.
#[cfg_attr(not(unix), allow(dead_code))]
fn is_log_file(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "log")
}

/// Apply 0600 to every log file in `dir`. Returns the first read error, never a chmod one.
///
/// A file whose mode is already 0600 is skipped, so the steady state costs one `read_dir` and a
/// `metadata` call per file and writes nothing. That matters because this runs on a timer.
#[cfg(unix)]
fn sweep_log_files(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    for entry in std::fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        // A regular file only. 0600 on a directory is 0600 on a directory — nothing could enter
        // it — and `is_log_file` reads a name, which a directory can have too.
        let is_file = entry.file_type().is_ok_and(|kind| kind.is_file());
        if !is_file || !is_log_file(&path) {
            continue;
        }
        let already_restricted = entry
            .metadata()
            .is_ok_and(|meta| meta.permissions().mode() & 0o777 == 0o600);
        if already_restricted {
            continue;
        }
        if let Err(e) = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)) {
            warn!("Could not restrict a log file: {e}");
        }
    }
    Ok(())
}

/// Re-apply the log-file modes on an interval, because rotation keeps undoing them.
///
/// `tauri_plugin_log` gives no rotation hook, and the mode it creates a file with is the process
/// umask's, so the only way to hold 0600 is to keep putting it back. A process umask of 0o077
/// would reach EVERY file the host and the sidecar create, a user's exported CSV included, and
/// that is a bigger behaviour change than a log mode is worth.
///
/// The thread is detached and never joined; it ends with the process. It logs nothing on a
/// success and, unlike the `setup` pass, warns at most once per run about a directory it cannot
/// read — a loop that cannot do its job must not write the same line every 30 seconds into the
/// file it is trying to protect.
#[cfg(unix)]
fn spawn_log_sweep(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};

    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    std::thread::spawn(move || {
        static WARNED: AtomicBool = AtomicBool::new(false);
        loop {
            std::thread::sleep(LOG_SWEEP_INTERVAL);
            if let Err(e) = sweep_log_files(&dir)
                && !WARNED.swap(true, Ordering::Relaxed)
            {
                warn!("Could not read the log directory to restrict its files: {e}");
            }
        }
    });
}

#[cfg(not(unix))]
fn spawn_log_sweep(app: &AppHandle) {
    // Windows has no mode to set; the profile ACL already restricts the directory.
    let _ = app;
}

/// A deep-link payload with its query string removed.
///
/// A `monghoul://activate-license?license_key=...` link from an earlier version carries a secret
/// in its query, and such a link can still arrive. The scheme and the action are what a log needs;
/// the parameters can be a secret. Everything from the first `?` goes, which also covers a payload
/// that arrives as a JSON array rather than a bare string.
fn redact_deep_link(payload: &str) -> String {
    match payload.find('?') {
        Some(index) => format!("{}?<redacted>", &payload[..index]),
        None => payload.to_string(),
    }
}

/// Adds the app's own updater, except in a build without `self-update` (the Mac App Store one,
/// see `mas.rs`).
fn with_self_update<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(feature = "self-update")]
    return builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(feature = "self-update"))]
    builder
}

/// Adds the single-instance plugin, except in the Mac App Store build. There the sandbox refuses
/// the plugin's socket in `/tmp`, so it could only log the refusal and launch a second copy, and
/// it is not needed: LaunchServices keeps one copy of a macOS app and sends a deep link to it as
/// an Apple Event, which the deep-link plugin handles.
fn with_single_instance<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(feature = "mas")]
    return builder;
    #[cfg(not(feature = "mas"))]
    builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        // A second launch, a `monghoul://` link among them, only brings the running window to
        // the front. No link carries an action the app performs.
        info!(target: "deep-link", "Single instance callback: {} args", argv.len());
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_focus();
        }
    }))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The Microsoft Store package keeps its data in its own folder (`msix::package_data_dir`).
    // First, before Tauri starts a thread, because it sets an environment variable.
    let package_dir = msix::package_data_dir();
    if let Some(dir) = &package_dir {
        msix::use_package_webview_profile(dir);
    }
    // The host's `sidecar.log`: in the package's folder inside the package, else the log dir.
    let log_file_kind = match &package_dir {
        Some(dir) => tauri_plugin_log::TargetKind::Folder {
            path: msix::log_dir(dir),
            file_name: Some("sidecar".into()),
        },
        None => tauri_plugin_log::TargetKind::LogDir {
            file_name: Some("sidecar".into()),
        },
    };

    let app = with_single_instance(with_self_update(tauri::Builder::default()))
        // `targets` REPLACES the default list; `target` appends to it. The default is
        // `[Stdout, LogDir { file_name: None }]`, and `LogDir { None }` writes `<product>.log`,
        // so appending would write every line twice: to `Monghoul.log` and to `sidecar.log`.
        .plugin(tauri_plugin_log::Builder::new()
            .targets([
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                tauri_plugin_log::Target::new(log_file_kind)
            ])
            .build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_deep_link::init())
        // No list of past entries under a text field, in every webview (`autofill.rs`).
        .plugin(autofill::init())
        .manage(ServerPort(Arc::new(Mutex::new(None))))
        .manage(ServerToken(Arc::new(Mutex::new(None))))
        .manage(ServerProcess(Arc::new(Mutex::new(None))))
        // The host secret, which the sidecar sends in SERVER_READY.
        .manage(dialog_grant::HostSecret(Arc::new(Mutex::new(None))))
        .manage(StartupState(Arc::new(Mutex::new(StartupStatus::default()))))
        .invoke_handler(tauri::generate_handler![
            sidecar::get_server_port,
            sidecar::get_server_token,
            startup::get_startup_state,
            dialog_grant::dialog_open,
            dialog_grant::dialog_open_path,
            dialog_grant::dialog_save,
            dialog_grant::dialog_directory,
            dialog_grant::dialog_folder_access,
            startup::open_data_folder
        ])
        .setup(|app| {
            // Register deep link protocol on Windows. The Store package declares the scheme in its
            // manifest instead, because a packaged app's HKCU writes are virtualized.
            #[cfg(target_os = "windows")]
            if !msix::in_package() {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register("monghoul") {
                    warn!(target: "deep-link", "Failed to register deep link protocol: {e}");
                } else {
                    info!(target: "deep-link", "Registered monghoul:// protocol");
                }
            }

            // A deep link that reaches the running app (macOS and Linux) is logged without its
            // parameters and does nothing else.
            app.listen("deep-link://new-url", |event: tauri::Event| {
                info!(target: "deep-link", "Deep link event: {}", redact_deep_link(event.payload()));
            });

            // Before the sidecar, because an earlier version's logs in this directory can hold a
            // secret in clear.
            restrict_log_dir(app.handle());
            // And again every 30 seconds, because a rotation creates the replacement file with
            // the umask default and there is no hook to catch it. See `spawn_log_sweep`.
            spawn_log_sweep(app.handle());

            // Before the sidecar, which reads the saved paths that the bookmarks open (the Mac App
            // Store build; a no-op in every other build).
            bookmarks::restore(app.handle());
            spawn_sidecar(app.handle());
            // Stops the sidecar when an update exits the app without a `RunEvent::Exit`. See
            // `SidecarExitGuard`.
            let exit_handle = app.handle().clone();
            app.resources_table().add(SidecarExitGuard(move || {
                kill_sidecar(&exit_handle.state::<ServerProcess>());
            }));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Monghoul");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let process_state = app_handle.state::<ServerProcess>();
            kill_sidecar(&process_state);
        }
    });
}
