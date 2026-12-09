import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openNotesStore, planLinkRewrites } from '../packages/notes-library/extension/notes-store.mjs';

const doc = (p, text) => ({ path: p, kind: 'markdown', text });
const file = (p, kind) => ({ path: p, kind });
const applyEdits = (text, edits) => {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
};
const rewritten = (entries, moves) => {
  const plan = planLinkRewrites(entries, moves);
  const byPath = new Map(entries.map(entry => [entry.path, entry]));
  return Object.fromEntries(plan.map(item => {
    const source = byPath.get(item.path);
    return [item.path, applyEdits(source.text, item.edits)];
  }));
};

async function makeLibrary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-links-'));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-links-data-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const write = async (relative, content) => {
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), content, 'utf8');
  };
  // Mirror the PARA skeleton a real library has so moves between sections can resolve their targets.
  for (const section of ['00 Inbox', '01 Projects', '02 Areas', '03 Resources', '04 Archive', '90 Assets']) {
    await fs.mkdir(path.join(root, section), { recursive: true });
  }
  const store = await openNotesStore(dataDir);
  await store.bind(root);
  return { root, write, store, library: store.state().library.id, read: relative => fs.readFile(path.join(root, relative), 'utf8') };
}

test('planLinkRewrites keeps relative links, wikilinks, aliases, anchors and embeds valid after a rename', () => {
  const refText = [
    '[rel](../01%20Projects/a/target.md#sec)',
    '[dir](<../01 Projects/a/target.md>)',
    '[[target]]',
    '[[target|别名#sec]]',
    '[[a/target]]',
    '[[target.md]]',
    '![pic](../90%20Assets/img/pic.png)',
    '![[pic.png]]',
    '[web](https://example.com/a.md)',
    '```md',
    '[[target]] [fenced](../01%20Projects/a/target.md)',
    '```',
  ].join('\n');
  const targetText = '[[ref]]\n[back](<../../00 Inbox/ref.md>)\n';
  const entries = [
    doc('00 Inbox/ref.md', refText),
    doc('01 Projects/a/target.md', targetText),
    file('90 Assets/img/pic.png', 'image'),
  ];
  const result = rewritten(entries, [{ from: '01 Projects/a/target.md', to: '01 Projects/a/renamed.md' }]);
  assert.deepEqual(Object.keys(result).sort(), ['00 Inbox/ref.md']);

  const ref = result['00 Inbox/ref.md'].split('\n');
  assert.equal(ref[0], '[rel](<../01 Projects/a/renamed.md>#sec)');
  assert.equal(ref[1], '[dir](<../01 Projects/a/renamed.md>)');
  assert.equal(ref[2], '[[renamed]]');
  assert.equal(ref[3], '[[renamed|别名#sec]]');
  assert.equal(ref[4], '[[01 Projects/a/renamed]]');
  assert.equal(ref[5], '[[01 Projects/a/renamed]]');
  assert.equal(ref[6], '![pic](../90%20Assets/img/pic.png)', 'untouched attachment stays byte-identical');
  assert.equal(ref[7], '![[pic.png]]');
  assert.equal(ref[8], '[web](https://example.com/a.md)');
  assert.equal(ref[9], '```md');
  assert.equal(ref[10], '[[target]] [fenced](../01%20Projects/a/target.md)', 'links inside fences are never touched');
  assert.equal(ref[11], '```');

  // The moved file itself needs no edit: its wiki link is position-independent and its relative link is unchanged.
  assert.equal(result['01 Projects/a/target.md'], undefined);
});

test('planLinkRewrites handles folder moves: internal relative links stay, links crossing the boundary are re-expressed', () => {
  const entries = [
    doc('01 Projects/a/doc1.md', '[sibling](doc2.md)\n[out](<../../03 Resources/r.md>)\n[[doc2]]\n'),
    doc('01 Projects/a/doc2.md', '[back](doc1.md)\n'),
    doc('03 Resources/r.md', '[in](<../01 Projects/a/doc1.md>)\n[[doc1]]\n'),
  ];
  const result = rewritten(entries, [{ from: '01 Projects/a', to: '04 Archive/2026/a' }]);
  // doc1 and doc2 keep their relative links (same shape); r.md now points two levels deeper.
  assert.equal(result['01 Projects/a/doc1.md'], '[sibling](doc2.md)\n[out](<../../../03 Resources/r.md>)\n[[doc2]]\n');
  assert.equal(result['01 Projects/a/doc2.md'], undefined);
  assert.equal(result['03 Resources/r.md'], '[in](<../04 Archive/2026/a/doc1.md>)\n[[doc1]]\n');
});

test('planLinkRewrites leaves ambiguous stems alone and upgrades a bare stem that becomes ambiguous', () => {
  const entries = [
    doc('x/b.md', '# b1\n'),
    doc('y/b.md', '# b2\n'),
    doc('x/unique.md', '# unique\n'),
    doc('z/other.md', '[[b]]\n[[unique]]\n'),
  ];
  // Renaming one of two same-stem files: `[[b]]` is ambiguous before and after, so it stays untouched.
  const ambiguous = rewritten(entries, [{ from: 'x/b.md', to: 'x/c.md' }]);
  assert.equal(ambiguous['z/other.md'], undefined);
  assert.equal(ambiguous['x/b.md'], undefined);

  // Renaming other.md → unique.md makes `[[unique]]` ambiguous; the bare stem is upgraded to a full path.
  const clash = rewritten(entries, [{ from: 'z/other.md', to: 'z/unique.md' }]);
  assert.equal(clash['z/other.md'], '[[b]]\n[[x/unique]]\n');
});

test('planLinkRewrites rewrites embeds of moved attachments and skips unresolved or external targets', () => {
  const entries = [
    doc('00 Inbox/n.md', '![[pic.png]]\n![img](../90%20Assets/pic.png)\n[missing](nope.md)\n[mail](mailto:a@b.c)\n'),
    file('90 Assets/pic.png', 'image'),
  ];
  const result = rewritten(entries, [{ from: '90 Assets/pic.png', to: '90 Assets/2026/pic.png' }]);
  assert.equal(result['00 Inbox/n.md'], '![[90 Assets/2026/pic.png]]\n![img](<../90 Assets/2026/pic.png>)\n[missing](nope.md)\n[mail](mailto:a@b.c)\n');
});

test('store.move is transactional: renames, rewrites links in place, and reports the touched files', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('00 Inbox/ref.md', '[[target]]\n[rel](<../01 Projects/a/target.md>)\n');
  await lib.write('01 Projects/a/target.md', '# target\n');
  await lib.write('01 Projects/a/inner.md', '[t](target.md)\n');
  await lib.write('01 Projects/other.md', '[untouched](a/inner.md)\n');

  const result = await lib.store.move({ path: '01 Projects/a/target.md', parent: '01 Projects/a', name: 'renamed.md', library: lib.library });
  assert.equal(result.path, '01 Projects/a/renamed.md');
  assert.equal(result.rewritten, 3);
  assert.deepEqual(result.files.sort(), ['00 Inbox/ref.md', '01 Projects/a/inner.md']);
  assert.equal(await lib.read('00 Inbox/ref.md'), '[[renamed]]\n[rel](<../01 Projects/a/renamed.md>)\n');
  assert.equal(await lib.read('01 Projects/a/inner.md'), '[t](renamed.md)\n');
  assert.equal(await lib.read('01 Projects/other.md'), '[untouched](a/inner.md)\n');
  await assert.rejects(fs.access(path.join(lib.root, '01 Projects/a/target.md')));

  // Same destination is a no-op; invalid targets fail before touching anything.
  const noop = await lib.store.move({ path: '01 Projects/a/renamed.md', parent: '01 Projects/a', name: 'renamed.md', library: lib.library });
  assert.equal(noop.path, '01 Projects/a/renamed.md');
  assert.equal(noop.rewritten, 0);
  await assert.rejects(lib.store.move({ path: '01 Projects/a', parent: '01 Projects/a/inner', name: 'a', library: lib.library }), /子目录/);
  await assert.rejects(lib.store.move({ path: '01 Projects/a/renamed.md', parent: '00 Inbox', name: 'ref.md', library: lib.library }), /同名/);
  assert.equal(await lib.read('00 Inbox/ref.md'), '[[renamed]]\n[rel](<../01 Projects/a/renamed.md>)\n');
});

test('store.move rolls back renamed entries and rewritten files when a rewrite fails mid-way', async (t) => {
  const lib = await makeLibrary(t);
  const refText = '[[target]]\n';
  const innerText = '[t](target.md)\n';
  await lib.write('00 Inbox/ref.md', refText);
  await lib.write('01 Projects/a/target.md', '# target\n');
  await lib.write('01 Projects/a/inner.md', innerText);

  // Plan order follows the scan: ref.md is rewritten first, then inner.md.
  // Fail exactly once: the atomic rename that lands the rewritten `inner.md`.
  const originalRename = fs.rename;
  let armed = true;
  fs.rename = async function patched(from, to) {
    if (armed && String(to).endsWith('/inner.md') && String(from).includes('.notes-')) {
      armed = false;
      throw new Error('disk hiccup');
    }
    return originalRename.call(fs, from, to);
  };
  t.after(() => { fs.rename = originalRename; });

  await assert.rejects(
    lib.store.move({ path: '01 Projects/a/target.md', parent: '01 Projects/a', name: 'renamed.md', library: lib.library }),
    /disk hiccup/,
  );
  // Everything is back where it started, byte for byte.
  assert.equal(await lib.read('00 Inbox/ref.md'), refText, 'already-rewritten referrer was restored');
  assert.equal(await lib.read('01 Projects/a/target.md'), '# target\n');
  assert.equal(await lib.read('01 Projects/a/inner.md'), innerText);
  await assert.rejects(fs.access(path.join(lib.root, '01 Projects/a/renamed.md')));
  assert.equal(armed, false, 'the failure was actually hit');

  // Retrying without the fault succeeds, proving the rollback left a consistent tree.
  const retry = await lib.store.move({ path: '01 Projects/a/target.md', parent: '01 Projects/a', name: 'renamed.md', library: lib.library });
  assert.equal(retry.rewritten, 2);
  assert.equal(await lib.read('00 Inbox/ref.md'), '[[renamed]]\n');
  assert.equal(await lib.read('01 Projects/a/inner.md'), '[t](renamed.md)\n');
});

test('store.moveMany moves several entries in one transaction and duplicate can target another folder', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('00 Inbox/ref.md', '[[one]] [[two]]\n');
  await lib.write('00 Inbox/one.md', '# one\n');
  await lib.write('00 Inbox/two.md', '# two\n');
  await lib.write('03 Resources/ref.md', '[[two]] [[one]]\n');
  const result = await lib.store.moveMany({
    items: [
      { path: '00 Inbox/one.md', parent: '01 Projects', name: 'one-renamed.md' },
      { path: '00 Inbox/two.md', parent: '01 Projects' },
    ],
    library: lib.library,
  });
  assert.deepEqual(result.moved, [
    { path: '00 Inbox/one.md', destination: '01 Projects/one-renamed.md' },
    { path: '00 Inbox/two.md', destination: '01 Projects/two.md' },
  ]);
  // Bare stems stay valid when unchanged (two); the renamed stem (one) is updated in both referrers.
  assert.equal(result.rewritten, 2);
  assert.equal(await lib.read('00 Inbox/ref.md'), '[[one-renamed]] [[two]]\n');
  assert.equal(await lib.read('03 Resources/ref.md'), '[[two]] [[one-renamed]]\n');
  await assert.rejects(() => lib.store.moveMany({ items: [], library: lib.library }), /1 到 200/);
  await assert.rejects(() => lib.store.moveMany({
    items: [{ path: '01 Projects/two.md', parent: '03 Resources' }, { path: '01 Projects/two.md', parent: '03 Resources' }],
    library: lib.library,
  }), /目标位置相同|同名|不存在/);
  assert.equal(await lib.read('01 Projects/two.md'), '# two\n');

  const copy = await lib.store.duplicate({ path: '01 Projects/one-renamed.md', parent: '03 Resources', library: lib.library });
  assert.equal(copy.path, '03 Resources/one-renamed 副本.md');
  const copy2 = await lib.store.duplicate({ path: '01 Projects/one-renamed.md', library: lib.library });
  assert.equal(copy2.path, '01 Projects/one-renamed 副本.md');
});

test('search returns hit ranges relative to the excerpt so the UI can highlight matches', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('00 Inbox/n.md', '# 标题\n\n第一次出现 推理模型 的地方。\n\n再次提到推理模型。\n');
  await lib.write('00 Inbox/推理模型.md', '# 只有标题命中\n');
  const { matches } = await lib.store.search('推理模型', { library: lib.library });
  const body = matches.find(match => match.path === '00 Inbox/n.md');
  assert.equal(body.matchCount, 2);
  assert.ok(body.excerpt.includes('第一次出现 推理模型 的地方。'));
  assert.equal(body.hits.length, 2);
  for (const hit of body.hits) assert.equal(body.excerpt.slice(hit.start, hit.end), '推理模型');
  const titleOnly = matches.find(match => match.path === '00 Inbox/推理模型.md');
  assert.equal(titleOnly.hits.length, 0);
  assert.equal(titleOnly.matchCount, 0);
  assert.equal(titleOnly.excerpt, '', 'filename-only hits carry no body excerpt');
});

test('uploadAsset stores bytes under Assets/yyyy/mm, de-duplicates names, and enforces limits', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('90 Assets/.keep', '');
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const first = await lib.store.uploadAsset({ name: 'shot.png', dataBase64: png, library: lib.library });
  assert.match(first.path, /^90 Assets\/\d{4}\/\d{2}\/shot\.png$/);
  assert.equal(first.kind, 'image');
  assert.equal((await fs.readFile(path.join(lib.root, first.path))).toString('hex'), '89504e470d0a1a0a');
  const second = await lib.store.uploadAsset({ name: 'shot.png', dataBase64: png, library: lib.library });
  assert.equal(second.name, 'shot 2.png');
  const placed = await lib.store.uploadAsset({ name: 'notes.pdf', parent: '00 Inbox', dataBase64: Buffer.from('%PDF-1.4').toString('base64'), library: lib.library });
  assert.equal(placed.path, '00 Inbox/notes.pdf');
  await assert.rejects(lib.store.uploadAsset({ name: 'evil.exe', dataBase64: png, library: lib.library }), /不支持/);
  await assert.rejects(lib.store.uploadAsset({ name: 'empty.png', dataBase64: '', library: lib.library }), /为空/);
  await assert.rejects(lib.store.uploadAsset({ name: '../x.png', dataBase64: png, library: lib.library }), /文件名|路径/);
});

test('moveMany prunes descendants when ancestor folder is also selected', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('01 Projects/grp/doc.md', '# doc\n');
  await lib.write('00 Inbox/ref.md', '[d](<../01 Projects/grp/doc.md>)\n');
  const result = await lib.store.moveMany({
    items: [
      { path: '01 Projects/grp', parent: '04 Archive' },
      { path: '01 Projects/grp/doc.md', parent: '04 Archive' },
    ],
    library: lib.library,
  });
  assert.deepEqual(result.moved, [{ path: '01 Projects/grp', destination: '04 Archive/grp' }]);
  assert.equal(await lib.read('04 Archive/grp/doc.md'), '# doc\n');
  assert.equal(await lib.read('00 Inbox/ref.md'), '[d](<../04 Archive/grp/doc.md>)\n');
});

test('Obsidian attachmentFolderPath resolution, bare-filename asset/assetInfo lookup, and CAS saveAttachment', async (t) => {
  const lib = await makeLibrary(t);
  await lib.write('.obsidian/app.json', JSON.stringify({ attachmentFolderPath: '90 Assets/Attachments' }));
  await lib.write('02 Areas/infra/server.md', '![[Pasted image 20260828151556.png]]\n![[spec.pdf]]\n');
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
  const uploadedImg = await lib.store.uploadAsset({
    name: 'Pasted image 20260828151556.png',
    dataBase64: pngBytes.toString('base64'),
    library: lib.library,
  });
  assert.equal(uploadedImg.path, '90 Assets/Attachments/Pasted image 20260828151556.png');

  const listing = await lib.store.tree(lib.library);
  assert.equal(listing.hasObsidian, true);
  assert.equal(listing.attachmentFolder, '90 Assets/Attachments');

  // Resolve bare filename from a deep nested note
  const resolvedImg = await lib.store.asset({
    from: '02 Areas/infra/server.md',
    href: 'Pasted image 20260828151556.png',
    library: lib.library,
  });
  assert.equal(resolvedImg.path, '90 Assets/Attachments/Pasted image 20260828151556.png');
  assert.ok(resolvedImg.dataUrl.startsWith('data:image/png;base64,'));

  // Non-image attachment metadata + CAS saveAttachment (binary & CSV)
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  const uploadedPdf = await lib.store.uploadAsset({
    name: 'spec.pdf',
    dataBase64: pdfBytes.toString('base64'),
    library: lib.library,
  });
  const info = await lib.store.assetInfo({ from: '02 Areas/infra/server.md', href: 'spec.pdf', library: lib.library });
  assert.equal(info.exists, true);
  assert.equal(info.kind, 'pdf');
  assert.equal(info.path, uploadedPdf.path);

  const readPdf = await lib.store.readAttachment({ path: uploadedPdf.path, library: lib.library });
  assert.match(readPdf.revision, /^[a-f0-9]{64}$/);
  const updatedPdfBytes = Buffer.from('%PDF-1.7\n%edited\n%%EOF\n');
  const savedPdf = await lib.store.saveAttachment({
    path: uploadedPdf.path,
    dataBase64: updatedPdfBytes.toString('base64'),
    revision: readPdf.revision,
    library: lib.library,
  });
  assert.equal(savedPdf.status, 'saved');
  assert.notEqual(savedPdf.attachment.revision, readPdf.revision);

  // Stale revision triggers conflict without clobbering disk
  const conflict = await lib.store.saveAttachment({
    path: uploadedPdf.path,
    dataBase64: pdfBytes.toString('base64'),
    revision: readPdf.revision,
    library: lib.library,
  });
  assert.equal(conflict.status, 'conflict');

  // CSV text saveAttachment
  await lib.write('00 Inbox/data.csv', 'a,b\n1,2\n');
  const readCsv = await lib.store.readAttachment({ path: '00 Inbox/data.csv', library: lib.library });
  const savedCsv = await lib.store.saveAttachment({
    path: '00 Inbox/data.csv',
    text: 'a,b\n1,99\n',
    revision: readCsv.revision,
    library: lib.library,
  });
  assert.equal(savedCsv.status, 'saved');
  assert.equal(await lib.read('00 Inbox/data.csv'), 'a,b\n1,99\n');
});
