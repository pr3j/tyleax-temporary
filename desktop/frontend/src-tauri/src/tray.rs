//! System tray, close-to-tray, and start-minimized support. Added
//! directly in response to a feature request - not part of the
//! original Stage 1-9 scaffold, so there's no earlier stage's
//! convention to match here beyond the bridge shutdown pattern this
//! borrows from.
//!
//! Three related but distinct behaviors:
//!   - **close-to-tray** - the window's close button hides it instead
//!     of quitting, when enabled.
//!   - **start-minimized** - the window stays hidden right after
//!     launch, when enabled.
//!   - **launch at OS startup** - handled entirely by
//!     `tauri-plugin-autostart`, not by anything in this file; the
//!     frontend calls that plugin's JS API directly.
//!
//! The first two are runtime preferences stored in the same
//! `settings.*` key/value store everything else in Settings uses - but
//! that store lives in the Python core, which Rust has no direct
//! access to. `WindowPrefs` is the small piece of Tauri-managed state
//! the frontend updates via `set_window_prefs()` once it has actually
//! read the real values (on startup, and whenever the user changes
//! them in Settings) - this file never needs to reach across the
//! bridge itself.
//!
//! One real consequence of that design: the window cannot start
//! *already* hidden purely from Tauri config, because nothing on the
//! Rust side knows `start_minimized`'s value until the frontend has
//! loaded and read it from Python. `apply_start_minimized` is called
//! from the frontend once that happens, hiding the window immediately
//! after - in practice a brief flash of the window rather than it
//! never appearing at all. Worth revisiting if that flash turns out to
//! matter more than the added complexity of solving it - this seemed
//! like the right first pass given the constraint.
//!
//! Written without a Rust toolchain available to compile it. See
//! architecture.md's Stage 10 notes on the capabilities permission fix
//! earlier this stage, caught by a real build after this sandbox's own
//! best-effort guess was wrong - treat this file with the same
//! "reasoned carefully, unverified" caveat until it's had that same
//! real-world check.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

/// Stable id so `set_theme_icon` can find the tray again and repaint it
/// whenever the frontend's theme changes.
pub const TRAY_ID: &str = "tyleax";

/// Managed as Tauri state via `app.manage(WindowPrefs::default())`.
#[derive(Default)]
pub struct WindowPrefs {
    pub close_to_tray: AtomicBool,
    pub start_minimized: AtomicBool,
}

/// Called by the frontend on startup (with whatever it just read from
/// settings.getAll()) and again any time the user changes either
/// preference in Settings.
#[tauri::command]
pub fn set_window_prefs(
    prefs: tauri::State<'_, WindowPrefs>,
    close_to_tray: bool,
    start_minimized: bool,
) {
    prefs.close_to_tray.store(close_to_tray, Ordering::Relaxed);
    prefs.start_minimized.store(start_minimized, Ordering::Relaxed);
}

/// Called once by the frontend right after its first settings read, in
/// case start_minimized turned out to be true. See this module's own
/// docstring for why the window can't simply start hidden via config
/// instead.
#[tauri::command]
pub fn apply_start_minimized(app: AppHandle, start_minimized: bool) {
    if start_minimized {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
    }
}

/// Called by the frontend once right after its first settings read, and
/// again any time the user picks a new default resolution in Settings:
/// sizes the window in physical pixels. Physical rather than logical
/// size so "1366x768" means the actual pixel dimensions of that
/// resolution on a high-DPI display too - a user picking it is telling
/// us their screen is that big, not a scaling-scaled fiction of it.
#[tauri::command]
pub fn apply_window_size(app: AppHandle, width: u32, height: u32) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_size(tauri::PhysicalSize::new(width, height));
    }
}

/// Called by the frontend on startup and on every theme/accent change.
/// The frontend rasterizes tyleax.svg into transparent RGBA in the active
/// accent color (the webview cannot hand an SVG to a native window icon),
/// and this applies that one bitmap to both the main window icon - which
/// is what Windows draws in the title bar and taskbar - and the tray icon.
#[tauri::command]
pub fn set_theme_icon(
    app: AppHandle,
    rgba: Vec<u8>,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let expected = (width as usize) * (height as usize) * 4;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(format!(
            "icon buffer is {} bytes, expected {} for {}x{} RGBA",
            rgba.len(),
            expected,
            width,
            height
        ));
    }

    let icon = tauri::image::Image::new_owned(rgba, width, height);

    if let Some(window) = app.get_webview_window("main") {
        window.set_icon(icon.clone()).map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_icon(Some(icon)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Builds the tray icon and its menu (Show Tyleax / Quit Tyleax). Call
/// once from `setup()`. "Quit" here deliberately mirrors the graceful
/// core-shutdown-then-close the window's own close handler does in
/// lib.rs - the tray menu is a second path to quitting the window-close
/// handler alone wouldn't catch, so it needs the same shutdown attempt.
pub fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Tyleax", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Tyleax", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let icon = app
        .default_window_icon()
        .cloned()
        .expect("app icon is configured in tauri.conf.json");

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("Tyleax")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                if let Some(bridge) = app.try_state::<crate::bridge::CoreBridge>() {
                    let bridge = bridge.inner().clone();
                    tauri::async_runtime::spawn(async move {
                        bridge.shutdown().await;
                    });
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

/// Called from lib.rs's window-event handler on every CloseRequested.
/// Returns true if it handled the close itself (hid the window instead
/// of letting it proceed) - lib.rs should skip its own graceful-
/// shutdown-then-close logic in this case, since the app isn't actually
/// quitting.
pub fn handle_close_requested(window: &tauri::Window, prefs: &WindowPrefs) -> bool {
    if prefs.close_to_tray.load(Ordering::Relaxed) {
        let _ = window.hide();
        true
    } else {
        false
    }
}