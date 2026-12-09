import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Folder, X } from 'lucide-react';
import type { Entry } from './bridge';

type ModalProps = { title: string; onClose: () => void; children: ReactNode; wide?: boolean };
export function Modal({ title, onClose, children, wide }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={wide ? 'notes-dialog is-wide' : 'notes-dialog'} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size="calc(var(--icon-md) + 2px)" /></button></header>
    {children}
  </dialog>;
}

type MutationDialogProps = { busy: boolean; error: string; onClose: () => void };

/** Move one or more entries into another folder. Renames happen inline in the tree. */
export function MoveEntry({ entries, folders, busy, error, onClose, onMove }: MutationDialogProps & {
  entries: Entry[];
  folders: Entry[];
  onMove: (parent: string) => void;
}) {
  const [parent, setParent] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState('');
  const excluded = new Set(entries.map(entry => entry.path));
  const choices = folders.filter(folder => !excluded.has(folder.path)
    && !entries.some(entry => folder.path.startsWith(entry.path + '/'))
    && folder.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const unchanged = parent !== undefined && entries.every(entry => entry.parent === parent);
  const disabled = busy || parent === undefined || unchanged;
  const title = entries.length > 1 ? `移动 ${entries.length} 项到` : `移动「${entries[0].name}」到`;
  return <Modal title={title} onClose={onClose}>
      <div className="dialog-content">
        <label className="dialog-field">目标文件夹
          <input autoFocus placeholder="搜索文件夹" value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !disabled) onMove(parent!); }} />
        </label>
        <div className="folder-choices" role="group" aria-label="目标目录">
          {!query && <button type="button" aria-pressed={parent === ''} onClick={() => setParent('')}><Folder size="var(--icon-sm)" />知识库根目录</button>}
          {choices.map(folder => <button key={folder.path} type="button" aria-pressed={parent === folder.path}
            onClick={() => setParent(folder.path)}><Folder size="var(--icon-sm)" />{folder.path.replaceAll('/', ' / ')}</button>)}
        </div>
        {error && <p className="dialog-error" role="alert">{error}</p>}
      </div>
      <footer><button className="secondary" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="primary" type="button" disabled={disabled} onClick={() => onMove(parent!)}>移动</button></footer>
  </Modal>;
}
