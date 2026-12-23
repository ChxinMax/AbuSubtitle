# -*- coding: utf-8 -*-
"""真实服务启动冒烟：核心 GET/POST 接口、前端产物与构建隔离。"""
import json
import os
import shutil
import unittest
import urllib.request
from pathlib import Path

from _srv import ROOT, get_json, post_json, start_server


class ApiSmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._ctx = start_server()
        cls.base = cls._ctx.__enter__()
        _, cfg = get_json(cls.base, "/api/config")
        cls.auth = {"X-ABS-Token": cfg["token"]}

    @classmethod
    def tearDownClass(cls):
        cls._ctx.__exit__(None, None, None)

    def test_get_endpoints(self):
        expected = [
            "/api/health", "/api/diagnostics", "/api/overview", "/api/formats",
            "/api/projects", "/api/templates", "/api/backup/list", "/api/task/list",
            "/api/storage/stats", "/api/fonts", "/api/config", "/api/logs?lines=5",
            "/api/asr/models", "/api/live/sessions",
        ]
        for ep in expected:
            with self.subTest(ep=ep):
                st, body = get_json(self.base, ep)
                self.assertEqual(st, 200, body)
                self.assertTrue(body.get("ok"), body)

    def test_diagnostics_checks(self):
        st, d = get_json(self.base, "/api/diagnostics")
        self.assertEqual(st, 200)
        checks = d["checks"]
        # 随仓库分发的产物（前端构建、内置字体）在任何环境都必须就绪
        for key in ("frontend", "fonts"):
            self.assertTrue(checks[key], "关键链路未就绪: " + key)
        # ffmpeg 与 ASR 模型不随源码仓库分发，仅在本地确实存在时要求就绪
        local_ffmpeg = bool(os.environ.get("ABSUB_FFMPEG")) or bool(shutil.which("ffmpeg")) or any(
            (Path(ROOT) / rel).is_file()
            for rel in ("bin/ffmpeg.exe", "vendor/ffmpeg/ffmpeg.exe", "ffmpeg.exe")
        )
        local_model = any(
            (Path(ROOT) / rel / "model.bin").is_file()
            for rel in ("models/whisper-faster", "models/whisper-large-v3-turbo")
        )
        if local_ffmpeg:
            self.assertTrue(checks["ffmpeg"], "本机 ffmpeg 未就绪")
        if local_model:
            self.assertTrue(checks["models"], "本机 ASR 模型未就绪")
        # 与 available_models() 的明细保持同源一致
        self.assertEqual(checks["models"], any(m["available"] for m in d["models"]))
        self.assertEqual(d["appBrand"], "AbuSubtitle")
        self.assertEqual(d["appVersion"], "V1.0")
        self.assertEqual(d["engines"]["subtitleFormats"], 22)

    def test_subtitle_parse_export_qc(self):
        srt = "1\n00:00:00,000 --> 00:00:02,000\n测试字幕\n"
        st, r = post_json(self.base, "/api/format/parse",
                          {"filename": "a.srt", "text": srt}, self.auth)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["count"], 1)
        self.assertEqual(r["rows"][0]["text"], "测试字幕")
        proj = {"name": "冒烟工程", "settings": {"fps": 30, "safeArea": 90},
                "subtitles": r["rows"]}
        st, r = post_json(self.base, "/api/export/subtitle",
                          {"project": proj, "format": "srt"}, self.auth)
        self.assertEqual(st, 200, r)
        self.assertIn("测试字幕", r["text"])
        st, r = post_json(self.base, "/api/qc/check", {"project": proj}, self.auth)
        self.assertEqual(st, 200, r)
        self.assertIn("summary", r["result"])

    def test_frontend_entry_no_legacy_scripts(self):
        with urllib.request.urlopen(self.base + "/", timeout=8) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn('id="root"', html)
        for legacy in ("/js/core.js", "/js/formats.js", "/js/qc.js"):
            self.assertNotIn(legacy, html, "主入口仍加载旧脚本: " + legacy)
        dist_html = (Path(ROOT) / "dist" / "index.html").read_text(encoding="utf-8")
        for legacy in ("/js/core.js", "/js/formats.js", "/js/qc.js"):
            self.assertNotIn(legacy, dist_html)

    def test_build_meta_injected(self):
        with urllib.request.urlopen(self.base + "/", timeout=8) as resp:
            html = resp.read().decode("utf-8")
        _, health = get_json(self.base, "/api/health")
        self.assertIn('<meta name="abs-build" content="%s">' % health["build"], html)

    def test_github_url_reserved(self):
        """关于页/帮助中心/首页的 GitHub 地址须与后端配置同源。"""
        _, cfg = get_json(self.base, "/api/config")
        url = cfg.get("githubUrl", "")
        self.assertTrue(url.startswith("https://github.com/"), url)
        const_js = (Path(ROOT) / "frontend" / "src" / "constants.js").read_text(encoding="utf-8")
        self.assertIn("APP_GITHUB_URL = '%s'" % url, const_js)
        home = (Path(ROOT) / "home.html").read_text(encoding="utf-8")
        self.assertIn('href="%s"' % url, home)
        help_jsx = (Path(ROOT) / "frontend" / "src" / "components" / "Help.jsx").read_text(encoding="utf-8")
        self.assertIn("APP_GITHUB_URL", help_jsx)


if __name__ == "__main__":
    unittest.main(verbosity=2)
