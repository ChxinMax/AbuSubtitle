// frontend/src/components/Editor.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { DEFAULT_STYLE, FONT_OPTIONS, CANVAS_PRESETS, FPS_OPTIONS, TIMECODE_FORMATS, PREVIEW_BG, isHexColor, previewBgColor, previewBgName, canvasOf, canvasRes, modeOf, BUILTIN_TEMPLATES, MODES } from '../constants.js';
import { drawSubtitleCanvas } from '../canvas-engine.js';
import { api, parseSubtitleText } from '../api.js';
import { AppCtx } from '../app-context.js';
import { isPunched, fmt, formatDur } from '../helpers.js';
import { secToTC, snapToFrame } from '../timecode.js';
import { fxToStyle } from '../fx-presets.js';
import { layoutToStyle } from '../layout-presets.js';
import { trackSubs, applySceneTemplate, TRACK_ROLES, TRACK_COLORS, makeTrack } from '../track-model.js';
import { normalizeFont, fontLabel, fontInstalled, isBundledFont, loadBundledFonts, configureFontMappings, DEFAULT_FONT } from '../font-utils.js';
import { DEFAULT_INTRO, DEFAULT_OUTRO, cardOf, cardDuration, cardWindow, CARD_TEMPLATES_BY_WHICH, applyCardTemplate } from '../card-timing.js';
import { CanvasTextLayer } from './CanvasTextLayer.jsx';
import { FxLibrary, LayoutLibrary, SceneLibrary, CardTemplateLibrary } from './LibraryPanels.jsx';
import { StudioFrame } from './StudioFrame.jsx';
import { Timeline } from './Timeline.jsx';

export function mapTimeByAnchors(t, anchors) {
  const a = (anchors || []).filter(x => isFinite(x.from) && isFinite(x.to)).slice().sort((x, y) => x.from - y.from);
  if (a.length < 2) return t;
  const slope = (p, q) => (q.to - p.to) / ((q.from - p.from) || 1);
  if (t <= a[0].from) return a[0].to + (t - a[0].from) * slope(a[0], a[1]);
  for (let i = 0; i < a.length - 1; i++) {
    if (t <= a[i + 1].from) return a[i].to + (t - a[i].from) * slope(a[i], a[i + 1]);
  }
  return a[a.length - 1].to + (t - a[a.length - 1].from) * slope(a[a.length - 2], a[a.length - 1]);
}

/* ============ 字幕编辑器 ============ */
export function Editor() {
  const { project, go, saveCurrent, setProject, isDraft, discardDraft, health, customTemplates, saveTemplate } = useContext(AppCtx);
  const [notice, setNotice] = useState('');         // 居中提示框（替代原生 alert）
  const noticeAlert = (msg) => setNotice(String(msg));
  const [cardImgTick, setCardImgTick] = useState(0); // 片头/片尾装饰图异步加载完成后触发预览重绘
  const [replaceCardText, setReplaceCardText] = useState(false); // 套用片头/片尾模板时是否填入示例文字
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [editId, setEditId] = useState(null);      // 正在编辑的字幕行 id
  const [dirty, setDirty] = useState(false);       // 未保存修改标记
  const [inspector, setInspector] = useState('template');
  const [tplView, setTplView] = useState('layout'); // 模板库子视图：layout 字幕模板 / scene 场景模板 / intro 片头模板 / outro 片尾模板
  const [styleScope, setStyleScope] = useState('main'); // ③样式页作用域：intro 片头 / main 片中字幕 / outro 片尾
  const [activeTrackId, setActiveTrackId] = useState('__main__'); // 当前编辑轨道
  const [tool, setTool] = useState('select');      // 时间轴工具：select / hand / cut / text（画布层共用）
  const [showStickers, setShowStickers] = useState(false); // 贴纸面板
  const [activeStickerId, setActiveStickerId] = useState(null);
  const [leftTab, setLeftTab] = useState('lyrics'); // 左侧面板：文本 / 素材 / 样式（字幕已并入文本）
  const [lyricDraft, setLyricDraft] = useState(''); // 文本工作台：粘贴框内容
  const [pasteCollapsed, setPasteCollapsed] = useState(false); // 粘贴文本区是否折叠（默认展开）
  const [lyricMsg, setLyricMsg] = useState('');     // 文本工作台：导入提示
  const [autoTimingBusy, setAutoTimingBusy] = useState(false); // 自动打轴进行中
  const lyricTimerRef = React.useRef(null);         // 文本工作台：粘贴防抖定时器
  const [subFilter, setSubFilter] = useState('');   // 字幕列表搜索/筛选
  const [wordRowId, setWordRowId] = useState(null); // 词级微调：当前选中的字幕行 id
  const [showShortcuts, setShowShortcuts] = useState(false); // 快捷键帮助面板
  const [showCanvas, setShowCanvas] = useState(false); // 工程设置弹窗（文件菜单入口）
  const [settingsTab, setSettingsTab] = useState('canvas'); // 工程设置分组：canvas / time / preview
  const [showAddTrack, setShowAddTrack] = useState(false); // 新增轨道弹窗（时间轴 ＋轨道 入口）
  const [newTrackRole, setNewTrackRole] = useState('caption');
  const [newTrackName, setNewTrackName] = useState('');
  const [dragOver, setDragOver] = useState(false);   // 预览区拖拽高亮
  const [filmstrip, setFilmstrip] = useState([]);   // 视频缩略帧（真实抽帧）
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);          // 循环播放
  const [previewZoom, setPreviewZoom] = useState(1); // 预览区缩放（1/2 · 1/1 · 2/1），只改画面显示尺寸不动底层数据
  const [fitMode, setFitMode] = useState('fit');     // 画面适配：适合(保持比例) / 填充(铺满)
  const [previewBg, setPreviewBg] = useState(() => (project?.settings?.previewBg || 'black')); // 预览底色：预设键或任意 #RRGGBB（纯色幕布，同时作为「纯色背景 MP4」导出底色）
  // 切换工程时同步预览底色；工程里没有该字段时沿用当前值（默认黑）
  useEffect(() => { if (project?.settings?.previewBg) setPreviewBg(project.settings.previewBg); }, [project?.id]);
  const [bgHexDraft, setBgHexDraft] = useState(() => previewBgColor(previewBg));
  useEffect(() => { setBgHexDraft(previewBgColor(previewBg)); }, [previewBg]);
  // 激活文字工具时自动切到属性面板「属性」页，直接露出本行字号与位置控件
  useEffect(() => { if (tool === 'text') setInspector('sub'); }, [tool]);
  const [showSafe, setShowSafe] = useState(true);       // 安全框显示开关
  const stageCanvasRef = useRef(null);                  // 预览画布容器，全屏目标
  const [waveform, setWaveform] = useState(null);
  const [systemFonts, setSystemFonts] = useState([]);  // 本机已安装字体族名（样式面板字体下拉）
  const [bundledFonts, setBundledFonts] = useState([]); // 内置字体族名（随软件分发，换电脑不丢）
  // 专业工具：批量替换 / 合并拆分 / 时码平移 / WYSIWYG 校验
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [shiftFrames, setShiftFrames] = useState(0);
  // 时间校准：syncMode 'shift'固定偏移 | 'two'两点同步 | 'multi'多点同步
  const [syncMode, setSyncMode] = useState('shift');
  const [syncAnchors, setSyncAnchors] = useState([{ from: 0, to: 0 }, { from: 0, to: 0 }]); // from=字幕原时间, to=实际正确时间
  const [syncInfo, setSyncInfo] = useState('');
  // QC 实时检查：基于当前工程，随 p 变化重算
  const [qcRefresh, setQcRefresh] = useState(0);
  const [showWysiwyg, setShowWysiwyg] = useState(false);
  const [wysiwygVideo, setWysiwygVideo] = useState(false);
  const canvasRef = React.useRef(null);
  const mediaRef = React.useRef(null);
  const localUrlRef = React.useRef('');
  const timeRef = React.useRef(0);
  const loopRef = React.useRef(false);
  const stopAtRef = React.useRef(null);   // 播放选区终点：到达后自动暂停（选区反复听用）
  // 音频时钟不可用时（自动播放被拦截 / 加载失败）降级为虚拟走码，保证播放始终可用
  const audioClockFailedRef = React.useRef(false);
  const pendingKickRef = React.useRef(null);   // 音频加载超时兜底定时器
  const [meter, setMeter] = useState(0);           // 音频电平 0~1（驱动电平表）
  const [spectrum, setSpectrum] = useState(null);  // 实时频谱 16 段 0~100（驱动时间轴右侧频谱）
  const audioGraphRef = React.useRef(null);         // {ctx, analyser, src} 复用，避免重复接管媒体元素
  const audioEnsureRef = React.useRef(null);        // 供全局手势解锁调用：创建/resume 音频图
  // 统一的 Web Audio 图构造：createMediaElementSource 会劫持媒体音频，此后出声全靠这个 ctx。
  // 浏览器自动播放策略要求 resume 必须在用户手势的同步栈里，故提取出来供手势监听与电平表共用。
  const ensureAudioGraph = React.useCallback(() => {
    const el = mediaRef.current;
    if (!el || !mediaUrl) return null;
    let g = audioGraphRef.current;
    if (g && g.el === el) {
      if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
      return g;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      const ctx = new AC();
      const src = ctx.createMediaElementSource(el);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(ctx.destination); // 必须接回扬声器，否则接管后静音
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      g = { ctx, src, analyser, buf: new Uint8Array(analyser.fftSize), el };
      audioGraphRef.current = g;
      return g;
    } catch (e) { return null; }
  }, [mediaUrl]);
  audioEnsureRef.current = ensureAudioGraph;
  // 全局手势解锁：任意 pointerdown/keydown 时创建并 resume AudioContext（同步栈内，浏览器认可）。
  // 覆盖播放按钮、空格、耳机开关、S/D 播放句等所有入口，彻底避免接管后因 suspended 静音。
  useEffect(() => {
    const unlock = () => {
      const g = audioEnsureRef.current && audioEnsureRef.current();
      if (g && g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
    };
    const opts = { capture: true, passive: true };
    window.addEventListener('pointerdown', unlock, opts);
    window.addEventListener('keydown', unlock, opts);
    window.addEventListener('click', unlock, opts);
    return () => {
      window.removeEventListener('pointerdown', unlock, opts);
      window.removeEventListener('keydown', unlock, opts);
      window.removeEventListener('click', unlock, opts);
    };
  }, []);
  const undoRef = React.useRef([]);      // 撤销/重做栈：保存字幕快照
  const redoRef = React.useRef([]);
  const lyricEditRef = React.useRef({ id: null, at: 0 }); // 文本行改字：连续输入合并为一条 undo
  const kbRef = React.useRef(null);      // 键盘快捷键：始终持有最新闭包
  const p = project;
  const projRef = React.useRef(p); projRef.current = p; // 始终指向最新工程，供工程设置 undo 使用
  const fps = (p && p.settings && p.settings.fps) || 30;
  const tcFormat = (p && p.settings && p.settings.tcFormat) || 'smpte';
  const cv = canvasOf(p);
  const projectMode = modeOf(p);
  // 时间码显示：SMPTE 帧码（帧级）/ 秒.厘秒；与后端 qc_engine.sec_to_tc 同源对拍
  const tc = (sec) => tcFormat === 'seconds' ? fmt(sec) : secToTC(sec, fps);
  const duration = p ? (p.duration || Math.max(0, ...(p.subtitles || []).map(s => s.end))) : 0;
  const _mediaNameLower = (p && (p.media?.name || p.media?.fileName) || '').toLowerCase();
  const _isVideo = !!((p && p.media?.type || '').startsWith('video') || /\.(mp4|mov|mkv|webm|avi)$/.test(_mediaNameLower));

  // 素材源：工程 mediaId -> 后端下载接口；本地临时绑定用 blob URL
  useEffect(() => {
    const mid = p && p.media && p.media.mediaId;
    if (mid) {
      if (localUrlRef.current) { URL.revokeObjectURL(localUrlRef.current); localUrlRef.current = ''; }
      setMediaUrl('/api/media/download?id=' + encodeURIComponent(mid));
      setMediaError('');
    } else if (!localUrlRef.current) {
      setMediaUrl('');
    }
  }, [p && p.id, p && p.media && p.media.mediaId]);

  // 系统字体：从后端枚举本机真实字体，同时拿到随软件分发的内置字体清单
  useEffect(() => {
    let alive = true;
    api.fontsFull().then(({ fonts, bundled, aliases, labels }) => {
      if (!alive) return;
      // 字体别名/标签以后端为单一真源；未下发时用 font-utils 内置兜底值
      if (aliases || labels) configureFontMappings({ aliases, labels });
      if (fonts.length) setSystemFonts(fonts);
      if (bundled.length) setBundledFonts(bundled);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // 波形数据：挂载音源后异步加载，供时间轴真实波形与选区打点
  useEffect(() => {
    if (!mediaUrl) { setWaveform(null); return; }
    const mid = p && p.media && p.media.mediaId;
    if (!mid) { setWaveform(null); return; }
    let alive = true;
    api.waveform(mid).then(w => {
      if (!alive) return;
      setWaveform(w);
      // 空工程挂载音频后，时间轴总长跟随音频实际时长，避免只显示默认 60 秒
      const cur = projRef.current;
      const wd = w && w.duration;
      const hasSubs = cur && ((cur.subtitles || []).length > 0 || (cur.tracks || []).some(t => (t.subs || []).length));
      if (cur && wd > 0 && !hasSubs && (!cur.duration || Math.abs(cur.duration - 60) < 0.01 || cur.duration < wd)) {
        const next = { ...cur, duration: wd, media: { ...(cur.media || {}), duration: wd } };
        setProject(next);
        if (!isDraft) { api.saveProject(next).then(() => setDirty(false)).catch(() => {}); }
      }
    }).catch(() => { if (alive) setWaveform(null); });
    return () => { alive = false; };
    // mediaUrl 由上面的 effect 异步设置：首次挂载时为空会导致本 effect 提前 return，
    // 必须把它加入依赖，等音源就绪后重新触发，否则真实波形永远加载不到
  }, [p && p.media && p.media.mediaId, mediaUrl]);

  // 视频缩略胶片条：离屏 video 抽 N 帧，与字幕轨同步；无视频时清空
  useEffect(() => {
    if (!_isVideo || !mediaUrl || !duration) { setFilmstrip([]); return; }
    let alive = true;
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    const N = 16;
    v.src = mediaUrl;
    const grab = () => {
      if (!alive) return;
      const frames = [];
      const c = document.createElement('canvas');
      const w = 96, h = 54; c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      let i = 0;
      const step = () => {
        if (!alive) return;
        if (i >= N || v.duration && i / N * v.duration > v.duration) { if (alive) setFilmstrip(frames); return; }
        const t = Math.min((v.duration || duration) - 0.05, i / N * (v.duration || duration));
        const onSeek = () => {
          try { ctx.drawImage(v, 0, 0, w, h); frames.push(c.toDataURL('image/jpeg', 0.5)); } catch (e) {}
          i++; seekNext();
        };
        const seekNext = () => {
          if (!alive || i >= N) { if (alive) setFilmstrip(frames); return; }
          const nt = Math.min((v.duration || duration) - 0.05, i / N * (v.duration || duration));
          v.onseeked = null; v.onseeked = onSeek;
          try { v.currentTime = nt; } catch (e) { setFilmstrip(frames); }
        };
        v.onseeked = onSeek;
        try { v.currentTime = t; } catch (e) { setFilmstrip(frames); }
      };
      step();
    };
    if (v.readyState >= 2) grab();
    else v.onloadeddata = () => { if (alive) grab(); };
    return () => { alive = false; v.onseeked = null; v.onloadeddata = null; try { v.src = ''; } catch (e) {} };
  }, [_isVideo, mediaUrl, duration]);

  useEffect(() => { timeRef.current = time; }, [time]);
  useEffect(() => { loopRef.current = loop; }, [loop]);

  // 播放：以媒体时钟为准；先 seek 到走码线位置，seeked 后再 play，保证音画同步
  useEffect(() => {
    if (!playing) return;
    const el = mediaRef.current;
    const hasMedia = !!(el && mediaUrl);
    let raf = 0, last = performance.now();
    let mediaReady = !hasMedia;
    let cancelled = false;
    audioClockFailedRef.current = false;   // 每次开始播放先假定音频时钟可用

    const begin = () => {
      if (cancelled) return;
      mediaReady = true;
      last = performance.now();
      if (el) {
        try { el.volume = muted ? 0 : volume; } catch (e) {}
        // 出声前确保 Web Audio 图已建立并 resume（若电平表 effect 尚未建图）
        const g = audioEnsureRef.current && audioEnsureRef.current();
        if (g && g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
        const pr = el.play();
        // 自动播放被拦截时不要卡死：切到虚拟时钟继续走码，打点照常可用（只是没声音）
        if (pr && pr.catch) pr.catch(() => {
          audioClockFailedRef.current = true;
          last = performance.now();
          setMediaError('浏览器阻止了音频自动播放，已切换为无声走码；点播放键重试出声');
        });
      }
    };
    const doSeek = () => {
      const dur = (el && isFinite(el.duration)) ? el.duration : 0;
      const target = Math.max(0, Math.min(timeRef.current || 0, dur ? dur - 0.02 : 1e9));
      if (!el || Math.abs(el.currentTime - target) <= 0.02) { begin(); return; }
      const onSeeked = () => { el.removeEventListener('seeked', onSeeked); begin(); };
      el.addEventListener('seeked', onSeeked, { once: true });
      try { el.currentTime = target; }
      catch (e) { el.removeEventListener('seeked', onSeeked); begin(); }
    };
    if (hasMedia) {
      if (el.readyState < 1) el.addEventListener('loadedmetadata', doSeek, { once: true });
      else doSeek();
      // 音频元数据迟迟不来（素材损坏/加载失败）：兜底切虚拟时钟，别让打点卡在 0
      const kick = setTimeout(() => {
        if (!cancelled && !mediaReady) {
          audioClockFailedRef.current = true;
          mediaReady = true;
          last = performance.now();
          setMediaError('音频加载超时，已切换为无声走码');
        }
      }, 600);
      pendingKickRef.current = kick;
    }

    const tick = (now) => {
      if (cancelled) return;
      const dt = (now - last) / 1000; last = now;
      if (!mediaReady) { raf = requestAnimationFrame(tick); return; } // seek 未就绪，不推进时间
      // 音频时钟不可用（被拦截/加载失败）时用虚拟时钟推进，避免播放头卡在 0 导致打点失效
      const useVirtual = !hasMedia || audioClockFailedRef.current || (el && el.paused);
      let t = useVirtual ? timeRef.current + dt : (el.currentTime || 0);
      if (duration > 0 && t >= duration) {
        if (loopRef.current) {
          // 循环：媒体与走码线一起回到 0 继续播
          t = 0;
          timeRef.current = 0;
          if (hasMedia) { try { el.currentTime = 0; } catch (e) {} }
        } else {
          setPlaying(false); return;
        }
      }
      timeRef.current = t;
      setTime(t);
      // 选区播放：到达终点即停，不依赖循环开关
      const stopAt = stopAtRef.current;
      if (stopAt != null && t >= stopAt) {
        stopAtRef.current = null;
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (pendingKickRef.current) { clearTimeout(pendingKickRef.current); pendingKickRef.current = null; }
      if (el) { el.pause(); el.removeEventListener('seeked', doSeek); el.removeEventListener('loadedmetadata', doSeek); }
    };
  }, [playing, duration, mediaUrl]);

  // 暂停状态下拖动/逐帧 -> 同步素材播放位置；素材异步加载完成后再对齐一次
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !mediaUrl) return;
    const sync = () => {
      if (playing) return;
      const t = timeRef.current || 0;
      if (Math.abs(el.currentTime - t) > 0.05) {
        try { el.currentTime = t; } catch (e) {}
      }
    };
    sync();
    if (el.readyState < 1) el.addEventListener('loadedmetadata', sync, { once: true });
    return () => el.removeEventListener('loadedmetadata', sync);
  }, [time, playing, mediaUrl]);

  useEffect(() => { const el = mediaRef.current; if (el) el.volume = muted ? 0 : volume; }, [volume, muted]);

  // 音频电平表：Web Audio AnalyserNode 接媒体元素，播放时采样 RMS。一个元素只能接管一次，故缓存 graph。
  useEffect(() => {
    if (!playing || !mediaUrl) { setMeter(0); setSpectrum(null); return; }
    const el = mediaRef.current;
    if (!el) return;
    let raf = 0, alive = true;
    try {
      const g = ensureAudioGraph();
      if (!g) return;
      if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
      if (!g.freqBuf) g.freqBuf = new Uint8Array(g.analyser.frequencyBinCount);
      g.tick = 0;
      const sample = () => {
        if (!alive) return;
        // 兜底：一旦 ctx 因浏览器策略挂起，持续尝试 resume（配合全局手势解锁，确保接管后不静音）
        if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
        g.analyser.getByteTimeDomainData(g.buf);
        let sum = 0;
        for (let i = 0; i < g.buf.length; i++) { const v = (g.buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / g.buf.length);
        setMeter(Math.min(1, Math.max(0, rms * 3.2)));
        // 频谱：对数分 16 段，每 2 帧更新一次，避免高频 setState 拖慢时间轴
        if (++g.tick % 2 === 0) {
          g.analyser.getByteFrequencyData(g.freqBuf);
          const bars = [];
          for (let i = 0; i < 16; i++) {
            const lo = Math.floor(Math.pow(i / 16, 2) * 96);
            const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / 16, 2) * 96));
            let mx = 0;
            for (let j = lo; j < hi; j++) mx = Math.max(mx, g.freqBuf[j] || 0);
            bars.push(Math.round(mx / 255 * 100));
          }
          setSpectrum(bars);
        }
        raf = requestAnimationFrame(sample);
      };
      raf = requestAnimationFrame(sample);
    } catch (e) { /* 某些环境不允许接管，电平表保持静默，不影响播放 */ }
    return () => { alive = false; cancelAnimationFrame(raf); setMeter(0); setSpectrum(null); };
  }, [playing, mediaUrl, ensureAudioGraph]);

  // 编辑器内直接导入音频/视频：先本地可播，再上传后端写回工程，保证重开工程仍有声音
  const bindLocalMedia = async (file) => {
    if (!file) return;
    setMediaError('');
    if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
    const url = URL.createObjectURL(file);
    localUrlRef.current = url;
    setMediaUrl(url);
    try {
      const up = await api.uploadMedia(file);
      const updated = { ...p, media: { ...(p.media || {}), name: file.name, fileName: file.name,
        type: file.type, duration: p.duration || 0, mediaId: up.id } };
      setProject(updated);
      if (!isDraft) { await api.saveProject(updated); setDirty(false); }
      // 草稿态只更新内存/草稿快照，不落盘；显式保存时才成为正式工程
    } catch (e) {
      setMediaError('本地可播放；上传后端失败，重开工程后会丢失声音：' + e.message);
    }
  };

  // 内置字体通过 @font-face 加载进浏览器后，canvas 预览才能识别它们；
  // 加载完成触发一次重绘，避免首帧还停留在回退字体。
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    loadBundledFonts().then(() => setFontsReady(true));
  }, []);

  useEffect(() => {
    const c = canvasRef.current; if (!c || !p) return;
    drawSubtitleCanvas(c, p, time, () => setCardImgTick(t => t + 1));
  }, [time, p, fontsReady, cardImgTick]);

  // 从 QC 跳转定位
  useEffect(() => {
    if (!p) return;
    const t = sessionStorage.getItem('abusub.jump');
    if (t != null) {
      setTime(Number(t) || 0); setPlaying(false);
      sessionStorage.removeItem('abusub.jump');
    }
  }, [p && p.id]);

  // ---- 字幕编辑（跟随当前轨道：主轨写 subtitles，副轨写 tracks[].subs）----
  const curTrack = () => activeTrackId === '__main__' ? null : (p.tracks || []).find(t => t.id === activeTrackId);
  const subsFor = (trackId) => trackId === '__main__' ? (p.subtitles || [])
    : ((p.tracks || []).find(t => t.id === trackId)?.subs || []);
  const isProjTrack = () => { const t = curTrack(); return !!(t && t.filter && !(t.subs || []).length); };
  const activeSubs = () => subsFor(activeTrackId);
  const setSubsOn = (trackId, subs) => {
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === trackId ? { ...t, subs } : t) });
  };
  const patchSubs = (fn, record = true) => {
    if (isProjTrack()) return; // 投影轨字幕归主轨，不在本轨就地改
    const trackId = activeTrackId;
    const before = subsFor(trackId);
    const subs = fn(before);
    if (record) { undoRef.current.push({ trackId, subs: before }); if (undoRef.current.length > 60) undoRef.current.shift(); redoRef.current = []; }
    setSubsOn(trackId, subs);
    setDirty(true);
  };
  const undo = () => {
    if (!undoRef.current.length) return;
    const snap = undoRef.current.pop();
    if (snap.settings) { // 工程设置快照
      redoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      applySettings(snap.settings);
      return;
    }
    redoRef.current.push({ trackId: snap.trackId, subs: subsFor(snap.trackId) });
    setSubsOn(snap.trackId, snap.subs);
    setDirty(true);
  };
  const redo = () => {
    if (!redoRef.current.length) return;
    const snap = redoRef.current.pop();
    if (snap.settings) { // 工程设置快照
      undoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      applySettings(snap.settings);
      return;
    }
    undoRef.current.push({ trackId: snap.trackId, subs: subsFor(snap.trackId) });
    setSubsOn(snap.trackId, snap.subs);
    setDirty(true);
  };
  // 应用一份工程设置快照（不改 undo 栈，供 undo/redo 直接恢复）
  const applySettings = (settings) => {
    const next = { ...(projRef.current?.settings || {}), ...settings };
    setProject(prev => ({ ...prev, settings: next }));
    if ('previewBg' in next) setPreviewBg(next.previewBg || 'black');
    setDirty(true);
  };
  const settingsDragRef = React.useRef(null); // 连续拖动（range）合并为一条 undo
  // 工程设置修改：record 控制是否进撤销栈；live 用于 range 连续拖动
  const patchSettings = (patch, opts = {}) => {
    const live = opts.live === true;
    const record = opts.record !== false;
    if (live && !settingsDragRef.current) settingsDragRef.current = { ...(projRef.current?.settings || {}) };
    if (record && !live) {
      undoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      if (undoRef.current.length > 60) undoRef.current.shift();
      redoRef.current = [];
    }
    const next = { ...(projRef.current?.settings || {}), ...patch };
    setProject(prev => ({ ...prev, settings: next }));
    if ('previewBg' in patch) setPreviewBg(patch.previewBg);
    setDirty(true);
  };
  const commitSettingsDrag = () => {
    if (!settingsDragRef.current) return;
    undoRef.current.push({ settings: settingsDragRef.current });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    settingsDragRef.current = null;
  };
  const patchStyle = (patch) => {
    const cur = { ...DEFAULT_STYLE, ...(p.style || {}) };
    const next = { ...cur, ...patch };
    // 有特效配方时，把基础调节同步回 fx，保证预览=导出=烧录一致
    if (cur.fx && cur.fx.constructor === Object) {
      const fx = { ...cur.fx };
      if ('primary' in patch) fx.fill = patch.primary;
      if ('secondary' in patch) fx.secondary = patch.secondary;
      if ('outline' in patch || 'outlineWidth' in patch) {
        const strokes = (fx.strokes || []).map((s, i) => ({ ...s }));
        if (!strokes.length) strokes.push({ c: patch.outline || '#000000', w: patch.outlineWidth != null ? patch.outlineWidth : 4 });
        else {
          if ('outline' in patch) strokes[0].c = patch.outline;
          if ('outlineWidth' in patch) strokes[0].w = patch.outlineWidth;
        }
        fx.strokes = strokes;
      }
      if ('kind' in patch) fx.karaoke = patch.kind === 'karaoke';
      if ('fontFamily' in patch) fx.fontFamily = patch.fontFamily;
      if ('fontWeight' in patch) fx.bold = patch.fontWeight !== 'normal';
      next.fx = fx;
    }
    setProject({ ...p, style: next });
    setDirty(true);
  };
  const patchCanvas = (patch) => {
    const next = { ...cv, ...patch };
    patchSettings({ canvas: next, resolution: canvasRes(next) });
  };
  // 片头/片尾卡片：只改工程字段，预览与导出都从同一份数据读
  const patchCard = (which, patch) => {
    const base = which === 'intro' ? DEFAULT_INTRO : DEFAULT_OUTRO;
    const next = { ...base, ...(p[which] || {}), ...patch };
    setProject({ ...p, [which]: next });
    setDirty(true);
  };
  const applyTemplate = (tpl) => {
    const next = { ...DEFAULT_STYLE, ...tpl.style };
    // 基础模板写入 style 时同步 fx 的字体，避免预览走 fx.fontFamily、导出走 style.fontFamily 不同步
    if (next.fx && next.fx.constructor === Object) {
      next.fx = { ...next.fx, fontFamily: next.fontFamily };
    }
    setProject({ ...p, templateId: tpl.id, style: next });
    setDirty(true);
  };
  const applyFx = (tpl) => {
    const nextStyle = fxToStyle(tpl);
    setProject({ ...p, templateId: tpl.id, style: { ...DEFAULT_STYLE, ...nextStyle } });
    setDirty(true);
  };
  const applyLayout = (tpl) => {
    // 排版模板 = 一整套成品版式参数，写入 style；预览与导出共用同一份
    const nextStyle = layoutToStyle(tpl);
    setProject({ ...p, templateId: tpl.id, style: { ...DEFAULT_STYLE, ...nextStyle } });
    setDirty(true);
    if (tpl.dual && !(p.subtitles || []).some(s => s.translation)) {
      // 双语模板提示去填写译文（不阻塞套用）
      setTimeout(() => { if (window.confirm('这是双语排版。当前工程还没有译文，是否打开「双语翻译」填写？')) go('/bilingual'); }, 80);
    }
  };
  // ===== 多轨 / 场景模板操作 =====
  const applyScene = (tpl) => {
    const next = applySceneTemplate(p, tpl.id);
    setProject(next); setDirty(true);
    setActiveTrackId(next.tracks[0] ? next.tracks[0].id : '__main__');
  };
  const patchTrack = (id, patch) => {
    setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === id ? { ...t, ...patch } : t) });
    setDirty(true);
  };
  const patchTrackStyle = (id, patch) => {
    setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === id
      ? { ...t, style: { ...(t.style || {}), ...patch } } : t) });
    setDirty(true);
  };
  const openAddTrackDialog = (role = 'caption') => {
    setNewTrackRole(role); setNewTrackName(''); setShowAddTrack(true);
  };
  const confirmAddTrack = () => {
    const fallback = newTrackRole === 'sticker' ? '图片 / 视频轨' : '字幕轨';
    const name = newTrackName.trim() || (fallback + ' ' + ((p.tracks || []).length + 1));
    const t = makeTrack({ name, role: newTrackRole });
    setProject({ ...p, multiTrack: true, tracks: [...(p.tracks || []), t] });
    setActiveTrackId(t.id); setEditId(null); setLeftTab('lyrics');
    setShowAddTrack(false);
    setDirty(true);
  };
  const removeTrack = (id) => {
    if (!window.confirm('删除这条轨道？主字幕数据不受影响。')) return;
    setProject({ ...p, tracks: (p.tracks || []).filter(t => t.id !== id) });
    if (activeTrackId === id) setActiveTrackId('__main__');
    setDirty(true);
  };
  // ===== 贴纸（图片标识）=====
  const uploadSticker = async (file) => {
    if (!file) return;
    try {
      const up = await api.uploadMedia(file);
      const stk = { id: 'stk-' + Date.now().toString(36), mediaId: up.id, name: file.name,
        x: 0.5, y: 0.2, w: 0.16, h: 0, start: 0, end: Math.max(5, duration || 5), opacity: 1, enabled: true };
      setProject({ ...p, stickers: [...(p.stickers || []), stk] });
      setActiveStickerId(stk.id); setDirty(true);
    } catch (e) { alert('贴纸上传失败：' + (e.message || e)); }
  };
  const patchSticker = (id, patch) => {
    setProject({ ...p, stickers: (p.stickers || []).map(s => s.id === id ? { ...s, ...patch } : s) });
    setDirty(true);
  };
  const removeSticker = (id) => {
    setProject({ ...p, stickers: (p.stickers || []).filter(s => s.id !== id) });
    if (activeStickerId === id) setActiveStickerId(null);
    setDirty(true);
  };
  // 编辑菜单注入的轨道/贴纸动作；返回 true 表示已处理（不再按路由跳转）
  const stickerFileRef = React.useRef(null);
  const mediaImportRef = React.useRef(null);
  const subtitleImportRef = React.useRef(null);
  // 文件 > 导入字幕文件：优先走后端单一真源（自产格式全部可回读），旧 parseAny 仅离线降级兜底
  const importSubtitleFile = async (file) => {
    if (!file) return;
    try {
      const txt = await file.text();
      let rows = [], source = '';
      try {
        rows = await api.parseSubtitle(file.name, txt, fps || 30);
        if (rows.length) source = '后端引擎';
      } catch (e) { /* 后端不可用/不支持：落到前端降级 */ }
      if (!rows.length) source = '本地引擎';
      if (!rows.length) rows = parseSubtitleText(txt, duration);
      if (!rows.length) { setLyricMsg('未能从文件中解析出字幕：' + file.name); return; }
      patchSubs(() => rows, true);
      setWordRowId(rows[0].id); setTime(0); setPlaying(false);
      setLyricMsg('已导入字幕文件 ' + file.name + ' · ' + rows.length + ' 行（' + (source || '本地解析')
        + '，保留原时间码与逐字时间戳）');
    } catch (e) { setLyricMsg('字幕文件解析失败：' + (e.message || e)); }
  };
  const handleEditAction = (act) => {
    // 编辑 > 剪贴板 / 行编辑：与键盘快捷键走同一组函数
    if (act === 'act:copy') { copyRow(); return true; }
    if (act === 'act:cut') { cutRow(); return true; }
    if (act === 'act:paste') { pasteRow(); return true; }
    if (act === 'act:addSub') { addSub(); return true; }
    if (act === 'act:delSub') { if (editId) delSub(editId); return true; }
    if (act === 'act:mergeNext') { if (editId) mergeWithNext(editId); return true; }
    if (act === 'act:splitAt') { if (editId) splitAt(editId); return true; }
    if (act === 'act:findReplace') { setInspector('tools'); return true; }
    if (act === 'act:addCaptionTrack') { openAddTrackDialog('caption'); return true; }
    if (act === 'act:addImageTrack') { openAddTrackDialog('sticker'); return true; }
    if (act === 'act:openTrackMgr') { setInspector('track'); return true; }
    if (act === 'act:openCanvas') { setShowCanvas(true); return true; }
    // 文件 > 导入：触发隐藏文件选择器，绑定既有处理逻辑
    if (act === 'act:importMedia') { mediaImportRef.current?.click(); return true; }
    if (act === 'act:importSubtitle') { subtitleImportRef.current?.click(); return true; }
    // 顶部「工具」菜单：在右侧属性区单独显示对应可编辑内容
    if (act === 'act:inspectorWord') { setInspector('mode'); return true; }
    if (act === 'act:timeCalib') { setInspector('tools'); return true; }
    if (act === 'act:inspectorQc') { setInspector('qc'); return true; }
    if (act === 'act:shortcuts') { setShowShortcuts(true); return true; }
    if (act === 'act:autoTiming') { autoTiming(); return true; }
    if (act === 'act:fullscreen') { toggleStageFullscreen(); return true; }
    return false;
  };
  const saveAsTemplate = async () => {
    const name = window.prompt('给这个样式模板起个名字：', (p.name || '我的样式') + ' · ' + MODES.find(m => m.id === projectMode)?.name.replace('模式', ''));
    if (!name) return;
    const tpl = { id: 'user-' + Math.random().toString(36).slice(2, 10), mode: projectMode,
      name: name.slice(0, 40), desc: '自定义模板', style: { ...DEFAULT_STYLE, ...(p.style || {}) } };
    try { await saveTemplate(tpl); alert('已保存到系统模板库'); }
    catch (e) { alert('保存模板失败：' + e.message); }
  };
  const allTemplates = [...BUILTIN_TEMPLATES.filter(t => t.mode === projectMode), ...customTemplates.filter(t => t.mode === projectMode)];
  const switchMode = (m) => {
    if (m === 'live') { go('/live'); return; }
    if (m === projectMode) return;
    setProject({ ...p, mode: m });
    setDirty(true);
  };
  const switchTrack = (id) => { setActiveTrackId(id); setEditId(null); setSubFilter(''); };
  // 点击时间轴字幕片段：切到所在轨道、选中该行，右侧属性区显示这行的属性（而非轨道管理）
  const selectClip = (trackId, id) => {
    if (trackId !== activeTrackId) setActiveTrackId(trackId);
    setEditId(id);
    setInspector('sub');
    const row = (trackId === '__main__' ? (p.subtitles || []) : ((p.tracks || []).find(t => t.id === trackId)?.subs || []))
      .find(s => s.id === id);
    if (row) { setTime(row.start + 0.01); setPlaying(false); }
  };
  const editText = (id, text) => patchSubs(ss => ss.map(s => s.id === id ? { ...s, text } : s));
  const editTime = (id, field, val) => patchSubs(ss => ss.map(s => {
    if (s.id !== id) return s;
    const v = Math.max(0, Number(val) || 0);
    const next = { ...s, [field]: v };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4); // 保证最短一帧
    return next;
  }));
  const nudge = (id, field, frames) => patchSubs(ss => ss.map(s => {
    if (s.id !== id) return s;
    const v = Math.max(0, s[field] + frames / fps);
    const next = { ...s, [field]: +v.toFixed(4) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const addSub = () => {
    const st = Math.min(time, duration);
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: +st.toFixed(4),
      end: +(st + 2).toFixed(4), text: '新字幕', syllables: [] };
    patchSubs(ss => [...ss, s].sort((a, b) => a.start - b.start));
    setEditId(s.id);
  };
  const delSub = (id) => { patchSubs(ss => ss.filter(s => s.id !== id)); if (editId === id) setEditId(null); };
  // ===== 字幕行剪贴板（Ctrl+X / C / V，与 Premiere 编辑菜单一致）=====
  // 存完整行深拷贝（含逐字时间戳 / 双语 / speaker / 特效），粘贴时按播放头重新定位并整体平移时间
  const clipRef = React.useRef(null);
  const targetRow = () => activeSubs().find(s => s.id === editId) || null;
  const copyRow = () => {
    const s = targetRow();
    if (!s) return false;
    clipRef.current = JSON.parse(JSON.stringify(s));
    return true;
  };
  const cutRow = () => {
    const s = targetRow();
    if (!s) return false;
    clipRef.current = JSON.parse(JSON.stringify(s));
    patchSubs(ss => ss.filter(x => x.id !== s.id)); // 一次 undo 记录：删除即剪切
    setEditId(null);
    return true;
  };
  const pasteRow = () => {
    const c = clipRef.current;
    if (!c) return false;
    const at = Math.min(time, duration);
    const len = Math.max(1 / fps, (Number(c.end) || 0) - (Number(c.start) || 0));
    const delta = at - (Number(c.start) || 0);
    const shift = (t) => t == null ? t : +Math.max(0, (Number(t) || 0) + delta).toFixed(4);
    const row = {
      ...JSON.parse(JSON.stringify(c)),
      id: 's-' + Math.random().toString(36).slice(2, 10),
      start: +at.toFixed(4),
      end: +Math.max(at + 1 / fps, at + len).toFixed(4),
      syllables: (c.syllables || []).map(w => ({ ...w, start: shift(w.start), end: shift(w.end) })),
    };
    patchSubs(ss => [...ss, row].sort((a, b) => (a.start || 0) - (b.start || 0)));
    setEditId(row.id);
    setTime(at);
    return true;
  };
  // 转到当前字幕期间的入点/出点：优先选中行，其次播放头所在行
  const currentRow = () => {
    const subs = activeSubs();
    if (!subs.length) return null;
    const t = timeRef.current;
    return subs.find(s => s.id === editId)
      || subs.find(s => t >= (Number(s.start) || 0) && t <= (Number(s.end) || 0))
      // 兜底：播放头之前最近一行的结束 / 之后第一行，保证按钮始终可用
      || [...subs].reverse().find(s => t > (Number(s.end) || 0))
      || subs[0]
      || null;
  };
  const gotoIn = () => {
    const row = currentRow(); if (!row) return;
    const t = Math.max(0, +row.start || 0);
    setPlaying(false); timeRef.current = t; setTime(t);
  };
  const gotoOut = () => {
    const row = currentRow(); if (!row) return;
    const t = Math.min(duration || 1e9, +row.end || 0);
    setPlaying(false); timeRef.current = t; setTime(t);
  };
  // 选区播放：从 from 播到 to 自动停。反复听当前句 / 行尾用。
  const playRegion = (from, to) => {
    const a = Math.max(0, +from || 0);
    const b = Math.min(duration || 1e9, Math.max(a + 0.05, +to || a + 1));
    stopAtRef.current = +b.toFixed(4);
    timeRef.current = a;
    setTime(a);
    setPlaying(true);
  };
  // 播放当前行 / 行尾 500ms / 前后微调，供快捷键与按钮共用
  const playCurrentLine = () => {
    const subs = activeSubs();
    const row = subs.find(s => s.id === editId) || subs.find(s => timeRef.current >= s.start && timeRef.current <= s.end);
    if (!row) return;
    playRegion(Math.max(0, row.start - 0.05), Number(row.end) + 0.05);
  };
  const playLineTail = () => {
    const subs = activeSubs();
    const row = subs.find(s => s.id === editId) || subs.find(s => timeRef.current >= s.start && timeRef.current <= s.end);
    if (!row) return;
    playRegion(Math.max(0, Number(row.end) - 0.5), Number(row.end) + 0.05);
  };
  const nudgeTime = (delta) => {
    const t = +Math.max(0, Math.min(duration || 1e9, timeRef.current + delta)).toFixed(4);
    stopAtRef.current = null; timeRef.current = t; setTime(t); setPlaying(false);
  };
  // 波形选区打点：在时间轴拖拽一段 -> 新增字幕行，文字留空待填
  const addSubFromRegion = (a, b) => {
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: +a.toFixed(4),
      end: +Math.max(b, a + 1 / fps).toFixed(4), text: '', effect: '', speaker: '', syllables: [] };
    patchSubs(ss => [...ss, s].sort((x, y) => x.start - y.start));
    setEditId(s.id); setTime(a + 0.01); setPlaying(false);
  };
  // 画布文字工具：在当前时间点、点击位置新建字幕（带归一化 box）
  const createSubOnCanvas = (x, y) => {
    if (isProjTrack()) return null;
    const a = +time.toFixed(4);
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: a,
      end: +Math.max(a + 2, a + 2).toFixed(4), text: '', effect: '', speaker: '', syllables: [],
      box: { x, y, scale: 1 } };
    patchSubs(ss => [...ss, s].sort((p, q) => p.start - q.start));
    setEditId(s.id); setPlaying(false);
    return s.id;
  };
  // 画布文字工具：改字幕 box（函数式更新，避免拖动时闭包捕获旧 project）
  const patchSubBox = (id, patch) => {
    setProject(prev => {
      if (!prev) return prev;
      const apply = arr => (arr || []).map(s => s.id === id
        ? { ...s, box: { x: 0.5, y: 0.5, scale: 1, ...(s.box || {}), ...patch } } : s);
      if (activeTrackId === '__main__') return { ...prev, subtitles: apply(prev.subtitles) };
      return { ...prev, tracks: (prev.tracks || []).map(t => t.id === activeTrackId ? { ...t, subs: apply(t.subs) } : t) };
    });
    setDirty(true);
  };
  // 画布文字工具：改字幕文字
  const setSubTextOnCanvas = (id, text) => patchSubs(ss => ss.map(s => s.id === id ? { ...s, text } : s));
  // ===== 逐字时间数据（按字均分 / 数值微调，写 syllables，预览/导出自动跟随）=====
  const autoSplitSyllables = (row) => {
    const chars = Array.from(row.text || '');
    if (!chars.length) return [];
    const st = Number(row.start) || 0;
    const en = Math.max(st + 0.1, Number(row.end) || st + 1);
    const step = (en - st) / chars.length;
    return chars.map((c, i) => ({ text: c, start: +(st + i * step).toFixed(4), end: +(st + (i + 1) * step).toFixed(4) }));
  };
  // 文本工作台：粘贴后时间留空，等「自动打轴」配时间；自带时间码的 SRT/VTT/LRC 保留原时间
  const importLyrics = (text, auto = false) => {
    let rows = parseSubtitleText(text, duration);
    if (!rows.length) { if (!auto) setLyricMsg('没解析出文本，请按每行一句填写'); return; }
    const hasClock = /\d{1,2}:\d{1,2}/.test(text);
    rows = hasClock
      ? rows.map(r => ({ ...r, syllables: (r.syllables || []).length > 1 ? r.syllables : autoSplitSyllables(r) }))
      : rows.map(r => ({ ...r, start: null, end: null, syllables: [] }));
    patchSubs(() => rows, !auto); // 自动导入不记入 undo 栈，避免每敲一个字都产生一条历史
    setLyricMsg('已导入 ' + rows.length + ' 行' + (hasClock ? '（保留原时间码）' : '（时间留空，点「⚡ 自动打轴」配时间）'));
    if (!auto) { setWordRowId(rows[0].id); setTime(0); setPlaying(false); }
  };
  // 自动打轴：歌词文本 + 已挂载音频 -> 后端识别并对齐出每行/每字时间，写回当前轨道
  const autoTiming = async () => {
    // 从工具菜单触发时先回到「文本」页并展开粘贴区，保证进度与结果提示可见
    setLeftTab('lyrics'); setPasteCollapsed(false);
    if (autoTimingBusy) { noticeAlert('自动打轴正在运行中，请等待完成'); return; }
    const fail = (msg) => { setLyricMsg(msg); noticeAlert(msg); };
    if (isProjTrack()) { fail('投影轨不单独打轴，请在主字幕轨操作'); return; }
    const rows = activeSubs();
    if (!rows.length) { fail('请先粘贴文本（或先用「AI 语音识别」听写），再点自动打轴'); return; }
    const mid = p && p.media && p.media.mediaId;
    if (!mid) { fail('请先点「导入音频」挂载素材，再自动打轴'); return; }
    setAutoTimingBusy(true);
    setLyricMsg('自动打轴中：正在识别音频并对齐歌词…');
    try {
      const data = await api.alignLyrics(p.id,
        rows.map(s => ({ id: s.id, text: s.text || '' })),
        null, null, (pct, label) => setLyricMsg(label || '自动打轴中…'));
      const byId = {};
      (data.lines || []).forEach(l => { if (l.id != null) byId[l.id] = l; });
      let filled = 0;
      const next = rows.map(s => {
        const l = byId[s.id];
        if (!l || l.start == null || l.end == null) return s;
        filled++;
        return { ...s, start: l.start, end: l.end,
          syllables: (l.syllables || []).map(w => ({ ...w })) };
      });
      if (filled) { patchSubs(() => next, true); const msg = '自动打轴完成：' + filled + ' 行已写入时间，可继续手动微调'; setLyricMsg(msg); noticeAlert(msg); }
      else { const msg = '自动打轴未匹配到歌词，请检查音频与文本是否对应'; setLyricMsg(msg); noticeAlert(msg); }
    } catch (e) {
      const msg = '自动打轴失败：' + (e.message || String(e)); setLyricMsg(msg); noticeAlert(msg);
    } finally {
      setAutoTimingBusy(false);
    }
  };
  // 文本工作台：就地改字，字数不变时保留已打好的逐字时间，字数变了才按新字均分；未打点的行保持留空
  const editLyricText = (id, text) => {
    // 同一行 800ms 内的连续敲字合并为一条 undo：首次记录改前快照，后续沿用，不每敲一字压一条
    const now = Date.now();
    const last = lyricEditRef.current;
    const merge = last.id === id && (now - last.at) < 800;
    lyricEditRef.current = { id, at: now };
    patchSubs(ss => ss.map(s => {
      if (s.id !== id) return s;
      const chars = Array.from(text || '');
      if (!isPunched(s)) return { ...s, text, syllables: [] }; // 未打点/半打点行：只改字，不动已记的时间
      const old = s.syllables || [];
      if (old.length === chars.length && old.length) return { ...s, text, syllables: old.map((w, i) => ({ ...w, text: chars[i] })) };
      const st = Number(s.start) || 0, en = Math.max(st + 0.1, Number(s.end) || st + 1);
      const step = (en - st) / Math.max(1, chars.length);
      return { ...s, text, syllables: chars.map((c, i) => ({ text: c, start: +(st + i * step).toFixed(4), end: +(st + (i + 1) * step).toFixed(4) })) };
    }), !merge);
  };
  // 改逐字后联动行时间：行 start/end 自动取首字起点、末字终点（用户要的"时间码读取打点结果"）
  const patchSyllables = (rowId, fn) => patchSubs(ss => ss.map(s => {
    if (s.id !== rowId) return s;
    const syl = fn((s.syllables || []).length ? s.syllables : autoSplitSyllables(s), s);
    if (!syl || !syl.length) return { ...s, syllables: syl };
    const first = Math.min(...syl.map(w => Number(w.start) || 0));
    const last = Math.max(...syl.map(w => Number(w.end) || 0));
    return { ...s, start: +first.toFixed(4), end: +Math.max(first + 1 / fps, last).toFixed(4), syllables: syl };
  }));
  const splitRowSyllables = (rowId) => patchSyllables(rowId, (syl, s) => autoSplitSyllables(s));
  const editWordTime = (rowId, idx, field, val) => patchSyllables(rowId, syl => syl.map((w, i) => {
    if (i !== idx) return w;
    const next = { ...w, [field]: Math.max(0, Number(val) || 0) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const nudgeWord = (rowId, idx, field, frames) => patchSyllables(rowId, syl => syl.map((w, i) => {
    if (i !== idx) return w;
    const next = { ...w, [field]: +Math.max(0, (Number(w[field]) || 0) + frames / fps).toFixed(4) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const addWordAt = (rowId, idx) => patchSyllables(rowId, syl => {
    const next = syl.map(w => ({ ...w }));
    const at = Math.min(Math.max(0, idx + 1), next.length);
    const base = next[Math.max(0, at - 1)];
    const st = base ? Number(base.end) || 0 : 0;
    next.splice(at, 0, { text: '字', start: +st.toFixed(4), end: +(st + 0.5).toFixed(4) });
    return next;
  });
  const removeWordAt = (rowId, idx) => patchSyllables(rowId, syl => syl.filter((_, i) => i !== idx));
  const editWordText = (rowId, idx, text) => patchSyllables(rowId, syl => syl.map((w, i) => i === idx ? { ...w, text } : w));
  // 时间轴块拖拽：按块所属轨道写回（ projector 轨拒绝就地改），逐字时间按比例拉伸以保持卡拉OK对齐
  const editClipTime = (trackId, id, start, end) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return; // 投影轨的字幕归主轨
    const key = trackId === '__main__' ? 'subtitles' : 'tracks';
    const before = subsFor(trackId);
    const oldS = before.find(s => s.id === id);
    if (!oldS) return;
    const oLen = Math.max(1 / fps, (oldS.end || 0) - (oldS.start || 0));
    const nLen = Math.max(1 / fps, end - start);
    const subs = before.map(s => {
      if (s.id !== id) return s;
      const syl = (s.syllables || []).map(w => ({
        ...w,
        start: +Math.max(start, start + ((w.start || 0) - (oldS.start || 0)) / oLen * nLen).toFixed(4),
        end: +Math.max(start, start + ((w.end || 0) - (oldS.start || 0)) / oLen * nLen).toFixed(4),
      }));
      return { ...s, start, end, syllables: syl };
    });
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 逐字分界线拖拽写回：更新 syllables 与整句 start/end，记 undo
  const editSylTrim = (trackId, id, start, end, syllables) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return; // 投影轨拒绝就地改
    const before = subsFor(trackId);
    const oldS = before.find(s => s.id === id);
    if (!oldS) return;
    const subs = before.map(s => s.id === id ? { ...s, start, end, syllables } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 变色起点：只改这一行的 karaDelay，记 undo；不影响字幕时间段与逐字时间
  const editKaraDelay = (trackId, id, delay) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    if (!before.some(s => s.id === id)) return;
    const subs = before.map(s => s.id === id ? { ...s, karaDelay: +Number(delay).toFixed(4) } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 消失时机：只改这一行的 karaHold，记 undo；不影响字幕时间段与逐字时间
  const editKaraHold = (trackId, id, hold) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    if (!before.some(s => s.id === id)) return;
    const subs = before.map(s => s.id === id ? { ...s, karaHold: +Number(hold).toFixed(4) } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 跨轨拖动：把某行字幕从源轨移到目标轨，时间段与逐字时间保持不变（只改归属）
  const moveClipToTrack = (fromTrackId, toTrackId, id, start, end) => {
    if (!toTrackId || fromTrackId === toTrackId) return;
    const fromSubs = subsFor(fromTrackId);
    const clip = fromSubs.find(s => s.id === id);
    if (!clip) return;
    const toSubs = subsFor(toTrackId);
    if (toSubs.some(s => s.id === id)) return; // 目标轨已有同行，避免重复
    const moved = { ...clip, start: +start.toFixed(4), end: +end.toFixed(4) };
    // 记 undo：两轨都要还原
    undoRef.current.push({ trackId: fromTrackId, subs: fromSubs });
    undoRef.current.push({ trackId: toTrackId, subs: toSubs });
    if (undoRef.current.length > 60) undoRef.current.splice(0, undoRef.current.length - 60);
    redoRef.current = [];
    const setTrackSubs = (arr, tid, subs) => tid === '__main__'
      ? { ...arr, subtitles: subs }
      : { ...arr, tracks: (arr.tracks || []).map(t => t.id === tid ? { ...t, subs } : t) };
    const readSubs = (proj, tid) => tid === '__main__' ? (proj.subtitles || []) : ((proj.tracks || []).find(t => t.id === tid)?.subs || []);
    setProject(prev => {
      let next = { ...prev,
        subtitles: (prev.subtitles || []).slice(),
        tracks: (prev.tracks || []).map(t => ({ ...t, subs: (t.subs || []).slice() })) };
      next = setTrackSubs(next, fromTrackId, readSubs(next, fromTrackId).filter(s => s.id !== id));
      next = setTrackSubs(next, toTrackId, [...readSubs(next, toTrackId), moved].sort((a, b) => (a.start || 0) - (b.start || 0)));
      return next;
    });
    setDirty(true);
  };
  // 按逐字单元把原文本切成两半：匹配 syllables 里每个字/词在原文本里的位置，
  // 保留中间空格/标点的原有归属，避免剪断后出现「上层整句、下层只剩半句字」的错配。
  const textForSyllablePart = (text, syl, side) => {
    const chars = Array.from(text || '');
    const marks = [];
    let ci = 0;
    (syl || []).forEach(w => {
      const target = Array.from(w?.text || '');
      if (!target.length) return;
      let found = -1;
      for (let i = ci; i <= chars.length - target.length; i++) {
        let ok = true;
        for (let j = 0; j < target.length; j++) { if (chars[i + j] !== target[j]) { ok = false; break; } }
        if (ok) { found = i; break; }
      }
      if (found < 0) found = Math.min(ci, Math.max(0, chars.length - target.length));
      const end = Math.min(chars.length, found + target.length);
      marks.push({ start: found, end });
      ci = end;
    });
    if (!marks.length) return chars.join('');
    return side === 'left' ? chars.slice(0, marks[marks.length - 1].end).join('') : chars.slice(marks[0].start).join('');
  };
  // 剪断点按字的中心归属；若落在字缝外（全在左/全在右），收敛到最近的字边界，
  // 保证两边都至少有一个完整字，且整句首尾与逐字时间严丝合缝。
  const splitAtSyllables = (s, at0) => {
    const arr = (s.syllables || []).filter(w => w && isFinite(Number(w.start)) && isFinite(Number(w.end)));
    if (arr.length < 2) return { at: at0, left: arr, right: [], canSplit: false };
    let at = at0;
    let left = arr.filter(w => (Number(w.start) + Number(w.end)) / 2 <= at);
    let right = arr.filter(w => (Number(w.start) + Number(w.end)) / 2 > at);
    if (!left.length || !right.length) {
      let best = 1, bestD = Infinity;
      for (let i = 1; i < arr.length; i++) {
        const d = Math.abs(Number(arr[i - 1].end) - at0);
        if (d < bestD) { bestD = d; best = i; }
      }
      at = +Number(arr[best - 1].end).toFixed(4);
      left = arr.slice(0, best);
      right = arr.slice(best);
    }
    if (left.length && right.length) {
      left = left.map((w, i) => i === left.length - 1
        ? { ...w, end: +Math.max(Number(w.start), Math.min(at, Number(w.end))).toFixed(4) } : { ...w });
      right = right.map((w, i) => i === 0
        ? { ...w, start: +Math.min(Number(w.end), Math.max(at, Number(w.start))).toFixed(4) } : { ...w });
    }
    return { at: +at.toFixed(4), left, right, canSplit: left.length > 0 && right.length > 0 };
  };
  // 时间轴双击剪断：按播放头所在位置切开，文字与逐字时间一起切，两边各自完整
  const cutClipAt = (trackId, id) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    const idx = before.findIndex(s => s.id === id);
    if (idx < 0) return;
    const s = before[idx];
    let at = +time.toFixed(4);
    if (at <= s.start + 1 / fps || at >= s.end - 1 / fps) at = +((s.start + s.end) / 2).toFixed(4); // 播放头不在块内则取中点
    const cut = splitAtSyllables(s, at);
    at = cut.at;
    let textL = s.text, textR = s.text;
    if (cut.canSplit) {
      textL = textForSyllablePart(s.text, cut.left, 'left');
      textR = textForSyllablePart(s.text, cut.right, 'right');
    } else {
      const chars = Array.from(s.text || '');
      const mid = Math.max(1, Math.floor(chars.length / 2));
      textL = chars.slice(0, mid).join(''); textR = chars.slice(mid).join('');
    }
    const a = { ...s, end: at, text: textL, syllables: cut.left };
    const b = { ...s, id: 's-' + Math.random().toString(36).slice(2, 8), start: at, text: textR,
      syllables: cut.right };
    const subs = before.slice(); subs.splice(idx, 1, a, b);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true); setEditId(b.id); setTime(at);
  };
  // 批量替换：支持正则、大小写敏感开关（默认全局）
  const batchReplace = () => {
    if (!findText) { alert('请输入要查找的文字'); return; }
    let re, count = 0;
    try {
      re = useRegex ? new RegExp(findText, 'g') : null;
    } catch (e) { alert('正则表达式无效：' + e.message); return; }
    patchSubs(ss => ss.map(s => {
      const before = s.text || '';
      const after = re ? before.replace(re, replaceText)
        : before.split(findText).join(replaceText);
      if (after !== before) count++;
      // 同步 syllables 里的文字
      const syllables = (s.syllables || []).map(w => {
        const b = w.text || '';
        const a = re ? b.replace(re, replaceText) : b.split(findText).join(replaceText);
        return a !== b ? { ...w, text: a } : w;
      });
      return { ...s, text: after, syllables };
    }));
    alert('已替换 ' + count + ' 行字幕');
  };
  // 合并选中行与下一行：入点取前者，出点取后者，文字拼接
  const mergeWithNext = (id) => patchSubs(ss => {
    const i = ss.findIndex(s => s.id === id);
    if (i < 0 || i >= ss.length - 1) return ss;
    const a = ss[i], b = ss[i + 1];
    const merged = { ...a, end: b.end, text: (a.text || '') + (b.text || ''),
      syllables: [...(a.syllables || []), ...(b.syllables || [])] };
    const out = ss.slice(); out.splice(i, 2, merged); return out;
  });
  // 拆分选中行为两行：在中点切分，按字数分配文字
  const splitAt = (id) => patchSubs(ss => {
    const i = ss.findIndex(s => s.id === id);
    if (i < 0) return ss;
    const s = ss[i], mid = (s.start + s.end) / 2;
    const text = s.text || '', cut = Math.ceil(text.length / 2);
    const a = { ...s, end: +mid.toFixed(4), text: text.slice(0, cut) };
    const b = { ...s, id: 's-' + Math.random().toString(36).slice(2, 8), start: +mid.toFixed(4),
      text: text.slice(cut), syllables: [] };
    const out = ss.slice(); out.splice(i, 1, a, b); return out;
  });
  // 全部字幕时码整体平移 N 帧（可为负）
  const shiftAll = () => {
    if (!shiftFrames) return;
    const delta = shiftFrames / fps;
    patchSubs(ss => ss.map(s => ({
      ...s, start: Math.max(0, +(s.start + delta).toFixed(4)),
      end: Math.max(1 / fps, +(s.end + delta).toFixed(4))
    })).sort((a, b) => a.start - b.start));
    setShiftFrames(0);
  };
  // 时间校准：把整轨字幕时间按锚点映射，逐字时间同步跟随（保持卡拉OK对齐）
  // 两点同步：字幕原 A/B → 正确 A'/B'，线性缩放平移；多点同步：分段线性 mapTimeByAnchors。
  const applyTimeSync = () => {
    const valid = syncAnchors.filter(a => isFinite(a.from) && isFinite(a.to));
    if (valid.length < 2) { setSyncInfo('至少需要两个有效锚点'); return; }
    if (Math.abs(valid[0].from - valid[valid.length - 1].from) < 0.001) { setSyncInfo('两个锚点的「字幕原时间」不能相同'); return; }
    const map = (t) => {
      const v = mapTimeByAnchors(t, valid);
      return +Math.max(0, v).toFixed(4);
    };
    patchSubs(ss => ss.map(s => ({
      ...s,
      start: map(s.start),
      end: Math.max(map(s.start) + 1 / fps, map(s.end)),
      syllables: (s.syllables || []).map(w => ({ ...w, start: map(w.start), end: Math.max(map(w.start), map(w.end)) }))
    })).sort((a, b) => a.start - b.start));
    setSyncInfo(`已校准 ${valid.length} 个锚点 · ${activeSubs().length} 行 · 可撤销`);
  };
  // 抓取播放头到指定锚点（from=字幕原时间 / to=实际正确时间）
  const grabAnchor = (idx, field) => {
    const t = +timeRef.current.toFixed(4);
    setSyncAnchors(arr => arr.map((a, i) => i === idx ? { ...a, [field]: t } : a));
  };
  const addAnchor = () => setSyncAnchors(arr => [...arr, { from: +timeRef.current.toFixed(4), to: +timeRef.current.toFixed(4) }]);
  const removeAnchor = (idx) => setSyncAnchors(arr => arr.length <= 2 ? arr : arr.filter((_, i) => i !== idx));
  // QC：实时结果（后端引擎单一真源，防抖 400ms，用 qcRefresh 强制刷新）
  const [qcResult, setQcResult] = useState(null);
  useEffect(() => {
    if (!p) { setQcResult(null); return; }
    let alive = true;
    const timer = setTimeout(() => {
      api.qcCheck(p).then(r => { if (alive) setQcResult(r.result || null); })
        .catch(() => { if (alive) setQcResult(null); });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [p, qcRefresh]);
  // QC 修复：按 issue code 逐条修复；返回 {fixed, remain}
  const qcFixIssue = (issue) => {
    if (!issue || !issue.lineId) return;
    const f = fps;
    if (issue.code === 'BAD_TIME') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId ? { ...s, end: +(s.start + 1 / f).toFixed(4) } : s));
    } else if (issue.code === 'OFF_FRAME') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId ? {
        ...s, start: +snapToFrame(s.start, f).toFixed(4), end: +snapToFrame(s.end, f).toFixed(4)
      } : s));
    } else if (issue.code === 'OVERLAP') {
      // 把本行起点拉到上一行结束 + 最小间隔
      patchSubs(ss => ss.map((s, i) => {
        if (s.id !== issue.lineId || i === 0) return s;
        const prev = ss[i - 1];
        const want = +(Number(prev.end) + 0.1).toFixed(4);
        return Number(s.start) < want ? { ...s, start: want } : s;
      }).sort((a, b) => a.start - b.start));
    } else if (issue.code === 'TRAILING_PUNCT') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId
        ? { ...s, text: String(s.text || '').replace(/[，。、；：,;:]+$/, '') } : s));
    } else if (issue.code === 'TOO_SHORT') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId
        ? { ...s, end: +(s.start + 0.8).toFixed(4) } : s));
    }
    setQcRefresh(v => v + 1);
  };
  const qcJump = (issue) => {
    if (!issue || !issue.lineId) return;
    setEditId(issue.lineId); setWordRowId(issue.lineId);
    setTime(Math.max(0, (Number(issue.time) || 0) - 0.3)); setPlaying(false);
  };
  // WYSIWYG：当前时间点的真实烧录帧 URL
  const wysiwygUrl = p ? api.previewFrameUrl(p.id, time, wysiwygVideo) : '';
  const save = async () => {
    try { await saveCurrent(); setDirty(false); noticeAlert('已保存到本机工程库'); }
    catch (e) { noticeAlert('保存失败：' + e.message); }
  };
  // 项目名称重命名：由 StudioFrame 的 studio-meta 行触发，这里负责保存；草稿态只改内存不落盘
  const renameProject = async (name) => {
    const updated = { ...p, name };
    setProject(updated);
    if (isDraft) return;
    try { await api.saveProject(updated); } catch (e) { console.warn('重命名保存失败', e); }
  };
  // 另存为副本：复制当前工程为新 id、新名字，不覆盖原工程
  const saveAsCopy = async () => {
    if (!p) { noticeAlert('请先打开一个工程'); return; }
    const base = (p.name || '未命名工程').replace(/（副本(?: \d+)?）$/, '');
    const name = window.prompt('另存为副本，输入新名称：', base + '（副本）');
    if (!name) return;
    try {
      const copy = { ...p, id: 'prj-' + Math.random().toString(36).slice(2, 10), name,
        createdAt: Date.now(), updatedAt: Date.now() };
      delete copy.selectedId;
      await api.saveProject(copy);
      sessionStorage.setItem('abusub.current', copy.id);
      setProject(copy); setDirty(false); discardDraft();
      noticeAlert('已另存为副本：' + name);
    } catch (e) { noticeAlert('另存为失败：' + e.message); }
  };
  // 关闭项目：回到空工程工作区（不删工程，工程仍在工程库）；草稿未保存则提示，丢弃不落盘
  const closeProject = () => {
    if (isDraft && !window.confirm('当前是未保存草稿，关闭后将丢弃且无法恢复。确定关闭吗？')) return;
    if (isDraft) discardDraft();
    sessionStorage.setItem('abusub.closed', '1');
    sessionStorage.removeItem('abusub.current');
    setProject(null);
    go('/editor');
  };

  // 行业习惯键盘快捷键：handler 用 ref 持有最新闭包，effect 只绑定一次
  kbRef.current = { time, duration, playing, fps, editId, subs: p ? (p.subtitles || []) : [],
    setTime, setPlaying, delSub, save, undo, redo, addSub, setEditId, setShowShortcuts, undoRef, redoRef,
    playCurrentLine, playLineTail, nudgeTime, copyRow, cutRow, pasteRow };
  useEffect(() => {
    const onKey = (e) => {
      const h = kbRef.current; if (!h) return;
      const tag = (e.target && e.target.tagName) || '';
      const typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl+S 全局保存（即使输入框聚焦）
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); h.save(); return; }
      if (typing) return;
      // 字幕行剪贴板：Ctrl+X / C / V（输入框内让浏览器原生复制文本）
      if (mod && ['x', 'c', 'v'].includes(e.key.toLowerCase())) {
        const k = e.key.toLowerCase();
        const done = k === 'x' ? h.cutRow() : k === 'c' ? h.copyRow() : h.pasteRow();
        if (done) e.preventDefault();
        return;
      }
      const step = e.shiftKey ? 1 : 1 / h.fps;
      switch (e.key) {
        case ' ': e.preventDefault(); h.setPlaying(v => !v); break; // 空格=播放/暂停
        case 's': case 'S': e.preventDefault(); h.playCurrentLine(); break; // 播放当前句（反复听，到行尾自动停）
        case 'd': case 'D': e.preventDefault(); h.playLineTail(); break; // 播放行尾 500ms（找结束点）
        case 'q': case 'Q': e.preventDefault(); h.nudgeTime(-0.5); break; // 播放头退 0.5s
        case 'e': case 'E': e.preventDefault(); h.nudgeTime(0.5); break;  // 播放头进 0.5s
        case ',': e.preventDefault(); h.nudgeTime(-1 / h.fps); break;     // 退一帧
        case '.': e.preventDefault(); h.nudgeTime(1 / h.fps); break;      // 进一帧
        case 'ArrowLeft': e.preventDefault(); h.setTime(Math.max(0, h.time - step)); h.setPlaying(false); break;
        case 'ArrowRight': e.preventDefault(); h.setTime(Math.min(h.duration, h.time + step)); h.setPlaying(false); break;
        case 'Home': e.preventDefault(); h.setTime(0); h.setPlaying(false); break;
        case 'End': e.preventDefault(); h.setTime(h.duration); h.setPlaying(false); break;
        case 'Delete': case 'Backspace':
          if (h.editId) { e.preventDefault(); h.delSub(h.editId); } break;
        case 'ArrowUp': case 'ArrowDown': {
          if (!h.subs.length) break;
          e.preventDefault();
          const idx = h.subs.findIndex(s => s.id === h.editId);
          const next = e.key === 'ArrowDown' ? Math.min(h.subs.length - 1, idx + 1) : Math.max(0, idx - 1);
          const s = h.subs[next < 0 ? 0 : next];
          if (s) { h.setEditId(s.id); h.setTime(s.start + 0.01); h.setPlaying(false); } break;
        }
        case 'i': case 'I': { // 入点：当前时间写为选中行入点
          if (h.editId) { e.preventDefault(); window.dispatchEvent(new CustomEvent('abusub-set-time', { detail: { id: h.editId, field: 'start', v: h.time } })); } break;
        }
        case 'o': case 'O': { // 出点
          if (h.editId) { e.preventDefault(); window.dispatchEvent(new CustomEvent('abusub-set-time', { detail: { id: h.editId, field: 'end', v: h.time } })); } break;
        }
        case '?': e.preventDefault(); h.setShowShortcuts(v => !v); break;
        case 'z': case 'Z':
          if (mod) { e.preventDefault(); (e.shiftKey ? h.redo : h.undo)(); } break;
        case 'y': case 'Y':
          if (mod) { e.preventDefault(); h.redo(); } break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // I/O 打点：由键盘事件派发，交给已在作用域内的 editTime
  useEffect(() => {
    const onSetTime = (e) => { const d = e.detail; if (d && d.id) editTime(d.id, d.field, d.v); };
    window.addEventListener('abusub-set-time', onSetTime);
    return () => window.removeEventListener('abusub-set-time', onSetTime);
  }, [editTime]);

  if (!p) return <StudioFrame project={null} mode="media" go={go} health={health}
    left={<div className="studio-empty">未打开工程</div>}
    right={<div className="studio-empty">工程属性</div>}
    bottom={<div className="studio-empty">时间轴</div>}>
    <div className="studio-empty">还没有打开工程。<button className="btn mini" onClick={() => go('/new')}>新建项目</button><button className="btn mini" onClick={() => go('/projects')}>打开工程库</button></div>
  </StudioFrame>;

  const subList = activeSubs();
  const activeIdx = subList.findIndex(s => isPunched(s) && time >= s.start && time <= s.end);
  const style = { ...DEFAULT_STYLE, ...(p.style || {}) };
  const mediaNameLower = _mediaNameLower;
  const isVideo = _isVideo;
  const searchQ = subFilter.trim().toLowerCase();
  const shownSubs = subList.map((s, i) => ({ s, i })).filter(({ s }) =>
    !searchQ || (s.text || '').toLowerCase().includes(searchQ) || (s.speaker || '').toLowerCase().includes(searchQ));
  const cpmOf = (s) => { const d = Math.max(0.1, (s.end || 0) - (s.start || 0)); return Math.round(Array.from(s.text || '').length / d * 60); };
  const spkColor = (sp) => { const n = parseInt(String(sp || '').replace(/\D/g, ''), 10); return ['#f0b429', '#35c8ff', '#7ed957', '#ff6b9d'][(isFinite(n) ? n : 0) % 4]; };
  // 片头/片尾卡片外观字段：统一归③「样式」页的片头/片尾段编辑，卡片 tab 只管内容与时间
  // onPatch 由样式段传入：外观改动时若卡片已生效而播放头不在窗口内，自动定位到卡片窗口所见即所得
  const cardStyleFields = (which, onPatch) => {
    const patchCard = onPatch;
    const card = cardOf(p, which);
    const bundled = bundledFonts.length ? bundledFonts : ['思源黑体', '思源宋体 CN'];
    const isBundled = n => isBundledFont(n, bundled);
    const fontAll = [...new Set([...FONT_OPTIONS.map(f => f.v), ...(systemFonts.length ? systemFonts : []), ...(card.fontFamily ? [card.fontFamily] : [])])];
    const fontOpt = n => <option key={n} value={n}>{fontLabel(n)}</option>;
    const posGrid = [['top','left'],['top','center'],['top','right'],['center','left'],['center','center'],['center','right'],['bottom','left'],['bottom','center'],['bottom','right']];
    return <>
      <div className="style-group-title">字体与排版</div>
      <label className="studio-field"><span>字体（留空=跟随全片样式）</span>
        <select value={card.fontFamily || ''} onChange={e => patchCard(which, { fontFamily: e.target.value ? normalizeFont(e.target.value) : '' })}>
          <option value="">跟随全片样式</option>
          {fontAll.filter(n => isBundled(n)).length > 0 && <optgroup label="内置字体 · 随工程走（推荐）">{fontAll.filter(n => isBundled(n)).map(fontOpt)}</optgroup>}
          <optgroup label="本机 / 其它字体">{fontAll.filter(n => !isBundled(n)).map(fontOpt)}</optgroup>
        </select></label>
      <div className="studio-field"><span>主字号 {card.fontSize} px</span>
        <input type="range" min="24" max="160" step="2" value={card.fontSize} onChange={e => patchCard(which, { fontSize: +e.target.value })} /></div>
      <div className="studio-field"><span>副标题字号 {card.subFontSize} px</span>
        <input type="range" min="16" max="120" step="2" value={card.subFontSize} onChange={e => patchCard(which, { subFontSize: +e.target.value })} /></div>
      <label className="studio-field"><span>主文字颜色</span>
        <input type="color" value={card.color} onChange={e => patchCard(which, { color: e.target.value })} /></label>
      <label className="studio-field"><span>副标题颜色</span>
        <input type="color" value={card.subColor || '#d8dee9'} onChange={e => patchCard(which, { subColor: e.target.value })} /></label>
      <div className="card-inline">
        <label className="studio-check"><input type="checkbox" checked={card.bold !== false} onChange={e => patchCard(which, { bold: e.target.checked })} /> 粗体</label>
        <label className="studio-check"><input type="checkbox" checked={!!card.italic} onChange={e => patchCard(which, { italic: e.target.checked })} /> 斜体</label>
      </div>
      <div className="studio-field"><span>字间距 {card.letterSpacing || 0} px</span>
        <input type="range" min="0" max="20" step="1" value={card.letterSpacing || 0} onChange={e => patchCard(which, { letterSpacing: +e.target.value })} /></div>
      <div className="studio-field"><span>位置（九宫格）</span><div className="pos-grid">
        {posGrid.map(([v, h]) => {
          const on = (card.position || 'center') === v && (card.alignH || 'center') === h;
          return <button key={v + h} className={on ? 'on' : ''} title={'位置：' + ({ top: '上', center: '中', bottom: '下' })[v] + ' · ' + ({ left: '左', center: '中', right: '右' })[h]}
            onClick={() => patchCard(which, { position: v, alignH: h })}>{({ top: '上', center: '中', bottom: '下' })[v][0] + ({ left: '左', center: '中', right: '右' })[h][0]}</button>;
        })}
      </div></div>
      <div className="style-group-title">描边与阴影</div>
      <div className="studio-field"><span>描边宽度 {card.outlineWidth == null ? '跟随全片' : card.outlineWidth + ' px'}</span>
        <input type="range" min="0" max="12" step="1" value={card.outlineWidth == null ? (style.outlineWidth || 3) : card.outlineWidth}
          onChange={e => patchCard(which, { outlineWidth: +e.target.value })} />
        {card.outlineWidth != null && <button className="studio-mini" onClick={() => patchCard(which, { outlineWidth: null })}>跟随全片</button>}</div>
      <label className="studio-field"><span>描边颜色（留空=跟随全片）</span>
        <input type="color" value={card.outlineColor || style.outline || '#000000'} onChange={e => patchCard(which, { outlineColor: e.target.value })} /></label>
      <div className="studio-field"><span>阴影 {card.shadow || 0} px</span>
        <input type="range" min="0" max="12" step="1" value={card.shadow || 0} onChange={e => patchCard(which, { shadow: +e.target.value })} /></div>
      <div className="style-group-title">动画与背景</div>
      <label className="studio-field"><span>入场动画</span>
        <select value={card.anim || 'fade'} onChange={e => patchCard(which, { anim: e.target.value })}>
          <option value="fade">淡入淡出</option><option value="zoom">缩放放大</option>
          <option value="slide">下方滑入</option><option value="none">无动画</option>
        </select></label>
      <div className="studio-field"><span>淡入淡出 {Number(card.fade).toFixed(1)} 秒</span>
        <input type="range" min="0" max="3" step="0.1" value={card.fade} onChange={e => patchCard(which, { fade: +e.target.value })} /></div>
      <label className="studio-check"><input type="checkbox" checked={!!card.bgColor} onChange={e => patchCard(which, { bgColor: e.target.checked ? '#000000' : '' })} /> 背景遮罩</label>
      {!!card.bgColor && <>
        <label className="studio-field"><span>背景颜色</span>
          <input type="color" value={card.bgColor} onChange={e => patchCard(which, { bgColor: e.target.value })} /></label>
        <div className="studio-field"><span>不透明度 {Math.round((Number(card.bgOpacity) || 0.55) * 100)}%</span>
          <input type="range" min="0.1" max="1" step="0.05" value={card.bgOpacity || 0.55} onChange={e => patchCard(which, { bgOpacity: +e.target.value })} /></div>
      </>}
    </>;
  };
  // 片头/片尾模板共用逻辑：③「样式」与⑤「模板」两处入口共用同一套模板数据与套用/另存行为
  const cardTplCtx = (which) => {
    const label = which === 'intro' ? '片头' : '片尾';
    const card = cardOf(p, which);
    const builtins = CARD_TEMPLATES_BY_WHICH[which];
    const customs = customTemplates.filter(t => t.type === 'card' && t.which === which)
      .map(t => ({ ...t, cat: t.card?.image ? 'image' : 'text', _custom: true }));
    const sameTpl = (t) => Object.keys(t.card).every(k =>
      k === 'enabled' || k === 'text' || k === 'subtitle' ||
      String(card[k] ?? '') === String(t.card[k] ?? ''));
    const activeTpl = [...builtins, ...customs].find(sameTpl);
    const applyTpl = (tpl, replaceText) => {
      const next = applyCardTemplate(p, which, tpl, replaceText);
      setProject(next);
      setDirty(true);
      const nw = cardWindow(next, which);
      if (nw.visible) { setTime((nw.start + nw.end) / 2); setPlaying(false); }
    };
    const saveCurrentAsTpl = async () => {
      const name = window.prompt(`给当前${label}起个模板名：`, (p.name || '我的工程') + ' · ' + label);
      if (!name) return;
      try {
        await saveTemplate({
          id: 'card-' + Math.random().toString(36).slice(2, 10),
          type: 'card', which, name: name.slice(0, 40),
          desc: '我的' + label + '模板', cat: card.image ? 'image' : 'text',
          sampleText: card.text || '', sampleSubtitle: card.subtitle || '',
          card: { ...card },
        });
        noticeAlert('已保存到系统模板库');
      } catch (e) { noticeAlert('保存模板失败：' + e.message); }
    };
    return { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl };
  };
  // ③「样式 → 片头 / 片尾」内的模板选择区：直接选模板后仍可在当前面板微调外观
  const renderCardTemplatePicker = (which) => {
    const { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl } = cardTplCtx(which);
    return <>
      <div className="style-group-title style-group-title-row">{label}模板 · 选择
        <button className="studio-mini" onClick={() => { setInspector('template'); setTplView(which); }}>打开{label}模板库 →</button>
      </div>
      <CardTemplateLibrary key={'style-' + which} which={which} builtins={builtins} customs={customs}
        activeId={activeTpl?.id || null} replaceText={replaceCardText} onReplaceText={setReplaceCardText}
        onApply={applyTpl} onSave={saveCurrentAsTpl} />
    </>;
  };
  const left = <div className="studio-panel">
    <div className="studio-panel-head">
      <b>编辑工作台</b>
      {leftTab === 'lyrics' && !isProjTrack() && <button className="studio-mini" onClick={addSub}>＋ 新增</button>}
    </div>
    <div className="studio-tabs">
      <button className={leftTab === 'media' ? 'on' : ''} onClick={() => setLeftTab('media')}>素材</button>
      <button className={leftTab === 'lyrics' ? 'on' : ''} onClick={() => setLeftTab('lyrics')}>文本 <em>{subList.length}</em></button>
      <button className={leftTab === 'style' ? 'on' : ''} onClick={() => setLeftTab('style')}>样式</button>
      {projectMode === 'karaoke' && <>
        <button className={leftTab === 'intro' ? 'on' : ''} onClick={() => setLeftTab('intro')}>片头</button>
        <button className={leftTab === 'outro' ? 'on' : ''} onClick={() => setLeftTab('outro')}>片尾</button>
      </>}
    </div>
    {leftTab === 'media' && <div className="studio-media">
      <div className="studio-panel-head"><b>当前素材</b></div>
      <label className="studio-mini file-label studio-media-import">＋ 导入音频 / 视频
        <input type="file" accept="audio/*,video/*" hidden onChange={e => bindLocalMedia(e.target.files[0] || null)} />
      </label>
      <div className="studio-media-item">
        {p.media?.name || '无素材'}
        <small>{p.media?.mediaId || localUrlRef.current ? '● 已挂载音源' : '○ 未挂载音源 · 点「导入音频」'}</small>
      </div>
      {mediaError && <div className="studio-media-error">{mediaError}</div>}
      <div className="studio-media-meta">
        <span><i>时长</i>{formatDur(duration)}</span>
        <span><i>帧率</i>{fps} fps</span>
        <span><i>画布</i>{canvasRes(cv)}</span>
      </div>
    </div>}
    {leftTab === 'lyrics' && <div className="lyrics-workbench">
      {/* 粘贴文本 + 自动打轴：卡拉OK主入口 */}
      {!isProjTrack() && <div className={'lyric-paste' + (pasteCollapsed ? ' collapsed' : '')}>
        <div className="lyric-paste-head">
          <button className="lyric-fold-btn" title={pasteCollapsed ? '展开粘贴文本' : '折叠粘贴文本'} onClick={() => setPasteCollapsed(v => !v)}>{pasteCollapsed ? '▸' : '▾'}</button>
          <b>粘贴文本</b><small>每行一句，也认 SRT / VTT / LRC</small>
        </div>
        {!pasteCollapsed && <>
        <textarea value={lyricDraft} onChange={e => {
          const v = e.target.value; setLyricDraft(v);
          if (lyricTimerRef.current) clearTimeout(lyricTimerRef.current);
          if (!v.trim()) return;
          lyricTimerRef.current = setTimeout(() => importLyrics(v, true), 700);
        }} rows={3} placeholder={'第一行文本\n第二行文本\n…（停止输入即导入，时间留空）'} />
        <div className="lyric-paste-actions">
          <button disabled={!lyricDraft.trim()} onClick={() => {
            if (lyricTimerRef.current) clearTimeout(lyricTimerRef.current);
            importLyrics(lyricDraft); setLyricDraft('');
          }}>重新导入 {lyricDraft.split('\n').filter(l => l.trim()).length} 行</button>
          <button className="lyric-auto-btn" disabled={autoTimingBusy || !subList.length} title="用已挂载音频自动识别并对齐歌词，生成每行/每字时间轴"
            onClick={autoTiming}>{autoTimingBusy ? '打轴中…' : '⚡ 自动打轴'}</button>
          {lyricMsg && <span className="lyric-paste-msg">{lyricMsg}</span>}
        </div>
        </>}
      </div>}
      {/* 轨道切换（原字幕 tab 能力） */}
      <div className="studio-track-switch">
        <button className={activeTrackId === '__main__' ? 'on' : ''} onClick={() => switchTrack('__main__')}>主字幕</button>
        {(p.tracks || []).map(t => <button key={t.id} className={activeTrackId === t.id ? 'on' : ''} onClick={() => switchTrack(t.id)}>{t.name}</button>)}
      </div>
      {isProjTrack() && <div className="layout-hint">本轨字幕来自主轨筛选，请到「主字幕」编辑对应的行。<button onClick={() => switchTrack('__main__')}>前往主字幕 →</button></div>}
      {/* 搜索（原字幕 tab 能力） */}
      <div className="studio-sub-search">
        <span>⌕</span><input value={subFilter} onChange={e => setSubFilter(e.target.value)} placeholder="搜索文字 / 说话人…" />
        {subFilter && <button title="清除筛选" onClick={() => setSubFilter('')}>✕</button>}
      </div>
      {/* 统一列表：粘贴导入 → 自动打轴 → 就地显示时间 → 点行展开属性（原字幕 tab 的完整编辑） */}
      <div className="studio-sub-list">
      {shownSubs.map(({ s, i }) => {
        const editing = editId === s.id;
        const cpm = cpmOf(s);
        const hasTime = s.start != null && s.end != null;
        const textChars = Array.from(String(s.text || '').replace(/\s/g, '')).length;
        const sylCount = (s.syllables || []).length;
        const sylMissing = Math.max(0, textChars - sylCount);
        return <div key={s.id} className={'studio-sub' + (i === activeIdx ? ' active' : '') + (editing ? ' editing' : '')}>
          <div className="studio-sub-head" onClick={() => {
            setEditId(editing ? null : s.id);
            setWordRowId(s.id);
            const t = hasTime ? (Number(s.start) + 0.01)
              : (duration > 0 ? duration * (i / Math.max(1, subList.length)) : 0);
            setTime(Math.max(0, t)); setPlaying(false);
          }}>
            <span className="studio-sub-no">{String(i + 1).padStart(2, '0')}</span>
            {s.speaker && <span className="studio-sub-spk" style={{ background: spkColor(s.speaker) }} title={'说话人 ' + s.speaker}>{s.speaker.replace(/\D/g, '') || 'S'}</span>}
            <span className="studio-sub-tc">
              {hasTime ? `${tc(s.start)} → ${tc(s.end)}` : '--:--:--:-- → --:--:--:--'}
              {hasTime && cpm >= 280 && <em className="studio-cpm hot" title={'密度 ' + cpm + ' CPM · 偏快'}>{cpm}</em>}
              {hasTime && cpm < 280 && <em className="studio-cpm" title={'密度 ' + cpm + ' CPM'}>{cpm}</em>}
            </span>
            <div className="studio-sub-text" onClick={e => e.stopPropagation()}>
              {!isProjTrack()
                ? <input className="lyric-inline-edit" value={s.text || ''} placeholder="输入文本…"
                    onChange={e => editLyricText(s.id, e.target.value)} onFocus={() => setWordRowId(s.id)} />
                : ((s.syllables || []).length > 1
                    ? s.syllables.map((w, j) => <span key={j} className="studio-lyric-word">{w.text}</span>)
                    : (s.text || '空文本'))}
            </div>
            {!isProjTrack() && <button title={editing ? '收起属性' : '展开属性'} onClick={e => { e.stopPropagation(); setEditId(editing ? null : s.id); setWordRowId(s.id); }}>{editing ? '收起' : '✎'}</button>}
          </div>
          {editing && <div className="studio-sub-edit" onClick={e => e.stopPropagation()}>
            <label><span>文字</span><textarea value={s.text || ''} onChange={e => editText(s.id, e.target.value)} rows={2} /></label>
            {s.speaker && <div className="studio-speaker-tag" style={{ borderLeftColor: ['#f0b429','#35c8ff','#7ed957','#ff6b9d'][(parseInt(s.speaker.replace(/\D/g,''),10)||0)%4] }}>
              说话人 {s.speaker}</div>}
            <label><span>特效标签（ASS）</span>
              <input value={s.effect || ''} placeholder="如 \pos(640,120) \fad(300,300) \fs60"
                onChange={e => patchSubs(ss => ss.map(x => x.id === s.id ? { ...x, effect: e.target.value } : x))} />
            </label>
            <div className="studio-sub-times">
              <label><span>入点</span><input type="number" step={1 / fps} min="0" value={s.start ?? ''} onChange={e => editTime(s.id, 'start', e.target.value)} /></label>
              <label><span>出点</span><input type="number" step={1 / fps} min="0" value={s.end ?? ''} onChange={e => editTime(s.id, 'end', e.target.value)} /></label>
            </div>
            <div className="studio-frame-row">
              <button onClick={() => nudge(s.id, 'start', -1)}>−1f</button><button onClick={() => nudge(s.id, 'start', 1)}>+1f</button>
              <span>{hasTime ? `${tc(s.start)} → ${tc(s.end)} · ${((s.end - s.start) * fps).toFixed(0)} 帧` : '未打点'}</span>
              <button onClick={() => nudge(s.id, 'end', -1)}>−1f</button><button onClick={() => nudge(s.id, 'end', 1)}>+1f</button>
            </div>
            <div className="sub-word-times">
              <div className="sub-word-head"><b>逐字时长</b>
                {sylMissing > 0 && <span className="syl-warn" title={'文字有 ' + textChars + ' 个字，逐字只有 ' + sylCount + ' 个；点「按字均分」可补齐'}>⚠ 少 {sylMissing} 字</span>}
                <button onClick={() => splitRowSyllables(s.id)}>按字均分</button>
                <button onClick={() => addWordAt(s.id, ((s.syllables || []).length - 1))}>＋ 加字</button>
              </div>
              {(s.syllables || []).length ? s.syllables.map((w, j) => {
                const wd = Math.max(0, (Number(w.end) || 0) - (Number(w.start) || 0));
                return <div key={j} className="sub-word-row">
                  <input className="sw-text" value={w.text} title="改这个字" onChange={e => editWordText(s.id, j, e.target.value)} />
                  <span className="sw-tc">{tc(w.start)}→{tc(w.end)}</span>
                  <label className="sw-dur" title="这个字的时长（秒）">时长<input type="number" step={1 / fps} min="0" value={+wd.toFixed(4)}
                    onChange={e => { const nd = Math.max(1 / fps, Number(e.target.value) || 1 / fps); editWordTime(s.id, j, 'end', (Number(w.start) || 0) + nd); }} /></label>
                  <button className="sw-nudge" title="出点 −1 帧" onClick={() => nudgeWord(s.id, j, 'end', -1)}>−1f</button>
                  <button className="sw-nudge" title="出点 +1 帧" onClick={() => nudgeWord(s.id, j, 'end', 1)}>+1f</button>
                  <button className="sw-del" title="删除这个字" onClick={() => removeWordAt(s.id, j)}>✕</button>
                </div>;
              }) : <div className="studio-empty">这一行还没有逐字时间，点「按字均分」生成后设定每个字的时长。</div>}
            </div>
            <div className="studio-sub-actions"><button onClick={() => delSub(s.id)}>删除此行</button><button onClick={() => { const t = hasTime ? (Number(s.start) + 0.01) : 0; setTime(Math.max(0, t)); setPlaying(false); }}>定位预览</button></div>
          </div>}
        </div>;
      })}
      {!subList.length && <div className="studio-empty">还没有文本。在上方粘贴整段文本，一键铺开时间；或用 AI 识别 / 导入字幕。</div>}
      {subList.length > 0 && !shownSubs.length && <div className="studio-empty">没有匹配「{subFilter}」的文本</div>}
      </div>
    </div>}
    {leftTab === 'style' && <div className="studio-inspector">
      <div className="tpl-view-switch style-scope-tabs">
        {[['intro','片头'],['main','片中字幕'],['outro','片尾']].map(([v, label]) =>
          <button key={v} className={styleScope === v ? 'on' : ''} onClick={() => setStyleScope(v)}>{label}</button>)}
      </div>
      {styleScope === 'main' ? <>
      <div className="style-group-title">基础样式</div>
      <div className="studio-field"><span>字体</span><select value={style.fontFamily || DEFAULT_FONT} onChange={e => patchStyle({ fontFamily: normalizeFont(e.target.value) })}>
        {(() => {
          const bundled = bundledFonts.length ? bundledFonts : ['思源黑体', '思源宋体 CN'];
          const isBundled = n => isBundledFont(n, bundled);
          const all = [...new Set([
            ...FONT_OPTIONS.map(f => f.v),
            ...(systemFonts.length ? systemFonts : []),
            ...(style.fontFamily ? [style.fontFamily] : [])
          ])];
          const groups = {
            bundled: all.filter(isBundled),
            local: all.filter(n => !isBundled(n) && fontInstalled(n, systemFonts)),
            missing: all.filter(n => !isBundled(n) && !fontInstalled(n, systemFonts))
          };
          const opt = n => <option key={n} value={n}>{fontLabel(n)}</option>;
          return <>
            {groups.bundled.length > 0 && <optgroup label="内置字体 · 随工程走（推荐）">{groups.bundled.map(opt)}</optgroup>}
            {groups.local.length > 0 && <optgroup label="本机字体 · 仅此电脑可用">{groups.local.map(opt)}</optgroup>}
            {groups.missing.length > 0 && <optgroup label="未安装 · 导出可能回退">{groups.missing.map(n => <option key={n} value={n}>{fontLabel(n)}（未安装）</option>)}</optgroup>}
          </>;
        })()}
      </select>
      {!isBundledFont(style.fontFamily, bundledFonts) && !fontInstalled(style.fontFamily, systemFonts) &&
        <div className="font-warn">⚠ 当前字体「{fontLabel(style.fontFamily)}」本机未安装，预览与导出可能回退到系统默认字体。要跨电脑一致，请改用「内置字体」组的思源字体。</div>}
      </div>
      <div className="studio-field"><span>字号 <b>{style.fontSize}</b></span><input type="range" min="24" max="120" value={style.fontSize} onChange={e => patchStyle({ fontSize: Number(e.target.value) })} /></div>
      <div className="studio-field"><span>位置</span><div className="pos-grid">
        {[['top','left'],['top','center'],['top','right'],['center','left'],['center','center'],['center','right'],['bottom','left'],['bottom','center'],['bottom','right']].map(([v,h]) => {
          const on = (style.position || 'bottom') === v && (style.alignH || 'center') === h;
          return <button key={v + h} className={on ? 'on' : ''} title={'位置：' + ({top:'上',center:'中',bottom:'下'})[v] + ' · ' + ({left:'左',center:'中',right:'右'})[h]}
            onClick={() => patchStyle({ position: v, alignH: h })}><i></i></button>;
        })}
      </div></div>
      <div className="studio-field"><span>最大行数 <b>{style.maxLines || 2}</b></span><input type="range" min="1" max="4" value={style.maxLines || 2} onChange={e => patchStyle({ maxLines: Number(e.target.value) })} /></div>
      <div className="style-group-title">视觉氛围</div>
      <div className="studio-field studio-field-tight"><span>基础模板 · {MODES.find(m => m.id === projectMode)?.name.replace('模式', '')}</span><div className="studio-preset-row">
        {allTemplates.map(tpl => <button key={tpl.id}
          className={p.templateId === tpl.id ? 'on' : ''}
          title={tpl.desc}
          onClick={() => applyTemplate(tpl)}>{tpl.name}</button>)}
      </div></div>
      <div className="studio-field"><span>类型</span><div className="studio-seg">
        <button className={style.kind === 'karaoke' ? 'on' : ''} onClick={() => patchStyle({ kind: 'karaoke' })}>卡拉 OK</button>
        <button className={style.kind === 'plain' ? 'on' : ''} onClick={() => patchStyle({ kind: 'plain' })}>静态</button>
      </div></div>
      <div className="studio-field"><span>唱前色 / 唱过色 / 描边</span><div className="studio-color-row">
        <input type="color" value={style.primary || '#ffffff'} onChange={e => patchStyle({ primary: e.target.value })} />
        <input type="color" value={style.secondary || '#35c8ff'} onChange={e => patchStyle({ secondary: e.target.value })} />
        <input type="color" value={style.outline === 'transparent' ? '#000000' : (style.outline || '#000000')} onChange={e => patchStyle({ outline: e.target.value })} />
      </div></div>
      <div className="studio-field"><span>描边宽度 <b>{style.outlineWidth}</b></span><input type="range" min="0" max="10" value={style.outlineWidth || 0} onChange={e => patchStyle({ outlineWidth: Number(e.target.value) })} /></div>
      </> : (() => {
        const which = styleScope;
        const label = which === 'intro' ? '片头' : '片尾';
        const w = cardWindow(p, which);
        const stateText = !w.card.enabled ? `${label}未启用` : !String(w.card.text || '').trim() ? `${label}未填写主文字` : `已生效 · ${tc(w.start)} → ${tc(w.end)}`;
        // 外观改动落位到画布：卡片已生效但播放头不在窗口内时自动定位，改字号/颜色立刻可见
        const patchCardStyle = (patch) => {
          patchCard(which, patch);
          const nw = cardWindow({ ...p, [which]: { ...w.card, ...patch } }, which);
          if (nw.visible && (time < nw.start || time > nw.end)) { setTime((nw.start + nw.end) / 2); setPlaying(false); }
        };
        return <>
          {renderCardTemplatePicker(which)}
          <div className="style-group-title">{label}卡片外观 · 可在当前面板微调</div>
          <div className="layout-hint">{which === 'intro'
            ? '片头出现在成片最开始，用于放歌名/演唱者等标题文字。先选模板再微调字体、字号、颜色；字体、描边可留空跟随全片样式。'
            : '片尾出现在成片结尾，用于放致谢/署名等文字。先选模板再微调字体、字号、颜色；字体、描边可留空跟随全片样式。'}</div>
          <div className={'card-status-bar' + (w.visible ? ' on' : '')}>
            <b>{stateText}</b>
            {!w.card.enabled && <button className="studio-mini" onClick={() => patchCard(which, { enabled: true })}>启用{label}</button>}
            {!String(w.card.text || '').trim() && <button className="studio-mini" onClick={() => setLeftTab(which)}>填写主文字 →</button>}
            {w.visible && <button className="studio-mini" onClick={() => { setTime((w.start + w.end) / 2); setPlaying(false); }}>定位预览</button>}
          </div>
          {!w.visible && <div className="layout-hint">未启用或未填写主文字时，下方外观改动不会显示在预览与导出中。先启用并写主文字，再调字体/字号/颜色。</div>}
          {cardStyleFields(which, patchCardStyle)}
          <button className="studio-wide" onClick={() => setLeftTab(which)}>编辑{label}文字与时间 →</button>
        </>;
      })()}
    </div>}
    {(leftTab === 'intro' || leftTab === 'outro') && (() => {
      const which = leftTab;
      const label = which === 'intro' ? '片头' : '片尾';
      const card = cardOf(p, which);
      const win = cardWindow(p, which);
      const total = cardDuration(p);
      return <div className="studio-inspector card-editor">
        <div className="style-group-title">{label} · 文字与时间</div>
        <div className="layout-hint">{label}模板可在③「样式 → {label}」直接选用，也可在右侧「属性面板 → 模板 → {label}模板」管理；外观在③「样式 → {label}」段微调。</div>
        <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>在样式中选{label}模板并编辑外观 →</button>
        <button className="studio-wide" onClick={() => { setInspector('template'); setTplView(which); }}>打开右侧{label}模板库 →</button>
        <label className="studio-check"><input type="checkbox" checked={!!card.enabled} onChange={e => patchCard(which, { enabled: e.target.checked })} /> 启用{label}</label>
        <label className="studio-field"><span>主文字（支持多行，用回车换行）</span>
          <textarea rows={2} value={card.text} placeholder={which === 'intro' ? '例如：歌名' : '例如：感谢观看'} onChange={e => patchCard(which, { text: e.target.value })} /></label>
        <label className="studio-field"><span>副标题（歌名/演唱者分层，可留空）</span>
          <textarea rows={2} value={card.subtitle || ''} placeholder="例如：演唱者 · 专辑" onChange={e => patchCard(which, { subtitle: e.target.value })} /></label>
        <div className="studio-field"><span>显示时长 {Number(card.duration).toFixed(1)} 秒</span>
          <input type="range" min="0.5" max="15" step="0.5" value={card.duration} onChange={e => patchCard(which, { duration: +e.target.value })} /></div>
        <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>编辑{label}外观 →</button>
        <div className="studio-stat"><span>时间窗口</span><b>{win.visible ? `${tc(win.start)} → ${tc(win.end)}` : '未启用'}</b></div>
        {which === 'outro' && <div className="track-hint">片尾从总时长往前推 {Number(card.duration).toFixed(1)} 秒开始；当前工程总时长 {tc(total)}。</div>}
        <button className="studio-wide" onClick={() => { setTime((win.start + win.end) / 2); setPlaying(false); }}>定位到{label}预览</button>
      </div>;
    })()}
  </div>;

  // 逐字打点：当前选中的字幕行（跟随当前轨道）
  const wordRow = (activeSubs().find(s => s.id === wordRowId))
    || (activeIdx >= 0 ? subList[activeIdx] : null)
    || subList[0] || null;
  const wordToolLabel = projectMode === 'media' ? '双语' : projectMode === 'live' ? '直播' : '逐词';
  const toolViewLabel = inspector === 'mode' ? wordToolLabel : inspector === 'tools' ? '工具箱' : inspector === 'qc' ? '质检 QC' : '';
  // 属性视图组：字幕属性 / 轨道 / 逐词 / 工具箱 / QC 都归在「属性」tab 下，与动画、特效等并列常驻
  const isPropView = ['sub', 'track', 'mode', 'tools', 'qc'].includes(inspector);
  // 属性面板选中的字幕行：优先 editId（时间轴点选），兜底当前时刻所在行
  const subRow = activeSubs().find(s => s.id === editId)
    || (activeIdx >= 0 ? subList[activeIdx] : null)
    || subList[0] || null;
  // 片头/片尾模板库视图：⑤「模板 → 片头模板 / 片尾模板」下，模板库 + 当前文字与时间
  const renderCardTplView = (which) => {
    const { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl } = cardTplCtx(which);
    const card = cardOf(p, which);
    const win = cardWindow(p, which);
    const total = cardDuration(p);
    return <div className="studio-inspector card-editor">
      <div className="style-group-title">{label}模板库</div>
      <CardTemplateLibrary key={which} which={which} builtins={builtins} customs={customs}
        activeId={activeTpl?.id || null} replaceText={replaceCardText} onReplaceText={setReplaceCardText}
        onApply={applyTpl} onSave={saveCurrentAsTpl} />

      <div className="style-group-title">当前{label} · 文字与时间</div>
      <label className="studio-check"><input type="checkbox" checked={!!card.enabled} onChange={e => patchCard(which, { enabled: e.target.checked })} /> 启用{label}</label>
      <label className="studio-field"><span>主文字（支持多行，用回车换行）</span>
        <textarea rows={2} value={card.text} placeholder={which === 'intro' ? '例如：歌名' : '例如：感谢观看'} onChange={e => patchCard(which, { text: e.target.value })} /></label>
      <label className="studio-field"><span>副标题（歌名/演唱者分层，可留空）</span>
        <textarea rows={2} value={card.subtitle || ''} placeholder="例如：演唱者 · 专辑" onChange={e => patchCard(which, { subtitle: e.target.value })} /></label>
      <div className="studio-field"><span>显示时长 {Number(card.duration).toFixed(1)} 秒</span>
        <input type="range" min="0.5" max="15" step="0.5" value={card.duration} onChange={e => patchCard(which, { duration: +e.target.value })} /></div>
      <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>编辑{label}外观 →</button>
      <div className="studio-stat"><span>时间窗口</span><b>{win.visible ? `${tc(win.start)} → ${tc(win.end)}` : '未启用'}</b></div>
      {which === 'outro' && <div className="track-hint">片尾从总时长往前推 {Number(card.duration).toFixed(1)} 秒开始；当前工程总时长 {tc(total)}。</div>}
      <button className="studio-wide" onClick={() => { setTime((win.start + win.end) / 2); setPlaying(false); }}>定位到{label}预览</button>
    </div>;
  };
  const right = <div className="studio-panel">
    <div className="studio-panel-head"><b>属性</b>{toolViewLabel && <span className="studio-panel-head-tag">{toolViewLabel}</span>}</div>
    <div className="studio-tabs">
      <button className={isPropView ? 'on' : ''} onClick={() => setInspector('sub')}>属性</button>
      <button className={inspector === 'anim' ? 'on' : ''} onClick={() => setInspector('anim')}>动画</button>
      <button className={inspector === 'flower' ? 'on' : ''} onClick={() => setInspector('flower')}>花字</button>
      <button className={inspector === 'fx' ? 'on' : ''} onClick={() => setInspector('fx')}>特效</button>
      <button className={inspector === 'template' ? 'on' : ''} onClick={() => setInspector('template')}>模板</button>
    </div>
    {toolViewLabel && <div className="studio-context-bar">
      <button onClick={() => setInspector('sub')}>← 属性</button>
      <b>{toolViewLabel}</b>
    </div>}
    {inspector === 'track' && <div className="studio-inspector">
      <div className="track-mgr-head">
        <button className="track-mgr-back" onClick={() => { setInspector('template'); setStyleScope('main'); setLeftTab('style'); }}>← 返回样式</button>
        <b>轨道与贴纸</b>
      </div>
      <div className="layout-hint">主字幕始终存在，无需单独列出。这里只在添加后出现副轨道：字幕轨（唱词 / 歌名条）或图片 / 视频轨（贴纸标识）。</div>
      <div className="studio-field"><span>副轨道（{(p.tracks || []).length}）</span>
        <button className="studio-wide" onClick={() => openAddTrackDialog('caption')}>＋ 新建字幕轨</button>
        <button className="studio-wide" onClick={() => openAddTrackDialog('sticker')}>＋ 添加图片 / 视频轨</button>
      </div>
      <>
        {(p.tracks || []).length === 0
          ? <div className="studio-empty track-empty">还没有副轨道。点上方「＋ 新建字幕轨」或用顶部「编辑」菜单添加。</div>
          : <div className="track-list">
          {(p.tracks || []).map((t, i) => <div key={t.id} className={'track-row-wrap' + (activeTrackId === t.id ? ' on' : '')}>
            <button className={'track-row' + (activeTrackId === t.id ? ' on' : '')} onClick={() => switchTrack(t.id)}>
              <span className="track-dot" style={{ background: (t.style && t.style.color) || TRACK_COLORS[i % TRACK_COLORS.length] }} />
              <span className="track-name">{t.name}</span>
              <span className="track-role">{TRACK_ROLES.find(r => r.id === t.role)?.name || t.role}</span>
            </button>
            <button className="track-eye" title={t.enabled === false ? '显示' : '隐藏'} onClick={() => patchTrack(t.id, { enabled: t.enabled === false })}>{t.enabled === false ? '○' : '●'}</button>
            <button className="track-del" title="删除轨道" onClick={() => removeTrack(t.id)}>×</button>
          </div>)}
        </div>}
        {(() => {
          if (activeTrackId === '__main__') return <div className="track-editor">
            <div className="layout-hint">主字幕的字号、颜色、花字、描边等统一在「样式」页设置；这里只管理副轨道。</div>
            <button className="studio-wide" onClick={() => { setStyleScope('main'); setLeftTab('style'); }}>打开主字幕样式 →</button>
          </div>;
          const t = (p.tracks || []).find(x => x.id === activeTrackId);
          if (!t) return null;
          const ts = t.style || {};
          return <div className="track-editor">
            <div className="studio-field"><span>轨道名称</span><input value={t.name} onChange={e => patchTrack(t.id, { name: e.target.value })} /></div>
            <div className="studio-field"><span>轨道角色</span>
              <select value={t.role} onChange={e => patchTrack(t.id, { role: e.target.value })}>
                {TRACK_ROLES.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
            <div className="studio-field"><span>字幕来源</span>
              <select value={t.filter?.speaker ? 'spk:' + t.filter.speaker : t.filter?.all ? 'all' : 'own'}
                onChange={e => { const v = e.target.value; patchTrack(t.id, { filter: v === 'all' ? { all: true } : v.startsWith('spk:') ? { speaker: v.slice(4) } : null }); }}>
                <option value="own">仅本轨内嵌字幕</option>
                <option value="all">主轨全部字幕</option>
                <option value="spk:SPK_00">说话人 SPK_00</option>
                <option value="spk:SPK_01">说话人 SPK_01</option>
                <option value="spk:SPK_02">说话人 SPK_02</option>
              </select>
            </div>
            <div className="studio-field"><span>文字方向</span>
              <div className="studio-seg">
                <button className={ts.direction !== 'v' ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { direction: 'h' })}>横排</button>
                <button className={ts.direction === 'v' ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { direction: 'v' })}>竖排</button>
              </div>
            </div>
            <div className="studio-field"><span>变形字体</span>
              <select value={ts.warp || 'none'} onChange={e => patchTrackStyle(t.id, { warp: e.target.value })}>
                <option value="none">无</option><option value="slant">斜切</option>
                <option value="arch">拱形</option><option value="wave">波浪</option>
              </select>
            </div>
            <div className="studio-field"><span>字号</span><input type="range" min="24" max="120" value={ts.fontSize || 58} onChange={e => patchTrackStyle(t.id, { fontSize: +e.target.value })} /><b>{ts.fontSize || 58}</b></div>
            <div className="studio-field"><span>颜色</span><input type="color" value={ts.color || '#35c8ff'} onChange={e => patchTrackStyle(t.id, { color: e.target.value })} /></div>
            <div className="studio-field"><span>位置锚点 X {Math.round((ts.anchor?.[0] ?? 0.5) * 100)}%</span>
              <input type="range" min="0" max="100" value={Math.round((ts.anchor?.[0] ?? 0.5) * 100)} onChange={e => patchTrackStyle(t.id, { anchor: [+e.target.value / 100, ts.anchor?.[1] ?? 0.5] })} /></div>
            <div className="studio-field"><span>位置锚点 Y {Math.round((ts.anchor?.[1] ?? 0.5) * 100)}%</span>
              <input type="range" min="0" max="100" value={Math.round((ts.anchor?.[1] ?? 0.5) * 100)} onChange={e => patchTrackStyle(t.id, { anchor: [ts.anchor?.[0] ?? 0.5, +e.target.value / 100] })} /></div>
            <div className="studio-field"><span>飘动</span>
              <div className="studio-seg">
                <button className={!ts.motion ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { motion: null })}>关闭</button>
                <button className={ts.motion ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { motion: { from: [0.5, 0.78], to: [0.5, 0.42], dur: 1.2 } })}>自下而上</button>
              </div>
            </div>
            <div className="track-hint">提示：轨道位置/方向/变形已实时反映到预览，导出与烧录用同一套参数。竖排为逐字定位，不使用逐词扫光。</div>
          </div>;
        })()}
        <div className="studio-field" style={{ marginTop: 10 }}>
          <button className={'fx-entry' + (showStickers ? ' on' : '')} onClick={() => setShowStickers(v => !v)}>
            ▣ 贴纸 / 图片标识（{(p.stickers || []).length}）<span className="fx-entry-arrow">{showStickers ? '▴' : '▾'}</span>
          </button>
        </div>
        {showStickers && <div className="sticker-editor">
          <label className="studio-wide sticker-upload">＋ 上传图片贴纸
            <input type="file" accept="image/*" hidden onChange={e => uploadSticker(e.target.files[0])} />
          </label>
          {(p.stickers || []).map((s, i) => <div key={s.id} className={'sticker-row' + (activeStickerId === s.id ? ' on' : '')}>
            <button className="sticker-sel" onClick={() => setActiveStickerId(s.id)}>
              <img src={'/api/media/download?id=' + encodeURIComponent(s.mediaId)} alt="" />
              <span>{s.name || ('贴纸 ' + (i + 1))}</span>
            </button>
            <button className="track-del" title="删除" onClick={() => removeSticker(s.id)}>×</button>
          </div>)}
          {(() => {
            const s = (p.stickers || []).find(x => x.id === activeStickerId);
            if (!s) return null;
            return <div className="track-editor">
              <div className="studio-field"><span>水平位置 X {Math.round(s.x * 100)}%</span>
                <input type="range" min="0" max="100" value={Math.round(s.x * 100)} onChange={e => patchSticker(s.id, { x: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>垂直位置 Y {Math.round(s.y * 100)}%</span>
                <input type="range" min="0" max="100" value={Math.round(s.y * 100)} onChange={e => patchSticker(s.id, { y: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>宽度 {Math.round(s.w * 100)}%</span>
                <input type="range" min="3" max="60" value={Math.round(s.w * 100)} onChange={e => patchSticker(s.id, { w: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>透明度 {Math.round(s.opacity * 100)}%</span>
                <input type="range" min="10" max="100" value={Math.round(s.opacity * 100)} onChange={e => patchSticker(s.id, { opacity: +e.target.value / 100 })} /></div>
              <div className="track-hint">贴纸位置/尺寸在导出与烧录中以画布比例定位；编辑器预览见右下角缩略示意，精确效果以 WYSIWYG 校验为准。</div>
            </div>;
          })()}
        </div>}
      </>
    </div>}
    {inspector === 'template' && <div className="studio-inspector">
      <div className="tpl-view-switch">
        <button className={tplView === 'layout' ? 'on' : ''} onClick={() => setTplView('layout')}>字幕模板</button>
        <button className={tplView === 'scene' ? 'on' : ''} onClick={() => setTplView('scene')}>场景模板</button>
        <button className={tplView === 'intro' ? 'on' : ''} onClick={() => setTplView('intro')}>片头模板</button>
        <button className={tplView === 'outro' ? 'on' : ''} onClick={() => setTplView('outro')}>片尾模板</button>
      </div>
      {tplView === 'intro' || tplView === 'outro'
        ? renderCardTplView(tplView)
        : tplView === 'scene'
          ? <SceneLibrary activeId={p.sceneTemplateId} onApply={applyScene} />
          : <LayoutLibrary activeId={style.effectTemplateId} onApply={applyLayout} onSave={saveAsTemplate} mode={projectMode} />}
    </div>}
    {inspector === 'sub' && <div className="studio-inspector sub-inspector">
      {!subRow ? <div className="studio-empty">先在时间轴点一段字幕，或在左侧选一行</div> : <>
        <div className="sub-inspector-head">
          <span className="studio-sub-no">{String(subList.findIndex(s => s.id === subRow.id) + 1).padStart(2, '0')}</span>
          <b>{subRow.text || '空字幕'}</b>
          {subRow.speaker && <span className="studio-sub-spk" style={{ background: spkColor(subRow.speaker) }}>{subRow.speaker.replace(/\D/g, '') || 'S'}</span>}
        </div>
        <div className="style-group-title">文字与时间</div>
        <label className="studio-field"><span>文字</span><textarea value={subRow.text || ''} rows={2} onChange={e => editText(subRow.id, e.target.value)} /></label>
        <div className="studio-field">
          <span>本行字号 <b>{Math.round(style.fontSize * (subRow.box?.scale || 1))}</b>
            <small>（{Math.round((subRow.box?.scale || 1) * 100)}% · 全片 {style.fontSize}）</small></span>
          <input type="range" min="0.25" max="5" step="0.05" value={subRow.box?.scale || 1}
            onChange={e => patchSubBox(subRow.id, { scale: Number(e.target.value) })} />
          <button className="studio-mini" onClick={() => patchSubBox(subRow.id, { scale: 1 })}>恢复 100%</button>
        </div>
        <div className="studio-sub-times">
          <label><span>入点</span><input type="number" step={1 / fps} min="0" value={subRow.start} onChange={e => editTime(subRow.id, 'start', e.target.value)} /></label>
          <label><span>出点</span><input type="number" step={1 / fps} min="0" value={subRow.end} onChange={e => editTime(subRow.id, 'end', e.target.value)} /></label>
        </div>
        <div className="studio-frame-row">
          <button onClick={() => nudge(subRow.id, 'start', -1)}>−1f</button><button onClick={() => nudge(subRow.id, 'start', 1)}>+1f</button>
          <span>{tc(subRow.start)} → {tc(subRow.end)} · {((subRow.end - subRow.start) * fps).toFixed(0)} 帧</span>
          <button onClick={() => nudge(subRow.id, 'end', -1)}>−1f</button><button onClick={() => nudge(subRow.id, 'end', 1)}>+1f</button>
        </div>
        <label className="studio-field"><span>ASS 特效标签</span>
          <input value={subRow.effect || ''} placeholder="如 \pos(640,120) \fad(300,300)" onChange={e => patchSubs(ss => ss.map(x => x.id === subRow.id ? { ...x, effect: e.target.value } : x))} /></label>
        <div className="style-group-title">套用的样式（全片统一）</div>
        <div className="sub-prop-grid">
          <span>字体</span><b>{fontLabel(style.fontFamily)}</b>
          <span>字号</span><b><button className="studio-link-btn" title="跳转编辑全片字号" onClick={() => { setStyleScope('main'); setLeftTab('style'); }}>{style.fontSize} →</button></b>
          <span>位置</span><b>{({ top: '上', center: '中', bottom: '下' })[style.position || 'bottom']} · {({ left: '左', center: '中', right: '右' })[style.alignH || 'center']}</b>
          <span>类型</span><b>{style.kind === 'plain' ? '静态' : '卡拉 OK'}</b>
          <span>唱前/唱后</span><b className="sub-prop-color"><i style={{ background: style.primary || '#fff' }} /><i style={{ background: style.secondary || '#35c8ff' }} /></b>
          <span>基础模板</span><b>{BUILTIN_TEMPLATES.find(t => t.id === p.templateId)?.name || '默认'}</b>
        </div>
        <button className="studio-wide" onClick={() => { setInspector('template'); setStyleScope('main'); setLeftTab('style'); }}>编辑全片样式 →</button>
      </>}
    </div>}
    {inspector === 'anim' && <div className="studio-inspector">
      <div className="layout-hint">动画模板：控制字幕入场与出场动作，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['anim']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'flower' && <div className="studio-inspector">
      <div className="layout-hint">花字模板：渐变、描边、发光与特殊字体，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['flower']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'fx' && <div className="studio-inspector">
      <div className="layout-hint">特效库：文本与气泡类效果，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['text', 'bubble']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'mode' && <div className="studio-inspector">
      {projectMode === 'karaoke' && <>
        <div className="tool-section"><b>自动打轴</b>
          <small>粘贴歌词文本后，按「⚡ 自动打轴」用已挂载音频自动对齐出每行/每字时间。未知歌词先用「AI 语音识别」听写。</small>
          <button className="studio-wide" disabled={autoTimingBusy} onClick={autoTiming}>{autoTimingBusy ? '打轴中…' : '⚡ 自动打轴'}</button>
          {lyricMsg && <small className="lyric-paste-msg">{lyricMsg}</small>}
        </div>
        <div className="tool-section"><b>词级时间轴</b>
          <div className="studio-stat"><span>带词级时间戳的字幕行</span><b>{(p.subtitles || []).filter(s => (s.syllables || []).length > 1).length}</b></div>
          {!wordRow ? <div className="studio-empty">先在左侧「文本」里选一行，用「入 / 出」或 ±1 帧微调逐字时间</div> : <>
            <div className="wp-row-head">
              <div className="wp-row-text">{wordRow.text || '空文本'}</div>
              <small>{tc(wordRow.start)} → {tc(wordRow.end)}</small>
            </div>
            <div className="wp-actions"><button onClick={() => splitRowSyllables(wordRow.id)}>按字均分</button></div>
            <div className="wp-words">
              {(wordRow.syllables || []).map((w, i) => (
                <div key={i} className="wp-word">
                  <div className="wp-word-top">
                    <span className="wp-word-no">{i + 1}</span>
                    <input className="wp-word-text" value={w.text} onChange={e => editWordText(wordRow.id, i, e.target.value)} />
                    <button className="wp-word-del" title="删除这个字" onClick={() => removeWordAt(wordRow.id, i)}>✕</button>
                  </div>
                  <div className="wp-word-times">
                    <label><span>入</span><input type="number" step={1 / fps} value={w.start ?? 0} onChange={e => editWordTime(wordRow.id, i, 'start', e.target.value)} /></label>
                    <label><span>出</span><input type="number" step={1 / fps} value={w.end ?? 0} onChange={e => editWordTime(wordRow.id, i, 'end', e.target.value)} /></label>
                    <button title="入点 −1 帧" onClick={() => nudgeWord(wordRow.id, i, 'start', -1)}>−1f</button>
                    <button title="入点 +1 帧" onClick={() => nudgeWord(wordRow.id, i, 'start', 1)}>+1f</button>
                    <button title="出点 −1 帧" onClick={() => nudgeWord(wordRow.id, i, 'end', -1)}>−1f</button>
                    <button title="出点 +1 帧" onClick={() => nudgeWord(wordRow.id, i, 'end', 1)}>+1f</button>
                    <button className="wp-word-locate" title="定位到这个字" onClick={() => { setTime((Number(w.start) || 0) + 0.01); setPlaying(false); }}>定位</button>
                  </div>
                  <button className="wp-word-add" title="在后面插入一个字" onClick={() => addWordAt(wordRow.id, i)}>＋ 插入</button>
                </div>
              ))}
              {!(wordRow.syllables || []).length && <div className="studio-empty">这一行还没有逐字时间，点「按字均分」生成后再微调。</div>}
            </div>
          </>}
          <button className="studio-wide" onClick={() => go('/asr')}>用 AI 重新生成词级时间戳 →</button>
        </div>
        <div className="tool-section"><b>逐词扫光</b>
          <div className="studio-seg">
            <button className={style.karaokeMode !== 'sweep' ? 'on' : ''} onClick={() => patchStyle({ karaokeMode: 'sweep' })}>扫光</button>
            <button className={style.karaokeMode === 'bloom' ? 'on' : ''} onClick={() => patchStyle({ karaokeMode: 'bloom' })}>绽放</button>
          </div>
          <small>扫光：按词依次点亮。绽放：整句淡入后逐词高亮。导出 ASS 使用 {'{\\k}'} 标签逐词计时。</small>
        </div>
        <div className="tool-section"><b>变色时机</b>
          <div className="studio-field"><span>变色延迟（秒）· 整句默认</span>
            <input type="number" min="0" max="30" step="0.05" value={style.karaokeDelay ?? 0}
              onChange={e => patchStyle({ karaokeDelay: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })} />
          </div>
          <div className="studio-field"><span>唱完后停留（秒）· 整句默认</span>
            <input type="number" min="0" max="10" step="0.05" value={style.karaokeHold ?? 0}
              onChange={e => patchStyle({ karaokeHold: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} />
          </div>
          <small>歌词出现后先保持白色，到「变色延迟」才开始扫色；行末扫完后再停留一段时间才消失。时间轴整句块中间的青色带分三段：左浅＝预留变色前、中青＝变色过程、右浅＝变色后停留；拖左边界改这一行的变色起点，拖右边界改这一行的停留时长。点选整句块会展开三层方便操作。</small>
        </div>
        <div className="tool-section"><b>扫光色</b>
          <div className="studio-color-row"><input type="color" value={style.secondary || '#35c8ff'} onChange={e => patchStyle({ secondary: e.target.value })} /></div>
          <small>未唱前为主色（白），唱到后平滑变为这个高亮色；填充与描边同步扫。</small>
        </div>
      </>}
      {projectMode === 'media' && <>
        <div className="tool-section"><b>双语对白</b>
          <div className="studio-stat"><span>含第二语言的行</span><b>{(p.subtitles || []).filter(s => s.text2).length}</b></div>
          <button className="studio-wide" onClick={() => go('/bilingual')}>打开双语翻译工作台 →</button>
          <small>双语导出为 SRT/VTT 双轨，或 ASS 双行样式。</small>
        </div>
        <div className="tool-section"><b>说话人区分</b>
          <div className="studio-stat"><span>已标注说话人</span><b>{(p.subtitles || []).filter(s => s.speaker).length}</b></div>
          <small>说话人由 AI 聚类生成，在左侧文本行以彩色标记显示。</small>
        </div>
        <div className="tool-section"><b>质检 QC</b>
          <button className="studio-wide" onClick={() => go('/qc')}>打开完整 QC 报告 →</button>
        </div>
      </>}
      {projectMode === 'live' && <>
        <div className="tool-section"><b>实时直播字幕</b>
          <small>直播模式使用独立的会话与 OBS 透明输出，字幕不写入当前工程。</small>
          <button className="studio-wide" onClick={() => go('/live')}>进入实时直播工作台 →</button>
        </div>
      </>}
    </div>}
    {inspector === 'tools' && <div className="studio-inspector">
      <div className="tool-section"><b>批量替换</b>
        <input value={findText} onChange={e => setFindText(e.target.value)} placeholder="查找文字" />
        <input value={replaceText} onChange={e => setReplaceText(e.target.value)} placeholder="替换为" />
        <label className="studio-check"><input type="checkbox" checked={useRegex} onChange={e => setUseRegex(e.target.checked)} /> 使用正则表达式</label>
        <button className="studio-wide" onClick={batchReplace}>替换全部字幕</button>
      </div>
      <div className="tool-section"><b>合并 / 拆分</b>
        <div className="tool-row">
          <button onClick={() => editId && mergeWithNext(editId)} disabled={!editId}>合并到下一行</button>
          <button onClick={() => editId && splitAt(editId)} disabled={!editId}>从中间拆分</button>
        </div>
        <small>先在左侧点 ✎ 选中一行</small>
      </div>
      <div className="tool-section"><b>时间校准</b>
        <div className="sync-modes">
          <button className={syncMode === 'shift' ? 'on' : ''} onClick={() => setSyncMode('shift')}>固定偏移</button>
          <button className={syncMode === 'two' ? 'on' : ''} onClick={() => { setSyncMode('two'); setSyncAnchors(a => a.length >= 2 ? a.slice(0, 2) : a); }}>两点同步</button>
          <button className={syncMode === 'multi' ? 'on' : ''} onClick={() => setSyncMode('multi')}>多点同步</button>
        </div>
        {syncMode === 'shift' ? <>
          <div className="tool-row">
            <input type="number" value={shiftFrames} onChange={e => setShiftFrames(Number(e.target.value) || 0)} placeholder="帧数" />
            <button onClick={shiftAll} disabled={!shiftFrames}>平移</button>
          </div>
          <small>整体提前/延后 {shiftFrames > 0 ? '+' : ''}{shiftFrames} 帧 = {(shiftFrames / fps).toFixed(3)} 秒，可为负数。</small>
        </> : <>
          <div className="sync-anchor-head"><span>字幕原时间</span><span></span><span>实际正确时间</span></div>
          {syncAnchors.map((a, i) => <div className="sync-anchor-row" key={i}>
            <input type="number" step="0.01" value={a.from} onChange={e => setSyncAnchors(arr => arr.map((x, j) => j === i ? { ...x, from: Number(e.target.value) } : x))} />
            <button title="把播放头时刻填到这里" onClick={() => grabAnchor(i, 'from')}>⇤</button>
            <input type="number" step="0.01" value={a.to} onChange={e => setSyncAnchors(arr => arr.map((x, j) => j === i ? { ...x, to: Number(e.target.value) } : x))} />
            <button title="把播放头时刻填到这里" onClick={() => grabAnchor(i, 'to')}>⇤</button>
            {syncMode === 'multi' && <button className="sync-anchor-del" title="删除锚点" onClick={() => removeAnchor(i)}>✕</button>}
          </div>)}
          <div className="tool-row">
            {syncMode === 'multi' && <button onClick={addAnchor}>＋ 加锚点</button>}
            <button className="primary" onClick={applyTimeSync}>应用校准</button>
          </div>
          <small>把播放头移到字幕里的某一时刻点 ⇤ 填「字幕原时间」，再移到实际该出现的时刻点 ⇤ 填「正确时间」。{syncMode === 'two' ? '两点确定一次线性缩放平移。' : '多点分段纠漂移。'}</small>
          {syncInfo && <div className="sync-info">{syncInfo}</div>}
        </>}
      </div>
      <div className="tool-section"><b>WYSIWYG 烧录校验</b>
        <label className="studio-check"><input type="checkbox" checked={wysiwygVideo} onChange={e => setWysiwygVideo(e.target.checked)} /> 叠加真实视频帧</label>
        <button className="studio-wide" onClick={() => setShowWysiwyg(true)}>查看当前帧真实烧录效果</button>
        <small>用 ffmpeg/libass 渲染当前时间点，与导出成片完全一致</small>
      </div>
    </div>}
    {inspector === 'qc' && <div className="studio-inspector">
      <div className="studio-stat"><span>字幕行数</span><b>{p.subtitles.length}</b></div>
      <div className="studio-stat"><span>总时长</span><b>{formatDur(duration)}</b></div>
      <div className="studio-stat"><span>平均每行</span><b>{p.subtitles.length ? (duration / p.subtitles.length).toFixed(2) : '—'}s</b></div>
      {qcResult && <>
        <div className="qc-summary">
          <span className="qc-badge err">错误 {qcResult.summary.errors}</span>
          <span className="qc-badge warn">警告 {qcResult.summary.warnings}</span>
          <span className="qc-badge info">提示 {qcResult.summary.infos}</span>
        </div>
        <div className="qc-issue-list">
          {qcResult.issues.length === 0 && <div className="qc-ok">✓ 未发现问题</div>}
          {qcResult.issues.map((it, i) => <div className={'qc-issue ' + it.level} key={i}>
            <div className="qc-issue-top">
              <span className="qc-issue-code">{it.code}</span>
              <span className="qc-issue-tc">{tc(it.time)}</span>
            </div>
            <div className="qc-issue-msg">{it.message}</div>
            <div className="qc-issue-acts">
              <button onClick={() => qcJump(it)}>定位</button>
              {it.lineId && ['BAD_TIME', 'OFF_FRAME', 'OVERLAP', 'TRAILING_PUNCT', 'TOO_SHORT'].includes(it.code)
                && <button onClick={() => qcFixIssue(it)}>修复</button>}
            </div>
          </div>)}
        </div>
      </>}
      <button className="studio-wide" onClick={() => go('/qc')}>打开完整 QC 报告 →</button>
    </div>}
  </div>;

  const safePct = p.settings?.safeArea || 90;
  const onDrop = (e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer?.files?.[0]; if (f) bindLocalMedia(f); };
  // 预览区滚轮等比缩放：Ctrl+滚轮 或 直接滚轮，1/4 ~ 4 倍，不动底层数据
  const onStageWheel = (e) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    setPreviewZoom(z => Math.max(0.25, Math.min(4, +(z + step).toFixed(2))));
  };
  // 预览区刻度尺 / 播放进度条：点击或拖动按比例定位播放头
  const rulerDrag = (e) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const seek = ev => {
      if (!el || !duration) return;
      const r = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      setTime(frac * duration); setPlaying(false);
    };
    seek(e);
    const move = ev => seek(ev);
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  // 拖动安全区四角：等比调整安全区占比（60%~100%），实时写回工程设置
  const startSafeDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const frame = e.currentTarget.closest('.stage-frame');
    if (!frame) return;
    const move = ev => {
      const r = frame.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = Math.abs(ev.clientX - cx) / (r.width / 2);
      const dy = Math.abs(ev.clientY - cy) / (r.height / 2);
      const d = Math.max(dx, dy); // 安全框边界距中心的归一化距离 = safePct/100
      const pct = Math.max(60, Math.min(100, Math.round(d * 100)));
      setProject(cur => ({ ...cur, settings: { ...(cur.settings || {}), safeArea: pct } }));
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  // 预览底色（纯色幕布）：预设键或任意 #RRGGBB，写入工程设置并同步纯色背景导出
  const toggleStageFullscreen = () => {
    const el = stageCanvasRef.current;
    if (!el) return;
    if (document.fullscreenElement) { document.exitFullscreen?.(); return; }
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
  };
  const tickFracs = [0,.02,.04,.06,.08,.1,.12,.14,.16,.18,.2,.22,.24,.26,.28,.3,.32,.34,.36,.38,.4,.42,.44,.46,.48,.5,.52,.54,.56,.58,.6,.62,.64,.66,.68,.7,.72,.74,.76,.78,.8,.82,.84,.86,.88,.9,.92,.94,.96,.98,1];
  const center = <div className="stage">
    <input ref={stickerFileRef} type="file" accept="image/*" hidden
      onChange={e => { uploadSticker(e.target.files[0]); e.target.value = ''; }} />
    <input ref={mediaImportRef} type="file" accept="audio/*,video/*" hidden
      onChange={e => { bindLocalMedia(e.target.files[0] || null); e.target.value = ''; }} />
    <input ref={subtitleImportRef} type="file" accept=".srt,.vtt,.ass,.ssa,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.json,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" hidden
      onChange={e => { importSubtitleFile(e.target.files[0] || null); e.target.value = ''; }} />
    <div ref={stageCanvasRef} className={'stage-canvas' + (dragOver ? ' dragging' : '') + (!mediaUrl ? ' empty' : '')}
      onWheel={onStageWheel}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={onDrop}>
      <div className={'stage-frame' + (fitMode === 'fill' ? ' fill' : '')} style={{ '--ar': (cv.w / cv.h).toFixed(4), '--zoom': previewZoom, backgroundColor: previewBgColor(previewBg) }}>
        {isVideo && mediaUrl && <video ref={mediaRef} src={mediaUrl} className="stage-video" playsInline
          onError={() => setMediaError('视频素材加载失败，请在左侧重新导入')} />}
        <canvas ref={canvasRef} className="stage-preview"></canvas>
        {(tool === 'text' || tool === 'select') && p && <CanvasTextLayer project={p} time={time} cv={cv}
          track={curTrack()} tool={tool} onCreateAt={createSubOnCanvas} onPatchBox={patchSubBox} onText={setSubTextOnCanvas} />}
        {mediaUrl ? <>
          {showSafe && <div className="stage-safe" style={{ inset: ((100 - safePct) / 2) + '% ' + ((100 - safePct) / 2 * cv.w / cv.h) + '%' }}
            title="安全区：拖动四角调整大小">
            <i className="lt" onMouseDown={startSafeDrag}></i><i className="rt" onMouseDown={startSafeDrag}></i>
            <i className="lb" onMouseDown={startSafeDrag}></i><i className="rb" onMouseDown={startSafeDrag}></i>
          </div>}
          <div className="stage-badge">{canvasRes(cv)} · {isVideo ? '视频' : '音频'} · {fitMode === 'fill' ? '填充' : '适合'}{previewZoom !== 1 ? ' · ' + Math.round(previewZoom * 100) + '%' : ''}</div>
        </> : <div className="stage-empty-guide">
          <div className="stage-empty-icon">▤</div>
          <div className="stage-empty-title">预览舞台</div>
          <div className="stage-empty-sub">当前工程还没有挂载媒体，选择一种方式开始</div>
          <div className="stage-empty-actions">
            <label className="stage-empty-act primary">＋ 拖入 / 选择媒体
              <input type="file" accept="audio/*,video/*" hidden onChange={e => bindLocalMedia(e.target.files[0] || null)} />
            </label>
            <button className="stage-empty-act" onClick={() => go('/projects')}>▤ 打开工程</button>
            <button className="stage-empty-act" onClick={() => go('/asr')}>◎ 开始 AI 识别</button>
          </div>
          <div className="stage-empty-tip">也可以直接把音频 / 视频文件拖到这里</div>
        </div>}
      </div>
    </div>
    {!isVideo && <audio ref={mediaRef} src={mediaUrl || undefined} preload="auto"
      onError={() => { if (mediaUrl) setMediaError('音频素材加载失败，请在左侧重新导入'); }} />}

    {/* 剪映式预览信息行 + 刻度尺 */}
    <div className="stage-viewbar">
      <div className="stage-viewinfo">
        <span className="stage-tc-now">{tc(time)}</span>
        <select className="stage-fit-sel" value={fitMode} onChange={e => setFitMode(e.target.value)} title="画面适配">
          <option value="fit">适合</option><option value="fill">填充</option>
        </select>
        <span className="stage-tc-total">{tc(duration)}</span>
      </div>
      <div className="stage-ruler" onMouseDown={rulerDrag} title="点击或拖动定位播放头">
        {tickFracs.map((f, i) => <i key={i} className={i % 10 === 0 ? 'major' : ''} style={{ left: (f * 100) + '%' }}></i>)}
        <span className="stage-ruler-head" style={{ left: (duration ? (time / duration * 100) : 0) + '%' }}></span>
      </div>
      <div className="stage-progress" onMouseDown={rulerDrag} title="点击或拖动定位播放头">
        <div className="stage-progress-fill" style={{ width: (duration ? (time / duration * 100) : 0) + '%' }}></div>
        <span className="stage-progress-thumb" style={{ left: (duration ? (time / duration * 100) : 0) + '%' }}></span>
      </div>
    </div>

    <div className="stage-transport">
      <div className="transport-bgbtns" title="预览底色：黑 / 绿幕 / 红幕，或自定义任意颜色">
        {PREVIEW_BG.map(([c, label, color]) => <button key={c}
          className={'transport-bgbtn' + (previewBg === c ? ' on' : '')}
          style={{ '--bg': color }}
          title={'预览底色：' + label + '（同时作为纯色背景 MP4 的导出底色）'}
          onClick={() => patchSettings({ previewBg: c })} />)}
        <label className={'transport-bgbtn transport-bgbtn-custom' + (isHexColor(previewBg) ? ' on' : '')}
          title={'自定义预览底色（当前 ' + previewBgName(previewBg) + '）：点击选任意颜色'}>
          <input type="color" value={previewBgColor(previewBg)} onChange={e => patchSettings({ previewBg: e.target.value })} />
        </label>
      </div>
      <div className="transport-center">
        <div className="transport-cluster">
          <button className="transport-btn" title="转到当前行入点" onClick={gotoIn}>⇤◀</button>
          <button className="transport-btn" title="快退 (←)" onClick={() => { setTime(Math.max(0, time - 1 / fps)); setPlaying(false); }}>◀◀</button>
          <button className={'transport-btn transport-play' + (playing ? ' playing' : '')}
            title={playing ? '暂停 (空格)' : '播放 (空格)'} onClick={() => setPlaying(v => !v)}>{playing ? '⏸' : '▶'}</button>
          <button className="transport-btn" title="快进 (→)" onClick={() => { setTime(Math.min(duration, time + 1 / fps)); setPlaying(false); }}>▶▶</button>
          <button className="transport-btn" title="转到当前行出点" onClick={gotoOut}>▶⇥</button>
        </div>
      </div>
      <div className="transport-right">
        <button className={'transport-btn' + (showSafe ? ' on' : '')} title={showSafe ? '隐藏安全框' : '显示安全框'} onClick={() => setShowSafe(v => !v)}>▣</button>
        <button className="transport-btn" title="全屏预览" onClick={toggleStageFullscreen}>⛶</button>
        <span className="stage-vol">
          <button className="transport-btn" title={muted ? '取消静音' : '静音'} onClick={() => setMuted(v => !v)}>{muted ? '×' : '♪'}</button>
          <input type="range" min="0" max="1" step="0.05" value={volume} onChange={e => setVolume(Number(e.target.value))} title="音量" />
        </span>
      </div>
    </div>
  </div>;

  return <StudioFrame project={p} dirty={dirty} mode={projectMode} onModeChange={switchMode}
    go={go} health={health} left={left} right={right}
    bottom={<Timeline subtitles={p.subtitles || []} time={time} duration={duration} fps={fps}
      waveform={waveform} filmstrip={filmstrip} onRegion={addSubFromRegion}
      cards={modeOf(p) === 'karaoke' ? ['intro', 'outro'].map(which => {
        const w = cardWindow(p, which);
        const total = cardDuration(p) || duration;
        const cd = Math.max(0.5, Number(w.card.duration) || 3);
        // 已启用但未填主文字时也给一个占位窗口，让「片头片尾」轨在启用瞬间即可见
        const start = w.visible ? w.start : (which === 'intro' ? 0 : Math.max(0, total - cd));
        const end = w.visible ? w.end : (which === 'intro' ? Math.min(cd, total || cd) : total);
        return { which, enabled: !!w.card.enabled, visible: w.visible, start, end, text: w.card.text };
      }) : []}
      onCardClick={(which, visible) => {
        if (visible) { const w = cardWindow(p, which); setTime((w.start + w.end) / 2); setPlaying(false); }
        else { setStyleScope(which); setLeftTab(which); }
      }}
      onCardEdit={which => { setStyleScope(which); setLeftTab(which); }}
      tracks={(p.tracks || []).map(t => ({ ...t, subs: trackSubs(p, t) }))}
      activeTrackId={activeTrackId} selectedId={editId}
      onSelectTrack={id => { switchTrack(id); }}
      onClipSelect={selectClip}
      onAddTrack={() => openAddTrackDialog()}
      onClipChange={editClipTime}
      onSylChange={editSylTrim}
      onClipCut={cutClipAt}
      onClipMove={moveClipToTrack}
      onKaraDelayChange={editKaraDelay} karaDelayDefault={style.karaokeDelay ?? 0}
      onKaraHoldChange={editKaraHold} karaHoldDefault={style.karaokeHold ?? 0}
      tool={tool} setTool={setTool} spectrum={spectrum} meter={meter}
      onSeek={t => { setTime(t); setPlaying(false); }} />}
    onSave={save} onSaveAs={saveAsCopy} onClose={closeProject} onExport={() => go('/export')}
    onEditAction={handleEditAction} onCanvasChange={patchCanvas} onRename={renameProject}
    onUndo={undo} canUndo={undoRef.current.length > 0}
    onRedo={redo} canRedo={redoRef.current.length > 0}>{center}
    {showWysiwyg && <div className="wysiwyg-modal" onClick={() => setShowWysiwyg(false)}>
      <div className="wysiwyg-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>真实烧录帧 · {tc(time)}</b><button onClick={() => setShowWysiwyg(false)}>✕</button></div>
        <img src={wysiwygUrl} alt="烧录帧" />
        <div className="wysiwyg-foot">
          <span>ffmpeg / libass 渲染 · 与导出成片一致</span>
          <button onClick={() => { setShowWysiwyg(false); setTime(Math.min(duration, time + 1 / fps)); }}>下一帧 →</button>
        </div>
      </div>
    </div>}
    {showShortcuts && <div className="wysiwyg-modal" onClick={() => setShowShortcuts(false)}>
      <div className="shortcuts-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>键盘快捷键</b><button onClick={() => setShowShortcuts(false)}>✕</button></div>
        <div className="shortcuts-grid">
          {[
            ['空格', '播放 / 暂停'],
            ['S', '播放当前句（到行尾自动停，反复听）'], ['D', '播放行尾 500ms'], ['Q / E', '播放头退 / 进 0.5 秒'],
            ['← / →', '逐帧移动'], [', / .', '退 / 进一帧'], ['Shift + ← / →', '前后 1 秒'],
            ['Home / End', '跳到开头 / 结尾'], ['↑ / ↓', '选中上一行 / 下一行'],
            ['I / O', '设当前行为入点 / 出点'], ['Delete', '删除选中字幕行'],
            ['Ctrl + X / C / V', '剪切 / 复制 / 粘贴字幕行（粘贴到播放头）'],
            ['V / H / C / T / Z', '选择 / 手型 / 剃刀 / 文字 / 缩放工具（缩放时 Alt+点击缩小）'],
            ['Ctrl + Z', '撤销'], ['Ctrl + Shift + Z', '重做'], ['Ctrl + S', '保存工程'], ['?', '打开 / 关闭快捷键面板']
          ].map(([k, v]) => <div key={k} className="shortcut-row"><kbd>{k}</kbd><span>{v}</span></div>)}
        </div>
        <div className="shortcuts-foot">配时流程：粘贴文本 → 点「⚡ 自动打轴」自动对齐出每行/每字时间 → 在「词级时间轴」用入/出数值与 ±1 帧微调精修 · 输入框聚焦时仅 Ctrl+S 生效</div>
      </div>
    </div>}
    {showCanvas && <div className="wysiwyg-modal" onClick={() => commitSettingsDrag() || setShowCanvas(false)}>
      <div className="canvas-modal-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>工程设置</b><button onClick={() => { commitSettingsDrag(); setShowCanvas(false); }}>✕</button></div>
        <div className="setting-tabs">
          <button className={settingsTab === 'canvas' ? 'on' : ''} onClick={() => setSettingsTab('canvas')}>画布</button>
          <button className={settingsTab === 'time' ? 'on' : ''} onClick={() => setSettingsTab('time')}>时间</button>
          <button className={settingsTab === 'preview' ? 'on' : ''} onClick={() => setSettingsTab('preview')}>预览</button>
        </div>
        <div className="canvas-modal-body">
          {settingsTab === 'canvas' && <>
            <div className="studio-field"><span>画布规格（预览 · 安全区 · 烧录 · 导出全链路共用）</span>
              <div className="studio-preset-row">
                {CANVAS_PRESETS.map(c => <button key={c.id}
                  className={cv.preset === c.id ? 'on' : ''}
                  onClick={() => patchCanvas({ preset: c.id, w: c.w, h: c.h, orientation: c.orientation })}>{c.name}</button>)}
              </div>
            </div>
            {cv.preset === 'custom' && <div className="studio-sub-times">
              <label><span>宽 px</span><input type="number" value={cv.w} min="320" max="7680" onChange={e => patchCanvas({ w: Number(e.target.value) || 1920 })} /></label>
              <label><span>高 px</span><input type="number" value={cv.h} min="320" max="7680" onChange={e => patchCanvas({ h: Number(e.target.value) || 1080 })} /></label>
            </div>}
            <div className="studio-field"><span>安全区 <b>{p.settings?.safeArea || 90}%</b></span>
              <input type="range" min="60" max="100" value={p.settings?.safeArea || 90}
                onChange={e => patchSettings({ safeArea: Number(e.target.value) }, { live: true })}
                onPointerUp={commitSettingsDrag} onKeyUp={commitSettingsDrag} /></div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前画布</span><b>{canvasRes(cv)}</b></div>
              <div className="studio-stat"><span>方向</span><b>{({ landscape: '横屏', portrait: '竖屏', square: '方屏', custom: '自定义' })[cv.orientation]}</b></div>
            </div>
            <small className="studio-hint">画布同步 WYSIWYG 与 MP4 导出尺寸，已烧录字幕按比例缩放；安全区决定字幕离边缘的最小留白。</small>
          </>}
          {settingsTab === 'time' && <>
            <div className="studio-field"><span>帧率（时间轴刻度 · 时间码 · 逐帧微调 · 帧码导出全链路共用）</span>
              <div className="studio-preset-row">
                {FPS_OPTIONS.map(f => <button key={f}
                  className={Math.abs(fps - f) < 0.01 ? 'on' : ''}
                  onClick={() => patchSettings({ fps: f })}>{f} fps</button>)}
              </div>
            </div>
            <div className="studio-field"><span>时间码显示格式（仅影响界面显示，不改底层秒值）</span>
              <div className="studio-preset-row">
                {TIMECODE_FORMATS.map(([v, label]) => <button key={v}
                  className={tcFormat === v ? 'on' : ''}
                  onClick={() => patchSettings({ tcFormat: v })}>{label}</button>)}
              </div>
            </div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前帧率</span><b>{fps} fps</b></div>
              <div className="studio-stat"><span>时间码示例</span><b>{tc(65.5)}</b></div>
            </div>
            <small className="studio-hint">帧率写入工程，改后时间轴吸附/逐帧、时间码换算与 SCC · EDL · MicroDVD 帧码导出一起变化（23.976 / 29.97 为丢帧标准）。时间码格式只改显示样式。</small>
          </>}
          {settingsTab === 'preview' && <>
            <div className="studio-field"><span>预览底色（同时作为纯色背景 MP4 的导出底色）</span>
              <div className="studio-preset-row">
                {PREVIEW_BG.map(([v, label, color]) => <button key={v}
                  className={previewBg === v ? 'on' : ''}
                  onClick={() => patchSettings({ previewBg: v })}>
                  <i className="bg-swatch" style={{ background: color }} />{label}</button>)}
                <label className={'bg-custom-pick' + (isHexColor(previewBg) ? ' on' : '')}>
                  <i className="bg-swatch" style={{ background: isHexColor(previewBg) ? previewBgColor(previewBg) : 'conic-gradient(#f0b429,#35d99a,#35c8ff,#ff6b9d,#f0b429)' }} />自定义
                  <input type="color" value={previewBgColor(previewBg)} onChange={e => patchSettings({ previewBg: e.target.value })} />
                </label>
              </div>
              <div className="bg-hex-row">
                <span>色值</span>
                <input className="bg-hex-input" value={bgHexDraft} maxLength={7}
                  onChange={e => { const v = e.target.value; setBgHexDraft(v); if (isHexColor(v)) patchSettings({ previewBg: v.toLowerCase() }); }}
                  onBlur={() => setBgHexDraft(previewBgColor(previewBg))} />
              </div>
            </div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前底色</span><b>{previewBgName(previewBg)}</b></div>
              <div className="studio-stat"><span>用途</span><b>预览 + 纯色导出</b></div>
            </div>
            <small className="studio-hint">预设不够用时点「自定义」挑任意颜色，或直接输入 #RRGGBB 色值；此处与预览窗下方底色调色器双向同步，纯色背景 MP4 导出取这里的颜色。</small>
          </>}
        </div>
        <div className="canvas-modal-foot"><button className="btn primary" onClick={() => { commitSettingsDrag(); setShowCanvas(false); }}>完成</button></div>
      </div>
    </div>}
    {showAddTrack && <div className="wysiwyg-modal" onClick={() => setShowAddTrack(false)}>
      <div className="track-dialog-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>新增轨道</b><button onClick={() => setShowAddTrack(false)}>✕</button></div>
        <div className="track-dialog-body">
          <div className="track-dialog-types">
            <button className={newTrackRole === 'caption' ? 'on' : ''} onClick={() => setNewTrackRole('caption')}>
              <b>T 字幕轨</b><small>唱词 / 歌名条 / 对唱分轨</small>
            </button>
            <button className={newTrackRole === 'sticker' ? 'on' : ''} onClick={() => setNewTrackRole('sticker')}>
              <b>▣ 图片 / 视频轨</b><small>标识、贴纸、动态素材</small>
            </button>
          </div>
          <label className="studio-field"><span>轨道名称</span>
            <input autoFocus value={newTrackName} placeholder={newTrackRole === 'sticker' ? '图片 / 视频轨 ' + ((p.tracks || []).length + 1) : '字幕轨 ' + ((p.tracks || []).length + 1)}
              onChange={e => setNewTrackName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') confirmAddTrack(); }} />
          </label>
          <small className="studio-hint">新增轨道会显示在时间轴轨道区；点该轨道即可在右侧属性面板设置来源、样式与位置。</small>
        </div>
        <div className="track-dialog-foot">
          <button onClick={() => setShowAddTrack(false)}>取消</button>
          <button className="btn primary" onClick={confirmAddTrack}>创建轨道</button>
        </div>
      </div>
    </div>}
    {notice && <div className="wysiwyg-modal notice-modal" onClick={() => setNotice('')}>
      <div className="notice-box" onClick={e => e.stopPropagation()}>
        <div className="notice-msg">{notice}</div>
        <button className="btn primary" onClick={() => setNotice('')}>确定</button>
      </div>
    </div>}
  </StudioFrame>;
}

/* ============ 新建工程：四步向导 ============ */
