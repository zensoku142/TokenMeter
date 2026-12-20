//! 每个权限请求独占一条本机管道。只有临时 Hook 进程等待，主程序只做非阻塞收发。
use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::windows::{
        ffi::OsStringExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    ptr::{null, null_mut},
    sync::atomic::{AtomicU8, Ordering},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, HANDLE, INVALID_HANDLE_VALUE},
    Security::{GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS},
    Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_WRITE_ATTRIBUTES,
        FILE_WRITE_DATA, PIPE_ACCESS_DUPLEX, SECURITY_ANONYMOUS, SYNCHRONIZE,
    },
    System::{
        Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId,
            GetNamedPipeServerProcessId, PeekNamedPipe, SetNamedPipeHandleState, PIPE_NOWAIT,
            PIPE_READMODE_MESSAGE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_MESSAGE,
        },
        Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
            PROCESS_NAME_NATIVE, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

const LIMIT: usize = 8192;
const MODE: u32 = PIPE_READMODE_MESSAGE | PIPE_NOWAIT;
const CONNECT: Duration = Duration::from_millis(1500);

fn name(id: &str) -> String {
    format!(r"\\.\pipe\TokenMeter.Codex.{id}")
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

// 以 Windows 报告的进程映像和登录会话为准。不能相信请求中的路径、进程号或仅凭管道名称。
fn identity(process: HANDLE) -> io::Result<(OsString, u32, i32)> {
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    let mut token = null_mut();
    let mut stats = TOKEN_STATISTICS::default();
    let mut returned = 0;
    unsafe {
        check(QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_NATIVE,
            path.as_mut_ptr(),
            &mut length,
        ))?;
        check(OpenProcessToken(process, TOKEN_QUERY, &mut token))?;
        let token = OwnedHandle::from_raw_handle(token);
        check(GetTokenInformation(
            token.as_raw_handle(),
            TokenStatistics,
            (&raw mut stats).cast(),
            size_of::<TOKEN_STATISTICS>() as u32,
            &mut returned,
        ))?;
    }
    let image = OsString::from_wide(&path[..length as usize]).to_ascii_lowercase();
    Ok((
        image,
        stats.AuthenticationId.LowPart,
        stats.AuthenticationId.HighPart,
    ))
}

fn verify(pipe: &File, server_side: bool) -> io::Result<()> {
    let mut pid = 0;
    let query = if server_side {
        GetNamedPipeClientProcessId
    } else {
        GetNamedPipeServerProcessId
    };
    check(unsafe { query(pipe.as_raw_handle(), &mut pid) })?;
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let peer = unsafe { OwnedHandle::from_raw_handle(handle) };
    if identity(peer.as_raw_handle())? != identity(unsafe { GetCurrentProcess() })? {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// 消息模式下只接受一次完整写入；空消息、断线、过长或部分写入都不能解释为决定。
fn send(mut pipe: &File, bytes: &[u8]) -> io::Result<()> {
    if pipe.write(bytes)? != bytes.len() {
        return Err(ErrorKind::WriteZero.into());
    }
    Ok(())
}

fn read(mut pipe: &File, bytes: &mut [u8]) -> io::Result<Option<usize>> {
    // 标准库的零字节读取不能区分非阻塞管道暂无消息和对端已退出。
    let mut available = 0;
    check(unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut available,
            null_mut(),
        )
    })?;
    if available == 0 {
        return Ok(None);
    }
    if available as usize > bytes.len() || pipe.read(bytes)? != available as usize {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(Some(available as usize))
}

pub(super) struct Pending {
    id: String,
    pipe: File,
}

impl Pending {
    pub(super) fn new() -> io::Result<Self> {
        let id = Uuid::new_v4().to_string();
        let wide: Vec<_> = name(&id).encode_utf16().chain([0]).collect();
        let handle = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS | MODE,
                1,
                LIMIT as u32,
                1,
                0,
                null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            id,
            pipe: unsafe { File::from_raw_handle(handle) },
        })
    }

    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn wait(self, request: &[u8], timeout: Duration) -> io::Result<u8> {
        if request.is_empty() || request.len() >= LIMIT {
            return Err(ErrorKind::InvalidInput.into());
        }
        let start = Instant::now();
        loop {
            if start.elapsed() >= CONNECT.min(timeout) {
                return Err(ErrorKind::TimedOut.into());
            }
            // 非阻塞管道首次监听成功并不表示已连接，只有 PIPE_CONNECTED 才能发送请求。
            if unsafe { ConnectNamedPipe(self.pipe.as_raw_handle(), null_mut()) } == 0 {
                let error = io::Error::last_os_error();
                match error.raw_os_error().map(|v| v as u32) {
                    Some(ERROR_PIPE_CONNECTED) => break,
                    Some(ERROR_PIPE_LISTENING) => {}
                    _ => return Err(error),
                }
            }
            thread::sleep(Duration::from_millis(15));
        }
        verify(&self.pipe, true)?;
        send(&self.pipe, request)?;
        while start.elapsed() < timeout {
            let mut answer = [0];
            if read(&self.pipe, &mut answer)?.is_some() {
                return Ok(answer[0]);
            }
            thread::sleep(Duration::from_millis(25));
        }
        Err(ErrorKind::TimedOut.into())
    }
}

pub(super) struct Peer {
    pipe: File,
    phase: AtomicU8,
}

impl Peer {
    pub(super) fn connect(id: &str) -> io::Result<Self> {
        if !Uuid::parse_str(id).is_ok_and(|v| v.get_version_num() == 4 && v.to_string() == id) {
            return Err(ErrorKind::InvalidInput.into());
        }
        // 限制到读写本条消息所需的权限，不给服务端模拟主程序身份的能力。
        let pipe = OpenOptions::new()
            .access_mode(
                FILE_READ_DATA
                    | FILE_WRITE_DATA
                    | FILE_READ_ATTRIBUTES
                    | FILE_WRITE_ATTRIBUTES
                    | SYNCHRONIZE,
            )
            .security_qos_flags(SECURITY_ANONYMOUS)
            .open(name(id))?;
        verify(&pipe, false)?;
        check(unsafe { SetNamedPipeHandleState(pipe.as_raw_handle(), &MODE, null(), null()) })?;
        Ok(Self {
            pipe,
            phase: AtomicU8::new(0),
        })
    }

    pub(super) fn request(&self) -> io::Result<Option<Vec<u8>>> {
        let mut bytes = [0; LIMIT];
        let Some(n) = read(&self.pipe, &mut bytes)? else {
            return Ok(None);
        };
        if n >= LIMIT
            || self
                .phase
                .compare_exchange(0, 1, Ordering::Relaxed, Ordering::Relaxed)
                .is_err()
        {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok(Some(bytes[..n].to_vec()))
    }

    pub(super) fn send(&self, decision: u8) -> io::Result<()> {
        // 读取完整请求后仅允许一次回应，并发点击也不能重复写入。
        self.phase
            .compare_exchange(1, 2, Ordering::Relaxed, Ordering::Relaxed)
            .map_err(|_| io::Error::from(ErrorKind::InvalidInput))?;
        send(&self.pipe, &[decision])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_round_trip_is_nonblocking_and_single_use() {
        let pending = Pending::new().unwrap();
        let peer = Peer::connect(pending.id()).unwrap();
        assert!(Peer::connect(pending.id()).is_err());
        assert!(peer.request().unwrap().is_none());
        assert!(peer.send(42).is_err());
        let timeout = Duration::from_secs(3);
        let hook = thread::spawn(move || pending.wait(&[7; LIMIT - 1], timeout));
        let start = Instant::now();
        loop {
            if let Some(request) = peer.request().unwrap() {
                assert_eq!(request, [7; LIMIT - 1]);
                break;
            }
            assert!(start.elapsed() < timeout);
            thread::sleep(Duration::from_millis(10));
        }
        peer.send(42).unwrap();
        assert!(peer.send(43).is_err());
        drop(peer);
        assert_eq!(hook.join().unwrap().unwrap(), 42);
    }

    #[test]
    fn cross_process_requires_the_same_image() {
        const KEY: &str = "TOKENMETER_TEST_REPLY_PIPE";
        if let Ok(id) = std::env::var(KEY) {
            let result = Peer::connect(&id);
            if std::env::var_os("TOKENMETER_TEST_REJECT_PEER").is_some() {
                assert!(result.is_err());
                return;
            }
            let peer = result.unwrap();
            let start = Instant::now();
            while start.elapsed() < CONNECT {
                if let Some(request) = peer.request().unwrap() {
                    assert_eq!(request, b"test");
                    peer.send(42).unwrap();
                    return;
                }
                thread::sleep(Duration::from_millis(10));
            }
            panic!("没有收到临时测试消息");
        }
        // 只在两个测试进程之间传递固定字节，不调用真实 Hook。复制品即使文件名相同也必须拒绝。
        let dir = tempfile::tempdir().unwrap();
        let exe = std::env::current_exe().unwrap();
        let copy = dir.path().join(exe.file_name().unwrap());
        std::fs::copy(&exe, &copy).unwrap();
        for path in [&exe, &copy] {
            let pending = Pending::new().unwrap();
            let mut cmd = std::process::Command::new(path);
            cmd.args([
                "--exact",
                "tasks::reply::tests::cross_process_requires_the_same_image",
            ])
            .env(KEY, pending.id())
            .env_remove("TOKENMETER_TEST_REJECT_PEER");
            if path == &copy {
                cmd.env("TOKENMETER_TEST_REJECT_PEER", "1");
            }
            let mut child = cmd.spawn().unwrap();
            let result = pending.wait(b"test", Duration::from_secs(3));
            assert!(child.wait().unwrap().success());
            if path == &copy {
                assert!(result.is_err());
            } else {
                assert_eq!(result.unwrap(), 42);
            }
        }
    }

    #[test]
    fn missing_client_bad_input_and_disconnect_never_produce_a_decision() {
        for id in [
            "",
            "../bad",
            r"\\remote\pipe\name",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(matches!(Peer::connect(id), Err(e) if e.kind()==ErrorKind::InvalidInput));
        }
        let timeout = Duration::from_millis(100);
        let pending = Pending::new().unwrap();
        assert_eq!(
            pending.wait(&[0; LIMIT], timeout).unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        let pending = Pending::new().unwrap();
        assert_eq!(
            pending.wait(b"test", timeout).unwrap_err().kind(),
            ErrorKind::TimedOut
        );
        let pending = Pending::new().unwrap();
        let peer = Peer::connect(pending.id()).unwrap();
        drop(pending);
        assert!(peer.request().is_err());
        let pending = Pending::new().unwrap();
        let _unanswered = Peer::connect(pending.id()).unwrap();
        assert_eq!(
            pending.wait(b"unanswered", timeout).unwrap_err().kind(),
            ErrorKind::TimedOut
        );
        let pending = Pending::new().unwrap();
        drop(Peer::connect(pending.id()).unwrap());
        assert!(pending.wait(b"test", timeout).is_err());
    }
}
