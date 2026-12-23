//! The Bun sidecar: its spawn, the SERVER_READY handshake, the forwarding of its log lines, and
//! its shutdown.

use crate::dialog_grant::HostSecret;
use crate::locked::locked;
use crate::secret_key;
use crate::startup::{self, StartupState};
use crate::{dev_data_dir, get_device_fingerprint};
use log::{error, info, warn};
use serde_json::Value;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Sidecar startup timeout in seconds.
const SIDECAR_STARTUP_TIMEOUT_SECS: u64 = 15;

pub(crate) struct ServerPort(pub(crate) Arc<Mutex<Option<u16>>>);

/// Shared state for the sidecar auth token.
pub(crate) struct ServerToken(pub(crate) Arc<Mutex<Option<String>>>);

/// Shared handle to the sidecar child process (for cleanup on exit).
pub(crate) struct ServerProcess(pub(crate) Arc<Mutex<Option<Child>>>);

/// Returns the server port once the sidecar is ready, or `null` if still starting.
#[tauri::command]
pub fn get_server_port(state: tauri::State<'_, ServerPort>) -> Option<u16> {
    *locked(&state.0)
}

/// Returns the auth token for the sidecar's tRPC endpoint, or `null` if still starting.
#[tauri::command]
pub fn get_server_token(state: tauri::State<'_, ServerToken>) -> Option<String> {
    locked(&state.0).clone()
}

/// Map pino's numeric level onto a `log` level.
/// 10=trace, 20=debug, 30=info, 40=warn, 50=error, 60=fatal. Anything else — a missing field, a
/// level pino does not define — is info, which is the reading that never hides a line.
pub(crate) fn pino_level(level: Option<u64>) -> log::Level {
    match level {
        Some(50) | Some(60) => log::Level::Error,
        Some(40) => log::Level::Warn,
        Some(20) => log::Level::Debug,
        Some(10) => log::Level::Trace,
        _ => log::Level::Info,
    }
}

/// The lines of a pipe until it closes. A byte that is not UTF-8 becomes a replacement character:
/// `BufRead::lines` gives an error for it, and a reader that stops there leaves the pipe undrained.
pub(crate) fn lossy_lines(mut reader: impl BufRead) -> impl Iterator<Item = String> {
    std::iter::from_fn(move || {
        let mut line = Vec::new();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => None,
            Ok(_) => {
                while matches!(line.last(), Some(b'\n' | b'\r')) {
                    line.pop();
                }
                Some(String::from_utf8_lossy(&line).into_owned())
            }
        }
    })
}

/// Log a sidecar stdout line at the appropriate level.
/// Extracts the `msg` field for clean output, appending key context fields when present.
fn log_sidecar_stdout(line: &str) {
    if let Ok(val) = serde_json::from_str::<Value>(line) {
        let msg = format_pino_message(&val);
        let level = pino_level(val.get("level").and_then(|l| l.as_u64()));
        log::log!(target: "sidecar", level, "{msg}");
    } else {
        // Non-JSON line (stack traces, raw output)
        info!(target: "sidecar", "{line}");
    }
}

/// Extract a human-readable message from a pino JSON log entry.
/// Format: "msg {key=value, ...}" with selected context fields.
pub(crate) fn format_pino_message(val: &Value) -> String {
    let msg = val.get("msg").and_then(|m| m.as_str()).unwrap_or("");

    // Collect useful context fields (skip pino metadata)
    let skip = ["level", "time", "pid", "hostname", "msg", "v"];
    let mut ctx_parts: Vec<String> = Vec::new();

    if let Some(obj) = val.as_object() {
        for (key, value) in obj {
            if skip.contains(&key.as_str()) {
                continue;
            }
            let formatted = match value {
                Value::String(s) => {
                    // Truncate long strings. Count CHARS, not bytes: `{:.80}` is a character
                    // precision, so a byte count would glue `...` onto a short non-ASCII string
                    // that it does not cut.
                    if s.chars().count() > 80 {
                        format!("{key}={s:.80}...")
                    } else {
                        format!("{key}={s}")
                    }
                }
                Value::Number(n) => format!("{key}={n}"),
                Value::Bool(b) => format!("{key}={b}"),
                Value::Null => format!("{key}=null"),
                // Skip nested objects/arrays to keep it compact
                _ => continue,
            };
            ctx_parts.push(formatted);
        }
    }

    if ctx_parts.is_empty() {
        msg.to_string()
    } else {
        format!("{} {{{}}}", msg, ctx_parts.join(", "))
    }
}

/// The sidecar's handshake line, parsed: everything the renderer and the host need.
pub(crate) struct ServerReady {
    pub(crate) port: u16,
    /// The tRPC token, which the renderer reads with `get_server_token`.
    pub(crate) token: String,
    /// The secret of the host routes. No command returns it.
    pub(crate) host_secret: String,
}

/// A `SERVER_READY` line: complete, or refused for the field it names.
pub(crate) enum Handshake {
    Ready(ServerReady),
    /// `port`, `token` or `hostSecret`: the field that is missing or invalid. Never its value,
    /// since the line may hold a token.
    Malformed(&'static str),
}

/// Parse one sidecar stdout line as the SERVER_READY handshake.
///
/// `None` for every other line, which is the overwhelming majority: the sidecar's log stream comes
/// down the same pipe, so this runs against every pino line the app ever emits and must reject
/// them all cheaply and silently.
///
/// A handshake needs all three fields: a renderer told "ready" with no token cannot call a route,
/// and the port must be a JSON integer in 1..=65535, never a wrapped one. Other fields are ignored.
pub(crate) fn parse_server_ready(line: &str) -> Option<Handshake> {
    let val = serde_json::from_str::<Value>(line).ok()?;
    if val.get("type").and_then(|t| t.as_str()) != Some("SERVER_READY") {
        return None;
    }
    let port = val
        .get("port")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p != 0);
    let Some(port) = port else {
        return Some(Handshake::Malformed("port"));
    };
    let text = |key: &str| {
        val.get(key)
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .map(str::to_string)
    };
    let Some(token) = text("token") else {
        return Some(Handshake::Malformed("token"));
    };
    let Some(host_secret) = text("hostSecret") else {
        return Some(Handshake::Malformed("hostSecret"));
    };
    Some(Handshake::Ready(ServerReady {
        port,
        token,
        host_secret,
    }))
}

/// What the stdout loop does with one line.
pub(crate) enum StdoutLine {
    /// A start-up line after the handshake. `first` is true only once, for the one warning.
    Dropped { first: bool },
    /// The first complete handshake.
    Ready(ServerReady),
    /// A `SERVER_READY` line before the handshake that is missing a field or has a bad port.
    MalformedHandshake(&'static str),
    /// Any other line: a start-up line before the handshake, or a log line.
    Other,
}

/// Drops the start-up lines that come after the handshake.
///
/// `SERVER_READY`, `STORE_MIGRATING` and `STARTUP_FAILED` mean something only before the sidecar
/// is ready. A later line of that shape did not come from the start-up, so it changes nothing.
#[derive(Default)]
pub(crate) struct HandshakeGate {
    ready: bool,
    warned: bool,
}

impl HandshakeGate {
    /// Sorts one stdout line. Only the first complete handshake opens the gate, so a malformed
    /// one before it changes nothing and the loop keeps waiting.
    pub(crate) fn read(&mut self, line: &str) -> StdoutLine {
        if let Some(first) = self.drop_line(line) {
            return StdoutLine::Dropped { first };
        }
        match parse_server_ready(line) {
            Some(Handshake::Ready(ready)) => {
                self.ready = true;
                StdoutLine::Ready(ready)
            }
            Some(Handshake::Malformed(field)) => StdoutLine::MalformedHandshake(field),
            None => StdoutLine::Other,
        }
    }

    /// `None` lets the line through. `Some(first)` drops it, and `first` is true only once.
    fn drop_line(&mut self, line: &str) -> Option<bool> {
        if !self.ready {
            return None;
        }
        let startup_line = parse_server_ready(line).is_some()
            || startup::parse_store_migrating(line).is_some()
            || startup::parse_startup_failed(line).is_some();
        if !startup_line {
            return None;
        }
        let first = !self.warned;
        self.warned = true;
        Some(first)
    }
}

/// Set by `kill_sidecar` before it closes the sidecar's stdin, so the stdout thread can tell a stop
/// the host asked for from a sidecar that died.
static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Why the sidecar's stdout closed.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SidecarExit {
    /// Before `SERVER_READY`: the start failed, and `startup::report_exit` says so.
    BeforeReady,
    /// After `SERVER_READY`, with no stop asked for: the sidecar died under a running app.
    Stopped,
    /// After `SERVER_READY`, because the host asked it to stop: a quit or an update.
    Requested,
}

/// Forgets the saved connection when the sidecar's stdout closes, and says why it closed.
///
/// The port goes first, so a reader that still finds a token finds no port. After this,
/// `get_server_port` answers `null`, and a dialog command refuses rather than send the host secret
/// to a port the OS may give another process.
pub(crate) fn on_stdout_closed(
    port: &Mutex<Option<u16>>,
    token: &Mutex<Option<String>>,
    host_secret: &Mutex<Option<String>>,
    stop_requested: bool,
) -> SidecarExit {
    let was_ready = locked(port).take().is_some();
    locked(token).take();
    locked(host_secret).take();
    if !was_ready {
        SidecarExit::BeforeReady
    } else if stop_requested {
        SidecarExit::Requested
    } else {
        SidecarExit::Stopped
    }
}

/// Spawn the Bun sidecar and parse its stdout for the SERVER_READY message.
pub(crate) fn spawn_sidecar(app: &AppHandle) {
    let port_state = app.state::<ServerPort>();
    let port_arc = port_state.0.clone();

    let token_state = app.state::<ServerToken>();
    let token_arc = token_state.0.clone();

    let process_state = app.state::<ServerProcess>();
    let process_arc = process_state.0.clone();

    // The Microsoft Store package keeps its data in its own folder. See `msix::package_data_dir`.
    let package_dir = crate::msix::package_data_dir();
    let mut data_dir = match &package_dir {
        Some(dir) => dir.clone(),
        None => app
            .path()
            .app_data_dir()
            .expect("failed to resolve app data dir"),
    };
    // A debug build gets its OWN profile. See `dev_data_dir`.
    if cfg!(debug_assertions) && package_dir.is_none() {
        data_dir = dev_data_dir(&data_dir);
    }
    std::fs::create_dir_all(&data_dir).ok();

    // Owner-only from the moment it exists. The sidecar restricts this directory too, but it can
    // only prove the directory is ours by finding a store file in it — and on a first launch this
    // call is what created the directory, before any database is in it. Without this line the
    // window lasts the whole first session, which is the session that writes the first password.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = std::fs::set_permissions(&data_dir, std::fs::Permissions::from_mode(0o700))
        {
            warn!("Could not restrict the app data directory: {e}");
        }
    }

    let data_dir_str = data_dir.to_string_lossy().to_string();
    let startup_arc = app.state::<StartupState>().0.clone();
    locked(&startup_arc).data_dir = Some(data_dir_str.clone());

    // In debug mode run bun directly from source; in release use the compiled sidecar binary.
    let mut cmd = if cfg!(debug_assertions) {
        let mut c = Command::new("bun");
        c.args(["run", "src/sidecar/index.ts"]);
        // Tauri dev runs from src-tauri/; set cwd to the project root.
        let project_root = std::env::current_dir()
            .expect("failed to get current dir")
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| std::env::current_dir().unwrap());
        c.current_dir(project_root);
        c
    } else {
        let exe_dir = std::env::current_exe()
            .expect("failed to get current exe path")
            .parent()
            .expect("failed to get exe parent dir")
            .to_path_buf();

        let sidecar_name = if cfg!(target_os = "windows") {
            "server.exe"
        } else {
            "server"
        };
        Command::new(exe_dir.join(sidecar_name))
    };

    let fingerprint = get_device_fingerprint();
    match &fingerprint {
        Some(fingerprint) => info!(target: "sidecar", "Device fingerprint: {}", &fingerprint[..8]),
        None => warn!(
            target: "sidecar",
            "The machine id could not be read, so telemetry uses the app's random device id"
        ),
    }
    // With no fingerprint the variable stays unset, and the sidecar's telemetry falls back to the
    // random id in its store (`TelemetryService.init`).
    if let Some(fingerprint) = &fingerprint {
        cmd.env("DEVICE_FINGERPRINT", fingerprint);
    }

    cmd.env("MONGHOUL_DATA_DIR", &data_dir_str)
        .env(SHUTDOWN_GRACE_ENV, shutdown_grace_ms())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Piped so it can be CLOSED on the way out. `kill_sidecar` drops this handle to ask the
        // sidecar to shut down gracefully; EOF on stdin is the signal, because `Child::kill()`
        // is SIGKILL on Unix and `TerminateProcess` on Windows and neither can be caught.
        .stdin(Stdio::piped());

    // A store delivers this install's updates, so the sidecar tells the renderer not to check.
    // The Mac App Store build is known at build time, the Microsoft Store package only at run time.
    #[cfg(feature = "mas")]
    cmd.env("MONGHOUL_INSTALL_CHANNEL", crate::mas::MACAPPSTORE_CHANNEL);
    if crate::msix::in_package() {
        cmd.env("MONGHOUL_INSTALL_CHANNEL", crate::msix::MSSTORE_CHANNEL);
    }

    // The root key for secrets at rest. Absent when the keychain cannot be reached, and the
    // sidecar then keeps the legacy device-id key and says so in the UI. The SOURCE travels with
    // it because a key is a key: the sidecar cannot tell the keychain from a developer's file or
    // an exported shell variable, and only one of the three may be called keychain protection.
    if let Some((key, source)) = secret_key::get_or_create_secret_key(&data_dir) {
        cmd.env("MONGHOUL_SECRET_KEY", key)
            .env("MONGHOUL_SECRET_KEY_SOURCE", source.as_str());
    }

    // On Windows hide the console window for the sidecar process.
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            error!("Failed to spawn sidecar process: {e}");
            startup::report_exit(app, &startup_arc);
            return;
        }
    };

    // On Windows, assign the sidecar to a job object that kills all child
    // processes (including workers) when the Tauri host exits — even on crash.
    #[cfg(target_os = "windows")]
    {
        assign_process_to_job(&child);
    }

    let stdout = child.stdout.take().expect("failed to capture stdout");
    let stderr = child.stderr.take();

    // Store the child so we can kill it on exit.
    {
        let mut proc = locked(&process_arc);
        *proc = Some(child);
    }

    // Drain stderr on a background thread.
    // In dev mode pino-pretty sends all log levels to stderr, so use info!() not error!().
    // In production only unexpected output goes to stderr, so use warn!().
    if let Some(stderr) = stderr {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in lossy_lines(reader) {
                if cfg!(debug_assertions) {
                    info!(target: "sidecar::stderr", "{line}");
                } else {
                    warn!(target: "sidecar::stderr", "{line}");
                }
            }
        });
    }

    // Parse stdout on a background thread — look for SERVER_READY and forward logs.
    let port_arc_stdout = port_arc.clone();
    let token_arc_stdout = token_arc.clone();
    let host_secret_stdout = app.state::<HostSecret>().0.clone();
    let app_stdout = app.clone();
    let startup_stdout = startup_arc.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut gate = HandshakeGate::default();
        for line in lossy_lines(reader) {
            match gate.read(&line) {
                StdoutLine::Dropped { first } => {
                    if first {
                        warn!(
                            target: "sidecar",
                            "Ignored a start-up line after the handshake; later ones are dropped too"
                        );
                    }
                    continue;
                }
                StdoutLine::MalformedHandshake(field) => {
                    // The line itself is not logged: it may hold a token.
                    warn!(
                        target: "sidecar",
                        "Ignored a SERVER_READY line with a missing or invalid {field}"
                    );
                    continue;
                }
                StdoutLine::Ready(ready) => {
                    let port = ready.port;
                    // The token and the secret first, so a renderer that sees the port can
                    // authenticate.
                    *locked(&token_arc_stdout) = Some(ready.token);
                    *locked(&host_secret_stdout) = Some(ready.host_secret);
                    *locked(&port_arc_stdout) = Some(port);
                    info!(target: "sidecar", "Server ready on port {port}");
                    // Tell the renderer at once instead of making it poll `get_server_port`. The
                    // commands are how a webview that started AFTER this point (a detached window,
                    // a reload) discovers the port, and they are `bridge.ts`'s fallback if this
                    // event is missed. Emitted after the mutexes are released so a listener that
                    // reacts by calling `get_server_port` cannot deadlock.
                    let _ = app_stdout.emit("sidecar-ready", port);
                    continue;
                }
                StdoutLine::Other => {}
            }
            if startup::handle_line(&app_stdout, &startup_stdout, &line) {
                continue;
            }
            log_sidecar_stdout(&line);
        }
        // Stdout closed — sidecar process exited.
        let exit = on_stdout_closed(
            &port_arc_stdout,
            &token_arc_stdout,
            &host_secret_stdout,
            STOP_REQUESTED.load(Ordering::SeqCst),
        );
        match exit {
            SidecarExit::BeforeReady => {
                error!(target: "sidecar", "Sidecar process exited before SERVER_READY was received");
                startup::report_exit(&app_stdout, &startup_stdout);
            }
            SidecarExit::Stopped => {
                error!(target: "sidecar", "Sidecar process exited while the app was running");
                startup::report_stopped(&app_stdout, &startup_stdout);
            }
            SidecarExit::Requested => info!(target: "sidecar", "Sidecar process exited on request"),
        }
    });

    // Startup timeout — if the sidecar hasn't sent SERVER_READY within the deadline,
    // log an error (the renderer will show its own timeout UI).
    let port_arc_timeout = port_arc.clone();
    let startup_timeout = startup_arc.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(SIDECAR_STARTUP_TIMEOUT_SECS));
        let port = locked(&port_arc_timeout);
        let status = locked(&startup_timeout);
        // A store that migrates may take minutes; the renderer waits for it. An exit, before or
        // after the handshake, has logged its own line and cleared the port.
        if port.is_none() && status.migrating.is_none() && status.failure.is_none() {
            error!(
                target: "sidecar",
                "Sidecar did not report SERVER_READY within {SIDECAR_STARTUP_TIMEOUT_SECS} seconds"
            );
        }
    });
}

/// Assign a child process to a Windows job object configured to kill all
/// processes in the job when the handle is closed (i.e., when Tauri exits,
/// even via crash). This prevents zombie sidecar and worker processes.
#[cfg(target_os = "windows")]
fn assign_process_to_job(child: &Child) {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;

    // Named exactly as the Win32 SDK names them, which is the point: these aliases and the
    // `extern` declarations below have to be checkable line-for-line against the SDK headers, and
    // clippy's `upper_case_acronyms` would have them as `Handle`/`Bool` — a rename that makes a
    // hand-written FFI surface harder to audit for no benefit.
    #[allow(clippy::upper_case_acronyms)]
    type HANDLE = *mut c_void;
    #[allow(clippy::upper_case_acronyms)]
    type BOOL = i32;

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    // JobObjectExtendedLimitInformation = 9
    const INFO_CLASS: u32 = 9;

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        ro: u64,
        wo: u64,
        oo: u64,
        rb: u64,
        wb: u64,
        ob: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimitInfo {
        per_process_user_time: i64,
        per_job_user_time: i64,
        limit_flags: u32,
        min_working_set: usize,
        max_working_set: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory: usize,
        peak_job_memory: usize,
    }

    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *mut c_void, name: *const u16) -> HANDLE;
        fn SetInformationJobObject(job: HANDLE, class: u32, info: *const c_void, len: u32) -> BOOL;
        fn AssignProcessToJobObject(job: HANDLE, process: HANDLE) -> BOOL;
        fn CloseHandle(handle: HANDLE) -> BOOL;
    }

    unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            warn!("Failed to create job object for sidecar cleanup");
            return;
        }

        let mut info = ExtendedLimitInfo::default();
        info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let set_ok = SetInformationJobObject(
            job,
            INFO_CLASS,
            &info as *const _ as *const c_void,
            std::mem::size_of::<ExtendedLimitInfo>() as u32,
        );
        if set_ok == 0 {
            warn!("Failed to configure job object");
            CloseHandle(job);
            return;
        }

        let assign_ok = AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE);
        if assign_ok == 0 {
            warn!("Failed to assign sidecar to job object");
            CloseHandle(job);
            return;
        }

        // Intentionally leak the job handle — it must outlive the Tauri process.
        // Windows will close it (and kill the job) when the process exits.
        info!(target: "sidecar", "Sidecar assigned to job object (auto-kill on exit)");
    }
}

/// How long the sidecar gets to shut down cleanly before it is killed.
///
/// `gracefulShutdown` in `app.ts` stops the HTTP server, writes the session's end, stops the
/// workers, closes every database client and tunnel, closes the store and flushes the log. The
/// host passes this value in `SHUTDOWN_GRACE_ENV`, and `shutdownTimeoutMs` in `hostWatch.ts` ends
/// the sidecar's own deadline `SHUTDOWN_MARGIN_MS` before it, so the sidecar logs its timeout
/// before the kill. A quit that visibly hangs is worse than anything the wait protects, so it is
/// short and the kill below is unconditional. A kill loses no committed store write, because the
/// session's end is written first. It loses the tidy close of remote clients and the last log
/// lines.
///
/// **The wait is for the CLEANUP, not for telemetry.** The sidecar writes the session's end to
/// `ui_state` and the next boot reports it, so nothing about the measurement depends on this
/// duration. A session record left open is read as a crash.
const SHUTDOWN_GRACE: Duration = Duration::from_millis(1500);

/// The variable that tells the sidecar `SHUTDOWN_GRACE`. `hostWatch.ts` ends its own deadline a
/// margin before it, so a slow shutdown logs its timeout instead of ending in a silent kill.
pub(crate) const SHUTDOWN_GRACE_ENV: &str = "MONGHOUL_SHUTDOWN_GRACE_MS";

/// `SHUTDOWN_GRACE` in milliseconds, as the sidecar reads it.
pub(crate) fn shutdown_grace_ms() -> String {
    SHUTDOWN_GRACE.as_millis().to_string()
}

/// Ask the sidecar to stop, wait briefly, then kill it. `child.kill()` is SIGKILL on Unix and
/// `TerminateProcess` on Windows, so no shutdown handler would run; dropping `child.stdin` sends
/// EOF, which the sidecar treats as a shutdown request (no HTTP client in this crate). A wedged
/// sidecar must not hold the window open, so this polls `try_wait` and still kills.
pub(crate) fn kill_sidecar(process: &ServerProcess) {
    // Before stdin closes, so the stdout thread reads the exit as asked for, not as a crash.
    STOP_REQUESTED.store(true, Ordering::SeqCst);
    let mut proc = locked(&process.0);
    if let Some(ref mut child) = *proc {
        // Taking it drops it at the end of this scope, which closes the pipe.
        drop(child.stdin.take());

        let deadline = Instant::now() + SHUTDOWN_GRACE;
        let mut exited = false;
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => {
                    exited = true;
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                // A child that cannot be waited on is one the kill below has to handle.
                Err(_) => break,
            }
        }

        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    *proc = None;
}

/// Runs its closure when dropped; the app keeps one in its resource table to stop the sidecar.
///
/// This is the update path's only cleanup: on Windows the updater ends the process with
/// `std::process::exit(0)` after `AppHandle::cleanup_before_exit` (no `RunEvent::Exit`), which
/// clears the resource table and drops this guard, so the sidecar stops before the installer
/// writes over its executable. `restart()` on the main thread takes the same path. On a normal
/// quit `RunEvent::Exit` stops the sidecar first and this finds nothing to stop.
pub(crate) struct SidecarExitGuard<F: Fn() + Send + Sync + 'static>(pub(crate) F);

impl<F: Fn() + Send + Sync + 'static> tauri::Resource for SidecarExitGuard<F> {}

impl<F: Fn() + Send + Sync + 'static> Drop for SidecarExitGuard<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}
