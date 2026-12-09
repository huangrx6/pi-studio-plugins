import { useCallback, useEffect, useRef, useState } from 'react';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import {
  AlertTriangle, ArrowUpRight, Eye, FlipHorizontal2, FlipVertical2, Grid2x2, Pencil,
  RotateCcw, RotateCw, Square, Undo2, ZoomIn, ZoomOut,
} from 'lucide-react';
import { message } from '../bridge';
import { dataUrlToUint8Array, saveAttachmentBytes, type EditorWorkspaceProps } from './doc-utils';

type DrawTool = 'pen' | 'rect' | 'arrow' | 'mosaic';
const COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ffffff', '#111827'];

export default function ImageWorkspace({
  attachment,
  library,
  onSaved,
  onDirtyChange,
  onNotice,
  saveSignal,
}: EditorWorkspaceProps) {
  const [src, setSrc] = useState(attachment.dataUrl || '');
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [tool, setTool] = useState<DrawTool>('rect');
  const [color, setColor] = useState(COLORS[0]);
  const [lineWidth, setLineWidth] = useState(4);
  const [history, setHistory] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapshotRef = useRef<ImageData | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const revisionRef = useRef(attachment.revision || '');
  revisionRef.current = attachment.revision || revisionRef.current;

  const isSvg = attachment.ext === '.svg';

  useEffect(() => {
    setSrc(attachment.dataUrl || '');
    setMode('view');
    setHistory([]);
    setDirty(false);
    setErr('');
    revisionRef.current = attachment.revision || '';
  }, [attachment.path, attachment.dataUrl, attachment.revision]);

  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  const drawSrcToCanvas = useCallback((url: string) => {
    const img = new Image();
    img.onload = () => {
      setDims({ w: img.naturalWidth, h: img.naturalHeight });
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      ctx?.drawImage(img, 0, 0);
    };
    img.src = url;
  }, []);

  useEffect(() => {
    if (mode === 'edit' && src) drawSrcToCanvas(src);
  }, [mode, src, drawSrcToCanvas]);

  function pushHistory() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setHistory(prev => [...prev.slice(-19), canvas.toDataURL('image/png')]);
  }

  function applyTransform(kind: 'cw' | 'ccw' | 'flipH' | 'flipV') {
    const canvas = canvasRef.current;
    if (!canvas) return;
    pushHistory();
    const tmp = document.createElement('canvas');
    const swap = kind === 'cw' || kind === 'ccw';
    tmp.width = swap ? canvas.height : canvas.width;
    tmp.height = swap ? canvas.width : canvas.height;
    const ctx = tmp.getContext('2d')!;
    ctx.translate(tmp.width / 2, tmp.height / 2);
    if (kind === 'cw') ctx.rotate(Math.PI / 2);
    if (kind === 'ccw') ctx.rotate(-Math.PI / 2);
    if (kind === 'flipH') ctx.scale(-1, 1);
    if (kind === 'flipV') ctx.scale(1, -1);
    ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    canvas.width = tmp.width;
    canvas.height = tmp.height;
    canvas.getContext('2d')!.drawImage(tmp, 0, 0);
    setDims({ w: tmp.width, h: tmp.height });
    setDirty(true);
  }

  function undo() {
    if (!history.length) return;
    const prev = history[history.length - 1];
    setHistory(list => list.slice(0, -1));
    drawSrcToCanvas(prev);
    if (history.length === 1) setDirty(false);
  }

  function canvasPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function drawArrow(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, width: number) {
    const head = Math.max(14, width * 4);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  }

  function applyMosaic(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
    const sx = Math.max(0, Math.floor(Math.min(x, x + w)));
    const sy = Math.max(0, Math.floor(Math.min(y, y + h)));
    const sw = Math.min(ctx.canvas.width - sx, Math.abs(Math.floor(w)));
    const sh = Math.min(ctx.canvas.height - sy, Math.abs(Math.floor(h)));
    if (sw < 4 || sh < 4) return;
    const block = Math.max(8, Math.round(Math.min(ctx.canvas.width, ctx.canvas.height) / 70));
    const data = ctx.getImageData(sx, sy, sw, sh);
    for (let py = 0; py < sh; py += block) {
      for (let px = 0; px < sw; px += block) {
        const idx = (py * sw + px) * 4;
        ctx.fillStyle = `rgb(${data.data[idx]},${data.data[idx + 1]},${data.data[idx + 2]})`;
        ctx.fillRect(sx + px, sy + py, Math.min(block, sw - px), Math.min(block, sh - py));
      }
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pushHistory();
    const ctx = canvas.getContext('2d')!;
    snapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pt = canvasPoint(e);
    startRef.current = pt;
    if (tool === 'pen') {
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth * Math.max(1, canvas.width / 1000);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!startRef.current || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d')!;
    const pt = canvasPoint(e);
    const o = startRef.current;
    const scaledW = lineWidth * Math.max(1, canvas.width / 1000);
    if (tool === 'pen') {
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      return;
    }
    if (snapshotRef.current) ctx.putImageData(snapshotRef.current, 0, 0);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = scaledW;
    if (tool === 'rect') {
      ctx.strokeRect(o.x, o.y, pt.x - o.x, pt.y - o.y);
    } else if (tool === 'arrow') {
      drawArrow(ctx, o.x, o.y, pt.x, pt.y, scaledW);
    } else if (tool === 'mosaic') {
      applyMosaic(ctx, o.x, o.y, pt.x - o.x, pt.y - o.y);
    }
  }

  function onPointerUp() {
    if (!startRef.current) return;
    startRef.current = null;
    snapshotRef.current = null;
    setDirty(true);
  }

  const performSave = useCallback(async () => {
    if (!dirty || !canvasRef.current) return;
    try {
      const mime = attachment.mimeType === 'image/jpeg' ? 'image/jpeg'
        : attachment.mimeType === 'image/webp' ? 'image/webp' : 'image/png';
      const dataUrl = canvasRef.current.toDataURL(mime, 0.94);
      const bytes = dataUrlToUint8Array(dataUrl);
      const res = await saveAttachmentBytes({
        path: attachment.path,
        bytes,
        revision: revisionRef.current,
        library,
      });
      if (res.status === 'conflict') {
        setErr('磁盘上的图片已被外部修改，请重新打开后再保存。');
        return;
      }
      revisionRef.current = res.attachment.revision || '';
      setSrc(dataUrl);
      setDirty(false);
      setHistory([]);
      onSaved(revisionRef.current, res.attachment.size, bytes);
      onNotice?.('图片修改已保存');
    } catch (cause) {
      setErr(message(cause));
    }
  }, [attachment.mimeType, attachment.path, dirty, library, onNotice, onSaved]);

  useEffect(() => {
    if (saveSignal > 0) void performSave();
  }, [saveSignal, performSave]);

  return (
    <div className="doc-viewer-body is-image">
      <div className="doc-subbar">
        <div className="doc-subbar-group">
          <div className="doc-mode-switch" role="group" aria-label="图片模式">
            <button type="button" aria-pressed={mode === 'view'} onClick={() => setMode('view')}>
              <Eye size={13} /><span>查看</span>
            </button>
            {!isSvg && (
              <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
                <Pencil size={13} /><span>标注与编辑</span>
              </button>
            )}
          </div>
          {mode === 'edit' && (
            <>
              <span className="doc-bar-sep" />
              <button type="button" className={tool === 'rect' ? 'is-active' : ''} title="矩形框" onClick={() => setTool('rect')}><Square size={14} /></button>
              <button type="button" className={tool === 'arrow' ? 'is-active' : ''} title="箭头" onClick={() => setTool('arrow')}><ArrowUpRight size={14} /></button>
              <button type="button" className={tool === 'pen' ? 'is-active' : ''} title="自由画笔" onClick={() => setTool('pen')}><Pencil size={14} /></button>
              <button type="button" className={tool === 'mosaic' ? 'is-active' : ''} title="马赛克打码" onClick={() => setTool('mosaic')}><Grid2x2 size={14} /></button>
              <span className="doc-color-row">
                {COLORS.map(c => (
                  <button key={c} type="button" className={`doc-color-dot${color === c ? ' is-active' : ''}`}
                    style={{ background: c }} aria-label="画笔颜色" onClick={() => setColor(c)} />
                ))}
              </span>
              <select className="doc-mini-select" aria-label="线条粗细" value={lineWidth} onChange={e => setLineWidth(Number(e.target.value))}>
                <option value={2}>细</option>
                <option value={4}>中</option>
                <option value={8}>粗</option>
              </select>
              <span className="doc-bar-sep" />
              <button type="button" title="逆时针旋转 90°" onClick={() => applyTransform('ccw')}><RotateCcw size={14} /></button>
              <button type="button" title="顺时针旋转 90°" onClick={() => applyTransform('cw')}><RotateCw size={14} /></button>
              <button type="button" title="水平翻转" onClick={() => applyTransform('flipH')}><FlipHorizontal2 size={14} /></button>
              <button type="button" title="垂直翻转" onClick={() => applyTransform('flipV')}><FlipVertical2 size={14} /></button>
              <button type="button" disabled={!history.length} title="撤销" onClick={undo}><Undo2 size={14} /></button>
            </>
          )}
        </div>
        <div className="doc-subbar-group">
          {dims && <span className="doc-sheet-meta">{dims.w} × {dims.h} px</span>}
        </div>
      </div>

      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}

      {mode === 'view' ? (
        <TransformWrapper initialScale={1} minScale={0.2} maxScale={6} centerOnInit doubleClick={{ mode: 'toggle' }}>
          {({ zoomIn, zoomOut, resetTransform }) => (
            <div className="notes-image-stage">
              <div className="notes-image-float-zoom">
                <button type="button" onClick={() => zoomOut()} aria-label="缩小"><ZoomOut size={14} /></button>
                <button type="button" onClick={() => resetTransform()}>适应</button>
                <button type="button" onClick={() => zoomIn()} aria-label="放大"><ZoomIn size={14} /></button>
              </div>
              <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }}>
                <img
                  src={src}
                  alt={attachment.name}
                  className="notes-image-fit"
                  draggable={false}
                  onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                />
              </TransformComponent>
            </div>
          )}
        </TransformWrapper>
      ) : (
        <div className="notes-image-edit-stage">
          <canvas
            ref={canvasRef}
            className="notes-image-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
        </div>
      )}
    </div>
  );
}
