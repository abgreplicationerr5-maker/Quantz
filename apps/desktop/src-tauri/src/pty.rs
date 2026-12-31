use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtyPair, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

/// A live pseudo-terminal session owned by the Rust backend.
pub struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState {
    pub sessions: Mutex<HashMap<String, PtySession>>,
}

impl PtyState {
    /// Terminate every running terminal session (called when the window is destroyed).
    pub fn kill_all(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut session) in sessions.drain() {
                let _ = session.killer.kill();
            }
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyDataEvent {
    id: String,
    data: String,
}

#[derive(Serialize, Clone)]
struct PtyExitEvent {
    id: String,
    code: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnResult {
    pub id: String,
    pub shell: String,
}

fn resolve_shell(arg: Option<String>) -> String {
    if let Some(shell) = arg {
        let trimmed = shell.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    #[cfg(windows)]
    {
        for candidate in ["pwsh.exe", "powershell.exe"] {
            if which_on_path(candidate) {
                return candidate.to_string();
            }
        }
        if let Ok(comspec) = std::env::var("COMSPEC") {
            if !comspec.trim().is_empty() {
                return comspec;
            }
        }
        return "cmd.exe".to_string();
    }
    #[cfg(not(windows))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            if !shell.trim().is_empty() && std::path::Path::new(&shell).exists() {
                return shell;
            }
        }
        for candidate in ["/bin/bash", "/bin/zsh", "/bin/sh"] {
            if std::path::Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        "sh".to_string()
    }
}

#[cfg(windows)]
fn which_on_path(program: &str) -> bool {
    if let Ok(path) = std::env::var("PATH") {
        let sep = if cfg!(windows) { ';' } else { ':' };
        for dir in path.split(sep) {
            if std::path::Path::new(dir).join(program).is_file() {
                return true;
            }
        }
    }
    false
}

fn pty_size(cols: Option<u16>, rows: Option<u16>) -> PtySize {
    PtySize {
        cols: cols.unwrap_or(80).clamp(1, 1000),
        rows: rows.unwrap_or(24).clamp(1, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[tauri::command(async)]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyState>,
    cols: Option<u16>,
    rows: Option<u16>,
    cwd: Option<String>,
    shell: Option<String>,
    env: Option<HashMap<String, String>>,
) -> Result<PtySpawnResult, String> {
    let pty_system = native_pty_system();
    let PtyPair { master, slave } = pty_system
        .openpty(pty_size(cols, rows))
        .map_err(|e| format!("Cannot open terminal: {e}"))?;

    let shell_path = resolve_shell(shell);
    let mut cmd = CommandBuilder::new(&shell_path);

    let workdir = cwd
        .filter(|s| !s.trim().is_empty() && std::path::Path::new(s).is_dir())
        .or_else(|| dirs::home_dir().map(|p| p.to_string_lossy().to_string()));
    if let Some(dir) = workdir {
        if std::path::Path::new(&dir).is_dir() {
            cmd.cwd(dir);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if let Some(extra) = env {
        for (k, v) in extra {
            cmd.env(k, v);
        }
    }

    let mut child = slave
        .spawn_command(cmd)
        .map_err(|e| format!("Cannot start {shell_path}: {e}"))?;
    // The slave handle is no longer needed once the child owns it.
    drop(slave);

    let mut reader = master
        .try_clone_reader()
        .map_err(|e| format!("Cannot read terminal output: {e}"))?;
    let writer = master
        .take_writer()
        .map_err(|e| format!("Cannot write to terminal: {e}"))?;
    let killer = child.clone_killer();

    let id = format!("pty_{}", uuid::Uuid::new_v4().simple());
    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "Terminal state is unavailable".to_string())?;
        sessions.insert(
            id.clone(),
            PtySession {
                master,
                writer,
                killer,
            },
        );
    }

    let thread_id = id.clone();
    let thread_app = app.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = thread_app.emit(
                        "pty://data",
                        PtyDataEvent {
                            id: thread_id.clone(),
                            data,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        let code = match child.wait() {
            Ok(status) => status.exit_code() as i32,
            Err(_) => -1,
        };
        let _ = thread_app.emit(
            "pty://exit",
            PtyExitEvent {
                id: thread_id.clone(),
                code,
            },
        );
    });

    Ok(PtySpawnResult {
        id,
        shell: shell_path,
    })
}

#[tauri::command(async)]
pub fn pty_write(state: State<'_, PtyState>, id: String, data: String) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Terminal state is unavailable".to_string())?;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("Unknown terminal session: {id}"))?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Terminal write failed: {e}"))?;
    session
        .writer
        .flush()
        .map_err(|e| format!("Terminal flush failed: {e}"))
}

#[tauri::command(async)]
pub fn pty_resize(state: State<'_, PtyState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "Terminal state is unavailable".to_string())?;
    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("Unknown terminal session: {id}"))?;
    session
        .master
        .resize(pty_size(Some(cols), Some(rows)))
        .map_err(|e| format!("Terminal resize failed: {e}"))
}

#[tauri::command(async)]
pub fn pty_kill(state: State<'_, PtyState>, id: String) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Terminal state is unavailable".to_string())?;
    if let Some(mut session) = sessions.remove(&id) {
        let _ = session.killer.kill();
    }
    Ok(())
}
