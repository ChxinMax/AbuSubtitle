// frontend/src/components/ASR.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useContext } from 'react';
import { DEFAULT_STYLE } from '../constants.js';
import { api, parseSubtitleText, wordsToSubtitles } from '../api.js';
import { AppCtx } from '../app-context.js';
import { fmt } from '../helpers.js';
import { ensureDefaultTracks } from '../track-model.js';

export function ASR() {
  const { go, setProject, discardDraft, health } = useContext(AppCtx);
  const [sourceMode, setSourceMode] = useState('asr');   // asr 语音识别 | paste 粘贴字幕
  const [pasteText, setPasteText] = useState('');
  const [file, setFile] = useState(null);
  const [lang, setLang] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ pct: 0, label: '' });
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [models, setModels] = useState([]);
  const [modelKey, setModelKey] = useState('base');
  const [hotwords, setHotwords] = useState('');
  const [postRulesText, setPostRulesText] = useState('');   // 每行「错词=>对词」
  const [rulesSaved, setRulesSaved] = useState(false);
  const [diarize, setDiarize] = useState(true);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    api.asrModels().then(r => {
      setModels(r.models || []);
      const act = (r.models || []).find(m => m.active);
      if (act) setModelKey(act.key);
    }).catch(() => {});
    api.config().then(c => {
      if (c.hotwords) setHotwords(c.hotwords);
      if (Array.isArray(c.postRules) && c.postRules.length) {
        setPostRulesText(c.postRules.map(r => (r[0] || '') + '=>' + (r[1] || '')).join('\n'));
      }
    }).catch(() => {});
  }, []);

  const savePostRules = async () => {
    const rules = postRulesText.split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { const i = l.indexOf('=>'); return i >= 0 ? [l.slice(0, i).trim(), l.slice(i + 2).trim()] : [l, '']; })
      .filter(r => r[0] && r[1]);
    try { await api.setPostRules(rules); setRulesSaved(true); setTimeout(() => setRulesSaved(false), 2000); }
    catch (e) { setError(e.message); }
  };

  const switchModel = async (key) => {
    setModelKey(key);
    try { await api.setModel(key); } catch (e) { setError(e.message); }
  };

  const run = async () => {
    if (!file) { setError('请先选择音频文件'); return; }
    setBusy(true); setError(''); setResult(null);
    try {
      const data = await api.transcribe(file, lang, (pct, label) => setProgress({ pct, label }),
        diarize, modelKey, hotwords || null);
      const subs = wordsToSubtitles(data.words, data.duration);
      setResult({ ...data, subs });
      // 素材上传后端，供视频烧录使用（失败不影响识别主流程）
      let uploaded = null;
      try { uploaded = await api.uploadMedia(file); } catch (e) { /* 忽略：无素材时烧录退化为黑底 */ }
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: file.name.replace(/\.[^.]+$/, ''), mode: 'karaoke',
        createdAt: Date.now(), updatedAt: Date.now(), duration: data.duration,
        media: { name: file.name, fileName: file.name, duration: data.duration, type: file.type,
                 mediaId: uploaded ? uploaded.id : '' },
        settings: { fps: 30, resolution: '1280x720', safeArea: 90, gapHold: true, maxLines: 2 },
        style: DEFAULT_STYLE, subtitles: subs, selectedId: null
      };
      const full = ensureDefaultTracks(p); // 识别文本留在主轨，同时默认建一条辅字幕轨
      await api.saveProject(full);
      setProject(full);
      discardDraft();   // 识别结果落盘为正式工程，退出草稿态
      sessionStorage.setItem('abusub.current', full.id);
    } catch (e) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const runPaste = async () => {
    if (!pasteText.trim()) { setError('请先粘贴字幕内容'); return; }
    setBusy(true); setError(''); setResult(null);
    try {
      let lines = [];
      try { lines = await api.parseSubtitle('pasted.txt', pasteText, 30); } catch (e) { /* 离线降级 */ }
      if (!lines.length) lines = parseSubtitleText(pasteText, 0);
      if (!lines.length) { setError('没有解析出字幕，请检查粘贴的内容是否为空或格式有误'); setBusy(false); return; }
      const dur = Math.max(0, ...lines.map(l => l.end), 5);
      setResult({ source: 'paste', subs: lines, duration: dur });
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: '粘贴字幕工程', mode: 'karaoke',
        createdAt: Date.now(), updatedAt: Date.now(), duration: dur,
        media: {},
        settings: { fps: 30, resolution: '1280x720', safeArea: 90, gapHold: true, maxLines: 2 },
        style: DEFAULT_STYLE, subtitles: lines, selectedId: null
      };
      const full = ensureDefaultTracks(p); // 识别文本留在主轨，同时默认建一条辅字幕轨
      await api.saveProject(full);
      setProject(full);
      discardDraft();   // 粘贴字幕落盘为正式工程，退出草稿态
      sessionStorage.setItem('abusub.current', full.id);
    } catch (e) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const activeModel = models.find(m => m.key === modelKey);
  return (
    <div className="page asr-page">
      <div className="page-head"><h2>字幕识别</h2><p>AI 从音频识别词级时间戳，或直接粘贴现成字幕——两种方式都由本机处理</p></div>
      <div className="panel">
        <div className={'asr-layout' + (sourceMode === 'paste' ? ' asr-single' : '')}>
        <div className="asr-col">
        <div className="field"><span>字幕来源</span>
          <div className="wiz-style-tabs">
            <button type="button" className={sourceMode === 'asr' ? 'on' : ''} onClick={() => { setSourceMode('asr'); setError(''); }}>◎ AI 语音识别</button>
            <button type="button" className={sourceMode === 'paste' ? 'on' : ''} onClick={() => { setSourceMode('paste'); setError(''); }}>✎ 复制粘贴字幕</button>
          </div>
        </div>
        {sourceMode === 'asr' ? <>
        <div className="asr-row">
          <label className="field"><span>音频文件</span>
            <input type="file" accept="audio/*,video/*" onChange={e => setFile(e.target.files[0] || null)} />
          </label>
          <label className="field"><span>识别语言</span>
            <select value={lang} onChange={e => setLang(e.target.value)}>
              <option value="auto">自动检测</option>
              <option value="zh">中文</option><option value="en">英文</option>
              <option value="ja">日文</option><option value="ko">韩文</option>
            </select>
          </label>
        </div>
        <button className="btn ghost mini" onClick={() => setAdvanced(v => !v)}>{advanced ? '▾ 收起高级选项' : '▸ 高级选项（热词 / 说话人）'}</button>
        {advanced && <div className="asr-advanced">
          <label className="field"><span>热词表（专有名词/人名，空格分隔，提升识别率）</span>
            <input value={hotwords} onChange={e => setHotwords(e.target.value)}
              placeholder="例如：自然资源 实干争先  Xamarin" />
          </label>
          <button className="btn mini" onClick={async () => { try { await api.setHotwords(hotwords); } catch (e) { setError(e.message); } }}>保存热词</button>
          <label className="field"><span>后处理纠错规则（每行「错词=&gt;对词」，识别后自动替换）</span>
            <textarea value={postRulesText} onChange={e => setPostRulesText(e.target.value)} rows={3}
              placeholder={"例如：\n人工知能=>人工智能\n周杰伦=>周杰轮"} />
          </label>
          <button className="btn mini" onClick={savePostRules}>{rulesSaved ? '✓ 已保存' : '保存纠错规则'}</button>
          <label className="field inline asr-diar-toggle">
            <input type="checkbox" checked={diarize} onChange={e => setDiarize(e.target.checked)} />
            <span>启用说话人区分（自动检测人数，多人访谈/会议适用）</span>
          </label>
        </div>}
        <button className="btn primary" onClick={run} disabled={busy || !file}>{busy ? '识别中…' : '◎ 开始识别'}</button>
        </> : <>
        <label className="field"><span>粘贴字幕内容</span>
          <textarea value={pasteText} onChange={e => setPasteText(e.target.value)} rows={10}
            placeholder={'每行一句字幕，或直接粘贴 SRT / VTT / ASS / LRC 格式：\n\n00:00:01,000 --> 00:00:03,000\n第一句字幕\n\n00:00:03,500 --> 00:00:06,000\n第二句字幕'} />
          <small className="field-hint">支持 ASS / SSA / SRT / VTT / LRC / KSC / TTML / 词级 JSON / 纯文本；ASS 卡拉OK 与词级 JSON 的逐字时间戳完整还原。</small>
        </label>
        <button className="btn primary" onClick={runPaste} disabled={busy || !pasteText.trim()}>{busy ? '解析中…' : '◎ 解析并创建工程'}</button>
        </>}
        </div>
        {sourceMode === 'asr' && <div className="asr-col">
          <div className="field"><span>识别模型</span>
            <div className="asr-models asr-models-side">
              {models.length === 0 && <span className="hint">加载模型列表…</span>}
              {models.map(m => (
                <button key={m.key} disabled={!m.available}
                  className={'asr-model-card ' + (modelKey === m.key ? 'on ' : '') + (m.available ? '' : 'missing')}
                  onClick={() => switchModel(m.key)}>
                  <b>{m.label}</b>
                  <small>{m.available ? m.note + ' · ' + m.sizeMB + 'MB' : '未下载'}</small>
                  {modelKey === m.key && <i className="asr-model-check">✓</i>}
                </button>
              ))}
            </div>
          </div>
        </div>}
        </div>
        {busy && sourceMode === 'asr' && <div className="progress"><div className="bar" style={{ width: progress.pct + '%' }}></div><span>{progress.pct}% {progress.label}</span></div>}
        {error && <div className="alert err">{error}</div>}
        {result && (
          <div className="result">
            <div className="alert ok">{result.source === 'paste' ? '解析完成' : '识别完成'}：{result.subs.length} 行字幕
              {result.source === 'paste' ? ' · 来源 粘贴文本' : ' · 语言 ' + result.language + ' · 设备 ' + result.device + '/' + result.compute + (activeModel ? ' · 模型 ' + activeModel.label : '') + (result.speakers && result.speakers.length ? ' · 说话人 ' + new Set(result.speakers.map(s => s.speaker)).size + ' 位' : '')}</div>
            <div className="sub-preview">
              {result.subs.slice(0, 12).map(s => (
                <div key={s.id} className="sub-row"><span className="sub-time">{fmt(s.start)} → {fmt(s.end)}</span>
                  {s.speaker && <span className="spk-tag">{s.speaker}</span>}<b>{s.text}</b></div>
              ))}
            </div>
            <button className="btn primary" onClick={() => go('/editor')}>进入编辑器精修 →</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================
   时间校准：锚点分段线性映射（Subtitle Edit 两点/多点同步同款）
   anchors: [{from: 字幕原时间, to: 实际正确时间}]，按 from 排序。
   区间内线性插值；区间外按首/末段斜率外推，保证整体连续。
   ============================================================ */
