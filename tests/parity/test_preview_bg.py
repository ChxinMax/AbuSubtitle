# -*- coding: utf-8 -*-
"""预览底色：预设键与任意 #RRGGBB 自定义色解析回归。"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


class PreviewBgTest(unittest.TestCase):
    def test_presets(self):
        self.assertEqual(server.solid_bg_color("black"), "black")
        self.assertEqual(server.solid_bg_color("green"), "0x00B40A")
        self.assertEqual(server.solid_bg_color("RED"), "0xD32F2F")

    def test_custom_hex(self):
        self.assertEqual(server.solid_bg_color("#1e2a38"), "0x1E2A38")
        p = {"settings": {"previewBg": "#F5F0E6"}}
        self.assertEqual(server.solid_bg_color("", p), "0xF5F0E6")
        self.assertEqual(server.solid_bg_color("#2B6CB0", p), "0x2B6CB0")

    def test_invalid_falls_back(self):
        p = {"settings": {"previewBg": "not-a-color"}}
        self.assertEqual(server.solid_bg_color("", p), "black")
        self.assertEqual(server.solid_bg_color("#fff", {"settings": {"previewBg": "#123456"}}), "0x123456")
        self.assertEqual(server.solid_bg_color("0x123456"), "black")


if __name__ == "__main__":
    unittest.main()
