# -*- coding: utf-8 -*-
"""片头/片尾模板：装饰图分层与时间窗回归。"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def _project(**kw):
    p = {"mode": "karaoke", "duration": 60, "subtitles": [],
         "intro": {"enabled": True, "text": "歌名", "duration": 3,
                   "image": "__art_glow.png", "imageOpacity": 0.8},
         "stickers": [{"mediaId": "__art_frame.png", "start": 0, "end": 60,
                       "x": 0.5, "y": 0.5, "w": 0.2}]}
    p.update(kw)
    return p


class CardTemplatesTest(unittest.TestCase):
    def test_builtin_art_exists(self):
        for name in ("__art_glow.png", "__art_bokeh.png", "__art_frame.png"):
            src = os.path.join(ROOT, "assets", "builtin-art", name)
            dst = os.path.join(server.MEDIA_DIR, name)
            self.assertTrue(os.path.isfile(src), "缺少入库装饰图 " + name)
            self.assertTrue(os.path.isfile(dst), "缺少运行期装饰图 " + name)
            with open(src, "rb") as f:
                self.assertEqual(f.read(8), b"\x89PNG\r\n\x1a\n")

    def test_card_art_under_layer_and_window(self):
        items = server._card_art_items(_project())
        self.assertEqual(len(items), 1)
        it = items[0]
        self.assertEqual(it["_layer"], "under")
        self.assertEqual(it["mediaId"], "__art_glow.png")
        self.assertEqual((it["start"], it["end"]), (0.0, 3.0))
        self.assertAlmostEqual(it["opacity"], 0.8)

    def test_outro_art_follows_card_window(self):
        p = _project(intro={"enabled": False, "text": ""},
                     outro={"enabled": True, "text": "感谢观看", "duration": 4,
                            "image": "__art_bokeh.png"})
        items = server._card_art_items(p)
        self.assertEqual(len(items), 1)
        self.assertEqual((items[0]["start"], items[0]["end"]), (56.0, 60.0))

    def test_disabled_or_non_karaoke_has_no_card_art(self):
        self.assertEqual(server._card_art_items(_project(mode="media")), [])
        self.assertEqual(server._card_art_items(_project(mode="live")), [])
        self.assertEqual(server._card_art_items(_project(
            intro={"enabled": True, "text": "", "image": "__art_glow.png"},
            stickers=[])), [])
        self.assertEqual(server._card_art_items(_project(
            intro={"enabled": True, "text": "歌名", "image": ""},
            stickers=[])), [])

    def test_under_and_over_chains_separated(self):
        under, over, inputs = server._build_sticker_chain(_project(), 1920, 1080)
        self.assertIn("[2:v]", under)
        self.assertIn("overlay=", under)
        self.assertIn("enable='between(t,0,3)'", under)
        self.assertIn("[1:v]", over)
        self.assertIn("[base]", over)
        self.assertIn("enable='between(t,0,60)'", over)
        self.assertEqual(len(inputs), 8)  # 2 张图 × ['-loop','1','-i',path]

    def test_for_frame_only_visible_art(self):
        under, over, inputs = server._build_sticker_chain(
            _project(), 1920, 1080, t=10.0, for_frame=True)
        self.assertEqual(under, "")
        self.assertIn("overlay=", over)
        self.assertEqual(len(inputs), 4)

    def test_compose_filter_layer_order(self):
        under, over, _ = server._build_sticker_chain(_project(), 1920, 1080)
        fc = server._compose_filter("[0:v]scale=1920:1080,pad=1920:1080:0:0,",
                                    under, over, "ass=sub.ass")
        self.assertLess(fc.index("[vfit]"), fc.index("overlay="))
        self.assertLess(fc.index("[base]ass=sub.ass"), fc.index(over))
        self.assertIn("rr=1:gg=1:bb=1:aa=0.800", fc)
        no_art = server._compose_filter("[0:v]scale=1920:1080,pad=1920:1080:0:0,",
                                        "", over, "ass=sub.ass")
        self.assertIn("pad=1920:1080:0:0,ass=sub.ass[base];", no_art)


if __name__ == "__main__":
    unittest.main()
