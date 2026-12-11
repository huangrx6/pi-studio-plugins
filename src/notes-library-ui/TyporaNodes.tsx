import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Extension, InputRule, Node, textblockTypeInputRule } from '@tiptap/core';
import CodeBlock from '@tiptap/extension-code-block';
import Image from '@tiptap/extension-image';
import type { Mark } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {
  Check, Code2, Copy, ExternalLink, Eye, FileSpreadsheet, FileText, FileType2, FolderSearch,
  Image as ImageIcon, Maximize2, Paperclip, Pencil, Presentation,
} from 'lucide-react';
import { request, type AssetInfo, type LocalAsset } from './bridge';
import type { Scheme } from './appearance';
import {
  findInlineMathStart,
  matchInlineMathAtEnd,
  matchInlineMathAtStart,
  normalizeDisplayMathForEditor,
  restoreDisplayMathFromEditor,
} from './math-markdown';

export { normalizeDisplayMathForEditor, restoreDisplayMathFromEditor };

const KATEX_OPTIONS = {
  trust: false,
  maxExpand: 160,
  maxSize: 14,
  strict: 'ignore',
  throwOnError: false,
} as const;

const LANGUAGES = [
  { value: '', label: '纯文本' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Bash' },
  { value: 'json', label: 'JSON' },
  { value: 'yaml', label: 'YAML' },
  { value: 'sql', label: 'SQL' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'mermaid', label: 'Mermaid 图表' },
  { value: 'math', label: 'KaTeX 公式' },
];

export type TyporaRenderContext = {
  from: string;
  library: string;
  scheme: Scheme;
  onOpenEntry?: (path: string) => void;
  onRevealFile?: (path: string) => void;
  onOpenExternal?: (path: string) => void;
  onZoomImage?: (payload: { src?: string; svg?: string; title: string; path?: string }) => void;
};

let mermaidLoader: Promise<typeof import('mermaid')['default']> | null = null;
function loadMermaid() {
  if (!mermaidLoader) mermaidLoader = import('mermaid').then((mod) => mod.default);
  return mermaidLoader;
}

let mermaidQueue: Promise<void> = Promise.resolve();
function enqueueMermaid<T>(task: () => Promise<T>): Promise<T> {
  const run = mermaidQueue.then(task, task);
  mermaidQueue = run.then(() => undefined, () => undefined);
  return run;
}

function isInRenderTree(el: HTMLElement | null): boolean {
  if (typeof window === 'undefined' || window.innerWidth <= 0 || window.innerHeight <= 0) return false;
  if (document.visibilityState === 'hidden') return false;
  if (!el || !el.isConnected) return false;
  return el.getClientRects().length > 0;
}

function MermaidDiagram({ code, scheme, onSvgChange }: { code: string; scheme: Scheme; onSvgChange?: (svg: string) => void }) {
  const uid = useId().replace(/:/g, '');
  const hostRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [renderTick, setRenderTick] = useState(0);
  const pendingRenderRef = useRef(false);
  const onSvgChangeRef = useRef(onSvgChange);
  onSvgChangeRef.current = onSvgChange;

  // Retry automatically when a hidden iframe/panel (display: none while switching conversations) becomes visible again
  useEffect(() => {
    const bumpIfPending = () => {
      if (pendingRenderRef.current && isInRenderTree(hostRef.current)) {
        pendingRenderRef.current = false;
        setRenderTick(t => t + 1);
      }
    };
    const el = hostRef.current;
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(bumpIfPending) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener('resize', bumpIfPending);
    document.addEventListener('visibilitychange', bumpIfPending);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', bumpIfPending);
      document.removeEventListener('visibilitychange', bumpIfPending);
    };
  }, []);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      pendingRenderRef.current = false;
      setSvg('');
      setError('');
      onSvgChangeRef.current?.('');
      return;
    }
    if (!isInRenderTree(hostRef.current)) {
      pendingRenderRef.current = true;
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (!isInRenderTree(hostRef.current)) {
        pendingRenderRef.current = true;
        return;
      }
      void enqueueMermaid(async () => {
        if (cancelled) return;
        if (!isInRenderTree(hostRef.current)) {
          pendingRenderRef.current = true;
          return;
        }
        const mermaid = await loadMermaid();
        if (cancelled) return;
        if (!isInRenderTree(hostRef.current)) {
          pendingRenderRef.current = true;
          return;
        }
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: scheme === 'dark' ? 'dark' : 'default',
          fontFamily: 'inherit',
        });
        const rendered = await mermaid.render(`typora-mmd-${uid}-${Date.now()}`, trimmed);
        if (!cancelled) {
          pendingRenderRef.current = false;
          setSvg(rendered.svg);
          setError('');
          onSvgChangeRef.current?.(rendered.svg);
        }
      }).catch((reason) => {
        if (cancelled) return;
        const msg = reason instanceof Error ? reason.message : String(reason || 'Mermaid 语法有误');
        // Hidden iframe / mid-transition layout race: defer and auto-retry once back in render tree
        if (/render tree|getBBox|not rendered/i.test(msg) || !isInRenderTree(hostRef.current)) {
          pendingRenderRef.current = true;
          setError('');
          requestAnimationFrame(() => {
            if (!cancelled && pendingRenderRef.current && isInRenderTree(hostRef.current)) {
              pendingRenderRef.current = false;
              setRenderTick(t => t + 1);
            }
          });
          return;
        }
        setError(msg);
        onSvgChangeRef.current?.('');
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, scheme, uid, renderTick]);

  return (
    <div ref={hostRef} className="typora-mermaid-host">
      {!code.trim() ? (
        <div className="typora-visual-empty">输入 Mermaid 语法，实时渲染流程图 / 时序图…</div>
      ) : error ? (
        <div className="typora-visual-error">{error}</div>
      ) : !svg ? (
        <div className="typora-visual-empty">正在渲染图表…</div>
      ) : (
        <div className="typora-mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
      )}
    </div>
  );
}

function KatexFormula({ code }: { code: string }) {
  const rendered = useMemo(() => {
    const trimmed = code.trim();
    if (!trimmed) return { html: '', error: '' };
    try {
      return {
        html: katex.renderToString(trimmed, {
          ...KATEX_OPTIONS,
          displayMode: true,
        }),
        error: '',
      };
    } catch (reason) {
      return { html: '', error: reason instanceof Error ? reason.message : '公式语法有误' };
    }
  }, [code]);

  if (!code.trim()) {
    return <div className="typora-visual-empty">输入 LaTeX 公式，例如 E = mc^2 …</div>;
  }
  if (rendered.error) {
    return <div className="typora-visual-error">{rendered.error}</div>;
  }
  return <div className="typora-katex-output" dangerouslySetInnerHTML={{ __html: rendered.html }} />;
}

function TyporaCodeBlockView({ node, updateAttributes, selected, editor, extension, getPos }: NodeViewProps) {
  const language = String(node.attrs.language || '').toLowerCase();
  const textContent = node.textContent;
  const isMermaid = language === 'mermaid';
  const isMath = language === 'math' || language === 'latex' || language === 'katex';
  const isVisual = isMermaid || isMath;
  const [editingVisual, setEditingVisual] = useState(!textContent.trim());
  const [mermaidSvg, setMermaidSvg] = useState('');
  const [copied, setCopied] = useState(false);

  const ctx: TyporaRenderContext | undefined = extension.options.renderContextRef?.current;
  const scheme: Scheme = ctx?.scheme ?? 'dark';

  // True Typora behavior: open source drawer when caret enters, collapse cleanly when caret leaves
  useEffect(() => {
    if (!isVisual) return;
    const syncCursor = () => {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos !== 'number') return;
      const { from, to } = editor.state.selection;
      const insideText = from > pos && to < pos + node.nodeSize;
      if (insideText) {
        setEditingVisual(true);
      } else if (node.textContent.trim()) {
        setEditingVisual(false);
      }
    };
    const handleBlur = () => {
      if (node.textContent.trim()) setEditingVisual(false);
    };
    syncCursor();
    editor.on('selectionUpdate', syncCursor);
    editor.on('blur', handleBlur);
    return () => {
      editor.off('selectionUpdate', syncCursor);
      editor.off('blur', handleBlur);
    };
  }, [editor, getPos, isVisual, node]);

  useEffect(() => {
    if (!isMath) return;
    if (selected) setEditingVisual(true);
  }, [isMath, selected]);

  function toggleVisualEditor() {
    const showCode = editingVisual || !textContent.trim();
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (!showCode) {
      setEditingVisual(true);
      if (editor.isEditable && typeof pos === 'number') {
        requestAnimationFrame(() => {
          editor.chain().focus().setTextSelection(pos + 1 + node.content.size).run();
        });
      }
      return;
    }
    if (!textContent.trim()) return;
    setEditingVisual(false);
    if (typeof pos === 'number') {
      const afterPos = pos + node.nodeSize;
      const nextNode = editor.state.doc.nodeAt(afterPos);
      if (nextNode && nextNode.type.name === 'paragraph') {
        editor.chain().focus().setTextSelection(afterPos + 1).run();
      } else {
        editor.chain().insertContentAt(afterPos, { type: 'paragraph' }).setTextSelection(afterPos + 1).focus().run();
      }
    }
  }

  function copyCode() {
    const done = () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    };
    void request('writeClipboard', { text: textContent }).then(done).catch(() => {
      const el = document.createElement('textarea');
      el.value = textContent;
      el.className = 'clipboard-helper';
      document.body.append(el);
      el.select();
      const ok = document.execCommand('copy');
      el.remove();
      if (ok) done();
    });
  }

  if (isVisual) {
    const showCode = editingVisual || !textContent.trim();
    const openMermaidZoom = () => {
      if (!isMermaid || !mermaidSvg) return;
      ctx?.onZoomImage?.({ svg: mermaidSvg, title: 'Mermaid 图表（滚轮缩放 / 拖拽平移）' });
    };
    return (
      <NodeViewWrapper
        className={`typora-visual-block${isMath ? ' is-math' : ' is-mermaid'}${showCode ? ' is-editing' : ''}`}
      >
        <div
          className="typora-visual-preview"
          contentEditable={false}
          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onClick={() => {
            if (isMermaid) {
              if (mermaidSvg) openMermaidZoom();
              else if (!showCode) toggleVisualEditor();
              return;
            }
            toggleVisualEditor();
          }}
          title={isMermaid ? '点击放大查看图表（点右上角「编辑」修改源码）' : (showCode ? '点击收起源码 (Esc / ⌘↩)' : '点击编辑源码')}
        >
          <div
            className="typora-visual-actions"
            onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="typora-visual-badge">{isMath ? 'LaTeX' : 'Mermaid'}</span>
            {isMermaid && mermaidSvg && (
              <button
                type="button"
                className="typora-code-btn"
                onClick={openMermaidZoom}
                title="放大查看图表（支持滚轮缩放与拖拽）"
              >
                <Maximize2 size={13} />
                <span>放大</span>
              </button>
            )}
            <button
              type="button"
              className="typora-code-btn"
              onClick={toggleVisualEditor}
              title={showCode ? '收起源码 (Esc / ⌘↩)' : '编辑源码'}
            >
              {showCode ? <Eye size={13} /> : <Code2 size={13} />}
              <span>{showCode ? '预览' : '编辑'}</span>
            </button>
          </div>
          {isMath ? <KatexFormula code={textContent} /> : <MermaidDiagram code={textContent} scheme={scheme} onSvgChange={setMermaidSvg} />}
        </div>
        <div className="typora-visual-source" hidden={!showCode}>
          <pre className="typora-code-pre">
            <NodeViewContent as="code" />
          </pre>
        </div>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="typora-code-block">
      <div className="typora-code-header" contentEditable={false}>
        <select
          className="typora-code-lang"
          aria-label="代码块语言"
          value={LANGUAGES.some((item) => item.value === language) ? language : ''}
          disabled={!editor.isEditable}
          onChange={(event) => updateAttributes({ language: event.target.value })}
        >
          {LANGUAGES.map((item) => (
            <option key={item.value || '_plain'} value={item.value}>{item.label}</option>
          ))}
        </select>
        <button type="button" className="typora-code-btn" onClick={copyCode} title="复制代码">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="typora-code-pre">
        <NodeViewContent as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export function createTyporaCodeBlock(renderContextRef: { current: TyporaRenderContext }) {
  return CodeBlock.extend({
    addOptions() {
      return {
        ...this.parent?.(),
        renderContextRef,
      };
    },
    addInputRules() {
      return [
        ...(this.parent?.() ?? []),
        textblockTypeInputRule({
          find: /^\$\$\s$/,
          type: this.type,
          getAttributes: () => ({ language: 'math' }),
        }),
      ];
    },
    addKeyboardShortcuts() {
      return {
        ...this.parent?.(),
        Tab: () => {
          if (!this.editor.isActive('codeBlock')) return false;
          const { state, view } = this.editor;
          const { selection } = state;
          const { $from } = selection;
          if ($from.parent.type.name !== 'codeBlock') return false;
          if (selection.empty) {
            view.dispatch(state.tr.insertText('  ', selection.from, selection.to));
            return true;
          }
          const blockStart = $from.start();
          const blockEnd = $from.end();
          const selFrom = Math.max(blockStart, selection.from);
          const selTo = Math.min(blockEnd, selection.to);
          const text = $from.parent.textContent;
          const localFrom = selFrom - blockStart;
          const localTo = selTo - blockStart;
          const lineStart = text.lastIndexOf('\n', localFrom - 1) + 1;
          const slice = text.slice(lineStart, localTo);
          const indented = slice.split('\n').map(line => '  ' + line).join('\n');
          const tr = state.tr.insertText(indented, blockStart + lineStart, blockStart + localTo);
          tr.setSelection(TextSelection.create(tr.doc, blockStart + lineStart, blockStart + lineStart + indented.length));
          view.dispatch(tr);
          return true;
        },
        'Shift-Tab': () => {
          if (!this.editor.isActive('codeBlock')) return false;
          const { state, view } = this.editor;
          const { selection } = state;
          const { $from } = selection;
          if ($from.parent.type.name !== 'codeBlock') return false;
          const blockStart = $from.start();
          const blockEnd = $from.end();
          const selFrom = Math.max(blockStart, selection.from);
          const selTo = Math.min(blockEnd, selection.to);
          const text = $from.parent.textContent;
          const localFrom = selFrom - blockStart;
          const localTo = selTo - blockStart;
          const lineStart = text.lastIndexOf('\n', localFrom - 1) + 1;
          const slice = text.slice(lineStart, localTo);
          const lines = slice.split('\n');
          const outdented = lines.map(line => line.replace(/^(?:\t| {1,2})/, ''));
          if (outdented.every((line, i) => line === lines[i])) return true;
          const nextText = outdented.join('\n');
          const tr = state.tr.insertText(nextText, blockStart + lineStart, blockStart + localTo);
          if (selection.empty) {
            const removed = lines[0].length - outdented[0].length;
            const caret = Math.max(blockStart + lineStart, selection.from - removed);
            tr.setSelection(TextSelection.create(tr.doc, caret));
          } else {
            tr.setSelection(TextSelection.create(tr.doc, blockStart + lineStart, blockStart + lineStart + nextText.length));
          }
          view.dispatch(tr);
          return true;
        },
        'Mod-Enter': () => {
          if (!this.editor.isActive('codeBlock')) return false;
          const { state } = this.editor;
          const { $from } = state.selection;
          const afterPos = $from.after();
          const nextNode = state.doc.nodeAt(afterPos);
          if (nextNode && nextNode.type.name === 'paragraph') {
            return this.editor.commands.setTextSelection(afterPos + 1);
          }
          return this.editor
            .chain()
            .insertContentAt(afterPos, { type: 'paragraph' })
            .setTextSelection(afterPos + 1)
            .run();
        },
        Escape: () => {
          if (!this.editor.isActive('codeBlock')) return false;
          const lang = String(this.editor.getAttributes('codeBlock').language || '').toLowerCase();
          if (!['math', 'latex', 'katex', 'mermaid'].includes(lang)) return false;
          const { state } = this.editor;
          const { $from } = state.selection;
          const afterPos = $from.after();
          const nextNode = state.doc.nodeAt(afterPos);
          if (nextNode && nextNode.type.name === 'paragraph') {
            return this.editor.commands.setTextSelection(afterPos + 1);
          }
          return this.editor
            .chain()
            .insertContentAt(afterPos, { type: 'paragraph' })
            .setTextSelection(afterPos + 1)
            .run();
        },
        Enter: () => {
          const { state, view } = this.editor;
          const { selection } = state;
          if (!selection.empty) return false;
          const { $from } = selection;
          if ($from.parent.type.name !== 'paragraph') return false;

          const trimmed = $from.parent.textContent.trim();
          const atParagraphEnd = $from.parentOffset === $from.parent.content.size;
          const codeBlockType = this.type;
          const paragraphType = state.schema.nodes.paragraph;
          if (!codeBlockType || !paragraphType) return false;

          // 1. Standalone `$$` on a line + Enter
          if (trimmed === '$$' && atParagraphEnd) {
            // Check if a preceding sibling paragraph holds the opening `$$`
            // (handles multi-paragraph `$$` / formula / `$$` input cleanly)
            const container = $from.node($from.depth - 1);
            const curIndex = $from.index($from.depth - 1);
            const containerStart = $from.depth > 1 ? $from.start($from.depth - 1) : 0;

            let openIndex = -1;
            const searchFloor = Math.max(0, curIndex - 30);
            for (let idx = curIndex - 1; idx >= searchFloor; idx -= 1) {
              const sibling = container.child(idx);
              if (sibling.type.name === 'codeBlock') break;
              if (sibling.type.name === 'paragraph' && sibling.textContent.trim() === '$$') {
                openIndex = idx;
                break;
              }
            }

            if (openIndex !== -1 && openIndex < curIndex - 1) {
              const collectedLines: string[] = [];
              let validRange = true;
              for (let idx = openIndex + 1; idx < curIndex; idx += 1) {
                const sibling = container.child(idx);
                if (sibling.type.name !== 'paragraph') {
                  validRange = false;
                  break;
                }
                collectedLines.push(sibling.textContent);
              }
              const joined = collectedLines.join('\n').trim();
              if (validRange && joined.length > 0) {
                let openPos = containerStart;
                for (let idx = 0; idx < openIndex; idx += 1) {
                  openPos += container.child(idx).nodeSize;
                }
                const closeEnd = $from.after();
                const mathNode = codeBlockType.create({ language: 'math' }, state.schema.text(joined));
                const nextParagraph = paragraphType.create();
                const tr = state.tr.replaceWith(openPos, closeEnd, [mathNode, nextParagraph]);
                tr.setSelection(TextSelection.near(tr.doc.resolve(openPos + mathNode.nodeSize + 1)));
                view.dispatch(tr);
                return true;
              }
            }

            // Otherwise open a new math display block and focus inside it
            const blockStart = $from.before();
            const blockEnd = $from.after();
            const mathNode = codeBlockType.create({ language: 'math' });
            const tr = state.tr.replaceWith(blockStart, blockEnd, mathNode);
            tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + 1)));
            view.dispatch(tr);
            return true;
          }

          // 2. Standalone single-line `$$formula$$` + Enter
          if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
            const matched = matchInlineMathAtStart(trimmed);
            if (matched && matched.doubleDollar && matched.raw === trimmed) {
              const blockStart = $from.before();
              const blockEnd = $from.after();
              const mathNode = codeBlockType.create(
                { language: 'math' },
                state.schema.text(matched.latex),
              );
              const nextParagraph = paragraphType.create();
              const tr = state.tr.replaceWith(blockStart, blockEnd, [mathNode, nextParagraph]);
              tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + mathNode.nodeSize + 1)));
              view.dispatch(tr);
              return true;
            }
          }

          return false;
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(TyporaCodeBlockView, {
        stopEvent: ({ event }) => {
          const target = event.target;
          if (target instanceof Element && target.closest('.typora-visual-preview, .typora-code-header')) {
            return true;
          }
          return false;
        },
      });
    },
  });
}

function TyporaInlineMathView({ node, updateAttributes, deleteNode, selected, editor, getPos }: NodeViewProps) {
  const latex = String(node.attrs.latex || '');
  const doubleDollar = Boolean(node.attrs.doubleDollar);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    if (editing) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing]);

  const renderedHtml = useMemo(() => {
    const source = (editing ? draft : latex).trim();
    if (!source) return '';
    try {
      return katex.renderToString(source, { ...KATEX_OPTIONS, displayMode: false });
    } catch {
      return '';
    }
  }, [draft, editing, latex]);

  function finishEditing(commit: boolean) {
    setEditing(false);
    if (commit) {
      const next = draft.trim();
      if (!next) {
        deleteNode();
        editor.commands.focus();
        return;
      }
      if (next !== latex) {
        updateAttributes({ latex: next });
      }
    } else {
      setDraft(latex);
    }
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') {
      editor.chain().focus().setTextSelection(pos + node.nodeSize).run();
    } else {
      editor.commands.focus();
    }
  }

  const delimiter = doubleDollar ? '$$' : '$';

  if (editing && editor.isEditable) {
    return (
      <NodeViewWrapper
        as="span"
        className="typora-inline-math is-editing"
        contentEditable={false}
        onMouseDown={(event: MouseEvent) => event.stopPropagation()}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <span className="typora-inline-math-delim">{delimiter}</span>
        <input
          ref={inputRef}
          type="text"
          className="typora-inline-math-input"
          aria-label="编辑行内 LaTeX 公式"
          spellCheck={false}
          value={draft}
          size={Math.max(4, Math.min(48, draft.length + 1))}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finishEditing(true)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              finishEditing(true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              finishEditing(false);
            } else if (event.key === 'Backspace' && draft === '') {
              event.preventDefault();
              setEditing(false);
              deleteNode();
              editor.commands.focus();
            }
          }}
        />
        <span className="typora-inline-math-delim">{delimiter}</span>
        {renderedHtml && (
          <span
            className="typora-inline-math-preview"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        )}
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className={`typora-inline-math${selected ? ' is-selected' : ''}${editor.isEditable ? ' is-clickable' : ''}`}
      contentEditable={false}
      title={editor.isEditable ? `${delimiter}${latex}${delimiter}（点击编辑公式）` : undefined}
      onClick={(event: MouseEvent) => {
        if (!editor.isEditable) return;
        event.preventDefault();
        event.stopPropagation();
        setDraft(latex);
        setEditing(true);
      }}
    >
      {renderedHtml ? (
        <span className="math-inline" dangerouslySetInnerHTML={{ __html: renderedHtml }} />
      ) : (
        <span className="typora-inline-math-raw">{delimiter}{latex}{delimiter}</span>
      )}
    </NodeViewWrapper>
  );
}

export function createTyporaInlineMath() {
  return Node.create({
    name: 'inlineMath',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        latex: { default: '' },
        doubleDollar: { default: false },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'span[data-inline-math]',
          getAttrs: (element) => {
            if (!(element instanceof HTMLElement)) return false;
            return {
              latex: element.getAttribute('data-latex') ?? element.textContent ?? '',
              doubleDollar: element.getAttribute('data-double-dollar') === 'true',
            };
          },
        },
      ];
    },

    renderHTML({ HTMLAttributes, node }) {
      const latex = String(node.attrs.latex ?? '');
      const doubleDollar = Boolean(node.attrs.doubleDollar);
      const delim = doubleDollar ? '$$' : '$';
      return [
        'span',
        {
          ...HTMLAttributes,
          'data-inline-math': '',
          'data-latex': latex,
          'data-double-dollar': doubleDollar ? 'true' : 'false',
        },
        `${delim}${latex}${delim}`,
      ];
    },

    markdownTokenName: 'inlineMath',

    markdownTokenizer: {
      name: 'inlineMath',
      level: 'inline' as const,
      start(src: string) {
        return findInlineMathStart(src);
      },
      tokenize(src: string) {
        const matched = matchInlineMathAtStart(src);
        if (!matched) return undefined;
        return {
          type: 'inlineMath',
          raw: matched.raw,
          latex: matched.latex,
          doubleDollar: matched.doubleDollar,
        };
      },
    },

    parseMarkdown(token) {
      return {
        type: 'inlineMath',
        attrs: {
          latex: String(token.latex ?? ''),
          doubleDollar: Boolean(token.doubleDollar),
        },
      };
    },

    renderMarkdown(node) {
      const latex = String(node.attrs?.latex ?? '');
      return node.attrs?.doubleDollar ? `$$${latex}$$` : `$${latex}$`;
    },

    addInputRules() {
      return [
        new InputRule({
          find: (text: string) => {
            const matched = matchInlineMathAtEnd(text);
            if (!matched) return null;
            return {
              index: matched.start,
              text: matched.raw,
              data: {
                latex: matched.latex,
                doubleDollar: matched.doubleDollar,
              },
            };
          },
          handler: ({ state, range, match }) => {
            const { tr } = state;
            const $from = tr.doc.resolve(range.from);
            if ($from.parent.type.spec.code) return null;

            const data = (match as unknown as { data?: { latex?: string; doubleDollar?: boolean } }).data;
            const latex = String(data?.latex ?? '').trim();
            const doubleDollar = Boolean(data?.doubleDollar);
            if (!latex) return null;

            // Standalone `$$formula$$` in a top-level paragraph -> centered display math block
            const textBefore = $from.parent.textContent.slice(0, Math.max(0, range.from - $from.start()));
            const textAfter = $from.parent.textContent.slice(Math.max(0, range.to - $from.start()));
            const codeBlockType = state.schema.nodes.codeBlock;
            const paragraphType = state.schema.nodes.paragraph;
            if (
              doubleDollar
              && $from.parent.type.name === 'paragraph'
              && $from.depth === 1
              && textBefore.trim() === ''
              && textAfter.trim() === ''
              && codeBlockType
              && paragraphType
            ) {
              const blockStart = $from.before();
              const blockEnd = $from.after();
              const mathNode = codeBlockType.create({ language: 'math' }, state.schema.text(latex));
              const nextParagraph = paragraphType.create();
              tr.replaceWith(blockStart, blockEnd, [mathNode, nextParagraph]);
              tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + mathNode.nodeSize + 1)));
              return;
            }

            // Otherwise insert rendered inline math node
            const inlineNode = this.type.create({ latex, doubleDollar });
            tr.replaceWith(range.from, range.to, inlineNode);
          },
        }),
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(TyporaInlineMathView);
    },
  });
}

function formatEmbedBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const IMAGE_EXT_RE = /\.(?:png|gif|jpe?g|webp|avif|svg)$/i;
const DOC_EXT_RE = /\.(?:pdf|xlsx|xls|csv|docx|pptx)$/i;

function parseWikiEmbedRaw(raw: string): { target: string; anchor: string; alias: string; width?: number; height?: number } {
  const pipe = raw.indexOf('|');
  const head = (pipe === -1 ? raw : raw.slice(0, pipe)).trim();
  const tail = pipe === -1 ? '' : raw.slice(pipe + 1).trim();
  const hash = head.indexOf('#');
  const target = (hash === -1 ? head : head.slice(0, hash)).trim();
  const anchor = hash === -1 ? '' : head.slice(hash);
  let width: number | undefined;
  let height: number | undefined;
  let alias = tail;
  const dim = /^(\d+)(?:x(\d+))?$/i.exec(tail);
  if (dim) {
    width = Number(dim[1]);
    if (dim[2]) height = Number(dim[2]);
    alias = '';
  }
  return { target, anchor, alias, width, height };
}

function TyporaImageView({ node, selected, extension }: NodeViewProps) {
  const rawSrc = String(node.attrs.src || '');
  const alt = String(node.attrs.alt || '');
  const title = String(node.attrs.title || '');
  const isRemote = /^(?:https?:|data:|blob:)/i.test(rawSrc);
  const [resolvedSrc, setResolvedSrc] = useState(isRemote ? rawSrc : '');
  const [resolvedPath, setResolvedPath] = useState('');
  const [failed, setFailed] = useState(false);

  const ctx: TyporaRenderContext | undefined = extension.options.renderContextRef?.current;

  useEffect(() => {
    if (!rawSrc) return;
    if (isRemote) {
      setResolvedSrc(rawSrc);
      setResolvedPath('');
      setFailed(false);
      return;
    }
    if (!ctx?.from || !ctx?.library) return;
    let alive = true;
    void request<LocalAsset>('asset', { from: ctx.from, href: rawSrc, library: ctx.library })
      .then((asset) => {
        if (!alive) return;
        if (asset.dataUrl) {
          setResolvedSrc(asset.dataUrl);
          setResolvedPath(asset.path || '');
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => { alive = false; };
  }, [rawSrc, isRemote, ctx?.from, ctx?.library]);

  return (
    <NodeViewWrapper className={`typora-image-wrap${selected ? ' is-selected' : ''}`} contentEditable={false}>
      {failed ? (
        <span className="typora-image-fallback">图片无法加载：{rawSrc}</span>
      ) : resolvedSrc ? (
        <div className="typora-image-frame">
          <img
            src={resolvedSrc}
            alt={alt}
            title={title || alt}
            draggable={false}
            onClick={() => ctx?.onZoomImage?.({ src: resolvedSrc, title: alt || title || rawSrc, path: resolvedPath || undefined })}
          />
          <div className="typora-image-actions">
            <button type="button" title="放大查看" onClick={() => ctx?.onZoomImage?.({ src: resolvedSrc, title: alt || title || rawSrc, path: resolvedPath || undefined })}>
              <Maximize2 size={12} />
            </button>
            {resolvedPath && ctx?.onOpenEntry && (
              <button type="button" title="在图片编辑器中打开" onClick={() => ctx.onOpenEntry?.(resolvedPath)}>
                <Pencil size={12} />
              </button>
            )}
            {resolvedPath && ctx?.onRevealFile && (
              <button type="button" title="在文件管理器中显示" onClick={() => ctx.onRevealFile?.(resolvedPath)}>
                <FolderSearch size={12} />
              </button>
            )}
          </div>
        </div>
      ) : (
        <span className="typora-image-fallback">正在加载图片…</span>
      )}
      {alt && <span className="typora-image-caption">{alt}</span>}
    </NodeViewWrapper>
  );
}

export function createTyporaImage(renderContextRef: { current: TyporaRenderContext }) {
  return Image.extend({
    addOptions() {
      return {
        ...this.parent?.(),
        renderContextRef,
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(TyporaImageView);
    },
  });
}

const EMBED_DOC_ICONS: Record<string, typeof FileText> = {
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  docx: FileType2,
  pptx: Presentation,
  image: ImageIcon,
};

function TyporaWikiEmbedView({ node, updateAttributes, deleteNode, selected, editor, extension, getPos }: NodeViewProps) {
  const raw = String(node.attrs.raw || '');
  const parsed = useMemo(() => parseWikiEmbedRaw(raw), [raw]);
  const isImage = IMAGE_EXT_RE.test(parsed.target);
  const isDoc = DOC_EXT_RE.test(parsed.target);
  const ctx: TyporaRenderContext | undefined = extension.options.renderContextRef?.current;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(raw);
  const [imageUrl, setImageUrl] = useState('');
  const [resolvedPath, setResolvedPath] = useState('');
  const [info, setInfo] = useState<AssetInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setDraft(raw); }, [raw]);
  useEffect(() => {
    if (editing) requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); });
  }, [editing]);

  useEffect(() => {
    if (!parsed.target || !ctx?.library) return;
    let alive = true;
    setFailed(false);
    if (isImage) {
      setImageUrl('');
      void request<LocalAsset>('asset', { from: ctx.from, href: parsed.target, library: ctx.library })
        .then((res) => {
          if (!alive) return;
          if (res.dataUrl) {
            setImageUrl(res.dataUrl);
            setResolvedPath(res.path || '');
          } else {
            setFailed(true);
          }
        })
        .catch(() => { if (alive) setFailed(true); });
    } else if (isDoc) {
      setInfo(null);
      void request<AssetInfo>('assetInfo', { from: ctx.from, href: parsed.target, library: ctx.library })
        .then((res) => {
          if (!alive) return;
          setInfo(res);
          setResolvedPath(res.path || '');
          if (!res.exists) setFailed(true);
        })
        .catch(() => { if (alive) setFailed(true); });
    }
    return () => { alive = false; };
  }, [parsed.target, isImage, isDoc, ctx?.from, ctx?.library]);

  function finishEdit(commit: boolean) {
    setEditing(false);
    if (commit) {
      const next = draft.trim();
      if (!next) {
        deleteNode();
        editor.commands.focus();
        return;
      }
      if (next !== raw) updateAttributes({ raw: next });
    } else {
      setDraft(raw);
    }
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') editor.chain().focus().setTextSelection(pos + node.nodeSize).run();
    else editor.commands.focus();
  }

  if (editing && editor.isEditable) {
    return (
      <NodeViewWrapper
        as="span"
        className="typora-embed-editor"
        contentEditable={false}
        onMouseDown={(e: MouseEvent) => e.stopPropagation()}
        onClick={(e: MouseEvent) => e.stopPropagation()}
      >
        <span className="typora-inline-math-delim">![[</span>
        <input
          ref={inputRef}
          type="text"
          className="typora-inline-math-input"
          aria-label="编辑嵌入目标"
          spellCheck={false}
          value={draft}
          size={Math.max(10, Math.min(54, draft.length + 2))}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => finishEdit(true)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finishEdit(true); }
            else if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
            else if (e.key === 'Backspace' && draft === '') { e.preventDefault(); setEditing(false); deleteNode(); editor.commands.focus(); }
          }}
        />
        <span className="typora-inline-math-delim">]]</span>
      </NodeViewWrapper>
    );
  }

  if (isImage) {
    const caption = parsed.alias || '';
    const imgStyle = parsed.width ? { width: `${parsed.width}px`, ...(parsed.height ? { height: `${parsed.height}px` } : {}) } : undefined;
    return (
      <NodeViewWrapper
        as="span"
        className={`typora-image-wrap typora-wiki-image${selected ? ' is-selected' : ''}`}
        contentEditable={false}
      >
        {failed ? (
          <span className="typora-image-fallback" onDoubleClick={() => editor.isEditable && setEditing(true)}>
            图片未找到：![[{raw}]]
            {editor.isEditable && (
              <button type="button" className="typora-embed-mini-btn" onClick={() => setEditing(true)}>编辑</button>
            )}
          </span>
        ) : imageUrl ? (
          <span className="typora-image-frame">
            <img
              src={imageUrl}
              alt={caption || parsed.target}
              title={resolvedPath || parsed.target}
              style={imgStyle}
              draggable={false}
              onClick={() => ctx?.onZoomImage?.({ src: imageUrl, title: caption || parsed.target, path: resolvedPath || undefined })}
            />
            <span className="typora-image-actions">
              <button type="button" title="放大查看" onClick={() => ctx?.onZoomImage?.({ src: imageUrl, title: caption || parsed.target, path: resolvedPath || undefined })}>
                <Maximize2 size={12} />
              </button>
              {resolvedPath && ctx?.onOpenEntry && (
                <button type="button" title="打开并编辑图片" onClick={() => ctx.onOpenEntry?.(resolvedPath)}>
                  <ImageIcon size={12} />
                </button>
              )}
              {editor.isEditable && (
                <button type="button" title="编辑嵌入语法 / 宽度（如 |480）" onClick={() => setEditing(true)}>
                  <Pencil size={12} />
                </button>
              )}
              {resolvedPath && ctx?.onRevealFile && (
                <button type="button" title="在文件管理器中显示" onClick={() => ctx.onRevealFile?.(resolvedPath)}>
                  <FolderSearch size={12} />
                </button>
              )}
            </span>
          </span>
        ) : (
          <span className="typora-image-fallback">正在加载图片：{parsed.target}…</span>
        )}
        {caption && <span className="typora-image-caption">{caption}</span>}
      </NodeViewWrapper>
    );
  }

  if (isDoc) {
    const Icon = EMBED_DOC_ICONS[info?.kind || ''] || Paperclip;
    const extBadge = (info?.ext || parsed.target.slice(parsed.target.lastIndexOf('.'))).replace(/^\./, '').toUpperCase();
    return (
      <NodeViewWrapper
        as="span"
        className={`typora-embed-card${selected ? ' is-selected' : ''}${failed ? ' is-missing' : ''}`}
        contentEditable={false}
      >
        <span className="typora-embed-card-icon"><Icon size={16} aria-hidden="true" /></span>
        <span className="typora-embed-card-body">
          <span className="typora-embed-card-name">{parsed.alias || info?.name || parsed.target}</span>
          <span className="typora-embed-card-meta">
            <span>{extBadge}</span>
            {info?.exists && <><span>·</span><span>{formatEmbedBytes(info.size)}</span><span>·</span><span className="typora-embed-card-path">{info.path}</span></>}
            {failed && <span>· 未在库中找到此附件</span>}
          </span>
        </span>
        <span className="typora-embed-actions">
          {resolvedPath && ctx?.onOpenEntry && (
            <button type="button" className="typora-embed-btn is-primary" onClick={() => ctx.onOpenEntry?.(resolvedPath)}>
              <Eye size={12} /><span>打开编辑</span>
            </button>
          )}
          {resolvedPath && ctx?.onOpenExternal && (
            <button type="button" className="typora-embed-btn" title="用系统应用打开" onClick={() => ctx.onOpenExternal?.(resolvedPath)}>
              <ExternalLink size={12} />
            </button>
          )}
          {resolvedPath && ctx?.onRevealFile && (
            <button type="button" className="typora-embed-btn" title="在文件管理器中显示" onClick={() => ctx.onRevealFile?.(resolvedPath)}>
              <FolderSearch size={12} />
            </button>
          )}
          {editor.isEditable && (
            <button type="button" className="typora-embed-btn" title="编辑嵌入语法" onClick={() => setEditing(true)}>
              <Pencil size={12} />
            </button>
          )}
        </span>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className={`typora-embed-chip${selected ? ' is-selected' : ''}`}
      contentEditable={false}
      title={editor.isEditable ? '双击编辑嵌入语法' : undefined}
      onDoubleClick={() => editor.isEditable && setEditing(true)}
    >
      <Paperclip size={12} aria-hidden="true" />
      <span>{raw}</span>
    </NodeViewWrapper>
  );
}

const WIKI_EMBED_START_RE = /^!\[\[([^\]\r\n]+)\]\]/;

export function createTyporaWikiEmbed(renderContextRef: { current: TyporaRenderContext }) {
  return Node.create({
    name: 'wikiEmbed',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addOptions() {
      return { renderContextRef };
    },

    addAttributes() {
      return {
        raw: { default: '' },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'span[data-wiki-embed]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) return false;
            return { raw: el.getAttribute('data-raw') ?? '' };
          },
        },
      ];
    },

    renderHTML({ HTMLAttributes, node }) {
      const raw = String(node.attrs.raw ?? '');
      return ['span', { ...HTMLAttributes, 'data-wiki-embed': '', 'data-raw': raw }, `![[${raw}]]`];
    },

    markdownTokenName: 'wikiEmbed',

    markdownTokenizer: {
      name: 'wikiEmbed',
      level: 'inline' as const,
      start(src: string) {
        return src.indexOf('![[');
      },
      tokenize(src: string) {
        const match = WIKI_EMBED_START_RE.exec(src);
        if (!match) return undefined;
        return {
          type: 'wikiEmbed',
          raw: match[0],
          targetRaw: match[1],
        };
      },
    },

    parseMarkdown(token) {
      return {
        type: 'wikiEmbed',
        attrs: { raw: String(token.targetRaw ?? '') },
      };
    },

    renderMarkdown(node) {
      return `![[${String(node.attrs?.raw ?? '')}]]`;
    },

    addInputRules() {
      return [
        new InputRule({
          find: /!\[\[([^\]\r\n]+)\]\]$/,
          handler: ({ state, range, match }) => {
            const { tr } = state;
            const $from = tr.doc.resolve(range.from);
            if ($from.parent.type.spec.code) return null;
            const raw = String(match[1] ?? '').trim();
            if (!raw) return null;
            tr.replaceWith(range.from, range.to, this.type.create({ raw }));
          },
        }),
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(TyporaWikiEmbedView);
    },
  });
}

export function createTyporaTabIndent() {
  const findNearestListItem = ($pos: { depth: number; node: (d: number) => { type: { name: string } } }): 'taskItem' | 'listItem' | null => {
    for (let d = $pos.depth; d >= 1; d -= 1) {
      const name = $pos.node(d).type.name;
      if (name === 'taskItem' || name === 'listItem') return name;
    }
    return null;
  };

  return Extension.create({
    name: 'typoraTabIndent',
    priority: 120,
    addKeyboardShortcuts() {
      return {
        Tab: () => {
          if (!this.editor.isEditable) return false;
          const { state, view } = this.editor;
          const { selection } = state;
          const { $from } = selection;

          // Code blocks have dedicated single/multi-line ASCII-space indentation in TyporaCodeBlock
          if ($from.parent.type.name === 'codeBlock') return false;

          // Tables navigate between cells
          if (this.editor.isActive('table')) {
            this.editor.commands.goToNextCell();
            return true;
          }

          // Lists & task lists nest the innermost item (and never leak focus on the 1st item)
          const listItemType = findNearestListItem($from);
          if (listItemType) {
            this.editor.commands.sinkListItem(listItemType);
            return true;
          }

          // Plain paragraphs / headings / blockquotes: use 2 NBSP so Markdown never converts
          // repeated Tab indents (4+ leading ASCII spaces) into indented code blocks on save.
          const INDENT = '\u00A0\u00A0';
          if (selection.empty) {
            view.dispatch(state.tr.insertText(INDENT, selection.from, selection.to));
            return true;
          }
          const positions: number[] = [];
          state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (node.isTextblock && node.type.name !== 'codeBlock') {
              positions.push(pos + 1);
              return false;
            }
            return true;
          });
          if (!positions.length) return true;
          let tr = state.tr;
          for (let i = positions.length - 1; i >= 0; i -= 1) {
            tr = tr.insertText(INDENT, positions[i]);
          }
          view.dispatch(tr);
          return true;
        },
        'Shift-Tab': () => {
          if (!this.editor.isEditable) return false;
          const { state, view } = this.editor;
          const { selection } = state;
          const { $from } = selection;

          if ($from.parent.type.name === 'codeBlock') return false;

          if (this.editor.isActive('table')) {
            this.editor.commands.goToPreviousCell();
            return true;
          }

          const listItemType = findNearestListItem($from);
          if (listItemType) {
            this.editor.commands.liftListItem(listItemType);
            return true;
          }

          const ranges: Array<{ from: number; to: number }> = [];
          state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (node.isTextblock && node.type.name !== 'codeBlock') {
              const match = /^(?:\t|\u3000|[\u00A0 ]{1,2})/.exec(node.textContent);
              if (match) ranges.push({ from: pos + 1, to: pos + 1 + match[0].length });
              return false;
            }
            return true;
          });
          if (ranges.length) {
            let tr = state.tr;
            for (let i = ranges.length - 1; i >= 0; i -= 1) {
              tr = tr.delete(ranges[i].from, ranges[i].to);
            }
            view.dispatch(tr);
          }
          return true;
        },
      };
    },
  });
}

export function headingSlug(text: string, seen: Map<string, number>): string {
  const base = text.toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'section';
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count > 1 ? `${base}-${count}` : base;
}

const HEADING_IDS_KEY = new PluginKey('typoraHeadingIds');

/**
 * Keeps deterministic `id` and `data-heading-idx` attributes on every rendered heading node
 * via ProseMirror decorations so outline clicks and scroll-spy always find the exact DOM node.
 */
export function createTyporaHeadingIds() {
  return Extension.create({
    name: 'typoraHeadingIds',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: HEADING_IDS_KEY,
          props: {
            decorations(state) {
              const decos: Decoration[] = [];
              const seen = new Map<string, number>();
              let idx = 0;
              state.doc.descendants((node, pos) => {
                if (node.type.name === 'heading') {
                  const text = node.textContent.trim();
                  if (!text) return;
                  const id = headingSlug(text, seen);
                  decos.push(Decoration.node(pos, pos + node.nodeSize, {
                    id,
                    'data-heading-idx': String(idx),
                  }));
                  idx += 1;
                }
              });
              return DecorationSet.create(state.doc, decos);
            },
          },
        }),
      ];
    },
  });
}

const ACTIVE_SYNTAX_KEY = new PluginKey<{ focused: boolean }>('typoraActiveSyntax');

const INLINE_MARK_DELIMITERS: ReadonlyArray<{
  name: string;
  open: (mark: Mark) => string;
  close: (mark: Mark) => string;
}> = [
  { name: 'link', open: () => '[', close: (mark) => {
    const href = String(mark.attrs?.href || '').trim();
    if (!href) return ']()';
    const compact = href.length > 36 ? `${href.slice(0, 33)}…` : href;
    return `](${compact})`;
  } },
  { name: 'bold', open: () => '**', close: () => '**' },
  { name: 'italic', open: () => '*', close: () => '*' },
  { name: 'strike', open: () => '~~', close: () => '~~' },
  { name: 'code', open: () => '`', close: () => '`' },
];

function createSyntaxMarker(text: string, variant: string, title?: string): HTMLElement {
  const span = document.createElement('span');
  span.className = `typora-syntax-marker ${variant}`;
  span.textContent = text;
  span.setAttribute('aria-hidden', 'true');
  span.contentEditable = 'false';
  if (title) span.title = title;
  return span;
}

/**
 * Authentic Typora-style active syntax reveal:
 * When the editor is focused and the caret enters a heading, blockquote, or
 * formatted inline span (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``,
 * `[text](url)`), reveal subtle monospace Markdown markers right around the
 * active element without mutating document text or interfering with IME input.
 */
export function createTyporaActiveSyntax() {
  return Extension.create({
    name: 'typoraActiveSyntax',

    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: ACTIVE_SYNTAX_KEY,
          state: {
            init: () => ({ focused: false }),
            apply(tr, prev) {
              const meta = tr.getMeta(ACTIVE_SYNTAX_KEY) as { focused?: boolean } | undefined;
              if (typeof meta?.focused === 'boolean') return { focused: meta.focused };
              return prev;
            },
          },
          props: {
            handleDOMEvents: {
              focus(view) {
                if (!ACTIVE_SYNTAX_KEY.getState(view.state)?.focused) {
                  view.dispatch(view.state.tr.setMeta(ACTIVE_SYNTAX_KEY, { focused: true }));
                }
                return false;
              },
              blur(view) {
                if (ACTIVE_SYNTAX_KEY.getState(view.state)?.focused) {
                  view.dispatch(view.state.tr.setMeta(ACTIVE_SYNTAX_KEY, { focused: false }));
                }
                return false;
              },
            },
            decorations(state) {
              if (!editor.isEditable) return DecorationSet.empty;
              const pluginState = ACTIVE_SYNTAX_KEY.getState(state);
              if (!pluginState?.focused) return DecorationSet.empty;

              const { selection } = state;
              const { $from, from, to, empty } = selection;
              const parent = $from.parent;
              if (!parent.isTextblock || parent.type.spec.code) return DecorationSet.empty;

              const decorations: Decoration[] = [];
              const blockStart = $from.before();
              const blockEnd = $from.after();
              const contentStart = $from.start();

              if (parent.type.name === 'heading') {
                const level = Math.max(1, Math.min(6, Number(parent.attrs.level) || 1));
                const hashes = '#'.repeat(level) + ' ';
                decorations.push(Decoration.node(blockStart, blockEnd, {
                  class: 'typora-active-block is-active-heading',
                }));
                decorations.push(Decoration.widget(
                  contentStart,
                  () => createSyntaxMarker(hashes, 'is-heading-marker'),
                  { side: -1, ignoreSelection: true, key: `h-${level}-${contentStart}` },
                ));
              } else if (parent.type.name === 'paragraph') {
                decorations.push(Decoration.node(blockStart, blockEnd, {
                  class: 'typora-active-block',
                }));
                for (let d = $from.depth - 1; d >= 1; d -= 1) {
                  if ($from.node(d).type.name === 'blockquote') {
                    decorations.push(Decoration.node($from.before(d), $from.after(d), {
                      class: 'typora-active-quote',
                    }));
                    decorations.push(Decoration.widget(
                      contentStart,
                      () => createSyntaxMarker('> ', 'is-quote-marker'),
                      { side: -1, ignoreSelection: true, key: `q-${contentStart}` },
                    ));
                    break;
                  }
                }
              }

              // Reveal active inline Markdown syntax markers around the caret/selection
              type SpanRun = {
                mark: Mark;
                open: string;
                close: string;
                start: number;
                end: number;
                title?: string;
                order: number;
              };
              const activeRuns: SpanRun[] = [];

              INLINE_MARK_DELIMITERS.forEach((spec, order) => {
                let runStart = -1;
                let runEnd = -1;
                let runMark: Mark | null = null;
                let offset = 0;

                const flushRun = () => {
                  if (runMark && runStart !== -1 && runEnd > runStart) {
                    const touches = empty
                      ? (from >= runStart && from <= runEnd)
                      : (from < runEnd && to > runStart);
                    if (touches) {
                      activeRuns.push({
                        mark: runMark,
                        open: spec.open(runMark),
                        close: spec.close(runMark),
                        start: runStart,
                        end: runEnd,
                        title: spec.name === 'link' ? String(runMark.attrs?.href || '') : undefined,
                        order,
                      });
                    }
                  }
                  runStart = -1;
                  runEnd = -1;
                  runMark = null;
                };

                parent.forEach((child) => {
                  const childStart = contentStart + offset;
                  const childEnd = childStart + child.nodeSize;
                  offset += child.nodeSize;

                  const matchedMark = child.isText
                    ? child.marks.find((m) => m.type.name === spec.name) ?? null
                    : null;

                  if (matchedMark) {
                    if (runMark && runMark.eq(matchedMark) && runEnd === childStart) {
                      runEnd = childEnd;
                    } else {
                      flushRun();
                      runMark = matchedMark;
                      runStart = childStart;
                      runEnd = childEnd;
                    }
                  } else {
                    flushRun();
                  }
                });
                flushRun();
              });

              // Emit open markers outer->inner, close markers inner->outer for nested marks
              const opens = [...activeRuns].sort((a, b) => a.start - b.start || a.order - b.order);
              for (const run of opens) {
                decorations.push(Decoration.widget(
                  run.start,
                  () => createSyntaxMarker(run.open, `is-inline-marker is-mark-${run.mark.type.name}`, run.title),
                  { side: -1, ignoreSelection: true, key: `mo-${run.mark.type.name}-${run.start}` },
                ));
              }
              const closes = [...activeRuns].sort((a, b) => a.end - b.end || b.order - a.order);
              for (const run of closes) {
                decorations.push(Decoration.widget(
                  run.end,
                  () => createSyntaxMarker(run.close, `is-inline-marker is-mark-${run.mark.type.name}`, run.title),
                  { side: 1, ignoreSelection: true, key: `mc-${run.mark.type.name}-${run.end}` },
                ));
              }

              return DecorationSet.create(state.doc, decorations);
            },
          },
        }),
      ];
    },
  });
}
