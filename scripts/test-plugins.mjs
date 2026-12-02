#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

for (const [id, meta] of Object.entries(catalog.plugins)) {
  const pkgDir = path.join(ROOT, meta.packageDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'pi-studio.plugin.json'), 'utf8'));
  assert.equal(manifest.id, id);
  assert.ok(manifest.version, `${id} missing version`);
  assert.ok(manifest.name, `${id} missing name`);
  if (manifest.icon) {
    assert.ok(fs.existsSync(path.join(pkgDir, manifest.icon)), `${id} missing icon ${manifest.icon}`);
  }
  const extRel = manifest.provides?.extension?.path || (manifest.provides?.extension ? 'extension' : '');
  if (extRel) {
    const extDir = path.join(pkgDir, extRel);
    const extManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'pi-studio.extension.json'), 'utf8'));
    assert.equal(extManifest.id, id);
    assert.equal(extManifest.version, manifest.version);
    const integrity = JSON.parse(fs.readFileSync(path.join(extDir, 'integrity.json'), 'utf8'));
    assert.equal(integrity.algorithm, 'sha256');
    for (const entry of integrity.files) {
      const target = path.join(extDir, entry.path);
      assert.ok(fs.existsSync(target), `${id} integrity missing ${entry.path}`);
      assert.equal(sha256File(target), entry.sha256, `${id} integrity mismatch for ${entry.path}`);
    }
  }
  console.log(`✓ Validated ${id}@${manifest.version}`);
}

// Verify task-board per-column query & full status summary
const { openTaskStore } = await import(
  pathToFileURL(path.join(ROOT, 'packages/task-board/extension/store.mjs')).href
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-plugins-tb-'));
try {
  const store = openTaskStore(tmp);
  try {
    store.createTasks([
      { title: 'Done 1', status: 'done', priority: 'urgent' },
      { title: 'Blocked 1', status: 'blocked', priority: 'high' },
      { title: 'In Progress 1', status: 'in_progress', priority: 'urgent', note: 'working' },
    ]);
    for (let i = 0; i < 2; i += 1) {
      store.createTasks(Array.from({ length: 20 }, (_, idx) => ({
        title: `Todo ${i * 20 + idx + 1}`,
        status: 'todo',
        priority: idx % 2 === 0 ? 'high' : 'normal',
      })));
    }
    const board = store.query({ view: 'board', perColumn: true });
    assert.equal(board.total, 43);
    assert.equal(board.columns.todo.tasks.length, 20);
    assert.equal(board.columns.todo.hasMore, true);
    assert.equal(board.columns.todo.remaining, 20);
    assert.equal(board.columns.in_progress.tasks.length, 1);
    assert.equal(board.columns.blocked.tasks.length, 1);
    assert.equal(board.columns.done.tasks.length, 1);
    assert.equal(board.statusSummary.byStatus.todo.total, 40);
    console.log('✓ Verified task-board per-column pagination & summary');
  } finally {
    store.close();
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
