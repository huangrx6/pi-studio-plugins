import { useEffect, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { setCustomNativeDragPreview } from '@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview';
import { pointerOutsideOfPreview } from '@atlaskit/pragmatic-drag-and-drop/element/pointer-outside-of-preview';
import {
  Code2, Copy, FileSpreadsheet, FileText, FileType2, FolderSearch, Image, Pin, PinOff,
  Plus, Presentation, X, XCircle,
} from 'lucide-react';
import { fileManagerName, label, type Entry } from './bridge';
import { TreeContextMenu, type MenuGroups } from './Menus';
import { primaryModifier } from './viewState';

const TAB_ICONS = {
  markdown: FileText,
  html: Code2,
  image: Image,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  docx: FileType2,
  pptx: Presentation,
};

function DraggableTab({
  item,
  active,
  pinned,
  dirty,
  dropSide,
  onSelect,
  onClose,
  onTogglePin,
  onDropSide,
  onReorder,
  onDropTreeEntry,
}: {
  item: Entry;
  active: boolean;
  pinned: boolean;
  dirty: boolean;
  dropSide: 'before' | 'after' | null;
  onSelect: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  onDropSide: (side: 'before' | 'after' | null) => void;
  onReorder: (fromPath: string, side: 'before' | 'after') => void;
  onDropTreeEntry: (paths: string[], side: 'before' | 'after') => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const sideRef = useRef<'before' | 'after'>('after');
  const callbacksRef = useRef({ onDropSide, onReorder, onDropTreeEntry });
  callbacksRef.current = { onDropSide, onReorder, onDropTreeEntry };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cleanDrag = draggable({
      element: el,
      getInitialData: () => ({ kind: 'tab-item', path: item.path }),
      onGenerateDragPreview: ({ nativeSetDragImage }) => {
        setCustomNativeDragPreview({
          nativeSetDragImage,
          getOffset: pointerOutsideOfPreview({ x: '12px', y: '8px' }),
          render: ({ container }) => {
            const pill = document.createElement('div');
            pill.className = 'tree-drag-preview';
            pill.textContent = label(item.name);
            container.appendChild(pill);
          },
        });
      },
    });
    const cleanDrop = dropTargetForElements({
      element: el,
      getData: () => ({ kind: 'tab-target', path: item.path }),
      canDrop: ({ source }) => (
        (source.data?.kind === 'tab-item' && source.data?.path !== item.path)
        || source.data?.kind === 'tree-entry'
      ),
      onDragEnter: ({ location }) => {
        const rect = el.getBoundingClientRect();
        const side: 'before' | 'after' = location.current.input.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
        sideRef.current = side;
        callbacksRef.current.onDropSide(side);
      },
      onDrag: ({ location }) => {
        const rect = el.getBoundingClientRect();
        const side: 'before' | 'after' = location.current.input.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
        if (side !== sideRef.current) {
          sideRef.current = side;
          callbacksRef.current.onDropSide(side);
        }
      },
      onDragLeave: () => callbacksRef.current.onDropSide(null),
      onDrop: ({ source }) => {
        const side = sideRef.current;
        callbacksRef.current.onDropSide(null);
        if (source.data?.kind === 'tab-item' && typeof source.data.path === 'string') {
          callbacksRef.current.onReorder(source.data.path, side);
        } else if (source.data?.kind === 'tree-entry' && Array.isArray(source.data.paths)) {
          callbacksRef.current.onDropTreeEntry(source.data.paths as string[], side);
        }
      },
    });
    return () => { cleanDrag(); cleanDrop(); };
  }, [item.name, item.path]);

  const Icon = TAB_ICONS[item.kind as keyof typeof TAB_ICONS] || FileText;
  return (
    <div
      ref={ref}
      role="tab"
      tabIndex={active ? 0 : -1}
      aria-selected={active}
      data-tab-path={item.path}
      data-active={active || undefined}
      data-pinned={pinned || undefined}
      data-tab-drop={dropSide || undefined}
      className="notes-tab"
      title={item.path}
      onClick={onSelect}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <Icon size={13} className="tree-icon notes-tab-icon" data-file-kind={item.kind} aria-hidden="true" />
      <span className="notes-tab-label">{label(item.name)}</span>
      {pinned ? (
        <button
          type="button"
          className="notes-tab-close is-pin"
          aria-label="取消固定"
          title="取消固定标签页"
          onClick={(event) => { event.stopPropagation(); onTogglePin(); }}
        >
          <Pin size={11} />
        </button>
      ) : (
        <button
          type="button"
          className={`notes-tab-close${dirty ? ' is-dirty' : ''}`}
          aria-label={`关闭 ${label(item.name)}`}
          title="关闭标签页 (中键或 ⌘W)"
          onClick={(event) => { event.stopPropagation(); onClose(); }}
        >
          {dirty ? <span className="notes-tab-dirty-dot" /> : null}
          <X size={12} className="notes-tab-x" />
        </button>
      )}
    </div>
  );
}

export function TabBar({
  tabs,
  activePath,
  pinnedTabs,
  dirtyPath,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseRight,
  onCloseAll,
  onTogglePin,
  onReorder,
  onDropEntries,
  onNewNote,
  onReveal,
  onCopyRelativePath,
}: {
  tabs: Entry[];
  activePath: string;
  pinnedTabs: Set<string>;
  dirtyPath: string;
  onSelect: (entry: Entry) => void;
  onClose: (path: string) => void;
  onCloseOthers: (path: string) => void;
  onCloseRight: (path: string) => void;
  onCloseAll: () => void;
  onTogglePin: (path: string) => void;
  onReorder: (fromPath: string, toPath: string, side: 'before' | 'after') => void;
  onDropEntries: (paths: string[], targetPath?: string, side?: 'before' | 'after') => void;
  onNewNote: () => void;
  onReveal: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [menuPath, setMenuPath] = useState('');
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [tabDrop, setTabDrop] = useState<{ path: string; side: 'before' | 'after' } | null>(null);
  const [barAccept, setBarAccept] = useState(false);
  const dropEntriesRef = useRef(onDropEntries);
  dropEntriesRef.current = onDropEntries;
  const mod = primaryModifier();
  const hasTabs = tabs.length > 0;

  function syncScrollHints() {
    const el = stripRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    syncScrollHints();
    const obs = new ResizeObserver(syncScrollHints);
    obs.observe(el);
    return () => obs.disconnect();
  }, [tabs.length]);

  // Keep active tab scrolled smoothly into view
  useEffect(() => {
    if (!activePath || !stripRef.current) return;
    const activeEl = stripRef.current.querySelector(`[data-tab-path="${CSS.escape(activePath)}"]`) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
      requestAnimationFrame(syncScrollHints);
    }
  }, [activePath, tabs.length]);

  // Native non-passive wheel listener: re-binds whenever tabs transition from empty -> non-empty
  useEffect(() => {
    const bar = barRef.current;
    if (!hasTabs || !bar) return;
    const onWheel = (event: WheelEvent) => {
      const el = stripRef.current;
      if (!el || el.scrollWidth <= el.clientWidth + 1) return;
      const scale = event.deltaMode === 1 ? 28 : event.deltaMode === 2 ? el.clientWidth : 1;
      const dx = event.deltaX * scale;
      const dy = event.deltaY * scale;
      const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
      if (!delta) return;
      event.preventDefault();
      el.scrollLeft += delta;
      syncScrollHints();
    };
    bar.addEventListener('wheel', onWheel, { passive: false });
    return () => bar.removeEventListener('wheel', onWheel);
  }, [hasTabs]);

  // Allow dropping sidebar files anywhere on the tab bar (even when empty) to open them in new tabs
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    return dropTargetForElements({
      element: bar,
      getData: () => ({ kind: 'tab-bar' }),
      canDrop: ({ source }) => source.data?.kind === 'tree-entry',
      onDragEnter: ({ self, location }) => {
        if (location.current.dropTargets[0] === self) setBarAccept(true);
      },
      onDragLeave: () => setBarAccept(false),
      onDrop: ({ source, self, location }) => {
        setBarAccept(false);
        if (location.current.dropTargets[0] !== self) return;
        const paths = Array.isArray(source.data?.paths) ? (source.data.paths as string[]) : [];
        if (paths.length) dropEntriesRef.current(paths);
      },
    });
  }, [hasTabs]);

  if (!tabs.length) {
    return <div ref={barRef} className="notes-tabbar is-empty" data-tab-accept={barAccept || undefined} />;
  }

  const menuTarget = tabs.find(t => t.path === menuPath) ?? tabs.find(t => t.path === activePath) ?? tabs[0];
  const menuIndex = menuTarget ? tabs.findIndex(t => t.path === menuTarget.path) : -1;
  const isMenuPinned = menuTarget ? pinnedTabs.has(menuTarget.path) : false;

  const menuGroups: MenuGroups = menuTarget ? [
    [
      { id: 'close', label: '关闭标签页', icon: X, shortcut: `${mod}W` },
      { id: 'close-others', label: '关闭其他标签页', disabled: tabs.length <= 1 },
      { id: 'close-right', label: '关闭右侧标签页', disabled: menuIndex < 0 || menuIndex >= tabs.length - 1 },
      { id: 'close-all', label: '关闭全部标签页', icon: XCircle },
    ],
    [
      { id: 'pin', label: isMenuPinned ? '取消固定标签页' : '固定标签页', icon: isMenuPinned ? PinOff : Pin },
    ],
    [
      { id: 'reveal', label: `在 ${fileManagerName()} 中显示`, icon: FolderSearch },
      { id: 'copy-path', label: '复制相对路径', icon: Copy },
    ],
  ] : [];

  function handleMenuSelect(id: string) {
    if (!menuTarget) return;
    switch (id) {
      case 'close': onClose(menuTarget.path); return;
      case 'close-others': onCloseOthers(menuTarget.path); return;
      case 'close-right': onCloseRight(menuTarget.path); return;
      case 'close-all': onCloseAll(); return;
      case 'pin': onTogglePin(menuTarget.path); return;
      case 'reveal': onReveal(menuTarget.path); return;
      case 'copy-path': onCopyRelativePath(menuTarget.path); return;
    }
  }

  return (
    <div ref={barRef} className="notes-tabbar" data-scroll-left={canScrollLeft || undefined} data-scroll-right={canScrollRight || undefined} data-tab-accept={barAccept || undefined}>
      <TreeContextMenu groups={menuGroups} onSelect={handleMenuSelect}>
        <div
          ref={stripRef}
          className="notes-tab-strip"
          role="tablist"
          aria-label="已打开的文档标签页"
          onScroll={syncScrollHints}
          onContextMenu={(event) => {
            const tabEl = (event.target as HTMLElement).closest('[data-tab-path]');
            const path = tabEl?.getAttribute('data-tab-path') || '';
            if (path) setMenuPath(path);
          }}
        >
          {tabs.map((item) => (
            <DraggableTab
              key={item.path}
              item={item}
              active={item.path === activePath}
              pinned={pinnedTabs.has(item.path)}
              dirty={item.path === dirtyPath}
              dropSide={tabDrop?.path === item.path ? tabDrop.side : null}
              onSelect={() => onSelect(item)}
              onClose={() => onClose(item.path)}
              onTogglePin={() => onTogglePin(item.path)}
              onDropSide={(side) => setTabDrop(side ? { path: item.path, side } : (cur => (cur?.path === item.path ? null : cur)))}
              onReorder={(fromPath, side) => onReorder(fromPath, item.path, side)}
              onDropTreeEntry={(paths, side) => onDropEntries(paths, item.path, side)}
            />
          ))}
        </div>
      </TreeContextMenu>
      <div className="notes-tabbar-end">
        <button type="button" className="notes-tab-add" aria-label="新建笔记" title={`新建笔记 (${mod}N)`} onClick={onNewNote}>
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}
