use crate::bridge::CoreBridge;
use serde_json::Value;
use tauri::State;

/// The single generic entry point the frontend uses to talk to the core
/// engine: `invoke('core_call', { method: 'system.ping', params: {} })`.
/// Kept generic (rather than one #[tauri::command] per RPC method) so new
/// core methods never require a matching Rust change - see
/// frontend/src/core/client.ts for the typed wrapper around this.
#[tauri::command]
pub async fn core_call(
    bridge: State<'_, CoreBridge>,
    method: String,
    params: Option<Value>,
) -> Result<Value, Value> {
    bridge
        .call(method, params.unwrap_or(Value::Object(Default::default())))
        .await
}
