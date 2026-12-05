import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Eye,
  Grid2x2,
  ImagePlus,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { dispatchToAi, invoke, notifyHost } from '../bridge';
import type { DeckRecord, PrototypeId, PrototypeMetaItem, SlideEntry, StyleSpec } from '../types';
import { SlideCanvas } from './SlideCanvas';

type StageMode = 'live' | 'rendered' | 'quadrant';

function linesToArray(text: string): string[] {
  return text.split('\n').map((s) => s.trim()).filter(Boolean);
}

export function SlidesView({
  deck,
  style,
  conversationId,
  prototypeMeta,
  iconCatalog,
  activeSlideIndex,
  onSelectSlide,
  showQaOverlay,
  onToggleQaOverlay,
}: {
  deck: DeckRecord;
  style: StyleSpec;
  conversationId: string | null;
  prototypeMeta: Record<PrototypeId, PrototypeMetaItem>;
  iconCatalog: Array<{ id: string; label: string; group: string }>;
  activeSlideIndex: number;
  onSelectSlide: (idx: number) => void;
  showQaOverlay: boolean;
  onToggleQaOverlay: (v: boolean) => void;
}) {
  const slides = deck.slides || [];
  const safeIdx = Math.min(Math.max(0, activeSlideIndex), Math.max(0, slides.length - 1));
  const currentSlide = slides[safeIdx] || null;

  const [railOpen, setRailOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [stageMode, setStageMode] = useState<StageMode>('live');
  const [quadrantIdx, setQuadrantIdx] = useState(0);
  const [renderedSrc, setRenderedSrc] = useState<string | null>(null);
  const [aiPopoverOpen, setAiPopoverOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [draftSlide, setDraftSlide] = useState<SlideEntry | null>(currentSlide);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const prototypeList = useMemo(() => Object.values(prototypeMeta || {}), [prototypeMeta]);
  const slideNumber = safeIdx + 1;

  useEffect(() => {
    setDraftSlide(currentSlide ? structuredClone(currentSlide) : null);
  }, [deck.id, deck.revision, currentSlide?.id]);

  // Keyboard navigation when not typing in inputs
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (safeIdx > 0) onSelectSlide(safeIdx - 1);
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (safeIdx < slides.length - 1) onSelectSlide(safeIdx + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [safeIdx, slides.length, onSelectSlide]);

  const currentSlideIssues = useMemo(
    () => (deck.qa?.measure?.issues || []).filter((i) => i.slide === slideNumber),
    [deck.qa, slideNumber],
  );

  const renderedPageRel = useMemo(
    () => deck.qa?.visual?.pages?.find((p) => p.slide === slideNumber)?.relPath || null,
    [deck.qa, slideNumber],
  );
  const quadrantRels = useMemo(
    () => deck.qa?.visual?.quadrants?.[slideNumber] || [],
    [deck.qa, slideNumber],
  );

  useEffect(() => {
    if (stageMode === 'live') {
      setRenderedSrc(null);
      return;
    }
    const targetRel = stageMode === 'rendered'
      ? renderedPageRel
      : (quadrantRels[quadrantIdx] || quadrantRels[0] || null);
    if (!targetRel) {
      setRenderedSrc(null);
      return;
    }
    let alive = true;
    invoke<{ dataUrl: string }>('getRenderedImage', { deckId: deck.id, relPath: targetRel })
      .then((res) => { if (alive) setRenderedSrc(res.dataUrl); })
      .catch(() => { if (alive) setRenderedSrc(null); });
    return () => { alive = false; };
  }, [deck.id, stageMode, renderedPageRel, quadrantRels, quadrantIdx]);

  async function saveSlidePatch(next: SlideEntry, replaceSlots = true) {
    setSaving(true);
    try {
      await invoke('upsertSlides', {
        deckId: deck.id,
        mode: 'patch',
        slideIndex: slideNumber,
        slides: [{
          id: next.id,
          slideIndex: slideNumber,
          prototype: next.prototype,
          slots: next.slots,
          replaceSlots,
          notes: next.notes ?? '',
        }],
      });
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '保存幻灯片失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  function updateDraftSlot(key: string, value: any, immediateSave = false) {
    if (!draftSlide) return;
    const next: SlideEntry = {
      ...draftSlide,
      slots: { ...(draftSlide.slots || {}), [key]: value },
    };
    setDraftSlide(next);
    if (immediateSave) void saveSlidePatch(next, true);
  }

  async function switchPrototype(newProto: PrototypeId) {
    if (!draftSlide || newProto === draftSlide.prototype) return;
    const template = structuredClone(prototypeMeta[newProto]?.defaultSlots || {});
    if (draftSlide.slots?.title && 'title' in template) {
      template.title = draftSlide.slots.title;
    }
    if (draftSlide.slots?.source && 'source' in template) {
      template.source = draftSlide.slots.source;
    }
    const next: SlideEntry = { ...draftSlide, prototype: newProto, slots: template };
    setDraftSlide(next);
    await saveSlidePatch(next, true);
  }

  async function addSlide(proto: PrototypeId = 'points') {
    const defaultSlots = structuredClone(prototypeMeta[proto]?.defaultSlots || {});
    try {
      await invoke('upsertSlides', {
        deckId: deck.id,
        mode: 'append',
        slides: [{ prototype: proto, slots: defaultSlots }],
      });
      onSelectSlide(slides.length);
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '新增幻灯片失败', 'error');
    }
  }

  async function deleteSlide(idx: number) {
    if (slides.length <= 1) {
      notifyHost('至少保留 1 页幻灯片', 'warning');
      return;
    }
    try {
      await invoke('upsertSlides', {
        deckId: deck.id,
        mode: 'delete',
        slideIndex: idx + 1,
      });
      onSelectSlide(Math.max(0, Math.min(idx, slides.length - 2)));
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '删除幻灯片失败', 'error');
    }
  }

  async function moveSlide(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= slides.length) return;
    const ids = slides.map((s) => s.id);
    const [picked] = ids.splice(idx, 1);
    ids.splice(target, 0, picked);
    try {
      await invoke('upsertSlides', {
        deckId: deck.id,
        mode: 'reorder',
        order: ids,
      });
      onSelectSlide(target);
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '调整顺序失败', 'error');
    }
  }

  async function handleImageUpload(file: File) {
    if (!draftSlide) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await invoke<{ relPath: string }>('uploadAsset', {
          deckId: deck.id,
          filename: file.name,
          dataUrl: String(reader.result || ''),
        });
        updateDraftSlot('image', res.relPath, true);
        notifyHost(`已上传配图：${file.name}`, 'success');
      } catch (err) {
        notifyHost(err instanceof Error ? err.message : '上传图片失败', 'error');
      }
    };
    reader.readAsDataURL(file);
  }

  function submitSlideAiEdit() {
    if (!currentSlide || !aiPrompt.trim()) return;
    const title = currentSlide.slots?.title || currentSlide.slots?.statement || currentSlide.slots?.quote || `第 ${slideNumber} 页`;
    dispatchToAi(
      conversationId,
      `请修改 PPT 文稿 ${deck.code} 的第 ${slideNumber} 页（「${title}」，当前原型：${currentSlide.prototype}）：${aiPrompt.trim()}。请先调用 ppt_get_state(includeSlidesDetail: true) 读取当前槽位，使用 ppt_upsert_slides(mode: "patch", slideIndex: ${slideNumber}) 更新后，再运行 ppt_build_and_qa 验证。`,
    );
    setAiPrompt('');
    setAiPopoverOpen(false);
  }

  if (slides.length === 0) {
    return (
      <div className="ppt-center-empty">
        <Layers size={34} strokeWidth={1.5} />
        <h3>还没有生成幻灯片页面</h3>
        <p>你可以先在「大纲」与「风格」中确认规划让 AI 试做，或直接新增一页开始编排。</p>
        <div className="ppt-row-actions">
          <button
            type="button"
            className="ppt-btn ppt-btn-primary"
            onClick={() => dispatchToAi(
              conversationId,
              `请调用 ppt_get_state 查看文稿 ${deck.code}（「${deck.title}」），先按 12 个标准原型调用 ppt_upsert_slides 生成 4–6 页试做幻灯片（如总页数 ≤6 则全量生成），并调用 ppt_build_and_qa 运行质检。`,
            )}
          >
            <Sparkles size={14} />
            <span>让 AI 生成首批幻灯片</span>
          </button>
          <button type="button" className="ppt-btn ppt-btn-secondary" onClick={() => void addSlide('cover')}>
            <Plus size={14} />
            <span>手动新增封面页</span>
          </button>
        </div>
      </div>
    );
  }

  const slots = draftSlide?.slots || {};
  const proto = draftSlide?.prototype || 'points';

  return (
    <div className="ppt-slides-workspace">
      {/* Left Collapsible Thumbnail Rail */}
      {railOpen && (
        <aside className="ppt-thumb-rail">
          <div className="ppt-rail-head">
            <span>共 {slides.length} 页</span>
            <button type="button" className="ppt-icon-btn" title="新增一页" onClick={() => void addSlide('points')}>
              <Plus size={14} />
            </button>
          </div>
          <div className="ppt-rail-list">
            {slides.map((s, idx) => {
              const active = idx === safeIdx;
              const pageErrs = (deck.qa?.measure?.issues || []).filter((i) => i.slide === idx + 1 && i.severity !== 'warning').length;
              return (
                <div
                  key={s.id}
                  className={`ppt-thumb-card ${active ? 'is-active' : ''}`}
                  onClick={() => onSelectSlide(idx)}
                >
                  <div className="ppt-thumb-preview">
                    <SlideCanvas slide={s} style={style} pageNum={idx + 1} totalPages={slides.length} deckId={deck.id} />
                  </div>
                  <div className="ppt-thumb-meta">
                    <span className="ppt-thumb-num">{String(idx + 1).padStart(2, '0')}</span>
                    <span className="ppt-thumb-proto">{prototypeMeta[s.prototype]?.short || s.prototype}</span>
                    {deck.qa && <span className={`ppt-dot ${pageErrs > 0 ? 'is-error' : 'is-ok'}`} title={pageErrs > 0 ? `${pageErrs} 处测量错误` : '测量通过'} />}
                  </div>
                  {active && (
                    <div className="ppt-thumb-actions" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="ppt-mini-btn" title="上移" disabled={idx === 0} onClick={() => void moveSlide(idx, -1)}>
                        <ArrowUp size={11} />
                      </button>
                      <button type="button" className="ppt-mini-btn" title="下移" disabled={idx === slides.length - 1} onClick={() => void moveSlide(idx, 1)}>
                        <ArrowDown size={11} />
                      </button>
                      <button type="button" className="ppt-mini-btn is-danger" title="删除页" onClick={() => void deleteSlide(idx)}>
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {/* Center 16:9 Stage */}
      <main className="ppt-stage-area">
        <div className="ppt-stage-top">
          <div className="ppt-stage-top-left">
            <button
              type="button"
              className="ppt-icon-btn"
              title={railOpen ? '收起缩略图' : '展开缩略图'}
              onClick={() => setRailOpen((v) => !v)}
            >
              {railOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
            </button>
            <div className="ppt-mode-pills">
              <button
                type="button"
                className={`ppt-mode-pill ${stageMode === 'live' ? 'is-active' : ''}`}
                onClick={() => setStageMode('live')}
              >
                实时预览
              </button>
              <button
                type="button"
                className={`ppt-mode-pill ${stageMode === 'rendered' ? 'is-active' : ''}`}
                disabled={!renderedPageRel}
                title={renderedPageRel ? '查看 LibreOffice 真实渲染 PNG' : '请先在「质检」页运行构建与渲染'}
                onClick={() => setStageMode('rendered')}
              >
                <Eye size={12} />
                <span>真实渲染</span>
              </button>
              <button
                type="button"
                className={`ppt-mode-pill ${stageMode === 'quadrant' ? 'is-active' : ''}`}
                disabled={quadrantRels.length === 0}
                title={quadrantRels.length > 0 ? '2× 四象限局部放大检视' : '请先在「质检」页运行构建与渲染'}
                onClick={() => setStageMode('quadrant')}
              >
                <Grid2x2 size={12} />
                <span>四象限 2×</span>
              </button>
            </div>
          </div>

          <div className="ppt-stage-top-right">
            {stageMode === 'quadrant' && quadrantRels.length > 0 && (
              <div className="ppt-quad-picker">
                {['左上', '右上', '左下', '右下'].slice(0, quadrantRels.length).map((label, qIdx) => (
                  <button
                    key={label}
                    type="button"
                    className={`ppt-quad-btn ${quadrantIdx === qIdx ? 'is-active' : ''}`}
                    onClick={() => setQuadrantIdx(qIdx)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {currentSlideIssues.length > 0 && stageMode === 'live' && (
              <button
                type="button"
                className={`ppt-qa-toggle ${showQaOverlay ? 'is-on' : ''}`}
                onClick={() => onToggleQaOverlay(!showQaOverlay)}
              >
                <AlertTriangle size={13} />
                <span>{currentSlideIssues.length} 处报错框</span>
              </button>
            )}
          </div>
        </div>

        <div className="ppt-stage-viewport">
          <div className="ppt-stage-canvas-wrap">
            {stageMode === 'live' && draftSlide ? (
              <SlideCanvas
                slide={draftSlide}
                style={style}
                pageNum={slideNumber}
                totalPages={slides.length}
                deckId={deck.id}
                qaIssues={currentSlideIssues}
                showQaOverlay={showQaOverlay}
                onClick={() => setDrawerOpen(true)}
                className="is-stage"
              />
            ) : (
              <div className="ppt-rendered-frame">
                {renderedSrc ? (
                  <img src={renderedSrc} alt={`第 ${slideNumber} 页真实渲染`} />
                ) : (
                  <div className="ppt-rendered-placeholder">正在加载渲染图…</div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Floating Action Pill */}
        <div className="ppt-floating-dock-wrap">
          {aiPopoverOpen && (
            <div className="ppt-ai-popover">
              <input
                autoFocus
                value={aiPrompt}
                placeholder={`告诉 AI 怎么改第 ${slideNumber} 页（如：精简文案、改用对比原型、补充数据来源）…`}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitSlideAiEdit();
                  } else if (e.key === 'Escape') {
                    setAiPopoverOpen(false);
                  }
                }}
              />
              <button type="button" className="ppt-btn ppt-btn-primary ppt-btn-sm" disabled={!aiPrompt.trim()} onClick={submitSlideAiEdit}>
                <Send size={13} />
                <span>发送</span>
              </button>
              <button type="button" className="ppt-icon-btn" onClick={() => setAiPopoverOpen(false)}>
                <X size={14} />
              </button>
            </div>
          )}

          <div className="ppt-floating-pill">
            <div className="ppt-pager">
              <button type="button" className="ppt-icon-btn" disabled={safeIdx === 0} onClick={() => onSelectSlide(safeIdx - 1)}>
                <ChevronLeft size={15} />
              </button>
              <span className="ppt-pager-text">{slideNumber} / {slides.length}</span>
              <button type="button" className="ppt-icon-btn" disabled={safeIdx >= slides.length - 1} onClick={() => onSelectSlide(safeIdx + 1)}>
                <ChevronRight size={15} />
              </button>
            </div>

            <span className="ppt-pill-divider" />

            <select
              className="ppt-dock-select"
              value={proto}
              title="切换当前页原型（不手改坐标）"
              onChange={(e) => void switchPrototype(e.target.value as PrototypeId)}
            >
              {prototypeList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} · {p.id}
                </option>
              ))}
            </select>

            <span className="ppt-pill-divider" />

            <button
              type="button"
              className={`ppt-dock-btn ${drawerOpen ? 'is-active' : ''}`}
              onClick={() => setDrawerOpen((v) => !v)}
            >
              <SlidersHorizontal size={14} />
              <span>编辑槽位</span>
            </button>

            <button
              type="button"
              className={`ppt-dock-btn is-accent ${aiPopoverOpen ? 'is-active' : ''}`}
              onClick={() => setAiPopoverOpen((v) => !v)}
            >
              <Sparkles size={14} />
              <span>让 AI 改这页</span>
            </button>
          </div>
        </div>
      </main>

      {/* Right On-Demand Structured Slot Editor Drawer */}
      {drawerOpen && draftSlide && (
        <aside className="ppt-slot-drawer">
          <div className="ppt-drawer-head">
            <div>
              <strong>第 {slideNumber} 页 · {prototypeMeta[proto]?.label}</strong>
              <span>{saving ? '保存中…' : '改槽位实时保存，不手改坐标'}</span>
            </div>
            <button type="button" className="ppt-icon-btn" onClick={() => setDrawerOpen(false)}>
              <X size={15} />
            </button>
          </div>

          <div className="ppt-drawer-body">
            {/* Common title field (except quote) */}
            {proto !== 'quote' && (
              <label className="ppt-field">
                <span>页面主标题</span>
                <input
                  value={slots.title || ''}
                  onChange={(e) => updateDraftSlot('title', e.target.value)}
                  onBlur={() => void saveSlidePatch(draftSlide)}
                />
              </label>
            )}

            {/* Cover fields */}
            {proto === 'cover' && (
              <>
                <label className="ppt-field">
                  <span>眉标（可选）</span>
                  <input value={slots.eyebrow || ''} onChange={(e) => updateDraftSlot('eyebrow', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>副标题</span>
                  <textarea rows={2} value={slots.subtitle || ''} onChange={(e) => updateDraftSlot('subtitle', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>落款 / 场次元信息</span>
                  <input value={slots.meta || ''} onChange={(e) => updateDraftSlot('meta', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Section fields */}
            {proto === 'section' && (
              <>
                <label className="ppt-field">
                  <span>章节编号</span>
                  <input value={slots.number || ''} onChange={(e) => updateDraftSlot('number', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>章节导语</span>
                  <textarea rows={3} value={slots.subtitle || ''} onChange={(e) => updateDraftSlot('subtitle', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Statement fields */}
            {proto === 'statement' && (
              <>
                <label className="ppt-field">
                  <span>核心大字结论</span>
                  <textarea rows={3} value={slots.statement || ''} onChange={(e) => updateDraftSlot('statement', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>支撑说明</span>
                  <textarea rows={3} value={slots.supporting || ''} onChange={(e) => updateDraftSlot('supporting', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Points fields (max 4) */}
            {proto === 'points' && (
              <div className="ppt-sublist">
                <div className="ppt-sublist-head">
                  <span>要点卡片（{(slots.items || []).length} / 4）</span>
                  {(slots.items || []).length < 4 && (
                    <button
                      type="button"
                      className="ppt-mini-text-btn"
                      onClick={() => updateDraftSlot('items', [...(slots.items || []), { icon: 'fa/FaStar', heading: '新要点', body: '' }], true)}
                    >
                      + 添加
                    </button>
                  )}
                </div>
                {(slots.items || []).map((item: any, idx: number) => (
                  <div key={idx} className="ppt-subcard">
                    <div className="ppt-subcard-head">
                      <span>卡片 {idx + 1}</span>
                      {(slots.items || []).length > 1 && (
                        <button
                          type="button"
                          className="ppt-mini-btn is-danger"
                          onClick={() => updateDraftSlot('items', (slots.items || []).filter((_: any, i: number) => i !== idx), true)}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                    <select
                      value={item.icon || 'fa/FaStar'}
                      onChange={(e) => {
                        const next = (slots.items || []).map((it: any, i: number) => (i === idx ? { ...it, icon: e.target.value } : it));
                        updateDraftSlot('items', next, true);
                      }}
                    >
                      {iconCatalog.map((ic) => <option key={ic.id} value={ic.id}>{ic.label} ({ic.id})</option>)}
                    </select>
                    <input
                      value={item.heading || ''}
                      placeholder="要点标题"
                      onChange={(e) => {
                        const next = (slots.items || []).map((it: any, i: number) => (i === idx ? { ...it, heading: e.target.value } : it));
                        updateDraftSlot('items', next);
                      }}
                      onBlur={() => void saveSlidePatch(draftSlide)}
                    />
                    <textarea
                      rows={2}
                      value={item.body || ''}
                      placeholder="要点说明"
                      onChange={(e) => {
                        const next = (slots.items || []).map((it: any, i: number) => (i === idx ? { ...it, body: e.target.value } : it));
                        updateDraftSlot('items', next);
                      }}
                      onBlur={() => void saveSlidePatch(draftSlide)}
                    />
                  </div>
                ))}
              </div>
            )}

            {/* Split fields */}
            {proto === 'split' && (
              <>
                <label className="ppt-field">
                  <span>图片位置</span>
                  <select
                    value={slots.imageSide || 'right'}
                    onChange={(e) => updateDraftSlot('imageSide', e.target.value, true)}
                  >
                    <option value="right">左文右图</option>
                    <option value="left">左图右文</option>
                  </select>
                </label>
                <label className="ppt-field">
                  <span>文字区小标题</span>
                  <input value={slots.heading || ''} onChange={(e) => updateDraftSlot('heading', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>要点列表（每行 1 条，最多 6 条）</span>
                  <textarea
                    rows={5}
                    value={Array.isArray(slots.bullets) ? slots.bullets.join('\n') : (slots.body || '')}
                    onChange={(e) => updateDraftSlot('bullets', linesToArray(e.target.value).slice(0, 6))}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
                <label className="ppt-field">
                  <span>图示说明文案</span>
                  <input value={slots.visualNote || ''} onChange={(e) => updateDraftSlot('visualNote', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Image uploader for cover & split */}
            {(proto === 'cover' || proto === 'split') && (
              <div className="ppt-field">
                <span>配图素材</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (f) void handleImageUpload(f);
                  }}
                />
                <div className="ppt-row-actions">
                  <button type="button" className="ppt-btn ppt-btn-secondary ppt-btn-sm" onClick={() => fileInputRef.current?.click()}>
                    <ImagePlus size={13} />
                    <span>{slots.image ? '替换图片' : '上传图片'}</span>
                  </button>
                  {slots.image && (
                    <button type="button" className="ppt-btn ppt-btn-ghost ppt-btn-sm" onClick={() => updateDraftSlot('image', '', true)}>
                      移除图片
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Stats fields (max 4) */}
            {proto === 'stats' && (
              <div className="ppt-sublist">
                <div className="ppt-sublist-head">
                  <span>指标卡片（{(slots.metrics || []).length} / 4）</span>
                  {(slots.metrics || []).length < 4 && (
                    <button
                      type="button"
                      className="ppt-mini-text-btn"
                      onClick={() => updateDraftSlot('metrics', [...(slots.metrics || []), { icon: 'fa/FaRocket', value: '0%', label: '新指标', detail: '' }], true)}
                    >
                      + 添加
                    </button>
                  )}
                </div>
                {(slots.metrics || []).map((m: any, idx: number) => (
                  <div key={idx} className="ppt-subcard">
                    <div className="ppt-subcard-head">
                      <span>指标 {idx + 1}</span>
                      {(slots.metrics || []).length > 1 && (
                        <button type="button" className="ppt-mini-btn is-danger" onClick={() => updateDraftSlot('metrics', (slots.metrics || []).filter((_: any, i: number) => i !== idx), true)}>
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                    <input value={m.value || ''} placeholder="大数字（如 +24%）" onChange={(e) => {
                      const next = (slots.metrics || []).map((it: any, i: number) => (i === idx ? { ...it, value: e.target.value } : it));
                      updateDraftSlot('metrics', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                    <input value={m.label || ''} placeholder="指标名" onChange={(e) => {
                      const next = (slots.metrics || []).map((it: any, i: number) => (i === idx ? { ...it, label: e.target.value } : it));
                      updateDraftSlot('metrics', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                    <input value={m.detail || ''} placeholder="补充口径说明" onChange={(e) => {
                      const next = (slots.metrics || []).map((it: any, i: number) => (i === idx ? { ...it, detail: e.target.value } : it));
                      updateDraftSlot('metrics', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                  </div>
                ))}
              </div>
            )}

            {/* Chart fields */}
            {proto === 'chart' && (
              <>
                <label className="ppt-field">
                  <span>图表类型</span>
                  <select value={slots.chartType || 'col'} onChange={(e) => updateDraftSlot('chartType', e.target.value, true)}>
                    <option value="col">柱状图 (col)</option>
                    <option value="bar">横向条形图 (bar)</option>
                    <option value="line">折线图 (line)</option>
                    <option value="pie">饼图 (pie)</option>
                    <option value="doughnut">环形图 (doughnut)</option>
                  </select>
                </label>
                <label className="ppt-field">
                  <span>分类轴（逗号分隔）</span>
                  <input
                    value={(slots.categories || []).join(', ')}
                    onChange={(e) => updateDraftSlot('categories', e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean))}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
                <label className="ppt-field">
                  <span>右侧关键洞察（每行 1 条，最多 6 条）</span>
                  <textarea
                    rows={4}
                    value={(slots.takeaways || []).join('\n')}
                    onChange={(e) => updateDraftSlot('takeaways', linesToArray(e.target.value).slice(0, 6))}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
              </>
            )}

            {/* Compare fields (2-3 columns) */}
            {proto === 'compare' && (
              <div className="ppt-sublist">
                <div className="ppt-sublist-head">
                  <span>对比列（{(slots.columns || []).length} / 3）</span>
                  {(slots.columns || []).length < 3 && (
                    <button
                      type="button"
                      className="ppt-mini-text-btn"
                      onClick={() => updateDraftSlot('columns', [...(slots.columns || []), { tag: '方案', heading: '新方案', highlight: false, points: ['要点 1'] }], true)}
                    >
                      + 添加列
                    </button>
                  )}
                </div>
                {(slots.columns || []).map((col: any, idx: number) => (
                  <div key={idx} className="ppt-subcard">
                    <div className="ppt-subcard-head">
                      <label className="ppt-check-inline">
                        <input
                          type="checkbox"
                          checked={Boolean(col.highlight)}
                          onChange={(e) => {
                            const next = (slots.columns || []).map((it: any, i: number) => (i === idx ? { ...it, highlight: e.target.checked } : it));
                            updateDraftSlot('columns', next, true);
                          }}
                        />
                        <span>高亮推荐</span>
                      </label>
                      {(slots.columns || []).length > 2 && (
                        <button type="button" className="ppt-mini-btn is-danger" onClick={() => updateDraftSlot('columns', (slots.columns || []).filter((_: any, i: number) => i !== idx), true)}>
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                    <input value={col.tag || ''} placeholder="标签（如 推荐方案）" onChange={(e) => {
                      const next = (slots.columns || []).map((it: any, i: number) => (i === idx ? { ...it, tag: e.target.value } : it));
                      updateDraftSlot('columns', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                    <input value={col.heading || ''} placeholder="列标题" onChange={(e) => {
                      const next = (slots.columns || []).map((it: any, i: number) => (i === idx ? { ...it, heading: e.target.value } : it));
                      updateDraftSlot('columns', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                    <textarea rows={3} value={(col.points || []).join('\n')} placeholder="每行 1 条要点（≤6）" onChange={(e) => {
                      const next = (slots.columns || []).map((it: any, i: number) => (i === idx ? { ...it, points: linesToArray(e.target.value).slice(0, 6) } : it));
                      updateDraftSlot('columns', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                  </div>
                ))}
              </div>
            )}

            {/* Process fields (max 6) */}
            {proto === 'process' && (
              <div className="ppt-sublist">
                <div className="ppt-sublist-head">
                  <span>流程步骤（{(slots.steps || []).length} / 6）</span>
                  {(slots.steps || []).length < 6 && (
                    <button
                      type="button"
                      className="ppt-mini-text-btn"
                      onClick={() => updateDraftSlot('steps', [...(slots.steps || []), { step: `0${(slots.steps || []).length + 1}`, heading: '新步骤', detail: '' }], true)}
                    >
                      + 添加
                    </button>
                  )}
                </div>
                {(slots.steps || []).map((st: any, idx: number) => (
                  <div key={idx} className="ppt-subcard">
                    <div className="ppt-subcard-head">
                      <span>步骤 {idx + 1}</span>
                      {(slots.steps || []).length > 1 && (
                        <button type="button" className="ppt-mini-btn is-danger" onClick={() => updateDraftSlot('steps', (slots.steps || []).filter((_: any, i: number) => i !== idx), true)}>
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                    <input value={st.heading || ''} placeholder="步骤标题" onChange={(e) => {
                      const next = (slots.steps || []).map((it: any, i: number) => (i === idx ? { ...it, heading: e.target.value } : it));
                      updateDraftSlot('steps', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                    <textarea rows={2} value={st.detail || ''} placeholder="步骤说明" onChange={(e) => {
                      const next = (slots.steps || []).map((it: any, i: number) => (i === idx ? { ...it, detail: e.target.value } : it));
                      updateDraftSlot('steps', next);
                    }} onBlur={() => void saveSlidePatch(draftSlide)} />
                  </div>
                ))}
              </div>
            )}

            {/* Table fields */}
            {proto === 'table' && (
              <>
                <label className="ppt-field">
                  <span>表头（逗号分隔）</span>
                  <input
                    value={(slots.headers || []).join(', ')}
                    onChange={(e) => updateDraftSlot('headers', e.target.value.split(/[,，]/).map((s) => s.trim()))}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
                <label className="ppt-field">
                  <span>数据行（每行一条，逗号分列，最多 8 行）</span>
                  <textarea
                    rows={6}
                    value={(slots.rows || []).map((r: string[]) => r.join(', ')).join('\n')}
                    onChange={(e) => {
                      const rows = e.target.value.split('\n').filter((l) => l.trim()).slice(0, 8)
                        .map((l) => l.split(/[,，]/).map((c) => c.trim()));
                      updateDraftSlot('rows', rows);
                    }}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
                <label className="ppt-field">
                  <span>表注</span>
                  <input value={slots.note || ''} onChange={(e) => updateDraftSlot('note', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Quote fields */}
            {proto === 'quote' && (
              <>
                <label className="ppt-field">
                  <span>引言正文</span>
                  <textarea rows={4} value={slots.quote || ''} onChange={(e) => updateDraftSlot('quote', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>署名</span>
                  <input value={slots.author || ''} onChange={(e) => updateDraftSlot('author', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>身份 / 出处</span>
                  <input value={slots.role || ''} onChange={(e) => updateDraftSlot('role', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Closing fields */}
            {proto === 'closing' && (
              <>
                <label className="ppt-field">
                  <span>副标题</span>
                  <textarea rows={2} value={slots.subtitle || ''} onChange={(e) => updateDraftSlot('subtitle', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
                <label className="ppt-field">
                  <span>下一步行动（每行 1 条，最多 6 条）</span>
                  <textarea
                    rows={4}
                    value={(slots.nextSteps || []).join('\n')}
                    onChange={(e) => updateDraftSlot('nextSteps', linesToArray(e.target.value).slice(0, 6))}
                    onBlur={() => void saveSlidePatch(draftSlide)}
                  />
                </label>
                <label className="ppt-field">
                  <span>联系方式 / 落款</span>
                  <input value={slots.contact || ''} onChange={(e) => updateDraftSlot('contact', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
                </label>
              </>
            )}

            {/* Source footer (for content slides) */}
            {!['cover', 'section', 'closing'].includes(proto) && (
              <label className="ppt-field">
                <span>页脚数据来源</span>
                <input value={slots.source || ''} placeholder="标明数据口径或文档来源" onChange={(e) => updateDraftSlot('source', e.target.value)} onBlur={() => void saveSlidePatch(draftSlide)} />
              </label>
            )}

            {/* Speaker notes */}
            <label className="ppt-field">
              <span>演讲者备注（导出到 PPT 备注栏）</span>
              <textarea
                rows={3}
                value={draftSlide.notes || ''}
                placeholder="本页口播重点、翻页衔接语…"
                onChange={(e) => setDraftSlide({ ...draftSlide, notes: e.target.value })}
                onBlur={() => void saveSlidePatch(draftSlide)}
              />
            </label>
          </div>
        </aside>
      )}
    </div>
  );
}
