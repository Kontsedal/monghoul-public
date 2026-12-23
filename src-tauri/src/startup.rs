//! What the renderer needs to know about the sidecar before `SERVER_READY`: the `STORE_MIGRATING`
//! line before each slow startup step (the renderer then waits up to 10 minutes, not 20 seconds)
//! and `STARTUP_FAILED` (a stable code, a safe message, the backup to restore, the data folder).
//! The host keeps the latest of each in `StartupState` for a webview that starts later
//! (`get_startup_state`) and emits each as it arrives. A stdout that closes before `SERVER_READY`
//! with no failure line gets `SIDECAR_EXITED`, so the renderer stops waiting at once.

use crate::locked::locked;
use log::{error, info, warn};
use serde::Serialize;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// The code the host gives a sidecar that exited, or never started, with no `STARTUP_FAILED`.
pub(crate) const SIDECAR_EXITED: &str = "SIDECAR_EXITED";

/// The code a webview that starts after the sidecar died reads: it was ready, then it exited.
pub(crate) const SIDECAR_STOPPED: &str = "SIDECAR_STOPPED";

/// The phases a `STORE_MIGRATING` line may name; any other value is not a host line.
const PHASES: [&str; 4] = ["copy", "backup", "stage", "vacuum"];

/// One `STORE_MIGRATING` line: the slow step that starts now.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreMigrating {
    pub phase: String,
    pub stage: Option<String>,
    pub backup_file: Option<String>,
}

/// One `STARTUP_FAILED` line, or the host's own `SIDECAR_EXITED`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupFailure {
    pub code: String,
    pub message: Option<String>,
    pub backup_file: Option<String>,
    pub app_version: Option<String>,
    pub data_dir: Option<String>,
}

impl StartupFailure {
    /// A sidecar that exited, or could not start, without a line of its own.
    pub(crate) fn exited(data_dir: Option<String>) -> Self {
        StartupFailure {
            code: SIDECAR_EXITED.to_string(),
            message: None,
            backup_file: None,
            app_version: None,
            data_dir,
        }
    }
}

/// What `get_startup_state` answers: the latest migration line, the failure, if any, and the
/// data folder the host gave the sidecar, which the failure screen shows and opens.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupStatus {
    pub migrating: Option<StoreMigrating>,
    pub failure: Option<StartupFailure>,
    pub data_dir: Option<String>,
}

/// Shared startup status, written by `spawn_sidecar` and its stdout thread, read by the commands.
pub(crate) struct StartupState(pub Arc<Mutex<StartupStatus>>);

fn text(val: &Value, key: &str) -> Option<String> {
    val.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

/// The line as JSON with this `type`, or `None` for every other line (the log, mostly).
fn typed(line: &str, kind: &str) -> Option<Value> {
    // Cheap first: the log shares the pipe, so most lines are not host lines.
    if !line.contains(kind) {
        return None;
    }
    let val = serde_json::from_str::<Value>(line).ok()?;
    (val.get("type").and_then(|t| t.as_str()) == Some(kind)).then_some(val)
}

/// Parse a `STORE_MIGRATING` line. A line with no known `phase` is not one.
pub(crate) fn parse_store_migrating(line: &str) -> Option<StoreMigrating> {
    let val = typed(line, "STORE_MIGRATING")?;
    let phase = text(&val, "phase").filter(|p| PHASES.contains(&p.as_str()))?;
    Some(StoreMigrating {
        phase,
        stage: text(&val, "stage"),
        backup_file: text(&val, "backupFile"),
    })
}

/// Parse a `STARTUP_FAILED` line. A line with no `code`, or an empty one, is not one: it falls
/// through to the log, where a malformed line stays visible.
pub(crate) fn parse_startup_failed(line: &str) -> Option<StartupFailure> {
    let val = typed(line, "STARTUP_FAILED")?;
    let code = text(&val, "code").filter(|c| !c.is_empty())?;
    Some(StartupFailure {
        code,
        message: text(&val, "message"),
        backup_file: text(&val, "backupFile"),
        app_version: text(&val, "appVersion"),
        data_dir: text(&val, "dataDir"),
    })
}

/// Acts on a `STORE_MIGRATING` or `STARTUP_FAILED` line: keeps it in `status` for a webview that
/// starts later, logs it, so app.log shows what the user saw, and emits it to the webviews that
/// exist now. Returns false for every other line.
pub(crate) fn handle_line(app: &AppHandle, status: &Arc<Mutex<StartupStatus>>, line: &str) -> bool {
    if let Some(migrating) = parse_store_migrating(line) {
        info!(target: "sidecar", "Store migrating: {} {:?}", migrating.phase, migrating.stage);
        locked(status).migrating = Some(migrating.clone());
        let _ = app.emit("sidecar-migrating", migrating);
        return true;
    }
    if let Some(failure) = parse_startup_failed(line) {
        error!(target: "sidecar", "Startup failed: {} {:?}", failure.code, failure.message);
        report_failure(app, status, failure);
        return true;
    }
    false
}

/// The sidecar exited, or could not start, before `SERVER_READY`. Its `STARTUP_FAILED` line came
/// first in the usual case, and the webviews have it already. Without one, the exit itself is the
/// failure, so the renderer stops waiting now instead of at its deadline.
pub(crate) fn report_exit(app: &AppHandle, status: &Arc<Mutex<StartupStatus>>) {
    let failure = exit_failure(&locked(status));
    if let Some(failure) = failure {
        report_failure(app, status, failure);
    }
}

/// The failure an exit before `SERVER_READY` reports: `SIDECAR_EXITED` with the data folder, or
/// none when a failure was reported already.
pub(crate) fn exit_failure(status: &StartupStatus) -> Option<StartupFailure> {
    if status.failure.is_some() {
        return None;
    }
    Some(StartupFailure::exited(status.data_dir.clone()))
}

/// The sidecar exited after `SERVER_READY`, with no stop asked for. A webview that starts later
/// reads `SIDECAR_STOPPED` from `get_startup_state`, so it shows the failure screen at once. The
/// webviews open now get `sidecar-stopped` and show their own notice.
pub(crate) fn report_stopped(app: &AppHandle, status: &Arc<Mutex<StartupStatus>>) {
    record_stop(&mut locked(status));
    let _ = app.emit("sidecar-stopped", ());
}

/// Keeps `SIDECAR_STOPPED` with the data folder as the startup failure.
pub(crate) fn record_stop(status: &mut StartupStatus) {
    status.failure = Some(StartupFailure {
        code: SIDECAR_STOPPED.to_string(),
        ..StartupFailure::exited(status.data_dir.clone())
    });
}

fn report_failure(app: &AppHandle, status: &Arc<Mutex<StartupStatus>>, failure: StartupFailure) {
    locked(status).failure = Some(failure.clone());
    let _ = app.emit("sidecar-failed", failure);
}

/// The latest startup status, for a webview that starts after the lines arrived.
#[tauri::command]
pub(crate) fn get_startup_state(state: tauri::State<'_, StartupState>) -> StartupStatus {
    locked(&state.0).clone()
}

/// Opens the data folder in the file manager, from the failure screen. The folder is the host's
/// own, so the renderer passes no path.
#[tauri::command]
pub(crate) fn open_data_folder(state: tauri::State<'_, StartupState>) -> Result<(), String> {
    let dir = locked(&state.0).data_dir.clone();
    let Some(dir) = dir else {
        return Err("The data folder is not known yet.".to_string());
    };
    tauri_plugin_opener::open_path(&dir, None::<&str>).map_err(|e| {
        warn!(target: "sidecar", "Could not open the data folder: {e}");
        e.to_string()
    })
}
