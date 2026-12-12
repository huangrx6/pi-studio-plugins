import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import {
  Bold, Braces, CheckSquare, ClipboardPaste, Clock, Code, Code2, Copy, FileSpreadsheet, FileText, FileType2,
  GitBranch, Heading1, Heading2, Heading3, Image as ImageIcon, ImageUp, Italic, Link2, List, ListOrdered,
  Minus, Plus, Presentation, Quote, Scissors, Sigma, Strikethrough, Table2, TextSelect, Trash2, type LucideIcon,
} from 'lucide-react';
import type { Scheme } from './appearance';
import { fields, readingStats, type Heading } from './Reader';
import { splitFrontmatter } from './frontmatter';
import { getDraggedEntries, message, request, setDraggedEntries, type Entry } from './bridge';
import { primaryModifier } from './viewState';
import { TreeContextMenu, type MenuGroups } from './Menus';
import { ImageLightbox, type LightboxPayload } from './ImageLightbox';
import {
  createTyporaActiveSyntax,
  createTyporaCodeBlock,
  createTyporaHeadingIds,
  createTyporaImage,
  createTyporaInlineMath,
  createTyporaTabIndent,
  createTyporaWikiEmbed,
  headingSlug,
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
  treeEntries?: Entry[];
  hasObsidian?: boolean;
  readOnly?: boolean;
  autoFocusEmpty?: boolean;
  onChange: (nextText: string) => void;
  onBlur?: () => void;
  onLink: (href: string) => void;
  onOpenEntry?: (path: string) => void;
  onRevealFile?: (path: string) => void;
  onOpenExternal?: (path: string) => void;
  onHeadings: (headings: Heading[]) => void;
  onNotice?: (message: string) => void;
};

/** Files offered to the upload bridge when the user drops or pastes something from outside. */
const UPLOAD_ACCEPT = /^(?:image\/(?:png|gif|jpeg|webp|avif|svg\+xml)|application\/(?:pdf|vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-excel)|text\/csv)$/;
const UPLOAD_EXT_RE = /\.(?:png|gif|jpe?g|webp|avif|svg|pdf|csv|xlsx|xls|docx|pptx)$/i;
const ASSET_KINDS = new Set(['image', 'pdf', 'spreadsheet', 'docx', 'pptx']);

function timestampFileName(file: File): string {
  const raw = file.name || 'image.png';
  if (!/^(?:image|blob|clipboard)\.(?:png|jpe?g|webp|gif)$/i.test(raw)) return raw;
  const ext = raw.slice(raw.lastIndexOf('.')) || '.png';
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  return `Pasted image ${stamp}${ext}`;
}

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  });
}

/** Library-relative link from the note's folder to an asset, with only the characters Markdown needs escaped. */
function relativeAssetLink(from: string, target: string): string {
  const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
  const fromParts = dir ? dir.split('/') : [];
  const toParts = target.split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) common += 1;
  return [...Array(fromParts.length - common).fill('..'), ...toParts.slice(common)]
    .map(part => encodeURI(part).replaceAll('(', '%28').replaceAll(')', '%29'))
    .join('/');
}

function isUploadable(file: File): boolean {
  return file.size > 0 && (UPLOAD_ACCEPT.test(file.type) || UPLOAD_EXT_RE.test(file.name));
}

function assetIconFor(kind: string): LucideIcon {
  switch (kind) {
    case 'image': return ImageIcon;
    case 'spreadsheet': return FileSpreadsheet;
    case 'docx': return FileType2;
    case 'pptx': return Presentation;
    default: return FileText;
  }
}

function filterAssetEntries(entries: Entry[], query: string): Entry[] {
  const assets = entries.filter(entry => ASSET_KINDS.has(entry.kind));
  const q = query.trim().toLocaleLowerCase();
  const matched = q
    ? assets.filter(entry => entry.name.toLocaleLowerCase().includes(q) || entry.path.toLocaleLowerCase().includes(q))
    : assets;
  // Prefer images/attachments inside 90 Assets, then shorter/newer-looking names.
  return matched
    .sort((a, b) => {
      const aAssets = a.path.toLowerCase().includes('asset') ? 0 : 1;
      const bAssets = b.path.toLowerCase().includes('asset') ? 0 : 1;
      if (aAssets !== bAssets) return aAssets - bAssets;
      if (q) {
        const aName = a.name.toLocaleLowerCase().startsWith(q) ? 0 : 1;
        const bName = b.name.toLocaleLowerCase().startsWith(q) ? 0 : 1;
        if (aName !== bName) return aName - bName;
      }
      return b.name.localeCompare(a.name, 'zh-CN', { numeric: true });
    })
    .slice(0, 24);
}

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
  {
    id: 'upload-asset',
    label: '图片或附件',
    hint: '上传',
    keywords: ['image', 'img', 'pic', 'file', 'pdf', 'attachment', '图片', '附件', '文件'],
    icon: ImageUp,
    run: () => {},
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

function syncHeadingsFromEditor(editor: Editor, onHeadings: (headings: Heading[]) => void) {
  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  let index = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.trim();
      if (!text) return;
      const id = headingSlug(text, seen);
      headings.push({ id, text, level: Number(node.attrs.level) || 1, index });
      index += 1;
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

type EmbedSuggestPopup = {
  query: string;
  rangeFrom: number;
  rangeTo: number;
  left: number;
  top: number;
  selected: number;
};

export function LiveMarkdownEditor({
  from,
  text,
  scheme,
  library,
  treeEntries = [],
  hasObsidian = false,
  readOnly = false,
  autoFocusEmpty = false,
  onChange,
  onBlur,
  onLink,
  onOpenEntry,
  onRevealFile,
  onOpenExternal,
  onHeadings,
  onNotice,
}: LiveMarkdownEditorProps) {
  const parsed = useMemo(() => splitFrontmatter(text), [text]);
  const [editingFrontmatter, setEditingFrontmatter] = useState(false);
  const [slash, setSlash] = useState<SlashPopup | null>(null);
  const [embedSuggest, setEmbedSuggest] = useState<EmbedSuggestPopup | null>(null);
  const [bubble, setBubble] = useState<BubblePopup | null>(null);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [tableBar, setTableBar] = useState<TableBarPopup | null>(null);
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const dropDepthRef = useRef(0);

  const renderContextRef = useRef<TyporaRenderContext>({ from, library, scheme });
  renderContextRef.current = {
    from,
    library,
    scheme,
    onOpenEntry,
    onRevealFile,
    onOpenExternal,
    onZoomImage: setLightbox,
  };
  const treeEntriesRef = useRef(treeEntries);
  treeEntriesRef.current = treeEntries;
  const hasObsidianRef = useRef(hasObsidian);
  hasObsidianRef.current = hasObsidian;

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
  const embedSuggestRef = useRef<EmbedSuggestPopup | null>(null);
  embedSuggestRef.current = embedSuggest;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  const insertVaultEntries = useCallback((entries: Entry[]) => {
    const ed = editorRef.current;
    const ctx = renderContextRef.current;
    if (!ed || !ed.isEditable || !entries.length) return;
    const allEntries = treeEntriesRef.current;
    const nameCounts = new Map<string, number>();
    for (const item of allEntries) {
      if (item.kind !== 'folder') nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
    }
    const content: Array<Record<string, unknown>> = [];
    for (const item of entries) {
      if (item.kind === 'folder') continue;
      if (ASSET_KINDS.has(item.kind)) {
        if (hasObsidianRef.current) {
          const raw = (nameCounts.get(item.name) ?? 0) > 1 ? item.path : item.name;
          content.push({ type: 'wikiEmbed', attrs: { raw } }, { type: 'paragraph' });
        } else {
          const src = relativeAssetLink(ctx.from, item.path);
          if (item.kind === 'image') {
            content.push({ type: 'image', attrs: { src, alt: item.name.replace(/\.[a-z\d]+$/i, '') } }, { type: 'paragraph' });
          } else {
            content.push({ type: 'wikiEmbed', attrs: { raw: item.path } }, { type: 'paragraph' });
          }
        }
      } else {
        const src = relativeAssetLink(ctx.from, item.path);
        const title = item.name.replace(/\.(?:md|markdown|html?)$/i, '');
        content.push({ type: 'text', marks: [{ type: 'link', attrs: { href: src } }], text: title }, { type: 'text', text: ' ' });
      }
    }
    if (content.length) ed.chain().focus().insertContent(content).run();
  }, []);

  /** Upload dropped/pasted files as bytes (no File.path in the sandbox) and insert them at the caret. */
  const insertImages = useCallback(async (files: File[]) => {
    const ed = editorRef.current;
    const ctx = renderContextRef.current;
    if (!ed || !ed.isEditable || !ctx.library) return;
    const accepted = files.filter(isUploadable);
    if (!accepted.length) { noticeRef.current?.('不支持此文件类型'); return; }
    noticeRef.current?.(accepted.length === 1 ? '正在上传…' : `正在上传 ${accepted.length} 个文件…`);
    const insert: Array<Record<string, unknown>> = [];
    try {
      for (const file of accepted) {
        const uploadName = timestampFileName(file);
        const uploaded = await request<{ path: string; name: string; kind: string }>('uploadAsset', {
          name: uploadName, dataBase64: await fileToBase64(file), library: ctx.library,
        });
        if (hasObsidianRef.current) {
          insert.push({ type: 'wikiEmbed', attrs: { raw: uploaded.name } }, { type: 'paragraph' });
        } else if (uploaded.kind === 'image') {
          const src = relativeAssetLink(ctx.from, uploaded.path);
          insert.push({ type: 'image', attrs: { src, alt: uploaded.name.replace(/\.[a-z\d]+$/i, '') } }, { type: 'paragraph' });
        } else {
          insert.push({ type: 'wikiEmbed', attrs: { raw: uploaded.path } }, { type: 'paragraph' });
        }
      }
    } catch (reason) {
      noticeRef.current?.(message(reason));
      return;
    }
    ed.chain().focus().insertContent(insert).run();
    noticeRef.current?.(`已插入 ${accepted.length} 个文件`);
  }, []);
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
    createTyporaTabIndent(),
    createTyporaInlineMath(),
    createTyporaHeadingIds(),
    createTyporaActiveSyntax(),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({
      table: { resizable: false },
    }),
    createTyporaImage(renderContextRef),
    createTyporaWikiEmbed(renderContextRef),
    Placeholder.configure({
      placeholder: '开始写作… 输入 # 标题、**加粗**、$公式$、![[附件、或键入 / 插入块',
    }),
    Markdown,
  ], []);

  const updateFloatingUi = useCallback((ed: Editor) => {
    if (!ed.isEditable) {
      setSlash(null);
      setEmbedSuggest(null);
      setBubble(null);
      setTableBar(null);
      return;
    }

    const { selection } = ed.state;
    const { $from, from: selFrom, to: selTo, empty } = selection;

    // Hide while the anchor is scrolled out of the viewport; the scroll listener re-shows it when it returns.
    let anchorRect: { top: number; bottom: number } | null = null;
    try { anchorRect = ed.view.coordsAtPos(selFrom); } catch { anchorRect = null; }
    if (!anchorRect || anchorRect.bottom < 0 || anchorRect.top > window.innerHeight) {
      setSlash(null);
      setEmbedSuggest(null);
      setBubble(null);
      setTableBar(null);
      return;
    }

    // 0. Check `![[...` vault attachment autocomplete
    if (empty && !$from.parent.type.spec.code) {
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
      const embedMatch = /!\[\[([^\]\r\n]*)$/.exec(textBefore);
      if (embedMatch) {
        const query = embedMatch[1];
        const candidates = filterAssetEntries(treeEntriesRef.current, query);
        if (candidates.length > 0) {
          const coords = ed.view.coordsAtPos(selFrom);
          const menuHeight = Math.min(300, candidates.length * 40 + 16);
          const menuWidth = 310;
          const flipAbove = coords.bottom + menuHeight + 12 > window.innerHeight && coords.top > menuHeight + 16;
          const left = Math.min(Math.max(10, coords.left), Math.max(10, window.innerWidth - menuWidth - 10));
          const top = flipAbove ? Math.max(10, coords.top - menuHeight - 6) : coords.bottom + 6;
          setEmbedSuggest(prev => ({
            query,
            rangeFrom: selFrom - embedMatch[0].length,
            rangeTo: selFrom,
            left,
            top,
            selected: prev && prev.query === query ? Math.min(prev.selected, candidates.length - 1) : 0,
          }));
          setSlash(null);
          setBubble(null);
          setTableBar(null);
          return;
        }
      }
    }
    setEmbedSuggest(null);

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
    if (item.id === 'upload-asset') {
      fileInputRef.current?.click();
      return;
    }
    item.run(ed);
  }, []);

  const applyEmbedCandidate = useCallback((ed: Editor, item: Entry, popup: EmbedSuggestPopup) => {
    setEmbedSuggest(null);
    const sameNameCount = treeEntriesRef.current.filter(e => e.kind !== 'folder' && e.name === item.name).length;
    const raw = sameNameCount > 1 ? item.path : item.name;
    ed.chain()
      .focus()
      .deleteRange({ from: popup.rangeFrom, to: popup.rangeTo })
      .insertContent({ type: 'wikiEmbed', attrs: { raw } })
      .run();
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
        const currentEmbed = embedSuggestRef.current;
        if (currentEmbed) {
          const items = filterAssetEntries(treeEntriesRef.current, currentEmbed.query);
          if (items.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setEmbedSuggest(cur => cur && { ...cur, selected: (cur.selected + 1) % items.length });
              return true;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setEmbedSuggest(cur => cur && { ...cur, selected: (cur.selected - 1 + items.length) % items.length });
              return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              const chosen = items[currentEmbed.selected] ?? items[0];
              if (chosen && editorRef.current) applyEmbedCandidate(editorRef.current, chosen, currentEmbed);
              return true;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setEmbedSuggest(null);
              return true;
            }
          }
        }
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
              if (chosen && editorRef.current) applySlashItem(editorRef.current, chosen, currentSlash);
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
        const dropped = Array.from(event.clipboardData?.files ?? []).filter(isUploadable);
        if (dropped.length) {
          event.preventDefault();
          void insertImages(dropped);
          return true;
        }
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
      handleDrop: (view, event, _slice, moved) => {
        dropDepthRef.current = 0;
        setDropOver(false);
        if (moved) return false;
        const moveCaretToDrop = () => {
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (coords && editorRef.current) {
            editorRef.current.commands.setTextSelection(coords.pos);
          }
        };
        const dragged = getDraggedEntries();
        if (dragged.length) {
          event.preventDefault();
          setDraggedEntries([]);
          moveCaretToDrop();
          insertVaultEntries(dragged);
          return true;
        }
        const files = Array.from(event.dataTransfer?.files ?? []).filter(isUploadable);
        if (!files.length) return false;
        event.preventDefault();
        moveCaretToDrop();
        void insertImages(files);
        return true;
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
      if (related?.closest('.typora-slash-popover, .typora-embed-popover, .typora-bubble-menu, .typora-table-bar')) {
        return;
      }
      setSlash(null);
      setEmbedSuggest(null);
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

  // Reposition popovers while scrolling so fixed coordinates keep following the caret / selection.
  useEffect(() => {
    let raf = 0;
    const reposition = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const ed = editorRef.current;
        if (ed) updateFloatingUi(ed);
      });
    };
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [updateFloatingUi]);

  const meta = useMemo(() => fields(text), [text]);
  const properties = meta.properties;
  const tags = meta.tags;
  const stats = useMemo(() => readingStats(parsed.body), [parsed.body]);
  const category = from.includes('/') ? from.split('/')[0] : '';

  const slashItems = useMemo(() => (slash ? filterSlashItems(slash.query) : []), [slash]);
  const embedItems = useMemo(() => (embedSuggest ? filterAssetEntries(treeEntries, embedSuggest.query) : []), [embedSuggest, treeEntries]);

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

  const mod = primaryModifier();
  const isActive = (name: string) => Boolean(editor?.isActive(name));
  const menuGroups: MenuGroups = [
    [
      { id: 'cut', label: '剪切', icon: Scissors, shortcut: `${mod}X`, disabled: !editor || editor.state.selection.empty },
      { id: 'copy', label: '复制', icon: Copy, shortcut: `${mod}C`, disabled: !editor || editor.state.selection.empty },
      { id: 'paste', label: '粘贴', icon: ClipboardPaste, shortcut: `${mod}V` },
      { id: 'select-all', label: '全选', icon: TextSelect, shortcut: `${mod}A` },
    ],
    [
      { id: 'bold', label: '加粗', icon: Bold, shortcut: `${mod}B`, checked: isActive('bold') },
      { id: 'italic', label: '斜体', icon: Italic, shortcut: `${mod}I`, checked: isActive('italic') },
      { id: 'strike', label: '删除线', icon: Strikethrough, checked: isActive('strike') },
      { id: 'code', label: '行内代码', icon: Code, shortcut: `${mod}E`, checked: isActive('code') },
      { id: 'math', label: '行内公式', icon: Sigma },
      { id: 'link', label: '链接', icon: Link2, checked: isActive('link') },
    ],
    [
      { id: 'quote', label: '引用', icon: Quote, checked: isActive('blockquote') },
      {
        id: 'insert', label: '插入', icon: Plus,
        sub: [
          { id: 'h2', label: '二级标题', icon: Heading2 },
          { id: 'h3', label: '三级标题', icon: Heading3 },
          { id: 'bullet', label: '无序列表', icon: List },
          { id: 'ordered', label: '有序列表', icon: ListOrdered },
          { id: 'todo', label: '待办清单', icon: CheckSquare },
          { id: 'code-block', label: '代码块', icon: Code2 },
          { id: 'math-block', label: '公式块', icon: Sigma },
          { id: 'mermaid', label: 'Mermaid 图表', icon: GitBranch },
          { id: 'table', label: '表格', icon: Table2 },
          { id: 'hr', label: '分割线', icon: Minus },
          { id: 'image', label: '图片或文件…', icon: ImageUp },
        ],
      },
    ],
  ];

  function onMenuSelect(id: string) {
    const ed = editor;
    if (!ed) return;
    const chain = () => ed.chain().focus();
    switch (id) {
      case 'cut': case 'copy': case 'paste': {
        ed.commands.focus();
        const ok = document.execCommand(id);
        if (!ok && id === 'paste') noticeRef.current?.(`请按 ${primaryModifier()}V 粘贴`);
        return;
      }
      case 'select-all': chain().selectAll().run(); return;
      case 'bold': chain().toggleBold().run(); return;
      case 'italic': chain().toggleItalic().run(); return;
      case 'strike': chain().toggleStrike().run(); return;
      case 'code': chain().toggleCode().run(); return;
      case 'quote': chain().toggleBlockquote().run(); return;
      case 'link': {
        const { from: selFrom, to: selTo } = ed.state.selection;
        try {
          const start = ed.view.coordsAtPos(selFrom);
          const end = ed.view.coordsAtPos(selTo);
          const midX = (start.left + end.right) / 2;
          const topY = Math.min(start.top, end.top);
          const pillWidth = 310;
          const left = Math.min(Math.max(pillWidth / 2 + 10, midX), Math.max(pillWidth / 2 + 10, window.innerWidth - pillWidth / 2 - 10));
          const top = topY > 54 ? topY - 44 : Math.max(start.bottom, end.bottom) + 8;
          setBubble({ left, top });
        } catch {
          setBubble({ left: Math.round(window.innerWidth / 2), top: 120 });
        }
        setLinkDraft(String(ed.getAttributes('link').href || ''));
        return;
      }
      case 'math': {
        const { from, to } = ed.state.selection;
        const raw = ed.state.doc.textBetween(from, to, ' ').trim();
        const latex = raw.replace(/^\$\$?/, '').replace(/\$\$?$/, '').trim();
        if (!latex) return;
        chain().insertContentAt({ from, to }, { type: 'inlineMath', attrs: { latex, doubleDollar: false } }).run();
        return;
      }
      case 'h2': chain().toggleHeading({ level: 2 }).run(); return;
      case 'h3': chain().toggleHeading({ level: 3 }).run(); return;
      case 'bullet': chain().toggleBulletList().run(); return;
      case 'ordered': chain().toggleOrderedList().run(); return;
      case 'todo': chain().toggleTaskList().run(); return;
      case 'code-block': chain().setCodeBlock().run(); return;
      case 'math-block': chain().setCodeBlock({ language: 'math' }).insertContent('E = mc^2').run(); return;
      case 'mermaid': chain().setCodeBlock({ language: 'mermaid' }).insertContent('flowchart LR\n  A["开始"] --> B["完成"]').run(); return;
      case 'table': chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); return;
      case 'hr': chain().setHorizontalRule().run(); return;
      case 'image': fileInputRef.current?.click(); return;
    }
  }

  return (
    <TreeContextMenu groups={menuGroups} onSelect={onMenuSelect} onOpenChange={open => {
      if (open) { setSlash(null); setEmbedSuggest(null); setBubble(null); setTableBar(null); }
    }}>
    <div
      className="typora-shell"
      data-drop-over={dropOver || undefined}
      onDragEnter={(event) => {
        if (readOnly) return;
        const hasExternal = Array.from(event.dataTransfer?.types ?? []).includes('Files');
        if (!hasExternal && !getDraggedEntries().length) return;
        dropDepthRef.current += 1;
        setDropOver(true);
      }}
      onDragOver={(event) => {
        if (readOnly) return;
        const hasExternal = Array.from(event.dataTransfer?.types ?? []).includes('Files');
        if (!hasExternal && !getDraggedEntries().length) return;
        event.preventDefault();
      }}
      onDragLeave={() => {
        dropDepthRef.current = Math.max(0, dropDepthRef.current - 1);
        if (!dropDepthRef.current) setDropOver(false);
      }}
      onDrop={() => {
        dropDepthRef.current = 0;
        setDropOver(false);
      }}
    >
      {dropOver && (
        <div className="typora-drop-hint" role="status" aria-live="polite">
          松开即可插入到当前位置
        </div>
      )}
      <input ref={fileInputRef} type="file" hidden multiple accept="image/*,.pdf,.csv,.xlsx,.xls,.docx,.pptx" aria-label="插入图片或文件"
        onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) void insertImages(files);
        }} />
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

      {/* Vault Attachment Autocomplete (`![[`) */}
      {embedSuggest && embedItems.length > 0 && editor && (
        <div
          className="typora-slash-popover typora-embed-popover"
          role="listbox"
          aria-label="嵌入库内图片或附件"
          style={{ left: embedSuggest.left, top: embedSuggest.top }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {embedItems.map((item, idx) => {
            const Icon = assetIconFor(item.kind);
            return (
              <button
                key={item.path}
                type="button"
                role="option"
                aria-selected={idx === embedSuggest.selected}
                className={`typora-slash-item typora-embed-option${idx === embedSuggest.selected ? ' is-selected' : ''}`}
                onMouseEnter={() => setEmbedSuggest(cur => cur && { ...cur, selected: idx })}
                onClick={() => applyEmbedCandidate(editor, item, embedSuggest)}
              >
                <Icon size={14} aria-hidden="true" />
                <span className="typora-embed-option-text">
                  <span className="typora-slash-label">{item.name}</span>
                  <span className="typora-embed-option-path">{item.parent || '根目录'}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          svg={lightbox.svg}
          title={lightbox.title}
          path={lightbox.path}
          onClose={() => setLightbox(null)}
          onEdit={onOpenEntry}
          onReveal={onRevealFile}
        />
      )}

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
    </TreeContextMenu>
  );
}
