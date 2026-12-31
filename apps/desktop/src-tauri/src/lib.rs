mod fs_ops;
mod keyring_cmds;
mod menu;
mod proc;
mod pty;
mod util;

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pty::PtyState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let app_menu = menu::build_menu(&handle)?;
            app.set_menu(app_menu)?;

            app.on_menu_event(|app, event| {
                let id = event.id().0.clone();
                match id.as_str() {
                    "minimize" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.minimize();
                        }
                    }
                    "toggle_maximize" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = if window.is_maximized().unwrap_or(false) {
                                window.unmaximize()
                            } else {
                                window.maximize()
                            };
                        }
                    }
                    "close_window" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.close();
                        }
                    }
                    _ => {
                        // Everything else is handled by the shared editor frontend.
                        let _ = app.emit("menu://action", id);
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(state) = window.try_state::<pty::PtyState>() {
                    state.kill_all();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            util::desktop_info,
            fs_ops::fs_list,
            fs_ops::fs_read,
            fs_ops::fs_write,
            fs_ops::fs_mkdir,
            fs_ops::fs_rename,
            fs_ops::fs_delete,
            fs_ops::fs_exists,
            proc::run_program,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            keyring_cmds::keyring_set,
            keyring_cmds::keyring_get,
            keyring_cmds::keyring_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quantz");
}
