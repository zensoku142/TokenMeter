"""Read-only quota bridge to the running Antigravity desktop app on Windows."""

from __future__ import annotations

import ctypes
import http.client
import json
import os
import socket
import struct
from contextlib import closing
from ctypes import wintypes
from pathlib import Path

_QUOTA_PATH = "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary"


def _desktop_process(pid: int) -> bool:
    # 退出的客户端会留下 hub 文件。PID 可能已被复用，不能只判断文件是否存在。
    if os.name != "nt" or type(pid) is not int or not 0 < pid < 2**32:
        return False
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
    ]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        name = ctypes.create_unicode_buffer(32768)
        length = wintypes.DWORD(len(name))
        if not kernel.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(length)):
            return False
        image = Path(name.value)
        return (image.name.lower() == "language_server.exe"
                and image.parent.name.lower() == "bin"
                and (image.parents[2] / "Antigravity.exe").is_file())
    finally:
        kernel.CloseHandle(handle)


def _owns_loopback(pid: int, port: int) -> bool:
    # 只核对客户端公布的本机监听端口，不探测其他端口。防止重启后连接到占用旧端口的程序。
    query = ctypes.WinDLL("iphlpapi").GetExtendedTcpTable
    size = wintypes.DWORD()
    args = (ctypes.byref(size), False, socket.AF_INET, 3, 0)  # TCP_TABLE_OWNER_PID_LISTENER
    if query(None, *args) != 122 or not 4 <= size.value <= 4 * 1024 * 1024:
        return False
    table = ctypes.create_string_buffer(size.value)
    if query(table, *args):
        return False
    count, = struct.unpack_from("<I", table)
    for i in range(min(count, (len(table) - 4) // 24)):
        _, address, local_port, _, _, owner = struct.unpack_from("<6I", table, 4 + i * 24)
        if owner == pid and address in (0, 0x0100007F) and socket.ntohs(local_port & 0xFFFF) == port:
            return True
    return False


def _descriptor(path: Path) -> dict:
    with path.open("rb") as stream:
        raw = stream.read(8193)
    info = json.loads(raw) if len(raw) <= 8192 else None
    if not isinstance(info, dict):
        raise ValueError("Invalid desktop service")
    return info


def active_hub() -> Path | None:
    root = Path.home() / ".gemini" / "antigravity" / "daemon"
    try:
        paths = sorted(root.glob("hub_*.json"), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    except OSError:
        return None
    for path in paths:
        try:
            if not path.is_symlink() and _desktop_process(_descriptor(path).get("pid", 0)):
                return path
        except (OSError, ValueError, RecursionError):
            continue
    return None


def read_quota(path: Path) -> dict:
    info = _descriptor(path)
    port = info.get("httpPort")
    pid = info.get("pid", 0)
    if type(port) is not int or not 0 < port < 65536 or not _desktop_process(pid):
        raise ConnectionError("Desktop service unavailable")
    # 仅将本次 IPC 握手发回所属进程。固定回环地址、固定方法，不走环境代理或跟随重定向。
    with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=5)) as connection:
        connection.connect()
        if not _owns_loopback(pid, port):
            raise ConnectionError("Desktop service changed")
        if not isinstance(info.get("csrfToken"), str) or not info["csrfToken"]:
            raise ConnectionError("Desktop session unavailable")
        connection.request("POST", _QUOTA_PATH, body=b"{}", headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "X-Codeium-Csrf-Token": info["csrfToken"],
        })
        response = connection.getresponse()
        if response.status != 200:
            raise ConnectionError("Desktop quota unavailable")
        raw = response.read(1024 * 1024 + 1)
    data = json.loads(raw) if len(raw) <= 1024 * 1024 else None
    if not isinstance(data, dict):
        raise ValueError("Invalid desktop quota")
    result = data.get("response", data)
    if not isinstance(result, dict):
        raise ValueError("Invalid desktop quota")
    return result
