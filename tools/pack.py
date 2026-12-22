#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AbuSubtitle · 工业级字幕工作站 V1.0 整包封装：产出一个解压即用的便携目录与 ZIP。

便携包自带：
  - runtime/python/   完整 Python 运行时 + 全部后端依赖（不依赖系统 Python / venv）
  - bin/ffmpeg.exe    真正的 ffmpeg 二进制（解析符号链接后复制）
  - models/           识别模型
  - backend/assets/   内置字体
  - frontend/dist/    构建好的前端产物
  - 源码、启动脚本、使用说明

默认只带干净初始数据目录，不带开发期测试截图与历史成片；--with-data 可带全部用户数据。
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG_NAME = "AbuSubtitle-Portable"
OUT_DIR = ROOT / "dist-package"
PKG_DIR = OUT_DIR / PKG_NAME

# 便携包必须包含的根级文件
ROOT_FILES = [
    "启动工作站.bat", "使用说明.md", "index.html", "home.html", "home.css",
    "styles.css", "live-overlay.html", "output.html",
]
# 便携包必须包含的根级目录
ROOT_DIRS = ["backend", "frontend", "dist", "assets", "vendor", "js", "models", "tests"]

# 历史版本曾放在便携包根目录、现已归入 tools/ 或 design/ 的文件；原地覆盖时逐个移除，避免残留
STALE_ROOT_FILES = [
    "setup-backend.bat", "start-server.ps1", "启用GPU加速.bat", "打包整包.bat",
    "pack.py", "影视级字幕工作站系统.miora",
]
# 复制时排除的内容（无论默认还是 --with-data）
EXCLUDE_DIR_NAMES = {"__pycache__", ".pytest_cache", ".git", "node_modules", "dist-package"}
# 默认数据目录（干净工程）
CLEAN_DATA_DIRS = [
    "projects", "versions", "templates", "tasks", "live", "backups",
    "media", "exports", "waveform", "tmp", "log",
]
# 开发期探针目录，即使 --with-data 也不进分发包
DEV_DATA_PREFIXES = ("chrome-",)


def log(msg):
    print("[pack] " + str(msg), flush=True)


def find_real_ffmpeg():
    """与后端 find_ffmpeg() 同序探测，并解析符号链接拿到真实二进制。"""
    cands = [os.environ.get("ABSUB_FFMPEG")]
    for rel in ("bin/ffmpeg.exe", "vendor/ffmpeg/ffmpeg.exe", "ffmpeg.exe"):
        cands.append(str(ROOT / rel))
    local = os.environ.get("LOCALAPPDATA", "")
    if local:
        cands.append(os.path.join(local, "Microsoft", "WinGet", "Links", "ffmpeg.exe"))
    cands.append(shutil.which("ffmpeg"))
    for c in cands:
        if not c:
            continue
        p = Path(c)
        try:
            real = p.resolve()
            if not real.is_file():
                continue
            r = subprocess.run([str(real), "-version"], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=8, shell=False)
            if r.returncode == 0:
                return real
        except Exception:
            continue
    return None


def find_base_python():
    """从 venv 的 pyvenv.cfg 找到完整 Python 运行时（而非 venv 内的 launcher）。"""
    cfg = ROOT / "backend" / ".venv" / "pyvenv.cfg"
    candidates = []
    if cfg.is_file():
        for line in cfg.read_text(encoding="utf-8", errors="ignore").splitlines():
            if "=" in line:
                k, v = [x.strip() for x in line.split("=", 1)]
                if k in ("executable", "home"):
                    candidates.append(Path(v).parent if k == "executable" else Path(v))
    candidates += [Path(sys.base_prefix), Path(sys.executable).parent]
    for p in candidates:
        if not p.is_dir():
            continue
        # 完整运行时判定：标准库 + 对应 DLL 必须存在
        if (p / "Lib" / "os.py").is_file() and list(p.glob("python3*.dll")):
            return p
    return None


def copy_tree(src, dst, extra_skip=None):
    """复制目录树；extra_skip 仅作用于源目录顶层，避免把 .venv / data 带入包。"""
    if not src.exists():
        return 0
    top_skip = set(extra_skip or ())

    def _ignore(directory, names):
        skip = set(n for n in names if n in EXCLUDE_DIR_NAMES)
        if os.path.normcase(os.path.abspath(directory)) == os.path.normcase(os.path.abspath(str(src))):
            skip |= (top_skip & set(names))
        return skip

    shutil.copytree(src, dst, ignore=_ignore, dirs_exist_ok=True)
    return 1


def archive_stale_pkg(flavor, with_data):
    """同规格旧包直接原地覆盖；异规格或半成品移出到临时目录（不做批量删除）。"""
    if not PKG_DIR.exists():
        return
    mf = PKG_DIR / "manifest.json"
    if mf.is_file():
        try:
            old = json.loads(mf.read_text(encoding="utf-8"))
            if old.get("flavor") == flavor and bool(old.get("withUserData")) == bool(with_data):
                log("沿用同规格旧包目录，原地覆盖更新...")
                return
        except Exception:
            pass
    stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    for base in (Path(tempfile.gettempdir()), ROOT.parent):
        target = base / ("abusub-pack-stale-" + stamp)
        try:
            PKG_DIR.rename(target)
            log("已将旧构建目录移出（未删除）: " + str(target))
            return
        except OSError:
            continue
    raise RuntimeError("无法移出旧构建目录，请手动移走 " + str(PKG_DIR))


def build_runtime(base_py, venv_site, cpu_only):
    """构造自包含 runtime/python：完整基础运行时 + venv 的 site-packages。"""
    rt = PKG_DIR / "runtime" / "python"
    rt.mkdir(parents=True, exist_ok=True)
    log("复制基础 Python 运行时: " + str(base_py))
    # 顶层可执行文件与 DLL
    for item in base_py.iterdir():
        if item.is_file() and (item.suffix.lower() in (".exe", ".dll", ".txt", ".cmd")
                               or item.name in ("LICENSE",)):
            shutil.copy2(item, rt / item.name)
    for sub in ("Lib", "DLLs", "libs"):
        s = base_py / sub
        if s.is_dir():
            copy_tree(s, rt / sub)
    # 合并 venv 依赖到 site-packages
    sp = rt / "Lib" / "site-packages"
    sp.mkdir(parents=True, exist_ok=True)
    log("复制后端依赖" + ("（CPU 精简版，排除 CUDA）" if cpu_only else "（含 CUDA/GPU）"))
    for item in venv_site.iterdir():
        if cpu_only and (item.name.lower().startswith("nvidia")
                         or item.name.lower().startswith("~v")):
            continue
        dst = sp / item.name
        if item.is_dir():
            copy_tree(item, dst)
        elif item.is_file():
            shutil.copy2(item, dst)
    return rt / "python.exe"


def copy_backend_data(with_data):
    """复制后端数据：默认仅建干净目录；--with-data 带用户的工程/版本/模板等。"""
    src = ROOT / "backend" / "data"
    dst = PKG_DIR / "backend" / "data"
    dst.mkdir(parents=True, exist_ok=True)
    if with_data and src.is_dir():
        for item in src.iterdir():
            if item.name.startswith(DEV_DATA_PREFIXES):
                continue
            if item.is_dir():
                copy_tree(item, dst / item.name)
            elif item.is_file() and not item.name.endswith(".log"):
                shutil.copy2(item, dst / item.name)
    else:
        for name in CLEAN_DATA_DIRS:
            (dst / name).mkdir(parents=True, exist_ok=True)


def make_zip(pkg_dir, zip_path):
    log("生成 ZIP 归档（存储模式，保持解压即用）: " + zip_path.name)
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as z:
        for path in sorted(pkg_dir.rglob("*")):
            if path.is_file():
                z.write(path, path.relative_to(pkg_dir.parent).as_posix())
    return zip_path.stat().st_size


def verify(py_exe, ffmpeg):
    """打包后确定性强校验：前端产物 / 字体 / 关键依赖导入 / ffmpeg -version。"""
    required = [
        PKG_DIR / "dist" / "index.html",
        PKG_DIR / "backend" / "server.py",
        PKG_DIR / "启动工作站.bat",
    ]
    for f in required:
        if not f.is_file():
            raise RuntimeError("便携包缺少关键文件: " + str(f))
    fonts = list((PKG_DIR / "backend" / "assets" / "fonts").glob("*"))
    if len(fonts) < 6:
        raise RuntimeError("便携包内置字体不足: " + str(len(fonts)))
    log("校验便携运行时导入关键依赖...")
    code = "import ctranslate2, faster_whisper, av, numpy, onnxruntime, huggingface_hub, tokenizers; print('imports ok')"
    r = subprocess.run([str(py_exe), "-c", code], capture_output=True, text=True, timeout=90)
    if r.returncode != 0:
        raise RuntimeError("便携运行时依赖校验失败: " + (r.stderr or r.stdout).strip())
    log("  " + r.stdout.strip())
    if ffmpeg and (PKG_DIR / "bin" / "ffmpeg.exe").is_file():
        r = subprocess.run([str(PKG_DIR / "bin" / "ffmpeg.exe"), "-version"],
                           capture_output=True, text=True, timeout=15)
        if r.returncode != 0:
            raise RuntimeError("便携 ffmpeg 校验失败")
        log("  " + r.stdout.splitlines()[0])


def main():
    ap = argparse.ArgumentParser(description="封装 AbuSubtitle · 工业级字幕工作站 V1.0 便携整包")
    ap.add_argument("--cpu", action="store_true", help="排除 CUDA/nvidia 依赖，产出 CPU 精简包（约省 1.6GB）")
    ap.add_argument("--with-data", action="store_true", help="连同当前工程/版本/模板/成片等用户数据一起打包")
    ap.add_argument("--no-zip", action="store_true", help="只生成便携目录，不生成 ZIP 归档")
    args = ap.parse_args()

    base_py = find_base_python()
    if not base_py:
        raise RuntimeError("找不到完整 Python 运行时，请先运行 tools/setup-backend.bat")
    venv_site = ROOT / "backend" / ".venv" / "Lib" / "site-packages"
    if not venv_site.is_dir():
        raise RuntimeError("找不到后端依赖目录: " + str(venv_site))
    ffmpeg = find_real_ffmpeg()

    flavor = "CPU 精简版" if args.cpu else "完整版（含 GPU/CUDA）"
    archive_stale_pkg(flavor, args.with_data)
    PKG_DIR.mkdir(parents=True, exist_ok=True)

    log("复制程序与资源...")
    for name in STALE_ROOT_FILES:
        old = PKG_DIR / name
        if old.is_file():
            old.unlink()
    for name in ROOT_FILES:
        s = ROOT / name
        if s.is_file():
            shutil.copy2(s, PKG_DIR / name)
    for name in ROOT_DIRS:
        s = ROOT / name
        if s.is_dir():
            extra = {".venv", "data"} if name == "backend" else None
            copy_tree(s, PKG_DIR / name, extra_skip=extra)

    # 后端数据：默认干净目录
    copy_backend_data(args.with_data)

    # 便携 ffmpeg
    if ffmpeg:
        (PKG_DIR / "bin").mkdir(exist_ok=True)
        log("复制便携 ffmpeg: " + str(ffmpeg))
        shutil.copy2(ffmpeg, PKG_DIR / "bin" / "ffmpeg.exe")
    else:
        log("[警告] 未找到 ffmpeg，包内将不含便携版；目标机需另装或手动放入 bin/")

    # 便携 Python 运行时
    py_exe = build_runtime(base_py, venv_site, args.cpu)

    manifest = {
        "name": "AbuSubtitle · 工业级字幕工作站 V1.0 便携整包",
        "appBrand": "AbuSubtitle",
        "appName": "工业级字幕工作站",
        "appVersion": "V1.0",
        "packedAt": datetime.now().isoformat(timespec="seconds"),
        "flavor": "CPU 精简版" if args.cpu else "完整版（含 GPU/CUDA）",
        "withUserData": bool(args.with_data),
        "python": str(py_exe.relative_to(PKG_DIR)),
        "pythonSource": str(base_py),
        "ffmpeg": "bin/ffmpeg.exe" if ffmpeg else None,
        "ffmpegSource": str(ffmpeg) if ffmpeg else None,
        "usage": "解压后双击 启动工作站.bat，无需安装 Python / ffmpeg / 重建环境。",
    }
    (PKG_DIR / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2),
                                           encoding="utf-8")

    verify(py_exe, ffmpeg)

    size = sum(p.stat().st_size for p in PKG_DIR.rglob("*") if p.is_file())
    log("便携目录完成: {} ({:.2f} GB)".format(PKG_DIR, size / 1073741824))
    if not args.no_zip:
        zip_path = OUT_DIR / (PKG_NAME + ("-CPU" if args.cpu else "") + ".zip")
        zsize = make_zip(PKG_DIR, zip_path)
        log("ZIP 完成: {} ({:.2f} GB)".format(zip_path, zsize / 1073741824))
    log("全部完成。")


if __name__ == "__main__":
    main()
