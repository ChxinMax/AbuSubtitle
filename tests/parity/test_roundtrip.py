# -*- coding: utf-8 -*-
r"""格式往返闭环：自己导出的字幕，后端必须能自己认回来。

对每一种导出格式：render -> parse -> 断言行数/文本/时间/逐字边界。
SCC/EDL 是 ASCII 交付格式（中文有损是标准限制），用拉丁文本单独验证。
"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import format_engine  # noqa: E402
import server  # noqa: E402,F401  触发 ASS_RENDERER 注入


def project(ascii_only=False):
    text, text2 = ("HELLO WORLD", "Hello World") if ascii_only else ("你好 世界", "Hello World")
    syl = ([{"text": "H", "start": 1.0, "end": 1.5}, {"text": "E", "start": 1.5, "end": 2.0}]
           if ascii_only else
           [{"text": "你", "start": 1.0, "end": 1.5}, {"text": "好", "start": 1.5, "end": 2.0},
            {"text": "世", "start": 2.0, "end": 2.5}, {"text": "界", "start": 2.5, "end": 3.0}])
    return {
        "name": "往返测试", "duration": 6.0,
        "settings": {"canvas": {"w": 1920, "h": 1080}, "fps": 30},
        "style": {"kind": "karaoke", "fontFamily": "Glow Sans SC", "fontSize": 60,
                  "primary": "#ffffff", "secondary": "#35c8ff"},
        "subtitles": [{"id": "s1", "start": 1.0, "end": 3.0, "text": text,
                       "text2": text2, "syllables": syl}],
    }


# 可按字幕回导的格式（H5 播放器 / 工程文件不在其列）
ROUNDTRIP_KEYS = [
    "srt", "vtt", "vttWords", "ass", "lrc", "lrcEnhanced", "ksc",
    "ttml", "ebuttd", "scc", "edl", "fcpxml", "sami", "sbv",
    "microdvd", "subviewer2", "words", "bilingualSrt", "bilingualVtt", "bilingualAss",
]


class RoundTripTest(unittest.TestCase):

    def test_all_subtitle_formats_roundtrip(self):
        """20 种字幕格式：导出后均能解析出至少一行、时间码有效。"""
        for key in ROUNDTRIP_KEYS:
            with self.subTest(format=key):
                proj = project(ascii_only=(key in ("scc", "edl")))
                text, meta = format_engine.render(proj, key)
                rows = format_engine.parse("t." + meta["ext"], text)
                self.assertGreater(len(rows), 0, "%s 回读为空" % key)
                r = rows[0]
                self.assertTrue(r.get("text"), "%s 首行文本为空" % key)
                self.assertGreaterEqual(r["end"], r["start"], "%s 时间码倒挂" % key)
                self.assertEqual(len(r["id"]) > 0, True, "%s 缺少行 id" % key)

    def test_word_timing_preserved(self):
        r"""词级时间戳：ASS \kf、词级 VTT、KSC、TTML、词级 JSON 均保留逐字边界。"""
        expected = ["你", "好", "世", "界"]
        for key in ("ass", "vttWords", "ksc", "ttml", "words"):
            with self.subTest(format=key):
                text, meta = format_engine.render(project(), key)
                rows = format_engine.parse("t." + meta["ext"], text)
                self.assertTrue(rows, "%s 回读为空" % key)
                sylls = rows[0]["syllables"]
                self.assertEqual(len(sylls), 4, "%s 逐字数应为 4，实为 %d" % (key, len(sylls)))
                self.assertEqual([s["text"].strip() for s in sylls], expected,
                                 "%s 逐字文本不符" % key)
                # 逐字时间单调不减
                for i in range(1, len(sylls)):
                    self.assertGreaterEqual(sylls[i]["start"], sylls[i - 1]["start"],
                                            "%s 逐字时间倒挂" % key)

    def test_bilingual_text_preserved(self):
        """双语 VTT / SRT / ASS：原文与译文分别落位，不再出现文本空。"""
        for key in ("bilingualVtt", "bilingualSrt", "bilingualAss"):
            with self.subTest(format=key):
                text, meta = format_engine.render(project(), key)
                rows = format_engine.parse("t." + meta["ext"], text)
                self.assertTrue(rows, "%s 回读为空" % key)
                r = rows[0]
                self.assertIn("世界", r["text"], "%s 原文丢失" % key)
                self.assertIn("Hello", r["text2"], "%s 译文丢失" % key)

    def test_scc_ascii_roundtrip(self):
        """SCC 是 ASCII 隐藏字幕标准：拉丁文本可完整回读。"""
        text, _ = format_engine.render(project(ascii_only=True), "scc")
        rows = format_engine.parse("t.scc", text)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["text"], "HELLO WORLD")

    def test_non_subtitle_formats_rejected(self):
        """H5 播放器与工程文件不属于字幕文本，明确拒绝回导。"""
        for key in ("h5", "project"):
            with self.subTest(format=key):
                text, meta = format_engine.render(project(), key)
                with self.assertRaises(ValueError):
                    format_engine.parse("t." + meta["ext"], text)

    def test_fcpxml_sequence_timing(self):
        """FCPXML 多条 generator-clip 按帧时长顺序累加，时间不重叠。"""
        proj = project()
        proj["subtitles"] = [
            {"id": "a", "start": 1.0, "end": 2.0, "text": "A"},
            {"id": "b", "start": 3.0, "end": 4.0, "text": "B"},
        ]
        text, _ = format_engine.render(proj, "fcpxml")
        rows = format_engine.parse("t.fcpxml", text)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["text"], "A")
        self.assertEqual(rows[1]["text"], "B")
        self.assertLessEqual(rows[0]["end"], rows[1]["start"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
