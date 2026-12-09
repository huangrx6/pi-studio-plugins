import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Highlighter, ListTree,
  Maximize2, Minimize2, MousePointer2, PanelLeft, Pencil, RotateCw, Search, Type, Undo2, X,
  ZoomIn, ZoomOut,
} from 'lucide-react';
import { message } from '../bridge';
import { dataUrlToUint8Array, saveAttachmentBytes, type EditorWorkspaceProps } from './doc-utils';

type PdfTool = 'select' | 'highlight' | 'ink' | 'text';

type PdfAnnotation =
  | { id: string; kind: 'highlight'; page: number; x: number; y: number; w: number; h: number; color: string }
  | { id: string; kind: 'text'; page: number; x: number; y: number; text: string; color: string; size: number }
  | { id: string; kind: 'ink'; page: number; points: Array<{ x: number; y: number }>; color: string; width: number };

type OutlineItem = { title: string; page: number; depth: number };

type PdfDocHandle = {
  numPages: number;
  getPage: (num: number) => Promise<any>;
  getOutline: () => Promise<any[] | null>;
  getDestination: (dest: string) => Promise<any[] | null>;
  getPageIndex: (ref: any) => Promise<number>;
};

const HIGHLIGHT_COLORS = ['#facc15', '#4ade80', '#60a5fa', '#fb7185'];

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function PdfPageTile({
  doc,
  pdfjs,
  pageNumber,
  scale,
  extraRotation,
  tool,
  color,
  searchQuery,
  annotations,
  onAddAnnotation,
  onVisible,
}: {
  doc: PdfDocHandle;
  pdfjs: any;
  pageNumber: number;
  scale: number;
  extraRotation: number;
  tool: PdfTool;
  color: string;
  searchQuery: string;
  annotations: PdfAnnotation[];
  onAddAnnotation: (ann: PdfAnnotation) => void;
  onVisible: (page: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(pageNumber <= 3);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 680 * scale, h: 920 * scale });
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [draftInk, setDraftInk] = useState<Array<{ x: number; y: number }>>([]);
  const [textInput, setTextInput] = useState<{ x: number; y: number; value: string } | null>(null);
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            if (entry.intersectionRatio > 0.35) onVisible(pageNumber);
          }
        }
      },
      { rootMargin: '500px 0px', threshold: [0.01, 0.4] },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [pageNumber, onVisible]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    let renderTask: { cancel?: () => void } | null = null;
    let textLayerInstance: { cancel?: () => void } | null = null;

    async function paint() {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const baseRot = (page.rotate || 0) + extraRotation;
      const viewport = page.getViewport({ scale, rotation: baseRot % 360 });
      const w = Math.floor(viewport.width);
      const h = Math.floor(viewport.height);
      setSize({ w, h });

      const canvas = canvasRef.current;
      if (!canvas || cancelled) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        await (renderTask as any).promise;
      }
      if (cancelled) return;

      // Render selectable text layer on top of canvas
      const textHost = textLayerRef.current;
      if (textHost && pdfjs.TextLayer) {
        textHost.innerHTML = '';
        textHost.style.width = `${w}px`;
        textHost.style.height = `${h}px`;
        textHost.style.setProperty('--scale-factor', String(scale));
        const textContent = await page.getTextContent();
        if (cancelled) return;
        const tl = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: textHost,
          viewport,
        });
        textLayerInstance = tl;
        await tl.render();
      }
    }

    void paint().catch(() => {});
    return () => {
      cancelled = true;
      try { renderTask?.cancel?.(); } catch { /* ignore */ }
      try { textLayerInstance?.cancel?.(); } catch { /* ignore */ }
    };
  }, [doc, pdfjs, pageNumber, scale, extraRotation, inView]);

  // Apply search highlights on rendered text layer spans
  useEffect(() => {
    const host = textLayerRef.current;
    if (!host) return;
    const needle = searchQuery.trim().toLowerCase();
    for (const span of Array.from(host.querySelectorAll('span'))) {
      const hit = Boolean(needle && (span.textContent || '').toLowerCase().includes(needle));
      span.classList.toggle('is-search-hit', hit);
    }
  }, [searchQuery, inView, scale, extraRotation]);

  const toNorm = (clientX: number, clientY: number) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (tool === 'select' || event.button !== 0) return;
    event.preventDefault();
    const pt = toNorm(event.clientX, event.clientY);
    if (tool === 'text') {
      setTextInput({ x: pt.x, y: pt.y, value: '' });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOrigin.current = pt;
    if (tool === 'highlight') setDraftBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
    else if (tool === 'ink') setDraftInk([pt]);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin.current) return;
    const pt = toNorm(event.clientX, event.clientY);
    if (tool === 'highlight') {
      const o = dragOrigin.current;
      setDraftBox({
        x: Math.min(o.x, pt.x),
        y: Math.min(o.y, pt.y),
        w: Math.abs(pt.x - o.x),
        h: Math.abs(pt.y - o.y),
      });
    } else if (tool === 'ink') {
      setDraftInk(prev => [...prev, pt]);
    }
  }

  function handlePointerUp() {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    if (tool === 'highlight' && draftBox && draftBox.w > 0.006 && draftBox.h > 0.006) {
      onAddAnnotation({
        id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'highlight',
        page: pageNumber,
        ...draftBox,
        color,
      });
    } else if (tool === 'ink' && draftInk.length > 1) {
      onAddAnnotation({
        id: `ink-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'ink',
        page: pageNumber,
        points: draftInk,
        color,
        width: 2.5,
      });
    }
    setDraftBox(null);
    setDraftInk([]);
  }

  function commitText() {
    if (!textInput) return;
    const val = textInput.value.trim();
    if (val) {
      onAddAnnotation({
        id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'text',
        page: pageNumber,
        x: textInput.x,
        y: textInput.y,
        text: val,
        color,
        size: 13,
      });
    }
    setTextInput(null);
  }

  return (
    <div
      ref={wrapRef}
      id={`pdf-page-${pageNumber}`}
      className={`notes-pdf-page${tool !== 'select' ? ' is-annotating' : ''}`}
      style={{ width: size.w, height: size.h }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <canvas ref={canvasRef} className="notes-pdf-canvas" />
      <div ref={textLayerRef} className={`notes-pdf-text-layer${tool !== 'select' ? ' is-inert' : ''}`} />

      {/* SVG overlay for vector annotations */}
      <svg className="notes-pdf-annot-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
        {annotations.map(ann => {
          if (ann.kind === 'highlight') {
            return (
              <rect
                key={ann.id}
                x={ann.x * 1000}
                y={ann.y * 1000}
                width={ann.w * 1000}
                height={ann.h * 1000}
                fill={ann.color}
                fillOpacity={0.36}
                rx={4}
              />
            );
          }
          if (ann.kind === 'ink') {
            const d = ann.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ');
            return <path key={ann.id} d={d} stroke={ann.color} strokeWidth={ann.width * 1.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
          }
          return null;
        })}
        {draftBox && (
          <rect
            x={draftBox.x * 1000}
            y={draftBox.y * 1000}
            width={draftBox.w * 1000}
            height={draftBox.h * 1000}
            fill={color}
            fillOpacity={0.35}
            stroke={color}
            strokeWidth={2}
          />
        )}
        {draftInk.length > 1 && (
          <path
            d={draftInk.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ')}
            stroke={color}
            strokeWidth={3.5}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {/* Free-text annotations */}
      {annotations.filter(a => a.kind === 'text').map(ann => (
        <div
          key={ann.id}
          className="notes-pdf-text-note"
          style={{ left: `${ann.x * 100}%`, top: `${ann.y * 100}%`, borderColor: ann.color }}
        >
          {ann.text}
        </div>
      ))}

      {textInput && (
        <input
          className="notes-pdf-text-editor"
          autoFocus
          style={{ left: `${textInput.x * 100}%`, top: `${textInput.y * 100}%`, borderColor: color }}
          placeholder="输入批注文字，回车确认"
          value={textInput.value}
          onChange={e => setTextInput(cur => cur && { ...cur, value: e.target.value })}
          onBlur={commitText}
          onPointerDown={e => e.stopPropagation()}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); commitText(); }
            if (e.key === 'Escape') { e.preventDefault(); setTextInput(null); }
          }}
        />
      )}

      <span className="notes-pdf-page-num">{pageNumber} / {doc.numPages}</span>
    </div>
  );
}

function PdfSlideshowOverlay({
  doc,
  numPages,
  initialPage,
  rotations,
  annotations,
  onExit,
}: {
  doc: PdfDocHandle;
  numPages: number;
  initialPage: number;
  rotations: Record<number, number>;
  annotations: PdfAnnotation[];
  onExit: (lastPage: number) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pageNum, setPageNum] = useState(() => Math.max(1, Math.min(numPages, initialPage)));
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({ w: 960, h: 540 });
  const [viewportTick, setViewportTick] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));

  useEffect(() => {
    rootRef.current?.focus();
    const onResize = () => setViewportTick(t => t + 1);
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onExit(pageNum);
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'PageDown' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        setPageNum(p => Math.min(numPages, p + 1));
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        setPageNum(p => Math.max(1, p - 1));
      } else if (event.key === 'Home') {
        event.preventDefault();
        setPageNum(1);
      } else if (event.key === 'End') {
        event.preventDefault();
        setPageNum(numPages);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [numPages, onExit, pageNum]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel?: () => void } | null = null;
    async function paint() {
      const page = await doc.getPage(pageNum);
      if (cancelled) return;
      const rot = ((page.rotate || 0) + (rotations[pageNum] || 0)) % 360;
      const baseVp = page.getViewport({ scale: 1, rotation: rot });
      const availW = Math.max(320, window.innerWidth - 44);
      const availH = Math.max(240, window.innerHeight - 64);
      const fitScale = Math.min(availW / baseVp.width, availH / baseVp.height);
      const vp = page.getViewport({ scale: fitScale, rotation: rot });
      const w = Math.floor(vp.width);
      const h = Math.floor(vp.height);
      setFrameSize({ w, h });

      const canvas = canvasRef.current;
      if (!canvas || cancelled) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
        await (renderTask as any).promise;
      }
    }
    void paint().catch(() => {});
    return () => {
      cancelled = true;
      try { renderTask?.cancel?.(); } catch { /* ignore */ }
    };
  }, [doc, pageNum, rotations, viewportTick]);

  const pageAnns = annotations.filter(a => a.page === pageNum);

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void rootRef.current?.requestFullscreen?.().catch(() => {});
    }
  }

  return (
    <div
      ref={rootRef}
      className="notes-pdf-present"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="PDF 全屏演示"
    >
      <div
        className="notes-pdf-present-stage"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX - rect.left < rect.width * 0.28) {
            setPageNum(p => Math.max(1, p - 1));
          } else {
            setPageNum(p => Math.min(numPages, p + 1));
          }
        }}
      >
        <div className="notes-pdf-present-frame" style={{ width: frameSize.w, height: frameSize.h }}>
          <canvas ref={canvasRef} />
          {pageAnns.length > 0 && (
            <svg className="notes-pdf-annot-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
              {pageAnns.map(ann => {
                if (ann.kind === 'highlight') {
                  return (
                    <rect key={ann.id} x={ann.x * 1000} y={ann.y * 1000} width={ann.w * 1000} height={ann.h * 1000}
                      fill={ann.color} fillOpacity={0.36} rx={4} />
                  );
                }
                if (ann.kind === 'ink') {
                  const d = ann.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ');
                  return <path key={ann.id} d={d} stroke={ann.color} strokeWidth={ann.width * 1.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
                }
                return null;
              })}
            </svg>
          )}
          {pageAnns.filter(a => a.kind === 'text').map(ann => (
            <div key={ann.id} className="notes-pdf-text-note"
              style={{ left: `${ann.x * 100}%`, top: `${ann.y * 100}%`, borderColor: ann.color }}>
              {ann.text}
            </div>
          ))}
        </div>
      </div>

      <div className="notes-pdf-present-hud" onClick={e => e.stopPropagation()}>
        <button type="button" disabled={pageNum <= 1} title="上一页 (←)" onClick={() => setPageNum(p => Math.max(1, p - 1))}>
          <ChevronLeft size={15} />
        </button>
        <span className="notes-pdf-present-counter">{pageNum} / {numPages}</span>
        <button type="button" disabled={pageNum >= numPages} title="下一页 (→ / 空格)" onClick={() => setPageNum(p => Math.min(numPages, p + 1))}>
          <ChevronRight size={15} />
        </button>
        <span className="notes-pdf-present-sep" />
        <button type="button" title={isFullscreen ? '退出全屏' : '进入全屏'} onClick={toggleFullscreen}>
          {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button type="button" title="退出演示 (Esc)" onClick={() => onExit(pageNum)}>
          <X size={14} /><span>退出</span>
        </button>
      </div>
    </div>
  );
}

export default function PdfWorkspace({
  attachment,
  library,
  scheme,
  paper = 'white',
  presentRequest,
  onSaved,
  onDirtyChange,
  onNotice,
  saveSignal,
}: EditorWorkspaceProps) {
  const [pdfBytes, setPdfBytes] = useState<Uint8Array>(() => dataUrlToUint8Array(attachment.dataUrl || ''));
  const [doc, setDoc] = useState<PdfDocHandle | null>(null);
  const [pdfjs, setPdfjs] = useState<any>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1);
  const [autoFit, setAutoFit] = useState(true);
  const [presentingPage, setPresentingPage] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'pages' | 'outline'>('pages');
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [tool, setTool] = useState<PdfTool>('select');
  const [color, setColor] = useState(HIGHLIGHT_COLORS[0]);
  const [annotations, setAnnotations] = useState<PdfAnnotation[]>([]);
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchPages, setMatchPages] = useState<number[]>([]);
  const [matchIdx, setMatchIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageTextsRef = useRef<Map<number, string>>(new Map());
  const revisionRef = useRef(attachment.revision || '');
  revisionRef.current = attachment.revision || revisionRef.current;

  const dirty = annotations.length > 0 || Object.values(rotations).some(r => r % 360 !== 0);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => {
    setPdfBytes(dataUrlToUint8Array(attachment.dataUrl || ''));
    setAnnotations([]);
    setRotations({});
    setAutoFit(true);
    setPresentingPage(null);
    revisionRef.current = attachment.revision || '';
  }, [attachment.path, attachment.dataUrl, attachment.revision]);

  useEffect(() => {
    if (!presentRequest?.seq || !doc || numPages < 1) return;
    setPresentingPage(presentRequest.from === 'current' ? currentPage : 1);
  }, [presentRequest, doc, numPages]);

  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setErr('');
    pageTextsRef.current.clear();

    async function init() {
      const [mod, workerMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      mod.GlobalWorkerOptions.workerSrc = workerMod.default;
      const base = (sub: string) => {
        try { return new URL(`./pdfjs/${sub}/`, window.location.href).href; }
        catch { return `./pdfjs/${sub}/`; }
      };
      const loadingTask = mod.getDocument({
        data: pdfBytes.slice(),
        cMapUrl: base('cmaps'),
        cMapPacked: true,
        standardFontDataUrl: base('standard_fonts'),
      });
      task = loadingTask;
      const loaded = await loadingTask.promise;
      if (cancelled) { await loadingTask.destroy(); return; }
      // Compute initial fit-width scale from page 1 before first render so wide/landscape PDFs never clip
      try {
        const firstPage = await loaded.getPage(1);
        if (!cancelled) {
          const vp = firstPage.getViewport({ scale: 1, rotation: (firstPage.rotate || 0) % 360 });
          const containerW = scrollRef.current?.clientWidth || Math.max(420, window.innerWidth - 460);
          const avail = Math.max(300, containerW - 44);
          const initialScale = Math.max(0.35, Math.min(2.4, Number((avail / vp.width).toFixed(2))));
          setScale(initialScale);
        }
      } catch { /* fallback to default scale */ }
      if (cancelled) return;
      setPdfjs(mod);
      setDoc(loaded);
      setNumPages(loaded.numPages);
      setCurrentPage(1);
      setLoading(false);

      // Extract outline if present
      try {
        const rawOutline = await loaded.getOutline();
        if (rawOutline && !cancelled) {
          const items: OutlineItem[] = [];
          const walk = async (list: any[], depth: number) => {
            for (const node of list) {
              let pageNum = 1;
              try {
                const dest = typeof node.dest === 'string' ? await loaded.getDestination(node.dest) : node.dest;
                if (Array.isArray(dest) && dest[0]) pageNum = (await loaded.getPageIndex(dest[0])) + 1;
              } catch { /* ignore */ }
              items.push({ title: String(node.title || '章节'), page: pageNum, depth });
              if (Array.isArray(node.items) && node.items.length) await walk(node.items, depth + 1);
            }
          };
          await walk(rawOutline, 0);
          if (!cancelled) setOutline(items);
        }
      } catch { /* Outline is optional */ }
    }

    void init().catch(cause => {
      if (!cancelled) { setErr(message(cause)); setLoading(false); }
    });
    return () => {
      cancelled = true;
      void task?.destroy().catch(() => {});
    };
  }, [pdfBytes]);

  // Search across all PDF pages lazily
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !doc) { setMatchPages([]); setMatchIdx(0); return; }
    let active = true;
    void (async () => {
      const hits: number[] = [];
      for (let p = 1; p <= doc.numPages; p += 1) {
        if (!active) return;
        let text = pageTextsRef.current.get(p);
        if (text === undefined) {
          const page = await doc.getPage(p);
          const tc = await page.getTextContent();
          text = tc.items.map((it: any) => it.str || '').join(' ').toLowerCase();
          pageTextsRef.current.set(p, text);
        }
        if (text.includes(q)) hits.push(p);
      }
      if (active) {
        setMatchPages(hits);
        setMatchIdx(0);
        if (hits.length) scrollToPage(hits[0]);
      }
    })();
    return () => { active = false; };
  }, [searchQuery, doc]);

  const scrollToPage = useCallback((pageNum: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
    setCurrentPage(clamped);
    const el = document.getElementById(`pdf-page-${clamped}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [numPages]);

  const fitWidth = useCallback(async () => {
    if (!doc || !scrollRef.current) return;
    const pageNum = Math.max(1, Math.min(doc.numPages, currentPage));
    const page = await doc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1, rotation: ((page.rotate || 0) + (rotations[pageNum] || 0)) % 360 });
    const avail = Math.max(300, scrollRef.current.clientWidth - 44);
    const next = Math.max(0.35, Math.min(2.4, Number((avail / vp.width).toFixed(2))));
    setScale(prev => (Math.abs(prev - next) >= 0.01 ? next : prev));
  }, [doc, currentPage, rotations]);

  // Keep PDF fitted to width when resizing container or toggling the sidebar while autoFit is active
  useEffect(() => {
    if (!autoFit || !doc || !scrollRef.current) return;
    let raf = 0;
    const scheduleFit = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => { void fitWidth(); });
    };
    scheduleFit();
    const obs = new ResizeObserver(scheduleFit);
    obs.observe(scrollRef.current);
    return () => {
      window.cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, [autoFit, doc, sidebarOpen, fitWidth]);

  // Persist edits (highlights, text notes, ink strokes, page rotations) into real PDF bytes via pdf-lib
  const performSave = useCallback(async () => {
    if (!dirty) return;
    try {
      const { PDFDocument, rgb, degrees, StandardFonts } = await import('pdf-lib');
      const pdfDoc = await PDFDocument.load(pdfBytes);
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pages = pdfDoc.getPages();

      for (const [pageKey, deg] of Object.entries(rotations)) {
        const idx = Number(pageKey) - 1;
        if (pages[idx] && deg % 360 !== 0) {
          const prev = pages[idx].getRotation().angle;
          pages[idx].setRotation(degrees((prev + deg) % 360));
        }
      }

      for (const ann of annotations) {
        const page = pages[ann.page - 1];
        if (!page) continue;
        const { width, height } = page.getSize();
        const [r, g, b] = hexToRgb01(ann.color);
        const col = rgb(r, g, b);
        if (ann.kind === 'highlight') {
          page.drawRectangle({
            x: ann.x * width,
            y: height - (ann.y + ann.h) * height,
            width: ann.w * width,
            height: ann.h * height,
            color: col,
            opacity: 0.36,
          });
        } else if (ann.kind === 'ink' && ann.points.length > 1) {
          for (let i = 1; i < ann.points.length; i += 1) {
            const p0 = ann.points[i - 1];
            const p1 = ann.points[i];
            page.drawLine({
              start: { x: p0.x * width, y: height - p0.y * height },
              end: { x: p1.x * width, y: height - p1.y * height },
              thickness: ann.width,
              color: col,
            });
          }
        } else if (ann.kind === 'text') {
          // pdf-lib standard font only encodes WinAnsi; draw styled badge + ASCII text or fallback canvas image for CJK
          const isAscii = /^[\x20-\x7E]+$/.test(ann.text);
          if (isAscii) {
            page.drawText(ann.text, {
              x: ann.x * width,
              y: height - ann.y * height - 14,
              size: ann.size,
              font,
              color: col,
            });
          } else {
            // Render CJK annotation cleanly to PNG and embed losslessly
            const c = document.createElement('canvas');
            const ctx2 = c.getContext('2d')!;
            const px = 28;
            ctx2.font = `600 ${px}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
            const tw = Math.ceil(ctx2.measureText(ann.text).width) + 20;
            c.width = tw;
            c.height = px + 18;
            ctx2.fillStyle = 'rgba(255,255,255,0.9)';
            ctx2.fillRect(0, 0, c.width, c.height);
            ctx2.strokeStyle = ann.color;
            ctx2.lineWidth = 3;
            ctx2.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);
            ctx2.font = `600 ${px}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
            ctx2.fillStyle = '#1a1d21';
            ctx2.fillText(ann.text, 10, px + 4);
            const pngBytes = dataUrlToUint8Array(c.toDataURL('image/png'));
            const embedded = await pdfDoc.embedPng(pngBytes);
            const drawW = c.width * 0.48;
            const drawH = c.height * 0.48;
            page.drawImage(embedded, {
              x: ann.x * width,
              y: Math.max(0, height - ann.y * height - drawH),
              width: drawW,
              height: drawH,
            });
          }
        }
      }

      const outBytes = await pdfDoc.save();
      const res = await saveAttachmentBytes({
        path: attachment.path,
        bytes: outBytes,
        revision: revisionRef.current,
        library,
      });
      if (res.status === 'conflict') {
        setErr('磁盘上的 PDF 已被外部修改，请重新打开后再保存。');
        return;
      }
      revisionRef.current = res.attachment.revision || '';
      setPdfBytes(outBytes);
      setAnnotations([]);
      setRotations({});
      onSaved(revisionRef.current, res.attachment.size, outBytes);
      onNotice?.('PDF 批注与修改已保存');
    } catch (cause) {
      setErr(message(cause));
    }
  }, [annotations, attachment.path, dirty, library, onNotice, onSaved, pdfBytes, rotations]);

  useEffect(() => {
    if (saveSignal > 0) void performSave();
  }, [saveSignal, performSave]);

  const pageNumbers = useMemo(() => Array.from({ length: numPages }, (_, i) => i + 1), [numPages]);

  return (
    <div className="doc-viewer-body is-pdf" data-paper={paper} data-scheme={scheme}>
      <div className="doc-subbar">
        <div className="doc-subbar-group">
          <button type="button" className={sidebarOpen ? 'is-active' : ''} title="页面与目录侧栏" onClick={() => setSidebarOpen(v => !v)}>
            <PanelLeft size={14} />
          </button>
          <span className="doc-page-indicator">第 {currentPage} / {numPages || '—'} 页</span>
          <span className="doc-bar-sep" />
          <button type="button" className={tool === 'select' ? 'is-active' : ''} title="选择与复制文字" onClick={() => setTool('select')}>
            <MousePointer2 size={14} />
          </button>
          <button type="button" className={tool === 'highlight' ? 'is-active' : ''} title="框选高亮" onClick={() => setTool('highlight')}>
            <Highlighter size={14} />
          </button>
          <button type="button" className={tool === 'ink' ? 'is-active' : ''} title="画笔批注" onClick={() => setTool('ink')}>
            <Pencil size={14} />
          </button>
          <button type="button" className={tool === 'text' ? 'is-active' : ''} title="添加文字批注" onClick={() => setTool('text')}>
            <Type size={14} />
          </button>
          {tool !== 'select' && (
            <span className="doc-color-row">
              {HIGHLIGHT_COLORS.map(c => (
                <button key={c} type="button" className={`doc-color-dot${color === c ? ' is-active' : ''}`}
                  style={{ background: c }} aria-label="批注颜色" onClick={() => setColor(c)} />
              ))}
            </span>
          )}
          <button type="button" title="顺时针旋转当前页 90°" onClick={() => setRotations(r => ({ ...r, [currentPage]: ((r[currentPage] || 0) + 90) % 360 }))}>
            <RotateCw size={14} />
          </button>
          {annotations.length > 0 && (
            <button type="button" title="撤销上一处批注" onClick={() => setAnnotations(list => list.slice(0, -1))}>
              <Undo2 size={14} />
            </button>
          )}
        </div>
        <div className="doc-subbar-group">
          <button type="button" className={searchOpen ? 'is-active' : ''} title="页内搜索" onClick={() => setSearchOpen(v => !v)}>
            <Search size={14} />
          </button>
          <div className="doc-zoom">
            <button type="button" onClick={() => { setAutoFit(false); setScale(s => Math.max(0.35, +(s - 0.15).toFixed(2))); }} aria-label="缩小"><ZoomOut size={14} /></button>
            <span>{Math.round(scale * 100)}%</span>
            <button type="button" onClick={() => { setAutoFit(false); setScale(s => Math.min(2.6, +(s + 0.15).toFixed(2))); }} aria-label="放大"><ZoomIn size={14} /></button>
            <button type="button" className={autoFit ? 'is-active' : ''} onClick={() => { setAutoFit(true); void fitWidth(); }}>适宽</button>
          </div>
        </div>
      </div>

      {searchOpen && (
        <div className="doc-search-bar">
          <Search size={13} aria-hidden="true" />
          <input
            autoFocus
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="搜索 PDF 文本…"
            onKeyDown={e => {
              if (e.key === 'Enter' && matchPages.length) {
                const next = (matchIdx + 1) % matchPages.length;
                setMatchIdx(next);
                scrollToPage(matchPages[next]);
              } else if (e.key === 'Escape') setSearchOpen(false);
            }}
          />
          {searchQuery && (
            <span className="doc-search-count">
              {matchPages.length ? `${matchIdx + 1} / ${matchPages.length} 页` : '无匹配'}
            </span>
          )}
          <button type="button" disabled={!matchPages.length} onClick={() => {
            const prev = (matchIdx - 1 + matchPages.length) % matchPages.length;
            setMatchIdx(prev);
            scrollToPage(matchPages[prev]);
          }}><ChevronUp size={14} /></button>
          <button type="button" disabled={!matchPages.length} onClick={() => {
            const next = (matchIdx + 1) % matchPages.length;
            setMatchIdx(next);
            scrollToPage(matchPages[next]);
          }}><ChevronDown size={14} /></button>
          <button type="button" onClick={() => { setSearchQuery(''); setSearchOpen(false); }}><X size={14} /></button>
        </div>
      )}

      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      {loading && <div className="note-rendering">正在加载 PDF 引擎…</div>}

      <div className="notes-pdf-layout">
        {sidebarOpen && !loading && doc && (
          <aside className="notes-pdf-sidebar">
            <div className="notes-pdf-sidebar-tabs">
              <button type="button" className={sidebarTab === 'pages' ? 'is-active' : ''} onClick={() => setSidebarTab('pages')}>页面</button>
              <button type="button" className={sidebarTab === 'outline' ? 'is-active' : ''} onClick={() => setSidebarTab('outline')}>
                <ListTree size={12} />目录
              </button>
            </div>
            <div className="notes-pdf-sidebar-list">
              {sidebarTab === 'pages' ? pageNumbers.map(num => (
                <button
                  key={num}
                  type="button"
                  className={`notes-pdf-thumb-item${num === currentPage ? ' is-active' : ''}`}
                  onClick={() => scrollToPage(num)}
                >
                  <span>第 {num} 页</span>
                  {annotations.some(a => a.page === num) && <i className="notes-pdf-thumb-dot" />}
                </button>
              )) : outline.length ? outline.map((item, idx) => (
                <button
                  key={`${item.title}-${idx}`}
                  type="button"
                  className="notes-pdf-outline-item"
                  style={{ paddingInlineStart: 10 + item.depth * 12 }}
                  onClick={() => scrollToPage(item.page)}
                >
                  <span>{item.title}</span>
                  <small>{item.page}</small>
                </button>
              )) : <p className="outline-empty">此 PDF 无书签目录</p>}
            </div>
          </aside>
        )}

        <div className="notes-pdf-scroll" ref={scrollRef}>
          {doc && pdfjs && pageNumbers.map(num => (
            <PdfPageTile
              key={num}
              doc={doc}
              pdfjs={pdfjs}
              pageNumber={num}
              scale={scale}
              extraRotation={rotations[num] || 0}
              tool={tool}
              color={color}
              searchQuery={searchQuery}
              annotations={annotations.filter(a => a.page === num)}
              onAddAnnotation={ann => setAnnotations(prev => [...prev, ann])}
              onVisible={setCurrentPage}
            />
          ))}
        </div>
      </div>
      {presentingPage !== null && doc && numPages > 0 && (
        <PdfSlideshowOverlay
          doc={doc}
          numPages={numPages}
          initialPage={presentingPage}
          rotations={rotations}
          annotations={annotations}
          onExit={(lastPage) => {
            setPresentingPage(null);
            scrollToPage(lastPage);
          }}
        />
      )}
    </div>
  );
}
