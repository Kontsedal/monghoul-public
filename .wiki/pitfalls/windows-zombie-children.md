---
title: Windows needs a job object to end the sidecar when the shell dies
type: pitfall
covers:
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/platform/hostWatch.ts @c2d1db798bc5
edges:
  - {type: related, target: ../modules/tauri-shell.md}
  - {type: related, target: ../modules/sidecar-bootstrap.md}
last_verified: 2026-12-23
confidence: medium
---

# Windows needs a job object to end the sidecar when the shell dies

The Tauri shell starts the sidecar as a child process. When the shell exits or crashes, the sidecar
must end too, or a `server.exe` stays behind. Three layers do that, and each one covers a case that
the others miss. Do not remove one because another looks enough:

1. **Tauri's `RunEvent::Exit` handler** calls `kill_sidecar()`. It closes the sidecar's stdin, which runs `gracefulShutdown('stdin-closed')` in `app.ts`, called by `watchHost` (`platform/hostWatch.ts`). The handler then waits up to 1.5 seconds (`SHUTDOWN_GRACE`), and calls `child.kill()` + `child.wait()` if the sidecar has not exited. Works on the normal-exit path. An update on Windows exits without `RunEvent::Exit`. There, `SidecarExitGuard` calls `kill_sidecar()` when Tauri clears its resource table.
2. **The sidecar's orphan watchdog** (in `watchHost`, `platform/hostWatch.ts`). Every 5 seconds, it calls `process.kill(parentPid, 0)` to check the parent's still alive. If not, runs `gracefulShutdown('orphan')`. Catches the case where Tauri dies and signals don't propagate.
3. **Windows job object** (in `sidecar.rs::assign_process_to_job`) assigns the sidecar to a job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. The handle is intentionally leaked so Windows closes it (and kills the entire job, including workers) when the Tauri process exits, **even on crash**.

What each layer covers:

| Scenario | Tauri exit handler | Orphan watchdog | Windows job object |
|---|---|---|---|
| Tauri exits cleanly | ✅ kills sidecar | not needed | ✅ (closes handle on exit) |
| Tauri crashes hard (POSIX) | ❌ (no handler runs) | ✅ next interval | n/a |
| Tauri crashes hard (Windows) | ❌ | ❌ — signals don't propagate the same way | ✅ |
| User force-kills Tauri (POSIX) | ❌ | ✅ next interval | n/a |
| User force-kills Tauri (Windows) | ❌ | **unreliable** | ✅ |
| Worker thread spawned by sidecar | indirect (sidecar exit cascades) | indirect | ✅ — it ends with the sidecar process |

## Why the watchdog alone fails on Windows

`process.kill(pid, 0)` semantics on Windows are different from POSIX:

- On POSIX, signal 0 is a presence check. `process.kill(pid, 0)` throws `ESRCH` if the pid is dead.
- On Windows, the underlying ABI doesn't have signal 0. The Node-Bun shim may report success even after the parent is gone (depending on Windows version and process privileges). It can also fail to detect a force-killed parent because Windows recycles PIDs aggressively.

The watchdog *helps* on Windows but isn't load-bearing there.

## Why the Tauri exit handler alone fails

If Tauri crashes (segfault, OOM kill) the `RunEvent::Exit` handler doesn't run. Nothing then tells the sidecar to stop, and an orphaned child goes on running. The shell's end of the
sidecar's stdin pipe closes when the shell dies, so the stdin watcher can fire too. No test kills the
shell to prove that, so do not count on it.

The code does not show the OS and runtime behaviour in this section and the one above, and this page cites no measurement of it. That is why the page is `confidence: medium`.

## How to apply

- **Don't remove any one of the three layers.** They're cheap (a 5s interval, a job-object handle leak, one call in the exit handler) and each covers a different failure mode.
- **New child processes spawned by the sidecar** are already covered on Windows because they inherit the job object. Do not start a child with `CREATE_BREAKAWAY_FROM_JOB`, which asks to leave the job.
- **New entry points that bypass the Tauri shell** (e.g. running the sidecar manually for dev) miss the job object. That's fine for dev, but a tail process from a stuck dev session can survive a terminal close. `kill` it explicitly.
- **Adding worker types** — they'll inherit the job object automatically. No additional plumbing needed for the kill-on-exit behavior.

## How to spot the issue

- Symptom: after force-killing Tauri or after a crash, `ps`/Task Manager shows a `server.exe` still alive. The script and data transfer workers are `worker_threads` inside it. The SQLite host is a child process of its own (`providers/sqlite/host/sqliteHostProcess.ts`), which gets an IPC `disconnect` when the sidecar ends.
- On POSIX: usually the orphan watchdog catches it within 5s. If not, the watchdog interval is off (check `hostWatch.ts` for changes to the 5000ms constant).
- On Windows: this should be impossible after assigning the job object. If it does happen, `assign_process_to_job` logged a `Failed to ...` warning at startup. Check the log.

## Related

- [modules/tauri-shell](../modules/tauri-shell.md) — `assign_process_to_job` implementation.
- [modules/sidecar-bootstrap](../modules/sidecar-bootstrap.md) — orphan watchdog implementation.
