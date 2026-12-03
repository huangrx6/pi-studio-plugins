import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Bold,
  Braces,
  CheckSquare,
  Clock,
  Code,
  Code2,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Sigma,
  Sparkles,
  Strikethrough,
  Table2,
} from 'lucide-react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import type { Scheme } from './appearance';
import {
  fields,
  IMAGE,
  markdownComponents,
  noteSyntax,
  readingStats,
  type Heading,
} from './Reader';
import {
  applyInlineWrap,
  classifyBlock,
  extractHeadingsFromBlocks,
  filterSlashCommands,
  handleStructuralEnter,
  needsInlineLivePreview,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  splitFrontmatter,
  toggleTaskCheckboxInBlock,
  type MarkdownBlock,
  type SlashCommand,
} from './markdown-blocks';

type LiveMarkdownEditorProps = {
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

type CaretPlacement = {
  blockIndex: number;
  start: number;
  end: number;
};

const REMARK_PLUGINS = [remarkGfm, remarkMath, noteSyntax];
const REHYPE_PLUGINS: [typeof rehypeHighlight, { plainText: string[] }][] = [
  [rehypeHighlight, { plainText: ['mermaid', 'math'] }],
];

function isCursorOnFirstLine(value: string, selectionStart: number): boolean {
  return !value.slice(0, selectionStart).includes('\n');
}

function isCursorOnLastLine(value: string, selectionEnd: number): boolean {
  return !value.slice(selectionEnd).includes('\n');
}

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
  const { frontmatterRaw, body, eol } = useMemo(() => splitFrontmatter(text), [text]);
  const { properties, tags } = useMemo(() => fields(text), [text]);
  const stats = useMemo(() => readingStats(body), [body]);
  const category = useMemo(() => {
    const parts = from.split('/').slice(0, -1);
    return parts.length ? parts.join(' / ') : '';
  }, [from]);

  const blocks = useMemo(() => parseMarkdownBlocks(body), [body]);
  const headings = useMemo(() => extractHeadingsFromBlocks(blocks), [blocks]);

  const [activeIndex, setActiveIndex] = useState<number | null>(() => (
    autoFocusEmpty || !body.trim() ? 0 : null
  ));
  const [editingFrontmatter, setEditingFrontmatter] = useState(false);
  const [slashState, setSlashState] = useState<{ blockIndex: number; query: string; selected: number } | null>(null);

  const pendingCaretRef = useRef<CaretPlacement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const historyRef = useRef<{ undo: string[]; redo: string[] }>({ undo: [], redo: [] });
  const lastTextRef = useRef(text);
  lastTextRef.current = text;

  // Reset undo stack and active block when switching note path
  useEffect(() => {
    historyRef.current = { undo: [], redo: [] };
    setSlashState(null);
    setEditingFrontmatter(false);
    setActiveIndex(autoFocusEmpty || !body.trim() ? 0 : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from]);

  // Keep outline headings continuously synchronized
  useEffect(() => {
    onHeadings(headings.map(({ id, text: headingText, level }) => ({ id, text: headingText, level })));
  }, [headings, onHeadings]);

  // Clamp activeIndex if external edit shrank the block list
  useEffect(() => {
    if (activeIndex !== null && activeIndex >= blocks.length) {
      setActiveIndex(Math.max(0, blocks.length - 1));
    }
  }, [activeIndex, blocks.length]);

  const headingByBlock = useMemo(() => {
    const map = new Map<number, string>();
    for (const h of headings) map.set(h.blockIndex, h.id);
    return map;
  }, [headings]);

  const commitText = useCallback((nextText: string, recordUndo = true) => {
    if (nextText === lastTextRef.current) return;
    if (recordUndo) {
      const undo = historyRef.current.undo;
      undo.push(lastTextRef.current);
      if (undo.length > 80) undo.shift();
      historyRef.current.redo = [];
    }
    onChange(nextText);
  }, [onChange]);

  const commitBlocks = useCallback((nextBlocks: MarkdownBlock[], nextCaret?: CaretPlacement | null) => {
    const safeBlocks = nextBlocks.length > 0
      ? nextBlocks
      : [{ id: 'b-0', kind: 'empty' as const, text: '', separatorBefore: '' }];
    if (nextCaret) {
      pendingCaretRef.current = nextCaret;
      setActiveIndex(nextCaret.blockIndex);
    }
    const serialized = serializeMarkdownBlocks(safeBlocks, frontmatterRaw, eol);
    commitText(serialized, true);
  }, [commitText, eol, frontmatterRaw]);

  // Auto-size active block textarea & restore caret cleanly without layout jitter
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = Math.max(28, el.scrollHeight) + 'px';
  }, []);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || activeIndex === null) return;
    syncTextareaHeight();
    const pending = pendingCaretRef.current;
    if (pending && pending.blockIndex === activeIndex) {
      pendingCaretRef.current = null;
      el.focus({ preventScroll: true });
      const clampedStart = Math.max(0, Math.min(el.value.length, pending.start));
      const clampedEnd = Math.max(clampedStart, Math.min(el.value.length, pending.end));
      el.setSelectionRange(clampedStart, clampedEnd);
    }
  }, [activeIndex, blocks, syncTextareaHeight]);

  const focusBlock = useCallback((index: number, placement: 'start' | 'end' | number = 'end') => {
    if (readOnly) return;
    const clamped = Math.max(0, Math.min(blocks.length - 1, index));
    const targetText = blocks[clamped]?.text ?? '';
    const offset = placement === 'start'
      ? 0
      : placement === 'end'
        ? targetText.length
        : Math.max(0, Math.min(targetText.length, placement));
    pendingCaretRef.current = { blockIndex: clamped, start: offset, end: offset };
    setActiveIndex(clamped);
    setSlashState(null);
  }, [blocks, readOnly]);

  const updateBlockText = useCallback((index: number, nextValue: string) => {
    const updated = blocks.map((block, idx) => (
      idx === index
        ? { ...block, text: nextValue, ...classifyBlock(nextValue) }
        : block
    ));
    commitBlocks(updated);

    // Detect Notion-style `/` slash command on an empty/slash-only line
    const slashMatch = nextValue.match(/^\/([^\s\n]*)$/);
    if (slashMatch) {
      setSlashState({ blockIndex: index, query: slashMatch[1], selected: 0 });
    } else {
      setSlashState(null);
    }
  }, [blocks, commitBlocks]);

  const slashMatches = useMemo(
    () => (slashState ? filterSlashCommands(slashState.query) : []),
    [slashState],
  );

  const applySlashCommand = useCallback((cmd: SlashCommand, blockIndex: number) => {
    const cursor = cmd.cursorOffset ?? cmd.template.length;
    const updated = blocks.map((block, idx) => (
      idx === blockIndex
        ? { ...block, text: cmd.template, ...classifyBlock(cmd.template) }
        : block
    ));
    setSlashState(null);
    commitBlocks(updated, { blockIndex, start: cursor, end: cursor });
  }, [blocks, commitBlocks]);

  const splitBlockAt = useCallback((blockIndex: number, before: string, after: string) => {
    const current = blocks[blockIndex];
    const nextBlocks = [...blocks];
    nextBlocks.splice(
      blockIndex,
      1,
      { ...current, text: before, ...classifyBlock(before) },
      {
        id: `b-${blockIndex + 1}-new`,
        text: after,
        separatorBefore: '\n\n',
        ...classifyBlock(after),
      },
    );
    setSlashState(null);
    commitBlocks(nextBlocks, { blockIndex: blockIndex + 1, start: 0, end: 0 });
  }, [blocks, commitBlocks]);

  const mergeWithPreviousBlock = useCallback((blockIndex: number) => {
    if (blockIndex <= 0) return;
    const prev = blocks[blockIndex - 1];
    const curr = blocks[blockIndex];
    const joiner = prev.text && curr.text && (prev.kind === 'code' || prev.kind === 'list' || prev.kind === 'blockquote')
      ? '\n'
      : '';
    const mergedText = prev.text + joiner + curr.text;
    const caretOffset = prev.text.length + joiner.length;
    const nextBlocks = [...blocks];
    nextBlocks.splice(blockIndex - 1, 2, {
      ...prev,
      text: mergedText,
      ...classifyBlock(mergedText),
    });
    setSlashState(null);
    commitBlocks(nextBlocks, { blockIndex: blockIndex - 1, start: caretOffset, end: caretOffset });
  }, [blocks, commitBlocks]);

  const applyFormatToActive = useCallback((kind:
    | 'h1' | 'h2' | 'h3' | 'bold' | 'italic' | 'strike' | 'inline-code' | 'link'
    | 'ul' | 'ol' | 'todo' | 'quote' | 'code' | 'table' | 'mermaid' | 'math' | 'hr',
  ) => {
    if (readOnly) return;

    // Ensure there is an active block to format
    let targetIndex = activeIndex;
    let workingBlocks = blocks;
    if (targetIndex === null) {
      const last = blocks[blocks.length - 1];
      if (last && last.text.trim() === '') {
        targetIndex = blocks.length - 1;
      } else {
        targetIndex = blocks.length;
        workingBlocks = [
          ...blocks,
          { id: `b-${blocks.length}-ins`, kind: 'empty', text: '', separatorBefore: '\n\n' },
        ];
      }
    }

    const block = workingBlocks[targetIndex];
    const el = activeIndex === targetIndex ? textareaRef.current : null;
    const selStart = el ? el.selectionStart : block.text.length;
    const selEnd = el ? el.selectionEnd : block.text.length;

    const inlineMap: Record<string, [string, string, string]> = {
      bold: ['**', '**', '加粗文字'],
      italic: ['*', '*', '斜体文字'],
      strike: ['~~', '~~', '删除线'],
      'inline-code': ['`', '`', 'code'],
      link: ['[', '](https://)', '链接文字'],
    };

    if (kind in inlineMap) {
      const [before, after, placeholder] = inlineMap[kind];
      const wrapped = applyInlineWrap(block.text, selStart, selEnd, before, after, placeholder);
      const next = workingBlocks.map((b, i) => (
        i === targetIndex ? { ...b, text: wrapped.text, ...classifyBlock(wrapped.text) } : b
      ));
      commitBlocks(next, { blockIndex: targetIndex, start: wrapped.start, end: wrapped.end });
      return;
    }

    const prefixMap: Record<string, string> = {
      h1: '# ',
      h2: '## ',
      h3: '### ',
      ul: '- ',
      ol: '1. ',
      todo: '- [ ] ',
      quote: '> ',
    };

    if (kind in prefixMap) {
      const prefix = prefixMap[kind];
      const stripped = block.text.replace(/^(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+|>[ \t]?)/, '');
      const nextValue = block.text.startsWith(prefix) ? stripped : prefix + stripped;
      const next = workingBlocks.map((b, i) => (
        i === targetIndex ? { ...b, text: nextValue, ...classifyBlock(nextValue) } : b
      ));
      commitBlocks(next, { blockIndex: targetIndex, start: nextValue.length, end: nextValue.length });
      return;
    }

    const templateCmd = filterSlashCommands(kind).find((c) => c.id === kind);
    if (templateCmd) {
      if (block.text.trim() === '') {
        const cursor = templateCmd.cursorOffset ?? templateCmd.template.length;
        const next = workingBlocks.map((b, i) => (
          i === targetIndex ? { ...b, text: templateCmd.template, ...classifyBlock(templateCmd.template) } : b
        ));
        commitBlocks(next, { blockIndex: targetIndex, start: cursor, end: cursor });
      } else {
        const insertIndex = targetIndex + 1;
        const cursor = templateCmd.cursorOffset ?? templateCmd.template.length;
        const next = [...workingBlocks];
        next.splice(insertIndex, 0, {
          id: `b-${insertIndex}-tpl`,
          text: templateCmd.template,
          separatorBefore: '\n\n',
          ...classifyBlock(templateCmd.template),
        });
        commitBlocks(next, { blockIndex: insertIndex, start: cursor, end: cursor });
      }
    }
  }, [activeIndex, blocks, commitBlocks, readOnly]);

  const handleBlockKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>, blockIndex: number) => {
    const el = event.currentTarget;
    const block = blocks[blockIndex];
    const value = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;

    // 1. Slash command popup navigation
    if (slashState && slashState.blockIndex === blockIndex && slashMatches.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashState((cur) => cur && { ...cur, selected: (cur.selected + 1) % slashMatches.length });
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashState((cur) => cur && { ...cur, selected: (cur.selected - 1 + slashMatches.length) % slashMatches.length });
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const chosen = slashMatches[slashState.selected] ?? slashMatches[0];
        if (chosen) applySlashCommand(chosen, blockIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashState(null);
        return;
      }
    }

    // 2. Document-level Undo / Redo & Inline Formatting Shortcuts
    if ((event.metaKey || event.ctrlKey) && !event.isComposing) {
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          const next = historyRef.current.redo.pop();
          if (next !== undefined) {
            historyRef.current.undo.push(lastTextRef.current);
            onChange(next);
          }
        } else {
          const prev = historyRef.current.undo.pop();
          if (prev !== undefined) {
            historyRef.current.redo.push(lastTextRef.current);
            onChange(prev);
          }
        }
        return;
      }
      if (key === 'b') { event.preventDefault(); applyFormatToActive('bold'); return; }
      if (key === 'i') { event.preventDefault(); applyFormatToActive('italic'); return; }
      if (key === 'e') { event.preventDefault(); applyFormatToActive('inline-code'); return; }
      if (key === 'x' && event.shiftKey) { event.preventDefault(); applyFormatToActive('strike'); return; }
      if (key === 'k' && event.shiftKey) { event.preventDefault(); applyFormatToActive('link'); return; }
    }

    if (event.isComposing) return;

    // 3. Escape finishes editing the active block so it immediately renders cleanly
    if (event.key === 'Escape') {
      event.preventDefault();
      setSlashState(null);
      setActiveIndex(null);
      onBlur?.();
      return;
    }

    // 4. Tab / Shift+Tab for indentation inside lists & code fences
    if (event.key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) {
        const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        if (value.slice(lineStart, lineStart + 2) === '  ') {
          const next = value.slice(0, lineStart) + value.slice(lineStart + 2);
          updateBlockText(blockIndex, next);
          pendingCaretRef.current = {
            blockIndex,
            start: Math.max(lineStart, start - 2),
            end: Math.max(lineStart, end - 2),
          };
        }
      } else {
        const next = value.slice(0, start) + '  ' + value.slice(end);
        updateBlockText(blockIndex, next);
        pendingCaretRef.current = { blockIndex, start: start + 2, end: start + 2 };
      }
      return;
    }

    // 5. Enter: smart Typora-style live rendering transitions
    if (event.key === 'Enter' && !event.shiftKey) {
      // Inside a fenced code block or math block: normal newline, unless Ctrl/Cmd+Enter exits
      if (block.kind === 'code' || block.kind === 'math') {
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          splitBlockAt(blockIndex, value, '');
        }
        return;
      }

      // Auto-complete opening fence (e.g. ```ts + Enter -> ```ts\n\n```)
      const openFence = value.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)$/);
      if (openFence && start === value.length && !value.includes('\n')) {
        event.preventDefault();
        const fence = openFence[1];
        const nextValue = `${value}\n\n${fence}`;
        const caret = value.length + 1;
        const updated = blocks.map((b, idx) => (
          idx === blockIndex ? { ...b, text: nextValue, ...classifyBlock(nextValue) } : b
        ));
        commitBlocks(updated, { blockIndex, start: caret, end: caret });
        return;
      }

      // Heading or HR: pressing Enter splits immediately so the heading renders right above!
      if (block.kind === 'heading' || block.kind === 'hr') {
        event.preventDefault();
        const before = value.slice(0, start);
        const after = value.slice(end);
        splitBlockAt(blockIndex, before, after);
        return;
      }

      // List or Blockquote: continue marker or exit cleanly on empty item
      if (block.kind === 'list' || block.kind === 'blockquote') {
        const result = handleStructuralEnter(value, start);
        if (result.handled) {
          event.preventDefault();
          if (result.action === 'continue') {
            const updated = blocks.map((b, idx) => (
              idx === blockIndex ? { ...b, text: result.text, ...classifyBlock(result.text) } : b
            ));
            commitBlocks(updated, { blockIndex, start: result.cursor, end: result.cursor });
          } else {
            splitBlockAt(blockIndex, result.before, result.after);
          }
          return;
        }
      }

      // Paragraph: pressing Enter at end of a paragraph starts a new block right away
      // (Shift+Enter inserts a soft newline inside the same paragraph, just like Notion/Typora!)
      if (block.kind === 'paragraph' || block.kind === 'empty') {
        event.preventDefault();
        const before = value.slice(0, start);
        const after = value.slice(end);
        splitBlockAt(blockIndex, before, after);
        return;
      }
    }

    // 6. Backspace at position 0 merges seamlessly with the previous block
    if (event.key === 'Backspace' && start === 0 && end === 0 && blockIndex > 0) {
      event.preventDefault();
      if (value === '') {
        // Delete empty block and focus end of previous block
        const prevLen = blocks[blockIndex - 1]?.text.length ?? 0;
        const next = blocks.filter((_, idx) => idx !== blockIndex);
        commitBlocks(next, { blockIndex: blockIndex - 1, start: prevLen, end: prevLen });
      } else {
        mergeWithPreviousBlock(blockIndex);
      }
      return;
    }

    // 7. ArrowUp / ArrowDown across block boundaries
    if (event.key === 'ArrowUp' && start === end && isCursorOnFirstLine(value, start) && blockIndex > 0) {
      event.preventDefault();
      focusBlock(blockIndex - 1, 'end');
      return;
    }
    if (event.key === 'ArrowDown' && start === end && isCursorOnLastLine(value, end) && blockIndex < blocks.length - 1) {
      event.preventDefault();
      focusBlock(blockIndex + 1, 'start');
    }
  }, [
    applyFormatToActive,
    applySlashCommand,
    blocks,
    commitBlocks,
    focusBlock,
    mergeWithPreviousBlock,
    onBlur,
    onChange,
    slashMatches,
    slashState,
    splitBlockAt,
    updateBlockText,
  ]);

  const handleCanvasTailClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (readOnly || event.target !== event.currentTarget) return;
    const last = blocks[blocks.length - 1];
    if (last && last.text.trim() === '') {
      focusBlock(blocks.length - 1, 'end');
      return;
    }
    const nextIndex = blocks.length;
    const nextBlocks: MarkdownBlock[] = [
      ...blocks,
      { id: `b-${nextIndex}-tail`, kind: 'empty', text: '', separatorBefore: '\n\n' },
    ];
    commitBlocks(nextBlocks, { blockIndex: nextIndex, start: 0, end: 0 });
  }, [blocks, commitBlocks, focusBlock, readOnly]);

  const handleToggleCheckbox = useCallback((blockIndex: number, checkboxIndex: number) => {
    if (readOnly) return;
    const block = blocks[blockIndex];
    if (!block) return;
    const nextValue = toggleTaskCheckboxInBlock(block.text, checkboxIndex);
    if (nextValue === block.text) return;
    const nextBlocks = blocks.map((b, i) => (
      i === blockIndex ? { ...b, text: nextValue, ...classifyBlock(nextValue) } : b
    ));
    commitBlocks(nextBlocks);
  }, [blocks, commitBlocks, readOnly]);

  return (
    <div className="live-editor-shell">
      {/* Compact Sticky Formatting Ribbon */}
      {!readOnly && (
        <div
          className="live-format-bar"
          role="toolbar"
          aria-label="实时排版工具栏"
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="live-format-group">
            <button type="button" title="一级标题 (#)" aria-label="一级标题" onClick={() => applyFormatToActive('h1')}><Heading1 size={14} /></button>
            <button type="button" title="二级标题 (##)" aria-label="二级标题" onClick={() => applyFormatToActive('h2')}><Heading2 size={14} /></button>
            <button type="button" title="三级标题 (###)" aria-label="三级标题" onClick={() => applyFormatToActive('h3')}><Heading3 size={14} /></button>
          </div>
          <span className="live-format-sep" aria-hidden="true" />
          <div className="live-format-group">
            <button type="button" title="加粗 (⌘B)" aria-label="加粗" onClick={() => applyFormatToActive('bold')}><Bold size={14} /></button>
            <button type="button" title="斜体 (⌘I)" aria-label="斜体" onClick={() => applyFormatToActive('italic')}><Italic size={14} /></button>
            <button type="button" title="删除线 (⌘⇧X)" aria-label="删除线" onClick={() => applyFormatToActive('strike')}><Strikethrough size={14} /></button>
            <button type="button" title="行内代码 (⌘E)" aria-label="行内代码" onClick={() => applyFormatToActive('inline-code')}><Code size={14} /></button>
            <button type="button" title="插入链接" aria-label="插入链接" onClick={() => applyFormatToActive('link')}><Link2 size={14} /></button>
          </div>
          <span className="live-format-sep" aria-hidden="true" />
          <div className="live-format-group">
            <button type="button" title="无序列表" aria-label="无序列表" onClick={() => applyFormatToActive('ul')}><List size={14} /></button>
            <button type="button" title="有序列表" aria-label="有序列表" onClick={() => applyFormatToActive('ol')}><ListOrdered size={14} /></button>
            <button type="button" title="待办清单" aria-label="待办清单" onClick={() => applyFormatToActive('todo')}><CheckSquare size={14} /></button>
            <button type="button" title="引用" aria-label="引用" onClick={() => applyFormatToActive('quote')}><Quote size={14} /></button>
          </div>
          <span className="live-format-sep" aria-hidden="true" />
          <div className="live-format-group">
            <button type="button" title="代码块" aria-label="代码块" onClick={() => applyFormatToActive('code')}><Code2 size={14} /></button>
            <button type="button" title="表格" aria-label="表格" onClick={() => applyFormatToActive('table')}><Table2 size={14} /></button>
            <button type="button" title="Mermaid 图表" aria-label="Mermaid 图表" onClick={() => applyFormatToActive('mermaid')}><GitBranch size={14} /></button>
            <button type="button" title="数学公式" aria-label="数学公式" onClick={() => applyFormatToActive('math')}><Sigma size={14} /></button>
            <button type="button" title="分割线" aria-label="分割线" onClick={() => applyFormatToActive('hr')}><Minus size={14} /></button>
          </div>
          <span className="live-format-hint">
            <Sparkles size={12} aria-hidden="true" />
            <span>输入 <kbd>/</kbd> 快捷插块 · 点击任意段落即刻编辑</span>
          </span>
        </div>
      )}

      <article className="markdown-note live-markdown-note">
        {(category || stats.total > 0 || tags.length > 0) && (
          <div className="note-meta-bar">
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
          </div>
        )}

        {frontmatterRaw && (
          <details className="note-properties live-frontmatter" open={editingFrontmatter}>
            <summary
              onClick={(event) => {
                event.preventDefault();
                setEditingFrontmatter((v) => !v);
              }}
            >
              <Braces size="calc(var(--icon-xs) + 1px)" />
              <span>笔记属性 (YAML)</span>
              {properties.length > 0 && <span className="properties-count">{properties.length}</span>}
            </summary>
            {editingFrontmatter && (
              <textarea
                className="live-frontmatter-input"
                aria-label="编辑 YAML 属性"
                spellCheck={false}
                readOnly={readOnly}
                value={frontmatterRaw}
                onBlur={() => onBlur?.()}
                onChange={(event) => {
                  const nextFm = event.target.value;
                  const rebuilt = serializeMarkdownBlocks(blocks, nextFm, eol);
                  commitText(rebuilt, true);
                }}
              />
            )}
          </details>
        )}

        <div className="live-blocks-list">
          {blocks.map((block, index) => {
            const isActive = activeIndex === index && !readOnly;
            const headingId = headingByBlock.get(index);
            const showPreviewUnder = isActive && needsInlineLivePreview(block);

            if (isActive) {
              return (
                <div
                  key={`block-${index}`}
                  id={headingId}
                  className={`live-block is-active is-kind-${block.kind}${block.level ? ` is-h${block.level}` : ''}`}
                >
                  <textarea
                    ref={textareaRef}
                    className={`live-block-input is-kind-${block.kind}${block.level ? ` is-h${block.level}` : ''}`}
                    aria-label={`编辑第 ${index + 1} 块 Markdown`}
                    placeholder={index === 0 && blocks.length === 1 ? '开始写作，或输入 / 插入标题、代码块、表格、Mermaid 图表…' : '输入正文，或键入 / 打开快捷菜单…'}
                    spellCheck={false}
                    rows={1}
                    value={block.text}
                    onChange={(event) => {
                      updateBlockText(index, event.target.value);
                      syncTextareaHeight();
                    }}
                    onKeyDown={(event) => handleBlockKeyDown(event, index)}
                    onBlur={(event) => {
                      // Keep active when clicking formatting ribbon or slash menu
                      const related = event.relatedTarget as HTMLElement | null;
                      if (related?.closest('.live-format-bar, .live-slash-menu')) return;
                      setSlashState(null);
                      onBlur?.();
                    }}
                  />

                  {slashState && slashState.blockIndex === index && slashMatches.length > 0 && (
                    <div
                      className="live-slash-menu"
                      role="listbox"
                      aria-label="插入 Markdown 块"
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      {slashMatches.map((cmd, cmdIdx) => (
                        <button
                          key={cmd.id}
                          type="button"
                          role="option"
                          aria-selected={cmdIdx === slashState.selected}
                          className={`live-slash-item${cmdIdx === slashState.selected ? ' is-selected' : ''}`}
                          onMouseEnter={() => setSlashState((cur) => cur && { ...cur, selected: cmdIdx })}
                          onClick={() => applySlashCommand(cmd, index)}
                        >
                          <span className="live-slash-label">{cmd.label}</span>
                          <span className="live-slash-hint">{cmd.hint}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {showPreviewUnder && (
                    <div className="live-inline-preview" aria-label="当前块实时渲染预览">
                      <span className="live-inline-preview-tag">实时渲染</span>
                      <div className="live-inline-preview-body">
                        <Markdown
                          skipHtml
                          remarkPlugins={REMARK_PLUGINS}
                          rehypePlugins={REHYPE_PLUGINS}
                          urlTransform={(value) => (value.startsWith('notes-wiki:') || IMAGE.test(value) ? value : defaultUrlTransform(value))}
                          components={markdownComponents({ from, library, scheme, onLink })}
                        >
                          {block.text}
                        </Markdown>
                      </div>
                    </div>
                  )}
                </div>
              );
            }

            if (block.kind === 'empty') {
              return (
                <div
                  key={`block-${index}`}
                  className="live-block is-empty"
                  role="button"
                  tabIndex={readOnly ? -1 : 0}
                  aria-label="点击开始输入"
                  onClick={() => focusBlock(index, 'end')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      focusBlock(index, 'end');
                    }
                  }}
                >
                  {blocks.length === 1 && !readOnly && (
                    <span className="live-empty-placeholder">点击这里开始边写边渲染，支持 Markdown 实时排版与 / 快捷命令…</span>
                  )}
                </div>
              );
            }

            const components = markdownComponents({
              from,
              library,
              scheme,
              onLink,
              onToggleTask: readOnly ? undefined : (checkboxIdx) => handleToggleCheckbox(index, checkboxIdx),
            });

            return (
              <div
                key={`block-${index}`}
                id={headingId}
                className={`live-block is-rendered is-kind-${block.kind}`}
                onClick={(event) => {
                  if (readOnly) return;
                  const target = event.target as HTMLElement | null;
                  if (target?.closest('a, button, input, summary')) return;
                  // Let user highlight/copy text without forcing edit mode
                  const sel = window.getSelection();
                  if (sel && sel.toString().length > 0) return;
                  focusBlock(index, 'end');
                }}
              >
                <Markdown
                  skipHtml
                  remarkPlugins={REMARK_PLUGINS}
                  rehypePlugins={REHYPE_PLUGINS}
                  urlTransform={(value) => (value.startsWith('notes-wiki:') || IMAGE.test(value) ? value : defaultUrlTransform(value))}
                  components={components}
                >
                  {block.text}
                </Markdown>
              </div>
            );
          })}
        </div>

        {/* Click below the last block to continue writing seamlessly */}
        {!readOnly && (
          <div
            className="live-canvas-tail"
            aria-hidden="true"
            onClick={handleCanvasTailClick}
          />
        )}
      </article>
    </div>
  );
}
