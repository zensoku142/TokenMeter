use std::io::Read;

pub(crate) fn limited_json<T: serde::de::DeserializeOwned>(
    reader: impl Read,
    limit: u64,
) -> Result<T, &'static str> {
    // from_reader 不自带缓冲，直接传文件或 HTTP 响应会逐字节读取。多读一字节以拒绝恰好截在完整 JSON 后的超长响应。
    let mut bytes = Vec::new();
    reader
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| {
            // reqwest 在响应头到达后仍可能超时，此时错误封装在 io::Error 中。
            if e.kind() == std::io::ErrorKind::TimedOut
                || e.get_ref()
                    .and_then(|cause| cause.downcast_ref::<reqwest::Error>())
                    .is_some_and(reqwest::Error::is_timeout)
            {
                "NETWORK_TIMEOUT"
            } else {
                "NETWORK_ERROR"
            }
        })?;
    if bytes.len() as u64 > limit {
        return Err("INVALID_RESPONSE");
    }
    serde_json::from_slice(&bytes).map_err(|_| "INVALID_RESPONSE")
}
