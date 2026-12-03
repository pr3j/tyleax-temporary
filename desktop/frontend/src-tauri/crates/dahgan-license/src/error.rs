use thiserror::Error;

#[derive(Debug, Error)]
pub enum LicenseError {
    #[error("license file is not valid JSON: {0}")]
    InvalidJson(#[from] serde_json::Error),

    #[error("license file is missing a 'signature' field")]
    MissingSignature,

    #[error("signature is not valid base64: {0}")]
    InvalidSignatureEncoding(String),

    #[error("signature length is wrong (expected 64 bytes)")]
    InvalidSignatureLength,

    #[error("signature does not match - this license file has been modified or is not genuine")]
    SignatureMismatch,

    #[error("license expired on {0}")]
    Expired(String),

    #[error("could not read license file: {0}")]
    Io(#[from] std::io::Error),

    #[error("activation failed: {0}")]
    ActivationFailed(String),

    #[error("network error during activation: {0}")]
    Network(String),
}
