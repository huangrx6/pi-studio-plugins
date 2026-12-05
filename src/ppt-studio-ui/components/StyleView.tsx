import { useEffect, useMemo, useState } from 'react';
import { Check, Lock, Palette, Send, Sparkles, Unlock } from 'lucide-react';
import { dispatchToAi, invoke, notifyHost } from '../bridge';
import type { DeckRecord, EnvInfo, SlideEntry, StyleFamilyPreset, StyleSpec } from '../types';
import { SlideCanvas } from './SlideCanvas';

const COLOR_KEYS: Array<{ key: keyof StyleSpec['colors']; label: string }> = [
  { key: 'bg', label: '画布底色' },
  { key: 'surface', label: '卡片表面' },
  { key: 'border', label: '细边框' },
  { key: 'text', label: '正文文字' },
  { key: 'muted', label: '次要标注' },
  { key: 'primary', label: '主色 (65%)' },
  { key: 'secondary', label: '辅色 (25%)' },
  { key: 'accent', label: '强调色 (10%)' },
];

function buildSampleSlides(deck: DeckRecord): SlideEntry[] {
  const existing = deck.slides || [];
  const cover = existing.find((s) => s.prototype === 'cover');
  const points = existing.find((s) => s.prototype === 'points');
  const dataSlide = existing.find((s) => s.prototype === 'stats' || s.prototype === 'chart');
  const compareOrQuote = existing.find((s) => s.prototype === 'compare' || s.prototype === 'quote');

  const title = deck.title || '专题演示文稿';
  const core = deck.brief?.coreMessage || '围绕核心目标收敛资源，实现关键指标稳步跃升';
  const outlineHeads = (deck.outline || []).filter((o) => o.prototype !== 'cover').slice(0, 3);

  return [
    cover || {
      id: 'sample-cover',
      prototype: 'cover',
      slots: {
        eyebrow: deck.brief?.occasion || '专题评审',
        title,
        subtitle: core,
        meta: [deck.author || '演示团队', deck.brief?.durationOrPages || '15 分钟'].filter(Boolean).join(' · '),
      },
    },
    points || {
      id: 'sample-points',
      prototype: 'points',
      slots: {
        title: outlineHeads[0]?.title || `${title}：三项核心洞察`,
        source: deck.brief?.materialsSummary || '真实主题样例',
        items: [
          {
            icon: 'fa/FaChartLine',
            heading: outlineHeads[0]?.title || '聚焦核心方向',
            body: outlineHeads[0]?.coreMessage || core,
          },
          {
            icon: 'fa/FaUsers',
            heading: outlineHeads[1]?.title || '贴合受众诉求',
            body: outlineHeads[1]?.coreMessage || (deck.brief?.audience ? `面向 ${deck.brief.audience} 输出清晰行动结论。` : '用结构化卡片呈现核心论点，杜绝大段文字堆砌。'),
          },
          {
            icon: 'fa/FaFlag',
            heading: outlineHeads[2]?.title || '明确推进节奏',
            body: outlineHeads[2]?.coreMessage || '先试做验证版式与风格，确认后再全量交付。',
          },
        ],
      },
    },
    dataSlide || {
      id: 'sample-stats',
      prototype: 'stats',
      slots: {
        title: `${title}：关键量化维度`,
        source: '示意口径（正式页按实际素材填写）',
        metrics: [
          { icon: 'fa/FaRocket', value: '12 列', label: '标准网格约束', detail: '卡片对齐误差 ≤ 0.05 英寸' },
          { icon: 'fa/FaCheckCircle', value: '0 错误', label: '测量层硬门禁', detail: '杜绝文字溢出、越界与遮挡' },
          { icon: 'fa/FaClock', value: '16:9', label: '宽屏演示比例', detail: '纯色无渐变，PowerPoint 精准复现' },
        ],
      },
    },
    compareOrQuote || {
      id: 'sample-compare',
      prototype: 'compare',
      slots: {
        title: '视觉方案对比效果示意',
        source: deck.brief?.purpose || '风格样例',
        columns: [
          {
            tag: '信息层级',
            heading: '清晰主次与呼吸感',
            highlight: false,
            points: ['标题 ≥ 36pt、正文 ≥ 14pt', '正文与卡片统一左对齐', '单一主色与克制留白'],
          },
          {
            tag: '强调焦点',
            heading: '单点突出核心结论',
            highlight: true,
            points: ['仅用 10% 强调色标注推荐项', '严禁装饰色条、渐变与模糊阴影', '确保投影与阅读版均高对比可读'],
          },
        ],
      },
    },
  ];
}

export function StyleView({
  deck,
  env,
  conversationId,
  styleFamilies,
  onJumpTab,
}: {
  deck: DeckRecord;
  env: EnvInfo;
  conversationId: string | null;
  styleFamilies: StyleFamilyPreset[];
  onJumpTab: (tab: 'slides') => void;
}) {
  const [draftStyle, setDraftStyle] = useState<StyleSpec | null>(deck.style);
  const [selectedFamilyId, setSelectedFamilyId] = useState<string>(deck.style?.familyId || styleFamilies[0]?.id || 'business');
  const [showCustom, setShowCustom] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftStyle(deck.style);
    if (deck.style?.familyId) setSelectedFamilyId(deck.style.familyId);
  }, [deck.id, deck.revision]);

  const sampleSlides = useMemo(() => buildSampleSlides(deck), [deck]);
  const currentFamily = styleFamilies.find((f) => f.id === selectedFamilyId) || styleFamilies[0];
  const activeStyle = draftStyle || deck.style;

  function pickPreset(family: StyleFamilyPreset, paletteIndex: number) {
    if (deck.styleLocked) {
      notifyHost('当前 style.json 已锁定，请先点击「解锁调整风格」后再切换', 'warning');
      return;
    }
    const palette = family.palettes[paletteIndex] || family.palettes[0];
    const base = activeStyle || ({} as StyleSpec);
    const next: StyleSpec = {
      ...base,
      name: `${family.name} · ${palette.label}`,
      familyId: family.id,
      paletteId: palette.id,
      motif: family.motif,
      size: base.size || { layout: 'LAYOUT_WIDE', width: 13.333, height: 7.5 },
      grid: base.grid || {
        columns: 12, marginX: 0.6, marginTop: 0.5, gutter: 0.3,
        header: { y: 0.5, h: 1.0 }, body: { y: 1.8, h: 4.8 }, footer: { y: 6.8, h: 0.3 },
      },
      fonts: {
        title: base.fonts?.title || env.recommendedFont,
        body: base.fonts?.body || env.recommendedFont,
        zh: base.fonts?.zh || env.recommendedFont,
        latin: base.fonts?.latin || 'Calibri',
      },
      colors: { ...palette.colors },
      rules: base.rules || {
        titleAlign: 'left', titleSize: 36, coverTitleSize: 44, bodySize: 15, captionSize: 11, cardRadius: 0.12,
      },
    };
    setDraftStyle(next);
  }

  function updateColor(key: keyof StyleSpec['colors'], rawHex: string) {
    if (!activeStyle || deck.styleLocked) return;
    const cleaned = rawHex.replace(/^#/, '').toUpperCase().slice(0, 6);
    setDraftStyle({
      ...activeStyle,
      colors: {
        ...activeStyle.colors,
        [key]: cleaned,
      },
    });
  }

  async function lockAndOptionallyNotify(notifyAi: boolean) {
    if (!activeStyle) return;
    setSaving(true);
    try {
      await invoke('setStyle', {
        deckId: deck.id,
        style: activeStyle,
        lock: true,
      });
      notifyHost(`已锁定 style.json：${activeStyle.name}`, 'success');
      if (notifyAi) {
        const hasSlides = deck.slides.length > 0;
        dispatchToAi(
          conversationId,
          hasSlides
            ? `我已在 PPT 工坊将文稿 ${deck.code} 的风格锁定为「${activeStyle.name}」，请按锁定后的 style.json 重新调用 ppt_build_and_qa 构建并核查质检。`
            : `我已在 PPT 工坊选定并锁定了文稿 ${deck.code} 的风格规格 style.json（「${activeStyle.name}」，主色 #${activeStyle.colors.primary}，强调色 #${activeStyle.colors.accent}，字体 ${activeStyle.fonts.title}）。请严格按此规格与大纲，先调用 ppt_upsert_slides 试做 4–6 页核心幻灯片（若总页数 ≤6 则全量制作），再跑 ppt_build_and_qa 质检。`,
        );
        onJumpTab('slides');
      }
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '锁定风格失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function unlockStyle() {
    setSaving(true);
    try {
      await invoke('setStyle', { deckId: deck.id, unlock: true });
      notifyHost('已解锁 style.json，现在可以切换或微调配色', 'info');
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '解锁失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  function askAiCandidates() {
    dispatchToAi(
      conversationId,
      `请调用 ppt_get_state 查看文稿 ${deck.code}（「${deck.title}」）的主题和受众，调用 ppt_set_style 为我推荐 3 套最合适的风格或配色方案（只使用 6 位无渐变纯色与环境字体 ${env.recommendedFont}），供我在「风格」页签对比锁定。`,
    );
  }

  return (
    <div className="ppt-scroll-view">
      {/* Lock Status & Action Banner */}
      <section className="ppt-section-card ppt-style-lock-bar">
        <div className="ppt-style-lock-info">
          <div className={`ppt-lock-badge ${deck.styleLocked ? 'is-locked' : 'is-open'}`}>
            {deck.styleLocked ? <Lock size={14} /> : <Unlock size={14} />}
            <span>{deck.styleLocked ? 'style.json 已锁定' : '风格尚未锁定'}</span>
          </div>
          <div>
            <strong>{activeStyle?.name || '请选择风格方案'}</strong>
            <p>
              字体：{activeStyle?.fonts?.title || env.recommendedFont} · 母题：{activeStyle?.motif || '纯色几何母题'}
            </p>
          </div>
        </div>
        <div className="ppt-row-actions">
          {deck.styleLocked ? (
            <button type="button" className="ppt-btn ppt-btn-secondary" disabled={saving} onClick={() => void unlockStyle()}>
              <Unlock size={14} />
              <span>解锁调整风格</span>
            </button>
          ) : (
            <>
              <button type="button" className="ppt-btn ppt-btn-ghost" onClick={askAiCandidates}>
                <Sparkles size={14} />
                <span>让 AI 推荐 3 套</span>
              </button>
              <button type="button" className="ppt-btn ppt-btn-secondary" disabled={saving || !activeStyle} onClick={() => void lockAndOptionallyNotify(false)}>
                <Lock size={14} />
                <span>仅锁定</span>
              </button>
              <button type="button" className="ppt-btn ppt-btn-primary" disabled={saving || !activeStyle} onClick={() => void lockAndOptionallyNotify(true)}>
                <Send size={14} />
                <span>锁定并让 AI 试做</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* AI Candidates (when pushed via ppt_set_style) */}
      {deck.styleCandidates.length > 0 && (
        <section className="ppt-section-card">
          <div className="ppt-section-head">
            <div>
              <h3>AI 推荐候选方案（{deck.styleCandidates.length} 套）</h3>
              <p>点击任意候选即时在下方 4 张代表页中预览效果</p>
            </div>
          </div>
          <div className="ppt-candidate-grid">
            {deck.styleCandidates.map((cand) => {
              const selected = activeStyle?.name === cand.style.name && activeStyle?.colors.primary === cand.style.colors.primary;
              return (
                <button
                  key={cand.id}
                  type="button"
                  className={`ppt-candidate-card ${selected ? 'is-selected' : ''}`}
                  disabled={deck.styleLocked}
                  onClick={() => setDraftStyle(cand.style)}
                >
                  <div className="ppt-candidate-head">
                    <span>{cand.label}</span>
                    {selected && <Check size={14} />}
                  </div>
                  {cand.tagline && <p className="ppt-candidate-tagline">{cand.tagline}</p>}
                  <div className="ppt-swatch-row">
                    {(['bg', 'surface', 'primary', 'secondary', 'accent'] as const).map((k) => (
                      <span
                        key={k}
                        className="ppt-swatch-dot"
                        title={`${k}: #${cand.style.colors[k]}`}
                        style={{ backgroundColor: `#${cand.style.colors[k]}` }}
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Official 7 Style Families x 3 Palettes */}
      <section className="ppt-section-card">
        <div className="ppt-section-head">
          <div>
            <h3>官方风格目录（7 大气质 × 3 套合规纯色）</h3>
            <p>全部遵守无渐变、无毛玻璃、PowerPoint 精准复现规范</p>
          </div>
          <button
            type="button"
            className="ppt-btn ppt-btn-ghost"
            onClick={() => setShowCustom((v) => !v)}
          >
            <Palette size={14} />
            <span>{showCustom ? '收起色值微调' : '自定义色值/规则'}</span>
          </button>
        </div>

        <div className="ppt-family-pills">
          {styleFamilies.map((fam) => (
            <button
              key={fam.id}
              type="button"
              className={`ppt-family-pill ${fam.id === selectedFamilyId ? 'is-active' : ''}`}
              onClick={() => {
                setSelectedFamilyId(fam.id);
                if (!deck.styleLocked) pickPreset(fam, 0);
              }}
            >
              <strong>{fam.name}</strong>
              <span>{fam.tagline}</span>
            </button>
          ))}
        </div>

        {currentFamily && (
          <div className="ppt-palette-strip">
            <div className="ppt-palette-meta">适用：{currentFamily.audience}</div>
            <div className="ppt-palette-options">
              {currentFamily.palettes.map((pal, idx) => {
                const isSelected = activeStyle?.colors.primary === pal.colors.primary && activeStyle?.colors.accent === pal.colors.accent && activeStyle?.colors.bg === pal.colors.bg;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    disabled={deck.styleLocked}
                    className={`ppt-palette-btn ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => pickPreset(currentFamily, idx)}
                  >
                    <div className="ppt-swatch-row">
                      {(['bg', 'surface', 'primary', 'secondary', 'accent'] as const).map((k) => (
                        <span key={k} className="ppt-swatch-dot" style={{ backgroundColor: `#${pal.colors[k]}` }} />
                      ))}
                    </div>
                    <span>{pal.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {showCustom && activeStyle && (
          <div className="ppt-custom-style-box">
            <div className="ppt-color-grid">
              {COLOR_KEYS.map(({ key, label }) => {
                const hexVal = String(activeStyle.colors[key] || 'FFFFFF');
                return (
                  <label key={key} className="ppt-color-field">
                    <span>{label}</span>
                    <div className="ppt-color-input-wrap">
                      <input
                        type="color"
                        disabled={deck.styleLocked}
                        value={`#${/^[0-9A-F]{6}$/i.test(hexVal) ? hexVal : 'FFFFFF'}`}
                        onChange={(e) => updateColor(key, e.target.value)}
                      />
                      <input
                        type="text"
                        disabled={deck.styleLocked}
                        value={hexVal}
                        maxLength={6}
                        onChange={(e) => updateColor(key, e.target.value)}
                      />
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="ppt-rules-row">
              <label className="ppt-field">
                <span>主字体（推荐 {env.recommendedFont}）</span>
                <input
                  disabled={deck.styleLocked}
                  value={activeStyle.fonts.title}
                  onChange={(e) => setDraftStyle({
                    ...activeStyle,
                    fonts: { ...activeStyle.fonts, title: e.target.value, body: e.target.value, zh: e.target.value },
                  })}
                />
              </label>
              <label className="ppt-field">
                <span>标题对齐</span>
                <select
                  disabled={deck.styleLocked}
                  value={activeStyle.rules.titleAlign}
                  onChange={(e) => setDraftStyle({
                    ...activeStyle,
                    rules: { ...activeStyle.rules, titleAlign: e.target.value as 'left' | 'center' },
                  })}
                >
                  <option value="left">左对齐（推荐）</option>
                  <option value="center">居中对齐</option>
                </select>
              </label>
            </div>
          </div>
        )}
      </section>

      {/* 4-Representative-Slide Live Preview Grid */}
      {activeStyle && (
        <section className="ppt-section-card">
          <div className="ppt-section-head">
            <div>
              <h3>4 张代表页实时样例（封面 · 要点 · 数据 · 对比）</h3>
              <p>使用当前文稿真实主题实时同构渲染，与最终 `.pptx` 版式严格一致</p>
            </div>
          </div>
          <div className="ppt-sample-grid">
            {sampleSlides.map((slide, idx) => (
              <div key={slide.id} className="ppt-sample-item">
                <SlideCanvas
                  slide={slide}
                  style={activeStyle}
                  pageNum={idx + 1}
                  totalPages={sampleSlides.length}
                  deckId={deck.id}
                />
                <div className="ppt-sample-caption">
                  <span>{['封面 cover', '要点 points', '数据 stats/chart', '对比/引言'][idx]}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
