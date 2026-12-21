本目录及根目录的 home.html / index.html / output.html / live-overlay.html / styles.css / home.css 属于「旧版静态层」。

它们不是废弃代码，仍承担两个职责：
1. live-overlay.html + js/live-overlay.js —— OBS 直播透明字幕浏览器源（正式功能，直播工作台会给出 /live-overlay.html?session=... 地址）。
2. home.html / index.html —— 后端环境完全不可用时的离线降级编辑器，以及格式为旧版 exporters 提供实现。

主入口是 React 版：启动工作站.bat -> http://localhost:18764/ 。日常使用走主入口。

维护提示：
- 主工作站的 22 种字幕格式导出与 QC 已迁到 backend/format_engine.py 与 backend/qc_engine.py，由 /api/export/subtitle、/api/qc/check 提供。
- js/formats.js 与 js/qc.js 现在只作为后端不可用时的离线降级兜底；不要再往这两个文件里加主链路新功能。
- 修改这里的文件前，先确认不是在主入口已有对应功能；新功能一律加到 frontend/src/ 与 backend/server.py。
- 不要删除本目录或上述 html —— 会切断 OBS 直播叠加与降级路径。
- 服务端静态白名单 STATIC_DIRS 包含本目录，改动文件路径需同步检查该白名单。
