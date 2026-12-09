import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, ExternalLink, FileSpreadsheet, FileText, FileType2, FolderSearch,
  Image as ImageIcon, Play, Presentation, Save,
} from 'lucide-react';
import type { Scheme } from './appearance';
import { message, request, type AttachmentData, type Entry } from './bridge';
import { primaryModifier } from './viewState';
import { formatBytes } from './viewers/doc-utils';

const PdfWorkspace = lazy(() => import('./viewers/PdfWorkspace'));
const SpreadsheetWorkspace = lazy(() => import('./viewers/SpreadsheetWorkspace'));
const DocxWorkspace = lazy(() => import('./viewers/DocxWorkspace'));
const PptxWorkspace = lazy(() => import('./viewers/PptxWorkspace'));
const ImageWorkspace = lazy(() => import('./viewers/ImageWorkspace'));

const KIND_META: Record<AttachmentData['kind'], { label: string; icon: typeof FileText }> = {
  pdf: { label: 'PDF', icon: FileText },
  spreadsheet: { label: '表格', icon: FileSpreadsheet },
  docx: { label: 'Word', icon: FileType2 },
  pptx: { label: 'PPT', icon: Presentation },
  image: { label: '图片', icon: ImageIcon },
};

export default function DocumentViewer({
  entry,
  library,
  scheme,
  open,
  reveal,
  onNotice,
}: {
  entry: Entry;
  library: string;
  scheme: Scheme;
  open: () => void;
  reveal?: () => void;
  onNotice?: (msg: string) => void;
}) {
  const [attachment, setAttachment] = useState<AttachmentData | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSignal, setSaveSignal] = useState(0);
  const [presentRequest, setPresentRequest] = useState<{ from: 'start' | 'current'; seq: number } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErr('');
    setAttachment(null);
    setDirty(false);
    setSaving(false);
    void request<AttachmentData>('readAttachment', { path: entry.path, library })
      .then((res) => { if (active) { setAttachment(res); setLoading(false); } })
      .catch((cause) => { if (active) { setErr(message(cause)); setLoading(false); } });
    return () => { active = false; };
  }, [entry.path, library]);

  const triggerSave = useCallback(() => {
    if (!dirty || saving) return;
    setSaving(true);
    setSaveSignal(s => s + 1);
    window.setTimeout(() => setSaving(false), 600);
  }, [dirty, saving]);

  // Capture Cmd/Ctrl+S for editable binary/document workspaces
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        if (!dirty) return;
        event.preventDefault();
        event.stopPropagation();
        triggerSave();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dirty, triggerSave]);

  const handleSaved = useCallback((nextRevision: string, nextSize: number) => {
    setSaving(false);
    setDirty(false);
    setAttachment(cur => cur ? { ...cur, revision: nextRevision, size: nextSize } : cur);
  }, []);

  const meta = KIND_META[(attachment?.kind ?? (entry.kind as AttachmentData['kind']))] ?? KIND_META.pdf;
  const Icon = meta.icon;
  const canEdit = Boolean(attachment && !attachment.tooLarge && attachment.ext !== '.xls' && attachment.ext !== '.svg');
  const mod = primaryModifier();

  return (
    <div className="doc-viewer">
      <div className="doc-viewer-bar">
        <span className="doc-viewer-kind"><Icon size={13} aria-hidden="true" />{meta.label}</span>
        {attachment && <span className="doc-viewer-size">{formatBytes(attachment.size)}</span>}
        {dirty && <span className="doc-viewer-dirty" role="status">未保存</span>}
        <span className="doc-viewer-spacer" />
        <div className="doc-viewer-actions">
          {attachment?.kind === 'pptx' && !attachment.tooLarge && (
            <>
              <button
                type="button"
                className="doc-viewer-present"
                title="从头开始全屏演示放映 (F5)"
                onClick={() => setPresentRequest(cur => ({ from: 'start', seq: (cur?.seq ?? 0) + 1 }))}
              >
                <Play size={12} aria-hidden="true" />
                <span>演示</span>
              </button>
              <button
                type="button"
                className="doc-viewer-open"
                title="从当前幻灯片开始演示 (Shift+F5)"
                onClick={() => setPresentRequest(cur => ({ from: 'current', seq: (cur?.seq ?? 0) + 1 }))}
              >
                当前页放映
              </button>
            </>
          )}
          {canEdit && (
            <button
              type="button"
              className={`doc-viewer-save${dirty ? ' is-dirty' : ''}`}
              disabled={!dirty || saving}
              title={`保存修改 (${mod}S)`}
              onClick={triggerSave}
            >
              <Save size={13} aria-hidden="true" />
              <span>{saving ? '保存中…' : `保存`}</span>
              {dirty && <kbd>{mod}S</kbd>}
            </button>
          )}
          {reveal && (
            <button type="button" className="doc-viewer-open" onClick={reveal} title="在文件管理器中显示">
              <FolderSearch size={13} aria-hidden="true" />定位
            </button>
          )}
          <button type="button" className="doc-viewer-open" onClick={open}>
            <ExternalLink size={13} aria-hidden="true" />外部打开
          </button>
        </div>
      </div>

      {loading && <div className="note-rendering">正在读取文件…</div>}
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      {attachment?.tooLarge && (
        <div className="note-attachment">
          <span>文件体积 {formatBytes(attachment.size)}，超出知识库内置编辑上限（{formatBytes(attachment.limitBytes || 11 * 1024 * 1024)}）。</span>
          <button className="secondary" type="button" onClick={open}>用系统应用打开</button>
        </div>
      )}

      {attachment && !attachment.tooLarge && !loading && !err && (
        <Suspense fallback={<div className="note-rendering">正在启动文档引擎…</div>}>
          {attachment.kind === 'pdf' && attachment.dataUrl && (
            <PdfWorkspace
              attachment={attachment}
              library={library}
              scheme={scheme}
              onSaved={handleSaved}
              onDirtyChange={setDirty}
              onNotice={onNotice}
              saveSignal={saveSignal}
            />
          )}
          {attachment.kind === 'spreadsheet' && (
            <SpreadsheetWorkspace
              attachment={attachment}
              library={library}
              scheme={scheme}
              onSaved={handleSaved}
              onDirtyChange={setDirty}
              onNotice={onNotice}
              saveSignal={saveSignal}
            />
          )}
          {attachment.kind === 'docx' && attachment.dataUrl && (
            <DocxWorkspace
              attachment={attachment}
              library={library}
              scheme={scheme}
              onSaved={handleSaved}
              onDirtyChange={setDirty}
              onNotice={onNotice}
              saveSignal={saveSignal}
            />
          )}
          {attachment.kind === 'pptx' && attachment.dataUrl && (
            <PptxWorkspace
              attachment={attachment}
              library={library}
              scheme={scheme}
              onSaved={handleSaved}
              onDirtyChange={setDirty}
              onNotice={onNotice}
              saveSignal={saveSignal}
              presentRequest={presentRequest}
            />
          )}
          {attachment.kind === 'image' && attachment.dataUrl && (
            <ImageWorkspace
              attachment={attachment}
              library={library}
              scheme={scheme}
              onSaved={handleSaved}
              onDirtyChange={setDirty}
              onNotice={onNotice}
              saveSignal={saveSignal}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}
