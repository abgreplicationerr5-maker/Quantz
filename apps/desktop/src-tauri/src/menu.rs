//! Native application menu. Custom items are emitted to the frontend as
//! `menu://action` events whose payload is the item id (for example `new_file`).

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

fn item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    accelerator: Option<&str>,
) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, id, text, true, accelerator)
}

pub fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // macOS requires the first submenu to be the application menu.
    let app_menu = Submenu::with_items(
        app,
        "Quantz",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Quantz"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?,
            &item(app, "check_updates", "Check for Updates…", None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Hide Quantz"))?,
            &PredefinedMenuItem::hide_others(app, Some("Hide Others"))?,
            &PredefinedMenuItem::show_all(app, Some("Show All"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Quit Quantz"))?,
        ],
    )?;

    let close_window_file = item(app, "close_window", "Close Window", Some("CmdOrCtrl+W"))?;
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item(app, "new_file", "New File", Some("CmdOrCtrl+N"))?,
            &item(app, "open_folder", "Open Folder…", Some("CmdOrCtrl+O"))?,
            &item(app, "open_workspace", "Open Cloud Workspace…", None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "save", "Save", Some("CmdOrCtrl+S"))?,
            &item(app, "save_all", "Save All", Some("CmdOrCtrl+Alt+S"))?,
            &PredefinedMenuItem::separator(app)?,
            &close_window_file,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "find", "Find", Some("CmdOrCtrl+F"))?,
            &item(app, "replace", "Replace", Some("CmdOrCtrl+H"))?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item(app, "command_palette", "Command Palette…", Some("CmdOrCtrl+Shift+P"))?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "toggle_sidebar", "Toggle Primary Sidebar", Some("CmdOrCtrl+B"))?,
            &item(app, "toggle_activity_bar", "Toggle Activity Bar", None)?,
            &item(app, "toggle_chat", "Toggle AI Chat", Some("CmdOrCtrl+Alt+B"))?,
            &item(app, "toggle_terminal", "Toggle Terminal", Some("CmdOrCtrl+J"))?,
            &item(app, "toggle_bottom_panel", "Toggle Bottom Panel", Some("CmdOrCtrl+Shift+J"))?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "zoom_in", "Zoom In", None)?,
            &item(app, "zoom_out", "Zoom Out", None)?,
            &item(app, "zoom_reset", "Reset Zoom", None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    let go_menu = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &item(app, "go_back", "Back", None)?,
            &item(app, "go_forward", "Forward", None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "go_to_file", "Go to File…", Some("CmdOrCtrl+P"))?,
            &item(app, "go_to_symbol", "Go to Symbol…", Some("CmdOrCtrl+Shift+O"))?,
            &item(app, "go_to_line", "Go to Line…", Some("CmdOrCtrl+G"))?,
        ],
    )?;

    let run_menu = Submenu::with_items(
        app,
        "Run",
        true,
        &[
            &item(app, "run", "Run Project", Some("CmdOrCtrl+F5"))?,
            &item(app, "debug", "Start Debugging", Some("F5"))?,
            &item(app, "stop", "Stop", Some("Shift+F5"))?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "run_task", "Run Task…", None)?,
        ],
    )?;

    let close_window_window = item(app, "close_window", "Close Window", None)?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &item(app, "minimize", "Minimize", Some("CmdOrCtrl+M"))?,
            &item(app, "toggle_maximize", "Zoom", None)?,
            &PredefinedMenuItem::separator(app)?,
            &close_window_window,
        ],
    )?;

    let help_menu = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &item(app, "shortcuts", "Keyboard Shortcuts", None)?,
            &item(app, "docs", "Documentation", None)?,
            &item(app, "report_issue", "Report an Issue", None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "about", "About Quantz", None)?,
        ],
    )?;

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &go_menu,
            &run_menu,
            &window_menu,
            &help_menu,
        ],
    )
}
