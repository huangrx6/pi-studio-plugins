import { useEffect, useState } from 'react';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import { FolderSearch, Pencil, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';

export function ImageLightbox({
  src,
  title,
  path,
  onClose,
  onEdit,
  onReveal,
}: {
  src: string;
  title: string;
  path?: string;
  onClose: () => void;
  onEdit?: (path: string) => void;
  onReveal?: (path: string) => void;
}) {
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="notes-lightbox-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={title || '图片预览'}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <TransformWrapper initialScale={1} minScale={0.25} maxScale={6} centerOnInit doubleClick={{ mode: 'toggle' }}>
        {({ zoomIn, zoomOut, resetTransform }) => (
          <>
            <header className="notes-lightbox-bar">
              <span className="notes-lightbox-title" title={path || title}>{title || path || '图片预览'}</span>
              <div className="notes-lightbox-actions">
                <button type="button" onClick={() => zoomOut()} title="缩小"><ZoomOut size={15} /></button>
                <button type="button" onClick={() => resetTransform()} title="适应窗口">重置</button>
                <button type="button" onClick={() => zoomIn()} title="放大"><ZoomIn size={15} /></button>
                <button type="button" onClick={() => setRotation(r => (r + 90) % 360)} title="顺时针旋转 90°"><RotateCw size={15} /></button>
                {path && onEdit && (
                  <button type="button" onClick={() => { onClose(); onEdit(path); }} title="在图片编辑器中打开">
                    <Pencil size={14} /><span>编辑</span>
                  </button>
                )}
                {path && onReveal && (
                  <button type="button" onClick={() => onReveal(path)} title="在文件管理器中显示">
                    <FolderSearch size={14} />
                  </button>
                )}
                <button type="button" onClick={onClose} aria-label="关闭"><X size={16} /></button>
              </div>
            </header>
            <div className="notes-lightbox-stage">
              <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }}>
                <img
                  src={src}
                  alt={title}
                  className="notes-lightbox-img"
                  style={{ transform: `rotate(${rotation}deg)` }}
                  draggable={false}
                />
              </TransformComponent>
            </div>
          </>
        )}
      </TransformWrapper>
    </div>
  );
}
