const STAGE_LABEL = {
  clarify: '需求澄清',
  outline: '大纲待你确认',
  style: '风格待你锁定',
  trial: '试做待你确认',
  full: '全量制作',
  ready: '已就绪交付',
};

const GATE_HINT = {
  outline: '当前卡在【大纲确认门禁】：不要继续推送风格或写幻灯片，等待用户在右侧「大纲」页签点确认或在对话回复确认。',
  style: '当前卡在【风格锁定门禁】：不要写幻灯片，先用 ppt_set_style 推送 2–3 套候选并等待用户在「风格」页签锁定 style.json。',
  trial: '当前卡在【试做确认门禁】：大纲超 6 页，须等用户审阅 4–6 页试做并确认后才能补全全量页面。',
};

/**
 * Projects a compact (<= 170 tokens) context block ONLY when the current
 * conversation (regular or temporary) has an attached deck. Unattached chats get null (0 tokens).
 */
export function createPptSectionProjector(store) {
  return {
    renderForConversation(conversationId) {
      if (!conversationId) return null;
      const deckId = store.getAttachedDeckId(conversationId);
      if (!deckId) return null;
      const deck = store.getDeck(deckId);
      if (!deck) return null;

      const stageText = STAGE_LABEL[deck.stage] || deck.stage;
      const styleText = deck.style
        ? `${deck.style.name}${deck.styleLocked ? '（已锁定）' : '（待锁定）'}`
        : '未设定';
      const qaText = deck.qa
        ? `测量错 ${deck.qa.measure?.errorCount ?? '?'} / 结构${deck.qa.structure?.passed ? '通过' : '未过'} / 视觉${deck.qa.visual?.rendered ? '已渲染' : '降级'}`
        : '未构建';
      const gateLine = deck.pendingGate ? `- ⚠️ ${GATE_HINT[deck.pendingGate]}` : '- 门禁：已全部放行，可继续补全或质检';

      return [
        `[PPT 工坊关联文稿 ${deck.code}「${deck.title}」]`,
        `- 阶段：${stageText} | 大纲：${deck.outline.length}页${deck.outlineConfirmed ? '✓' : '待确认'} | 风格：${styleText} | 幻灯片：${deck.slides.length}页 | 质检：${qaText}`,
        gateLine,
        `- 配图：无生图模型时优先用 ppt_create_visual(svg) 生成主题配色矢量图自动转高清 PNG，或写入 imagePrompt 提示词卡。`,
      ].join('\n');
    },
  };
}
