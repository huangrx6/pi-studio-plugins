import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ClipboardCopy, Copy, CopyPlus, ExternalLink, FolderInput, FolderOpen,
  FolderSearch, Link2, Pencil, Plus, Sparkles, Trash2, type LucideIcon,
} from 'lucide-react';
import { label, type Entry } from './bridge';

export type EntryMenuAction =
  | 'new'
  | 'reveal'
  | 'open-external'
  | 'ask-ai'
  | 'copy-wikilink'
  | 'copy-relative-path'
  | 'copy-full-path'
  | 'duplicate'
  | 'rename'
  | 'move'
  | 'trash';

export type ContextMenuState = {
  entry: Entry;
  x: number;
  y: number;
};

type MenuItem = {
  id: EntryMenuAction;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
};

function fileManagerName(): string {
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || navigator.userAgent || '') : '';
  if (/mac/i.test(platform)) return 'Finder';
  if (/win/i.test(platform)) return '资源管理器';
  return '文件管理器';
}

function buildMenuGroups(entry: Entry): MenuItem[][] {
  const fm = fileManagerName();
  const isFolder = entry.kind === 'folder';
  const isNote = entry.kind === 'markdown' || entry.kind === 'html';
  const groups: MenuItem[][] = [];

  if (isFolder) {
    groups.push([
      { id: 'new', label: '在此新建…', icon: Plus },
    ]);
    groups.push([
      { id: 'open-external', label: `在 ${fm} 中打开`, icon: FolderOpen },
      { id: 'reveal', label: `在 ${fm} 中显示`, icon: FolderSearch },
    ]);
    groups.push([
      { id: 'copy-relative-path', label: '复制相对路径', icon: Copy },
      { id: 'copy-full-path', label: '复制完整路径', icon: ClipboardCopy },
    ]);
  } else {
    groups.push([
      { id: 'reveal', label: `在 ${fm} 中显示`, icon: FolderSearch },
      { id: 'open-external', label: '使用默认应用打开', icon: ExternalLink },
    ]);
    const quickItems: MenuItem[] = [];
    if (isNote) {
      quickItems.push(
        { id: 'ask-ai', label: '带入临时聊天', icon: Sparkles },
        { id: 'copy-wikilink', label: `复制双链 [[${label(entry.name)}]]`, icon: Link2 },
      );
    }
    quickItems.push(
      { id: 'copy-relative-path', label: '复制相对路径', icon: Copy },
      { id: 'copy-full-path', label: '复制完整路径', icon: ClipboardCopy },
    );
    groups.push(quickItems);
  }

  if (!entry.section) {
    const manage: MenuItem[] = [];
    if (!isFolder) manage.push({ id: 'duplicate', label: '创建副本', icon: CopyPlus });
    manage.push(
      { id: 'rename', label: '重命名', icon: Pencil },
      { id: 'move', label: '移动到…', icon: FolderInput },
    );
    groups.push(manage);
    groups.push([
      { id: 'trash', label: '移到废纸篓', icon: Trash2, danger: true },
    ]);
  }

  return groups;
}

export function EntryContextMenu({ state, onClose, onAction }: {
  state: ContextMenuState;
  onClose: () => void;
  onAction: (action: EntryMenuAction, entry: Entry) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: state.x, top: state.y, ready: false });
  const groups = buildMenuGroups(state.entry);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const left = Math.min(Math.max(pad, state.x), maxLeft);
    const top = Math.min(Math.max(pad, state.y), maxTop);
    setPosition({ left, top, ready: true });
  }, [state.x, state.y, state.entry.path]);

  useEffect(() => {
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstItem?.focus({ preventScroll: true });

    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (!menuRef.current) return;
      const items = [...menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      if (!items.length) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIdx + 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIdx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    const onBlur = () => onClose();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="notes-context-menu"
      role="menu"
      aria-label={`${state.entry.name} 操作菜单`}
      data-ready={position.ready || undefined}
      style={{ left: position.left, top: position.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="context-menu-header" title={state.entry.path}>
        <span>{state.entry.name}</span>
      </div>
      {groups.map((items, groupIndex) => (
        <div key={groupIndex} className="context-menu-group" role="group">
          {groupIndex > 0 && <div className="context-menu-sep" role="separator" />}
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`context-menu-item${item.danger ? ' is-danger' : ''}`}
                onClick={() => {
                  onClose();
                  onAction(item.id, state.entry);
                }}
              >
                <Icon size="var(--icon-sm)" aria-hidden="true" />
                <span className="context-menu-label">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
      {state.entry.section && (
        <div className="context-menu-note">PARA 分类入口不可重命名或删除</div>
      )}
    </div>
  );
}
