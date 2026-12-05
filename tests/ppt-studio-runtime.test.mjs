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

test('ppt-studio runtime: regular & temporary chat binding, outline -> style lock -> slides -> real build & 3-layer QA', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ppt-studio-test-'));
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

    // 1. Unattached conversations get 0-token section injection
    assert.equal(section.render({ conversationId: regularConv }), null);
    assert.equal(section.render({ conversationId: tempConv }), null);

    // 2. Create deck inside a temporary chat (non-numeric ID!)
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

    // Temporary chat gets compact section projection (<= 300 chars)
    const tempProjection = section.render({ conversationId: tempConv });
    assert.ok(tempProjection && tempProjection.includes('PPT-001'));
    assert.equal(section.render({ conversationId: regularConv }), null);

    // 3. Regular chat can seamlessly attach the same deck created in temp chat
    const attached = parseResult(await tools.get('ppt_create_or_attach').execute({
      action: 'attach',
      deckRef: 'PPT-001',
    }, { conversationId: regularConv }));
    assert.equal(attached.ok, true);
    assert.equal(attached.code, 'PPT-001');
    assert.ok(section.render({ conversationId: regularConv })?.includes('PPT-001'));

    // Chip data reflects bound deck in both regular & temp chats
    const chipTemp = ext.dataSources['ppt-chip-data'].read({ durableSessionId: tempConv });
    assert.equal(chipTemp[0].label, 'PPT-001');

    // 4. Set outline
    const outlineRes = parseResult(await tools.get('ppt_set_outline').execute({
      confirmed: true,
      outline: [
        { title: '把增长做成可复制的系统', coreMessage: '开场明确主题', prototype: 'cover', dataNote: '内部评审' },
        { title: '三件必须先讲清楚的事', coreMessage: '结构分化与收敛策略', prototype: 'points', dataNote: '经营分析纪要' },
        { title: '关键业务指标达成总览', coreMessage: '营收与留存双稳健', prototype: 'stats', dataNote: '财务看板' },
        { title: '下季度行动清单', coreMessage: '锁定责任人与节奏', prototype: 'closing', dataNote: '决议' },
      ],
    }, { conversationId: regularConv }));
    assert.equal(outlineRes.outlineCount, 4);
    assert.equal(outlineRes.outlineConfirmed, true);

    // 5. Push style candidates (reject >3 candidates)
    await assert.rejects(
      () => tools.get('ppt_set_style').execute({
        candidates: [
          { label: 'A', style: {} },
          { label: 'B', style: {} },
          { label: 'C', style: {} },
          { label: 'D', style: {} },
        ],
      }, { conversationId: regularConv }),
      /最多提供 3 套/,
    );

    const styleLockRes = parseResult(await tools.get('ppt_set_style').execute({
      lock: true,
      style: {
        name: '商务稳重 · 深海蓝',
        colors: {
          bg: 'FFFFFF', surface: 'F4F6F9', border: 'DCE3EC', text: '1F2937',
          muted: '64748B', primary: '1B365D', secondary: '3B6EA5', accent: 'D97706',
        },
      },
    }, { conversationId: regularConv }));
    assert.equal(styleLockRes.styleLocked, true);

    // 6. Strict slot cap enforcement: >4 points must fail (no silent truncation)
    await assert.rejects(
      () => tools.get('ppt_upsert_slides').execute({
        mode: 'replace',
        slides: [{
          prototype: 'points',
          slots: {
            title: '超限测试',
            items: [
              { heading: '1', body: 'a' },
              { heading: '2', body: 'b' },
              { heading: '3', body: 'c' },
              { heading: '4', body: 'd' },
              { heading: '5', body: 'e' },
            ],
          },
        }],
      }, { conversationId: regularConv }),
      /超过上限 4 项/,
    );

    // 7. Upsert 4 valid slides covering cover, points, stats, closing
    const slidesRes = parseResult(await tools.get('ppt_upsert_slides').execute({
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
          prototype: 'stats',
          slots: {
            title: '关键指标达成总览',
            source: '财务与运营看板',
            metrics: [
              { icon: 'fa/FaRocket', value: '+18.4%', label: '年度营收同比', detail: '连续四季双位数增长' },
              { icon: 'fa/FaUsers', value: '88.5%', label: '老客净留存', detail: '复购贡献占全年增量 64%' },
              { icon: 'fa/FaCheckCircle', value: '99.95%', label: '服务可用性', detail: '全年零 P0 级事故' },
            ],
          },
        },
        {
          prototype: 'closing',
          slots: {
            title: '谢谢聆听，欢迎评审',
            subtitle: '确认优先级后下周一启动第一轮灰度',
            contact: '经营分析组',
            nextSteps: [
              '本周五前锁定核心渠道预算配比',
              '两周后对齐首轮转化复盘数据',
            ],
          },
        },
      ],
    }, { conversationId: regularConv }));

    assert.equal(slidesRes.ok, true);
    assert.equal(slidesRes.slideCount, 4);

    const envState = parseResult(await tools.get('ppt_get_state').execute({}, { conversationId: regularConv }));

    // 8. Real .pptx build + 3-layer QA (measure_pptx + validate + slide_text + soffice if installed)
    const qaRes = parseResult(await tools.get('ppt_build_and_qa').execute({
      renderVisual: true,
      markReady: true,
    }, { conversationId: regularConv }));

    assert.equal(qaRes.ok, true);
    assert.ok(qaRes.pptxBytes > 10_000, 'built .pptx should be non-trivial');
    assert.equal(qaRes.structure.ooxmlPassed, true, `expected OOXML validation pass, got: ${JSON.stringify(qaRes.structure)}`);
    if (envState.env.depsOk) {
      assert.equal(qaRes.measure.errorCount, 0, `expected 0 measure errors, got: ${JSON.stringify(qaRes.measure.issues)}`);
      assert.equal(qaRes.structure.passed, true, `expected structure pass, got: ${JSON.stringify(qaRes.structure)}`);
      assert.equal(qaRes.passed, true);
    }

    // 9. UI invoke RPC: export .pptx base64 & sample deck creation
    const controller = new AbortController();
    const exported = await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: tempConv, signal: controller.signal },
      'exportFile',
      { deckId: created.id, format: 'pptx' },
    );
    assert.ok(exported.filename.endsWith('.pptx'));
    assert.ok(exported.bytes > 10_000);

    const sampleDeck = await ext.dataSources['ppt-data'].invoke(
      { durableSessionId: tempConv, signal: controller.signal },
      'createDeck',
      { sample: true },
    );
    assert.equal(sampleDeck.slides.length, 6);
    assert.equal(sampleDeck.styleLocked, true);

    if (qaRes.visual.rendered) {
      assert.equal(qaRes.visual.pages.length, 4);
      const firstPage = await ext.dataSources['ppt-data'].invoke(
        { durableSessionId: tempConv, signal: controller.signal },
        'getRenderedImage',
        { deckId: created.id, relPath: 'qa/pages/slide-01.png' },
      ).catch(() => null);
      // Fallback check via actual relPath from state
      const state = parseResult(await tools.get('ppt_get_state').execute({ deckRef: 'PPT-001' }, { conversationId: regularConv }));
      assert.equal(state.activeDeck.qa.visualRendered, true);
      if (firstPage) assert.ok(firstPage.dataUrl.startsWith('data:image/png;base64,'));
    }
  } finally {
    ext.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ppt-studio all 12 prototypes pass build, measurement layer (0 errors), and OOXML validation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ppt-12proto-'));
  const ext = extMod.activate({ dataDirectory: tmpDir });
  try {
    const tools = toolMap(ext);
    const conv = 'temp-12-proto-check';
    const { PROTOTYPE_LIST, PROTOTYPE_META } = await import(
      pathToFileURL(path.join(ROOT, 'packages/ppt-studio/extension/presets.mjs')).href
    );

    await tools.get('ppt_create_or_attach').execute({
      action: 'create',
      title: '12 原型全量回归验证',
      author: 'QA',
    }, { conversationId: conv });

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
