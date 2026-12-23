# -*- coding: utf-8 -*-
r"""前后端卡拉OK时间语义对拍测试。

同一批 fixture 用例，分别跑：
  - 前端 src/karaoke-timing.js 的 karaTiming()  （经 node 输出 JSON）
  - 后端 server.py 的 kara_timing()             （python 直接调用）
逐字段比对，任一字段漂移即判定失败。这把「预览/导出不一致」从
人工肉眼发现变成确定性自动拦截，是 P0-2 根治的核心防线。

运行：python tests/parity/test_parity.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402

FIXTURE = os.path.join(HERE, "fixtures", "karaoke-cases.json")
FIELDS = ("start", "end", "span", "delay", "hold", "sweepStart", "visibleEnd", "kfScale")
TOL = 1e-4


def frontend_cases():
    out = subprocess.run(
        ["node", os.path.join(HERE, "karaoke_cases.mjs")],
        capture_output=True, text=True, encoding="utf-8", cwd=ROOT,
    )
    if out.returncode != 0:
        raise RuntimeError("node 前端用例执行失败: " + out.stderr[-1000:])
    return json.loads(out.stdout)


def main():
    cases = json.load(open(FIXTURE, encoding="utf-8"))
    fe = {c["name"]: c["kt"] for c in frontend_cases()}
    failed = 0
    for c in cases:
        be = server.kara_timing(c["sub"], c["style"])
        fe_kt = fe.get(c["name"])
        if fe_kt is None:
            print("FAIL | %s : 前端缺少该用例" % c["name"])
            failed += 1
            continue
        diffs = []
        for f in FIELDS:
            a, b = float(fe_kt[f]), float(be[f])
            if abs(a - b) > TOL:
                diffs.append("%s: 前端=%.6f 后端=%.6f 差=%.6f" % (f, a, b, abs(a - b)))
        if diffs:
            failed += 1
            print("FAIL | %s" % c["name"])
            for d in diffs:
                print("       " + d)
        else:
            print("PASS | %s" % c["name"])
    total = len(cases)
    print("\n%d/%d 用例前后端一致" % (total - failed, total))
    if failed:
        print("对拍失败：预览与导出时间语义已漂移，禁止交付。")
        return 1
    print("对拍通过：预览与导出共用同一套时间语义。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
