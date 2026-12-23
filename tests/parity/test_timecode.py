# -*- coding: utf-8 -*-
"""SMPTE 时间码前后端对拍：前端 timecode.js 与后端 qc_engine.py 必须逐帧一致。"""
import json
import os
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import qc_engine  # noqa: E402

FPS_LIST = ["23.976", "24", "25", "29.97", "30", "50", "59.94", "60"]
TIMES = [0, 0.5, 1.0, 3.75, 10.05, 60.0, 61.5, 600.0, 3599.99, 3600.0, 3661.233]


def frontend_results():
    js = (
        "import { secToTC, tcToSec } from './frontend/src/timecode.js';\n"
        "const fps = " + json.dumps(FPS_LIST) + ";\n"
        "const times = " + json.dumps(TIMES) + ";\n"
        "const out = [];\n"
        "for (const f of fps) for (const t of times) {\n"
        "  const tc = secToTC(t, f);\n"
        "  out.push([f, t, tc, tcToSec(tc, f)]);\n"
        "}\n"
        "process.stdout.write(JSON.stringify(out));\n"
    )
    r = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT,
                       capture_output=True, text=True, encoding="utf-8", timeout=30)
    if r.returncode != 0:
        raise RuntimeError("Node 执行 timecode.js 失败: " + (r.stderr or r.stdout))
    return json.loads(r.stdout)


class TimecodeParityTest(unittest.TestCase):
    def test_sec_to_tc_and_roundtrip(self):
        rows = frontend_results()
        self.assertEqual(len(rows), len(FPS_LIST) * len(TIMES))
        for fps, t, fe_tc, fe_sec in rows:
            with self.subTest(fps=fps, t=t):
                be_tc = qc_engine.sec_to_tc(t, fps)
                self.assertEqual(fe_tc, be_tc, "SMPTE 时间码不一致")
                be_sec = qc_engine.tc_to_sec(be_tc, fps)
                self.assertAlmostEqual(fe_sec, be_sec, places=6, msg="时间码反解不一致")


if __name__ == "__main__":
    unittest.main(verbosity=2)
