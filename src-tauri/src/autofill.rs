//! The webview's form autofill is off.
//!
//! WebView2 keeps what a person typed in a field and offers it again in a list under the field.
//! In this app a field holds a query, a host or a name, so the list covers the field and the
//! app's own suggestions. The renderer sets `autocomplete="off"` on its text fields, but Chromium
//! can still fill a field that says `off`, so on Windows the host turns the feature off in the
//! webview's settings. The hook runs for each webview the app opens, the main window and every
//! window the renderer opens later.
//!
//! WKWebView on macOS and WebKitGTK on Linux show no such list, so they need nothing here.

use tauri::Runtime;
use tauri::plugin::{Builder, TauriPlugin};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("autofill")
        .on_webview_ready(|webview| {
            #[cfg(target_os = "windows")]
            turn_off(&webview);
            #[cfg(not(target_os = "windows"))]
            let _ = webview;
        })
        .build()
}

#[cfg(target_os = "windows")]
fn turn_off<R: Runtime>(webview: &tauri::Webview<R>) {
    use log::warn;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
    use windows_core::Interface;

    let label = webview.label().to_string();
    let result = webview.with_webview(move |platform| {
        // SAFETY: the calls are COM calls on the webview's own controller, made on the thread
        // that `with_webview` runs them on, which owns the webview.
        let outcome = unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.Settings())
                .and_then(|settings| settings.cast::<ICoreWebView2Settings4>())
                .and_then(|settings| {
                    settings.SetIsGeneralAutofillEnabled(false)?;
                    settings.SetIsPasswordAutosaveEnabled(false)
                })
        };
        if let Err(error) = outcome {
            warn!(target: "autofill", "Could not turn autofill off in webview {label}: {error}");
        }
    });
    if let Err(error) = result {
        warn!(target: "autofill", "Could not reach the webview to turn autofill off: {error}");
    }
}
