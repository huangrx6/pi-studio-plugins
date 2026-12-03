/**
 * Lossless block-level Markdown parser, serializer, and Typora-style editing
 * helpers for the Pi Studio Knowledge Base Live Preview editor.
 *
 * Pure module (zero DOM dependencies) so every parsing, round-trip, task
 * toggle, list continuation, and inline wrap rule is directly unit-tested.
 */

export type BlockKind =
  | 'heading'
  | 'code'
  | 'math'
  | 'blockquote'
  | 'list'
  | 'table'
  | 'hr'
  | 'paragraph'
  | 'empty';

export type MarkdownBlock = {
  id: string;
  kind: BlockKind;
  text: string;
  separatorBefore: string;
  level?: number;
  language?: string;
};

export type SplitFrontmatterResult = {
  frontmatterRaw: string;
  body: string;
  eol: '\n' | '\r\n';
};

export type LiveHeading = {
  id: string;
  text: string;
  level: number;
  blockIndex: number;
};

export type SlashCommand = {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
  template: string;
  cursorOffset?: number;
};

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: 'h1', label: '一级标题', hint: '# 标题', keywords: ['h1', 'heading', 'biaoti', '标题', '#'], template: '# ' },
  { id: 'h2', label: '二级标题', hint: '## 小节', keywords: ['h2', 'heading', 'xiaojie', '标题', '##'], template: '## ' },
  { id: 'h3', label: '三级标题', hint: '### 子标题', keywords: ['h3', 'heading', '标题', '###'], template: '### ' },
  { id: 'todo', label: '待办清单', hint: '- [ ] 任务', keywords: ['todo', 'task', 'check', 'daiban', '待办', '任务'], template: '- [ ] ' },
  { id: 'ul', label: '无序列表', hint: '- 列表项', keywords: ['ul', 'list', 'bullet', 'liebiao', '列表'], template: '- ' },
  { id: 'ol', label: '有序列表', hint: '1. 列表项', keywords: ['ol', 'number', 'ordered', '列表', '序号'], template: '1. ' },
  { id: 'quote', label: '引用块', hint: '> 引用正文', keywords: ['quote', 'blockquote', 'yinyong', '引用'], template: '> ' },
  { id: 'callout', label: '提示卡片', hint: '> [!NOTE]', keywords: ['callout', 'note', 'tip', 'tishi', '提示', '卡片'], template: '> [!NOTE]\n> ' },
  {
    id: 'code',
    label: '代码块',
    hint: '```lang',
    keywords: ['code', 'fence', 'daima', '代码'],
    template: '```ts\n\n```',
    cursorOffset: 6,
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图表',
    hint: '流程图 / 时序图',
    keywords: ['mermaid', 'diagram', 'chart', 'flow', '流程图', '图表'],
    template: '```mermaid\nflowchart LR\n  A[开始] --> B[完成]\n```',
    cursorOffset: 24,
  },
  {
    id: 'table',
    label: '表格',
    hint: '三列 Markdown 表',
    keywords: ['table', 'grid', 'biaoge', '表格'],
    template: '| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |',
    cursorOffset: 2,
  },
  {
    id: 'math',
    label: '数学公式',
    hint: '$$ LaTeX $$',
    keywords: ['math', 'latex', 'katex', 'formula', '公式', '数学'],
    template: '$$\nE = mc^2\n$$',
    cursorOffset: 3,
  },
  { id: 'hr', label: '分割线', hint: '---', keywords: ['hr', 'divider', 'line', '分割线'], template: '---' },
];

const FRONTMATTER_RE = /^(\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$))/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/;
const HR_RE = /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(\[[ xX]\][ \t]+)?/;
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;

export function splitFrontmatter(text: string): SplitFrontmatterResult {
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n';
  const normalized = eol === '\r\n' ? text.replace(/\r\n/g, '\n') : text;
  const match = normalized.match(FRONTMATTER_RE);
  if (!match || match[1].length > 16_000) {
    return { frontmatterRaw: '', body: normalized, eol };
  }
  return {
    frontmatterRaw: match[1],
    body: normalized.slice(match[1].length),
    eol,
  };
}

export function classifyBlock(text: string): { kind: BlockKind; level?: number; language?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'empty' };

  const firstLine = text.split('\n')[0] ?? '';
  const fence = firstLine.match(FENCE_OPEN_RE);
  if (fence) {
    const language = fence[2].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    return { kind: 'code', language };
  }
  if (/^[ \t]{0,3}\$\$/.test(firstLine)) {
    return { kind: 'math' };
  }
  const heading = firstLine.match(HEADING_RE);
  if (heading && !text.includes('\n')) {
    return { kind: 'heading', level: heading[1].length };
  }
  if (HR_RE.test(trimmed) && !trimmed.includes('\n')) {
    return { kind: 'hr' };
  }
  if (/^[ \t]{0,3}>/.test(firstLine)) {
    return { kind: 'blockquote' };
  }
  if (LIST_ITEM_RE.test(firstLine)) {
    return { kind: 'list' };
  }
  const lines = text.split('\n');
  if (lines.length >= 2 && lines[0].includes('|') && TABLE_SEP_RE.test(lines[1])) {
    return { kind: 'table' };
  }
  return { kind: 'paragraph' };
}

/**
 * Parse a normalized (`\n`) Markdown body into contiguous blocks that
 * round-trip losslessly via `serializeMarkdownBlocks`.
 */
export function parseMarkdownBlocks(body: string): MarkdownBlock[] {
  if (!body) {
    return [{ id: 'b-0', kind: 'empty', text: '', separatorBefore: '' }];
  }

  const lines = body.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  let pendingSep = '';

  const pushBlock = (text: string) => {
    const meta = classifyBlock(text);
    blocks.push({
      id: `b-${blocks.length}`,
      text,
      separatorBefore: pendingSep,
      ...meta,
    });
    pendingSep = '';
  };

  while (i < lines.length) {
    // Collect blank lines between blocks
    if (lines[i].trim() === '') {
      const start = i;
      while (i < lines.length && lines[i].trim() === '') i += 1;
      const blankLines = lines.slice(start, i);
      if (blocks.length === 0) {
        pendingSep += blankLines.join('\n') + (i < lines.length ? '\n' : '');
      } else {
        // One '\n' terminates the previous block; each blank line adds '\n'
        pendingSep += '\n' + blankLines.join('\n') + (i < lines.length ? '\n' : '');
      }
      continue;
    }

    const line = lines[i];

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      const markerLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^[ \\t]{0,3}${markerChar}{${markerLen},}[ \\t]*$`);
      const start = i;
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) i += 1;
      if (i < lines.length) i += 1; // include closing fence
      pushBlock(lines.slice(start, i).join('\n'));
      continue;
    }

    // 2. Display math block ($$ ... $$)
    if (/^[ \t]{0,3}\$\$[ \t]*$/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && !/^[ \t]{0,3}\$\$[ \t]*$/.test(lines[i])) i += 1;
      if (i < lines.length) i += 1;
      pushBlock(lines.slice(start, i).join('\n'));
      continue;
    }

    // 3. ATX Heading (single line)
    if (HEADING_RE.test(line)) {
      pushBlock(line);
      i += 1;
      if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
      continue;
    }

    // 4. Horizontal rule (single line)
    if (HR_RE.test(line.trim())) {
      pushBlock(line);
      i += 1;
      if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
      continue;
    }

    // 5. Blockquote / Callout
    if (/^[ \t]{0,3}>/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].trim() !== '' && /^[ \t]{0,3}>/.test(lines[i])) {
        i += 1;
      }
      pushBlock(lines.slice(start, i).join('\n'));
      if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
      continue;
    }

    // 6. GFM Table (header + separator + rows)
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        i += 1;
      }
      pushBlock(lines.slice(start, i).join('\n'));
      if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
      continue;
    }

    // 7. List block (consecutive list items + indented continuations)
    if (LIST_ITEM_RE.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim() === '') break;
        if (
          LIST_ITEM_RE.test(cur)
          || /^[ \t]{2,}/.test(cur)
        ) {
          i += 1;
          continue;
        }
        break;
      }
      pushBlock(lines.slice(start, i).join('\n'));
      if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
      continue;
    }

    // 8. Paragraph (until blank line or start of structural block)
    const start = i;
    i += 1;
    while (i < lines.length) {
      const cur = lines[i];
      if (
        cur.trim() === ''
        || FENCE_OPEN_RE.test(cur)
        || /^[ \t]{0,3}\$\$[ \t]*$/.test(cur)
        || HEADING_RE.test(cur)
        || HR_RE.test(cur.trim())
        || /^[ \t]{0,3}>/.test(cur)
        || LIST_ITEM_RE.test(cur)
        || (cur.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break;
      }
      i += 1;
    }
    pushBlock(lines.slice(start, i).join('\n'));
    if (i < lines.length && lines[i].trim() !== '') pendingSep = '\n';
  }

  // Preserve trailing blank lines cleanly if document ended with blank lines
  if (pendingSep) {
    blocks.push({
      id: `b-${blocks.length}`,
      kind: 'empty',
      text: '',
      separatorBefore: pendingSep,
    });
  }

  return blocks.length > 0 ? blocks : [{ id: 'b-0', kind: 'empty', text: '', separatorBefore: '' }];
}

export function serializeMarkdownBlocks(
  blocks: readonly MarkdownBlock[],
  frontmatterRaw: string,
  eol: '\n' | '\r\n' = '\n',
): string {
  const body = blocks.map((block, index) => {
    const sep = index === 0 ? block.separatorBefore : (block.separatorBefore || '\n\n');
    return sep + block.text;
  }).join('');
  const full = frontmatterRaw + body;
  return eol === '\r\n' ? full.replace(/\r?\n/g, '\r\n') : full;
}

/** Extract outline headings matching Reader.tsx slug rules. */
export function extractHeadingsFromBlocks(blocks: readonly MarkdownBlock[]): LiveHeading[] {
  const used = new Set<string>();
  const headings: LiveHeading[] = [];
  blocks.forEach((block, blockIndex) => {
    if (block.kind !== 'heading') return;
    const match = block.text.match(/^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/);
    if (!match) return;
    const level = match[1].length;
    const rawTitle = match[2]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/[`*_~]/g, '')
      .trim();
    const title = rawTitle || '小节';
    const stem = title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'heading';
    const id = used.has(stem) ? `${stem}-${headings.length + 1}` : stem;
    used.add(id);
    headings.push({ id, text: title, level, blockIndex });
  });
  return headings;
}

/** Toggle the N-th GFM task list checkbox inside a block (`[ ]` <-> `[x]`). */
export function toggleTaskCheckboxInBlock(blockText: string, targetIndex: number): string {
  let seen = 0;
  return blockText.split('\n').map((line) => {
    const match = line.match(/^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+)/);
    if (!match) return line;
    if (seen === targetIndex) {
      seen += 1;
      const nextMark = match[2] === ' ' ? 'x' : ' ';
      return match[1] + nextMark + match[3] + line.slice(match[0].length);
    }
    seen += 1;
    return line;
  }).join('\n');
}

/** Smart inline wrap / unwrap helper (`**bold**`, `*italic*`, `` `code` ``, `[text](url)`). */
export function applyInlineWrap(
  text: string,
  start: number,
  end: number,
  before: string,
  after = before,
  placeholder = '',
): { text: string; start: number; end: number } {
  const selected = text.slice(start, end);
  // Unwrap if selection is already wrapped outside or inside
  if (
    start >= before.length
    && text.slice(start - before.length, start) === before
    && text.slice(end, end + after.length) === after
  ) {
    const next = text.slice(0, start - before.length) + selected + text.slice(end + after.length);
    return { text: next, start: start - before.length, end: end - before.length };
  }
  if (selected.startsWith(before) && selected.endsWith(after) && selected.length >= before.length + after.length) {
    const inner = selected.slice(before.length, selected.length - after.length);
    const next = text.slice(0, start) + inner + text.slice(end);
    return { text: next, start, end: start + inner.length };
  }

  const content = selected || placeholder;
  const next = text.slice(0, start) + before + content + after + text.slice(end);
  const nextStart = start + before.length;
  return {
    text: next,
    start: nextStart,
    end: nextStart + content.length,
  };
}

/**
 * Handle Enter inside a list or blockquote line:
 * - Returns `{ handled: true, action: 'continue', text, cursor }` to auto-insert the next list/quote prefix
 * - Returns `{ handled: true, action: 'exit', before, after }` when pressing Enter on an empty list marker
 * - Returns `{ handled: false }` for normal Enter behavior
 */
export function handleStructuralEnter(
  text: string,
  cursor: number,
):
  | { handled: false }
  | { handled: true; action: 'continue'; text: string; cursor: number }
  | { handled: true; action: 'exit'; before: string; after: string } {
  const lineStart = text.lastIndexOf('\n', Math.max(0, cursor - 1)) + 1;
  const lineEndIdx = text.indexOf('\n', cursor);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  const currentLine = text.slice(lineStart, lineEnd);

  // Check list item (bullet, ordered, or task)
  const listMatch = currentLine.match(/^([ \t]*)([-*+]|(\d+)([.)]))([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/);
  if (listMatch) {
    const [, indent, marker, numStr, numPunct, space, taskBox, rest] = listMatch;
    const prefixLen = indent.length + marker.length + space.length + (taskBox?.length ?? 0);
    // If cursor is on an empty list item, exit list cleanly
    if (rest.trim() === '' && cursor >= lineStart + prefixLen) {
      const before = text.slice(0, lineStart).replace(/\n$/, '');
      const after = text.slice(lineEnd).replace(/^\n/, '');
      return { handled: true, action: 'exit', before, after };
    }
    const nextMarker = numStr ? `${Number(numStr) + 1}${numPunct}` : marker;
    const nextTask = taskBox ? '[ ] ' : '';
    const insertion = `\n${indent}${nextMarker}${space}${nextTask}`;
    const nextText = text.slice(0, cursor) + insertion + text.slice(cursor);
    return {
      handled: true,
      action: 'continue',
      text: nextText,
      cursor: cursor + insertion.length,
    };
  }

  // Check blockquote
  const quoteMatch = currentLine.match(/^([ \t]{0,3}>[ \t]?)(.*)$/);
  if (quoteMatch) {
    const [, prefix, rest] = quoteMatch;
    if (rest.trim() === '' && cursor >= lineStart + prefix.length) {
      const before = text.slice(0, lineStart).replace(/\n$/, '');
      const after = text.slice(lineEnd).replace(/^\n/, '');
      return { handled: true, action: 'exit', before, after };
    }
    const insertion = `\n${prefix}`;
    const nextText = text.slice(0, cursor) + insertion + text.slice(cursor);
    return {
      handled: true,
      action: 'continue',
      text: nextText,
      cursor: cursor + insertion.length,
    };
  }

  return { handled: false };
}

/** Whether an active block benefits from showing a live inline visual preview beneath its editor. */
export function needsInlineLivePreview(block: MarkdownBlock): boolean {
  if (block.kind === 'math' || block.kind === 'table') return true;
  if (block.kind === 'code' && (block.language === 'mermaid' || block.language === 'math')) return true;
  if (block.kind === 'blockquote' && /^>[ \t]*\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]/i.test(block.text.trim())) {
    return true;
  }
  if (/\$[^$\n]+\$/.test(block.text) || /!\[[^\]]*\]\([^)]+\)/.test(block.text)) {
    return true;
  }
  return false;
}

export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SLASH_COMMANDS];
  return SLASH_COMMANDS.filter((cmd) => (
    cmd.label.toLowerCase().includes(q)
    || cmd.hint.toLowerCase().includes(q)
    || cmd.keywords.some((kw) => kw.toLowerCase().includes(q))
  ));
}
