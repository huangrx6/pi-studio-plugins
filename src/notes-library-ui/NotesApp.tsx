import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  Check, ChevronsDownUp, ClipboardCopy, ClipboardPaste, Code2, Copy, CopyPlus, Download, ExternalLink, Eye, FileDown, FilePlus2,
  FileText, FolderInput, FolderOpen, FolderPlus, FolderSearch, Link2, ListTree, MoreHorizontal, PanelLeft, Pencil, Plus, RefreshCw, Scissors,
  Search, Settings2, Sparkles, SquarePlus, Trash2, X,
} from 'lucide-react';
import libraryIcon from '../../packages/notes-library/assets/icon.png';
import {
  askAboutNote, fileManagerName, label, message, notePath, noteStem, request, retry, useBridge,
  type Entry, type Library, type Note, type Save, type Search as SearchResult, type Section, type Tree,
} from './bridge';
import { DEFAULT_APPEARANCE, notesTheme, type Appearance, type Scheme } from './appearance';
import { AttachmentReader, HtmlReader, type Heading } from './Reader';
import { LiveMarkdownEditor } from './LiveMarkdownEditor';
import { buildExportHtml } from './export-markdown';
import { MoreMenu, TreeContextMenu, type MenuGroups, type MenuLeaf } from './Menus';
import { NotesTree, type CreateKind } from './NotesTree';
import { Modal, MoveEntry } from './NotesDialogs';
import { QuickSwitcher } from './QuickSwitcher';
import { TabBar } from './TabBar';
import { Breadcrumb, IconButton, ThemeMenu } from './Toolbar';
import { ResizableOutline, SIDEBAR_BOUNDS } from './ResizableOutline';
import {
  MAX_TABS, mergeScroll, normalizeView, primaryModifier, scrollKey,
  type ViewMode, type ViewPatch, type ViewState,
} from './viewState';

type Draft = { note: Note; text: string; external?: Note | null };
type StoredDraft = { text: string; revision: string };
type Popup = { kind: 'settings' | 'compare' } | { kind: 'move'; entries: Entry[] } | { kind: 'trash'; entries: Entry[] };
type Clipboard = { mode: 'copy' | 'cut'; paths: string[] };
type MoveResult = { moved: Array<{ path: string; destination: string }>; rewritten: number; files: string[]; skipped: string[] };
const EMPTY_TREE: Tree = { entries: [], sections: {}, partial: false };
const extensionOf = (name: string) => /\.[a-z\d]+$/i.exec(name)?.[0] ?? '';
const indexEntries = (entries: Entry[]) => new Map(entries.map(item => [item.path, item]));

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  });
}

export function NotesApp() {
  const state = useBridge();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [localAppearance, setLocalAppearance] = useState<Appearance>();
  const appearanceRequest = useRef(0);
  const appearance = localAppearance ?? state.data?.appearance ?? DEFAULT_APPEARANCE;
  const palette = notesTheme(appearance.theme, state.host.scheme);
  const themeKey = palette.isCustom ? palette.id : 'studio-' + state.host.revision;

  async function changeAppearance(patch: Partial<Appearance>) {
    const id = ++appearanceRequest.current;
    setLocalAppearance(current => ({ ...(current ?? appearance), ...patch }));
    try {
      const saved = await request<Appearance>('setAppearance', patch);
      if (id === appearanceRequest.current) setLocalAppearance(saved);
    } catch (reason) {
      if (id === appearanceRequest.current) setLocalAppearance(undefined);
      throw reason;
    }
  }
  async function choose() {
    setBusy(true);
    setError('');
    try { await request('chooseDirectory'); }
    catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  let surface: ReactNode;
  if (state.error) surface = <div className="notes-welcome">
    <img className="welcome-mark" src={libraryIcon} alt="" />
    <h1>知识库暂不可用</h1><p role="alert">{state.error}</p>
    <button className="secondary" type="button" onClick={retry}><RefreshCw size="calc(var(--icon-sm) + 1px)" />重试</button>
  </div>;
  else if (state.loading && !state.data) surface = <div className="notes-welcome" role="status">正在打开知识库…</div>;
  else if (!state.data?.library) surface = <div className="notes-welcome">
    <span className="library-start-mark" aria-hidden="true"><FolderOpen size="calc(var(--icon-lg) + 2px)" strokeWidth={1.55} /></span>
    <h1>选择你的笔记目录</h1>
    <p>在一个地方阅读、编辑和整理已有的 Markdown 与 HTML 笔记。</p>
    <button className="primary" type="button" disabled={busy} onClick={() => void choose()}><FolderOpen size="var(--icon-md)" />选择目录</button>
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </div>;
  else surface = <NotesWorkspace key={state.data.library.id} library={state.data.library} sections={state.data.sections}
    revision={state.data.revision} choosing={busy} choose={choose} rootError={error}
    appearance={appearance} changeAppearance={changeAppearance} scheme={palette.scheme} themeKey={themeKey}
    snapshotView={state.data.view} />;
  return <div className="knowledge-app" data-knowledge-theme={palette.id} data-theme-custom={palette.isCustom || undefined}
    style={palette.style}>{surface}</div>;
}

function NotesWorkspace({ library, sections, revision, choose, choosing, rootError, appearance, changeAppearance, scheme, themeKey, snapshotView }: {
  library: Library; sections: Section[]; revision: number; choose: () => Promise<void>; choosing: boolean; rootError: string;
  appearance: Appearance; changeAppearance: (patch: Partial<Appearance>) => Promise<void>; scheme: Scheme; themeKey: string;
  snapshotView: unknown;
}) {
  const [tree, setTree] = useState<Tree>(EMPTY_TREE);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [folder, setFolder] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [localView, setLocalView] = useState<ViewState | null>(null);
  const view = localView ?? normalizeView(snapshotView);
  const viewRequest = useRef(0);
  const mode: ViewMode = view.mode;
  const outline = view.outline;
  const outlineTab = view.outlineTab;
  const nav = view.sidebarOpen;
  const setNav = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(nav) : next;
    if (resolved !== nav) patchView({ sidebarOpen: resolved }, true);
  };
  const sidebarWidth = view.sidebarWidth !== null && view.sidebarWidth >= SIDEBAR_BOUNDS.minimum && view.sidebarWidth <= SIDEBAR_BOUNDS.maximum
    ? view.sidebarWidth : SIDEBAR_BOUNDS.initial;
  const [htmlInteractive, setHtmlInteractive] = useState(true);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [backlinks, setBacklinks] = useState<Entry[]>([]);
  const [anchor, setAnchor] = useState('');
  const [toast, setToast] = useState('');
  const [popup, setPopup] = useState<Popup | null>(null);
  const [error, setError] = useState('');
  const [treeError, setTreeError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [creating, setCreating] = useState<{ parent: string; kind: CreateKind } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const [revealTarget, setRevealTarget] = useState<{ path: string; seq: number } | null>(null);
  const [outlineTip, setOutlineTip] = useState<{ text: string; top: number; right: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const pendingJumpRef = useRef('');
  const pendingScrollRef = useRef<number | null>(null);
  const scrollMemo = useRef<{ key: string; top: number } | null>(null);
  const scrollTimer = useRef(0);
  const restoreTried = useRef(false);
  const savingPathsRef = useRef<Set<string>>(new Set());
  const latest = useRef<Draft | null>(null);
  latest.current = draft;
  const dirty = Boolean(draft && draft.text !== draft.note.text);
  const conflict = draft?.external !== undefined;
  const activePath = entry?.path ?? '';
  const format = entry?.kind ?? '';
  const editable = format === 'markdown' || format === 'html';
  const opened = draft?.note.path === activePath ? draft : null;
  const missingSections = sections.some(section => !tree.sections[section.id]);
  const entryByPath = useMemo(() => indexEntries(tree.entries), [tree.entries]);
  const mod = primaryModifier();
  const pinnedSet = useMemo(() => new Set(view.pinnedTabs), [view.pinnedTabs]);
  const openTabs = useMemo<Entry[]>(() => {
    const resolved: Entry[] = [];
    for (const p of view.tabs) {
      const found = entryByPath.get(p) ?? (entry?.path === p ? entry : undefined);
      if (found && found.kind !== 'folder') resolved.push(found);
    }
    if (entry && entry.kind !== 'folder' && !resolved.some(t => t.path === entry.path)) {
      resolved.push(entry);
    }
    return [
      ...resolved.filter(t => pinnedSet.has(t.path)),
      ...resolved.filter(t => !pinnedSet.has(t.path)),
    ];
  }, [view.tabs, entryByPath, entry, pinnedSet]);

  // ---- View state: optimistic local copy + durable `view.json` through the host ----
  function patchView(patch: ViewPatch, quiet = false) {
    const id = ++viewRequest.current;
    setLocalView(current => {
      const base = current ?? view;
      return normalizeView({ ...base, ...patch, scroll: patch.scroll ? mergeScroll(base.scroll, patch.scroll) : base.scroll });
    });
    void request<ViewState>('setView', patch).then(saved => {
      if (id === viewRequest.current) setLocalView(normalizeView(saved));
    }).catch(reason => {
      if (id !== viewRequest.current) return;
      setLocalView(null);
      if (!quiet) setError(message(reason));
    });
  }

  // ---- Scroll memory (per mode + note) ----
  function captureScroll() {
    const el = mode === 'live' ? readingRef.current : editRef.current;
    if (!el || !activePath) return;
    scrollMemo.current = { key: scrollKey(mode, activePath), top: el.scrollTop };
  }
  function flushScroll() {
    window.clearTimeout(scrollTimer.current);
    const memo = scrollMemo.current;
    if (!memo) return;
    scrollMemo.current = null;
    patchView({ scroll: { [memo.key]: memo.top } }, true);
  }
  function scheduleScrollSave() {
    captureScroll();
    window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(flushScroll, 300);
  }
  useEffect(() => () => flushScroll(), []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(''), 1_800);
    return () => window.clearTimeout(id);
  }, [toast]);

  function copyPlainText(value: string, successToast: string) {
    void request('writeClipboard', { text: value })
      .then(() => setToast(successToast))
      .catch(() => {
        try {
          const input = document.createElement('textarea');
          input.value = value;
          input.className = 'clipboard-helper';
          document.body.append(input);
          input.focus();
          input.select();
          const ok = document.execCommand('copy');
          input.remove();
          if (ok) { setToast(successToast); return; }
        } catch { /* ignore */ }
        setError('复制到剪贴板失败，请重试。');
      });
  }

  function copyCurrentNote() {
    if (!opened) return;
    copyPlainText(opened.text, '已复制全文');
  }

  useEffect(() => {
    const scroller = readingRef.current;
    if (!scroller || !headings.length || mode === 'source') return;
    let raf = 0;
    const updateActive = () => {
      raf = 0;
      const topOffset = scroller.getBoundingClientRect().top + 96;
      let current = headings[0]?.id ?? '';
      for (const heading of headings) {
        const el = document.getElementById(heading.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= topOffset) current = heading.id;
        else break;
      }
      setAnchor(prev => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(updateActive);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [headings, mode, activePath]);

  useEffect(() => {
    let live = true;
    void request<Tree>('tree', { library: library.id }).then(result => {
      if (live) { setTree(result); setTreeError(''); }
    }).catch(reason => { if (live) setTreeError(message(reason)); });
    return () => { live = false; };
  }, [library.id, refresh, revision]);

  useEffect(() => {
    if (!query.trim()) { setSearch(null); setSearching(false); return; }
    let live = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void request<SearchResult>('search', { query, library: library.id }).then(result => {
        if (live) setSearch(result);
      }).catch(reason => { if (live) { setSearch(null); setError(message(reason)); } })
        .finally(() => { if (live) setSearching(false); });
    }, 210);
    return () => { live = false; window.clearTimeout(timer); };
  }, [library.id, query, revision]);

  useEffect(() => {
    if (!activePath || !editable) return;
    let live = true;
    const args = { path: activePath, library: library.id };
    const stored = latest.current?.note.path === activePath ? Promise.resolve(null)
      : request<StoredDraft | null>('readDraft', args).catch(() => null);
    void Promise.all([request<Note>('read', args), stored]).then(([note, saved]) => {
      if (!live) return;
      setDraft(current => {
        if (!current || current.note.path !== note.path) {
          if (saved && saved.text !== note.text) {
            return { note: { ...note, revision: saved.revision }, text: saved.text,
              ...(saved.revision !== note.revision && { external: note }) };
          }
          return { note, text: note.text };
        }
        if (current.text === current.note.text || current.text === note.text) {
          return { note, text: note.text };
        }
        if (current.note.revision === note.revision) return { ...current, external: undefined };
        return { ...current, external: note };
      });
    }).catch(reason => {
      if (!live) return;
      const detail = message(reason);
      if (detail.includes('已移走')) {
        setDraft(current => current?.note.path === activePath ? { ...current, external: null } : current);
      }
      setError(detail);
    });
    return () => { live = false; };
  }, [activePath, editable, library.id, refresh, revision]);

  const persistDraft = useCallback((current: Draft | null) => {
    if (!current || current.text === current.note.text) return;
    const { note, text } = current;
    void request('writeDraft', { library: library.id, path: note.path, text, revision: note.revision })
      .then(() => setError(''))
      .catch(reason => setError(message(reason)));
  }, [library.id]);

  const clearDraft = useCallback((path: string) => {
    void request('writeDraft', { library: library.id, path, text: null }).catch(() => {});
  }, [library.id]);

  const saveSnapshot = useCallback(async (
    snapshot: Draft | null,
    expected?: string | null,
  ): Promise<boolean> => {
    if (!snapshot) return true;
    const rev = expected === undefined ? snapshot.note.revision : expected;
    if (rev === undefined) return false;
    if (snapshot.text === snapshot.note.text && snapshot.external === undefined) return true;
    const targetPath = snapshot.note.path;
    if (savingPathsRef.current.has(targetPath)) return false;

    savingPathsRef.current.add(targetPath);
    if (latest.current?.note.path === targetPath) setSaving(true);
    try {
      const result = await request<Save>('save', {
        path: targetPath,
        text: snapshot.text,
        revision: rev,
        library: library.id,
      });
      if (result.status === 'conflict') {
        setDraft(value => value?.note.path === targetPath ? { ...value, external: result.current } : value);
        return false;
      }
      if (!latest.current || latest.current.note.path !== targetPath || latest.current.text === snapshot.text) {
        clearDraft(targetPath);
      }
      setDraft(value => value?.note.path === result.note.path
        ? { note: result.note, text: value.text === snapshot.text ? result.note.text : value.text } : value);
      setError('');
      return true;
    } catch (reason) {
      setError(message(reason));
      return false;
    } finally {
      savingPathsRef.current.delete(targetPath);
      if (latest.current?.note.path === targetPath || savingPathsRef.current.size === 0) {
        setSaving(false);
      }
    }
  }, [clearDraft, library.id]);

  const save = useCallback(
    (expected?: string | null) => saveSnapshot(latest.current, expected),
    [saveSnapshot],
  );

  // Crash-safe draft cache + silent debounced auto-save to disk
  useEffect(() => {
    if (!dirty || conflict) return;
    const draftTimer = window.setTimeout(() => persistDraft(latest.current), 240);
    const saveTimer = window.setTimeout(() => {
      if (latest.current && latest.current.external === undefined) {
        void saveSnapshot(latest.current);
      }
    }, 650);
    return () => {
      window.clearTimeout(draftTimer);
      window.clearTimeout(saveTimer);
    };
  }, [conflict, dirty, draft?.note.path, draft?.text, persistDraft, saveSnapshot, saving]);

  useEffect(() => {
    if (!outline || !activePath || !editable) return;
    let live = true;
    setBacklinks([]);
    void request<Entry[]>('backlinks', { path: activePath, library: library.id }).then(items => {
      if (live) setBacklinks(items);
    }).catch(() => {});
    return () => { live = false; };
  }, [activePath, editable, library.id, outline, revision]);

  const scrollHeadingIntoView = useCallback((id: string, index?: number) => {
    if (!id && index === undefined) return false;
    const scroller = readingRef.current;
    let el: HTMLElement | null = id ? document.getElementById(id) : null;
    if (!el && scroller && id) {
      el = scroller.querySelector(`[id="${CSS.escape(id)}"]`);
    }
    if (!el && scroller && typeof index === 'number') {
      el = scroller.querySelector(`[data-heading-idx="${index}"]`) as HTMLElement | null;
      if (!el) {
        const all = Array.from(scroller.querySelectorAll('.typora-prosemirror h1, .typora-prosemirror h2, .typora-prosemirror h3, .typora-prosemirror h4, .typora-prosemirror h5, .typora-prosemirror h6'))
          .filter(node => node.textContent?.trim());
        el = (all[index] as HTMLElement | undefined) ?? null;
      }
    }
    if (!el) return false;
    if (scroller && scroller.contains(el)) {
      const targetTop = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 20;
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    } else {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    el.classList.remove('is-heading-flash');
    void el.offsetWidth;
    el.classList.add('is-heading-flash');
    window.setTimeout(() => el?.classList.remove('is-heading-flash'), 950);
    return true;
  }, []);

  // Restore scroll (or honour a pending heading jump) once the live editor has rendered.
  useEffect(() => {
    if (mode !== 'live' || !opened) return;
    const pending = pendingJumpRef.current;
    if (pending) {
      if (!headings.length) return;
      if (scrollHeadingIntoView(pending)) {
        pendingJumpRef.current = '';
        pendingScrollRef.current = null;
      }
      return;
    }
    const target = pendingScrollRef.current;
    if (target === null) return;
    const scroller = readingRef.current;
    if (!scroller) return;
    pendingScrollRef.current = null;
    requestAnimationFrame(() => { if (readingRef.current) readingRef.current.scrollTop = target; });
  }, [headings, mode, opened, scrollHeadingIntoView]);

  useEffect(() => {
    if (mode !== 'source' || pendingScrollRef.current === null) return;
    const el = editRef.current;
    if (!el) return;
    const target = pendingScrollRef.current;
    pendingScrollRef.current = null;
    el.scrollTop = target;
  }, [mode, opened?.note.path, opened?.text]);

  useEffect(() => {
    if (!activePath || activePath === view.lastPath) return;
    patchView({ lastPath: activePath }, true);
  }, [activePath]);

  useEffect(() => {
    if (restoreTried.current || tree === EMPTY_TREE) return;
    restoreTried.current = true;
    const existingSet = new Set(tree.entries.filter(item => item.kind !== 'folder').map(item => item.path));
    const validTabs = view.tabs.filter(p => existingSet.has(p));
    const validPinned = view.pinnedTabs.filter(p => validTabs.includes(p));
    const targetPath = (view.lastPath && existingSet.has(view.lastPath))
      ? view.lastPath
      : (validTabs[0] ?? '');
    if (validTabs.length !== view.tabs.length || validPinned.length !== view.pinnedTabs.length) {
      patchView({ tabs: validTabs, pinnedTabs: validPinned, lastPath: targetPath }, true);
    }
    if (!targetPath || entry) return;
    const found = tree.entries.find(item => item.path === targetPath);
    if (found) open(found, '', { keepTabs: true });
    else patchView({ lastPath: '' }, true);
  }, [tree]);

  function show(next: Popup | null) {
    setDialogError('');
    setPopup(next);
  }

  function flushBeforeLeave(): Promise<boolean> {
    const current = latest.current;
    if (!current || current.text === current.note.text) return Promise.resolve(true);
    if (current.external !== undefined) {
      persistDraft(current);
      return Promise.resolve(true);
    }
    return saveSnapshot(current);
  }

  function switchMode(next: ViewMode) {
    if (next === mode) return;
    flushScroll();
    pendingScrollRef.current = view.scroll[scrollKey(next, activePath)] ?? 0;
    patchView({ mode: next });
  }

  function orderTabs(tabs: string[], pinned: string[]): { tabs: string[]; pinnedTabs: string[] } {
    const uniq = [...new Set(tabs.filter(Boolean))].slice(0, MAX_TABS);
    const pinSet = new Set(pinned.filter(p => uniq.includes(p)));
    return {
      tabs: [...uniq.filter(p => pinSet.has(p)), ...uniq.filter(p => !pinSet.has(p))],
      pinnedTabs: [...pinSet],
    };
  }

  function open(next: Entry, hash = '', options?: { newTab?: boolean; keepTabs?: boolean }) {
    if (busy || next.kind === 'folder') return;
    setSelection([next.path]);
    setOutlineTip(null);
    if (!options?.keepTabs) {
      const curTabs = view.tabs.length ? [...view.tabs] : (activePath ? [activePath] : []);
      if (!curTabs.includes(next.path)) {
        let nextTabs: string[];
        if (options?.newTab || !curTabs.length || !activePath || pinnedSet.has(activePath)) {
          nextTabs = [...curTabs, next.path];
        } else {
          const idx = curTabs.indexOf(activePath);
          nextTabs = idx >= 0
            ? [...curTabs.slice(0, idx), next.path, ...curTabs.slice(idx + 1)]
            : [...curTabs, next.path];
        }
        const ordered = orderTabs(nextTabs, view.pinnedTabs);
        patchView({ tabs: ordered.tabs, pinnedTabs: ordered.pinnedTabs, lastPath: next.path }, true);
      }
    }
    if (next.path === activePath) {
      setAnchor(hash);
      if (hash) {
        if (mode === 'source') { pendingJumpRef.current = hash; switchMode('live'); }
        else scrollHeadingIntoView(hash);
      }
      return;
    }
    flushScroll();
    void flushBeforeLeave();
    setError('');
    setDraft(null);
    setHeadings([]);
    pendingJumpRef.current = hash;
    setAnchor(hash);
    const effectiveMode = hash && mode === 'source' ? 'live' : mode;
    pendingScrollRef.current = view.scroll[scrollKey(effectiveMode, next.path)] ?? 0;
    setEntry(next);
    setFolder(next.parent);
  }

  function clearActiveDocument() {
    setError('');
    setDraft(null);
    setHeadings([]);
    setBacklinks([]);
    setEntry(null);
    setOutlineTip(null);
  }

  function closeTab(targetPath: string) {
    const list = openTabs.map(t => t.path);
    const idx = list.indexOf(targetPath);
    if (idx < 0) return;
    const nextTabs = list.filter(p => p !== targetPath);
    const nextPinned = view.pinnedTabs.filter(p => p !== targetPath);
    if (targetPath === activePath) {
      flushScroll();
      void flushBeforeLeave();
      const neighborPath = nextTabs[idx] ?? nextTabs[idx - 1] ?? '';
      const neighbor = neighborPath ? entryByPath.get(neighborPath) : undefined;
      patchView({ tabs: nextTabs, pinnedTabs: nextPinned, lastPath: neighbor?.path ?? '' }, true);
      if (neighbor) open(neighbor, '', { keepTabs: true });
      else clearActiveDocument();
    } else {
      patchView({ tabs: nextTabs, pinnedTabs: nextPinned }, true);
    }
  }

  function closeOtherTabs(keepPath: string) {
    const keepSet = new Set([keepPath, ...view.pinnedTabs]);
    const nextTabs = openTabs.map(t => t.path).filter(p => keepSet.has(p));
    const nextPinned = view.pinnedTabs.filter(p => keepSet.has(p));
    patchView({ tabs: nextTabs, pinnedTabs: nextPinned, lastPath: keepPath }, true);
    if (activePath !== keepPath) {
      const target = entryByPath.get(keepPath);
      if (target) open(target, '', { keepTabs: true });
    }
  }

  function closeRightTabs(pivotPath: string) {
    const list = openTabs.map(t => t.path);
    const idx = list.indexOf(pivotPath);
    if (idx < 0) return;
    const nextTabs = list.filter((p, i) => i <= idx || pinnedSet.has(p));
    const nextPinned = view.pinnedTabs.filter(p => nextTabs.includes(p));
    const activeKept = nextTabs.includes(activePath);
    patchView({ tabs: nextTabs, pinnedTabs: nextPinned, ...(activeKept ? {} : { lastPath: pivotPath }) }, true);
    if (!activeKept) {
      const target = entryByPath.get(pivotPath);
      if (target) open(target, '', { keepTabs: true });
    }
  }

  function closeAllTabs() {
    flushScroll();
    void flushBeforeLeave();
    patchView({ tabs: [], pinnedTabs: [], lastPath: '' }, true);
    clearActiveDocument();
  }

  function togglePinTab(targetPath: string) {
    const nextPinned = pinnedSet.has(targetPath)
      ? view.pinnedTabs.filter(p => p !== targetPath)
      : [...view.pinnedTabs, targetPath];
    const ordered = orderTabs(openTabs.map(t => t.path), nextPinned);
    patchView({ tabs: ordered.tabs, pinnedTabs: ordered.pinnedTabs }, true);
  }

  function reorderTabs(fromPath: string, toPath: string, side: 'before' | 'after') {
    if (fromPath === toPath) return;
    const list = openTabs.map(t => t.path).filter(p => p !== fromPath);
    const targetIdx = list.indexOf(toPath);
    if (targetIdx < 0) return;
    const insertAt = side === 'before' ? targetIdx : targetIdx + 1;
    list.splice(insertAt, 0, fromPath);
    const ordered = orderTabs(list, view.pinnedTabs);
    patchView({ tabs: ordered.tabs, pinnedTabs: ordered.pinnedTabs }, true);
  }

  function dropEntriesToTabBar(paths: string[], targetPath?: string, side: 'before' | 'after' = 'after') {
    const files = paths
      .map(p => entryByPath.get(p))
      .filter((item): item is Entry => Boolean(item && item.kind !== 'folder'));
    if (!files.length) return;
    const base = openTabs.map(t => t.path);
    const addPaths = files.map(f => f.path).filter(p => !base.includes(p));
    let nextTabs = [...base];
    if (addPaths.length) {
      if (targetPath && nextTabs.includes(targetPath)) {
        const idx = nextTabs.indexOf(targetPath);
        nextTabs.splice(side === 'before' ? idx : idx + 1, 0, ...addPaths);
      } else {
        nextTabs = [...nextTabs, ...addPaths];
      }
      const ordered = orderTabs(nextTabs, view.pinnedTabs);
      patchView({ tabs: ordered.tabs, pinnedTabs: ordered.pinnedTabs, lastPath: files[0].path }, true);
    }
    open(files[0], '', { keepTabs: true });
  }

  function cycleTab(delta: 1 | -1) {
    if (openTabs.length < 2) return;
    const idx = openTabs.findIndex(t => t.path === activePath);
    const next = openTabs[(idx + delta + openTabs.length) % openTabs.length];
    if (next) open(next, '', { keepTabs: true });
  }

  function revealFolderInSidebar(folderPath: string) {
    setNav(true);
    setRevealTarget(prev => ({ path: folderPath, seq: (prev?.seq ?? 0) + 1 }));
  }
  const switchModeRef = useRef(switchMode);
  switchModeRef.current = switchMode;
  const openLink = useCallback((href: string) => {
    if (/^https?:\/\//i.test(href)) {
      void request('openLink', { url: href }).catch(reason => setError(message(reason)));
      return;
    }
    const wiki = href.startsWith('notes-wiki:');
    let link;
    try { link = wiki ? decodeURIComponent(href.slice('notes-wiki:'.length)) : href; } catch { return; }
    const [target, rawHash = ''] = link.split('#', 2);
    let hash;
    try { hash = decodeURIComponent(rawHash); } catch { hash = ''; }
    if (!target) {
      setAnchor(hash);
      if (mode === 'source') { pendingJumpRef.current = hash; switchModeRef.current('live'); }
      else scrollHeadingIntoView(hash);
      return;
    }
    const direct = notePath(activePath, target);
    const files = tree.entries.filter(file => file.kind !== 'folder');
    const lookup = (path: string) => files.find(file => file.path === path || noteStem(file.path) === path);
    const resolved = (direct && lookup(direct)) || (wiki && lookup(target));
    if (resolved) { open(resolved, hash); return; }
    const sameName = wiki ? files.filter(file => noteStem(file.name).toLocaleLowerCase() === target.toLocaleLowerCase()) : [];
    if (sameName.length === 1) open(sameName[0], hash);
    else setError(sameName.length ? '有多篇同名笔记，链接可写完整的库内路径。' : '链接指向的文件目前不在知识库里。');
  }, [activePath, busy, mode, scrollHeadingIntoView, tree.entries]);

  // ---- Tree mutations ----
  function defaultParent() {
    return folder && tree.entries.some(file => file.path === folder && file.kind === 'folder') ? folder : tree.sections.inbox ?? '';
  }
  function newEntry(parent?: string, kind: CreateKind = 'markdown') {
    if (creating) return;
    setRenaming(null);
    setCreating({ parent: parent ?? defaultParent(), kind });
  }
  async function mutation<T>(method: string, args: Record<string, unknown>, after?: (result: T) => void) {
    if (busy) return;
    setBusy(true);
    setDialogError('');
    setError('');
    try {
      const result = await request<T>(method, { ...args, library: library.id });
      show(null);
      after?.(result);
    } catch (reason) { popup ? setDialogError(message(reason)) : setError(message(reason)); }
    finally { setBusy(false); }
  }
  function create(name: string, kind: CreateKind, parent: string) {
    const extension = kind === 'folder' ? '' : kind === 'html' ? '.html' : '.md';
    const nameWithExtension = kind === 'folder' || /\.(md|markdown|html?)$/i.test(name) ? name : name + extension;
    void mutation<Save | { path: string }>('create', { name: nameWithExtension, kind, parent }, result => {
      if ('status' in result && result.status === 'conflict') {
        setError('这个位置已经有同名笔记。');
        return;
      }
      setCreating(null);
      if ('note' in result) {
        const note = result.note;
        void flushBeforeLeave();
        const createdEntry: Entry = { path: note.path, parent, name: nameWithExtension, kind };
        const ordered = orderTabs([...openTabs.map(t => t.path), note.path], view.pinnedTabs);
        setEntry(createdEntry);
        setFolder(parent);
        setSelection([note.path]);
        setDraft({ note, text: note.text });
        pendingScrollRef.current = 0;
        patchView({ tabs: ordered.tabs, pinnedTabs: ordered.pinnedTabs, lastPath: note.path, mode: kind === 'html' ? 'source' : 'live' });
        if (kind === 'html') requestAnimationFrame(() => editRef.current?.focus());
      } else setFolder(result.path);
    });
  }
  function inlineCreate(parent: string, name: string, kind: CreateKind) {
    if (creating) create(name, kind, parent);
  }
  function moveEntries(items: Array<{ path: string; parent?: string; name?: string }>, after?: () => void) {
    if (!items.length) return;
    const touchesCurrent = Boolean(entry && items.some(item => entry.path === item.path || entry.path.startsWith(item.path + '/')));
    const proceed = () => {
      void mutation<MoveResult>('moveMany', { items }, result => {
        after?.();
        const remap = (p: string) => {
          for (const moved of result.moved) {
            if (p === moved.path || p.startsWith(moved.path + '/')) {
              return moved.destination + p.slice(moved.path.length);
            }
          }
          return p;
        };
        const nextTabs = view.tabs.map(remap);
        const nextPinned = view.pinnedTabs.map(remap);
        const current = entry;
        let nextActivePath = activePath;
        for (const moved of result.moved) {
          if (!current) break;
          if (current.path === moved.path || current.path.startsWith(moved.path + '/')) {
            const nextPath = moved.destination + current.path.slice(moved.path.length);
            nextActivePath = nextPath;
            setDraft(null);
            setEntry({ ...current, path: nextPath, name: nextPath.split('/').at(-1)!, parent: nextPath.split('/').slice(0, -1).join('/') });
          }
        }
        patchView({ tabs: nextTabs, pinnedTabs: nextPinned, ...(nextActivePath ? { lastPath: nextActivePath } : {}) }, true);
        setSelection(result.moved.map(moved => moved.destination));
        const what = result.moved.length === 1 ? `「${result.moved[0].destination.split('/').at(-1)}」` : `${result.moved.length} 项`;
        const links = result.rewritten > 0 ? `，并更新了 ${result.files.length} 篇笔记里的 ${result.rewritten} 处链接` : '';
        const skipped = result.skipped.length ? `（${result.skipped.length} 个过大文件未改写链接）` : '';
        setToast(`已移动 ${what}${links}${skipped}`);
      });
    };
    if (touchesCurrent) void flushBeforeLeave().then(proceed);
    else proceed();
  }
  function renameEntry(target: Entry, raw: string) {
    setRenaming(null);
    const name = raw.trim();
    if (!name || name === target.name || name === noteStem(target.name)) return;
    const extension = target.kind === 'folder' ? '' : extensionOf(target.name);
    const finalName = extension && !name.toLowerCase().endsWith(extension.toLowerCase()) ? name + extension : name;
    if (finalName === target.name) return;
    moveEntries([{ path: target.path, parent: target.parent, name: finalName }]);
  }
  function trashEntries(targets: Entry[]) {
    if (!targets.length) return;
    show({ kind: 'trash', entries: targets });
  }
  async function confirmTrash() {
    const targets = popup?.kind === 'trash' ? popup.entries : [];
    if (!targets.length) return;
    let remainingTabs = openTabs.map(t => t.path);
    let remainingPinned = [...view.pinnedTabs];
    let closedActive = false;
    for (const target of targets) {
      const containsOpen = activePath === target.path || activePath.startsWith(target.path + '/');
      await mutation('trash', { path: target.path }, () => {
        remainingTabs = remainingTabs.filter(p => p !== target.path && !p.startsWith(target.path + '/'));
        remainingPinned = remainingPinned.filter(p => p !== target.path && !p.startsWith(target.path + '/'));
        if (containsOpen) {
          clearDraft(activePath);
          closedActive = true;
        }
        setFolder(target.parent);
      });
      setSelection(paths => paths.filter(path => path !== target.path && !path.startsWith(target.path + '/')));
    }
    if (closedActive) {
      const fallback = remainingTabs[0] ? entryByPath.get(remainingTabs[0]) : undefined;
      patchView({ tabs: remainingTabs, pinnedTabs: remainingPinned, lastPath: fallback?.path ?? '' }, true);
      if (fallback) open(fallback, '', { keepTabs: true });
      else clearActiveDocument();
    } else if (remainingTabs.length !== openTabs.length) {
      patchView({ tabs: remainingTabs, pinnedTabs: remainingPinned }, true);
    }
    setClipboard(current => current && current.paths.some(path => targets.some(target => target.path === path)) ? null : current);
  }
  function copySelection(paths: string[], cut: boolean) {
    const movable = paths.filter(path => !entryByPath.get(path)?.section);
    if (!movable.length) { setToast('PARA 分类入口不能剪切或复制'); return; }
    setClipboard({ mode: cut ? 'cut' : 'copy', paths: movable });
    setToast(cut ? `已剪切 ${movable.length} 项，在目标文件夹粘贴` : `已复制 ${movable.length} 项，在目标文件夹粘贴`);
  }
  async function pasteInto(target: string) {
    if (!clipboard || busy) return;
    const paths = clipboard.paths.filter(path => path !== target && !target.startsWith(path + '/'));
    if (!paths.length) return;
    if (clipboard.mode === 'cut') {
      moveEntries(paths.map(path => ({ path, parent: target })), () => setClipboard(null));
      return;
    }
    setBusy(true);
    setError('');
    try {
      for (const path of paths) await request('duplicate', { path, parent: target, library: library.id });
      setToast(`已复制 ${paths.length} 项到「${target || '根目录'}」`);
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  async function uploadFiles(files: File[], target: string) {
    if (!files.length) return;
    setBusy(true);
    setError('');
    let uploaded = 0;
    try {
      for (const file of files) {
        await request('uploadAsset', { name: file.name, parent: target || undefined, dataBase64: await fileToBase64(file), library: library.id });
        uploaded += 1;
      }
      setToast(target ? `已上传 ${uploaded} 个文件到「${target}」` : `已上传 ${uploaded} 个文件到附件目录`);
    } catch (reason) { setError(message(reason)); if (uploaded) setToast(`已上传 ${uploaded} 个文件`); }
    finally { setBusy(false); }
  }
  function openFile(targetPath = entry?.path) {
    if (targetPath !== undefined) {
      void request('openFile', { path: targetPath, library: library.id }).catch(reason => setError(message(reason)));
    }
  }
  function revealFile(targetPath = entry?.path) {
    if (targetPath !== undefined) {
      void request('revealFile', { path: targetPath, library: library.id }).catch(reason => setError(message(reason)));
    }
  }

  // ---- Context menus ----
  const newSub: MenuLeaf[] = [
    { id: 'new-note', label: '笔记', icon: FilePlus2, shortcut: `${mod}N` },
    { id: 'new-folder', label: '文件夹', icon: FolderPlus },
    { id: 'new-html', label: 'HTML 页面', icon: Code2 },
  ];
  function treeMenuGroups(targets: Entry[], blank: boolean): MenuGroups {
    const fm = fileManagerName();
    if (blank || !targets.length) {
      return [
        [{ id: 'new', label: '新建', icon: Plus, sub: newSub }],
        [
          { id: 'paste', label: '粘贴', icon: ClipboardPaste, shortcut: `${mod}V`, disabled: !clipboard },
          { id: 'collapse-all', label: '折叠全部', icon: ChevronsDownUp },
        ],
        [{ id: 'settings', label: '知识库设置', icon: Settings2 }],
      ];
    }
    const single = targets.length === 1 ? targets[0] : null;
    const locked = targets.every(target => target.section);
    const isFolder = single?.kind === 'folder';
    const isNote = single?.kind === 'markdown' || single?.kind === 'html';
    const groups: MenuGroups = [];
    if (single && !isFolder) {
      groups.push([{ id: 'open-new-tab', label: '在新标签页打开', icon: SquarePlus }]);
    }
    if (isFolder) groups.push([{ id: 'new', label: '新建', icon: Plus, sub: newSub }]);
    groups.push([
      { id: 'cut', label: '剪切', icon: Scissors, shortcut: `${mod}X`, disabled: locked },
      { id: 'copy', label: '复制', icon: Copy, shortcut: `${mod}C`, disabled: locked },
      ...(isFolder ? [{ id: 'paste', label: '粘贴到此文件夹', icon: ClipboardPaste, shortcut: `${mod}V`, disabled: !clipboard } as MenuLeaf] : []),
    ]);
    if (single) {
      groups.push([
        { id: 'reveal', label: `在 ${fm} 中显示`, icon: FolderSearch },
        { id: 'open-external', label: isFolder ? `在 ${fm} 中打开` : '使用默认应用打开', icon: isFolder ? FolderOpen : ExternalLink },
      ]);
      const quick: MenuLeaf[] = [];
      if (isNote) quick.push({ id: 'ask-ai', label: '带入临时聊天', icon: Sparkles }, { id: 'copy-wikilink', label: `复制双链 [[${label(single.name)}]]`, icon: Link2 });
      quick.push({ id: 'copy-relative-path', label: '复制相对路径', icon: Copy }, { id: 'copy-full-path', label: '复制完整路径', icon: ClipboardCopy });
      groups.push(quick);
      if (!single.section) {
        groups.push([
          ...(!isFolder ? [{ id: 'duplicate', label: '创建副本', icon: CopyPlus } as MenuLeaf] : []),
          { id: 'rename', label: '重命名', icon: Pencil, shortcut: 'F2' },
          { id: 'move', label: '移动到…', icon: FolderInput },
        ]);
      }
    } else {
      groups.push([{ id: 'move', label: `移动 ${targets.length} 项到…`, icon: FolderInput }]);
    }
    if (!locked) {
      groups.push([{ id: 'trash', label: targets.length > 1 ? `移到废纸篓（${targets.length} 项）` : '移到废纸篓', icon: Trash2, danger: true, shortcut: 'Del' }]);
    }
    return groups;
  }
  function onTreeMenu(id: string, targets: Entry[]) {
    const first = targets[0];
    const paths = targets.map(target => target.path);
    switch (id) {
      case 'new-note': newEntry(first?.path ?? undefined, 'markdown'); return;
      case 'new-folder': newEntry(first?.path ?? undefined, 'folder'); return;
      case 'new-html': newEntry(first?.path ?? undefined, 'html'); return;
      case 'paste': void pasteInto(first?.kind === 'folder' ? first.path : first?.parent ?? defaultParent()); return;
      case 'collapse-all': patchView({ expanded: [] }); return;
      case 'settings': show({ kind: 'settings' }); return;
      case 'cut': copySelection(paths, true); return;
      case 'copy': copySelection(paths, false); return;
      case 'rename': if (first) setRenaming(first.path); return;
      case 'move': if (targets.length) show({ kind: 'move', entries: targets }); return;
      case 'trash': trashEntries(targets); return;
    }
    if (!first) return;
    switch (id) {
      case 'open-new-tab': if (first && first.kind !== 'folder') open(first, '', { newTab: true }); return;
      case 'reveal': revealFile(first.path); return;
      case 'open-external': openFile(first.path); return;
      case 'ask-ai': askAboutNote(first.path); return;
      case 'copy-wikilink': {
        const wikilink = `[[${label(first.name)}]]`;
        copyPlainText(wikilink, `已复制双链 ${wikilink}`);
        return;
      }
      case 'copy-relative-path':
        copyPlainText(first.path, '已复制相对路径');
        return;
      case 'copy-full-path':
        void request('copyFullPath', { path: first.path, library: library.id })
          .then(() => setToast('已复制完整路径'))
          .catch(reason => setError(message(reason)));
        return;
      case 'duplicate':
        void mutation<Entry>('duplicate', { path: first.path }, created => {
          setToast(`已创建副本「${created.name}」`);
          open(created);
        });
        return;
    }
  }
  async function exportCurrentNote(kind: 'pdf' | 'html') {
    if (!opened || opened.note.format !== 'markdown') return;
    setToast(kind === 'pdf' ? '正在排版导出 PDF…' : '正在生成 HTML…');
    try {
      const title = label(entry?.name || 'note');
      const html = await buildExportHtml({
        title,
        rawMarkdown: opened.text,
        from: opened.note.path,
        library: library.id,
        liveRoot: mode === 'live' ? readingRef.current : null,
      });
      const res = await request<{ saved: boolean; canceled?: boolean; filePath?: string }>(
        kind === 'pdf' ? 'exportPdf' : 'exportHtml',
        { path: opened.note.path, title, html, library: library.id },
      );
      if (res?.saved) setToast(kind === 'pdf' ? '已导出 PDF' : '已导出独立 HTML');
    } catch (reason) {
      setError(message(reason));
    }
  }

  function openEntryByPath(targetPath: string) {
    const found = entryByPath.get(targetPath);
    if (found) { open(found); return; }
    const ext = targetPath.slice(targetPath.lastIndexOf('.')).toLowerCase();
    const kind = ext === '.pdf' ? 'pdf'
      : ['.xlsx', '.xls', '.csv'].includes(ext) ? 'spreadsheet'
        : ext === '.docx' ? 'docx'
          : ext === '.pptx' ? 'pptx'
            : ['.png', '.gif', '.jpg', '.jpeg', '.webp', '.avif', '.svg'].includes(ext) ? 'image'
              : ext === '.html' || ext === '.htm' ? 'html' : 'markdown';
    const name = targetPath.split('/').at(-1) || targetPath;
    const parent = targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : '';
    open({ path: targetPath, parent, name, kind });
  }

  function documentGroups(): MenuGroups {
    if (!entry) {
      return [
        [{ id: 'new', label: '新建', icon: Plus, sub: newSub }],
        [{ id: 'switcher', label: '快速打开…', icon: Search, shortcut: `${mod}O` }],
        [{ id: 'settings', label: '知识库设置', icon: Settings2 }],
      ];
    }
    if (!editable) {
      return [
        [{ id: 'reveal', label: `在 ${fileManagerName()} 中显示`, icon: FolderSearch }, { id: 'open-external', label: '使用默认应用打开', icon: ExternalLink }],
        [{ id: 'new-note', label: '新建笔记', icon: FilePlus2, shortcut: `${mod}N` }, { id: 'switcher', label: '快速打开…', icon: Search, shortcut: `${mod}O` }],
        [{ id: 'settings', label: '知识库设置', icon: Settings2 }],
      ];
    }
    const groups: MenuGroups = [
      [
        { id: 'mode-live', label: format === 'html' ? '预览' : '实时编辑', icon: Eye, checked: mode === 'live' },
        { id: 'mode-source', label: '源码模式', icon: Code2, checked: mode === 'source', shortcut: `${mod}/` },
      ],
      [{ id: 'ask-ai', label: '带入临时聊天', icon: Sparkles }, { id: 'copy-note', label: '复制全文', icon: Copy }],
    ];
    if (format === 'markdown') {
      groups.push([
        { id: 'export-pdf', label: '导出为 PDF…', icon: FileDown },
        { id: 'export-html', label: '导出为独立 HTML…', icon: Download },
      ]);
    }
    groups.push(
      [{ id: 'reveal', label: `在 ${fileManagerName()} 中显示`, icon: FolderSearch }, { id: 'open-external', label: '使用默认应用打开', icon: ExternalLink }],
      [{ id: 'new-note', label: '新建笔记', icon: FilePlus2, shortcut: `${mod}N` }, { id: 'switcher', label: '快速打开…', icon: Search, shortcut: `${mod}O` }],
      [{ id: 'settings', label: '知识库设置', icon: Settings2 }],
    );
    return groups;
  }
  function onDocumentMenu(id: string) {
    switch (id) {
      case 'mode-live': switchMode('live'); return;
      case 'mode-source': switchMode('source'); return;
      case 'copy-note': copyCurrentNote(); return;
      case 'export-pdf': void exportCurrentNote('pdf'); return;
      case 'export-html': void exportCurrentNote('html'); return;
      case 'new-note': newEntry(undefined, 'markdown'); return;
      case 'switcher': setSwitcher(true); return;
      case 'settings': show({ kind: 'settings' }); return;
    }
    if (entry) onTreeMenu(id, [entry]);
  }

  function applyAppearance(patch: Partial<Appearance>) {
    void changeAppearance(patch).catch(reason => setError(message(reason)));
  }
  const close = () => { if (!busy) show(null); };

  function handleSourceKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const el = event.currentTarget;
    const { value, selectionStart: start, selectionEnd: end } = el;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    if (event.shiftKey) {
      const lines = value.slice(lineStart, end).split('\n');
      const outdented = lines.map(line => line.replace(/^(?:\t| {1,2})/, ''));
      if (outdented.every((line, index) => line === lines[index])) return;
      el.setSelectionRange(lineStart, end);
      document.execCommand('insertText', false, outdented.join('\n'));
      if (start === end) {
        const caret = Math.max(lineStart, start - (lines[0].length - outdented[0].length));
        el.setSelectionRange(caret, caret);
      } else {
        el.setSelectionRange(lineStart, lineStart + outdented.join('\n').length);
      }
      return;
    }
    if (start === end) {
      // execCommand keeps the textarea's native undo stack intact; 2 spaces matches Markdown list & code indentation.
      document.execCommand('insertText', false, '  ');
      return;
    }
    const indented = value.slice(lineStart, end).split('\n').map(line => '  ' + line).join('\n');
    el.setSelectionRange(lineStart, end);
    document.execCommand('insertText', false, indented);
    el.setSelectionRange(lineStart, lineStart + indented.length);
  }

  const shortcuts = useRef({
    save,
    newNote: () => {},
    toggleMode: () => {},
    openSwitcher: () => {},
    closeActiveTab: () => {},
    nextTab: () => {},
    prevTab: () => {},
    toggleNav: () => {},
  });
  shortcuts.current = {
    save,
    newNote: () => newEntry(),
    toggleMode: () => { if (opened) switchMode(mode === 'live' ? 'source' : 'live'); },
    openSwitcher: () => setSwitcher(true),
    closeActiveTab: () => { if (activePath) closeTab(activePath); },
    nextTab: () => cycleTab(1),
    prevTab: () => cycleTab(-1),
    toggleNav: () => setNav(v => !v),
  };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.isComposing) return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === ']') { event.preventDefault(); shortcuts.current.nextTab(); return; }
      if (event.shiftKey && key === '[') { event.preventDefault(); shortcuts.current.prevTab(); return; }
      switch (key) {
        case 'k':
          event.preventDefault();
          setNav(true);
          requestAnimationFrame(() => searchRef.current?.focus());
          break;
        case 's':
          event.preventDefault();
          if (latest.current?.external === undefined) void shortcuts.current.save();
          break;
        case 'n':
          event.preventDefault();
          shortcuts.current.newNote();
          break;
        case 'o':
          event.preventDefault();
          shortcuts.current.openSwitcher();
          break;
        case 'w':
          if (latest.current || document.querySelector('.notes-tab')) {
            event.preventDefault();
            shortcuts.current.closeActiveTab();
          }
          break;
        case '\\':
          event.preventDefault();
          shortcuts.current.toggleNav();
          break;
        case '/':
          event.preventDefault();
          shortcuts.current.toggleMode();
          break;
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);

  return <main className="notes-shell" data-nav={nav} data-outline={outline && editable}
    style={{ '--tree-width': sidebarWidth + 'px' } as React.CSSProperties}>
    {nav && <>
      <button className="notes-nav-scrim" aria-label="关闭目录" type="button" onClick={() => setNav(false)} />
      <NotesTree tree={tree} sections={sections} selected={activePath} folder={folder}
        searchRef={searchRef} query={query} search={search} searching={searching} onQuery={setQuery}
        selection={selection} onSelection={setSelection}
        onOpen={open} onOpenInNewTab={item => open(item, '', { newTab: true })} onFolder={setFolder}
        revealTarget={revealTarget}
        expanded={view.expanded} onExpandedChange={expanded => patchView({ expanded })}
        creating={creating} onCreate={inlineCreate} onCancelCreating={() => setCreating(null)}
        renaming={renaming} onRename={renameEntry} onCancelRenaming={() => setRenaming(null)} onStartRename={target => setRenaming(target.path)}
        onTrash={paths => trashEntries(paths.flatMap(path => { const found = entryByPath.get(path); return found ? [found] : []; }))}
        onDropMove={(paths, target) => moveEntries(paths.map(path => ({ path, parent: target })))}
        onUpload={uploadFiles}
        onCopy={paths => copySelection(paths, false)} onCut={paths => copySelection(paths, true)}
        onPaste={target => { void pasteInto(target); }}
        onCollapseAll={() => patchView({ expanded: [] })}
        menuGroups={treeMenuGroups} onMenuAction={onTreeMenu}
        onNew={newEntry} onSettings={() => show({ kind: 'settings' })}
        welcome={missingSections && !treeError} width={sidebarWidth} onResize={width => patchView({ sidebarWidth: width })} />
    </>}
    <section className="notes-content" aria-label="笔记阅读与编辑">
      <header className="notes-toolbar">
        <IconButton label={nav ? '收起目录' : '展开目录'} aria-pressed={nav} onClick={() => setNav(!nav)}><PanelLeft size="calc(var(--icon-md) + 1px)" /></IconButton>
        <TabBar
          tabs={openTabs}
          activePath={activePath}
          pinnedTabs={pinnedSet}
          dirtyPath={dirty ? activePath : ''}
          onSelect={item => open(item, '', { keepTabs: true })}
          onClose={closeTab}
          onCloseOthers={closeOtherTabs}
          onCloseRight={closeRightTabs}
          onCloseAll={closeAllTabs}
          onTogglePin={togglePinTab}
          onReorder={reorderTabs}
          onDropEntries={dropEntriesToTabBar}
          onNewNote={() => newEntry(undefined, 'markdown')}
          onReveal={revealFile}
          onCopyRelativePath={p => copyPlainText(p, '已复制相对路径')}
        />
        <div className="toolbar-actions">
          {editable && <IconButton label="大纲与反向链接" aria-pressed={outline} onClick={() => patchView({ outline: !outline })}><ListTree size="calc(var(--icon-md) + 1px)" /></IconButton>}
          <ThemeMenu selected={appearance.theme} onChange={theme => applyAppearance({ theme })} />
          <MoreMenu groups={documentGroups()} onSelect={onDocumentMenu}>
            <IconButton label="更多" aria-haspopup="menu"><MoreHorizontal size="var(--icon-md)" /></IconButton>
          </MoreMenu>
        </div>
      </header>
      {activePath && (
        <TreeContextMenu groups={documentGroups()} onSelect={onDocumentMenu}>
          <div className="notes-breadcrumb-bar">
            <Breadcrumb path={activePath} onRevealFolder={revealFolderInSidebar} />
          </div>
        </TreeContextMenu>
      )}
      {(error || treeError) && <div className="error-strip" role="alert"><span>{error || treeError}</span>
        {treeError && <button type="button" onClick={() => setRefresh(value => value + 1)}>重试</button>}
        <IconButton label="关闭提示" onClick={() => { setError(''); setTreeError(''); }}><X size="var(--icon-sm)" /></IconButton>
      </div>}
      {clipboard && <div className="clipboard-strip" role="status">
        <span>{clipboard.mode === 'cut' ? '已剪切' : '已复制'} {clipboard.paths.length} 项 — 在目标文件夹右键「粘贴」或按 {mod}V</span>
        <IconButton label="清空剪贴板" onClick={() => setClipboard(null)}><X size="var(--icon-sm)" /></IconButton>
      </div>}
      {conflict && opened && <div className="conflict-strip" role="alert">
        <span>{opened.external ? '磁盘上的版本已修改，本地内容已保留。' : '磁盘上的文件已移走，本地内容已保留。'}</span>
        <button type="button" onClick={() => {
          clearDraft(activePath);
          if (opened.external) setDraft({ note: opened.external, text: opened.external.text });
          else { setEntry(null); setDraft(null); }
          setError('');
        }}>用外部版本</button>
        <button type="button" disabled={saving} onClick={() => void save(opened.external?.revision ?? null)}>保留我的</button>
        <button type="button" onClick={() => show({ kind: 'compare' })}>查看差异</button>
      </div>}
      {opened?.note.format === 'html' && mode !== 'source' && <div className="html-toolbar">
        <div className="html-mode-switch" role="group" aria-label="HTML 预览模式">
          <button type="button" aria-pressed={htmlInteractive} onClick={() => setHtmlInteractive(true)}>交互</button>
          <button type="button" aria-pressed={!htmlInteractive} onClick={() => setHtmlInteractive(false)}>静态</button>
        </div>
        <button type="button" onClick={() => openFile()}><ExternalLink size="calc(var(--icon-xs) + 1px)" />用浏览器打开</button>
      </div>}
      <div className="notes-body">
        <div className="notes-document" data-mode={opened ? mode : 'live'}>
          {opened ? <>
            {mode === 'source' && <div className="note-editor">
              <textarea ref={editRef} aria-label="笔记源码" spellCheck={false} value={opened.text}
                onBlur={() => { void flushBeforeLeave(); }}
                onScroll={scheduleScrollSave}
                onKeyDown={handleSourceKeyDown}
                onChange={event => {
                  const value = event.target.value;
                  setDraft(current => current && { ...current, text: current.note.text.includes('\r\n')
                    ? value.replace(/\r?\n/g, '\r\n') : value });
                }} />
              <footer>
                <span>{opened.note.format === 'html' ? 'HTML 源码' : 'Markdown 源码'}</span>
                <div className="note-editor-footer-right">
                  <span>{opened.text.split('\n').length} 行</span>
                </div>
              </footer>
            </div>}
            {mode === 'live' && opened.note.format === 'markdown' && <div className="note-reading is-live-mode" ref={readingRef} onScroll={scheduleScrollSave}>
              <LiveMarkdownEditor
                key={activePath}
                from={activePath}
                text={opened.text}
                scheme={scheme}
                library={library.id}
                treeEntries={tree.entries}
                hasObsidian={Boolean(tree.hasObsidian)}
                autoFocusEmpty={!opened.text.trim()}
                onBlur={() => { void flushBeforeLeave(); }}
                onChange={nextValue => {
                  setDraft(current => current && { ...current, text: nextValue });
                }}
                onLink={openLink}
                onOpenEntry={openEntryByPath}
                onRevealFile={revealFile}
                onOpenExternal={openFile}
                onHeadings={setHeadings}
                onNotice={setToast}
              />
            </div>}
            {mode === 'live' && opened.note.format === 'html' && <div className="note-reading" ref={readingRef}>
              <HtmlReader key={activePath} text={opened.text} from={activePath} library={library.id} scheme={scheme} themeKey={themeKey} interactive={htmlInteractive} />
            </div>}
          </> : entry && !editable ? <AttachmentReader entry={entry} library={library.id} scheme={scheme} paper={view.docPaper} onPaperChange={docPaper => patchView({ docPaper }, true)} open={() => openFile()} reveal={() => revealFile()} onNotice={setToast} />
            : entry ? <div className="note-rendering" role="status">{error ? '无法打开此笔记' : '正在读取笔记…'}</div>
              : <div className="library-start">
                <p className="library-start-hint">
                  <kbd>{mod} O</kbd><span>打开笔记</span>
                  <span className="library-start-sep" aria-hidden="true">·</span>
                  <kbd>{mod} N</kbd><span>新建</span>
                  <span className="library-start-sep" aria-hidden="true">·</span>
                  <span>从左侧目录选择</span>
                </p>
              </div>}
        </div>
        {outline && editable && <ResizableOutline width={appearance.outlineWidth} onResize={outlineWidth => applyAppearance({ outlineWidth })}>
          <div className="outline-tabs" role="tablist" aria-label="大纲面板">
            <button type="button" className="outline-tab" role="tab" aria-selected={outlineTab === 'outline'} onClick={() => patchView({ outlineTab: 'outline' })}>
              <ListTree size="var(--icon-xs)" aria-hidden="true" /><span>大纲</span>
              {headings.length > 0 && <span className="outline-tab-count">{headings.length}</span>}
            </button>
            <button type="button" className="outline-tab" role="tab" aria-selected={outlineTab === 'backlinks'} onClick={() => patchView({ outlineTab: 'backlinks' })}>
              <Link2 size="var(--icon-xs)" aria-hidden="true" /><span>反链</span>
              {backlinks.length > 0 && <span className="outline-tab-count">{backlinks.length}</span>}
            </button>
            <IconButton label="收起大纲" onClick={() => patchView({ outline: false })}><X size="calc(var(--icon-xs) + 1px)" /></IconButton>
          </div>
          <div className="outline-content" role="tabpanel" onScroll={() => setOutlineTip(null)}>
            {outlineTab === 'outline' ? (headings.length ? <nav className="outline-nav" aria-label="大纲">{headings.map((heading, idx) => <button className="pane-row outline-row" type="button"
              key={heading.id} data-level={heading.level} data-current={anchor === heading.id || undefined}
              aria-current={anchor === heading.id ? 'location' : undefined}
              style={{ paddingInlineStart: (heading.level - 1) * 10 + 10 }}
              onMouseEnter={(e) => {
                const span = e.currentTarget.querySelector('span');
                if (!span || span.scrollWidth <= span.clientWidth + 1) { setOutlineTip(null); return; }
                const rect = e.currentTarget.getBoundingClientRect();
                setOutlineTip({ text: heading.text, top: rect.top + rect.height / 2, right: window.innerWidth - rect.left + 8 });
              }}
              onMouseLeave={() => setOutlineTip(null)}
              onClick={() => {
                setOutlineTip(null);
                setAnchor(heading.id);
                const targetIdx = heading.index ?? idx;
                if (mode === 'source') {
                  pendingJumpRef.current = heading.id;
                  switchMode('live');
                } else {
                  scrollHeadingIntoView(heading.id, targetIdx);
                }
              }}><span>{heading.text}</span></button>)}</nav>
              : <p className="outline-empty">此笔记暂无标题小节</p>)
              : (backlinks.length ? <nav className="outline-backlinks" aria-label="反向链接">{backlinks.map(item =>
                <button className="pane-row outline-row" type="button" key={item.path}
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setOutlineTip({ text: item.path, top: rect.top + rect.height / 2, right: window.innerWidth - rect.left + 8 });
                  }}
                  onMouseLeave={() => setOutlineTip(null)}
                  onClick={() => { setOutlineTip(null); open(item); }}>
                  <FileText size="var(--icon-sm)" aria-hidden="true" />
                  <span>{label(item.name)}</span>
                </button>)}</nav>
                : <p className="outline-empty">暂无其他笔记引用</p>)}
          </div>
          {outlineTip && (
            <div className="outline-hover-tooltip" role="tooltip" style={{ top: outlineTip.top, right: outlineTip.right }}>
              {outlineTip.text}
            </div>
          )}
        </ResizableOutline>}
      </div>
    </section>
    {switcher && <QuickSwitcher entries={tree.entries} onOpen={open} onClose={() => setSwitcher(false)} />}
    {popup?.kind === 'settings' && <Modal title="知识库设置" onClose={close}>
      <div className="dialog-content settings-actions">
        <small><FolderOpen size="calc(var(--icon-sm) + 1px)" />当前目录　{library.name}</small>
        <button className="secondary" type="button" onClick={() => { show(null); openFile(''); }}>在系统文件管理器中打开目录</button>
        <button className="secondary" type="button" disabled={busy} onClick={() => void mutation('initialize', {})}>补齐 PARA 目录和规范</button>
        <button className="secondary" type="button" disabled={choosing} onClick={() => { void flushBeforeLeave().then(() => choose()); }}>选择其他目录</button>
        <p className="quiet">补齐时沿用已有分类名，并保留现有笔记和规范。</p>
        {(dialogError || rootError) && <p className="dialog-error" role="alert">{dialogError || rootError}</p>}
      </div>
    </Modal>}
    {popup?.kind === 'move' && <MoveEntry entries={popup.entries} folders={tree.entries.filter(item => item.kind === 'folder')}
      busy={busy} error={dialogError} onClose={close} onMove={parent => moveEntries(popup.entries.map(target => ({ path: target.path, parent })))} />}
    {popup?.kind === 'trash' && <Modal title="移到废纸篓" onClose={close}>
      <div className="dialog-content">
        {popup.entries.length === 1
          ? <p>将「{popup.entries[0].name}」移到系统废纸篓？</p>
          : <p>将以下 {popup.entries.length} 项移到系统废纸篓？<ul className="trash-list">{popup.entries.map(target => <li key={target.path}>{label(target.name)}</li>)}</ul></p>}
        {dialogError && <p className="dialog-error" role="alert">{dialogError}</p>}
      </div>
      <footer><button className="secondary" type="button" onClick={close}>取消</button>
        <button className="danger" type="button" disabled={busy} onClick={() => void confirmTrash()}>移到废纸篓</button></footer>
    </Modal>}
    {popup?.kind === 'compare' && opened && <Modal title="查看差异" onClose={close} wide>
      <div className="dialog-content compare"><div><h3>磁盘版本</h3><pre>{opened.external?.text ?? '文件已移走'}</pre></div>
        <div><h3>本地草稿</h3><pre>{opened.text}</pre></div></div>
    </Modal>}
    {toast && (
      <div className="notes-toast" role="status" aria-live="polite">
        <Check size={13} aria-hidden="true" />
        <span>{toast}</span>
      </div>
    )}
  </main>;
}
