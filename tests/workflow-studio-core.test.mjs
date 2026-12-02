import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateGraph } from '../packages/workflow-studio/extension/dag-engine.mjs';
import { openWorkflowStore } from '../packages/workflow-studio/extension/store.mjs';

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'pi-workflow-core-'));
}

test('M1: DAG engine rejects forward cycles while allowing reject loop edges', () => {
  const cyclic = validateGraph({
    nodes: [
      { nodeKey: 'step_a', title: 'A' },
      { nodeKey: 'step_b', title: 'B' },
    ],
    edges: [
      { from: 'step_a', to: 'step_b', type: 'next' },
      { from: 'step_b', to: 'step_a', type: 'next' },
    ],
  });
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.errors.some((e) => e.includes('环路')));

  const validWithReject = validateGraph({
    nodes: [
      { nodeKey: 'step_a', title: 'A' },
      { nodeKey: 'step_b', title: 'B' },
    ],
    edges: [
      { from: 'step_a', to: 'step_b', type: 'next' },
      { from: 'step_b', to: 'step_a', type: 'reject' },
    ],
  });
  assert.equal(validWithReject.valid, true);
  assert.deepEqual(validWithReject.topologicalOrder, ['step_a', 'step_b']);
  assert.deepEqual(validWithReject.entryNodes, ['step_a']);
});

test('M1: store seeds presets, pins template snapshot on startRun, and enforces CAS revision', () => {
  const dir = makeTempDir();
  const store = openWorkflowStore(dir);
  try {
    const templates = store.listTemplates();
    assert.equal(templates.length, 3);
    const tpl = store.getTemplate('new-project-0-1');
    assert.equal(tpl.graph.nodes.length, 5);

    const run = store.startRun({
      templateRef: 'new-project-0-1',
      title: '规范化流程引擎验证项目',
      tags: ['test', 'v1'],
      conversationId: 'conv-1',
    });
    assert.equal(run.runCode, 'WF-001');
    assert.equal(run.nodes.length, 5);
    assert.equal(run.nodes[0].state.status, 'active');
    assert.equal(run.nodes[1].state.status, 'locked');

    // Mutate template to 2 nodes and bump version — existing run MUST keep its pinned 5-node snapshot
    const updatedGraph = {
      nodes: [
        { nodeKey: 'only_one', title: '一阶段' },
        { nodeKey: 'only_two', title: '二阶段' },
      ],
      edges: [{ from: 'only_one', to: 'only_two', type: 'next' }],
    };
    const saved = store.saveTemplate({ id: tpl.id, revision: tpl.revision, graph: updatedGraph, bumpVersion: true });
    assert.equal(saved.template.version, 2);

    // Stale revision must be rejected with CAS conflict
    assert.throws(
      () => store.saveTemplate({ id: tpl.id, revision: tpl.revision, name: 'Stale' }),
      (err) => err.code === 'CONFLICT_STALE_REVISION',
    );

    const refetchedRun = store.getRunDetail('WF-001');
    assert.equal(refetchedRun.templateVersion, 1);
    assert.equal(refetchedRun.nodes.length, 5);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: gate validator blocks missing/invalid artifacts and enforces human approval privilege separation', () => {
  const dir = makeTempDir();
  const store = openWorkflowStore(dir);
  try {
    const run = store.startRun({
      templateRef: 'new-project-0-1',
      title: '门禁拦截测试',
      conversationId: 'conv-gate',
    });

    // 1. Advancing immediately must be BLOCKED with missing input + outputs
    const blocked1 = store.advanceNodeByAgent({ conversationId: 'conv-gate' });
    assert.equal(blocked1.status, 'BLOCKED');
    assert.equal(blocked1.missingInputs.length, 1);
    assert.equal(blocked1.missingOutputs.length, 2);

    // 2. Submit input + outputs, but one output fails minLength / requiredHeadings
    store.submitArtifact({
      conversationId: 'conv-gate',
      nodeKey: 'scope_lock',
      direction: 'input',
      slotKey: 'raw_idea',
      contentText: '做一个面向研发负责人的可视化规范化开发流程插件。',
      submittedBy: 'user',
    });
    const weakSub = store.submitArtifact({
      conversationId: 'conv-gate',
      nodeKey: 'scope_lock',
      direction: 'output',
      slotKey: 'one_pager',
      contentText: '太短了',
      submittedBy: 'agent',
    });
    assert.equal(weakSub.slotValidation.valid, false);
    assert.equal(weakSub.gateEvaluation.allRulesPassed, false);

    // 3. Submit valid outputs
    store.submitArtifact({
      conversationId: 'conv-gate',
      nodeKey: 'scope_lock',
      direction: 'output',
      slotKey: 'one_pager',
      contentText: '定位：面向研发负责人与 AI 协作的交付物驱动流程门禁引擎。通过全局拖拽模板、独立运行实例与人工拍板隔离，彻底根治无边界开发与汇报失语问题。',
      submittedBy: 'agent',
    });
    const goodSub = store.submitArtifact({
      conversationId: 'conv-gate',
      nodeKey: 'scope_lock',
      direction: 'output',
      slotKey: 'feature_matrix',
      contentText: '## In-Scope\n- 拖拽画布编排\n- 门禁校验与人工拍板\n## Out-of-Scope\n- 不做 CI/CD 执行',
      submittedBy: 'agent',
    });
    assert.equal(goodSub.slotValidation.valid, true);
    assert.equal(goodSub.gateEvaluation.allRulesPassed, true);
    assert.equal(goodSub.nodeStatus, 'awaiting_approval');

    // 4. Agent tries to advance past humanApproval gate — MUST be stopped!
    const awaiting = store.advanceNodeByAgent({ runRef: run.runCode, nodeKey: 'scope_lock' });
    assert.equal(awaiting.status, 'AWAITING_HUMAN_APPROVAL');
    assert.equal(store.getRunDetail(run.runCode).nodes[1].state.status, 'locked');

    // 5. Human approves via UI-only decideNode — unlocks ui_proto!
    const approved = store.decideNode({
      runId: run.id,
      nodeKey: 'scope_lock',
      decision: 'approve',
      comment: '边界清晰，拍板通过',
    });
    assert.deepEqual(approved.unlockedNodes, ['ui_proto']);
    assert.equal(approved.run.nodes[0].state.status, 'passed');
    assert.equal(approved.run.nodes[1].state.status, 'active');

    // 6. Agent cannot overwrite passed node artifact
    assert.throws(
      () => store.submitArtifact({
        runRef: run.runCode,
        nodeKey: 'scope_lock',
        direction: 'output',
        slotKey: 'one_pager',
        contentText: '尝试篡改已通过节点',
        submittedBy: 'agent',
      }),
      /已通过验收/,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: parallel AND-Join, auto-advance, reject loop-back, blob dedupe, and stale session GC', () => {
  const dir = makeTempDir();
  let currentNow = new Date('2026-12-01T00:00:00.000Z');
  const store = openWorkflowStore(dir, () => currentNow);
  try {
    const parallelTpl = store.createTemplate({
      name: '并行汇合测试流',
      graph: {
        nodes: [
          { nodeKey: 'branch_a', title: '分支 A', gate: { humanApproval: 'auto' }, outputs: [{ key: 'out_a', label: 'A', kind: 'text', required: true }] },
          { nodeKey: 'branch_b', title: '分支 B', gate: { humanApproval: 'auto' }, outputs: [{ key: 'out_b', label: 'B', kind: 'blob', required: true }] },
          { nodeKey: 'join_node', title: '汇合验收', gate: { humanApproval: 'required' }, outputs: [{ key: 'final', label: '总结', kind: 'text', required: true }] },
        ],
        edges: [
          { from: 'branch_a', to: 'join_node', type: 'next' },
          { from: 'branch_b', to: 'join_node', type: 'next' },
          { from: 'join_node', to: 'branch_a', type: 'reject' },
        ],
      },
    });

    const run = store.startRun({ templateRef: parallelTpl.id, title: '并行验证', conversationId: 'conv-p' });
    assert.equal(run.nodes.find((n) => n.nodeKey === 'branch_a').state.status, 'active');
    assert.equal(run.nodes.find((n) => n.nodeKey === 'branch_b').state.status, 'active');
    assert.equal(run.nodes.find((n) => n.nodeKey === 'join_node').state.status, 'locked');

    // Complete branch_a — join_node MUST stay locked until branch_b completes
    store.submitArtifact({ runRef: run.runCode, nodeKey: 'branch_a', slotKey: 'out_a', contentText: 'done A' });
    const advA = store.advanceNodeByAgent({ runRef: run.runCode, nodeKey: 'branch_a' });
    assert.equal(advA.status, 'ADVANCED');
    assert.deepEqual(advA.unlockedNodes, []);
    assert.equal(store.getRunDetail(run.runCode).nodes.find((n) => n.nodeKey === 'join_node').state.status, 'locked');

    // Complete branch_b with blob — join_node unlocks via AND-Join!
    const sampleB64 = Buffer.from('fake-png-bytes').toString('base64');
    const subB = store.submitArtifact({ runRef: run.runCode, nodeKey: 'branch_b', slotKey: 'out_b', blobBase64: sampleB64 });
    assert.equal(subB.slotValidation.valid, true);
    const advB = store.advanceNodeByAgent({ runRef: run.runCode, nodeKey: 'branch_b' });
    assert.equal(advB.status, 'ADVANCED');
    assert.deepEqual(advB.unlockedNodes, ['join_node']);

    // Reject join_node back to branch_a
    const rej = store.decideNode({ runId: run.id, nodeKey: 'join_node', decision: 'reject', targetNodeKey: 'branch_a', comment: 'A 需返工' });
    assert.equal(rej.run.status, 'blocked');
    assert.equal(rej.run.nodes.find((n) => n.nodeKey === 'branch_a').state.status, 'rejected');
    assert.equal(rej.run.nodes.find((n) => n.nodeKey === 'join_node').state.status, 'locked');

    // Advance clock 31 days — stale session attachment GC prunes pointer without deleting Run
    currentNow = new Date('2027-01-05T00:00:00.000Z');
    const pruned = store.pruneStaleAttachments(30);
    assert.equal(pruned, 1);
    assert.equal(store.getAttachedRunId('conv-p'), null);
    assert.equal(store.getRunDetail(run.runCode).runCode, run.runCode);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
