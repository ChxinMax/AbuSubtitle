# 内置字体库

本目录存放随软件分发的中文字体，用于保证**换电脑 / 重装系统后导出依然一致**。

## 字体清单与授权

| 文件 | 族名（中文 / 英文） | 字重 | 授权 |
| --- | --- | --- | --- |
| SourceHanSansSC-Regular.otf | 思源黑体 / Source Han Sans SC | Regular | SIL OFL 1.1 |
| SourceHanSansSC-Bold.otf | 思源黑体 / Source Han Sans SC | Bold | SIL OFL 1.1 |
| SourceHanSerifCN-Regular.otf | 思源宋体 CN / Source Han Serif CN | Regular | SIL OFL 1.1 |
| SourceHanSerifCN-Bold.otf | 思源宋体 CN / Source Han Serif CN | Bold | SIL OFL 1.1 |

思源黑体 / 思源宋体由 Adobe 与 Google 联合发布，采用 **SIL Open Font License 1.1**，允许自由使用、嵌入、再分发（含商业用途），无需付费。完整许可证见上级目录 `OFL-SourceHan.txt`。

## 为什么内置

工程文件里只记录字体**名称**（如 `思源黑体`），不记录字体文件本身。换一台没装该字体的电脑，libass 会静默回退到系统默认字体，导致导出与预览不一致。

内置字体库随软件分发，导出时通过 ffmpeg 的 `fontsdir` 参数指向本目录，即使目标电脑未安装思源字体，也能正确渲染——因为字体文件就在这里。

## 商业字体说明

楷体、方正、汉仪、字语等商业字体**不在内置范围**，原因是其版权不允许随软件分发。这类字体在本机仍可正常选用，但界面会标注"仅本机可用"，换电脑可能丢失，需要一致性时请改用内置思源字体。
