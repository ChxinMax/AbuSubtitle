# -*- coding: utf-8 -*-
"""
AbuSubtitle · 工业级字幕工作站 V1.0 · 本地工作站服务（零 Web 框架，仅 Python 标准库）

设计参照 AbuMusicStudio / AbuDramaStudio 已验证的成熟骨架：
  - 真后端：工程库落盘 + 媒体管理 + 推理 API，不再依赖浏览器 localStorage
  - 能力降级：GPU 推理不可用时自动回退，其余功能不受影响
  - 安全：只监听 127.0.0.1，Host 头校验防 DNS rebinding，token 防外部网页调用
  - 资源指纹：每次给 index.html 注入 build 号，前端可自检"服务器文件是否已更新"

启动：
  backend/.venv/Scripts/python.exe backend/server.py
路由：
  GET  /api/health              -> 服务/推理引擎/GPU 状态
  GET  /api/diagnostics         -> 工业级自检：ffmpeg/模型/磁盘/字体/任务/引擎
  GET  /api/config              -> 前端运行配置（推理模式、build 号）
  GET  /api/logs?lines=300      -> 本机运行日志尾部（系统诊断内折叠展开）
  GET  /api/formats             -> 后端字幕格式引擎能力清单（22 种）
  GET  /api/fonts               -> 本机已安装字体族名列表（样式面板字体下拉）
  GET  /api/projects            -> 工程列表
  GET  /api/project?id=         -> 读取单个工程
  POST /api/project             -> 保存工程（JSON body）
  DELETE /api/project?id=       -> 删除工程
  POST /api/asr/transcribe      -> 音频文件 -> 词级时间戳（GPU/CPU）
  POST /api/media/upload        -> 上传素材（X-Media-Name 头）-> 存到后端
  GET  /api/media/download?id=  -> 下载素材
  POST /api/export/video        -> {projectId, mode:burn|green} -> ffmpeg 渲染 MP4（同步）
  POST /api/export/video/async  -> 异步渲染，返回 taskId
  GET  /api/export/download?file= -> 下载成片
  POST /api/export/batch        -> {projectId} -> 打包所有字幕格式为 zip
  POST /api/export/subtitle     -> {project|projectId, format} -> 后端单一真源导出字幕文本
  POST /api/format/parse        -> {filename, text} -> 后端单一真源解析字幕文本为统一行结构
  POST /api/qc/check            -> {project|projectId, rules} -> 后端 QC 检查 + 报告
  GET  /api/project/versions?id=  -> 工程版本历史
  POST /api/project/version/restore -> {id, version} -> 回滚到指定版本
  GET  /api/backup/list         -> 数据备份列表
  POST /api/backup/create       -> {scope:projects|full} -> 创建备份 zip
  POST /api/backup/restore      -> {file, confirm:true} -> 从备份合并恢复（自动前置备份）
  GET  /api/backup/download?file= -> 下载备份 zip
  POST /api/translate           -> {texts, target} -> 机翻（需配置 ABSUB_TRANSLATE_URL）
  GET  /api/task/status?id=     -> 异步任务状态
  GET  /api/task/list           -> 任务列表（崩溃恢复后可查）
  POST /api/task/retry          -> {id} -> 重试失败/中断的导出任务
  POST /api/task/cancel         -> {id} -> 取消排队中的任务
  POST /api/task/delete         -> {id} -> 删除单条已结束的任务记录
  POST /api/task/clear          -> {scope} -> 批量清理历史任务（failed/done/finished）
  GET  /api/live/sessions       -> 实时直播会话列表
  GET  /api/live/session?id=    -> 实时直播会话记录（含 SRT）
  POST /api/live/session        -> 创建/重置直播会话
  POST /api/live/save           -> 把直播字幕保存为工程
  WS   /ws/live?session=&role=  -> 实时字幕流（host 推 PCM / viewer 收字幕）
  GET  /live-overlay.html       -> OBS 透明字幕浏览器源
  GET  /                        -> 前端静态资源（白名单）
"""
import os
import sys
import re
import json
import time
import uuid
import base64
import secrets
import hashlib
import threading
import mimetypes
import subprocess
import webbrowser
import zipfile
import urllib.request
import io
import wave
import struct
import socket
import shutil
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote, urlsplit

try:
    from auto_timing import align_lyrics_to_words
except ImportError:  # 从仓库根目录启动时兼容
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from auto_timing import align_lyrics_to_words
import format_engine   # 后端字幕格式引擎（替代主链路对 js/formats.js 的依赖）
import qc_engine       # 后端质检引擎（替代主链路对 js/qc.js 的依赖）

# ---------- CUDA DLL 路径（pip 安装的 nvidia-* 包，必须在 import ctranslate2 前注册）----------
def _setup_cuda_dll_paths():
    if sys.platform != "win32":
        return
    sp = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".venv", "Lib", "site-packages")
    nvidia_root = os.path.join(sp, "nvidia")
    dirs = []
    if os.path.isdir(nvidia_root):
        for name in os.listdir(nvidia_root):
            pkg = os.path.join(nvidia_root, name)
            # nvidia-* wheel 的 DLL 位置不统一：cublas/cuda_runtime 在 bin/，
            # cudnn 在 bin/ 和 lib/x64/，旧版在 lib/。全部注册，缺一不可。
            for sub in ("bin", "lib", "lib/x64", "lib/x86_64-linux-gnu"):
                d = os.path.join(pkg, *sub.split("/"))
                if os.path.isdir(d) and d not in dirs:
                    dirs.append(d)
    # 读取 link-cuda.bat 生成的路径清单
    pf = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cuda-paths.txt")
    if os.path.isfile(pf):
        try:
            with open(pf, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and os.path.isdir(line) and line not in dirs:
                        dirs.append(line)
        except Exception:
            pass
    for d in dirs:
        try:
            os.add_dll_directory(d)
        except Exception:
            pass
        os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")

_setup_cuda_dll_paths()

# ---------- 路径 ----------
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))       # 项目根
BACKEND = os.path.join(ROOT, "backend")
PROJECTS_DIR = os.path.join(BACKEND, "data", "projects")
MEDIA_DIR = os.path.join(BACKEND, "data", "media")
TMP_DIR = os.path.join(BACKEND, "data", "tmp")
EXPORT_DIR = os.path.join(BACKEND, "data", "exports")                     # 渲染成片
VERSIONS_DIR = os.path.join(BACKEND, "data", "versions")                  # 工程版本快照
TASKS_DIR = os.path.join(BACKEND, "data", "tasks")                        # 异步任务状态（崩溃恢复）
TASK_KEEP = 30                                                            # 最多保留的终态任务数，其余启动时清理
LIVE_DIR = os.path.join(BACKEND, "data", "live")                          # 实时直播会话记录
TEMPLATES_DIR = os.path.join(BACKEND, "data", "templates")                # 系统样式模板库（用户另存）
LOG_DIR = os.path.join(BACKEND, "data", "log")                             # 运行日志（系统诊断内按需展开读取）
LOG_FILE = os.path.join(LOG_DIR, "server.log")
BACKUP_DIR = os.path.join(BACKEND, "data", "backups")                      # 数据备份（工程/版本/模板/直播/素材）
STATIC_ROOT = ROOT                                                        # 静态资源根（前端 dist 或旧版）
BUNDLED_FONT_DIR = os.path.join(BACKEND, "assets", "fonts")                # 内置字体库（随软件分发，保证换电脑导出一致）

# 内置字体清单：族名 -> 文件名。SIL OFL 授权，可自由嵌入/分发。
# 中英文族名都登记，便于 normalize_font 后的匹配；导出时通过 fontsdir 指向本目录。
BUNDLED_FONTS = {
    "思源黑体": "SourceHanSansSC-Regular.otf",
    "Source Han Sans SC": "SourceHanSansSC-Regular.otf",
    "思源宋体 CN": "SourceHanSerifCN-Regular.otf",
    "Source Han Serif CN": "SourceHanSerifCN-Regular.otf",
    # 书法/手写体（SIL OFL 1.1）：字库内部族名为英文，ASS 必须用真实族名
    "Zhi Mang Xing": "ZhiMangXing-Regular.ttf",
    "LXGW WenKai TC": "LXGWWenKai-TC-Regular.ttf",
    # 现代标题/正文体（SIL OFL 1.1）：未来荧黑 Regular+Bold 同族名，靠 ASS Bold 标记选字重；
    # 得意黑整体字身窄而斜，官方推荐用于视频标题及字幕。
    "Glow Sans SC": "GlowSansSC-Normal-Regular.otf",
    "Smiley Sans": "SmileySans-Oblique.ttf",
}
# /api/fonts/file 允许访问的全部文件：同族名的 Bold 字重不占族名映射，
# 但浏览器 @font-face 需要加载真实 Bold 文件（而非合成粗体）以与导出一致。
BUNDLED_FONT_FILES = set(BUNDLED_FONTS.values()) | {"GlowSansSC-Normal-Bold.otf"}
# 内置字体对外展示的规范族名（下拉框/别名判断用）
BUNDLED_FAMILIES = ["思源黑体", "思源宋体 CN", "Zhi Mang Xing", "LXGW WenKai TC",
                    "Glow Sans SC", "Smiley Sans"]
# 内置字体族名 -> 界面中文显示名（单一真源，前端 /api/fonts 下发后不再硬编码）
BUNDLED_FAMILY_LABELS = {
    "Zhi Mang Xing": "志莽行书 · 内置",
    "LXGW WenKai TC": "霞鹜文楷 · 内置",
    "Glow Sans SC": "未来荧黑 · 内置",
    "Smiley Sans": "得意黑 · 内置",
}


def bundled_font_rel():
    """返回内置字体目录相对 TMP_DIR 的路径（ffmpeg 的 cwd=TMP_DIR）。
    用相对路径 + 正斜杠，避开 Windows 绝对路径里的冒号破坏 ass 滤镜解析。"""
    return os.path.relpath(BUNDLED_FONT_DIR, TMP_DIR).replace("\\", "/")


def ass_font_opt():
    """ffmpeg ass 滤镜的字体目录参数；内置字体库存在时才追加。"""
    if os.path.isdir(BUNDLED_FONT_DIR):
        return ":fontsdir=" + bundled_font_rel()
    return ""


def is_bundled_font(name):
    """字体族名是否属于内置字体（含别名）。"""
    if not name:
        return False
    n = str(name).strip().lower()
    return any(k.lower() == n for k in BUNDLED_FONTS)
for d in (PROJECTS_DIR, MEDIA_DIR, TMP_DIR, EXPORT_DIR, VERSIONS_DIR, TASKS_DIR, LIVE_DIR, TEMPLATES_DIR, LOG_DIR, BACKUP_DIR):
    os.makedirs(d, exist_ok=True)
# 片头/片尾模板内置装饰图随源码入库，启动时同步到运行期媒体目录（缺失才复制，不覆盖用户文件）
BUILTIN_ART_DIR = os.path.join(ROOT, "assets", "builtin-art")
if os.path.isdir(BUILTIN_ART_DIR):
    for _art in os.listdir(BUILTIN_ART_DIR):
        if _art.startswith("__art_") and _art.endswith(".png"):
            _dst = os.path.join(MEDIA_DIR, _art)
            if not os.path.isfile(_dst):
                try:
                    import shutil as _shutil
                    _shutil.copyfile(os.path.join(BUILTIN_ART_DIR, _art), _dst)
                except Exception:
                    pass
TEMPLATES_FILE = os.path.join(TEMPLATES_DIR, "library.json")


# ---------- ffmpeg 探测 ----------
def find_ffmpeg():
    """按优先级找 ffmpeg：环境变量 > 项目内置便携版 > PATH > 常见安装位置。"""
    cands = [os.environ.get("ABSUB_FFMPEG")]
    # 项目内便携目录：把 ffmpeg.exe 放进项目 bin/ 即可整机搬迁，目标机无需另装。
    for p in (os.path.join(ROOT, "bin", "ffmpeg.exe"),
              os.path.join(ROOT, "vendor", "ffmpeg", "ffmpeg.exe"),
              os.path.join(ROOT, "ffmpeg.exe")):
        cands.append(p)
    # 绝对路径候选优先于裸 "ffmpeg"：win32 原生子进程对 PATH 中 MSYS 风格命令解析不稳，
    # 优先用 WinGet/剪映的确定路径，避免服务不同启动方式下 ffmpeg"时有时无"。
    for p in (os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
              r"C:\ffmpeg\bin\ffmpeg.exe",
              os.path.join(os.environ.get("LOCALAPPDATA", ""), "JianyingPro", "Apps", "11.6.0.14552", "ffmpeg.exe")):
        if p:
            cands.append(p)
    cands += ["ffmpeg"]
    for c in cands:
        if not c:
            continue
        try:
            r = subprocess.run([c, "-version"], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=5, shell=False)
            if r.returncode == 0:
                # 必须返回绝对路径：裸命令名（如 "ffmpeg"）在 cwd=TMP_DIR 的子进程里
                # 依赖 PATH，服务由不同方式启动（bat/ps1/计划任务）时 PATH 不一致，易"时有时无"。
                resolved = shutil.which(c)
                return resolved if resolved else c
        except Exception:
            continue
    return None


def ffmpeg_source(ff):
    """来源分类：供系统诊断判断迁移到新磁盘/新电脑后是否仍可用。"""
    if not ff:
        return "缺失（需安装或放入项目 bin/）"
    env = os.environ.get("ABSUB_FFMPEG")
    p = os.path.normcase(os.path.abspath(ff))
    if env and p == os.path.normcase(os.path.abspath(env)):
        return "环境变量 ABSUB_FFMPEG 指定"
    root = os.path.normcase(os.path.abspath(ROOT))
    if p.startswith(root + os.sep):
        return "项目内置（随项目迁移）"
    return "系统安装（目标机需另装或放入项目 bin/）"

# ---------- 配置 ----------
HOST = "127.0.0.1"
PORT = int(os.environ.get("ABSUB_PORT", "18764"))
BUILD = hashlib.sha1((time.strftime("%Y%m%d%H%M%S") + str(os.getpid())).encode()).hexdigest()[:10]
APP_BRAND = "AbuSubtitle"
APP_NAME = "工业级字幕工作站"
APP_VERSION = "V1.0"
APP_TITLE = APP_NAME + " " + APP_VERSION
APP_FULL = APP_BRAND + " " + APP_TITLE
# GitHub 仓库地址：与前端 constants.js 的 APP_GITHUB_URL 同源，
# 部署到分叉或镜像时可用环境变量 ABSUB_GITHUB_URL 覆盖，无需改代码。
APP_GITHUB_URL = (os.environ.get("ABSUB_GITHUB_URL") or "https://github.com/ChxinMax/AbuSubtitle").strip()
APP_TOKEN = secrets.token_hex(24)

# 静态资源白名单目录（不暴露 backend/data、.venv、.git 等）
STATIC_DIRS = ["", "js", "vendor", "models", "frontend", "dist"]
ALLOW_EXT = {".html", ".css", ".js", ".mjs", ".json", ".png", ".jpg", ".jpeg",
             ".svg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".wasm",
             ".mp3", ".wav", ".onnx", ".txt", ".map"}
DENY_PARTS = (".venv", "backend/data", "backend\\data", ".git", "node_modules")

# ---------- 异步任务管理（状态落盘，崩溃恢复）----------
# 任务状态写到 TASKS_DIR/<id>.json，重启后 running 的任务标记为 interrupted（可重试）。
def _task_path(tid):
    safe = re.sub(r"[^A-Za-z0-9_-]", "", str(tid or ""))[:80]
    return os.path.join(TASKS_DIR, safe + ".json") if safe else None


def task_create(kind, payload=None):
    tid = "task-" + uuid.uuid4().hex[:12]
    t = {"id": tid, "kind": kind, "status": "pending", "progress": 0,
         "label": "", "payload": payload or {}, "result": None, "error": "",
         "createdAt": int(time.time() * 1000), "updatedAt": int(time.time() * 1000)}
    task_update(tid, **t)
    return tid


def task_update(tid, **fields):
    p = _task_path(tid)
    if not p:
        return
    t = {}
    if os.path.isfile(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                t = json.load(f)
        except Exception:
            t = {}
    t.update(fields)
    t["id"] = tid
    t["updatedAt"] = int(time.time() * 1000)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(t, f, ensure_ascii=False)
    os.replace(tmp, p)


# 导出并发限流：本机同时跑多个 ffmpeg 会抢 CPU/GPU 且可能 OOM，
# 用信号量限制同时渲染的导出任务数；超出的任务排队，状态为 queued 并显示排队位置。
MAX_CONCURRENT_EXPORTS = 2
_export_sem = threading.Semaphore(MAX_CONCURRENT_EXPORTS)
_export_queue_lock = threading.Lock()
_export_queue = []  # 等待中的 taskId（仅供状态展示，实际排队由信号量阻塞实现）


def task_get(tid):
    p = _task_path(tid)
    if not p or not os.path.isfile(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def task_recover():
    """服务启动时把残留 running/pending 标记为 interrupted，并清理过期终态任务。
    保留最近 TASK_KEEP 个任务（按 createdAt），其余终态任务删除，避免 tasks 目录无限增长。"""
    if not os.path.isdir(TASKS_DIR):
        return
    terminal = {"done", "error", "interrupted"}
    with _export_queue_lock:
        _export_queue.clear()
    records = []
    for fn in os.listdir(TASKS_DIR):
        if not fn.endswith(".json"):
            continue
        try:
            p = os.path.join(TASKS_DIR, fn)
            with open(p, "r", encoding="utf-8") as f:
                t = json.load(f)
            if t.get("status") in ("running", "pending", "queued"):
                t["status"] = "interrupted"
                t["error"] = "服务重启，任务中断，可重新提交"
                t["updatedAt"] = int(time.time() * 1000)
                with open(p, "w", encoding="utf-8") as f:
                    json.dump(t, f, ensure_ascii=False)
                t = json.load(open(p, "r", encoding="utf-8"))
            records.append((t.get("createdAt", 0), fn, t.get("status")))
        except Exception:
            continue
    # 只清理终态任务；按创建时间倒序保留最近 TASK_KEEP 个
    terminal_recs = sorted([r for r in records if r[2] in terminal], reverse=True)
    for _, fn, _ in terminal_recs[TASK_KEEP:]:
        try: os.remove(os.path.join(TASKS_DIR, fn))
        except Exception: pass


def _refresh_queue_labels():
    """取消排队任务后重算剩余排队位置，避免序号跳号或展示已取消的任务。"""
    with _export_queue_lock:
        alive = [q for q in _export_queue if (task_get(q) or {}).get("status") in ("pending", "queued")]
        _export_queue[:] = alive
        for i, q in enumerate(alive, 1):
            t = task_get(q) or {}
            mode = ((t.get("payload") or {}).get("mode")) or "burn"
            mlabel = {"green": "绿幕", "solid": "纯色背景", "transparent_mov": "透明"}.get(mode, "烧录")
            task_update(q, label=("排队中·第 %d 位" % i) if i > 1 else "准备渲染 " + mlabel + " MP4")


def task_cancel(tid):
    """取消排队中的任务；已跑起来的 ffmpeg 不允许强杀，避免留下半成品成片。"""
    t = task_get(tid)
    if not t:
        return {"ok": False, "error": "task not found"}
    if t.get("status") not in ("pending", "queued"):
        return {"ok": False, "error": "任务已开始运行，无法取消；请等待结束或重启服务后重试"}
    task_update(tid, status="cancelled", label="已取消", progress=0,
                error="用户取消", cancelledAt=int(time.time() * 1000))
    _refresh_queue_labels()
    return {"ok": True, "task": task_get(tid)}


def task_retryable(tid):
    t = task_get(tid)
    if not t:
        return False, None, "task not found"
    if t.get("kind") != "video_export":
        return False, t, "该类型任务暂不支持重试"
    if t.get("status") not in ("error", "interrupted", "cancelled"):
        return False, t, "只有失败/中断/已取消的任务可以重试"
    return True, t, ""


ACTIVE_TASK_STATUSES = ("pending", "queued", "running")
TERMINAL_TASK_STATUSES = ("done", "error", "interrupted", "cancelled")


def task_delete(tid):
    """删除单条已结束的任务记录；活跃任务需先取消，避免丢失运行中的渲染状态。"""
    t = task_get(tid)
    if not t:
        return False, "task not found"
    if str(t.get("status") or "") in ACTIVE_TASK_STATUSES:
        return False, "请先取消运行中的任务再删除"
    p = _task_path(tid)
    try:
        if p and os.path.isfile(p):
            os.remove(p)
    except OSError as e:
        return False, str(e)
    return True, ""


def task_clear(scope="finished"):
    """批量清理历史任务记录；不触碰 pending/queued/running 的活跃任务。"""
    scopes = {
        "failed": ("error", "interrupted", "cancelled"),
        "done": ("done",),
        "finished": TERMINAL_TASK_STATUSES,
    }
    wanted = scopes.get(str(scope or "finished"), TERMINAL_TASK_STATUSES)
    deleted = skipped = 0
    if not os.path.isdir(TASKS_DIR):
        return {"deleted": 0, "skipped": 0}
    for fn in os.listdir(TASKS_DIR):
        if not fn.endswith(".json"):
            continue
        t = task_get(fn[:-5])
        if not t:
            continue
        if str(t.get("status") or "") in wanted:
            p = _task_path(fn[:-5])
            try:
                if p and os.path.isfile(p):
                    os.remove(p)
                    deleted += 1
                else:
                    skipped += 1
            except OSError:
                skipped += 1
        else:
            skipped += 1
    return {"deleted": deleted, "skipped": skipped}


def task_summary():
    out = {"total": 0, "queued": 0, "running": 0, "done": 0, "error": 0, "interrupted": 0}
    if not os.path.isdir(TASKS_DIR):
        return out
    for fn in os.listdir(TASKS_DIR):
        if not fn.endswith(".json"):
            continue
        t = task_get(fn[:-5])
        if not t:
            continue
        out["total"] += 1
        s = str(t.get("status") or "unknown")
        out[s] = out.get(s, 0) + 1
    return out


def start_export_task(pid, mode, bg=""):
    """创建并启动异步渲染任务；重试接口复用同一入口，保证行为一致。"""
    pp = project_path(pid)
    if not pp or not os.path.isfile(pp):
        return None, "project not found"
    try:
        project = load_project_file(pp)
    except Exception as e:
        return None, "读取工程失败：" + str(e)[:200]
    tid = task_create("video_export", {"projectId": pid, "mode": mode, "bg": bg})
    mlabel = {"green": "绿幕", "solid": "纯色背景", "transparent_mov": "透明"}.get(mode, "烧录")
    with _export_queue_lock:
        _export_queue[:] = [q for q in _export_queue if (task_get(q) or {}).get("status") in ("pending", "queued")]
        _export_queue.append(tid)
        queue_pos = len(_export_queue)
    task_update(tid, status="queued", progress=0,
                label=("排队中·第 %d 位" % queue_pos) if queue_pos > 1 else "准备渲染 " + mlabel + " MP4")

    def worker(tid=tid, project=project, mode=mode, bg=bg, mlabel=mlabel):
        def prog(pct, label):
            task_update(tid, progress=pct, label=label)
        try:
            _export_sem.acquire()
            with _export_queue_lock:
                if tid in _export_queue:
                    _export_queue.remove(tid)
            t = task_get(tid) or {}
            if t.get("status") == "cancelled":
                return
            task_update(tid, status="running", label="开始渲染 " + mlabel + " MP4")
            res = render_video_core(project, mode, prog, bg=bg)
            task_update(tid, status="done", progress=100, label="渲染完成", result=res)
        except Exception as e:
            task_update(tid, status="error", label="渲染失败", error=str(e)[:400])
        finally:
            _export_sem.release()
    threading.Thread(target=worker, daemon=True).start()
    return tid, ""


# ---------- 数据备份与恢复（工业级可恢复性）----------
BACKUP_SCOPES = {
    "projects": ["projects", "versions", "templates", "tasks", "live"],
    "full": ["projects", "versions", "templates", "tasks", "live", "media", "exports"],
}
DATA_DIRS = {
    "projects": PROJECTS_DIR, "versions": VERSIONS_DIR, "templates": TEMPLATES_DIR,
    "tasks": TASKS_DIR, "live": LIVE_DIR, "media": MEDIA_DIR, "exports": EXPORT_DIR,
}


def backup_create(scope="projects"):
    scope = scope if scope in BACKUP_SCOPES else "projects"
    stamp = time.strftime("%Y%m%d-%H%M%S")
    name = "absub-%s-%s-%s.zip" % (scope, stamp, uuid.uuid4().hex[:6])
    path = os.path.join(BACKUP_DIR, name)
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for key in BACKUP_SCOPES[scope]:
            base = DATA_DIRS[key]
            if not os.path.isdir(base):
                continue
            for root, _dirs, files in os.walk(base):
                for fn in files:
                    full = os.path.join(root, fn)
                    rel = os.path.relpath(full, base).replace("\\", "/")
                    try:
                        z.write(full, key + "/" + rel)
                    except OSError:
                        continue
        z.writestr("manifest.json", json.dumps({
            "generator": APP_FULL, "scope": scope,
            "createdAt": int(time.time() * 1000), "schemaVersion": SCHEMA_VERSION,
            "dirs": BACKUP_SCOPES[scope],
        }, ensure_ascii=False, indent=2))
    os.replace(tmp, path)
    return {"ok": True, "file": name, "scope": scope,
            "size": os.path.getsize(path), "url": "/api/backup/download?file=" + name}


def backup_list():
    out = []
    for fn in os.listdir(BACKUP_DIR):
        if not fn.endswith(".zip"):
            continue
        p = os.path.join(BACKUP_DIR, fn)
        try:
            out.append({"file": fn, "size": os.path.getsize(p),
                        "createdAt": int(os.path.getmtime(p) * 1000)})
        except OSError:
            continue
    out.sort(key=lambda x: x["createdAt"], reverse=True)
    return out[:30]


def backup_restore(filename, confirm=False):
    """从备份合并恢复（不删除备份里没有的文件）。恢复前自动再留一份前置备份。"""
    if confirm is not True:
        return {"ok": False, "error": "恢复会覆盖同名工程，请显式确认"}
    name = re.sub(r"[^A-Za-z0-9._-]", "", str(filename or ""))[:140]
    src = os.path.join(BACKUP_DIR, name) if name else None
    if not src or not os.path.isfile(src):
        return {"ok": False, "error": "backup not found"}
    pre = backup_create("projects")
    staging = os.path.join(TMP_DIR, "restore-" + uuid.uuid4().hex[:10])
    restored = []
    try:
        with zipfile.ZipFile(src, "r") as z:
            for info in z.infolist():
                rel = info.filename.replace("\\", "/")
                if rel.startswith("manifest.json") or rel == "manifest.json":
                    continue
                if rel.startswith("/") or ".." in rel.split("/"):
                    return {"ok": False, "error": "备份包含非法路径，已拒绝恢复"}
                parts = rel.split("/")
                if len(parts) < 2 or parts[0] not in DATA_DIRS:
                    continue
                target_dir = DATA_DIRS[parts[0]]
                if not info.is_dir():
                    out = os.path.join(staging, rel)
                    os.makedirs(os.path.dirname(out), exist_ok=True)
                    with z.open(info) as rf, open(out, "wb") as wf:
                        shutil.copyfileobj(rf, wf)
                    dest = os.path.join(target_dir, *parts[1:])
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    tmpd = dest + ".restore.tmp"
                    shutil.copyfile(out, tmpd)
                    os.replace(tmpd, dest)
                    restored.append(rel)
        return {"ok": True, "restored": len(restored), "files": restored[:200],
                "preBackup": pre.get("file")}
    except zipfile.BadZipFile:
        return {"ok": False, "error": "备份文件损坏"}
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def diagnostics():
    """工业级自检：把影响交付的因素集中返回，帮助菜单一屏可见。"""
    device, detail = detect_device()
    ff = find_ffmpeg()
    try:
        du = shutil.disk_usage(ROOT)
        disk = {"total": du.total, "free": du.free, "usedPercent": round(du.used / du.total * 100, 1)}
    except Exception:
        disk = {}
    react_index = os.path.isfile(os.path.join(ROOT, "dist", "index.html"))
    portable_py = os.path.realpath(os.path.join(ROOT, "runtime", "python", "python.exe"))
    if os.path.isfile(portable_py) and os.path.realpath(sys.executable).lower() == portable_py.lower():
        runtime_source = "内置便携运行时（免安装）"
    elif os.path.basename(os.path.dirname(os.path.dirname(sys.executable))).lower() == ".venv":
        runtime_source = "项目虚拟环境（.venv）"
    else:
        runtime_source = "系统 Python"
    models_list = available_models()
    return {
        "ok": True, "service": "AbuSubtitleStation", "appBrand": APP_BRAND, "appName": APP_NAME, "appVersion": APP_VERSION, "appTitle": APP_FULL, "build": BUILD,
        "runtimeSource": runtime_source,
        "schemaVersion": SCHEMA_VERSION,
        "python": sys.version.split()[0], "platform": sys.platform,
        "gpu": device, "gpuDetail": detail,
        "disk": disk,
        "engine": _engine_state["status"], "engineMode": _engine_state["mode"],
        "ffmpeg": ff, "ffmpegReady": bool(ff), "ffmpegSource": ffmpeg_source(ff),
        "projectRoot": ROOT,
        "models": models_list, "activeModel": _active_model,
        "bundledFonts": len(BUNDLED_FONT_FILES),
        "frontendBuilt": react_index,
        "tasks": task_summary(),
        "storage": storage_stats(),
        "engines": {"subtitleFormats": len(format_engine.EXPORTERS), "qc": "backend"},
        "checks": {
            "ffmpeg": bool(ff), "frontend": react_index,
            "models": any(m["available"] for m in models_list),
            "fonts": len(BUNDLED_FONT_FILES) >= 6,
        },
    }


# ---------- 存储管理（磁盘膨胀防护）----------
TMP_MAX_AGE_DAYS = 7   # tmp 中间文件保留期：超过 7 天未修改的自动清理

STORAGE_DIRS = {
    "exports": EXPORT_DIR,   # 成片：交稿成果，只统计 + 手动清理，绝不自动删
    "tmp": TMP_DIR,          # 中间产物：启动清理过期文件
    "media": MEDIA_DIR,      # 上传素材：只统计（用户可能还要用，不自动删）
    "projects": PROJECTS_DIR,
    "versions": VERSIONS_DIR,
    "live": LIVE_DIR,
}


def _dir_usage(path):
    """统计目录的字节数与文件数（单层 + 递归，容错跳过不可读文件）。"""
    total, count = 0, 0
    if not os.path.isdir(path):
        return {"bytes": 0, "files": 0}
    for root, _dirs, files in os.walk(path):
        for fn in files:
            try:
                total += os.path.getsize(os.path.join(root, fn))
                count += 1
            except OSError:
                pass
    return {"bytes": total, "files": count}


def storage_stats():
    """返回各数据目录占用，供导出中心「存储空间」面板显示。"""
    out = {}
    for key, path in STORAGE_DIRS.items():
        u = _dir_usage(path)
        out[key] = {"bytes": u["bytes"], "files": u["files"], "path": path}
    return out


def cleanup_tmp(max_age_days=TMP_MAX_AGE_DAYS):
    """服务启动时清理 tmp 里超过保留期的中间文件（.ass/.png/.wav/.raw 等）。
    返回 {"removed": n, "bytes": b}。只碰 tmp，不碰 exports/media/projects。"""
    if not os.path.isdir(TMP_DIR):
        return {"removed": 0, "bytes": 0}
    cutoff = time.time() - max(0, max_age_days) * 86400
    removed, freed = 0, 0
    for fn in os.listdir(TMP_DIR):
        p = os.path.join(TMP_DIR, fn)
        if not os.path.isfile(p):
            continue
        try:
            if os.path.getmtime(p) >= cutoff:
                continue
            sz = os.path.getsize(p)
            os.remove(p)
            removed += 1
            freed += sz
        except OSError:
            pass
    return {"removed": removed, "bytes": freed}


# ---------- 推理引擎（懒加载，能力降级）----------
_engine = None
_engine_lock = threading.Lock()
_model_lock = threading.RLock()   # 同一模型同时只做一次推理：文件识别与直播流共用
_engine_state = {"status": "idle", "detail": "", "mode": "unknown"}  # idle|loading|ready|error

# 可选识别模型注册表：key -> (目录, 显示名, 说明)。目录存在 model.bin 才可用。
MODEL_REGISTRY = {
    "base":          ("models/whisper-faster",       "base · 快速",        "139MB / 约 1x 实时"),
    "large-v3-turbo":("models/whisper-large-v3-turbo","large-v3-turbo · 高精度", "约 1.6GB / 准确率显著提升"),
}
_active_model = "base"          # 当前激活模型 key（可通过 /api/asr/model 切换）
_engines = {}                   # key -> engine dict，避免反复加载
_hotwords = ""                  # 全局热词表（提升专有名词识别率）
_post_rules = []                # 后处理纠错规则 [[from,to], ...]
_cuda_ok = None  # None=未探测, True/False=真实 CUDA 推理可用性（缓存）
_system_fonts_cache = None      # 系统字体列表缓存（字体枚举较慢，只做一次）


# 字体枚举：Windows 用 GDI EnumFontFamiliesEx（纯标准库 ctypes），拿到的是系统真实族名，
# 与 ASS Fontname / CSS font-family 用的字符串一致，保证预览=导出=烧录用同一个字体。
_FONT_FALLBACK = [
    "Microsoft YaHei", "SimHei", "SimSun", "KaiTi", "FangSong", "DengXian",
    "Source Han Sans SC", "Source Han Serif SC", "Arial", "Calibri", "Consolas",
]
# 这些是符号/装饰字体，做字幕没有意义，过滤掉
_FONT_SKIP = re.compile(r"^(wingdings|webdings|marlett|symbol|ms outline|olivier|mt extra)", re.I)

# CSS 通用族名 -> 具体字体名。libass/ASS 不认 CSS 通用族名，直接写进 Fontname
# 会静默回退到默认字体，导致导出/烧录与浏览器预览不一致。与前端 font-utils.js 保持一致。
_FONT_GENERIC_MAP = {
    "sans-serif": "Microsoft YaHei",
    "serif": "SimSun",
    "monospace": "Consolas",
    "system-ui": "Microsoft YaHei",
    "cursive": "KaiTi",
    "fantasy": "SimHei",
}
_DEFAULT_FONT = "Microsoft YaHei"

# 中英文字体名别名：中文 Windows 的 GDI 枚举返回中文族名，工程/ASS 里常用英文名，
# 两者指向同一字体。用于判断"字体是否已安装"，避免把微软雅黑误报成未安装。
_FONT_ALIASES = {
    "microsoft yahei": {"microsoft yahei", "微软雅黑"},
    "simhei": {"simhei", "黑体"},
    "simsun": {"simsun", "宋体", "新宋体"},
    "kaiti": {"kaiti", "楷体", "楷体_gb2312"},
    "fangsong": {"fangsong", "仿宋", "仿宋_gb2312"},
    "dengxian": {"dengxian", "等线"},
    "consolas": {"consolas"},
    "arial": {"arial"},
    # 内置书法体的中文别名：用户可能填中文名，映射到真实英文族名
    "zhi mang xing": {"zhi mang xing", "志莽行书"},
    "lxgw wenkai tc": {"lxgw wenkai tc", "霞鹜文楷", "霞鹜文楷 tc"},
}


def font_installed(norm_name, installed_lower):
    """判断规范化字体名是否已安装（含中英文别名）。"""
    key = norm_name.lower()
    aliases = _FONT_ALIASES.get(key, {key})
    return bool(aliases & installed_lower)


# 内置书法体中文别名 -> 字库内部真实族名（ASS/libass 只认后者）
_BUNDLED_ALIAS_TO_CANON = {
    "志莽行书": "Zhi Mang Xing",
    "霞鹜文楷": "LXGW WenKai TC",
    "霞鹜文楷 tc": "LXGW WenKai TC",
    "未来荧黑": "Glow Sans SC",
    "未来荧黑 glow sans sc": "Glow Sans SC",
    "得意黑": "Smiley Sans",
    "得意黑 smiley sans": "Smiley Sans",
}


def normalize_font(value, default=_DEFAULT_FONT):
    """把任意字体值规范化成单个 ASS Fontname。
    - 复合 CSS 字体串（"SimSun, serif"）取第一段，避免逗号破坏 ASS Style 行结构
    - CSS 通用族名映射成具体字体名
    - 内置书法体中文别名映射成字库真实族名
    - 去引号、去首尾空白
    """
    if not value:
        return default
    s = str(value).split(",")[0].strip().strip('"').strip("'").strip()
    if not s:
        return default
    key = s.lower()
    if key in _BUNDLED_ALIAS_TO_CANON:
        return _BUNDLED_ALIAS_TO_CANON[key]
    return _FONT_GENERIC_MAP.get(key, s)


def list_system_fonts():
    """返回本机已安装字体族名列表（去重、排序、缓存）。失败回退到常见字体表。"""
    global _system_fonts_cache
    if _system_fonts_cache is not None:
        return _system_fonts_cache
    faces = []
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            class LOGFONTW(ctypes.Structure):
                _fields_ = [
                    ("lfHeight", wintypes.LONG), ("lfWidth", wintypes.LONG),
                    ("lfEscapement", wintypes.LONG), ("lfOrientation", wintypes.LONG),
                    ("lfWeight", wintypes.LONG), ("lfItalic", wintypes.BYTE),
                    ("lfUnderline", wintypes.BYTE), ("lfStrikeOut", wintypes.BYTE),
                    ("lfCharSet", wintypes.BYTE), ("lfOutPrecision", wintypes.BYTE),
                    ("lfClipPrecision", wintypes.BYTE), ("lfQuality", wintypes.BYTE),
                    ("lfPitchAndFamily", wintypes.BYTE), ("lfFaceName", wintypes.WCHAR * 32),
                ]

            def _cb(lpelfe, lpntme, fonttype, lparam):
                try:
                    name = lpelfe.contents.lfFaceName
                    if name and not name.startswith(("@", ".")) and not _FONT_SKIP.match(name):
                        faces.append(name)
                except Exception:
                    pass
                return 1

            gdi = ctypes.windll.gdi32
            user32 = ctypes.windll.user32
            hdc = user32.GetDC(0)
            lf = LOGFONTW()
            lf.lfCharSet = 0  # ANSI_CHARSET：枚举全部字体族
            PROC = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.POINTER(LOGFONTW), ctypes.c_void_p, wintypes.DWORD, wintypes.LPARAM)
            cb = PROC(_cb)
            gdi.EnumFontFamiliesExW(hdc, ctypes.byref(lf), cb, 0, 0)
            user32.ReleaseDC(0, hdc)
        except Exception as e:
            print("字体枚举失败，回退常见字体表: %s" % e)
    # 去重（忽略大小写）+ 排序，中文族名排在英文前更贴合中文字幕场景
    uniq, seen = [], set()
    for f in faces:
        k = f.lower()
        if k not in seen:
            seen.add(k)
            uniq.append(f)
    base = uniq if uniq else list(_FONT_FALLBACK)
    # 合并内置字体（随软件分发，任何电脑都可用）：即使本机没装思源也列入，
    # 因为导出时 fontsdir 指向内置字体库，不依赖系统安装。
    for bf in BUNDLED_FAMILIES:
        if bf.lower() not in {x.lower() for x in base}:
            base.append(bf)
    base.sort(key=lambda s: (not any('\u4e00' <= ch <= '\u9fff' for ch in s), s.lower()))
    _system_fonts_cache = base
    return _system_fonts_cache


def check_project_fonts(project):
    """返回工程里用到的字体里，本机未安装的列表。用于导出/烧录前提示用户回退风险。
    预览走浏览器 CSS、导出/烧录走 libass；若字体本机不存在，libass 静默回退，
    用户毫不知情。这里显式检测并在响应里带 warning。"""
    used = []
    st = project.get("style") or {}
    if st.get("fontFamily"):
        used.append(st["fontFamily"])
    for tr in (project.get("tracks") or []):
        ts = (tr or {}).get("style") or {}
        if ts.get("fontFamily"):
            used.append(ts["fontFamily"])
        fx = ts.get("fx")
        if isinstance(fx, dict) and fx.get("fontFamily"):
            used.append(fx["fontFamily"])
    fx = st.get("fx")
    if isinstance(fx, dict) and fx.get("fontFamily"):
        used.append(fx["fontFamily"])
    installed = {f.lower() for f in list_system_fonts()}
    missing = []
    for u in dict.fromkeys(used):  # 去重保序
        norm = normalize_font(u)
        # 内置字体随软件走，不依赖系统安装，永不报缺失
        if is_bundled_font(norm):
            continue
        if not font_installed(norm, installed):
            missing.append(norm)
    return missing


def detect_device():
    """探测 GPU：做一次真实的小张量推理判断 CUDA 运行库是否完整。
    get_cuda_device_count() 只说明有卡，不代表 cublas 等 DLL 齐全，必须实测。"""
    global _cuda_ok
    if _cuda_ok is not None:
        if _cuda_ok:
            return "cuda", "CUDA 可用（已实测）"
        return "cpu", "CUDA 运行库不完整，自动使用 CPU"
    try:
        import ctranslate2
        n = ctranslate2.get_cuda_device_count()
        if n <= 0:
            _cuda_ok = False
            return "cpu", "未检测到 CUDA 设备，使用 CPU"
        # 有 CUDA 设备不代表 cublas/cudnn 齐全：启动时做一次真实模型加载实测，
        # 结果缓存到 _cuda_ok，健康接口首屏即准确，不再依赖"首次识别才知道"。
        try:
            from faster_whisper import WhisperModel
            d = model_dir("base")
            if not d:
                _cuda_ok = False
                return "cpu", "未找到 base 模型，无法验证 CUDA"
            WhisperModel(d, device="cuda", compute_type="int8_float16")
            _cuda_ok = True
            return "cuda", "CUDA 可用（启动实测通过，%d 个设备）" % n
        except Exception as ex:
            _cuda_ok = False
            return "cpu", "CUDA 运行库不完整，自动使用 CPU（%s）" % str(ex)[:120]
    except Exception:
        _cuda_ok = False
        return "cpu", "CTranslate2 不可用，使用 CPU"


def model_dir(key):
    """返回模型 key 对应的本地目录；不存在则返回 None。"""
    rel = (MODEL_REGISTRY.get(key) or MODEL_REGISTRY["base"])[0]
    d = os.path.join(ROOT, rel.replace("/", os.sep))
    return d if os.path.isfile(os.path.join(d, "model.bin")) else None


def available_models():
    """列出可用模型（本地已下载），供前端选择。"""
    out = []
    for key, (rel, label, note) in MODEL_REGISTRY.items():
        d = os.path.join(ROOT, rel.replace("/", os.sep))
        ok = os.path.isfile(os.path.join(d, "model.bin"))
        size = 0
        if ok:
            try:
                size = os.path.getsize(os.path.join(d, "model.bin"))
            except Exception:
                pass
        out.append({"key": key, "label": label, "note": note,
                    "available": ok, "sizeMB": round(size / 1024 / 1024, 1),
                    "active": key == _active_model})
    return out


def get_engine(key=None):
    """懒加载指定模型。key 默认当前激活模型。缺模型时回退 base。"""
    global _engine, _active_model
    key = key or _active_model
    if key not in MODEL_REGISTRY:
        key = "base"
    if key in _engines and _engines[key] is not None:
        _engine = _engines[key]
        return _engine
    with _engine_lock:
        if key in _engines and _engines[key] is not None:
            _engine = _engines[key]
            return _engine
        _engine_state.update(status="loading", detail="正在加载模型 %s…" % key)
        from faster_whisper import WhisperModel
        d = model_dir(key)
        if d is None:
            # 目标模型未下载 -> 回退 base
            d = model_dir("base")
            key = "base"
        device, detail = detect_device()
        attempts = []
        if device == "cuda":
            attempts = [("cuda", "int8_float16"), ("cuda", "int8")]
        attempts.append(("cpu", "int8"))
        last_err = None
        for dev, compute in attempts:
            try:
                eng = {
                    "model": WhisperModel(d, device=dev, compute_type=compute),
                    "device": dev, "compute": compute,
                    "detail": "%s · %s" % (dev, compute), "key": key,
                }
                _engines[key] = eng
                _engine = eng
                if key == _active_model:
                    _engine_state.update(status="ready", detail=eng["detail"], mode="faster-whisper")
                return eng
            except Exception as e:
                last_err = e
                continue
        _engine_state.update(status="error", detail=str(last_err)[:300] if last_err else "未知错误", mode="unavailable")
        return None


# ---------- 工程库 ----------
def project_path(pid):
    # 只接受安全 id，防目录穿越
    safe = re.sub(r"[^A-Za-z0-9_-]", "", str(pid or ""))[:80]
    if not safe:
        return None
    return os.path.join(PROJECTS_DIR, safe + ".json")


# 工程数据 schema 版本：与已有的 version（版本快照序号）区分，专指工程 JSON 结构版本。
# 迁移函数只补缺失字段、不删不改用户数据，保证幂等且对老工程零风险。
SCHEMA_VERSION = 1


def migrate_project(p):
    """把工程升级到当前 SCHEMA_VERSION，返回 (工程, 是否发生迁移)。

    当前 v1 规则：补 schemaVersion 标记 + 顶层结构占位（subtitles/settings/style）。
    后续结构变更在此逐级追加 elif 分支，读取时自动升级并写回。
    """
    if not isinstance(p, dict):
        return p, False
    changed = False
    cur = p.get("schemaVersion")
    try:
        cur = int(cur)
    except (TypeError, ValueError):
        cur = 0
    if cur < 1:
        # v0 -> v1：老工程没有 schemaVersion，只补标记与必要顶层占位
        p["schemaVersion"] = 1
        changed = True
        for key, default in (("subtitles", []), ("settings", {}), ("style", {}), ("tracks", [])):
            if key not in p or p[key] is None:
                p[key] = default
                changed = True
    # 未来版本在此追加：elif cur < 2: ...
    return p, changed


def load_project_file(pp):
    """读取工程文件并就地迁移；若发生迁移则原子写回，调用方拿到的一定是当前 schema。"""
    with open(pp, "r", encoding="utf-8") as f:
        p = json.load(f)
    p, changed = migrate_project(p)
    if changed:
        tmp = pp + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(p, f, ensure_ascii=False, indent=2)
        os.replace(tmp, pp)
    return p


def load_templates():
    """读取用户另存的样式模板库（系统资产，与工程分离）。"""
    try:
        with open(TEMPLATES_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_templates(items):
    os.makedirs(TEMPLATES_DIR, exist_ok=True)
    tmp = TEMPLATES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=2)
    os.replace(tmp, TEMPLATES_FILE)


def list_projects():
    out = []
    for fn in os.listdir(PROJECTS_DIR):
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(PROJECTS_DIR, fn), "r", encoding="utf-8") as f:
                p = json.load(f)
            out.append({
                "id": p.get("id") or fn[:-5],
                "name": p.get("name") or "未命名",
                "updatedAt": p.get("updatedAt", 0),
                "subtitleCount": len(p.get("subtitles") or []),
                "duration": p.get("duration", 0),
            })
        except Exception:
            continue
    out.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
    return out


# ---------- 工程版本快照 ----------
MAX_VERSIONS = 30


def _version_dir(pid):
    safe = re.sub(r"[^A-Za-z0-9_-]", "", str(pid or ""))[:80]
    return os.path.join(VERSIONS_DIR, safe) if safe else None


def snapshot_version(pid, project):
    """内容指纹变化才留快照，避免同一状态重复版本；保留最近 MAX_VERSIONS 版。"""
    vd = _version_dir(pid)
    if not vd:
        return None
    os.makedirs(vd, exist_ok=True)
    payload = json.dumps({k: project.get(k) for k in ("subtitles", "style", "settings", "name", "duration")},
                         ensure_ascii=False, sort_keys=True)
    fp = hashlib.sha1(payload.encode("utf-8")).hexdigest()[:12]
    # 读索引
    idx_path = os.path.join(vd, "index.json")
    idx = []
    if os.path.isfile(idx_path):
        try:
            with open(idx_path, "r", encoding="utf-8") as f:
                idx = json.load(f)
        except Exception:
            idx = []
    if idx and idx[-1].get("fingerprint") == fp:
        return idx[-1].get("version")  # 内容未变
    v = (idx[-1].get("version", 0) if idx else 0) + 1
    name = "v%03d_%s.json" % (v, fp)
    with open(os.path.join(vd, name), "w", encoding="utf-8") as f:
        json.dump(project, f, ensure_ascii=False)
    idx.append({"version": v, "file": name, "fingerprint": fp,
                "at": int(time.time() * 1000), "subtitleCount": len(project.get("subtitles") or [])})
    idx = idx[-MAX_VERSIONS:]
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, indent=2)
    return v


def list_versions(pid):
    vd = _version_dir(pid)
    idx_path = os.path.join(vd, "index.json") if vd else None
    if not idx_path or not os.path.isfile(idx_path):
        return []
    try:
        with open(idx_path, "r", encoding="utf-8") as f:
            return list(reversed(json.load(f)))  # 最新在前
    except Exception:
        return []


def get_version(pid, v):
    vd = _version_dir(pid)
    if not vd:
        return None
    idx_path = os.path.join(vd, "index.json")
    if not os.path.isfile(idx_path):
        return None
    try:
        with open(idx_path, "r", encoding="utf-8") as f:
            idx = json.load(f)
        hit = next((x for x in idx if x.get("version") == v), None)
        if not hit:
            return None
        with open(os.path.join(vd, hit["file"]), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


# ---------- 批量导出：把工程按所有字幕格式打包成 zip ----------
def build_batch_zip(project):
    """批量打包：全部格式统一由 backend/format_engine.py 渲染，杜绝两套实现漂移。

    交付格式只导出已打点行；工程文件保留未打点行与时间留空语义。
    """
    files = format_engine.render_all(project)
    name = re.sub(r"[^\w\u4e00-\u9fff-]", "_", str(project.get("name") or "subtitle"))[:60]
    zpath = os.path.join(EXPORT_DIR, uuid.uuid4().hex + "_batch.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for idx, (fn, content, _meta) in enumerate(files):
            # 兼容旧交付命名：双语 SRT 沿用 _双语.srt，工程文件沿用 .project.json
            if fn.endswith(".srt") and idx == 0:
                fn = name + "_双语.srt"
            elif fn.endswith(".absub.json"):
                fn = name + ".project.json"
            z.writestr(fn, content)
    return zpath


# ---------- 机翻（可配置：环境变量 ABSUB_TRANSLATE_URL / 通义 / OpenAI 兼容）----------
def do_translate(texts, target):
    """优先调用 ABSUB_TRANSLATE_URL（OpenAI 兼容 JSON），未配置返回明确错误。"""
    url = os.environ.get("ABSUB_TRANSLATE_URL", "").strip()
    if not url:
        return {"ok": False, "error": "未配置翻译接口。可设置环境变量 ABSUB_TRANSLATE_URL（OpenAI 兼容端点），或手动填写译文。"}
    key = os.environ.get("ABSUB_TRANSLATE_KEY", "")
    payload = json.dumps({"model": os.environ.get("ABSUB_TRANSLATE_MODEL", "gpt-4o-mini"),
                          "messages": [{"role": "system", "content": "把以下每行字幕翻译成 " + target + "，逐行输出，保持行数一致，不要编号。"},
                                       {"role": "user", "content": "\n".join(texts)}]}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    content = data["choices"][0]["message"]["content"]
    lines = [x.strip() for x in content.replace("\r", "").split("\n")]
    lines = [x for x in lines if x]
    while len(lines) < len(texts):
        lines.append("")
    return {"ok": True, "translations": lines[:len(texts)]}


# ---------- 字幕 -> ASS（供 ffmpeg libass 烧录）----------

# ---------- 已拆分引擎的装配与兼容转发 ----------
import audio_analysis
import ass_render
import media_render
import live
from audio_analysis import _pcm_peaks, compute_waveform, _mel_filterbank, _frame_mfcc, _kmeans_1d_labels, _pcm_to_mfcc, _silhouette_score, _smooth_labels, diarize_audio, speaker_at
from ass_render import _ass_time, _ass_color, _num_or, kara_timing, _ass_escape, _karaoke_body, project_canvas, _fx_fill_hex, _fx_anim_tags, _track_layout_tags, _fx_dialogue_lines, _match_track_filter, DEFAULT_CARD, card_duration, card_window, card_dialogue, build_ass, TRANSPARENT_MODES, SOLID_BG_COLORS
from media_render import solid_bg_color, export_display_name, render_video_core, _card_art_items, _sticker_inputs, _sticker_visible, _sticker_filter, _build_sticker_chain, _compose_filter, render_preview_frame
from live import WS_GUID, CJK_RE, SENT_END_RE, _safe_live_id, _pcm_to_wav, _join_words, _srt_time, srt_from_subtitles, WSConn, _ws_recv_exact, _ws_recv_frame, LiveSession, get_live_session, list_live_sessions, live_session_data, save_live_project, DEFAULT_LIVE_STYLE
audio_analysis.configure(BACKEND, find_ffmpeg)
ass_render.configure(TMP_DIR, normalize_font)
media_render.configure(EXPORT_DIR, MEDIA_DIR, TMP_DIR, ass_font_opt, check_project_fonts, find_ffmpeg)
live.configure(LIVE_DIR, TMP_DIR, get_engine, project_path, APP_TOKEN,
               lambda: _engine_state, lambda: _engine, lambda: _model_lock,
               lambda: _post_rules, snapshot_version)


# ---------- HTTP ----------
class Handler(BaseHTTPRequestHandler):
    server_version = "AbuSubtitleStation/1.0"

    def log_message(self, fmt, *args):
        # 精简日志：控制台 + 本机日志文件（帮助菜单可查看）
        line = "[%s] %s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), self.command, self.path[:120])
        sys.stderr.write(line + "\n")
        try:
            if os.path.isfile(LOG_FILE) and os.path.getsize(LOG_FILE) > 2 * 1024 * 1024:
                with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
                    tail = f.readlines()[-1000:]
                with open(LOG_FILE, "w", encoding="utf-8") as f:
                    f.writelines(tail)
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass

    def _json(self, obj, code=200, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _err(self, code, msg):
        self._json({"ok": False, "error": msg}, code)

    def _check_host(self):
        """仅允许本机 Host；拒绝空 Host 与外部域名，防 DNS rebinding。"""
        host = self.headers.get("Host", "")
        hn = urlsplit("//" + host).hostname or ""
        if hn not in ("127.0.0.1", "localhost", "::1"):
            self._err(403, "forbidden host")
            return False
        return True

    def _check_token(self):
        """写接口统一校验本机令牌：前端从 /api/config 获取后经 X-ABS-Token 携带。"""
        tok = self.headers.get("X-ABS-Token", "")
        if not tok or tok != APP_TOKEN:
            self._err(403, "bad token")
            return False
        return True

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if n < 0 or n > 200 * 1024 * 1024:  # 上限 200MB（音频）
            return None
        return self.rfile.read(n)

    def _handle_ws(self, qs):
        return live.handle_ws(self, qs)

    def do_HEAD(self):
        if not self._check_host():
            return
        self._serve_static(head_only=True)

    def do_GET(self):
        if not self._check_host():
            return
        u = urlparse(self.path)
        path = u.path
        qs = parse_qs(u.query)

        if path == "/ws/live":
            self._handle_ws(qs)
            return
        if path == "/api/live/sessions":
            self._json({"ok": True, "sessions": list_live_sessions()})
            return
        if path == "/api/live/session":
            sid = qs.get("id", [""])[0]
            data = live_session_data(sid)
            if not data:
                self._err(404, "live session not found")
            else:
                self._json({"ok": True, "session": data})
            return
        if path == "/api/logs":
            try:
                n = int(qs.get("lines", ["300"])[0])
                n = max(1, min(n, 2000))
            except Exception:
                n = 300
            try:
                with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
                    lines = f.readlines()[-n:]
            except FileNotFoundError:
                lines = []
            self._json({"ok": True, "file": LOG_FILE, "lines": lines})
            return
        if path == "/api/health":
            device, detail = detect_device()
            self._json({"ok": True, "service": "AbuSubtitleStation", "build": BUILD,
                        "gpu": device, "gpuDetail": detail,
                        "engine": _engine_state["status"], "engineMode": _engine_state["mode"]})
            return
        if path == "/api/diagnostics":
            self._json(diagnostics())
            return
        if path == "/api/overview":
            # 工作台首页聚合数据：一次返回所有真实统计，避免首页发起多次请求
            try:
                _ov_projects = list_projects()
                _ov_lines = sum(int(p.get("subtitleCount") or 0) for p in _ov_projects)
                _ov_dur = sum(float(p.get("duration") or 0) for p in _ov_projects)
            except Exception:
                _ov_projects, _ov_lines, _ov_dur = [], 0, 0.0
            try:
                _ov_diag = diagnostics()
                _ov_checks = _ov_diag.get("checks") or {}
                _ov_tasks = _ov_diag.get("tasks") or {}
            except Exception:
                _ov_checks, _ov_tasks = {}, {}
            self._json({
                "ok": True,
                "build": BUILD,
                "gpu": detect_device()[0],
                "checks": _ov_checks,
                "stats": {
                    "projects": len(_ov_projects),
                    "lines": _ov_lines,
                    "formats": len(format_engine.EXPORTERS),
                    "backups": len(backup_list()),
                    "tasks": _ov_tasks.get("total", 0),
                    "tasksDone": _ov_tasks.get("done", 0),
                    "tasksQueued": _ov_tasks.get("queued", 0) + _ov_tasks.get("running", 0),
                    "duration": round(_ov_dur, 1),
                },
            })
            return
        if path == "/api/formats":
            self._json({"ok": True, "formats": [
                {"key": k, "name": v["name"], "ext": v["ext"], "mime": v["mime"]}
                for k, v in format_engine.EXPORTERS.items()]})
            return
        if path == "/api/backup/list":
            self._json({"ok": True, "backups": backup_list()})
            return
        if path == "/api/backup/download":
            name = re.sub(r"[^A-Za-z0-9._-]", "", qs.get("file", [""])[0])[:140]
            full = os.path.join(BACKUP_DIR, name) if name else None
            if not full or not os.path.isfile(full):
                self._err(404, "backup not found")
                return
            self._send_file(full, False, content_type="application/zip")
            return
        if path == "/api/storage/stats":
            self._json({"ok": True, "dirs": storage_stats()})
            return
        if path == "/api/config":
            self._json({"ok": True, "build": BUILD, "token": APP_TOKEN,
                        "githubUrl": APP_GITHUB_URL,
                        "asrMode": "server", "engine": _engine_state["status"],
                        "activeModel": _active_model, "hotwords": _hotwords,
                        "postRules": _post_rules})
            return
        if path == "/api/asr/models":
            self._json({"ok": True, "models": available_models(),
                        "state": _engine_state})
            return
        if path == "/api/projects":
            self._json({"ok": True, "projects": list_projects()})
            return
        if path == "/api/templates":
            self._json({"ok": True, "templates": load_templates()})
            return
        if path == "/api/fonts":
            # 字体映射的单一真源：前端不再硬编码别名/标签，改用这里下发的数据。
            self._json({"ok": True, "fonts": list_system_fonts(), "bundled": BUNDLED_FAMILIES,
                        "aliases": _BUNDLED_ALIAS_TO_CANON, "labels": BUNDLED_FAMILY_LABELS})
            return
        if path == "/api/fonts/bundled":
            self._json({"ok": True, "fonts": BUNDLED_FAMILIES})
            return
        if path == "/api/fonts/file":
            # 内置字体文件：供浏览器 @font-face 加载，让 canvas 预览能识别内置字体。
            # 只允许 BUNDLED_FONTS 白名单里的文件名，杜绝目录穿越。
            fname = qs.get("name", [""])[0]
            if fname not in BUNDLED_FONT_FILES:
                self._err(404, "font not found")
                return
            fpath = os.path.join(BUNDLED_FONT_DIR, fname)
            if not os.path.isfile(fpath):
                self._err(404, "font not found")
                return
            self._send_file(fpath, head_only=False, accept_range=False,
                            content_type="font/ttf" if fname.lower().endswith(".ttf") else "font/otf")
            return
        if path == "/api/project":
            pp = project_path(qs.get("id", [""])[0])
            if not pp or not os.path.isfile(pp):
                self._err(404, "project not found")
                return
            try:
                self._json({"ok": True, "project": load_project_file(pp)})
            except Exception as e:
                self._err(500, str(e))
            return
        if path == "/api/project/versions":
            self._json({"ok": True, "versions": list_versions(qs.get("id", [""])[0])})
            return
        if path == "/api/task/status":
            t = task_get(qs.get("id", [""])[0])
            if not t:
                self._err(404, "task not found")
            else:
                self._json({"ok": True, "task": t})
            return
        if path == "/api/task/list":
            out = []
            for fn in os.listdir(TASKS_DIR):
                if not fn.endswith(".json"):
                    continue
                try:
                    with open(os.path.join(TASKS_DIR, fn), "r", encoding="utf-8") as f:
                        out.append(json.load(f))
                except Exception:
                    continue
            out.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
            self._json({"ok": True, "tasks": out[:50]})
            return
        if path == "/api/media/download":
            self._handle_media_download(qs); return
        if path == "/api/media/waveform":
            self._handle_waveform(qs); return
        if path == "/api/preview/frame":
            self._handle_preview_frame(qs); return
        if path == "/api/export/download":
            self._handle_export_download(qs); return
        self._serve_static(head_only=False)

    def do_POST(self):
        if not self._check_host() or not self._check_token():
            return
        u = urlparse(self.path)
        path = u.path

        if path == "/api/storage/cleanup":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            scope = body.get("scope")
            if scope == "tmp":
                days = body.get("maxAgeDays", TMP_MAX_AGE_DAYS)
                try:
                    days = float(days)
                except (TypeError, ValueError):
                    days = TMP_MAX_AGE_DAYS
                r = cleanup_tmp(max(0, days))
                self._json({"ok": True, "scope": "tmp", **r})
                return
            if scope == "exports":
                # 成片是交稿成果：必须显式确认 + 逐个文件名，禁止批量通配删除
                if body.get("confirm") is not True:
                    self._err(400, "删除成片需 confirm=true"); return
                files = body.get("files")
                if not isinstance(files, list) or not files:
                    self._err(400, "未提供要删除的文件"); return
                removed, freed = 0, 0
                for name in files:
                    if not isinstance(name, str) or not name or os.path.basename(name) != name:
                        continue  # 拒绝路径穿越
                    p = os.path.join(EXPORT_DIR, name)
                    if not os.path.isfile(p):
                        continue
                    try:
                        freed += os.path.getsize(p)
                        os.remove(p)
                        removed += 1
                    except OSError:
                        pass
                self._json({"ok": True, "scope": "exports", "removed": removed, "bytes": freed})
                return
            self._err(400, "scope 只能是 tmp 或 exports"); return

        if path == "/api/export/subtitle":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            proj = body.get("project")
            if not isinstance(proj, dict):
                pp = project_path(str(body.get("projectId") or ""))
                if not pp or not os.path.isfile(pp):
                    self._err(404, "project not found"); return
                try:
                    proj = load_project_file(pp)
                except Exception as e:
                    self._err(500, "读取工程失败：" + str(e)[:200]); return
            try:
                text, meta = format_engine.render(proj, body.get("format") or "srt")
                base = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(proj.get("name") or "字幕工程"))[:60]
                self._json({"ok": True, "text": text, **meta,
                            "downloadName": base + "." + meta["ext"]})
            except Exception as e:
                self._err(400, "字幕渲染失败：" + str(e)[:300])
            return

        if path == "/api/format/parse":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            filename = str(body.get("filename") or "subtitle.srt")
            text = str(body.get("text") or "")
            try:
                rows = format_engine.parse(filename, text, body.get("fps") or 30)
                self._json({"ok": True, "rows": rows, "count": len(rows), "filename": filename})
            except Exception as e:
                self._err(400, "字幕解析失败：" + str(e)[:300])
            return

        if path == "/api/qc/check":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            proj = body.get("project")
            if not isinstance(proj, dict):
                pp = project_path(str(body.get("projectId") or ""))
                if not pp or not os.path.isfile(pp):
                    self._err(404, "project not found"); return
                try:
                    proj = load_project_file(pp)
                except Exception as e:
                    self._err(500, "读取工程失败：" + str(e)[:200]); return
            try:
                result = qc_engine.check(proj, body.get("rules") or None)
                self._json({"ok": True, "result": result,
                            "report": qc_engine.report_text(result, proj)})
            except Exception as e:
                self._err(400, "QC 检查失败：" + str(e)[:300])
            return

        if path == "/api/backup/create":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            try:
                self._json(backup_create(body.get("scope") or "projects"))
            except Exception as e:
                self._err(500, "备份失败：" + str(e)[:300])
            return

        if path == "/api/backup/restore":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            r = backup_restore(body.get("file") or "", body.get("confirm") is True)
            self._json(r if r.get("ok") else dict(r, ok=False))
            return

        if path == "/api/task/retry":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            ok, t, why = task_retryable(body.get("id") or "")
            if not ok:
                self._err(400, why or "任务不可重试"); return
            payload = t.get("payload") or {}
            tid, err = start_export_task(payload.get("projectId") or "",
                                         payload.get("mode") or "burn", payload.get("bg") or "")
            if not tid:
                self._err(404, err); return
            old = _task_path(body.get("id") or "")
            try:
                if old and os.path.isfile(old):
                    os.remove(old)
            except OSError:
                pass
            self._json({"ok": True, "taskId": tid, "retriedFrom": t.get("id")})
            return

        if path == "/api/task/cancel":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            r = task_cancel(body.get("id") or "")
            self._json(r if r.get("ok") else dict(r, ok=False))
            return

        if path == "/api/task/delete":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            ok, why = task_delete(body.get("id") or "")
            if not ok:
                self._err(400, why); return
            self._json({"ok": True, "deleted": 1})
            return

        if path == "/api/task/clear":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                body = {}
            r = task_clear(body.get("scope") or "finished")
            self._json(dict(r, ok=True))
            return

        if path == "/api/templates":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            tpl = body.get("template") or {}
            if not tpl.get("id") or not tpl.get("name"):
                self._err(400, "模板缺少 id 或 name"); return
            items = load_templates()
            items = [x for x in items if x.get("id") != tpl["id"]]
            tpl["updatedAt"] = int(time.time() * 1000)
            items.append(tpl)
            try:
                save_templates(items)
                self._json({"ok": True, "templates": items})
            except Exception as e:
                self._err(500, "保存模板失败：" + str(e)[:200])
            return
        if path == "/api/templates/delete":
            raw = self._body()
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._err(400, "bad json"); return
            tid = body.get("id") or ""
            items = [x for x in load_templates() if x.get("id") != tid]
            save_templates(items)
            self._json({"ok": True, "templates": items})
            return

        if path == "/api/project":
            raw = self._body()
            if raw is None:
                self._err(400, "bad body")
                return
            try:
                p = json.loads(raw.decode("utf-8"))
                pid = p.get("id") or ("prj-" + uuid.uuid4().hex[:10])
                p["id"] = pid
                p["updatedAt"] = int(time.time() * 1000)
                p["schemaVersion"] = SCHEMA_VERSION
                pp = project_path(pid)
                if not pp:
                    self._err(400, "bad id")
                    return
                # 保存前留版本快照（内容变化才记，避免重复版本）；保留最近 30 版
                try:
                    snapshot_version(pid, p)
                except Exception:
                    pass
                tmp = pp + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(p, f, ensure_ascii=False, indent=2)
                os.replace(tmp, pp)
                self._json({"ok": True, "id": pid, "updatedAt": p["updatedAt"]})
            except Exception as e:
                self._err(500, str(e))
            return

        if path == "/api/asr/transcribe":
            self._handle_asr()
            return
        if path == "/api/asr/align":
            self._handle_align()
            return
        if path == "/api/asr/model":
            # 切换激活模型：{model: key}。仅切换指针，模型在下次识别时懒加载。
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception:
                self._err(400, "bad json"); return
            key = str(body.get("model") or "").strip()
            if key not in MODEL_REGISTRY:
                self._err(400, "unknown model"); return
            if model_dir(key) is None and key != "base":
                self._err(400, "model not downloaded"); return
            global _active_model
            _active_model = key
            _engine_state.update(status="idle", detail="已切换到 %s（下次识别时加载）" % key)
            self._json({"ok": True, "activeModel": key, "models": available_models()})
            return
        if path == "/api/asr/hotwords":
            # 设置热词表：{hotwords: "专有名词 人名 ..."}
            global _hotwords
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception:
                self._err(400, "bad json"); return
            _hotwords = str(body.get("hotwords") or "")[:400]
            self._json({"ok": True, "hotwords": _hotwords})
            return
        if path == "/api/asr/postrules":
            # 后处理纠错规则：{rules: [["错","对"], ...]}
            global _post_rules
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception:
                self._err(400, "bad json"); return
            rules = body.get("rules") or []
            _post_rules = [[str(a)[:40], str(b)[:40]] for a, b in rules
                           if isinstance(a, str) and isinstance(b, str) and a][:50]
            self._json({"ok": True, "rules": _post_rules})
            return
        if path == "/api/live/session":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception as e:
                self._err(400, "bad json: " + str(e)); return
            sid = _safe_live_id(body.get("id")) or ("live-" + uuid.uuid4().hex[:10])
            sess = get_live_session(sid, create=True)
            action = body.get("action") or "create"
            if action == "reset":
                sess.reset()
            elif action == "stop":
                sess.stop()
            if body.get("language"):
                sess.language = body["language"]
            if body.get("latency") is not None:
                sess.latency = max(0.2, min(3.0, float(body["latency"])))
            sess.persist()
            self._json({"ok": True, "session": sess.snapshot()})
            return
        if path == "/api/live/save":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception as e:
                self._err(400, "bad json: " + str(e)); return
            p = save_live_project(body.get("id"), body.get("name"), body.get("style"))
            if not p:
                self._err(404, "live session not found"); return
            self._json({"ok": True, "project": p})
            return
        if path == "/api/media/upload":
            self._handle_media_upload()
            return
        if path == "/api/media/upload/chunk":
            self._handle_chunk_upload()
            return
        if path == "/api/media/upload/merge":
            self._handle_chunk_merge()
            return
        if path == "/api/export/video":
            self._handle_video_export()
            return
        if path == "/api/export/video/async":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
            except Exception as e:
                self._err(400, "bad json: " + str(e)); return
            tid, err = start_export_task(body.get("projectId") or "",
                                         body.get("mode") or "burn", body.get("bg") or "")
            if not tid:
                self._err(404, err); return
            self._json({"ok": True, "taskId": tid})
            return
        if path == "/api/project/version/restore":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
                pid, v = body.get("id"), body.get("version")
                snap = get_version(pid, v)
                if not snap:
                    self._err(404, "version not found"); return
                pp = project_path(pid)
                if not pp:
                    self._err(400, "bad id"); return
                tmp = pp + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(snap, f, ensure_ascii=False, indent=2)
                os.replace(tmp, pp)
                self._json({"ok": True, "restored": v, "project": snap})
            except Exception as e:
                self._err(500, str(e))
            return
        if path == "/api/translate":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
                texts = body.get("texts") or []
                target = body.get("target") or "en"
                if not texts or len(texts) > 2000:
                    self._err(400, "texts 数量须在 1-2000"); return
                r = do_translate(texts, target)
                if not r.get("ok"):
                    self._json(r, 200)  # 未配置也算成功响应，前端提示
                else:
                    self._json(r)
            except Exception as e:
                self._json({"ok": False, "error": "翻译失败：" + str(e)[:300]})
            return
        if path == "/api/export/batch":
            raw = self._body()
            try:
                body = json.loads((raw or b"{}").decode("utf-8"))
                pid = body.get("projectId")
                pp = project_path(pid)
                if not pp or not os.path.isfile(pp):
                    self._err(404, "project not found"); return
                proj = load_project_file(pp)
                zpath = build_batch_zip(proj)
                name = os.path.basename(zpath)
                _missing = check_project_fonts(proj)
                self._json({"ok": True, "name": name, "size": os.path.getsize(zpath),
                            "url": "/api/export/download?file=" + name,
                            "fontWarning": ("以下字体本机未安装，导出可能回退到系统默认字体：" + "、".join(_missing)) if _missing else None})
            except Exception as e:
                self._err(500, "批量导出失败：" + str(e)[:300])
            return

        self._err(404, "not found")

    def do_DELETE(self):
        if not self._check_host() or not self._check_token():
            return
        u = urlparse(self.path)
        if u.path == "/api/project":
            qs = parse_qs(u.query)
            pp = project_path(qs.get("id", [""])[0])
            if pp and os.path.isfile(pp):
                try:
                    os.remove(pp)
                    self._json({"ok": True})
                except Exception as e:
                    self._err(500, str(e))
            else:
                self._err(404, "not found")
            return
        self._err(404, "not found")

    def _handle_align(self):
        """自动打轴：歌词文本行 + 工程已挂载音频 -> 对齐出每行/每字时间轴。

        body: {projectId 或 mediaId, lines:[{id,text}], language, model}
        返回: {ok, lines:[{id,start,end,syllables}], words, duration, device}
        """
        raw = self._body()
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            self._err(400, "bad json"); return
        lines = body.get("lines") or []
        if not isinstance(lines, list) or not lines:
            self._err(400, "缺少歌词行 lines"); return
        lines = [{"id": (x.get("id") if isinstance(x, dict) else None),
                  "text": (x.get("text") if isinstance(x, dict) else str(x)) or ""} for x in lines]

        # 找音频文件：优先 projectId 工程内 mediaId，其次直接 mediaId，最后按文件名兜底
        src = ""
        mid = body.get("mediaId") or ""
        pid = body.get("projectId") or ""
        if not mid and pid:
            pp = project_path(pid)
            if pp and os.path.isfile(pp):
                try:
                    prj = load_project_file(pp)
                    media = prj.get("media") or {}
                    mid = media.get("mediaId") or ""
                except Exception:
                    mid = ""
        if mid:
            cand = os.path.join(MEDIA_DIR, re.sub(r"[^A-Za-z0-9._-]", "_", str(mid)))
            if os.path.isfile(cand):
                src = cand
        if not src and mid:  # 按文件名模糊找
            try:
                for fn in os.listdir(MEDIA_DIR):
                    if str(mid)[:16] and str(mid)[:16] in fn:
                        src = os.path.join(MEDIA_DIR, fn); break
            except Exception:
                pass
        if not src:
            self._err(400, "工程未挂载可识别的音频，请先在「素材」导入音频"); return

        # 自动打轴面向歌曲：关闭 VAD（伴奏会被 VAD 误判为非语音，导致唱词大面积丢失），
        # 并用歌词文本作 initial_prompt 引导识别输出更贴近用户文本，提升对齐锚点。
        vad = body.get("vad")
        if vad is None:
            vad = False
        prompt = body.get("prompt")
        if not prompt:
            prompt = " ".join(x["text"] for x in lines if x.get("text"))[:400]
        try:
            words, dur = self._recognize_file_to_words(
                src, language=body.get("language"), model=body.get("model"),
                prompt=prompt, vad=vad)
        except Exception as e:
            self._err(500, "识别失败：" + str(e)[:300]); return

        aligned = align_lyrics_to_words(lines, words, dur)
        self._json({"ok": True, "lines": aligned, "words": words,
                    "duration": dur, "device": _engine_state.get("detail", "")})

    def _recognize_file_to_words(self, path, language=None, model=None, prompt=None, vad=None):
        """识别一个本地音频文件 -> (words, duration)。含 CUDA 降级；失败抛异常。
        vad: None/True 用 Silero VAD（适合纯语音）；False 关闭（适合带伴奏的歌曲，
             VAD 会把音乐段误判为非语音，导致唱词大面积丢失）。"""
        global _cuda_ok, _engine
        eng = get_engine(model)
        if eng is None:
            raise RuntimeError("识别引擎不可用：" + _engine_state["detail"])
        lang = language or None
        if lang in ("", "auto"):
            lang = None
        use_vad = True if vad is None else bool(vad)
        kwargs = dict(language=lang, beam_size=5, word_timestamps=True,
                      vad_filter=use_vad, condition_on_previous_text=False)
        hint = prompt or _hotwords or None
        if hint:
            kwargs["initial_prompt"] = str(hint)[:400]
        used = eng
        with _model_lock:
            try:
                segs, inf, words = self._run_transcribe_file(eng["model"], path, kwargs)
            except Exception as e:
                emsg = str(e).lower()
                if not any(k in emsg for k in ("cublas", "cuda", "cudnn")):
                    raise
                _cuda_ok = False
                from faster_whisper import WhisperModel
                fast_dir = os.path.join(ROOT, "models", "whisper-faster")
                src = fast_dir if os.path.isfile(os.path.join(fast_dir, "model.bin")) else "base"
                cpu_model = WhisperModel(src, device="cpu", compute_type="int8")
                _engine = {"model": cpu_model, "device": "cpu", "compute": "int8"}
                _engine_state.update(status="ready", detail="cpu · int8（CUDA 运行库缺失，已降级）", mode="faster-whisper")
                used = {"device": "cpu", "compute": "int8"}
                segs, inf, words = self._run_transcribe_file(cpu_model, path, kwargs)
        # 后处理纠错
        if _post_rules:
            for w in words:
                for a, b in _post_rules:
                    if a and a in w["text"]:
                        w["text"] = w["text"].replace(a, b)
        return words, round(float(getattr(inf, "duration", 0) or 0), 3)

    @staticmethod
    def _run_transcribe_file(model, path, kwargs):
        segs, inf = model.transcribe(path, **kwargs)
        words = []
        for seg in segs:
            for w in (seg.words or []):
                if w.word and w.start is not None:
                    words.append({"text": w.word, "start": round(float(w.start), 3),
                                  "end": round(float(w.end or w.start), 3)})
        return segs, inf, words

    def _handle_asr(self):
        """接收音频字节 -> faster-whisper 词级时间戳。支持 X-ASR-Model 指定模型。"""
        global _cuda_ok, _engine
        req_model = self.headers.get("X-ASR-Model") or None
        eng = get_engine(req_model)
        if eng is None:
            self._err(503, "识别引擎不可用：" + _engine_state["detail"])
            return
        raw = self._body()
        if not raw:
            self._err(400, "empty audio")
            return
        # 落临时文件
        ext = ".wav"
        ct = (self.headers.get("Content-Type") or "").lower()
        if "mpeg" in ct or "mp3" in ct:
            ext = ".mp3"
        elif "ogg" in ct:
            ext = ".ogg"
        elif "mp4" in ct:
            ext = ".m4a"
        tmpf = os.path.join(TMP_DIR, uuid.uuid4().hex + ext)
        try:
            with open(tmpf, "wb") as f:
                f.write(raw)
            lang = self.headers.get("X-ASR-Language") or None
            if lang in ("", "auto"):
                lang = None
            # 热词表：作为 initial_prompt 注入，提升专有名词/人名识别率
            prompt = self.headers.get("X-ASR-Hotwords") or _hotwords or None
            if prompt:
                try:
                    prompt = unquote(prompt)
                except Exception:
                    pass
            kwargs = dict(language=lang, beam_size=5, word_timestamps=True,
                          vad_filter=True, condition_on_previous_text=False)
            if prompt:
                kwargs["initial_prompt"] = prompt[:400]

            def run_transcribe(model):
                segs, inf = model.transcribe(tmpf, **kwargs)
                words, texts = [], []
                for seg in segs:
                    if seg.text:
                        texts.append(seg.text.strip())
                    for w in (seg.words or []):
                        if w.word and w.start is not None:
                            words.append({"text": w.word, "start": round(float(w.start), 3),
                                          "end": round(float(w.end or w.start), 3),
                                          "p": round(float(getattr(w, "probability", 1.0) or 1.0), 3)})
                return segs, inf, words, texts

            used_eng = eng
            try:
                with _model_lock:
                    segs, inf, words, texts = run_transcribe(eng["model"])
                    # 强制消费生成器以触发实际推理（转写在迭代时才真正执行）
                    _ = words
            except Exception as e:
                emsg = str(e)
                if "cublas" in emsg.lower() or "cuda" in emsg.lower() or "cudnn" in emsg.lower():
                    # CUDA 运行库缺失 -> 永久降级到 CPU（缓存决策，避免每次重试）
                    _cuda_ok = False
                    from faster_whisper import WhisperModel
                    fast_dir = os.path.join(ROOT, "models", "whisper-faster")
                    src = fast_dir if os.path.isfile(os.path.join(fast_dir, "model.bin")) else "base"
                    cpu_model = WhisperModel(src, device="cpu", compute_type="int8")
                    _engine = {"model": cpu_model, "device": "cpu", "compute": "int8"}
                    _engine_state.update(status="ready", detail="cpu · int8（CUDA 运行库缺失，已降级）", mode="faster-whisper")
                    used_eng = {"device": "cpu", "compute": "int8"}
                    with _model_lock:
                        segs, inf, words, texts = run_transcribe(cpu_model)
                else:
                    raise
            # 后处理纠错：应用用户自定义替换规则（专名修正），词级与整句文本同步修正
            if _post_rules:
                for w in words:
                    for a, b in _post_rules:
                        if a and a in w["text"]:
                            w["text"] = w["text"].replace(a, b)
                fixed_texts = []
                for t in texts:
                    for a, b in _post_rules:
                        if a and a in t:
                            t = t.replace(a, b)
                    fixed_texts.append(t)
                texts = fixed_texts
            # 说话人区分（轻量声纹聚类；失败不影响识别主流程）
            diar_segments = []
            want_diar = str(self.headers.get("X-ASR-Diarize", "1")).lower() not in ("0", "false", "no")
            if want_diar:
                try:
                    diar_segments = diarize_audio(tmpf, 0, key=os.path.basename(tmpf))
                    if diar_segments:
                        for w in words:
                            w["speaker"] = speaker_at(diar_segments, (w["start"] + w["end"]) / 2)
                except Exception:
                    diar_segments = []
            self._json({"ok": True, "text": " ".join(texts).strip(), "words": words,
                        "language": getattr(inf, "language", lang or "auto"),
                        "duration": round(float(getattr(inf, "duration", 0) or 0), 3),
                        "device": used_eng["device"], "compute": used_eng["compute"],
                        "speakers": diar_segments})
        except Exception as e:
            self._err(500, "识别失败：" + str(e)[:300])
        finally:
            try:
                os.remove(tmpf)
            except Exception:
                pass

    def _handle_chunk_upload(self):
        """分片上传：X-Upload-Id + X-Chunk-Index（从0），body 为该分片字节。重复上传同分片会覆盖。"""
        raw = self._body()
        if raw is None:
            self._err(400, "chunk too large"); return
        uid = re.sub(r"[^A-Za-z0-9_-]", "", self.headers.get("X-Upload-Id", ""))[:80]
        try:
            idx = int(self.headers.get("X-Chunk-Index", "-1"))
        except ValueError:
            idx = -1
        if not uid or idx < 0:
            self._err(400, "bad chunk header"); return
        d = os.path.join(TMP_DIR, "up_" + uid)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "%06d.part" % idx), "wb") as f:
            f.write(raw)
        self._json({"ok": True, "index": idx, "received": len(raw)})

    def _handle_chunk_merge(self):
        """合并分片 -> MEDIA_DIR。X-Upload-Id + X-Media-Name + X-Chunk-Count。"""
        uid = re.sub(r"[^A-Za-z0-9_-]", "", self.headers.get("X-Upload-Id", ""))[:80]
        try:
            count = int(self.headers.get("X-Chunk-Count", "0"))
        except ValueError:
            count = 0
        name = self.headers.get("X-Media-Name") or "media.bin"
        try:
            name = unquote(name)
        except Exception:
            pass
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(name))[:120]
        if not uid or count <= 0:
            self._err(400, "bad merge header"); return
        d = os.path.join(TMP_DIR, "up_" + uid)
        parts = [os.path.join(d, "%06d.part" % i) for i in range(count)]
        missing = [i for i, p in enumerate(parts) if not os.path.isfile(p)]
        if missing:
            self._err(400, "missing chunks: " + str(missing[:10])); return
        mid = uuid.uuid4().hex[:16] + "_" + safe
        try:
            with open(os.path.join(MEDIA_DIR, mid), "wb") as out:
                for p in parts:
                    with open(p, "rb") as f:
                        while True:
                            b = f.read(256 * 1024)
                            if not b: break
                            out.write(b)
            # 清理分片
            for p in parts:
                try: os.remove(p)
                except Exception: pass
            try: os.rmdir(d)
            except Exception: pass
            self._json({"ok": True, "id": mid, "name": safe,
                        "url": "/api/media/download?id=" + mid,
                        "size": os.path.getsize(os.path.join(MEDIA_DIR, mid))})
        except Exception as e:
            self._err(500, str(e))

    def _handle_media_upload(self):
        """接收素材文件字节 -> 存到 MEDIA_DIR -> 返回 id 与下载 url。"""
        raw = self._body()
        if not raw:
            self._err(400, "empty media"); return
        name = self.headers.get("X-Media-Name") or "media.bin"
        try:
            name = unquote(name)
        except Exception:
            pass
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(name))[:120]
        mid = uuid.uuid4().hex[:16] + "_" + safe
        try:
            with open(os.path.join(MEDIA_DIR, mid), "wb") as f:
                f.write(raw)
            self._json({"ok": True, "id": mid, "name": safe,
                        "url": "/api/media/download?id=" + mid, "size": len(raw)})
        except Exception as e:
            self._err(500, str(e))

    def _handle_media_download(self, qs):
        mid = re.sub(r"[^A-Za-z0-9._-]", "", qs.get("id", [""])[0])[:140]
        full = os.path.join(MEDIA_DIR, mid)
        if not mid or not os.path.isfile(full):
            self._err(404, "media not found"); return
        # 媒体必须支持 HTTP Range，浏览器 <audio>/<video> 才能 seek 到走码线位置
        self._send_file(full, False, accept_range=True)

    def _handle_waveform(self, qs):
        """从媒体 id 生成/读取波形峰值，供时间轴真实波形。"""
        mid = re.sub(r"[^A-Za-z0-9._-]", "", qs.get("id", [""])[0])[:140]
        full = os.path.join(MEDIA_DIR, mid)
        if not mid or not os.path.isfile(full):
            self._err(404, "media not found"); return
        w = compute_waveform(full, mid)
        if not w:
            self._err(500, "waveform failed"); return
        self._json({"ok": True, **w})

    def _handle_preview_frame(self, qs):
        """WYSIWYG：渲染指定工程+时间点的真实烧录帧 PNG。"""
        pid = qs.get("id", [""])[0]
        pp = project_path(pid)
        if not pp or not os.path.isfile(pp):
            self._err(404, "project not found"); return
        try:
            t = float(qs.get("t", ["0"])[0])
        except ValueError:
            t = 0.0
        with_video = str(qs.get("video", ["0"])[0]).lower() in ("1", "true", "yes")
        try:
            proj = load_project_file(pp)
            png = render_preview_frame(proj, t, with_video=with_video)
            self._send_file(png, False)
        except Exception as e:
            self._err(500, "帧渲染失败：" + str(e)[:200])

    def _handle_video_export(self):
        """同步视频导出（兼容旧版静态页）。渲染逻辑统一委托 render_video_core。
        新版 React 走 /api/export/video/async 异步接口，避免长渲染阻塞 HTTP 连接。"""
        raw = self._body()
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception as e:
            self._err(400, "bad json: " + str(e)); return
        pid = body.get("projectId") or ""
        mode = body.get("mode") or "burn"   # burn | green | solid | transparent_mov
        bg = body.get("bg") or ""
        pp = project_path(pid)
        if not pp or not os.path.isfile(pp):
            self._err(404, "project not found"); return
        if not find_ffmpeg():
            self._err(503, "未找到 ffmpeg，无法渲染视频。请确认已安装 ffmpeg（WinGet/剪映均可）。"); return
        try:
            project = load_project_file(pp)
        except Exception as e:
            self._err(500, "读取工程失败：" + str(e)); return
        try:
            res = render_video_core(project, mode, bg=bg)
            self._json(res)
        except subprocess.TimeoutExpired:
            self._err(504, "渲染超时（超过 10 分钟）")
        except Exception as e:
            self._err(500, "渲染失败：" + str(e)[:400])

    def _handle_export_download(self, qs):
        name = re.sub(r"[^A-Za-z0-9._-]", "", qs.get("file", [""])[0])[:140]
        full = os.path.join(EXPORT_DIR, name)
        if not name or not os.path.isfile(full):
            self._err(404, "export not found"); return
        self._send_file(full, False)

    def _serve_static(self, head_only=False):
        u = urlparse(self.path)
        rel = unquote(u.path).lstrip("/")
        # 根路径与无扩展名路径 -> React 工作台外壳（dist/index.html）
        react_index = os.path.join(ROOT, "dist", "index.html")
        if (not rel) or ("/" not in rel and "." not in rel and os.path.isfile(react_index)):
            if os.path.isfile(react_index):
                self._send_index_html(react_index, head_only)
                return
        if not rel:
            rel = "index.html"
        # 归一化并检查穿越
        full = os.path.abspath(os.path.join(ROOT, rel))
        if not full.startswith(os.path.abspath(ROOT) + os.sep) and full != os.path.abspath(ROOT):
            self._err(403, "forbidden")
            return
        low = full.replace("\\", "/").lower()
        if any(p in low for p in DENY_PARTS):
            self._err(403, "forbidden")
            return
        # 白名单目录：第一级必须在允许列表（空=根目录文件）
        first = rel.split("/")[0] if "/" in rel else ""
        if first and first not in [d for d in STATIC_DIRS if d]:
            self._err(404, "not found")
            return
        ext = os.path.splitext(full)[1].lower()
        if ext not in ALLOW_EXT:
            self._err(404, "not found")
            return
        if not os.path.isfile(full):
            self._err(404, "not found")
            return
        self._send_file(full, head_only)

    def _send_index_html(self, full, head_only=False):
        """发送 React 入口 HTML，并注入当前 build 指纹到 <meta name="abs-build">。
        前端据此自检「服务端是否已更新」，解决 SPA 长时间不刷新用到旧 bundle 的问题。"""
        try:
            with open(full, "r", encoding="utf-8") as f:
                html = f.read()
            # 无论源文件是否已有占位符，都确保注入一个准确的 build meta
            meta = '<meta name="abs-build" content="%s">' % BUILD
            if re.search(r'<meta\s+name="abs-build"', html, re.I):
                html = re.sub(r'<meta\s+name="abs-build"[^>]*>', meta, html, count=1, flags=re.I)
            else:
                html = html.replace("</head>", meta + "</head>", 1)
            data = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if not head_only and self.command != "HEAD":
                self.wfile.write(data)
        except Exception as e:
            try: self._err(500, str(e))
            except Exception: pass

    def _send_file(self, full, head_only=False, accept_range=False, content_type=None):
        """流式发送静态文件；accept_range=True 时支持 HTTP Range（媒体 seek 必需）。"""
        try:
            size = os.path.getsize(full)
            ext = os.path.splitext(full)[1].lower()
            ctype = content_type or mimetypes.guess_type(full)[0] or "application/octet-stream"
            if not content_type:
                if ext in (".js", ".mjs"):
                    ctype = "text/javascript; charset=utf-8"
                elif ext == ".html":
                    ctype = "text/html; charset=utf-8"

            start, end = 0, size - 1
            status = 200
            range_hdr = self.headers.get("Range", "") if accept_range else ""
            if range_hdr and range_hdr.startswith("bytes="):
                spec = range_hdr[6:].split(",")[0].strip()
                m = re.match(r"^(\d*)-(\d*)$", spec)
                if m:
                    if m.group(1) == "" and m.group(2) == "":
                        pass
                    elif m.group(1) == "":
                        # 后缀范围 bytes=-N：最后 N 字节
                        n = int(m.group(2))
                        n = min(n, size)
                        start = size - n
                    else:
                        start = int(m.group(1))
                        if start >= size:
                            self.send_response(416)
                            self.send_header("Content-Range", "bytes */%d" % size)
                            self.send_header("Accept-Ranges", "bytes")
                            self.end_headers()
                            return
                        end = int(m.group(2)) if m.group(2) else size - 1
                        end = min(end, size - 1)
                    if end < start:
                        end = start
                    status = 206

            length = max(0, end - start + 1)
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            if accept_range:
                self.send_header("Accept-Ranges", "bytes")
            if status == 206:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            if head_only or self.command == "HEAD":
                return
            if status == 206:
                with open(full, "rb") as f:
                    f.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = f.read(min(256 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            else:
                with open(full, "rb") as f:
                    while True:
                        chunk = f.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
        except Exception as e:
            try:
                self._err(500, str(e))
            except Exception:
                pass


def main():
    print("=" * 56)
    print(APP_FULL + " · 本地工作站服务")
    print("=" * 56)
    device, detail = detect_device()
    print("GPU 探测: %s (%s)" % (device, detail))
    print("工程库:   %s" % PROJECTS_DIR)
    print("端口:     %d" % PORT)
    print("build:    %s" % BUILD)
    task_recover()  # 上次残留任务标记为可重试
    _clean = cleanup_tmp()  # 启动清理过期临时文件（只碰 tmp，不动成片/素材/工程）
    if _clean["removed"]:
        print("临时文件清理: 删除 %d 个，释放 %.1f MB" % (_clean["removed"], _clean["bytes"] / 1048576))
    print("-" * 56)
    class _Server(ThreadingHTTPServer):
        allow_reuse_address = True   # 快速重启时端口立即可用，避免 TIME_WAIT 导致绑定失败
        daemon_threads = True
    srv = _Server((HOST, PORT), Handler)
    url = "http://127.0.0.1:%d/" % PORT
    if os.environ.get("ABSUB_NO_BROWSER") != "1":
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    print("就绪: %s" % url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
        srv.shutdown()


if __name__ == "__main__":
    main()