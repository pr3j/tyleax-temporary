use dahgan_license::{license::License, license::verify_license, protected::decrypt_from_license};
use std::fs;
use std::path::PathBuf;
use tauri::State;

#[derive(Clone)]
pub struct LicenseState {
    pub data_dir: PathBuf,
    pub licensed: bool,
    pub license_data: Option<License>,
}

impl Default for LicenseState {
    fn default() -> Self {
        Self {
            data_dir: PathBuf::new(),
            licensed: false,
            license_data: None,
        }
    }
}

#[tauri::command]
pub async fn get_app_version() -> Result<String, String> {
    Ok(env!("CARGO_PKG_VERSION").to_string())
}

#[tauri::command]
pub async fn license_status(state: State<'_, LicenseState>) -> Result<serde_json::Value, String> {
    let license_path = state.data_dir.join("license.json");
    if !license_path.exists() {
        return Ok(serde_json::json!({
            "licensed": false,
            "reason": "no license file"
        }));
    }

    let contents = fs::read_to_string(&license_path).map_err(|e| e.to_string())?;
    match verify_license(&contents, dahgan_license::license::PUBLIC_KEY_PLACEHOLDER) {
        Ok(license) => {
            match license.check_not_expired() {
                Ok(_) => {
                    let _ = decrypt_from_license(&license, "core-engine-params");
                    Ok(serde_json::json!({
                        "licensed": true,
                        "license_id": license.license_id,
                        "product": license.product,
                        "edition": license.edition,
                        "account_id": license.account_public_id,
                        "expires_at": license.expires_at,
                    }))
                }
                Err(e) => Ok(serde_json::json!({
                    "licensed": false,
                    "reason": format!("expired: {}", e)
                })),
            }
        }
        Err(e) => Ok(serde_json::json!({
            "licensed": false,
            "reason": e.to_string()
        })),
    }
}

#[tauri::command]
pub async fn activate_license(
    state: State<'_, LicenseState>,
    license_json: String,
) -> Result<serde_json::Value, String> {
    let license = verify_license(&license_json, dahgan_license::license::PUBLIC_KEY_PLACEHOLDER)
        .map_err(|e| e.to_string())?;
    license.check_not_expired().map_err(|e| e.to_string())?;

    let license_path = state.data_dir.join("license.json");
    std::fs::write(&license_path, license_json).map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "success": true,
        "licensed": true
    }))
}

#[tauri::command]
pub async fn check_license_on_startup(
    state: State<'_, LicenseState>,
) -> Result<serde_json::Value, String> {
    let license_path = state.data_dir.join("license.json");
    if !license_path.exists() {
        return Ok(serde_json::json!({
            "licensed": false,
            "reason": "no license file",
            "show_license_screen": true
        }));
    }

    let contents = fs::read_to_string(&license_path).map_err(|e| e.to_string())?;
    match verify_license(&contents, dahgan_license::license::PUBLIC_KEY_PLACEHOLDER) {
        Ok(license) => {
            match license.check_not_expired() {
                Ok(_) => {
                    let _ = decrypt_from_license(&license, "core-engine-params");
                    Ok(serde_json::json!({
                        "licensed": true,
                        "show_license_screen": false
                    }))
                }
                Err(e) => Ok(serde_json::json!({
                    "licensed": false,
                    "reason": format!("expired: {}", e),
                    "show_license_screen": true
                })),
            }
        }
        Err(e) => Ok(serde_json::json!({
            "licensed": false,
            "reason": e.to_string(),
            "show_license_screen": true
        })),
    }
}