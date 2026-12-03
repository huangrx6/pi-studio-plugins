import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openNotesStore } from '../packages/notes-library/extension/notes-store.mjs';
import {
  applyInlineWrap,
  extractHeadingsFromBlocks,
  filterSlashCommands,
  handleStructuralEnter,
  needsInlineLivePreview,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  splitFrontmatter,
  toggleTaskCheckboxInBlock,
} from '../src/notes-library-ui/markdown-blocks.ts';
import {
  buildScrollSyncAnchors,
  extractMarkdownHeadingLines,
  mapScrollPosition,
} from '../src/notes-library-ui/scroll-sync.ts';

test('frontmatter + complex markdown blocks round-trip losslessly (LF and CRLF)', () => {
  const sample = [
    '---',
    'title: 架构笔记',
    'tags: [pi-studio, notes]',
    '---',
    '',
    '# 一级标题',
    '',
    '普通段落包含 **加粗** 和 [[双向链接|展示名]]。',
    '',
    '- [ ] 任务一',
    '- [x] 任务二',
    '  - 子任务',
    '',
    '> [!NOTE]',
    '> 提示卡片内容',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```mermaid',
    'flowchart LR',
    '  A --> B',
    '```',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '---',
    '',
    '结尾段落',
  ].join('\n');

  for (const input of [sample, sample.replace(/\n/g, '\r\n')]) {
    const { frontmatterRaw, body, eol } = splitFrontmatter(input);
    const blocks = parseMarkdownBlocks(body);
    assert.deepEqual(
      blocks.map((b) => b.kind),
      ['heading', 'paragraph', 'list', 'blockquote', 'table', 'code', 'math', 'hr', 'paragraph'],
    );
    const rebuilt = serializeMarkdownBlocks(blocks, frontmatterRaw, eol);
    assert.equal(rebuilt, input);
  }
});

test('toggleTaskCheckboxInBlock flips only the targeted checkbox', () => {
  const block = '- [ ] 第一项\n- [x] 第二项\n- [ ] 第三项';
  const next = toggleTaskCheckboxInBlock(block, 2);
  assert.equal(next, '- [ ] 第一项\n- [x] 第二项\n- [x] 第三项');
  const back = toggleTaskCheckboxInBlock(next, 1);
  assert.equal(back, '- [ ] 第一项\n- [ ] 第二项\n- [x] 第三项');
});

test('applyInlineWrap wraps, inserts placeholder, and unwraps cleanly', () => {
  const wrapped = applyInlineWrap('hello world', 6, 11, '**');
  assert.equal(wrapped.text, 'hello **world**');
  assert.equal(wrapped.start, 8);
  assert.equal(wrapped.end, 13);

  const unwrapped = applyInlineWrap(wrapped.text, wrapped.start, wrapped.end, '**');
  assert.equal(unwrapped.text, 'hello world');
  assert.equal(unwrapped.start, 6);
  assert.equal(unwrapped.end, 11);

  const emptySel = applyInlineWrap('abc', 3, 3, '`', '`', 'code');
  assert.equal(emptySel.text, 'abc`code`');
  assert.equal(emptySel.text.slice(emptySel.start, emptySel.end), 'code');
});

test('handleStructuralEnter continues lists/quotes and exits on empty marker', () => {
  const todo = handleStructuralEnter('- [x] 完成调研', 10);
  assert.equal(todo.handled, true);
  assert.equal(todo.action, 'continue');
  assert.equal(todo.text, '- [x] 完成调研\n- [ ] ');

  const ordered = handleStructuralEnter('1. 第一步', 6);
  assert.equal(ordered.handled, true);
  assert.equal(ordered.action, 'continue');
  assert.equal(ordered.text, '1. 第一步\n2. ');

  const exit = handleStructuralEnter('- 第一项\n- ', 8);
  assert.equal(exit.handled, true);
  assert.equal(exit.action, 'exit');
  assert.equal(exit.before, '- 第一项');
  assert.equal(exit.after, '');
});

test('extractHeadingsFromBlocks generates unique slugs and detects live preview blocks', () => {
  const blocks = parseMarkdownBlocks('# 概览\n\n## [[文档|链接标题]]\n\n## 概览\n\n```mermaid\ngraph TD\nA-->B\n```');
  const headings = extractHeadingsFromBlocks(blocks);
  assert.deepEqual(
    headings.map((h) => ({ id: h.id, text: h.text, level: h.level })),
    [
      { id: '概览', text: '概览', level: 1 },
      { id: '链接标题', text: '链接标题', level: 2 },
      { id: '概览-3', text: '概览', level: 2 },
    ],
  );
  assert.equal(needsInlineLivePreview(blocks[0]), false);
  assert.equal(needsInlineLivePreview(blocks[3]), true);
  assert.ok(filterSlashCommands('mermaid').some((c) => c.id === 'mermaid'));
  assert.ok(filterSlashCommands('表格').some((c) => c.id === 'table'));
});

test('split scroll sync extracts heading lines outside frontmatter/code fences and maps bidirectionally', () => {
  const md = [
    '---',
    'title: 长文档',
    '---',
    '# 第一章',
    '正文',
    '```md',
    '# 代码块里的假标题',
    '```',
    '## 第二章',
    '内容',
    '## 第三章',
  ].join('\n');
  assert.deepEqual(extractMarkdownHeadingLines(md), [3, 8, 10]);

  const anchors = buildScrollSyncAnchors({
    editorMaxScroll: 1000,
    previewMaxScroll: 2400,
    editorScrollHeight: 1600,
    editorPaddingTop: 32,
    editorLineCount: 100,
    headingLines: [10, 50, 80],
    previewHeadingOffsets: [200, 1400, 2100],
  });
  assert.equal(anchors[0].editor, 0);
  assert.equal(anchors[0].preview, 0);
  assert.equal(anchors.at(-1).editor, 1000);
  assert.equal(anchors.at(-1).preview, 2400);

  // Monotonic mapping in both directions
  let prevPreview = -1;
  for (let pos = 0; pos <= 1000; pos += 50) {
    const mapped = mapScrollPosition(pos, anchors, 'editorToPreview');
    assert.ok(mapped >= prevPreview, `expected monotonic preview scroll at editor=${pos}`);
    prevPreview = mapped;
  }
  let prevEditor = -1;
  for (let pos = 0; pos <= 2400; pos += 120) {
    const mapped = mapScrollPosition(pos, anchors, 'previewToEditor');
    assert.ok(mapped >= prevEditor, `expected monotonic editor scroll at preview=${pos}`);
    prevEditor = mapped;
  }
  // Round-trip at an exact interior anchor point
  const mid = anchors[2];
  assert.ok(Math.abs(mapScrollPosition(mid.editor, anchors, 'editorToPreview') - mid.preview) < 1e-6);
  assert.ok(Math.abs(mapScrollPosition(mid.preview, anchors, 'previewToEditor') - mid.editor) < 1e-6);
});

test('notes store supports revealFile, openFile (file & folder), copyFullPath, and non-colliding duplicate', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-ctx-menu-'));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-ctx-data-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  await fs.mkdir(path.join(root, '01 Projects'), { recursive: true });
  const noteAbs = path.join(root, '01 Projects', '方案.md');
  await fs.writeFile(noteAbs, '# 方案正文\n', 'utf8');

  const store = await openNotesStore(dataDir);
  await store.bind(root);
  const libId = store.state().library.id;

  const revealed = [];
  await store.revealFile({ path: '01 Projects/方案.md', library: libId }, (target) => revealed.push(target));
  await store.revealFile({ path: '01 Projects', library: libId }, (target) => revealed.push(target));
  await store.revealFile({ path: '', library: libId }, (target) => revealed.push(target));
  const realRoot = await fs.realpath(root);
  assert.deepEqual(revealed, [
    path.join(realRoot, '01 Projects', '方案.md'),
    path.join(realRoot, '01 Projects'),
    realRoot,
  ]);

  const opened = [];
  await store.openFile({ path: '01 Projects/方案.md', library: libId }, async (target) => { opened.push(target); return ''; });
  await store.openFile({ path: '01 Projects', library: libId }, async (target) => { opened.push(target); return ''; });
  assert.deepEqual(opened, [
    path.join(realRoot, '01 Projects', '方案.md'),
    path.join(realRoot, '01 Projects'),
  ]);

  let copied = '';
  await store.copyFullPath({ path: '01 Projects/方案.md', library: libId }, (value) => { copied = value; });
  assert.equal(copied, path.join(realRoot, '01 Projects', '方案.md'));

  const copy1 = await store.duplicate({ path: '01 Projects/方案.md', library: libId });
  assert.equal(copy1.path, '01 Projects/方案 副本.md');
  assert.equal(await fs.readFile(path.join(root, '01 Projects', '方案 副本.md'), 'utf8'), '# 方案正文\n');

  const copy2 = await store.duplicate({ path: '01 Projects/方案.md', library: libId });
  assert.equal(copy2.path, '01 Projects/方案 副本 2.md');

  // Path traversal stays rejected
  await assert.rejects(
    store.revealFile({ path: '../outside.md', library: libId }, () => {}),
    /无效|库内/,
  );
});
