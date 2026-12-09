import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PptxEditor, useEditorEvent, useSlideshow, useZoom } from '@pptx-editor.dev/react';
import '@pptx-editor.dev/react/styles.css';
import { AlertTriangle } from 'lucide-react';
import { message } from '../bridge';
import { dataUrlToUint8Array, saveAttachmentBytes, type EditorWorkspaceProps } from './doc-utils';

const EMPTY_FONTS = [] as const;

type SlideshowApi = {
  start: (from: 'start' | 'current') => void;
  stop: () => void;
};

function SlideshowBridge({
  onBind,
  onUserChange,
}: {
  onBind: (api: SlideshowApi) => void;
  onUserChange: () => void;
}) {
  const show = useSlideshow();
  const zoom = useZoom();
  const bindRef = useRef(onBind);
  bindRef.current = onBind;
  const userChangeRef = useRef(onUserChange);
  userChangeRef.current = onUserChange;

  useEffect(() => {
    bindRef.current({ start: show.start, stop: show.stop });
  }, [show.start, show.stop]);

  useEffect(() => {
    zoom.fit();
  }, [zoom.fit]);

  // `change.source` is set for loads, refreshes, and recovery; absent only for genuine user edits / undo / redo.
  useEditorEvent('change', (_snapshot, change) => {
    if (!change?.source) userChangeRef.current();
  });

  return null;
}

export default function PptxWorkspace({
  attachment,
  library,
  scheme,
  onSaved,
  onDirtyChange,
  onNotice,
  saveSignal,
  presentRequest,
}: EditorWorkspaceProps & {
  presentRequest?: { from: 'start' | 'current'; seq: number } | null;
}) {
  const bytes = useMemo(() => dataUrlToUint8Array(attachment.dataUrl || ''), [attachment.dataUrl]);
  const editorRef = useRef<{ save: () => Uint8Array | null } | null>(null);
  const slideshowRef = useRef<SlideshowApi | null>(null);
  const dirtyRef = useRef(false);
  const revisionRef = useRef(attachment.revision || '');
  revisionRef.current = attachment.revision || revisionRef.current;
  const [err, setErr] = useState('');

  useEffect(() => {
    dirtyRef.current = false;
    onDirtyChange(false);
    setErr('');
    revisionRef.current = attachment.revision || '';
  }, [attachment.path, attachment.revision, onDirtyChange]);

  const markDirty = useCallback(() => {
    if (!dirtyRef.current) {
      dirtyRef.current = true;
      onDirtyChange(true);
    }
  }, [onDirtyChange]);

  useEffect(() => {
    if (!presentRequest?.seq) return;
    slideshowRef.current?.start(presentRequest.from);
  }, [presentRequest]);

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
          }}
        >
          <SlideshowBridge onBind={(api) => { slideshowRef.current = api; }} onUserChange={markDirty} />
        </PptxEditor>
      </div>
    </div>
  );
}
