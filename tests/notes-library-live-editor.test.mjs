import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openNotesStore } from '../packages/notes-library/extension/notes-store.mjs';
import { splitFrontmatter } from '../src/notes-library-ui/frontmatter.ts';
import { mergeScroll, normalizeView, scrollKey } from '../src/notes-library-ui/viewState.ts';

test('normalizeView coerces malformed snapshots to defaults and mergeScroll keeps the 200 most-recent entries', () => {
  const defaults = { lastPath: '', tabs: [], pinnedTabs: [], mode: 'live', outline: false, outlineTab: 'outline', docPaper: 'white', sidebarOpen: true, expanded: null, scroll: {}, sidebarWidth: null };
  assert.deepEqual(normalizeView(undefined), defaults);
  assert.deepEqual(normalizeView('garbage'), defaults);
  assert.deepEqual(
    normalizeView({
      lastPath: 'a.md', tabs: ['a.md', 'b.md', 'a.md', 42], pinnedTabs: ['a.md', 'ghost.md'],
      mode: 'source', outline: true, outlineTab: 'backlinks', docPaper: 'warm', sidebarOpen: false, expanded: ['x', 'x', 3],
      scroll: { 'live:a.md': 50, bad: 'x', neg: -1 }, sidebarWidth: 300.4,
    }),
    { lastPath: 'a.md', tabs: ['a.md', 'b.md'], pinnedTabs: ['a.md'], mode: 'source', outline: true, outlineTab: 'backlinks', docPaper: 'warm', sidebarOpen: false, expanded: ['x'], scroll: { 'live:a.md': 50 }, sidebarWidth: 300 },
  );
  assert.equal(normalizeView({ docPaper: 'neon' }).docPaper, 'white');
  assert.equal(normalizeView({ mode: 'split', outlineTab: 'nope', sidebarWidth: Infinity }).mode, 'live');
  assert.equal(normalizeView({ mode: 'split', outlineTab: 'nope', sidebarWidth: Infinity }).outlineTab, 'outline');
  assert.equal(normalizeView({ sidebarWidth: Infinity }).sidebarWidth, null);
  assert.equal(scrollKey('live', '01 Projects/a.md'), 'live:01 Projects/a.md');

  let scroll = {};
  for (let i = 0; i < 200; i += 1) scroll = mergeScroll(scroll, { [`k${i}`]: i });
  assert.equal(Object.keys(scroll).length, 200);
  // Touching an existing entry moves it to the end; adding one more evicts the oldest.
  scroll = mergeScroll(scroll, { k199: 999, k200: 200, junk: NaN });
  assert.equal(Object.keys(scroll).length, 200);
  assert.equal(scroll.k0, undefined);
  assert.equal(scroll.k199, 999);
  assert.equal(scroll.k200, 200);
  assert.equal(scroll.junk, undefined);
});

test('view state persists to view.json, validates patches, prunes scroll entries, and resets path-bound fields on bind', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-view-'));
  const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-view2-'));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-view-data-'));
  t.after(async () => {
    for (const dir of [root, root2, dataDir]) await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, '01 Projects'), { recursive: true });
  await fs.writeFile(path.join(root, 'a.md'), '# a\n', 'utf8');
  await fs.writeFile(path.join(root, '01 Projects', 'b.md'), '# b\n', 'utf8');

  const store = await openNotesStore(dataDir);
  assert.deepEqual(store.readView(), {
    lastPath: '', tabs: [], pinnedTabs: [], mode: 'live', outline: false, outlineTab: 'outline', docPaper: 'white', sidebarOpen: true, expanded: null, scroll: {}, sidebarWidth: null,
  });
  await store.bind(root);

  const saved = await store.setView({
    lastPath: '01 Projects/b.md', tabs: ['a.md', '01 Projects/b.md'], pinnedTabs: ['a.md'],
    mode: 'source', outline: true, outlineTab: 'backlinks', docPaper: 'warm', sidebarOpen: false,
    expanded: ['01 Projects'], scroll: { 'live:a.md': 120 }, sidebarWidth: 300,
  });
  assert.equal(saved.lastPath, '01 Projects/b.md');
  assert.deepEqual(saved.tabs, ['a.md', '01 Projects/b.md']);
  assert.deepEqual(saved.pinnedTabs, ['a.md']);
  assert.equal(saved.mode, 'source');
  assert.equal(saved.outlineTab, 'backlinks');
  assert.equal(saved.docPaper, 'warm');
  assert.equal(saved.sidebarOpen, false);
  assert.deepEqual(saved.expanded, ['01 Projects']);
  assert.deepEqual(saved.scroll, { 'live:a.md': 120 });
  assert.equal(saved.sidebarWidth, 300);
  const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'view.json'), 'utf8'));
  assert.equal(persisted.version, 1);
  assert.equal(persisted.lastPath, '01 Projects/b.md');

  // Scroll patches merge into the existing map.
  const merged = await store.setView({ scroll: { 'source:01 Projects/b.md': 40 } });
  assert.deepEqual(merged.scroll, { 'live:a.md': 120, 'source:01 Projects/b.md': 40 });
  // Bulk insert keeps only the 200 most recent entries.
  const bulk = {};
  for (let i = 0; i < 250; i += 1) bulk[`live:${i}.md`] = i;
  const pruned = await store.setView({ scroll: bulk });
  assert.equal(Object.keys(pruned.scroll).length, 200);
  assert.equal(pruned.scroll['live:249.md'], 249);
  assert.equal(pruned.scroll['live:a.md'], undefined);
  // A no-op patch does not rewrite the file.
  const before = await fs.stat(path.join(dataDir, 'view.json'));
  await store.setView({ mode: 'source' });
  const after = await fs.stat(path.join(dataDir, 'view.json'));
  assert.equal(before.mtimeMs, after.mtimeMs);

  // Malformed patches are rejected without touching stored state.
  for (const [patch, pattern] of [
    [{ mode: 'split' }, /视图模式/],
    [{ outline: 'yes' }, /大纲开关/],
    [{ outlineTab: 'tags' }, /大纲标签/],
    [{ docPaper: 'purple' }, /纸张颜色/],
    [{ sidebarOpen: 'yes' }, /目录栏开关/],
    [{ expanded: '01 Projects' }, /展开目录/],
    [{ scroll: { 'live:a.md': -1 } }, /滚动位置/],
    [{ scroll: [] }, /滚动位置/],
    [{ sidebarWidth: 1 }, /目录宽度/],
    [{ lastPath: 'a\u0000b' }, /路径/],
    ['nope', /视图状态/],
  ]) {
    await assert.rejects(store.setView(patch), pattern);
  }
  assert.equal(store.readView().mode, 'source');

  // Re-opening the store restores the persisted state.
  const reopened = await openNotesStore(dataDir);
  assert.equal(reopened.readView().mode, 'source');
  assert.equal(reopened.readView().outlineTab, 'backlinks');
  assert.equal(reopened.readView().sidebarWidth, 300);

  // Switching libraries drops path-bound state but keeps layout preferences.
  await store.bind(root2);
  const rebound = store.readView();
  assert.equal(rebound.lastPath, '');
  assert.deepEqual(rebound.tabs, []);
  assert.deepEqual(rebound.pinnedTabs, []);
  assert.equal(rebound.expanded, null);
  assert.deepEqual(rebound.scroll, {});
  assert.equal(rebound.mode, 'source');
  assert.equal(rebound.outlineTab, 'backlinks');
  assert.equal(rebound.docPaper, 'warm');
  assert.equal(rebound.sidebarOpen, false);
  assert.equal(rebound.sidebarWidth, 300);
});

test('splitFrontmatter separates YAML frontmatter and preserves the line-ending style (LF and CRLF)', () => {
  const frontmatter = '---\ntitle: 架构笔记\ntags: [pi-studio, notes]\n---\n';
  const body = '\n# 一级标题\n\n普通段落包含 **加粗** 和 [[双向链接|展示名]]。';
  for (const input of [frontmatter + body, (frontmatter + body).replace(/\n/g, '\r\n')]) {
    const { frontmatterRaw, body: splitBody, eol } = splitFrontmatter(input);
    assert.equal(eol, input.includes('\r\n') ? '\r\n' : '\n');
    assert.equal(frontmatterRaw, frontmatter);
    assert.equal(splitBody, body);
  }

  const plain = splitFrontmatter('# 无 frontmatter\n正文');
  assert.deepEqual(plain, { frontmatterRaw: '', body: '# 无 frontmatter\n正文', eol: '\n' });

  // Oversized frontmatter is left untouched so a stray `---` can never swallow the document.
  const oversized = splitFrontmatter(`---\n${'x'.repeat(16_001)}\n---\nbody`);
  assert.equal(oversized.frontmatterRaw, '');
  assert.equal(oversized.body, `---\n${'x'.repeat(16_001)}\n---\nbody`);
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
