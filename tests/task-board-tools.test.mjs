import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extMod = await import(pathToFileURL(path.join(ROOT, 'packages/task-board/extension/extension.mjs')).href);

function toolMap(ext) {
  return new Map(ext.durableExtension.tools.map((t) => [t.name, t]));
}

function parseResult(res) {
  assert.ok(Array.isArray(res?.output) && res.output[0]?.type === 'text');
  return JSON.parse(res.output[0].text);
}

function createHarness(startIso = '2026-12-09T02:00:00.000Z') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-task-board-tools-'));
  let tick = Date.parse(startIso);
  const ext = extMod.activate({
    dataDirectory: tmpDir,
    now: () => {
      const d = new Date(tick);
      tick += 1000;
      return d;
    },
  });
  return {
    tmpDir,
    ext,
    tools: toolMap(ext),
    cleanup() {
      ext.cleanup();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('task_board_get single id snapshot matches legacy output verbatim', async () => {
  const h = createHarness('2026-12-09T02:00:00.000Z');
  try {
    const created = parseResult(await h.tools.get('task_board_create').execute({
      title: 'Snapshot Task',
      details: 'A'.repeat(2500),
      status: 'in_progress',
      priority: 'high',
      type: 'feature',
      projects: ['Alpha'],
      note: 'Initial progress note',
    }));
    const id = created.task.id;

    const rawRes = await h.tools.get('task_board_get').execute({ id });
    const parsed = parseResult(rawRes);

    // Exact top-level keys: only task and activities (zero extra keys on legacy single-id call)
    assert.deepEqual(Object.keys(parsed), ['task', 'activities']);
    assert.equal(parsed.task.id, id);
    assert.equal(parsed.task.details.length, 2500);
    assert.equal(parsed.activities.length, 2);

    // Build expected legacy JSON verbatim using known fields and verify byte-for-byte match
    const expectedLegacy = JSON.stringify({
      task: {
        id,
        title: 'Snapshot Task',
        details: 'A'.repeat(2500),
        status: 'in_progress',
        priority: 'high',
        type: 'feature',
        revision: 1,
        archivedAt: null,
        createdAt: '2026-12-09T02:00:00.000Z',
        updatedAt: '2026-12-09T02:00:00.000Z',
        plannedStartAt: null,
        plannedEndAt: null,
        actualStartAt: null,
        actualEndAt: null,
        activityCount: 2,
        latestNote: 'Initial progress note',
        projects: ['Alpha'],
      },
      activities: parsed.activities.map((a) => ({
        id: a.id,
        taskId: id,
        kind: a.kind,
        fromStatus: a.fromStatus,
        toStatus: a.toStatus,
        body: a.body,
        createdAt: '2026-12-09T02:00:00.000Z',
      })),
    });
    assert.equal(rawRes.output[0].text, expectedLegacy);
  } finally {
    h.cleanup();
  }
});

test('task_board_list omits details by default and truncates details at 399 / 400 / 401 chars', async () => {
  const h = createHarness();
  try {
    await h.tools.get('task_board_create').execute({
      tasks: [
        { title: 'Empty', details: '' },
        { title: 'Len399', details: '中'.repeat(399), note: '短进展' },
        { title: 'Len400', details: '中'.repeat(400), note: '注'.repeat(150) },
        { title: 'Len401', details: '中'.repeat(401), note: '注'.repeat(151) },
      ],
    });

    // Default list: no details field, exposes hasDetails / activityCount / truncated latestNote
    const defaultList = parseResult(await h.tools.get('task_board_list').execute({}));
    assert.equal(defaultList.tasks.length, 4);
    assert.equal(defaultList.limitApplied, 20);
    assert.equal(defaultList.limitClamped, undefined);
    for (const item of defaultList.tasks) {
      assert.equal(Object.hasOwn(item, 'details'), false);
      assert.equal(typeof item.hasDetails, 'boolean');
      assert.equal(typeof item.activityCount, 'number');
    }
    const byTitleDefault = new Map(defaultList.tasks.map((t) => [t.title, t]));
    assert.equal(byTitleDefault.get('Empty').hasDetails, false);
    assert.equal(byTitleDefault.get('Len399').hasDetails, true);
    assert.equal(byTitleDefault.get('Len400').latestNote.length, 150);
    assert.equal(byTitleDefault.get('Len400').latestNoteTruncated, undefined);
    assert.equal(byTitleDefault.get('Len401').latestNote.length, 150);
    assert.equal(byTitleDefault.get('Len401').latestNoteTruncated, true);

    // includeDetails: true boundary checks at 399 / 400 / 401
    const withDetails = parseResult(await h.tools.get('task_board_list').execute({ includeDetails: true }));
    const byTitle = new Map(withDetails.tasks.map((t) => [t.title, t]));

    assert.equal(byTitle.get('Len399').details.length, 399);
    assert.equal(byTitle.get('Len399').detailsTruncated, undefined);

    assert.equal(byTitle.get('Len400').details.length, 400);
    assert.equal(byTitle.get('Len400').detailsTruncated, undefined);

    assert.equal(byTitle.get('Len401').details.length, 400);
    assert.equal(byTitle.get('Len401').detailsTruncated, true);
    assert.ok(withDetails.hint && withDetails.hint.includes('task_board_get'));
  } finally {
    h.cleanup();
  }
});

test('task_board_list limit validation (0, 51), includeNotes caps, and combined details+notes cap (20)', async () => {
  const h = createHarness();
  try {
    // Create 55 tasks
    for (let batch = 0; batch < 3; batch += 1) {
      const size = batch < 2 ? 20 : 15;
      await h.tools.get('task_board_create').execute({
        tasks: Array.from({ length: size }, (_, i) => ({
          title: `Task ${batch * 20 + i + 1}`,
          details: 'd'.repeat(20),
        })),
      });
    }

    // Add 5 notes (one over 150 chars) to the newest task
    const firstPage = parseResult(await h.tools.get('task_board_list').execute({ limit: 1 }));
    const targetId = firstPage.tasks[0].id;
    for (let i = 1; i <= 5; i += 1) {
      await h.tools.get('task_board_add_note').execute({
        taskId: targetId,
        body: i === 5 ? 'N'.repeat(160) : `Note ${i}`,
      });
    }

    // limit = 0 must reject
    await assert.rejects(
      () => h.tools.get('task_board_list').execute({ limit: 0 }),
      /limit/,
    );

    // limit = 51 clamps to 50 and reports limitApplied + limitClamped + hint
    const clamped50 = parseResult(await h.tools.get('task_board_list').execute({ limit: 51 }));
    assert.equal(clamped50.limitApplied, 50);
    assert.equal(clamped50.limitClamped, true);
    assert.equal(clamped50.tasks.length, 50);
    assert.equal(clamped50.hasMore, true);
    assert.equal(clamped50.nextOffset, 50);
    assert.ok(clamped50.hint && clamped50.hint.includes('50'));

    // includeNotes caps at 3 notes per task and 150 chars per note
    const withNotes = parseResult(await h.tools.get('task_board_list').execute({
      limit: 5,
      includeNotes: true,
    }));
    const enriched = withNotes.tasks.find((t) => t.id === targetId);
    assert.equal(enriched.notes.length, 3);
    assert.equal(enriched.hasMoreNotes, true);
    assert.equal(enriched.notes[0].body.length, 150);
    assert.equal(enriched.notes[0].truncated, true);

    // includeDetails + includeNotes clamps limit from 30 -> 20
    const bothClamped = parseResult(await h.tools.get('task_board_list').execute({
      limit: 30,
      includeDetails: true,
      includeNotes: true,
    }));
    assert.equal(bothClamped.limitApplied, 20);
    assert.equal(bothClamped.limitClamped, true);
    assert.equal(bothClamped.tasks.length, 20);
    assert.ok(bothClamped.hint && bothClamped.hint.includes('20'));
  } finally {
    h.cleanup();
  }
});

test('task_board_list enforces total output budget and preserves lossless pagination', async () => {
  const h = createHarness();
  try {
    // 50 tasks each with 400-char details and 150-char latestNote (~900 chars JSON each => ~45k > 24k budget)
    for (let batch = 0; batch < 2; batch += 1) {
      await h.tools.get('task_board_create').execute({
        tasks: Array.from({ length: 25 }, (_, i) => ({
          title: `Budget Task ${batch * 25 + i + 1}`,
          details: 'B'.repeat(400),
          note: 'P'.repeat(150),
          projects: ['ProjectAlpha', 'ProjectBeta'],
        })),
      });
    }

    const page1 = parseResult(await h.tools.get('task_board_list').execute({
      limit: 50,
      includeDetails: true,
    }));
    assert.equal(page1.budgetTruncated, true);
    assert.equal(page1.hasMore, true);
    assert.ok(page1.tasks.length > 0 && page1.tasks.length < 50);
    assert.equal(page1.nextOffset, page1.tasks.length);
    assert.ok(page1.hint && page1.hint.includes(`offset=${page1.nextOffset}`));

    // Paginate to completion and confirm all 50 unique tasks are retrieved
    const seenIds = new Set(page1.tasks.map((t) => t.id));
    let offset = page1.nextOffset;
    while (offset !== null) {
      const next = parseResult(await h.tools.get('task_board_list').execute({
        limit: 50,
        offset,
        includeDetails: true,
      }));
      for (const task of next.tasks) seenIds.add(task.id);
      offset = next.nextOffset;
    }
    assert.equal(seenIds.size, 50);
  } finally {
    h.cleanup();
  }
});

test('task_board_get batch ids edge cases, details/activity truncation, activityLimit (0, 100, 101), and budget', async () => {
  const h = createHarness();
  try {
    const missingUuid = '00000000-0000-4000-8000-000000000099';
    const createdBatch = parseResult(await h.tools.get('task_board_create').execute({
      tasks: Array.from({ length: 25 }, (_, i) => ({
        title: `Batch ${i + 1}`,
        details: i === 0 ? 'D'.repeat(2500) : 'E'.repeat(1900),
      })),
    }));
    const allIds = createdBatch.tasks.map((t) => t.id);
    const id0 = allIds[0];
    const id1 = allIds[1];

    // Add 105 notes to id0 (newest note has 250 chars) so we can test 0, 20, 100, 101
    for (let i = 1; i <= 105; i += 1) {
      await h.tools.get('task_board_add_note').execute({
        taskId: id0,
        body: i === 105 ? 'X'.repeat(250) : `Log entry ${i}`,
      });
    }

    // Empty ids rejects
    await assert.rejects(() => h.tools.get('task_board_get').execute({ ids: [] }), /ids/);

    // > 25 ids rejects
    await assert.rejects(
      () => h.tools.get('task_board_get').execute({ ids: [...allIds, missingUuid] }),
      /25/,
    );

    // Neither id nor ids rejects
    await assert.rejects(() => h.tools.get('task_board_get').execute({}), /id/);

    // Both id and ids rejects
    await assert.rejects(
      () => h.tools.get('task_board_get').execute({ id: id0, ids: [id1] }),
      /不能同时/,
    );

    // Duplicate IDs + missing ID + batch truncation (details 2000 chars, default 20 activities, body 200 chars)
    const batchRes = parseResult(await h.tools.get('task_board_get').execute({
      ids: [id0, id1, id0, missingUuid],
    }));
    assert.deepEqual(batchRes.missingIds, [missingUuid]);
    assert.equal(batchRes.items.length, 2);
    assert.equal(batchRes.items[0].task.id, id0);
    assert.equal(batchRes.items[1].task.id, id1);
    assert.equal(batchRes.activityLimitApplied, 20);
    assert.equal(batchRes.activityLimitClamped, undefined);
    assert.equal(batchRes.items[0].task.details.length, 2000);
    assert.equal(batchRes.items[0].detailsTruncated, true);
    assert.equal(batchRes.items[1].task.details.length, 1900);
    assert.equal(batchRes.items[1].detailsTruncated, undefined);
    assert.equal(batchRes.items[0].activities.length, 20);
    assert.equal(batchRes.items[0].hasMoreActivities, true);
    assert.equal(batchRes.items[0].activities[0].body.length, 200);
    assert.equal(batchRes.items[0].activities[0].bodyTruncated, true);
    assert.ok(batchRes.hint && batchRes.hint.includes('task_board_get({ id })'));

    // activityLimit = 0 in batch mode
    const limit0 = parseResult(await h.tools.get('task_board_get').execute({
      ids: [id0],
      activityLimit: 0,
    }));
    assert.equal(limit0.activityLimitApplied, 0);
    assert.equal(limit0.items[0].activities.length, 0);
    assert.equal(limit0.items[0].hasMoreActivities, true);

    // activityLimit = 100 in batch mode (not clamped)
    const limit100 = parseResult(await h.tools.get('task_board_get').execute({
      ids: [id0],
      activityLimit: 100,
    }));
    assert.equal(limit100.activityLimitApplied, 100);
    assert.equal(limit100.activityLimitClamped, undefined);
    assert.equal(limit100.items[0].activities.length, 100);
    assert.equal(limit100.items[0].hasMoreActivities, true);

    // activityLimit = 101 in batch mode clamps to 100 and reports it
    const limit101 = parseResult(await h.tools.get('task_board_get').execute({
      ids: [id0],
      activityLimit: 101,
    }));
    assert.equal(limit101.activityLimitApplied, 100);
    assert.equal(limit101.activityLimitClamped, true);
    assert.equal(limit101.items[0].activities.length, 100);
    assert.ok(limit101.hint && limit101.hint.includes('100'));

    // activityLimit = 0, 100, 101 on single id mode
    const single0 = parseResult(await h.tools.get('task_board_get').execute({ id: id0, activityLimit: 0 }));
    assert.equal(single0.activities.length, 0);
    assert.equal(single0.hasMoreActivities, true);
    assert.equal(single0.activityLimitApplied, 0);

    const single100 = parseResult(await h.tools.get('task_board_get').execute({ id: id0, activityLimit: 100 }));
    assert.equal(single100.activities.length, 100);
    assert.equal(single100.hasMoreActivities, true);
    assert.equal(single100.activityLimitApplied, 100);
    assert.equal(single100.activityLimitClamped, undefined);

    const single101 = parseResult(await h.tools.get('task_board_get').execute({ id: id0, activityLimit: 101 }));
    assert.equal(single101.activities.length, 100);
    assert.equal(single101.activityLimitApplied, 100);
    assert.equal(single101.activityLimitClamped, true);
    assert.ok(single101.hint && single101.hint.includes('100'));

    // Output budget check: 25 tasks with ~1900-char details (~55k > 40k budget) triggers remainingIds
    const budgetBatch = parseResult(await h.tools.get('task_board_get').execute({
      ids: allIds,
      activityLimit: 0,
    }));
    assert.equal(budgetBatch.budgetTruncated, true);
    assert.equal(budgetBatch.hasMore, true);
    assert.ok(budgetBatch.remainingIds.length > 0);
    assert.equal(budgetBatch.items.length + budgetBatch.remainingIds.length, 25);
    assert.ok(budgetBatch.hint && budgetBatch.hint.includes('remainingIds'));

    const restBatch = parseResult(await h.tools.get('task_board_get').execute({
      ids: budgetBatch.remainingIds,
      activityLimit: 0,
    }));
    assert.equal(restBatch.hasMore, false);
    assert.equal(budgetBatch.items.length + restBatch.items.length, 25);
  } finally {
    h.cleanup();
  }
});

test('task_board_summary reports plannedTotal, plannedTruncated, hasMore, and hint when planned > 12', async () => {
  const h = createHarness('2026-12-09T02:00:00.000Z');
  try {
    // First test <= 12 planned tasks
    await h.tools.get('task_board_create').execute({
      tasks: Array.from({ length: 5 }, (_, i) => ({
        title: `Small Plan ${i + 1}`,
        status: 'todo',
      })),
    });
    const smallSummary = parseResult(await h.tools.get('task_board_summary').execute({
      from: '2026-12-09',
      to: '2026-12-09',
    }));
    assert.equal(smallSummary.stats.plannedCount, 5);
    assert.equal(smallSummary.stats.plannedTotal, 5);
    assert.equal(smallSummary.stats.plannedTruncated, false);
    assert.equal(smallSummary.hasMore, false);
    assert.equal(smallSummary.hint, undefined);

    // Add 10 more todo/in_progress tasks => 15 total (> 12)
    await h.tools.get('task_board_create').execute({
      tasks: Array.from({ length: 10 }, (_, i) => ({
        title: `Extra Plan ${i + 1}`,
        status: i % 2 === 0 ? 'in_progress' : 'todo',
        details: i === 0 ? 'S'.repeat(500) : '',
      })),
    });
    const largeSummary = parseResult(await h.tools.get('task_board_summary').execute({
      from: '2026-12-09',
      to: '2026-12-09',
    }));
    assert.equal(largeSummary.planned.length, 12);
    assert.equal(largeSummary.stats.plannedCount, 12);
    assert.equal(largeSummary.stats.plannedTotal, 15);
    assert.equal(largeSummary.stats.plannedTruncated, true);
    assert.equal(largeSummary.hasMore, true);
    assert.ok(largeSummary.hint && largeSummary.hint.includes('15'));
    assert.ok(largeSummary.hint.includes('task_board_list'));

    // Also verify details truncation inside summary (400-char cap)
    const longItem = largeSummary.planned.find((t) => t.title === 'Extra Plan 1');
    assert.ok(longItem);
    assert.equal(longItem.details.length, 400);
    assert.equal(longItem.detailsTruncated, true);
  } finally {
    h.cleanup();
  }
});
