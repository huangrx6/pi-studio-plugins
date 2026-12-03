import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check, Code2, Copy, ExternalLink, Eye, FileText, Folder, FolderOpen,
  ListTree, MoreHorizontal, PanelLeft, PenLine, RefreshCw, Sparkles, X,
} from 'lucide-react';
import libraryIcon from '../../packages/notes-library/assets/icon.png';
import {
  askAboutNote, label, message, notePath, request, retry, useBridge,
  type Entry, type Library, type Note, type Save, type Search, type Section, type Tree,
} from './bridge';
import { DEFAULT_APPEARANCE, notesTheme, type Appearance, type Scheme } from './appearance';
import { AttachmentReader, HtmlReader, type Heading } from './Reader';
import { LiveMarkdownEditor } from './LiveMarkdownEditor';
import { EntryContextMenu, type ContextMenuState, type EntryMenuAction } from './ContextMenu';
import { NotesTree } from './NotesTree';
import { Modal, MoveEntry, NewEntry, type CreateKind } from './NotesDialogs';
import { Breadcrumb, IconButton, ThemeMenu } from './Toolbar';
import { ResizableOutline, SIDEBAR_BOUNDS } from './ResizableOutline';

type Mode = 'live' | 'source';
type Draft = { note: Note; text: string; external?: Note | null };
type StoredDraft = { text: string; revision: string };
type Popup = { kind: 'settings' | 'compare' } | { kind: 'create'; parent: string }
  | { kind: 'rename' | 'move' | 'trash'; entry: Entry };
const EMPTY_TREE: Tree = { entries: [], sections: {}, partial: false };
const MARKDOWN_MODES = [
  { key: 'live', short: '实时', text: '实时编辑渲染', icon: PenLine },
  { key: 'source', short: '源码', text: 'Markdown 源码', icon: Code2 },
] as const;
const HTML_MODES = [
  { key: 'live', short: '预览', text: 'HTML 实时预览', icon: Eye },
  { key: 'source', short: '源码', text: 'HTML 源码', icon: Code2 },
] as const;

function formatBadge(entry: Entry): string {
  switch (entry.kind) {
    case 'markdown': return 'MD';
    case 'html': return 'HTML';
    case 'pdf': return 'PDF';
    case 'spreadsheet': return entry.name.toLowerCase().endsWith('.csv') ? 'CSV' : 'XLSX';
    case 'docx': return 'DOCX';
    case 'pptx': return 'PPTX';
    case 'image': return 'IMG';
    default: return 'FILE';
  }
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
    appearance={appearance} changeAppearance={changeAppearance} scheme={palette.scheme} themeKey={themeKey} />;
  return <div className="knowledge-app" data-knowledge-theme={palette.id} data-theme-custom={palette.isCustom || undefined}
    style={palette.style}>{surface}</div>;
}

function NotesWorkspace({ library, sections, revision, choose, choosing, rootError, appearance, changeAppearance, scheme, themeKey }: {
  library: Library; sections: Section[]; revision: number; choose: () => Promise<void>; choosing: boolean; rootError: string;
  appearance: Appearance; changeAppearance: (patch: Partial<Appearance>) => Promise<void>; scheme: Scheme; themeKey: string;
}) {
  const [tree, setTree] = useState(EMPTY_TREE);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  const [searching, setSearching] = useState(false);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [folder, setFolder] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [mode, setMode] = useState<Mode>('live');
  const [nav, setNav] = useState(() => !matchMedia('(max-width: 730px)').matches);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('pi-studio:notes:sidebar-width'));
      if (Number.isFinite(saved) && saved >= SIDEBAR_BOUNDS.minimum && saved <= SIDEBAR_BOUNDS.maximum) return Math.round(saved);
    } catch { /* Ignore storage unavailability in restricted frames. */ }
    return SIDEBAR_BOUNDS.initial;
  });
  function updateSidebarWidth(next: number) {
    setSidebarWidth(next);
    try { localStorage.setItem('pi-studio:notes:sidebar-width', String(next)); } catch { /* Ignore storage unavailability. */ }
  }
  const [outline, setOutline] = useState(false);
  const [htmlInteractive, setHtmlInteractive] = useState(true);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [backlinks, setBacklinks] = useState<Entry[]>([]);
  const [anchor, setAnchor] = useState('');
  const [copiedPage, setCopiedPage] = useState(false);
  const [toast, setToast] = useState('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [error, setError] = useState('');
  const [treeError, setTreeError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const pendingJumpRef = useRef('');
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

  const startOverview = useMemo(() => {
    const docs = tree.entries.filter(item => item.kind !== 'folder');
    const topFolders = tree.entries.filter(item => item.kind === 'folder' && !item.parent);
    const sectionCards = topFolders.map(item => {
      const contained = docs.filter(doc => doc.path.startsWith(item.path + '/'));
      return { folder: item, count: contained.length, firstNote: contained[0] ?? null };
    });
    return { totalNotes: docs.length, sectionCards, featuredNotes: docs.slice(0, 6) };
  }, [tree.entries]);

  useEffect(() => {
    if (!copiedPage) return;
    const id = window.setTimeout(() => setCopiedPage(false), 1_500);
    return () => window.clearTimeout(id);
  }, [copiedPage]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(''), 1_800);
    return () => window.clearTimeout(id);
  }, [toast]);

  function copyPlainText(value: string): boolean {
    const input = document.createElement('textarea');
    input.value = value;
    input.className = 'clipboard-helper';
    document.body.append(input);
    input.select();
    const ok = document.execCommand('copy');
    input.remove();
    return ok;
  }

  function copyCurrentNote() {
    if (!opened) return;
    if (copyPlainText(opened.text)) setCopiedPage(true);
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
      void request<Search>('search', { query, library: library.id }).then(result => {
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

  const scrollHeadingIntoView = useCallback((id: string) => {
    if (!id) return false;
    const scroller = readingRef.current;
    const el = document.getElementById(id);
    if (!el) return false;
    if (scroller && scroller.contains(el)) {
      const targetTop = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
      scroller.scrollTop = Math.max(0, targetTop);
    } else {
      el.scrollIntoView({ block: 'start' });
    }
    return true;
  }, []);

  useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || !headings.length || mode === 'source') return;
    if (scrollHeadingIntoView(pending)) {
      pendingJumpRef.current = '';
    }
  }, [headings, mode, scrollHeadingIntoView]);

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

  function open(next: Entry, hash = '') {
    if (busy) return;
    if (next.path === activePath) {
      setAnchor(hash);
      if (hash) {
        if (mode === 'source') { pendingJumpRef.current = hash; setMode('live'); }
        else scrollHeadingIntoView(hash);
      }
      return;
    }
    void flushBeforeLeave();
    setError('');
    setDraft(null);
    setHeadings([]);
    pendingJumpRef.current = hash;
    setAnchor(hash);
    setEntry(next);
    setFolder(next.parent);
    if (matchMedia('(max-width: 730px)').matches) setNav(false);
  }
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
      if (mode === 'source') { pendingJumpRef.current = hash; setMode('live'); }
      else scrollHeadingIntoView(hash);
      return;
    }
    const direct = notePath(activePath, target);
    const files = tree.entries.filter(file => file.kind !== 'folder');
    const lookup = (path: string) => files.find(file => file.path === path || label(file.path) === path);
    const resolved = (direct && lookup(direct)) || (wiki && lookup(target));
    if (resolved) { open(resolved, hash); return; }
    const sameName = wiki ? files.filter(file => label(file.name).toLocaleLowerCase() === target.toLocaleLowerCase()) : [];
    if (sameName.length === 1) open(sameName[0], hash);
    else setError(sameName.length ? '有多篇同名笔记，链接可写完整的库内路径。' : '链接指向的文件目前不在知识库里。');
  }, [activePath, busy, mode, scrollHeadingIntoView, tree.entries]);

  const shortcuts = useRef({ save });
  shortcuts.current = { save };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.isComposing) return;
      switch (event.key.toLowerCase()) {
        case 'k':
          event.preventDefault();
          setNav(true);
          requestAnimationFrame(() => searchRef.current?.focus());
          break;
        case 's':
          event.preventDefault();
          if (latest.current?.external === undefined) void shortcuts.current.save();
          break;
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);

  function newEntry(parent?: string) {
    show({ kind: 'create', parent: parent ?? (folder && tree.entries.some(file => file.path === folder)
      ? folder : tree.sections.inbox ?? '') });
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
    void mutation<Save | { path: string }>('create', { name, kind, parent }, result => {
      if ('status' in result && result.status === 'conflict') {
        show({ kind: 'create', parent });
        setDialogError('这个位置已经有同名笔记。');
        return;
      }
      if ('note' in result) {
        const note = result.note;
        void flushBeforeLeave();
        setEntry({ path: note.path, parent, name, kind });
        setFolder(parent);
        setDraft({ note, text: note.text });
        setMode(kind === 'html' ? 'source' : 'live');
        if (kind === 'html') requestAnimationFrame(() => editRef.current?.focus());
        if (matchMedia('(max-width: 730px)').matches) setNav(false);
      } else setFolder(result.path);
    });
  }
  function move(source: Entry, parent: string, name: string) {
    const containsOpen = activePath === source.path || activePath.startsWith(source.path + '/');
    const run = async () => {
      if (containsOpen) await flushBeforeLeave();
      void mutation<{ path: string }>('move', { path: source.path, parent, name }, result => {
        if (containsOpen && entry) {
          const nextPath = result.path + activePath.slice(source.path.length);
          setDraft(null);
          setEntry({ ...entry, path: nextPath, name: nextPath.split('/').at(-1)!, parent: nextPath.split('/').slice(0, -1).join('/') });
        }
        setFolder(parent);
      });
    };
    void run();
  }
  function trash(source: Entry) {
    const containsOpen = activePath === source.path || activePath.startsWith(source.path + '/');
    void mutation('trash', { path: source.path }, () => {
      if (containsOpen) { clearDraft(activePath); setEntry(null); setDraft(null); setHeadings([]); }
      setFolder(source.parent);
    });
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
  function handleEntryAction(action: EntryMenuAction, target: Entry) {
    switch (action) {
      case 'new':
        newEntry(target.path);
        return;
      case 'reveal':
        revealFile(target.path);
        return;
      case 'open-external':
        openFile(target.path);
        return;
      case 'ask-ai':
        askAboutNote(target.path);
        return;
      case 'copy-wikilink': {
        const wikilink = `[[${label(target.name)}]]`;
        if (copyPlainText(wikilink)) setToast(`已复制双链 ${wikilink}`);
        return;
      }
      case 'copy-relative-path':
        if (copyPlainText(target.path)) setToast('已复制相对路径');
        return;
      case 'copy-full-path':
        void request('copyFullPath', { path: target.path, library: library.id })
          .then(() => setToast('已复制完整路径'))
          .catch(reason => setError(message(reason)));
        return;
      case 'duplicate':
        void mutation<Entry>('duplicate', { path: target.path }, created => {
          setToast(`已创建副本「${created.name}」`);
          open(created);
        });
        return;
      case 'rename':
      case 'move':
      case 'trash':
        show({ kind: action, entry: target });
        return;
    }
  }

  function applyAppearance(patch: Partial<Appearance>) {
    void changeAppearance(patch).catch(reason => setError(message(reason)));
  }
  const hasNotes = tree.entries.some(item => item.kind !== 'folder');
  const availableModes = opened?.note.format === 'html' ? HTML_MODES : MARKDOWN_MODES;
  const close = () => { if (!busy) show(null); };

  return <main className="notes-shell" data-nav={nav} data-outline={outline && editable}
    style={{ '--tree-width': sidebarWidth + 'px' } as React.CSSProperties}>
    {nav && <>
      <button className="notes-nav-scrim" aria-label="关闭目录" type="button" onClick={() => setNav(false)} />
      <NotesTree tree={tree} sections={sections} selected={activePath} folder={folder}
        searchRef={searchRef} query={query} search={search} searching={searching} onQuery={setQuery}
        onOpen={open} onFolder={setFolder}
        onManage={(target, pos) => setContextMenu({ entry: target, x: pos.x, y: pos.y })}
        onNew={newEntry} onSettings={() => show({ kind: 'settings' })}
        onDrop={(source, target) => { if (source.parent !== target) move(source, target, source.name); }}
        welcome={missingSections && !treeError} width={sidebarWidth} onResize={updateSidebarWidth} />
    </>}
    <section className="notes-content" aria-label="笔记阅读与编辑">
      <header className="notes-toolbar">
        <div
          className="breadcrumb"
          onContextMenu={event => {
            if (!entry) return;
            event.preventDefault();
            setContextMenu({ entry, x: event.clientX, y: event.clientY });
          }}
        >
          <IconButton label={nav ? '收起目录' : '展开目录'} aria-pressed={nav} onClick={() => setNav(!nav)}><PanelLeft size="calc(var(--icon-md) + 1px)" /></IconButton>
          <Breadcrumb path={activePath} />
        </div>
        <div className="toolbar-actions">
          {opened && <div className="modes" role="group" aria-label="切换编辑视图">
            {availableModes.map(({ key, short, text, icon: Icon }) => (
              <button
                key={key}
                type="button"
                className="mode-pill-btn"
                aria-label={text}
                aria-pressed={mode === key}
                data-tooltip={text}
                onClick={() => setMode(key)}
              >
                <Icon size="var(--icon-sm)" aria-hidden="true" />
                <span>{short}</span>
              </button>
            ))}
          </div>}
          {opened && <span className="toolbar-divider" aria-hidden="true" />}
          {(opened || entry) && <div className="toolbar-group">
            {opened && <IconButton label="带入临时聊天" onClick={() => askAboutNote(activePath)}>
              <Sparkles size="var(--icon-md)" />
            </IconButton>}
            {opened && <IconButton label={copiedPage ? '已复制全文' : '复制全文'} onClick={copyCurrentNote}>
              {copiedPage ? <Check size="var(--icon-md)" /> : <Copy size="var(--icon-md)" />}
            </IconButton>}
            {entry && <IconButton label="文档更多操作" onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              setContextMenu({ entry, x: rect.left, y: rect.bottom + 6 });
            }}><MoreHorizontal size="var(--icon-md)" /></IconButton>}
          </div>}
          {(opened || entry) && <span className="toolbar-divider" aria-hidden="true" />}
          <div className="toolbar-group">
            <ThemeMenu selected={appearance.theme} onChange={theme => applyAppearance({ theme })} />
            {editable && <IconButton label="大纲与反向链接" aria-pressed={outline} onClick={() => setOutline(!outline)}><ListTree size="calc(var(--icon-md) + 1px)" /></IconButton>}
          </div>
        </div>
      </header>
      {(error || treeError) && <div className="error-strip" role="alert"><span>{error || treeError}</span>
        {treeError && <button type="button" onClick={() => setRefresh(value => value + 1)}>重试</button>}
        <IconButton label="关闭提示" onClick={() => { setError(''); setTreeError(''); }}><X size="var(--icon-sm)" /></IconButton>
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
          <button type="button" aria-pressed={htmlInteractive} onClick={() => setHtmlInteractive(true)}>交互预览</button>
          <button type="button" aria-pressed={!htmlInteractive} onClick={() => setHtmlInteractive(false)}>静态预览</button>
        </div>
        <span>{htmlInteractive ? '已启用离线沙箱脚本（图表 / 表格 / 导出可用，屏蔽外网）' : '已禁用全部脚本（纯静态阅读）'}</span>
        <button type="button" onClick={() => openFile()}><ExternalLink size="calc(var(--icon-xs) + 1px)" />用浏览器打开</button>
      </div>}
      <div className="notes-body">
        <div className="notes-document" data-mode={opened ? mode : 'live'}>
          {opened ? <>
            {mode === 'source' && <div className="note-editor">
              <textarea ref={editRef} aria-label="笔记源码" spellCheck={false} value={opened.text}
                onBlur={() => { void flushBeforeLeave(); }}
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
            {mode === 'live' && opened.note.format === 'markdown' && <div className="note-reading is-live-mode" ref={readingRef}>
              <LiveMarkdownEditor
                key={activePath}
                from={activePath}
                text={opened.text}
                scheme={scheme}
                library={library.id}
                autoFocusEmpty={!opened.text.trim()}
                onBlur={() => { void flushBeforeLeave(); }}
                onChange={nextValue => {
                  setDraft(current => current && { ...current, text: nextValue });
                }}
                onLink={openLink}
                onHeadings={setHeadings}
              />
            </div>}
            {mode === 'live' && opened.note.format === 'html' && <div className="note-reading" ref={readingRef}>
              <HtmlReader key={activePath} text={opened.text} from={activePath} library={library.id} scheme={scheme} themeKey={themeKey} interactive={htmlInteractive} />
            </div>}
          </> : entry && !editable ? <AttachmentReader entry={entry} library={library.id} open={() => openFile()} />
            : entry ? <div className="note-rendering" role="status">{error ? '无法打开此笔记' : '正在读取笔记…'}</div>
              : <div className="library-start">
                <div className="library-start-hero">
                  <div className="library-start-eyebrow">
                    <span className="library-start-badge">{library.name}</span>
                    {startOverview.totalNotes > 0 && <span className="library-start-count">{startOverview.totalNotes} 篇文档</span>}
                  </div>
                  <h2>{hasNotes ? '选择一篇文档开始阅读' : '从第一篇笔记开始'}</h2>
                  <p>{hasNotes ? '在左侧目录浏览，或直接点选下方分类与最近文档继续阅读' : '支持 Markdown、HTML、PDF、Excel、Word、PPT 与图片，按 PARA 结构整理知识'}</p>
                </div>
                {startOverview.sectionCards.length > 0 && <div className="start-block">
                  <div className="start-block-title">知识分类</div>
                  <div className="start-sections-grid">
                    {startOverview.sectionCards.map(({ folder: item, count, firstNote }) => (
                      <a
                        key={item.path}
                        className="start-section-card"
                        href="#section"
                        onClick={event => {
                          event.preventDefault();
                          setFolder(item.path);
                          setNav(true);
                          if (firstNote) open(firstNote);
                        }}
                      >
                        <span className="start-card-icon"><Folder size="var(--icon-sm)" aria-hidden="true" /></span>
                        <span className="start-card-title">{item.name}</span>
                        <span className="start-card-meta">{count} 篇</span>
                      </a>
                    ))}
                  </div>
                </div>}
                {startOverview.featuredNotes.length > 0 && <div className="start-block">
                  <div className="start-block-title">快速阅读</div>
                  <div className="start-notes-grid">
                    {startOverview.featuredNotes.map(note => (
                      <a
                        key={note.path}
                        className="start-note-card"
                        href="#note"
                        onClick={event => {
                          event.preventDefault();
                          open(note);
                        }}
                      >
                        <div className="start-note-head">
                          <FileText size="var(--icon-sm)" aria-hidden="true" />
                          <span className="start-note-format">{formatBadge(note)}</span>
                        </div>
                        <strong className="start-note-title">{label(note.name)}</strong>
                        <span className="start-note-path">{note.parent ? note.parent.replaceAll('/', ' / ') : '根目录'}</span>
                      </a>
                    ))}
                  </div>
                </div>}
                <div className="start-shortcuts" aria-hidden="true">
                  <span><kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd> 全文搜索</span>
                  <span>编辑即自动保存</span>
                </div>
              </div>}
        </div>
        {outline && editable && <ResizableOutline width={appearance.outlineWidth} onResize={outlineWidth => applyAppearance({ outlineWidth })}>
          <header className="notes-pane-title">
            <ListTree size="var(--icon-md)" aria-hidden="true" />
            <h2>大纲与引用</h2>
            <IconButton label="收起大纲" onClick={() => setOutline(false)}><X size="calc(var(--icon-sm) + 1px)" /></IconButton>
          </header>
          <div className="outline-content">
            <div className="outline-section-label">
              <span>本页目录</span>
              {headings.length > 0 && <span className="outline-section-count">{headings.length}</span>}
            </div>
            <nav className="outline-nav" aria-label="大纲">{headings.length ? headings.map(heading => <button className="pane-row outline-row" type="button"
              key={heading.id} title={heading.text} data-level={heading.level} data-current={anchor === heading.id || undefined}
              aria-current={anchor === heading.id ? 'location' : undefined}
              style={{ paddingInlineStart: (heading.level - 1) * 10 + 10 }}
              onClick={() => {
                setAnchor(heading.id);
                if (mode === 'source') {
                  pendingJumpRef.current = heading.id;
                  setMode('live');
                } else {
                  requestAnimationFrame(() => scrollHeadingIntoView(heading.id));
                }
              }}><span>{heading.text}</span></button>) : <p className="outline-empty">此笔记暂无标题小节</p>}</nav>
            <div className="outline-section-label">
              <span>反向链接</span>
              {backlinks.length > 0 && <span className="outline-section-count">{backlinks.length}</span>}
            </div>
            <nav className="outline-backlinks" aria-label="反向链接">{backlinks.length ? backlinks.map(item =>
              <button className="pane-row outline-row" type="button" key={item.path} title={item.path} onClick={() => open(item)}>
                <FileText size="var(--icon-sm)" aria-hidden="true" />
                <span>{label(item.name)}</span>
              </button>)
              : <p className="outline-empty">暂无其他笔记引用</p>}</nav>
          </div>
          {activePath && editable && <footer className="outline-footer">
            <button type="button" className="secondary ask-button" onClick={() => askAboutNote(activePath)}>
              <Sparkles size="var(--icon-sm)" aria-hidden="true" />
              <span>带入临时聊天</span>
            </button>
          </footer>}
        </ResizableOutline>}
      </div>
    </section>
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
    {popup?.kind === 'create' && <NewEntry parent={popup.parent} busy={busy} error={dialogError} onClose={close}
      onCreate={(name, kind) => create(name, kind, popup.parent)} />}
    {contextMenu && (
      <EntryContextMenu
        state={contextMenu}
        onClose={() => setContextMenu(null)}
        onAction={handleEntryAction}
      />
    )}
    {toast && (
      <div className="notes-toast" role="status" aria-live="polite">
        <Check size={13} aria-hidden="true" />
        <span>{toast}</span>
      </div>
    )}
    {(popup?.kind === 'rename' || popup?.kind === 'move') && <MoveEntry entry={popup.entry} rename={popup.kind === 'rename'}
      folders={tree.entries.filter(item => item.kind === 'folder')} busy={busy} error={dialogError} onClose={close}
      onMove={(parent, name) => move(popup.entry, parent, name)} />}
    {popup?.kind === 'trash' && <Modal title="移到废纸篓" onClose={close}>
      <div className="dialog-content"><p>将「{popup.entry.name}」移到系统废纸篓？</p>
        {dialogError && <p className="dialog-error" role="alert">{dialogError}</p>}
      </div>
      <footer><button className="secondary" type="button" onClick={close}>取消</button>
        <button className="danger" type="button" disabled={busy} onClick={() => trash(popup.entry)}>移到废纸篓</button></footer>
    </Modal>}
    {popup?.kind === 'compare' && opened && <Modal title="查看差异" onClose={close} wide>
      <div className="dialog-content compare"><div><h3>磁盘版本</h3><pre>{opened.external?.text ?? '文件已移走'}</pre></div>
        <div><h3>本地草稿</h3><pre>{opened.text}</pre></div></div>
    </Modal>}
  </main>;
}
