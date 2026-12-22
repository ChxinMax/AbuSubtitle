# -*- coding: utf-8 -*-
"""片头/片尾卡片：后端时间窗口与 ASS 导出回归。
前端 card-timing.js 的时间语义须与此文件对拍一致。"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def _project(intro=None, outro=None, duration=60, mode="karaoke"):
    p = {"mode": mode, "duration": duration, "subtitles": []}
    if intro is not None:
        p["intro"] = intro
    if outro is not None:
        p["outro"] = outro
    return p


class CardTimingTest(unittest.TestCase):
    def test_intro_window_from_zero(self):
        card, start, end, visible = server.card_window(
            _project(intro={"enabled": True, "text": "歌名", "duration": 3}), "intro")
        self.assertEqual((start, end), (0.0, 3.0))
        self.assertTrue(visible)

    def test_outro_window_from_end(self):
        _, start, end, visible = server.card_window(
            _project(outro={"enabled": True, "text": "感谢观看", "duration": 2}), "outro")
        self.assertEqual((start, end), (58.0, 60.0))
        self.assertTrue(visible)

    def test_disabled_or_empty_not_visible(self):
        _, _, _, v1 = server.card_window(_project(intro={"enabled": False, "text": "x"}), "intro")
        _, _, _, v2 = server.card_window(_project(intro={"enabled": True, "text": "   "}), "intro")
        self.assertFalse(v1 or v2)

    def test_duration_falls_back_to_subtitle_end(self):
        p = {"mode": "karaoke", "subtitles": [{"start": 0, "end": 12.5}],
             "outro": {"enabled": True, "text": "尾部", "duration": 2}}
        _, start, end, visible = server.card_window(p, "outro")
        self.assertEqual((start, end), (10.5, 12.5))
        self.assertTrue(visible)

    def test_dialogue_has_single_override_braces_and_fad(self):
        p = _project(intro={"enabled": True, "text": "第一行\n第二行", "duration": 3,
                            "fade": 0.5, "fontSize": 64, "position": "center"})
        line = server.card_dialogue(p, "intro", 1920, 1080).strip()
        self.assertTrue(line.startswith("Dialogue: 0,"))
        self.assertIn("{\\an5\\pos(960,540)", line)
        self.assertIn("\\fad(500,500)", line)
        self.assertIn("\\N", line)
        self.assertNotIn("{{", line)
        self.assertNotIn("}}{", line)

    def test_dialogue_color_respects_green_export(self):
        p = _project(intro={"enabled": True, "text": "标题", "duration": 3, "color": "#ffffff"})
        normal = server.card_dialogue(p, "intro", 1920, 1080)
        green = server.card_dialogue(p, "intro", 1920, 1080, green=True)
        self.assertIn("\\1c&H00ffffff", normal)
        self.assertIn("\\1c&H0044FFFF", green)

    def test_subtitle_font_shape_spacing(self):
        p = _project(intro={"enabled": True, "text": "歌名", "subtitle": "演唱者\n专辑", "duration": 3,
                            "fontFamily": "Microsoft YaHei", "bold": False, "italic": True,
                            "letterSpacing": 8, "subFontSize": 30, "subColor": "#ffcc00"})
        line = server.card_dialogue(p, "intro", 1920, 1080)
        self.assertIn("\\fnMicrosoft YaHei", line)
        self.assertIn("\\b0", line)
        self.assertIn("\\i1", line)
        self.assertIn("\\fsp8", line)
        self.assertIn("\\fs30", line)
        self.assertIn("\\1c&H0000ccff", line)
        self.assertGreaterEqual(line.count("\\N"), 2)

    def test_alignment_nine_grid(self):
        for pv, ph, tag in [("top", "left", "\\an7"), ("center", "center", "\\an5"), ("bottom", "right", "\\an3")]:
            p = _project(intro={"enabled": True, "text": "x", "position": pv, "alignH": ph})
            self.assertIn(tag, server.card_dialogue(p, "intro", 1920, 1080))

    def test_independent_outline_shadow(self):
        p = _project(intro={"enabled": True, "text": "x", "duration": 3,
                            "outlineWidth": 0, "outlineColor": "#ff0000", "shadow": 5})
        line = server.card_dialogue(p, "intro", 1920, 1080)
        self.assertIn("\\bord0", line)
        self.assertIn("\\3c&H000000ff", line)
        self.assertIn("\\shad5", line)

    def test_animations(self):
        for anim, needle in [("zoom", "\\t(0,500,\\fscx100\\fscy100)"), ("slide", "\\move(")]:
            p = _project(intro={"enabled": True, "text": "x", "duration": 3, "fade": 0.5, "anim": anim})
            self.assertIn(needle, server.card_dialogue(p, "intro", 1920, 1080))

    def test_background_mask_and_green_skip(self):
        p = _project(intro={"enabled": True, "text": "x", "duration": 3,
                            "bgColor": "#000000", "bgOpacity": 0.5})
        normal = server.card_dialogue(p, "intro", 1920, 1080)
        self.assertIn("\\p1", normal)
        self.assertIn("m 0 0 l 1920 0 l 1920 1080 l 0 1080", normal)
        self.assertIn("\\alpha&H", normal)
        green = server.card_dialogue(p, "intro", 1920, 1080, green=True)
        self.assertNotIn("\\p1", green)

    def test_old_project_backward_compat(self):
        p = _project(intro={"enabled": True, "text": "老工程", "duration": 3})
        line = server.card_dialogue(p, "intro", 1920, 1080)
        self.assertTrue(line.startswith("Dialogue: 0,"))
        self.assertIn("\\an5", line)
        self.assertIn("\\b1", line)


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(CardTimingTest)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
