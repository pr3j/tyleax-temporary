use std::collections::BTreeMap;
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::LicenseError;

/// Paste the public key printed by `generate_keypair.py` here. This is NOT
/// a secret - it's meant to be baked into shipped binaries. It only lets
/// this app verify licenses, never create them.
pub const PUBLIC_KEY_PLACEHOLDER: &str = "k55LOvdQOKSPXWRJT95NRCctJbHaqRZgVk6EwGJv/hQ=";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct License {
    pub license_id: String,
    pub account_public_id: String,
    pub customer_email: Option<String>,
    pub product: String,
    pub edition: String,
    pub purchase_date: String,
    pub issue_date: String,
    pub version: u32,
    pub allowed_activations: u32,
    pub expires_at: Option<String>,
    pub features: Vec<String>,
    pub signature: String,
    /// Added AFTER signing by the server (see crypto.py's
    /// encrypt_protected_payload). Deliberately NOT part of what
/// canonical_bytes() hashes below - see the comment there. Serde
/// ignores this field gracefully on older license files that predate
    /// it, via #[serde(default)].
    #[serde(default)]
    pub protected_payloads: std::collections::HashMap<String, String>,
}

/// Reproduces the exact canonicalization used by the server's crypto.py:
/// sorted keys, no whitespace, raw UTF-8 (no \uXXXX escaping - serde_json
/// does this by default, unlike Python, which is why the server explicitly
/// passes ensure_ascii=False). See ../../LICENSE_FORMAT.md.
///
/// Deliberately touches ONLY these 11 named fields via explicit .insert()
/// calls - never `protected_payloads`, never anything else that might get
/// added to the struct later. protected_payloads is computed by the server
/// AFTER signing (it's derived from the signature itself), so it was never
/// part of what got signed and including it here would make every license
/// with a protected payload fail to verify. If you add a new signed field
/// to the license format, add it here explicitly - don't switch this to
/// "serialize the whole struct minus signature", which silently breaks the
/// moment any post-signing field exists.
fn canonical_bytes(license: &License) -> Result<Vec<u8>, LicenseError> {
    let mut map: BTreeMap<String, Value> = BTreeMap::new();
    map.insert("license_id".into(), Value::String(license.license_id.clone()));
    map.insert("account_public_id".into(), Value::String(license.account_public_id.clone()));
    map.insert(
        "customer_email".into(),
        match &license.customer_email {
            Some(s) => Value::String(s.clone()),
            None => Value::Null,
        },
    );
    map.insert("product".into(), Value::String(license.product.clone()));
    map.insert("edition".into(), Value::String(license.edition.clone()));
    map.insert("purchase_date".into(), Value::String(license.purchase_date.clone()));
    map.insert("issue_date".into(), Value::String(license.issue_date.clone()));
    map.insert("version".into(), Value::from(license.version));
    map.insert("allowed_activations".into(), Value::from(license.allowed_activations));
    map.insert(
        "expires_at".into(),
        match &license.expires_at {
            Some(s) => Value::String(s.clone()),
            None => Value::Null,
        },
    );
    map.insert(
        "features".into(),
        Value::Array(license.features.iter().map(|f| Value::String(f.clone())).collect()),
    );

    serde_json::to_vec(&map).map_err(LicenseError::InvalidJson)
}

/// Verifies a license's signature against the hardcoded public key. Returns
/// the parsed License if (and only if) the signature is valid. Does not
/// check expiry - call `.check_not_expired()` separately if the product
/// supports time-limited licenses.
pub fn verify_license(license_json: &str, public_key_b64: &str) -> Result<License, LicenseError> {
    let license: License = serde_json::from_str(license_json)?;

    if license.signature.is_empty() {
        return Err(LicenseError::MissingSignature);
    }

    let sig_bytes = STANDARD
        .decode(&license.signature)
        .map_err(|e| LicenseError::InvalidSignatureEncoding(e.to_string()))?;
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| LicenseError::InvalidSignatureLength)?;
    let signature = Signature::from_bytes(&sig_array);

    let pub_bytes = STANDARD
        .decode(public_key_b64)
        .map_err(|e| LicenseError::InvalidSignatureEncoding(e.to_string()))?;
    let pub_array: [u8; 32] = pub_bytes
        .try_into()
        .map_err(|_| LicenseError::InvalidSignatureLength)?;
    let verifying_key =
        VerifyingKey::from_bytes(&pub_array).map_err(|_| LicenseError::InvalidSignatureLength)?;

    let message = canonical_bytes(&license)?;

    verifying_key
        .verify(&message, &signature)
        .map_err(|_| LicenseError::SignatureMismatch)?;

    Ok(license)
}

/// Convenience wrapper: reads a license file from disk and verifies it
/// using the public key baked into this build.
pub fn verify_license_file(path: &Path) -> Result<License, LicenseError> {
    let contents = std::fs::read_to_string(path)?;
    verify_license(&contents, PUBLIC_KEY_PLACEHOLDER)
}

impl License {
    pub fn check_not_expired(&self) -> Result<(), LicenseError> {
        let Some(expires_at) = &self.expires_at else {
            return Ok(()); // perpetual license
        };
        // Kept dependency-free (no `chrono`/`time` crate) by comparing ISO
        // 8601 UTC strings lexicographically, which works correctly as long
        // as both sides always use zero-padded, "Z"-suffixed UTC timestamps
        // (e.g. "2026-07-25T00:00:00Z") - which is exactly what the server
        // emits. If you introduce other timestamp formats, replace this
        // with a real date-parsing crate.
        let now = current_utc_iso8601();
        if now.as_str() > expires_at.as_str() {
            return Err(LicenseError::Expired(expires_at.clone()));
        }
        Ok(())
    }
}

fn current_utc_iso8601() -> String {
    // Minimal, dependency-free UTC "now" as an ISO 8601 string. Uses
    // SystemTime + a small manual calendar calculation so this crate
    // doesn't need to pull in `chrono` just for one comparison.
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_unix_utc(secs)
}

fn format_unix_utc(secs: u64) -> String {
    // Days since epoch, then a standard civil-from-days algorithm
    // (Howard Hinnant's, public domain) - correct for any Gregorian date.
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);

    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m_ = if mp < 10 { mp + 3 } else { mp - 9 };
    let y_ = if m_ <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y_, m_, d, h, m, s
    )
}

#[cfg(test)]
mod tests {
    use super::*;

/// Not a hand-constructed fixture - this is byte-for-byte the same
/// vector as ../../TEST_VECTOR.json, produced by actually running the
/// server's real app/crypto.py (v2 format: account_public_id, not
/// customer_name - see LICENSE_FORMAT.md) with a throwaway keypair. If
    /// these tests pass, the Rust verifier is proven compatible with the
    /// Python signer, including the non-ASCII-safe canonicalization and
    /// the protected_payloads field not breaking signature verification.
    const TEST_PUBLIC_KEY: &str = "EwlM1wsinV6dWMY2NJCcfcZO6mJFVkq/VnGpXldNOjQ=";
    const TEST_SIGNED_LICENSE: &str = r#"{"license_id": "test-vector-v2-0001", "account_public_id": "DGN-KGUB6-SUQTF", "customer_email": "test@dahgan.com", "product": "VELORA", "edition": "lifetime", "purchase_date": "2026-07-25T00:00:00Z", "issue_date": "2026-07-25T00:00:00Z", "version": 1, "allowed_activations": 2, "expires_at": null, "features": ["core", "cloud_sync_off"], "signature": "WASAsdSqyXB/7moK5aoH1yyq2Z+PLemMT2d0H8KxuJ/MLEcvUNtf1yTdoObz0HD4JHydMKm2kvxBvpmtBKaxCA==", "protected_payloads": {"core-engine-params": "oJQpi+7KNlGsoC0p2/FxcYz1Wxg40CbpH12iyOvJ1a4xsqNTb9/f"}}"#;

    #[test]
    fn verifies_real_python_signed_license() {
        let result = verify_license(TEST_SIGNED_LICENSE, TEST_PUBLIC_KEY);
        assert!(result.is_ok(), "expected valid signature, got: {:?}", result.err());
        let license = result.unwrap();
        assert_eq!(license.product, "VELORA");
        assert_eq!(license.account_public_id, "DGN-KGUB6-SUQTF");
        assert_eq!(license.customer_email.as_deref(), Some("test@dahgan.com"));
    }

    #[test]
    fn rejects_tampered_account_id() {
        let tampered = TEST_SIGNED_LICENSE.replace("DGN-KGUB6-SUQTF", "DGN-HACKD-00000");
        let result = verify_license(&tampered, TEST_PUBLIC_KEY);
        assert!(result.is_err(), "tampered account_public_id should not verify");
    }

    #[test]
    fn rejects_tampered_field() {
        let tampered = TEST_SIGNED_LICENSE.replace("\"allowed_activations\": 2", "\"allowed_activations\": 999");
        let result = verify_license(&tampered, TEST_PUBLIC_KEY);
        assert!(result.is_err(), "tampered license should not verify");
    }

    #[test]
    fn rejects_wrong_public_key() {
        let wrong_key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let result = verify_license(TEST_SIGNED_LICENSE, wrong_key);
        assert!(result.is_err(), "wrong public key should not verify");
    }

/// Proves that protected_payloads (computed by the server AFTER
/// signing) doesn't break signature verification - this is the exact
/// scenario that would silently fail if canonical_bytes() ever got
/// refactored to "serialize everything except signature" instead of
/// the explicit field allowlist it uses now.
    #[test]
    fn verifies_license_that_includes_protected_payloads() {
        let result = verify_license(TEST_SIGNED_LICENSE, TEST_PUBLIC_KEY);
        assert!(result.is_ok());
        let license = result.unwrap();
        assert_eq!(
            license.protected_payloads.get("core-engine-params").map(|s| s.as_str()),
            Some("oJQpi+7KNlGsoC0p2/FxcYz1Wxg40CbpH12iyOvJ1a4xsqNTb9/f")
        );
    }

    #[test]
    fn date_formatting_matches_known_values() {
        assert_eq!(format_unix_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_unix_utc(1_784_678_400), "2026-07-22T00:00:00Z");
    }
}
