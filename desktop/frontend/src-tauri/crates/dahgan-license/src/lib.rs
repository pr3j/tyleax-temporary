//! Offline license verification for DAHGAN desktop products.
//!
//! This crate is meant to be added as a path or git dependency inside each
//! Tauri app's `src-tauri/Cargo.toml`, then called from a Tauri command so
//! the React frontend can ask "is this app licensed?" without ever handling
//! verification itself (per the spec: React asks Rust, Rust decides).
//!
//! ```ignore
//! use dahgan_license::{verify_license_file, activation};
//!
//! #[tauri::command]
//! fn check_license(path: String) -> Result<bool, String> {
//!     dahgan_license::verify_license_file(std::path::Path::new(&path))
//!         .map(|license| {
//!             license.check_not_expired().is_ok()
//!         })
//!         .map_err(|e| e.to_string())
//! }
//! ```

pub mod activation;
pub mod anti_debug;
pub mod error;
pub mod license;
pub mod obfuscation;
pub mod protected;

pub use anti_debug::is_being_debugged;
pub use error::LicenseError;
pub use license::{verify_license, verify_license_file, License, PUBLIC_KEY_PLACEHOLDER};
pub use protected::{decrypt_from_license, decrypt_protected_payload};
