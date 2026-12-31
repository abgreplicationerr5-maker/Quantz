//! OS credential store commands (macOS Keychain, Windows Credential Manager, Linux Secret Service).
//!
//! On Linux the `async-secret-service` keystore is used. Its blocking wrapper can deadlock when
//! called on the main thread, so every keyring call runs on a short-lived dedicated thread.

use std::sync::mpsc;

fn on_dedicated_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(work());
    });
    rx.recv().map_err(|_| "Credential store thread stopped unexpectedly".to_string())?
}

#[tauri::command(async)]
pub fn keyring_set(service: String, account: String, secret: String) -> Result<(), String> {
    on_dedicated_thread(move || {
        let entry = keyring::Entry::new(&service, &account)
            .map_err(|e| format!("Credential store entry error: {e}"))?;
        entry
            .set_password(&secret)
            .map_err(|e| format!("Could not save credential: {e}"))
    })
}

#[tauri::command(async)]
pub fn keyring_get(service: String, account: String) -> Result<Option<String>, String> {
    on_dedicated_thread(move || {
        let entry = keyring::Entry::new(&service, &account)
            .map_err(|e| format!("Credential store entry error: {e}"))?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Could not read credential: {e}")),
        }
    })
}

#[tauri::command(async)]
pub fn keyring_delete(service: String, account: String) -> Result<(), String> {
    on_dedicated_thread(move || {
        let entry = keyring::Entry::new(&service, &account)
            .map_err(|e| format!("Credential store entry error: {e}"))?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Could not delete credential: {e}")),
        }
    })
}
