# AbuSubtitle · 工业级字幕工作站 V1.0

面向影视与音视频后期制作的本地字幕工作站。所有字幕以**文本**为核心建模：带时间轴的文本即字幕，自动打轴 = 文本与音频的强制对齐，逐字时间由引擎计算生成，不靠手工敲入。

- 项目主页：<https://github.com/ChxinMax/AbuSubtitle>
- 完整使用说明：[使用说明.md](./使用说明.md)
- 授权：[LICENSE](./LICENSE) · [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)

## 核心能力

| 模块 | 说明 |
| --- | --- |
| 文本编辑工作台 | 逐条编辑、批量替换、时间码与帧率（SMPTE）精确换算、卡拉 OK 逐字时间轴 |
| 自动打轴 | 文本 + 音频强制对齐（faster-whisper / CTranslate2），自动生成逐字时间，不手打 |
| 语音识别与翻译 | 本地 Whisper base / large-v3-turbo 模型，可选配置 OpenAI 兼容机翻端点 |
| 样式与模板 | 片头 / 片尾模板可直接在当前面板编辑或套用，ASS 样式与字体管理 |
| 质量检查（QC） | 时长、重叠、空白、安全区、标点与编码规范检查 |
| 时间轴与预览 | 波形、轨道、多语言轨、实时画布渲染预览 |
| 导出中心 | SRT / ASS / SSA / VTT / EBU-TT-D / EDL / FCP XML 等 22 种字幕格式，ffmpeg 压制烧录 |
| 实时直播字幕 | 浏览器麦克风经 WebSocket 推流，滚动窗口识别并广播，支持 OBS 透明输出页 |
| 系统运维 | 独立任务中心、数据备份与恢复、系统诊断（含存储空间统计与临时文件清理） |

## 界面分区

固定七区：①全局操作栏（含模式切换） ②项目标题栏 ③编辑工作台 ④预览窗区 ⑤属性面板区 ⑥时间轴工具条 ⑦时间轴区。

## 界面预览

以下均为工作站真实界面截图（编辑器使用演示工程展示逐字时间轴与卡拉 OK 预览）：

**工作台首页**

![工作台首页](./docs/screenshots/01-dashboard.png)

**七区编辑工作台**：文本编辑、画布预览、属性面板、波形与时间轴同屏

![七区编辑工作台](./docs/screenshots/02-editor.png)

**导出中心**：22 种字幕格式与 ffmpeg 烧录 / 绿幕成片

![导出中心](./docs/screenshots/03-export.png)

**系统诊断**：关键链路自检、运行环境与存储空间

![系统诊断](./docs/screenshots/04-diagnostics.png)

## 快速开始

### 方式一：Windows 免安装整包（推荐）

运行 `python tools/pack.py` 产出 `dist-package/AbuSubtitle-Portable/`，解压后双击 `启动工作站.bat` 即可。便携包自带 Python 运行时、ffmpeg、模型、字体与干净数据目录，可整体拷到其他磁盘或电脑使用，无需绑定本机环境。

### 方式二：源码运行

```bash
# 后端（Python 3.13，仅标准库 + 可选 faster-whisper）
python backend/server.py

# 前端（首次需安装依赖）
npm --prefix frontend ci
npm --prefix frontend run build
```

浏览器打开 `http://127.0.0.1:18764/`（GPU 模式另一实例为 `18765`）。服务只监听本机回环地址，所有写接口与 WebSocket 握手均校验启动随机令牌 `X-ABS-Token`，前端自动从 `/api/config` 获取。

### 可选依赖

- **ffmpeg**：按 `ABSUB_FFMPEG` → `bin/ffmpeg.exe` → 系统安装（PATH / WinGet / `C:\ffmpeg\bin`）顺序探测；放进项目 `bin/` 即可整机迁移。
- **ASR 模型**：`models/whisper-faster`（base）、`models/whisper-large-v3-turbo`，不随源码仓库分发，可在系统内下载或随便携包提供。
- **机翻**：设置 `ABSUB_TRANSLATE_URL`（OpenAI 兼容端点），可选 `ABSUB_TRANSLATE_KEY` / `ABSUB_TRANSLATE_MODEL`。

## 目录结构

```
AbuSubtitle/
├── 启动工作站.bat          # 唯一根目录启动入口
├── backend/                # Python 标准库 HTTP 服务、任务队列、引擎、渲染与诊断
│   ├── server.py           # 路由、鉴权、配置与任务调度
│   ├── audio_analysis.py   # 音频分析
│   ├── ass_render.py       # ASS 渲染
│   ├── media_render.py     # ffmpeg 成片渲染
│   ├── live.py             # 实时直播 WebSocket
│   └── assets/fonts/       # 内置 SIL OFL 字体
├── frontend/               # React 19 + Vite，源码在 src/
├── dist/                   # 构建产物，由服务端直接托管
├── tests/                  # 18 组回归（含 API/WebSocket 冒烟、SMPTE 对拍）
├── tools/                  # 环境安装、服务启动与整包封装脚本
├── docs/screenshots/       # README 界面预览图
├── .github/workflows/ci.yml
└── 使用说明.md
```

## 开发与验证

```bash
python tests/run_all.py     # 全量 18 组回归
npm --prefix frontend run build
```

GitHub Actions 在推送与 PR 时执行全量回归、前端构建与产物校验（`windows-latest`，Python 3.13 / Node 20）。

## 安全与隐私

- 仅监听 `127.0.0.1`，拒绝空 Host 与外部 Host，防 DNS rebinding。
- POST / DELETE 与 WebSocket 握手校验随机令牌，`APP_TOKEN` 每次启动重新生成。
- 工程草稿存于内存与 `sessionStorage`，显式保存才写入 `backend/data/projects/`。
- 静态资源目录白名单，不暴露 `backend/data`、`backend/.venv`、`.git`。

## 许可

本项目源代码采用 [MIT License](./LICENSE)。内置字体与第三方运行时组件的授权见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
