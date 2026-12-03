mod bridge;
mod commands;
mod license;
mod tray;

use bridge::CoreBridge;
use license::LicenseState;
use std::path::PathBuf;
use tauri::{Manager, WindowEvent};
use tauri_plugin_window_state::StateFlags;
use tray::WindowPrefs;

fn resolve_data_dir() -> PathBuf {
    if let Some(override_dir) = std::env::args().find(|a| a.starts_with("--data-dir=")) {
        let path_str = override_dir.split('=').nth(1).unwrap_or("");
        return PathBuf::from(shellexpand::tilde(path_str).into_owned());
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join("Tyleax");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join("Library/Application Support/Tyleax");
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(".local/share/Tyleax");
        }
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            return PathBuf::from(xdg).join("Tyleax");
        }
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(".local/share/Tyleax");
        }
    }
    PathBuf::from(".")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_data_dir();
    std::fs::create_dir_all(&data_dir).ok();

    let license_state = LicenseState {
        data_dir: data_dir.clone(),
        licensed: false,
        license_data: None,
    };

    tauri::Builder::default()
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all())
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(license_state)
        .invoke_handler(tauri::generate_handler![
            commands::core_call,
            tray::set_window_prefs,
            tray::apply_start_minimized,
            tray::apply_window_size,
            tray::set_theme_icon,
            license::get_app_version,
            license::license_status,
            license::activate_license,
            license::check_license_on_startup,
        ])
        .setup(|app| {
            let core_bridge = CoreBridge::new();
            core_bridge.spawn(app.handle().clone());
            app.manage(core_bridge);
            app.manage(WindowPrefs::default());
            tray::build_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let prefs = window.state::<WindowPrefs>();
                if tray::handle_close_requested(window, &prefs) {
                    api.prevent_close();
                    return;
                }

                let bridge = window.state::<CoreBridge>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    bridge.shutdown().await;
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Tyleax application");
}
