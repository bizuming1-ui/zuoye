"""JPEG 帧扫描：优先使用 C 原生库(ctypes)，不可用时自动回退到等价的纯 Python 实现。"""
from __future__ import annotations

import ctypes
import os
import sys
from typing import Optional, Tuple

NEED_MORE, FOUND, INVALID = 0, 1, -1
_HERE = os.path.dirname(os.path.abspath(__file__))
_ABI = 2


def _load_native() -> Optional[ctypes.CDLL]:
    names = {
        "darwin": ["libmjpeg_scan.dylib"],
        "win32": ["mjpeg_scan.dll"],
    }.get(sys.platform, ["libmjpeg_scan.so"])
    for name in names:
        path = os.path.join(_HERE, "native", name)
        if not os.path.exists(path):
            continue
        try:
            lib = ctypes.CDLL(path)
            lib.mj_abi_version.restype = ctypes.c_int
            if lib.mj_abi_version() != _ABI:
                continue
            lib.mj_find_jpeg.argtypes = [
                ctypes.c_char_p,
                ctypes.c_size_t,
                ctypes.POINTER(ctypes.c_size_t),
                ctypes.POINTER(ctypes.c_size_t),
            ]
            lib.mj_find_jpeg.restype = ctypes.c_int
            lib.mj_fingerprint.argtypes = [ctypes.c_char_p, ctypes.c_size_t]
            lib.mj_fingerprint.restype = ctypes.c_uint64
            lib.mj_jpeg_size.argtypes = [
                ctypes.c_char_p,
                ctypes.c_size_t,
                ctypes.POINTER(ctypes.c_int),
                ctypes.POINTER(ctypes.c_int),
            ]
            lib.mj_jpeg_size.restype = ctypes.c_int
            return lib
        except (OSError, AttributeError):
            continue
    return None


_native = _load_native()
HAS_NATIVE = _native is not None


# ---------------------------------------------------------------- 纯 Python 回退
def _py_find_jpeg(buf: bytes) -> Tuple[int, int, int]:
    n = len(buf)
    i = 0
    while True:
        i = buf.find(b"\xff\xd8\xff", i)
        if i < 0:
            return NEED_MORE, max(n - 2, 0), 0
        break
    p = i + 2
    while True:
        if p >= n:
            return NEED_MORE, i, 0
        if buf[p] != 0xFF:
            return INVALID, i, i + 2
        while p < n and buf[p] == 0xFF:
            p += 1
        if p >= n:
            return NEED_MORE, i, 0
        m = buf[p]
        p += 1
        if m == 0xD9:
            return FOUND, i, p
        if m == 0x01 or 0xD0 <= m <= 0xD8:
            continue
        if m < 0xC0:
            return INVALID, i, i + 2
        if p + 2 > n:
            return NEED_MORE, i, 0
        seglen = (buf[p] << 8) | buf[p + 1]
        if seglen < 2:
            return INVALID, i, i + 2
        if p + seglen > n:
            return NEED_MORE, i, 0
        p += seglen
        if m == 0xDA:
            while True:
                q = buf.find(b"\xff", p)
                if q < 0 or q + 1 >= n:
                    return NEED_MORE, i, 0
                nxt = buf[q + 1]
                p = q
                if nxt != 0x00 and not (0xD0 <= nxt <= 0xD7):
                    break
                p = q + 2


def _py_fingerprint(buf: bytes) -> int:
    # 回退实现用 C 实现的 blake2b(速度远快于纯 Python 的 FNV)，仅用于“是否相同”的判断。
    import hashlib

    return int.from_bytes(hashlib.blake2b(buf, digest_size=8).digest(), "big")


def _py_jpeg_size(buf: bytes) -> Optional[Tuple[int, int]]:
    n = len(buf)
    if n < 4 or buf[0] != 0xFF or buf[1] != 0xD8:
        return None
    p = 2
    while p + 4 <= n:
        if buf[p] != 0xFF:
            return None
        while p < n and buf[p] == 0xFF:
            p += 1
        if p >= n:
            return None
        m = buf[p]
        p += 1
        if m in (0xD9, 0xDA):
            return None
        if m == 0x01 or 0xD0 <= m <= 0xD8:
            continue
        if p + 2 > n:
            return None
        seglen = (buf[p] << 8) | buf[p + 1]
        if seglen < 2 or p + seglen > n:
            return None
        if 0xC0 <= m <= 0xC2:
            if seglen < 7:
                return None
            return (buf[p + 5] << 8) | buf[p + 6], (buf[p + 3] << 8) | buf[p + 4]
        p += seglen
    return None


# ---------------------------------------------------------------- 对外接口
def find_jpeg(buf: bytes) -> Tuple[int, int, int]:
    """返回 (状态, start, end)；语义见 native/mjpeg_scan.c。"""
    if _native is not None:
        s, e = ctypes.c_size_t(0), ctypes.c_size_t(0)
        r = _native.mj_find_jpeg(buf, len(buf), ctypes.byref(s), ctypes.byref(e))
        return r, s.value, e.value
    return _py_find_jpeg(buf)


def fingerprint(buf: bytes) -> int:
    if _native is not None:
        return int(_native.mj_fingerprint(buf, len(buf)))
    return _py_fingerprint(buf)


def jpeg_size(buf: bytes) -> Optional[Tuple[int, int]]:
    if _native is not None:
        w, h = ctypes.c_int(0), ctypes.c_int(0)
        if _native.mj_jpeg_size(buf, len(buf), ctypes.byref(w), ctypes.byref(h)):
            return w.value, h.value
        return None
    return _py_jpeg_size(buf)


class FrameSplitter:
    """增量式切帧器：feed() 任意大小的数据块，返回其中已完整的 JPEG 帧。"""

    MAX_BUFFER = 16 * 1024 * 1024

    def __init__(self) -> None:
        self._buf = bytearray()

    def feed(self, chunk: bytes) -> list[bytes]:
        self._buf += chunk
        frames: list[bytes] = []
        while True:
            data = bytes(self._buf)
            status, start, end = find_jpeg(data)
            if status == FOUND:
                frames.append(data[start:end])
                del self._buf[:end]
            elif status == INVALID:
                del self._buf[:end]
            else:
                if start > 0:
                    del self._buf[:start]
                break
        if len(self._buf) > self.MAX_BUFFER:  # 防止异常输入撑爆内存
            self._buf.clear()
        return frames
