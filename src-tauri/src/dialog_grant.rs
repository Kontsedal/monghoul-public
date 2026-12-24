//! The dialog grant. The renderer asks the host for a file dialog (`dialog_open`, `dialog_save`,
//! `dialog_directory`); for a picked path the host asks the sidecar for a grant over loopback HTTP
//! with the host secret and answers `{ path, grant }`, or `null` on cancel.
//!
//! The host secret comes in the sidecar's `SERVER_READY` line and stays in `HostSecret`; no command
//! returns it, so the renderer never holds it (an environment variable would stay readable in
//! `/proc/<pid>/environ` on Linux). Plain HTTP/1.1 over a `TcpStream`: no HTTP client crate.

use crate::locked::locked;
use crate::sidecar::ServerPort;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, State, Window};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

/// The host secret from the sidecar's `SERVER_READY`, or `None` before it.
pub(crate) struct HostSecret(pub(crate) Arc<Mutex<Option<String>>>);

/// How long the grant request may take, for the connect and for each read and write.
const GRANT_TIMEOUT: Duration = Duration::from_secs(5);

/// The purpose of the grant each command asks for. `src/sidecar/platform/dialogGrants.ts` names the
/// same three.
pub(crate) const OPEN_PURPOSE: &str = "read";
pub(crate) const SAVE_PURPOSE: &str = "write";
pub(crate) const DIRECTORY_PURPOSE: &str = "directory";

/// One extension filter of a dialog, as the renderer's `dialogService` sends it.
#[derive(Deserialize)]
pub struct DialogFilter {
    name: String,
    extensions: Vec<String>,
}

/// A picked path and its grant.
#[derive(Serialize, Debug, PartialEq)]
pub struct DialogGrant {
    pub(crate) path: String,
    pub(crate) grant: String,
}

/// The bytes of a `POST` to one of the sidecar's host routes (`platform/hostRoutes.ts`).
pub(crate) fn host_request(port: u16, secret: &str, route: &str, body: &str) -> String {
    format!(
        "POST {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nX-Monghoul-Host-Secret: {secret}\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// The bytes of the grant request.
pub(crate) fn grant_request(port: u16, secret: &str, path: &str, purpose: &str) -> String {
    let body = serde_json::json!({ "path": path, "purpose": purpose }).to_string();
    host_request(port, secret, "/host/dialog-grant", &body)
}

/// The grant in the sidecar's response, or an error that names the status. The error holds no
/// path and no secret.
pub(crate) fn parse_grant_response(response: &str) -> Result<String, String> {
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| "The grant response has no body".to_string())?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or_else(|| "The grant response has no status".to_string())?;
    if status != "200" {
        return Err(format!(
            "The sidecar refused the grant with status {status}"
        ));
    }
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| value.get("grant")?.as_str().map(str::to_string))
        .ok_or_else(|| "The grant response has no grant".to_string())
}

/// Send `request` to the sidecar on `port` and answer the whole response, with `timeout` for the
/// connect and each read and write. The errors name the step, never the request.
pub(crate) fn send_host_request(
    port: u16,
    request: &str,
    timeout: Duration,
) -> Result<String, String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, timeout)
        .map_err(|e| format!("The host request could not connect: {}", e.kind()))?;
    stream.set_read_timeout(Some(timeout)).ok();
    stream.set_write_timeout(Some(timeout)).ok();
    stream
        .write_all(request.as_bytes())
        .map_err(|e| format!("The host request could not be sent: {}", e.kind()))?;
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|e| format!("The host response could not be read: {}", e.kind()))?;
    Ok(response)
}

/// Ask the sidecar on `port` for a grant, with `timeout` for the connect and each read and write.
pub(crate) fn request_grant(
    port: u16,
    secret: &str,
    path: &str,
    purpose: &str,
    timeout: Duration,
) -> Result<String, String> {
    let response = send_host_request(port, &grant_request(port, secret, path, purpose), timeout)?;
    parse_grant_response(&response)
}

/// The sidecar's port and the host secret, or an error when the sidecar is not ready.
pub(crate) fn sidecar_address(
    port: &State<'_, ServerPort>,
    secret: &State<'_, HostSecret>,
) -> Result<(u16, String), String> {
    let port = (*locked(&port.0)).ok_or_else(|| "The sidecar is not ready".to_string())?;
    let secret = locked(&secret.0)
        .clone()
        .ok_or_else(|| "The sidecar sent no host secret".to_string())?;
    Ok((port, secret))
}

/// The grant for a picked path, or `None` for a cancel.
fn grant_for(
    picked: Option<FilePath>,
    port: &State<'_, ServerPort>,
    secret: &State<'_, HostSecret>,
    purpose: &str,
) -> Result<Option<DialogGrant>, String> {
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| "The picked path is not a file path".to_string())?
        .to_str()
        .ok_or_else(|| "The picked path is not valid UTF-8".to_string())?
        .to_string();
    let (port, secret) = sidecar_address(port, secret)?;
    let grant = request_grant(port, &secret, &path, purpose, GRANT_TIMEOUT)?;
    Ok(Some(DialogGrant { path, grant }))
}

/// Where a dialog gets the calling window as its parent. The plugin's own commands set it for an
/// open dialog on Windows and macOS only, and for a save dialog on every desktop platform.
#[derive(Clone, Copy)]
enum Parent {
    WindowsAndMac,
    EveryDesktop,
}

/// A dialog builder with the renderer's filters, on the calling window as `parent` says.
fn builder(
    app: &AppHandle,
    window: &Window,
    filters: &[DialogFilter],
    parent: Parent,
) -> FileDialogBuilder<tauri::Wry> {
    let mut builder = app.dialog().file();
    let set = match parent {
        Parent::EveryDesktop => true,
        Parent::WindowsAndMac => cfg!(any(windows, target_os = "macos")),
    };
    if set {
        builder = builder.set_parent(window);
    }
    for filter in filters {
        let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
        builder = builder.add_filter(&filter.name, &extensions);
    }
    builder
}

/// An open dialog for one file, which answers the path and issues no grant. The credential
/// pickers of a connection use it (an SSH key, a certificate): the profile saves the path, and the
/// sidecar reads the file when it connects. In the sandbox the host also keeps a bookmark
/// of the file, so the sidecar can still read it after a restart (`bookmarks.rs`).
#[tauri::command]
pub async fn dialog_open_path(
    app: AppHandle,
    window: Window,
    filters: Vec<DialogFilter>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let mut dialog = builder(&app, &window, &filters, Parent::WindowsAndMac);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    let Some(picked) = dialog.blocking_pick_file() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| "The picked path is not a file path".to_string())?;
    if in_app_sandbox() {
        crate::bookmarks::remember(&app, &path);
    }
    path.to_str()
        .map(|path| Some(path.to_string()))
        .ok_or_else(|| "The picked path is not valid UTF-8".to_string())
}

/// An open dialog for one file: a `read` grant.
#[tauri::command]
pub async fn dialog_open(
    app: AppHandle,
    window: Window,
    port: State<'_, ServerPort>,
    secret: State<'_, HostSecret>,
    filters: Vec<DialogFilter>,
    title: Option<String>,
) -> Result<Option<DialogGrant>, String> {
    let mut dialog = builder(&app, &window, &filters, Parent::WindowsAndMac);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    // An async command runs off the main thread, so the blocking pick is allowed here, as in the
    // plugin's own `open` command.
    let picked = dialog.blocking_pick_file();
    grant_for(picked, &port, &secret, OPEN_PURPOSE)
}

/// A save dialog: a `write` grant.
#[tauri::command]
pub async fn dialog_save(
    app: AppHandle,
    window: Window,
    port: State<'_, ServerPort>,
    secret: State<'_, HostSecret>,
    filters: Vec<DialogFilter>,
    default_name: String,
) -> Result<Option<DialogGrant>, String> {
    let dialog = builder(&app, &window, &filters, Parent::EveryDesktop).set_file_name(default_name);
    let picked = dialog.blocking_save_file();
    grant_for(picked, &port, &secret, SAVE_PURPOSE)
}

/// Whether this process runs in the App Sandbox. macOS sets the variable in every sandboxed
/// process, and in no other.
fn in_app_sandbox() -> bool {
    std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some()
}

/// The answer of `dialog_folder_access` for the folder the user picked.
///
/// `granted` only for the folder that holds the file. A string compare first, and the canonical
/// paths second, because a symlink in the path (`/var` and `/private/var`) gives two spellings
/// of one folder. Only after the pick can the sandbox read the folder to canonicalize it.
pub(crate) fn folder_access_answer(folder: &Path, picked: Option<&Path>) -> &'static str {
    let Some(picked) = picked else {
        return "cancelled";
    };
    if picked == folder {
        return "granted";
    }
    match (std::fs::canonicalize(picked), std::fs::canonicalize(folder)) {
        (Ok(a), Ok(b)) if a == b => "granted",
        _ => "other-folder",
    }
}

/// The App Sandbox's access to the folder that holds `path`, for a file that writes files beside
/// it. SQLite is that file: it makes `-journal`, or `-wal` and `-shm`, next to the database, and
/// the grant from an open or save dialog covers the picked file only.
///
/// Outside the sandbox it answers `granted` and shows nothing. In the sandbox it shows a folder
/// dialog at that folder, and the user confirms it with Open. The answer is `granted`,
/// `cancelled`, or `other-folder`. The sandbox gives the folder to the whole app, so the sidecar
/// and the SQLite host it starts can then write there. The host keeps a bookmark of an allowed
/// folder, so the access opens again at the next start (`bookmarks.rs`).
#[tauri::command]
pub async fn dialog_folder_access(
    app: AppHandle,
    window: Window,
    path: String,
) -> Result<&'static str, String> {
    if !in_app_sandbox() {
        return Ok("granted");
    }
    let file = Path::new(&path);
    let folder = file
        .parent()
        .ok_or_else(|| "The file has no folder".to_string())?;
    let name = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let dialog = builder(&app, &window, &[], Parent::WindowsAndMac)
        .set_directory(folder)
        .set_title(format!(
            "Allow Monghoul to use this folder. SQLite writes its journal next to \"{name}\"."
        ));
    let picked = dialog
        .blocking_pick_folder()
        .and_then(|picked| picked.into_path().ok());
    let answer = folder_access_answer(folder, picked.as_deref());
    if answer == "granted" {
        crate::bookmarks::remember(&app, folder);
    }
    Ok(answer)
}

/// A directory dialog: a `directory` grant.
#[tauri::command]
pub async fn dialog_directory(
    app: AppHandle,
    window: Window,
    port: State<'_, ServerPort>,
    secret: State<'_, HostSecret>,
) -> Result<Option<DialogGrant>, String> {
    let dialog = builder(&app, &window, &[], Parent::WindowsAndMac);
    let picked = dialog.blocking_pick_folder();
    grant_for(picked, &port, &secret, DIRECTORY_PURPOSE)
}
