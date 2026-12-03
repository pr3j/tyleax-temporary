//! The communication layer between the Tauri shell and the Python core
//! engine (core/main.py). Stage 1 spawns the core as a plain child process
//! and speaks the line-delimited JSON protocol documented in
//! core/engine/rpc_server.py over its stdin/stdout.
//!
//! Production packaging note: right now this shells out to a system
//! Python (see PYTHON_CANDIDATES below), which is right for development.
//! Before shipping a bundled build, this should spawn a PyInstaller-built
//! binary registered as a Tauri "external binary" (sidecar) instead, so
//! end users don't need a Python install. That's Stage 10 (Polish) work,
//! not Stage 1.
//!
//! Dev-build note: since `tauri build` output runs with an unpredictable
//! CWD, we embed the project root at compile time via
//! `env!("CARGO_MANIFEST_DIR")` so the binary can always find the
//! project's core/ directory and its .venv.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::LazyLock;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

/// Absolute path to the project root, compiled in at build time.
/// Resolves `{CARGO_MANIFEST_DIR}/../..` - i.e. from frontend/src-tauri/
/// up to the repo root.
static DEV_PROJECT_ROOT: LazyLock<PathBuf> = LazyLock::new(|| {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent()
        .expect("CARGO_MANIFEST_DIR has a parent")
        .parent()
        .expect("project root has a parent")
        .to_path_buf()
});

/// Whether this binary was compiled in debug mode. Debug builds (which
/// `tauri dev` uses) get a repo-relative data directory so the library
/// set up during development doesn't leak into installed builds. Release
/// builds let Python's `resolve_data_dir()` use the OS-standard per-user
/// app data directory instead (platformdirs.user_data_dir).
#[cfg(debug_assertions)]
const DEV_BUILD: bool = true;
#[cfg(not(debug_assertions))]
const DEV_BUILD: bool = false;

type PendingMap = Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, Value>>>>>;

fn bridge_error(code: &str, message: &str, reason: &str, suggestion: &str, retryable: bool) -> Value {
    json!({
        "code": code,
        "message": message,
        "reason": reason,
        "suggestion": suggestion,
        "retryable": retryable,
    })
}

/// Windows' official Python installer registers `python.exe` (and
/// usually `py.exe`, the version-selecting launcher) but not `python3`
/// - the opposite convention from macOS/Linux, where `python3` is the
/// reliable name and bare `python` may not exist at all. Stage 10 found
/// this the hard way: a user on Windows had everything installed
/// correctly and the app still couldn't start the core, because this
/// list used to be just `["python3"]`. Try the Unix-first name first,
/// then both Windows names, rather than assuming any one of them.
const PYTHON_CANDIDATES: &[&str] = &["python3", "python", "py"];

/// Tries to find a venv Python relative to the core entry point or
/// the compiled-in dev project root, then falls back to system Python.
/// Expected layout:
///   core/.venv/Scripts/python.exe   (Windows)
///   core/.venv/bin/python3          (macOS/Linux)
fn resolve_python(entry: &PathBuf) -> (PathBuf, String) {
    // 1. Venv alongside the entry point (works for `tauri dev`)
    if let Some(core_dir) = entry.parent() {
        let found = check_venv(&core_dir.join(".venv"));
        if let Some(path) = found {
            return path;
        }
    }

    // 2. Venv relative to the compiled-in dev project root (works for
    //    `tauri build` on the same machine where it was built)
    let dev_venv = DEV_PROJECT_ROOT.join("core").join(".venv");
    if dev_venv.exists() {
        let found = check_venv(&dev_venv);
        if let Some(path) = found {
            return path;
        }
    }

    // 3. Fall back to system Python candidates
    (PathBuf::from("__fallback__"), "system".into())
}

/// Checks a .venv directory for a Python executable on either platform.
fn check_venv(venv_dir: &PathBuf) -> Option<(PathBuf, String)> {
    let win_python = venv_dir.join("Scripts").join("python.exe");
    if win_python.exists() {
        return Some((win_python, "venv (Windows)".into()));
    }
    let unix_python = venv_dir.join("bin").join("python3");
    if unix_python.exists() {
        return Some((unix_python, "venv (Unix)".into()));
    }
    None
}

fn spawn_python_process(entry: &PathBuf, data_dir: Option<&PathBuf>) -> std::io::Result<(Child, String)> {
    let (python, origin) = resolve_python(entry);

    let configure = |cmd: &mut Command| {
        // On Windows `python.exe` is a console-subsystem binary, so without
        // this flag it would pop up a separate cmd window that stays open
        // for the whole run of the core engine. CREATE_NO_WINDOW just adds
        // a creation flag on the child process - no polling, no lags, and
        // no effect on the core's pipes, reads, or behavior.
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.arg(entry);
        if let Some(dd) = data_dir {
            cmd.arg(format!("--data-dir={}", dd.display()));
        }
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::inherit())
            .kill_on_drop(true);
    };

    if origin == "system" {
        let mut last_err = None;
        for candidate in PYTHON_CANDIDATES {
            let mut cmd = Command::new(candidate);
            configure(&mut cmd);
            match cmd.spawn() {
                Ok(child) => return Ok((child, format!("system ({candidate})"))),
                Err(err) => last_err = Some(err),
            }
        }
        Err(last_err.expect("PYTHON_CANDIDATES is non-empty, so at least one attempt was made"))
    } else {
        let mut cmd = Command::new(&python);
        configure(&mut cmd);
        cmd.spawn().map(|child| (child, origin))
    }
}
/// Shared application state (registered via `.manage()`). Holds the pipe to
/// the core's stdin and the table of requests awaiting a response.
///
/// Cloning a `CoreBridge` is cheap and shares the same underlying pipe and
/// pending-request table (both fields are already `Arc`-backed) - that's
/// what lets `spawn` hand a copy to its background task while the original
/// stays behind in Tauri's managed state.
#[derive(Clone)]
pub struct CoreBridge {
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    pending: PendingMap,
}

impl CoreBridge {
    pub fn new() -> Self {
        Self {
            stdin: Arc::new(Mutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Locates core/main.py. Tries, in order:
    ///   1. relative path from CWD (works for `tauri dev`)
    ///   2. bundled resource directory (works when resources config bundles core/)
    ///   3. compiled-in absolute dev path (works for `tauri build` on the
    ///      same machine)
    fn locate_core_entry(app: &AppHandle) -> PathBuf {
        // 1. Relative from CWD (tauri dev: CWD = frontend/src-tauri/)
        let dev_candidate = PathBuf::from("../../core/main.py");
        if dev_candidate.exists() {
            return dev_candidate;
        }

        // 2. Bundled resource (tauri build with resources config)
        if let Ok(resource_dir) = app.path().resource_dir() {
            let bundled = resource_dir.join("core").join("main.py");
            if bundled.exists() {
                return bundled;
            }
        }

        // 3. Compiled-in absolute dev path (tauri build, same machine)
        let abs_candidate = DEV_PROJECT_ROOT.join("core").join("main.py");
        if abs_candidate.exists() {
            return abs_candidate;
        }

        // Fall back to the dev-relative path even if it didn't exist at the
        // check above; the resulting spawn error will surface a clear,
        // actionable message rather than silently doing nothing.
        dev_candidate
    }

    /// Spawns the core process and starts the background task that reads
    /// its stdout, one line at a time, for the lifetime of the app.
    pub fn spawn(&self, app: AppHandle) {
        let entry = Self::locate_core_entry(&app);
        let bridge = self.clone();
        let app_for_task = app.clone();

        let data_dir: Option<PathBuf> = if DEV_BUILD {
            // Debug/dev build: use repo-relative data/ so the installed
            // app (release build) starts with a clean OS-standard dir.
            Some(DEV_PROJECT_ROOT.join("data"))
        } else {
            // Release/production build: let Python's resolve_data_dir()
            // use platformdirs.user_data_dir("Tyleax").
            None
        };

        tauri::async_runtime::spawn(async move {
            let mut child: Child = match spawn_python_process(&entry, data_dir.as_ref()) {
                Ok((c, _origin)) => c,
                Err(err) => {
                    let tried = PYTHON_CANDIDATES.join(", ");
                    let _ = app_for_task.emit(
                        "core:fatal",
                        bridge_error(
                            "core_spawn_failed",
                            "Could not start the Tyleax core engine.",
                            &format!("Tried {tried} at {:?}; last error: {err}", entry),
                            "Make sure Python 3.11+ is installed and on your PATH, then restart Tyleax.",
                            false,
                        ),
                    );
                    return;
                }
            };

            let stdin = child.stdin.take().expect("child stdin was piped");
            let stdout = child.stdout.take().expect("child stdout was piped");
            *bridge.stdin.lock().await = Some(stdin);

            let pending = bridge.pending.clone();
            let app_for_reader = app_for_task.clone();
            let mut lines = BufReader::new(stdout).lines();

            loop {
                match lines.next_line().await {
                    Ok(Some(line)) => {
                        if line.trim().is_empty() {
                            continue;
                        }
                        Self::handle_line(&line, &pending, &app_for_reader).await;
                    }
                    Ok(None) => {
                        let _ = app_for_reader.emit("core:disconnected", json!({}));
                        break;
                    }
                    Err(_) => break,
                }
            }

            // The read loop above only ends once the core's stdout has
            // closed - crashed, killed, or shut down. Any request that
            // was still waiting on a response at that point never gets
            // one; left alone, its oneshot::Sender would just sit in
            // `pending` forever. Reject them explicitly instead, so a
            // core_call() the frontend is awaiting fails fast with a
            // clear error rather than hanging indefinitely.
            let stranded: Vec<_> = pending.lock().await.drain().collect();
            for (_, tx) in stranded {
                let _ = tx.send(Err(bridge_error(
                    "core_disconnected",
                    "The Tyleax core engine stopped responding.",
                    "The connection to the engine process closed while this request was in flight.",
                    "Restart Tyleax. If this keeps happening, check data/logs/core.log.",
                    true,
                )));
            }

            let _ = child.wait().await;
        });
    }

    async fn handle_line(line: &str, pending: &PendingMap, app: &AppHandle) {
        let msg: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            // The core never writes non-JSON to stdout by design; if this
            // fires, surface it rather than silently dropping the line.
            Err(_) => {
                let _ = app.emit("core:log", line);
                return;
            }
        };

        if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
            let sender = pending.lock().await.remove(id);
            if let Some(tx) = sender {
                if let Some(error) = msg.get("error") {
                    let _ = tx.send(Err(error.clone()));
                } else {
                    let result = msg.get("result").cloned().unwrap_or(Value::Null);
                    let _ = tx.send(Ok(result));
                }
            }
            return;
        }

        if let Some(event) = msg.get("event").and_then(|v| v.as_str()) {
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            // Tauri refuses event names containing `.`, so `job.progress` is delivered as `job:progress`.
            let _ = app.emit(&tauri_event_name(event), data);
        }
    }

    /// Closes the pipe to the core's stdin. This is a graceful shutdown:
    /// core/main.py's `for line in sys.stdin` loop reads EOF, exits
    /// serve_forever(), and runs its own `finally` cleanup (job manager
    /// shutdown, database close) - rather than the process just being
    /// killed outright when the app drops it.
    pub async fn shutdown(&self) {
        *self.stdin.lock().await = None;
    }

    /// Sends one JSON-RPC request and awaits its matching response.
    pub async fn call(&self, method: String, params: Value) -> Result<Value, Value> {
        let id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id.clone(), tx);

        let request = json!({ "id": id, "method": method, "params": params });
        let mut line = request.to_string();
        line.push('\n');

        {
            let mut guard = self.stdin.lock().await;
            match guard.as_mut() {
                Some(stdin) => {
                    if stdin.write_all(line.as_bytes()).await.is_err() {
                        self.pending.lock().await.remove(&id);
                        return Err(bridge_error(
                            "bridge_write_failed",
                            "Could not reach the Tyleax core engine.",
                            "Writing to the engine process failed.",
                            "Restart Tyleax. If this keeps happening, check data/logs/core.log.",
                            true,
                        ));
                    }
                }
                None => {
                    self.pending.lock().await.remove(&id);
                    return Err(bridge_error(
                        "bridge_not_ready",
                        "The Tyleax core engine is still starting.",
                        "No connection to the engine process yet.",
                        "Wait a moment and try again.",
                        true,
                    ));
                }
            }
        }

        match rx.await {
            Ok(result) => result,
            Err(_) => Err(bridge_error(
                "bridge_dropped",
                "The Tyleax core engine did not respond.",
                "The response channel closed before a reply arrived.",
                "Restart Tyleax. If this keeps happening, check data/logs/core.log.",
                true,
            )),
        }
    }
}

/// Turns a core event name (`job.progress`) into one Tauri accepts: it allows only letters, digits and `- / : _`
/// (an `emit` with anything else fails with `IllegalEventName`). `.` becomes `:`, any other illegal character `_`.
/// The frontend applies the same rule in `src/core/eventName.ts` - the two must agree.
pub(crate) fn tauri_event_name(core_event: &str) -> String {
    core_event
        .chars()
        .map(|c| match c {
            '.' => ':',
            c if c.is_alphanumeric() || matches!(c, '-' | '/' | ':' | '_') => c,
            _ => '_',
        })
        .collect()
}

#[cfg(test)]
mod event_name_tests {
    use super::tauri_event_name;

    #[test]
    fn dots_become_colons() {
        assert_eq!(tauri_event_name("job.progress"), "job:progress");
        assert_eq!(tauri_event_name("core.ready"), "core:ready");
        assert_eq!(tauri_event_name("classification.tagDeleted"), "classification:tagDeleted");
    }

    #[test]
    fn already_legal_names_are_untouched() {
        assert_eq!(tauri_event_name("core:disconnected"), "core:disconnected");
        assert_eq!(tauri_event_name("a-b/c_d"), "a-b/c_d");
    }

    #[test]
    fn any_other_illegal_character_becomes_an_underscore() {
        assert_eq!(tauri_event_name("a b$c"), "a_b_c");
    }
}
