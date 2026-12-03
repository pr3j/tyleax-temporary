//! Raises the bar against the *laziest* form of reverse engineering: running
//! `strings your_binary.exe | grep -i license` and reading off your server
//! URL, internal purpose-labels, or error messages verbatim. This does NOT
//! stop a real reverse engineer with a debugger - nothing at this layer
//! does. It stops the five-minute attempt, which is most of them, per the
//! actual goal here (make it cost more than a fair-priced license).
//!
//! The public key does NOT need obfuscating - it's explicitly not a secret,
//! see license.rs. Good candidates: your activation server URL, internal
//! purpose-labels for protected payloads, anything that helps someone map
//! out your protection scheme faster than they'd otherwise have to.
//!
//! Usage:
//! ```ignore
//! // Generate the obfuscated bytes once with the `encode` helper below
//! // (or the tiny Python one-liner in the module docs), paste the array
//! // literal into your source, decode at runtime:
//! const SERVER_URL_OBF: &[u8] = &[12, 21, 28, /* ... */];
//! let url = deobfuscate(SERVER_URL_OBF);
//! ```

const OBF_KEY: &[u8] = b"dahgan-obf-v1-x9Q";

/// XOR is its own inverse, so encode and decode are the same operation -
/// this one function does both, depending which direction you call it.
pub fn xor_transform(data: &[u8]) -> Vec<u8> {
    data.iter()
        .enumerate()
        .map(|(i, b)| b ^ OBF_KEY[i % OBF_KEY.len()])
        .collect()
}

/// Decodes an obfuscated byte array back into a String at runtime. Panics
/// if the bytes don't form valid UTF-8 after decoding, which would mean
/// the const array was transcribed wrong - better to fail loudly at first
/// use than silently ship a broken URL.
pub fn deobfuscate(obfuscated: &[u8]) -> String {
    String::from_utf8(xor_transform(obfuscated)).expect("deobfuscated bytes were not valid UTF-8 - check the const array was pasted correctly")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_correctly() {
        let original = "https://license.dahgan.com";
        let encoded = xor_transform(original.as_bytes());
        let decoded = deobfuscate(&encoded);
        assert_eq!(decoded, original);
    }

/// A helper for generating the const array to paste into your source -
/// run `cargo test print_obfuscated_bytes -- --nocapture` with your
/// real string substituted below, copy the printed array literal.
    #[test]
    fn print_obfuscated_bytes() {
        let secret = "https://license.dahgan.com";
        let encoded = xor_transform(secret.as_bytes());
        println!("const OBFUSCATED: &[u8] = &{:?};", encoded);
    }
}
