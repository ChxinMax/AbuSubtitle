# 内置字体库

本目录存放随软件分发的中文字体，用于保证**换电脑 / 重装系统后导出依然一致**。

## 字体清单与授权

| 文件 | 族名（中文 / 英文） | 字重 | 授权 |
| --- | --- | --- | --- |
| SourceHanSansSC-Regular.otf | 思源黑体 / Source Han Sans SC | Regular | SIL OFL 1.1 |
| SourceHanSansSC-Bold.otf | 思源黑体 / Source Han Sans SC | Bold | SIL OFL 1.1 |
| SourceHanSerifCN-Regular.otf | 思源宋体 CN / Source Han Serif CN | Regular | SIL OFL 1.1 |
| SourceHanSerifCN-Bold.otf | 思源宋体 CN / Source Han Serif CN | Bold | SIL OFL 1.1 |
| ZhiMangXing-Regular.ttf | 志莽行书 / Zhi Mang Xing | Regular | SIL OFL 1.1 |
| LXGWWenKai-TC-Regular.ttf | 霞鹜文楷 / LXGW WenKai TC | Regular | SIL OFL 1.1 |
| GlowSansSC-Normal-Regular.otf | 未来荧黑 / Glow Sans SC | Regular | SIL OFL 1.1 |
| GlowSansSC-Normal-Bold.otf | 未来荧黑 / Glow Sans SC | Bold | SIL OFL 1.1 |
| SmileySans-Oblique.ttf | 得意黑 / Smiley Sans | Oblique | SIL OFL 1.1 |

思源黑体 / 思源宋体由 Adobe 与 Google 联合发布，采用 **SIL Open Font License 1.1**，允许自由使用、嵌入、再分发（含商业用途），无需付费。完整许可证见上级目录 `OFL-SourceHan.txt`。

志莽行书（钟齐志莽行书）由上海钟齐字库根据书法家韦志莽先生的毛笔书法开发，经 Google Fonts 以 **SIL OFL 1.1** 发布；许可证见 `OFL-ZhiMangXing.txt`。

霞鹜文楷由 LXGW 基于 FONTWORKS 的 Klee One 衍生扩展，采用 **SIL OFL 1.1**；此处收录 TC 版（22402 字，简体常用字完整覆盖），许可证见 `OFL-LXGWWenKai.txt`。

未来荧黑（Glow Sans SC）由 Project Wêlai 基于思源黑体改造，中宫收紧、笔画平直化，造型更简明现代；Regular 适合长句正文，Bold 可做标题。采用 **SIL OFL 1.1**，许可证见 `OFL-GlowSans.txt`。

得意黑（Smiley Sans）由 atelierAnchor 设计，字身窄而斜、融入手绘美术字造型，官方推荐用于视频标题及字幕，不适合长句正文排版。采用 **SIL OFL 1.1**（保留字体名 Smiley / 得意黑），许可证见 `LICENSE-SmileySans.txt`。

> 注：以上四款字库内部族名是英文（`Zhi Mang Xing` / `LXGW WenKai TC` / `Glow Sans SC` / `Smiley Sans`），ASS 与工程里都用真实族名；中文名是界面显示别名。未来荧黑收录 Regular + Bold 两个字重，ASS 靠 `Bold` 样式标记自动选重，浏览器预览同步注册两个字重，保证预览与导出一致。

## 为什么内置

工程文件里只记录字体**名称**（如 `思源黑体`），不记录字体文件本身。换一台没装该字体的电脑，libass 会静默回退到系统默认字体，导致导出与预览不一致。

内置字体库随软件分发，导出时通过 ffmpeg 的 `fontsdir` 参数指向本目录，即使目标电脑未安装这些字体，也能正确渲染——因为字体文件就在这里。

> 字体文件来源：思源字体从系统字体目录复制；志莽行书、霞鹜文楷取自 Google Fonts 官方；未来荧黑取自 welai/glow-sans v0.93 Release；得意黑取自 atelier-anchor/smiley-sans v2.0.1 Release。全部为 SIL OFL 1.1，可商用、可嵌入、可随软件分发。

## 商业字体说明

楷体、方正、汉仪、字语等商业字体**不在内置范围**，原因是其版权不允许随软件分发。这类字体在本机仍可正常选用，但界面会标注"仅本机可用"，换电脑可能丢失，需要一致性时请改用内置思源字体。
