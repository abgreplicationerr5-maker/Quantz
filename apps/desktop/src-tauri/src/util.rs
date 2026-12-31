use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn mtime_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub os: String,
    pub arch: String,
    pub version: String,
    pub home_dir: Option<String>,
}

/// Basic information about the desktop runtime. Mirrors the `desktop_info` invoke command.
#[tauri::command(async)]
pub fn desktop_info() -> DesktopInfo {
    DesktopInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        home_dir: dirs::home_dir().map(|p| p.to_string_lossy().to_string()),
    }
}
