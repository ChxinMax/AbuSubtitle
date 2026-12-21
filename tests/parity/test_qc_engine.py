# -*- coding: utf-8 -*-
r"""后端 QC 引擎回归：SMPTE 时间码、重叠/未打点/阅读速度规则。"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import qc_engine  # noqa: E402


class QCEngineTest(unittest.TestCase):

    def test_smpte_roundtrip(self):
        for fps in ("23.976", "25", "30", "60"):
            tc = qc_engine.sec_to_tc(10.0, fps)
            self.assertAlmostEqual(qc_engine.tc_to_sec(tc, fps), 10.0, delta=0.02, msg=fps)
        # drop-frame 的显示时间码 00:00:10:00 对应真实 10.01s，误差应在 1 帧内
        tc = qc_engine.sec_to_tc(10.0, "29.97")
        self.assertAlmostEqual(qc_engine.tc_to_sec(tc, "29.97"), 10.0, delta=0.04)

    def test_overlap_and_unpunched(self):
        p = {"name": "QC", "duration": 10, "settings": {"fps": 30}, "subtitles": [
            {"id": "a", "start": 1.0, "end": 2.0, "text": "第一句"},
            {"id": "b", "start": 1.9, "end": 3.0, "text": "第二句"},
            {"id": "c", "start": None, "end": None, "text": "未打点"},
        ]}
        r = qc_engine.check(p)
        codes = {x["code"] for x in r["issues"]}
        self.assertIn("OVERLAP", codes)
        self.assertIn("NOT_PUNCHED", codes)
        self.assertGreaterEqual(r["summary"]["errors"], 1)
        self.assertTrue(all("timecode" in x for x in r["issues"]))

    def test_speed_rule(self):
        p = {"name": "QC", "duration": 2, "settings": {"fps": 30}, "subtitles": [
            {"id": "a", "start": 0.0, "end": 1.0, "text": "一二三四五六七八九十" * 4},
        ]}
        r = qc_engine.check(p)
        self.assertIn("SPEED_HIGH", {x["code"] for x in r["issues"]})
        report = qc_engine.report_text(r, p)
        self.assertIn("字幕质量检查报告", report)

    def test_rules_override(self):
        p = {"name": "QC", "duration": 2, "settings": {"fps": 30}, "subtitles": [
            {"id": "a", "start": 0.0, "end": 1.0, "text": "这是一句比较长的字幕文本"},
        ]}
        loose = qc_engine.check(p, {"maxCharsPerLine": 100})["summary"]["warnings"]
        strict = qc_engine.check(p, {"maxCharsPerLine": 3})["summary"]["warnings"]
        self.assertLess(loose, strict)


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(QCEngineTest)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
