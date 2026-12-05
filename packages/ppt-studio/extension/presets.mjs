/**
 * Official ppt-authoring (pptx-studio) presets, 12-prototype contracts,
 * strict style.json / content.json validators, and curated sample deck.
 */

export const DECK_STAGES = Object.freeze([
  'clarify',
  'outline',
  'style',
  'trial',
  'full',
  'ready',
]);

export const PROTOTYPE_LIST = Object.freeze([
  'cover',
  'section',
  'statement',
  'points',
  'split',
  'stats',
  'chart',
  'compare',
  'process',
  'table',
  'quote',
  'closing',
]);

export const PROTOTYPE_META = Object.freeze({
  cover: {
    id: 'cover',
    label: '封面',
    short: '封面',
    description: '主标题、副标题、眉标与元信息，右侧配主视觉图或几何母题',
    defaultSlots: {
      eyebrow: 'FY2026 专题汇报',
      title: '演示文稿主标题',
      subtitle: '一句话概括本场核心观点与收益',
      meta: '汇报团队 · 20 分钟',
    },
  },
  section: {
    id: 'section',
    label: '章节过渡',
    short: '章节',
    description: '主色深底章节编号 + 章节标题与导语',
    defaultSlots: {
      number: '01',
      title: '第一部分：现状与核心问题',
      subtitle: '先对齐关键指标，再拆解结构性机会',
    },
  },
  statement: {
    id: 'statement',
    label: '大字结论',
    short: '结论',
    description: '单页一句醒目结论与支撑论据',
    defaultSlots: {
      title: '核心判断',
      statement: '增长放缓不是流量见顶，而是转化结构错配。',
      supporting: '过去三个季度自然流量维持 +14%，但中段激活漏斗流失扩大了 9 个百分点。',
      source: '季度经营分析',
    },
  },
  points: {
    id: 'points',
    label: '要点卡片',
    short: '要点',
    description: '3–4 张等宽要点卡片（最多 4 项），配圆形图标母题',
    maxItems: 4,
    defaultSlots: {
      title: '三项最关键的突破动作',
      source: '项目复盘纪要',
      items: [
        { icon: 'fa/FaChartLine', heading: '聚焦高转化路径', body: '将 70% 投放预算收敛至 ROI 最高的两条自然增长渠道。' },
        { icon: 'fa/FaUsers', heading: '重塑首日引导', body: '将新客首次核心动作完成时间从 8 分钟缩短至 90 秒。' },
        { icon: 'fa/FaFlag', heading: '建立周度复盘', body: '以留存与净收入为主指标，替代单一获客数量考核。' },
      ],
    },
  },
  split: {
    id: 'split',
    label: '图文分栏',
    short: '分栏',
    description: '左文右图或左图右文（6+6 列），最多 6 条要点',
    maxBullets: 6,
    defaultSlots: {
      title: '架构升级后的核心变化',
      imageSide: 'right',
      heading: '端到端延迟下降 62%',
      bullets: [
        '热点元数据全面下沉至边缘缓存层',
        '同步阻塞调用改为异步事件编排',
        '峰值并发下的尾延迟 P99 稳定在 120ms 内',
      ],
      icon: 'fa/FaLayerGroup',
      visualNote: '可在此上传系统架构图或界面截图',
      source: '压测基线报告',
    },
  },
  stats: {
    id: 'stats',
    label: '大数字指标',
    short: '指标',
    description: '2–4 个核心指标卡（最多 4 项）',
    maxMetrics: 4,
    defaultSlots: {
      title: '关键业务指标达成情况',
      source: '财务与运营看板',
      metrics: [
        { icon: 'fa/FaRocket', value: '+24.6%', label: '年度营收同比', detail: '超额完成年度目标 4.6 个百分点' },
        { icon: 'fa/FaUsers', value: '86.2%', label: '核心客户留存', detail: '续约周期缩短 12 天' },
        { icon: 'fa/FaCheckCircle', value: '99.95%', label: '服务可用性', detail: '全年零 P0 级线上事故' },
      ],
    },
  },
  chart: {
    id: 'chart',
    label: '图表洞察',
    short: '图表',
    description: '原生柱图/条形图/折线图/饼图/环形图 + 右侧关键洞察',
    defaultSlots: {
      title: '各季度收入结构趋势（亿元）',
      chartType: 'col',
      stacked: false,
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [
        { name: '订阅收入', values: [3.2, 3.8, 4.5, 5.4] },
        { name: '专业服务', values: [1.4, 1.5, 1.6, 1.9] },
      ],
      takeawayTitle: '关键洞察',
      takeaways: [
        '订阅收入全年复合增长 68%，占比提升至 74%',
        'Q4 企业级大单集中交付带动季度新高',
        '专业服务维持稳步增长并有效撬动续费',
      ],
      source: 'FY2026 经营快报',
    },
  },
  compare: {
    id: 'compare',
    label: '多列对比',
    short: '对比',
    description: '2–3 列方案/现状对比，支持单列高亮推荐',
    minColumns: 2,
    maxColumns: 3,
    defaultSlots: {
      title: '两种推进方案对比评估',
      source: '技术评审委员会',
      columns: [
        {
          tag: '现有方案',
          heading: '渐进式局部优化',
          highlight: false,
          points: ['改造范围小、上线周期 2 周', '无法解决跨库事务瓶颈', '长期维护成本持续上升'],
        },
        {
          tag: '推荐方案',
          heading: '统一核心服务重构',
          highlight: true,
          points: ['一次性收敛 4 套冗余状态机', '研发交付效率提升 2 倍', '支持未来 3 年多租户扩展'],
        },
      ],
    },
  },
  process: {
    id: 'process',
    label: '流程时间线',
    short: '流程',
    description: '3–6 步横向阶段流程（最多 6 步）',
    maxSteps: 6,
    defaultSlots: {
      title: '下季度四阶段落地路线图',
      source: '项目排期表',
      steps: [
        { step: '01', icon: 'fa/FaCompass', heading: '需求锁定', detail: '完成核心指标口径与边界评审' },
        { step: '02', icon: 'fa/FaDraftingCompass', heading: '方案验证', detail: '选取 2 个标杆业务灰度试跑' },
        { step: '03', icon: 'fa/FaCogs', heading: '全量上线', detail: '自动化迁移存量数据与监控告警' },
        { step: '04', icon: 'fa/FaTrophy', heading: '复盘固化', detail: '沉淀标准手册并交付业务团队' },
      ],
    },
  },
  table: {
    id: 'table',
    label: '数据表格',
    short: '表格',
    description: '结构化数据表（超过 8 行必须拆页）',
    maxRows: 8,
    defaultSlots: {
      title: '各业务线关键里程碑核对',
      headers: ['业务线', '负责人', '当前进度', '目标节点', '风险状态'],
      rows: [
        ['核心交易', '研发一组', '85%', 'Q1 末', '低'],
        ['数据平台', '架构团队', '70%', 'Q2 中', '中（依赖上游）'],
        ['增长中台', '产品二组', '92%', '本月内', '低'],
        ['安全合规', '安全组', '100%', '已完成', '无'],
      ],
      note: '注：进度口径以灰度环境验收通过为准。',
      source: 'PMO 周报',
    },
  },
  quote: {
    id: 'quote',
    label: '引言页',
    short: '引言',
    description: '居中大字引言与出处署名',
    defaultSlots: {
      quote: '优秀的架构不是增加更多概念，而是让正确的事自然发生。',
      author: '技术委员会',
      role: '年度工程原则',
    },
  },
  closing: {
    id: 'closing',
    label: '结尾行动',
    short: '结尾',
    description: '主色底谢幕标题 + 右侧下一步行动清单',
    defaultSlots: {
      title: '谢谢聆听，欢迎交流',
      subtitle: '期待在本次评审后即刻启动第一阶段灰度落地',
      contact: '演示团队 · 内部评审版',
      nextSteps: [
        '本周五前确认最终优先级与资源配比',
        '下周一启动核心模块技术评审',
        '两周后交付首轮灰度数据复盘',
      ],
    },
  },
});

export const ICON_CATALOG = Object.freeze([
  { id: 'fa/FaChartLine', label: '趋势增长', group: '数据' },
  { id: 'fa/FaChartBar', label: '柱状分析', group: '数据' },
  { id: 'fa/FaChartPie', label: '占比结构', group: '数据' },
  { id: 'fa/FaDatabase', label: '数据存储', group: '技术' },
  { id: 'fa/FaRocket', label: '高速增长', group: '业务' },
  { id: 'fa/FaUsers', label: '用户团队', group: '业务' },
  { id: 'fa/FaFlag', label: '关键里程碑', group: '管理' },
  { id: 'fa/FaBullseye', label: '精准目标', group: '管理' },
  { id: 'fa/FaCheckCircle', label: '达标完成', group: '状态' },
  { id: 'fa/FaShieldAlt', label: '安全风控', group: '技术' },
  { id: 'fa/FaCogs', label: '引擎流程', group: '技术' },
  { id: 'fa/FaLayerGroup', label: '分层架构', group: '技术' },
  { id: 'fa/FaBolt', label: '高效响应', group: '性能' },
  { id: 'fa/FaClock', label: '周期时效', group: '管理' },
  { id: 'fa/FaLightbulb', label: '洞察创意', group: '策略' },
  { id: 'fa/FaCompass', label: '方向规划', group: '策略' },
  { id: 'fa/FaGlobe', label: '全局生态', group: '业务' },
  { id: 'fa/FaTrophy', label: '核心成果', group: '业务' },
  { id: 'fa/FaCode', label: '研发交付', group: '技术' },
  { id: 'fa/FaStar', label: '核心亮点', group: '状态' },
  { id: 'fa/FaCoins', label: '成本营收', group: '数据' },
  { id: 'fa/FaDraftingCompass', label: '方案设计', group: '策略' },
  { id: 'fa/FaHandshake', label: '协同合作', group: '业务' },
  { id: 'fa/FaExclamationTriangle', label: '风险预警', group: '状态' },
]);

/**
 * 7 official style families from references/styles-and-fonts.md,
 * each with 3 compliant 6-digit hex palettes (no gradients, no '#').
 */
export const STYLE_FAMILIES = Object.freeze([
  {
    id: 'business',
    name: '商务稳重',
    tagline: '沉稳可信，数据层级清晰',
    audience: '财报、年度总结、政企方案、季度复盘',
    motif: '圆形图标底：每个要点与指标模块左上配纯色圆形图标底托',
    palettes: [
      {
        id: 'business-navy',
        label: '深海蓝 · 琥珀金',
        colors: {
          bg: 'FFFFFF', surface: 'F4F6F9', border: 'DCE3EC', text: '1F2937',
          muted: '64748B', primary: '1B365D', secondary: '3B6EA5', accent: 'D97706',
        },
      },
      {
        id: 'business-slate',
        label: '石板蓝 · 碧青',
        colors: {
          bg: 'FFFFFF', surface: 'F1F5F9', border: 'CBD5E1', text: '0F172A',
          muted: '64748B', primary: '1E3A5F', secondary: '0F766E', accent: '0284C7',
        },
      },
      {
        id: 'business-burgundy',
        label: '藏青 · 砖红',
        colors: {
          bg: 'FFFFFF', surface: 'F8F7F6', border: 'E2DFDC', text: '1C1917',
          muted: '6B7280', primary: '22334D', secondary: '4B6584', accent: 'B45309',
        },
      },
    ],
  },
  {
    id: 'minimal',
    name: '极简留白',
    tagline: '白底深灰字，克制通透',
    audience: '学术汇报、产品说明、内部评审',
    motif: '小圆点编号：克制留白与极细边框勾勒结构层次',
    palettes: [
      {
        id: 'minimal-ink',
        label: '墨灰 · 钴蓝点缀',
        colors: {
          bg: 'FFFFFF', surface: 'F8FAFC', border: 'E2E8F0', text: '18181B',
          muted: '71717A', primary: '18181B', secondary: '52525B', accent: '2563EB',
        },
      },
      {
        id: 'minimal-teal',
        label: '纯白 · 澄青',
        colors: {
          bg: 'FFFFFF', surface: 'F7FAFA', border: 'E2E8E8', text: '1E293B',
          muted: '64748B', primary: '111827', secondary: '475569', accent: '0D9488',
        },
      },
      {
        id: 'minimal-coral',
        label: '素白 · 朱砂强调',
        colors: {
          bg: 'FFFFFF', surface: 'FAFAFA', border: 'E5E5E5', text: '171717',
          muted: '737373', primary: '262626', secondary: '525252', accent: 'DC2626',
        },
      },
    ],
  },
  {
    id: 'dark-tech',
    name: '深色科技',
    tagline: '深蓝/炭黑底，冷色高对比',
    audience: '技术发布、AI 方案、系统架构',
    motif: '高对比圆角卡片：冷色数据块与高亮核心指标',
    palettes: [
      {
        id: 'dark-cyan',
        label: '深夜蓝 · 极光青',
        colors: {
          bg: '0B1220', surface: '131E33', border: '233554', text: 'E2E8F0',
          muted: '94A3B8', primary: '38BDF8', secondary: '60A5FA', accent: '22D3EE',
        },
      },
      {
        id: 'dark-indigo',
        label: '炭黑 · 靛蓝紫',
        colors: {
          bg: '0F111A', surface: '191C2B', border: '2A3047', text: 'F1F5F9',
          muted: '94A3B8', primary: '818CF8', secondary: '6366F1', accent: '34D399',
        },
      },
      {
        id: 'dark-emerald',
        label: '暗曜 · 翡翠绿',
        colors: {
          bg: '0C1317', surface: '142026', border: '253842', text: 'E6F1F5',
          muted: '8BA3B0', primary: '10B981', secondary: '38BDF8', accent: 'F59E0B',
        },
      },
    ],
  },
  {
    id: 'fresh-nature',
    name: '自然清新',
    tagline: '轻盈友善，有呼吸感',
    audience: '教育、健康、环保、社区与用户增长',
    motif: '柔和浅底圆角图形，强调亲和力与清晰留白',
    palettes: [
      {
        id: 'nature-sage',
        label: '森绿 · 暖杏',
        colors: {
          bg: 'FFFFFF', surface: 'F2F7F4', border: 'D5E6DC', text: '1F2E27',
          muted: '5F7368', primary: '1B5E42', secondary: '2E8B67', accent: 'D97706',
        },
      },
      {
        id: 'nature-mint',
        label: '青瓷 · 湖蓝',
        colors: {
          bg: 'FFFFFF', surface: 'F0F9F8', border: 'CDE7E4', text: '1B2A2B',
          muted: '5B7477', primary: '0F766E', secondary: '0284C7', accent: 'EA580C',
        },
      },
      {
        id: 'nature-olive',
        label: '橄榄绿 · 赭石',
        colors: {
          bg: 'FFFFFF', surface: 'F6F7F2', border: 'DFE3D3', text: '262B1F',
          muted: '68705C', primary: '3F6212', secondary: '65A30D', accent: 'C2410C',
        },
      },
    ],
  },
  {
    id: 'warm-editorial',
    name: '暖色叙事',
    tagline: '柔和杂志感，画面与观点并重',
    audience: '人文、品牌故事、案例分享',
    motif: '柔和纸感与大留白图框，突出叙事与引言质感',
    palettes: [
      {
        id: 'warm-terracotta',
        label: '暖灰纸 · 陶土红',
        colors: {
          bg: 'FAF8F5', surface: 'F2EDE6', border: 'E2D9CC', text: '292524',
          muted: '78716C', primary: '7C2D12', secondary: '9A3412', accent: 'C2410C',
        },
      },
      {
        id: 'warm-espresso',
        label: '象牙白 · 浓缩咖',
        colors: {
          bg: 'FCFBF9', surface: 'F4EFEA', border: 'E5DDD3', text: '2B2118',
          muted: '7A6A58', primary: '4A3525', secondary: '7C5E44', accent: 'B45309',
        },
      },
      {
        id: 'warm-plum',
        label: '米灰 · 梅子红',
        colors: {
          bg: 'FAF9F8', surface: 'F3EFF1', border: 'E4DCE0', text: '272025',
          muted: '766972', primary: '6B2145', secondary: '9D4B72', accent: 'CA8A04',
        },
      },
    ],
  },
  {
    id: 'bold-contrast',
    name: '大胆撞色',
    tagline: '强视觉冲击，节奏明快',
    audience: '产品发布、营销、开场演讲',
    motif: '高饱和色块分区与超大标题，瞬间抓住注意力',
    palettes: [
      {
        id: 'bold-cobalt',
        label: '电光蓝 · 炽橙',
        colors: {
          bg: 'FFFFFF', surface: 'F3F6FF', border: 'D7E0FF', text: '111827',
          muted: '4B5563', primary: '1D4ED8', secondary: '4F46E5', accent: 'EA580C',
        },
      },
      {
        id: 'bold-crimson',
        label: '锐黑 · 绯红',
        colors: {
          bg: 'FFFFFF', surface: 'F9FAFB', border: 'E5E7EB', text: '111827',
          muted: '4B5563', primary: '111827', secondary: '374151', accent: 'E11D48',
        },
      },
      {
        id: 'bold-violet',
        label: '深紫 · 鲜青',
        colors: {
          bg: 'FFFFFF', surface: 'F5F3FF', border: 'DDD6FE', text: '1E1B4B',
          muted: '5B557E', primary: '5B21B6', secondary: '7C3AED', accent: '0D9488',
        },
      },
    ],
  },
  {
    id: 'oriental-minimal',
    name: '东方留白',
    tagline: '雅致节制，有留白意境',
    audience: '文化、传统主题、品牌礼赠',
    motif: '印章小方块与宣纸留白，沉静克制',
    palettes: [
      {
        id: 'oriental-ink',
        label: '宣纸白 · 墨色 · 朱砂',
        colors: {
          bg: 'FBFBF9', surface: 'F3F2EE', border: 'E0DDD5', text: '1F2421',
          muted: '6B706C', primary: '222A27', secondary: '4A5A54', accent: 'B91C1C',
        },
      },
      {
        id: 'oriental-indigo',
        label: '素宣 · 靛青 · 鎏金',
        colors: {
          bg: 'FAFAF7', surface: 'F1F2EE', border: 'DCDFD7', text: '1D2633',
          muted: '646F7D', primary: '1E3A5F', secondary: '3D5A80', accent: 'B45309',
        },
      },
      {
        id: 'oriental-jade',
        label: '月白 · 黛绿 · 印泥红',
        colors: {
          bg: 'FAFBF9', surface: 'EFF3F0', border: 'D7E0DA', text: '1D2B24',
          muted: '62736A', primary: '204E3E', secondary: '477867', accent: '991B1B',
        },
      },
    ],
  },
]);

export function sanitizeHex6(raw, fallback = '1F2937') {
  const cleaned = String(raw ?? '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return fallback;
  }
  return cleaned.toUpperCase();
}

export function buildDefaultStyle(recommendedFont = 'PingFang SC', familyId = 'business', paletteId = null) {
  const family = STYLE_FAMILIES.find((item) => item.id === familyId) || STYLE_FAMILIES[0];
  const palette = (paletteId && family.palettes.find((item) => item.id === paletteId)) || family.palettes[0];
  return normalizeStyle({
    name: `${family.name} · ${palette.label}`,
    familyId: family.id,
    paletteId: palette.id,
    colors: { ...palette.colors },
    motif: family.motif,
    fonts: {
      title: recommendedFont,
      body: recommendedFont,
      zh: recommendedFont,
      latin: 'Calibri',
    },
  }, recommendedFont);
}

export function normalizeStyle(raw = {}, recommendedFont = 'PingFang SC') {
  const baseFont = String(raw?.fonts?.title || raw?.fonts?.zh || recommendedFont || 'PingFang SC').trim() || 'PingFang SC';
  const bodyFont = String(raw?.fonts?.body || raw?.fonts?.zh || baseFont).trim() || baseFont;
  const latinFont = String(raw?.fonts?.latin || 'Calibri').trim() || 'Calibri';
  const colorsIn = raw?.colors || {};
  const gridIn = raw?.grid || {};
  const rulesIn = raw?.rules || {};

  return {
    name: String(raw?.name || '商务稳重 · 默认方案').trim().slice(0, 80),
    familyId: typeof raw?.familyId === 'string' ? raw.familyId : undefined,
    paletteId: typeof raw?.paletteId === 'string' ? raw.paletteId : undefined,
    size: {
      layout: 'LAYOUT_WIDE',
      width: 13.333,
      height: 7.5,
    },
    grid: {
      columns: 12,
      marginX: Number.isFinite(gridIn.marginX) ? Math.max(0.5, Number(gridIn.marginX)) : 0.6,
      marginTop: Number.isFinite(gridIn.marginTop) ? Math.max(0.5, Number(gridIn.marginTop)) : 0.5,
      gutter: Number.isFinite(gridIn.gutter) ? Math.max(0.3, Number(gridIn.gutter)) : 0.3,
      header: {
        y: Number.isFinite(gridIn.header?.y) ? Number(gridIn.header.y) : 0.5,
        h: Number.isFinite(gridIn.header?.h) ? Number(gridIn.header.h) : 1.0,
      },
      body: {
        y: Number.isFinite(gridIn.body?.y) ? Number(gridIn.body.y) : 1.8,
        h: Number.isFinite(gridIn.body?.h) ? Number(gridIn.body.h) : 4.8,
      },
      footer: {
        y: Number.isFinite(gridIn.footer?.y) ? Number(gridIn.footer.y) : 6.8,
        h: Number.isFinite(gridIn.footer?.h) ? Number(gridIn.footer.h) : 0.3,
      },
    },
    fonts: {
      title: baseFont,
      body: bodyFont,
      zh: String(raw?.fonts?.zh || baseFont).trim() || baseFont,
      latin: latinFont,
    },
    colors: {
      bg: sanitizeHex6(colorsIn.bg, 'FFFFFF'),
      surface: sanitizeHex6(colorsIn.surface, 'F4F6F9'),
      border: sanitizeHex6(colorsIn.border, 'DCE3EC'),
      text: sanitizeHex6(colorsIn.text, '1F2937'),
      muted: sanitizeHex6(colorsIn.muted, '64748B'),
      primary: sanitizeHex6(colorsIn.primary, '1B365D'),
      secondary: sanitizeHex6(colorsIn.secondary, '3B6EA5'),
      accent: sanitizeHex6(colorsIn.accent, 'D97706'),
      weights: {
        primary: colorsIn.weights?.primary || '65%',
        secondary: colorsIn.weights?.secondary || '25%',
        accent: colorsIn.weights?.accent || '10%',
      },
    },
    motif: String(raw?.motif || '圆形图标底：每个要点与指标模块左上配纯色圆形图标底托').trim().slice(0, 180),
    rules: {
      titleAlign: rulesIn.titleAlign === 'center' ? 'center' : 'left',
      titleSize: Math.max(36, Number(rulesIn.titleSize) || 36),
      coverTitleSize: Math.max(44, Number(rulesIn.coverTitleSize) || 44),
      bodySize: Math.max(14, Number(rulesIn.bodySize) || 15),
      captionSize: Math.max(10, Number(rulesIn.captionSize) || 11),
      cardRadius: Number.isFinite(rulesIn.cardRadius) ? Math.min(0.4, Math.max(0, Number(rulesIn.cardRadius))) : 0.12,
    },
  };
}

/**
 * Strictly validates a slide entry against ppt-authoring hard rules.
 * Never silently truncates overflowing items—returns actionable Chinese errors.
 */
export function validateSlideEntry(entry, pageNum) {
  const errors = [];
  if (!entry || typeof entry !== 'object') {
    return [`第 ${pageNum} 页结构无效`];
  }
  const proto = String(entry.prototype || '');
  if (!PROTOTYPE_LIST.includes(proto)) {
    return [`第 ${pageNum} 页原型「${proto}」不支持，可选：${PROTOTYPE_LIST.join(', ')}`];
  }
  const slots = entry.slots && typeof entry.slots === 'object' ? entry.slots : {};

  if (proto === 'points') {
    const items = Array.isArray(slots.items) ? slots.items : [];
    if (items.length === 0) errors.push(`第 ${pageNum} 页（points）至少需要 1 个要点项`);
    if (items.length > 4) errors.push(`第 ${pageNum} 页（points）有 ${items.length} 项，超过上限 4 项，请拆页`);
  }
  if (proto === 'stats') {
    const metrics = Array.isArray(slots.metrics) ? slots.metrics : [];
    if (metrics.length === 0) errors.push(`第 ${pageNum} 页（stats）至少需要 1 个指标项`);
    if (metrics.length > 4) errors.push(`第 ${pageNum} 页（stats）有 ${metrics.length} 项，超过上限 4 项，请拆页`);
  }
  if (proto === 'compare') {
    const cols = Array.isArray(slots.columns) ? slots.columns : [];
    if (cols.length < 2 || cols.length > 3) {
      errors.push(`第 ${pageNum} 页（compare）需要 2–3 列，当前为 ${cols.length} 列`);
    }
    cols.forEach((col, cIdx) => {
      const pts = Array.isArray(col?.points) ? col.points : [];
      if (pts.length > 6) {
        errors.push(`第 ${pageNum} 页（compare）第 ${cIdx + 1} 列有 ${pts.length} 条要点，超过上限 6 条，请拆页`);
      }
    });
  }
  if (proto === 'process') {
    const steps = Array.isArray(slots.steps) ? slots.steps : [];
    if (steps.length === 0) errors.push(`第 ${pageNum} 页（process）至少需要 1 个步骤`);
    if (steps.length > 6) errors.push(`第 ${pageNum} 页（process）有 ${steps.length} 步，超过上限 6 步，请拆页`);
  }
  if (proto === 'table') {
    const rows = Array.isArray(slots.rows) ? slots.rows : [];
    if (rows.length > 8) errors.push(`第 ${pageNum} 页（table）有 ${rows.length} 行，超过上限 8 行，请拆页`);
  }
  if (proto === 'split') {
    const bullets = Array.isArray(slots.bullets) ? slots.bullets : [];
    if (bullets.length > 6) errors.push(`第 ${pageNum} 页（split）有 ${bullets.length} 条要点，超过上限 6 条，请拆页`);
  }
  if (proto === 'chart') {
    const series = Array.isArray(slots.series) ? slots.series : [];
    const categories = Array.isArray(slots.categories) ? slots.categories : [];
    if (categories.length === 0 || series.length === 0) {
      errors.push(`第 ${pageNum} 页（chart）需要提供 categories 与 series 数据`);
    }
    const takeaways = Array.isArray(slots.takeaways) ? slots.takeaways : [];
    if (takeaways.length > 6) {
      errors.push(`第 ${pageNum} 页（chart）旁注要点超过 6 条，请精简或拆页`);
    }
  }
  if (proto === 'closing') {
    const nextSteps = Array.isArray(slots.nextSteps) ? slots.nextSteps : [];
    if (nextSteps.length > 6) {
      errors.push(`第 ${pageNum} 页（closing）下一步行动超过 6 条，请精简`);
    }
  }
  return errors;
}

export function createSampleDeckPayload(recommendedFont = 'PingFang SC') {
  const family = STYLE_FAMILIES[0];
  const candidates = family.palettes.map((palette) => ({
    id: palette.id,
    label: `${family.name} · ${palette.label}`,
    tagline: family.tagline,
    style: buildDefaultStyle(recommendedFont, family.id, palette.id),
  }));
  const lockedStyle = candidates[0].style;

  const brief = {
    purpose: '季度经营复盘与下季度增长决策评审',
    audience: '管理层与各业务线负责人（熟悉核心指标）',
    occasion: '现场评审（少字高密度结论）',
    durationOrPages: '6 页（约 12 分钟）',
    coreMessage: '收入保持稳健增长，但下季度需将预算收敛到复购与两条高转化渠道',
    materialsSummary: '经营分析会纪要 + FY2026 经营快报',
  };

  const outline = [
    { id: 'o1', title: '把增长做成可复制的系统', coreMessage: '开场明确本场评审目标与结论方向', prototype: 'cover', dataNote: '内部评审版' },
    { id: 'o2', title: '核心经营指标达成总览', coreMessage: '收入与留存稳健，新客成本成主要压力点', prototype: 'stats', dataNote: '财务与运营看板' },
    { id: 'o3', title: '三件必须先讲清楚的结构变化', coreMessage: '老客复购托底，增长引擎需主动换挡', prototype: 'points', dataNote: '经营分析会纪要' },
    { id: 'o4', title: '各季度收入结构趋势（亿元）', coreMessage: '订阅收入占比升至 74%，成为核心压舱石', prototype: 'chart', dataNote: 'FY2026 经营快报' },
    { id: 'o5', title: '下季度两条策略路径对比', coreMessage: '收敛高转化路径显著优于广撒网获客', prototype: 'compare', dataNote: '增长实验评估' },
    { id: 'o6', title: '下季度行动清单与确认事项', coreMessage: '锁定责任人与两周后的灰度复盘节点', prototype: 'closing', dataNote: '评审决议' },
  ];

  const slides = [
    {
      id: 's1',
      prototype: 'cover',
      slots: {
        eyebrow: 'FY2026 Q4 经营评审',
        title: '把增长做成可复制的系统',
        subtitle: '核心指标复盘、结构卡点与下季度聚焦动作',
        meta: '经营分析团队 · 现场评审 12 分钟',
      },
      notes: '开场先抛核心结论：盘子稳健，但下季度必须收敛战线。',
    },
    {
      id: 's2',
      prototype: 'stats',
      slots: {
        title: '核心经营指标达成总览',
        source: '财务与运营看板',
        metrics: [
          { icon: 'fa/FaChartLine', value: '+18.4%', label: '年度营收同比', detail: '连续四个季度保持双位数增长' },
          { icon: 'fa/FaUsers', value: '88.5%', label: '老客净留存', detail: '复购贡献占全年增量 64%' },
          { icon: 'fa/FaClock', value: '14 天', label: '成交平均周期', detail: '较上季度缩短 3.5 天' },
        ],
      },
      notes: '强调老客留存是基本盘，下一步要把增长效率拉齐。',
    },
    {
      id: 's3',
      prototype: 'points',
      slots: {
        title: '三件必须先讲清楚的结构变化',
        source: '经营分析会纪要',
        items: [
          { icon: 'fa/FaChartLine', heading: '增长仍在但结构分化', body: '整体营收同比 +18.4%，但新客获取效率连续两季走弱。' },
          { icon: 'fa/FaUsers', heading: '老客复购成为主引擎', body: '高价值客户增购率提升至 31%，产品粘性已得到验证。' },
          { icon: 'fa/FaFlag', heading: '下季只攻两条主路径', body: '停止低效渠道铺量，把预算集中至转化率最高的两条链路。' },
        ],
      },
    },
    {
      id: 's4',
      prototype: 'chart',
      slots: {
        title: '各季度收入结构趋势（亿元）',
        chartType: 'col',
        stacked: false,
        categories: ['Q1', 'Q2', 'Q3', 'Q4'],
        series: [
          { name: '订阅收入', values: [3.2, 3.8, 4.5, 5.4] },
          { name: '专业服务', values: [1.4, 1.5, 1.6, 1.9] },
        ],
        takeawayTitle: '关键洞察',
        takeaways: [
          '订阅收入全年增长 68%，占总营收比重升至 74%',
          'Q4 企业级大单集中验收，拉动单季创新高',
          '服务团队交付标准化，带动二次增购加速',
        ],
        source: 'FY2026 经营快报',
      },
    },
    {
      id: 's5',
      prototype: 'compare',
      slots: {
        title: '下季度两种预算投放路径对比',
        source: '增长实验评估',
        columns: [
          {
            tag: '惯性路径',
            heading: '全渠道均衡投放',
            highlight: false,
            points: ['维持 7 条渠道现有预算配比', '获客成本预计继续上升 12%', '团队精力分散难以形成单点突破'],
          },
          {
            tag: '推荐路径',
            heading: '聚焦两条高转化主链路',
            highlight: true,
            points: ['70% 预算集中至老客转介与行业标杆', '预计单客获取成本下降 22%', '配套上线首日 90 秒激活引导'],
          },
        ],
      },
    },
    {
      id: 's6',
      prototype: 'closing',
      slots: {
        title: '下季度聚焦执行，两周后看数',
        subtitle: '如本次评审达成一致，下周一即启动预算收敛与灰度实验',
        contact: '经营分析团队 · 内部评审稿',
        nextSteps: [
          '本周五前锁定两条核心渠道预算配比',
          '下周三上线新版首日引导流程灰度',
          '两周后对齐首轮转化与留存复盘数据',
        ],
      },
    },
  ];

  return {
    title: '季度业务增长复盘（示例）',
    author: '经营分析团队',
    brief,
    outline,
    styleCandidates: candidates,
    style: lockedStyle,
    styleLocked: true,
    slides,
    stage: 'full',
  };
}
