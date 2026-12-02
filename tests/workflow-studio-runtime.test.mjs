import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { activate } from '../packages/workflow-studio/extension/extension.mjs';

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'pi-workflow-runtime-'));
}

function parseToolOutput(res) {
  return JSON.parse(res.output[0].text);
}

test('M2: extension manifest tools match runtime 1:1 and never expose human decideNode to LLM', async () => {
  const dir = makeTempDir();
  const manifest = JSON.parse(
    readFileSync(
      path.resolve('/Users/huangrx6/Documents/workspace/project-personal/pi-studio-plugins/packages/workflow-studio/extension/pi-studio.extension.json'),
      'utf8',
    ),
  );
  const ext = activate({ dataDirectory: dir });
  try {
    const manifestToolNames = manifest.contributes.tools.map((t) => t.name).sort();
    const runtimeToolNames = ext.durableExtension.tools.map((t) => t.name).sort();
    assert.deepEqual(runtimeToolNames, manifestToolNames);
    assert.equal(runtimeToolNames.length, 8);
    assert.ok(!runtimeToolNames.some((n) => n.includes('decide') || n.includes('approve')));
  } finally {
    ext.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: end-to-end tool loop, 0-token unattached section, <=180-token attached section, and temp-chat handoff', async () => {
  const dir = makeTempDir();
  const ext = activate({ dataDirectory: dir });
  const tools = new Map(ext.durableExtension.tools.map((t) => [t.name, t]));
  const section = ext.durableExtension.sections[0];
  const controller = new AbortController();
  const snapshots = [];

  try {
    const unsubscribe = ext.dataSources['workflow-data'].subscribe(
      { durableSessionId: 'conv-regular', cwd: '/tmp/my-repo', signal: controller.signal },
      (snap) => snapshots.push(snap),
    );
    assert.equal(snapshots.length, 1);

    // 1. Unattached conversation receives 0 tokens (undefined)
    assert.equal(section.render({ conversationId: 'conv-regular' }), undefined);
    assert.equal(section.render({ conversationId: 'conv-temp-99' }), undefined);

    // 2. Agent lists templates & starts a run in conv-regular
    const tplRes = parseToolOutput(await tools.get('workflow_list_templates').execute({}, { conversationId: 'conv-regular' }));
    assert.equal(tplRes.total, 3);

    const startRes = parseToolOutput(
      await tools.get('workflow_start_run').execute(
        { templateRef: 'new-project-0-1', title: '订单中心重构', tags: ['backend'] },
        { conversationId: 'conv-regular' },
      ),
    );
    assert.equal(startRes.runCode, 'WF-001');
    assert.equal(startRes.attached, true);
    assert.ok(snapshots.length >= 2, 'live subscriber should receive push after tool mutation');

    // 3. Attached conversation receives compact section (<= 360 chars ≈ <= 180 tokens); unattached temp chat still 0 tokens!
    const injected = section.render({ conversationId: 'conv-regular' });
    assert.ok(typeof injected === 'string' && injected.includes('WF-001'));
    assert.ok(injected.length <= 360, `section too long (${injected.length} chars)`);
    assert.equal(section.render({ conversationId: 'conv-temp-99' }), undefined);

    // 4. Chip data source reflects attached run
    const chip = ext.dataSources['workflow-chip-data'].read({ durableSessionId: 'conv-regular' });
    assert.equal(chip[0].label, 'WF-001');

    // 5. Submit all required artifacts for scope_lock
    await tools.get('workflow_submit_artifact').execute(
      { direction: 'input', slotKey: 'raw_idea', contentText: '将老旧订单中心拆分为高可用异步架构并补齐监控。' },
      { conversationId: 'conv-regular' },
    );
    await tools.get('workflow_submit_artifact').execute(
      {
        direction: 'output',
        slotKey: 'one_pager',
        contentText: '产品一页纸：重构订单核心链路，将峰值 P99 从 480ms 压降至 65ms，并保证对外 OpenAPI 100% 向前兼容与灰度平滑切换。',
      },
      { conversationId: 'conv-regular' },
    );
    await tools.get('workflow_submit_artifact').execute(
      {
        direction: 'output',
        slotKey: 'feature_matrix',
        contentText: '## In-Scope\n- 订单创建异步化\n- 幂等与对账补偿\n## Out-of-Scope\n- 不改结算财务报表',
      },
      { conversationId: 'conv-regular' },
    );

    // 6. Agent cannot bypass humanApproval gate
    const adv = parseToolOutput(await tools.get('workflow_advance_node').execute({}, { conversationId: 'conv-regular' }));
    assert.equal(adv.status, 'AWAITING_HUMAN_APPROVAL');

    // 7. Human approves via UI RPC -> unlocks ui_proto
    const decided = ext.dataSources['workflow-data'].invoke(
      { durableSessionId: 'conv-regular', signal: controller.signal },
      'decideNode',
      { runId: startRes.runId, nodeKey: 'scope_lock', decision: 'approve', comment: '范围清晰，拍板' },
    );
    assert.deepEqual(decided.unlockedNodes, ['ui_proto']);

    // 8. Temporary chat (no workspace!) discovers & attaches WF-001, gets full overview, then detaches
    const runsInTemp = parseToolOutput(await tools.get('workflow_list_runs').execute({}, { conversationId: 'conv-temp-99' }));
    assert.equal(runsInTemp.runs[0].runCode, 'WF-001');

    await tools.get('workflow_attach_run').execute({ runRef: 'WF-001' }, { conversationId: 'conv-temp-99' });
    const tempSection = section.render({ conversationId: 'conv-temp-99' });
    assert.ok(tempSection.includes('ui_proto'));

    const overview = parseToolOutput(await tools.get('workflow_get_overview').execute({}, { conversationId: 'conv-temp-99' }));
    assert.equal(overview.metrics.passedNodes, 1);
    assert.equal(overview.metrics.humanApprovalCount, 1);

    await tools.get('workflow_attach_run').execute({ runRef: null }, { conversationId: 'conv-temp-99' });
    assert.equal(section.render({ conversationId: 'conv-temp-99' }), undefined);

    unsubscribe();
  } finally {
    ext.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
