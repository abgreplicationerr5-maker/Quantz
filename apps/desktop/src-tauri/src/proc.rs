use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Maximum bytes captured per stream (8 MiB). Output beyond this is dropped.
const OUTPUT_CAP: u64 = 8 * 1024 * 1024;
/// Exit code reported when a command is killed because it exceeded its timeout.
const TIMEOUT_EXIT_CODE: i32 = 124;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunProgramResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub timed_out: bool,
}

fn read_limited<R: Read>(pipe: Option<R>) -> String {
    let mut buf: Vec<u8> = Vec::new();
    if let Some(reader) = pipe {
        let mut limited = reader.take(OUTPUT_CAP);
        let _ = limited.read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).to_string()
}

/// Run a program directly (no shell interpolation) and capture its output.
#[tauri::command(async)]
pub fn run_program(
    program: String,
    args: Option<Vec<String>>,
    cwd: Option<String>,
    env: Option<HashMap<String, String>>,
    timeout_ms: Option<u64>,
) -> Result<RunProgramResult, String> {
    let start = Instant::now();
    let mut cmd = Command::new(&program);
    if let Some(list) = args {
        cmd.args(list);
    }
    if let Some(dir) = cwd {
        if !dir.trim().is_empty() {
            cmd.current_dir(dir);
        }
    }
    if let Some(vars) = env {
        for (k, v) in vars {
            cmd.env(k, v);
        }
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {program}: {e}"))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || read_limited(stdout_pipe));
    let err_handle = std::thread::spawn(move || read_limited(stderr_pipe));

    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if let Some(limit) = timeout_ms {
                    if start.elapsed().as_millis() as u64 >= limit {
                        timed_out = true;
                        let _ = child.kill();
                        let _ = child.wait();
                        break None;
                    }
                }
                std::thread::sleep(Duration::from_millis(12));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed while waiting for {program}: {e}"));
            }
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    let exit_code = if timed_out {
        TIMEOUT_EXIT_CODE
    } else {
        status.and_then(|s| s.code()).unwrap_or(-1)
    };

    Ok(RunProgramResult {
        exit_code,
        stdout,
        stderr,
        duration_ms: start.elapsed().as_millis() as u64,
        timed_out,
    })
}
