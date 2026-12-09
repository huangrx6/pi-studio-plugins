import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, FileSpreadsheet, FileText, FileType2, Image, Presentation, Search } from 'lucide-react';
import { label, type Entry } from './bridge';

const SWITCHER_ICONS = {
  markdown: FileText,
  html: Code2,
  image: Image,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  docx: FileType2,
  pptx: Presentation,
};

/** Subsequence match with a bias for contiguous, early and filename hits. Returns -1 when `query` does not match. */
export function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return 0;
  const t = candidate.toLocaleLowerCase();
  let ti = 0;
  let score = 0;
  let streak = 0;
  let last = -2;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    streak = found === last + 1 ? streak + 1 : 1;
    score += 10 + streak * 6 - Math.min(found, 40) * 0.1;
    last = found;
    ti = found + 1;
  }
  return score;
}

export function rankEntries(entries: Entry[], query: string, limit = 50): Entry[] {
  const q = query.trim();
  if (!q) return entries.slice(0, limit);
  return entries
    .map(entry => ({ entry, score: Math.max(fuzzyScore(q, label(entry.name)), fuzzyScore(q, entry.path) - 4) }))
    .filter(item => item.score >= 0)
    .sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length || a.entry.path.localeCompare(b.entry.path))
    .slice(0, limit)
    .map(item => item.entry);
}

export function QuickSwitcher({ entries, onOpen, onClose }: {
  entries: Entry[];
  onOpen: (entry: Entry) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => rankEntries(entries.filter(entry => entry.kind !== 'folder'), query), [entries, query]);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function choose(entry: Entry | undefined) {
    if (!entry) return;
    onOpen(entry);
    onClose();
  }

  return (
    <div className="switcher-scrim" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="switcher" role="dialog" aria-label="快速打开笔记" data-testid="quick-switcher">
        <label className="switcher-field">
          <Search size="var(--icon-md)" aria-hidden="true" />
          <input
            autoFocus
            value={query}
            placeholder="按名称打开笔记…"
            aria-label="搜索笔记名称"
            spellCheck={false}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(results.length - 1, index + 1)); }
              else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
              else if (event.key === 'Enter') { event.preventDefault(); choose(results[active]); }
              else if (event.key === 'Escape') { event.preventDefault(); onClose(); }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <ul ref={listRef} role="listbox" aria-label="匹配的笔记">
          {results.map((entry, index) => (
            <li
              key={entry.path}
              role="option"
              aria-selected={index === active}
              className="switcher-item"
              onPointerMove={() => { if (index !== active) setActive(index); }}
              onClick={() => choose(entry)}
            >
              {(() => {
                const Icon = SWITCHER_ICONS[entry.kind as keyof typeof SWITCHER_ICONS] || FileText;
                return <>
                  <Icon size="var(--icon-sm)" className="tree-icon" data-file-kind={entry.kind} aria-hidden="true" />
                  <span className="switcher-title" title={entry.name}>{label(entry.name)}</span>
                </>;
              })()}
              <span className="switcher-path">{entry.parent.replaceAll('/', ' / ') || '根目录'}</span>
            </li>
          ))}
          {!results.length && <li className="switcher-empty">没有匹配的笔记</li>}
        </ul>
      </div>
    </div>
  );
}
