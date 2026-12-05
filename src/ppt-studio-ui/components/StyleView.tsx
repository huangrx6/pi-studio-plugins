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
  { key: 'primary', label: '主色 65%' },
  { key: 'secondary', label: '辅色 25%' },
  { key: 'accent', label: '强调 10%' },
];

function stylesEqual(a: StyleSpec | null, b: StyleSpec | null): boolean {
  if (!a || !b) return false;
  return a.name === b.name
    && a.colors.bg === b.colors.bg
    && a.colors.surface === b.colors.surface
    && a.colors.primary === b.colors.primary
    && a.colors.secondary === b.colors.secondary
    && a.colors.accent === b.colors.accent
    && a.fonts.title === b.fonts.title
    && a.rules.titleAlign === b.rules.titleAlign;
}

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
          { icon: 'fa/FaChartLine', heading: outlineHeads[0]?.title || '聚焦核心方向', body: outlineHeads[0]?.coreMessage || core },
          { icon: 'fa/FaUsers', heading: outlineHeads[1]?.title || '贴合受众诉求', body: outlineHeads[1]?.coreMessage || '结构化卡片呈现核心论点，杜绝大段文字堆砌。' },
          { icon: 'fa/FaFlag', heading: outlineHeads[2]?.title || '明确推进节奏', body: outlineHeads[2]?.coreMessage || '先试做 4–6 页确认风格，再全量交付。' },
        ],
      },
    },
    dataSlide || {
      id: 'sample-stats',
      prototype: 'stats',
      slots: {
        title: `${title}：关键量化维度`,
        source: '样式预览数据',
        metrics: [
          { icon: 'fa/FaRocket', value: '12 列', label: '标准网格约束', detail: '卡片对齐误差 ≤ 0.05 英寸' },
          { icon: 'fa/FaCheckCircle', value: '0 错误', label: '测量层门禁', detail: '杜绝文字溢出、越界与遮挡' },
          { icon: 'fa/FaClock', value: '16:9', label: '宽屏演示比例', detail: '纯色无渐变，PowerPoint 精准复现' },
        ],
      },
    },
    compareOrQuote || {
      id: 'sample-compare',
      prototype: 'compare',
      slots: {
        title: '视觉层次与重点对比',
        source: deck.brief?.purpose || '风格样例',
        columns: [
          {
            tag: '信息层级',
            heading: '清晰主次与呼吸感',
            highlight: false,
            points: ['标题 ≥ 36pt、正文 ≥ 14pt', '正文与卡片统一左对齐', '克制留白与统一视觉母题'],
          },
          {
            tag: '强调焦点',
            heading: '单点突出核心结论',
            highlight: true,
            points: ['10% 强调色聚焦关键结论', '无渐变、无毛玻璃、无装饰色条', '投影与阅读版均高对比可读'],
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
  // previewStyle ALWAYS responds to user clicks (even when deck.styleLocked === true!)
  const [previewStyle, setPreviewStyle] = useState<StyleSpec | null>(deck.style);
  const [selectedFamilyId, setSelectedFamilyId] = useState<string>(deck.style?.familyId || styleFamilies[0]?.id || 'business');
  const [showCustom, setShowCustom] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPreviewStyle(deck.style);
    if (deck.style?.familyId) setSelectedFamilyId(deck.style.familyId);
  }, [deck.id, deck.revision]);

  const sampleSlides = useMemo(() => buildSampleSlides(deck), [deck]);
  const currentFamily = styleFamilies.find((f) => f.id === selectedFamilyId) || styleFamilies[0];
  const activeStyle = previewStyle || deck.style;
  const hasUnsavedPreview = Boolean(activeStyle && deck.style && !stylesEqual(activeStyle, deck.style));

  function buildFromPreset(family: StyleFamilyPreset, paletteIndex: number): StyleSpec {
    const palette = family.palettes[paletteIndex] || family.palettes[0];
    const base = activeStyle || ({} as StyleSpec);
    return {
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
  }

  function updateColor(key: keyof StyleSpec['colors'], rawHex: string) {
    if (!activeStyle) return;
    const cleaned = rawHex.replace(/^#/, '').toUpperCase().slice(0, 6);
    setPreviewStyle({
      ...activeStyle,
      colors: { ...activeStyle.colors, [key]: cleaned },
    });
  }

  async function applyAndLock(notifyAi: boolean) {
    if (!activeStyle) return;
    setSaving(true);
    try {
      await invoke('setStyle', { deckId: deck.id, style: activeStyle, lock: true });
      notifyHost(`已锁定 style.json：${activeStyle.name}`, 'success');
      if (notifyAi) {
        const isLongDeck = deck.outline.length > 6;
        const prompt = deck.slides.length > 0
          ? `我已在 PPT 工坊将文稿 ${deck.code} 的风格更新并锁定为「${activeStyle.name}」，请重新运行 ppt_build_and_qa 检查新风格下的渲染与质检效果。`
          : isLongDeck
          ? `我已在 PPT 工坊选定并锁定了文稿 ${deck.code} 的风格 style.json（「${activeStyle.name}」，主色 #${activeStyle.colors.primary}，强调色 #${activeStyle.colors.accent}，字体 ${activeStyle.fonts.title}）。请先只试做 4–6 页核心代表页（封面、要点、数据/图表、最难页与结尾），用 ppt_create_visual(svg) 为需要图示的页面配好矢量图，并跑 ppt_build_and_qa 质检，然后停下来等我确认试做效果。`
          : `我已在 PPT 工坊选定并锁定了文稿 ${deck.code} 的风格 style.json（「${activeStyle.name}」，主色 #${activeStyle.colors.primary}，强调色 #${activeStyle.colors.accent}，字体 ${activeStyle.fonts.title}）。请按大纲调用 ppt_upsert_slides 生成全部 ${deck.outline.length || 5} 页，用 ppt_create_visual(svg) 配好视觉图，再调用 ppt_build_and_qa 完成质检。`;
        dispatchToAi(conversationId, prompt);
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
      notifyHost('已解锁 style.json', 'info');
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '解锁失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  function askAiCandidates() {
    dispatchToAi(
      conversationId,
      `请调用 ppt_get_state 查看文稿 ${deck.code}（「${deck.title}」）的主题和受众，调用 ppt_set_style 为我推送 3 套贴合气质的风格/配色候选方案（6 位 hex 不带 #，无渐变，字体 ${env.recommendedFont}），推送后停下来等我在「风格」页签预览对比并锁定。`,
    );
  }

  return (
    <div className="ppt-split-pane">
      {/* Left Fixed Style Control Column */}
      <aside className="ppt-side-col">
        {/* Human Gate 2 Lock Control Card */}
        <div className={`ppt-gate-card ${!deck.styleLocked || hasUnsavedPreview ? 'is-pending' : 'is-approved'}`}>
          <div className="ppt-gate-head">
            <span className="ppt-gate-step">门禁 2</span>
            <strong>
              {hasUnsavedPreview
                ? '正在预览新风格（未锁定）'
                : deck.styleLocked
                ? 'style.json 已锁定'
                : '请选择并锁定风格'}
            </strong>
          </div>
          <p className="ppt-gate-style-name">{activeStyle?.name || '未选定风格'}</p>
          <div className="ppt-swatch-bar">
            {activeStyle && (['bg', 'surface', 'primary', 'secondary', 'accent'] as const).map((k) => (
              <span key={k} className="ppt-swatch-chip" style={{ backgroundColor: `#${activeStyle.colors[k]}` }} title={`${k}: #${activeStyle.colors[k]}`} />
            ))}
            <span className="ppt-font-chip">{activeStyle?.fonts?.title || env.recommendedFont}</span>
          </div>

          <div className="ppt-gate-actions">
            {(!deck.styleLocked || hasUnsavedPreview) ? (
              <>
                <button type="button" className="ppt-btn ppt-btn-primary ppt-btn-block" disabled={saving || !activeStyle} onClick={() => void applyAndLock(true)}>
                  <Send size={14} />
                  <span>{hasUnsavedPreview ? '切换锁定并通知 AI' : '锁定 style.json · 让 AI 试做'}</span>
                </button>
                <div className="ppt-two-btn-row">
                  <button type="button" className="ppt-btn ppt-btn-secondary" disabled={saving || !activeStyle} onClick={() => void applyAndLock(false)}>
                    <Lock size={13} />
                    <span>仅锁定</span>
                  </button>
                  <button type="button" className="ppt-btn ppt-btn-ghost" onClick={askAiCandidates}>
                    <Sparkles size={13} />
                    <span>AI 推荐 3 套</span>
                  </button>
                </div>
              </>
            ) : (
              <div className="ppt-two-btn-row">
                <button type="button" className="ppt-btn ppt-btn-secondary" disabled={saving} onClick={() => void unlockStyle()}>
                  <Unlock size={13} />
                  <span>解锁</span>
                </button>
                <button type="button" className="ppt-btn ppt-btn-ghost" onClick={askAiCandidates}>
                  <Sparkles size={13} />
                  <span>换 3 套候选</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* AI Proposed Candidates */}
        {deck.styleCandidates.length > 0 && (
          <div className="ppt-panel-card">
            <div className="ppt-card-title-row">
              <h4>AI 推荐方案（{deck.styleCandidates.length}）</h4>
              <span className="ppt-muted-mini">点击即实时预览</span>
            </div>
            <div className="ppt-cand-stack">
              {deck.styleCandidates.map((cand) => {
                const selected = stylesEqual(activeStyle, cand.style);
                return (
                  <button
                    key={cand.id}
                    type="button"
                    className={`ppt-cand-row ${selected ? 'is-selected' : ''}`}
                    onClick={() => setPreviewStyle(cand.style)}
                  >
                    <div className="ppt-cand-row-top">
                      <strong>{cand.label}</strong>
                      {selected && <Check size={13} />}
                    </div>
                    {cand.tagline && <span>{cand.tagline}</span>}
                    <div className="ppt-swatch-row">
                      {(['bg', 'surface', 'primary', 'secondary', 'accent'] as const).map((k) => (
                        <span key={k} className="ppt-swatch-dot" style={{ backgroundColor: `#${cand.style.colors[k]}` }} />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Official 7 Style Families x 3 Palettes (ALWAYS clickable for live preview!) */}
        <div className="ppt-panel-card">
          <div className="ppt-card-title-row">
            <h4>官方 7 大风格目录</h4>
            <button type="button" className="ppt-mini-text-btn" onClick={() => setShowCustom((v) => !v)}>
              <Palette size={12} /> {showCustom ? '收起微调' : '色值微调'}
            </button>
          </div>

          <div className="ppt-family-grid">
            {styleFamilies.map((fam) => (
              <button
                key={fam.id}
                type="button"
                className={`ppt-family-chip ${fam.id === selectedFamilyId ? 'is-active' : ''}`}
                onClick={() => {
                  setSelectedFamilyId(fam.id);
                  setPreviewStyle(buildFromPreset(fam, 0));
                }}
              >
                {fam.name}
              </button>
            ))}
          </div>

          {currentFamily && (
            <div className="ppt-palette-list">
              <div className="ppt-muted-mini">{currentFamily.tagline} · {currentFamily.audience}</div>
              {currentFamily.palettes.map((pal, idx) => {
                const isSelected = activeStyle?.colors.primary === pal.colors.primary
                  && activeStyle?.colors.accent === pal.colors.accent
                  && activeStyle?.colors.bg === pal.colors.bg;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    className={`ppt-palette-row ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setPreviewStyle(buildFromPreset(currentFamily, idx))}
                  >
                    <div className="ppt-swatch-row">
                      {(['bg', 'surface', 'primary', 'secondary', 'accent'] as const).map((k) => (
                        <span key={k} className="ppt-swatch-dot" style={{ backgroundColor: `#${pal.colors[k]}` }} />
                      ))}
                    </div>
                    <span>{pal.label}</span>
                    {isSelected && <Check size={13} />}
                  </button>
                );
              })}
            </div>
          )}

          {showCustom && activeStyle && (
            <div className="ppt-custom-box">
              <div className="ppt-color-grid-compact">
                {COLOR_KEYS.map(({ key, label }) => {
                  const hexVal = String(activeStyle.colors[key] || 'FFFFFF');
                  return (
                    <label key={key} className="ppt-color-mini">
                      <span>{label}</span>
                      <div>
                        <input
                          type="color"
                          value={`#${/^[0-9A-F]{6}$/i.test(hexVal) ? hexVal : 'FFFFFF'}`}
                          onChange={(e) => updateColor(key, e.target.value)}
                        />
                        <input
                          type="text"
                          value={hexVal}
                          maxLength={6}
                          onChange={(e) => updateColor(key, e.target.value)}
                        />
                      </div>
                    </label>
                  );
                })}
              </div>
              <div className="ppt-two-col-fields">
                <label className="ppt-field">
                  <span>字体</span>
                  <input
                    value={activeStyle.fonts.title}
                    onChange={(e) => setPreviewStyle({
                      ...activeStyle,
                      fonts: { ...activeStyle.fonts, title: e.target.value, body: e.target.value, zh: e.target.value },
                    })}
                  />
                </label>
                <label className="ppt-field">
                  <span>标题对齐</span>
                  <select
                    value={activeStyle.rules.titleAlign}
                    onChange={(e) => setPreviewStyle({
                      ...activeStyle,
                      rules: { ...activeStyle.rules, titleAlign: e.target.value as 'left' | 'center' },
                    })}
                  >
                    <option value="left">左对齐</option>
                    <option value="center">居中</option>
                  </select>
                </label>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Right Main 2x2 Live Sample Gallery (always visible side-by-side!) */}
      <main className="ppt-main-col ppt-style-gallery-col">
        <div className="ppt-col-header">
          <div>
            <h3>实时样例对比（封面 · 要点 · 数据 · 对比）</h3>
            <p>左侧任意点击风格或色板，右侧 4 张真实主题页毫秒级联动预览</p>
          </div>
          {hasUnsavedPreview && (
            <button type="button" className="ppt-btn ppt-btn-primary ppt-btn-sm" disabled={saving} onClick={() => void applyAndLock(false)}>
              <Lock size={13} />
              <span>锁定当前预览方案</span>
            </button>
          )}
        </div>

        {activeStyle && (
          <div className="ppt-sample-grid-2x2">
            {sampleSlides.map((slide, idx) => (
              <div key={`${slide.id}-${activeStyle.colors.primary}-${activeStyle.colors.accent}-${activeStyle.colors.bg}`} className="ppt-sample-tile">
                <SlideCanvas
                  slide={slide}
                  style={activeStyle}
                  pageNum={idx + 1}
                  totalPages={sampleSlides.length}
                  deckId={deck.id}
                />
                <div className="ppt-sample-foot">
                  <span>{['01 封面 · cover', '02 要点 · points', '03 数据 · stats', '04 对比 · compare'][idx]}</span>
                  <span>#{activeStyle.colors.primary}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
