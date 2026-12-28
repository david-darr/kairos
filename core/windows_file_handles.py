"""Windows handle-relative filesystem reads for confined paths."""
import ctypes as c
import hashlib
import msvcrt
import os
import struct
from ctypes import wintypes as w

kernel = c.WinDLL("kernel32", use_last_error=True)
ntdll = c.WinDLL("ntdll")


_STAT = struct.Struct("<Q6q4I")  # FILE_STAT_INFORMATION


class UnicodeString(c.Structure):
    _fields_ = [("length", w.USHORT), ("capacity", w.USHORT), ("buffer", w.LPWSTR)]


class ObjectAttributes(c.Structure):
    _fields_ = [("length", w.ULONG), ("root", w.HANDLE), ("name", c.POINTER(UnicodeString)),
                ("attributes", w.ULONG), ("descriptor", c.c_void_p), ("quality", c.c_void_p)]


class IoStatus(c.Structure):
    _fields_ = [("status", c.c_void_p), ("information", c.c_size_t)]


def _function(library, name, result, *arguments):
    fn = getattr(library, name)
    fn.restype, fn.argtypes = result, arguments
    return fn


_create = _function(kernel, "CreateFileW", w.HANDLE, w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p,
                    w.DWORD, w.DWORD, w.HANDLE)
close = _function(kernel, "CloseHandle", w.BOOL, w.HANDLE)
_process = _function(kernel, "GetCurrentProcess", w.HANDLE)
_duplicate = _function(kernel, "DuplicateHandle", w.BOOL, w.HANDLE, w.HANDLE, w.HANDLE,
                       c.POINTER(w.HANDLE), w.DWORD, w.BOOL, w.DWORD)
_info = _function(kernel, "GetFileInformationByHandleEx", w.BOOL, w.HANDLE, c.c_int, c.c_void_p, w.DWORD)
_by_handle = _function(kernel, "GetFileInformationByHandle", w.BOOL, w.HANDLE, c.c_void_p)
_final = _function(kernel, "GetFinalPathNameByHandleW", w.DWORD, w.HANDLE, w.LPWSTR, w.DWORD, w.DWORD)
_open = _function(ntdll, "NtCreateFile", w.LONG, c.POINTER(w.HANDLE), w.DWORD, c.POINTER(ObjectAttributes),
                  c.POINTER(IoStatus), c.c_void_p, w.ULONG, w.ULONG, w.ULONG, w.ULONG, c.c_void_p, w.ULONG)
_query = _function(ntdll, "NtQueryInformationFile", w.LONG, w.HANDLE, c.POINTER(IoStatus), c.c_void_p, w.ULONG, w.ULONG)
_error = _function(ntdll, "RtlNtStatusToDosError", w.ULONG, w.LONG)


def info(handle, kind, size):
    buffer = c.create_string_buffer(size)
    if not _info(handle, kind, buffer, size):
        raise c.WinError(c.get_last_error())
    return buffer.raw


def drive(path):
    # BACKUP_SEMANTICS and OPEN_REPARSE_POINT, with shared read/write/delete.
    handle = _create(path, 0x100081, 7, None, 3, 0x02200000, None)
    if handle == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    return handle


def child(parent, name, directory, write=False):
    buffer = c.create_unicode_buffer(name)
    length = len(name.encode("utf-16-le"))
    string = UnicodeString(length, length + 2, c.cast(buffer, w.LPWSTR))
    # OBJ_CASE_INSENSITIVE honours per-directory case sensitivity on NTFS.
    attrs = ObjectAttributes(c.sizeof(ObjectAttributes), parent, c.pointer(string), 0x40, None, None)
    result = w.HANDLE()
    # Synchronous, open the reparse point itself, and require the specified type.
    options = 0x200020 | (1 if directory else 0x40 if directory is False else 0)
    status = _open(c.byref(result), 0x100081 | (2 if write else 0), c.byref(attrs),
                   c.byref(IoStatus()), None, 0, 7, 1, options, None, 0)
    if status < 0:
        raise c.WinError(_error(status))
    return result.value


def attributes(handle):
    return int.from_bytes(info(handle, 9, 8)[:4], "little")  # FileAttributeTagInfo


_UNSUPPORTED = (1, 50, 87)  # ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED, ERROR_INVALID_PARAMETER


def identity(handle):
    """Volume serial and file ID, 48 hex characters.

    FILE_ID_INFO where the file system offers it. Shares that do not (the WSL 9P share) fall back to
    BY_HANDLE_FILE_INFORMATION's 32-bit volume serial and 64-bit file index, laid out the same way.
    On its own the fallback is not unique: see root_identity.
    """
    return _identity(handle)[0]


def _identity(handle):
    try:
        return info(handle, 18, 24).hex(), True  # FILE_ID_INFO (volume serial and 128-bit file ID)
    except OSError as error:
        if error.winerror not in _UNSUPPORTED:
            raise
    return _legacy_identity(handle), False


def root_identity(handle):
    """A folder's identity for as long as it exists: what checkpoints and the workspace key on.

    With FILE_ID_INFO: volume serial, file ID and creation time (a deleted folder's ID can be reused).
    Without it (measured on a live WSL 2 share, 2026-12-07): the volume serial is 0 on every distro and
    mount, the file index is the Linux inode number, which repeats across distros and across mounts, and
    the "creation time" is the earliest of the Linux times, so it moves whenever a file is added. There the
    identity is the inode number plus the folder's canonical path, and no creation time. A WSL folder that
    is renamed is therefore a new folder to its callers.
    """
    value, exact = _identity(handle)
    if exact:
        return value + ":" + info(handle, 0, 40)[:8].hex()  # FileBasicInfo creation time
    server, share, *rest = canonical(handle).lstrip("\\").split("\\")
    path = "\\".join([server.casefold(), share.casefold(), *rest])  # only the share's own names ignore case
    return value + ":path:" + hashlib.sha256(path.encode("utf-16-le", "surrogatepass")).hexdigest()[:32]


def _legacy_identity(handle):
    buffer = c.create_string_buffer(52)  # BY_HANDLE_FILE_INFORMATION
    if not _by_handle(handle, buffer):
        raise c.WinError(c.get_last_error())
    raw = buffer.raw
    serial = int.from_bytes(raw[28:32], "little")
    index = int.from_bytes(raw[44:48], "little") << 32 | int.from_bytes(raw[48:52], "little")
    return (serial.to_bytes(8, "little") + index.to_bytes(16, "little")).hex()


def stat_info(handle):
    """(file ID, last write, last change, size, attributes) in one call (FILE_STAT_INFORMATION, Windows 10 1709 and
    later), times as FILETIME ticks; None where the system or the volume does not offer it."""
    buffer = c.create_string_buffer(72)
    if _query(handle, c.byref(IoStatus()), buffer, 72, 68) != 0:
        return None
    file_id, _, _, written, changed, _, size, attrs, _, _, _ = _STAT.unpack(buffer.raw)
    return file_id, written, changed, size, attrs


def canonical(handle):
    buffer = c.create_unicode_buffer(520)  # most paths; clearing the full 64 KB for every file cost more than the call
    length = _final(handle, buffer, len(buffer), 0)
    if length >= len(buffer):
        buffer = c.create_unicode_buffer(32768)
        length = _final(handle, buffer, len(buffer), 0)
    if not length or length >= len(buffer):
        raise ValueError("Could not verify the opened path.")
    path = buffer.value
    return "\\\\" + path[8:] if path.startswith("\\\\?\\UNC\\") else path[4:] if path.startswith("\\\\?\\") else path


def entries(handle):
    # FILE_ID_BOTH_DIR_INFO, starting with FileIdBothDirectoryRestartInfo.
    kind = 11
    while True:
        try:
            body = info(handle, kind, 64 * 1024)
        except OSError as error:
            if error.winerror == 18:  # ERROR_NO_MORE_FILES
                return
            raise
        kind = 10
        offset = 0
        while True:
            next_offset = int.from_bytes(body[offset:offset + 4], "little")
            attrs = int.from_bytes(body[offset + 56:offset + 60], "little")
            count = int.from_bytes(body[offset + 60:offset + 64], "little")
            size = int.from_bytes(body[offset + 40:offset + 48], "little")
            name = body[offset + 104:offset + 104 + count].decode("utf-16-le", errors="surrogatepass")
            yield name, bool(attrs & 0x10), size, bool(attrs & 0x400)
            if not next_offset:
                break
            offset += next_offset


def fd(handle, write=False):
    try:
        return msvcrt.open_osfhandle(handle, os.O_BINARY | (os.O_RDWR if write else os.O_RDONLY))
    except OSError:
        close(handle)
        raise


def duplicate(handle):
    process, other = _process(), w.HANDLE()
    if not _duplicate(process, handle, process, c.byref(other), 0, False, 2):
        raise c.WinError(c.get_last_error())
    return other.value
