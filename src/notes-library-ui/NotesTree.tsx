import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type RefObject } from 'react';
import {
  Archive, ChevronRight, CircleHelp, Code2, Compass, FileSpreadsheet, FileText, FileType2, Folder, FolderKanban,
  FolderOpen, Image, Inbox, LibraryBig, MoreHorizontal, Plus, Presentation, Search as SearchIcon, Settings2, X,
} from 'lucide-react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { draggable, dropTargetForElements, monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { setCustomNativeDragPreview } from '@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview';
import { pointerOutsideOfPreview } from '@atlaskit/pragmatic-drag-and-drop/element/pointer-outside-of-preview';
import { dropTargetForExternal } from '@atlaskit/pragmatic-drag-and-drop/adapter/drop-target-for-external';
import { label, setDraggedEntries, type Entry, type Search, type SearchHit, type Section, type Tree } from './bridge';
import { primaryModifier } from './viewState';
import { ResizableSidebar } from './ResizableOutline';
import { IconButton } from './Toolbar';
import { TreeContextMenu, type MenuGroups } from './Menus';

const SECTION_ICONS = {
  inbox: Inbox, projects: FolderKanban, areas: Compass, resources: LibraryBig,
  archive: Archive, assets: Image, system: Settings2,
};
const FILE_ICONS = {
  markdown: FileText,
  html: Code2,
  image: Image,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  docx: FileType2,
  pptx: Presentation,
};
const ROW_HEIGHT = 31;

export type CreateKind = 'markdown' | 'html' | 'folder';
type Creating = { parent: string; kind: CreateKind };
type EntryRow = { key: string; path: string; entry: Entry; depth: number };
type CreatingRow = { key: string; path: ''; creating: Creating; depth: number };
type Row = EntryRow | CreatingRow;
const isCreating = (row: Row): row is CreatingRow => 'creating' in row;

type TreeActions = {
  setDragging: (paths: string[]) => void;
  setDropTarget: (path: string | null) => void;
  clearDropTarget: (path: string) => void;
  scheduleExpand: (path: string) => void;
  cancelExpand: () => void;
  dropMove: (paths: string[], folder: string) => void;
  upload: (files: File[], folder: string) => void;
  expand: (path: string) => void;
};
type Shared = {
  selectionRef: MutableRefObject<string[]>;
  entryByPathRef: MutableRefObject<Map<string, Entry>>;
  actionsRef: MutableRefObject<TreeActions>;
};

function Highlighted({ text, hits }: { text: string; hits: SearchHit[] }) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start < cursor || hit.end > text.length) continue;
    parts.push(text.slice(cursor, hit.start));
    parts.push(<mark key={`${hit.start}-${hit.end}`}>{text.slice(hit.start, hit.end)}</mark>);
    cursor = hit.end;
  }
  parts.push(text.slice(cursor));
  return <>{parts.map((part, index) => typeof part === 'string'
    ? <span key={index}>{part.replaceAll('\r', '').replaceAll('\n', ' ')}</span> : part)}</>;
}

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function canMoveInto(paths: string[], targetFolder: string): boolean {
  if (!paths.length) return false;
  // Block moving a folder into itself or its own descendant
  if (paths.some(item => item === targetFolder || (targetFolder !== '' && targetFolder.startsWith(item + '/')))) {
    return false;
  }
  // Block no-op moves where every dragged item is already a direct child of targetFolder
  if (paths.every(item => parentOf(item) === targetFolder)) return false;
  return true;
}

function TreeRow({ row, shared, className, style, ...rest }: {
  row: EntryRow;
  shared: Shared;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'style'> & { style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const { path, entry } = row;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const isFolder = entry.kind === 'folder';
    const targetFolder = isFolder ? path : entry.parent;
    const { selectionRef, entryByPathRef, actionsRef } = shared;
    const draggedPaths = () => (selectionRef.current.includes(path) ? [...selectionRef.current] : [path]);
    const cleanups: Array<() => void> = [];
    // Top-level PARA sections cannot be dragged away, but they MUST still accept dropped items.
    if (!entry.section) {
      cleanups.push(draggable({
        element,
        getInitialData: () => ({ kind: 'tree-entry', paths: draggedPaths() }),
        onGenerateDragPreview: ({ nativeSetDragImage }) => {
          setCustomNativeDragPreview({
            nativeSetDragImage,
            getOffset: pointerOutsideOfPreview({ x: '14px', y: '10px' }),
            render: ({ container }) => {
              const paths = draggedPaths();
              const pill = document.createElement('div');
              pill.className = 'tree-drag-preview';
              const title = label(entry.name);
              pill.textContent = paths.length > 1 ? `${title} 等 ${paths.length} 项` : title;
              container.appendChild(pill);
            },
          });
        },
        onDragStart: () => {
          const paths = draggedPaths();
          actionsRef.current.setDragging(paths);
          setDraggedEntries(paths.map(p => entryByPathRef.current.get(p)).filter((e): e is Entry => Boolean(e)));
        },
        onDrop: () => {
          actionsRef.current.setDragging([]);
          actionsRef.current.setDropTarget(null);
          actionsRef.current.cancelExpand();
          setDraggedEntries([]);
        },
      }));
    }
    // EVERY row captures tree-entry drops so hovering a same-folder row or ancestor NEVER falls through to root!
    cleanups.push(dropTargetForElements({
      element,
      getData: () => ({ kind: 'tree-target', folder: targetFolder, rowPath: path }),
      canDrop: ({ source }) => source.data?.kind === 'tree-entry',
      onDragEnter: ({ source }) => {
        const paths: string[] = Array.isArray(source.data?.paths) ? source.data.paths : [];
        if (canMoveInto(paths, targetFolder)) {
          actionsRef.current.setDropTarget(targetFolder);
        } else {
          actionsRef.current.setDropTarget(null);
        }
        if (isFolder && !paths.some(item => item === path || path.startsWith(item + '/'))) {
          actionsRef.current.scheduleExpand(path);
        } else {
          actionsRef.current.cancelExpand();
        }
      },
      onDragLeave: () => {
        actionsRef.current.clearDropTarget(targetFolder);
        if (isFolder) actionsRef.current.cancelExpand();
      },
      onDrop: ({ source }) => {
        actionsRef.current.cancelExpand();
        actionsRef.current.setDropTarget(null);
        actionsRef.current.setDragging([]);
        setDraggedEntries([]);
        const paths: string[] = Array.isArray(source.data?.paths) ? source.data.paths : [];
        if (canMoveInto(paths, targetFolder)) actionsRef.current.dropMove(paths, targetFolder);
      },
    }));
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [entry.kind, entry.name, entry.parent, entry.section, path, shared]);
  return <div ref={ref} className={className} style={style} data-path={path} data-parent={entry.parent} data-kind={entry.kind} data-section={entry.section} {...rest} />;
}

export function NotesTree(props: {
  tree: Tree;
  sections: Section[];
  selected: string;
  folder: string;
  searchRef: RefObject<HTMLInputElement>;
  query: string;
  search: Search | null;
  searching: boolean;
  onQuery: (query: string) => void;
  selection: string[];
  onSelection: (paths: string[]) => void;
  onOpen: (entry: Entry) => void;
  onOpenInNewTab: (entry: Entry) => void;
  onFolder: (folder: string) => void;
  revealTarget?: { path: string; seq: number } | null;
  expanded: string[] | null;
  onExpandedChange: (expanded: string[]) => void;
  creating: Creating | null;
  onCreate: (parent: string, name: string, kind: CreateKind) => void;
  onCancelCreating: () => void;
  renaming: string | null;
  onRename: (entry: Entry, name: string) => void;
  onCancelRenaming: () => void;
  onStartRename: (entry: Entry) => void;
  onTrash: (paths: string[]) => void;
  onDropMove: (paths: string[], folder: string) => void;
  onUpload: (files: File[], folder: string) => void;
  onCopy: (paths: string[]) => void;
  onCut: (paths: string[]) => void;
  onPaste: (folder: string) => void;
  onCollapseAll: () => void;
  menuGroups: (targets: Entry[], blank: boolean) => MenuGroups;
  onMenuAction: (id: string, targets: Entry[]) => void;
  onNew: (parent?: string, kind?: CreateKind) => void;
  onSettings: () => void;
  welcome: boolean;
  width: number;
  onResize: (width: number) => void;
}) {
  const { tree, sections, selected, folder, searchRef, query, search, searching, selection, creating, renaming } = props;
  const controlled = props.expanded !== null;
  const [localExpanded, setLocalExpanded] = useState<Set<string>>(() => new Set<string>());
  const expanded = useMemo<Set<string>>(() => (props.expanded ? new Set<string>(props.expanded) : localExpanded), [props.expanded, localExpanded]);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const [focusPath, setFocusPath] = useState(selected);
  const anchorRef = useRef(selected);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string[]>([]);
  const [externalOver, setExternalOver] = useState(false);
  const [externalFolder, setExternalFolder] = useState('');
  const externalFolderRef = useRef('');
  const [contextBlank, setContextBlank] = useState(false);
  const expandTimer = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootZoneRef = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const autoScrollVelRef = useRef(0);
  const autoScrollRafRef = useRef(0);
  const draggingRef = useRef<string[]>([]);
  draggingRef.current = dragging;

  const children = useMemo(() => {
    const grouped = new Map<string, Entry[]>();
    for (const entry of tree.entries) {
      const siblings = grouped.get(entry.parent) ?? [];
      siblings.push(entry);
      grouped.set(entry.parent, siblings);
    }
    const rank = (entry: Entry) => entry.section ? sections.findIndex(section => section.id === entry.section) : sections.length;
    for (const list of grouped.values()) list.sort((a, b) =>
      Number(b.kind === 'folder') - Number(a.kind === 'folder') || rank(a) - rank(b));
    return grouped;
  }, [sections, tree.entries]);
  const inbox = tree.sections.inbox;
  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of tree.entries) {
      if (item.kind === 'folder') continue;
      const top = item.path.split('/')[0];
      if (top && top !== item.path) counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    return counts;
  }, [tree.entries]);
  const pending = inbox ? (folderCounts.get(inbox) ?? 0) : 0;
  const entryByPath = useMemo(() => new Map(tree.entries.map(entry => [entry.path, entry])), [tree.entries]);
  const entryByPathRef = useRef(entryByPath);
  entryByPathRef.current = entryByPath;
  const inlineDoneRef = useRef(false);
  useEffect(() => { inlineDoneRef.current = false; }, [creating, renaming]);

  function commitExpanded(next: Set<string>) {
    setLocalExpanded(next);
    props.onExpandedChange([...next]);
  }
  function expand(path: string) {
    if (expandedRef.current.has(path)) return;
    commitExpanded(new Set([...expandedRef.current, path]));
  }
  function collapse(path: string) {
    if (!expandedRef.current.has(path)) return;
    const next = new Set(expandedRef.current);
    next.delete(path);
    commitExpanded(next);
  }
  function toggle(path: string) {
    if (expandedRef.current.has(path)) collapse(path); else expand(path);
    props.onFolder(path);
  }

  const actionsRef = useRef<TreeActions>({
    setDragging, setDropTarget,
    clearDropTarget: path => setDropTarget(current => (current === path ? null : current)),
    scheduleExpand: () => {},
    cancelExpand: () => {},
    dropMove: () => {},
    upload: () => {},
    expand: () => {},
  });
  actionsRef.current = {
    setDragging,
    setDropTarget,
    clearDropTarget: path => setDropTarget(current => (current === path ? null : current)),
    scheduleExpand: path => {
      window.clearTimeout(expandTimer.current);
      expandTimer.current = window.setTimeout(() => { expand(path); }, 450);
    },
    cancelExpand: () => window.clearTimeout(expandTimer.current),
    dropMove: (paths, target) => props.onDropMove(paths, target),
    upload: (files, target) => props.onUpload(files, target),
    expand,
  };
  const shared = useMemo<Shared>(() => ({ selectionRef, entryByPathRef, actionsRef }), []);

  // First launch: open Inbox by default. Afterwards the persisted list wins, including an empty one.
  const defaulted = useRef(false);
  useEffect(() => {
    if (controlled || defaulted.current || !inbox) return;
    defaulted.current = true;
    commitExpanded(new Set([inbox]));
  }, [controlled, inbox]);
  // Keep the ancestors of the open note visible.
  useEffect(() => {
    if (!selected) return;
    const segments = selected.split('/').slice(0, -1);
    const parents = segments.map((_part, index) => segments.slice(0, index + 1).join('/'));
    if (parents.every(parent => expandedRef.current.has(parent))) return;
    commitExpanded(new Set([...expandedRef.current, ...parents]));
  }, [selected]);
  // Inline "new" rows appear inside their target folder, so make sure it is open.
  useEffect(() => {
    if (creating) expand(creating.parent);
  }, [creating]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const walk = (parent: string, depth: number) => {
      if (creating && creating.parent === parent) out.push({ key: `creating:${parent}`, path: '', creating, depth });
      for (const entry of children.get(parent) ?? []) {
        out.push({ key: entry.path, path: entry.path, entry, depth });
        if (entry.kind === 'folder' && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [children, expanded, creating]);
  const indexOfPath = useMemo(() => new Map(rows.flatMap((row, index) => (row.path ? [[row.path, index] as const] : []))), [rows]);

  // Pin active dragged source row inside the virtualizer so edge auto-scrolling far away never unmounts it mid-drag
  const pinnedDragIndex = dragging.length ? (indexOfPath.get(dragging[0]) ?? -1) : -1;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    rangeExtractor: (range) => {
      const next = defaultRangeExtractor(range);
      if (pinnedDragIndex >= 0 && pinnedDragIndex < rows.length && !next.includes(pinnedDragIndex)) {
        next.push(pinnedDragIndex);
      }
      return next;
    },
  });
  // Only scroll to the active note when `selected` actually changes — NEVER when expanding/collapsing other folders.
  const lastScrolledSelectedRef = useRef('');
  const indexOfPathRef = useRef(indexOfPath);
  indexOfPathRef.current = indexOfPath;
  useEffect(() => {
    if (!selected) { lastScrolledSelectedRef.current = ''; return; }
    if (selected === lastScrolledSelectedRef.current) return;
    const index = indexOfPathRef.current.get(selected);
    if (index !== undefined) {
      lastScrolledSelectedRef.current = selected;
      virtualizer.scrollToIndex(index, { align: 'auto' });
    }
  }, [selected, virtualizer]);
  // Explicit folder reveal (e.g. clicking a parent folder segment in the breadcrumb).
  useEffect(() => {
    const target = props.revealTarget;
    if (!target?.path) return;
    const segments = target.path.split('/');
    const toExpand = segments.map((_part, i) => segments.slice(0, i + 1).join('/'));
    if (!toExpand.every(p => expandedRef.current.has(p))) {
      commitExpanded(new Set([...expandedRef.current, ...toExpand]));
    }
    requestAnimationFrame(() => {
      const idx = indexOfPathRef.current.get(target.path);
      if (idx !== undefined) {
        setFocusPath(target.path);
        virtualizer.scrollToIndex(idx, { align: 'center' });
      }
    });
  }, [props.revealTarget, virtualizer]);

  function stopAutoScroll() {
    autoScrollVelRef.current = 0;
    if (autoScrollRafRef.current) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = 0;
    }
  }

  function updateAutoScroll(clientY: number) {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const edge = 52;
    let vel = 0;
    if (clientY < rect.top + edge) {
      const ratio = Math.min(1, Math.max(0, (rect.top + edge - clientY) / edge));
      vel = -(2 + ratio * 12);
    } else if (clientY > rect.bottom - edge) {
      const ratio = Math.min(1, Math.max(0, (clientY - (rect.bottom - edge)) / edge));
      vel = 2 + ratio * 12;
    }
    autoScrollVelRef.current = vel;
    if (vel !== 0 && !autoScrollRafRef.current) {
      const step = () => {
        const node = scrollRef.current;
        if (!node || !autoScrollVelRef.current) {
          autoScrollRafRef.current = 0;
          return;
        }
        node.scrollTop += autoScrollVelRef.current;
        autoScrollRafRef.current = window.requestAnimationFrame(step);
      };
      autoScrollRafRef.current = window.requestAnimationFrame(step);
    } else if (vel === 0) {
      stopAutoScroll();
    }
  }

  // Dedicated bottom blank-space root drop target (prevents row/gutter drags from ever falling through to root!)
  useEffect(() => {
    const zone = rootZoneRef.current;
    if (!zone) return;
    return dropTargetForElements({
      element: zone,
      getData: () => ({ kind: 'tree-root', folder: '' }),
      canDrop: ({ source }) => source.data?.kind === 'tree-entry',
      onDragEnter: ({ source }) => {
        actionsRef.current.cancelExpand();
        const paths: string[] = Array.isArray(source.data?.paths) ? source.data.paths : [];
        setDropTarget(canMoveInto(paths, '') ? '' : null);
      },
      onDragLeave: () => {
        setDropTarget(current => (current === '' ? null : current));
      },
      onDrop: ({ source }) => {
        stopAutoScroll();
        setDropTarget(null);
        setDragging([]);
        setDraggedEntries([]);
        const paths: string[] = Array.isArray(source.data?.paths) ? source.data.paths : [];
        if (canMoveInto(paths, '')) actionsRef.current.dropMove(paths, '');
      },
    });
  }, [query]);

  // Global monitor cleanup + external Finder files dropped in the sidebar.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const monitor = monitorForElements({
      canMonitor: ({ source }) => source.data?.kind === 'tree-entry',
      onDrag: ({ location }) => {
        const y = location.current.input.clientY;
        const rect = element.getBoundingClientRect();
        const x = location.current.input.clientX;
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          updateAutoScroll(y);
        } else {
          stopAutoScroll();
        }
      },
      onDrop: () => {
        stopAutoScroll();
        actionsRef.current.cancelExpand();
        setDropTarget(null);
        setDragging([]);
        setDraggedEntries([]);
      },
    });
    const external = dropTargetForExternal({
      element,
      onDragEnter: () => { dragDepth.current += 1; setExternalOver(true); },
      onDragLeave: () => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) {
          stopAutoScroll();
          actionsRef.current.cancelExpand();
          setExternalOver(false);
          setExternalFolder('');
          externalFolderRef.current = '';
        }
      },
      onDrop: ({ source }) => {
        dragDepth.current = 0;
        stopAutoScroll();
        actionsRef.current.cancelExpand();
        setExternalOver(false);
        const target = externalFolderRef.current;
        setExternalFolder('');
        externalFolderRef.current = '';
        const items: DataTransferItem[] = Array.isArray((source as { items?: DataTransferItem[] }).items) ? (source as { items: DataTransferItem[] }).items : [];
        const files = items.flatMap(item => {
          if (item.kind !== 'file') return [];
          const file = item.getAsFile();
          return file && file.size > 0 ? [file] : [];
        });
        if (files.length) actionsRef.current.upload(files, target);
      },
    });
    return () => { stopAutoScroll(); monitor(); external(); };
  }, []);

  function select(paths: string[], anchor?: string) {
    props.onSelection(paths);
    if (anchor !== undefined) anchorRef.current = anchor;
  }

  function onRowClick(event: ReactMouseEvent, entry: Entry) {
    const path = entry.path;
    setFocusPath(path);
    const anchor = anchorRef.current;
    if (event.shiftKey && anchor && indexOfPath.has(anchor) && indexOfPath.has(path)) {
      const a = indexOfPath.get(anchor)!;
      const b = indexOfPath.get(path)!;
      const [lo, hi] = a < b ? [a, b] : [b, a];
      select(rows.slice(lo, hi + 1).flatMap(row => (row.path ? [row.path] : [])), anchor);
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      select(selection.includes(path) ? selection.filter(item => item !== path) : [...selection, path], path);
      return;
    }
    select([path], path);
    if (entry.kind === 'folder') toggle(path);
    else props.onOpen(entry);
  }

  const menuRequestRef = useRef('');

  function onRowContextMenu(event: ReactMouseEvent, path: string) {
    setContextBlank(false);
    if (!path) return;
    setFocusPath(path);
    if (!selection.includes(path)) select([path], path);
  }

  function pasteFolder(): string {
    const current = entryByPath.get(focusPath);
    if (!current) return folder ?? '';
    return current.kind === 'folder' ? current.path : current.parent;
  }

  function onTreeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('input, textarea')) return;
    const mod = event.metaKey || event.ctrlKey;
    const index = indexOfPath.get(focusPath) ?? -1;
    const current = index >= 0 ? rows[index] : undefined;
    const entry = current && !isCreating(current) ? current.entry : undefined;
    const moveFocus = (next: number) => {
      while (next >= 0 && next < rows.length && isCreating(rows[next])) next += next > index ? 1 : -1;
      const row = rows[next];
      if (!row || !row.path) return;
      event.preventDefault();
      setFocusPath(row.path);
      select([row.path], row.path);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    };
    switch (event.key) {
      case 'ArrowDown': moveFocus(index + 1); return;
      case 'ArrowUp': moveFocus(index - 1); return;
      case 'ArrowRight':
        if (!entry) return;
        event.preventDefault();
        if (entry.kind !== 'folder') return;
        if (!expanded.has(entry.path)) { expand(entry.path); props.onFolder(entry.path); }
        else moveFocus(index + 1);
        return;
      case 'ArrowLeft':
        if (!entry) return;
        event.preventDefault();
        if (entry.kind === 'folder' && expanded.has(entry.path)) collapse(entry.path);
        else if (entry.parent) { setFocusPath(entry.parent); select([entry.parent], entry.parent); virtualizer.scrollToIndex(indexOfPath.get(entry.parent) ?? 0, { align: 'auto' }); }
        return;
      case 'Enter':
        if (!entry) return;
        event.preventDefault();
        if (entry.kind === 'folder') toggle(entry.path); else props.onOpen(entry);
        return;
      case 'F2':
        if (!entry || entry.section) return;
        event.preventDefault();
        props.onStartRename(entry);
        return;
      case 'Delete': case 'Backspace': {
        const targets = selection.length ? selection : entry ? [entry.path] : [];
        if (!targets.length) return;
        event.preventDefault();
        props.onTrash(targets);
        return;
      }
      case 'a': if (mod) { event.preventDefault(); select(rows.flatMap(row => (row.path ? [row.path] : []))); } return;
      case 'c': if (mod && selection.length) { event.preventDefault(); props.onCopy(selection); } return;
      case 'x': if (mod && selection.length) { event.preventDefault(); props.onCut(selection); } return;
      case 'v': if (mod) { event.preventDefault(); props.onPaste(pasteFolder()); } return;
    }
  }

  function finishInline(run: () => void) {
    if (inlineDoneRef.current) return;
    inlineDoneRef.current = true;
    run();
  }

  function onInlineKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, commit: (value: string) => void, cancel: () => void) {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finishInline(() => commit(event.currentTarget.value)); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishInline(cancel); }
  }

  function rowContent(row: Row) {
    if (isCreating(row)) {
      const placeholder = row.creating.kind === 'folder' ? '文件夹名称' : '笔记名称';
      return <input
        className="tree-inline-input"
        autoFocus
        aria-label={placeholder}
        placeholder={placeholder}
        defaultValue=""
        spellCheck={false}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => onInlineKeyDown(event,
          value => { const name = value.trim(); if (name) props.onCreate(row.creating.parent, name, row.creating.kind); else props.onCancelCreating(); },
          props.onCancelCreating)}
        onBlur={event => {
          const name = event.currentTarget.value.trim();
          finishInline(() => { if (name) props.onCreate(row.creating.parent, name, row.creating.kind); else props.onCancelCreating(); });
        }}
      />;
    }
    const { entry } = row;
    const isFolder = entry.kind === 'folder';
    const open = isFolder && expanded.has(entry.path);
    const Icon = isFolder
      ? SECTION_ICONS[entry.section as keyof typeof SECTION_ICONS] || (open ? FolderOpen : Folder)
      : FILE_ICONS[entry.kind as keyof typeof FILE_ICONS];
    const [, prefix, sectionName] = entry.section ? /^(\d+[\s._-]+)(.*)$/.exec(entry.name) ?? [] : [];
    if (renaming === entry.path) {
      const display = label(entry.name);
      const dot = isFolder ? -1 : display.lastIndexOf('.');
      const stemEnd = dot > 0 ? dot : display.length;
      return <input
        className="tree-inline-input"
        autoFocus
        aria-label="重命名"
        defaultValue={display}
        spellCheck={false}
        onFocus={event => event.currentTarget.setSelectionRange(0, stemEnd)}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => onInlineKeyDown(event,
          value => props.onRename(entry, value.trim() || entry.name),
          props.onCancelRenaming)}
        onBlur={event => {
          const val = event.currentTarget.value.trim() || entry.name;
          finishInline(() => props.onRename(entry, val));
        }}
      />;
    }
    const count = entry.path === inbox && pending > 0 ? pending
      : isFolder && !entry.parent && entry.path !== inbox ? folderCounts.get(entry.path) ?? 0 : 0;
    return <>
      {isFolder && <span className="tree-caret"><ChevronRight size="var(--icon-xs)" /></span>}
      <Icon size="var(--icon-sm)" className="tree-icon" data-file-kind={isFolder ? undefined : entry.kind} />
      <span className="entry-name" title={entry.name}>
        {prefix && <span className="section-prefix">{prefix}</span>}
        {sectionName || label(entry.name)}
      </span>
      {count > 0 && <span className={entry.path === inbox ? 'inbox-count' : 'section-count'} data-warm={entry.path === inbox && pending >= 10 || undefined}>{count}</span>}
      <span className="tree-row-actions">
        {isFolder && <IconButton className="tree-action" label="新建"
          onClick={event => { event.stopPropagation(); props.onNew(entry.path); }}><Plus size="var(--icon-sm)" /></IconButton>}
        <IconButton className="tree-action" label="更多操作"
          onClick={event => {
            event.stopPropagation();
            // Open the same Radix context menu at the button: select the row, then dispatch a contextmenu event.
            menuRequestRef.current = entry.path;
            setContextBlank(false);
            if (!selection.includes(entry.path)) select([entry.path], entry.path);
            setFocusPath(entry.path);
            const rect = event.currentTarget.getBoundingClientRect();
            scrollRef.current?.dispatchEvent(new MouseEvent('contextmenu', {
              bubbles: true, cancelable: true, clientX: rect.right, clientY: rect.bottom, button: 2,
            }));
          }}><MoreHorizontal size="var(--icon-sm)" /></IconButton>
      </span>
    </>;
  }

  const guides = (depth: number): React.CSSProperties => {
    if (!depth) return {};
    const positions = Array.from({ length: depth }, (_value, index) => `${14 + index * 14}px 0`);
    return {
      backgroundImage: Array.from({ length: depth }, () => 'linear-gradient(to right, color-mix(in srgb, var(--text) 8%, transparent) 0 1px, transparent 1px)').join(','),
      backgroundSize: Array.from({ length: depth }, () => '1px 100%').join(','),
      backgroundPosition: positions.join(','),
      backgroundRepeat: 'no-repeat',
    };
  };

  const targets = contextBlank ? [] : selection.map(path => entryByPath.get(path)).filter((entry): entry is Entry => Boolean(entry));
  const groups = props.menuGroups(targets, contextBlank);

  const showFolderHighlight = (entry: Entry) => entry.kind === 'folder' && folder === entry.path
    && (!selected || !selected.startsWith(entry.path + '/'));

  return <ResizableSidebar width={props.width} onResize={props.onResize}>
    <div className="sidebar-search-bar">
      <label className="notes-search">
        <SearchIcon size="var(--icon-sm)" />
        <input ref={searchRef} placeholder="搜索标题和正文" aria-label="搜索标题和正文" value={query}
          onChange={event => props.onQuery(event.target.value)} maxLength={160} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); const first = search?.matches[0]; if (first) props.onOpen(first); }
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); props.onQuery(''); }
          }} />
        {query ? <button className="icon-button" type="button" title="清除搜索" aria-label="清除搜索" onClick={() => props.onQuery('')}><X size="calc(var(--icon-xs) + 1px)" /></button>
          : <kbd>{primaryModifier()} K</kbd>}
      </label>
    </div>
    <TreeContextMenu groups={groups} onSelect={id => props.onMenuAction(id, targets)}>
      <nav
        ref={scrollRef}
        className="tree-content"
        aria-label={query.trim() ? '搜索结果' : 'PARA 目录'}
        role={query.trim() ? undefined : 'tree'}
        tabIndex={0}
        data-drop-root={dropTarget === '' || undefined}
        data-external={externalOver || undefined}
        data-external-folder={externalFolder || undefined}
        onKeyDown={onTreeKeyDown}
        onContextMenu={event => {
          const requested = menuRequestRef.current;
          menuRequestRef.current = '';
          const path = requested || (event.target as HTMLElement).closest('[data-path]')?.getAttribute('data-path') || '';
          if (!path) { setContextBlank(true); if (!selection.length) setFocusPath(''); }
          else onRowContextMenu(event, path);
        }}
        onDragOver={event => {
          if (!draggingRef.current.length) updateAutoScroll(event.clientY);
          const rowEl = (event.target as HTMLElement).closest('[data-path]') as HTMLElement | null;
          const kind = rowEl?.getAttribute('data-kind');
          const rowPath = rowEl?.getAttribute('data-path') ?? '';
          const hovered = kind === 'folder' ? rowPath : (rowEl?.getAttribute('data-parent') ?? '');
          if (hovered !== externalFolderRef.current) {
            externalFolderRef.current = hovered;
            setExternalFolder(hovered);
            if (externalOver && kind === 'folder' && rowPath) actionsRef.current.scheduleExpand(rowPath);
            else if (externalOver) actionsRef.current.cancelExpand();
          }
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            stopAutoScroll();
            actionsRef.current.cancelExpand();
            externalFolderRef.current = ''; setExternalFolder('');
          }
        }}
      >
        {query.trim() ? <>
          {searching && <p className="quiet-tree-note" role="status">正在搜索…</p>}
          <div className="search-results">
            {search?.matches.map(hit => (
              <div
                key={hit.path}
                role="button"
                tabIndex={-1}
                className="search-hit"
                data-path={hit.path}
                data-selected={selection.includes(hit.path) || undefined}
                onClick={event => onRowClick(event, hit)}
                onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); props.onOpen(hit); } }}
              >
                <span className="search-hit-title" title={hit.name}>{label(hit.name)}</span>
                {hit.parent && <small>{hit.parent.replaceAll('/', ' / ')}</small>}
                {hit.excerpt && <small className="search-excerpt"><Highlighted text={hit.excerpt} hits={hit.hits ?? []} /></small>}
                {typeof hit.matchCount === 'number' && hit.matchCount > 1 && <small className="search-count">{hit.matchCount} 处</small>}
              </div>
            ))}
          </div>
          {!searching && search?.matches.length === 0 && <p className="quiet-tree-note">没有匹配的笔记</p>}
          {search?.partial && <p className="quiet-tree-note">已显示部分结果</p>}
        </> : <>
          <div className="tree-virtual" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map(virtual => {
              const row = rows[virtual.index];
              if (!row) return null;
              const style: React.CSSProperties = {
                position: 'absolute', top: 0, left: 0, width: '100%',
                transform: `translateY(${virtual.start}px)`, height: ROW_HEIGHT,
              };
              if (isCreating(row)) {
                return <div key={row.key} className="pane-row tree-row is-inline" style={{ ...style, ...guides(row.depth), paddingInlineStart: 14 + Math.min(row.depth, 10) * 14 }}>
                  {rowContent(row)}
                </div>;
              }
              const { entry, depth } = row;
              const path = entry.path;
              const sharedRow = shared;
              const activeDropFolder = externalOver ? externalFolder : dropTarget;
              const inDropScope = Boolean(activeDropFolder && path.startsWith(activeDropFolder + '/'));
              return <TreeRow
                key={row.key}
                row={row}
                shared={sharedRow}
                className="pane-row tree-row"
                role="treeitem"
                aria-level={depth + 1}
                aria-selected={selection.includes(path)}
                aria-expanded={entry.kind === 'folder' ? expanded.has(path) : undefined}
                data-folder={entry.kind === 'folder' || undefined}
                data-section={entry.section}
                data-current={selected === path || undefined}
                data-selected={selection.includes(path) || undefined}
                data-folder-selected={showFolderHighlight(entry) || undefined}
                data-focus={focusPath === path || undefined}
                data-drop={dropTarget === path || undefined}
                data-drop-scope={inDropScope || undefined}
                data-dragging={dragging.includes(path) || undefined}
                data-external-drop={externalOver && externalFolder === path || undefined}
                style={{ ...style, ...guides(depth), paddingInlineStart: (entry.kind === 'folder' ? 8 : 14) + Math.min(depth, 10) * 14 }}
                onClick={event => { scrollRef.current?.focus({ preventScroll: true }); onRowClick(event, entry); }}
                onAuxClick={event => {
                  if (event.button === 1 && entry.kind !== 'folder') {
                    event.preventDefault();
                    props.onOpenInNewTab(entry);
                  }
                }}
              >
                {rowContent(row)}
              </TreeRow>;
            })}
          </div>
          <div ref={rootZoneRef} className="tree-root-dropzone" data-active={dropTarget === '' || undefined} />
          {props.welcome && <button className="tree-setup" type="button" onClick={props.onSettings}><CircleHelp size="var(--icon-sm)" />补齐 PARA 目录</button>}
          {tree.partial && <p className="quiet-tree-note">已显示部分目录</p>}
        </>}
      </nav>
    </TreeContextMenu>
    {(dropTarget !== null || externalOver) && (
      <div className="tree-drop-banner" role="status" aria-live="polite">
        <Folder size={13} aria-hidden="true" />
        <span>
          {externalOver
            ? (externalFolder ? `上传到「${externalFolder.split('/').at(-1)}」` : '上传到默认附件目录')
            : (dropTarget ? `移动到「${dropTarget.split('/').at(-1)}」` : '移动到知识库根目录')}
        </span>
      </div>
    )}
  </ResizableSidebar>;
}
