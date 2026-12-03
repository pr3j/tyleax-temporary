use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

use crate::error::LicenseError;

#[derive(Debug, Serialize)]
struct ActivateRequest {
    license_id: String,
    installation_id: String,
    machine_label: String,
}

#[derive(Debug, Deserialize)]
pub struct ActivateResponse {
    pub ok: bool,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub activations_used: u32,
    #[serde(default)]
    pub activations_allowed: u32,
}

/// Gets (or creates) a random installation ID stored in the app's local data
/// dir. This is deliberately NOT a hardware/CPU/motherboard ID - the spec
/// calls for a more reliable strategy than HWID binding, and a locally
/// generated UUID that persists across app updates (but not reinstalls,
/// unless you back up this file) is that strategy.
pub fn get_or_create_installation_id(app_data_dir: &std::path::Path) -> Result<String, LicenseError> {
    let path: PathBuf = app_data_dir.join("installation_id.txt");
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if !trimmed.is_empty() {
            return Ok(trimmed);
        }
    }
    let new_id = uuid::Uuid::new_v4().to_string();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, &new_id)?;
    Ok(new_id)
}

/// Calls the server's /api/activate endpoint once. This is the ONLY network
/// call this crate makes. After a successful activation, store the result
/// locally (e.g. a flag file) and never call this again for that install -
/// verification from then on is fully offline via `verify_license_file`.
pub async fn activate(
    server_url: &str,
    license_id: &str,
    installation_id: &str,
    machine_label: &str,
) -> Result<ActivateResponse, LicenseError> {
    let client = reqwest::Client::new();
    let url = format!("{}/api/activate", server_url.trim_end_matches('/'));

    let resp = client
        .post(&url)
        .json(&ActivateRequest {
            license_id: license_id.to_string(),
            installation_id: installation_id.to_string(),
            machine_label: machine_label.to_string(),
        })
        .send()
        .await
        .map_err(|e| LicenseError::Network(e.to_string()))?;

    let parsed: ActivateResponse = resp
        .json()
        .await
        .map_err(|e| LicenseError::Network(e.to_string()))?;

    if !parsed.ok {
        return Err(LicenseError::ActivationFailed(parsed.reason.clone()));
    }

    Ok(parsed)
}
