import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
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

  async function confirmAndAskAi() {
    await persist(brief, items, true);
    if (deck.styleLocked) {
      dispatchToAi(
        conversationId,
        `我已在 PPT 工坊确认文稿 ${deck.code}（「${deck.title}」）的 ${items.length} 页大纲且 style.json 已锁定，请调用 ppt_get_state 读取大纲并按 12 原型先试做 4–6 页关键幻灯片（如总页数 ≤6 则全量制作），完成后运行 ppt_build_and_qa。`,
      );
      onJumpTab('slides');
    } else {
      dispatchToAi(
        conversationId,
        `我已在 PPT 工坊确认文稿 ${deck.code}（「${deck.title}」）的 ${items.length} 页大纲。请调用 ppt_get_state 结合受众与主题，调用 ppt_set_style 为我推送 3 套贴合的风格或配色候选方案（不要做 3×3），供我在「风格」页签点选锁定。`,
      );
      onJumpTab('style');
    }
  }

  function askAiDraftOutline() {
    dispatchToAi(
      conversationId,
      `请调用 ppt_get_state 查看当前文稿 ${deck.code}（「${deck.title}」）的需求简报，帮我完善逐页大纲（每页一个核心信息、唯一版式原型、标明数据来源不编造数字），并通过 ppt_set_outline 写入大纲视图。`,
    );
  }

  return (
    <div className="ppt-scroll-view">
      {/* Compact Environment & Brief Strip */}
      <section className="ppt-section-card">
        <div className="ppt-section-head">
          <div>
            <h3>需求简报与运行环境</h3>
            <p>确认用途、受众、场合与核心信息后，由 AI 与工作台协同成稿</p>
          </div>
          <div className="ppt-env-pills">
            <span className="ppt-pill is-neutral" title="系统探测到的推荐中文字体">字体: {env.recommendedFont}</span>
            <span className={`ppt-pill ${env.depsOk ? 'is-ok' : 'is-warn'}`}>
              {env.depsOk ? '测量层就绪' : '缺 Python 依赖'}
            </span>
            <span className={`ppt-pill ${env.sofficeAvailable && env.pdftoppmAvailable ? 'is-ok' : 'is-warn'}`}>
              {env.sofficeAvailable && env.pdftoppmAvailable ? 'LibreOffice 渲染就绪' : '视觉层降级'}
            </span>
          </div>
        </div>

        <div className="ppt-brief-grid">
          <label className="ppt-field">
            <span>用途与目标</span>
            <input
              value={brief.purpose || ''}
              placeholder="如：季度复盘 / 方案评审 / 产品发布"
              onChange={(e) => updateBriefField('purpose', e.target.value)}
              onBlur={() => void persist(brief, items)}
            />
          </label>
          <label className="ppt-field">
            <span>受众与熟悉度</span>
            <input
              value={brief.audience || ''}
              placeholder="如：管理层 / 研发团队 / 外部客户"
              onChange={(e) => updateBriefField('audience', e.target.value)}
              onBlur={() => void persist(brief, items)}
            />
          </label>
          <label className="ppt-field">
            <span>呈现场合</span>
            <input
              value={brief.occasion || ''}
              placeholder="现场演讲（少字）/ 发送阅读版"
              onChange={(e) => updateBriefField('occasion', e.target.value)}
              onBlur={() => void persist(brief, items)}
            />
          </label>
          <label className="ppt-field">
            <span>预计页数 / 时长</span>
            <input
              value={brief.durationOrPages || ''}
              placeholder="如：10 页（约 15 分钟）"
              onChange={(e) => updateBriefField('durationOrPages', e.target.value)}
              onBlur={() => void persist(brief, items)}
            />
          </label>
          <label className="ppt-field ppt-field-span2">
            <span>一句话核心信息</span>
            <input
              value={brief.coreMessage || ''}
              placeholder="听众离场后最应该记住的一句话结论"
              onChange={(e) => updateBriefField('coreMessage', e.target.value)}
              onBlur={() => void persist(brief, items)}
            />
          </label>
        </div>
      </section>

      {/* Slide-by-Slide Outline */}
      <section className="ppt-section-card">
        <div className="ppt-section-head">
          <div>
            <h3>
              逐页大纲规划
              <span className="ppt-count-tag">{items.length} 页</span>
              {deck.outlineConfirmed && <span className="ppt-pill is-ok">已确认</span>}
            </h3>
            <p>每页只讲一个核心信息并绑定唯一版式原型，数据页标明来源</p>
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
          <div className="ppt-inline-empty">
            <p>大纲还是空的。可以在对话里把素材发给 AI 梳理，或点击上方「新增一页」手动规划。</p>
            <button type="button" className="ppt-btn ppt-btn-primary" onClick={askAiDraftOutline}>
              <Send size={14} />
              <span>在对话中让 AI 生成逐页大纲</span>
            </button>
          </div>
        ) : (
          <div className="ppt-outline-list">
            {items.map((item, idx) => (
              <div key={item.id} className="ppt-outline-row">
                <div className="ppt-outline-num">{String(idx + 1).padStart(2, '0')}</div>
                <div className="ppt-outline-main">
                  <div className="ppt-outline-top">
                    <input
                      className="ppt-outline-title-input"
                      value={item.title}
                      placeholder="本页主标题"
                      onChange={(e) => updateItem(idx, { title: e.target.value })}
                      onBlur={() => void persist(brief, items)}
                    />
                    <select
                      className="ppt-proto-select"
                      value={item.prototype}
                      onChange={(e) => {
                        const next = items.map((it, i) => (i === idx ? { ...it, prototype: e.target.value as PrototypeId } : it));
                        setItems(next);
                        void persist(brief, next);
                      }}
                    >
                      {prototypeList.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} ({p.id})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="ppt-outline-sub">
                    <input
                      value={item.coreMessage}
                      placeholder="本页核心信息 / 结论..."
                      onChange={(e) => updateItem(idx, { coreMessage: e.target.value })}
                      onBlur={() => void persist(brief, items)}
                    />
                    <input
                      className="ppt-outline-source"
                      value={item.dataNote}
                      placeholder="数据来源 / 配图备注"
                      onChange={(e) => updateItem(idx, { dataNote: e.target.value })}
                      onBlur={() => void persist(brief, items)}
                    />
                  </div>
                </div>
                <div className="ppt-outline-ops">
                  <button type="button" className="ppt-icon-btn" title="上移" disabled={idx === 0} onClick={() => moveItem(idx, -1)}>
                    <ArrowUp size={13} />
                  </button>
                  <button type="button" className="ppt-icon-btn" title="下移" disabled={idx === items.length - 1} onClick={() => moveItem(idx, 1)}>
                    <ArrowDown size={13} />
                  </button>
                  <button type="button" className="ppt-icon-btn is-danger" title="删除" onClick={() => removeItem(idx)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {items.length > 0 && (
          <div className="ppt-cta-bar">
            <span className="ppt-muted-text">
              {saving ? '正在保存…' : '确认大纲后可交由 AI 推荐风格候选，或直接进入风格页签锁定配色。'}
            </span>
            <button type="button" className="ppt-btn ppt-btn-primary" onClick={() => void confirmAndAskAi()}>
              <CheckCircle2 size={15} />
              <span>{deck.styleLocked ? '确认大纲 · 让 AI 开始试做' : '确认大纲 · 让 AI 推荐风格方案'}</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
