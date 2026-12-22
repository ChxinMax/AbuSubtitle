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


def task_cancel(tid):
    """取消排队中的任务；已跑起来的 ffmpeg 不允许强杀，避免留下半成品成片。"""
    t = task_get(tid)
    if not t:
        return {"ok": False, "error": "task not found"}
    if t.get("status") not in ("pending", "queued"):
        return {"ok": False, "error": "任务已开始运行，无法取消；请等待结束或重启服务后重试"}
    with _export_queue_lock:
        if tid in _export_queue:
            _export_queue.remove(tid)
    task_update(tid, status="cancelled", label="已取消", progress=0,
                error="用户取消", cancelledAt=int(time.time() * 1000))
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
        "models": available_models(), "activeModel": _active_model,
        "bundledFonts": len(BUNDLED_FONT_FILES),
        "frontendBuilt": react_index,
        "tasks": task_summary(),
        "storage": storage_stats(),
        "engines": {"subtitleFormats": len(format_engine.EXPORTERS), "qc": "backend"},
        "checks": {
            "ffmpeg": bool(ff), "frontend": react_index,
            "models": len(available_models()) > 0,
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
# ---------- 波形峰值（供时间轴真实波形打点）----------
WAVE_DIR = os.path.join(BACKEND, "data", "waveform")
os.makedirs(WAVE_DIR, exist_ok=True)


WAVE_VERSION = 2


def _pcm_peaks(pcm_bytes, buckets=600):
    """把 16kHz 单声道 PCM16 分桶取瞬态包络，返回 0..1 列表。

    每桶取 max(abs) 而非 RMS：保留打击乐瞬态与句间静音，避免固定 600 桶平均后
    把压缩过的音频抹成一条实心色带。按 99.5 分位数归一化到 0.95，
    既不让单个尖峰把整体压扁，也不把整段音频顶满波形带。
    """
    try:
        import numpy as np
    except Exception:
        np = None
    if np is not None:
        a = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
        if a.size == 0:
            return []
        n = max(1, min(buckets, a.size))
        chunks = np.array_split(np.abs(a), n)
        peaks = [float(c.max()) if c.size else 0.0 for c in chunks]
        ref = float(np.percentile(peaks, 99.5)) or 1.0
    else:
        # 无 numpy 时纯标准库降级，保证波形不因可选依赖缺失而整体消失
        import array
        a = array.array("h")
        a.frombytes(pcm_bytes[:len(pcm_bytes) // 2 * 2])
        if not a:
            return []
        n = max(1, min(buckets, len(a)))
        step = len(a) / n
        peaks = []
        for i in range(n):
            lo = int(i * step)
            hi = max(lo + 1, min(len(a), int((i + 1) * step)))
            peaks.append(max(abs(x) for x in a[lo:hi]) / 32768.0)
        s = sorted(peaks)
        ref = s[min(len(s) - 1, int(0.995 * (len(s) - 1)))] or 1.0
    scale = 0.95 / ref
    return [round(min(1.0, p * scale), 4) for p in peaks]


def compute_waveform(src_path, key):
    """从媒体文件生成波形峰值并缓存（key 决定缓存文件名）。返回 {peaks,duration,sr}。"""
    cache = os.path.join(WAVE_DIR, re.sub(r"[^A-Za-z0-9_-]", "", key)[:120] + "_v%d.json" % WAVE_VERSION)
    if os.path.isfile(cache):
        try:
            with open(cache, "r", encoding="utf-8") as f:
                data = json.load(f)
            if data.get("v") == WAVE_VERSION:
                return data
        except Exception:
            pass
    ff = find_ffmpeg()
    if not ff:
        return None
    # 解码为 16k 单声道 s16le，直接管道读；限制最长 30 分钟避免超大文件占内存
    cmd = [ff, "-v", "error", "-i", src_path, "-t", "1800", "-ac", "1", "-ar", "16000",
           "-f", "s16le", "-acodec", "pcm_s16le", "-"]
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300)
        pcm = p.stdout
    except Exception:
        return None
    duration = round(len(pcm) / 2.0 / 16000.0, 3)
    # 每 0.1 秒一桶，长音频保留瞬态细节；600~4000 桶控制计算量与 JSON 体积
    buckets = max(600, min(4000, int(round(duration * 10))))
    peaks = _pcm_peaks(pcm, buckets)
    if not peaks:
        return None
    out = {"peaks": peaks, "duration": duration, "sr": 16000, "buckets": len(peaks), "v": WAVE_VERSION}
    try:
        tmp = cache + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f)
        os.replace(tmp, cache)
    except Exception:
        pass
    return out


# ---------- 说话人区分（纯 numpy 轻量声纹聚类，离线无 token）----------
def _mel_filterbank(n_fft=512, sr=16000, n_mels=24):
    import numpy as np
    def hz2mel(h): return 2595.0 * np.log10(1.0 + h / 700.0)
    def mel2hz(m): return 700.0 * (10 ** (m / 2595.0) - 1.0)
    pts = np.linspace(hz2mel(20), hz2mel(sr / 2), n_mels + 2)
    hz = mel2hz(pts)
    bins = np.floor((n_fft + 1) * hz / sr).astype(int)
    fb = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for i in range(n_mels):
        l, c, r = bins[i], bins[i + 1], bins[i + 2]
        for j in range(l, min(c, fb.shape[1])):
            if c > l: fb[i, j] = (j - l) / float(c - l)
        for j in range(c, min(r, fb.shape[1])):
            if r > c: fb[i, j] = (r - j) / float(r - c)
    return fb


def _frame_mfcc(pcm_bytes, win=1.5, hop=1.0, sr=16000):
    """逐帧提取 24 维梅尔能量 + 能量，返回 (features[N][25], times[N])。"""
    import numpy as np
    a = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
    if a.size < sr // 2:
        return [], []
    fb = _mel_filterbank()
    n_fft = 512
    n_win = int(win * sr); n_hop = int(hop * sr)
    feats, times = [], []
    for s in range(0, max(1, a.size - n_win), n_hop):
        seg = a[s:s + n_win]
        if seg.size < n_win:
            break
        energy = float(np.sqrt(np.mean(seg * seg)))
        if energy < 0.004:            # 静音帧跳过，避免把噪声聚成一类
            continue
        w = seg * np.hanning(n_win)
        spec = np.abs(np.fft.rfft(w, n=n_fft)) ** 2
        mel = np.log(np.maximum(fb @ spec, 1e-8))
        mel = (mel - mel.mean()) / (mel.std() + 1e-6)   # 归一化，消除音量影响
        feats.append(mel.tolist() + [energy])
        times.append(round(s / sr, 3))
    return feats, times


def _kmeans_1d_labels(feats, k, seed=42):
    """手写 KMeans，返回每个样本的簇标签。"""
    import numpy as np
    X = np.array(feats, dtype=np.float32)
    n = len(X)
    if n <= k:
        return list(range(n))
    rng = np.random.RandomState(seed)
    # k-means++ 初始化
    centers = [X[rng.randint(n)]]
    for _ in range(k - 1):
        d2 = np.min([((X - c) ** 2).sum(axis=1) for c in centers], axis=0)
        prob = d2 / (d2.sum() + 1e-8)
        centers.append(X[rng.choice(n, p=prob)])
    centers = np.array(centers)
    lab = np.zeros(n, dtype=int)
    for _ in range(40):
        d = ((X[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)
        new = d.argmin(axis=1)
        if np.array_equal(new, lab) and _ > 0:
            break
        lab = new
        for j in range(k):
            if (lab == j).any():
                centers[j] = X[lab == j].mean(axis=0)
    return lab.tolist()


def _pcm_to_mfcc(pcm_bytes, win=1.5, hop=1.0, sr=16000):
    """梅尔特征 + 一阶差分(delta)，增强说话人音色区分能力。返回 (feats, times)。"""
    import numpy as np
    feats, times = _frame_mfcc(pcm_bytes, win=win, hop=hop, sr=sr)
    if len(feats) < 3:
        return feats, times
    F = np.array(feats, dtype=np.float32)
    # 一阶差分：捕捉音色变化趋势，比静态梅尔更能区分不同人
    delta = np.zeros_like(F)
    delta[1:-1] = (F[2:] - F[:-2]) / 2.0
    delta[0] = F[1] - F[0]; delta[-1] = F[-1] - F[-2]
    # 拼接并降权能量维度（能量受音量影响大，不应主导说话人判断）
    combined = np.concatenate([F[:, :-1], delta[:, :-1] * 0.5], axis=1)
    return combined.tolist(), times


def _silhouette_score(feats, labels):
    """轮廓系数：衡量聚类质量，用于自动确定说话人数量。范围 [-1,1]，越高越好。"""
    import numpy as np
    X = np.array(feats, dtype=np.float32)
    labs = np.array(labels)
    k = len(set(labs.tolist()))
    if k < 2 or k >= len(X):
        return -1.0
    # 采样加速（长音频最多 300 点）
    idx = np.arange(len(X))
    if len(idx) > 300:
        idx = np.linspace(0, len(X) - 1, 300).astype(int)
    Xs, ls = X[idx], labs[idx]
    n = len(Xs)
    total = 0.0; cnt = 0
    for i in range(n):
        same = Xs[ls == ls[i]]
        if len(same) < 2:
            continue
        a = float(np.sqrt(((same - Xs[i]) ** 2).sum(axis=1)).mean())
        b = 1e9
        for c in set(ls.tolist()):
            if c == ls[i]:
                continue
            other = Xs[ls == c]
            if len(other):
                b = min(b, float(np.sqrt(((other - Xs[i]) ** 2).sum(axis=1)).mean()))
        if b < 1e9:
            total += (b - a) / max(a, b); cnt += 1
    return total / cnt if cnt else -1.0


def _smooth_labels(labels, window=7):
    """多数投票平滑标签，消除短时抖动，保留真实说话人切换。"""
    import numpy as np
    out = []
    n = len(labels)
    for i in range(n):
        lo, hi = max(0, i - window // 2), min(n, i + window // 2 + 1)
        w = labels[lo:hi]
        out.append(int(np.bincount(w).argmax()))
    return out


def diarize_audio(src_path, num_speakers=0, key=None):
    """说话人区分：自动确定人数（num_speakers=0）或按指定人数。返回 [{start,end,speaker}]。
    环境无 pyannote/torch，采用 梅尔+delta 特征 + KMeans + 轮廓系数自动定人数 + 多数投票平滑。
    这是轻量声纹聚类，非广播级 diarization；重叠语音/极短发言可能误判。"""
    auto = not num_speakers or int(num_speakers) <= 0
    k_fixed = max(1, min(6, int(num_speakers or 0)))
    cache_key = re.sub(r"[^A-Za-z0-9_-]", "", key or os.path.basename(src_path))[:110]
    cache = os.path.join(WAVE_DIR, "diar2_%s_%s.json" % (cache_key, "auto" if auto else k_fixed))
    if os.path.isfile(cache):
        try:
            with open(cache, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    ff = find_ffmpeg()
    if not ff:
        return []
    cmd = [ff, "-v", "error", "-i", src_path, "-t", "1800", "-ac", "1", "-ar", "16000",
           "-f", "s16le", "-acodec", "pcm_s16le", "-"]
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300)
        pcm = p.stdout
    except Exception:
        return []
    feats, times = _pcm_to_mfcc(pcm)
    if len(feats) < 4:
        return []
    import numpy as np
    labs = None
    # 短音频（<20 帧，约 <20 秒）声纹聚类极不可靠，直接判单人，避免单人演讲被误切
    short_audio = len(feats) < 20
    if auto and not short_audio:
        # 轮廓系数自动定人数：在 2~4 之间选最优。
        best_k, best_score = 2, -2.0
        for k in (2, 3, 4):
            if len(feats) < k * 3:
                break
            kl = _kmeans_1d_labels(feats, k, seed=42)
            sc = _silhouette_score(feats, kl)
            if sc > best_score:
                best_score, best_k = sc, k
        labs = _kmeans_1d_labels(feats, best_k, seed=42)
        # 单人判定：主导簇占比 > 90% 或 轮廓系数偏低 -> 单人
        counts0 = np.bincount(labs, minlength=best_k)
        if counts0.max() / float(len(labs)) > 0.90 or best_score < 0.12:
            labs = [0] * len(labs)
    else:
        labs = [0] * len(feats)
        if k_fixed == 1:
            labs = [0] * len(feats)
        else:
            labs = _kmeans_1d_labels(feats, k_fixed, seed=42)
    labs = _smooth_labels(labs, window=7)
    # 重新编号：按首次出现顺序连续编号，保证 SPK_00/01 稳定
    remap = {}; nextid = 0
    for lb in labs:
        if lb not in remap:
            remap[lb] = nextid; nextid += 1
    labs = [remap[lb] for lb in labs]
    # 合并连续同说话人帧为段
    segments = []
    for i, (t, lb) in enumerate(zip(times, labs)):
        sp = "SPK_%02d" % lb
        if segments and segments[-1]["speaker"] == sp and abs(t - segments[-1]["end"]) < 1.2:
            segments[-1]["end"] = t + 1.0
        else:
            segments.append({"start": t, "end": round(t + 1.0, 3), "speaker": sp})
    for s in segments:
        s["start"] = round(s["start"], 3); s["end"] = round(s["end"], 3)
    try:
        with open(cache, "w", encoding="utf-8") as f:
            json.dump(segments, f)
    except Exception:
        pass
    return segments


def speaker_at(segments, t):
    """给定时间点返回说话人标签；无匹配返回空串。"""
    for s in segments or []:
        if s["start"] - 0.15 <= t <= s["end"] + 0.15:
            return s["speaker"]
    return ""


def _ass_time(sec):
    sec = max(0.0, float(sec or 0))
    h = int(sec // 3600); m = int((sec % 3600) // 60); s = sec % 60
    return "%d:%02d:%05.2f" % (h, m, s)


def _ass_color(hexstr, default):
    """#RRGGBB -> ASS &HAABBGGRR（AA=00 不透明）。"""
    s = str(hexstr or default).lstrip("#")
    if len(s) != 6:
        s = default.lstrip("#")
    try:
        r, g, b = s[0:2], s[2:4], s[4:6]
        return "&H00" + b + g + r
    except Exception:
        return "&H00FFFFFF"


def _num_or(value, default):
    """数值回退：保留合法的 0（描边宽度 0 = 无描边），仅 None/空/非数值才用 default。
    直接写 `x or 4` 会把 0 误当成缺省，导致"描边宽度拖到 0"在导出时又变回 4px。"""
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def kara_timing(sub, style, fps=30):
    r"""卡拉OK时间语义规范（与前端 src/karaoke-timing.js 的 karaTiming 严格对拍一致）。

    这是预览与导出的单一真源：delay/hold/变色起点/停留终点/逐字压缩系数
    全部在这里计算，build_ass 与前端 drawOneTrack 都从同一套规则派生。
    任何改动都必须先跑 tests/parity/test_parity.py，确保前后端逐字段一致。

    返回 dict: start,end,span,delay,hold,sweepStart,visibleEnd,kfScale
    """
    start = _num_or(sub.get("start"), 0.0)
    raw_end = sub.get("end")
    try:
        raw_end = float(raw_end)
    except (TypeError, ValueError):
        raw_end = None
    min_len = 1.0 / fps if fps else 0.001
    end = raw_end if (raw_end is not None and raw_end > start) else start + min_len
    span = end - start

    raw_delay = sub.get("karaDelay")
    if raw_delay is None:
        raw_delay = style.get("karaokeDelay", 0)
    # 上限固定 0.001：与前端 clampDelay 一致，且保持既有导出行为不变
    delay = max(0.0, min(max(0.0, span - 0.001), _num_or(raw_delay, 0.0)))

    raw_hold = sub.get("karaHold")
    if raw_hold is None:
        raw_hold = style.get("karaokeHold", 0)
    hold = max(0.0, _num_or(raw_hold, 0.0))

    kf_scale = max(0.001, (span - delay) / span) if span > 0 else 1.0
    return {
        "start": start, "end": end, "span": span,
        "delay": delay, "hold": hold,
        "sweepStart": start + delay, "visibleEnd": end + hold,
        "kfScale": kf_scale,
    }


def _ass_escape(text):
    return str(text or "").replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", " ")


def _karaoke_body(text, words, render_word):
    r"""按原文顺序拼 \kf 逐字段；原文里的空格/标点不属于任何 syllable，作为普通字符保留。
    老逻辑只遍历 syllables，导致「哀牢叠翠 龙川江长」导出成「哀牢叠翠龙川江长」。"""
    chars = list(str(text or ""))
    out = []
    ci = 0
    for w in words or []:
        wt = str(w.get("text") or "")
        if not wt:
            continue
        # 先吐出原文中不属于逐字单元的字符（空格、标点）
        while ci < len(chars) and "".join(chars[ci:ci + len(wt)]) != wt:
            out.append(_ass_escape(chars[ci]))
            ci += 1
        if ci < len(chars) and "".join(chars[ci:ci + len(wt)]) == wt:
            out.append(render_word(w))
            ci += len(wt)
        else:
            # 逐字文本与原文对不上时仍然输出该字，避免丢字
            out.append(render_word(w))
    while ci < len(chars):
        out.append(_ass_escape(chars[ci]))
        ci += 1
    return "".join(out)


def project_canvas(project):
    """返回工程画布 (w, h)。新版读 settings.canvas，旧版回退 resolution 字符串，默认 1920x1080。"""
    s = project.get("settings") or {}
    c = s.get("canvas") or {}
    w, h = c.get("w"), c.get("h")
    if not (w and h):
        m = re.search(r"(\d+)\s*[x×]\s*(\d+)", str(s.get("resolution") or ""), re.I)
        if m:
            w, h = int(m.group(1)), int(m.group(2))
    try:
        w, h = int(w) or 1920, int(h) or 1080
    except Exception:
        w, h = 1920, 1080
    return max(320, min(7680, w)), max(320, min(7680, h))


def _fx_fill_hex(fx):
    """从 fill（字符串或 {grad:[...]}）取 ASS 主填充色；渐变取中间色近似。"""
    fill = (fx or {}).get("fill")
    if isinstance(fill, str):
        return fill
    if isinstance(fill, dict):
        g = fill.get("grad") or []
        if len(g) >= 3:
            return g[1]
        if len(g) >= 2:
            return g[0]
    return None


def _fx_anim_tags(fx, dur_ms):
    """入场动画 -> ASS override 标签片段。"""
    a = (fx or {}).get("anim") or {}
    t = a.get("type") or "none"
    d = int(a.get("dur") or 420)
    if t == "fade":
        return "{\\fad(%d,%d)}" % (d, int(d * 0.6))
    if t == "pop":
        return "{\\fscx60\\fscy60\\t(0,%d,\\fscx100\\fscy100)\\fad(120,120)}" % d
    if t == "zoom":
        return "{\\fscx78\\fscy78\\t(0,%d,\\fscx100\\fscy100)\\fad(150,120)}" % d
    if t == "bounce":
        return "{\\fscy70\\t(0,%d,\\fscy112)\\t(%d,%d,\\fscy100)\\fad(90,120)}" % (int(d*0.6), int(d*0.6), d)
    if t == "spin":
        return "{\\frz-18\\fscx70\\fscy70\\t(0,%d,\\frz0\\fscx100\\fscy100)\\fad(140,120)}" % d
    if t == "slideUp":
        return "{\\fad(220,180)}"
    if t == "blink":
        return "{\\fad(160,160)}"
    return ""


def _track_layout_tags(st, sub, pw, ph, S, dur):
    r"""把轨道级布局（锚点 \pos / 飘动 \move / 竖排 \vert / 变形 \fax/缩放）转成 ASS override 标签。
    与前端 drawOneTrack 的锚点/飘动/竖排/变形逻辑对应，保证 WYSIWYG 一致。"""
    tags = ""
    # 竖排：libass 的 \vert 在 ffmpeg 滤镜下不可靠，改用逐字 \pos 定位（见 render_subs 竖排分支）
    # 变形字体近似：斜切 \fax、拱形/波浪用纵向缩放近似
    warp = st.get("warp") or "none"
    if warp == "slant":
        tags += "\\fax(-0.22)"
    elif warp == "arch":
        tags += "\\fscy112"
    elif warp == "wave":
        tags += "\\fax(0.12)"
    # 飘动：\move(x1,y1,x2,y2,start,end)，时间用本行相对毫秒
    motion = st.get("motion")
    if isinstance(motion, dict) and motion.get("from") and motion.get("to"):
        x1, y1 = motion["from"]; x2, y2 = motion["to"]
        md = int(round(float(motion.get("dur") or dur) * 1000))
        tags += "\\move(%d,%d,%d,%d,0,%d)" % (round(x1 * pw), round(y1 * ph), round(x2 * pw), round(y2 * ph), max(1, md))
    else:
        # 锚点：归一化坐标覆盖默认对齐位置
        anchor = st.get("anchor")
        if isinstance(anchor, (list, tuple)) and len(anchor) >= 2:
            ax = int(round(float(anchor[0]) * pw + float(st.get("dx") or 0) * S))
            ay = int(round(float(anchor[1]) * ph + float(st.get("dy") or 0) * S))
            tags += "\\pos(%d,%d)" % (ax, ay)
    return tags


def _fx_dialogue_lines(sub, st, pw, ph, S, fx, body_for_layer, green=False, base_tags="", kara=False, kara_sec=None):
    r"""把一条字幕按 fx 配方展开成多层 ASS Dialogue 行。
    body_for_layer(kind) 返回该层要显示的字幕正文（含 {\kf} 卡拉OK标签）。
    KTV 走字：kara=True 时描边层与填充层都用 \kf 扫各自 \2c->\1c，
    填充与描边同步从左到右平滑变色（对应前端预览的未唱/已唱双层 clip）。
    返回 (list[str], head_style_override) —— 这里不需要改 head，靠行内 override 实现。"""
    lines = []
    start = _ass_time(sub.get("start")); end = _ass_time(sub.get("end"))
    strokes = fx.get("strokes") or []
    glow = fx.get("glow")
    shadow = fx.get("shadow")
    box = fx.get("box")
    fill = _fx_fill_hex(fx) or st.get("primary") or "#ffffff"
    a = fx.get("anim") or {}
    anim = _fx_anim_tags(fx, 0)
    align = {"bottom": 2, "center": 5, "top": 8}.get(st.get("position", "bottom"), 2)
    dur = max(0.1, float(sub.get("end") or 0) - float(sub.get("start") or 0))
    # 行级 effect 由 body_for 拼进正文（含用户手改 \pos）；此处只在无 effect 时补轨道布局标签
    eff = str(sub.get("effect") or "").strip()
    layout = _track_layout_tags(st, sub, pw, ph, S, dur)
    common = base_tags + anim + ("" if eff else ("{" + layout + "}" if layout else ""))

    def emit(tag, body, layer=0):
        lines.append("Dialogue: %d,%s,%s,Default,,0,0,0,,%s%s\n" % (layer, start, end, tag, body))

    # 气泡底：用「粗 bord 色块」贴合文字（验证过与文字同锚点），边框层先画、底色层覆盖中心
    # libass 中 \p1 drawing 定位不可靠，故不用 drawing；\blur 发光并入文字层，不产生额外层
    lidx = 0
    if box and not green:
        bg = box.get("bg") or "rgba(0,0,0,0.55)"
        m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)", str(bg))
        if m:
            r, g, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
            alpha = float(m.group(4)) if m.group(4) else 1.0
            aa = int(round((1 - alpha) * 255))
            bgc = "&H%02X%02X%02X%02X" % (aa, b, g, r)
            padw = int(round((box.get("pad") or [22, 34])[0] * S))
            bw = int(round((box.get("bw") or 0) * S))
            if box.get("border") and bw > 0:
                bc = _ass_color(box.get("border"), "ffffff")
                emit(common + "{\\bord%d\\3c%s\\c%s}" % (padw + bw, bc, bc), body_for_layer("stroke"), layer=lidx); lidx += 1
            emit(common + "{\\bord%d\\3c%s\\c%s}" % (padw, bgc, bgc), body_for_layer("stroke"), layer=lidx); lidx += 1

    # 多层描边：外->内，逐层加粗 bord；每层填充也用描边色，只有最上层显示 fill
    # KTV 走字：\kf 唱前=\2c 唱过=\1c。唱前=主色白+原描边，唱过=secondary 高亮（含描边染色）
    # 描边宽度 0 = 无描边：跳过整个描边层，避免 0 被 `or` 回退成 4px
    for s in strokes:
        sw = int(round(_num_or(s.get("w"), 0) * S))
        if sw <= 0:
            continue
        sc = _ass_color(s.get("c"), "000000")
        if kara and kara_sec:
            stroke_tag = "{\\bord%d\\2c%s\\1c%s}" % (max(0, sw), sc, kara_sec)
        else:
            stroke_tag = "{\\bord%d\\3c%s\\c%s}" % (max(0, sw), sc, sc)
        emit(common + stroke_tag, body_for_layer("stroke"), layer=lidx); lidx += 1

    # 文字本体：fill + 最内层描边 + 阴影 + 发光(\blur) + 动画
    inner_w = int(round(_num_or(strokes[-1].get("w"), 0) * S)) if strokes else int(round(_num_or(st.get("outlineWidth"), 3) * S))
    inner_c = _ass_color(strokes[-1].get("c"), "000000") if strokes else _ass_color(st.get("outline"), "000000")
    fc = _ass_color(fill, "ffffff")
    shw = int(round((shadow.get("x") or 0) * S)) if shadow else 0
    blur = int(round((glow.get("blur") or 0) * S * 0.35)) if glow and not green else 0
    if kara and kara_sec:
        # 填充层 \2c=唱前(主色白) \1c=唱过(secondary 高亮)，\kf 平滑扫
        tag = common + "{\\bord%d\\3c%s\\2c%s\\1c%s\\shad%d\\blur%d}" % (inner_w, inner_c, fc, kara_sec, shw, blur)
    else:
        tag = common + "{\\bord%d\\3c%s\\c%s\\shad%d\\blur%d}" % (inner_w, inner_c, fc, shw, blur)
    if green:
        tag = common + "{\\bord%d\\3c&H000000&\\c&H0044FFFF\\shad0}" % max(2, inner_w)
    emit(tag, body_for_layer("fill"), layer=lidx)
    return lines


def _match_track_filter(s, flt):
    """轨道筛选：{speaker:'SPK_00'} / {all:true} / {role:'...'}。"""
    if not isinstance(flt, dict):
        return False
    if flt.get("all"):
        return True
    if flt.get("speaker"):
        return (s.get("speaker") or "") == flt["speaker"]
    if flt.get("role"):
        return (s.get("role") or "") == flt["role"]
    return False


DEFAULT_CARD = {
    "enabled": False, "text": "", "duration": 3, "fontSize": 64,
    "color": "#ffffff", "position": "center", "fade": 0.5,
    # 行业惯例片头/片尾卡字段（缺省值即旧工程行为，向后兼容）
    "subtitle": "", "subFontSize": 34, "subColor": "#d8dee9",
    "fontFamily": "", "bold": True, "italic": False, "letterSpacing": 0,
    "alignH": "center", "outlineWidth": None, "outlineColor": None, "shadow": 0,
    "anim": "fade", "bgColor": "", "bgOpacity": 0.55,
}


def card_duration(project):
    """工程总时长：优先 duration，否则取字幕最大出点。与前端 card-timing.js 一致。"""
    d = _num_or(project.get("duration"), 0)
    if d and d > 0:
        return d
    end = 0.0
    for s in (project.get("subtitles") or []):
        try:
            e = float(s.get("end") or 0)
            if e > end:
                end = e
        except (TypeError, ValueError):
            continue
    return end


def card_window(project, which):
    """片头/片尾窗口，返回 (card, start, end, visible)。与前端 card-timing.js 对拍。"""
    raw = project.get("intro") if which == "intro" else project.get("outro")
    card = dict(DEFAULT_CARD)
    if isinstance(raw, dict):
        card.update(raw)
    total = card_duration(project)
    dur = max(0.1, _num_or(card.get("duration"), 3))
    start = 0.0 if which == "intro" else max(0.0, total - dur)
    end = min(dur, total or dur) if which == "intro" else total
    text = str(card.get("text") or "").strip()
    visible = bool(card.get("enabled")) and bool(text) and end > start
    return card, start, end, visible


def card_dialogue(project, which, pw, ph, green=False):
    """生成片头/片尾 ASS Dialogue：主/副标题分层、独立字体字形、水平+垂直对齐、
    描边阴影、入场动画、背景遮罩。与前端 drawCard 对齐；返回可能含背景+文字两行。"""
    card, start, end, visible = card_window(project, which)
    if not visible:
        return ""
    lines = [x for x in re.split(r"\r?\n", str(card.get("text") or "")) if x.strip()]
    if not lines:
        return ""
    S = min(pw, ph) / 1080.0
    st = project.get("style") or {}
    fs = int(round(max(8, _num_or(card.get("fontSize"), 64)) * S))
    ow = int(round(_num_or(card.get("outlineWidth"), _num_or(st.get("outlineWidth"), 3)) * S))
    outline = _ass_color(card.get("outlineColor") or st.get("outline"), "000000")
    shadow = max(0, int(round(_num_or(card.get("shadow"), 0) * S)))
    color = "&H0044FFFF" if green else _ass_color(card.get("color"), "ffffff")
    font = normalize_font(card.get("fontFamily") or st.get("fontFamily"), "")
    bold = "\\b1" if card.get("bold", True) else "\\b0"
    italic = "\\i1" if card.get("italic") else "\\i0"
    fsp = int(round(_num_or(card.get("letterSpacing"), 0) * S))
    posv = str(card.get("position") or "center")
    posh = str(card.get("alignH") or "center")
    # ASS \an 是九宫格：top=7/8/9，center=4/5/6，bottom=1/2/3；列=左/中/右
    an = {"top": 7, "center": 4, "bottom": 1}.get(posv, 4) + {"left": 0, "center": 1, "right": 2}.get(posh, 1)
    xf = {"left": 0.08, "center": 0.5, "right": 0.92}.get(posh, 0.5)
    yf = {"top": 0.22, "center": 0.5, "bottom": 0.8}.get(posv, 0.5)
    px, py = round(pw * xf), round(ph * yf)
    fade = max(0.0, _num_or(card.get("fade"), 0))
    fadms = int(round(fade * 1000))
    fad = "\\fad(%d,%d)" % (fadms, fadms) if fade > 0 else ""
    anim = str(card.get("anim") or "fade")
    animtag = ""
    if anim == "zoom" and fadms > 0:
        animtag = "\\fscx72\\fscy72\\t(0,%d,\\fscx100\\fscy100)" % fadms
    elif anim == "slide" and fadms > 0:
        off = int(round(ph * 0.06))
        animtag = "\\move(%d,%d,%d,%d,0,%d)" % (px, py + off, px, py, fadms)
    # 单一外层花括号，禁止嵌套（libass 不解析 {\fad(...)} 这种嵌套）
    tags = ["\\an%d" % an, "\\pos(%d,%d)" % (px, py), "\\fs%d" % fs]
    if font:
        tags.append("\\fn%s" % font)
    tags += [bold, italic]
    if fsp:
        tags.append("\\fsp%d" % fsp)
    tags += ["\\bord%d" % ow, "\\3c%s" % outline, "\\shad%d" % shadow, "\\1c%s" % color]
    if fad:
        tags.append(fad)
    if animtag:
        tags.append(animtag)
    lead = "{" + "".join(tags) + "}"
    body = "\\N".join(_ass_escape(x) for x in lines)
    # 副标题：主文字后换行，行内 override 切小字/副色（可多行）
    sub = str(card.get("subtitle") or "").strip()
    if sub:
        sfs = int(round(max(8, _num_or(card.get("subFontSize"), 34)) * S))
        scolor = "&H0044FFFF" if green else _ass_color(card.get("subColor"), "d8dee9")
        sublines = "\\N".join(_ass_escape(x) for x in re.split(r"\r?\n", sub) if x.strip())
        body += "\\N{\\fs%d\\1c%s}%s" % (sfs, scolor, sublines)
    out = "Dialogue: 0,%s,%s,Default,,0,0,0,,%s%s\n" % (_ass_time(start), _ass_time(end), lead, body)
    # 背景遮罩：先画全屏矩形 Drawing，再叠文字；绿幕导出跳过（避免盖住抠像底）
    bg = str(card.get("bgColor") or "").strip()
    if bg and not green:
        op = _num_or(card.get("bgOpacity"), 0.55)
        alpha = int(round((1 - max(0.0, min(1.0, op))) * 255))
        bgtags = ["\\p1", "\\1c%s" % _ass_color(bg, "000000"), "\\alpha&H%02X&" % alpha]
        if fad:
            bgtags.append(fad)
        out = ("Dialogue: 0,%s,%s,Default,,0,0,0,,{%s}m 0 0 l %d 0 l %d %d l 0 %d\n"
               % (_ass_time(start), _ass_time(end), "".join(bgtags), pw, pw, ph, ph)) + out
    return out


def build_ass(project, green=False):
    """把工程字幕生成 ASS 文件，返回路径。green=True 时用高对比亮黄字便于抠像。"""
    st = project.get("style") or {}
    pw, ph = project_canvas(project)
    S = min(pw, ph) / 1080.0
    primary = _ass_color(st.get("primary"), "ffffff")
    secondary = _ass_color(st.get("secondary"), "35c8ff")
    outline = _ass_color(st.get("outline"), "000000")
    if green:
        primary = "&H0044FFFF"   # BGR 顺序 -> 亮黄，绿幕上对比最强
        secondary = "&H0000FFFF"
    fs = int(round((int(st.get("fontSize") or 54)) * S))
    ow = int(round(_num_or(st.get("outlineWidth"), 3) * S))
    font = normalize_font(st.get("fontFamily"))  # 规范化：通用族名映射 + 复合串取首段，保证 libass 解析正确
    bold = -1 if str(st.get("fontWeight", "bold")) in ("bold", "700", "-1") else 0
    italic = -1 if st.get("italic") else 0
    # 位置/对齐：position = bottom|center|top，alignH = left|center|right（排版模板写入）
    # ASS 对齐码：底 1/2/3，中 4/5/6，顶 7/8/9（左/中/右）
    _vpos = {"bottom": 0, "center": 1, "top": 2}.get(st.get("position", "bottom"), 0)
    _hpos = {"left": 0, "center": 1, "right": 2}.get(st.get("alignH", "center"), 1)
    align = _vpos * 3 + _hpos + 1
    spacing = int(round((int(st.get("spacing") or 0)) * S))
    scale = int(st.get("scale") or 100)
    shadow = int(round((int(st.get("shadow") or 0)) * S))
    head = (
        "[Script Info]\nScriptType: v4.00+\nPlayResX: %d\nPlayResY: %d\n" % (pw, ph) +
        "WrapStyle: 2\nScaledBorderAndShadow: yes\nYCbCr Matrix: TV.709\n\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Default,%s,%d,%s,%s,%s,&H80000000,%d,%d,0,0,%d,%d,%d,0,1,%d,%d,%d,60,60,60,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        % (font, fs, primary, secondary, outline, bold, italic, scale, scale, spacing, ow, shadow, align)
    )
    lines = []

    def render_subs(subs, rst, excluded=None, layer_base=0):
        """按轨道 style 渲染一组字幕。rst 为该轨最终 style（全局+覆盖）。"""
        fx_recipe = rst.get("fx") if isinstance(rst.get("fx"), dict) else None
        # 轨道级字号/对齐/字体覆盖：生成行首 override 块
        # 字体优先级：花字配方 > 轨道 style > 全局 style，均规范化后输出 \fn
        # （预览侧 trackStyle 会合并 track.fontFamily、花字用 fx.fontFamily，导出必须同步）
        rfont = normalize_font((fx_recipe or {}).get("fontFamily") or rst.get("fontFamily") or st.get("fontFamily"))
        rfs = int(round((int(rst.get("fontSize") or st.get("fontSize") or 54)) * S))
        rv = {"bottom": 0, "center": 1, "top": 2}.get(rst.get("position", st.get("position", "bottom")), 0)
        rh = {"left": 0, "center": 1, "right": 2}.get(rst.get("alignH", st.get("alignH", "center")), 1)
        ralign = rv * 3 + rh + 1
        style_override = "{\\fn%s\\fs%d\\an%d}" % (rfont, rfs, ralign)
        for idx, sub in enumerate(subs or []):
            if excluded is not None and idx in excluded:
                continue
            # 变色时机：统一走 kara_timing() 规范（与前端 src/karaoke-timing.js 对拍锁定）
            _eff_style = dict(st); _eff_style.update(rst.get("karaokeDelay") is not None and {"karaokeDelay": rst["karaokeDelay"]} or {})
            _eff_style.update(rst.get("karaokeHold") is not None and {"karaokeHold": rst["karaokeHold"]} or {})
            kt = kara_timing(sub, _eff_style)
            raw_start = kt["start"]
            raw_end = kt["end"]
            span = kt["span"]
            delay = kt["delay"]
            hold = kt["hold"]
            start = _ass_time(raw_start)
            kstart = _ass_time(kt["sweepStart"])
            end = _ass_time(raw_end)
            vend = _ass_time(kt["visibleEnd"])
            kf_scale = kt["kfScale"]
            words = sub.get("syllables") or [{"text": sub.get("text", ""), "start": sub.get("start"), "end": sub.get("end")}]
            ov = str(sub.get("effect") or "").strip()
            # 行级画布编辑框：归一化 box -> ASS \pos + \fs，与前端预览一致
            boxov = ""
            bx = sub.get("box")
            if isinstance(bx, dict) and bx:
                bfs = int(round(rfs * float(bx.get("scale") or 1)))
                boxov = "\\pos(%d,%d)\\fs%d\\an5" % (
                    round(float(bx.get("x", 0.5)) * pw), round(float(bx.get("y", 0.5)) * ph), max(1, bfs))
            ov = ov if (ov.startswith("{") and ov.endswith("}")) else ("{" + ov + "}" if ov else "")
            if boxov:
                ov = ov[:-1] + boxov + "}" if ov else "{" + boxov + "}"
            kara = (fx_recipe.get("karaoke") if fx_recipe else rst.get("kind") == "karaoke") and not green
            # 每轨字号/对齐用行首 override 覆盖 head 的默认 Style
            lead = style_override

            # 竖排：libass 不支持 \vert，改为逐字 \pos 定位（字自上而下，多列自右向左）
            if str(rst.get("direction", "h")) == "v":
                chars = list(sub.get("text") or "")
                anchor = rst.get("anchor") or [0.85, 0.5]
                cx = float(anchor[0]) * pw
                cy = float(anchor[1]) * ph
                step = rfs * 1.06
                per_col = 16
                cols = max(1, (len(chars) + per_col - 1) // per_col)
                colw = rfs * 1.25
                fillv = _fx_fill_hex(fx_recipe) if fx_recipe else None
                fillv = rst.get("color") or fillv or ("&H0044FFFF" if green else "ffffff")
                fcv = _ass_color(fillv, "ffffff")
                _vstroke = (fx_recipe or {}).get("strokes", [{}])[0] if (fx_recipe or {}).get("strokes") else None
                ocv = _ass_color(_vstroke.get("c") if _vstroke else rst.get("outline"), "000000")
                owv = int(round(_num_or((_vstroke.get("w") if _vstroke else rst.get("outlineWidth")), 3) * S))
                for ci in range(cols):
                    colx = cx + (cols - 1 - ci) * colw
                    for ri in range(per_col):
                        ii = ci * per_col + ri
                        if ii >= len(chars): break
                        ch = chars[ii]
                        yy = cy - (per_col - 1) * step / 2 + ri * step
                        yy = max(rfs, min(ph - rfs, yy))
                        tag = "{\\fn%s\\fs%d\\an5\\pos(%d,%d)\\bord%d\\3c%s\\c%s}" % (rfont, rfs, int(colx), int(yy), owv, ocv, fcv)
                        lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s%s\n" % (start, vend, tag, _ass_escape(ch)))
                continue

            # KTV 走字唱前色：花字配方优先，其次轨道/全局 secondary
            sec_hex = ((fx_recipe or {}).get("secondary") or rst.get("secondary") or st.get("secondary") or "35c8ff")
            kara_sec = _ass_color(sec_hex, "35c8ff")
            fx2 = dict(fx_recipe) if fx_recipe else None
            if fx2 and rst.get("color"):
                fx2["fill"] = rst["color"]

            def body_for(kind, kara_on=True, scale=1.0):
                # 填充层与描边层都用 \kf，保证填充+描边同步平滑扫光；scale 把字时长压进变色窗口
                if kara_on and kara and kind in ("fill", "stroke"):
                    def _render_word(w):
                        wd = max(0.001, (float(w.get("end") or 0) - float(w.get("start") or 0)))
                        dur = max(1, int(round(wd * 100 * scale)))
                        return "{\\kf%d}%s" % (dur, _ass_escape(w.get("text")))
                    return ov + _karaoke_body(sub.get("text", ""), words, _render_word)
                return ov + _ass_escape(sub.get("text", ""))

            # 延迟期间：先出白字（无扫色标签），从行首持续到变色起点
            if delay > 0:
                pre = dict(sub)
                pre["start"] = raw_start
                pre["end"] = raw_start + delay
                if fx2 and not green:
                    lines.extend(_fx_dialogue_lines(pre, rst, pw, ph, S, fx2,
                        lambda kind: body_for(kind, False, 1.0), green=False, base_tags=lead,
                        kara=False, kara_sec=None))
                else:
                    lay_pre = _track_layout_tags(rst, pre, pw, ph, S, delay)
                    lay_pre_block = ("{" + lay_pre + "}") if (lay_pre and not ov) else ""
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n" % (
                        start, kstart, lead + lay_pre_block + ov + _ass_escape(sub.get("text", ""))))

            # 扫色段：从变色起点到行末（行末扫完），之后按 hold 延长显示
            kara_sub = dict(sub)
            kara_sub["start"] = raw_start + delay
            kara_sub["end"] = raw_end + hold
            if fx2 and not green:
                lines.extend(_fx_dialogue_lines(kara_sub, rst, pw, ph, S, fx2,
                    lambda kind: body_for(kind, True, kf_scale), green=False, base_tags=lead,
                    kara=kara, kara_sec=kara_sec))
            else:
                lay = _track_layout_tags(rst, kara_sub, pw, ph, S, span - delay)
                lay_block = ("{" + lay + "}") if (lay and not ov) else ""
                if kara:
                    # 非花字也走 KTV 双层：\kf 唱前=\2c 唱过=\1c。唱前=主色白+原描边，唱过=secondary 高亮
                    oc = _ass_color(rst.get("outline"), "000000")
                    fc = _ass_color(rst.get("color") or st.get("primary"), "ffffff")
                    _ow_src = rst.get("outlineWidth") if rst.get("outlineWidth") is not None else st.get("outlineWidth")
                    ow = int(round(_num_or(_ow_src, 3) * S))
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s{\\bord%d\\2c%s\\1c%s}%s\n" % (
                        kstart, vend, lead + lay_block, ow, oc, kara_sec, body_for("stroke", True, kf_scale)))
                    lines.append("Dialogue: 1,%s,%s,Default,,0,0,0,,%s{\\bord%d\\3c%s\\2c%s\\1c%s}%s\n" % (
                        kstart, vend, lead + lay_block, ow, oc, fc, kara_sec, body_for("fill", True, kf_scale)))
                else:
                    body = lead + lay_block + (ov + _ass_escape(sub.get("text", "")))
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n" % (kstart, vend, body))

        return len(lines)

    # 多轨：主轨 + 额外轨。未开启 multiTrack 时仅主轨，行为与旧版一致。
    # 未打点行（时间为空）在预览与时间轴都不显示，导出同样跳过，避免 0 时刻垃圾行。
    def _punched(s):
        a, b = s.get("start"), s.get("end")
        try:
            return a is not None and b is not None and float(b) > float(a)
        except (TypeError, ValueError):
            return False
    main_subs = [s for s in (project.get("subtitles") or []) if _punched(s)]
    excluded = set()
    if project.get("multiTrack"):
        for tr in (project.get("tracks") or []):
            if not tr or tr.get("enabled") is False:
                continue
            flt = tr.get("filter")
            if flt and not tr.get("subs"):
                # 纯筛选轨：标记主轨对应项，避免主轨重复渲染
                for i, s in enumerate(main_subs):
                    if _match_track_filter(s, flt):
                        excluded.add(i)
    render_subs(main_subs, st, excluded if project.get("multiTrack") else None)
    if project.get("multiTrack"):
        for tr in (project.get("tracks") or []):
            if not tr or tr.get("enabled") is False:
                continue
            rst = dict(st); rst.update(tr.get("style") or {})
            own = [s for s in (tr.get("subs") or []) if _punched(s)]
            flt = tr.get("filter")
            if flt:
                for s in main_subs:
                    if _match_track_filter(s, flt):
                        own.append(s)
            own.sort(key=lambda x: float(x.get("start") or 0))
            render_subs(own, rst)
    # 片头/片尾卡片（仅卡拉OK模式），与字幕走同一份 ASS，保证视频烧录一致
    # mode 归一化与前端 modeOf 一致：media/live 之外都视为 karaoke（兼容老工程的 presetId）
    if str(project.get("mode") or "karaoke") not in ("media", "live"):
        lines.append(card_dialogue(project, "intro", pw, ph, green=green))
        lines.append(card_dialogue(project, "outro", pw, ph, green=green))
    path = os.path.join(TMP_DIR, uuid.uuid4().hex + ".ass")
    with open(path, "w", encoding="utf-8-sig") as f:
        f.write(head + "".join(lines))
    return path


# ---------- 视频渲染核心（供同步与异步任务复用）----------
# 后端格式引擎的 ASS 导出复用 build_ass，保证字幕导出与视频烧录走同一套时间语义。
format_engine.ASS_RENDERER = build_ass

TRANSPARENT_MODES = ("transparent_mov",)

# 纯色背景 MP4：预览底色预设键或任意 #RRGGBB -> ffmpeg color 字面量（与前端 previewBgColor 一致）
SOLID_BG_COLORS = {"black": "black", "green": "0x00B40A", "red": "0xD32F2F"}


def solid_bg_color(bg, project=None):
    """解析请求的底色；未指定时回退到工程 settings.previewBg，再回退黑色。

    同时接受预设键 black/green/red 与任意 #RRGGBB 自定义色，非法值不生效。
    """
    def _norm(val):
        s = str(val or "").strip()
        if s.lower() in SOLID_BG_COLORS:
            return SOLID_BG_COLORS[s.lower()]
        if re.fullmatch(r"#[0-9A-Fa-f]{6}", s):
            return "0x" + s[1:].upper()
        return None

    c = _norm(bg)
    if c:
        return c
    if project:
        c = _norm((project.get("settings") or {}).get("previewBg"))
        if c:
            return c
    return SOLID_BG_COLORS["black"]


# 导出文件名：磁盘上仍用 uuid 保证安全/不覆盖，但下载时给「项目名 字幕文件…」的可读名。
# 模式后缀让多种导出物一眼可区分；中文/空格经 download 属性交给浏览器，不走 URL 白名单。
def export_display_name(project, mode):
    raw = str((project or {}).get("name") or "字幕工程")
    raw = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", raw)
    raw = re.sub(r"\s+", " ", raw).strip(" .")
    raw = raw[:60] or "字幕工程"
    suffix = {
        "burn": "字幕文件.mp4",
        "solid": "字幕文件（纯色背景）.mp4",
        "transparent_mov": "字幕文件（透明层）.mov",
        "green": "字幕文件（绿幕）.mp4",
    }.get(mode, "字幕文件.mp4")
    return raw + " " + suffix


def render_video_core(project, mode, on_progress=None, bg=None):
    """渲染视频，返回 dict(name,size,url)。mode: burn|green|solid|transparent_mov。"""
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("未找到 ffmpeg，无法渲染视频")
    ass = None
    try:
        if on_progress: on_progress(10, "生成字幕轨道…")
        ass = build_ass(project, green=(mode == "green"))
        if mode == "transparent_mov":
            out_name = uuid.uuid4().hex[:12] + "_alpha.mov"
        elif mode == "solid":
            out_name = uuid.uuid4().hex[:12] + "_solid.mp4"
        else:
            out_name = uuid.uuid4().hex[:12] + ("_green" if mode == "green" else "_burn") + ".mp4"
        out = os.path.join(EXPORT_DIR, out_name)
        def _res():
            """统一返回结构：同步/异步导出共用，字体警告也在异步路径保留。"""
            _missing = check_project_fonts(project)
            return {"ok": True, "mode": mode, "name": out_name,
                    "downloadName": export_display_name(project, mode),
                    "size": os.path.getsize(out),
                    "url": "/api/export/download?file=" + out_name,
                    "fontWarning": ("以下字体本机未安装，烧录时 libass 会回退到系统默认字体：" + "、".join(_missing)) if _missing else None}
        dur = max(1.0, float(project.get("duration") or 0) or 0)
        media_name = (project.get("media") or {}).get("fileName") or (project.get("media") or {}).get("name") or ""
        media_id = (project.get("media") or {}).get("mediaId") or ""
        src = ""
        if media_id and os.path.isfile(os.path.join(MEDIA_DIR, media_id)):
            src = os.path.join(MEDIA_DIR, media_id)
        elif media_name:
            cand = os.path.join(MEDIA_DIR, re.sub(r"[^A-Za-z0-9._-]", "_", media_name))
            if os.path.isfile(cand):
                src = cand
            else:
                for fn in os.listdir(MEDIA_DIR):
                    if fn.endswith(media_name) or media_name in fn:
                        src = os.path.join(MEDIA_DIR, fn); break
        ass_arg = os.path.basename(ass)
        pw, ph = project_canvas(project)
        fps = (project.get("settings") or {}).get("fps") or 30
        # 源视频按画布等比缩放并补边，保证烧录结果与预览/WYSIWYG 的画布一致
        fit = "scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2," % (pw, ph, pw, ph)
        vf = fit + "ass=" + ass_arg + ass_font_opt()
        _bg = solid_bg_color(bg, project) if mode == "solid" else ("0x00FF00" if mode == "green" else "black")
        color_src = "color=c=%s:s=%dx%d:r=%s" % (_bg, pw, ph, fps)
        if on_progress: on_progress(25, "ffmpeg 正在编码…")
        # 真透明字幕层：黑底渲染字幕（保留走字/描边），再用 colorkey 把纯黑抠成 alpha=0。
        # 不用绿幕、不接原声（叠加层带原声会与底片重复）；libass 在透明底上不画字，故走抠黑底路线。
        if mode in TRANSPARENT_MODES:
            key = "colorkey=black:similarity=0.01:blend=0"
            alpha_vf = "ass=" + ass_arg + ass_font_opt() + ",format=rgba," + key
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur),
                   "-vf", alpha_vf + ",format=yuva444p10le",
                   "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", out]
            r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, cwd=TMP_DIR)
            if r.returncode != 0 or not os.path.isfile(out):
                raise RuntimeError("ffmpeg 渲染失败：" + r.stderr.decode("utf-8", "ignore")[-400:])
            if on_progress: on_progress(100, "完成")
            return _res()
        # 图片链（烧录）：under=片头/片尾装饰图，over=普通贴纸；全部带 enable 时间窗
        under_chain, over_chain, sticker_inputs = _build_sticker_chain(project, pw, ph, 0, for_frame=False)
        sticker_chain = under_chain or over_chain
        vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18" if mode == "green" else "20",
                  "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
        if mode == "solid":
            # 纯色背景 MP4：选定底色 + 正常走字字幕（build_ass green=False），
            # 工程挂了音频/视频素材时混入原声（音频走第 2 路输入）。
            # 纯色底压缩率极高，用 ultrafast 大幅提速（本机 CPU 编码 veryfast 1080p 会 10 分钟超时）。
            # color 源已是精确画布尺寸，无需 scale/pad（那是逐帧 1080p 缩放，是超时主因）
            solid_vf = "ass=" + ass_arg + ass_font_opt()
            solid_vcodec = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
                            "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)]
            if src:
                cmd += ["-i", src]
            if sticker_chain:
                fc = _compose_filter("[0:v]" + ("null," if under_chain else ""),
                                     under_chain, over_chain, solid_vf)
                cmd += sticker_inputs + ["-filter_complex", fc, "-map", "[base]"]
                if src:
                    cmd += ["-map", "1:a?", "-shortest", "-c:a", "aac"]
            else:
                cmd += ["-vf", solid_vf, "-map", "0:v"]
                if src:
                    # -shortest 关键：否则 color 源到时后会傻等音频流跑完整段，逐帧同步导致卡死超时
                    cmd += ["-map", "1:a?", "-shortest", "-c:a", "aac"]
            cmd += solid_vcodec + [out]
        elif sticker_chain:
            fc = _compose_filter("[0:v]" + fit, under_chain, over_chain,
                                 "ass=" + ass_arg + ass_font_opt())
            if mode == "green":
                cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]"] + vcodec + [out]
            elif src:
                cmd = [ff, "-y", "-i", src] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-map", "0:a?"] + vcodec + ["-c:a", "aac", out]
            else:
                cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]"] + vcodec + [out]
        elif mode == "green":
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src,
                   "-t", str(dur), "-vf", vf] + vcodec + [out]
        elif src:
            cmd = [ff, "-y", "-i", src, "-vf", vf] + vcodec + ["-c:a", "aac", out]
        else:
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src,
                   "-t", str(dur), "-vf", vf] + vcodec + [out]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, cwd=TMP_DIR)
        if r.returncode != 0 or not os.path.isfile(out):
            raise RuntimeError("ffmpeg 渲染失败：" + r.stderr.decode("utf-8", "ignore")[-400:])
        if on_progress: on_progress(100, "完成")
        return _res()
    finally:
        if ass:
            try: os.remove(ass)
            except Exception: pass


def _card_art_items(project):
    """片头/片尾模板装饰图 -> 贴纸项，绑定到卡片真实时间窗，走 under 层（在文字之下）。"""
    if str(project.get("mode") or "karaoke") in ("media", "live"):
        return []
    out = []
    for which in ("intro", "outro"):
        card, start, end, visible = card_window(project, which)
        mid = str(card.get("image") or "")
        if not mid or not visible:
            continue
        out.append({
            "_layer": "under",
            "mediaId": mid,
            "start": start, "end": end,
            "x": _num_or(card.get("imageX"), 0.5),
            "y": _num_or(card.get("imageY"), 0.5),
            "w": _num_or(card.get("imageW"), 1) or 1,
            "h": _num_or(card.get("imageH"), 1) or 1,
            "opacity": _num_or(card.get("imageOpacity"), 0.9),
        })
    return out


def _sticker_inputs(project):
    """返回图片输入项 [(stk, path)]，含普通贴纸（over 层）与片头/片尾装饰图（under 层）。"""
    out = []
    for stk in list(project.get("stickers") or []) + _card_art_items(project):
        if not isinstance(stk, dict) or stk.get("enabled") is False:
            continue
        mid = str(stk.get("mediaId") or "")
        if not mid:
            continue
        p = os.path.join(MEDIA_DIR, mid)
        if os.path.isfile(p) and re.search(r"\.(png|jpe?g|webp|gif|bmp)$", p, re.I):
            out.append((stk, p))
    return out


def _sticker_visible(stk, t):
    """贴纸在时间 t 是否可见。"""
    start = float(stk.get("start") or 0); end = float(stk.get("end") or 0)
    return start <= t <= (end if end > 0 else 1e9)


def _sticker_filter(stk, inp_idx, pw, ph, enable, in_label="base", out_label="base"):
    """构造单个贴纸的 scale + overlay 滤镜串。inp_idx 为输入流编号，enable 为可见条件串。"""
    x = float(stk.get("x", 0.5)); y = float(stk.get("y", 0.5))
    w = float(stk.get("w", 0.2) or 0.2); h = float(stk.get("h", 0) or 0)
    fw = max(2, int(round(w * pw)))
    scale = "scale=%d:%d" % (fw, -2) if not h else "scale=%d:%d" % (fw, max(2, int(round(h * ph))))
    # 估算缩放后高度用于居中
    fh = max(2, int(round(h * ph))) if h else fw
    px = int(round(x * pw - fw / 2)); py = int(round(y * ph - fh / 2))
    px = max(0, min(pw - fw, px)); py = max(0, min(ph - fh, py))
    op = float(stk.get("opacity", 1))
    alpha = "" if op >= 0.999 else ",format=rgba,colorchannelmixer=rr=1:gg=1:bb=1:aa=%.3f" % op
    # overlay 的 x/y 用偶数（yuv420p 要求）
    px -= px % 2; py -= py % 2
    return "[%d:v]%s%s[o%d];[%s][o%d]overlay=%d:%d%s[%s]" % (
        inp_idx, scale, alpha, inp_idx, in_label, inp_idx, px, py,
        (":" + enable) if enable else "", out_label)


def _build_sticker_chain(project, pw, ph, base_in=0, t=None, for_frame=False, under_base="vfit"):
    """返回 (under_chain, over_chain, 输入参数列表)。base_in 为主输入编号。
    under 层（片头/片尾装饰图）在 ASS 文字之前叠加，over 层（普通贴纸）在文字之后。
    单帧预览(for_frame=True)：只叠加时间 t 可见的项、无 enable；烧录：全部带 enable。"""
    inputs = []   # ['-loop','1','-i',path, ...] 片段
    idx = base_in + 1
    under, over = "", ""
    for stk, path in _sticker_inputs(project):
        if for_frame and not _sticker_visible(stk, t or 0):
            continue
        enable = "" if for_frame else "enable='between(t,%g,%g)'" % (
            float(stk.get("start") or 0), float(stk.get("end") or 1e9))
        flt = _sticker_filter(stk, idx, pw, ph, enable,
                              under_base if stk.get("_layer") == "under" else "base", "base")
        if stk.get("_layer") == "under":
            under += flt
        else:
            over += flt
        inputs += ["-loop", "1", "-i", path]
        idx += 1
    return under, over, inputs


def _compose_filter(base_pre, under_chain, over_chain, ass_vf):
    """拼接滤镜图：under（片头/片尾装饰图）在 ASS 文字前，over（普通贴纸）在文字后。
    base_pre 无 under 时保留原 fit 尾逗号；有 under 时由调用方去掉尾逗号接 [vfit]。"""
    if under_chain:
        fc = base_pre.rstrip(",") + "[vfit];" + under_chain + ";[base]" + ass_vf + "[base]"
    else:
        fc = base_pre + ass_vf + "[base]"
    return fc + (";" + over_chain if over_chain else "")


def render_preview_frame(project, t, with_video=False):
    """WYSIWYG 校验：用 ffmpeg/libass 渲染指定时间点的单帧 PNG，所见即最终烧录效果。
    返回 png 绝对路径。with_video=True 时叠加真实视频帧，否则黑底。"""
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("未找到 ffmpeg")
    ass = None
    try:
        ass = build_ass(project, green=False)
        ass_arg = os.path.basename(ass)
        pw, ph = project_canvas(project)
        fit = "scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2," % (pw, ph, pw, ph)
        vf = fit + "ass=" + ass_arg + ass_font_opt()
        out = os.path.join(EXPORT_DIR, "frame_%s.png" % uuid.uuid4().hex[:12])
        media_id = (project.get("media") or {}).get("mediaId") or ""
        src = os.path.join(MEDIA_DIR, media_id) if media_id and os.path.isfile(os.path.join(MEDIA_DIR, media_id)) else ""
        seek = "%.3f" % max(0.0, float(t or 0))
        # 贴纸：单帧只叠加该时刻可见的；用 filter_complex 把它们 scale+overlay 到字幕帧上
        under_chain, over_chain, sticker_inputs = _build_sticker_chain(project, pw, ph, 0, t=float(t or 0), for_frame=True)
        sticker_chain = under_chain or over_chain
        if sticker_chain:
            fc = _compose_filter("[0:v]" + fit, under_chain, over_chain,
                                 "ass=" + ass_arg + ass_font_opt())
            if with_video and src:
                cmd = [ff, "-y", "-ss", seek, "-i", src] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-frames:v", "1", out]
            else:
                cmd = [ff, "-y", "-f", "lavfi", "-i", "color=c=black:s=%dx%d:r=30" % (pw, ph)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-frames:v", "1", out]
        elif with_video and src:
            cmd = [ff, "-y", "-ss", seek, "-i", src, "-frames:v", "1", "-vf", vf, out]
        else:
            cmd = [ff, "-y", "-f", "lavfi", "-i", "color=c=black:s=%dx%d:r=30" % (pw, ph),
                   "-ss", seek, "-frames:v", "1", "-vf", vf, out]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, cwd=TMP_DIR)
        if r.returncode != 0 or not os.path.isfile(out):
            raise RuntimeError("帧渲染失败：" + r.stderr.decode("utf-8", "ignore")[-300:])
        return out
    finally:
        if ass:
            try: os.remove(ass)
            except Exception: pass


# ---------- 实时直播字幕：双协议（HTTP API + WebSocket）----------
# 浏览器/麦克风用 WebSocket 推 16kHz PCM16，服务端用同一个 faster-whisper 模型做
# 滚动窗口识别，partial/final 字幕实时广播给 OBS 透明浏览器源。
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
CJK_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
SENT_END_RE = re.compile(r"[。！？!?；;…]+$")


def _safe_live_id(sid):
    s = re.sub(r"[^A-Za-z0-9_-]", "", str(sid or ""))[:80]
    return s or None


def _pcm_to_wav(pcm, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def _join_words(words):
    vals = [str(w.get("text") or "").strip() for w in (words or [])]
    vals = [v for v in vals if v]
    if not vals:
        return ""
    sep = "" if any(CJK_RE.search(v) for v in vals) else " "
    return sep.join(vals)


def _srt_time(t):
    t = max(0.0, float(t or 0))
    ms = int(round((t % 1) * 1000))
    s = int(t)
    if ms >= 1000:
        ms -= 1000
        s += 1
    return "%02d:%02d:%02d,%03d" % (s // 3600, (s % 3600) // 60, s % 60, ms)


def srt_from_subtitles(subs):
    out = []
    for i, s in enumerate(subs or []):
        out += [str(i + 1), _srt_time(s.get("start")) + " --> " + _srt_time(s.get("end")),
                str(s.get("text") or ""), ""]
    return "\n".join(out)


class WSConn:
    """最小 RFC6455 实现：服务端无需额外依赖，和 HTTP 共用 18764 端口。"""

    def __init__(self, handler, session_id, role):
        self.handler = handler
        self.session_id = session_id
        self.role = role
        self.lock = threading.Lock()
        self.closed = False

    def _send_frame(self, opcode, payload):
        if self.closed:
            return
        n = len(payload)
        head = bytearray([0x80 | opcode])
        # 服务端发给客户端的帧必须不掩码；0x80 是客户端->服务端才置位的 MASK 位
        if n < 126:
            head.append(n)
        elif n < 65536:
            head.append(126)
            head += struct.pack(">H", n)
        else:
            head.append(127)
            head += struct.pack(">Q", n)
        try:
            with self.lock:
                self.handler.wfile.write(bytes(head) + payload)
                self.handler.wfile.flush()
        except Exception:
            self.closed = True

    def send_json(self, obj):
        try:
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        except Exception:
            return
        self._send_frame(1, data)

    def send_pong(self, payload=b""):
        self._send_frame(10, payload)

    def close(self):
        if self.closed:
            return
        self._send_frame(8, b"")
        self.closed = True


def _ws_recv_exact(sock, n):
    out = bytearray()
    while len(out) < n:
        chunk = sock.recv(n - len(out))
        if not chunk:
            raise EOFError("websocket closed")
        out += chunk
    return bytes(out)


def _ws_recv_frame(sock):
    b1, b2 = _ws_recv_exact(sock, 2)
    fin = bool(b1 & 0x80)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    n = b2 & 0x7F
    if n == 126:
        n = struct.unpack(">H", _ws_recv_exact(sock, 2))[0]
    elif n == 127:
        n = struct.unpack(">Q", _ws_recv_exact(sock, 8))[0]
    if n > 64 * 1024 * 1024:
        raise ValueError("websocket frame too large")
    mask = _ws_recv_exact(sock, 4) if masked else b""
    payload = _ws_recv_exact(sock, n) if n else b""
    if masked:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return fin, opcode, payload


class LiveSession:
    RATE = 16000
    WINDOW_SEC = 6.0
    KEEP_SEC = 30.0
    LOOP_SEC = 0.65

    def __init__(self, sid, language="auto", latency=0.8, style=None):
        self.id = sid
        self.language = language
        self.latency = max(0.2, min(3.0, float(latency or 0.8)))
        self.style = style or {}
        self.clients = set()
        self.clients_lock = threading.Lock()
        self.lock = threading.RLock()
        self.audio = bytearray()
        self.total_samples = 0
        self.running = False
        self.worker = None
        self.stop_event = threading.Event()
        self.pending = []
        self.future = []
        self.subtitles = []
        self.partial = ""
        self.last_final_end = 0.0
        self.seen = {}
        self.hotwords = ""
        self.model_key = ""
        self.error = ""
        self.created_at = int(time.time() * 1000)
        self.updated_at = self.created_at
        self.seq = 0

    # ---------- 客户端 ----------
    def add_client(self, conn):
        with self.clients_lock:
            self.clients.add(conn)

    def remove_client(self, conn):
        with self.clients_lock:
            self.clients.discard(conn)

    def broadcast(self, obj):
        obj = dict(obj)
        obj.setdefault("session", self.id)
        obj.setdefault("at", int(time.time() * 1000))
        with self.clients_lock:
            dead = [c for c in list(self.clients) if c.closed]
            for c in dead:
                self.clients.discard(c)
            targets = list(self.clients)
        for c in targets:
            c.send_json(obj)

    def status(self, **extra):
        msg = {"type": "status", "running": self.running, "language": self.language,
               "latency": self.latency, "engine": _engine_state["status"],
               "device": (_engine or {}).get("device", ""), "error": self.error,
               "count": len(self.subtitles)}
        msg.update(extra)
        self.broadcast(msg)

    # ---------- 生命周期 ----------
    def start(self, language=None, latency=None, style=None, hotwords=None, model=None):
        with self.lock:
            if language:
                self.language = language
            if latency is not None:
                self.latency = max(0.2, min(3.0, float(latency)))
            if style:
                self.style = dict(style)
            if hotwords is not None:
                self.hotwords = str(hotwords)[:400]
            if model:
                self.model_key = model
            self.error = ""
            self.running = True
            self.stop_event.clear()
            if self.worker is None or not self.worker.is_alive():
                self.worker = threading.Thread(target=self._loop, name="live-%s" % self.id, daemon=True)
                self.worker.start()
        self.status()

    def stop(self):
        with self.lock:
            self.running = False
            self.stop_event.set()
            self._flush_locked(force=True)
            self.partial = ""
        self.broadcast({"type": "partial", "text": "", "words": [], "start": 0, "end": 0})
        self.status()
        self.persist()

    def reset(self):
        with self.lock:
            self.audio = bytearray()
            self.total_samples = 0
            self.pending = []
            self.future = []
            self.subtitles = []
            self.partial = ""
            self.last_final_end = 0.0
            self.seen = {}
            self.error = ""
        self.broadcast({"type": "reset"})
        self.broadcast({"type": "partial", "text": "", "words": [], "start": 0, "end": 0})
        self.persist()

    # ---------- 音频 ----------
    def push_pcm(self, pcm):
        if not pcm:
            return
        rms = 0.0
        if len(pcm) >= 2:
            try:
                vals = struct.unpack("<%dh" % (len(pcm) // 2), pcm[:len(pcm) // 2 * 2])
                if vals:
                    rms = (sum(v * v for v in vals) / len(vals)) ** 0.5 / 32768.0
            except Exception:
                pass
        with self.lock:
            self.audio += pcm
            self.total_samples += len(pcm) // 2
            max_samples = int(self.KEEP_SEC * self.RATE)
            if len(self.audio) > max_samples * 2:
                del self.audio[:len(self.audio) - max_samples * 2]
            self.updated_at = int(time.time() * 1000)
        self.broadcast({"type": "level", "rms": round(min(1.0, rms * 4), 3)})

    # ---------- 识别循环 ----------
    def _loop(self):
        last_run = 0.0
        temp_path = os.path.join(TMP_DIR, "live_%s.wav" % self.id)
        while not self.stop_event.wait(0.2):
            if not self.running:
                continue
            now_mono = time.monotonic()
            if now_mono - last_run < self.LOOP_SEC:
                continue
            last_run = now_mono
            with self.lock:
                need = int(1.2 * self.RATE)
                if len(self.audio) < need * 2:
                    continue
                win_n = min(int(self.WINDOW_SEC * self.RATE), len(self.audio) // 2)
                pcm = bytes(self.audio[-win_n * 2:])
                window_start = (self.total_samples - win_n) / float(self.RATE)
                language = self.language
                hotwords = self.hotwords
                model_key = self.model_key
            try:
                eng = get_engine(model_key or None)
                if eng is None:
                    raise RuntimeError(_engine_state["detail"] or "识别引擎不可用")
                rel_words = self._transcribe(temp_path, pcm, eng, language, hotwords)
            except Exception as e:
                msg = str(e)[:240]
                with self.lock:
                    changed = msg != self.error
                    self.error = msg
                if changed:
                    self.status(error=msg)
                time.sleep(0.5)
                continue

            now_sec = self.total_samples / float(self.RATE)
            with self.lock:
                self.error = ""
                for w in rel_words:
                    s = window_start + float(w["start"])
                    e = window_start + float(w["end"])
                    text = str(w.get("text") or "").strip()
                    if not text or e <= self.last_final_end + 0.02:
                        continue
                    key = (round(s / 0.35), text)
                    if key in self.seen:
                        continue
                    self.seen[key] = s
                    item = {"text": text, "start": round(s, 3), "end": round(e, 3)}
                    if e <= now_sec - self.latency:
                        self.pending.append(item)
                        self.last_final_end = max(self.last_final_end, e)
                    else:
                        self.future.append(item)
                self.future = [w for w in self.future if w["start"] > now_sec - 8]
                if len(self.seen) > 600:
                    cut = now_sec - 60
                    self.seen = {k: v for k, v in self.seen.items() if v > cut}
                flushed = self._flush_locked()
                partial_words = self.pending + self.future
                text = _join_words(partial_words)
                if text != self.partial or flushed:
                    self.partial = text
                    self.broadcast({"type": "partial", "text": text,
                                    "words": partial_words,
                                    "start": partial_words[0]["start"] if partial_words else 0,
                                    "end": partial_words[-1]["end"] if partial_words else 0})
                self.updated_at = int(time.time() * 1000)

    def _transcribe(self, path, pcm, eng, language, hotwords=None):
        with open(path, "wb") as f:
            f.write(_pcm_to_wav(pcm))
        try:
            kwargs = dict(language=(None if language in ("", "auto") else language),
                          beam_size=1, word_timestamps=True, vad_filter=True,
                          condition_on_previous_text=False)
            hp = hotwords or self.hotwords
            if hp:
                kwargs["initial_prompt"] = str(hp)[:400]
            with _model_lock:
                segments, _info = eng["model"].transcribe(path, **kwargs)
                words = []
                for seg in segments:
                    got = []
                    for w in (seg.words or []):
                        if w.word and w.start is not None:
                            got.append({"text": w.word, "start": float(w.start),
                                        "end": float(w.end or w.start)})
                    if not got and seg.text:
                        got = [{"text": seg.text, "start": float(seg.start or 0),
                                "end": float(seg.end or (seg.start or 0) + 0.5)}]
                    words += got
                return words
        finally:
            try:
                os.remove(path)
            except Exception:
                pass

    def _flush_locked(self, force=False):
        if not self.pending:
            return False
        first, last = self.pending[0], self.pending[-1]
        text = _join_words(self.pending)
        # 后处理纠错：应用用户规则（与文件识别共用 _post_rules）
        for a, b in _post_rules:
            if a and a in text:
                text = text.replace(a, b)
        gaps = [max(0.0, self.pending[i]["start"] - self.pending[i - 1]["end"])
                for i in range(1, len(self.pending))]
        max_gap = max(gaps) if gaps else 0
        duration = last["end"] - first["start"]
        chars = sum(len(w["text"]) for w in self.pending)
        should = (force or max_gap > 0.55 or duration > 6.5 or chars > 24
                  or SENT_END_RE.search(text))
        if not should:
            return False
        self.seq += 1
        sub = {"id": "live-%s-%03d" % (self.id, self.seq),
               "start": round(first["start"], 3), "end": round(last["end"], 3),
               "text": text, "speaker": "",
               "syllables": [{"text": w["text"], "start": w["start"], "end": w["end"]}
                             for w in self.pending]}
        self.subtitles.append(sub)
        self.pending = []
        self.updated_at = int(time.time() * 1000)
        self.broadcast({"type": "final", "subtitle": sub, "seq": self.seq,
                        "subtitles": self.subtitles})
        return True

    # ---------- 持久化 ----------
    def persist(self):
        p = os.path.join(LIVE_DIR, _safe_live_id(self.id) + ".json")
        data = {"id": self.id, "name": self.id, "language": self.language,
                "latency": self.latency, "style": self.style,
                "createdAt": self.created_at, "updatedAt": self.updated_at,
                "duration": round(self.total_samples / float(self.RATE), 3),
                "subtitleCount": len(self.subtitles), "subtitles": self.subtitles}
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, p)

    def snapshot(self, with_subs=False):
        d = {"id": self.id, "running": self.running, "language": self.language,
             "latency": self.latency, "createdAt": self.created_at,
             "updatedAt": self.updated_at, "subtitleCount": len(self.subtitles),
             "duration": round(self.total_samples / float(self.RATE), 3),
             "error": self.error, "clients": len(self.clients),
             "partial": self.partial}
        if with_subs:
            d["subtitles"] = self.subtitles
            d["srt"] = srt_from_subtitles(self.subtitles)
        return d


_live_sessions = {}
_live_sessions_lock = threading.RLock()


def get_live_session(sid, create=True):
    sid = _safe_live_id(sid)
    if not sid:
        return None
    with _live_sessions_lock:
        s = _live_sessions.get(sid)
        if s is None and create:
            s = LiveSession(sid)
            _live_sessions[sid] = s
        return s


def list_live_sessions():
    out = []
    with _live_sessions_lock:
        for s in _live_sessions.values():
            out.append(s.snapshot())
    for fn in os.listdir(LIVE_DIR):
        if not fn.endswith(".json"):
            continue
        sid = fn[:-5]
        with _live_sessions_lock:
            if sid in _live_sessions:
                continue
        try:
            with open(os.path.join(LIVE_DIR, fn), "r", encoding="utf-8") as f:
                d = json.load(f)
            out.append({"id": sid, "running": False, "language": d.get("language", ""),
                        "latency": d.get("latency", 0.8), "createdAt": d.get("createdAt", 0),
                        "updatedAt": d.get("updatedAt", 0),
                        "subtitleCount": d.get("subtitleCount", 0),
                        "duration": d.get("duration", 0), "error": "", "clients": 0,
                        "partial": ""})
        except Exception:
            continue
    out.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
    return out[:50]


def live_session_data(sid):
    s = get_live_session(sid, create=False)
    if s:
        return s.snapshot(with_subs=True)
    p = os.path.join(LIVE_DIR, (_safe_live_id(sid) or "") + ".json")
    if not os.path.isfile(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            d = json.load(f)
        d["running"] = False
        d["partial"] = ""
        d["srt"] = srt_from_subtitles(d.get("subtitles") or [])
        return d
    except Exception:
        return None


def save_live_project(sid, name=None, style=None):
    data = live_session_data(sid)
    if not data:
        return None
    pid = "prj-" + uuid.uuid4().hex[:10]
    st = dict(DEFAULT_LIVE_STYLE)
    st.update(style or {})
    p = {"version": 1, "id": pid, "name": name or data.get("id") or "直播字幕",
         "mode": "live", "createdAt": data.get("createdAt") or int(time.time() * 1000),
         "updatedAt": int(time.time() * 1000), "duration": data.get("duration", 0),
         "media": {}, "settings": {"fps": 30, "resolution": "1920x1080",
                                   "canvas": {"preset": "landscape-1080p", "w": 1920, "h": 1080, "orientation": "landscape"},
                                   "safeArea": 90, "gapHold": True, "maxLines": 2},
         "style": st, "subtitles": data.get("subtitles") or [], "selectedId": None}
    pp = project_path(pid)
    tmp = pp + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(p, f, ensure_ascii=False, indent=2)
    os.replace(tmp, pp)
    try:
        snapshot_version(pid, p)
    except Exception:
        pass
    return p


DEFAULT_LIVE_STYLE = {"kind": "karaoke", "fontSize": 60, "fontFamily": "sans-serif",
                      "fontWeight": "bold", "primary": "#ffffff", "secondary": "#35c8ff",
                      "outline": "#000000", "outlineWidth": 3, "maxLines": 2,
                      "gapHold": True, "karaokeMode": "sweep"}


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
        host = self.headers.get("Host", "")
        hn = urlsplit("//" + host).hostname or ""
        if hn and hn not in ("127.0.0.1", "localhost", "::1"):
            self._err(403, "forbidden host")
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
        """WebSocket 升级：host 推 PCM16，viewer 收 partial/final 字幕。"""
        token = qs.get("token", [""])[0]
        if token != APP_TOKEN:
            self._err(403, "bad token")
            return
        key = self.headers.get("Sec-WebSocket-Key", "")
        if not key or (self.headers.get("Sec-WebSocket-Version") or "") != "13":
            self._err(400, "bad websocket handshake")
            return
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("utf-8")).digest()).decode("ascii")
        sid = _safe_live_id(qs.get("session", [""])[0]) or ("live-" + uuid.uuid4().hex[:10])
        role = qs.get("role", ["viewer"])[0]
        if role not in ("host", "viewer"):
            role = "viewer"
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.end_headers()
        try:
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass
        self.connection.settimeout(None)

        sess = get_live_session(sid, create=True)
        conn = WSConn(self, sid, role)
        sess.add_client(conn)
        conn.send_json({"type": "hello", "session": sid, "role": role,
                        "running": sess.running, "subtitles": sess.subtitles[-30:]})
        sess.status()

        def handle_message(opcode, data):
            if opcode == 2:  # binary PCM
                if role == "host":
                    sess.push_pcm(bytes(data))
                return
            if opcode != 1:
                return
            try:
                msg = json.loads(data.decode("utf-8"))
            except Exception:
                return
            typ = msg.get("type")
            if role == "host" and typ == "start":
                sess.start(msg.get("language") or "auto", msg.get("latency"),
                           msg.get("style") or None, msg.get("hotwords"),
                           msg.get("model"))
            elif role == "host" and typ == "stop":
                sess.stop()
            elif role == "host" and typ == "reset":
                sess.reset()
            elif role == "host" and typ == "config":
                with sess.lock:
                    if msg.get("language"):
                        sess.language = msg["language"]
                    if msg.get("latency") is not None:
                        sess.latency = max(0.2, min(3.0, float(msg["latency"])))
                    if msg.get("style"):
                        sess.style = dict(msg["style"])
                    if msg.get("hotwords") is not None:
                        sess.hotwords = str(msg["hotwords"])[:400]
                    if msg.get("model"):
                        sess.model_key = str(msg["model"])
                sess.status()

        frag_op, frag = None, bytearray()
        try:
            while True:
                fin, opcode, payload = _ws_recv_frame(self.connection)
                if opcode == 8:  # close
                    break
                if opcode == 9:  # ping
                    conn.send_pong(payload)
                    continue
                if opcode == 10:
                    continue
                if opcode in (1, 2):
                    if fin:
                        handle_message(opcode, payload)
                    else:
                        frag_op, frag = opcode, bytearray(payload)
                elif opcode == 0 and frag_op is not None:
                    frag += payload
                    if fin:
                        handle_message(frag_op, bytes(frag))
                        frag_op, frag = None, bytearray()
        except (EOFError, ConnectionResetError, OSError, ValueError):
            pass
        finally:
            sess.remove_client(conn)
            if role == "host" and sess.running:
                sess.stop()
            self.close_connection = True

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
        if not self._check_host():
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
        if not self._check_host():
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
