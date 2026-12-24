//! The Rust host's tests: the deterministic helpers, asserted without a running app.
//!
//! Nothing here spawns the sidecar, opens a window or reads the machine id. Those need a host,
//! and a test that needs a host is an integration test with a different cost.
//!
//! A separate file rather than an inline `#[cfg(test)] mod tests`, so the assertions do not sit
//! between `run()` and the next reader of `lib.rs`.

use super::dialog_grant::{
    DIRECTORY_PURPOSE, OPEN_PURPOSE, SAVE_PURPOSE, grant_request, parse_grant_response,
    request_grant,
};
use super::secret_key::{KeySource, fingerprint, keyring_target, with_timeout};
use super::sidecar::{
    SidecarExitGuard, format_pino_message, lossy_lines, parse_server_ready, pino_level,
};
use super::startup::{
    SIDECAR_EXITED, StartupFailure, StartupStatus, StoreMigrating, exit_failure,
    parse_startup_failed, parse_store_migrating,
};
use super::{
    dev_data_dir, fingerprint_from_lookup, fingerprint_from_machine_id, is_log_file,
    redact_deep_link,
};
use base64::Engine as _;
use serde_json::json;
use std::time::Duration;

// The same pipe and the same contract as the handshake: accept the line, reject everything else.

#[test]
fn parses_store_migrating_and_startup_failed_lines() {
    assert_eq!(
        parse_store_migrating(
            r#"{"type":"STORE_MIGRATING","phase":"stage","stage":"m01-connections-identity","backupFile":"monghoul.db"}"#
        ),
        Some(StoreMigrating {
            phase: "stage".into(),
            stage: Some("m01-connections-identity".into()),
            backup_file: Some("monghoul.db".into()),
        })
    );
    // The sidecar writes null for a phase with no stage and no backup.
    assert_eq!(
        parse_store_migrating(
            r#"{"type":"STORE_MIGRATING","phase":"vacuum","stage":null,"backupFile":null}"#
        ),
        Some(StoreMigrating {
            phase: "vacuum".into(),
            stage: None,
            backup_file: None
        })
    );
    assert_eq!(
        parse_startup_failed(
            r#"{"type":"STARTUP_FAILED","code":"STORE_STAGE_FAILED","message":"Migration stage m09 failed.","backupFile":"backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db","appVersion":null,"dataDir":"C:\\Users\\a\\AppData\\Roaming\\com.monghoul.app"}"#
        ),
        Some(StartupFailure {
            code: "STORE_STAGE_FAILED".into(),
            message: Some("Migration stage m09 failed.".into()),
            backup_file: Some("backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db".into()),
            app_version: None,
            data_dir: Some(r"C:\Users\a\AppData\Roaming\com.monghoul.app".into()),
        })
    );
}

#[test]
fn rejects_a_startup_failed_line_without_a_code() {
    // Falls through to the log, as a malformed handshake does.
    for line in [
        r#"{"type":"STARTUP_FAILED","message":"no code"}"#,
        r#"{"type":"STARTUP_FAILED","code":"","message":"an empty code"}"#,
        r#"{"type":"STARTUP_FAILED","code":42}"#,
    ] {
        assert!(
            parse_startup_failed(line).is_none(),
            "should not parse: {line}"
        );
    }
}

#[test]
fn rejects_a_store_migrating_line_without_a_known_phase() {
    for line in [
        r#"{"type":"STORE_MIGRATING"}"#,
        r#"{"type":"STORE_MIGRATING","phase":"defrag"}"#,
        r#"{"type":"STORE_MIGRATING","phase":null}"#,
    ] {
        assert!(
            parse_store_migrating(line).is_none(),
            "should not parse: {line}"
        );
    }
}

#[test]
fn the_new_lines_reject_every_other_line() {
    for line in [
        r#"{"level":30,"msg":"STORE_MIGRATING is mentioned in a log line"}"#,
        r#"{"level":50,"msg":"STARTUP_FAILED","code":"STORE_STAGE_FAILED"}"#,
        r#"{"type":"SERVER_READY","port":27321,"token":"abc"}"#,
        r#"{"type":"STARTUP_FAILED_LATER","code":"X"}"#,
        "STARTUP_FAILED STORE_STAGE_FAILED",
        "",
    ] {
        assert!(
            parse_store_migrating(line).is_none(),
            "not a migration line: {line}"
        );
        assert!(
            parse_startup_failed(line).is_none(),
            "not a failure line: {line}"
        );
    }
    // And the handshake parse does not take them.
    assert!(parse_server_ready(r#"{"type":"STORE_MIGRATING","phase":"copy"}"#).is_none());
    assert!(parse_server_ready(r#"{"type":"STARTUP_FAILED","code":"X"}"#).is_none());
}

#[test]
fn an_exit_without_a_line_is_sidecar_exited() {
    let failure = StartupFailure::exited(Some("/data".into()));
    assert_eq!(failure.code, SIDECAR_EXITED);
    assert_eq!(failure.message, None);
    assert_eq!(failure.backup_file, None);
    // The renderer reads camelCase keys.
    let json = serde_json::to_value(&failure).expect("serialize");
    assert_eq!(
        json,
        json!({
            "code": "SIDECAR_EXITED",
            "message": null,
            "backupFile": null,
            "appVersion": null,
            "dataDir": "/data"
        })
    );
}

#[test]
fn an_exit_reports_sidecar_exited_only_when_no_failure_came_first() {
    let mut status = StartupStatus {
        data_dir: Some("/data".into()),
        ..StartupStatus::default()
    };
    assert_eq!(
        exit_failure(&status),
        Some(StartupFailure::exited(Some("/data".into())))
    );

    // The sidecar's own STARTUP_FAILED came first: the exit adds nothing, so the renderer keeps
    // the code, the message and the backup.
    status.failure =
        parse_startup_failed(r#"{"type":"STARTUP_FAILED","code":"STORE_STAGE_FAILED"}"#);
    assert_eq!(exit_failure(&status), None);
}

#[test]
fn formats_a_bare_message() {
    let entry = json!({"level":30,"time":1,"pid":2,"hostname":"h","msg":"hello"});
    assert_eq!(format_pino_message(&entry), "hello");
}

#[test]
fn appends_context_fields_and_skips_pino_metadata() {
    let out = format_pino_message(&json!({
        "level": 30, "time": 1, "pid": 2, "hostname": "h", "v": 1,
        "msg": "connected", "port": 27321, "ok": true, "note": (),
    }));
    // Membership rather than a rendered string, so this does not pin serde_json's map ordering.
    assert!(out.starts_with("connected {"), "got: {out}");
    for part in ["port=27321", "ok=true", "note=null"] {
        assert!(out.contains(part), "missing {part} in: {out}");
    }
    for meta in ["level=", "time=", "pid=", "hostname=", "v="] {
        assert!(!out.contains(meta), "leaked pino metadata {meta} in: {out}");
    }
}

#[test]
fn skips_nested_objects_and_arrays_to_stay_one_line() {
    let out = format_pino_message(&json!({
        "msg": "query", "filter": {"a": 1}, "tags": [1, 2], "db": "test"
    }));
    assert_eq!(out, "query {db=test}");
}

#[test]
fn survives_an_entry_with_no_msg() {
    assert_eq!(format_pino_message(&json!({"level":30})), "");
    assert_eq!(
        format_pino_message(&json!({"level":30,"db":"x"})),
        " {db=x}"
    );
}

#[test]
fn truncates_a_long_string_by_characters_not_bytes() {
    // `{:.80}` is a CHARACTER precision, so the guard must count characters too. A byte count
    // would glue `...` onto a 50-glyph multi-byte string that comes out untruncated.
    let ascii = "a".repeat(100);
    let out = format_pino_message(&json!({"msg": "m", "s": ascii}));
    assert!(out.ends_with("...}"), "got: {out}");
    assert_eq!(out.matches('a').count(), 80);

    // 50 four-byte glyphs: 200 bytes, 50 characters. Under the limit, so untouched.
    let wide = "\u{1F600}".repeat(50);
    let out = format_pino_message(&json!({"msg": "m", "s": wide.clone()}));
    assert_eq!(out, format!("m {{s={wide}}}"));
    assert!(!out.contains("..."));
}

#[test]
fn formats_a_non_object_entry_as_an_empty_message() {
    // `as_object()` is `None` for a JSON array or scalar, and a line like `[1,2]` is valid JSON,
    // so this path is reachable from real sidecar output.
    assert_eq!(format_pino_message(&json!([1, 2])), "");
    assert_eq!(format_pino_message(&json!("plain")), "");
}

#[test]
fn maps_every_pino_level() {
    assert_eq!(pino_level(Some(10)), log::Level::Trace);
    assert_eq!(pino_level(Some(20)), log::Level::Debug);
    assert_eq!(pino_level(Some(30)), log::Level::Info);
    assert_eq!(pino_level(Some(40)), log::Level::Warn);
    assert_eq!(pino_level(Some(50)), log::Level::Error);
    // Fatal has no `log` equivalent and must not be quieter than error.
    assert_eq!(pino_level(Some(60)), log::Level::Error);
}

#[test]
fn treats_an_unknown_or_missing_level_as_info() {
    // Info rather than trace or debug on purpose: an unrecognised level must not be filtered out
    // of the log by the default level filter.
    assert_eq!(pino_level(None), log::Level::Info);
    assert_eq!(pino_level(Some(0)), log::Level::Info);
    assert_eq!(pino_level(Some(35)), log::Level::Info);
    assert_eq!(pino_level(Some(999)), log::Level::Info);
}

// A COMPATIBILITY surface, not an implementation detail: telemetry identifies a device by this
// mapping, so changing it makes every device look new.

#[test]
fn derives_a_32_char_lowercase_hex_fingerprint() {
    let fp = fingerprint_from_machine_id("some-machine-id");
    assert_eq!(fp.len(), 32);
    assert!(
        fp.chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
}

#[test]
fn is_the_first_32_chars_of_the_sha256_hex() {
    // A known vector guards the whole chain — hashing, hex encoding, and the 32-char cut.
    // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    assert_eq!(
        fingerprint_from_machine_id(""),
        "e3b0c44298fc1c149afbf4c8996fb924"
    );
}

#[test]
fn is_stable_and_distinct() {
    assert_eq!(
        fingerprint_from_machine_id("device-a"),
        fingerprint_from_machine_id("device-a")
    );
    assert_ne!(
        fingerprint_from_machine_id("device-a"),
        fingerprint_from_machine_id("device-b")
    );
}

#[test]
fn a_machine_id_that_reads_keeps_its_fingerprint() {
    // The identity of every install whose lookup works must not change.
    assert_eq!(
        fingerprint_from_lookup(Ok("some-machine-id".to_string())),
        Some(fingerprint_from_machine_id("some-machine-id"))
    );
    assert_eq!(
        fingerprint_from_lookup(Ok(" id with spaces\n".to_string())),
        Some(fingerprint_from_machine_id(" id with spaces\n"))
    );
}

#[test]
fn a_failed_lookup_has_no_fingerprint() {
    // It used to hash the literal "unknown", so every such machine shared one telemetry
    // identity. With none, the sidecar falls back to the random device id in its store.
    assert_eq!(
        fingerprint_from_lookup(Err("no machine id".to_string())),
        None
    );
    assert_eq!(fingerprint_from_lookup(Ok(String::new())), None);
    assert_eq!(fingerprint_from_lookup(Ok(" \n".to_string())), None);
}

// An earlier version's `monghoul://activate-license?license_key=...` link carries a secret, so a
// deep link reaches `sidecar.log` without its parameters.

#[test]
fn strips_the_query_string_from_a_deep_link() {
    assert_eq!(
        redact_deep_link("monghoul://activate-license?license_key=SECRET-KEY-1234"),
        "monghoul://activate-license?<redacted>"
    );
}

#[test]
fn keeps_a_deep_link_that_carries_no_parameters() {
    assert_eq!(redact_deep_link("monghoul://open"), "monghoul://open");
}

#[test]
fn redacts_a_payload_that_arrives_as_a_json_array() {
    // Tauri hands the listener a JSON-encoded payload, not a bare string. Cutting at the first
    // `?` covers that shape too, at the cost of the closing bracket, which no reader needs.
    assert_eq!(
        redact_deep_link("[\"monghoul://activate-license?license_key=SECRET\"]"),
        "[\"monghoul://activate-license?<redacted>"
    );
}

#[test]
fn the_key_fingerprint_is_32_hex_characters() {
    let fp = fingerprint("bm90LWEtcmVhbC1rZXktYnV0LWl0LWlzLTMyLWJ5dGVzIQ==").unwrap();
    assert_eq!(fp.len(), 32);
    assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
}

#[test]
fn the_key_fingerprint_is_stable_and_distinguishes_keys() {
    assert_eq!(fingerprint("AAAA"), fingerprint("AAAA"));
    assert_ne!(fingerprint("AAAA"), fingerprint("BBBB"));
}

/// The sidecar hashes the DECODED bytes and stores that in `ui_state.secret_key_id`. A hash of the
/// base64 TEXT would not match the number the database holds, and the host's log line exists to
/// tell a key mismatch apart from a missing key.
#[test]
fn the_key_fingerprint_matches_the_sidecar_by_hashing_the_decoded_bytes() {
    // 32 bytes of 0x03, and the value `platform/secrets/secretKey.ts` derives from them. Pinned as a
    // literal so a change on either side has to be a deliberate change to both.
    let key_b64 = base64::engine::general_purpose::STANDARD.encode([3u8; 32]);
    let expected = {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest([3u8; 32]);
        let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
        hex[..32].to_string()
    };
    assert_eq!(fingerprint(&key_b64), Some(expected));
}

#[test]
fn a_value_that_does_not_decode_has_no_fingerprint() {
    assert_eq!(fingerprint("not base64!!"), None);
}

#[test]
fn the_key_source_labels_match_what_the_sidecar_reads() {
    // The sidecar compares these strings literally, and shows "protected by your system keychain"
    // for exactly one of them. A rename here silently downgrades what the UI claims.
    assert_eq!(KeySource::Keychain.as_str(), "keychain");
    assert_eq!(KeySource::DevFile.as_str(), "devfile");
}

/// A debug build must not share the installed app's profile.
///
/// `app_data_dir()` resolves through the bundle identifier and there is one identifier, so the
/// suffix is the only thing keeping `bun run dev` out of the user's real store. The two
/// builds take different keys, run different schemas, and hold different data.
#[test]
fn the_dev_data_dir_is_a_sibling_of_the_real_one() {
    use std::path::{Path, PathBuf};

    let real = Path::new("/home/dev/.config/com.monghoul.app");
    let dev = dev_data_dir(real);
    assert_eq!(dev, PathBuf::from("/home/dev/.config/com.monghoul.app-dev"));
    // A sibling, not a child: a child would still sit inside the directory being restricted and
    // would be swept up by anything that walks the real profile.
    assert_eq!(dev.parent(), real.parent());
    assert_ne!(dev, real);
}

#[test]
fn the_dev_data_dir_never_answers_the_real_one_for_an_odd_path() {
    use std::path::Path;

    // A path with no final component cannot be suffixed. Nesting is the fallback, and the one
    // thing that must hold either way is that it is not the shared directory.
    for odd in ["/", "."] {
        let dir = Path::new(odd);
        assert_ne!(dev_data_dir(dir), dir.to_path_buf());
    }
}

/// `MONGHOUL_KEYRING` names which credential store to use.
///
/// It exists for a measured failure: a Linux Secret Service that is RUNNING and still refuses every
/// read, because the crate addresses the default collection and the session has none. The variable
/// points at one that exists. The blank cases matter because `MONGHOUL_KEYRING=` in a shell profile
/// must not address a collection with no name — that would write the key somewhere the next launch
/// cannot find, which looks exactly like a keychain that lost its entry.
#[test]
fn the_keyring_target_is_the_trimmed_name_or_nothing() {
    assert_eq!(keyring_target(Some("login")), Some("login"));
    assert_eq!(keyring_target(Some("  login  ")), Some("login"));
    assert_eq!(keyring_target(None), None);
    for blank in [
        "", "   ", "	", "
",
    ] {
        assert_eq!(
            keyring_target(Some(blank)),
            None,
            "blank {blank:?} must read as unset"
        );
    }
}

/// A keychain read must not be able to hang the whole application.
///
/// It runs inside Tauri's `setup`, before the window exists and before the sidecar is spawned. On
/// Ubuntu 24.04 a Secret Service with no default collection answers a read by raising a GUI unlock
/// prompt and blocking until somebody answers it — measured, and it is why this bound exists.
/// Without the bound, a session where nothing answers gets an app with no window and nothing in
/// the log.
#[test]
fn a_blocked_credential_store_gives_up_instead_of_hanging() {
    use std::time::{Duration, Instant};

    let started = Instant::now();
    let answer = with_timeout(Duration::from_millis(50), || {
        std::thread::sleep(Duration::from_secs(30));
        "a key that never arrives"
    });
    assert_eq!(answer, None);
    // Returned on the timeout rather than on the work finishing.
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "took {:?}",
        started.elapsed()
    );
}

#[test]
fn a_store_that_answers_in_time_gives_its_answer() {
    use std::time::Duration;

    assert_eq!(
        with_timeout(Duration::from_secs(30), || Some("key")),
        Some(Some("key"))
    );
    // The inner None — a store that answered "no key" — is not the timeout, and the caller has to
    // be able to tell those apart to log the right sentence.
    assert_eq!(
        with_timeout(Duration::from_secs(30), || None::<&str>),
        Some(None)
    );
}

// Which files the 0600 sweep is responsible for. The sweep itself is unix-only and needs a real
// directory; this is the decision inside it, and it holds on every platform.

#[test]
fn every_log_file_is_swept_not_one_name() {
    use std::path::Path;

    // The live file, a rotation the log plugin made, and the name older builds wrote beside it.
    // A rotated file holds the same history as the one it replaced, which is why the sweep is
    // not about `sidecar.log`.
    assert!(is_log_file(Path::new("/var/log/monghoul/sidecar.log")));
    assert!(is_log_file(Path::new(
        "/var/log/monghoul/sidecar_2026-09-10.log"
    )));
    assert!(is_log_file(Path::new("/var/log/monghoul/Monghoul.log")));
}

#[test]
fn anything_else_in_the_directory_is_left_alone() {
    use std::path::Path;

    // The sweep runs on a timer over a directory whose contents it does not own, so it touches
    // the mode of what it is responsible for and nothing else. A compressed archive is somebody
    // else's file, and the directory itself must keep 0700 rather than take 0600.
    assert!(!is_log_file(Path::new("/var/log/monghoul/sidecar.log.gz")));
    assert!(!is_log_file(Path::new("/var/log/monghoul/notes.txt")));
    assert!(!is_log_file(Path::new("/var/log/monghoul")));
}

// The grant request is the only HTTP the host sends, so its bytes and the parse of the answer are
// pinned here. A refused or failed request must answer an error, never a path without a grant.

#[test]
fn the_grant_request_carries_the_secret_header_and_a_json_body() {
    let request = grant_request(4321, "s3cret", "C:\\data\\in \"x\".json", "read");
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    let lines: Vec<&str> = head.split("\r\n").collect();
    assert_eq!(lines[0], "POST /host/dialog-grant HTTP/1.1");
    assert!(lines.contains(&"Host: 127.0.0.1:4321"));
    assert!(lines.contains(&"X-Monghoul-Host-Secret: s3cret"));
    assert!(lines.contains(&"Connection: close"));
    assert!(lines.contains(&format!("Content-Length: {}", body.len()).as_str()));
    // The path is JSON-escaped, so a quote or a backslash in it cannot break the body.
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(body).unwrap(),
        json!({ "path": "C:\\data\\in \"x\".json", "purpose": "read" })
    );
}

#[test]
fn a_200_response_answers_its_grant() {
    let response =
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"grant\":\"abc_-1\"}";
    assert_eq!(parse_grant_response(response), Ok("abc_-1".to_string()));
}

#[test]
fn a_refused_or_malformed_response_answers_an_error() {
    assert_eq!(
        parse_grant_response("HTTP/1.1 401 Unauthorized\r\n\r\n{\"error\":\"Unauthorized\"}"),
        Err("The sidecar refused the grant with status 401".to_string())
    );
    assert_eq!(
        parse_grant_response("HTTP/1.1 200 OK\r\n\r\n{\"other\":1}"),
        Err("The grant response has no grant".to_string())
    );
    assert_eq!(
        parse_grant_response("HTTP/1.1 200 OK\r\n\r\nnot json"),
        Err("The grant response has no grant".to_string())
    );
    assert_eq!(
        parse_grant_response("HTTP/1.1 200 OK"),
        Err("The grant response has no body".to_string())
    );
    assert_eq!(
        parse_grant_response("\r\n\r\n{}"),
        Err("The grant response has no status".to_string())
    );
}

#[test]
fn the_grant_request_reaches_a_loopback_server_and_reads_its_answer() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut received = Vec::new();
        let mut buffer = [0u8; 1024];
        // Read until the body named by Content-Length is in.
        loop {
            let n = stream.read(&mut buffer).unwrap();
            received.extend_from_slice(&buffer[..n]);
            let text = String::from_utf8_lossy(&received).to_string();
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let length: usize = head
                    .lines()
                    .find_map(|line| line.strip_prefix("Content-Length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                if body.len() >= length {
                    break;
                }
            }
        }
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 15\r\n\r\n{\"grant\":\"g-1\"}")
            .unwrap();
        String::from_utf8(received).unwrap()
    });
    assert_eq!(
        request_grant(
            port,
            "s3cret",
            "/data/in.json",
            "write",
            Duration::from_secs(5)
        ),
        Ok("g-1".to_string())
    );
    let received = server.join().unwrap();
    assert!(received.contains("X-Monghoul-Host-Secret: s3cret"));
    assert!(received.ends_with("{\"path\":\"/data/in.json\",\"purpose\":\"write\"}"));
}

#[test]
fn a_grant_request_to_a_closed_port_answers_an_error() {
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let answer = request_grant(
        port,
        "s3cret",
        "/data/in.json",
        "read",
        Duration::from_secs(5),
    );
    assert!(
        answer
            .unwrap_err()
            .starts_with("The host request could not connect")
    );
}

#[test]
fn the_content_length_counts_bytes_for_a_non_ascii_path() {
    let request = grant_request(4321, "s3cret", "/дані/файл.json", "read");
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    assert!(body.len() > body.chars().count());
    assert!(head.contains(&format!("Content-Length: {}", body.len())));
}

#[test]
fn a_sidecar_that_never_answers_times_out_with_an_error() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    // Accept and hold the connection open, answering nothing.
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        drop(stream);
    });
    let started = std::time::Instant::now();
    let answer = request_grant(
        port,
        "s3cret",
        "/data/in.json",
        "read",
        Duration::from_millis(300),
    );
    assert!(
        answer
            .unwrap_err()
            .starts_with("The host response could not be read")
    );
    assert!(started.elapsed() < Duration::from_millis(1200));
    server.join().unwrap();
}

#[test]
fn each_command_asks_for_its_own_purpose_and_the_sidecar_knows_all_three() {
    assert_eq!(
        [OPEN_PURPOSE, SAVE_PURPOSE, DIRECTORY_PURPOSE],
        ["read", "write", "directory"]
    );
    let store = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/sidecar/platform/dialogGrants.ts"),
    )
    .unwrap();
    assert!(
        store.contains("export const GRANT_PURPOSES = ['read', 'write', 'directory'] as const;")
    );
}

/// `cleanup_before_exit` clears the app's resource table, and on the Windows update path that is
/// the only cleanup before `std::process::exit(0)`. The guard has to run its closure there, once.
/// `ResourceTable::clear` is private to Tauri, so this drops the table, which lets go of every
/// resource the same way.
#[test]
fn sidecar_exit_guard_runs_when_the_resource_table_lets_go() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let stops = Arc::new(AtomicUsize::new(0));
    let counter = stops.clone();
    let mut table = tauri::ResourceTable::default();
    table.add(SidecarExitGuard(move || {
        counter.fetch_add(1, Ordering::SeqCst);
    }));
    assert_eq!(stops.load(Ordering::SeqCst), 0);

    drop(table);

    assert_eq!(stops.load(Ordering::SeqCst), 1);
}

// The test binary runs outside any package, so this pins the "no package" answer. Without it a
// wrong return-code check would turn off the updater for every website install.
#[test]
fn an_unpackaged_process_is_not_in_a_package() {
    assert!(!crate::msix::in_package());
}

// Outside a package the app keeps its usual folders. A wrong answer here would move every website
// install's data to a folder that does not exist.
#[test]
fn an_unpackaged_process_has_no_package_data_dir() {
    assert_eq!(crate::msix::package_data_dir(), None);
}

// The package's data and its logs sit in the package's LocalState folder, not in the
// `com.monghoul.app` folders a website install uses.
#[test]
fn the_package_folders_are_under_its_local_state() {
    let local = Path::new("C:/Users/a/AppData/Local");
    let dir = crate::msix::package_data_dir_in(local, "BohdanKontsedal.Monghoul_3jmwebza42b7j");
    assert_eq!(
        dir,
        local
            .join("Packages")
            .join("BohdanKontsedal.Monghoul_3jmwebza42b7j")
            .join("LocalState")
    );
    assert_eq!(crate::msix::log_dir(&dir), dir.join("logs"));
}

use super::dialog_grant::folder_access_answer;
use std::path::Path;

#[test]
fn a_cancelled_folder_dialog_answers_cancelled() {
    assert_eq!(
        folder_access_answer(Path::new("/tmp/data"), None),
        "cancelled"
    );
}

#[test]
fn the_folder_of_the_file_answers_granted() {
    let folder = Path::new("/no/such/folder");
    assert_eq!(folder_access_answer(folder, Some(folder)), "granted");
}

#[test]
fn another_folder_answers_other_folder() {
    let folder = Path::new("/no/such/folder");
    assert_eq!(
        folder_access_answer(folder, Some(Path::new("/no/such"))),
        "other-folder"
    );
}

// macOS gives `/var` and `/private/var` for one folder. The canonical paths decide. The test
// makes a symlink, so it runs on Unix only.
#[cfg(unix)]
#[test]
fn two_spellings_of_one_folder_answer_granted() {
    let real = std::fs::canonicalize(std::env::temp_dir()).unwrap();
    let link = std::env::temp_dir().join(format!("monghoul-folder-access-{}", std::process::id()));
    let _ = std::fs::remove_file(&link);
    std::os::unix::fs::symlink(&real, &link).unwrap();
    assert_eq!(folder_access_answer(&real, Some(&link)), "granted");
    let _ = std::fs::remove_file(&link);
}

// One bad byte must not end the read of the sidecar's output: the pipe would fill and block it.
#[test]
fn reads_past_a_line_that_is_not_utf8() {
    let pipe: &[u8] = b"first\r\nbad \xff byte\n\nlast";
    let lines: Vec<String> = lossy_lines(pipe).collect();
    assert_eq!(lines, ["first", "bad \u{fffd} byte", "", "last"]);
}
