import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import {
  Bold, Braces, CheckSquare, Clock, Code, Code2, GitBranch,
  Heading1, Heading2, Heading3, Italic, Link2, List, ListOrdered,
  Minus, Plus, Quote, Sigma, Strikethrough, Table2, Trash2, type LucideIcon,
} from 'lucide-react';
import type { Scheme } from './appearance';
import { fields, readingStats, type Heading } from './Reader';
import { splitFrontmatter } from './markdown-blocks';
import {
  createTyporaActiveSyntax,
  createTyporaCodeBlock,
  createTyporaImage,
  createTyporaInlineMath,
  normalizeDisplayMathForEditor,
  restoreDisplayMathFromEditor,
  type TyporaRenderContext,
} from './TyporaNodes';
import { containsMathSyntax } from './math-markdown';

export type LiveMarkdownEditorProps = {
  from: string;
  text: string;
  scheme: Scheme;
  library: string;
  readOnly?: boolean;
  autoFocusEmpty?: boolean;
  onChange: (nextText: string) => void;
  onBlur?: () => void;
  onLink: (href: string) => void;
  onHeadings: (headings: Heading[]) => void;
};

type SlashItem = {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
  icon: LucideIcon;
  run: (editor: Editor) => void;
};

const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'h1',
    label: '一级标题',
    hint: '#',
    keywords: ['h1', 'heading', 'title', '标题', '一级'],
    icon: Heading1,
    run: (e) => e.chain().focus().setHeading({ level: 1 }).run(),
  },
  {
    id: 'h2',
    label: '二级标题',
    hint: '##',
    keywords: ['h2', 'heading', 'subtitle', '标题', '二级'],
    icon: Heading2,
    run: (e) => e.chain().focus().setHeading({ level: 2 }).run(),
  },
  {
    id: 'h3',
    label: '三级标题',
    hint: '###',
    keywords: ['h3', 'heading', '标题', '三级'],
    icon: Heading3,
    run: (e) => e.chain().focus().setHeading({ level: 3 }).run(),
  },
  {
    id: 'todo',
    label: '待办清单',
    hint: '- [ ]',
    keywords: ['todo', 'task', 'check', '待办', '任务'],
    icon: CheckSquare,
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'bullet',
    label: '无序列表',
    hint: '-',
    keywords: ['ul', 'bullet', 'list', '列表', '无序'],
    icon: List,
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'ordered',
    label: '有序列表',
    hint: '1.',
    keywords: ['ol', 'ordered', 'number', '编号', '有序'],
    icon: ListOrdered,
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'quote',
    label: '引用块',
    hint: '>',
    keywords: ['quote', 'blockquote', '引用'],
    icon: Quote,
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'code',
    label: '代码块',
    hint: '```',
    keywords: ['code', 'fence', '代码'],
    icon: Code2,
    run: (e) => e.chain().focus().setCodeBlock().run(),
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图表',
    hint: 'mermaid',
    keywords: ['mermaid', 'diagram', 'flow', 'chart', '图表', '流程'],
    icon: GitBranch,
    run: (e) => e.chain().focus().setCodeBlock({ language: 'mermaid' })
      .insertContent('flowchart LR\n  A["开始"] --> B["处理"]\n  B --> C["完成"]').run(),
  },
  {
    id: 'math',
    label: '数学公式',
    hint: '$$',
    keywords: ['math', 'latex', 'katex', 'formula', '公式'],
    icon: Sigma,
    run: (e) => e.chain().focus().setCodeBlock({ language: 'math' })
      .insertContent('E = mc^2').run(),
  },
  {
    id: 'table',
    label: '表格',
    hint: '3×3',
    keywords: ['table', 'grid', '表格'],
    icon: Table2,
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'hr',
    label: '分割线',
    hint: '---',
    keywords: ['hr', 'divider', 'line', '分割线'],
    icon: Minus,
    run: (e) => e.chain().focus().setHorizontalRule().run(),
  },
];

function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter(
    (item) => item.id.includes(q)
      || item.label.toLowerCase().includes(q)
      || item.keywords.some((kw) => kw.includes(q)),
  );
}

function headingSlug(text: string, seen: Map<string, number>): string {
  const base = text.toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'section';
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count > 1 ? `${base}-${count}` : base;
}

function syncHeadingsFromEditor(editor: Editor, onHeadings: (headings: Heading[]) => void) {
  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.trim();
      if (!text) return;
      const id = headingSlug(text, seen);
      headings.push({ id, text, level: Number(node.attrs.level) || 1 });
      try {
        const dom = editor.view.nodeDOM(pos);
        if (dom instanceof HTMLElement) dom.id = id;
      } catch {
        // View may not be mounted yet during initial construction.
      }
    }
  });
  onHeadings(headings);
}

function joinDocument(frontmatterRaw: string, bodyMarkdown: string, eol: '\n' | '\r\n'): string {
  const restored = restoreDisplayMathFromEditor(bodyMarkdown).replace(/\n+$/, '');
  const combined = frontmatterRaw
    ? (restored ? `${frontmatterRaw}\n${restored}\n` : frontmatterRaw)
    : (restored ? `${restored}\n` : '');
  return eol === '\r\n' ? combined.replace(/\r?\n/g, '\r\n') : combined;
}

type SlashPopup = {
  query: string;
  rangeFrom: number;
  rangeTo: number;
  left: number;
  top: number;
  flipAbove: boolean;
  selected: number;
};

type BubblePopup = {
  left: number;
  top: number;
};

type TableBarPopup = {
  left: number;
  top: number;
};

export function LiveMarkdownEditor({
  from,
  text,
  scheme,
  library,
  readOnly = false,
  autoFocusEmpty = false,
  onChange,
  onBlur,
  onLink,
  onHeadings,
}: LiveMarkdownEditorProps) {
  const parsed = useMemo(() => splitFrontmatter(text), [text]);
  const [editingFrontmatter, setEditingFrontmatter] = useState(false);
  const [slash, setSlash] = useState<SlashPopup | null>(null);
  const [bubble, setBubble] = useState<BubblePopup | null>(null);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [tableBar, setTableBar] = useState<TableBarPopup | null>(null);

  const renderContextRef = useRef<TyporaRenderContext>({ from, library, scheme });
  renderContextRef.current = { from, library, scheme };

  const frontmatterRef = useRef({ raw: parsed.frontmatterRaw, eol: parsed.eol });
  frontmatterRef.current = { raw: parsed.frontmatterRaw, eol: parsed.eol };

  const lastTextRef = useRef(text);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onHeadingsRef = useRef(onHeadings);
  onHeadingsRef.current = onHeadings;
  const onLinkRef = useRef(onLink);
  onLinkRef.current = onLink;
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;

  const slashRef = useRef<SlashPopup | null>(null);
  slashRef.current = slash;
  const editorRef = useRef<Editor | null>(null);

  const extensions = useMemo(() => [
    StarterKit.configure({
      codeBlock: false,
      link: {
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noreferrer' },
      },
    }),
    createTyporaCodeBlock(renderContextRef),
    createTyporaInlineMath(),
    createTyporaActiveSyntax(),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({
      table: { resizable: false },
    }),
    createTyporaImage(renderContextRef),
    Placeholder.configure({
      placeholder: '开始写作… 输入 # 标题、**加粗**、$公式$、- [ ] 待办，或键入 / 插入块',
    }),
    Markdown,
  ], []);

  const updateFloatingUi = useCallback((ed: Editor) => {
    if (!ed.isEditable) {
      setSlash(null);
      setBubble(null);
      setTableBar(null);
      return;
    }

    const { selection } = ed.state;
    const { $from, from: selFrom, to: selTo, empty } = selection;

    // 1. Check floating slash menu (only at start of a plain paragraph)
    if (empty && $from.parent.type.name === 'paragraph' && $from.parentOffset === $from.parent.textContent.length) {
      const match = /^\/([^\s/]*)$/.exec($from.parent.textContent);
      if (match) {
        const query = match[1];
        const items = filterSlashItems(query);
        if (items.length > 0) {
          const coords = ed.view.coordsAtPos(selFrom);
          const menuHeight = Math.min(310, items.length * 34 + 14);
          const menuWidth = 236;
          const flipAbove = coords.bottom + menuHeight + 12 > window.innerHeight && coords.top > menuHeight + 16;
          const left = Math.min(Math.max(10, coords.left), Math.max(10, window.innerWidth - menuWidth - 10));
          const top = flipAbove ? Math.max(10, coords.top - menuHeight - 6) : coords.bottom + 6;
          setSlash((prev) => ({
            query,
            rangeFrom: $from.start(),
            rangeTo: selFrom,
            left,
            top,
            flipAbove,
            selected: prev && prev.query === query ? Math.min(prev.selected, items.length - 1) : 0,
          }));
          setBubble(null);
          setTableBar(null);
          return;
        }
      }
    }
    setSlash(null);

    // 2. Check floating selection bubble menu (only for non-empty text outside code blocks)
    if (!empty && !ed.isActive('codeBlock')) {
      const start = ed.view.coordsAtPos(selFrom);
      const end = ed.view.coordsAtPos(selTo);
      const midX = (start.left + end.right) / 2;
      const topY = Math.min(start.top, end.top);
      const pillWidth = 310;
      const left = Math.min(
        Math.max(pillWidth / 2 + 10, midX),
        Math.max(pillWidth / 2 + 10, window.innerWidth - pillWidth / 2 - 10),
      );
      const top = topY > 54 ? topY - 44 : Math.max(start.bottom, end.bottom) + 8;
      setBubble({ left, top });
    } else {
      setBubble(null);
      setLinkDraft(null);
    }

    // 3. Check floating table controls when cursor is inside a table
    if (ed.isActive('table')) {
      try {
        const domAt = ed.view.domAtPos(selFrom);
        const nodeEl = domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
        const tableEl = nodeEl?.closest('table');
        if (tableEl) {
          const rect = tableEl.getBoundingClientRect();
          setTableBar({
            left: Math.min(Math.max(12, rect.right - 210), Math.max(12, window.innerWidth - 224)),
            top: Math.max(52, rect.top - 32),
          });
          return;
        }
      } catch {
        // Ignore transient DOM lookup errors
      }
    }
    setTableBar(null);
  }, []);

  const applySlashItem = useCallback((ed: Editor, item: SlashItem, popup: SlashPopup) => {
    setSlash(null);
    ed.chain()
      .focus()
      .deleteRange({ from: popup.rangeFrom, to: popup.rangeTo })
      .run();
    item.run(ed);
  }, []);

  const initialBody = useMemo(() => normalizeDisplayMathForEditor(parsed.body), []); // Initial mount only; key={activePath} remounts per note

  const editor = useEditor({
    extensions,
    content: initialBody,
    contentType: 'markdown',
    editable: !readOnly,
    editorProps: {
      attributes: {
        class: 'typora-prosemirror',
        spellcheck: 'false',
      },
      handleKeyDown: (_view, event) => {
        const currentSlash = slashRef.current;
        if (currentSlash) {
          const items = filterSlashItems(currentSlash.query);
          if (items.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSlash((cur) => cur && { ...cur, selected: (cur.selected + 1) % items.length });
              return true;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSlash((cur) => cur && { ...cur, selected: (cur.selected - 1 + items.length) % items.length });
              return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              const chosen = items[currentSlash.selected] ?? items[0];
              if (chosen && editor) applySlashItem(editor, chosen, currentSlash);
              return true;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setSlash(null);
              return true;
            }
          }
        }
        return false;
      },
      handlePaste: (view, event) => {
        const ed = editorRef.current;
        if (!ed || !ed.isEditable || !ed.markdown) return false;
        if (view.state.selection.$from.parent.type.spec.code) return false;
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        if (!plain || !containsMathSyntax(plain)) return false;
        const html = event.clipboardData?.getData('text/html') ?? '';
        const hasRichHtml = /<(?:table|img|a\s|ul|ol|h[1-6]|blockquote)\b/i.test(html);
        if (hasRichHtml) return false;

        const normalized = normalizeDisplayMathForEditor(plain);
        const parsedDoc = ed.markdown.parse(normalized);
        const nodes = Array.isArray(parsedDoc?.content) ? parsedDoc.content : [];
        if (nodes.length === 0) return false;

        event.preventDefault();
        if (nodes.length === 1 && nodes[0]?.type === 'paragraph' && Array.isArray(nodes[0].content)) {
          ed.commands.insertContent(nodes[0].content);
        } else {
          ed.commands.insertContent(nodes);
        }
        return true;
      },
      handleClick: (_view, _pos, event) => {
        const anchor = (event.target as HTMLElement | null)?.closest('a');
        if (anchor && (event.metaKey || event.ctrlKey || readOnly)) {
          const href = anchor.getAttribute('href');
          if (href) {
            event.preventDefault();
            onLinkRef.current(href);
            return true;
          }
        }
        return false;
      },
    },
    onCreate: ({ editor: ed }) => {
      editorRef.current = ed;
      syncHeadingsFromEditor(ed, onHeadingsRef.current);
      if (autoFocusEmpty && !text.trim()) {
        requestAnimationFrame(() => ed.commands.focus('end'));
      }
    },
    onUpdate: ({ editor: ed }) => {
      syncHeadingsFromEditor(ed, onHeadingsRef.current);
      updateFloatingUi(ed);
      const nextMarkdown = joinDocument(
        frontmatterRef.current.raw,
        ed.getMarkdown(),
        frontmatterRef.current.eol,
      );
      if (nextMarkdown !== lastTextRef.current) {
        lastTextRef.current = nextMarkdown;
        onChangeRef.current(nextMarkdown);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      updateFloatingUi(ed);
    },
    onBlur: ({ event }) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related?.closest('.typora-slash-popover, .typora-bubble-menu, .typora-table-bar')) {
        return;
      }
      setSlash(null);
      setBubble(null);
      setLinkDraft(null);
      onBlurRef.current?.();
    },
  });

  // Keep ref & readOnly synchronized
  editorRef.current = editor;
  useEffect(() => {
    if (editor && editor.isEditable === readOnly) {
      editor.setEditable(!readOnly);
    }
  }, [editor, readOnly]);

  // Sync external document reloads (e.g. conflict resolution or mode switch)
  useEffect(() => {
    if (!editor || text === lastTextRef.current) return;
    lastTextRef.current = text;
    const nextBody = normalizeDisplayMathForEditor(parsed.body);
    editor.commands.setContent(nextBody, { contentType: 'markdown', emitUpdate: false });
    syncHeadingsFromEditor(editor, onHeadingsRef.current);
  }, [editor, parsed.body, text]);

  // Dismiss popovers on scroll so fixed coordinates never drift
  useEffect(() => {
    const closeFloating = () => {
      setSlash(null);
      setBubble(null);
      setTableBar(null);
    };
    window.addEventListener('scroll', closeFloating, true);
    return () => window.removeEventListener('scroll', closeFloating, true);
  }, []);

  const meta = useMemo(() => fields(text), [text]);
  const properties = meta.properties;
  const tags = meta.tags;
  const stats = useMemo(() => readingStats(parsed.body), [parsed.body]);
  const category = from.includes('/') ? from.split('/')[0] : '';

  const slashItems = useMemo(() => (slash ? filterSlashItems(slash.query) : []), [slash]);

  function applyLinkFromBubble() {
    if (!editor || linkDraft === null) return;
    const href = linkDraft.trim();
    if (!href) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkDraft(null);
  }

  return (
    <div className="typora-shell">
      <article className="markdown-note typora-note">
        {(category || stats.total > 0 || tags.length > 0 || parsed.frontmatterRaw) && (
          <div className="typora-meta-row">
            {category && <span className="note-meta-category">{category}</span>}
            {stats.total > 0 && (
              <span className="note-meta-stat">
                <Clock size="var(--icon-xs)" aria-hidden="true" />约 {stats.minutes} 分钟 · {stats.total} 字
              </span>
            )}
            {tags.length > 0 && (
              <div className="note-meta-tags">
                {tags.slice(0, 5).map((tag) => <span key={tag} className="note-meta-tag">#{tag}</span>)}
              </div>
            )}
            {parsed.frontmatterRaw && (
              <button
                type="button"
                className={`typora-yaml-toggle${editingFrontmatter ? ' is-open' : ''}`}
                onClick={() => setEditingFrontmatter((v) => !v)}
              >
                <Braces size={12} aria-hidden="true" />
                <span>YAML{properties.length > 0 ? ` (${properties.length})` : ''}</span>
              </button>
            )}
          </div>
        )}

        {parsed.frontmatterRaw && editingFrontmatter && (
          <div className="typora-yaml-drawer">
            <textarea
              className="typora-yaml-input"
              aria-label="编辑 YAML 属性"
              spellCheck={false}
              readOnly={readOnly}
              value={parsed.frontmatterRaw}
              onBlur={() => onBlur?.()}
              onChange={(event) => {
                const nextFm = event.target.value;
                const rebuilt = joinDocument(nextFm, editor ? editor.getMarkdown() : parsed.body, parsed.eol);
                lastTextRef.current = rebuilt;
                onChange(rebuilt);
              }}
            />
          </div>
        )}

        <EditorContent editor={editor} className="typora-editor-host" />

        {/* Click empty paper below document to continue writing cleanly (escapes trailing tables/code blocks) */}
        {!readOnly && (
          <div
            className="typora-paper-tail"
            aria-hidden="true"
            onClick={() => {
              if (!editor) return;
              const lastNode = editor.state.doc.lastChild;
              if (lastNode && (lastNode.type.name !== 'paragraph' || lastNode.textContent.length > 0)) {
                const endPos = editor.state.doc.content.size;
                editor.chain().focus().insertContentAt(endPos, { type: 'paragraph' }).focus('end').run();
              } else {
                editor.commands.focus('end');
              }
            }}
          />
        )}
      </article>

      {/* Detached Floating Slash Command Popover (never boxes or stretches the paragraph) */}
      {slash && slashItems.length > 0 && editor && (
        <div
          className="typora-slash-popover"
          role="listbox"
          aria-label="插入 Markdown 块"
          style={{ left: slash.left, top: slash.top }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {slashItems.map((item, idx) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === slash.selected}
                className={`typora-slash-item${idx === slash.selected ? ' is-selected' : ''}`}
                onMouseEnter={() => setSlash((cur) => cur && { ...cur, selected: idx })}
                onClick={() => applySlashItem(editor, item, slash)}
              >
                <Icon size={14} aria-hidden="true" />
                <span className="typora-slash-label">{item.label}</span>
                <span className="typora-slash-hint">{item.hint}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Whisper-Quiet Floating Selection Bubble Menu (only visible on highlight) */}
      {bubble && editor && (
        <div
          className="typora-bubble-menu"
          role="toolbar"
          aria-label="行内格式"
          style={{ left: bubble.left, top: bubble.top }}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).tagName !== 'INPUT') event.preventDefault();
          }}
        >
          {linkDraft !== null ? (
            <div className="typora-bubble-link-form">
              <input
                type="text"
                autoFocus
                placeholder="输入链接地址，回车确认"
                value={linkDraft}
                onChange={(e) => setLinkDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); applyLinkFromBubble(); }
                  if (e.key === 'Escape') { e.preventDefault(); setLinkDraft(null); editor.commands.focus(); }
                }}
              />
              <button type="button" onClick={applyLinkFromBubble}>确定</button>
            </div>
          ) : (
            <>
              <button type="button" className={editor.isActive('bold') ? 'is-active' : ''} title="粗体 (⌘B)"
                onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={14} /></button>
              <button type="button" className={editor.isActive('italic') ? 'is-active' : ''} title="斜体 (⌘I)"
                onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={14} /></button>
              <button type="button" className={editor.isActive('strike') ? 'is-active' : ''} title="删除线"
                onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough size={14} /></button>
              <button type="button" className={editor.isActive('code') ? 'is-active' : ''} title="行内代码 (⌘E)"
                onClick={() => editor.chain().focus().toggleCode().run()}><Code size={14} /></button>
              <button
                type="button"
                title="转为行内公式 ($...$)"
                onClick={() => {
                  const { from: selFrom, to: selTo } = editor.state.selection;
                  const raw = editor.state.doc.textBetween(selFrom, selTo, ' ').trim();
                  const stripped = raw.replace(/^\$\$?/, '').replace(/\$\$?$/, '').trim();
                  if (!stripped) return;
                  editor
                    .chain()
                    .focus()
                    .insertContentAt({ from: selFrom, to: selTo }, {
                      type: 'inlineMath',
                      attrs: { latex: stripped, doubleDollar: false },
                    })
                    .run();
                }}
              ><Sigma size={14} /></button>
              <button type="button" className={editor.isActive('link') ? 'is-active' : ''} title="链接"
                onClick={() => setLinkDraft(String(editor.getAttributes('link').href || ''))}><Link2 size={14} /></button>
              <span className="typora-bubble-sep" aria-hidden="true" />
              <button type="button" className={editor.isActive('heading', { level: 2 }) ? 'is-active' : ''} title="二级标题"
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={14} /></button>
              <button type="button" className={editor.isActive('heading', { level: 3 }) ? 'is-active' : ''} title="三级标题"
                onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 size={14} /></button>
              <button type="button" className={editor.isActive('blockquote') ? 'is-active' : ''} title="引用"
                onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote size={14} /></button>
            </>
          )}
        </div>
      )}

      {/* Whisper-Quiet Floating Table Controls (only when caret is inside a table) */}
      {tableBar && editor && (
        <div
          className="typora-table-bar"
          role="toolbar"
          aria-label="表格操作"
          style={{ left: tableBar.left, top: tableBar.top }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button type="button" title="下方插入行" onClick={() => editor.chain().focus().addRowAfter().run()}>
            <Plus size={12} /><span>行</span>
          </button>
          <button type="button" title="右侧插入列" onClick={() => editor.chain().focus().addColumnAfter().run()}>
            <Plus size={12} /><span>列</span>
          </button>
          <button type="button" title="删除当前行" onClick={() => editor.chain().focus().deleteRow().run()}>
            <Minus size={12} /><span>行</span>
          </button>
          <button type="button" title="删除当前列" onClick={() => editor.chain().focus().deleteColumn().run()}>
            <Minus size={12} /><span>列</span>
          </button>
          <button type="button" className="is-danger" title="删除表格" onClick={() => editor.chain().focus().deleteTable().run()}>
            <Trash2 size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
