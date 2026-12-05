const STAGE_LABEL = {
  clarify: '需求澄清',
  outline: '大纲待确认',
  style: '风格待锁定',
  trial: '原型试做',
  full: '全量制作',
  ready: '已就绪交付',
};

/**
 * Projects a compact (<= 160 tokens) context block ONLY when the current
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
        ? `${deck.style.name}${deck.styleLocked ? '（已锁定 style.json）' : '（未锁定）'}`
        : '未设定';
      const qaText = deck.qa
        ? `测量错误 ${deck.qa.measure?.errorCount ?? '?'} / 结构${deck.qa.structure?.passed ? '通过' : '未过'} / 视觉${deck.qa.visual?.rendered ? '已渲染' : '待渲染'}`
        : '尚未构建质检';

      return [
        `[PPT 工坊已关联文稿 ${deck.code}「${deck.title}」]`,
        `- 阶段：${stageText} | 大纲：${deck.outline.length} 页${deck.outlineConfirmed ? '（已确认）' : ''} | 幻灯片：${deck.slides.length} 页`,
        `- 风格：${styleText}`,
        `- 质检：${qaText}`,
        `- 协作提示：优先使用 ppt_get_state / ppt_set_outline / ppt_set_style / ppt_upsert_slides / ppt_build_and_qa 直接驱动右侧「PPT 工坊」工作台，不要手改坐标或散落临时文件到项目仓库。`,
      ].join('\n');
    },
  };
}
