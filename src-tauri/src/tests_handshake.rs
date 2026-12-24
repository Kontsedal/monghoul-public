//! The sidecar handshake's tests: the parse of the `SERVER_READY` line and the gate that sorts the
//! sidecar's stdout lines. Apart from `tests.rs` to keep both under the 800-line limit.

use super::sidecar::{
    Handshake, HandshakeGate, SHUTDOWN_GRACE_ENV, ServerReady, SidecarExit, StdoutLine,
    on_stdout_closed, parse_server_ready, shutdown_grace_ms,
};
use super::startup::{SIDECAR_STOPPED, StartupStatus, record_stop};
use std::sync::Mutex;

// This runs against EVERY sidecar stdout line, because the log stream shares the pipe with the
// handshake. So "rejects everything else, cheaply and silently" is as much of the contract as
// "accepts the handshake".

/// The parse of a line that must be a complete handshake.
fn ready(line: &str) -> ServerReady {
    match parse_server_ready(line) {
        Some(Handshake::Ready(ready)) => ready,
        Some(Handshake::Malformed(reason)) => panic!("malformed ({reason}): {line}"),
        None => panic!("not a handshake: {line}"),
    }
}

/// The reason a `SERVER_READY` line is refused, or a panic when it is accepted.
fn malformed(line: &str) -> &'static str {
    match parse_server_ready(line) {
        Some(Handshake::Malformed(reason)) => reason,
        Some(Handshake::Ready(_)) => panic!("accepted: {line}"),
        None => panic!("not a handshake: {line}"),
    }
}

#[test]
fn parses_the_handshake() {
    let ready =
        ready(r#"{"type":"SERVER_READY","port":27321,"token":"abc","hostSecret":"s3cret"}"#);
    assert_eq!(ready.port, 27321);
    assert_eq!(ready.token, "abc");
    assert_eq!(ready.host_secret, "s3cret");
}

#[test]
fn accepts_the_lowest_and_the_highest_port() {
    assert_eq!(
        ready(r#"{"type":"SERVER_READY","port":1,"token":"t","hostSecret":"s"}"#).port,
        1
    );
    assert_eq!(
        ready(r#"{"type":"SERVER_READY","port":65535,"token":"t","hostSecret":"s"}"#).port,
        65535
    );
}

#[test]
fn refuses_a_port_outside_1_to_65535() {
    // A port that wrapped into a `u16` would point the renderer at some other local process.
    for port in ["0", "65536", "70000", "-1", "4294967297", "27321.5", "1e3"] {
        let line =
            format!(r#"{{"type":"SERVER_READY","port":{port},"token":"t","hostSecret":"s"}}"#);
        assert_eq!(malformed(&line), "port", "{line}");
    }
}

#[test]
fn refuses_a_port_that_is_not_a_number() {
    for port in [r#""27321""#, "null", "true", "[27321]", r#"{"n":1}"#] {
        let line =
            format!(r#"{{"type":"SERVER_READY","port":{port},"token":"t","hostSecret":"s"}}"#);
        assert_eq!(malformed(&line), "port", "{line}");
    }
    assert_eq!(
        malformed(r#"{"type":"SERVER_READY","token":"t","hostSecret":"s"}"#),
        "port"
    );
}

#[test]
fn refuses_a_handshake_with_no_token() {
    // A renderer told "ready" with no token cannot call a single route.
    for line in [
        r#"{"type":"SERVER_READY","port":27321,"hostSecret":"s"}"#,
        r#"{"type":"SERVER_READY","port":27321,"token":"","hostSecret":"s"}"#,
        r#"{"type":"SERVER_READY","port":27321,"token":7,"hostSecret":"s"}"#,
    ] {
        assert_eq!(malformed(line), "token", "{line}");
    }
}

#[test]
fn refuses_a_handshake_with_no_host_secret() {
    for line in [
        r#"{"type":"SERVER_READY","port":27321,"token":"t"}"#,
        r#"{"type":"SERVER_READY","port":27321,"token":"t","hostSecret":""}"#,
        r#"{"type":"SERVER_READY","port":27321,"token":"t","hostSecret":null}"#,
    ] {
        assert_eq!(malformed(line), "hostSecret", "{line}");
    }
}

#[test]
fn accepts_a_handshake_with_extra_fields() {
    // The sidecar and the shell ship together, so a field the shell does not know is ignored.
    let ready = ready(
        r#"{"type":"SERVER_READY","port":27321,"token":"t","hostSecret":"s","pid":42,"extra":{"a":1}}"#,
    );
    assert_eq!(ready.port, 27321);
}

#[test]
fn the_reason_names_the_field_and_never_its_value() {
    let reason =
        malformed(r#"{"type":"SERVER_READY","port":0,"token":"tok-secret","hostSecret":"s"}"#);
    assert!(!reason.contains("tok-secret"));
}

#[test]
fn rejects_every_other_line() {
    for line in [
        r#"{"level":30,"msg":"Server listening","port":27321}"#,
        r#"{"type":"SOMETHING_ELSE","port":27321}"#,
        "TypeError: cannot read property of undefined",
        "    at Object.<anonymous> (/app/index.js:1:1)",
        "",
        "{",
    ] {
        assert!(
            parse_server_ready(line).is_none(),
            "should not parse as a handshake: {line}"
        );
    }
}

#[test]
fn server_ready_carries_the_host_secret_for_the_host_only() {
    let ready =
        ready(r#"{"type":"SERVER_READY","port":27321,"token":"abc","hostSecret":"s3cret"}"#);
    assert_eq!(ready.host_secret, "s3cret");
    assert_eq!(ready.token, "abc");
}

/// What the stdout loop does with each line, in order, as a short name.
fn read_all(gate: &mut HandshakeGate, lines: &[&str]) -> Vec<String> {
    lines
        .iter()
        .map(|line| match gate.read(line) {
            StdoutLine::Dropped { first } => format!("dropped first={first}"),
            StdoutLine::Ready(ready) => format!("ready {}", ready.port),
            StdoutLine::MalformedHandshake(reason) => format!("malformed {reason}"),
            StdoutLine::Other => "other".to_string(),
        })
        .collect()
}

#[test]
fn start_up_lines_after_the_handshake_are_dropped_and_noted_once() {
    let ready = r#"{"type":"SERVER_READY","port":1,"token":"t","hostSecret":"s"}"#;
    let failed = r#"{"type":"STARTUP_FAILED","code":"STORE_STAGE_FAILED","message":"m"}"#;
    let migrating = r#"{"type":"STORE_MIGRATING","phase":"vacuum","stage":null,"backupFile":null}"#;
    let log = r#"{"level":30,"msg":"Query finished"}"#;
    let second = r#"{"type":"SERVER_READY","port":2,"token":"u","hostSecret":"v"}"#;
    let second_malformed = r#"{"type":"SERVER_READY","token":"u"}"#;
    let mut gate = HandshakeGate::default();
    // Before the handshake the start-up lines go through to `startup::handle_line`.
    assert_eq!(
        read_all(&mut gate, &[failed, migrating, log]),
        ["other", "other", "other"]
    );
    assert_eq!(
        read_all(
            &mut gate,
            &[
                ready,
                failed,
                migrating,
                ready,
                second,
                second_malformed,
                log,
                "plain text"
            ]
        ),
        [
            "ready 1",
            "dropped first=true",
            "dropped first=false",
            "dropped first=false",
            // A second handshake, even a malformed one, is dropped and never logged.
            "dropped first=false",
            "dropped first=false",
            "other",
            "other",
        ]
    );
}

#[test]
fn a_malformed_handshake_before_a_good_one_is_ignored() {
    // The first COMPLETE handshake counts. A malformed one is logged by its reason alone, and the
    // loop keeps waiting.
    let bad_port = r#"{"type":"SERVER_READY","port":70000,"token":"t","hostSecret":"s"}"#;
    let no_token = r#"{"type":"SERVER_READY","port":27321,"hostSecret":"s"}"#;
    let good = r#"{"type":"SERVER_READY","port":27321,"token":"t","hostSecret":"s"}"#;
    let mut gate = HandshakeGate::default();
    assert_eq!(
        read_all(&mut gate, &[bad_port, no_token, good, good]),
        [
            "malformed port",
            "malformed token",
            "ready 27321",
            "dropped first=true"
        ]
    );
}

#[test]
fn the_sidecar_is_told_the_shutdown_grace() {
    // `hostWatch.ts` reads this name and ends its own deadline before the grace runs out.
    assert_eq!(SHUTDOWN_GRACE_ENV, "MONGHOUL_SHUTDOWN_GRACE_MS");
    assert_eq!(shutdown_grace_ms(), "1500");
}

/// The connection the host hands the renderer, as the stdout thread finds it at EOF.
struct Saved {
    port: Mutex<Option<u16>>,
    token: Mutex<Option<String>>,
    host_secret: Mutex<Option<String>>,
}

fn saved(ready: bool) -> Saved {
    Saved {
        port: Mutex::new(ready.then_some(27321)),
        token: Mutex::new(ready.then(|| "token".to_string())),
        host_secret: Mutex::new(ready.then(|| "secret".to_string())),
    }
}

fn close(saved: &Saved, stop_requested: bool) -> SidecarExit {
    on_stdout_closed(
        &saved.port,
        &saved.token,
        &saved.host_secret,
        stop_requested,
    )
}

fn is_cleared(saved: &Saved) -> bool {
    saved.port.lock().unwrap().is_none()
        && saved.token.lock().unwrap().is_none()
        && saved.host_secret.lock().unwrap().is_none()
}

#[test]
fn an_exit_after_the_handshake_clears_the_saved_connection() {
    // A window that asks `get_server_port` after this must not get the dead sidecar's port, and
    // a port the OS hands to another process must not get the token.
    let state = saved(true);
    assert_eq!(close(&state, false), SidecarExit::Stopped);
    assert!(is_cleared(&state));
}

#[test]
fn a_stop_the_host_asked_for_is_not_a_stopped_sidecar() {
    let state = saved(true);
    assert_eq!(close(&state, true), SidecarExit::Requested);
    assert!(is_cleared(&state));
}

#[test]
fn an_exit_before_the_handshake_is_a_failed_start() {
    // `startup::report_exit` tells the renderer; a stop asked for during the start is the same.
    for stop_requested in [false, true] {
        let state = saved(false);
        assert_eq!(close(&state, stop_requested), SidecarExit::BeforeReady);
        assert!(is_cleared(&state));
    }
}

#[test]
fn a_stopped_sidecar_is_the_failure_a_later_webview_reads() {
    let mut status = StartupStatus {
        data_dir: Some("/data".to_string()),
        ..StartupStatus::default()
    };
    record_stop(&mut status);
    let failure = status.failure.expect("a failure");
    assert_eq!(failure.code, SIDECAR_STOPPED);
    assert_eq!(failure.data_dir.as_deref(), Some("/data"));
    assert_eq!(failure.message, None);
}
