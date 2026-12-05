import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Code2,
  Coins,
  Compass,
  Database,
  Flag,
  Globe,
  Handshake,
  Layers,
  Lightbulb,
  PieChart,
  Rocket,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
  TrendingUp,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { invoke } from '../bridge';
import type { MeasureIssue, SlideEntry, StyleSpec } from '../types';

const PPI = 96; // 13.3333 * 96 = 1280, 7.5 * 96 = 720
const BASE_W = 1280;
const BASE_H = 720;

const inPx = (inches: number) => inches * PPI;
const ptPx = (pt: number) => pt * (4 / 3);

function hexCss(raw: string | undefined, fallback: string) {
  const c = String(raw || '').trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(c) ? `#${c}` : `#${fallback}`;
}

function luminance(hex: string) {
  const c = hex.replace(/^#/, '');
  const n = parseInt(c, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function onColorCss(bgCss: string, light = '#FFFFFF', dark = '#1F2937') {
  return luminance(bgCss) < 150 ? light : dark;
}

function resolveLucideIcon(spec?: string) {
  const key = String(spec || '').split('/').pop()?.toLowerCase() || '';
  if (key.includes('chartline') || key.includes('trend')) return TrendingUp;
  if (key.includes('chartbar') || key.includes('bar')) return BarChart3;
  if (key.includes('chartpie') || key.includes('pie')) return PieChart;
  if (key.includes('database') || key.includes('data')) return Database;
  if (key.includes('rocket')) return Rocket;
  if (key.includes('user') || key.includes('team')) return Users;
  if (key.includes('flag')) return Flag;
  if (key.includes('bullseye') || key.includes('target')) return Target;
  if (key.includes('check')) return CheckCircle2;
  if (key.includes('shield')) return ShieldCheck;
  if (key.includes('cog') || key.includes('gear')) return Settings;
  if (key.includes('layer')) return Layers;
  if (key.includes('bolt') || key.includes('zap')) return Zap;
  if (key.includes('clock')) return Clock;
  if (key.includes('bulb')) return Lightbulb;
  if (key.includes('compass')) return Compass;
  if (key.includes('globe')) return Globe;
  if (key.includes('trophy')) return Trophy;
  if (key.includes('code')) return Code2;
  if (key.includes('coin')) return Coins;
  if (key.includes('handshake')) return Handshake;
  if (key.includes('exclamation') || key.includes('warn')) return AlertTriangle;
  if (key.includes('star')) return Star;
  return Sparkles;
}

class GridCalc {
  width: number;
  height: number;
  cols: number;
  marginX: number;
  gutter: number;
  contentW: number;
  colW: number;
  header: { y: number; h: number };
  body: { y: number; h: number };
  footer: { y: number; h: number };

  constructor(style: StyleSpec) {
    const g = style.grid || ({} as StyleSpec['grid']);
    this.width = style.size?.width || 13.333;
    this.height = style.size?.height || 7.5;
    this.cols = g.columns || 12;
    this.marginX = g.marginX ?? 0.6;
    this.gutter = g.gutter ?? 0.3;
    this.contentW = this.width - this.marginX * 2;
    this.colW = (this.contentW - this.gutter * (this.cols - 1)) / this.cols;
    this.header = g.header || { y: 0.5, h: 1.0 };
    this.body = g.body || { y: 1.8, h: 4.8 };
    this.footer = g.footer || { y: 6.8, h: 0.3 };
  }

  span(startCol: number, spanCols: number) {
    const x = this.marginX + (startCol - 1) * (this.colW + this.gutter);
    const w = spanCols * this.colW + (spanCols - 1) * this.gutter;
    return { x, w };
  }

  equalColumns(n: number, gap = this.gutter) {
    const count = Math.max(1, n);
    const w = (this.contentW - gap * (count - 1)) / count;
    return Array.from({ length: count }, (_, i) => ({
      x: this.marginX + i * (w + gap),
      w,
    }));
  }
}

const assetCache = new Map<string, string>();

function useDeckImage(deckId: string | undefined, assetRef: string | undefined) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!assetRef) {
      setSrc(null);
      return;
    }
    if (assetRef.startsWith('data:image/')) {
      setSrc(assetRef);
      return;
    }
    if (!deckId) {
      setSrc(null);
      return;
    }
    const key = `${deckId}::${assetRef}`;
    if (assetCache.has(key)) {
      setSrc(assetCache.get(key)!);
      return;
    }
    let alive = true;
    invoke<{ dataUrl: string | null }>('getAssetDataUrl', { deckId, assetPath: assetRef })
      .then((res) => {
        if (!alive) return;
        if (res?.dataUrl) {
          assetCache.set(key, res.dataUrl);
          setSrc(res.dataUrl);
        } else {
          setSrc(null);
        }
      })
      .catch(() => {
        if (alive) setSrc(null);
      });
    return () => {
      alive = false;
    };
  }, [deckId, assetRef]);
  return src;
}

function SvgChart({
  slots,
  colors,
  width,
  height,
  fontBody,
}: {
  slots: Record<string, any>;
  colors: { primary: string; secondary: string; accent: string; muted: string; text: string; border: string; bg: string };
  width: number;
  height: number;
  fontBody: string;
}) {
  const chartType = slots.chartType || 'col';
  const categories: string[] = Array.isArray(slots.categories) ? slots.categories : [];
  const series: Array<{ name: string; values: number[] }> = Array.isArray(slots.series) ? slots.series : [];
  const stacked = Boolean(slots.stacked);
  const palette = [colors.primary, colors.secondary, colors.accent, colors.muted];

  if (categories.length === 0 || series.length === 0) {
    return (
      <div style={{ width, height, display: 'grid', placeItems: 'center', color: colors.muted, fontFamily: fontBody, fontSize: 18 }}>
        暂无图表数据
      </div>
    );
  }

  const showLegend = series.length > 1 || chartType === 'pie' || chartType === 'doughnut';
  const legendH = showLegend ? 42 : 12;

  if (chartType === 'pie' || chartType === 'doughnut') {
    const vals = (series[0]?.values || []).map((v) => Math.max(0, Number(v) || 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = width / 2;
    const cy = (height - legendH) / 2;
    const outerR = Math.min(width, height - legendH) * 0.37;
    const innerR = chartType === 'doughnut' ? outerR * 0.54 : 0;
    let angle = -Math.PI / 2;
    const slices = vals.map((val, idx) => {
      const span = (val / total) * Math.PI * 2;
      const start = angle;
      const end = angle + span;
      angle = end;
      const mid = (start + end) / 2;
      const large = span > Math.PI ? 1 : 0;
      const x1 = cx + Math.cos(start) * outerR;
      const y1 = cy + Math.sin(start) * outerR;
      const x2 = cx + Math.cos(end) * outerR;
      const y2 = cy + Math.sin(end) * outerR;
      const d = innerR > 0
        ? [
          `M ${x1} ${y1}`,
          `A ${outerR} ${outerR} 0 ${large} 1 ${x2} ${y2}`,
          `L ${cx + Math.cos(end) * innerR} ${cy + Math.sin(end) * innerR}`,
          `A ${innerR} ${innerR} 0 ${large} 0 ${cx + Math.cos(start) * innerR} ${cy + Math.sin(start) * innerR}`,
          'Z',
        ].join(' ')
        : `M ${cx} ${cy} L ${x1} ${y1} A ${outerR} ${outerR} 0 ${large} 1 ${x2} ${y2} Z`;
      const lx = cx + Math.cos(mid) * (outerR + 22);
      const ly = cy + Math.sin(mid) * (outerR + 22);
      return { d, color: palette[idx % palette.length], val, label: categories[idx] || '', lx, ly };
    });

    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ fontFamily: fontBody }}>
        {slices.map((sl, idx) => (
          <g key={idx}>
            <path d={sl.d} fill={sl.color} stroke={colors.bg} strokeWidth={2} />
            <text x={sl.lx} y={sl.ly} textAnchor="middle" dominantBaseline="middle" fill={colors.text} fontSize={14} fontWeight={600}>
              {sl.val}
            </text>
          </g>
        ))}
        {showLegend && (
          <g transform={`translate(0, ${height - 26})`}>
            {categories.map((cat, idx) => {
              const step = width / Math.max(1, categories.length);
              const x = idx * step + step * 0.2;
              return (
                <g key={idx} transform={`translate(${x}, 0)`}>
                  <rect x={0} y={-8} width={12} height={12} rx={2} fill={palette[idx % palette.length]} />
                  <text x={18} y={2} fill={colors.text} fontSize={14}>{cat}</text>
                </g>
              );
            })}
          </g>
        )}
      </svg>
    );
  }

  const padL = chartType === 'bar' ? 92 : 56;
  const padR = 28;
  const padT = 30;
  const padB = showLegend ? 72 : 42;
  const plotW = Math.max(80, width - padL - padR);
  const plotH = Math.max(80, height - padT - padB);

  let maxVal = 1;
  if (stacked && (chartType === 'col' || chartType === 'bar')) {
    categories.forEach((_, cIdx) => {
      const sum = series.reduce((acc, s) => acc + Math.max(0, Number(s.values?.[cIdx]) || 0), 0);
      maxVal = Math.max(maxVal, sum);
    });
  } else {
    series.forEach((s) => (s.values || []).forEach((v) => { maxVal = Math.max(maxVal, Number(v) || 0); }));
  }
  maxVal = Math.ceil(maxVal * 1.15 * 10) / 10 || 1;
  const ticks = 4;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ fontFamily: fontBody }}>
      {/* Grid lines */}
      {chartType !== 'bar' && Array.from({ length: ticks + 1 }, (_, i) => {
        const y = padT + plotH - (plotH * i) / ticks;
        const val = Math.round(((maxVal * i) / ticks) * 10) / 10;
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke={colors.border} strokeWidth={1} />
            <text x={padL - 10} y={y + 4} textAnchor="end" fill={colors.muted} fontSize={13}>{val}</text>
          </g>
        );
      })}

      {/* Column chart */}
      {chartType === 'col' && categories.map((cat, cIdx) => {
        const groupW = plotW / categories.length;
        const innerW = groupW * 0.66;
        const groupX = padL + cIdx * groupW + (groupW - innerW) / 2;
        let accY = padT + plotH;
        return (
          <g key={cIdx}>
            {series.map((s, sIdx) => {
              const v = Math.max(0, Number(s.values?.[cIdx]) || 0);
              const h = (v / maxVal) * plotH;
              const bw = stacked ? innerW : (innerW / series.length) * 0.86;
              const x = stacked ? groupX : groupX + sIdx * (innerW / series.length);
              const y = stacked ? accY - h : padT + plotH - h;
              if (stacked) accY = y;
              return (
                <g key={sIdx}>
                  <rect x={x} y={y} width={bw} height={Math.max(2, h)} rx={3} fill={palette[sIdx % palette.length]} />
                  <text
                    x={x + bw / 2}
                    y={stacked ? y + h / 2 + 5 : y - 7}
                    textAnchor="middle"
                    fill={stacked ? '#FFFFFF' : colors.text}
                    fontSize={13}
                    fontWeight={600}
                  >
                    {v}
                  </text>
                </g>
              );
            })}
            <text x={padL + cIdx * groupW + groupW / 2} y={padT + plotH + 22} textAnchor="middle" fill={colors.text} fontSize={14}>
              {cat}
            </text>
          </g>
        );
      })}

      {/* Horizontal bar chart */}
      {chartType === 'bar' && categories.map((cat, cIdx) => {
        const rowH = plotH / categories.length;
        const innerH = rowH * 0.66;
        const rowY = padT + cIdx * rowH + (rowH - innerH) / 2;
        let accX = padL;
        return (
          <g key={cIdx}>
            <text x={padL - 10} y={padT + cIdx * rowH + rowH / 2 + 5} textAnchor="end" fill={colors.text} fontSize={14}>
              {cat}
            </text>
            {series.map((s, sIdx) => {
              const v = Math.max(0, Number(s.values?.[cIdx]) || 0);
              const w = (v / maxVal) * plotW;
              const bh = stacked ? innerH : (innerH / series.length) * 0.84;
              const y = stacked ? rowY : rowY + sIdx * (innerH / series.length);
              const x = stacked ? accX : padL;
              if (stacked) accX += w;
              return (
                <g key={sIdx}>
                  <rect x={x} y={y} width={Math.max(2, w)} height={bh} rx={3} fill={palette[sIdx % palette.length]} />
                  <text
                    x={stacked ? x + w / 2 : x + w + 8}
                    y={y + bh / 2 + 5}
                    textAnchor={stacked ? 'middle' : 'start'}
                    fill={stacked ? '#FFFFFF' : colors.text}
                    fontSize={13}
                    fontWeight={600}
                  >
                    {v}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}

      {/* Line chart */}
      {chartType === 'line' && (
        <g>
          {series.map((s, sIdx) => {
            const pts = categories.map((_, cIdx) => {
              const x = padL + (cIdx + 0.5) * (plotW / categories.length);
              const v = Number(s.values?.[cIdx]) || 0;
              const y = padT + plotH - (v / maxVal) * plotH;
              return { x, y, v };
            });
            const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
            const color = palette[sIdx % palette.length];
            return (
              <g key={sIdx}>
                <path d={d} fill="none" stroke={color} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" />
                {pts.map((p, i) => (
                  <g key={i}>
                    <circle cx={p.x} cy={p.y} r={5} fill={colors.bg} stroke={color} strokeWidth={3} />
                    <text x={p.x} y={p.y - 12} textAnchor="middle" fill={colors.text} fontSize={13} fontWeight={600}>
                      {p.v}
                    </text>
                  </g>
                ))}
              </g>
            );
          })}
          {categories.map((cat, cIdx) => (
            <text
              key={cIdx}
              x={padL + (cIdx + 0.5) * (plotW / categories.length)}
              y={padT + plotH + 22}
              textAnchor="middle"
              fill={colors.text}
              fontSize={14}
            >
              {cat}
            </text>
          ))}
        </g>
      )}

      {/* Legend */}
      {showLegend && (
        <g transform={`translate(${padL}, ${height - 20})`}>
          {series.map((s, idx) => (
            <g key={idx} transform={`translate(${idx * 140}, 0)`}>
              <rect x={0} y={-10} width={14} height={14} rx={3} fill={palette[idx % palette.length]} />
              <text x={20} y={2} fill={colors.text} fontSize={14}>{s.name}</text>
            </g>
          ))}
        </g>
      )}
    </svg>
  );
}

export function SlideCanvas({
  slide,
  style,
  pageNum,
  totalPages,
  deckId,
  qaIssues,
  showQaOverlay = false,
  onClick,
  className = '',
}: {
  slide: SlideEntry;
  style: StyleSpec;
  pageNum: number;
  totalPages: number;
  deckId?: string;
  qaIssues?: MeasureIssue[];
  showQaOverlay?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setScale(w / BASE_W);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const grid = useMemo(() => new GridCalc(style), [style]);
  const slots = slide.slots || {};
  const imageSrc = useDeckImage(deckId, slots.imageSvg || slots.image);

  const C = useMemo(() => {
    const bg = hexCss(style.colors?.bg, 'FFFFFF');
    const surface = hexCss(style.colors?.surface, 'F4F6F9');
    const border = hexCss(style.colors?.border, 'DCE3EC');
    const text = hexCss(style.colors?.text, '1F2937');
    const muted = hexCss(style.colors?.muted, '64748B');
    const primary = hexCss(style.colors?.primary, '1B365D');
    const secondary = hexCss(style.colors?.secondary, '3B6EA5');
    const accent = hexCss(style.colors?.accent, 'D97706');
    return {
      bg,
      surface,
      border,
      text,
      muted,
      primary,
      secondary,
      accent,
      onPrimary: onColorCss(primary),
      onPrimaryMuted: onColorCss(primary, '#DCE3EC', muted),
    };
  }, [style]);

  const F = {
    title: `"${style.fonts?.title || 'PingFang SC'}", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`,
    body: `"${style.fonts?.body || 'PingFang SC'}", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`,
  };

  const R = {
    titleAlign: style.rules?.titleAlign || 'left',
    titleSize: Math.max(36, style.rules?.titleSize || 36),
    coverTitleSize: Math.max(44, style.rules?.coverTitleSize || 44),
    bodySize: Math.max(14, style.rules?.bodySize || 15),
    captionSize: Math.max(10, style.rules?.captionSize || 11),
    cardRadius: inPx(style.rules?.cardRadius ?? 0.12),
  };

  const renderHeader = (titleText?: string) => {
    const full = grid.span(1, grid.cols);
    return (
      <div
        style={{
          position: 'absolute',
          left: inPx(full.x),
          top: inPx(grid.header.y),
          width: inPx(full.w),
          height: inPx(grid.header.h),
          display: 'flex',
          alignItems: 'center',
          justifyContent: R.titleAlign === 'center' ? 'center' : 'flex-start',
          fontFamily: F.title,
          fontSize: ptPx(R.titleSize),
          fontWeight: 700,
          color: C.primary,
          lineHeight: 1.15,
          overflow: 'hidden',
        }}
      >
        {titleText || ''}
      </div>
    );
  };

  const renderFooter = (source?: string, inkColor = C.muted) => {
    const left = grid.span(1, 9);
    const right = grid.span(10, 3);
    return (
      <>
        {source && (
          <div
            style={{
              position: 'absolute',
              left: inPx(left.x),
              top: inPx(grid.footer.y),
              width: inPx(left.w),
              height: inPx(grid.footer.h),
              display: 'flex',
              alignItems: 'center',
              fontFamily: F.body,
              fontSize: ptPx(R.captionSize),
              color: inkColor,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            来源：{source}
          </div>
        )}
        <div
          style={{
            position: 'absolute',
            left: inPx(right.x),
            top: inPx(grid.footer.y),
            width: inPx(right.w),
            height: inPx(grid.footer.h),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            fontFamily: F.body,
            fontSize: ptPx(R.captionSize),
            color: inkColor,
          }}
        >
          {pageNum} / {totalPages}
        </div>
      </>
    );
  };

  const renderIconBadge = (x: number, y: number, size: number, iconSpec: string | undefined, fill: string, fallbackLabel = '') => {
    const Icon = iconSpec ? resolveLucideIcon(iconSpec) : null;
    const px = inPx(size);
    return (
      <div
        style={{
          position: 'absolute',
          left: inPx(x),
          top: inPx(y),
          width: px,
          height: px,
          borderRadius: '50%',
          backgroundColor: fill,
          color: '#FFFFFF',
          display: 'grid',
          placeItems: 'center',
          fontFamily: F.title,
          fontWeight: 700,
          fontSize: Math.max(14, Math.round(px * 0.38)),
        }}
      >
        {Icon ? <Icon size={Math.round(px * 0.54)} strokeWidth={2.2} /> : fallbackLabel}
      </div>
    );
  };

  const renderBullets = (items: string[], box: { x: number; y: number; w: number; h: number }, color = C.text) => (
    <ul
      style={{
        position: 'absolute',
        left: inPx(box.x),
        top: inPx(box.y),
        width: inPx(box.w),
        height: inPx(box.h),
        margin: 0,
        paddingLeft: 24,
        fontFamily: F.body,
        fontSize: ptPx(R.bodySize),
        color,
        lineHeight: 1.48,
        overflow: 'hidden',
      }}
    >
      {(items || []).map((line, i) => (
        <li key={i} style={{ marginBottom: 10 }}>{line}</li>
      ))}
    </ul>
  );

  const slideBg = slide.prototype === 'section' || slide.prototype === 'closing' ? C.primary : C.bg;

  const renderBody = () => {
    switch (slide.prototype) {
      case 'cover': {
        const hasImg = Boolean(imageSrc);
        const textCol = grid.span(1, 7);
        const panelCol = grid.span(9, 4);
        const imgCol = grid.span(8, 5);
        const panel = { x: panelCol.x, y: 1.15, w: panelCol.w, h: 5.2 };
        return (
          <>
            {slots.eyebrow && (
              <div style={{
                position: 'absolute', left: inPx(textCol.x), top: inPx(1.45), width: inPx(textCol.w), height: inPx(0.45),
                display: 'flex', alignItems: 'center', fontFamily: F.body, fontSize: ptPx(Math.max(14, R.bodySize)),
                fontWeight: 700, color: C.accent, letterSpacing: '1.5px',
              }}>
                {slots.eyebrow}
              </div>
            )}
            <div style={{
              position: 'absolute', left: inPx(textCol.x), top: inPx(2.05), width: inPx(textCol.w), height: inPx(2.1),
              display: 'flex', alignItems: 'center', fontFamily: F.title, fontSize: ptPx(R.coverTitleSize),
              fontWeight: 700, color: C.primary, lineHeight: 1.18,
            }}>
              {slots.title || '演示文稿标题'}
            </div>
            {slots.subtitle && (
              <div style={{
                position: 'absolute', left: inPx(textCol.x), top: inPx(4.45), width: inPx(textCol.w), height: inPx(0.95),
                fontFamily: F.body, fontSize: ptPx(19), color: C.muted, lineHeight: 1.4,
              }}>
                {slots.subtitle}
              </div>
            )}
            {slots.meta && (
              <div style={{
                position: 'absolute', left: inPx(textCol.x), top: inPx(5.9), width: inPx(textCol.w), height: inPx(0.5),
                display: 'flex', alignItems: 'center', fontFamily: F.body, fontSize: ptPx(14), color: C.muted,
              }}>
                {slots.meta}
              </div>
            )}
            {hasImg ? (
              <div style={{
                position: 'absolute', left: inPx(imgCol.x), top: inPx(1.15), width: inPx(imgCol.w), height: inPx(5.2),
                display: 'grid', placeItems: 'center',
              }}>
                <img src={imageSrc!} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 10 }} />
              </div>
            ) : (
              <>
                <div style={{
                  position: 'absolute', left: inPx(panel.x), top: inPx(panel.y), width: inPx(panel.w), height: inPx(panel.h),
                  backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                }} />
                <div style={{
                  position: 'absolute', left: inPx(panel.x + 0.45), top: inPx(panel.y + 0.5), width: inPx(panel.w - 0.9), height: inPx(1.9),
                  backgroundColor: C.primary, borderRadius: R.cardRadius,
                }} />
                <div style={{
                  position: 'absolute', left: inPx(panel.x + 0.45), top: inPx(panel.y + 2.75), width: inPx((panel.w - 1.25) * 0.56), height: inPx(1.9),
                  backgroundColor: C.secondary, borderRadius: R.cardRadius,
                }} />
                <div style={{
                  position: 'absolute', left: inPx(panel.x + 0.45 + (panel.w - 1.25) * 0.56 + 0.35), top: inPx(panel.y + 2.75),
                  width: inPx((panel.w - 1.25) * 0.44), height: inPx(1.9),
                  backgroundColor: C.accent, borderRadius: R.cardRadius,
                }} />
              </>
            )}
          </>
        );
      }

      case 'section': {
        const numCol = grid.span(1, 3);
        const txtCol = grid.span(4, 9);
        return (
          <>
            <div style={{
              position: 'absolute', left: inPx(numCol.x), top: inPx(2.3), width: inPx(numCol.w), height: inPx(1.6),
              display: 'flex', alignItems: 'center', fontFamily: F.title, fontSize: ptPx(72), fontWeight: 700, color: C.accent,
            }}>
              {slots.number || '01'}
            </div>
            <div style={{
              position: 'absolute', left: inPx(txtCol.x), top: inPx(2.3), width: inPx(txtCol.w), height: inPx(1.5),
              display: 'flex', alignItems: 'center', fontFamily: F.title, fontSize: ptPx(42), fontWeight: 700, color: C.onPrimary, lineHeight: 1.2,
            }}>
              {slots.title || '章节标题'}
            </div>
            {slots.subtitle && (
              <div style={{
                position: 'absolute', left: inPx(txtCol.x), top: inPx(4.1), width: inPx(txtCol.w), height: inPx(1.0),
                fontFamily: F.body, fontSize: ptPx(18), color: C.onPrimaryMuted, lineHeight: 1.45,
              }}>
                {slots.subtitle}
              </div>
            )}
            {renderFooter('', C.onPrimaryMuted)}
          </>
        );
      }

      case 'statement': {
        const box = grid.span(1, 12);
        const card = { x: box.x, y: grid.body.y + 0.2, w: box.w, h: grid.body.h - 0.5 };
        return (
          <>
            {slots.title && renderHeader(slots.title)}
            <div style={{
              position: 'absolute', left: inPx(card.x), top: inPx(card.y), width: inPx(card.w), height: inPx(card.h),
              backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
            }} />
            <div style={{
              position: 'absolute', left: inPx(card.x + 0.6), top: inPx(card.y + 0.6), width: inPx(card.w - 1.2), height: inPx(2.2),
              display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
              fontFamily: F.title, fontSize: ptPx(36), fontWeight: 700, color: C.primary, lineHeight: 1.28,
            }}>
              {slots.statement || ''}
            </div>
            {slots.supporting && (
              <div style={{
                position: 'absolute', left: inPx(card.x + 0.8), top: inPx(card.y + 3.0), width: inPx(card.w - 1.6), height: inPx(1.0),
                textAlign: 'center', fontFamily: F.body, fontSize: ptPx(17), color: C.muted, lineHeight: 1.48,
              }}>
                {slots.supporting}
              </div>
            )}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'points': {
        const items = Array.isArray(slots.items) ? slots.items : [];
        const n = Math.max(1, items.length);
        const cols = grid.equalColumns(n, 0.35);
        return (
          <>
            {renderHeader(slots.title)}
            {cols.map((col, idx) => {
              const it = items[idx] || {};
              const card = { x: col.x, y: grid.body.y, w: col.w, h: grid.body.h };
              const badgeColor = idx === 0 ? C.primary : (idx === n - 1 ? C.accent : C.secondary);
              return (
                <div key={idx}>
                  <div style={{
                    position: 'absolute', left: inPx(card.x), top: inPx(card.y), width: inPx(card.w), height: inPx(card.h),
                    backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                  }} />
                  {renderIconBadge(card.x + 0.3, card.y + 0.32, 0.56, it.icon, badgeColor, `0${idx + 1}`)}
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.3), top: inPx(card.y + 1.12), width: inPx(card.w - 0.6), height: inPx(0.72),
                    fontFamily: F.title, fontSize: ptPx(20), fontWeight: 700, color: C.primary, lineHeight: 1.25, overflow: 'hidden',
                  }}>
                    {it.heading || ''}
                  </div>
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.3), top: inPx(card.y + 1.98), width: inPx(card.w - 0.6), height: inPx(card.h - 2.28),
                    fontFamily: F.body, fontSize: ptPx(R.bodySize), color: C.text, lineHeight: 1.5, overflow: 'hidden',
                  }}>
                    {it.body || ''}
                  </div>
                </div>
              );
            })}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'split': {
        const imgRight = (slots.imageSide || 'right') !== 'left';
        const textCol = imgRight ? grid.span(1, 6) : grid.span(7, 6);
        const visCol = imgRight ? grid.span(7, 6) : grid.span(1, 6);
        const textCard = { x: textCol.x, y: grid.body.y, w: textCol.w, h: grid.body.h };
        const visBox = { x: visCol.x, y: grid.body.y, w: visCol.w, h: grid.body.h };
        const bodyY = slots.heading ? textCard.y + 1.1 : textCard.y + 0.35;
        return (
          <>
            {renderHeader(slots.title)}
            <div style={{
              position: 'absolute', left: inPx(textCard.x), top: inPx(textCard.y), width: inPx(textCard.w), height: inPx(textCard.h),
              backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
            }} />
            {slots.heading && (
              <div style={{
                position: 'absolute', left: inPx(textCard.x + 0.35), top: inPx(textCard.y + 0.35), width: inPx(textCard.w - 0.7), height: inPx(0.6),
                fontFamily: F.title, fontSize: ptPx(22), fontWeight: 700, color: C.primary, lineHeight: 1.25,
              }}>
                {slots.heading}
              </div>
            )}
            {Array.isArray(slots.bullets) && slots.bullets.length > 0
              ? renderBullets(slots.bullets, { x: textCard.x + 0.35, y: bodyY, w: textCard.w - 0.7, h: textCard.y + textCard.h - bodyY - 0.3 })
              : (
                <div style={{
                  position: 'absolute', left: inPx(textCard.x + 0.35), top: inPx(bodyY), width: inPx(textCard.w - 0.7), height: inPx(textCard.y + textCard.h - bodyY - 0.3),
                  fontFamily: F.body, fontSize: ptPx(R.bodySize), color: C.text, lineHeight: 1.55,
                }}>
                  {slots.body || ''}
                </div>
              )}

            {imageSrc ? (
              <div style={{
                position: 'absolute', left: inPx(visBox.x), top: inPx(visBox.y), width: inPx(visBox.w), height: inPx(visBox.h),
                display: 'grid', placeItems: 'center',
              }}>
                <img src={imageSrc} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }} />
              </div>
            ) : (
              <>
                <div style={{
                  position: 'absolute', left: inPx(visBox.x), top: inPx(visBox.y), width: inPx(visBox.w), height: inPx(visBox.h),
                  backgroundColor: C.surface, border: `1.5px dashed ${C.secondary}`, borderRadius: R.cardRadius,
                }} />
                {renderIconBadge(visBox.x + (visBox.w - 0.86) / 2, visBox.y + 1.0, 0.86, slots.icon || 'fa/FaLayerGroup', C.primary)}
                <div style={{
                  position: 'absolute', left: inPx(visBox.x + 0.45), top: inPx(visBox.y + 2.2), width: inPx(visBox.w - 0.9), height: inPx(1.9),
                  textAlign: 'center', fontFamily: F.body, fontSize: ptPx(15), color: C.muted, lineHeight: 1.5,
                }}>
                  {slots.visualNote || (slots.imagePrompt ? '已生成 AI 生图提示词 · 点下方卡片复制或一键上传配图' : '点击画布展开配图工作区（支持 AI 绘制 SVG 或上传图片）')}
                </div>
              </>
            )}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'stats': {
        const metrics = Array.isArray(slots.metrics) ? slots.metrics : [];
        const n = Math.max(1, metrics.length);
        const cols = grid.equalColumns(n, 0.35);
        return (
          <>
            {renderHeader(slots.title)}
            {cols.map((col, idx) => {
              const m = metrics[idx] || {};
              const card = { x: col.x, y: grid.body.y + 0.15, w: col.w, h: grid.body.h - 0.3 };
              return (
                <div key={idx}>
                  <div style={{
                    position: 'absolute', left: inPx(card.x), top: inPx(card.y), width: inPx(card.w), height: inPx(card.h),
                    backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                  }} />
                  {m.icon && renderIconBadge(card.x + 0.3, card.y + 0.3, 0.5, m.icon, C.secondary)}
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.3), top: inPx(card.y + 1.05), width: inPx(card.w - 0.6), height: inPx(1.1),
                    display: 'flex', alignItems: 'center', fontFamily: F.title, fontSize: ptPx(n >= 4 ? 38 : 46),
                    fontWeight: 700, color: idx === 0 ? C.accent : C.primary, whiteSpace: 'nowrap',
                  }}>
                    {m.value ?? ''}
                  </div>
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.3), top: inPx(card.y + 2.3), width: inPx(card.w - 0.6), height: inPx(0.65),
                    fontFamily: F.title, fontSize: ptPx(18), fontWeight: 700, color: C.text,
                  }}>
                    {m.label || ''}
                  </div>
                  {m.detail && (
                    <div style={{
                      position: 'absolute', left: inPx(card.x + 0.3), top: inPx(card.y + 3.05), width: inPx(card.w - 0.6), height: inPx(card.h - 3.3),
                      fontFamily: F.body, fontSize: ptPx(14), color: C.muted, lineHeight: 1.48,
                    }}>
                      {m.detail}
                    </div>
                  )}
                </div>
              );
            })}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'chart': {
        const hasNotes = Array.isArray(slots.takeaways) && slots.takeaways.length > 0;
        const chartCol = hasNotes ? grid.span(1, 8) : grid.span(1, 12);
        const noteCol = grid.span(9, 4);
        return (
          <>
            {renderHeader(slots.title)}
            <div style={{
              position: 'absolute', left: inPx(chartCol.x), top: inPx(grid.body.y), width: inPx(chartCol.w), height: inPx(grid.body.h),
            }}>
              <SvgChart slots={slots} colors={C} width={inPx(chartCol.w)} height={inPx(grid.body.h)} fontBody={F.body} />
            </div>
            {hasNotes && (
              <>
                <div style={{
                  position: 'absolute', left: inPx(noteCol.x), top: inPx(grid.body.y), width: inPx(noteCol.w), height: inPx(grid.body.h),
                  backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                }} />
                <div style={{
                  position: 'absolute', left: inPx(noteCol.x + 0.3), top: inPx(grid.body.y + 0.3), width: inPx(noteCol.w - 0.6), height: inPx(0.55),
                  fontFamily: F.title, fontSize: ptPx(19), fontWeight: 700, color: C.primary,
                }}>
                  {slots.takeawayTitle || '关键洞察'}
                </div>
                {renderBullets(slots.takeaways, {
                  x: noteCol.x + 0.3, y: grid.body.y + 1.0, w: noteCol.w - 0.6, h: grid.body.h - 1.3,
                })}
              </>
            )}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'compare': {
        const colsData = Array.isArray(slots.columns) ? slots.columns : [];
        const cols = grid.equalColumns(Math.max(2, colsData.length), 0.35);
        return (
          <>
            {renderHeader(slots.title)}
            {cols.map((col, idx) => {
              const c = colsData[idx] || {};
              const card = { x: col.x, y: grid.body.y, w: col.w, h: grid.body.h };
              const isHi = Boolean(c.highlight);
              const bodyY = card.y + (c.tag ? 1.5 : 1.15);
              return (
                <div key={idx}>
                  <div style={{
                    position: 'absolute', left: inPx(card.x), top: inPx(card.y), width: inPx(card.w), height: inPx(card.h),
                    backgroundColor: C.surface, border: `${isHi ? 2 : 1.5}px solid ${isHi ? C.accent : C.border}`, borderRadius: R.cardRadius,
                  }} />
                  {c.tag && (
                    <div style={{
                      position: 'absolute', left: inPx(card.x + 0.32), top: inPx(card.y + 0.28), width: inPx(card.w - 0.64), height: inPx(0.36),
                      display: 'flex', alignItems: 'center', fontFamily: F.body, fontSize: ptPx(12), fontWeight: 700,
                      color: isHi ? C.accent : C.secondary,
                    }}>
                      {c.tag}
                    </div>
                  )}
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.32), top: inPx(card.y + (c.tag ? 0.7 : 0.32)), width: inPx(card.w - 0.64), height: inPx(0.65),
                    fontFamily: F.title, fontSize: ptPx(22), fontWeight: 700, color: C.primary,
                  }}>
                    {c.heading || ''}
                  </div>
                  {renderBullets(c.points || [], {
                    x: card.x + 0.32, y: bodyY, w: card.w - 0.64, h: card.y + card.h - bodyY - 0.3,
                  })}
                </div>
              );
            })}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'process': {
        const steps = Array.isArray(slots.steps) ? slots.steps : [];
        const n = Math.max(1, steps.length);
        const cols = grid.equalColumns(n, 0.32);
        return (
          <>
            {renderHeader(slots.title)}
            {cols.map((col, idx) => {
              const st = steps[idx] || {};
              const card = { x: col.x, y: grid.body.y + 0.15, w: col.w, h: grid.body.h - 0.3 };
              const badgeColor = idx === n - 1 ? C.accent : (idx === 0 ? C.primary : C.secondary);
              return (
                <div key={idx}>
                  <div style={{
                    position: 'absolute', left: inPx(card.x), top: inPx(card.y), width: inPx(card.w), height: inPx(card.h),
                    backgroundColor: C.surface, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                  }} />
                  {renderIconBadge(card.x + 0.24, card.y + 0.28, 0.52, st.icon, badgeColor, st.step || `0${idx + 1}`)}
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.24), top: inPx(card.y + 1.0), width: inPx(card.w - 0.48), height: inPx(0.8),
                    fontFamily: F.title, fontSize: ptPx(n >= 5 ? 16 : 19), fontWeight: 700, color: C.primary, lineHeight: 1.25,
                  }}>
                    {st.heading || ''}
                  </div>
                  <div style={{
                    position: 'absolute', left: inPx(card.x + 0.24), top: inPx(card.y + 1.9), width: inPx(card.w - 0.48), height: inPx(card.h - 2.15),
                    fontFamily: F.body, fontSize: ptPx(14), color: C.text, lineHeight: 1.48,
                  }}>
                    {st.detail || ''}
                  </div>
                </div>
              );
            })}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'table': {
        const headers: string[] = Array.isArray(slots.headers) ? slots.headers : [];
        const rows: string[][] = Array.isArray(slots.rows) ? slots.rows : [];
        const full = grid.span(1, grid.cols);
        const tableH = slots.note ? grid.body.h - 0.8 : grid.body.h;
        return (
          <>
            {renderHeader(slots.title)}
            <div style={{
              position: 'absolute', left: inPx(full.x), top: inPx(grid.body.y), width: inPx(full.w), maxHeight: inPx(tableH), overflow: 'hidden',
            }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: F.body, fontSize: ptPx(14) }}>
                {headers.length > 0 && (
                  <thead>
                    <tr>
                      {headers.map((hText, i) => (
                        <th key={i} style={{
                          textAlign: 'left', padding: '12px 14px', backgroundColor: C.primary, color: C.onPrimary,
                          fontFamily: F.title, fontWeight: 700, border: `1px solid ${C.border}`,
                        }}>
                          {hText}
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {rows.map((row, rIdx) => (
                    <tr key={rIdx} style={{ backgroundColor: rIdx % 2 === 1 ? C.surface : C.bg }}>
                      {(Array.isArray(row) ? row : []).map((cell, cIdx) => (
                        <td key={cIdx} style={{
                          padding: '11px 14px', color: C.text, border: `1px solid ${C.border}`,
                        }}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {slots.note && (
              <div style={{
                position: 'absolute', left: inPx(full.x), top: inPx(grid.body.y + tableH + 0.3), width: inPx(full.w), height: inPx(0.45),
                display: 'flex', alignItems: 'center', fontFamily: F.body, fontSize: ptPx(14), color: C.muted,
              }}>
                {slots.note}
              </div>
            )}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'quote': {
        const col = grid.span(2, 10);
        const byline = [slots.author, slots.role].filter(Boolean).join(' · ');
        return (
          <>
            <div style={{
              position: 'absolute', left: inPx(col.x), top: inPx(1.6), width: inPx(col.w), height: inPx(3.1),
              display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
              fontFamily: F.title, fontSize: ptPx(36), fontWeight: 700, color: C.primary, lineHeight: 1.32,
            }}>
              “{slots.quote || ''}”
            </div>
            {byline && (
              <div style={{
                position: 'absolute', left: inPx(col.x), top: inPx(5.05), width: inPx(col.w), height: inPx(0.6),
                textAlign: 'center', fontFamily: F.body, fontSize: ptPx(18), color: C.muted,
              }}>
                — {byline}
              </div>
            )}
            {renderFooter(slots.source)}
          </>
        );
      }

      case 'closing': {
        const left = grid.span(1, 7);
        const right = grid.span(8, 5);
        return (
          <>
            <div style={{
              position: 'absolute', left: inPx(left.x), top: inPx(1.6), width: inPx(left.w), height: inPx(1.4),
              display: 'flex', alignItems: 'center', fontFamily: F.title, fontSize: ptPx(44), fontWeight: 700, color: C.onPrimary, lineHeight: 1.2,
            }}>
              {slots.title || '谢谢聆听'}
            </div>
            {slots.subtitle && (
              <div style={{
                position: 'absolute', left: inPx(left.x), top: inPx(3.25), width: inPx(left.w), height: inPx(1.0),
                fontFamily: F.body, fontSize: ptPx(18), color: C.onPrimaryMuted, lineHeight: 1.48,
              }}>
                {slots.subtitle}
              </div>
            )}
            {slots.contact && (
              <div style={{
                position: 'absolute', left: inPx(left.x), top: inPx(5.4), width: inPx(left.w), height: inPx(0.7),
                display: 'flex', alignItems: 'center', fontFamily: F.body, fontSize: ptPx(15), color: C.onPrimaryMuted,
              }}>
                {slots.contact}
              </div>
            )}
            {Array.isArray(slots.nextSteps) && slots.nextSteps.length > 0 && (
              <>
                <div style={{
                  position: 'absolute', left: inPx(right.x), top: inPx(1.6), width: inPx(right.w), height: inPx(4.5),
                  backgroundColor: C.bg, border: `1.5px solid ${C.border}`, borderRadius: R.cardRadius,
                }} />
                <div style={{
                  position: 'absolute', left: inPx(right.x + 0.35), top: inPx(1.95), width: inPx(right.w - 0.7), height: inPx(0.55),
                  fontFamily: F.title, fontSize: ptPx(20), fontWeight: 700, color: C.primary,
                }}>
                  下一步行动
                </div>
                {renderBullets(slots.nextSteps, { x: right.x + 0.35, y: 2.7, w: right.w - 0.7, h: 3.1 })}
              </>
            )}
            {renderFooter('', C.onPrimaryMuted)}
          </>
        );
      }

      default:
        return null;
    }
  };

  return (
    <div
      ref={hostRef}
      className={`ppt-canvas-frame ${className}`}
      onClick={onClick}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        overflow: 'hidden',
        backgroundColor: slideBg,
        userSelect: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: BASE_W,
          height: BASE_H,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          backgroundColor: slideBg,
        }}
      >
        {renderBody()}
        {showQaOverlay && qaIssues?.map((issue, idx) => {
          if (!issue.bbox) return null;
          return (
            <div
              key={idx}
              title={`${issue.type}: ${issue.message}`}
              style={{
                position: 'absolute',
                left: inPx(issue.bbox.x),
                top: inPx(issue.bbox.y),
                width: Math.max(24, inPx(issue.bbox.w)),
                height: Math.max(24, inPx(issue.bbox.h)),
                border: '3px solid #EF4444',
                backgroundColor: 'rgba(239, 68, 68, 0.14)',
                borderRadius: 4,
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  top: -22,
                  left: 0,
                  background: '#EF4444',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '2px 6px',
                  borderRadius: 4,
                  whiteSpace: 'nowrap',
                }}
              >
                {issue.type}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
