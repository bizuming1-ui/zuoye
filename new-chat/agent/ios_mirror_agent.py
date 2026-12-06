#!/usr/bin/env python3
"""
iMirror Agent —— 运行在你自己电脑上的本地桥接程序（只依赖 Python 标准库）

    iPhone (USB) ──usbmuxd/iproxy──► WebDriverAgent ──► 本 Agent(127.0.0.1) ──► 浏览器控制台

职责
  * 从 WebDriverAgent 的 MJPEG 端口取画面，用 C 库切帧/去重，以“长度前缀二进制流”转发给浏览器
  * 把浏览器发来的归一化(0~1)鼠标手势翻译为 WDA 的 点击/滑动/长按/按键/输入
安全设计（"不能有风险"的落地点）
  * 只监听 127.0.0.1；画面与操作数据不经过任何云端服务器
  * 每次启动生成 256 位随机令牌，Bearer 鉴权 + 恒定时间比较 + 失败锁定
  * Host 头白名单(防 DNS rebinding) + Origin 白名单(防恶意网页 CSRF)
  * 只允许连接回环地址上的 WDA(防 SSRF)；--view-only 只读模式；请求体大小/频率限制
  * 按键白名单，不暴露 WDA 的任意接口
"""
from __future__ import annotations

import argparse
import base64
import collections
import hmac
import http.client
import json
import os
import secrets
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mjpeg_scan  # noqa: E402

VERSION = "2.0.0"
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
MAX_BODY = 4096
BUTTONS = {"home": "home", "volumeUp": "volumeUp", "volumeDown": "volumeDown"}


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ===================================================================== WDA 客户端
class WDAError(Exception):
    pass


class WDAClient:
    def __init__(self, base_url: str, timeout: float = 8.0) -> None:
        u = urlsplit(base_url)
        self.host = u.hostname or "127.0.0.1"
        self.port = u.port or 80
        self.timeout = timeout
        self._lock = threading.Lock()
        self._sid: Optional[str] = None
        self._size: Tuple[float, float] = (0.0, 0.0)
        self._size_at = 0.0

    def _req(self, method: str, path: str, body: Optional[dict] = None) -> dict:
        conn = http.client.HTTPConnection(self.host, self.port, timeout=self.timeout)
        try:
            payload = json.dumps(body).encode() if body is not None else None
            headers = {"Content-Type": "application/json"} if payload else {}
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            raw = resp.read(16 * 1024 * 1024)
            try:
                data = json.loads(raw or b"{}")
            except ValueError:
                data = {"raw": raw[:200].decode("utf-8", "replace")}
            if resp.status >= 400:
                msg = ""
                if isinstance(data, dict):
                    v = data.get("value")
                    msg = (v.get("message") if isinstance(v, dict) else str(v)) or ""
                raise WDAError(f"WDA {resp.status}: {msg}"[:300])
            return data if isinstance(data, dict) else {"value": data}
        except (OSError, http.client.HTTPException) as e:
            raise WDAError(f"无法连接 WDA({self.host}:{self.port}): {e}") from e
        finally:
            conn.close()

    def status(self) -> dict:
        return self._req("GET", "/status")

    def session(self) -> str:
        with self._lock:
            if self._sid:
                return self._sid
            data = self._req("POST", "/session", {"capabilities": {}})
            sid = data.get("sessionId") or (data.get("value") or {}).get("sessionId")
            if not sid:
                raise WDAError("WDA 未返回 sessionId")
            self._sid = str(sid)
            return self._sid

    def _in_session(self, method: str, suffix: str, body: Optional[dict] = None) -> dict:
        for attempt in (0, 1):
            sid = self.session()
            try:
                return self._req(method, f"/session/{sid}{suffix}", body)
            except WDAError as e:
                if attempt == 0 and "session" in str(e).lower():
                    with self._lock:
                        self._sid = None
                    continue
                raise
        raise WDAError("unreachable")

    def window_size(self, max_age: float = 2.0) -> Tuple[float, float]:
        now = time.time()
        if self._size[0] > 0 and now - self._size_at < max_age:
            return self._size
        v = self._in_session("GET", "/window/size").get("value") or {}
        w, h = float(v.get("width", 0)), float(v.get("height", 0))
        if w <= 0 or h <= 0:
            raise WDAError("无法获取屏幕尺寸")
        self._size, self._size_at = (w, h), now
        return self._size

    def tap(self, x: float, y: float) -> None:
        self._in_session("POST", "/wda/tap/0", {"x": x, "y": y})

    def swipe(self, x1: float, y1: float, x2: float, y2: float, duration: float) -> None:
        self._in_session(
            "POST",
            "/wda/dragfromtoforduration",
            {"fromX": x1, "fromY": y1, "toX": x2, "toY": y2, "duration": duration},
        )

    def hold(self, x: float, y: float, duration: float) -> None:
        self._in_session("POST", "/wda/touchAndHold", {"x": x, "y": y, "duration": duration})

    def press(self, name: str) -> None:
        self._req("POST", "/wda/pressButton", {"name": name})

    def lock(self, unlock: bool = False) -> None:
        self._req("POST", "/wda/unlock" if unlock else "/wda/lock", {})

    def keys(self, text: str) -> None:
        self._in_session("POST", "/wda/keys", {"value": list(text)})

    def screenshot_png(self) -> bytes:
        v = self._req("GET", "/screenshot").get("value")
        if not isinstance(v, str):
            raise WDAError("截图失败")
        return base64.b64decode(v)

    def settings(self, fps: int, scale: int, quality: int) -> None:
        self._in_session(
            "POST",
            "/appium/settings",
            {
                "settings": {
                    "mjpegServerFramerate": fps,
                    "mjpegScalingFactor": scale,
                    "mjpegServerScreenshotQuality": quality,
                }
            },
        )


# ===================================================================== 画面中枢
class FrameHub:
    """只与 WDA 保持 1 条 MJPEG 连接，多个浏览器观看者共享最新一帧。"""

    def __init__(self, mjpeg_url: str, dedupe: bool = True) -> None:
        u = urlsplit(mjpeg_url)
        self.host, self.port = u.hostname or "127.0.0.1", u.port or 80
        self.path = u.path or "/"
        self.dedupe = dedupe
        self.cond = threading.Condition()
        self.frame: Optional[bytes] = None
        self.seq = 0
        self.fingerprint = 0
        self.connected = False
        self.size: Optional[Tuple[int, int]] = None
        self.stats: Dict[str, int] = {"frames": 0, "duplicates": 0, "bytes": 0}
        self.stop_event = threading.Event()
        self._thread = threading.Thread(target=self._run, name="frame-hub", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        with self.cond:
            self.cond.notify_all()

    def _run(self) -> None:
        backoff = 1.0
        while not self.stop_event.is_set():
            try:
                self._pump()
                backoff = 1.0
            except Exception as e:  # noqa: BLE001 - 持续重连
                if self.connected:
                    log(f"画面源断开: {e}")
                self.connected = False
                self.stop_event.wait(backoff)
                backoff = min(backoff * 1.7, 8.0)

    def _pump(self) -> None:
        conn = http.client.HTTPConnection(self.host, self.port, timeout=10)
        try:
            conn.request("GET", self.path)
            resp = conn.getresponse()
            if resp.status != 200:
                raise OSError(f"MJPEG HTTP {resp.status}")
            if not self.connected:
                log(f"已连接画面源 {self.host}:{self.port}")
            self.connected = True
            splitter = mjpeg_scan.FrameSplitter()
            while not self.stop_event.is_set():
                chunk = resp.read1(65536)
                if not chunk:
                    raise EOFError("stream closed")
                self.stats["bytes"] += len(chunk)
                for frame in splitter.feed(chunk):
                    self._publish(frame)
        finally:
            conn.close()

    def _publish(self, frame: bytes) -> None:
        fp = mjpeg_scan.fingerprint(frame)
        with self.cond:
            if self.dedupe and fp == self.fingerprint and self.frame is not None:
                self.stats["duplicates"] += 1
                return
            self.frame, self.fingerprint = frame, fp
            self.seq += 1
            self.stats["frames"] += 1
            if self.stats["frames"] % 30 == 1:
                self.size = mjpeg_scan.jpeg_size(frame)
            self.cond.notify_all()


# ===================================================================== 配置与状态
@dataclass
class Config:
    token: str
    wda_url: str = "http://127.0.0.1:8100"
    mjpeg_url: str = "http://127.0.0.1:9100"
    host: str = "127.0.0.1"
    port: int = 8765
    origins: List[str] = field(default_factory=list)
    view_only: bool = False
    dedupe: bool = True


class AgentState:
    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.wda = WDAClient(cfg.wda_url)
        self.hub = FrameHub(cfg.mjpeg_url, cfg.dedupe)
        self._fail_lock = threading.Lock()
        self._fails: collections.deque[float] = collections.deque()
        self._locked_until = 0.0
        self._act_lock = threading.Lock()
        self._acts: collections.deque[float] = collections.deque()

    # 认证失败 10 次/分钟 => 全局锁定 60 秒，令牌暴力破解不现实
    def locked(self) -> bool:
        return time.time() < self._locked_until

    def record_fail(self) -> None:
        now = time.time()
        with self._fail_lock:
            self._fails.append(now)
            while self._fails and now - self._fails[0] > 60:
                self._fails.popleft()
            if len(self._fails) >= 10:
                self._locked_until = now + 60
                self._fails.clear()
                log("⚠ 认证失败次数过多，已临时锁定 60 秒")

    def allow_action(self) -> bool:
        now = time.time()
        with self._act_lock:
            self._acts.append(now)
            while self._acts and now - self._acts[0] > 1:
                self._acts.popleft()
            return len(self._acts) <= 60


class BadRequest(Exception):
    pass


def unit(body: dict, key: str) -> float:
    v = body.get(key)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not (0.0 <= float(v) <= 1.0):
        raise BadRequest(f"{key} 必须是 0~1 的数字")
    return float(v)


def duration(body: dict, lo: float, hi: float, default: float) -> float:
    v = body.get("duration", default)
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise BadRequest("duration 必须是数字")
    return max(lo, min(hi, float(v)))


# ===================================================================== HTTP 处理
def make_handler(state: AgentState):
    cfg = state.cfg

    class Handler(BaseHTTPRequestHandler):
        server_version = f"iMirrorAgent/{VERSION}"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # 不记录 URL/令牌
            return

        # ---- 安全检查
        def _host_ok(self) -> bool:
            host = self.headers.get("Host", "")
            if host.startswith("["):
                name, _, rest = host[1:].partition("]")
                port = rest.lstrip(":")
            elif ":" in host:
                name, _, port = host.rpartition(":")
            else:
                name, port = host, ""
            return name in LOOPBACK and (port == "" or port == str(cfg.port))

        def _origin(self) -> Optional[str]:
            return self.headers.get("Origin")

        def _origin_ok(self) -> bool:
            o = self._origin()
            return o is None or o in cfg.origins

        def _cors(self) -> List[Tuple[str, str]]:
            o = self._origin()
            if o is None or o not in cfg.origins:
                return []
            return [
                ("Access-Control-Allow-Origin", o),
                ("Vary", "Origin"),
                ("Access-Control-Allow-Private-Network", "true"),
            ]

        def _send(self, code: int, body: bytes, ctype: str = "application/json", extra=()) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (*self._cors(), *extra):
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj: Any) -> None:
            self._send(code, json.dumps(obj, ensure_ascii=False).encode())

        def _read_body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                raise BadRequest("请求体过大")
            if n == 0:
                return {}
            try:
                v = json.loads(self.rfile.read(n))
            except ValueError as e:
                raise BadRequest("无效 JSON") from e
            if not isinstance(v, dict):
                raise BadRequest("请求体必须是 JSON 对象")
            return v

        def _authed(self) -> bool:
            if state.locked():
                self._json(429, {"ok": False, "error": "认证失败过多，已临时锁定"})
                return False
            auth = self.headers.get("Authorization", "")
            given = auth[7:] if auth.startswith("Bearer ") else ""
            if given and hmac.compare_digest(given.encode(), cfg.token.encode()):
                return True
            state.record_fail()
            self._json(401, {"ok": False, "error": "令牌无效"})
            return False

        # ---- 路由
        def do_OPTIONS(self) -> None:  # noqa: N802
            if not self._host_ok() or not self._origin_ok():
                return self._json(403, {"ok": False, "error": "forbidden"})
            self.send_response(204)
            for k, v in self._cors():
                self.send_header(k, v)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            self._dispatch("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._dispatch("POST")

        def _dispatch(self, method: str) -> None:
            try:
                if not self._host_ok():
                    return self._json(403, {"ok": False, "error": "Host 不在白名单"})
                if not self._origin_ok():
                    log(f"拒绝未授权来源 Origin={self._origin()!r}")
                    return self._json(403, {"ok": False, "error": "Origin 不在白名单，请用 --allow-origin 添加"})
                path = self.path.split("?", 1)[0]
                if method == "GET" and path == "/health":
                    return self._json(
                        200,
                        {"ok": True, "name": "imirror-agent", "version": VERSION,
                         "native": mjpeg_scan.HAS_NATIVE, "viewOnly": cfg.view_only},
                    )
                if not self._authed():
                    return
                if method == "GET" and path == "/v1/info":
                    return self._info()
                if method == "GET" and path == "/v1/stream":
                    return self._stream()
                if method == "GET" and path == "/v1/screenshot":
                    return self._screenshot()
                if method == "POST" and path.startswith("/v1/"):
                    return self._action(path[4:])
                self._json(404, {"ok": False, "error": "not found"})
            except BadRequest as e:
                self._json(400, {"ok": False, "error": str(e)})
            except WDAError as e:
                self._json(502, {"ok": False, "error": str(e)})
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                self.close_connection = True
            except Exception as e:  # noqa: BLE001
                log(f"内部错误: {type(e).__name__}: {e}")
                try:
                    self._json(500, {"ok": False, "error": "internal error"})
                except OSError:
                    self.close_connection = True

        def _info(self) -> None:
            info: Dict[str, Any] = {
                "ok": True, "version": VERSION, "viewOnly": cfg.view_only,
                "native": mjpeg_scan.HAS_NATIVE, "streaming": state.hub.connected,
                "stats": dict(state.hub.stats),
            }
            try:
                st = state.wda.status().get("value") or {}
                info["osVersion"] = (st.get("os") or {}).get("version")
                info["osName"] = (st.get("os") or {}).get("name")
                w, h = state.wda.window_size(0)
                info["width"], info["height"] = w, h
                info["wda"] = True
            except WDAError as e:
                info["wda"] = False
                info["wdaError"] = str(e)
            if state.hub.size:
                info["frame"] = {"w": state.hub.size[0], "h": state.hub.size[1]}
            self._json(200, info)

        def _screenshot(self) -> None:
            self._send(200, state.wda.screenshot_png(), "image/png")

        def _stream(self) -> None:
            hub = state.hub
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            for k, v in self._cors():
                self.send_header(k, v)
            self.end_headers()
            self.close_connection = True
            self.connection.settimeout(15)
            last_seq, last_sent = 0, 0.0
            log("观看者已连接")
            try:
                while not hub.stop_event.is_set():
                    with hub.cond:
                        hub.cond.wait_for(lambda: hub.seq != last_seq or hub.stop_event.is_set(), timeout=1.0)
                        seq, frame = hub.seq, hub.frame
                    now = time.time()
                    if frame is not None and (seq != last_seq or now - last_sent > 1.0):
                        self.wfile.write(struct.pack(">I", len(frame)) + frame)
                        last_seq, last_sent = seq, now
                    elif frame is None and now - last_sent > 2.0:
                        self.wfile.write(struct.pack(">I", 0))  # 心跳
                        last_sent = now
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
                pass
            finally:
                log("观看者已断开")

        def _action(self, name: str) -> None:
            body = self._read_body()
            if name == "quality":
                if cfg.view_only:
                    return self._json(403, {"ok": False, "error": "只读模式"})
                fps = int(max(1, min(60, body.get("fps", 30))))
                scale = int(max(10, min(100, body.get("scale", 60))))
                q = int(max(10, min(100, body.get("quality", 50))))
                state.wda.settings(fps, scale, q)
                return self._json(200, {"ok": True})
            if name not in {"tap", "swipe", "hold", "button", "lock", "unlock", "keys"}:
                return self._json(404, {"ok": False, "error": "unknown action"})
            if cfg.view_only:
                return self._json(403, {"ok": False, "error": "Agent 处于只读模式 (--view-only)"})
            if not state.allow_action():
                return self._json(429, {"ok": False, "error": "操作过于频繁"})

            if name == "tap":
                x, y = unit(body, "x"), unit(body, "y")
                w, h = state.wda.window_size()
                state.wda.tap(round(x * w, 1), round(y * h, 1))
            elif name == "swipe":
                x1, y1, x2, y2 = (unit(body, k) for k in ("x1", "y1", "x2", "y2"))
                w, h = state.wda.window_size()
                state.wda.swipe(round(x1 * w, 1), round(y1 * h, 1), round(x2 * w, 1), round(y2 * h, 1),
                                duration(body, 0.05, 2.0, 0.3))
            elif name == "hold":
                x, y = unit(body, "x"), unit(body, "y")
                w, h = state.wda.window_size()
                state.wda.hold(round(x * w, 1), round(y * h, 1), duration(body, 0.3, 5.0, 1.0))
            elif name == "button":
                btn = BUTTONS.get(str(body.get("name")))
                if not btn:
                    raise BadRequest("不支持的按键")
                state.wda.press(btn)
            elif name == "lock":
                state.wda.lock(False)
            elif name == "unlock":
                state.wda.lock(True)
            elif name == "keys":
                text = body.get("text")
                if not isinstance(text, str) or not (0 < len(text) <= 200):
                    raise BadRequest("text 必须是 1~200 个字符")
                state.wda.keys(text)
            self._json(200, {"ok": True})

    return Handler


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 16

    def handle_error(self, request: Any, client_address: Any) -> None:
        # 浏览器关闭标签页/取消请求会触发 ConnectionReset 等，属于正常现象，不打印堆栈
        exc = sys.exc_info()[1]
        if isinstance(exc, OSError):
            return
        log(f"连接处理异常: {type(exc).__name__}: {exc}")


def build_server(cfg: Config) -> Tuple[QuietServer, AgentState]:
    state = AgentState(cfg)
    server = QuietServer((cfg.host, cfg.port), make_handler(state))
    return server, state


# ===================================================================== 命令行
def _require_loopback(url: str, what: str, allow_remote: bool) -> None:
    host = urlsplit(url).hostname
    if host not in LOOPBACK and not allow_remote:
        sys.exit(f"✗ {what} 必须指向本机回环地址(127.0.0.1/localhost)，当前为 {host!r}。"
                 f"远程 WDA 请改用 SSH 隧道；确需放开请加 --allow-remote-wda。")


def start_iproxy(udid: Optional[str]) -> List[subprocess.Popen]:
    exe = shutil.which("iproxy")
    if not exe:
        sys.exit("✗ 找不到 iproxy。请先安装 libimobiledevice:  brew install libimobiledevice")
    procs = []
    for port in (8100, 9100):
        cmd = [exe, f"{port}:{port}"] + (["-u", udid] if udid else [])
        procs.append(subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        log(f"已启动 iproxy {port}:{port}（仅监听本机）")
    return procs


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="iMirror Agent: iPhone 镜像与鼠标控制本地桥接")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--wda", default="http://127.0.0.1:8100", help="WebDriverAgent 地址")
    ap.add_argument("--mjpeg", default="http://127.0.0.1:9100", help="WDA MJPEG 画面地址")
    ap.add_argument("--allow-origin", action="append", default=[], metavar="ORIGIN",
                    help="允许访问本 Agent 的控制台来源，如 https://your.app (可重复)")
    ap.add_argument("--view-only", action="store_true", help="只读：只看画面，禁止一切操作")
    ap.add_argument("--iproxy", action="store_true", help="自动启动 iproxy 转发 8100/9100")
    ap.add_argument("--udid", help="多设备时指定 UDID (配合 --iproxy)")
    ap.add_argument("--no-dedupe", action="store_true", help="关闭相同帧去重")
    ap.add_argument("--allow-remote-wda", action="store_true", help="允许非回环 WDA 地址(不推荐)")
    args = ap.parse_args(argv)

    _require_loopback(args.wda, "--wda", args.allow_remote_wda)
    _require_loopback(args.mjpeg, "--mjpeg", args.allow_remote_wda)

    origins = [o.rstrip("/") for o in args.allow_origin]
    for o in origins:
        if o == "*" or not o.startswith(("http://", "https://")):
            sys.exit(f"✗ 非法的 --allow-origin: {o!r}（不允许通配符，必须是完整来源）")
    token = os.environ.get("IMIRROR_TOKEN") or secrets.token_urlsafe(32)
    if len(token) < 16:
        sys.exit("✗ IMIRROR_TOKEN 太短(至少 16 字符)")

    cfg = Config(token=token, wda_url=args.wda, mjpeg_url=args.mjpeg, port=args.port,
                 origins=origins, view_only=args.view_only, dedupe=not args.no_dedupe)
    procs = start_iproxy(args.udid) if args.iproxy else []
    server, state = build_server(cfg)
    state.hub.start()

    def shutdown(*_: Any) -> None:
        log("正在关闭…")
        state.hub.stop()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    print("=" * 64)
    print(f" iMirror Agent v{VERSION}   native C: {'启用' if mjpeg_scan.HAS_NATIVE else '未编译(使用纯 Python 回退)'}")
    print(f" 监听    : http://127.0.0.1:{cfg.port}   (仅本机)")
    print(f" 模式    : {'只读 view-only' if cfg.view_only else '可控制'}")
    print(f" 允许来源: {', '.join(origins) or '(无 —— 浏览器将被拒绝，请添加 --allow-origin)'}")
    print(f" 访问令牌: {cfg.token}")
    print(" 把令牌粘贴到控制台页面。令牌每次启动都会变化，请勿分享给他人。")
    print("=" * 64, flush=True)
    try:
        server.serve_forever(poll_interval=0.3)
    finally:
        server.server_close()
        for p in procs:
            p.terminate()
    return 0


if __name__ == "__main__":
    sys.exit(main())
