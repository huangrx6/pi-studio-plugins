import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  FileCheck2,
  Play,
  RefreshCw,
  Ruler,
  Send,
  Sparkles,
} from 'lucide-react';
import { dispatchToAi, invoke } from '../bridge';
import type { DeckRecord, EnvInfo } from '../types';

export function QaView({
  deck,
  env,
  building,
  conversationId,
  onRunBuildQa,
  onJumpSlide,
}: {
  deck: DeckRecord;
  env: EnvInfo;
  building: boolean;
  conversationId: string | null;
  onRunBuildQa: () => void;
  onJumpSlide: (slideIndex: number, enableQaOverlay: boolean) => void;
}) {
  const qa = deck.qa;
  const stale = Boolean(qa && qa.deckRevision !== deck.revision);
  const [renderedThumbs, setRenderedThumbs] = useState<Record<string, string>>({});

  useEffect(() => {
    const pages = qa?.visual?.pages || [];
    if (pages.length === 0) {
      setRenderedThumbs({});
      return;
    }
    let alive = true;
    void Promise.all(
      pages.slice(0, 20).map(async (p) => {
        try {
          const res = await invoke<{ dataUrl: string }>('getRenderedImage', {
            deckId: deck.id,
            relPath: p.relPath,
          });
          return [p.relPath, res.dataUrl] as const;
        } catch {
          return null;
        }
      }),
    ).then((pairs) => {
      if (!alive) return;
      const map: Record<string, string> = {};
      for (const pair of pairs) {
        if (pair) map[pair[0]] = pair[1];
      }
      setRenderedThumbs(map);
    });
    return () => { alive = false; };
  }, [deck.id, qa?.runAt]);

  function sendIssuesToAi() {
    if (!qa) return;
    const issues = (qa.measure.issues || []).slice(0, 15).map((i) => ({
      slide: i.slide,
      type: i.type,
      shape: i.shape,
      message: i.message,
    }));
    const prompt = [
      `请调用 ppt_get_state(deckRef: "${deck.code}", includeSlidesDetail: true) 读取当前文稿，并修复以下三层质检发现的问题（严禁手改坐标，只调整槽位文案、拆页或切换原型，修完后重新调用 ppt_build_and_qa）：`,
      issues.length > 0 ? `测量层报错：\n${JSON.stringify(issues, null, 2)}` : '',
      qa.structure.textWarnings.length > 0 ? `文案/占位词警告：${qa.structure.textWarnings.join('；')}` : '',
      qa.structure.ooxmlErrors.length > 0 ? `OOXML 结构错误：${qa.structure.ooxmlErrors.join('；')}` : '',
    ].filter(Boolean).join('\n\n');
    dispatchToAi(conversationId, prompt);
  }

  function askAiVisualAudit() {
    dispatchToAi(
      conversationId,
      `文稿 ${deck.code}（「${deck.title}」）已完成本地构建与整页/四象限渲染。请调用 ppt_get_state 获取渲染图与四象限路径，使用读图能力按 10.2 视觉层 10 项清单逐页核查，指出任何裁切、贴边、拆行或留白不均问题；若无问题请汇报每页依据。`,
    );
  }

  return (
    <div className="ppt-centered-scroll">
      <div className="ppt-centered-inner">
        <section className="ppt-panel-card ppt-qa-hero">
          <div>
            <h3>三层质检协议（10.1 测量层 · 10.2 视觉层 · 10.5 结构校验）</h3>
            <p>
              {stale
                ? '文稿在最近一次质检后已有更新，建议重新构建并运行三层质检。'
                : qa
                ? `上次运行耗时 ${(qa.durationMs / 1000).toFixed(1)}s · 产物大小 ${deck.buildMeta ? `${Math.round(deck.buildMeta.pptxBytes / 1024)} KB` : '-'}`
                : '在私有目录本地构建 .pptx 并跑通三层质检（不消耗模型 Token）。'}
            </p>
          </div>
          <button
            type="button"
            className="ppt-btn ppt-btn-primary"
            disabled={building || deck.slides.length === 0}
            onClick={onRunBuildQa}
          >
            {building ? <RefreshCw size={14} className="ppt-spin" /> : <Play size={14} />}
            <span>{building ? '构建与质检中…' : '构建并运行三层质检'}</span>
          </button>
        </section>

        <div className="ppt-qa-cards">
          <div className={`ppt-qa-card ${qa ? (qa.measure.passed ? 'is-pass' : 'is-fail') : ''}`}>
            <div className="ppt-qa-card-head"><Ruler size={15} /><span>10.1 测量层（定量）</span></div>
            <div className="ppt-qa-metric">{qa ? (qa.measure.passed ? '0 错误' : `${qa.measure.errorCount} 项错误`) : '未运行'}</div>
            <p className="ppt-qa-desc">越界、重叠、间距、对齐、字号、溢出与图片变形 7 类硬规则</p>
          </div>

          <div className={`ppt-qa-card ${qa ? (qa.visual.rendered ? 'is-pass' : 'is-warn') : ''}`}>
            <div className="ppt-qa-card-head"><Eye size={15} /><span>10.2 视觉层（四象限）</span></div>
            <div className="ppt-qa-metric">
              {qa
                ? (qa.visual.rendered ? `${qa.visual.pages.length} 页已渲染` : '已降级')
                : (env.sofficeAvailable && env.pdftoppmAvailable ? 'LibreOffice 就绪' : '前端预览模式')}
            </div>
            <p className="ppt-qa-desc">
              {qa?.visual?.degradedReason || '通过 LibreOffice + Poppler 生成整页 PNG、PDF 与 2× 四象限放大图'}
            </p>
          </div>

          <div className={`ppt-qa-card ${qa ? (qa.structure.passed ? 'is-pass' : 'is-fail') : ''}`}>
            <div className="ppt-qa-card-head"><FileCheck2 size={15} /><span>10.5 结构与文案</span></div>
            <div className="ppt-qa-metric">{qa ? (qa.structure.passed ? '全部通过' : '存在告警') : '未运行'}</div>
            <p className="ppt-qa-desc">扫描 TODO / TBD / lorem 占位词并校验 OOXML 结构完整性</p>
          </div>
        </div>

        {qa && (
          <section className="ppt-panel-card">
            <div className="ppt-col-header">
              <div>
                <h3>诊断明细与 AI 联动</h3>
                <p>点击任意报错直达对应页并在画布上红框高亮定位</p>
              </div>
              <div className="ppt-row-actions">
                {(!qa.measure.passed || !qa.structure.passed) && (
                  <button type="button" className="ppt-btn ppt-btn-primary ppt-btn-sm" onClick={sendIssuesToAi}>
                    <Send size={13} />
                    <span>把报错发给 AI 修复</span>
                  </button>
                )}
                {qa.visual.rendered && (
                  <button type="button" className="ppt-btn ppt-btn-secondary ppt-btn-sm" onClick={askAiVisualAudit}>
                    <Sparkles size={13} />
                    <span>请 AI 复查四象限视觉</span>
                  </button>
                )}
              </div>
            </div>

            {qa.measure.issues.length === 0 && qa.structure.ooxmlErrors.length === 0 && qa.structure.textWarnings.length === 0 ? (
              <div className="ppt-qa-all-good">
                <CheckCircle2 size={18} />
                <div>
                  <strong>测量层 0 错误，结构与文案校验全部通过</strong>
                  <p>可在右上角导出 `.pptx` 或 PDF，或点击下方真实渲染页进行 2× 四象限放大核查。</p>
                </div>
              </div>
            ) : (
              <div className="ppt-issue-list">
                {qa.measure.issues.map((issue, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`ppt-issue-item is-${issue.severity}`}
                    onClick={() => issue.slide > 0 && onJumpSlide(issue.slide, true)}
                  >
                    <AlertCircle size={15} />
                    <div className="ppt-issue-body">
                      <div className="ppt-issue-meta">
                        <span className="ppt-issue-slide">{issue.slide > 0 ? `第 ${issue.slide} 页` : '全局'}</span>
                        <span className="ppt-issue-type">{issue.type}</span>
                        {issue.shape && <span className="ppt-issue-shape">{issue.shape}</span>}
                      </div>
                      <p>{issue.message}</p>
                    </div>
                    {issue.slide > 0 && <span className="ppt-issue-jump">定位 →</span>}
                  </button>
                ))}
                {qa.structure.textWarnings.map((w, idx) => (
                  <div key={`tw-${idx}`} className="ppt-issue-item is-warning">
                    <AlertCircle size={15} />
                    <div className="ppt-issue-body">
                      <div className="ppt-issue-meta"><span className="ppt-issue-type">文案扫描</span></div>
                      <p>{w}</p>
                    </div>
                  </div>
                ))}
                {qa.structure.ooxmlErrors.map((e, idx) => (
                  <div key={`ox-${idx}`} className="ppt-issue-item is-error">
                    <AlertCircle size={15} />
                    <div className="ppt-issue-body">
                      <div className="ppt-issue-meta"><span className="ppt-issue-type">OOXML 校验</span></div>
                      <p>{e}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {qa?.visual?.rendered && qa.visual.pages.length > 0 && (
          <section className="ppt-panel-card">
            <div className="ppt-col-header">
              <div>
                <h3>LibreOffice 真实渲染画廊（{qa.visual.pages.length} 页）</h3>
                <p>点击任意页面直接进入幻灯片视图查看 2× 四象限放大细节</p>
              </div>
            </div>
            <div className="ppt-visual-grid">
              {qa.visual.pages.map((p) => {
                const src = renderedThumbs[p.relPath];
                const slideErrs = (qa.measure.issues || []).filter((i) => i.slide === p.slide && i.severity !== 'warning').length;
                return (
                  <button
                    key={p.slide}
                    type="button"
                    className="ppt-visual-thumb"
                    onClick={() => onJumpSlide(p.slide, slideErrs > 0)}
                  >
                    <div className="ppt-visual-img-box">
                      {src ? <img src={src} alt={`第 ${p.slide} 页渲染`} /> : <span>加载中…</span>}
                    </div>
                    <div className="ppt-visual-foot">
                      <span>第 {p.slide} 页</span>
                      <span className={`ppt-dot ${slideErrs > 0 ? 'is-error' : 'is-ok'}`} />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
