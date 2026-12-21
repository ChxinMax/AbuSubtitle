# -*- coding: utf-8 -*-
r"""build_ass 导出回归测试：把历史上反复出现的一致性 bug 固化成断言。

覆盖：
  1. 空格/标点保留（曾因只遍历 syllables 丢失原文空格）
  2. 描边宽度 0 不被回退成 4（曾因 `0 or 4` 假值陷阱）
  3. 字体名规范化：中文别名 -> 字库真实族名（曾因族名不匹配回退默认字体）
  4. 卡拉OK \kf 标签存在且时长为正
  5. 未打点行（时间为空）不导出，避免 0 时刻垃圾行

运行：python tests/parity/test_build_ass.py
"""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def make_project(**overrides):
    """构造最小测试工程：一句六字带空格的卡拉OK字幕。"""
    p = {
        "name": "测试工程",
        "settings": {"canvas": {"w": 1920, "h": 1080}},
        "style": {
            "kind": "karaoke", "fontFamily": "KaiTi", "fontSize": 60,
            "primary": "#ffffff", "secondary": "#35c8ff", "outline": "#000000",
            "outlineWidth": 3, "position": "bottom", "alignH": "center",
        },
        "subtitles": [{
            "start": 20.67, "end": 23.65,
            "text": "哀牢叠翠 龙川江长",
            "syllables": [
                {"text": "哀", "start": 20.67, "end": 21.25},
                {"text": "牢", "start": 21.25, "end": 21.69},
                {"text": "叠", "start": 21.69, "end": 22.1},
                {"text": "翠", "start": 22.1, "end": 22.54},
                {"text": "龙", "start": 22.54, "end": 22.74},
                {"text": "川", "start": 22.74, "end": 23.03},
                {"text": "江", "start": 23.03, "end": 23.32},
                {"text": "长", "start": 23.32, "end": 23.65},
            ],
        }],
    }
    for k, v in overrides.items():
        p[k] = v
    return p


def ass_text(project):
    path = server.build_ass(project)
    return open(path, encoding="utf-8-sig").read()


class BuildAssRegression(unittest.TestCase):

    def test_space_preserved(self):
        """历史 bug：只遍历 syllables 导致『哀牢叠翠 龙川江长』导出成无空格。"""
        txt = ass_text(make_project())
        dialogues = [l for l in txt.splitlines() if l.startswith("Dialogue")]
        # 至少一个 Dialogue 的正文中保留原文空格（kf 标签之间的空格）
        self.assertTrue(any("翠 " in l or "} " in l for l in dialogues),
                        "原文空格未保留在 ASS 输出中")

    def test_zero_outline_not_fallback(self):
        """历史 bug：outlineWidth=0 被 `or 4` 回退成 4px 描边。"""
        p = make_project()
        p["style"]["outlineWidth"] = 0
        txt = ass_text(p)
        style_line = next(l for l in txt.splitlines() if l.startswith("Style:"))
        # ASS Style 格式第 17 列是 Outline；0 必须保持 0
        cols = [c.strip() for c in style_line.split(",")]
        self.assertEqual(cols[16], "0", "描边宽度 0 被回退成 %s" % cols[16])

    def test_font_alias_normalized(self):
        """历史 bug：中文别名写进 ASS Fontname 导致 libass 回退默认字体。"""
        p = make_project()
        p["style"]["fontFamily"] = "未来荧黑"
        txt = ass_text(p)
        style_line = next(l for l in txt.splitlines() if l.startswith("Style:"))
        cols = [c.strip() for c in style_line.split(",")]
        self.assertEqual(cols[1], "Glow Sans SC", "字体别名未规范化为真实族名")

    def test_karaoke_tags_present(self):
        r"""卡拉OK 行必须带 \kf 标签，且时长为正数。"""
        txt = ass_text(make_project())
        self.assertIn("\\kf", txt, "缺少卡拉OK扫色标签")
        import re
        durations = [int(x) for x in re.findall(r"\\kf(\d+)", txt)]
        self.assertTrue(durations, "未找到 \\kf 时长")
        self.assertTrue(all(d > 0 for d in durations), "存在非正的 \\kf 时长: %s" % durations)

    def test_unpunched_lines_skipped(self):
        """未打点行（时间为空）不应导出为 0 时刻垃圾行。"""
        p = make_project()
        p["subtitles"].append({"start": None, "end": None, "text": "未打点文本"})
        txt = ass_text(p)
        self.assertNotIn("未打点文本", txt, "未打点行被错误导出")

    def test_kf_total_matches_window(self):
        r"""对拍衍生的不变量：\kf 时长总和 ≈ 扫色窗口（ASS \kf 单位是厘秒，1/100 秒）。

        原句 span = 23.65-20.67 = 2.98s，delay=0 -> 扫色窗口 = 298 厘秒。
        """
        txt = ass_text(make_project())
        import re
        # 取第一条 Dialogue 的 kf 时长之和
        first = next(l for l in txt.splitlines() if l.startswith("Dialogue") and "\\kf" in l)
        durations = [int(x) for x in re.findall(r"\\kf(\d+)", first)]
        total = sum(durations)
        # ASS \kf 以厘秒计：2.98s -> 298 厘秒（允许 ±6 厘秒取整误差）
        self.assertAlmostEqual(total, 298, delta=6,
                               msg="\\kf 总时长 %d 厘秒与扫色窗口 298 厘秒不符" % total)


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(BuildAssRegression)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
