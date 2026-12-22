// frontend/src/components/NewProject.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useRef, useContext } from 'react';
import { CANVAS_PRESETS, canvasRes, BUILTIN_TEMPLATES, MODES } from '../constants.js';
import { drawSubtitleCanvas } from '../canvas-engine.js';
import { api, parseSubtitleText, wordsToSubtitles } from '../api.js';
import { AppCtx } from '../app-context.js';
import { formatDur } from '../helpers.js';
import { FX_TEMPLATES, FX_BY_ID, fxToStyle, fxDefaultCat, fxAllowedForMode } from '../fx-presets.js';
import { FxLibrary } from './LibraryPanels.jsx';
import { ModeTabs } from './Shell.jsx';
import { ASR } from './ASR.jsx';
import { parseHash } from '../router.js';

export function NewProject() {
  const { go, createProject } = useContext(AppCtx);
  // 从首页「模式卡」跳转时带 ?mode=media|karaoke，据此初始化向导模式
  const initialMode = parseHash().params.mode;
  const [mainMode, setMainMode] = useState(MODES.some(m => m.id === initialMode) ? initialMode : 'karaoke');
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [mediaFile, setMediaFile] = useState(null);      // 步骤1：音频/视频
  const [mediaUrl, setMediaUrl] = useState('');           // 本地预览 URL
  const [mediaId, setMediaId] = useState('');             // 后端素材 id（供烧录）
  const [lyricMode, setLyricMode] = useState('asr');      // asr | text | file
  const [lyricText, setLyricText] = useState('');
  const [lyricFile, setLyricFile] = useState(null);
  const [asrLang, setAsrLang] = useState('auto');
  const [presetId, setPresetId] = useState('karaoke-blue');
  const [fxPresetId, setFxPresetId] = useState('');   // 花字/特效模板 id；空=用基础模板
  const [canvasId, setCanvasId] = useState('landscape-1080p');
  const [subs, setSubs] = useState([]);
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previewRef = React.useRef(null);
  const previewTime = 2; // 预览停在第 2 秒，若有字幕则取一句

  const fxPreset = fxPresetId ? FX_BY_ID[fxPresetId] : null;
  const preset = fxPreset
    ? { id: fxPreset.id, name: fxPreset.name, style: fxToStyle(fxPreset) }
    : (BUILTIN_TEMPLATES.find(t => t.id === presetId) || BUILTIN_TEMPLATES[0]);
  const canvasPreset = CANVAS_PRESETS.find(c => c.id === canvasId) || CANVAS_PRESETS[0];
  const previewProject = { style: preset.style, settings: { canvas: { ...canvasPreset } }, subtitles: subs.length ? subs : [
    { start: 0, end: 5, text: '让每一句字幕都恰到好处' }
  ] };

  useEffect(() => {
    const c = previewRef.current;
    if (c) drawSubtitleCanvas(c, previewProject, previewTime);
  }, [presetId, canvasId, subs]);

  useEffect(() => {
    const first = BUILTIN_TEMPLATES.find(t => t.mode === mainMode);
    if (first) setPresetId(first.id);
    // 切模式后：若已选花字模板不属于新模式可用分类，退回基础模板
    const allowed = fxAllowedForMode(mainMode);
    setFxPresetId(cur => (cur && !allowed.includes(FX_BY_ID[cur]?.cat)) ? '' : cur);
  }, [mainMode]);

  const SUB_FILE_RE = /\.(ass|ssa|srt|vtt|json|lrc|ksc|ttml|dfxp|imsc|xml|txt|sbv|smi|sub|scc|edl|fcpxml)$/i;
  const pickMaterial = async (f) => {
    if (!f) { setMediaFile(null); setMediaUrl(''); setLyricFile(null); setSubs([]); setDuration(0); setError(''); return; }
    if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
    setError('');
    if (!SUB_FILE_RE.test(f.name)) {
      // 音视频：原媒体路径（AI 打点 + 烧录用）
      setMediaFile(f); setLyricFile(null);
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(f));
      return;
    }
    // 字幕文件：即时解析，带入步骤②
    setMediaFile(null); setLyricFile(f);
    try {
      const txt = await f.text();
      let lines = [];
      try { lines = await api.parseSubtitle(f.name, txt, 30); } catch (e) { /* 离线降级 */ }
      if (!lines.length) lines = parseSubtitleText(txt, 0);
      setSubs(lines);
      setDuration(Math.max(0, ...lines.map(l => l.end), 0));
      setLyricMode('file');
    } catch (err) { setError('字幕文件解析失败：' + (err.message || err)); }
  };

  const probeDuration = (file) => new Promise(resolve => {
    const el = document.createElement(file.type.startsWith('video') ? 'video' : 'audio');
    el.preload = 'metadata'; el.onloadedmetadata = () => resolve(isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => resolve(0); el.src = URL.createObjectURL(file);
  });

  const doASR = async () => {
    if (!mediaFile) { setError('请先在步骤①选择音频或视频'); return false; }
    setBusy(true); setError('');
    try {
      const data = await api.transcribe(mediaFile, asrLang);
      const lines = wordsToSubtitles(data.words, data.duration);
      setSubs(lines); setDuration(data.duration || 0);
      // 上传素材到后端供视频烧录（失败不阻断向导）
      try { const up = await api.uploadMedia(mediaFile); setMediaId(up.id); } catch (e) {}
      return true;
    } catch (e) { setError(e.message || String(e)); return false; }
    finally { setBusy(false); }
  };

  const doText = async () => {
    const txt = lyricFile ? await lyricFile.text() : lyricText;
    let lines = [];
    // 优先用系统统一解析器（与导出端同源）：ASS/SSA/SRT/VTT/LRC/KSC/TTML/词级JSON 都能回导，
    // 且能还原卡拉OK \k 与词级 words 的 syllables 时间戳。文件名带扩展名可精确分派，粘贴文本走内容嗅探。
    try {
      lines = await api.parseSubtitle(lyricFile ? lyricFile.name : 'pasted.txt', txt, 30);
    } catch (e) { /* 后端不可用则降级到简化版 */ }
    // 兜底：纯文本按行铺开 / SRT / VTT / LRC（后端解析器对纯文本返回空）
    if (!lines.length) lines = parseSubtitleText(txt, duration);
    if (!lines.length) { setError('没有解析出字幕，请检查内容'); return false; }
    setSubs(lines);
    if (!duration) setDuration(Math.max(...lines.map(l => l.end), 5));
    return true;
  };

  const next = async () => {
    setError('');
    if (step === 0) {
      if (mediaFile) setDuration(await probeDuration(mediaFile));
      else if (lyricFile && subs.length) setLyricMode('file'); // 字幕文件已在步骤①解析好，带入步骤②
      else setLyricMode(m => m === 'asr' ? 'text' : m);        // 无素材：手动粘贴起步，不走 ASR
      setStep(1); return;
    }
    if (step === 1) {
      const ok = lyricMode === 'asr' ? await doASR() : await doText();
      if (ok) setStep(2);
      return;
    }
    if (step === 2) { setStep(3); return; }
  };

  const finish = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      let mid = mediaId;
      if (mediaFile && !mid) { const up = await api.uploadMedia(mediaFile); mid = up.id; }
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: name || '未命名工程', mode: mainMode, templateId: preset.id,
        createdAt: Date.now(), updatedAt: Date.now(), duration,
        media: mediaFile ? { name: mediaFile.name, fileName: mediaFile.name, duration, type: mediaFile.type, mediaId: mid } : {},
        settings: { fps: 30, resolution: canvasRes(canvasPreset), canvas: { ...canvasPreset }, safeArea: 90, gapHold: true, maxLines: 2 },
        style: preset.style, subtitles: subs, selectedId: null
      };
      await createProject(p);   // 等待落盘 + 跳转完成，避免竞态与吞错
    } catch (e) { setError('创建工程失败：' + (e.message || e)); setBusy(false); }
  };

  const STEPS = ['素材导入', '字幕来源', '风格样式', '开始创作'];
  return (
    <div className="page">
      <div className="page-head"><h2>新建项目</h2><p>四步完成：素材 → 字幕 → 风格 → 创作</p></div>
      <ModeTabs active={mainMode} onSelect={(m) => m.id === 'live' ? go('/live') : setMainMode(m.id)} />
      <div className="wizard-steps">
        {STEPS.map((s, i) => <div key={s} className={'wstep ' + (i === step ? 'on' : '') + (i < step ? 'done' : '')}>
          <span className="wstep-n">{i < step ? '✓' : i + 1}</span><span>{s}</span>
        </div>)}
      </div>
      <div className="panel wizard-panel">
        {step === 0 && <>
          <h3 className="wtitle">① 导入素材</h3>
          <p className="wdesc">音视频用于自动打点，字幕文件直接解析导入（系统导出的格式都能回导）。文件在本机处理，不会上传外网。</p>
          <label className="field"><span>工程名称</span><input value={name} onChange={e => setName(e.target.value)} placeholder="输入工程名称" /></label>
          <label className="field"><span>音频 / 视频 / ASS / SRT / VTT / JSON / LRC / KSC / TTML 文件</span>
            <input type="file" accept="audio/*,video/*,.ass,.ssa,.srt,.vtt,.json,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" onChange={e => pickMaterial(e.target.files[0] || null)} />
          </label>
          <div className="field"><span>画布规格（竖屏短视频 / 横屏影视 / 方屏社交）</span>
            <div className="style-grid">
              {CANVAS_PRESETS.map(c => <button type="button" key={c.id}
                className={'style-card ' + (canvasId === c.id ? 'on' : '')}
                onClick={() => setCanvasId(c.id)}>
                <b>{c.name}</b><small>{c.w}×{c.h}</small>
              </button>)}
            </div>
          </div>
          {mediaFile && <div className="alert ok">已选择媒体：{mediaFile.name}（{(mediaFile.size / 1048576).toFixed(1)} MB）</div>}
          {lyricFile && <div className="alert ok">已解析字幕：{lyricFile.name} · {subs.length} 行（完成时间 {(Math.max(0, ...subs.map(s => s.end)) || 0).toFixed(1)}s）</div>}
        </>}

        {step === 1 && <>
          <h3 className="wtitle">② 字幕来源</h3>
          <p className="wdesc">用本机 AI 从素材识别，或粘贴/导入现成字幕。</p>
          <label className="field"><span>来源方式</span>
            <select value={lyricMode} onChange={e => setLyricMode(e.target.value)}>
              <option value="asr">AI 语音识别（本机 GPU/CPU）</option>
              <option value="text">粘贴文本 / 字幕</option>
              <option value="file">导入字幕文件（ASS/SRT/VTT/LRC/KSC/TTML/词级JSON/TXT）</option>
            </select>
          </label>
          {lyricMode === 'asr' && <>
            <label className="field"><span>识别语言</span>
              <select value={asrLang} onChange={e => setAsrLang(e.target.value)}>
                <option value="auto">自动检测</option><option value="zh">中文</option>
                <option value="en">英文</option><option value="ja">日文</option><option value="ko">韩文</option>
              </select>
            </label>
            <div className="hint-block">点击"识别并继续"后，本机工作站会用 faster-whisper 生成词级时间戳并自动切句。</div>
          </>}
          {lyricMode === 'text' && <label className="field"><span>文本 / 字幕（每行一句，或粘贴 SRT / VTT / ASS / LRC / TTML 内容）</span>
            <textarea value={lyricText} onChange={e => setLyricText(e.target.value)} rows={8} placeholder={'第一行文本\n第二行文本\n\n或粘贴 SRT：\n00:00:00,000 --> 00:00:03,000\n字幕内容\n\n也支持粘贴 ASS / VTT / LRC / TTML 全文'} />
          </label>}
          {lyricMode === 'file' && <label className="field"><span>字幕文件（系统导出的格式都能回导，含 ASS 卡拉OK 与词级时间戳）</span>
            <input type="file" accept=".srt,.vtt,.ass,.ssa,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.json,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" onChange={async e => {
              const f = e.target.files[0] || null;
              setLyricFile(f); setError('');
              if (!f) { setSubs([]); return; }
              try {
                const txt = await f.text();
                let lines = [];
                try { lines = await api.parseSubtitle(f.name, txt, 30); } catch (err) { /* 离线降级 */ }
                if (!lines.length) lines = parseSubtitleText(txt, duration);
                setSubs(lines);
                if (!duration) setDuration(Math.max(0, ...lines.map(l => l.end), 0));
              } catch (err) { setError('字幕文件解析失败：' + (err.message || err)); }
            }} />
            <small className="field-hint">支持 ASS / SSA / SRT / VTT / LRC / KSC / TTML / 词级 JSON / SCC / EDL / FCPXML / TXT 等；系统导出的字幕格式都能回导，卡拉OK逐字与词级时间戳完整还原。</small>
            {lyricFile && subs.length > 0 && <div className="alert ok" style={{ marginTop: 8 }}>已加载：{lyricFile.name} · {subs.length} 行</div>}
          </label>}
        </>}

        {step === 2 && <>
          <h3 className="wtitle">③ 风格样式</h3>
          <p className="wdesc">选择字幕模板或花字特效，实时预览会按你选的画布比例显示，并写入工程供编辑器与导出共用。</p>
          <div className="wiz-style-tabs">
            <button className={!fxPresetId ? 'on' : ''} onClick={() => setFxPresetId('')}>基础模板</button>
            <button className={fxPresetId ? 'on' : ''} onClick={() => {
              if (!fxPresetId) { const first = FX_TEMPLATES.find(t => t.cat === fxDefaultCat(mainMode)); setFxPresetId(first ? first.id : FX_TEMPLATES[0].id); }
            }}>✦ 花字 / 特效库</button>
          </div>
          {!fxPresetId
            ? <div className="style-grid">
                {BUILTIN_TEMPLATES.filter(t => t.mode === mainMode).map(t => <button key={t.id} className={'style-card ' + (presetId === t.id ? 'on' : '')}
                  onClick={() => setPresetId(t.id)}>
                  <b>{t.name}</b><small>{t.desc}</small>
                </button>)}
              </div>
            : <FxLibrary mode={mainMode} activeId={fxPresetId} onApply={(t) => setFxPresetId(t.id)} />}
          <div className="preview-wrap wizard-preview"><canvas ref={previewRef} className="preview" style={{ aspectRatio: canvasPreset.w / canvasPreset.h, maxHeight: 320 }}></canvas></div>
        </>}

        {step === 3 && <>
          <h3 className="wtitle">④ 开始创作</h3>
          <div className="summary">
            <div><span>工程名称</span><b>{name || '未命名工程'}</b></div>
            <div><span>素材</span><b>{mediaFile?.name || '无'}</b></div>
            <div><span>字幕行数</span><b>{subs.length} 行</b></div>
            <div><span>时长</span><b>{formatDur(duration)}</b></div>
            <div><span>模式</span><b>{MODES.find(m => m.id === mainMode)?.name.replace('模式', '')}</b></div>
            <div><span>画布</span><b>{canvasPreset.name}</b></div>
            <div><span>模板</span><b>{preset.name}</b></div>
          </div>
          <div className="hint-block">点击"创建并进入编辑器"后，工程会真实保存到本机后端工程库（不是下载到磁盘）。</div>
        </>}

        {error && <div className="alert err">{error}</div>}
        <div className="wizard-actions">
          {step > 0 && <button className="btn" onClick={() => setStep(s => s - 1)}>← 上一步</button>}
          {step < 3
            ? <button className="btn primary" onClick={next} disabled={busy}>{busy ? '识别中…' : '下一步 →'}</button>
            : <button className="btn primary" onClick={finish}>创建并进入编辑器 →</button>}
        </div>
      </div>
    </div>
  );
}

/* ============ 实时直播字幕工作台 ============ */
