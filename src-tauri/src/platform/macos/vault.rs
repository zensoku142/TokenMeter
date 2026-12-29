//! macOS 钥匙串仅供 Rust 同步服务使用。
use security_framework::passwords;
const SERVICE: &str = "com.zensoku142.tokenmeter";

pub fn read(key: &str) -> Option<String> {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_some() {
        return None;
    }
    String::from_utf8(passwords::get_generic_password(SERVICE, key).ok()?).ok()
}
pub fn write(key: &str, value: &str) -> Result<(), String> {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_some() {
        return Err("测试模式禁止写入凭据".into());
    }
    passwords::set_generic_password(SERVICE, key, value.as_bytes())
        .map_err(|_| "无法保存到 macOS 钥匙串".into())
}
pub fn delete(key: &str) {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_none() {
        let _ = passwords::delete_generic_password(SERVICE, key);
    }
}
