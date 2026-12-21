# -*- coding: utf-8 -*-
r"""后端字幕格式引擎回归：22 种格式全部可渲染，交付格式跳过未打点行。"""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import format_engine  # noqa: E402
import server  # noqa: E402,F401  触发 ASS_RENDERER 注入


def project():
    return {
        "name": "引擎测试", "duration": 6.0,
        "settings": {"canvas": {"w": 1920, "h": 1080}, "fps": 30},
        "style": {"kind": "karaoke", "fontFamily": "Glow Sans SC", "fontSize": 60,
                  "primary": "#ffffff", "secondary": "#35c8ff",
                  "outline": "#000000", "outlineWidth": 3},
        "subtitles": [
            {"id": "s1", "start": 1.0, "end": 3.0, "text": "你好 世界", "text2": "Hello World",
             "syllables": [
                 {"text": "你", "start": 1.0, "end": 1.5},
                 {"text": "好", "start": 1.5, "end": 2.0},
                 {"text": "世", "start": 2.0, "end": 2.5},
                 {"text": "界", "start": 2.5, "end": 3.0}]},
            {"id": "s2", "start": None, "end": None, "text": "未打点文本"},
        ],
    }


class FormatEngineTest(unittest.TestCase):

    def test_all_exporters_render(self):
        self.assertEqual(len(format_engine.EXPORTERS), 22)
        for key in format_engine.EXPORTERS:
            text, meta = format_engine.render(project(), key)
            self.assertTrue(text, "%s 渲染为空" % key)
            self.assertTrue(meta["ext"] and meta["mime"] and meta["name"])

    def test_delivery_formats_skip_unpunched(self):
        srt, _ = format_engine.render(project(), "srt")
        self.assertIn("你好 世界", srt)
        self.assertNotIn("未打点文本", srt)
        raw, _ = format_engine.render(project(), "project")
        self.assertIn("未打点文本", raw)

    def test_words_json_shape(self):
        text, _ = format_engine.render(project(), "words")
        doc = json.loads(text)
        self.assertEqual(doc["format"], "abusub.words")
        self.assertEqual(len(doc["lines"]), 1)
        self.assertEqual(len(doc["lines"][0]["words"]), 4)

    def test_bilingual_and_h5(self):
        srt, _ = format_engine.render(project(), "bilingualSrt")
        self.assertIn("Hello World", srt)
        h5, _ = format_engine.render(project(), "h5")
        self.assertIn("<canvas", h5)
        self.assertIn("abusub.words", h5)

    def test_ass_uses_build_ass(self):
        text, _ = format_engine.render(project(), "ass")
        self.assertIn("[V4+ Styles]", text)
        self.assertIn("Dialogue:", text)
        self.assertIn("\\kf", text)

    def test_batch_and_unknown(self):
        files = format_engine.render_all(project())
        self.assertEqual(len(files), 22)
        with self.assertRaises(ValueError):
            format_engine.render(project(), "not-a-format")


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(FormatEngineTest)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
