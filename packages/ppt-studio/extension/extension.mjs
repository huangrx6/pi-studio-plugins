import fs from 'node:fs';
import path from 'node:path';
import {
  checkEnvironment,
  rasterizeSvgToPng,
  readDeckFileBase64,
  runBuildAndQa,
  sanitizeSvgMarkup,
} from './builder.mjs';
import { ICON_CATALOG, PROTOTYPE_LIST, PROTOTYPE_META, STYLE_FAMILIES } from './presets.mjs';
import { createPptSectionProjector } from './section-projector.mjs';
import { openPptStore } from './store.mjs';

const STAGE_LABELS = {
  clarify: '需求澄清',
  outline: '大纲待确认',
  style: '风格待锁定',
  trial: '试做待确认',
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
    hasImage: Boolean(slots.image),
    hasImagePrompt: Boolean(slots.imagePrompt),
  };
}

function buildAgentTools(store, { revealPanel, notifyAll, setHint, getBuilding, setBuilding, markGateOpened, getGateOpenedAt }) {
  const deckRefSchema = {
    type: 'string',
    maxLength: 120,
    description: '演示文稿编号（如 PPT-001）或 ID；若当前对话已关联文稿可省略自动解析。',
  };

  return [
    {
      name: 'ppt_get_state',
      description: '读取当前对话关联的演示文稿完整状态（阶段、三道门禁 pendingGate/outlineConfirmed/styleLocked/trialConfirmed、简报、大纲、风格候选与 style.json、幻灯片列表、质检报告）以及本机环境探测结果。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          includeSlidesDetail: { type: 'boolean', default: false },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const targetDeck = store.resolveDeck(args.deckRef, convId);
        if (targetDeck) {
          const openedAt = getGateOpenedAt(targetDeck.id, args.gate);
          if (openedAt && Date.now() - openedAt < 4_000) {
            throw new Error(
              `门禁拦截：你刚刚才提交 ${args.gate} 阶段内容，严禁在同一轮未经用户查看与回复就自行调用 ppt_confirm_gate 解锁！请立即停止工具调用，等待用户在界面点击确认按钮或在下一轮对话回复。`,
            );
          }
        }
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
              pendingGate: activeDeck.pendingGate,
              outlineConfirmed: activeDeck.outlineConfirmed,
              styleLocked: activeDeck.styleLocked,
              trialConfirmed: activeDeck.trialConfirmed,
              revision: activeDeck.revision,
              brief: activeDeck.brief,
              outline: activeDeck.outline,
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
      description: '新建演示文稿并自动关联到当前对话/临时对话，或挂载已有文稿（deckRef，传 null 卸载），同时打开右侧「PPT 工坊」工作台面板。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['create', 'attach', 'detach'], default: 'create' },
          deckRef: { type: ['string', 'null'], maxLength: 120 },
          title: { type: 'string', maxLength: 120 },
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
      description: '写入或更新需求简报与逐页大纲。写入后将自动挂起【大纲确认门禁】：模型必须停止调用后续工具，向用户汇报大纲并等待用户在右侧「大纲」页签点「确认大纲」或在对话回复确认。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          title: { type: 'string', maxLength: 120 },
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
        const targetDeck = store.resolveDeck(args.deckRef, convId);
        if (targetDeck) {
          const openedAt = getGateOpenedAt(targetDeck.id, args.gate);
          if (openedAt && Date.now() - openedAt < 4_000) {
            throw new Error(
              `门禁拦截：你刚刚才提交 ${args.gate} 阶段内容，严禁在同一轮未经用户查看与回复就自行调用 ppt_confirm_gate 解锁！请立即停止工具调用，等待用户在界面点击确认按钮或在下一轮对话回复。`,
            );
          }
        }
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
        const deck = store.setOutline(targetRef, { ...args, byAgent: true }, convId);
        markGateOpened(deck.id, 'outline');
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
          gate: {
            status: 'AWAITING_OUTLINE_APPROVAL',
            actionRequired: 'STOP_AND_WAIT_FOR_USER',
            message: '大纲已同步至右侧「大纲」页签，现已进入人工确认门禁。请停止继续调用 ppt_set_style / ppt_upsert_slides，向用户展示大纲并请其在界面点击「确认大纲」或直接回复确认。',
          },
        });
      },
    },

    {
      name: 'ppt_set_style',
      description: '大纲确认后，推送 2–3 套风格或配色候选方案到右侧「风格」页签供用户实时对比。此工具不会替用户锁定 style.json，推送后必须停止等待用户点选锁定或在对话回复选定方案。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          candidates: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            description: '最多 3 套风格或配色候选方案（色值 6 位 hex 不带 #，无渐变）。',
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
            description: '可选单套建议方案（仍需用户锁定）。',
          },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const targetDeck = store.resolveDeck(args.deckRef, convId);
        if (targetDeck) {
          const openedAt = getGateOpenedAt(targetDeck.id, args.gate);
          if (openedAt && Date.now() - openedAt < 4_000) {
            throw new Error(
              `门禁拦截：你刚刚才提交 ${args.gate} 阶段内容，严禁在同一轮未经用户查看与回复就自行调用 ppt_confirm_gate 解锁！请立即停止工具调用，等待用户在界面点击确认按钮或在下一轮对话回复。`,
            );
          }
        }
        const env = await checkEnvironment();
        const deck = store.setStyle(args.deckRef, { ...args, byAgent: true, recommendedFont: env.recommendedFont }, convId);
        markGateOpened(deck.id, 'style');
        setHint({ deckId: deck.id, tab: 'style', ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        return jsonResult({
          ok: true,
          code: deck.code,
          stage: deck.stage,
          styleLocked: deck.styleLocked,
          candidateCount: deck.styleCandidates.length,
          font: deck.style?.fonts?.title,
          gate: {
            status: 'AWAITING_STYLE_LOCK',
            actionRequired: 'STOP_AND_WAIT_FOR_USER',
            message: '候选风格已同步至右侧「风格」页签（4 张代表页可实时切换预览）。请停止继续生成幻灯片，等待用户点击「锁定 style.json」或在对话中明确选定方案。',
          },
        });
      },
    },

    {
      name: 'ppt_confirm_gate',
      description: '【仅限用户明确回复确认后调用】当用户在对话中直接文字回复同意大纲、选定某套风格（或明确说“你定”）或认可试做结果时，引用用户原话解锁对应门禁（outline / style / trial）。严禁在同一轮未经用户回复的情况下擅自调用！',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['gate', 'userQuote'],
        properties: {
          deckRef: deckRefSchema,
          gate: { type: 'string', enum: ['outline', 'style', 'trial'] },
          userQuote: { type: 'string', minLength: 2, maxLength: 200, description: '用户在最新一轮对话中明确确认或授权的原话摘录。' },
          candidateId: { type: 'string', maxLength: 80, description: 'gate=style 时用户选定的候选 ID 或标签。' },
          style: { type: 'object', description: 'gate=style 且用户自定义风格参数时传入。' },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const targetDeck = store.resolveDeck(args.deckRef, convId);
        if (targetDeck) {
          const openedAt = getGateOpenedAt(targetDeck.id, args.gate);
          if (openedAt && Date.now() - openedAt < 4_000) {
            throw new Error(
              `门禁拦截：你刚刚才提交 ${args.gate} 阶段内容，严禁在同一轮未经用户查看与回复就自行调用 ppt_confirm_gate 解锁！请立即停止工具调用，等待用户在界面点击确认按钮或在下一轮对话回复。`,
            );
          }
        }
        const env = await checkEnvironment();
        const deck = store.confirmGate(args.deckRef, {
          gate: args.gate,
          approved: true,
          candidateId: args.candidateId,
          style: args.style,
          recommendedFont: env.recommendedFont,
        }, convId);
        const nextTab = args.gate === 'outline' ? 'style' : 'slides';
        setHint({ deckId: deck.id, tab: nextTab, ts: Date.now() });
        notifyAll();
        return jsonResult({
          ok: true,
          code: deck.code,
          gateUnlocked: args.gate,
          stage: deck.stage,
          pendingGate: deck.pendingGate,
          outlineConfirmed: deck.outlineConfirmed,
          styleLocked: deck.styleLocked,
          trialConfirmed: deck.trialConfirmed,
        });
      },
    },

    {
      name: 'ppt_upsert_slides',
      description: '按 12 个标准原型写入、局部更新、重排或删除幻灯片。受三道物理门禁保护：大纲未确认/风格未锁定时自动拒绝；大纲超过 6 页且试做未确认时最多写 6 页核心代表页，试做后须停下来等用户拍板再写全量。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          mode: { type: 'string', enum: ['replace', 'append', 'patch', 'delete', 'reorder'], default: 'replace' },
          stageHint: { type: 'string', enum: ['trial', 'full'] },
          slideIndex: { type: 'integer', minimum: 1 },
          order: { type: 'array', items: { type: 'string' } },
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
        const deck = store.upsertSlides(args.deckRef, { ...args, byAgent: true }, convId);
        const focusSlide = args.slideIndex || args.slides?.[0]?.slideIndex || 1;
        setHint({ deckId: deck.id, tab: 'slides', slideIndex: Math.min(focusSlide, Math.max(1, deck.slides.length)), ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();
        const awaitingTrial = deck.pendingGate === 'trial';
        if (awaitingTrial) markGateOpened(deck.id, 'trial');
        return jsonResult({
          ok: true,
          code: deck.code,
          revision: deck.revision,
          stage: deck.stage,
          pendingGate: deck.pendingGate,
          slideCount: deck.slides.length,
          slides: deck.slides.map((s, idx) => summarizeSlide(s, idx)),
          ...(awaitingTrial ? {
            gate: {
              status: 'AWAITING_TRIAL_APPROVAL',
              actionRequired: 'BUILD_QA_THEN_STOP_AND_WAIT_FOR_USER',
              message: `已完成 ${deck.slides.length} 页试做（大纲共 ${deck.outline.length} 页）。请先跑 ppt_build_and_qa 验证试做页，然后停下来等待用户在「幻灯片」页签点击「试做满意，解锁全量」或回复确认后再补全剩余页面。`,
            },
          } : {}),
        });
      },
    },

    {
      name: 'ppt_create_visual',
      description: '为指定幻灯片（如 cover / split）配置高质量配图，彻底消除“图示区域”空框。支持 3 种模式：(1) svg（首选，无生图模型时用已锁 style.json 色板绘制简洁语义 SVG 架构/概念/信息图，插件自动转为高清 PNG 嵌入 PPT）；(2) localPath（直接导入工作区已有真实截图或图片）；(3) imagePrompt（需要摄影/3D 艺术图时写入中英生图提示词卡片，用户在界面一键复制生图并上传替换）。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['slideIndex', 'mode'],
        properties: {
          deckRef: deckRefSchema,
          slideIndex: { type: 'integer', minimum: 1, description: '目标页码（1-based）。' },
          mode: { type: 'string', enum: ['svg', 'localPath', 'imagePrompt'] },
          name: { type: 'string', maxLength: 60, description: '素材文件名（不含扩展名）。' },
          svg: { type: 'string', maxLength: 80000, description: 'mode=svg 时的完整 <svg> 源码（建议 viewBox="0 0 960 640"，使用锁定配色与 PingFang SC 字体）。' },
          localPath: { type: 'string', maxLength: 500, description: 'mode=localPath 时的本机绝对图片路径。' },
          imagePrompt: { type: 'string', maxLength: 1200, description: 'mode=imagePrompt 时的中英双语生图提示词（含风格、构图、主色与比例）。' },
          visualNote: { type: 'string', maxLength: 120, description: '图片标题或简要图注。' },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const deck = store.resolveDeck(args.deckRef, convId);
        if (!deck) throw new Error('当前会话尚未关联演示文稿');
        if (args.slideIndex < 1 || args.slideIndex > deck.slides.length) {
          throw new Error(`页码 ${args.slideIndex} 超出范围（当前共 ${deck.slides.length} 页）`);
        }

        const dir = store.deckDir(deck.id);
        const baseName = args.name || `slide-${args.slideIndex}-visual`;
        let patchSlots = {};
        let rasterInfo = null;

        if (args.mode === 'svg') {
          const cleanSvg = sanitizeSvgMarkup(args.svg);
          const savedSvg = store.saveRawAsset(deck.id, {
            filename: `${baseName}.svg`,
            buffer: Buffer.from(cleanSvg, 'utf8'),
          });
          const pngRel = savedSvg.relPath.replace(/\.svg$/i, '.png');
          const pngFull = path.join(dir, pngRel);
          rasterInfo = await rasterizeSvgToPng(savedSvg.fullPath, pngFull, 1600);
          patchSlots = {
            image: rasterInfo.ok ? pngRel : savedSvg.relPath,
            imageSvg: savedSvg.relPath,
            ...(args.visualNote ? { visualNote: args.visualNote } : {}),
            ...(args.imagePrompt ? { imagePrompt: args.imagePrompt } : {}),
          };
        } else if (args.mode === 'localPath') {
          if (!args.localPath || !fs.existsSync(args.localPath)) {
            throw new Error(`本地图片不存在：${args.localPath}`);
          }
          const buf = fs.readFileSync(args.localPath);
          const saved = store.saveRawAsset(deck.id, {
            filename: path.basename(args.localPath),
            buffer: buf,
          });
          patchSlots = {
            image: saved.relPath,
            ...(args.visualNote ? { visualNote: args.visualNote } : {}),
          };
        } else if (args.mode === 'imagePrompt') {
          if (!args.imagePrompt?.trim()) {
            throw new Error('imagePrompt 模式必须提供生图提示词');
          }
          patchSlots = {
            imagePrompt: args.imagePrompt.trim(),
            visualNote: args.visualNote || '已生成 AI 生图提示词，可在界面一键复制并上传成图',
          };
        }

        const updated = store.upsertSlides(deck.id, {
          mode: 'patch',
          slideIndex: args.slideIndex,
          slides: [{ slideIndex: args.slideIndex, slots: patchSlots }],
          byAgent: false,
        }, convId);
        setHint({ deckId: updated.id, tab: 'slides', slideIndex: args.slideIndex, ts: Date.now() });
        safeReveal(revealPanel, convId);
        notifyAll();

        return jsonResult({
          ok: true,
          code: updated.code,
          slideIndex: args.slideIndex,
          mode: args.mode,
          image: patchSlots.image || null,
          rasterized: rasterInfo?.ok ?? false,
          rasterMethod: rasterInfo?.method ?? null,
          imagePrompt: patchSlots.imagePrompt || null,
        });
      },
    },

    {
      name: 'ppt_build_and_qa',
      description: '在插件私有目录构建 .pptx 并运行三层质检（10.1 测量层、10.5 文案与 OOXML 校验、10.2 LibreOffice PNG 与 2× 四象限图）。返回诊断与图片路径。',
      executionMode: 'sequential',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deckRef: deckRefSchema,
          renderVisual: { type: 'boolean', default: true },
          markReady: { type: 'boolean', default: false },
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
          setHint({ deckId: updated.id, tab: updated.pendingGate === 'trial' ? 'slides' : 'qa', ts: Date.now() });
          notifyAll();
          return jsonResult({
            ok: true,
            code: updated.code,
            stage: updated.stage,
            pendingGate: updated.pendingGate,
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
  const gateOpenedAt = new Map();
  let lastHint = null;
  let envSnapshot = null;

  const markGateOpened = (deckId, gate) => gateOpenedAt.set(`${deckId}:${gate}`, Date.now());
  const getGateOpenedAt = (deckId, gate) => gateOpenedAt.get(`${deckId}:${gate}`) || 0;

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
      : deck.pendingGate
      ? 'warning'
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
        markGateOpened,
        getGateOpenedAt,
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
              const updated = store.setOutline(params.deckId, { ...params, byAgent: false }, convId);
              notifyAll();
              return updated;
            }
            case 'confirmGate': {
              const env = await checkEnvironment();
              const updated = store.confirmGate(params.deckId, {
                gate: params.gate,
                approved: params.approved !== false,
                candidateId: params.candidateId,
                style: params.style,
                recommendedFont: env.recommendedFont,
              }, convId);
              notifyAll();
              return updated;
            }
            case 'setStyle': {
              const env = await checkEnvironment();
              const updated = store.setStyle(params.deckId, { ...params, byAgent: false, recommendedFont: env.recommendedFont }, convId);
              notifyAll();
              return updated;
            }
            case 'upsertSlides': {
              const updated = store.upsertSlides(params.deckId, { ...params, byAgent: false }, convId);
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
              const needsBuild = format === 'pdf'
                ? (!deck.buildMeta?.pdfRelPath || deck.qa?.deckRevision !== deck.revision)
                : (!deck.buildMeta?.pptxRelPath || deck.qa?.deckRevision !== deck.revision);
              if (needsBuild) {
                const { qa, buildMeta } = await runBuildAndQa(deck, deckDir, { renderVisual: format === 'pdf' });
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
