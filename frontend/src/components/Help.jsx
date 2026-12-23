// frontend/src/components/Help.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect } from 'react';
import { APP_BRAND, APP_TITLE, APP_FULL, APP_GITHUB_URL } from '../constants.js';
import { api } from '../api.js';

export function SimplePage({ title, children }) {
  return <div className="page"><div className="page-head"><h2>{title}</h2></div><div className="panel">{children}</div></div>;
}

// 帮助中心：站内说明，内容只写真实存在的功能，不编造
export const HELP_SECTIONS = [
  { id: 'start', no: '01', title: '快速上手', desc: '从素材到成片的四步主线',
    points: [
      ['新建项目', '四步向导：导入素材 → 选择字幕来源（AI 识别 / 粘贴文本 / 导入字幕文件）→ 风格样式 → 开始创作。'],
      ['自动打轴', '在编辑器「文本」里粘贴歌词/字幕，点「⚡ 自动打轴」用已挂载音频强制对齐出每行、每字的时间。逐字时间由音频对齐生成，不需手打。'],
      ['精修与质检', '逐词编辑器微调单字时间，时间校准做整体偏移/两点/多点纠偏，快速质检边看边定位问题。'],
      ['导出', '导出中心生成烧录字幕 / 绿幕 / 透明 MOV / 纯色背景 MP4 及 SRT·ASS 等字幕文件。'],
    ]},
  { id: 'menu', no: '02', title: '菜单分工', desc: '顶栏六个菜单各管什么',
    points: [
      ['文件', '工程生命周期：新建、打开、导入、保存/另存、工程设置、导出、关闭。'],
      ['编辑', '内容改动：撤销/重做、剪切复制粘贴、字幕行增删合并拆分、查找替换、轨道结构。'],
      ['视图', '工作区呈现：恢复默认布局、全屏预览、轨道与贴纸面板。'],
      ['工具', '当前工程加工：自动打轴、时间校准、逐词编辑器、快速质检，以及独立的识别/翻译/审阅流程。'],
      ['工作区', '系统运维与输出：系统诊断、任务中心、数据备份、输出窗口。'],
      ['帮助', '排障与说明：使用帮助、键盘快捷键、关于。'],
    ]},
  { id: 'format', no: '03', title: '格式支持', desc: '导入可回读，导出可互认',
    points: [
      ['字幕导入', 'SRT / VTT / ASS / SSA / LRC / KSC / TTML / SBV / SAMI / MicroDVD / SubViewer / SCC / EDL / FCPXML / JSON / TXT 等，保留原时间码与逐字时间戳。'],
      ['字幕导出', 'ASS / SRT 等文本字幕，以及烧录 MP4、绿幕 MP4、透明 MOV、纯色背景 MP4。'],
      ['闭环', '本系统导出的字幕可由本系统原样回读（格式引擎 parse 为单一真源）。'],
    ]},
  { id: 'faq', no: '04', title: '常见问题', desc: '本地工作站的几个关键点',
    points: [
      ['草稿与正式工程', '侧栏「字幕编辑器」和「新建」先建草稿（内存 + 浏览器会话），点保存才落盘进工程库；未保存不会算正式工程。'],
      ['字体跨机一致', '改用「内置字体」组的思源字体随工程走；本机字体换电脑可能回退。未安装字体会给出提示。'],
      ['预览与导出一致', '预览、所见即所得画布与 MP4 导出共用同一份工程数据和安全区/画布规格。'],
      ['数据安全', '工程保存在本机后端；备份/恢复在导出中心，恢复前会自动再留一份前置备份。'],
    ]},
];
export function HelpCenter({ go }) {
  const jump = (id) => { const el = document.getElementById('help-' + id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  return <div className="page help-page">
    <div className="page-head"><h2>帮助中心</h2><p>{APP_FULL} · 本机 GPU 推理 · 工程保存在本机</p></div>
    <div className="help-hero panel">
      <div className="help-hero-title">把文本变成有时间的字幕，再送到画面上。</div>
      <div className="help-hero-sub">下面是从零到成片的路径与菜单说明。需要逐键对照？看键盘快捷键。</div>
      <div className="help-hero-actions">
        <button onClick={() => jump('start')}>快速上手</button>
        <button onClick={() => go('/about')}>关于本系统</button>
      </div>
    </div>
    <div className="help-quick panel">
      {HELP_SECTIONS.map(s => <button key={s.id} onClick={() => jump(s.id)}><b>{s.no}</b><span>{s.title}</span><small>{s.desc}</small></button>)}
    </div>
    {HELP_SECTIONS.map(s => <section key={s.id} id={'help-' + s.id} className="help-section panel">
      <div className="help-section-head"><span>{s.no}</span><h3>{s.title}</h3><small>{s.desc}</small></div>
      <div className="help-points">
        {s.points.map(([k, v]) => <div className="help-point" key={k}><b>{k}</b><span>{v}</span></div>)}
      </div>
    </section>)}
    <div className="help-foot panel">
      <span>还没找到答案？到「工作区 → 系统诊断」跑一次链路自检，必要时展开运行日志。</span>
      <div className="help-foot-actions">
        <a className="help-github-link" href={APP_GITHUB_URL} target="_blank" rel="noopener noreferrer">GitHub 仓库 ↗</a>
        <button onClick={() => go('/editor')}>打开字幕编辑器</button>
      </div>
    </div>
  </div>;
}

// 关于页：沿用帮助中心版式，承载产品简介与本机版本明细
export function AboutPage({ go }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    Promise.all([api.health(), api.config()])
      .then(([h, c]) => setInfo({ ...h, ...c }))
      .catch(e => setInfo({ error: e.message }));
  }, []);
  const githubUrl = info?.githubUrl || APP_GITHUB_URL;
  const rows = [
    ['品牌标识', APP_BRAND],
    ['应用版本', APP_FULL],
    ['服务标识', info?.service || 'AbuSubtitleStation'],
    ['构建号', info?.build || '—'],
    ['推理模式', info?.engineMode || info?.asrMode || '—'],
    ['推理设备', info?.gpu === 'cuda' ? 'GPU (CUDA)' : (info?.gpu || '—')],
    ['引擎状态', info?.engine || '—'],
    ['GitHub 仓库', githubUrl, 'link'],
  ];
  return <div className="page help-page">
    <div className="page-head"><h2>关于 AbuSubtitle</h2><p>{APP_TITLE} · 本机离线推理 · 工程保存在本机</p></div>
    <div className="help-hero panel">
      <div className="help-hero-title">把文本变成有时间的字幕，再送到画面上。</div>
      <div className="help-hero-sub">{APP_FULL} · React 前端 + Python 后端 + GPU 推理。工程保存在本机后端，AI 识别走本机 GPU。</div>
      <div className="help-hero-actions">
        <button onClick={() => go('/help')}>使用帮助</button>
        <button onClick={() => go('/editor')}>打开字幕编辑器</button>
        <a className="help-github-link" href={githubUrl} target="_blank" rel="noopener noreferrer">GitHub 仓库 ↗</a>
      </div>
    </div>
    <section className="help-section panel">
      <div className="help-section-head"><span>01</span><h3>版本与运行环境</h3><small>当前本机实例</small></div>
      <div className="help-points">
        {rows.map(([k, v, kind]) => <div className="help-point" key={k}><b>{k}</b>
          {kind === 'link'
            ? <a className="about-link" href={v} target="_blank" rel="noopener noreferrer">{v} ↗</a>
            : <span className="about-val">{v}</span>}
        </div>)}
      </div>
    </section>
    <div className="help-foot panel">
      <span>{info?.error ? '读取版本信息失败：' + info.error : '以上信息来自本机后端实时接口；仓库地址可在后端以 ABSUB_GITHUB_URL 覆盖。'}</span>
      <button onClick={() => go('/help')}>帮助中心</button>
    </div>
  </div>;
}

/* ============ 根组件 ============ */
