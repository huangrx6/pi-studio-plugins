import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Download,
  FileText,
  Layers,
  ListChecks,
  MessageSquarePlus,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Play,
  Plus,
  Presentation,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  dispatchToAi,
  downloadBase64File,
  invoke,
  notifyHost,
  openTemporaryChat,
  retryBridge,
  usePptBridge,
} from './bridge';
import { OutlineView } from './components/OutlineView';
import { QaView } from './components/QaView';
import { SlidesView } from './components/SlidesView';
import { StyleView } from './components/StyleView';
import type { DeckStage, DeckSummary, StudioTab, StyleSpec } from './types';

type ThemePref = 'app' | 'light' | 'dark';
const THEME_KEY = 'pi-studio.ppt-studio.theme';

const STAGE_TEXT: Record<DeckStage, string> = {
  clarify: '需求澄清',
  outline: '大纲待确认',
  style: '风格待锁定',
  trial: '试做待确认',
  full: '全量制作',
  ready: '已就绪',
};

const FALLBACK_STYLE: StyleSpec = {
  name: '商务稳重 · 默认',
  size: { layout: 'LAYOUT_WIDE', width: 13.333, height: 7.5 },
  grid: {
    columns: 12, marginX: 0.6, marginTop: 0.5, gutter: 0.3,
    header: { y: 0.5, h: 1.0 }, body: { y: 1.8, h: 4.8 }, footer: { y: 6.8, h: 0.3 },
  },
  fonts: { title: 'PingFang SC', body: 'PingFang SC', zh: 'PingFang SC', latin: 'Calibri' },
  colors: {
    bg: 'FFFFFF', surface: 'F4F6F9', border: 'DCE3EC', text: '1F2937',
    muted: '64748B', primary: '1B365D', secondary: '3B6EA5', accent: 'D97706',
  },
  motif: '圆形图标底',
  rules: { titleAlign: 'left', titleSize: 36, coverTitleSize: 44, bodySize: 15, captionSize: 11, cardRadius: 0.12 },
};

function loadThemePref(): ThemePref {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw === 'light' || raw === 'dark' ? raw : 'app';
  } catch {
    return 'app';
  }
}

export function PptStudioApp() {
  const { snapshot, loading, error, scheme } = usePptBridge();
  const [themePref, setThemePref] = useState<ThemePref>(loadThemePref);
  const [tab, setTab] = useState<StudioTab>('slides');
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [showQaOverlay, setShowQaOverlay] = useState(false);

  const [deckMenuOpen, setDeckMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [editingDeckId, setEditingDeckId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const deckMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const lastHintTsRef = useRef(0);

  const effectiveTheme = themePref === 'app' ? scheme : themePref;
  const activeDeck = snapshot?.activeDeck || null;
  const decks = snapshot?.decks || [];
  const conversationId = snapshot?.conversationId || null;

  useEffect(() => {
    const hint = snapshot?.uiHint;
    if (!hint || hint.ts <= lastHintTsRef.current) return;
    if (activeDeck && hint.deckId !== activeDeck.id) return;
    lastHintTsRef.current = hint.ts;
    setTab(hint.tab);
    if (hint.slideIndex && hint.slideIndex >= 1) {
      setActiveSlideIndex(hint.slideIndex - 1);
    }
  }, [snapshot?.uiHint, activeDeck?.id]);

  useEffect(() => {
    if (!activeDeck) return;
    if (activeSlideIndex >= activeDeck.slides.length && activeDeck.slides.length > 0) {
      setActiveSlideIndex(activeDeck.slides.length - 1);
    }
  }, [activeDeck?.id, activeDeck?.slides.length, activeSlideIndex]);

  useEffect(() => {
    if (!deckMenuOpen && !exportMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (deckMenuOpen && !deckMenuRef.current?.contains(e.target as Node)) {
        setDeckMenuOpen(false);
        setEditingDeckId(null);
      }
      if (exportMenuOpen && !exportMenuRef.current?.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDeckMenuOpen(false);
        setExportMenuOpen(false);
        setEditingDeckId(null);
      }
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [deckMenuOpen, exportMenuOpen]);

  function cycleTheme() {
    const order: ThemePref[] = ['app', 'light', 'dark'];
    const next = order[(order.indexOf(themePref) + 1) % order.length];
    setThemePref(next);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  }

  async function createNewDeck(sample = false) {
    setBusy(true);
    setDeckMenuOpen(false);
    try {
      await invoke('createDeck', { sample });
      setActiveSlideIndex(0);
      setTab(sample ? 'slides' : 'outline');
      if (sample) notifyHost('已加载 6 页标准示例演示稿', 'success');
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '创建文稿失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function selectDeck(deckId: string) {
    setDeckMenuOpen(false);
    setEditingDeckId(null);
    try {
      await invoke('selectDeck', { deckId, attach: true });
      setActiveSlideIndex(0);
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '切换文稿失败', 'error');
    }
  }

  async function renameDeck(deckId: string) {
    if (!editingTitle.trim()) {
      setEditingDeckId(null);
      return;
    }
    try {
      await invoke('renameDeck', { deckId, title: editingTitle.trim() });
      setEditingDeckId(null);
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  }

  async function deleteDeck(deckId: string) {
    try {
      await invoke('deleteDeck', { deckId });
      setDeckMenuOpen(false);
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '删除文稿失败', 'error');
    }
  }

  async function runBuildQa() {
    if (!activeDeck) return;
    setBusy(true);
    try {
      await invoke('buildAndQa', { deckId: activeDeck.id, renderVisual: true });
      notifyHost('本地构建与三层质检完成', 'success');
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '构建质检失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function exportDeck(format: 'pptx' | 'pdf') {
    if (!activeDeck) return;
    setExportMenuOpen(false);
    setBusy(true);
    try {
      const res = await invoke<{ filename: string; mime: string; base64: string }>('exportFile', {
        deckId: activeDeck.id,
        format,
      });
      downloadBase64File(res.filename, res.mime, res.base64);
      notifyHost(`已导出 ${res.filename}`, 'success');
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : `导出 ${format.toUpperCase()} 失败`, 'error');
    } finally {
      setBusy(false);
    }
  }

  function openTempChatForDeck() {
    if (activeDeck) {
      openTemporaryChat(
        `请挂载 PPT 文稿 ${activeDeck.code}（「${activeDeck.title}」），先调用 ppt_get_state 查看当前阶段、门禁状态与质检结果，协助我继续完善。`,
        `${activeDeck.code} PPT 协作`,
      );
    } else {
      openTemporaryChat('我想制作一份高质量 PPT，请先调用 ppt_get_state 检查环境并引导我明确用途、受众、素材与风格方向。', '新建 PPT 协作');
    }
  }

  const qaErrCount = activeDeck?.qa?.measure?.errorCount ?? null;
  const isBuilding = Boolean(snapshot?.building || busy);
  const ThemeIcon = themePref === 'light' ? Sun : themePref === 'dark' ? Moon : Monitor;

  const tabs = useMemo<Array<{ id: StudioTab; step: string; label: string; icon: typeof ListChecks; badge?: string; tone?: 'warn' | 'error' | 'ok' }>>(() => {
    if (!activeDeck) return [];
    return [
      {
        id: 'outline',
        step: '1',
        label: '大纲',
        icon: ListChecks,
        badge: activeDeck.pendingGate === 'outline'
          ? '待确认'
          : activeDeck.outlineConfirmed
          ? '✓'
          : activeDeck.outline.length > 0
          ? String(activeDeck.outline.length)
          : undefined,
        tone: activeDeck.pendingGate === 'outline' ? 'warn' : activeDeck.outlineConfirmed ? 'ok' : undefined,
      },
      {
        id: 'style',
        step: '2',
        label: '风格',
        icon: Palette,
        badge: activeDeck.pendingGate === 'style'
          ? '待锁定'
          : activeDeck.styleLocked
          ? '✓'
          : undefined,
        tone: activeDeck.pendingGate === 'style' ? 'warn' : activeDeck.styleLocked ? 'ok' : undefined,
      },
      {
        id: 'slides',
        step: '3',
        label: '幻灯片',
        icon: Layers,
        badge: activeDeck.pendingGate === 'trial'
          ? '试做待审'
          : activeDeck.slides.length > 0
          ? String(activeDeck.slides.length)
          : undefined,
        tone: activeDeck.pendingGate === 'trial' ? 'warn' : undefined,
      },
      {
        id: 'qa',
        step: '4',
        label: '质检',
        icon: ShieldCheck,
        badge: qaErrCount !== null ? (qaErrCount === 0 && activeDeck.qa?.structure?.passed ? '✓' : String(qaErrCount)) : undefined,
        tone: qaErrCount !== null ? (qaErrCount === 0 && activeDeck.qa?.structure?.passed ? 'ok' : 'error') : undefined,
      },
    ];
  }, [activeDeck, qaErrCount]);

  if (loading && !snapshot) {
    return <div className="ppt-loading">正在打开 PPT 工坊…</div>;
  }

  if (!snapshot) {
    return (
      <div className="ppt-loading">
        <span>{error || 'PPT 工坊暂时无法连接'}</span>
        <button type="button" className="ppt-icon-btn" onClick={retryBridge} title="重试">
          <RefreshCw size={14} />
        </button>
      </div>
    );
  }

  return (
    <div className="ppt-shell" data-theme={effectiveTheme}>
      {/* Sleek 48px Studio Topbar */}
      <header className="ppt-topbar">
        <div className="ppt-topbar-left">
          <div className="ppt-deck-picker" ref={deckMenuRef}>
            <button
              type="button"
              className="ppt-deck-trigger"
              onClick={() => { setDeckMenuOpen((v) => !v); setEditingDeckId(null); }}
            >
              <span className="ppt-brand-mark">P</span>
              <span className="ppt-deck-label" title={activeDeck?.title || 'PPT 工坊'}>
                {activeDeck ? activeDeck.title : 'PPT 工坊'}
              </span>
              {decks.length > 1 && <span className="ppt-deck-count">{decks.length}</span>}
              <ChevronDown size={13} />
            </button>
            <button type="button" className="ppt-icon-btn" title="新建空白文稿" disabled={isBuilding} onClick={() => void createNewDeck(false)}>
              <Plus size={14} />
            </button>

            {deckMenuOpen && (
              <div className="ppt-popover-menu" role="menu">
                <div className="ppt-menu-header">演示文稿库（跨对话保留）</div>
                <div className="ppt-menu-list">
                  {decks.length === 0 ? (
                    <div className="ppt-menu-empty">暂无文稿</div>
                  ) : decks.map((item: DeckSummary) => {
                    const isCurrent = item.id === activeDeck?.id;
                    const isEditing = editingDeckId === item.id;
                    return (
                      <div key={item.id} className={`ppt-menu-item ${isCurrent ? 'is-active' : ''}`}>
                        {isEditing ? (
                          <input
                            className="ppt-menu-rename"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void renameDeck(item.id);
                              else if (e.key === 'Escape') setEditingDeckId(null);
                            }}
                            onBlur={() => void renameDeck(item.id)}
                          />
                        ) : (
                          <>
                            <button type="button" className="ppt-menu-item-main" onClick={() => void selectDeck(item.id)}>
                              {isCurrent && <Check size={12} />}
                              <span className="ppt-code-tag">{item.code}</span>
                              <span className="ppt-menu-item-title">{item.title}</span>
                              <span className="ppt-menu-item-meta">{item.slideCount}页</span>
                            </button>
                            <div className="ppt-menu-item-ops">
                              <button
                                type="button"
                                className="ppt-mini-btn"
                                title="重命名"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingDeckId(item.id);
                                  setEditingTitle(item.title);
                                }}
                              >
                                <Pencil size={11} />
                              </button>
                              <button
                                type="button"
                                className="ppt-mini-btn is-danger"
                                title="删除文稿"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void deleteDeck(item.id);
                                }}
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="ppt-menu-foot">
                  <button type="button" className="ppt-menu-action" onClick={() => void createNewDeck(false)}>
                    <Plus size={13} />
                    <span>新建空白演示稿</span>
                  </button>
                  <button type="button" className="ppt-menu-action" onClick={() => void createNewDeck(true)}>
                    <Sparkles size={13} />
                    <span>加载 6 页示例演示稿</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {activeDeck && (
            <span className={`ppt-stage-pill ${activeDeck.pendingGate ? 'is-gate' : `is-${activeDeck.stage}`}`} title={`编号 ${activeDeck.code}`}>
              {isBuilding ? '构建中…' : STAGE_TEXT[activeDeck.stage]}
            </span>
          )}
        </div>

        {/* Center 4-Step Pipeline Tabs */}
        {activeDeck && (
          <nav className="ppt-tabs" role="tablist" aria-label="PPT 工坊流程视图">
            {tabs.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={`ppt-tab ${tab === item.id ? 'is-active' : ''}`}
                  onClick={() => setTab(item.id)}
                >
                  <span className="ppt-tab-step">{item.step}</span>
                  <Icon size={13} />
                  <span>{item.label}</span>
                  {item.badge && <span className={`ppt-tab-badge ${item.tone ? `is-${item.tone}` : ''}`}>{item.badge}</span>}
                </button>
              );
            })}
          </nav>
        )}

        {/* Right Actions */}
        <div className="ppt-topbar-right">
          <button type="button" className="ppt-icon-btn" title="带入临时对话协作" onClick={openTempChatForDeck}>
            <MessageSquarePlus size={14} />
          </button>

          {activeDeck && activeDeck.slides.length > 0 && (
            <button
              type="button"
              className="ppt-icon-btn"
              title="本地构建并运行三层质检"
              disabled={isBuilding}
              onClick={() => void runBuildQa()}
            >
              {isBuilding ? <RefreshCw size={14} className="ppt-spin" /> : <Play size={14} />}
            </button>
          )}

          {activeDeck && activeDeck.slides.length > 0 && (
            <div className="ppt-export-wrap" ref={exportMenuRef}>
              <button type="button" className="ppt-export-btn" disabled={isBuilding} onClick={() => setExportMenuOpen((v) => !v)}>
                <Download size={13} />
                <span>导出</span>
              </button>
              {exportMenuOpen && (
                <div className="ppt-popover-menu ppt-popover-right" role="menu">
                  <button type="button" className="ppt-menu-action" onClick={() => void exportDeck('pptx')}>
                    <Presentation size={13} />
                    <span>导出 PowerPoint (.pptx)</span>
                  </button>
                  <button
                    type="button"
                    className="ppt-menu-action"
                    disabled={!activeDeck.buildMeta?.pdfRelPath && !snapshot.env.sofficeAvailable}
                    title={snapshot.env.sofficeAvailable ? '导出 LibreOffice 渲染的 PDF（未渲染时自动构建）' : '本机未检测到 LibreOffice，无法导出 PDF'}
                    onClick={() => void exportDeck('pdf')}
                  >
                    <FileText size={13} />
                    <span>导出 PDF 审阅稿</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <button type="button" className="ppt-icon-btn" title="切换画板外观" onClick={cycleTheme}>
            <ThemeIcon size={14} />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="ppt-body">
        {!activeDeck ? (
          <div className="ppt-welcome">
            <div className="ppt-welcome-hero">
              <div className="ppt-welcome-mark">P</div>
              <div className="ppt-welcome-tag">PPTX STUDIO · 12 列网格 × 三道人工门禁</div>
              <h2>与对话协同，做出真正可交付的演示文稿</h2>
              <p>
                大纲由你拍板、风格由你点选锁定、试做满意再全量生成；内置 SVG 矢量配图与生图提示词管线，零仓库侵入并原生打通日常对话与临时对话。
              </p>
            </div>

            <div className="ppt-starter-grid">
              <button
                type="button"
                className="ppt-starter-card"
                onClick={() => dispatchToAi(
                  conversationId,
                  '我想用 PPT 工坊制作一份演示文稿。请先调用 ppt_get_state 检查运行环境，然后通过简洁提问帮我明确用途、受众、页数、素材与风格方向，大纲完成后停下来等我在「大纲」页签拍板。',
                )}
              >
                <span className="ppt-starter-icon"><Sparkles size={17} /></span>
                <strong>从主题开始共创</strong>
                <span>澄清需求 → 大纲门禁 → 3 套风格实时预览锁定 → 试做 4–6 页确认</span>
              </button>

              <button
                type="button"
                className="ppt-starter-card"
                onClick={() => dispatchToAi(
                  conversationId,
                  '我已准备好素材（见下），请先调用 ppt_create_or_attach 建稿并调用 ppt_set_outline 梳理逐页大纲，写完后停下来等我在右侧「大纲」页签审阅确认：\n\n',
                  { submit: false },
                )}
              >
                <span className="ppt-starter-icon"><FileText size={17} /></span>
                <strong>贴入文档 / 素材提炼</strong>
                <span>将调研报告或项目纪要填入聊天框，AI 提炼每页结论与数据来源</span>
              </button>

              <button
                type="button"
                className="ppt-starter-card"
                onClick={() => void createNewDeck(true)}
              >
                <span className="ppt-starter-icon"><Layers size={17} /></span>
                <strong>体验 6 页示例演示稿</strong>
                <span>零 Token 立即试用四视图工作台、风格实时切换、槽位直改与 .pptx 导出</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {tab === 'outline' && (
              <OutlineView
                deck={activeDeck}
                env={snapshot.env}
                conversationId={conversationId}
                prototypeMeta={snapshot.prototypeMeta}
                onJumpTab={(nextTab) => setTab(nextTab)}
              />
            )}
            {tab === 'style' && (
              <StyleView
                deck={activeDeck}
                env={snapshot.env}
                conversationId={conversationId}
                styleFamilies={snapshot.styleFamilies}
                onJumpTab={(nextTab) => setTab(nextTab)}
              />
            )}
            {tab === 'slides' && (
              <SlidesView
                deck={activeDeck}
                style={activeDeck.style || FALLBACK_STYLE}
                conversationId={conversationId}
                prototypeMeta={snapshot.prototypeMeta}
                iconCatalog={snapshot.iconCatalog}
                activeSlideIndex={activeSlideIndex}
                onSelectSlide={(idx) => setActiveSlideIndex(idx)}
                showQaOverlay={showQaOverlay}
                onToggleQaOverlay={setShowQaOverlay}
              />
            )}
            {tab === 'qa' && (
              <QaView
                deck={activeDeck}
                env={snapshot.env}
                building={isBuilding}
                conversationId={conversationId}
                onRunBuildQa={() => void runBuildQa()}
                onJumpSlide={(slideNum, enableOverlay) => {
                  setActiveSlideIndex(Math.max(0, slideNum - 1));
                  setShowQaOverlay(enableOverlay);
                  setTab('slides');
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
