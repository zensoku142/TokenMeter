//! 只在 Rust 端使用 Windows 凭据管理器；公开设置和 IPC 响应均不包含密钥。
use sha2::{Digest, Sha256};
use std::{ptr, slice};
use windows_sys::Win32::Security::Credentials::*;

const CHUNKS: &str = "TokenMeter:chunks-v1:";
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

fn raw(target: &str) -> Option<String> {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_some() {
        return None;
    }
    let mut entry = ptr::null_mut();
    // CredReadW 返回的内存仅在 CredFree 前有效，先复制并解码再释放。
    unsafe {
        if CredReadW(wide(target).as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) == 0 {
            return None;
        }
        let item = &*entry;
        let len = item.CredentialBlobSize as usize;
        let value = if item.CredentialBlob.is_null() || !len.is_multiple_of(2) {
            None
        } else {
            let buf = slice::from_raw_parts(item.CredentialBlob, len);
            String::from_utf16(
                &buf.chunks_exact(2)
                    .map(|b| u16::from_le_bytes([b[0], b[1]]))
                    .collect::<Vec<_>>(),
            )
            .ok()
        };
        CredFree(entry.cast());
        value
    }
}
fn parts(manifest: &str) -> Option<(&str, usize, &str)> {
    let mut fields = manifest.strip_prefix(CHUNKS)?.split(':');
    let generation = fields.next()?;
    let count: usize = fields.next()?.parse().ok()?;
    let hash = fields.next()?;
    if generation.len() != 32
        || !generation.bytes().all(|c| c.is_ascii_hexdigit())
        || !(1..=1024).contains(&count)
        || hash.len() != 64
        || fields.next().is_some()
    {
        return None;
    }
    Some((generation, count, hash))
}
fn digest(value: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(
            value
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>()
        )
    )
}
fn read_target(target: &str) -> Option<String> {
    let head = raw(target)?;
    if !head.starts_with(CHUNKS) {
        return Some(head);
    }
    let (generation, count, hash) = parts(&head)?;
    let mut result = String::new();
    for i in 0..count {
        result.push_str(&raw(&format!("{target}/chunks/{generation}/{i}"))?);
    }
    (digest(&result) == hash).then_some(result)
}
pub fn read(key: &str) -> Option<String> {
    ["TokenMeter", "TokenSpider", "TokenScope"]
        .iter()
        .find_map(|prefix| read_target(&format!("{prefix}/{key}")).filter(|v| !v.is_empty()))
}

fn write_target(target: &str, value: &str) -> Result<(), String> {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_some() {
        return Err("测试模式禁止写入凭据".into());
    }
    let mut name = wide(target);
    let mut user = wide("TokenSpider");
    let mut buf: Vec<_> = value.encode_utf16().collect();
    let item = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        UserName: user.as_mut_ptr(),
        CredentialBlobSize: buf.len() as u32 * 2,
        CredentialBlob: buf.as_mut_ptr().cast(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    if unsafe { CredWriteW(&item, 0) } == 0 {
        return Err("Windows 凭据管理器保存失败".into());
    }
    Ok(())
}
pub fn delete(key: &str) {
    if std::env::var_os("TOKENMETER_E2E_DISABLE_CREDENTIALS").is_some() || !key.starts_with("V2_") {
        return;
    }
    let target = format!("TokenMeter/{key}");
    if let Some(manifest) = raw(&target) {
        if let Some((generation, count, _)) = parts(&manifest) {
            for i in 0..count {
                let part = wide(&format!("{target}/chunks/{generation}/{i}"));
                unsafe {
                    CredDeleteW(part.as_ptr(), CRED_TYPE_GENERIC, 0);
                }
            }
        }
        unsafe {
            CredDeleteW(wide(&target).as_ptr(), CRED_TYPE_GENERIC, 0);
        }
    }
}
pub fn write(key: &str, value: &str) -> Result<(), String> {
    let target = format!("TokenMeter/{key}");
    if value.encode_utf16().count() <= 1280 && !value.starts_with(CHUNKS) {
        return write_target(&target, value);
    }
    // 兼容旧版的长 Cookie 分段，写完每段后才发布清单，避免并发读出残缺值。
    let chars: Vec<_> = value.chars().collect();
    let count = chars.len().div_ceil(640);
    if count > 1024 {
        return Err("凭据过长".into());
    }
    let generation = uuid::Uuid::new_v4().simple().to_string();
    let mut saved = Vec::new();
    let result = (|| {
        for (i, part) in chars.chunks(640).enumerate() {
            let path = format!("{target}/chunks/{generation}/{i}");
            write_target(&path, &part.iter().collect::<String>())?;
            saved.push(path);
        }
        write_target(
            &target,
            &format!("{CHUNKS}{generation}:{count}:{}", digest(value)),
        )
    })();
    if result.is_err() {
        for path in saved {
            unsafe {
                CredDeleteW(wide(&path).as_ptr(), CRED_TYPE_GENERIC, 0);
            }
        }
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_chunk_count_cannot_trigger_unbounded_reads() {
        let prefix = format!("{CHUNKS}{}:", "a".repeat(32));
        let hash = digest("example");
        assert!(parts(&format!("{prefix}1025:{hash}")).is_none());
        assert_eq!(parts(&format!("{prefix}2:{hash}")).unwrap().1, 2);
    }
}
