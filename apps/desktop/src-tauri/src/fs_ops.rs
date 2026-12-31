use crate::util::mtime_ms;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Default cap for `fs_read` when the caller does not pass `maxBytes` (32 MiB).
const DEFAULT_READ_CAP: usize = 32 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub size: Option<u64>,
    pub mtime_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsReadResult {
    pub content: String,
    pub encoding: String,
    pub size: u64,
    pub mtime_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsWriteResult {
    pub size: u64,
    pub mtime_ms: Option<u64>,
}

#[tauri::command(async)]
pub fn fs_list(path: String) -> Result<Vec<FileEntry>, String> {
    let dir = PathBuf::from(&path);
    let meta = fs::metadata(&dir).map_err(|e| format!("Cannot read {path}: {e}"))?;
    if !meta.is_dir() {
        return Err(format!("Not a directory: {path}"));
    }
    let read_dir = fs::read_dir(&dir).map_err(|e| format!("Cannot list {path}: {e}"))?;
    let mut entries: Vec<FileEntry> = Vec::new();
    for entry in read_dir.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        // Follow symlinks for metadata; skip entries that cannot be stat'ed (broken links, permissions).
        let md = match fs::metadata(&p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = md.is_dir();
        entries.push(FileEntry {
            path: p.to_string_lossy().to_string(),
            name,
            kind: if is_dir { "dir".to_string() } else { "file".to_string() },
            size: if is_dir { None } else { Some(md.len()) },
            mtime_ms: mtime_ms(&md),
        });
    }
    // Directories first, then case-insensitive name.
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "dir";
        let b_dir = b.kind == "dir";
        b_dir
            .cmp(&a_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command(async)]
pub fn fs_read(path: String, max_bytes: Option<usize>) -> Result<FsReadResult, String> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p).map_err(|e| format!("Cannot read {path}: {e}"))?;
    if meta.is_dir() {
        return Err(format!("{path} is a directory"));
    }
    let size = meta.len();
    let cap = max_bytes.unwrap_or(DEFAULT_READ_CAP).max(1) as u64;
    let mut file = fs::File::open(&p).map_err(|e| format!("Cannot open {path}: {e}"))?;
    let mut buf: Vec<u8> = Vec::with_capacity(size.min(cap) as usize);
    Read::by_ref(&mut file)
        .take(cap)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Cannot read {path}: {e}"))?;

    let looks_binary = buf.iter().take(8000).any(|b| *b == 0);
    let (content, encoding) = if looks_binary {
        (BASE64.encode(&buf), "base64".to_string())
    } else {
        match String::from_utf8(buf) {
            Ok(text) => (text, "utf8".to_string()),
            Err(err) => (BASE64.encode(err.as_bytes()), "base64".to_string()),
        }
    };
    Ok(FsReadResult {
        content,
        encoding,
        size,
        mtime_ms: mtime_ms(&meta),
    })
}

fn temp_path_for(target: &Path) -> PathBuf {
    let parent = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    parent.join(format!(".{name}.quantz-tmp-{}-{n}", std::process::id()))
}

#[tauri::command(async)]
pub fn fs_write(path: String, content: String, encoding: Option<String>) -> Result<FsWriteResult, String> {
    let p = PathBuf::from(&path);
    let bytes = match encoding.as_deref().unwrap_or("utf8") {
        "base64" => BASE64
            .decode(content.as_bytes())
            .map_err(|e| format!("Invalid base64 content for {path}: {e}"))?,
        "utf8" | "utf-8" | "" => content.into_bytes(),
        other => return Err(format!("Unsupported encoding: {other}")),
    };
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
    }
    // Write to a sibling temp file first, then rename over the target.
    let tmp = temp_path_for(&p);
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("Cannot write {path}: {e}"))?;
        f.write_all(&bytes).map_err(|e| format!("Cannot write {path}: {e}"))?;
        f.sync_all().ok();
    }
    if let Err(first_err) = fs::rename(&tmp, &p) {
        // Windows refuses to rename over an existing file; retry after removing the target.
        let moved = if p.exists() && p.is_file() {
            match fs::remove_file(&p) {
                Ok(()) => fs::rename(&tmp, &p),
                Err(e) => Err(e),
            }
        } else {
            Err(first_err)
        };
        if let Err(err) = moved {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Cannot write {path}: {err}"));
        }
    }
    let md = fs::metadata(&p).map_err(|e| e.to_string())?;
    Ok(FsWriteResult {
        size: md.len(),
        mtime_ms: mtime_ms(&md),
    })
}

#[tauri::command(async)]
pub fn fs_mkdir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| format!("Cannot create directory {path}: {e}"))
}

#[tauri::command(async)]
pub fn fs_rename(from: String, to: String) -> Result<(), String> {
    let target = PathBuf::from(&to);
    if target.exists() {
        return Err(format!("Target already exists: {to}"));
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
    }
    fs::rename(&from, &to).map_err(|e| format!("Cannot rename {from} to {to}: {e}"))
}

#[tauri::command(async)]
pub fn fs_delete(path: String, recursive: Option<bool>) -> Result<(), String> {
    let p = PathBuf::from(&path);
    // Use symlink_metadata so deleting a symlink removes the link, not its target.
    let md = fs::symlink_metadata(&p).map_err(|e| format!("Cannot delete {path}: {e}"))?;
    let file_type = md.file_type();
    if md.is_dir() && !file_type.is_symlink() {
        if recursive.unwrap_or(false) {
            fs::remove_dir_all(&p).map_err(|e| format!("Cannot delete {path}: {e}"))
        } else {
            fs::remove_dir(&p).map_err(|e| format!("Cannot delete {path}: {e}"))
        }
    } else if file_type.is_symlink() {
        #[cfg(windows)]
        {
            // Directory symlinks/junctions need remove_dir on Windows.
            if fs::remove_file(&p).is_err() {
                fs::remove_dir(&p).map_err(|e| format!("Cannot delete {path}: {e}"))
            } else {
                Ok(())
            }
        }
        #[cfg(not(windows))]
        {
            fs::remove_file(&p).map_err(|e| format!("Cannot delete {path}: {e}"))
        }
    } else {
        fs::remove_file(&p).map_err(|e| format!("Cannot delete {path}: {e}"))
    }
}

#[tauri::command(async)]
pub fn fs_exists(path: String) -> bool {
    Path::new(&path).exists()
}
