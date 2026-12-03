//! Binds real functionality to the license signature instead of a boolean
//! flag. See server/app/crypto.py's `encrypt_protected_payload` for the
//! encrypting side (done once, at license-issuance time).
//!
//! Why this matters: a check shaped like `if license.is_valid { enable_x() }`
//! is one patched byte away from being worthless - a cracker just flips the
//! jump. A check shaped like `let x = decrypt(derive_key(signature), blob)`
//! has no such shortcut, because `derive_key` on a forged/wrong signature
//! produces the wrong key, and AES-GCM's authentication tag makes decryption
//! with the wrong key fail loudly (not silently return wrong-but-plausible
//! data) - there's no boolean to flip, only real cryptography to break.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use hkdf::Hkdf;
use sha2::Sha256;

use crate::error::LicenseError;

/// Must match server/app/crypto.py's derive_feature_key exactly: same
/// salt, same HKDF-SHA256, same argument order (ikm, salt, info).
fn derive_feature_key(signature_bytes: &[u8], purpose: &[u8]) -> [u8; 32] {
    let hk = Hkdf::<Sha256>::new(Some(b"dahgan-license-v1"), signature_bytes);
    let mut okm = [0u8; 32];
    hk.expand(purpose, &mut okm)
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    okm
}

/// Decrypts a payload from `license.protected_payloads[purpose_key]`. Fails
/// (returns Err, never garbage data) if the license's signature doesn't
/// match what the payload was actually encrypted for - which is exactly
/// what happens if someone forges a license, since they can't produce a
/// signature that derives the right key without the private key.
pub fn decrypt_protected_payload(
    signature_b64: &str,
    purpose: &[u8],
    payload_b64: &str,
) -> Result<Vec<u8>, LicenseError> {
    let signature_bytes = STANDARD
        .decode(signature_b64)
        .map_err(|e| LicenseError::InvalidSignatureEncoding(e.to_string()))?;
    let key_bytes = derive_feature_key(&signature_bytes, purpose);
    let key = Key::<Aes256Gcm>::from_slice(&key_bytes);
    let cipher = Aes256Gcm::new(key);

    let raw = STANDARD
        .decode(payload_b64)
        .map_err(|e| LicenseError::InvalidSignatureEncoding(e.to_string()))?;
    if raw.len() < 12 {
        return Err(LicenseError::InvalidSignatureLength);
    }
    let (nonce_bytes, ciphertext) = raw.split_at(12);
    let nonce = Nonce::from_slice(nonce_bytes);

    cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| LicenseError::SignatureMismatch)
}

/// Convenience: decrypt straight from a verified License by purpose key.
/// Call this only on a License that already came back Ok from
/// `verify_license` / `verify_license_file` - this function does not
/// re-verify the signature itself, it only uses it as key material.
pub fn decrypt_from_license(
    license: &crate::license::License,
    purpose: &str,
) -> Result<Vec<u8>, LicenseError> {
    let payload_b64 = license
        .protected_payloads
        .get(purpose)
        .ok_or(LicenseError::MissingSignature)?;
    decrypt_protected_payload(&license.signature, purpose.as_bytes(), payload_b64)
}

#[cfg(test)]
mod tests {
    use super::*;

// Same real test vector as license.rs's tests and ../../TEST_VECTOR.json -
// encrypted by the actual Python server code, not hand-constructed.
    const SIGNATURE: &str = "WASAsdSqyXB/7moK5aoH1yyq2Z+PLemMT2d0H8KxuJ/MLEcvUNtf1yTdoObz0HD4JHydMKm2kvxBvpmtBKaxCA==";
    const PAYLOAD: &str = "oJQpi+7KNlGsoC0p2/FxcYz1Wxg40CbpH12iyOvJ1a4xsqNTb9/f";
    const PURPOSE: &[u8] = b"core-engine-params";

    #[test]
    fn decrypts_real_python_encrypted_payload() {
        let result = decrypt_protected_payload(SIGNATURE, PURPOSE, PAYLOAD);
        assert!(result.is_ok(), "expected successful decryption, got: {:?}", result.err());
        let plaintext = result.unwrap();
        assert_eq!(plaintext, br#"{"seed":42}"#);
    }

    #[test]
    fn wrong_signature_fails_to_decrypt() {
        let wrong_sig = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let result = decrypt_protected_payload(wrong_sig, PURPOSE, PAYLOAD);
        assert!(result.is_err(), "wrong signature should not decrypt the payload");
    }

    #[test]
    fn wrong_purpose_fails_to_decrypt() {
        let result = decrypt_protected_payload(SIGNATURE, b"wrong-purpose", PAYLOAD);
        assert!(result.is_err(), "wrong purpose label should not decrypt the payload");
    }
}
