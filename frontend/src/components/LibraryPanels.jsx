// frontend/src/components/LibraryPanels.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useRef } from 'react';
import { drawCard } from '../canvas-engine.js';
import { paintFxSample, paintLayoutSample, paintSceneSample } from '../fx-engine.js';
import { FX_TEMPLATES, FX_CATEGORIES, FX_TAGS, fxCatsForMode, fxDefaultCat, fxAllowedForMode } from '../fx-presets.js';
import { LAYOUT_PRESETS, LAYOUT_CATEGORIES } from '../layout-presets.js';
import { SCENE_TEMPLATES, SCENE_CATEGORIES } from '../track-model.js';
import { CARD_CATEGORIES } from '../card-timing.js';

export function FxThumb({ fx, sample }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const W = 240, H = 100;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    paintFxSample(ctx, fx, W, H, sample || '花字');
  }, [fx, sample]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

export function FxLibrary({ activeId, onApply, onSave, compact, mode, onlyCats = null }) {
  // onlyCats 用于右侧「动画 / 花字 / 特效库」独立入口：每个入口只看自己的分类
  const cats = onlyCats
    ? FX_CATEGORIES.filter(c => onlyCats.includes(c.id))
    : fxCatsForMode(mode);
  const [cat, setCat] = useState(() => onlyCats ? (cats[0]?.id || '') : fxDefaultCat(mode));
  const [tag, setTag] = useState('');
  const [q, setQ] = useState('');
  // 模式切换时：默认分类跳到该模式主类，并清掉可能已失效的 tag，避免空列表
  useEffect(() => {
    setCat(onlyCats ? (cats[0]?.id || '') : fxDefaultCat(mode));
    setTag('');
  }, [mode, onlyCats?.join(',')]);
  const allowed = onlyCats || fxAllowedForMode(mode);
  const list = FX_TEMPLATES.filter(t =>
    allowed.includes(t.cat) &&                            // 只显示当前模式允许的分类
    (cat ? t.cat === cat : true) &&
    (!tag || t.tag === tag) &&
    (!q || t.name.includes(q) || t.desc.includes(q) || t.tag.includes(q))
  );
  const sampleByCat = { text: '字幕', anim: '绽放', bubble: '对白', flower: '花字' };
  return <div className={'fx-lib' + (compact ? ' compact' : '')}>
    <div className="fx-cats">
      {cats.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags">
        <button className={!tag ? 'on' : ''} onClick={() => setTag('')}>全部</button>
        {FX_TAGS.map(t => <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(t)}>{t}</button>)}
      </div>
      <input className="fx-search" placeholder="搜索特效…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="fx-grid">
      {list.map(t => <button key={t.id} className={'fx-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="fx-thumb">
          <FxThumb fx={t.fx} sample={sampleByCat[t.cat] || '花字'} />
          {t.vip && <span className="fx-vip" title="精选特效">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="应用此特效">应用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.tag}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的特效，换个分类或关键词试试</div>}
    </div>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前字幕样式保存到我的模板</button>}
  </div>;
}

/* ============ 排版模板库（成品版式，一键套用到字幕组） ============ */
export function LayoutThumb({ tpl }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const W = 260, H = 108;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    paintLayoutSample(ctx, tpl, W, H);
  }, [tpl]);
  return <canvas ref={ref} className="layout-thumb-canvas" />;
}

export function LayoutLibrary({ activeId, onApply, onSave, mode }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = LAYOUT_PRESETS.filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  return <div className="layout-lib">
    <div className="layout-hint">选一个成品版式，一键套用到全片字幕：位置 · 对齐 · 字号 · 行距 · 花字 · 双语都一起变。</div>
    <div className="fx-cats">
      {LAYOUT_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags"><span className="layout-count">{list.length} 套排版</span></div>
      <input className="fx-search" placeholder="搜索排版…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="layout-thumb">
          <LayoutThumb tpl={t} />
          {t.vip && <span className="fx-vip" title="精选版式">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此版式">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的排版，换个分类或关键词试试</div>}
    </div>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前排版保存到我的模板</button>}
  </div>;
}

export function SceneThumb({ tpl }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = 220; c.height = 92;
    paintSceneSample(c.getContext('2d'), tpl, c.width, c.height);
  }, [tpl]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

export function SceneLibrary({ activeId, onApply }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = SCENE_TEMPLATES.filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  return <div className="layout-lib">
    <div className="layout-hint">场景模板 = 一整套多轨布局（对唱分轨 / 歌名+歌词+口播 / 竖排 / 飘动）。套用后自动建立轨道，主字幕数据不变。</div>
    <div className="fx-cats">
      {SCENE_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags"><span className="layout-count">{list.length} 套场景</span></div>
      <input className="fx-search" placeholder="搜索场景…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="layout-thumb">
          <SceneThumb tpl={t} />
          {t.vip && <span className="fx-vip" title="精选">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此场景">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的场景</div>}
    </div>
  </div>;
}

export function CardThumb({ tpl }) {
  const ref = useRef(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = 320; c.height = 180;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, c.width, c.height);
    const card = { ...tpl.card, text: tpl.sampleText || '', subtitle: tpl.sampleSubtitle || '' };
    const dur = Number(card.duration) || 3;
    drawCard(ctx, c.width, c.height, c.height / 1080,
      { card, start: 0, end: dur }, dur / 2, () => setTick(t => t + 1));
  }, [tpl, tick]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

export function CardTemplateLibrary({ which, builtins, customs, activeId, replaceText, onReplaceText, onApply, onSave }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = [...builtins, ...customs].filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  const label = which === 'intro' ? '片头' : '片尾';
  return <div className="layout-lib card-tpl-lib">
    <div className="layout-hint">{list.length} 套{label}模板 · 点缩略图一键套用外观与时长，默认保留已填文字</div>
    <div className="card-tpl-bar">
      <div className="fx-cats">
        {CARD_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
      </div>
      <input className="fx-search" placeholder="搜索…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')}
        onClick={() => onApply(t, replaceText)} title={t.desc}>
        <div className="layout-thumb">
          <CardThumb tpl={t} />
          {t._custom && <span className="fx-vip" title="我的模板">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此模板">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的{label}模板</div>}
    </div>
    <label className="studio-check card-tpl-replace"><input type="checkbox" checked={replaceText} onChange={e => onReplaceText(e.target.checked)} /> 套用时同时填入示例文字</label>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前{label}保存到我的模板</button>}
  </div>;
}

/* ============ 外壳 ============ */
