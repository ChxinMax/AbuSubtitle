# -*- coding: utf-8 -*-
"""
内置 GPU 识别模型准备脚本（只需运行一次，联网下载后永久离线可用）。

  backend/.venv/Scripts/python.exe backend/prepare-model.py

作用：把 faster-whisper 的 base 模型（CTranslate2 格式）下载到
      models/whisper-faster/ 目录，之后 GPU 识别完全离线。
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "models", "whisper-faster")
os.makedirs(OUT, exist_ok=True)

print("=" * 56)
print("AbuSubtitle · 内置 GPU 识别模型准备")
print("=" * 56)
print("目标目录:", OUT)
print("模型: faster-whisper base (int8) 约 150 MB")
print("-" * 56)

try:
    from huggingface_hub import snapshot_download
except ImportError:
    print("[错误] 缺少 huggingface_hub，请先运行 tools\setup-backend.bat")
    sys.exit(1)

# Systran/faster-whisper-base 是官方 CTranslate2 转换版，含 model.bin
try:
    print("正在下载模型（首次需要联网，约几分钟）…")
    snapshot_download(
        repo_id="Systran/faster-whisper-base",
        local_dir=OUT,
        local_dir_use_symlinks=False,
    )
    print("[完成] 模型已内置到:", OUT)
except Exception as e:
    print("[错误] 下载失败：", str(e)[:300])
    print("可手动下载 Systran/faster-whisper-base 的全部文件放入该目录。")
    sys.exit(1)

# 验证能加载
try:
    from faster_whisper import WhisperModel
    m = WhisperModel(OUT, device="cpu", compute_type="int8")
    print("[验证] 模型加载成功，可离线使用。")
except Exception as e:
    print("[警告] 模型加载验证失败：" + str(e)[:200])
