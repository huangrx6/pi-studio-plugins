export type DeckStage = 'clarify' | 'outline' | 'style' | 'trial' | 'full' | 'ready';

export type PendingGate = 'outline' | 'style' | 'trial' | null;

export type PrototypeId =
  | 'cover'
  | 'section'
  | 'statement'
  | 'points'
  | 'split'
  | 'stats'
  | 'chart'
  | 'compare'
  | 'process'
  | 'table'
  | 'quote'
  | 'closing';

export type StudioTab = 'outline' | 'style' | 'slides' | 'qa';

export interface DeckBrief {
  purpose?: string;
  audience?: string;
  occasion?: string;
  durationOrPages?: string;
  coreMessage?: string;
  materialsSummary?: string;
}

export interface OutlineItem {
  id: string;
  title: string;
  coreMessage: string;
  prototype: PrototypeId;
  dataNote: string;
}

export interface StyleSpec {
  name: string;
  familyId?: string;
  paletteId?: string;
  size: { layout: string; width: number; height: number };
  grid: {
    columns: number;
    marginX: number;
    marginTop: number;
    gutter: number;
    header: { y: number; h: number };
    body: { y: number; h: number };
    footer: { y: number; h: number };
  };
  fonts: { title: string; body: string; zh: string; latin: string };
  colors: {
    bg: string;
    surface: string;
    border: string;
    text: string;
    muted: string;
    primary: string;
    secondary: string;
    accent: string;
    weights?: { primary: string; secondary: string; accent: string };
  };
  motif: string;
  rules: {
    titleAlign: 'left' | 'center';
    titleSize: number;
    coverTitleSize: number;
    bodySize: number;
    captionSize: number;
    cardRadius: number;
  };
}

export interface StyleCandidate {
  id: string;
  label: string;
  tagline: string;
  style: StyleSpec;
}

export interface SlideEntry {
  id: string;
  prototype: PrototypeId;
  slots: Record<string, any>;
  notes?: string;
}

export interface MeasureIssue {
  slide: number;
  severity: 'error' | 'warning';
  type: string;
  shape: string;
  message: string;
  bbox?: { x: number; y: number; w: number; h: number } | null;
}

export interface QaReport {
  runAt: number;
  durationMs: number;
  deckRevision: number;
  passed: boolean;
  measure: {
    available: boolean;
    passed: boolean;
    errorCount: number;
    warningCount: number;
    issues: MeasureIssue[];
    rawOutput: string;
  };
  structure: {
    available: boolean;
    passed: boolean;
    textPassed: boolean;
    ooxmlPassed: boolean;
    textWarnings: string[];
    ooxmlErrors: string[];
    rawText: string;
    rawValidate: string;
  };
  visual: {
    available: boolean;
    rendered: boolean;
    degradedReason: string;
    pages: Array<{ slide: number; relPath: string; absPath: string }>;
    quadrants: Record<number, string[]>;
    pdfPath: string | null;
  };
}

export interface BuildMeta {
  builtAt: number;
  slideCount: number;
  pptxBytes: number;
  pptxRelPath: string;
  pptxAbsPath: string;
  pdfRelPath: string | null;
  pdfAbsPath: string | null;
}

export interface DeckRecord {
  id: string;
  code: string;
  title: string;
  author: string;
  stage: DeckStage;
  brief: DeckBrief;
  outline: OutlineItem[];
  outlineConfirmed: boolean;
  styleCandidates: StyleCandidate[];
  style: StyleSpec | null;
  styleLocked: boolean;
  trialConfirmed: boolean;
  pendingGate: PendingGate;
  slides: SlideEntry[];
  qa: QaReport | null;
  buildMeta: BuildMeta | null;
  revision: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DeckSummary {
  id: string;
  code: string;
  title: string;
  author: string;
  stage: DeckStage;
  styleName: string;
  styleLocked: boolean;
  outlineConfirmed: boolean;
  trialConfirmed: boolean;
  pendingGate: PendingGate;
  outlineCount: number;
  slideCount: number;
  measureErrors: number | null;
  qaPassed: boolean | null;
  revision: number;
  archived: boolean;
  updatedAt: number;
}

export interface StylePalettePreset {
  id: string;
  label: string;
  colors: StyleSpec['colors'];
}

export interface StyleFamilyPreset {
  id: string;
  name: string;
  tagline: string;
  audience: string;
  motif: string;
  palettes: StylePalettePreset[];
}

export interface PrototypeMetaItem {
  id: PrototypeId;
  label: string;
  short: string;
  description: string;
  defaultSlots: Record<string, any>;
}

export interface EnvInfo {
  recommendedFont: string;
  pythonOk: boolean;
  depsOk: boolean;
  sofficeAvailable: boolean;
  pdftoppmAvailable: boolean;
}

export interface PptSnapshot {
  conversationId: string | null;
  attachedDeckId: string | null;
  decks: DeckSummary[];
  activeDeck: DeckRecord | null;
  building: boolean;
  env: EnvInfo;
  styleFamilies: StyleFamilyPreset[];
  prototypeMeta: Record<PrototypeId, PrototypeMetaItem>;
  iconCatalog: Array<{ id: string; label: string; group: string }>;
  uiHint: { deckId: string; tab: StudioTab; slideIndex?: number; ts: number } | null;
}
