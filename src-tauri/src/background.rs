//! Token Monitor v0.111.0 backgroundImage.js 的本地副本约束。只读写固定文件，
//! 源文件由 WebView 文件选择器交给用户所在的主窗口，IPC 不接收任何路径。
use crate::settings::Shared;
use std::{
    fs,
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Emitter, State,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

pub const FILE_NAME: &str = "background-image.png";
const LIMIT: usize = 8 * 1024 * 1024;
const INVALID: &str = "背景图片无效或过大";
const ERROR: &str = "无法保存背景图片";

fn valid_header(data: &[u8]) -> bool {
    if data.len() < 24 || data.len() > LIMIT || !data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
    {
        return false;
    }
    [16, 20]
        .iter()
        .all(|&i| (1..=2000).contains(&u32::from_be_bytes(data[i..i + 4].try_into().unwrap())))
}

fn read(dir: &Path) -> Result<Vec<u8>, &'static str> {
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(dir.join(FILE_NAME))
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err(INVALID),
    };
    let meta = file.metadata().map_err(|_| INVALID)?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || meta.len() > LIMIT as u64
    {
        return Err(INVALID);
    }
    let mut data = Vec::with_capacity(meta.len() as usize);
    file.take(LIMIT as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    if !valid_header(&data) {
        return Err(INVALID);
    }
    Ok(data)
}

fn write(dir: &Path, data: &[u8]) -> Result<(), &'static str> {
    // 先核对长边和文件体积再解码，写入失败不能破坏现有图片。
    if !valid_header(data) || tauri::image::Image::from_bytes(data).is_err() {
        return Err(INVALID);
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| ERROR)?;
    temp.write_all(data).map_err(|_| ERROR)?;
    temp.persist(dir.join(FILE_NAME)).map_err(|_| ERROR)?;
    Ok(())
}

#[tauri::command]
pub async fn read_background(store: State<'_, Shared>) -> Result<Response, &'static str> {
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || read(&dir).map(Response::new))
        .await
        .map_err(|_| INVALID)?
}

#[tauri::command]
pub async fn save_background(
    app: AppHandle,
    store: State<'_, Shared>,
    request: Request<'_>,
) -> Result<(), &'static str> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err(INVALID);
    };
    if data.len() > LIMIT {
        return Err(INVALID);
    }
    let data = data.clone();
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || write(&dir, &data))
        .await
        .map_err(|_| ERROR)??;
    let _ = app.emit_to(crate::dashboard::LABEL, "background-changed", ());
    Ok(())
}

#[tauri::command]
pub fn clear_background(app: AppHandle, store: State<Shared>) -> Result<(), &'static str> {
    if let Err(e) = fs::remove_file(store.dir.join(FILE_NAME)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(ERROR);
        }
    }
    let _ = app.emit_to(crate::dashboard::LABEL, "background-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_rejects_oversized_invalid_or_missing_images() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(read(root).unwrap().is_empty());
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01".to_vec();
        assert!(valid_header(&png));
        assert_eq!(write(root, &png), Err(INVALID));
        png[16..20].copy_from_slice(&2001u32.to_be_bytes());
        assert!(!valid_header(&png));
        fs::write(root.join(FILE_NAME), b"invalid").unwrap();
        assert_eq!(read(root), Err(INVALID));
    }
}
