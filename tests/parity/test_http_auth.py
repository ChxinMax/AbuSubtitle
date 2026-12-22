# -*- coding: utf-8 -*-
"""HTTP 写接口令牌校验、Host 头校验与 WebSocket 握手鉴权回归。"""
import http.client
import json
import unittest

from _srv import get_json, start_server


def raw_call(port, method, path, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request(method, path, body=body, headers=headers or {})
    r = c.getresponse()
    data = r.read().decode("utf-8", "replace")
    status = r.status
    c.close()
    return status, data


def ws_handshake(port, token=None):
    path = "/ws/live?session=auth-test&role=viewer"
    if token is not None:
        path += "&token=" + token
    status, _ = raw_call(port, "GET", path, headers={
        "Upgrade": "websocket",
        "Connection": "Upgrade",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version": "13",
    })
    return status


class HttpAuthTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._ctx = start_server()
        cls.base = cls._ctx.__enter__()
        cls.port = int(cls.base.rsplit(":", 1)[1])
        _, cfg = get_json(cls.base, "/api/config")
        cls.token = cfg["token"]
        assert cls.token

    @classmethod
    def tearDownClass(cls):
        cls._ctx.__exit__(None, None, None)

    def test_host_reject_empty_and_external(self):
        st, body = raw_call(self.port, "GET", "/api/health", headers={"Host": ""})
        self.assertEqual(st, 403, body)
        self.assertIn("forbidden host", body)
        st, body = raw_call(self.port, "GET", "/api/health", headers={"Host": "evil.example"})
        self.assertEqual(st, 403, body)
        st, _ = raw_call(self.port, "GET", "/api/health")
        self.assertEqual(st, 200)

    def test_post_requires_token(self):
        payload = json.dumps({"filename": "a.srt", "text": "1\n00:00:00,000 --> 00:00:01,000\n你好\n"})
        st, body = raw_call(self.port, "POST", "/api/format/parse", body=payload,
                            headers={"Content-Type": "application/json"})
        self.assertEqual(st, 403, body)
        self.assertIn("bad token", body)
        st, body = raw_call(self.port, "POST", "/api/format/parse", body=payload,
                            headers={"Content-Type": "application/json", "X-ABS-Token": "wrong"})
        self.assertEqual(st, 403, body)
        st, body = raw_call(self.port, "POST", "/api/format/parse", body=payload,
                            headers={"Content-Type": "application/json", "X-ABS-Token": self.token})
        self.assertEqual(st, 200, body)
        self.assertEqual(json.loads(body)["count"], 1)

    def test_delete_requires_token(self):
        st, body = raw_call(self.port, "DELETE", "/api/project?id=nonexistent")
        self.assertEqual(st, 403, body)
        st, body = raw_call(self.port, "DELETE", "/api/project?id=nonexistent",
                            headers={"X-ABS-Token": self.token})
        self.assertEqual(st, 404, body)

    def test_ws_requires_token(self):
        self.assertEqual(ws_handshake(self.port, token=None), 403)
        self.assertEqual(ws_handshake(self.port, token="wrong"), 403)
        self.assertEqual(ws_handshake(self.port, token=self.token), 101)


if __name__ == "__main__":
    unittest.main(verbosity=2)
