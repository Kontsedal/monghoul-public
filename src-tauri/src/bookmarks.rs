//! Security-scoped bookmarks (the Mac App Store build).
//!
//! In the App Sandbox a dialog gives the app access to the path the user picked, and the access
//! ends when the app quits. A saved connection keeps paths: the folder of a SQLite file, and the
//! credential files (an SSH key, a certificate). So the host makes a security-scoped bookmark of
//! each one when the user picks it (`remember`), keeps them in `bookmarks.json` in the app data
//! folder, and opens them all at the next start, before the sidecar (`restore`).
//!
//! The sidecar and the SQLite host it starts are in the host's sandbox
//! (`com.apple.security.inherit`), so the access the host opens covers them too.
//!
//! Only the `mas` feature builds the bookmark code. Every other build has the two functions as
//! no-ops, and `dialog_grant.rs` calls `remember` only in the sandbox.
//!
//! The access stays open until the app quits: nothing calls `stopAccessingSecurityScopedResource`,
//! because a saved connection may open its file at any time.

use tauri::AppHandle;

#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
use serde::{Deserialize, Serialize};

/// The most bookmarks the file keeps. A new one past it drops the oldest.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
pub(crate) const MAX_BOOKMARKS: usize = 200;

/// One bookmark: the path it was made for, and its data in base64.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Bookmark {
    pub(crate) path: String,
    pub(crate) data: String,
}

/// The file's shape. `version` lets a later build change it.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
#[derive(Serialize, Deserialize)]
struct BookmarkFile {
    version: u32,
    bookmarks: Vec<Bookmark>,
}

#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
const FILE_VERSION: u32 = 1;

/// The bookmarks in the file's text. A file that is not JSON, or has another version, has none.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
pub(crate) fn parse_bookmarks(text: &str) -> Vec<Bookmark> {
    match serde_json::from_str::<BookmarkFile>(text) {
        Ok(file) if file.version == FILE_VERSION => file.bookmarks,
        _ => Vec::new(),
    }
}

/// The file's text for `bookmarks`.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
pub(crate) fn bookmarks_text(bookmarks: &[Bookmark]) -> String {
    serde_json::json!({ "version": FILE_VERSION, "bookmarks": bookmarks }).to_string()
}

/// `bookmarks` with `added` last. An older bookmark of the same path goes, and past
/// `MAX_BOOKMARKS` the oldest go.
#[cfg(any(test, all(target_os = "macos", feature = "mas")))]
pub(crate) fn with_bookmark(mut bookmarks: Vec<Bookmark>, added: Bookmark) -> Vec<Bookmark> {
    bookmarks.retain(|bookmark| bookmark.path != added.path);
    bookmarks.push(added);
    let extra = bookmarks.len().saturating_sub(MAX_BOOKMARKS);
    bookmarks.drain(..extra);
    bookmarks
}

/// Keep the sandbox's access to `path` after the app quits. Call it only for a path the user just
/// picked in a dialog: the bookmark can hold only access that the app has now.
pub(crate) fn remember(app: &AppHandle, path: &std::path::Path) {
    #[cfg(all(target_os = "macos", feature = "mas"))]
    store::remember(app, path);
    #[cfg(not(all(target_os = "macos", feature = "mas")))]
    let _ = (app, path);
}

/// Open the access of every saved bookmark. Call it once at start, before the sidecar.
pub(crate) fn restore(app: &AppHandle) {
    #[cfg(all(target_os = "macos", feature = "mas"))]
    store::restore(app);
    #[cfg(not(all(target_os = "macos", feature = "mas")))]
    let _ = app;
}

#[cfg(all(target_os = "macos", feature = "mas"))]
mod store {
    use super::{Bookmark, bookmarks_text, parse_bookmarks, with_bookmark};
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use log::{info, warn};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use tauri::{AppHandle, Manager};

    const FILE_NAME: &str = "bookmarks.json";

    /// One read-modify-write of the file at a time: two dialogs can answer at once.
    static FILE_LOCK: Mutex<()> = Mutex::new(());

    fn file_path(app: &AppHandle) -> Option<PathBuf> {
        app.path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(FILE_NAME))
    }

    fn read(file: &Path) -> Vec<Bookmark> {
        std::fs::read_to_string(file)
            .map(|text| parse_bookmarks(&text))
            .unwrap_or_default()
    }

    /// Write through a temporary file and a rename, so a crash leaves the old file whole.
    fn write(file: &Path, bookmarks: &[Bookmark]) {
        let temporary = file.with_extension("json.tmp");
        let result = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&temporary, bookmarks_text(bookmarks)))
            .and_then(|()| std::fs::rename(&temporary, file));
        if let Err(e) = result {
            warn!(target: "bookmarks", "Could not save the bookmarks: {}", e.kind());
        }
    }

    pub(super) fn remember(app: &AppHandle, path: &Path) {
        let (Some(file), Some(text)) = (file_path(app), path.to_str()) else {
            return;
        };
        let Some(data) = native::create(text) else {
            warn!(target: "bookmarks", "Could not make a bookmark");
            return;
        };
        let _lock = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let added = Bookmark {
            path: text.to_string(),
            data: STANDARD.encode(data),
        };
        write(&file, &with_bookmark(read(&file), added));
    }

    /// A bookmark that does not open (its file was deleted, or its disk is not mounted) stays in
    /// the file, so it opens again when its disk comes back. `MAX_BOOKMARKS` bounds the file.
    pub(super) fn restore(app: &AppHandle) {
        let Some(file) = file_path(app) else { return };
        let _lock = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut bookmarks = read(&file);
        let (mut opened, mut refreshed) = (0, 0);
        for bookmark in &mut bookmarks {
            let Ok(data) = STANDARD.decode(&bookmark.data) else {
                continue;
            };
            let Some(open) = native::open(&data) else {
                continue;
            };
            opened += 1;
            if let Some(fresh) = open.fresh {
                bookmark.data = STANDARD.encode(fresh);
                refreshed += 1;
            }
            if let Some(path) = open.path {
                bookmark.path = path;
            }
        }
        if refreshed > 0 {
            write(&file, &bookmarks);
        }
        // Counts only: a path names the user's files, and the log leaves the machine in a report.
        info!(target: "bookmarks", "Opened {opened} of {} bookmarks", bookmarks.len());
    }

    /// The Foundation calls.
    mod native {
        use objc2::runtime::Bool;
        use objc2_foundation::{
            NSData, NSString, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions,
        };

        /// A bookmark that opens the access.
        pub(super) fn create(path: &str) -> Option<Vec<u8>> {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            data_of(&url)
        }

        fn data_of(url: &NSURL) -> Option<Vec<u8>> {
            url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::WithSecurityScope,
                None,
                None,
            )
            .ok()
            .map(|data| data.to_vec())
        }

        /// An opened bookmark: its path now, and new data when macOS says the old is stale.
        pub(super) struct Opened {
            pub(super) path: Option<String>,
            pub(super) fresh: Option<Vec<u8>>,
        }

        /// Resolve the bookmark and start the access, or `None` when either fails.
        pub(super) fn open(data: &[u8]) -> Option<Opened> {
            let data = NSData::with_bytes(data);
            let mut stale = Bool::NO;
            // SAFETY: `data` and `stale` live for the call, and no relative URL is passed.
            let url = unsafe {
                NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                    &data,
                    NSURLBookmarkResolutionOptions::WithSecurityScope
                        | NSURLBookmarkResolutionOptions::WithoutUI,
                    None,
                    &mut stale,
                )
            }
            .ok()?;
            // SAFETY: a plain message to a file URL that the call above made.
            if !unsafe { url.startAccessingSecurityScopedResource() } {
                return None;
            }
            Some(Opened {
                path: url.path().map(|path| path.to_string()),
                fresh: if stale.as_bool() { data_of(&url) } else { None },
            })
        }
    }
}
