# -*- coding: utf-8 -*-
"""实时直播 WebSocket：握手后状态广播与主机配置路径（覆盖 live.py 注入完整性）。"""
import base64
import builtins
import json
import os
import socket
import struct
import symtable
import unittest
from pathlib import Path

from _srv import ROOT, get_json, start_server


def _recv_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("websocket closed")
        buf.extend(chunk)
    return bytes(buf)


def _recv_text(sock):
    b0, b1 = _recv_exact(sock, 2)
    opcode = b0 & 0x0F
    length = b1 & 0x7F
    if length == 126:
        length = struct.unpack("!H", _recv_exact(sock, 2))[0]
    elif length == 127:
        length = struct.unpack("!Q", _recv_exact(sock, 8))[0]
    payload = _recv_exact(sock, length)
    if opcode != 1:
        return None
    return json.loads(payload.decode("utf-8"))


def _send_text(sock, obj):
    payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    mask = os.urandom(4)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    head = bytes([0x81])
    if len(payload) < 126:
        head += bytes([0x80 | len(payload)])
    elif len(payload) < 65536:
        head += bytes([0x80 | 126]) + struct.pack("!H", len(payload))
    else:
        head += bytes([0x80 | 127]) + struct.pack("!Q", len(payload))
    sock.sendall(head + mask + masked)


def _connect_ws(port, token, role="host", session="live-selftest"):
    sock = socket.create_connection(("127.0.0.1", port), timeout=8)
    req = (
        "GET /ws/live?session=%s&role=%s&token=%s HTTP/1.1\r\n"
        "Host: 127.0.0.1:%d\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    ) % (session, role, token, port)
    sock.sendall(req.encode("utf-8"))
    header = bytearray()
    while b"\r\n\r\n" not in header:
        chunk = sock.recv(4096)
        if not chunk:
            raise EOFError("handshake closed")
        header.extend(chunk)
    assert b"101 Switching Protocols" in header, header.decode("utf-8", "replace")
    return sock


class LiveWsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._ctx = start_server()
        cls.base = cls._ctx.__enter__()
        cls.port = int(cls.base.rsplit(":", 1)[1])
        _, cfg = get_json(cls.base, "/api/config")
        cls.token = cfg["token"]

    @classmethod
    def tearDownClass(cls):
        cls._ctx.__exit__(None, None, None)

    def test_hello_and_status_frames(self):
        """连接即广播 status；若 live.py 漏注入 _engine_state 会抛 NameError 并断连。"""
        with _connect_ws(self.port, self.token, role="host") as sock:
            hello = _recv_text(sock)
            status = _recv_text(sock)
        self.assertEqual(hello["type"], "hello")
        self.assertEqual(hello["role"], "host")
        self.assertEqual(status["type"], "status")
        self.assertIn("engine", status)
        self.assertIn("device", status)

    def test_backend_modules_no_undefined_globals(self):
        """模块拆分后不得残留未注入的 server 全局引用（如 _engine_state）。"""
        for name in ("server.py", "audio_analysis.py", "ass_render.py",
                     "media_render.py", "live.py"):
            path = Path(ROOT) / "backend" / name
            st = symtable.symtable(path.read_text(encoding="utf-8"), str(path), "exec")
            top = set(st.get_identifiers()) | set(dir(builtins))
            bad = []

            def walk(t):
                for s in t.get_symbols():
                    if s.is_global() and s.is_referenced() and s.get_name() not in top:
                        bad.append(s.get_name())
                for c in t.get_children():
                    walk(c)

            walk(st)
            self.assertEqual(bad, [], "%s 存在未注入全局: %s" % (name, bad))

    def test_host_config_status(self):
        with _connect_ws(self.port, self.token, role="host", session="live-selftest-cfg") as sock:
            _recv_text(sock)  # hello
            _recv_text(sock)  # status
            _send_text(sock, {"type": "config", "language": "zh", "latency": 1.0})
            status = _recv_text(sock)
        self.assertEqual(status["type"], "status")
        self.assertEqual(status["language"], "zh")


if __name__ == "__main__":
    unittest.main(verbosity=2)
