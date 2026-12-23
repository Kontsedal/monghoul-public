//! The Mac App Store build, which is the `mas` cargo feature.
//!
//! The store delivers this build's updates, so the build has no updater plugin at all
//! (`self-update` off), and the host sets `MONGHOUL_INSTALL_CHANNEL=macappstore` for the sidecar.
//! The update row then says "Updates come from the Mac App Store". This is the same contract as
//! the Microsoft Store package in `msix.rs`, with one difference: a feature decides it at build
//! time, because App Review checks the binary and not only what the binary does.
//!
//! Build it with `--no-default-features --features mas`.

#[cfg(all(feature = "mas", feature = "self-update"))]
compile_error!(
    "The Mac App Store build must not carry the updater. Build with --no-default-features --features mas."
);

/// The value the sidecar reads in `installKind.ts`.
#[cfg_attr(not(feature = "mas"), allow(dead_code))]
pub(crate) const MACAPPSTORE_CHANNEL: &str = "macappstore";
