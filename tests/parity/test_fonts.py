# -*- coding: utf-8 -*-
r"""字体映射前后端对拍测试。

后端 server.py 的 _BUNDLED_ALIAS_TO_CANON / BUNDLED_FAMILY_LABELS 是单一真源，
前端 font-utils.js 的兜底映射必须与之一致（接口未加载时的降级路径）。
任一字体新增/改名只改后端，本测试会拦截前端漏改。

运行：python tests/parity/test_fonts.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def frontend_mappings():
    out = subprocess.run(
        ["node", os.path.join(HERE, "font_mappings.mjs")],
        capture_output=True, text=True, encoding="utf-8", cwd=ROOT,
    )
    if out.returncode != 0:
        raise RuntimeError("node 字体映射输出失败: " + out.stderr[-1000:])
    return json.loads(out.stdout)


def main():
    fe = frontend_mappings()
    pairs = [
        ("aliases", server._BUNDLED_ALIAS_TO_CANON, fe.get("aliases", {})),
        ("labels", server.BUNDLED_FAMILY_LABELS, fe.get("labels", {})),
    ]
    failed = 0
    for name, be_map, fe_map in pairs:
        for k in sorted(set(be_map) | set(fe_map)):
            a, b = be_map.get(k), fe_map.get(k)
            if a != b:
                failed += 1
                print("FAIL | %s[%s]: 后端=%r 前端=%r" % (name, k, a, b))
        print("--- %s: 后端 %d 项 / 前端 %d 项 ---" % (name, len(be_map), len(fe_map)))
    if failed:
        print("\n对拍失败：前后端字体映射已漂移，禁止交付。")
        return 1
    print("\n对拍通过：前后端字体别名/标签映射完全一致。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
