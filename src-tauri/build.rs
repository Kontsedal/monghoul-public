fn main() {
    // `tauri_build::build()` declares rerun triggers for `tauri.conf.json`, `capabilities`, the
    // sidecar binary and the bundled resources. It does NOT declare one for the icons, so without
    // this line a changed icon leaves this crate fresh: the compiled resource keeps its old artwork
    // and `generate_context!` keeps the `default_window_icon` it cached. `bun run tauri dev` then
    // shows the previous icon for ever. A directory works here: cargo walks it.
    println!("cargo:rerun-if-changed=icons");

    // The updater's permission is in `capabilities/self-update/`, because a build without the
    // updater plugin (the Mac App Store one, see `src/mas.rs`) fails on a permission that no
    // plugin declares. The default pattern, `./capabilities/**/*`, takes that folder too, so
    // only a build without `self-update` needs its own pattern.
    if std::env::var_os("CARGO_FEATURE_SELF_UPDATE").is_some() {
        tauri_build::build();
        return;
    }
    // A custom pattern turns off tauri-build's own rerun trigger for the folder.
    println!("cargo:rerun-if-changed=capabilities");
    let attributes =
        tauri_build::Attributes::new().capabilities_path_pattern("./capabilities/*.json");
    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("{error:#}");
    }
}
