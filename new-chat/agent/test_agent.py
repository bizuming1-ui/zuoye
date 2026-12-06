"""端到端测试：模拟 WDA(REST + MJPEG) -> Agent -> 客户端。运行: python3 agent/test_agent.py"""
import http.client
import json
import os
import struct
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_mirror_agent as agent  # noqa: E402
from test_mjpeg_scan import make_jpeg  # noqa: E402

CALLS: list = []
FRAMES = [make_jpeg(size=(390 + i, 844)) for i in range(3)]


class FakeWDA(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _j(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/status":
            return self._j({"value": {"os": {"name": "iOS", "version": "17.4"}, "ready": True}})
        if self.path.endswith("/window/size"):
            return self._j({"value": {"width": 390, "height": 844}})
        if self.path == "/":  # MJPEG
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=BoundaryString")
            self.end_headers()
            try:
                for n in range(10_000):
                    # 第 0/1 帧相同(应被去重), 之后轮换
                    f = FRAMES[0] if n < 2 else FRAMES[n % 3]
                    self.wfile.write(b"--BoundaryString\r\nContent-type: image/jpeg\r\n"
                                     + f"Content-Length: {len(f)}\r\n\r\n".encode() + f + b"\r\n")
                    self.wfile.flush()
                    time.sleep(0.02)
            except OSError:
                pass
            return
        self._j({"value": None}, 404)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        CALLS.append((self.path, body))
        if self.path == "/session":
            return self._j({"value": {"sessionId": "SID1"}, "sessionId": "SID1"})
        self._j({"value": None})


def serve(handler_cls, port):
    s = ThreadingHTTPServer(("127.0.0.1", port), handler_cls)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


TOKEN = "t" * 40
ORIGIN = "https://console.example"


class AgentE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wda = serve(FakeWDA, 18100)
        cls.base_cfg = dict(token=TOKEN, wda_url="http://127.0.0.1:18100",
                            mjpeg_url="http://127.0.0.1:18100", port=18765, origins=[ORIGIN])
        cls.server, cls.state = agent.build_server(agent.Config(**cls.base_cfg))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.state.hub.start()
        deadline = time.time() + 5
        while time.time() < deadline and cls.state.hub.seq < 2:
            time.sleep(0.05)

    @classmethod
    def tearDownClass(cls):
        cls.state.hub.stop()
        cls.server.shutdown()
        cls.wda.shutdown()

    def req(self, method, path, body=None, token=TOKEN, origin=ORIGIN, host=None):
        c = http.client.HTTPConnection("127.0.0.1", 18765, timeout=5)
        h = {}
        if token:
            h["Authorization"] = f"Bearer {token}"
        if origin:
            h["Origin"] = origin
        if host:
            h["Host"] = host
        data = None
        if body is not None:
            data = json.dumps(body)
            h["Content-Type"] = "application/json"
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        return r, raw

    def test_health_public_and_cors(self):
        r, raw = self.req("GET", "/health", token=None)
        self.assertEqual(r.status, 200)
        self.assertEqual(json.loads(raw)["name"], "imirror-agent")
        self.assertEqual(r.getheader("Access-Control-Allow-Origin"), ORIGIN)

    def test_preflight(self):
        r, _ = self.req("OPTIONS", "/v1/tap", token=None)
        self.assertEqual(r.status, 204)
        self.assertEqual(r.getheader("Access-Control-Allow-Private-Network"), "true")
        r, _ = self.req("OPTIONS", "/v1/tap", token=None, origin="https://evil.example")
        self.assertEqual(r.status, 403)

    def test_foreign_origin_and_host_rejected(self):
        r, _ = self.req("GET", "/v1/info", origin="https://evil.example")
        self.assertEqual(r.status, 403)
        self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
        r, _ = self.req("GET", "/v1/info", host="evil.example:18765")  # DNS rebinding
        self.assertEqual(r.status, 403)

    def test_info(self):
        r, raw = self.req("GET", "/v1/info")
        d = json.loads(raw)
        self.assertEqual(r.status, 200)
        self.assertEqual(d["osVersion"], "17.4")
        self.assertEqual((d["width"], d["height"]), (390, 844))
        self.assertTrue(d["wda"])

    def test_stream_frames_are_valid_and_deduped(self):
        c = http.client.HTTPConnection("127.0.0.1", 18765, timeout=5)
        c.request("GET", "/v1/stream", headers={"Authorization": f"Bearer {TOKEN}", "Origin": ORIGIN})
        r = c.getresponse()
        self.assertEqual(r.status, 200)
        got = []
        while len(got) < 4:
            n = struct.unpack(">I", r.read(4))[0]
            if n == 0:
                continue
            got.append(r.read(n))
        c.close()
        for f in got:
            self.assertIn(f, FRAMES)
        self.assertGreater(self.state.hub.stats["duplicates"], 0)

    def test_tap_maps_normalized_to_points(self):
        CALLS.clear()
        r, _ = self.req("POST", "/v1/tap", {"x": 0.5, "y": 0.25})
        self.assertEqual(r.status, 200)
        path, body = [c for c in CALLS if c[0].endswith("/wda/tap/0")][-1]
        self.assertEqual(path, "/session/SID1/wda/tap/0")
        self.assertEqual((body["x"], body["y"]), (195.0, 211.0))

    def test_swipe_hold_button_keys(self):
        CALLS.clear()
        self.assertEqual(self.req("POST", "/v1/swipe", {"x1": .5, "y1": .9, "x2": .5, "y2": .1, "duration": 99})[0].status, 200)
        sw = [c for c in CALLS if "dragfromtoforduration" in c[0]][-1][1]
        self.assertEqual(sw["duration"], 2.0)  # 被夹到上限
        self.assertEqual(self.req("POST", "/v1/hold", {"x": .2, "y": .2})[0].status, 200)
        self.assertEqual(self.req("POST", "/v1/button", {"name": "home"})[0].status, 200)
        self.assertEqual(self.req("POST", "/v1/keys", {"text": "hi"})[0].status, 200)
        self.assertEqual([c for c in CALLS if c[0].endswith("/wda/keys")][-1][1], {"value": ["h", "i"]})

    def test_validation(self):
        self.assertEqual(self.req("POST", "/v1/tap", {"x": 2, "y": 0})[0].status, 400)
        self.assertEqual(self.req("POST", "/v1/tap", {"x": "a", "y": 0})[0].status, 400)
        self.assertEqual(self.req("POST", "/v1/tap", {"x": True, "y": 0})[0].status, 400)
        self.assertEqual(self.req("POST", "/v1/button", {"name": "rm -rf"})[0].status, 400)
        self.assertEqual(self.req("POST", "/v1/keys", {"text": "x" * 500})[0].status, 400)
        self.assertEqual(self.req("POST", "/v1/format-disk", {})[0].status, 404)

    def test_oversized_body(self):
        r, _ = self.req("POST", "/v1/keys", {"text": "a" * 10000})
        self.assertEqual(r.status, 400)


class ViewOnlyAndLockout(unittest.TestCase):
    def test_view_only_blocks_actions(self):
        wda = serve(FakeWDA, 18101)
        cfg = agent.Config(token=TOKEN, wda_url="http://127.0.0.1:18101", mjpeg_url="http://127.0.0.1:18101",
                           port=18766, origins=[ORIGIN], view_only=True)
        server, state = agent.build_server(cfg)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            c = http.client.HTTPConnection("127.0.0.1", 18766, timeout=5)
            c.request("POST", "/v1/tap", body='{"x":0.1,"y":0.1}',
                      headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
            self.assertEqual(c.getresponse().status, 403)
        finally:
            server.shutdown()
            wda.shutdown()

    def test_bad_token_lockout(self):
        cfg = agent.Config(token=TOKEN, port=18767, origins=[ORIGIN])
        server, state = agent.build_server(cfg)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            codes = []
            for _ in range(12):
                c = http.client.HTTPConnection("127.0.0.1", 18767, timeout=5)
                c.request("GET", "/v1/info", headers={"Authorization": "Bearer wrong"})
                codes.append(c.getresponse().status)
                c.close()
            self.assertEqual(codes[0], 401)
            self.assertEqual(codes[-1], 429)
            # 锁定期间连正确令牌也拒绝
            c = http.client.HTTPConnection("127.0.0.1", 18767, timeout=5)
            c.request("GET", "/v1/info", headers={"Authorization": f"Bearer {TOKEN}"})
            self.assertEqual(c.getresponse().status, 429)
        finally:
            server.shutdown()


if __name__ == "__main__":
    unittest.main(verbosity=1)
