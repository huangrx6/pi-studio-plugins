import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { dispatchToAi, invoke, notifyHost } from '../bridge';
import type { DeckBrief, DeckRecord, EnvInfo, OutlineItem, PrototypeId, PrototypeMetaItem } from '../types';

export function OutlineView({
  deck,
  env,
  conversationId,
  prototypeMeta,
  onJumpTab,
}: {
  deck: DeckRecord;
  env: EnvInfo;
  conversationId: string | null;
  prototypeMeta: Record<PrototypeId, PrototypeMetaItem>;
  onJumpTab: (tab: 'style' | 'slides') => void;
}) {
  const [brief, setBrief] = useState<DeckBrief>(deck.brief || {});
  const [items, setItems] = useState<OutlineItem[]>(deck.outline || []);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setBrief(deck.brief || {});
    setItems(deck.outline || []);
  }, [deck.id, deck.revision]);

  const prototypeList = Object.values(prototypeMeta || {});
  const awaitingApproval = items.length > 0 && !deck.outlineConfirmed;

  async function persist(nextBrief: DeckBrief, nextItems: OutlineItem[], confirmed?: boolean) {
    setSaving(true);
    try {
      await invoke('setOutline', {
        deckId: deck.id,
        brief: nextBrief,
        outline: nextItems,
        ...(confirmed !== undefined ? { confirmed } : {}),
      });
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '保存大纲失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  function updateBriefField(key: keyof DeckBrief, value: string) {
    setBrief((prev) => ({ ...prev, [key]: value }));
  }

  function updateItem(idx: number, patch: Partial<OutlineItem>) {
    setItems((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  function addItem() {
    const next: OutlineItem[] = [
      ...items,
      {
        id: `o_${Date.now()}`,
        title: `第 ${items.length + 1} 页标题`,
        coreMessage: '',
        prototype: items.length === 0 ? 'cover' : 'points',
        dataNote: '',
      },
    ];
    setItems(next);
    void persist(brief, next);
  }

  function removeItem(idx: number) {
    const next = items.filter((_, i) => i !== idx);
    setItems(next);
    void persist(brief, next);
  }

  function moveItem(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [picked] = next.splice(idx, 1);
    next.splice(target, 0, picked);
    setItems(next);
    void persist(brief, next);
  }

  async function approveOutlineAndContinue() {
    setSaving(true);
    try {
      await invoke('setOutline', { deckId: deck.id, brief, outline: items, confirmed: true });
      await invoke('confirmGate', { deckId: deck.id, gate: 'outline', approved: true });
      notifyHost('大纲已确认，已放行进入风格阶段', 'success');
      if (deck.styleLocked) {
        dispatchToAi(
          conversationId,
          `我已在 PPT 工坊确认文稿 ${deck.code}（「${deck.title}」）的 ${items.length} 页大纲且 style.json 已锁定。请先只试做 4–6 页核心代表页（如总页数 ≤6 则全量），完成后跑 ppt_build_and_qa 等我确认试做效果。`,
        );
        onJumpTab('slides');
      } else {
        dispatchToAi(
          conversationId,
          `我已在 PPT 工坊拍板确认文稿 ${deck.code}（「${deck.title}」）的 ${items.length} 页大纲。请调用 ppt_set_style 为我推送 3 套贴合受众与主题的风格/配色候选方案，推送后停下来等我在「风格」页签预览对比并锁定 style.json。`,
        );
        onJumpTab('style');
      }
    } catch (err) {
      notifyHost(err instanceof Error ? err.message : '确认大纲失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function refreshEnv() {
    try {
      await invoke('refreshEnv', {});
      notifyHost('已刷新本机环境探测', 'info');
    } catch {
      // ignore
    }
  }

  function askAiDraftOutline() {
    dispatchToAi(
      conversationId,
      `请调用 ppt_get_state 查看当前文稿 ${deck.code}（「${deck.title}」）的需求简报，帮我梳理逐页大纲（每页一个核心信息、唯一版式原型、标明数据来源不编造数字），调用 ppt_set_outline 写入后停下来等我在「大纲」页签拍板确认。`,
    );
  }

  return (
    <div className="ppt-split-pane">
      {/* Left Fixed Brief & Gate Control Column */}
      <aside className="ppt-side-col">
        {/* Human Gate 1 Control Card */}
        <div className={`ppt-gate-card ${awaitingApproval ? 'is-pending' : deck.outlineConfirmed ? 'is-approved' : ''}`}>
          <div className="ppt-gate-head">
            <span className="ppt-gate-step">门禁 1</span>
            <strong>{awaitingApproval ? '大纲待你拍板确认' : deck.outlineConfirmed ? '大纲已确认放行' : '等待规划大纲'}</strong>
          </div>
          <p>
            {awaitingApproval
              ? 'AI 已被门禁拦截，不会擅自选风格或生成全量页。请审阅右侧逐页大纲，调整满意后点击确认。'
              : deck.outlineConfirmed
              ? '大纲已锁定，可继续前往「风格」挑选配色或微调单页。'
              : '填好简报或直接在对话发素材给 AI 生成逐页大纲。'}
          </p>
          {items.length > 0 && (
            <button
              type="button"
              className="ppt-btn ppt-btn-primary ppt-btn-block"
              disabled={saving}
              onClick={() => void approveOutlineAndContinue()}
            >
              <CheckCircle2 size={15} />
              <span>{deck.outlineConfirmed ? '更新并通知 AI 继续' : '确认大纲 · 放行至风格阶段'}</span>
            </button>
          )}
        </div>

        {/* Project Brief Form */}
        <div className="ppt-panel-card">
          <div className="ppt-card-title-row">
            <h4>需求简报</h4>
            {saving && <span className="ppt-saving-dot">保存中…</span>}
          </div>
          <div className="ppt-stack-fields">
            <label className="ppt-field">
              <span>用途与目标</span>
              <input
                value={brief.purpose || ''}
                placeholder="季度复盘 / 方案评审 / 产品发布"
                onChange={(e) => updateBriefField('purpose', e.target.value)}
                onBlur={() => void persist(brief, items)}
              />
            </label>
            <label className="ppt-field">
              <span>受众与熟悉度</span>
              <input
                value={brief.audience || ''}
                placeholder="管理层 / 研发团队 / 外部客户"
                onChange={(e) => updateBriefField('audience', e.target.value)}
                onBlur={() => void persist(brief, items)}
              />
            </label>
            <div className="ppt-two-col-fields">
              <label className="ppt-field">
                <span>呈现场合</span>
                <input
                  value={brief.occasion || ''}
                  placeholder="现场少字 / 阅读版"
                  onChange={(e) => updateBriefField('occasion', e.target.value)}
                  onBlur={() => void persist(brief, items)}
                />
              </label>
              <label className="ppt-field">
                <span>页数 / 时长</span>
                <input
                  value={brief.durationOrPages || ''}
                  placeholder="10 页 / 15 分钟"
                  onChange={(e) => updateBriefField('durationOrPages', e.target.value)}
                  onBlur={() => void persist(brief, items)}
                />
              </label>
            </div>
            <label className="ppt-field">
              <span>一句话核心信息</span>
              <textarea
                rows={2}
                value={brief.coreMessage || ''}
                placeholder="听众离场后最应记住的一句结论"
                onChange={(e) => updateBriefField('coreMessage', e.target.value)}
                onBlur={() => void persist(brief, items)}
              />
            </label>
          </div>
        </div>

        {/* Local Runtime Environment Card */}
        <div className="ppt-panel-card ppt-env-card">
          <div className="ppt-card-title-row">
            <h4>本地构建环境</h4>
            <button type="button" className="ppt-mini-btn" title="重新探测环境" onClick={() => void refreshEnv()}>
              <RefreshCw size={12} />
            </button>
          </div>
          <div className="ppt-env-list">
            <div className="ppt-env-item">
              <span>中文字体</span>
              <strong className="ppt-pill is-neutral">{env.recommendedFont}</strong>
            </div>
            <div className="ppt-env-item">
              <span>测量质检</span>
              <strong className={`ppt-pill ${env.depsOk ? 'is-ok' : 'is-warn'}`}>
                {env.depsOk ? '就绪' : '缺 Python 依赖'}
              </strong>
            </div>
            <div className="ppt-env-item">
              <span>视觉渲染</span>
              <strong className={`ppt-pill ${env.sofficeAvailable && env.pdftoppmAvailable ? 'is-ok' : 'is-warn'}`}>
                {env.sofficeAvailable && env.pdftoppmAvailable ? 'LibreOffice 就绪' : '前端预览模式'}
              </strong>
            </div>
          </div>
        </div>
      </aside>

      {/* Right Main Outline Cards Grid */}
      <main className="ppt-main-col">
        <div className="ppt-col-header">
          <div>
            <h3>
              逐页大纲规划
              <span className="ppt-count-tag">{items.length} 页</span>
              {awaitingApproval && (
                <span className="ppt-pill is-warn">
                  <ShieldAlert size={11} /> 待确认
                </span>
              )}
            </h3>
            <p>每页聚焦一个核心观点并绑定唯一原型，可直接编辑、调序或增删页</p>
          </div>
          <div className="ppt-row-actions">
            <button type="button" className="ppt-btn ppt-btn-ghost" onClick={askAiDraftOutline}>
              <Sparkles size={14} />
              <span>让 AI 梳理大纲</span>
            </button>
            <button type="button" className="ppt-btn ppt-btn-secondary" onClick={addItem}>
              <Plus size={14} />
              <span>新增一页</span>
            </button>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="ppt-empty-box">
            <p>还没有逐页大纲。在对话里描述主题或贴入素材，AI 会把完整大纲同步到这里等你确认。</p>
            <button type="button" className="ppt-btn ppt-btn-primary" onClick={askAiDraftOutline}>
              <Send size={14} />
              <span>在对话中让 AI 生成大纲</span>
            </button>
          </div>
        ) : (
          <div className="ppt-outline-grid">
            {items.map((item, idx) => (
              <div key={item.id} className="ppt-outline-card">
                <div className="ppt-outline-card-top">
                  <span className="ppt-outline-num">{String(idx + 1).padStart(2, '0')}</span>
                  <select
                    className="ppt-proto-chip"
                    value={item.prototype}
                    onChange={(e) => {
                      const next = items.map((it, i) => (i === idx ? { ...it, prototype: e.target.value as PrototypeId } : it));
                      setItems(next);
                      void persist(brief, next);
                    }}
                  >
                    {prototypeList.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.id}
                      </option>
                    ))}
                  </select>
                  <div className="ppt-outline-card-ops">
                    <button type="button" className="ppt-mini-btn" title="上移" disabled={idx === 0} onClick={() => moveItem(idx, -1)}>
                      <ArrowUp size={12} />
                    </button>
                    <button type="button" className="ppt-mini-btn" title="下移" disabled={idx === items.length - 1} onClick={() => moveItem(idx, 1)}>
                      <ArrowDown size={12} />
                    </button>
                    <button type="button" className="ppt-mini-btn is-danger" title="删除" onClick={() => removeItem(idx)}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <input
                  className="ppt-outline-card-title"
                  value={item.title}
                  placeholder="本页主标题"
                  onChange={(e) => updateItem(idx, { title: e.target.value })}
                  onBlur={() => void persist(brief, items)}
                />
                <textarea
                  className="ppt-outline-card-msg"
                  rows={2}
                  value={item.coreMessage}
                  placeholder="核心论点或数据结论…"
                  onChange={(e) => updateItem(idx, { coreMessage: e.target.value })}
                  onBlur={() => void persist(brief, items)}
                />
                <input
                  className="ppt-outline-card-source"
                  value={item.dataNote}
                  placeholder="数据来源 / 配图规划（如 SVG 架构图 / 截图）"
                  onChange={(e) => updateItem(idx, { dataNote: e.target.value })}
                  onBlur={() => void persist(brief, items)}
                />
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
