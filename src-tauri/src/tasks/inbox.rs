//! Codex 只发送脱敏后的单条事件。监控关闭时本机信箱不存在，不缓存或重放旧消息。
use std::{
    fs::OpenOptions,
    io::{self, Write},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_IO_PENDING, INVALID_HANDLE_VALUE},
    Storage::FileSystem::ReadFile,
    System::{
        Mailslots::{CreateMailslotW, GetMailslotInfo},
        IO::{GetOverlappedResult, OVERLAPPED},
    },
};

const LIMIT: usize = 2048;
pub(super) fn name(exe: &std::path::Path) -> String {
    format!(
        r"\\.\mailslot\TokenMeter.Codex.{:016x}",
        super::tag((dirs::home_dir(), exe.as_os_str().to_ascii_lowercase()))
    )
}

pub(super) fn send(name: &str, event: &impl serde::Serialize) -> io::Result<()> {
    let mut writer = OpenOptions::new().write(true).open(name)?;
    // Windows 信箱以每次写入为消息边界，避免序列化器分多次写入。
    writer.write_all(&serde_json::to_vec(event)?)
}

pub struct Inbox(OwnedHandle);

impl Inbox {
    pub(super) fn new(name: &str) -> io::Result<Self> {
        let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
        let handle = unsafe { CreateMailslotW(wide.as_ptr(), LIMIT as u32, 0, std::ptr::null()) };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(handle) }))
    }

    pub(super) fn read<T: serde::de::DeserializeOwned>(&self) -> Option<T> {
        let handle = self.0.as_raw_handle();
        let mut count = 0;
        let mut buf = [0; LIMIT];
        let mut op = OVERLAPPED::default();
        let mut len = 0;
        // CreateMailslot 返回异步句柄。只有这个线程读取，等本次 I/O 结束后才能释放缓冲区。
        unsafe {
            if GetMailslotInfo(
                handle,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut count,
                std::ptr::null_mut(),
            ) == 0
                || count == 0
            {
                return None;
            }
            if ReadFile(handle, buf.as_mut_ptr(), LIMIT as u32, &mut len, &mut op) == 0
                && (GetLastError() != ERROR_IO_PENDING
                    || GetOverlappedResult(handle, &op, &mut len, 1) == 0)
            {
                return None;
            }
        }
        serde_json::from_slice(&buf[..len as usize]).ok()
    }
}
