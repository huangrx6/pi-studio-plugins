import { checkEnvironment, readDeckFileBase64, runBuildAndQa } from './builder.mjs';
import { ICON_CATALOG, PROTOTYPE_LIST, PROTOTYPE_META, STYLE_FAMILIES } from './presets.mjs';
import { createPptSectionProjector } from './section-projector.mjs';
import { openPptStore } from './store.mjs';

const STAGE_LABELS = {
  clarify: '需求澄清',
  outline: '大纲待确认',
  style: '风格待锁定',
  trial: '原型试做',
  full: '全量制作',
  ready: '已就绪交付',
};

function jsonResult(value) {
  return { output: [{ type: 'text', text: JSON.stringify(value) }] };
}

function resolveConversationId(api, context) {
  const id = api?.conversationId ?? context?.durableSessionId ?? context?.sessionId ?? null;
  if (id === null || id === undefined || String(id).trim() === '') return null;
  return String(id);
}

function safeReveal(revealPanel, conversationId) {
  if (typeof revealPanel !== 'function') return;
  try {
    const num = /^[1-9]\d*$/.test(String(conversationId ?? '')) ? Number(conversationId) : undefined;
    if (num !== undefined) revealPanel('studio', num);
    else revealPanel('studio');
  } catch {
    // ignore host reveal errors in headless/test runs
  }
}

function summarizeSlide(slide, index) {
  const slots = slide?.slots || {};
  const title = slots.title || slots.statement || slots.quote || `第 ${index + 1} 页`;
  return {
    slideIndex: index + 1,
    id: slide.id,
    prototype: slide.prototype,
    title: String(title).slice(0, 80),
  };
}

function buildAgentTools(store, { revealPanel, notifyAll, setHint, getBuilding, setBuilding }) {
  const deckRefSchema = {
    type: 'string',
    maxLength: 120,
    description: '演示文稿编号（如 PPT-001）或 ID；若当前对话已关联文稿可省略自动解析。',
  };

  return [
    {
      name: 'ppt_get_state',
      description: '读取当前对话关联的演示文稿完整状态（阶段、简报、大纲、风格候选/已锁 style.json、幻灯片列表、质检报告）、全部历史文稿清单以及本机运行环境（推荐中文字体、Python 依赖与 LibreOffice 可用性）。常规对话与临时对话均可调用。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          includeSlidesDetail: { type: 'boolean', default: false, description: '是否返回每页完整 slots JSON（修订内容时设为 true）。' },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const env = await checkEnvironment();
        const decks = store.listDecks();
        const activeDeck = args.deckRef
          ? store.getDeck(args.deckRef)
          : (convId ? store.resolveDeck(null, convId) : null);

        return jsonResult({
          conversationId: convId,
          env: {
            recommendedFont: env.recommendedFont,
            pythonOk: env.pythonOk,
            depsOk: env.depsOk,
            sofficeAvailable: env.sofficeAvailable,
            pdftoppmAvailable: env.pdftoppmAvailable,
          },
          totalDecks: decks.length,
          decks,
          attachedDeckId: convId ? store.getAttachedDeckId(convId) : null,
          activeDeck: activeDeck
            ? {
              id: activeDeck.id,
              code: activeDeck.code,
              title: activeDeck.title,
              author: activeDeck.author,
              stage: activeDeck.stage,
              revision: activeDeck.revision,
              brief: activeDeck.brief,
              outline: activeDeck.outline,
              outlineConfirmed: activeDeck.outlineConfirmed,
              styleLocked: activeDeck.styleLocked,
              style: activeDeck.style,
              styleCandidates: activeDeck.styleCandidates.map((c) => ({ id: c.id, label: c.label, tagline: c.tagline })),
              slides: args.includeSlidesDetail
                ? activeDeck.slides
                : activeDeck.slides.map((s, idx) => summarizeSlide(s, idx)),
              qa: activeDeck.qa
                ? {
                  passed: activeDeck.qa.passed,
                  measureErrors: activeDeck.qa.measure?.errorCount ?? 0,
                  measureIssues: (activeDeck.qa.measure?.issues || []).slice(0, 20),
                  structurePassed: activeDeck.qa.structure?.passed ?? false,
                  visualRendered: activeDeck.qa.visual?.rendered ?? false,
                  visualDegradedReason: activeDeck.qa.visual?.degradedReason || '',
                  renderedPages: (activeDeck.qa.visual?.pages || []).map((p) => p.absPath),
                  quadrants: activeDeck.qa.visual?.quadrants || {},
                }
                : null,
              buildMeta: activeDeck.buildMeta,
            }
            : null,
        });
      },
    },

    {
      name: 'ppt_create_or_attach',
      description: '新建演示文稿并自动关联到当前对话/临时对话，或挂载已有文稿（传入 deckRef，传 null 表示卸载），并自动打开右侧「PPT 工坊」工作台面板。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['create', 'attach', 'detach'], default: 'create' },
          deckRef: { type: ['string', 'null'], maxLength: 120, description: 'action=attach 时填写文稿编号（如 PPT-001）或 ID。' },
          title: { type: 'string', maxLength: 120, description: 'action=create 时的演示文稿标题。' },
          author: { type: 'string', maxLength: 80 },
          brief: {
            type: 'object',
            properties: {
              purpose: { type: 'string', maxLength: 200 },
              audience: { type: 'string', maxLength: 200 },
              occasion: { type: 'string', maxLength: 120 },
              durationOrPages: { type: 'string', maxLength: 80 },
              coreMessage: { type: 'string', maxLength: 300 },
              materialsSummary: { type: 'string', maxLength: 400 },
            },
          },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const action = args.action || (args.deckRef ? 'attach' : 'create');

        if (action === 'detach') {
          if (convId) store.attachDeck(convId, null);
          notifyAll();
          return jsonResult({ ok: true, attachedDeckId: null });
        }

        let deck;
        if (action === 'attach') {
          if (!args.deckRef) throw new Error('attach 模式需要提供 deckRef');
          deck = store.getDeck(args.deckRef);
          if (!deck) throw new Error(`未找到演示文稿：${args.deckRef}`);
          if (convId) store.attachDeck(convId, deck.id);
        } else {
          const env = await checkEnvironment();
          deck = store.createDeck({
            title: args.title || '未命名演示文稿',
            author: args.author || '',
            brief: args.brief || {},
            recommendedFont: env.recommendedFont,
            conversationId: convId,
          });
        }

        setHint({ deckId: deck.id, tab: deck.slides.length > 0 ? 'slides' : 'outline', ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        return jsonResult({
          ok: true,
          id: deck.id,
          code: deck.code,
          title: deck.title,
          stage: deck.stage,
          recommendedFont: deck.style?.fonts?.title || 'PingFang SC',
        });
      },
    },

    {
      name: 'ppt_set_outline',
      description: '写入或更新需求简报与逐页大纲（每页一个核心信息、唯一版式原型与数据来源说明），并自动在右侧面板「大纲」视图呈现供用户确认。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          title: { type: 'string', maxLength: 120 },
          author: { type: 'string', maxLength: 80 },
          confirmed: { type: 'boolean', description: '快路径或用户已确认大纲时传 true。' },
          brief: {
            type: 'object',
            properties: {
              purpose: { type: 'string', maxLength: 200 },
              audience: { type: 'string', maxLength: 200 },
              occasion: { type: 'string', maxLength: 120 },
              durationOrPages: { type: 'string', maxLength: 80 },
              coreMessage: { type: 'string', maxLength: 300 },
              materialsSummary: { type: 'string', maxLength: 400 },
            },
          },
          outline: {
            type: 'array',
            maxItems: 40,
            items: {
              type: 'object',
              required: ['title', 'prototype'],
              properties: {
                id: { type: 'string', maxLength: 64 },
                title: { type: 'string', maxLength: 120 },
                coreMessage: { type: 'string', maxLength: 400 },
                prototype: { type: 'string', enum: [...PROTOTYPE_LIST] },
                dataNote: { type: 'string', maxLength: 200 },
              },
            },
          },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const env = await checkEnvironment();
        let targetRef = args.deckRef;
        if (!targetRef && !store.resolveDeck(null, convId)) {
          const created = store.createDeck({
            title: args.title || '未命名演示文稿',
            author: args.author || '',
            recommendedFont: env.recommendedFont,
            conversationId: convId,
          });
          targetRef = created.id;
        }
        const deck = store.setOutline(targetRef, args, convId);
        setHint({ deckId: deck.id, tab: 'outline', ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        return jsonResult({
          ok: true,
          code: deck.code,
          title: deck.title,
          stage: deck.stage,
          outlineCount: deck.outline.length,
          outlineConfirmed: deck.outlineConfirmed,
        });
      },
    },

    {
      name: 'ppt_set_style',
      description: '提交最多 3 套风格或配色候选方案到「风格」视图供用户对比点选（4 张代表页实时渲染），或在风格已确定/快路径时直接锁定唯一真源 style.json。色值须为 6 位 hex 不带 #。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          lock: { type: 'boolean', default: false, description: '是否立即锁定 style.json（快路径或用户确认选定后传 true）。' },
          unlock: { type: 'boolean', default: false, description: '用户明确同意修改已锁风格时传 true。' },
          candidates: {
            type: 'array',
            maxItems: 3,
            description: '最多 3 套风格/配色候选方案，用于插件内实时对比预览。',
            items: {
              type: 'object',
              required: ['label', 'style'],
              properties: {
                id: { type: 'string', maxLength: 64 },
                label: { type: 'string', maxLength: 80 },
                tagline: { type: 'string', maxLength: 140 },
                style: { type: 'object' },
              },
            },
          },
          style: {
            type: 'object',
            description: '当前选中的 style.json 规格（含 name/colors/fonts/motif/rules）。',
          },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const env = await checkEnvironment();
        const deck = store.setStyle(args.deckRef, { ...args, recommendedFont: env.recommendedFont }, convId);
        setHint({ deckId: deck.id, tab: 'style', ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        return jsonResult({
          ok: true,
          code: deck.code,
          stage: deck.stage,
          styleLocked: deck.styleLocked,
          styleName: deck.style?.name || '',
          candidateCount: deck.styleCandidates.length,
          font: deck.style?.fonts?.title,
        });
      },
    },

    {
      name: 'ppt_upsert_slides',
      description: '按 12 个标准原型（cover/section/statement/points/split/stats/chart/compare/process/table/quote/closing）写入、追加、局部修改、重排或删除幻灯片。严格校验槽位上限（如 points≤4、table≤8 行），严禁手改坐标。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          mode: { type: 'string', enum: ['replace', 'append', 'patch', 'delete', 'reorder'], default: 'replace' },
          stageHint: { type: 'string', enum: ['trial', 'full'] },
          slideIndex: { type: 'integer', minimum: 1, description: 'mode=patch 或 delete 时的 1-based 页码。' },
          order: { type: 'array', items: { type: 'string' }, description: 'mode=reorder 时的完整页面 ID 列表。' },
          slides: {
            type: 'array',
            maxItems: 50,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                slideIndex: { type: 'integer', minimum: 1 },
                prototype: { type: 'string', enum: [...PROTOTYPE_LIST] },
                slots: { type: 'object' },
                replaceSlots: { type: 'boolean' },
                notes: { type: 'string', maxLength: 1000 },
              },
            },
          },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const deck = store.upsertSlides(args.deckRef, args, convId);
        const focusSlide = args.slideIndex || args.slides?.[0]?.slideIndex || 1;
        setHint({ deckId: deck.id, tab: 'slides', slideIndex: Math.min(focusSlide, Math.max(1, deck.slides.length)), ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        return jsonResult({
          ok: true,
          code: deck.code,
          revision: deck.revision,
          stage: deck.stage,
          slideCount: deck.slides.length,
          slides: deck.slides.map((s, idx) => summarizeSlide(s, idx)),
        });
      },
    },

    {
      name: 'ppt_build_and_qa',
      description: '在插件私有目录构建 .pptx 并运行三层质检：10.1 测量层（measure_pptx.py）、10.5 结构与文案校验（validate.py + slide_text.py），以及本机具备 LibreOffice+Poppler 时的 10.2 整页 PNG 与 2× 四象限图渲染。返回精确报错与渲染图路径。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          renderVisual: { type: 'boolean', default: true, description: '若本机支持 LibreOffice，是否同时渲染 PDF、整页 PNG 与四象限图。' },
          markReady: { type: 'boolean', default: false, description: '当用户已确认全量结果且质检通过时可标记为 ready。' },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const deck = store.resolveDeck(args.deckRef, convId);
        if (!deck) throw new Error('当前会话尚未关联演示文稿');
        if (getBuilding(deck.id)) throw new Error('该文稿正在构建质检中，请稍候');

        setBuilding(deck.id, true);
        safeReveal(revealPanel, convId);
        notifyAll();
        try {
          const deckDir = store.syncDeckFiles(deck);
          const { qa, buildMeta } = await runBuildAndQa(deck, deckDir, {
            renderVisual: args.renderVisual !== false,
          });
          const updated = store.saveBuildAndQa(deck.id, { qa, buildMeta, markReady: Boolean(args.markReady) });
          setHint({ deckId: updated.id, tab: 'qa', ts: Date.now() });
          notifyAll();
          return jsonResult({
            ok: true,
            code: updated.code,
            stage: updated.stage,
            pptxPath: buildMeta.pptxAbsPath,
            pptxBytes: buildMeta.pptxBytes,
            pdfPath: buildMeta.pdfAbsPath,
            passed: qa.passed,
            measure: {
              passed: qa.measure.passed,
              errorCount: qa.measure.errorCount,
              warningCount: qa.measure.warningCount,
              issues: qa.measure.issues.slice(0, 30),
            },
            structure: {
              passed: qa.structure.passed,
              textPassed: qa.structure.textPassed,
              ooxmlPassed: qa.structure.ooxmlPassed,
              textWarnings: qa.structure.textWarnings,
              ooxmlErrors: qa.structure.ooxmlErrors,
            },
            visual: {
              available: qa.visual.available,
              rendered: qa.visual.rendered,
              degradedReason: qa.visual.degradedReason,
              pages: qa.visual.pages.map((p) => ({ slide: p.slide, path: p.absPath })),
              quadrantsCount: Object.values(qa.visual.quadrants || {}).reduce((acc, arr) => acc + arr.length, 0),
            },
          });
        } finally {
          setBuilding(deck.id, false);
          notifyAll();
        }
      },
    },
  ];
}

export function activate(context) {
  const store = openPptStore(context.dataDirectory);
  const projector = createPptSectionProjector(store);
  const subscribers = new Set();
  const buildingDecks = new Set();
  const selectedDeckBySession = new Map();
  let lastHint = null;
  let envSnapshot = null;

  void checkEnvironment().then((env) => {
    envSnapshot = env;
    notifyAll();
  });

  function notifyAll() {
    for (const refresh of subscribers) {
      try { refresh(); } catch { /* ignore */ }
    }
  }

  function resolvePanelDeck(convId) {
    const decks = store.listDecks();
    const attachedId = convId ? store.getAttachedDeckId(convId) : null;
    const pinnedId = convId ? selectedDeckBySession.get(convId) : selectedDeckBySession.get('__global__');
    const candidateId = pinnedId || attachedId || decks[0]?.id || null;
    const activeDeck = candidateId ? store.getDeck(candidateId) : null;
    return { decks, attachedId, activeDeck: activeDeck || (decks[0] ? store.getDeck(decks[0].id) : null) };
  }

  function buildMainSnapshot(ctx = {}) {
    const convId = resolveConversationId(null, ctx);
    const { decks, attachedId, activeDeck } = resolvePanelDeck(convId);
    return {
      viewData: {
        conversationId: convId,
        attachedDeckId: attachedId,
        decks,
        activeDeck,
        building: activeDeck ? buildingDecks.has(activeDeck.id) : false,
        env: envSnapshot || {
          recommendedFont: process.platform === 'darwin' ? 'PingFang SC' : 'Microsoft YaHei',
          pythonOk: false,
          depsOk: false,
          sofficeAvailable: false,
          pdftoppmAvailable: false,
        },
        styleFamilies: STYLE_FAMILIES,
        prototypeMeta: PROTOTYPE_META,
        iconCatalog: ICON_CATALOG,
        uiHint: lastHint,
      },
    };
  }

  function buildChipSnapshot(ctx = {}) {
    const convId = resolveConversationId(null, ctx);
    if (!convId) return [{ kind: 'text', text: 'PPT：未挂载' }];
    const deckId = store.getAttachedDeckId(convId);
    if (!deckId) return [{ kind: 'text', text: 'PPT：未挂载' }];
    const deck = store.getDeck(deckId);
    if (!deck) return [{ kind: 'text', text: 'PPT：未挂载' }];

    const errCount = deck.qa?.measure?.errorCount;
    const tone = buildingDecks.has(deck.id)
      ? 'info'
      : errCount > 0
      ? 'error'
      : deck.qa?.passed
      ? 'success'
      : 'accent';
    const stageText = STAGE_LABELS[deck.stage] || deck.stage;
    const detailText = `${deck.title.slice(0, 18)} · ${deck.slides.length}页 · ${stageText}`;
    return [
      { kind: 'badge', label: deck.code, tone },
      { kind: 'text', text: detailText },
    ];
  }

  const subscribeWith = (builder) => (ctx, publish) => {
    const refresh = () => {
      if (!ctx.signal?.aborted) publish(builder(ctx));
    };
    refresh();
    subscribers.add(refresh);
    return () => {
      subscribers.delete(refresh);
    };
  };

  return {
    durableExtension: {
      name: 'studio.ppt-studio',
      tools: buildAgentTools(store, {
        revealPanel: context.revealPanel,
        notifyAll,
        setHint: (hint) => { lastHint = hint; },
        getBuilding: (id) => buildingDecks.has(id),
        setBuilding: (id, flag) => {
          if (flag) buildingDecks.add(id);
          else buildingDecks.delete(id);
        },
      }),
      sections: [
        {
          key: 'ppt-studio-active-deck',
          tag: false,
          render(input) {
            return projector.renderForConversation(input?.conversationId);
          },
        },
      ],
    },
    dataSources: {
      'ppt-data': {
        read: buildMainSnapshot,
        subscribe: subscribeWith(buildMainSnapshot),
        async invoke(ctx, method, params = {}) {
          ctx.signal?.throwIfAborted();
          const convId = resolveConversationId(null, ctx);
          const sessionKey = convId || '__global__';

          switch (method) {
            case 'refreshEnv': {
              envSnapshot = await checkEnvironment(true);
              notifyAll();
              return envSnapshot;
            }
            case 'createDeck': {
              const env = await checkEnvironment();
              const deck = store.createDeck({
                title: params.title || '未命名演示文稿',
                author: params.author || '',
                brief: params.brief || {},
                recommendedFont: env.recommendedFont,
                conversationId: convId,
                sample: Boolean(params.sample),
              });
              selectedDeckBySession.set(sessionKey, deck.id);
              lastHint = { deckId: deck.id, tab: params.sample ? 'slides' : 'outline', slideIndex: 1, ts: Date.now() };
              notifyAll();
              return deck;
            }
            case 'selectDeck': {
              const deck = store.getDeck(params.deckId || params.deckRef);
              if (!deck) throw new Error('目标文稿不存在');
              selectedDeckBySession.set(sessionKey, deck.id);
              if (convId && params.attach !== false) {
                store.attachDeck(convId, deck.id);
              }
              notifyAll();
              return deck;
            }
            case 'attachSession': {
              if (!convId) throw new Error('当前面板未关联活动对话，请先在对话中打开或点击「临时对话」');
              const attached = store.attachDeck(convId, params.deckId ?? null);
              if (attached) selectedDeckBySession.set(sessionKey, attached.id);
              notifyAll();
              return { attachedDeckId: attached?.id || null };
            }
            case 'renameDeck': {
              const updated = store.renameDeck(params.deckId, params.title, params.author);
              notifyAll();
              return updated;
            }
            case 'deleteDeck': {
              const res = store.deleteDeck(params.deckId);
              if (selectedDeckBySession.get(sessionKey) === res.deletedId) {
                selectedDeckBySession.delete(sessionKey);
              }
              notifyAll();
              return res;
            }
            case 'setOutline': {
              const updated = store.setOutline(params.deckId, params, convId);
              notifyAll();
              return updated;
            }
            case 'setStyle': {
              const env = await checkEnvironment();
              const updated = store.setStyle(params.deckId, { ...params, recommendedFont: env.recommendedFont }, convId);
              notifyAll();
              return updated;
            }
            case 'upsertSlides': {
              const updated = store.upsertSlides(params.deckId, params, convId);
              notifyAll();
              return updated;
            }
            case 'uploadAsset': {
              const saved = store.saveAsset(params.deckId, {
                filename: params.filename,
                dataUrl: params.dataUrl,
              });
              return saved;
            }
            case 'getAssetDataUrl': {
              const dataUrl = store.readAssetDataUrl(params.deckId, params.assetPath);
              return { dataUrl };
            }
            case 'buildAndQa': {
              const deck = store.getDeck(params.deckId) || store.resolveDeck(null, convId);
              if (!deck) throw new Error('请先选择要构建的演示文稿');
              if (buildingDecks.has(deck.id)) throw new Error('正在构建质检中，请稍候');
              buildingDecks.add(deck.id);
              notifyAll();
              try {
                const deckDir = store.syncDeckFiles(deck);
                const { qa, buildMeta } = await runBuildAndQa(deck, deckDir, {
                  renderVisual: params.renderVisual !== false,
                });
                const updated = store.saveBuildAndQa(deck.id, { qa, buildMeta });
                notifyAll();
                return updated;
              } finally {
                buildingDecks.delete(deck.id);
                notifyAll();
              }
            }
            case 'getRenderedImage': {
              const deck = store.getDeck(params.deckId);
              if (!deck) throw new Error('文稿不存在');
              const file = readDeckFileBase64(store.deckDir(deck.id), params.relPath);
              return { dataUrl: file.dataUrl, bytes: file.bytes };
            }
            case 'exportFile': {
              const deck = store.getDeck(params.deckId);
              if (!deck) throw new Error('文稿不存在');
              const format = params.format === 'pdf' ? 'pdf' : 'pptx';
              const deckDir = store.syncDeckFiles(deck);
              if (format === 'pptx' && (!deck.buildMeta?.pptxRelPath || deck.qa?.deckRevision !== deck.revision)) {
                const { qa, buildMeta } = await runBuildAndQa(deck, deckDir, { renderVisual: false });
                store.saveBuildAndQa(deck.id, { qa, buildMeta });
                notifyAll();
              }
              const rel = format === 'pdf' ? 'qa/deck.pdf' : 'deck.pptx';
              const file = readDeckFileBase64(deckDir, rel);
              const safeTitle = String(deck.title || deck.code).replace(/[<>:"/\\|?*]/g, '-').slice(0, 80);
              return {
                filename: `${safeTitle}.${format}`,
                mime: file.mime,
                bytes: file.bytes,
                base64: file.base64,
              };
            }
            default:
              throw new Error(`未知操作：${method}`);
          }
        },
      },
      'ppt-chip-data': {
        read: buildChipSnapshot,
        subscribe: subscribeWith(buildChipSnapshot),
      },
    },
    dispose() {
      store.close();
    },
  };
}
