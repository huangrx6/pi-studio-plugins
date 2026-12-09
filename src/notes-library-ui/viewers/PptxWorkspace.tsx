import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PptxEditor } from '@pptx-editor.dev/react';
import '@pptx-editor.dev/react/styles.css';
import { AlertTriangle } from 'lucide-react';
import { message } from '../bridge';
import { dataUrlToUint8Array, saveAttachmentBytes, type EditorWorkspaceProps } from './doc-utils';

const EMPTY_FONTS = [] as const;

export default function PptxWorkspace({
  attachment,
  library,
  scheme,
  onSaved,
  onDirtyChange,
  onNotice,
  saveSignal,
}: EditorWorkspaceProps) {
  const bytes = useMemo(() => dataUrlToUint8Array(attachment.dataUrl || ''), [attachment.dataUrl]);
  const editorRef = useRef<{ save: () => Uint8Array | null } | null>(null);
  const dirtyRef = useRef(false);
  const readyRef = useRef(false);
  const revisionRef = useRef(attachment.revision || '');
  revisionRef.current = attachment.revision || revisionRef.current;
  const [err, setErr] = useState('');

  useEffect(() => {
    dirtyRef.current = false;
    readyRef.current = false;
    onDirtyChange(false);
    setErr('');
    revisionRef.current = attachment.revision || '';
  }, [attachment.path, attachment.revision, onDirtyChange]);

  const performSave = useCallback(async () => {
    const ed = editorRef.current;
    if (!ed) return;
    try {
      const outBytes = ed.save();
      if (!outBytes || !outBytes.length) {
        setErr('演示文稿尚未就绪，无法导出保存。');
        return;
      }
      const res = await saveAttachmentBytes({
        path: attachment.path,
        bytes: outBytes,
        revision: revisionRef.current,
        library,
      });
      if (res.status === 'conflict') {
        setErr('磁盘上的演示文稿已被外部修改，请重新打开后再保存。');
        return;
      }
      revisionRef.current = res.attachment.revision || '';
      dirtyRef.current = false;
      onDirtyChange(false);
      onSaved(revisionRef.current, res.attachment.size, outBytes);
      onNotice?.('演示文稿已保存');
    } catch (cause) {
      setErr(message(cause));
    }
  }, [attachment.path, library, onDirtyChange, onNotice, onSaved]);

  useEffect(() => {
    if (saveSignal > 0 && dirtyRef.current) void performSave();
  }, [saveSignal, performSave]);

  return (
    <div className="doc-viewer-body is-pptx notes-office-surface">
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      <div className="notes-office-stage">
        <PptxEditor
          key={attachment.path}
          document={bytes}
          mode="edit"
          fonts={EMPTY_FONTS}
          colorMode={scheme}
          menu={false}
          toolbar={true}
          slideRail={true}
          notesPane={true}
          onReady={(ed) => {
            editorRef.current = ed as unknown as { save: () => Uint8Array | null };
            window.setTimeout(() => { readyRef.current = true; }, 350);
          }}
          onChange={() => {
            if (!readyRef.current) return;
            if (!dirtyRef.current) {
              dirtyRef.current = true;
              onDirtyChange(true);
            }
          }}
        />
      </div>
    </div>
  );
}
