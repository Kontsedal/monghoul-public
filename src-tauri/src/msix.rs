//! Whether this process runs inside an MSIX package, which is the Microsoft Store build.
//!
//! Three things change inside the package. The Store delivers updates, so the sidecar gets
//! `MONGHOUL_INSTALL_CHANNEL=msstore` and the app's own updater stays off. The `monghoul:` scheme
//! comes from the package manifest, because the run-time registration writes HKCU, which Windows
//! virtualizes for a packaged app. And the app keeps its data in the package's own folder
//! (`package_data_dir`).
//!
//! The answer comes from `GetCurrentPackageFullName` and not from the install path. A Store
//! install runs from `C:\Program Files\WindowsApps`, but a layout registered for a test with
//! `Add-AppxPackage -Register` runs from wherever the folder is, with the same package identity.

use std::path::{Path, PathBuf};

/// The value the sidecar reads in `installKind.ts`.
pub(crate) const MSSTORE_CHANNEL: &str = "msstore";

/// The answer a packaged process gives to a zero-length ask for its package name.
#[cfg(target_os = "windows")]
const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentPackageFullName(length: *mut u32, name: *mut u16) -> i32;
    fn GetCurrentPackageFamilyName(length: *mut u32, name: *mut u16) -> i32;
}

#[cfg(target_os = "windows")]
pub(crate) fn in_package() -> bool {
    // A packaged process answers "buffer too small" to a zero-length ask. An unpackaged one
    // answers APPMODEL_ERROR_NO_PACKAGE (15700).
    let mut length: u32 = 0;
    // SAFETY: a null buffer with a length of 0 asks only for the length, and the call writes
    // nothing but `length`.
    let rc = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
    rc == ERROR_INSUFFICIENT_BUFFER
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn in_package() -> bool {
    false
}

/// The package family name, such as `BohdanKontsedal.Monghoul_3jmwebza42b7j`, or `None` outside
/// a package.
#[cfg(target_os = "windows")]
fn package_family_name() -> Option<String> {
    let mut length: u32 = 0;
    // SAFETY: as in `in_package`, this call writes only `length`.
    let rc = unsafe { GetCurrentPackageFamilyName(&mut length, std::ptr::null_mut()) };
    if rc != ERROR_INSUFFICIENT_BUFFER || length == 0 {
        return None;
    }
    let mut buffer = vec![0u16; length as usize];
    // SAFETY: the buffer holds `length` UTF-16 units, the size the first call asked for.
    let rc = unsafe { GetCurrentPackageFamilyName(&mut length, buffer.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    // `length` counts the terminating null.
    let end = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}

/// The package's own data folder, `%LOCALAPPDATA%\Packages\<family name>\LocalState`.
///
/// The Store refuses the `unvirtualizedResources` capability, so Windows virtualizes
/// the package's writes under AppData. It changes a file that exists in place, but it puts a new
/// file in a private folder. With a website install on the same machine, the SQLite store would
/// then stay in the shared `com.monghoul.app` folder while a new `-wal` file goes to the private
/// one, and a WebView2 profile would split the same way. A folder of the package's own takes no
/// part in that: Windows does not redirect it, Explorer can open it, and an uninstall deletes it.
///
/// `None` outside a package, and the app then uses its usual folders.
#[cfg(target_os = "windows")]
pub(crate) fn package_data_dir() -> Option<PathBuf> {
    let family = package_family_name()?;
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(package_data_dir_in(Path::new(&local), &family))
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn package_data_dir() -> Option<PathBuf> {
    None
}

/// `LocalState` of the package `family` under the user's `local` AppData folder.
///
/// Only the Windows `package_data_dir` calls it. `tests.rs` asserts on it on every platform, so
/// a test build compiles it everywhere.
#[cfg(any(test, target_os = "windows"))]
pub(crate) fn package_data_dir_in(local: &Path, family: &str) -> PathBuf {
    local.join("Packages").join(family).join("LocalState")
}

/// The host's log folder inside the package's data folder. The sidecar's own `app.log` goes to
/// the same `logs` folder (`paths.ts`), and the two file names differ.
pub(crate) fn log_dir(package_dir: &Path) -> PathBuf {
    package_dir.join("logs")
}

/// Points every webview of this process at the package's data folder.
///
/// Tauri gives each webview `app_local_data_dir()`, which is the folder a website install uses,
/// and WebView2 reads `WEBVIEW2_USER_DATA_FOLDER` before that value. WebView2 makes its own
/// `EBWebView` folder inside the folder it gets, as it does for Tauri's value. The variable covers
/// every window, also one the renderer opens (measured in a registered package).
///
/// Call it at the start of `run`, before Tauri starts a thread or makes a window.
pub(crate) fn use_package_webview_profile(package_dir: &Path) {
    // SAFETY: `run` calls this first, while the process has one thread, so no other thread reads
    // the environment at the same time.
    unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", package_dir) };
}
