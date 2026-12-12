/**
 * Per-library view state (last opened note, editor mode, outline panel, expanded
 * folders, scroll positions, sidebar width). Persisted by the extension host in
 * `view.json` through the `setView` bridge method: the plugin iframe is sandboxed
 * without `allow-same-origin`, so `localStorage` is not available here.
 */
export type ViewMode = 'live' | 'source';
export type OutlineTab = 'outline' | 'backlinks';
export type PaperTone = 'white' | 'warm' | 'green' | 'theme';

export type ViewState = {
  lastPath: string;
  tabs: string[];
  pinnedTabs: string[];
  mode: ViewMode;
  outline: boolean;
  outlineTab: OutlineTab;
  docPaper: PaperTone;
  sidebarOpen: boolean;
  /** `null` = never recorded (sidebar opens with Inbox expanded); `[]` = user collapsed everything. */
  expanded: string[] | null;
  scroll: Record<string, number>;
  sidebarWidth: number | null;
};

export type ViewPatch = Partial<Omit<ViewState, 'scroll'>> & { scroll?: Record<string, number> };

export const MAX_SCROLL_ENTRIES = 200;
export const MAX_TABS = 50;

export const DEFAULT_VIEW_STATE: Readonly<ViewState> = Object.freeze({
  lastPath: '',
  tabs: [],
  pinnedTabs: [],
  mode: 'live',
  outline: false,
  outlineTab: 'outline',
  docPaper: 'white',
  sidebarOpen: true,
  expanded: null,
  scroll: {},
  sidebarWidth: null,
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Lenient counterpart of the store's strict validator: unknown shapes fall back to defaults. */
export function normalizeView(raw: unknown): ViewState {
  const source = isPlainObject(raw) ? raw : {};
  const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
  const scroll: Record<string, number> = {};
  if (isPlainObject(source.scroll)) {
    for (const [key, value] of Object.entries(source.scroll)) {
      if (Object.keys(scroll).length >= MAX_SCROLL_ENTRIES) break;
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) scroll[key] = value;
    }
  }
  const tabs = Array.isArray(source.tabs)
    ? [...new Set(source.tabs.filter((item): item is string => typeof item === 'string' && Boolean(item)))].slice(0, MAX_TABS)
    : [];
  const tabSet = new Set(tabs);
  const pinnedTabs = Array.isArray(source.pinnedTabs)
    ? [...new Set(source.pinnedTabs.filter((item): item is string => typeof item === 'string' && tabSet.has(item)))]
    : [];
  return {
    lastPath: text(source.lastPath, DEFAULT_VIEW_STATE.lastPath),
    tabs,
    pinnedTabs,
    mode: source.mode === 'source' ? 'source' : 'live',
    outline: source.outline === true,
    outlineTab: source.outlineTab === 'backlinks' ? 'backlinks' : 'outline',
    docPaper: source.docPaper === 'warm' || source.docPaper === 'green' || source.docPaper === 'theme' ? source.docPaper : 'white',
    sidebarOpen: source.sidebarOpen !== false,
    expanded: Array.isArray(source.expanded)
      ? [...new Set(source.expanded.filter((item): item is string => typeof item === 'string'))]
      : null,
    scroll,
    sidebarWidth: typeof source.sidebarWidth === 'number' && Number.isFinite(source.sidebarWidth)
      ? Math.round(source.sidebarWidth) : null,
  };
}

/** Merge one or more scroll entries and keep only the most recent `MAX_SCROLL_ENTRIES`. */
export function mergeScroll(
  current: Record<string, number>,
  patch: Record<string, number>,
): Record<string, number> {
  const merged = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    delete merged[key];
    if (Number.isFinite(value) && value >= 0) merged[key] = value;
  }
  const keys = Object.keys(merged);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_SCROLL_ENTRIES))) delete merged[key];
  return merged;
}

export function scrollKey(mode: string, path: string): string {
  return `${mode}:${path}`;
}

export function primaryModifier(): string {
  return navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
}
