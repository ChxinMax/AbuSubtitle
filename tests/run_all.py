# -*- coding: utf-8 -*-
r"""一键回归：运行所有确定性与对拍测试。

运行：python tests/run_all.py
退出码 0 = 全部通过；非 0 = 有失败，禁止交付。
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PY = sys.executable
# Windows 控制台默认代码页可能是 cp1252，强制 UTF-8 输出，避免中文用例名编码崩溃
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

TESTS = [
    ("build_ass 导出回归", os.path.join(HERE, "parity", "test_build_ass.py")),
    ("时间语义前后端对拍", os.path.join(HERE, "parity", "test_parity.py")),
    ("字体映射前后端对拍", os.path.join(HERE, "parity", "test_fonts.py")),
    ("工程数据迁移", os.path.join(HERE, "parity", "test_migration.py")),
    ("导出并发限流", os.path.join(HERE, "parity", "test_concurrency.py")),
    ("后端字幕格式引擎", os.path.join(HERE, "parity", "test_format_engine.py")),
    ("格式往返闭环", os.path.join(HERE, "parity", "test_roundtrip.py")),
    ("后端 QC 引擎", os.path.join(HERE, "parity", "test_qc_engine.py")),
    ("数据备份与恢复", os.path.join(HERE, "parity", "test_backup.py")),
    ("任务取消与重试", os.path.join(HERE, "parity", "test_task_ops.py")),
    ("片头片尾卡片", os.path.join(HERE, "parity", "test_card_timing.py")),
    ("音频波形峰值", os.path.join(HERE, "parity", "test_waveform_peaks.py")),
    ("预览底色解析", os.path.join(HERE, "parity", "test_preview_bg.py")),
    ("片头片尾模板装饰图", os.path.join(HERE, "parity", "test_card_templates.py")),
    ("SMPTE 时间码前后端对拍", os.path.join(HERE, "parity", "test_timecode.py")),
    ("HTTP 令牌与 Host 鉴权", os.path.join(HERE, "parity", "test_http_auth.py")),
    ("真实服务 API 冒烟", os.path.join(HERE, "parity", "test_api_smoke.py")),
    ("实时直播 WebSocket 状态广播", os.path.join(HERE, "parity", "test_live_ws.py")),
]


def main():
    # Windows / PowerShell 默认代码页可能是 cp1252，统一子进程输出为 UTF-8，
    # 避免中文用例名与非 ASCII 符号触发 UnicodeEncodeError。
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    results = []
    for name, path in TESTS:
        print("\n" + "=" * 60)
        print("> " + name)
        print("=" * 60)
        r = subprocess.run([PY, path], cwd=ROOT, env=env)
        results.append((name, r.returncode))
    print("\n" + "=" * 60)
    print("汇总")
    print("=" * 60)
    failed = 0
    for name, rc in results:
        print("  %s  %s" % ("PASS" if rc == 0 else "FAIL", name))
        if rc != 0:
            failed += 1
    print("\n%d/%d 组通过" % (len(results) - failed, len(results)))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
