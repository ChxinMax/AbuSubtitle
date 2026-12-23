# 第三方组件与授权声明

AbuSubtitle 的源代码采用 MIT License（见 [LICENSE](./LICENSE)）。以下第三方组件随源码或便携整包分发，各自保持原有授权条款。

## 一、内置字体（`backend/assets/fonts/`）

全部字体按 **SIL Open Font License 1.1** 授权，可自由使用、嵌入与再分发；完整授权文本见 `backend/assets/` 下对应文件，字体清单见 `backend/assets/FONTS-README.md`。

| 字体文件 | 字体名称 | 授权文本 |
| --- | --- | --- |
| `GlowSansSC-Normal-Regular.otf`、`GlowSansSC-Normal-Bold.otf` | Glow Sans SC | `backend/assets/OFL-GlowSans.txt` |
| `LXGWWenKai-TC-Regular.ttf` | LXGW WenKai TC | `backend/assets/OFL-LXGWWenKai.txt` |
| `SmileySans-Oblique.ttf` | Smiley Sans（得意黑） | `backend/assets/LICENSE-SmileySans.txt` |
| `SourceHanSansSC-Regular.otf`、`SourceHanSansSC-Bold.otf` | Source Han Sans SC（思源黑体） | `backend/assets/OFL-SourceHan.txt` |
| `SourceHanSerifCN-Regular.otf`、`SourceHanSerifCN-Bold.otf` | Source Han Serif CN（思源宋体） | `backend/assets/OFL-SourceHan.txt` |
| `ZhiMangXing-Regular.ttf` | Zhi Mang Xing（志莽行书） | `backend/assets/OFL-ZhiMangXing.txt` |

## 二、浏览器端依赖（`frontend/`）

| 组件 | 用途 | 授权 |
| --- | --- | --- |
| React / React DOM 19 | 前端界面框架 | MIT License |
| Vite / @vitejs/plugin-react | 构建工具（仅开发期） | MIT License |

## 三、旧版静态页依赖（`vendor/`）

| 组件 | 用途 | 授权 |
| --- | --- | --- |
| ONNX Runtime Web 1.14.0（含 wasm / worker） | 浏览器端推理运行时 | MIT License，Copyright (c) Microsoft Corporation |
| Transformers.js（打包产物 `transformers.min.js`） | 浏览器端模型推理 | Apache License 2.0 |

## 四、可选外部组件（不随源码仓库分发）

以下组件仅在用户自行安装或由便携整包封装时提供，遵循各自上游授权：

- **ffmpeg**：LGPL 2.1 或 GPL（取决于构建方式），见 <https://ffmpeg.org/legal.html>
- **faster-whisper / CTranslate2 / Whisper 模型权重**：MIT / Apache 2.0 等，按各自上游声明
- **Python 3.x 运行时**：PSF License Agreement

如发现遗漏的授权声明，请提交 Issue 补充说明。
