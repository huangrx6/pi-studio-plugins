import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extMod = await import(pathToFileURL(path.join(ROOT, 'packages/ppt-studio/extension/extension.mjs')).href);

function toolMap(ext) {
  return new Map(ext.durableExtension.tools.map((t) => [t.name, t]));
}

function parseResult(res) {
  assert.ok(Array.isArray(res?.output) && res.output[0]?.type === 'text');
  return JSON.parse(res.output[0].text);
}

test('ppt-studio v1.1: 3 physical human gates, regular/temp chat handoff, SVG visual pipeline, and real build & QA', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ppt-studio-v11-'));
  const revealed = [];
  const ext = extMod.activate({
    dataDirectory: tmpDir,
    revealPanel: (panelId, sessionId) => revealed.push({ panelId, sessionId }),
  });

  try {
    const tools = toolMap(ext);
    const section = ext.durableExtension.sections[0];
    const regularConv = '1042';
    const tempConv = 'temp-ephemeral-session-abc';
    const controller = new AbortController();

    // 1. Unattached conversations get 0-token section injection
    assert.equal(section.render({ conversationId: regularConv }), null);
    assert.equal(section.render({ conversationId: tempConv }), null);

    // 2. Create deck inside a temporary chat (non-numeric ID)
    const created = parseResult(await tools.get('ppt_create_or_attach').execute({
      action: 'create',
      title: 'FY2026 Q4 业务复盘',
      author: '经营分析组',
      brief: {
        purpose: '季度经营评审',
        audience: '管理层',
        occasion: '现场演讲',
        coreMessage: '收入稳健增长，下季度聚焦两条高转化主路径',
      },
    }, { conversationId: tempConv }));

    assert.equal(created.ok, true);
    assert.equal(created.code, 'PPT-001');
    assert.ok(revealed.length >= 1 && revealed[0].panelId === 'studio');

    // Regular chat attaches the same deck
    const attached = parseResult(await tools.get('ppt_create_or_attach').execute({
      action: 'attach',
      deckRef: 'PPT-001',
    }, { conversationId: regularConv }));
    assert.equal(attached.code, 'PPT-001');

    // 3. Gate 1: ppt_set_outline saves outline in UNCONFIRMED state and blocks style/slides
    const outline8 = [
      { title: '把增长做成可复制的系统', coreMessage: '开场结论', prototype: 'cover', dataNote: '内部评审' },
      { title: '三件必须先讲清楚的事', coreMessage: '结构分化', prototype: 'points', dataNote: '经营纪要' },
      { title: '产品架构全景拆解', coreMessage: '三大能力解耦', prototype: 'split', dataNote: 'SVG 架构图' },
      { title: '关键业务指标达成总览', coreMessage: '营收与留存稳健', prototype: 'stats', dataNote: '财务看板' },
      { title: '各季度收入结构趋势', coreMessage: '订阅占比 74%', prototype: 'chart', dataNote: '经营快报' },
      { title: '两种推进方案对比', coreMessage: '聚焦两条主链路', prototype: 'compare', dataNote: '实验评估' },
      { title: '四阶段落地路线图', coreMessage: '节奏明确', prototype: 'process', dataNote: '排期表' },
      { title: '下季度行动清单', coreMessage: '锁定责任人', prototype: 'closing', dataNote: '决议' },
    ];
    const outlineRes = parseResult(await tools.get('ppt_set_outline').execute({
      outline: outline8,
    }, { conversationId: regularConv }));
    assert.equal(outlineRes.outlineConfirmed, false);
    assert.equal(outlineRes.gate.status, 'AWAITING_OUTLINE_APPROVAL');

    // Physical Gate 1 block: agent CANNOT push style or write slides before outline approval!
    await assert.rejects(
      () => tools.get('ppt_set_style').execute({
        candidates: [{ label: '方案 A', style: { name: '方案 A' } }],
      }, { conversationId: regularConv }),
      /门禁拦截：大纲尚未经用户确认/,
    );
    await assert.rejects(
      () => tools.get('ppt_upsert_slides').execute({
        mode: 'replace',
        slides: [{ prototype: 'cover', slots: { title: '偷跑页' } }],
      }, { conversationId: regularConv }),
      /门禁拦截：大纲尚未经用户确认/,
    );

    // User approves outline via privileged UI RPC
    await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: regularConv, signal: controller.signal },
      'confirmGate',
      { deckId: created.id, gate: 'outline', approved: true },
    );

    // 4. Gate 2: ppt_set_style pushes 2 candidates WITHOUT locking, blocks slides until user locks
    const styleRes = parseResult(await tools.get('ppt_set_style').execute({
      candidates: [
        {
          id: 'navy',
          label: '深海蓝 · 琥珀金',
          tagline: '沉稳商务',
          style: {
            name: '商务稳重 · 深海蓝',
            colors: { bg: 'FFFFFF', surface: 'F4F6F9', border: 'DCE3EC', text: '1F2937', muted: '64748B', primary: '1B365D', secondary: '3B6EA5', accent: 'D97706' },
          },
        },
        {
          id: 'teal',
          label: '青瓷 · 湖蓝',
          tagline: '清新通透',
          style: {
            name: '自然清新 · 青瓷',
            colors: { bg: 'FFFFFF', surface: 'F0F9F8', border: 'CDE7E4', text: '1B2A2B', muted: '5B7477', primary: '0F766E', secondary: '0284C7', accent: 'EA580C' },
          },
        },
      ],
    }, { conversationId: regularConv }));
    assert.equal(styleRes.styleLocked, false);
    assert.equal(styleRes.gate.status, 'AWAITING_STYLE_LOCK');

    // Agent CANNOT write slides before user locks style.json
    await assert.rejects(
      () => tools.get('ppt_upsert_slides').execute({
        mode: 'replace',
        slides: [{ prototype: 'cover', slots: { title: '未锁风格偷跑' } }],
      }, { conversationId: regularConv }),
      /门禁拦截：风格规格 style\.json 尚未经用户锁定/,
    );

    // Agent CANNOT self-approve style in the same turn (<4s cooldown)
    await assert.rejects(
      () => tools.get('ppt_confirm_gate').execute({
        gate: 'style',
        userQuote: '模型企图同轮自解锁',
        candidateId: 'navy',
      }, { conversationId: regularConv }),
      /严禁在同一轮未经用户查看与回复就自行调用 ppt_confirm_gate/,
    );

    // User locks chosen style via privileged UI RPC (0ms instant unlock!)
    const styleConfirmed = await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: regularConv, signal: controller.signal },
      'confirmGate',
      { deckId: created.id, gate: 'style', approved: true, candidateId: 'navy' },
    );
    assert.equal(styleConfirmed.styleLocked, true);

    // 5. Gate 3: outline has 8 slides (>6), so agent CANNOT skip trial and write all 8 slides at once!
    const eightDummySlides = outline8.map((o) => ({ prototype: 'statement', slots: { title: o.title, statement: o.coreMessage } }));
    await assert.rejects(
      () => tools.get('ppt_upsert_slides').execute({ mode: 'replace', slides: eightDummySlides }, { conversationId: regularConv }),
      /门禁拦截：当前大纲共 8 页，严禁跳过试做直接生成全量/,
    );

    // Agent writes 4 trial slides (<=6) — succeeds and enters AWAITING_TRIAL_APPROVAL
    const trialRes = parseResult(await tools.get('ppt_upsert_slides').execute({
      mode: 'replace',
      slides: [
        {
          prototype: 'cover',
          slots: {
            eyebrow: 'FY2026 Q4',
            title: '把增长做成可复制的系统',
            subtitle: '核心指标、卡点与下季度聚焦动作',
            meta: '经营分析组 · 15 分钟',
          },
        },
        {
          prototype: 'points',
          slots: {
            title: '三件必须先讲清楚的事',
            source: '经营分析会纪要',
            items: [
              { icon: 'fa/FaChartLine', heading: '增长仍在', body: '收入同比 +18%，但新客效率走弱。' },
              { icon: 'fa/FaUsers', heading: '结构在变', body: '老客复购托住了基本盘。' },
              { icon: 'fa/FaFlag', heading: '下季只攻一点', body: '把预算集中到转化最高的两条路径。' },
            ],
          },
        },
        {
          prototype: 'split',
          slots: {
            title: '产品架构全景拆解',
            heading: '三大能力清晰解耦',
            bullets: ['文档解析独立服务', '知识库资产沉淀', '问答溯源到原文'],
            source: '架构评审',
          },
        },
        {
          prototype: 'closing',
          slots: {
            title: '谢谢聆听，欢迎评审',
            subtitle: '确认优先级后下周一启动第一轮灰度',
            contact: '经营分析组',
            nextSteps: ['本周五前锁定核心渠道预算配比', '两周后对齐首轮转化复盘数据'],
          },
        },
      ],
    }, { conversationId: regularConv }));
    assert.equal(trialRes.slideCount, 4);
    assert.equal(trialRes.pendingGate, 'trial');
    assert.equal(trialRes.gate.status, 'AWAITING_TRIAL_APPROVAL');

    // 6. Test 4-tier visual pipeline: SVG -> PNG rasterization on slide 3 & imagePrompt on slide 1
    const svgVis = parseResult(await tools.get('ppt_create_visual').execute({
      slideIndex: 3,
      mode: 'svg',
      name: 'arch-diagram',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640"><rect width="960" height="640" rx="20" fill="#F4F6F9"/><rect x="80" y="180" width="220" height="240" rx="14" fill="#1B365D"/><rect x="370" y="180" width="220" height="240" rx="14" fill="#3B6EA5"/><rect x="660" y="180" width="220" height="240" rx="14" fill="#D97706"/></svg>',
      visualNote: '三层解耦架构示意',
    }, { conversationId: regularConv }));
    assert.equal(svgVis.ok, true);
    assert.ok(svgVis.image && svgVis.image.startsWith('assets/'));
    if (svgVis.rasterized && svgVis.image.endsWith('.png')) {
      const pngBuf = fs.readFileSync(path.join(tmpDir, 'decks', created.id, svgVis.image));
      const pngW = pngBuf.readUInt32BE(16);
      const pngH = pngBuf.readUInt32BE(20);
      assert.ok(pngW > pngH, `expected cropped landscape PNG from 960x640 SVG, got ${pngW}x${pngH}`);
    }

    const promptVis = parseResult(await tools.get('ppt_create_visual').execute({
      slideIndex: 1,
      mode: 'imagePrompt',
      imagePrompt: 'Minimalist architectural editorial cover illustration, deep navy #1B365D and warm amber #D97706, clean geometric glass layers, 16:9',
    }, { conversationId: regularConv }));
    assert.equal(promptVis.ok, true);
    assert.ok(promptVis.imagePrompt.includes('#1B365D'));

    // 7. Build & QA on trial slides
    const envState = parseResult(await tools.get('ppt_get_state').execute({}, { conversationId: regularConv }));
    const qaRes = parseResult(await tools.get('ppt_build_and_qa').execute({
      renderVisual: true,
    }, { conversationId: regularConv }));
    assert.equal(qaRes.ok, true);
    assert.ok(qaRes.pptxBytes > 10_000);
    assert.equal(qaRes.structure.ooxmlPassed, true);
    if (envState.env.depsOk) {
      assert.equal(qaRes.measure.errorCount, 0, `trial measure issues: ${JSON.stringify(qaRes.measure.issues)}`);
      assert.equal(qaRes.structure.passed, true);
      assert.equal(qaRes.passed, true);
    }

    // 8. User approves trial gate -> unlocks full deck (>6 slides)
    await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: regularConv, signal: controller.signal },
      'confirmGate',
      { deckId: created.id, gate: 'trial', approved: true },
    );
    const fullRes = parseResult(await tools.get('ppt_upsert_slides').execute({
      mode: 'replace',
      slides: eightDummySlides,
    }, { conversationId: regularConv }));
    assert.equal(fullRes.slideCount, 8);
    assert.equal(fullRes.pendingGate, null);
  } finally {
    ext.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ppt-studio all 12 prototypes (with redesigned cover) pass build, 0-error measurement, and OOXML validation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ppt-12proto-'));
  const ext = extMod.activate({ dataDirectory: tmpDir });
  try {
    const tools = toolMap(ext);
    const conv = 'temp-12-proto-check';
    const controller = new AbortController();
    const { PROTOTYPE_LIST, PROTOTYPE_META } = await import(
      pathToFileURL(path.join(ROOT, 'packages/ppt-studio/extension/presets.mjs')).href
    );

    const created = parseResult(await tools.get('ppt_create_or_attach').execute({
      action: 'create',
      title: '12 原型全量回归验证',
      author: 'QA',
    }, { conversationId: conv }));

    // Lock style via UI privileged RPC
    await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: conv, signal: controller.signal },
      'confirmGate',
      { deckId: created.id, gate: 'style', approved: true },
    );

    const allSlides = PROTOTYPE_LIST.map((proto) => ({
      prototype: proto,
      slots: structuredClone(PROTOTYPE_META[proto].defaultSlots),
    }));

    const upRes = parseResult(await tools.get('ppt_upsert_slides').execute({
      mode: 'replace',
      slides: allSlides,
    }, { conversationId: conv }));
    assert.equal(upRes.slideCount, 12);

    const envState = parseResult(await tools.get('ppt_get_state').execute({}, { conversationId: conv }));
    const qaRes = parseResult(await tools.get('ppt_build_and_qa').execute({
      renderVisual: false,
    }, { conversationId: conv }));

    assert.equal(qaRes.ok, true);
    assert.ok(qaRes.pptxBytes > 10_000);
    assert.equal(qaRes.structure.ooxmlPassed, true, `12-proto OOXML issues: ${JSON.stringify(qaRes.structure)}`);
    if (envState.env.depsOk) {
      assert.equal(qaRes.measure.errorCount, 0, `12-proto measure issues: ${JSON.stringify(qaRes.measure.issues)}`);
      assert.equal(qaRes.structure.passed, true, `12-proto structure issues: ${JSON.stringify(qaRes.structure)}`);
      assert.equal(qaRes.passed, true);
    }
  } finally {
    ext.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
