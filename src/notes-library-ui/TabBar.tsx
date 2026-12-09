import { useEffect, useRef, useState } from 'react';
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
  onNewNote: () => void;
  onReveal: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [menuPath, setMenuPath] = useState('');
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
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

  if (!tabs.length) {
    return <div className="notes-tabbar is-empty" />;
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
    <div ref={barRef} className="notes-tabbar" data-scroll-left={canScrollLeft || undefined} data-scroll-right={canScrollRight || undefined}>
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
          {tabs.map((item) => {
            const active = item.path === activePath;
            const pinned = pinnedTabs.has(item.path);
            const dirty = item.path === dirtyPath;
            const Icon = TAB_ICONS[item.kind as keyof typeof TAB_ICONS] || FileText;
            return (
              <div
                key={item.path}
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-tab-path={item.path}
                data-active={active || undefined}
                data-pinned={pinned || undefined}
                className="notes-tab"
                title={item.path}
                onClick={() => onSelect(item)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onClose(item.path);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelect(item);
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
                    onClick={(event) => { event.stopPropagation(); onTogglePin(item.path); }}
                  >
                    <Pin size={11} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`notes-tab-close${dirty ? ' is-dirty' : ''}`}
                    aria-label={`关闭 ${label(item.name)}`}
                    title="关闭标签页 (中键或 ⌘W)"
                    onClick={(event) => { event.stopPropagation(); onClose(item.path); }}
                  >
                    {dirty ? <span className="notes-tab-dirty-dot" /> : null}
                    <X size={12} className="notes-tab-x" />
                  </button>
                )}
              </div>
            );
          })}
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
