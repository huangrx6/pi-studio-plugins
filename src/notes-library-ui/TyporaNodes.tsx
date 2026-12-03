import { useEffect, useId, useMemo, useState } from 'react';
import CodeBlock from '@tiptap/extension-code-block';
import Image from '@tiptap/extension-image';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import katex from 'katex';
import { Check, Code2, Copy, Eye } from 'lucide-react';
import { request, type LocalAsset } from './bridge';
import type { Scheme } from './appearance';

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
};

let mermaidLoader: Promise<typeof import('mermaid')['default']> | null = null;
function loadMermaid() {
  if (!mermaidLoader) mermaidLoader = import('mermaid').then((mod) => mod.default);
  return mermaidLoader;
}

/**
 * Convert standalone `$$\n...\n$$` display-math blocks into fenced `math` code
 * blocks before TipTap Markdown parsing, and convert them back on serialize so
 * saved `.md` files remain 100% standard LaTeX Markdown.
 */
export function normalizeDisplayMathForEditor(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      out.push(line);
      i += 1;
      continue;
    }
    if (!inFence && /^\s*\$\$\s*$/.test(line)) {
      let end = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\s*\$\$\s*$/.test(lines[j])) {
          end = j;
          break;
        }
      }
      if (end !== -1) {
        out.push('```math');
        for (let k = i + 1; k < end; k += 1) out.push(lines[k]);
        out.push('```');
        i = end + 1;
        continue;
      }
    }
    out.push(line);
    i += 1;
  }
  return out.join('\n');
}

export function restoreDisplayMathFromEditor(markdown: string): string {
  return markdown.replace(
    /^```(?:math|latex|katex)\n([\s\S]*?)^```$/gm,
    (_full, expr: string) => `$$\n${expr.replace(/\n$/, '')}\n$$`,
  );
}

function MermaidDiagram({ code, scheme }: { code: string; scheme: Scheme }) {
  const uid = useId().replace(/:/g, '');
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg('');
      setError('');
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void loadMermaid().then(async (mermaid) => {
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: scheme === 'dark' ? 'dark' : 'default',
          fontFamily: 'inherit',
        });
        const rendered = await mermaid.render(`typora-mmd-${uid}-${Date.now()}`, trimmed);
        if (!cancelled) {
          setSvg(rendered.svg);
          setError('');
        }
      }).catch((reason) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : 'Mermaid 语法有误');
        }
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, scheme, uid]);

  if (!code.trim()) {
    return <div className="typora-visual-empty">输入 Mermaid 语法，实时渲染流程图 / 时序图…</div>;
  }
  if (error) {
    return <div className="typora-visual-error">{error}</div>;
  }
  if (!svg) {
    return <div className="typora-visual-empty">正在渲染图表…</div>;
  }
  return <div className="typora-mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function KatexFormula({ code }: { code: string }) {
  const rendered = useMemo(() => {
    const trimmed = code.trim();
    if (!trimmed) return { html: '', error: '' };
    try {
      return {
        html: katex.renderToString(trimmed, {
          displayMode: true,
          throwOnError: false,
          strict: 'ignore',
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

function TyporaCodeBlockView({ node, updateAttributes, selected, editor, extension }: NodeViewProps) {
  const language = String(node.attrs.language || '').toLowerCase();
  const textContent = node.textContent;
  const isMermaid = language === 'mermaid';
  const isMath = language === 'math' || language === 'latex' || language === 'katex';
  const isVisual = isMermaid || isMath;
  const [editingVisual, setEditingVisual] = useState(!textContent.trim());
  const [copied, setCopied] = useState(false);

  const scheme: Scheme = extension.options.renderContextRef?.current?.scheme ?? 'dark';

  // Auto-open code drawer when cursor enters a visual block, collapse when empty/blurred
  useEffect(() => {
    if (!isVisual) return;
    if (selected) setEditingVisual(true);
  }, [isVisual, selected]);

  function copyCode() {
    const el = document.createElement('textarea');
    el.value = textContent;
    el.className = 'clipboard-helper';
    document.body.append(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }
  }

  if (isVisual) {
    const showCode = editingVisual || !textContent.trim();
    return (
      <NodeViewWrapper
        className={`typora-visual-block${isMath ? ' is-math' : ' is-mermaid'}${showCode ? ' is-editing' : ''}`}
      >
        <div
          className="typora-visual-preview"
          contentEditable={false}
          onClick={() => setEditingVisual((v) => !v)}
          title={showCode ? '点击收起源码' : '点击编辑源码'}
        >
          <div className="typora-visual-actions" onClick={(e) => e.stopPropagation()}>
            <span className="typora-visual-badge">{isMath ? 'LaTeX' : 'Mermaid'}</span>
            <button
              type="button"
              className="typora-code-btn"
              onClick={() => setEditingVisual((v) => !v)}
              title={showCode ? '收起源码' : '编辑源码'}
            >
              {showCode ? <Eye size={13} /> : <Code2 size={13} />}
              <span>{showCode ? '预览' : '编辑'}</span>
            </button>
          </div>
          {isMath ? <KatexFormula code={textContent} /> : <MermaidDiagram code={textContent} scheme={scheme} />}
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
    addKeyboardShortcuts() {
      return {
        ...this.parent?.(),
        Tab: () => {
          if (!this.editor.isActive('codeBlock')) return false;
          return this.editor.commands.insertContent('  ');
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(TyporaCodeBlockView);
    },
  });
}

function TyporaImageView({ node, selected, extension }: NodeViewProps) {
  const rawSrc = String(node.attrs.src || '');
  const alt = String(node.attrs.alt || '');
  const title = String(node.attrs.title || '');
  const isRemote = /^(?:https?:|data:|blob:)/i.test(rawSrc);
  const [resolvedSrc, setResolvedSrc] = useState(isRemote ? rawSrc : '');
  const [failed, setFailed] = useState(false);

  const ctx: TyporaRenderContext | undefined = extension.options.renderContextRef?.current;

  useEffect(() => {
    if (!rawSrc) return;
    if (isRemote) {
      setResolvedSrc(rawSrc);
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
        <img src={resolvedSrc} alt={alt} title={title || alt} draggable={false} />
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
